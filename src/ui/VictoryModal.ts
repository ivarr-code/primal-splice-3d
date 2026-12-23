import {
  ANIMAL_BY_ID,
  hexToCss,
  TIER_COLORS,
  type AnimalId,
  type SynergyDef,
} from '../data/animals';
import {
  formatRomanWorldTier,
  getWorldTierScoreMultiplier,
} from '../systems/InfamySystem';
import {
  formatSurvivalTime,
  type SubmitRunResult,
} from '../systems/LeaderboardService';
import {
  copyScoreText,
  shareScoreCard,
  type ScoreCardInput,
} from '../systems/ScoreShareService';

export interface VictorySummaryData {
  readonly playerName: string;
  readonly worldTier: number;
  readonly powerScore: number;
  readonly survivalTime: number;
  readonly killsCount: number;
  readonly apexKills: number;
  readonly rivalKills: number;
  readonly dnaIds: readonly AnimalId[];
  readonly apexIds: readonly AnimalId[];
  readonly activeSynergies: readonly SynergyDef[];
  readonly codexPercent: number;
  readonly isDailyChallenge?: boolean;
  readonly dailyModifierLabels?: readonly string[];
}

export interface VictoryModalCallbacks {
  onClaimVictory: () => Promise<SubmitRunResult>;
  onContinueEndless: (heirloomId: AnimalId | null) => void;
  onPlayAgain: () => void;
  onBackToMenu: () => void;
}

/**
 * Responsive Victory & Endless Loop World Tier modal triggered upon defeating
 * the True Final Boss (Prime Sovereign Chimera):
 * - Option 1: Claim Victory -> submits to Global Supabase Leaderboard, shows APEX VICTOR PNG Share Card
 * - Option 2: Endless Loop -> pick 1 Heirloom DNA (locked as Apex!) and ascend to World Tier II/III+
 */
export class VictoryModal {
  private readonly overlayEl: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly wtBadgeEl: HTMLElement;
  private readonly statsGridEl: HTMLElement;
  private readonly heirloomSectionEl: HTMLElement;
  private readonly heirloomGridEl: HTMLElement;
  private readonly choiceActionsEl: HTMLElement;
  private readonly claimBtnEl: HTMLButtonElement;
  private readonly endlessBtnEl: HTMLButtonElement;

  private readonly claimedSectionEl: HTMLElement;
  private readonly claimedRankEl: HTMLElement;
  private readonly shareBtnEl: HTMLButtonElement;
  private readonly copyBtnEl: HTMLButtonElement;
  private readonly shareFeedbackEl: HTMLElement;
  private readonly playAgainBtnEl: HTMLButtonElement;
  private readonly backMenuBtnEl: HTMLButtonElement;

  private summary: VictorySummaryData | null = null;
  private submitResult: SubmitRunResult | null = null;
  private selectedHeirloomId: AnimalId | null = null;
  private isOpen = false;

