import {
  CLICK_FX_LEVELS,
  CLICK_FX_STYLES,
  COLOR_PROFILES,
  DEFAULT_SETTINGS,
  FORMAT_PROFILES,
  MSG,
  QUALITY_PRESETS,
  STORAGE_KEYS
} from '../shared/constants.js';
import {
  ext,
  isFirefoxBrowser,
  isRestrictedBrowserUrl,
  supportsTabCapture
} from '../shared/browser-api.js';
import {
  buildDownloadPath,
  formatBytes,
  formatDuration,
  probeFormatSupport,
  resolveRecorderFormat,
  sanitizeSubfolder
} from '../shared/media-formats.js';
import {
  clearCustomDirectoryHandle,
  getCustomDirectoryHandle,
  pickCustomDirectory,
  saveBlobToCustomDirectory,
  supportsDirectoryPicker
} from '../shared/folder-store.js';
import { previewClickSound } from '../shared/audio-engine.js';
import { warmupWebCodecsMp4 } from '../shared/webcodecs-mp4.js';
import { NukwebRecorderCore } from '../shared/recorder-core.js';
import {
  OdometerTimer,
  animateSegmentedGlider,
  attachPressSpring,
  crossFadeHint,
  drawSvgStroke,
  emitRipple,
  mountFluidOrb,
  mountHalftoneMatrix,
  popElement,
  shakeError,
  slideView,
  staggerLeaderPaths,
  staggerReveal
} from '../shared/motion.js';

const el = {
  brandOrb: document.getElementById('brandOrb'),
  statusBadge: document.getElementById('statusBadge'),
  settingsToggleBtn: document.getElementById('settingsToggleBtn'),
  gearIcon: document.getElementById('gearIcon'),
  backIcon: document.getElementById('backIcon'),
  mainView: document.getElementById('mainView'),
  settingsView: document.getElementById('settingsView'),
  idleSection: document.getElementById('idleSection'),
  liveSection: document.getElementById('liveSection'),
  segGlider: document.getElementById('segGlider'),
  modeTabBtn: document.getElementById('modeTabBtn'),
  modeWindowBtn: document.getElementById('modeWindowBtn'),
  modeScreenBtn: document.getElementById('modeScreenBtn'),
  startBtn: document.getElementById('startBtn'),
  startTitle: document.getElementById('startTitle'),
  startSubPrefix: document.getElementById('startSubPrefix'),
  activeSpecInline: document.getElementById('activeSpecInline'),
  siteAudioToggle: document.getElementById('siteAudioToggle'),
  siteAudioLabel: document.getElementById('siteAudioLabel'),
  micToggle: document.getElementById('micToggle'),
  clickFxToggle: document.getElementById('clickFxToggle'),
  previewClickBtn: document.getElementById('previewClickBtn'),
  audioMixSummary: document.getElementById('audioMixSummary'),
  outputSummary: document.getElementById('outputSummary'),
  quickFolderLink: document.getElementById('quickFolderLink'),
  specimenCard: document.getElementById('specimenCard'),
  specimenCapTag: document.getElementById('specimenCapTag'),
  halftoneCanvas: document.getElementById('halftoneCanvas'),
  telemetrySignal: document.getElementById('telemetrySignal'),
  telemetryColor: document.getElementById('telemetryColor'),
  liveCard: document.querySelector('#liveSection .live-card'),
  liveModeText: document.getElementById('liveModeText'),
  liveWave: document.getElementById('liveWave'),
  liveFormatChip: document.getElementById('liveFormatChip'),
  liveTimer: document.getElementById('liveTimer'),
  liveRadar: document.getElementById('liveRadar'),
  radarRateTag: document.getElementById('radarRateTag'),
  liveSize: document.getElementById('liveSize'),
  liveClicks: document.getElementById('liveClicks'),
  liveQuality: document.getElementById('liveQuality'),
  liveAudioChips: document.getElementById('liveAudioChips'),
  pauseBtn: document.getElementById('pauseBtn'),
  stopBtn: document.getElementById('stopBtn'),
  pendingSaveBanner: document.getElementById('pendingSaveBanner'),
  pendingSaveTitle: document.getElementById('pendingSaveTitle'),
  pendingSaveMeta: document.getElementById('pendingSaveMeta'),
  confirmCustomSaveBtn: document.getElementById('confirmCustomSaveBtn'),
  fallbackDownloadsBtn: document.getElementById('fallbackDownloadsBtn'),
  savedCard: document.getElementById('savedCard'),
  savedCheckPath: document.getElementById('savedCheckPath'),
  savedLocation: document.getElementById('savedLocation'),
  previewPlayer: document.getElementById('previewPlayer'),
  savedMeta: document.getElementById('savedMeta'),
  showInFolderBtn: document.getElementById('showInFolderBtn'),
  saveCopyAsBtn: document.getElementById('saveCopyAsBtn'),
  errorBanner: document.getElementById('errorBanner'),
  errorText: document.getElementById('errorText'),
  fallbackScreenBtn: document.getElementById('fallbackScreenBtn'),
  folderCurrentLabel: document.getElementById('folderCurrentLabel'),
  chooseCustomFolderBtn: document.getElementById('chooseCustomFolderBtn'),
  resetFolderBtn: document.getElementById('resetFolderBtn'),
  downloadsSubfolderField: document.getElementById('downloadsSubfolderField'),
  subfolderInput: document.getElementById('subfolderInput'),
  askWhereToSaveCheck: document.getElementById('askWhereToSaveCheck'),
  qualitySelect: document.getElementById('qualitySelect'),
  qualityHint: document.getElementById('qualityHint'),
  formatSelect: document.getElementById('formatSelect'),
  formatHint: document.getElementById('formatHint'),
  colorProfileSelect: document.getElementById('colorProfileSelect'),
  colorProfileHint: document.getElementById('colorProfileHint'),
  clickStyleSelect: document.getElementById('clickStyleSelect'),
  clickLevelSelect: document.getElementById('clickLevelSelect'),
  settingsPreviewClickBtn: document.getElementById('settingsPreviewClickBtn'),
  clickLiveMonitorCheck: document.getElementById('clickLiveMonitorCheck'),
  micCleanCheck: document.getElementById('micCleanCheck'),
  keepTabAudioCheck: document.getElementById('keepTabAudioCheck')
};

