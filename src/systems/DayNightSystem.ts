import * as THREE from 'three';
import type { DayPhase, EventBus } from '../core/EventBus';

/** Full day-night cycle length: 3.5 minutes (210 seconds). */
export const FULL_DAY_SECONDS = 210;
export const DEFAULT_START_TIME_OF_DAY = 0.24; // Bright crisp morning

interface LightingKeyframe {
  readonly t: number;
  readonly sky: THREE.Color;
  readonly sun: THREE.Color;
  readonly hemiSky: THREE.Color;
  readonly hemiGround: THREE.Color;
  readonly sunIntensity: number;
  readonly hemiIntensity: number;
  readonly fogDensity: number;
  readonly starAlpha: number;
}

const KEYFRAMES: readonly LightingKeyframe[] = [
  {
    // Midnight (0.00)
    t: 0.0,
    sky: new THREE.Color(0x0c162b),
    sun: new THREE.Color(0x7aa4ff),
    hemiSky: new THREE.Color(0x283e6e),
    hemiGround: new THREE.Color(0x131b26),
    sunIntensity: 0.52,
    hemiIntensity: 0.44,
    fogDensity: 0.0056,
    starAlpha: 0.95,
  },
  {
    // Dawn pink-violet (0.12)
    t: 0.12,
    sky: new THREE.Color(0xc98ca7),
    sun: new THREE.Color(0xffb58a),
    hemiSky: new THREE.Color(0xe6b6c9),
    hemiGround: new THREE.Color(0x4a454d),
    sunIntensity: 1.08,
    hemiIntensity: 0.68,
    fogDensity: 0.0048,
    starAlpha: 0.15,
  },
  {
    // Morning bright blue (0.24)
    t: 0.24,
    sky: new THREE.Color(0x96d5ee),
    sun: new THREE.Color(0xfff4d9),
    hemiSky: new THREE.Color(0xcbeeff),
    hemiGround: new THREE.Color(0x5c6b47),
    sunIntensity: 1.65,
    hemiIntensity: 0.85,
    fogDensity: 0.0042,
    starAlpha: 0.0,
  },
  {
    // High noon / afternoon (0.48)
    t: 0.48,
    sky: new THREE.Color(0x88cef0),
    sun: new THREE.Color(0xfff8e6),
    hemiSky: new THREE.Color(0xd8f3ff),
    hemiGround: new THREE.Color(0x61734a),
    sunIntensity: 1.72,
    hemiIntensity: 0.9,
    fogDensity: 0.004,
    starAlpha: 0.0,
  },
  {
    // Golden sunset / Dusk (0.64)
    t: 0.64,
    sky: new THREE.Color(0xde8452),
    sun: new THREE.Color(0xff944d),
    hemiSky: new THREE.Color(0xffbd8a),
    hemiGround: new THREE.Color(0x543c33),
    sunIntensity: 1.22,
    hemiIntensity: 0.66,
    fogDensity: 0.0048,
    starAlpha: 0.12,
  },
  {
    // Twilight transition into night (0.74)
    t: 0.74,
    sky: new THREE.Color(0x20284d),
    sun: new THREE.Color(0x7c96e6),
    hemiSky: new THREE.Color(0x3a4a7a),
    hemiGround: new THREE.Color(0x1b2030),
    sunIntensity: 0.62,
    hemiIntensity: 0.48,
    fogDensity: 0.0054,
    starAlpha: 0.75,
  },
  {
    // Deep night (0.86)
    t: 0.86,
    sky: new THREE.Color(0x0c162b),
    sun: new THREE.Color(0x7aa4ff),
    hemiSky: new THREE.Color(0x283e6e),
    hemiGround: new THREE.Color(0x131b26),
    sunIntensity: 0.52,
    hemiIntensity: 0.44,
    fogDensity: 0.0056,
    starAlpha: 0.95,
  },
  {
    // Wrap to midnight (1.00)
    t: 1.0,
    sky: new THREE.Color(0x0c162b),
    sun: new THREE.Color(0x7aa4ff),
    hemiSky: new THREE.Color(0x283e6e),
    hemiGround: new THREE.Color(0x131b26),
    sunIntensity: 0.52,
    hemiIntensity: 0.44,
    fogDensity: 0.0056,
    starAlpha: 0.95,
  },
];

function computePhase(t: number): DayPhase {
  if (t >= 0.07 && t < 0.19) return 'dawn';
  if (t >= 0.19 && t < 0.57) return 'day';
  if (t >= 0.57 && t < 0.72) return 'dusk';
  return 'night';
}

/**
 * Drives the 3.5-minute dynamic Day-Night cycle:
 * - Smoothly interpolates DirectionalLight, HemisphereLight, sky background, and FogExp2
 * - Moves the sun/moon directional light arc smoothly across the sky
 * - Renders a lightweight night star dome that fades in naturally at twilight/night
 * - Emits 'time:phaseChanged' so wildlife eyes, night XP bonuses, BGM, and HUD stay synced
 */
export class DayNightSystem {
  private timeOfDay = DEFAULT_START_TIME_OF_DAY;
  private currentPhase: DayPhase = 'day';
  private nightIntensity = 0;

  private readonly tmpSky = new THREE.Color();
  private readonly tmpSun = new THREE.Color();
  private readonly tmpHemiSky = new THREE.Color();
  private readonly tmpHemiGround = new THREE.Color();
  private readonly lightOffset = new THREE.Vector3(28, 46, 22);

