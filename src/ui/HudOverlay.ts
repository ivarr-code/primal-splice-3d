import * as THREE from 'three';
import {
  BODY_ZONE_LABELS,
  BODY_ZONE_SHORT,
  BODY_ZONES,
  hexToCss,
  TIER_COLORS,
  type AnimalData,
  type SynergyDef,
} from '../data/animals';
import {
  BIOMES,
  PLAYABLE_RADIUS,
  SNOW_CENTER_ANGLE,
  SNOW_HALF_ANGLE,
  SNOW_MIN_RADIUS,
  type BiomeConfig,
} from '../data/biomes';
import type {
  BodyZoneMap,
  DamageKind,
  DayPhase,
  EventBus,
  SkillSlotHudState,
  WeatherState,
  WorldPoint,
} from '../core/EventBus';
import type { Animal } from '../entities/Animal';
import type { DnaOrb } from '../entities/DnaOrb';
import type { RivalChimera } from '../entities/RivalChimera';
import { formatRomanWorldTier } from '../systems/InfamySystem';
import { formatSurvivalTime } from '../systems/LeaderboardService';
import {
  FROZEN_POND_CENTER_X,
  FROZEN_POND_CENTER_Z,
  FROZEN_POND_RADIUS,
  getLakeRadiusAtAngle,
  getRiverPolyline,
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  SNOW_CAMPFIRES,
} from '../world/TerrainHeight';

const SLOT_LABELS = ['Slot 1', 'Slot 2', 'Slot 3', 'Slot 4', 'Slot 5'] as const;
const SKILL_KEY_LABELS = ['1 / Q', '2', '3 / R'] as const;

const HEART_SVG = `<svg class="hud-icon hud-icon--hp" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
const STAMINA_SVG = `<svg class="hud-icon hud-icon--stamina" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/></svg>`;
const DNA_SVG = `<svg class="hud-icon hud-icon--dna" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3c0 5 10 5 10 10s-10 5-10 8"/><path d="M17 3c0 5-10 5-10 10s10 5 10 8"/><line x1="8.5" y1="6.5" x2="15.5" y2="6.5"/><line x1="8.5" y1="17.5" x2="15.5" y2="17.5"/></svg>`;
const BIOMASS_SVG = `<svg class="hud-icon hud-icon--xp" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2L15.2 8.6L22 9.8L17 14.8L18.2 21.6L12 18.2L5.8 21.6L7 14.8L2 9.8L8.8 8.6L12 2Z"/></svg>`;
const SOUND_ON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const SOUND_OFF_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
const TROPHY_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>`;
const CODEX_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;
const FULLSCREEN_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const GEAR_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`;

const PHASE_DISPLAY: Readonly<Record<DayPhase, { icon: string; label: string }>> = {
  day: { icon: '☀', label: 'Siang' },
  dusk: { icon: '🌇', label: 'Senja' },
  night: { icon: '🌙', label: 'Malam' },
  dawn: { icon: '🌅', label: 'Fajar' },
};

interface FloatingDamageEntry {
  el: HTMLElement;
  worldPos: THREE.Vector3;
  age: number;
  duration: number;
  driftX: number;
}

interface UnlockToastItem {
  kind: 'species' | 'boss' | 'apex' | 'synergy' | 'achievement';
  title: string;
  subtitle: string;
  accentColor: string;
}

const UNLOCK_ICON: Readonly<Record<UnlockToastItem['kind'], string>> = {
  species: '🧬',
  boss: '🏆',
  apex: '⚡',
  synergy: '★',
  achievement: '🏅',
};

interface DesktopSkillSlotRefs {
  root: HTMLElement;
  keyEl: HTMLElement;
  nameEl: HTMLElement;
  tierEl: HTMLElement;
  cdFillEl: HTMLElement;
  cdTextEl: HTMLElement;
}

/**
 * Lightweight DOM/CSS HUD overlay displaying live HP, Bio-Mass/XP, Power Score,
 * 5 visual DNA slots with Tier badges, active Synergy pills, circular HTML5 Canvas Mini-Map,
 * survival timer, Audio Mute & Pause/Leaderboard controls, auto-save indicator,
 * Desktop 3-skill bar, floating damage numbers, DNA Orb prompt, and toasts.
 */
export class HudOverlay {
  private readonly rootEl: HTMLElement;
  private readonly gameplayLayerEl: HTMLElement;
  private readonly hpFillEl: HTMLElement;
  private readonly hpTextEl: HTMLElement;
  private readonly staminaFillEl: HTMLElement;
  private readonly staminaTextEl: HTMLElement;
  private readonly perfectDodgeFlashEl: HTMLElement;
  private readonly counterPillEl: HTMLElement;
  private readonly xpValueEl: HTMLElement;
  private readonly powerValueEl: HTMLElement;
  private readonly dnaCountEl: HTMLElement;
  private readonly dnaSlotEls: HTMLElement[] = [];
  private readonly synergyWrapEl: HTMLElement;
  private readonly biomeDotEl: HTMLElement;
  private readonly biomeZoneEl: HTMLElement;
  private readonly biomeNameEl: HTMLElement;
  private readonly timePillEl: HTMLElement;
  private readonly weatherPillEl: HTMLElement;
  private readonly infamyLabelEl: HTMLElement;
  private readonly infamyFillEl: HTMLElement;
  private readonly infamyPillEl: HTMLElement;
  private readonly worldTierBadgeEl: HTMLElement;
  private readonly dailyBadgeEl: HTMLElement;
  private readonly coldGaugeEl: HTMLElement;
  private readonly coldLabelEl: HTMLElement;
  private readonly coldFillEl: HTMLElement;

  private readonly timerEl: HTMLElement;
  private readonly muteBtnEl: HTMLButtonElement;
  private readonly codexBtnEl: HTMLButtonElement;
  private readonly settingsBtnEl: HTMLButtonElement;
  private readonly pauseBtnEl: HTMLButtonElement;
  private readonly fullscreenBtnEl: HTMLButtonElement;
  private readonly fpsEl: HTMLElement;
  private readonly savedPillEl: HTMLElement;
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D | null;

  private readonly skillBarEl: HTMLElement;
  private readonly skillSlotRefs: DesktopSkillSlotRefs[] = [];
  private readonly floatingLayerEl: HTMLElement;
  private readonly bossBarEl: HTMLElement;
  private readonly bossTagEl: HTMLElement;
  private readonly bossNameEl: HTMLElement;
  private readonly bossHpTextEl: HTMLElement;
  private readonly bossDnaRowEl: HTMLElement;
  private readonly bossHpTrailEl: HTMLElement;
  private readonly bossHpFillEl: HTMLElement;
  private readonly bossStaggerFillEl: HTMLElement;
  private readonly bossStaggerBadgeEl: HTMLElement;
  private readonly orbPromptEl: HTMLElement;
  private readonly orbPromptKeyEl: HTMLElement;
  private readonly orbPromptTextEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly unlockToastEl: HTMLElement;

  private readonly floatingTexts: FloatingDamageEntry[] = [];
  private readonly unlockQueue: UnlockToastItem[] = [];
  private unlockToastTimeoutId: number | null = null;
  private readonly projVec = new THREE.Vector3();
  private readonly unsubscribers: Array<() => void> = [];

