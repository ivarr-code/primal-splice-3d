import { ANIMAL_BY_ID, hexToCss, TIER_COLORS, type AnimalId } from '../data/animals';
import {
  formatSurvivalTime,
  type LeaderboardEntry,
  type LeaderboardSource,
  type SubmitRunResult,
} from '../systems/LeaderboardService';
import type { SaveSnapshot } from '../systems/SaveManager';

export interface LeaderboardPanelCallbacks {
  onStartNew: () => void;
  onContinue: () => void;
  onOpenLeaderboard: () => void;
  onCloseLeaderboard: () => void;
  onPlayAgain: () => void;
  onBackToMenu: () => void;
  onNameChange: (name: string) => void;
}

export interface RunSummaryData {
  readonly powerScore: number;
  readonly survivalTime: number;
  readonly killsCount: number;
  readonly apexKills: number;
  readonly dnaIds: readonly AnimalId[];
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
  private readonly startRankBtnEl: HTMLButtonElement;

  private readonly rankOverlayEl: HTMLElement;
  private readonly rankTitleEl: HTMLElement;
  private readonly rankSourceBadgeEl: HTMLElement;
  private readonly rankTableBodyEl: HTMLElement;
  private readonly rankCloseBtnEl: HTMLButtonElement;

  private readonly gameOverOverlayEl: HTMLElement;
  private readonly recordBannerEl: HTMLElement;
  private readonly summaryGridEl: HTMLElement;
  private readonly summaryDnaEl: HTMLElement;
  private readonly gameOverSourceBadgeEl: HTMLElement;
  private readonly gameOverTableEl: HTMLElement;
  private readonly playAgainBtnEl: HTMLButtonElement;
  private readonly backMenuBtnEl: HTMLButtonElement;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private isRankOpen = false;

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

    this.startRankBtnEl = document.createElement('button');
    this.startRankBtnEl.type = 'button';
    this.startRankBtnEl.className = 'menu-btn menu-btn--ghost';
    this.startRankBtnEl.textContent = 'Papan Peringkat';
    this.startRankBtnEl.addEventListener('click', () => this.callbacks.onOpenLeaderboard());

    actions.append(this.continueBtnEl, this.startNewBtnEl, this.startRankBtnEl);
    startCard.append(titleWrap, nameGroup, actions);
    this.startOverlayEl.appendChild(startCard);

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

    this.rankCloseBtnEl = document.createElement('button');
    this.rankCloseBtnEl.type = 'button';
    this.rankCloseBtnEl.className = 'rank-close-btn';
    this.rankCloseBtnEl.textContent = 'Tutup';
    this.rankCloseBtnEl.addEventListener('click', () => this.callbacks.onCloseLeaderboard());
    rankHead.append(rankTitleGroup, this.rankCloseBtnEl);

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

    goActions.append(this.backMenuBtnEl, this.playAgainBtnEl);
    goCard.append(
      goHeader,
      this.summaryGridEl,
      this.summaryDnaEl,
      goRankHeadBar,
      goRankHead,
      this.gameOverTableEl,
      goActions,
    );
    this.gameOverOverlayEl.appendChild(goCard);

    container.append(this.startOverlayEl, this.rankOverlayEl, this.gameOverOverlayEl);

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && this.isRankOpen) {
        e.preventDefault();
        this.callbacks.onCloseLeaderboard();
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
  }

  showStartScreen(savedRun: SaveSnapshot | null): void {
    this.hideGameOver();
    this.hideLeaderboard();

    if (savedRun) {
      this.continueBtnEl.style.display = 'flex';
      this.continueMetaEl.textContent = `${savedRun.activeDNAIds.length}/5 DNA • PWR ${savedRun.powerScore} • ${formatSurvivalTime(savedRun.survivalTime)}`;
    } else {
      this.continueBtnEl.style.display = 'none';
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
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.startOverlayEl.remove();
    this.rankOverlayEl.remove();
    this.gameOverOverlayEl.remove();
  }
}
