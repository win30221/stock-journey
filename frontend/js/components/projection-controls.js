const fields = ['birthMonth', 'monthlyContribution', 'otherMonthlyIncome', 'annualReturnRate', 'withdrawalRate', 'monthlyExpense'];

export function projectionControl(name, title, value, { max = 10000000, range = 60000, step = 1000, hint = '' } = {}) {
  const rate = max <= 20;
  const sync = name === 'monthlyExpense' ? `
    <span class="projection-sync" data-budget-sync>同步生活預算</span>
    <button type="button" class="projection-link" data-restore-budget hidden>恢復同步</button>` : '';
  return `<div class="projection-field">
    <div class="projection-field-label"><label for="projection-${name}">${title}</label>${sync}</div>
    <input id="projection-${name}" type="number" name="${name}" min="0" max="${max}" step="${step}"
      inputmode="${rate ? 'decimal' : 'numeric'}" required value="${value}">
    <input data-slider="${name}" type="range" aria-label="${title}滑桿" min="0" max="${range}"
      step="${rate ? .01 : 1}" value="${value || 0}">
    ${hint ? `<small>${hint}</small>` : ''}
  </div>`;
}

// The form owns the draft. It disappears with the page and never enters account settings.
export function bindProjectionControls(form, onUpdate) {
  const field = name => form.elements.namedItem(name);
  const snapshot = () => Object.fromEntries(fields.map(name => [name, field(name).value]));
  const sliders = [...form.querySelectorAll('[data-slider]')];
  const originalExpense = field('monthlyExpense').value;
  const restoreBudget = form.querySelector('[data-restore-budget]');
  const reset = form.querySelector('[data-reset-scenario]');
  const modes = form.querySelectorAll('[data-projection-mode]');
  const note = form.querySelector('.projection-mode-note');
  let original = null;
  let draft = null;
  let custom = false;

  function sync() {
    for (const slider of sliders) {
      const input = field(slider.dataset.slider);
      const value = input.valueAsNumber;
      if (!Number.isFinite(value) || value < 0 || value > Number(input.max)) continue;
      if (value > Number(slider.max)) {
        slider.max = Math.min(Number(input.max), Math.ceil(value / 10000) * 10000);
      }
      slider.value = value;
      slider.style.setProperty('--progress', 100 * value / Number(slider.max) + '%');
      slider.setAttribute('aria-valuetext', value.toLocaleString('zh-TW') + (Number(input.max) <= 20 ? '%' : ' 元'));
    }
    modes.forEach(button => button.setAttribute('aria-pressed', (button.dataset.projectionMode === 'trial') === !!original));
    reset.hidden = !original;
    restoreBudget.hidden = !custom;
    form.querySelector('[data-budget-sync]').hidden = custom;
    note.textContent = original ? '情境僅供比較，不會儲存' : '修改生活費會切換至情境試算';
    form.classList.toggle('is-scenario', !!original);
  }

  function display(values) {
    for (const name of fields) field(name).value = values[name];
    sync();
    onUpdate(false);
  }

  function switchMode(trial, discard = false) {
    if (trial === !!original) return;
    if (trial) {
      original = snapshot();
      custom = draft?.custom ?? false;
      display(draft?.values ?? original);
    } else {
      draft = discard ? null : { values:snapshot(), custom };
      const values = original;
      original = null;
      custom = false;
      display(values);
    }
  }

  modes.forEach(button => button.addEventListener('click', () => switchMode(button.dataset.projectionMode === 'trial')));
  reset.addEventListener('click', () => switchMode(false, true));
  restoreBudget.addEventListener('click', () => {
    custom = false;
    field('monthlyExpense').value = originalExpense;
    sync();
    onUpdate(false);
  });
  form.addEventListener('input', event => {
    const name = event.target.dataset.slider || event.target.name;
    if (!fields.includes(name)) return;
    if (name === 'monthlyExpense') {
      // The number input has already changed when its input event arrives.
      if (!original) original = { ...snapshot(), monthlyExpense:originalExpense };
      custom = true;
    }
    if (!original) draft = null;
    if (event.target.dataset.slider) field(name).value = event.target.value;
    sync();
    onUpdate(!original);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    onUpdate(!original);
  });
  sync();
  return {
    get original() { return original; },
    get customExpense() { return custom ? field('monthlyExpense').valueAsNumber : null; },
  };
}
