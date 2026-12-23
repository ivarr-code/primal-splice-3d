import { ANIMAL_BY_ID, hexToCss, TIER_COLORS, type AnimalId, type SynergyDef } from '../data/animals';
import type { GameSettings } from '../core/EventBus';
import {
  formatSurvivalTime,
  type LeaderboardEntry,
  type LeaderboardSource,
  type SubmitRunResult,
} from '../systems/LeaderboardService';
import type { DailyChallengeInfo, DailyRecord } from '../systems/DailyChallengeManager';
import type { SaveSnapshot } from '../systems/SaveManager';
import {
  copyScoreText,
  shareScoreCard,
  type ScoreCardInput,
} from '../systems/ScoreShareService';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function isRunningStandalone(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    nav.standalone === true
  );
}

function isIosSafariBrowser(): boolean {
  const ua = window.navigator.userAgent;
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
  return isIos && isSafari;
}

export interface LeaderboardPanelCallbacks {
  onStartNew: () => void;
  onStartDaily: () => void;
  onContinue: () => void;
  onOpenLeaderboard: () => void;
  onCloseLeaderboard: () => void;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
  onSettingsChange: (next: GameSettings) => void;
  onReplayTutorial: () => void;
  onOpenCodex: () => void;
  onPlayAgain: () => void;
  onBackToMenu: () => void;
  onNameChange: (name: string) => void;
}

export interface RunSummaryData {
  readonly playerName: string;
  readonly powerScore: number;
  readonly survivalTime: number;
  readonly killsCount: number;
  readonly apexKills: number;
  readonly dnaIds: readonly AnimalId[];
  readonly apexIds: readonly AnimalId[];
  readonly activeSynergies: readonly SynergyDef[];
  readonly codexPercent: number;
  readonly isDailyChallenge?: boolean;
  readonly dailyModifierLabels?: readonly string[];
  readonly submitResult?: SubmitRunResult;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderDnaBadgesHtml(dnaIds: readonly AnimalId[]): string {
  if (dnaIds.length === 0) {
    return '<span class="lb-dna-empty">Manusia 0/5</span>';
  }
  return dnaIds
    .map((id) => {
      const animal = ANIMAL_BY_ID[id];
      if (!animal) return '';
      const bg = hexToCss(animal.color);
      const border = hexToCss(TIER_COLORS[animal.tier]);
      return `<span class="lb-dna-badge" style="background:${bg};border-color:${border}" title="${escapeHtml(animal.name)} (T${animal.tier})">${animal.iconCode}</span>`;
    })
    .join('');
}

function renderTableRowsHtml(
  entries: readonly LeaderboardEntry[],
  highlightId?: string,
): string {
  if (entries.length === 0) {
    return '<div class="lb-empty-state">Belum ada rekor tersimpan. Bertahan hidup & bermutasi untuk masuk Top 10!</div>';
  }

  return entries
    .map((entry, idx) => {
      const rank = idx + 1;
      const isCurrent = highlightId !== undefined && entry.id === highlightId;
      const rankClass = rank === 1 ? 'is-gold' : rank === 2 ? 'is-silver' : rank === 3 ? 'is-bronze' : '';
      const apexTag = entry.apexKills > 0 ? `<span class="lb-apex-chip">⚡${entry.apexKills}</span>` : '';

      return `
        <div class="lb-row ${isCurrent ? 'is-highlight' : ''}">
          <span class="lb-col-rank ${rankClass}">#${rank}</span>
          <span class="lb-col-name">${escapeHtml(entry.playerName)}</span>
          <span class="lb-col-pwr">${entry.powerScore}</span>
          <span class="lb-col-time">${formatSurvivalTime(entry.survivalTime)}</span>
          <span class="lb-col-kills">${entry.killsCount}${apexTag}</span>
          <span class="lb-col-dna">${renderDnaBadgesHtml(entry.dnaIds)}</span>
        </div>
      `;
    })
    .join('');
}

/**
 * Manages the Phase 4 full-screen overlays:
 * 1. Start Overlay (live 3D island background, player name, Continue / New Run / Leaderboard)
 * 2. Pause & Top-10 Leaderboard Modal
 * 3. Upgraded "Tumbang" Game Over Overlay with run summary, New Record badge, and compact Top 5
 */
export class LeaderboardPanel {
  private readonly startOverlayEl: HTMLElement;
  private readonly nameInputEl: HTMLInputElement;
  private readonly continueBtnEl: HTMLButtonElement;
  private readonly continueMetaEl: HTMLElement;
  private readonly startNewBtnEl: HTMLButtonElement;
  private readonly startDailyBtnEl: HTMLButtonElement;
  private readonly dailyModsEl: HTMLElement;
  private readonly dailyBestEl: HTMLElement;
  private readonly startRankBtnEl: HTMLButtonElement;
  private readonly startSettingsBtnEl: HTMLButtonElement;
  private readonly startCodexBtnEl: HTMLButtonElement;
  private readonly installPwaBtnEl: HTMLButtonElement;
  private readonly iosInstallHintEl: HTMLElement;
  private readonly replayTutorialBtnEl: HTMLButtonElement;
  private deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
  private readonly onBeforeInstallPromptBound: (e: Event) => void;
  private readonly onAppInstalledBound: () => void;

  private readonly rankOverlayEl: HTMLElement;
  private readonly rankTitleEl: HTMLElement;
  private readonly rankSourceBadgeEl: HTMLElement;
  private readonly rankTableBodyEl: HTMLElement;
  private readonly rankCodexBtnEl: HTMLButtonElement;
  private readonly rankSettingsBtnEl: HTMLButtonElement;
  private readonly rankCloseBtnEl: HTMLButtonElement;

