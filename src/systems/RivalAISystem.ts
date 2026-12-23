import type { EventBus } from '../core/EventBus';
import type { EntityManager } from '../entities/EntityManager';
import type { Player } from '../entities/Player';
import type { RivalChimera, RivalSkillKind } from '../entities/RivalChimera';
import type { CollisionRegistry, Position2D } from '../world/CollisionRegistry';
import { getHeight } from '../world/TerrainHeight';

export interface RivalCombatHooks {
  onRivalMeleeStrike: (rival: RivalChimera, damageMult?: number) => void;
  onRivalAoeDetonate: (
    rival: RivalChimera,
    cx: number,
    cz: number,
    radius: number,
    damageMult: number,
    color: number,
    knockback: number,
  ) => void;
  onRivalProjectileHitPlayer: (rival: RivalChimera, damage: number, px: number, pz: number) => void;
  onPrimePhaseTwoRoar: (rival: RivalChimera) => void;
}

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

/**
 * Autonomous hunter AI for Rival Chimeras (Levels 1..4) and 2-Phase Final Boss
 * Prime Sovereign Chimera (Level 5):
 * - Relentlessly tracks the player across biomes, rivers & ruins
 * - Hunts passing wild animals when far from player to recover HP
 * - Uses fair telegraphed active skills (Pounce, Venom Spit/Barrage, Quake/Cataclysm Slam,
 *   Sovereign Roar, Sky Dive, Shell Guard) + tactical strafe on Nemesis & Prime
 */
export class RivalAISystem {
  private readonly resolvedPos: Position2D = { x: 0, z: 0 };
  private preyHuntCooldown = 0;
  private ghostTrailAccum = 0;

  constructor(
    private readonly entities: EntityManager,
    private readonly collisions: CollisionRegistry,
    private readonly events: EventBus,
  ) {}

