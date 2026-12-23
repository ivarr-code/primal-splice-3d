import {
  ANIMALS,
  BOSS_ANIMALS,
  hexToCss,
  SYNERGIES,
  TIER_COLORS,
  type AnimalData,
  type BossId,
  type SpeciesId,
  type SynergyDef,
  type SynergyId,
} from '../data/animals';
import type { EventBus } from '../core/EventBus';

export const CODEX_STORAGE_KEY = 'primal_splice_codex_v1';

export type AchievementId =
  | 'first_mutation'
  | 'perfect_chimera'
  | 'hard_choice'
  | 'synergy_master'
  | 'beast_form'
  | 'night_hunter'
  | 'boss_slayer'
  | 'glacier_conqueror'
  | 'apex_evolution'
  | 'genetics_collector'
  | 'rival_hunter'
  | 'shadow_slayer'
  | 'island_sovereign'
  | 'beyond_limits';

export interface AchievementDef {
  readonly id: AchievementId;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
}

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  {
    id: 'first_mutation',
    title: 'Mutasi Pertama',
    description: 'Serap DNA hewan untuk pertama kalinya.',
    icon: '🧬',
  },
  {
    id: 'perfect_chimera',
    title: 'Chimera Sempurna',
    description: 'Isi seluruh 5/5 slot DNA secara bersamaan.',
    icon: '⚡',
  },
  {
    id: 'hard_choice',
    title: 'Pilihan Berat',
    description: 'Lakukan Purge & Splice saat seluruh slot DNA penuh.',
    icon: '🔄',
  },
  {
    id: 'synergy_master',
    title: 'Ahli Sinergi',
    description: 'Aktifkan minimal 1 Sinergi Mutasi.',
    icon: '★',
  },
  {
    id: 'beast_form',
    title: 'Wujud Buas',
    description: 'Berubah ke postur buas Quadruped (4 kaki) atau Hunched (kekar).',
    icon: '🐾',
  },
  {
    id: 'night_hunter',
    title: 'Pemburu Malam',
    description: 'Kalahkan 5 hewan pada malam hari dalam satu run.',
    icon: '🌙',
  },
  {
    id: 'boss_slayer',
    title: 'Penakluk Boss',
    description: 'Kalahkan salah satu Boss Bioma pulau.',
    icon: '🏆',
  },
  {
    id: 'glacier_conqueror',
    title: 'Penakluk Gletser',
    description: 'Kalahkan Frost Mammoth penguasa Puncak Salju & Gletser.',
    icon: '❄️',
  },
  {
    id: 'apex_evolution',
    title: 'Evolusi Apex',
    description: 'Serap Apex DNA Orb hasil buruan Boss Bioma.',
    icon: '👑',
  },
  {
    id: 'genetics_collector',
    title: 'Kolektor Genetika',
    description: 'Buka seluruh 24 spesies playable di DNA Codex.',
    icon: '📖',
  },
  {
    id: 'rival_hunter',
    title: 'Pemburu Rival',
    description: 'Kalahkan minimal 1 Rival Chimera yang memburumu.',
    icon: '⚔️',
  },
  {
    id: 'shadow_slayer',
    title: 'Penakluk Bayangan',
    description: 'Kalahkan 1 Ghost Rival dari Leaderboard Global.',
    icon: '👻',
  },
  {
    id: 'island_sovereign',
    title: 'Penguasa Pulau',
    description: 'Kalahkan Prime Sovereign Chimera dan raih Victory.',
    icon: '👑',
  },
  {
    id: 'beyond_limits',
    title: 'Melampaui Batas',
    description: 'Masuki Endless Loop World Tier II atau lebih tinggi.',
    icon: '🔥',
  },
] as const;

export interface SpeciesCodexRecord {
  discovered: boolean;
  apexUnlocked: boolean;
  timesAbsorbed: number;
  timesDefeated: number;
}

export interface BossCodexRecord {
  discovered: boolean;
  timesDefeated: number;
}

export interface UnlockRecord {
  unlocked: boolean;
  unlockedAt?: string;
}

export interface EndgameCodexRecord {
  rivalDiscovered: boolean;
  rivalDefeated: number;
  ghostDefeated: number;
  primeDiscovered: boolean;
  primeDefeated: number;
  highestWorldTier: number;
}

export interface CodexState {
  version: 1;
  species: Record<SpeciesId, SpeciesCodexRecord>;
  bosses: Record<BossId, BossCodexRecord>;
  synergies: Record<SynergyId, UnlockRecord>;
  achievements: Record<AchievementId, UnlockRecord>;
  endgame: EndgameCodexRecord;
}

