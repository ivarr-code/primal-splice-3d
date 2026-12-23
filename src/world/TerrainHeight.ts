import * as THREE from 'three';
import { FRESH_WATER_LEVEL, getSnowSectorWeight, WATER_LEVEL } from '../data/biomes';

export interface RiverSamplePoint {
  readonly x: number;
  readonly z: number;
  readonly halfWidth: number;
}

export const LAKE_CENTER_X = 36;
export const LAKE_CENTER_Z = -30;
export const LAKE_BASE_RADIUS = 27.5;

/** Frozen glacial ice pond inside the Northern Snow sector (slippery surface for non-Arctic builds). */
export const FROZEN_POND_CENTER_X = -10;
export const FROZEN_POND_CENTER_Z = -152;
export const FROZEN_POND_RADIUS = 23.5;
export const FROZEN_POND_SURFACE_Y = 5.65;

/** 3 Ancient Warm Campfires / Thermal Geysers positioned safely inside the Snow & Glacier sector. */
export const SNOW_CAMPFIRES: ReadonlyArray<{ readonly x: number; readonly z: number }> = [
  { x: 64, z: -152 },  // Near North Frost Ruin border
  { x: -46, z: -136 }, // Western glacier trailhead
  { x: 18, z: -182 },  // High glacier ridge shelter near Frost Mammoth territory
];

const RIVER_CONTROL_POINTS: ReadonlyArray<[number, number, number]> = [
  // [x, z, halfWidth]
  [36, -30, 12.0], // Inside lake center
  [54, -18, 7.6],  // Lake outlet
  [68, 4, 6.8],    // Zone 1 gentle curve
  [60, 36, 6.5],   // Zone 1 meander
  [78, 70, 6.8],   // Crossing Zone 1 -> Zone 2
  [112, 86, 7.0],  // Zone 2 pine forest bend
  [136, 118, 7.2], // Deep Zone 2 ruins valley
  [168, 134, 7.6], // Entering Zone 3 canyon
  [196, 148, 8.8], // Estuary mouth near shoreline (r ~ 245)
  [222, 162, 11.5], // Ocean outflow (r ~ 275)
];

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** Precomputed smooth centerline polyline for the winding river (shared by terrain, water mesh, & minimap). */
function buildRiverPolyline(): readonly RiverSamplePoint[] {
  const pts: RiverSamplePoint[] = [];
  const n = RIVER_CONTROL_POINTS.length;
  const subSteps = 5;

  for (let i = 0; i < n - 1; i++) {
    const p0 = RIVER_CONTROL_POINTS[Math.max(0, i - 1)];
    const p1 = RIVER_CONTROL_POINTS[i];
    const p2 = RIVER_CONTROL_POINTS[i + 1];
    const p3 = RIVER_CONTROL_POINTS[Math.min(n - 1, i + 2)];

    const steps = i === n - 2 ? subSteps : subSteps - 1;
    for (let s = 0; s <= steps; s++) {
      if (i > 0 && s === 0) continue;
      const t = s / subSteps;
      pts.push({
        x: catmullRom(p0[0], p1[0], p2[0], p3[0], t),
        z: catmullRom(p0[1], p1[1], p2[1], p3[1], t),
        halfWidth: p1[2] + (p2[2] - p1[2]) * t,
      });
    }
  }
  return pts;
}

const RIVER_POLYLINE: readonly RiverSamplePoint[] = buildRiverPolyline();

// Precompute bounding box of lake + river corridor for ultra-fast early-out in getHeight()
const WATER_BBOX_MIN_X = -8;
const WATER_BBOX_MAX_X = 246;
const WATER_BBOX_MIN_Z = -76;
const WATER_BBOX_MAX_Z = 186;

