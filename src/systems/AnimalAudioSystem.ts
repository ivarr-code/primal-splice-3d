import * as THREE from 'three';
import type { AnimalId, SpeciesId } from '../data/animals';
import type { WorldPoint } from '../core/EventBus';

export type AnimalVoiceTrigger = 'proximity' | 'chase' | 'combat';

export interface AnimalVoiceRequest {
  readonly uid: number;
  readonly animalId: AnimalId;
  readonly isBoss?: boolean;
  readonly trigger: AnimalVoiceTrigger;
  readonly worldPos: WorldPoint;
}

/**
 * Verified CC0 / Public Domain MP3 wildlife clips bundled in `public/audio/animals/`.
 * Only species listed here trigger HTTP fetches — guaranteeing ZERO 404 network errors.
 * All other species seamlessly use the Formant Bio-Acoustic Web Audio Engine below.
 */
export const AVAILABLE_ANIMAL_CLIPS: ReadonlySet<SpeciesId> = new Set<SpeciesId>([
  'deer',
  'rhino',
  'tiger',
]);

const MAX_CONCURRENT_VOICES = 4;
const MAX_HEARING_DIST = 32;
const BOSS_MAX_HEARING_DIST = 44;

interface ActiveVoiceSlot {
  priority: number;
  distSq: number;
  expiresAt: number;
}

interface CooldownRecord {
  lastProximityMs: number;
  lastActionMs: number;
  nextProximityDelayMs: number;
}

/**
 * 3D Spatial Wildlife Voice Engine for all 20 species + 2 Biome Bosses:
 * - Lazy-loads verified CC0/PD `.mp3` clips from AVAILABLE_ANIMAL_CLIPS (zero 404s)
 * - Automatic Formant Bio-Acoustic Web Audio Synthesizer fallback for every species family
 * - Camera-relative StereoPannerNode (-1..+1) & smooth distance attenuation (up to 32u / 44u Boss)
 * - Per-animal anti-spam cooldowns & strict 4-voice concurrency cap with Boss/Combat priority
 * - Colossal pitch shift (~0.72x) + cavern echo delay for Alpha Grizzly & Emperor Scorpion
 */
export class AnimalAudioSystem {
  private ctx: AudioContext | null = null;
  private voiceBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private readonly clipBuffers = new Map<SpeciesId, AudioBuffer>();
  private readonly loadingClips = new Set<SpeciesId>();
  private readonly failedClips = new Set<SpeciesId>();

  private readonly activeVoices: ActiveVoiceSlot[] = [];
  private readonly cooldowns = new Map<number, CooldownRecord>();

  private readonly listenerPos = new THREE.Vector3();
  private listenerYaw = Math.PI;
  private volume = 0.85;

  attach(ctx: AudioContext, destination: AudioNode, noiseBuffer: AudioBuffer): void {
    if (this.ctx === ctx) return;
    this.ctx = ctx;
    this.noiseBuffer = noiseBuffer;

    this.voiceBus = ctx.createGain();
    this.voiceBus.gain.value = 0.72 * this.volume;
    this.voiceBus.connect(destination);

    // Pre-warm the small verified CC0 MP3 clips gently in the background
    for (const sp of AVAILABLE_ANIMAL_CLIPS) {
      this.ensureClipLoaded(sp);
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.ctx && this.voiceBus) {
      const now = this.ctx.currentTime;
      this.voiceBus.gain.cancelScheduledValues(now);
      this.voiceBus.gain.setTargetAtTime(0.72 * this.volume, now, 0.04);
    }
  }

  updateListener(playerPos: THREE.Vector3, cameraYaw: number): void {
    this.listenerPos.copy(playerPos);
    this.listenerYaw = cameraYaw;
  }

