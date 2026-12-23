import * as THREE from 'three';
import type { BiomeId } from '../data/biomes';
import { getFreshWaterSurfaceY, getHeight, getWaterDepth } from '../world/TerrainHeight';

export type MutationAttackStyle = 'human' | 'bear' | 'venom' | 'feral';

interface DustParticleSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  duration: number;
  baseScale: number;
  color: THREE.Color;
}

interface WaterRippleSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  duration: number;
  maxScale: number;
}

interface FireflySlot {
  angle: number;
  radius: number;
  heightOffset: number;
  phase: number;
  speed: number;
}

interface SlashVfx {
  group: THREE.Group;
  materials: THREE.MeshBasicMaterial[];
  age: number;
  duration: number;
  spinSpeed: number;
  baseScale: number;
}

const DUST_POOL_SIZE = 112;
const RIPPLE_POOL_SIZE = 28;
const FIREFLY_POOL_SIZE = 44;

const BIOME_DUST_COLORS: Readonly<Record<BiomeId, number>> = {
  meadow: 0x9fc470,
  pine_forest: 0x7a654f,
  crater_desert: 0xc97b4b,
  snow: 0xdbeafe,
};

function buildCrescentGeometry(innerR: number, outerR: number, arcDeg: number): THREE.BufferGeometry {
  const segments = 12;
  const halfArc = (arcDeg * Math.PI) / 360;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const angle = -halfArc + t * halfArc * 2;
    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);
    const taper = Math.sin(t * Math.PI);
    const rIn = innerR + (1 - taper) * 0.45;
    const rOut = innerR + (outerR - innerR) * (0.35 + taper * 0.65);

    positions.push(sinA * rIn, 0, cosA * rIn);
    positions.push(sinA * rOut, 0.06 * taper, cosA * rOut);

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
 * Pooled InstancedMesh VFX system for steady 60 FPS on desktop & mobile:
 * - Biome-colored low-poly running dust trails & skill landing dust rings (zero per-puff allocations)
 * - Nighttime drifting fireflies around the player (auto-disabled during day or low-graphics mode)
 * - Mutation-specific melee slash visuals (Bear triple claw, Venom tail whip, Feral lunge, Human arc)
 */
export class VfxSystem {
  private readonly root = new THREE.Group();
  private readonly dustGeo: THREE.OctahedronGeometry;
  private readonly dustMat: THREE.MeshLambertMaterial;
  private readonly dustMesh: THREE.InstancedMesh;
  private readonly dustPool: DustParticleSlot[] = [];
  private dustCursor = 0;

  private readonly rippleGeo: THREE.RingGeometry;
  private readonly rippleMat: THREE.MeshBasicMaterial;
  private readonly rippleMesh: THREE.InstancedMesh;
  private readonly ripplePool: WaterRippleSlot[] = [];
  private rippleCursor = 0;

  private readonly fireflyGeo: THREE.IcosahedronGeometry;
  private readonly fireflyMat: THREE.MeshBasicMaterial;
  private readonly fireflyMesh: THREE.InstancedMesh;
  private readonly fireflies: FireflySlot[] = [];

  private readonly arcNormalGeo: THREE.BufferGeometry;
  private readonly arcClawGeo: THREE.BufferGeometry;
  private readonly arcWhipGeo: THREE.BufferGeometry;
  private readonly chargeRingGeo: THREE.RingGeometry;
  private readonly chargeRingMat: THREE.MeshBasicMaterial;
  private readonly chargeRingMesh: THREE.Mesh;
  private readonly afterimageGeo: THREE.CapsuleGeometry;
  private readonly activeAfterimages: Array<{
    mesh: THREE.Mesh;
    mat: THREE.MeshBasicMaterial;
    age: number;
    duration: number;
  }> = [];
  private readonly activeSlashes: SlashVfx[] = [];

  private readonly dummy = new THREE.Object3D();
  private footstepAccum = 0;
  private lowGraphics = false;
  private elapsed = 0;

