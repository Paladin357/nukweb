import { ext } from './browser-api.js';

const supportPromiseCache = new Map();

async function probeWebCodecsSupport(hasAudio) {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof MediaStreamTrackProcessor === 'undefined' ||
    typeof Worker === 'undefined'
  ) {
    return false;
  }

  for (const accel of ['prefer-hardware', 'no-preference', 'prefer-software']) {
    try {
      const vRes = await VideoEncoder.isConfigSupported({
        codec: 'avc1.64002a',
        width: 1280,
        height: 720,
        bitrate: 4_000_000,
        framerate: 60,
        latencyMode: 'realtime',
        hardwareAcceleration: accel,
        avc: { format: 'avc' }
      });
      if (vRes?.supported) {
        if (!hasAudio) return true;
        if (typeof AudioEncoder === 'undefined') return false;
        const aRes = await AudioEncoder.isConfigSupported({
          codec: 'mp4a.40.2',
          sampleRate: 48000,
          numberOfChannels: 2,
          bitrate: 192_000
        });
        return Boolean(aRes?.supported);
      }
    } catch {}
  }

  return false;
}

export function canUseWebCodecsMp4(hasAudio = true) {
  const key = Boolean(hasAudio);
  if (!supportPromiseCache.has(key)) {
    const p = probeWebCodecsSupport(key).catch(() => false);
    supportPromiseCache.set(key, p);
  }
  return supportPromiseCache.get(key);
}

/**
 * Pre-warms Chromium's cold WebCodecs H.264/AAC codec query so Start Recording launches immediately.
 */
export function warmupWebCodecsMp4() {
  canUseWebCodecsMp4(true);
}

/**
 * Offloads zero-copy WebCodecs H.264 + AAC MP4 encoding and muxing
 * to a dedicated background Web Worker so UI ticks never stall frame pacing.
 */
export class NukwebWebCodecsMp4Engine {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.worker = null;
    this.totalBytes = 0;
    this.isPaused = false;
    this.stopping = false;
    this.donePromise = null;
    this.resolveDone = null;
    this.rejectDone = null;
  }

  async start({ videoTrack, audioTrack = null, quality, colorProfile = 'iphone_vivid', onFirstFrameReady }) {
    this.totalBytes = 0;
    this.isPaused = false;
    this.stopping = false;

    if (!videoTrack || videoTrack.readyState === 'ended') {
      throw new Error('Video capture track ended before encoding could start.');
    }

    // Signal sharp UI typography/tabs detail preservation to Chromium's capture scaler
    try {
      videoTrack.contentHint = 'detail';
    } catch {}

    // Cap to preset ceiling without upscaling native pixels, and request up to 120 fps refresh
    if (typeof videoTrack.applyConstraints === 'function') {
      try {
        const cur = videoTrack.getSettings?.() || {};
        const capW = cur.width ? Math.min(cur.width, quality.width) : quality.width;
        const capH = cur.height ? Math.min(cur.height, quality.height) : quality.height;
        await videoTrack.applyConstraints({
          width: { max: capW },
          height: { max: capH },
          frameRate: { ideal: quality.fps, max: Math.max(quality.fps, 120) }
        });
      } catch {}
    }

    if (videoTrack.readyState === 'ended') {
      throw new Error('Video capture track ended during setup.');
    }

    const vSettings = videoTrack.getSettings?.() || {};
    const actualTrackFps = Math.min(120, Math.max(24, Math.round(vSettings.frameRate || quality.fps || 60)));
    const effectiveQuality = {
      ...quality,
      fps: Math.min(quality.fps || 60, actualTrackFps)
    };

    const videoProcessor = new MediaStreamTrackProcessor({ track: videoTrack });
    const videoReadable = videoProcessor.readable;

    let audioReadable = null;
    let audioHints = null;
    if (audioTrack && audioTrack.readyState !== 'ended') {
      const aSettings = audioTrack.getSettings?.() || {};
      audioHints = {
        sampleRate: aSettings.sampleRate || 48000,
        channelCount: aSettings.channelCount || 2
      };
      const audioProcessor = new MediaStreamTrackProcessor({ track: audioTrack });
      audioReadable = audioProcessor.readable;
    }

    const workerUrl = ext.runtime.getURL('shared/mp4-worker.js');
    this.worker = new Worker(workerUrl, { type: 'module' });

    this.donePromise = new Promise((resolve, reject) => {
      this.resolveDone = resolve;
      this.rejectDone = reject;
    });

    await new Promise((resolveStart, rejectStart) => {
      let started = false;

      this.worker.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;

        if (msg.type === 'STARTED') {
          started = true;
          console.log('[Nukweb MP4] Started:', msg.codec, msg.accel, `${msg.width}x${msg.height}`, videoTrack.getSettings());
          onFirstFrameReady?.();
          resolveStart();
        } else if (msg.type === 'START_FAILED') {
          const err = new Error(msg.error || 'Could not start MP4 worker.');
          this._terminateWorker();
          if (!started) rejectStart(err);
          else this.rejectDone?.(err);
        } else if (msg.type === 'STATS') {
          this.totalBytes = msg.totalBytes || 0;
        } else if (msg.type === 'DONE') {
          console.log('[Nukweb MP4] Finalized stats:', msg.stats);
          const blob = new Blob([msg.buffer], { type: 'video/mp4' });
          this._terminateWorker();
          this.resolveDone?.(blob);
        } else if (msg.type === 'ERROR') {
          const err = new Error(msg.error || 'MP4 worker error.');
          if (!started) {
            this._terminateWorker();
            rejectStart(err);
          } else if (this.stopping) {
            this._terminateWorker();
            this.rejectDone?.(err);
          } else {
            this.callbacks.onError?.(err.message);
          }
        }
      };

      this.worker.onerror = (err) => {
        const e = new Error(err?.message || 'MP4 worker crashed.');
        this._terminateWorker();
        if (!started) rejectStart(e);
        else this.rejectDone?.(e);
      };

      const transferList = audioReadable ? [videoReadable, audioReadable] : [videoReadable];
      this.worker.postMessage(
        {
          type: 'START',
          videoReadable,
          audioReadable,
          audioHints,
          quality: effectiveQuality,
          colorProfile
        },
        transferList
      );
    });
  }

  setPaused(paused) {
    this.isPaused = Boolean(paused);
    this.worker?.postMessage({ type: 'PAUSE', paused: this.isPaused });
  }

  getStats() {
    return {
      totalBytes: this.totalBytes,
      isPaused: this.isPaused
    };
  }

  async stop() {
    if (this.stopping) return null;
    this.stopping = true;
    if (!this.worker) return null;

    this.worker.postMessage({ type: 'STOP' });
    return await this.donePromise;
  }

  _terminateWorker() {
    if (this.worker) {
      try { this.worker.terminate(); } catch {}
      this.worker = null;
    }
  }
}
