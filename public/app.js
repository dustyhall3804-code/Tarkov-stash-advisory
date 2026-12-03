import {
  CATEGORY_FILTERS, DEFAULT_SETTINGS, buildNeeds, buildMatcher, decide, priceInfo, slots, isCurrency, totalNeeded,
} from './logic.js';

const API = 'https://api.tarkov.dev/graphql';
const CACHE_MINUTES = 15;
const PAGE = 100;

const QUERY = `query StashAdvisor($gm: GameMode) {
  items(gameMode: $gm) {
    id name shortName normalizedName width height basePrice avg24hPrice lastLowPrice changeLast48hPercent
    types iconLink wikiLink minLevelForFlea
    category { name parent { name } }
    sellFor { priceRUB vendor { name normalizedName } }
  }
  tasks(gameMode: $gm) {
    id name minPlayerLevel kappaRequired factionName wikiLink
    trader { name }
    objectives {
      id type optional description
      ... on TaskObjectiveItem { count foundInRaid items { id } }
    }
  }
  hideoutStations(gameMode: $gm) {
    id name normalizedName
    levels { level itemRequirements { count quantity attributes { name value } item { id category { name parent { name } } } } }
  }
  fleaMarket(gameMode: $gm) { enabled minPlayerLevel sellOfferFeeRate sellRequirementFeeRate }
}`;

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
  imageFile: null,
  priceFilter: 'all',
  priceShown: PAGE,
  loadedAt: null,
};

function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('tsa-settings') || '{}') }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
function saveSettings() {
  try { localStorage.setItem('tsa-settings', JSON.stringify(state.settings)); } catch { /* storage blocked */ }
}

function setStatus(text, err = false) {
  const el = $('#status');
  el.innerHTML = text;
  el.classList.toggle('err', err);
}

// ---------- data ----------
async function fetchData(gameMode, force = false) {
  const cacheKey = `${API}?mode=${gameMode}`;
  let cache = null;
  try { cache = await caches.open('tsa-v1'); } catch { /* no Cache API */ }
  if (cache && !force) {
    const hit = await cache.match(cacheKey);
    const at = Number(hit?.headers.get('x-saved-at') || 0);
    if (hit && Date.now() - at < CACHE_MINUTES * 60000) return { json: await hit.json(), at };
  }
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { gm: gameMode } }),
  });
  if (!res.ok) throw new Error(`tarkov.dev returned ${res.status}`);
  const json = await res.json();
  if (!json.data?.items?.length) throw new Error(json.errors?.[0]?.message || 'No item data returned');
  const at = Date.now();
  if (cache) {
    await cache.put(cacheKey, new Response(JSON.stringify(json), { headers: { 'Content-Type': 'application/json', 'x-saved-at': String(at) } })).catch(() => {});
  }
  return { json, at };
}

