// Pre-paint theme bootstrap.
//
// This ran as an inline <script> in index.html until the browser console showed it being blocked:
// the app's CSP is `script-src 'self' 'unsafe-eval'`, so an inline block needs a hash or
// 'unsafe-inline', and a hash changes every time this file's text does. A real file at
// /theme-boot.js is covered by 'self' and keeps the policy strict.
//
// It must stay tiny, synchronous and dependency-free: it runs before the bundle, and its whole job
// is to stop a light flash on a dark page. `useTheme` applies the same classes again once React
// mounts; this is the pre-paint half, not the source of truth.
(function () {
  var key = 'bb_theme';
  var stored = null;
  try {
    stored = localStorage.getItem(key);
  } catch (error) {
    // Blocked storage is not a reason to paint the wrong theme; fall through to the OS preference.
  }
  var dark =
    stored === 'dark' ||
    (stored !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';

  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0e1015' : '#f6f7fb');

  var paintBody = function () {
    if (document.body) document.body.classList.toggle('dark', dark);
  };
  if (document.body) paintBody();
  else document.addEventListener('DOMContentLoaded', paintBody);
})();
