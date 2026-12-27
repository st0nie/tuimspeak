/**
 * Voice processing pipeline:
 *   raw mic PCM (s16le mono 48 kHz, 960 samples / 20 ms)
 *     -> 80 Hz high-pass filter (for detection only, removes desk rumble / AC hum)
 *     -> RMS / peak & rolling low-percentile ambient noise-floor analysis
 *     -> Noise Gate / VAD (keyed on pre-AGC signal, 4.4 dB hysteresis + hangover)
 *     -> Auto Volume (AGC: time-constant attack/release, frozen while gated,
 *        per-sample linear gain ramp to prevent zipper noise, soft tanh limiter)
 *     -> active session connector
 */

import { AcousticEchoCanceller, NoiseSuppressor, PlaybackDucker } from "./dsp.ts";

export type TalkMode = "vad" | "toggle" | "ptt";

export const FRAME_MS = 20;
const SAMPLE_RATE = 48_000;

export interface VoiceTelemetry {
  /** Pre-processing raw mic RMS (0..1). */
  rawLevel: number;
  /** Post-gain/AGC output RMS (0..1). */
  level: number;
  /** Peak sample amplitude (0..1). */
  peak: number;
  /** Current AGC / effective gain multiplier. */
  gain: number;
  /** Estimated ambient background noise floor (0..1). */
  noiseFloor: number;
  /** Active gate threshold currently in use (0..1). */
  effectiveThreshold: number;
  /** Whether the noise / VAD gate is currently open. */
  gateOpen: boolean;
  /** Whether audio is actively being transmitted. */
  talking: boolean;
}

export interface VoiceEngineOptions {
  mode: TalkMode;
  threshold: number;
  hangoverMs: number;
  /** Enable Automatic Gain Control (auto volume). */
  autoVolume?: boolean;
  /** Target RMS level for AGC (0.05..0.5, default 0.16 ~ -16 dBFS). */
  autoVolumeTarget?: number;
  /** Maximum AGC boost factor (1..10, default 4.0). */
  autoVolumeMaxGain?: number;
  /** Manual input gain when autoVolume is disabled (0.1..4.0, default 1.0). */
  inputGain?: number;
  /** Adapt VAD gate threshold automatically from ambient noise floor. */
  autoGate?: boolean;
  /** Multiplier above noise floor for autoGate (default 2.5). */
  autoGateMargin?: number;
  /** Apply noise gate while in toggle/ptt mode. */
  noiseGate?: boolean;
  /** Acoustic Echo Cancellation (NLMS adaptive filter + DTD). */
  echoCancellation?: boolean;
  /** Echo Reduction (duck incoming speaker audio while talking). */
  echoReduction?: boolean;
  /** Amount in dB to lower playback while talking (default 10 dB). */
  echoReductionDb?: number;
  /** Remove steady background noise (soft downward expander). */
  noiseSuppression?: boolean;
  /** Called with each frame that should go out. */
  send: (frame: Buffer) => void;
  /** Called when the "am I talking" state flips. */
  onTalkingChange?: (talking: boolean) => void;
}

/** RMS of an s16le frame, 0..1. */
export function frameRms(frame: Buffer): number {
  const samples = frame.length >> 1;
  if (samples === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const s = frame.readInt16LE(i * 2) / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / samples);
}

/** Peak amplitude of an s16le frame, 0..1. */
export function framePeak(frame: Buffer): number {
  const samples = frame.length >> 1;
  let peak = 0;
  for (let i = 0; i < samples; i++) {
    const a = Math.abs(frame.readInt16LE(i * 2)) / 32768;
    if (a > peak) peak = a;
  }
  return peak;
}

/** Linear RMS (0..1) to dBFS (-60..0). */
export function rmsToDb(rms: number): number {
  if (rms <= 0.001) return -60;
  return Math.max(-60, Math.min(0, 20 * Math.log10(rms)));
}

/** Soft limiter above 0.90 full-scale with C1 continuity: 0.9 + 0.1 * tanh((|x|-0.9)/0.1). */
function softLimit(sample: number): number {
  const abs = Math.abs(sample);
  if (abs <= 0.9) return sample;
  const limited = 0.9 + 0.1 * Math.tanh((abs - 0.9) / 0.1);
  return sample < 0 ? -limited : limited;
}