  playVoice(req: AnimalVoiceRequest): void {
    if (!this.ctx || !this.voiceBus || this.ctx.state !== 'running' || this.volume <= 0.005) {
      return;
    }

    const nowMs = performance.now();
    const isBoss = Boolean(req.isBoss) || req.animalId === 'boss_alpha_bear' || req.animalId === 'boss_emperor_scorpion';
    const maxDist = isBoss ? BOSS_MAX_HEARING_DIST : MAX_HEARING_DIST;

    const dx = req.worldPos.x - this.listenerPos.x;
    const dz = req.worldPos.z - this.listenerPos.z;
    const distSq = dx * dx + dz * dz;
    if (distSq > maxDist * maxDist) return;

    // Enforce per-animal anti-spam cooldowns
    let cd = this.cooldowns.get(req.uid);
    if (!cd) {
      cd = {
        lastProximityMs: 0,
        lastActionMs: 0,
        nextProximityDelayMs: 7500 + Math.random() * 6500,
      };
      this.cooldowns.set(req.uid, cd);
    }

    if (req.trigger === 'proximity') {
      if (nowMs - cd.lastProximityMs < cd.nextProximityDelayMs || nowMs - cd.lastActionMs < 4000) {
        return;
      }
      cd.lastProximityMs = nowMs;
      cd.nextProximityDelayMs = 8000 + Math.random() * 6500;
    } else {
      const minGap = isBoss ? 2600 : 3500;
      if (nowMs - cd.lastActionMs < minGap) {
        return;
      }
      cd.lastActionMs = nowMs;
    }

    // Prune expired active voice slots & enforce strict MAX_CONCURRENT_VOICES = 4
    for (let i = this.activeVoices.length - 1; i >= 0; i--) {
      if (this.activeVoices[i].expiresAt <= nowMs) {
        this.activeVoices.splice(i, 1);
      }
    }

    const priority = isBoss ? 3 : req.trigger === 'combat' ? 2 : req.trigger === 'chase' ? 2 : 1;
    if (this.activeVoices.length >= MAX_CONCURRENT_VOICES) {
      // Only displace if higher priority (or same priority & much closer)
      let worstIdx = -1;
      for (let i = 0; i < this.activeVoices.length; i++) {
        const slot = this.activeVoices[i];
        if (slot.priority < priority || (slot.priority === priority && slot.distSq > distSq * 1.6)) {
          if (worstIdx === -1 || slot.priority < this.activeVoices[worstIdx].priority) {
            worstIdx = i;
          }
        }
      }
      if (worstIdx === -1) return;
      this.activeVoices.splice(worstIdx, 1);
    }

    const dist = Math.sqrt(distSq);
    const distAtten = Math.pow(Math.max(0, 1 - dist / maxDist), 1.45);
    const triggerMult =
      req.trigger === 'combat' ? 0.96 : req.trigger === 'chase' ? 0.8 : 0.44;
    const finalGain = Math.min(1.0, distAtten * triggerMult * (isBoss ? 1.2 : 1.0));
    if (finalGain < 0.02) return;

    // Camera-relative left/right stereo pan (-0.92 .. +0.92)
    // Player forward = (sin(yaw), cos(yaw)), right = (-cos(yaw), sin(yaw))
    const rightX = -Math.cos(this.listenerYaw);
    const rightZ = Math.sin(this.listenerYaw);
    const rawPan = (dx * rightX + dz * rightZ) / Math.max(2.2, dist);
    const pan = Math.max(-0.92, Math.min(0.92, rawPan));

    // Build spatial output chain: source -> spatialGain -> [boss echo] -> panner -> voiceBus
    const spatialGain = this.ctx.createGain();
    spatialGain.gain.value = finalGain;

    const outNode = this.createSpatialOutput(spatialGain, pan, isBoss);
    const baseSpecies: SpeciesId =
      req.animalId === 'boss_alpha_bear'
        ? 'bear'
        : req.animalId === 'boss_emperor_scorpion'
          ? 'scorpion'
          : req.animalId === 'boss_frost_mammoth'
            ? 'polar_bear'
            : (req.animalId as SpeciesId);

    const pitchVar = (0.93 + Math.random() * 0.14) * (isBoss ? 0.72 : 1.0);
    let durationSec = 1.2;

    const cachedBuffer = this.clipBuffers.get(baseSpecies);
    if (cachedBuffer) {
      durationSec = this.playClipBuffer(cachedBuffer, outNode, pitchVar);
    } else {
      if (AVAILABLE_ANIMAL_CLIPS.has(baseSpecies) && !this.failedClips.has(baseSpecies)) {
        this.ensureClipLoaded(baseSpecies);
      }
      durationSec = this.synthesizeBioAcousticVoice(baseSpecies, outNode, pitchVar, req.trigger);
    }

    this.activeVoices.push({
      priority,
      distSq,
      expiresAt: nowMs + Math.min(2400, Math.max(450, durationSec * 1000)),
    });

    // Periodically prune stale cooldown map entries
    if (this.cooldowns.size > 90) {
      for (const [uid, rec] of this.cooldowns) {
        if (nowMs - Math.max(rec.lastActionMs, rec.lastProximityMs) > 35000) {
          this.cooldowns.delete(uid);
        }
      }
    }
  }