function createEmptyCodexState(): CodexState {
  const species = {} as Record<SpeciesId, SpeciesCodexRecord>;
  for (const a of ANIMALS) {
    species[a.id as SpeciesId] = {
      discovered: false,
      apexUnlocked: false,
      timesAbsorbed: 0,
      timesDefeated: 0,
    };
  }

  const bosses = {} as Record<BossId, BossCodexRecord>;
  for (const b of BOSS_ANIMALS) {
    bosses[b.id as BossId] = {
      discovered: false,
      timesDefeated: 0,
    };
  }

  const synergies = {} as Record<SynergyId, UnlockRecord>;
  for (const s of SYNERGIES) {
    synergies[s.id] = { unlocked: false };
  }

  const achievements = {} as Record<AchievementId, UnlockRecord>;
  for (const ach of ACHIEVEMENTS) {
    achievements[ach.id] = { unlocked: false };
  }

  return {
    version: 1,
    species,
    bosses,
    synergies,
    achievements,
    endgame: {
      rivalDiscovered: false,
      rivalDefeated: 0,
      ghostDefeated: 0,
      primeDiscovered: false,
      primeDefeated: 0,
      highestWorldTier: 1,
    },
  };
}

/**
 * Permanent cross-run progression tracker for Primal Splice:
 * - 10 playable species + Apex unlock status & absorb/defeat counters
 * - 2 Biome Bosses + defeat counters
 * - 6 Mutation Synergies
 * - 8 Lightweight Achievements
 * Persisted independently in localStorage (`primal_splice_codex_v1`).
 */
export class CodexManager {
  private state: CodexState;
  private nightKillsInRun = 0;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(private readonly events: EventBus) {
    this.state = this.load();

    this.unsubscribers.push(
      this.events.on('DNA_COLLECTED', ({ animal, isApex }) =>
        this.recordDnaAbsorbed(animal, isApex),
      ),
      this.events.on('combat:animalDefeated', ({ animal, isNight }) =>
        this.recordDefeat(animal, Boolean(isNight)),
      ),
      this.events.on('mutation:spliced', ({ isPurge }) => {
        if (isPurge) {
          this.tryUnlockAchievement('hard_choice');
        }
      }),
      this.events.on('mutation:changed', ({ activeDNA, activeSynergies, stats }) => {
        this.recordMutationState(activeDNA, activeSynergies, stats.posture);
      }),
      this.events.on('rival:defeated', ({ isPrime, isGhost }) => {
        this.recordEndgameDefeat(isPrime, Boolean(isGhost));
      }),
      this.events.on('worldTier:advanced', ({ worldTier }) => {
        if (worldTier > this.state.endgame.highestWorldTier) {
          this.state.endgame.highestWorldTier = worldTier;
          this.saveAndBroadcast();
        }
        if (worldTier >= 2) {
          this.tryUnlockAchievement('beyond_limits');
        }
      }),
    );
  }

  getState(): Readonly<CodexState> {
    return this.state;
  }

  resetRunTrackers(): void {
    this.nightKillsInRun = 0;
  }

  getCompletionStats(): {
    percent: number;
    speciesDiscovered: number;
    bossesDiscovered: number;
    synergiesUnlocked: number;
    achievementsUnlocked: number;
    totalUnlocked: number;
    totalPossible: number;
  } {
    let speciesDiscovered = 0;
    for (const a of ANIMALS) {
      if (this.state.species[a.id as SpeciesId]?.discovered) speciesDiscovered++;
    }

    let bossesDiscovered = 0;
    for (const b of BOSS_ANIMALS) {
      if (this.state.bosses[b.id as BossId]?.discovered) bossesDiscovered++;
    }
    if (this.state.endgame.rivalDiscovered) bossesDiscovered++;
    if (this.state.endgame.primeDiscovered) bossesDiscovered++;

    let synergiesUnlocked = 0;
    for (const s of SYNERGIES) {
      if (this.state.synergies[s.id]?.unlocked) synergiesUnlocked++;
    }

    let achievementsUnlocked = 0;
    for (const ach of ACHIEVEMENTS) {
      if (this.state.achievements[ach.id]?.unlocked) achievementsUnlocked++;
    }

    const totalPossible =
      ANIMALS.length + BOSS_ANIMALS.length + 2 + SYNERGIES.length + ACHIEVEMENTS.length;
    const totalUnlocked =
      speciesDiscovered + bossesDiscovered + synergiesUnlocked + achievementsUnlocked;
    const percent = Math.round((totalUnlocked / Math.max(1, totalPossible)) * 100);

    return {
      percent,
      speciesDiscovered,
      bossesDiscovered,
      synergiesUnlocked,
      achievementsUnlocked,
      totalUnlocked,
      totalPossible,
    };
  }

