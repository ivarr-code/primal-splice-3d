import type { SocketName } from '../core/AssetFactory';

export type AnimalId =
  | 'rabbit'
  | 'deer'
  | 'wolf'
  | 'turtle'
  | 'eagle'
  | 'bear'
  | 'scorpion';

export type AnimalBehavior = 'flee' | 'retaliate' | 'aggressive';

export interface AnimalStatBonuses {
  readonly maxHpFlat?: number;
  readonly attackPct?: number;
  readonly speedPct?: number;
  readonly armorPct?: number;
  readonly critChance?: number;
}

export interface AnimalSkillDef {
  readonly id: AnimalId;
  readonly name: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly cooldown: number;
}

export interface AnimalData {
  readonly id: AnimalId;
  readonly name: string;
  readonly tier: 1 | 2 | 3;
  readonly biomeZone: 1 | 2 | 3;
  readonly behavior: AnimalBehavior;
  readonly socket: SocketName;
  readonly maxHp: number;
  readonly attack: number;
  readonly speed: number;
  readonly detectRadius: number;
  readonly attackRange: number;
  readonly attackCooldown: number;
  readonly collisionRadius: number;
  readonly color: number;
  readonly accentColor: number;
  readonly xpReward: number;
  readonly spawnMinRadius: number;
  readonly spawnMaxRadius: number;
  readonly populationTarget: number;
  readonly hoverHeight: number;
  readonly powerValue: number;
  readonly synergyTags: readonly string[];
  readonly statBonuses: AnimalStatBonuses;
  readonly statSummary: string;
  readonly skillName: string;
  readonly skill: AnimalSkillDef;
  readonly iconCode: string;
}

export type SynergyId =
  | 'sky_hunter'
  | 'armored_juggernaut'
  | 'venom_stalker'
  | 'apex_chimera';

export interface SynergyDef {
  readonly id: SynergyId;
  readonly name: string;
  readonly description: string;
  readonly accentColor: string;
  readonly powerBonus: number;
  readonly check: (activeIds: ReadonlySet<AnimalId>, totalCount: number) => boolean;
}

