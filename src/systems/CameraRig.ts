import * as THREE from 'three';

export interface CameraRigOptions {
  baseOffset?: THREE.Vector3;
  lookAtHeightOffset?: number;
  followSmoothness?: number;
  minZoom?: number;
  maxZoom?: number;
  fov?: number;
}

/**
 * Top-down third-person camera rig (~50° downward angle) with smooth target tracking,
 * bounded mouse-wheel zoom, and scaleFactor support for future mutation zoom-out.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;

  private readonly baseOffset: THREE.Vector3;
  private readonly lookAtHeightOffset: number;
  private readonly followSmoothness: number;
  private readonly minZoom: number;
  private readonly maxZoom: number;

  private targetZoom = 1.0;
  private currentZoom = 1.0;
  private targetScaleFactor = 1.0;
  private currentScaleFactor = 1.0;

  private readonly desiredPosition = new THREE.Vector3();
  private readonly currentLookTarget = new THREE.Vector3();
  private readonly desiredLookTarget = new THREE.Vector3();
  private initialized = false;
  private orbitAngle = 0.5;

  constructor(aspect: number, options: CameraRigOptions = {}) {
    this.baseOffset = options.baseOffset?.clone() ?? new THREE.Vector3(0, 16, 14);
    this.lookAtHeightOffset = options.lookAtHeightOffset ?? 1.1;
    this.followSmoothness = options.followSmoothness ?? 7.5;
    this.minZoom = options.minZoom ?? 0.65;
    this.maxZoom = options.maxZoom ?? 1.85;

    this.camera = new THREE.PerspectiveCamera(options.fov ?? 48, aspect, 0.5, 650);
  }

  /** Gentle cinematic orbit over the concentric island for the Start Overlay background. */
  updateMenuOrbit(dt: number, radius = 64, height = 38, speed = 0.08): void {
    this.orbitAngle += dt * speed;
    const camX = Math.cos(this.orbitAngle) * radius;
    const camZ = Math.sin(this.orbitAngle) * radius;

    this.desiredPosition.set(camX, height, camZ);
    this.desiredLookTarget.set(0, 3.5, 0);

    if (!this.initialized) {
      this.camera.position.copy(this.desiredPosition);
      this.currentLookTarget.copy(this.desiredLookTarget);
      this.camera.lookAt(this.currentLookTarget);
      this.initialized = true;
      return;
    }

    const alpha = 1 - Math.exp(-3.5 * dt);
    this.camera.position.lerp(this.desiredPosition, alpha);
    this.currentLookTarget.lerp(this.desiredLookTarget, alpha);
    this.camera.lookAt(this.currentLookTarget);
  }

  snapToTarget(targetPosition: THREE.Vector3): void {
    this.initialized = false;
    this.update(1, targetPosition);
  }

  /** External scale multiplier (e.g. > 1.0 for larger mutated creatures in Phase 3+). */
  get scaleFactor(): number {
    return this.targetScaleFactor;
  }

  set scaleFactor(value: number) {
    this.targetScaleFactor = Math.max(0.6, Math.min(3.0, value));
  }

  applyZoomDelta(delta: number): void {
    if (delta === 0) return;
    this.targetZoom = Math.max(
      this.minZoom,
      Math.min(this.maxZoom, this.targetZoom + delta * 0.14),
    );
  }

  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  update(dt: number, targetPosition: THREE.Vector3): void {
    const smoothZoom = 1 - Math.exp(-10 * dt);
    this.currentZoom += (this.targetZoom - this.currentZoom) * smoothZoom;
    this.currentScaleFactor += (this.targetScaleFactor - this.currentScaleFactor) * smoothZoom;

    const totalScale = this.currentZoom * this.currentScaleFactor;

    this.desiredLookTarget.set(
      targetPosition.x,
      targetPosition.y + this.lookAtHeightOffset,
      targetPosition.z,
    );

    this.desiredPosition.set(
      targetPosition.x + this.baseOffset.x * totalScale,
      targetPosition.y + this.baseOffset.y * totalScale,
      targetPosition.z + this.baseOffset.z * totalScale,
    );

    if (!this.initialized) {
      this.camera.position.copy(this.desiredPosition);
      this.currentLookTarget.copy(this.desiredLookTarget);
      this.camera.lookAt(this.currentLookTarget);
      this.initialized = true;
      return;
    }

    const followAlpha = 1 - Math.exp(-this.followSmoothness * dt);
    this.camera.position.lerp(this.desiredPosition, followAlpha);
    this.currentLookTarget.lerp(this.desiredLookTarget, followAlpha);
    this.camera.lookAt(this.currentLookTarget);
  }
}
