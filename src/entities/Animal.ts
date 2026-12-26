import * as THREE from 'three';
import type { AnimalData } from '../data/animals';
import type { AnimalRigParts, AssetFactory } from '../core/AssetFactory';
import { getHeight } from '../world/TerrainHeight';

export type AnimalAIState =
  | 'patrol'
  | 'flee'
  | 'chase'
  | 'telegraph'
  | 'aoe_telegraph'
  | 'return';

export type DotKind = 'bleed' | 'poison';

export interface ActiveDotEffect {
  kind: DotKind;
  damagePerTick: number;
  remainingDuration: number;
  tickTimer: number;
}

export interface DotTickResult {
  kind: DotKind;
  damage: number;
  killed: boolean;
}

const DOT_TICK_INTERVAL = 0.5;
const TMP_UP = new THREE.Vector3(0, 1, 0);
const TMP_INV_YAW_QUAT = new THREE.Quaternion();

let nextAnimalUid = 1;

/**
 * Runtime entity representing a single organic wildlife creature.
 * Features distance culling, 3-tier LOD animation/shadow culling, shared species PBR materials,
 * and a high-contrast fog/tone-map-immune red overhead HP bar with golden trailing damage.
 */
export class Animal {
  readonly uid: number;
  readonly data: AnimalData;
  readonly mesh: THREE.Group;
  readonly position = new THREE.Vector3();
  readonly homePos: { x: number; z: number };
  readonly knockbackVel = new THREE.Vector2();

  hp: number;
  readonly maxHp: number;
  readonly effectiveAttack: number;
  readonly effectiveSpeed: number;
  alive = true;

  facingYaw = 0;
  currentSpeed = 0;
  aiState: AnimalAIState = 'patrol';
  provoked = false;

  // AI timers & patrol targets
  patrolTargetX: number;
  patrolTargetZ: number;
  patrolWaitTimer = 0;
  attackCooldownTimer = 0;
  telegraphTimer = 0;
  aoeCooldownTimer = 2.5;
  aoeTelegraphTimer = 0;
  aoeTargetX = 0;
  aoeTargetZ = 0;
  stunTimer = 0;
  slowTimer = 0;
  armorShredTimer = 0;
  armorCrackTimer = 0;
  // Boss Stagger (Posture) bar state
  readonly maxStagger: number;
  stagger = 0;
  staggerDecayDelay = 0;
  staggeredTimer = 0;
  staggerImmuneTimer = 0;
  lungeVisualTimer = 0;
  voiceProximityTimer = 2.5 + Math.random() * 7.5;
  voiceChaseTimer = 0;
  aiThrottleAccum = Math.random() * 0.25;

  private readonly rig: AnimalRigParts;
  private readonly assets: AssetFactory;
  private readonly dotEffects = new Map<DotKind, ActiveDotEffect>();
  private hitFlashTimer = 0;
  private animPhase: number;
  private trailHpRatio = 1.0;
  private currentAppliedMat: THREE.MeshStandardMaterial;
  private currentCastShadow = true;

  constructor(
    data: AnimalData,
    spawnX: number,
    spawnZ: number,
    assets: AssetFactory,
    hpMult = 1,
    atkMult = 1,
    spdMult = 1,
  ) {
    this.uid = nextAnimalUid++;
    this.data = data;
    this.assets = assets;
    this.maxHp = Math.round(data.maxHp * hpMult);
    this.hp = this.maxHp;
    this.maxStagger = data.isBoss
      ? data.id === 'boss_frost_mammoth'
        ? 165
        : data.id === 'boss_emperor_scorpion'
          ? 150
          : 120
      : 0;
    this.effectiveAttack = Math.round(data.attack * atkMult);
    this.effectiveSpeed = data.speed * spdMult;
    this.homePos = { x: spawnX, z: spawnZ };
    this.patrolTargetX = spawnX;
    this.patrolTargetZ = spawnZ;
    this.facingYaw = Math.random() * Math.PI * 2;
    this.animPhase = Math.random() * Math.PI * 2;

    this.rig = assets.createAnimalRig(data);
    this.mesh = this.rig.root;
    this.currentAppliedMat = this.rig.baseMaterial;

    const y = getHeight(spawnX, spawnZ) + data.hoverHeight;
    this.position.set(spawnX, y, spawnZ);
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.facingYaw;
  }