function hash2D(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

/** Smooth deterministic 2D value noise returning [0, 1]. */
export function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** Deterministic multi-octave fractal noise returning approximately [-1, 1]. */
export function fbm2D(x: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;

  for (let i = 0; i < octaves; i++) {
    sum += (valueNoise2D(x * freq + i * 31.7, z * freq - i * 17.3) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }

  return sum / norm;
}

/** Exposes the deterministic river centerline samples for WorldGenerator & Mini-Map rendering. */
export function getRiverPolyline(): readonly RiverSamplePoint[] {
  return RIVER_POLYLINE;
}

/** Returns the natural organic lake radius along angle theta (radians). */
export function getLakeRadiusAtAngle(theta: number): number {
  return (
    LAKE_BASE_RADIUS +
    Math.sin(theta * 3 + 0.6) * 2.8 +
    Math.cos(theta * 5 - 1.1) * 1.6 +
    Math.sin(theta * 2 - 0.4) * 1.4
  );
}

/** Organic radius of the frozen glacial ice pond at angle theta. */
export function getFrozenPondRadiusAtAngle(theta: number): number {
  return (
    FROZEN_POND_RADIUS +
    Math.sin(theta * 3 - 0.4) * 2.4 +
    Math.cos(theta * 5 + 0.9) * 1.3
  );
}

/** Signed distance to the frozen pond rim (< 0 inside ice sheet, > 0 outside). */
export function getFrozenPondSignedDistance(x: number, z: number): number {
  const dx = x - FROZEN_POND_CENTER_X;
  const dz = z - FROZEN_POND_CENTER_Z;
  const dist = Math.hypot(dx, dz);
  if (dist > FROZEN_POND_RADIUS + 18) return dist - FROZEN_POND_RADIUS;
  const theta = Math.atan2(dz, dx);
  return dist - getFrozenPondRadiusAtAngle(theta);
}

export function isOnFrozenIce(x: number, z: number): boolean {
  return getFrozenPondSignedDistance(x, z) < -0.5;
}

export function isNearWarmHeatSource(x: number, z: number, radius = 10.5): boolean {
  const rSq = radius * radius;
  for (let i = 0; i < SNOW_CAMPFIRES.length; i++) {
    const cf = SNOW_CAMPFIRES[i];
    const dx = x - cf.x;
    const dz = z - cf.z;
    if (dx * dx + dz * dz <= rSq) return true;
  }
  return false;
}

/**
 * Returns the freshwater surface elevation for the lake & river.
 * Inland (r <= 212) this is flat at FRESH_WATER_LEVEL; near the river mouth (212..246)
 * it smoothly grades down to ocean WATER_LEVEL (0) so there is never a floating water seam.
 */
export function getFreshWaterLevel(): number {
  return FRESH_WATER_LEVEL;
}

export function getFreshWaterSurfaceY(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const estuaryBlend = smoothstep(210, 246, r);
  return FRESH_WATER_LEVEL * (1 - estuaryBlend) + WATER_LEVEL * estuaryBlend;
}

interface WaterFieldSample {
  /** Signed distance to water edge in world units (< 0 inside water, > 0 on dry bank). */
  signedDist: number;
  /** Target bed depth below water surface at this point (0 on bank, up to ~0.95 in lake center). */
  targetDepth: number;
  /** True when inside the freshwater basin/river influence corridor. */
  inInfluence: boolean;
}

function sampleFreshWaterField(x: number, z: number): WaterFieldSample {
  if (
    x < WATER_BBOX_MIN_X ||
    x > WATER_BBOX_MAX_X ||
    z < WATER_BBOX_MIN_Z ||
    z > WATER_BBOX_MAX_Z
  ) {
    return { signedDist: 999, targetDepth: 0, inInfluence: false };
  }

  // 1. Natural lake basin centered around (36, -30)
  const ldx = x - LAKE_CENTER_X;
  const ldz = z - LAKE_CENTER_Z;
  const lakeDist = Math.hypot(ldx, ldz);
  const lakeAngle = Math.atan2(ldz, ldx);
  const lakeRad = getLakeRadiusAtAngle(lakeAngle);
  const lakeSigned = lakeDist - lakeRad;

  let bestSigned = lakeSigned;
  let targetDepth = 0;

  if (lakeSigned < 0) {
    const t = Math.min(1, -lakeSigned / lakeRad);
    // Gentle sandy shore grading down to ~0.92 unit crystal-clear shallow lakebed
    targetDepth = 0.14 + Math.pow(t, 0.7) * 0.8;
  }

  // 2. Winding river segments from lake outlet to ocean mouth
  let bestRiverSigned = 999;
  let bestRiverHalfW = 7.0;

  for (let i = 0; i < RIVER_POLYLINE.length - 1; i++) {
    const a = RIVER_POLYLINE[i];
    const b = RIVER_POLYLINE[i + 1];

    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const abLenSq = abx * abx + abz * abz;
    let t = 0;
    if (abLenSq > 1e-5) {
      t = Math.max(0, Math.min(1, ((x - a.x) * abx + (z - a.z) * abz) / abLenSq));
    }

    const px = a.x + abx * t;
    const pz = a.z + abz * t;
    const halfW = a.halfWidth + (b.halfWidth - a.halfWidth) * t;
    const dist = Math.hypot(x - px, z - pz);
    const signed = dist - halfW;

    if (signed < bestRiverSigned) {
      bestRiverSigned = signed;
      bestRiverHalfW = halfW;
    }
  }

  if (bestRiverSigned < bestSigned) {
    bestSigned = bestRiverSigned;
  }

  if (bestRiverSigned < 0) {
    const rt = Math.min(1, -bestRiverSigned / Math.max(1, bestRiverHalfW));
    // Shallow fordable river depth: ~0.2 near shore up to ~0.78 along center channel
    const riverDepth = 0.12 + Math.pow(rt, 0.72) * 0.68;
    if (riverDepth > targetDepth) {
      targetDepth = riverDepth;
    }
  }

  return {
    signedDist: bestSigned,
    targetDepth,
    inInfluence: bestSigned < 15.0,
  };
}

/**
 * Returns the distance to the nearest freshwater shoreline bank (< 0 inside lake/river,
 * > 0 on surrounding dry banks). Useful for placing reeds, river stones, and excluding trees/ruins.
 */
export function getFreshWaterSignedDistance(x: number, z: number): number {
  return sampleFreshWaterField(x, z).signedDist;
}

/**
 * Base dryland terrain elevation before freshwater lake & river carving.
 * - Zone 1 (0..85): expansive gentle meadow & flat spawn glade around (0, 0)
 * - Zone 2 (85..165): rolling pine highlands & ruin plateaus
 * - Zone 3 (165..240): volcanic crater rim, arid ridges & rocky cliffs tapering to sea
 */
function getBaseLandHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);

  // Subtle organic coastline wobble so the island shore feels natural
  const angle = Math.atan2(z, x);
  const coastWobble =
    Math.sin(angle * 5 + 0.7) * 2.4 +
    Math.cos(angle * 9 - 1.2) * 1.4 +
    fbm2D(x * 0.018, z * 0.018, 2) * 2.2;
  const effectiveR = r + coastWobble * smoothstep(185, 248, r);

  // Smooth spawn glade flattening near origin (0, 0)
  const spawnCalm = smoothstep(8, 26, r);

  // Zone weight masks matching 0-85 / 85-165 / 165-240
  const zone2Weight = smoothstep(72, 102, r);
  const zone3Weight = smoothstep(152, 182, r);

  // Inland attenuation so hills taper cleanly toward the coastal shelf
  const inlandMask = 1 - smoothstep(214, 240, effectiveR);

  // Base elevation shelf: stays comfortably above freshwater & sea inside PLAYABLE_RADIUS (240)
  const coastalShelf = 2.35 * (1 - smoothstep(236, 250, effectiveR));
  const seabedDrop = -6.8 * smoothstep(245, 282, effectiveR);

  // Biome-specific undulating relief
  const meadowNoise = fbm2D(x * 0.018, z * 0.018, 3);
  const forestNoise = fbm2D(x * 0.022 + 11.4, z * 0.022 - 8.2, 4);
  const ridgeRaw = 1 - Math.abs(fbm2D(x * 0.025 - 5.1, z * 0.025 + 9.3, 3));
  const craterRidge = Math.pow(ridgeRaw, 2.1);

  // Zone 1 gentle meadow undulation
  const meadowHeight = (meadowNoise * 1.05 + 0.45) * spawnCalm;

  // Zone 2 pine hills & ruin terraces
  const forestHeight = (forestNoise * 3.1 + 2.2) * zone2Weight;

  // Zone 3 volcanic crater rim & rocky plateaus
  const rimBand = Math.sin(smoothstep(158, 232, r) * Math.PI);
  const craterDip = Math.max(0, fbm2D(x * 0.032 + 23.1, z * 0.032 + 4.7, 2)) * 2.8;
  const desertHeight = (rimBand * (3.4 + craterRidge * 4.6) - craterDip * 0.95) * zone3Weight;

  const relief = (meadowHeight + forestHeight + desertHeight) * inlandMask;
  const snowLift = getSnowSectorWeight(x, z) * 2.2 * inlandMask;
  let finalH = coastalShelf + seabedDrop + relief + snowLift;

  // Gently flatten the glacial basin around the frozen ice pond so the ice sheet sits flush
  const pondSigned = getFrozenPondSignedDistance(x, z);
  if (pondSigned < 12) {
    const pondMask = 1 - smoothstep(-1.5, 12, pondSigned);
    const targetY = pondSigned < 0 ? FROZEN_POND_SURFACE_Y - 0.08 : FROZEN_POND_SURFACE_Y + 0.25;
    finalH = finalH + (targetY - finalH) * pondMask * 0.92;
  }
  return finalH;
}

