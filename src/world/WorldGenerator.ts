import * as THREE from 'three';
import {
  BIOMES,
  ISLAND_MESH_RADIUS,
  PLAYABLE_RADIUS,
  SEABED_COLOR,
  SHORE_SAND_COLOR,
  SPAWN_CLEAR_RADIUS,
  WATER_LEVEL,
} from '../data/biomes';
import type { AssetFactory } from '../core/AssetFactory';
import type { CollisionRegistry } from './CollisionRegistry';
import { fbm2D, getHeight, getTerrainSlope } from './TerrainHeight';

interface PropInstanceSpec {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  tint: number;
}

interface WaterState {
  mesh: THREE.Mesh;
  baseY: Float32Array;
  baseX: Float32Array;
  baseZ: Float32Array;
}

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
 * Generates the concentric low-poly island terrain, animated ocean water,
 * and instanced biome props grounded accurately on getHeight(x, z).
 */
export class WorldGenerator {
  private readonly root = new THREE.Group();
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private waterState: WaterState | null = null;
  private waterTick = 0;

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

    this.populateBiomeProps();

    scene.add(this.root);
    return this.root;
  }

  update(dt: number, elapsed: number): void {
    if (!this.waterState) return;

    // Throttle wave vertex updates slightly to ~30 Hz for smooth motion with low CPU cost
    this.waterTick += dt;
    if (this.waterTick < 1 / 30) return;
    this.waterTick = 0;

    const { mesh, baseX, baseY, baseZ } = this.waterState;
    const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const count = posAttr.count;

    for (let i = 0; i < count; i++) {
      const x = baseX[i];
      const z = baseZ[i];
      const wave =
        Math.sin(x * 0.055 + elapsed * 1.35) * 0.16 +
        Math.cos(z * 0.048 - elapsed * 1.1) * 0.14 +
        Math.sin((x + z) * 0.03 + elapsed * 0.85) * 0.08;
      posAttr.setY(i, baseY[i] + wave);
    }

    posAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }

  dispose(): void {
    for (const g of this.disposableGeometries) {
      g.dispose();
    }
    for (const m of this.disposableMaterials) {
      m.dispose();
    }
    this.disposableGeometries.length = 0;
    this.disposableMaterials.length = 0;
  }

  private buildTerrainMesh(): THREE.Mesh {
    const gridResolution = 148;
    const diameter = ISLAND_MESH_RADIUS * 2;
    const step = diameter / gridResolution;

    // Precompute grid heights & circular mask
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

        // Clamp rim vertices cleanly to the circular boundary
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

    const colorA = new THREE.Color();
    const colorB = new THREE.Color();
    const colorC = new THREE.Color();
    const faceColor = new THREE.Color();
    const sandColor = new THREE.Color(SHORE_SAND_COLOR);
    const seabedColor = new THREE.Color(SEABED_COLOR);

    const pushTriangle = (i0: number, i1: number, i2: number): void => {
      if (!inside[i0] && !inside[i1] && !inside[i2]) return;

      const x0 = gridX[i0], y0 = gridY[i0], z0 = gridZ[i0];
      const x1 = gridX[i1], y1 = gridY[i1], z1 = gridZ[i1];
      const x2 = gridX[i2], y2 = gridY[i2], z2 = gridZ[i2];

      positions.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);

      // Compute stylized flat-facet color at triangle centroid
      const cx = (x0 + x1 + x2) / 3;
      const cy = (y0 + y1 + y2) / 3;
      const cz = (z0 + z1 + z2) / 3;
      const r = Math.hypot(cx, cz);

      const nVal = fbm2D(cx * 0.075, cz * 0.075, 2) * 0.5 + 0.5;
      const slope = getTerrainSlope(cx, cz);

      // Biome 1 -> Biome 2 -> Biome 3 smooth band blends
      const t12 = smoothstep(41, 49, r + (nVal - 0.5) * 4.5);
      const t23 = smoothstep(86, 94, r + (nVal - 0.5) * 4.5);

      // Zone 1 color
      colorA
        .setHex(BIOMES[0].groundPrimary)
        .lerp(colorC.setHex(BIOMES[0].groundSecondary), nVal * 0.65);
      if (slope > 0.14) {
        colorA.lerp(colorC.setHex(BIOMES[0].slopeColor), smoothstep(0.14, 0.35, slope));
      }

      // Zone 2 color
      colorB
        .setHex(BIOMES[1].groundPrimary)
        .lerp(colorC.setHex(BIOMES[1].groundSecondary), smoothstep(0.32, 0.72, nVal));
      if (slope > 0.12) {
        colorB.lerp(colorC.setHex(BIOMES[1].slopeColor), smoothstep(0.12, 0.34, slope));
      }

      faceColor.copy(colorA).lerp(colorB, t12);

      // Zone 3 color
      colorA
        .setHex(BIOMES[2].groundPrimary)
        .lerp(colorC.setHex(BIOMES[2].groundSecondary), smoothstep(0.28, 0.74, nVal));
      if (slope > 0.11) {
        colorA.lerp(colorC.setHex(BIOMES[2].slopeColor), smoothstep(0.11, 0.32, slope));
      }

      faceColor.lerp(colorA, t23);

      // Shoreline sand & submerged seabed tint
      if (cy < 1.35) {
        const sandFactor = smoothstep(1.35, 0.15, cy);
        faceColor.lerp(sandColor, sandFactor * 0.85);
      }
      if (cy < -0.15) {
        const deepFactor = smoothstep(-0.15, -3.5, cy);
        faceColor.lerp(seabedColor, deepFactor * 0.9);
      }

      // Slight facet brightness jitter for crisp low-poly look
      const facetShift = 0.955 + ((Math.abs(Math.sin(cx * 12.9898 + cz * 78.233)) * 43758.5453) % 1) * 0.09;
      faceColor.multiplyScalar(facetShift);

      colors.push(
        faceColor.r, faceColor.g, faceColor.b,
        faceColor.r, faceColor.g, faceColor.b,
        faceColor.r, faceColor.g, faceColor.b,
      );
    };

    for (let iz = 0; iz < gridResolution; iz++) {
      for (let ix = 0; ix < gridResolution; ix++) {
        const i00 = iz * stride + ix;
        const i10 = i00 + 1;
        const i01 = i00 + stride;
        const i11 = i01 + 1;

        // Alternate diagonal direction for natural low-poly triangulation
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
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.92,
      metalness: 0.02,
    });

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

    // Animated water surface plane (radial rings give dense detail near the island and wide horizon)
    const waterGeom = new THREE.RingGeometry(116, 480, 72, 22);
    waterGeom.rotateX(-Math.PI / 2);

    const posAttr = waterGeom.getAttribute('position') as THREE.BufferAttribute;
    const baseX = new Float32Array(posAttr.count);
    const baseY = new Float32Array(posAttr.count);
    const baseZ = new Float32Array(posAttr.count);

    for (let i = 0; i < posAttr.count; i++) {
      baseX[i] = posAttr.getX(i);
      baseY[i] = WATER_LEVEL;
      baseZ[i] = posAttr.getZ(i);
      posAttr.setY(i, WATER_LEVEL);
    }

    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x2299bf,
      flatShading: true,
      roughness: 0.24,
      metalness: 0.14,
      transparent: true,
      opacity: 0.86,
    });

    const waterMesh = new THREE.Mesh(waterGeom, waterMat);
    waterMesh.receiveShadow = true;
    group.add(waterMesh);

    this.waterState = {
      mesh: waterMesh,
      baseX,
      baseY,
      baseZ,
    };

    // Deep seabed plane so water has lush depth out to the fog horizon
    const seabedGeom = new THREE.CircleGeometry(480, 48);
    seabedGeom.rotateX(-Math.PI / 2);
    const seabedMat = new THREE.MeshBasicMaterial({ color: 0x114f6e });
    const seabedMesh = new THREE.Mesh(seabedGeom, seabedMat);
    seabedMesh.position.y = -6.2;
    group.add(seabedMesh);

    this.disposableGeometries.push(waterGeom, seabedGeom);
    this.disposableMaterials.push(waterMat, seabedMat);
    return group;
  }

  private populateBiomeProps(): void {
    const rng = createSeededRng(20260418);

    const meadowTrees: PropInstanceSpec[] = [];
    const meadowRocks: PropInstanceSpec[] = [];
    const meadowBushes: PropInstanceSpec[] = [];

    const pineTrees: PropInstanceSpec[] = [];
    const forestRocks: PropInstanceSpec[] = [];
    const forestBushes: PropInstanceSpec[] = [];

    const dryTrees: PropInstanceSpec[] = [];
    const craterSpires: PropInstanceSpec[] = [];
    const desertRocks: PropInstanceSpec[] = [];
    const desertBushes: PropInstanceSpec[] = [];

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
      const maxAttempts = count * 14;

      while (targetList.length < count && attempts < maxAttempts) {
        attempts++;
        const angle = rng() * Math.PI * 2;
        const r = Math.sqrt(minRSq + rng() * (maxRSq - minRSq));
        const x = Math.cos(angle) * r;
        const z = Math.sin(angle) * r;

        if (r < SPAWN_CLEAR_RADIUS) continue;

        const y = getHeight(x, z);
        if (y < 0.75) continue;

        const slope = getTerrainSlope(x, z);
        if (slope > maxSlope) continue;

        const scale = scaleMin + rng() * (scaleMax - scaleMin);
        const scaledColRadius = colliderRadius * scale;
        const checkRadius = Math.max(scaledColRadius, footprintRadius * scale);

        if (colliderRadius > 0) {
          if (this.collisions.hasOverlap(x, z, checkRadius, 1.0)) continue;
          this.collisions.registerCircle(x, z, scaledColRadius, tag);
        } else {
          // Keep decorative bushes out of solid tree trunks/rocks
          if (this.collisions.hasOverlap(x, z, checkRadius, 0.25)) continue;
        }

        // Grounding check across prop footprint so bases never float on slopes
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

    // Zone 1 (0–45): Padang Rumput Awal
    sampleBand(meadowTrees, 58, 11, 44, 0.85, 1.35, 0.48, 0.8, 0.06, 0.26, 'meadow_tree');
    sampleBand(meadowRocks, 34, 11, 44, 0.7, 1.35, 0.95, 1.05, 0.12, 0.34, 'meadow_rock');
    sampleBand(meadowBushes, 78, 9, 44, 0.65, 1.25, 0, 0.6, 0.06, 0.32, 'meadow_bush');

    // Zone 2 (45–90): Hutan Pinus & Dataran Berbatu
    sampleBand(pineTrees, 145, 45, 89, 0.9, 1.5, 0.45, 0.75, 0.07, 0.3, 'pine_tree');
    sampleBand(forestRocks, 82, 45, 89, 0.8, 1.6, 1.0, 1.15, 0.14, 0.4, 'forest_rock');
    sampleBand(forestBushes, 92, 45, 89, 0.7, 1.3, 0, 0.65, 0.06, 0.36, 'forest_bush');

    // Zone 3 (90–125): Kawah & Gurun Kering
    sampleBand(craterSpires, 66, 90, 121, 0.85, 1.65, 1.05, 1.15, 0.16, 0.45, 'crater_spire');
    sampleBand(desertRocks, 76, 90, 122, 0.75, 1.5, 0.95, 1.05, 0.14, 0.42, 'desert_rock');
    sampleBand(dryTrees, 56, 90, 121, 0.85, 1.4, 0.44, 0.7, 0.06, 0.32, 'dry_tree');
    sampleBand(desertBushes, 64, 90, PLAYABLE_RADIUS - 3, 0.6, 1.15, 0, 0.55, 0.05, 0.38, 'desert_bush');

    // Create InstancedMesh batches (only 10 draw calls for all 750+ props!)
    this.addInstancedBatch('meadow_trees', this.assets.createMeadowTreeGeometry(), meadowTrees, true);
    this.addInstancedBatch(
      'meadow_rocks',
      this.assets.createRockGeometry(0x8a9196, 0xa2a8ad),
      meadowRocks,
      true,
    );
    this.addInstancedBatch(
      'meadow_bushes',
      this.assets.createBushGeometry(0x49a83e, 0x73cc4e),
      meadowBushes,
      false,
    );

    this.addInstancedBatch('pine_trees', this.assets.createPineTreeGeometry(), pineTrees, true);
    this.addInstancedBatch(
      'forest_rocks',
      this.assets.createRockGeometry(0x6d6861, 0x847e75),
      forestRocks,
      true,
    );
    this.addInstancedBatch(
      'forest_bushes',
      this.assets.createBushGeometry(0x2d693c, 0x45854b),
      forestBushes,
      false,
    );

    this.addInstancedBatch('crater_spires', this.assets.createCraterSpireGeometry(), craterSpires, true);
    this.addInstancedBatch(
      'desert_rocks',
      this.assets.createRockGeometry(0x9a5638, 0xb87046),
      desertRocks,
      true,
    );
    this.addInstancedBatch('dry_trees', this.assets.createDryTreeGeometry(), dryTrees, true);
    this.addInstancedBatch(
      'desert_bushes',
      this.assets.createBushGeometry(0x9c8244, 0xb89a54),
      desertBushes,
      false,
    );
  }

  private addInstancedBatch(
    name: string,
    geometry: THREE.BufferGeometry,
    instances: PropInstanceSpec[],
    castShadow: boolean,
  ): void {
    this.disposableGeometries.push(geometry);
    if (instances.length === 0) return;

    const mesh = new THREE.InstancedMesh(geometry, this.assets.getPropMaterial(), instances.length);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < instances.length; i++) {
      const spec = instances[i];
      dummy.position.set(spec.x, spec.y, spec.z);
      dummy.rotation.set(0, spec.rotY, 0);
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
