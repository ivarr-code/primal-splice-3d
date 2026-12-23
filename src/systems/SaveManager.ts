import { ANIMAL_BY_ID, BODY_ZONES, type AnimalId, type BodyZone } from '../data/animals';
import { PLAYABLE_RADIUS } from '../data/biomes';
import type { CutsceneMode, EventBus, GameSettings, GraphicsMode } from '../core/EventBus';
import type { SavedZoneMap } from './MutationSystem';

export const SAVE_STORAGE_KEY = 'primal_splice_save_v1';
const PLAYER_NAME_KEY = 'primal_splice_player_name_v1';
const SETTINGS_STORAGE_KEY = 'primal_splice_settings_v1';

function getDefaultGraphicsModeForDevice(): GraphicsMode {
  if (typeof window === 'undefined') return 'high';
  const isMobile =
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0 ||
    window.matchMedia('(pointer: coarse)').matches ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  return isMobile ? 'normal' : 'high';
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  cameraSensitivity: 1.0,
  cameraShake: true,
  graphicsMode: 'normal',
  cutsceneMode: 'full',
  bgmVolume: 0.75,
  sfxVolume: 0.8,
  voiceVolume: 0.85,
  ghostRivalsEnabled: true,
};

export interface SaveSnapshot {
  version: 1;
  playerX: number;
  playerZ: number;
  hp: number;
  maxHp: number;
  xp: number;
  activeDNAIds: AnimalId[];
  apexDNAIds?: AnimalId[];
  zoneMutations?: SavedZoneMap;
  survivalTime: number;
  killsCount: number;
  apexKills: number;
  powerScore: number;
  timeOfDay?: number;
  worldTier?: number;
  threatLevel?: number;
  threatPoints?: number;
  rivalKills?: number;
  mutagenPowerBonus?: number;
  isDailyChallenge?: boolean;
  timestamp: number;
}

/**
 * Manages versioned localStorage auto-save snapshots and player profile name
 * with strict validation so corrupted or outdated entries never break startup.
 */
export class SaveManager {
  constructor(private readonly events: EventBus) {}

  hasValidSave(): boolean {
    return this.load() !== null;
  }

  load(): SaveSnapshot | null {
    try {
      const raw = window.localStorage.getItem(SAVE_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return this.validateSnapshot(parsed);
    } catch {
      return null;
    }
  }

  save(snapshot: SaveSnapshot): boolean {
    try {
      const sanitized = this.validateSnapshot(snapshot);
      if (!sanitized) return false;
      window.localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(sanitized));
      this.events.emit('save:saved', { timestamp: sanitized.timestamp });
      return true;
    } catch {
      return false;
    }
  }

