import { ArrayBufferTarget, Muxer } from '../vendor/mp4-muxer.mjs';

const VIDEO_CODEC_CANDIDATES_4K = [
  'avc1.640033', // High Profile Level 5.1 (sharpest text & gradients up to 4K)
  'avc1.4d0033', // Main Profile Level 5.1
  'avc1.420033', // Baseline Profile Level 5.1
  'avc1.64002a',
  'avc1.4d002a',
  'avc1.42002a'
];

const VIDEO_CODEC_CANDIDATES_HD_60 = [
  'avc1.42002a', // Constrained Baseline Level 4.2 (locked 60 fps even on heavy scrolling feeds)
  'avc1.4d002a', // Main Profile Level 4.2
  'avc1.64002a', // High Profile Level 4.2
  'avc1.640033',
  'avc1.42E01E'
];

const VIDEO_CODEC_CANDIDATES_HD_QUALITY = [
  'avc1.4d002a', // Main Profile Level 4.2
  'avc1.64002a', // High Profile Level 4.2
  'avc1.42002a',
  'avc1.640033'
];

function buildVividLuts(fullRange) {
  const yLut = new Uint8Array(256);
  const uvLut = new Uint8Array(256);
  const yMin = fullRange ? 0 : 16;
  const ySpan = fullRange ? 255 : 219;
  const cMin = fullRange ? 0 : 16;
  const cMax = fullRange ? 255 : 240;

  for (let i = 0; i < 256; i++) {
    // Gentle filmic S-curve contrast anchoring deep blacks cleanly without crushing dark UI cards
    const n = Math.max(0, Math.min(1, (i - yMin) / ySpan));
    const s = n * n * (3 - 2 * n);
    const graded = n * 0.80 + s * 0.20;
    yLut[i] = Math.max(yMin, Math.min(yMin + ySpan, Math.round(yMin + graded * ySpan)));

    // Crisp iPhone-style +13% chroma richness without clipping saturated tones
    uvLut[i] = Math.max(cMin, Math.min(cMax, Math.round(128 + (i - 128) * 1.13)));
  }

  return { yLut, uvLut };
}

const VIVID_LUTS_LIMITED = buildVividLuts(false);
const VIVID_LUTS_FULL = buildVividLuts(true);

async function findSupportedVideoConfig(width, height, bitrate, fps) {
  const candidates = width * height > 2_100_000
    ? VIDEO_CODEC_CANDIDATES_4K
    : (fps >= 50 ? VIDEO_CODEC_CANDIDATES_HD_60 : VIDEO_CODEC_CANDIDATES_HD_QUALITY);

  // OpenH264 prefer-software + VBR with Baseline Level 4.2 sustains crisp 1080p/900p/720p at ~60 fps
  // even on fast-scrolling feeds, avoiding CBR rate cliffs and hardware pool stalls up through 1080p.
  const accelOrder =
    fps >= 50 && width * height <= 2_200_000
      ? ['prefer-software', 'no-preference', 'prefer-hardware']
      : ['prefer-hardware', 'no-preference', 'prefer-software'];

  for (const accel of accelOrder) {
    for (const codec of candidates) {
      const cfg = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        bitrateMode: 'variable',
        latencyMode: 'realtime',
        hardwareAcceleration: accel,
        avc: { format: 'avc' }
      };
      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res?.supported) {
          return res.config || cfg;
        }
      } catch {}
    }
  }
  return null;
}

async function findSupportedAudioConfig(sampleRate = 48000, channels = 2, bitrate = 192_000) {
  const candidates = [...new Set([bitrate, 192_000, 160_000, 128_000])].filter((b) => b > 0);
  for (const br of candidates) {
    const cfg = {
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels: channels,
      bitrate: br
    };
    try {
      const res = await AudioEncoder.isConfigSupported(cfg);
      if (res?.supported) {
        return res.config || cfg;
      }
    } catch {}
  }
  return null;
}

