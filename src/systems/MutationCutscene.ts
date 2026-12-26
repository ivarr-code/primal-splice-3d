import * as THREE from 'three';
import {
  BODY_ZONE_LABELS,
  hexToCss,
  POSTURE_LABELS,
  TIER_COLORS,
  type AnimalData,
  type BeastPosture,
  type BodyZone,
} from '../data/animals';
import type { CutsceneMode, EventBus } from '../core/EventBus';
import type { Player } from '../entities/Player';
import { getHeight } from '../world/TerrainHeight';
import type { CameraRig } from './CameraRig';
import type { ChimeraRigBuilder } from './ChimeraRigBuilder';
import type { VfxSystem } from './VfxSystem';

export interface CutsceneRequest {
  readonly zone: BodyZone;
  readonly animal: AnimalData;
  readonly level: 1 | 2 | 3;
  readonly isApex: boolean;
  readonly isOptimal: boolean;
  readonly isPurge: boolean;
  readonly isUpgrade: boolean;
  readonly targetPosture: BeastPosture;
  readonly onPrepareMorph: () => void;
  readonly onMorphProgress: (progress: number) => void;
  readonly onTransformPeak: () => void;
}

interface CutsceneTimings {
  phaseAEnd: number; // Agony & tissue rejection crimson flush
  phaseBEnd: number; // Progressive organ eruption & growth (morphProgress 0 -> 1)
  phaseCEnd: number; // Stabilization, hero pullback & species roar
  returnEnd: number; // Smooth glide back to behind-the-back TPS camera
  crackInterval: number;
}

const TIMINGS_FULL: CutsceneTimings = {
  phaseAEnd: 1.1,
  phaseBEnd: 3.2,
  phaseCEnd: 3.95,
  returnEnd: 4.3,
  crackInterval: 0.45,
};

const TIMINGS_FAST: CutsceneTimings = {
  phaseAEnd: 0.48,
  phaseBEnd: 1.45,
  phaseCEnd: 1.82,
  returnEnd: 2.02,
  crackInterval: 0.28,
};

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Orchestrates the Phase 17 Visceral, Painful Progressive Transformation Cutscene (~4.3s full / ~2.0s fast):
 * - Dynamic close-up camera targeting the exact chosen BodyZone (`head`, `arms`, `legs`, `torso`, `back_tail` 3/4 rear)
 * - Phase A (0.0–1.1s): Agony convulsions, crimson tissue flush, pulsing dark-red vignette, heartbeat/strain SFX
 * - Phase B (1.1–3.2s): Progressive non-instant organ morph (`0 -> 1`), bone-crack jolts every ~0.45s, pooled crimson blood & bio-steam bursts
 * - Phase C (3.2–4.3s): Hero stabilization, authentic species roar via AnimalAudioSystem, cinematic zone banner, smooth TPS return + 1.5s invuln
 */
export class MutationCutscene {
  private readonly overlayEl: HTMLElement;
  private readonly vignetteEl: HTMLElement;
  private readonly flashEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly phaseLabelEl: HTMLElement;
  private readonly skipBtnEl: HTMLButtonElement;

  private active = false;
  private mode: CutsceneMode = 'full';
  private timings: CutsceneTimings = TIMINGS_FULL;
  private elapsed = 0;
  private currentReq: CutsceneRequest | null = null;
  private agonySfxPlayed = false;
  private morphPrepared = false;
  private transformFinalized = false;
  private legStompTriggered = false;
  private crackAccum = 0;
  private joltTimer = 0;

