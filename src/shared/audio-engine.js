import { CLICK_FX_LEVELS } from './constants.js';

/**
 * Studio-grade 48 kHz Web Audio mixer and real-time tactile Click FX synthesizer.
 * Routes site audio, microphone input, and synthesized mouse-click FX through
 * a transparent safety limiter into a clean MediaStreamAudioDestinationNode.
 */
export class NukwebAudioEngine {
  constructor() {
    this.ctx = null;
    this.destination = null;
    this.masterBus = null;
    this.limiter = null;
    this.keepAliveGain = null;
    this.keepAliveSource = null;
    this.noiseBuffer = null;
    this.sourceNodes = [];
  }

  /**
   * Initializes the 48 kHz audio graph and safety limiter.
   */
  async init() {
    if (this.ctx) return;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx({
      sampleRate: 48000,
      latencyHint: 'interactive'
    });

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    this.masterBus = this.ctx.createGain();
    this.masterBus.gain.value = 1.0;

    // Transparent peak safety limiter so simultaneous site audio + mic + click FX never clip
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 3.0;
    this.limiter.ratio.value = 12.0;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.08;

    this.destination = this.ctx.createMediaStreamDestination();
    this.masterBus.connect(this.limiter);
    this.limiter.connect(this.destination);

    // Silent digital-zero carrier keeps MediaRecorder audio clock locked continuously
    // even when only intermittent Click FX sounds are triggered.
    this.keepAliveSource = this.ctx.createConstantSource();
    this.keepAliveSource.offset.value = 0;
    this.keepAliveGain = this.ctx.createGain();
    this.keepAliveGain.gain.value = 0;
    this.keepAliveSource.connect(this.keepAliveGain);
    this.keepAliveGain.connect(this.masterBus);
    this.keepAliveSource.start();

    this.noiseBuffer = this._createNoiseBuffer(0.04);
  }

  _createNoiseBuffer(durationSec) {
    const length = Math.max(1, Math.floor(this.ctx.sampleRate * durationSec));
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /**
   * Attaches webpage/screen audio tracks to the mix.
   * When monitorLocally is true (e.g. Chrome tabCapture), routes a clean copy
   * to speakers so the captured tab does not go silent for the user.
   */
  attachSiteStream(stream, { monitorLocally = false, gain = 1.0 } = {}) {
    if (!stream || stream.getAudioTracks().length === 0) return false;
    const source = this.ctx.createMediaStreamSource(stream);
    const recordGain = this.ctx.createGain();
    recordGain.gain.value = gain;

    source.connect(recordGain);
    recordGain.connect(this.masterBus);

    if (monitorLocally) {
      const monitorGain = this.ctx.createGain();
      monitorGain.gain.value = 1.0;
      source.connect(monitorGain);
      monitorGain.connect(this.ctx.destination);
      this.sourceNodes.push(monitorGain);
    }

    this.sourceNodes.push(source, recordGain);
    return true;
  }

  /**
   * Attaches microphone audio into the recording mix only (never monitored locally to avoid echo).
   */
  attachMicStream(stream, { gain = 1.0 } = {}) {
    if (!stream || stream.getAudioTracks().length === 0) return false;
    const source = this.ctx.createMediaStreamSource(stream);
    const micGain = this.ctx.createGain();
    micGain.gain.value = gain;

    source.connect(micGain);
    micGain.connect(this.masterBus);

    this.sourceNodes.push(source, micGain);
    return true;
  }

  /**
   * Synthesizes a crisp, distinctive, non-fatiguing mouse click audio FX.
   */
  playClickFx({
    button = 0,
    style = 'tactile',
    level = 'balanced',
    recordIntoMix = true,
    monitorLocally = false
  } = {}) {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const levelSpec = CLICK_FX_LEVELS[level] || CLICK_FX_LEVELS.balanced;
    const peakGain = levelSpec.gain;
    const now = this.ctx.currentTime;

    // Slight pitch signature by mouse button (0 = left, 1 = middle, 2 = right)
    const pitchFactor = button === 2 ? 0.78 : button === 1 ? 1.18 : 1.0;

    const fxBus = this.ctx.createGain();
    fxBus.gain.value = peakGain;

    if (recordIntoMix && this.masterBus) {
      fxBus.connect(this.masterBus);
    }
    if (monitorLocally) {
      const localGain = this.ctx.createGain();
      localGain.gain.value = 0.72;
      fxBus.connect(localGain);
      localGain.connect(this.ctx.destination);
    }

    if (style === 'pop') {
      this._synthPopClick(now, pitchFactor, fxBus);
    } else if (style === 'snap') {
      this._synthSnapClick(now, pitchFactor, fxBus);
    } else {
      this._synthTactileClick(now, pitchFactor, fxBus);
    }
  }

  _synthTactileClick(now, pitchFactor, dest) {
    // Layer 1: Warm damped transient body
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1380 * pitchFactor, now);
    osc.frequency.exponentialRampToValueAtTime(210 * pitchFactor, now + 0.022);

    oscGain.gain.setValueAtTime(0.0001, now);
    oscGain.gain.linearRampToValueAtTime(0.85, now + 0.0015);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);

    osc.connect(oscGain);
    oscGain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.034);

    // Layer 2: Crisp tactile micro-snap noise burst
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2900 * pitchFactor, now);
    filter.Q.value = 2.4;

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.linearRampToValueAtTime(0.45, now + 0.001);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.015);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(dest);
    noise.start(now);
    noise.stop(now + 0.018);
  }

  _synthPopClick(now, pitchFactor, dest) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660 * pitchFactor, now);
    osc.frequency.exponentialRampToValueAtTime(1180 * pitchFactor, now + 0.009);
    osc.frequency.exponentialRampToValueAtTime(360 * pitchFactor, now + 0.032);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.95, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.036);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.04);
  }

  _synthSnapClick(now, pitchFactor, dest) {
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2150 * pitchFactor, now);
    osc.frequency.exponentialRampToValueAtTime(320 * pitchFactor, now + 0.014);

    oscGain.gain.setValueAtTime(0.0001, now);
    oscGain.gain.linearRampToValueAtTime(0.75, now + 0.001);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);

    osc.connect(oscGain);
    oscGain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.022);

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(3200, now);

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.linearRampToValueAtTime(0.55, now + 0.0008);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.011);

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(dest);
    noise.start(now);
    noise.stop(now + 0.014);
  }

  /**
   * Returns the single mixed MediaStreamTrack for MediaRecorder.
   */
  getOutputAudioTrack() {
    if (!this.destination) return null;
    const tracks = this.destination.stream.getAudioTracks();
    return tracks[0] || null;
  }

  async dispose() {
    for (const node of this.sourceNodes) {
      try { node.disconnect(); } catch {}
    }
    this.sourceNodes = [];
    if (this.keepAliveSource) {
      try { this.keepAliveSource.stop(); } catch {}
      try { this.keepAliveSource.disconnect(); } catch {}
      this.keepAliveSource = null;
    }
    if (this.ctx) {
      try { await this.ctx.close(); } catch {}
      this.ctx = null;
    }
    this.destination = null;
    this.masterBus = null;
    this.limiter = null;
  }
}

/**
 * Plays a quick one-off preview click in the popup UI without spinning up a full recording mixer.
 */
let previewEngine = null;
export async function previewClickSound(style, level, button = 0) {
  if (!previewEngine) {
    previewEngine = new NukwebAudioEngine();
  }
  await previewEngine.init();
  previewEngine.playClickFx({
    button,
    style,
    level,
    recordIntoMix: false,
    monitorLocally: true
  });
}
