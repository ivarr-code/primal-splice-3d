import type { EventBus } from '../core/EventBus';

export const TUTORIAL_DONE_STORAGE_KEY = 'primal_splice_tutorial_done_v1';
export const FULL_SLOT_TIP_STORAGE_KEY = 'primal_splice_full_slot_tip_v1';

const STEP_1_MOVE_THRESHOLD = 5.0;
const STEP_1_CAMERA_THRESHOLD = 0.22;
const STEP_4_AUTO_COMPLETE_SEC = 12.0;
const FULL_SLOT_TIP_DURATION_SEC = 4.2;

interface TutorialStepCopy {
  readonly title: string;
  readonly desktop: string;
  readonly mobile: string;
}

const STEPS: readonly TutorialStepCopy[] = [
  {
    title: 'Gerak & Kamera',
    desktop: 'Gunakan WASD untuk bergerak dan klik layar lalu geser mouse untuk memutar kamera.',
    mobile: 'Geser joystick kiri untuk berjalan dan geser area kanan untuk memutar kamera.',
  },
  {
    title: 'Berburu & Menghindar',
    desktop: 'Kombo 3-Hit dengan Klik Kiri / Spasi, tahan/E untuk Heavy, dan tekan Shift / Klik Kanan untuk Dodge!',
    mobile: 'Tap Serang untuk Kombo 3-Hit, tahan untuk Heavy, dan tap tombol DODGE untuk menghindar!',
  },
  {
    title: 'Serap DNA & Mutasi',
    desktop: 'Dekati DNA Orb berkilau lalu tekan F untuk bermutasi.',
    mobile: 'Dekati DNA Orb berkilau lalu tap Serap untuk bermutasi.',
  },
  {
    title: 'Skill Aktif',
    desktop: 'Coba tekan tombol 1 / Q untuk memicu kemampuan mutasimu.',
    mobile: 'Tap ikon Skill di kanan bawah untuk memicu kemampuan mutasimu.',
  },
];

function isTouchPrimary(): boolean {
  return window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
}

/**
 * Non-blocking 30-second contextual onboarding tutorial pill at top-center:
 * - Never blocks gameplay or overlaps top-left HP/Zone, top-right Mini-Map, or bottom Boss HP bar
 * - Adapts control instructions automatically for Desktop vs Mobile touch devices
 * - Automatically marks itself complete for existing veteran players (replayable anytime in Settings)
 * - Displays a one-time contextual 5/5 full-slot Purge & Splice tip when players first hit 5 DNA
 */
export class TutorialOverlay {
  private readonly rootEl: HTMLElement;
  private readonly stepBadgeEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly progressFillEl: HTMLElement;
  private readonly skipBtnEl: HTMLButtonElement;

  private readonly tipBannerEl: HTMLElement;
  private readonly tipTextEl: HTMLElement;

  private active = false;
  private visibleInGameplay = false;
  private stepIndex = 0;
  private movedDistance = 0;
  private rotatedCamera = 0;
  private step4Elapsed = 0;
  private lastX: number | null = null;
  private lastZ: number | null = null;
  private fullSlotTipTimer = 0;
  private unsubscribers: Array<() => void> = [];