  update(dt: number, player: Player, hooks: RivalCombatHooks): void {
    const rival = this.entities.getActiveRival();
    if (!rival || !rival.alive) return;

    if (this.preyHuntCooldown > 0) this.preyHuntCooldown = Math.max(0, this.preyHuntCooldown - dt);
    if (rival.attackCooldownTimer > 0) rival.attackCooldownTimer = Math.max(0, rival.attackCooldownTimer - dt);
    if (rival.skillCooldownTimer > 0) rival.skillCooldownTimer = Math.max(0, rival.skillCooldownTimer - dt);
    if (rival.slowTimer > 0) rival.slowTimer = Math.max(0, rival.slowTimer - dt);
    if (rival.armorShredTimer > 0) rival.armorShredTimer = Math.max(0, rival.armorShredTimer - dt);
    if (rival.voiceCooldownTimer > 0) rival.voiceCooldownTimer = Math.max(0, rival.voiceCooldownTimer - dt);
    rival.updateStaggerTimers(dt);

    // Prime Sovereign Phase II transition (< 50% HP)
    if (rival.isPrime && rival.phase === 1 && rival.hp <= rival.maxHp * 0.5) {
      rival.enterPhaseTwo();
      hooks.onPrimePhaseTwoRoar(rival);
      this.emitRivalVoice(rival, 'combat');
      return;
    }

    // Brief dramatic Phase II Enrage Roar pause (~0.85s)
    if (rival.aiState === 'enrage_roar') {
      rival.enrageTimer -= dt;
      rival.currentSpeed = 0;
      if (rival.enrageTimer <= 0) {
        rival.aiState = 'hunt';
        rival.skillCooldownTimer = 1.4;
      }
      return;
    }

    // Stunned or Stagger-Broken state (only knockback decays)
    if (rival.stunTimer > 0 || rival.isStaggered) {
      if (rival.stunTimer > 0) {
        rival.stunTimer = Math.max(0, rival.stunTimer - dt);
      }
      this.applyMovement(rival, 0, 0, 0, dt);
      return;
    }

    // Parabolic Sky Dive leap (Prime Sovereign)
    if (rival.aiState === 'leaping') {
      rival.leapTimer = Math.max(0, rival.leapTimer - dt);
      const t = 1 - rival.leapTimer / Math.max(0.05, rival.leapDuration);
      const arcY = Math.sin(t * Math.PI) * 5.2;
      rival.position.lerpVectors(rival.leapStart, rival.leapEnd, t);
      rival.position.y = getHeight(rival.position.x, rival.position.z) + arcY;
      rival.currentSpeed = rival.speed;

      if (rival.leapTimer <= 0) {
        rival.position.y = getHeight(rival.position.x, rival.position.z);
        hooks.onRivalAoeDetonate(
          rival,
          rival.position.x,
          rival.position.z,
          6.4,
          1.35,
          0xfbbf24,
          14.5,
        );
        rival.aiState = 'hunt';
        rival.attackCooldownTimer = 0.75;
      }
      return;
    }

    const px = player.position.x;
    const pz = player.position.z;
    const rx = rival.position.x;
    const rz = rival.position.z;
    const dx = px - rx;
    const dz = pz - rz;
    const dist = Math.hypot(dx, dz);
    const dirX = dist > 1e-4 ? dx / dist : Math.sin(rival.facingYaw);
    const dirZ = dist > 1e-4 ? dz / dist : Math.cos(rival.facingYaw);

    const speedMult = (rival.slowTimer > 0 ? 0.6 : 1.0) * (rival.phase === 2 ? 1.16 : 1.0);
    const moveSpeed = rival.speed * speedMult;

    if (player.isDead) {
      this.applyMovement(rival, 0, 0, 0, dt);
      return;
    }

    // Lightweight spectral cyan particle wisps trailing running Ghost Rivals (0 PointLights!)
    if (rival.isGhost && rival.currentSpeed > 1.8) {
      this.ghostTrailAccum += dt;
      if (this.ghostTrailAccum >= 0.22) {
        this.ghostTrailAccum = 0;
        this.entities.spawnImpactParticles(
          { x: rival.position.x, y: rival.position.y + 0.9, z: rival.position.z },
          0x38e8ff,
          2,
          2.2,
        );
      }
    }

    // Periodic intimidating vocalization when hunting near player
    if (dist <= 38 && rival.voiceCooldownTimer <= 0) {
      rival.voiceCooldownTimer = rival.isPrime ? 7.5 : 8.5;
      this.emitRivalVoice(rival, 'chase');
    }

    // Predatory wildlife hunting while far (> 34u) from player to recover HP
    if (dist > 34 && this.preyHuntCooldown <= 0 && rival.hp < rival.maxHp * 0.96) {
      const animals = this.entities.getAnimals();
      for (let i = 0; i < animals.length; i++) {
        const prey = animals[i];
        if (!prey.alive || prey.data.isBoss) continue;
        const pdx = prey.position.x - rx;
        const pdz = prey.position.z - rz;
        if (pdx * pdx + pdz * pdz <= 7.5 * 7.5) {
          this.preyHuntCooldown = 4.0;
          rival.triggerLungeVisual();
          const killed = prey.takeDamage(rival.attack * 1.4, pdx / 7.5, pdz / 7.5, 9);
          this.entities.spawnImpactParticles(
            { x: prey.position.x, y: prey.position.y + 0.8, z: prey.position.z },
            0xef4444,
            8,
            5.0,
          );
          if (killed) {
            this.entities.removeAnimal(prey);
            rival.heal(Math.round(rival.maxHp * 0.08));
          }
          break;
        }
      }
    }

    // Handle active melee telegraph
    if (rival.aiState === 'telegraph') {
      rival.telegraphTimer -= dt;
      rival.facingYaw = lerpAngle(rival.facingYaw, Math.atan2(dirX, dirZ), 1 - Math.exp(-14 * dt));
      this.applyMovement(rival, 0, 0, 0, dt);
      if (rival.telegraphTimer <= 0) {
        rival.attackCooldownTimer = rival.phase === 2 ? 0.95 : rival.isPrime ? 1.25 : 1.35;
        rival.triggerLungeVisual();
        this.emitRivalVoice(rival, 'combat');
        if (dist <= rival.attackRange + player.radius + 1.1) {
          hooks.onRivalMeleeStrike(rival, 1.0);
        }
        rival.aiState = rival.level >= 4 ? 'strafe' : 'hunt';
      }
      return;
    }

    // Handle telegraphed Active Skill execution
    if (rival.aiState === 'skill_telegraph') {
      rival.telegraphTimer -= dt;
      rival.facingYaw = lerpAngle(rival.facingYaw, Math.atan2(dirX, dirZ), 1 - Math.exp(-12 * dt));
      this.applyMovement(rival, 0, 0, 0, dt);
      if (rival.telegraphTimer <= 0) {
        const skill = rival.pendingSkill;
        rival.pendingSkill = null;
        this.executeSkill(rival, skill, player, dirX, dirZ, hooks);
      }
      return;
    }

    // Consider triggering a telegraphed Rival / Prime Active Skill
    if (rival.skillCooldownTimer <= 0 && dist <= 22) {
      const chosen = this.chooseSkill(rival, dist);
      if (chosen) {
        this.beginSkillTelegraph(rival, chosen, px, pz);
        return;
      }
    }

    // Melee strike when within reach
    if (dist <= rival.attackRange + player.radius * 0.6 && rival.attackCooldownTimer <= 0) {
      rival.aiState = 'telegraph';
      rival.telegraphTimer = rival.phase === 2 ? 0.24 : 0.3;
      this.applyMovement(rival, 0, 0, 0, dt);
      return;
    }

    // Lv.4 Nemesis & Prime Sovereign perform tactical strafe between swings when in close range
    if (rival.aiState === 'strafe') {
      rival.strafeSwitchTimer -= dt;
      if (rival.strafeSwitchTimer <= 0 || dist > rival.attackRange + 5.5 || rival.attackCooldownTimer <= 0.1) {
        rival.strafeSwitchTimer = 1.4 + Math.random() * 1.1;
        rival.strafeDir = Math.random() < 0.5 ? -1 : 1;
        rival.aiState = 'hunt';
      } else {
        const strafeX = -dirZ * rival.strafeDir + dirX * 0.25;
        const strafeZ = dirX * rival.strafeDir + dirZ * 0.25;
        const len = Math.hypot(strafeX, strafeZ) || 1;
        rival.facingYaw = lerpAngle(rival.facingYaw, Math.atan2(dirX, dirZ), 1 - Math.exp(-12 * dt));
        this.applyMovement(rival, strafeX / len, strafeZ / len, moveSpeed * 0.78, dt);
        return;
      }
    }

    // Default relentless hunt toward player
    rival.facingYaw = lerpAngle(rival.facingYaw, Math.atan2(dirX, dirZ), 1 - Math.exp(-10 * dt));
    const desired = dist > rival.attackRange * 0.85 ? moveSpeed : 0;
    this.applyMovement(rival, dirX, dirZ, desired, dt);
  }

