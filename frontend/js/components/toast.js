let hideTimer = null;
let foregroundVisible = false;

export function toast(message, { background = false } = {}) {
  const element = document.querySelector('#toast');
  if (!element || (background && foregroundVisible)) return;
  clearTimeout(hideTimer);
  foregroundVisible = !background;
  element.textContent = message;
  element.classList.add('show');
  hideTimer = setTimeout(() => {
    foregroundVisible = false;
    element.classList.remove('show');
  }, 2800);
}