  private readonly settingsOverlayEl: HTMLElement;
  private readonly sensSliderEl: HTMLInputElement;
  private readonly sensValueEl: HTMLElement;
  private readonly shakeToggleBtnEl: HTMLButtonElement;
  private readonly gfxHighBtnEl: HTMLButtonElement;
  private readonly gfxNormalBtnEl: HTMLButtonElement;
  private readonly gfxLowBtnEl: HTMLButtonElement;
  private readonly cutsceneFullBtnEl: HTMLButtonElement;
  private readonly cutsceneFastBtnEl: HTMLButtonElement;
  private readonly bgmSliderEl: HTMLInputElement;
  private readonly bgmValueEl: HTMLElement;
  private readonly sfxSliderEl: HTMLInputElement;
  private readonly sfxValueEl: HTMLElement;
  private readonly voiceSliderEl: HTMLInputElement;
  private readonly voiceValueEl: HTMLElement;
  private readonly ghostToggleBtnEl: HTMLButtonElement;
  private readonly settingsCloseBtnEl: HTMLButtonElement;

  private readonly gameOverOverlayEl: HTMLElement;
  private readonly recordBannerEl: HTMLElement;
  private readonly summaryGridEl: HTMLElement;
  private readonly summaryDnaEl: HTMLElement;
  private readonly shareCardBtnEl: HTMLButtonElement;
  private readonly copyTextBtnEl: HTMLButtonElement;
  private readonly shareFeedbackEl: HTMLElement;
  private readonly gameOverSourceBadgeEl: HTMLElement;
  private readonly gameOverTableEl: HTMLElement;
  private readonly gameOverCodexBtnEl: HTMLButtonElement;
  private readonly playAgainBtnEl: HTMLButtonElement;
  private readonly backMenuBtnEl: HTMLButtonElement;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private isRankOpen = false;
  private isSettingsOpen = false;
  private latestSummary: RunSummaryData | null = null;
  private lastPreviewObjectUrl: string | null = null;
  private currentSettings: GameSettings = {
    cameraSensitivity: 1.0,
    cameraShake: true,
    graphicsMode: 'normal',
    cutsceneMode: 'full',
    bgmVolume: 0.75,
    sfxVolume: 0.8,
    voiceVolume: 0.85,
    ghostRivalsEnabled: true,
  };