  constructor(
    container: HTMLElement,
    private readonly callbacks: VictoryModalCallbacks,
  ) {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'victory-modal-overlay';
    this.overlayEl.hidden = true;

    this.cardEl = document.createElement('div');
    this.cardEl.className = 'hud-panel victory-modal';

    // Header
    const head = document.createElement('div');
    head.className = 'victory-header';
    const eyebrow = document.createElement('span');
    eyebrow.className = 'victory-eyebrow';
    eyebrow.textContent = '👑 PRIME SOVEREIGN DITAKLUKKAN';

    const title = document.createElement('h2');
    title.className = 'victory-title';
    title.textContent = 'APEX VICTOR — PULAU DITAKLUKKAN!';

    this.wtBadgeEl = document.createElement('span');
    this.wtBadgeEl.className = 'victory-wt-badge';
    head.append(eyebrow, title, this.wtBadgeEl);

    // Stats summary grid
    this.statsGridEl = document.createElement('div');
    this.statsGridEl.className = 'victory-stats-grid';

    // Heirloom DNA picker (for Endless Loop)
    this.heirloomSectionEl = document.createElement('div');
    this.heirloomSectionEl.className = 'victory-heirloom-section';
    const hLabel = document.createElement('div');
    hLabel.className = 'purge-section-label';
    hLabel.textContent = 'Pilih 1 DNA Warisan (Heirloom ⚡APEX) untuk Endless Loop:';
    this.heirloomGridEl = document.createElement('div');
    this.heirloomGridEl.className = 'victory-heirloom-grid';
    this.heirloomSectionEl.append(hLabel, this.heirloomGridEl);

    // Primary dual choices
    this.choiceActionsEl = document.createElement('div');
    this.choiceActionsEl.className = 'victory-choices';

    this.claimBtnEl = document.createElement('button');
    this.claimBtnEl.type = 'button';
    this.claimBtnEl.className = 'victory-btn victory-btn--claim';
    this.claimBtnEl.textContent = '🏆 Klaim Kemenangan & Simpan Skor';
    this.claimBtnEl.addEventListener('click', () => void this.handleClaimClick());

    this.endlessBtnEl = document.createElement('button');
    this.endlessBtnEl.type = 'button';
    this.endlessBtnEl.className = 'victory-btn victory-btn--endless';
    this.endlessBtnEl.addEventListener('click', () => {
      this.hide();
      this.callbacks.onContinueEndless(this.selectedHeirloomId);
    });

    this.choiceActionsEl.append(this.claimBtnEl, this.endlessBtnEl);

    // Post-claim share & replay section (shown after clicking Claim Victory)
    this.claimedSectionEl = document.createElement('div');
    this.claimedSectionEl.className = 'victory-claimed-section';
    this.claimedSectionEl.hidden = true;

    this.claimedRankEl = document.createElement('div');
    this.claimedRankEl.className = 'victory-rank-banner';

    const shareRow = document.createElement('div');
    shareRow.className = 'gameover-share-bar';

    this.shareBtnEl = document.createElement('button');
    this.shareBtnEl.type = 'button';
    this.shareBtnEl.className = 'share-btn share-btn--primary';
    this.shareBtnEl.textContent = '📸 Bagikan Kartu Skor (APEX VICTOR)';
    this.shareBtnEl.addEventListener('click', () => void this.handleShareCard());

    this.copyBtnEl = document.createElement('button');
    this.copyBtnEl.type = 'button';
    this.copyBtnEl.className = 'share-btn share-btn--secondary';
    this.copyBtnEl.textContent = '📋 Salin Teks Skor';
    this.copyBtnEl.addEventListener('click', () => void this.handleCopyText());
    shareRow.append(this.shareBtnEl, this.copyBtnEl);

    this.shareFeedbackEl = document.createElement('div');
    this.shareFeedbackEl.className = 'gameover-share-feedback';

    const replayRow = document.createElement('div');
    replayRow.className = 'gameover-actions';

    this.backMenuBtnEl = document.createElement('button');
    this.backMenuBtnEl.type = 'button';
    this.backMenuBtnEl.className = 'menu-btn menu-btn--ghost';
    this.backMenuBtnEl.textContent = 'Menu Awal';
    this.backMenuBtnEl.addEventListener('click', () => {
      this.hide();
      this.callbacks.onBackToMenu();
    });

    this.playAgainBtnEl = document.createElement('button');
    this.playAgainBtnEl.type = 'button';
    this.playAgainBtnEl.className = 'respawn-btn';
    this.playAgainBtnEl.textContent = 'Main Lagi';
    this.playAgainBtnEl.addEventListener('click', () => {
      this.hide();
      this.callbacks.onPlayAgain();
    });

    replayRow.append(this.backMenuBtnEl, this.playAgainBtnEl);
    this.claimedSectionEl.append(this.claimedRankEl, shareRow, this.shareFeedbackEl, replayRow);

    this.cardEl.append(
      head,
      this.statsGridEl,
      this.heirloomSectionEl,
      this.choiceActionsEl,
      this.claimedSectionEl,
    );
    this.overlayEl.appendChild(this.cardEl);
    container.appendChild(this.overlayEl);
  }

  isVisible(): boolean {
    return this.isOpen;
  }

  show(data: VictorySummaryData): void {
    this.summary = data;
    this.submitResult = null;
    this.isOpen = true;

    // Auto-select highest-tier DNA as default Heirloom so 1 tap works cleanly
    let defaultHeirloom: AnimalId | null = null;
    let bestTier = 0;
    for (const id of data.dnaIds) {
      const sp = ANIMAL_BY_ID[id];
      if (sp && sp.tier >= bestTier) {
        bestTier = sp.tier;
        defaultHeirloom = id;
      }
    }
    this.selectedHeirloomId = defaultHeirloom;

    const curRoman = formatRomanWorldTier(data.worldTier);
    const nextWt = data.worldTier + 1;
    const nextRoman = formatRomanWorldTier(nextWt);
    const curMult = getWorldTierScoreMultiplier(data.worldTier);
    const nextMult = getWorldTierScoreMultiplier(nextWt);

    this.wtBadgeEl.textContent = `WORLD TIER ${curRoman} SELESAI • MULTIPLIER x${curMult.toFixed(1)}`;
    this.statsGridEl.innerHTML = `
      <div class="gameover-stat-box">
        <span class="go-stat-label">Power Score</span>
        <strong class="go-stat-value go-stat-value--pwr">${data.powerScore}</strong>
      </div>
      <div class="gameover-stat-box">
        <span class="go-stat-label">Durasi</span>
        <strong class="go-stat-value">${formatSurvivalTime(data.survivalTime)}</strong>
      </div>
      <div class="gameover-stat-box">
        <span class="go-stat-label">Buruan</span>
        <strong class="go-stat-value">${data.killsCount}</strong>
      </div>
      <div class="gameover-stat-box">
        <span class="go-stat-label">Rival & Boss</span>
        <strong class="go-stat-value">${data.rivalKills}R / ${data.apexKills}A</strong>
      </div>
    `;

    this.renderHeirloomPicker(data.dnaIds, data.apexIds);

    this.claimBtnEl.disabled = false;
    this.claimBtnEl.textContent = '🏆 Klaim Kemenangan & Simpan Skor';
    this.endlessBtnEl.textContent = `⚡ Lanjut Endless Loop (World Tier ${nextRoman} • Skor x${nextMult.toFixed(1)})`;

    this.heirloomSectionEl.hidden = data.dnaIds.length === 0;
    this.choiceActionsEl.hidden = false;
    this.claimedSectionEl.hidden = true;
    this.shareFeedbackEl.classList.remove('is-visible');

    this.overlayEl.hidden = false;
    this.overlayEl.classList.add('is-visible');
  }

