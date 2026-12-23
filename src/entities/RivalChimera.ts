import * as THREE from 'three';
import {
  ANIMAL_BY_ID,
  ANIMALS,
  type AnimalData,
  type AnimalId,
  type BeastPosture,
  type SpeciesId,
} from '../data/animals';
import type { AssetFactory, PlayerRigParts } from '../core/AssetFactory';
import type { DotKind, DotTickResult } from './Animal';
import { ChimeraRigBuilder, type ChimeraAnimHandles } from '../systems/ChimeraRigBuilder';
import {
  getWorldTierAttackMultiplier,
  getWorldTierHpMultiplier,
  getWorldTierSpeedMultiplier,
} from '../systems/InfamySystem';
import { getHeight } from '../world/TerrainHeight';

export type RivalSkillKind =
  | 'pounce'
  | 'venom_spit'
  | 'quake_stomp'
  | 'shell_guard'
  | 'sovereign_roar'
  | 'venom_barrage'
  | 'sky_dive'
  | 'cataclysm_slam';

export type RivalAIState =
  | 'hunt'
  | 'strafe'
  | 'telegraph'
  | 'skill_telegraph'
  | 'leaping'
  | 'enrage_roar';

const DOT_TICK_INTERVAL = 0.5;
let nextRivalUid = 90000;

const RIVAL_TITLES: Readonly<Record<number, string>> = {
  1: 'STALKER',
  2: 'RAVAGER',
  3: 'APEX HUNTER',
  4: 'NEMESIS',
  5: 'PRIME SOVEREIGN',
};

const PRIME_DNA_IDS: readonly SpeciesId[] = ['lion', 'eagle', 'gorilla', 'scorpion', 'rhino'];

function pickRivalLoadout(level: number): { dna: AnimalData[]; skills: RivalSkillKind[] } {
  if (level >= 5) {
    return {
      dna: PRIME_DNA_IDS.map((id) => ANIMAL_BY_ID[id]),
      skills: ['sovereign_roar', 'venom_barrage', 'sky_dive', 'cataclysm_slam'],
    };
  }

  const tier1 = ANIMALS.filter((a) => a.tier === 1);
  const tier2 = ANIMALS.filter((a) => a.tier === 2);
  const tier3 = ANIMALS.filter((a) => a.tier === 3);

  const pickUnique = (pool: readonly AnimalData[], count: number, chosen: AnimalData[]): void => {
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    for (const item of shuffled) {
      if (chosen.length >= count) break;
      if (!chosen.some((c) => c.id === item.id)) {
        chosen.push(item);
      }
    }
  };

  const dna: AnimalData[] = [];
  if (level === 1) {
    pickUnique(tier2, 1, dna);
    pickUnique(tier1, 3, dna);
    return { dna, skills: ['pounce'] };
  }
  if (level === 2) {
    pickUnique(tier2, 4, dna);
    return { dna, skills: ['pounce', 'venom_spit'] };
  }
  if (level === 3) {
    pickUnique(tier3, 2, dna);
    pickUnique(tier2, 5, dna);
    return { dna, skills: ['pounce', 'quake_stomp'] };
  }
  // Level 4: Nemesis (5 strong T2-T3 DNA + 3 skills)
  pickUnique(tier3, 3, dna);
  pickUnique(tier2, 5, dna);
  return { dna, skills: ['pounce', 'venom_spit', 'quake_stomp', 'shell_guard'] };
}

function resolvePosture(dna: readonly AnimalData[]): BeastPosture {
  let bestTier = 0;
  let posture: BeastPosture = 'hunched';
  for (const d of dna) {
    if (d.tier >= bestTier) {
      bestTier = d.tier;
      posture = d.posture;
    }
  }
  return posture;
}

/**
 * Endgame Rival Chimera (Levels 1..4) and True Final Boss Prime Sovereign Chimera (Level 5).
 * Reuses BaseHumanRig + ChimeraRigBuilder + dynamic beast postures with crimson-obsidian aura,
 * glowing predator eyes, towering beacon beam (Prime), and 2-Phase Enrage support.
 */
export class RivalChimera {
  readonly uid: number;
  readonly level: number;
  readonly isPrime: boolean;
  readonly name: string;
  readonly title: string;
  readonly dna: readonly AnimalData[];
  readonly skills: readonly RivalSkillKind[];
  readonly posture: BeastPosture;
  readonly dominantSpecies: AnimalData;

