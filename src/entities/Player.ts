import * as THREE from 'three';
import { getBiomeAt, type BiomeConfig } from '../data/biomes';
import type { AssetFactory, PlayerRigParts, SocketName } from '../core/AssetFactory';
import type { ComputedPlayerStats, EventBus } from '../core/EventBus';
import type { MoveVector } from '../core/InputManager';
import type { ChimeraAnimHandles } from '../systems/ChimeraRigBuilder';
import type { MutationAttackStyle } from '../systems/VfxSystem';
import type { CollisionRegistry, Position2D } from '../world/CollisionRegistry';
import { getHeight, getWaterDepth } from '../world/TerrainHeight';

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

const PLAYER_INVULN_DURATION = 0.4;
const PLAYER_REGEN_DELAY = 6.0;
const PLAYER_REGEN_RATE = 5.5;
const PLAYER_ATTACK_COOLDOWN = 0.36;
const PLAYER_ATTACK_ANIM_DURATION = 0.24;

/**
 * Controllable base human player with procedural locomotion/idle/melee animation,
 * combat stats, invulnerability frames, out-of-combat HP regeneration,
 * 2D sliding collision resolution, and 5 empty mutation sockets for Phase 3.
 */
export class Player {
  readonly mesh: THREE.Group;
  readonly sockets: Record<SocketName, THREE.Group>;
  readonly position = new THREE.Vector3();

  readonly radius = 0.48;
  moveSpeed = 10.5;
  maxHp = 100;
  hp = 100;
  xp = 0;
  attackDamage = 20;
  attackStyle: MutationAttackStyle = 'human';
  armor = 0;
  critChance = 0.05;
  dotDurationMult = 1.0;
  dotDamageMult = 1.0;
  knockbackResistance = 0;
  isDead = false;

  private readonly rig: PlayerRigParts;
  private readonly resolvedPos: Position2D = { x: 0, z: 0 };
  private readonly knockbackVel = new THREE.Vector2();
  private readonly dashVel = new THREE.Vector2();
  private _facingYaw = Math.PI;
  private walkCycle = 0;
  private idleCycle = 0;
  private currentSpeedRatio = 0;
  private _waterDepth = 0;
  private currentBiome: BiomeConfig | null = null;

  private chimeraHandles: ChimeraAnimHandles = {};
  private targetVisualScale = 1.0;
  private currentVisualScale = 1.0;

  private invulnTimer = 0;
  private timeSinceCombat = PLAYER_REGEN_DELAY;
  private attackCooldownTimer = 0;
  private attackAnimTimer = 0;
  private hitFlashTimer = 0;
  private evolutionGlowTimer = 0;
  private evolutionGlowColor = 0x5eead4;
  private shellGuardTimer = 0;
  private dashTimer = 0;
  private tailWhipTimer = 0;
  private leapTimer = 0;
  private leapDuration = 0;
  private leapHeight = 0;
  private leapStartPos = new THREE.Vector3();
  private leapEndPos = new THREE.Vector3();
  private onLeapLanded: (() => void) | null = null;
  private regenEmitAccum = 0;

  constructor(
    assets: AssetFactory,
    private readonly collisions: CollisionRegistry,
    private readonly events: EventBus,
  ) {
    this.rig = assets.createBaseHumanRig();
    this.mesh = this.rig.root;
    this.sockets = this.rig.sockets;

    const startY = getHeight(0, 0);
    this.position.set(0, startY, 0);
    this.mesh.position.copy(this.position);

    this.checkBiomeChange();
  }

  get facingYaw(): number {
    return this._facingYaw;
  }

  get isShellGuarded(): boolean {
    return this.shellGuardTimer > 0;
  }

  get isLeaping(): boolean {
    return this.leapTimer > 0;
  }

  get isMovingOnGround(): boolean {
    return !this.isDead && !this.isLeaping && this.currentSpeedRatio > 0.25;
  }

  get waterDepth(): number {
    return this._waterDepth;
  }

  setAttackStyle(style: MutationAttackStyle): void {
    this.attackStyle = style;
  }

  getSocket(name: SocketName): THREE.Group {
    return this.sockets[name];
  }

  getCurrentBiome(): BiomeConfig {
    return this.currentBiome ?? getBiomeAt(this.position.x, this.position.z);
  }