let settings = { ...DEFAULT_SETTINGS };
let runtimeState = { status: 'idle' };
let inSettings = false;
let directRecorder = null;
let bridgePc = null;
let pendingSavePayload = null;
let localPreviewUrl = null;
let activeTargetTabId = null;
let cachedActiveTab = null;
const urlParams = new URLSearchParams(window.location.search);
const isDetachedStudio = urlParams.get('studio') === '1';
const autoStartRequested = urlParams.get('autostart') === '1';
let isToolbarPopup = false;
let autoCloseArmed = false;
let autoCloseTimer = null;
let studioRecordedOnce = false;
let lastRenderedCaptureMode = null;
let lastRenderedStatus = null;
let lastClickCount = 0;
let fluidOrb = null;
let halftoneMatrix = null;
let wasRadarDrawn = false;
let timerOdometer = null;
const formatSupport = probeFormatSupport();
const hasFolderPicker = supportsDirectoryPicker();

async function refreshCachedActiveTab() {
  try {
    const [tab] = await ext.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab && !String(tab.url || '').startsWith(ext.runtime.getURL(''))) {
      cachedActiveTab = tab;
    } else {
      const normalTabs = await ext.tabs.query({ active: true, windowType: 'normal' });
      const webTab = normalTabs.find((t) => !String(t.url || '').startsWith(ext.runtime.getURL('')));
      if (webTab) cachedActiveTab = webTab;
    }
  } catch {}
  return cachedActiveTab;
}

function sendMsg(payload) {
  try {
    const res = ext.runtime.sendMessage(payload);
    if (res && typeof res.catch === 'function') res.catch(() => {});
    return res;
  } catch {
    return Promise.resolve(null);
  }
}

function populateSelects() {
  el.qualitySelect.replaceChildren(
    ...Object.values(QUALITY_PRESETS).map((preset) => {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.label;
      return opt;
    })
  );

  el.formatSelect.replaceChildren(
    ...Object.values(FORMAT_PROFILES).map((profile) => {
      const opt = document.createElement('option');
      opt.value = profile.id;
      const unavailableMp4 = profile.id === 'mp4' && !formatSupport.mp4;
      opt.textContent = unavailableMp4 ? `${profile.label} (uses WebM here)` : profile.label;
      return opt;
    })
  );

  el.colorProfileSelect.replaceChildren(
    ...Object.values(COLOR_PROFILES).map((profile) => {
      const opt = document.createElement('option');
      opt.value = profile.id;
      opt.textContent = profile.label;
      return opt;
    })
  );

  el.clickStyleSelect.replaceChildren(
    ...Object.values(CLICK_FX_STYLES).map((style) => {
      const opt = document.createElement('option');
      opt.value = style.id;
      opt.textContent = style.label;
      return opt;
    })
  );

  el.clickLevelSelect.replaceChildren(
    ...Object.values(CLICK_FX_LEVELS).map((lvl) => {
      const opt = document.createElement('option');
      opt.value = lvl.id;
      opt.textContent = lvl.label;
      return opt;
    })
  );
}

async function loadSettings() {
  try {
    const res = await ext.storage.local.get(STORAGE_KEYS.SETTINGS);
    const stored = res?.[STORAGE_KEYS.SETTINGS] || {};
    settings = { ...DEFAULT_SETTINGS, ...stored };
    if (
      stored.presetVersion !== DEFAULT_SETTINGS.presetVersion ||
      !QUALITY_PRESETS[settings.qualityPreset] ||
      !COLOR_PROFILES[settings.colorProfile]
    ) {
      settings.qualityPreset = DEFAULT_SETTINGS.qualityPreset;
      settings.colorProfile = COLOR_PROFILES[settings.colorProfile]
        ? settings.colorProfile
        : DEFAULT_SETTINGS.colorProfile;
      settings.presetVersion = DEFAULT_SETTINGS.presetVersion;
      await saveSettings();
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
  if (settings.saveMode === 'custom') {
    const handle = await getCustomDirectoryHandle();
    if (!handle) {
      settings.saveMode = 'downloads';
      settings.customFolderName = '';
    } else {
      settings.customFolderName = handle.name;
    }
  }
}

async function saveSettings() {
  try {
    await ext.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings });
  } catch {}
}

function showError(msg, allowScreenFallback = false) {
  if (!msg) {
    el.errorBanner.classList.add('hidden');
    el.errorText.textContent = '';
    el.fallbackScreenBtn.classList.add('hidden');
    return;
  }
  const isNew = el.errorBanner.classList.contains('hidden') || el.errorText.textContent !== msg;
  el.errorText.textContent = msg;
  el.fallbackScreenBtn.classList.toggle('hidden', !allowScreenFallback);
  el.errorBanner.classList.remove('hidden');
  if (isNew) shakeError(el.errorBanner);
}

function getFolderDisplayText() {
  if (settings.saveMode === 'custom' && settings.customFolderName) {
    return `Folder: ${settings.customFolderName}`;
  }
  if (settings.askWhereToSave) {
    return 'Ask every time (Save As)';
  }
  const cleanSub = sanitizeSubfolder(settings.downloadSubfolder);
  return cleanSub ? `Downloads / ${cleanSub}` : 'Downloads folder';
}

const CAPTURE_MODE_UI = {
  tab: {
    startTitle: 'Start Recording',
    subPrefix: () => (supportsTabCapture() ? 'Clean · Alt+Shift+R · ' : 'Clean video · '),
    audioLabel: 'Site Audio',
    mixLabel: 'Site Audio',
    liveText: 'Recording Tab'
  },
  window: {
    startTitle: 'Record Browser + Tabs',
    subPrefix: () => 'Tabs + search bar · ',
    audioLabel: 'Browser Audio',
    mixLabel: 'Browser Audio',
    liveText: 'Recording Browser'
  },
  screen: {
    startTitle: 'Choose Screen & Record',
    subPrefix: () => 'Full display · Stop via icon or Alt+Shift+R · ',
    audioLabel: 'Screen Audio',
    mixLabel: 'Screen Audio',
    liveText: 'Recording Screen'
  }
};

