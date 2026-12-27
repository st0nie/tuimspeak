/**
 * Speech DSP helpers for TuimSpeak (48 kHz s16le, 960 samples = 20 ms frames):
 *  - AcousticEchoCanceller: decimated (8 kHz) NLMS adaptive filter with
 *    cross-correlation delay tracking, double-talk detection (DTD), and
 *    gentle residual echo suppression.
 *  - PlaybackDucker: smooth TeamSpeak-style Echo Reduction (attenuates
 *    incoming speaker audio by N dB while the local mic is transmitting).
 *  - NoiseSuppressor: soft downward expander that attenuates steady low-level
 *    ambient noise between syllables without harsh gating.
 */

const FRAME_SAMPLES_48K = 960;
const DECIM = 6; // 48 kHz -> 8 kHz (160 samples per 20 ms frame)
const FRAME_SAMPLES_8K = FRAME_SAMPLES_48K / DECIM; // 160
const REF_HISTORY_8K = 2400; // 300 ms reference history at 8 kHz
const FILTER_TAPS = 128; // 16 ms active acoustic tail at 8 kHz (after estimated bulk delay)

export class AcousticEchoCanceller {
  private readonly refRing = new Float32Array(REF_HISTORY_8K);
  private refWrite = 0;
  private refEnergy = 0;
  private readonly weights = new Float32Array(FILTER_TAPS);
  private estimatedDelay = 320; // ~40 ms initial bulk CoreAudio roundtrip estimate
  private delayCheckCounter = 0;
  private residualGain = 1.0;

  reset(): void {
    this.refRing.fill(0);
    this.weights.fill(0);
    this.refWrite = 0;
    this.refEnergy = 0;
    this.residualGain = 1.0;
  }

  /** Feed outgoing stereo 48 kHz s16le playback frame (3840 bytes) as far-end reference. */
  feedPlayback(stereoPcm: Buffer): void {
    const frames = stereoPcm.length >> 2;
    if (frames < FRAME_SAMPLES_48K) return;
    let energySum = 0;
    for (let k = 0; k < FRAME_SAMPLES_8K; k++) {
      let acc = 0;
      const base = k * DECIM;
      for (let d = 0; d < DECIM; d++) {
        const off = (base + d) * 4;
        const l = stereoPcm.readInt16LE(off) / 32768;
        const r = stereoPcm.readInt16LE(off + 2) / 32768;
        acc += (l + r) * 0.5;
      }
      const sample = acc / DECIM;
      this.refRing[this.refWrite] = sample;
      this.refWrite = (this.refWrite + 1) % REF_HISTORY_8K;
      energySum += sample * sample;
    }
    const rms = Math.sqrt(energySum / FRAME_SAMPLES_8K);
    this.refEnergy = this.refEnergy * 0.65 + rms * 0.35;
  }

  /** Decay reference energy when no speaker playback frames arrive. */
  decayReference(): void {
    // Push 20 ms of silence into refRing so old playback ages out naturally
    for (let k = 0; k < FRAME_SAMPLES_8K; k++) {
      this.refRing[this.refWrite] = 0;
      this.refWrite = (this.refWrite + 1) % REF_HISTORY_8K;
    }
    this.refEnergy *= 0.6;
  }

  private refAt(samplesAgo: number): number {
    let idx = this.refWrite - samplesAgo;
    while (idx < 0) idx += REF_HISTORY_8K;
    return this.refRing[idx % REF_HISTORY_8K]!;
  }

