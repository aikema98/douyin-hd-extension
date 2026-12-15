// 抖音自动最高画质 - 后台 Service Worker
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['enabled', 'showToast'], (r) => {
    chrome.storage.local.set({
      enabled: r.enabled !== false,
      showToast: r.showToast !== false,
    });
  });
});