export const ANIMALS: readonly AnimalData[] = [
  {
    id: 'rabbit',
    name: 'Kelinci',
    tier: 1,
    biomeZone: 1,
    behavior: 'flee',
    socket: 'socket_body',
    maxHp: 30,
    attack: 4,
    speed: 9.8,
    detectRadius: 11,
    attackRange: 1.5,
    attackCooldown: 1.5,
    collisionRadius: 0.42,
    color: 0xd9c5a9,
    accentColor: 0xf4ede2,
    xpReward: 12,
    spawnMinRadius: 14,
    spawnMaxRadius: 43,
    populationTarget: 6,
    hoverHeight: 0,
    powerValue: 120,
    synergyTags: ['agile', 'stalker'],
    statBonuses: { speedPct: 0.25 },
    statSummary: 'Speed +25%',
    skillName: 'Burst Hop',
    skill: {
      id: 'rabbit',
      name: 'Burst Hop',
      shortLabel: 'Hop',
      description: 'Dash lincah ke depan + kebal singkat',
      cooldown: 4.5,
    },
    iconCode: 'KL',
  },
  {
    id: 'deer',
    name: 'Rusa',
    tier: 1,
    biomeZone: 1,
    behavior: 'retaliate',
    socket: 'socket_head',
    maxHp: 55,
    attack: 10,
    speed: 8.6,
    detectRadius: 12,
    attackRange: 2.1,
    attackCooldown: 1.4,
    collisionRadius: 0.62,
    color: 0xa66a3d,
    accentColor: 0xe3c398,
    xpReward: 22,
    spawnMinRadius: 16,
    spawnMaxRadius: 44,
    populationTarget: 5,
    hoverHeight: 0,
    powerValue: 145,
    synergyTags: ['charger', 'agile'],
    statBonuses: { maxHpFlat: 15, speedPct: 0.1 },
    statSummary: 'HP +15 • Speed +10%',
    skillName: 'Antler Charge',
    skill: {
      id: 'deer',
      name: 'Antler Charge',
      shortLabel: 'Charge',
      description: 'Seruduk maju + knockback besar',
      cooldown: 5.5,
    },
    iconCode: 'RS',
  },
  {
    id: 'wolf',
    name: 'Serigala',
    tier: 1,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_head',
    maxHp: 65,
    attack: 14,
    speed: 9.2,
    detectRadius: 14.5,
    attackRange: 2.0,
    attackCooldown: 1.25,
    collisionRadius: 0.58,
    color: 0x6f7782,
    accentColor: 0xcbd3dc,
    xpReward: 32,
    spawnMinRadius: 46,
    spawnMaxRadius: 68,
    populationTarget: 5,
    hoverHeight: 0,
    powerValue: 170,
    synergyTags: ['hunter', 'stalker'],
    statBonuses: { attackPct: 0.2, critChance: 0.12 },
    statSummary: 'ATK +20% • Crit +12%',
    skillName: 'Savage Bite',
    skill: {
      id: 'wolf',
      name: 'Savage Bite',
      shortLabel: 'Bite',
      description: 'Gigitan brutal + efek Bleed DoT',
      cooldown: 5.0,
    },
    iconCode: 'SG',
  },
  {
    id: 'turtle',
    name: 'Kura-Kura Batu',
    tier: 2,
    biomeZone: 2,
    behavior: 'retaliate',
    socket: 'socket_back',
    maxHp: 115,
    attack: 15,
    speed: 4.5,
    detectRadius: 11,
    attackRange: 2.0,
    attackCooldown: 1.85,
    collisionRadius: 0.78,
    color: 0x4f6b4b,
    accentColor: 0x858a7a,
    xpReward: 48,
    spawnMinRadius: 49,
    spawnMaxRadius: 85,
    populationTarget: 4,
    hoverHeight: 0,
    powerValue: 265,
    synergyTags: ['armored', 'juggernaut'],
    statBonuses: { maxHpFlat: 55, armorPct: 0.3 },
    statSummary: 'HP +55 • Armor +30%',
    skillName: 'Shell Guard',
    skill: {
      id: 'turtle',
      name: 'Shell Guard',
      shortLabel: 'Guard',
      description: 'Perisai 3 detik, kurangi 60% damage masuk',
      cooldown: 8.5,
    },
    iconCode: 'KK',
  },
  {
    id: 'eagle',
    name: 'Elang',
    tier: 2,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_back',
    maxHp: 75,
    attack: 17,
    speed: 10.6,
    detectRadius: 17,
    attackRange: 2.35,
    attackCooldown: 1.45,
    collisionRadius: 0.62,
    color: 0x6c462b,
    accentColor: 0xf2e4c9,
    xpReward: 55,
    spawnMinRadius: 72,
    spawnMaxRadius: 114,
    populationTarget: 3,
    hoverHeight: 1.85,
    powerValue: 285,
    synergyTags: ['aerial', 'hunter'],
    statBonuses: { speedPct: 0.18, attackPct: 0.15 },
    statSummary: 'Speed +18% • ATK +15%',
    skillName: 'Sky Dive',
    skill: {
      id: 'eagle',
      name: 'Sky Dive',
      shortLabel: 'Dive',
      description: 'Lompat-serbu jauh + dampak AoE saat mendarat',
      cooldown: 7.0,
    },
    iconCode: 'EL',
  },
  {
    id: 'bear',
    name: 'Beruang Grizzly',
    tier: 2,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_arms',
    maxHp: 140,
    attack: 22,
    speed: 7.4,
    detectRadius: 14,
    attackRange: 2.45,
    attackCooldown: 1.7,
    collisionRadius: 0.92,
    color: 0x5d3d28,
    accentColor: 0x8c6244,
    xpReward: 70,
    spawnMinRadius: 62,
    spawnMaxRadius: 88,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 320,
    synergyTags: ['heavy', 'hunter', 'juggernaut'],
    statBonuses: { attackPct: 0.45, maxHpFlat: 30 },
    statSummary: 'ATK +45% • HP +30',
    skillName: 'Grizzly Cleave',
    skill: {
      id: 'bear',
      name: 'Grizzly Cleave',
      shortLabel: 'Cleave',
      description: 'Tebasan cakar area lebar + knockback kuat',
      cooldown: 6.5,
    },
    iconCode: 'BR',
  },
  {
    id: 'scorpion',
    name: 'Kalajengking Apex',
    tier: 3,
    biomeZone: 3,
    behavior: 'aggressive',
    socket: 'socket_tail',
    maxHp: 195,
    attack: 28,
    speed: 8.2,
    detectRadius: 16.5,
    attackRange: 2.75,
    attackCooldown: 1.55,
    collisionRadius: 0.96,
    color: 0x5c2224,
    accentColor: 0xe6882e,
    xpReward: 120,
    spawnMinRadius: 93,
    spawnMaxRadius: 120,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 490,
    synergyTags: ['venom', 'apex'],
    statBonuses: { attackPct: 0.6, critChance: 0.15 },
    statSummary: 'ATK +60% • Crit +15%',
    skillName: 'Apex Sting',
    skill: {
      id: 'scorpion',
      name: 'Apex Sting',
      shortLabel: 'Sting',
      description: 'Tusukan sengat jarak menengah + Poison DoT kuat',
      cooldown: 6.0,
    },
    iconCode: 'KJ',
  },
] as const;

export const SYNERGIES: readonly SynergyDef[] = [
  {
    id: 'sky_hunter',
    name: 'Sky Hunter',
    description: 'Speed +15% & Attack +10%',
    accentColor: '#38bdf8',
    powerBonus: 120,
    check: (ids) => ids.has('eagle') && (ids.has('wolf') || ids.has('bear')),
  },
  {
    id: 'armored_juggernaut',
    name: 'Armored Juggernaut',
    description: 'Armor +20% & Max HP +40',
    accentColor: '#a3e635',
    powerBonus: 140,
    check: (ids) => ids.has('turtle') && ids.has('bear'),
  },
  {
    id: 'venom_stalker',
    name: 'Venom Stalker',
    description: 'Crit +15% & Durasi DoT +50%',
    accentColor: '#c084fc',
    powerBonus: 165,
    check: (ids) => ids.has('scorpion') && (ids.has('wolf') || ids.has('rabbit')),
  },
  {
    id: 'apex_chimera',
    name: 'Apex Chimera',
    description: 'Semua Stat +15%',
    accentColor: '#fb7185',
    powerBonus: 260,
    check: (ids, total) => ids.has('scorpion') && total >= 5,
  },
] as const;

export const ANIMAL_BY_ID: Readonly<Record<AnimalId, AnimalData>> = ANIMALS.reduce(
  (acc, animal) => {
    acc[animal.id] = animal;
    return acc;
  },
  {} as Record<AnimalId, AnimalData>,
);

export const TIER_COLORS: Readonly<Record<1 | 2 | 3, number>> = {
  1: 0x5eead4,
  2: 0xfbbf24,
  3: 0xf43f5e,
};

export const SOCKET_LABELS: Readonly<Record<SocketName, string>> = {
  socket_head: 'Kepala',
  socket_back: 'Punggung',
  socket_arms: 'Lengan',
  socket_tail: 'Ekor',
  socket_body: 'Tubuh',
};

export function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}
