import { DEFAULT_SETTINGS, MSG, STORAGE_KEYS } from '../shared/constants.js';
import {
  ext,
  isRestrictedBrowserUrl,
  supportsOffscreen
} from '../shared/browser-api.js';
import { buildDownloadPath, formatDuration } from '../shared/media-formats.js';

const INITIAL_STATE = {
  status: 'idle', // 'idle' | 'starting' | 'recording' | 'paused' | 'saving' | 'error'
  backend: null,  // 'offscreen' | 'panel'
  captureMode: 'tab',
  tabId: null,
  windowId: null,
  pageTitle: '',
  elapsedMs: 0,
  totalBytes: 0,
  clickCount: 0,
  formatLabel: '',
  qualityLabel: '',
  hasSiteAudio: false,
  hasMicAudio: false,
  hasClickFx: false,
  lastSaved: null,
  errorMessage: ''
};

let state = { ...INITIAL_STATE };
let badgeResetTimer = null;
let offscreenCleanupTimer = null;
let creatingOffscreenPromise = null;
let startingWatchdogTimer = null;
let customExportFallbackTimer = null;

// Tracks active browser downloads so blob URLs stay alive until Chrome/Firefox finishes writing to disk
const activeDownloads = new Map(); // downloadId -> { blobUrl, keepForPreview }