  readonly mesh: THREE.Group;
  readonly position = new THREE.Vector3();
  readonly knockbackVel = new THREE.Vector2();
  readonly collisionRadius: number;
  readonly visualScale: number;

  readonly maxHp: number;
  hp: number;
  readonly attack: number;
  readonly speed: number;
  readonly attackRange: number;
  readonly mutagenPowerBonus: number;
  readonly xpReward: number;

  alive = true;
  phase: 1 | 2 = 1;
  facingYaw = 0;
  currentSpeed = 0;
  aiState: RivalAIState = 'hunt';

  attackCooldownTimer = 0.6;
  skillCooldownTimer = 3.2;
  telegraphTimer = 0;
  pendingSkill: RivalSkillKind | null = null;
  skillTargetX = 0;
  skillTargetZ = 0;
  strafeDir = 1;
  strafeSwitchTimer = 1.8;
  enrageTimer = 0;
  shellGuardTimer = 0;
  stunTimer = 0;
  slowTimer = 0;
  armorShredTimer = 0;
  voiceCooldownTimer = 2.0;

  // Parabolic Sky Dive leap state (Prime Sovereign)
  leapTimer = 0;
  leapDuration = 0.62;
  readonly leapStart = new THREE.Vector3();
  readonly leapEnd = new THREE.Vector3();

  private readonly rig: PlayerRigParts;
  private readonly rigBuilder = new ChimeraRigBuilder();
  private readonly chimeraHandles: ChimeraAnimHandles;
  private readonly auraRingMesh: THREE.Mesh;
  private readonly auraRingMat: THREE.MeshBasicMaterial;
  private readonly auraRingGeo: THREE.RingGeometry;
  private readonly beaconMesh?: THREE.Mesh;
  private readonly beaconMat?: THREE.MeshBasicMaterial;
  private readonly eyeMat: THREE.MeshBasicMaterial;
  private readonly eyeMeshes: THREE.Mesh[] = [];
  private readonly dotEffects = new Map<DotKind, { kind: DotKind; damagePerTick: number; remaining: number; tickTimer: number }>();

  private hitFlashTimer = 0;
  private lungeTimer = 0;
  private animCycle = 0;

