import {
  CATEGORY_FILTERS, DEFAULT_SETTINGS, buildNeeds, buildMatcher, decide, priceInfo, slots, isCurrency, totalNeeded,
  dogtagItems, rowCount, mergeShots, shotTotal, whereKey, pendingForInventory, invAdd, invSet, inventoryDiff, callDiffers, hideoutPlan, questPlan, useForHideout, useForQuest, GROUPINGS, groupQuests,
} from './logic.js';
import { initMaps } from './maps.js';
import { boot as bootAccount, changed as syncChanged, initAccount } from './account.js';
import { linkOverlay, overlayWanted, setOverlayWanted } from './overlaylink.js';
import { readPicture, tileCrop, markSeen, learnedCount, forgetLearned, setLearnListener } from './picreader.js';

// Signed in with Google? Bring this browser up to date with the account before reading storage.
await bootAccount();

// Prices, quests and hideout data come from this site's own /api/data function, which gets them from
// tarkov.dev (or its backup files) and keeps the last good copy for when tarkov.dev is down.
const CACHE_MINUTES = 15;
const CACHE_NAME = 'tsa-v2';
const PAGE = 100;

// ---------- state ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => (n == null || Number.isNaN(n) ? '-' : Math.round(n).toLocaleString('en-US'));
const rub = n => (n == null ? '-' : `₽${fmt(n)}`);

const state = {
  settings: loadSettings(),
  data: null,
  byId: new Map(),
  byName: new Map(),
  match: null,
  needs: new Map(),
  scanRows: [],
  images: [], // { id, file, url, done }
  picShots: [], // tiles found by the picture reader, per screenshot, to spot overlapping screenshots
  inv: {},
  invFilter: 'all',
  invView: 'items',
  undo: null,
  groupBy: loadGroupBy(),
  folded: { quests: new Map(), inv: new Map() }, // group key -> true (folded) / false (open), set by the user
  priceFilter: 'all',
  priceShown: PAGE,
  loadedAt: null,
};

function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('tsa-settings') || '{}') }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
function loadGroupBy() {
  const def = { quests: 'trader', inv: 'progress' };
  try { return { ...def, ...JSON.parse(localStorage.getItem('tsa-groupby') || '{}') }; } catch { return def; }
}
function saveSettings() {
  try { localStorage.setItem('tsa-settings', JSON.stringify(state.settings)); } catch { /* storage blocked */ }
  syncChanged();
  sendProfile();
}

function setStatus(text, err = false) {
  const el = $('#status');
  el.innerHTML = text;
  el.classList.toggle('err', err);
}

// ---------- data ----------
// Returns { snap, stale, problem }. snap = { savedAt, source, data }.
// Uses this browser's copy if it is under 15 minutes old. If the site can't supply data at all,
// falls back to this browser's last copy, however old, rather than showing nothing.
async function fetchData(gameMode, force = false) {
  const cacheKey = `/api/data/${gameMode}`;
  let cache = null;
  try { cache = await caches.open(CACHE_NAME); } catch { /* no Cache API */ }
  const readCache = async () => {
    try { const hit = await cache?.match(cacheKey); return hit ? await hit.json() : null; } catch { return null; }
  };
  if (!force) {
    const mine = await readCache();
    if (mine?.data?.items?.length && Date.now() - mine.fetchedAt < CACHE_MINUTES * 60000) return { snap: mine, stale: mine.stale, problem: mine.problem };
  }
  try {
    const res = await fetch(cacheKey, { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Server returned ${res.status}`);
    if (!body.data?.items?.length) throw new Error('No item data returned');
    const entry = { ...body, fetchedAt: Date.now() };
    await cache?.put(cacheKey, new Response(JSON.stringify(entry), { headers: { 'Content-Type': 'application/json' } })).catch(() => {});
    return { snap: body, stale: body.stale, problem: body.problem };
  } catch (e) {
    const mine = await readCache();
    if (mine?.data?.items?.length) return { snap: mine, stale: true, problem: e.message };
    throw e;
  }
}

function ago(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 2) return 'just now';
  if (min < 90) return `${min} minutes ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}

async function loadData(force = false) {
  setStatus('<span class="spinner"></span>Loading prices…');
  try {
    const { snap, stale, problem } = await fetchData(state.settings.gameMode, force);
    const d = snap.data;
    state.inv = loadInventory();
    const at = snap.savedAt;
    d.items = d.items.filter(i => i && i.name);
    state.data = d;
    state.loadedAt = at;
    state.byId = new Map(d.items.map(i => [i.id, i]));
    state.byName = new Map(d.items.map(i => [i.name.toLowerCase(), i]));
    // Many dog tag versions share a name; typing "Dogtag BEAR" should give the standard one.
    const tags = dogtagItems(d.items);
    if (tags.bear) state.byName.set('dogtag bear', tags.bear);
    if (tags.usec) state.byName.set('dogtag usec', tags.usec);
    state.match = buildMatcher(d.items);
    recomputeNeeds();
    fillDatalist();
    renderStations();
    renderTraderFilter();
    const mode = state.settings.gameMode === 'pve' ? 'PvE' : 'PvP';
    const when = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (stale) {
      setStatus(`${mode} · ${fmt(d.items.length)} items<br>tarkov.dev is down: using prices from ${esc(ago(at))} <button class="linkbtn" id="retry">Retry</button>`, true);
      $('#retry')?.addEventListener('click', () => loadData(true));
    } else {
      setStatus(`${mode} · ${fmt(d.items.length)} items · ${fmt(d.tasks.length)} quests<br>prices from ${when}`);
    }
    const via = snap.source === 'backup' ? ' (from tarkov.dev\'s backup files; the main API was down)' : '';
    $('#dataInfo').textContent = `Prices saved ${new Date(at).toLocaleString()}${via}.${stale ? ` Could not refresh: ${problem || 'unknown error'}.` : ''} This page re-checks every ${CACHE_MINUTES} minutes.`;
    renderAll();
    updateAnalyze();
    if (pendingImages().length && $('#scanMsg').dataset.waiting) showMsg('');
    // Overlay captures taken before prices loaded are read now.
    if (overlay && pendingImages().length && !scanning) analyzeAll().then(sum => sum && overlayNotify(sum));
  } catch (e) {
    setStatus(`Could not load prices: ${esc(e.message)} <button class="linkbtn" id="retry">Retry</button>`, true);
    $('#retry')?.addEventListener('click', () => loadData(true));
    updateAnalyze();
    if (pendingImages().length) waitingMsg();
  }
}

// The scan needs the item list to turn the labels it reads into real items, so it waits for prices.
function waitingMsg() {
  showMsg('Screenshot ready. Analyze turns on once prices have loaded (see the top right); it needs the item list to match what it reads.', true);
  $('#scanMsg').dataset.waiting = '1';
}

function recomputeNeeds() {
  if (!state.data) return;
  state.needs = buildNeeds(state.data, state.settings);
}

function fillDatalist() {
  const names = [...new Set(state.data.items
    .filter(i => !(i.types || []).includes('preset'))
    .map(i => i.name))]
    .map(n => `<option value="${esc(n)}">`).join('');
  $('#itemNames').innerHTML = names;
}

const verdictFor = (item, count, extra) => decide(item, count, state.settings, state.data.fleaMarket, state.needs, extra);

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(b => { b.classList.toggle('active', b === btn); b.setAttribute('aria-selected', b === btn); });
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
}));

function renderAll() {
  renderScan();
  renderInventory();
  renderPrices();
  renderQuests();
  mapsTab?.refresh();
}

// Created after the page's elements exist; the info panel fills in once data has loaded.
let mapsTab = null;
try {
  mapsTab = initMaps({ getData: () => state.data, getLevel: () => state.settings.level });
} catch (e) {
  console.error('Maps tab failed to start', e);
}

// ---------- scan ----------
const drop = $('#drop');
$('#pick').addEventListener('click', e => { e.preventDefault(); $('#file').click(); });
$('#file').addEventListener('change', e => addImages([...e.target.files]));
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', e => {
  e.preventDefault(); drop.classList.remove('over');
  addImages([...e.dataTransfer.files]);
});
document.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.some(f => f.type.startsWith('image/'))) { addImages(files); document.querySelector('[data-tab=scan]').click(); }
});
$('#addShots').addEventListener('click', () => $('#file').click());

