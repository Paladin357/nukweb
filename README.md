# Nuk'web — Browser Webpage & Screen Studio

**Nuk'web** is a Manifest V3 browser recording extension for **Google Chrome**, **Brave**, and **Mozilla Firefox (128+)** inspired by Antigravity's dark workspace design. Click the toolbar icon, choose your capture scope, and record clean video with 48 kHz studio audio and tactile mouse-click sound FX.

## Features

- **Clean Popup Studio (Zero Sidebar Resize)**: Opens from the browser toolbar icon (`392px` dark studio popup) without squeezing or resizing your active webpage.
- **Three Capture Modes**:
  - **This Tab**: Uses `chrome.tabCapture` background capture in Chrome & Brave with zero browser `"Stop sharing"` banner and zero on-page overlays.
  - **Tabs & Bar**: Captures a full browser window—including open tabs strip, search/address bar, and tab navigation—with automatic active-tab audio fallback.
  - **Screen**: Records full display & system audio cleanly.
- **Spotless Video & Easy Stop**: No floating controls baked into your video—stop or pause anytime from the extension icon or press `Alt+Shift+R`.
- **High-FPS H.264/AAC MP4 & Quality Presets**: Dedicated background `WebCodecs` MP4 worker (`avc1.42002a` VBR + BT.709 color signaling + `iPhone Vivid` chroma calibration), up to 60 fps and 256 kbps audio (`720p 60fps · 16M` recommended default, plus `900p`, `1080p`, `1440p`, `4K`, and `Compact 30fps`), with WebM (`VP9` / `VP8 + Opus`) fallback for Firefox.
- **Studio Audio & Tactile Click Sound FX**: Capture Site/Browser Audio, Microphone (optional voice clarity filter), and subtle mouse-click FX (*Antigravity Tactile*, *Soft Pop*, *Studio Switch*).
- **Flexible Save Destination**: Save to `Downloads`, a custom subfolder inside `Downloads`, enable `Save As` prompt, or pick any folder directly (`Choose Any Folder...` in Chrome/Brave).
- **Calibrated Motion & Micrographics**: Built on calibrated WAAPI springs, a DPR-clamped WebGL fluid orb, scrolling odometer timer, interactive halftone matrix, dotted telemetry radar, and reactive `prefers-reduced-motion: reduce` support.

## Load Unpacked / Build Locally

Pre-built extension packages (`nukweb-chromium.zip`, `nukweb-firefox.xpi`) are published on **GitHub Releases**, or you can build locally on Windows:

```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1 -Package
```

### Google Chrome & Brave
1. Open `chrome://extensions` or `brave://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** (or **Reload ↻**) and select `dist\chromium`

### Mozilla Firefox (128+)
1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on...**
3. Select `dist\firefox\manifest.json`
