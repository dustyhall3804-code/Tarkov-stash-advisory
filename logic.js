// Pure decision logic. No DOM, no network. Shared by the browser app and the Node tests.

export const CATEGORY_FILTERS = [
  { key: 'all', label: 'All items', types: null },
  { key: 'provisions', label: 'Food & drink', types: ['provisions'] },
  { key: 'backpack', label: 'Backpacks', types: ['backpack'] },
  { key: 'gun', label: 'Guns', types: ['gun'] },
  { key: 'mods', label: 'Attachments', types: ['mods'] },
  { key: 'ammo', label: 'Ammo', types: ['ammo', 'ammoBox'] },
  { key: 'armor', label: 'Armor & plates', types: ['armor', 'armorPlate'] },
  { key: 'rig', label: 'Rigs', types: ['rig'] },
  { key: 'helmet', label: 'Helmets', types: ['helmet'] },
  { key: 'meds', label: 'Meds', types: ['meds', 'injectors'] },
  { key: 'keys', label: 'Keys', types: ['keys'] },
  { key: 'barter', label: 'Barter', types: ['barter'] },
  { key: 'container', label: 'Containers', types: ['container'] },
];

const CONSUMABLE_TYPES = ['provisions', 'meds', 'injectors', 'ammo', 'ammoBox', 'grenade'];
const GEAR_TYPES = ['gun', 'armor', 'rig', 'backpack', 'helmet', 'headphones'];
const HAND_IN_TYPES = new Set(['giveItem', 'plantItem']);

export const DEFAULT_SETTINGS = {
  gameMode: 'regular',
  level: 15,
  faction: 'Any',
  intelCenter3: false,
  hideoutManagement: 0,
  ignoreHideout: false,
  kappaOnly: false,
  completedTasks: [],
  stationLevels: {},
};

export function isCurrency(item) {
  return item?.category?.name === 'Money' || item?.category?.parent?.name === 'Money';
}

export function slots(item) {
  return Math.max(1, (item.width || 1) * (item.height || 1));
}

// Same formula tarkov.dev uses for Item.fleaMarketFee, so the Intel Center discount can be applied locally.
export function fleaFee(item, price, flea, { intelCenter3 = false, hideoutManagement = 0, count = 1 } = {}) {
  if (!flea || !price || !item.basePrice) return 0;
  const vo = item.basePrice;
  const vr = price;
  let po = Math.log10(vo / vr);
  if (vr < vo) po = Math.pow(po, 1.08);
  let pr = Math.log10(vr / vo);
  if (vr >= vo) pr = Math.pow(pr, 1.08);
  let fee = (vo * flea.sellOfferFeeRate * Math.pow(4, po) * count) + (vr * flea.sellRequirementFeeRate * Math.pow(4, pr) * count);
  if (intelCenter3) fee -= fee * (0.3 + 0.3 * hideoutManagement * 0.01);
  return Number.isFinite(fee) ? Math.round(fee) : 0;
}

export function bestTrader(item) {
  let best = null;
  for (const s of item.sellFor || []) {
    if (s.vendor?.normalizedName === 'flea-market') continue;
    if (!s.priceRUB) continue;
    if (!best || s.priceRUB > best.price) best = { name: s.vendor.name, price: s.priceRUB };
  }
  return best;
}

export function fleaListPrice(item) {
  return item.lastLowPrice || item.avg24hPrice || null;
}

export function canFlea(item, settings, flea) {
  if (!flea?.enabled) return { ok: false, why: 'Flea market is disabled in this mode' };
  if ((item.types || []).includes('noFlea')) return { ok: false, why: 'Banned from the flea market' };
  const need = Math.max(flea.minPlayerLevel || 0, item.minLevelForFlea || 0);
  if (settings.level < need) return { ok: false, why: `Flea needs level ${need}` };
  if (!fleaListPrice(item)) return { ok: false, why: 'No recent flea listings' };
  return { ok: true };
}

// Prices for one unit, with net flea after fees.
export function priceInfo(item, settings, flea) {
  const trader = bestTrader(item);
  const listing = fleaListPrice(item);
  const fleaCheck = canFlea(item, settings, flea);
  const fee = fleaCheck.ok ? fleaFee(item, listing, flea, settings) : 0;
  const fleaNet = fleaCheck.ok ? listing - fee : null;
  const best = Math.max(trader?.price || 0, fleaNet || 0);
  return { trader, listing, fee, fleaNet, fleaCheck, best, perSlot: Math.round(best / slots(item)) };
}