// Toolbar click now opens action.default_popup cleanly without resizing/compressing the webpage.
ext.commands?.onCommand?.addListener(async (command) => {
  if (command !== 'nukweb-toggle-recording') return;

  if (state.status === 'recording' || state.status === 'paused') {
    await handleStopRecording();
    return;
  }

  if (state.status === 'idle' || state.status === 'error') {
    let openedPopup = false;
    try {
      if (typeof chrome !== 'undefined' && typeof chrome.action?.openPopup === 'function') {
        await chrome.action.openPopup();
        openedPopup = true;
      }
    } catch {}

    if (!openedPopup) {
      ext.windows?.create?.({
        url: ext.runtime.getURL('panel/panel.html?studio=1&autostart=1'),
        type: 'popup',
        width: 410,
        height: 610
      });
      return;
    }

    setTimeout(() => {
      try {
        const res = ext.runtime.sendMessage({ type: MSG.CMD_START_RECORDING });
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {}
    }, 180);
  }
});

async function restoreSessionState() {
  try {
    if (ext.storage?.session) {
      const res = await ext.storage.session.get('nukweb_runtime_state');
      if (res?.nukweb_runtime_state) {
        state = { ...INITIAL_STATE, ...res.nukweb_runtime_state };
      }
    }
  } catch {}
}

function persistSessionState() {
  try {
    if (ext.storage?.session) {
      ext.storage.session.set({ nukweb_runtime_state: state }).catch(() => {});
    }
  } catch {}
}

function broadcastState() {
  persistSessionState();
  try {
    const res = ext.runtime.sendMessage({
      type: MSG.STATE_UPDATED,
      state
    });
    if (res && typeof res.catch === 'function') {
      res.catch(() => {});
    }
  } catch {}
}

function updateBadge() {
  const actionApi = ext.action || ext.browserAction;
  if (!actionApi) return;

  if (badgeResetTimer) {
    clearTimeout(badgeResetTimer);
    badgeResetTimer = null;
  }

  switch (state.status) {
    case 'recording': {
      const text = formatDuration(state.elapsedMs);
      const compact = text.length > 5 ? text.slice(-5) : text.replace(/^0(?=\d:)/, '');
      actionApi.setBadgeBackgroundColor({ color: '#EF4444' });
      actionApi.setBadgeText({ text: compact || 'REC' });
      break;
    }
    case 'paused':
      actionApi.setBadgeBackgroundColor({ color: '#F59E0B' });
      actionApi.setBadgeText({ text: 'PAUS' });
      break;
    case 'saving':
      actionApi.setBadgeBackgroundColor({ color: '#6366F1' });
      actionApi.setBadgeText({ text: 'SAVE' });
      break;
    case 'error':
      actionApi.setBadgeBackgroundColor({ color: '#EF4444' });
      actionApi.setBadgeText({ text: '!' });
      badgeResetTimer = setTimeout(() => {
        actionApi.setBadgeText({ text: '' });
      }, 4500);
      break;
    case 'idle':
    default:
      if (state.lastSaved && Date.now() - state.lastSaved.savedAt < 4500) {
        actionApi.setBadgeBackgroundColor({ color: '#10B981' });
        actionApi.setBadgeText({ text: 'DONE' });
        badgeResetTimer = setTimeout(() => {
          actionApi.setBadgeText({ text: '' });
        }, 3500);
      } else {
        actionApi.setBadgeText({ text: '' });
      }
      break;
  }
}

async function getSavedSettings() {
  try {
    const res = await ext.storage.local.get(STORAGE_KEYS.SETTINGS);
    return { ...DEFAULT_SETTINGS, ...(res?.[STORAGE_KEYS.SETTINGS] || {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

async function injectClickListener(tabId) {
  if (!tabId) return;
  try {
    const tab = await ext.tabs.get(tabId);
    if (!tab || isRestrictedBrowserUrl(tab.url)) return;
    await ext.scripting.executeScript({
      target: { tabId },
      files: ['content/click-listener.js']
    });
  } catch {}
}

async function startFirefoxAudioBridge(tabId) {
  if (!tabId) return false;
  try {
    const tab = await ext.tabs.get(tabId);
    if (!tab || isRestrictedBrowserUrl(tab.url)) return false;

    await ext.scripting.executeScript({
      target: { tabId },
      files: ['content/firefox-audio-bridge.js']
    });

    await ext.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: installFirefoxMainAudioBridge
    });
    return true;
  } catch {
    return false;
  }
}

function installFirefoxMainAudioBridge() {
  if (window.__nukwebMainAudioBridge) {
    window.__nukwebMainAudioBridge.reset();
    return;
  }

  function enhanceOpusSdp(sdp) {
    return sdp.replace(
      /a=fmtp:(\d+)\s+([^\r\n]+)/g,
      (match, pt, params) => {
        if (!sdp.includes(`a=rtpmap:${pt} opus/48000`)) return match;
        return `a=fmtp:${pt} ${params};stereo=1;sprop-stereo=1;maxaveragebitrate=256000;cbr=0`;
      }
    );
  }

  class PageAudioBridge {
    constructor() {
      this.pc = null;
      this.capturedElements = new WeakSet();
      this.observer = null;
      this.senders = [];
      this.pendingIce = [];
      this.remoteReady = false;
      this.active = false;
      this._bindMessaging();
    }

    _post(type, payload = {}) {
      window.postMessage(
        {
          __nukwebSource: 'MAIN_AUDIO_BRIDGE',
          type,
          payload
        },
        '*'
      );
    }

    _bindMessaging() {
      window.addEventListener('message', async (event) => {
        if (event.source !== window || !event.data || event.data.__nukwebSource !== 'EXT_AUDIO_BRIDGE') {
          return;
        }
        const { type, payload } = event.data;
        if (type === 'NUKWEB_FF_AUDIO_OFFER') {
          await this.handleOffer(payload.sdp);
        } else if (type === 'NUKWEB_FF_AUDIO_ICE' && payload.candidate) {
          if (this.pc && this.remoteReady) {
            try {
              await this.pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
            } catch {}
          } else {
            this.pendingIce.push(payload.candidate);
          }
        } else if (type === 'NUKWEB_FF_AUDIO_STOP_BRIDGE') {
          this.stop();
        }
      });
    }

    reset() {
      this.stop();
      this.active = true;
    }

    async handleOffer(offerSdp) {
      this.stop();
      this.active = true;
      this.remoteReady = false;

      this.pc = new RTCPeerConnection({ iceServers: [] });
      this.pc.onicecandidate = (e) => {
        if (e.candidate) {
          this._post('NUKWEB_FF_AUDIO_ICE', {
            target: 'panel',
            candidate: e.candidate.toJSON()
          });
        }
      };

      this._attachMediaElements();
      this._observeDom();
      this._hookWebAudio();

      await this.pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      this.remoteReady = true;
      for (const candidate of this.pendingIce) {
        try {
          await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {}
      }
      this.pendingIce = [];

      const answer = await this.pc.createAnswer();
      const enhancedAnswer = {
        type: answer.type,
        sdp: enhanceOpusSdp(answer.sdp)
      };
      await this.pc.setLocalDescription(enhancedAnswer);

      this._post('NUKWEB_FF_AUDIO_ANSWER', {
        sdp: enhancedAnswer.sdp
      });
    }

    _attachMediaElements() {
      const elements = document.querySelectorAll('audio, video');
      let attached = 0;
      for (const el of elements) {
        if (this._tryAttachElement(el)) attached += 1;
      }
      this._post('NUKWEB_FF_AUDIO_STATUS', { attachedElements: attached });
    }

    _tryAttachElement(el) {
      if (!this.pc || !el || this.capturedElements.has(el)) return false;
      try {
        const stream = el.captureStream ? el.captureStream() : (el.mozCaptureStream ? el.mozCaptureStream() : null);
        if (!stream) return false;
        const audioTracks = stream.getAudioTracks();
        if (!audioTracks.length) {
          el.addEventListener(
            'loadedmetadata',
            () => {
              this.capturedElements.delete(el);
              this._tryAttachElement(el);
            },
            { once: true }
          );
          return false;
        }
        this.capturedElements.add(el);
        for (const track of audioTracks) {
          const sender = this.pc.addTrack(track, stream);
          this.senders.push(sender);
        }
        return true;
      } catch {
        return false;
      }
    }

    _observeDom() {
      if (this.observer) this.observer.disconnect();
      this.observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.matches('audio, video')) {
              this._tryAttachElement(node);
            } else {
              node.querySelectorAll?.('audio, video').forEach((child) => this._tryAttachElement(child));
            }
          }
        }
      });
      this.observer.observe(document.documentElement || document.body, {
        childList: true,
        subtree: true
      });
    }

    _hookWebAudio() {
      if (window.__nukwebAudioNodeHooked) return;
      window.__nukwebAudioNodeHooked = true;
      const bridge = this;
      const origConnect = AudioNode.prototype.connect;
      const ctxStreams = new WeakMap();

      AudioNode.prototype.connect = function patchedConnect(...args) {
        const result = origConnect.apply(this, args);
        try {
          const target = args[0];
          if (
            bridge.active &&
            bridge.pc &&
            this.context &&
            target === this.context.destination &&
            typeof this.context.createMediaStreamDestination === 'function'
          ) {
            let msDest = ctxStreams.get(this.context);
            if (!msDest) {
              msDest = this.context.createMediaStreamDestination();
              ctxStreams.set(this.context, msDest);
              for (const track of msDest.stream.getAudioTracks()) {
                bridge.senders.push(bridge.pc.addTrack(track, msDest.stream));
              }
            }
            origConnect.call(this, msDest);
          }
        } catch {}
        return result;
      };
    }

    stop() {
      this.active = false;
      this.remoteReady = false;
      this.pendingIce = [];
      if (this.observer) {
        this.observer.disconnect();
        this.observer = null;
      }
      if (this.pc) {
        try { this.pc.close(); } catch {}
        this.pc = null;
      }
      this.senders = [];
      this.capturedElements = new WeakSet();
    }
  }

  window.__nukwebMainAudioBridge = new PageAudioBridge();
}