  constructor(
    container: HTMLElement,
    initialName: string,
    private readonly callbacks: LeaderboardPanelCallbacks,
  ) {
    // 1. Start Overlay
    this.startOverlayEl = document.createElement('div');
    this.startOverlayEl.className = 'start-overlay';

    const startCard = document.createElement('div');
    startCard.className = 'hud-panel start-card';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'start-title-wrap';
    titleWrap.innerHTML = `
      <span class="start-eyebrow">3D CHIMERA SANDBOX</span>
      <h1 class="start-title">PRIMAL SPLICE</h1>
      <p class="start-tagline">Buru satwa liar, serap DNA, dan racik chimera 5 slot terkuat di pulau.</p>
    `;

    const nameGroup = document.createElement('label');
    nameGroup.className = 'start-name-group';
    const nameLabel = document.createElement('span');
    nameLabel.className = 'start-name-label';
    nameLabel.textContent = 'Nama Pemburu';

    this.nameInputEl = document.createElement('input');
    this.nameInputEl.id = 'player-name-input';
    this.nameInputEl.name = 'playerName';
    this.nameInputEl.type = 'text';
    this.nameInputEl.className = 'start-name-input';
    this.nameInputEl.maxLength = 24;
    this.nameInputEl.placeholder = 'Survivor';
    this.nameInputEl.value = initialName;
    this.nameInputEl.addEventListener('input', () => {
      this.callbacks.onNameChange(this.nameInputEl.value);
    });
    nameGroup.append(nameLabel, this.nameInputEl);

    const actions = document.createElement('div');
    actions.className = 'start-actions';

    this.continueBtnEl = document.createElement('button');
    this.continueBtnEl.type = 'button';
    this.continueBtnEl.className = 'menu-btn menu-btn--continue';
    const contLabel = document.createElement('span');
    contLabel.textContent = 'Lanjutkan Permainan';
    this.continueMetaEl = document.createElement('span');
    this.continueMetaEl.className = 'menu-btn-meta';
    this.continueBtnEl.append(contLabel, this.continueMetaEl);
    this.continueBtnEl.addEventListener('click', () => this.callbacks.onContinue());

    this.startNewBtnEl = document.createElement('button');
    this.startNewBtnEl.type = 'button';
    this.startNewBtnEl.className = 'menu-btn menu-btn--primary';
    this.startNewBtnEl.textContent = 'Mulai Baru';
    this.startNewBtnEl.addEventListener('click', () => this.callbacks.onStartNew());

    // Compact Daily Challenge button beside/below Mulai Baru with today's 2 modifiers & local best
    this.startDailyBtnEl = document.createElement('button');
    this.startDailyBtnEl.type = 'button';
    this.startDailyBtnEl.className = 'menu-btn menu-btn--daily';
    const dailyHead = document.createElement('span');
    dailyHead.className = 'daily-btn-head';
    dailyHead.innerHTML = '<span>⚡ Daily Challenge</span><span class="daily-bonus-chip">+30% SKOR</span>';
    this.dailyModsEl = document.createElement('span');
    this.dailyModsEl.className = 'daily-btn-mods';
    this.dailyBestEl = document.createElement('span');
    this.dailyBestEl.className = 'menu-btn-meta';
    this.startDailyBtnEl.append(dailyHead, this.dailyModsEl, this.dailyBestEl);
    this.startDailyBtnEl.addEventListener('click', () => this.callbacks.onStartDaily());

    const primaryRow = document.createElement('div');
    primaryRow.className = 'start-primary-row';
    primaryRow.append(this.startNewBtnEl, this.startDailyBtnEl);

    const secondaryRow = document.createElement('div');
    secondaryRow.className = 'start-secondary-row';

    this.startRankBtnEl = document.createElement('button');
    this.startRankBtnEl.type = 'button';
    this.startRankBtnEl.className = 'menu-btn menu-btn--ghost';
    this.startRankBtnEl.textContent = 'Papan Peringkat';
    this.startRankBtnEl.addEventListener('click', () => this.callbacks.onOpenLeaderboard());

    this.startSettingsBtnEl = document.createElement('button');
    this.startSettingsBtnEl.type = 'button';
    this.startSettingsBtnEl.className = 'menu-btn menu-btn--ghost';
    this.startSettingsBtnEl.textContent = '⚙ Pengaturan';
    this.startSettingsBtnEl.addEventListener('click', () => this.callbacks.onOpenSettings());

    this.startCodexBtnEl = document.createElement('button');
    this.startCodexBtnEl.type = 'button';
    this.startCodexBtnEl.className = 'menu-btn menu-btn--codex';
    this.startCodexBtnEl.textContent = '📖 DNA Codex · 0%';
    this.startCodexBtnEl.addEventListener('click', () => this.callbacks.onOpenCodex());

    secondaryRow.append(this.startRankBtnEl, this.startSettingsBtnEl);

    this.installPwaBtnEl = document.createElement('button');
    this.installPwaBtnEl.type = 'button';
    this.installPwaBtnEl.className = 'menu-btn menu-btn--install';
    this.installPwaBtnEl.textContent = '⬇ Install Aplikasi';
    this.installPwaBtnEl.hidden = true;
    this.installPwaBtnEl.addEventListener('click', () => void this.handleInstallPwa());

    this.iosInstallHintEl = document.createElement('p');
    this.iosInstallHintEl.className = 'ios-install-hint';
    this.iosInstallHintEl.textContent =
      'Tip iOS: Tekan Bagikan lalu Tambah ke Layar Utama untuk layar penuh';
    this.iosInstallHintEl.hidden = !(isIosSafariBrowser() && !isRunningStandalone());

    actions.append(
      this.continueBtnEl,
      primaryRow,
      this.startCodexBtnEl,
      secondaryRow,
      this.installPwaBtnEl,
    );
    startCard.append(titleWrap, nameGroup, actions, this.iosInstallHintEl);
    this.startOverlayEl.appendChild(startCard);

    this.onBeforeInstallPromptBound = (event: Event) => {
      event.preventDefault();
      if (isRunningStandalone()) return;
      this.deferredInstallPrompt = event as BeforeInstallPromptEvent;
      this.installPwaBtnEl.hidden = false;
    };
    this.onAppInstalledBound = () => {
      this.deferredInstallPrompt = null;
      this.installPwaBtnEl.hidden = true;
      this.iosInstallHintEl.hidden = true;
    };
    window.addEventListener('beforeinstallprompt', this.onBeforeInstallPromptBound);
    window.addEventListener('appinstalled', this.onAppInstalledBound);

    // 2. Leaderboard / Pause Modal
    this.rankOverlayEl = document.createElement('div');
    this.rankOverlayEl.className = 'rank-modal-overlay';

    const rankDialog = document.createElement('div');
    rankDialog.className = 'hud-panel rank-modal';

    const rankHead = document.createElement('div');
    rankHead.className = 'rank-header';

    const rankTitleGroup = document.createElement('div');
    rankTitleGroup.className = 'rank-title-group';
    this.rankTitleEl = document.createElement('h2');
    this.rankTitleEl.className = 'rank-title';
    this.rankTitleEl.textContent = 'Papan Peringkat (Top 10)';

    this.rankSourceBadgeEl = document.createElement('span');
    this.rankSourceBadgeEl.className = 'lb-source-badge';
    rankTitleGroup.append(this.rankTitleEl, this.rankSourceBadgeEl);

    const rankBtnGroup = document.createElement('div');
    rankBtnGroup.className = 'rank-btn-group';

    this.rankCodexBtnEl = document.createElement('button');
    this.rankCodexBtnEl.type = 'button';
    this.rankCodexBtnEl.className = 'rank-settings-btn';
    this.rankCodexBtnEl.textContent = '📖 Codex · 0%';
    this.rankCodexBtnEl.addEventListener('click', () => this.callbacks.onOpenCodex());

    this.rankSettingsBtnEl = document.createElement('button');
    this.rankSettingsBtnEl.type = 'button';
    this.rankSettingsBtnEl.className = 'rank-settings-btn';
    this.rankSettingsBtnEl.textContent = '⚙ Pengaturan';
    this.rankSettingsBtnEl.addEventListener('click', () => this.callbacks.onOpenSettings());

    this.rankCloseBtnEl = document.createElement('button');
    this.rankCloseBtnEl.type = 'button';
    this.rankCloseBtnEl.className = 'rank-close-btn';
    this.rankCloseBtnEl.textContent = 'Tutup';
    this.rankCloseBtnEl.addEventListener('click', () => this.callbacks.onCloseLeaderboard());

    rankBtnGroup.append(this.rankCodexBtnEl, this.rankSettingsBtnEl, this.rankCloseBtnEl);
    rankHead.append(rankTitleGroup, rankBtnGroup);

    const rankTableHead = document.createElement('div');
    rankTableHead.className = 'lb-row lb-row--head';
    rankTableHead.innerHTML = `
      <span class="lb-col-rank">#</span>
      <span class="lb-col-name">Nama</span>
      <span class="lb-col-pwr">PWR</span>
      <span class="lb-col-time">Waktu</span>
      <span class="lb-col-kills">Buruan</span>
      <span class="lb-col-dna">Komposisi DNA</span>
    `;

    this.rankTableBodyEl = document.createElement('div');
    this.rankTableBodyEl.className = 'lb-table-body';

    rankDialog.append(rankHead, rankTableHead, this.rankTableBodyEl);
    this.rankOverlayEl.appendChild(rankDialog);

    // 2b. Compact Settings Modal (Controls & Graphics)
    this.settingsOverlayEl = document.createElement('div');
    this.settingsOverlayEl.className = 'settings-modal-overlay';

    const settingsDialog = document.createElement('div');
    settingsDialog.className = 'hud-panel settings-modal';

    const settingsHead = document.createElement('div');
    settingsHead.className = 'rank-header';
    const settingsTitle = document.createElement('h2');
    settingsTitle.className = 'rank-title';
    settingsTitle.textContent = '⚙ Pengaturan';

    this.settingsCloseBtnEl = document.createElement('button');
    this.settingsCloseBtnEl.type = 'button';
    this.settingsCloseBtnEl.className = 'rank-close-btn';
    this.settingsCloseBtnEl.textContent = 'Tutup';
    this.settingsCloseBtnEl.addEventListener('click', () => this.callbacks.onCloseSettings());
    settingsHead.append(settingsTitle, this.settingsCloseBtnEl);

    // Setting 1: Camera Sensitivity slider (0.5x - 2.0x)
    const sensGroup = document.createElement('div');
    sensGroup.className = 'setting-item';
    const sensTop = document.createElement('div');
    sensTop.className = 'setting-row-top';
    const sensLabel = document.createElement('label');
    sensLabel.className = 'setting-label';
    sensLabel.htmlFor = 'camera-sensitivity-slider';
    sensLabel.textContent = 'Sensitivitas Kamera';
    this.sensValueEl = document.createElement('span');
    this.sensValueEl.className = 'setting-value-pill';
    this.sensValueEl.textContent = '1.0x';
    sensTop.append(sensLabel, this.sensValueEl);

    this.sensSliderEl = document.createElement('input');
    this.sensSliderEl.id = 'camera-sensitivity-slider';
    this.sensSliderEl.type = 'range';
    this.sensSliderEl.className = 'setting-slider';
    this.sensSliderEl.min = '0.5';
    this.sensSliderEl.max = '2.0';
    this.sensSliderEl.step = '0.1';
    this.sensSliderEl.value = '1.0';
    this.sensSliderEl.addEventListener('input', () => {
      const val = Number(this.sensSliderEl.value);
      this.currentSettings = { ...this.currentSettings, cameraSensitivity: val };
      this.sensValueEl.textContent = `${val.toFixed(1)}x`;
      this.callbacks.onSettingsChange(this.currentSettings);
    });
    sensGroup.append(sensTop, this.sensSliderEl);

    // Setting 2: Camera Shake toggle
    const shakeGroup = document.createElement('div');
    shakeGroup.className = 'setting-item setting-item--inline';
    const shakeLabelWrap = document.createElement('div');
    shakeLabelWrap.innerHTML =
      '<div class="setting-label">Getaran Kamera</div><div class="setting-hint">Efek guncangan saat Crit, Skill berat & AoE Boss</div>';
    this.shakeToggleBtnEl = document.createElement('button');
    this.shakeToggleBtnEl.type = 'button';
    this.shakeToggleBtnEl.className = 'setting-toggle-btn is-on';
    this.shakeToggleBtnEl.textContent = 'Aktif';
    this.shakeToggleBtnEl.addEventListener('click', () => {
      this.currentSettings = {
        ...this.currentSettings,
        cameraShake: !this.currentSettings.cameraShake,
      };
      this.syncSettingsControls();
      this.callbacks.onSettingsChange(this.currentSettings);
    });
    shakeGroup.append(shakeLabelWrap, this.shakeToggleBtnEl);

    // Setting 3: 3-Preset Graphics Mode (Tinggi / Normal / Hemat)
    const gfxGroup = document.createElement('div');
    gfxGroup.className = 'setting-item';
    const gfxLabelWrap = document.createElement('div');
    gfxLabelWrap.innerHTML =
      '<div class="setting-label">Mode Grafis</div><div class="setting-hint">Tinggi (PC/Flagship) • Normal (Android 60 FPS) • Hemat (HP ringan)</div>';
    const gfxSeg = document.createElement('div');
    gfxSeg.className = 'setting-segment';

    this.gfxHighBtnEl = document.createElement('button');
    this.gfxHighBtnEl.type = 'button';
    this.gfxHighBtnEl.className = 'segment-btn';
    this.gfxHighBtnEl.textContent = 'Tinggi';
    this.gfxHighBtnEl.addEventListener('click', () => {
      this.currentSettings = { ...this.currentSettings, graphicsMode: 'high' };
      this.syncSettingsControls();
      this.callbacks.onSettingsChange(this.currentSettings);
    });

    this.gfxNormalBtnEl = document.createElement('button');
    this.gfxNormalBtnEl.type = 'button';
    this.gfxNormalBtnEl.className = 'segment-btn is-active';
    this.gfxNormalBtnEl.textContent = 'Normal';
    this.gfxNormalBtnEl.addEventListener('click', () => {
      this.currentSettings = { ...this.currentSettings, graphicsMode: 'normal' };
      this.syncSettingsControls();
      this.callbacks.onSettingsChange(this.currentSettings);
    });

    this.gfxLowBtnEl = document.createElement('button');
    this.gfxLowBtnEl.type = 'button';
    this.gfxLowBtnEl.className = 'segment-btn';
    this.gfxLowBtnEl.textContent = 'Hemat';
    this.gfxLowBtnEl.addEventListener('click', () => {
      this.currentSettings = { ...this.currentSettings, graphicsMode: 'low' };
      this.syncSettingsControls();
      this.callbacks.onSettingsChange(this.currentSettings);
    });

    gfxSeg.append(this.gfxHighBtnEl, this.gfxNormalBtnEl, this.gfxLowBtnEl);
    gfxGroup.append(gfxLabelWrap, gfxSeg);

    // Setting 4: Mutation Cutscene Mode (Penuh vs Cepat)
    const cutGroup = document.createElement('div');
    cutGroup.className = 'setting-item';
    const cutLabelWrap = document.createElement('div');
    cutLabelWrap.innerHTML =
      '<div class="setting-label">Cutscene Mutasi</div><div class="setting-hint">Penuh (~2.4d sinematik) atau Cepat (~1.0d)</div>';
    const cutSeg = document.createElement('div');
    cutSeg.className = 'setting-segment';

    this.cutsceneFullBtnEl = document.createElement('button');
    this.cutsceneFullBtnEl.type = 'button';
    this.cutsceneFullBtnEl.className = 'segment-btn is-active';
    this.cutsceneFullBtnEl.textContent = 'Penuh';
    this.cutsceneFullBtnEl.addEventListener('click', () => {
      this.currentSettings = { ...this.currentSettings, cutsceneMode: 'full' };
      this.syncSettingsControls();
      this.callbacks.onSettingsChange(this.currentSettings);
    });

    this.cutsceneFastBtnEl = document.createElement('button');
    this.cutsceneFastBtnEl.type = 'button';
    this.cutsceneFastBtnEl.className = 'segment-btn';
    this.cutsceneFastBtnEl.textContent = 'Cepat';
    this.cutsceneFastBtnEl.addEventListener('click', () => {
      this.currentSettings = { ...this.currentSettings, cutsceneMode: 'fast' };
      this.syncSettingsControls();
      this.callbacks.onSettingsChange(this.currentSettings);
    });

    cutSeg.append(this.cutsceneFullBtnEl, this.cutsceneFastBtnEl);
    cutGroup.append(cutLabelWrap, cutSeg);

    // Setting 5: 3 Independent Audio Volume Sliders (BGM, SFX, Animal Voices)
    const makeVolRow = (
      label: string,
      key: 'bgmVolume' | 'sfxVolume' | 'voiceVolume',
      initialVal: number,
    ): { row: HTMLElement; slider: HTMLInputElement; valEl: HTMLElement } => {
      const row = document.createElement('div');
      row.className = 'setting-vol-row';

      const head = document.createElement('div');
      head.className = 'setting-head-row';
      const lbl = document.createElement('span');
      lbl.className = 'setting-vol-label';
      lbl.textContent = label;
      const valEl = document.createElement('span');
      valEl.className = 'setting-val';
      valEl.textContent = `${Math.round(initialVal * 100)}%`;
      head.append(lbl, valEl);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '100';
      slider.step = '5';
      slider.value = `${Math.round(initialVal * 100)}`;
      slider.className = 'setting-slider';
      slider.addEventListener('input', () => {
        const pct = Math.max(0, Math.min(100, Number(slider.value)));
        valEl.textContent = `${pct}%`;
        this.currentSettings = { ...this.currentSettings, [key]: pct / 100 };
        this.callbacks.onSettingsChange(this.currentSettings);
      });

      row.append(head, slider);
      return { row, slider, valEl };
    };

    const audioGroup = document.createElement('div');
    audioGroup.className = 'setting-item setting-item--col setting-audio-group';
    const audioHeading = document.createElement('div');
    audioHeading.className = 'setting-label';
    audioHeading.textContent = 'Volume Audio';

    const bgmRow = makeVolRow('Musik (BGM)', 'bgmVolume', this.currentSettings.bgmVolume);
    const sfxRow = makeVolRow('Efek & Aksi (SFX)', 'sfxVolume', this.currentSettings.sfxVolume);
    const voiceRow = makeVolRow('Suara Hewan (Voice)', 'voiceVolume', this.currentSettings.voiceVolume);

    this.bgmSliderEl = bgmRow.slider;
    this.bgmValueEl = bgmRow.valEl;
    this.sfxSliderEl = sfxRow.slider;
    this.sfxValueEl = sfxRow.valEl;
    this.voiceSliderEl = voiceRow.slider;
    this.voiceValueEl = voiceRow.valEl;

    audioGroup.append(audioHeading, bgmRow.row, sfxRow.row, voiceRow.row);

    // Setting 6: Async PvP Ghost Rival Toggle (Leaderboard vs Bot only)
    const ghostGroup = document.createElement('div');
    ghostGroup.className = 'setting-item setting-item--inline';
    const ghostLabelWrap = document.createElement('div');
    ghostLabelWrap.innerHTML =
      '<div class="setting-label">Ghost Rival (Leaderboard)</div><div class="setting-hint">Lawan build Chimera asli pemain Global Leaderboard saat Infamy Lv.1–4</div>';
    this.ghostToggleBtnEl = document.createElement('button');
    this.ghostToggleBtnEl.type = 'button';
    this.ghostToggleBtnEl.className = 'setting-toggle-btn is-on';
    this.ghostToggleBtnEl.textContent = 'Aktif';
    this.ghostToggleBtnEl.addEventListener('click', () => {
      this.currentSettings = {
        ...this.currentSettings,
        ghostRivalsEnabled: !this.currentSettings.ghostRivalsEnabled,
      };
      this.syncSettingsControls();
      this.callbacks.onSettingsChange(this.currentSettings);
    });
    ghostGroup.append(ghostLabelWrap, this.ghostToggleBtnEl);

    // Setting 7: Replay 30s Micro-Tutorial
    const tutorialGroup = document.createElement('div');
    tutorialGroup.className = 'setting-item setting-item--inline';
    const tutorialLabelWrap = document.createElement('div');
    tutorialLabelWrap.innerHTML =
      '<div class="setting-label">Panduan Cepat (30 Detik)</div><div class="setting-hint">Tampilkan ulang 4 langkah kontrol, berburu, mutasi & skill</div>';
    this.replayTutorialBtnEl = document.createElement('button');
    this.replayTutorialBtnEl.type = 'button';
    this.replayTutorialBtnEl.className = 'setting-replay-btn';
    this.replayTutorialBtnEl.textContent = 'Ulangi Panduan';
    this.replayTutorialBtnEl.addEventListener('click', () => {
      this.callbacks.onReplayTutorial();
      this.replayTutorialBtnEl.textContent = '✓ Siap Dimulai';
      window.setTimeout(() => {
        this.replayTutorialBtnEl.textContent = 'Ulangi Panduan';
      }, 1800);
    });
    tutorialGroup.append(tutorialLabelWrap, this.replayTutorialBtnEl);

    settingsDialog.append(
      settingsHead,
      sensGroup,
      shakeGroup,
      gfxGroup,
      cutGroup,
      audioGroup,
      ghostGroup,
      tutorialGroup,
    );
    this.settingsOverlayEl.appendChild(settingsDialog);

    // 3. Upgraded "Tumbang" Game Over Overlay
    this.gameOverOverlayEl = document.createElement('div');
    this.gameOverOverlayEl.className = 'hud-defeat-overlay';

    const goCard = document.createElement('div');
    goCard.className = 'hud-panel gameover-card';

    const goHeader = document.createElement('div');
    goHeader.className = 'gameover-header';
    const goTitle = document.createElement('h2');
    goTitle.className = 'defeat-title';
    goTitle.textContent = 'Tumbang';
    this.recordBannerEl = document.createElement('span');
    this.recordBannerEl.className = 'gameover-record-badge';
    goHeader.append(goTitle, this.recordBannerEl);

    this.summaryGridEl = document.createElement('div');
    this.summaryGridEl.className = 'gameover-stats-grid';

    this.summaryDnaEl = document.createElement('div');
    this.summaryDnaEl.className = 'gameover-dna-row';

    // Share Score Card & Copy Text row
    const shareBar = document.createElement('div');
    shareBar.className = 'gameover-share-bar';

    this.shareCardBtnEl = document.createElement('button');
    this.shareCardBtnEl.type = 'button';
    this.shareCardBtnEl.className = 'share-btn share-btn--primary';
    this.shareCardBtnEl.textContent = '📸 Bagikan Skor';
    this.shareCardBtnEl.addEventListener('click', () => void this.handleShareCard());

    this.copyTextBtnEl = document.createElement('button');
    this.copyTextBtnEl.type = 'button';
    this.copyTextBtnEl.className = 'share-btn share-btn--secondary';
    this.copyTextBtnEl.textContent = '📋 Salin Teks Skor';
    this.copyTextBtnEl.addEventListener('click', () => void this.handleCopyText());

    shareBar.append(this.shareCardBtnEl, this.copyTextBtnEl);

    this.shareFeedbackEl = document.createElement('div');
    this.shareFeedbackEl.className = 'gameover-share-feedback';

    const goRankHeadBar = document.createElement('div');
    goRankHeadBar.className = 'gameover-rank-bar';

    const goRankLabel = document.createElement('div');
    goRankLabel.className = 'purge-section-label';
    goRankLabel.textContent = 'Papan Peringkat Tertinggi';

    this.gameOverSourceBadgeEl = document.createElement('span');
    this.gameOverSourceBadgeEl.className = 'lb-source-badge';
    goRankHeadBar.append(goRankLabel, this.gameOverSourceBadgeEl);

    const goRankHead = document.createElement('div');
    goRankHead.className = 'lb-row lb-row--head';
    goRankHead.innerHTML = `
      <span class="lb-col-rank">#</span>
      <span class="lb-col-name">Nama</span>
      <span class="lb-col-pwr">PWR</span>
      <span class="lb-col-time">Waktu</span>
      <span class="lb-col-kills">Buruan</span>
      <span class="lb-col-dna">DNA</span>
    `;

    this.gameOverTableEl = document.createElement('div');
    this.gameOverTableEl.className = 'lb-table-body lb-table-body--compact';

    const goActions = document.createElement('div');
    goActions.className = 'gameover-actions';

    this.gameOverCodexBtnEl = document.createElement('button');
    this.gameOverCodexBtnEl.type = 'button';
    this.gameOverCodexBtnEl.className = 'menu-btn menu-btn--ghost';
    this.gameOverCodexBtnEl.textContent = '📖 Codex · 0%';
    this.gameOverCodexBtnEl.addEventListener('click', () => this.callbacks.onOpenCodex());

    this.backMenuBtnEl = document.createElement('button');
    this.backMenuBtnEl.type = 'button';
    this.backMenuBtnEl.className = 'menu-btn menu-btn--ghost';
    this.backMenuBtnEl.textContent = 'Menu Awal';
    this.backMenuBtnEl.addEventListener('click', () => this.callbacks.onBackToMenu());

    this.playAgainBtnEl = document.createElement('button');
    this.playAgainBtnEl.type = 'button';
    this.playAgainBtnEl.className = 'respawn-btn';
    this.playAgainBtnEl.textContent = 'Main Lagi';
    this.playAgainBtnEl.addEventListener('click', () => this.callbacks.onPlayAgain());

    goActions.append(this.gameOverCodexBtnEl, this.backMenuBtnEl, this.playAgainBtnEl);
    goCard.append(
      goHeader,
      this.summaryGridEl,
      this.summaryDnaEl,
      shareBar,
      this.shareFeedbackEl,
      goRankHeadBar,
      goRankHead,
      this.gameOverTableEl,
      goActions,
    );
    this.gameOverOverlayEl.appendChild(goCard);

    container.append(
      this.startOverlayEl,
      this.rankOverlayEl,
      this.settingsOverlayEl,
      this.gameOverOverlayEl,
    );

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        if (this.isSettingsOpen) {
          e.preventDefault();
          this.callbacks.onCloseSettings();
        } else if (this.isRankOpen) {
          e.preventDefault();
          this.callbacks.onCloseLeaderboard();
        }
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
  }