function renderSettingsUI() {
  const quality = QUALITY_PRESETS[settings.qualityPreset] || QUALITY_PRESETS.smooth60;
  const formatProfile = FORMAT_PROFILES[settings.videoFormat] || FORMAT_PROFILES.auto;
  const colorProfile = COLOR_PROFILES[settings.colorProfile] || COLOR_PROFILES.iphone_vivid;
  const resolved = resolveRecorderFormat(settings.videoFormat, true);
  const style = CLICK_FX_STYLES[settings.clickFxStyle] || CLICK_FX_STYLES.tactile;
  const level = CLICK_FX_LEVELS[settings.clickFxLevel] || CLICK_FX_LEVELS.balanced;
  const mode = CAPTURE_MODE_UI[settings.captureMode] ? settings.captureMode : 'tab';
  const modeMeta = CAPTURE_MODE_UI[mode];

  el.modeTabBtn?.classList.toggle('active', mode === 'tab');
  el.modeWindowBtn?.classList.toggle('active', mode === 'window');
  el.modeScreenBtn?.classList.toggle('active', mode === 'screen');
  if (el.segGlider) {
    const activeBtn =
      mode === 'window' ? el.modeWindowBtn : mode === 'screen' ? el.modeScreenBtn : el.modeTabBtn;
    animateSegmentedGlider(el.segGlider, lastRenderedCaptureMode, mode, activeBtn);
    lastRenderedCaptureMode = mode;
  }
  el.activeSpecInline.textContent = `${quality.shortLabel} · ${resolved.ext.toUpperCase()} · ${colorProfile.shortLabel}`;

  el.startTitle.textContent = modeMeta.startTitle;
  el.startSubPrefix.textContent = modeMeta.subPrefix();
  el.siteAudioLabel.textContent = modeMeta.audioLabel;

  el.siteAudioToggle.classList.toggle('active', settings.includeSiteAudio);
  el.siteAudioToggle.setAttribute('aria-pressed', String(settings.includeSiteAudio));

  el.micToggle.classList.toggle('active', settings.includeMic);
  el.micToggle.setAttribute('aria-pressed', String(settings.includeMic));

  el.clickFxToggle.classList.toggle('active', settings.clickFxEnabled);
  el.clickFxToggle.setAttribute('aria-pressed', String(settings.clickFxEnabled));

  const mixParts = [];
  if (settings.includeSiteAudio) {
    mixParts.push(modeMeta.mixLabel);
  }
  if (settings.includeMic) mixParts.push('Mic');
  if (settings.clickFxEnabled) mixParts.push(`Click FX (${level.label})`);
  el.audioMixSummary.textContent = mixParts.length ? mixParts.join(' + ') : 'Silent video';
  el.outputSummary.textContent = `${resolved.label} · ${quality.shortLabel}`;
  el.quickFolderLink.textContent = `${getFolderDisplayText()} (Change)`;

  if (el.specimenCapTag) el.specimenCapTag.textContent = `${quality.fps} HZ`;
  if (el.telemetrySignal) {
    const codecCode = resolved.ext === 'mp4' ? 'AVC1' : resolved.ext.toUpperCase();
    const mbps = Math.round((quality.videoBitsPerSecond || 16_000_000) / 1_000_000);
    el.telemetrySignal.textContent = `${codecCode} · ${mbps}M VBR`;
  }
  if (el.telemetryColor) {
    el.telemetryColor.textContent =
      colorProfile.id === 'iphone_vivid' ? 'BT.709 VIVID' : 'NATIVE 1:1';
  }
  if (el.radarRateTag) el.radarRateTag.textContent = `${quality.fps}FPS`;

  // Folder settings UI
  el.folderCurrentLabel.textContent = getFolderDisplayText();
  el.chooseCustomFolderBtn.classList.toggle('hidden', !hasFolderPicker);
  el.resetFolderBtn.classList.toggle('hidden', settings.saveMode !== 'custom');
  el.downloadsSubfolderField.classList.toggle('hidden', settings.saveMode === 'custom');
  el.subfolderInput.value = settings.downloadSubfolder || '';
  el.askWhereToSaveCheck.checked = Boolean(settings.askWhereToSave);

  el.qualitySelect.value = quality.id;
  el.qualityHint.textContent = quality.hint;

  el.formatSelect.value = formatProfile.id;
  el.formatHint.textContent = `${formatProfile.hint}. Outputs: ${resolved.label}.`;

  el.colorProfileSelect.value = colorProfile.id;
  el.colorProfileHint.textContent = colorProfile.hint;

  el.clickStyleSelect.value = style.id;
  el.clickLevelSelect.value = level.id;
  el.clickLiveMonitorCheck.checked = Boolean(settings.clickFxLiveMonitor);
  el.micCleanCheck.checked = Boolean(settings.micCleanMode);
  el.keepTabAudioCheck.checked = Boolean(settings.keepHearingTabAudio);
}

function renderSavedCard(saved) {
  if (!saved) {
    el.savedCard.classList.add('hidden');
    return;
  }

  const wasHidden = el.savedCard.classList.contains('hidden');
  el.savedCard.classList.remove('hidden');
  if (wasHidden) {
    staggerReveal([el.savedCard], { y: 8, duration: 220, staggerMs: 0 });
    popElement(el.savedCard.querySelector('.saved-badge'), 0.84, 'saved-badge-pop');
    drawSvgStroke(el.savedCheckPath, 120, 240);
  }
  el.savedLocation.textContent = saved.locationLabel || 'Downloads';
  el.savedMeta.textContent = `${saved.filename} · ${formatBytes(saved.sizeBytes)} · ${formatDuration(saved.elapsedMs)}`;

  const previewUrl = localPreviewUrl || saved.blobUrl;
  if (previewUrl) {
    if (el.previewPlayer.src !== previewUrl) {
      el.previewPlayer.src = previewUrl;
    }
    el.previewPlayer.classList.remove('hidden');
  } else {
    el.previewPlayer.classList.add('hidden');
  }

  el.showInFolderBtn.classList.toggle('hidden', typeof saved.downloadId !== 'number');
  el.saveCopyAsBtn.classList.toggle('hidden', !previewUrl);
}

