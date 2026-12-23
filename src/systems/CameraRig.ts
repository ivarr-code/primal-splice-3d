import * as THREE from 'three';
import { WATER_LEVEL } from '../data/biomes';
import { getHeight } from '../world/TerrainHeight';

export interface CameraRigOptions {
  baseDistance?: number;
  defaultPitchDeg?: number;
  minPitchDeg?: number;
  maxPitchDeg?: number;
  minZoom?: number;
  maxZoom?: number;
  followSmoothness?: number;
  fov?: number;
}

const DEG2RAD = Math.PI / 180;

/**
 * Behind-the-back Third-Person camera rig driven by spherical coordinates (yaw, pitch, distance).
 * - Default pitch ~18° above horizontal (clamped 5°–55°)
 * - Default distance ~8.0 units at 0/5 DNA, scaling smoothly out via scaleFactor (~11.8 at 5/5 DNA)
 * - Terrain anti-clipping guarantees camera never intersects hillsides
 * - Supports mouse-wheel zoom and cinematic menu orbit over the island
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;

  private readonly baseDistance: number;
  private readonly minPitch: number;
  private readonly maxPitch: number;
  private readonly minZoom: number;
  private readonly maxZoom: number;
  private readonly followSmoothness: number;

  // yaw = horizontal direction the camera is looking toward (Math.PI = looking -Z / North)
  private targetYaw = Math.PI;
  private currentYaw = Math.PI;
  private targetPitch: number;
  private currentPitch: number;

  private targetZoom = 1.0;
  private currentZoom = 1.0;
  private targetScaleFactor = 1.0;
  private currentScaleFactor = 1.0;

  private readonly desiredPosition = new THREE.Vector3();
  private readonly smoothedTargetPos = new THREE.Vector3();
  private readonly currentLookTarget = new THREE.Vector3();
  private readonly desiredLookTarget = new THREE.Vector3();
  private currentCamGroundLiftY = 0;
  private initialized = false;
  private orbitAngle = 0.5;

  // Trauma-based camera shake
  private shakeEnabled = true;
  private trauma = 0;
  private shakeSeed = 0;

  constructor(aspect: number, options: CameraRigOptions = {}) {
    this.baseDistance = options.baseDistance ?? 8.0;
    this.minPitch = (options.minPitchDeg ?? 5) * DEG2RAD;
    this.maxPitch = (options.maxPitchDeg ?? 55) * DEG2RAD;
    this.targetPitch = (options.defaultPitchDeg ?? 18) * DEG2RAD;
    this.currentPitch = this.targetPitch;
    this.minZoom = options.minZoom ?? 0.72;
    this.maxZoom = options.maxZoom ?? 1.65;
    this.followSmoothness = options.followSmoothness ?? 12.0;

    this.camera = new THREE.PerspectiveCamera(options.fov ?? 54, aspect, 0.35, 1300);
  }

  /** Horizontal look yaw (radians) used for camera-relative movement & aim. */
  getYaw(): number {
    return this.currentYaw;
  }

  /** External scale multiplier (grows with mutations so large chimera parts stay clear of camera). */
  get scaleFactor(): number {
    return this.targetScaleFactor;
  }

  set scaleFactor(value: number) {
    this.targetScaleFactor = Math.max(0.75, Math.min(2.4, value));
  }

  setShakeEnabled(enabled: boolean): void {
    this.shakeEnabled = enabled;
    if (!enabled) {
      this.trauma = 0;
    }
  }

  /** Adds trauma in [0..1] for smooth quadratic camera shake decay. */
  addTrauma(amount: number): void {
    if (!this.shakeEnabled || amount <= 0) return;
    this.trauma = Math.min(1.0, this.trauma + amount);
  }

  /** Rotates behind-the-back camera smoothly from mouse or touch drag deltas. */
  rotate(deltaYaw: number, deltaPitch: number): void {
    if (deltaYaw !== 0) {
      this.targetYaw -= deltaYaw;
    }
    if (deltaPitch !== 0) {
      this.targetPitch = Math.max(
        this.minPitch,
        Math.min(this.maxPitch, this.targetPitch + deltaPitch),
      );
    }
  }

  resetAngles(yaw = Math.PI, pitchDeg = 18): void {
    this.targetYaw = yaw;
    this.currentYaw = yaw;
    this.targetPitch = Math.max(this.minPitch, Math.min(this.maxPitch, pitchDeg * DEG2RAD));
    this.currentPitch = this.targetPitch;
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

  /** Gentle cinematic orbit over the expanded concentric island for the Start Overlay background. */
  updateMenuOrbit(dt: number, radius = 98, height = 46, speed = 0.065): void {
    this.orbitAngle += dt * speed;
    const camX = Math.cos(this.orbitAngle) * radius;
    const camZ = Math.sin(this.orbitAngle) * radius;

    this.desiredPosition.set(camX, height, camZ);
    this.desiredLookTarget.set(0, 4.0, 0);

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

  /** Computes the exact desired behind-the-back TPS camera position & lookAt target (used by MutationCutscene return glide). */
  getDesiredPose(
    targetPosition: THREE.Vector3,
    outPos: THREE.Vector3,
    outLookAt: THREE.Vector3,
  ): void {
    const scale = this.targetScaleFactor;
    const dist = this.baseDistance * this.targetZoom * scale;
    const horizDist = Math.cos(this.currentPitch) * dist;
    const vertDist = Math.sin(this.currentPitch) * dist;

    const lookY = targetPosition.y + 1.55 * scale;
    const camX = targetPosition.x - Math.sin(this.currentYaw) * horizDist;
    const camZ = targetPosition.z - Math.cos(this.currentYaw) * horizDist;
    const groundAtCam = Math.max(getHeight(camX, camZ), WATER_LEVEL);
    const camY = Math.max(lookY + vertDist, groundAtCam + 1.25);

    outPos.set(camX, camY, camZ);
    outLookAt.set(targetPosition.x, lookY, targetPosition.z);
  }

  snapToTarget(targetPosition: THREE.Vector3): void {
    this.initialized = false;
    this.currentYaw = this.targetYaw;
    this.currentPitch = this.targetPitch;
    this.currentZoom = this.targetZoom;
    this.currentScaleFactor = this.targetScaleFactor;
    this.update(1, targetPosition);
  }

  update(rawDt: number, targetPosition: THREE.Vector3): void {
    // Clamp dt safely to prevent jump/teleport after transient Android GC or frame hiccups
    const dt = Math.min(Math.max(rawDt, 0.0001), 0.05);

    const smoothZoom = 1 - Math.exp(-9 * dt);
    this.currentZoom += (this.targetZoom - this.currentZoom) * smoothZoom;
    this.currentScaleFactor += (this.targetScaleFactor - this.currentScaleFactor) * smoothZoom;

    // Frame-rate independent exponential damping (silky across 60Hz, 90Hz, and 120Hz Android screens)
    const rotAlpha = 1 - Math.exp(-22 * dt);
    this.currentYaw += (this.targetYaw - this.currentYaw) * rotAlpha;
    this.currentPitch += (this.targetPitch - this.currentPitch) * rotAlpha;

    const effectiveDistance = this.baseDistance * this.currentZoom * this.currentScaleFactor;
    const lookHeight = 1.6 * this.currentScaleFactor;

    if (!this.initialized) {
      this.smoothedTargetPos.copy(targetPosition);
      this.currentCamGroundLiftY = 0;
    } else {
      // Smooth the player anchor independently of camera orbit so rotating while running has zero micro-jitter
      const followAlpha = 1 - Math.exp(-this.followSmoothness * dt);
      this.smoothedTargetPos.lerp(targetPosition, followAlpha);
    }

    this.currentLookTarget.set(
      this.smoothedTargetPos.x,
      this.smoothedTargetPos.y + lookHeight,
      this.smoothedTargetPos.z,
    );

    const cosPitch = Math.cos(this.currentPitch);
    const sinPitch = Math.sin(this.currentPitch);
    const horizDist = effectiveDistance * cosPitch;
    const vertDist = effectiveDistance * sinPitch;

    // Place camera directly on the exact damped spherical orbit around the smoothed anchor
    const camX = this.smoothedTargetPos.x - Math.sin(this.currentYaw) * horizDist;
    const camZ = this.smoothedTargetPos.z - Math.cos(this.currentYaw) * horizDist;
    const rawCamY = this.currentLookTarget.y + vertDist;

    // Terrain anti-clipping with smooth lift damping so hills never cause vertical popping
    const desiredGroundY = Math.max(getHeight(camX, camZ), WATER_LEVEL);
    const neededLift = Math.max(0, desiredGroundY + 1.2 - rawCamY);
    if (!this.initialized) {
      this.currentCamGroundLiftY = neededLift;
      this.initialized = true;
    } else {
      const liftRate = neededLift > this.currentCamGroundLiftY ? 28 : 14;
      this.currentCamGroundLiftY +=
        (neededLift - this.currentCamGroundLiftY) * (1 - Math.exp(-liftRate * dt));
    }

    const safeCamY = Math.max(rawCamY + this.currentCamGroundLiftY, desiredGroundY + 1.2);
    this.camera.position.set(camX, safeCamY, camZ);
    this.camera.lookAt(this.currentLookTarget);

    // Apply subtle trauma-based camera shake after lookAt so camera never drifts
    if (this.shakeEnabled && this.trauma > 0.001) {
      this.shakeSeed += dt * 42;
      const shake = this.trauma * this.trauma;
      const offsetAmp = 0.42 * shake;
      this.camera.position.x += Math.sin(this.shakeSeed * 1.13) * offsetAmp;
      this.camera.position.y += Math.cos(this.shakeSeed * 1.47) * offsetAmp * 0.7;
      this.camera.position.z += Math.sin(this.shakeSeed * 0.89 + 1.2) * offsetAmp * 0.5;
      this.camera.rotation.z += Math.sin(this.shakeSeed * 1.71) * 0.025 * shake;
      this.trauma = Math.max(0, this.trauma - dt * 2.1);
    } else {
      this.trauma = 0;
    }
  }
}
