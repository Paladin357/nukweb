import { QUALITY_PRESETS } from './constants.js';
import { resolveRecorderFormat, buildRecordingFilename } from './media-formats.js';
import { NukwebAudioEngine } from './audio-engine.js';
import { canUseWebCodecsMp4, NukwebWebCodecsMp4Engine } from './webcodecs-mp4.js';

/**
 * Coordinates capture encoding (clean WebCodecs H.264+AAC MP4 muxer when available,
 * or MediaRecorder for WebM/Firefox fallback), Web Audio mixing, click FX,
 * pause/resume, and finalized Blob export.
 */
export class NukwebRecorderCore {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.audioEngine = null;
    this.mediaRecorder = null;
    this.webCodecsEngine = null;
    this.combinedStream = null;
    this.ownedStreams = [];
    this.chunks = [];
    this.totalBytes = 0;
    this.clickCount = 0;
    this.startedAt = 0;
    this.pausedAccumMs = 0;
    this.pauseStartedAt = 0;
    this.isPausedState = false;
    this.tickTimer = null;
    this.settings = null;
    this.formatInfo = null;
    this.pageTitle = 'webpage';
    this.stopping = false;
  }

  async start({
    videoStream,
    siteAudioStream = null,
    micStream = null,
    monitorSiteLocally = false,
    forceAudioMixer = false,
    settings,
    pageTitle = 'webpage'
  }) {
    if (!videoStream || videoStream.getVideoTracks().length === 0) {
      throw new Error('No video track was provided to record.');
    }

    this.settings = settings;
    this.pageTitle = pageTitle;
    this.chunks = [];
    this.totalBytes = 0;
    this.clickCount = 0;
    this.stopping = false;
    this.pausedAccumMs = 0;
    this.pauseStartedAt = 0;
    this.isPausedState = false;

    this.ownedStreams = [videoStream];
    if (siteAudioStream && siteAudioStream !== videoStream) {
      this.ownedStreams.push(siteAudioStream);
    }
    if (micStream) {
      this.ownedStreams.push(micStream);
    }

    const hasSiteAudio = Boolean(
      settings.includeSiteAudio &&
      siteAudioStream &&
      siteAudioStream.getAudioTracks().length > 0
    );
    const hasMicAudio = Boolean(
      settings.includeMic &&
      micStream &&
      micStream.getAudioTracks().length > 0
    );
    const needsAudioMixer =
      hasSiteAudio ||
      hasMicAudio ||
      Boolean(settings.clickFxEnabled) ||
      Boolean(forceAudioMixer);

    const videoTrack = videoStream.getVideoTracks()[0];
    try {
      videoTrack.contentHint = 'detail';
    } catch {}
    let mixedAudioTrack = null;

    // Run codec capability check and audio mixer initialization concurrently for instant startup
    const wantsMp4 = settings.videoFormat === 'auto' || settings.videoFormat === 'mp4';
    const mp4SupportPromise = wantsMp4 ? canUseWebCodecsMp4(needsAudioMixer) : Promise.resolve(false);

    if (needsAudioMixer) {
      this.audioEngine = new NukwebAudioEngine();
      await this.audioEngine.init();
      if (this.stopping) {
        await this._cleanupStreams();
        throw new Error('Recording cancelled before starting.');
      }

      if (hasSiteAudio) {
        this.audioEngine.attachSiteStream(siteAudioStream, {
          monitorLocally: Boolean(monitorSiteLocally && settings.keepHearingTabAudio)
        });
      } else if (
        monitorSiteLocally &&
        settings.keepHearingTabAudio &&
        siteAudioStream &&
        siteAudioStream.getAudioTracks().length > 0
      ) {
        const passthroughCtx = this.audioEngine.ctx;
        const passthroughSrc = passthroughCtx.createMediaStreamSource(siteAudioStream);
        passthroughSrc.connect(passthroughCtx.destination);
        this.audioEngine.sourceNodes.push(passthroughSrc);
      }

      if (hasMicAudio) {
        this.audioEngine.attachMicStream(micStream);
      }

      mixedAudioTrack = this.audioEngine.getOutputAudioTrack();
    }

    const tracks = [videoTrack];
    if (mixedAudioTrack) tracks.push(mixedAudioTrack);
    this.combinedStream = new MediaStream(tracks);

    const hasAudioTrack = Boolean(mixedAudioTrack);
    const quality = QUALITY_PRESETS[settings.qualityPreset] || QUALITY_PRESETS.smooth60;

    for (const vTrack of videoStream.getVideoTracks()) {
      vTrack.onended = () => {
        if (!this.stopping) {
          this.stop();
        }
      };
    }

    // Prefer WebCodecs H.264 + AAC + mp4-muxer when outputting MP4 (eliminates MediaRecorder fMP4 grey-block smear)
    if (wantsMp4 && (await mp4SupportPromise)) {
      if (this.stopping || !this.combinedStream || videoTrack.readyState === 'ended') {
        await this._cleanupStreams();
        throw new Error('Capture ended before recording started.');
      }
      try {
        this.formatInfo = {
          mimeType: 'video/mp4',
          ext: 'mp4',
          label: hasAudioTrack ? 'MP4 (H.264 + AAC)' : 'MP4 (H.264)'
        };
        const engine = new NukwebWebCodecsMp4Engine({
          onError: (msg) => {
            if (!this.stopping) {
              this.callbacks.onError?.(msg);
            }
          }
        });
        this.webCodecsEngine = engine;
        await engine.start({
          videoTrack,
          audioTrack: mixedAudioTrack,
          quality,
          colorProfile: settings.colorProfile || 'iphone_vivid',
          onFirstFrameReady: () => {
            this.startedAt = Date.now();
            this._startTicking();
            this.callbacks.onStarted?.({
              formatLabel: this.formatInfo.label,
              ext: 'mp4',
              qualityLabel: quality.shortLabel,
              hasSiteAudio,
              hasMicAudio,
              hasClickFx: Boolean(settings.clickFxEnabled)
            });
          }
        });
        return;
      } catch (wcErr) {
        this.webCodecsEngine = null;
        if (this.stopping || !this.combinedStream || videoTrack.readyState === 'ended') {
          await this._cleanupStreams();
          throw new Error('Capture ended before recording started.');
        }
        console.warn('WebCodecs MP4 unavailable for this stream, falling back to MediaRecorder:', wcErr);
      }
    }

    if (this.stopping || !this.combinedStream || videoTrack.readyState === 'ended') {
      await this._cleanupStreams();
      throw new Error('Capture ended before recording started.');
    }

    // MediaRecorder path (WebM VP9/VP8 for Firefox/WebM choice, or MP4 fallback without timeslice)
    this.formatInfo = resolveRecorderFormat(settings.videoFormat, hasAudioTrack);

    const recorderOptions = {
      videoBitsPerSecond: quality.videoBitsPerSecond
    };
    if (hasAudioTrack) {
      recorderOptions.audioBitsPerSecond = quality.audioBitsPerSecond;
    }
    if (this.formatInfo.mimeType) {
      recorderOptions.mimeType = this.formatInfo.mimeType;
    }

    this.mediaRecorder = new MediaRecorder(this.combinedStream, recorderOptions);

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
        this.totalBytes += event.data.size;
      }
    };

    this.mediaRecorder.onerror = (event) => {
      const msg = event?.error?.message || 'MediaRecorder encountered an unexpected error.';
      this.callbacks.onError?.(msg);
    };

    this.mediaRecorder.onstop = () => {
      const mimeType = this.formatInfo?.mimeType || (this.chunks[0]?.type || 'video/webm');
      const blob = new Blob(this.chunks, { type: mimeType });
      this._finalizeSave(blob);
    };

    this.startedAt = Date.now();
    // Never pass a timeslice to MediaRecorder when muxing MP4 (timeslice fragments break MP4 IDR keyframes)
    if (this.formatInfo.ext === 'mp4') {
      this.mediaRecorder.start();
    } else {
      this.mediaRecorder.start(1000);
    }
    this._startTicking();

    this.callbacks.onStarted?.({
      formatLabel: this.formatInfo.label,
      ext: this.formatInfo.ext,
      qualityLabel: quality.shortLabel,
      hasSiteAudio,
      hasMicAudio,
      hasClickFx: Boolean(settings.clickFxEnabled)
    });
  }

  attachLateSiteAudio(stream) {
    if (!this.audioEngine || !stream || stream.getAudioTracks().length === 0) return false;
    return this.audioEngine.attachSiteStream(stream, { monitorLocally: false });
  }

  triggerMouseClick(button = 0) {
    if (!this.audioEngine || !this.settings?.clickFxEnabled) return;
    if (this.stopping || this.isPausedState) return;
    if (!this.webCodecsEngine && (!this.mediaRecorder || this.mediaRecorder.state !== 'recording')) {
      return;
    }

    this.clickCount += 1;
    this.audioEngine.playClickFx({
      button,
      style: this.settings.clickFxStyle,
      level: this.settings.clickFxLevel,
      recordIntoMix: true,
      monitorLocally: Boolean(this.settings.clickFxLiveMonitor && !this.settings.includeMic)
    });
  }

  togglePause() {
    if (this.webCodecsEngine) {
      const nextPaused = !this.isPausedState;
      this.isPausedState = nextPaused;
      if (nextPaused) {
        this.pauseStartedAt = Date.now();
      } else if (this.pauseStartedAt) {
        this.pausedAccumMs += Date.now() - this.pauseStartedAt;
        this.pauseStartedAt = 0;
      }
      this.webCodecsEngine.setPaused(nextPaused);
      this.callbacks.onPaused?.(nextPaused);
      return nextPaused;
    }

    if (!this.mediaRecorder) return null;
    if (this.mediaRecorder.state === 'recording') {
      this.mediaRecorder.pause();
      this.isPausedState = true;
      this.pauseStartedAt = Date.now();
      this.callbacks.onPaused?.(true);
      return true;
    }
    if (this.mediaRecorder.state === 'paused') {
      if (this.pauseStartedAt) {
        this.pausedAccumMs += Date.now() - this.pauseStartedAt;
        this.pauseStartedAt = 0;
      }
      this.mediaRecorder.resume();
      this.isPausedState = false;
      this.callbacks.onPaused?.(false);
      return false;
    }
    return null;
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    this._stopTicking();

    if (this.webCodecsEngine) {
      try {
        const blob = await this.webCodecsEngine.stop();
        if (blob) {
          await this._finalizeSave(blob);
        } else {
          await this._cleanupStreams();
        }
      } catch (err) {
        this.callbacks.onError?.(err?.message || 'Could not finalize MP4 recording.');
        await this._cleanupStreams();
      }
      return;
    }

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch (err) {
        this.callbacks.onError?.(err.message || 'Could not stop recorder cleanly.');
        this._cleanupStreams();
      }
    } else {
      this._cleanupStreams();
    }
  }

  getElapsedMs() {
    if (!this.startedAt) return 0;
    const pauseOffset = this.pauseStartedAt
      ? this.pausedAccumMs + (Date.now() - this.pauseStartedAt)
      : this.pausedAccumMs;
    return Math.max(0, Date.now() - this.startedAt - pauseOffset);
  }

  _startTicking() {
    this._stopTicking();
    this.tickTimer = setInterval(() => {
      const liveBytes = this.webCodecsEngine
        ? this.webCodecsEngine.getStats().totalBytes
        : this.totalBytes;

      this.callbacks.onTick?.({
        elapsedMs: this.getElapsedMs(),
        totalBytes: liveBytes,
        clickCount: this.clickCount,
        isPaused: this.isPausedState
      });
    }, 500);
  }

  _stopTicking() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async _finalizeSave(blob) {
    const elapsedMs = this.getElapsedMs();
    try {
      const ext = this.formatInfo?.ext || (blob.type?.includes('mp4') ? 'mp4' : 'webm');
      const filename = buildRecordingFilename(this.pageTitle, ext);
      const blobUrl = URL.createObjectURL(blob);

      if (typeof this.callbacks.onBlobReady === 'function') {
        await this.callbacks.onBlobReady({
          blob,
          blobUrl,
          filename,
          sizeBytes: blob.size,
          elapsedMs,
          clickCount: this.clickCount,
          ext,
          formatLabel: this.formatInfo?.label || ext.toUpperCase()
        });
      }
    } catch (err) {
      this.callbacks.onError?.(err.message || 'Failed to finalize recorded video.');
    } finally {
      this.chunks = [];
      await this._cleanupStreams();
    }
  }

  async _cleanupStreams() {
    this._stopTicking();
    for (const stream of this.ownedStreams) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch {}
      }
    }
    this.ownedStreams = [];
    if (this.combinedStream) {
      for (const track of this.combinedStream.getTracks()) {
        try { track.stop(); } catch {}
      }
      this.combinedStream = null;
    }
    if (this.audioEngine) {
      await this.audioEngine.dispose();
      this.audioEngine = null;
    }
    this.mediaRecorder = null;
    this.webCodecsEngine = null;
  }
}