  clear(): void {
    try {
      window.localStorage.removeItem(SAVE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  getPlayerName(): string {
    try {
      const saved = window.localStorage.getItem(PLAYER_NAME_KEY)?.trim();
      return saved && saved.length > 0 ? saved.slice(0, 24) : 'Survivor';
    } catch {
      return 'Survivor';
    }
  }

  setPlayerName(name: string): string {
    const cleaned = name.trim().slice(0, 24) || 'Survivor';
    try {
      window.localStorage.setItem(PLAYER_NAME_KEY, cleaned);
    } catch {
      // Ignore storage errors
    }
    return cleaned;
  }

  loadSettings(): GameSettings {
    const deviceDefaultGfx = getDefaultGraphicsModeForDevice();
    try {
      const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_GAME_SETTINGS, graphicsMode: deviceDefaultGfx };
      const parsed = JSON.parse(raw) as Partial<GameSettings>;
      const sens =
        typeof parsed.cameraSensitivity === 'number' && Number.isFinite(parsed.cameraSensitivity)
          ? Math.max(0.5, Math.min(2.0, Math.round(parsed.cameraSensitivity * 10) / 10))
          : DEFAULT_GAME_SETTINGS.cameraSensitivity;
      const shake =
        typeof parsed.cameraShake === 'boolean'
          ? parsed.cameraShake
          : DEFAULT_GAME_SETTINGS.cameraShake;
      const graphics: GraphicsMode =
        parsed.graphicsMode === 'high' ||
        parsed.graphicsMode === 'normal' ||
        parsed.graphicsMode === 'low'
          ? parsed.graphicsMode
          : deviceDefaultGfx;
      const cutscene: CutsceneMode =
        parsed.cutsceneMode === 'fast' || parsed.cutsceneMode === 'full'
          ? parsed.cutsceneMode
          : DEFAULT_GAME_SETTINGS.cutsceneMode;
      const clampVol = (v: unknown, fallback: number): number =>
        typeof v === 'number' && Number.isFinite(v)
          ? Math.max(0, Math.min(1, Math.round(v * 20) / 20))
          : fallback;
      return {
        cameraSensitivity: sens,
        cameraShake: shake,
        graphicsMode: graphics,
        cutsceneMode: cutscene,
        bgmVolume: clampVol(parsed.bgmVolume, DEFAULT_GAME_SETTINGS.bgmVolume),
        sfxVolume: clampVol(parsed.sfxVolume, DEFAULT_GAME_SETTINGS.sfxVolume),
        voiceVolume: clampVol(parsed.voiceVolume, DEFAULT_GAME_SETTINGS.voiceVolume),
        ghostRivalsEnabled:
          typeof parsed.ghostRivalsEnabled === 'boolean'
            ? parsed.ghostRivalsEnabled
            : DEFAULT_GAME_SETTINGS.ghostRivalsEnabled,
      };
    } catch {
      return { ...DEFAULT_GAME_SETTINGS, graphicsMode: deviceDefaultGfx };
    }
  }

  saveSettings(settings: GameSettings): GameSettings {
    const clampVol = (v: number): number => Math.max(0, Math.min(1, Math.round(v * 20) / 20));
    const graphics: GraphicsMode =
      settings.graphicsMode === 'high' || settings.graphicsMode === 'low'
        ? settings.graphicsMode
        : 'normal';
    const clean: GameSettings = {
      cameraSensitivity: Math.max(0.5, Math.min(2.0, Math.round(settings.cameraSensitivity * 10) / 10)),
      cameraShake: Boolean(settings.cameraShake),
      graphicsMode: graphics,
      cutsceneMode: settings.cutsceneMode === 'fast' ? 'fast' : 'full',
      bgmVolume: clampVol(settings.bgmVolume),
      sfxVolume: clampVol(settings.sfxVolume),
      voiceVolume: clampVol(settings.voiceVolume),
      ghostRivalsEnabled: settings.ghostRivalsEnabled !== false,
    };
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage errors
    }
    this.events.emit('settings:changed', { settings: clean });
    return clean;
  }

  private validateSnapshot(data: unknown): SaveSnapshot | null {
    if (!data || typeof data !== 'object') return null;
    const obj = data as Record<string, unknown>;
    if (obj.version !== 1) return null;

    const num = (val: unknown): number | null =>
      typeof val === 'number' && Number.isFinite(val) ? val : null;

    const playerX = num(obj.playerX);
    const playerZ = num(obj.playerZ);
    const hp = num(obj.hp);
    const maxHp = num(obj.maxHp);
    const xp = num(obj.xp);
    const survivalTime = num(obj.survivalTime);
    const killsCount = num(obj.killsCount);
    const apexKills = num(obj.apexKills);
    const powerScore = num(obj.powerScore);
    const timestamp = num(obj.timestamp);

    if (
      playerX === null ||
      playerZ === null ||
      hp === null ||
      maxHp === null ||
      xp === null ||
      survivalTime === null ||
      killsCount === null ||
      apexKills === null ||
      powerScore === null ||
      timestamp === null
    ) {
      return null;
    }

    // Dead runs must not be resumable
    if (hp <= 0 || maxHp <= 0) return null;

    // Clamp saved coordinates safely inside the island
    const dist = Math.hypot(playerX, playerZ);
    let safeX = playerX;
    let safeZ = playerZ;
    if (dist > PLAYABLE_RADIUS - 2) {
      safeX = (playerX / dist) * (PLAYABLE_RADIUS - 2);
      safeZ = (playerZ / dist) * (PLAYABLE_RADIUS - 2);
    }

    if (!Array.isArray(obj.activeDNAIds)) return null;
    const uniqueIds: AnimalId[] = [];
    for (const id of obj.activeDNAIds) {
      if (
        typeof id === 'string' &&
        id in ANIMAL_BY_ID &&
        !uniqueIds.includes(id as AnimalId) &&
        uniqueIds.length < 5
      ) {
        uniqueIds.push(id as AnimalId);
      }
    }

    const apexIds: AnimalId[] = [];
    if (Array.isArray(obj.apexDNAIds)) {
      for (const id of obj.apexDNAIds) {
        if (typeof id === 'string' && uniqueIds.includes(id as AnimalId) && !apexIds.includes(id as AnimalId)) {
          apexIds.push(id as AnimalId);
        }
      }
    }

    let zoneMutations: SavedZoneMap | undefined;
    if (obj.zoneMutations && typeof obj.zoneMutations === 'object') {
      const rawZones = obj.zoneMutations as Record<string, unknown>;
      const cleaned: SavedZoneMap = {};
      let hasAny = false;
      for (const zone of BODY_ZONES) {
        const entry = rawZones[zone as BodyZone];
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        if (typeof rec.id !== 'string' || !(rec.id in ANIMAL_BY_ID)) continue;
        const lvRaw = typeof rec.level === 'number' && Number.isFinite(rec.level) ? Math.floor(rec.level) : 1;
        const level = Math.max(1, Math.min(3, lvRaw)) as 1 | 2 | 3;
        const order = typeof rec.order === 'number' && Number.isFinite(rec.order) ? Math.max(1, Math.floor(rec.order)) : 1;
        cleaned[zone] = {
          id: rec.id as AnimalId,
          level,
          isApex: Boolean(rec.isApex),
          order,
        };
        hasAny = true;
      }
      if (hasAny) {
        zoneMutations = cleaned;
      }
    }

    const rawTime = num(obj.timeOfDay);
    const timeOfDay =
      rawTime !== null ? ((rawTime % 1) + 1) % 1 : undefined;
    const worldTier = Math.max(1, Math.floor(num(obj.worldTier) ?? 1));
    const threatLevel = Math.max(0, Math.min(5, Math.floor(num(obj.threatLevel) ?? 0)));
    const threatPoints = Math.max(0, Math.round(num(obj.threatPoints) ?? 0));
    const rivalKills = Math.max(0, Math.floor(num(obj.rivalKills) ?? 0));
    const mutagenPowerBonus = Math.max(0, Math.round(num(obj.mutagenPowerBonus) ?? 0));

    return {
      version: 1,
      playerX: safeX,
      playerZ: safeZ,
      hp: Math.min(hp, maxHp),
      maxHp,
      xp: Math.max(0, Math.round(xp)),
      activeDNAIds: uniqueIds,
      apexDNAIds: apexIds,
      zoneMutations,
      survivalTime: Math.max(0, survivalTime),
      killsCount: Math.max(0, Math.floor(killsCount)),
      apexKills: Math.max(0, Math.floor(apexKills)),
      powerScore: Math.max(0, Math.round(powerScore)),
      timeOfDay,
      worldTier,
      threatLevel,
      threatPoints,
      rivalKills,
      mutagenPowerBonus,
      isDailyChallenge: Boolean(obj.isDailyChallenge),
      timestamp,
    };
  }
}