function computeEvenTargetSize(srcW, srcH, maxW, maxH) {
  const safeW = Math.max(2, srcW || 1280);
  const safeH = Math.max(2, srcH || 720);
  const scale = Math.min(1, maxW / safeW, maxH / safeH);
  const evenW = Math.max(2, Math.floor((safeW * scale) / 2) * 2);
  const evenH = Math.max(2, Math.floor((safeH * scale) / 2) * 2);
  return { width: evenW, height: evenH };
}

class WorkerMp4Session {
  constructor() {
    this.muxer = null;
    this.videoEncoder = null;
    this.audioEncoder = null;
    this.videoReader = null;
    this.audioReader = null;
    this.canvas = null;
    this.ctx = null;
    this.targetWidth = 0;
    this.targetHeight = 0;
    this.totalBytes = 0;
    this.frameCount = 0;
    this.framesRead = 0;
    this.framesDropped = 0;
    this.framesZeroCopy = 0;
    this.framesCanvas = 0;
    this.chosenCodec = '';
    this.chosenAccel = '';
    this.encodedVideoChunks = 0;
    this.firstRawVideoTsUs = null;
    this.lastRawVideoTsUs = null;
    this.lastVideoTsUs = -1000;
    this.lastKeyFrameTsUs = 0;
    this.pausedRawGapUs = 0;
    this.pauseStartedRawUs = null;
    this.anchorPerfMs = 0;
    this.pauseStartedPerfMs = 0;
    this.pausedPerfMs = 0;
    this.totalAudioFrames = 0;
    this.audioSampleRate = 48000;
    this.isPaused = false;
    this.stopping = false;
    this.lastSavedFrame = null;
    this.pendingVideoItem = null;
    this.quality = null;
    this.colorProfile = 'iphone_vivid';
    this.yuvBuffer = null;
    this.framesVivid = 0;
    this.statsTimer = null;
    this.videoPumpPromise = null;
    this.audioPumpPromise = null;
  }

