import { hexToCss, TIER_COLORS } from '../data/animals';
import type { SkillSlotHudState } from '../core/EventBus';
import type { InputManager } from '../core/InputManager';

interface TouchSkillBtnRefs {
  btn: HTMLButtonElement;
  labelEl: HTMLElement;
  cdMaskEl: HTMLElement;
  cdTextEl: HTMLElement;
  handler: (e: PointerEvent) => void;
}

/**
 * Automatic touch-screen controls:
 * - Bottom-left virtual joystick (Pointer Events with pointer capture & deadzone)
 * - Bottom-right action cluster: Serang (Attack), Serap (Absorb DNA Orb),
 *   and up to 3 circular Active Skill buttons with radial cooldown indicators.
 */
export class TouchControls {
  private readonly zoneEl: HTMLElement;
  private readonly baseEl: HTMLElement;
  private readonly knobEl: HTMLElement;
  private readonly actionsEl: HTMLElement;
  private readonly skillsWrapEl: HTMLElement;
  private readonly primaryRowEl: HTMLElement;
  private readonly attackBtnEl: HTMLButtonElement;
  private readonly absorbBtnEl: HTMLButtonElement;
  private readonly skillBtns: TouchSkillBtnRefs[] = [];

  private isTouchEnabled = false;
  private gameplayVisible = true;
  private activePointerId: number | null = null;
  private centerX = 0;
  private centerY = 0;
  private readonly maxRadius = 38;
  private readonly deadzone = 0.1;

  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onAttackDownBound: (e: PointerEvent) => void;
  private readonly onAbsorbDownBound: (e: PointerEvent) => void;
  private readonly onFirstTouchBound: () => void;

  constructor(
    private readonly container: HTMLElement,
    private readonly input: InputManager,
  ) {
    this.zoneEl = document.createElement('div');
    this.zoneEl.className = 'joystick-zone';

    this.baseEl = document.createElement('div');
    this.baseEl.className = 'joystick-base';

    this.knobEl = document.createElement('div');
    this.knobEl.className = 'joystick-knob';

    this.baseEl.appendChild(this.knobEl);
    this.zoneEl.appendChild(this.baseEl);

    // Bottom-right mobile action cluster
    this.actionsEl = document.createElement('div');
    this.actionsEl.className = 'touch-actions';

    // Compact row of up to 3 circular skill buttons above Attack/Absorb
    this.skillsWrapEl = document.createElement('div');
    this.skillsWrapEl.className = 'touch-skills-row';

    for (let i = 0; i < 3; i++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'touch-btn touch-btn--skill';

      const labelEl = document.createElement('span');
      labelEl.className = 'touch-skill-label';

      const cdMaskEl = document.createElement('span');
      cdMaskEl.className = 'touch-skill-cd-mask';

      const cdTextEl = document.createElement('span');
      cdTextEl.className = 'touch-skill-cd-text';

      btn.append(labelEl, cdMaskEl, cdTextEl);

      const handler = (e: PointerEvent): void => {
        e.preventDefault();
        e.stopPropagation();
        if (btn.disabled) return;
        this.input.triggerTouchSkill(i);
      };
      btn.addEventListener('pointerdown', handler);
      this.skillsWrapEl.appendChild(btn);
      this.skillBtns.push({ btn, labelEl, cdMaskEl, cdTextEl, handler });
    }

    this.primaryRowEl = document.createElement('div');
    this.primaryRowEl.className = 'touch-primary-row';

    this.absorbBtnEl = document.createElement('button');
    this.absorbBtnEl.type = 'button';
    this.absorbBtnEl.className = 'touch-btn touch-btn--absorb';
    this.absorbBtnEl.textContent = 'Serap';
    this.absorbBtnEl.disabled = true;

    this.attackBtnEl = document.createElement('button');
    this.attackBtnEl.type = 'button';
    this.attackBtnEl.className = 'touch-btn touch-btn--attack';
    this.attackBtnEl.textContent = 'Serang';

    this.primaryRowEl.append(this.absorbBtnEl, this.attackBtnEl);
    this.actionsEl.append(this.skillsWrapEl, this.primaryRowEl);
    this.container.append(this.zoneEl, this.actionsEl);

    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onPointerMoveBound = this.handlePointerMove.bind(this);
    this.onPointerUpBound = this.handlePointerUp.bind(this);
    this.onAttackDownBound = this.handleAttackDown.bind(this);
    this.onAbsorbDownBound = this.handleAbsorbDown.bind(this);
    this.onFirstTouchBound = this.show.bind(this);

    this.zoneEl.addEventListener('pointerdown', this.onPointerDownBound);
    this.zoneEl.addEventListener('pointermove', this.onPointerMoveBound);
    this.zoneEl.addEventListener('pointerup', this.onPointerUpBound);
    this.zoneEl.addEventListener('pointercancel', this.onPointerUpBound);

    this.attackBtnEl.addEventListener('pointerdown', this.onAttackDownBound);
    this.absorbBtnEl.addEventListener('pointerdown', this.onAbsorbDownBound);

    if (this.detectTouchDevice()) {
      this.show();
    } else {
      window.addEventListener('touchstart', this.onFirstTouchBound, { once: true, passive: true });
    }
  }

