import * as THREE from 'three';
import { TIER_COLORS, type AnimalData } from '../data/animals';
import type { AssetFactory } from '../core/AssetFactory';
import { getHeight } from '../world/TerrainHeight';

export const DNA_ORB_LIFETIME = 45;
export const APEX_ORB_LIFETIME = 75;
export const DNA_ORB_BLINK_THRESHOLD = 5;

let nextOrbUid = 1;

/**
 * Collectible DNA Orb dropped when an animal or Biome Boss is defeated.
 * Regular orbs render a spinning low-poly crystal + halo ring.
 * Apex DNA Orbs (from Bosses) are larger and project a tall vertical beacon beam
 * so they remain unmistakably visible across hills in behind-the-back TPS.
 */
export class DnaOrb {
  readonly uid: number;
  readonly animal: AnimalData;
  readonly isApex: boolean;
  readonly mesh: THREE.Group;
  readonly position = new THREE.Vector3();

  remainingLifetime: number;
  collected = false;

  private readonly crystalMesh: THREE.Mesh;
  private readonly ringMesh: THREE.Mesh;
  private readonly beaconMesh: THREE.Mesh | null = null;
  private readonly crystalMat: THREE.MeshStandardMaterial;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly beaconMat: THREE.MeshBasicMaterial | null = null;
  private readonly baseGroundY: number;
  private elapsed = 0;

  constructor(
    animal: AnimalData,
    x: number,
    z: number,
    assets: AssetFactory,
    isApex = false,
  ) {
    this.uid = nextOrbUid++;
    this.animal = animal;
    this.isApex = isApex;
    this.remainingLifetime = isApex ? APEX_ORB_LIFETIME : DNA_ORB_LIFETIME;
    this.baseGroundY = getHeight(x, z);
    this.position.set(x, this.baseGroundY + (isApex ? 1.25 : 0.95), z);

    const glowColor = isApex ? 0xf59e0b : TIER_COLORS[animal.tier];
    const orbScale = isApex ? 1.55 : 1.0;

    this.mesh = new THREE.Group();
    this.mesh.name = isApex ? `apex_dna_orb_${animal.id}` : `dna_orb_${animal.id}`;
    this.mesh.position.copy(this.position);

    this.crystalMat = new THREE.MeshStandardMaterial({
      color: isApex ? 0xfef08a : animal.accentColor,
      emissive: glowColor,
      emissiveIntensity: isApex ? 1.0 : 0.72,
      flatShading: true,
      roughness: 0.2,
      metalness: 0.25,
    });

    this.crystalMesh = new THREE.Mesh(assets.getOrbCrystalGeometry(), this.crystalMat);
    this.crystalMesh.scale.setScalar(orbScale);
    this.crystalMesh.castShadow = false;
    this.mesh.add(this.crystalMesh);

    this.ringMat = new THREE.MeshBasicMaterial({
      color: isApex ? 0xe879f9 : glowColor,
      transparent: true,
      opacity: isApex ? 0.9 : 0.78,
    });
    this.ringMesh = new THREE.Mesh(assets.getOrbRingGeometry(), this.ringMat);
    this.ringMesh.scale.setScalar(orbScale);
    this.mesh.add(this.ringMesh);

    // Tall vertical light pillar beacon for Boss Apex DNA Orbs
    if (isApex) {
      this.beaconMat = new THREE.MeshBasicMaterial({
        color: animal.id === 'scorpion' ? 0xd946ef : 0xfbbf24,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      this.beaconMesh = new THREE.Mesh(assets.getOrbBeaconGeometry(), this.beaconMat);
      this.beaconMesh.position.y = -1.2;
      this.mesh.add(this.beaconMesh);
    }
  }

  get isExpired(): boolean {
    return this.collected || this.remainingLifetime <= 0;
  }

  update(dt: number): void {
    if (this.collected) return;

    this.elapsed += dt;
    this.remainingLifetime = Math.max(0, this.remainingLifetime - dt);

    const baseLift = this.isApex ? 1.25 : 0.95;
    const hoverY = this.baseGroundY + baseLift + Math.sin(this.elapsed * 3.1) * 0.22;
    this.position.y = hoverY;
    this.mesh.position.y = hoverY;

    this.crystalMesh.rotation.y += dt * (this.isApex ? 2.8 : 2.2);
    this.crystalMesh.rotation.x = Math.sin(this.elapsed * 1.6) * 0.25;
    this.ringMesh.rotation.z += dt * 1.6;
    this.ringMesh.rotation.x = Math.sin(this.elapsed * 2.1) * 0.32;

    if (this.beaconMesh && this.beaconMat) {
      this.beaconMesh.rotation.y += dt * 0.9;
      this.beaconMat.opacity = 0.22 + Math.sin(this.elapsed * 4.2) * 0.08;
    }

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
    this.beaconMat?.dispose();
  }
}
