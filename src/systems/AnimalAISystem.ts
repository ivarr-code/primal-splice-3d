import { PLAYABLE_RADIUS } from '../data/biomes';
import type { EventBus } from '../core/EventBus';
import type { Animal } from '../entities/Animal';
import type { EntityManager } from '../entities/EntityManager';
import type { Player } from '../entities/Player';
import type { CollisionRegistry, Position2D } from '../world/CollisionRegistry';
import { getHeight } from '../world/TerrainHeight';

export type AnimalAttackCallback = (animal: Animal) => void;
export type BossAoeDetonateCallback = (
  boss: Animal,
  centerX: number,
  centerZ: number,
  radius: number,
  overrideAoeType?: 'ground_slam' | 'venom_nova' | 'glacier_stomp' | 'tusk_charge',
) => void;

const TELEGRAPH_DURATION = 0.26;
const PATROL_RADIUS = 11;
const LEASH_DISTANCE = 28;
const BOSS_LEASH_DISTANCE = 44;
const FLEE_SAFE_DISTANCE = 20;

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

/**
 * Drives wildlife behavior across all 3 biomes:
 * - flee: patrols casually, flees immediately when player approaches or attacks
 * - retaliate: patrols casually, chases & attacks if provoked by player damage
 * - aggressive: patrols territory, chases on detectRadius, telegraphs (~0.26s) before attacking, leashes home
 * Includes soft inter-animal separation, prop collision resolution, and terrain grounding.
 */
export class AnimalAISystem {
  private readonly resolvedPos: Position2D = { x: 0, z: 0 };
  private readonly mammothTuskChargeNext = new Map<number, boolean>();

  constructor(
    private readonly entities: EntityManager,
    private readonly collisions: CollisionRegistry,
    private readonly events: EventBus,
  ) {}