  private readonly startCamPos = new THREE.Vector3();
  private readonly startLookAt = new THREE.Vector3();
  private readonly closeCamPos = new THREE.Vector3();
  private readonly closeLookAt = new THREE.Vector3();
  private readonly heroCamPos = new THREE.Vector3();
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
    private readonly rigBuilder: ChimeraRigBuilder,
    private readonly vfx: VfxSystem,
    private readonly events: EventBus,
  ) {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'cutscene-overlay';
    this.overlayEl.hidden = true;

    const topBar = document.createElement('div');
    topBar.className = 'cutscene-bar cutscene-bar--top';

    this.phaseLabelEl = document.createElement('span');
    this.phaseLabelEl.className = 'cutscene-phase-tag';
    topBar.appendChild(this.phaseLabelEl);

    const bottomBar = document.createElement('div');
    bottomBar.className = 'cutscene-bar cutscene-bar--bottom';

    this.skipBtnEl = document.createElement('button');
    this.skipBtnEl.type = 'button';
    this.skipBtnEl.className = 'cutscene-skip-btn';
    this.skipBtnEl.textContent = 'Lewati';
    this.skipBtnEl.addEventListener('click', () => this.skip());
    bottomBar.appendChild(this.skipBtnEl);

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
    if (this.active) {
      this.finish();
    }

    this.active = true;
    this.player.cancelDodgeAndResetPose();
    this.timings = this.mode === 'fast' ? TIMINGS_FAST : TIMINGS_FULL;
    this.elapsed = 0;
    this.currentReq = req;
    this.agonySfxPlayed = false;
    this.morphPrepared = false;
    this.transformFinalized = false;
    this.legStompTriggered = false;
    this.crackAccum = 0;
    this.joltTimer = 0;
    this.onFinishCallback = onFinish;

    if (document.pointerLockElement) {
      document.exitPointerLock?.();
    }

    // Start smoothly from wherever the Full-Body Showcase camera currently sits
    this.startCamPos.copy(this.cameraRig.camera.position);
    this.startLookAt.set(
      this.player.position.x,
      this.player.position.y + 1.05 * Math.max(1, this.player.visualScale),
      this.player.position.z,
    );

    this.computeZoneCameraTargets(req.zone);

    const accentHex = req.isApex
      ? '#fbbf24'
      : req.isOptimal
        ? '#fbbf24'
        : hexToCss(TIER_COLORS[req.animal.tier]);
    const zoneNameUpper = BODY_ZONE_LABELS[req.zone].toUpperCase();
    const affinityTag = req.isOptimal ? '★ OPTIMAL' : 'ADAPTIF';
    const apexTag = req.isApex ? ' ⚡APEX' : '';
    const lvTag = `Lv.${req.level}`;
    const actionLabel = req.isUpgrade
      ? `${zoneNameUpper} DITINGKATKAN`
      : `${zoneNameUpper} BERMUTASI`;

    this.phaseLabelEl.textContent = `TRANSFORMASI ${zoneNameUpper} — ${req.animal.name.toUpperCase()}`;
    this.bannerEl.style.borderColor = accentHex;
    this.bannerEl.innerHTML = `
      <div class="cutscene-banner-top">
        <span class="cutscene-action-tag">${actionLabel}</span>
        <span class="cutscene-tier-pill" style="background:${accentHex}">${affinityTag} • ${lvTag}${apexTag}</span>
      </div>
      <div class="cutscene-species-name">${req.animal.name}</div>
      <div class="cutscene-posture-pill">POSTUR: <strong>${POSTURE_LABELS[req.targetPosture]}</strong></div>
    `;
    this.bannerEl.classList.remove('is-visible');
    this.flashEl.style.opacity = '0';
    this.flashEl.style.background = `radial-gradient(circle, rgba(255,220,220,0.85) 0%, rgba(168,16,16,0.55) 75%)`;
    this.vignetteEl.style.opacity = '0.35';
    this.overlayEl.hidden = false;
    this.overlayEl.classList.add('is-visible');
  }

  skip(): void {
    if (!this.active) return;
    this.ensureFinalized();
    this.finish();
  }

  update(dt: number): void {
    if (!this.active || !this.currentReq) return;

    this.elapsed += dt;
    this.joltTimer = Math.max(0, this.joltTimer - dt);
    const { phaseAEnd, phaseBEnd, phaseCEnd, returnEnd, crackInterval } = this.timings;
    const req = this.currentReq;

    if (this.elapsed < phaseAEnd) {
      // =========================================================================
      // PHASE A — AGONY & TISSUE REJECTION (0.0s – 1.1s)
      // =========================================================================
      if (!this.agonySfxPlayed) {
        this.agonySfxPlayed = true;
        this.events.emit('mutation:agonySfx', { fast: this.mode === 'fast' });
      }
      const t = smoothstep01(this.elapsed / Math.max(0.05, phaseAEnd));
      this.tmpCamPos.lerpVectors(this.startCamPos, this.closeCamPos, t);
      this.tmpLookAt.lerpVectors(this.startLookAt, this.closeLookAt, t);

      // Rising camera pain tremor
      const shake = 0.02 + t * 0.065;
      this.tmpCamPos.x += Math.sin(this.elapsed * 58) * shake;
      this.tmpCamPos.y += Math.cos(this.elapsed * 51) * shake * 0.7;

      // Dark crimson throbbing vignette
      const vig = 0.35 + t * 0.45 + Math.sin(this.elapsed * 14) * 0.14;
      this.vignetteEl.style.opacity = Math.min(0.95, vig).toFixed(2);

      this.player.setCutscenePose('agony', 0.35 + t * 0.65, req.zone);
      this.player.updateCutsceneAnimation(dt, true);
      this.rigBuilder.applyCrimsonPainFlush(this.player.getRig(), req.zone, t);
    } else if (this.elapsed < phaseBEnd) {
      // =========================================================================
      // PHASE B — VISCERAL ERUPTION & PROGRESSIVE ORGAN GROWTH (1.1s – 3.2s)
      // =========================================================================
      if (!this.morphPrepared) {
        this.morphPrepared = true;
        req.onPrepareMorph();
        this.triggerEruptionPulse(req, 0.9);
        this.crackAccum = 0;
      }

      const spanB = Math.max(0.05, phaseBEnd - phaseAEnd);
      const morphProgress = Math.max(0, Math.min(1, (this.elapsed - phaseAEnd) / spanB));

      // Periodic bone-crack & blood-spray jolts every ~0.45s
      this.crackAccum += dt;
      if (this.crackAccum >= crackInterval) {
        this.crackAccum -= crackInterval;
        this.triggerEruptionPulse(req, 0.72 + morphProgress * 0.45);
      }

      // Legs stomp impact right at 0.85!
      if (req.zone === 'legs' && morphProgress >= 0.85 && !this.legStompTriggered) {
        this.legStompTriggered = true;
        this.joltTimer = 0.25;
        this.vfx.spawnDustRing(
          this.player.position.x,
          this.player.position.y,
          this.player.position.z,
          2.6,
          0xc8a97e,
          18,
        );
        this.events.emit('mutation:crackSfx', { intensity: 1.15 });
      }

      // Slow subtle push-in during growth + strong trauma jolt on crack pulses
      const joltAmp = this.joltTimer > 0 ? (this.joltTimer / 0.22) * 0.16 : 0;
      const baseShake = 0.045 + morphProgress * 0.04 + joltAmp;
      this.tmpCamPos.copy(this.closeCamPos).lerp(this.closeLookAt, 0.06 * morphProgress);
      this.tmpCamPos.x += Math.sin(this.elapsed * 68) * baseShake;
      this.tmpCamPos.y += Math.cos(this.elapsed * 61) * baseShake * 0.75;
      this.tmpLookAt.copy(this.closeLookAt);

      const vig = 0.78 + Math.sin(this.elapsed * 18) * 0.16;
      this.vignetteEl.style.opacity = Math.min(0.96, vig).toFixed(2);
      this.flashEl.style.opacity = (joltAmp * 1.45).toFixed(2);

      this.player.setCutscenePose('agony', 1.0 - morphProgress * 0.25, req.zone);
      this.player.updateCutsceneAnimation(dt, true);
      req.onMorphProgress(morphProgress);
    } else if (this.elapsed < phaseCEnd) {
      // =========================================================================
      // PHASE C — STABILIZATION, HERO PULLBACK & SPECIES ROAR (3.2s – 3.95s)
      // =========================================================================
      this.ensureFinalized();

      const spanC = Math.max(0.05, phaseCEnd - phaseBEnd);
      const t = (this.elapsed - phaseBEnd) / spanC;
      const ease = smoothstep01(t);

      this.tmpCamPos.lerpVectors(this.closeCamPos, this.heroCamPos, ease);
      this.tmpLookAt.lerpVectors(this.closeLookAt, this.heroLookAt, ease);

      const impactShake = Math.max(0, 1 - t * 3.2) * 0.14;
      this.tmpCamPos.x += Math.sin(this.elapsed * 64) * impactShake;
      this.tmpCamPos.y += Math.cos(this.elapsed * 56) * impactShake;

      this.flashEl.style.opacity = (Math.max(0, 1 - t * 4.2) * 0.55).toFixed(2);
      this.vignetteEl.style.opacity = ((1 - ease) * 0.48).toFixed(2);

      this.player.setCutscenePose('roar', 1 - t * 0.18, req.zone);
      this.player.updateCutsceneAnimation(dt, false);
    } else if (this.elapsed < returnEnd) {
      // =========================================================================
      // RETURN GLIDE TO BEHIND-THE-BACK TPS CAMERA (3.95s – 4.3s)
      // =========================================================================
      this.ensureFinalized();
      const spanR = Math.max(0.05, returnEnd - phaseCEnd);
      const t = smoothstep01((this.elapsed - phaseCEnd) / spanR);

      this.cameraRig.getDesiredPose(this.player.position, this.endCamPos, this.endLookAt);
      this.tmpCamPos.lerpVectors(this.heroCamPos, this.endCamPos, t);
      this.tmpLookAt.lerpVectors(this.heroLookAt, this.endLookAt, t);
      this.player.setCutscenePose('none', 0);
      this.flashEl.style.opacity = '0';
      this.vignetteEl.style.opacity = '0';
      if (t > 0.35) {
        this.bannerEl.classList.remove('is-visible');
      }
      this.player.updateCutsceneAnimation(dt, false);
    } else {
      this.finish();
      return;
    }

    this.cameraRig.camera.position.copy(this.tmpCamPos);
    this.cameraRig.camera.lookAt(this.tmpLookAt);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.overlayEl.remove();
  }

  private computeZoneCameraTargets(zone: BodyZone): void {
    const scale = Math.max(1.0, this.player.visualScale);
    const yaw = this.player.facingYaw;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const px = this.player.position.x;
    const py = this.player.position.y;
    const pz = this.player.position.z;

    let camX = px;
    let camY = py + 1.2 * scale;
    let camZ = pz;
    let lookY = py + 1.1 * scale;

    switch (zone) {
      case 'head': {
        const d = 2.05 * scale;
        camX = px + fwdX * d + rightX * 0.62 * scale;
        camZ = pz + fwdZ * d + rightZ * 0.62 * scale;
        lookY = py + 1.54 * scale;
        camY = py + 1.62 * scale;
        break;
      }
      case 'arms': {
        const d = 2.38 * scale;
        camX = px + fwdX * d + rightX * 0.36 * scale;
        camZ = pz + fwdZ * d + rightZ * 0.36 * scale;
        lookY = py + 0.94 * scale;
        camY = py + 0.88 * scale;
        break;
      }
      case 'legs': {
        const d = 2.48 * scale;
        camX = px + fwdX * d + rightX * 0.45 * scale;
        camZ = pz + fwdZ * d + rightZ * 0.45 * scale;
        lookY = py + 0.5 * scale;
        camY = py + 0.56 * scale;
        break;
      }
      case 'torso': {
        const d = 2.32 * scale;
        camX = px + fwdX * d - rightX * 0.55 * scale;
        camZ = pz + fwdZ * d - rightZ * 0.55 * scale;
        lookY = py + 1.12 * scale;
        camY = py + 1.22 * scale;
        break;
      }
      case 'back_tail': {
        // Dramatic 3/4 rear-side orbit so shoulder blades, unfolding wings, shell or tail are 100% visible!
        const rearAngle = yaw + 2.38;
        const d = 2.95 * scale;
        camX = px + Math.sin(rearAngle) * d;
        camZ = pz + Math.cos(rearAngle) * d;
        lookY = py + 1.06 * scale;
        camY = py + 1.48 * scale;
        break;
      }
    }

    const groundAtClose = getHeight(camX, camZ);
    camY = Math.max(camY, groundAtClose + 0.55);
    this.closeCamPos.set(camX, camY, camZ);
    this.closeLookAt.set(px, lookY, pz);

    // Phase C Hero pullback angle (front 3/4 for frontal zones, wider rear 3/4 for back_tail)
    const heroAngle = zone === 'back_tail' ? yaw + 2.55 : yaw - 0.18;
    const heroDist = 4.65 * scale;
    const hcx = px + Math.sin(heroAngle) * heroDist;
    const hcz = pz + Math.cos(heroAngle) * heroDist;
    const heroGround = getHeight(hcx, hcz);
    const hcy = Math.max(py + 1.55 * scale, heroGround + 0.95);
    this.heroCamPos.set(hcx, hcy, hcz);
    this.heroLookAt.set(px, py + 1.08 * scale, pz);
  }

  private triggerEruptionPulse(req: CutsceneRequest, intensity: number): void {
    this.joltTimer = 0.22;
    this.events.emit('mutation:crackSfx', { intensity });

    const points = this.rigBuilder.getZoneEruptionPoints(this.player.getRig(), req.zone);
    const bioAccent = req.isApex ? 0xfbbf24 : req.animal.accentColor;
    for (const pt of points) {
      this.vfx.spawnVisceralBloodBurst(pt.x, pt.y, pt.z, points.length > 1 ? 10 : 16, bioAccent);
    }
  }

  private ensureFinalized(): void {
    if (this.transformFinalized || !this.currentReq) return;
    this.transformFinalized = true;
    const req = this.currentReq;

    req.onTransformPeak();
    this.player.triggerEvolutionGlow(req.isApex ? 0xfbbf24 : TIER_COLORS[req.animal.tier]);
    this.events.emit('mutation:roarSfx', {
      animalId: req.animal.id,
      tier: req.animal.tier,
      isApex: req.isApex,
    });
    this.bannerEl.classList.add('is-visible');
  }

  private finish(): void {
    this.active = false;
    this.currentReq = null;
    this.rigBuilder.resetMorphOverrides(this.player.getRig());
    this.player.setCutscenePose('none', 0);
    // Grant 1.5s post-cutscene invulnerability so enemies cannot ambush on frame 1
    this.player.grantInvulnerability(1.5);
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