/** Applies per-sample linearly interpolated gain + soft limiter into a new s16le Buffer. */
export function applyGainRamp(frame: Buffer, startGain: number, endGain: number, fadeIn: boolean): Buffer {
  if (!fadeIn && Math.abs(startGain - 1) < 0.005 && Math.abs(endGain - 1) < 0.005) return frame;
  const out = Buffer.allocUnsafe(frame.length);
  const samples = frame.length >> 1;
  const fadeSamples = fadeIn ? Math.min(samples, 144) : 0; // 3 ms de-click ramp on gate open
  const invLen = samples > 1 ? 1 / (samples - 1) : 0;
  for (let i = 0; i < samples; i++) {
    let g = startGain + (endGain - startGain) * (i * invLen);
    if (fadeSamples > 0 && i < fadeSamples) {
      g *= i / fadeSamples;
    }
    const s = (frame.readInt16LE(i * 2) / 32768) * g;
    const clamped = Math.max(-1, Math.min(1, softLimit(s)));
    out.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }
  return out;
}

// Frame-length-derived AGC time constants: alpha = 1 - exp(-T / tau)
const FRAME_SEC = FRAME_MS / 1000;
const AGC_MIN_GAIN = 0.25;
const AGC_ATTACK_ALPHA = 1 - Math.exp(-FRAME_SEC / 0.05); // 50 ms fast attack against loud bursts
const AGC_RELEASE_ALPHA = 1 - Math.exp(-FRAME_SEC / 1.4); // 1.4 s gentle boost (no pumping between syllables)
const HYSTERESIS_RATIO = 0.6; // ~4.4 dB hysteresis prevents gate chatter
const MIN_AUTO_GATE_THRESHOLD = 0.006;
const MAX_AUTO_GATE_THRESHOLD = 0.25;
const NOISE_WINDOW_FRAMES = 150; // 3 seconds rolling window
// 80 Hz 1st-order high-pass coefficient for detection: rc = 1 / (2 * pi * 80)
const HP_ALPHA = 1 / (1 + (2 * Math.PI * 80) / SAMPLE_RATE);

export class VoiceEngine {
  mode: TalkMode;
  threshold: number;
  hangoverMs: number;
  autoVolume: boolean;
  autoVolumeTarget: number;
  autoVolumeMaxGain: number;
  inputGain: number;
  autoGate: boolean;
  autoGateMargin: number;
  noiseGate: boolean;
  echoCancellation: boolean;
  echoReduction: boolean;
  echoReductionDb: number;
  noiseSuppression: boolean;
  /** True when macOS CoreAudio VoiceProcessingIO is providing hardware AEC. */
  hardwareAec = false;

  /** Mic muted: nothing is sent, whatever the mode. */
  muted = false;
  private toggled = false;
  private holds = new Set<string>();
  /** Milliseconds of audio left in the VAD / noise gate hangover. */
  private hangoverLeft = 0;
  private talking = false;
  private gateOpenState = false;
  private readonly aec = new AcousticEchoCanceller();
  private readonly ducker = new PlaybackDucker();
  private readonly denoiser = new NoiseSuppressor();
  private gotPlaybackThisTick = false;
  /** Smoothed RMS of recent far-end playback audio (with acoustic reverb-tail decay). */
  private farEndLevel = 0;

  // High-pass detector filter state (80 Hz)
  private hpPrevIn = 0;
  private hpPrevOut = 0;

  // Rolling RMS ring buffer for 15th-percentile ambient noise floor estimation
  private readonly noiseRing: number[] = [];
  private noiseRingPos = 0;

  /** Adaptive ambient noise floor estimate (0..1). */
  noiseFloor = 0.003;
  /** Current AGC / effective gain multiplier. */
  currentGain = 1;
  private prevAppliedGain = 1;
  /** Latest pre-gain raw RMS, 0..1. */
  rawLevel = 0;
  /** Latest post-gain output RMS, 0..1. */
  level = 0;
  /** Latest peak amplitude, 0..1. */
  peak = 0;
  /** Active gate threshold (manual or auto-derived). */
  effectiveThreshold: number;

