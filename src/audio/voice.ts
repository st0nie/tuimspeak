/**
 * Voice gating and level pipeline for macOS:
 *   48 kHz mono s16le capture (echo-cancelled, noise-reduced & AGC'd by Apple CoreAudio VoiceProcessingIO)
 *     -> Manual Threshold VAD / Noise Gate (4.4 dB hysteresis + hangover + 3 ms de-click fade-in)
 *     -> Optional manual input gain (when Apple hardware AGC is off) + soft limiter
 *     -> active session connector
 *
 * Also handles optional TeamSpeak-style Echo Reduction (ducking incoming speaker playback while talking).
 */

export type TalkMode = "vad" | "toggle" | "ptt";

export const FRAME_MS = 20;

export interface VoiceTelemetry {
  /** Post-gain output RMS (0..1). */
  level: number;
  /** Peak sample amplitude (0..1). */
  peak: number;
  /** Active gate threshold (0..1). */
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
  /** Enable Apple VoiceProcessingIO hardware AGC. */
  autoVolume?: boolean;
  /** Manual input gain when autoVolume is disabled (0.1..4.0, default 1.0). */
  inputGain?: number;
  /** Apply noise gate while in toggle/ptt mode. */
  noiseGate?: boolean;
  /** Echo Reduction (duck incoming speaker audio while talking). */
  echoReduction?: boolean;
  /** Amount in dB to lower playback while talking (default 10 dB). */
  echoReductionDb?: number;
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

/** Soft limiter above 0.90 full-scale with C1 continuity. */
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
    if (fadeSamples > 0 && i < fadeSamples) g *= i / fadeSamples;
    const s = (frame.readInt16LE(i * 2) / 32768) * g;
    const clamped = Math.max(-1, Math.min(1, softLimit(s)));
    out.writeInt16LE(Math.round(clamped * 32767), i * 2);
  }
  return out;
}

const HYSTERESIS_RATIO = 0.6; // ~4.4 dB

export class VoiceEngine {
  mode: TalkMode;
  threshold: number;
  hangoverMs: number;
  autoVolume: boolean;
  inputGain: number;
  noiseGate: boolean;
  echoReduction: boolean;
  echoReductionDb: number;

  /** Mic muted: nothing is sent, whatever the mode. */
  muted = false;
  private toggled = false;
  private holds = new Set<string>();
  private hangoverLeft = 0;
  private talking = false;
  private gateOpenState = false;
  private duckGain = 1.0;
  private prevAppliedGain = 1;

  level = 0;
  peak = 0;

  constructor(private readonly options: VoiceEngineOptions) {
    this.mode = options.mode;
    this.threshold = options.threshold;
    this.hangoverMs = options.hangoverMs;
    this.autoVolume = options.autoVolume ?? true;
    this.inputGain = options.inputGain ?? 1.0;
    this.noiseGate = options.noiseGate ?? false;
    this.echoReduction = options.echoReduction ?? false;
    this.echoReductionDb = options.echoReductionDb ?? 10;
  }

  toggle(): boolean {
    this.toggled = !this.toggled;
    return this.toggled;
  }

  get isToggled(): boolean {
    return this.toggled;
  }

  setHold(source: string, held: boolean): void {
    if (held) this.holds.add(source);
    else this.holds.delete(source);
  }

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
      level: this.level,
      peak: this.peak,
      effectiveThreshold: this.threshold,
      gateOpen: this.gateOpenState,
      talking: this.talking,
    };
  }

  /**
   * Process an outgoing speaker playback frame (stereo 48 kHz s16le):
   * applies optional TeamSpeak Echo Reduction ducking while talking.
   */
  processPlayback(stereoPcm: Buffer): Buffer {
    const target =
      this.echoReduction && this.talking && !this.muted
        ? Math.pow(10, -Math.max(0, Math.min(30, this.echoReductionDb)) / 20)
        : 1.0;
    const startGain = this.duckGain;
    this.duckGain += (target - this.duckGain) * (target < this.duckGain ? 0.38 : 0.06);
    const endGain = this.duckGain;

    if (Math.abs(startGain - 1) < 0.005 && Math.abs(endGain - 1) < 0.005) {
      return stereoPcm;
    }

    const out = Buffer.allocUnsafe(stereoPcm.length);
    const frames = stereoPcm.length >> 2;
    const inv = frames > 1 ? 1 / (frames - 1) : 0;
    for (let i = 0; i < frames; i++) {
      const g = startGain + (endGain - startGain) * (i * inv);
      const off = i * 4;
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(stereoPcm.readInt16LE(off) * g))), off);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(stereoPcm.readInt16LE(off + 2) * g))), off + 2);
    }
    return out;
  }

  /** Feed one captured 20 ms frame. Frame-count based, so it is deterministic in tests. */
  push(frame: Buffer): void {
    const startGain = this.prevAppliedGain;
    const endGain = this.autoVolume ? 1 : this.inputGain;
    this.prevAppliedGain = endGain;

    const rawRms = frameRms(frame);
    const effectiveRms = Math.min(1, rawRms * endGain);
    this.level = effectiveRms;
    this.peak = Math.min(1, framePeak(frame) * endGain);

    const holdThreshold = this.gateOpenState ? this.threshold * HYSTERESIS_RATIO : this.threshold;
    const aboveGate = effectiveRms >= holdThreshold;
    if (aboveGate) this.hangoverLeft = this.hangoverMs;
    else this.hangoverLeft = Math.max(0, this.hangoverLeft - FRAME_MS);

    const wasGateOpen = this.gateOpenState;
    const gateOpen = aboveGate || this.hangoverLeft > 0;
    this.gateOpenState = gateOpen;

    let open: boolean;
    if (this.holds.size > 0) {
      open = this.noiseGate ? gateOpen : true;
    } else if (this.mode === "toggle" || this.mode === "ptt") {
      open = this.toggled && (!this.noiseGate || gateOpen);
    } else {
      open = gateOpen;
    }
    open &&= !this.muted;

    const fadeIn = open && !this.talking && !wasGateOpen;
    const outFrame = applyGainRamp(frame, startGain, endGain, fadeIn);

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
