// Sign in with Google: your settings, inventories (PvP and PvE), quest and hideout progress are saved
// to your account, so they follow you to any device. Signed out, everything stays in this browser only.
// The page keeps working from browser storage either way; the account is a copy kept in step with it.

const DIRTY = 'tsa-sync-dirty'; // this device has changes the account has not got yet
const BACKUP = 'tsa-backup-before-signin';
const synced = k => k === 'tsa-settings' || k === 'tsa-groupby' || k === 'tsa-overlap' || k === 'tsa-glyphs' || k.startsWith('tsa-inventory-');

const acct = { enabled: false, clientId: null, user: null, status: '' };
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
  del: k => { try { localStorage.removeItem(k); } catch { /* storage blocked */ } },
  keys: () => { try { return Object.keys(localStorage); } catch { return []; } },
};

export function collect() {
  const out = {};
  for (const k of store.keys()) if (synced(k)) out[k] = store.get(k);
  return out;
}
function apply(data) {
  for (const k of store.keys()) if (synced(k)) store.del(k);
  for (const [k, v] of Object.entries(data || {})) if (synced(k) && typeof v === 'string') store.set(k, v);
}
// Does this browser hold anything worth keeping (items, or progress/settings)?
function hasLocal() {
  return store.keys().some(k => {
    if (k === 'tsa-settings') return true;
    if (!k.startsWith('tsa-inventory-')) return false;
    try { return Object.keys(JSON.parse(store.get(k) || '{}')).length > 0; } catch { return false; }
  });
}

async function api(path, opts = {}) {
  const res = await fetch(`/api/account/${path}`, { credentials: 'same-origin', ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `Error ${res.status}`), { status: res.status });
  return body;
}

// Runs before the app reads browser storage, so a signed-in visit starts from the account's copy.
export async function boot() {
  try {
    const body = await api('me', { signal: AbortSignal.timeout(3000) });
    if (!body.user) return;
    acct.user = body.user;
    if (store.get(DIRTY) === '1') { push(); return; } // changes made here that never reached the account
    if (body.data) apply(body.data);
    acct.status = 'Saved to your account';
  } catch { /* signed out, offline or sign-in not set up: use this browser's data */ }
}

let timer;
// Call after anything is saved to browser storage.
export function changed() {
  if (!acct.user) return;
  store.set(DIRTY, '1');
  clearTimeout(timer);
  timer = setTimeout(push, 1500);
  setStatus('Saving…');
}

async function push() {
  try {
    await api('data', { method: 'PUT', body: JSON.stringify({ data: collect() }) });
    store.del(DIRTY);
    setStatus('Saved to your account');
  } catch (e) {
    if (e.status === 401) { acct.user = null; render(); return; }
    setStatus('Not saved yet, will retry');
    clearTimeout(timer);
    timer = setTimeout(push, 30_000);
  }
}

function setStatus(text) {
  acct.status = text;
  const el = $('#acctStatus');
  if (el) el.textContent = text;
}

async function onGoogle(resp) {
  let body;
  try {
    body = await api('login', { method: 'POST', body: JSON.stringify({ credential: resp.credential }) });
  } catch (e) { window.alert(`Sign-in failed: ${e.message}`); return; }
  acct.user = body.user;
  if (body.data) {
    const when = body.updatedAt ? new Date(body.updatedAt).toLocaleString() : 'earlier';
    const load = !hasLocal() || window.confirm(
      `Your account has saved data (last saved ${when}).\n\nOK: load your account's data on this device.\nCancel: keep what is on this device and save it to your account instead.`);
    if (load) {
      store.set(BACKUP, JSON.stringify(collect()));
      apply(body.data);
      store.del(DIRTY);
      location.reload();
      return;
    }
  }
  render();
  await push(); // first sign-in, or keeping this device's data: send it up
}

function loadGoogle() {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Google sign-in.'));
    document.head.appendChild(s);
  });
}

async function render() {
  const box = $('#account');
  if (!box || !acct.enabled) return;
  box.hidden = false;
  if (acct.user) {
    const who = acct.user.name || acct.user.email || 'Signed in';
    box.innerHTML = `<details class="acct-menu">
        <summary><span class="acct-dot" aria-hidden="true">${esc(who.trim()[0]?.toUpperCase() || '?')}</span><span class="acct-name">${esc(who)}</span></summary>
        <div class="acct-pop">
          <div class="acct-who">${esc(acct.user.email || who)}</div>
          <div class="acct-status" id="acctStatus">${esc(acct.status || 'Saved to your account')}</div>
          <button class="linkbtn" data-acct="signout">Sign out</button>
          <button class="linkbtn danger-text" data-acct="delete">Delete my saved data</button>
        </div>
      </details>`;
    return;
  }
  box.innerHTML = '<div id="gbtn" class="gbtn" title="Sign in to save your inventory and progress to your account"></div>';
  try {
    await loadGoogle();
    window.google.accounts.id.initialize({ client_id: acct.clientId, callback: onGoogle, auto_select: false, cancel_on_tap_outside: true });
    window.google.accounts.id.renderButton($('#gbtn'), { theme: 'filled_black', size: 'medium', shape: 'pill', text: 'signin', logo_alignment: 'left' });
  } catch (e) {
    box.innerHTML = `<span class="hint">${esc(e.message)}</span>`;
  }
}

export async function initAccount() {
  try {
    const cfg = await api('config');
    acct.enabled = !!cfg.enabled;
    acct.clientId = cfg.googleClientId;
  } catch { acct.enabled = false; }
  if (!acct.enabled) return;
  render();
  $('#account').addEventListener('click', async e => {
    const what = e.target.closest('[data-acct]')?.dataset.acct;
    if (what === 'signout') {
      clearTimeout(timer);
      if (store.get(DIRTY) === '1') await push();
      await api('logout', { method: 'POST' }).catch(() => {});
      window.google?.accounts?.id?.disableAutoSelect?.();
      acct.user = null;
      render();
    }
    if (what === 'delete') {
      if (!window.confirm('Delete everything saved in your account? The data on this device stays. This cannot be undone.')) return;
      try {
        await api('data', { method: 'DELETE' });
        store.del(DIRTY);
        acct.user = null;
        render();
      } catch (err) { window.alert(`Could not delete: ${err.message}`); }
    }
  });
}
