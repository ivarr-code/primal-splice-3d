import * as THREE from 'three';
import {
  BODY_ZONE_FOCUS,
  BODY_ZONE_LABELS,
  BODY_ZONE_SHORT,
  BODY_ZONES,
  getSpeciesOptimalZones,
  hexToCss,
  isOptimalZoneForSpecies,
  POSTURE_LABELS,
  TIER_COLORS,
  type BodyZone,
  type SynergyDef,
} from '../data/animals';
import type { EventBus, GameEventMap, ZoneMutationPreview } from '../core/EventBus';

export interface MutationModalCallbacks {
  onConfirmZone: (zone: BodyZone) => void;
  onCancel: () => void;
  onHighlightZone: (zone: BodyZone | null, accentHex: number) => void;
}

type SelectZonePayload = GameEventMap['mutation:selectZoneRequired'];

const LEFT_ZONES: readonly BodyZone[] = ['head', 'arms', 'back_tail'];
const RIGHT_ZONES: readonly BodyZone[] = ['torso', 'legs'];

/**
 * Full-Body 3D Inspection & 5-Body-Zone Interactive Mutation Selector:
 * - Unobstructed central viewport shows the player's full 3D body facing the screen
 * - 5 anatomical cards arranged cleanly on Left (Kepala, Tangan, Punggung/Ekor) & Right (Badan, Kaki)
 * - Dynamic SVG connector lines point from each card to the live 3D-projected body part
 * - Hover / Tap highlights the 3D body zone with pulsing glow and shows Old vs New stat comparison
 */
export class MutationModal {
  private readonly overlayEl: HTMLElement;
  private readonly svgEl: SVGSVGElement;
  private readonly headerEl: HTMLElement;
  private readonly leftColEl: HTMLElement;
  private readonly rightColEl: HTMLElement;
  private readonly previewEl: HTMLElement;
  private readonly confirmBtnEl: HTMLButtonElement;
  private readonly cancelBtnEl: HTMLButtonElement;

  private readonly cardEls = new Map<BodyZone, HTMLButtonElement>();
  private readonly lineEls = new Map<BodyZone, { line: SVGLineElement; dot: SVGCircleElement }>();
  private readonly projVec = new THREE.Vector3();

  private readonly unsubscribers: Array<() => void> = [];
  private payload: SelectZonePayload | null = null;
  private selectedZone: BodyZone = 'arms';
  private hoveredZone: BodyZone | null = null;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onConfirmClickBound: () => void;
  private readonly onCancelClickBound: () => void;

  constructor(
    container: HTMLElement,
    events: EventBus,
    private readonly callbacks: MutationModalCallbacks,
  ) {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'zone-selector-overlay';

    // Crisp non-blocking SVG leader-line overlay pointing cards -> 3D body parts
    this.svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svgEl.setAttribute('class', 'zone-connector-svg');
    for (const zone of BODY_ZONES) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('class', 'zone-connector-line');
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('class', 'zone-connector-dot');
      dot.setAttribute('r', '4');
      this.svgEl.append(line, dot);
      this.lineEls.set(zone, { line, dot });
    }

    // Top compact incoming DNA header
    const topBar = document.createElement('div');
    topBar.className = 'zone-selector-topbar';

    this.headerEl = document.createElement('div');
    this.headerEl.className = 'hud-panel zone-incoming-bar';

    this.cancelBtnEl = document.createElement('button');
    this.cancelBtnEl.type = 'button';
    this.cancelBtnEl.className = 'hud-panel zone-cancel-btn';
    this.cancelBtnEl.textContent = 'Batal (Urai +XP)';

    topBar.append(this.headerEl, this.cancelBtnEl);

    // Left & Right columns flanking the unobstructed 3D character center
    const bodyRow = document.createElement('div');
    bodyRow.className = 'zone-selector-columns';

    this.leftColEl = document.createElement('div');
    this.leftColEl.className = 'zone-col zone-col--left';

    const centerSpacer = document.createElement('div');
    centerSpacer.className = 'zone-center-spacer';

    const rightStack = document.createElement('div');
    rightStack.className = 'zone-col zone-col--right';

    this.rightColEl = document.createElement('div');
    this.rightColEl.className = 'zone-right-cards';

    // Detailed preview comparison & confirm action card
    const previewCard = document.createElement('div');
    previewCard.className = 'hud-panel zone-preview-card';

    this.previewEl = document.createElement('div');
    this.previewEl.className = 'zone-preview-body';

