// Runs inside the Windows overlay app (tarkov-stash-overlay), in a hidden window. The app sends a
// picture of the screen; this reads it with the same picture reader and the same keep / sell rules
// as the site, and answers for the item under the mouse (F7) or every item on screen (F8).
// Opened in a normal browser it does nothing.

import { DEFAULT_SETTINGS, buildNeeds, decide, dogtagItems, callDiffers, slots } from './logic.js';
import { readPixels } from './picreader.js';

const bridge = window.tsaEngine;
const REFRESH_MINUTES = 15;
let data = null, mode = null, loadedAt = 0, loading = null;
let byId = new Map(), byName = new Map(), tags = {}, needs = new Map();
let settings = { ...DEFAULT_SETTINGS }, inv = {};

async function loadData() {
  const res = await fetch(`/api/data/${settings.gameMode}`, { cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.data?.items?.length) throw new Error(body.error || `Could not load prices (error ${res.status}).`);
  data = body.data;
  data.items = data.items.filter(i => i && i.name);
  mode = settings.gameMode;
  loadedAt = Date.now();
  byId = new Map(data.items.map(i => [i.id, i]));
  byName = new Map(data.items.map(i => [i.name.toLowerCase(), i]));
  tags = dogtagItems(data.items);
  needs = buildNeeds(data, settings);
}
async function ensureData() {
  const fresh = data && mode === settings.gameMode && Date.now() - loadedAt < REFRESH_MINUTES * 60000;
  if (fresh) return;
  loading ||= loadData().finally(() => { loading = null; });
  try { await loading; } catch (e) { if (!(data && mode === settings.gameMode)) throw e; /* keep the older prices */ }
}

// Your level, faction, finished quests and hideout levels, copied from the site by the app.
function setProfile(p) {
  settings = { ...DEFAULT_SETTINGS, ...(p?.settings || {}) };
  inv = p?.inv && typeof p.inv === 'object' ? p.inv : {};
  if (data && mode === settings.gameMode) needs = buildNeeds(data, settings);
}

const resolve = canon => {
  if (canon.startsWith('tag:')) {
    const name = canon.slice(4).toLowerCase();
    return name === 'dogtag bear' ? tags.bear : name === 'dogtag usec' ? tags.usec : byName.get(name) || null;
  }
  return byId.get(canon) || null;
};

// One tile -> what the overlay shows. Positions are in pixels of the picture that was sent.
function view(t, grid) {
  const P = grid.pitch;
  const item = resolve(t.canon);
  const alts = t.alts.map(a => resolve(a.canon)).filter(x => x && x.id !== item?.id);
  const count = t.count || 1;
  const box = { x: grid.x0 + t.c * P, y: grid.y0 + t.r * P, w: t.w * P, h: t.h * P };
  if (!item) return { ...box, found: false, unsure: true, name: t.text || 'Unknown item' };
  const v = decide(item, count, settings, data.fleaMarket, needs, { fir: t.fir });
  const unsure = !t.sure && (!alts.length || callDiffers([item, ...alts], count, settings, data.fleaMarket, needs));
  const p = v.price;
  const have = inv[item.id];
  return {
    ...box, found: true, id: item.id, name: item.name, short: item.shortName, count, fir: t.fir, level: t.level,
    verdict: v.verdict, label: v.label, keep: v.keep, sell: v.sell, value: v.value, unsure, cut: t.cut,
    alts: unsure ? alts.slice(0, 3).map(a => a.name) : [],
    trader: p.trader, fleaNet: p.fleaNet, listing: p.listing, fleaWhy: p.fleaCheck.ok ? '' : p.fleaCheck.why, best: p.best, perSlot: p.perSlot, slots: slots(item),
    needs: (v.needs || []).slice(0, 4).map(n => ({ kind: n.kind, source: n.source, count: n.count, fir: n.fir })),
    moreNeeds: Math.max(0, (v.needs || []).length - 4),
    reasons: v.reasons.filter(r => !/^(Quest|Hideout): /.test(r) && !/more uses$/.test(r)),
    have: have ? { n: have.n, fir: have.fir } : null,
  };
}

async function handle(job) {
  await ensureData();
  const bytes = job.buffer instanceof ArrayBuffer ? job.buffer : job.buffer.buffer.slice(job.buffer.byteOffset, job.buffer.byteOffset + job.buffer.byteLength);
  const res = await readPixels(bytes, job.width, job.height, { bgra: true });
  if (!res.grid || !res.tiles.length) return { found: false, why: 'nogrid' };
  if (job.mode === 'one') {
    const { pitch: P, x0, y0 } = res.grid;
    const c = Math.floor((job.point.x - x0) / P), r = Math.floor((job.point.y - y0) / P);
    const t = res.tiles.find(q => c >= q.c && c < q.c + q.w && r >= q.r && r < q.r + q.h);
    if (!t) return { found: false, why: 'empty', pitch: P };
    return { found: true, tile: view(t, res.grid), pitch: P };
  }
  const tiles = res.tiles.map(t => view(t, res.grid));
  const sum = { sell: 0, keep: 0, check: 0, value: 0 };
  for (const t of tiles) {
    if (!t.found || t.unsure) sum.check++;
    else if (t.verdict.startsWith('KEEP')) sum.keep++;
    if (t.found && !t.unsure && t.sell > 0 && t.verdict !== 'NO_VALUE') { sum.sell++; sum.value += t.value; }
  }
  return { found: true, tiles, sum, pitch: res.grid.pitch };
}

if (bridge) {
  bridge.onProfile(setProfile);
  bridge.onJob(async job => {
    const t0 = performance.now();
    try { bridge.reply({ id: job.id, ...(await handle(job)), ms: Math.round(performance.now() - t0) }); } catch (e) { bridge.reply({ id: job.id, error: e.message || String(e) }); }
  });
  // load prices and the picture database now, so the first key press is quick
  ensureData().then(() => readPixels(new Uint8Array(64 * 64 * 4).buffer, 64, 64)).catch(() => {}).finally(() => bridge.ready());
}