// Which reader: the free picture match (default) or the AI reader.
let reader = 'picture';
try { reader = localStorage.getItem('tsa-reader') === 'ai' ? 'ai' : 'picture'; } catch { /* storage blocked */ }
$('#reader').value = reader;
$('#reader').addEventListener('change', e => {
  reader = e.target.value;
  try { localStorage.setItem('tsa-reader', reader); } catch { /* storage blocked */ }
  for (const im of state.images) if (im.failed) im.failed = false;
  renderShots();
  renderLearned();
});

// The picture reader learns the game's letters from items it is sure of (saved in this browser).
function renderLearned() {
  const n = learnedCount(), el = $('#learned');
  el.hidden = reader !== 'picture' || !n;
  el.innerHTML = n ? `Learned ${n} letter examples from your screenshots · <button class="linkbtn" id="forgetLearned" title="Go back to the built-in letters">forget</button>` : '';
}
$('#learned').addEventListener('click', e => {
  if (e.target.id !== 'forgetLearned' || !confirm('Forget the letters learned from your screenshots? The reader goes back to its built-in letters.')) return;
  forgetLearned();
  renderLearned();
  syncChanged();
});
setLearnListener(() => { renderLearned(); syncChanged(); });
renderLearned();

const MAX_SHOTS = 30; // more than 20 in a minute hits the scan limit; the page waits and carries on
const pendingImages = () => state.images.filter(i => !i.done);

function addImages(files) {
  const imgs = files.filter(f => /^image\/(png|jpeg|webp)$/.test(f.type));
  if (!imgs.length) return;
  const room = MAX_SHOTS - pendingImages().length;
  for (const file of imgs.slice(0, Math.max(0, room))) {
    state.images.push({ id: crypto.randomUUID?.() || String(Math.random()), file, url: URL.createObjectURL(file), done: false });
  }
  $('#file').value = '';
  renderShots();
  if (imgs.length > room) showMsg(`Only ${MAX_SHOTS} screenshots can wait to be read at once. Analyze these first, then add the rest.`, true);
  else if (!state.data) waitingMsg();
}

function removeImage(id) {
  const img = state.images.find(i => i.id === id);
  if (img) URL.revokeObjectURL(img.url);
  state.images = state.images.filter(i => i.id !== id);
  renderShots();
}

function renderShots() {
  const has = state.images.length > 0;
  $('#dropInner').hidden = has;
  $('#shots').hidden = !has;
  $('#addShots').hidden = !has;
  $('#clearScan').hidden = !has && !state.scanRows.length;
  $('#shots').innerHTML = state.images.map((im, n) => `<figure class="shot${im.done ? ' done' : ''}" data-id="${esc(im.id)}">
      <img src="${esc(im.url)}" alt="Screenshot ${n + 1}">
      <figcaption>${im.done ? 'Read' : im.busy ? 'Reading…' : im.failed ? 'Failed' : `#${n + 1}`}</figcaption>
      ${im.busy ? '' : '<button class="x" title="Remove" aria-label="Remove screenshot">×</button>'}
    </figure>`).join('');
  updateAnalyze();
}
$('#shots').addEventListener('click', e => {
  if (!e.target.classList.contains('x')) return;
  e.stopPropagation();
  removeImage(e.target.closest('.shot').dataset.id);
});

let scanning = false;
function updateAnalyze() {
  const n = pendingImages().length;
  const btn = $('#analyze');
  btn.disabled = scanning || !n || !state.data;
  btn.textContent = n > 1 ? `Analyze ${n} screenshots` : 'Analyze screenshot';
}

$('#clearScan').addEventListener('click', () => {
  state.images.forEach(i => URL.revokeObjectURL(i.url));
  state.images = [];
  state.scanRows = [];
  state.picShots = [];
  $('#file').value = '';
  showMsg('');
  renderShots();
  renderScan();
});

async function shrink(file, maxW = 2560) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxW / bmp.width);
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

function showMsg(text, err = false) {
  const el = $('#scanMsg');
  delete el.dataset.waiting;
  el.hidden = !text;
  el.innerHTML = text;
  el.classList.toggle('err', err);
}

const PASS_KEY = 'tsa-passcode';
function getPasscode() {
  try { return localStorage.getItem(PASS_KEY) || ''; } catch { return ''; }
}
function setPasscode(v) {
  try { v ? localStorage.setItem(PASS_KEY, v) : localStorage.removeItem(PASS_KEY); } catch { /* storage blocked */ }
}

async function postScan(image) {
  const send = () => fetch('/api/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-scan-passcode': getPasscode() },
    body: JSON.stringify({ image, mimeType: 'image/jpeg' }),
  });
  let res = await send();
  let body = await res.json().catch(() => ({}));
  if (res.status === 401 && body.needPasscode) {
    const had = getPasscode();
    const entered = window.prompt(had ? 'That passcode did not work. Enter the scan passcode:' : 'Enter the scan passcode (ask whoever sent you this link):', '');
    if (!entered) throw new Error(body.error || 'A passcode is needed to scan.');
    setPasscode(entered.trim());
    res = await send();
    body = await res.json().catch(() => ({}));
    if (res.status === 401) setPasscode('');
  }
  if (!res.ok) throw Object.assign(new Error(body.error || `Scan failed (${res.status})`), { status: res.status });
  return body;
}

// Netlify allows 20 scans a minute and Gemini's free tier has its own per-minute limit.
// When either says "slow down", wait with a countdown and try the same screenshot again.
async function postScanPaced(image, label) {
  for (let attempt = 0; ; attempt++) {
    try { return await postScan(image); } catch (e) {
      if (e.status !== 429 || attempt >= 3) throw e;
      for (let left = 60; left > 0; left--) {
        showMsg(`<span class="spinner"></span>Hit the per-minute scan limit. Carrying on with ${label} in ${left} s…`);
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  }
}

$('#analyze').addEventListener('click', () => analyzeAll());

// Reads every waiting screenshot. Returns a short summary (the overlay app shows it as a toast).
async function analyzeAll() {
  const todo = pendingImages();
  if (!todo.length || !state.data || scanning) return null;
  scanning = true;
  updateAnalyze();
  let found = 0;
  const failed = [];
  for (const [n, im] of todo.entries()) {
    im.busy = true; im.failed = false;
    renderShots();
    const which = todo.length > 1 ? `${n + 1} of ${todo.length}` : '';
    try {
      if (reader === 'picture') {
        showMsg(`<span class="spinner"></span>Reading screenshot ${which}…${picLoaded ? '' : ' The first time, the page loads pictures of every item (about 6 MB).'}`);
        const res = await readPicture(im.file);
        picLoaded = true;
        if (!res.grid || !res.tiles.length) throw new Error('no stash grid found. The picture reader needs the stash or Item Search view; for gear screens and container windows, switch Reader to the AI reader.');
        found += addPictureTiles(res, im.id);
      } else {
        showMsg(`<span class="spinner"></span>Reading screenshot ${which}… this takes 5 to 20 seconds${todo.length > 1 ? ' each' : ''}.`);
        const body = await postScanPaced(await shrink(im.file), `screenshot ${n + 1} of ${todo.length}`);
        addScanned(body.items || [], im.id);
        found += (body.items || []).length;
      }
      im.done = true;
    } catch (e) {
      im.failed = true;
      failed.push(`#${state.images.indexOf(im) + 1}: ${e.message}`);
      if (/passcode/i.test(e.message)) { im.busy = false; break; }
    }
    im.busy = false;
    renderShots();
  }
  scanning = false;
  renderShots();
  renderScan();
  const unmatched = state.scanRows.filter(r => !r.item).length;
  const toCheck = state.scanRows.filter(r => r.unsure).length;
  const parts = [];
  if (reader === 'picture' && (found || !failed.length)) parts.push(`Found ${found} items.${toCheck ? ` ${toCheck} row${toCheck > 1 ? 's need' : ' needs'} a quick check (marked "Check").` : ''}${unmatched ? ` ${unmatched} could not be matched.` : ''}`);
  else if (found || !failed.length) parts.push(`Found ${found} item labels.${unmatched ? ` ${unmatched} could not be matched: fix them below or remove them.` : ''} Check the counts; the AI can misread stacks.`);
  if (failed.length) parts.push(`Could not read ${failed.length} screenshot${failed.length > 1 ? 's' : ''} (press Analyze to retry): ${esc(failed.join(' · '))}`);
  showMsg(parts.join('<br>'), failed.length > 0);
  const text = new DOMParser().parseFromString(parts.join(' '), 'text/html').body.textContent;
  return { found, toCheck, unmatched, failed: failed.length, text };
}