  constructor(private readonly options: VoiceEngineOptions) {
    this.mode = options.mode;
    this.threshold = options.threshold;
    this.hangoverMs = options.hangoverMs;
    this.autoVolume = options.autoVolume ?? false;
    this.autoVolumeTarget = options.autoVolumeTarget ?? 0.16;
    this.autoVolumeMaxGain = options.autoVolumeMaxGain ?? 4.0;
    this.inputGain = options.inputGain ?? 1.0;
    this.autoGate = options.autoGate ?? false;
    this.autoGateMargin = options.autoGateMargin ?? 2.5;
    this.noiseGate = options.noiseGate ?? false;
    this.echoCancellation = options.echoCancellation ?? false;
    this.echoReduction = options.echoReduction ?? false;
    this.echoReductionDb = options.echoReductionDb ?? 10;
    this.noiseSuppression = options.noiseSuppression ?? false;
    this.effectiveThreshold = this.threshold;
  }

  /**
   * Process an outgoing speaker playback frame (stereo 48 kHz s16le):
   * feeds the far-end AEC reference and optionally applies Echo Reduction ducking.
   */
  processPlayback(stereoPcm: Buffer): Buffer {
    const out = this.ducker.process(stereoPcm, this.echoReduction, this.talking && !this.muted, this.echoReductionDb);
    const playRms = frameRms(out);
    // Track far-end level with fast rise so VAD echo guard engages immediately when someone talks.
    this.farEndLevel = Math.max(playRms, this.farEndLevel * 0.85);
    this.gotPlaybackThisTick = true;
    if (this.echoCancellation && !this.hardwareAec) {
      this.aec.feedPlayback(out);
    }
    return out;
  }

  /** Flip toggle-to-talk. No effect on the VAD gate. */
  toggle(): boolean {
    this.toggled = !this.toggled;
    return this.toggled;
  }

  get isToggled(): boolean {
    return this.toggled;
  }

  /** Start/stop a hold-to-talk source ("mouse", "key"); works in every mode. */
  setHold(source: string, held: boolean): void {
    if (held) this.holds.add(source);
    else this.holds.delete(source);
  }

  /** Window lost focus: drop everything that could leave us stuck talking. */
  releaseAll(): void {
    this.holds.clear();
    this.toggled = false;
    this.setTalking(false);
  }

  get isTalking(): boolean {
    return this.talking;
  }

  get isGateOpen(): boolean {
    return this.gateOpenState;
  }

  telemetry(): VoiceTelemetry {
    return {
      rawLevel: this.rawLevel,
      level: this.level,
      peak: this.peak,
      gain: Math.round(this.currentGain * 100) / 100,
      noiseFloor: this.noiseFloor,
      effectiveThreshold: this.effectiveThreshold,
      gateOpen: this.gateOpenState,
      talking: this.talking,
    };
  }

  /** 80 Hz high-pass filtered RMS for VAD/noise-floor detection (ignores desk thumps & hum). */
  private detectionRms(frame: Buffer): number {
    const samples = frame.length >> 1;
    if (samples === 0) return 0;
    let sum = 0;
    let prevIn = this.hpPrevIn;
    let prevOut = this.hpPrevOut;
    for (let i = 0; i < samples; i++) {
      const x = frame.readInt16LE(i * 2) / 32768;
      const y = HP_ALPHA * (prevOut + x - prevIn);
      prevIn = x;
      prevOut = y;
      sum += y * y;
    }
    this.hpPrevIn = prevIn;
    this.hpPrevOut = prevOut;
    return Math.sqrt(sum / samples);
  }

  private updateNoiseFloor(rms: number): void {
    if (this.noiseRing.length < NOISE_WINDOW_FRAMES) {
      this.noiseRing.push(rms);
    } else {
      this.noiseRing[this.noiseRingPos] = rms;
      this.noiseRingPos = (this.noiseRingPos + 1) % NOISE_WINDOW_FRAMES;
    }
    // Compute 15th percentile of recent frames every update (150 floats sorts in <5 us).
    const sorted = [...this.noiseRing].sort((a, b) => a - b);
    const p15 = sorted[Math.floor(sorted.length * 0.15)] ?? rms;
    const clamped = Math.max(0.0005, Math.min(0.15, p15));
    // Smooth transitions so noise floor moves steadily even if a fan switches on.
    const alpha = clamped < this.noiseFloor ? 0.2 : 0.06;
    this.noiseFloor += (clamped - this.noiseFloor) * alpha;
  }

