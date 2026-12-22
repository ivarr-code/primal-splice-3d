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

export const PLAYABLE_RADIUS = 125;
export const ISLAND_MESH_RADIUS = 154;
export const WATER_LEVEL = 0;
export const SPAWN_CLEAR_RADIUS = 10;

export const BIOMES: readonly BiomeConfig[] = [
  {
    id: 'meadow',
    name: 'Padang Rumput Awal',
    zoneIndex: 1,
    minRadius: 0,
    maxRadius: 45,
    accentColor: '#67d453',
    groundPrimary: 0x69c44c,
    groundSecondary: 0x86d457,
    slopeColor: 0x5da149,
  },
  {
    id: 'pine_forest',
    name: 'Hutan Pinus & Berbatu',
    zoneIndex: 2,
    minRadius: 45,
    maxRadius: 90,
    accentColor: '#3d8c52',
    groundPrimary: 0x35693d,
    groundSecondary: 0x5c4c3b,
    slopeColor: 0x6f685f,
  },
  {
    id: 'crater_desert',
    name: 'Kawah & Gurun Kering',
    zoneIndex: 3,
    minRadius: 90,
    maxRadius: PLAYABLE_RADIUS,
    accentColor: '#d4793b',
    groundPrimary: 0xc98242,
    groundSecondary: 0xa64e32,
    slopeColor: 0x7c3e2c,
  },
] as const;

export const SHORE_SAND_COLOR = 0xd8c38e;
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
