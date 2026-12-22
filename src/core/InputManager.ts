export interface MoveVector {
  x: number;
  z: number;
}

export interface AttackRequest {
  usePointerAim: boolean;
  ndcX: number;
  ndcY: number;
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
  'KeyF',
  'Digit1',
  'Digit2',
  'Digit3',
  'KeyQ',
  'KeyE',
  'KeyR',
]);

const SKILL_KEY_MAP: Readonly<Record<string, number>> = {
  Digit1: 0,
  KeyQ: 0,
  Digit2: 1,
  KeyE: 1,
  Digit3: 2,
  KeyR: 2,
};

export class InputManager {
  private readonly pressedKeys = new Set<string>();
  private readonly touchVector: MoveVector = { x: 0, z: 0 };
  private zoomDelta = 0;
  private pendingAttack: AttackRequest | null = null;
  private pendingInteract = false;
  private pendingSkillIndex: number | null = null;
  private inputLocked = false;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onBlurBound: () => void;

  constructor(private readonly interactionTarget: HTMLElement | Window = window) {
    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onWheelBound = this.handleWheel.bind(this);
    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onBlurBound = this.handleBlur.bind(this);

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    this.interactionTarget.addEventListener('wheel', this.onWheelBound as EventListener, {
      passive: false,
    });
    this.interactionTarget.addEventListener(
      'pointerdown',
      this.onPointerDownBound as EventListener,
    );
  }

  setInputLocked(locked: boolean): void {
    this.inputLocked = locked;
    if (locked) {
      this.pressedKeys.clear();
      this.touchVector.x = 0;
      this.touchVector.z = 0;
      this.pendingAttack = null;
      this.pendingInteract = false;
      this.pendingSkillIndex = null;
    }
  }

  triggerTouchAttack(): void {
    if (this.inputLocked) return;
    this.pendingAttack = { usePointerAim: false, ndcX: 0, ndcY: 0 };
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
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.interactionTarget.removeEventListener('wheel', this.onWheelBound as EventListener);
    this.interactionTarget.removeEventListener(
      'pointerdown',
      this.onPointerDownBound as EventListener,
    );
    this.pressedKeys.clear();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.inputLocked) return;
    if (!TRACKED_CODES.has(e.code)) return;
    if (e.code.startsWith('Arrow') || e.code === 'Space') {
      e.preventDefault();
    }

    if (e.code === 'Space') {
      if (!e.repeat) {
        this.pendingAttack = { usePointerAim: false, ndcX: 0, ndcY: 0 };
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
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.inputLocked) return;
    // Only desktop left mouse click on canvas aims & triggers attack
    if (e.pointerType !== 'mouse' || e.button !== 0) return;

    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const ndcX = (e.clientX / width) * 2 - 1;
    const ndcY = -(e.clientY / height) * 2 + 1;

    this.pendingAttack = {
      usePointerAim: true,
      ndcX,
      ndcY,
    };
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    // Normalize across pixel/line/page wheel modes
    const normalized = Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 120) / 120;
    this.zoomDelta += normalized;
  }

  private handleBlur(): void {
    this.pressedKeys.clear();
    this.touchVector.x = 0;
    this.touchVector.z = 0;
  }
}
