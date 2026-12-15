/* project-history — theme toggle only; everything else is server-rendered and works without JS. */
(function () {
  'use strict';
  var KEY = 'ph-theme';
  var mode = 'auto';
  try {
    mode = localStorage.getItem(KEY) || 'auto';
  } catch (e) {
    // storage unavailable; the toggle still works for this page
  }
  function apply() {
    var dark = mode === 'dark' || (mode === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var b = document.getElementById('theme-btn');
    if (b) b.textContent = '主题：' + (mode === 'auto' ? '跟随系统' : dark ? '深色' : '浅色');
  }
  var btn = document.getElementById('theme-btn');
  if (btn) {
    btn.addEventListener('click', function () {
      mode = mode === 'auto' ? 'light' : mode === 'light' ? 'dark' : 'auto';
      try {
        localStorage.setItem(KEY, mode);
      } catch (e) {
        // ignore
      }
      apply();
    });
  }
  apply();
})();