  /** Coarse delay estimation (0..220 ms in 5 ms steps) when far-end is active. */
  private updateDelayEstimate(mic8k: Float32Array): void {
    let bestLag = this.estimatedDelay;
    let bestCorr = 0;
    for (let lag = 40; lag <= 1760; lag += 40) {
      let dot = 0;
      let refPow = 1e-6;
      for (let i = 0; i < FRAME_SAMPLES_8K; i += 2) {
        const r = this.refAt(FRAME_SAMPLES_8K - i + lag);
        dot += Math.abs(mic8k[i]! * r);
        refPow += r * r;
      }
      const score = dot / Math.sqrt(refPow);
      if (score > bestCorr) {
        bestCorr = score;
        bestLag = lag;
      }
    }
    if (bestCorr > 0.015 && Math.abs(bestLag - this.estimatedDelay) >= 80) {
      this.estimatedDelay = bestLag;
      this.weights.fill(0);
    }
  }

  /** Process one 48 kHz mono s16le mic capture frame (1920 bytes). Returns echo-reduced buffer. */
  processCapture(monoPcm: Buffer): Buffer {
    if (this.refEnergy < 0.004) {
      // No far-end audio playing -> pass through untouched with zero coloration
      this.residualGain += (1.0 - this.residualGain) * 0.25;
      return monoPcm;
    }

    const samples = monoPcm.length >> 1;
    if (samples < FRAME_SAMPLES_48K) return monoPcm;

    // Decimate mic signal to 8 kHz
    const mic8k = new Float32Array(FRAME_SAMPLES_8K);
    let micEnergy = 0;
    for (let k = 0; k < FRAME_SAMPLES_8K; k++) {
      let acc = 0;
      const base = k * DECIM;
      for (let d = 0; d < DECIM; d++) {
        acc += monoPcm.readInt16LE((base + d) * 2) / 32768;
      }
      const s = acc / DECIM;
      mic8k[k] = s;
      micEnergy += s * s;
    }
    const micRms = Math.sqrt(micEnergy / FRAME_SAMPLES_8K);

    // Periodically verify acoustic bulk delay while far-end is active
    if (++this.delayCheckCounter >= 12) {
      this.delayCheckCounter = 0;
      this.updateDelayEstimate(mic8k);
    }

    // Geigel-style double-talk detector: freeze adaptation if near-end clearly louder than far-end echo
    const isDoubleTalk = micRms > this.refEnergy * 0.85 && micRms > 0.04;
    const mu = isDoubleTalk ? 0.0 : 0.18;

    // Run NLMS at 8 kHz to estimate echo waveform
    const echo8k = new Float32Array(FRAME_SAMPLES_8K);
    let errEnergy = 0;
    for (let i = 0; i < FRAME_SAMPLES_8K; i++) {
      let y = 0;
      let norm = 1e-4;
      const baseLag = FRAME_SAMPLES_8K - i + this.estimatedDelay;
      for (let t = 0; t < FILTER_TAPS; t++) {
        const x = this.refAt(baseLag + t);
        y += this.weights[t]! * x;
        norm += x * x;
      }
      const e = mic8k[i]! - y;
      echo8k[i] = y;
      errEnergy += e * e;
      if (mu > 0) {
        const step = (mu * e) / norm;
        for (let t = 0; t < FILTER_TAPS; t++) {
          const x = this.refAt(baseLag + t);
          this.weights[t] = Math.max(-1.5, Math.min(1.5, this.weights[t]! + step * x));
        }
      }
    }

    const errRms = Math.sqrt(errEnergy / FRAME_SAMPLES_8K);
    // Gentle Nonlinear Residual Echo Suppression (NLP) when far-end dominates and no double-talk
    const targetResidual =
      !isDoubleTalk && errRms < this.refEnergy * 0.35
        ? Math.max(0.18, errRms / Math.max(this.refEnergy * 0.5, 0.01))
        : 1.0;

    // Subtract linearly-upsampled echo estimate + apply smooth residual suppression at 48 kHz
    const out = Buffer.allocUnsafe(monoPcm.length);
    const startRes = this.residualGain;
    this.residualGain += (targetResidual - this.residualGain) * 0.25;
    const endRes = this.residualGain;
    const invSamples = 1 / (FRAME_SAMPLES_48K - 1);

    for (let k = 0; k < FRAME_SAMPLES_8K; k++) {
      const e0 = echo8k[k]!;
      const e1 = k + 1 < FRAME_SAMPLES_8K ? echo8k[k + 1]! : e0;
      for (let d = 0; d < DECIM; d++) {
        const idx = k * DECIM + d;
        const frac = d / DECIM;
        const echoEst = e0 + (e1 - e0) * frac;
        const micSample = monoPcm.readInt16LE(idx * 2) / 32768;
        const g = startRes + (endRes - startRes) * (idx * invSamples);
        const cleaned = Math.max(-1, Math.min(1, (micSample - echoEst) * g));
        out.writeInt16LE(Math.round(cleaned * 32767), idx * 2);
      }
    }
    return out;
  }
}

