import type * as THREE from 'three';
import type { AnimalId } from '../data/animals';
import type { EventBus, WeatherState } from '../core/EventBus';
import type { Animal } from '../entities/Animal';
import { AnimalAudioSystem } from './AnimalAudioSystem';
import { MusicDirector, type MusicThreatState } from './MusicDirector';

const AUDIO_MUTE_STORAGE_KEY = 'primal_splice_audio_muted_v1';

/**
 * Master procedural + spatial Web Audio coordinator for Primal Splice:
 * - Safely unlocks AudioContext on the first user gesture (iOS Safari & Chrome compliant)
 * - Routes all 3 independent channels (BGM, SFX, Animal Voices) through a master DynamicsCompressorNode
 * - Coordinates MusicDirector (4-level adaptive threat BGM + ducking) & AnimalAudioSystem (3D spatial voices)
 * - Persists quick Mute state while accepting live volume sliders from GameSettings
 */
export class AudioSystem {
  readonly music = new MusicDirector();
  readonly animalVoices = new AnimalAudioSystem();

  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private weatherGain: GainNode | null = null;
  private weatherFilter: BiquadFilterNode | null = null;
  private weatherSource: AudioBufferSourceNode | null = null;

  private muted: boolean;
  private bgmVolume = 0.75;
  private sfxVolume = 0.8;
  private voiceVolume = 0.85;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly onFirstGestureBound: () => void;

  constructor(private readonly events: EventBus) {
    this.muted = this.readStoredMute();
    this.onFirstGestureBound = this.unlockAudio.bind(this);

    window.addEventListener('pointerdown', this.onFirstGestureBound, { passive: true });
    window.addEventListener('keydown', this.onFirstGestureBound, { passive: true });
    window.addEventListener('touchstart', this.onFirstGestureBound, { passive: true });

    this.unsubscribers.push(
      this.events.on('combat:swing', () => this.playSlash()),
      this.events.on('combat:dodge', () => this.playDodgeWhoosh()),
      this.events.on('combat:perfectDodge', () => this.playPerfectDodgeWarp()),
      this.events.on('combat:armorResist', () => this.playArmorResistThud()),
      this.events.on('combat:armorCrack', () => this.playArmorCrack()),
      this.events.on('combat:staggerBreak', () => this.playStaggerBreak()),
      this.events.on('combat:damage', ({ target, kind }) => {
        if (target === 'player') {
          this.playPlayerHurt();
        } else if (kind === 'bleed' || kind === 'poison') {
          this.playDotTick(kind === 'poison');
        } else if (kind === 'resist' || kind === 'armor_crack' || kind === 'perfect_dodge' || kind === 'stagger_break') {
          // Dedicated combat SFX handles these cleanly
        } else {
          this.playHitImpact(kind === 'crit' || kind === 'skill' || kind === 'counter');
        }
      }),
      this.events.on('combat:animalDefeated', ({ animal }) => {
        if (!animal.isBoss) this.playOrbDropChime();
      }),
      this.events.on('combat:bossDefeated', () => this.playBossVictoryFanfare()),
      this.events.on('combat:bossAoe', ({ aoeType }) => this.playBossAoeSlam(aoeType)),
      this.events.on('mutation:spliced', ({ synergyCount, isPurge }) => {
        if (isPurge) {
          this.playPurgeConfirm(synergyCount > 0);
        } else {
          this.playMutationArpeggio(synergyCount > 0);
        }
      }),
      this.events.on('mutation:duplicate', () => this.playDuplicateHeal()),
      this.events.on('mutation:purgeRequired', () => this.playPurgeWhoosh()),
      this.events.on('mutation:agonySfx', ({ fast }) => this.playMutationAgony(fast)),
      this.events.on('mutation:crackSfx', ({ intensity }) => this.playMutationCrackBurst(intensity)),
      this.events.on('mutation:roarSfx', ({ animalId, tier, isApex }) => {
        this.playMutationRoar(tier, isApex);
        if (!this.muted) {
          this.animalVoices.playMutationSpeciesRoar(animalId, isApex);
        }
      }),
      this.events.on('skill:used', ({ animal }) => this.playSkillSfx(animal.id)),
      this.events.on('player:died', () => this.playDefeatTone()),
      this.events.on('time:phaseChanged', ({ isNight }) => {
        this.music.setNightMode(isNight);
      }),
      this.events.on('codex:unlock', ({ kind }) => this.playCodexUnlockChime(kind === 'achievement')),
      this.events.on('rival:spawned', ({ isPrime, isGhost }) => {
        if (isGhost) this.playGhostRivalSpawn();
        else this.playRivalSpawnHorn(isPrime);
      }),
      this.events.on('rival:defeated', ({ isPrime }) => {
        if (isPrime) this.playPrimeVictoryFanfare();
        else this.playBossVictoryFanfare();
      }),
      this.events.on('prime:phaseTwo', () => this.playRivalSpawnHorn(true)),
      this.events.on('weather:lightningStrike', () => this.playThunder()),
      this.events.on('animal:voice', (req) => {
        if (!this.muted) {
          this.animalVoices.playVoice(req);
        }
      }),
    );
  }

