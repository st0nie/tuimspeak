//! macOS Apple CoreAudio `VoiceProcessingIO` (VPIO) full-duplex engine.
//!
//! Uses Apple's hardware-synchronized `kAudioUnitSubType_VoiceProcessingIO`
//! AudioUnit (the same system echo canceller used by FaceTime and Zoom) so
//! playback on Bus 0 and microphone capture on Bus 1 share an exact hardware
//! reference clock for acoustic echo cancellation and microphone beamforming.

#![cfg(target_os = "macos")]

use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};
use serde_json::json;

use crate::playback::{BufferPolicy, PlaybackState};
use crate::{Out, Stats, FRAME_SAMPLES, RATE, SILENT_INPUT_HINT_AFTER};

type OSStatus = i32;
type AudioUnit = *mut c_void;
type AudioComponent = *mut c_void;
type AudioUnitPropertyID = u32;
type AudioUnitScope = u32;
type AudioUnitElement = u32;
type AudioUnitRenderActionFlags = u32;

const K_AUDIO_UNIT_TYPE_OUTPUT: u32 = u32::from_be_bytes(*b"auou");
const K_AUDIO_UNIT_SUBTYPE_VOICE_PROCESSING_IO: u32 = u32::from_be_bytes(*b"vpio");
const K_AUDIO_UNIT_MANUFACTURER_APPLE: u32 = u32::from_be_bytes(*b"appl");

const K_AUDIO_FORMAT_LINEAR_PCM: u32 = u32::from_be_bytes(*b"lpcm");
const K_AUDIO_FORMAT_FLAG_IS_FLOAT: u32 = 1 << 0;
const K_AUDIO_FORMAT_FLAG_IS_PACKED: u32 = 1 << 3;

const K_AUDIO_UNIT_SCOPE_GLOBAL: AudioUnitScope = 0;
const K_AUDIO_UNIT_SCOPE_INPUT: AudioUnitScope = 1;
const K_AUDIO_UNIT_SCOPE_OUTPUT: AudioUnitScope = 2;

const K_AUDIO_UNIT_PROPERTY_STREAM_FORMAT: AudioUnitPropertyID = 8;
const K_AUDIO_UNIT_PROPERTY_SET_RENDER_CALLBACK: AudioUnitPropertyID = 23;
const K_AUDIO_OUTPUT_UNIT_PROPERTY_ENABLE_IO: AudioUnitPropertyID = 2003;
const K_AUDIO_OUTPUT_UNIT_PROPERTY_SET_INPUT_CALLBACK: AudioUnitPropertyID = 2005;

const K_AU_VOICE_IO_PROPERTY_BYPASS_VOICE_PROCESSING: AudioUnitPropertyID = 2100;
const K_AU_VOICE_IO_PROPERTY_VOICE_PROCESSING_ENABLE_AGC: AudioUnitPropertyID = 2101;
const K_AU_VOICE_IO_PROPERTY_DUCK_NON_VOICE_AUDIO: AudioUnitPropertyID = 2105;

#[repr(C)]
struct AudioComponentDescription {
    component_type: u32,
    component_sub_type: u32,
    component_manufacturer: u32,
    component_flags: u32,
    component_flags_mask: u32,
}

#[repr(C)]
struct AudioStreamBasicDescription {
    m_sample_rate: f64,
    m_format_id: u32,
    m_format_flags: u32,
    m_bytes_per_packet: u32,
    m_frames_per_packet: u32,
    m_bytes_per_frame: u32,
    m_channels_per_frame: u32,
    m_bits_per_channel: u32,
    m_reserved: u32,
}

#[repr(C)]
struct AudioBuffer {
    m_number_channels: u32,
    m_data_byte_size: u32,
    m_data: *mut c_void,
}

#[repr(C)]
struct AudioBufferList {
    m_number_buffers: u32,
    m_buffers: [AudioBuffer; 1],
}

type AURenderCallback = extern "C" fn(
    in_ref_con: *mut c_void,
    io_action_flags: *mut AudioUnitRenderActionFlags,
    in_time_stamp: *const c_void,
    in_bus_number: u32,
    in_number_frames: u32,
    io_data: *mut AudioBufferList,
) -> OSStatus;

#[repr(C)]
struct AURenderCallbackStruct {
    input_proc: AURenderCallback,
    input_proc_ref_con: *mut c_void,
}

