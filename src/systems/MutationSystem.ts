import {
  ANIMAL_BY_ID,
  hexToCss,
  SYNERGIES,
  TIER_COLORS,
  type AnimalData,
  type AnimalId,
  type SynergyDef,
} from '../data/animals';
import type { ComputedPlayerStats, EventBus } from '../core/EventBus';
import type { EntityManager } from '../entities/EntityManager';
import type { Player } from '../entities/Player';
import type { CameraRig } from './CameraRig';
import { ChimeraRigBuilder } from './ChimeraRigBuilder';

export const MAX_DNA_SLOTS = 5;

const BASE_MAX_HP = 100;
const BASE_ATTACK = 18;
const BASE_SPEED = 10.5;
const BASE_CRIT = 0.05;

export interface MutationEvaluation {
  stats: ComputedPlayerStats;
  synergies: SynergyDef[];
  powerScore: number;
  visualScale: number;
  cameraScale: number;
  skillSlots: AnimalData[];
}

/**
 * Owns the player's 5-slot Chimera DNA inventory, duplicate conversion rule,
 * Purge & Splice workflow at 5/5 capacity, dynamic stat/synergy/Power Score evaluation,
 * and 3D rig + camera scale synchronization.
 */
export class MutationSystem {
  private readonly rigBuilder = new ChimeraRigBuilder();
  private readonly activeDNA: AnimalData[] = [];
  private readonly unsubscribers: Array<() => void> = [];

  private pendingIncoming: AnimalData | null = null;
  private currentEval: MutationEvaluation;

  constructor(
    private readonly player: Player,
    private readonly cameraRig: CameraRig,
    private readonly entities: EntityManager,
    private readonly events: EventBus,
  ) {
    this.currentEval = this.evaluateDnaList(this.activeDNA);
    this.applyEvaluation(false);

    this.unsubscribers.push(
      this.events.on('DNA_COLLECTED', ({ animal }) => this.handleDnaCollected(animal)),
      this.events.on('player:respawned', () => this.resetMutations()),
    );
  }

  getActiveDNA(): readonly AnimalData[] {
    return this.activeDNA;
  }

  getSkillSlots(): readonly AnimalData[] {
    return this.currentEval.skillSlots;
  }

  getPowerScore(): number {
    return this.currentEval.powerScore;
  }

  isPurgeModalOpen(): boolean {
    return this.pendingIncoming !== null;
  }

  /** Evaluates stats, active synergies, Power Score, and top-3 skills for any DNA list. */
  evaluateDnaList(dnaList: readonly AnimalData[]): MutationEvaluation {
    const idSet = new Set<AnimalId>(dnaList.map((d) => d.id));

    let maxHpFlat = 0;
    let attackPct = 0;
    let speedPct = 0;
    let armorPct = 0;
    let critChance = BASE_CRIT;
    let dotDurationMult = 1.0;
    let powerScore = 0;

    for (let i = 0; i < dnaList.length; i++) {
      const animal = dnaList[i];
      const b = animal.statBonuses;
      maxHpFlat += b.maxHpFlat ?? 0;
      attackPct += b.attackPct ?? 0;
      speedPct += b.speedPct ?? 0;
      armorPct += b.armorPct ?? 0;
      critChance += b.critChance ?? 0;
      powerScore += animal.powerValue;
    }

    const activeSynergies: SynergyDef[] = [];
    let allStatsMult = 1.0;

    for (let i = 0; i < SYNERGIES.length; i++) {
      const syn = SYNERGIES[i];
      if (!syn.check(idSet, dnaList.length)) continue;

      activeSynergies.push(syn);
      powerScore += syn.powerBonus;

      switch (syn.id) {
        case 'sky_hunter':
          speedPct += 0.15;
          attackPct += 0.1;
          break;
        case 'armored_juggernaut':
          armorPct += 0.2;
          maxHpFlat += 40;
          break;
        case 'venom_stalker':
          critChance += 0.15;
          dotDurationMult *= 1.5;
          break;
        case 'apex_chimera':
          allStatsMult = 1.15;
          break;
      }
    }

    const maxHp = Math.round((BASE_MAX_HP + maxHpFlat) * allStatsMult);
    const attack = Math.round(BASE_ATTACK * (1 + attackPct) * allStatsMult);
    const speed = BASE_SPEED * (1 + speedPct) * allStatsMult;
    const armor = Math.min(0.75, (armorPct + (allStatsMult > 1 ? 0.15 : 0)));
    const finalCrit = Math.min(0.85, critChance + (allStatsMult > 1 ? 0.15 : 0));

    // Add slot synergy depth score
    powerScore += dnaList.length * 30;

    // Pick up to 3 active skills: highest tier first, then most recently acquired
    const indexed = dnaList.map((animal, idx) => ({ animal, idx }));
    indexed.sort((a, b) => {
      if (b.animal.tier !== a.animal.tier) return b.animal.tier - a.animal.tier;
      return b.idx - a.idx;
    });
    const skillSlots = indexed.slice(0, 3).map((entry) => entry.animal);

    const count = dnaList.length;
    const visualScale = 1.0 + count * 0.07; // 1.0 -> 1.35 at 5 DNA
    const cameraScale = 1.0 + count * 0.095; // 8.0 -> ~11.8 units at 5 DNA

    return {
      stats: {
        maxHp,
        attack,
        speed,
        armor,
        critChance: finalCrit,
        dotDurationMult,
      },
      synergies: activeSynergies,
      powerScore,
      visualScale,
      cameraScale,
      skillSlots,
    };
  }