  get hpBarWorldHeight(): number {
    return this.rig.hpBarHeight;
  }

  get isStaggered(): boolean {
    return this.staggeredTimer > 0;
  }

  get isArmoredActive(): boolean {
    return Boolean(this.data.armored) && this.armorCrackTimer <= 0;
  }

  /** Applies Armor Crack (6.0s): disables heavy armor mitigation & adds +15% vulnerability! */
  applyArmorCrack(duration = 6.0): boolean {
    if (!this.alive || !this.data.armored) return false;
    const freshlyCracked = this.armorCrackTimer <= 0;
    this.armorCrackTimer = Math.max(this.armorCrackTimer, duration);
    return freshlyCracked;
  }

  /** Accumulates Boss Stagger/Posture; returns true on the exact frame Stagger hits 100%! */
  addStagger(amount: number): boolean {
    if (!this.alive || this.maxStagger <= 0 || amount <= 0) return false;
    if (this.staggeredTimer > 0 || this.staggerImmuneTimer > 0) return false;

    this.stagger = Math.min(this.maxStagger, this.stagger + amount);
    this.staggerDecayDelay = 4.5;
    if (this.stagger >= this.maxStagger) {
      this.staggeredTimer = 3.2;
      this.aiState = 'chase';
      this.telegraphTimer = 0;
      this.aoeTelegraphTimer = 0;
      return true;
    }
    return false;
  }

  /** Advances Stagger timers (3.2s stagger-break, 3.0s recovery immunity, 8%/s decay after 4.5s). */
  updateCombatTimers(dt: number): void {
    if (this.armorCrackTimer > 0) {
      this.armorCrackTimer = Math.max(0, this.armorCrackTimer - dt);
    }
    if (this.maxStagger <= 0) return;

    if (this.staggeredTimer > 0) {
      this.staggeredTimer = Math.max(0, this.staggeredTimer - dt);
      if (this.staggeredTimer <= 0) {
        this.stagger = 0;
        this.staggerImmuneTimer = 3.0;
      }
      return;
    }
    if (this.staggerImmuneTimer > 0) {
      this.staggerImmuneTimer = Math.max(0, this.staggerImmuneTimer - dt);
      return;
    }
    if (this.stagger > 0) {
      if (this.staggerDecayDelay > 0) {
        this.staggerDecayDelay = Math.max(0, this.staggerDecayDelay - dt);
      } else {
        this.stagger = Math.max(0, this.stagger - this.maxStagger * 0.08 * dt);
      }
    }
  }

  /** Applies damage, triggers white hit flash & knockback, returns true if killed. */
  takeDamage(amount: number, dirX: number, dirZ: number, knockbackForce: number): boolean {
    if (!this.alive) return false;

    let mult = 1.0;
    if (this.armorShredTimer > 0) mult *= 1.3;
    if (this.armorCrackTimer > 0) mult *= 1.15;
    if (this.staggeredTimer > 0) mult *= 1.5;
    const effectiveAmount = Math.max(1, Math.round(amount * mult));
    this.hp = Math.max(0, this.hp - effectiveAmount);
    this.hitFlashTimer = 0.14;

    const knockResistance = this.data.isBoss
      ? 0.18
      : this.data.tier === 3
        ? 0.45
        : this.data.tier === 2
          ? 0.65
          : 1.0;
    this.knockbackVel.x += dirX * knockbackForce * knockResistance;
    this.knockbackVel.y += dirZ * knockbackForce * knockResistance;

    this.syncHpFillScale();

    if (this.data.behavior === 'retaliate') {
      this.provoked = true;
    } else if (this.data.behavior === 'flee') {
      this.aiState = 'flee';
    }

    if (this.hp <= 0) {
      this.alive = false;
      this.rig.hpBarGroup.visible = false;
      return true;
    }

    return false;
  }

  /** Stuns the animal (halving duration against Biome Bosses). */
  applyStun(duration: number): void {
    if (!this.alive || duration <= 0) return;
    const effective = this.data.isBoss ? duration * 0.45 : duration;
    this.stunTimer = Math.max(this.stunTimer, effective);
  }

