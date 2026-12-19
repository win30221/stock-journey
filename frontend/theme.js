// Shared by the public pages and the file:// dashboard. Apply before the first paint.
(() => {
  const key = 'stock-journey:theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const modes = { system: '跟隨系統', light: '淺色', dark: '深色' };
  const normalize = value => value === 'dark' || value === 'light' ? value : 'system';
  let mode = 'system';

  function restore() {
    try {
      mode = normalize(localStorage.getItem(key));
    } catch {
      // A browser can deny storage access, especially for local files.
    }
    apply();
  }

  function apply() {
    const theme = mode === 'system' ? (system.matches ? 'dark' : 'light') : mode;
    root.dataset.theme = theme;
    root.dataset.themeMode = mode;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#0c1625' : '#f5f8fc';
    document.querySelectorAll('sj-theme').forEach(control => control.sync());
  }

  function choose(value) {
    mode = normalize(value);
    try {
      if (mode === 'system') localStorage.removeItem(key);
      else localStorage.setItem(key, mode);
    } catch {
      // Still allow in-page changes if storage is unavailable.
    }
    apply();
  }

  restore();
  system.addEventListener('change', () => { if (mode === 'system') apply(); });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) restore();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) restore(); });

  function icon(type) {
    const shapes = {
      light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
      dark: '<path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z"/>',
      system: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v3m-4 0h8"/>',
    };
    return `<svg aria-hidden="true" class="theme-${type}" viewBox="0 0 24 24">${shapes[type]}</svg>`;
  }

  class ThemeSelector extends HTMLElement {
    connectedCallback() {
      if (!this.firstChild) {
        const choices = Object.entries(modes);
        if (this.getAttribute('variant') === 'choices') {
          this.setAttribute('role', 'radiogroup');
          this.setAttribute('aria-label', '外觀主題');
          this.innerHTML = choices.map(([id, label]) =>
            `<label><input type="radio" name="appearance" value="${id}">${icon(id)}${label}</label>`
          ).join('');
        } else {
          const label = this.getAttribute('variant') === 'menu' ? '外觀設定' : '';
          const options = choices.map(([id, text]) => `<option value="${id}">${text}</option>`).join('');
          this.innerHTML = `${icon('light')}${icon('dark')}${label}<select aria-label="外觀主題">${options}</select>`;
        }
        this.addEventListener('change', event => choose(event.target.value));
      }
      this.sync();
    }

    sync() {
      const select = this.querySelector('select');
      if (select) {
        select.value = mode;
        select.title = `外觀設定（${modes[mode]}）`;
      }
      this.querySelectorAll('input').forEach(input => { input.checked = input.value === mode; });
    }
  }
  customElements.define('sj-theme', ThemeSelector);
})();