// Build an index of item id -> list of remaining needs (quests + hideout).
export function buildNeeds(data, settings) {
  const needs = new Map();
  const add = (id, need) => {
    if (!needs.has(id)) needs.set(id, []);
    needs.get(id).push(need);
  };
  const done = new Set(settings.completedTasks || []);
  for (const t of data.tasks || []) {
    if (done.has(t.id)) continue;
    if (settings.faction !== 'Any' && t.factionName && t.factionName !== 'Any' && t.factionName !== settings.faction) continue;
    if (settings.kappaOnly && !t.kappaRequired) continue;
    for (const o of t.objectives || []) {
      if (!HAND_IN_TYPES.has(o.type) || !o.items?.length || o.optional) continue;
      for (const it of o.items) {
        add(it.id, { kind: 'quest', source: t.name, trader: t.trader?.name, count: o.count || 1, fir: !!o.foundInRaid, alternatives: o.items.length });
      }
    }
  }
  if (!settings.ignoreHideout) {
    for (const st of data.hideoutStations || []) {
      const built = Number(settings.stationLevels?.[st.normalizedName] || 0);
      for (const lv of st.levels || []) {
        if (lv.level <= built) continue;
        for (const r of lv.itemRequirements || []) {
          if (!r.item || isCurrency(r.item)) continue;
          const fir = (r.attributes || []).some(a => a.name === 'foundInRaid' && String(a.value) === 'true');
          add(r.item.id, { kind: 'hideout', source: `${st.name} ${lv.level}`, count: r.count || r.quantity || 1, fir });
        }
      }
    }
  }
  return needs;
}

export function totalNeeded(needList = []) {
  // Objectives that accept any of several items still count in full: keeping extra is cheaper than re-buying.
  return needList.reduce((n, x) => n + x.count, 0);
}

const fmt = n => (n == null ? '-' : Math.round(n).toLocaleString('en-US'));

// The verdict for a stack of `count` units of `item`.
export function decide(item, count, settings, flea, needs, { fir = null } = {}) {
  count = Math.max(1, count || 1);
  const p = priceInfo(item, settings, flea);
  const types = item.types || [];
  const needList = needs.get(item.id) || [];
  const needed = totalNeeded(needList);
  const reasons = [];

  if (isCurrency(item)) {
    return { verdict: 'KEEP', label: 'Currency', keep: count, sell: 0, value: 0, price: p, needs: [], reasons: ['Money. Nothing to sell.'] };
  }

  if (needed > 0) {
    const keep = Math.min(count, needed);
    const sell = count - keep;
    const firNeeded = needList.some(n => n.fir);
    const top = needList.slice(0, 3).map(n => `${n.kind === 'quest' ? 'Quest' : 'Hideout'}: ${n.source} (x${n.count}${n.fir ? ', FIR' : ''})`);
    reasons.push(...top);
    if (needList.length > 3) reasons.push(`+${needList.length - 3} more uses`);
    if (firNeeded && fir === false) reasons.push('Warning: needs to be Found in Raid and this one is not marked FIR.');
    return {
      verdict: sell > 0 ? 'KEEP_SOME' : 'KEEP',
      label: sell > 0 ? `Keep ${keep}, sell ${sell}` : `Keep ${keep}`,
      keep, sell, needed,
      value: sell * p.best,
      price: p, needs: needList, reasons,
    };
  }

  if (!p.trader && !p.fleaNet) {
    return { verdict: 'NO_VALUE', label: 'No buyer', keep: count, sell: 0, value: 0, price: p, needs: [], reasons: [p.fleaCheck.why || 'No trader buys this'] };
  }

  const traderPrice = p.trader?.price || 0;
  const margin = Math.max(2000, traderPrice * 0.1);
  let verdict, label;
  if (p.fleaNet && p.fleaNet > traderPrice + margin) {
    verdict = 'SELL_FLEA';
    label = 'Sell on flea';
    reasons.push(`Flea ~${fmt(p.listing)} minus ${fmt(p.fee)} fee = ${fmt(p.fleaNet)} each, vs ${p.trader ? `${p.trader.name} ${fmt(traderPrice)}` : 'no trader'}`);
  } else {
    verdict = 'SELL_TRADER';
    label = `Sell to ${p.trader?.name || 'trader'}`;
    if (p.fleaNet) reasons.push(`${p.trader.name} pays ${fmt(traderPrice)}; flea nets only ${fmt(p.fleaNet)} after fees`);
    else reasons.push(`${p.trader.name} pays ${fmt(traderPrice)}. ${p.fleaCheck.why || ''}`.trim());
  }

  if (types.some(t => CONSUMABLE_TYPES.includes(t)) && p.best < 15000) {
    reasons.push('Cheap consumable: worth keeping to use in raid if you have room.');
  }
  if (types.some(t => GEAR_TYPES.includes(t))) {
    reasons.push('Gear: keep it if you would actually run it.');
  }
  if (p.perSlot >= 50000) reasons.push(`High value: ${fmt(p.perSlot)} per slot.`);

  return { verdict, label, keep: 0, sell: count, value: count * p.best, price: p, needs: [], reasons };
}

