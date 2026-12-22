import type * as THREE from 'three';
import type { Animal } from '../entities/Animal';

export type MusicThreatState = 'CALM' | 'TENSE' | 'INTENSE' | 'BOSS';

const STATE_RANK: Readonly<Record<MusicThreatState, number>> = {
  CALM: 0,
  TENSE: 1,
  INTENSE: 2,
  BOSS: 3,
};

const LAYER_TARGETS: Readonly<
  Record<MusicThreatState, { calm: number; tense: number; intense: number; boss: number }>
> = {
  CALM: { calm: 1.0, tense: 0.0, intense: 0.0, boss: 0.0 },
  TENSE: { calm: 0.3, tense: 1.0, intense: 0.0, boss: 0.0 },
  INTENSE: { calm: 0.0, tense: 0.42, intense: 1.0, boss: 0.0 },
  BOSS: { calm: 0.0, tense: 0.0, intense: 0.32, boss: 1.0 },
};

// Warm Lydian/pentatonic wilderness chords (CALM daytime)
const DAY_CALM_CHORDS: readonly (readonly number[])[] = [
  [130.81, 196.0, 246.94, 293.66], // Cmaj9
  [146.83, 220.0, 261.63, 329.63], // Dm9
  [110.0, 164.81, 220.0, 293.66],  // Am11
  [174.61, 220.0, 261.63, 329.63], // Fmaj7
];

// Soft mysterious nocturnal chords (CALM nighttime)
const NIGHT_CALM_CHORDS: readonly (readonly number[])[] = [
  [110.0, 164.81, 207.65, 246.94],
  [98.0, 146.83, 196.0, 233.08],
  [87.31, 130.81, 174.61, 220.0],
  [123.47, 164.81, 196.0, 246.94],
];

// Tense minor bass roots (D minor / Phrygian tension)
const TENSE_BASS = [73.42, 73.42, 87.31, 65.41, 73.42, 73.42, 82.41, 65.41];
// Intense Tier 3 driving arpeggio notes (D minor urgent)
const INTENSE_ARP = [146.83, 174.61, 220.0, 261.63, 220.0, 174.61, 164.81, 220.0];
// Boss war ostinato notes (C# / D Phrygian epic)
const BOSS_OSTINATO = [146.83, 155.56, 220.0, 155.56, 146.83, 233.08, 220.0, 174.61];

const EVAL_INTERVAL_SEC = 0.3;
const DEESCALATE_HYSTERESIS_SEC = 5.0;
const CROSSFADE_TIME_CONSTANT = 0.6; // ~1.8s smooth exponential crossfade

/**
 * 4-level adaptive Web Audio Music Director:
 * - CALM: exploration & Tier 1 encounters (organic warm day / nocturnal mystery)
 * - TENSE: Tier 2 fights/chases (rhythmic percussion + pulsing minor bass)
 * - INTENSE: Tier 3 fights/chases (dense drums + driving synth brass + urgent ostinato)
 * - BOSS: Biome Bosses & Phase 11 Rival Chimera hook (heavy war drums + epic sub-bass)
 * Features 1.8s layer crossfades, 5s de-escalation hysteresis, and smooth 35% ducking.
 */
export class MusicDirector {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private masterBus: GainNode | null = null;
  private duckGain: GainNode | null = null;
  private calmGain: GainNode | null = null;
  private tenseGain: GainNode | null = null;
  private intenseGain: GainNode | null = null;
  private bossGain: GainNode | null = null;

  private currentState: MusicThreatState = 'CALM';
  private pendingDownState: MusicThreatState | null = null;
  private deescalateTimer = 0;
  private evalAccum = 0;

  private rivalEncounterActive = false;
  private isNight = false;
  private isDucked = false;
  private volume = 0.7;

  private stepTimerId: number | null = null;
  private stepCount = 0;
  private chordIndex = 0;
  private enabled = false;

