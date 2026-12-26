import { ANIMAL_BY_ID, TIER_COLORS, type AnimalData, type AnimalId } from '../data/animals';
import type { DamageKind, EventBus, SkillSlotHudState } from '../core/EventBus';
import type { InputManager, MoveVector } from '../core/InputManager';
import type { Animal, DotKind } from '../entities/Animal';
import type { DnaOrb } from '../entities/DnaOrb';
import type { EntityManager } from '../entities/EntityManager';
import type { Player } from '../entities/Player';
import type { RivalChimera } from '../entities/RivalChimera';
import type { CameraRig } from './CameraRig';
import type { VfxSystem } from './VfxSystem';

const MELEE_RANGE = 3.25;
const MELEE_HALF_ARC_COS = Math.cos((135 * Math.PI) / 360);
const AIM_ASSIST_RANGE = 6.2;
const AIM_ASSIST_CONE_COS = Math.cos((40 * Math.PI) / 180);
const ORB_INTERACT_RADIUS = 3.2;
const HITSTOP_DURATION = 0.045;
const CRIT_MULTIPLIER = 1.6;

const COMBO_WINDOW_SEC = 0.85;
const HIT3_WINDUP_SEC = 0.14;
const HIT1_STAMINA_COST = 8;
const HIT2_STAMINA_COST = 8;
const HIT3_STAMINA_COST = 14;
const HEAVY_STAMINA_COST = 22;
const PERFECT_DODGE_COOLDOWN_SEC = 1.2;
const COUNTER_READY_DURATION_SEC = 2.2;

interface HitExtras {
  slowDuration?: number;
  armorShredDuration?: number;
  forceCrit?: boolean;
  staggerDamage?: number;
  breaksArmor?: boolean;
  isLightHit?: boolean;
  pierceArmor?: boolean;
}

interface PendingFinisherStrike {
  remaining: number;
  aimYaw: number;
}

interface ActiveChargeAttack {
  remaining: number;
  damage: number;
  knockback: number;
  stunDuration: number;
  hitIds: Set<number>;
}

/**
 * Handles behind-the-back TPS melee attacks with soft frontal aim-assist,
 * all 7 species Active Skills across up to 3 prioritized skill slots, Bleed & Poison DoT ticks,
 * hitstop, knockback, VFX, player respawn, and DNA Orb proximity absorption.
 */
export class CombatSystem {
  private activePromptOrb: DnaOrb | null = null;
  private hitstopRequested = 0;

