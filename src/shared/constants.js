export const QUALITY_PRESETS = {
  smooth60: {
    id: 'smooth60',
    label: 'Studio HD • 60 fps Razor (Recommended)',
    shortLabel: '720p 60fps · 16M',
    hint: 'Locked 60 fps zero-drop scrolling at 16 Mbps VBR + 256 kbps studio audio',
    width: 1280,
    height: 720,
    fps: 60,
    videoBitsPerSecond: 16_000_000,
    audioBitsPerSecond: 256_000
  },
  hd900: {
    id: 'hd900',
    label: 'Razor 900p • Pro VBR',
    shortLabel: '900p 60fps · 18M',
    hint: '56% extra pixel detail for tabs, search bars & docs (18 Mbps VBR)',
    width: 1600,
    height: 900,
    fps: 60,
    videoBitsPerSecond: 18_000_000,
    audioBitsPerSecond: 256_000
  },
  fhd60: {
    id: 'fhd60',
    label: 'Full HD 1080p • Native Master',
    shortLabel: '1080p 60fps · 20M',
    hint: 'Full 1080p native pixel capture for fast desktops (20 Mbps VBR)',
    width: 1920,
    height: 1080,
    fps: 60,
    videoBitsPerSecond: 20_000_000,
    audioBitsPerSecond: 256_000
  },
  qhd: {
    id: 'qhd',
    label: 'QHD 1440p • Retina Studio',
    shortLabel: '1440p 60fps · 24M',
    hint: '2.5K ultra-detailed browser UI & small text at 24 Mbps bitrate',
    width: 2560,
    height: 1440,
    fps: 60,
    videoBitsPerSecond: 24_000_000,
    audioBitsPerSecond: 256_000
  },
  ultra: {
    id: 'ultra',
    label: '4K Master • Studio Archive',
    shortLabel: '4K Master · 30M',
    hint: 'Maximum 4K capture at 30 Mbps studio bitrate + 256 kbps audio',
    width: 3840,
    height: 2160,
    fps: 60,
    videoBitsPerSecond: 30_000_000,
    audioBitsPerSecond: 256_000
  },
  compact: {
    id: 'compact',
    label: 'Compact Share • 720p 30 fps',
    shortLabel: '720p 30fps',
    hint: 'Smallest file size for fast chat or email sharing',
    width: 1280,
    height: 720,
    fps: 30,
    videoBitsPerSecond: 4_000_000,
    audioBitsPerSecond: 192_000
  }
};

export const COLOR_PROFILES = {
  iphone_vivid: {
    id: 'iphone_vivid',
    label: 'iPhone Vivid (Deep & Clean Colors)',
    shortLabel: 'iPhone Vivid',
    hint: 'BT.709 filmic contrast depth, clean highlights & rich color saturation'
  },
  studio_exact: {
    id: 'studio_exact',
    label: 'True Native 1:1 (Zero-Copy Raw)',
    shortLabel: 'Native 1:1',
    hint: 'Unmodified raw browser pixel colors at maximum framerate'
  }
};

export const FORMAT_PROFILES = {
  auto: {
    id: 'auto',
    label: 'Most Sharable & Compact (Recommended)',
    shortLabel: 'Auto Best',
    hint: 'MP4 (H.264 + AAC) where supported, else compact WebM'
  },
  mp4: {
    id: 'mp4',
    label: 'MP4 (H.264 + AAC)',
    shortLabel: 'MP4',
    hint: 'Plays everywhere: WhatsApp, Discord, iOS, Windows & Mac'
  },
  webm_vp9: {
    id: 'webm_vp9',
    label: 'WebM (VP9 + Opus)',
    shortLabel: 'WebM VP9',
    hint: 'Small, razor-sharp web video for browsers & YouTube'
  },
  webm_vp8: {
    id: 'webm_vp8',
    label: 'WebM (VP8 + Opus)',
    shortLabel: 'WebM VP8',
    hint: 'Universal fallback compatible with Chrome, Brave & Firefox'
  }
};

export const CLICK_FX_STYLES = {
  tactile: {
    id: 'tactile',
    label: 'Antigravity Tactile',
    hint: 'Warm studio tap + crisp acoustic snap'
  },
  pop: {
    id: 'pop',
    label: 'Soft Pop',
    hint: 'Smooth rounded interface bubble'
  },
  snap: {
    id: 'snap',
    label: 'Studio Switch',
    hint: 'Sharp mechanical micro-switch click'
  }
};