function renderRuntimeState() {
  const status = runtimeState?.status || 'idle';
  const isLive = status === 'recording' || status === 'paused' || status === 'saving';
  const statusChanged = status !== lastRenderedStatus;

  el.idleSection.classList.toggle('hidden', isLive);
  el.liveSection.classList.toggle('hidden', !isLive);

  el.statusBadge.className = 'status-badge';
  if (status === 'recording') {
    if (isDetachedStudio) studioRecordedOnce = true;
    el.statusBadge.textContent = 'LIVE';
    el.statusBadge.classList.add('live');
    fluidOrb?.setState('recording');
    if (autoCloseArmed && !autoCloseTimer) {
      autoCloseArmed = false;
      autoCloseTimer = setTimeout(() => {
        autoCloseTimer = null;
        if (isToolbarPopup) {
          window.close();
        } else if (isDetachedStudio) {
          minimizeDetachedStudio();
        }
      }, 40);
    }
  } else if (status === 'paused') {
    el.statusBadge.textContent = 'Paused';
    el.statusBadge.classList.add('paused');
    fluidOrb?.setState('paused');
  } else if (status === 'saving') {
    autoCloseArmed = false;
    el.statusBadge.textContent = 'Saving...';
    fluidOrb?.setState('starting');
  } else if (status === 'starting') {
    el.statusBadge.textContent = 'Starting...';
    fluidOrb?.setState('starting');
  } else {
    autoCloseArmed = false;
    el.statusBadge.textContent = 'Ready';
    fluidOrb?.setState(runtimeState?.lastSaved ? 'saved' : 'idle');
    if (isDetachedStudio && studioRecordedOnce && runtimeState?.lastSaved && !pendingSavePayload) {
      studioRecordedOnce = false;
      setTimeout(() => {
        window.close();
      }, 650);
    }
  }

  const visualState =
    status === 'idle' && runtimeState?.lastSaved
      ? 'saved'
      : status;
  halftoneMatrix?.setMode(visualState);
  el.liveCard?.classList.toggle('is-paused', status === 'paused' || status === 'saving');

  if (statusChanged && lastRenderedStatus !== null) {
    popElement(el.statusBadge, 0.84);
    staggerReveal(
      isLive ? [el.liveSection] : [el.idleSection],
      { y: 6, duration: 200, staggerMs: 0 }
    );
  }
  lastRenderedStatus = status;

  el.startBtn.disabled = status === 'starting';

  if (isLive) {
    if (inSettings) setView(false);
    el.savedCard.classList.add('hidden');
    el.pendingSaveBanner.classList.add('hidden');
    if (!wasRadarDrawn && el.liveRadar) {
      wasRadarDrawn = true;
      staggerLeaderPaths(el.liveRadar);
    }

    const modeMeta = CAPTURE_MODE_UI[runtimeState.captureMode] || CAPTURE_MODE_UI.tab;
    el.liveModeText.textContent = modeMeta.liveText;
    el.liveFormatChip.textContent = runtimeState.formatLabel || 'Video';
    const timeText = formatDuration(runtimeState.elapsedMs || 0);
    if (timerOdometer) {
      timerOdometer.setText(timeText);
    } else {
      el.liveTimer.textContent = timeText;
    }
    el.liveSize.textContent = formatBytes(runtimeState.totalBytes || 0);
    const clicks = runtimeState.clickCount || 0;
    el.liveClicks.textContent = `${clicks} ${clicks === 1 ? 'click' : 'clicks'}`;
    if (clicks > lastClickCount) {
      popElement(el.liveClicks, 0.86, 'clicks-pop');
    }
    lastClickCount = clicks;
    el.liveWave?.classList.toggle('paused', status === 'paused' || status === 'saving');
    el.liveQuality.textContent = runtimeState.qualityLabel || 'Highest';

    const chips = [];
    if (runtimeState.hasSiteAudio) {
      chips.push(modeMeta.mixLabel);
    }
    if (runtimeState.hasMicAudio) chips.push('Microphone');
    if (runtimeState.hasClickFx) chips.push('Click FX');
    if (chips.length === 0) chips.push('Silent Video');

    el.liveAudioChips.replaceChildren(
      ...chips.map((name) => {
        const span = document.createElement('span');
        span.className = 'meta-chip';
        span.textContent = name;
        return span;
      })
    );

    el.pauseBtn.textContent = status === 'paused' ? 'Resume' : 'Pause';
    el.pauseBtn.disabled = status === 'saving';
    el.stopBtn.disabled = status === 'saving';
  } else {
    lastClickCount = 0;
    wasRadarDrawn = false;
  }

  if (status === 'idle' && runtimeState.lastSaved && !pendingSavePayload) {
    if (!localPreviewUrl && runtimeState.lastSaved.blobUrl?.startsWith('blob:')) {
      fetch(runtimeState.lastSaved.blobUrl)
        .then((r) => (r.ok ? r.blob() : null))
        .then((blob) => {
          if (blob && !localPreviewUrl) {
            updateLocalPreview(blob);
            renderSavedCard(runtimeState.lastSaved);
          }
        })
        .catch(() => {});
    }
    renderSavedCard(runtimeState.lastSaved);
  }

  if (status === 'error' && runtimeState.errorMessage) {
    showError(runtimeState.errorMessage, settings.captureMode === 'tab');
  }
}

function setView(showSettings) {
  const changed = inSettings !== showSettings;
  inSettings = showSettings;
  el.mainView.classList.toggle('hidden', showSettings);
  el.settingsView.classList.toggle('hidden', !showSettings);
  el.gearIcon.classList.toggle('hidden', showSettings);
  el.backIcon.classList.toggle('hidden', !showSettings);
  el.settingsToggleBtn.setAttribute('aria-label', showSettings ? 'Back to recorder' : 'Open settings');

  const activeIcon = showSettings ? el.backIcon : el.gearIcon;
  popElement(activeIcon, 0.72, 'nav-icon');

  const targetView = showSettings ? el.settingsView : el.mainView;
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (changed) {
    slideView(targetView, showSettings ? 1 : -1);
  }
  const visibleChildren = showSettings
    ? el.settingsView.querySelectorAll('.settings-card')
    : el.mainView.querySelectorAll('.composer-card, .summary-card, .specimen-card, .saved-card:not(.hidden)');
  staggerReveal(visibleChildren, { y: 8, duration: 200, staggerMs: 36 });
}

