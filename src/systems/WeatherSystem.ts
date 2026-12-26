import * as THREE from 'three';
import { isInSnowBiome, PLAYABLE_RADIUS } from '../data/biomes';
import type { EventBus, GraphicsMode, WeatherState } from '../core/EventBus';
import type { EntityManager } from '../entities/EntityManager';
import { getHeight } from '../world/TerrainHeight';

const MAX_WEATHER_PARTICLES = 450;
const VOLUME_HALF_XZ = 24;
const VOLUME_HEIGHT = 22;
const LIGHTNING_TELEGRAPH_SEC = 1.1;
const LIGHTNING_RADIUS = 4.2;

export interface WeatherLightingFrame {
  readonly fogMultiplier: number;
  readonly sunDimFactor: number;
  readonly lightningFlash: number;
  readonly wetness: number;
}

/**
 * Dynamic Weather System for Primal Splice:
 * - Cycles smoothly across CLEAR -> FOG -> STORM (~2–3 minute phases)
 * - Adaptive pooled THREE.Points rain/blizzard particles scaled by GraphicsMode (520 / 280 / 120)
 * - Automatically switches from slanted rain to swirling white blizzard snow inside the Snow sector
 * - Telegraphed vertical lightning strikes during STORM harming both player & wildlife/Rivals
 */
export class WeatherSystem {
  private weather: WeatherState = 'clear';
  private phaseTimer = 115; // Start clear so player enjoys crisp visibility first
  private lockedStorm = false;
  private extremeLightning = false;
  private inSnowBiome = false;
  private lastEmittedInSnow = false;

  private activeParticleCap = 160;
  private fogMultCur = 1.0;
  private sunDimCur = 1.0;
  private wetnessCur = 0.0;
  private lightningFlash = 0.0;
  private lightningCooldown = 6.5;

  private readonly positions: Float32Array;
  private readonly speeds: Float32Array;
  private readonly driftSeeds: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.PointsMaterial;
  private readonly points: THREE.Points;