  /** Slows enemy movement speed by 45% (from Silent Swoop / Death Roll / Arctic skills). */
  applySlow(duration: number): void {
    if (!this.alive || duration <= 0) return;
    const effective = this.data.isBoss ? duration * 0.6 : duration;
    this.slowTimer = Math.max(this.slowTimer, effective);
  }

  /** Shreds enemy defense so incoming damage is increased by +30% (from Septic Bite). */
  applyArmorShred(duration: number): void {
    if (!this.alive || duration <= 0) return;
    this.armorShredTimer = Math.max(this.armorShredTimer, duration);
  }

  triggerLungeVisual(): void {
    this.lungeVisualTimer = 0.22;
  }

  /** Toggles nighttime emissive eyes for predators & Bosses so they gleam in the dark. */
  setNightMode(isNight: boolean): void {
    if (this.rig.nightEyes && this.rig.nightEyes.visible !== isNight) {
      this.rig.nightEyes.visible = isNight;
    }
  }

  /** Applies or refreshes a Bleed or Poison DoT ticking every 0.5 seconds. */
  applyDot(kind: DotKind, damagePerTick: number, duration: number): void {
    if (!this.alive) return;
    const existing = this.dotEffects.get(kind);
    if (existing) {
      existing.damagePerTick = Math.max(existing.damagePerTick, damagePerTick);
      existing.remainingDuration = Math.max(existing.remainingDuration, duration);
    } else {
      this.dotEffects.set(kind, {
        kind,
        damagePerTick,
        remainingDuration: duration,
        tickTimer: DOT_TICK_INTERVAL,
      });
    }
  }

  /** Advances active DoT effects and returns any ticks triggered on this frame. */
  updateDots(dt: number): DotTickResult[] {
    if (!this.alive || this.dotEffects.size === 0) return [];

    const results: DotTickResult[] = [];
    for (const [kind, dot] of this.dotEffects) {
      dot.remainingDuration -= dt;
      dot.tickTimer -= dt;

      if (dot.tickTimer <= 0 && this.alive) {
        dot.tickTimer += DOT_TICK_INTERVAL;
        this.hp = Math.max(0, this.hp - dot.damagePerTick);
        this.hitFlashTimer = Math.max(this.hitFlashTimer, 0.08);
        this.syncHpFillScale();

        let killed = false;
        if (this.hp <= 0) {
          this.alive = false;
          this.rig.hpBarGroup.visible = false;
          killed = true;
        }
        results.push({ kind, damage: dot.damagePerTick, killed });
      }

      if (dot.remainingDuration <= 0 || !this.alive) {
        this.dotEffects.delete(kind);
      }
    }

    return results;
  }

  /**
   * Distance-culled, 3-tier LOD visual update:
   * - Beyond 60u (Android) / 85u (iOS) / 120u (Desktop): hidden (mesh.visible = false), zero GPU cost
   * - Mid-range (28..60u Android, 45..85u iOS/Desktop): castShadow = false, joint animation every 3rd frame
   * - Close range (< 28u Android, < 45u iOS/Desktop): full per-frame animation + dynamic shadows (budgeted on Android)
   */
  updateVisuals(
    dt: number,
    cameraQuaternion: THREE.Quaternion,
    distToPlayer = 0,
    allowShadows = true,
    isMobile = false,
    frameCounter = 0,
    isAndroid = false,
    shadowBudgetGranted = true,
  ): void {
    // 1. Distance visibility culling (Bosses stay visible slightly farther as landmarks)
    const visCullDist = this.data.isBoss
      ? isAndroid
        ? 95
        : isMobile
          ? 115
          : 145
      : isAndroid
        ? 60
        : isMobile
          ? 85
          : 120;
    if (distToPlayer > visCullDist) {
      if (this.mesh.visible) {
        this.mesh.visible = false;
      }
      return;
    }
    if (!this.mesh.visible) {
      this.mesh.visible = true;
    }

    // Sync root transform
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.facingYaw;

    // 2. Shadow culling (Android: strictly max 4 nearest within 20u; iOS/Desktop: within 45u)
    const shadowDist = isAndroid ? 20 : 45;
    const wantShadow = allowShadows && shadowBudgetGranted && distToPlayer < shadowDist;
    if (wantShadow !== this.currentCastShadow) {
      this.currentCastShadow = wantShadow;
      const meshes = this.rig.meshes;
      for (let i = 0; i < meshes.length; i++) {
        meshes[i].castShadow = wantShadow;
      }
    }

    // Timers
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    }
    if (this.lungeVisualTimer > 0) {
      this.lungeVisualTimer = Math.max(0, this.lungeVisualTimer - dt);
    }

