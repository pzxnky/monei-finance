// Registers the service worker (app shell only) and tracks the on-screen keyboard on phones.
if ('serviceWorker' in navigator && window.isSecureContext) {
  // service workers need HTTPS or localhost; on plain http over Wi-Fi the app still works, just without the shell cache
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); });
}

// --vvh = visible viewport height, so the chat input stays above the on-screen keyboard (iOS does not resize 100vh)
const vv = window.visualViewport;
function setVvh() { document.documentElement.style.setProperty('--vvh', `${Math.round(vv ? vv.height : window.innerHeight)}px`); }
setVvh();
if (vv) { vv.addEventListener('resize', setVvh); vv.addEventListener('scroll', setVvh); }
window.addEventListener('resize', setVvh);