async function acquireMicrophoneDirect(cleanMode) {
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

async function acquireDisplayDirect(quality) {
  const videoConstraints = {
    width: { max: quality.width },
    height: { max: quality.height },
    frameRate: { ideal: quality.fps, max: Math.max(quality.fps, 120) }
  };

  if (settings.captureMode === 'tab') {
    videoConstraints.displaySurface = 'browser';
  } else if (settings.captureMode === 'window') {
    videoConstraints.displaySurface = 'window';
  } else if (settings.captureMode === 'screen') {
    videoConstraints.displaySurface = 'monitor';
  }

  const extraDisplayOpts =
    settings.captureMode === 'window' || settings.captureMode === 'screen'
      ? {
          selfBrowserSurface: 'include',
          surfaceSwitching: 'include',
          ...(settings.includeSiteAudio ? { systemAudio: 'include', windowAudio: 'system' } : {})
        }
      : {};

  if (settings.includeSiteAudio) {
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          sampleRate: 48000,
          channelCount: 2
        },
        ...extraDisplayOpts
      });
    } catch (err) {
      if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') throw err;
      return navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: true
      });
    }
  }

  return navigator.mediaDevices.getDisplayMedia({
    video: videoConstraints,
    audio: false,
    ...(settings.captureMode === 'window' || settings.captureMode === 'screen'
      ? { selfBrowserSurface: 'include', surfaceSwitching: 'include' }
      : {})
  });
}

async function connectFirefoxTabAudioBridge(tabId) {
  if (!tabId) return null;
  const started = await ext.runtime.sendMessage({
    type: MSG.FF_AUDIO_START_BRIDGE,
    tabId
  });
  if (!started?.ok) return null;

  bridgePc = new RTCPeerConnection({ iceServers: [] });
  bridgePc.addTransceiver('audio', { direction: 'recvonly' });

  const streamPromise = new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 1100);
    bridgePc.ontrack = (event) => {
      clearTimeout(timeout);
      resolve(event.streams?.[0] || new MediaStream([event.track]));
    };
  });

  bridgePc.onicecandidate = (e) => {
    if (e.candidate) {
      sendMsg({ type: MSG.FF_AUDIO_ICE, candidate: e.candidate.toJSON() });
    }
  };

  const offer = await bridgePc.createOffer();
  await bridgePc.setLocalDescription(offer);
  sendMsg({ type: MSG.FF_AUDIO_OFFER, sdp: offer.sdp });
  return streamPromise;
}

function closeBridge() {
  if (bridgePc) {
    try { bridgePc.close(); } catch {}
    bridgePc = null;
  }
  sendMsg({ type: MSG.FF_AUDIO_STOP_BRIDGE });
}

function updateLocalPreview(blob) {
  if (localPreviewUrl) {
    try { URL.revokeObjectURL(localPreviewUrl); } catch {}
  }
  localPreviewUrl = blob ? URL.createObjectURL(blob) : null;
}

async function exportRecordingBlob(payload, { interactive = true } = {}) {
  const { blob, blobUrl, filename, sizeBytes, elapsedMs, clickCount, ext: fileExt, formatLabel } = payload;
  updateLocalPreview(blob);

  if (settings.saveMode === 'custom') {
    const res = await saveBlobToCustomDirectory(blob, filename, { requestInteractive: interactive });
    if (res.ok) {
      pendingSavePayload = null;
      el.pendingSaveBanner.classList.add('hidden');
      sendMsg({ type: MSG.REVOKE_BLOB_URL, blobUrl });
      sendMsg({
        type: MSG.CUSTOM_SAVE_DONE,
        filename,
        locationLabel: `Folder: ${res.folderName}`,
        sizeBytes,
        elapsedMs,
        clickCount,
        ext: fileExt,
        formatLabel
      });
      return;
    }

    if (res.needsPermission) {
      pendingSavePayload = payload;
      el.pendingSaveTitle.textContent = `Ready to save to "${res.folderName}"`;
      el.pendingSaveMeta.textContent = `${filename} · ${formatBytes(sizeBytes)}`;
      el.pendingSaveBanner.classList.remove('hidden');
      sendMsg({ type: MSG.CUSTOM_SAVE_NEEDS_PERMISSION });
      return;
    }
  }

  // Default: Save via WebExtension Downloads API (handles subfolder + Save As reliably!)
  const dlRes = await ext.runtime.sendMessage({
    type: MSG.DOWNLOAD_VIDEO,
    blobUrl,
    filename,
    subfolder: settings.downloadSubfolder,
    saveAs: settings.askWhereToSave
  });

  if (!dlRes?.ok) {
    throw new Error(dlRes?.error || 'Could not save video to Downloads.');
  }

  pendingSavePayload = null;
  el.pendingSaveBanner.classList.add('hidden');

  sendMsg({
    type: MSG.CUSTOM_SAVE_DONE,
    filename,
    locationLabel: `Downloads/${dlRes.usedPath || buildDownloadPath(settings.downloadSubfolder, filename)}`,
    downloadId: dlRes.downloadId,
    blobUrl: localPreviewUrl,
    sizeBytes,
    elapsedMs,
    clickCount,
    ext: fileExt,
    formatLabel
  });
}

async function minimizeDetachedStudio() {
  if (!isDetachedStudio || !ext.windows?.getCurrent) return;
  try {
    const win = await Promise.resolve(ext.windows.getCurrent());
    if (win?.id && win.state !== 'minimized') {
      await ext.windows.update(win.id, { state: 'minimized' });
    }
  } catch {}
}

