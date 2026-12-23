import type { AnimalData, BeastPosture, BodyZone, SynergyDef } from '../data/animals';
import type { BiomeConfig } from '../data/biomes';

export interface ZoneMutationSlot {
  readonly zone: BodyZone;
  readonly animal: AnimalData;
  readonly level: 1 | 2 | 3;
  readonly isApex: boolean;
  readonly isOptimal: boolean;
  readonly order: number;
}

export type BodyZoneMap = Record<BodyZone, ZoneMutationSlot | null>;

export interface ZoneMutationPreview {
  readonly zone: BodyZone;
  readonly mode: 'new' | 'upgrade' | 'replace' | 'max_level';
  readonly currentSlot: ZoneMutationSlot | null;
  readonly nextLevel: 1 | 2 | 3;
  readonly nextIsApex: boolean;
  readonly isOptimal: boolean;
  readonly grantsPrimarySkill: boolean;
  readonly zoneSummary: string;
  readonly adaptiveNote: string;
  readonly newPowerScore: number;
  readonly powerDelta: number;
  readonly newStats: ComputedPlayerStats;
  readonly synergies: readonly SynergyDef[];
  readonly newPosture: BeastPosture;
  readonly xpCompensation: number;
}

export interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

export type DayPhase = 'dawn' | 'day' | 'dusk' | 'night';

export type WeatherState = 'clear' | 'fog' | 'storm';

export type GraphicsMode = 'high' | 'normal' | 'low';

export type CutsceneMode = 'full' | 'fast';

export interface GameSettings {
  readonly cameraSensitivity: number;
  readonly cameraShake: boolean;
  readonly graphicsMode: GraphicsMode;
  readonly cutsceneMode: CutsceneMode;
  readonly bgmVolume: number;
  readonly sfxVolume: number;
  readonly voiceVolume: number;
  readonly ghostRivalsEnabled: boolean;
}

export type DamageKind =
  | 'normal'
  | 'crit'
  | 'bleed'
  | 'poison'
  | 'skill'
  | 'resist'
  | 'armor_crack'
  | 'counter'
  | 'perfect_dodge'
  | 'stagger_break';

export interface ComputedPlayerStats {
  readonly maxHp: number;
  readonly maxStamina: number;
  readonly staminaRegenMult: number;
  readonly dominantArmColor: number;
  readonly attack: number;
  readonly speed: number;
  readonly armor: number;
  readonly critChance: number;
  readonly dotDurationMult: number;
  readonly dotDamageMult: number;
  readonly knockbackResistance: number;
  readonly posture: BeastPosture;
  readonly isAmphibious: boolean;
  readonly waterSpeedBonus: number;
  readonly waterRegenRate: number;
  readonly nightDamageMult: number;
  readonly lifestealPct: number;
  readonly coldResist: boolean;
  readonly snowSpeedBonus: number;
  readonly chillOnHit: boolean;
  readonly bonusDamageVsSlowed: number;
}

export interface SkillSlotHudState {
  readonly index: number;
  readonly animal: AnimalData;
  readonly remainingCooldown: number;
  readonly totalCooldown: number;
}