    this.confirmBtnEl = document.createElement('button');
    this.confirmBtnEl.type = 'button';
    this.confirmBtnEl.className = 'zone-confirm-btn';
    this.confirmBtnEl.textContent = 'MUTASIKAN';

    previewCard.append(this.previewEl, this.confirmBtnEl);
    rightStack.append(this.rightColEl, previewCard);

    bodyRow.append(this.leftColEl, centerSpacer, rightStack);
    this.overlayEl.append(this.svgEl, topBar, bodyRow);
    container.appendChild(this.overlayEl);

    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onConfirmClickBound = this.handleConfirm.bind(this);
    this.onCancelClickBound = this.handleCancel.bind(this);

    window.addEventListener('keydown', this.onKeyDownBound);
    this.confirmBtnEl.addEventListener('click', this.onConfirmClickBound);
    this.cancelBtnEl.addEventListener('click', this.onCancelClickBound);

    this.unsubscribers.push(
      events.on('mutation:selectZoneRequired', (p) => this.open(p)),
      events.on('mutation:modalClosed', () => this.close()),
    );
  }

  isOpen(): boolean {
    return this.payload !== null;
  }

  getHighlightedZone(): BodyZone | null {
    if (!this.payload) return null;
    return this.hoveredZone ?? this.selectedZone;
  }

  open(payload: SelectZonePayload): void {
    this.payload = payload;
    this.hoveredZone = null;

    // Default-select the incoming species' primary optimal zone
    const optimal = getSpeciesOptimalZones(payload.incoming.id);
    this.selectedZone = optimal[0] ?? 'arms';

    this.renderHeader(payload);
    this.renderZoneCards(payload);
    this.selectZone(this.selectedZone);

    this.overlayEl.classList.add('is-visible');
  }

  close(): void {
    this.payload = null;
    this.hoveredZone = null;
    this.callbacks.onHighlightZone(null, 0x5eead4);
    this.overlayEl.classList.remove('is-visible');
  }

  /**
   * Projects the 5 body-zone 3D world anchors to screen coordinates each frame and updates
   * the thin glowing SVG leader lines connecting each card to the 3D character!
   */
  updateConnectorLines(
    camera: THREE.Camera,
    getAnchor: (zone: BodyZone, out: THREE.Vector3) => THREE.Vector3,
    viewportW: number,
    viewportH: number,
  ): void {
    if (!this.payload || viewportW <= 0 || viewportH <= 0) return;

    this.svgEl.setAttribute('viewBox', `0 0 ${viewportW} ${viewportH}`);
    const activeZone = this.hoveredZone ?? this.selectedZone;
    const isOptimalActive = isOptimalZoneForSpecies(this.payload.incoming.id, activeZone);

    for (const zone of BODY_ZONES) {
      const card = this.cardEls.get(zone);
      const refs = this.lineEls.get(zone);
      if (!card || !refs) continue;

      getAnchor(zone, this.projVec);
      this.projVec.project(camera);

      if (this.projVec.z > 1) {
        refs.line.style.opacity = '0';
        refs.dot.style.opacity = '0';
        continue;
      }

      const targetX = (this.projVec.x * 0.5 + 0.5) * viewportW;
      const targetY = (-this.projVec.y * 0.5 + 0.5) * viewportH;

      const rect = card.getBoundingClientRect();
      const isLeft = LEFT_ZONES.includes(zone);
      const startX = isLeft ? rect.right : rect.left;
      const startY = rect.top + rect.height * 0.5;

      const isFocus = zone === activeZone;
      const stroke = isFocus
        ? isOptimalActive
          ? '#ffc43d'
          : '#38e8ff'
        : 'rgba(148, 163, 184, 0.35)';

      refs.line.setAttribute('x1', startX.toFixed(1));
      refs.line.setAttribute('y1', startY.toFixed(1));
      refs.line.setAttribute('x2', targetX.toFixed(1));
      refs.line.setAttribute('y2', targetY.toFixed(1));
      refs.line.setAttribute('stroke', stroke);
      refs.line.setAttribute('stroke-width', isFocus ? '2' : '1');
      refs.line.style.opacity = isFocus ? '0.95' : '0.45';

      refs.dot.setAttribute('cx', targetX.toFixed(1));
      refs.dot.setAttribute('cy', targetY.toFixed(1));
      refs.dot.setAttribute('fill', stroke);
      refs.dot.setAttribute('r', isFocus ? '5' : '3');
      refs.dot.style.opacity = isFocus ? '1' : '0.5';
    }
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

  private renderHeader(payload: SelectZonePayload): void {
    const { incoming, incomingIsApex } = payload;
    const tierHex = incomingIsApex ? '#fbbf24' : hexToCss(TIER_COLORS[incoming.tier]);
    const colorHex = hexToCss(incoming.color);
    const optLabels = getSpeciesOptimalZones(incoming.id)
      .map((z) => BODY_ZONE_LABELS[z])
      .join(' / ');
    const pill = incomingIsApex ? '⚡ APEX DNA' : `TIER ${incoming.tier} DNA`;

    this.headerEl.style.borderColor = tierHex;
    this.headerEl.innerHTML = `
      <div class="zone-dna-badge" style="background:${colorHex};border-color:${tierHex}">
        <span>${incoming.iconCode}</span>
      </div>
      <div class="zone-dna-meta">
        <div class="zone-dna-title-row">
          <span class="zone-tier-chip" style="background:${tierHex}">${pill}</span>
          <strong class="zone-dna-name">${incoming.name}</strong>
          <span class="zone-opt-hint">★ Optimal: <strong>${optLabels}</strong></span>
        </div>
        <div class="zone-dna-sub">Pilih 1 dari 5 bagian tubuh untuk dimutasikan • Skill: <strong>${incoming.skill.name}</strong></div>
      </div>
    `;
  }

  private renderZoneCards(payload: SelectZonePayload): void {
    this.leftColEl.innerHTML = '';
    this.rightColEl.innerHTML = '';
    this.cardEls.clear();

    const makeCard = (zone: BodyZone): HTMLButtonElement => {
      const preview = payload.previewZone(zone);
      const current = payload.zoneMap[zone];
      const delta = preview.powerDelta;
      const deltaClass = delta > 0 ? 'is-pos' : delta < 0 ? 'is-neg' : 'is-flat';
      const deltaText = delta >= 0 ? `+${delta} PWR` : `${delta} PWR`;

      const statusHtml = current
        ? `<span class="zone-cur-species" style="color:${hexToCss(TIER_COLORS[current.animal.tier])}">${current.isApex ? '⚡' : ''}${current.animal.name} <em>Lv.${current.level}</em></span>`
        : '<span class="zone-cur-human">Manusia (Kosong)</span>';

      const badgeHtml =
        preview.mode === 'upgrade'
          ? `<span class="zone-badge zone-badge--upgrade">▲ LV.${preview.nextLevel}</span>`
          : preview.mode === 'max_level'
            ? '<span class="zone-badge zone-badge--max">MAX +XP</span>'
            : preview.isOptimal
              ? '<span class="zone-badge zone-badge--opt">★ OPTIMAL</span>'
              : '<span class="zone-badge zone-badge--adapt">ADAPTIF</span>';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `hud-panel zone-card${preview.isOptimal ? ' is-optimal' : ''}`;
      card.dataset.zone = zone;
      card.innerHTML = `
        <div class="zone-card-top">
          <span class="zone-code-tag">${BODY_ZONE_SHORT[zone]}</span>
          <strong class="zone-card-title">${BODY_ZONE_LABELS[zone]}</strong>
          ${badgeHtml}
        </div>
        <div class="zone-card-mid">
          ${statusHtml}
          <span class="zone-delta ${deltaClass}">${deltaText}</span>
        </div>
        <div class="zone-card-stat">${preview.zoneSummary}</div>
      `;

      card.addEventListener('mouseenter', () => {
        if (!this.payload) return;
        this.hoveredZone = zone;
        this.syncHighlight();
        this.renderPreview(zone);
      });
      card.addEventListener('mouseleave', () => {
        if (!this.payload) return;
        this.hoveredZone = null;
        this.syncHighlight();
        this.renderPreview(this.selectedZone);
      });
      card.addEventListener('click', () => {
        this.selectZone(zone);
      });
      card.addEventListener('dblclick', () => {
        this.selectZone(zone);
        this.handleConfirm();
      });

      this.cardEls.set(zone, card);
      return card;
    };

    for (const z of LEFT_ZONES) {
      this.leftColEl.appendChild(makeCard(z));
    }
    for (const z of RIGHT_ZONES) {
      this.rightColEl.appendChild(makeCard(z));
    }
  }

  private selectZone(zone: BodyZone): void {
    this.selectedZone = zone;
    for (const [z, el] of this.cardEls) {
      el.classList.toggle('is-selected', z === zone);
    }
    this.syncHighlight();
    this.renderPreview(zone);
  }

  private syncHighlight(): void {
    if (!this.payload) return;
    const z = this.hoveredZone ?? this.selectedZone;
    const opt = isOptimalZoneForSpecies(this.payload.incoming.id, z);
    // Vibrant glowing Gold (#ffc43d) for Optimal zones vs Electric Cyan (#38e8ff) for Adaptive zones!
    const accent = opt ? 0xffc43d : 0x38e8ff;
    this.callbacks.onHighlightZone(z, accent);
  }

  private renderPreview(zone: BodyZone): void {
    if (!this.payload) return;
    const p: ZoneMutationPreview = this.payload.previewZone(zone);
    const cur = this.payload.currentStats;
    const nxt = p.newStats;

    const fmtDiff = (label: string, oldV: number, newV: number, suffix = ''): string => {
      const d = Math.round(newV - oldV);
      if (d === 0) return '';
      const cls = d > 0 ? 'is-pos' : 'is-neg';
      const sign = d > 0 ? '+' : '';
      return `<span class="zone-stat-chip ${cls}">${label} ${sign}${d}${suffix}</span>`;
    };

    const diffs = [
      fmtDiff('HP', cur.maxHp, nxt.maxHp),
      fmtDiff('ATK', cur.attack, nxt.attack),
      fmtDiff('SPD', cur.speed * 10, nxt.speed * 10),
      fmtDiff('ARM', cur.armor * 100, nxt.armor * 100, '%'),
      fmtDiff('CRIT', cur.critChance * 100, nxt.critChance * 100, '%'),
    ]
      .filter(Boolean)
      .join('');

    const oldLabel = p.currentSlot
      ? `${p.currentSlot.animal.name} Lv.${p.currentSlot.level}`
      : 'Manusia';
    const newLabel =
      p.mode === 'max_level'
        ? `Urai +${p.xpCompensation} XP & Pulih 25% HP`
        : `${this.payload.incoming.name} Lv.${p.nextLevel}${p.nextIsApex ? ' ⚡' : ''}`;

    const synHtml =
      p.synergies.length > 0
        ? p.synergies
            .map(
              (s: SynergyDef) =>
                `<span class="zone-syn-pill" style="border-color:${s.accentColor};color:${s.accentColor}">★ ${s.name}</span>`,
            )
            .join('')
        : '';

    const skillNote = p.grantsPrimarySkill
      ? `Skill Utama: <strong>${this.payload.incoming.skill.name}</strong>`
      : `Skill Adaptif: ${this.payload.incoming.skill.name} (${BODY_ZONE_FOCUS[zone]})`;

    const purgeLine =
      p.mode === 'replace'
        ? `<div class="zone-purge-note">⚠ Mengganti <strong>${oldLabel}</strong> (+${p.xpCompensation} XP kompensasi)</div>`
        : '';

    this.previewEl.innerHTML = `
      <div class="zone-prev-head">
        <strong>${BODY_ZONE_LABELS[zone].toUpperCase()}</strong>
        <span class="zone-prev-pwr">PWR ${this.payload.currentPowerScore} → <strong>${p.newPowerScore}</strong></span>
      </div>
      <div class="zone-prev-compare">${oldLabel} → <strong>${newLabel}</strong></div>
      <div class="zone-prev-affinity ${p.isOptimal ? 'is-opt' : ''}">${p.adaptiveNote}</div>
      ${purgeLine}
      <div class="zone-prev-diffs">${diffs || '<span class="zone-stat-chip">Stat Seimbang</span>'}</div>
      <div class="zone-prev-skill">${skillNote} • Postur: ${POSTURE_LABELS[p.newPosture]}</div>
      ${synHtml ? `<div class="zone-prev-syns">${synHtml}</div>` : ''}
    `;

    const zoneUpper = BODY_ZONE_LABELS[zone].toUpperCase();
    this.confirmBtnEl.classList.toggle('is-optimal', p.isOptimal);
    this.confirmBtnEl.classList.toggle('is-replace', p.mode === 'replace');
    if (p.mode === 'upgrade') {
      this.confirmBtnEl.textContent = `UPGRADE ${zoneUpper} → LV.${p.nextLevel}`;
    } else if (p.mode === 'replace') {
      this.confirmBtnEl.textContent = `GANTI & MUTASIKAN ${zoneUpper}`;
    } else if (p.mode === 'max_level') {
      this.confirmBtnEl.textContent = `URAI BIO-MASS (+${p.xpCompensation} XP)`;
    } else {
      this.confirmBtnEl.textContent = `MUTASIKAN ${zoneUpper}`;
    }
  }

  private handleConfirm(): void {
    if (!this.payload) return;
    this.callbacks.onConfirmZone(this.selectedZone);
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
    } else if (e.code === 'Enter') {
      e.preventDefault();
      this.handleConfirm();
    }
  }
}