  setCodexPercent(percent: number): void {
    this.startCodexBtnEl.textContent = `📖 DNA Codex · ${percent}%`;
    this.rankCodexBtnEl.textContent = `📖 Codex · ${percent}%`;
    this.gameOverCodexBtnEl.textContent = `📖 Codex · ${percent}%`;
  }

  showSettings(settings: GameSettings, isPausedInGame: boolean): void {
    this.currentSettings = { ...settings };
    this.syncSettingsControls();
    this.settingsCloseBtnEl.textContent = isPausedInGame ? 'Lanjutkan' : 'Tutup';
    this.isSettingsOpen = true;
    this.settingsOverlayEl.classList.add('is-visible');
  }

  hideSettings(): void {
    this.isSettingsOpen = false;
    this.settingsOverlayEl.classList.remove('is-visible');
  }

  private syncSettingsControls(): void {
    this.sensSliderEl.value = this.currentSettings.cameraSensitivity.toFixed(1);
    this.sensValueEl.textContent = `${this.currentSettings.cameraSensitivity.toFixed(1)}x`;

    const shakeOn = this.currentSettings.cameraShake;
    this.shakeToggleBtnEl.classList.toggle('is-on', shakeOn);
    this.shakeToggleBtnEl.textContent = shakeOn ? 'Aktif' : 'Mati';

    const mode = this.currentSettings.graphicsMode;
    this.gfxHighBtnEl.classList.toggle('is-active', mode === 'high');
    this.gfxNormalBtnEl.classList.toggle('is-active', mode === 'normal');
    this.gfxLowBtnEl.classList.toggle('is-active', mode === 'low');

    const isFast = this.currentSettings.cutsceneMode === 'fast';
    this.cutsceneFullBtnEl.classList.toggle('is-active', !isFast);
    this.cutsceneFastBtnEl.classList.toggle('is-active', isFast);

    const bgmPct = Math.round(this.currentSettings.bgmVolume * 100);
    this.bgmSliderEl.value = `${bgmPct}`;
    this.bgmValueEl.textContent = `${bgmPct}%`;

    const sfxPct = Math.round(this.currentSettings.sfxVolume * 100);
    this.sfxSliderEl.value = `${sfxPct}`;
    this.sfxValueEl.textContent = `${sfxPct}%`;

    const voicePct = Math.round(this.currentSettings.voiceVolume * 100);
    this.voiceSliderEl.value = `${voicePct}`;
    this.voiceValueEl.textContent = `${voicePct}%`;

    const ghostOn = this.currentSettings.ghostRivalsEnabled !== false;
    this.ghostToggleBtnEl.classList.toggle('is-on', ghostOn);
    this.ghostToggleBtnEl.textContent = ghostOn ? 'Aktif' : 'Bot Saja';
  }

