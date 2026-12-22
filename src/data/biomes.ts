export type BiomeId = 'meadow' | 'pine_forest' | 'crater_desert';

export interface BiomeConfig {
  readonly id: BiomeId;
  readonly name: string;
  readonly zoneIndex: 1 | 2 | 3;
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
] as const;

export const SHORE_SAND_COLOR = 0xd8c38e;
export const RIVERBED_SAND_COLOR = 0xc9b482;
export const RIVERBED_PEBBLE_COLOR = 0x8f8778;
export const SEABED_COLOR = 0x5b7c7d;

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
  return getBiomeByRadius(Math.hypot(x, z));
}
