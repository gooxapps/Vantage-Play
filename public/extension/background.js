// Vantage Play Extension Service Worker (Manifest V3)

let managedTabs = new Set();
let managedWindows = new Set();

chrome.runtime.onInstalled.addListener(() => {
  console.log('Vantage Play Companion Extension installed.');
});

// Listen for messages from Vantage Play web app or popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'ping') {
    sendResponse({ status: 'connected', version: '1.0.0' });
  } else if (request.action === 'openTabs') {
    const urls = request.urls || [];
    Promise.all(urls.map(url => chrome.tabs.create({ url, active: false }))).then(tabs => {
      tabs.forEach(t => {
        if (t.id) managedTabs.add(t.id);
      });
      sendResponse({ success: true, count: tabs.length });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true; // async response
  } else if (request.action === 'openWindows') {
    const urls = request.urls || [];
    Promise.all(urls.map(url => chrome.windows.create({ url, focused: false, width: 800, height: 600 }))).then(wins => {
      wins.forEach(w => {
        if (w.id) managedWindows.add(w.id);
      });
      sendResponse({ success: true, count: wins.length });
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  } else if (request.action === 'closeManaged') {
    const tabPromises = Array.from(managedTabs).map(tabId => chrome.tabs.remove(tabId).catch(() => {}));
    const winPromises = Array.from(managedWindows).map(winId => chrome.windows.remove(winId).catch(() => {}));
    Promise.all([...tabPromises, ...winPromises]).then(() => {
      managedTabs.clear();
      managedWindows.clear();
      sendResponse({ success: true });
    });
    return true;
  }
});