  showStartScreen(
    savedRun: SaveSnapshot | null,
    dailyInfo?: DailyChallengeInfo,
    dailyRecord?: DailyRecord,
  ): void {
    this.hideGameOver();
    this.hideLeaderboard();

    if (savedRun) {
      this.continueBtnEl.style.display = 'flex';
      const dailyTag = savedRun.isDailyChallenge ? ' • ⚡DAILY' : '';
      this.continueMetaEl.textContent = `${savedRun.activeDNAIds.length}/5 DNA • PWR ${savedRun.powerScore} • ${formatSurvivalTime(savedRun.survivalTime)}${dailyTag}`;
    } else {
      this.continueBtnEl.style.display = 'none';
    }

    if (dailyInfo) {
      const [m1, m2] = dailyInfo.modifiers;
      this.dailyModsEl.textContent = `${m1.icon} ${m1.shortLabel}  •  ${m2.icon} ${m2.shortLabel}`;
      this.startDailyBtnEl.title = `${dailyInfo.dateKey}: ${m1.name} (${m1.description}) + ${m2.name} (${m2.description})`;
    }
    if (dailyRecord) {
      this.dailyBestEl.textContent =
        dailyRecord.bestPowerScore > 0
          ? `Rekor Hari Ini: PWR ${dailyRecord.bestPowerScore} (${formatSurvivalTime(dailyRecord.bestSurvivalTime)})`
          : `Tantangan ${dailyInfo?.dateKey ?? ''} • Belum dimainkan`;
    }

    this.startOverlayEl.classList.add('is-visible');
  }

