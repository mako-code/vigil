// The theme of Core's own pages (the share page, the GitHub App hand-over), before their first paint (a classic script
// in <head>: the Content-Security-Policy allows no inline script): the theme this browser wears in Vigil when someone
// chose one here (theme.ts keeps it under the same key), else the system's. Etro draws its dark theme under the `dark`
// class on <html>. Read only: these pages write nothing to storage.
(function () {
  var t = null;
  try {
    t = localStorage.getItem('vigil:theme');
  } catch (e) {}
  if (t !== 'dark' && t !== 'light') t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.classList.toggle('dark', t === 'dark');
})();