#[link(name = "AudioToolbox", kind = "framework")]
extern "C" {
    fn AudioComponentFindNext(
        in_component: AudioComponent,
        in_desc: *const AudioComponentDescription,
    ) -> AudioComponent;
    fn AudioComponentInstanceNew(
        in_component: AudioComponent,
        out_instance: *mut AudioUnit,
    ) -> OSStatus;
    fn AudioComponentInstanceDispose(in_instance: AudioUnit) -> OSStatus;
    fn AudioUnitSetProperty(
        in_unit: AudioUnit,
        in_id: AudioUnitPropertyID,
        in_scope: AudioUnitScope,
        in_element: AudioUnitElement,
        in_data: *const c_void,
        in_data_size: u32,
    ) -> OSStatus;
    fn AudioUnitInitialize(in_unit: AudioUnit) -> OSStatus;
    fn AudioUnitUninitialize(in_unit: AudioUnit) -> OSStatus;
    fn AudioOutputUnitStart(ci: AudioUnit) -> OSStatus;
    fn AudioOutputUnitStop(ci: AudioUnit) -> OSStatus;
    fn AudioUnitRender(
        in_unit: AudioUnit,
        io_action_flags: *mut AudioUnitRenderActionFlags,
        in_time_stamp: *const c_void,
        in_output_bus_number: u32,
        in_number_frames: u32,
        io_data: *mut AudioBufferList,
    ) -> OSStatus;
}

#[link(name = "AppKit", kind = "framework")]
extern "C" {
    fn NSApplicationLoad() -> bool;
}

/// Checks this LSUIElement helper bundle in with LaunchServices so macOS Control Center
/// resolves the TuimSpeak app icon for the microphone privacy indicator.
pub fn register_app_process() {
    unsafe {
        NSApplicationLoad();
    }
}

fn check(status: OSStatus, step: &str) -> Result<()> {
    if status == 0 {
        Ok(())
    } else {
        Err(anyhow!(
            "VoiceProcessingIO {step} failed (OSStatus {status})"
        ))
    }
}

fn pcm_f32_format(channels: u32) -> AudioStreamBasicDescription {
    let bpf = channels * 4;
    AudioStreamBasicDescription {
        m_sample_rate: RATE as f64,
        m_format_id: K_AUDIO_FORMAT_LINEAR_PCM,
        m_format_flags: K_AUDIO_FORMAT_FLAG_IS_FLOAT | K_AUDIO_FORMAT_FLAG_IS_PACKED,
        m_bytes_per_packet: bpf,
        m_frames_per_packet: 1,
        m_bytes_per_frame: bpf,
        m_channels_per_frame: channels,
        m_bits_per_channel: 32,
        m_reserved: 0,
    }
}

struct RenderContext {
    consumer: HeapCons<f32>,
    effects: HeapCons<f32>,
    state: PlaybackState,
    policy: BufferPolicy,
    stats: Arc<Stats>,
    scratch: Vec<f32>,
    fx: Vec<f32>,
}

struct CaptureContext {
    unit: AudioUnit,
    producer: HeapProd<f32>,
    scratch: Vec<f32>,
}

extern "C" fn output_render_cb(
    in_ref_con: *mut c_void,
    _io_action_flags: *mut AudioUnitRenderActionFlags,
    _in_time_stamp: *const c_void,
    _in_bus_number: u32,
    in_number_frames: u32,
    io_data: *mut AudioBufferList,
) -> OSStatus {
    unsafe {
        if in_ref_con.is_null() || io_data.is_null() {
            return 0;
        }
        let ctx = &mut *(in_ref_con as *mut RenderContext);
        let buf = &mut (*io_data).m_buffers[0];
        if buf.m_data.is_null() {
            return 0;
        }
        let channels = buf.m_number_channels.max(1) as usize;
        let total = (in_number_frames as usize) * channels;
        let out = std::slice::from_raw_parts_mut(buf.m_data as *mut f32, total);

        ctx.scratch.resize(total, 0.0);
        let res = ctx
            .state
            .fill(&mut ctx.consumer, &mut ctx.scratch, &ctx.policy);
        if res.underrun {
            ctx.stats.underruns.fetch_add(1, Ordering::Relaxed);
        }
        if res.skipped > 0 {
            ctx.stats.overflows.fetch_add(1, Ordering::Relaxed);
        }
        ctx.stats
            .buffered_samples
            .store(ctx.consumer.occupied_len(), Ordering::Relaxed);

        ctx.fx.resize(total, 0.0);
        let n = ctx.effects.pop_slice(&mut ctx.fx);
        ctx.fx[n..].fill(0.0);

        for ((o, v), e) in out.iter_mut().zip(&ctx.scratch).zip(&ctx.fx) {
            *o = (*v + *e).clamp(-1.0, 1.0);
        }
        buf.m_data_byte_size = (total * 4) as u32;
    }
    0
}