  private chooseSkill(rival: RivalChimera, dist: number): RivalSkillKind | null {
    const candidates: RivalSkillKind[] = [];
    for (const s of rival.skills) {
      if (s === 'cataclysm_slam' && rival.phase < 2) continue;
      if (s === 'shell_guard' && (rival.shellGuardTimer > 0 || rival.hp > rival.maxHp * 0.75)) continue;
      if (
        (s === 'quake_stomp' ||
          s === 'permafrost_slam' ||
          s === 'sovereign_roar' ||
          s === 'cataclysm_slam') &&
        dist > 11.5
      )
        continue;
      if (
        (s === 'venom_spit' ||
          s === 'glacial_gale' ||
          s === 'venom_barrage' ||
          s === 'sky_dive') &&
        dist < 5.5
      )
        continue;
      candidates.push(s);
    }
    if (candidates.length === 0) return null;
    // Phase 2 Prime Sovereign strongly favors Cataclysm Slam when in range
    if (rival.phase === 2 && candidates.includes('cataclysm_slam') && Math.random() < 0.45) {
      return 'cataclysm_slam';
    }
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  private beginSkillTelegraph(
    rival: RivalChimera,
    skill: RivalSkillKind,
    px: number,
    pz: number,
  ): void {
    rival.pendingSkill = skill;
    rival.aiState = 'skill_telegraph';
    rival.skillTargetX = px;
    rival.skillTargetZ = pz;

    const cdBase = rival.phase === 2 ? 4.4 : rival.isPrime ? 5.6 : 6.4;
    rival.skillCooldownTimer = cdBase;
    this.emitRivalVoice(rival, 'combat');

    switch (skill) {
      case 'shell_guard':
        rival.telegraphTimer = 0.25;
        break;
      case 'pounce':
        rival.telegraphTimer = 0.45;
        this.entities.spawnAoeTelegraph(px, pz, 3.4, 0.48, rival.isGhost ? 0x38e8ff : 0xf97316);
        break;
      case 'venom_spit':
      case 'glacial_gale':
      case 'venom_barrage':
        rival.telegraphTimer = 0.5;
        break;
      case 'quake_stomp':
        rival.telegraphTimer = 0.8;
        rival.skillTargetX = rival.position.x;
        rival.skillTargetZ = rival.position.z;
        this.entities.spawnAoeTelegraph(
          rival.position.x,
          rival.position.z,
          5.8,
          0.8,
          rival.isGhost ? 0x38e8ff : 0xef4444,
        );
        break;
      case 'permafrost_slam':
        rival.telegraphTimer = 0.82;
        rival.skillTargetX = rival.position.x;
        rival.skillTargetZ = rival.position.z;
        this.entities.spawnAoeTelegraph(rival.position.x, rival.position.z, 6.0, 0.82, 0x38e8ff);
        break;
      case 'sovereign_roar':
        rival.telegraphTimer = 0.75;
        rival.skillTargetX = rival.position.x;
        rival.skillTargetZ = rival.position.z;
        this.entities.spawnAoeTelegraph(rival.position.x, rival.position.z, 7.2, 0.75, 0xfbbf24);
        break;
      case 'sky_dive':
        rival.telegraphTimer = 0.52;
        this.entities.spawnAoeTelegraph(px, pz, 6.4, 1.12, 0xf59e0b);
        break;
      case 'cataclysm_slam':
        rival.telegraphTimer = 0.95;
        rival.skillTargetX = rival.position.x;
        rival.skillTargetZ = rival.position.z;
        this.entities.spawnAoeTelegraph(rival.position.x, rival.position.z, 9.2, 0.95, 0xd946ef);
        break;
    }
  }

  private executeSkill(
    rival: RivalChimera,
    skill: RivalSkillKind | null,
    player: Player,
    dirX: number,
    dirZ: number,
    hooks: RivalCombatHooks,
  ): void {
    if (!skill) {
      rival.aiState = 'hunt';
      return;
    }

    switch (skill) {
      case 'shell_guard': {
        rival.activateShellGuard(2.8);
        this.entities.spawnImpactParticles(
          { x: rival.position.x, y: rival.position.y + 1.2, z: rival.position.z },
          0x4ade80,
          14,
          5.5,
        );
        rival.aiState = 'hunt';
        break;
      }

      case 'pounce': {
        const dashDx = rival.skillTargetX - rival.position.x;
        const dashDz = rival.skillTargetZ - rival.position.z;
        const len = Math.hypot(dashDx, dashDz) || 1;
        const jumpDist = Math.min(8.5, len);
        const targetX = rival.position.x + (dashDx / len) * jumpDist;
        const targetZ = rival.position.z + (dashDz / len) * jumpDist;
        this.collisions.resolveCircle(targetX, targetZ, rival.collisionRadius, this.resolvedPos);
        rival.position.x = this.resolvedPos.x;
        rival.position.z = this.resolvedPos.z;
        rival.position.y = getHeight(rival.position.x, rival.position.z);
        rival.triggerLungeVisual();

        hooks.onRivalAoeDetonate(rival, rival.position.x, rival.position.z, 3.5, 1.25, 0xf97316, 11.0);
        rival.aiState = 'hunt';
        break;
      }

      case 'venom_spit': {
        rival.triggerLungeVisual();
        this.entities.spawnEnemyProjectile(
          rival.position,
          dirX,
          dirZ,
          20,
          22,
          rival.isGhost ? 0x38e8ff : 0xa855f7,
          (hx, hz) => hooks.onRivalProjectileHitPlayer(rival, Math.round(rival.attack * 0.95), hx, hz),
        );
        rival.aiState = 'hunt';
        break;
      }

      case 'glacial_gale': {
        rival.triggerLungeVisual();
        this.entities.spawnEnemyProjectile(
          rival.position,
          dirX,
          dirZ,
          23,
          24,
          0x38e8ff,
          (hx, hz) => {
            hooks.onRivalProjectileHitPlayer(rival, Math.round(rival.attack * 1.05), hx, hz);
            this.entities.spawnImpactParticles(
              { x: hx, y: getHeight(hx, hz) + 0.9, z: hz },
              0x7dd3fc,
              12,
              5.8,
            );
          },
        );
        rival.aiState = 'hunt';
        break;
      }

      case 'permafrost_slam': {
        rival.triggerLungeVisual();
        hooks.onRivalAoeDetonate(rival, rival.skillTargetX, rival.skillTargetZ, 6.0, 1.4, 0x38e8ff, 15.5);
        rival.aiState = 'hunt';
        break;
      }

      case 'venom_barrage': {
        // Prime Sovereign 3-way spreading toxic projectiles
        rival.triggerLungeVisual();
        const baseYaw = Math.atan2(dirX, dirZ);
        for (const spread of [-0.28, 0, 0.28]) {
          const sy = baseYaw + spread;
          this.entities.spawnEnemyProjectile(
            rival.position,
            Math.sin(sy),
            Math.cos(sy),
            21,
            25,
            0xc026d3,
            (hx, hz) => hooks.onRivalProjectileHitPlayer(rival, Math.round(rival.attack * 0.9), hx, hz),
          );
        }
        rival.aiState = 'hunt';
        break;
      }

      case 'quake_stomp': {
        rival.triggerLungeVisual();
        hooks.onRivalAoeDetonate(rival, rival.skillTargetX, rival.skillTargetZ, 5.8, 1.35, 0xef4444, 15.0);
        rival.aiState = 'hunt';
        break;
      }

      case 'sovereign_roar': {
        rival.triggerLungeVisual();
        hooks.onRivalAoeDetonate(rival, rival.skillTargetX, rival.skillTargetZ, 7.2, 1.25, 0xfbbf24, 17.0);
        rival.aiState = 'hunt';
        break;
      }

      case 'sky_dive': {
        rival.leapStart.copy(rival.position);
        this.collisions.resolveCircle(
          rival.skillTargetX,
          rival.skillTargetZ,
          rival.collisionRadius,
          this.resolvedPos,
        );
        rival.leapEnd.set(
          this.resolvedPos.x,
          getHeight(this.resolvedPos.x, this.resolvedPos.z),
          this.resolvedPos.z,
        );
        rival.leapDuration = 0.6;
        rival.leapTimer = 0.6;
        rival.aiState = 'leaping';
        break;
      }

      case 'cataclysm_slam': {
        rival.triggerLungeVisual();
        hooks.onRivalAoeDetonate(rival, rival.skillTargetX, rival.skillTargetZ, 9.2, 1.65, 0xd946ef, 19.5);
        rival.aiState = 'hunt';
        break;
      }
    }

    // Keep player reference used cleanly
    void player;
  }

  private applyMovement(
    rival: RivalChimera,
    dirX: number,
    dirZ: number,
    speed: number,
    dt: number,
  ): void {
    const vx = dirX * speed + rival.knockbackVel.x;
    const vz = dirZ * speed + rival.knockbackVel.y;
    const nextX = rival.position.x + vx * dt;
    const nextZ = rival.position.z + vz * dt;

    this.collisions.resolveCircle(nextX, nextZ, rival.collisionRadius, this.resolvedPos);
    const moved = Math.hypot(
      this.resolvedPos.x - rival.position.x,
      this.resolvedPos.z - rival.position.z,
    );

    rival.position.x = this.resolvedPos.x;
    rival.position.z = this.resolvedPos.z;
    rival.position.y = getHeight(rival.position.x, rival.position.z);
    rival.currentSpeed = dt > 0 ? moved / dt : 0;

    rival.knockbackVel.multiplyScalar(Math.exp(-9.5 * dt));
    if (rival.knockbackVel.lengthSq() < 0.01) {
      rival.knockbackVel.set(0, 0);
    }
  }

  private emitRivalVoice(rival: RivalChimera, trigger: 'chase' | 'combat'): void {
    this.events.emit('animal:voice', {
      uid: rival.uid,
      animalId: rival.dominantSpecies.id,
      isBoss: true,
      trigger,
      worldPos: { x: rival.position.x, y: rival.position.y, z: rival.position.z },
    });
  }
}
