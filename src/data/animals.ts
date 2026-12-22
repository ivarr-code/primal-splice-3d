import type { SocketName } from '../core/AssetFactory';

export type SpeciesId =
  | 'rabbit'
  | 'deer'
  | 'wolf'
  | 'boar'
  | 'turtle'
  | 'eagle'
  | 'bear'
  | 'cobra'
  | 'scorpion'
  | 'rhino';

export type BossId = 'boss_alpha_bear' | 'boss_emperor_scorpion';

export type AnimalId = SpeciesId | BossId;

export type AnimalBehavior = 'flee' | 'retaliate' | 'aggressive';

export type BossAoeType = 'ground_slam' | 'venom_nova';

export interface AnimalStatBonuses {
  readonly maxHpFlat?: number;
  readonly attackPct?: number;
  readonly speedPct?: number;
  readonly armorPct?: number;
  readonly critChance?: number;
}

export interface AnimalSkillDef {
  readonly id: SpeciesId;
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
  /** Biome Boss fields */
  readonly isBoss?: boolean;
  readonly dnaSpeciesId?: SpeciesId;
  readonly bossScale?: number;
  readonly bossAoeType?: BossAoeType;
  readonly bossAoeCooldown?: number;
  readonly bossAoeTelegraph?: number;
  readonly bossAoeRadius?: number;
  readonly bossThemeColor?: number;
}

export type SynergyId =
  | 'sky_hunter'
  | 'armored_juggernaut'
  | 'venom_stalker'
  | 'apex_chimera'
  | 'colossus_hide'
  | 'toxic_fang';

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
    spawnMinRadius: 18,
    spawnMaxRadius: 82,
    populationTarget: 7,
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
    spawnMinRadius: 22,
    spawnMaxRadius: 84,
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
    id: 'boar',
    name: 'Babi Hutan',
    tier: 1,
    biomeZone: 1,
    behavior: 'retaliate',
    socket: 'socket_head',
    maxHp: 75,
    attack: 13,
    speed: 8.4,
    detectRadius: 12,
    attackRange: 2.0,
    attackCooldown: 1.45,
    collisionRadius: 0.65,
    color: 0x6b4b38,
    accentColor: 0xe8dcc4,
    xpReward: 28,
    spawnMinRadius: 52,
    spawnMaxRadius: 120,
    populationTarget: 5,
    hoverHeight: 0,
    powerValue: 160,
    synergyTags: ['charger', 'heavy'],
    statBonuses: { maxHpFlat: 25, attackPct: 0.15 },
    statSummary: 'HP +25 • ATK +15%',
    skillName: 'Tusk Rush',
    skill: {
      id: 'boar',
      name: 'Tusk Rush',
      shortLabel: 'Rush',
      description: 'Seruduk pendek + stun musuh 1 detik',
      cooldown: 5.5,
    },
    iconCode: 'BH',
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
    spawnMinRadius: 86,
    spawnMaxRadius: 132,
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
    spawnMinRadius: 88,
    spawnMaxRadius: 158,
    populationTarget: 4,
    hoverHeight: 0,
    powerValue: 265,
    synergyTags: ['armored', 'juggernaut', 'colossus'],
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
    spawnMinRadius: 125,
    spawnMaxRadius: 212,
    populationTarget: 4,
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
    id: 'cobra',
    name: 'Ular Kobra',
    tier: 2,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_tail',
    maxHp: 85,
    attack: 18,
    speed: 8.8,
    detectRadius: 14,
    attackRange: 2.25,
    attackCooldown: 1.35,
    collisionRadius: 0.56,
    color: 0x265c3a,
    accentColor: 0x84cc16,
    xpReward: 58,
    spawnMinRadius: 118,
    spawnMaxRadius: 208,
    populationTarget: 4,
    hoverHeight: 0,
    powerValue: 295,
    synergyTags: ['venom', 'toxic'],
    statBonuses: { speedPct: 0.15, critChance: 0.15 },
    statSummary: 'Speed +15% • Crit +15%',
    skillName: 'Venom Spit',
    skill: {
      id: 'cobra',
      name: 'Venom Spit',
      shortLabel: 'Spit',
      description: 'Proyektil racun ke arah kamera + ledakan Poison DoT',
      cooldown: 4.8,
    },
    iconCode: 'KB',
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
    spawnMinRadius: 112,
    spawnMaxRadius: 162,
    populationTarget: 4,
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
    id: 'rhino',
    name: 'Badak Batu',
    tier: 3,
    biomeZone: 3,
    behavior: 'retaliate',
    socket: 'socket_body',
    maxHp: 215,
    attack: 25,
    speed: 7.0,
    detectRadius: 13.5,
    attackRange: 2.55,
    attackCooldown: 1.75,
    collisionRadius: 1.02,
    color: 0x6d747d,
    accentColor: 0xb0b8c2,
    xpReward: 110,
    spawnMinRadius: 168,
    spawnMaxRadius: 228,
    populationTarget: 4,
    hoverHeight: 0,
    powerValue: 470,
    synergyTags: ['armored', 'colossus', 'heavy'],
    statBonuses: { maxHpFlat: 80, armorPct: 0.35 },
    statSummary: 'HP +80 • Armor +35%',
    skillName: 'Quake Stomp',
    skill: {
      id: 'rhino',
      name: 'Quake Stomp',
      shortLabel: 'Quake',
      description: 'Hentakan tanah AoE berat + knockback melingkar',
      cooldown: 7.5,
    },
    iconCode: 'BD',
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
    spawnMinRadius: 170,
    spawnMaxRadius: 232,
    populationTarget: 4,
    hoverHeight: 0,
    powerValue: 490,
    synergyTags: ['venom', 'toxic', 'apex'],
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

