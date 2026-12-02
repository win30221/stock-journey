// One instance belongs to one signed-in session. Values only live in memory.
export function createFormDrafts() {
  const drafts = new Map();
  function controls(form) {
    return [...form.querySelectorAll('input, select, textarea')].filter(field => field.type !== 'file');
  }
  function snapshot(form) {
    return controls(form).map(field => ({
      key:field.id || field.name,
      value:field.type === 'checkbox' || field.type === 'radio' ? field.checked : field.value,
    }));
  }
  return {
    has:key => drafts.has(key),
    get:key => drafts.get(key),
    discard:key => drafts.delete(key),
    clear:() => drafts.clear(),
    bind(form, recordId) {
      if (!form || form.dataset.draftBound) return;
      form.dataset.draftBound = 'true';
      const key = form.id;
      const baseline = JSON.stringify(snapshot(form));
      const saved = drafts.get(key);
      if (saved && saved.recordId === recordId) {
        const values = new Map(saved.fields.map(field => [field.key, field.value]));
        for (const field of controls(form)) {
          const id = field.id || field.name;
          if (!values.has(id)) continue;
          if (field.type === 'checkbox' || field.type === 'radio') field.checked = values.get(id);
          else field.value = values.get(id);
        }
      }
      const remember = () => {
        const fields = snapshot(form);
        if (JSON.stringify(fields) === baseline) drafts.delete(key);
        else drafts.set(key, { recordId, fields });
      };
      form.addEventListener('input', remember);
      form.addEventListener('change', remember);
    },
  };
}