  private toastTimeoutId: number | null = null;
  private savedTimeoutId: number | null = null;
  private toggleMuteHandler: (() => void) | null = null;
  private openCodexHandler: (() => void) | null = null;
  private openSettingsHandler: (() => void) | null = null;
  private openLeaderboardHandler: (() => void) | null = null;
  private toggleFullscreenHandler: (() => void) | null = null;

  private fpsAccumTime = 0;
  private fpsFrames = 0;
  private minimapAccum = 0;
  private minimapStaticCanvas: HTMLCanvasElement | null = null;
  private minimapStaticSize = 0;
  private lastTimerSeconds = -1;
  private lastBiomeId = '';
  private lastHpText = '';
  private lastHpWidth = '';
  private lastHpBand = -1;
  private lastStaminaWidth = '';
  private lastStaminaText = '';
  private lastStaminaExhausted = false;
  private lastBossStaggerWidth = '';
  private lastBossStaggered = false;
  private lastCounterActive = false;
  private perfectFlashTimeoutId: number | null = null;
  private lastXpVal = -1;
  private lastPowerVal = -1;
  private lastFpsVal = -1;

  private readonly onMuteClickBound: () => void;
  private readonly onCodexClickBound: () => void;
  private readonly onSettingsClickBound: () => void;
  private readonly onPauseClickBound: () => void;
  private readonly onFullscreenClickBound: () => void;

