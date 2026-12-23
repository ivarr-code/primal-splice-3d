import type { EventBus } from '../core/EventBus';

/** Cumulative threat point thresholds to reach Infamy Levels 1..5. */
export const INFAMY_THRESHOLDS: readonly number[] = [0, 75, 165, 275, 400, 540];
const RIVAL_BREATHER_SEC = 12.0;

export function formatRomanWorldTier(tier: number): string {
  const n = Math.max(1, Math.floor(tier));
  const map: ReadonlyArray<[number, string]> = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rem = n;
  let out = '';
  for (const [val, sym] of map) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out || 'I';
}

export function getWorldTierScoreMultiplier(worldTier: number): number {
  return 1 + Math.max(0, worldTier - 1) * 0.5;
}

export function getWorldTierHpMultiplier(worldTier: number): number {
  return 1 + Math.max(0, worldTier - 1) * 0.55;
}

export function getWorldTierAttackMultiplier(worldTier: number): number {
  return 1 + Math.max(0, worldTier - 1) * 0.35;
}

export function getWorldTierSpeedMultiplier(worldTier: number): number {
  return Math.min(1.42, 1 + Math.max(0, worldTier - 1) * 0.08);
}

/**
 * Tracks the player's Apex Infamy / Threat progression (Level 0 -> 5) and World Tier (Endless Loop):
 * - Accumulates heat from killing Tier 1/2/3 wildlife, Biome Bosses, reaching 5/5 DNA, and Purging
 * - Triggers Rival Chimera hunters at Levels 1..4 with a 12-second recovery breather between hunts
 * - Triggers the True Final Boss (Prime Sovereign Chimera) at Level 5
 */
export class InfamySystem {
  private worldTier = 1;
  private threatLevel = 0;
  private threatPoints = 0;
  private rivalKills = 0;
  private highestSpawnedLevel = 0;
  private breatherTimer = 0;
  private rivalActive = false;
  private primeActive = false;
  private threatMultiplier = 1.0;
  private fullSlotsRewarded = false;

  constructor(private readonly events: EventBus) {}

  setThreatMultiplier(mult: number): void {
    this.threatMultiplier = Math.max(0.5, Math.min(4.0, mult));
  }

  getWorldTier(): number {
    return this.worldTier;
  }

  getThreatLevel(): number {
    return this.threatLevel;
  }

  getThreatPoints(): number {
    return this.threatPoints;
  }

  getRivalKills(): number {
    return this.rivalKills;
  }

  getScoreMultiplier(): number {
    return getWorldTierScoreMultiplier(this.worldTier);
  }

  resetForNewRun(): void {
    this.worldTier = 1;
    this.threatLevel = 0;
    this.threatPoints = 0;
    this.rivalKills = 0;
    this.highestSpawnedLevel = 0;
    this.breatherTimer = 0;
    this.rivalActive = false;
    this.primeActive = false;
    this.fullSlotsRewarded = false;
    this.broadcast();
  }

  restoreState(
    worldTier: number,
    threatLevel: number,
    threatPoints: number,
    rivalKills: number,
  ): void {
    this.worldTier = Math.max(1, Math.floor(worldTier || 1));
    this.threatLevel = Math.max(0, Math.min(5, Math.floor(threatLevel || 0)));
    this.threatPoints = Math.max(0, Math.round(threatPoints || 0));
    this.rivalKills = Math.max(0, Math.floor(rivalKills || 0));
    // Allow re-triggering current level's hunter after a short grace breather if none active
    this.highestSpawnedLevel = Math.max(0, this.threatLevel - 1);
    this.breatherTimer = this.threatLevel > 0 ? 6.0 : 0;
    this.rivalActive = false;
    this.primeActive = false;
    this.fullSlotsRewarded = false;
    this.broadcast();
  }

  /** Resets Infamy to 0 and escalates World Tier for Endless Loop. */
  advanceWorldTier(): number {
    this.worldTier += 1;
    this.threatLevel = 0;
    this.threatPoints = 0;
    this.highestSpawnedLevel = 0;
    this.breatherTimer = 0;
    this.rivalActive = false;
    this.primeActive = false;
    this.fullSlotsRewarded = false;
    this.broadcast();
    return this.worldTier;
  }

  addThreatFromKill(tier: 1 | 2 | 3, isBoss: boolean): void {
    const base = isBoss ? 55 : tier === 3 ? 28 : tier === 2 ? 14 : 4;
    this.addPoints(Math.round(base * this.threatMultiplier));
  }

  addThreatFromMutation(filledSlots: number, isPurge: boolean): void {
    if (isPurge) {
      this.addPoints(22);
    } else if (filledSlots >= 5 && !this.fullSlotsRewarded) {
      this.fullSlotsRewarded = true;
      this.addPoints(25);
    }
  }

  markRivalSpawned(level: number, isPrime: boolean): void {
    this.highestSpawnedLevel = Math.max(this.highestSpawnedLevel, level);
    this.rivalActive = !isPrime;
    this.primeActive = isPrime;
    this.broadcast();
  }

  markRivalDefeated(level: number, isPrime: boolean): void {
    this.rivalActive = false;
    this.primeActive = false;
    this.rivalKills += 1;

    if (!isPrime) {
      // Defeating a Rival Lv.1..4 propels Threat straight to the next Infamy Level after a 12s breather!
      const nextLv = Math.min(5, Math.max(this.threatLevel + 1, level + 1));
      this.threatLevel = nextLv;
      this.threatPoints = Math.max(this.threatPoints, INFAMY_THRESHOLDS[nextLv]);
      this.breatherTimer = RIVAL_BREATHER_SEC;
    }

    this.broadcast();
  }

  update(dt: number, hasActiveEncounter: boolean): number | null {
    if (hasActiveEncounter) return null;

    if (this.breatherTimer > 0) {
      this.breatherTimer = Math.max(0, this.breatherTimer - dt);
      return null;
    }

    // Trigger next Rival Chimera (Lv.1..4) or Prime Sovereign (Lv.5) sequentially
    const nextToSpawn = this.highestSpawnedLevel + 1;
    if (nextToSpawn <= 5 && this.threatLevel >= nextToSpawn) {
      return nextToSpawn;
    }

    return null;
  }

  broadcast(): void {
    const prevThreshold = INFAMY_THRESHOLDS[Math.min(this.threatLevel, 5)] ?? 0;
    const nextThreshold =
      this.threatLevel < 5 ? INFAMY_THRESHOLDS[this.threatLevel + 1] : INFAMY_THRESHOLDS[5];
    this.events.emit('infamy:changed', {
      threatLevel: this.threatLevel,
      threatPoints: this.threatPoints,
      prevThreshold,
      nextThreshold,
      worldTier: this.worldTier,
      rivalActive: this.rivalActive,
      primeActive: this.primeActive,
    });
  }

  private addPoints(delta: number): void {
    if (delta <= 0) return;
    // Cap points slightly before Level 5 until Rival Lv.4 is defeated
    const maxCap = this.highestSpawnedLevel >= 4 ? INFAMY_THRESHOLDS[5] : INFAMY_THRESHOLDS[4];
    this.threatPoints = Math.min(maxCap, this.threatPoints + delta);

    let computedLevel = this.threatLevel;
    for (let lv = 1; lv <= 5; lv++) {
      if (lv === 5 && this.highestSpawnedLevel < 4) break;
      if (this.threatPoints >= INFAMY_THRESHOLDS[lv]) {
        computedLevel = Math.max(computedLevel, lv);
      }
    }
    this.threatLevel = computedLevel;
    this.broadcast();
  }
}