async function startDirectInPanelRecording(activeTab) {
  const quality = QUALITY_PRESETS[settings.qualityPreset] || QUALITY_PRESETS.smooth60;
  activeTargetTabId = activeTab?.id || null;

  await ext.runtime.sendMessage({
    type: MSG.PANEL_REGISTER_DIRECT,
    captureMode: settings.captureMode,
    tabId: activeTab?.id || null,
    windowId: activeTab?.windowId || null,
    pageTitle: activeTab?.title || (settings.captureMode === 'screen' ? 'screen' : 'browser')
  });

  try {
    const displayStream = await acquireDisplayDirect(quality);

    // Minimize helper window BEFORE encoding starts so zero frames capture the studio popup
    if (isDetachedStudio) {
      await minimizeDetachedStudio();
    }

    let micStream = null;
    if (settings.includeMic) {
      try {
        micStream = await acquireMicrophoneDirect(settings.micCleanMode);
      } catch (micErr) {
        console.warn('Microphone capture declined or unavailable:', micErr);
      }
    }

    let siteAudioStream = displayStream.getAudioTracks().length > 0 ? displayStream : null;
    if (
      !siteAudioStream &&
      settings.includeSiteAudio &&
      (isFirefoxBrowser() || settings.captureMode === 'window') &&
      activeTab?.id
    ) {
      siteAudioStream = await connectFirefoxTabAudioBridge(activeTab.id);
    }

    const recorder = new NukwebRecorderCore({
      onStarted(info) {
        sendMsg({ type: MSG.RECORDER_STARTED, ...info });
      },
      onTick(tick) {
        sendMsg({ type: MSG.RECORDER_TICK, ...tick });
      },
      onPaused(isPaused) {
        sendMsg({ type: MSG.RECORDER_PAUSED, isPaused });
      },
      async onBlobReady(result) {
        if (directRecorder === recorder) directRecorder = null;
        closeBridge();
        try {
          await exportRecordingBlob(result, { interactive: true });
        } catch (err) {
          sendMsg({ type: MSG.RECORDER_ERROR, error: err?.message || 'Could not save video.' });
        }
      },
      onError(error) {
        if (directRecorder === recorder) directRecorder = null;
        closeBridge();
        sendMsg({ type: MSG.RECORDER_ERROR, error });
      }
    });

    directRecorder = recorder;

    await recorder.start({
      videoStream: displayStream,
      siteAudioStream,
      micStream,
      monitorSiteLocally: false,
      forceAudioMixer: Boolean(settings.includeSiteAudio && isFirefoxBrowser()),
      settings,
      pageTitle: activeTab?.title || 'screen'
    });
  } catch (err) {
    directRecorder = null;
    closeBridge();
    if (
      isDetachedStudio &&
      autoStartRequested &&
      (err?.name === 'InvalidStateError' || /gesture|activation/i.test(err?.message || ''))
    ) {
      sendMsg({ type: MSG.CUSTOM_SAVE_NEEDS_PERMISSION });
      el.startBtn.disabled = false;
      return;
    }
    const msg =
      err?.name === 'NotAllowedError'
        ? 'Screen or tab sharing was cancelled.'
        : err?.message || 'Could not start recording.';
    sendMsg({ type: MSG.RECORDER_ERROR, error: msg });
  }
}

async function launchDetachedStudio() {
  await saveSettings();
  await ext.windows?.create?.({
    url: ext.runtime.getURL('panel/panel.html?studio=1&autostart=1'),
    type: 'popup',
    left: 20,
    top: 20,
    width: 360,
    height: 180
  });
  if (isToolbarPopup) {
    window.close();
  } else {
    el.startBtn.disabled = false;
  }
}

async function handleStartClick() {
  showError('');
  pendingSavePayload = null;
  updateLocalPreview(null);
  el.pendingSaveBanner.classList.add('hidden');
  el.savedCard.classList.add('hidden');

  // Inside standalone minimized studio window (Firefox or Entire Screen / picker fallback):
  // capture via W3C getDisplayMedia and minimize once LIVE so the target webpage stays full-size & untouched.
  if (isDetachedStudio) {
    autoCloseArmed = true;
    el.startBtn.disabled = true;
    const activeTab = await refreshCachedActiveTab();
    await startDirectInPanelRecording(activeTab);
    return;
  }

  // Firefox OR Tabs & Bar / Entire Screen mode from toolbar popup: launch minimized floating studio helper
  // so recording keeps running seamlessly even after the popup closes.
  if (
    isFirefoxBrowser() ||
    settings.captureMode === 'window' ||
    settings.captureMode === 'screen' ||
    !supportsTabCapture()
  ) {
    await launchDetachedStudio();
    return;
  }

  // Chromium This Webpage mode: call tabCapture synchronously BEFORE any await so transient user gesture is preserved
  const targetTab = cachedActiveTab;
  if (!targetTab?.id) {
    await launchDetachedStudio();
    return;
  }

  if (isRestrictedBrowserUrl(targetTab.url)) {
    showError(
      'Browser system pages cannot be tab-captured. Open any website or switch to Tabs & Bar.',
      true
    );
    return;
  }

  autoCloseArmed = isToolbarPopup;
  el.startBtn.disabled = true;
  chrome.tabCapture.getMediaStreamId({ targetTabId: targetTab.id }, async (streamId) => {
    if (chrome.runtime.lastError || !streamId) {
      const msg = chrome.runtime.lastError?.message || '';
      if (/not been invoked|activeTab|cannot be captured|tab capture/i.test(msg)) {
        await launchDetachedStudio();
        return;
      }
      autoCloseArmed = false;
      showError(msg || 'Could not capture this webpage.', true);
      el.startBtn.disabled = false;
      return;
    }

    try {
      const res = await ext.runtime.sendMessage({
        type: MSG.START_TAB_CAPTURE,
        sourceType: 'tab',
        streamId,
        tabId: targetTab.id,
        windowId: targetTab.windowId,
        pageTitle: targetTab.title || 'webpage',
        settings
      });
      if (!res?.ok) {
        const errMsg = res?.error || '';
        if (/tab capture|activeTab|not been invoked|cannot be captured/i.test(errMsg)) {
          await launchDetachedStudio();
          return;
        }
        autoCloseArmed = false;
        showError(errMsg || 'Could not start webpage capture.', true);
        el.startBtn.disabled = false;
      }
    } catch (err) {
      autoCloseArmed = false;
      showError(err?.message || 'Could not capture this webpage.', true);
      el.startBtn.disabled = false;
    }
  });
}

function triggerChipFeedback(btn, isActive) {
  if (!btn) return;
  popElement(btn.querySelector('svg') || btn, 0.78, 'chip-icon');
  if (isActive) emitRipple(btn);
}

