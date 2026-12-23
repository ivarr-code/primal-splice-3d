import {
  ANIMALS,
  BOSS_ANIMALS,
  hexToCss,
  POSTURE_LABELS,
  SOCKET_LABELS,
  SYNERGIES,
  TIER_COLORS,
  type AnimalData,
  type AnimalId,
  type BossId,
  type SpeciesId,
  type SynergyId,
} from '../data/animals';
import { BIOMES } from '../data/biomes';
import {
  ACHIEVEMENTS,
  type CodexManager,
} from '../systems/CodexManager';
import { formatRomanWorldTier } from '../systems/InfamySystem';

type CodexTab = 'species' | 'synergies' | 'achievements';
type CodexSelectionId = AnimalId | 'endgame_rival' | 'endgame_prime';

const SYNERGY_HINTS: Readonly<Record<SynergyId, { hint: string; pair: string }>> = {
  sky_hunter: {
    hint: 'Gabungkan pemburu udara Zona 2–3 dengan predator darat Zona 2.',
    pair: 'Elang + (Serigala atau Beruang Grizzly)',
  },
  armored_juggernaut: {
    hint: 'Gabungkan perisai keras Zona 2 dengan kekuatan cakar hutan dalam.',
    pair: 'Kura-Kura Batu + Beruang Grizzly',
  },
  venom_stalker: {
    hint: 'Gabungkan racun mematikan Zona 3 dengan pemburu cepat Zona 1–2.',
    pair: 'Kalajengking Apex + (Serigala atau Kelinci)',
  },
  colossus_hide: {
    hint: 'Gabungkan dua raksasa berlapis batu dari Zona 2 dan Zona 3.',
    pair: 'Badak Batu + Kura-Kura Batu',
  },
  toxic_fang: {
    hint: 'Gabungkan dua spesies berbisa Tier 2 & Tier 3.',
    pair: 'Ular Kobra + Kalajengking Apex',
  },
  river_sovereign: {
    hint: 'Gabungkan penguasa sungai & danau berdarah amfibi.',
    pair: 'Buaya Sungai + (Kuda Nil atau Katak Rawa)',
  },
  apex_feline: {
    hint: 'Gabungkan dua kucing besar buas dari hutan & kawah.',
    pair: 'Harimau Rimba + (Singa Raja atau Macan Kumbang)',
  },
  primal_titan: {
    hint: 'Gabungkan raksasa bertenaga masif dari hutan, reruntuhan & kawah.',
    pair: 'Gorila Punggung Perak + (Beruang Grizzly atau Badak Batu)',
  },
  nightmare_hunter: {
    hint: 'Gabungkan pemburu malam reruntuhan dengan predator bayangan/kawah.',
    pair: 'Burung Hantu + (Macan Kumbang atau Komodo Kawah)',
  },
  winter_monarch: {
    hint: 'Gabungkan penguasa Puncak Salju Tier 3 dengan predator kutub Tier 2.',
    pair: 'Beruang Kutub + (Serigala Salju atau Elang Es)',
  },
  frostbite_stalker: {
    hint: 'Gabungkan pelari cepat sektor salju dengan pemburu lincah bayangan/udara.',
    pair: 'Rubah Arktik + (Macan Kumbang atau Elang Es)',
  },
  apex_chimera: {
    hint: 'Kuasai puncak rantai makanan Zona 3 dengan 5 slot mutasi penuh.',
    pair: 'Kalajengking Apex + 5/5 Slot DNA Penuh',
  },
};

function getBiomeLabel(zone: 1 | 2 | 3 | 4): string {
  const b = BIOMES[zone - 1];
  return b ? `Zona ${b.zoneIndex}: ${b.name}` : `Zona ${zone}`;
}

