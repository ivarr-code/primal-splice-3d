import {
  hexToCss,
  SOCKET_LABELS,
  TIER_COLORS,
  type AnimalData,
  type SynergyDef,
} from '../data/animals';
import type { EventBus, GameEventMap } from '../core/EventBus';

export interface MutationModalCallbacks {
  onConfirm: (replaceIndex: number) => void;
  onCancel: () => void;
}

type PurgePayload = GameEventMap['mutation:purgeRequired'];

/**
 * Clean, high-contrast Purge & Splice modal displayed when absorbing a new unique DNA
 * at full 5/5 mutation capacity. Responsive for both desktop (ESC supported) and mobile thumbs.
 */
export class MutationModal {
  private readonly overlayEl: HTMLElement;
  private readonly incomingWrapEl: HTMLElement;
  private readonly gridEl: HTMLElement;
  private readonly previewEl: HTMLElement;
  private readonly confirmBtnEl: HTMLButtonElement;
  private readonly cancelBtnEl: HTMLButtonElement;

  private readonly unsubscribers: Array<() => void> = [];
  private payload: PurgePayload | null = null;
  private selectedIndex: number | null = null;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onConfirmClickBound: () => void;
  private readonly onCancelClickBound: () => void;

  constructor(
    container: HTMLElement,
    events: EventBus,
    private readonly callbacks: MutationModalCallbacks,
  ) {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'purge-modal-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'hud-panel purge-modal';

    const header = document.createElement('div');
    header.className = 'purge-header';

    const titleGroup = document.createElement('div');
    const title = document.createElement('h2');
    title.className = 'purge-title';
    title.textContent = 'Slot DNA Penuh (5/5)';

    const subtitle = document.createElement('p');
    subtitle.className = 'purge-subtitle';
    subtitle.textContent = 'Pilih 1 DNA lama untuk di-Purge & diganti dengan DNA baru.';
    titleGroup.append(title, subtitle);

    const slowBadge = document.createElement('span');
    slowBadge.className = 'purge-slow-badge';
    slowBadge.textContent = 'SLOW-MO';

    header.append(titleGroup, slowBadge);

    this.incomingWrapEl = document.createElement('div');
    this.incomingWrapEl.className = 'purge-incoming';

    const gridLabel = document.createElement('div');
    gridLabel.className = 'purge-section-label';
    gridLabel.textContent = 'DNA Aktif (Klik / Tap untuk Ganti)';

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'purge-grid';

    this.previewEl = document.createElement('div');
    this.previewEl.className = 'purge-preview';

    const footer = document.createElement('div');
    footer.className = 'purge-footer';

    this.cancelBtnEl = document.createElement('button');
    this.cancelBtnEl.type = 'button';
    this.cancelBtnEl.className = 'purge-btn purge-btn--cancel';
    this.cancelBtnEl.textContent = 'Tolak / Batal (ESC)';

    this.confirmBtnEl = document.createElement('button');
    this.confirmBtnEl.type = 'button';
    this.confirmBtnEl.className = 'purge-btn purge-btn--confirm';
    this.confirmBtnEl.textContent = 'Purge & Splice';
    this.confirmBtnEl.disabled = true;

    footer.append(this.cancelBtnEl, this.confirmBtnEl);
    dialog.append(
      header,
      this.incomingWrapEl,
      gridLabel,
      this.gridEl,
      this.previewEl,
      footer,
    );
    this.overlayEl.appendChild(dialog);
    container.appendChild(this.overlayEl);

    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onConfirmClickBound = this.handleConfirm.bind(this);
    this.onCancelClickBound = this.handleCancel.bind(this);

    window.addEventListener('keydown', this.onKeyDownBound);
    this.confirmBtnEl.addEventListener('click', this.onConfirmClickBound);
    this.cancelBtnEl.addEventListener('click', this.onCancelClickBound);

    this.unsubscribers.push(
      events.on('mutation:purgeRequired', (p) => this.open(p)),
      events.on('mutation:modalClosed', () => this.close()),
    );
  }

  open(payload: PurgePayload): void {
    this.payload = payload;
    this.selectedIndex = null;
    this.confirmBtnEl.disabled = true;

    this.renderIncoming(payload.incoming, payload.incomingIsApex);
    this.renderActiveCards(payload);
    this.renderPreview();

    this.overlayEl.classList.add('is-visible');
  }

  close(): void {
    this.payload = null;
    this.selectedIndex = null;
    this.overlayEl.classList.remove('is-visible');
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.confirmBtnEl.removeEventListener('click', this.onConfirmClickBound);
    this.cancelBtnEl.removeEventListener('click', this.onCancelClickBound);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.overlayEl.remove();
  }