  /** Plays the player's newly mutated species vocalization front-and-center during Cutscene Phase C! */
  playMutationSpeciesRoar(animalId: AnimalId, isApex: boolean): void {
    if (!this.ctx || !this.voiceBus || this.ctx.state !== 'running' || this.volume <= 0.005) {
      return;
    }
    const baseSpecies: SpeciesId =
      animalId === 'boss_alpha_bear'
        ? 'bear'
        : animalId === 'boss_emperor_scorpion'
          ? 'scorpion'
          : animalId === 'boss_frost_mammoth'
            ? 'polar_bear'
            : (animalId as SpeciesId);

    const gain = this.ctx.createGain();
    gain.gain.value = isApex ? 1.05 : 0.92;
    const outNode = this.createSpatialOutput(gain, 0, isApex);
    const pitch = isApex ? 0.84 : 0.96;

    const cached = this.clipBuffers.get(baseSpecies);
    if (cached) {
      this.playClipBuffer(cached, outNode, pitch);
    } else {
      if (AVAILABLE_ANIMAL_CLIPS.has(baseSpecies) && !this.failedClips.has(baseSpecies)) {
        this.ensureClipLoaded(baseSpecies);
      }
      this.synthesizeBioAcousticVoice(baseSpecies, outNode, pitch, 'combat');
    }
  }

  dispose(): void {
    this.activeVoices.length = 0;
    this.cooldowns.clear();
    this.clipBuffers.clear();
    this.loadingClips.clear();
    this.ctx = null;
  }

  private ensureClipLoaded(species: SpeciesId): void {
    if (!this.ctx || this.clipBuffers.has(species) || this.loadingClips.has(species) || this.failedClips.has(species)) {
      return;
    }
    this.loadingClips.add(species);
    const url = `/audio/animals/${species}.mp3`;
    const ctxRef = this.ctx;

    void fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((arr) => ctxRef.decodeAudioData(arr))
      .then((decoded) => {
        this.clipBuffers.set(species, decoded);
      })
      .catch(() => {
        this.failedClips.add(species);
      })
      .finally(() => {
        this.loadingClips.delete(species);
      });
  }

  private createSpatialOutput(spatialGain: GainNode, pan: number, isBoss: boolean): AudioNode {
    if (!this.ctx || !this.voiceBus) return spatialGain;
    const ctx = this.ctx;

    let panNode: AudioNode = spatialGain;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      spatialGain.connect(panner);
      panNode = panner;
    }
    panNode.connect(this.voiceBus);

    // Colossal Boss cavern slapback echo (subtle dark feedback delay)
    if (isBoss) {
      const delay = ctx.createDelay(0.4);
      delay.delayTime.value = 0.14;
      const fb = ctx.createGain();
      fb.gain.value = 0.28;
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 920;

      spatialGain.connect(delay);
      delay.connect(lpf);
      lpf.connect(fb);
      fb.connect(delay);
      lpf.connect(this.voiceBus);
    }