  confirmPurgeAndSplice(replaceIndex: number): void {
    if (!this.pendingIncoming) return;
    if (replaceIndex < 0 || replaceIndex >= this.activeDNA.length) return;

    const incoming = this.pendingIncoming;
    const removed = this.activeDNA[replaceIndex];
    this.pendingIncoming = null;

    this.activeDNA[replaceIndex] = incoming;

    // Grant Purge Bonus Bio-Mass compensation
    const purgeBonus = Math.round(removed.xpReward * 0.75 + 30);
    this.player.addXp(purgeBonus);

    this.rebuildAndBroadcast(true, incoming);
    this.events.emit('mutation:spliced', {
      animal: incoming,
      synergyCount: this.currentEval.synergies.length,
      isPurge: true,
    });
    this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
    this.events.emit('mutation:modalClosed', {});
    this.events.emit('hud:toast', {
      message: `Purge ${removed.name} → Splice ${incoming.name} (+${purgeBonus} XP)`,
      accentColor: hexToCss(TIER_COLORS[incoming.tier]),
    });
  }

  /** Restores saved DNA IDs cleanly when resuming a persisted run. */
  restoreFromIds(dnaIds: readonly AnimalId[]): void {
    if (this.pendingIncoming) {
      this.pendingIncoming = null;
      this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
      this.events.emit('mutation:modalClosed', {});
    }

    this.activeDNA.length = 0;
    for (const id of dnaIds) {
      const data = ANIMAL_BY_ID[id];
      if (data && !this.activeDNA.some((d) => d.id === id) && this.activeDNA.length < MAX_DNA_SLOTS) {
        this.activeDNA.push(data);
      }
    }

    this.rebuildAndBroadcast(false, null);
  }

  cancelPurge(): void {
    if (!this.pendingIncoming) return;

    const incoming = this.pendingIncoming;
    this.pendingIncoming = null;

    const fallbackXp = Math.max(10, Math.round(incoming.xpReward * 0.4));
    this.player.addXp(fallbackXp);

    this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
    this.events.emit('mutation:modalClosed', {});
    this.events.emit('hud:toast', {
      message: `Mutasi ${incoming.name} ditolak (+${fallbackXp} XP Bio-Mass)`,
      accentColor: '#94a3b8',
    });
  }

  resetMutations(): void {
    if (this.pendingIncoming) {
      this.pendingIncoming = null;
      this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
      this.events.emit('mutation:modalClosed', {});
    }

    this.activeDNA.length = 0;
    this.rebuildAndBroadcast(false, null);
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.rigBuilder.dispose();
  }

