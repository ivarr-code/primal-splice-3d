import * as THREE from 'three';
import {
  ANIMALS,
  BOSS_ANIMALS,
  type AnimalData,
  type AnimalId,
  type BossId,
} from '../data/animals';
import { isInSnowBiome, PLAYABLE_RADIUS, SPAWN_CLEAR_RADIUS } from '../data/biomes';
import type { AssetFactory } from '../core/AssetFactory';
import type { EventBus } from '../core/EventBus';
import type { CollisionRegistry } from '../world/CollisionRegistry';
import {
  getFreshWaterSignedDistance,
  getHeight,
  getLakeRadiusAtAngle,
  getRiverPolyline,
  getTerrainSlope,
  getWaterDepth,
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
} from '../world/TerrainHeight';
import { RUIN_CLUSTERS } from '../world/WorldGenerator';
import { Animal } from './Animal';
import { DnaOrb } from './DnaOrb';
import { RivalChimera } from './RivalChimera';
import type { GhostRivalCandidate } from '../systems/LeaderboardService';
import {
  getWorldTierAttackMultiplier,
  getWorldTierHpMultiplier,
  getWorldTierSpeedMultiplier,
} from '../systems/InfamySystem';

const BOSS_RESPAWN_DELAY_SEC = 90;

interface SlashEffect {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
}

interface BurstParticle {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  age: number;
  duration: number;
  spin: number;
}

interface AoeTelegraphEffect {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  fillMesh: THREE.Mesh;
  ringGeo: THREE.BufferGeometry;
  fillGeo: THREE.BufferGeometry;
  ringMat: THREE.MeshBasicMaterial;
  fillMat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  cancelled: boolean;
  onDetonate?: () => void;
}

interface PoisonPuddleHazard {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.MeshBasicMaterial;
  x: number;
  z: number;
  radius: number;
  remaining: number;
  tickTimer: number;
  damagePerTick: number;
  onHitPlayer: (damage: number, x: number, z: number) => void;
}

interface ActiveEnemyProjectile {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  pos: THREE.Vector3;
  dirX: number;
  dirZ: number;
  speed: number;
  traveled: number;
  maxDistance: number;
  trailAccum: number;
  color: number;
  onHitPlayer: (x: number, z: number) => void;
}

export interface ProjectileHitCallback {
  (x: number, y: number, z: number, directAnimal: Animal | null): void;
}

interface ActiveProjectile {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  pos: THREE.Vector3;
  dirX: number;
  dirZ: number;
  speed: number;
  traveled: number;
  maxDistance: number;
  trailAccum: number;
  onHit: ProjectileHitCallback;
}

