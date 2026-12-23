export type BiomeId = 'meadow' | 'pine_forest' | 'crater_desert' | 'snow';

export interface BiomeConfig {
  readonly id: BiomeId;
  readonly name: string;
  readonly zoneIndex: 1 | 2 | 3 | 4;
  readonly minRadius: number;
  readonly maxRadius: number;
  readonly accentColor: string;
  readonly groundPrimary: number;
  readonly groundSecondary: number;
  readonly slopeColor: number;
}

export const PLAYABLE_RADIUS = 240;
export const ISLAND_MESH_RADIUS = 286;
export const WATER_LEVEL = 0;
export const FRESH_WATER_LEVEL = 1.15;
export const SPAWN_CLEAR_RADIUS = 12;

/**
 * Northern / Northeast Snow & Glacier sector geometry (r in [115..240], angle centered due North -PI/2).
 * Completely clear of the SE lake & winding river corridor!
 */
export const SNOW_MIN_RADIUS = 115;
export const SNOW_CENTER_ANGLE = -Math.PI / 2; // Due North (-Z)
export const SNOW_HALF_ANGLE = 0.62; // ~71° dramatic glacier wedge

export const BIOMES: readonly BiomeConfig[] = [
  {
    id: 'meadow',
    name: 'Padang Rumput & Danau',
    zoneIndex: 1,
    minRadius: 0,
    maxRadius: 85,
    accentColor: '#67d453',
    groundPrimary: 0x69c44c,
    groundSecondary: 0x86d457,
    slopeColor: 0x5da149,
  },
  {
    id: 'pine_forest',
    name: 'Hutan Pinus & Reruntuhan',
    zoneIndex: 2,
    minRadius: 85,
    maxRadius: 165,
    accentColor: '#3d8c52',
    groundPrimary: 0x35693d,
    groundSecondary: 0x5c4c3b,
    slopeColor: 0x6f685f,
  },
  {
    id: 'crater_desert',
    name: 'Kawah & Gurun Vulkanik',
    zoneIndex: 3,
    minRadius: 165,
    maxRadius: PLAYABLE_RADIUS,
    accentColor: '#d4793b',
    groundPrimary: 0xc98242,
    groundSecondary: 0xa64e32,
    slopeColor: 0x7c3e2c,
  },
  {
    id: 'snow',
    name: 'Puncak Salju & Gletser',
    zoneIndex: 4,
    minRadius: SNOW_MIN_RADIUS,
    maxRadius: PLAYABLE_RADIUS,
    accentColor: '#7dd3fc',
    groundPrimary: 0xe6f2fa,
    groundSecondary: 0xc8e1f0,
    slopeColor: 0x6b8aa3,
  },
] as const;

export const SNOW_BIOME: BiomeConfig = BIOMES[3];

export const SHORE_SAND_COLOR = 0xd8c38e;
export const RIVERBED_SAND_COLOR = 0xc9b482;
export const RIVERBED_PEBBLE_COLOR = 0x8f8778;
export const SEABED_COLOR = 0x5b7c7d;
export const FROZEN_ICE_COLOR = 0x9bdbf5;

function smoothstepBiome(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Returns smooth [0..1] blend factor for the northern Snow & Glacier sector.
 * Smoothly feathers along both radial boundary (~108..126u) and angular borders so
 * snow melts naturally into Zone 2 pine forests and Zone 3 volcanic slopes.
 */
export function getSnowSectorWeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r < SNOW_MIN_RADIUS - 16) return 0;

  const angle = Math.atan2(z, x);
  let diff = angle - SNOW_CENTER_ANGLE;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const absDiff = Math.abs(diff);

  if (absDiff > SNOW_HALF_ANGLE + 0.18) return 0;

  const radialMask = smoothstepBiome(SNOW_MIN_RADIUS - 12, SNOW_MIN_RADIUS + 14, r);
  const angularMask = 1 - smoothstepBiome(SNOW_HALF_ANGLE - 0.14, SNOW_HALF_ANGLE + 0.14, absDiff);
  return radialMask * angularMask;
}

export function isInSnowBiome(x: number, z: number): boolean {
  return getSnowSectorWeight(x, z) >= 0.48;
}

export function getBiomeByRadius(radius: number): BiomeConfig {
  if (radius < BIOMES[0].maxRadius) {
    return BIOMES[0];
  }
  if (radius < BIOMES[1].maxRadius) {
    return BIOMES[1];
  }
  return BIOMES[2];
}

export function getBiomeAt(x: number, z: number): BiomeConfig {
  if (isInSnowBiome(x, z)) {
    return SNOW_BIOME;
  }
  return getBiomeByRadius(Math.hypot(x, z));
}
