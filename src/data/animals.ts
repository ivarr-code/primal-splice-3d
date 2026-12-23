import type { SocketName } from '../core/AssetFactory';

export type SpeciesId =
  | 'rabbit'
  | 'deer'
  | 'wolf'
  | 'boar'
  | 'frog'
  | 'fox'
  | 'owl'
  | 'arctic_fox'
  | 'turtle'
  | 'eagle'
  | 'bear'
  | 'cobra'
  | 'crocodile'
  | 'tiger'
  | 'gorilla'
  | 'panther'
  | 'snow_wolf'
  | 'ice_eagle'
  | 'scorpion'
  | 'rhino'
  | 'hippo'
  | 'komodo'
  | 'lion'
  | 'polar_bear';

export type BossId = 'boss_alpha_bear' | 'boss_emperor_scorpion' | 'boss_frost_mammoth';

export type AnimalId = SpeciesId | BossId;

export type AnimalBehavior = 'flee' | 'retaliate' | 'aggressive';

export type BossAoeType = 'ground_slam' | 'venom_nova' | 'glacier_stomp';

export type BeastPosture = 'humanoid' | 'quadruped' | 'hunched' | 'low_prowl' | 'agile';

export type BodyZone = 'head' | 'arms' | 'legs' | 'torso' | 'back_tail';

export const BODY_ZONES: readonly BodyZone[] = [
  'head',
  'arms',
  'legs',
  'torso',
  'back_tail',
] as const;

export const BODY_ZONE_LABELS: Readonly<Record<BodyZone, string>> = {
  head: 'Kepala',
  arms: 'Tangan',
  legs: 'Kaki',
  torso: 'Badan',
  back_tail: 'Punggung & Ekor',
};

export const BODY_ZONE_SHORT: Readonly<Record<BodyZone, string>> = {
  head: 'KPL',
  arms: 'TGN',
  legs: 'KKI',
  torso: 'BDN',
  back_tail: 'PNG',
};

export const BODY_ZONE_FOCUS: Readonly<Record<BodyZone, string>> = {
  head: 'Crit • Gigitan/Tanduk',
  arms: 'Attack • Cakar/Tebasan',
  legs: 'Speed • Tungkai & Postur',
  torso: 'Max HP • Armor & Kulit',
  back_tail: 'Mobilitas • Sayap/Ekor',
};

export const SPECIES_OPTIMAL_ZONES: Readonly<Record<SpeciesId, readonly BodyZone[]>> = {
  rabbit: ['legs', 'torso'],
  frog: ['legs', 'torso'],
  deer: ['head', 'legs'],
  fox: ['legs', 'back_tail'],
  boar: ['head', 'torso'],
  owl: ['back_tail', 'head'],
  wolf: ['head', 'legs'],
  arctic_fox: ['legs', 'back_tail'],
  turtle: ['back_tail', 'torso'],
  eagle: ['back_tail'],
  cobra: ['back_tail', 'head'],
  crocodile: ['back_tail', 'torso'],
  bear: ['arms', 'torso'],
  tiger: ['arms', 'legs'],
  gorilla: ['arms', 'torso'],
  panther: ['legs', 'torso'],
  snow_wolf: ['head', 'legs'],
  ice_eagle: ['back_tail'],
  scorpion: ['back_tail', 'arms'],
  rhino: ['torso', 'head'],
  hippo: ['head', 'torso'],
  komodo: ['back_tail', 'torso'],
  lion: ['head', 'arms'],
  polar_bear: ['arms', 'torso'],
};

export type HabitatPreference = 'land' | 'water' | 'shore' | 'ruins' | 'fallen_log' | 'snow';

export const POSTURE_LABELS: Readonly<Record<BeastPosture, string>> = {
  humanoid: 'HUMANOID (2 KAKI)',
  quadruped: 'QUADRUPED (4 KAKI)',
  hunched: 'HUNCHED (KEKAR)',
  low_prowl: 'LOW PROWL (MELATA)',
  agile: 'AGILE (LINCAH)',
};