  private skillSlots: AnimalData[] = [];
  private readonly skillCooldowns = new Map<AnimalId, number>();
  private activeCharge: ActiveChargeAttack | null = null;
  private pendingFinisher: PendingFinisherStrike | null = null;
  private comboStep = 0; // 0 -> Hit 1, 1 -> Hit 2, 2 -> Hit 3 Finisher
  private comboWindowTimer = 0;
  private perfectDodgeCooldown = 0;
  private counterReadyTimer = 0;
  private lastEmittedCharge = -1;
  private readonly moveTmp: MoveVector = { x: 0, z: 0 };
  private hudCooldownSyncAccum = 0;
  private isNightBonusActive = false;
  private xpMultiplier = 1.0;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly player: Player,
    private readonly entities: EntityManager,
    private readonly events: EventBus,
    private readonly vfx: VfxSystem,
    private readonly cameraRig: CameraRig,
  ) {
    this.unsubscribers.push(
      this.events.on('mutation:changed', ({ skillSlots }) => {
        this.skillSlots = [...skillSlots];
        this.emitSkillHudState();
      }),
      this.events.on('player:respawned', () => {
        this.skillCooldowns.clear();
        this.activeCharge = null;
        this.emitSkillHudState();
      }),
    );
  }

  setXpMultiplier(mult: number): void {
    this.xpMultiplier = Math.max(1.0, mult);
  }

  consumeHitstop(): number {
    const t = this.hitstopRequested;
    this.hitstopRequested = 0;
    return t;
  }

  update(dt: number, input: InputManager, cameraYaw: number, isNight = false): void {
    this.isNightBonusActive = isNight;
    // 1. Tick skill cooldowns
    let anyCdTicking = false;
    for (const [id, remaining] of this.skillCooldowns) {
      if (remaining > 0) {
        const next = Math.max(0, remaining - dt);
        if (next === 0) {
          this.skillCooldowns.delete(id);
        } else {
          this.skillCooldowns.set(id, next);
        }
        anyCdTicking = true;
      }
    }

    this.hudCooldownSyncAccum += dt;
    if (anyCdTicking && this.hudCooldownSyncAccum >= 0.08) {
      this.hudCooldownSyncAccum = 0;
      this.emitSkillHudState();
    } else if (!anyCdTicking && this.hudCooldownSyncAccum >= 0.25) {
      this.hudCooldownSyncAccum = 0;
      this.emitSkillHudState();
    }

    // 1b. Tick Phase 18 Combo window, Finisher wind-up, Perfect Dodge cooldown & Counter Ready window
    if (this.comboWindowTimer > 0) {
      this.comboWindowTimer = Math.max(0, this.comboWindowTimer - dt);
      if (this.comboWindowTimer <= 0) {
        this.comboStep = 0;
      }
    }
    if (this.perfectDodgeCooldown > 0) {
      this.perfectDodgeCooldown = Math.max(0, this.perfectDodgeCooldown - dt);
    }
    if (this.counterReadyTimer > 0) {
      this.counterReadyTimer = Math.max(0, this.counterReadyTimer - dt);
      if (this.counterReadyTimer <= 0) {
        this.player.setCounterAura(false);
        this.events.emit('combat:counterStateChanged', { active: false, remaining: 0 });
      }
    }
    if (this.pendingFinisher) {
      this.pendingFinisher.remaining -= dt;
      if (this.player.isDead || this.player.isDodging) {
        this.pendingFinisher = null;
      } else if (this.pendingFinisher.remaining <= 0) {
        const fin = this.pendingFinisher;
        this.pendingFinisher = null;
        this.executeHit3FinisherImpact(fin.aimYaw);
      }
    }

    // 2. Process ongoing Antler Charge hitbox sweep
    if (this.activeCharge) {
      this.updateActiveCharge(dt);
    }

    // 3. Process Bleed & Poison DoTs on all living animals
    this.updateAnimalDots(dt);

    // 3b. Handle Dodge-Roll input (Shift / Right-Click tap / Mobile DODGE button)
    if (input.consumeDodgeRequest() && !this.player.isDead) {
      this.tryPlayerDodge(input, cameraYaw);
    }

    // 3c. Advance hold-to-charge heavy ring progress (0..1)
    const chargeProgress = this.player.isDead ? 0 : input.tickAttackCharge(dt);
    if (Math.abs(chargeProgress - this.lastEmittedCharge) >= 0.03 || (chargeProgress === 0 && this.lastEmittedCharge > 0)) {
      this.lastEmittedCharge = chargeProgress;
      this.events.emit('combat:chargeChanged', { progress: chargeProgress });
    }
    this.vfx.setChargeRing(this.player.position, chargeProgress);

    // 4. Handle 3-Hit Combo / Charged Heavy / Critical Counter attack input
    const attackReq = input.consumeAttackRequest();
    if (attackReq && !this.player.isDead) {
      const aimYaw = this.computeSoftAimYaw(cameraYaw, AIM_ASSIST_RANGE);
      this.tryPlayerMeleeAttack(aimYaw, attackReq.heavy);
    }

    // 5. Handle active skill slot triggers (1/2/3 or Q/E/R or mobile buttons)
    const skillSlotIndex = input.consumeSkillRequest();
    if (skillSlotIndex !== null && !this.player.isDead) {
      this.tryActivateSkillSlot(skillSlotIndex, cameraYaw);
    }

    // 6. Track nearest DNA Orb for prompt & absorption
    const nearestOrb = this.player.isDead
      ? null
      : this.entities.findNearestOrb(this.player.position, ORB_INTERACT_RADIUS);

    if (nearestOrb !== this.activePromptOrb) {
      this.activePromptOrb = nearestOrb;
      this.events.emit('hud:orbPrompt', {
        animal: nearestOrb ? nearestOrb.animal : null,
        isApex: nearestOrb ? nearestOrb.isApex : false,
      });
    }

    // 7. Handle DNA Orb absorb input ([F] or mobile Serap button)
    if (input.consumeInteractRequest() && !this.player.isDead && nearestOrb) {
      this.collectOrb(nearestOrb);
    }
  }

  /** Called by AnimalAISystem when a creature finishes its attack telegraph in range. */
  handleAnimalAttackPlayer(animal: Animal): void {
    if (this.player.isDead || !animal.alive) return;

    if (this.tryTriggerPerfectDodge()) return;

    const dx = this.player.position.x - animal.position.x;
    const dz = this.player.position.z - animal.position.z;
    const dist = Math.hypot(dx, dz);
    const dirX = dist > 1e-4 ? dx / dist : Math.sin(animal.facingYaw);
    const dirZ = dist > 1e-4 ? dz / dist : Math.cos(animal.facingYaw);

    const appliedDamage = this.player.takeDamage(animal.effectiveAttack, dirX, dirZ, 7.5);
    if (appliedDamage <= 0) return;

    this.cameraRig.addTrauma(animal.data.isBoss ? 0.36 : 0.24);

    this.entities.spawnImpactParticles(
      {
        x: this.player.position.x,
        y: this.player.position.y + 1.0,
        z: this.player.position.z,
      },
      this.player.isShellGuarded ? 0x4ade80 : 0xff5c5c,
      7,
      4.8,
    );

    this.events.emit('combat:damage', {
      target: 'player',
      amount: appliedDamage,
      worldPos: {
        x: this.player.position.x,
        y: this.player.position.y + 2.0,
        z: this.player.position.z,
      },
      kind: 'normal',
    });
  }

  /** Called by AnimalAISystem when a Biome Boss finishes its AoE or Frost Mammoth Tusk Charge telegraph. */
  handleBossAoeDetonate(
    boss: Animal,
    centerX: number,
    centerZ: number,
    radius: number,
    overrideAoeType?: 'ground_slam' | 'venom_nova' | 'glacier_stomp' | 'tusk_charge',
  ): void {
    if (!boss.alive) return;
    const aoeType = overrideAoeType ?? boss.data.bossAoeType ?? 'ground_slam';

    this.events.emit('combat:bossAoe', {
      bossId: boss.data.id,
      aoeType,
    });

    const fxColor =
      aoeType === 'venom_nova'
        ? 0xc026d3
        : aoeType === 'glacier_stomp' || aoeType === 'tusk_charge'
          ? 0x38bdf8
          : 0xf97316;
    this.entities.spawnImpactParticles(
      { x: centerX, y: boss.position.y + 0.6, z: centerZ },
      fxColor,
      26,
      8.8,
    );

    // Proximity-scaled heavy camera shake on Boss AoE slam/nova/glacier stomp
    const distToBossAoe = Math.hypot(this.player.position.x - centerX, this.player.position.z - centerZ);
    if (distToBossAoe <= radius + 16) {
      const prox = 1 - Math.min(1, distToBossAoe / (radius + 16));
      this.cameraRig.addTrauma(0.38 + prox * 0.45);
    }
    this.vfx.spawnDustRing(centerX, boss.position.y, centerZ, radius * 0.85, fxColor, 22);

    // Check immediate player blast hit
    if (!this.player.isDead) {
      const dx = this.player.position.x - centerX;
      const dz = this.player.position.z - centerZ;
      const dist = Math.hypot(dx, dz);
      if (dist <= radius + this.player.radius) {
        if (this.tryTriggerPerfectDodge()) {
          // Dodged straight through the Boss AoE blast!
        } else {
          const dirX = dist > 1e-4 ? dx / dist : 1;
          const dirZ = dist > 1e-4 ? dz / dist : 0;
          const mult =
            aoeType === 'ground_slam' || aoeType === 'glacier_stomp'
              ? 1.45
              : aoeType === 'tusk_charge'
                ? 1.55
                : 1.25;
          const kb = aoeType === 'tusk_charge' ? 16.5 : aoeType === 'ground_slam' || aoeType === 'glacier_stomp' ? 14 : 9.5;
          const rawDamage = Math.round(boss.effectiveAttack * mult);
          const applied = this.player.takeDamage(rawDamage, dirX, dirZ, kb);
          if (applied > 0) {
            this.events.emit('combat:damage', {
              target: 'player',
              amount: applied,
              worldPos: {
                x: this.player.position.x,
                y: this.player.position.y + 2.1,
                z: this.player.position.z,
              },
              kind: 'normal',
            });
          }
        }
      }
    }

    // Emperor Scorpion leaves behind a 3.5-second bubbling poison hazard puddle
    if (aoeType === 'venom_nova') {
      this.entities.spawnPoisonPuddle(centerX, centerZ, radius * 0.88, 3.5, 11, (dmg, px, pz) => {
        if (this.player.isDead) return;
        const dx = this.player.position.x - px;
        const dz = this.player.position.z - pz;
        const d = Math.hypot(dx, dz);
        const applied = this.player.takeDamage(
          dmg,
          d > 1e-4 ? dx / d : 0,
          d > 1e-4 ? dz / d : 0,
          1.5,
        );
        if (applied > 0) {
          this.events.emit('combat:damage', {
            target: 'player',
            amount: applied,
            worldPos: {
              x: this.player.position.x,
              y: this.player.position.y + 2.0,
              z: this.player.position.z,
            },
            kind: 'poison',
          });
        }
      });
    }
  }

  /** Called when a telegraphed STORM lightning bolt strikes (damages player, wildlife & Rivals!). */
  handleLightningStrike(x: number, z: number, radius: number): void {
    const distP = Math.hypot(this.player.position.x - x, this.player.position.z - z);
    if (distP <= radius + 24) {
      const prox = 1 - Math.min(1, distP / (radius + 24));
      this.cameraRig.addTrauma(0.28 + prox * 0.44);
    }
    this.vfx.spawnDustRing(x, this.player.position.y, z, radius * 0.85, 0x7dd3fc, 16);

    if (!this.player.isDead && distP <= radius + this.player.radius) {
      if (!this.tryTriggerPerfectDodge()) {
        const dx = this.player.position.x - x;
        const dz = this.player.position.z - z;
        const dirX = distP > 1e-4 ? dx / distP : 1;
        const dirZ = distP > 1e-4 ? dz / distP : 0;
        const applied = this.player.takeDamage(28, dirX, dirZ, 11);
        if (applied > 0) {
          this.events.emit('combat:damage', {
            target: 'player',
            amount: applied,
            worldPos: { x: this.player.position.x, y: this.player.position.y + 2.1, z: this.player.position.z },
            kind: 'skill',
          });
        }
      }
    }

    // Strike any wildlife or Rival standing in the lightning radius!
    const animals = this.entities.getAnimals();
    const defeated: Animal[] = [];
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      if (!a.alive) continue;
      const dx = a.position.x - x;
      const dz = a.position.z - z;
      const d = Math.hypot(dx, dz);
      if (d <= radius + a.data.collisionRadius) {
        const dirX = d > 1e-4 ? dx / d : 1;
        const dirZ = d > 1e-4 ? dz / d : 0;
        const killed = a.takeDamage(55, dirX, dirZ, 10);
        this.events.emit('combat:damage', {
          target: 'animal',
          amount: 55,
          worldPos: { x: a.position.x, y: a.position.y + a.hpBarWorldHeight + 0.2, z: a.position.z },
          kind: 'skill',
        });
        if (killed) defeated.push(a);
      }
    }
    this.finalizeDefeatedAnimals(defeated);

    const rival = this.entities.getActiveRival();
    if (rival && rival.alive) {
      const dx = rival.position.x - x;
      const dz = rival.position.z - z;
      const d = Math.hypot(dx, dz);
      if (d <= radius + rival.collisionRadius) {
        const dirX = d > 1e-4 ? dx / d : 1;
        const dirZ = d > 1e-4 ? dz / d : 0;
        const killed = rival.takeDamage(68, dirX, dirZ, 8);
        this.events.emit('combat:damage', {
          target: 'animal',
          amount: 68,
          worldPos: { x: rival.position.x, y: rival.position.y + rival.hpBarWorldHeight + 0.2, z: rival.position.z },
          kind: 'skill',
        });
        if (killed) this.finalizeDefeatedRival(rival);
      }
    }
  }

  /** Called by RivalAISystem when a Rival Chimera or Prime Sovereign strikes the player in melee. */
  handleRivalMeleeStrike(rival: RivalChimera, damageMult = 1.0): void {
    if (this.player.isDead || !rival.alive) return;
    if (this.tryTriggerPerfectDodge()) return;
    const dx = this.player.position.x - rival.position.x;
    const dz = this.player.position.z - rival.position.z;
    const dist = Math.hypot(dx, dz);
    const dirX = dist > 1e-4 ? dx / dist : Math.sin(rival.facingYaw);
    const dirZ = dist > 1e-4 ? dz / dist : Math.cos(rival.facingYaw);

    const applied = this.player.takeDamage(Math.round(rival.attack * damageMult), dirX, dirZ, 9.5);
    if (applied <= 0) return;

    this.cameraRig.addTrauma(rival.isPrime ? 0.44 : 0.3);
    this.entities.spawnImpactParticles(
      { x: this.player.position.x, y: this.player.position.y + 1.0, z: this.player.position.z },
      rival.isPrime ? 0xfbbf24 : 0xef4444,
      10,
      5.6,
    );
    this.events.emit('combat:damage', {
      target: 'player',
      amount: applied,
      worldPos: { x: this.player.position.x, y: this.player.position.y + 2.0, z: this.player.position.z },
      kind: 'normal',
    });
  }

  /** Called by RivalAISystem when a Rival skill AoE or Prime Sovereign Cataclysm Slam detonates. */
  handleRivalAoeDetonate(
    rival: RivalChimera,
    cx: number,
    cz: number,
    radius: number,
    damageMult: number,
    color: number,
    knockback: number,
  ): void {
    if (!rival.alive) return;
    this.events.emit('combat:bossAoe', {
      bossId: rival.isPrime ? 'prime_sovereign' : `rival_${rival.level}`,
      aoeType: color === 0xd946ef ? 'venom_nova' : 'ground_slam',
    });
    this.entities.spawnImpactParticles({ x: cx, y: rival.position.y + 0.6, z: cz }, color, 24, 8.6);
    this.vfx.spawnDustRing(cx, rival.position.y, cz, radius * 0.82, color, 22);

    const dist = Math.hypot(this.player.position.x - cx, this.player.position.z - cz);
    if (dist <= radius + 18) {
      const prox = 1 - Math.min(1, dist / (radius + 18));
      this.cameraRig.addTrauma(0.35 + prox * 0.52);
    }

    if (!this.player.isDead && dist <= radius + this.player.radius) {
      if (!this.tryTriggerPerfectDodge()) {
        const dx = this.player.position.x - cx;
        const dz = this.player.position.z - cz;
        const dirX = dist > 1e-4 ? dx / dist : 1;
        const dirZ = dist > 1e-4 ? dz / dist : 0;
        const applied = this.player.takeDamage(Math.round(rival.attack * damageMult), dirX, dirZ, knockback);
        if (applied > 0) {
          this.events.emit('combat:damage', {
            target: 'player',
            amount: applied,
            worldPos: { x: this.player.position.x, y: this.player.position.y + 2.1, z: this.player.position.z },
            kind: 'normal',
          });
        }
      }
    }
  }

  handleRivalProjectileHitPlayer(rival: RivalChimera, damage: number, px: number, pz: number): void {
    if (this.player.isDead) return;
    if (this.tryTriggerPerfectDodge()) return;
    const dx = this.player.position.x - px;
    const dz = this.player.position.z - pz;
    const d = Math.hypot(dx, dz);
    const applied = this.player.takeDamage(damage, d > 1e-4 ? dx / d : 0, d > 1e-4 ? dz / d : 0, 5.5);
    if (applied > 0) {
      this.cameraRig.addTrauma(0.24);
      this.events.emit('combat:damage', {
        target: 'player',
        amount: applied,
        worldPos: { x: this.player.position.x, y: this.player.position.y + 2.0, z: this.player.position.z },
        kind: 'poison',
      });
    }
    void rival;
  }

  /** Resets combat cooldowns, charge sweeps, and orb prompts for a fresh run. */
  resetForNewRun(): void {
    this.skillCooldowns.clear();
    this.activeCharge = null;
    this.pendingFinisher = null;
    this.comboStep = 0;
    this.comboWindowTimer = 0;
    this.perfectDodgeCooldown = 0;
    this.counterReadyTimer = 0;
    this.lastEmittedCharge = -1;
    this.player.setCounterAura(false);
    this.vfx.setChargeRing(this.player.position, 0);
    this.activePromptOrb = null;
    this.hitstopRequested = 0;
    this.events.emit('combat:counterStateChanged', { active: false, remaining: 0 });
    this.events.emit('combat:chargeChanged', { progress: 0 });
    this.events.emit('hud:orbPrompt', { animal: null });
    this.emitSkillHudState();
  }

  /** Resets player at island center with full HP (MutationSystem listens to respawned -> 0/5). */
  respawnPlayer(): void {
    this.resetForNewRun();
    this.player.respawn();
    this.entities.calmAllAnimals();
    this.events.emit('hud:toast', {
      message: 'Mulai perburuan baru sebagai manusia dasar (0/5 DNA)',
      accentColor: '#67d453',
    });
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
  }

  /** Checks whether player is inside Dodge-Roll i-frames (0.03s–0.27s); triggers Perfect Dodge! */
  private tryTriggerPerfectDodge(): boolean {
    if (!this.player.isInDodgeIFrame) return false;
    if (this.perfectDodgeCooldown <= 0) {
      this.perfectDodgeCooldown = PERFECT_DODGE_COOLDOWN_SEC;
      this.counterReadyTimer = COUNTER_READY_DURATION_SEC;
      this.player.restoreStamina(25);
      this.player.setCounterAura(true);
      this.cameraRig.addTrauma(0.22);

      const pos = {
        x: this.player.position.x,
        y: this.player.position.y + 1.1,
        z: this.player.position.z,
      };
      this.vfx.spawnPerfectDodgeAfterimage(this.player.position, this.player.facingYaw);
      this.events.emit('combat:perfectDodge', { worldPos: pos });
      this.events.emit('combat:counterStateChanged', {
        active: true,
        remaining: COUNTER_READY_DURATION_SEC,
      });
      this.events.emit('combat:damage', {
        target: 'animal',
        amount: 0,
        worldPos: { x: pos.x, y: pos.y + 1.25, z: pos.z },
        kind: 'perfect_dodge',
      });
    }
    return true;
  }

  private tryPlayerDodge(input: InputManager, cameraYaw: number): void {
    input.getMoveVector(this.moveTmp);
    let dirX = Math.sin(this.player.facingYaw);
    let dirZ = Math.cos(this.player.facingYaw);

    const inputMag = Math.hypot(this.moveTmp.x, this.moveTmp.z);
    if (inputMag > 0.08) {
      const forwardInput = -this.moveTmp.z;
      const rightInput = this.moveTmp.x;
      const camFwdX = Math.sin(cameraYaw);
      const camFwdZ = Math.cos(cameraYaw);
      const camRightX = -Math.cos(cameraYaw);
      const camRightZ = Math.sin(cameraYaw);
      dirX = camFwdX * forwardInput + camRightX * rightInput;
      dirZ = camFwdZ * forwardInput + camRightZ * rightInput;
    }

    const originX = this.player.position.x;
    const originY = this.player.position.y;
    const originZ = this.player.position.z;
    if (!this.player.tryStartDodge(dirX, dirZ)) return;

    // Cancel any pending Hit-3 windup cleanly when dodging
    this.pendingFinisher = null;
    this.events.emit('combat:dodge', {});
    this.vfx.spawnDustRing(originX, originY, originZ, 1.4, 0xcbd5e1, 10);
  }

  private tryPlayerMeleeAttack(aimYaw: number, heavy: boolean): void {
    // 1. CRITICAL COUNTER STRIKE (0 stamina cost, micro-lunge, 1.9x guaranteed Crit, 2.6x Stagger, pierces & cracks armor!)
    if (this.counterReadyTimer > 0) {
      const targetYaw = this.computeSoftAimYaw(aimYaw, 7.6);
      if (!this.player.tryStartAttack(targetYaw, 4, 0.28, 0.28, 17.5, true)) return;

      this.counterReadyTimer = 0;
      this.comboStep = 0;
      this.comboWindowTimer = 0;
      this.player.setCounterAura(false);
      this.events.emit('combat:counterStateChanged', { active: false, remaining: 0 });
      this.events.emit('combat:swing', {});
      this.vfx.spawnMutationSlash(this.player.position, targetYaw, 'bear', 1.32, 0xffc43d);
      this.vfx.spawnDustRing(
        this.player.position.x,
        this.player.position.y,
        this.player.position.z,
        2.3,
        0xffc43d,
        14,
      );

      const hits = this.applyArcHit(
        targetYaw,
        MELEE_RANGE + 1.05,
        Math.cos((165 * Math.PI) / 360),
        Math.round(this.player.effectiveAttackDamage * 1.9),
        14.5,
        'counter',
        undefined,
        {
          forceCrit: true,
          staggerDamage: 56,
          breaksArmor: true,
          pierceArmor: true,
        },
      );
      this.cameraRig.addTrauma(0.36);
      if (hits > 0) {
        this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
      }
      return;
    }

    // 2. CHARGED HEAVY STRIKE (Hold >= 0.45s or Desktop KeyE: 22 stamina, 1.85x dmg, 40 stagger, auto Armor Crack!)
    if (heavy) {
      if (!this.player.canSpendStamina(HEAVY_STAMINA_COST)) return;
      if (!this.player.tryStartAttack(aimYaw, 4, 0.44, 0.36, 9.0)) return;
      this.player.spendStamina(HEAVY_STAMINA_COST);

      this.comboStep = 0;
      this.comboWindowTimer = 0;
      this.events.emit('combat:swing', {});
      this.vfx.spawnMutationSlash(
        this.player.position,
        aimYaw,
        'bear',
        1.28,
        this.player.dominantArmColor,
      );
      this.vfx.spawnDustRing(
        this.player.position.x,
        this.player.position.y,
        this.player.position.z,
        2.6,
        0xf59e0b,
        14,
      );

      const hits = this.applyArcHit(
        aimYaw,
        MELEE_RANGE + 0.65,
        Math.cos((165 * Math.PI) / 360),
        Math.round(this.player.effectiveAttackDamage * 1.85),
        16.0,
        'skill',
        undefined,
        {
          staggerDamage: 40,
          breaksArmor: true,
        },
      );
      this.cameraRig.addTrauma(0.32);
      if (hits > 0) {
        this.hitstopRequested = Math.max(this.hitstopRequested, 0.052);
      }
      return;
    }

    // 3. 3-HIT COMBO CHAIN (0.85s link window)
    const step = this.comboWindowTimer > 0 ? this.comboStep : 0;

    if (step === 0) {
      // HIT 1 — Fast right slash (8 stamina, 1.0x dmg, 10 stagger)
      if (!this.player.canSpendStamina(HIT1_STAMINA_COST)) return;
      if (!this.player.tryStartAttack(aimYaw, 1, 0.23, 0.22, 2.5)) return;
      this.player.spendStamina(HIT1_STAMINA_COST);

      this.comboStep = 1;
      this.comboWindowTimer = COMBO_WINDOW_SEC;
      this.events.emit('combat:swing', {});
      if (this.player.attackStyle === 'venom') this.player.triggerTailWhip();
      this.vfx.spawnMutationSlash(this.player.position, aimYaw, this.player.attackStyle, 0.96);

      const hits = this.applyArcHit(
        aimYaw,
        this.player.attackStyle === 'bear' ? MELEE_RANGE + 0.25 : MELEE_RANGE,
        MELEE_HALF_ARC_COS,
        this.player.effectiveAttackDamage,
        8.5,
        'normal',
        undefined,
        { staggerDamage: 10, isLightHit: true },
      );
      if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.032);
    } else if (step === 1) {
      // HIT 2 — Tight reverse left cleave + slight step forward (8 stamina, 1.15x dmg, 14 stagger)
      if (!this.player.canSpendStamina(HIT2_STAMINA_COST)) return;
      if (!this.player.tryStartAttack(aimYaw, 2, 0.25, 0.24, 6.2)) return;
      this.player.spendStamina(HIT2_STAMINA_COST);

      this.comboStep = 2;
      this.comboWindowTimer = COMBO_WINDOW_SEC;
      this.events.emit('combat:swing', {});
      this.vfx.spawnMutationSlash(this.player.position, aimYaw, this.player.attackStyle, 1.08);

      const hits = this.applyArcHit(
        aimYaw,
        MELEE_RANGE + 0.3,
        Math.cos((148 * Math.PI) / 360),
        Math.round(this.player.effectiveAttackDamage * 1.15),
        9.8,
        'normal',
        undefined,
        { staggerDamage: 14, isLightHit: true },
      );
      if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.036);
    } else {
      // HIT 3 — Heavy Finisher: 0.14s wind-up -> 1.65x wide arc, 32 stagger, Armor Crack, arm-color VFX!
      if (!this.player.canSpendStamina(HIT3_STAMINA_COST)) return;
      if (!this.player.tryStartAttack(aimYaw, 3, 0.44, 0.36, 7.5)) return;
      this.player.spendStamina(HIT3_STAMINA_COST);

      this.comboStep = 0;
      this.comboWindowTimer = 0;
      this.pendingFinisher = { remaining: HIT3_WINDUP_SEC, aimYaw };
    }
  }

  private executeHit3FinisherImpact(aimYaw: number): void {
    this.events.emit('combat:swing', {});
    if (this.player.attackStyle === 'venom') this.player.triggerTailWhip();
    this.vfx.spawnMutationSlash(
      this.player.position,
      aimYaw,
      'bear',
      1.24,
      this.player.dominantArmColor,
    );
    this.cameraRig.addTrauma(0.24);

    const hits = this.applyArcHit(
      aimYaw,
      MELEE_RANGE + 0.55,
      Math.cos((168 * Math.PI) / 360),
      Math.round(this.player.effectiveAttackDamage * 1.65),
      13.5,
      'normal',
      undefined,
      { staggerDamage: 32, breaksArmor: true },
    );
    if (hits > 0) {
      this.hitstopRequested = Math.max(this.hitstopRequested, HITSTOP_DURATION);
    }
  }

  private tryActivateSkillSlot(slotIndex: number, cameraYaw: number): void {
    if (this.player.isLeaping) return;
    const animal = this.skillSlots[slotIndex];
    if (!animal) return;

    const currentCd = this.skillCooldowns.get(animal.id) ?? 0;
    if (currentCd > 0) return;

    // Directional combat skills use camera-forward with soft frontal aim-assist
    const aimYaw =
      animal.id === 'rabbit' || animal.id === 'fox' || animal.id === 'arctic_fox'
        ? cameraYaw
        : this.computeSoftAimYaw(
            cameraYaw,
            animal.id === 'eagle' || animal.id === 'ice_eagle' || animal.id === 'frog' ? 9.5 : 7.0,
          );
    const dirX = Math.sin(aimYaw);
    const dirZ = Math.cos(aimYaw);
    const yaw = aimYaw;
    const atk = this.player.effectiveAttackDamage;

    this.skillCooldowns.set(animal.id, animal.skill.cooldown);
    this.emitSkillHudState();
    this.events.emit('skill:used', { animal });

    switch (animal.id) {
      case 'arctic_fox': {
        // Frost Pounce: nimble icy dash leaving frost trail & slowing nearby foes
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 2.45, 0.24, 0.3);
        this.vfx.spawnDustRing(this.player.position.x, this.player.position.y, this.player.position.z, 2.8, 0x7dd3fc, 14);
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 0.7, z: this.player.position.z },
          0x7dd3fc,
          14,
          6.0,
        );
        this.applyAoeHit(
          this.player.position.x + dirX * 2.2,
          this.player.position.z + dirZ * 2.2,
          3.4,
          Math.round(atk * 1.15),
          6.5,
          'skill',
          undefined,
          { slowDuration: 3.0 },
        );
        break;
      }

      case 'snow_wolf': {
        // Blizzard Howl: freezing AoE howl slowing all surrounding enemies
        const px = this.player.position.x;
        const pz = this.player.position.z;
        this.cameraRig.addTrauma(0.32);
        this.vfx.spawnDustRing(px, this.player.position.y, pz, 5.4, 0x38bdf8, 22);
        this.entities.spawnAoeTelegraph(px, pz, 5.6, 0.24, 0x38bdf8);
        this.entities.spawnImpactParticles({ x: px, y: this.player.position.y + 0.9, z: pz }, 0xbae6fd, 20, 7.6);
        const hits = this.applyAoeHit(
          px,
          pz,
          5.6,
          Math.round(atk * 1.45),
          9.5,
          'skill',
          undefined,
          { slowDuration: 4.0 },
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.045);
        break;
      }

      case 'ice_eagle': {
        // Glacial Gale: icy gale projectile forward exploding with frost slow AoE
        this.player.tryStartAttack(yaw);
        this.entities.spawnProjectile(this.player.position, dirX, dirZ, 26, 20, (hx, hy, hz) => {
          this.entities.spawnImpactParticles({ x: hx, y: hy, z: hz }, 0x7dd3fc, 16, 6.4);
          this.vfx.spawnDustRing(hx, hy - 0.8, hz, 3.2, 0x38bdf8, 16);
          const hits = this.applyAoeHit(
            hx,
            hz,
            3.3,
            Math.round(atk * 1.5),
            8.5,
            'skill',
            undefined,
            { slowDuration: 3.5 },
          );
          if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.04);
        });
        break;
      }

      case 'polar_bear': {
        // Permafrost Slam: crushing icy claw AoE + freeze/stun ~0.8s + heavy shake
        const px = this.player.position.x;
        const pz = this.player.position.z;
        this.player.tryStartAttack(yaw);
        this.cameraRig.addTrauma(0.55);
        this.vfx.spawnDustRing(px, this.player.position.y, pz, 5.0, 0x38bdf8, 24);
        this.entities.spawnAoeTelegraph(px, pz, 5.2, 0.24, 0x38bdf8);
        this.entities.spawnImpactParticles({ x: px, y: this.player.position.y + 0.6, z: pz }, 0xbae6fd, 22, 8.2);
        const hits = this.applyAoeHit(
          px,
          pz,
          5.2,
          Math.round(atk * 2.15),
          16.5,
          'skill',
          undefined,
          { slowDuration: 3.2 },
        );
        // Apply ~0.8s frost stun to all caught targets
        const animals = this.entities.getAnimals();
        for (let i = 0; i < animals.length; i++) {
          const a = animals[i];
          if (!a.alive) continue;
          if (Math.hypot(a.position.x - px, a.position.z - pz) <= 5.2 + a.data.collisionRadius) {
            a.applyStun(0.8);
          }
        }
        const rival = this.entities.getActiveRival();
        if (rival && rival.alive && Math.hypot(rival.position.x - px, rival.position.z - pz) <= 5.2 + rival.collisionRadius) {
          rival.applyStun(0.8);
        }
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.065);
        break;
      }

      case 'frog': {
        // Leap Lash: long amphibious jump + medium-range tongue whip upon landing
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 0.5, z: this.player.position.z },
          0xb7f25c,
          10,
          5.0,
        );
        this.player.triggerLeap(dirX, dirZ, 7.4, 0.36, 2.8, () => {
          this.vfx.spawnDustRing(this.player.position.x, this.player.position.y, this.player.position.z, 2.6, 0x4ca64c, 12);
          this.vfx.spawnMutationSlash(this.player.position, yaw, 'venom', 1.15, 0xf472b6);
          const hits = this.applyArcHit(
            yaw,
            5.4,
            Math.cos((65 * Math.PI) / 360),
            Math.round(atk * 1.45),
            9.5,
            'skill',
          );
          if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.04);
        });
        break;
      }

      case 'fox': {
        // Phantom Dash: rapid illusion dash leaving orange-white afterimage sparks + i-frames
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 0.9, z: this.player.position.z },
          0xd96827,
          16,
          6.0,
        );
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 2.75, 0.24, 0.42);
        this.vfx.spawnDustRing(this.player.position.x, this.player.position.y, this.player.position.z, 2.2, 0xfaf0e6, 12);
        break;
      }

      case 'owl': {
        // Silent Swoop: swift low-gliding strike that slows struck enemies
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 2.25, 0.24, 0.24);
        this.vfx.spawnMutationSlash(this.player.position, yaw, 'human', 1.25, 0xf4e3c1);
        const hits = this.applyArcHit(
          yaw,
          4.4,
          Math.cos((150 * Math.PI) / 360),
          Math.round(atk * 1.5),
          8.5,
          'skill',
          undefined,
          { slowDuration: 3.2 },
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.04);
        break;
      }

      case 'crocodile': {
        // Death Roll: lunging jaw chomp inflicting Bleed DoT + Slow
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 1.75, 0.2, 0.18);
        this.vfx.spawnMutationSlash(this.player.position, yaw, 'feral', 1.25, 0x3b5c36);
        this.vfx.spawnDustRing(this.player.position.x, this.player.position.y, this.player.position.z, 3.0, 0x32c8d8, 12);
        const bleedDur = 3.8 * this.player.dotDurationMult;
        const hits = this.applyArcHit(
          yaw,
          3.9,
          Math.cos((120 * Math.PI) / 360),
          Math.round(atk * 1.85),
          10.5,
          'skill',
          { kind: 'bleed', damagePerTick: Math.max(8, Math.round(atk * 0.34)), duration: bleedDur },
          { slowDuration: 2.8 },
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
        break;
      }

      case 'tiger': {
        // Feral Pounce: swift 4-legged feline leap slash with guaranteed Critical Hit
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 2.2, 0.22, 0.24);
        this.vfx.spawnMutationSlash(this.player.position, yaw, 'bear', 1.32, 0xf97316);
        const hits = this.applyArcHit(
          yaw,
          4.2,
          Math.cos((140 * Math.PI) / 360),
          Math.round(atk * 1.75),
          12.0,
          'crit',
          undefined,
          { forceCrit: true },
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
        break;
      }

      case 'gorilla': {
        // Chest Slam: heavy dual-arm ground slam AoE + strong knockback + shake
        const px = this.player.position.x;
        const pz = this.player.position.z;
        this.cameraRig.addTrauma(0.54);
        this.vfx.spawnDustRing(px, this.player.position.y, pz, 5.0, 0xcfd6de, 20);
        this.entities.spawnAoeTelegraph(px, pz, 5.0, 0.22, 0xcfd6de);
        this.entities.spawnImpactParticles({ x: px, y: this.player.position.y + 0.6, z: pz }, 0xcfd6de, 18, 7.8);
        const hits = this.applyAoeHit(px, pz, 5.0, Math.round(atk * 1.9), 18.5, 'skill');
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.06);
        break;
      }

      case 'panther': {
        // Shadow Stalk: semi-transparent 2.5s stealth, next attack guaranteed Critical Hit!
        this.player.activateStealth(2.5);
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 1.0, z: this.player.position.z },
          0x7c3aed,
          18,
          6.2,
        );
        break;
      }

      case 'hippo': {
        // River Crush: massive jaw slam + hydro shockwave AoE
        const px = this.player.position.x + dirX * 1.6;
        const pz = this.player.position.z + dirZ * 1.6;
        this.cameraRig.addTrauma(0.58);
        this.vfx.spawnDustRing(px, this.player.position.y, pz, 4.8, 0x38bdf8, 20);
        this.entities.spawnAoeTelegraph(px, pz, 4.8, 0.24, 0x38bdf8);
        this.entities.spawnImpactParticles({ x: px, y: this.player.position.y + 0.6, z: pz }, 0x7dd3fc, 20, 8.2);
        const hits = this.applyAoeHit(px, pz, 4.8, Math.round(atk * 2.1), 19.0, 'skill');
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.065);
        break;
      }

      case 'komodo': {
        // Septic Bite: lunging infected chomp + strong Poison DoT + 5s Armor Shred (-30% enemy defense)
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 1.5, 0.16, 0.16);
        this.vfx.spawnMutationSlash(this.player.position, yaw, 'venom', 1.25, 0xd97706);
        const poisonDur = 4.8 * this.player.dotDurationMult;
        const poisonTick = Math.max(11, Math.round(atk * 0.44 * this.player.dotDamageMult));
        const hits = this.applyArcHit(
          yaw,
          4.1,
          Math.cos((110 * Math.PI) / 360),
          Math.round(atk * 1.85),
          10.0,
          'skill',
          { kind: 'poison', damagePerTick: poisonTick, duration: poisonDur },
          { armorShredDuration: 5.0 },
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
        break;
      }

      case 'lion': {
        // Sovereign Roar: golden shockwave AoE + +25% Attack Buff for 5 seconds
        const px = this.player.position.x;
        const pz = this.player.position.z;
        this.player.activateAttackBuff(0.25, 5.0);
        this.cameraRig.addTrauma(0.5);
        this.vfx.spawnDustRing(px, this.player.position.y, pz, 5.8, 0xfbbf24, 22);
        this.entities.spawnAoeTelegraph(px, pz, 5.8, 0.28, 0xfbbf24);
        this.entities.spawnImpactParticles({ x: px, y: this.player.position.y + 1.2, z: pz }, 0xfbbf24, 22, 8.6);
        const hits = this.applyAoeHit(px, pz, 5.8, Math.round(atk * 1.65), 17.0, 'skill');
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
        break;
      }

      case 'rabbit': {
        // Burst Hop: nimble forward dash + brief invulnerability + dust ring takeoff
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 2.4, 0.24, 0.45);
        this.vfx.spawnDustRing(
          this.player.position.x,
          this.player.position.y,
          this.player.position.z,
          2.0,
          0xf4ede2,
          12,
        );
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 0.4, z: this.player.position.z },
          0xf4ede2,
          10,
          5.2,
        );
        break;
      }

      case 'deer': {
        // Antler Charge: forward ram dash with big knockback
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 2.25, 0.32, 0.28);
        this.activeCharge = {
          remaining: 0.34,
          damage: Math.round(this.player.attackDamage * 1.55),
          knockback: 18.5,
          stunDuration: 0,
          hitIds: new Set<number>(),
        };
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 0.5, z: this.player.position.z },
          0xe3c398,
          14,
          6.0,
        );
        break;
      }

      case 'boar': {
        // Tusk Rush: short fierce ram + 1s stun on struck enemies
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 2.35, 0.24, 0.24);
        this.activeCharge = {
          remaining: 0.28,
          damage: Math.round(this.player.attackDamage * 1.45),
          knockback: 11.5,
          stunDuration: 1.05,
          hitIds: new Set<number>(),
        };
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 0.5, z: this.player.position.z },
          0xe8dcc4,
          12,
          5.8,
        );
        break;
      }

      case 'cobra': {
        // Venom Spit: ranged toxic projectile exploding with Poison DoT
        this.player.tryStartAttack(yaw);
        const poisonTickDmg = Math.max(
          8,
          Math.round(this.player.attackDamage * 0.36 * this.player.dotDamageMult),
        );
        const poisonDur = 4.0 * this.player.dotDurationMult;
        this.entities.spawnProjectile(this.player.position, dirX, dirZ, 24, 18, (hx, hy, hz) => {
          this.entities.spawnImpactParticles({ x: hx, y: hy, z: hz }, 0x84cc16, 14, 5.8);
          this.entities.spawnImpactParticles({ x: hx, y: hy, z: hz }, 0xa855f7, 8, 4.5);
          const hits = this.applyAoeHit(
            hx,
            hz,
            2.6,
            Math.round(this.player.attackDamage * 1.35),
            6.5,
            'skill',
            { kind: 'poison', damagePerTick: poisonTickDmg, duration: poisonDur },
          );
          if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.035);
        });
        break;
      }

      case 'rhino': {
        // Quake Stomp: heavy radial earth slam AoE + strong circular knockback + camera shake
        const px = this.player.position.x;
        const pz = this.player.position.z;
        this.cameraRig.addTrauma(0.55);
        this.vfx.spawnDustRing(px, this.player.position.y, pz, 4.8, 0xb0b8c2, 20);
        this.entities.spawnAoeTelegraph(px, pz, 5.1, 0.24, 0xb0b8c2);
        this.entities.spawnImpactParticles({ x: px, y: this.player.position.y + 0.4, z: pz }, 0x9ca3af, 18, 8.0);
        const hits = this.applyAoeHit(
          px,
          pz,
          5.1,
          Math.round(this.player.attackDamage * 1.95),
          19.5,
          'skill',
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.065);
        break;
      }

      case 'wolf': {
        // Savage Bite: fierce lunge bite + Bleed DoT
        this.player.triggerDash(dirX, dirZ, this.player.moveSpeed * 1.4, 0.14, 0.15);
        this.entities.spawnSlashEffect(this.player.position, yaw, 0xff7b7b, 1.12);
        const bleedDur = 3.5 * this.player.dotDurationMult;
        const hits = this.applyArcHit(
          yaw,
          3.4,
          Math.cos((115 * Math.PI) / 360),
          Math.round(this.player.attackDamage * 1.85),
          9.0,
          'skill',
          { kind: 'bleed', damagePerTick: Math.max(6, Math.round(this.player.attackDamage * 0.32)), duration: bleedDur },
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
        break;
      }

      case 'turtle': {
        // Shell Guard: 3s 60% damage reduction shield + defensive pulse
        this.player.activateShellGuard(3.0);
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 1.0, z: this.player.position.z },
          0x4ade80,
          18,
          6.4,
        );
        this.applyAoeHit(
          this.player.position.x,
          this.player.position.z,
          3.6,
          Math.round(this.player.attackDamage * 0.7),
          14,
          'skill',
        );
        break;
      }

      case 'eagle': {
        // Sky Dive: long parabolic leap + landing AoE shockwave
        this.entities.spawnImpactParticles(
          { x: this.player.position.x, y: this.player.position.y + 0.8, z: this.player.position.z },
          0xf2e4c9,
          12,
          5.2,
        );
        this.player.triggerLeap(dirX, dirZ, 8.2, 0.44, 3.6, () => {
          const px = this.player.position.x;
          const pz = this.player.position.z;
          this.cameraRig.addTrauma(0.46);
          this.vfx.spawnDustRing(px, this.player.position.y, pz, 4.2, 0xfbbf24, 18);
          this.entities.spawnImpactParticles(
            { x: px, y: this.player.position.y + 0.5, z: pz },
            0xfbbf24,
            16,
            7.2,
          );
          const hits = this.applyAoeHit(
            px,
            pz,
            4.6,
            Math.round(this.player.attackDamage * 1.7),
            14.5,
            'skill',
          );
          if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
        });
        break;
      }

      case 'bear': {
        // Grizzly Cleave: wide 220° heavy triple-claw cleave + strong knockback + shake
        this.player.tryStartAttack(yaw);
        this.cameraRig.addTrauma(0.44);
        this.vfx.spawnMutationSlash(this.player.position, yaw, 'bear', 1.42, 0xfbbf24);
        const hits = this.applyArcHit(
          yaw,
          4.4,
          Math.cos((220 * Math.PI) / 360),
          Math.round(this.player.attackDamage * 2.05),
          17.5,
          'skill',
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.06);
        break;
      }

      case 'scorpion': {
        // Apex Sting: medium-range piercing tail thrust + strong Poison DoT
        this.player.triggerTailWhip();
        this.vfx.spawnMutationSlash(this.player.position, yaw, 'venom', 1.28, 0x84ff3d);
        const stingTipX = this.player.position.x + dirX * 3.2;
        const stingTipZ = this.player.position.z + dirZ * 3.2;
        this.entities.spawnImpactParticles(
          { x: stingTipX, y: this.player.position.y + 1.0, z: stingTipZ },
          0xa855f7,
          14,
          5.8,
        );
        const poisonDur = 4.5 * this.player.dotDurationMult;
        const poisonTickDmg = Math.max(
          10,
          Math.round(this.player.attackDamage * 0.42 * this.player.dotDamageMult),
        );
        const hits = this.applyArcHit(
          yaw,
          5.2,
          Math.cos((75 * Math.PI) / 360),
          Math.round(this.player.attackDamage * 1.8),
          11.0,
          'skill',
          { kind: 'poison', damagePerTick: poisonTickDmg, duration: poisonDur },
        );
        if (hits > 0) this.hitstopRequested = Math.max(this.hitstopRequested, 0.055);
        break;
      }
    }
  }

  private applyArcHit(
    aimYaw: number,
    range: number,
    halfArcCos: number,
    baseDamage: number,
    knockback: number,
    defaultKind: DamageKind,
    dot?: { kind: DotKind; damagePerTick: number; duration: number },
    extras?: HitExtras,
  ): number {
    const forwardX = Math.sin(aimYaw);
    const forwardZ = Math.cos(aimYaw);
    const px = this.player.position.x;
    const pz = this.player.position.z;

    const animals = this.entities.getAnimals();
    const defeated: Animal[] = [];
    let hitCount = 0;

    for (let i = 0; i < animals.length; i++) {
      const animal = animals[i];
      if (!animal.alive) continue;

      const dx = animal.position.x - px;
      const dz = animal.position.z - pz;
      const dist = Math.hypot(dx, dz);
      const effectiveReach = range + animal.data.collisionRadius;

      if (dist > effectiveReach) continue;

      const dirX = dist > 1e-4 ? dx / dist : forwardX;
      const dirZ = dist > 1e-4 ? dz / dist : forwardZ;
      const dotProd = dirX * forwardX + dirZ * forwardZ;
      if (dist > 1.3 && dotProd < halfArcCos) continue;

      const killed = this.damageAnimal(
        animal,
        baseDamage,
        dirX,
        dirZ,
        knockback,
        defaultKind,
        dot,
        extras,
      );
      hitCount++;
      if (killed) defeated.push(animal);
    }

    this.finalizeDefeatedAnimals(defeated);

    // Also test active Rival Chimera / Prime Sovereign in melee arc
    const rival = this.entities.getActiveRival();
    if (rival && rival.alive) {
      const dx = rival.position.x - px;
      const dz = rival.position.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist <= range + rival.collisionRadius) {
        const dirX = dist > 1e-4 ? dx / dist : forwardX;
        const dirZ = dist > 1e-4 ? dz / dist : forwardZ;
        if (dist <= 1.6 || dirX * forwardX + dirZ * forwardZ >= halfArcCos) {
          this.damageRival(rival, baseDamage, dirX, dirZ, knockback, defaultKind, dot, extras);
          hitCount++;
        }
      }
    }

    return hitCount;
  }

  private applyAoeHit(
    centerX: number,
    centerZ: number,
    radius: number,
    baseDamage: number,
    knockback: number,
    defaultKind: DamageKind,
    dot?: { kind: DotKind; damagePerTick: number; duration: number },
    extras?: HitExtras,
  ): number {
    const animals = this.entities.getAnimals();
    const defeated: Animal[] = [];
    let hitCount = 0;

    for (let i = 0; i < animals.length; i++) {
      const animal = animals[i];
      if (!animal.alive) continue;

      const dx = animal.position.x - centerX;
      const dz = animal.position.z - centerZ;
      const dist = Math.hypot(dx, dz);
      if (dist > radius + animal.data.collisionRadius) continue;

      const dirX = dist > 1e-4 ? dx / dist : 1;
      const dirZ = dist > 1e-4 ? dz / dist : 0;

      const killed = this.damageAnimal(animal, baseDamage, dirX, dirZ, knockback, defaultKind, dot, extras);
      hitCount++;
      if (killed) defeated.push(animal);
    }

    this.finalizeDefeatedAnimals(defeated);

    const rival = this.entities.getActiveRival();
    if (rival && rival.alive) {
      const dx = rival.position.x - centerX;
      const dz = rival.position.z - centerZ;
      const dist = Math.hypot(dx, dz);
      if (dist <= radius + rival.collisionRadius) {
        const dirX = dist > 1e-4 ? dx / dist : 1;
        const dirZ = dist > 1e-4 ? dz / dist : 0;
        this.damageRival(rival, baseDamage, dirX, dirZ, knockback, defaultKind, dot, extras);
        hitCount++;
      }
    }

    return hitCount;
  }

  private updateActiveCharge(dt: number): void {
    const charge = this.activeCharge;
    if (!charge) return;

    charge.remaining -= dt;
    const px = this.player.position.x;
    const pz = this.player.position.z;
    const animals = this.entities.getAnimals();
    const defeated: Animal[] = [];

    for (let i = 0; i < animals.length; i++) {
      const animal = animals[i];
      if (!animal.alive || charge.hitIds.has(animal.uid)) continue;

      const dx = animal.position.x - px;
      const dz = animal.position.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.75 + animal.data.collisionRadius) continue;

      charge.hitIds.add(animal.uid);
      const dirX = dist > 1e-4 ? dx / dist : Math.sin(this.player.facingYaw);
      const dirZ = dist > 1e-4 ? dz / dist : Math.cos(this.player.facingYaw);

      const killed = this.damageAnimal(animal, charge.damage, dirX, dirZ, charge.knockback, 'skill');
      if (!killed && charge.stunDuration > 0) {
        animal.applyStun(charge.stunDuration);
      }
      this.hitstopRequested = Math.max(this.hitstopRequested, 0.04);
      if (killed) defeated.push(animal);
    }

    this.finalizeDefeatedAnimals(defeated);

    const rival = this.entities.getActiveRival();
    if (rival && rival.alive && !charge.hitIds.has(rival.uid)) {
      const dx = rival.position.x - px;
      const dz = rival.position.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist <= 1.85 + rival.collisionRadius) {
        charge.hitIds.add(rival.uid);
        const dirX = dist > 1e-4 ? dx / dist : Math.sin(this.player.facingYaw);
        const dirZ = dist > 1e-4 ? dz / dist : Math.cos(this.player.facingYaw);
        const killed = this.damageRival(rival, charge.damage, dirX, dirZ, charge.knockback, 'skill');
        if (!killed && charge.stunDuration > 0) rival.applyStun(charge.stunDuration);
        this.hitstopRequested = Math.max(this.hitstopRequested, 0.045);
      }
    }

    if (charge.remaining <= 0) {
      this.activeCharge = null;
    }
  }

  private updateAnimalDots(dt: number): void {
    const animals = this.entities.getAnimals();
    const defeated: Animal[] = [];

    for (let i = 0; i < animals.length; i++) {
      const animal = animals[i];
      if (!animal.alive) continue;

      const ticks = animal.updateDots(dt);
      for (let t = 0; t < ticks.length; t++) {
        const tick = ticks[t];
        const color = tick.kind === 'poison' ? 0xc084fc : 0xf87171;
        this.entities.spawnImpactParticles(
          { x: animal.position.x, y: animal.position.y + 0.8, z: animal.position.z },
          color,
          4,
          3.4,
        );
        this.events.emit('combat:damage', {
          target: 'animal',
          amount: tick.damage,
          worldPos: {
            x: animal.position.x,
            y: animal.position.y + animal.hpBarWorldHeight + 0.15,
            z: animal.position.z,
          },
          kind: tick.kind,
        });
        if (tick.killed) {
          defeated.push(animal);
        }
      }
    }

    this.finalizeDefeatedAnimals(defeated);

    // Tick Bleed & Poison DoTs on active Rival / Prime Sovereign
    const rival = this.entities.getActiveRival();
    if (rival && rival.alive) {
      const ticks = rival.updateDots(dt);
      for (let t = 0; t < ticks.length; t++) {
        const tick = ticks[t];
        this.entities.spawnImpactParticles(
          { x: rival.position.x, y: rival.position.y + 1.2, z: rival.position.z },
          tick.kind === 'poison' ? 0xc084fc : 0xf87171,
          5,
          3.8,
        );
        this.events.emit('combat:damage', {
          target: 'animal',
          amount: tick.damage,
          worldPos: { x: rival.position.x, y: rival.position.y + rival.hpBarWorldHeight + 0.15, z: rival.position.z },
          kind: tick.kind,
        });
        if (tick.killed) {
          this.finalizeDefeatedRival(rival);
          break;
        }
      }
    }
  }

  private damageRival(
    rival: RivalChimera,
    baseDamage: number,
    dirX: number,
    dirZ: number,
    knockback: number,
    defaultKind: DamageKind,
    dot?: { kind: DotKind; damagePerTick: number; duration: number },
    extras?: HitExtras,
  ): boolean {
    const stealthCrit = this.player.consumeStealthCrit();
    const isCrit = stealthCrit || Boolean(extras?.forceCrit) || Math.random() < this.player.critChance;
    const nightMult = this.isNightBonusActive ? this.player.nightDamageMult : 1.0;
    const slowMult = rival.slowTimer > 0 ? 1 + this.player.bonusDamageVsSlowed : 1.0;
    const staggerBonus = rival.isStaggered ? 1.5 : 1.0;
    const scaledBase = Math.round(baseDamage * nightMult * slowMult);
    const damage = isCrit ? Math.round(scaledBase * CRIT_MULTIPLIER) : scaledBase;
    const displayDamage = Math.round(damage * staggerBonus);
    const killed = rival.takeDamage(damage, dirX, dirZ, knockback);

    if (this.player.lifestealPct > 0 && damage > 0) {
      this.player.heal(Math.max(1, Math.round(displayDamage * this.player.lifestealPct)));
    }
    if (isCrit) {
      this.cameraRig.addTrauma(0.28);
    }

    if (!killed) {
      if (dot) rival.applyDot(dot.kind, dot.damagePerTick, dot.duration);
      const slowDur = Math.max(extras?.slowDuration ?? 0, this.player.chillOnHit ? 2.2 : 0);
      if (slowDur > 0) rival.applySlow(slowDur);
      if (extras?.armorShredDuration) rival.applyArmorShred(extras.armorShredDuration);

      // Accumulate Rival/Ghost/Prime Stagger Bar!
      const staggerAmt =
        extras?.staggerDamage ?? (defaultKind === 'skill' ? 28 : isCrit ? 16 : 10);
      if (rival.addStagger(staggerAmt)) {
        this.cameraRig.addTrauma(0.42);
        this.hitstopRequested = Math.max(this.hitstopRequested, 0.06);
        this.entities.spawnImpactParticles(
          { x: rival.position.x, y: rival.position.y + 1.5, z: rival.position.z },
          0xffc43d,
          24,
          8.0,
        );
        this.events.emit('combat:staggerBreak', {
          name: rival.name,
          worldPos: { x: rival.position.x, y: rival.position.y + rival.hpBarWorldHeight + 0.4, z: rival.position.z },
        });
        this.events.emit('combat:damage', {
          target: 'animal',
          amount: 0,
          worldPos: { x: rival.position.x, y: rival.position.y + rival.hpBarWorldHeight + 0.5, z: rival.position.z },
          kind: 'stagger_break',
        });
      }
    }

    this.entities.spawnImpactParticles(
      { x: rival.position.x, y: rival.position.y + 1.1, z: rival.position.z },
      defaultKind === 'counter' ? 0xffc43d : isCrit ? 0xfbbf24 : 0xef4444,
      killed ? 28 : isCrit ? 12 : 8,
      killed ? 8.8 : 5.2,
    );

    this.events.emit('combat:damage', {
      target: 'animal',
      amount: displayDamage,
      worldPos: {
        x: rival.position.x,
        y: rival.position.y + rival.hpBarWorldHeight + 0.2,
        z: rival.position.z,
      },
      kind: defaultKind === 'counter' ? 'counter' : isCrit ? 'crit' : defaultKind,
    });

    if (killed) {
      this.finalizeDefeatedRival(rival);
    }
    return killed;
  }

  private finalizeDefeatedRival(rival: RivalChimera): void {
    const dropX = rival.position.x;
    const dropY = rival.position.y;
    const dropZ = rival.position.z;
    const name = rival.name;
    const level = rival.level;
    const isPrime = rival.isPrime;
    const isGhost = rival.isGhost;
    const ghostRank = rival.ghostRank ?? undefined;
    const ghostPlayerName = rival.ghostPlayerName || undefined;
    const mutagenBonus = rival.mutagenPowerBonus;
    const xpReward = rival.xpReward;
    const dominant = rival.dominantSpecies;

    this.player.addXp(xpReward);
    if (!isPrime) {
      // Mutagen Core reward: +35% HP heal + Apex DNA Orb drop + golden/spectral explosion
      this.player.heal(Math.round(this.player.maxHp * 0.35));
      this.entities.spawnDnaOrb(dominant, dropX, dropZ, true);
    }

    this.entities.spawnImpactParticles(
      { x: dropX, y: dropY + 1.5, z: dropZ },
      isGhost ? 0x38e8ff : 0xfbbf24,
      32,
      9.5,
    );
    this.entities.spawnImpactParticles(
      { x: dropX, y: dropY + 1.5, z: dropZ },
      isGhost ? 0xe0faff : 0xef4444,
      24,
      8.2,
    );
    this.entities.removeRival();

    this.events.emit('rival:defeated', {
      name,
      level,
      isPrime,
      isGhost,
      ghostRank,
      ghostPlayerName,
      mutagenPowerBonus: mutagenBonus,
      xpReward,
      worldPos: { x: dropX, y: dropY, z: dropZ },
    });
  }

  private damageAnimal(
    animal: Animal,
    baseDamage: number,
    dirX: number,
    dirZ: number,
    knockback: number,
    defaultKind: DamageKind,
    dot?: { kind: DotKind; damagePerTick: number; duration: number },
    extras?: HitExtras,
  ): boolean {
    const stealthCrit = this.player.consumeStealthCrit();
    const isCrit = stealthCrit || Boolean(extras?.forceCrit) || Math.random() < this.player.critChance;
    const nightMult = this.isNightBonusActive ? this.player.nightDamageMult : 1.0;
    const slowMult = animal.slowTimer > 0 ? 1 + this.player.bonusDamageVsSlowed : 1.0;

    // Heavy Armor Mitigation (30% reduction on light hits) vs Armor Crack (Finisher / Heavy / Counter / Poison-Bleed)!
    const canCrackArmor = Boolean(extras?.breaksArmor || dot !== undefined);
    let resisted = false;
    let armorMult = 1.0;
    if (animal.isArmoredActive) {
      if (canCrackArmor) {
        const freshlyCracked = animal.applyArmorCrack(6.0);
        if (freshlyCracked) {
          this.entities.spawnImpactParticles(
            { x: animal.position.x, y: animal.position.y + 0.9, z: animal.position.z },
            0xf97316,
            16,
            6.8,
          );
          this.events.emit('combat:armorCrack', {
            worldPos: { x: animal.position.x, y: animal.position.y + animal.hpBarWorldHeight + 0.35, z: animal.position.z },
          });
          this.events.emit('combat:damage', {
            target: 'animal',
            amount: 0,
            worldPos: { x: animal.position.x, y: animal.position.y + animal.hpBarWorldHeight + 0.45, z: animal.position.z },
            kind: 'armor_crack',
          });
        }
      } else if (extras?.isLightHit && !extras?.pierceArmor) {
        armorMult = 0.7;
        resisted = true;
      }
    }

    const scaledBase = Math.round(baseDamage * nightMult * slowMult * armorMult);
    const damage = isCrit ? Math.round(scaledBase * CRIT_MULTIPLIER) : scaledBase;
    const vulnMult = (animal.armorCrackTimer > 0 ? 1.15 : 1.0) * (animal.isStaggered ? 1.5 : 1.0);
    const displayDamage = Math.max(1, Math.round(damage * vulnMult));
    const killed = animal.takeDamage(damage, dirX, dirZ, knockback);

    if (this.player.lifestealPct > 0 && damage > 0) {
      const leech = Math.max(1, Math.round(displayDamage * this.player.lifestealPct));
      this.player.heal(leech);
    }

    if (isCrit) {
      this.cameraRig.addTrauma(0.24);
    }

    if (killed || isCrit || defaultKind === 'skill') {
      this.events.emit('animal:voice', {
        uid: animal.uid,
        animalId: animal.data.id,
        isBoss: animal.data.isBoss,
        trigger: 'combat',
        worldPos: {
          x: animal.position.x,
          y: animal.position.y,
          z: animal.position.z,
        },
      });
    }

    if (!killed) {
      if (dot) animal.applyDot(dot.kind, dot.damagePerTick, dot.duration);
      const slowDur = Math.max(extras?.slowDuration ?? 0, this.player.chillOnHit ? 2.2 : 0);
      if (slowDur > 0) animal.applySlow(slowDur);
      if (extras?.armorShredDuration) animal.applyArmorShred(extras.armorShredDuration);

      // Accumulate Boss Stagger Bar!
      if (animal.maxStagger > 0) {
        const staggerAmt =
          extras?.staggerDamage ?? (defaultKind === 'skill' ? 28 : isCrit ? 16 : 10);
        if (animal.addStagger(staggerAmt)) {
          this.cameraRig.addTrauma(0.42);
          this.hitstopRequested = Math.max(this.hitstopRequested, 0.06);
          this.entities.spawnImpactParticles(
            { x: animal.position.x, y: animal.position.y + 1.5, z: animal.position.z },
            0xffc43d,
            24,
            8.2,
          );
          this.events.emit('combat:staggerBreak', {
            name: animal.data.name,
            worldPos: { x: animal.position.x, y: animal.position.y + animal.hpBarWorldHeight + 0.4, z: animal.position.z },
          });
          this.events.emit('combat:damage', {
            target: 'animal',
            amount: 0,
            worldPos: { x: animal.position.x, y: animal.position.y + animal.hpBarWorldHeight + 0.5, z: animal.position.z },
            kind: 'stagger_break',
          });
        }
      }
    }

    if (resisted) {
      this.events.emit('combat:armorResist', {
        worldPos: { x: animal.position.x, y: animal.position.y + 0.85, z: animal.position.z },
      });
    }

    this.entities.spawnImpactParticles(
      {
        x: animal.position.x,
        y: animal.position.y + 0.75,
        z: animal.position.z,
      },
      resisted ? 0x94a3b8 : defaultKind === 'counter' ? 0xffc43d : isCrit ? 0xf97316 : animal.data.accentColor,
      killed ? 14 : isCrit ? 10 : 7,
      killed ? 6.8 : 4.8,
    );

    const outKind: DamageKind =
      defaultKind === 'counter'
        ? 'counter'
        : resisted
          ? 'resist'
          : isCrit
            ? 'crit'
            : defaultKind;

    this.events.emit('combat:damage', {
      target: 'animal',
      amount: displayDamage,
      worldPos: {
        x: animal.position.x,
        y: animal.position.y + animal.hpBarWorldHeight + 0.2,
        z: animal.position.z,
      },
      kind: outKind,
    });

    return killed;
  }

  private finalizeDefeatedAnimals(defeated: Animal[]): void {
    for (let i = 0; i < defeated.length; i++) {
      const animal = defeated[i];
      const dropX = animal.position.x;
      const dropZ = animal.position.z;
      const dropY = animal.position.y;
      const data = animal.data;

      const baseXp = this.isNightBonusActive
        ? Math.round(data.xpReward * 1.25)
        : data.xpReward;
      const xpGain = Math.round(baseXp * this.xpMultiplier);
      this.player.addXp(xpGain);

      if (data.isBoss && data.dnaSpeciesId) {
        const linkedSpecies = ANIMAL_BY_ID[data.dnaSpeciesId];
        this.entities.spawnDnaOrb(linkedSpecies, dropX, dropZ, true);
        this.entities.removeAnimal(animal);
        this.events.emit('combat:bossDefeated', {
          boss: data,
          position: { x: dropX, y: dropY, z: dropZ },
        });
        this.events.emit('combat:animalDefeated', {
          animal: data,
          position: { x: dropX, y: dropY, z: dropZ },
          isNight: this.isNightBonusActive,
        });
        this.events.emit('hud:toast', {
          message: `🏆 BOSS DIKALAHKAN: ${data.name}! Apex DNA Orb terjatuh (+${xpGain} XP${this.isNightBonusActive ? ' Malam' : ''})`,
          accentColor: '#fbbf24',
        });
      } else {
        this.entities.spawnDnaOrb(data, dropX, dropZ, false);
        this.entities.removeAnimal(animal);
        this.events.emit('combat:animalDefeated', {
          animal: data,
          position: { x: dropX, y: dropY, z: dropZ },
          isNight: this.isNightBonusActive,
        });
      }
    }
  }

  private collectOrb(orb: DnaOrb): void {
    const animal = orb.animal;
    const isApex = orb.isApex;
    const pos = {
      x: orb.position.x,
      y: orb.position.y,
      z: orb.position.z,
    };

    orb.collected = true;
    this.entities.spawnImpactParticles(pos, isApex ? 0xfbbf24 : TIER_COLORS[animal.tier], isApex ? 24 : 16, 6.6);
    this.entities.removeOrb(orb);

    this.activePromptOrb = null;
    this.events.emit('hud:orbPrompt', { animal: null, isApex: false });

    // MutationSystem listens to DNA_COLLECTED to apply splice, Apex upgrade, duplicate bonus, or Purge modal
    this.events.emit('DNA_COLLECTED', {
      animal,
      isApex,
      position: pos,
    });
  }

  private emitSkillHudState(): void {
    const slots: SkillSlotHudState[] = this.skillSlots.map((animal, index) => ({
      index,
      animal,
      remainingCooldown: this.skillCooldowns.get(animal.id) ?? 0,
      totalCooldown: animal.skill.cooldown,
    }));
    this.events.emit('skill:cooldowns', { slots });
  }

  /**
   * Soft frontal aim-assist for behind-the-back TPS melee & directional skills:
   * picks the nearest animal inside a frontal cone around cameraYaw so strikes stay accurate.
   */
  private computeSoftAimYaw(baseYaw: number, maxRange: number): number {
    const fwdX = Math.sin(baseYaw);
    const fwdZ = Math.cos(baseYaw);
    const px = this.player.position.x;
    const pz = this.player.position.z;

    const animals = this.entities.getAnimals();
    let bestScore = Infinity;
    let bestYaw: number | null = null;

    for (let i = 0; i < animals.length; i++) {
      const animal = animals[i];
      if (!animal.alive) continue;

      const dx = animal.position.x - px;
      const dz = animal.position.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.05 || dist > maxRange + animal.data.collisionRadius) continue;

      const nx = dx / dist;
      const nz = dz / dist;
      const dot = nx * fwdX + nz * fwdZ;
      if (dot < AIM_ASSIST_CONE_COS) continue;

      // Favor closer & more centered targets
      const score = dist * (1.35 - dot * 0.5);
      if (score < bestScore) {
        bestScore = score;
        bestYaw = Math.atan2(dx, dz);
      }
    }

    // Soft aim-assist also considers active Rival Chimera / Prime Sovereign!
    const rival = this.entities.getActiveRival();
    if (rival && rival.alive) {
      const dx = rival.position.x - px;
      const dz = rival.position.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist >= 0.05 && dist <= maxRange + rival.collisionRadius) {
        const dot = (dx / dist) * fwdX + (dz / dist) * fwdZ;
        if (dot >= AIM_ASSIST_CONE_COS) {
          const score = dist * (1.25 - dot * 0.5);
          if (score < bestScore) {
            bestYaw = Math.atan2(dx, dz);
          }
        }
      }
    }

    return bestYaw ?? baseYaw;
  }
}