  hide(): void {
    this.isOpen = false;
    this.overlayEl.classList.remove('is-visible');
    this.overlayEl.hidden = true;
  }

  dispose(): void {
    this.overlayEl.remove();
  }

  private renderHeirloomPicker(dnaIds: readonly AnimalId[], apexIds: readonly AnimalId[]): void {
    this.heirloomGridEl.innerHTML = '';
    const apexSet = new Set(apexIds);

    for (const id of dnaIds) {
      const sp = ANIMAL_BY_ID[id];
      if (!sp) continue;
      const isSelected = this.selectedHeirloomId === id;
      const tierHex = apexSet.has(id) ? '#fbbf24' : hexToCss(TIER_COLORS[sp.tier]);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `victory-heirloom-card ${isSelected ? 'is-selected' : ''}`;
      btn.style.borderColor = isSelected ? '#fbbf24' : tierHex;
      btn.innerHTML = `
        <span class="victory-heirloom-code" style="background:${hexToCss(sp.color)}">${sp.iconCode}</span>
        <span class="victory-heirloom-name">${sp.name}</span>
        <span class="victory-heirloom-tag">⚡APEX T${sp.tier}</span>
      `;
      btn.addEventListener('click', () => {
        this.selectedHeirloomId = id;
        this.renderHeirloomPicker(dnaIds, apexIds);
      });
      this.heirloomGridEl.appendChild(btn);
    }
  }

  private async handleClaimClick(): Promise<void> {
    if (!this.summary) return;
    this.claimBtnEl.disabled = true;
    this.claimBtnEl.textContent = 'Menyimpan skor ke Papan Peringkat...';

    const res = await this.callbacks.onClaimVictory();
    this.submitResult = res;

    const srcLabel = res.source === 'global' ? 'Global Leaderboard' : 'Leaderboard Lokal';
    const rankStr = res.rank !== null ? `Peringkat #${res.rank} di ${srcLabel}!` : `Skor tersimpan di ${srcLabel}!`;
    this.claimedRankEl.textContent = `★ ${rankStr}`;

    this.heirloomSectionEl.hidden = true;
    this.choiceActionsEl.hidden = true;
    this.claimedSectionEl.hidden = false;
  }

  private buildCardInput(): ScoreCardInput | null {
    if (!this.summary) return null;
    return {
      playerName: this.summary.playerName,
      powerScore: this.summary.powerScore,
      survivalTime: this.summary.survivalTime,
      killsCount: this.summary.killsCount,
      apexKills: this.summary.apexKills,
      dnaIds: this.summary.dnaIds,
      apexIds: this.summary.apexIds,
      activeSynergies: this.summary.activeSynergies,
      isNewRecord: Boolean(this.submitResult?.isNewRecord),
      rank: this.submitResult?.rank ?? null,
      codexPercent: this.summary.codexPercent,
      isVictory: true,
      worldTier: this.summary.worldTier,
      isDailyChallenge: this.summary.isDailyChallenge,
      dailyModifierLabels: this.summary.dailyModifierLabels,
    };
  }

  private async handleShareCard(): Promise<void> {
    const input = this.buildCardInput();
    if (!input) return;
    this.shareBtnEl.disabled = true;
    this.shareBtnEl.textContent = 'Membuat kartu APEX VICTOR...';
    try {
      const res = await shareScoreCard(input);
      this.shareFeedbackEl.textContent =
        res.method === 'webshare'
          ? '✓ Kartu APEX VICTOR siap dibagikan!'
          : '✓ Kartu APEX VICTOR diunduh (primal-splice-score.png)!';
      this.shareFeedbackEl.classList.add('is-visible');
      window.setTimeout(() => URL.revokeObjectURL(res.previewUrl), 15000);
    } catch {
      this.shareFeedbackEl.textContent = 'Gagal membuat kartu gambar.';
      this.shareFeedbackEl.classList.add('is-visible');
    } finally {
      this.shareBtnEl.disabled = false;
      this.shareBtnEl.textContent = '📸 Bagikan Kartu Skor (APEX VICTOR)';
    }
  }

  private async handleCopyText(): Promise<void> {
    const input = this.buildCardInput();
    if (!input) return;
    const ok = await copyScoreText(input);
    this.shareFeedbackEl.textContent = ok
      ? '✓ Teks skor APEX VICTOR disalin ke clipboard!'
      : 'Gagal menyalin teks.';
    this.shareFeedbackEl.classList.add('is-visible');
  }
}