export interface AnimalStatBonuses {
  readonly maxHpFlat?: number;
  readonly attackPct?: number;
  readonly speedPct?: number;
  readonly armorPct?: number;
  readonly critChance?: number;
  readonly waterSpeedPct?: number;
  readonly nightDamagePct?: number;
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
  readonly biomeZone: 1 | 2 | 3 | 4;
  readonly behavior: AnimalBehavior;
  readonly socket: SocketName;
  readonly posture: Exclude<BeastPosture, 'humanoid'>;
  readonly amphibious?: boolean;
  readonly coldResist?: boolean;
  readonly armored?: boolean;
  readonly habitat?: HabitatPreference;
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
  | 'toxic_fang'
  | 'river_sovereign'
  | 'apex_feline'
  | 'primal_titan'
  | 'nightmare_hunter'
  | 'winter_monarch'
  | 'frostbite_stalker';

export interface SynergyDef {
  readonly id: SynergyId;
  readonly name: string;
  readonly description: string;
  readonly accentColor: string;
  readonly powerBonus: number;
  readonly check: (activeIds: ReadonlySet<AnimalId>, totalCount: number) => boolean;
}

export const ANIMALS: readonly AnimalData[] = [
  // ===================== TIER 1 (7 Spesies) =====================
  {
    id: 'rabbit',
    name: 'Kelinci',
    tier: 1,
    biomeZone: 1,
    behavior: 'flee',
    socket: 'socket_body',
    posture: 'agile',
    habitat: 'land',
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
    spawnMaxRadius: 80,
    populationTarget: 4,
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
    id: 'frog',
    name: 'Katak Rawa',
    tier: 1,
    biomeZone: 1,
    behavior: 'flee',
    socket: 'socket_body',
    posture: 'agile',
    amphibious: true,
    habitat: 'shore',
    maxHp: 34,
    attack: 6,
    speed: 8.8,
    detectRadius: 10.5,
    attackRange: 1.7,
    attackCooldown: 1.45,
    collisionRadius: 0.44,
    color: 0x4ca64c,
    accentColor: 0xb7f25c,
    xpReward: 16,
    spawnMinRadius: 18,
    spawnMaxRadius: 115,
    populationTarget: 4,
    hoverHeight: 0,
    powerValue: 135,
    synergyTags: ['amphibious', 'agile', 'river'],
    statBonuses: { speedPct: 0.1, waterSpeedPct: 0.2 },
    statSummary: 'Amfibi • Speed Air +20% • Speed +10%',
    skillName: 'Leap Lash',
    skill: {
      id: 'frog',
      name: 'Leap Lash',
      shortLabel: 'Lash',
      description: 'Lompat jauh + cambuk lidah jarak menengah',
      cooldown: 5.0,
    },
    iconCode: 'KT',
  },
  {
    id: 'deer',
    name: 'Rusa',
    tier: 1,
    biomeZone: 1,
    behavior: 'retaliate',
    socket: 'socket_head',
    posture: 'quadruped',
    habitat: 'land',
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
    populationTarget: 3,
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
    id: 'fox',
    name: 'Rubah Hutan',
    tier: 1,
    biomeZone: 1,
    behavior: 'flee',
    socket: 'socket_tail',
    posture: 'quadruped',
    habitat: 'fallen_log',
    maxHp: 46,
    attack: 10,
    speed: 10.2,
    detectRadius: 12.5,
    attackRange: 1.85,
    attackCooldown: 1.3,
    collisionRadius: 0.5,
    color: 0xd96827,
    accentColor: 0xfaf0e6,
    xpReward: 24,
    spawnMinRadius: 26,
    spawnMaxRadius: 118,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 155,
    synergyTags: ['agile', 'stalker'],
    statBonuses: { speedPct: 0.2, critChance: 0.1 },
    statSummary: 'Speed +20% • Crit +10%',
    skillName: 'Phantom Dash',
    skill: {
      id: 'fox',
      name: 'Phantom Dash',
      shortLabel: 'Dash',
      description: 'Dash kilat meninggalkan jejak bayangan + kebal singkat',
      cooldown: 4.6,
    },
    iconCode: 'RB',
  },
  {
    id: 'boar',
    name: 'Babi Hutan',
    tier: 1,
    biomeZone: 1,
    behavior: 'retaliate',
    socket: 'socket_head',
    posture: 'hunched',
    habitat: 'land',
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
    spawnMinRadius: 48,
    spawnMaxRadius: 120,
    populationTarget: 3,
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
    id: 'owl',
    name: 'Burung Hantu',
    tier: 1,
    biomeZone: 2,
    behavior: 'retaliate',
    socket: 'socket_back',
    posture: 'agile',
    habitat: 'ruins',
    maxHp: 58,
    attack: 13,
    speed: 9.8,
    detectRadius: 14,
    attackRange: 2.15,
    attackCooldown: 1.4,
    collisionRadius: 0.56,
    color: 0x7d6552,
    accentColor: 0xf4e3c1,
    xpReward: 30,
    spawnMinRadius: 72,
    spawnMaxRadius: 158,
    populationTarget: 3,
    hoverHeight: 1.65,
    powerValue: 165,
    synergyTags: ['aerial', 'nightmare'],
    statBonuses: { critChance: 0.12, nightDamagePct: 0.25 },
    statSummary: 'Crit +12% • DMG Malam +25%',
    skillName: 'Silent Swoop',
    skill: {
      id: 'owl',
      name: 'Silent Swoop',
      shortLabel: 'Swoop',
      description: 'Samberan cepat melayang rendah + efek Slow musuh',
      cooldown: 5.2,
    },
    iconCode: 'BU',
  },
  {
    id: 'wolf',
    name: 'Serigala',
    tier: 1,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_head',
    posture: 'quadruped',
    habitat: 'land',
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
    spawnMaxRadius: 135,
    populationTarget: 3,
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

  // ===================== TIER 2 (8 Spesies) =====================
  {
    id: 'turtle',
    name: 'Kura-Kura Batu',
    tier: 2,
    biomeZone: 2,
    behavior: 'retaliate',
    socket: 'socket_back',
    posture: 'low_prowl',
    armored: true,
    habitat: 'land',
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
    spawnMinRadius: 86,
    spawnMaxRadius: 158,
    populationTarget: 2,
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
    posture: 'agile',
    habitat: 'land',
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
    spawnMinRadius: 118,
    spawnMaxRadius: 210,
    populationTarget: 2,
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
    posture: 'low_prowl',
    habitat: 'land',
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
    spawnMinRadius: 112,
    spawnMaxRadius: 205,
    populationTarget: 3,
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
    id: 'crocodile',
    name: 'Buaya Sungai',
    tier: 2,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_tail',
    posture: 'low_prowl',
    amphibious: true,
    habitat: 'water',
    maxHp: 128,
    attack: 21,
    speed: 7.8,
    detectRadius: 15,
    attackRange: 2.45,
    attackCooldown: 1.55,
    collisionRadius: 0.84,
    color: 0x3b5c36,
    accentColor: 0x9cb36b,
    xpReward: 64,
    spawnMinRadius: 24,
    spawnMaxRadius: 180,
    populationTarget: 4,
    hoverHeight: 0,
    powerValue: 310,
    synergyTags: ['amphibious', 'river', 'reptile'],
    statBonuses: { attackPct: 0.3, maxHpFlat: 35, waterSpeedPct: 0.12 },
    statSummary: 'Amfibi • ATK +30% • HP +35',
    skillName: 'Death Roll',
    skill: {
      id: 'crocodile',
      name: 'Death Roll',
      shortLabel: 'Roll',
      description: 'Gigitan menerjang + efek Bleed DoT & Slow',
      cooldown: 6.0,
    },
    iconCode: 'BY',
  },
  {
    id: 'bear',
    name: 'Beruang Grizzly',
    tier: 2,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_arms',
    posture: 'hunched',
    habitat: 'land',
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
    spawnMinRadius: 108,
    spawnMaxRadius: 162,
    populationTarget: 2,
    hoverHeight: 0,
    powerValue: 320,
    synergyTags: ['heavy', 'hunter', 'juggernaut', 'titan'],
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
    id: 'tiger',
    name: 'Harimau Rimba',
    tier: 2,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_arms',
    posture: 'quadruped',
    habitat: 'land',
    maxHp: 118,
    attack: 24,
    speed: 9.8,
    detectRadius: 16,
    attackRange: 2.35,
    attackCooldown: 1.35,
    collisionRadius: 0.78,
    color: 0xe67a22,
    accentColor: 0x1e1b18,
    xpReward: 72,
    spawnMinRadius: 96,
    spawnMaxRadius: 162,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 330,
    synergyTags: ['feline', 'hunter'],
    statBonuses: { attackPct: 0.38, speedPct: 0.18 },
    statSummary: 'ATK +38% • Speed +18%',
    skillName: 'Feral Pounce',
    skill: {
      id: 'tiger',
      name: 'Feral Pounce',
      shortLabel: 'Pounce',
      description: 'Terkaman 4 kaki cepat + jaminan Critical Hit',
      cooldown: 5.8,
    },
    iconCode: 'HR',
  },
  {
    id: 'gorilla',
    name: 'Gorila Punggung Perak',
    tier: 2,
    biomeZone: 2,
    behavior: 'retaliate',
    socket: 'socket_arms',
    posture: 'hunched',
    habitat: 'ruins',
    maxHp: 165,
    attack: 24,
    speed: 7.2,
    detectRadius: 13.5,
    attackRange: 2.55,
    attackCooldown: 1.68,
    collisionRadius: 0.94,
    color: 0x262930,
    accentColor: 0xcfd6de,
    xpReward: 76,
    spawnMinRadius: 90,
    spawnMaxRadius: 162,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 340,
    synergyTags: ['heavy', 'titan'],
    statBonuses: { maxHpFlat: 60, attackPct: 0.4 },
    statSummary: 'HP +60 • ATK +40%',
    skillName: 'Chest Slam',
    skill: {
      id: 'gorilla',
      name: 'Chest Slam',
      shortLabel: 'Slam',
      description: 'Hentakan dada & tangan ganda AoE + knockback',
      cooldown: 6.8,
    },
    iconCode: 'GR',
  },
  {
    id: 'panther',
    name: 'Macan Kumbang',
    tier: 2,
    biomeZone: 2,
    behavior: 'aggressive',
    socket: 'socket_body',
    posture: 'quadruped',
    habitat: 'ruins',
    maxHp: 102,
    attack: 22,
    speed: 10.5,
    detectRadius: 16.5,
    attackRange: 2.25,
    attackCooldown: 1.25,
    collisionRadius: 0.72,
    color: 0x1a1c28,
    accentColor: 0xa78bfa,
    xpReward: 74,
    spawnMinRadius: 110,
    spawnMaxRadius: 196,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 335,
    synergyTags: ['feline', 'nightmare', 'stalker'],
    statBonuses: { speedPct: 0.25, critChance: 0.2 },
    statSummary: 'Speed +25% • Crit +20%',
    skillName: 'Shadow Stalk',
    skill: {
      id: 'panther',
      name: 'Shadow Stalk',
      shortLabel: 'Stalk',
      description: 'Stealth semi-transparan 2.5d, serangan pertama pasti Crit',
      cooldown: 7.2,
    },
    iconCode: 'MK',
  },

  // ===================== TIER 3 (5 Spesies) =====================
  {
    id: 'rhino',
    name: 'Badak Batu',
    tier: 3,
    biomeZone: 3,
    behavior: 'retaliate',
    socket: 'socket_body',
    posture: 'hunched',
    armored: true,
    habitat: 'land',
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
    populationTarget: 2,
    hoverHeight: 0,
    powerValue: 470,
    synergyTags: ['armored', 'colossus', 'heavy', 'titan'],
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
    id: 'hippo',
    name: 'Kuda Nil',
    tier: 3,
    biomeZone: 2,
    behavior: 'retaliate',
    socket: 'socket_head',
    posture: 'hunched',
    amphibious: true,
    armored: true,
    habitat: 'water',
    maxHp: 245,
    attack: 27,
    speed: 6.8,
    detectRadius: 14,
    attackRange: 2.65,
    attackCooldown: 1.8,
    collisionRadius: 1.08,
    color: 0x6e5f75,
    accentColor: 0xd4b8c7,
    xpReward: 115,
    spawnMinRadius: 24,
    spawnMaxRadius: 215,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 485,
    synergyTags: ['amphibious', 'river', 'heavy'],
    statBonuses: { maxHpFlat: 95, armorPct: 0.3, waterSpeedPct: 0.14 },
    statSummary: 'Amfibi • HP +95 • Armor +30%',
    skillName: 'River Crush',
    skill: {
      id: 'hippo',
      name: 'River Crush',
      shortLabel: 'Crush',
      description: 'Gigitan rahang masif + gelombang kejut air AoE',
      cooldown: 7.2,
    },
    iconCode: 'KN',
  },
  {
    id: 'scorpion',
    name: 'Kalajengking Apex',
    tier: 3,
    biomeZone: 3,
    behavior: 'aggressive',
    socket: 'socket_tail',
    posture: 'low_prowl',
    habitat: 'land',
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
    populationTarget: 2,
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
  {
    id: 'komodo',
    name: 'Komodo Kawah',
    tier: 3,
    biomeZone: 3,
    behavior: 'aggressive',
    socket: 'socket_tail',
    posture: 'low_prowl',
    habitat: 'ruins',
    maxHp: 210,
    attack: 29,
    speed: 8.0,
    detectRadius: 16,
    attackRange: 2.65,
    attackCooldown: 1.55,
    collisionRadius: 0.94,
    color: 0x5d5743,
    accentColor: 0xd97706,
    xpReward: 125,
    spawnMinRadius: 166,
    spawnMaxRadius: 230,
    populationTarget: 2,
    hoverHeight: 0,
    powerValue: 500,
    synergyTags: ['reptile', 'nightmare', 'venom'],
    statBonuses: { attackPct: 0.52, armorPct: 0.18 },
    statSummary: 'ATK +52% • Armor +18%',
    skillName: 'Septic Bite',
    skill: {
      id: 'komodo',
      name: 'Septic Bite',
      shortLabel: 'Septic',
      description: 'Gigitan infeksi racun berat + kurangi pertahanan musuh',
      cooldown: 6.4,
    },
    iconCode: 'KM',
  },
  {
    id: 'lion',
    name: 'Singa Raja',
    tier: 3,
    biomeZone: 3,
    behavior: 'aggressive',
    socket: 'socket_head',
    posture: 'quadruped',
    habitat: 'ruins',
    maxHp: 205,
    attack: 31,
    speed: 9.6,
    detectRadius: 17.5,
    attackRange: 2.6,
    attackCooldown: 1.4,
    collisionRadius: 0.9,
    color: 0xd99b38,
    accentColor: 0x7c3e1d,
    xpReward: 135,
    spawnMinRadius: 166,
    spawnMaxRadius: 230,
    populationTarget: 2,
    hoverHeight: 0,
    powerValue: 515,
    synergyTags: ['feline', 'apex', 'royal'],
    statBonuses: { attackPct: 0.58, maxHpFlat: 50 },
    statSummary: 'ATK +58% • HP +50',
    skillName: 'Sovereign Roar',
    skill: {
      id: 'lion',
      name: 'Sovereign Roar',
      shortLabel: 'Roar',
      description: 'Auman gelombang kejut AoE + buff ATK +25% selama 5d',
      cooldown: 8.0,
    },
    iconCode: 'SN',
  },
  // ===================== ARCTIC / SNOW BIOME (4 Spesies Kutub) =====================
  {
    id: 'arctic_fox',
    name: 'Rubah Arktik',
    tier: 1,
    biomeZone: 4,
    behavior: 'flee',
    socket: 'socket_tail',
    posture: 'quadruped',
    coldResist: true,
    habitat: 'snow',
    maxHp: 46,
    attack: 8,
    speed: 11.4,
    detectRadius: 14,
    attackRange: 1.7,
    attackCooldown: 1.2,
    collisionRadius: 0.48,
    color: 0xeef6fc,
    accentColor: 0x7dd3fc,
    xpReward: 24,
    spawnMinRadius: 122,
    spawnMaxRadius: 198,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 160,
    synergyTags: ['frost', 'agile', 'stalker'],
    statBonuses: { speedPct: 0.22 },
    statSummary: 'Speed +22%, Kebal Dingin & Es',
    skillName: 'Frost Pounce',
    skill: {
      id: 'arctic_fox',
      name: 'Frost Pounce',
      shortLabel: 'Frost',
      description: 'Dash lincah berjejak es + memperlambat musuh sekitar',
      cooldown: 4.5,
    },
    iconCode: 'AF',
  },
  {
    id: 'snow_wolf',
    name: 'Serigala Salju',
    tier: 2,
    biomeZone: 4,
    behavior: 'aggressive',
    socket: 'socket_head',
    posture: 'quadruped',
    coldResist: true,
    habitat: 'snow',
    maxHp: 118,
    attack: 22,
    speed: 10.6,
    detectRadius: 21,
    attackRange: 2.3,
    attackCooldown: 1.15,
    collisionRadius: 0.68,
    color: 0xdbeafe,
    accentColor: 0x38bdf8,
    xpReward: 54,
    spawnMinRadius: 128,
    spawnMaxRadius: 210,
    populationTarget: 3,
    hoverHeight: 0,
    powerValue: 265,
    synergyTags: ['frost', 'predator', 'pack'],
    statBonuses: { attackPct: 0.28, critChance: 0.14 },
    statSummary: 'ATK +28%, Crit +14%, Kebal Dingin',
    skillName: 'Blizzard Howl',
    skill: {
      id: 'snow_wolf',
      name: 'Blizzard Howl',
      shortLabel: 'Howl',
      description: 'Lolongan badai salju AoE yang memperlambat musuh sekitar',
      cooldown: 6.5,
    },
    iconCode: 'SW',
  },
  {
    id: 'ice_eagle',
    name: 'Elang Es',
    tier: 2,
    biomeZone: 4,
    behavior: 'aggressive',
    socket: 'socket_back',
    posture: 'agile',
    coldResist: true,
    habitat: 'snow',
    maxHp: 108,
    attack: 20,
    speed: 11.2,
    detectRadius: 23,
    attackRange: 2.4,
    attackCooldown: 1.25,
    collisionRadius: 0.65,
    color: 0xcce8f8,
    accentColor: 0x0284c7,
    xpReward: 56,
    spawnMinRadius: 132,
    spawnMaxRadius: 220,
    populationTarget: 2,
    hoverHeight: 1.45,
    powerValue: 270,
    synergyTags: ['frost', 'aerial', 'predator'],
    statBonuses: { speedPct: 0.2, critChance: 0.12 },
    statSummary: 'Speed +20%, Crit +12%, Kebal Dingin',
    skillName: 'Glacial Gale',
    skill: {
      id: 'ice_eagle',
      name: 'Glacial Gale',
      shortLabel: 'Gale',
      description: 'Proyektil angin es ke depan + ledakan slow AoE',
      cooldown: 5.5,
    },
    iconCode: 'IE',
  },
  {
    id: 'polar_bear',
    name: 'Beruang Kutub',
    tier: 3,
    biomeZone: 4,
    behavior: 'aggressive',
    socket: 'socket_arms',
    posture: 'hunched',
    coldResist: true,
    habitat: 'snow',
    maxHp: 225,
    attack: 34,
    speed: 8.4,
    detectRadius: 20,
    attackRange: 2.7,
    attackCooldown: 1.5,
    collisionRadius: 1.05,
    color: 0xf1f5f9,
    accentColor: 0x93c5fd,
    xpReward: 98,
    spawnMinRadius: 155,
    spawnMaxRadius: 228,
    populationTarget: 2,
    hoverHeight: 0,
    powerValue: 410,
    synergyTags: ['frost', 'heavy', 'apex'],
    statBonuses: { maxHpFlat: 75, attackPct: 0.48, armorPct: 0.2 },
    statSummary: 'HP +75, ATK +48%, Armor +20%, Kebal Dingin',
    skillName: 'Permafrost Slam',
    skill: {
      id: 'polar_bear',
      name: 'Permafrost Slam',
      shortLabel: 'Freeze',
      description: 'Hentakan cakar es AoE berat + stun/freeze ~0.8 detik',
      cooldown: 7.2,
    },
    iconCode: 'PB',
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
    posture: 'hunched',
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
    posture: 'low_prowl',
    armored: true,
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
  {
    id: 'boss_frost_mammoth',
    name: 'Frost Mammoth',
    tier: 3,
    biomeZone: 4,
    behavior: 'aggressive',
    socket: 'socket_arms',
    posture: 'hunched',
    coldResist: true,
    armored: true,
    habitat: 'snow',
    maxHp: 980,
    attack: 44,
    speed: 6.4,
    detectRadius: 26,
    attackRange: 4.1,
    attackCooldown: 1.75,
    collisionRadius: 2.05,
    color: 0x4b5c6e,
    accentColor: 0x38bdf8,
    xpReward: 440,
    spawnMinRadius: 175,
    spawnMaxRadius: 218,
    populationTarget: 1,
    hoverHeight: 0,
    powerValue: 880,
    synergyTags: ['boss', 'frost', 'heavy', 'apex'],
    statBonuses: { maxHpFlat: 75, attackPct: 0.48, armorPct: 0.2 },
    statSummary: 'Apex Polar Bear DNA (+20% & +350 PWR)',
    skillName: 'Permafrost Slam',
    skill: {
      id: 'polar_bear',
      name: 'Permafrost Slam',
      shortLabel: 'Freeze',
      description: 'Hentakan cakar es AoE berat + stun/freeze ~0.8 detik',
      cooldown: 7.2,
    },
    iconCode: 'FM',
    isBoss: true,
    dnaSpeciesId: 'polar_bear',
    bossScale: 2.4,
    bossAoeType: 'glacier_stomp',
    bossAoeCooldown: 7.2,
    bossAoeTelegraph: 0.9,
    bossAoeRadius: 7.6,
    bossThemeColor: 0x38bdf8,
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
    description: 'Armor +25% & Kebal Knockback -70%',
    accentColor: '#94a3b8',
    powerBonus: 185,
    check: (ids) => ids.has('rhino') && ids.has('turtle'),
  },
  {
    id: 'toxic_fang',
    name: 'Toxic Fang',
    description: 'Damage Racun DoT +40% & Attack +15%',
    accentColor: '#84cc16',
    powerBonus: 195,
    check: (ids) => ids.has('cobra') && ids.has('scorpion'),
  },
  {
    id: 'river_sovereign',
    name: 'River Sovereign',
    description: 'Speed di Air +25% & Regenerasi HP di Air',
    accentColor: '#2dd4bf',
    powerBonus: 175,
    check: (ids) => ids.has('crocodile') && (ids.has('hippo') || ids.has('frog')),
  },
  {
    id: 'apex_feline',
    name: 'Apex Feline',
    description: 'Speed +18% & Crit +18%',
    accentColor: '#fb923c',
    powerBonus: 190,
    check: (ids) => ids.has('tiger') && (ids.has('lion') || ids.has('panther')),
  },
  {
    id: 'primal_titan',
    name: 'Primal Titan',
    description: 'Max HP +75 & Attack +20%',
    accentColor: '#e2e8f0',
    powerBonus: 205,
    check: (ids) => ids.has('gorilla') && (ids.has('bear') || ids.has('rhino')),
  },
  {
    id: 'nightmare_hunter',
    name: 'Nightmare Hunter',
    description: 'DMG Malam +35% & Lifesteal 8% HP',
    accentColor: '#a855f7',
    powerBonus: 215,
    check: (ids) => ids.has('owl') && (ids.has('panther') || ids.has('komodo')),
  },
  {
    id: 'winter_monarch',
    name: 'Winter Monarch',
    description: 'Kebal Dingin, Armor +20% & Serangan memberi Chill/Slow',
    accentColor: '#38bdf8',
    powerBonus: 225,
    check: (ids) => ids.has('polar_bear') && (ids.has('snow_wolf') || ids.has('ice_eagle')),
  },
  {
    id: 'frostbite_stalker',
    name: 'Frostbite Stalker',
    description: 'Speed +18% di Salju/Es & DMG +25% ke musuh Slow',
    accentColor: '#7dd3fc',
    powerBonus: 195,
    check: (ids) => ids.has('arctic_fox') && (ids.has('panther') || ids.has('ice_eagle')),
  },
  {
    id: 'apex_chimera',
    name: 'Apex Chimera',
    description: 'Semua Stat +15% (5/5 Mutasi Penuh)',
    accentColor: '#fbbf24',
    powerBonus: 240,
    check: (ids, totalCount) => ids.has('scorpion') && totalCount >= 5,
  },
] as const;

export const ANIMAL_BY_ID: Record<AnimalId, AnimalData> = [...ANIMALS, ...BOSS_ANIMALS].reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<AnimalId, AnimalData>,
);

export const TIER_COLORS: Record<1 | 2 | 3, number> = {
  1: 0x4ee6a3,
  2: 0x4db8ff,
  3: 0xffa63d,
};

export const SOCKET_LABELS: Record<SocketName, string> = {
  socket_head: 'Kepala',
  socket_back: 'Punggung',
  socket_arms: 'Lengan',
  socket_tail: 'Ekor',
  socket_body: 'Tubuh',
};

export function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

export function resolveSpeciesId(id: AnimalId): SpeciesId {
  const data = ANIMAL_BY_ID[id];
  if (data?.dnaSpeciesId) return data.dnaSpeciesId;
  return id as SpeciesId;
}

export function getSpeciesOptimalZones(id: AnimalId): readonly BodyZone[] {
  const sp = resolveSpeciesId(id);
  return SPECIES_OPTIMAL_ZONES[sp] ?? ['torso'];
}

export function isOptimalZoneForSpecies(id: AnimalId, zone: BodyZone): boolean {
  return getSpeciesOptimalZones(id).includes(zone);
}

export function getDefaultBodyZoneForSpecies(id: AnimalId): BodyZone {
  return getSpeciesOptimalZones(id)[0] ?? 'torso';
}

const AGILE_LEG_SPECIES: ReadonlySet<SpeciesId> = new Set([
  'rabbit',
  'frog',
  'panther',
  'fox',
  'arctic_fox',
  'tiger',
]);

/** Returns max stamina bonus (+12..+35) and regen speed multiplier from the player's `legs` zone mutation. */
export function getLegsStaminaBonus(
  legsAnimalId: AnimalId | null,
  level: 1 | 2 | 3 = 1,
): { maxStaminaBonus: number; staminaRegenMult: number } {
  if (!legsAnimalId) {
    return { maxStaminaBonus: 0, staminaRegenMult: 1.0 };
  }
  const sp = resolveSpeciesId(legsAnimalId);
  const lvStep = Math.max(0, Math.min(2, level - 1));
  if (AGILE_LEG_SPECIES.has(sp)) {
    return {
      maxStaminaBonus: 21 + lvStep * 7, // +21 / +28 / +35
      staminaRegenMult: 1.2 + lvStep * 0.08, // 1.20x / 1.28x / 1.36x
    };
  }
  return {
    maxStaminaBonus: 12 + lvStep * 4, // +12 / +16 / +20
    staminaRegenMult: 1.08 + lvStep * 0.04,
  };
}

export interface ZoneMutationEffect {
  readonly bonuses: AnimalStatBonuses;
  readonly isOptimal: boolean;
  readonly grantsPrimarySkill: boolean;
  readonly powerValue: number;
  readonly summary: string;
  readonly adaptiveNote: string;
}

/**
 * Computes effective stat bonuses, power value, and summary for splicing ANY of the 24 species
 * into ANY of the 5 body zones, respecting Optimal Affinity (+25%), Purity Level (+18%/lv),
 * Apex boost (+20%), and Adaptive zone-specific stat hybridization.
 */
export function computeZoneMutationEffect(
  animal: AnimalData,
  zone: BodyZone,
  level: 1 | 2 | 3 = 1,
  isApex = false,
): ZoneMutationEffect {
  const isOptimal = isOptimalZoneForSpecies(animal.id, zone);
  const purityMult = 1 + (Math.max(1, Math.min(3, level)) - 1) * 0.18;
  const apexMult = isApex ? 1.2 : 1.0;
  const affinityMult = isOptimal ? 1.25 : 0.7;
  const totalMult = purityMult * apexMult * affinityMult;
  const b = animal.statBonuses;

  let maxHpFlat = (b.maxHpFlat ?? 0) * totalMult;
  let attackPct = (b.attackPct ?? 0) * totalMult;
  let speedPct = (b.speedPct ?? 0) * totalMult;
  let armorPct = (b.armorPct ?? 0) * totalMult;
  let critChance = (b.critChance ?? 0) * totalMult;
  const waterSpeedPct = (b.waterSpeedPct ?? 0) * totalMult;
  const nightDamagePct = (b.nightDamagePct ?? 0) * totalMult;

  let adaptiveNote = '★ Zona Optimal (+25% Stat & Skill Utama)';
  if (!isOptimal) {
    const tierScale = (animal.tier === 3 ? 1.45 : animal.tier === 2 ? 1.15 : 0.85) * purityMult * apexMult;
    switch (zone) {
      case 'head':
        critChance += 0.08 * tierScale;
        attackPct += 0.08 * tierScale;
        adaptiveNote = 'Adaptif Kepala: Taring & Indera (Crit + ATK)';
        break;
      case 'arms':
        attackPct += 0.16 * tierScale;
        adaptiveNote = animal.synergyTags.includes('venom')
          ? 'Adaptif Tangan: Lengan Kitin Beracun (ATK + DoT)'
          : 'Adaptif Tangan: Cakar & Otot Buas (ATK Tinggi)';
        break;
      case 'legs':
        speedPct += 0.14 * tierScale;
        adaptiveNote = 'Adaptif Kaki: Tungkai Lincah (Speed + Gerak)';
        break;
      case 'torso':
        maxHpFlat += 28 * tierScale;
        armorPct += 0.1 * tierScale;
        adaptiveNote = 'Adaptif Badan: Pelat/Kulit Tebal (HP + Armor)';
        break;
      case 'back_tail':
        speedPct += 0.07 * tierScale;
        attackPct += 0.08 * tierScale;
        armorPct += 0.06 * tierScale;
        adaptiveNote = 'Adaptif Punggung/Ekor: Aksen Utilitas Seimbang';
        break;
    }
  }

  const parts: string[] = [];
  if (maxHpFlat >= 1) parts.push(`HP +${Math.round(maxHpFlat)}`);
  if (attackPct >= 0.01) parts.push(`ATK +${Math.round(attackPct * 100)}%`);
  if (speedPct >= 0.01) parts.push(`SPD +${Math.round(speedPct * 100)}%`);
  if (armorPct >= 0.01) parts.push(`ARM +${Math.round(armorPct * 100)}%`);
  if (critChance >= 0.01) parts.push(`CRIT +${Math.round(critChance * 100)}%`);
  if (waterSpeedPct >= 0.01) parts.push(`Air +${Math.round(waterSpeedPct * 100)}%`);
  if (nightDamagePct >= 0.01) parts.push(`Malam +${Math.round(nightDamagePct * 100)}%`);

  const basePwr = animal.powerValue + (isApex ? 350 : 0);
  const powerValue = Math.round(basePwr * (isOptimal ? 1.15 : 0.95) * purityMult);

  return {
    bonuses: {
      maxHpFlat: maxHpFlat > 0 ? maxHpFlat : undefined,
      attackPct: attackPct > 0 ? attackPct : undefined,
      speedPct: speedPct > 0 ? speedPct : undefined,
      armorPct: armorPct > 0 ? armorPct : undefined,
      critChance: critChance > 0 ? critChance : undefined,
      waterSpeedPct: waterSpeedPct > 0 ? waterSpeedPct : undefined,
      nightDamagePct: nightDamagePct > 0 ? nightDamagePct : undefined,
    },
    isOptimal,
    grantsPrimarySkill: isOptimal,
    powerValue,
    summary: parts.join(' • ') || animal.statSummary,
    adaptiveNote,
  };
}
