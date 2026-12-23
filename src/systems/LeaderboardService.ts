import type { SupabaseClient } from '@supabase/supabase-js';
import { ANIMAL_BY_ID, type AnimalId, type SpeciesId } from '../data/animals';
import { getSupabaseClient } from '../core/supabaseClient';

export const LEADERBOARD_STORAGE_KEY = 'primal_splice_leaderboard_v1';
export const MAX_LEADERBOARD_ENTRIES = 10;
export const MAX_GHOST_POOL_ENTRIES = 25;
const SUPABASE_TABLE = 'primal_splice_leaderboard';

export type LeaderboardSource = 'global' | 'local';

export interface GhostRivalCandidate {
  readonly id: string;
  readonly rank: number;
  readonly playerName: string;
  readonly powerScore: number;
  readonly dnaIds: readonly SpeciesId[];
  readonly source: LeaderboardSource;
  readonly isShadowSelf?: boolean;
}

export interface LeaderboardEntry {
  readonly id: string;
  readonly playerName: string;
  readonly powerScore: number;
  readonly survivalTime: number;
  readonly killsCount: number;
  readonly apexKills: number;
  readonly dnaIds: readonly AnimalId[];
  readonly date: string;
}

export interface LeaderboardFetchResult {
  readonly entries: readonly LeaderboardEntry[];
  readonly source: LeaderboardSource;
}

export interface SubmitRunInput {
  readonly playerName: string;
  readonly powerScore: number;
  readonly survivalTime: number;
  readonly killsCount: number;
  readonly apexKills: number;
  readonly dnaIds: readonly AnimalId[];
  /** Unique per-run identifier to prevent duplicate inserts during a single Game Over session. */
  readonly sessionId?: string;
}

export interface SubmitRunResult {
  readonly entry: LeaderboardEntry;
  readonly rank: number | null;
  readonly isNewRecord: boolean;
  readonly entries: readonly LeaderboardEntry[];
  readonly source: LeaderboardSource;
}

/**
 * Async backend-agnostic adapter interface for Primal Splice leaderboards.
 */
export interface ILeaderboardAdapter {
  getTopEntries(limit: number): Promise<LeaderboardFetchResult>;
  submitEntry(input: SubmitRunInput, maxEntries: number): Promise<SubmitRunResult>;
  clearAll(): Promise<void>;
}

interface SupabaseLeaderboardRow {
  id: string;
  player_name: string;
  power_score: number;
  survival_time: number;
  kills_count: number;
  apex_kills: number;
  dna_ids: string[] | null;
  created_at: string;
}

export function sanitizePlayerName(raw: string): string {
  const trimmed = raw.trim().slice(0, 24);
  return trimmed.length > 0 ? trimmed : 'Survivor';
}

function sanitizeDnaIds(rawIds: unknown): AnimalId[] {
  const dnaIds: AnimalId[] = [];
  if (!Array.isArray(rawIds)) return dnaIds;
  for (const id of rawIds) {
    if (typeof id === 'string' && id in ANIMAL_BY_ID && dnaIds.length < 5) {
      dnaIds.push(id as AnimalId);
    }
  }
  return dnaIds;
}

function sortLeaderboard(entries: LeaderboardEntry[]): LeaderboardEntry[] {
  return entries.sort((a, b) => {
    if (b.powerScore !== a.powerScore) return b.powerScore - a.powerScore;
    if (b.survivalTime !== a.survivalTime) return b.survivalTime - a.survivalTime;
    return b.killsCount - a.killsCount;
  });
}

