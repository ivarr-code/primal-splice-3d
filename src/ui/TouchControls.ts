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
 * Automatic multi-touch controls for mobile devices:
 * - Bottom-left virtual joystick (isolated by touch.identifier / pointerId)
 * - Right-half / open-screen camera drag pad (isolated by touch.identifier so simultaneous
 *   movement + camera rotation + attack/skill taps never conflict)
 * - Bottom-right action cluster: Serang (Attack), Serap (Absorb DNA Orb), and up to 3 skill buttons
 */
export class TouchControls {
  private readonly cameraPadEl: HTMLElement;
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

  // Separate touch/pointer trackers so joystick and right-side camera drag never clash
  private joystickTouchId: number | null = null;
  private joystickPointerId: number | null = null;
  private cameraTouchId: number | null = null;
  private cameraPointerId: number | null = null;
  private lastCamX = 0;
  private lastCamY = 0;

  private centerX = 0;
  private centerY = 0;
  private readonly maxRadius = 38;
  private readonly deadzone = 0.1;

  private readonly onJoyTouchStartBound: (e: TouchEvent) => void;
  private readonly onJoyTouchMoveBound: (e: TouchEvent) => void;
  private readonly onJoyTouchEndBound: (e: TouchEvent) => void;
  private readonly onJoyPointerDownBound: (e: PointerEvent) => void;
  private readonly onJoyPointerMoveBound: (e: PointerEvent) => void;
  private readonly onJoyPointerUpBound: (e: PointerEvent) => void;

  private readonly onCamTouchStartBound: (e: TouchEvent) => void;
  private readonly onCamTouchMoveBound: (e: TouchEvent) => void;
  private readonly onCamTouchEndBound: (e: TouchEvent) => void;
  private readonly onCamPointerDownBound: (e: PointerEvent) => void;
  private readonly onCamPointerMoveBound: (e: PointerEvent) => void;
  private readonly onCamPointerUpBound: (e: PointerEvent) => void;

  private readonly onAttackDownBound: (e: PointerEvent) => void;
  private readonly onAbsorbDownBound: (e: PointerEvent) => void;
  private readonly onFirstTouchBound: () => void;

  constructor(
    private readonly container: HTMLElement,
    private readonly input: InputManager,
  ) {
    // Transparent right-area camera drag pad (sits behind joystick & buttons in z-order)
    this.cameraPadEl = document.createElement('div');
    this.cameraPadEl.className = 'camera-touch-pad';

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
    this.container.append(this.cameraPadEl, this.zoneEl, this.actionsEl);

    // Bind handlers
    this.onJoyTouchStartBound = this.handleJoyTouchStart.bind(this);
    this.onJoyTouchMoveBound = this.handleJoyTouchMove.bind(this);
    this.onJoyTouchEndBound = this.handleJoyTouchEnd.bind(this);
    this.onJoyPointerDownBound = this.handleJoyPointerDown.bind(this);
    this.onJoyPointerMoveBound = this.handleJoyPointerMove.bind(this);
    this.onJoyPointerUpBound = this.handleJoyPointerUp.bind(this);

    this.onCamTouchStartBound = this.handleCamTouchStart.bind(this);
    this.onCamTouchMoveBound = this.handleCamTouchMove.bind(this);
    this.onCamTouchEndBound = this.handleCamTouchEnd.bind(this);
    this.onCamPointerDownBound = this.handleCamPointerDown.bind(this);
    this.onCamPointerMoveBound = this.handleCamPointerMove.bind(this);
    this.onCamPointerUpBound = this.handleCamPointerUp.bind(this);

    this.onAttackDownBound = this.handleAttackDown.bind(this);
    this.onAbsorbDownBound = this.handleAbsorbDown.bind(this);
    this.onFirstTouchBound = this.show.bind(this);

    // Native Touch Events for strict touch.identifier multi-touch isolation
    this.zoneEl.addEventListener('touchstart', this.onJoyTouchStartBound, { passive: false });
    this.zoneEl.addEventListener('touchmove', this.onJoyTouchMoveBound, { passive: false });
    this.zoneEl.addEventListener('touchend', this.onJoyTouchEndBound, { passive: false });
    this.zoneEl.addEventListener('touchcancel', this.onJoyTouchEndBound, { passive: false });

    // Pointer Events fallback for stylus / desktop mobile emulation
    this.zoneEl.addEventListener('pointerdown', this.onJoyPointerDownBound);
    this.zoneEl.addEventListener('pointermove', this.onJoyPointerMoveBound);
    this.zoneEl.addEventListener('pointerup', this.onJoyPointerUpBound);
    this.zoneEl.addEventListener('pointercancel', this.onJoyPointerUpBound);

    this.cameraPadEl.addEventListener('touchstart', this.onCamTouchStartBound, { passive: false });
    this.cameraPadEl.addEventListener('touchmove', this.onCamTouchMoveBound, { passive: false });
    this.cameraPadEl.addEventListener('touchend', this.onCamTouchEndBound, { passive: false });
    this.cameraPadEl.addEventListener('touchcancel', this.onCamTouchEndBound, { passive: false });

    this.cameraPadEl.addEventListener('pointerdown', this.onCamPointerDownBound);
    this.cameraPadEl.addEventListener('pointermove', this.onCamPointerMoveBound);
    this.cameraPadEl.addEventListener('pointerup', this.onCamPointerUpBound);
    this.cameraPadEl.addEventListener('pointercancel', this.onCamPointerUpBound);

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
      this.resetCameraDrag();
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
    this.resetCameraDrag();
  }

