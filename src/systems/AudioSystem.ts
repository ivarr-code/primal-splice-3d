import type { AnimalId } from '../data/animals';
import type { EventBus } from '../core/EventBus';

const AUDIO_MUTE_STORAGE_KEY = 'primal_splice_audio_muted_v1';

// Warm organic pentatonic/Lydian wilderness chords (daytime, frequencies in Hz)
const DAY_AMBIENT_CHORDS: readonly (readonly number[])[] = [
  [130.81, 196.0, 246.94, 293.66], // Cmaj9
  [146.83, 220.0, 261.63, 329.63], // Dm9
  [110.0, 164.81, 220.0, 293.66],  // Am11
  [174.61, 220.0, 261.63, 329.63], // Fmaj7
];

// Mysterious cool Dorian/minor pads (nighttime, frequencies in Hz)
const NIGHT_AMBIENT_CHORDS: readonly (readonly number[])[] = [
  [110.0, 164.81, 207.65, 246.94], // Am(maj9) / nocturnal
  [98.0, 146.83, 196.0, 233.08],   // Gm7
  [87.31, 130.81, 174.61, 220.0],  // Fmaj7 dark
  [123.47, 164.81, 196.0, 246.94], // Em/B haunting
];

/**
 * Zero-asset procedural Web Audio API synthesizer for Primal Splice.
 * Safely unlocks AudioContext on the first user gesture, synthesizes distinct
 * gameplay SFX via EventBus subscriptions, plays a gentle ambient wilderness BGM pad,
 * and persists Mute state in localStorage.
 */