// When the picture reader can't tell two or more items apart: does it matter? Not when every one of
// them gets the same call (keep / sell on flea / sell to the same trader) for about the same money.
export function callDiffers(items, count, settings, flea, needs) {
  const list = items.filter(Boolean);
  if (list.length < 2) return false;
  const vs = list.map(i => decide(i, count, settings, flea, needs));
  const key = v => (v.verdict === 'SELL_TRADER' ? `T:${v.price.trader?.name || ''}` : v.verdict === 'KEEP_SOME' ? 'KEEP' : v.verdict);
  if (new Set(vs.map(key)).size > 1) return true;
  const best = vs.map(v => v.price.best || 0);
  const hi = Math.max(...best), lo = Math.min(...best);
  return hi - lo > 10000 && hi > lo * 1.5;
}

// ---------- Matching screenshot labels to real items ----------

export function norm(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9а-яё]+/g, '');
}

function bigrams(s) {
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) || 0) + 1);
  }
  return out;
}

export function similarity(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) || 0);
  return (2 * inter) / (a.length - 1 + b.length - 1);
}

// Dog tags come in many versions (game editions, prestige) that all share the names "Dogtag BEAR" /
// "Dogtag USEC". Pick one standard item for each so scans, manual adds and quests line up.
const DOGTAG_IDS = { bear: '59f32bb586f774757e1e8442', usec: '59f32c3b86f77472a31742f0' };
const DOGTAG_RE = /dog\s*-?\s*tag/i;
export function dogtagItems(items) {
  const byId = new Map(items.map(i => [i.id, i]));
  const named = n => items.find(i => i.name === n);
  const bear = byId.get(DOGTAG_IDS.bear) || named('Dogtag BEAR') || null;
  const usec = byId.get(DOGTAG_IDS.usec) || named('Dogtag USEC') || null;
  return { bear, usec, any: named('Dogtag') || bear || usec };
}
export function matchDogtag(tags, label, guess) {
  const text = `${label || ''} ${guess || ''}`;
  if (!DOGTAG_RE.test(text)) return null;
  const t = text.toLowerCase();
  const item = /\bbear\b/.test(t) ? tags.bear : /\busec\b/.test(t) ? tags.usec : tags.any;
  return item ? { item, score: 1, how: 'dog tag' } : null;
}