  setChimeraRig(handles: ChimeraAnimHandles, targetScale: number): void {
    this.chimeraHandles = handles;
    this.targetVisualScale = targetScale;
    if (this.chimeraHandles.shellGuardAura) {
      this.chimeraHandles.shellGuardAura.visible = this.shellGuardTimer > 0;
    }
  }

  applyComputedStats(stats: ComputedPlayerStats): void {
    const prevMax = this.maxHp;
    this.maxHp = stats.maxHp;
    this.attackDamage = stats.attack;
    this.moveSpeed = stats.speed;
    this.armor = stats.armor;
    this.critChance = stats.critChance;
    this.dotDurationMult = stats.dotDurationMult;
    this.dotDamageMult = stats.dotDamageMult;
    this.knockbackResistance = stats.knockbackResistance;

    if (!this.isDead) {
      // Preserve HP ratio & grant bonus HP when Max HP grows
      if (this.maxHp > prevMax) {
        this.hp = Math.min(this.maxHp, this.hp + (this.maxHp - prevMax));
      } else {
        this.hp = Math.min(this.maxHp, this.hp);
      }
      this.events.emit('player:healthChanged', {
        current: this.hp,
        max: this.maxHp,
      });
    }
  }

  heal(amount: number): void {
    if (this.isDead || amount <= 0) return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    this.events.emit('player:healthChanged', {
      current: this.hp,
      max: this.maxHp,
    });
  }

  triggerEvolutionGlow(colorHex: number): void {
    this.evolutionGlowColor = colorHex;
    this.evolutionGlowTimer = 0.45;
  }

  activateShellGuard(duration: number): void {
    this.shellGuardTimer = Math.max(this.shellGuardTimer, duration);
    if (this.chimeraHandles.shellGuardAura) {
      this.chimeraHandles.shellGuardAura.visible = true;
    }
  }

  triggerDash(dirX: number, dirZ: number, speed: number, duration: number, invuln = 0): void {
    this.dashVel.set(dirX * speed, dirZ * speed);
    this.dashTimer = duration;
    this._facingYaw = Math.atan2(dirX, dirZ);
    if (invuln > 0) {
      this.invulnTimer = Math.max(this.invulnTimer, invuln);
    }
    this.timeSinceCombat = 0;
  }

  triggerLeap(
    dirX: number,
    dirZ: number,
    distance: number,
    duration: number,
    height: number,
    onLanded: () => void,
  ): void {
    this._facingYaw = Math.atan2(dirX, dirZ);
    this.leapStartPos.copy(this.position);

    const rawEndX = this.position.x + dirX * distance;
    const rawEndZ = this.position.z + dirZ * distance;
    this.collisions.resolveCircle(rawEndX, rawEndZ, this.radius, this.resolvedPos);
    this.leapEndPos.set(
      this.resolvedPos.x,
      getHeight(this.resolvedPos.x, this.resolvedPos.z),
      this.resolvedPos.z,
    );

    this.leapDuration = duration;
    this.leapTimer = duration;
    this.leapHeight = height;
    this.onLeapLanded = onLanded;
    this.invulnTimer = Math.max(this.invulnTimer, duration + 0.12);
    this.timeSinceCombat = 0;
  }

  triggerTailWhip(): void {
    this.tailWhipTimer = 0.28;
    this.attackAnimTimer = Math.max(this.attackAnimTimer, 0.2);
    this.timeSinceCombat = 0;
  }

  /** Initiates a melee swing if off cooldown and alive, snapping facing toward aimYaw. */
  tryStartAttack(aimYaw?: number): boolean {
    if (this.isDead || this.attackCooldownTimer > 0 || this.isLeaping) return false;
    this.attackCooldownTimer = PLAYER_ATTACK_COOLDOWN;
    this.attackAnimTimer = PLAYER_ATTACK_ANIM_DURATION;
    this.timeSinceCombat = 0;

    if (aimYaw !== undefined) {
      this._facingYaw = aimYaw;
    }
    return true;
  }

