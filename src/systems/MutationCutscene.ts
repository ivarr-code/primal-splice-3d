import * as THREE from 'three';
import {
  hexToCss,
  POSTURE_LABELS,
  TIER_COLORS,
  type AnimalData,
  type BeastPosture,
} from '../data/animals';
import type { CutsceneMode, EventBus } from '../core/EventBus';
import type { EntityManager } from '../entities/EntityManager';
import type { Player } from '../entities/Player';
import { getHeight } from '../world/TerrainHeight';
import type { CameraRig } from './CameraRig';

export interface CutsceneRequest {
  readonly animal: AnimalData;
  readonly isApex: boolean;
  readonly isPurge: boolean;
  readonly targetPosture: BeastPosture;
  readonly onTransformPeak: () => void;
}

interface CutsceneTimings {
  p1End: number; // Camera swing to hero front
  p2End: number; // Agony spasm + vortex
  p3End: number; // Physical burst + new posture + roar
  p4End: number; // Glide back to TPS camera
}

const TIMINGS_FULL: CutsceneTimings = {
  p1End: 0.45,
  p2End: 1.4,
  p3End: 2.15,
  p4End: 2.45,
};

const TIMINGS_FAST: CutsceneTimings = {
  p1End: 0.2,
  p2End: 0.52,
  p3End: 0.88,
  p4End: 1.05,
};

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Orchestrates the 4-phase painful Mutation Cutscene (~2.45s full / ~1.05s fast):
 * 1. World freeze + hero front low-angle camera swing + letterbox & pulsing vignette
 * 2. Agony spasm pose + spiraling genetic energy vortex + heartbeat/groan audio
 * 3. Flash burst -> organ elastic scale-pop & dynamic posture shift + fierce roar + bottom banner
 * 4. Smooth glide back to behind-the-back TPS camera + 1.2s post-cutscene invulnerability
 */
export class MutationCutscene {
  private readonly overlayEl: HTMLElement;
  private readonly vignetteEl: HTMLElement;
  private readonly flashEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly skipBtnEl: HTMLButtonElement;

  private active = false;
  private mode: CutsceneMode = 'full';
  private timings: CutsceneTimings = TIMINGS_FULL;
  private elapsed = 0;
  private currentReq: CutsceneRequest | null = null;
  private agonySfxPlayed = false;
  private transformTriggered = false;
  private vortexAccum = 0;

  private readonly startCamPos = new THREE.Vector3();
  private readonly startLookAt = new THREE.Vector3();
  private readonly heroCamPos = new THREE.Vector3();
  private readonly heroRoarCamPos = new THREE.Vector3();
  private readonly heroLookAt = new THREE.Vector3();
  private readonly endCamPos = new THREE.Vector3();
  private readonly endLookAt = new THREE.Vector3();
  private readonly tmpCamPos = new THREE.Vector3();
  private readonly tmpLookAt = new THREE.Vector3();