let picLoaded = false;

// The Windows overlay app (tarkov-stash-overlay): press its hotkey in game and the screenshot comes
// straight to this page (over a connection that stays on this computer), is read at once, and a
// one-line summary goes back to show on top of the game.
// var, not let: saving settings can run before this line and must see "no overlay yet"
var overlay = null, overlayChain = Promise.resolve(), profileTimer = null;
// The overlay app answers keep / sell by itself (F7 / F8), using your level, quests, hideout and inventory from here.
function sendProfile() {
  clearTimeout(profileTimer);
  profileTimer = setTimeout(() => overlay?.send({ type: 'profile', settings: state.settings, inv: state.inv }), 300);
}
const overlayNotify = sum => overlay?.send({ type: 'result', ...sum });
function onOverlayCapture(data) {
  addImages([new File([data], `capture-${new Date().toISOString().replace(/[:.]/g, '-')}.png`, { type: 'image/png' })]);
  if (!state.data) { overlayNotify({ text: 'Screenshot kept. Prices are still loading: it is read as soon as they are in.', failed: 0 }); return; }
  overlayChain = overlayChain.then(async () => {
    while (scanning) await new Promise(r => setTimeout(r, 300));
    const sum = await analyzeAll();
    if (sum) overlayNotify(sum);
  }).catch(e => overlayNotify({ text: `Could not read it: ${e.message}`, failed: 1 }));
}
function overlayStatus(s, hello) {
  const key = hello?.help ? ` (${hello.help})` : hello?.hotkey ? ` (${hello.hotkey} takes a screenshot)` : '';
  $('#overlayState').textContent = { connecting: 'looking for the app…', connected: `connected${key}`, off: 'app not running', refused: 'the app is set up for a different site address', stopped: '' }[s] ?? '';
  $('#overlayLink').classList.toggle('on', s === 'connected');
  if (s === 'connected') sendProfile();
}
function setOverlay(on) {
  setOverlayWanted(on);
  $('#overlayOn').checked = on;
  overlay?.stop();
  overlay = on ? linkOverlay({ onCapture: onOverlayCapture, onStatus: overlayStatus }) : null;
}
$('#overlayOn').addEventListener('change', e => setOverlay(e.target.checked));
if (overlayWanted()) setOverlay(true);

// Picture reader results -> rows. Each tile is one item (or one stack). Tiles already seen in an
// earlier, overlapping screenshot are skipped.
function addPictureTiles(res, shotId) {
  const tiles = markSeen(res.tiles, state.picShots.map(s => s.tiles));
  state.picShots.push({ id: shotId, tiles });
  const tags = dogtagItems(state.data.items);
  const resolve = (canon, text) => {
    if (canon.startsWith('tag:')) {
      const name = canon.slice(4).toLowerCase();
      return name === 'dogtag bear' ? tags.bear : name === 'dogtag usec' ? tags.usec : state.byName.get(name) || null;
    }
    return state.byId.get(canon) || null;
  };
  let n = 0;
  for (const t of tiles) {
    if (t.seen) continue;
    n++;
    const item = resolve(t.canon, t.text);
    const alts = t.alts.map(x => resolve(x.canon, x.text)).filter(x => x && x.id !== item?.id);
    // Only ask when it matters: two look-alikes that get the same keep / sell call are not worth a check.
    const unsure = !item || (!t.sure && (!alts.length || callDiffers([item, ...alts], t.count || 1, state.settings, state.data.fleaMarket, state.needs)));
    // Prestige BEAR and USEC tags look the same: each one gets its own row (its picture shows the nickname).
    const solo = unsure && t.canon.startsWith('tag:');
    addRow({ solo,
      label: t.text, guess: '', shots: { [shotId]: { [`pic ${shotId}`]: t.count || 1 } }, fir: t.fir, item, score: t.score,
      how: 'picture', pic: true, unsure, alts, crop: tileCrop(res.bitmap, res.grid, t), levels: t.level != null ? [t.level] : [],
      cut: t.cut,
    });
  }
  renderScan();
  return n;
}

function addScanned(list, shotId) {
  for (const x of list) {
    const m = state.match(x.label, x.guess, { dogtag: x.dogtag });
    addRow({ label: x.label, guess: x.guess, shots: { [shotId]: { [whereKey(x.where)]: x.count } }, fir: x.fir, item: m.item, score: m.score, how: m.how });
  }
  renderScan();
}

// Same item seen again (another screenshot, or typed in): one row, with a count per screenshot.
function addRow(row) {
  const same = row.item && !row.solo && state.scanRows.find(r => !r.solo && r.item?.id === row.item.id && (!row.pic || (!!r.fir === !!row.fir && !!r.unsure === !!row.unsure)));
  if (same) {
    same.shots = mergeShots(same.shots, row.shots);
    same.fir = same.fir || row.fir;
    same.manual = null;
    if (row.levels?.length) same.levels = [...(same.levels || []), ...row.levels];
    if (row.alts?.length) same.alts = [...new Map([...(same.alts || []), ...row.alts].map(x => [x.id, x])).values()];
    same.cut = same.cut || row.cut;
    same.crop ||= row.crop;
  } else {
    state.scanRows.push({ id: crypto.randomUUID?.() || String(Math.random()), manual: null, added: 0, ...row });
  }
  syncCounts();
}

// On by default: gear-screen screenshots almost always show the stash panel or a window again.
let overlap = true;
try { overlap = localStorage.getItem('tsa-overlap') !== '0'; } catch { /* storage blocked */ }
$('#overlap').checked = overlap;
$('#overlap').addEventListener('change', e => {
  overlap = e.target.checked;
  try { localStorage.setItem('tsa-overlap', overlap ? '1' : '0'); } catch { /* storage blocked */ }
  syncChanged();
  syncCounts();
  renderScan();
});
function syncCounts() {
  for (const r of state.scanRows) r.count = rowCount(r, overlap);
}
// "#2 ×1, #3 ×1": which screenshots a row came from, when it came from more than one.
function shotBreakdown(r) {
  const keys = Object.keys(r.shots || {}).filter(k => k !== 'manual');
  if (keys.length < 2) return '';
  const parts = keys.map(k => { const i = state.images.findIndex(im => im.id === k); return `#${i < 0 ? '?' : i + 1} ×${shotTotal(r.shots[k])}`; });
  return overlap
    ? ` · in ${keys.length} screenshots (${parts.join(', ')}), each window counted once`
    : ` · <span class="warn">in ${keys.length} screenshots (${parts.join(', ')}), added together. Same tiles? Tick "My screenshots overlap".</span>`;
}

$('#manualForm').addEventListener('submit', e => {
  e.preventDefault();
  if (!state.data) return;
  const name = $('#manualItem').value.trim();
  const count = Math.max(1, parseInt($('#manualCount').value, 10) || 1);
  if (!name) return;
  const exact = state.byName.get(name.toLowerCase());
  const m = exact ? { item: exact, score: 1, how: 'manual' } : state.match(name, name);
  addRow({ label: name, guess: '', shots: { manual: count }, fir: false, item: m.item, score: m.score, how: m.item ? 'manual' : 'none' });
  $('#manualItem').value = '';
  $('#manualCount').value = 1;
  renderScan();
});

const ORDER = { KEEP: 0, KEEP_SOME: 1, SELL_FLEA: 2, SELL_TRADER: 3, NO_VALUE: 4 };

