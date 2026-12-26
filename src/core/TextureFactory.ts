import * as THREE from 'three';
import type { GraphicsMode } from './EventBus';

export type PbrSurfaceKind =
  | 'terrain'
  | 'bark'
  | 'foliage'
  | 'stone'
  | 'fur'
  | 'tiger'
  | 'panther'
  | 'scales'
  | 'hide'
  | 'chitin'
  | 'feathers'
  | 'cloth';

export interface PbrTextureSet {
  readonly map: THREE.CanvasTexture;
  readonly bumpMap: THREE.CanvasTexture;
  readonly roughnessMap: THREE.CanvasTexture;
}

interface RegisteredMaterialEntry {
  readonly bumpMap: THREE.Texture | null;
  readonly bumpScale: number;
  readonly normalMap: THREE.Texture | null;
  readonly normalScaleX: number;
  readonly normalScaleY: number;
}

/** Deterministic tileable integer hash in [0..1). */
function tileHash(x: number, y: number, period: number, seed: number): number {
  const wx = ((x % period) + period) % period;
  const wy = ((y % period) + period) % period;
  let h = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth seamlessly tileable 2D value noise in [0..1]. */
function tileNoise(u: number, v: number, freq: number, seed: number): number {
  const x = u * freq;
  const y = v * freq;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = tileHash(x0, y0, freq, seed);
  const n10 = tileHash(x0 + 1, y0, freq, seed);
  const n01 = tileHash(x0, y0 + 1, freq, seed);
  const n11 = tileHash(x0 + 1, y0 + 1, freq, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/** Seamlessly tileable multi-octave FBM in [0..1]. */
function tileFbm(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = baseFreq;
  for (let i = 0; i < octaves; i++) {
    sum += tileNoise(u, v, freq, seed + i * 97) * amp;
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Seamlessly tileable cellular distance (Worley F1 & F2-F1 edge) for scales, stone cracks & hide. */
function tileWorley(
  u: number,
  v: number,
  cells: number,
  seed: number,
): { f1: number; edge: number } {
  const gx = u * cells;
  const gy = v * cells;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;

  let minD1 = 99;
  let minD2 = 99;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const cy = iy + oy;
      const px = ox + 0.15 + tileHash(cx, cy, cells, seed) * 0.7;
      const py = oy + 0.15 + tileHash(cx, cy, cells, seed + 53) * 0.7;
      const d = Math.hypot(px - fx, py - fy);
      if (d < minD1) {
        minD2 = minD1;
        minD1 = d;
      } else if (d < minD2) {
        minD2 = d;
      }
    }
  }
  return { f1: Math.min(1, minD1), edge: Math.min(1, minD2 - minD1) };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Procedural PBR Texture Factory singleton (albedo + bump + roughness + tileable water normal).
 * All textures are generated in-memory at 256x256–512x512, cached permanently, and support
 * instantaneous quality switching across High / Normal / Low graphics presets without reload.
 */
export class TextureFactory {
  private static instance: TextureFactory | null = null;

  private readonly sets = new Map<PbrSurfaceKind, PbrTextureSet>();
  private waterNormalCanvas: HTMLCanvasElement | null = null;
  private waterRippleCanvas: HTMLCanvasElement | null = null;
  private contactShadowTex: THREE.CanvasTexture | null = null;
  private readonly allTextures: THREE.CanvasTexture[] = [];
  private readonly registeredMaterials = new Map<THREE.MeshStandardMaterial, RegisteredMaterialEntry>();
  private readonly rimMaterials = new Set<THREE.MeshStandardMaterial>();
  private graphicsMode: GraphicsMode = 'normal';
  private isAndroidProfile = false;
  private rimShaderActive = true;

  // Global shared Rim Lighting uniforms (updated once/frame by DayNightSystem — zero per-material loops!)
  readonly rimColorUniform = { value: new THREE.Color(0xfff1d6) };
  readonly rimIntensityUniform = { value: 0.34 };
  private rimBaseIntensity = 0.34;
  private rimDayScale = 1.0;

  private constructor() {}

  static getInstance(): TextureFactory {
    if (!TextureFactory.instance) {
      TextureFactory.instance = new TextureFactory();
    }
    return TextureFactory.instance;
  }

  getGraphicsMode(): GraphicsMode {
    return this.graphicsMode;
  }

  /** Configures Android-specific shader/bump stripping BEFORE asset materials are built. */
  setAndroidProfile(isAndroid: boolean, initialMode: GraphicsMode = this.graphicsMode): void {
    this.isAndroidProfile = isAndroid;
    this.graphicsMode = initialMode;
    this.rimShaderActive = this.shouldEnableRimShader(initialMode, isAndroid);
  }

  private shouldEnableRimShader(mode: GraphicsMode, isAndroid: boolean): boolean {
    if (mode === 'low') return false;
    if (isAndroid && mode !== 'high') return false;
    return true;
  }

  private shouldEnableBumpMaps(mode: GraphicsMode, isAndroid: boolean): boolean {
    if (mode === 'low') return false;
    if (isAndroid && mode !== 'high') return false;
    return true;
  }

  getSurfaceSet(kind: PbrSurfaceKind): PbrTextureSet {
    const existing = this.sets.get(kind);
    if (existing) return existing;

    const built = this.generateSurfaceSet(kind);
    this.sets.set(kind, built);
    return built;
  }

  /**
   * Creates a seamlessly tileable tangent-space water ripple Normal Map texture
   * sharing one cached canvas so Ocean and River can scroll UV offsets independently.
   */
  createWaterNormalMap(repeatX: number, repeatY: number): THREE.CanvasTexture {
    if (!this.waterNormalCanvas) {
      this.waterNormalCanvas = this.generateWaterNormalCanvas(256);
    }
    const tex = new THREE.CanvasTexture(this.waterNormalCanvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = this.getTargetAnisotropy();
    tex.needsUpdate = true;
    this.allTextures.push(tex);
    return tex;
  }

  /**
   * Lightweight tileable diffuse ripple texture for Android Normal/Low simplified water
   * (gives crisp scrolling water ripples with zero normal-map derivative or Fresnel shader cost!).
   */
  createWaterRippleMap(repeatX: number, repeatY: number): THREE.CanvasTexture {
    if (!this.waterRippleCanvas) {
      this.waterRippleCanvas = this.generateWaterRippleCanvas(128);
    }
    const tex = new THREE.CanvasTexture(this.waterRippleCanvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 1;
    tex.needsUpdate = true;
    this.allTextures.push(tex);
    return tex;
  }

  /**
   * Registers a MeshStandardMaterial so switching to Low graphics mode cleanly
   * disables heavy bumpMaps and restores them immediately when switching back to Normal/High.
   */
  registerMaterial(
    mat: THREE.MeshStandardMaterial,
    bumpMap: THREE.Texture | null,
    bumpScale: number,
    normalMap: THREE.Texture | null = null,
    normalScale = 0.55,
  ): THREE.MeshStandardMaterial {
    this.registeredMaterials.set(mat, {
      bumpMap,
      bumpScale,
      normalMap,
      normalScaleX: normalScale,
      normalScaleY: normalScale,
    });
    this.applyPresetToMaterial(mat, this.registeredMaterials.get(mat)!);
    return mat;
  }

  unregisterMaterial(mat: THREE.MeshStandardMaterial): void {
    this.registeredMaterials.delete(mat);
  }

  /**
   * Injects lightweight Fresnel Rim Lighting into any creature MeshStandardMaterial
   * using shared global uniforms. Automatically stripped on Android Normal/Low & any Low preset
   * to keep fragment shaders lean on Adreno/Mali GPUs.
   */
  applyCreatureRimLighting(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
    this.rimMaterials.add(mat);
    this.applyRimCompileHook(mat, this.rimShaderActive);
    return mat;
  }

  private applyRimCompileHook(mat: THREE.MeshStandardMaterial, enable: boolean): void {
    if (!enable) {
      mat.customProgramCacheKey = () => 'primal_creature_plain_v1';
      mat.onBeforeCompile = () => {};
      return;
    }
    const rimColorU = this.rimColorUniform;
    const rimIntensityU = this.rimIntensityUniform;
    mat.customProgramCacheKey = () => 'primal_creature_rim_v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRimColor = rimColorU;
      shader.uniforms.uRimIntensity = rimIntensityU;
      shader.fragmentShader =
        'uniform vec3 uRimColor;\nuniform float uRimIntensity;\n' +
        shader.fragmentShader.replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
          if (uRimIntensity > 0.001) {
            vec3 rimV = normalize(vViewPosition);
            float rimFresnel = pow(1.0 - clamp(dot(normal, rimV), 0.0, 1.0), 3.0);
            float rimUp = smoothstep(-0.35, 0.78, normal.y);
            gl_FragColor.rgb += uRimColor * (rimFresnel * (0.42 + 0.58 * rimUp) * uRimIntensity);
          }`,
        );
    };
  }

  /** Syncs global creature rim light tint & strength with the live Sun/Moon cycle. */
  setRimLightFromSky(color: THREE.Color, dayScale: number): void {
    this.rimColorUniform.value.copy(color);
    this.rimDayScale = Math.max(0.25, Math.min(1.25, dayScale));
    this.rimIntensityUniform.value = this.rimBaseIntensity * this.rimDayScale;
  }

  /** Returns a single shared soft radial contact-shadow texture reused under Player & Animals. */
  getContactShadowTexture(): THREE.CanvasTexture {
    if (this.contactShadowTex) return this.contactShadowTex;
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
      g.addColorStop(0, 'rgba(6, 12, 18, 0.72)');
      g.addColorStop(0.55, 'rgba(6, 12, 18, 0.34)');
      g.addColorStop(1, 'rgba(6, 12, 18, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.contactShadowTex = tex;
    this.allTextures.push(tex);
    return tex;
  }

  /** Live-updates anisotropy, bumpMap toggles, and rim-lighting across all PBR materials. */
  setGraphicsMode(mode: GraphicsMode, isAndroid = this.isAndroidProfile): void {
    this.graphicsMode = mode;
    this.isAndroidProfile = isAndroid;
    const enableRim = this.shouldEnableRimShader(mode, isAndroid);
    this.rimBaseIntensity = enableRim ? (mode === 'high' ? 0.42 : 0.3) : 0.0;
    this.rimIntensityUniform.value = this.rimBaseIntensity * this.rimDayScale;

    if (enableRim !== this.rimShaderActive) {
      this.rimShaderActive = enableRim;
      for (const mat of this.rimMaterials) {
        this.applyRimCompileHook(mat, enableRim);
        mat.needsUpdate = true;
      }
    }

    const targetAniso = this.getTargetAnisotropy();

    for (let i = 0; i < this.allTextures.length; i++) {
      const tex = this.allTextures[i];
      if (tex.anisotropy !== targetAniso) {
        tex.anisotropy = targetAniso;
        tex.needsUpdate = true;
      }
    }

    for (const [mat, entry] of this.registeredMaterials) {
      this.applyPresetToMaterial(mat, entry);
    }
  }

  dispose(): void {
    for (let i = 0; i < this.allTextures.length; i++) {
      this.allTextures[i].dispose();
    }
    this.allTextures.length = 0;
    this.sets.clear();
    this.registeredMaterials.clear();
    this.rimMaterials.clear();
    this.waterNormalCanvas = null;
    this.waterRippleCanvas = null;
    this.contactShadowTex = null;
    TextureFactory.instance = null;
  }

  private getTargetAnisotropy(): number {
    if (this.isAndroidProfile && this.graphicsMode !== 'high') return 1;
    if (this.graphicsMode === 'high') return 4;
    if (this.graphicsMode === 'normal') return 2;
    return 1;
  }

  private applyPresetToMaterial(
    mat: THREE.MeshStandardMaterial,
    entry: RegisteredMaterialEntry,
  ): void {
    const enableBump = this.shouldEnableBumpMaps(this.graphicsMode, this.isAndroidProfile);
    const nextBump = enableBump ? entry.bumpMap : null;
    const nextBumpScale =
      this.graphicsMode === 'high' ? entry.bumpScale : entry.bumpScale * 0.78;

    let changed = false;
    if (mat.bumpMap !== nextBump) {
      mat.bumpMap = nextBump;
      changed = true;
    }
    if (nextBump) {
      mat.bumpScale = nextBumpScale;
    }

    if (entry.normalMap) {
      const nextNormal = enableBump ? entry.normalMap : null;
      if (mat.normalMap !== nextNormal) {
        mat.normalMap = nextNormal;
        changed = true;
      }
      if (nextNormal) {
        const s = this.graphicsMode === 'high' ? 1.0 : 0.78;
        mat.normalScale.set(entry.normalScaleX * s, entry.normalScaleY * s);
      }
    }

    if (changed) {
      mat.needsUpdate = true;
    }
  }

  private makeCanvasTexture(
    canvas: HTMLCanvasElement,
    isColor: boolean,
    repeatX = 1,
    repeatY = 1,
  ): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = this.getTargetAnisotropy();
    tex.needsUpdate = true;
    this.allTextures.push(tex);
    return tex;
  }

  private createTripletCanvases(
    size: number,
    sampler: (
      u: number,
      v: number,
    ) => { r: number; g: number; b: number; bump: number; rough: number },
    repeatX = 1,
    repeatY = 1,
  ): PbrTextureSet {
    const albedoCanvas = document.createElement('canvas');
    const bumpCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    albedoCanvas.width = bumpCanvas.width = roughCanvas.width = size;
    albedoCanvas.height = bumpCanvas.height = roughCanvas.height = size;

    const aCtx = albedoCanvas.getContext('2d')!;
    const bCtx = bumpCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;

    const aImg = aCtx.createImageData(size, size);
    const bImg = bCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);

    const aData = aImg.data;
    const bData = bImg.data;
    const rData = rImg.data;

    let idx = 0;
    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const s = sampler(u, v);

        aData[idx] = clampByte(s.r);
        aData[idx + 1] = clampByte(s.g);
        aData[idx + 2] = clampByte(s.b);
        aData[idx + 3] = 255;

        const bv = clampByte(s.bump * 255);
        bData[idx] = bv;
        bData[idx + 1] = bv;
        bData[idx + 2] = bv;
        bData[idx + 3] = 255;

        const rv = clampByte(s.rough * 255);
        rData[idx] = rv;
        rData[idx + 1] = rv;
        rData[idx + 2] = rv;
        rData[idx + 3] = 255;

        idx += 4;
      }
    }

    aCtx.putImageData(aImg, 0, 0);
    bCtx.putImageData(bImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return {
      map: this.makeCanvasTexture(albedoCanvas, true, repeatX, repeatY),
      bumpMap: this.makeCanvasTexture(bumpCanvas, false, repeatX, repeatY),
      roughnessMap: this.makeCanvasTexture(roughCanvas, false, repeatX, repeatY),
    };
  }

  private generateSurfaceSet(kind: PbrSurfaceKind): PbrTextureSet {
    switch (kind) {
      case 'terrain':
        // 512x512 lush fine grass blades + organic earthy loam speckles (no artificial polygon cell grid!)
        return this.createTripletCanvases(
          512,
          (u, v) => {
            const broad = tileFbm(u, v, 5, 3, 101);
            const clumping = tileFbm(u, v, 14, 3, 211);
            // Directional fine grass blade wisps + soil micro-grain
            const bladesA = tileNoise(u * 2.5, v * 0.8, 36, 307);
            const bladesB = tileNoise(u * 0.9, v * 2.5, 42, 419);
            const grain = tileNoise(u, v, 96, 577);

            const height = Math.max(
              0,
              Math.min(1, broad * 0.34 + clumping * 0.32 + bladesA * 0.14 + bladesB * 0.12 + grain * 0.08),
            );
            // Gentle organic value variation (centered ~236) preserves vivid biome colors with tactile natural detail
            const shade = 216 + height * 36;
            const bladeWarmth = (bladesA - bladesB) * 9;
            return {
              r: shade + bladeWarmth,
              g: shade + (clumping - 0.5) * 14,
              b: shade - bladeWarmth * 0.7,
              bump: height,
              rough: 0.8 + (1 - height) * 0.16,
            };
          },
          1,
          1,
        );

      case 'bark':
        // Vertical fibrous tree bark with sharper deep ridges & micro-grain
        return this.createTripletCanvases(256, (u, v) => {
          const warp = tileFbm(u, v, 4, 2, 503) * 0.12;
          const ridge = tileNoise(u + warp, v * 0.25, 24, 521);
          const groove = Math.sin((u * 14 + warp * 8) * Math.PI * 2) * 0.5 + 0.5;
          const fine = tileNoise(u, v, 56, 547);
          const h = Math.max(0, Math.min(1, ridge * 0.42 + groove * 0.42 + fine * 0.16));
          const base = 172 + h * 80;
          return {
            r: base + 8,
            g: base,
            b: base - 10,
            bump: h,
            rough: 0.78 + (1 - h) * 0.2,
          };
        });

      case 'foliage':
        // Organic leafy dapple clusters for lush canopies & bushes
        return this.createTripletCanvases(256, (u, v) => {
          const w = tileWorley(u, v, 12, 601);
          const fbm = tileFbm(u, v, 8, 3, 619);
          const leaf = Math.max(0, 1 - w.f1 * 1.15);
          const h = leaf * 0.65 + fbm * 0.35;
          const base = 205 + h * 48;
          return {
            r: base - 5,
            g: base + 6,
            b: base - 6,
            bump: h,
            rough: 0.72 + (1 - leaf) * 0.22,
          };
        });

      case 'stone':
        // Cracked mossy weathered stone for rocks, cliffs, ruins & river cobbles
        return this.createTripletCanvases(256, (u, v) => {
          const w = tileWorley(u, v, 7, 701);
          const fbm = tileFbm(u, v, 8, 3, 733);
          const fine = tileNoise(u, v, 48, 757);
          const crack = w.edge < 0.09 ? (0.09 - w.edge) / 0.09 : 0;
          const h = Math.max(0, Math.min(1, fbm * 0.58 + fine * 0.3 + 0.12 - crack * 0.62));
          const base = 184 + h * 68 - crack * 46;
          return {
            r: base,
            g: base + (fbm > 0.62 ? 6 : 0),
            b: base - 2,
            bump: h,
            rough: 0.66 + (1 - h) * 0.28,
          };
        });

      case 'fur':
        // Crisp directional mammalian fur strands with soft undercoat depth
        return this.createTripletCanvases(256, (u, v) => {
          const strand = tileNoise(u * 2.4, v * 0.32, 42, 809);
          const under = tileFbm(u, v, 10, 2, 827);
          const h = strand * 0.72 + under * 0.28;
          const base = 204 + h * 50;
          return {
            r: base + 3,
            g: base,
            b: base - 3,
            bump: h,
            rough: 0.76 + (1 - h) * 0.2,
          };
        });

      case 'tiger':
        // Directional fur + sharper organic dark feline stripes
        return this.createTripletCanvases(256, (u, v) => {
          const warp = tileFbm(u, v, 4, 2, 907) * 0.24;
          const wave = Math.sin((u * 6 + warp * 5) * Math.PI * 2);
          const stripeMask = wave > 0.48 ? (wave - 0.48) / 0.52 : 0;
          const fur = tileNoise(u * 2.2, v * 0.38, 42, 929);
          const shade = 216 + fur * 38 - stripeMask * 92;
          return {
            r: shade,
            g: shade * 0.99,
            b: shade * 0.96,
            bump: fur * 0.75 + (1 - stripeMask) * 0.25,
            rough: 0.74 + (1 - fur) * 0.2,
          };
        });

      case 'panther':
        // Dark velvety feline fur with subtle glossy rosette spots
        return this.createTripletCanvases(256, (u, v) => {
          const w = tileWorley(u, v, 7, 1009);
          const ring = Math.exp(-Math.pow((w.f1 - 0.34) * 9, 2));
          const fur = tileNoise(u * 2.0, v * 0.4, 32, 1031);
          const shade = 228 + fur * 22 - ring * 44;
          return {
            r: shade,
            g: shade,
            b: shade + ring * 8,
            bump: fur * 0.6 + (1 - ring) * 0.4,
            rough: 0.48 + ring * 0.2 + (1 - fur) * 0.12,
          };
        });

      case 'scales':
        // Overlapping diamond/hexagonal reptile scales (crocodile, komodo, cobra, turtle)
        return this.createTripletCanvases(256, (u, v) => {
          const w = tileWorley(u, v, 14, 1103);
          const dome = Math.max(0, 1 - w.f1 * 1.15);
          const groove = w.edge < 0.09 ? (0.09 - w.edge) / 0.09 : 0;
          const h = Math.max(0, Math.min(1, dome * 0.85 + 0.15 - groove * 0.55));
          const base = 204 + h * 48 - groove * 34;
          return {
            r: base,
            g: base + 3,
            b: base - 2,
            bump: h,
            rough: 0.34 + groove * 0.45 + (1 - dome) * 0.14,
          };
        });

      case 'hide':
        // Thick leathery wrinkled rhino / hippo / boar hide
        return this.createTripletCanvases(256, (u, v) => {
          const w = tileWorley(u, v, 9, 1201);
          const wrinkle = tileFbm(u, v * 0.5, 10, 3, 1223);
          const crease = w.edge < 0.1 ? (0.1 - w.edge) / 0.1 : 0;
          const h = Math.max(0, Math.min(1, wrinkle * 0.65 + 0.28 - crease * 0.48));
          const base = 206 + h * 46 - crease * 28;
          return {
            r: base,
            g: base,
            b: base,
            bump: h,
            rough: 0.72 + crease * 0.22,
          };
        });

      case 'chitin':
        // Glossy armored exoskeleton plates with subtle iridescence (scorpion)
        return this.createTripletCanvases(256, (u, v) => {
          const band = Math.sin(v * 8 * Math.PI * 2) * 0.5 + 0.5;
          const micro = tileFbm(u, v, 14, 2, 1301);
          const h = band * 0.55 + micro * 0.45;
          const base = 214 + h * 40;
          return {
            r: base + 4,
            g: base - 2,
            b: base + 6,
            bump: h,
            rough: 0.24 + (1 - band) * 0.22,
          };
        });

      case 'feathers':
        // Layered diagonal plumage barbs (eagle, owl)
        return this.createTripletCanvases(256, (u, v) => {
          const barb = Math.sin((u * 18 + v * 6) * Math.PI * 2) * 0.5 + 0.5;
          const row = Math.sin(v * 10 * Math.PI * 2) * 0.5 + 0.5;
          const n = tileNoise(u, v, 24, 1409);
          const h = barb * 0.45 + row * 0.35 + n * 0.2;
          const base = 212 + h * 42;
          return {
            r: base + 2,
            g: base + 1,
            b: base - 2,
            bump: h,
            rough: 0.68 + (1 - h) * 0.22,
          };
        });

      case 'cloth':
        // Subtle organic woven cloth / natural skin micro-grain for Player
        return this.createTripletCanvases(256, (u, v) => {
          const weaveX = Math.sin(u * 48 * Math.PI * 2) * 0.5 + 0.5;
          const weaveY = Math.sin(v * 48 * Math.PI * 2) * 0.5 + 0.5;
          const n = tileFbm(u, v, 8, 2, 1511);
          const h = (weaveX + weaveY) * 0.25 + n * 0.5;
          const base = 228 + h * 26;
          return {
            r: base,
            g: base,
            b: base,
            bump: h,
            rough: 0.72 + (1 - h) * 0.18,
          };
        });
    }
  }

  /** Builds a seamlessly tileable tangent-space normal map from layered periodic wave harmonics. */
  private generateWaterNormalCanvas(size: number): HTMLCanvasElement {
    const heights = new Float32Array(size * size);
    const tau = Math.PI * 2;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const w1 = Math.sin((u * 3 + v * 2) * tau) * 0.28;
        const w2 = Math.cos((u * 5 - v * 4) * tau) * 0.22;
        const w3 = Math.sin((u * 7 + v * 9) * tau) * 0.14;
        const w4 = Math.cos((u * 13 - v * 11) * tau) * 0.08;
        const fbm = (tileFbm(u, v, 8, 2, 1709) - 0.5) * 0.34;
        heights[y * size + x] = w1 + w2 + w3 + w4 + fbm;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    const data = img.data;

    const strength = 2.6;
    let idx = 0;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) % size;
        const xp = (x + 1) % size;

        const dhdx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
        const dhdy = (heights[yp * size + x] - heights[ym * size + x]) * strength;

        let nx = -dhdx;
        let ny = -dhdy;
        let nz = 1.0;
        const invLen = 1 / Math.hypot(nx, ny, nz);
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;

        data[idx] = clampByte((nx * 0.5 + 0.5) * 255);
        data[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
        data[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
        data[idx + 3] = 255;
        idx += 4;
      }
    }

    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  /** Lightweight 128x128 tileable soft ripple/caustic albedo tint for Android simple water. */
  private generateWaterRippleCanvas(size: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const tau = Math.PI * 2;

    let idx = 0;
    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const w1 = Math.sin((u * 3 + v * 2) * tau) * 0.5 + 0.5;
        const w2 = Math.cos((u * 5 - v * 4) * tau) * 0.5 + 0.5;
        const crest = Math.pow(w1 * w2, 2.2);
        const r = clampByte(208 + crest * 47);
        const g = clampByte(232 + crest * 23);
        const b = clampByte(242 + crest * 13);
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
        idx += 4;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }
}