  constructor(
    parent: HTMLElement,
    private readonly events: EventBus,
  ) {
    // 1. Main 4-step Micro-Tutorial Pill (top-center, non-blocking)
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'tutorial-pill-wrap';
    this.rootEl.hidden = true;

    const card = document.createElement('div');
    card.className = 'hud-panel tutorial-pill';

    const topRow = document.createElement('div');
    topRow.className = 'tutorial-pill-top';

    const metaLeft = document.createElement('div');
    metaLeft.className = 'tutorial-meta-left';

    this.stepBadgeEl = document.createElement('span');
    this.stepBadgeEl.className = 'tutorial-step-badge';

    this.titleEl = document.createElement('strong');
    this.titleEl.className = 'tutorial-title';

    metaLeft.append(this.stepBadgeEl, this.titleEl);

    this.skipBtnEl = document.createElement('button');
    this.skipBtnEl.type = 'button';
    this.skipBtnEl.className = 'tutorial-skip-btn';
    this.skipBtnEl.textContent = 'Lewati';
    this.skipBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.skipTutorial();
    });

    topRow.append(metaLeft, this.skipBtnEl);

    this.textEl = document.createElement('div');
    this.textEl.className = 'tutorial-text';

    const progressTrack = document.createElement('div');
    progressTrack.className = 'tutorial-progress-track';
    this.progressFillEl = document.createElement('div');
    this.progressFillEl.className = 'tutorial-progress-fill';
    progressTrack.appendChild(this.progressFillEl);

    card.append(topRow, this.textEl, progressTrack);
    this.rootEl.appendChild(card);

    // 2. One-time 5/5 Full Slot Contextual Tip Pill
    this.tipBannerEl = document.createElement('div');
    this.tipBannerEl.className = 'tutorial-tip-wrap';
    this.tipBannerEl.hidden = true;

    const tipCard = document.createElement('div');
    tipCard.className = 'hud-panel tutorial-tip-pill';
    this.tipTextEl = document.createElement('span');
    this.tipTextEl.textContent =
      'Slot DNA penuh (5/5)! Buru hewan lebih kuat lalu serap untuk melakukan Purge & Splice.';
    tipCard.appendChild(this.tipTextEl);
    this.tipBannerEl.appendChild(tipCard);

    parent.append(this.rootEl, this.tipBannerEl);

    // Wire game events to advance steps automatically
    this.unsubscribers.push(
      this.events.on('combat:animalDefeated', () => {
        if (this.active && this.stepIndex === 1) {
          this.advanceStep();
        }
      }),
      this.events.on('mutation:spliced', () => {
        if (this.active && this.stepIndex <= 2) {
          this.stepIndex = 2;
          this.advanceStep();
        }
      }),
      this.events.on('skill:used', () => {
        if (this.active && this.stepIndex === 3) {
          this.completeTutorial(true);
        }
      }),
      this.events.on('mutation:changed', ({ activeDNA }) => {
        if (activeDNA.length >= 5 && !this.isFullSlotTipSeen()) {
          this.markFullSlotTipSeen();
          this.showFullSlotTip();
        }
      }),
    );
  }

  /** Automatically marks tutorial complete for returning veteran players so they aren't interrupted. */
  autoCompleteForVeteranIfNeeded(hasExistingProgress: boolean): void {
    if (hasExistingProgress && !this.isCompleted()) {
      this.markCompleted();
    }
  }

  isCompleted(): boolean {
    try {
      return window.localStorage.getItem(TUTORIAL_DONE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  /** Starts the 4-step onboarding tutorial if not already completed. */
  startIfNeeded(startX: number, startZ: number): void {
    if (this.isCompleted()) {
      this.active = false;
      this.syncVisibility();
      return;
    }
    this.beginTutorial(startX, startZ);
  }

  /** Explicitly resets and replays the 4-step guide (triggered from Settings "Ulangi Panduan"). */
  replayFromSettings(startX: number, startZ: number): void {
    try {
      window.localStorage.removeItem(TUTORIAL_DONE_STORAGE_KEY);
    } catch {
      // Ignore storage restrictions
    }
    this.beginTutorial(startX, startZ);
  }

  setGameplayVisible(visible: boolean): void {
    this.visibleInGameplay = visible;
    this.syncVisibility();
  }

  /** Called every active gameplay tick with player position & camera look delta. */
  update(dt: number, playerX: number, playerZ: number, lookYawDelta: number, lookPitchDelta: number): void {
    if (this.fullSlotTipTimer > 0) {
      this.fullSlotTipTimer = Math.max(0, this.fullSlotTipTimer - dt);
      if (this.fullSlotTipTimer <= 0) {
        this.tipBannerEl.hidden = true;
      }
    }

    if (!this.active || !this.visibleInGameplay) return;

    if (this.stepIndex === 0) {
      if (this.lastX !== null && this.lastZ !== null) {
        const dist = Math.hypot(playerX - this.lastX, playerZ - this.lastZ);
        if (dist < 10) {
          this.movedDistance += dist;
        }
      }
      this.lastX = playerX;
      this.lastZ = playerZ;
      this.rotatedCamera += Math.abs(lookYawDelta) + Math.abs(lookPitchDelta);

      if (
        this.movedDistance >= STEP_1_MOVE_THRESHOLD &&
        this.rotatedCamera >= STEP_1_CAMERA_THRESHOLD
      ) {
        this.advanceStep();
      }
    } else if (this.stepIndex === 3) {
      this.step4Elapsed += dt;
      if (this.step4Elapsed >= STEP_4_AUTO_COMPLETE_SEC) {
        this.completeTutorial(true);
      }
    }
  }

  dispose(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.rootEl.remove();
    this.tipBannerEl.remove();
  }

  private beginTutorial(startX: number, startZ: number): void {
    this.active = true;
    this.stepIndex = 0;
    this.movedDistance = 0;
    this.rotatedCamera = 0;
    this.step4Elapsed = 0;
    this.lastX = startX;
    this.lastZ = startZ;
    this.renderCurrentStep();
    this.syncVisibility();
  }

  private advanceStep(): void {
    this.stepIndex += 1;
    if (this.stepIndex >= STEPS.length) {
      this.completeTutorial(true);
      return;
    }
    this.step4Elapsed = 0;
    this.renderCurrentStep();
    this.rootEl.classList.remove('is-step-flash');
    void this.rootEl.offsetWidth;
    this.rootEl.classList.add('is-step-flash');
  }

  private skipTutorial(): void {
    this.completeTutorial(false);
  }

  private completeTutorial(showToast: boolean): void {
    this.active = false;
    this.markCompleted();
    this.syncVisibility();
    if (showToast) {
      this.events.emit('hud:toast', {
        message: '✓ Panduan selesai! Jelajahi 4 bioma & racik Chimera terkuatmu.',
        accentColor: '#5eead4',
      });
    }
  }

  private renderCurrentStep(): void {
    const step = STEPS[this.stepIndex];
    if (!step) return;
    const mobile = isTouchPrimary();
    this.stepBadgeEl.textContent = `PANDUAN ${this.stepIndex + 1}/${STEPS.length}`;
    this.titleEl.textContent = step.title;
    this.textEl.textContent = mobile ? step.mobile : step.desktop;
    this.progressFillEl.style.width = `${((this.stepIndex + 1) / STEPS.length) * 100}%`;
  }

  private showFullSlotTip(): void {
    this.fullSlotTipTimer = FULL_SLOT_TIP_DURATION_SEC;
    this.tipBannerEl.hidden = !this.visibleInGameplay;
  }

  private syncVisibility(): void {
    this.rootEl.hidden = !(this.active && this.visibleInGameplay);
    if (this.fullSlotTipTimer > 0) {
      this.tipBannerEl.hidden = !this.visibleInGameplay;
    } else {
      this.tipBannerEl.hidden = true;
    }
  }

  private markCompleted(): void {
    try {
      window.localStorage.setItem(TUTORIAL_DONE_STORAGE_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  }

  private isFullSlotTipSeen(): boolean {
    try {
      return window.localStorage.getItem(FULL_SLOT_TIP_STORAGE_KEY) === '1';
    } catch {
      return true;
    }
  }

  private markFullSlotTipSeen(): void {
    try {
      window.localStorage.setItem(FULL_SLOT_TIP_STORAGE_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  }
}