  async start({ videoReadable, audioReadable, audioHints, quality, colorProfile = 'iphone_vivid' }) {
    this.quality = quality;
    this.colorProfile = colorProfile || 'iphone_vivid';
    this.videoReader = videoReadable.getReader();

    const firstRead = await this.videoReader.read();
    if (firstRead.done || !firstRead.value) {
      throw new Error('Video stream ended before producing a frame.');
    }

    // Wait briefly (up to 260ms) so Chromium's sharing banner + post-applyConstraints resize settle
    // before locking encoder dimensions, keeping 100% of frames on the crisp I420/zero-copy path.
    let firstFrame = firstRead.value;
    let lastW = firstFrame.displayWidth || firstFrame.codedWidth || 1280;
    let lastH = firstFrame.displayHeight || firstFrame.codedHeight || 720;
    let sameSizeCount = 1;
    let pendingVideoRead = null;
    const settleStart = performance.now();
    const settleDeadline = settleStart + 260;

    for (let i = 0; i < 12; i++) {
      const elapsed = performance.now() - settleStart;
      const remainingMs = settleDeadline - performance.now();
      if (remainingMs <= 8) break;
      const nextRead = this.videoReader.read();
      const raced = await Promise.race([
        nextRead,
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), remainingMs))
      ]);
      if (raced?.timeout) {
        pendingVideoRead = nextRead;
        break;
      }
      if (raced.done || !raced.value) {
        break;
      }
      const nextFrame = raced.value;
      const nw = nextFrame.displayWidth || nextFrame.codedWidth || lastW;
      const nh = nextFrame.displayHeight || nextFrame.codedHeight || lastH;
      firstFrame.close();
      firstFrame = nextFrame;
      if (nw === lastW && nh === lastH) {
        sameSizeCount += 1;
        if (sameSizeCount >= 5 && elapsed >= 140) break;
      } else {
        lastW = nw;
        lastH = nh;
        sameSizeCount = 1;
      }
    }

    const rawW = firstFrame.displayWidth || firstFrame.codedWidth || 1280;
    const rawH = firstFrame.displayHeight || firstFrame.codedHeight || 720;
    const targetSize = computeEvenTargetSize(rawW, rawH, quality.width, quality.height);
    this.targetWidth = targetSize.width;
    this.targetHeight = targetSize.height;

    const videoCfg = await findSupportedVideoConfig(
      this.targetWidth,
      this.targetHeight,
      quality.videoBitsPerSecond,
      quality.fps
    );
    if (!videoCfg) {
      firstFrame.close();
      throw new Error('No supported H.264 VideoEncoder configuration available.');
    }

    let audioCfg = null;
    let firstAudioData = null;
    let pendingFirstAudioRead = null;
    if (audioReadable) {
      this.audioReader = audioReadable.getReader();
      pendingFirstAudioRead = this.audioReader.read();
      const firstAudioRace = await Promise.race([
        pendingFirstAudioRead,
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 350))
      ]);

      if (firstAudioRace && !firstAudioRace.timeout) {
        pendingFirstAudioRead = null;
        if (!firstAudioRace.done && firstAudioRace.value) {
          firstAudioData = firstAudioRace.value;
          this.audioSampleRate = firstAudioData.sampleRate || 48000;
          const ch = firstAudioData.numberOfChannels || 2;
          audioCfg = await findSupportedAudioConfig(this.audioSampleRate, ch, quality.audioBitsPerSecond);
        }
      }

      if (!audioCfg && !firstAudioData) {
        this.audioSampleRate = audioHints?.sampleRate || 48000;
        const ch = Math.min(2, Math.max(1, audioHints?.channelCount || 2));
        audioCfg = await findSupportedAudioConfig(this.audioSampleRate, ch, quality.audioBitsPerSecond);
      }

      if (!audioCfg) {
        firstAudioData?.close();
        firstFrame.close();
        throw new Error('AAC AudioEncoder configuration is unavailable.');
      }
    }

    const muxerConfig = {
      target: new ArrayBufferTarget(),
      video: {
        codec: 'avc',
        width: this.targetWidth,
        height: this.targetHeight
      },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset'
    };
    if (audioCfg) {
      muxerConfig.audio = {
        codec: 'aac',
        numberOfChannels: audioCfg.numberOfChannels,
        sampleRate: audioCfg.sampleRate
      };
    }

    this.muxer = new Muxer(muxerConfig);

    this.videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.totalBytes += data.byteLength;

        if (this.pendingVideoItem) {
          const prev = this.pendingVideoItem;
          const durUs = Math.max(1000, chunk.timestamp - prev.timestamp);
          this.muxer.addVideoChunkRaw(prev.data, prev.type, prev.timestamp, durUs, prev.meta);
          this.encodedVideoChunks += 1;
        }

        this.pendingVideoItem = {
          data,
          type: chunk.type,
          timestamp: chunk.timestamp,
          meta
        };
      },
      error: (err) => {
        self.postMessage({ type: 'ERROR', error: err?.message || 'H.264 encoder error.' });
      }
    });
    this.videoEncoder.configure(videoCfg);
    this.chosenCodec = videoCfg.codec;
    this.chosenAccel = videoCfg.hardwareAcceleration || 'default';

    if (audioCfg && this.audioReader) {
      this.audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          this.totalBytes += data.byteLength;
          const fallbackDurUs = Math.round((1024 / this.audioSampleRate) * 1_000_000);
          const durUs =
            Number.isFinite(chunk.duration) && chunk.duration > 0 ? chunk.duration : fallbackDurUs;
          this.muxer.addAudioChunkRaw(data, chunk.type, chunk.timestamp, durUs, meta);
        },
        error: (err) => {
          self.postMessage({ type: 'ERROR', error: err?.message || 'AAC encoder error.' });
        }
      });
      this.audioEncoder.configure(audioCfg);
    }

    this.anchorPerfMs = performance.now();
    await this._encodeVideoFrame(firstFrame);
    if (firstAudioData) {
      this._encodeAudioData(firstAudioData);
    }

    this.statsTimer = setInterval(() => {
      self.postMessage({
        type: 'STATS',
        totalBytes: this.totalBytes,
        framesRead: this.framesRead,
        framesEncoded: this.frameCount,
        framesDropped: this.framesDropped,
        framesZeroCopy: this.framesZeroCopy,
        framesCanvas: this.framesCanvas
      });
    }, 300);

    self.postMessage({
      type: 'STARTED',
      codec: this.chosenCodec,
      accel: this.chosenAccel,
      width: this.targetWidth,
      height: this.targetHeight
    });

    this.videoPumpPromise = this._pumpVideo(pendingVideoRead);
    if (this.audioReader) {
      this.audioPumpPromise = this._pumpAudio(pendingFirstAudioRead);
    }
  }

  _ensureCanvas() {
    if (!this.canvas) {
      this.canvas = new OffscreenCanvas(this.targetWidth, this.targetHeight);
      this.ctx = this.canvas.getContext('2d', { alpha: false });
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
    }
  }

  _getActivePerfUs() {
    const pauseOffset = this.pauseStartedPerfMs
      ? this.pausedPerfMs + (performance.now() - this.pauseStartedPerfMs)
      : this.pausedPerfMs;
    return Math.max(0, Math.round((performance.now() - this.anchorPerfMs - pauseOffset) * 1000));
  }

  async _encodeVideoFrame(frame) {
    let frameClosed = false;
    try {
      this.framesRead += 1;
      const rawTs = Number.isFinite(frame.timestamp) ? frame.timestamp : null;
      if (this.isPaused) {
        if (this.pauseStartedRawUs === null && rawTs !== null) {
          this.pauseStartedRawUs = rawTs;
        }
        return;
      }
      if (this.pauseStartedRawUs !== null && rawTs !== null) {
        this.pausedRawGapUs += Math.max(0, rawTs - this.pauseStartedRawUs);
        this.pauseStartedRawUs = null;
      }

      if (this.stopping || !this.videoEncoder || this.videoEncoder.state !== 'configured') {
        return;
      }
      if (this.videoEncoder.encodeQueueSize > 12) {
        this.framesDropped += 1;
        return;
      }

      let tsUs;
      if (rawTs !== null) {
        if (this.firstRawVideoTsUs === null) {
          this.firstRawVideoTsUs = rawTs;
        }
        const relRawUs = Math.max(0, rawTs - this.firstRawVideoTsUs - this.pausedRawGapUs);
        tsUs = Math.max(this.lastVideoTsUs + 1000, relRawUs);
        this.lastRawVideoTsUs = rawTs;
      } else {
        tsUs = Math.max(this.lastVideoTsUs + 1000, this._getActivePerfUs());
      }

      const defaultDurUs = Math.round(1_000_000 / (this.quality?.fps || 60));
      // 1-second GOP keyframe cadence (like iPhone QuickTime MP4) keeps motion & scrubbing crisp
      const needKeyFrame = this.frameCount === 0 || tsUs - this.lastKeyFrameTsUs >= 1_000_000;

      const fw = frame.displayWidth || frame.codedWidth || this.targetWidth;
      const fh = frame.displayHeight || frame.codedHeight || this.targetHeight;
      const fmt = frame.format;

      let outFrame;
      if (fw === this.targetWidth && fh === this.targetHeight) {
        this.framesZeroCopy += 1;
        if (fmt === 'I420' || fmt === 'NV12') {
          // Immediately copy out of Chromium's fixed capture pool & release frame so capture stays at full 60 fps
          const allocBytes = frame.allocationSize();
          if (!this.yuvBuffer || this.yuvBuffer.byteLength < allocBytes) {
            this.yuvBuffer = new Uint8Array(allocBytes);
          }
          const buf = this.yuvBuffer;
          const layout = await frame.copyTo(buf);
          const fullRange = Boolean(frame.colorSpace?.fullRange);
          frame.close();
          frameClosed = true;

          if (this.stopping || !this.videoEncoder || this.videoEncoder.state !== 'configured') {
            return;
          }

          if (this.colorProfile === 'iphone_vivid') {
            // Fast chroma-only vibrancy LUT (+13% U/V richness): preserves sharp subpixel Y edges
            // & deep dark shadows at 0 FPS overhead (keeps locked 60 fps even on heavy feeds).
            const { uvLut } = fullRange ? VIVID_LUTS_FULL : VIVID_LUTS_LIMITED;
            const chromaH = fh >> 1;
            const p1End = layout[1].offset + layout[1].stride * chromaH;
            for (let i = layout[1].offset; i < p1End; i++) {
              buf[i] = uvLut[buf[i]];
            }
            if (layout.length > 2) {
              const p2End = layout[2].offset + layout[2].stride * chromaH;
              for (let i = layout[2].offset; i < p2End; i++) {
                buf[i] = uvLut[buf[i]];
              }
            }
            this.framesVivid += 1;
          }

          outFrame = new VideoFrame(buf.subarray(0, allocBytes), {
            format: fmt,
            codedWidth: fw,
            codedHeight: fh,
            timestamp: tsUs,
            duration: defaultDurUs,
            colorSpace: {
              primaries: 'bt709',
              transfer: 'bt709',
              matrix: 'bt709',
              fullRange
            }
          });
        } else {
          outFrame = new VideoFrame(frame, {
            timestamp: tsUs,
            duration: defaultDurUs
          });
        }
      } else {
        this.framesCanvas += 1;
        this._ensureCanvas();
        this.ctx.filter = 'none';
        this.ctx.fillStyle = '#000000';
        this.ctx.fillRect(0, 0, this.targetWidth, this.targetHeight);
        if (this.colorProfile === 'iphone_vivid') {
          this.ctx.filter = 'contrast(1.06) saturate(1.13)';
        }
        const fitScale = Math.min(this.targetWidth / fw, this.targetHeight / fh);
        const dw = Math.round(fw * fitScale);
        const dh = Math.round(fh * fitScale);
        const dx = Math.floor((this.targetWidth - dw) / 2);
        const dy = Math.floor((this.targetHeight - dh) / 2);
        this.ctx.drawImage(frame, dx, dy, dw, dh);
        this.ctx.filter = 'none';
        outFrame = new VideoFrame(this.canvas, {
          timestamp: tsUs,
          duration: defaultDurUs
        });
      }

      try {
        this.videoEncoder.encode(outFrame, { keyFrame: needKeyFrame });
        this.lastVideoTsUs = tsUs;
        if (needKeyFrame) this.lastKeyFrameTsUs = tsUs;
        this.frameCount += 1;

        if (this.lastSavedFrame) {
          this.lastSavedFrame.close();
        }
        this.lastSavedFrame = outFrame.clone();
      } finally {
        outFrame.close();
      }
    } finally {
      if (!frameClosed) {
        frame.close();
      }
    }
  }

  async _pumpVideo(pendingInitialRead = null) {
    try {
      let nextRead = pendingInitialRead;
      while (!this.stopping) {
        const { value: frame, done } = await (nextRead || this.videoReader.read());
        nextRead = null;
        if (done || !frame) break;
        await this._encodeVideoFrame(frame);
      }
    } catch (err) {
      if (!this.stopping) {
        self.postMessage({ type: 'ERROR', error: err?.message || 'Video pump failed.' });
      }
    }
  }

  _encodeAudioData(audioData) {
    try {
      if (this.isPaused || this.stopping || !this.audioEncoder || this.audioEncoder.state !== 'configured') {
        return;
      }
      if (this.audioEncoder.encodeQueueSize > 32) {
        return;
      }

      const tsUs = Math.round((this.totalAudioFrames / this.audioSampleRate) * 1_000_000);
      const frames = audioData.numberOfFrames;
      const numChannels = audioData.numberOfChannels;
      const format = audioData.format;
      const isPlanar = format && format.includes('planar');
      const planes = isPlanar ? numChannels : 1;

      let totalBytes = 0;
      const planeSizes = [];
      for (let p = 0; p < planes; p++) {
        const s = audioData.allocationSize({ planeIndex: p });
        planeSizes.push(s);
        totalBytes += s;
      }

      const buf = new ArrayBuffer(totalBytes);
      const u8 = new Uint8Array(buf);
      let offset = 0;
      for (let p = 0; p < planes; p++) {
        audioData.copyTo(u8.subarray(offset, offset + planeSizes[p]), { planeIndex: p });
        offset += planeSizes[p];
      }

      const aligned = new AudioData({
        format,
        sampleRate: audioData.sampleRate,
        numberOfFrames: frames,
        numberOfChannels: numChannels,
        timestamp: tsUs,
        data: buf
      });
      try {
        this.audioEncoder.encode(aligned);
        this.totalAudioFrames += frames;
      } finally {
        aligned.close();
      }
    } finally {
      audioData.close();
    }
  }

  async _pumpAudio(pendingInitialRead = null) {
    try {
      let nextRead = pendingInitialRead;
      while (!this.stopping) {
        const { value: audioData, done } = await (nextRead || this.audioReader.read());
        nextRead = null;
        if (done || !audioData) break;
        this._encodeAudioData(audioData);
      }
    } catch (err) {
      if (!this.stopping) {
        self.postMessage({ type: 'ERROR', error: err?.message || 'Audio pump failed.' });
      }
    }
  }

  setPaused(paused) {
    if (paused && !this.isPaused) {
      this.isPaused = true;
      this.pauseStartedPerfMs = performance.now();
    } else if (!paused && this.isPaused) {
      if (this.pauseStartedPerfMs) {
        this.pausedPerfMs += performance.now() - this.pauseStartedPerfMs;
        this.pauseStartedPerfMs = 0;
      }
      this.isPaused = false;
    }
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }

    const finalTsUs = Math.max(this.lastVideoTsUs + 1000, this._getActivePerfUs());

    await Promise.allSettled([
      this.videoReader?.cancel().catch(() => {}),
      this.audioReader?.cancel().catch(() => {})
    ]);
    await Promise.allSettled([
      this.videoPumpPromise,
      this.audioPumpPromise
    ]);

    const defaultDurUs = Math.round(1_000_000 / (this.quality?.fps || 60));

    if (
      this.lastSavedFrame &&
      this.videoEncoder?.state === 'configured' &&
      finalTsUs > this.lastVideoTsUs + 16_000
    ) {
      const endFrame = new VideoFrame(this.lastSavedFrame, {
        timestamp: finalTsUs,
        duration: defaultDurUs
      });
      try {
        this.videoEncoder.encode(endFrame, { keyFrame: false });
      } finally {
        endFrame.close();
      }
    }

    if (this.lastSavedFrame) {
      this.lastSavedFrame.close();
      this.lastSavedFrame = null;
    }

    if (this.videoEncoder && this.videoEncoder.state === 'configured') {
      await this.videoEncoder.flush();
      this.videoEncoder.close();
    }
    if (this.audioEncoder && this.audioEncoder.state === 'configured') {
      await this.audioEncoder.flush();
      this.audioEncoder.close();
    }

    if (this.pendingVideoItem) {
      const last = this.pendingVideoItem;
      this.pendingVideoItem = null;
      const lastDurUs = Math.max(defaultDurUs, finalTsUs - last.timestamp);
      this.muxer.addVideoChunkRaw(last.data, last.type, last.timestamp, lastDurUs, last.meta);
      this.encodedVideoChunks += 1;
    }

    if (this.encodedVideoChunks === 0) {
      throw new Error('No video frames were encoded.');
    }

    this.muxer.finalize();
    const buffer = this.muxer.target.buffer;
    self.postMessage(
      {
        type: 'DONE',
        buffer,
        stats: {
          framesRead: this.framesRead,
          framesEncoded: this.frameCount,
          framesDropped: this.framesDropped,
          framesZeroCopy: this.framesZeroCopy,
          framesVivid: this.framesVivid,
          framesCanvas: this.framesCanvas,
          colorProfile: this.colorProfile,
          codec: this.chosenCodec,
          accel: this.chosenAccel,
          width: this.targetWidth,
          height: this.targetHeight
        }
      },
      [buffer]
    );
  }
}

let session = null;

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'START') {
    try {
      session = new WorkerMp4Session();
      await session.start(msg);
    } catch (err) {
      session = null;
      self.postMessage({ type: 'START_FAILED', error: err?.message || 'Worker start failed.' });
    }
  } else if (msg.type === 'PAUSE') {
    session?.setPaused(Boolean(msg.paused));
  } else if (msg.type === 'STOP') {
    try {
      if (session) {
        await session.stop();
        session = null;
      }
    } catch (err) {
      session = null;
      self.postMessage({ type: 'ERROR', error: err?.message || 'Worker finalize failed.' });
    }
  }
};