function formatUnlockDate(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

/**
 * Responsive 3-tab DNA Codex & Achievements encyclopedia modal:
 * - Overall collection progress bar (%)
 * - Tab 1: 10 playable species + 2 Biome Bosses with clickable Detail Panel
 * - Tab 2: 6 Mutation Synergies (mysterious hints while locked, full pairs & effects when unlocked)
 * - Tab 3: 8 Lightweight Achievements with unlock timestamps
 */
export class CodexModal {
  private readonly overlayEl: HTMLElement;
  private readonly percentTextEl: HTMLElement;
  private readonly progressFillEl: HTMLElement;
  private readonly closeBtnEl: HTMLButtonElement;
  private readonly tabBtns: Record<CodexTab, HTMLButtonElement>;
  private readonly bodyEl: HTMLElement;
  private readonly detailEl: HTMLElement;

  private activeTab: CodexTab = 'species';
  private selectedEntityId: CodexSelectionId | null = null;
  private isOpen = false;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    private readonly codex: CodexManager,
    private readonly onClose: () => void,
  ) {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'codex-modal-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'hud-panel codex-modal';

    // Header
    const header = document.createElement('div');
    header.className = 'codex-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'codex-title-wrap';
    const title = document.createElement('h2');
    title.className = 'rank-title';
    title.textContent = '📖 DNA Codex';

    this.percentTextEl = document.createElement('span');
    this.percentTextEl.className = 'codex-pct-badge';
    this.percentTextEl.textContent = '0%';
    titleWrap.append(title, this.percentTextEl);

    this.closeBtnEl = document.createElement('button');
    this.closeBtnEl.type = 'button';
    this.closeBtnEl.className = 'rank-close-btn';
    this.closeBtnEl.textContent = 'Tutup';
    this.closeBtnEl.addEventListener('click', () => this.onClose());
    header.append(titleWrap, this.closeBtnEl);

    // Overall progress bar
    const progressTrack = document.createElement('div');
    progressTrack.className = 'codex-progress-track';
    this.progressFillEl = document.createElement('div');
    this.progressFillEl.className = 'codex-progress-fill';
    progressTrack.appendChild(this.progressFillEl);

    // 3 Tabs bar
    const tabsBar = document.createElement('div');
    tabsBar.className = 'codex-tabs';

    const makeTab = (tab: CodexTab, label: string): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'codex-tab-btn';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        this.activeTab = tab;
        this.selectedEntityId = null;
        this.render();
      });
      return btn;
    };

    this.tabBtns = {
      species: makeTab('species', 'Spesies & Boss'),
      synergies: makeTab('synergies', 'Sinergi'),
      achievements: makeTab('achievements', 'Pencapaian'),
    };
    tabsBar.append(this.tabBtns.species, this.tabBtns.synergies, this.tabBtns.achievements);

    // Detail panel (shown when an unlocked species/boss card is tapped)
    this.detailEl = document.createElement('div');
    this.detailEl.className = 'codex-detail-panel';

    // Scrollable tab content
    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'codex-body';

    dialog.append(header, progressTrack, tabsBar, this.detailEl, this.bodyEl);
    this.overlayEl.appendChild(dialog);
    container.appendChild(this.overlayEl);

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && this.isOpen) {
        e.preventDefault();
        this.onClose();
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
  }

  open(isPausedInGame: boolean): void {
    this.isOpen = true;
    this.selectedEntityId = null;
    this.closeBtnEl.textContent = isPausedInGame ? 'Lanjutkan' : 'Tutup';
    this.render();
    this.overlayEl.classList.add('is-visible');
  }

  close(): void {
    this.isOpen = false;
    this.selectedEntityId = null;
    this.overlayEl.classList.remove('is-visible');
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.overlayEl.remove();
  }

  private render(): void {
    const stats = this.codex.getCompletionStats();
    this.percentTextEl.textContent = `${stats.percent}% (${stats.totalUnlocked}/${stats.totalPossible})`;
    this.progressFillEl.style.width = `${stats.percent}%`;

    this.tabBtns.species.textContent = `Spesies & Boss (${stats.speciesDiscovered + stats.bossesDiscovered}/${ANIMALS.length + BOSS_ANIMALS.length + 2})`;
    this.tabBtns.synergies.textContent = `Sinergi (${stats.synergiesUnlocked}/${SYNERGIES.length})`;
    this.tabBtns.achievements.textContent = `Pencapaian (${stats.achievementsUnlocked}/${ACHIEVEMENTS.length})`;

    for (const key of ['species', 'synergies', 'achievements'] as const) {
      this.tabBtns[key].classList.toggle('is-active', this.activeTab === key);
    }

    if (this.activeTab === 'species') {
      this.renderSpeciesTab();
    } else if (this.activeTab === 'synergies') {
      this.detailEl.classList.remove('is-visible');
      this.renderSynergiesTab();
    } else {
      this.detailEl.classList.remove('is-visible');
      this.renderAchievementsTab();
    }
  }

  private renderSpeciesTab(): void {
    const state = this.codex.getState();
    this.bodyEl.innerHTML = '';

    const grid = document.createElement('div');
    grid.className = 'codex-species-grid';

    const allEntries: readonly AnimalData[] = [...ANIMALS, ...BOSS_ANIMALS];
    for (const animal of allEntries) {
      const isBoss = Boolean(animal.isBoss);
      const spRec = !isBoss ? state.species[animal.id as SpeciesId] : null;
      const bossRec = isBoss ? state.bosses[animal.id as BossId] : null;
      const discovered = isBoss ? Boolean(bossRec?.discovered) : Boolean(spRec?.discovered);
      const apexUnlocked = Boolean(spRec?.apexUnlocked);

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `codex-card ${discovered ? 'is-unlocked' : 'is-locked'} ${
        this.selectedEntityId === animal.id ? 'is-selected' : ''
      }`;

      if (discovered) {
        const tierHex = isBoss
          ? animal.id === 'boss_emperor_scorpion'
            ? '#c026d3'
            : '#f97316'
          : apexUnlocked
            ? '#fbbf24'
            : hexToCss(TIER_COLORS[animal.tier]);
        const bgHex = hexToCss(animal.color);
        const badgeText = isBoss ? 'BOSS' : `T${animal.tier}`;
        const apexPill = apexUnlocked ? '<span class="codex-apex-pill">⚡APEX</span>' : '';

        card.style.borderColor = tierHex;
        card.innerHTML = `
          <div class="codex-card-top">
            <span class="codex-emblem" style="background:${bgHex};border-color:${tierHex}">${animal.iconCode}</span>
            <span class="codex-tier-badge" style="background:${tierHex}">${badgeText}</span>
            ${apexPill}
          </div>
          <div class="codex-card-name">${animal.name}</div>
          <div class="codex-card-sub">${isBoss ? `Dikalahkan: ${bossRec?.timesDefeated ?? 0}x` : animal.skill.name}</div>
        `;
        card.addEventListener('click', () => {
          this.selectedEntityId = this.selectedEntityId === animal.id ? null : animal.id;
          this.renderSpeciesTab();
        });
      } else {
        const badgeText = isBoss ? 'BOSS' : `T${animal.tier}`;
        card.innerHTML = `
          <div class="codex-card-top">
            <span class="codex-emblem codex-emblem--locked">?</span>
            <span class="codex-tier-badge codex-tier-badge--locked">${badgeText}</span>
          </div>
          <div class="codex-card-name">???</div>
          <div class="codex-card-sub">${getBiomeLabel(animal.biomeZone)}</div>
        `;
      }

      grid.appendChild(card);
    }

    // Phase 11 Endgame Boss Codex cards: Rival Chimera & Prime Sovereign
    const endgameEntries: ReadonlyArray<{
      id: 'endgame_rival' | 'endgame_prime';
      name: string;
      code: string;
      badge: string;
      accent: string;
      bg: string;
      discovered: boolean;
      defeated: number;
      lockHint: string;
    }> = [
      {
        id: 'endgame_rival',
        name: 'Rival Chimera',
        code: 'RV',
        badge: 'RIVAL',
        accent: '#ef4444',
        bg: '#4c1420',
        discovered: state.endgame.rivalDiscovered,
        defeated: state.endgame.rivalDefeated,
        lockHint: 'Infamy Lv.1–4',
      },
      {
        id: 'endgame_prime',
        name: 'Prime Sovereign',
        code: 'PS',
        badge: 'FINAL',
        accent: '#fbbf24',
        bg: '#38101c',
        discovered: state.endgame.primeDiscovered,
        defeated: state.endgame.primeDefeated,
        lockHint: 'Infamy Lv.5 (Altar Pusat)',
      },
    ];

    for (const eg of endgameEntries) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `codex-card ${eg.discovered ? 'is-unlocked' : 'is-locked'} ${
        this.selectedEntityId === eg.id ? 'is-selected' : ''
      }`;
      if (eg.discovered) {
        card.style.borderColor = eg.accent;
        card.innerHTML = `
          <div class="codex-card-top">
            <span class="codex-emblem" style="background:${eg.bg};border-color:${eg.accent}">${eg.code}</span>
            <span class="codex-tier-badge" style="background:${eg.accent}">${eg.badge}</span>
          </div>
          <div class="codex-card-name">${eg.name}</div>
          <div class="codex-card-sub">Dikalahkan: ${eg.defeated}x</div>
        `;
        card.addEventListener('click', () => {
          this.selectedEntityId = this.selectedEntityId === eg.id ? null : eg.id;
          this.renderSpeciesTab();
        });
      } else {
        card.innerHTML = `
          <div class="codex-card-top">
            <span class="codex-emblem codex-emblem--locked">?</span>
            <span class="codex-tier-badge codex-tier-badge--locked">${eg.badge}</span>
          </div>
          <div class="codex-card-name">???</div>
          <div class="codex-card-sub">${eg.lockHint}</div>
        `;
      }
      grid.appendChild(card);
    }

    this.bodyEl.appendChild(grid);
    this.renderSelectedDetail(allEntries);
  }

  private renderSelectedDetail(allEntries: readonly AnimalData[]): void {
    if (!this.selectedEntityId) {
      this.detailEl.classList.remove('is-visible');
      this.detailEl.innerHTML = '';
      return;
    }

    const state = this.codex.getState();
    if (this.selectedEntityId === 'endgame_rival' || this.selectedEntityId === 'endgame_prime') {
      const isPrime = this.selectedEntityId === 'endgame_prime';
      const accent = isPrime ? '#fbbf24' : '#ef4444';
      const wtRoman = formatRomanWorldTier(state.endgame.highestWorldTier);
      this.detailEl.style.borderColor = accent;
      this.detailEl.innerHTML = `
        <div class="codex-detail-head">
          <div>
            <strong class="codex-detail-name">${isPrime ? 'Prime Sovereign Chimera' : 'Rival Chimera (Lv.1–4)'}</strong>
            <span class="codex-detail-biome">${isPrime ? 'Final Showdown — Infamy Lv.5' : 'Pemburu Apex — Infamy Lv.1–4'}</span>
          </div>
          <span class="codex-detail-socket">WT Tertinggi: ${wtRoman}</span>
        </div>
        <div class="codex-detail-line">
          <strong>Wujud:</strong> ${
            isPrime
              ? '5 DNA Apex ikonik (Singa, Elang, Gorila, Kalajengking, Badak) dengan 2 fase pertempuran.'
              : 'Kombinasi 3–5 DNA modular acak dengan postur dinamis & skill aktif ber-telegraph.'
          }
        </div>
        <div class="codex-detail-stats">
          <span>Total Dikalahkan: <strong>${isPrime ? state.endgame.primeDefeated : state.endgame.rivalDefeated}</strong></span>
          ${!isPrime ? `<span>Ghost Rival: <strong>${state.endgame.ghostDefeated}</strong></span>` : ''}
          <span>Hadiah: <strong>${isPrime ? 'Victory & Endless Loop World Tier' : 'Mutagen Core (+25% Ghost) + Apex DNA Orb'}</strong></span>
        </div>
      `;
      this.detailEl.classList.add('is-visible');
      return;
    }

    const animal = allEntries.find((a) => a.id === this.selectedEntityId);
    if (!animal) {
      this.detailEl.classList.remove('is-visible');
      return;
    }

    const isBoss = Boolean(animal.isBoss);
    const spRec = !isBoss ? state.species[animal.id as SpeciesId] : null;
    const bossRec = isBoss ? state.bosses[animal.id as BossId] : null;
    const apexUnlocked = Boolean(spRec?.apexUnlocked);

    const accent = isBoss
      ? animal.id === 'boss_emperor_scorpion'
        ? '#c026d3'
        : '#f97316'
      : apexUnlocked
        ? '#fbbf24'
        : hexToCss(TIER_COLORS[animal.tier]);

    this.detailEl.style.borderColor = accent;
    this.detailEl.innerHTML = `
      <div class="codex-detail-head">
        <div>
          <strong class="codex-detail-name">${animal.name}</strong>
          <span class="codex-detail-biome">${getBiomeLabel(animal.biomeZone)}</span>
        </div>
        <span class="codex-detail-socket">Socket: ${SOCKET_LABELS[animal.socket]} • ${POSTURE_LABELS[animal.posture]}</span>
      </div>
      <div class="codex-detail-line">
        <strong>Stat:</strong> ${animal.statSummary}${animal.amphibious ? ' • 🌊 Amfibi' : ''}${apexUnlocked ? ' <span class="codex-apex-text">(⚡ Apex +20% & +350 PWR)</span>' : ''}
      </div>
      <div class="codex-detail-line">
        <strong>Skill Aktif (${animal.skill.name}):</strong> ${animal.skill.description}
      </div>
      <div class="codex-detail-stats">
        <span>Buruan Dikalahkan: <strong>${isBoss ? bossRec?.timesDefeated ?? 0 : spRec?.timesDefeated ?? 0}</strong></span>
        ${!isBoss ? `<span>DNA Diserap: <strong>${spRec?.timesAbsorbed ?? 0}</strong></span>` : '<span>Drop: <strong>Apex DNA Orb (+350 PWR)</strong></span>'}
      </div>
    `;
    this.detailEl.classList.add('is-visible');
  }

  private renderSynergiesTab(): void {
    const state = this.codex.getState();
    this.bodyEl.innerHTML = '';

    const list = document.createElement('div');
    list.className = 'codex-list';

    for (const syn of SYNERGIES) {
      const rec = state.synergies[syn.id];
      const unlocked = Boolean(rec?.unlocked);
      const info = SYNERGY_HINTS[syn.id];

      const item = document.createElement('div');
      item.className = `codex-list-item ${unlocked ? 'is-unlocked' : 'is-locked'}`;
      if (unlocked) {
        item.style.borderColor = syn.accentColor;
        item.innerHTML = `
          <div class="codex-list-head">
            <strong style="color:${syn.accentColor}">★ ${syn.name}</strong>
            <span class="codex-pwr-chip">+${syn.powerBonus} PWR</span>
          </div>
          <div class="codex-list-desc">${syn.description}</div>
          <div class="codex-list-meta">Kombinasi: <strong>${info.pair}</strong></div>
        `;
      } else {
        item.innerHTML = `
          <div class="codex-list-head">
            <strong>??? Sinergi Terkunci</strong>
            <span class="codex-locked-tag">Terkunci</span>
          </div>
          <div class="codex-list-desc">Petunjuk: ${info.hint}</div>
        `;
      }

      list.appendChild(item);
    }

    this.bodyEl.appendChild(list);
  }

  private renderAchievementsTab(): void {
    const state = this.codex.getState();
    this.bodyEl.innerHTML = '';

    const list = document.createElement('div');
    list.className = 'codex-list';

    for (const ach of ACHIEVEMENTS) {
      const rec = state.achievements[ach.id];
      const unlocked = Boolean(rec?.unlocked);

      const item = document.createElement('div');
      item.className = `codex-list-item codex-ach-item ${unlocked ? 'is-unlocked' : 'is-locked'}`;
      item.innerHTML = `
        <span class="codex-ach-icon">${unlocked ? ach.icon : '🔒'}</span>
        <div class="codex-ach-info">
          <div class="codex-list-head">
            <strong>${ach.title}</strong>
            ${
              unlocked
                ? `<span class="codex-date-chip">✓ ${formatUnlockDate(rec?.unlockedAt)}</span>`
                : '<span class="codex-locked-tag">Belum</span>'
            }
          </div>
          <div class="codex-list-desc">${ach.description}</div>
        </div>
      `;
      list.appendChild(item);
    }

    this.bodyEl.appendChild(list);
  }
}