  constructor(
    container: HTMLElement,
    events: EventBus,
    initialBiome: BiomeConfig,
    initialMuted = false,
  ) {
    this.rootEl = container;
    this.rootEl.innerHTML = '';

    this.gameplayLayerEl = document.createElement('div');
    this.gameplayLayerEl.className = 'hud-gameplay-layer';

    // Floating damage numbers layer
    this.floatingLayerEl = document.createElement('div');
    this.floatingLayerEl.className = 'hud-floating-layer';

    const topBar = document.createElement('div');
    topBar.className = 'hud-top';

    // Left column: Status card + Active Synergy pills
    const leftCol = document.createElement('div');
    leftCol.className = 'hud-left-col';

    const statusPanel = document.createElement('div');
    statusPanel.className = 'hud-panel hud-status';

    const hpRow = document.createElement('div');
    hpRow.className = 'hud-row';
    hpRow.innerHTML = HEART_SVG;

    const hpTrack = document.createElement('div');
    hpTrack.className = 'hp-track';
    this.hpFillEl = document.createElement('div');
    this.hpFillEl.className = 'hp-fill';
    hpTrack.appendChild(this.hpFillEl);

    this.hpTextEl = document.createElement('span');
    this.hpTextEl.className = 'hud-value';
    this.hpTextEl.textContent = '100/100';
    hpRow.append(hpTrack, this.hpTextEl);

    const staminaRow = document.createElement('div');
    staminaRow.className = 'hud-row hud-row--stamina';
    staminaRow.innerHTML = STAMINA_SVG;

    const staminaTrack = document.createElement('div');
    staminaTrack.className = 'stamina-track';
    this.staminaFillEl = document.createElement('div');
    this.staminaFillEl.className = 'stamina-fill';
    staminaTrack.appendChild(this.staminaFillEl);

    this.staminaTextEl = document.createElement('span');
    this.staminaTextEl.className = 'hud-stamina-value';
    this.staminaTextEl.textContent = '100';
    staminaRow.append(staminaTrack, this.staminaTextEl);

    const xpRow = document.createElement('div');
    xpRow.className = 'hud-row hud-row--xp';
    xpRow.innerHTML = BIOMASS_SVG;

    this.xpValueEl = document.createElement('span');
    this.xpValueEl.className = 'hud-xp-value';
    this.xpValueEl.textContent = '0 XP';

    this.powerValueEl = document.createElement('span');
    this.powerValueEl.className = 'hud-power-pill';
    this.powerValueEl.textContent = 'PWR 0';

    xpRow.append(this.xpValueEl, this.powerValueEl);
    statusPanel.append(hpRow, staminaRow, xpRow);

    // Zone + Mini Time Indicator row stacked directly under Status Card (zero mobile overlap)
    const zoneTimeRow = document.createElement('div');
    zoneTimeRow.className = 'hud-zone-row';

    const biomeBadge = document.createElement('div');
    biomeBadge.className = 'hud-panel hud-biome';

    this.biomeDotEl = document.createElement('span');
    this.biomeDotEl.className = 'biome-dot';

    this.biomeZoneEl = document.createElement('span');
    this.biomeZoneEl.className = 'biome-zone';

    this.biomeNameEl = document.createElement('span');
    this.biomeNameEl.className = 'biome-name';
    biomeBadge.append(this.biomeDotEl, this.biomeZoneEl, this.biomeNameEl);

    this.timePillEl = document.createElement('div');
    this.timePillEl.className = 'hud-panel hud-time-pill is-day';

    this.weatherPillEl = document.createElement('div');
    this.weatherPillEl.className = 'hud-panel hud-weather-pill is-clear';

    zoneTimeRow.append(biomeBadge, this.timePillEl, this.weatherPillEl);

    // Compact Infamy Lv.X progress bar + World Tier + Daily badge stacked cleanly below Zone/Time
    const infamyRow = document.createElement('div');
    infamyRow.className = 'hud-infamy-row';

    this.infamyPillEl = document.createElement('div');
    this.infamyPillEl.className = 'hud-panel hud-infamy-pill';
    this.infamyLabelEl = document.createElement('span');
    this.infamyLabelEl.className = 'infamy-label';
    this.infamyLabelEl.textContent = 'INFAMY LV.0';

    const infamyTrack = document.createElement('div');
    infamyTrack.className = 'infamy-track';
    this.infamyFillEl = document.createElement('div');
    this.infamyFillEl.className = 'infamy-fill';
    infamyTrack.appendChild(this.infamyFillEl);
    this.infamyPillEl.append(this.infamyLabelEl, infamyTrack);

    this.worldTierBadgeEl = document.createElement('div');
    this.worldTierBadgeEl.className = 'hud-panel hud-wt-pill';
    this.worldTierBadgeEl.hidden = true;

    this.dailyBadgeEl = document.createElement('div');
    this.dailyBadgeEl.className = 'hud-panel hud-daily-pill';
    this.dailyBadgeEl.textContent = '⚡ DAILY +30%';
    this.dailyBadgeEl.hidden = true;

    infamyRow.append(this.infamyPillEl, this.worldTierBadgeEl, this.dailyBadgeEl);

    // Contextual Snow-Biome Cold Gauge (hidden unless coldPercent > 0)
    this.coldGaugeEl = document.createElement('div');
    this.coldGaugeEl.className = 'hud-panel hud-cold-gauge';
    this.coldGaugeEl.hidden = true;

    this.coldLabelEl = document.createElement('span');
    this.coldLabelEl.className = 'cold-label';
    this.coldLabelEl.textContent = '❄ 0%';

    const coldTrack = document.createElement('div');
    coldTrack.className = 'cold-track';
    this.coldFillEl = document.createElement('div');
    this.coldFillEl.className = 'cold-fill';
    coldTrack.appendChild(this.coldFillEl);
    this.coldGaugeEl.append(this.coldLabelEl, coldTrack);

    this.synergyWrapEl = document.createElement('div');
    this.synergyWrapEl.className = 'hud-synergies';

    leftCol.append(statusPanel, zoneTimeRow, infamyRow, this.coldGaugeEl, this.synergyWrapEl);

    // Right column: Utility buttons + Circular Mini-Map + Auto-save indicator
    const rightCol = document.createElement('div');
    rightCol.className = 'hud-right-col';

    const utilBar = document.createElement('div');
    utilBar.className = 'hud-util-bar';

    this.timerEl = document.createElement('div');
    this.timerEl.className = 'hud-panel hud-timer';
    this.timerEl.textContent = '00:00';

    this.muteBtnEl = document.createElement('button');
    this.muteBtnEl.type = 'button';
    this.muteBtnEl.className = 'hud-panel hud-icon-btn';
    this.muteBtnEl.title = 'Mute / Unmute Audio';

    this.codexBtnEl = document.createElement('button');
    this.codexBtnEl.type = 'button';
    this.codexBtnEl.className = 'hud-panel hud-icon-btn';
    this.codexBtnEl.title = 'DNA Codex & Pencapaian';
    this.codexBtnEl.innerHTML = CODEX_SVG;

    this.settingsBtnEl = document.createElement('button');
    this.settingsBtnEl.type = 'button';
    this.settingsBtnEl.className = 'hud-panel hud-icon-btn';
    this.settingsBtnEl.title = 'Pengaturan Kontrol & Grafis';
    this.settingsBtnEl.innerHTML = GEAR_SVG;

    this.pauseBtnEl = document.createElement('button');
    this.pauseBtnEl.type = 'button';
    this.pauseBtnEl.className = 'hud-panel hud-icon-btn';
    this.pauseBtnEl.title = 'Jeda & Papan Peringkat (P)';
    this.pauseBtnEl.innerHTML = TROPHY_SVG;

    this.fullscreenBtnEl = document.createElement('button');
    this.fullscreenBtnEl.type = 'button';
    this.fullscreenBtnEl.className = 'hud-panel hud-icon-btn';
    this.fullscreenBtnEl.title = 'Layar Penuh & Mode Landscape';
    this.fullscreenBtnEl.innerHTML = FULLSCREEN_SVG;

    this.fpsEl = document.createElement('div');
    this.fpsEl.className = 'hud-panel hud-fps';
    this.fpsEl.textContent = '-- FPS';

    utilBar.append(
      this.timerEl,
      this.muteBtnEl,
      this.codexBtnEl,
      this.settingsBtnEl,
      this.pauseBtnEl,
      this.fullscreenBtnEl,
      this.fpsEl,
    );

    const minimapWrap = document.createElement('div');
    minimapWrap.className = 'hud-panel hud-minimap-wrap';

    this.minimapCanvas = document.createElement('canvas');
    this.minimapCanvas.className = 'hud-minimap-canvas';
    this.minimapCanvas.width = 124;
    this.minimapCanvas.height = 124;
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    minimapWrap.appendChild(this.minimapCanvas);

    this.savedPillEl = document.createElement('div');
    this.savedPillEl.className = 'hud-panel hud-saved-pill';
    this.savedPillEl.textContent = '✓ Tersimpan';

    rightCol.append(utilBar, minimapWrap, this.savedPillEl);
    topBar.append(leftCol, rightCol);

    // Perfect Dodge blue-gold edge flash + COUNTER READY pill
    this.perfectDodgeFlashEl = document.createElement('div');
    this.perfectDodgeFlashEl.className = 'hud-perfect-dodge-flash';

    this.counterPillEl = document.createElement('div');
    this.counterPillEl.className = 'hud-panel hud-counter-pill';
    this.counterPillEl.textContent = '⚡ COUNTER READY!';

    // Toast notification
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'hud-panel hud-toast';

    // Slim queued Codex / Achievement unlock banner
    this.unlockToastEl = document.createElement('div');
    this.unlockToastEl.className = 'hud-panel hud-unlock-toast';

    // Unified Bottom-Center Action-RPG Stack (zero overlap between Orb Prompt, 5 DNA Slots & Boss HP Bar)
    const bottomCenterStack = document.createElement('div');
    bottomCenterStack.className = 'hud-bottom-center';

    // Contextual DNA Orb absorb prompt
    this.orbPromptEl = document.createElement('div');
    this.orbPromptEl.className = 'hud-panel hud-orb-prompt';

    this.orbPromptKeyEl = document.createElement('span');
    this.orbPromptKeyEl.className = 'orb-key-cap';
    this.orbPromptKeyEl.textContent = 'F';

    this.orbPromptTextEl = document.createElement('span');
    this.orbPromptTextEl.className = 'orb-prompt-text';
    this.orbPromptEl.append(this.orbPromptKeyEl, this.orbPromptTextEl);

    // 5 DNA Slots compact dock pill (above Boss HP Bar)
    const dnaDock = document.createElement('div');
    dnaDock.className = 'hud-panel hud-dna-dock';
    dnaDock.innerHTML = DNA_SVG;

    const slotsWrap = document.createElement('div');
    slotsWrap.className = 'dna-slots';
    for (let i = 0; i < 5; i++) {
      const slot = document.createElement('div');
      slot.className = 'dna-slot';
      slot.title = `Slot DNA ${i + 1}: Kosong`;
      this.dnaSlotEls.push(slot);
      slotsWrap.appendChild(slot);
    }

    this.dnaCountEl = document.createElement('span');
    this.dnaCountEl.className = 'hud-value hud-dna-count';
    this.dnaCountEl.textContent = '0/5';
    dnaDock.append(slotsWrap, this.dnaCountEl);

    // Action-RPG Bottom-Center Boss HP Bar with smooth trailing damage fill
    this.bossBarEl = document.createElement('div');
    this.bossBarEl.className = 'hud-panel hud-boss-bar';

    const bossHeader = document.createElement('div');
    bossHeader.className = 'boss-bar-head';

    this.bossTagEl = document.createElement('span');
    this.bossTagEl.className = 'boss-tag';
    this.bossTagEl.textContent = 'BOSS';

    this.bossNameEl = document.createElement('strong');
    this.bossNameEl.className = 'boss-name';

    this.bossHpTextEl = document.createElement('span');
    this.bossHpTextEl.className = 'boss-hp-text';

    bossHeader.append(this.bossTagEl, this.bossNameEl, this.bossHpTextEl);

    this.bossDnaRowEl = document.createElement('div');
    this.bossDnaRowEl.className = 'boss-dna-row';

    const bossTrack = document.createElement('div');
    bossTrack.className = 'boss-hp-track';
    this.bossHpTrailEl = document.createElement('div');
    this.bossHpTrailEl.className = 'boss-hp-trail';
    this.bossHpFillEl = document.createElement('div');
    this.bossHpFillEl.className = 'boss-hp-fill';
    bossTrack.append(this.bossHpTrailEl, this.bossHpFillEl);

    const staggerRow = document.createElement('div');
    staggerRow.className = 'boss-stagger-row';

    const staggerTrack = document.createElement('div');
    staggerTrack.className = 'boss-stagger-track';
    this.bossStaggerFillEl = document.createElement('div');
    this.bossStaggerFillEl.className = 'boss-stagger-fill';
    staggerTrack.appendChild(this.bossStaggerFillEl);

    this.bossStaggerBadgeEl = document.createElement('span');
    this.bossStaggerBadgeEl.className = 'boss-stagger-badge';
    this.bossStaggerBadgeEl.textContent = 'STAGGERED • +50% DMG';
    this.bossStaggerBadgeEl.hidden = true;

    staggerRow.append(staggerTrack, this.bossStaggerBadgeEl);

    this.bossBarEl.append(bossHeader, this.bossDnaRowEl, bossTrack, staggerRow);

    bottomCenterStack.append(this.counterPillEl, this.orbPromptEl, dnaDock, this.bossBarEl);

    // Bottom corner bar: Desktop 3-skill bar (bottom-left) + minimal controls hint (bottom-right)
    const bottomBar = document.createElement('div');
    bottomBar.className = 'hud-bottom';

    this.skillBarEl = document.createElement('div');
    this.skillBarEl.className = 'hud-skill-bar';

    for (let i = 0; i < 3; i++) {
      const root = document.createElement('div');
      root.className = 'hud-panel hud-skill-card';

      const cdFillEl = document.createElement('div');
      cdFillEl.className = 'skill-cd-fill';

      const head = document.createElement('div');
      head.className = 'skill-card-head';

      const keyEl = document.createElement('span');
      keyEl.className = 'skill-key-badge';
      keyEl.textContent = SKILL_KEY_LABELS[i];

      const tierEl = document.createElement('span');
      tierEl.className = 'skill-tier-badge';

      head.append(keyEl, tierEl);

      const nameEl = document.createElement('div');
      nameEl.className = 'skill-card-name';

      const cdTextEl = document.createElement('div');
      cdTextEl.className = 'skill-cd-text';

      root.append(cdFillEl, head, nameEl, cdTextEl);
      this.skillBarEl.appendChild(root);
      this.skillSlotRefs.push({ root, keyEl, nameEl, tierEl, cdFillEl, cdTextEl });
    }

    const hint = document.createElement('div');
    hint.className = 'hud-panel hud-hint';
    hint.textContent =
      'WASD • Klik/Spasi: Kombo • E: Heavy • Shift: Dodge • 1-3: Skill • F: Serap';
    bottomBar.append(this.skillBarEl, hint);

    this.gameplayLayerEl.append(
      this.perfectDodgeFlashEl,
      this.floatingLayerEl,
      topBar,
      this.toastEl,
      this.unlockToastEl,
      bottomCenterStack,
      bottomBar,
    );
    this.rootEl.appendChild(this.gameplayLayerEl);

    this.onMuteClickBound = () => this.toggleMuteHandler?.();
    this.onCodexClickBound = () => this.openCodexHandler?.();
    this.onSettingsClickBound = () => this.openSettingsHandler?.();
    this.onPauseClickBound = () => this.openLeaderboardHandler?.();
    this.onFullscreenClickBound = () => this.toggleFullscreenHandler?.();
    this.muteBtnEl.addEventListener('click', this.onMuteClickBound);
    this.codexBtnEl.addEventListener('click', this.onCodexClickBound);
    this.settingsBtnEl.addEventListener('click', this.onSettingsClickBound);
    this.pauseBtnEl.addEventListener('click', this.onPauseClickBound);
    this.fullscreenBtnEl.addEventListener('click', this.onFullscreenClickBound);

    this.setBiome(initialBiome);
    this.setDayPhase('day');
    this.setWeather('clear', false);
    this.setHealth(100, 100);
    this.setXp(0);
    this.setDnaSlots([null, null, null, null, null]);
    this.setMutedVisual(initialMuted);

    this.unsubscribers.push(
      events.on('biome:changed', ({ biome }) => this.setBiome(biome)),
      events.on('time:phaseChanged', ({ phase }) => this.setDayPhase(phase)),
      events.on('weather:changed', ({ weather, inSnow }) => this.setWeather(weather, inSnow)),
      events.on('player:coldChanged', ({ coldPercent, isFrozenDebuff, warming }) =>
        this.setColdGauge(coldPercent, isFrozenDebuff, warming),
      ),
      events.on('player:healthChanged', ({ current, max }) => this.setHealth(current, max)),
      events.on('player:staminaChanged', ({ current, max, exhausted }) =>
        this.setStamina(current, max, exhausted),
      ),
      events.on('combat:counterStateChanged', ({ active }) => this.setCounterReady(active)),
      events.on('player:xpChanged', ({ xp }) => this.setXp(xp)),
      events.on('player:dnaChanged', ({ slots, apexIds, zoneMap }) =>
        this.setDnaSlots(slots, apexIds, zoneMap),
      ),
      events.on('mutation:changed', ({ powerScore, activeSynergies }) => {
        this.setPowerScore(powerScore);
        this.setSynergies(activeSynergies);
      }),
      events.on('skill:cooldowns', ({ slots }) => this.setSkillCooldowns(slots)),
      events.on('hud:orbPrompt', ({ animal, isApex }) => this.setOrbPrompt(animal, Boolean(isApex))),
      events.on('hud:toast', ({ message, accentColor }) => this.showToast(message, accentColor)),
      events.on('codex:unlock', (item) => this.enqueueUnlockToast(item)),
      events.on('infamy:changed', (info) => this.setInfamyState(info)),
      events.on('save:saved', () => this.flashSavedIndicator()),
      events.on('audio:muteChanged', ({ muted }) => this.setMutedVisual(muted)),
      events.on('combat:damage', ({ target, amount, worldPos, kind }) =>
        this.spawnFloatingDamage(worldPos, amount, target, kind ?? 'normal'),
      ),
    );
  }