  /**
   * Applies damage after dynamic Armor and Shell Guard mitigation, respecting brief i-frames.
   * Returns the actual damage applied (0 if blocked by i-frames or dead).
   */
  takeDamage(amount: number, dirX: number, dirZ: number, knockbackForce: number): number {
    if (this.isDead || this.invulnTimer > 0) return 0;

    let mitigated = amount * (1 - this.armor);
    if (this.shellGuardTimer > 0) {
      mitigated *= 0.4; // Shell Guard cuts incoming damage by 60%
    }
    const finalDamage = Math.max(1, Math.round(mitigated));

    this.hp = Math.max(0, this.hp - finalDamage);
    this.invulnTimer = PLAYER_INVULN_DURATION;
    this.hitFlashTimer = 0.16;
    this.timeSinceCombat = 0;

    const kbScale = (this.shellGuardTimer > 0 ? 0.35 : 1.0) * (1 - this.knockbackResistance);
    this.knockbackVel.x += dirX * knockbackForce * kbScale;
    this.knockbackVel.y += dirZ * knockbackForce * kbScale;

    this.events.emit('player:healthChanged', {
      current: this.hp,
      max: this.maxHp,
    });

    if (this.hp <= 0) {
      this.isDead = true;
      this.knockbackVel.set(0, 0);
      this.dashTimer = 0;
      this.leapTimer = 0;
      this.shellGuardTimer = 0;
      if (this.chimeraHandles.shellGuardAura) {
        this.chimeraHandles.shellGuardAura.visible = false;
      }
      this.events.emit('player:died', {});
    }

    return finalDamage;
  }

  addXp(delta: number): void {
    if (delta <= 0) return;
    this.xp += delta;
    this.events.emit('player:xpChanged', {
      xp: this.xp,
      delta,
    });
  }

  restoreState(x: number, z: number, hp: number, xp: number): void {
    this.isDead = false;
    this.invulnTimer = 0.6;
    this.hitFlashTimer = 0;
    this.evolutionGlowTimer = 0;
    this.shellGuardTimer = 0;
    this.dashTimer = 0;
    this.leapTimer = 0;
    this.onLeapLanded = null;
    this.attackCooldownTimer = 0;
    this.attackAnimTimer = 0;
    this.timeSinceCombat = PLAYER_REGEN_DELAY;
    this.knockbackVel.set(0, 0);
    this.dashVel.set(0, 0);

    this.xp = Math.max(0, Math.round(xp));
    this.hp = Math.max(1, Math.min(this.maxHp, hp));

    const y = getHeight(x, z);
    this.position.set(x, y, z);
    this.mesh.position.copy(this.position);
    this.rig.bodyPivot.rotation.set(0, 0, 0);

    this.checkBiomeChange();
    this.events.emit('player:healthChanged', {
      current: this.hp,
      max: this.maxHp,
    });
    this.events.emit('player:xpChanged', {
      xp: this.xp,
      delta: 0,
    });
  }

  respawn(): void {
    this.isDead = false;
    this.maxHp = 100;
    this.hp = this.maxHp;
    this.xp = 0;
    this.invulnTimer = 0.6;
    this.hitFlashTimer = 0;
    this.evolutionGlowTimer = 0;
    this.shellGuardTimer = 0;
    this.dashTimer = 0;
    this.leapTimer = 0;
    this.onLeapLanded = null;
    this.attackCooldownTimer = 0;
    this.attackAnimTimer = 0;
    this.timeSinceCombat = PLAYER_REGEN_DELAY;
    this.knockbackVel.set(0, 0);
    this.dashVel.set(0, 0);

    const startY = getHeight(0, 0);
    this.position.set(0, startY, 0);
    this._facingYaw = Math.PI;
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this._facingYaw;
    this.rig.bodyPivot.rotation.set(0, 0, 0);

    this.checkBiomeChange();
    this.events.emit('player:healthChanged', {
      current: this.hp,
      max: this.maxHp,
    });
    this.events.emit('player:xpChanged', {
      xp: 0,
      delta: 0,
    });
    this.events.emit('player:respawned', {});
  }