function renderScan() {
  $('#replaceDiff').hidden = true; // the scan changed: the replace preview is out of date
  const box = $('#results');
  const sum = $('#summary');
  $('#toInv').hidden = !state.scanRows.some(r => r.item) || !state.data;
  const pending = state.scanRows.filter(r => r.item && pendingForInventory(r) !== 0).length;
  const anyAdded = state.scanRows.some(r => r.added);
  $('#invAddScan').disabled = !pending;
  $('#invAddScan').textContent = !pending ? 'All added to my inventory' : anyAdded ? `Add the ${pending} new or changed item${pending > 1 ? 's' : ''}` : 'Add these to my inventory';
  $('#overlapBox').hidden = state.images.filter(i => i.done).length < 2 || !state.scanRows.some(r => !r.pic);
  if (!state.scanRows.length || !state.data) { box.innerHTML = ''; sum.hidden = true; return; }
  const rows = state.scanRows.map(r => ({ r, v: r.item ? verdictFor(r.item, r.count, { fir: r.fir }) : null }));
  rows.sort((a, b) => (a.v ? ORDER[a.v.verdict] ?? 5 : -1) - (b.v ? ORDER[b.v.verdict] ?? 5 : -1) || (b.v?.value || 0) - (a.v?.value || 0));

  let sellTotal = 0, fleaN = 0, traderN = 0, keepN = 0;
  for (const { r, v } of rows) {
    if (!v || isCurrency(r.item)) continue;
    sellTotal += v.value || 0;
    if (v.verdict === 'SELL_FLEA') fleaN++;
    if (v.verdict === 'SELL_TRADER') traderN++;
    if (v.verdict === 'KEEP' || v.verdict === 'KEEP_SOME') keepN++;
  }
  sum.hidden = false;
  sum.innerHTML = `
    <div class="stat"><b>${rub(sellTotal)}</b><span>If you sell everything marked sell</span></div>
    <div class="stat"><b>${keepN}</b><span>Keep for quests / hideout</span></div>
    <div class="stat"><b>${fleaN}</b><span>Sell on flea</span></div>
    <div class="stat"><b>${traderN}</b><span>Sell to traders</span></div>`;

  const soloTags = state.scanRows.filter(r => r.solo && r.unsure).length;
  const bulk = soloTags > 1 ? `<div class="bulk checkme"><b>${soloTags} prestige dog tags</b> look the same for BEAR and USEC.
      <button class="btn small" type="button" data-bulk="bear">All are BEAR</button>
      <button class="btn small" type="button" data-bulk="usec">All are USEC</button> or set each one below.</div>` : '';
  box.innerHTML = bulk + rows.map(({ r, v }) => {
    if (!r.item) {
      return `<div class="res unmatched" data-id="${esc(r.id)}">
        <div class="ico"></div>
        <div><h3>Unknown: "${esc(r.label)}"</h3>
          <div class="read">Could not match this label to an item. Type the right name:</div>
          <div class="ctl"><input list="itemNames" class="fix" placeholder="Item name…" aria-label="Correct item"><input type="number" class="cnt" min="1" value="${r.count}" aria-label="Count"></div>
        </div>
        <div class="right"><span class="badge b-UNKNOWN">Unmatched</span><button class="x" title="Remove" aria-label="Remove">×</button></div>
      </div>`;
    }
    const it = r.item;
    const p = v.price;
    const priceLine = p.fleaNet
      ? `Flea net ${rub(p.fleaNet)} · ${p.trader ? `${esc(p.trader.name)} ${rub(p.trader.price)}` : 'no trader'}`
      : `${p.trader ? `${esc(p.trader.name)} ${rub(p.trader.price)}` : 'No buyer'}`;
    const lowConf = r.how === 'fuzzy' ? ` · <span class="down">fuzzy match ${Math.round(r.score * 100)}%, check it</span>`
      : r.how === 'guess' ? ` · <span class="down">the tile text did not match this item, the AI guessed it: check it</span>` : '';
    const readAs = r.pic ? `Matched by picture${r.label ? ` and label "${esc(r.label)}"` : ''}` : `Read as "${esc(r.label)}"`;
    const levels = r.levels?.length ? ` · level${r.levels.length > 1 ? 's' : ''} ${r.levels.slice().sort((x, y) => y - x).join(', ')}` : '';
    const check = r.unsure ? `<div class="checkme"><b>Check:</b> ${r.cut ? 'partly outside the screenshot. ' : ''}is this right?
        <button class="btn small ok" type="button">Yes</button>
        ${(r.alts || []).map(x => `<button class="btn small pick" type="button" data-pick="${esc(x.id)}">No, it's ${esc(x.name)}</button>`).join(' ')}</div>` : '';
    return `<div class="res${r.unsure ? ' unsure' : ''}" data-id="${esc(r.id)}">
      <div class="icos">${r.crop ? `<img class="ico crop" src="${esc(r.crop)}" alt="" title="From your screenshot">` : ''}<img class="ico" src="${esc(it.iconLink)}" alt="" loading="lazy"></div>
      <div>
        <h3>${esc(it.name)}</h3>
        ${check}
        <div class="read">${readAs}${r.fir ? ' · FIR' : ''}${levels}${lowConf} · ${slots(it)} slot${slots(it) > 1 ? 's' : ''} · ${priceLine}${r.added ? ` · <span class="up">${r.added === r.count ? 'in your inventory' : `${r.added} in your inventory`}</span>` : ''}${shotBreakdown(r)}</div>
        <ul>${v.reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        <div class="ctl">
          <label class="check">Qty <input type="number" class="cnt" min="1" value="${r.count}"></label>
          <input list="itemNames" class="fix" placeholder="Wrong item? Type the right one" aria-label="Correct item">
        </div>
      </div>
      <div class="right">
        <span class="badge b-${v.verdict}">${esc(v.label)}</span>
        <span class="val">${v.value ? rub(v.value) : ''}</span>
        <button class="x" title="Remove" aria-label="Remove">×</button>
      </div>
    </div>`;
  }).join('');
}

$('#results').addEventListener('change', e => {
  const card = e.target.closest('.res');
  if (!card) return;
  const row = state.scanRows.find(r => r.id === card.dataset.id);
  if (!row) return;
  if (e.target.classList.contains('cnt')) { row.manual = Math.max(1, parseInt(e.target.value, 10) || 1); syncCounts(); }
  if (e.target.classList.contains('fix')) {
    const it = state.byName.get(e.target.value.trim().toLowerCase());
    if (!it) return;
    // If that item is already in the list, fold this row into it instead of showing it twice.
    const other = state.scanRows.find(r => r !== row && r.item?.id === it.id);
    if (other) {
      const typed = other.manual != null || row.manual != null;
      const total = other.count + row.count;
      other.shots = mergeShots(other.shots, row.shots);
      other.manual = typed ? total : null;
      other.added = (other.added || 0) + (row.added || 0);
      other.fir = other.fir || row.fir;
      state.scanRows = state.scanRows.filter(r => r !== row);
      syncCounts();
    } else {
      row.item = it; row.score = 1; row.how = 'manual'; row.unsure = false;
    }
  }
  renderScan();
});

// "Check" rows from the picture reader: confirm, or pick the other likely item.
function settle(row, item) {
  row.item = item; row.unsure = false; row.alts = []; row.solo = false;
  const other = state.scanRows.find(r => r !== row && r.item?.id === item.id && !r.unsure && (!row.pic || !!r.fir === !!row.fir));
  if (other) {
    const typed = other.manual != null || row.manual != null;
    const total = other.count + row.count;
    other.shots = mergeShots(other.shots, row.shots);
    other.manual = typed ? total : null;
    other.added = (other.added || 0) + (row.added || 0);
    other.levels = [...(other.levels || []), ...(row.levels || [])];
    state.scanRows = state.scanRows.filter(r => r !== row);
  }
  syncCounts();
  renderScan();
}
$('#results').addEventListener('click', e => {
  const bulk = e.target.closest('[data-bulk]');
  if (bulk) {
    const tag = dogtagItems(state.data.items)[bulk.dataset.bulk];
    if (tag) for (const r of state.scanRows.filter(x => x.solo && x.unsure)) settle(r, tag);
    return;
  }
  const btn = e.target.closest('.ok, .pick');
  if (!btn) return;
  const row = state.scanRows.find(r => r.id === btn.closest('.res').dataset.id);
  if (!row) return;
  const item = btn.classList.contains('pick') ? state.byId.get(btn.dataset.pick) : row.item;
  if (item) settle(row, item);
});
$('#results').addEventListener('click', e => {
  if (!e.target.classList.contains('x')) return;
  const card = e.target.closest('.res');
  state.scanRows = state.scanRows.filter(r => r.id !== card.dataset.id);
  renderScan();
});