  constructor(
    level: number,
    worldTier: number,
    spawnX: number,
    spawnZ: number,
    assets: AssetFactory,
  ) {
    this.uid = nextRivalUid++;
    this.level = Math.max(1, Math.min(5, level));
    this.isPrime = this.level >= 5;
    this.title = RIVAL_TITLES[this.level] ?? 'NEMESIS';
    this.name = this.isPrime
      ? 'PRIME SOVEREIGN CHIMERA'
      : `RIVAL CHIMERA LV.${this.level} — ${this.title}`;

    const loadout = pickRivalLoadout(this.level);
    this.dna = loadout.dna;
    this.skills = loadout.skills;
    this.posture = resolvePosture(this.dna);

    // Pick highest-tier species for Apex DNA Orb drop & voice family
    let topSpecies = this.dna[0];
    for (const d of this.dna) {
      if (d.tier >= topSpecies.tier) topSpecies = d;
    }
    this.dominantSpecies = topSpecies;

    const hpMult = getWorldTierHpMultiplier(worldTier);
    const atkMult = getWorldTierAttackMultiplier(worldTier);
    const spdMult = getWorldTierSpeedMultiplier(worldTier);

    const baseHps = [0, 340, 520, 740, 980, 1680];
    const baseAtks = [0, 24, 30, 36, 42, 48];
    const baseSpds = [0, 9.0, 9.4, 9.7, 10.1, 10.2];
    const scales = [1, 1.22, 1.36, 1.52, 1.66, 2.35];
    const mutagenBonuses = [0, 500, 700, 950, 1200, 1800];
    const xpRewards = [0, 190, 290, 420, 580, 950];

    this.visualScale = scales[this.level];
    this.maxHp = Math.round(baseHps[this.level] * hpMult);
    this.hp = this.maxHp;
    this.attack = Math.round(baseAtks[this.level] * atkMult);
    this.speed = baseSpds[this.level] * spdMult;
    this.collisionRadius = this.isPrime ? 1.45 : 0.72 * this.visualScale;
    this.attackRange = this.isPrime ? 4.1 : 2.35 + this.visualScale * 0.55;
    this.mutagenPowerBonus = mutagenBonuses[this.level];
    this.xpReward = Math.round(xpRewards[this.level] * (1 + (worldTier - 1) * 0.5));

    // Reuse base human rig + modular ChimeraRigBuilder!
    this.rig = assets.createBaseHumanRig();
    this.mesh = this.rig.root;
    this.mesh.name = this.isPrime ? 'prime_sovereign' : `rival_lv${this.level}`;
    this.mesh.scale.setScalar(this.visualScale);

    // Dark crimson-obsidian rival coloration so Rival is unmistakably distinct from player
    const rivalColors = this.isPrime
      ? [0x2a141c, 0x160b14, 0x5c1022, 0xfbbf24, 0x1e1320, 0x260c14]
      : [0x4c3034, 0x1a131c, 0x691826, 0xd97706, 0x231b26, 0x2b171c];
    for (let i = 0; i < this.rig.materials.length; i++) {
      this.rig.materials[i].color.setHex(rivalColors[i % rivalColors.length]);
    }

    this.chimeraHandles = this.rigBuilder.rebuild(this.rig.sockets, this.dna);

    // Glowing red / crimson-gold eyes on head
    this.eyeMat = new THREE.MeshBasicMaterial({
      color: this.isPrime ? 0xfbbf24 : 0xff2e4c,
    });
    const eyeGeo = new THREE.BoxGeometry(0.075, 0.055, 0.06);
    const lEye = new THREE.Mesh(eyeGeo, this.eyeMat);
    lEye.position.set(-0.085, 0.23, 0.22);
    const rEye = new THREE.Mesh(eyeGeo, this.eyeMat);
    rEye.position.set(0.085, 0.23, 0.22);
    this.rig.headGroup.add(lEye, rEye);
    this.eyeMeshes.push(lEye, rEye);

    // Ground crimson aura ring around Rival / Prime Sovereign feet
    this.auraRingGeo = new THREE.RingGeometry(0.68, 0.96, 24);
    this.auraRingGeo.rotateX(-Math.PI / 2);
    this.auraRingMat = new THREE.MeshBasicMaterial({
      color: this.isPrime ? 0xf59e0b : 0xef4444,
      transparent: true,
      opacity: this.isPrime ? 0.72 : 0.48,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.auraRingMesh = new THREE.Mesh(this.auraRingGeo, this.auraRingMat);
    this.auraRingMesh.position.y = 0.08;
    this.mesh.add(this.auraRingMesh);

    // Towering crimson-gold beacon pillar for Prime Sovereign so player spots the final showdown from afar
    if (this.isPrime) {
      this.beaconMat = new THREE.MeshBasicMaterial({
        color: 0xf43f5e,
        transparent: true,
        opacity: 0.26,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      this.beaconMesh = new THREE.Mesh(assets.getOrbBeaconGeometry(), this.beaconMat);
      this.beaconMesh.scale.set(1.6, 2.2, 1.6);
      this.mesh.add(this.beaconMesh);
    }

    const y = getHeight(spawnX, spawnZ);
    this.position.set(spawnX, y, spawnZ);
    this.mesh.position.copy(this.position);
  }

  get hpBarWorldHeight(): number {
    return 2.2 * this.visualScale;
  }

  get dnaIds(): AnimalId[] {
    return this.dna.map((d) => d.id);
  }

  heal(amount: number): void {
    if (!this.alive || amount <= 0) return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
  }

  activateShellGuard(duration: number): void {
    this.shellGuardTimer = Math.max(this.shellGuardTimer, duration);
    if (this.chimeraHandles.shellGuardAura) {
      this.chimeraHandles.shellGuardAura.visible = true;
    }
  }

  triggerLungeVisual(): void {
    this.lungeTimer = 0.24;
  }

  applyStun(duration: number): void {
    if (!this.alive || duration <= 0) return;
    this.stunTimer = Math.max(this.stunTimer, duration * (this.isPrime ? 0.35 : 0.5));
  }

  applySlow(duration: number): void {
    if (!this.alive || duration <= 0) return;
    this.slowTimer = Math.max(this.slowTimer, duration * 0.6);
  }

  applyArmorShred(duration: number): void {
    if (!this.alive || duration <= 0) return;
    this.armorShredTimer = Math.max(this.armorShredTimer, duration);
  }

  applyDot(kind: DotKind, damagePerTick: number, duration: number): void {
    if (!this.alive) return;
    const ex = this.dotEffects.get(kind);
    if (ex) {
      ex.damagePerTick = Math.max(ex.damagePerTick, damagePerTick);
      ex.remaining = Math.max(ex.remaining, duration);
    } else {
      this.dotEffects.set(kind, {
        kind,
        damagePerTick,
        remaining: duration,
        tickTimer: DOT_TICK_INTERVAL,
      });
    }
  }

  updateDots(dt: number): DotTickResult[] {
    if (!this.alive || this.dotEffects.size === 0) return [];
    const results: DotTickResult[] = [];
    for (const [kind, dot] of this.dotEffects) {
      dot.remaining -= dt;
      dot.tickTimer -= dt;
      if (dot.tickTimer <= 0 && this.alive) {
        dot.tickTimer += DOT_TICK_INTERVAL;
        this.hp = Math.max(0, this.hp - dot.damagePerTick);
        this.hitFlashTimer = Math.max(this.hitFlashTimer, 0.08);
        const killed = this.hp <= 0;
        if (killed) this.alive = false;
        results.push({ kind, damage: dot.damagePerTick, killed });
      }
      if (dot.remaining <= 0 || !this.alive) {
        this.dotEffects.delete(kind);
      }
    }
    return results;
  }

  /** Applies combat damage, checks Prime Sovereign Phase 2 threshold, returns true if defeated. */
  takeDamage(amount: number, dirX: number, dirZ: number, knockbackForce: number): boolean {
    if (!this.alive) return false;
    let dmg = this.armorShredTimer > 0 ? Math.round(amount * 1.3) : amount;
    if (this.shellGuardTimer > 0) {
      dmg = Math.max(1, Math.round(dmg * 0.45));
    }

    this.hp = Math.max(0, this.hp - dmg);
    this.hitFlashTimer = 0.14;

    const kbResist = this.isPrime ? 0.12 : 0.3;
    this.knockbackVel.x += dirX * knockbackForce * kbResist;
    this.knockbackVel.y += dirZ * knockbackForce * kbResist;

    if (this.hp <= 0) {
      this.alive = false;
      return true;
    }
    return false;
  }

  /** Switches Prime Sovereign into Phase II (Enraged) with brighter golden-crimson aura. */
  enterPhaseTwo(): void {
    if (!this.isPrime || this.phase === 2) return;
    this.phase = 2;
    this.aiState = 'enrage_roar';
    this.enrageTimer = 0.85;
    this.auraRingMat.color.setHex(0xff2e63);
    this.auraRingMat.opacity = 0.92;
    if (this.beaconMat) {
      this.beaconMat.color.setHex(0xfbbf24);
      this.beaconMat.opacity = 0.42;
    }
  }

  updateVisuals(dt: number): void {
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.facingYaw;

    if (this.hitFlashTimer > 0) this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    if (this.lungeTimer > 0) this.lungeTimer = Math.max(0, this.lungeTimer - dt);
    if (this.shellGuardTimer > 0) {
      this.shellGuardTimer = Math.max(0, this.shellGuardTimer - dt);
      if (this.shellGuardTimer <= 0 && this.chimeraHandles.shellGuardAura) {
        this.chimeraHandles.shellGuardAura.visible = false;
      }
    }

    const speedNorm = Math.min(1.25, this.currentSpeed / Math.max(1, this.speed));
    this.animCycle += dt * (3.2 + speedNorm * 8.2);

    // Aura pulse
    const auraPulse = 1.0 + Math.sin(this.animCycle * 1.4) * 0.1;
    this.auraRingMesh.scale.setScalar(auraPulse);
    this.auraRingMesh.rotation.z += dt * (this.phase === 2 ? 2.4 : 1.1);
    if (this.beaconMesh) {
      this.beaconMesh.rotation.y += dt * 1.4;
    }

    // Dynamic beast posture matching the Rival's highest-tier DNA
    const isQuad = this.posture === 'quadruped';
    const isHunched = this.posture === 'hunched';
    const isLow = this.posture === 'low_prowl';
    const torsoPitch = isLow ? 1.25 : isQuad ? 1.18 : isHunched ? 0.58 : 0.28;
    const headCounter = isLow ? -1.1 : isQuad ? -1.04 : isHunched ? -0.48 : -0.22;
    const armBase = isLow ? -1.12 : isQuad ? -1.16 : isHunched ? -0.46 : -0.2;
    const dropY = isLow ? -0.26 : isQuad ? -0.17 : isHunched ? -0.06 : -0.04;
    const armScaleY = isQuad || isHunched ? 1.26 : 1.05;

    const swing = Math.sin(this.animCycle) * 0.78 * speedNorm;
    const bob = Math.abs(Math.sin(this.animCycle)) * 0.1 * speedNorm;
    const lunge = this.lungeTimer > 0 ? Math.sin((this.lungeTimer / 0.24) * Math.PI) : 0;
    const isRoaring = this.aiState === 'enrage_roar' || this.aiState === 'skill_telegraph';

    this.rig.bodyPivot.position.set(0, dropY + bob, lunge * 0.35);
    this.rig.torsoGroup.rotation.set(
      isRoaring ? torsoPitch - 0.3 : torsoPitch + lunge * 0.22,
      isLow ? Math.sin(this.animCycle) * 0.22 * speedNorm : 0,
      0,
    );
    this.rig.headGroup.rotation.set(isRoaring ? headCounter - 0.35 : headCounter, 0, 0);

    this.rig.leftLegPivot.rotation.set(swing, 0, isLow ? 0.3 : 0.06);
    this.rig.rightLegPivot.rotation.set(-swing, 0, isLow ? -0.3 : -0.06);
    this.rig.leftArmPivot.rotation.set(
      armBase - (isRoaring ? 0.55 : swing * 0.9 + lunge * 1.1),
      0,
      isRoaring ? 0.65 : isLow ? 0.38 : 0.14,
    );
    this.rig.rightArmPivot.rotation.set(
      armBase + (isRoaring ? -0.55 : swing * 0.9 - lunge * 1.1),
      0,
      isRoaring ? -0.65 : isLow ? -0.38 : -0.14,
    );
    this.rig.leftArmPivot.scale.set(1, armScaleY, 1);
    this.rig.rightArmPivot.scale.set(1, armScaleY, 1);

    // Sync chimera wings, arms & tails
    for (let i = 0; i < this.chimeraHandles.wings.length; i++) {
      const [lw, rw] = this.chimeraHandles.wings[i];
      const flap = Math.sin(this.animCycle * 1.6) * (this.aiState === 'leaping' ? 0.6 : 0.28);
      lw.rotation.z = flap;
      rw.rotation.z = -flap;
    }
    for (let i = 0; i < this.chimeraHandles.arms.length; i++) {
      const [la, ra] = this.chimeraHandles.arms[i];
      la.rotation.copy(this.rig.leftArmPivot.rotation);
      ra.rotation.copy(this.rig.rightArmPivot.rotation);
      la.scale.set(1, armScaleY, 1);
      ra.scale.set(1, armScaleY, 1);
    }
    if (this.chimeraHandles.scorpionTail) {
      this.chimeraHandles.scorpionTail.rotation.x = lunge * 0.8 + Math.sin(this.animCycle * 0.7) * 0.12;
    }
    for (let i = 0; i < this.chimeraHandles.swayTails.length; i++) {
      this.chimeraHandles.swayTails[i].rotation.y = Math.sin(this.animCycle * 1.2 + i) * 0.3;
    }

    // Emissive state: hit flash > telegraph > Phase 2 enrage glow > subtle dark-crimson rival sheen
    const mats = this.rig.materials;
    for (let i = 0; i < mats.length; i++) {
      if (this.hitFlashTimer > 0) {
        mats[i].emissive.setHex(0xffffff);
        mats[i].emissiveIntensity = 0.85;
      } else if (this.aiState === 'skill_telegraph' || this.aiState === 'telegraph') {
        mats[i].emissive.setHex(this.isPrime ? 0xfbbf24 : 0xff2e4c);
        mats[i].emissiveIntensity = 0.55 + Math.abs(Math.sin(this.animCycle * 4)) * 0.35;
      } else if (this.phase === 2 || this.aiState === 'enrage_roar') {
        mats[i].emissive.setHex(0xdc2626);
        mats[i].emissiveIntensity = 0.42 + Math.sin(this.animCycle * 2) * 0.16;
      } else {
        mats[i].emissive.setHex(this.isPrime ? 0x6b1022 : 0x3b0a14);
        mats[i].emissiveIntensity = this.isPrime ? 0.24 : 0.12;
      }
    }
  }

  dispose(): void {
    this.rigBuilder.clearSockets(this.rig.sockets);
    this.rigBuilder.dispose();
    this.auraRingGeo.dispose();
    this.auraRingMat.dispose();
    this.beaconMat?.dispose();
    this.eyeMat.dispose();
    for (const m of this.eyeMeshes) {
      m.geometry.dispose();
    }
    for (const mat of this.rig.materials) {
      mat.dispose();
    }
  }
}
