const $toggle = document.getElementById('toggle');
const $toast = document.getElementById('toast');

$toggle.addEventListener('change', (e) => {
  chrome.storage.local.set({ enabled: e.target.checked });
});

$toast.addEventListener('change', (e) => {
  chrome.storage.local.set({ showToast: e.target.checked });
});

chrome.storage.local.get(['enabled', 'showToast'], (r) => {
  $toggle.checked = r.enabled !== false;
  $toast.checked = r.showToast !== false;
});
