export const DAILY_STORAGE_KEY = 'primal_splice_daily_v1';
export const DAILY_SCORE_MULTIPLIER = 1.3;

export type DailyModifierId =
  | 'eternal_night'
  | 'extreme_storm'
  | 'tough_prey'
  | 'hunted_target'
  | 'no_passive_regen'
  | 'deep_freeze';

export interface DailyModifierDef {
  readonly id: DailyModifierId;
  readonly name: string;
  readonly shortLabel: string;
  readonly icon: string;
  readonly description: string;
  readonly accentColor: string;
}

export const DAILY_MODIFIER_POOL: readonly DailyModifierDef[] = [
  {
    id: 'eternal_night',
    name: 'Malam Abadi',
    shortLabel: 'Malam Abadi',
    icon: '🌙',
    description: 'Waktu terkunci di malam hari (+25% XP aktif)',
    accentColor: '#818cf8',
  },
  {
    id: 'extreme_storm',
    name: 'Badai Petir Ekstrem',
    shortLabel: 'Badai Ekstrem',
    icon: '⛈',
    description: 'Cuaca terkunci di STORM dengan sambaran petir lebih sering',
    accentColor: '#38bdf8',
  },
  {
    id: 'tough_prey',
    name: 'Mangsa Tangguh',
    shortLabel: 'HP Musuh 1.4x',
    icon: '🛡',
    description: 'HP seluruh hewan, Boss & Rival meningkat 1.4×',
    accentColor: '#f59e0b',
  },
  {
    id: 'hunted_target',
    name: 'Target Buruan',
    shortLabel: 'Infamy 2x',
    icon: '🎯',
    description: 'Infamy / Apex Threat naik 2× lebih cepat',
    accentColor: '#ef4444',
  },
  {
    id: 'no_passive_regen',
    name: 'Tanpa Pulih Pasif',
    shortLabel: 'No Regen',
    icon: '💔',
    description: 'Regenerasi HP pasif nonaktif (pulih hanya dari DNA/Skill)',
    accentColor: '#fb7185',
  },
  {
    id: 'deep_freeze',
    name: 'Musim Beku',
    shortLabel: 'Beku 1.8x',
    icon: '❄',
    description: 'Cold Gauge di Bioma Salju naik 1.8× lebih cepat',
    accentColor: '#7dd3fc',
  },
] as const;

export interface DailyChallengeInfo {
  readonly dateKey: string;
  readonly modifiers: readonly [DailyModifierDef, DailyModifierDef];
  readonly scoreBonusPct: number;
}

export interface DailyRecord {
  dateKey: string;
  bestPowerScore: number;
  bestSurvivalTime: number;
  attempts: number;
  victoryAchieved: boolean;
}

function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function hashDateSeed(dateKey: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < dateKey.length; i++) {
    h ^= dateKey.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic Daily Challenge coordinator:
 * - Uses today's local date (YYYY-MM-DD) to pick 2 shared challenge modifiers for all players
 * - Tracks today's local personal best score in localStorage (`primal_splice_daily_v1`)
 * - Grants a +30% Power Score multiplier when playing in Daily Challenge mode
 */
export class DailyChallengeManager {
  private activeRun = false;

  getTodayChallenge(): DailyChallengeInfo {
    const dateKey = getLocalDateKey();
    const rng = mulberry32(hashDateSeed(`primal_splice_${dateKey}`));
    const pool = [...DAILY_MODIFIER_POOL];

    const idxA = Math.floor(rng() * pool.length);
    const modA = pool.splice(idxA, 1)[0];
    const idxB = Math.floor(rng() * pool.length);
    const modB = pool[idxB];

    return {
      dateKey,
      modifiers: [modA, modB],
      scoreBonusPct: 30,
    };
  }

  isActiveRun(): boolean {
    return this.activeRun;
  }

  setActiveRun(active: boolean): void {
    this.activeRun = active;
  }

  hasModifier(id: DailyModifierId): boolean {
    if (!this.activeRun) return false;
    const mods = this.getTodayChallenge().modifiers;
    return mods[0].id === id || mods[1].id === id;
  }

  getActiveModifiers(): readonly DailyModifierDef[] {
    return this.activeRun ? this.getTodayChallenge().modifiers : [];
  }

  getScoreMultiplier(): number {
    return this.activeRun ? DAILY_SCORE_MULTIPLIER : 1.0;
  }

  getTodayRecord(): DailyRecord {
    const dateKey = getLocalDateKey();
    const empty: DailyRecord = {
      dateKey,
      bestPowerScore: 0,
      bestSurvivalTime: 0,
      attempts: 0,
      victoryAchieved: false,
    };
    try {
      const raw = window.localStorage.getItem(DAILY_STORAGE_KEY);
      if (!raw) return empty;
      const parsed = JSON.parse(raw) as Partial<DailyRecord>;
      if (!parsed || parsed.dateKey !== dateKey) return empty;
      return {
        dateKey,
        bestPowerScore: Math.max(0, Math.round(Number(parsed.bestPowerScore) || 0)),
        bestSurvivalTime: Math.max(0, Math.round(Number(parsed.bestSurvivalTime) || 0)),
        attempts: Math.max(0, Math.floor(Number(parsed.attempts) || 0)),
        victoryAchieved: Boolean(parsed.victoryAchieved),
      };
    } catch {
      return empty;
    }
  }

  recordRunResult(powerScore: number, survivalTime: number, isVictory: boolean): {
    record: DailyRecord;
    isNewDailyBest: boolean;
  } {
    const rec = this.getTodayRecord();
    const roundedScore = Math.max(0, Math.round(powerScore));
    const roundedTime = Math.max(0, Math.round(survivalTime));
    const isNewDailyBest =
      roundedScore > rec.bestPowerScore ||
      (roundedScore === rec.bestPowerScore && roundedTime > rec.bestSurvivalTime);

    const updated: DailyRecord = {
      dateKey: rec.dateKey,
      bestPowerScore: Math.max(rec.bestPowerScore, roundedScore),
      bestSurvivalTime: isNewDailyBest ? roundedTime : rec.bestSurvivalTime,
      attempts: rec.attempts + 1,
      victoryAchieved: rec.victoryAchieved || isVictory,
    };

    try {
      window.localStorage.setItem(DAILY_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage errors
    }

    return { record: updated, isNewDailyBest };
  }
}
