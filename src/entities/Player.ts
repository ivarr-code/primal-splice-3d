import * as THREE from 'three';
import type { BeastPosture, BodyZone } from '../data/animals';
import { getBiomeAt, isInSnowBiome, type BiomeConfig } from '../data/biomes';
import type { AssetFactory, PlayerRigParts, SocketName } from '../core/AssetFactory';
import type { ComputedPlayerStats, EventBus } from '../core/EventBus';
import type { MoveVector } from '../core/InputManager';
import type { ChimeraAnimHandles } from '../systems/ChimeraRigBuilder';
import type { MutationAttackStyle } from '../systems/VfxSystem';
import type { CollisionRegistry, Position2D } from '../world/CollisionRegistry';
import {
  getHeight,
  getWaterDepth,
  isNearWarmHeatSource,
  isOnFrozenIce,
} from '../world/TerrainHeight';

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

const PLAYER_INVULN_DURATION = 0.4;
const PLAYER_REGEN_DELAY = 6.0;
const PLAYER_REGEN_RATE = 5.5;
const PLAYER_ATTACK_COOLDOWN = 0.24;
const PLAYER_ATTACK_ANIM_DURATION = 0.24;
const STAMINA_BASE_REGEN_RATE = 30.0;
const STAMINA_NORMAL_DELAY = 0.6;
const STAMINA_EXHAUSTED_DELAY = 1.15;
const DODGE_DURATION = 0.38;
const DODGE_COOLDOWN = 0.45;
const DODGE_IFRAME_START = 0.03;
const DODGE_IFRAME_END = 0.27;
const ROLL_PIVOT_REST_Y = 0.85;
export const DODGE_STAMINA_COST = 24;

function smooth01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export type AttackAnimVariant = 1 | 2 | 3 | 4;

export type CutscenePoseMode = 'none' | 'showcase' | 'agony' | 'roar';

interface PosturePoseConfig {
  bodyDropY: number;
  torsoPitch: number;
  torsoScaleX: number;
  armScaleY: number;
  armBasePitch: number;
  armSplayZ: number;
  headCounterPitch: number;
  legBasePitch: number;
  legSplayZ: number;
}

const POSTURE_CONFIGS: Readonly<Record<BeastPosture, PosturePoseConfig>> = {
  humanoid: {
    bodyDropY: 0,
    torsoPitch: 0,
    torsoScaleX: 1.0,
    armScaleY: 1.0,
    armBasePitch: 0,
    armSplayZ: 0.08,
    headCounterPitch: 0,
    legBasePitch: 0,
    legSplayZ: 0,
  },
  quadruped: {
    bodyDropY: -0.18,
    torsoPitch: 1.22,
    torsoScaleX: 1.04,
    armScaleY: 1.28,
    armBasePitch: -1.2,
    armSplayZ: 0.06,
    headCounterPitch: -1.08,
    legBasePitch: 0.22,
    legSplayZ: 0.05,
  },
  hunched: {
    bodyDropY: -0.07,
    torsoPitch: 0.62,
    torsoScaleX: 1.18,
    armScaleY: 1.26,
    armBasePitch: -0.5,
    armSplayZ: 0.16,
    headCounterPitch: -0.52,
    legBasePitch: 0.1,
    legSplayZ: 0.08,
  },
  low_prowl: {
    bodyDropY: -0.28,
    torsoPitch: 1.32,
    torsoScaleX: 1.1,
    armScaleY: 1.08,
    armBasePitch: -1.16,
    armSplayZ: 0.44,
    headCounterPitch: -1.16,
    legBasePitch: 0.3,
    legSplayZ: 0.36,
  },
  agile: {
    bodyDropY: -0.05,
    torsoPitch: 0.34,
    torsoScaleX: 0.98,
    armScaleY: 1.02,
    armBasePitch: -0.22,
    armSplayZ: 0.12,
    headCounterPitch: -0.26,
    legBasePitch: 0.14,
    legSplayZ: 0.04,
  },
};

/**
 * Controllable Chimera player supporting 5 dynamically-blended beast postures
 * (humanoid, quadruped, hunched, low_prowl, agile), procedural gait per posture,
 * amphibious water locomotion, stealth & attack buffs, and Mutation Cutscene poses.
 */
export class Player {
  readonly mesh: THREE.Group;
  readonly sockets: Record<SocketName, THREE.Group>;
  readonly position = new THREE.Vector3();

  readonly radius = 0.48;
  moveSpeed = 10.5;
  maxHp = 100;
  hp = 100;
  maxStamina = 100;
  stamina = 100;
  staminaRegenMult = 1.0;
  dominantArmColor = 0x5eead4;
  isExhausted = false;
  xp = 0;
  attackDamage = 20;
  attackStyle: MutationAttackStyle = 'human';
  armor = 0;
  critChance = 0.05;
  dotDurationMult = 1.0;
  dotDamageMult = 1.0;
  knockbackResistance = 0;
  posture: BeastPosture = 'humanoid';
  isAmphibious = false;
  waterSpeedBonus = 0;
  waterRegenRate = 0;
  nightDamageMult = 1.0;
  lifestealPct = 0;
  coldResist = false;
  snowSpeedBonus = 0;
  chillOnHit = false;
  bonusDamageVsSlowed = 0;
  passiveRegenDisabled = false;
  coldLevel = 0;
  isDead = false;

  private readonly rig: PlayerRigParts;
  private readonly resolvedPos: Position2D = { x: 0, z: 0 };
  private readonly knockbackVel = new THREE.Vector2();
  private readonly dashVel = new THREE.Vector2();
  private readonly iceVel = new THREE.Vector2();
  private _facingYaw = Math.PI;
  private lastEmittedCold = -1;
  private lastEmittedWarming = false;
  private walkCycle = 0;
  private idleCycle = 0;
  private currentSpeedRatio = 0;
  private _waterDepth = 0;
  private currentBiome: BiomeConfig | null = null;

  private chimeraHandles: ChimeraAnimHandles = { wings: [], arms: [], swayTails: [] };
  private targetVisualScale = 1.0;
  private currentVisualScale = 1.0;

  // Smoothly interpolated active posture pose parameters
  private readonly poseCur: PosturePoseConfig = { ...POSTURE_CONFIGS.humanoid };

  // Cutscene pose & elastic socket pop-in
  private cutscenePose: CutscenePoseMode = 'none';
  private cutsceneTargetZone: BodyZone = 'arms';
  private cutsceneIntensity = 0;
  private cutsceneClock = 0;
  private showcaseYawOffset = 0;
  private socketPopTimer = 0;

  private invulnTimer = 0;
  private timeSinceCombat = PLAYER_REGEN_DELAY;
  private attackCooldownTimer = 0;
  private attackAnimTimer = 0;
  private attackAnimDuration = PLAYER_ATTACK_ANIM_DURATION;
  private attackVariant: AttackAnimVariant = 1;
  private hitFlashTimer = 0;
  private evolutionGlowTimer = 0;
  private evolutionGlowColor = 0x5eead4;
  private shellGuardTimer = 0;
  private stealthTimer = 0;
  private attackBuffTimer = 0;
  private attackBuffBonus = 0;
  private counterAuraActive = false;
  private dashTimer = 0;
  private dodgeTimer = 0;
  private dodgeElapsed = 0;
  private dodgeCooldownTimer = 0;
  private dodgeShoulderSide: -1 | 1 = 1;
  private dodgeLandDustPending = false;
  private dodgeLandDustTriggered = false;
  private readonly dodgeVel = new THREE.Vector2();
  private staminaRegenDelayTimer = 0;
  private lastEmittedStamina = -1;
  private lastEmittedMaxStamina = -1;
  private lastEmittedExhausted = false;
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

  get isStealthed(): boolean {
    return this.stealthTimer > 0;
  }

  get effectiveAttackDamage(): number {
    return Math.round(this.attackDamage * (1 + (this.attackBuffTimer > 0 ? this.attackBuffBonus : 0)));
  }

  get isLeaping(): boolean {
    return this.leapTimer > 0;
  }

  get isDodging(): boolean {
    return this.dodgeTimer > 0;
  }

  /** True strictly inside the 0.03s–0.27s Dodge-Roll Invincibility Frame window! */
  get isInDodgeIFrame(): boolean {
    return (
      this.dodgeTimer > 0 &&
      this.dodgeElapsed >= DODGE_IFRAME_START &&
      this.dodgeElapsed <= DODGE_IFRAME_END
    );
  }

  get dodgeCooldownRemaining(): number {
    return this.dodgeCooldownTimer;
  }

  get dodgeCooldownTotal(): number {
    return DODGE_COOLDOWN;
  }