export function buildMatcher(items) {
  const tags = dogtagItems(items);
  const byShort = new Map();
  const byName = new Map();
  for (const it of items) {
    const s = norm(it.shortName), n = norm(it.name);
    if (s) { if (!byShort.has(s)) byShort.set(s, []); byShort.get(s).push(it); }
    if (n) byName.set(n, it);
  }
  const prefer = list => list.slice().sort((a, b) => ((a.types || []).includes('preset') - (b.types || []).includes('preset')))[0];

  // The short name printed on the tile is what the AI actually read; its "guess" of the full name is
  // only a hint. A guess that does not fit the printed text (a "TG meetin" key guessed as a Labs keycard,
  // a dog tag nickname "Thiccie_S" guessed as a THICC case) must never beat the printed text.
  // Fuzzy matches on the printed text only between names of similar length, so a nickname such as
  // "Thiccie" does not match the much shorter "THICC".
  const close = (a, b) => { const x = norm(a).length, y = norm(b).length; return x && y && Math.min(x, y) / Math.max(x, y) >= 0.7; };
  const agrees = (s, it) => !s || norm(it.name).includes(s) || norm(it.shortName).startsWith(s) || (close(s, it.shortName) && similarity(s, it.shortName) >= 0.5);

  return function match(label, guess, { dogtag = false } = {}) {
    if (dogtag) {
      const t = matchDogtag(tags, `dogtag ${label || ''}`, guess);
      if (t) return t;
    }
    const tag = matchDogtag(tags, label, guess);
    if (tag) return tag;
    const s = norm(label), g = norm(guess);
    const guessed = g ? byName.get(g) : null;
    if (s && byShort.has(s)) {
      const list = byShort.get(s);
      return { item: (guessed && list.includes(guessed)) ? guessed : prefer(list), score: 1, how: 'short name' };
    }
    if (guessed && agrees(s, guessed)) return { item: guessed, score: 1, how: 'name' };
    if (s && byName.has(s)) return { item: byName.get(s), score: 1, how: 'name' };
    let best = null;
    for (const it of items) {
      if (!close(label, it.shortName)) continue;
      const sc = similarity(label, it.shortName);
      if (!best || sc > best.score) best = { item: it, score: sc, how: 'fuzzy' };
    }
    if (best && best.score >= 0.6) return best;
    // Nothing fits the printed text: fall back to the guess, flagged so the page asks you to check it.
    if (guessed) return { item: guessed, score: 0.5, how: 'guess' };
    let byGuess = null;
    if (guess) for (const it of items) {
      const sc = similarity(guess, it.name);
      if (!byGuess || sc > byGuess.score) byGuess = { item: it, score: sc, how: 'guess' };
    }
    if (byGuess && byGuess.score >= 0.7) return byGuess;
    return { item: null, score: Math.max(best?.score || 0, byGuess?.score || 0), how: 'none' };
  };
}

// ---------- Inventory: what you can build or hand in ----------
// Inventory shape: { [itemId]: { n: total count, fir: how many of those are Found in Raid } }.

export function invAdd(inv, id, count, firCount = 0) {
  const cur = inv[id] || { n: 0, fir: 0 };
  const n = Math.max(0, cur.n + count);
  const fir = Math.min(n, Math.max(0, cur.fir + firCount));
  if (n === 0) delete inv[id]; else inv[id] = { n, fir };
  return inv;
}

// What "replace my inventory" would change. next: the inventory the scanned rows make;
// changes: every item whose count or FIR count differs, biggest change first.
export function inventoryDiff(inv, rows) {
  const next = {};
  for (const r of rows) if (r.item && r.count > 0) invAdd(next, r.item.id, r.count, r.fir ? r.count : 0);
  const changes = [];
  for (const id of new Set([...Object.keys(inv), ...Object.keys(next)])) {
    const a = inv[id] || { n: 0, fir: 0 }, b = next[id] || { n: 0, fir: 0 };
    if (a.n !== b.n || (a.fir || 0) !== b.fir) changes.push({ id, before: a.n, after: b.n, firBefore: a.fir || 0, firAfter: b.fir });
  }
  changes.sort((x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before) || y.after - x.after);
  return { next, changes };
}

export function invSet(inv, id, n, fir) {
  n = Math.max(0, Math.floor(Number(n) || 0));
  if (n === 0) { delete inv[id]; return inv; }
  inv[id] = { n, fir: Math.min(n, Math.max(0, Math.floor(Number(fir) || 0))) };
  return inv;
}

// How many of the item count toward a requirement (only FIR ones if FIR is required).
export function haveFor(inv, id, firNeeded) {
  const e = inv[id];
  if (!e) return 0;
  return firNeeded ? e.fir : e.n;
}

// Take `count` of an item out, using non-FIR copies first unless FIR is required.
export function invTake(inv, id, count, firNeeded) {
  const e = inv[id];
  if (!e || count <= 0) return 0;
  let took = 0;
  if (firNeeded) {
    took = Math.min(count, e.fir);
    e.fir -= took; e.n -= took;
  } else {
    const plain = Math.min(count, e.n - e.fir);
    const fir = Math.min(count - plain, e.fir);
    e.n -= plain + fir; e.fir -= fir; took = plain + fir;
  }
  if (e.n <= 0) delete inv[id];
  return took;
}

const isFirReq = r => (r.attributes || []).some(a => a.name === 'foundInRaid' && String(a.value) === 'true');

