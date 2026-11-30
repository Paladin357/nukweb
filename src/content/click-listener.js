(() => {
  if (window.__nukwebClickListenerInstalled) return;
  window.__nukwebClickListenerInstalled = true;

  const api = typeof browser !== 'undefined' && browser.runtime ? browser : chrome;
  let lastClickAt = 0;

  function emitClick(button) {
    const now = performance.now();
    if (now - lastClickAt < 25) return;
    lastClickAt = now;

    try {
      const result = api.runtime.sendMessage({
        type: 'NUKWEB_MOUSE_CLICK',
        button: typeof button === 'number' ? button : 0
      });
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // Extension context may be inactive or invalidated after recording stops
    }
  }

  window.addEventListener(
    'pointerdown',
    (event) => {
      if (event.isTrusted === false) return;
      if (event.isPrimary === false) return;
      emitClick(event.button);
    },
    { capture: true, passive: true }
  );
})();