function bindEvents() {
  const pressControls = [
    [el.startBtn, 0.975],
    [el.stopBtn, 0.97],
    [el.pauseBtn, 0.965],
    [el.modeTabBtn, 0.975],
    [el.modeWindowBtn, 0.975],
    [el.modeScreenBtn, 0.975],
    [el.siteAudioToggle, 0.955],
    [el.micToggle, 0.955],
    [el.clickFxToggle, 0.955],
    [el.previewClickBtn, 0.95],
    [el.settingsPreviewClickBtn, 0.95],
    [el.settingsToggleBtn, 0.93],
    [el.chooseCustomFolderBtn, 0.965],
    [el.resetFolderBtn, 0.955],
    [el.showInFolderBtn, 0.965],
    [el.saveCopyAsBtn, 0.965],
    [el.confirmCustomSaveBtn, 0.965],
    [el.fallbackDownloadsBtn, 0.965],
    [el.fallbackScreenBtn, 0.965]
  ];
  for (const [ctrl, pressScale] of pressControls) {
    attachPressSpring(ctrl, { pressScale });
  }

  for (const input of document.querySelectorAll('.check-row .check-native')) {
    input.addEventListener('change', () => {
      if (input.checked) {
        popElement(input.nextElementSibling, 0.78, 'check-pop');
      }
    });
  }

  el.settingsToggleBtn.addEventListener('click', () => {
    showError('');
    setView(!inSettings);
  });

  el.quickFolderLink.addEventListener('click', () => setView(true));

  const setCaptureMode = async (mode) => {
    showError('');
    settings.captureMode = mode;
    await saveSettings();
    renderSettingsUI();
  };

  el.modeTabBtn?.addEventListener('click', () => setCaptureMode('tab'));
  el.modeWindowBtn?.addEventListener('click', () => setCaptureMode('window'));
  el.modeScreenBtn?.addEventListener('click', () => setCaptureMode('screen'));

  el.siteAudioToggle.addEventListener('click', async () => {
    settings.includeSiteAudio = !settings.includeSiteAudio;
    await saveSettings();
    renderSettingsUI();
    triggerChipFeedback(el.siteAudioToggle, settings.includeSiteAudio);
  });

  el.micToggle.addEventListener('click', async () => {
    settings.includeMic = !settings.includeMic;
    if (settings.includeMic) {
      try {
        const s = await acquireMicrophoneDirect(settings.micCleanMode);
        s.getTracks().forEach((t) => t.stop());
      } catch {
        settings.includeMic = false;
        showError('Microphone access was denied by browser settings.');
      }
    }
    await saveSettings();
    renderSettingsUI();
    triggerChipFeedback(el.micToggle, settings.includeMic);
  });

  el.clickFxToggle.addEventListener('click', async () => {
    settings.clickFxEnabled = !settings.clickFxEnabled;
    await saveSettings();
    renderSettingsUI();
    triggerChipFeedback(el.clickFxToggle, settings.clickFxEnabled);
    if (settings.clickFxEnabled) {
      previewClickSound(settings.clickFxStyle, settings.clickFxLevel, 0).catch(() => {});
    }
  });

  const playPreview = (e) => {
    const target = e?.currentTarget || el.previewClickBtn;
    popElement(target, 0.9, 'preview-pop');
    emitRipple(target);
    previewClickSound(settings.clickFxStyle, settings.clickFxLevel, 0).catch(() => {});
  };
  el.previewClickBtn.addEventListener('click', playPreview);
  el.settingsPreviewClickBtn.addEventListener('click', playPreview);

  el.fallbackScreenBtn.addEventListener('click', async () => {
    showError('');
    settings.captureMode = 'window';
    await saveSettings();
    renderSettingsUI();
    await handleStartClick();
  });

  el.chooseCustomFolderBtn.addEventListener('click', async () => {
    try {
      const picked = await pickCustomDirectory();
      settings.saveMode = 'custom';
      settings.customFolderName = picked.name;
      await saveSettings();
      renderSettingsUI();
    } catch (err) {
      if (err?.name !== 'AbortError') {
        showError(err?.message || 'Could not select folder.');
      }
    }
  });

  el.resetFolderBtn.addEventListener('click', async () => {
    await clearCustomDirectoryHandle();
    settings.saveMode = 'downloads';
    settings.customFolderName = '';
    await saveSettings();
    renderSettingsUI();
  });

  el.subfolderInput.addEventListener('change', async () => {
    settings.downloadSubfolder = sanitizeSubfolder(el.subfolderInput.value);
    el.subfolderInput.value = settings.downloadSubfolder;
    await saveSettings();
    renderSettingsUI();
  });

  el.askWhereToSaveCheck.addEventListener('change', async () => {
    settings.askWhereToSave = el.askWhereToSaveCheck.checked;
    await saveSettings();
    renderSettingsUI();
  });

  el.qualitySelect.addEventListener('change', async () => {
    settings.qualityPreset = el.qualitySelect.value;
    await saveSettings();
    renderSettingsUI();
    crossFadeHint(el.qualityHint);
  });

  el.formatSelect.addEventListener('change', async () => {
    settings.videoFormat = el.formatSelect.value;
    await saveSettings();
    renderSettingsUI();
    crossFadeHint(el.formatHint);
  });

  el.colorProfileSelect.addEventListener('change', async () => {
    settings.colorProfile = el.colorProfileSelect.value;
    await saveSettings();
    renderSettingsUI();
    crossFadeHint(el.colorProfileHint);
  });

  el.clickStyleSelect.addEventListener('change', async () => {
    settings.clickFxStyle = el.clickStyleSelect.value;
    await saveSettings();
    renderSettingsUI();
    playPreview();
  });

  el.clickLevelSelect.addEventListener('change', async () => {
    settings.clickFxLevel = el.clickLevelSelect.value;
    await saveSettings();
    renderSettingsUI();
    playPreview();
  });

  el.clickLiveMonitorCheck.addEventListener('change', async () => {
    settings.clickFxLiveMonitor = el.clickLiveMonitorCheck.checked;
    await saveSettings();
  });

  el.micCleanCheck.addEventListener('change', async () => {
    settings.micCleanMode = el.micCleanCheck.checked;
    await saveSettings();
  });

  el.keepTabAudioCheck.addEventListener('change', async () => {
    settings.keepHearingTabAudio = el.keepTabAudioCheck.checked;
    await saveSettings();
  });

  el.startBtn.addEventListener('click', handleStartClick);

  el.pauseBtn.addEventListener('click', () => {
    if (directRecorder) {
      directRecorder.togglePause();
    } else {
      sendMsg({ type: MSG.TOGGLE_PAUSE });
    }
  });

  el.stopBtn.addEventListener('click', () => {
    if (directRecorder) {
      directRecorder.stop();
    } else {
      sendMsg({ type: MSG.STOP_RECORDING });
    }
  });

  el.confirmCustomSaveBtn.addEventListener('click', async () => {
    if (!pendingSavePayload) return;
    try {
      await exportRecordingBlob(pendingSavePayload, { interactive: true });
    } catch (err) {
      showError(err?.message || 'Could not save to selected folder.');
    }
  });

  el.fallbackDownloadsBtn.addEventListener('click', async () => {
    if (!pendingSavePayload) return;
    const prevMode = settings.saveMode;
    settings.saveMode = 'downloads';
    try {
      await exportRecordingBlob(pendingSavePayload, { interactive: true });
    } finally {
      settings.saveMode = prevMode;
    }
  });

  el.showInFolderBtn.addEventListener('click', () => {
    const id = runtimeState?.lastSaved?.downloadId;
    sendMsg({ type: MSG.OPEN_DOWNLOAD_ITEM, downloadId: id });
  });

  el.saveCopyAsBtn.addEventListener('click', () => {
    const saved = runtimeState?.lastSaved;
    const url = localPreviewUrl || saved?.blobUrl;
    if (!url || !saved?.filename) return;
    ext.runtime.sendMessage({
      type: MSG.DOWNLOAD_VIDEO,
      blobUrl: url,
      filename: saved.filename,
      subfolder: '',
      saveAs: true
    }).catch(() => {});
  });

  ext.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') return;

    if (message.type === MSG.STATE_UPDATED && message.state) {
      runtimeState = message.state;
      renderRuntimeState();
    } else if (message.type === MSG.PANEL_STOP) {
      directRecorder?.stop();
    } else if (message.type === MSG.PANEL_PAUSE) {
      directRecorder?.togglePause();
    } else if (message.type === MSG.CMD_START_RECORDING) {
      if (runtimeState?.status === 'idle' || runtimeState?.status === 'error') {
        handleStartClick();
      }
    } else if (message.type === MSG.MOUSE_CLICK) {
      directRecorder?.triggerMouseClick(message.button ?? 0);
    } else if (message.type === MSG.FF_AUDIO_ANSWER && bridgePc && message.sdp) {
      bridgePc.setRemoteDescription({ type: 'answer', sdp: message.sdp }).catch(() => {});
    } else if (message.type === MSG.FF_AUDIO_ICE && bridgePc && message.target === 'panel' && message.candidate) {
      bridgePc.addIceCandidate(new RTCIceCandidate(message.candidate)).catch(() => {});
    } else if (message.type === MSG.OFFSCREEN_EXPORT_READY && settings.saveMode === 'custom') {
      // Claim custom folder export before background downloads fallback fires
      sendMsg({ type: MSG.CUSTOM_SAVE_CLAIMED });
      (async () => {
        try {
          const resp = await fetch(message.blobUrl);
          const blob = await resp.blob();
          await exportRecordingBlob(
            {
              blob,
              blobUrl: message.blobUrl,
              filename: message.filename,
              sizeBytes: message.sizeBytes,
              elapsedMs: message.elapsedMs,
              clickCount: message.clickCount,
              ext: message.ext,
              formatLabel: message.formatLabel
            },
            { interactive: false }
          );
        } catch (err) {
          sendMsg({ type: MSG.RECORDER_ERROR, error: err?.message || 'Could not save to custom folder.' });
        }
      })();
    }
  });
  ext.tabs?.onActivated?.addListener(() => {
    refreshCachedActiveTab();
  });
  ext.tabs?.onUpdated?.addListener((_tabId, changeInfo) => {
    if (changeInfo.url || changeInfo.title || changeInfo.status === 'complete') {
      refreshCachedActiveTab();
    }
  });
}

