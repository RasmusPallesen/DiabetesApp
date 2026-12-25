// Indlæses før siden tegnes, så den ikke blinker i det forkerte tema.
(() => {
  const themes = ['system', 'light', 'dark'];
  const colors = { light: '#f3f6f5', dark: '#101817' };
  const system = matchMedia('(prefers-color-scheme: light)');
  const read = () => {
    try { return themes.includes(localStorage.getItem('theme')) ? localStorage.getItem('theme') : 'system'; } catch { return 'system'; }
  };
  let choice = read();
  const apply = () => {
    const theme = choice === 'system' ? (system.matches ? 'light' : 'dark') : choice;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = colors[theme];
  };
  apply();
  system.addEventListener('change', apply);
  addEventListener('storage', (event) => { if (event.key === 'theme') { choice = read(); apply(); } });
  document.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('theme');
    if (!select) return; // rapporten følger blot valget
    select.value = choice;
    select.addEventListener('change', () => {
      choice = select.value;
      try { localStorage.setItem('theme', choice); } catch { /* valget gælder så kun nu */ }
      apply();
    });
  });
})();