  setInteractAvailable(available: boolean): void {
    this.absorbBtnEl.disabled = !available;
    this.absorbBtnEl.classList.toggle('is-ready', available);
  }

  updateSkills(slots: readonly SkillSlotHudState[]): void {
    for (let i = 0; i < this.skillBtns.length; i++) {
      const ref = this.skillBtns[i];
      const slot = slots[i];
      if (!slot) {
        ref.btn.classList.remove('is-visible');
        continue;
      }

      ref.btn.classList.add('is-visible');
      ref.labelEl.textContent = slot.animal.skill.shortLabel;
      const tierColor = hexToCss(TIER_COLORS[slot.animal.tier]);
      ref.btn.style.borderColor = tierColor;

      const onCd = slot.remainingCooldown > 0.05;
      ref.btn.disabled = onCd;
      ref.btn.classList.toggle('is-cooldown', onCd);

      if (onCd) {
        const pct = Math.min(100, (slot.remainingCooldown / Math.max(0.1, slot.totalCooldown)) * 100);
        ref.cdMaskEl.style.background = `conic-gradient(rgba(10, 16, 24, 0.78) ${pct.toFixed(1)}%, transparent 0%)`;
        ref.cdTextEl.textContent = slot.remainingCooldown.toFixed(1);
      } else {
        ref.cdMaskEl.style.background = 'none';
        ref.cdTextEl.textContent = '';
      }
    }
  }

  setGameplayVisible(visible: boolean): void {
    this.gameplayVisible = visible;
    this.syncVisibility();
    if (!visible) {
      this.resetStick();
    }
  }

  show(): void {
    this.isTouchEnabled = true;
    this.syncVisibility();
  }

  hide(): void {
    this.isTouchEnabled = false;
    this.syncVisibility();
    this.resetStick();
  }

  private syncVisibility(): void {
    const visible = this.isTouchEnabled && this.gameplayVisible;
    this.zoneEl.classList.toggle('is-visible', visible);
    this.actionsEl.classList.toggle('is-visible', visible);
  }

  dispose(): void {
    this.zoneEl.removeEventListener('pointerdown', this.onPointerDownBound);
    this.zoneEl.removeEventListener('pointermove', this.onPointerMoveBound);
    this.zoneEl.removeEventListener('pointerup', this.onPointerUpBound);
    this.zoneEl.removeEventListener('pointercancel', this.onPointerUpBound);
    this.attackBtnEl.removeEventListener('pointerdown', this.onAttackDownBound);
    this.absorbBtnEl.removeEventListener('pointerdown', this.onAbsorbDownBound);
    for (const ref of this.skillBtns) {
      ref.btn.removeEventListener('pointerdown', ref.handler);
    }
    window.removeEventListener('touchstart', this.onFirstTouchBound);
    this.resetStick();
    this.zoneEl.remove();
    this.actionsEl.remove();
  }

  private handleAttackDown(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();
    this.input.triggerTouchAttack();
  }

  private handleAbsorbDown(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();
    if (this.absorbBtnEl.disabled) return;
    this.input.triggerTouchInteract();
  }

  private detectTouchDevice(): boolean {
    return (
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia('(pointer: coarse)').matches
    );
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.activePointerId !== null) return;
    e.preventDefault();

    this.activePointerId = e.pointerId;
    this.zoneEl.setPointerCapture(e.pointerId);
    this.zoneEl.classList.add('is-active');

    const rect = this.baseEl.getBoundingClientRect();
    this.centerX = rect.left + rect.width * 0.5;
    this.centerY = rect.top + rect.height * 0.5;

    this.updateStick(e.clientX, e.clientY);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (e.pointerId !== this.activePointerId) return;
    e.preventDefault();
    this.updateStick(e.clientX, e.clientY);
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.pointerId !== this.activePointerId) return;
    e.preventDefault();
    if (this.zoneEl.hasPointerCapture(e.pointerId)) {
      this.zoneEl.releasePointerCapture(e.pointerId);
    }
    this.resetStick();
  }

  private updateStick(clientX: number, clientY: number): void {
    const rawDx = clientX - this.centerX;
    const rawDy = clientY - this.centerY;
    const dist = Math.hypot(rawDx, rawDy);

    const clampedDist = Math.min(dist, this.maxRadius);
    const dirX = dist > 1e-4 ? rawDx / dist : 0;
    const dirY = dist > 1e-4 ? rawDy / dist : 0;

    const knobX = dirX * clampedDist;
    const knobY = dirY * clampedDist;
    this.knobEl.style.transform = `translate3d(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px, 0)`;

    const normMag = clampedDist / this.maxRadius;
    if (normMag < this.deadzone) {
      this.input.setTouchVector(0, 0);
      return;
    }

    const scaledMag = (normMag - this.deadzone) / (1 - this.deadzone);
    this.input.setTouchVector(dirX * scaledMag, dirY * scaledMag);
  }

  private resetStick(): void {
    this.activePointerId = null;
    this.zoneEl.classList.remove('is-active');
    this.knobEl.style.transform = 'translate3d(0, 0, 0)';
    this.input.setTouchVector(0, 0);
  }
}