  dispose(): void {
    this.zoneEl.removeEventListener('touchstart', this.onJoyTouchStartBound);
    this.zoneEl.removeEventListener('touchmove', this.onJoyTouchMoveBound);
    this.zoneEl.removeEventListener('touchend', this.onJoyTouchEndBound);
    this.zoneEl.removeEventListener('touchcancel', this.onJoyTouchEndBound);

    this.zoneEl.removeEventListener('pointerdown', this.onJoyPointerDownBound);
    this.zoneEl.removeEventListener('pointermove', this.onJoyPointerMoveBound);
    this.zoneEl.removeEventListener('pointerup', this.onJoyPointerUpBound);
    this.zoneEl.removeEventListener('pointercancel', this.onJoyPointerUpBound);

    this.cameraPadEl.removeEventListener('touchstart', this.onCamTouchStartBound);
    this.cameraPadEl.removeEventListener('touchmove', this.onCamTouchMoveBound);
    this.cameraPadEl.removeEventListener('touchend', this.onCamTouchEndBound);
    this.cameraPadEl.removeEventListener('touchcancel', this.onCamTouchEndBound);

    this.cameraPadEl.removeEventListener('pointerdown', this.onCamPointerDownBound);
    this.cameraPadEl.removeEventListener('pointermove', this.onCamPointerMoveBound);
    this.cameraPadEl.removeEventListener('pointerup', this.onCamPointerUpBound);
    this.cameraPadEl.removeEventListener('pointercancel', this.onCamPointerUpBound);

    this.attackBtnEl.removeEventListener('pointerdown', this.onAttackDownBound);
    this.absorbBtnEl.removeEventListener('pointerdown', this.onAbsorbDownBound);
    for (const ref of this.skillBtns) {
      ref.btn.removeEventListener('pointerdown', ref.handler);
    }
    window.removeEventListener('touchstart', this.onFirstTouchBound);
    this.resetStick();
    this.resetCameraDrag();
    this.cameraPadEl.remove();
    this.zoneEl.remove();
    this.actionsEl.remove();
  }

  private syncVisibility(): void {
    const visible = this.isTouchEnabled && this.gameplayVisible;
    this.cameraPadEl.classList.toggle('is-visible', visible);
    this.zoneEl.classList.toggle('is-visible', visible);
    this.actionsEl.classList.toggle('is-visible', visible);
  }

