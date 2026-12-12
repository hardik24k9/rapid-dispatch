/* global window, document */
// Applies the colour theme before the first paint, so the page never flashes the wrong theme.
// An explicit choice saved by the theme toggle wins; otherwise the system preference is used.
// Loaded as a plain same-origin script (allowed by the Content-Security-Policy's script-src 'self').
(function () {
  var stored = null;
  try {
    stored = window.localStorage.getItem('rapid-dispatch:theme');
  } catch {
    // Storage unavailable: fall back to the system preference.
  }
  var dark =
    stored === 'dark' ||
    (stored !== 'light' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
})();