async function ensureOffscreenDocument() {
  if (!supportsOffscreen()) {
    throw new Error('Offscreen documents are not supported in this browser.');
  }
  if (offscreenCleanupTimer) {
    clearTimeout(offscreenCleanupTimer);
    offscreenCleanupTimer = null;
  }

  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });
  if (existing.length > 0) {
    try {
      const pong = await chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_PING });
      if (pong?.ready) return;
    } catch {
      try { await chrome.offscreen.closeDocument(); } catch {}
    }
  }

  creatingOffscreenPromise = new Promise(async (resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      chrome.runtime.onMessage.removeListener(onReady);
      clearTimeout(timeoutId);
      if (err) reject(err);
      else resolve();
    };

    const onReady = (msg) => {
      if (msg?.type === MSG.OFFSCREEN_READY) {
        finish();
      }
    };

    const timeoutId = setTimeout(async () => {
      try {
        const pong = await chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_PING });
        if (pong?.ready) {
          finish();
          return;
        }
      } catch {}
      finish(new Error('Recorder engine timed out while initializing. Please try again.'));
    }, 4500);

    chrome.runtime.onMessage.addListener(onReady);

    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen/offscreen.html',
        reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK', 'BLOBS'],
        justification: 'Record webpage video, high-quality audio, and click sound FX.'
      });
    } catch (err) {
      finish(err);
    }
  }).finally(() => {
    creatingOffscreenPromise = null;
  });

  await creatingOffscreenPromise;
}

function scheduleOffscreenCleanup() {
  if (!supportsOffscreen()) return;
  if (offscreenCleanupTimer) clearTimeout(offscreenCleanupTimer);
  offscreenCleanupTimer = setTimeout(async () => {
    if (
      state.status === 'recording' ||
      state.status === 'paused' ||
      state.status === 'saving' ||
      activeDownloads.size > 0
    ) {
      return;
    }
    try {
      const existing = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT']
      });
      if (existing.length > 0) {
        await chrome.offscreen.closeDocument();
      }
    } catch {}
  }, 60_000);
}