  getCompletionPercent(): number {
    return this.getCompletionStats().percent;
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
  }

  private recordDnaAbsorbed(animal: AnimalData, isApex: boolean): void {
    if (animal.isBoss) return;
    const rec = this.state.species[animal.id as SpeciesId];
    if (!rec) return;

    let changed = false;
    rec.timesAbsorbed += 1;
    changed = true;

    if (!rec.discovered) {
      rec.discovered = true;
      this.events.emit('codex:unlock', {
        kind: 'species',
        title: `Codex Terbuka: ${animal.name}`,
        subtitle: `Tier ${animal.tier} • ${animal.skill.name}`,
        accentColor: hexToCss(TIER_COLORS[animal.tier]),
      });
    }

    if (isApex && !rec.apexUnlocked) {
      rec.apexUnlocked = true;
      this.events.emit('codex:unlock', {
        kind: 'apex',
        title: `Apex Codex: ${animal.name}`,
        subtitle: 'Varian Apex (+20% Stat & +350 PWR)',
        accentColor: '#fbbf24',
      });
    }

    if (changed) {
      this.saveAndBroadcast();
    }

    this.tryUnlockAchievement('first_mutation');
    if (isApex) {
      this.tryUnlockAchievement('apex_evolution');
    }

    // Check if all 10 playable species are discovered
    if (ANIMALS.every((a) => this.state.species[a.id as SpeciesId]?.discovered)) {
      this.tryUnlockAchievement('genetics_collector');
    }
  }

  private recordDefeat(animal: AnimalData, isNight: boolean): void {
    if (animal.isBoss) {
      const bossRec = this.state.bosses[animal.id as BossId];
      if (bossRec) {
        bossRec.timesDefeated += 1;
        if (!bossRec.discovered) {
          bossRec.discovered = true;
          this.events.emit('codex:unlock', {
            kind: 'boss',
            title: `Boss Codex: ${animal.name}`,
            subtitle: `Penguasa Zona ${animal.biomeZone} ditaklukkan!`,
            accentColor:
              animal.id === 'boss_emperor_scorpion'
                ? '#c026d3'
                : animal.id === 'boss_frost_mammoth'
                  ? '#38bdf8'
                  : '#f97316',
          });
        }
        this.saveAndBroadcast();
      }
      this.tryUnlockAchievement('boss_slayer');
      if (animal.id === 'boss_frost_mammoth') {
        this.tryUnlockAchievement('glacier_conqueror');
      }
    } else {
      const spRec = this.state.species[animal.id as SpeciesId];
      if (spRec) {
        spRec.timesDefeated += 1;
        this.save();
      }
    }

    if (isNight) {
      this.nightKillsInRun += 1;
      if (this.nightKillsInRun >= 5) {
        this.tryUnlockAchievement('night_hunter');
      }
    }
  }

  private recordMutationState(
    activeDNA: readonly AnimalData[],
    activeSynergies: readonly SynergyDef[],
    posture: string,
  ): void {
    let changed = false;

    for (let i = 0; i < activeSynergies.length; i++) {
      const syn = activeSynergies[i];
      const rec = this.state.synergies[syn.id];
      if (rec && !rec.unlocked) {
        rec.unlocked = true;
        rec.unlockedAt = new Date().toISOString();
        changed = true;
        this.events.emit('codex:unlock', {
          kind: 'synergy',
          title: `Sinergi Terbuka: ${syn.name}`,
          subtitle: syn.description,
          accentColor: syn.accentColor,
        });
      }
    }

    if (changed) {
      this.saveAndBroadcast();
    }

    if (activeDNA.length >= 5) {
      this.tryUnlockAchievement('perfect_chimera');
    }
    if (activeSynergies.length >= 1) {
      this.tryUnlockAchievement('synergy_master');
    }
    if (posture === 'quadruped' || posture === 'hunched') {
      this.tryUnlockAchievement('beast_form');
    }
  }