  update(dt: number, input: MoveVector, cameraYaw = Math.PI): void {
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    if (this.attackCooldownTimer > 0) this.attackCooldownTimer = Math.max(0, this.attackCooldownTimer - dt);
    if (this.attackAnimTimer > 0) this.attackAnimTimer = Math.max(0, this.attackAnimTimer - dt);
    if (this.hitFlashTimer > 0) this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    if (this.evolutionGlowTimer > 0) this.evolutionGlowTimer = Math.max(0, this.evolutionGlowTimer - dt);
    if (this.tailWhipTimer > 0) this.tailWhipTimer = Math.max(0, this.tailWhipTimer - dt);
    if (this.shellGuardTimer > 0) {
      this.shellGuardTimer = Math.max(0, this.shellGuardTimer - dt);
      if (this.shellGuardTimer <= 0 && this.chimeraHandles.shellGuardAura) {
        this.chimeraHandles.shellGuardAura.visible = false;
      }
    }

    // Smooth visual growth scale interpolation (1.0 -> 1.35)
    const scaleAlpha = 1 - Math.exp(-8 * dt);
    this.currentVisualScale += (this.targetVisualScale - this.currentVisualScale) * scaleAlpha;
    this.mesh.scale.setScalar(this.currentVisualScale);

    this.updateHitFlashVisual();

    if (this.isDead) {
      this.rig.bodyPivot.rotation.x += (Math.PI * 0.45 - this.rig.bodyPivot.rotation.x) * (1 - Math.exp(-10 * dt));
      this.rig.bodyPivot.position.y += (0.18 - this.rig.bodyPivot.position.y) * (1 - Math.exp(-10 * dt));
      return;
    }

    this.rig.bodyPivot.rotation.x = 0;

    // Out-of-combat HP regeneration after 6 seconds
    this.timeSinceCombat += dt;
    if (this.timeSinceCombat >= PLAYER_REGEN_DELAY && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + PLAYER_REGEN_RATE * dt);
      this.regenEmitAccum += dt;
      if (this.regenEmitAccum >= 0.15 || this.hp >= this.maxHp) {
        this.regenEmitAccum = 0;
        this.events.emit('player:healthChanged', {
          current: this.hp,
          max: this.maxHp,
        });
      }
    }

    // Handle Sky Dive parabolic leap override
    if (this.leapTimer > 0) {
      this.leapTimer = Math.max(0, this.leapTimer - dt);
      const t = 1 - this.leapTimer / Math.max(0.01, this.leapDuration);
      const arcY = Math.sin(t * Math.PI) * this.leapHeight;

      this.position.lerpVectors(this.leapStartPos, this.leapEndPos, t);
      this.position.y = getHeight(this.position.x, this.position.z) + arcY;
      this.mesh.position.copy(this.position);
      this.mesh.rotation.y = this._facingYaw;
      this.checkBiomeChange();

      this.currentSpeedRatio = 1;
      this.updateProceduralAnimation(dt);

      if (this.leapTimer <= 0) {
        this.position.y = getHeight(this.position.x, this.position.z);
        this.mesh.position.copy(this.position);
        const cb = this.onLeapLanded;
        this.onLeapLanded = null;
        cb?.();
      }
      return;
    }

    // Transform local WASD / joystick input relative to camera horizontal look yaw
    const forwardInput = -input.z;
    const rightInput = input.x;
    const camFwdX = Math.sin(cameraYaw);
    const camFwdZ = Math.cos(cameraYaw);
    const camRightX = -Math.cos(cameraYaw);
    const camRightZ = Math.sin(cameraYaw);

    let worldMoveX = camFwdX * forwardInput + camRightX * rightInput;
    let worldMoveZ = camFwdZ * forwardInput + camRightZ * rightInput;
    const inputMag = Math.hypot(worldMoveX, worldMoveZ);
    if (inputMag > 1) {
      worldMoveX /= inputMag;
      worldMoveZ /= inputMag;
    }
    const clampedMag = Math.min(1, inputMag);
    const isDashing = this.dashTimer > 0;
    const hasKnockback = this.knockbackVel.lengthSq() > 0.01;

    if (isDashing) {
      this.dashTimer = Math.max(0, this.dashTimer - dt);
    }

    let movedDist = 0;

    this._waterDepth = getWaterDepth(this.position.x, this.position.z);

