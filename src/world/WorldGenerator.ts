import * as THREE from 'three';
import {
  BIOMES,
  FROZEN_ICE_COLOR,
  getSnowSectorWeight,
  ISLAND_MESH_RADIUS,
  isInSnowBiome,
  PLAYABLE_RADIUS,
  RIVERBED_PEBBLE_COLOR,
  RIVERBED_SAND_COLOR,
  SEABED_COLOR,
  SHORE_SAND_COLOR,
  SNOW_BIOME,
  SPAWN_CLEAR_RADIUS,
  WATER_LEVEL,
} from '../data/biomes';
import type { AssetFactory } from '../core/AssetFactory';
import { TextureFactory } from '../core/TextureFactory';
import type { CollisionRegistry } from './CollisionRegistry';
import {
  fbm2D,
  FROZEN_POND_CENTER_X,
  FROZEN_POND_CENTER_Z,
  FROZEN_POND_SURFACE_Y,
  getFreshWaterSignedDistance,
  getFreshWaterSurfaceY,
  getFrozenPondRadiusAtAngle,
  getFrozenPondSignedDistance,
  getHeight,
  getLakeRadiusAtAngle,
  getRiverPolyline,
  getTerrainSlope,
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  SNOW_CAMPFIRES,
} from './TerrainHeight';

interface PropInstanceSpec {
  x: number;
  y: number;
  z: number;
  rotX?: number;
  rotY: number;
  rotZ?: number;
  scale: number;
  tint: number;
}

interface WaterState {
  mesh: THREE.Mesh;
  baseY: Float32Array;
  baseX: Float32Array;
  baseZ: Float32Array;
  normalTex: THREE.CanvasTexture;
  rippleTex: THREE.CanvasTexture;
}

export interface RuinClusterDef {
  readonly x: number;
  readonly z: number;
  readonly rotY: number;
  readonly scorched: boolean;
}

/** 7 curated scenic ancient ruin sites across Zone 1, Zone 2, and edge of Zone 3 (all clear of river/lake). */
export const RUIN_CLUSTERS: readonly RuinClusterDef[] = [
  { x: -38, z: -34, rotY: 0.45, scorched: false },    // Zone 1 NW Meadow Shrine
  { x: 10, z: 54, rotY: -0.7, scorched: false },      // Zone 1 South Watchtower overlooking river bend
  { x: -102, z: 24, rotY: 1.1, scorched: false },     // Zone 2 Western Pine Courtyard
  { x: 24, z: 120, rotY: 2.35, scorched: false },     // Zone 2 Southern Forest Sanctuary
  { x: 118, z: -34, rotY: -1.45, scorched: false },   // Zone 2 Eastern Overgrown Temple
  { x: -140, z: -108, rotY: 0.85, scorched: true },   // Zone 3 Edge Scorched Citadel
  { x: 74, z: -158, rotY: -2.1, scorched: true },     // Zone 3 North Volcanic Bastion
];

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Generates the expanded 240-unit concentric low-poly island terrain, animated ocean,
 * translucent freshwater lake & winding river, ancient crumbling ruins, fallen trees,
 * shoreline reeds/stones, and instanced biome props grounded accurately on getHeight(x, z).
 */
export class WorldGenerator {
  private readonly root = new THREE.Group();
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private oceanState: WaterState | null = null;
  private freshWaterState: WaterState | null = null;
  private oceanMaterial: THREE.MeshStandardMaterial | null = null;
  private freshWaterMaterial: THREE.MeshStandardMaterial | null = null;
  private simpleWaterMode = false;
  private terrainMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly campfireFlames: THREE.Mesh[] = [];
  private currentWetness = 0;
  private waterTick = 0;

  // Shared Fresnel + sun-glint + shoreline-foam water shader uniforms (zero per-frame allocations)
  private readonly waterSunDirU = { value: new THREE.Vector3(0.45, 0.72, 0.52).normalize() };
  private readonly waterSunColorU = { value: new THREE.Color(0xfff4d4) };
  private readonly waterHorizonColorU = { value: new THREE.Color(0xc8ecff) };
  private readonly waterTimeU = { value: 0 };

  constructor(
    private readonly assets: AssetFactory,
    private readonly collisions: CollisionRegistry,
  ) {
    this.root.name = 'world_root';
  }

  build(scene: THREE.Scene): THREE.Group {
    const terrain = this.buildTerrainMesh();
    this.root.add(terrain);

    const oceanGroup = this.buildOcean();
    this.root.add(oceanGroup);

    const freshWaterMesh = this.buildFreshWater();
    this.root.add(freshWaterMesh);

    const frozenPondMesh = this.buildFrozenIcePond();
    this.root.add(frozenPondMesh);

    this.buildSnowCampfires();

    // Order matters: build curated ruins & fallen trees first so biome trees never clip into them
    this.populateRuins();
    this.populateFallenTrees();
    this.populateWaterDetails();
    this.populateBiomeProps();

    scene.add(this.root);
    return this.root;
  }

  /** Smoothly adjusts terrain wet sheen & darkness during rainstorms (0 = dry, 1 = soaked). */
  setWetness(wetness: number): void {
    const clamped = Math.max(0, Math.min(1, wetness));
    if (Math.abs(clamped - this.currentWetness) < 0.01) return;
    this.currentWetness = clamped;
    if (this.terrainMaterial) {
      this.terrainMaterial.roughness = 0.94 - clamped * 0.34;
      const tint = 1.0 - clamped * 0.14;
      this.terrainMaterial.color.setRGB(tint, tint, tint + clamped * 0.03);
    }
  }

  /** Syncs water Fresnel reflections & solar specular glints with the live SkyDome & Sun/Moon. */
  setSkyLighting(sunDir: THREE.Vector3, sunColor: THREE.Color, horizonColor: THREE.Color): void {
    this.waterSunDirU.value.copy(sunDir).normalize();
    this.waterSunColorU.value.copy(sunColor);
    this.waterHorizonColorU.value.copy(horizonColor);
  }

  /**
   * Switches ocean & freshwater between full Fresnel + sun-glint shader (Desktop/iOS/Android High)
   * and lightweight semi-transparent turquoise water (Android Normal/Low) without rebuilding meshes.
   */
  setSimpleWater(simple: boolean): void {
    if (simple === this.simpleWaterMode) return;
    this.simpleWaterMode = simple;
    if (this.oceanMaterial) {
      this.oceanMaterial.map = simple && this.oceanState ? this.oceanState.rippleTex : null;
      this.configureWaterShader(this.oceanMaterial, false, simple);
      this.oceanMaterial.needsUpdate = true;
    }
    if (this.freshWaterMaterial) {
      this.freshWaterMaterial.map = simple && this.freshWaterState ? this.freshWaterState.rippleTex : null;
      this.configureWaterShader(this.freshWaterMaterial, true, simple);
      this.freshWaterMaterial.needsUpdate = true;
    }
  }

  update(dt: number, elapsed: number): void {
    this.waterTimeU.value = elapsed;
    // Animate warm snow-biome campfires with organic flickering glow
    for (let i = 0; i < this.campfireFlames.length; i++) {
      const flame = this.campfireFlames[i];
      const flicker = 0.86 + Math.sin(elapsed * 11.5 + i * 2.3) * 0.14 + Math.cos(elapsed * 17.2 + i) * 0.06;
      flame.scale.set(0.92 + (flicker - 0.86) * 0.6, flicker * 1.12, 0.92 + (flicker - 0.86) * 0.6);
      flame.rotation.y = elapsed * (1.8 + i * 0.35);
    }

    // Smooth continuous UV scrolling on water ripple/normal maps every frame for shimmering river flow & ocean glints
    if (this.freshWaterState) {
      const fx = (elapsed * 0.055) % 1;
      const fy = (elapsed * 0.072) % 1;
      this.freshWaterState.normalTex.offset.set(fx, fy);
      if (this.simpleWaterMode) {
        this.freshWaterState.rippleTex.offset.set(fx, fy);
      }
    }
    if (this.oceanState) {
      const ox = (elapsed * 0.018) % 1;
      const oy = (-elapsed * 0.014) % 1;
      this.oceanState.normalTex.offset.set(ox, oy);
      if (this.simpleWaterMode) {
        this.oceanState.rippleTex.offset.set(ox, oy);
      }
    }

    // Throttle vertex wave undulation to ~15 Hz (scrolling normal map already provides 60 FPS glints)
    this.waterTick += dt;
    if (this.waterTick < 1 / 15) return;
    this.waterTick = 0;

    if (this.oceanState) {
      const { mesh, baseX, baseY, baseZ } = this.oceanState;
      const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const x = baseX[i];
        const z = baseZ[i];
        const wave =
          Math.sin(x * 0.045 + elapsed * 1.35) * 0.18 +
          Math.cos(z * 0.042 - elapsed * 1.1) * 0.15 +
          Math.sin((x + z) * 0.025 + elapsed * 0.85) * 0.09;
        posAttr.setY(i, baseY[i] + wave);
      }
      posAttr.needsUpdate = true;
    }

