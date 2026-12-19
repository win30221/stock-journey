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
        const variant = this.getAttribute('variant');
        if (variant === 'choices') {
          this.setAttribute('role', 'radiogroup');
          this.setAttribute('aria-label', '外觀主題');
          this.innerHTML = choices.map(([id, label]) =>
            `<label><input type="radio" name="appearance" value="${id}">${icon(id)}${label}</label>`
          ).join('');
          this.addEventListener('change', event => choose(event.target.value));
        } else if (variant === 'menu') {
          this.setAttribute('role', 'group');
          this.setAttribute('aria-label', '外觀主題');
          this.innerHTML = choices.map(([id, label]) =>
            `<button type="button" value="${id}">${icon(id)}${label}</button>`
          ).join('');
          this.querySelectorAll('button').forEach(button => {
            button.addEventListener('click', () => choose(button.value));
          });
        } else {
          this.createMenu(choices);
        }
      }
      this.sync();
    }

    disconnectedCallback() {
      if (this.menu) this.closeMenu();
    }

    createMenu(choices) {
      const items = choices.map(([id, label]) =>
        `<button type="button" role="menuitemradio" tabindex="-1" value="${id}">
          ${icon(id)}${label}
          <svg class="theme-check" aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>
        </button>`
      ).join('');
      this.innerHTML = `
        <button type="button" class="theme-trigger" aria-haspopup="menu" aria-expanded="false">
          ${icon('light')}${icon('dark')}
        </button>
        <div role="menu" aria-label="外觀主題" hidden>${items}</div>`;
      this.trigger = this.querySelector('.theme-trigger');
      this.menu = this.querySelector('[role="menu"]');
      this.items = [...this.menu.querySelectorAll('button')];
      this.onOutside = event => {
        if (!this.contains(event.target)) this.closeMenu();
      };
      this.trigger.addEventListener('click', () => {
        if (this.menu.hidden) this.openMenu(this.items.find(item => item.value === mode));
        else this.closeMenu();
      });
      this.items.forEach(item => item.addEventListener('click', () => {
        choose(item.value);
        this.closeMenu(true);
      }));
      this.addEventListener('focusout', event => {
        if (event.relatedTarget && !this.contains(event.relatedTarget)) this.closeMenu();
      });
      this.addEventListener('keydown', event => {
        const index = this.items.indexOf(event.target);
        if (!this.menu.hidden && (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey && index >= 0))) {
          event.preventDefault();
          this.closeMenu(true);
          return;
        }
        let next;
        switch (event.key) {
          case 'ArrowDown': next = this.items[index + 1] || this.items[0]; break;
          case 'ArrowUp': next = this.items[index - 1] || this.items.at(-1); break;
          case 'Home': next = this.items[0]; break;
          case 'End': next = this.items.at(-1); break;
          default: return;
        }
        event.preventDefault();
        this.openMenu(next);
      });
    }

    openMenu(item) {
      this.menu.hidden = false;
      this.trigger.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', this.onOutside);
      item.focus({ preventScroll:true });
    }

    closeMenu(restoreFocus = false) {
      document.removeEventListener('pointerdown', this.onOutside);
      this.menu.hidden = true;
      this.trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) this.trigger.focus({ preventScroll:true });
    }

    sync() {
      if (this.trigger) {
        this.trigger.title = `外觀主題（${modes[mode]}）`;
        this.trigger.setAttribute('aria-label', this.trigger.title);
      }
      this.querySelectorAll('button[value]').forEach(button => {
        button.setAttribute(this.menu ? 'aria-checked' : 'aria-pressed', String(button.value === mode));
      });
      this.querySelectorAll('input').forEach(input => { input.checked = input.value === mode; });
    }
  }
  customElements.define('sj-theme', ThemeSelector);
})();
