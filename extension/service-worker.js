// Manifest V3 service worker — stateless; manages side panel opening, downloads, and ReadMe tab bridge routing.

const README_PROD_URL = 'https://readme-hub-681349806412.us-east1.run.app/';

chrome.runtime.onInstalled.addListener(async () => {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.error('Failed to set side panel behavior:', err);
  }
});

// Also ensure panel behavior is configured when worker wakes up
(async () => {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {
    // Ignore if called before API ready
  }
})();

async function findReadMeTab(customBaseUrl) {
  const targetOrigin = (() => {
    try {
      return new URL(customBaseUrl || README_PROD_URL).origin;
    } catch {
      return new URL(README_PROD_URL).origin;
    }
  })();

  const allTabs = await chrome.tabs.query({});
  const matches = allTabs.filter((tab) => {
    if (!tab.url) return false;
    try {
      return new URL(tab.url).origin === targetOrigin;
    } catch {
      return false;
    }
  });

  // Prefer an active tab if one matches, otherwise the most recently accessed / first matching tab
  return matches.find((t) => t.active) || matches[0] || null;
}

async function sendToReadMeBridge(tabId, action, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, {
      type: 'README_BRIDGE_CALL',
      action,
      payload,
    });
  } catch (err) {
    // Content script might not be injected if the tab was open before the extension loaded
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/readme-bridge.js'],
      });
      return await chrome.tabs.sendMessage(tabId, {
        type: 'README_BRIDGE_CALL',
        action,
        payload,
      });
    } catch (injectErr) {
      return {
        ok: false,
        error:
          injectErr?.message ||
          err?.message ||
          'Could not reach the ReadMe tab. Please reload your ReadMe tab and try again.',
      };
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'README_BRIDGE_REQUEST') {
    (async () => {
      try {
        const tab = await findReadMeTab(message.baseUrl);
        if (!tab || !tab.id) {
          sendResponse({
            ok: false,
            code: 'TAB_NOT_FOUND',
            error: 'No open ReadMe tab found. Click "Open ReadMe" and sign in first.',
          });
          return;
        }
        const response = await sendToReadMeBridge(tab.id, message.action, message.payload);
        sendResponse(response || { ok: false, error: 'Empty response from ReadMe tab.' });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err?.message || 'Unexpected error communicating with ReadMe tab.',
        });
      }
    })();
    return true;
  }

  if (message.type === 'OPEN_README_TAB') {
    (async () => {
      try {
        const url = message.baseUrl || README_PROD_URL;
        const existing = await findReadMeTab(url);
        if (existing && existing.id) {
          await chrome.tabs.update(existing.id, { active: true });
          if (existing.windowId) {
            await chrome.windows.update(existing.windowId, { focused: true });
          }
          sendResponse({ ok: true, tabId: existing.id, existed: true });
          return;
        }
        const created = await chrome.tabs.create({ url, active: true });
        sendResponse({ ok: true, tabId: created.id, existed: false });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Failed to open ReadMe tab.' });
      }
    })();
    return true;
  }

  if (message.type === 'DOWNLOAD_FILE') {
    (async () => {
      try {
        const downloadId = await chrome.downloads.download({
          url: message.url,
          filename: message.filename,
          conflictAction: message.conflictAction || 'uniquify',
          saveAs: Boolean(message.saveAs),
        });
        sendResponse({ ok: true, downloadId });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Download failed.' });
      }
    })();
    return true;
  }

  return false;
});