extern "C" fn input_capture_cb(
    in_ref_con: *mut c_void,
    io_action_flags: *mut AudioUnitRenderActionFlags,
    in_time_stamp: *const c_void,
    in_bus_number: u32,
    in_number_frames: u32,
    _io_data: *mut AudioBufferList,
) -> OSStatus {
    unsafe {
        if in_ref_con.is_null() {
            return 0;
        }
        let ctx = &mut *(in_ref_con as *mut CaptureContext);
        let frames = in_number_frames as usize;
        if ctx.scratch.len() < frames {
            ctx.scratch.resize(frames, 0.0);
        }
        let mut abl = AudioBufferList {
            m_number_buffers: 1,
            m_buffers: [AudioBuffer {
                m_number_channels: 1,
                m_data_byte_size: (frames * 4) as u32,
                m_data: ctx.scratch.as_mut_ptr() as *mut c_void,
            }],
        };
        let status = AudioUnitRender(
            ctx.unit,
            io_action_flags,
            in_time_stamp,
            in_bus_number,
            in_number_frames,
            &mut abl,
        );
        if status == 0 {
            let _ = ctx.producer.push_slice(&ctx.scratch[..frames]);
        }
        status
    }
}

pub struct VpioDuplex {
    unit: AudioUnit,
    render_ctx: *mut RenderContext,
    capture_ctx: *mut CaptureContext,
    pub playback_producer: HeapProd<f32>,
    pub effects_producer: HeapProd<f32>,
    stop: Arc<AtomicBool>,
}