    if (clampedMag > 0.01 || isDashing || hasKnockback) {
      const moveScale = this.attackAnimTimer > 0.12 ? 0.65 : 1.0;
      // Shallow water wading drag (~0.82x), structured for Phase 9 amphibious DNA bypass
      const waterDrag = this._waterDepth > 0.15 ? 0.82 : 1.0;
      const vx =
        (isDashing ? this.dashVel.x : worldMoveX * this.moveSpeed * moveScale * waterDrag) +
        this.knockbackVel.x;
      const vz =
        (isDashing ? this.dashVel.y : worldMoveZ * this.moveSpeed * moveScale * waterDrag) +
        this.knockbackVel.y;

      const targetX = this.position.x + vx * dt;
      const targetZ = this.position.z + vz * dt;

      this.collisions.resolveCircle(targetX, targetZ, this.radius, this.resolvedPos);

      const dx = this.resolvedPos.x - this.position.x;
      const dz = this.resolvedPos.z - this.position.z;
      movedDist = Math.hypot(dx, dz);

      this.position.x = this.resolvedPos.x;
      this.position.z = this.resolvedPos.z;
      this.position.y = getHeight(this.position.x, this.position.z);
      this._waterDepth = getWaterDepth(this.position.x, this.position.z);

      this.knockbackVel.multiplyScalar(Math.exp(-10 * dt));
      if (this.knockbackVel.lengthSq() < 0.01) {
        this.knockbackVel.set(0, 0);
      }

      if (!isDashing && clampedMag > 0.01 && this.attackAnimTimer <= 0.04) {
        const targetYaw = Math.atan2(worldMoveX, worldMoveZ);
        const turnAlpha = 1 - Math.exp(-13 * dt);
        this._facingYaw = lerpAngle(this._facingYaw, targetYaw, turnAlpha);
      }

      this.checkBiomeChange();
    } else {
      this.position.y = getHeight(this.position.x, this.position.z);
    }

    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this._facingYaw;

    const actualSpeedRatio =
      dt > 0 && (clampedMag > 0.01 || isDashing)
        ? Math.min(1.2, movedDist / (this.moveSpeed * dt + 1e-5))
        : 0;
    const blendAlpha = 1 - Math.exp(-12 * dt);
    this.currentSpeedRatio += (actualSpeedRatio - this.currentSpeedRatio) * blendAlpha;