// ---------- quest cards and groups (Quest items tab and Inventory) ----------
const mapName = id => state.data?.maps?.find(m => m.id === id)?.name || null;

function questCard(p, { doneBox }) {
  const missing = p.parts.length - p.met;
  const status = p.done ? '<span class="badge b-done">Done</span>'
    : p.ready ? '<span class="badge b-SELL_FLEA">Ready to hand in</span>'
      : p.progress > 0 ? `<span class="badge b-KEEP">${Math.round(p.progress * 100)}% · ${missing} to go</span>`
        : '<span class="badge b-none">Not started</span>';
  const where = p.mapId && mapName(p.mapId);
  const items = p.parts.map(x => {
    const others = x.ids.length - 1;
    const name = esc(itemName(x.show)) + (others ? ` <small>or ${others} other${others > 1 ? 's' : ''}</small>` : '');
    return `<div class="qitem">${itemIcon(x.show)}<span>${name}</span>${need(x.have, x.need)}${x.fir ? '<span class="tag fir" title="Must be Found in Raid">FIR</span>' : ''}${x.plant ? '<span class="tag" title="Placed on the map, not handed to the trader">plant</span>' : ''}${x.dogTagLevel ? `<span class="tag" title="Dog tags must be from players of this level or higher">tag Lv ${x.dogTagLevel}+</span>` : ''}</div>`;
  }).join('');
  return `<div class="plan${p.ready && !p.done ? ' ready' : ''}${p.done ? ' done' : ''}">
    <header>
      ${doneBox ? `<label class="check donebox" title="Mark this quest finished"><input type="checkbox" class="qdone" data-id="${esc(p.id)}"${p.done ? ' checked' : ''}> Done</label>` : ''}
      <h3>${p.wikiLink ? `<a href="${esc(p.wikiLink)}" target="_blank" rel="noopener">${esc(p.name)}</a>` : esc(p.name)}</h3>
      ${status}
      ${p.ready && !p.done ? `<button class="btn primary sm" data-handin="${esc(p.id)}" title="Mark done and take the items out of your inventory">Hand in</button>` : ''}
    </header>
    <div class="meta">
      <span class="tag">${esc(p.trader || '')}</span>
      ${where ? `<span class="tag">${esc(where)}</span>` : ''}
      ${p.minPlayerLevel ? `<span class="tag ${p.levelOk ? '' : 'unmet'}" title="${p.levelOk ? 'Your level is high enough' : 'Your PMC level is too low'}">Lv ${p.minPlayerLevel}</span>` : ''}
      ${p.kappa ? '<span class="tag kappa">Kappa</span>' : ''}
      ${p.factionName && p.factionName !== 'Any' ? `<span class="tag">${esc(p.factionName)}</span>` : ''}
    </div>
    ${p.done ? '' : `<div class="bar"><i style="width:${Math.round(p.progress * 100)}%"></i></div>`}
    <div class="qitems">${items}</div>
  </div>`;
}

function renderGroupBar(list) {
  const el = list === 'quests' ? $('#questGroupBy') : $('#invGroupBy');
  const cur = state.groupBy[list];
  el.innerHTML = `<span class="gb-label">Group by</span>` + GROUPINGS.map(g => `<button class="chip${g.key === cur ? ' on' : ''}" data-group="${g.key}">${esc(g.label)}</button>`).join('');
}

function renderGroups(el, plans, list, opts) {
  renderGroupBar(list);
  const by = state.groupBy[list];
  const groups = groupQuests(plans, by, mapName);
  const userSet = state.folded[list];
  // Unless the user opened or folded a group: fold "nothing yet" and "completed", and fold every
  // group when the list is long, so the headings fit on screen.
  const foldByDefault = g => (by === 'progress' ? g.key === 'none' || g.key === 'done' : groups.length > 1 && plans.length > 30);
  const isFolded = g => (userSet.has(g.key) ? userSet.get(g.key) : foldByDefault(g));
  el.innerHTML = groups.map(g => {
    const ready = g.plans.filter(p => p.ready && !p.done).length;
    return `<details class="group" data-key="${esc(g.key)}"${isFolded(g) ? '' : ' open'}>
      <summary><span class="g-name">${esc(g.label)}</span><span class="g-count">${g.plans.length} quest${g.plans.length > 1 ? 's' : ''}${ready ? ` · <b>${ready} ready</b>` : ''}</span></summary>
      <div class="plan-list">${g.plans.map(p => questCard(p, opts)).join('')}</div>
    </details>`;
  }).join('') || '<div class="empty">No quests match.</div>';
}

document.querySelectorAll('.groupby').forEach(bar => bar.addEventListener('click', e => {
  const b = e.target.closest('[data-group]');
  if (!b) return;
  const list = bar.dataset.list;
  state.groupBy[list] = b.dataset.group;
  state.folded[list].clear();
  try { localStorage.setItem('tsa-groupby', JSON.stringify(state.groupBy)); } catch { /* storage blocked */ }
  syncChanged();
  list === 'quests' ? renderQuests() : renderInventory();
}));
// Remember which groups are folded while the page is open.
['#questList', '#qpList'].forEach(sel => $(sel).addEventListener('toggle', e => {
  const d = e.target;
  if (!d.matches?.('details.group')) return;
  state.folded[sel === '#questList' ? 'quests' : 'inv'].set(d.dataset.key, !d.open);
}, true));

