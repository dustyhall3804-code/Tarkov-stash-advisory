// Tarkov Stash Overlay: keep / sell advice on top of the game, for Tarkov Stash Advisor.
//
//   F7  point at an item and press: a box next to it says keep, sell on flea or sell to which trader,
//       for how much, and which quests or hideout upgrades need it.
//   F8  badges on every item on screen (green flea, yellow trader, blue keep, orange "check").
//       Press again to hide them.
//
// It only takes screenshots, like the Windows snipping tool, and reads them itself. It never reads or
// changes the game's memory or files. The reading happens in a hidden window that loads your own
// Stash Advisor site (prices, quests and item pictures come from there). If your site is open in your
// browser with "Overlay app" ticked, your level, quests, hideout and inventory are copied from it over
// a connection that never leaves this computer (ws://127.0.0.1:47615).

const { app, BrowserWindow, Tray, Menu, globalShortcut, desktopCapturer, screen, ipcMain, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.TSA_PORT) || 47615; // TSA_PORT: only for tests
const MAX_WAITING = 30; // screenshots kept for the website while it is not open
const DEFAULTS = { siteUrl: '', itemKey: 'F7', screenKey: 'F8', sendToSite: true, keepCopies: false, gameMode: 'regular' };
const BADGE_SECONDS = 120;
const SELFTEST = process.env.TSA_SELFTEST || '';

if (process.env.TSA_USERDATA) app.setPath('userData', process.env.TSA_USERDATA);
// TSA_DEBUG=<file>: write problems and the reader's messages there.
const debug = text => { if (process.env.TSA_DEBUG) fs.appendFileSync(process.env.TSA_DEBUG, `${text}
`); };
// A short log of what happened (key presses, what was read, problems): %APPDATA%Tarkov Stash Overlayoverlay-log.txt
const LOG_MAX = 256 * 1024;
function log(text) {
  debug(text);
  try {
    const f = path.join(app.getPath('userData'), 'overlay-log.txt');
    if (fs.existsSync(f) && fs.statSync(f).size > LOG_MAX) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(-LOG_MAX / 2));
    fs.appendFileSync(f, `${new Date().toLocaleString()}  ${text}
`);
  } catch { /* logging must never stop the app */ }
}
process.on('uncaughtException', e => log(`[error] ${e.stack || e}`));
process.on('unhandledRejection', e => log(`[error] ${e?.stack || e}`));
// Keys are read with a low-level keyboard and mouse listener (like RatScanner): games often block normal
// Windows hotkeys while they are in front. It only watches for your two keys; it doesn't block or change input.
let hook = null;
try { hook = require('uiohook-napi'); } catch (e) { hook = null; log(`[keys] low-level listener not available, using Windows hotkeys: ${e.message}`); }
// Only one copy runs; starting it again opens the first copy's Settings.
const primary = Boolean(SELFTEST) || app.requestSingleInstanceLock();
if (!primary) app.quit();

let config = { ...DEFAULTS }, profile = null;
let tray = null, toastWin = null, settingsWin = null, hudWin = null, engineWin = null;
let engineReady = false, engineError = '', busy = false, serverError = '', lastDisplay = null;
const waiting = [];
const pages = new Set();