    this.updateProceduralAnimation(dt);
  }

  private updateProceduralAnimation(dt: number): void {
    this.idleCycle += dt * 2.4;
    const moveRatio = this.currentSpeedRatio;

    if (moveRatio > 0.03) {
      this.walkCycle += dt * (7.5 + moveRatio * 4.5);
    }

    const swing = Math.sin(this.walkCycle) * 0.78 * moveRatio;
    const bob = Math.abs(Math.sin(this.walkCycle)) * 0.075 * moveRatio;

    // Idle breathing fades out smoothly while running
    const idleWeight = 1 - moveRatio;
    const breath = Math.sin(this.idleCycle) * 0.03 * idleWeight;
    const idleArmSway = Math.sin(this.idleCycle * 0.75) * 0.05 * idleWeight;

    // Legs swing opposite each other
    this.rig.leftLegPivot.rotation.x = swing;
    this.rig.rightLegPivot.rotation.x = -swing;

    // Arms counter-swing opposite to legs, blended with melee swing when attacking
    this.rig.leftArmPivot.rotation.x = -swing * 0.85 + idleArmSway;
    this.rig.rightArmPivot.rotation.x = swing * 0.85 - idleArmSway;
    this.rig.leftArmPivot.rotation.z = 0.08 + breath * 0.8;
    this.rig.rightArmPivot.rotation.z = -0.08 - breath * 0.8;

    let torsoTwistY = 0;
    let attackLeanX = 0;
    if (this.attackAnimTimer > 0) {
      const progress = 1 - this.attackAnimTimer / PLAYER_ATTACK_ANIM_DURATION;
      const slashArc = Math.sin(progress * Math.PI);

      if (this.attackStyle === 'bear') {
        // Wide two-armed heavy grizzly double claw swipe
        this.rig.rightArmPivot.rotation.x = -1.75 * slashArc;
        this.rig.leftArmPivot.rotation.x = -1.65 * slashArc;
        this.rig.rightArmPivot.rotation.z = -0.55 - (progress - 0.5) * 1.5;
        this.rig.leftArmPivot.rotation.z = 0.55 + (progress - 0.5) * 1.5;
        attackLeanX = 0.22 * slashArc;
      } else if (this.attackStyle === 'venom') {
        // Rapid whip lash with subtle arm counterbalance
        this.rig.rightArmPivot.rotation.x = -1.1 * slashArc;
        this.rig.leftArmPivot.rotation.x = 0.65 * slashArc;
        torsoTwistY = (0.5 - progress) * 1.15;
        attackLeanX = 0.16 * slashArc;
      } else if (this.attackStyle === 'feral') {
        // Aggressive forward lunge/headbutt snap
        this.rig.rightArmPivot.rotation.x = -1.25 * slashArc;
        this.rig.leftArmPivot.rotation.x = -1.1 * slashArc;
        attackLeanX = 0.34 * slashArc;
      } else {
        // Clean human single-arm slash
        this.rig.rightArmPivot.rotation.x = -1.55 * slashArc;
        this.rig.rightArmPivot.rotation.z = -0.35 - (progress - 0.5) * 1.45;
        this.rig.leftArmPivot.rotation.x = 0.45 * slashArc;
        torsoTwistY = (0.5 - progress) * 0.95;
      }
    }

    // Subtle body bounce and forward lean while moving
    this.rig.bodyPivot.position.y = bob;
    this.rig.torsoGroup.position.y = 0.88 + breath * 0.45;
    this.rig.torsoGroup.scale.set(1 + breath * 0.4, 1 + breath, 1 + breath * 0.4);
    this.rig.torsoGroup.rotation.x = moveRatio * 0.11 + attackLeanX;
    this.rig.torsoGroup.rotation.y = torsoTwistY;
    this.rig.headGroup.rotation.x = -moveRatio * 0.06;

    // Animate modular Chimera appendages smoothly
    if (this.chimeraHandles.eagleWings) {
      const [leftWing, rightWing] = this.chimeraHandles.eagleWings;
      const flapFreq = this.isLeaping ? 2.6 : 1.0;
      const flapAmp = this.isLeaping ? 0.55 : 0.12 + moveRatio * 0.3;
      const flap = Math.sin(this.idleCycle * 2.4 * flapFreq) * flapAmp;
      leftWing.rotation.z = flap;
      rightWing.rotation.z = -flap;
      leftWing.rotation.y = -0.15 + moveRatio * 0.12;
      rightWing.rotation.y = 0.15 - moveRatio * 0.12;
    }

    if (this.chimeraHandles.bearArms) {
      const [leftBear, rightBear] = this.chimeraHandles.bearArms;
      leftBear.rotation.copy(this.rig.leftArmPivot.rotation);
      rightBear.rotation.copy(this.rig.rightArmPivot.rotation);
    }

    if (this.chimeraHandles.scorpionTail) {
      const whip = this.tailWhipTimer > 0 ? Math.sin((this.tailWhipTimer / 0.28) * Math.PI) * 0.92 : 0;
      this.chimeraHandles.scorpionTail.rotation.x = whip + Math.sin(this.idleCycle * 1.1) * 0.08;
    }

    if (this.chimeraHandles.cobraTail) {
      const swayAmp = 0.14 + moveRatio * 0.28;
      this.chimeraHandles.cobraTail.rotation.y = Math.sin(this.idleCycle * 2.2) * swayAmp;
    }

    if (this.chimeraHandles.shellGuardAura && this.chimeraHandles.shellGuardAura.visible) {
      this.chimeraHandles.shellGuardAura.rotation.y += dt * 1.8;
      const pulse = 1.0 + Math.sin(this.idleCycle * 4) * 0.04;
      this.chimeraHandles.shellGuardAura.scale.set(pulse, pulse * 1.05, pulse);
    }
  }

  private updateHitFlashVisual(): void {
    const isHit = this.hitFlashTimer > 0;
    const isEvo = this.evolutionGlowTimer > 0;
    for (let i = 0; i < this.rig.materials.length; i++) {
      const mat = this.rig.materials[i];
      if (isHit) {
        mat.emissive.setHex(0xff3b30);
        mat.emissiveIntensity = 0.72;
      } else if (isEvo) {
        mat.emissive.setHex(this.evolutionGlowColor);
        mat.emissiveIntensity = (this.evolutionGlowTimer / 0.45) * 0.75;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }
  }

  private checkBiomeChange(): void {
    const nextBiome = getBiomeAt(this.position.x, this.position.z);
    if (!this.currentBiome || this.currentBiome.id !== nextBiome.id) {
      const previousBiome = this.currentBiome;
      this.currentBiome = nextBiome;
      this.events.emit('biome:changed', {
        biome: nextBiome,
        previousBiome,
      });
    }
  }
}
