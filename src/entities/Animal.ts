import * as THREE from 'three';
import type { AnimalData } from '../data/animals';
import type { AnimalRigParts, AssetFactory } from '../core/AssetFactory';
import { TextureFactory } from '../core/TextureFactory';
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

let nextAnimalUid = 1;

/**
 * Runtime entity representing a single low-poly wildlife creature.
 * Manages HP, hit flash, telegraph visual pulse, procedural locomotion, and mini overhead HP bar.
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
  lungeVisualTimer = 0;
  voiceProximityTimer = 2.5 + Math.random() * 7.5;
  voiceChaseTimer = 0;

  private readonly rig: AnimalRigParts;
  private readonly dotEffects = new Map<DotKind, ActiveDotEffect>();
  private hitFlashTimer = 0;
  private animPhase: number;
  private readonly hpFillMat: THREE.MeshBasicMaterial;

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
    this.maxHp = Math.round(data.maxHp * hpMult);
    this.hp = this.maxHp;
    this.effectiveAttack = Math.round(data.attack * atkMult);
    this.effectiveSpeed = data.speed * spdMult;
    this.homePos = { x: spawnX, z: spawnZ };
    this.patrolTargetX = spawnX;
    this.patrolTargetZ = spawnZ;
    this.facingYaw = Math.random() * Math.PI * 2;
    this.animPhase = Math.random() * Math.PI * 2;

    this.rig = assets.createAnimalRig(data);
    this.mesh = this.rig.root;
    this.hpFillMat = this.rig.hpBarFill.material as THREE.MeshBasicMaterial;

    const y = getHeight(spawnX, spawnZ) + data.hoverHeight;
    this.position.set(spawnX, y, spawnZ);
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.facingYaw;
  }

  get hpBarWorldHeight(): number {
    return this.rig.hpBarHeight;
  }

  /** Applies damage, triggers white hit flash & knockback, returns true if killed. */
  takeDamage(amount: number, dirX: number, dirZ: number, knockbackForce: number): boolean {
    if (!this.alive) return false;

    const effectiveAmount = this.armorShredTimer > 0 ? Math.round(amount * 1.3) : amount;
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

    this.updateHpBarVisual();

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

  /** Slows enemy movement speed by 45% (from Silent Swoop / Death Roll). */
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
    if (this.rig.nightEyes) {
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
        this.updateHpBarVisual();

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

  updateVisuals(dt: number, cameraQuaternion: THREE.Quaternion): void {
    // Sync root transform
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this.facingYaw;

    // Timers
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    }
    if (this.lungeVisualTimer > 0) {
      this.lungeVisualTimer = Math.max(0, this.lungeVisualTimer - dt);
    }

    // Emissive state priority: hit flash (white) > stun (amber) > AoE telegraph > melee telegraph > idle
    if (this.hitFlashTimer > 0) {
      this.rig.material.emissive.setHex(0xffffff);
      this.rig.material.emissiveIntensity = 0.85;
    } else if (this.stunTimer > 0) {
      this.rig.material.emissive.setHex(0xfacc15);
      this.rig.material.emissiveIntensity = 0.45 + Math.abs(Math.sin(this.animPhase * 3)) * 0.25;
    } else if (this.aiState === 'aoe_telegraph') {
      const pulse = 0.55 + Math.abs(Math.sin(this.aoeTelegraphTimer * 24)) * 0.45;
      this.rig.material.emissive.setHex(this.data.bossThemeColor ?? 0xf97316);
      this.rig.material.emissiveIntensity = pulse;
    } else if (this.aiState === 'telegraph') {
      const pulse = 0.45 + Math.abs(Math.sin(this.telegraphTimer * 28)) * 0.5;
      this.rig.material.emissive.setHex(0xff3b2f);
      this.rig.material.emissiveIntensity = pulse;
    } else {
      this.rig.material.emissive.setHex(0x000000);
      this.rig.material.emissiveIntensity = 0;
    }

    // Procedural locomotion & attack pose
    const speedNorm = Math.min(1.25, this.currentSpeed / Math.max(1, this.data.speed));
    this.animPhase += dt * (2.6 + speedNorm * 8.5);

    const isTelegraph = this.aiState === 'telegraph' || this.aiState === 'aoe_telegraph';
    const lungeProgress = this.lungeVisualTimer > 0 ? Math.sin((this.lungeVisualTimer / 0.22) * Math.PI) : 0;

    let bodyBobY = 0;
    let bodyPitch = 0;
    let bodyOffsetZ = lungeProgress * 0.42;

    if (this.aiState === 'aoe_telegraph') {
      // Dramatic rear-up / gather pose before Boss AoE slam or nova
      bodyPitch = -0.28;
      bodyBobY = 0.22;
      bodyOffsetZ = -0.2;
    } else if (this.aiState === 'telegraph') {
      bodyOffsetZ = -0.22;
      bodyPitch = -0.16;
      bodyBobY = -0.06;
    } else if (this.stunTimer > 0) {
      // Slight dazed wobble while stunned
      bodyPitch = Math.sin(this.animPhase * 4) * 0.1;
    }

    if (this.data.id === 'eagle' || this.data.id === 'owl') {
      // Continuous wing flapping & gentle hover bob
      const flapSpeed = isTelegraph ? 18 : 8.5 + speedNorm * 4.5;
      this.animPhase += dt * (flapSpeed - (2.6 + speedNorm * 8.5));
      const flapAngle = Math.sin(this.animPhase) * 0.62;
      bodyBobY += Math.sin(this.animPhase * 0.5) * 0.16 - lungeProgress * 0.7;
      bodyPitch += speedNorm * 0.16 + lungeProgress * 0.35;

      if (this.rig.wings) {
        this.rig.wings[0].rotation.z = flapAngle;
        this.rig.wings[1].rotation.z = -flapAngle;
      }
    } else if (this.data.id === 'rabbit' || this.data.id === 'frog') {
      // Hopping cycle
      const hop = Math.max(0, Math.sin(this.animPhase * 1.15)) * 0.42 * speedNorm;
      bodyBobY += hop;
      bodyPitch += Math.cos(this.animPhase * 1.15) * 0.18 * speedNorm;
      for (let i = 0; i < this.rig.limbs.length; i++) {
        const isFront = i < 2;
        this.rig.limbs[i].rotation.x = (isFront ? -1 : 1) * hop * 1.8;
      }
    } else {
      // Quadruped / hexapod limb swing
      const swingAmp =
        this.data.id === 'turtle'
          ? 0.32
          : this.data.id === 'scorpion' || this.data.id === 'crocodile' || this.data.id === 'komodo'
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
      const pinch = isTelegraph ? 0.28 : lungeProgress * -0.35 + Math.sin(this.animPhase * 0.7) * 0.08;
      this.rig.claws[0].rotation.y = pinch;
      this.rig.claws[1].rotation.y = -pinch;
    }

    this.rig.bodyGroup.position.set(0, bodyBobY, bodyOffsetZ);
    this.rig.bodyGroup.rotation.x = bodyPitch;

    // Billboard overhead HP bar toward camera when damaged
    if (this.rig.hpBarGroup.visible) {
      this.rig.hpBarGroup.quaternion.copy(cameraQuaternion);
      // Cancel parent yaw so billboard stays perfectly screen-aligned
      this.rig.hpBarGroup.rotation.order = 'YXZ';
      this.rig.hpBarGroup.quaternion.premultiply(
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -this.facingYaw),
      );
    }
  }

  dispose(): void {
    TextureFactory.getInstance().unregisterMaterial(this.rig.material);
    this.rig.material.dispose();
    this.hpFillMat.dispose();
    if (this.rig.nightEyes) {
      (this.rig.nightEyes.material as THREE.Material).dispose();
    }
  }

  private updateHpBarVisual(): void {
    const ratio = Math.max(0, Math.min(1, this.hp / this.maxHp));
    // Biome Bosses use the dedicated contextual Boss HUD Bar instead of tiny overhead bars
    this.rig.hpBarGroup.visible = !this.data.isBoss && this.alive && ratio < 0.999;
    this.rig.hpBarFill.scale.x = Math.max(0.001, ratio);

    if (ratio > 0.5) {
      this.hpFillMat.color.setHex(0x4ade80);
    } else if (ratio > 0.25) {
      this.hpFillMat.color.setHex(0xfacc15);
    } else {
      this.hpFillMat.color.setHex(0xef4444);
    }
  }
}
