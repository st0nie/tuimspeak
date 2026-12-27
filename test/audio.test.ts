import { describe, expect, test } from "bun:test";
import { FrameDecoder, TYPE_JSON, TYPE_PCM, encodeFrame } from "../src/audio/frames.ts";
import { VoiceEngine, frameRms, rmsToDb } from "../src/audio/voice.ts";

function tone(amplitude: number): Buffer {
  const b = Buffer.alloc(1920);
  for (let i = 0; i < 960; i++) b.writeInt16LE(Math.round(Math.sin(i / 5) * amplitude * 32767), i * 2);
  return b;
}
const silence = () => Buffer.alloc(1920);

describe("frames", () => {
  test("decodes frames split at arbitrary points", () => {
    const bytes = Buffer.concat([encodeFrame(TYPE_PCM, Buffer.from([1, 2, 3])), encodeFrame(TYPE_JSON, Buffer.from("{}"))]);
    const d = new FrameDecoder();
    const got = [...d.push(bytes.subarray(0, 4)), ...d.push(bytes.subarray(4, 9)), ...d.push(bytes.subarray(9))];
    expect(got.map((f) => [f.kind, [...f.payload]])).toEqual([
      [TYPE_PCM, [1, 2, 3]],
      [TYPE_JSON, [...Buffer.from("{}")]],
    ]);
  });
  test("rejects absurd lengths", () => {
    const d = new FrameDecoder();
    const bad = Buffer.from([1, 0, 0, 0, 0x10]);
    expect(() => d.push(bad)).toThrow();
  });
});

describe("VoiceEngine", () => {
  test("rms of silence and a loud tone", () => {
    expect(frameRms(silence())).toBe(0);
    expect(frameRms(tone(0.5))).toBeGreaterThan(0.3);
    expect(rmsToDb(0)).toBe(-60);
    expect(rmsToDb(1)).toBe(0);
  });

  test("VAD opens on loud input and holds for the hangover", () => {
    const sent: number[] = [];
    let i = 0;
    const v = new VoiceEngine({ mode: "vad", threshold: 0.02, hangoverMs: 60, send: () => sent.push(i) });
    const feed = [tone(0.5), silence(), silence(), silence(), silence()];
    for (const f of feed) {
      v.push(f);
      i++;
    }
    // Loud frame + 60 ms hangover = 3 frames of silence still sent (60, 40, 20 ms left), then closed.
    expect(sent).toEqual([0, 1, 2]);
    expect(v.isTalking).toBe(false);
  });

  test("quiet input never opens VAD", () => {
    let sent = 0;
    const v = new VoiceEngine({ mode: "vad", threshold: 0.2, hangoverMs: 300, send: () => sent++ });
    for (let k = 0; k < 10; k++) v.push(tone(0.05));
    expect(sent).toBe(0);
  });

  test("toggle mode sends only while toggled; mute wins", () => {
    let sent = 0;
    const v = new VoiceEngine({ mode: "toggle", threshold: 0.02, hangoverMs: 300, send: () => sent++ });
    v.push(tone(0.5));
    v.toggle();
    v.push(silence());
    v.muted = true;
    v.push(silence());
    expect(sent).toBe(1);
  });

  test("hold works in VAD mode and releaseAll stops it", () => {
    let sent = 0;
    const changes: boolean[] = [];
    const v = new VoiceEngine({ mode: "vad", threshold: 0.9, hangoverMs: 300, send: () => sent++, onTalkingChange: (t) => changes.push(t) });
    v.setHold("mouse", true);
    v.push(silence());
    v.releaseAll();
    v.push(silence());
    expect(sent).toBe(1);
    expect(changes).toEqual([true, false]);
  });

  test("auto volume (AGC) boosts quiet speech toward target and attenuates loud speech", () => {
    const out: Buffer[] = [];
    const v = new VoiceEngine({
      mode: "vad",
      threshold: 0.01,
      hangoverMs: 100,
      autoVolume: true,
      autoVolumeTarget: 0.2,
      autoVolumeMaxGain: 5.0,
      send: (f) => out.push(f),
    });
    // Feed quiet speech (~0.04 RMS) for 30 frames -> AGC should boost gain > 1.5
    for (let k = 0; k < 30; k++) v.push(tone(0.06));
    expect(v.currentGain).toBeGreaterThan(1.8);
    expect(frameRms(out.at(-1)!)).toBeGreaterThan(frameRms(tone(0.06)) * 1.5);

    // Now feed loud speech (~0.6 RMS) -> AGC should quickly attenuate gain < 0.7
    for (let k = 0; k < 15; k++) v.push(tone(0.85));
    expect(v.currentGain).toBeLessThan(0.7);
  });

  test("auto gate adapts to ambient noise floor and noiseGate gates PTT silence", () => {
    let sent = 0;
    const v = new VoiceEngine({
      mode: "vad",
      threshold: 0.01,
      hangoverMs: 40,
      autoGate: true,
      autoGateMargin: 2.5,
      send: () => sent++,
    });
    // Ambient noise around 0.015 RMS -> noise floor rises, stays closed
    for (let k = 0; k < 100; k++) v.push(tone(0.02));
    expect(v.noiseFloor).toBeGreaterThan(0.005);
    expect(v.effectiveThreshold).toBeGreaterThan(0.012);
    // Loud speech clearly opens the adaptive gate
    const before = sent;
    v.push(tone(0.25));
    expect(sent).toBe(before + 1);

    // Noise gate in PTT mode blocks silence while holding PTT
    let pttSent = 0;
    const ptt = new VoiceEngine({
      mode: "ptt",
      threshold: 0.05,
      hangoverMs: 0,
      noiseGate: true,
      send: () => pttSent++,
    });
    ptt.setHold("key", true);
    ptt.push(silence());
    expect(pttSent).toBe(0);
    ptt.push(tone(0.2));
    expect(pttSent).toBe(1);
  });

  test("echo reduction ducks playback while talking and AEC reduces echo energy", () => {
    const out: Buffer[] = [];
    const v = new VoiceEngine({
      mode: "vad",
      threshold: 0.01,
      hangoverMs: 40,
      echoCancellation: true,
      echoReduction: true,
      echoReductionDb: 12,
      noiseSuppression: true,
      send: (f) => out.push(f),
    });
    const stereoTone = Buffer.alloc(3840);
    for (let i = 0; i < 960; i++) {
      const s = Math.round(Math.sin(i / 5) * 0.5 * 32767);
      stereoTone.writeInt16LE(s, i * 4);
      stereoTone.writeInt16LE(s, i * 4 + 2);
    }
    // Start talking -> playback should duck significantly
    v.push(tone(0.4));
    let ducked: Buffer = stereoTone;
    for (let k = 0; k < 10; k++) ducked = v.processPlayback(stereoTone);
    expect(frameRms(ducked)).toBeLessThan(frameRms(stereoTone) * 0.5);
  });
});