  private onFinishCallback: (() => void) | null = null;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    private readonly player: Player,
    private readonly cameraRig: CameraRig,
    private readonly entities: EntityManager,
    private readonly events: EventBus,
  ) {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'cutscene-overlay';
    this.overlayEl.hidden = true;

    const topBar = document.createElement('div');
    topBar.className = 'cutscene-bar cutscene-bar--top';

    this.skipBtnEl = document.createElement('button');
    this.skipBtnEl.type = 'button';
    this.skipBtnEl.className = 'cutscene-skip-btn';
    this.skipBtnEl.textContent = 'Lewati (Spasi / Tap)';
    this.skipBtnEl.addEventListener('click', () => this.skip());
    topBar.appendChild(this.skipBtnEl);

    const bottomBar = document.createElement('div');
    bottomBar.className = 'cutscene-bar cutscene-bar--bottom';

    this.vignetteEl = document.createElement('div');
    this.vignetteEl.className = 'cutscene-vignette';

    this.flashEl = document.createElement('div');
    this.flashEl.className = 'cutscene-flash';

    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'cutscene-banner';

    this.overlayEl.append(this.vignetteEl, this.flashEl, topBar, bottomBar, this.bannerEl);
    container.appendChild(this.overlayEl);

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (!this.active) return;
      if (e.code === 'Space' || e.code === 'Escape' || e.code === 'Enter') {
        e.preventDefault();
        this.skip();
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
  }

  isActive(): boolean {
    return this.active;
  }

  setMode(mode: CutsceneMode): void {
    this.mode = mode;
  }

  start(req: CutsceneRequest, onFinish: () => void): void {
    // If another cutscene is somehow still active, finalize it cleanly first
    if (this.active) {
      this.finish();
    }

    this.active = true;
    this.timings = this.mode === 'fast' ? TIMINGS_FAST : TIMINGS_FULL;
    this.elapsed = 0;
    this.currentReq = req;
    this.agonySfxPlayed = false;
    this.transformTriggered = false;
    this.vortexAccum = 0;
    this.onFinishCallback = onFinish;

    // Release pointer lock cleanly so cursor/tap Skip works effortlessly
    if (document.pointerLockElement) {
      document.exitPointerLock?.();
    }

    // Snapshot pre-cutscene TPS camera pose
    this.startCamPos.copy(this.cameraRig.camera.position);
    this.cameraRig.getDesiredPose(this.player.position, this.endCamPos, this.startLookAt);

    // Compute dramatic Hero Front Low-Angle camera facing directly into player's face
    const scale = Math.max(1.0, this.player.visualScale);
    const fwdX = Math.sin(this.player.facingYaw);
    const fwdZ = Math.cos(this.player.facingYaw);
    const rightX = Math.cos(this.player.facingYaw);
    const rightZ = -Math.sin(this.player.facingYaw);

    const frontDist = 3.7 * scale;
    const hcx = this.player.position.x + fwdX * frontDist + rightX * 0.45;
    const hcz = this.player.position.z + fwdZ * frontDist + rightZ * 0.45;
    const heroGroundY = getHeight(hcx, hcz);
    const hcy = Math.max(this.player.position.y + 1.15 * scale, heroGroundY + 0.9);
    this.heroCamPos.set(hcx, hcy, hcz);

    // Slightly wider pullback for Phase 3 Roar to frame full new posture & organs
    const roarDist = 4.9 * scale;
    const rcx = this.player.position.x + fwdX * roarDist - rightX * 0.35;
    const rcz = this.player.position.z + fwdZ * roarDist - rightZ * 0.35;
    const roarGroundY = getHeight(rcx, rcz);
    const rcy = Math.max(this.player.position.y + 1.55 * scale, roarGroundY + 1.1);
    this.heroRoarCamPos.set(rcx, rcy, rcz);

    this.heroLookAt.set(
      this.player.position.x,
      this.player.position.y + 1.1 * scale,
      this.player.position.z,
    );

    // Prepare Phase 3 cinematic banner
    const accentHex = req.isApex ? '#fbbf24' : hexToCss(TIER_COLORS[req.animal.tier]);
    const tierBadge = req.isApex ? '⚡ APEX' : `TIER ${req.animal.tier}`;
    const actionLabel = req.isPurge ? 'PURGE & SPLICE' : req.isApex ? 'EVOLUSI APEX' : 'MUTASI GENETIK';
    const postureLabel = POSTURE_LABELS[req.targetPosture];

    this.bannerEl.style.borderColor = accentHex;
    this.bannerEl.innerHTML = `
      <div class="cutscene-banner-top">
        <span class="cutscene-action-tag">${actionLabel}</span>
        <span class="cutscene-tier-pill" style="background:${accentHex}">${tierBadge}</span>
      </div>
      <div class="cutscene-species-name">${req.animal.name}</div>
      <div class="cutscene-posture-pill">POSTUR: <strong>${postureLabel}</strong></div>
    `;
    this.bannerEl.classList.remove('is-visible');
    this.flashEl.style.opacity = '0';
    this.flashEl.style.background = `radial-gradient(circle, #ffffff 0%, ${accentHex} 75%)`;
    this.vignetteEl.style.opacity = '0.25';
    this.overlayEl.hidden = false;
    this.overlayEl.classList.add('is-visible');
  }

  skip(): void {
    if (!this.active) return;
    this.ensureTransformApplied();
    this.finish();
  }

  update(dt: number): void {
    if (!this.active || !this.currentReq) return;

    this.elapsed += dt;
    const { p1End, p2End, p3End, p4End } = this.timings;
    const req = this.currentReq;

    if (this.elapsed < p1End) {
      // PHASE 1: Smooth swing from TPS to hero front angle
      const t = smoothstep01(this.elapsed / p1End);
      this.tmpCamPos.lerpVectors(this.startCamPos, this.heroCamPos, t);
      this.tmpLookAt.lerpVectors(this.startLookAt, this.heroLookAt, t);
      this.player.setCutscenePose('agony', t * 0.45);
      this.vignetteEl.style.opacity = (0.2 + t * 0.55).toFixed(2);
    } else if (this.elapsed < p2End) {
      // PHASE 2: Painful Agony spasm + spiraling genetic vortex + heartbeat SFX
      if (!this.agonySfxPlayed) {
        this.agonySfxPlayed = true;
        this.events.emit('mutation:agonySfx', { fast: this.mode === 'fast' });
      }
      const p2Span = Math.max(0.05, p2End - p1End);
      const t = (this.elapsed - p1End) / p2Span;
      const intensity = 0.65 + Math.sin(t * Math.PI) * 0.45;
      this.player.setCutscenePose('agony', intensity);

      // Subtle tense camera tremble & push-in
      const shake = 0.08 * intensity;
      this.tmpCamPos.copy(this.heroCamPos);
      this.tmpCamPos.x += Math.sin(this.elapsed * 54) * shake;
      this.tmpCamPos.y += Math.cos(this.elapsed * 47) * shake * 0.7;
      this.tmpLookAt.copy(this.heroLookAt);
      this.tmpLookAt.y -= 0.14 * intensity;

      // Pulsing crimson-violet agony vignette
      const pulse = 0.62 + Math.sin(this.elapsed * 16) * 0.28;
      this.vignetteEl.style.opacity = pulse.toFixed(2);

      // Spawn spiraling genetic vortex particles around chest
      this.vortexAccum += dt;
      if (this.vortexAccum >= 0.055) {
        this.vortexAccum = 0;
        const angle = this.elapsed * 8.5;
        const rad = 1.45 * (1 - t * 0.55);
        this.entities.spawnImpactParticles(
          {
            x: this.player.position.x + Math.cos(angle) * rad,
            y: this.player.position.y + 0.9 + Math.sin(angle * 2) * 0.35,
            z: this.player.position.z + Math.sin(angle) * rad,
          },
          req.isApex ? 0xfbbf24 : req.animal.color,
          2,
          2.8,
        );
      }
    } else if (this.elapsed < p3End) {
      // PHASE 3: Explosion burst + organ elastic pop + NEW posture + fierce roar + banner!
      this.ensureTransformApplied();

      const p3Span = Math.max(0.05, p3End - p2End);
      const t = (this.elapsed - p2End) / p3Span;
      const ease = smoothstep01(t);

      // Quick decaying flash burst right at Phase 3 onset
      const flashAlpha = Math.max(0, 1 - t * 4.5) * 0.72;
      this.flashEl.style.opacity = flashAlpha.toFixed(2);
      this.vignetteEl.style.opacity = ((1 - ease) * 0.45).toFixed(2);

      // Camera pulls slightly back & upward to frame the new posture & chimera organs
      this.tmpCamPos.lerpVectors(this.heroCamPos, this.heroRoarCamPos, ease);
      const impactShake = Math.max(0, 1 - t * 3.0) * 0.16;
      this.tmpCamPos.x += Math.sin(this.elapsed * 65) * impactShake;
      this.tmpCamPos.y += Math.cos(this.elapsed * 58) * impactShake;

      this.tmpLookAt.copy(this.heroLookAt);
      this.player.setCutscenePose('roar', 1 - t * 0.2);
    } else if (this.elapsed < p4End) {
      // PHASE 4: Smooth return glide to exact updated behind-the-back TPS camera!
      this.ensureTransformApplied();
      const p4Span = Math.max(0.05, p4End - p3End);
      const t = smoothstep01((this.elapsed - p3End) / p4Span);

      this.cameraRig.getDesiredPose(this.player.position, this.endCamPos, this.endLookAt);
      this.tmpCamPos.lerpVectors(this.heroRoarCamPos, this.endCamPos, t);
      this.tmpLookAt.lerpVectors(this.heroLookAt, this.endLookAt, t);
      this.player.setCutscenePose('none', 0);
      this.flashEl.style.opacity = '0';
      this.vignetteEl.style.opacity = '0';
      if (t > 0.35) {
        this.bannerEl.classList.remove('is-visible');
      }
    } else {
      this.finish();
      return;
    }

    // Apply cutscene camera transform & animate player skeleton live
    this.cameraRig.camera.position.copy(this.tmpCamPos);
    this.cameraRig.camera.lookAt(this.tmpLookAt);
    this.player.updateCutsceneAnimation(dt);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.overlayEl.remove();
  }

  private ensureTransformApplied(): void {
    if (this.transformTriggered || !this.currentReq) return;
    this.transformTriggered = true;
    const req = this.currentReq;

    req.onTransformPeak();
    this.player.triggerSocketPop();
    this.player.triggerEvolutionGlow(req.isApex ? 0xfbbf24 : TIER_COLORS[req.animal.tier]);
    this.events.emit('mutation:roarSfx', {
      tier: req.animal.tier,
      isApex: req.isApex,
    });
    this.bannerEl.classList.add('is-visible');
  }

  private finish(): void {
    this.active = false;
    this.currentReq = null;
    this.player.setCutscenePose('none', 0);
    // Grant 1.2s post-cutscene invulnerability so enemies cannot ambush on frame 1
    this.player.grantInvulnerability(1.2);
    this.cameraRig.snapToTarget(this.player.position);

    this.flashEl.style.opacity = '0';
    this.vignetteEl.style.opacity = '0';
    this.bannerEl.classList.remove('is-visible');
    this.overlayEl.classList.remove('is-visible');
    this.overlayEl.hidden = true;

    const cb = this.onFinishCallback;
    this.onFinishCallback = null;
    cb?.();
  }
}