  constructor(scene: THREE.Scene) {
    this.root.name = 'vfx_root';

    // 1. Pooled InstancedMesh for running dust puffs & landing dust rings
    this.dustGeo = new THREE.OctahedronGeometry(0.18, 0);
    this.dustMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      flatShading: true,
    });
    this.dustMesh = new THREE.InstancedMesh(this.dustGeo, this.dustMat, DUST_POOL_SIZE);
    this.dustMesh.frustumCulled = false;
    this.dustMesh.castShadow = false;
    this.dustMesh.receiveShadow = false;

    const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
    const defaultCol = new THREE.Color(0xffffff);
    for (let i = 0; i < DUST_POOL_SIZE; i++) {
      this.dustPool.push({
        active: false,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        duration: 0.4,
        baseScale: 1,
        color: new THREE.Color(0xffffff),
      });
      this.dustMesh.setMatrixAt(i, zeroMatrix);
      this.dustMesh.setColorAt(i, defaultCol);
    }
    this.dustMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.dustMesh);

    // 1b. Pooled InstancedMesh for expanding water wading ripple rings
    this.rippleGeo = new THREE.RingGeometry(0.32, 0.44, 18);
    this.rippleGeo.rotateX(-Math.PI / 2);
    this.rippleMat = new THREE.MeshBasicMaterial({
      color: 0xe6f9ff,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.rippleMesh = new THREE.InstancedMesh(this.rippleGeo, this.rippleMat, RIPPLE_POOL_SIZE);
    this.rippleMesh.frustumCulled = false;
    this.rippleMesh.castShadow = false;
    this.rippleMesh.receiveShadow = false;
    this.rippleMesh.renderOrder = 3;

    for (let i = 0; i < RIPPLE_POOL_SIZE; i++) {
      this.ripplePool.push({
        active: false,
        x: 0,
        y: -100,
        z: 0,
        age: 0,
        duration: 0.6,
        maxScale: 2.2,
      });
      this.rippleMesh.setMatrixAt(i, zeroMatrix);
    }
    this.rippleMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.rippleMesh);

    // 2. Pooled InstancedMesh for atmospheric night fireflies
    this.fireflyGeo = new THREE.IcosahedronGeometry(0.085, 0);
    this.fireflyMat = new THREE.MeshBasicMaterial({
      color: 0xd9ff66,
      transparent: true,
      opacity: 0.9,
      fog: false,
    });
    this.fireflyMesh = new THREE.InstancedMesh(this.fireflyGeo, this.fireflyMat, FIREFLY_POOL_SIZE);
    this.fireflyMesh.frustumCulled = false;
    this.fireflyMesh.visible = false;

    for (let i = 0; i < FIREFLY_POOL_SIZE; i++) {
      this.fireflies.push({
        angle: Math.random() * Math.PI * 2,
        radius: 3.5 + Math.random() * 19,
        heightOffset: 0.75 + Math.random() * 2.8,
        phase: Math.random() * Math.PI * 2,
        speed: 0.16 + Math.random() * 0.25,
      });
      this.fireflyMesh.setMatrixAt(i, zeroMatrix);
    }
    this.fireflyMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.fireflyMesh);

    // 3. Shared slash arc geometries per mutation archetype + Heavy Charge Ring + Afterimage silhouette
    this.arcNormalGeo = buildCrescentGeometry(1.15, 2.85, 128);
    this.arcClawGeo = buildCrescentGeometry(1.25, 3.25, 165);
    this.arcWhipGeo = buildCrescentGeometry(0.95, 3.55, 92);

    this.chargeRingGeo = new THREE.RingGeometry(0.78, 1.04, 24);
    this.chargeRingGeo.rotateX(-Math.PI / 2);
    this.chargeRingMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    this.chargeRingMesh = new THREE.Mesh(this.chargeRingGeo, this.chargeRingMat);
    this.chargeRingMesh.visible = false;
    this.chargeRingMesh.renderOrder = 4;
    this.root.add(this.chargeRingMesh);

    this.afterimageGeo = new THREE.CapsuleGeometry(0.38, 0.95, 4, 8);

    scene.add(this.root);
  }

  setLowGraphics(enabled: boolean): void {
    this.lowGraphics = enabled;
    if (enabled) {
      this.fireflyMesh.visible = false;
    }
  }

  /** Spawns a pooled biome-colored footstep dust puff behind the player. */
  emitFootstepDust(x: number, y: number, z: number, biomeId: BiomeId): void {
    const colorHex = BIOME_DUST_COLORS[biomeId] ?? 0x9fc470;
    const idx = this.dustCursor;
    const slot = this.dustPool[idx];
    this.dustCursor = (this.dustCursor + 1) % DUST_POOL_SIZE;

    slot.active = true;
    slot.x = x + (Math.random() - 0.5) * 0.4;
    slot.y = y + 0.14;
    slot.z = z + (Math.random() - 0.5) * 0.4;
    slot.vx = (Math.random() - 0.5) * 1.4;
    slot.vy = 0.8 + Math.random() * 1.1;
    slot.vz = (Math.random() - 0.5) * 1.4;
    slot.age = 0;
    slot.duration = 0.36 + Math.random() * 0.16;
    slot.baseScale = 0.65 + Math.random() * 0.55;
    slot.color.setHex(colorHex);
    this.dustMesh.setColorAt(idx, slot.color);
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
  }

  /** Spawns an expanding water ripple ring and crisp white-blue splash droplets when wading. */
  emitWaterStep(x: number, z: number, bigSplash = false): void {
    const waterY = getFreshWaterSurfaceY(x, z) + 0.04;

    // 1. Expanding water ripple ring
    const rIdx = this.rippleCursor;
    this.rippleCursor = (this.rippleCursor + 1) % RIPPLE_POOL_SIZE;
    const ring = this.ripplePool[rIdx];
    ring.active = true;
    ring.x = x + (Math.random() - 0.5) * 0.25;
    ring.y = waterY;
    ring.z = z + (Math.random() - 0.5) * 0.25;
    ring.age = 0;
    ring.duration = bigSplash ? 0.72 : 0.56;
    ring.maxScale = bigSplash ? 4.4 : 2.35;

    // 2. Crisp white-cyan water splash droplets
    const dropletCount = bigSplash ? (this.lowGraphics ? 5 : 10) : this.lowGraphics ? 2 : 3;
    for (let i = 0; i < dropletCount; i++) {
      const idx = this.dustCursor;
      this.dustCursor = (this.dustCursor + 1) % DUST_POOL_SIZE;
      const slot = this.dustPool[idx];

      const angle = Math.random() * Math.PI * 2;
      const horiz = (bigSplash ? 2.4 : 1.1) + Math.random() * (bigSplash ? 2.2 : 1.3);
      slot.active = true;
      slot.x = x + (Math.random() - 0.5) * 0.45;
      slot.y = waterY + 0.08;
      slot.z = z + (Math.random() - 0.5) * 0.45;
      slot.vx = Math.cos(angle) * horiz;
      slot.vy = (bigSplash ? 2.8 : 1.9) + Math.random() * 1.4;
      slot.vz = Math.sin(angle) * horiz;
      slot.age = 0;
      slot.duration = 0.34 + Math.random() * 0.16;
      slot.baseScale = 0.52 + Math.random() * 0.45;
      slot.color.setHex(i % 2 === 0 ? 0xe0f7ff : 0x7dd3fc);
      this.dustMesh.setColorAt(idx, slot.color);
    }
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
  }

  /** Spawns a circular pooled dust wave ring (auto-switches to water splash ring when in river/lake). */
  spawnDustRing(x: number, y: number, z: number, radius: number, colorHex: number, count = 16): void {
    const inWater = getWaterDepth(x, z) > 0.15;
    if (inWater) {
      this.emitWaterStep(x, z, true);
    }
    const effectiveColor = inWater ? 0xbef2ff : colorHex;
    const effectiveCount = this.lowGraphics ? Math.max(6, Math.floor(count * 0.5)) : count;
    for (let i = 0; i < effectiveCount; i++) {
      const idx = this.dustCursor;
      this.dustCursor = (this.dustCursor + 1) % DUST_POOL_SIZE;
      const slot = this.dustPool[idx];

      const angle = (i / effectiveCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.2;
      const speed = 2.6 + radius * 1.15 + Math.random() * 1.4;

      slot.active = true;
      slot.x = x + Math.cos(angle) * 0.5;
      slot.y = (inWater ? getFreshWaterSurfaceY(x, z) : y) + 0.18;
      slot.z = z + Math.sin(angle) * 0.5;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = 1.4 + Math.random() * 1.6;
      slot.vz = Math.sin(angle) * speed;
      slot.age = 0;
      slot.duration = 0.45 + Math.random() * 0.2;
      slot.baseScale = 0.9 + Math.random() * 0.65;
      slot.color.setHex(effectiveColor);
      this.dustMesh.setColorAt(idx, slot.color);
    }
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
  }

  /**
   * Spawns pooled visceral deep crimson blood droplets (#8f0a0a–#c81414) + optional bio-genetic steam
   * directly at an erupting body part during the painful transformation cutscene (ZERO new draw calls!).
   */
  spawnVisceralBloodBurst(
    x: number,
    y: number,
    z: number,
    count = 14,
    bioAccentHex = 0x5eead4,
  ): void {
    const bloodPalette = [0x8f0a0a, 0xa81010, 0xc81414, 0x6f0808];
    const effectiveCount = this.lowGraphics ? Math.max(6, Math.floor(count * 0.55)) : count;
    for (let i = 0; i < effectiveCount; i++) {
      const idx = this.dustCursor;
      this.dustCursor = (this.dustCursor + 1) % DUST_POOL_SIZE;
      const slot = this.dustPool[idx];

      const isSteam = i >= effectiveCount - 3;
      const angle = Math.random() * Math.PI * 2;
      const horiz = (isSteam ? 0.6 : 1.4) + Math.random() * (isSteam ? 0.9 : 2.6);

      slot.active = true;
      slot.x = x + (Math.random() - 0.5) * 0.24;
      slot.y = y + (Math.random() - 0.5) * 0.22;
      slot.z = z + (Math.random() - 0.5) * 0.24;
      slot.vx = Math.cos(angle) * horiz;
      slot.vy = isSteam ? 1.8 + Math.random() * 1.4 : 1.6 + Math.random() * 2.8;
      slot.vz = Math.sin(angle) * horiz;
      slot.age = 0;
      slot.duration = isSteam ? 0.52 + Math.random() * 0.22 : 0.38 + Math.random() * 0.2;
      slot.baseScale = isSteam ? 0.72 + Math.random() * 0.45 : 0.42 + Math.random() * 0.44;
      slot.color.setHex(
        isSteam ? bioAccentHex : bloodPalette[i % bloodPalette.length],
      );
      this.dustMesh.setColorAt(idx, slot.color);
    }
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
  }

  /** Updates only pooled particle bursts & ripple animations (used while world is frozen during cutscene). */
  updateParticlesOnly(dt: number): void {
    let dustDirty = false;
    for (let i = 0; i < DUST_POOL_SIZE; i++) {
      const p = this.dustPool[i];
      if (!p.active) continue;

      dustDirty = true;
      p.age += dt;
      const t = p.age / p.duration;
      if (t >= 1) {
        p.active = false;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0);
        this.dummy.updateMatrix();
        this.dustMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      p.vy -= 7.4 * dt;
      p.vx *= Math.exp(-2.8 * dt);
      p.vz *= Math.exp(-2.8 * dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const s = p.baseScale * (t < 0.16 ? 0.55 + (t / 0.16) * 0.65 : (1 - t) * 1.3);
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.age * 4, p.age * 5, 0);
      this.dummy.scale.setScalar(Math.max(0.01, s));
      this.dummy.updateMatrix();
      this.dustMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (dustDirty) {
      this.dustMesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Shows & scales the Charged Heavy ring smoothly beneath the player (zero per-frame allocations). */
  setChargeRing(playerPos: THREE.Vector3, progress: number): void {
    if (progress <= 0.02) {
      this.chargeRingMesh.visible = false;
      return;
    }
    this.chargeRingMesh.visible = true;
    this.chargeRingMesh.position.set(playerPos.x, playerPos.y + 0.14, playerPos.z);
    const s = 0.65 + progress * 1.15;
    this.chargeRingMesh.scale.set(s, 1, s);
    this.chargeRingMesh.rotation.y += 0.09;
    this.chargeRingMat.color.setHex(progress > 0.8 ? 0xfff08a : 0xf59e0b);
    this.chargeRingMat.opacity = 0.35 + progress * 0.55;
  }

  /** Spawns a brief cyan-gold afterimage ghost silhouette + shimmer burst at the Perfect Dodge origin! */
  spawnPerfectDodgeAfterimage(origin: THREE.Vector3, yaw: number): void {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(this.afterimageGeo, mat);
    mesh.position.set(origin.x, origin.y + 0.95, origin.z);
    mesh.rotation.y = yaw;
    this.root.add(mesh);
    this.activeAfterimages.push({ mesh, mat, age: 0, duration: 0.42 });

    this.spawnDustRing(origin.x, origin.y, origin.z, 2.2, 0x38e8ff, 14);
  }

  /** Spawns a mutation-themed melee slash arc matching the chimera's dominant offensive DNA. */
  spawnMutationSlash(
    origin: THREE.Vector3,
    yaw: number,
    style: MutationAttackStyle,
    scale = 1.0,
    customColor?: number,
  ): void {
    const group = new THREE.Group();
    group.position.set(origin.x, origin.y + 1.05, origin.z);
    group.rotation.y = yaw;
    group.scale.setScalar(scale);

    const materials: THREE.MeshBasicMaterial[] = [];

    if (style === 'bear') {
      // Triple glowing orange-red grizzly claw streaks stacked vertically
      const clawColors = [0xff6b2b, 0xfb923c, 0xef4444];
      const yOffsets = [-0.22, 0, 0.22];
      for (let i = 0; i < 3; i++) {
        const mat = new THREE.MeshBasicMaterial({
          color: customColor ?? clawColors[i],
          transparent: true,
          opacity: 0.88,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(this.arcClawGeo, mat);
        mesh.position.y = yOffsets[i];
        mesh.rotation.z = (i - 1) * 0.14;
        group.add(mesh);
        materials.push(mat);
      }
    } else if (style === 'venom') {
      // Neon purple/green whip lash double trail
      const mat1 = new THREE.MeshBasicMaterial({
        color: customColor ?? 0xc026d3,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mat2 = new THREE.MeshBasicMaterial({
        color: 0x84ff3d,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const m1 = new THREE.Mesh(this.arcWhipGeo, mat1);
      const m2 = new THREE.Mesh(this.arcWhipGeo, mat2);
      m2.position.y = 0.14;
      m2.scale.setScalar(0.88);
      group.add(m1, m2);
      materials.push(mat1, mat2);
    } else if (style === 'feral') {
      // Fierce crimson-amber lunge slash
      const mat = new THREE.MeshBasicMaterial({
        color: customColor ?? 0xf97316,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.arcNormalGeo, mat);
      mesh.rotation.z = 0.18;
      group.add(mesh);
      materials.push(mat);
    } else {
      // Clean crisp white-cyan human melee arc
      const mat = new THREE.MeshBasicMaterial({
        color: customColor ?? 0xcffafe,
        transparent: true,
        opacity: 0.84,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.arcNormalGeo, mat);
      group.add(mesh);
      materials.push(mat);
    }

    this.root.add(group);
    this.activeSlashes.push({
      group,
      materials,
      age: 0,
      duration: style === 'bear' ? 0.21 : 0.17,
      spinSpeed: style === 'venom' ? 5.2 : 3.8,
      baseScale: scale,
    });
  }

  update(
    dt: number,
    playerPos: THREE.Vector3,
    isMovingOnGround: boolean,
    biomeId: BiomeId,
    nightIntensity: number,
    waterDepth = 0,
  ): void {
    this.elapsed += dt;

    // 1. Emit footstep dust puffs on land OR water ripple + splashes when wading in river/lake
    if (isMovingOnGround) {
      this.footstepAccum += dt;
      const inWater = waterDepth > 0.15;
      const interval = inWater
        ? this.lowGraphics
          ? 0.22
          : 0.13
        : this.lowGraphics
          ? 0.16
          : 0.085;
      if (this.footstepAccum >= interval) {
        this.footstepAccum = 0;
        if (inWater) {
          this.emitWaterStep(playerPos.x, playerPos.z, false);
        } else {
          this.emitFootstepDust(playerPos.x, playerPos.y, playerPos.z, biomeId);
        }
      }
    } else {
      this.footstepAccum = 0.05;
    }

    // 2. Update pooled dust / splash droplet InstancedMesh
    let dustDirty = false;
    for (let i = 0; i < DUST_POOL_SIZE; i++) {
      const p = this.dustPool[i];
      if (!p.active) continue;

      dustDirty = true;
      p.age += dt;
      const t = p.age / p.duration;
      if (t >= 1) {
        p.active = false;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0);
        this.dummy.updateMatrix();
        this.dustMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      p.vy -= 5.2 * dt;
      p.vx *= Math.exp(-3.5 * dt);
      p.vz *= Math.exp(-3.5 * dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const s = p.baseScale * (t < 0.2 ? 0.5 + (t / 0.2) * 0.7 : (1 - t) * 1.45);
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.age * 3, p.age * 4, 0);
      this.dummy.scale.setScalar(Math.max(0.01, s));
      this.dummy.updateMatrix();
      this.dustMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (dustDirty) {
      this.dustMesh.instanceMatrix.needsUpdate = true;
    }

    // 2b. Update pooled water ripple rings
    let rippleDirty = false;
    for (let i = 0; i < RIPPLE_POOL_SIZE; i++) {
      const r = this.ripplePool[i];
      if (!r.active) continue;

      rippleDirty = true;
      r.age += dt;
      const t = r.age / r.duration;
      if (t >= 1) {
        r.active = false;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.setScalar(0);
        this.dummy.updateMatrix();
        this.rippleMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      const spread = 0.45 + Math.pow(t, 0.72) * r.maxScale;
      const thickness = Math.max(0.02, 1 - t);
      this.dummy.position.set(r.x, r.y, r.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(spread, thickness, spread);
      this.dummy.updateMatrix();
      this.rippleMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (rippleDirty) {
      this.rippleMesh.instanceMatrix.needsUpdate = true;
    }

    // 3. Update nighttime fireflies around player (auto-off in daylight or low graphics)
    const showFireflies = !this.lowGraphics && nightIntensity > 0.15;
    this.fireflyMesh.visible = showFireflies;
    if (showFireflies) {
      const intensityScale = Math.min(1, (nightIntensity - 0.15) / 0.65);
      for (let i = 0; i < FIREFLY_POOL_SIZE; i++) {
        const f = this.fireflies[i];
        f.angle += dt * f.speed;
        const fx = playerPos.x + Math.cos(f.angle) * f.radius;
        const fz = playerPos.z + Math.sin(f.angle) * f.radius;
        const fy =
          getHeight(fx, fz) +
          f.heightOffset +
          Math.sin(this.elapsed * 2.1 + f.phase) * 0.45;
        const pulse = (0.35 + 0.65 * Math.max(0, Math.sin(this.elapsed * 3.4 + f.phase * 1.7))) * intensityScale;

        this.dummy.position.set(fx, fy, fz);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.setScalar(pulse);
        this.dummy.updateMatrix();
        this.fireflyMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.fireflyMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Update active mutation slash arcs & Perfect Dodge afterimages
    for (let i = this.activeAfterimages.length - 1; i >= 0; i--) {
      const a = this.activeAfterimages[i];
      a.age += dt;
      const t = a.age / a.duration;
      if (t >= 1) {
        this.activeAfterimages.splice(i, 1);
        this.root.remove(a.mesh);
        a.mat.dispose();
      } else {
        a.mat.opacity = (1 - t) * 0.72;
        a.mesh.scale.setScalar(1 + t * 0.22);
      }
    }

    for (let i = this.activeSlashes.length - 1; i >= 0; i--) {
      const s = this.activeSlashes[i];
      s.age += dt;
      const t = s.age / s.duration;
      if (t >= 1) {
        this.activeSlashes.splice(i, 1);
        this.root.remove(s.group);
        for (const m of s.materials) m.dispose();
      } else {
        s.group.rotation.y += dt * s.spinSpeed;
        s.group.scale.setScalar(s.baseScale * (1 + t * 0.25));
        const op = (1 - t) * 0.88;
        for (const m of s.materials) m.opacity = op;
      }
    }
  }

  dispose(): void {
    this.root.remove(this.dustMesh, this.rippleMesh, this.fireflyMesh, this.chargeRingMesh);
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.rippleGeo.dispose();
    this.rippleMat.dispose();
    this.fireflyGeo.dispose();
    this.fireflyMat.dispose();
    this.chargeRingGeo.dispose();
    this.chargeRingMat.dispose();
    this.afterimageGeo.dispose();
    this.arcNormalGeo.dispose();
    this.arcClawGeo.dispose();
    this.arcWhipGeo.dispose();
    for (const a of this.activeAfterimages) {
      this.root.remove(a.mesh);
      a.mat.dispose();
    }
    this.activeAfterimages.length = 0;
    for (const s of this.activeSlashes) {
      this.root.remove(s.group);
      for (const m of s.materials) m.dispose();
    }
    this.activeSlashes.length = 0;
  }
}