    // 3. Shared material state swap (zero per-animal material clones or uniform churn)
    let desiredMat = this.rig.baseMaterial;
    if (this.hitFlashTimer > 0) {
      desiredMat = this.assets.getHitFlashMaterial();
    } else if (this.stunTimer > 0 || this.staggeredTimer > 0) {
      desiredMat = this.assets.getStunStateMaterial();
    } else if (this.aiState === 'aoe_telegraph') {
      desiredMat = this.assets.getBossAoeMaterial(this.data.bossThemeColor ?? 0xf97316);
    } else if (this.aiState === 'telegraph') {
      desiredMat = this.assets.getTelegraphStateMaterial();
    }
    if (desiredMat !== this.currentAppliedMat) {
      this.currentAppliedMat = desiredMat;
      const meshes = this.rig.meshes;
      for (let i = 0; i < meshes.length; i++) {
        meshes[i].material = desiredMat;
      }
    }

    // 4. Tiered LOD procedural joint animation
    const speedNorm = Math.min(1.25, this.currentSpeed / Math.max(1, this.data.speed));
    const isFlier =
      this.data.id === 'eagle' || this.data.id === 'owl' || this.data.id === 'ice_eagle';
    const isTelegraph = this.aiState === 'telegraph' || this.aiState === 'aoe_telegraph';

    if (isFlier) {
      const flapSpeed = isTelegraph ? 18 : 8.5 + speedNorm * 4.5;
      this.animPhase += dt * flapSpeed;
    } else {
      this.animPhase += dt * (2.6 + speedNorm * 8.5);
    }

    const fullAnimDist = isAndroid ? 28 : 45;
    const midAnimDist = isAndroid ? 60 : 85;
    const shouldAnimateJoints =
      distToPlayer < fullAnimDist ||
      (distToPlayer <= midAnimDist && (frameCounter + this.uid) % 3 === 0);

