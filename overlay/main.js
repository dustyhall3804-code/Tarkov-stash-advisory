// Tarkov Stash Overlay: a small tray app for Tarkov Stash Advisor.
// Press the hotkey (F8 by default) in game: it takes a screenshot of the screen the mouse is on and
// sends it to your Stash Advisor page, open in your normal browser, over a connection that never
// leaves this computer (ws://127.0.0.1:47615). The page reads it and the result pops up over the game.
//
// It only takes screenshots, like the Windows snipping tool. It never reads or changes the game's
// memory or files, and it never sends anything to the internet itself.

const { app, BrowserWindow, Tray, Menu, globalShortcut, desktopCapturer, screen, ipcMain, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { WebSocketServer } = require('ws');

const PORT = 47615;
const MAX_WAITING = 30; // screenshots kept while no page is connected
const DEFAULTS = { siteUrl: '', hotkey: 'F8', keepCopies: false };
const SELFTEST = process.env.TSA_SELFTEST || '';

if (process.env.TSA_USERDATA) app.setPath('userData', process.env.TSA_USERDATA);
// Only one copy runs; starting it again opens the first copy's Settings.
const primary = Boolean(SELFTEST) || app.requestSingleInstanceLock();
if (!primary) app.quit();

let config = { ...DEFAULTS };
let tray = null, toastWin = null, settingsWin = null, lastDisplay = null, busy = false, serverError = '';
const waiting = [];
const pages = new Set();

// ---------- settings (saved in %APPDATA%\Tarkov Stash Overlay\config.json) ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() {
  try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) }; } catch { config = { ...DEFAULTS }; }
}
function saveConfig() {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(config, null, 2));
}
// Only this exact site (scheme + host + port) may connect.
function originOf(url) {
  try {
    const u = new URL(String(url).trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : null;
  } catch { return null; }
}
const copiesDir = () => path.join(app.getPath('pictures'), 'Tarkov Stash Advisor');

// ---------- the local connection to the page ----------
function startServer() {
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 }); // the page only sends short results
  wss.on('connection', (ws, req) => {
    const want = originOf(config.siteUrl);
    if (!want || req.headers.origin !== want) { ws.close(4003, 'This app is set up for a different site.'); return; }
    pages.add(ws);
    ws.send(JSON.stringify({ type: 'hello', app: 'tarkov-stash-overlay', version: app.getVersion(), hotkey: config.hotkey }));
    if (waiting.length) {
      toast(`Sending ${waiting.length} waiting screenshot${waiting.length > 1 ? 's' : ''} to your page…`, 'busy');
      while (waiting.length) ws.send(waiting.shift());
    }
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (m?.type === 'result') toast(String(m.text || 'Done.').slice(0, 300), m.failed ? 'warn' : 'ok');
    });
    ws.on('close', () => { pages.delete(ws); updateTray(); });
    updateTray();
  });
  server.on('error', e => {
    serverError = e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use (is the app already running?).` : e.message;
    toast(`Could not start: ${serverError}`, 'warn');
    updateTray();
  });
  server.listen(PORT, '127.0.0.1');
  return server;
}

// ---------- screenshots ----------
async function capture() {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const size = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const src = sources.find(s => s.display_id === String(display.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows gave back an empty picture.');
  const img = src.thumbnail;
  return { png: img.toPNG(), display, black: isBlack(img.toBitmap()), size: img.getSize() };
}
// Exclusive full screen often captures as a black picture.
function isBlack(bgra) {
  let lit = 0, n = 0;
  for (let i = 0; i < bgra.length; i += 4 * 997) { n++; if (bgra[i] > 16 || bgra[i + 1] > 16 || bgra[i + 2] > 16) lit++; }
  return lit < n * 0.01;
}

async function onHotkey() {
  if (busy) return;
  busy = true;
  try {
    const shot = await capture();
    lastDisplay = shot.display;
    if (shot.black) { toast('The screenshot came out black. Set Tarkov to Borderless (Settings > Graphics > Screen mode) and try again.', 'warn'); return; }
    if (config.keepCopies) {
      fs.mkdirSync(copiesDir(), { recursive: true });
      fs.writeFileSync(path.join(copiesDir(), `stash-${new Date().toISOString().replace(/[:.]/g, '-')}.png`), shot.png);
    }
    const page = [...pages].pop(); // the most recently opened page tab
    if (page) { page.send(shot.png); toast('Reading the screenshot…', 'busy'); }
    else {
      waiting.push(shot.png);
      if (waiting.length > MAX_WAITING) waiting.shift();
      toast(`Screenshot kept (${waiting.length} waiting). Open your Stash Advisor page and tick "Overlay app" on the Scan tab to read ${waiting.length > 1 ? 'them' : 'it'}.`, 'warn');
    }
  } catch (e) {
    toast(`Could not take the screenshot: ${e.message}`, 'warn');
  } finally {
    busy = false;
    updateTray();
  }
}

function registerHotkey(key) {
  globalShortcut.unregisterAll();
  try { return globalShortcut.register(key, onHotkey); } catch { return false; }
}

// ---------- the pop-up over the game (never takes focus or clicks) ----------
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
  if (!toastWin || toastWin.isDestroyed()) return;
  const { x, y, width } = (lastDisplay || screen.getPrimaryDisplay()).workArea;
  toastWin.setBounds({ x: x + width - 460, y: y + 20, width: 440, height: 120 });
  toastWin.webContents.send('toast', { text, kind });
  toastWin.showInactive();
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastWin.hide(), kind === 'busy' ? 20000 : kind === 'warn' ? 9000 : 6000);
}

// ---------- settings window ----------
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 520, height: 470, title: 'Tarkov Stash Overlay', autoHideMenuBar: true, resizable: false,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  settingsWin.loadFile(path.join(__dirname, 'settings.html'));
}
ipcMain.handle('settings:get', () => ({ ...config, port: PORT, copiesDir: copiesDir(), startWithWindows: app.getLoginItemSettings().openAtLogin }));
ipcMain.handle('settings:save', (e, next) => {
  if (e.sender !== settingsWin?.webContents) return { error: 'Not allowed.' };
  const origin = originOf(next.siteUrl);
  if (!origin) return { error: 'Enter your site address, starting with https:// (for example https://your-site.netlify.app).' };
  const hotkey = String(next.hotkey || '').trim() || 'F8';
  if (!registerHotkey(hotkey)) { registerHotkey(config.hotkey); return { error: `Could not use "${hotkey}" as a hotkey (taken by another app, or not a valid key). Try F7, F10 or Alt+S.` }; }
  const siteChanged = origin !== originOf(config.siteUrl);
  config = { ...config, siteUrl: String(next.siteUrl).trim(), hotkey, keepCopies: Boolean(next.keepCopies) };
  saveConfig();
  if (!SELFTEST) app.setLoginItemSettings({ openAtLogin: Boolean(next.startWithWindows) });
  if (siteChanged) for (const ws of pages) ws.close(4003, 'Site address changed.');
  updateTray();
  return { ok: true };
});
ipcMain.handle('settings:open-site', () => { const o = originOf(config.siteUrl); if (o) shell.openExternal(config.siteUrl); });

// ---------- tray ----------
function updateTray() {
  if (!tray) return;
  const state = serverError ? `Problem: ${serverError}` : pages.size ? 'Connected to your Stash Advisor page' : 'Waiting for your Stash Advisor page';
  tray.setToolTip(`Tarkov Stash Overlay\n${state}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: state, enabled: false },
    { label: waiting.length ? `${waiting.length} screenshot${waiting.length > 1 ? 's' : ''} waiting` : 'No screenshots waiting', enabled: false },
    { type: 'separator' },
    { label: `Take a screenshot now (${config.hotkey})`, click: () => setTimeout(onHotkey, 400) },
    { label: 'Open Stash Advisor in your browser', enabled: Boolean(originOf(config.siteUrl)), click: () => shell.openExternal(config.siteUrl) },
    { label: 'Open saved screenshots', visible: config.keepCopies, click: () => { fs.mkdirSync(copiesDir(), { recursive: true }); shell.openPath(copiesDir()); } },
    { label: 'Settings…', click: openSettings },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

// ---------- start ----------
app.on('second-instance', openSettings);
app.on('window-all-closed', () => { /* keep running in the tray */ });
app.on('will-quit', () => globalShortcut.unregisterAll());
// Nothing in this app may open other pages inside itself.
app.on('web-contents-created', (e, contents) => {
  contents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  contents.on('will-navigate', ev => ev.preventDefault());
});

app.whenReady().then(async () => {
  if (!primary) return;
  loadConfig();
  makeToast();
  const server = startServer();
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.on('click', () => tray.popUpContextMenu());
  updateTray();
  const hotkeyOk = registerHotkey(config.hotkey);
  if (SELFTEST) return selfTest(server, hotkeyOk);
  if (!originOf(config.siteUrl)) openSettings();
  else toast(hotkeyOk ? `Ready. Press ${config.hotkey} in your stash to read it.` : `Could not use ${config.hotkey} as the hotkey. Pick another in Settings (tray icon).`, hotkeyOk ? 'ok' : 'warn');
});

// TSA_SELFTEST=<file.json>: take one screenshot, wait for a page to answer if TSA_SELFTEST_WAIT is set,
// write what happened to the file, and quit. Used to check a build without pressing keys.
async function selfTest(server, hotkeyOk) {
  const out = { hotkeyOk, port: PORT };
  try {
    await new Promise(r => server.listening ? r() : server.once('listening', r));
    out.listening = true;
    const wait = Number(process.env.TSA_SELFTEST_WAIT || 0);
    const t0 = Date.now();
    while (wait && !pages.size && Date.now() - t0 < wait) await new Promise(r => setTimeout(r, 200));
    out.pageConnected = pages.size > 0;
    const shot = await capture();
    out.capture = { width: shot.size.width, height: shot.size.height, bytes: shot.png.length, black: shot.black };
    if (process.env.TSA_SELFTEST_PNG) {
      // send a given picture instead of the real screen (so tests don't depend on what is on screen)
      const png = fs.readFileSync(process.env.TSA_SELFTEST_PNG);
      const page = [...pages].pop();
      if (page) {
        const result = new Promise(r => page.once('message', d => r(JSON.parse(String(d)))));
        page.send(png);
        out.result = await Promise.race([result, new Promise(r => setTimeout(() => r('timeout'), 60000))]);
      }
    }
    toast('Self-test: this is how results look over the game.', 'ok');
    await new Promise(r => setTimeout(r, 1500));
  } catch (e) { out.error = e.message; }
  fs.writeFileSync(SELFTEST, JSON.stringify(out, null, 2));
  app.quit();
}