  hideStartScreen(): void {
    this.startOverlayEl.classList.remove('is-visible');
  }

  showLeaderboardLoading(isPausedInGame: boolean): void {
    this.isRankOpen = true;
    this.rankTitleEl.textContent = isPausedInGame
      ? 'Jeda & Papan Peringkat (Top 10)'
      : 'Papan Peringkat (Top 10)';
    this.rankCloseBtnEl.textContent = isPausedInGame ? 'Lanjutkan' : 'Tutup';
    this.setSourceBadge(this.rankSourceBadgeEl, null);
    this.rankTableBodyEl.innerHTML =
      '<div class="lb-loading"><span class="lb-spinner"></span><span>Memuat papan peringkat global...</span></div>';
    this.rankOverlayEl.classList.add('is-visible');
  }

  showLeaderboard(
    entries: readonly LeaderboardEntry[],
    source: LeaderboardSource,
    isPausedInGame: boolean,
  ): void {
    this.isRankOpen = true;
    this.rankTitleEl.textContent = isPausedInGame
      ? 'Jeda & Papan Peringkat (Top 10)'
      : 'Papan Peringkat (Top 10)';
    this.rankCloseBtnEl.textContent = isPausedInGame ? 'Lanjutkan' : 'Tutup';
    this.setSourceBadge(this.rankSourceBadgeEl, source);
    this.rankTableBodyEl.innerHTML = renderTableRowsHtml(entries);
    this.rankOverlayEl.classList.add('is-visible');
  }