  private detectTouchDevice(): boolean {
    return (
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia('(pointer: coarse)').matches
    );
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

  // --- Joystick Touch (touch.identifier isolated) ---
  private handleJoyTouchStart(e: TouchEvent): void {
    if (this.joystickTouchId !== null) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    e.preventDefault();
    e.stopPropagation();

    this.joystickTouchId = touch.identifier;
    this.beginStick(touch.clientX, touch.clientY);
  }

  private handleJoyTouchMove(e: TouchEvent): void {
    if (this.joystickTouchId === null) return;
    const touch = this.findTouch(e.changedTouches, this.joystickTouchId);
    if (!touch) return;
    e.preventDefault();
    this.updateStick(touch.clientX, touch.clientY);
  }

  private handleJoyTouchEnd(e: TouchEvent): void {
    if (this.joystickTouchId === null) return;
    const touch = this.findTouch(e.changedTouches, this.joystickTouchId);
    if (!touch) return;
    e.preventDefault();
    this.resetStick();
  }

  // --- Joystick Pointer Fallback (non-touch pointers / DevTools) ---
  private handleJoyPointerDown(e: PointerEvent): void {
    if (e.pointerType === 'touch' || this.joystickTouchId !== null || this.joystickPointerId !== null) {
      return;
    }
    e.preventDefault();
    this.joystickPointerId = e.pointerId;
    this.zoneEl.setPointerCapture(e.pointerId);
    this.beginStick(e.clientX, e.clientY);
  }

  private handleJoyPointerMove(e: PointerEvent): void {
    if (e.pointerId !== this.joystickPointerId) return;
    e.preventDefault();
    this.updateStick(e.clientX, e.clientY);
  }

  private handleJoyPointerUp(e: PointerEvent): void {
    if (e.pointerId !== this.joystickPointerId) return;
    e.preventDefault();
    if (this.zoneEl.hasPointerCapture(e.pointerId)) {
      this.zoneEl.releasePointerCapture(e.pointerId);
    }
    this.resetStick();
  }

  // --- Right-Side Camera Drag Touch (touch.identifier isolated) ---
  private handleCamTouchStart(e: TouchEvent): void {
    if (this.cameraTouchId !== null) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches[i];
      if (touch.identifier === this.joystickTouchId) continue;
      e.preventDefault();
      this.cameraTouchId = touch.identifier;
      this.lastCamX = touch.clientX;
      this.lastCamY = touch.clientY;
      return;
    }
  }

  private handleCamTouchMove(e: TouchEvent): void {
    if (this.cameraTouchId === null) return;
    const touch = this.findTouch(e.changedTouches, this.cameraTouchId);
    if (!touch) return;
    e.preventDefault();
    const dx = touch.clientX - this.lastCamX;
    const dy = touch.clientY - this.lastCamY;
    this.lastCamX = touch.clientX;
    this.lastCamY = touch.clientY;
    this.input.addTouchLookDelta(dx, dy);
  }

  private handleCamTouchEnd(e: TouchEvent): void {
    if (this.cameraTouchId === null) return;
    const touch = this.findTouch(e.changedTouches, this.cameraTouchId);
    if (!touch) return;
    e.preventDefault();
    this.resetCameraDrag();
  }

  // --- Right-Side Camera Drag Pointer Fallback ---
  private handleCamPointerDown(e: PointerEvent): void {
    if (e.pointerType === 'touch' || this.cameraTouchId !== null || this.cameraPointerId !== null) {
      return;
    }
    e.preventDefault();
    this.cameraPointerId = e.pointerId;
    this.cameraPadEl.setPointerCapture(e.pointerId);
    this.lastCamX = e.clientX;
    this.lastCamY = e.clientY;
  }

  private handleCamPointerMove(e: PointerEvent): void {
    if (e.pointerId !== this.cameraPointerId) return;
    e.preventDefault();
    const dx = e.clientX - this.lastCamX;
    const dy = e.clientY - this.lastCamY;
    this.lastCamX = e.clientX;
    this.lastCamY = e.clientY;
    this.input.addTouchLookDelta(dx, dy);
  }

  private handleCamPointerUp(e: PointerEvent): void {
    if (e.pointerId !== this.cameraPointerId) return;
    e.preventDefault();
    if (this.cameraPadEl.hasPointerCapture(e.pointerId)) {
      this.cameraPadEl.releasePointerCapture(e.pointerId);
    }
    this.resetCameraDrag();
  }

  private findTouch(list: TouchList, id: number): Touch | null {
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === id) return list[i];
    }
    return null;
  }

  private beginStick(clientX: number, clientY: number): void {
    this.zoneEl.classList.add('is-active');
    const rect = this.baseEl.getBoundingClientRect();
    this.centerX = rect.left + rect.width * 0.5;
    this.centerY = rect.top + rect.height * 0.5;
    this.updateStick(clientX, clientY);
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
    this.joystickTouchId = null;
    this.joystickPointerId = null;
    this.zoneEl.classList.remove('is-active');
    this.knobEl.style.transform = 'translate3d(0, 0, 0)';
    this.input.setTouchVector(0, 0);
  }

  private resetCameraDrag(): void {
    this.cameraTouchId = null;
    this.cameraPointerId = null;
  }
}