  /** Attaches to the shared AudioContext and master destination (Compressor). */
  attach(ctx: AudioContext, destination: AudioNode, noiseBuffer: AudioBuffer): void {
    if (this.ctx === ctx) return;
    this.ctx = ctx;
    this.noiseBuffer = noiseBuffer;

    this.masterBus = ctx.createGain();
    this.masterBus.gain.value = 0.22 * this.volume;

    this.duckGain = ctx.createGain();
    this.duckGain.gain.value = this.isDucked ? 0.35 : 1.0;

    this.calmGain = ctx.createGain();
    this.tenseGain = ctx.createGain();
    this.intenseGain = ctx.createGain();
    this.bossGain = ctx.createGain();

    const weights = LAYER_TARGETS[this.currentState];
    this.calmGain.gain.value = weights.calm;
    this.tenseGain.gain.value = weights.tense;
    this.intenseGain.gain.value = weights.intense;
    this.bossGain.gain.value = weights.boss;

    this.calmGain.connect(this.duckGain);
    this.tenseGain.connect(this.duckGain);
    this.intenseGain.connect(this.duckGain);
    this.bossGain.connect(this.duckGain);
    this.duckGain.connect(this.masterBus);
    this.masterBus.connect(destination);

    this.enabled = true;
    this.startScheduler();
  }

  getState(): MusicThreatState {
    return this.currentState;
  }

  /** Public hook ready for Phase 11 Rival Chimera & Prime Sovereign encounters. */
  setRivalEncounter(active: boolean): void {
    this.rivalEncounterActive = active;
    if (active) {
      this.transitionTo('BOSS');
    }
  }

  setNightMode(isNight: boolean): void {
    this.isNight = isNight;
  }

  /** Smoothly ducks BGM to ~35% during Mutation Cutscene, Pause, or Codex modals. */
  setDucked(ducked: boolean): void {
    if (this.isDucked === ducked) return;
    this.isDucked = ducked;
    if (this.ctx && this.duckGain) {
      const now = this.ctx.currentTime;
      this.duckGain.gain.cancelScheduledValues(now);
      this.duckGain.gain.setTargetAtTime(ducked ? 0.35 : 1.0, now, 0.14);
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.ctx && this.masterBus) {
      const now = this.ctx.currentTime;
      this.masterBus.gain.cancelScheduledValues(now);
      this.masterBus.gain.setTargetAtTime(0.22 * this.volume, now, 0.05);
    }
  }

  resetToCalm(): void {
    this.rivalEncounterActive = false;
    this.deescalateTimer = 0;
    this.pendingDownState = null;
    this.transitionTo('CALM');
  }

  /** Evaluates active threat around the player every ~0.3s with 5s de-escalation hysteresis. */
  update(dt: number, playerPos: THREE.Vector3, animals: readonly Animal[], isPlaying: boolean): void {
    if (!isPlaying) {
      if (this.currentState !== 'CALM') {
        this.transitionTo('CALM');
      }
      return;
    }

    this.evalAccum += dt;
    if (this.evalAccum < EVAL_INTERVAL_SEC) return;
    const stepDt = this.evalAccum;
    this.evalAccum = 0;

    const desired = this.computeThreatState(playerPos, animals);
    const curRank = STATE_RANK[this.currentState];
    const desRank = STATE_RANK[desired];

    if (desRank > curRank) {
      // Escalate immediately with smooth 1.8s crossfade
      this.deescalateTimer = 0;
      this.pendingDownState = null;
      this.transitionTo(desired);
    } else if (desRank < curRank) {
      // Hold tension for ~5 seconds before gradually calming down
      this.pendingDownState = desired;
      this.deescalateTimer += stepDt;
      if (this.deescalateTimer >= DEESCALATE_HYSTERESIS_SEC) {
        this.deescalateTimer = 0;
        const target = this.pendingDownState;
        this.pendingDownState = null;
        this.transitionTo(target);
      }
    } else {
      this.deescalateTimer = 0;
      this.pendingDownState = null;
    }
  }

  dispose(): void {
    this.enabled = false;
    if (this.stepTimerId !== null) {
      window.clearInterval(this.stepTimerId);
      this.stepTimerId = null;
    }
    this.ctx = null;
  }