// The next level of every hideout station, and whether your inventory covers it.
export function hideoutPlan(data, settings, inv) {
  const levels = settings.stationLevels || {};
  const out = [];
  for (const st of data.hideoutStations || []) {
    const built = Number(levels[st.normalizedName] || 0);
    const next = (st.levels || []).find(l => l.level === built + 1);
    if (!next) continue;
    const items = [];
    let money = 0;
    for (const r of next.itemRequirements || []) {
      if (!r.item) continue;
      const need = r.count || r.quantity || 1;
      if (isCurrency(r.item)) { money += need; continue; }
      const fir = isFirReq(r);
      items.push({ id: r.item.id, need, fir, have: haveFor(inv, r.item.id, fir) });
    }
    const stations = (next.stationLevelRequirements || [])
      .filter(r => r.station && r.station.normalizedName !== st.normalizedName)
      .map(r => ({ name: r.station.name, level: r.level, met: Number(levels[r.station.normalizedName] || 0) >= r.level }));
    const traders = (next.traderRequirements || []).filter(r => r.trader?.name)
      .map(r => `${r.trader.name} ${r.requirementType === 'reputation' ? 'reputation' : 'loyalty'} ${r.value}`);
    const skills = (next.skillRequirements || []).filter(r => r.name).map(r => `${r.name} ${r.level}`);
    // A level that needs nothing at all (Stash 1) comes with the account: nothing to plan.
    if (!items.length && !money && !stations.length && !traders.length && !skills.length) continue;
    const itemsMet = items.filter(i => i.have >= i.need).length;
    const stationsMet = stations.every(s => s.met);
    out.push({
      station: st.name, normalizedName: st.normalizedName, level: next.level,
      items, money, stations, traders, skills,
      itemsMet, itemsReady: itemsMet === items.length, stationsMet,
      ready: itemsMet === items.length && stationsMet,
      progress: items.length ? items.reduce((s, i) => s + Math.min(1, i.have / i.need), 0) / items.length : 1,
    });
  }
  return out.sort((a, b) => b.ready - a.ready || b.stationsMet - a.stationsMet || b.progress - a.progress || a.station.localeCompare(b.station));
}

// Quests with item hand-ins, and how much of each your inventory covers.
// By default only open quests you hold at least one needed item for; { all: true } returns every
// matching quest, and { includeDone: true } keeps finished ones too (marked done).
export function questPlan(data, settings, inv, { all = false, includeDone = false } = {}) {
  const done = new Set(settings.completedTasks || []);
  const out = [];
  for (const t of data.tasks || []) {
    const isDone = done.has(t.id);
    if (isDone && !includeDone) continue;
    if (settings.faction !== 'Any' && t.factionName && t.factionName !== 'Any' && t.factionName !== settings.faction) continue;
    if (settings.kappaOnly && !t.kappaRequired) continue;
    const objs = (t.objectives || []).filter(o => HAND_IN_TYPES.has(o.type) && o.items?.length && !o.optional);
    if (!objs.length) continue;
    const parts = objs.map(o => {
      const fir = !!o.foundInRaid;
      const ids = o.items.map(x => x.id);
      const have = ids.reduce((s, id) => s + haveFor(inv, id, fir), 0);
      // For "any of these" hand-ins, show the one you hold most of.
      const show = ids.reduce((b, id) => (haveFor(inv, id, fir) > haveFor(inv, b, fir) ? id : b), ids[0]);
      return { ids, show, need: o.count || 1, fir, plant: o.type === 'plantItem', have, dogTagLevel: o.dogTagLevel || 0 };
    });
    if (!all && !parts.some(p => p.have > 0)) continue;
    const met = parts.filter(p => p.have >= p.need).length;
    const levelOk = !t.minPlayerLevel || settings.level >= t.minPlayerLevel;
    out.push({
      id: t.id, name: t.name, trader: t.trader?.name, wikiLink: t.wikiLink, minPlayerLevel: t.minPlayerLevel || 0,
      mapId: t.mapId || null, factionName: t.factionName, done: isDone,
      kappa: !!t.kappaRequired, parts, met, levelOk,
      ready: met === parts.length,
      progress: parts.reduce((s, p) => s + Math.min(1, p.have / p.need), 0) / parts.length,
    });
  }
  return out.sort((a, b) => a.done - b.done || b.ready - a.ready || b.levelOk - a.levelOk || b.progress - a.progress || a.minPlayerLevel - b.minPlayerLevel || a.name.localeCompare(b.name));
}