function armStartingWatchdog() {
  clearStartingWatchdog();
  startingWatchdogTimer = setTimeout(() => {
    if (state.status === 'starting' && state.backend === 'offscreen') {
      state = {
        ...INITIAL_STATE,
        status: 'error',
        errorMessage: 'Capture took too long to start. Please try again.',
        lastSaved: state.lastSaved
      };
      broadcastState();
      updateBadge();
    }
  }, 8000);
}

function clearStartingWatchdog() {
  if (startingWatchdogTimer) {
    clearTimeout(startingWatchdogTimer);
    startingWatchdogTimer = null;
  }
}

async function startOffscreenCapture(payload) {
  state = {
    ...INITIAL_STATE,
    status: 'starting',
    backend: 'offscreen',
    captureMode: payload.captureMode || 'tab',
    tabId: payload.tabId || null,
    windowId: payload.windowId || null,
    pageTitle: payload.pageTitle || (payload.captureMode === 'screen' ? 'screen' : 'webpage'),
    lastSaved: state.lastSaved,
    errorMessage: ''
  };
  broadcastState();
  updateBadge();
  armStartingWatchdog();

  await ensureOffscreenDocument();
  if (payload.tabId) {
    await injectClickListener(payload.tabId);
  }

  const response = await chrome.runtime.sendMessage({
    type: MSG.OFFSCREEN_START,
    ...payload
  });

  if (!response || response.ok !== true) {
    clearStartingWatchdog();
    throw new Error(response?.error || 'Could not reach the offscreen recorder.');
  }
}

async function triggerBrowserDownload({
  blobUrl,
  filename,
  subfolder = '',
  saveAs = false
}) {
  const relativePath = buildDownloadPath(subfolder, filename);

  const runDownload = (path) =>
    new Promise((resolve, reject) => {
      ext.downloads.download(
        {
          url: blobUrl,
          filename: path,
          saveAs: Boolean(saveAs),
          conflictAction: 'uniquify'
        },
        (downloadId) => {
          if (ext.runtime?.lastError) {
            reject(new Error(ext.runtime.lastError.message));
          } else if (typeof downloadId !== 'number') {
            reject(new Error('Browser refused download request.'));
          } else {
            resolve(downloadId);
          }
        }
      );
    });

  let downloadId;
  let usedPath = relativePath;
  try {
    downloadId = await runDownload(relativePath);
  } catch (err) {
    // If custom subfolder path was rejected by OS/browser, retry cleanly in root Downloads folder
    if (relativePath !== filename) {
      usedPath = filename;
      downloadId = await runDownload(filename);
    } else {
      throw err;
    }
  }

  activeDownloads.set(downloadId, { blobUrl });
  return { downloadId, usedPath };
}

ext.downloads?.onChanged?.addListener((delta) => {
  if (!activeDownloads.has(delta.id)) return;
  const st = delta.state?.current;
  if (st === 'complete' || st === 'interrupted') {
    const info = activeDownloads.get(delta.id);
    activeDownloads.delete(delta.id);
    if (info?.blobUrl) {
      // Keep blobUrl briefly for panel preview, then let offscreen clean up
      setTimeout(() => {
        try {
          const res = ext.runtime.sendMessage({ type: MSG.REVOKE_BLOB_URL, blobUrl: info.blobUrl });
          if (res && typeof res.catch === 'function') res.catch(() => {});
        } catch {}
      }, 15_000);
    }
    if (state.backend === 'offscreen') {
      scheduleOffscreenCleanup();
    }
  }
});

async function handleStopRecording() {
  if (state.status !== 'recording' && state.status !== 'paused') {
    return { ok: true };
  }
  state.status = 'saving';
  broadcastState();
  updateBadge();

  if (state.backend === 'offscreen') {
    await ext.runtime.sendMessage({ type: MSG.OFFSCREEN_STOP });
  } else if (state.backend === 'panel') {
    await ext.runtime.sendMessage({ type: MSG.PANEL_STOP });
  }
  return { ok: true };
}

async function handleTogglePause() {
  if (state.status !== 'recording' && state.status !== 'paused') {
    return { ok: false };
  }
  if (state.backend === 'offscreen') {
    await ext.runtime.sendMessage({ type: MSG.OFFSCREEN_PAUSE });
  } else if (state.backend === 'panel') {
    await ext.runtime.sendMessage({ type: MSG.PANEL_PAUSE });
  }
  return { ok: true };
}