/**
 * TeamSpeak-style Echo Reduction (Ducking): smoothly lowers incoming speaker
 * playback volume by `reductionDb` while the local user is speaking.
 */
export class PlaybackDucker {
  private gain = 1.0;

  process(stereoPcm: Buffer, enabled: boolean, localTalking: boolean, reductionDb: number): Buffer {
    const target = enabled && localTalking ? Math.pow(10, -Math.max(0, Math.min(30, reductionDb)) / 20) : 1.0;
    const startGain = this.gain;
    // Fast duck (40 ms), smooth recovery (350 ms)
    const alpha = target < this.gain ? 0.38 : 0.06;
    this.gain += (target - this.gain) * alpha;
    const endGain = this.gain;

    if (Math.abs(startGain - 1) < 0.005 && Math.abs(endGain - 1) < 0.005) return stereoPcm;

    const out = Buffer.allocUnsafe(stereoPcm.length);
    const frames = stereoPcm.length >> 2;
    const inv = frames > 1 ? 1 / (frames - 1) : 0;
    for (let i = 0; i < frames; i++) {
      const g = startGain + (endGain - startGain) * (i * inv);
      const off = i * 4;
      const l = Math.max(-32768, Math.min(32767, Math.round(stereoPcm.readInt16LE(off) * g)));
      const r = Math.max(-32768, Math.min(32767, Math.round(stereoPcm.readInt16LE(off + 2) * g)));
      out.writeInt16LE(l, off);
      out.writeInt16LE(r, off + 2);
    }
    return out;
  }
}

/**
 * Gentle broadband background noise suppressor (soft downward expander):
 * smoothly attenuates frames near the tracked ambient noise floor by up to -14 dB
 * while leaving normal speech untouched.
 */
export class NoiseSuppressor {
  private gain = 1.0;

  process(monoPcm: Buffer, frameRmsValue: number, noiseFloor: number): Buffer {
    const snr = frameRmsValue / Math.max(noiseFloor, 0.0015);
    // Above 2.8x noise floor -> full 1.0; near noise floor -> gently expand down to 0.2 (-14 dB)
    let target = 1.0;
    if (snr < 2.8) {
      const t = Math.max(0, Math.min(1, (snr - 1.0) / 1.8));
      target = 0.2 + 0.8 * t * t;
    }
    const startGain = this.gain;
    const alpha = target > this.gain ? 0.35 : 0.12;
    this.gain += (target - this.gain) * alpha;
    const endGain = this.gain;

    if (Math.abs(startGain - 1) < 0.005 && Math.abs(endGain - 1) < 0.005) return monoPcm;

    const out = Buffer.allocUnsafe(monoPcm.length);
    const samples = monoPcm.length >> 1;
    const inv = samples > 1 ? 1 / (samples - 1) : 0;
    for (let i = 0; i < samples; i++) {
      const g = startGain + (endGain - startGain) * (i * inv);
      const s = Math.max(-32768, Math.min(32767, Math.round(monoPcm.readInt16LE(i * 2) * g)));
      out.writeInt16LE(s, i * 2);
    }
    return out;
  }
}