    if (this.freshWaterState) {
      const { mesh, baseX, baseY, baseZ } = this.freshWaterState;
      const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const x = baseX[i];
        const z = baseZ[i];
        // Subtle shimmering ripples flowing gently downstream (+X/+Z)
        const ripple =
          Math.sin((x + z) * 0.28 - elapsed * 2.4) * 0.024 +
          Math.cos((x - z) * 0.34 + elapsed * 1.7) * 0.016;
        posAttr.setY(i, baseY[i] + ripple);
      }
      posAttr.needsUpdate = true;
    }
  }

  dispose(): void {
    const texFactory = TextureFactory.getInstance();
    for (const g of this.disposableGeometries) {
      g.dispose();
    }
    for (const m of this.disposableMaterials) {
      if (m instanceof THREE.MeshStandardMaterial) {
        texFactory.unregisterMaterial(m);
      } else if (m instanceof THREE.SpriteMaterial && m.map) {
        m.map.dispose();
      }
      m.dispose();
    }
    this.disposableGeometries.length = 0;
    this.disposableMaterials.length = 0;
  }

  private buildTerrainMesh(): THREE.Mesh {
    const gridResolution = 168;
    const diameter = ISLAND_MESH_RADIUS * 2;
    const step = diameter / gridResolution;

    const stride = gridResolution + 1;
    const gridX = new Float32Array(stride * stride);
    const gridZ = new Float32Array(stride * stride);
    const gridY = new Float32Array(stride * stride);
    const inside = new Uint8Array(stride * stride);

    for (let iz = 0; iz <= gridResolution; iz++) {
      const z = -ISLAND_MESH_RADIUS + iz * step;
      for (let ix = 0; ix <= gridResolution; ix++) {
        const x = -ISLAND_MESH_RADIUS + ix * step;
        const idx = iz * stride + ix;
        const r = Math.hypot(x, z);

        let px = x;
        let pz = z;
        if (r > ISLAND_MESH_RADIUS) {
          px = (x / r) * ISLAND_MESH_RADIUS;
          pz = (z / r) * ISLAND_MESH_RADIUS;
        }

        gridX[idx] = px;
        gridZ[idx] = pz;
        gridY[idx] = getHeight(px, pz);
        inside[idx] = r <= ISLAND_MESH_RADIUS + step * 0.75 ? 1 : 0;
      }
    }

    const positions: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const colorA = new THREE.Color();
    const colorB = new THREE.Color();
    const colorC = new THREE.Color();
    const vertColor = new THREE.Color();
    const sandColor = new THREE.Color(SHORE_SAND_COLOR);
    const riverSandColor = new THREE.Color(RIVERBED_SAND_COLOR);
    const riverPebbleColor = new THREE.Color(RIVERBED_PEBBLE_COLOR);
    const seabedColor = new THREE.Color(SEABED_COLOR);

    const uvScale = 0.078;

    // Indexed smooth-shaded vertex terrain so hills, banks & craters curve organically with zero hard facet lines!
    for (let i = 0; i < stride * stride; i++) {
      const cx = gridX[i];
      const cy = gridY[i];
      const cz = gridZ[i];
      positions.push(cx, cy, cz);
      uvs.push(cx * uvScale, cz * uvScale);

      const r = Math.hypot(cx, cz);
      const nVal = fbm2D(cx * 0.045, cz * 0.045, 2) * 0.5 + 0.5;
      const slope = getTerrainSlope(cx, cz);

      const t12 = smoothstep(79, 91, r + (nVal - 0.5) * 7.5);
      const t23 = smoothstep(159, 171, r + (nVal - 0.5) * 7.5);

      // Zone 1 meadow
      colorA
        .setHex(BIOMES[0].groundPrimary)
        .lerp(colorC.setHex(BIOMES[0].groundSecondary), nVal * 0.65);
      if (slope > 0.14) {
        colorA.lerp(colorC.setHex(BIOMES[0].slopeColor), smoothstep(0.14, 0.35, slope));
      }

      // Zone 2 pine forest
      colorB
        .setHex(BIOMES[1].groundPrimary)
        .lerp(colorC.setHex(BIOMES[1].groundSecondary), smoothstep(0.32, 0.72, nVal));
      if (slope > 0.12) {
        colorB.lerp(colorC.setHex(BIOMES[1].slopeColor), smoothstep(0.12, 0.34, slope));
      }

      vertColor.copy(colorA).lerp(colorB, t12);

      // Zone 3 volcanic desert
      colorA
        .setHex(BIOMES[2].groundPrimary)
        .lerp(colorC.setHex(BIOMES[2].groundSecondary), smoothstep(0.28, 0.74, nVal));
      if (slope > 0.11) {
        colorA.lerp(colorC.setHex(BIOMES[2].slopeColor), smoothstep(0.11, 0.32, slope));
      }

      vertColor.lerp(colorA, t23);

      // Northern Snow & Glacier sector smooth blend (feathering organically over Zone 2 & 3)
      const snowWeight = getSnowSectorWeight(cx, cz);
      if (snowWeight > 0.005) {
        colorA
          .setHex(SNOW_BIOME.groundPrimary)
          .lerp(colorC.setHex(SNOW_BIOME.groundSecondary), nVal * 0.65);
        if (slope > 0.13) {
          colorA.lerp(colorC.setHex(SNOW_BIOME.slopeColor), smoothstep(0.13, 0.34, slope));
        }
        vertColor.lerp(colorA, snowWeight);
      }

      // Frozen glacial pond icy bed tint
      const frozenSigned = getFrozenPondSignedDistance(cx, cz);
      if (frozenSigned < 3.5) {
        const iceMask = smoothstep(3.5, -1.0, frozenSigned);
        vertColor.lerp(colorC.setHex(FROZEN_ICE_COLOR), iceMask * 0.72);
      }

      // Automatic steep-slope weathered cliff rock blending across hills, ridges & volcanic rims
      if (slope > 0.34) {
        const cliffFactor = smoothstep(0.34, 0.62, slope);
        const cliffHex =
          snowWeight > 0.45
            ? 0x7a8fa6
            : t23 > 0.45
              ? 0x573f38
              : 0x676d73;
        vertColor.lerp(colorC.setHex(cliffHex), cliffFactor * 0.78);
      }

      // Lake & shallow river sandy/pebbled shoreline, wet dark edge margin, and visible riverbed tint
      const waterSigned = getFreshWaterSignedDistance(cx, cz);
      if (waterSigned < 4.8) {
        const bankMask = smoothstep(4.8, -0.6, waterSigned);
        const pebbleMix = smoothstep(0.35, 0.75, nVal) * smoothstep(0.4, -3.5, waterSigned);
        colorC.copy(riverSandColor).lerp(riverPebbleColor, pebbleMix * 0.65);
        vertColor.lerp(colorC, bankMask * 0.88);

        // Damp darkened wet earth margin right along the water's edge (0..2.8u outside shoreline)
        if (waterSigned > -0.3 && waterSigned < 2.8) {
          const wetEdge = 1 - Math.abs(waterSigned - 0.8) / 2.0;
          if (wetEdge > 0) {
            vertColor.multiplyScalar(1 - wetEdge * 0.24);
          }
        }
      }

      // Outer ocean shoreline sand & submerged seabed tint
      if (r > 218 && cy < 1.5) {
        const sandFactor = smoothstep(1.5, 0.15, cy);
        vertColor.lerp(sandColor, sandFactor * 0.85);
      }
      if (cy < -0.15) {
        const deepFactor = smoothstep(-0.15, -4.0, cy);
        vertColor.lerp(seabedColor, deepFactor * 0.9);
      }

      colors.push(vertColor.r, vertColor.g, vertColor.b);
    }

    const pushTriangle = (i0: number, i1: number, i2: number): void => {
      if (!inside[i0] && !inside[i1] && !inside[i2]) return;
      indices.push(i0, i1, i2);
    };

    for (let iz = 0; iz < gridResolution; iz++) {
      for (let ix = 0; ix < gridResolution; ix++) {
        const i00 = iz * stride + ix;
        const i10 = i00 + 1;
        const i01 = i00 + stride;
        const i11 = i01 + 1;

        if (((ix + iz) & 1) === 0) {
          pushTriangle(i00, i01, i10);
          pushTriangle(i10, i01, i11);
        } else {
          pushTriangle(i00, i01, i11);
          pushTriangle(i00, i11, i10);
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    const texFactory = TextureFactory.getInstance();
    const terrainPbr = texFactory.getSurfaceSet('terrain');

    const material = texFactory.registerMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: false,
        map: terrainPbr.map,
        bumpMap: terrainPbr.bumpMap,
        bumpScale: 0.24,
        roughnessMap: terrainPbr.roughnessMap,
        roughness: 0.94,
        metalness: 0.02,
      }),
      terrainPbr.bumpMap,
      0.24,
    );
    this.terrainMaterial = material;

    this.disposableGeometries.push(geometry);
    this.disposableMaterials.push(material);

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'island_terrain';
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    return mesh;
  }

  private buildOcean(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'ocean_group';

    const waterGeom = new THREE.RingGeometry(224, 1150, 80, 24);
    waterGeom.rotateX(-Math.PI / 2);

    const posAttr = waterGeom.getAttribute('position') as THREE.BufferAttribute;
    const baseX = new Float32Array(posAttr.count);
    const baseY = new Float32Array(posAttr.count);
    const baseZ = new Float32Array(posAttr.count);
    const oceanUvs = new Float32Array(posAttr.count * 2);

    for (let i = 0; i < posAttr.count; i++) {
      baseX[i] = posAttr.getX(i);
      baseY[i] = WATER_LEVEL;
      baseZ[i] = posAttr.getZ(i);
      posAttr.setY(i, WATER_LEVEL);
      oceanUvs[i * 2] = baseX[i] * 0.024;
      oceanUvs[i * 2 + 1] = baseZ[i] * 0.024;
    }
    waterGeom.setAttribute('uv', new THREE.BufferAttribute(oceanUvs, 2));

    const texFactory = TextureFactory.getInstance();
    const oceanNormalTex = texFactory.createWaterNormalMap(1, 1);
    const oceanRippleTex = texFactory.createWaterRippleMap(1, 1);

    const waterMat = this.applyFresnelWaterShader(
      texFactory.registerMaterial(
        new THREE.MeshStandardMaterial({
          color: 0x167fa6,
          map: this.simpleWaterMode ? oceanRippleTex : null,
          flatShading: false,
          normalMap: oceanNormalTex,
          normalScale: new THREE.Vector2(0.58, 0.58),
          roughness: 0.14,
          metalness: 0.18,
          envMapIntensity: 1.35,
          transparent: true,
          opacity: 0.92,
        }),
        null,
        0,
        oceanNormalTex,
        0.58,
      ),
      false,
    );
    this.oceanMaterial = waterMat;

    const waterMesh = new THREE.Mesh(waterGeom, waterMat);
    waterMesh.castShadow = false;
    waterMesh.receiveShadow = true;
    group.add(waterMesh);

    this.oceanState = {
      mesh: waterMesh,
      baseX,
      baseY,
      baseZ,
      normalTex: oceanNormalTex,
      rippleTex: oceanRippleTex,
    };

    const seabedGeom = new THREE.CircleGeometry(1150, 48);
    seabedGeom.rotateX(-Math.PI / 2);
    const seabedMat = new THREE.MeshBasicMaterial({ color: 0x114f6e });
    const seabedMesh = new THREE.Mesh(seabedGeom, seabedMat);
    seabedMesh.position.y = -7.2;
    group.add(seabedMesh);

    this.disposableGeometries.push(waterGeom, seabedGeom);
    this.disposableMaterials.push(waterMat, seabedMat);
    return group;
  }

  /**
   * Builds a single semi-transparent turquoise water mesh covering both the carved
   * natural lake basin and the winding shallow river ribbon (castShadow=false so shadows
   * from trees, ruins, and characters pass clearly onto the sandy riverbed).
   */
  private buildFreshWater(): THREE.Mesh {
    const positions: number[] = [];
    const indices: number[] = [];

    // 1. Lake organic polar mesh tucked +2.6 units under the sloped sandy shore
    const lakeSegs = 36;
    const lakeRings = 6;
    const centerIdx = 0;
    positions.push(
      LAKE_CENTER_X,
      getFreshWaterSurfaceY(LAKE_CENTER_X, LAKE_CENTER_Z),
      LAKE_CENTER_Z,
    );

    for (let rIdx = 1; rIdx <= lakeRings; rIdx++) {
      const frac = rIdx / lakeRings;
      for (let s = 0; s < lakeSegs; s++) {
        const theta = (s / lakeSegs) * Math.PI * 2;
        const maxR = getLakeRadiusAtAngle(theta) + 2.6;
        const rad = maxR * frac;
        const px = LAKE_CENTER_X + Math.cos(theta) * rad;
        const pz = LAKE_CENTER_Z + Math.sin(theta) * rad;
        const py = getFreshWaterSurfaceY(px, pz);
        positions.push(px, py, pz);
      }
    }

    // Center fan
    for (let s = 0; s < lakeSegs; s++) {
      const next = (s + 1) % lakeSegs;
      indices.push(centerIdx, 1 + next, 1 + s);
    }

    // Outer lake rings
    for (let rIdx = 1; rIdx < lakeRings; rIdx++) {
      const ringA = 1 + (rIdx - 1) * lakeSegs;
      const ringB = 1 + rIdx * lakeSegs;
      for (let s = 0; s < lakeSegs; s++) {
        const next = (s + 1) % lakeSegs;
        indices.push(ringA + s, ringA + next, ringB + s);
        indices.push(ringA + next, ringB + next, ringB + s);
      }
    }

    // 2. Winding river ribbon mesh from lake outlet to coastal estuary
    const riverPts = getRiverPolyline();
    const crossSamples = [-1.0, -0.45, 0.45, 1.0];
    const cols = crossSamples.length;
    const riverBaseVertex = positions.length / 3;

    // Start at index 3 (inside the lake outlet) so the ribbon welds invisibly into the lake surface
    const startIdx = 3;
    const rowCount = riverPts.length - startIdx;

    for (let i = startIdx; i < riverPts.length; i++) {
      const curr = riverPts[i];
      const prev = riverPts[Math.max(0, i - 1)];
      const next = riverPts[Math.min(riverPts.length - 1, i + 1)];

      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      // Right-hand perpendicular normal in XZ
      const nx = -tz;
      const nz = tx;

      // Extend width +2.8 units into banks so edges tuck cleanly beneath sloped terrain
      const spanHalfW = curr.halfWidth + 2.8;
      for (let c = 0; c < cols; c++) {
        const offset = crossSamples[c] * spanHalfW;
        const px = curr.x + nx * offset;
        const pz = curr.z + nz * offset;
        const py = getFreshWaterSurfaceY(px, pz) - 0.006; // Tiny offset avoids overlap z-fight inside lake
        positions.push(px, py, pz);
      }
    }

    for (let r = 0; r < rowCount - 1; r++) {
      const rowA = riverBaseVertex + r * cols;
      const rowB = riverBaseVertex + (r + 1) * cols;
      for (let c = 0; c < cols - 1; c++) {
        indices.push(rowA + c, rowB + c, rowA + c + 1);
        indices.push(rowA + c + 1, rowB + c, rowB + c + 1);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
    const baseX = new Float32Array(posAttr.count);
    const baseY = new Float32Array(posAttr.count);
    const baseZ = new Float32Array(posAttr.count);
    const freshUvs = new Float32Array(posAttr.count * 2);
    for (let i = 0; i < posAttr.count; i++) {
      baseX[i] = posAttr.getX(i);
      baseY[i] = posAttr.getY(i);
      baseZ[i] = posAttr.getZ(i);
      freshUvs[i * 2] = baseX[i] * 0.085;
      freshUvs[i * 2 + 1] = baseZ[i] * 0.085;
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(freshUvs, 2));

    const texFactory = TextureFactory.getInstance();
    const freshNormalTex = texFactory.createWaterNormalMap(1, 1);
    const freshRippleTex = texFactory.createWaterRippleMap(1, 1);

    const material = this.applyFresnelWaterShader(
      texFactory.registerMaterial(
        new THREE.MeshStandardMaterial({
          color: 0x22b5c7,
          map: this.simpleWaterMode ? freshRippleTex : null,
          emissive: 0x0a3c48,
          emissiveIntensity: 0.14,
          flatShading: false,
          normalMap: freshNormalTex,
          normalScale: new THREE.Vector2(0.48, 0.48),
          roughness: 0.1,
          metalness: 0.22,
          envMapIntensity: 1.45,
          transparent: true,
          opacity: 0.68,
          depthWrite: false,
        }),
        null,
        0,
        freshNormalTex,
        0.48,
      ),
      true,
    );
    this.freshWaterMaterial = material;

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'freshwater_lake_river';
    mesh.castShadow = false; // Shadows fall cleanly onto the sandy riverbed below!
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;

    this.freshWaterState = {
      mesh,
      baseX,
      baseY,
      baseZ,
      normalTex: freshNormalTex,
      rippleTex: freshRippleTex,
    };
    this.disposableGeometries.push(geometry);
    this.disposableMaterials.push(material);
    return mesh;
  }

  /** Builds a gleaming smooth frozen ice pond sheet inside the Northern Snow & Glacier sector. */
  private buildFrozenIcePond(): THREE.Mesh {
    const segs = 32;
    const rings = 4;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    positions.push(FROZEN_POND_CENTER_X, FROZEN_POND_SURFACE_Y, FROZEN_POND_CENTER_Z);
    uvs.push(0.5, 0.5);

    for (let rIdx = 1; rIdx <= rings; rIdx++) {
      const frac = rIdx / rings;
      for (let s = 0; s < segs; s++) {
        const theta = (s / segs) * Math.PI * 2;
        const maxR = getFrozenPondRadiusAtAngle(theta) + 1.4;
        const rad = maxR * frac;
        const px = FROZEN_POND_CENTER_X + Math.cos(theta) * rad;
        const pz = FROZEN_POND_CENTER_Z + Math.sin(theta) * rad;
        positions.push(px, FROZEN_POND_SURFACE_Y, pz);
        uvs.push(0.5 + Math.cos(theta) * frac * 0.5, 0.5 + Math.sin(theta) * frac * 0.5);
      }
    }

    for (let s = 0; s < segs; s++) {
      const next = (s + 1) % segs;
      indices.push(0, 1 + next, 1 + s);
    }
    for (let rIdx = 1; rIdx < rings; rIdx++) {
      const ringA = 1 + (rIdx - 1) * segs;
      const ringB = 1 + rIdx * segs;
      for (let s = 0; s < segs; s++) {
        const next = (s + 1) % segs;
        indices.push(ringA + s, ringA + next, ringB + s);
        indices.push(ringA + next, ringB + next, ringB + s);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const texFactory = TextureFactory.getInstance();
    const stonePbr = texFactory.getSurfaceSet('stone');
    const material = texFactory.registerMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xa5e4fc,
        emissive: 0x164e63,
        emissiveIntensity: 0.14,
        flatShading: false,
        bumpMap: stonePbr.bumpMap,
        bumpScale: 0.04,
        roughness: 0.08,
        metalness: 0.16,
        envMapIntensity: 1.55,
        transparent: true,
        opacity: 0.84,
      }),
      stonePbr.bumpMap,
      0.04,
    );

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'frozen_ice_pond';
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.disposableGeometries.push(geometry);
    this.disposableMaterials.push(material);
    return mesh;
  }

  /** Builds 3 ancient stone-ringed warm campfires in the Snow sector so players can thaw Cold Gauge. */
  private buildSnowCampfires(): void {
    const stoneMat = this.assets.getStonePropMaterial();
    const woodMat = this.assets.getWoodPropMaterial();
    const emberMat = new THREE.MeshStandardMaterial({
      color: 0xff6b1a,
      emissive: 0xff5500,
      emissiveIntensity: 1.4,
      roughness: 0.4,
    });
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.88,
    });
    const innerFlameMat = new THREE.MeshBasicMaterial({
      color: 0xfff3b0,
      transparent: true,
      opacity: 0.92,
    });
    const ringGlowMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.disposableMaterials.push(emberMat, flameMat, innerFlameMat, ringGlowMat);

    const rockGeo = new THREE.SphereGeometry(0.32, 6, 5);
    const logGeo = new THREE.CylinderGeometry(0.11, 0.13, 1.55, 6);
    const emberGeo = new THREE.SphereGeometry(0.46, 7, 5);
    const flameGeo = new THREE.ConeGeometry(0.54, 1.65, 6);
    const innerFlameGeo = new THREE.ConeGeometry(0.32, 1.15, 6);
    const auraGeo = new THREE.RingGeometry(0.8, 4.6, 16);
    auraGeo.rotateX(-Math.PI / 2);
    this.disposableGeometries.push(rockGeo, logGeo, emberGeo, flameGeo, innerFlameGeo, auraGeo);

    // Lightweight additive warm halo sprite replaces expensive PointLights (0 PBR shader light cost!)
    const haloCanvas = document.createElement('canvas');
    haloCanvas.width = 64;
    haloCanvas.height = 64;
    const hctx = haloCanvas.getContext('2d');
    if (hctx) {
      const grad = hctx.createRadialGradient(32, 32, 2, 32, 32, 32);
      grad.addColorStop(0, 'rgba(255, 224, 130, 0.92)');
      grad.addColorStop(0.35, 'rgba(255, 138, 45, 0.52)');
      grad.addColorStop(1, 'rgba(255, 80, 10, 0)');
      hctx.fillStyle = grad;
      hctx.fillRect(0, 0, 64, 64);
    }
    const haloTex = new THREE.CanvasTexture(haloCanvas);
    const haloMat = new THREE.SpriteMaterial({
      map: haloTex,
      color: 0xffa857,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.disposableMaterials.push(haloMat);

    for (let i = 0; i < SNOW_CAMPFIRES.length; i++) {
      const cf = SNOW_CAMPFIRES[i];
      const y = getHeight(cf.x, cf.z);
      const group = new THREE.Group();
      group.position.set(cf.x, y, cf.z);

      for (let s = 0; s < 8; s++) {
        const a = (s / 8) * Math.PI * 2;
        const stone = new THREE.Mesh(rockGeo, stoneMat);
        stone.position.set(Math.cos(a) * 0.95, 0.16, Math.sin(a) * 0.95);
        stone.scale.set(1.1, 0.72, 0.95);
        stone.castShadow = false;
        stone.receiveShadow = true;
        group.add(stone);
      }

      for (let l = 0; l < 3; l++) {
        const log = new THREE.Mesh(logGeo, woodMat);
        log.position.set(0, 0.2, 0);
        log.rotation.set(0.22, (l / 3) * Math.PI, Math.PI / 2 - 0.18);
        group.add(log);
      }

      const ember = new THREE.Mesh(emberGeo, emberMat);
      ember.scale.set(1.1, 0.5, 1.1);
      ember.position.set(0, 0.18, 0);
      group.add(ember);

      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.set(0, 0.95, 0);
      const inner = new THREE.Mesh(innerFlameGeo, innerFlameMat);
      inner.position.set(0, -0.18, 0);
      flame.add(inner);
      group.add(flame);
      this.campfireFlames.push(flame);

      const warmRing = new THREE.Mesh(auraGeo, ringGlowMat);
      warmRing.position.set(0, 0.14, 0);
      group.add(warmRing);

      // Additive warm glow sprite (zero dynamic lighting shader cost on mobile GPUs)
      const glowSprite = new THREE.Sprite(haloMat);
      glowSprite.position.set(0, 1.35, 0);
      glowSprite.scale.set(5.4, 5.4, 1);
      group.add(glowSprite);

      this.collisions.registerCircle(cf.x, cf.z, 1.15, 'campfire');
      this.root.add(group);
    }
  }

  /**
   * Builds 7 ancient crumbling ruin clusters (L-walls, broken pillars, wide archways, rubble)
   * with generous internal combat spacing for behind-the-back TPS camera & 5/5 chimeras.
   */
  private populateRuins(): void {
    const rng = createSeededRng(8842103);

    const mossyWalls: PropInstanceSpec[] = [];
    const mossyPillars: PropInstanceSpec[] = [];
    const mossyArches: PropInstanceSpec[] = [];
    const mossyRubble: PropInstanceSpec[] = [];

    const scorchedWalls: PropInstanceSpec[] = [];
    const scorchedPillars: PropInstanceSpec[] = [];
    const scorchedArches: PropInstanceSpec[] = [];
    const scorchedRubble: PropInstanceSpec[] = [];

    const sampleGroundedY = (x: number, z: number, radius: number, sink: number): number => {
      const y = getHeight(x, z);
      const minY = Math.min(
        y,
        getHeight(x + radius, z),
        getHeight(x - radius, z),
        getHeight(x, z + radius),
        getHeight(x, z - radius),
      );
      return Math.min(y, minY + 0.08) - sink;
    };

    for (let c = 0; c < RUIN_CLUSTERS.length; c++) {
      const cluster = RUIN_CLUSTERS[c];
      const cosR = Math.cos(cluster.rotY);
      const sinR = Math.sin(cluster.rotY);

      const toWorld = (lx: number, lz: number): [number, number] => [
        cluster.x + lx * cosR + lz * sinR,
        cluster.z - lx * sinR + lz * cosR,
      ];

      const walls = cluster.scorched ? scorchedWalls : mossyWalls;
      const pillars = cluster.scorched ? scorchedPillars : mossyPillars;
      const arches = cluster.scorched ? scorchedArches : mossyArches;
      const rubble = cluster.scorched ? scorchedRubble : mossyRubble;

      // 1. Wide ruined entrance archway (front of courtyard)
      {
        const [ax, az] = toWorld(0, -7.2);
        if (getFreshWaterSignedDistance(ax, az) > 3.5 && getHeight(ax, az) > 1.3) {
          const rotY = cluster.rotY;
          arches.push({
            x: ax,
            y: sampleGroundedY(ax, az, 2.2, 0.24),
            z: az,
            rotY,
            scale: 1.0,
            tint: 0.94 + rng() * 0.1,
          });
          // Register only the 2 side piers so the ~4.2-unit center opening is completely walkable!
          const pCos = Math.cos(rotY);
          const pSin = Math.sin(rotY);
          this.collisions.registerCircle(ax - 2.55 * pCos, az + 2.55 * pSin, 0.72, 'ruin_arch');
          this.collisions.registerCircle(ax + 2.55 * pCos, az - 2.55 * pSin, 0.72, 'ruin_arch');
        }
      }

      // 2. Staggered L-shaped crumbling walls with wide >= 6-unit gaps for TPS combat maneuvering
      const wallDefs: ReadonlyArray<{ lx: number; lz: number; localRot: number }> = [
        { lx: -6.8, lz: 1.2, localRot: Math.PI / 2 },       // West wall
        { lx: -3.4, lz: 6.4, localRot: 0.06 },              // South-West L-return
        { lx: 6.8, lz: 3.4, localRot: Math.PI / 2 - 0.08 }, // East broken flank
        { lx: 4.2, lz: -2.2, localRot: -0.14 },             // North-East freestanding fragment
      ];

      for (const wd of wallDefs) {
        const [wx, wz] = toWorld(wd.lx, wd.lz);
        if (getFreshWaterSignedDistance(wx, wz) < 3.5 || getHeight(wx, wz) < 1.2) continue;

        const rotY = cluster.rotY + wd.localRot;
        const scale = 0.94 + rng() * 0.14;
        walls.push({
          x: wx,
          y: sampleGroundedY(wx, wz, 1.8, 0.22),
          z: wz,
          rotY,
          scale,
          tint: 0.9 + rng() * 0.15,
        });

        // Register 4 overlapping circles along the wall segment centerline (local X axis)
        const dirX = Math.cos(rotY);
        const dirZ = -Math.sin(rotY);
        for (const offset of [-1.68, -0.56, 0.56, 1.68]) {
          this.collisions.registerCircle(
            wx + dirX * offset * scale,
            wz + dirZ * offset * scale,
            0.58 * scale,
            'ruin_wall',
          );
        }
      }

      // 3. Broken freestanding stone pillars framing the courtyard
      const pillarOffsets: ReadonlyArray<[number, number]> = [
        [-6.6, -5.2],
        [6.6, -5.4],
        [4.8, 6.8],
      ];
      for (const [plx, plz] of pillarOffsets) {
        const [px, pz] = toWorld(plx, plz);
        if (getFreshWaterSignedDistance(px, pz) < 2.8 || getHeight(px, pz) < 1.2) continue;
        const scale = 0.88 + rng() * 0.24;
        pillars.push({
          x: px,
          y: sampleGroundedY(px, pz, 0.65, 0.16),
          z: pz,
          rotY: rng() * Math.PI * 2,
          scale,
          tint: 0.9 + rng() * 0.16,
        });
        this.collisions.registerCircle(px, pz, 0.65 * scale, 'ruin_pillar');
      }

      // 4. Scattered ground stone rubble (decorative, zero snagging)
      for (let r = 0; r < 6; r++) {
        const rxLocal = (rng() - 0.5) * 16;
        const rzLocal = (rng() - 0.5) * 16;
        const [rx, rz] = toWorld(rxLocal, rzLocal);
        if (getFreshWaterSignedDistance(rx, rz) < 2.0 || getHeight(rx, rz) < 1.0) continue;
        rubble.push({
          x: rx,
          y: sampleGroundedY(rx, rz, 0.5, 0.08),
          z: rz,
          rotY: rng() * Math.PI * 2,
          scale: 0.8 + rng() * 0.55,
          tint: 0.88 + rng() * 0.18,
        });
      }
    }

    const stoneMat = this.assets.getStonePropMaterial();
    this.addInstancedBatch(
      'ruins_mossy_walls',
      this.assets.createRuinWallSegmentGeometry(false),
      mossyWalls,
      true,
      stoneMat,
    );
    this.addInstancedBatch(
      'ruins_mossy_pillars',
      this.assets.createRuinPillarGeometry(false),
      mossyPillars,
      true,
      stoneMat,
    );
    this.addInstancedBatch(
      'ruins_mossy_arches',
      this.assets.createRuinArchGeometry(false),
      mossyArches,
      true,
      stoneMat,
    );
    this.addInstancedBatch(
      'ruins_mossy_rubble',
      this.assets.createRuinRubbleGeometry(false),
      mossyRubble,
      true,
      stoneMat,
    );

    this.addInstancedBatch(
      'ruins_scorched_walls',
      this.assets.createRuinWallSegmentGeometry(true),
      scorchedWalls,
      true,
      stoneMat,
    );
    this.addInstancedBatch(
      'ruins_scorched_pillars',
      this.assets.createRuinPillarGeometry(true),
      scorchedPillars,
      true,
      stoneMat,
    );
    this.addInstancedBatch(
      'ruins_scorched_arches',
      this.assets.createRuinArchGeometry(true),
      scorchedArches,
      true,
      stoneMat,
    );
    this.addInstancedBatch(
      'ruins_scorched_rubble',
      this.assets.createRuinRubbleGeometry(true),
      scorchedRubble,
      true,
      stoneMat,
    );
  }

  /**
   * Scatters 22 fallen mossy tree trunks (with nearby stumps) across Zone 1, Zone 2,
   * and scenic riverbanks, pitched cleanly to terrain contour with multi-circle capsule colliders.
   */
  private populateFallenTrees(): void {
    const rng = createSeededRng(5521987);
    const logs: PropInstanceSpec[] = [];
    const stumps: PropInstanceSpec[] = [];

    const targetLogs = 22;
    let attempts = 0;

    while (logs.length < targetLogs && attempts < targetLogs * 26) {
      attempts++;

      // First 8 logs favor scenic spots near the lake & riverbanks; rest across Zone 1 & Zone 2
      let x = 0;
      let z = 0;
      if (logs.length < 8) {
        const riverPts = getRiverPolyline();
        const sample = riverPts[Math.floor(rng() * (riverPts.length - 8)) + 2];
        const side = rng() < 0.5 ? -1 : 1;
        const perpAngle = rng() * Math.PI * 2;
        const dist = sample.halfWidth + 5.5 + rng() * 11;
        x = sample.x + Math.cos(perpAngle) * dist * side;
        z = sample.z + Math.sin(perpAngle) * dist * side;
      } else {
        const angle = rng() * Math.PI * 2;
        const minR = logs.length < 13 ? 22 : 82;
        const maxR = logs.length < 13 ? 82 : 158;
        const r = Math.sqrt(minR * minR + rng() * (maxR * maxR - minR * minR));
        x = Math.cos(angle) * r;
        z = Math.sin(angle) * r;
      }

      const r = Math.hypot(x, z);
      if (r < SPAWN_CLEAR_RADIUS + 8 || r > 162) continue;
      if (getFreshWaterSignedDistance(x, z) < 3.4) continue;
      if (getTerrainSlope(x, z) > 0.24) continue;

      const scale = 0.9 + rng() * 0.34;
      const rotY = rng() * Math.PI * 2;
      const fwdX = Math.sin(rotY);
      const fwdZ = Math.cos(rotY);

      // Verify both ends of the fallen log stay dry and free of collider overlap
      const halfSpan = 2.4 * scale;
      const frontX = x + fwdX * halfSpan;
      const frontZ = z + fwdZ * halfSpan;
      const backX = x - fwdX * halfSpan;
      const backZ = z - fwdZ * halfSpan;

      if (
        getFreshWaterSignedDistance(frontX, frontZ) < 2.2 ||
        getFreshWaterSignedDistance(backX, backZ) < 2.2
      ) {
        continue;
      }

      if (
        this.collisions.hasOverlap(x, z, 1.4 * scale, 1.2) ||
        this.collisions.hasOverlap(frontX, frontZ, 0.8 * scale, 0.8) ||
        this.collisions.hasOverlap(backX, backZ, 0.8 * scale, 0.8)
      ) {
        continue;
      }

      const yCenter = getHeight(x, z);
      const yFront = getHeight(frontX, frontZ);
      const yBack = getHeight(backX, backZ);
      const midY = Math.min(yCenter, (yFront + yBack) * 0.5);
      // Pitch around local X so the +Z tip aligns with yFront and -Z root aligns with yBack
      const pitchX = Math.atan2(yBack - yFront, halfSpan * 2);

      logs.push({
        x,
        y: midY - 0.08 * scale,
        z,
        rotX: pitchX,
        rotY,
        scale,
        tint: 0.9 + rng() * 0.16,
      });

      // Multi-circle capsule collision along trunk axis
      for (const offset of [-2.15, -1.08, 0, 1.08, 2.15]) {
        this.collisions.registerCircle(
          x + fwdX * offset * scale,
          z + fwdZ * offset * scale,
          0.48 * scale,
          'fallen_tree',
        );
      }

      // Place companion tree stump slightly behind the broken root end (-Z)
      const stumpX = x - fwdX * (3.65 * scale);
      const stumpZ = z - fwdZ * (3.65 * scale);
      if (
        getFreshWaterSignedDistance(stumpX, stumpZ) > 2.0 &&
        !this.collisions.hasOverlap(stumpX, stumpZ, 0.65 * scale, 0.4)
      ) {
        stumps.push({
          x: stumpX,
          y: getHeight(stumpX, stumpZ) - 0.08 * scale,
          z: stumpZ,
          rotY: rng() * Math.PI * 2,
          scale: scale * 0.95,
          tint: 0.92 + rng() * 0.14,
        });
        this.collisions.registerCircle(stumpX, stumpZ, 0.56 * scale, 'tree_stump');
      }
    }

    const woodMat = this.assets.getWoodPropMaterial();
    this.addInstancedBatch(
      'fallen_trees',
      this.assets.createFallenTreeGeometry(),
      logs,
      true,
      woodMat,
    );
    this.addInstancedBatch(
      'tree_stumps',
      this.assets.createTreeStumpGeometry(),
      stumps,
      true,
      woodMat,
    );
  }

  /** Populates smooth river stones (both bank & shallow submerged) and lakeside/riverbank reeds. */
  private populateWaterDetails(): void {
    const rng = createSeededRng(7741239);
    const riverStones: PropInstanceSpec[] = [];
    const reeds: PropInstanceSpec[] = [];
    const riverPts = getRiverPolyline();

    // 1. River stones along lake shore and winding river channel
    let stoneAttempts = 0;
    while (riverStones.length < 115 && stoneAttempts < 900) {
      stoneAttempts++;
      let x = 0;
      let z = 0;

      if (riverStones.length < 44) {
        // Around lake rim (partially submerged & shoreline)
        const theta = rng() * Math.PI * 2;
        const rad = getLakeRadiusAtAngle(theta) + (rng() - 0.55) * 6.5;
        x = LAKE_CENTER_X + Math.cos(theta) * rad;
        z = LAKE_CENTER_Z + Math.sin(theta) * rad;
      } else {
        const pt = riverPts[Math.floor(rng() * (riverPts.length - 3)) + 1];
        const angle = rng() * Math.PI * 2;
        const rad = pt.halfWidth * (0.4 + rng() * 0.85);
        x = pt.x + Math.cos(angle) * rad;
        z = pt.z + Math.sin(angle) * rad;
      }

      const r = Math.hypot(x, z);
      if (r > PLAYABLE_RADIUS - 4 || r < SPAWN_CLEAR_RADIUS) continue;
      const signed = getFreshWaterSignedDistance(x, z);
      if (signed < -5.2 || signed > 2.8) continue;

      const scale = 0.55 + rng() * 0.88;
      if (signed > 0.6 && scale > 1.15) {
        if (this.collisions.hasOverlap(x, z, 0.72 * scale, 0.35)) continue;
        this.collisions.registerCircle(x, z, 0.65 * scale, 'river_stone');
      }

      riverStones.push({
        x,
        y: getHeight(x, z) - 0.08 * scale,
        z,
        rotY: rng() * Math.PI * 2,
        scale,
        tint: 0.85 + rng() * 0.24,
      });
    }

    // 2. Reeds / alang-alang hugging the shallow water margin
    let reedAttempts = 0;
    while (reeds.length < 150 && reedAttempts < 1100) {
      reedAttempts++;
      let x = 0;
      let z = 0;

      if (reeds.length < 62) {
        const theta = rng() * Math.PI * 2;
        const rad = getLakeRadiusAtAngle(theta) + (rng() - 0.32) * 3.8;
        x = LAKE_CENTER_X + Math.cos(theta) * rad;
        z = LAKE_CENTER_Z + Math.sin(theta) * rad;
      } else {
        const pt = riverPts[Math.floor(rng() * (riverPts.length - 5)) + 1];
        const angle = rng() * Math.PI * 2;
        const rad = pt.halfWidth + (rng() - 0.35) * 3.4;
        x = pt.x + Math.cos(angle) * rad;
        z = pt.z + Math.sin(angle) * rad;
      }

      const r = Math.hypot(x, z);
      if (r > 218 || r < SPAWN_CLEAR_RADIUS) continue;
      const signed = getFreshWaterSignedDistance(x, z);
      if (signed < -1.5 || signed > 2.4) continue;
      if (this.collisions.hasOverlap(x, z, 0.45, 0.1)) continue;

      const scale = 0.75 + rng() * 0.58;
      reeds.push({
        x,
        y: getHeight(x, z) - 0.04,
        z,
        rotY: rng() * Math.PI * 2,
        scale,
        tint: 0.88 + rng() * 0.2,
      });
    }

    this.addInstancedBatch(
      'river_stones',
      this.assets.createRiverStoneGeometry(),
      riverStones,
      false,
      this.assets.getStonePropMaterial(),
    );
    this.addInstancedBatch(
      'water_reeds',
      this.assets.createReedsGeometry(),
      reeds,
      false,
      this.assets.getFoliagePropMaterial(),
    );
  }

  private populateBiomeProps(): void {
    const rng = createSeededRng(20260418);

    const meadowTrees: PropInstanceSpec[] = [];
    const meadowRocks: PropInstanceSpec[] = [];
    const meadowBushes: PropInstanceSpec[] = [];

    const pineTrees: PropInstanceSpec[] = [];
    const snowPineTrees: PropInstanceSpec[] = [];
    const glacierIceBlocks: PropInstanceSpec[] = [];
    const snowRocks: PropInstanceSpec[] = [];
    const forestRocks: PropInstanceSpec[] = [];
    const forestBushes: PropInstanceSpec[] = [];

    const dryTrees: PropInstanceSpec[] = [];
    const craterSpires: PropInstanceSpec[] = [];
    const desertRocks: PropInstanceSpec[] = [];
    const desertBushes: PropInstanceSpec[] = [];
    const craterCrystals: PropInstanceSpec[] = [];
    const fossilBones: PropInstanceSpec[] = [];

    const sampleBand = (
      targetList: PropInstanceSpec[],
      count: number,
      minR: number,
      maxR: number,
      scaleMin: number,
      scaleMax: number,
      colliderRadius: number,
      footprintRadius: number,
      sinkBias: number,
      maxSlope: number,
      tag: string,
    ): void => {
      const minRSq = minR * minR;
      const maxRSq = maxR * maxR;
      let attempts = 0;
      const maxAttempts = count * 16;

      while (targetList.length < count && attempts < maxAttempts) {
        attempts++;
        const angle = rng() * Math.PI * 2;
        const r = Math.sqrt(minRSq + rng() * (maxRSq - minRSq));
        const x = Math.cos(angle) * r;
        const z = Math.sin(angle) * r;

        if (r < SPAWN_CLEAR_RADIUS) continue;

        // Keep dryland trees, rocks & desert features cleanly out of lake, river & frozen pond
        if (getFreshWaterSignedDistance(x, z) < 2.4) continue;
        if (getFrozenPondSignedDistance(x, z) < 2.0) continue;
        if (isInSnowBiome(x, z)) continue;

        const y = getHeight(x, z);
        if (y < 0.85) continue;

        const slope = getTerrainSlope(x, z);
        if (slope > maxSlope) continue;

        const scale = scaleMin + rng() * (scaleMax - scaleMin);
        const scaledColRadius = colliderRadius * scale;
        const checkRadius = Math.max(scaledColRadius, footprintRadius * scale);

        if (colliderRadius > 0) {
          if (this.collisions.hasOverlap(x, z, checkRadius, 1.15)) continue;
          this.collisions.registerCircle(x, z, scaledColRadius, tag);
        } else {
          if (this.collisions.hasOverlap(x, z, checkRadius, 0.3)) continue;
        }

        const sampleOffset = Math.max(0.35, footprintRadius * scale * 0.75);
        const minFootY = Math.min(
          y,
          getHeight(x + sampleOffset, z),
          getHeight(x - sampleOffset, z),
          getHeight(x, z + sampleOffset),
          getHeight(x, z - sampleOffset),
        );
        const groundedY = Math.min(y, minFootY + 0.06) - sinkBias * scale;

        targetList.push({
          x,
          y: groundedY,
          z,
          rotY: rng() * Math.PI * 2,
          scale,
          tint: 0.9 + rng() * 0.18,
        });
      }
    };

    // Zone 1 (0–85): Padang Rumput Luas & Area Danau
    sampleBand(meadowTrees, 125, 13, 84, 0.88, 1.42, 0.48, 0.85, 0.06, 0.26, 'meadow_tree');
    sampleBand(meadowRocks, 66, 13, 84, 0.72, 1.38, 0.95, 1.05, 0.12, 0.34, 'meadow_rock');
    sampleBand(meadowBushes, 145, 11, 84, 0.65, 1.28, 0, 0.62, 0.06, 0.32, 'meadow_bush');

    // Zone 2 (85–165): Hutan Pinus, Aliran Sungai & Reruntuhan
    sampleBand(pineTrees, 265, 85, 164, 0.92, 1.56, 0.46, 0.8, 0.07, 0.3, 'pine_tree');
    sampleBand(forestRocks, 142, 85, 164, 0.82, 1.62, 1.0, 1.15, 0.14, 0.4, 'forest_rock');
    sampleBand(forestBushes, 165, 85, 164, 0.7, 1.32, 0, 0.65, 0.06, 0.36, 'forest_bush');

    // Zone 3 (165–240): Kawah Vulkanik, Gurun, Kristal & Fosil
    sampleBand(craterSpires, 118, 165, 234, 0.88, 1.72, 1.05, 1.18, 0.16, 0.46, 'crater_spire');
    sampleBand(desertRocks, 130, 165, 235, 0.78, 1.54, 0.95, 1.05, 0.14, 0.42, 'desert_rock');
    sampleBand(dryTrees, 96, 165, 234, 0.86, 1.44, 0.44, 0.72, 0.06, 0.32, 'dry_tree');
    sampleBand(desertBushes, 105, 165, PLAYABLE_RADIUS - 4, 0.62, 1.18, 0, 0.58, 0.05, 0.38, 'desert_bush');
    sampleBand(craterCrystals, 46, 168, 232, 0.85, 1.48, 0.78, 0.9, 0.12, 0.4, 'crater_crystal');
    sampleBand(fossilBones, 34, 170, 232, 0.9, 1.38, 0.85, 1.1, 0.1, 0.3, 'fossil_bone');

    // Zone 4 (Northern Sector 115–234): Puncak Salju & Gletser — snowy pines, glacier ice & frost rocks
    const sampleSnowSector = (
      targetList: PropInstanceSpec[],
      count: number,
      minR: number,
      maxR: number,
      scaleMin: number,
      scaleMax: number,
      colliderRadius: number,
      footprintRadius: number,
      sinkBias: number,
      tag: string,
    ): void => {
      const minRSq = minR * minR;
      const maxRSq = maxR * maxR;
      let attempts = 0;
      while (targetList.length < count && attempts < count * 22) {
        attempts++;
        const angle = -Math.PI / 2 + (rng() - 0.5) * 1.24;
        const r = Math.sqrt(minRSq + rng() * (maxRSq - minRSq));
        const x = Math.cos(angle) * r;
        const z = Math.sin(angle) * r;
        if (!isInSnowBiome(x, z)) continue;
        if (getFrozenPondSignedDistance(x, z) < 2.2) continue;
        const y = getHeight(x, z);
        if (y < 1.1 || getTerrainSlope(x, z) > 0.38) continue;

        const scale = scaleMin + rng() * (scaleMax - scaleMin);
        const scaledCol = colliderRadius * scale;
        if (this.collisions.hasOverlap(x, z, Math.max(scaledCol, footprintRadius * scale), 1.3)) {
          continue;
        }
        if (colliderRadius > 0) {
          this.collisions.registerCircle(x, z, scaledCol, tag);
        }
        targetList.push({
          x,
          y: y - sinkBias * scale,
          z,
          rotY: rng() * Math.PI * 2,
          scale,
          tint: 0.92 + rng() * 0.14,
        });
      }
    };

    sampleSnowSector(snowPineTrees, 92, 118, 224, 0.94, 1.56, 0.46, 0.85, 0.08, 'snow_pine');
    sampleSnowSector(glacierIceBlocks, 52, 130, 230, 0.9, 1.85, 1.05, 1.2, 0.16, 'glacier_ice');
    sampleSnowSector(snowRocks, 46, 120, 228, 0.8, 1.5, 0.95, 1.05, 0.14, 'snow_rock');

    const woodMat = this.assets.getWoodPropMaterial();
    const foliageMat = this.assets.getFoliagePropMaterial();
    const stoneMat = this.assets.getStonePropMaterial();
    const crystalMat = this.assets.getCrystalPropMaterial();
    const glacierMat = this.assets.getGlacierIceMaterial();

    // InstancedMesh batches with dedicated PBR bark / foliage / stone / crystal materials
    this.addInstancedBatch('meadow_tree_trunks', this.assets.createMeadowTreeTrunkGeometry(), meadowTrees, true, woodMat);
    this.addInstancedBatch('meadow_tree_canopies', this.assets.createMeadowTreeCanopyGeometry(), meadowTrees, true, foliageMat);
    this.addInstancedBatch(
      'meadow_rocks',
      this.assets.createRockGeometry(0x8a9196, 0xa2a8ad),
      meadowRocks,
      false,
      stoneMat,
    );
    this.addInstancedBatch(
      'meadow_bushes',
      this.assets.createBushGeometry(0x49a83e, 0x73cc4e),
      meadowBushes,
      false,
      foliageMat,
    );

    this.addInstancedBatch('pine_tree_trunks', this.assets.createPineTreeTrunkGeometry(), pineTrees, true, woodMat);
    this.addInstancedBatch('pine_tree_canopies', this.assets.createPineTreeCanopyGeometry(), pineTrees, true, foliageMat);
    this.addInstancedBatch(
      'forest_rocks',
      this.assets.createRockGeometry(0x6d6861, 0x847e75),
      forestRocks,
      false,
      stoneMat,
    );
    this.addInstancedBatch(
      'forest_bushes',
      this.assets.createBushGeometry(0x2d693c, 0x45854b),
      forestBushes,
      false,
      foliageMat,
    );

    this.addInstancedBatch('crater_spires', this.assets.createCraterSpireGeometry(), craterSpires, true, stoneMat);
    this.addInstancedBatch(
      'desert_rocks',
      this.assets.createRockGeometry(0x9a5638, 0xb87046),
      desertRocks,
      false,
      stoneMat,
    );
    this.addInstancedBatch('dry_trees', this.assets.createDryTreeGeometry(), dryTrees, true, woodMat);
    this.addInstancedBatch(
      'desert_bushes',
      this.assets.createBushGeometry(0x9c8244, 0xb89a54),
      desertBushes,
      false,
      foliageMat,
    );
    this.addInstancedBatch(
      'crater_crystals',
      this.assets.createCraterCrystalGeometry(),
      craterCrystals,
      false,
      crystalMat,
    );
    this.addInstancedBatch(
      'fossil_bones',
      this.assets.createFossilBoneGeometry(),
      fossilBones,
      false,
      stoneMat,
    );

    // Snow & Glacier Sector instanced batches
    this.addInstancedBatch('snow_pine_trunks', this.assets.createPineTreeTrunkGeometry(), snowPineTrees, true, woodMat);
    this.addInstancedBatch('snow_pine_canopies', this.assets.createSnowPineCanopyGeometry(), snowPineTrees, true, foliageMat);
    this.addInstancedBatch('glacier_ice_blocks', this.assets.createGlacierIceGeometry(), glacierIceBlocks, true, glacierMat);
    this.addInstancedBatch(
      'snow_rocks',
      this.assets.createRockGeometry(0x9fb5c7, 0xd8ebf7),
      snowRocks,
      false,
      stoneMat,
    );
  }

  /**
   * Injects lightweight Fresnel sky-reflection, shimmering sun/moon specular glints,
   * and organic shoreline foam into Ocean & Freshwater materials (zero extra draw calls).
   */
  private applyFresnelWaterShader(
    mat: THREE.MeshStandardMaterial,
    isFresh: boolean,
  ): THREE.MeshStandardMaterial {
    this.configureWaterShader(mat, isFresh, this.simpleWaterMode);
    return mat;
  }

  private configureWaterShader(
    mat: THREE.MeshStandardMaterial,
    isFresh: boolean,
    simple: boolean,
  ): void {
    if (simple) {
      mat.customProgramCacheKey = () => (isFresh ? 'primal_water_fresh_simple_v1' : 'primal_water_ocean_simple_v1');
      mat.onBeforeCompile = () => {};
      return;
    }

    const sunDirU = this.waterSunDirU;
    const sunColU = this.waterSunColorU;
    const horColU = this.waterHorizonColorU;
    const timeU = this.waterTimeU;
    const freshVal = isFresh ? 1.0 : 0.0;

    mat.customProgramCacheKey = () => (isFresh ? 'primal_water_fresh_v1' : 'primal_water_ocean_v1');
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWaterSunDir = sunDirU;
      shader.uniforms.uWaterSunColor = sunColU;
      shader.uniforms.uWaterHorizonColor = horColU;
      shader.uniforms.uWaterTime = timeU;
      shader.uniforms.uWaterIsFresh = { value: freshVal };

      shader.vertexShader =
        'varying vec3 vWaterWorldPos;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vWaterWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );

      shader.fragmentShader =
        `uniform vec3 uWaterSunDir;
        uniform vec3 uWaterSunColor;
        uniform vec3 uWaterHorizonColor;
        uniform float uWaterTime;
        uniform float uWaterIsFresh;
        varying vec3 vWaterWorldPos;\n` +
        shader.fragmentShader.replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
          {
            vec3 wV = normalize(vViewPosition);
            float wFresnel = pow(1.0 - clamp(dot(normal, wV), 0.0, 1.0), 3.0);
            float reflMix = wFresnel * (uWaterIsFresh > 0.5 ? 0.56 : 0.68);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, uWaterHorizonColor * 1.06, reflMix);
            if (uWaterIsFresh > 0.5) {
              gl_FragColor.a = mix(0.55, 0.92, wFresnel);
            }
            vec3 wSunView = normalize((viewMatrix * vec4(uWaterSunDir, 0.0)).xyz);
            vec3 wHalf = normalize(wSunView + wV);
            float glint = pow(max(dot(normal, wHalf), 0.0), 92.0);
            float shimmer = 0.7 + 0.3 * sin(vWaterWorldPos.x * 1.35 + uWaterTime * 3.1) * cos(vWaterWorldPos.z * 1.25 - uWaterTime * 2.6);
            gl_FragColor.rgb += uWaterSunColor * (glint * shimmer * 0.95);
            if (uWaterIsFresh > 0.5) {
              float foamWave = sin(vWaterWorldPos.x * 0.85 + vWaterWorldPos.z * 0.82 - uWaterTime * 2.0);
              float bankFoam = smoothstep(0.76, 0.97, foamWave) * 0.14 * (1.0 - wFresnel * 0.45);
              gl_FragColor.rgb += vec3(0.92, 0.98, 1.0) * bankFoam;
            }
          }`,
        );
    };
  }

  private addInstancedBatch(
    name: string,
    geometry: THREE.BufferGeometry,
    instances: PropInstanceSpec[],
    castShadow: boolean,
    material: THREE.Material = this.assets.getPropMaterial(),
  ): void {
    this.disposableGeometries.push(geometry);
    if (instances.length === 0) return;

    const mesh = new THREE.InstancedMesh(geometry, material, instances.length);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < instances.length; i++) {
      const spec = instances[i];
      dummy.position.set(spec.x, spec.y, spec.z);
      dummy.rotation.order = 'YXZ';
      dummy.rotation.set(spec.rotX ?? 0, spec.rotY, spec.rotZ ?? 0);
      dummy.scale.setScalar(spec.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      color.setRGB(spec.tint, spec.tint, spec.tint);
      mesh.setColorAt(i, color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }

    this.root.add(mesh);
  }
}