  onToggleMute(handler: () => void): void {
    this.toggleMuteHandler = handler;
  }

  onOpenCodex(handler: () => void): void {
    this.openCodexHandler = handler;
  }

  onOpenSettings(handler: () => void): void {
    this.openSettingsHandler = handler;
  }

  onOpenLeaderboard(handler: () => void): void {
    this.openLeaderboardHandler = handler;
  }

  onToggleFullscreen(handler: () => void): void {
    this.toggleFullscreenHandler = handler;
  }

  setDayPhase(phase: DayPhase): void {
    const info = PHASE_DISPLAY[phase];
    this.timePillEl.classList.remove('is-day', 'is-dusk', 'is-night', 'is-dawn');
    this.timePillEl.classList.add(`is-${phase}`);
    const nightTag = phase === 'night' ? ' <span class="night-xp-chip">+25% XP</span>' : '';
    this.timePillEl.innerHTML = `<span class="time-icon">${info.icon}</span><span>${info.label}</span>${nightTag}`;
  }

  setWeather(weather: WeatherState, inSnow: boolean): void {
    this.weatherPillEl.classList.remove('is-clear', 'is-fog', 'is-storm', 'is-blizzard');
    if (weather === 'storm' && inSnow) {
      this.weatherPillEl.classList.add('is-blizzard');
      this.weatherPillEl.textContent = '❄ Badai Salju';
    } else if (weather === 'storm') {
      this.weatherPillEl.classList.add('is-storm');
      this.weatherPillEl.textContent = '⛈ Badai';
    } else if (weather === 'fog') {
      this.weatherPillEl.classList.add('is-fog');
      this.weatherPillEl.textContent = '🌫 Kabut';
    } else {
      this.weatherPillEl.classList.add('is-clear');
      this.weatherPillEl.textContent = inSnow ? '❄ Salju' : '☁ Cerah';
    }
  }

