import * as THREE from 'three';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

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

/**
 * Deterministic terrain elevation function for Primal Splice's concentric island.
 * - Center (0..45): gentle meadow with flat spawn glade near (0, 0).
 * - Middle (45..90): rolling pine foothills and rocky ridges.
 * - Outer (90..125): crater rims and arid hills that taper smoothly to the shoreline.
 * - Beyond ~129: slopes cleanly below WATER_LEVEL (0) into the ocean bed.
 */
export function getHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);

  // Subtle organic coastline wobble so the island shore feels natural
  const angle = Math.atan2(z, x);
  const coastWobble =
    Math.sin(angle * 5 + 0.7) * 1.15 +
    Math.cos(angle * 9 - 1.2) * 0.65 +
    fbm2D(x * 0.03, z * 0.03, 2) * 1.1;
  const effectiveR = r + coastWobble * smoothstep(95, 130, r);

  // Smooth spawn glade flattening near origin (0, 0)
  const spawnCalm = smoothstep(5, 18, r);

  // Zone weight masks
  const zone2Weight = smoothstep(38, 54, r);
  const zone3Weight = smoothstep(82, 98, r);

  // Inland attenuation so hills taper cleanly toward the coastal shelf
  const inlandMask = 1 - smoothstep(111, 125.5, effectiveR);

  // Base elevation shelf: stays safely above water inside PLAYABLE_RADIUS (125)
  const coastalShelf = 2.15 * (1 - smoothstep(123.5, 131.5, effectiveR));
  const seabedDrop = -5.8 * smoothstep(128.5, 149, effectiveR);

  // Biome-specific undulating relief
  const meadowNoise = fbm2D(x * 0.028, z * 0.028, 3);
  const forestNoise = fbm2D(x * 0.036 + 11.4, z * 0.036 - 8.2, 4);
  const ridgeRaw = 1 - Math.abs(fbm2D(x * 0.042 - 5.1, z * 0.042 + 9.3, 3));
  const craterRidge = Math.pow(ridgeRaw, 2.2);

  // Zone 1 gentle meadow undulation
  const meadowHeight = (meadowNoise * 0.9 + 0.35) * spawnCalm;

  // Zone 2 foothills & rocky elevations
  const forestHeight = (forestNoise * 2.5 + 1.85) * zone2Weight;

  // Zone 3 crater rim band around r ~ 98..112 with localized crater dips
  const rimBand = Math.sin(smoothstep(86, 120, r) * Math.PI);
  const craterDip = Math.max(0, fbm2D(x * 0.055 + 23.1, z * 0.055 + 4.7, 2)) * 2.1;
  const desertHeight = (rimBand * (2.6 + craterRidge * 3.4) - craterDip * 0.85) * zone3Weight;

  const relief = (meadowHeight + forestHeight + desertHeight) * inlandMask;

  return coastalShelf + seabedDrop + relief;
}

/** Approximates the terrain surface normal at (x, z) using central differences. */
export function getTerrainNormal(x: number, z: number, target = new THREE.Vector3()): THREE.Vector3 {
  const eps = 0.6;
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
