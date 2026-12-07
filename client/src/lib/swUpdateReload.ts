/**
 * Reloading for a service-worker update must not destroy an in-progress
 * edit. Any input/change marks the page dirty until a form submit;
 * while dirty (or an editable field is focused) the reload is deferred
 * behind a prompt the user can accept or dismiss, instead of firing
 * mid-edit.
 */

let dirty = false;
let tracking = false;
let promptShown = false;
let dismissed = false;

export function isPageDirty(): boolean {
  if (dirty) return true;
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return (
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    (tag === 'INPUT' &&
      !['checkbox', 'radio', 'button', 'submit', 'file'].includes(
        (active as HTMLInputElement).type
      )) ||
    (active as HTMLElement).isContentEditable === true
  );
}

export function trackDirtyEdits(): void {
  if (tracking || typeof document === 'undefined') return;
  tracking = true;
  document.addEventListener(
    'input',
    () => {
      dirty = true;
    },
    true
  );
  document.addEventListener(
    'change',
    (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('form')) dirty = true;
    },
    true
  );
  document.addEventListener(
    'submit',
    () => {
      dirty = false;
    },
    true
  );
}

/** Test hook: reset module state between cases. */
export function resetSwUpdateStateForTests(): void {
  dirty = false;
  promptShown = false;
  dismissed = false;
  document.getElementById('mealmate-sw-update')?.remove();
}

function showUpdatePrompt(reload: () => void): void {
  if (promptShown || dismissed) return;
  promptShown = true;
  const banner = document.createElement('div');
  banner.id = 'mealmate-sw-update';
  banner.setAttribute('role', 'status');
  banner.style.cssText =
    'position:fixed;left:16px;right:16px;bottom:16px;z-index:9999;' +
    'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' +
    'background:#1c1917;color:#fff;border-radius:12px;padding:12px 16px;' +
    'font:14px system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.3)';
  const text = document.createElement('span');
  text.textContent =
    'A MealMate update is ready. Reload when you are done editing — your current edits would be lost on reload.';
  text.style.flex = '1 1 220px';
  const reloadButton = document.createElement('button');
  reloadButton.type = 'button';
  reloadButton.textContent = 'Reload now';
  reloadButton.style.cssText =
    'background:#fff;color:#1c1917;border:0;border-radius:999px;padding:8px 14px;font-weight:600;cursor:pointer';
  reloadButton.addEventListener('click', reload);
  const dismissButton = document.createElement('button');
  dismissButton.type = 'button';
  dismissButton.textContent = 'Later';
  dismissButton.style.cssText =
    'background:transparent;color:#fff;border:1px solid rgba(255,255,255,.5);border-radius:999px;padding:8px 14px;cursor:pointer';
  dismissButton.addEventListener('click', () => {
    dismissed = true;
    banner.remove();
  });
  banner.append(text, reloadButton, dismissButton);
  document.body.appendChild(banner);
}

/**
 * Reload for the update now, unless the user is mid-edit — then prompt
 * and keep checking: once the page is no longer dirty, reload only if
 * the prompt was never dismissed (a dismissed prompt means the user
 * chose to stay on this build until their next navigation/reload).
 */
export function reloadForSwUpdate(
  reload: () => void = () => window.location.reload()
): void {
  trackDirtyEdits();
  if (!isPageDirty()) {
    reload();
    return;
  }
  showUpdatePrompt(reload);
  const timer = window.setInterval(() => {
    if (dismissed) {
      window.clearInterval(timer);
      return;
    }
    if (!isPageDirty()) {
      window.clearInterval(timer);
      reload();
    }
  }, 15_000);
}