function finalizeSavedState(savedInfo) {
  if (customExportFallbackTimer) {
    clearTimeout(customExportFallbackTimer);
    customExportFallbackTimer = null;
  }
  if (state.backend === 'offscreen') {
    scheduleOffscreenCleanup();
  } else if (state.backend === 'panel' && state.tabId) {
    ext.tabs.sendMessage(state.tabId, { type: MSG.FF_AUDIO_STOP_BRIDGE }).catch(() => {});
  }
  state = {
    ...INITIAL_STATE,
    lastSaved: savedInfo
  };
  ext.storage.local.set({ [STORAGE_KEYS.LAST_SAVE]: savedInfo }).catch(() => {});
  broadcastState();
  updateBadge();
}

ext.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (state.status !== 'recording' && state.status !== 'paused') return;
  if (changeInfo.status !== 'complete') return;

  if (tabId === state.tabId || state.captureMode === 'window' || state.captureMode === 'screen') {
    injectClickListener(tabId);
  }
});

ext.tabs.onActivated.addListener(({ tabId }) => {
  if (state.status !== 'recording' && state.status !== 'paused') return;
  if (state.captureMode === 'window' || state.captureMode === 'screen') {
    injectClickListener(tabId);
  }
});

ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  switch (message.type) {
    case MSG.GET_STATE:
      sendResponse({ state });
      return false;

    case MSG.WARMUP_OFFSCREEN:
      ensureOffscreenDocument()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;

    case MSG.START_TAB_CAPTURE:
      startOffscreenCapture({ ...message, captureMode: 'tab', sourceType: 'tab' })
        .then(() => sendResponse({ ok: true }))
        .catch((err) => {
          clearStartingWatchdog();
          state.status = 'error';
          state.errorMessage = err.message || 'Could not start capture.';
          broadcastState();
          updateBadge();
          sendResponse({ ok: false, error: state.errorMessage });
        });
      return true;

    case MSG.PANEL_REGISTER_DIRECT:
      state = {
        ...INITIAL_STATE,
        status: 'starting',
        backend: 'panel',
        captureMode: message.captureMode || 'screen',
        tabId: message.tabId || null,
        windowId: message.windowId || null,
        pageTitle: message.pageTitle || 'screen',
        lastSaved: state.lastSaved
      };
      broadcastState();
      updateBadge();
      sendResponse({ ok: true });
      return false;

    case MSG.STOP_RECORDING:
      handleStopRecording()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.TOGGLE_PAUSE:
      handleTogglePause()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case MSG.RECORDER_STARTED:
      clearStartingWatchdog();
      state.status = 'recording';
      state.elapsedMs = 0;
      state.totalBytes = 0;
      state.clickCount = 0;
      state.formatLabel = message.formatLabel || '';
      state.qualityLabel = message.qualityLabel || '';
      state.hasSiteAudio = Boolean(message.hasSiteAudio);
      state.hasMicAudio = Boolean(message.hasMicAudio);
      state.hasClickFx = Boolean(message.hasClickFx);
      state.errorMessage = '';
      if (state.tabId) {
        injectClickListener(state.tabId);
      }
      broadcastState();
      updateBadge();
      return false;

    case MSG.RECORDER_TICK:
      if (state.status === 'recording' || state.status === 'paused') {
        state.elapsedMs = message.elapsedMs || 0;
        state.totalBytes = message.totalBytes || 0;
        state.clickCount = message.clickCount || 0;
        state.status = message.isPaused ? 'paused' : 'recording';
        broadcastState();
        updateBadge();
      }
      return false;

    case MSG.RECORDER_PAUSED:
      state.status = message.isPaused ? 'paused' : 'recording';
      broadcastState();
      updateBadge();
      return false;

    case MSG.OFFSCREEN_EXPORT_READY: {
      (async () => {
        const settings = message.settings || (await getSavedSettings());
        if (settings.saveMode === 'custom') {
          // Wait briefly for an open panel to claim custom-folder direct write;
          // if no panel claims within 700ms (e.g., panel closed during hotkey stop), fall back to Downloads.
          if (customExportFallbackTimer) clearTimeout(customExportFallbackTimer);
          customExportFallbackTimer = setTimeout(async () => {
            customExportFallbackTimer = null;
            if (state.status === 'saving') {
              try {
                const { downloadId, usedPath } = await triggerBrowserDownload({
                  blobUrl: message.blobUrl,
                  filename: message.filename,
                  subfolder: '',
                  saveAs: false
                });
                finalizeSavedState({
                  filename: message.filename,
                  locationLabel: `Downloads/${usedPath}`,
                  downloadId,
                  blobUrl: message.blobUrl,
                  sizeBytes: message.sizeBytes,
                  elapsedMs: message.elapsedMs,
                  clickCount: message.clickCount,
                  ext: message.ext,
                  formatLabel: message.formatLabel,
                  savedAt: Date.now()
                });
              } catch (err) {
                state = {
                  ...INITIAL_STATE,
                  status: 'error',
                  errorMessage: err.message || 'Could not save video.'
                };
                broadcastState();
                updateBadge();
              }
            }
          }, 700);
          return;
        }

        try {
          const { downloadId, usedPath } = await triggerBrowserDownload({
            blobUrl: message.blobUrl,
            filename: message.filename,
            subfolder: settings.downloadSubfolder,
            saveAs: settings.askWhereToSave
          });
          finalizeSavedState({
            filename: message.filename,
            locationLabel: `Downloads/${usedPath}`,
            downloadId,
            blobUrl: message.blobUrl,
            sizeBytes: message.sizeBytes,
            elapsedMs: message.elapsedMs,
            clickCount: message.clickCount,
            ext: message.ext,
            formatLabel: message.formatLabel,
            savedAt: Date.now()
          });
        } catch (err) {
          state = {
            ...INITIAL_STATE,
            status: 'error',
            errorMessage: err.message || 'Could not save video to Downloads.'
          };
          broadcastState();
          updateBadge();
        }
      })();
      return false;
    }

    case MSG.CUSTOM_SAVE_CLAIMED:
      if (customExportFallbackTimer) {
        clearTimeout(customExportFallbackTimer);
        customExportFallbackTimer = null;
      }
      return false;

    case MSG.CUSTOM_SAVE_NEEDS_PERMISSION:
      if (customExportFallbackTimer) {
        clearTimeout(customExportFallbackTimer);
        customExportFallbackTimer = null;
      }
      state = {
        ...INITIAL_STATE,
        status: 'idle',
        lastSaved: state.lastSaved
      };
      broadcastState();
      updateBadge();
      return false;

    case MSG.CUSTOM_SAVE_DONE:
      finalizeSavedState({
        filename: message.filename,
        locationLabel: message.locationLabel || message.filename,
        downloadId: message.downloadId || null,
        blobUrl: message.blobUrl || null,
        sizeBytes: message.sizeBytes,
        elapsedMs: message.elapsedMs,
        clickCount: message.clickCount,
        ext: message.ext,
        formatLabel: message.formatLabel,
        savedAt: Date.now()
      });
      return false;

    case MSG.DOWNLOAD_VIDEO:
      triggerBrowserDownload(message)
        .then((res) => sendResponse({ ok: true, ...res }))
        .catch((err) => sendResponse({ ok: false, error: err.message || 'Download failed.' }));
      return true;

    case MSG.OPEN_DOWNLOAD_ITEM:
      if (typeof message.downloadId === 'number' && ext.downloads?.show) {
        try { ext.downloads.show(message.downloadId); } catch {}
      } else if (ext.downloads?.showDefaultFolder) {
        try { ext.downloads.showDefaultFolder(); } catch {}
      }
      return false;

    case MSG.RECORDER_ERROR:
      clearStartingWatchdog();
      if (state.backend === 'offscreen') {
        scheduleOffscreenCleanup();
      }
      state = {
        ...INITIAL_STATE,
        status: 'error',
        errorMessage: message.error || 'Recording failed.',
        lastSaved: state.lastSaved
      };
      broadcastState();
      updateBadge();
      return false;

    case MSG.FF_AUDIO_START_BRIDGE:
      startFirefoxAudioBridge(message.tabId || state.tabId)
        .then((ok) => sendResponse({ ok }))
        .catch(() => sendResponse({ ok: false }));
      return true;

    case MSG.FF_AUDIO_OFFER:
    case MSG.FF_AUDIO_ICE:
    case MSG.FF_AUDIO_STOP_BRIDGE:
      if (message.target !== 'panel' && state.tabId) {
        ext.tabs.sendMessage(state.tabId, message).catch(() => {});
      }
      return false;

    default:
      return false;
  }
});

restoreSessionState();