  private renderIncoming(animal: AnimalData, isApex: boolean): void {
    const tierHex = isApex ? '#fbbf24' : hexToCss(TIER_COLORS[animal.tier]);
    const colorHex = hexToCss(animal.color);
    const pwrVal = animal.powerValue + (isApex ? 350 : 0);
    const newPill = isApex ? '⚡ APEX DNA' : 'DNA BARU';
    this.incomingWrapEl.style.borderColor = tierHex;
    this.incomingWrapEl.innerHTML = `
      <div class="purge-incoming-badge" style="background:${colorHex};border-color:${tierHex}">
        <span>${animal.iconCode}</span>
        <span class="purge-tier-tag" style="background:${tierHex}">T${animal.tier}</span>
      </div>
      <div class="purge-incoming-info">
        <div class="purge-incoming-top">
          <span class="purge-new-pill">${newPill}</span>
          <strong class="purge-animal-name">${animal.name}</strong>
          <span class="purge-socket-tag">${SOCKET_LABELS[animal.socket]}</span>
          <span class="purge-pwr-tag">PWR +${pwrVal}</span>
        </div>
        <div class="purge-stats-line">${animal.statSummary}${isApex ? ' (+20% Apex)' : ''}</div>
        <div class="purge-skill-line">Skill: <strong>${animal.skill.name}</strong> — ${animal.skill.description}</div>
      </div>
    `;
  }

  private renderActiveCards(payload: PurgePayload): void {
    this.gridEl.innerHTML = '';

    payload.activeDNA.forEach((animal, index) => {
      const preview = payload.previewReplace(index);
      const isApex = payload.apexIds.has(animal.id);
      const delta = preview.powerDelta;
      const deltaClass = delta > 0 ? 'is-pos' : delta < 0 ? 'is-neg' : 'is-flat';
      const deltaText = delta > 0 ? `+${delta} PWR` : `${delta} PWR`;
      const tierHex = isApex ? '#fbbf24' : hexToCss(TIER_COLORS[animal.tier]);
      const colorHex = hexToCss(animal.color);

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'purge-card';
      card.dataset.index = String(index);
      card.innerHTML = `
        <div class="purge-card-head">
          <span class="purge-card-icon" style="background:${colorHex};border-color:${tierHex}">${animal.iconCode}</span>
          <span class="purge-card-tier" style="color:${tierHex}">${isApex ? '⚡' : ''}T${animal.tier}</span>
          <span class="purge-delta ${deltaClass}">${deltaText}</span>
        </div>
        <div class="purge-card-name">${animal.name}</div>
        <div class="purge-card-stat">${animal.statSummary}</div>
        <div class="purge-card-skill">${animal.skill.name}</div>
      `;

      card.addEventListener('click', () => this.selectIndex(index));
      card.addEventListener('dblclick', () => {
        this.selectIndex(index);
        this.handleConfirm();
      });

      this.gridEl.appendChild(card);
    });
  }

  private selectIndex(index: number): void {
    this.selectedIndex = index;
    this.confirmBtnEl.disabled = false;

    const cards = this.gridEl.querySelectorAll('.purge-card');
    cards.forEach((el, idx) => {
      el.classList.toggle('is-selected', idx === index);
    });

    this.renderPreview();
  }

  private renderPreview(): void {
    if (!this.payload || this.selectedIndex === null) {
      this.previewEl.innerHTML =
        '<span class="purge-preview-hint">Pilih salah satu kartu di atas untuk melihat perubahan Power Score & Sinergi.</span>';
      return;
    }

    const oldAnimal = this.payload.activeDNA[this.selectedIndex];
    const preview = this.payload.previewReplace(this.selectedIndex);
    const deltaSign = preview.powerDelta >= 0 ? '+' : '';
    const deltaClass = preview.powerDelta > 0 ? 'is-pos' : preview.powerDelta < 0 ? 'is-neg' : 'is-flat';
    const synHtml =
      preview.synergies.length > 0
        ? preview.synergies
            .map(
              (s: SynergyDef) =>
                `<span class="purge-syn-pill" style="border-color:${s.accentColor};color:${s.accentColor}">${s.name}</span>`,
            )
            .join('')
        : '<span class="purge-preview-hint">Tidak ada sinergi aktif</span>';

    this.previewEl.innerHTML = `
      <div class="purge-preview-row">
        <span>Hapus <strong>${oldAnimal.name}</strong> → Pasang <strong>${this.payload.incoming.name}</strong></span>
        <span class="purge-preview-pwr">
          PWR ${this.payload.currentPowerScore} → <strong>${preview.newPowerScore}</strong>
          <em class="purge-delta ${deltaClass}">(${deltaSign}${preview.powerDelta})</em>
        </span>
      </div>
      <div class="purge-preview-syns">${synHtml}</div>
    `;
  }

  private handleConfirm(): void {
    if (this.selectedIndex === null || !this.payload) return;
    this.callbacks.onConfirm(this.selectedIndex);
  }

  private handleCancel(): void {
    if (!this.payload) return;
    this.callbacks.onCancel();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.payload) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      this.handleCancel();
    }
  }
}