  update(
    dt: number,
    player: Player,
    onAnimalStrike: AnimalAttackCallback,
    onBossAoeDetonate?: BossAoeDetonateCallback,
    isNight = false,
    isFog = false,
  ): void {
    const animals = this.entities.getAnimals();
    const count = animals.length;
    const playerAlive = !player.isDead;
    const px = player.position.x;
    const pz = player.position.z;

    for (let i = 0; i < count; i++) {
      const animal = animals[i];
      if (!animal.alive) continue;

      // Toggle glowing predator & Boss eyes at night
      animal.setNightMode(isNight);

      if (animal.attackCooldownTimer > 0) {
        animal.attackCooldownTimer = Math.max(0, animal.attackCooldownTimer - dt);
      }
      if (animal.slowTimer > 0) {
        animal.slowTimer = Math.max(0, animal.slowTimer - dt);
      }
      if (animal.armorShredTimer > 0) {
        animal.armorShredTimer = Math.max(0, animal.armorShredTimer - dt);
      }
      animal.updateCombatTimers(dt);
      if (animal.data.isBoss && animal.aoeCooldownTimer > 0) {
        animal.aoeCooldownTimer = Math.max(0, animal.aoeCooldownTimer - dt);
      }
      if (animal.voiceProximityTimer > 0) {
        animal.voiceProximityTimer = Math.max(0, animal.voiceProximityTimer - dt);
      }
      if (animal.voiceChaseTimer > 0) {
        animal.voiceChaseTimer = Math.max(0, animal.voiceChaseTimer - dt);
      }

      const ax = animal.position.x;
      const az = animal.position.z;

      // Stunned or Stagger-Broken animals cannot act or move voluntarily (only knockback decays)
      if (animal.stunTimer > 0 || animal.isStaggered) {
        if (animal.stunTimer > 0) {
          animal.stunTimer = Math.max(0, animal.stunTimer - dt);
        }
        const kbDecay = Math.exp(-9.5 * dt);
        const nextX = ax + animal.knockbackVel.x * dt;
        const nextZ = az + animal.knockbackVel.y * dt;
        animal.knockbackVel.multiplyScalar(kbDecay);
        this.collisions.resolveCircle(nextX, nextZ, animal.data.collisionRadius, this.resolvedPos);
        animal.position.x = this.resolvedPos.x;
        animal.position.z = this.resolvedPos.z;
        animal.position.y = getHeight(animal.position.x, animal.position.z) + animal.data.hoverHeight;
        animal.currentSpeed = 0;
        continue;
      }

      const toPlayerX = px - ax;
      const toPlayerZ = pz - az;
      const distToPlayer = Math.hypot(toPlayerX, toPlayerZ);

      // Distance-based AI throttling (~4 Hz) for distant unprovoked patrolling non-boss animals
      let stepDt = dt;
      const isDistantPatrol =
        distToPlayer > 85 &&
        !animal.provoked &&
        animal.aiState === 'patrol' &&
        !animal.data.isBoss;
      if (isDistantPatrol) {
        animal.aiThrottleAccum += dt;
        if (animal.aiThrottleAccum < 0.25) {
          continue;
        }
        stepDt = animal.aiThrottleAccum;
        animal.aiThrottleAccum = 0;
      }

      const toHomeX = animal.homePos.x - ax;
      const toHomeZ = animal.homePos.z - az;
      const distFromHome = Math.hypot(toHomeX, toHomeZ);

      const { behavior, detectRadius: baseDetectRadius, attackRange, collisionRadius } =
        animal.data;
      const speed = animal.slowTimer > 0 ? animal.effectiveSpeed * 0.55 : animal.effectiveSpeed;
      // Predators gain +20% detection radius at night, while thick FOG reduces enemy detection by -18%
      const nightDetect = isNight && behavior === 'aggressive' ? baseDetectRadius * 1.2 : baseDetectRadius;
      const detectRadius = isFog ? nightDetect * 0.82 : nightDetect;
      const leashDist = animal.data.isBoss ? BOSS_LEASH_DISTANCE : LEASH_DISTANCE;

      const prevAiState = animal.aiState;

      // State transitions
      if (!playerAlive) {
        if (
          animal.aiState === 'chase' ||
          animal.aiState === 'telegraph' ||
          animal.aiState === 'aoe_telegraph'
        ) {
          animal.provoked = false;
          animal.aiState = 'return';
        }
      } else if (animal.aiState === 'aoe_telegraph') {
        animal.aoeTelegraphTimer -= dt;
        if (distToPlayer > 0.05) {
          const targetYaw = Math.atan2(toPlayerX, toPlayerZ);
          animal.facingYaw = lerpAngle(animal.facingYaw, targetYaw, 1 - Math.exp(-10 * dt));
        }

        if (animal.aoeTelegraphTimer <= 0) {
          animal.aoeCooldownTimer = animal.data.bossAoeCooldown ?? 7.5;
          animal.attackCooldownTimer = 0.85;
          animal.triggerLungeVisual();

          const isMammoth = animal.data.id === 'boss_frost_mammoth';
          const isTuskCharge = isMammoth && this.mammothTuskChargeNext.get(animal.uid) === true;
          if (isTuskCharge) {
            // Execute rapid forward Tusk Charge surge directly along telegraphed path
            this.collisions.resolveCircle(
              animal.aoeTargetX,
              animal.aoeTargetZ,
              animal.data.collisionRadius,
              this.resolvedPos,
            );
            animal.position.x = this.resolvedPos.x;
            animal.position.z = this.resolvedPos.z;
            animal.position.y = getHeight(animal.position.x, animal.position.z);
            onBossAoeDetonate?.(
              animal,
              animal.position.x,
              animal.position.z,
              4.8,
              'tusk_charge',
            );
          } else {
            onBossAoeDetonate?.(
              animal,
              animal.aoeTargetX,
              animal.aoeTargetZ,
              animal.data.bossAoeRadius ?? 6.5,
            );
          }
          animal.aiState = 'chase';
        }
      } else if (animal.aiState === 'telegraph') {
        animal.telegraphTimer -= dt;
        // Face player intently during wind-up telegraph
        if (distToPlayer > 0.05) {
          const targetYaw = Math.atan2(toPlayerX, toPlayerZ);
          animal.facingYaw = lerpAngle(animal.facingYaw, targetYaw, 1 - Math.exp(-14 * dt));
        }

        if (animal.telegraphTimer <= 0) {
          animal.attackCooldownTimer = animal.data.attackCooldown;
          animal.triggerLungeVisual();
          this.events.emit('animal:voice', {
            uid: animal.uid,
            animalId: animal.data.id,
            isBoss: animal.data.isBoss,
            trigger: 'combat',
            worldPos: { x: ax, y: animal.position.y, z: az },
          });
          if (distToPlayer <= attackRange + player.radius + 0.85) {
            onAnimalStrike(animal);
          }
          animal.aiState = 'chase';
        }
      } else if (behavior === 'flee') {
        if (distToPlayer < detectRadius) {
          animal.aiState = 'flee';
        } else if (animal.aiState === 'flee' && distToPlayer > FLEE_SAFE_DISTANCE) {
          animal.aiState = distFromHome > PATROL_RADIUS * 1.6 ? 'return' : 'patrol';
        }
      } else {
        const shouldAggro =
          behavior === 'aggressive'
            ? distToPlayer <= detectRadius || animal.provoked
            : animal.provoked;

        if (animal.aiState === 'return') {
          if (distFromHome < 3.0) {
            animal.aiState = 'patrol';
            animal.provoked = false;
          } else if (behavior === 'aggressive' && distToPlayer < detectRadius * 0.65 && distFromHome < leashDist * 0.6) {
            animal.aiState = 'chase';
          }
        } else if (shouldAggro) {
          if (distFromHome > leashDist || distToPlayer > detectRadius * 2.15) {
            animal.provoked = false;
            animal.aiState = 'return';
          } else {
            animal.aiState = 'chase';
          }
        }
      }

      // Spatial animal vocalization triggers: chase acquisition/repeat & ambient proximity
      if (playerAlive) {
        const enteredChase = animal.aiState === 'chase' && prevAiState !== 'chase' && prevAiState !== 'telegraph' && prevAiState !== 'aoe_telegraph';
        const startledFlee = animal.aiState === 'flee' && prevAiState !== 'flee';
        if (enteredChase || startledFlee) {
          animal.voiceChaseTimer = 6.2 + Math.random() * 2.8;
          this.events.emit('animal:voice', {
            uid: animal.uid,
            animalId: animal.data.id,
            isBoss: animal.data.isBoss,
            trigger: 'chase',
            worldPos: { x: ax, y: animal.position.y, z: az },
          });
        } else if (animal.aiState === 'chase' && animal.voiceChaseTimer <= 0 && distToPlayer <= 30) {
          animal.voiceChaseTimer = 6.5 + Math.random() * 3.0;
          this.events.emit('animal:voice', {
            uid: animal.uid,
            animalId: animal.data.id,
            isBoss: animal.data.isBoss,
            trigger: 'chase',
            worldPos: { x: ax, y: animal.position.y, z: az },
          });
        } else if (animal.aiState === 'patrol' && animal.voiceProximityTimer <= 0) {
          const proxRange = animal.data.isBoss ? 30 : 24;
          if (distToPlayer <= proxRange) {
            // Owls vocalize more readily at night; frogs croak readily near lakeshore
            const owlNightBoost = animal.data.id === 'owl' && isNight ? 0.65 : 1.0;
            animal.voiceProximityTimer = (7.5 + Math.random() * 6.5) * owlNightBoost;
            this.events.emit('animal:voice', {
              uid: animal.uid,
              animalId: animal.data.id,
              isBoss: animal.data.isBoss,
              trigger: 'proximity',
              worldPos: { x: ax, y: animal.position.y, z: az },
            });
          }
        }
      }

      // Compute desired movement vector based on current AI state
      let moveX = 0;
      let moveZ = 0;
      let desiredSpeed = 0;

      switch (animal.aiState) {
        case 'patrol': {
          const toTargetX = animal.patrolTargetX - ax;
          const toTargetZ = animal.patrolTargetZ - az;
          const targetDist = Math.hypot(toTargetX, toTargetZ);

          if (targetDist < 1.2) {
            animal.patrolWaitTimer -= stepDt;
            if (animal.patrolWaitTimer <= 0) {
              this.pickNextPatrolTarget(animal);
            }
          } else {
            moveX = toTargetX / targetDist;
            moveZ = toTargetZ / targetDist;
            desiredSpeed = speed * 0.42;
          }
          break;
        }

        case 'flee': {
          if (distToPlayer > 0.05) {
            moveX = -toPlayerX / distToPlayer;
            moveZ = -toPlayerZ / distToPlayer;
          } else {
            moveX = 1;
            moveZ = 0;
          }
          // Gently steer inward if fleeing near shoreline edge so rabbits don't corner themselves
          const r = Math.hypot(ax, az);
          if (r > PLAYABLE_RADIUS - 14) {
            const inwardX = -ax / Math.max(1, r);
            const inwardZ = -az / Math.max(1, r);
            moveX += inwardX * 1.1;
            moveZ += inwardZ * 1.1;
            const len = Math.hypot(moveX, moveZ);
            if (len > 1e-4) {
              moveX /= len;
              moveZ /= len;
            }
          }
          desiredSpeed = speed * 1.05;
          break;
        }

        case 'chase': {
          // Biome Boss special AoE telegraph trigger when off cooldown & player in range
          if (
            animal.data.isBoss &&
            animal.aoeCooldownTimer <= 0 &&
            playerAlive &&
            distToPlayer <= (animal.data.bossAoeRadius ?? 6.5) + 4.5
          ) {
            const telegraphDur = animal.data.bossAoeTelegraph ?? 0.85;
            const aoeRadius = animal.data.bossAoeRadius ?? 6.5;
            const isNova = animal.data.bossAoeType === 'venom_nova';
            const isMammoth = animal.data.id === 'boss_frost_mammoth';
            const useTuskCharge = isMammoth && distToPlayer > 5.2 && Math.random() < 0.5;
            this.mammothTuskChargeNext.set(animal.uid, useTuskCharge);

            animal.aoeTelegraphTimer = telegraphDur;
            animal.aiState = 'aoe_telegraph';

            if (useTuskCharge) {
              const dirX = distToPlayer > 0.05 ? toPlayerX / distToPlayer : Math.sin(animal.facingYaw);
              const dirZ = distToPlayer > 0.05 ? toPlayerZ / distToPlayer : Math.cos(animal.facingYaw);
              const chargeLen = Math.min(13.5, Math.max(8.0, distToPlayer + 2.5));
              animal.aoeTargetX = ax + dirX * chargeLen;
              animal.aoeTargetZ = az + dirZ * chargeLen;
              this.entities.spawnChargePathTelegraph(
                ax,
                az,
                dirX,
                dirZ,
                chargeLen,
                4.2,
                telegraphDur,
                0x38bdf8,
              );
            } else {
              // Ground Slam & Glacier Stomp center on Boss; Venom Nova targets player's position
              animal.aoeTargetX = isNova ? px : ax;
              animal.aoeTargetZ = isNova ? pz : az;
              this.entities.spawnAoeTelegraph(
                animal.aoeTargetX,
                animal.aoeTargetZ,
                aoeRadius,
                telegraphDur,
                isNova ? 0xa855f7 : isMammoth ? 0x38bdf8 : 0xef4444,
              );
            }
            this.events.emit('animal:voice', {
              uid: animal.uid,
              animalId: animal.data.id,
              isBoss: true,
              trigger: 'combat',
              worldPos: { x: ax, y: animal.position.y, z: az },
            });
            desiredSpeed = 0;
            break;
          }

          const stopRange = attackRange + player.radius * 0.5;
          if (distToPlayer <= stopRange) {
            // In strike distance: face player and start telegraph when off cooldown
            if (distToPlayer > 0.05) {
              const targetYaw = Math.atan2(toPlayerX, toPlayerZ);
              animal.facingYaw = lerpAngle(animal.facingYaw, targetYaw, 1 - Math.exp(-12 * dt));
            }
            if (animal.attackCooldownTimer <= 0 && playerAlive) {
              animal.aiState = 'telegraph';
              animal.telegraphTimer = TELEGRAPH_DURATION;
            }
          } else if (distToPlayer > 0.05) {
            moveX = toPlayerX / distToPlayer;
            moveZ = toPlayerZ / distToPlayer;
            desiredSpeed = speed;
          }
          break;
        }

        case 'telegraph':
        case 'aoe_telegraph': {
          // Hold stance during brief telegraph
          desiredSpeed = 0;
          break;
        }

        case 'return': {
          if (distFromHome > 0.5) {
            moveX = toHomeX / distFromHome;
            moveZ = toHomeZ / distFromHome;
            desiredSpeed = speed * 0.85;
          } else {
            animal.aiState = 'patrol';
            animal.provoked = false;
          }
          break;
        }
      }

      // Soft separation force from neighboring animals (skipped for distant culled herds > 85u)
      let sepX = 0;
      let sepZ = 0;
      if (distToPlayer <= 85) {
        for (let j = 0; j < count; j++) {
          if (i === j) continue;
          const other = animals[j];
          if (!other.alive) continue;

          const dx = ax - other.position.x;
          const dz = az - other.position.z;
          const minSep = collisionRadius + other.data.collisionRadius + 0.85;
          const distSq = dx * dx + dz * dz;
          if (distSq > 1e-5 && distSq < minSep * minSep) {
            const dist = Math.sqrt(distSq);
            const strength = (minSep - dist) / minSep;
            sepX += (dx / dist) * strength * 4.5;
            sepZ += (dz / dist) * strength * 4.5;
          }
        }
      }

      // Apply knockback decay
      const kbDecay = Math.exp(-9.5 * stepDt);
      const vx = moveX * desiredSpeed + sepX + animal.knockbackVel.x;
      const vz = moveZ * desiredSpeed + sepZ + animal.knockbackVel.y;
      animal.knockbackVel.multiplyScalar(kbDecay);
      if (animal.knockbackVel.lengthSq() < 0.01) {
        animal.knockbackVel.set(0, 0);
      }

      const nextX = ax + vx * stepDt;
      const nextZ = az + vz * stepDt;

      // Resolve prop collisions and island boundary (eagles still respect island bounds & tall props)
      this.collisions.resolveCircle(nextX, nextZ, collisionRadius, this.resolvedPos);

      const stepDx = this.resolvedPos.x - ax;
      const stepDz = this.resolvedPos.z - az;
      animal.position.x = this.resolvedPos.x;
      animal.position.z = this.resolvedPos.z;
      animal.position.y = getHeight(animal.position.x, animal.position.z) + animal.data.hoverHeight;

      animal.currentSpeed = stepDt > 0 ? Math.hypot(stepDx, stepDz) / stepDt : 0;

      // Smooth yaw orientation toward movement direction when actively moving
      if (desiredSpeed > 0.2 && (moveX !== 0 || moveZ !== 0)) {
        const targetYaw = Math.atan2(moveX, moveZ);
        animal.facingYaw = lerpAngle(animal.facingYaw, targetYaw, 1 - Math.exp(-9 * stepDt));
      }
    }
  }

  private pickNextPatrolTarget(animal: Animal): void {
    const angle = Math.random() * Math.PI * 2;
    const dist = 2.5 + Math.random() * PATROL_RADIUS;
    let tx = animal.homePos.x + Math.cos(angle) * dist;
    let tz = animal.homePos.z + Math.sin(angle) * dist;

    // Keep patrol points safely inside the playable island
    const r = Math.hypot(tx, tz);
    const maxR = PLAYABLE_RADIUS - 4;
    if (r > maxR) {
      tx = (tx / r) * maxR;
      tz = (tz / r) * maxR;
    }

    animal.patrolTargetX = tx;
    animal.patrolTargetZ = tz;
    animal.patrolWaitTimer = 1.1 + Math.random() * 2.4;
  }
}
