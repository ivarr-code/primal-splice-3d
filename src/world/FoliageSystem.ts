import * as THREE from 'three';
import { getBiomeAt, PLAYABLE_RADIUS } from '../data/biomes';
import type { GraphicsMode } from '../core/EventBus';
import {
  getHeight,
  getTerrainSlope,
  getWaterDepth,
  isOnFrozenIce,
} from './TerrainHeight';

const MAX_TUFTS_HIGH = 1800;
const MAX_TUFTS_NORMAL = 650;

/** Deterministic integer hash in [0..1) for world-locked grass placement (zero swimming!). */
function cellHash(ix: number, iz: number, salt: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(salt, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Builds a natural 5-blade slender curved grass tuft (base at y = 0, tips at y = 0.38..0.62, 15 tris). */
function createGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  const blades = [
    { angle: 0.1, ox: -0.14, oz: 0.04, h: 0.56, leanX: -0.14, leanZ: 0.05 },
    { angle: 1.35, ox: 0.12, oz: -0.08, h: 0.62, leanX: 0.13, leanZ: -0.11 },
    { angle: 2.55, ox: -0.06, oz: -0.13, h: 0.48, leanX: -0.09, leanZ: -0.14 },
    { angle: 3.85, ox: 0.15, oz: 0.11, h: 0.52, leanX: 0.15, leanZ: 0.1 },
    { angle: 5.1, ox: 0.0, oz: 0.02, h: 0.44, leanX: 0.04, leanZ: 0.12 },
  ];

  const halfW = 0.062;
  const midW = 0.036;

  let vBase = 0;
  for (let b = 0; b < blades.length; b++) {
    const bl = blades[b];
    const c = Math.cos(bl.angle);
    const s = Math.sin(bl.angle);
    const hMid = bl.h * 0.52;

    positions.push(
      bl.ox - halfW * c, 0, bl.oz - halfW * s,
      bl.ox + halfW * c, 0, bl.oz + halfW * s,
      bl.ox - midW * c + bl.leanX * 0.35, hMid, bl.oz - midW * s + bl.leanZ * 0.35,
      bl.ox + midW * c + bl.leanX * 0.35, hMid, bl.oz + midW * s + bl.leanZ * 0.35,
      bl.ox + bl.leanX, bl.h, bl.oz + bl.leanZ,
    );

    // Straight-up normals ensure seamless natural terrain lighting from all angles
    for (let k = 0; k < 5; k++) {
      normals.push(0, 1, 0);
    }

    indices.push(
      vBase + 0, vBase + 1, vBase + 2,
      vBase + 1, vBase + 3, vBase + 2,
      vBase + 2, vBase + 3, vBase + 4,
    );
    vBase += 5;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * GPU Wind-Animated Instanced Grass & Wild Foliage System:
 * - Single InstancedMesh draw call with vertex-shader wind sway (0 CPU animation cost)
 * - Grid-snapped sliding active ring around player (re-tiles only on > 3.2u movement, 0 GC allocations)
 * - Strictly honors 3 graphics presets: High (1800 / 42u), Normal Mobile (650 / 24u), Low (off / 0 calls)
 */
export class FoliageSystem {
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshLambertMaterial;
  private readonly mesh: THREE.InstancedMesh;

  private readonly uTime = { value: 0 };
  private readonly uWindStrength = { value: 0.2 };

  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  private graphicsMode: GraphicsMode = 'normal';
  private maxTufts = MAX_TUFTS_NORMAL;
  private activeRadius = 24;
  private cellSize = 1.65;

  private lastTileX = 999999;
  private lastTileZ = 999999;
  private forceRetile = true;

  constructor(private readonly scene: THREE.Scene) {
    this.geometry = createGrassTuftGeometry();
    this.material = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });

    const timeUniform = this.uTime;
    const windUniform = this.uWindStrength;
    this.material.customProgramCacheKey = () => 'primal_wind_foliage_v2';
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = timeUniform;
      shader.uniforms.uWindStrength = windUniform;
      shader.vertexShader =
        'uniform float uTime;\nuniform float uWindStrength;\nvarying float vBladeHeight;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vBladeHeight = clamp(transformed.y / 0.72, 0.0, 1.0);
          float swayMask = transformed.y * transformed.y;
          #ifdef USE_INSTANCING
            float windPhase = instanceMatrix[3].x * 0.24 + instanceMatrix[3].z * 0.19;
          #else
            float windPhase = 0.0;
          #endif
          float gust = sin(uTime * 2.35 + windPhase) * 0.72 + cos(uTime * 3.9 + windPhase * 1.6) * 0.28;
          transformed.x += gust * swayMask * uWindStrength;
          transformed.z += gust * swayMask * uWindStrength * 0.55;`,
        );
      // Prevent DoubleSide from flipping upward (0,1,0) grass normals downward (-1) into pitch-black!
      shader.fragmentShader =
        'varying float vBladeHeight;\n' +
        shader.fragmentShader
          .replace(
            '#include <normal_fragment_begin>',
            `#include <normal_fragment_begin>
            normal = normalize(vNormal);`,
          )
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
            diffuseColor.rgb *= mix(0.68, 1.16, vBladeHeight);`,
          );
    };

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_TUFTS_HIGH);
    this.mesh.name = 'gpu_wind_foliage';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;

    // Initialize instanceColor buffer once up front
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_TUFTS_HIGH; i++) {
      this.mesh.setColorAt(i, white);
    }
    this.scene.add(this.mesh);
  }

  setGraphicsMode(mode: GraphicsMode, isAndroid = false, forceDisable = false): void {
    this.graphicsMode = mode;
    if (forceDisable || mode === 'low' || (isAndroid && mode !== 'high')) {
      this.mesh.visible = false;
      this.mesh.count = 0;
      return;
    }
    this.mesh.visible = true;
    if (isAndroid) {
      // Android High (manual opt-in): strictly capped <= 180 tufts to protect Adreno/Mali fill-rate
      this.maxTufts = 180;
      this.activeRadius = 16;
      this.cellSize = 1.9;
    } else if (mode === 'high') {
      this.maxTufts = MAX_TUFTS_HIGH;
      this.activeRadius = 42;
      this.cellSize = 1.72;
    } else {
      // Desktop / iOS Normal: lush around player while staying ~650 tufts
      this.maxTufts = MAX_TUFTS_NORMAL;
      this.activeRadius = 24;
      this.cellSize = 1.65;
    }
    this.forceRetile = true;
  }

  update(dt: number, playerPos: THREE.Vector3, isStorm: boolean): void {
    if (this.graphicsMode === 'low' || !this.mesh.visible) return;

    this.uTime.value += dt;
    const targetWind = isStorm ? 0.54 : 0.2;
    this.uWindStrength.value += (targetWind - this.uWindStrength.value) * (1 - Math.exp(-2.2 * dt));

    const dx = playerPos.x - this.lastTileX;
    const dz = playerPos.z - this.lastTileZ;
    if (this.forceRetile || dx * dx + dz * dz > 3.2 * 3.2) {
      this.retileAround(playerPos.x, playerPos.z);
    }
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }

  private retileAround(centerX: number, centerZ: number): void {
    this.forceRetile = false;
    this.lastTileX = centerX;
    this.lastTileZ = centerZ;

    const cell = this.cellSize;
    const radius = this.activeRadius;
    const radiusSq = radius * radius;
    const halfCells = Math.ceil(radius / cell);
    const baseIx = Math.floor(centerX / cell);
    const baseIz = Math.floor(centerZ / cell);

    let count = 0;
    const maxCount = this.maxTufts;

    for (let dz = -halfCells; dz <= halfCells && count < maxCount; dz++) {
      const iz = baseIz + dz;
      for (let dx = -halfCells; dx <= halfCells && count < maxCount; dx++) {
        const ix = baseIx + dx;

        // Deterministic density gate (~78% coverage for organic grassy clusters)
        const densityRoll = cellHash(ix, iz, 11);
        if (densityRoll > 0.78) continue;

        const jx = (cellHash(ix, iz, 23) - 0.5) * cell * 0.92;
        const jz = (cellHash(ix, iz, 37) - 0.5) * cell * 0.92;
        const wx = ix * cell + jx;
        const wz = iz * cell + jz;

        const offX = wx - centerX;
        const offZ = wz - centerZ;
        const distSq = offX * offX + offZ * offZ;
        if (distSq > radiusSq) continue;

        const worldR = Math.hypot(wx, wz);
        if (worldR > PLAYABLE_RADIUS - 3.5) continue;

        // Skip lakes, rivers, frozen pond & overly steep cliffs
        if (getWaterDepth(wx, wz) > 0.05) continue;
        if (isOnFrozenIce(wx, wz)) continue;

        const wy = getHeight(wx, wz);
        if (wy < 0.72) continue;

        const slope = getTerrainSlope(wx, wz);
        if (slope > 0.5) continue;

        const biome = getBiomeAt(wx, wz);
        // Sparser grass in arid crater & snowy tundra
        if (biome.id === 'crater_desert' && densityRoll > 0.34) continue;
        if (biome.id === 'snow' && densityRoll > 0.44) continue;

        // Smooth edge scale fade near outer ring so grass never pops abruptly
        const dist = Math.sqrt(distSq);
        const edgeFade = dist > radius - 4.5 ? Math.max(0.25, (radius - dist) / 4.5) : 1.0;
        const sRand = 0.72 + cellHash(ix, iz, 53) * 0.65;
        const scaleY = sRand * edgeFade * (biome.id === 'crater_desert' ? 0.72 : 1.0);
        const scaleXZ = (0.85 + cellHash(ix, iz, 67) * 0.45) * edgeFade;

        this.dummy.position.set(wx, wy - 0.05, wz);
        this.dummy.rotation.set(0, cellHash(ix, iz, 79) * Math.PI * 2, 0);
        this.dummy.scale.set(scaleXZ, scaleY, scaleXZ);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(count, this.dummy.matrix);

        // Biome-tailored organic foliage palette (rich emerald matching meadow ground cleanly!)
        const shade = cellHash(ix, iz, 91);
        if (biome.id === 'snow') {
          this.tmpColor.setRGB(0.76 + shade * 0.14, 0.87 + shade * 0.09, 0.94 + shade * 0.05);
        } else if (biome.id === 'crater_desert') {
          this.tmpColor.setRGB(0.58 + shade * 0.15, 0.44 + shade * 0.11, 0.22 + shade * 0.07);
        } else if (biome.id === 'pine_forest') {
          this.tmpColor.setRGB(0.16 + shade * 0.08, 0.39 + shade * 0.14, 0.18 + shade * 0.07);
        } else {
          // Lush meadow emerald-lime blending harmoniously into grass ground
          this.tmpColor.setRGB(0.24 + shade * 0.12, 0.58 + shade * 0.16, 0.16 + shade * 0.06);
        }
        this.mesh.setColorAt(count, this.tmpColor);

        count++;
      }
    }

    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }
}