// ---------- settings (saved in %APPDATA%\Tarkov Stash Overlay\) ----------
const file = name => path.join(app.getPath('userData'), name);
function readJson(name) { try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return null; } }
function writeJson(name, value) { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(file(name), JSON.stringify(value, null, 2)); }
function loadConfig() {
  const saved = readJson('config.json') || {};
  if (saved.hotkey && !saved.screenKey) saved.screenKey = saved.hotkey; // settings from version 1.0
  delete saved.hotkey;
  config = { ...DEFAULTS, ...saved };
  profile = readJson('profile.json');
}
// Only this exact site (scheme + host + port) is loaded and may connect.
function originOf(url) {
  try {
    const u = new URL(String(url).trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : null;
  } catch { return null; }
}
const copiesDir = () => path.join(app.getPath('pictures'), 'Tarkov Stash Advisor');
const helpText = () => `${config.itemKey} checks the item under the mouse, ${config.screenKey} the whole screen`;

// ---------- the reader: a hidden window running the site's overlay-engine page ----------
const jobs = new Map();
let jobSeq = 0, engineRetry = null;
function startEngine() {
  clearTimeout(engineRetry);
  if (engineWin && !engineWin.isDestroyed()) engineWin.destroy();
  engineReady = false; engineError = '';
  const origin = originOf(config.siteUrl);
  if (!origin) return;
  engineWin = new BrowserWindow({
    show: false, width: 400, height: 300,
    webPreferences: { preload: path.join(__dirname, 'engine-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  engineWin.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (!isMain) return;
    engineError = `Could not open ${origin} (${desc}).`;
    log(`[reader] ${engineError}`);
    engineRetry = setTimeout(startEngine, 30000);
  });
  engineWin.webContents.on('render-process-gone', (e, d) => { engineReady = false; engineError = `The reader stopped (${d.reason}).`; engineRetry = setTimeout(startEngine, 5000); updateTray(); });
  if (process.env.TSA_DEBUG) {
    engineWin.webContents.on('console-message', (...args) => { const m = args[0]?.message ?? args[2]; debug(`[engine] ${m}`); });
    engineWin.webContents.on('did-finish-load', () => debug(`[engine] loaded ${engineWin.webContents.getURL()}`));
  }
  engineWin.loadURL(`${origin}/overlay-engine.html`);
}
const fromEngine = e => engineWin && !engineWin.isDestroyed() && e.sender === engineWin.webContents;
ipcMain.on('engine:ready', e => {
  if (!fromEngine(e)) return;
  engineReady = true;
  log('[reader] ready');
  engineWin.webContents.send('engine:profile', currentProfile());
  updateTray();
});
ipcMain.on('engine:reply', (e, msg) => {
  if (!fromEngine(e)) return;
  const j = jobs.get(msg?.id);
  if (j) { jobs.delete(msg.id); clearTimeout(j.timer); j.resolve(msg); }
});
function engineJob(job) {
  if (!engineWin || engineWin.isDestroyed()) return Promise.resolve({ error: engineError || 'Enter your site address in Settings first.' });
  const id = ++jobSeq;
  return new Promise(resolve => {
    const timer = setTimeout(() => { jobs.delete(id); resolve({ error: engineReady ? 'Reading took too long.' : 'Still loading prices and item pictures. Try again in a moment.' }); }, 30000);
    jobs.set(id, { resolve, timer });
    engineWin.webContents.send('engine:job', { id, ...job });
  });
}
// Profile copied from the site (or just the game mode set here).
const currentProfile = () => profile || { settings: { gameMode: config.gameMode }, inv: {} };

// ---------- screen capture ----------
async function captureDisplay(display) {
  const size = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
  if (process.env.TSA_SELFTEST_PNG) { // tests: a saved screenshot stands in for the screen
    const img = nativeImage.createFromPath(process.env.TSA_SELFTEST_PNG);
    return { img, bitmap: img.toBitmap(), ...img.getSize() };
  }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const src = sources.find(s => s.display_id === String(display.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows gave back an empty picture.');
  const img = src.thumbnail;
  return { img, bitmap: img.toBitmap(), ...img.getSize() };
}
// Exclusive full screen often captures as a black picture.
function isBlack(bgra) {
  let lit = 0, n = 0;
  for (let i = 0; i < bgra.length; i += 4 * 997) { n++; if (bgra[i] > 16 || bgra[i + 1] > 16 || bgra[i + 2] > 16) lit++; }
  return lit < n * 0.01;
}
function cropBgra(bitmap, W, rect) {
  const out = Buffer.allocUnsafe(rect.w * rect.h * 4);
  for (let y = 0; y < rect.h; y++) bitmap.copy(out, y * rect.w * 4, ((rect.y + y) * W + rect.x) * 4, ((rect.y + y) * W + rect.x + rect.w) * 4);
  return out;
}
// Our own pop-ups must not be in the picture.
async function hideOverlays() {
  const shown = (hudWin?.isVisible() || toastWin?.isVisible());
  hudWin?.hide(); toastWin?.hide();
  if (shown) await new Promise(r => setTimeout(r, 60));
}

// ---------- what is on screen (hud window) ----------
let hud = { display: null, badges: null, tip: null }, badgeTimer = null, tipWatch = null;
function makeHud() {
  hudWin = new BrowserWindow({
    width: 800, height: 600, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, fullscreenable: false, enableLargerThanScreen: true,
    webPreferences: { preload: path.join(__dirname, 'hud-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  hudWin.setAlwaysOnTop(true, 'screen-saver');
  hudWin.setIgnoreMouseEvents(true);
  hudWin.loadFile(path.join(__dirname, 'hud.html'));
}
function renderHud() {
  if (!hudWin || hudWin.isDestroyed()) return;
  if (!hud.badges && !hud.tip) { hudWin.hide(); return; }
  hudWin.setBounds(hud.display.bounds);
  hudWin.webContents.send('hud', { badges: hud.badges, tip: hud.tip, keys: { item: config.itemKey, screen: config.screenKey } });
  hudWin.showInactive();
  hudWin.setAlwaysOnTop(true, 'screen-saver');
}
// The F7 box goes away when the mouse leaves the item.
function watchTip() {
  clearInterval(tipWatch);
  if (process.env.TSA_SELFTEST_POINT) return; // tests: the real mouse is somewhere else
  const started = Date.now();
  tipWatch = setInterval(() => {
    if (!hud.tip) { clearInterval(tipWatch); return; }
    const p = screen.getCursorScreenPoint(), b = hud.display.bounds, r = hud.tip.box;
    const x = p.x - b.x, y = p.y - b.y, m = 6;
    const away = r ? (x < r.x - m || x > r.x + r.w + m || y < r.y - m || y > r.y + r.h + m) : Math.hypot(x - hud.tip.at.x, y - hud.tip.at.y) > 40;
    if (away || Date.now() - started > 30000) { hud.tip = null; clearInterval(tipWatch); renderHud(); }
  }, 120);
}

// Picture pixels -> screen points (the hud window works in screen points, the picture in pixels).
const toPoints = (v, scale) => Math.round(v / scale);
function boxOf(t, offset, scale) {
  return { x: toPoints(offset.x + t.x, scale), y: toPoints(offset.y + t.y, scale), w: toPoints(t.w, scale), h: toPoints(t.h, scale) };
}

// ---------- F7: the item under the mouse ----------
let itemPresses = 0;
async function onItemKey(how) {
  itemPresses++;
  log(`[${config.itemKey}] pressed (${how})`);
  const res = await checkItem();
  if (res) log(`[${config.itemKey}] ${res.error ? `error: ${res.error}` : res.found ? `${res.tile.name}: ${res.tile.label}${res.tile.unsure ? ' (not sure)' : ''}` : `nothing: ${res.why}`}`);
}
async function onScreenKey(how) {
  log(`[${config.screenKey}] pressed (${how})`);
  const res = await checkScreen();
  if (res) log(`[${config.screenKey}] ${res.error ? `error: ${res.error}` : res.found ? `${res.tiles.length} items: sell ${res.sum.sell}, keep ${res.sum.keep}, check ${res.sum.check}` : 'no stash grid found'}`);
}
async function checkItem() {
  if (busy) return;
  busy = true;
  const t0 = Date.now();
  try {
    if (!engineReady) toast('Loading prices and item pictures (first time takes a few seconds)…', 'busy');
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const keepBadges = hud.display?.id === display.id ? hud.badges : null;
    hud.tip = null;
    await hideOverlays();
    const cap = await captureDisplay(display);
    log(`  captured ${cap.width}x${cap.height} of display ${display.bounds.width}x${display.bounds.height} at ${display.scaleFactor}x`);
    if (isBlack(cap.bitmap)) { hud.badges = keepBadges; renderHud(); toast(blackMsg, 'warn'); return; }
    const scale = cap.width / display.bounds.width;
    const point = process.env.TSA_SELFTEST_POINT ? process.env.TSA_SELFTEST_POINT.split(',').map(Number) : [(cursor.x - display.bounds.x) * scale, (cursor.y - display.bounds.y) * scale];
    // Look at a patch around the mouse about 7 stash cells each way (a cell is about 63 px at 1080p).
    const half = Math.round(7 * 63 * cap.height / 1080);
    const x = Math.max(0, Math.round(point[0] - half)), y = Math.max(0, Math.round(point[1] - half));
    const rect = { x, y, w: Math.min(cap.width, Math.round(point[0] + half)) - x, h: Math.min(cap.height, Math.round(point[1] + half)) - y };
    const res = await engineJob({ mode: 'one', width: rect.w, height: rect.h, buffer: cropBgra(cap.bitmap, cap.width, rect), point: { x: point[0] - rect.x, y: point[1] - rect.y } });
    hud.display = display;
    hud.badges = keepBadges;
    lastDisplay = display;
    const at = { x: toPoints(point[0], scale), y: toPoints(point[1], scale) };
    if (res.error) { hud.tip = { at, message: res.error, warn: true }; }
    else if (!res.found) hud.tip = { at, message: res.why === 'empty' ? 'That slot is empty.' : 'No item grid found around the mouse. Point at an item in your stash, a container, your backpack or a trader screen.', warn: res.why !== 'empty' };
    else hud.tip = { at, box: boxOf(res.tile, rect, scale), tile: res.tile, ms: Date.now() - t0 };
    renderHud();
    watchTip();
    return res;
  } catch (e) {
    toast(`Could not check that item: ${e.message}`, 'warn');
  } finally { busy = false; }
}

// ---------- F8: badges on every item on screen ----------
const blackMsg = 'The screenshot came out black. Set Tarkov to Borderless (Settings > Graphics > Screen mode) and try again.';
async function checkScreen() {
  if (busy) return;
  if (hud.badges) { hud.badges = null; hud.tip = null; clearTimeout(badgeTimer); renderHud(); return; } // second press hides them
  busy = true;
  const t0 = Date.now();
  try {
    if (!engineReady) toast('Loading prices and item pictures (first time takes a few seconds)…', 'busy');
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    hud.tip = null;
    await hideOverlays();
    const cap = await captureDisplay(display);
    if (isBlack(cap.bitmap)) { toast(blackMsg, 'warn'); return; }
    const scale = cap.width / display.bounds.width;
    const res = await engineJob({ mode: 'all', width: cap.width, height: cap.height, buffer: cap.bitmap });
    lastDisplay = display;
    if (res.error) { toast(res.error, 'warn'); return; }
    if (!res.found) { toast('No stash grid found on this screen. Open your stash or Item Search and press again.', 'warn'); return; }
    hud.display = display;
    hud.badges = { tiles: res.tiles.map(t => ({ ...t, ...boxOf(t, { x: 0, y: 0 }, scale) })), sum: res.sum, ms: Date.now() - t0 };
    renderHud();
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => { hud.badges = null; renderHud(); }, BADGE_SECONDS * 1000);
    if (config.sendToSite) setImmediate(() => sendToSite(cap.img));
    if (config.keepCopies) setImmediate(() => saveCopy(cap.img));
    return res;
  } catch (e) {
    toast(`Could not read the screen: ${e.message}`, 'warn');
  } finally { busy = false; }
}

// The same screenshot also goes to the website (if open), to add the items to your inventory there.
function sendToSite(img) {
  const page = [...pages].pop();
  const png = img.toPNG();
  if (page) page.send(png);
  else { waiting.push(png); if (waiting.length > MAX_WAITING) waiting.shift(); updateTray(); }
}
function saveCopy(img) {
  fs.mkdirSync(copiesDir(), { recursive: true });
  fs.writeFileSync(path.join(copiesDir(), `stash-${new Date().toISOString().replace(/[:.]/g, '-')}.png`), img.toPNG());
}

// ---------- the link to the website open in your browser ----------
function startServer() {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ server, maxPayload: 1024 * 1024 }); // results and your profile only
  wss.on('error', () => { /* reported through the server's own error event */ });
  wss.on('connection', (ws, req) => {
    const want = originOf(config.siteUrl);
    if (!want || req.headers.origin !== want) { ws.close(4003, 'This app is set up for a different site.'); return; }
    pages.add(ws);
    ws.send(JSON.stringify({ type: 'hello', app: 'tarkov-stash-overlay', version: app.getVersion(), hotkey: config.screenKey, help: helpText() }));
    while (config.sendToSite && waiting.length) ws.send(waiting.shift());
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (m?.type === 'profile' && m.settings && typeof m.settings === 'object') {
        profile = { settings: m.settings, inv: m.inv && typeof m.inv === 'object' ? m.inv : {}, at: Date.now() };
        writeJson('profile.json', profile);
        if (engineReady) engineWin.webContents.send('engine:profile', profile);
        sendSettingsState();
      }
      // results of screenshots the website read are not shown: the badges already say it
    });
    ws.on('close', () => { pages.delete(ws); updateTray(); });
    updateTray();
  });
  server.on('error', e => {
    serverError = e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use (is the app already running?).` : e.message;
    updateTray();
  });
  server.listen(PORT, '127.0.0.1');
  return server;
}

// ---------- small status pop-up ----------
function makeToast() {
  toastWin = new BrowserWindow({
    width: 440, height: 120, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false, fullscreenable: false,
    webPreferences: { preload: path.join(__dirname, 'toast-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  toastWin.setIgnoreMouseEvents(true);
  toastWin.loadFile(path.join(__dirname, 'toast.html'));
}
let toastTimer;
function toast(text, kind = 'ok') {
  if (kind !== 'ok') log(`  shown: ${text}`);
  if (!toastWin || toastWin.isDestroyed()) return;
  const { x, y, width } = (lastDisplay || screen.getPrimaryDisplay()).workArea;
  toastWin.setBounds({ x: x + width - 460, y: y + 20, width: 440, height: 120 });
  toastWin.webContents.send('toast', { text, kind });
  toastWin.showInactive();
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastWin.hide(), kind === 'busy' ? 8000 : kind === 'warn' ? 9000 : 6000);
}

// ---------- hotkeys ----------
// Key names: "F7", "Ctrl+Alt+S", "Shift+5", or mouse buttons "Mouse3" (middle), "Mouse4" (back), "Mouse5" (forward).
function parseKey(text) {
  const parts = String(text || '').split('+').map(x => x.trim()).filter(Boolean);
  const main = parts.pop();
  if (!main) return null;
  const mods = new Set(parts.map(p => p.toLowerCase()));
  const key = { ctrl: mods.has('ctrl') || mods.has('control'), alt: mods.has('alt'), shift: mods.has('shift') };
  const m = /^mouse([345])$/i.exec(main);
  if (m) return { ...key, mouse: Number(m[1]) };
  if (!hook) return { ...key, code: null };
  const names = { Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight', Esc: 'Escape', Return: 'Enter', Del: 'Delete', Ins: 'Insert' };
  const name = main.length === 1 ? main.toUpperCase() : names[main] || main;
  const code = hook.UiohookKey[name];
  return code == null ? null : { ...key, code };
}
let binds = null, hookStarted = false;
const held = new Set();
const modsMatch = (k, e) => !!e.ctrlKey === k.ctrl && !!e.altKey === k.alt && !!e.shiftKey === k.shift;
// While you are setting keys in Settings, pressing them there doesn't run them.
const typingInSettings = () => settingsWin && !settingsWin.isDestroyed() && settingsWin.isFocused();
function startHook() {
  if (hookStarted) return;
  hook.uIOhook.on('keydown', e => {
    if (held.has(e.keycode)) return; // holding a key down repeats it: act once
    held.add(e.keycode);
    if (!binds || typingInSettings()) return;
    if (binds.item.code === e.keycode && modsMatch(binds.item, e)) onItemKey('key');
    else if (binds.screen.code === e.keycode && modsMatch(binds.screen, e)) onScreenKey('key');
  });
  hook.uIOhook.on('keyup', e => held.delete(e.keycode));
  hook.uIOhook.on('mousedown', e => {
    if (!binds || typingInSettings()) return;
    if (binds.item.mouse === e.button && modsMatch(binds.item, e)) onItemKey('mouse');
    else if (binds.screen.mouse === e.button && modsMatch(binds.screen, e)) onScreenKey('mouse');
  });
  hook.uIOhook.start();
  hookStarted = true;
}
function registerKeys(itemKey, screenKey) {
  globalShortcut.unregisterAll();
  binds = null;
  if (!itemKey || !screenKey || itemKey === screenKey) return 'The two keys must be different.';
  const item = parseKey(itemKey), scr = parseKey(screenKey);
  if (!item) return `"${itemKey}" is not a key name this app knows.`;
  if (!scr) return `"${screenKey}" is not a key name this app knows.`;
  if (hook) {
    try { startHook(); binds = { item, screen: scr }; log(`[keys] listening for ${itemKey} and ${screenKey}`); return ''; } catch (e) { log(`[keys] low-level listener failed, using Windows hotkeys: ${e.message}`); hook = null; }
  }
  // fallback: normal Windows hotkeys (may not work while some games are in front; no mouse buttons)
  if (item.mouse || scr.mouse) return 'Mouse buttons need the low-level listener, which could not start. Pick keyboard keys.';
  try { if (!globalShortcut.register(itemKey, () => onItemKey('hotkey'))) return `Could not use "${itemKey}" (taken by another app, or not a valid key).`; } catch { return `"${itemKey}" is not a key name this app knows.`; }
  try { if (!globalShortcut.register(screenKey, () => onScreenKey('hotkey'))) return `Could not use "${screenKey}" (taken by another app, or not a valid key).`; } catch { return `"${screenKey}" is not a key name this app knows.`; }
  log(`[keys] Windows hotkeys ${itemKey} and ${screenKey}`);
  return '';
}

// ---------- settings window ----------
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 560, height: 640, title: 'Tarkov Stash Overlay', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  settingsWin.loadFile(path.join(__dirname, 'settings.html'));
}
const settingsState = () => ({
  ...config, port: PORT, copiesDir: copiesDir(), startWithWindows: app.getLoginItemSettings().openAtLogin,
  profileAt: profile?.at || null, profileMode: profile?.settings?.gameMode || null, profileLevel: profile?.settings?.level ?? null,
  linked: pages.size > 0, engineReady, engineError,
});
function sendSettingsState() { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings:state', settingsState()); }
const fromSettings = e => settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents;
ipcMain.handle('settings:get', e => (fromSettings(e) ? settingsState() : null));
ipcMain.handle('settings:save', (e, next) => {
  if (!fromSettings(e)) return { error: 'Not allowed.' };
  const origin = originOf(next.siteUrl);
  if (!origin) return { error: 'Enter your site address, starting with https:// (for example https://your-site.netlify.app).' };
  const itemKey = String(next.itemKey || '').trim() || 'F7', screenKey = String(next.screenKey || '').trim() || 'F8';
  const bad = registerKeys(itemKey, screenKey);
  if (bad) { registerKeys(config.itemKey, config.screenKey); return { error: `${bad} Try F6, F7, F9, F10, Alt+S or a side mouse button.` }; }
  const siteChanged = origin !== originOf(config.siteUrl);
  config = { ...config, siteUrl: String(next.siteUrl).trim(), itemKey, screenKey, sendToSite: Boolean(next.sendToSite), keepCopies: Boolean(next.keepCopies), gameMode: next.gameMode === 'pve' ? 'pve' : 'regular' };
  writeJson('config.json', config);
  if (!SELFTEST) app.setLoginItemSettings({ openAtLogin: Boolean(next.startWithWindows) });
  if (siteChanged) { for (const ws of pages) ws.close(4003, 'Site address changed.'); startEngine(); }
  else if (engineReady) engineWin.webContents.send('engine:profile', currentProfile());
  updateTray();
  return { ok: true };
});
ipcMain.handle('settings:open-site', e => { if (fromSettings(e) && originOf(config.siteUrl)) shell.openExternal(config.siteUrl); });

// ---------- tray ----------
function updateTray() {
  if (!tray) return;
  const state = serverError ? `Problem: ${serverError}`
    : !originOf(config.siteUrl) ? 'Set your site address in Settings'
      : engineError ? engineError : engineReady ? `Ready: ${helpText()}` : 'Loading prices and item pictures…';
  tray.setToolTip(`Tarkov Stash Overlay\n${state}`.slice(0, 127));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: state, enabled: false },
    { label: pages.size ? 'Linked to your Stash Advisor page' : 'Website not linked (tick "Overlay app" on the Scan tab)', enabled: false },
    { type: 'separator' },
    { label: `Badges for this screen (${config.screenKey})`, click: () => setTimeout(() => onScreenKey('tray menu'), 400) },
    { label: 'Open Stash Advisor in your browser', enabled: Boolean(originOf(config.siteUrl)), click: () => shell.openExternal(config.siteUrl) },
    { label: 'Open saved screenshots', visible: config.keepCopies, click: () => { fs.mkdirSync(copiesDir(), { recursive: true }); shell.openPath(copiesDir()); } },
    { label: 'Reload prices', click: startEngine },
    { label: 'Open the log (for problems)', click: () => { log('[log] opened'); shell.openPath(file('overlay-log.txt')); } },
    { label: 'Settings…', click: openSettings },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
  sendSettingsState();
}

// ---------- start ----------
app.on('second-instance', openSettings);
app.on('window-all-closed', () => { /* keep running in the tray */ });
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (hookStarted) try { hook.uIOhook.stop(); } catch { /* quitting anyway */ } });
// Nothing in this app may open other pages inside itself.
app.on('web-contents-created', (e, contents) => {
  contents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  contents.on('will-navigate', ev => ev.preventDefault());
  contents.session.setPermissionRequestHandler((wc, perm, cb) => cb(false));
});

app.whenReady().then(async () => {
  if (!primary) return;
  loadConfig();
  log(`[start] version ${app.getVersion()}, site ${originOf(config.siteUrl) || '(not set)'}`);
  makeToast();
  makeHud();
  const server = startServer();
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.on('click', () => tray.popUpContextMenu());
  const bad = registerKeys(config.itemKey, config.screenKey);
  startEngine();
  updateTray();
  if (SELFTEST) return selfTest(server, bad);
  if (!originOf(config.siteUrl)) openSettings();
  else toast(bad ? `${bad} Pick other keys in Settings (tray icon).` : `Ready. ${helpText()}.`, bad ? 'warn' : 'ok');
});

// TSA_SELFTEST=<file.json>: run F7 and F8 once (on TSA_SELFTEST_PNG instead of the screen if given,
// at TSA_SELFTEST_POINT "x,y" pixels), save what the overlay drew next to the result file, and quit.
async function selfTest(server, keyProblem) {
  const out = { keyProblem, port: PORT };
  const snap = async name => { await new Promise(r => setTimeout(r, 400)); if (hudWin.isVisible()) fs.writeFileSync(SELFTEST.replace(/\.json$/, `-${name}.png`), (await hudWin.webContents.capturePage()).toPNG()); };
  try {
    const t0 = Date.now();
    while (!engineReady && !engineError && Date.now() - t0 < 120000) await new Promise(r => setTimeout(r, 200));
    out.engineReady = engineReady; out.engineError = engineError; out.engineMs = Date.now() - t0;
    const wait = Number(process.env.TSA_SELFTEST_WAIT || 0);
    while (wait && !profile && Date.now() - t0 < wait) await new Promise(r => setTimeout(r, 200));
    out.profile = profile ? { level: profile.settings.level, mode: profile.settings.gameMode, inv: Object.keys(profile.inv).length } : null;
    if (process.env.TSA_SELFTEST_TAP && binds?.item.code != null) { // simulate one press of the item key
      const before = itemPresses;
      hook.uIOhook.keyTap(binds.item.code);
      const t1 = Date.now();
      while (itemPresses === before && Date.now() - t1 < 8000) await new Promise(r => setTimeout(r, 100));
      out.keyHeard = itemPresses > before;
      while (busy && Date.now() - t1 < 20000) await new Promise(r => setTimeout(r, 100));
    }
    let t = Date.now();
    const one = await checkItem();
    out.item = { ms: Date.now() - t, found: one?.found, why: one?.why, error: one?.error, tile: one?.tile && { name: one.tile.name, label: one.tile.label, unsure: one.tile.unsure, count: one.tile.count, needs: one.tile.needs } };
    await snap('item');
    hud.tip = null;
    t = Date.now();
    const all = await checkScreen();
    out.screen = { ms: Date.now() - t, error: all?.error, sum: all?.sum, tiles: all?.tiles?.length, check: all?.tiles?.filter(x => x.unsure).map(x => x.name) };
    await snap('screen');
  } catch (e) { out.error = e.stack || e.message; }
  fs.writeFileSync(SELFTEST, JSON.stringify(out, null, 2));
  app.quit();
}
