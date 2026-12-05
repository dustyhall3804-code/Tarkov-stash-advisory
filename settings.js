const $ = id => document.getElementById(id);
const show = (text, err) => { $('msg').hidden = false; $('msg').textContent = text; $('msg').className = `msg${err ? ' err' : ''}`; };
let filled = false;

function state(c) {
  if (!filled) {
    $('siteUrl').value = c.siteUrl;
    $('itemKey').value = c.itemKey;
    $('screenKey').value = c.screenKey;
    $('gameMode').value = c.gameMode;
    $('sendToSite').checked = c.sendToSite;
    $('keepCopies').checked = c.keepCopies;
    $('startWithWindows').checked = c.startWithWindows;
    $('copiesDir').textContent = c.copiesDir;
    $('port').textContent = c.port;
    filled = true;
    if (!c.siteUrl) show('First, enter the address of your Stash Advisor site.');
  }
  const st = $('status');
  st.textContent = !c.siteUrl ? '' : c.engineError ? c.engineError : c.engineReady ? `Ready: ${c.itemKey} checks an item, ${c.screenKey} the whole screen.` : 'Loading prices and item pictures from your site…';
  st.className = `status ${c.engineError ? 'err' : c.engineReady ? 'ok' : ''}`;
  $('profile').textContent = c.profileAt
    ? `Copied from your site ${new Date(c.profileAt).toLocaleString()}${c.profileLevel != null ? `: level ${c.profileLevel}` : ''}, ${c.profileMode === 'pve' ? 'PvE' : 'PvP'}.${c.linked ? ' Kept up to date while the site is open.' : ''}`
    : 'Not copied yet: open your site, Scan tab, and tick "Overlay app". Until then it assumes level 15 with no quests or hideout done, so more items say keep.';
  $('modeRow').hidden = Boolean(c.profileAt);
}
window.settings.get().then(state);
window.settings.onState(state);

// Press a key in a key box to set it (Electron accelerator names).
for (const id of ['itemKey', 'screenKey']) $(id).addEventListener('keydown', e => {
  if (e.key === 'Tab') return;
  e.preventDefault();
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
  const key = /^F\d{1,2}$/.test(e.key) ? e.key : e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  $(id).value = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
});

// ...or click the middle or a side mouse button in it.
for (const id of ['itemKey', 'screenKey']) $(id).addEventListener('mousedown', e => {
  const name = { 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' }[e.button];
  if (!name) return;
  e.preventDefault();
  $(id).value = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', name].filter(Boolean).join('+');
});
for (const id of ['itemKey', 'screenKey']) $(id).addEventListener('auxclick', e => e.preventDefault());

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  const res = await window.settings.save({
    siteUrl: $('siteUrl').value, itemKey: $('itemKey').value, screenKey: $('screenKey').value, gameMode: $('gameMode').value,
    sendToSite: $('sendToSite').checked, keepCopies: $('keepCopies').checked, startWithWindows: $('startWithWindows').checked,
  });
  if (res.error) show(res.error, true);
  else show('Saved. You can close this window: the app keeps running in the tray (bottom right, by the clock).');
});
$('openSite').addEventListener('click', () => window.settings.openSite());
