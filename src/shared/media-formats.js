/**
 * Resolves the cleanest, most sharable and lightweight MediaRecorder format
 * supported by the current browser and OS.
 */

const CANDIDATES_WITH_AUDIO = {
  mp4: [
    { mimeType: 'video/mp4;codecs="avc1.4d002a,mp4a.40.2"', ext: 'mp4', label: 'MP4 (H.264 + AAC)' },
    { mimeType: 'video/mp4;codecs="avc1.42E01E,mp4a.40.2"', ext: 'mp4', label: 'MP4 (H.264 + AAC)' },
    { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4', label: 'MP4 (H.264 + AAC)' },
    { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' }
  ],
  webm_vp9: [
    { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM (VP9 + Opus)' },
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm', label: 'WebM (VP9)' }
  ],
  webm_vp8: [
    { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM (VP8 + Opus)' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM (VP8)' },
    { mimeType: 'video/webm', ext: 'webm', label: 'WebM' }
  ]
};

const CANDIDATES_VIDEO_ONLY = {
  mp4: [
    { mimeType: 'video/mp4;codecs="avc1.4d002a"', ext: 'mp4', label: 'MP4 (H.264)' },
    { mimeType: 'video/mp4;codecs="avc1.42E01E"', ext: 'mp4', label: 'MP4 (H.264)' },
    { mimeType: 'video/mp4;codecs=avc1', ext: 'mp4', label: 'MP4 (H.264)' },
    { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' }
  ],
  webm_vp9: [
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm', label: 'WebM (VP9)' }
  ],
  webm_vp8: [
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM (VP8)' },
    { mimeType: 'video/webm', ext: 'webm', label: 'WebM' }
  ]
};

function firstSupported(list) {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  for (const item of list) {
    try {
      if (MediaRecorder.isTypeSupported(item.mimeType)) {
        return item;
      }
    } catch {
      // Ignore malformed browser checks
    }
  }
  return null;
}

export function probeFormatSupport() {
  const hasWebCodecsMp4 =
    typeof VideoEncoder !== 'undefined' &&
    typeof AudioEncoder !== 'undefined' &&
    typeof MediaStreamTrackProcessor !== 'undefined';

  return {
    mp4: hasWebCodecsMp4 || Boolean(firstSupported(CANDIDATES_WITH_AUDIO.mp4)),
    webm_vp9: Boolean(firstSupported(CANDIDATES_WITH_AUDIO.webm_vp9)),
    webm_vp8: Boolean(firstSupported(CANDIDATES_WITH_AUDIO.webm_vp8))
  };
}

export function resolveRecorderFormat(formatId = 'auto', hasAudio = true) {
  const table = hasAudio ? CANDIDATES_WITH_AUDIO : CANDIDATES_VIDEO_ONLY;

  let order;
  switch (formatId) {
    case 'mp4':
      order = [...table.mp4, ...table.webm_vp9, ...table.webm_vp8];
      break;
    case 'webm_vp9':
      order = [...table.webm_vp9, ...table.webm_vp8, ...table.mp4];
      break;
    case 'webm_vp8':
      order = [...table.webm_vp8, ...table.webm_vp9, ...table.mp4];
      break;
    case 'auto':
    default:
      order = [...table.mp4, ...table.webm_vp9, ...table.webm_vp8];
      break;
  }

  const chosen = firstSupported(order);
  if (chosen) {
    return chosen;
  }

  return {
    mimeType: '',
    ext: 'webm',
    label: 'Browser Default'
  };
}

export function buildRecordingFilename(pageTitle = '', ext = 'mp4') {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-') +
    '_' +
    [pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join('-');

  const slug =
    (pageTitle || 'webpage')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'webpage';

  return `Nukweb_${slug}_${stamp}.${ext}`;
}

/**
 * Normalizes a Downloads subfolder path so chrome.downloads never rejects it.
 */
export function sanitizeSubfolder(raw = '') {
  return String(raw || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((part) => part.replace(/[<>:"|?*]/g, '').trim())
    .filter((part) => part && part !== '.' && part !== '..')
    .join('/');
}

export function buildDownloadPath(subfolder, filename) {
  const cleanFolder = sanitizeSubfolder(subfolder);
  return cleanFolder ? `${cleanFolder}/${filename}` : filename;
}

export function formatBytes(bytes = 0) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDuration(ms = 0) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}