function sanitizeLocalEntry(raw: unknown): LeaderboardEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || typeof o.playerName !== 'string') return null;
  if (
    typeof o.powerScore !== 'number' ||
    typeof o.survivalTime !== 'number' ||
    typeof o.killsCount !== 'number' ||
    typeof o.apexKills !== 'number'
  ) {
    return null;
  }

  return {
    id: o.id,
    playerName: sanitizePlayerName(o.playerName),
    powerScore: Math.max(0, Math.min(100000, Math.round(o.powerScore))),
    survivalTime: Math.max(0, Math.min(86400, Math.floor(o.survivalTime))),
    killsCount: Math.max(0, Math.floor(o.killsCount)),
    apexKills: Math.max(0, Math.floor(o.apexKills)),
    dnaIds: sanitizeDnaIds(o.dnaIds),
    date: typeof o.date === 'string' ? o.date : new Date().toISOString(),
  };
}

function mapSupabaseRow(row: SupabaseLeaderboardRow): LeaderboardEntry {
  return {
    id: row.id,
    playerName: sanitizePlayerName(row.player_name),
    powerScore: Math.max(0, Math.min(100000, Math.round(row.power_score))),
    survivalTime: Math.max(0, Math.min(86400, Math.floor(row.survival_time))),
    killsCount: Math.max(0, Math.floor(row.kills_count)),
    apexKills: Math.max(0, Math.floor(row.apex_kills)),
    dnaIds: sanitizeDnaIds(row.dna_ids),
    date: row.created_at,
  };
}

export class LocalStorageLeaderboardAdapter implements ILeaderboardAdapter {
  async getTopEntries(limit: number): Promise<LeaderboardFetchResult> {
    return {
      entries: this.readAll().slice(0, limit),
      source: 'local',
    };
  }

  async submitEntry(input: SubmitRunInput, maxEntries: number): Promise<SubmitRunResult> {
    const existing = this.readAll();
    const entry: LeaderboardEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      playerName: sanitizePlayerName(input.playerName),
      powerScore: Math.max(0, Math.min(100000, Math.round(input.powerScore))),
      survivalTime: Math.max(0, Math.min(86400, Math.floor(input.survivalTime))),
      killsCount: Math.max(0, Math.floor(input.killsCount)),
      apexKills: Math.max(0, Math.floor(input.apexKills)),
      dnaIds: sanitizeDnaIds(input.dnaIds),
      date: new Date().toISOString(),
    };

    const merged = sortLeaderboard([...existing, entry]).slice(0, maxEntries);
    this.writeAll(merged);

    const idx = merged.findIndex((e) => e.id === entry.id);
    const rank = idx >= 0 ? idx + 1 : null;