/** Builds a ground-conformal ring/disc geometry hugging TerrainHeight.getHeight(x, z). */
function createGroundDiscGeometry(
  cx: number,
  cz: number,
  innerR: number,
  outerR: number,
  segments = 24,
  lift = 0.16,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const cos = Math.cos(a);
    const sin = Math.sin(a);

    const ix = cx + cos * innerR;
    const iz = cz + sin * innerR;
    const ox = cx + cos * outerR;
    const oz = cz + sin * outerR;

    positions.push(cos * innerR, getHeight(ix, iz) - getHeight(cx, cz) + lift, sin * innerR);
    positions.push(cos * outerR, getHeight(ox, oz) - getHeight(cx, cz) + lift, sin * outerR);

    if (i < segments) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2);
      indices.push(base + 1, base + 3, base + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Manages wildlife population across 10 species + 2 Biome Bosses (90s respawn cycle),
 * collectible regular & Apex DNA Orbs, ground-hugging Boss AoE telegraphs,
 * Emperor Scorpion poison puddles, Venom Spit projectiles, and low-poly VFX.
 */
export class EntityManager {
  private readonly root = new THREE.Group();
  private readonly animals: Animal[] = [];
  private readonly orbs: DnaOrb[] = [];
  private readonly slashes: SlashEffect[] = [];
  private readonly particles: BurstParticle[] = [];
  private readonly telegraphs: AoeTelegraphEffect[] = [];
  private readonly puddles: PoisonPuddleHazard[] = [];
  private readonly projectiles: ActiveProjectile[] = [];
  private readonly enemyProjectiles: ActiveEnemyProjectile[] = [];
  private readonly bossRespawnTimers = new Map<BossId, number>();
  private activeRival: RivalChimera | null = null;
  private worldTier = 1;
  private extraEnemyHpMultiplier = 1.0;

  private respawnCheckTimer = 0;
  private frameCounter = 0;
  // Pre-allocated zero-GC scratch arrays for Android max-4 nearest shadow casters
  private readonly nearestShadowIdx = new Int32Array(4);
  private readonly nearestShadowDist = new Float32Array(4);

  constructor(
    scene: THREE.Scene,
    private readonly assets: AssetFactory,
    private readonly collisions: CollisionRegistry,
    private readonly events: EventBus,
  ) {
    this.root.name = 'entities_root';
    scene.add(this.root);
  }

  /** Populates the island initially across all 10 species + 2 Biome Bosses. */
  populateInitialWildlife(playerPos: THREE.Vector3): void {
    for (const species of ANIMALS) {
      for (let i = 0; i < species.populationTarget; i++) {
        this.trySpawnSpecies(species, playerPos, 16);
      }
    }

    for (const boss of BOSS_ANIMALS) {
      this.trySpawnSpecies(boss, playerPos, 30);
    }
  }

  getAnimals(): readonly Animal[] {
    return this.animals;
  }

  getActiveRival(): RivalChimera | null {
    return this.activeRival;
  }

  setWorldTier(worldTier: number): void {
    this.worldTier = Math.max(1, Math.floor(worldTier));
  }

  /** Used by Daily Challenge "Mangsa Tangguh" (1.4x enemy HP). */
  setExtraEnemyHpMultiplier(mult: number): void {
    this.extraEnemyHpMultiplier = Math.max(1.0, mult);
  }

  /** Resets wildlife & bosses for a higher World Tier Endless Loop with scaled stats. */
  repopulateForWorldTier(worldTier: number, playerPos: THREE.Vector3): void {
    this.worldTier = Math.max(1, Math.floor(worldTier));
    this.removeRival();
    this.calmAllAnimals();

    for (const a of this.animals) {
      this.root.remove(a.mesh);
      a.dispose();
    }
    this.animals.length = 0;

    for (const o of this.orbs) {
      this.root.remove(o.mesh);
      o.dispose();
    }
    this.orbs.length = 0;
    this.bossRespawnTimers.clear();
    this.populateInitialWildlife(playerPos);
  }

  /** Spawns a Rival / Ghost Rival (Lv.1..4) 70-95u away or Prime Sovereign (Lv.5) near center altar. */
  spawnRival(
    level: number,
    worldTier: number,
    playerPos: THREE.Vector3,
    ghostSpec: GhostRivalCandidate | null = null,
    overrideSpawnDistance?: number,
  ): RivalChimera {
    this.removeRival();
    const isPrime = level >= 5;
    let spawnX = 0;
    let spawnZ = 0;

    if (isPrime) {
      // Spawn Prime Sovereign near the central altar, offset safely from player if player is right at origin
      const pDist = Math.hypot(playerPos.x, playerPos.z);
      if (pDist < 26) {
        const ang = Math.atan2(-playerPos.z || 1, -playerPos.x || 0.5);
        spawnX = Math.cos(ang) * 34;
        spawnZ = Math.sin(ang) * 34;
      } else {
        spawnX = 0;
        spawnZ = -6;
      }
    } else if (overrideSpawnDistance !== undefined) {
      // Deterministic visible spawn directly north (-Z) of player for QA / showcase testing
      spawnX = playerPos.x;
      spawnZ = playerPos.z - overrideSpawnDistance;
    } else {
      let found = false;
      for (let i = 0; i < 36; i++) {
        const ang = Math.random() * Math.PI * 2;
        const dist = 70 + Math.random() * 25;
        const cx = playerPos.x + Math.cos(ang) * dist;
        const cz = playerPos.z + Math.sin(ang) * dist;
        if (Math.hypot(cx, cz) > PLAYABLE_RADIUS - 12) continue;
        if (getHeight(cx, cz) < 0.8) continue;
        if (this.collisions.hasOverlap(cx, cz, 1.5, 1.0)) continue;
        spawnX = cx;
        spawnZ = cz;
        found = true;
        break;
      }
      if (!found) {
        const inward = Math.atan2(-playerPos.z, -playerPos.x);
        spawnX = playerPos.x + Math.cos(inward) * 68;
        spawnZ = playerPos.z + Math.sin(inward) * 68;
      }
    }

    const rival = new RivalChimera(level, worldTier, spawnX, spawnZ, this.assets, ghostSpec);
    if (this.extraEnemyHpMultiplier > 1.01) {
      const scaledMax = Math.round(rival.maxHp * this.extraEnemyHpMultiplier);
      (rival as { maxHp: number }).maxHp = scaledMax;
      rival.hp = scaledMax;
    }
    this.activeRival = rival;
    this.root.add(rival.mesh);
    this.spawnImpactParticles(
      { x: spawnX, y: rival.position.y + 1.5, z: spawnZ },
      isPrime ? 0xfbbf24 : rival.isGhost ? 0x38e8ff : 0xef4444,
      28,
      8.5,
    );
    return rival;
  }

  removeRival(): void {
    if (!this.activeRival) return;
    this.root.remove(this.activeRival.mesh);
    this.activeRival.dispose();
    this.activeRival = null;
  }

  /** Launches a toxic enemy projectile (Rival Venom Spit / Prime Sovereign Venom Barrage). */
  spawnEnemyProjectile(
    origin: THREE.Vector3,
    dirX: number,
    dirZ: number,
    speed: number,
    maxDistance: number,
    color: number,
    onHitPlayer: (x: number, z: number) => void,
  ): void {
    const material = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.95,
      flatShading: true,
      roughness: 0.2,
    });
    const mesh = new THREE.Mesh(this.assets.getProjectileGeometry(), material);
    mesh.scale.setScalar(1.25);
    const pos = new THREE.Vector3(origin.x + dirX * 1.2, origin.y + 1.4, origin.z + dirZ * 1.2);
    mesh.position.copy(pos);
    this.root.add(mesh);

    this.enemyProjectiles.push({
      mesh,
      material,
      pos,
      dirX,
      dirZ,
      speed,
      traveled: 0,
      maxDistance,
      trailAccum: 0,
      color,
      onHitPlayer,
    });
  }

  getOrbs(): readonly DnaOrb[] {
    return this.orbs;
  }

  findNearbyBoss(playerPos: THREE.Vector3, maxRadius = 28): Animal | null {
    let closest: Animal | null = null;
    let bestDistSq = maxRadius * maxRadius;

    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      if (!a.alive || !a.data.isBoss) continue;
      const dx = a.position.x - playerPos.x;
      const dz = a.position.z - playerPos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq <= bestDistSq) {
        bestDistSq = distSq;
        closest = a;
      }
    }

    return closest;
  }

  removeAnimal(animal: Animal): void {
    const idx = this.animals.indexOf(animal);
    if (idx === -1) return;
    this.animals.splice(idx, 1);
    this.root.remove(animal.mesh);
    animal.dispose();

    // Schedule 90-second respawn timer if a Biome Boss was defeated
    if (animal.data.isBoss) {
      this.bossRespawnTimers.set(animal.data.id as BossId, BOSS_RESPAWN_DELAY_SEC);
    }
  }

  spawnDnaOrb(animal: AnimalData, x: number, z: number, isApex = false): DnaOrb {
    const orb = new DnaOrb(animal, x, z, this.assets, isApex);
    this.orbs.push(orb);
    this.root.add(orb.mesh);
    return orb;
  }

  /** Deterministic QA helper to spawn a specific species or Biome Boss at (x, z). */
  spawnSpecificAnimal(animalData: AnimalData, x: number, z: number): Animal {
    const a = new Animal(animalData, x, z, this.assets, 1, 1, 1);
    this.animals.push(a);
    this.root.add(a.mesh);
    return a;
  }

  removeOrb(orb: DnaOrb): void {
    const idx = this.orbs.indexOf(orb);
    if (idx === -1) return;
    this.orbs.splice(idx, 1);
    this.root.remove(orb.mesh);
    orb.dispose();
  }

  findNearestOrb(playerPos: THREE.Vector3, maxRadius: number): DnaOrb | null {
    let best: DnaOrb | null = null;
    let bestDistSq = maxRadius * maxRadius;

    for (let i = 0; i < this.orbs.length; i++) {
      const orb = this.orbs[i];
      if (orb.isExpired) continue;
      const dx = orb.position.x - playerPos.x;
      const dz = orb.position.z - playerPos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq <= bestDistSq) {
        bestDistSq = distSq;
        best = orb;
      }
    }

    return best;
  }

  /** Spawns a rectangular ground-hugging charge lane telegraph for Frost Mammoth's Tusk Charge. */
  spawnChargePathTelegraph(
    originX: number,
    originZ: number,
    dirX: number,
    dirZ: number,
    length: number,
    width: number,
    duration: number,
    color: number,
    onDetonate?: () => void,
  ): AoeTelegraphEffect {
    const midX = originX + dirX * (length * 0.5);
    const midZ = originZ + dirZ * (length * 0.5);
    const baseY = getHeight(midX, midZ);
    const yaw = Math.atan2(dirX, dirZ);

    const group = new THREE.Group();
    group.position.set(midX, baseY + 0.22, midZ);
    group.rotation.y = yaw;

    const ringGeo = new THREE.PlaneGeometry(width, length);
    ringGeo.rotateX(-Math.PI / 2);
    const fillGeo = new THREE.PlaneGeometry(width * 0.86, length);
    fillGeo.rotateX(-Math.PI / 2);

    const ringMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      wireframe: true,
    });
    const fillMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    const fillMesh = new THREE.Mesh(fillGeo, fillMat);
    fillMesh.scale.set(1, 1, 0.12);
    group.add(ringMesh, fillMesh);
    this.root.add(group);

    const fx: AoeTelegraphEffect = {
      group,
      ringMesh,
      fillMesh,
      ringGeo,
      fillGeo,
      ringMat,
      fillMat,
      age: 0,
      duration,
      cancelled: false,
      onDetonate,
    };
    this.telegraphs.push(fx);
    return fx;
  }

  /** Spawns a ground-hugging expanding AoE telegraph ring (for Boss Ground Slam / Venom Nova or Quake Stomp). */
  spawnAoeTelegraph(
    x: number,
    z: number,
    radius: number,
    duration: number,
    color: number,
    onDetonate?: () => void,
  ): AoeTelegraphEffect {
    const baseY = getHeight(x, z);
    const group = new THREE.Group();
    group.position.set(x, baseY, z);

    const ringGeo = createGroundDiscGeometry(x, z, Math.max(0.2, radius - 0.38), radius, 28, 0.17);
    const fillGeo = createGroundDiscGeometry(x, z, 0.05, radius, 24, 0.14);

    const ringMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const fillMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    const fillMesh = new THREE.Mesh(fillGeo, fillMat);
    fillMesh.scale.set(0.12, 1, 0.12);
    group.add(ringMesh, fillMesh);
    this.root.add(group);

    const fx: AoeTelegraphEffect = {
      group,
      ringMesh,
      fillMesh,
      ringGeo,
      fillGeo,
      ringMat,
      fillMat,
      age: 0,
      duration,
      cancelled: false,
      onDetonate,
    };
    this.telegraphs.push(fx);
    return fx;
  }

  /** Spawns a ground-hugging bubbling poison puddle hazard (Emperor Scorpion Venom Nova). */
  spawnPoisonPuddle(
    x: number,
    z: number,
    radius: number,
    duration: number,
    damagePerTick: number,
    onHitPlayer: (damage: number, px: number, pz: number) => void,
  ): void {
    const baseY = getHeight(x, z);
    const geo = createGroundDiscGeometry(x, z, 0.05, radius, 24, 0.14);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xa855f7,
      transparent: true,
      opacity: 0.44,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, baseY, z);
    this.root.add(mesh);

    this.puddles.push({
      mesh,
      geo,
      mat,
      x,
      z,
      radius,
      remaining: duration,
      tickTimer: 0.35,
      damagePerTick,
      onHitPlayer,
    });
  }

  /** Launches a player Venom Spit projectile traveling forward over terrain. */
  spawnProjectile(
    origin: THREE.Vector3,
    dirX: number,
    dirZ: number,
    speed: number,
    maxDistance: number,
    onHit: ProjectileHitCallback,
  ): void {
    const material = new THREE.MeshStandardMaterial({
      color: 0x84cc16,
      emissive: 0xa855f7,
      emissiveIntensity: 0.9,
      flatShading: true,
      roughness: 0.2,
    });
    const mesh = new THREE.Mesh(this.assets.getProjectileGeometry(), material);
    const pos = new THREE.Vector3(origin.x + dirX * 0.9, origin.y + 1.15, origin.z + dirZ * 0.9);
    mesh.position.copy(pos);
    this.root.add(mesh);

    this.projectiles.push({
      mesh,
      material,
      pos,
      dirX,
      dirZ,
      speed,
      traveled: 0,
      maxDistance,
      trailAccum: 0,
      onHit,
    });
  }

  /** Spawns a brief 3D low-poly melee slash arc in front of the attacker. */
  spawnSlashEffect(origin: THREE.Vector3, yaw: number, color = 0xe0f7fa, scale = 1.0): void {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.assets.getSlashArcGeometry(), material);
    mesh.position.set(origin.x, origin.y + 1.05, origin.z);
    mesh.rotation.y = yaw;
    mesh.scale.setScalar(scale);
    this.root.add(mesh);

    this.slashes.push({
      mesh,
      material,
      age: 0,
      duration: 0.17,
    });
  }

  /** Spawns low-poly faceted burst particles (hit impacts, death bursts, DNA absorption). */
  spawnImpactParticles(
    origin: { x: number; y: number; z: number },
    color: number,
    count = 8,
    speed = 5.5,
  ): void {
    const geo = this.assets.getParticleGeometry();
    for (let i = 0; i < count; i++) {
      const material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
      });
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.set(origin.x, origin.y, origin.z);
      const scale = 0.65 + Math.random() * 0.85;
      mesh.scale.setScalar(scale);
      this.root.add(mesh);

      const angle = Math.random() * Math.PI * 2;
      const horiz = (0.4 + Math.random() * 0.8) * speed;
      const up = (0.45 + Math.random() * 0.7) * speed;

      this.particles.push({
        mesh,
        material,
        vel: new THREE.Vector3(Math.cos(angle) * horiz, up, Math.sin(angle) * horiz),
        age: 0,
        duration: 0.35 + Math.random() * 0.25,
        spin: (Math.random() - 0.5) * 14,
      });
    }
  }

  /** Resets hostility of nearby animals and clears active ground hazards on respawn. */
  calmAllAnimals(): void {
    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      a.provoked = false;
      a.telegraphTimer = 0;
      a.aoeTelegraphTimer = 0;
      a.stunTimer = 0;
      if (a.aiState !== 'patrol') {
        a.aiState = 'return';
      }
    }

    for (let i = this.telegraphs.length - 1; i >= 0; i--) {
      this.disposeTelegraph(i);
    }
    for (let i = this.puddles.length - 1; i >= 0; i--) {
      this.disposePuddle(i);
    }
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      this.disposeProjectile(i);
    }
    for (let i = this.enemyProjectiles.length - 1; i >= 0; i--) {
      this.disposeEnemyProjectile(i);
    }
  }

  update(
    dt: number,
    playerPos: THREE.Vector3,
    cameraQuat: THREE.Quaternion,
    allowAnimalShadows = true,
    isMobile = false,
    isAndroid = false,
  ): void {
    this.frameCounter = (this.frameCounter + 1) & 0x3fffffff;

    // On Android, strictly cap dynamic castShadow to at most the 4 nearest animals/Bosses within 20u (zero GC!)
    if (isAndroid && allowAnimalShadows) {
      for (let k = 0; k < 4; k++) {
        this.nearestShadowIdx[k] = -1;
        this.nearestShadowDist[k] = 20;
      }
      for (let i = 0; i < this.animals.length; i++) {
        const a = this.animals[i];
        const d = Math.hypot(a.position.x - playerPos.x, a.position.z - playerPos.z);
        if (d >= 20) continue;
        // Find worst slot among the 4 slots
        let worstSlot = 0;
        let worstDist = this.nearestShadowDist[0];
        for (let k = 1; k < 4; k++) {
          if (this.nearestShadowDist[k] > worstDist) {
            worstDist = this.nearestShadowDist[k];
            worstSlot = k;
          }
        }
        if (d < worstDist) {
          this.nearestShadowDist[worstSlot] = d;
          this.nearestShadowIdx[worstSlot] = i;
        }
      }
    }

    // 1. Update animal & active Rival visual poses with distance culling & 3-tier LOD
    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      const dist = Math.hypot(a.position.x - playerPos.x, a.position.z - playerPos.z);
      let shadowGranted = true;
      if (isAndroid && allowAnimalShadows) {
        shadowGranted =
          i === this.nearestShadowIdx[0] ||
          i === this.nearestShadowIdx[1] ||
          i === this.nearestShadowIdx[2] ||
          i === this.nearestShadowIdx[3];
      }
      a.updateVisuals(
        dt,
        cameraQuat,
        dist,
        allowAnimalShadows,
        isMobile,
        this.frameCounter,
        isAndroid,
        shadowGranted,
      );
    }
    if (this.activeRival && this.activeRival.alive) {
      this.activeRival.updateVisuals(dt);
    }

    // 2. Update DNA Orbs (distance-culled for regular orbs) and prune expired ones
    const orbCullDistSq = isAndroid ? 65 * 65 : isMobile ? 95 * 95 : 135 * 135;
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const orb = this.orbs[i];
      orb.update(dt);
      if (orb.isExpired) {
        this.orbs.splice(i, 1);
        this.root.remove(orb.mesh);
        orb.dispose();
      } else if (!orb.isApex) {
        const dx = orb.position.x - playerPos.x;
        const dz = orb.position.z - playerPos.z;
        if (dx * dx + dz * dz > orbCullDistSq) {
          orb.mesh.visible = false;
        }
      }
    }

    // 3. Update ground AoE telegraphs
    for (let i = this.telegraphs.length - 1; i >= 0; i--) {
      const fx = this.telegraphs[i];
      if (fx.cancelled) {
        this.disposeTelegraph(i);
        continue;
      }
      fx.age += dt;
      const t = Math.min(1, fx.age / Math.max(0.05, fx.duration));
      const fillScale = 0.12 + t * 0.88;
      fx.fillMesh.scale.set(fillScale, 1, fillScale);
      fx.fillMat.opacity = 0.22 + t * 0.34;
      fx.ringMat.opacity = 0.72 + Math.sin(fx.age * 26) * 0.22;

      if (t >= 1) {
        const cb = fx.onDetonate;
        this.disposeTelegraph(i);
        cb?.();
      }
    }

    // 4. Update Emperor Scorpion poison puddles
    for (let i = this.puddles.length - 1; i >= 0; i--) {
      const p = this.puddles[i];
      p.remaining -= dt;
      if (p.remaining <= 0) {
        this.disposePuddle(i);
        continue;
      }

      p.mat.opacity = Math.min(0.45, p.remaining * 0.45) * (0.85 + Math.sin(p.remaining * 9) * 0.15);
      p.tickTimer -= dt;
      if (p.tickTimer <= 0) {
        p.tickTimer = 0.6;
        // Occasional toxic bubble particle
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * p.radius * 0.85;
        const bx = p.x + Math.cos(a) * r;
        const bz = p.z + Math.sin(a) * r;
        this.spawnImpactParticles({ x: bx, y: getHeight(bx, bz) + 0.25, z: bz }, 0xc026d3, 2, 2.6);

        const dx = playerPos.x - p.x;
        const dz = playerPos.z - p.z;
        if (dx * dx + dz * dz <= p.radius * p.radius) {
          p.onHitPlayer(p.damagePerTick, p.x, p.z);
        }
      }
    }

    // 5. Update Venom Spit projectiles
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const proj = this.projectiles[i];
      const step = proj.speed * dt;
      proj.pos.x += proj.dirX * step;
      proj.pos.z += proj.dirZ * step;
      proj.traveled += step;

      // Follow terrain elevation gracefully at chest height so shots glide smoothly over hills
      const groundY = getHeight(proj.pos.x, proj.pos.z);
      proj.pos.y = Math.max(groundY + 0.9, proj.pos.y + (groundY + 1.05 - proj.pos.y) * Math.min(1, 10 * dt));
      proj.mesh.position.copy(proj.pos);
      proj.mesh.rotation.y += dt * 12;
      proj.mesh.rotation.x += dt * 8;

      proj.trailAccum += dt;
      if (proj.trailAccum >= 0.045) {
        proj.trailAccum = 0;
        this.spawnImpactParticles(proj.pos, 0x84cc16, 1, 1.8);
      }

      // Check direct hit against living animals
      let hitAnimal: Animal | null = null;
      for (let j = 0; j < this.animals.length; j++) {
        const a = this.animals[j];
        if (!a.alive) continue;
        const dx = a.position.x - proj.pos.x;
        const dz = a.position.z - proj.pos.z;
        const hitR = a.data.collisionRadius + 0.55;
        if (dx * dx + dz * dz <= hitR * hitR) {
          hitAnimal = a;
          break;
        }
      }

      const hitProp = this.collisions.hasOverlap(proj.pos.x, proj.pos.z, 0.3, 0);
      const outOfBounds = Math.hypot(proj.pos.x, proj.pos.z) > PLAYABLE_RADIUS;
      let hitRival = false;
      if (!hitAnimal && this.activeRival && this.activeRival.alive) {
        const rdx = this.activeRival.position.x - proj.pos.x;
        const rdz = this.activeRival.position.z - proj.pos.z;
        const rHit = this.activeRival.collisionRadius + 0.65;
        if (rdx * rdx + rdz * rdz <= rHit * rHit) {
          hitRival = true;
        }
      }

      if (hitAnimal || hitRival || hitProp || outOfBounds || proj.traveled >= proj.maxDistance) {
        const { x, y, z } = proj.pos;
        const cb = proj.onHit;
        this.disposeProjectile(i);
        cb(x, y, z, hitAnimal);
      }
    }

    // 5b. Update Rival / Prime Sovereign enemy projectiles
    for (let i = this.enemyProjectiles.length - 1; i >= 0; i--) {
      const ep = this.enemyProjectiles[i];
      const step = ep.speed * dt;
      ep.pos.x += ep.dirX * step;
      ep.pos.z += ep.dirZ * step;
      ep.traveled += step;

      const groundY = getHeight(ep.pos.x, ep.pos.z);
      ep.pos.y = Math.max(groundY + 0.9, ep.pos.y + (groundY + 1.1 - ep.pos.y) * Math.min(1, 10 * dt));
      ep.mesh.position.copy(ep.pos);
      ep.mesh.rotation.y += dt * 11;

      ep.trailAccum += dt;
      if (ep.trailAccum >= 0.05) {
        ep.trailAccum = 0;
        this.spawnImpactParticles(ep.pos, ep.color, 1, 1.8);
      }

      const pdx = playerPos.x - ep.pos.x;
      const pdz = playerPos.z - ep.pos.z;
      const hitPlayer = pdx * pdx + pdz * pdz <= 1.25 * 1.25;
      const hitProp = this.collisions.hasOverlap(ep.pos.x, ep.pos.z, 0.32, 0);
      const outOfBounds = Math.hypot(ep.pos.x, ep.pos.z) > PLAYABLE_RADIUS;

      if (hitPlayer || hitProp || outOfBounds || ep.traveled >= ep.maxDistance) {
        const { x, y, z } = ep.pos;
        const cb = ep.onHitPlayer;
        this.spawnImpactParticles({ x, y, z }, ep.color, 9, 4.8);
        this.disposeEnemyProjectile(i);
        if (hitPlayer) cb(x, z);
      }
    }

    // 6. Update 3D slash arcs
    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const s = this.slashes[i];
      s.age += dt;
      const t = s.age / s.duration;
      if (t >= 1) {
        this.slashes.splice(i, 1);
        this.root.remove(s.mesh);
        s.material.dispose();
      } else {
        s.material.opacity = (1 - t) * 0.85;
        s.mesh.rotation.y += dt * 3.8;
        s.mesh.scale.setScalar(1 + t * 0.24);
      }
    }

    // 7. Update impact/absorb particles
    this.updateParticlesOnly(dt);

    // 8. Tick 90s Boss respawn timers
    for (const [bossId, remaining] of this.bossRespawnTimers) {
      const next = remaining - dt;
      if (next <= 0) {
        const bossData = BOSS_ANIMALS.find((b) => b.id === bossId);
        if (bossData && this.trySpawnSpecies(bossData, playerPos, 28)) {
          this.bossRespawnTimers.delete(bossId);
          this.events.emit('hud:toast', {
            message: `⚠ Boss ${bossData.name} muncul kembali di Zona ${bossData.biomeZone}!`,
            accentColor:
              bossId === 'boss_emperor_scorpion'
                ? '#c026d3'
                : bossId === 'boss_frost_mammoth'
                  ? '#38bdf8'
                  : '#f97316',
          });
        } else {
          this.bossRespawnTimers.set(bossId, 3);
        }
      } else {
        this.bossRespawnTimers.set(bossId, next);
      }
    }

    // 9. Periodic off-screen wildlife population replenishment
    this.respawnCheckTimer += dt;
    if (this.respawnCheckTimer >= 2.2) {
      this.respawnCheckTimer = 0;
      this.maintainPopulation(playerPos);
    }
  }

  /** Animates burst/vortex particles even while world simulation is paused during MutationCutscene. */
  updateParticlesOnly(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      const t = p.age / p.duration;
      if (t >= 1) {
        this.particles.splice(i, 1);
        this.root.remove(p.mesh);
        p.material.dispose();
      } else {
        p.vel.y -= 15.5 * dt;
        p.mesh.position.addScaledVector(p.vel, dt);
        p.mesh.rotation.x += p.spin * dt;
        p.mesh.rotation.y += p.spin * dt;
        p.material.opacity = 1 - t;
        const shrink = Math.max(0.05, 1 - t * 0.75);
        p.mesh.scale.setScalar(shrink);
      }
    }
  }

  dispose(): void {
    for (const a of this.animals) {
      this.root.remove(a.mesh);
      a.dispose();
    }
    this.animals.length = 0;

    for (const o of this.orbs) {
      this.root.remove(o.mesh);
      o.dispose();
    }
    this.orbs.length = 0;

    for (let i = this.telegraphs.length - 1; i >= 0; i--) this.disposeTelegraph(i);
    for (let i = this.puddles.length - 1; i >= 0; i--) this.disposePuddle(i);
    for (let i = this.projectiles.length - 1; i >= 0; i--) this.disposeProjectile(i);
    for (let i = this.enemyProjectiles.length - 1; i >= 0; i--) this.disposeEnemyProjectile(i);
    this.removeRival();

    for (const s of this.slashes) {
      this.root.remove(s.mesh);
      s.material.dispose();
    }
    this.slashes.length = 0;

    for (const p of this.particles) {
      this.root.remove(p.mesh);
      p.material.dispose();
    }
    this.particles.length = 0;
    this.bossRespawnTimers.clear();
  }

  private disposeTelegraph(idx: number): void {
    const fx = this.telegraphs[idx];
    this.telegraphs.splice(idx, 1);
    this.root.remove(fx.group);
    fx.ringGeo.dispose();
    fx.fillGeo.dispose();
    fx.ringMat.dispose();
    fx.fillMat.dispose();
  }

  private disposePuddle(idx: number): void {
    const p = this.puddles[idx];
    this.puddles.splice(idx, 1);
    this.root.remove(p.mesh);
    p.geo.dispose();
    p.mat.dispose();
  }

  private disposeProjectile(idx: number): void {
    const proj = this.projectiles[idx];
    this.projectiles.splice(idx, 1);
    this.root.remove(proj.mesh);
    proj.material.dispose();
  }

  private disposeEnemyProjectile(idx: number): void {
    const ep = this.enemyProjectiles[idx];
    this.enemyProjectiles.splice(idx, 1);
    this.root.remove(ep.mesh);
    ep.material.dispose();
  }

  private maintainPopulation(playerPos: THREE.Vector3): void {
    // Distance-aware recycling: gently despawn at most 1 idle, unprovoked regular animal
    // that wandered very far (> 165u) from the player so active wildlife stays lively nearby
    const maxIdleDistSq = 165 * 165;
    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      if (!a.alive || a.data.isBoss || a.provoked || a.aiState !== 'patrol') continue;
      const dx = a.position.x - playerPos.x;
      const dz = a.position.z - playerPos.z;
      if (dx * dx + dz * dz > maxIdleDistSq) {
        this.removeAnimal(a);
        break;
      }
    }

    const counts = new Map<AnimalId, number>();
    for (const a of this.animals) {
      counts.set(a.data.id, (counts.get(a.data.id) ?? 0) + 1);
    }

    // Prioritize spawning missing species whose biome ring is closest to the player
    const playerR = Math.hypot(playerPos.x, playerPos.z);
    const missing = ANIMALS.filter((s) => (counts.get(s.id) ?? 0) < s.populationTarget).sort(
      (a, b) => {
        const distA =
          playerR < a.spawnMinRadius
            ? a.spawnMinRadius - playerR
            : playerR > a.spawnMaxRadius
              ? playerR - a.spawnMaxRadius
              : 0;
        const distB =
          playerR < b.spawnMinRadius
            ? b.spawnMinRadius - playerR
            : playerR > b.spawnMaxRadius
              ? playerR - b.spawnMaxRadius
              : 0;
        return distA - distB;
      },
    );

    let spawnedThisTick = 0;
    for (const species of missing) {
      if (this.trySpawnSpecies(species, playerPos, 34, true)) {
        spawnedThisTick++;
        if (spawnedThisTick >= 3) break;
      }
    }
  }

  private trySpawnSpecies(
    species: AnimalData,
    playerPos: THREE.Vector3,
    minDistFromPlayer: number,
    preferNearPlayer = false,
  ): boolean {
    const minRSq = species.spawnMinRadius * species.spawnMinRadius;
    const maxRSq = species.spawnMaxRadius * species.spawnMaxRadius;
    const minPlayerSq = minDistFromPlayer * minDistFromPlayer;
    const habitat = species.habitat ?? 'land';
    const riverPts = getRiverPolyline();

    for (let attempt = 0; attempt < 42; attempt++) {
      let x = 0;
      let z = 0;

      if (habitat === 'snow') {
        // Spawn Arctic species & Frost Mammoth strictly inside the Northern Snow & Glacier sector
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.15;
        const r = Math.sqrt(minRSq + Math.random() * (maxRSq - minRSq));
        x = Math.cos(angle) * r;
        z = Math.sin(angle) * r;
        if (!isInSnowBiome(x, z)) continue;
      } else if (habitat === 'water' || habitat === 'shore') {
        // Spawn amphibious species directly in/along the Natural Lake and Winding River / Estuary
        const inLake = Math.random() < 0.45;
        if (inLake) {
          const theta = Math.random() * Math.PI * 2;
          const baseRad = getLakeRadiusAtAngle(theta);
          const rad =
            habitat === 'shore'
              ? baseRad + (Math.random() - 0.35) * 5.2
              : baseRad * (0.25 + Math.random() * 0.78);
          x = LAKE_CENTER_X + Math.cos(theta) * rad;
          z = LAKE_CENTER_Z + Math.sin(theta) * rad;
        } else {
          const maxPtIdx = habitat === 'shore' ? riverPts.length - 6 : riverPts.length - 2;
          const pt = riverPts[Math.floor(Math.random() * Math.max(1, maxPtIdx - 1)) + 1];
          const angle = Math.random() * Math.PI * 2;
          const offset =
            habitat === 'shore'
              ? pt.halfWidth + (Math.random() - 0.35) * 4.5
              : Math.random() * (pt.halfWidth + 1.5);
          x = pt.x + Math.cos(angle) * offset;
          z = pt.z + Math.sin(angle) * offset;
        }
      } else if (habitat === 'ruins' && attempt < 26) {
        // Spawn ruin guardians (owl, gorilla, panther, komodo, lion) near matching-zone ancient ruins
        const matchingRuins = RUIN_CLUSTERS.filter((c) =>
          species.biomeZone === 3 ? c.scorched : !c.scorched,
        );
        const pool = matchingRuins.length > 0 ? matchingRuins : RUIN_CLUSTERS;
        const anchor = pool[Math.floor(Math.random() * pool.length)];
        const a = Math.random() * Math.PI * 2;
        const dist = 10 + Math.random() * 18;
        x = anchor.x + Math.cos(a) * dist;
        z = anchor.z + Math.sin(a) * dist;
      } else if (preferNearPlayer && !species.isBoss && attempt < 14) {
        // Distance-aware bias toward active ring 36..112u around player within species biome
        const localAngle = Math.random() * Math.PI * 2;
        const localDist = minDistFromPlayer + 4 + Math.random() * 72;
        x = playerPos.x + Math.cos(localAngle) * localDist;
        z = playerPos.z + Math.sin(localAngle) * localDist;
        const r = Math.hypot(x, z);
        if (r < species.spawnMinRadius || r > species.spawnMaxRadius) continue;
      } else {
        const angle = Math.random() * Math.PI * 2;
        const r = Math.sqrt(minRSq + Math.random() * (maxRSq - minRSq));
        x = Math.cos(angle) * r;
        z = Math.sin(angle) * r;
      }

      const r = Math.hypot(x, z);
      if (r < SPAWN_CLEAR_RADIUS + 4 || r > PLAYABLE_RADIUS - 5) continue;
      if (habitat !== 'snow' && isInSnowBiome(x, z)) continue;

      const pdx = x - playerPos.x;
      const pdz = z - playerPos.z;
      if (pdx * pdx + pdz * pdz < minPlayerSq) continue;

      const y = getHeight(x, z);
      if (habitat === 'water') {
        if (y < 0.05 || getFreshWaterSignedDistance(x, z) > 3.5) continue;
      } else if (habitat === 'shore') {
        const signed = getFreshWaterSignedDistance(x, z);
        if (y < 0.35 || signed < -2.2 || signed > 5.0) continue;
      } else {
        if (y < 0.75) continue;
        // Avoid spawning non-amphibious terrestrial animals deep inside lake/river
        if (species.hoverHeight === 0 && getWaterDepth(x, z) > 0.16) continue;
      }

      if (species.hoverHeight === 0 && getTerrainSlope(x, z) > 0.38) continue;

      if (this.collisions.hasOverlap(x, z, species.collisionRadius, species.isBoss ? 1.4 : 0.7)) {
        continue;
      }

      let tooClose = false;
      for (let i = 0; i < this.animals.length; i++) {
        const other = this.animals[i];
        const minSep = species.collisionRadius + other.data.collisionRadius + 2.4;
        const dx = x - other.position.x;
        const dz = z - other.position.z;
        if (dx * dx + dz * dz < minSep * minSep) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const animal = new Animal(
        species,
        x,
        z,
        this.assets,
        getWorldTierHpMultiplier(this.worldTier) * this.extraEnemyHpMultiplier,
        getWorldTierAttackMultiplier(this.worldTier),
        getWorldTierSpeedMultiplier(this.worldTier),
      );
      this.animals.push(animal);
      this.root.add(animal.mesh);
      return true;
    }

    return false;
  }
}