// ---------- Grouping quest lists ----------
export const GROUPINGS = [
  { key: 'progress', label: 'How close' },
  { key: 'trader', label: 'Trader' },
  { key: 'map', label: 'Map' },
  { key: 'level', label: 'Level' },
  { key: 'none', label: 'No groups' },
];
const TRADER_ORDER = ['Prapor', 'Therapist', 'Fence', 'Skier', 'Peacekeeper', 'Mechanic', 'Ragman', 'Jaeger', 'Ref', 'Lightkeeper', 'BTR Driver'];
const PROGRESS_GROUPS = [
  { key: 'ready', label: 'Ready to hand in', test: p => !p.done && p.ready },
  { key: 'almost', label: 'Almost there (half or more)', test: p => !p.done && p.progress >= 0.5 },
  { key: 'started', label: 'Started (have some items)', test: p => !p.done && p.progress > 0 },
  { key: 'none', label: 'Nothing collected yet', test: p => !p.done },
  { key: 'done', label: 'Completed', test: () => true },
];

export function progressGroup(p) {
  return PROGRESS_GROUPS.find(g => g.test(p)).key;
}

// Split quest plans into labelled groups, in a sensible order. mapName turns a map id into a name.
export function groupQuests(plans, by, mapName = () => null) {
  if (by === 'none') return [{ key: 'all', label: 'All quests', plans }];
  const groups = new Map();
  const put = (key, label, order, p) => {
    if (!groups.has(key)) groups.set(key, { key, label, order, plans: [] });
    groups.get(key).plans.push(p);
  };
  for (const p of plans) {
    if (by === 'progress') {
      const i = PROGRESS_GROUPS.findIndex(g => g.test(p));
      put(PROGRESS_GROUPS[i].key, PROGRESS_GROUPS[i].label, i, p);
    } else if (by === 'trader') {
      const name = p.trader || 'Other';
      const i = TRADER_ORDER.indexOf(name);
      put(name, name, i < 0 ? 100 : i, p);
    } else if (by === 'map') {
      const name = (p.mapId && mapName(p.mapId)) || null;
      put(name || 'any', name || 'Any map / hand-in only', name ? 0 : 1, p);
    } else if (by === 'level') {
      const lo = Math.floor(Math.max(0, (p.minPlayerLevel || 1) - 1) / 10) * 10 + 1;
      put(`l${lo}`, `Level ${lo} to ${lo + 9}`, lo, p);
    }
  }
  return [...groups.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

// Remove what a built hideout level or a handed-in quest used up.
export function useForHideout(inv, plan) {
  for (const i of plan.items) invTake(inv, i.id, i.need, i.fir);
  return inv;
}
export function useForQuest(inv, plan) {
  for (const p of plan.parts) {
    let left = p.need;
    for (const id of p.ids) { if (left <= 0) break; left -= invTake(inv, id, left, p.fir); }
  }
  return inv;
}

// ---------- Scan rows: counting across several screenshots ----------
// A scan row keeps how many it saw in each screenshot, split by where on screen:
//   shots = { [screenshotId]: { [window or "stash"]: count }, manual: count }.
// Normally everything adds up. When screenshots overlap (the stash panel or the same container window
// shows up again), "overlap" mode counts each window once: the biggest count seen for that window in any
// one screenshot, then adds the different windows together, plus anything typed in by hand.
// A count the person typed into the row (row.manual) always wins.
export const whereKey = w => String(w || 'stash').toLowerCase().replace(/\s+/g, ' ').trim() || 'stash';
const perWhere = v => (typeof v === 'number' ? { '': v } : v || {});

export function rowCount(row, overlap = false) {
  if (row.manual != null) return row.manual;
  const shots = row.shots || {};
  let fromShots = 0;
  const most = new Map();
  for (const [k, v] of Object.entries(shots)) {
    if (k === 'manual') continue;
    for (const [w, n] of Object.entries(perWhere(v))) {
      if (overlap) most.set(w, Math.max(most.get(w) || 0, n));
      else fromShots += n;
    }
  }
  if (overlap) for (const n of most.values()) fromShots += n;
  return Math.max(1, fromShots + (shots.manual || 0));
}

// Total seen in one screenshot (all windows together).
export const shotTotal = v => Object.values(perWhere(v)).reduce((a, b) => a + b, 0);

export function mergeShots(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (k === 'manual') { out.manual = (out.manual || 0) + v; continue; }
    const m = { ...perWhere(out[k]) };
    for (const [w, n] of Object.entries(perWhere(v))) m[w] = (m[w] || 0) + n;
    out[k] = m;
  }
  return out;
}

// How much of a row still has to go into the inventory: only the change since it was last added,
// so pressing "Add" twice, or adding again after scanning more screenshots, never double counts.
export function pendingForInventory(row) {
  return (row.count || 0) - (row.added || 0);
}