  isMuted(): boolean {
    return this.muted;
  }

  getThreatState(): MusicThreatState {
    return this.music.getState();
  }

  /** Public hook ready for Phase 11 Rival Chimera & Prime Sovereign encounters. */
  setRivalEncounter(active: boolean): void {
    this.music.setRivalEncounter(active);
  }

  /** Smoothly ducks BGM (~35%) during Mutation Cutscene, Pause, Codex, or Settings. */
  setBgmDucked(ducked: boolean): void {
    this.music.setDucked(ducked);
  }

  setVolumes(bgm: number, sfx: number, voice: number): void {
    this.bgmVolume = Math.max(0, Math.min(1, bgm));
    this.sfxVolume = Math.max(0, Math.min(1, sfx));
    this.voiceVolume = Math.max(0, Math.min(1, voice));

    this.music.setVolume(this.bgmVolume);
    this.animalVoices.setVolume(this.voiceVolume);

    if (this.sfxGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.sfxGain.gain.cancelScheduledValues(now);
      this.sfxGain.gain.setTargetAtTime(0.68 * this.sfxVolume, now, 0.04);
    }
  }

  /** Smoothly modulates synthesized rain / blizzard wind ambience based on active weather. */
  setWeatherAmbience(weather: WeatherState, inSnow: boolean, isPlaying: boolean): void {
    if (!this.ctx || !this.weatherGain || !this.weatherFilter) return;
    const now = this.ctx.currentTime;
    const wantWind = isPlaying && !this.muted && (weather === 'storm' || (inSnow && weather === 'fog'));
    const targetGain = wantWind
      ? (weather === 'storm' ? 0.14 : 0.045) * this.sfxVolume
      : 0;
    const targetFreq = inSnow ? 620 : 1450;
    this.weatherFilter.frequency.setTargetAtTime(targetFreq, now, 0.35);
    this.weatherGain.gain.setTargetAtTime(targetGain, now, 0.45);
  }

  /** Synthesizes a sharp electrical lightning crack followed by rolling sub-bass thunder. */
  playThunder(): void {
    if (!this.canPlay() || !this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Sharp electric crack
    const crackSrc = ctx.createBufferSource();
    crackSrc.buffer = this.noiseBuffer;
    const crackFilter = ctx.createBiquadFilter();
    crackFilter.type = 'bandpass';
    crackFilter.frequency.setValueAtTime(1900, now);
    crackFilter.frequency.exponentialRampToValueAtTime(340, now + 0.28);
    crackFilter.Q.value = 1.4;
    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(0.001, now);
    crackGain.gain.linearRampToValueAtTime(0.42, now + 0.012);
    crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    crackSrc.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(this.sfxGain);
    crackSrc.start(now);
    crackSrc.stop(now + 0.34);

    // Deep rolling thunder rumble
    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = this.noiseBuffer;
    rumbleSrc.loop = true;
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.setValueAtTime(190, now + 0.06);
    rumbleFilter.frequency.exponentialRampToValueAtTime(65, now + 1.45);
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.setValueAtTime(0.001, now + 0.04);
    rumbleGain.gain.linearRampToValueAtTime(0.48, now + 0.14);
    rumbleGain.gain.exponentialRampToValueAtTime(0.001, now + 1.55);
    rumbleSrc.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(this.sfxGain);
    rumbleSrc.start(now + 0.04);
    rumbleSrc.stop(now + 1.6);
  }

  update(
    dt: number,
    playerPos: THREE.Vector3,
    cameraYaw: number,
    animals: readonly Animal[],
    isPlaying: boolean,
  ): void {
    this.animalVoices.updateListener(playerPos, cameraYaw);
    this.music.update(dt, playerPos, animals, isPlaying);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setMuted(nextMuted: boolean): void {
    this.muted = nextMuted;
    try {
      window.localStorage.setItem(AUDIO_MUTE_STORAGE_KEY, nextMuted ? '1' : '0');
    } catch {
      // Ignore storage quota/privacy restrictions
    }

    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.9, now, 0.03);
    }

    if (!this.muted) {
      this.unlockAudio();
    }

    this.events.emit('audio:muteChanged', { muted: this.muted });
  }