export class AudioSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted: boolean;
  private isNightAtmosphere = false;
  private bgmTimerId: number | null = null;
  private chordIndex = 0;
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
      this.events.on('combat:damage', ({ target, kind }) => {
        if (target === 'player') {
          this.playPlayerHurt();
        } else if (kind === 'bleed' || kind === 'poison') {
          this.playDotTick(kind === 'poison');
        } else {
          this.playHitImpact(kind === 'crit' || kind === 'skill');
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
      this.events.on('mutation:roarSfx', ({ tier, isApex }) => this.playMutationRoar(tier, isApex)),
      this.events.on('skill:used', ({ animal }) => this.playSkillSfx(animal.id)),
      this.events.on('player:died', () => this.playDefeatTone()),
      this.events.on('time:phaseChanged', ({ isNight }) => {
        this.isNightAtmosphere = isNight;
      }),
      this.events.on('codex:unlock', ({ kind }) => this.playCodexUnlockChime(kind === 'achievement')),
    );
  }

  isMuted(): boolean {
    return this.muted;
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
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.85, now, 0.03);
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

    if (this.bgmTimerId !== null) {
      window.clearInterval(this.bgmTimerId);
      this.bgmTimerId = null;
    }

    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;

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
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.85;
        this.masterGain.connect(this.ctx.destination);

        this.sfxGain = this.ctx.createGain();
        this.sfxGain.gain.value = 0.65;
        this.sfxGain.connect(this.masterGain);

        this.bgmGain = this.ctx.createGain();
        this.bgmGain.gain.value = 0.14;
        this.bgmGain.connect(this.masterGain);

        this.noiseBuffer = this.createNoiseBuffer(this.ctx);
        this.startAmbientBgm();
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
    return !this.muted && this.ctx !== null && this.sfxGain !== null && this.ctx.state === 'running';
  }

  private readStoredMute(): boolean {
    try {
      return window.localStorage.getItem(AUDIO_MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.4);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private startAmbientBgm(): void {
    if (this.bgmTimerId !== null) return;
    // Play initial warm pad gently, then progress every 4.8 seconds
    this.playAmbientChord();
    this.bgmTimerId = window.setInterval(() => {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      this.playAmbientChord();
    }, 4800);
  }

  private playAmbientChord(): void {
    if (!this.ctx || !this.bgmGain || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const palette = this.isNightAtmosphere ? NIGHT_AMBIENT_CHORDS : DAY_AMBIENT_CHORDS;
    const chord = palette[this.chordIndex % palette.length];
    this.chordIndex++;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const baseCut = this.isNightAtmosphere ? 240 : 340;
    const peakCut = this.isNightAtmosphere ? 370 : 520;
    filter.frequency.setValueAtTime(baseCut, now);
    filter.frequency.linearRampToValueAtTime(peakCut, now + 2.4);
    filter.frequency.linearRampToValueAtTime(baseCut * 0.9, now + 5.2);
    filter.connect(this.bgmGain);

    for (let i = 0; i < chord.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(chord[i], now);
      osc.detune.setValueAtTime((i % 2 === 0 ? -4 : 4), now);

      const peak = i === 0 ? 0.24 : 0.12;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 1.6);
      gain.gain.linearRampToValueAtTime(peak * 0.7, now + 3.8);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 5.4);

      osc.connect(gain);
      gain.connect(filter);
      osc.start(now);
      osc.stop(now + 5.5);
    }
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
    // Heavy double heartbeat thump + tense organic distortion groan
    this.playTone('sine', 96, 38, 0.2, 0.42, 0);
    this.playTone('sine', 84, 34, 0.18, 0.36, 0.22);
    if (!fast) {
      this.playTone('sine', 102, 36, 0.2, 0.44, 0.56);
      this.playTone('sine', 88, 32, 0.2, 0.38, 0.76);
    }
    this.playTone('sawtooth', 148, 86, fast ? 0.34 : 0.78, 0.15, 0.05);
    this.playNoiseBurst(fast ? 0.28 : 0.62, 680, 190, 0.18, 'bandpass');
  }

  private playMutationRoar(tier: 1 | 2 | 3, isApex: boolean): void {
    if (!this.canPlay()) return;
    // Primal resonant beast roar + evolutionary power chord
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
      case 'frog':
      case 'fox':
      case 'owl':
        // Agile dash / aerial leap / phantom swoop whoosh
        this.playNoiseBurst(0.18, 600, 2200, 0.22, 'bandpass');
        this.playTone('sine', 300, 740, 0.16, 0.16);
        break;
      case 'boar':
      case 'deer':
        // Heavy horn/tusk charge rumble + whoosh
        this.playNoiseBurst(0.22, 420, 1200, 0.24, 'bandpass');
        this.playTone('triangle', 165, 290, 0.2, 0.24);
        break;
      case 'cobra':
      case 'komodo':
        // Venom Spit / Septic Bite toxic hiss + resonant pop
        this.playNoiseBurst(0.16, 3400, 900, 0.24, 'bandpass');
        this.playTone('sine', 780, 310, 0.14, 0.18, 0.01);
        this.playTone('triangle', 520, 960, 0.09, 0.12, 0.06);
        break;
      case 'rhino':
      case 'gorilla':
      case 'hippo':
        // Quake Stomp / Chest Slam / River Crush heavy slam
        this.playTone('sine', 120, 36, 0.34, 0.42);
        this.playNoiseBurst(0.24, 650, 120, 0.3, 'lowpass');
        break;
      case 'turtle':
      case 'panther':
        // Shield shimmer / Shadow Stalk stealth cloak
        this.playTone('sine', 392, 523.25, 0.35, 0.22, 0);
        this.playTone('triangle', 784, 784, 0.4, 0.14, 0.04);
        break;
      case 'wolf':
      case 'bear':
      case 'tiger':
      case 'crocodile':
      case 'lion':
        // Fierce bite / heavy claw cleave / lion sovereign roar
        this.playTone('sawtooth', 220, 82, 0.22, 0.24);
        this.playNoiseBurst(0.18, 1800, 320, 0.28, 'bandpass');
        break;
      case 'scorpion':
        // Sharp venomous sting pierce
        this.playTone('sawtooth', 880, 260, 0.16, 0.2);
        this.playNoiseBurst(0.14, 3200, 950, 0.22, 'highpass');
        break;
    }
  }

  private playBossAoeSlam(aoeType: 'ground_slam' | 'venom_nova'): void {
    if (!this.canPlay()) return;
    // Deep sub-bass impact thump
    this.playTone('sine', aoeType === 'ground_slam' ? 105 : 130, 28, 0.42, 0.46);
    this.playNoiseBurst(0.32, aoeType === 'ground_slam' ? 520 : 1900, 95, 0.34, 'lowpass');
    if (aoeType === 'venom_nova') {
      this.playTone('sawtooth', 420, 145, 0.3, 0.16, 0.03);
    }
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
