const $ = id => document.getElementById(id);
const show = (text, err) => { $('msg').hidden = false; $('msg').textContent = text; $('msg').className = `msg${err ? ' err' : ''}`; };

window.settings.get().then(c => {
  $('siteUrl').value = c.siteUrl;
  $('hotkey').value = c.hotkey;
  $('keepCopies').checked = c.keepCopies;
  $('startWithWindows').checked = c.startWithWindows;
  $('copiesDir').textContent = c.copiesDir;
  $('port').textContent = c.port;
  if (!c.siteUrl) show('First, enter the address of your Stash Advisor site.');
});

// Press a key in the hotkey box to set it (Electron accelerator names).
$('hotkey').addEventListener('keydown', e => {
  if (e.key === 'Tab') return;
  e.preventDefault();
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
  const key = /^F\d{1,2}$/.test(e.key) ? e.key : e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  $('hotkey').value = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
});

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  const res = await window.settings.save({
    siteUrl: $('siteUrl').value, hotkey: $('hotkey').value, keepCopies: $('keepCopies').checked, startWithWindows: $('startWithWindows').checked,
  });
  if (res.error) show(res.error, true);
  else show(`Saved. Press ${$('hotkey').value || 'F8'} in game to take a screenshot. You can close this window: the app keeps running in the tray.`);
});
$('openSite').addEventListener('click', () => window.settings.openSite());