    if (shouldAnimateJoints) {
      const lungeProgress =
        this.lungeVisualTimer > 0 ? Math.sin((this.lungeVisualTimer / 0.22) * Math.PI) : 0;

      let bodyBobY = 0;
      let bodyPitch = 0;
      let bodyOffsetZ = lungeProgress * 0.42;

      if (this.staggeredTimer > 0) {
        // Slumped/kneeling staggered boss posture with dizzy wobble!
        bodyBobY = -0.26;
        bodyPitch = 0.28 + Math.sin(this.animPhase * 3.8) * 0.08;
        bodyOffsetZ = -0.14;
      } else if (this.aiState === 'aoe_telegraph') {
        bodyPitch = -0.28;
        bodyBobY = 0.22;
        bodyOffsetZ = -0.2;
      } else if (this.aiState === 'telegraph') {
        bodyOffsetZ = -0.22;
        bodyPitch = -0.16;
        bodyBobY = -0.06;
      } else if (this.stunTimer > 0) {
        bodyPitch = Math.sin(this.animPhase * 4) * 0.1;
      }

      if (isFlier) {
        const flapAngle = Math.sin(this.animPhase) * 0.62;
        bodyBobY += Math.sin(this.animPhase * 0.5) * 0.16 - lungeProgress * 0.7;
        bodyPitch += speedNorm * 0.16 + lungeProgress * 0.35;

        if (this.rig.wings) {
          this.rig.wings[0].rotation.z = flapAngle;
          this.rig.wings[1].rotation.z = -flapAngle;
        }
      } else if (this.data.id === 'rabbit' || this.data.id === 'frog') {
        const hop = Math.max(0, Math.sin(this.animPhase * 1.15)) * 0.42 * speedNorm;
        bodyBobY += hop;
        bodyPitch += Math.cos(this.animPhase * 1.15) * 0.18 * speedNorm;
        for (let i = 0; i < this.rig.limbs.length; i++) {
          const isFront = i < 2;
          this.rig.limbs[i].rotation.x = (isFront ? -1 : 1) * hop * 1.8;
        }
      } else {
        const swingAmp =
          this.data.id === 'turtle'
            ? 0.32
            : this.data.id === 'scorpion' ||
                this.data.id === 'crocodile' ||
                this.data.id === 'komodo'
              ? 0.45
              : 0.62;
        const swing = Math.sin(this.animPhase) * swingAmp * speedNorm;
        bodyBobY += Math.abs(Math.sin(this.animPhase)) * 0.06 * speedNorm;

        for (let i = 0; i < this.rig.limbs.length; i++) {
          const sign = i % 3 === 0 ? 1 : -1;
          this.rig.limbs[i].rotation.x = swing * sign;
        }
      }

      if (this.rig.tailPivot) {
        if (this.data.id === 'scorpion' || this.data.id === 'boss_emperor_scorpion') {
          this.rig.tailPivot.rotation.x = isTelegraph
            ? -0.35
            : lungeProgress * 0.75 + Math.sin(this.animPhase * 0.5) * 0.08;
        } else if (
          this.data.id === 'cobra' ||
          this.data.id === 'crocodile' ||
          this.data.id === 'komodo'
        ) {
          this.rig.tailPivot.rotation.y = Math.sin(this.animPhase * 1.4) * 0.42;
        } else {
          this.rig.tailPivot.rotation.y = Math.sin(this.animPhase * 1.2) * 0.25;
        }
      }

      if (this.rig.claws) {
        const pinch = isTelegraph
          ? 0.28
          : lungeProgress * -0.35 + Math.sin(this.animPhase * 0.7) * 0.08;
        this.rig.claws[0].rotation.y = pinch;
        this.rig.claws[1].rotation.y = -pinch;
      }

      this.rig.bodyGroup.position.set(0, bodyBobY, bodyOffsetZ);
      this.rig.bodyGroup.rotation.x = bodyPitch;
    }

    // 5. High-contrast non-boss red HP bar with golden trailing damage & zero-GC billboarding
    const hpRatio = Math.max(0, Math.min(1, this.hp / this.maxHp));
    const isAggroNearby =
      (this.aiState === 'chase' || this.aiState === 'telegraph') && distToPlayer < 26;
    const showHpBar =
      !this.data.isBoss &&
      this.alive &&
      distToPlayer <= 42 &&
      (hpRatio < 0.999 || isAggroNearby);

    if (this.rig.hpBarGroup.visible !== showHpBar) {
      this.rig.hpBarGroup.visible = showHpBar;
      if (showHpBar) {
        this.syncHpFillScale();
      }
    }

    if (showHpBar) {
      // Smoothly shrink yellow-white trailing damage bar toward current red HP fill
      if (this.trailHpRatio > hpRatio) {
        this.trailHpRatio += (hpRatio - this.trailHpRatio) * (1 - Math.exp(-5.5 * dt));
        if (this.trailHpRatio - hpRatio < 0.002) {
          this.trailHpRatio = hpRatio;
        }
      } else {
        this.trailHpRatio = hpRatio;
      }
      this.rig.hpBarTrail.scale.x = Math.max(0.001, this.trailHpRatio);

      // Zero-allocation screen-aligned billboarding
      this.rig.hpBarGroup.quaternion.copy(cameraQuaternion);
      TMP_INV_YAW_QUAT.setFromAxisAngle(TMP_UP, -this.facingYaw);
      this.rig.hpBarGroup.quaternion.premultiply(TMP_INV_YAW_QUAT);
    }
  }

  /** All geometries & materials are shared via AssetFactory — zero per-animal GPU disposal needed. */
  dispose(): void {
    this.dotEffects.clear();
  }

  private syncHpFillScale(): void {
    const ratio = Math.max(0, Math.min(1, this.hp / this.maxHp));
    this.rig.hpBarFill.scale.x = Math.max(0.001, ratio);
    if (this.trailHpRatio < ratio) {
      this.trailHpRatio = ratio;
      this.rig.hpBarTrail.scale.x = Math.max(0.001, ratio);
    }
  }
}