  hideLeaderboard(): void {
    this.isRankOpen = false;
    this.rankOverlayEl.classList.remove('is-visible');
  }

  showGameOver(summary: RunSummaryData): void {
    this.hideStartScreen();
    this.hideLeaderboard();
    this.latestSummary = summary;
    this.setCodexPercent(summary.codexPercent);
    this.shareFeedbackEl.classList.remove('is-visible');
    this.shareFeedbackEl.textContent = '';
    this.shareCardBtnEl.disabled = false;
    this.shareCardBtnEl.textContent = '📸 Bagikan Skor';
    this.copyTextBtnEl.textContent = '📋 Salin Teks Skor';

    const apexText = summary.apexKills > 0 ? ` (${summary.apexKills} Apex)` : '';
    this.summaryGridEl.innerHTML = `
      <div class="gameover-stat-box">
        <span class="go-stat-label">Power Score</span>
        <strong class="go-stat-value go-stat-value--pwr">${summary.powerScore}</strong>
      </div>
      <div class="gameover-stat-box">
        <span class="go-stat-label">Durasi Hidup</span>
        <strong class="go-stat-value">${formatSurvivalTime(summary.survivalTime)}</strong>
      </div>
      <div class="gameover-stat-box">
        <span class="go-stat-label">Total Buruan</span>
        <strong class="go-stat-value">${summary.killsCount}${apexText}</strong>
      </div>
    `;

    this.summaryDnaEl.innerHTML = `
      <span class="go-dna-label">Komposisi DNA Akhir:</span>
      <div class="go-dna-badges">${renderDnaBadgesHtml(summary.dnaIds)}</div>
    `;

    if (!summary.submitResult) {
      this.recordBannerEl.textContent = '';
      this.recordBannerEl.classList.remove('is-visible');
      this.setSourceBadge(this.gameOverSourceBadgeEl, null);
      this.gameOverTableEl.innerHTML =
        '<div class="lb-loading"><span class="lb-spinner"></span><span>Menyimpan skor ke papan peringkat...</span></div>';
    } else {
      const { rank, isNewRecord, entries, entry, source } = summary.submitResult;
      if (isNewRecord && rank !== null) {
        this.recordBannerEl.textContent =
          rank === 1 ? '★ Rekor Baru #1!' : `★ Rekor Baru! (#${rank})`;
        this.recordBannerEl.classList.add('is-visible');
      } else {
        this.recordBannerEl.textContent = '';
        this.recordBannerEl.classList.remove('is-visible');
      }
      this.setSourceBadge(this.gameOverSourceBadgeEl, source);
      this.gameOverTableEl.innerHTML = renderTableRowsHtml(entries.slice(0, 5), entry.id);
    }

    this.gameOverOverlayEl.classList.add('is-visible');
  }