  private handleDnaCollected(animal: AnimalData): void {
    // Rule 1: Duplicate species -> Bio-Mass bonus + 15% Max HP heal
    const alreadyOwned = this.activeDNA.some((d) => d.id === animal.id);
    if (alreadyOwned) {
      const bonusXp = Math.max(10, Math.round(animal.xpReward * 0.85));
      const healAmount = Math.round(this.player.maxHp * 0.15);
      this.player.addXp(bonusXp);
      this.player.heal(healAmount);

      this.entities.spawnImpactParticles(
        {
          x: this.player.position.x,
          y: this.player.position.y + 1.1,
          z: this.player.position.z,
        },
        0x4ade80,
        14,
        5.5,
      );

      this.events.emit('mutation:duplicate', { animal });
      this.events.emit('hud:toast', {
        message: `DNA Duplikat (${animal.name}): +${bonusXp} XP & Pulih +${healAmount} HP`,
        accentColor: '#4ade80',
      });
      return;
    }

    // Rule 2: Room in 5-slot rig -> immediate splice & rebuild
    if (this.activeDNA.length < MAX_DNA_SLOTS) {
      this.activeDNA.push(animal);
      this.rebuildAndBroadcast(true, animal);

      const synCount = this.currentEval.synergies.length;
      this.events.emit('mutation:spliced', {
        animal,
        synergyCount: synCount,
        isPurge: false,
      });
      const synSuffix =
        synCount > 0 ? ` • ${synCount} Sinergi Aktif!` : ` • PWR ${this.currentEval.powerScore}`;
      this.events.emit('hud:toast', {
        message: `Mutasi Aktif: ${animal.name} (${this.activeDNA.length}/5)${synSuffix}`,
        accentColor: hexToCss(TIER_COLORS[animal.tier]),
      });
      return;
    }

    // Rule 3: Full (5/5) -> slow-motion & open Purge/Splice Modal
    this.pendingIncoming = animal;
    this.events.emit('engine:timeScaleChanged', { timeScale: 0.08 });

    const currentPowerScore = this.currentEval.powerScore;
    this.events.emit('mutation:purgeRequired', {
      incoming: animal,
      activeDNA: [...this.activeDNA],
      currentPowerScore,
      previewReplace: (replaceIndex: number) => {
        const candidate = [...this.activeDNA];
        candidate[replaceIndex] = animal;
        const evaluated = this.evaluateDnaList(candidate);
        return {
          newPowerScore: evaluated.powerScore,
          powerDelta: evaluated.powerScore - currentPowerScore,
          synergies: evaluated.synergies,
        };
      },
    });
  }

  private rebuildAndBroadcast(spawnVfx: boolean, catalyst: AnimalData | null): void {
    this.currentEval = this.evaluateDnaList(this.activeDNA);
    this.applyEvaluation(spawnVfx, catalyst);
  }

  private applyEvaluation(spawnVfx: boolean, catalyst: AnimalData | null = null): void {
    const { stats, synergies, powerScore, visualScale, cameraScale, skillSlots } = this.currentEval;

    // Rebuild modular 3D chimera rig cleanly (old meshes disposed first)
    const animHandles = this.rigBuilder.rebuild(this.player.sockets, this.activeDNA);
    this.player.setChimeraRig(animHandles, visualScale);
    this.player.applyComputedStats(stats);

    // Sync camera scaleFactor smoothly
    this.cameraRig.scaleFactor = cameraScale;
    this.events.emit('camera:scaleChanged', { scaleFactor: cameraScale });

    // Sync fixed 5-slot array for HUD
    const paddedSlots: Array<AnimalData | null> = [null, null, null, null, null];
    for (let i = 0; i < MAX_DNA_SLOTS; i++) {
      paddedSlots[i] = this.activeDNA[i] ?? null;
    }

    this.events.emit('player:dnaChanged', {
      filledCount: this.activeDNA.length,
      maxSlots: MAX_DNA_SLOTS,
      slots: paddedSlots,
    });

    this.events.emit('mutation:changed', {
      activeDNA: [...this.activeDNA],
      stats,
      activeSynergies: synergies,
      powerScore,
      visualScale,
      cameraScale,
      skillSlots,
    });

    if (spawnVfx) {
      const burstColor = catalyst ? TIER_COLORS[catalyst.tier] : 0x5eead4;
      this.entities.spawnImpactParticles(
        {
          x: this.player.position.x,
          y: this.player.position.y + 1.15,
          z: this.player.position.z,
        },
        burstColor,
        22,
        7.0,
      );
      this.player.triggerEvolutionGlow(burstColor);
    }
  }
}