    return {
      entry,
      rank,
      isNewRecord: rank !== null,
      entries: merged,
      source: 'local',
    };
  }

  async clearAll(): Promise<void> {
    try {
      window.localStorage.removeItem(LEADERBOARD_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  private readAll(): LeaderboardEntry[] {
    try {
      const raw = window.localStorage.getItem(LEADERBOARD_STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const valid: LeaderboardEntry[] = [];
      for (const item of parsed) {
        const clean = sanitizeLocalEntry(item);
        if (clean) valid.push(clean);
      }
      return sortLeaderboard(valid);
    } catch {
      return [];
    }
  }

  private writeAll(entries: LeaderboardEntry[]): void {
    try {
      window.localStorage.setItem(LEADERBOARD_STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Ignore storage errors
    }
  }
}

/**
 * Primary Supabase adapter with automatic localStorage mirror & offline fallback.
 */
export class SupabaseLeaderboardAdapter implements ILeaderboardAdapter {
  private readonly localFallback = new LocalStorageLeaderboardAdapter();

  constructor(private readonly client: SupabaseClient | null = getSupabaseClient()) {}

  async getTopEntries(limit: number): Promise<LeaderboardFetchResult> {
    if (!this.client) {
      return this.localFallback.getTopEntries(limit);
    }

    try {
      const { data, error } = await this.client
        .from(SUPABASE_TABLE)
        .select('id, player_name, power_score, survival_time, kills_count, apex_kills, dna_ids, created_at')
        .order('power_score', { ascending: false })
        .order('survival_time', { ascending: false })
        .limit(limit);

      if (error || !Array.isArray(data)) {
        return this.localFallback.getTopEntries(limit);
      }

      const entries = (data as SupabaseLeaderboardRow[]).map(mapSupabaseRow);
      return { entries, source: 'global' };
    } catch {
      return this.localFallback.getTopEntries(limit);
    }
  }

  async submitEntry(input: SubmitRunInput, maxEntries: number): Promise<SubmitRunResult> {
    // Always store a local copy regardless of network state
    const localResult = await this.localFallback.submitEntry(input, maxEntries);

    if (!this.client) {
      return localResult;
    }

    const payload = {
      player_name: sanitizePlayerName(input.playerName),
      power_score: Math.max(0, Math.min(100000, Math.round(input.powerScore))),
      survival_time: Math.max(0, Math.min(86400, Math.floor(input.survivalTime))),
      kills_count: Math.max(0, Math.floor(input.killsCount)),
      apex_kills: Math.max(0, Math.floor(input.apexKills)),
      dna_ids: sanitizeDnaIds(input.dnaIds),
    };

    try {
      const { data: inserted, error: insertError } = await this.client
        .from(SUPABASE_TABLE)
        .insert(payload)
        .select('id, player_name, power_score, survival_time, kills_count, apex_kills, dna_ids, created_at')
        .single();

      if (insertError || !inserted) {
        return localResult;
      }

      const entry = mapSupabaseRow(inserted as SupabaseLeaderboardRow);
      const top = await this.getTopEntries(maxEntries);
      if (top.source !== 'global') {
        return localResult;
      }

      const idx = top.entries.findIndex((e) => e.id === entry.id);
      const rank = idx >= 0 ? idx + 1 : null;

      return {
        entry,
        rank,
        isNewRecord: rank !== null,
        entries: top.entries,
        source: 'global',
      };
    } catch {
      return localResult;
    }
  }

  async clearAll(): Promise<void> {
    await this.localFallback.clearAll();
  }
}

function normalizeComparableName(raw: string): string {
  // Strip optional [D] / [WT2] tags when comparing player identity
  return raw
    .replace(/\s*\[(D|WT\d+)\]/gi, '')
    .trim()
    .toLowerCase();
}

export class LeaderboardService {
  private readonly submittedSessions = new Map<string, Promise<SubmitRunResult>>();
  private ghostPoolCache: GhostRivalCandidate[] | null = null;
  private ghostPoolPromise: Promise<GhostRivalCandidate[]> | null = null;

  constructor(
    private readonly adapter: ILeaderboardAdapter = new SupabaseLeaderboardAdapter(),
  ) {}

  getTop10(): Promise<LeaderboardFetchResult> {
    return this.adapter.getTopEntries(MAX_LEADERBOARD_ENTRIES);
  }

  /**
   * Fetches up to Top 25 entries from Supabase (with automatic localStorage fallback),
   * sanitizes valid playable DNA loadouts, and caches the Ghost Rival pool for the session.
   */
  async fetchGhostRivalPool(forceRefresh = false): Promise<GhostRivalCandidate[]> {
    if (!forceRefresh && this.ghostPoolCache !== null) {
      return this.ghostPoolCache;
    }
    if (!forceRefresh && this.ghostPoolPromise) {
      return this.ghostPoolPromise;
    }

    const req = this.adapter
      .getTopEntries(MAX_GHOST_POOL_ENTRIES)
      .then((res) => {
        const validPool: GhostRivalCandidate[] = [];
        for (let i = 0; i < res.entries.length; i++) {
          const entry = res.entries[i];
          const cleanSpecies: SpeciesId[] = [];
          for (const id of entry.dnaIds) {
            const def = ANIMAL_BY_ID[id];
            if (def && !def.isBoss && !cleanSpecies.includes(id as SpeciesId) && cleanSpecies.length < 5) {
              cleanSpecies.push(id as SpeciesId);
            }
          }
          // Skip entries with empty/invalid DNA loadouts
          if (cleanSpecies.length === 0) continue;

          validPool.push({
            id: entry.id,
            rank: i + 1,
            playerName: entry.playerName,
            powerScore: entry.powerScore,
            dnaIds: cleanSpecies,
            source: res.source,
          });
        }
        this.ghostPoolCache = validPool;
        this.ghostPoolPromise = null;
        return validPool;
      })
      .catch(() => {
        this.ghostPoolPromise = null;
        return this.ghostPoolCache ?? [];
      });

    this.ghostPoolPromise = req;
    return req;
  }

  getCachedGhostPool(): readonly GhostRivalCandidate[] {
    return this.ghostPoolCache ?? [];
  }

  /**
   * Selects an authentic leaderboard Ghost Rival scaled to Infamy level 1..4:
   * - Lv.1-2: mid/lower half of the pool; Lv.3-4: Top 1-5 elite ranks
   * - Prioritizes distinct players; falls back to "Bayangan [Nama]" Shadow Self if leaderboard is sparse
   * - Returns null if pool is empty (caller falls back seamlessly to standard bot Rival)
   */
  pickGhostRival(
    level: number,
    currentPlayerName: string,
    usedIds: ReadonlySet<string>,
  ): GhostRivalCandidate | null {
    if (level < 1 || level >= 5) return null;
    const pool = this.ghostPoolCache;
    if (!pool || pool.length === 0) return null;

    const myNorm = normalizeComparableName(sanitizePlayerName(currentPlayerName));

    const filterUnused = (list: GhostRivalCandidate[]): GhostRivalCandidate[] => {
      const fresh = list.filter((g) => !usedIds.has(g.id));
      return fresh.length > 0 ? fresh : list;
    };

    const others = pool.filter((g) => normalizeComparableName(g.playerName) !== myNorm);
    const selfs = pool.filter((g) => normalizeComparableName(g.playerName) === myNorm);

    const pickByRankBracket = (candidates: GhostRivalCandidate[]): GhostRivalCandidate => {
      const n = candidates.length;
      if (n <= 1) return candidates[0];

      if (level >= 3) {
        // Elite Top 1..5 bracket for Lv.3-4
        const topEnd = Math.min(5, n);
        return candidates[Math.floor(Math.random() * topEnd)];
      }
      // Mid-to-lower bracket for Lv.1-2 so escalation feels natural
      const lowStart = Math.min(n - 1, Math.floor(n * 0.35));
      const span = Math.max(1, n - lowStart);
      return candidates[lowStart + Math.floor(Math.random() * span)];
    };

    if (others.length > 0) {
      const eligible = filterUnused(others);
      return pickByRankBracket(eligible);
    }

    if (selfs.length > 0) {
      const eligible = filterUnused(selfs);
      const chosen = pickByRankBracket(eligible);
      const cleanBase = chosen.playerName.replace(/\s*\[(D|WT\d+)\]/gi, '').trim() || 'Survivor';
      return {
        ...chosen,
        playerName: `Bayangan ${cleanBase}`,
        isShadowSelf: true,
      };
    }

    return null;
  }

  /** Submits a completed run with anti-double-submit protection per Game Over session. */
  submitRun(input: SubmitRunInput): Promise<SubmitRunResult> {
    if (input.sessionId) {
      const existing = this.submittedSessions.get(input.sessionId);
      if (existing) {
        return existing;
      }
    }

    const promise = this.adapter.submitEntry(input, MAX_LEADERBOARD_ENTRIES);
    if (input.sessionId) {
      this.submittedSessions.set(input.sessionId, promise);
      // Keep memory bounded across long sessions
      if (this.submittedSessions.size > 20) {
        const firstKey = this.submittedSessions.keys().next().value;
        if (firstKey) this.submittedSessions.delete(firstKey);
      }
    }

    return promise;
  }

  clear(): Promise<void> {
    this.submittedSessions.clear();
    return this.adapter.clearAll();
  }
}

export function formatSurvivalTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
