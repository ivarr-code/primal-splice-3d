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
    // Midnight (0.00) — crisp moonlit shadows with deep indigo bounce
    t: 0.0,
    sky: new THREE.Color(0x0b152a),
    sun: new THREE.Color(0x88b2ff),
    hemiSky: new THREE.Color(0x233866),
    hemiGround: new THREE.Color(0x0f1621),
    sunIntensity: 0.66,
    hemiIntensity: 0.34,
    fogDensity: 0.0039,
    starAlpha: 0.95,
  },
  {
    // Dawn pink-violet (0.12) — long soft amber shadows
    t: 0.12,
    sky: new THREE.Color(0xc98ca7),
    sun: new THREE.Color(0xffb485),
    hemiSky: new THREE.Color(0xdcb0c4),
    hemiGround: new THREE.Color(0x3f3a42),
    sunIntensity: 1.32,
    hemiIntensity: 0.56,
    fogDensity: 0.0033,
    starAlpha: 0.15,
  },
  {
    // Morning bright blue (0.24) — rich sunlit contrast & grounded shadows
    t: 0.24,
    sky: new THREE.Color(0x93d4ee),
    sun: new THREE.Color(0xfff3d4),
    hemiSky: new THREE.Color(0xbce6ff),
    hemiGround: new THREE.Color(0x4b5a3c),
    sunIntensity: 1.92,
    hemiIntensity: 0.66,
    fogDensity: 0.0028,
    starAlpha: 0.0,
  },
  {
    // High noon / afternoon (0.48)
    t: 0.48,
    sky: new THREE.Color(0x84ccf0),
    sun: new THREE.Color(0xfff8e6),
    hemiSky: new THREE.Color(0xc9ecff),
    hemiGround: new THREE.Color(0x526341),
    sunIntensity: 2.02,
    hemiIntensity: 0.72,
    fogDensity: 0.0026,
    starAlpha: 0.0,
  },
  {
    // Golden sunset / Dusk (0.64) — dramatic long warm shadows
    t: 0.64,
    sky: new THREE.Color(0xdc824f),
    sun: new THREE.Color(0xff8f47),
    hemiSky: new THREE.Color(0xf5b182),
    hemiGround: new THREE.Color(0x453028),
    sunIntensity: 1.52,
    hemiIntensity: 0.52,
    fogDensity: 0.0033,
    starAlpha: 0.12,
  },
  {
    // Twilight transition into night (0.74)
    t: 0.74,
    sky: new THREE.Color(0x1f274c),
    sun: new THREE.Color(0x829ee8),
    hemiSky: new THREE.Color(0x31406b),
    hemiGround: new THREE.Color(0x171b29),
    sunIntensity: 0.74,
    hemiIntensity: 0.38,
    fogDensity: 0.0038,
    starAlpha: 0.75,
  },
  {
    // Deep night (0.86)
    t: 0.86,
    sky: new THREE.Color(0x0b152a),
    sun: new THREE.Color(0x88b2ff),
    hemiSky: new THREE.Color(0x233866),
    hemiGround: new THREE.Color(0x0f1621),
    sunIntensity: 0.66,
    hemiIntensity: 0.34,
    fogDensity: 0.0039,
    starAlpha: 0.95,
  },
  {
    // Wrap to midnight (1.00)
    t: 1.0,
    sky: new THREE.Color(0x0b152a),
    sun: new THREE.Color(0x88b2ff),
    hemiSky: new THREE.Color(0x233866),
    hemiGround: new THREE.Color(0x0f1621),
    sunIntensity: 0.66,
    hemiIntensity: 0.34,
    fogDensity: 0.0039,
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
  private envIntensityScale = 1.0;
  private weatherFogMult = 1.0;
  private weatherSunDim = 1.0;
  private lightningFlash = 0;
  private eternalNightLocked = false;
  private primeShowdownActive = false;
  private primeBlend = 0;
  private worldTier = 1;

  private readonly tmpSky = new THREE.Color();
  private readonly tmpSun = new THREE.Color();
  private readonly tmpHemiSky = new THREE.Color();
  private readonly tmpHemiGround = new THREE.Color();
  private readonly primeSkyColor = new THREE.Color(0x3a0f1d);
  private readonly primeSunColor = new THREE.Color(0xff5252);
  private readonly primeHemiSky = new THREE.Color(0x6e1f33);
  private readonly wtTintSky = new THREE.Color(0x522546);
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
      const r = 640;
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

  setPrimeShowdown(active: boolean): void {
    this.primeShowdownActive = active;
  }

  setWorldTier(worldTier: number): void {
    this.worldTier = Math.max(1, Math.floor(worldTier));
    this.applyLighting();
  }

  /** Scales procedural PMREM environment reflection intensity for High / Normal / Low presets. */
  setEnvironmentScale(scale: number): void {
    this.envIntensityScale = Math.max(0.15, Math.min(1.2, scale));
    this.applyLighting();
  }

  /** Receives smooth fog, cloud dimming, and lightning flash values from WeatherSystem. */
  setWeatherLighting(fogMultiplier: number, sunDimFactor: number, lightningFlash: number): void {
    this.weatherFogMult = Math.max(0.6, Math.min(3.5, fogMultiplier));
    this.weatherSunDim = Math.max(0.35, Math.min(1.0, sunDimFactor));
    this.lightningFlash = Math.max(0, Math.min(1.0, lightningFlash));
  }

  /** Locks the clock to deep night for Daily Challenge "Malam Abadi". */
  setEternalNight(locked: boolean): void {
    this.eternalNightLocked = locked;
    if (locked) {
      this.timeOfDay = 0.9;
      this.applyLighting();
      this.checkPhaseChange(true);
    }
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    if (this.eternalNightLocked) {
      this.timeOfDay = 0.9;
    } else {
      this.timeOfDay = (this.timeOfDay + dt / FULL_DAY_SECONDS) % 1;
    }
    const targetBlend = this.primeShowdownActive ? 1 : 0;
    this.primeBlend += (targetBlend - this.primeBlend) * (1 - Math.exp(-2.2 * dt));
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

    // Subtle dramatic atmospheric tint on World Tier II+ Endless Loop
    if (this.worldTier > 1) {
      const wtTint = Math.min(0.24, (this.worldTier - 1) * 0.08);
      this.tmpSky.lerp(this.wtTintSky, wtTint);
    }

    // Dramatic crimson-obsidian showdown sky during Prime Sovereign final battle!
    if (this.primeBlend > 0.005) {
      this.tmpSky.lerp(this.primeSkyColor, this.primeBlend * 0.85);
      this.tmpSun.lerp(this.primeSunColor, this.primeBlend * 0.72);
      this.tmpHemiSky.lerp(this.primeHemiSky, this.primeBlend * 0.75);
    }

    const sunInt =
      (prev.sunIntensity + (next.sunIntensity - prev.sunIntensity) * alpha) * this.weatherSunDim +
      this.lightningFlash * 2.2;
    const hemiInt =
      (prev.hemiIntensity + (next.hemiIntensity - prev.hemiIntensity) * alpha) *
        (0.78 + 0.22 * this.weatherSunDim) +
      this.lightningFlash * 0.9;
    const fogDensity =
      (prev.fogDensity + (next.fogDensity - prev.fogDensity) * alpha) * this.weatherFogMult;
    const starAlpha = prev.starAlpha + (next.starAlpha - prev.starAlpha) * alpha;
    this.nightIntensity = starAlpha;

    if (this.lightningFlash > 0.02) {
      this.tmpSky.lerp(new THREE.Color(0xd8f1ff), this.lightningFlash * 0.55);
    }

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

    // Modulate procedural PMREM environment reflections naturally across day (~0.45) and night (~0.16)
    const baseEnv = 0.45 - starAlpha * 0.29 - this.primeBlend * 0.08;
    this.scene.environmentIntensity = Math.max(0.08, baseEnv * this.envIntensityScale);

    // Star dome visibility & gentle opacity
    this.starPoints.visible = starAlpha > 0.03;
    if (this.starPoints.visible) {
      this.starMat.opacity = starAlpha * 0.9;
    }

    // Arc directional light across the sky with generous distance so ±52 shadow frustum never clips tall ruins/trees
    const isDayArc = t >= 0.1 && t <= 0.72;
    if (isDayArc) {
      const dayProgress = (t - 0.1) / 0.62; // 0 (East) -> 0.5 (Zenith) -> 1 (West)
      const angle = dayProgress * Math.PI;
      const horiz = Math.cos(angle) * 68;
      const elev = 28 + Math.sin(angle) * 48;
      this.lightOffset.set(horiz, elev, 26 + Math.sin(angle) * 14);
    } else {
      const nightProgress = t > 0.72 ? (t - 0.72) / 0.38 : (t + 0.28) / 0.38;
      const angle = Math.min(1, Math.max(0, nightProgress)) * Math.PI;
      const horiz = Math.cos(angle) * 58;
      const elev = 32 + Math.sin(angle) * 34;
      this.lightOffset.set(-horiz, elev, -24);
    }
  }
}