impl VpioDuplex {
    pub fn start(
        tx: Sender<Out>,
        stats: Arc<Stats>,
        aec_enabled: bool,
        hw_agc: bool,
    ) -> Result<Self> {
        let desc = AudioComponentDescription {
            component_type: K_AUDIO_UNIT_TYPE_OUTPUT,
            component_sub_type: K_AUDIO_UNIT_SUBTYPE_VOICE_PROCESSING_IO,
            component_manufacturer: K_AUDIO_UNIT_MANUFACTURER_APPLE,
            component_flags: 0,
            component_flags_mask: 0,
        };
        let comp = unsafe { AudioComponentFindNext(ptr::null_mut(), &desc) };
        if comp.is_null() {
            return Err(anyhow!("Apple VoiceProcessingIO AudioComponent not found"));
        }
        let mut unit: AudioUnit = ptr::null_mut();
        check(
            unsafe { AudioComponentInstanceNew(comp, &mut unit) },
            "AudioComponentInstanceNew",
        )?;

        let result = (|| -> Result<Self> {
            // Enable input (Bus 1) and output (Bus 0)
            let enable: u32 = 1;
            check(
                unsafe {
                    AudioUnitSetProperty(
                        unit,
                        K_AUDIO_OUTPUT_UNIT_PROPERTY_ENABLE_IO,
                        K_AUDIO_UNIT_SCOPE_INPUT,
                        1,
                        &enable as *const u32 as *const c_void,
                        4,
                    )
                },
                "EnableIO input",
            )?;
            check(
                unsafe {
                    AudioUnitSetProperty(
                        unit,
                        K_AUDIO_OUTPUT_UNIT_PROPERTY_ENABLE_IO,
                        K_AUDIO_UNIT_SCOPE_OUTPUT,
                        0,
                        &enable as *const u32 as *const c_void,
                        4,
                    )
                },
                "EnableIO output",
            )?;

            // Set 48 kHz f32 formats: stereo into Bus 0 (playback), mono out of Bus 1 (capture)
            let out_fmt = pcm_f32_format(2);
            check(
                unsafe {
                    AudioUnitSetProperty(
                        unit,
                        K_AUDIO_UNIT_PROPERTY_STREAM_FORMAT,
                        K_AUDIO_UNIT_SCOPE_INPUT,
                        0,
                        &out_fmt as *const AudioStreamBasicDescription as *const c_void,
                        std::mem::size_of::<AudioStreamBasicDescription>() as u32,
                    )
                },
                "StreamFormat output",
            )?;

            let in_fmt = pcm_f32_format(1);
            check(
                unsafe {
                    AudioUnitSetProperty(
                        unit,
                        K_AUDIO_UNIT_PROPERTY_STREAM_FORMAT,
                        K_AUDIO_UNIT_SCOPE_OUTPUT,
                        1,
                        &in_fmt as *const AudioStreamBasicDescription as *const c_void,
                        std::mem::size_of::<AudioStreamBasicDescription>() as u32,
                    )
                },
                "StreamFormat input",
            )?;

            // Configure Apple VoiceProcessingIO properties
            let bypass: u32 = if aec_enabled { 0 } else { 1 };
            let _ = unsafe {
                AudioUnitSetProperty(
                    unit,
                    K_AU_VOICE_IO_PROPERTY_BYPASS_VOICE_PROCESSING,
                    K_AUDIO_UNIT_SCOPE_GLOBAL,
                    0,
                    &bypass as *const u32 as *const c_void,
                    4,
                )
            };
            let agc_flag: u32 = if hw_agc { 1 } else { 0 };
            let _ = unsafe {
                AudioUnitSetProperty(
                    unit,
                    K_AU_VOICE_IO_PROPERTY_VOICE_PROCESSING_ENABLE_AGC,
                    K_AUDIO_UNIT_SCOPE_GLOBAL,
                    0,
                    &agc_flag as *const u32 as *const c_void,
                    4,
                )
            };
            // Don't unexpectedly duck system music; TuimSpeak has its own Echo Reduction toggle.
            let duck_non_voice: u32 = 0;
            let _ = unsafe {
                AudioUnitSetProperty(
                    unit,
                    K_AU_VOICE_IO_PROPERTY_DUCK_NON_VOICE_AUDIO,
                    K_AUDIO_UNIT_SCOPE_GLOBAL,
                    0,
                    &duck_non_voice as *const u32 as *const c_void,
                    4,
                )
            };

            let samples_per_ms = (RATE as usize * 2) / 1000;
            stats
                .samples_per_ms
                .store(samples_per_ms, Ordering::Relaxed);

            let (playback_producer, playback_consumer) =
                HeapRb::<f32>::new(samples_per_ms * 1000).split();
            let (effects_producer, effects_consumer) =
                HeapRb::<f32>::new(samples_per_ms * 2000).split();
            let (cap_producer, cap_consumer) = HeapRb::<f32>::new(RATE as usize).split();

            let render_ctx = Box::into_raw(Box::new(RenderContext {
                consumer: playback_consumer,
                effects: effects_consumer,
                state: PlaybackState::default(),
                policy: BufferPolicy {
                    prebuffer: samples_per_ms * 40,
                    high_water: samples_per_ms * 200,
                    target: samples_per_ms * 60,
                },
                stats,
                scratch: Vec::with_capacity(4096),
                fx: Vec::with_capacity(4096),
            }));

            let capture_ctx = Box::into_raw(Box::new(CaptureContext {
                unit,
                producer: cap_producer,
                scratch: vec![0.0f32; 4096],
            }));

            let render_cb = AURenderCallbackStruct {
                input_proc: output_render_cb,
                input_proc_ref_con: render_ctx as *mut c_void,
            };
            check(
                unsafe {
                    AudioUnitSetProperty(
                        unit,
                        K_AUDIO_UNIT_PROPERTY_SET_RENDER_CALLBACK,
                        K_AUDIO_UNIT_SCOPE_INPUT,
                        0,
                        &render_cb as *const AURenderCallbackStruct as *const c_void,
                        std::mem::size_of::<AURenderCallbackStruct>() as u32,
                    )
                },
                "SetRenderCallback",
            )?;

            let input_cb = AURenderCallbackStruct {
                input_proc: input_capture_cb,
                input_proc_ref_con: capture_ctx as *mut c_void,
            };
            check(
                unsafe {
                    AudioUnitSetProperty(
                        unit,
                        K_AUDIO_OUTPUT_UNIT_PROPERTY_SET_INPUT_CALLBACK,
                        K_AUDIO_UNIT_SCOPE_GLOBAL,
                        0,
                        &input_cb as *const AURenderCallbackStruct as *const c_void,
                        std::mem::size_of::<AURenderCallbackStruct>() as u32,
                    )
                },
                "SetInputCallback",
            )?;

            check(unsafe { AudioUnitInitialize(unit) }, "AudioUnitInitialize")?;
            check(
                unsafe { AudioOutputUnitStart(unit) },
                "AudioOutputUnitStart",
            )?;

            let stop = Arc::new(AtomicBool::new(false));
            spawn_vpio_capture_framer(cap_consumer, tx, stop.clone());

            eprintln!("tuim-audio: started Apple VoiceProcessingIO (hardware AEC={aec_enabled})");
            Ok(Self {
                unit,
                render_ctx,
                capture_ctx,
                playback_producer,
                effects_producer,
                stop,
            })
        })();

        if result.is_err() {
            unsafe {
                AudioUnitUninitialize(unit);
                AudioComponentInstanceDispose(unit);
            }
        }
        result
    }

