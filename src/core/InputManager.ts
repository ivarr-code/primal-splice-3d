export interface MoveVector {
  x: number;
  z: number;
}

export interface CameraLookDelta {
  yaw: number;
  pitch: number;
}

export interface AttackRequest {
  fromPointer: boolean;
  heavy: boolean;
}

const TRACKED_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'ShiftLeft',
  'ShiftRight',
  'KeyF',
  'Digit1',
  'Digit2',
  'Digit3',
  'KeyQ',
  'KeyE',
  'KeyR',
]);

// KeyE is dedicated to Charged Heavy Strike on Desktop; Skills stay 1/Q, 2, 3/R.
const SKILL_KEY_MAP: Readonly<Record<string, number>> = {
  Digit1: 0,
  KeyQ: 0,
  Digit2: 1,
  Digit3: 2,
  KeyR: 2,
};

const MOUSE_SENSITIVITY = 0.0028;
const TOUCH_LOOK_SENSITIVITY = 0.0052;
const MOUSE_SPIKE_CLAMP = 95;
const TOUCH_SPIKE_CLAMP = 48;
const CHARGE_HEAVY_THRESHOLD_SEC = 0.45;
const RIGHT_CLICK_DODGE_MAX_MS = 230;
const RIGHT_CLICK_DODGE_MAX_PX = 9;

/**
 * Unified desktop & mobile input manager:
 * - WASD/Arrows movement (normalized), Left-Click/Space combo attack (tap = Light, hold >= 0.45s = Charged Heavy),
 *   E = instant Charged Heavy, Shift / Right-Click tap = Dodge-Roll, F = absorb, 1/Q, 2, 3/R = skills
 * - Desktop Pointer Lock on canvas click + Right-Click drag camera look fallback + mouse wheel zoom
 * - Mobile Virtual Joystick + coalesced multi-touch camera drag + Serang (tap/hold heavy) + DODGE + Serap + 3 Skills
 */
export class InputManager {
  private readonly pressedKeys = new Set<string>();
  private readonly touchVector: MoveVector = { x: 0, z: 0 };
  private zoomDelta = 0;
  private pendingLookX = 0;
  private pendingLookY = 0;
  private pendingMouseYaw = 0;
  private pendingMousePitch = 0;
  private sensitivityMultiplier = 1.0;

  private pendingAttack: AttackRequest | null = null;
  private pendingDodge = false;
  private pendingInteract = false;
  private pendingSkillIndex: number | null = null;
  private inputLocked = false;

  // Hold-to-charge heavy attack state (shared across mouse LMB, Space, and mobile Serang button)
  private attackHoldSource: 'mouse' | 'space' | 'touch' | null = null;
  private attackHoldDuration = 0;
  private heavyAutoFired = false;