  private readonly starPoints: THREE.Points;
  private readonly starGeo: THREE.BufferGeometry;
  private readonly starMat: THREE.PointsMaterial;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sunLight: THREE.DirectionalLight,
    private readonly hemiLight: THREE.HemisphereLight,
    private readonly events: EventBus,
  ) {
    // Lightweight night starfield dome (180 points, 1 draw call, hidden during daytime)
    const starCount = 180;
    const positions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.18 + Math.random() * 0.8); // Upper hemisphere above horizon
      const r = 460;
      positions[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
      positions[i * 3 + 1] = Math.cos(phi) * r;
      positions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r;
    }

    this.starGeo = new THREE.BufferGeometry();
    this.starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xe2eeff,
      size: 2.6,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      fog: false,
      depthWrite: false,
    });
    this.starPoints = new THREE.Points(this.starGeo, this.starMat);
    this.starPoints.name = 'night_star_dome';
    this.starPoints.visible = false;
    this.scene.add(this.starPoints);

    this.applyLighting();
  }

  getTimeOfDay(): number {
    return this.timeOfDay;
  }

  setTimeOfDay(value: number): void {
    this.timeOfDay = ((value % 1) + 1) % 1;
    this.applyLighting();
    this.checkPhaseChange(true);
  }

  getPhase(): DayPhase {
    return this.currentPhase;
  }

  isNight(): boolean {
    return this.currentPhase === 'night';
  }

  /** Smooth [0..1] darkness factor for stars, fireflies, and subtle visuals. */
  getNightIntensity(): number {
    return this.nightIntensity;
  }

  getLightOffset(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.lightOffset);
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    this.timeOfDay = (this.timeOfDay + dt / FULL_DAY_SECONDS) % 1;
    this.applyLighting();
    this.checkPhaseChange(false);

    // Keep star dome centered around player so stars feel infinitely distant
    if (this.starPoints.visible) {
      this.starPoints.position.set(playerPos.x, 0, playerPos.z);
    }
  }

  dispose(): void {
    this.scene.remove(this.starPoints);
    this.starGeo.dispose();
    this.starMat.dispose();
  }

  private checkPhaseChange(forceEmit: boolean): void {
    const nextPhase = computePhase(this.timeOfDay);
    if (forceEmit || nextPhase !== this.currentPhase) {
      this.currentPhase = nextPhase;
      this.events.emit('time:phaseChanged', {
        phase: nextPhase,
        isNight: nextPhase === 'night',
      });
    }
  }

  private applyLighting(): void {
    const t = this.timeOfDay;

    // Locate surrounding keyframes
    let prev = KEYFRAMES[0];
    let next = KEYFRAMES[KEYFRAMES.length - 1];
    for (let i = 0; i < KEYFRAMES.length - 1; i++) {
      if (t >= KEYFRAMES[i].t && t <= KEYFRAMES[i + 1].t) {
        prev = KEYFRAMES[i];
        next = KEYFRAMES[i + 1];
        break;
      }
    }

    const span = Math.max(0.0001, next.t - prev.t);
    const rawAlpha = Math.max(0, Math.min(1, (t - prev.t) / span));
    // Smoothstep easing prevents any visible slope kink at keyframe boundaries
    const alpha = rawAlpha * rawAlpha * (3 - 2 * rawAlpha);

    this.tmpSky.copy(prev.sky).lerp(next.sky, alpha);
    this.tmpSun.copy(prev.sun).lerp(next.sun, alpha);
    this.tmpHemiSky.copy(prev.hemiSky).lerp(next.hemiSky, alpha);
    this.tmpHemiGround.copy(prev.hemiGround).lerp(next.hemiGround, alpha);

    const sunInt = prev.sunIntensity + (next.sunIntensity - prev.sunIntensity) * alpha;
    const hemiInt = prev.hemiIntensity + (next.hemiIntensity - prev.hemiIntensity) * alpha;
    const fogDensity = prev.fogDensity + (next.fogDensity - prev.fogDensity) * alpha;
    const starAlpha = prev.starAlpha + (next.starAlpha - prev.starAlpha) * alpha;
    this.nightIntensity = starAlpha;

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.tmpSky);
    }
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(this.tmpSky);
      this.scene.fog.density = fogDensity;
    }

    this.sunLight.color.copy(this.tmpSun);
    this.sunLight.intensity = sunInt;
    this.hemiLight.color.copy(this.tmpHemiSky);
    this.hemiLight.groundColor.copy(this.tmpHemiGround);
    this.hemiLight.intensity = hemiInt;

    // Star dome visibility & gentle opacity
    this.starPoints.visible = starAlpha > 0.03;
    if (this.starPoints.visible) {
      this.starMat.opacity = starAlpha * 0.9;
    }

    // Arc directional light across the sky: day sun moves East -> Overhead -> West,
    // night moon takes a high gentle arc so shadows never invert horizontally underground.
    const isDayArc = t >= 0.1 && t <= 0.72;
    if (isDayArc) {
      const dayProgress = (t - 0.1) / 0.62; // 0 (East) -> 0.5 (Zenith) -> 1 (West)
      const angle = dayProgress * Math.PI;
      const horiz = Math.cos(angle) * 52;
      const elev = 18 + Math.sin(angle) * 40;
      this.lightOffset.set(horiz, elev, 20 + Math.sin(angle) * 10);
    } else {
      const nightProgress = t > 0.72 ? (t - 0.72) / 0.38 : (t + 0.28) / 0.38;
      const angle = Math.min(1, Math.max(0, nightProgress)) * Math.PI;
      const horiz = Math.cos(angle) * 44;
      const elev = 22 + Math.sin(angle) * 28;
      this.lightOffset.set(-horiz, elev, -18);
    }
  }
}
