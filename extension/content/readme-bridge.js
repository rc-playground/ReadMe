// Content script injected into ReadMe tabs to relay extension bridge requests
// to the page's same-origin window.postMessage listener (src/services/extensionBridge.ts).

(() => {
  if (window.__readmeExtensionBridgeLoaded) return;
  window.__readmeExtensionBridgeLoaded = true;

  const BRIDGE_CHANNEL = 'readme-extension-bridge';
  const pending = new Map();

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;

    const msg = event.data;
    if (!msg || msg.channel !== BRIDGE_CHANNEL || msg.direction !== 'to-extension') return;
    if (!msg.requestId) return;

    const entry = pending.get(msg.requestId);
    if (!entry) return;

    clearTimeout(entry.timer);
    pending.delete(msg.requestId);
    entry.resolve({
      ok: Boolean(msg.ok),
      data: msg.data,
      error: msg.error,
    });
  });

  function callAppBridge(action, payload, timeoutMs = 180000) {
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        resolve({
          ok: false,
          error:
            'Timed out waiting for the ReadMe web app. Make sure ReadMe is loaded and updated with the extension bridge.',
        });
      }, timeoutMs);

      pending.set(requestId, { resolve, timer });

      window.postMessage(
        {
          channel: BRIDGE_CHANNEL,
          direction: 'to-app',
          requestId,
          action,
          payload,
        },
        window.location.origin
      );
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'README_BRIDGE_CALL') return false;

    (async () => {
      const timeoutMs = message.action === 'UPLOAD_BATCH' ? 300000 : 15000;
      const result = await callAppBridge(message.action, message.payload, timeoutMs);
      sendResponse(result);
    })();
    return true;
  });
})();