  private setSourceBadge(el: HTMLElement, source: LeaderboardSource | null): void {
    el.classList.remove('is-global', 'is-local', 'is-loading');
    if (source === null) {
      el.classList.add('is-loading');
      el.textContent = 'Menyinkronkan...';
    } else if (source === 'global') {
      el.classList.add('is-global');
      el.textContent = '● Global';
    } else {
      el.classList.add('is-local');
      el.textContent = '● Lokal / Offline';
    }
  }

  hideGameOver(): void {
    this.gameOverOverlayEl.classList.remove('is-visible');
  }

  dispose(): void {
    if (this.lastPreviewObjectUrl) {
      URL.revokeObjectURL(this.lastPreviewObjectUrl);
      this.lastPreviewObjectUrl = null;
    }
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('beforeinstallprompt', this.onBeforeInstallPromptBound);
    window.removeEventListener('appinstalled', this.onAppInstalledBound);
    this.startOverlayEl.remove();
    this.rankOverlayEl.remove();
    this.settingsOverlayEl.remove();
    this.gameOverOverlayEl.remove();
  }

  private async handleInstallPwa(): Promise<void> {
    if (!this.deferredInstallPrompt) return;
    const promptEv = this.deferredInstallPrompt;
    this.deferredInstallPrompt = null;
    try {
      await promptEv.prompt();
      const choice = await promptEv.userChoice;
      if (choice.outcome === 'accepted') {
        this.installPwaBtnEl.hidden = true;
      }
    } catch {
      this.installPwaBtnEl.hidden = true;
    }
  }

  private buildScoreCardInput(): ScoreCardInput | null {
    if (!this.latestSummary) return null;
    const s = this.latestSummary;
    return {
      playerName: s.playerName,
      powerScore: s.powerScore,
      survivalTime: s.survivalTime,
      killsCount: s.killsCount,
      apexKills: s.apexKills,
      dnaIds: s.dnaIds,
      apexIds: s.apexIds,
      activeSynergies: s.activeSynergies,
      isNewRecord: Boolean(s.submitResult?.isNewRecord),
      rank: s.submitResult?.rank ?? null,
      codexPercent: s.codexPercent,
      isDailyChallenge: s.isDailyChallenge,
      dailyModifierLabels: s.dailyModifierLabels,
    };
  }

  private async handleShareCard(): Promise<void> {
    const input = this.buildScoreCardInput();
    if (!input) return;

    this.shareCardBtnEl.disabled = true;
    this.shareCardBtnEl.textContent = 'Membuat Kartu PNG...';

    try {
      if (this.lastPreviewObjectUrl) {
        URL.revokeObjectURL(this.lastPreviewObjectUrl);
        this.lastPreviewObjectUrl = null;
      }
      const res = await shareScoreCard(input);
      this.lastPreviewObjectUrl = res.previewUrl;
      this.shareFeedbackEl.innerHTML =
        res.method === 'webshare'
          ? '<span>✓ Kartu skor siap dibagikan!</span>'
          : `<img class="share-preview-thumb" src="${res.previewUrl}" alt="Preview kartu skor" /><span>✓ File <strong>primal-splice-score.png</strong> berhasil diunduh!</span>`;
      this.shareFeedbackEl.classList.add('is-visible');
    } catch {
      this.shareFeedbackEl.textContent = 'Gagal membuat kartu skor PNG.';
      this.shareFeedbackEl.classList.add('is-visible');
    } finally {
      this.shareCardBtnEl.disabled = false;
      this.shareCardBtnEl.textContent = '📸 Bagikan Skor';
    }
  }

  private async handleCopyText(): Promise<void> {
    const input = this.buildScoreCardInput();
    if (!input) return;

    const ok = await copyScoreText(input);
    this.copyTextBtnEl.textContent = ok ? '✓ Teks Tersalin!' : 'Gagal Menyalin';
    window.setTimeout(() => {
      this.copyTextBtnEl.textContent = '📋 Salin Teks Skor';
    }, 2000);
  }
}