  dispose(): void {
    window.removeEventListener('pointerdown', this.onFirstGestureBound);
    window.removeEventListener('keydown', this.onFirstGestureBound);
    window.removeEventListener('touchstart', this.onFirstGestureBound);

    this.music.dispose();
    this.animalVoices.dispose();

    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;

    if (this.weatherSource) {
      try {
        this.weatherSource.stop();
      } catch {
        // Ignore already-stopped source
      }
      this.weatherSource = null;
    }

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  private unlockAudio(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      try {
        this.ctx = new AudioCtx();

        // Master DynamicsCompressorNode prevents distortion/clipping when BGM + SFX + 4 voices peak
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -14;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.006;
        this.compressor.release.value = 0.16;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.9;
        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        this.sfxGain = this.ctx.createGain();
        this.sfxGain.gain.value = 0.68 * this.sfxVolume;
        this.sfxGain.connect(this.compressor);

        this.noiseBuffer = this.createNoiseBuffer(this.ctx);

        // Continuous looped filtered noise bed for rain / blizzard wind (volume 0 when clear)
        const weatherSrc = this.ctx.createBufferSource();
        weatherSrc.buffer = this.noiseBuffer;
        weatherSrc.loop = true;
        const weatherFilter = this.ctx.createBiquadFilter();
        weatherFilter.type = 'bandpass';
        weatherFilter.frequency.value = 1200;
        weatherFilter.Q.value = 0.85;
        const weatherGain = this.ctx.createGain();
        weatherGain.gain.value = 0;
        weatherSrc.connect(weatherFilter);
        weatherFilter.connect(weatherGain);
        weatherGain.connect(this.compressor);
        weatherSrc.start();
        this.weatherSource = weatherSrc;
        this.weatherFilter = weatherFilter;
        this.weatherGain = weatherGain;

        // Attach MusicDirector & 3D Spatial AnimalAudioSystem to shared compressor bus
        this.music.setVolume(this.bgmVolume);
        this.music.attach(this.ctx, this.compressor, this.noiseBuffer);

        this.animalVoices.setVolume(this.voiceVolume);
        this.animalVoices.attach(this.ctx, this.compressor, this.noiseBuffer);
      } catch {
        this.ctx = null;
        return;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    if (this.ctx.state === 'running') {
      window.removeEventListener('pointerdown', this.onFirstGestureBound);
      window.removeEventListener('keydown', this.onFirstGestureBound);
      window.removeEventListener('touchstart', this.onFirstGestureBound);
    }
  }

  private canPlay(): boolean {
    return (
      !this.muted &&
      this.sfxVolume > 0.005 &&
      this.ctx !== null &&
      this.sfxGain !== null &&
      this.ctx.state === 'running'
    );
  }

  private readStoredMute(): boolean {
    try {
      return window.localStorage.getItem(AUDIO_MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private playNoiseBurst(
    duration: number,
    startFreq: number,
    endFreq: number,
    volume: number,
    filterType: BiquadFilterType = 'bandpass',
  ): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(startFreq, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    src.start(now);
    src.stop(now + duration + 0.02);
  }

  private playTone(
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    volume: number,
    delay = 0,
  ): void {
    if (!this.ctx || !this.sfxGain) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, t0);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), t0 + duration);
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  private playSlash(): void {
    if (!this.canPlay()) return;
    this.playNoiseBurst(0.11, 2100, 480, 0.22, 'bandpass');
    this.playTone('triangle', 320, 140, 0.08, 0.12);
  }

  private playDodgeWhoosh(): void {
    if (!this.canPlay()) return;
    this.playNoiseBurst(0.16, 1500, 380, 0.24, 'bandpass');
    this.playTone('sine', 260, 110, 0.12, 0.12);
  }

  private playPerfectDodgeWarp(): void {
    if (!this.canPlay()) return;
    // Iconic crystalline time-warp shimmer + deep slow-mo pitch drop!
    this.playTone('sine', 1320, 1760, 0.22, 0.22, 0);
    this.playTone('triangle', 880, 1174.66, 0.28, 0.18, 0.03);
    this.playTone('sine', 210, 58, 0.34, 0.34, 0);
    this.playNoiseBurst(0.24, 3200, 420, 0.16, 'bandpass');
  }

  private playArmorResistThud(): void {
    if (!this.canPlay()) return;
    // Dull metallic/stone deflection clank
    this.playTone('triangle', 220, 155, 0.09, 0.24);
    this.playNoiseBurst(0.06, 950, 380, 0.18, 'bandpass');
  }

  private playArmorCrack(): void {
    if (!this.canPlay()) return;
    // Sharp armor shatter crunch
    this.playNoiseBurst(0.18, 3400, 620, 0.32, 'bandpass');
    this.playTone('sawtooth', 480, 110, 0.16, 0.24);
    this.playTone('triangle', 880, 340, 0.14, 0.2, 0.02);
  }

  private playStaggerBreak(): void {
    if (!this.canPlay()) return;
    // Dramatic heavy posture-shatter bell + bass impact
    this.playTone('sine', 140, 38, 0.42, 0.44, 0);
    this.playTone('triangle', 587.33, 293.66, 0.38, 0.26, 0.02);
    this.playTone('sine', 1174.66, 880, 0.36, 0.18, 0.04);
    this.playNoiseBurst(0.22, 2600, 320, 0.28, 'bandpass');
  }

  private playHitImpact(heavy: boolean): void {
    if (!this.canPlay()) return;
    this.playTone('sine', heavy ? 170 : 145, 48, heavy ? 0.14 : 0.1, heavy ? 0.38 : 0.26);
    this.playNoiseBurst(0.07, heavy ? 1400 : 1100, 260, heavy ? 0.25 : 0.16, 'lowpass');
    if (heavy) {
      this.playTone('triangle', 580, 860, 0.08, 0.14, 0.01);
    }
  }

  private playDotTick(isPoison: boolean): void {
    if (!this.canPlay()) return;
    this.playTone('sine', isPoison ? 520 : 340, isPoison ? 390 : 210, 0.06, 0.09);
  }

  private playPlayerHurt(): void {
    if (!this.canPlay()) return;
    this.playTone('sawtooth', 165, 68, 0.18, 0.24);
    this.playTone('sine', 110, 52, 0.16, 0.28);
  }

  private playOrbDropChime(): void {
    if (!this.canPlay()) return;
    this.playTone('sine', 660, 660, 0.18, 0.16, 0);
    this.playTone('triangle', 990, 1320, 0.24, 0.14, 0.065);
  }

  private playDuplicateHeal(): void {
    if (!this.canPlay()) return;
    this.playTone('sine', 440, 554.37, 0.18, 0.18, 0);
    this.playTone('sine', 659.25, 880, 0.24, 0.16, 0.08);
  }

  private playMutationArpeggio(withSynergy: boolean): void {
    if (!this.canPlay()) return;
    const notes = withSynergy
      ? [329.63, 440, 554.37, 659.25, 880, 1108.73]
      : [329.63, 440, 554.37, 659.25];
    for (let i = 0; i < notes.length; i++) {
      this.playTone('triangle', notes[i], notes[i] * 1.01, 0.28, withSynergy ? 0.2 : 0.16, i * 0.065);
    }
    if (withSynergy) {
      this.playTone('sine', 220, 220, 0.55, 0.2, 0.05);
    }
  }

  private playPurgeWhoosh(): void {
    if (!this.canPlay()) return;
    this.playNoiseBurst(0.32, 1600, 180, 0.28, 'lowpass');
    this.playTone('sine', 280, 95, 0.3, 0.2);
  }

  private playPurgeConfirm(withSynergy: boolean): void {
    if (!this.canPlay()) return;
    this.playTone('sine', 150, 58, 0.16, 0.34);
    this.playNoiseBurst(0.14, 2400, 700, 0.2, 'bandpass');
    this.playMutationArpeggio(withSynergy);
  }

  private playMutationAgony(fast: boolean): void {
    if (!this.canPlay()) return;
    // Accelerating heavy heartbeat + deep strained biological muscle tension
    const beats = fast ? [0, 0.22, 0.42] : [0, 0.34, 0.62, 0.86, 1.04];
    for (let i = 0; i < beats.length; i++) {
      const t = beats[i];
      this.playTone('sine', 96 + i * 4, 34, 0.19, 0.42, t);
      this.playTone('sine', 78 + i * 3, 30, 0.15, 0.3, t + 0.09);
    }
    this.playTone('sawtooth', 142, 74, fast ? 0.45 : 1.02, 0.16, 0.04);
    this.playNoiseBurst(fast ? 0.36 : 0.85, 640, 175, 0.2, 'bandpass');
  }

  /** Synthesizes sharp bone-crack crunch + wet tissue-tear burst during progressive Phase B eruption. */
  private playMutationCrackBurst(intensity: number): void {
    if (!this.canPlay()) return;
    const k = Math.max(0.4, Math.min(1.2, intensity));
    // Sharp dry bone snap
    this.playNoiseBurst(0.055, 2900, 920, 0.32 * k, 'bandpass');
    this.playTone('triangle', 520, 120, 0.06, 0.26 * k, 0);
    // Wet flesh/tissue tear right after snap
    this.playNoiseBurst(0.14, 1450, 340, 0.24 * k, 'bandpass');
    this.playTone('sine', 125, 42, 0.14, 0.3 * k, 0.02);
  }

  private playMutationRoar(tier: 1 | 2 | 3, isApex: boolean): void {
    if (!this.canPlay()) return;
    const baseFreq = tier === 3 || isApex ? 115 : tier === 2 ? 145 : 175;
    this.playTone('sawtooth', baseFreq * 1.4, baseFreq * 0.62, 0.42, 0.28, 0);
    this.playTone('sine', baseFreq, baseFreq * 0.5, 0.46, 0.36, 0);
    this.playNoiseBurst(0.32, 1600, 340, 0.28, 'bandpass');
    if (isApex || tier === 3) {
      this.playTone('triangle', 440, 659.25, 0.42, 0.18, 0.08);
    }
  }

  private playSkillSfx(animalId: AnimalId): void {
    if (!this.canPlay()) return;
    switch (animalId) {
      case 'rabbit':
      case 'eagle':
      case 'ice_eagle':
      case 'frog':
      case 'fox':
      case 'arctic_fox':
      case 'owl':
        this.playNoiseBurst(0.18, 600, 2200, 0.22, 'bandpass');
        this.playTone('sine', 300, 740, 0.16, 0.16);
        break;
      case 'boar':
      case 'deer':
        this.playNoiseBurst(0.22, 420, 1200, 0.24, 'bandpass');
        this.playTone('triangle', 165, 290, 0.2, 0.24);
        break;
      case 'cobra':
      case 'komodo':
        this.playNoiseBurst(0.16, 3400, 900, 0.24, 'bandpass');
        this.playTone('sine', 780, 310, 0.14, 0.18, 0.01);
        this.playTone('triangle', 520, 960, 0.09, 0.12, 0.06);
        break;
      case 'rhino':
      case 'gorilla':
      case 'hippo':
        this.playTone('sine', 120, 36, 0.34, 0.42);
        this.playNoiseBurst(0.24, 650, 120, 0.3, 'lowpass');
        break;
      case 'turtle':
      case 'panther':
        this.playTone('sine', 392, 523.25, 0.35, 0.22, 0);
        this.playTone('triangle', 784, 784, 0.4, 0.14, 0.04);
        break;
      case 'wolf':
      case 'snow_wolf':
      case 'bear':
      case 'polar_bear':
      case 'tiger':
      case 'crocodile':
      case 'lion':
        this.playTone('sawtooth', 220, 82, 0.22, 0.24);
        this.playNoiseBurst(0.18, 1800, 320, 0.28, 'bandpass');
        break;
      case 'scorpion':
        this.playTone('sawtooth', 880, 260, 0.16, 0.2);
        this.playNoiseBurst(0.14, 3200, 950, 0.22, 'highpass');
        break;
    }
  }

  private playBossAoeSlam(
    aoeType: 'ground_slam' | 'venom_nova' | 'glacier_stomp' | 'tusk_charge',
  ): void {
    if (!this.canPlay()) return;
    const isIce = aoeType === 'glacier_stomp' || aoeType === 'tusk_charge';
    this.playTone('sine', aoeType === 'ground_slam' ? 105 : isIce ? 95 : 130, 28, 0.44, 0.46);
    this.playNoiseBurst(0.32, aoeType === 'ground_slam' ? 520 : isIce ? 2600 : 1900, 95, 0.34, 'lowpass');
    if (aoeType === 'venom_nova') {
      this.playTone('sawtooth', 420, 145, 0.3, 0.16, 0.03);
    } else if (isIce) {
      this.playTone('triangle', 1120, 380, 0.28, 0.18, 0.02);
    }
  }

  private playGhostRivalSpawn(): void {
    if (!this.canPlay()) return;
    // Ethereal spectral synth shimmer + crystalline descending chime + subtle sub whoosh
    this.playTone('sine', 196, 130.81, 0.72, 0.3, 0);
    this.playTone('triangle', 587.33, 880, 0.42, 0.18, 0.05);
    this.playTone('sine', 1174.66, 987.77, 0.48, 0.16, 0.16);
    this.playTone('triangle', 1567.98, 1318.5, 0.55, 0.12, 0.28);
    this.playNoiseBurst(0.42, 2600, 620, 0.16, 'bandpass');
  }

  private playRivalSpawnHorn(isPrime: boolean): void {
    if (!this.canPlay()) return;
    // Deep dramatic hunting horn + ominous sub-bass impact
    const base = isPrime ? 92 : 116;
    this.playTone('sawtooth', base, base * 0.88, isPrime ? 0.9 : 0.6, 0.28, 0);
    this.playTone('sine', base * 0.5, base * 0.42, isPrime ? 0.95 : 0.62, 0.38, 0);
    this.playTone('triangle', base * 1.5, base * 1.48, 0.55, 0.18, 0.14);
    this.playNoiseBurst(0.35, 900, 220, 0.22, 'lowpass');
  }

  private playPrimeVictoryFanfare(): void {
    if (!this.canPlay()) return;
    const notes = [392.0, 493.88, 587.33, 783.99, 987.77, 1174.66];
    for (let i = 0; i < notes.length; i++) {
      this.playTone('triangle', notes[i], notes[i] * 1.004, 0.52, 0.24, i * 0.09);
    }
    this.playTone('sine', 196.0, 293.66, 0.95, 0.28, 0.08);
  }

  private playBossVictoryFanfare(): void {
    if (!this.canPlay()) return;
    const notes = [392.0, 523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      this.playTone('triangle', notes[i], notes[i] * 1.005, 0.38, 0.22, i * 0.08);
    }
    this.playTone('sine', 196.0, 261.63, 0.65, 0.24, 0.08);
  }

  private playCodexUnlockChime(isAchievement: boolean): void {
    if (!this.canPlay()) return;
    const notes = isAchievement ? [587.33, 739.99, 880, 1174.66] : [523.25, 659.25, 987.77];
    for (let i = 0; i < notes.length; i++) {
      this.playTone('sine', notes[i], notes[i] * 1.004, 0.24, 0.16, i * 0.065);
    }
  }

  private playDefeatTone(): void {
    if (!this.canPlay()) return;
    this.playTone('triangle', 261.63, 196.0, 0.28, 0.22, 0);
    this.playTone('triangle', 196.0, 130.81, 0.45, 0.24, 0.22);
  }
}