async function loadData(force = false) {
  setStatus('<span class="spinner"></span>Loading live prices from tarkov.dev…');
  try {
    const { json, at } = await fetchData(state.settings.gameMode, force);
    const d = json.data;
    d.items = d.items.filter(i => i && i.name);
    state.data = d;
    state.loadedAt = at;
    state.byId = new Map(d.items.map(i => [i.id, i]));
    state.byName = new Map(d.items.map(i => [i.name.toLowerCase(), i]));
    state.match = buildMatcher(d.items);
    recomputeNeeds();
    fillDatalist();
    renderStations();
    renderTraderFilter();
    const mode = state.settings.gameMode === 'pve' ? 'PvE' : 'PvP';
    setStatus(`${mode} · ${fmt(d.items.length)} items · ${fmt(d.tasks.length)} quests<br>prices from ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    $('#dataInfo').textContent = `Last loaded ${new Date(at).toLocaleString()}. Cached for ${CACHE_MINUTES} minutes.`;
    renderAll();
  } catch (e) {
    setStatus(`Could not load prices: ${esc(e.message)}. <button class="linkbtn" id="retry">Retry</button>`, true);
    $('#retry')?.addEventListener('click', () => loadData(true));
  }
}

function recomputeNeeds() {
  if (!state.data) return;
  state.needs = buildNeeds(state.data, state.settings);
}

function fillDatalist() {
  const names = state.data.items
    .filter(i => !(i.types || []).includes('preset'))
    .map(i => `<option value="${esc(i.name)}">`).join('');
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
  renderPrices();
  renderQuests();
}

// ---------- scan ----------
const drop = $('#drop');
$('#pick').addEventListener('click', e => { e.preventDefault(); $('#file').click(); });
$('#file').addEventListener('change', e => e.target.files[0] && setImage(e.target.files[0]));
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', e => {
  e.preventDefault(); drop.classList.remove('over');
  const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/'));
  if (f) setImage(f);
});
document.addEventListener('paste', e => {
  const f = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
  if (f) { setImage(f); document.querySelector('[data-tab=scan]').click(); }
});

function setImage(file) {
  state.imageFile = file;
  const img = $('#preview');
  img.src = URL.createObjectURL(file);
  img.hidden = false;
  $('#dropInner').hidden = true;
  $('#analyze').disabled = !state.data;
  $('#clearScan').hidden = false;
}

$('#clearScan').addEventListener('click', () => {
  state.imageFile = null;
  state.scanRows = [];
  $('#preview').hidden = true;
  $('#dropInner').hidden = false;
  $('#analyze').disabled = true;
  $('#clearScan').hidden = true;
  $('#file').value = '';
  showMsg('');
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
  if (!res.ok) throw new Error(body.error || `Scan failed (${res.status})`);
  return body;
}

$('#analyze').addEventListener('click', async () => {
  if (!state.imageFile || !state.data) return;
  const btn = $('#analyze');
  btn.disabled = true;
  showMsg('<span class="spinner"></span>Reading your screenshot… this takes 5 to 20 seconds.');
  try {
    const image = await shrink(state.imageFile);
    const body = await postScan(image);
    addScanned(body.items || []);
    const unmatched = state.scanRows.filter(r => !r.item).length;
    showMsg(`Found ${body.items.length} item labels.${unmatched ? ` ${unmatched} could not be matched: fix them below or remove them.` : ''} Check the counts; the AI can misread stacks.`);
  } catch (e) {
    showMsg(`Scan failed: ${esc(e.message)}`, true);
  } finally {
    btn.disabled = false;
  }
});

function addScanned(list) {
  for (const x of list) {
    const m = state.match(x.label, x.guess);
    addRow({ label: x.label, guess: x.guess, count: x.count, fir: x.fir, item: m.item, score: m.score, how: m.how });
  }
  renderScan();
}

function addRow(row) {
  const same = row.item && state.scanRows.find(r => r.item?.id === row.item.id);
  if (same) { same.count += row.count; same.fir = same.fir || row.fir; return; }
  state.scanRows.push({ id: crypto.randomUUID?.() || String(Math.random()), ...row });
}

$('#manualForm').addEventListener('submit', e => {
  e.preventDefault();
  if (!state.data) return;
  const name = $('#manualItem').value.trim();
  const count = Math.max(1, parseInt($('#manualCount').value, 10) || 1);
  if (!name) return;
  const exact = state.byName.get(name.toLowerCase());
  const m = exact ? { item: exact, score: 1, how: 'manual' } : state.match(name, name);
  addRow({ label: name, guess: '', count, fir: false, item: m.item, score: m.score, how: m.item ? 'manual' : 'none' });
  $('#manualItem').value = '';
  $('#manualCount').value = 1;
  renderScan();
});

const ORDER = { KEEP: 0, KEEP_SOME: 1, SELL_FLEA: 2, SELL_TRADER: 3, NO_VALUE: 4 };

function renderScan() {
  const box = $('#results');
  const sum = $('#summary');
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

  box.innerHTML = rows.map(({ r, v }) => {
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
    const lowConf = r.how === 'fuzzy' ? ` · <span class="down">fuzzy match ${Math.round(r.score * 100)}%, check it</span>` : '';
    return `<div class="res" data-id="${esc(r.id)}">
      <img class="ico" src="${esc(it.iconLink)}" alt="" loading="lazy">
      <div>
        <h3>${esc(it.name)}</h3>
        <div class="read">Read as "${esc(r.label)}"${r.fir ? ' · FIR' : ''}${lowConf} · ${slots(it)} slot${slots(it) > 1 ? 's' : ''} · ${priceLine}</div>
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
  if (e.target.classList.contains('cnt')) row.count = Math.max(1, parseInt(e.target.value, 10) || 1);
  if (e.target.classList.contains('fix')) {
    const it = state.byName.get(e.target.value.trim().toLowerCase());
    if (!it) return;
    // If that item is already in the list, fold this row into it instead of showing it twice.
    const other = state.scanRows.find(r => r !== row && r.item?.id === it.id);
    if (other) {
      other.count += row.count;
      other.fir = other.fir || row.fir;
      state.scanRows = state.scanRows.filter(r => r !== row);
    } else {
      row.item = it; row.score = 1; row.how = 'manual';
    }
  }
  renderScan();
});
$('#results').addEventListener('click', e => {
  if (!e.target.classList.contains('x')) return;
  const card = e.target.closest('.res');
  state.scanRows = state.scanRows.filter(r => r.id !== card.dataset.id);
  renderScan();
});

// ---------- price list ----------
$('#priceChips').innerHTML = CATEGORY_FILTERS.map(c => `<button class="chip${c.key === 'all' ? ' on' : ''}" data-key="${c.key}">${esc(c.label)}</button>`).join('');
$('#priceChips').addEventListener('click', e => {
  const b = e.target.closest('.chip');
  if (!b) return;
  state.priceFilter = b.dataset.key;
  state.priceShown = PAGE;
  document.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === b));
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

  const tasks = state.data.tasks
    .filter(t => handIns(t).length)
    .filter(t => s.faction === 'Any' || !t.factionName || t.factionName === 'Any' || t.factionName === s.faction)
    .filter(t => !s.kappaOnly || t.kappaRequired)
    .filter(t => !trader || t.trader?.name === trader)
    .filter(t => showDone || !done.has(t.id))
    .filter(t => !q || t.name.toLowerCase().includes(q) || handIns(t).some(o => o.items.some(x => state.byId.get(x.id)?.name.toLowerCase().includes(q))))
    .sort((a, b) => (a.minPlayerLevel || 0) - (b.minPlayerLevel || 0) || a.name.localeCompare(b.name));

  $('#questCount').textContent = `${tasks.length} quests that need item hand-ins. Tick a quest when it is done so the scanner stops telling you to keep its items.`;
  $('#questList').innerHTML = tasks.map(t => {
    const items = handIns(t).map(o => {
      const its = o.items.map(x => state.byId.get(x.id)).filter(Boolean);
      const first = its[0];
      const name = its.length > 1 ? `${its[0].name} (or ${its.length - 1} other${its.length > 2 ? 's' : ''})` : first?.name || 'Unknown item';
      return `<div class="qitem">${first ? `<img class="ico sm" src="${esc(first.iconLink)}" alt="" loading="lazy">` : ''}<span>${esc(name)}</span><b>x${o.count}</b>${o.foundInRaid ? '<span class="tag fir">FIR</span>' : ''}${o.type === 'plantItem' ? '<span class="tag">plant</span>' : ''}</div>`;
    }).join('');
    return `<div class="quest${done.has(t.id) ? ' done' : ''}"><header>
      <label class="check"><input type="checkbox" class="qdone" data-id="${esc(t.id)}"${done.has(t.id) ? ' checked' : ''}> Done</label>
      <h3>${t.wikiLink ? `<a href="${esc(t.wikiLink)}" target="_blank" rel="noopener">${esc(t.name)}</a>` : esc(t.name)}</h3>
      <span class="tag">${esc(t.trader?.name || '')}</span>
      ${t.minPlayerLevel ? `<span class="tag">Lv ${t.minPlayerLevel}</span>` : ''}
      ${t.kappaRequired ? '<span class="tag kappa">Kappa</span>' : ''}
      ${t.factionName && t.factionName !== 'Any' ? `<span class="tag">${esc(t.factionName)}</span>` : ''}
    </header><div class="qitems">${items}</div></div>`;
  }).join('');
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
loadData().then(() => { if (state.imageFile) $('#analyze').disabled = false; });