  /** Feed one captured 20 ms frame. Frame-count based, so it is deterministic in tests. */
  push(frame: Buffer): void {
    let working = frame;
    if (!this.gotPlaybackThisTick) {
      // Decay far-end envelope over ~260 ms to cover speaker + room acoustic tail.
      this.farEndLevel *= 0.86;
      if (this.farEndLevel < 0.001) this.farEndLevel = 0;
      if (this.echoCancellation && !this.hardwareAec) this.aec.decayReference();
    }
    this.gotPlaybackThisTick = false;
    if (this.echoCancellation && !this.hardwareAec) {
      working = this.aec.processCapture(working);
    }

    const rawRms = frameRms(working);
    const detRms = this.detectionRms(working);
    this.rawLevel = rawRms;
    this.peak = framePeak(working);

    // Track ambient noise floor continuously using rolling 15th percentile.
    this.updateNoiseFloor(detRms);

    // Background noise suppression (soft downward expander near ambient noise floor).
    if (this.noiseSuppression) {
      working = this.denoiser.process(working, detRms, this.noiseFloor);
    }

    // Active noise-gate threshold (always keyed on pre-AGC signal).
    let gateThreshold = this.autoGate
      ? Math.max(MIN_AUTO_GATE_THRESHOLD, Math.min(MAX_AUTO_GATE_THRESHOLD, Math.max(this.threshold * 0.5, this.noiseFloor * this.autoGateMargin)))
      : this.threshold;

    // Far-End Echo Guard: while others are speaking through your speakers, require
    // stronger local speech energy to initially open VAD so residual echo never triggers talk.
    if (this.echoCancellation && this.farEndLevel > 0.012) {
      const guardRatio = this.hardwareAec ? 0.22 : 0.65;
      gateThreshold = Math.max(gateThreshold, Math.min(0.28, this.farEndLevel * guardRatio));
    }
    this.effectiveThreshold = gateThreshold;

    // Evaluate noise/VAD gate with 4.4 dB hysteresis + hangover.
    const holdThreshold = this.gateOpenState ? gateThreshold * HYSTERESIS_RATIO : gateThreshold;
    const aboveGate = detRms >= holdThreshold;
    if (aboveGate) {
      this.hangoverLeft = this.hangoverMs;
    } else {
      this.hangoverLeft = Math.max(0, this.hangoverLeft - FRAME_MS);
    }
    const wasGateOpen = this.gateOpenState;
    const gateOpen = aboveGate || this.hangoverLeft > 0;
    this.gateOpenState = gateOpen;

    // Determine whether transmission is open according to talkMode & holds.
    let open: boolean;
    if (this.holds.size > 0) {
      open = this.noiseGate ? gateOpen : true;
    } else if (this.mode === "toggle" || this.mode === "ptt") {
      open = this.toggled && (!this.noiseGate || gateOpen);
    } else {
      open = gateOpen;
    }
    open &&= !this.muted;

    // Compute gain: AGC is frozen while gate is closed so silence never boosts background noise.
    const startGain = this.prevAppliedGain;
    let endGain: number;
    if (this.autoVolume) {
      if (gateOpen && rawRms > Math.max(this.noiseFloor * 1.25, 0.003)) {
        const desired = Math.max(AGC_MIN_GAIN, Math.min(this.autoVolumeMaxGain, this.autoVolumeTarget / rawRms));
        const alpha = desired < this.currentGain ? AGC_ATTACK_ALPHA : AGC_RELEASE_ALPHA;
        this.currentGain += (desired - this.currentGain) * alpha;
      }
      endGain = this.currentGain;
    } else {
      this.currentGain = this.inputGain;
      endGain = this.inputGain;
    }
    this.prevAppliedGain = endGain;

    const fadeIn = open && !this.talking && !wasGateOpen;
    const outFrame = applyGainRamp(working, startGain, endGain, fadeIn);
    this.level = Math.min(1, rawRms * endGain);

    this.setTalking(open);
    if (open) this.options.send(outFrame);
  }

  private setTalking(talking: boolean): void {
    if (talking === this.talking) return;
    this.talking = talking;
    if (!talking) this.hangoverLeft = 0;
    this.options.onTalkingChange?.(talking);
  }
}