  setDailyChallengeBadge(active: boolean, modTooltip = ''): void {
    this.dailyBadgeEl.hidden = !active;
    if (modTooltip) {
      this.dailyBadgeEl.title = modTooltip;
    }
  }

  setColdGauge(coldPercent: number, isFrozenDebuff: boolean, warming: boolean): void {
    if (coldPercent <= 0) {
      this.coldGaugeEl.hidden = true;
      return;
    }
    this.coldGaugeEl.hidden = false;
    this.coldGaugeEl.classList.toggle('is-frozen', isFrozenDebuff);
    this.coldGaugeEl.classList.toggle('is-warming', warming && !isFrozenDebuff);
    this.coldFillEl.style.width = `${Math.min(100, coldPercent)}%`;
    this.coldLabelEl.textContent = isFrozenDebuff
      ? '🥶 BEKU (-15% SPD)'
      : warming
        ? `🔥 Hangat ${coldPercent}%`
        : `❄ Dingin ${coldPercent}%`;
  }

  setGameplayVisible(visible: boolean): void {
    this.gameplayLayerEl.classList.toggle('is-hidden', !visible);
  }

  setMutedVisual(muted: boolean): void {
    this.muteBtnEl.innerHTML = muted ? SOUND_OFF_SVG : SOUND_ON_SVG;
    this.muteBtnEl.classList.toggle('is-muted', muted);
    this.muteBtnEl.title = muted ? 'Aktifkan Audio' : 'Bisukan Audio';
  }

  setSurvivalTime(seconds: number): void {
    const whole = Math.max(0, Math.floor(seconds));
    if (whole === this.lastTimerSeconds) return;
    this.lastTimerSeconds = whole;
    this.timerEl.textContent = formatSurvivalTime(whole);
  }

  setBiome(biome: BiomeConfig): void {
    if (biome.id === this.lastBiomeId) return;
    this.lastBiomeId = biome.id;
    this.biomeDotEl.style.backgroundColor = biome.accentColor;
    this.biomeDotEl.style.color = biome.accentColor;
    this.biomeZoneEl.textContent = `Zona ${biome.zoneIndex}`;
    this.biomeNameEl.textContent = biome.name;
  }

  setHealth(current: number, max: number): void {
    const pct = Math.max(0, Math.min(100, (current / Math.max(1, max)) * 100));
    const widthStr = `${pct.toFixed(1)}%`;
    if (widthStr !== this.lastHpWidth) {
      this.lastHpWidth = widthStr;
      this.hpFillEl.style.width = widthStr;
    }
    const band = pct <= 30 ? 2 : pct <= 60 ? 1 : 0;
    if (band !== this.lastHpBand) {
      this.lastHpBand = band;
      this.hpFillEl.classList.toggle('is-mid', band === 1);
      this.hpFillEl.classList.toggle('is-low', band === 2);
    }
    const hpStr = `${Math.ceil(current)}/${Math.round(max)}`;
    if (hpStr !== this.lastHpText) {
      this.lastHpText = hpStr;
      this.hpTextEl.textContent = hpStr;
    }
  }

  setStamina(current: number, max: number, exhausted: boolean): void {
    const pct = Math.max(0, Math.min(100, (current / Math.max(1, max)) * 100));
    const widthStr = `${pct.toFixed(1)}%`;
    if (widthStr !== this.lastStaminaWidth) {
      this.lastStaminaWidth = widthStr;
      this.staminaFillEl.style.width = widthStr;
    }
    if (exhausted !== this.lastStaminaExhausted) {
      this.lastStaminaExhausted = exhausted;
      this.staminaFillEl.classList.toggle('is-exhausted', exhausted);
    }
    const textStr = `${Math.round(current)}`;
    if (textStr !== this.lastStaminaText) {
      this.lastStaminaText = textStr;
      this.staminaTextEl.textContent = textStr;
    }
  }

  flashPerfectDodge(): void {
    if (this.perfectFlashTimeoutId !== null) {
      window.clearTimeout(this.perfectFlashTimeoutId);
    }
    this.perfectDodgeFlashEl.classList.add('is-active');
    this.perfectFlashTimeoutId = window.setTimeout(() => {
      this.perfectDodgeFlashEl.classList.remove('is-active');
      this.perfectFlashTimeoutId = null;
    }, 360);
  }

  setCounterReady(active: boolean): void {
    if (active === this.lastCounterActive) return;
    this.lastCounterActive = active;
    this.counterPillEl.classList.toggle('is-visible', active);
  }

  setXp(xp: number): void {
    if (xp === this.lastXpVal) return;
    this.lastXpVal = xp;
    this.xpValueEl.textContent = `${xp} XP`;
  }

  setPowerScore(powerScore: number): void {
    if (powerScore === this.lastPowerVal) return;
    this.lastPowerVal = powerScore;
    this.powerValueEl.textContent = `PWR ${powerScore}`;
  }

  setSynergies(synergies: readonly SynergyDef[]): void {
    this.synergyWrapEl.innerHTML = '';
    for (let i = 0; i < synergies.length; i++) {
      const syn = synergies[i];
      const pill = document.createElement('div');
      pill.className = 'hud-panel hud-synergy-pill';
      pill.style.borderColor = syn.accentColor;
      pill.style.color = syn.accentColor;
      pill.title = syn.description;
      pill.textContent = `★ ${syn.name}`;
      this.synergyWrapEl.appendChild(pill);
    }
  }

  setDnaSlots(
    slots: readonly (AnimalData | null)[],
    apexIds: ReadonlySet<string> = new Set(),
    zoneMap?: BodyZoneMap,
  ): void {
    let filled = 0;
    for (let i = 0; i < this.dnaSlotEls.length; i++) {
      const el = this.dnaSlotEls[i];
      const zone = BODY_ZONES[i];
      const zoneShort = BODY_ZONE_SHORT[zone];
      const zoneName = BODY_ZONE_LABELS[zone];
      const zSlot = zoneMap?.[zone] ?? null;
      const animal = zSlot ? zSlot.animal : slots[i];

      if (animal) {
        filled++;
        const isApex = zSlot ? zSlot.isApex : apexIds.has(animal.id);
        const level = zSlot?.level ?? 1;
        const isOpt = zSlot?.isOptimal ?? true;
        const tierHex = isApex ? '#fbbf24' : hexToCss(TIER_COLORS[animal.tier]);
        const bgHex = hexToCss(animal.color);
        el.classList.add('is-filled');
        el.classList.toggle('is-apex', isApex);
        el.style.borderColor = tierHex;
        el.style.backgroundColor = bgHex;
        const apexNote = isApex ? ' [⚡APEX]' : '';
        const optNote = isOpt ? ' ★OPTIMAL' : ' (Adaptif)';
        el.title = `${zoneName}: ${animal.name} Lv.${level}${apexNote}${optNote} — Skill: ${animal.skill.name}`;
        el.innerHTML = `<span class="dna-slot-zone">${zoneShort}</span>${isApex ? '<span class="dna-slot-apex">★</span>' : ''}<span class="dna-slot-code">${animal.iconCode}</span><span class="dna-slot-tier" style="background:${tierHex}">L${level}</span>`;
      } else {
        el.classList.remove('is-filled', 'is-apex');
        el.style.borderColor = '';
        el.style.backgroundColor = '';
        el.title = `${zoneName} (${SLOT_LABELS[i]}): Manusia`;
        el.innerHTML = `<span class="dna-slot-zone dna-slot-zone--empty">${zoneShort}</span>`;
      }
    }
    this.dnaCountEl.textContent = `${filled}/${this.dnaSlotEls.length}`;
  }