  get isMovingOnGround(): boolean {
    if (this.isDead || this.isLeaping) return false;
    // Emit ground dust/water splash continuously during mid-roll contact as well as normal running!
    if (this.isDodging) {
      const t = this.dodgeElapsed / DODGE_DURATION;
      return t >= 0.14 && t <= 0.82;
    }
    return this.currentSpeedRatio > 0.25;
  }

  /** Consumes one-shot dodge landing dust burst trigger when rising out of the roll (t >= 0.84). */
  consumeDodgeLandDust(): boolean {
    if (!this.dodgeLandDustPending) return false;
    this.dodgeLandDustPending = false;
    return true;
  }

  /** Cleanly aborts any active dodge & restores rollPivot/knee/elbow transforms (zero stuck poses!). */
  cancelDodgeAndResetPose(): void {
    this.dodgeTimer = 0;
    this.dodgeElapsed = 0;
    this.dodgeVel.set(0, 0);
    this.dodgeLandDustPending = false;
    this.dodgeLandDustTriggered = false;
    this.resetRollJoints();
  }

  private resetRollJoints(): void {
    this.rig.rollPivot.position.set(0, ROLL_PIVOT_REST_Y, 0);
    this.rig.rollPivot.rotation.set(0, 0, 0);
    this.rig.leftKneePivot.rotation.set(0, 0, 0);
    this.rig.rightKneePivot.rotation.set(0, 0, 0);
    this.rig.leftElbowPivot.rotation.set(0, 0, 0);
    this.rig.rightElbowPivot.rotation.set(0, 0, 0);
    if (this.socketPopTimer <= 0) {
      this.rig.legMutateLeft.scale.set(1, 1, 1);
      this.rig.legMutateRight.scale.set(1, 1, 1);
    }
  }

  get waterDepth(): number {
    return this._waterDepth;
  }

  get visualScale(): number {
    return this.currentVisualScale;
  }

  setAttackStyle(style: MutationAttackStyle): void {
    this.attackStyle = style;
  }

  getSocket(name: SocketName): THREE.Group {
    return this.sockets[name];
  }

  getRig(): PlayerRigParts {
    return this.rig;
  }