/**
 * Deterministic terrain elevation function for Primal Splice's expanded 240-unit island,
 * including the carved natural lake basin and winding shallow river channel.
 */
export function getHeight(x: number, z: number): number {
  const baseH = getBaseLandHeight(x, z);
  const water = sampleFreshWaterField(x, z);

  if (!water.inInfluence) {
    return baseH;
  }

  const surfaceY = getFreshWaterSurfaceY(x, z);

  // Gentle sandy/pebbly bank slope outside water edge (0..14 units from shoreline)
  if (water.signedDist >= 0) {
    const bankBlend = 1 - smoothstep(0, 14.0, water.signedDist);
    // Pull tall hills down gracefully into approachable riverbanks near surfaceY + 0.35
    const bankTarget = Math.min(baseH, surfaceY + 0.22 + (water.signedDist / 14.0) * 1.45);
    return baseH + (bankTarget - baseH) * bankBlend * 0.92;
  }

  // Inside the lake or river channel: carve smoothly to shallow bed (0.2..0.95 below surface)
  const bedJitter = fbm2D(x * 0.09, z * 0.09, 2) * 0.08;
  const targetBedY = surfaceY - water.targetDepth + bedJitter;
  // Blend seamlessly right at the waterline (signedDist from 0 down to -2.4)
  const carveMask = smoothstep(0, -2.4, water.signedDist);
  const shoreLevel = Math.min(baseH, surfaceY + 0.22);
  const carved = shoreLevel + (targetBedY - shoreLevel) * carveMask;

  return Math.min(baseH, carved);
}

