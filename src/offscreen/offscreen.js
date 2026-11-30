import { MSG, QUALITY_PRESETS } from '../shared/constants.js';
import { NukwebRecorderCore } from '../shared/recorder-core.js';
import { warmupWebCodecsMp4 } from '../shared/webcodecs-mp4.js';

warmupWebCodecsMp4();

let activeRecorder = null;
const retainedBlobUrls = new Set();

async function acquireTabStream({ streamId, quality, wantAudio }) {
  const constraints = {
    video: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId
      }
    },
    audio: wantAudio
      ? {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId
          }
        }
      : false
  };

  const stream = await navigator.mediaDevices.getUserMedia(constraints);

  if (quality) {
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack && typeof videoTrack.applyConstraints === 'function') {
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
  }

  return stream;
}

async function acquireMicrophoneStream(cleanMode) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      sampleRate: { ideal: 48000 },
      channelCount: { ideal: 2 },
      echoCancellation: Boolean(cleanMode),
      noiseSuppression: Boolean(cleanMode),
      autoGainControl: false
    },
    video: false
  });
}

function sendToBackground(payload) {
  try {
    const res = chrome.runtime.sendMessage(payload);
    if (res && typeof res.catch === 'function') {
      res.catch(() => {});
    }
  } catch {}
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  if (message.type === MSG.OFFSCREEN_PING) {
    sendResponse({
      ok: true,
      ready: true,
      retainedCount: retainedBlobUrls.size
    });
    return false;
  }

  if (message.type === MSG.REVOKE_BLOB_URL && message.blobUrl) {
    if (retainedBlobUrls.has(message.blobUrl)) {
      retainedBlobUrls.delete(message.blobUrl);
      try { URL.revokeObjectURL(message.blobUrl); } catch {}
    }
    return false;
  }

  if (message.type === MSG.OFFSCREEN_START) {
    (async () => {
      try {
        if (activeRecorder) {
          activeRecorder.stop();
          activeRecorder = null;
        }

        const settings = message.settings || {};
        const quality = QUALITY_PRESETS[settings.qualityPreset] || QUALITY_PRESETS.smooth60;
        const wantCaptureAudio = Boolean(settings.includeSiteAudio || settings.keepHearingTabAudio);

        const videoStream = await acquireTabStream({
          streamId: message.streamId,
          quality,
          wantAudio: wantCaptureAudio
        });

        let micStream = null;
        if (settings.includeMic) {
          try {
            micStream = await acquireMicrophoneStream(settings.micCleanMode);
          } catch (micErr) {
            console.warn('Microphone unavailable in offscreen capture:', micErr);
          }
        }

        const recorder = new NukwebRecorderCore({
          onStarted(info) {
            sendToBackground({ type: MSG.RECORDER_STARTED, ...info });
          },
          onTick(tick) {
            sendToBackground({ type: MSG.RECORDER_TICK, ...tick });
          },
          onPaused(isPaused) {
            sendToBackground({ type: MSG.RECORDER_PAUSED, isPaused });
          },
          async onBlobReady(result) {
            if (activeRecorder === recorder) {
              activeRecorder = null;
            }
            retainedBlobUrls.add(result.blobUrl);

            // Safety fallback revocation after 10 minutes in case browser download event never fires
            setTimeout(() => {
              if (retainedBlobUrls.has(result.blobUrl)) {
                retainedBlobUrls.delete(result.blobUrl);
                try { URL.revokeObjectURL(result.blobUrl); } catch {}
              }
            }, 600_000);

            sendToBackground({
              type: MSG.OFFSCREEN_EXPORT_READY,
              blobUrl: result.blobUrl,
              filename: result.filename,
              sizeBytes: result.sizeBytes,
              elapsedMs: result.elapsedMs,
              clickCount: result.clickCount,
              ext: result.ext,
              formatLabel: result.formatLabel,
              settings
            });
          },
          onError(error) {
            if (activeRecorder === recorder) {
              activeRecorder = null;
            }
            sendToBackground({ type: MSG.RECORDER_ERROR, error });
          }
        });

        activeRecorder = recorder;

        await recorder.start({
          videoStream,
          siteAudioStream: videoStream,
          micStream,
          monitorSiteLocally: true,
          settings,
          pageTitle: message.pageTitle || 'webpage'
        });

        sendResponse({ ok: true });
      } catch (err) {
        activeRecorder = null;
        const errorMsg = err?.message || 'Could not start capture in offscreen studio.';
        sendToBackground({ type: MSG.RECORDER_ERROR, error: errorMsg });
        sendResponse({ ok: false, error: errorMsg });
      }
    })();
    return true;
  }

  if (message.type === MSG.OFFSCREEN_STOP) {
    if (activeRecorder) {
      activeRecorder.stop();
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === MSG.OFFSCREEN_PAUSE) {
    if (activeRecorder) {
      activeRecorder.togglePause();
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === MSG.MOUSE_CLICK) {
    if (activeRecorder) {
      activeRecorder.triggerMouseClick(message.button ?? 0);
    }
    return false;
  }

  return false;
});

sendToBackground({ type: MSG.OFFSCREEN_READY, target: 'background' });