  setInfamyState(info: {
    threatLevel: number;
    threatPoints: number;
    prevThreshold: number;
    nextThreshold: number;
    worldTier: number;
    rivalActive: boolean;
    primeActive: boolean;
  }): void {
    const lv = info.threatLevel;
    const span = Math.max(1, info.nextThreshold - info.prevThreshold);
    const pct = lv >= 5 ? 100 : Math.max(0, Math.min(100, ((info.threatPoints - info.prevThreshold) / span) * 100));

    this.infamyLabelEl.textContent = info.primeActive
      ? 'PRIME SHOWDOWN'
      : info.rivalActive
        ? `RIVAL LV.${lv}`
        : `INFAMY LV.${lv}`;
    this.infamyFillEl.style.width = `${pct.toFixed(1)}%`;
    this.infamyPillEl.classList.toggle('is-alert', info.rivalActive || info.primeActive || lv >= 4);

    if (info.worldTier > 1) {
      this.worldTierBadgeEl.hidden = false;
      this.worldTierBadgeEl.textContent = `WT ${formatRomanWorldTier(info.worldTier)}`;
    } else {
      this.worldTierBadgeEl.hidden = true;
    }
  }

  /** Shows or updates the contextual Bottom-Center Boss / Rival / Prime Sovereign HP Bar. */
  updateBossBar(boss: Animal | null, rival: RivalChimera | null = null): void {
    if (rival && rival.alive) {
      const pct = Math.max(0, Math.min(100, (rival.hp / Math.max(1, rival.maxHp)) * 100));
      const widthStr = `${pct.toFixed(1)}%`;
      this.bossBarEl.classList.remove('is-purple', 'is-ice');
      this.bossBarEl.classList.toggle('is-rival', !rival.isPrime && !rival.isGhost);
      this.bossBarEl.classList.toggle('is-ghost', rival.isGhost);
      this.bossBarEl.classList.toggle('is-prime', rival.isPrime);
      this.bossTagEl.textContent = rival.isPrime
        ? rival.phase === 2
          ? 'PHASE II'
          : 'PHASE I'
        : rival.isGhost
          ? `GHOST #${rival.ghostRank ?? '?'}`
          : `RIVAL LV.${rival.level}`;
      this.bossNameEl.textContent = rival.isGhost
        ? `${rival.ghostPlayerName} • ${rival.ghostPowerScore} PWR`
        : rival.name;
      this.bossHpTextEl.textContent = `${Math.ceil(rival.hp)} / ${rival.maxHp}`;
      this.bossHpFillEl.style.width = widthStr;
      this.bossHpTrailEl.style.width = widthStr;

      // Render compact Rival / Ghost DNA badges
      if (this.bossDnaRowEl.dataset.uid !== String(rival.uid)) {
        this.bossDnaRowEl.dataset.uid = String(rival.uid);
        this.bossDnaRowEl.innerHTML = rival.dna
          .map((d) => {
            const bg = hexToCss(d.color);
            const border = rival.isPrime
              ? '#fbbf24'
              : rival.isGhost
                ? '#38e8ff'
                : hexToCss(TIER_COLORS[d.tier]);
            return `<span class="boss-dna-chip" style="background:${bg};border-color:${border}" title="${d.name}">${d.iconCode}</span>`;
          })
          .join('');
      }
      this.bossDnaRowEl.hidden = false;
      this.syncBossStaggerBar(rival.stagger, rival.maxStagger, rival.isStaggered);
      this.bossBarEl.classList.add('is-visible');
      return;
    }

    if (!boss || !boss.alive) {
      this.bossBarEl.classList.remove('is-visible', 'is-rival', 'is-ghost', 'is-prime', 'is-ice', 'is-staggered');
      this.bossDnaRowEl.hidden = true;
      return;
    }

    const pct = Math.max(0, Math.min(100, (boss.hp / Math.max(1, boss.maxHp)) * 100));
    const widthStr = `${pct.toFixed(1)}%`;
    const isEmperor = boss.data.id === 'boss_emperor_scorpion';
    const isMammoth = boss.data.id === 'boss_frost_mammoth';
    this.bossBarEl.classList.remove('is-rival', 'is-ghost', 'is-prime');
    this.bossBarEl.classList.toggle('is-purple', isEmperor);
    this.bossBarEl.classList.toggle('is-ice', isMammoth);
    this.bossTagEl.textContent = 'BOSS';
    this.bossNameEl.textContent = boss.data.name;
    this.bossHpTextEl.textContent = `${Math.ceil(boss.hp)} / ${boss.maxHp}`;
    this.bossDnaRowEl.hidden = true;
    this.bossHpFillEl.style.width = widthStr;
    this.bossHpTrailEl.style.width = widthStr;
    this.syncBossStaggerBar(boss.stagger, boss.maxStagger, boss.isStaggered);
    this.bossBarEl.classList.add('is-visible');
  }

  private syncBossStaggerBar(stagger: number, maxStagger: number, isStaggered: boolean): void {
    const pct =
      maxStagger > 0 ? Math.max(0, Math.min(100, (stagger / maxStagger) * 100)) : 0;
    const widthStr = `${isStaggered ? 100 : pct.toFixed(1)}%`;
    if (widthStr !== this.lastBossStaggerWidth) {
      this.lastBossStaggerWidth = widthStr;
      this.bossStaggerFillEl.style.width = widthStr;
    }
    if (isStaggered !== this.lastBossStaggered) {
      this.lastBossStaggered = isStaggered;
      this.bossBarEl.classList.toggle('is-staggered', isStaggered);
      this.bossStaggerBadgeEl.hidden = !isStaggered;
    }
  }

  setSkillCooldowns(slots: readonly SkillSlotHudState[]): void {
    this.skillBarEl.classList.toggle('is-visible', slots.length > 0);
    for (let i = 0; i < this.skillSlotRefs.length; i++) {
      const ref = this.skillSlotRefs[i];
      const slot = slots[i];
      if (!slot) {
        ref.root.classList.remove('is-visible');
        continue;
      }

      ref.root.classList.add('is-visible');
      const tierHex = hexToCss(TIER_COLORS[slot.animal.tier]);
      ref.root.style.borderColor = tierHex;
      ref.tierEl.textContent = `T${slot.animal.tier}`;
      ref.tierEl.style.color = tierHex;
      ref.nameEl.textContent = slot.animal.skill.name;

      const onCd = slot.remainingCooldown > 0.05;
      ref.root.classList.toggle('is-cooldown', onCd);
      if (onCd) {
        const pct = Math.min(100, (slot.remainingCooldown / Math.max(0.1, slot.totalCooldown)) * 100);
        ref.cdFillEl.style.height = `${pct.toFixed(1)}%`;
        ref.cdTextEl.textContent = `${slot.remainingCooldown.toFixed(1)}s`;
      } else {
        ref.cdFillEl.style.height = '0%';
        ref.cdTextEl.textContent = '';
      }
    }
  }