export const BOSS_ANIMALS: readonly AnimalData[] = [
  {
    id: 'boss_alpha_bear',
    name: 'Alpha Grizzly',
    tier: 3,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_arms',
    maxHp: 600,
    attack: 34,
    speed: 7.2,
    detectRadius: 22,
    attackRange: 3.4,
    attackCooldown: 1.65,
    collisionRadius: 1.72,
    color: 0x35223b,
    accentColor: 0xff6b2b,
    xpReward: 260,
    spawnMinRadius: 128,
    spawnMaxRadius: 158,
    populationTarget: 1,
    hoverHeight: 0,
    powerValue: 670,
    synergyTags: ['boss', 'heavy'],
    statBonuses: { attackPct: 0.45, maxHpFlat: 30 },
    statSummary: 'Apex Bear DNA (+20% & +350 PWR)',
    skillName: 'Grizzly Cleave',
    skill: {
      id: 'bear',
      name: 'Grizzly Cleave',
      shortLabel: 'Cleave',
      description: 'Tebasan cakar area lebar + knockback kuat',
      cooldown: 6.5,
    },
    iconCode: 'AB',
    isBoss: true,
    dnaSpeciesId: 'bear',
    bossScale: 2.1,
    bossAoeType: 'ground_slam',
    bossAoeCooldown: 7.0,
    bossAoeTelegraph: 0.85,
    bossAoeRadius: 6.6,
    bossThemeColor: 0xf97316,
  },
  {
    id: 'boss_emperor_scorpion',
    name: 'Emperor Scorpion',
    tier: 3,
    biomeZone: 3,
    behavior: 'aggressive',
    socket: 'socket_tail',
    maxHp: 880,
    attack: 40,
    speed: 7.8,
    detectRadius: 24,
    attackRange: 3.8,
    attackCooldown: 1.55,
    collisionRadius: 1.85,
    color: 0x1b1526,
    accentColor: 0xc026d3,
    xpReward: 380,
    spawnMinRadius: 188,
    spawnMaxRadius: 224,
    populationTarget: 1,
    hoverHeight: 0,
    powerValue: 840,
    synergyTags: ['boss', 'venom', 'apex'],
    statBonuses: { attackPct: 0.6, critChance: 0.15 },
    statSummary: 'Apex Scorpion DNA (+20% & +350 PWR)',
    skillName: 'Apex Sting',
    skill: {
      id: 'scorpion',
      name: 'Apex Sting',
      shortLabel: 'Sting',
      description: 'Tusukan sengat jarak menengah + Poison DoT kuat',
      cooldown: 6.0,
    },
    iconCode: 'ES',
    isBoss: true,
    dnaSpeciesId: 'scorpion',
    bossScale: 2.2,
    bossAoeType: 'venom_nova',
    bossAoeCooldown: 8.0,
    bossAoeTelegraph: 0.9,
    bossAoeRadius: 7.2,
    bossThemeColor: 0xa855f7,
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
    id: 'colossus_hide',
    name: 'Colossus Hide',
    description: 'Armor +25% & Tahan Knockback 70%',
    accentColor: '#94a3b8',
    powerBonus: 210,
    check: (ids) => ids.has('rhino') && ids.has('turtle'),
  },
  {
    id: 'toxic_fang',
    name: 'Toxic Fang',
    description: 'Damage Racun DoT +40% & Attack +15%',
    accentColor: '#84cc16',
    powerBonus: 220,
    check: (ids) => ids.has('cobra') && ids.has('scorpion'),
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

export const ANIMAL_BY_ID: Readonly<Record<AnimalId, AnimalData>> = [
  ...ANIMALS,
  ...BOSS_ANIMALS,
].reduce(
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