async function init() {
  document.body.classList.toggle('detached-studio', isDetachedStudio);
  if (!isDetachedStudio && ext.tabs?.getCurrent) {
    try {
      const currentTab = await ext.tabs.getCurrent();
      isToolbarPopup = !currentTab?.id;
    } catch {}
  }
  document.body.classList.toggle('toolbar-popup', isToolbarPopup);

  if (!isDetachedStudio) {
    fluidOrb = mountFluidOrb(el.brandOrb);
    halftoneMatrix = mountHalftoneMatrix(el.halftoneCanvas, { cols: 14, rows: 6 });
  }
  timerOdometer = new OdometerTimer(el.liveTimer);

  el.specimenCard?.addEventListener(
    'pointermove',
    (e) => {
      const r = el.specimenCard.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        halftoneMatrix?.setPointer((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      }
    },
    { passive: true }
  );
  el.specimenCard?.addEventListener('pointerleave', () => halftoneMatrix?.setPointer(-1, -1), { passive: true });

  warmupWebCodecsMp4();
  populateSelects();
  await loadSettings();
  await refreshCachedActiveTab();

  try {
    const res = await ext.runtime.sendMessage({ type: MSG.GET_STATE });
    if (res?.state) {
      runtimeState = res.state;
    }
  } catch {}

  if (!isFirefoxBrowser() && ext.offscreen && runtimeState?.status === 'idle') {
    sendMsg({ type: MSG.WARMUP_OFFSCREEN });
  }

  renderSettingsUI();
  renderRuntimeState();
  bindEvents();
  staggerReveal(el.idleSection.querySelectorAll('.composer-card, .summary-card, .specimen-card'), {
    y: 6,
    duration: 210,
    staggerMs: 40
  });

  if (autoStartRequested && (runtimeState?.status === 'idle' || runtimeState?.status === 'error')) {
    setTimeout(() => {
      handleStartClick();
    }, 120);
  }
}

init();