  setOrbPrompt(animal: AnimalData | null, isApex = false): void {
    if (!animal) {
      this.orbPromptEl.classList.remove('is-visible');
      return;
    }

    const tierColor = isApex ? '#fbbf24' : hexToCss(TIER_COLORS[animal.tier]);
    this.orbPromptEl.style.borderColor = tierColor;
    this.orbPromptKeyEl.style.borderColor = tierColor;
    this.orbPromptTextEl.textContent = isApex
      ? `⚡ Serap APEX DNA: ${animal.name}`
      : `Serap DNA: ${animal.name}`;
    this.orbPromptEl.classList.add('is-visible');
  }

  showToast(message: string, accentColor = '#5eead4'): void {
    if (this.toastTimeoutId !== null) {
      window.clearTimeout(this.toastTimeoutId);
    }
    this.toastEl.textContent = message;
    this.toastEl.style.borderColor = accentColor;
    this.toastEl.classList.add('is-visible');
    this.toastTimeoutId = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
      this.toastTimeoutId = null;
    }, 2800);
  }

  enqueueUnlockToast(item: UnlockToastItem): void {
    this.unlockQueue.push(item);
    if (this.unlockToastTimeoutId === null) {
      this.showNextUnlockToast();
    }
  }

  private showNextUnlockToast(): void {
    const next = this.unlockQueue.shift();
    if (!next) {
      this.unlockToastTimeoutId = null;
      return;
    }

    this.unlockToastEl.style.borderColor = next.accentColor;
    this.unlockToastEl.innerHTML = `
      <span class="unlock-toast-icon">${UNLOCK_ICON[next.kind]}</span>
      <div class="unlock-toast-body">
        <div class="unlock-toast-title" style="color:${next.accentColor}">${next.title}</div>
        <div class="unlock-toast-sub">${next.subtitle}</div>
      </div>
    `;
    this.unlockToastEl.classList.add('is-visible');

    this.unlockToastTimeoutId = window.setTimeout(() => {
      this.unlockToastEl.classList.remove('is-visible');
      this.unlockToastTimeoutId = window.setTimeout(() => {
        this.unlockToastTimeoutId = null;
        this.showNextUnlockToast();
      }, 260);
    }, 2900);
  }

  flashSavedIndicator(): void {
    if (this.savedTimeoutId !== null) {
      window.clearTimeout(this.savedTimeoutId);
    }
    this.savedPillEl.classList.add('is-visible');
    this.savedTimeoutId = window.setTimeout(() => {
      this.savedPillEl.classList.remove('is-visible');
      this.savedTimeoutId = null;
    }, 1900);
  }

  clearFloatingTexts(): void {
    for (let i = 0; i < this.floatingTexts.length; i++) {
      this.floatingTexts[i].el.remove();
    }
    this.floatingTexts.length = 0;
  }

  spawnFloatingDamage(
    worldPos: WorldPoint,
    amount: number,
    target: 'player' | 'animal',
    kind: DamageKind = 'normal',
  ): void {
    const el = document.createElement('div');
    const kindClass = target === 'player' ? 'player' : kind;
    el.className = `floating-dmg floating-dmg--${kindClass}`;
    if (kind === 'perfect_dodge') {
      el.textContent = 'PERFECT DODGE!';
    } else if (kind === 'armor_crack') {
      el.textContent = 'ARMOR CRACK!';
    } else if (kind === 'stagger_break') {
      el.textContent = 'STAGGERED!';
    } else if (kind === 'counter') {
      el.textContent = `COUNTER -${Math.round(amount)}!`;
    } else if (kind === 'resist') {
      el.textContent = `-${Math.round(amount)} RES`;
    } else {
      el.textContent = kind === 'crit' ? `-${Math.round(amount)}!` : `-${Math.round(amount)}`;
    }
    this.floatingLayerEl.appendChild(el);

    this.floatingTexts.push({
      el,
      worldPos: new THREE.Vector3(worldPos.x, worldPos.y, worldPos.z),
      age: 0,
      duration: 0.78,
      driftX: (Math.random() - 0.5) * 28,
    });
  }

  updateFloatingTexts(dt: number, camera: THREE.Camera, width: number, height: number): void {
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const item = this.floatingTexts[i];
      item.age += dt;
      const t = item.age / item.duration;
      if (t >= 1) {
        item.el.remove();
        this.floatingTexts.splice(i, 1);
        continue;
      }

      this.projVec.copy(item.worldPos);
      this.projVec.y += t * 1.15;
      this.projVec.project(camera);

      if (this.projVec.z > 1) {
        item.el.style.opacity = '0';
        continue;
      }

      const sx = (this.projVec.x * 0.5 + 0.5) * width + item.driftX * t;
      const sy = (-this.projVec.y * 0.5 + 0.5) * height - t * 24;
      const scale = t < 0.16 ? 0.85 + (t / 0.16) * 0.3 : 1.15 - (t - 0.16) * 0.25;

      item.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(2)})`;
      item.el.style.opacity = `${Math.max(0, 1 - Math.pow(t, 2.2)).toFixed(2)}`;
    }
  }

  /** Pre-renders the static island, biome rings, Snow sector, Frozen Pond, Campfires, River & Lake ONCE. */
  private ensureMinimapStaticLayer(size: number): HTMLCanvasElement {
    if (this.minimapStaticCanvas && this.minimapStaticSize === size) {
      return this.minimapStaticCanvas;
    }

    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const ctx = off.getContext('2d');
    if (ctx) {
      const cx = size * 0.5;
      const cy = size * 0.5;
      const mapRadius = size * 0.45;
      const scale = mapRadius / PLAYABLE_RADIUS;

      // Circular ocean background
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.49, 0, Math.PI * 2);
      ctx.fillStyle = '#145875';
      ctx.fill();

      const drawRing = (worldRadius: number, fill: string, stroke?: string): void => {
        ctx.beginPath();
        ctx.arc(cx, cy, worldRadius * scale, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      };

      drawRing(BIOMES[2].maxRadius, '#9c5a34', 'rgba(255,255,255,0.22)');
      drawRing(BIOMES[1].maxRadius, '#2e5d38', 'rgba(255,255,255,0.16)');
      drawRing(BIOMES[0].maxRadius, '#5bb547', 'rgba(255,255,255,0.18)');

      // Northern Snow & Glacier sector wedge + Frozen Pond + 3 Warm Campfires
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, PLAYABLE_RADIUS * scale, SNOW_CENTER_ANGLE - SNOW_HALF_ANGLE, SNOW_CENTER_ANGLE + SNOW_HALF_ANGLE);
      ctx.arc(cx, cy, SNOW_MIN_RADIUS * scale, SNOW_CENTER_ANGLE + SNOW_HALF_ANGLE, SNOW_CENTER_ANGLE - SNOW_HALF_ANGLE, true);
      ctx.closePath();
      ctx.fillStyle = '#dceef9';
      ctx.fill();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(
        cx + FROZEN_POND_CENTER_X * scale,
        cy + FROZEN_POND_CENTER_Z * scale,
        FROZEN_POND_RADIUS * scale,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = '#7dd3fc';
      ctx.fill();

      for (let i = 0; i < SNOW_CAMPFIRES.length; i++) {
        const cf = SNOW_CAMPFIRES[i];
        ctx.beginPath();
        ctx.arc(cx + cf.x * scale, cy + cf.z * scale, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = '#fb923c';
        ctx.fill();
      }
      ctx.restore();

      // Clip freshwater features cleanly to island circle
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.485, 0, Math.PI * 2);
      ctx.clip();

      const riverPts = getRiverPolyline();
      if (riverPts.length > 1) {
        ctx.beginPath();
        ctx.moveTo(cx + riverPts[0].x * scale, cy + riverPts[0].z * scale);
        for (let i = 1; i < riverPts.length; i++) {
          ctx.lineTo(cx + riverPts[i].x * scale, cy + riverPts[i].z * scale);
        }
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(216, 195, 142, 0.55)';
        ctx.lineWidth = Math.max(4.4, 15.5 * scale);
        ctx.stroke();
        ctx.strokeStyle = '#32c8d8';
        ctx.lineWidth = Math.max(2.6, 11.5 * scale);
        ctx.stroke();
      }

      ctx.beginPath();
      const lakeSamples = 20;
      for (let i = 0; i <= lakeSamples; i++) {
        const theta = (i / lakeSamples) * Math.PI * 2;
        const rad = getLakeRadiusAtAngle(theta) * scale;
        const lx = cx + LAKE_CENTER_X * scale + Math.cos(theta) * rad;
        const ly = cy + LAKE_CENTER_Z * scale + Math.sin(theta) * rad;
        if (i === 0) ctx.moveTo(lx, ly);
        else ctx.lineTo(lx, ly);
      }
      ctx.closePath();
      ctx.fillStyle = '#2ec4d6';
      ctx.fill();
      ctx.strokeStyle = 'rgba(216, 195, 142, 0.7)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    this.minimapStaticCanvas = off;
    this.minimapStaticSize = size;
    return off;
  }

  /** Renders the circular island Mini-Map throttled to 10 FPS using cached static terrain blit. */
  updateMinimap(
    dt: number,
    playerPos: THREE.Vector3,
    playerYaw: number,
    animals: readonly Animal[],
    orbs: readonly DnaOrb[],
    elapsed: number,
    rival: RivalChimera | null = null,
  ): void {
    if (!this.minimapCtx) return;
    this.minimapAccum += dt;
    if (this.minimapAccum < 0.1) return;
    this.minimapAccum = 0;

    const ctx = this.minimapCtx;
    const size = this.minimapCanvas.width;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const mapRadius = size * 0.45;
    const scale = mapRadius / PLAYABLE_RADIUS;

    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(this.ensureMinimapStaticLayer(size), 0, 0);

    // Wildlife & Boss dots colored by Tier / Boss Theme
    const bossPulse = 4.2 + Math.sin(elapsed * 6) * 1.1;
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      if (!a.alive) continue;
      const mx = cx + a.position.x * scale;
      const my = cy + a.position.z * scale;

      if (a.data.isBoss) {
        const bossColor =
          a.data.id === 'boss_emperor_scorpion'
            ? '#c026d3'
            : a.data.id === 'boss_frost_mammoth'
              ? '#38bdf8'
              : '#f97316';
        ctx.beginPath();
        ctx.arc(mx, my, bossPulse, 0, Math.PI * 2);
        ctx.fillStyle = bossColor;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        continue;
      }

      const tier = a.data.tier;
      ctx.beginPath();
      ctx.arc(mx, my, tier === 3 ? 3.1 : tier === 2 ? 2.3 : 1.8, 0, Math.PI * 2);
      ctx.fillStyle = tier === 3 ? '#fb7185' : tier === 2 ? '#fbbf24' : '#e2f8e9';
      ctx.fill();
    }

    // Glowing DNA Orb dots
    const orbPulse = 2.6 + Math.sin(elapsed * 7) * 0.8;
    for (let i = 0; i < orbs.length; i++) {
      const orb = orbs[i];
      if (orb.isExpired) continue;
      const ox = cx + orb.position.x * scale;
      const oy = cy + orb.position.z * scale;

      ctx.beginPath();
      ctx.arc(ox, oy, orbPulse, 0, Math.PI * 2);
      ctx.fillStyle = hexToCss(TIER_COLORS[orb.animal.tier]);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Active Ghost Rival (spectral cyan) / Bot Rival (crimson) / Prime Sovereign (gold) pulsing marker
    if (rival && rival.alive) {
      const rx = cx + rival.position.x * scale;
      const ry = cy + rival.position.z * scale;
      const pulse = 5.4 + Math.sin(elapsed * 8) * 1.4;
      ctx.beginPath();
      ctx.arc(rx, ry, pulse + 1.8, 0, Math.PI * 2);
      ctx.fillStyle = rival.isPrime
        ? 'rgba(251, 191, 36, 0.35)'
        : rival.isGhost
          ? 'rgba(56, 232, 255, 0.42)'
          : 'rgba(239, 68, 68, 0.35)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(rx, ry, 4.4, 0, Math.PI * 2);
      ctx.fillStyle = rival.isPrime ? '#fbbf24' : rival.isGhost ? '#38e8ff' : '#ef4444';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Directional player chevron at current world position
    const px = cx + playerPos.x * scale;
    const py = cy + playerPos.z * scale;
    const angle = Math.atan2(Math.sin(playerYaw), Math.cos(playerYaw));

    ctx.save();
    ctx.translate(px, py);
    // In canvas 2D: +X is right, +Y is south (+Z in Three.js)
    ctx.rotate(-angle);
    ctx.beginPath();
    ctx.moveTo(0, 6.2);
    ctx.lineTo(-4.2, -4.4);
    ctx.lineTo(0, -2.2);
    ctx.lineTo(4.2, -4.4);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  updateFps(dt: number): void {
    this.fpsAccumTime += dt;
    this.fpsFrames += 1;

    if (this.fpsAccumTime >= 0.35) {
      const fps = Math.round(this.fpsFrames / this.fpsAccumTime);
      if (fps !== this.lastFpsVal) {
        this.lastFpsVal = fps;
        this.fpsEl.textContent = `${fps} FPS`;
      }
      this.fpsAccumTime = 0;
      this.fpsFrames = 0;
    }
  }

  dispose(): void {
    if (this.toastTimeoutId !== null) {
      window.clearTimeout(this.toastTimeoutId);
      this.toastTimeoutId = null;
    }
    if (this.unlockToastTimeoutId !== null) {
      window.clearTimeout(this.unlockToastTimeoutId);
      this.unlockToastTimeoutId = null;
    }
    this.unlockQueue.length = 0;
    if (this.savedTimeoutId !== null) {
      window.clearTimeout(this.savedTimeoutId);
      this.savedTimeoutId = null;
    }
    this.muteBtnEl.removeEventListener('click', this.onMuteClickBound);
    this.codexBtnEl.removeEventListener('click', this.onCodexClickBound);
    this.settingsBtnEl.removeEventListener('click', this.onSettingsClickBound);
    this.pauseBtnEl.removeEventListener('click', this.onPauseClickBound);
    this.fullscreenBtnEl.removeEventListener('click', this.onFullscreenClickBound);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.clearFloatingTexts();
    this.gameplayLayerEl.remove();
  }
}
