import * as THREE from 'three';
import type { DayPhase, EventBus, GraphicsMode } from '../core/EventBus';
import { TextureFactory } from '../core/TextureFactory';
import { SkyDome } from '../world/SkyDome';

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
  private noEnvCompensation = false;
  private weatherFogMult = 1.0;
  private weatherSunDim = 1.0;
  private weatherStormFactor = 0.0;
  private lightningFlash = 0;
  private eternalNightLocked = false;
  private primeShowdownActive = false;
  private primeBlend = 0;
  private worldTier = 1;

  private readonly tmpSky = new THREE.Color();
  private readonly tmpZenith = new THREE.Color();
  private readonly tmpMidSky = new THREE.Color();
  private readonly tmpSun = new THREE.Color();
  private readonly tmpHemiSky = new THREE.Color();
  private readonly tmpHemiGround = new THREE.Color();
  private readonly tmpSunDir = new THREE.Vector3(0.45, 0.72, 0.52).normalize();
  private readonly primeSkyColor = new THREE.Color(0x3a0f1d);
  private readonly primeSunColor = new THREE.Color(0xff5252);
  private readonly primeHemiSky = new THREE.Color(0x6e1f33);
  private readonly wtTintSky = new THREE.Color(0x522546);
  private readonly stormHorizonColor = new THREE.Color(0x5a6b7c);
  private readonly stormZenithColor = new THREE.Color(0x2d3a49);
  private readonly lightOffset = new THREE.Vector3(28, 46, 22);
  private readonly lastAnchorPos = new THREE.Vector3();

  private readonly skyDome: SkyDome;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sunLight: THREE.DirectionalLight,
    private readonly hemiLight: THREE.HemisphereLight,
    private readonly events: EventBus,
  ) {
    this.skyDome = new SkyDome(this.scene);
    this.applyLighting(0);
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

  /** Boosts HemisphereLight cleanly when PMREM scene.environment is disabled on Android Normal/Low. */
  setNoEnvCompensation(active: boolean): void {
    if (this.noEnvCompensation === active) return;
    this.noEnvCompensation = active;
    this.applyLighting();
  }

  setGraphicsMode(mode: GraphicsMode): void {
    this.skyDome.setGraphicsMode(mode);
  }

  /** Copies live sun direction, sun color & horizon sky color for Fresnel water shaders. */
  getSkyLighting(
    outSunDir: THREE.Vector3,
    outSunColor: THREE.Color,
    outHorizonColor: THREE.Color,
  ): void {
    outSunDir.copy(this.tmpSunDir);
    outSunColor.copy(this.tmpSun);
    outHorizonColor.copy(this.tmpSky);
  }

  /** Receives smooth fog, cloud dimming, lightning flash, and storm factor from WeatherSystem. */
  setWeatherLighting(
    fogMultiplier: number,
    sunDimFactor: number,
    lightningFlash: number,
    stormFactor = 0,
  ): void {
    this.weatherFogMult = Math.max(0.6, Math.min(3.5, fogMultiplier));
    this.weatherSunDim = Math.max(0.35, Math.min(1.0, sunDimFactor));
    this.lightningFlash = Math.max(0, Math.min(1.0, lightningFlash));
    this.weatherStormFactor = Math.max(0, Math.min(1.0, stormFactor));
  }

  /** Locks the clock to deep night for Daily Challenge "Malam Abadi". */
  setEternalNight(locked: boolean): void {
    this.eternalNightLocked = locked;
    if (locked) {
      this.timeOfDay = 0.9;
      this.applyLighting(0);
      this.checkPhaseChange(true);
    }
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    this.lastAnchorPos.copy(playerPos);
    if (this.eternalNightLocked) {
      this.timeOfDay = 0.9;
    } else {
      this.timeOfDay = (this.timeOfDay + dt / FULL_DAY_SECONDS) % 1;
    }
    const targetBlend = this.primeShowdownActive ? 1 : 0;
    this.primeBlend += (targetBlend - this.primeBlend) * (1 - Math.exp(-2.2 * dt));
    this.applyLighting(dt);
    this.checkPhaseChange(false);
  }

  dispose(): void {
    this.skyDome.dispose();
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

  private applyLighting(dt = 0): void {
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

    if (this.weatherStormFactor > 0.01) {
      this.tmpSky.lerp(this.stormHorizonColor, this.weatherStormFactor * 0.58);
    }
    if (this.lightningFlash > 0.02) {
      this.tmpSky.lerp(new THREE.Color(0xd8f1ff), this.lightningFlash * 0.55);
    }

    // Arc directional light across the sky FIRST so SkyDome solar disc & shadows stay 100% synced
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
    this.tmpSunDir.copy(this.lightOffset).normalize();

    // Derive Rayleigh zenith & mid-atmosphere hues matching the live horizon fog color
    this.tmpZenith
      .copy(this.tmpHemiSky)
      .multiplyScalar(starAlpha > 0.5 ? 0.55 : 0.72)
      .lerp(this.stormZenithColor, this.weatherStormFactor * 0.68);
    this.tmpMidSky.copy(this.tmpSky).lerp(this.tmpZenith, 0.45);

    this.skyDome.update(dt, this.lastAnchorPos, {
      zenithColor: this.tmpZenith,
      midColor: this.tmpMidSky,
      horizonColor: this.tmpSky,
      sunDir: this.tmpSunDir,
      sunColor: this.tmpSun,
      nightFactor: starAlpha,
      stormFactor: this.weatherStormFactor,
    });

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
    this.hemiLight.intensity = this.noEnvCompensation ? hemiInt * 1.38 : hemiInt;

    // Sync global creature Rim Lighting with Sun/Moon tint & intensity
    TextureFactory.getInstance().setRimLightFromSky(
      this.tmpSun,
      (1.0 - starAlpha * 0.45) * (0.7 + 0.3 * this.weatherSunDim),
    );

    // Modulate procedural PMREM environment reflections naturally across day (~0.45) and night (~0.16)
    const baseEnv = 0.45 - starAlpha * 0.29 - this.primeBlend * 0.08;
    this.scene.environmentIntensity = Math.max(0.08, baseEnv * this.envIntensityScale);
  }
}