export const CLICK_FX_LEVELS = {
  subtle: {
    id: 'subtle',
    label: 'Soft',
    gain: 0.22
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    gain: 0.38
  },
  clear: {
    id: 'clear',
    label: 'Clear',
    gain: 0.58
  }
};

export const DEFAULT_SETTINGS = {
  captureMode: 'tab', // 'tab' | 'window' | 'screen'
  includeSiteAudio: true,
  includeMic: false,
  micCleanMode: true,
  keepHearingTabAudio: true,
  clickFxEnabled: true,
  clickFxStyle: 'tactile',
  clickFxLevel: 'balanced',
  clickFxLiveMonitor: true,
  qualityPreset: 'smooth60',
  presetVersion: 8,
  colorProfile: 'iphone_vivid',
  videoFormat: 'auto',
  saveMode: 'downloads', // 'downloads' | 'custom'
  downloadSubfolder: '',
  askWhereToSave: false,
  customFolderName: ''
};

export const STORAGE_KEYS = {
  SETTINGS: 'nukweb_settings',
  LAST_SAVE: 'nukweb_last_save'
};

export const MSG = {
  GET_STATE: 'NUKWEB_GET_STATE',
  STATE_UPDATED: 'NUKWEB_STATE_UPDATED',
  START_TAB_CAPTURE: 'NUKWEB_START_TAB_CAPTURE',
  PANEL_REGISTER_DIRECT: 'NUKWEB_PANEL_REGISTER_DIRECT',
  STOP_RECORDING: 'NUKWEB_STOP_RECORDING',
  TOGGLE_PAUSE: 'NUKWEB_TOGGLE_PAUSE',
  OFFSCREEN_PING: 'NUKWEB_OFFSCREEN_PING',
  OFFSCREEN_READY: 'NUKWEB_OFFSCREEN_READY',
  WARMUP_OFFSCREEN: 'NUKWEB_WARMUP_OFFSCREEN',
  OFFSCREEN_START: 'NUKWEB_OFFSCREEN_START',
  OFFSCREEN_STOP: 'NUKWEB_OFFSCREEN_STOP',
  OFFSCREEN_PAUSE: 'NUKWEB_OFFSCREEN_PAUSE',
  PANEL_STOP: 'NUKWEB_PANEL_STOP',
  PANEL_PAUSE: 'NUKWEB_PANEL_PAUSE',
  CMD_START_RECORDING: 'NUKWEB_CMD_START_RECORDING',
  RECORDER_STARTED: 'NUKWEB_RECORDER_STARTED',
  RECORDER_TICK: 'NUKWEB_RECORDER_TICK',
  RECORDER_PAUSED: 'NUKWEB_RECORDER_PAUSED',
  RECORDER_SAVED: 'NUKWEB_RECORDER_SAVED',
  RECORDER_ERROR: 'NUKWEB_RECORDER_ERROR',
  DOWNLOAD_VIDEO: 'NUKWEB_DOWNLOAD_VIDEO',
  OFFSCREEN_EXPORT_READY: 'NUKWEB_OFFSCREEN_EXPORT_READY',
  CUSTOM_SAVE_CLAIMED: 'NUKWEB_CUSTOM_SAVE_CLAIMED',
  CUSTOM_SAVE_NEEDS_PERMISSION: 'NUKWEB_CUSTOM_SAVE_NEEDS_PERMISSION',
  CUSTOM_SAVE_DONE: 'NUKWEB_CUSTOM_SAVE_DONE',
  CUSTOM_SAVE_FALLBACK_DOWNLOAD: 'NUKWEB_CUSTOM_SAVE_FALLBACK_DOWNLOAD',
  REVOKE_BLOB_URL: 'NUKWEB_REVOKE_BLOB_URL',
  OPEN_DOWNLOAD_ITEM: 'NUKWEB_OPEN_DOWNLOAD_ITEM',
  MOUSE_CLICK: 'NUKWEB_MOUSE_CLICK',
  FF_AUDIO_OFFER: 'NUKWEB_FF_AUDIO_OFFER',
  FF_AUDIO_ANSWER: 'NUKWEB_FF_AUDIO_ANSWER',
  FF_AUDIO_ICE: 'NUKWEB_FF_AUDIO_ICE',
  FF_AUDIO_STATUS: 'NUKWEB_FF_AUDIO_STATUS',
  FF_AUDIO_START_BRIDGE: 'NUKWEB_FF_AUDIO_START_BRIDGE',
  FF_AUDIO_STOP_BRIDGE: 'NUKWEB_FF_AUDIO_STOP_BRIDGE'
};
