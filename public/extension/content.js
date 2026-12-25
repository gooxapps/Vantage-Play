// Vantage Play Companion Content Script — Bridges web app <-> extension service worker
(function () {
  function announceReady() {
    window.postMessage(
      { source: 'vantage-extension', action: 'pong', status: 'connected', version: '1.2.0' },
      '*'
    );
  }

  announceReady();

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'vantage-webapp') {
      return;
    }

    const { action, urls, proxies, requestId } = event.data;
    if (!['ping', 'openTabs', 'openWindows', 'closeManaged'].includes(action)) {
      return;
    }

    try {
      chrome.runtime.sendMessage({ action, urls, proxies }, (response) => {
        window.postMessage(
          {
            source: 'vantage-extension',
            action: `${action}Result`,
            requestId,
            ...(response || { status: 'connected' })
          },
          '*'
        );
      });
    } catch (err) {
      window.postMessage(
        {
          source: 'vantage-extension',
          action: `${action}Result`,
          requestId,
          success: false,
          error: err && err.message ? err.message : 'Extension bridge error'
        },
        '*'
      );
    }
  });
})();