  /** Explicitly toggles base human body parts (used by True Limb Swapping & 0/5 reset). */
  setBasePartVisibility(vis: {
    arms?: boolean;
    head?: boolean;
    legs?: boolean;
    torso?: boolean;
  }): void {
    if (vis.arms !== undefined) {
      this.rig.baseLeftArmVisual.visible = vis.arms;
      this.rig.baseRightArmVisual.visible = vis.arms;
    }
    if (vis.head !== undefined) {
      this.rig.baseHeadVisual.visible = vis.head;
    }
    if (vis.legs !== undefined) {
      this.rig.baseLeftLegVisual.visible = vis.legs;
      this.rig.baseRightLegVisual.visible = vis.legs;
    }
    if (vis.torso !== undefined) {
      this.rig.baseTorsoVisual.visible = vis.torso;
    }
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

  /** Triggers elastic scale pop-in on all 5 sockets (used at Mutation Cutscene Phase 3 peak). */
  triggerSocketPop(): void {
    this.socketPopTimer = 0.42;
  }

  /** Smooth extra Y-rotation used in Full-Body Showcase (e.g., turning 3/4 rear when previewing back_tail). */
  setShowcaseYawOffset(offsetRad: number): void {
    this.showcaseYawOffset = offsetRad;
  }

  /** Controls procedural showcase, zone-specific agony tremor & fierce roar pose during Mutation UI/Cutscene. */
  setCutscenePose(pose: CutscenePoseMode, intensity = 1, targetZone?: BodyZone): void {
    this.cutscenePose = pose;
    this.cutsceneIntensity = intensity;
    if (pose !== 'none') {
      this.cancelDodgeAndResetPose();
    }
    if (targetZone) {
      this.cutsceneTargetZone = targetZone;
    }
    if (pose === 'none') {
      this.cutsceneClock = 0;
      this.showcaseYawOffset = 0;
      this.resetRollJoints();
    }
  }

  /** Animates only the player skeleton & sockets while world simulation is frozen during Selector/Cutscene. */
  updateCutsceneAnimation(dt: number, skipFlashOverride = false): void {
    this.cutsceneClock += dt;
    this.evolutionGlowTimer = Math.max(0, this.evolutionGlowTimer - dt);
    this.updatePostureBlend(dt, 9.5);
    this.updateSocketPop(dt);

    const scaleAlpha = 1 - Math.exp(-9 * dt);
    this.currentVisualScale += (this.targetVisualScale - this.currentVisualScale) * scaleAlpha;
    this.mesh.scale.setScalar(this.currentVisualScale);
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y =
      this._facingYaw + (this.cutscenePose === 'showcase' ? this.showcaseYawOffset : 0);

    this.updateProceduralAnimation(dt);
    if (!skipFlashOverride) {
      this.updateHitFlashVisual();
    }
  }

  grantInvulnerability(duration: number): void {
    this.invulnTimer = Math.max(this.invulnTimer, duration);
  }

  applyComputedStats(stats: ComputedPlayerStats): void {
    const prevMax = this.maxHp;
    this.maxHp = stats.maxHp;
    this.maxStamina = stats.maxStamina ?? 100;
    this.staminaRegenMult = stats.staminaRegenMult ?? 1.0;
    this.dominantArmColor = stats.dominantArmColor ?? 0x5eead4;
    this.stamina = Math.min(this.maxStamina, this.stamina);
    this.emitStaminaState(true);
    this.attackDamage = stats.attack;
    this.moveSpeed = stats.speed;
    this.armor = stats.armor;
    this.critChance = stats.critChance;
    this.dotDurationMult = stats.dotDurationMult;
    this.dotDamageMult = stats.dotDamageMult;
    this.knockbackResistance = stats.knockbackResistance;
    this.posture = stats.posture;
    this.isAmphibious = stats.isAmphibious;
    this.waterSpeedBonus = stats.waterSpeedBonus;
    this.waterRegenRate = stats.waterRegenRate;
    this.nightDamageMult = stats.nightDamageMult;
    this.lifestealPct = stats.lifestealPct;
    this.coldResist = stats.coldResist;
    this.snowSpeedBonus = stats.snowSpeedBonus;
    this.chillOnHit = stats.chillOnHit;
    this.bonusDamageVsSlowed = stats.bonusDamageVsSlowed;

    if (!this.isDead) {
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
    this.evolutionGlowTimer = 0.55;
  }

  activateShellGuard(duration: number): void {
    this.shellGuardTimer = Math.max(this.shellGuardTimer, duration);
    if (this.chimeraHandles.shellGuardAura) {
      this.chimeraHandles.shellGuardAura.visible = true;
    }
  }

  /** Semi-transparent Panther Shadow Stalk stealth (first strike guaranteed Crit). */
  activateStealth(duration: number): void {
    this.stealthTimer = Math.max(this.stealthTimer, duration);
    this.setStealthVisual(true);
  }

  consumeStealthCrit(): boolean {
    if (this.stealthTimer <= 0) return false;
    this.stealthTimer = 0;
    this.setStealthVisual(false);
    return true;
  }

  /** Temporary Sovereign Roar attack buff (+25% for 5s). */
  activateAttackBuff(bonusPct: number, duration: number): void {
    this.attackBuffBonus = Math.max(this.attackBuffBonus, bonusPct);
    this.attackBuffTimer = Math.max(this.attackBuffTimer, duration);
    this.triggerEvolutionGlow(0xfbbf24);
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

  setCounterAura(active: boolean): void {
    this.counterAuraActive = active;
  }

  canSpendStamina(cost: number): boolean {
    if (cost <= 0) return true;
    return !this.isExhausted && this.stamina >= cost * 0.5 && this.stamina > 0.5;
  }

  spendStamina(cost: number): boolean {
    if (cost <= 0) return true;
    if (this.isExhausted || this.stamina <= 0.5) return false;
    this.stamina = Math.max(0, this.stamina - cost);
    if (this.stamina <= 0.01) {
      this.stamina = 0;
      this.isExhausted = true;
      this.staminaRegenDelayTimer = STAMINA_EXHAUSTED_DELAY;
    } else {
      this.staminaRegenDelayTimer = Math.max(this.staminaRegenDelayTimer, STAMINA_NORMAL_DELAY);
    }
    this.emitStaminaState(false);
    return true;
  }

  restoreStamina(amount: number): void {
    if (amount <= 0) return;
    this.stamina = Math.min(this.maxStamina, this.stamina + amount);
    if (this.stamina > 10) {
      this.isExhausted = false;
      this.staminaRegenDelayTimer = 0;
    }
    this.emitStaminaState(false);
  }

  /** Initiates a posture-adaptive tucked Dodge-Roll along dodgeDir with 0.03s–0.27s i-frames. */
  tryStartDodge(dirX: number, dirZ: number): boolean {
    if (this.isDead || this.isDodging || this.isLeaping || this.dodgeCooldownTimer > 0) {
      return false;
    }
    if (!this.spendStamina(DODGE_STAMINA_COST)) return false;

    const len = Math.hypot(dirX, dirZ);
    const nx = len > 1e-4 ? dirX / len : Math.sin(this._facingYaw);
    const nz = len > 1e-4 ? dirZ / len : Math.cos(this._facingYaw);

    const dodgeSpeed = Math.max(15.6, this.moveSpeed * 1.62);
    this.dodgeVel.set(nx * dodgeSpeed, nz * dodgeSpeed);
    this.dodgeTimer = DODGE_DURATION;
    this.dodgeElapsed = 0;
    this.dodgeCooldownTimer = DODGE_COOLDOWN;
    this.dodgeLandDustPending = false;
    this.dodgeLandDustTriggered = false;
    this.dodgeShoulderSide = this.dodgeShoulderSide === 1 ? -1 : 1;
    // Immediately align character yaw along travel direction so roll dives straight forward, never spinning in place!
    this._facingYaw = Math.atan2(nx, nz);
    this.mesh.rotation.y = this._facingYaw;
    // Cancel attack anim cleanly on dodge-cancel
    this.attackAnimTimer = 0;
    this.dashTimer = 0;
    this.timeSinceCombat = 0;
    return true;
  }

  tryStartAttack(
    aimYaw?: number,
    variant: AttackAnimVariant = 1,
    cooldown = PLAYER_ATTACK_COOLDOWN,
    animDuration = PLAYER_ATTACK_ANIM_DURATION,
    lungeSpeed = 0,
    allowDodgeCancel = false,
  ): boolean {
    if (this.isDead || this.attackCooldownTimer > 0 || this.isLeaping) return false;
    if (this.isDodging) {
      if (!allowDodgeCancel) return false;
      this.cancelDodgeAndResetPose();
    }
    this.attackCooldownTimer = cooldown;
    this.attackAnimDuration = animDuration;
    this.attackAnimTimer = animDuration;
    this.attackVariant = variant;
    this.timeSinceCombat = 0;

    if (aimYaw !== undefined) {
      this._facingYaw = aimYaw;
    }
    if (lungeSpeed > 0) {
      this.dashVel.set(Math.sin(this._facingYaw) * lungeSpeed, Math.cos(this._facingYaw) * lungeSpeed);
      this.dashTimer = 0.13;
    }
    return true;
  }

  takeDamage(amount: number, dirX: number, dirZ: number, knockbackForce: number): number {
    if (this.isDead || this.invulnTimer > 0 || this.isInDodgeIFrame) return 0;

    let mitigated = amount * (1 - this.armor);
    if (this.shellGuardTimer > 0) {
      mitigated *= 0.4;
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
      this.cancelDodgeAndResetPose();
      this.knockbackVel.set(0, 0);
      this.dashTimer = 0;
      this.leapTimer = 0;
      this.shellGuardTimer = 0;
      this.stealthTimer = 0;
      this.attackBuffTimer = 0;
      this.setStealthVisual(false);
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
    this.stealthTimer = 0;
    this.attackBuffTimer = 0;
    this.setStealthVisual(false);
    this.cutscenePose = 'none';
    this.dashTimer = 0;
    this.dodgeTimer = 0;
    this.dodgeElapsed = 0;
    this.dodgeCooldownTimer = 0;
    this.stamina = this.maxStamina;
    this.isExhausted = false;
    this.staminaRegenDelayTimer = 0;
    this.counterAuraActive = false;
    this.emitStaminaState(true);
    this.leapTimer = 0;
    this.onLeapLanded = null;
    this.attackCooldownTimer = 0;
    this.attackAnimTimer = 0;
    this.timeSinceCombat = PLAYER_REGEN_DELAY;
    this.knockbackVel.set(0, 0);
    this.dashVel.set(0, 0);
    this.iceVel.set(0, 0);
    this.coldLevel = 0;
    this.emitColdState(false, true);

    // Snap posture immediately on restore
    Object.assign(this.poseCur, POSTURE_CONFIGS[this.posture]);

    this.xp = Math.max(0, Math.round(xp));
    this.hp = Math.max(1, Math.min(this.maxHp, hp));

    const y = getHeight(x, z);
    this.position.set(x, y, z);
    this.mesh.position.copy(this.position);
    this.rig.bodyPivot.rotation.set(0, 0, 0);
    this.resetRollJoints();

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
    this.posture = 'humanoid';
    Object.assign(this.poseCur, POSTURE_CONFIGS.humanoid);
    this.invulnTimer = 0.6;
    this.hitFlashTimer = 0;
    this.evolutionGlowTimer = 0;
    this.shellGuardTimer = 0;
    this.stealthTimer = 0;
    this.attackBuffTimer = 0;
    this.setStealthVisual(false);
    this.cutscenePose = 'none';
    this.dashTimer = 0;
    this.dodgeTimer = 0;
    this.dodgeElapsed = 0;
    this.dodgeCooldownTimer = 0;
    this.stamina = this.maxStamina;
    this.isExhausted = false;
    this.staminaRegenDelayTimer = 0;
    this.counterAuraActive = false;
    this.emitStaminaState(true);
    this.leapTimer = 0;
    this.onLeapLanded = null;
    this.attackCooldownTimer = 0;
    this.attackAnimTimer = 0;
    this.timeSinceCombat = PLAYER_REGEN_DELAY;
    this.knockbackVel.set(0, 0);
    this.dashVel.set(0, 0);
    this.iceVel.set(0, 0);
    this.coldLevel = 0;
    this.emitColdState(false, true);

    const startY = getHeight(0, 0);
    this.position.set(0, startY, 0);
    this._facingYaw = Math.PI;
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = this._facingYaw;
    this.rig.bodyPivot.rotation.set(0, 0, 0);
    this.resetRollJoints();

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

  /** Updates the contextual Snow-biome Cold Gauge (0..100%) with campfire warmth & frost debuff. */
  updateColdGauge(
    dt: number,
    isNight: boolean,
    isStorm: boolean,
    coldRateMult = 1.0,
  ): void {
    if (this.isDead) return;
    const inSnow = isInSnowBiome(this.position.x, this.position.z);
    const nearFire = inSnow && isNearWarmHeatSource(this.position.x, this.position.z, 10.5);
    const warming = nearFire || !inSnow || this.coldResist;

    if (warming) {
      const thawRate = nearFire ? 24 : this.coldResist ? 20 : 12;
      this.coldLevel = Math.max(0, this.coldLevel - thawRate * dt);
    } else {
      let rise = 4.4 * coldRateMult;
      if (isNight) rise *= 1.45;
      if (isStorm) rise *= 1.65;
      this.coldLevel = Math.min(100, this.coldLevel + rise * dt);
    }

    this.emitColdState(nearFire && this.coldLevel > 0.5, false);
  }

  private emitColdState(warming: boolean, force: boolean): void {
    const rounded = Math.round(this.coldLevel);
    if (!force && rounded === this.lastEmittedCold && warming === this.lastEmittedWarming) {
      return;
    }
    this.lastEmittedCold = rounded;
    this.lastEmittedWarming = warming;
    this.events.emit('player:coldChanged', {
      coldPercent: rounded,
      isFrozenDebuff: this.coldLevel >= 99.5,
      warming,
    });
  }

  update(dt: number, input: MoveVector, cameraYaw = Math.PI): void {
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    if (this.attackCooldownTimer > 0) this.attackCooldownTimer = Math.max(0, this.attackCooldownTimer - dt);
    if (this.attackAnimTimer > 0) this.attackAnimTimer = Math.max(0, this.attackAnimTimer - dt);
    if (this.dodgeCooldownTimer > 0) this.dodgeCooldownTimer = Math.max(0, this.dodgeCooldownTimer - dt);
    if (this.dodgeTimer > 0) {
      this.dodgeElapsed += dt;
      this.dodgeTimer = Math.max(0, this.dodgeTimer - dt);
      if (this.dodgeTimer <= 0) {
        this.resetRollJoints();
      }
    }
    if (this.hitFlashTimer > 0) this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);

    // Stamina recovery with 0.6s normal delay / 1.15s exhausted delay
    if (!this.isDead && !this.isDodging) {
      if (this.staminaRegenDelayTimer > 0) {
        this.staminaRegenDelayTimer = Math.max(0, this.staminaRegenDelayTimer - dt);
      } else if (this.stamina < this.maxStamina) {
        this.stamina = Math.min(
          this.maxStamina,
          this.stamina + STAMINA_BASE_REGEN_RATE * this.staminaRegenMult * dt,
        );
        if (this.isExhausted && this.stamina >= this.maxStamina * 0.25) {
          this.isExhausted = false;
        }
        this.emitStaminaState(false);
      }
    }
    if (this.evolutionGlowTimer > 0) this.evolutionGlowTimer = Math.max(0, this.evolutionGlowTimer - dt);
    if (this.tailWhipTimer > 0) this.tailWhipTimer = Math.max(0, this.tailWhipTimer - dt);
    if (this.attackBuffTimer > 0) {
      this.attackBuffTimer = Math.max(0, this.attackBuffTimer - dt);
      if (this.attackBuffTimer <= 0) this.attackBuffBonus = 0;
    }
    if (this.stealthTimer > 0) {
      this.stealthTimer = Math.max(0, this.stealthTimer - dt);
      if (this.stealthTimer <= 0) this.setStealthVisual(false);
    }
    if (this.shellGuardTimer > 0) {
      this.shellGuardTimer = Math.max(0, this.shellGuardTimer - dt);
      if (this.shellGuardTimer <= 0 && this.chimeraHandles.shellGuardAura) {
        this.chimeraHandles.shellGuardAura.visible = false;
      }
    }

    this.updatePostureBlend(dt, 7.5);
    this.updateSocketPop(dt);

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

    // Out-of-combat HP regeneration + River Sovereign water HP regen (halted when frozen 100% or Daily No-Regen)
    this.timeSinceCombat += dt;
    const frozenDebuff = this.coldLevel >= 99.5;
    const waterRegen = !frozenDebuff && !this.passiveRegenDisabled && this._waterDepth > 0.15 ? this.waterRegenRate : 0;
    const baseRegen =
      !frozenDebuff && !this.passiveRegenDisabled && this.timeSinceCombat >= PLAYER_REGEN_DELAY
        ? PLAYER_REGEN_RATE
        : 0;
    const totalRegen = baseRegen + waterRegen;
    if (totalRegen > 0 && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + totalRegen * dt);
      this.regenEmitAccum += dt;
      if (this.regenEmitAccum >= 0.15 || this.hp >= this.maxHp) {
        this.regenEmitAccum = 0;
        this.events.emit('player:healthChanged', {
          current: this.hp,
          max: this.maxHp,
        });
      }
    }

    // Handle parabolic leap override (Sky Dive / Leap Lash)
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
    const isDodging = this.dodgeTimer > 0;
    const isDashing = this.dashTimer > 0;
    const hasKnockback = this.knockbackVel.lengthSq() > 0.01;

    if (isDashing) {
      this.dashTimer = Math.max(0, this.dashTimer - dt);
    }

    let movedDist = 0;
    this._waterDepth = getWaterDepth(this.position.x, this.position.z);
    const onIce = isOnFrozenIce(this.position.x, this.position.z);
    const inSnow = isInSnowBiome(this.position.x, this.position.z);
    const slipperyIce = onIce && !this.coldResist;
    const hasIceGlide = slipperyIce && this.iceVel.lengthSq() > 0.04;

    if (clampedMag > 0.01 || isDodging || isDashing || hasKnockback || hasIceGlide) {
      const moveScale = this.attackAnimTimer > 0.12 ? 0.65 : 1.0;
      const stealthSpeedMult = this.stealthTimer > 0 ? 1.22 : 1.0;
      const coldSpeedMult = this.coldLevel >= 99.5 ? 0.85 : 1.0;
      const snowSynergyMult = inSnow || onIce ? 1.0 + this.snowSpeedBonus : 1.0;
      // Amphibious DNA (Frog / Crocodile / Hippo) removes shallow water drag & grants swift swim bonus!
      const waterSpeedMult =
        this._waterDepth > 0.15
          ? this.isAmphibious
            ? 1.0 + Math.max(0.1, this.waterSpeedBonus)
            : 0.82
          : 1.0;

      // Dodge speed tapers gracefully near the end of the 0.36s roll
      const dodgeT = isDodging ? 1 - this.dodgeTimer / DODGE_DURATION : 0;
      const dodgeCurve = 1.0 - dodgeT * 0.42;
      const desiredVx = isDodging
        ? this.dodgeVel.x * dodgeCurve
        : isDashing
          ? this.dashVel.x
          : worldMoveX * this.moveSpeed * moveScale * waterSpeedMult * stealthSpeedMult * coldSpeedMult * snowSynergyMult;
      const desiredVz = isDodging
        ? this.dodgeVel.y * dodgeCurve
        : isDashing
          ? this.dashVel.y
          : worldMoveZ * this.moveSpeed * moveScale * waterSpeedMult * stealthSpeedMult * coldSpeedMult * snowSynergyMult;

      let vx: number;
      let vz: number;
      if (slipperyIce && !isDashing && !isDodging) {
        const iceLerp = 1 - Math.exp(-3.1 * dt);
        this.iceVel.x += (desiredVx - this.iceVel.x) * iceLerp;
        this.iceVel.y += (desiredVz - this.iceVel.y) * iceLerp;
        vx = this.iceVel.x + this.knockbackVel.x;
        vz = this.iceVel.y + this.knockbackVel.y;
      } else {
        this.iceVel.set(desiredVx, desiredVz);
        vx = desiredVx + this.knockbackVel.x;
        vz = desiredVz + this.knockbackVel.y;
      }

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

      if (!isDodging && !isDashing && clampedMag > 0.01 && this.attackAnimTimer <= 0.04) {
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
        ? Math.min(1.25, movedDist / (this.moveSpeed * dt + 1e-5))
        : 0;
    const blendAlpha = 1 - Math.exp(-12 * dt);
    this.currentSpeedRatio += (actualSpeedRatio - this.currentSpeedRatio) * blendAlpha;

    this.updateProceduralAnimation(dt);
  }

  private updatePostureBlend(dt: number, speed: number): void {
    const target = POSTURE_CONFIGS[this.posture];
    const alpha = 1 - Math.exp(-speed * dt);
    this.poseCur.bodyDropY += (target.bodyDropY - this.poseCur.bodyDropY) * alpha;
    this.poseCur.torsoPitch += (target.torsoPitch - this.poseCur.torsoPitch) * alpha;
    this.poseCur.torsoScaleX += (target.torsoScaleX - this.poseCur.torsoScaleX) * alpha;
    this.poseCur.armScaleY += (target.armScaleY - this.poseCur.armScaleY) * alpha;
    this.poseCur.armBasePitch += (target.armBasePitch - this.poseCur.armBasePitch) * alpha;
    this.poseCur.armSplayZ += (target.armSplayZ - this.poseCur.armSplayZ) * alpha;
    this.poseCur.headCounterPitch += (target.headCounterPitch - this.poseCur.headCounterPitch) * alpha;
    this.poseCur.legBasePitch += (target.legBasePitch - this.poseCur.legBasePitch) * alpha;
    this.poseCur.legSplayZ += (target.legSplayZ - this.poseCur.legSplayZ) * alpha;
  }

  private updateSocketPop(dt: number): void {
    if (this.socketPopTimer <= 0) return;
    this.socketPopTimer = Math.max(0, this.socketPopTimer - dt);
    const t = 1 - this.socketPopTimer / 0.42;
    // Elastic overshoot curve: 0.2 -> 1.32 -> 1.0
    const s =
      t >= 1
        ? 1
        : t < 0.55
          ? 0.2 + (t / 0.55) * 1.12
          : 1.32 - ((t - 0.55) / 0.45) * 0.32;
    for (const key of Object.keys(this.sockets) as SocketName[]) {
      this.sockets[key].scale.setScalar(s);
    }
    this.rig.armMutateLeft.scale.setScalar(s);
    this.rig.armMutateRight.scale.setScalar(s);
    this.rig.legMutateLeft.scale.setScalar(s);
    this.rig.legMutateRight.scale.setScalar(s);
  }

  private updateProceduralAnimation(dt: number): void {
    this.idleCycle += dt * 2.4;
    const p = this.poseCur;

    // Full-body inspection stance for the 5-Body-Zone Selector (upright, arms slightly open so all 5 zones read clearly!)
    if (this.cutscenePose === 'showcase') {
      this.resetRollJoints();
      const breath = Math.sin(this.idleCycle) * 0.025;
      this.rig.bodyPivot.position.set(0, 0, 0);
      this.rig.bodyPivot.rotation.set(0, 0, 0);
      this.rig.torsoGroup.position.y = 0.88 + breath * 0.4;
      this.rig.torsoGroup.scale.set(p.torsoScaleX * (1 + breath * 0.25), 1 + breath, 1);
      this.rig.torsoGroup.rotation.set(0.06, 0, 0);
      this.rig.headGroup.rotation.set(-0.04, Math.sin(this.idleCycle * 0.6) * 0.06, 0);
      this.rig.leftArmPivot.rotation.set(-0.08, 0, 0.24 + breath * 0.4);
      this.rig.rightArmPivot.rotation.set(-0.08, 0, -0.24 - breath * 0.4);
      this.rig.leftArmPivot.scale.set(1, Math.min(1.12, p.armScaleY), 1);
      this.rig.rightArmPivot.scale.set(1, Math.min(1.12, p.armScaleY), 1);
      this.rig.leftLegPivot.rotation.set(0, 0, 0.06);
      this.rig.rightLegPivot.rotation.set(0, 0, -0.06);
      this.syncChimeraAppendages(dt, 0.22, true);
      return;
    }

    // Special Mutation Cutscene Agony & Roar pose overrides (tailored to target BodyZone!)
    if (this.cutscenePose === 'agony') {
      const k = this.cutsceneIntensity;
      const tremor = Math.sin(this.cutsceneClock * 62) * 0.045 * k;
      const tremorZ = Math.cos(this.cutsceneClock * 51) * 0.04 * k;
      const z = this.cutsceneTargetZone;

      this.rig.bodyPivot.position.set(
        tremor,
        (z === 'legs' ? -0.18 : -0.1) * k,
        tremorZ,
      );
      this.rig.bodyPivot.rotation.set(0, 0, Math.sin(this.cutsceneClock * 38) * 0.085 * k);
      this.rig.torsoGroup.position.y = 0.86;
      this.rig.torsoGroup.scale.set(p.torsoScaleX, 1 - 0.03 * k, 1);

      if (z === 'arms') {
        // Hold trembling arms forward-outward so swelling & emerging claws are prominently framed!
        this.rig.torsoGroup.rotation.set(0.32 * k, Math.sin(this.cutsceneClock * 26) * 0.1 * k, 0);
        this.rig.headGroup.rotation.set(0.28 * k, Math.sin(this.cutsceneClock * 34) * 0.16 * k, 0);
        this.rig.leftArmPivot.rotation.set(-0.88 * k + Math.sin(this.cutsceneClock * 48) * 0.14 * k, 0, 0.42 * k);
        this.rig.rightArmPivot.rotation.set(-0.88 * k - Math.sin(this.cutsceneClock * 48) * 0.14 * k, 0, -0.42 * k);
        this.rig.leftLegPivot.rotation.set(0.18 * k, 0, 0.1);
        this.rig.rightLegPivot.rotation.set(-0.14 * k, 0, -0.1);
      } else if (z === 'torso') {
        // Arch chest sharply forward-upward enduring chest skin tearing & plate eruption!
        this.rig.torsoGroup.rotation.set(-0.28 * k, Math.sin(this.cutsceneClock * 22) * 0.09 * k, 0);
        this.rig.headGroup.rotation.set(-0.42 * k, Math.sin(this.cutsceneClock * 34) * 0.16 * k, 0);
        this.rig.leftArmPivot.rotation.set(0.32 * k, 0, 0.68 * k);
        this.rig.rightArmPivot.rotation.set(0.32 * k, 0, -0.68 * k);
        this.rig.leftLegPivot.rotation.set(0.14 * k, 0, 0.14);
        this.rig.rightLegPivot.rotation.set(-0.12 * k, 0, -0.14);
      } else if (z === 'back_tail') {
        // Hunch sharply forward so back / shoulder blades / tail base erupt clearly to 3/4 rear camera!
        this.rig.torsoGroup.rotation.set(0.92 * k, Math.sin(this.cutsceneClock * 26) * 0.12 * k, 0);
        this.rig.headGroup.rotation.set(0.3 * k, Math.sin(this.cutsceneClock * 32) * 0.15 * k, 0);
        this.rig.leftArmPivot.rotation.set(-1.15 * k, 0, 0.35 * k);
        this.rig.rightArmPivot.rotation.set(-1.15 * k, 0, -0.35 * k);
        this.rig.leftLegPivot.rotation.set(0.24 * k, 0, 0.14);
        this.rig.rightLegPivot.rotation.set(-0.18 * k, 0, -0.14);
      } else if (z === 'legs') {
        // Trembling knees buckled low, bracing fists down as legs reshape!
        this.rig.torsoGroup.rotation.set(0.45 * k, Math.sin(this.cutsceneClock * 24) * 0.09 * k, 0);
        this.rig.headGroup.rotation.set(0.3 * k, 0, 0);
        this.rig.leftArmPivot.rotation.set(-0.65 * k, 0, 0.45 * k);
        this.rig.rightArmPivot.rotation.set(-0.65 * k, 0, -0.45 * k);
        const legShake = Math.sin(this.cutsceneClock * 52) * 0.14 * k;
        this.rig.leftLegPivot.rotation.set(0.42 * k + legShake, 0, 0.18);
        this.rig.rightLegPivot.rotation.set(0.38 * k - legShake, 0, -0.18);
      } else {
        // head: hunch slightly & wrench head wildly as horns/snout pierce out!
        this.rig.torsoGroup.rotation.set(0.45 * k, Math.sin(this.cutsceneClock * 26) * 0.12 * k, 0);
        this.rig.headGroup.rotation.set(
          -0.25 * k + Math.sin(this.cutsceneClock * 42) * 0.16 * k,
          Math.sin(this.cutsceneClock * 34) * 0.28 * k,
          Math.cos(this.cutsceneClock * 30) * 0.14 * k,
        );
        this.rig.leftArmPivot.rotation.set(-1.35 * k, 0, 0.45 * k);
        this.rig.rightArmPivot.rotation.set(-1.35 * k, 0, -0.45 * k);
        this.rig.leftLegPivot.rotation.set(0.22 * k, 0, 0.12);
        this.rig.rightLegPivot.rotation.set(-0.18 * k, 0, -0.12);
      }

      this.rig.leftArmPivot.scale.set(1, p.armScaleY, 1);
      this.rig.rightArmPivot.scale.set(1, p.armScaleY, 1);
      this.syncChimeraAppendages(dt, 0.35, true);
      return;
    }

    if (this.cutscenePose === 'roar') {
      const k = this.cutsceneIntensity;
      // Surge firmly into the NEW posture and throw head back roaring at the front camera!
      this.rig.bodyPivot.position.set(0, p.bodyDropY + 0.04 * k, 0);
      this.rig.bodyPivot.rotation.set(0, 0, 0);
      this.rig.torsoGroup.position.y = 0.88;
      this.rig.torsoGroup.scale.set(p.torsoScaleX * (1 + 0.05 * k), 1 + 0.05 * k, 1 + 0.04 * k);
      this.rig.torsoGroup.rotation.set(p.torsoPitch - 0.18 * k, 0, 0);
      // Throw head upward roaring proudly toward camera
      this.rig.headGroup.rotation.set(p.headCounterPitch - 0.34 * k, 0, 0);
      // Arms brace firmly on ground (if quadruped/low_prowl) or fling wide roaring!
      const isFourLegged = this.posture === 'quadruped' || this.posture === 'low_prowl';
      this.rig.leftArmPivot.rotation.set(
        isFourLegged ? p.armBasePitch : p.armBasePitch - 0.45 * k,
        0,
        isFourLegged ? p.armSplayZ + 0.12 : 0.72 * k,
      );
      this.rig.rightArmPivot.rotation.set(
        isFourLegged ? p.armBasePitch : p.armBasePitch - 0.45 * k,
        0,
        isFourLegged ? -p.armSplayZ - 0.12 : -0.72 * k,
      );
      this.rig.leftArmPivot.scale.set(1, p.armScaleY, 1);
      this.rig.rightArmPivot.scale.set(1, p.armScaleY, 1);
      this.rig.leftLegPivot.rotation.set(p.legBasePitch, 0, p.legSplayZ + 0.08);
      this.rig.rightLegPivot.rotation.set(p.legBasePitch, 0, -p.legSplayZ - 0.08);
      this.syncChimeraAppendages(dt, 0.85, true);
      return;
    }

    const moveRatio = this.currentSpeedRatio;
    if (moveRatio > 0.03) {
      const cycleRate =
        this.posture === 'quadruped'
          ? 9.2 + moveRatio * 5.2
          : this.posture === 'agile'
            ? 8.8 + moveRatio * 4.8
            : this.posture === 'hunched'
              ? 6.4 + moveRatio * 3.8
              : 7.5 + moveRatio * 4.5;
      this.walkCycle += dt * cycleRate;
    }

    const idleWeight = 1 - Math.min(1, moveRatio);
    const breath = Math.sin(this.idleCycle) * 0.03 * idleWeight;
    const idleArmSway = Math.sin(this.idleCycle * 0.75) * 0.04 * idleWeight;

    let leftLegX = p.legBasePitch;
    let rightLegX = p.legBasePitch;
    let leftArmX = p.armBasePitch;
    let rightArmX = p.armBasePitch;
    let bob = 0;
    let spineSwayY = 0;
    let bodyRollZ = 0;
    let gallopSpineFlex = 0;

    if (this.posture === 'quadruped') {
      // Four-legged feline/canine gallop: paired front forelimbs alternate with paired hind legs!
      const frontL = Math.sin(this.walkCycle) * 0.85 * moveRatio;
      const frontR = Math.sin(this.walkCycle + 0.45) * 0.85 * moveRatio;
      const hindL = Math.sin(this.walkCycle + Math.PI) * 0.82 * moveRatio;
      const hindR = Math.sin(this.walkCycle + Math.PI + 0.45) * 0.82 * moveRatio;
      leftArmX += frontL;
      rightArmX += frontR;
      leftLegX += hindL;
      rightLegX += hindR;
      bob = Math.abs(Math.sin(this.walkCycle)) * 0.13 * moveRatio;
      gallopSpineFlex = Math.sin(this.walkCycle) * 0.13 * moveRatio;
    } else if (this.posture === 'hunched') {
      // Heavy brute knuckle-walk stride with broad rolling shoulder sway
      const swing = Math.sin(this.walkCycle) * 0.72 * moveRatio;
      leftLegX += swing;
      rightLegX -= swing;
      leftArmX -= swing * 0.95;
      rightArmX += swing * 0.95;
      bob = Math.abs(Math.sin(this.walkCycle)) * 0.09 * moveRatio;
      bodyRollZ = Math.sin(this.walkCycle) * 0.095 * moveRatio;
    } else if (this.posture === 'low_prowl') {
      // Reptilian slither crawl: alternating low limb reach + sinuous horizontal spine S-sway
      const crawl = Math.sin(this.walkCycle) * 0.68 * moveRatio;
      leftLegX += crawl;
      rightLegX -= crawl;
      leftArmX -= crawl;
      rightArmX += crawl;
      bob = Math.abs(Math.sin(this.walkCycle)) * 0.04 * moveRatio;
      spineSwayY = Math.sin(this.walkCycle) * 0.24 * moveRatio;
    } else if (this.posture === 'agile') {
      // Springy bounding hop stride
      const swing = Math.sin(this.walkCycle) * 0.82 * moveRatio;
      leftLegX += swing;
      rightLegX -= swing;
      leftArmX -= swing * 0.85 + idleArmSway;
      rightArmX += swing * 0.85 - idleArmSway;
      bob = Math.abs(Math.sin(this.walkCycle)) * 0.19 * moveRatio;
    } else {
      // Standard humanoid walk/run
      const swing = Math.sin(this.walkCycle) * 0.78 * moveRatio;
      leftLegX += swing;
      rightLegX -= swing;
      leftArmX -= swing * 0.85 - idleArmSway;
      rightArmX += swing * 0.85 - idleArmSway;
      bob = Math.abs(Math.sin(this.walkCycle)) * 0.075 * moveRatio;
    }

    this.rig.leftLegPivot.rotation.set(leftLegX, 0, p.legSplayZ);
    this.rig.rightLegPivot.rotation.set(rightLegX, 0, -p.legSplayZ);

    this.rig.leftArmPivot.rotation.set(leftArmX, 0, p.armSplayZ + breath * 0.5);
    this.rig.rightArmPivot.rotation.set(rightArmX, 0, -p.armSplayZ - breath * 0.5);
    this.rig.leftArmPivot.scale.set(1, p.armScaleY, 1);
    this.rig.rightArmPivot.scale.set(1, p.armScaleY, 1);

    // Authentic Center-of-Mass Tucked Dodge-Roll / Posture-Adaptive Evade Animation!
    if (this.dodgeTimer > 0) {
      const t = Math.min(1, this.dodgeElapsed / DODGE_DURATION);
      const side = this.dodgeShoulderSide;

      if (t >= 0.84 && !this.dodgeLandDustTriggered) {
        this.dodgeLandDustTriggered = true;
        this.dodgeLandDustPending = true;
      }

      if (this.posture === 'quadruped') {
        // Quadruped: Low Bounding Vault + smooth shoulder-tuck landing parallel to ground!
        const s1 = smooth01(t / 0.2);
        const s3 = t > 0.76 ? smooth01((t - 0.76) / 0.24) : 0;
        const vault = t < 0.2 ? 0 : t <= 0.76 ? Math.sin(((t - 0.2) / 0.56) * Math.PI) : 0;
        const rollZ = t >= 0.55 && t <= 0.92 ? Math.sin(((t - 0.55) / 0.37) * Math.PI) * 0.52 * side : 0;
        const drop = -0.26 * s1 * (1 - s3) + vault * 0.3;

        this.rig.bodyPivot.position.set(0, p.bodyDropY, 0);
        this.rig.bodyPivot.rotation.set(0, 0, 0);
        this.rig.rollPivot.position.set(0, ROLL_PIVOT_REST_Y + drop, 0);
        this.rig.rollPivot.rotation.set(-0.22 * vault + 0.14 * s1 * (1 - vault), 0, rollZ);
        this.rig.torsoGroup.position.y = 0.88;
        this.rig.torsoGroup.rotation.set(p.torsoPitch - 0.18 * vault + 0.16 * s1 * (1 - vault), 0, 0);
        this.rig.headGroup.rotation.set(p.headCounterPitch + 0.22 * s1 * (1 - s3), 0, 0);
        this.rig.leftArmPivot.rotation.set(p.armBasePitch - 0.95 * vault + 0.3 * s1 * (1 - vault), 0, p.armSplayZ + 0.14);
        this.rig.rightArmPivot.rotation.set(p.armBasePitch - 0.95 * vault + 0.3 * s1 * (1 - vault), 0, -p.armSplayZ - 0.14);
        this.rig.leftElbowPivot.rotation.set(-0.55 * (1 - vault) * s1 * (1 - s3), 0, 0);
        this.rig.rightElbowPivot.rotation.set(-0.55 * (1 - vault) * s1 * (1 - s3), 0, 0);
        this.rig.leftLegPivot.rotation.set(p.legBasePitch + 0.95 * vault - 0.5 * s1 * (1 - vault), 0, p.legSplayZ);
        this.rig.rightLegPivot.rotation.set(p.legBasePitch + 0.95 * vault - 0.5 * s1 * (1 - vault), 0, -p.legSplayZ);
        this.rig.leftKneePivot.rotation.set(0.65 * s1 * (1 - s3), 0, 0);
        this.rig.rightKneePivot.rotation.set(0.65 * s1 * (1 - s3), 0, 0);
        this.syncChimeraAppendages(dt, 1.0, false, vault * 0.75);
        return;
      }

      if (this.posture === 'hunched') {
        // Hunched Brute: Heavy Diagonal Shoulder Roll around center of mass!
        let rollX = 0;
        let rollZ = 0;
        let tuck = 0;
        let pivotY = ROLL_PIVOT_REST_Y;

        if (t < 0.18) {
          const s1 = smooth01(t / 0.18);
          tuck = s1;
          pivotY = ROLL_PIVOT_REST_Y - 0.38 * s1;
          rollX = 0.72 * s1;
          rollZ = side * 0.56 * s1;
        } else if (t <= 0.78) {
          const u = (t - 0.18) / 0.6;
          const uFast = Math.min(1, u + Math.sin(u * Math.PI) * 0.12);
          tuck = 1.0;
          pivotY = 0.45 + Math.sin(u * Math.PI) * 0.06;
          rollX = 0.72 + (Math.PI * 2 - 0.72) * uFast;
          rollZ = side * 0.56 * (1 - u);
        } else {
          const s3 = smooth01((t - 0.78) / 0.22);
          tuck = 1 - s3;
          pivotY = 0.46 + (ROLL_PIVOT_REST_Y - 0.46) * s3;
          rollX = Math.PI * 2;
          rollZ = 0;
        }

        this.rig.bodyPivot.position.set(0, p.bodyDropY * (1 - tuck * 0.65), 0);
        this.rig.bodyPivot.rotation.set(0, 0, 0);
        this.rig.rollPivot.position.set(0, pivotY, 0);
        this.rig.rollPivot.rotation.set(rollX, 0, rollZ);
        this.rig.torsoGroup.position.y = 0.88;
        this.rig.torsoGroup.rotation.set(p.torsoPitch + 0.55 * tuck, -0.25 * side * tuck, 0);
        this.rig.headGroup.rotation.set(p.headCounterPitch + 0.7 * tuck, 0, 0);
        this.rig.leftArmPivot.rotation.set(p.armBasePitch - 1.05 * tuck, 0, 0.45 * tuck + p.armSplayZ);
        this.rig.rightArmPivot.rotation.set(p.armBasePitch - 1.05 * tuck, 0, -0.45 * tuck - p.armSplayZ);
        this.rig.leftElbowPivot.rotation.set(-1.35 * tuck, 0, 0);
        this.rig.rightElbowPivot.rotation.set(-1.35 * tuck, 0, 0);
        this.rig.leftLegPivot.rotation.set(p.legBasePitch * (1 - tuck) - 1.12 * tuck, 0, p.legSplayZ + 0.06 * tuck);
        this.rig.rightLegPivot.rotation.set(p.legBasePitch * (1 - tuck) - 1.12 * tuck, 0, -p.legSplayZ - 0.06 * tuck);
        this.rig.leftKneePivot.rotation.set(1.55 * tuck, 0, 0);
        this.rig.rightKneePivot.rotation.set(1.55 * tuck, 0, 0);
        this.rig.legMutateLeft.scale.set(1, 1 - 0.2 * tuck, 1);
        this.rig.legMutateRight.scale.set(1, 1 - 0.2 * tuck, 1);
        this.syncChimeraAppendages(dt, 1.0, false, tuck);
        return;
      }

      if (this.posture === 'low_prowl') {
        // Reptilian Whip-Dash: ultra-low belly-skimming surge with sinuous S-whip & sweeping tail!
        const s1 = smooth01(t / 0.18);
        const s3 = t > 0.78 ? smooth01((t - 0.78) / 0.22) : 0;
        const lowBlend = s1 * (1 - s3);
        const whip = Math.sin(t * Math.PI * 3.0) * lowBlend;

        this.rig.bodyPivot.position.set(0, p.bodyDropY, 0);
        this.rig.bodyPivot.rotation.set(0, 0, 0);
        this.rig.rollPivot.position.set(0, ROLL_PIVOT_REST_Y - 0.26 * lowBlend, 0);
        this.rig.rollPivot.rotation.set(0.08 * lowBlend, 0, whip * 0.22);
        this.rig.torsoGroup.position.y = 0.88;
        this.rig.torsoGroup.rotation.set(p.torsoPitch + 0.18 * lowBlend, whip * 0.46, 0);
        this.rig.headGroup.rotation.set(p.headCounterPitch - 0.1 * lowBlend, -whip * 0.35, 0);
        this.rig.leftArmPivot.rotation.set(p.armBasePitch + 0.65 * lowBlend, 0, 0.72);
        this.rig.rightArmPivot.rotation.set(p.armBasePitch + 0.65 * lowBlend, 0, -0.72);
        this.rig.leftElbowPivot.rotation.set(-0.4 * lowBlend, 0, 0);
        this.rig.rightElbowPivot.rotation.set(-0.4 * lowBlend, 0, 0);
        this.rig.leftLegPivot.rotation.set(p.legBasePitch + 0.85 * lowBlend, 0, 0.52);
        this.rig.rightLegPivot.rotation.set(p.legBasePitch + 0.85 * lowBlend, 0, -0.52);
        this.rig.leftKneePivot.rotation.set(0.55 * lowBlend, 0, 0);
        this.rig.rightKneePivot.rotation.set(0.55 * lowBlend, 0, 0);
        this.syncChimeraAppendages(dt, 1.0, false, lowBlend * 0.8);
        return;
      }

      // Humanoid & Agile: 3-Phase Compact Tucked Combat Shoulder Roll (0.38s)!
      // Stage 1 (0.00 -> 0.18): Crouch & dive low (pivotY 0.85 -> 0.42, rotX 0 -> 0.9 rad)
      // Stage 2 (0.18 -> 0.78): Compact ball tuck rolling 0.9 -> 2*PI around center of mass hugging ground (~0.40..0.46)
      // Stage 3 (0.78 -> 1.00): Uncurl limbs cleanly back to upright combat stance!
      let rollX = 0;
      let rollZ = 0;
      let tuck = 0;
      let pivotY = ROLL_PIVOT_REST_Y;

      if (t < 0.18) {
        const s1 = smooth01(t / 0.18);
        tuck = s1;
        pivotY = ROLL_PIVOT_REST_Y - (ROLL_PIVOT_REST_Y - 0.42) * s1;
        rollX = 0.9 * s1;
        rollZ = side * 0.24 * s1;
      } else if (t <= 0.78) {
        const u = (t - 0.18) / 0.6;
        // Brisk middle acceleration curve for snappy martial-arts combat shoulder roll
        const uCurve = Math.min(1, u + Math.sin(u * Math.PI) * 0.14);
        tuck = 1.0;
        pivotY = 0.41 + Math.sin(u * Math.PI) * 0.05;
        rollX = 0.9 + (Math.PI * 2 - 0.9) * uCurve;
        rollZ = side * 0.24 * Math.sin((1 - u) * Math.PI * 0.5);
      } else {
        const s3 = smooth01((t - 0.78) / 0.22);
        tuck = 1 - s3;
        pivotY = 0.42 + (ROLL_PIVOT_REST_Y - 0.42) * s3;
        rollX = Math.PI * 2;
        rollZ = 0;
      }

      this.rig.bodyPivot.position.set(0, p.bodyDropY * (1 - tuck), 0);
      this.rig.bodyPivot.rotation.set(0, 0, 0);
      this.rig.rollPivot.position.set(0, pivotY, 0);
      this.rig.rollPivot.rotation.set(rollX, 0, rollZ);

      // Curl spine, tuck chin to chest, hug forearms across shoulders, pull knees tight to chest!
      this.rig.torsoGroup.position.y = 0.88;
      this.rig.torsoGroup.rotation.set(p.torsoPitch * (1 - tuck) + 0.68 * tuck, 0, 0);
      this.rig.headGroup.rotation.set(p.headCounterPitch * (1 - tuck) + 0.76 * tuck, 0, 0);
      this.rig.leftArmPivot.rotation.set(p.armBasePitch * (1 - tuck) - 1.12 * tuck, 0, 0.34 * tuck + p.armSplayZ);
      this.rig.rightArmPivot.rotation.set(p.armBasePitch * (1 - tuck) - 1.12 * tuck, 0, -0.34 * tuck - p.armSplayZ);
      this.rig.leftElbowPivot.rotation.set(-1.42 * tuck, 0, 0);
      this.rig.rightElbowPivot.rotation.set(-1.42 * tuck, 0, 0);
      this.rig.leftLegPivot.rotation.set(p.legBasePitch * (1 - tuck) - 1.26 * tuck, 0, p.legSplayZ + 0.06 * tuck);
      this.rig.rightLegPivot.rotation.set(p.legBasePitch * (1 - tuck) - 1.26 * tuck, 0, -p.legSplayZ - 0.06 * tuck);
      this.rig.leftKneePivot.rotation.set(1.68 * tuck, 0, 0);
      this.rig.rightKneePivot.rotation.set(1.68 * tuck, 0, 0);
      this.rig.legMutateLeft.scale.set(1, 1 - 0.22 * tuck, 1);
      this.rig.legMutateRight.scale.set(1, 1 - 0.22 * tuck, 1);

      this.syncChimeraAppendages(dt, 1.0, false, tuck);
      return;
    }

    // Guarantee rollPivot, knees & elbows stay cleanly reset outside Dodge-Roll!
    this.resetRollJoints();

    let torsoTwistY = spineSwayY;
    let attackLeanX = 0;
    if (this.attackAnimTimer > 0) {
      const progress = 1 - this.attackAnimTimer / Math.max(0.05, this.attackAnimDuration);
      const slashArc = Math.sin(progress * Math.PI);
      const variant = this.attackVariant;

      if (variant === 1) {
        // Hit 1: Crisp right-hand diagonal slash
        this.rig.rightArmPivot.rotation.x = p.armBasePitch - 1.55 * slashArc;
        this.rig.rightArmPivot.rotation.z = -0.32 - (progress - 0.5) * 1.45;
        this.rig.leftArmPivot.rotation.x = p.armBasePitch + 0.32 * slashArc;
        torsoTwistY += (0.5 - progress) * 1.05;
        attackLeanX = 0.14 * slashArc;
      } else if (variant === 2) {
        // Hit 2: Tighter reverse left-hand backhand cleave
        this.rig.leftArmPivot.rotation.x = p.armBasePitch - 1.62 * slashArc;
        this.rig.leftArmPivot.rotation.z = 0.34 + (progress - 0.5) * 1.52;
        this.rig.rightArmPivot.rotation.x = p.armBasePitch + 0.36 * slashArc;
        torsoTwistY += (progress - 0.5) * 1.25;
        attackLeanX = 0.2 * slashArc;
      } else if (variant === 3) {
        // Hit 3 Finisher: Dramatic wind-up (0..0.38) -> massive twin-arm sweeping slam!
        const windUp = progress < 0.38 ? progress / 0.38 : 0;
        const strike = progress >= 0.38 ? Math.sin(((progress - 0.38) / 0.62) * Math.PI) : 0;
        this.rig.rightArmPivot.rotation.x = p.armBasePitch - 2.15 * windUp - 1.65 * strike;
        this.rig.leftArmPivot.rotation.x = p.armBasePitch - 2.15 * windUp - 1.65 * strike;
        this.rig.rightArmPivot.rotation.z = -0.78 * windUp - 0.45 * strike;
        this.rig.leftArmPivot.rotation.z = 0.78 * windUp + 0.45 * strike;
        attackLeanX = -0.22 * windUp + 0.38 * strike;
      } else {
        // Variant 4: Charged Heavy / Critical Counter crushing overhead-to-wide impact!
        const slam = Math.sin(progress * Math.PI);
        this.rig.rightArmPivot.rotation.x = p.armBasePitch - 2.35 * slam;
        this.rig.leftArmPivot.rotation.x = p.armBasePitch - 2.25 * slam;
        this.rig.rightArmPivot.rotation.z = -0.95 + progress * 1.8;
        this.rig.leftArmPivot.rotation.z = 0.95 - progress * 1.8;
        torsoTwistY += (0.5 - progress) * 1.35;
        attackLeanX = 0.42 * slam;
      }
    }

    this.rig.bodyPivot.position.set(0, p.bodyDropY + bob, 0);
    this.rig.bodyPivot.rotation.z = bodyRollZ;
    this.rig.torsoGroup.position.y = 0.88 + breath * 0.45;
    this.rig.torsoGroup.scale.set(
      p.torsoScaleX * (1 + breath * 0.35),
      1 + breath,
      1 + breath * 0.35,
    );
    const runLean = this.posture === 'humanoid' ? moveRatio * 0.11 : moveRatio * 0.05;
    this.rig.torsoGroup.rotation.x = p.torsoPitch + runLean + gallopSpineFlex + attackLeanX;
    this.rig.torsoGroup.rotation.y = torsoTwistY;
    // Counter-rotate head so eyes, snout & mane ALWAYS face straight ahead toward travel direction!
    this.rig.headGroup.rotation.set(
      p.headCounterPitch - gallopSpineFlex * 0.6 - moveRatio * 0.04,
      -spineSwayY * 0.45,
      0,
    );

    this.syncChimeraAppendages(dt, moveRatio, false);
  }

  private syncChimeraAppendages(dt: number, moveRatio: number, isCutscene: boolean, rollTuck = 0): void {
    // Articulated 2-segment avian wings (Eagle / Owl / Ice Eagle):
    // Fold tightly against back during dodge-roll tuck so wings never stick out rigidly through terrain!
    for (let i = 0; i < this.chimeraHandles.wings.length; i++) {
      const [lw, rw] = this.chimeraHandles.wings[i];
      const flapFreq = this.isLeaping || isCutscene ? 2.3 : 1.0 + moveRatio * 0.45;
      const flapAmp = (this.isLeaping ? 0.56 : isCutscene ? 0.34 : 0.1 + moveRatio * 0.32) * (1 - rollTuck);
      const phase = this.idleCycle * 2.3 * flapFreq + i * 0.5;
      const rootFlap = Math.sin(phase) * flapAmp;
      const outerLag = Math.sin(phase - 0.58) * (flapAmp * 0.65);

      const idleFold = this.isLeaping || isCutscene ? 0 : Math.max(0, 1 - moveRatio * 1.15);
      for (let k = 0; k < 2; k++) {
        const w = k === 0 ? lw : rw;
        if (rollTuck > 0.01) {
          w.root.rotation.x = 0.42 * (1 - rollTuck) + 0.12 * rollTuck;
          w.root.rotation.z = w.side * (0.18 * (1 - rollTuck) - 0.46 * rollTuck);
          w.root.rotation.y = -w.side * (0.22 + 0.88 * rollTuck);
          w.outer.rotation.z = w.side * (-0.38 * rollTuck);
          w.outer.rotation.y = -w.side * (0.08 + 0.92 * rollTuck);
        } else {
          // Heroic angled wing pitch (0.42 rad) so layered plumage & fanned primaries show proudly in TPS!
          w.root.rotation.x = 0.42 - (this.isLeaping ? 0.24 : 0);
          w.root.rotation.z = w.side * (0.18 - rootFlap - idleFold * 0.12);
          w.root.rotation.y = -w.side * (0.22 + idleFold * 0.24);
          w.outer.rotation.z = w.side * (-outerLag - idleFold * 0.08);
          w.outer.rotation.y = -w.side * (0.08 + idleFold * 0.28);
        }
      }
    }

    // Clawed / brute forelimb gauntlets (Bear / Tiger / Gorilla) mirror shoulder pivots & posture length!
    for (let i = 0; i < this.chimeraHandles.arms.length; i++) {
      const [leftArm, rightArm] = this.chimeraHandles.arms[i];
      leftArm.rotation.copy(this.rig.leftArmPivot.rotation);
      rightArm.rotation.copy(this.rig.rightArmPivot.rotation);
      leftArm.scale.set(1, this.poseCur.armScaleY, 1);
      rightArm.scale.set(1, this.poseCur.armScaleY, 1);
    }

    // Scorpion overhead venomous tail curls tightly inward during dodge-roll tuck
    if (this.chimeraHandles.scorpionTail) {
      const whip = this.tailWhipTimer > 0 ? Math.sin((this.tailWhipTimer / 0.28) * Math.PI) * 0.92 : 0;
      this.chimeraHandles.scorpionTail.rotation.x =
        whip + Math.sin(this.idleCycle * 1.1) * 0.08 * (1 - rollTuck) + 0.72 * rollTuck;
    }

    // Reptilian / Fox swaying tails (Crocodile / Komodo / Cobra / Fox) tuck/whip smoothly
    const tailAmp =
      this.posture === 'low_prowl'
        ? 0.34 + moveRatio * 0.36 + rollTuck * 0.45
        : (0.14 + moveRatio * 0.28) * (1 - rollTuck * 0.7);
    for (let i = 0; i < this.chimeraHandles.swayTails.length; i++) {
      this.chimeraHandles.swayTails[i].rotation.y =
        Math.sin(this.idleCycle * (2.3 + rollTuck * 3.0) + i * 0.8) * tailAmp;
      this.chimeraHandles.swayTails[i].rotation.x =
        this.posture === 'low_prowl' ? 0 : -0.55 * rollTuck;
    }

    if (this.chimeraHandles.shellGuardAura && this.chimeraHandles.shellGuardAura.visible) {
      this.chimeraHandles.shellGuardAura.rotation.y += dt * 1.8;
      const pulse = 1.0 + Math.sin(this.idleCycle * 4) * 0.04;
      this.chimeraHandles.shellGuardAura.scale.set(pulse, pulse * 1.05, pulse);
    }
  }

  private setStealthVisual(active: boolean): void {
    const applyOpacity = (obj: THREE.Object3D): void => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
        if (obj.name === 'shell_guard_aura') return;
        obj.material.transparent = active;
        obj.material.opacity = active ? 0.34 : 1.0;
        obj.material.needsUpdate = true;
      }
      for (let i = 0; i < obj.children.length; i++) {
        applyOpacity(obj.children[i]);
      }
    };
    applyOpacity(this.mesh);
  }

  private emitStaminaState(force: boolean): void {
    const roundedCur = Math.round(this.stamina);
    const roundedMax = Math.round(this.maxStamina);
    if (
      !force &&
      roundedCur === this.lastEmittedStamina &&
      roundedMax === this.lastEmittedMaxStamina &&
      this.isExhausted === this.lastEmittedExhausted
    ) {
      return;
    }
    this.lastEmittedStamina = roundedCur;
    this.lastEmittedMaxStamina = roundedMax;
    this.lastEmittedExhausted = this.isExhausted;
    this.events.emit('player:staminaChanged', {
      current: this.stamina,
      max: this.maxStamina,
      exhausted: this.isExhausted,
    });
  }

  private updateHitFlashVisual(): void {
    const isHit = this.hitFlashTimer > 0;
    const isEvolving = !isHit && this.evolutionGlowTimer > 0;
    const isCounter = !isHit && !isEvolving && this.counterAuraActive;
    const isBuffed = !isHit && !isEvolving && !isCounter && this.attackBuffTimer > 0;
    const mats = this.rig.materials;

    for (let i = 0; i < mats.length; i++) {
      if (isHit) {
        mats[i].emissive.setHex(0xff3b30);
        mats[i].emissiveIntensity = 0.72;
      } else if (isEvolving) {
        mats[i].emissive.setHex(this.evolutionGlowColor);
        mats[i].emissiveIntensity = (this.evolutionGlowTimer / 0.55) * 0.85;
      } else if (isCounter) {
        mats[i].emissive.setHex(0xffc43d);
        mats[i].emissiveIntensity = 0.42 + Math.sin(this.idleCycle * 8) * 0.22;
      } else if (isBuffed) {
        mats[i].emissive.setHex(0xf59e0b);
        mats[i].emissiveIntensity = 0.22 + Math.sin(this.idleCycle * 4) * 0.1;
      } else {
        mats[i].emissive.setHex(0x000000);
        mats[i].emissiveIntensity = 0;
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