  // Brief glowing 3D lightning bolt line mesh
  private readonly boltGeo: THREE.BufferGeometry;
  private readonly boltMat: THREE.LineBasicMaterial;
  private readonly boltLine: THREE.Line;
  private boltVisibleTimer = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly entities: EntityManager,
    private readonly events: EventBus,
  ) {
    this.positions = new Float32Array(MAX_WEATHER_PARTICLES * 3);
    this.speeds = new Float32Array(MAX_WEATHER_PARTICLES);
    this.driftSeeds = new Float32Array(MAX_WEATHER_PARTICLES);

    for (let i = 0; i < MAX_WEATHER_PARTICLES; i++) {
      this.positions[i * 3] = (Math.random() - 0.5) * VOLUME_HALF_XZ * 2;
      this.positions[i * 3 + 1] = Math.random() * VOLUME_HEIGHT;
      this.positions[i * 3 + 2] = (Math.random() - 0.5) * VOLUME_HALF_XZ * 2;
      this.speeds[i] = 0.78 + Math.random() * 0.48;
      this.driftSeeds[i] = Math.random() * Math.PI * 2;
    }

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geo.setDrawRange(0, 0);

    this.mat = new THREE.PointsMaterial({
      color: 0xcbe8ff,
      size: 0.24,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: true,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.name = 'weather_particles';
    this.points.frustumCulled = false;
    this.scene.add(this.points);

    // Jagged 10-vertex vertical lightning bolt reused per strike (zero allocations!)
    const boltPos = new Float32Array(10 * 3);
    this.boltGeo = new THREE.BufferGeometry();
    this.boltGeo.setAttribute('position', new THREE.BufferAttribute(boltPos, 3));
    this.boltMat = new THREE.LineBasicMaterial({
      color: 0xe0f7ff,
      transparent: true,
      opacity: 0,
      fog: false,
    });
    this.boltLine = new THREE.Line(this.boltGeo, this.boltMat);
    this.boltLine.visible = false;
    this.boltLine.frustumCulled = false;
    this.scene.add(this.boltLine);
  }

  getWeather(): WeatherState {
    return this.weather;
  }

  isStorm(): boolean {
    return this.weather === 'storm';
  }

  isFog(): boolean {
    return this.weather === 'fog';
  }

  /** Adapts pooled particle density so iOS & Android maintain steady 60 FPS during storms. */
  setGraphicsMode(mode: GraphicsMode, isAndroid = false, maxCapOverride?: number): void {
    const baseCap = isAndroid
      ? mode === 'low'
        ? 36
        : 65
      : mode === 'high'
        ? 450
        : mode === 'normal'
          ? 160
          : 70;
    this.activeParticleCap =
      maxCapOverride !== undefined ? Math.min(baseCap, maxCapOverride) : baseCap;
  }

  /** Used by Daily Challenge "Badai Petir Ekstrem" modifier. */
  setExtremeStormLock(locked: boolean): void {
    this.lockedStorm = locked;
    this.extremeLightning = locked;
    if (locked) {
      this.setWeather('storm', true);
      this.lightningCooldown = 3.8;
    }
  }

  resetForNewRun(forceStorm = false): void {
    this.lockedStorm = forceStorm;
    this.extremeLightning = forceStorm;
    this.lightningFlash = 0;
    this.boltVisibleTimer = 0;
    this.boltLine.visible = false;
    this.lightningCooldown = forceStorm ? 4.2 : 7.5;
    this.phaseTimer = 115 + Math.random() * 40;
    this.setWeather(forceStorm ? 'storm' : 'clear', true);
  }

  setWeather(next: WeatherState, forceEmit = false): void {
    if (!forceEmit && next === this.weather) return;
    this.weather = next;
    this.events.emit('weather:changed', {
      weather: this.weather,
      inSnow: this.inSnowBiome,
    });
  }

  /** Returns current interpolated lighting/fog/wetness modifiers for DayNightSystem & WorldGenerator. */
  getLightingFrame(): WeatherLightingFrame {
    return {
      fogMultiplier: this.fogMultCur,
      sunDimFactor: this.sunDimCur,
      lightningFlash: this.lightningFlash,
      wetness: this.wetnessCur,
    };
  }

  update(
    dt: number,
    playerPos: THREE.Vector3,
    isPlaying: boolean,
    elapsed: number,
  ): void {
    this.inSnowBiome = isInSnowBiome(playerPos.x, playerPos.z);
    if (this.inSnowBiome !== this.lastEmittedInSnow) {
      this.lastEmittedInSnow = this.inSnowBiome;
      this.events.emit('weather:changed', {
        weather: this.weather,
        inSnow: this.inSnowBiome,
      });
    }

    // 1. Automatic weather cycling (~2–3 min per state)
    if (isPlaying && !this.lockedStorm) {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.advanceWeatherCycle();
      }
    }

    // 2. Smoothly interpolate fog density, sunlight dim, and wet terrain sheen
    const targetFogMult =
      this.weather === 'fog' ? 2.45 : this.weather === 'storm' ? 1.58 : this.inSnowBiome ? 1.18 : 1.0;
    const targetSunDim =
      this.weather === 'storm' ? 0.62 : this.weather === 'fog' ? 0.8 : 1.0;
    const targetWetness = this.weather === 'storm' && !this.inSnowBiome ? 1.0 : 0.0;

    const blend = 1 - Math.exp(-1.1 * dt);
    this.fogMultCur += (targetFogMult - this.fogMultCur) * blend;
    this.sunDimCur += (targetSunDim - this.sunDimCur) * blend;
    this.wetnessCur += (targetWetness - this.wetnessCur) * blend;

    // 3. Decay lightning flash & bolt visibility
    if (this.lightningFlash > 0) {
      this.lightningFlash = Math.max(0, this.lightningFlash - dt * 3.8);
    }
    if (this.boltVisibleTimer > 0) {
      this.boltVisibleTimer = Math.max(0, this.boltVisibleTimer - dt);
      this.boltMat.opacity = Math.min(1, this.boltVisibleTimer / 0.16);
      if (this.boltVisibleTimer <= 0) {
        this.boltLine.visible = false;
      }
    }

    // 4. Telegraphed lightning strikes during STORM
    if (isPlaying && this.weather === 'storm') {
      this.lightningCooldown -= dt;
      if (this.lightningCooldown <= 0) {
        this.lightningCooldown = this.extremeLightning
          ? 4.2 + Math.random() * 1.9
          : 7.0 + Math.random() * 3.2;
        this.scheduleLightningStrike(playerPos);
      }
    }

    // 5. Update pooled rain / blizzard / light snow particles around player (zero allocations!)
    const showSnowFlurries = this.inSnowBiome;
    const isStorm = this.weather === 'storm';
    const wantParticles = isStorm || showSnowFlurries;

    if (!wantParticles) {
      if (this.points.visible) {
        this.mat.opacity += (0 - this.mat.opacity) * (1 - Math.exp(-4.0 * dt));
        if (this.mat.opacity < 0.015) {
          this.mat.opacity = 0;
          this.points.visible = false;
          this.geo.setDrawRange(0, 0);
        }
      }
      return;
    }

    this.points.visible = true;
    const targetCount = isStorm
      ? this.activeParticleCap
      : Math.max(28, Math.round(this.activeParticleCap * 0.35));
    this.geo.setDrawRange(0, targetCount);

    const isSnowParticle = showSnowFlurries;
    const targetOpacity = isStorm ? (isSnowParticle ? 0.85 : 0.62) : 0.52;
    this.mat.opacity += (targetOpacity - this.mat.opacity) * (1 - Math.exp(-3.0 * dt));
    this.mat.size = isSnowParticle ? (isStorm ? 0.36 : 0.28) : 0.22;
    this.mat.color.setHex(isSnowParticle ? 0xf4fbff : 0xa5d8ff);

    const fallSpeed = isSnowParticle ? (isStorm ? 9.5 : 3.6) : 26.0;
    const windX = isSnowParticle ? (isStorm ? 8.5 : 1.6) : 5.8;
    const windZ = isSnowParticle ? (isStorm ? 5.2 : 1.0) : 2.6;

    const minX = playerPos.x - VOLUME_HALF_XZ;
    const maxX = playerPos.x + VOLUME_HALF_XZ;
    const minZ = playerPos.z - VOLUME_HALF_XZ;
    const maxZ = playerPos.z + VOLUME_HALF_XZ;
    const minY = playerPos.y - 2.0;
    const maxY = playerPos.y + VOLUME_HEIGHT;
    const spanXZ = VOLUME_HALF_XZ * 2;

    const posAttr = this.geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < targetCount; i++) {
      const i3 = i * 3;
      const spd = this.speeds[i];
      const seed = this.driftSeeds[i];

      let x = this.positions[i3] + windX * spd * dt;
      let y = this.positions[i3 + 1] - fallSpeed * spd * dt;
      let z = this.positions[i3 + 2] + windZ * spd * dt;

      if (isSnowParticle) {
        x += Math.sin(elapsed * 2.4 + seed) * 1.4 * dt;
        z += Math.cos(elapsed * 2.1 + seed * 1.3) * 1.4 * dt;
      }

      if (y < minY) {
        y = maxY - Math.random() * 2.5;
        x = minX + Math.random() * spanXZ;
        z = minZ + Math.random() * spanXZ;
      } else {
        if (x < minX) x += spanXZ;
        else if (x > maxX) x -= spanXZ;
        if (z < minZ) z += spanXZ;
        else if (z > maxZ) z -= spanXZ;
      }

      this.positions[i3] = x;
      this.positions[i3 + 1] = y;
      this.positions[i3 + 2] = z;
    }
    posAttr.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.points);
    this.scene.remove(this.boltLine);
    this.geo.dispose();
    this.mat.dispose();
    this.boltGeo.dispose();
    this.boltMat.dispose();
  }

  private advanceWeatherCycle(): void {
    let next: WeatherState = 'clear';
    if (this.weather === 'clear') {
      next = Math.random() < 0.5 ? 'fog' : 'storm';
    } else if (this.weather === 'fog') {
      next = Math.random() < 0.58 ? 'storm' : 'clear';
    } else {
      next = 'clear';
    }
    this.phaseTimer = next === 'clear' ? 130 + Math.random() * 45 : 110 + Math.random() * 40;
    this.setWeather(next);

    const toastMap: Record<WeatherState, { msg: string; col: string }> = {
      clear: { msg: '☀ Cuaca kembali cerah.', col: '#fde047' },
      fog: { msg: '🌫 Kabut tebal menyelimuti pulau (Deteksi musuh -18%)', col: '#cbd5e1' },
      storm: {
        msg: this.inSnowBiome
          ? '❄ Badai salju ekstrem! Cari Api Unggun atau DNA Kutub!'
          : '⛈ Badai petir datang! Waspadai lingkaran petir di tanah!',
        col: '#38bdf8',
      },
    };
    this.events.emit('hud:toast', {
      message: toastMap[next].msg,
      accentColor: toastMap[next].col,
    });
  }

  private scheduleLightningStrike(playerPos: THREE.Vector3): void {
    const angle = Math.random() * Math.PI * 2;
    const dist = 10 + Math.random() * 18;
    let tx = playerPos.x + Math.cos(angle) * dist;
    let tz = playerPos.z + Math.sin(angle) * dist;
    const r = Math.hypot(tx, tz);
    if (r > PLAYABLE_RADIUS - 8) {
      tx = (tx / r) * (PLAYABLE_RADIUS - 8);
      tz = (tz / r) * (PLAYABLE_RADIUS - 8);
    }

    this.entities.spawnAoeTelegraph(tx, tz, LIGHTNING_RADIUS, LIGHTNING_TELEGRAPH_SEC, 0x38bdf8, () => {
      this.triggerBoltVisual(tx, tz);
      this.lightningFlash = 1.0;
      this.entities.spawnImpactParticles(
        { x: tx, y: getHeight(tx, tz) + 0.5, z: tz },
        0x7dd3fc,
        18,
        8.5,
      );
      this.events.emit('weather:lightningStrike', {
        x: tx,
        z: tz,
        radius: LIGHTNING_RADIUS,
      });
    });
  }

  private triggerBoltVisual(x: number, z: number): void {
    const groundY = getHeight(x, z);
    const topY = groundY + 42;
    const posAttr = this.boltGeo.getAttribute('position') as THREE.BufferAttribute;
    const segments = posAttr.count - 1;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const jitter = i === 0 || i === segments ? 0 : 1.35 * (1 - Math.abs(t - 0.5));
      posAttr.setXYZ(
        i,
        x + (Math.random() - 0.5) * jitter * 2,
        groundY + t * (topY - groundY),
        z + (Math.random() - 0.5) * jitter * 2,
      );
    }
    posAttr.needsUpdate = true;
    this.boltMat.opacity = 1;
    this.boltLine.visible = true;
    this.boltVisibleTimer = 0.24;
  }
}