  private computeThreatState(playerPos: THREE.Vector3, animals: readonly Animal[]): MusicThreatState {
    if (this.rivalEncounterActive) return 'BOSS';

    let highest: MusicThreatState = 'CALM';
    const px = playerPos.x;
    const pz = playerPos.z;

    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      if (!a.alive) continue;

      const dx = a.position.x - px;
      const dz = a.position.z - pz;
      const distSq = dx * dx + dz * dz;
      const engaged =
        a.aiState === 'chase' ||
        a.aiState === 'telegraph' ||
        a.aiState === 'aoe_telegraph' ||
        a.provoked;

      if (a.data.isBoss) {
        // Boss nearby (<= 30u) or actively engaged triggers epic BOSS music
        if (distSq <= 30 * 30 || (engaged && distSq <= 44 * 44)) {
          return 'BOSS';
        }
        continue;
      }

      if (!engaged || distSq > 36 * 36) continue;

      if (a.data.tier === 3) {
        if (STATE_RANK.INTENSE > STATE_RANK[highest]) highest = 'INTENSE';
      } else if (a.data.tier === 2) {
        if (STATE_RANK.TENSE > STATE_RANK[highest]) highest = 'TENSE';
      }
      // Tier 1 stays CALM by design
    }

    return highest;
  }

  private transitionTo(next: MusicThreatState): void {
    if (this.currentState === next) return;
    this.currentState = next;

    if (!this.ctx || !this.calmGain || !this.tenseGain || !this.intenseGain || !this.bossGain) {
      return;
    }

    const now = this.ctx.currentTime;
    const w = LAYER_TARGETS[next];
    this.calmGain.gain.cancelScheduledValues(now);
    this.tenseGain.gain.cancelScheduledValues(now);
    this.intenseGain.gain.cancelScheduledValues(now);
    this.bossGain.gain.cancelScheduledValues(now);

    this.calmGain.gain.setTargetAtTime(w.calm, now, CROSSFADE_TIME_CONSTANT);
    this.tenseGain.gain.setTargetAtTime(w.tense, now, CROSSFADE_TIME_CONSTANT);
    this.intenseGain.gain.setTargetAtTime(w.intense, now, CROSSFADE_TIME_CONSTANT);
    this.bossGain.gain.setTargetAtTime(w.boss, now, CROSSFADE_TIME_CONSTANT);
  }

  private startScheduler(): void {
    if (this.stepTimerId !== null) return;
    // Trigger initial calm pad immediately
    this.triggerCalmChord();

    // 130ms eighth-note pulse (~115 BPM) cleanly synchronizes all 4 adaptive layers
    this.stepTimerId = window.setInterval(() => {
      if (!this.enabled || !this.ctx || this.ctx.state !== 'running' || this.volume <= 0.005) {
        return;
      }
      this.onMusicStep(this.stepCount++);
    }, 130);
  }

  private onMusicStep(step: number): void {
    if (!this.calmGain || !this.tenseGain || !this.intenseGain || !this.bossGain) return;

    // 1. CALM layer: warm organic wilderness pad every 32 steps (~4.16s) + soft wind chime
    if (this.calmGain.gain.value > 0.02) {
      if (step % 32 === 0) {
        this.triggerCalmChord();
      } else if (step % 16 === 8 && Math.random() < 0.55) {
        this.triggerCalmPluck();
      }
    }

    // 2. TENSE layer (Tier 2): steady low tribal tom + pulsing minor bass
    if (this.tenseGain.gain.value > 0.02) {
      const beat = step % 8;
      if (beat === 0 || beat === 3 || beat === 6) {
        this.triggerDrum(this.tenseGain, beat === 0 ? 95 : 78, 0.16, beat === 0 ? 0.34 : 0.2);
      }
      if (beat === 0 || beat === 4) {
        const freq = TENSE_BASS[Math.floor(step / 4) % TENSE_BASS.length];
        this.triggerSynthNote(this.tenseGain, 'triangle', freq, 0.44, 0.24, 340);
      }
    }

    // 3. INTENSE layer (Tier 3): dense kick/shaker percussion + driving bass/brass + urgent ostinato
    if (this.intenseGain.gain.value > 0.02) {
      const beat = step % 8;
      if (beat === 0 || beat === 2 || beat === 4 || beat === 6) {
        this.triggerDrum(this.intenseGain, beat % 4 === 0 ? 115 : 85, 0.14, beat % 4 === 0 ? 0.4 : 0.26);
      }
      if (beat % 2 === 1) {
        this.triggerPercNoise(this.intenseGain, 0.055, 2400, 0.14);
      }
      const arpNote = INTENSE_ARP[step % INTENSE_ARP.length];
      this.triggerSynthNote(this.intenseGain, 'sawtooth', arpNote, 0.14, 0.13, 680);
      if (beat === 0 || beat === 4) {
        this.triggerSynthNote(this.intenseGain, 'sawtooth', arpNote * 0.5, 0.36, 0.22, 260);
      }
    }

    // 4. BOSS layer: thunderous war drums + dramatic sub-bass + fast epic ostinato + brass horn stabs
    if (this.bossGain.gain.value > 0.02) {
      const beat = step % 8;
      if (beat === 0 || beat === 2 || beat === 3 || beat === 5 || beat === 6) {
        const isHeavy = beat === 0 || beat === 5;
        this.triggerDrum(this.bossGain, isHeavy ? 105 : 74, isHeavy ? 0.22 : 0.13, isHeavy ? 0.52 : 0.3);
      }
      if (beat === 4 || beat === 7) {
        this.triggerPercNoise(this.bossGain, 0.11, 1450, 0.24);
      }
      const ostNote = BOSS_OSTINATO[step % BOSS_OSTINATO.length];
      this.triggerSynthNote(this.bossGain, 'sawtooth', ostNote, 0.12, 0.16, 980);
      if (step % 16 === 0) {
        // Dramatic sub-bass pedal & low brass power fifth
        this.triggerSynthNote(this.bossGain, 'sine', 55.0, 1.85, 0.42, 180);
        this.triggerSynthNote(this.bossGain, 'sawtooth', 110.0, 0.72, 0.24, 480);
        this.triggerSynthNote(this.bossGain, 'sawtooth', 164.81, 0.72, 0.18, 620);
      }
    }
  }

  private triggerCalmChord(): void {
    if (!this.ctx || !this.calmGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const palette = this.isNight ? NIGHT_CALM_CHORDS : DAY_CALM_CHORDS;
    const chord = palette[this.chordIndex % palette.length];
    this.chordIndex++;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const baseCut = this.isNight ? 240 : 350;
    const peakCut = this.isNight ? 380 : 540;
    filter.frequency.setValueAtTime(baseCut, now);
    filter.frequency.linearRampToValueAtTime(peakCut, now + 2.1);
    filter.frequency.linearRampToValueAtTime(baseCut * 0.9, now + 4.6);
    filter.connect(this.calmGain);

    for (let i = 0; i < chord.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(chord[i], now);
      osc.detune.setValueAtTime(i % 2 === 0 ? -4 : 4, now);

      const peak = i === 0 ? 0.26 : 0.13;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 1.3);
      gain.gain.linearRampToValueAtTime(peak * 0.72, now + 3.2);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 4.7);

      osc.connect(gain);
      gain.connect(filter);
      osc.start(now);
      osc.stop(now + 4.8);
    }
  }

  private triggerCalmPluck(): void {
    if (!this.ctx || !this.calmGain) return;
    const palette = this.isNight ? NIGHT_CALM_CHORDS : DAY_CALM_CHORDS;
    const chord = palette[(this.chordIndex + 3) % palette.length];
    const freq = chord[Math.floor(Math.random() * chord.length)] * 2;
    this.triggerSynthNote(this.calmGain, 'sine', freq, 0.65, 0.08, 1200);
  }

  private triggerDrum(dest: AudioNode, startFreq: number, duration: number, volume: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + duration);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  private triggerPercNoise(dest: AudioNode, duration: number, freq: number, volume: number): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 1.6;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(now);
    src.stop(now + duration + 0.02);
  }

  private triggerSynthNote(
    dest: AudioNode,
    type: OscillatorType,
    freq: number,
    duration: number,
    volume: number,
    cutoff: number,
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(120, cutoff * 0.45), now + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }
}
