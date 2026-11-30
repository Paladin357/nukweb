/**
 * Cross-browser WebExtension API wrapper for Chrome, Brave, and Mozilla Firefox.
 */

export const ext = typeof browser !== 'undefined' && browser.runtime
  ? browser
  : chrome;

export function isFirefoxBrowser() {
  return typeof navigator !== 'undefined' && /Firefox/i.test(navigator.userAgent);
}

export function supportsTabCapture() {
  return Boolean(
    typeof chrome !== 'undefined' &&
    chrome.tabCapture &&
    typeof chrome.tabCapture.getMediaStreamId === 'function'
  );
}

export function supportsOffscreen() {
  return Boolean(
    typeof chrome !== 'undefined' &&
    chrome.offscreen &&
    typeof chrome.offscreen.createDocument === 'function'
  );
}

/**
 * Checks whether a URL is an internal browser page that cannot be script-injected or tab-captured.
 */
export function isRestrictedBrowserUrl(url = '') {
  if (!url) return true;
  return /^(chrome|chrome-extension|brave|edge|about|moz-extension|view-source|devtools):/i.test(url) ||
    /^https:\/\/chromewebstore\.google\.com\//i.test(url) ||
    /^https:\/\/chrome\.google\.com\/webstore/i.test(url) ||
    /^https:\/\/addons\.mozilla\.org\//i.test(url);
}