/**
 * Returns shallow freshwater depth at (x, z):
 * - 0 on dry land
 * - ~0.15..1.0 units inside the lake and winding shallow river
 */
export function getWaterDepth(x: number, z: number): number {
  const water = sampleFreshWaterField(x, z);
  if (water.signedDist >= 1.2) return 0;

  const surfaceY = getFreshWaterSurfaceY(x, z);
  const groundY = getHeight(x, z);
  const depth = surfaceY - groundY;
  return depth > 0.02 ? Math.min(1.05, depth) : 0;
}

/** Approximates the terrain surface normal at (x, z) using central differences. */
export function getTerrainNormal(x: number, z: number, target = new THREE.Vector3()): THREE.Vector3 {
  const eps = 0.7;
  const hL = getHeight(x - eps, z);
  const hR = getHeight(x + eps, z);
  const hD = getHeight(x, z - eps);
  const hU = getHeight(x, z + eps);

  target.set(hL - hR, 2 * eps, hD - hU).normalize();
  return target;
}

/** Returns slope factor in [0, 1] where 0 is perfectly flat and 1 is vertical. */
export function getTerrainSlope(x: number, z: number): number {
  const normal = getTerrainNormal(x, z);
  return 1 - Math.max(0, Math.min(1, normal.y));
}
