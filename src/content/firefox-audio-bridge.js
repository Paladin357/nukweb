(() => {
  if (window.__nukwebFirefoxAudioBridgeInstalled) return;
  window.__nukwebFirefoxAudioBridgeInstalled = true;

  const api = typeof browser !== 'undefined' && browser.runtime ? browser : chrome;

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.__nukwebSource !== 'MAIN_AUDIO_BRIDGE') {
      return;
    }

    const { type, payload } = event.data;
    try {
      const res = api.runtime.sendMessage({
        type,
        ...payload
      });
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } catch {
      // Ignore disconnected context
    }
  });

  api.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') return;
    if (
      message.type === 'NUKWEB_FF_AUDIO_OFFER' ||
      message.type === 'NUKWEB_FF_AUDIO_ICE' ||
      message.type === 'NUKWEB_FF_AUDIO_STOP_BRIDGE'
    ) {
      window.postMessage(
        {
          __nukwebSource: 'EXT_AUDIO_BRIDGE',
          type: message.type,
          payload: message
        },
        '*'
      );
    }
  });
})();
