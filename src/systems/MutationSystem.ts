import {
  ANIMAL_BY_ID,
  BODY_ZONE_LABELS,
  BODY_ZONES,
  computeZoneMutationEffect,
  getDefaultBodyZoneForSpecies,
  getLegsStaminaBonus,
  hexToCss,
  isOptimalZoneForSpecies,
  SYNERGIES,
  TIER_COLORS,
  type AnimalData,
  type AnimalId,
  type BeastPosture,
  type BodyZone,
  type SynergyDef,
} from '../data/animals';
import type {
  BodyZoneMap,
  ComputedPlayerStats,
  EventBus,
  ZoneMutationPreview,
  ZoneMutationSlot,
} from '../core/EventBus';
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

export interface SavedZoneEntry {
  id: AnimalId;
  level: 1 | 2 | 3;
  isApex: boolean;
  order: number;
}

export type SavedZoneMap = Partial<Record<BodyZone, SavedZoneEntry>>;

export interface MutationEvaluation {
  stats: ComputedPlayerStats;
  synergies: SynergyDef[];
  powerScore: number;
  visualScale: number;
  cameraScale: number;
  skillSlots: AnimalData[];
}

function createEmptyZoneMap(): BodyZoneMap {
  return {
    head: null,
    arms: null,
    legs: null,
    torso: null,
    back_tail: null,
  };
}

function cloneZoneMap(map: BodyZoneMap): BodyZoneMap {
  return {
    head: map.head ? { ...map.head } : null,
    arms: map.arms ? { ...map.arms } : null,
    legs: map.legs ? { ...map.legs } : null,
    torso: map.torso ? { ...map.torso } : null,
    back_tail: map.back_tail ? { ...map.back_tail } : null,
  };
}

function zoneMapToSlots(map: BodyZoneMap): ZoneMutationSlot[] {
  const list: ZoneMutationSlot[] = [];
  for (const zone of BODY_ZONES) {
    const slot = map[zone];
    if (slot) list.push(slot);
  }
  return list;
}

/**
 * Owns the player's interactive 5-Body-Zone Chimera mutation map (`head`, `arms`, `legs`, `torso`, `back_tail`),
 * anatomical Optimal vs Adaptive affinity evaluation, Lv.1–Lv.3 Purity upgrades, Purge & Splice replacement,
 * dynamic stat/synergy/Power Score calculation, and progressive 3D morph synchronization.
 */
export class MutationSystem {
  readonly rigBuilder = new ChimeraRigBuilder();
  private zoneMap: BodyZoneMap = createEmptyZoneMap();
  private readonly unsubscribers: Array<() => void> = [];

  private pendingIncoming: AnimalData | null = null;
  private pendingIncomingIsApex = false;
  private nextOrder = 1;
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
    this.currentEval = this.evaluateZoneMap(this.zoneMap);
    this.applyEvaluation(false);

