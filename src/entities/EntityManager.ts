import * as THREE from 'three';
import { ANIMALS, type AnimalData, type AnimalId } from '../data/animals';
import { PLAYABLE_RADIUS, SPAWN_CLEAR_RADIUS } from '../data/biomes';
import type { AssetFactory } from '../core/AssetFactory';
import type { CollisionRegistry } from '../world/CollisionRegistry';
import { getHeight, getTerrainSlope } from '../world/TerrainHeight';
import { Animal } from './Animal';
import { DnaOrb } from './DnaOrb';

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

/**
 * Manages wildlife population (24–30 active creatures across all 3 biomes),
 * collectible DNA Orbs, and lightweight 3D combat/absorption VFX with clean disposal.
 */
export class EntityManager {
  private readonly root = new THREE.Group();
  private readonly animals: Animal[] = [];
  private readonly orbs: DnaOrb[] = [];
  private readonly slashes: SlashEffect[] = [];
  private readonly particles: BurstParticle[] = [];

  private respawnCheckTimer = 0;

  constructor(
    scene: THREE.Scene,
    private readonly assets: AssetFactory,
    private readonly collisions: CollisionRegistry,
  ) {
    this.root.name = 'entities_root';
    scene.add(this.root);
  }

  /** Populates the island initially across all 7 species. */
  populateInitialWildlife(playerPos: THREE.Vector3): void {
    for (const species of ANIMALS) {
      for (let i = 0; i < species.populationTarget; i++) {
        this.trySpawnSpecies(species, playerPos, 16);
      }
    }
  }

  getAnimals(): readonly Animal[] {
    return this.animals;
  }

  getOrbs(): readonly DnaOrb[] {
    return this.orbs;
  }

  removeAnimal(animal: Animal): void {
    const idx = this.animals.indexOf(animal);
    if (idx === -1) return;
    this.animals.splice(idx, 1);
    this.root.remove(animal.mesh);
    animal.dispose();
  }

  spawnDnaOrb(animal: AnimalData, x: number, z: number): DnaOrb {
    const orb = new DnaOrb(animal, x, z, this.assets);
    this.orbs.push(orb);
    this.root.add(orb.mesh);
    return orb;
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

  /** Resets hostility of nearby animals when player respawns at center. */
  calmAllAnimals(): void {
    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      a.provoked = false;
      a.telegraphTimer = 0;
      if (a.aiState !== 'patrol') {
        a.aiState = 'return';
      }
    }
  }

  update(dt: number, playerPos: THREE.Vector3, cameraQuat: THREE.Quaternion): void {
    // Update animal visual poses & HP bars
    for (let i = 0; i < this.animals.length; i++) {
      this.animals[i].updateVisuals(dt, cameraQuat);
    }

    // Update DNA Orbs and prune expired ones
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const orb = this.orbs[i];
      orb.update(dt);
      if (orb.isExpired) {
        this.orbs.splice(i, 1);
        this.root.remove(orb.mesh);
        orb.dispose();
      }
    }

    // Update 3D slash arcs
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

    // Update impact/absorb particles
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

    // Periodic off-screen wildlife population replenishment
    this.respawnCheckTimer += dt;
    if (this.respawnCheckTimer >= 2.2) {
      this.respawnCheckTimer = 0;
      this.maintainPopulation(playerPos);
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
  }

  private maintainPopulation(playerPos: THREE.Vector3): void {
    const counts = new Map<AnimalId, number>();
    for (const a of this.animals) {
      counts.set(a.data.id, (counts.get(a.data.id) ?? 0) + 1);
    }

    // Spawn at most 2 creatures per tick to keep frame times flat
    let spawnedThisTick = 0;
    for (const species of ANIMALS) {
      const current = counts.get(species.id) ?? 0;
      if (current < species.populationTarget) {
        if (this.trySpawnSpecies(species, playerPos, 34)) {
          spawnedThisTick++;
          if (spawnedThisTick >= 2) break;
        }
      }
    }
  }

  private trySpawnSpecies(
    species: AnimalData,
    playerPos: THREE.Vector3,
    minDistFromPlayer: number,
  ): boolean {
    const minRSq = species.spawnMinRadius * species.spawnMinRadius;
    const maxRSq = species.spawnMaxRadius * species.spawnMaxRadius;
    const minPlayerSq = minDistFromPlayer * minDistFromPlayer;

    for (let attempt = 0; attempt < 24; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const r = Math.sqrt(minRSq + Math.random() * (maxRSq - minRSq));
      if (r < SPAWN_CLEAR_RADIUS + 3 || r > PLAYABLE_RADIUS - 3) continue;

      const x = Math.cos(angle) * r;
      const z = Math.sin(angle) * r;

      // Stay outside player's immediate field of view when respawning
      const pdx = x - playerPos.x;
      const pdz = z - playerPos.z;
      if (pdx * pdx + pdz * pdz < minPlayerSq) continue;

      const y = getHeight(x, z);
      if (y < 0.7) continue;

      if (species.hoverHeight === 0 && getTerrainSlope(x, z) > 0.36) continue;

      // Avoid spawning inside solid props
      if (this.collisions.hasOverlap(x, z, species.collisionRadius, 0.7)) continue;

      // Avoid stacking right on top of another animal
      let tooClose = false;
      for (let i = 0; i < this.animals.length; i++) {
        const other = this.animals[i];
        const minSep = species.collisionRadius + other.data.collisionRadius + 2.5;
        const dx = x - other.position.x;
        const dz = z - other.position.z;
        if (dx * dx + dz * dz < minSep * minSep) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const animal = new Animal(species, x, z, this.assets);
      this.animals.push(animal);
      this.root.add(animal.mesh);
      return true;
    }

    return false;
  }
}