    pub fn set_processing(&self, aec_enabled: bool, hw_agc: bool) {
        let bypass: u32 = if aec_enabled { 0 } else { 1 };
        let agc_flag: u32 = if hw_agc { 1 } else { 0 };
        unsafe {
            AudioUnitSetProperty(
                self.unit,
                K_AU_VOICE_IO_PROPERTY_BYPASS_VOICE_PROCESSING,
                K_AUDIO_UNIT_SCOPE_GLOBAL,
                0,
                &bypass as *const u32 as *const c_void,
                4,
            );
            AudioUnitSetProperty(
                self.unit,
                K_AU_VOICE_IO_PROPERTY_VOICE_PROCESSING_ENABLE_AGC,
                K_AUDIO_UNIT_SCOPE_GLOBAL,
                0,
                &agc_flag as *const u32 as *const c_void,
                4,
            );
        }
    }

    /// Push stereo 48 kHz s16le voice playback bytes directly into VPIO Bus 0.
    pub fn play_s16(&mut self, payload: &[u8]) -> bool {
        let mut samples = Vec::with_capacity(payload.len() / 2);
        for pair in payload.as_chunks::<2>().0 {
            samples.push(i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0);
        }
        self.playback_producer.push_slice(&samples) == samples.len()
    }

    /// Push stereo 48 kHz s16le effect bytes directly into VPIO Bus 0 effects mixer.
    pub fn effect_s16(&mut self, payload: &[u8]) {
        let mut samples = Vec::with_capacity(payload.len() / 2);
        for pair in payload.as_chunks::<2>().0 {
            samples.push(i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0);
        }
        self.effects_producer.push_slice(&samples);
    }
}

impl Drop for VpioDuplex {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        unsafe {
            AudioOutputUnitStop(self.unit);
            AudioUnitUninitialize(self.unit);
            AudioComponentInstanceDispose(self.unit);
            drop(Box::from_raw(self.render_ctx));
            drop(Box::from_raw(self.capture_ctx));
        }
    }
}

/// Emits 960-sample s16le mono 48 kHz frames straight from VPIO (no resampling needed).
fn spawn_vpio_capture_framer(mut consumer: HeapCons<f32>, tx: Sender<Out>, stop: Arc<AtomicBool>) {
    thread::spawn(move || {
        let started = Instant::now();
        let mut heard_signal = false;
        let mut hinted = false;
        let mut chunk = vec![0.0f32; 2048];
        let mut pending: Vec<f32> = Vec::with_capacity(FRAME_SAMPLES * 4);
        while !stop.load(Ordering::Relaxed) {
            let n = consumer.pop_slice(&mut chunk);
            if n == 0 {
                thread::sleep(Duration::from_millis(4));
                continue;
            }
            heard_signal |= chunk[..n].iter().any(|s| *s != 0.0);
            if !heard_signal && !hinted && started.elapsed() > SILENT_INPUT_HINT_AFTER {
                hinted = true;
                let _ = tx.send(Out::Json(json!({ "event": "silentInput" })));
            }
            pending.extend_from_slice(&chunk[..n]);
            while pending.len() >= FRAME_SAMPLES {
                let mut bytes = Vec::with_capacity(FRAME_SAMPLES * 2);
                for s in pending.drain(..FRAME_SAMPLES) {
                    bytes.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
                }
                if tx.send(Out::Pcm(bytes)).is_err() {
                    return;
                }
            }
        }
    });
}