    this.unsubscribers.push(
      this.events.on('DNA_COLLECTED', ({ animal, isApex }) =>
        this.handleDnaCollected(animal, isApex),
      ),
      this.events.on('player:respawned', () => this.resetMutations()),
    );
  }

  /** Ordered list of active DNA species across the 5 body zones (compatible with Leaderboard & Codex). */
  getActiveDNA(): readonly AnimalData[] {
    return zoneMapToSlots(this.zoneMap)
      .sort((a, b) => a.order - b.order)
      .map((s) => s.animal);
  }

  getZoneMap(): BodyZoneMap {
    return cloneZoneMap(this.zoneMap);
  }

  getSavedZoneMap(): SavedZoneMap {
    const out: SavedZoneMap = {};
    for (const zone of BODY_ZONES) {
      const slot = this.zoneMap[zone];
      if (slot) {
        out[zone] = {
          id: slot.animal.id,
          level: slot.level,
          isApex: slot.isApex,
          order: slot.order,
        };
      }
    }
    return out;
  }

  getApexDNAIds(): AnimalId[] {
    const ids = new Set<AnimalId>();
    for (const zone of BODY_ZONES) {
      const slot = this.zoneMap[zone];
      if (slot && slot.isApex) ids.add(slot.animal.id);
    }
    return Array.from(ids);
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

  setDailyScoreMultiplier(mult: number): void {
    this.dailyScoreMultiplier = Math.max(1.0, mult);
    this.currentEval = this.evaluateZoneMap(this.zoneMap);
    this.emitMutationChanged();
  }

  addMutagenPowerBonus(delta: number): void {
    if (delta <= 0) return;
    this.mutagenPowerBonus += Math.round(delta);
    this.currentEval = this.evaluateZoneMap(this.zoneMap);
    this.emitMutationChanged();
  }

  enterNextWorldTier(heirloomId: AnimalId | null, nextWorldTier: number): void {
    this.cancelPendingSilently();

    const heirloom = heirloomId ? ANIMAL_BY_ID[heirloomId] : null;
    this.worldTier = Math.max(1, Math.floor(nextWorldTier));
    this.zoneMap = createEmptyZoneMap();
    this.nextOrder = 1;

    if (heirloom && !heirloom.isBoss) {
      const targetZone = getDefaultBodyZoneForSpecies(heirloom.id);
      this.zoneMap[targetZone] = {
        zone: targetZone,
        animal: heirloom,
        level: 1,
        isApex: true,
        isOptimal: true,
        order: this.nextOrder++,
      };
    }

    this.rebuildAndBroadcast(true, heirloom ?? null);
  }

  getActiveSynergies(): readonly SynergyDef[] {
    return this.currentEval.synergies;
  }

  isPurgeModalOpen(): boolean {
    return this.pendingIncoming !== null;
  }

  /** Evaluates stats, synergies, posture, Power Score, and top-3 skills for any 5-zone anatomical map. */
  evaluateZoneMap(map: BodyZoneMap): MutationEvaluation {
    const slots = zoneMapToSlots(map);
    const idSet = new Set<AnimalId>(slots.map((s) => s.animal.id));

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

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const eff = computeZoneMutationEffect(slot.animal, slot.zone, slot.level, slot.isApex);
      const b = eff.bonuses;

      maxHpFlat += b.maxHpFlat ?? 0;
      attackPct += b.attackPct ?? 0;
      speedPct += b.speedPct ?? 0;
      armorPct += b.armorPct ?? 0;
      critChance += b.critChance ?? 0;
      waterSpeedBonus += b.waterSpeedPct ?? 0;
      nightDamagePct += b.nightDamagePct ?? 0;
      if (slot.animal.amphibious) isAmphibious = true;
      if (slot.animal.coldResist) coldResist = true;
      powerScore += eff.powerValue;
    }

    const activeSynergies: SynergyDef[] = [];
    let allStatsMult = 1.0;

    for (let i = 0; i < SYNERGIES.length; i++) {
      const syn = SYNERGIES[i];
      if (!syn.check(idSet, slots.length)) continue;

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

    // Dominant posture: Legs mutation strongly drives stance if present, else highest Tier / latest
    let posture: BeastPosture = 'humanoid';
    if (slots.length > 0) {
      let bestScore = -1;
      for (const s of slots) {
        const legWeight = s.zone === 'legs' ? 1.5 : 0;
        const sc = s.animal.tier * 10 + legWeight + s.order * 0.01;
        if (sc > bestScore) {
          bestScore = sc;
          posture = s.animal.posture;
        }
      }
    }

    const maxHp = Math.round((BASE_MAX_HP + maxHpFlat) * allStatsMult);
    const attack = Math.round(BASE_ATTACK * (1 + attackPct) * allStatsMult);
    const speed = BASE_SPEED * (1 + speedPct) * allStatsMult;
    const armor = Math.min(0.8, armorPct + (allStatsMult > 1 ? 0.15 : 0));
    const finalCrit = Math.min(0.88, critChance + (allStatsMult > 1 ? 0.15 : 0));

    powerScore += slots.length * 30;
    const totalPowerScore = Math.round(
      (powerScore + this.mutagenPowerBonus) *
        getWorldTierScoreMultiplier(this.worldTier) *
        this.dailyScoreMultiplier,
    );

    // Prioritize Optimal-zone skills first, then highest Tier, Purity Level, Apex, and newest
    const uniqueSkills = new Map<AnimalId, { slot: ZoneMutationSlot; priority: number }>();
    for (const slot of slots) {
      const prio =
        (slot.isOptimal ? 1000 : 0) +
        slot.animal.tier * 100 +
        slot.level * 25 +
        (slot.isApex ? 40 : 0) +
        slot.order * 0.1;
      const prev = uniqueSkills.get(slot.animal.id);
      if (!prev || prio > prev.priority) {
        uniqueSkills.set(slot.animal.id, { slot, priority: prio });
      }
    }
    const skillSlots = Array.from(uniqueSkills.values())
      .sort((a, b) => b.priority - a.priority)
      .slice(0, 3)
      .map((entry) => entry.slot.animal);

    const count = slots.length;
    const avgPurity =
      count > 0 ? slots.reduce((sum, s) => sum + (s.level - 1), 0) / count : 0;
    const visualScale = 1.0 + count * 0.068 + avgPurity * 0.03;
    const cameraScale = 1.0 + count * 0.092 + avgPurity * 0.03;

    const legsSlot = map.legs;
    const legsStam = getLegsStaminaBonus(legsSlot ? legsSlot.animal.id : null, legsSlot?.level ?? 1);
    const maxStamina = 100 + legsStam.maxStaminaBonus;
    const dominantArmColor = map.arms ? map.arms.animal.accentColor : 0x5eead4;

    return {
      stats: {
        maxHp,
        maxStamina,
        staminaRegenMult: legsStam.staminaRegenMult,
        dominantArmColor,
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

  /** Highlights the hovered/selected body zone live on the 3D character during Full-Body Selection. */
  highlightBodyZone(zone: BodyZone | null, accentHex = 0x5eead4, pulse = 0.72): void {
    this.rigBuilder.setZoneHighlight(this.player.getRig(), zone, accentHex, pulse);
  }

  /** Confirms splicing the pending DNA Orb into the player's chosen body zone -> launches progressive visceral cutscene! */
  confirmZoneMutation(zone: BodyZone): void {
    if (!this.pendingIncoming) return;

    const incoming = this.pendingIncoming;
    const incomingIsApex = this.pendingIncomingIsApex;
    const currentSlot = this.zoneMap[zone];

    this.pendingIncoming = null;
    this.pendingIncomingIsApex = false;
    this.rigBuilder.setZoneHighlight(this.player.getRig(), null);
    this.events.emit('mutation:modalClosed', {});

    const isSameSpecies = currentSlot !== null && currentSlot.animal.id === incoming.id;
    const canUpgradeLevel = isSameSpecies && currentSlot.level < 3;
    const canUpgradeApex = isSameSpecies && incomingIsApex && !currentSlot.isApex;

    // Maxed out same species (Lv.3 & already apex or non-apex) -> convert cleanly into huge Bio-Mass + HP heal
    if (isSameSpecies && !canUpgradeLevel && !canUpgradeApex) {
      const bonusXp = Math.max(45, Math.round(incoming.xpReward * (incomingIsApex ? 1.8 : 1.15)));
      const healAmount = Math.round(this.player.maxHp * 0.25);
      this.player.addXp(bonusXp);
      this.player.heal(healAmount);
      this.events.emit('mutation:duplicate', { animal: incoming });
      this.events.emit('hud:toast', {
        message: `${BODY_ZONE_LABELS[zone]} ${incoming.name} sudah Lv.3 MAX! (+${bonusXp} XP & Pulih +${healAmount} HP)`,
        accentColor: '#4ade80',
      });
      return;
    }

    const previousMap = cloneZoneMap(this.zoneMap);
    const nextLevel: 1 | 2 | 3 = isSameSpecies
      ? (Math.min(3, currentSlot.level + (canUpgradeLevel ? 1 : 0)) as 1 | 2 | 3)
      : 1;
    const nextIsApex = isSameSpecies ? currentSlot.isApex || incomingIsApex : incomingIsApex;
    const isOptimal = isOptimalZoneForSpecies(incoming.id, zone);
    const isPurge = currentSlot !== null && !isSameSpecies;
    const isUpgrade = isSameSpecies && (canUpgradeLevel || canUpgradeApex);

    if (isPurge && currentSlot) {
      const purgeBonus = Math.round(currentSlot.animal.xpReward * 0.75 + 30);
      this.player.addXp(purgeBonus);
    }

    const nextSlot: ZoneMutationSlot = {
      zone,
      animal: incoming,
      level: nextLevel,
      isApex: nextIsApex,
      isOptimal,
      order: this.nextOrder++,
    };

    const nextMap = cloneZoneMap(this.zoneMap);
    nextMap[zone] = nextSlot;
    const nextEval = this.evaluateZoneMap(nextMap);

    // Commit logical map after cutscene morph completes (or immediately if skipped)
    this.zoneMap = nextMap;

    const zoneLabel = BODY_ZONE_LABELS[zone];
    const apexTag = nextIsApex ? ' ⚡APEX' : '';
    const optTag = isOptimal ? ' ★OPTIMAL' : '';

    this.events.emit('mutation:cutsceneRequested', {
      zone,
      animal: incoming,
      level: nextLevel,
      isApex: nextIsApex,
      isOptimal,
      isPurge,
      isUpgrade,
      targetPosture: nextEval.stats.posture,
      onPrepareMorph: () => {
        const morphHandles = this.rigBuilder.prepareZoneMorph(
          this.player.getRig(),
          previousMap,
          nextMap,
          zone,
        );
        this.player.setChimeraRig(morphHandles, nextEval.visualScale);
      },
      onMorphProgress: (progress: number) => {
        this.rigBuilder.applyProgressiveMorph(this.player.getRig(), progress);
      },
      onTransformPeak: () => {
        this.rigBuilder.resetMorphOverrides(this.player.getRig());
        this.rebuildAndBroadcast(true, incoming);
        this.events.emit('mutation:spliced', {
          animal: incoming,
          synergyCount: Math.max(
            this.currentEval.synergies.length,
            nextIsApex ? 1 : 0,
          ),
          isPurge,
        });
        const actionWord = isUpgrade
          ? `UPGRADE Lv.${nextLevel}`
          : isPurge && currentSlot
            ? `Ganti ${currentSlot.animal.name} →`
            : 'Mutasi';
        this.events.emit('hud:toast', {
          message: `${zoneLabel}: ${actionWord} ${incoming.name}${apexTag}${optTag} • PWR ${this.currentEval.powerScore}`,
          accentColor: nextIsApex ? '#fbbf24' : hexToCss(TIER_COLORS[incoming.tier]),
        });
      },
    });
  }

  /** Legacy index-based purge shim (maps to BODY_ZONES[index]). */
  confirmPurgeAndSplice(replaceIndex: number): void {
    const zone = BODY_ZONES[replaceIndex];
    if (zone) this.confirmZoneMutation(zone);
  }

  /** Cancels zone selection and dissolves the DNA Orb into Bio-Mass XP + 15% HP recovery. */
  cancelPurge(): void {
    if (!this.pendingIncoming) return;

    const incoming = this.pendingIncoming;
    const isApex = this.pendingIncomingIsApex;
    this.pendingIncoming = null;
    this.pendingIncomingIsApex = false;
    this.rigBuilder.setZoneHighlight(this.player.getRig(), null);

    const fallbackXp = Math.max(15, Math.round(incoming.xpReward * (isApex ? 1.2 : 0.6)));
    const healAmount = Math.round(this.player.maxHp * (isApex ? 0.25 : 0.15));
    this.player.addXp(fallbackXp);
    this.player.heal(healAmount);

    this.events.emit('mutation:modalClosed', {});
    this.events.emit('mutation:duplicate', { animal: incoming });
    this.events.emit('hud:toast', {
      message: `DNA ${incoming.name} diurai menjadi Bio-Mass (+${fallbackXp} XP & Pulih +${healAmount} HP)`,
      accentColor: '#5eead4',
    });
  }

  /** Restores explicitly saved 5-zone mutations (Phase 17 format). */
  restoreFromZones(savedZones: SavedZoneMap): void {
    this.cancelPendingSilently();
    this.zoneMap = createEmptyZoneMap();
    let maxOrder = 0;

    for (const zone of BODY_ZONES) {
      const entry = savedZones[zone];
      if (!entry) continue;
      const data = ANIMAL_BY_ID[entry.id];
      if (!data || data.isBoss) continue;
      const lv = Math.max(1, Math.min(3, Math.floor(entry.level || 1))) as 1 | 2 | 3;
      const ord = Math.max(1, Math.floor(entry.order || maxOrder + 1));
      if (ord > maxOrder) maxOrder = ord;
      this.zoneMap[zone] = {
        zone,
        animal: data,
        level: lv,
        isApex: Boolean(entry.isApex),
        isOptimal: isOptimalZoneForSpecies(data.id, zone),
        order: ord,
      };
    }
    this.nextOrder = maxOrder + 1;
    this.rebuildAndBroadcast(false, null);
  }

  /**
   * Backwards-compatible migration from legacy `activeDNAIds[]` (Phase 1–16 saves & `?testDna=`):
   * Automatically places each species in its preferred optimal zone (or first available zone).
   */
  restoreFromIds(dnaIds: readonly AnimalId[], apexDNAIds: readonly AnimalId[] = []): void {
    this.cancelPendingSilently();
    this.zoneMap = createEmptyZoneMap();
    this.nextOrder = 1;
    const apexSet = new Set(apexDNAIds);

    for (const id of dnaIds) {
      const data = ANIMAL_BY_ID[id];
      if (!data || data.isBoss) continue;

      // Pick first unoccupied optimal zone, else first unoccupied zone
      let targetZone: BodyZone | null = null;
      const pref = getDefaultBodyZoneForSpecies(id);
      if (!this.zoneMap[pref]) {
        targetZone = pref;
      } else {
        for (const z of BODY_ZONES) {
          if (!this.zoneMap[z]) {
            targetZone = z;
            break;
          }
        }
      }
      if (!targetZone) break;

      this.zoneMap[targetZone] = {
        zone: targetZone,
        animal: data,
        level: 1,
        isApex: apexSet.has(id),
        isOptimal: isOptimalZoneForSpecies(id, targetZone),
        order: this.nextOrder++,
      };
    }

    this.rebuildAndBroadcast(false, null);
  }

  resetMutations(): void {
    this.cancelPendingSilently();
    this.zoneMap = createEmptyZoneMap();
    this.nextOrder = 1;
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

  private cancelPendingSilently(): void {
    if (!this.pendingIncoming) return;
    this.pendingIncoming = null;
    this.pendingIncomingIsApex = false;
    this.rigBuilder.setZoneHighlight(this.player.getRig(), null);
    this.events.emit('mutation:modalClosed', {});
  }

  /**
   * Phase 17 Flow: Absorbing ANY DNA Orb freezes the world, swings camera to Front Full-Body Showcase,
   * and lets the player choose ANY of the 5 body zones interactively!
   */
  private handleDnaCollected(animal: AnimalData, isApex: boolean): void {
    this.pendingIncoming = animal;
    this.pendingIncomingIsApex = isApex;

    const currentPowerScore = this.currentEval.powerScore;
    const currentStats = this.currentEval.stats;

    this.events.emit('mutation:selectZoneRequired', {
      incoming: animal,
      incomingIsApex: isApex,
      zoneMap: cloneZoneMap(this.zoneMap),
      currentPowerScore,
      currentStats,
      previewZone: (zone: BodyZone): ZoneMutationPreview => {
        const currentSlot = this.zoneMap[zone];
        const isSame = currentSlot !== null && currentSlot.animal.id === animal.id;
        const canUpLv = isSame && currentSlot.level < 3;
        const canUpApex = isSame && isApex && !currentSlot.isApex;

        const mode: ZoneMutationPreview['mode'] = !currentSlot
          ? 'new'
          : isSame
            ? canUpLv || canUpApex
              ? 'upgrade'
              : 'max_level'
            : 'replace';

        const nextLevel: 1 | 2 | 3 = isSame
          ? (Math.min(3, currentSlot.level + (canUpLv ? 1 : 0)) as 1 | 2 | 3)
          : 1;
        const nextIsApex = isSame ? currentSlot.isApex || isApex : isApex;
        const eff = computeZoneMutationEffect(animal, zone, nextLevel, nextIsApex);

        const candidateMap = cloneZoneMap(this.zoneMap);
        candidateMap[zone] = {
          zone,
          animal,
          level: nextLevel,
          isApex: nextIsApex,
          isOptimal: eff.isOptimal,
          order: this.nextOrder,
        };
        const evaluated = this.evaluateZoneMap(candidateMap);
        const xpCompensation =
          mode === 'replace' && currentSlot
            ? Math.round(currentSlot.animal.xpReward * 0.75 + 30)
            : mode === 'max_level'
              ? Math.max(45, Math.round(animal.xpReward * (isApex ? 1.8 : 1.15)))
              : 0;

        return {
          zone,
          mode,
          currentSlot,
          nextLevel,
          nextIsApex,
          isOptimal: eff.isOptimal,
          grantsPrimarySkill: eff.grantsPrimarySkill,
          zoneSummary: eff.summary,
          adaptiveNote: eff.adaptiveNote,
          newPowerScore: evaluated.powerScore,
          powerDelta: evaluated.powerScore - currentPowerScore,
          newStats: evaluated.stats,
          synergies: evaluated.synergies,
          newPosture: evaluated.stats.posture,
          xpCompensation,
        };
      },
    });
  }

  private rebuildAndBroadcast(spawnVfx: boolean, catalyst: AnimalData | null): void {
    this.currentEval = this.evaluateZoneMap(this.zoneMap);
    this.applyEvaluation(spawnVfx, catalyst);
  }

  private emitMutationChanged(): void {
    const { stats, synergies, powerScore, visualScale, cameraScale, skillSlots } = this.currentEval;
    this.events.emit('mutation:changed', {
      activeDNA: [...this.getActiveDNA()],
      zoneMap: cloneZoneMap(this.zoneMap),
      stats,
      activeSynergies: synergies,
      powerScore,
      visualScale,
      cameraScale,
      skillSlots,
    });
  }

  private applyEvaluation(spawnVfx: boolean, catalyst: AnimalData | null = null): void {
    const { stats, visualScale, cameraScale } = this.currentEval;

    const animHandles = this.rigBuilder.rebuildRigFromZones(this.player.getRig(), this.zoneMap);
    this.player.setChimeraRig(animHandles, visualScale);
    this.player.setAttackStyle(this.resolveDominantAttackStyle());
    this.player.applyComputedStats(stats);

    this.cameraRig.scaleFactor = cameraScale;
    this.events.emit('camera:scaleChanged', { scaleFactor: cameraScale });

    const orderedZoneSlots: Array<AnimalData | null> = BODY_ZONES.map(
      (z) => this.zoneMap[z]?.animal ?? null,
    );
    const filledCount = orderedZoneSlots.filter((x) => x !== null).length;

    this.events.emit('player:dnaChanged', {
      filledCount,
      maxSlots: MAX_DNA_SLOTS,
      slots: orderedZoneSlots,
      apexIds: new Set(this.getApexDNAIds()),
      zoneMap: cloneZoneMap(this.zoneMap),
    });

    this.emitMutationChanged();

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

  private resolveDominantAttackStyle(): MutationAttackStyle {
    const ids = new Set(this.getActiveDNA().map((d) => d.id));
    if (ids.has('bear') || ids.has('polar_bear') || ids.has('gorilla') || ids.has('tiger') || ids.has('lion')) return 'bear';
    if (ids.has('scorpion') || ids.has('cobra') || ids.has('komodo')) return 'venom';
    if (ids.has('wolf') || ids.has('snow_wolf') || ids.has('deer') || ids.has('boar') || ids.has('panther') || ids.has('crocodile')) {
      return 'feral';
    }
    return 'human';
  }
}
