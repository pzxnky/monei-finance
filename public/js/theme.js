// Applied before first paint so there is no flash of the wrong theme.
(function () {
  try {
    var t = localStorage.getItem('monei.theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage unavailable */ }
})();
