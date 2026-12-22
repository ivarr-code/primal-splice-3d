import * as THREE from 'three';
import { TIER_COLORS, type AnimalData } from '../data/animals';
import type { AssetFactory } from '../core/AssetFactory';
import { getHeight } from '../world/TerrainHeight';

export const DNA_ORB_LIFETIME = 45;
export const DNA_ORB_BLINK_THRESHOLD = 5;

let nextOrbUid = 1;

/**
 * Collectible DNA Orb dropped when an animal is defeated.
 * Renders a spinning low-poly crystal + luminous halo ring hovering above terrain,
 * blinks during its final 5 seconds, and auto-expires after 45 seconds.
 */
export class DnaOrb {
  readonly uid: number;
  readonly animal: AnimalData;
  readonly mesh: THREE.Group;
  readonly position = new THREE.Vector3();

  remainingLifetime = DNA_ORB_LIFETIME;
  collected = false;

  private readonly crystalMesh: THREE.Mesh;
  private readonly ringMesh: THREE.Mesh;
  private readonly crystalMat: THREE.MeshStandardMaterial;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly baseGroundY: number;
  private elapsed = 0;

  constructor(animal: AnimalData, x: number, z: number, assets: AssetFactory) {
    this.uid = nextOrbUid++;
    this.animal = animal;
    this.baseGroundY = getHeight(x, z);
    this.position.set(x, this.baseGroundY + 0.95, z);

    const tierColor = TIER_COLORS[animal.tier];

    this.mesh = new THREE.Group();
    this.mesh.name = `dna_orb_${animal.id}`;
    this.mesh.position.copy(this.position);

    this.crystalMat = new THREE.MeshStandardMaterial({
      color: animal.accentColor,
      emissive: tierColor,
      emissiveIntensity: 0.72,
      flatShading: true,
      roughness: 0.25,
      metalness: 0.2,
    });

    this.crystalMesh = new THREE.Mesh(assets.getOrbCrystalGeometry(), this.crystalMat);
    this.crystalMesh.castShadow = false;
    this.mesh.add(this.crystalMesh);

    this.ringMat = new THREE.MeshBasicMaterial({
      color: tierColor,
      transparent: true,
      opacity: 0.78,
    });
    this.ringMesh = new THREE.Mesh(assets.getOrbRingGeometry(), this.ringMat);
    this.mesh.add(this.ringMesh);
  }

  get isExpired(): boolean {
    return this.collected || this.remainingLifetime <= 0;
  }

  update(dt: number): void {
    if (this.collected) return;

    this.elapsed += dt;
    this.remainingLifetime = Math.max(0, this.remainingLifetime - dt);

    // Smooth vertical hover & spin
    const hoverY = this.baseGroundY + 0.95 + Math.sin(this.elapsed * 3.1) * 0.2;
    this.position.y = hoverY;
    this.mesh.position.y = hoverY;

    this.crystalMesh.rotation.y += dt * 2.2;
    this.crystalMesh.rotation.x = Math.sin(this.elapsed * 1.6) * 0.25;
    this.ringMesh.rotation.z += dt * 1.4;
    this.ringMesh.rotation.x = Math.sin(this.elapsed * 2.1) * 0.3;

    // Blink rapidly during the final 5 seconds before despawning
    if (this.remainingLifetime <= DNA_ORB_BLINK_THRESHOLD) {
      const blink = Math.sin(this.elapsed * 22) > -0.15;
      this.mesh.visible = blink;
    } else {
      this.mesh.visible = true;
    }
  }

  dispose(): void {
    this.crystalMat.dispose();
    this.ringMat.dispose();
  }
}