    return spatialGain;
  }

  private playClipBuffer(buffer: AudioBuffer, dest: AudioNode, playbackRate: number): number {
    if (!this.ctx) return 0.8;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = playbackRate;
    src.connect(dest);
    src.start(now);
    return buffer.duration / Math.max(0.4, playbackRate);
  }

  /**
   * Formant Bio-Acoustic Web Audio Engine:
   * Synthesizes biologically distinct vocalizations for every animal family using
   * vocal-tract formant filters, throat-roughness LFO modulation, pitch glides, and noise bursts.
   */
  private synthesizeBioAcousticVoice(
    species: SpeciesId,
    dest: AudioNode,
    pitch: number,
    trigger: AnimalVoiceTrigger,
  ): number {
    if (!this.ctx) return 0.6;

    switch (species) {
      // Big Cats: throaty formant roar / raspy snarl / dark growl
      case 'lion':
        return this.synthFormantRoar(dest, 118 * pitch, 68 * pitch, 300, 820, 32, 1.05, 0.52);
      case 'tiger':
        return this.synthFormantRoar(dest, 152 * pitch, 86 * pitch, 380, 1080, 40, 0.85, 0.48);
      case 'panther':
        return this.synthFormantRoar(dest, 168 * pitch, 102 * pitch, 440, 1280, 44, 0.68, 0.42);

      // Canines: resonant pitch-glide wolf howl & crisp fox yip-bark
      case 'wolf':
      case 'snow_wolf':
        return this.synthPitchGlide(dest, 'triangle', [255 * pitch, 435 * pitch, 315 * pitch], 1.15, 620, 0.36);
      case 'fox':
      case 'arctic_fox':
        this.synthPitchGlide(dest, 'triangle', [560 * pitch, 840 * pitch, 460 * pitch], 0.22, 1200, 0.3, 0);
        return this.synthPitchGlide(dest, 'triangle', [520 * pitch, 790 * pitch, 420 * pitch], 0.24, 1150, 0.28, 0.26) + 0.26;

      // Heavy Brutes: sub-bass chest grunts, bellows & nasal snorts
      case 'bear':
      case 'polar_bear':
        return this.synthFormantRoar(dest, 98 * pitch, 62 * pitch, 240, 620, 26, 0.88, 0.54);
      case 'gorilla':
        this.synthFormantRoar(dest, 112 * pitch, 78 * pitch, 260, 680, 24, 0.34, 0.46, 0);
        return this.synthFormantRoar(dest, 124 * pitch, 72 * pitch, 280, 740, 26, 0.42, 0.5, 0.36) + 0.36;
      case 'hippo':
        return this.synthFormantRoar(dest, 82 * pitch, 56 * pitch, 200, 520, 18, 0.95, 0.55);
      case 'rhino':
      case 'boar': {
        const base = species === 'rhino' ? 92 : 138;
        this.synthNoiseFilter(dest, 0.28, 1200 * pitch, 420 * pitch, 1.8, 0.32, 0);
        return this.synthFormantRoar(dest, base * pitch, base * 0.65 * pitch, 260, 720, 34, 0.48, 0.44, 0.05) + 0.05;
      }

      // Reptiles & Arachnids: sharp venomous hiss, sub-aquatic croc bellow, chitin clicks
      case 'cobra':
        return this.synthNoiseFilter(dest, 0.72, 4200 * pitch, 2100 * pitch, 3.2, 0.36, 0);
      case 'komodo':
        this.synthFormantRoar(dest, 108 * pitch, 72 * pitch, 310, 880, 38, 0.58, 0.34, 0);
        return this.synthNoiseFilter(dest, 0.68, 3400 * pitch, 1450 * pitch, 2.4, 0.34, 0.04) + 0.04;
      case 'crocodile':
        return this.synthFormantRoar(dest, 66 * pitch, 52 * pitch, 145, 360, 16, 1.05, 0.52);
      case 'scorpion':
        return this.synthArachnidClicks(dest, pitch, trigger === 'combat' ? 5 : 3);
      case 'turtle':
        return this.synthNoiseFilter(dest, 0.48, 1350 * pitch, 520 * pitch, 1.6, 0.24, 0);

      // Birds: piercing eagle cry & rhythmic nocturnal owl hoot
      case 'eagle':
      case 'ice_eagle':
        return this.synthPitchGlide(dest, 'sine', [2250 * pitch, 3050 * pitch, 1680 * pitch], 0.68, 3600, 0.28);
      case 'owl':
        this.synthPitchGlide(dest, 'sine', [430 * pitch, 415 * pitch, 395 * pitch], 0.22, 700, 0.28, 0);
        return this.synthPitchGlide(dest, 'sine', [390 * pitch, 375 * pitch, 350 * pitch], 0.46, 660, 0.3, 0.28) + 0.28;

      // Amphibians & Herbivores: pulsed frog croak, deer snort/bugle, soft rabbit squeak
      case 'frog':
        return this.synthFrogCroak(dest, pitch);
      case 'deer':
        return this.synthPitchGlide(dest, 'sawtooth', [320 * pitch, 510 * pitch, 270 * pitch], 0.62, 920, 0.26);
      case 'rabbit':
      default:
        return this.synthPitchGlide(dest, 'sine', [1180 * pitch, 1580 * pitch, 1020 * pitch], 0.2, 2200, 0.16);
    }
  }

  /** Dual-formant modulated throat growl/roar (big cats, bears, gorillas, hippos, crocs). */
  private synthFormantRoar(
    dest: AudioNode,
    startF: number,
    endF: number,
    f1Freq: number,
    f2Freq: number,
    raspRate: number,
    duration: number,
    volume: number,
    delay = 0,
  ): number {
    if (!this.ctx) return duration;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(startF, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(32, endF), t0 + duration);

    // Throat rasp amplitude modulation
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = raspRate;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.28;

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.linearRampToValueAtTime(volume, t0 + Math.min(0.09, duration * 0.2));
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    const f1 = ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(f1Freq, t0);
    f1.frequency.exponentialRampToValueAtTime(Math.max(90, f1Freq * 0.72), t0 + duration);
    f1.Q.value = 2.4;

    const f2 = ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(f2Freq, t0);
    f2.frequency.exponentialRampToValueAtTime(Math.max(180, f2Freq * 0.68), t0 + duration);
    f2.Q.value = 3.0;

    lfo.connect(lfoGain);
    lfoGain.connect(amp.gain);

    osc.connect(f1);
    osc.connect(f2);
    f1.connect(amp);
    f2.connect(amp);
    amp.connect(dest);

    osc.start(t0);
    lfo.start(t0);
    osc.stop(t0 + duration + 0.03);
    lfo.stop(t0 + duration + 0.03);

    // Add subtle breathy chest air burst
    if (this.noiseBuffer) {
      this.synthNoiseFilter(dest, duration * 0.75, f2Freq * 1.15, f1Freq * 0.9, 1.5, volume * 0.28, delay);
    }
    return duration;
  }

  /** Multi-point melodic vocal pitch glide (wolf howl, eagle cry, owl hoot, fox yip, deer). */
  private synthPitchGlide(
    dest: AudioNode,
    type: OscillatorType,
    freqs: readonly [number, number, number],
    duration: number,
    cutoff: number,
    volume: number,
    delay = 0,
  ): number {
    if (!this.ctx) return duration;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqs[0], t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqs[1]), t0 + duration * 0.42);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqs[2]), t0 + duration);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume, t0 + Math.min(0.06, duration * 0.18));
    gain.gain.linearRampToValueAtTime(volume * 0.78, t0 + duration * 0.65);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
    return duration;
  }

  /** Bandpass-filtered noise hiss / snort (cobra, komodo, turtle, boar, rhino). */
  private synthNoiseFilter(
    dest: AudioNode,
    duration: number,
    startFreq: number,
    endFreq: number,
    q: number,
    volume: number,
    delay = 0,
  ): number {
    if (!this.ctx || !this.noiseBuffer) return duration;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = q;
    filter.frequency.setValueAtTime(startFreq, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(120, endFreq), t0 + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume, t0 + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(t0);
    src.stop(t0 + duration + 0.02);
    return duration;
  }

  /** Rhythmic pulsed resonant frog ribbit-croak. */
  private synthFrogCroak(dest: AudioNode, pitch: number): number {
    if (!this.ctx) return 0.5;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const pulses = 2;

    for (let i = 0; i < pulses; i++) {
      const start = t0 + i * 0.24;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(140 * pitch, start);
      osc.frequency.exponentialRampToValueAtTime(280 * pitch, start + 0.14);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520 * pitch, start);
      bp.frequency.exponentialRampToValueAtTime(980 * pitch, start + 0.14);
      bp.Q.value = 3.2;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.36, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.17);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(dest);
      osc.start(start);
      osc.stop(start + 0.19);
    }
    return 0.48;
  }

  /** Rapid chitinous scorpion pincer clacks + venomous tail rattle. */
  private synthArachnidClicks(dest: AudioNode, pitch: number, count: number): number {
    if (!this.ctx || !this.noiseBuffer) return 0.4;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;

    for (let i = 0; i < count; i++) {
      const st = t0 + i * 0.075;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.value = (2400 + (i % 2) * 850) * pitch;
      hp.Q.value = 4.0;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, st);
      gain.gain.linearRampToValueAtTime(0.32, st + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, st + 0.045);

      src.connect(hp);
      hp.connect(gain);
      gain.connect(dest);
      src.start(st);
      src.stop(st + 0.055);
    }
    return count * 0.075 + 0.08;
  }
}