// Short message at the bottom of the screen, with Undo when the action can be undone.
let toastTimer;
function toast(text, canUndo = false) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(text)}</span>${canUndo ? '<button class="linkbtn" data-undo>Undo</button>' : ''}<button class="tclose" aria-label="Close">×</button>`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 8000);
}
$('#toast').addEventListener('click', e => {
  if (e.target.classList.contains('tclose')) $('#toast').hidden = true;
});

// ---------- inventory ----------
// Saved in this browser, one inventory per game mode (PvP and PvE stashes are separate).
const invKey = () => `tsa-inventory-${state.settings.gameMode}`;
function loadInventory() {
  try {
    const raw = JSON.parse(localStorage.getItem(invKey()) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}
function saveInventory() {
  try { localStorage.setItem(invKey(), JSON.stringify(state.inv)); } catch { /* storage blocked */ }
  syncChanged();
  sendProfile();
}
const stamp = id => { if (state.inv[id]) state.inv[id].t = Date.now(); };
const snapshot = () => ({ inv: JSON.parse(JSON.stringify(state.inv)), stationLevels: { ...state.settings.stationLevels }, completedTasks: [...state.settings.completedTasks] });

function changed() {
  saveInventory();
  renderInventory();
  renderScan();
}

function addRowsToInventory(replace) {
  const rows = state.scanRows.filter(r => r.item);
  if (!rows.length) return;
  // Only add what changed since the last time, so nothing is counted twice.
  const todo = replace ? rows : rows.filter(r => pendingForInventory(r) !== 0);
  if (!todo.length) { toast('These items are already in your inventory.'); return; }
  state.undo = { text: replace ? 'Inventory replaced.' : `Added ${todo.length} item${todo.length > 1 ? 's' : ''} to your inventory.`, before: snapshot(), rows: rows.map(r => [r, r.added]) };
  if (replace) state.inv = {};
  $('#replaceDiff').hidden = true;
  for (const r of todo) {
    const n = replace ? r.count : pendingForInventory(r);
    invAdd(state.inv, r.item.id, n, r.fir ? n : 0);
    stamp(r.item.id);
    r.added = r.count;
  }
  changed();
  toast(state.undo.text, true);
  showMsg(`${esc(state.undo.text)} <button class="linkbtn" id="goInv">Open inventory</button>`);
  $('#goInv')?.addEventListener('click', () => document.querySelector('[data-tab=inventory]').click());
}
$('#invAddScan').addEventListener('click', () => addRowsToInventory(false));
// Replace: first show what it would change (new items, different counts, items that would go).
$('#invReplaceScan').addEventListener('click', () => {
  const rows = state.scanRows.filter(r => r.item);
  if (!rows.length) return;
  if (!Object.keys(state.inv).length) { addRowsToInventory(true); return; }
  const { changes } = inventoryDiff(state.inv, rows);
  const box = $('#replaceDiff');
  if (!changes.length) { box.hidden = true; toast('Your inventory already matches these items.'); return; }
  const name = id => esc(state.byId.get(id)?.name || id);
  const fir = c => c.firBefore !== c.firAfter ? ` <span class="muted">(FIR ${c.firBefore} → ${c.firAfter})</span>` : '';
  const groups = [
    ['New', changes.filter(c => !c.before), c => `${name(c.id)} <b class="plus">+${c.after}</b>${fir(c)}`],
    ['More', changes.filter(c => c.before && c.after > c.before), c => `${name(c.id)} ${c.before} → ${c.after} <b class="plus">+${c.after - c.before}</b>${fir(c)}`],
    ['Fewer', changes.filter(c => c.after && c.after < c.before), c => `${name(c.id)} ${c.before} → ${c.after} <b class="minus">−${c.before - c.after}</b>${fir(c)}`],
    ['Same count, different FIR', changes.filter(c => c.after === c.before), c => `${name(c.id)} ×${c.after}${fir(c)}`],
    ['Not in these screenshots (removed)', changes.filter(c => !c.after), c => `${name(c.id)} <b class="minus">−${c.before}</b>`],
  ].filter(g => g[1].length);
  box.innerHTML = `<p><b>Replacing changes ${changes.length} item${changes.length > 1 ? 's' : ''}.</b> Check nothing you still own is in the last list (items in containers or on your gear only count if they were in the screenshots).</p>`
    + groups.map(([title, list, line]) => `<details class="group"${list.length <= 12 ? ' open' : ''}><summary>${esc(title)} (${list.length})</summary><ul>${list.map(c => `<li>${line(c)}</li>`).join('')}</ul></details>`).join('')
    + `<div class="row gap"><button class="btn primary" id="replaceGo">Replace my inventory</button><button class="btn ghost" id="replaceCancel">Cancel</button></div>`;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
});
$('#replaceDiff').addEventListener('click', e => {
  if (e.target.id === 'replaceGo') addRowsToInventory(true);
  else if (e.target.id === 'replaceCancel') $('#replaceDiff').hidden = true;
});

$('#invForm').addEventListener('submit', e => {
  e.preventDefault();
  if (!state.data) return;
  const name = $('#invItem').value.trim();
  if (!name) return;
  const it = state.byName.get(name.toLowerCase()) || state.match(name, name).item;
  if (!it) { $('#invInfo').textContent = `No item called "${name}". Pick one from the list as you type.`; return; }
  const n = Math.max(1, parseInt($('#invCount').value, 10) || 1);
  invAdd(state.inv, it.id, n, $('#invFir').checked ? n : 0);
  stamp(it.id);
  $('#invItem').value = ''; $('#invCount').value = 1;
  changed();
  toast(`Added ${n} × ${it.name}.`);
});

$('#invChips').innerHTML = CATEGORY_FILTERS.map(c => `<button class="chip${c.key === 'all' ? ' on' : ''}" data-key="${c.key}">${esc(c.label)}</button>`).join('');
$('#invChips').addEventListener('click', e => {
  const b = e.target.closest('.chip');
  if (!b) return;
  state.invFilter = b.dataset.key;
  document.querySelectorAll('#invChips .chip').forEach(c => c.classList.toggle('on', c === b));
  renderInventory();
});
let invTimer;
$('#invSearch').addEventListener('input', () => { clearTimeout(invTimer); invTimer = setTimeout(renderInventory, 150); });
['#invShow', '#invSort'].forEach(sel => $(sel).addEventListener('change', renderInventory));
['#qpSearch', '#qpReadyOnly'].forEach(sel => $(sel).addEventListener(sel === '#qpSearch' ? 'input' : 'change', renderInventory));

document.querySelector('#tab-inventory .seg').addEventListener('click', e => {
  const b = e.target.closest('.segbtn');
  if (!b) return;
  state.invView = b.dataset.view;
  document.querySelectorAll('#tab-inventory .segbtn').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('#tab-inventory .invview').forEach(v => { v.hidden = v.id !== `inv-${state.invView}`; });
  renderInventory();
});

$('#invList').addEventListener('change', e => {
  const row = e.target.closest('.invrow');
  if (!row) return;
  const id = row.dataset.id;
  const cur = state.inv[id] || { n: 0, fir: 0 };
  if (e.target.classList.contains('cnt')) invSet(state.inv, id, e.target.value, cur.fir);
  if (e.target.classList.contains('firc')) invSet(state.inv, id, cur.n, e.target.value);
  if (state.inv[id]) state.inv[id].t = cur.t;
  changed();
});
$('#invList').addEventListener('click', e => {
  if (!e.target.classList.contains('x')) return;
  delete state.inv[e.target.closest('.invrow').dataset.id];
  changed();
});
$('#invClear').addEventListener('click', () => {
  const n = Object.keys(state.inv).length;
  if (!n || !window.confirm(`Delete all ${n} item${n > 1 ? 's' : ''} from your ${state.settings.gameMode === 'pve' ? 'PvE' : 'PvP'} inventory? You can undo this right after.`)) return;
  // Scanned rows can be added again afterwards.
  state.undo = { text: 'Inventory deleted.', before: snapshot(), rows: state.scanRows.map(r => [r, r.added]) };
  state.inv = {};
  for (const r of state.scanRows) r.added = 0;
  changed();
  toast(state.undo.text, true);
});

document.addEventListener('click', e => {
  if (!e.target.matches('[data-undo]') || !state.undo) return;
  const b = state.undo.before;
  state.inv = b.inv;
  state.settings.stationLevels = b.stationLevels;
  state.settings.completedTasks = b.completedTasks;
  for (const [r, added] of state.undo.rows || []) r.added = added;
  state.undo = null;
  $('#toast').hidden = true;
  saveSettings(); saveInventory();
  if (state.data) renderStations();
  recomputeNeeds(); renderAll();
});

// Mark a hideout level built / a quest handed in, and take the items out of the inventory.
$('#buildList').addEventListener('click', e => {
  const b = e.target.closest('[data-build]');
  if (!b) return;
  const plan = hideoutPlan(state.data, state.settings, state.inv).find(p => p.normalizedName === b.dataset.build);
  if (!plan) return;
  state.undo = { text: `${plan.station} level ${plan.level} marked built; its items were taken out of your inventory.`, before: snapshot() };
  useForHideout(state.inv, plan);
  state.settings.stationLevels[plan.normalizedName] = plan.level;
  saveSettings(); saveInventory();
  renderStations(); recomputeNeeds(); renderAll();
  toast(state.undo.text, true);
});
function handIn(id) {
  const plan = questPlan(state.data, state.settings, state.inv, { all: true }).find(p => p.id === id);
  if (!plan) return;
  state.undo = { text: `"${plan.name}" handed in: marked done and its items taken out of your inventory.`, before: snapshot() };
  useForQuest(state.inv, plan);
  state.settings.completedTasks = [...new Set([...state.settings.completedTasks, plan.id])];
  saveSettings(); saveInventory();
  recomputeNeeds(); renderAll();
  toast(state.undo.text, true);
}
['#qpList', '#questList'].forEach(sel => $(sel).addEventListener('click', e => {
  const b = e.target.closest('[data-handin]');
  if (b) handIn(b.dataset.handin);
}));

const itemIcon = id => {
  const it = state.byId.get(id);
  return it ? `<img class="ico sm" src="${esc(it.iconLink)}" alt="" loading="lazy">` : '';
};
const itemName = id => state.byId.get(id)?.name || 'Unknown item';
const need = (have, n) => `<b class="${have >= n ? 'ok' : 'short'}">${Math.min(have, 9999)}/${n}</b>`;

function renderInventory() {
  const ids = Object.keys(state.inv).filter(id => state.byId.has(id));
  const total = ids.reduce((s, id) => s + state.inv[id].n, 0);
  $('#invTabCount').textContent = ids.length ? ids.length : '';
  $('#steps').hidden = ids.length > 0;
  if (!state.data) return;
  const s = state.settings;

  // My items
  const f = CATEGORY_FILTERS.find(c => c.key === state.invFilter);
  const q = $('#invSearch').value.trim().toLowerCase();
  const show = $('#invShow').value;
  const sort = $('#invSort').value;
  let rows = ids.map(id => {
    const item = state.byId.get(id), e = state.inv[id];
    const v = verdictFor(item, e.n, { fir: e.fir > 0 });
    return { id, item, e, v, worth: isCurrency(item) ? 0 : e.n * v.price.best };
  });
  const worthAll = rows.reduce((t, r) => t + r.worth, 0);
  if (f?.types) rows = rows.filter(r => (r.item.types || []).some(t => f.types.includes(t)));
  if (q) rows = rows.filter(r => r.item.name.toLowerCase().includes(q) || (r.item.shortName || '').toLowerCase().includes(q));
  if (show === 'needed') rows = rows.filter(r => state.needs.has(r.id));
  if (show === 'sell') rows = rows.filter(r => r.v.sell > 0);
  if (show === 'fir') rows = rows.filter(r => r.e.fir > 0);
  const by = { value: (a, b) => b.worth - a.worth, count: (a, b) => b.e.n - a.e.n, name: (a, b) => a.item.name.localeCompare(b.item.name), recent: (a, b) => (b.e.t || 0) - (a.e.t || 0) }[sort];
  rows.sort(by);
  $('#invClear').hidden = !ids.length;
  $('#invInfo').textContent = ids.length
    ? `${fmt(ids.length)} different items (${fmt(total)} in all), worth about ${rub(worthAll)}. Showing ${fmt(rows.length)}. Saved for ${s.gameMode === 'pve' ? 'PvE' : 'PvP'} in this browser${document.querySelector('.acct-menu') ? ' and your account' : ''}.`
    : 'Your inventory is empty. Scan screenshots on the Scan stash tab and press "Add these to my inventory", or add items here by name.';
  $('#invList').innerHTML = rows.map(({ id, item, e, v, worth }) => `<div class="invrow" data-id="${esc(id)}">
      <img class="ico sm" src="${esc(item.iconLink)}" alt="" loading="lazy">
      <div class="iname"><span>${esc(item.name)}</span><small>${esc(item.shortName)}${v.needs.length ? ` · ${esc(v.reasons[0] || '')}` : ''}</small></div>
      <label class="check">Qty <input type="number" class="cnt" min="0" value="${e.n}"></label>
      <label class="check" title="How many are Found in Raid">FIR <input type="number" class="firc" min="0" max="${e.n}" value="${e.fir}"></label>
      <span class="badge b-${v.verdict}">${esc(v.label)}</span>
      <span class="val">${worth ? rub(worth) : ''}</span>
      <button class="x" title="Remove" aria-label="Remove ${esc(item.name)}">×</button>
    </div>`).join('');

  // What I can build
  const plans = hideoutPlan(state.data, s, state.inv);
  const readyB = plans.filter(p => p.ready).length;
  $('#buildCount').textContent = readyB || '';
  $('#buildInfo').textContent = s.ignoreHideout
    ? 'Your profile says your hideout is done. Untick that in My profile to plan upgrades.'
    : `The next level of each hideout area, checked against your inventory. ${readyB} ready to build. Each upgrade is checked on its own, so two may be counting the same items. Set the levels you've already built in My profile (or press "Mark as built" here). Trader loyalty and skill needs are not checked: confirm those in game.`;
  $('#buildList').innerHTML = s.ignoreHideout ? '' : plans.map(p => {
    const missing = p.items.length - p.itemsMet;
    const status = p.ready ? '<span class="badge b-SELL_FLEA">Ready to build</span>'
      : !p.stationsMet ? '<span class="badge b-NO_VALUE">Build other areas first</span>'
        : `<span class="badge b-KEEP">Missing ${missing} item${missing > 1 ? 's' : ''}</span>`;
    const reqs = [
      ...p.stations.map(r => `<span class="tag ${r.met ? 'met' : 'unmet'}">${r.met ? '✓' : '✗'} ${esc(r.name)} ${r.level}</span>`),
      ...p.traders.map(t => `<span class="tag">${esc(t)}</span>`),
      ...p.skills.map(t => `<span class="tag">${esc(t)}</span>`),
      p.money ? `<span class="tag">${rub(p.money)}</span>` : '',
    ].join('');
    return `<div class="plan${p.ready ? ' ready' : ''}">
      <header><h3>${esc(p.station)} <small>level ${p.level}</small></h3>${status}
        <button class="btn ${p.ready ? 'primary' : 'ghost'} sm" data-build="${esc(p.normalizedName)}">Mark as built</button></header>
      <div class="bar"><i style="width:${Math.round(p.progress * 100)}%"></i></div>
      <div class="qitems">${p.items.map(i => `<div class="qitem">${itemIcon(i.id)}<span>${esc(itemName(i.id))}</span>${need(i.have, i.need)}${i.fir ? '<span class="tag fir">FIR</span>' : ''}</div>`).join('') || '<span class="hint">No items needed.</span>'}</div>
      ${reqs ? `<div class="reqs">${reqs}</div>` : ''}
    </div>`;
  }).join('');

  // Quests I can hand in
  const qq = $('#qpSearch').value.trim().toLowerCase();
  let qplans = questPlan(state.data, s, state.inv);
  const readyQ = qplans.filter(p => p.ready).length;
  $('#questReadyCount').textContent = readyQ || '';
  if ($('#qpReadyOnly').checked) qplans = qplans.filter(p => p.ready);
  if (qq) qplans = qplans.filter(p => p.name.toLowerCase().includes(qq) || p.parts.some(x => x.ids.some(id => itemName(id).toLowerCase().includes(qq))));
  $('#qpInfo').textContent = `Open quests you hold at least one hand-in item for. ${readyQ} you can fully hand in now. Each quest is checked on its own, so two quests may be counting the same items. "Hand in" marks the quest done and takes the items out of your inventory. Only item hand-ins are checked, not the quest's other steps.`;
  if (qplans.length) renderGroups($('#qpList'), qplans, 'inv', { doneBox: false });
  else $('#qpList').innerHTML = '<div class="empty">Nothing here yet. Add items to your inventory (scan screenshots or type names) to see which quests they cover.</div>';
}