  private pointerLocked = false;
  private rightMouseDown = false;
  private rightDownTimeMs = 0;
  private rightDragDistPx = 0;
  private lastMouseX = 0;
  private lastMouseY = 0;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onMouseMoveBound: (e: MouseEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;
  private readonly onPointerLockChangeBound: () => void;
  private readonly onBlurBound: () => void;

  constructor(private readonly interactionTarget: HTMLElement) {
    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onWheelBound = this.handleWheel.bind(this);
    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onPointerUpBound = this.handlePointerUp.bind(this);
    this.onMouseMoveBound = this.handleMouseMove.bind(this);
    this.onContextMenuBound = this.handleContextMenu.bind(this);
    this.onPointerLockChangeBound = this.handlePointerLockChange.bind(this);
    this.onBlurBound = this.handleBlur.bind(this);

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    window.addEventListener('blur', this.onBlurBound);
    document.addEventListener('pointerlockchange', this.onPointerLockChangeBound);

    this.interactionTarget.addEventListener('wheel', this.onWheelBound, { passive: false });
    this.interactionTarget.addEventListener('pointerdown', this.onPointerDownBound);
    this.interactionTarget.addEventListener('contextmenu', this.onContextMenuBound);
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  exitPointerLock(): void {
    if (document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore browser rejection if not locked
      }
    }
    this.pointerLocked = false;
    this.rightMouseDown = false;
  }

  setInputLocked(locked: boolean): void {
    this.inputLocked = locked;
    if (locked) {
      this.exitPointerLock();
      this.pressedKeys.clear();
      this.touchVector.x = 0;
      this.touchVector.z = 0;
      this.pendingLookX = 0;
      this.pendingLookY = 0;
      this.pendingMouseYaw = 0;
      this.pendingMousePitch = 0;
      this.pendingAttack = null;
      this.pendingDodge = false;
      this.pendingInteract = false;
      this.pendingSkillIndex = null;
      this.attackHoldSource = null;
      this.attackHoldDuration = 0;
      this.heavyAutoFired = false;
    }
  }

  setTouchVector(x: number, z: number): void {
    const len = Math.hypot(x, z);
    if (len > 1) {
      this.touchVector.x = x / len;
      this.touchVector.z = z / len;
    } else {
      this.touchVector.x = x;
      this.touchVector.z = z;
    }
  }

  setCameraSensitivity(multiplier: number): void {
    this.sensitivityMultiplier = Math.max(0.5, Math.min(2.0, multiplier));
  }

  addTouchLookDelta(dx: number, dy: number): void {
    if (this.inputLocked) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const clampedX = Math.max(-TOUCH_SPIKE_CLAMP, Math.min(TOUCH_SPIKE_CLAMP, dx));
    const clampedY = Math.max(-TOUCH_SPIKE_CLAMP, Math.min(TOUCH_SPIKE_CLAMP, dy));
    this.pendingLookX += clampedX;
    this.pendingLookY += clampedY;
  }

  consumeCameraDelta(out: CameraLookDelta = { yaw: 0, pitch: 0 }): CameraLookDelta {
    const touchScale = TOUCH_LOOK_SENSITIVITY * this.sensitivityMultiplier;
    out.yaw = this.pendingMouseYaw + this.pendingLookX * touchScale;
    out.pitch = this.pendingMousePitch + this.pendingLookY * touchScale;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
    this.pendingMouseYaw = 0;
    this.pendingMousePitch = 0;
    return out;
  }

  /** Advances hold-to-charge heavy timer each frame and auto-fires Heavy Strike once >= 0.45s. */
  tickAttackCharge(dt: number): number {
    if (this.inputLocked || !this.attackHoldSource) {
      this.attackHoldDuration = 0;
      return 0;
    }
    if (this.heavyAutoFired) {
      return 0;
    }
    this.attackHoldDuration += dt;
    if (this.attackHoldDuration >= CHARGE_HEAVY_THRESHOLD_SEC) {
      this.heavyAutoFired = true;
      this.pendingAttack = {
        fromPointer: this.attackHoldSource === 'mouse',
        heavy: true,
      };
      return 0;
    }
    // Only surface visible charge progress after a brief 0.12s hold so quick taps feel instant
    if (this.attackHoldDuration < 0.12) return 0;
    return Math.min(
      1,
      (this.attackHoldDuration - 0.12) / (CHARGE_HEAVY_THRESHOLD_SEC - 0.12),
    );
  }

  triggerTouchAttack(): void {
    if (this.inputLocked) return;
    this.pendingAttack = { fromPointer: false, heavy: false };
  }

  setTouchAttackHeld(held: boolean): void {
    if (this.inputLocked) return;
    if (held) {
      this.attackHoldSource = 'touch';
      this.attackHoldDuration = 0;
      this.heavyAutoFired = false;
    } else if (this.attackHoldSource === 'touch') {
      const wasHeavy = this.heavyAutoFired || this.attackHoldDuration >= CHARGE_HEAVY_THRESHOLD_SEC;
      if (!this.heavyAutoFired) {
        this.pendingAttack = { fromPointer: false, heavy: wasHeavy };
      }
      this.attackHoldSource = null;
      this.attackHoldDuration = 0;
      this.heavyAutoFired = false;
    }
  }

  triggerTouchDodge(): void {
    if (this.inputLocked) return;
    this.pendingDodge = true;
  }

  triggerTouchInteract(): void {
    if (this.inputLocked) return;
    this.pendingInteract = true;
  }

  triggerTouchSkill(index: number): void {
    if (this.inputLocked) return;
    this.pendingSkillIndex = index;
  }

  consumeAttackRequest(): AttackRequest | null {
    if (this.inputLocked) {
      this.pendingAttack = null;
      return null;
    }
    const req = this.pendingAttack;
    this.pendingAttack = null;
    return req;
  }

  consumeDodgeRequest(): boolean {
    if (this.inputLocked) {
      this.pendingDodge = false;
      return false;
    }
    const req = this.pendingDodge;
    this.pendingDodge = false;
    return req;
  }

  consumeInteractRequest(): boolean {
    if (this.inputLocked) {
      this.pendingInteract = false;
      return false;
    }
    const req = this.pendingInteract;
    this.pendingInteract = false;
    return req;
  }

  consumeSkillRequest(): number | null {
    if (this.inputLocked) {
      this.pendingSkillIndex = null;
      return null;
    }
    const idx = this.pendingSkillIndex;
    this.pendingSkillIndex = null;
    return idx;
  }

  getMoveVector(out: MoveVector = { x: 0, z: 0 }): MoveVector {
    if (this.inputLocked) {
      out.x = 0;
      out.z = 0;
      return out;
    }

    let kx = 0;
    let kz = 0;

    if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) kx -= 1;
    if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) kx += 1;
    if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) kz -= 1;
    if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) kz += 1;

    if (kx !== 0 || kz !== 0) {
      const kLen = Math.hypot(kx, kz);
      kx /= kLen;
      kz /= kLen;
    }

    let x = kx + this.touchVector.x;
    let z = kz + this.touchVector.z;
    const totalLen = Math.hypot(x, z);
    if (totalLen > 1) {
      x /= totalLen;
      z /= totalLen;
    }

    out.x = x;
    out.z = z;
    return out;
  }

  consumeZoomDelta(): number {
    const delta = this.zoomDelta;
    this.zoomDelta = 0;
    return delta;
  }

  dispose(): void {
    this.exitPointerLock();
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);

    this.interactionTarget.removeEventListener('wheel', this.onWheelBound);
    this.interactionTarget.removeEventListener('pointerdown', this.onPointerDownBound);
    this.interactionTarget.removeEventListener('contextmenu', this.onContextMenuBound);
    this.pressedKeys.clear();
  }

  private requestPointerLockSafely(): void {
    if (this.pointerLocked || this.inputLocked) return;
    const req = this.interactionTarget.requestPointerLock;
    if (typeof req !== 'function') return;
    try {
      const result: unknown = req.call(this.interactionTarget);
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        void (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // Fallback to right-click drag if browser disallows Pointer Lock
    }
  }

  private handlePointerLockChange(): void {
    this.pointerLocked = document.pointerLockElement === this.interactionTarget;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.inputLocked) return;
    if (!TRACKED_CODES.has(e.code)) return;
    if (e.code.startsWith('Arrow') || e.code === 'Space') {
      e.preventDefault();
    }

    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (!e.repeat) {
        this.pendingDodge = true;
      }
      return;
    }

    if (e.code === 'KeyE') {
      if (!e.repeat) {
        this.pendingAttack = { fromPointer: false, heavy: true };
      }
      return;
    }

    if (e.code === 'Space') {
      if (!e.repeat) {
        this.attackHoldSource = 'space';
        this.attackHoldDuration = 0;
        this.heavyAutoFired = false;
      }
      return;
    }

    if (e.code === 'KeyF') {
      if (!e.repeat) {
        this.pendingInteract = true;
      }
      return;
    }

    const skillIdx = SKILL_KEY_MAP[e.code];
    if (skillIdx !== undefined) {
      if (!e.repeat) {
        this.pendingSkillIndex = skillIdx;
      }
      return;
    }

    this.pressedKeys.add(e.code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.pressedKeys.delete(e.code);
    if (e.code === 'Space' && this.attackHoldSource === 'space') {
      const wasHeavy = this.heavyAutoFired || this.attackHoldDuration >= CHARGE_HEAVY_THRESHOLD_SEC;
      if (!this.heavyAutoFired) {
        this.pendingAttack = { fromPointer: false, heavy: wasHeavy };
      }
      this.attackHoldSource = null;
      this.attackHoldDuration = 0;
      this.heavyAutoFired = false;
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.inputLocked || e.pointerType !== 'mouse') return;

    if (e.button === 0) {
      if (!this.pointerLocked) {
        this.requestPointerLockSafely();
      }
      this.attackHoldSource = 'mouse';
      this.attackHoldDuration = 0;
      this.heavyAutoFired = false;
    } else if (e.button === 2) {
      this.rightMouseDown = true;
      this.rightDownTimeMs = performance.now();
      this.rightDragDistPx = 0;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.button === 0 && this.attackHoldSource === 'mouse') {
      const wasHeavy = this.heavyAutoFired || this.attackHoldDuration >= CHARGE_HEAVY_THRESHOLD_SEC;
      if (!this.heavyAutoFired) {
        this.pendingAttack = { fromPointer: true, heavy: wasHeavy };
      }
      this.attackHoldSource = null;
      this.attackHoldDuration = 0;
      this.heavyAutoFired = false;
    } else if (e.button === 2) {
      if (this.rightMouseDown) {
        const heldMs = performance.now() - this.rightDownTimeMs;
        if (
          this.pointerLocked ||
          (heldMs <= RIGHT_CLICK_DODGE_MAX_MS && this.rightDragDistPx <= RIGHT_CLICK_DODGE_MAX_PX)
        ) {
          this.pendingDodge = true;
        }
      }
      this.rightMouseDown = false;
    }
  }

  private handleMouseMove(e: MouseEvent): void {
    if (this.inputLocked) return;

    if (this.pointerLocked) {
      const mx = Math.max(-MOUSE_SPIKE_CLAMP, Math.min(MOUSE_SPIKE_CLAMP, e.movementX));
      const my = Math.max(-MOUSE_SPIKE_CLAMP, Math.min(MOUSE_SPIKE_CLAMP, e.movementY));
      this.pendingMouseYaw += mx * MOUSE_SENSITIVITY * this.sensitivityMultiplier;
      this.pendingMousePitch += my * MOUSE_SENSITIVITY * this.sensitivityMultiplier;
      return;
    }

    if (this.rightMouseDown) {
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.rightDragDistPx += Math.hypot(dx, dy);

      const mx = Math.max(-MOUSE_SPIKE_CLAMP, Math.min(MOUSE_SPIKE_CLAMP, dx));
      const my = Math.max(-MOUSE_SPIKE_CLAMP, Math.min(MOUSE_SPIKE_CLAMP, dy));
      this.pendingMouseYaw += mx * MOUSE_SENSITIVITY * 1.25 * this.sensitivityMultiplier;
      this.pendingMousePitch += my * MOUSE_SENSITIVITY * 1.25 * this.sensitivityMultiplier;
    }
  }

  private handleContextMenu(e: MouseEvent): void {
    e.preventDefault();
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    const normalized = (Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 120)) / 120;
    this.zoomDelta += normalized;
  }

  private handleBlur(): void {
    this.pressedKeys.clear();
    this.touchVector.x = 0;
    this.touchVector.z = 0;
    this.rightMouseDown = false;
    this.attackHoldSource = null;
    this.attackHoldDuration = 0;
    this.heavyAutoFired = false;
  }
}
