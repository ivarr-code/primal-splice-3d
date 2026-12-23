import {
  ANIMAL_BY_ID,
  hexToCss,
  SYNERGIES,
  TIER_COLORS,
  type AnimalData,
  type AnimalId,
  type BeastPosture,
  type SynergyDef,
} from '../data/animals';
import type { ComputedPlayerStats, EventBus } from '../core/EventBus';
import type { EntityManager } from '../entities/EntityManager';
import type { Player } from '../entities/Player';
import type { CameraRig } from './CameraRig';
import { ChimeraRigBuilder } from './ChimeraRigBuilder';
import { getWorldTierScoreMultiplier } from './InfamySystem';
import type { MutationAttackStyle } from './VfxSystem';

export const MAX_DNA_SLOTS = 5;

const BASE_MAX_HP = 100;
const BASE_ATTACK = 20;
const BASE_SPEED = 10.5;
const BASE_CRIT = 0.05;
const APEX_STAT_MULT = 1.2;
const APEX_POWER_BONUS = 350;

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
  private readonly apexIds = new Set<AnimalId>();
  private readonly unsubscribers: Array<() => void> = [];

  private pendingIncoming: AnimalData | null = null;
  private pendingIncomingIsApex = false;
  private worldTier = 1;
  private dailyScoreMultiplier = 1.0;
  private mutagenPowerBonus = 0;
  private currentEval: MutationEvaluation;

  constructor(
    private readonly player: Player,
    private readonly cameraRig: CameraRig,
    private readonly entities: EntityManager,
    private readonly events: EventBus,
  ) {
    this.currentEval = this.evaluateDnaList(this.activeDNA, this.apexIds);
    this.applyEvaluation(false);

    this.unsubscribers.push(
      this.events.on('DNA_COLLECTED', ({ animal, isApex }) =>
        this.handleDnaCollected(animal, isApex),
      ),
      this.events.on('player:respawned', () => this.resetMutations()),
    );
  }

  getActiveDNA(): readonly AnimalData[] {
    return this.activeDNA;
  }

  getApexDNAIds(): AnimalId[] {
    return Array.from(this.apexIds);
  }

  getSkillSlots(): readonly AnimalData[] {
    return this.currentEval.skillSlots;
  }

  getPowerScore(): number {
    return this.currentEval.powerScore;
  }

  getMutagenPowerBonus(): number {
    return this.mutagenPowerBonus;
  }

  setWorldTierAndMutagen(worldTier: number, mutagenPowerBonus: number): void {
    this.worldTier = Math.max(1, Math.floor(worldTier));
    this.mutagenPowerBonus = Math.max(0, Math.round(mutagenPowerBonus));
    this.rebuildAndBroadcast(false, null);
  }

  /** Applies the +30% Daily Challenge score multiplier (1.3 when Daily run active, else 1.0). */
  setDailyScoreMultiplier(mult: number): void {
    this.dailyScoreMultiplier = Math.max(1.0, mult);
    this.currentEval = this.evaluateDnaList(this.activeDNA, this.apexIds);
    this.events.emit('mutation:changed', {
      activeDNA: [...this.activeDNA],
      stats: this.currentEval.stats,
      activeSynergies: this.currentEval.synergies,
      powerScore: this.currentEval.powerScore,
      visualScale: this.currentEval.visualScale,
      cameraScale: this.currentEval.cameraScale,
      skillSlots: this.currentEval.skillSlots,
    });
  }

  addMutagenPowerBonus(delta: number): void {
    if (delta <= 0) return;
    this.mutagenPowerBonus += Math.round(delta);
    this.currentEval = this.evaluateDnaList(this.activeDNA, this.apexIds);
    this.events.emit('mutation:changed', {
      activeDNA: [...this.activeDNA],
      stats: this.currentEval.stats,
      activeSynergies: this.currentEval.synergies,
      powerScore: this.currentEval.powerScore,
      visualScale: this.currentEval.visualScale,
      cameraScale: this.currentEval.cameraScale,
      skillSlots: this.currentEval.skillSlots,
    });
  }

  /** Ascends to the next Endless Loop World Tier, preserving 1 Heirloom DNA locked as Apex! */
  enterNextWorldTier(heirloomId: AnimalId | null, nextWorldTier: number): void {
    if (this.pendingIncoming) {
      this.pendingIncoming = null;
      this.pendingIncomingIsApex = false;
      this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
      this.events.emit('mutation:modalClosed', {});
    }

    // Bank previous base power bonus slightly so accumulated progression feels rewarding
    const heirloom = heirloomId ? ANIMAL_BY_ID[heirloomId] : null;
    this.worldTier = Math.max(1, Math.floor(nextWorldTier));
    this.activeDNA.length = 0;
    this.apexIds.clear();

    if (heirloom && !heirloom.isBoss) {
      this.activeDNA.push(heirloom);
      this.apexIds.add(heirloom.id);
    }

    this.rebuildAndBroadcast(true, heirloom ?? null);
  }

  getActiveSynergies(): readonly SynergyDef[] {
    return this.currentEval.synergies;
  }

  isPurgeModalOpen(): boolean {
    return this.pendingIncoming !== null;
  }

  /** Evaluates stats, active synergies, Power Score, Apex boosts, and top-3 skills for any DNA list. */
  evaluateDnaList(
    dnaList: readonly AnimalData[],
    apexSet: ReadonlySet<AnimalId> = this.apexIds,
  ): MutationEvaluation {
    const idSet = new Set<AnimalId>(dnaList.map((d) => d.id));

    let maxHpFlat = 0;
    let attackPct = 0;
    let speedPct = 0;
    let armorPct = 0;
    let critChance = BASE_CRIT;
    let dotDurationMult = 1.0;
    let dotDamageMult = 1.0;
    let knockbackResistance = 0;
    let isAmphibious = false;
    let waterSpeedBonus = 0;
    let waterRegenRate = 0;
    let nightDamagePct = 0;
    let lifestealPct = 0;
    let coldResist = false;
    let snowSpeedBonus = 0;
    let chillOnHit = false;
    let bonusDamageVsSlowed = 0;
    let powerScore = 0;

    for (let i = 0; i < dnaList.length; i++) {
      const animal = dnaList[i];
      const isApex = apexSet.has(animal.id);
      const mult = isApex ? APEX_STAT_MULT : 1.0;
      const b = animal.statBonuses;

      maxHpFlat += (b.maxHpFlat ?? 0) * mult;
      attackPct += (b.attackPct ?? 0) * mult;
      speedPct += (b.speedPct ?? 0) * mult;
      armorPct += (b.armorPct ?? 0) * mult;
      critChance += (b.critChance ?? 0) * mult;
      waterSpeedBonus += (b.waterSpeedPct ?? 0) * mult;
      nightDamagePct += (b.nightDamagePct ?? 0) * mult;
      if (animal.amphibious) isAmphibious = true;
      if (animal.coldResist) coldResist = true;
      powerScore += animal.powerValue + (isApex ? APEX_POWER_BONUS : 0);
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
        case 'colossus_hide':
          armorPct += 0.25;
          knockbackResistance = Math.max(knockbackResistance, 0.7);
          break;
        case 'toxic_fang':
          dotDamageMult *= 1.4;
          attackPct += 0.15;
          break;
        case 'river_sovereign':
          isAmphibious = true;
          waterSpeedBonus += 0.25;
          waterRegenRate += 4.5;
          break;
        case 'apex_feline':
          speedPct += 0.18;
          critChance += 0.18;
          break;
        case 'primal_titan':
          maxHpFlat += 75;
          attackPct += 0.2;
          break;
        case 'nightmare_hunter':
          nightDamagePct += 0.35;
          lifestealPct = Math.max(lifestealPct, 0.08);
          break;
        case 'winter_monarch':
          coldResist = true;
          armorPct += 0.2;
          chillOnHit = true;
          break;
        case 'frostbite_stalker':
          snowSpeedBonus += 0.18;
          bonusDamageVsSlowed += 0.25;
          break;
        case 'apex_chimera':
          allStatsMult = 1.15;
          break;
      }
    }

    // Determine dominant posture: 0 DNA -> humanoid; else highest Tier, tie-broken by most recently absorbed
    let posture: BeastPosture = 'humanoid';
    if (dnaList.length > 0) {
      let bestTier = 0;
      let bestPosture: BeastPosture = 'humanoid';
      for (let i = 0; i < dnaList.length; i++) {
        const d = dnaList[i];
        if (d.tier >= bestTier) {
          bestTier = d.tier;
          bestPosture = d.posture;
        }
      }
      posture = bestPosture;
    }

    const maxHp = Math.round((BASE_MAX_HP + maxHpFlat) * allStatsMult);
    const attack = Math.round(BASE_ATTACK * (1 + attackPct) * allStatsMult);
    const speed = BASE_SPEED * (1 + speedPct) * allStatsMult;
    const armor = Math.min(0.8, armorPct + (allStatsMult > 1 ? 0.15 : 0));
    const finalCrit = Math.min(0.88, critChance + (allStatsMult > 1 ? 0.15 : 0));

    powerScore += dnaList.length * 30;
    const totalPowerScore = Math.round(
      (powerScore + this.mutagenPowerBonus) *
        getWorldTierScoreMultiplier(this.worldTier) *
        this.dailyScoreMultiplier,
    );

    // Pick up to 3 active skills: highest tier first, then Apex, then most recently acquired
    const indexed = dnaList.map((animal, idx) => ({ animal, idx, isApex: apexSet.has(animal.id) }));
    indexed.sort((a, b) => {
      if (b.animal.tier !== a.animal.tier) return b.animal.tier - a.animal.tier;
      if (b.isApex !== a.isApex) return b.isApex ? 1 : -1;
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
        dotDamageMult,
        knockbackResistance,
        posture,
        isAmphibious,
        waterSpeedBonus,
        waterRegenRate,
        nightDamageMult: 1 + nightDamagePct,
        lifestealPct,
        coldResist,
        snowSpeedBonus,
        chillOnHit,
        bonusDamageVsSlowed,
      },
      synergies: activeSynergies,
      powerScore: totalPowerScore,
      visualScale,
      cameraScale,
      skillSlots,
    };
  }

  confirmPurgeAndSplice(replaceIndex: number): void {
    if (!this.pendingIncoming) return;
    if (replaceIndex < 0 || replaceIndex >= this.activeDNA.length) return;

    const incoming = this.pendingIncoming;
    const incomingIsApex = this.pendingIncomingIsApex;
    const removed = this.activeDNA[replaceIndex];
    this.pendingIncoming = null;
    this.pendingIncomingIsApex = false;

    this.apexIds.delete(removed.id);
    this.activeDNA[replaceIndex] = incoming;
    if (incomingIsApex) {
      this.apexIds.add(incoming.id);
    }

    const purgeBonus = Math.round(removed.xpReward * 0.75 + 30);
    this.player.addXp(purgeBonus);

    this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
    this.events.emit('mutation:modalClosed', {});

    const nextEval = this.evaluateDnaList(this.activeDNA, this.apexIds);
    const apexTag = incomingIsApex ? ' ⚡APEX' : '';
    this.triggerCutsceneOrApply(incoming, incomingIsApex, true, nextEval.stats.posture, () => {
      this.rebuildAndBroadcast(true, incoming);
      this.events.emit('mutation:spliced', {
        animal: incoming,
        synergyCount: this.currentEval.synergies.length,
        isPurge: true,
      });
      this.events.emit('hud:toast', {
        message: `Purge ${removed.name} → Splice ${incoming.name}${apexTag} (+${purgeBonus} XP)`,
        accentColor: incomingIsApex ? '#fbbf24' : hexToCss(TIER_COLORS[incoming.tier]),
      });
    });
  }

  /** Restores saved DNA IDs and optional Apex upgrades cleanly when resuming a persisted run. */
  restoreFromIds(dnaIds: readonly AnimalId[], apexDNAIds: readonly AnimalId[] = []): void {
    if (this.pendingIncoming) {
      this.pendingIncoming = null;
      this.pendingIncomingIsApex = false;
      this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
      this.events.emit('mutation:modalClosed', {});
    }

    this.activeDNA.length = 0;
    this.apexIds.clear();
    for (const id of dnaIds) {
      const data = ANIMAL_BY_ID[id];
      if (data && !data.isBoss && !this.activeDNA.some((d) => d.id === id) && this.activeDNA.length < MAX_DNA_SLOTS) {
        this.activeDNA.push(data);
      }
    }
    for (const apexId of apexDNAIds) {
      if (this.activeDNA.some((d) => d.id === apexId)) {
        this.apexIds.add(apexId);
      }
    }

    this.rebuildAndBroadcast(false, null);
  }

  cancelPurge(): void {
    if (!this.pendingIncoming) return;

    const incoming = this.pendingIncoming;
    this.pendingIncoming = null;
    this.pendingIncomingIsApex = false;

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
      this.pendingIncomingIsApex = false;
      this.events.emit('engine:timeScaleChanged', { timeScale: 1.0 });
      this.events.emit('mutation:modalClosed', {});
    }

    this.activeDNA.length = 0;
    this.apexIds.clear();
    this.worldTier = 1;
    this.mutagenPowerBonus = 0;
    this.rebuildAndBroadcast(false, null);
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.rigBuilder.dispose();
  }

  private handleDnaCollected(animal: AnimalData, isApex: boolean): void {
    const alreadyOwned = this.activeDNA.some((d) => d.id === animal.id);

    // Special Apex Upgrade Rule: if player already owns the normal version, upgrade in-place without Purge Modal!
    if (alreadyOwned && isApex && !this.apexIds.has(animal.id)) {
      this.apexIds.add(animal.id);
      const nextEval = this.evaluateDnaList(this.activeDNA, this.apexIds);
      this.triggerCutsceneOrApply(animal, true, false, nextEval.stats.posture, () => {
        this.rebuildAndBroadcast(true, animal);
        this.events.emit('mutation:spliced', {
          animal,
          synergyCount: Math.max(1, this.currentEval.synergies.length),
          isPurge: false,
        });
        this.events.emit('hud:toast', {
          message: `⚡ APEX UPGRADE: ${animal.name} (+20% Stat & +350 PWR)!`,
          accentColor: '#fbbf24',
        });
      });
      return;
    }

    // Rule 1: Duplicate species -> Bio-Mass bonus + HP heal
    if (alreadyOwned) {
      const bonusXp = isApex
        ? Math.max(80, Math.round(animal.xpReward * 1.6))
        : Math.max(10, Math.round(animal.xpReward * 0.85));
      const healPct = isApex ? 0.3 : 0.15;
      const healAmount = Math.round(this.player.maxHp * healPct);
      this.player.addXp(bonusXp);
      this.player.heal(healAmount);

      this.entities.spawnImpactParticles(
        {
          x: this.player.position.x,
          y: this.player.position.y + 1.1,
          z: this.player.position.z,
        },
        isApex ? 0xfbbf24 : 0x4ade80,
        16,
        5.8,
      );

      this.events.emit('mutation:duplicate', { animal });
      this.events.emit('hud:toast', {
        message: `DNA Duplikat (${animal.name}): +${bonusXp} XP & Pulih +${healAmount} HP`,
        accentColor: '#4ade80',
      });
      return;
    }

    // Rule 2: Room in 5-slot rig -> trigger painful mutation cutscene, applying new rig/posture at Phase 3 peak!
    if (this.activeDNA.length < MAX_DNA_SLOTS) {
      this.activeDNA.push(animal);
      if (isApex) {
        this.apexIds.add(animal.id);
      }
      const nextEval = this.evaluateDnaList(this.activeDNA, this.apexIds);
      const apexTag = isApex ? ' ⚡APEX' : '';
      this.triggerCutsceneOrApply(animal, isApex, false, nextEval.stats.posture, () => {
        this.rebuildAndBroadcast(true, animal);
        const synCount = this.currentEval.synergies.length;
        this.events.emit('mutation:spliced', {
          animal,
          synergyCount: isApex ? Math.max(1, synCount) : synCount,
          isPurge: false,
        });
        const synSuffix =
          synCount > 0 ? ` • ${synCount} Sinergi Aktif!` : ` • PWR ${this.currentEval.powerScore}`;
        this.events.emit('hud:toast', {
          message: `Mutasi Aktif: ${animal.name}${apexTag} (${this.activeDNA.length}/5)${synSuffix}`,
          accentColor: isApex ? '#fbbf24' : hexToCss(TIER_COLORS[animal.tier]),
        });
      });
      return;
    }

    // Rule 3: Full (5/5) -> slow-motion & open Purge/Splice Modal
    this.pendingIncoming = animal;
    this.pendingIncomingIsApex = isApex;
    this.events.emit('engine:timeScaleChanged', { timeScale: 0.08 });

    const currentPowerScore = this.currentEval.powerScore;
    this.events.emit('mutation:purgeRequired', {
      incoming: animal,
      incomingIsApex: isApex,
      activeDNA: [...this.activeDNA],
      apexIds: new Set(this.apexIds),
      currentPowerScore,
      previewReplace: (replaceIndex: number) => {
        const candidate = [...this.activeDNA];
        const removed = candidate[replaceIndex];
        candidate[replaceIndex] = animal;
        const candidateApex = new Set(this.apexIds);
        candidateApex.delete(removed.id);
        if (isApex) candidateApex.add(animal.id);

        const evaluated = this.evaluateDnaList(candidate, candidateApex);
        return {
          newPowerScore: evaluated.powerScore,
          powerDelta: evaluated.powerScore - currentPowerScore,
          synergies: evaluated.synergies,
        };
      },
    });
  }

  private rebuildAndBroadcast(spawnVfx: boolean, catalyst: AnimalData | null): void {
    this.currentEval = this.evaluateDnaList(this.activeDNA, this.apexIds);
    this.applyEvaluation(spawnVfx, catalyst);
  }

  private applyEvaluation(spawnVfx: boolean, catalyst: AnimalData | null = null): void {
    const { stats, synergies, powerScore, visualScale, cameraScale, skillSlots } = this.currentEval;

    const animHandles = this.rigBuilder.rebuildRig(this.player.getRig(), this.activeDNA);
    this.player.setChimeraRig(animHandles, visualScale);
    this.player.setAttackStyle(this.resolveDominantAttackStyle());
    this.player.applyComputedStats(stats);

    this.cameraRig.scaleFactor = cameraScale;
    this.events.emit('camera:scaleChanged', { scaleFactor: cameraScale });

    const paddedSlots: Array<AnimalData | null> = [null, null, null, null, null];
    for (let i = 0; i < MAX_DNA_SLOTS; i++) {
      paddedSlots[i] = this.activeDNA[i] ?? null;
    }

    this.events.emit('player:dnaChanged', {
      filledCount: this.activeDNA.length,
      maxSlots: MAX_DNA_SLOTS,
      slots: paddedSlots,
      apexIds: new Set(this.apexIds),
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

  private triggerCutsceneOrApply(
    animal: AnimalData,
    isApex: boolean,
    isPurge: boolean,
    targetPosture: BeastPosture,
    onTransformPeak: () => void,
  ): void {
    this.events.emit('mutation:cutsceneRequested', {
      animal,
      isApex,
      isPurge,
      targetPosture,
      onTransformPeak,
    });
  }

  private resolveDominantAttackStyle(): MutationAttackStyle {
    const ids = new Set(this.activeDNA.map((d) => d.id));
    if (ids.has('bear') || ids.has('polar_bear') || ids.has('gorilla') || ids.has('tiger') || ids.has('lion')) return 'bear';
    if (ids.has('scorpion') || ids.has('cobra') || ids.has('komodo')) return 'venom';
    if (ids.has('wolf') || ids.has('snow_wolf') || ids.has('deer') || ids.has('boar') || ids.has('panther') || ids.has('crocodile')) {
      return 'feral';
    }
    return 'human';
  }
}