// ---------- price list ----------
$('#priceChips').innerHTML = CATEGORY_FILTERS.map(c => `<button class="chip${c.key === 'all' ? ' on' : ''}" data-key="${c.key}">${esc(c.label)}</button>`).join('');
$('#priceChips').addEventListener('click', e => {
  const b = e.target.closest('.chip');
  if (!b) return;
  state.priceFilter = b.dataset.key;
  state.priceShown = PAGE;
  document.querySelectorAll('#priceChips .chip').forEach(c => c.classList.toggle('on', c === b));
  renderPrices();
});
let searchTimer;
$('#priceSearch').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.priceShown = PAGE; renderPrices(); }, 150); });
$('#priceSort').addEventListener('change', () => { state.priceShown = PAGE; renderPrices(); });
$('#priceMore').addEventListener('click', () => { state.priceShown += PAGE; renderPrices(); });

function renderPrices() {
  if (!state.data) return;
  const f = CATEGORY_FILTERS.find(c => c.key === state.priceFilter);
  const q = $('#priceSearch').value.trim().toLowerCase();
  const sort = $('#priceSort').value;
  let list = state.data.items.filter(i => !(i.types || []).includes('preset') && !isCurrency(i));
  if (f?.types) list = list.filter(i => (i.types || []).some(t => f.types.includes(t)));
  if (q) list = list.filter(i => i.name.toLowerCase().includes(q) || (i.shortName || '').toLowerCase().includes(q));
  const rows = list.map(i => ({ i, p: priceInfo(i, state.settings, state.data.fleaMarket) }));
  const key = {
    listing: r => r.p.listing || 0,
    perSlot: r => r.p.perSlot || 0,
    trader: r => r.p.trader?.price || 0,
    change: r => r.i.changeLast48hPercent || -Infinity,
  }[sort];
  if (sort === 'name') rows.sort((a, b) => a.i.name.localeCompare(b.i.name));
  else rows.sort((a, b) => key(b) - key(a));

  $('#priceCount').textContent = `${fmt(rows.length)} items. Flea net is after the listing fee${state.settings.intelCenter3 ? ' with your Intel Center discount' : ''}. "Call" includes your quest and hideout needs.`;
  const shown = rows.slice(0, state.priceShown);
  $('#priceTable tbody').innerHTML = shown.map(({ i, p }) => {
    const v = verdictFor(i, 1);
    const ch = i.changeLast48hPercent;
    const chg = ch ? `<small class="${ch > 0 ? 'up' : 'down'}">${ch > 0 ? '+' : ''}${ch.toFixed(1)}% 48h</small>` : '';
    return `<tr>
      <td><div class="itemcell"><img class="ico sm" src="${esc(i.iconLink)}" alt="" loading="lazy"><div>${i.wikiLink ? `<a href="${esc(i.wikiLink)}" target="_blank" rel="noopener">${esc(i.name)}</a>` : esc(i.name)}<small>${esc(i.shortName)}</small></div></div></td>
      <td class="num">${slots(i)}</td>
      <td class="num">${p.listing ? rub(p.listing) : '-'}${chg}</td>
      <td class="num">${p.fleaNet ? rub(p.fleaNet) : `<small>${esc(p.fleaCheck.why || '-')}</small>`}</td>
      <td class="num">${rub(p.perSlot)}</td>
      <td>${p.trader ? `${esc(p.trader.name)} <span class="num">${rub(p.trader.price)}</span>` : '-'}</td>
      <td><span class="badge b-${v.verdict}">${esc(v.label)}</span></td>
    </tr>`;
  }).join('');
  $('#priceMore').hidden = rows.length <= state.priceShown;
}