  private recordEndgameDefeat(isPrime: boolean, isGhost = false): void {
    if (isPrime) {
      this.state.endgame.primeDefeated += 1;
      if (!this.state.endgame.primeDiscovered) {
        this.state.endgame.primeDiscovered = true;
        this.events.emit('codex:unlock', {
          kind: 'boss',
          title: 'Codex Terbuka: Prime Sovereign',
          subtitle: 'True Final Boss Pulau telah ditaklukkan!',
          accentColor: '#fbbf24',
        });
      }
      this.saveAndBroadcast();
      this.tryUnlockAchievement('island_sovereign');
    } else {
      this.state.endgame.rivalDefeated += 1;
      if (isGhost) {
        this.state.endgame.ghostDefeated += 1;
      }
      if (!this.state.endgame.rivalDiscovered) {
        this.state.endgame.rivalDiscovered = true;
        this.events.emit('codex:unlock', {
          kind: 'boss',
          title: 'Codex Terbuka: Rival Chimera',
          subtitle: 'Pemburu chimera Apex tercatat di Codex!',
          accentColor: isGhost ? '#38e8ff' : '#ef4444',
        });
      }
      this.saveAndBroadcast();
      this.tryUnlockAchievement('rival_hunter');
      if (isGhost) {
        this.tryUnlockAchievement('shadow_slayer');
      }
    }
  }

  private tryUnlockAchievement(id: AchievementId): void {
    const rec = this.state.achievements[id];
    if (!rec || rec.unlocked) return;

    rec.unlocked = true;
    rec.unlockedAt = new Date().toISOString();
    this.saveAndBroadcast();

    const def = ACHIEVEMENTS.find((a) => a.id === id);
    if (def) {
      this.events.emit('codex:unlock', {
        kind: 'achievement',
        title: `Pencapaian: ${def.title}`,
        subtitle: def.description,
        accentColor: '#fbbf24',
      });
    }
  }

  private saveAndBroadcast(): void {
    this.save();
    this.events.emit('codex:updated', { percent: this.getCompletionPercent() });
  }

  private save(): void {
    try {
      window.localStorage.setItem(CODEX_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage restrictions
    }
  }

  private load(): CodexState {
    const base = createEmptyCodexState();
    try {
      const raw = window.localStorage.getItem(CODEX_STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw) as Partial<CodexState>;
      if (!parsed || parsed.version !== 1) return base;

      if (parsed.species && typeof parsed.species === 'object') {
        for (const a of ANIMALS) {
          const id = a.id as SpeciesId;
          const src = parsed.species[id];
          if (src && typeof src === 'object') {
            base.species[id] = {
              discovered: Boolean(src.discovered),
              apexUnlocked: Boolean(src.apexUnlocked),
              timesAbsorbed: Math.max(0, Math.floor(Number(src.timesAbsorbed) || 0)),
              timesDefeated: Math.max(0, Math.floor(Number(src.timesDefeated) || 0)),
            };
          }
        }
      }

      if (parsed.bosses && typeof parsed.bosses === 'object') {
        for (const b of BOSS_ANIMALS) {
          const id = b.id as BossId;
          const src = parsed.bosses[id];
          if (src && typeof src === 'object') {
            base.bosses[id] = {
              discovered: Boolean(src.discovered),
              timesDefeated: Math.max(0, Math.floor(Number(src.timesDefeated) || 0)),
            };
          }
        }
      }

      if (parsed.synergies && typeof parsed.synergies === 'object') {
        for (const s of SYNERGIES) {
          const src = parsed.synergies[s.id];
          if (src && typeof src === 'object') {
            base.synergies[s.id] = {
              unlocked: Boolean(src.unlocked),
              unlockedAt: typeof src.unlockedAt === 'string' ? src.unlockedAt : undefined,
            };
          }
        }
      }

      if (parsed.achievements && typeof parsed.achievements === 'object') {
        for (const ach of ACHIEVEMENTS) {
          const src = parsed.achievements[ach.id];
          if (src && typeof src === 'object') {
            base.achievements[ach.id] = {
              unlocked: Boolean(src.unlocked),
              unlockedAt: typeof src.unlockedAt === 'string' ? src.unlockedAt : undefined,
            };
          }
        }
      }

      if (parsed.endgame && typeof parsed.endgame === 'object') {
        const eg = parsed.endgame as Partial<EndgameCodexRecord>;
        base.endgame = {
          rivalDiscovered: Boolean(eg.rivalDiscovered),
          rivalDefeated: Math.max(0, Math.floor(Number(eg.rivalDefeated) || 0)),
          ghostDefeated: Math.max(0, Math.floor(Number(eg.ghostDefeated) || 0)),
          primeDiscovered: Boolean(eg.primeDiscovered),
          primeDefeated: Math.max(0, Math.floor(Number(eg.primeDefeated) || 0)),
          highestWorldTier: Math.max(1, Math.floor(Number(eg.highestWorldTier) || 1)),
        };
      }
    } catch {
      return base;
    }
    return base;
  }
}