export interface GameEventMap {
  'biome:changed': {
    biome: BiomeConfig;
    previousBiome: BiomeConfig | null;
  };
  'player:healthChanged': {
    current: number;
    max: number;
  };
  'player:staminaChanged': {
    current: number;
    max: number;
    exhausted: boolean;
  };
  'combat:dodge': {
    perfect?: boolean;
  };
  'combat:perfectDodge': {
    worldPos: WorldPoint;
  };
  'combat:counterStateChanged': {
    active: boolean;
    remaining: number;
  };
  'combat:chargeChanged': {
    progress: number;
  };
  'combat:armorResist': {
    worldPos: WorldPoint;
  };
  'combat:armorCrack': {
    worldPos: WorldPoint;
  };
  'combat:staggerBreak': {
    name: string;
    worldPos: WorldPoint;
  };
  'player:xpChanged': {
    xp: number;
    delta: number;
  };
  'player:dnaChanged': {
    filledCount: number;
    maxSlots: number;
    slots: readonly (AnimalData | null)[];
    apexIds: ReadonlySet<string>;
    zoneMap?: BodyZoneMap;
  };
  'player:died': Record<string, never>;
  'player:respawned': Record<string, never>;
  'camera:scaleChanged': {
    scaleFactor: number;
  };
  'combat:swing': Record<string, never>;
  'combat:animalDefeated': {
    animal: AnimalData;
    position: WorldPoint;
    isNight?: boolean;
  };
  'combat:bossDefeated': {
    boss: AnimalData;
    position: WorldPoint;
  };
  'combat:bossAoe': {
    bossId: string;
    aoeType: 'ground_slam' | 'venom_nova' | 'glacier_stomp' | 'tusk_charge';
  };
  'animal:voice': {
    uid: number;
    animalId: AnimalData['id'];
    isBoss?: boolean;
    trigger: 'proximity' | 'chase' | 'combat';
    worldPos: WorldPoint;
  };
  'combat:damage': {
    target: 'player' | 'animal';
    amount: number;
    worldPos: WorldPoint;
    kind?: DamageKind;
  };
  'skill:used': {
    animal: AnimalData;
  };
  'hud:orbPrompt': {
    animal: AnimalData | null;
    isApex?: boolean;
  };
  'hud:toast': {
    message: string;
    accentColor?: string;
  };
  'mutation:spliced': {
    animal: AnimalData;
    synergyCount: number;
    isPurge: boolean;
  };
  'mutation:cutsceneRequested': {
    zone: BodyZone;
    animal: AnimalData;
    level: 1 | 2 | 3;
    isApex: boolean;
    isOptimal: boolean;
    isPurge: boolean;
    isUpgrade: boolean;
    targetPosture: BeastPosture;
    onPrepareMorph: () => void;
    onMorphProgress: (progress: number) => void;
    onTransformPeak: () => void;
  };
  'mutation:agonySfx': {
    fast: boolean;
  };
  'mutation:crackSfx': {
    intensity: number;
  };
  'mutation:roarSfx': {
    animalId: AnimalData['id'];
    tier: 1 | 2 | 3;
    isApex: boolean;
  };
  'mutation:duplicate': {
    animal: AnimalData;
  };
  'mutation:changed': {
    activeDNA: readonly AnimalData[];
    zoneMap?: BodyZoneMap;
    stats: ComputedPlayerStats;
    activeSynergies: readonly SynergyDef[];
    powerScore: number;
    visualScale: number;
    cameraScale: number;
    skillSlots: readonly AnimalData[];
  };
  'mutation:selectZoneRequired': {
    incoming: AnimalData;
    incomingIsApex: boolean;
    zoneMap: BodyZoneMap;
    currentPowerScore: number;
    currentStats: ComputedPlayerStats;
    previewZone: (zone: BodyZone) => ZoneMutationPreview;
  };
  'mutation:purgeRequired': {
    incoming: AnimalData;
    incomingIsApex: boolean;
    activeDNA: readonly AnimalData[];
    apexIds: ReadonlySet<string>;
    currentPowerScore: number;
    previewReplace: (replaceIndex: number) => {
      newPowerScore: number;
      powerDelta: number;
      synergies: readonly SynergyDef[];
    };
  };
  'mutation:modalClosed': Record<string, never>;
  'skill:cooldowns': {
    slots: readonly SkillSlotHudState[];
  };
  'engine:timeScaleChanged': {
    timeScale: number;
  };
  'save:saved': {
    timestamp: number;
  };
  'audio:muteChanged': {
    muted: boolean;
  };
  'time:phaseChanged': {
    phase: DayPhase;
    isNight: boolean;
  };
  'weather:changed': {
    weather: WeatherState;
    inSnow: boolean;
  };
  'weather:lightningStrike': {
    x: number;
    z: number;
    radius: number;
  };
  'player:coldChanged': {
    coldPercent: number;
    isFrozenDebuff: boolean;
    warming: boolean;
  };
  'settings:changed': {
    settings: GameSettings;
  };
  'codex:unlock': {
    kind: 'species' | 'boss' | 'apex' | 'synergy' | 'achievement';
    title: string;
    subtitle: string;
    accentColor: string;
  };
  'codex:updated': {
    percent: number;
  };
  'infamy:changed': {
    threatLevel: number;
    threatPoints: number;
    prevThreshold: number;
    nextThreshold: number;
    worldTier: number;
    rivalActive: boolean;
    primeActive: boolean;
  };
  'rival:spawned': {
    name: string;
    title: string;
    level: number;
    isPrime: boolean;
    dna: readonly AnimalData[];
    isGhost?: boolean;
    ghostRank?: number;
    ghostPowerScore?: number;
    ghostPlayerName?: string;
  };
  'rival:defeated': {
    name: string;
    level: number;
    isPrime: boolean;
    mutagenPowerBonus: number;
    xpReward: number;
    worldPos: WorldPoint;
    isGhost?: boolean;
    ghostRank?: number;
    ghostPlayerName?: string;
  };
  'prime:phaseTwo': {
    name: string;
  };
  'worldTier:advanced': {
    worldTier: number;
    heirloomId: AnimalData['id'];
  };
  DNA_COLLECTED: {
    animal: AnimalData;
    isApex: boolean;
    position: WorldPoint;
  };
}

type EventHandler<T> = (payload: T) => void;

export class EventBus<Events extends object = GameEventMap> {
  private readonly listeners = new Map<keyof Events, Set<EventHandler<never>>>();

  on<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    bucket.add(handler as EventHandler<never>);
    return () => this.off(event, handler);
  }

  off<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): void {
    const bucket = this.listeners.get(event);
    if (!bucket) return;
    bucket.delete(handler as EventHandler<never>);
    if (bucket.size === 0) {
      this.listeners.delete(event);
    }
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const bucket = this.listeners.get(event);
    if (!bucket) return;
    for (const handler of bucket) {
      (handler as EventHandler<Events[K]>)(payload);
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