// ---------- quests ----------
function renderTraderFilter() {
  const traders = [...new Set(state.data.tasks.map(t => t.trader?.name).filter(Boolean))].sort();
  const sel = $('#questTrader');
  const cur = sel.value;
  sel.innerHTML = '<option value="">All traders</option>' + traders.map(t => `<option${t === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');
}
['#questSearch', '#questTrader', '#questView', '#showDone'].forEach(s => $(s).addEventListener(s === '#questSearch' ? 'input' : 'change', renderQuests));

function handIns(task) {
  return (task.objectives || []).filter(o => (o.type === 'giveItem' || o.type === 'plantItem') && o.items?.length && !o.optional);
}

function renderQuests() {
  if (!state.data) return;
  const view = $('#questView').value;
  const q = $('#questSearch').value.trim().toLowerCase();
  const trader = $('#questTrader').value;
  const showDone = $('#showDone').checked;
  const done = new Set(state.settings.completedTasks);
  const s = state.settings;

  if (view === 'keepList') {
    $('#questGroupBy').hidden = true;
    const rows = [...state.needs.entries()]
      .map(([id, list]) => ({ item: state.byId.get(id), list, n: totalNeeded(list) }))
      .filter(r => r.item && (!q || r.item.name.toLowerCase().includes(q)))
      .filter(r => !trader || r.list.some(x => x.trader === trader))
      .sort((a, b) => b.n - a.n);
    $('#questCount').textContent = `${rows.length} different items still needed by your open quests${s.ignoreHideout ? '' : ' and hideout upgrades'}. Do not sell these.`;
    $('#questList').innerHTML = rows.map(r => `<div class="quest"><header>
        <img class="ico sm" src="${esc(r.item.iconLink)}" alt="" loading="lazy">
        <h3>${esc(r.item.name)}</h3><span class="tag">x${r.n}</span>${r.list.some(x => x.fir) ? '<span class="tag fir">FIR</span>' : ''}
      </header><div class="hint">${r.list.map(x => `${x.kind === 'quest' ? esc(x.source) + (x.trader ? ` (${esc(x.trader)})` : '') : 'Hideout: ' + esc(x.source)} x${x.count}${x.fir ? ' FIR' : ''}`).join(' · ')}</div></div>`).join('');
    return;
  }

  let plans = questPlan(state.data, s, state.inv, { all: true, includeDone: showDone });
  if (trader) plans = plans.filter(p => p.trader === trader);
  if (q) plans = plans.filter(p => p.name.toLowerCase().includes(q) || p.parts.some(x => x.ids.some(id => itemName(id).toLowerCase().includes(q))));
  const ready = plans.filter(p => p.ready && !p.done).length;
  $('#questGroupBy').hidden = false;
  $('#questCount').textContent = `${plans.length} quests that need item hand-ins${ready ? `, ${ready} you can hand in now` : ''}. Counts come from your inventory. Tick "Done" for quests you've finished so the scanner stops telling you to keep their items.`;
  renderGroups($('#questList'), plans, 'quests', { doneBox: true });
}

$('#questList').addEventListener('change', e => {
  if (!e.target.classList.contains('qdone')) return;
  const id = e.target.dataset.id;
  const set = new Set(state.settings.completedTasks);
  e.target.checked ? set.add(id) : set.delete(id);
  state.settings.completedTasks = [...set];
  saveSettings();
  recomputeNeeds();
  renderAll();
});

// ---------- settings ----------
function renderStations() {
  const box = $('#stations');
  box.innerHTML = state.data.hideoutStations
    .filter(st => st.levels?.length)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(st => {
      const cur = Number(state.settings.stationLevels[st.normalizedName] || 0);
      const max = Math.max(...st.levels.map(l => l.level));
      const opts = Array.from({ length: max + 1 }, (_, n) => `<option value="${n}"${n === cur ? ' selected' : ''}>${n === 0 ? 'Not built' : `Level ${n}`}</option>`).join('');
      return `<label>${esc(st.name)}<select data-st="${esc(st.normalizedName)}">${opts}</select></label>`;
    }).join('');
}
$('#stations').addEventListener('change', e => {
  const st = e.target.dataset.st;
  if (!st) return;
  state.settings.stationLevels[st] = Number(e.target.value);
  saveSettings(); recomputeNeeds(); renderAll();
});

function bindSettings() {
  const s = state.settings;
  $('#setMode').value = s.gameMode;
  $('#setLevel').value = s.level;
  $('#setFaction').value = s.faction;
  $('#setIntel').checked = s.intelCenter3;
  $('#setHM').value = s.hideoutManagement;
  $('#setKappa').checked = s.kappaOnly;
  $('#setNoHideout').checked = s.ignoreHideout;
  const on = (sel, fn) => $(sel).addEventListener('change', e => { fn(e.target); saveSettings(); recomputeNeeds(); renderAll(); });
  on('#setLevel', t => { s.level = Math.max(1, parseInt(t.value, 10) || 1); });
  on('#setFaction', t => { s.faction = t.value; });
  on('#setIntel', t => { s.intelCenter3 = t.checked; });
  on('#setHM', t => { s.hideoutManagement = Math.max(0, Math.min(51, parseInt(t.value, 10) || 0)); });
  on('#setKappa', t => { s.kappaOnly = t.checked; });
  on('#setNoHideout', t => { s.ignoreHideout = t.checked; });
  $('#setMode').addEventListener('change', e => { s.gameMode = e.target.value; saveSettings(); loadData(); });
  $('#refresh').addEventListener('click', () => loadData(true));
  $('#resetQuests').addEventListener('click', () => {
    if (!state.settings.completedTasks.length) return;
    state.settings.completedTasks = [];
    saveSettings(); recomputeNeeds(); renderAll();
  });
}

bindSettings();
loadData();

initAccount();
