// Loads items, quests, hideout and flea settings for one game mode, in the shape the page expects.
// 1st choice: the tarkov.dev GraphQL API.
// 2nd choice: the raw data files tarkov.dev publishes at json.tarkov.dev (same data, different layout),
//             converted here into the GraphQL shape. These kept working when the API was down.

const API = 'https://api.tarkov.dev/graphql';
const BACKUP = 'https://json.tarkov.dev';

export const QUERY = `query StashAdvisor($gm: GameMode) {
  items(gameMode: $gm) {
    id name shortName normalizedName width height basePrice avg24hPrice lastLowPrice changeLast48hPercent
    types iconLink wikiLink minLevelForFlea
    category { name parent { name } }
    sellFor { priceRUB vendor { name normalizedName } }
  }
  tasks(gameMode: $gm) {
    id name minPlayerLevel kappaRequired factionName wikiLink
    trader { name }
    map { id }
    objectives {
      id type optional maps { id }
      ... on TaskObjectiveItem { count foundInRaid dogTagLevel items { id } }
    }
  }
  hideoutStations(gameMode: $gm) {
    id name normalizedName
    levels {
      level
      itemRequirements { count quantity attributes { name value } item { id category { name parent { name } } } }
      stationLevelRequirements { station { normalizedName name } level }
      traderRequirements { trader { name } requirementType value }
      skillRequirements { name level }
    }
  }
  fleaMarket(gameMode: $gm) { enabled minPlayerLevel sellOfferFeeRate sellRequirementFeeRate }
}`;

const MIN_ITEMS = 1000; // anything less means a broken or partial response

function looksComplete(d) {
  return d && Array.isArray(d.items) && d.items.length >= MIN_ITEMS && Array.isArray(d.tasks) && Array.isArray(d.hideoutStations) && d.fleaMarket;
}

async function getJson(fetchImpl, url, init, timeoutMs) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${new URL(url).host} returned ${res.status}${body ? `: ${body.slice(0, 120)}` : ''}`);
  }
  return res.json();
}

export async function fromApi(mode, fetchImpl = fetch) {
  const json = await getJson(fetchImpl, API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { gm: mode } }),
  }, 20_000);
  const d = json?.data;
  if (!looksComplete(d)) throw new Error(json?.errors?.[0]?.message || 'API returned incomplete data');
  d.items = d.items.filter(i => i && i.name);
  return d;
}

// Convert json.tarkov.dev files (ids + separate English name tables) into the GraphQL shape.
export function convertBackup({ items, itemsEn, tasks, tasksEn, hideout, hideoutEn, traders, tradersEn }) {
  const tr = table => key => table?.data?.[key] ?? key;
  const tItem = tr(itemsEn), tTask = tr(tasksEn), tHide = tr(hideoutEn), tTrader = tr(tradersEn);

  const itemTable = items.data.items;
  const cats = items.data.itemCategories || {};
  const traderTable = traders.data || {};

  const category = id => {
    const c = cats[id];
    if (!c) return null;
    const p = c.parent ? cats[c.parent] : null;
    return { name: tItem(c.name), parent: p ? { name: tItem(p.name) } : null };
  };
  const vendor = id => {
    const t = traderTable[id];
    return t ? { name: tTrader(t.name), normalizedName: t.normalizedName } : { name: 'Trader', normalizedName: String(id) };
  };

  const outItems = Object.values(itemTable).map(i => ({
    id: i.id,
    name: tItem(i.name),
    shortName: tItem(i.shortName),
    normalizedName: i.normalizedName,
    width: i.width,
    height: i.height,
    basePrice: i.basePrice,
    avg24hPrice: i.avg24hPrice ?? null,
    lastLowPrice: i.lastLowPrice ?? null,
    changeLast48hPercent: i.changeLast48hPercent ?? null,
    types: i.types || [],
    iconLink: i.iconLink,
    wikiLink: i.wikiLink ?? null,
    minLevelForFlea: i.minLevelForFlea ?? 0,
    category: category(i.categories?.[0]),
    sellFor: (i.sellToTrader || []).map(s => ({ priceRUB: s.priceRUB, vendor: vendor(s.trader) })),
  })).filter(i => i.name);

  const itemId = x => (typeof x === 'string' ? x : x?.id);
  const outTasks = Object.values(tasks.data.tasks).map(t => ({
    id: t.id,
    name: tTask(t.name),
    minPlayerLevel: t.minPlayerLevel ?? 0,
    kappaRequired: !!t.kappaRequired,
    factionName: t.factionName || 'Any',
    wikiLink: t.wikiLink ?? null,
    trader: { name: tTrader(traderTable[t.trader]?.name ?? '') },
    map: t.map ? { id: itemId(t.map) } : null,
    objectives: (t.objectives || []).map(o => {
      const obj = { id: o.id, type: o.type, optional: !!o.optional, maps: (o.maps || []).map(itemId).filter(Boolean).map(id => ({ id })) };
      if (Array.isArray(o.items)) {
        obj.count = o.count ?? 1;
        obj.foundInRaid = !!o.foundInRaid;
        if (o.dogTagLevel) obj.dogTagLevel = o.dogTagLevel;
        obj.items = o.items.map(itemId).filter(Boolean).map(id => ({ id }));
      }
      return obj;
    }),
  }));

  const stationRef = id => {
    const st = hideout.data[id] || Object.values(hideout.data).find(x => x.id === id);
    return st ? { normalizedName: st.normalizedName, name: tHide(st.name) } : null;
  };
  // Backup skill ids look like "HideoutManagement"; make them read like the API's names.
  const skillName = n => String(n || '').replace(/([a-z])([A-Z])/g, '$1 $2');

  const outStations = Object.values(hideout.data).map(s => ({
    id: s.id,
    name: tHide(s.name),
    normalizedName: s.normalizedName,
    levels: (s.levels || []).map(l => ({
      level: l.level,
      itemRequirements: (l.itemRequirements || []).map(r => {
        const id = itemId(r.item);
        return {
          count: r.count ?? r.quantity ?? 1,
          quantity: r.quantity ?? r.count ?? 1,
          attributes: Object.entries(r.attributes || {}).map(([name, value]) => ({ name, value: String(value) })),
          item: { id, category: category(itemTable[id]?.categories?.[0]) },
        };
      }),
      stationLevelRequirements: (l.stationLevelRequirements || [])
        .map(r => ({ station: stationRef(r.station), level: r.level }))
        .filter(r => r.station),
      traderRequirements: (l.traderRequirements || []).map(r => ({
        trader: { name: tTrader(traderTable[r.trader]?.name ?? '') },
        requirementType: r.requirementType || 'level',
        value: r.value ?? r.level ?? 0,
      })),
      skillRequirements: (l.skillRequirements || []).map(r => ({ name: skillName(r.name || r.skill), level: r.level })),
    })),
  }));

  const f = items.data.fleaMarket || {};
  const d = {
    items: outItems,
    tasks: outTasks,
    hideoutStations: outStations,
    fleaMarket: { enabled: !!f.enabled, minPlayerLevel: f.minPlayerLevel ?? 15, sellOfferFeeRate: f.sellOfferFeeRate, sellRequirementFeeRate: f.sellRequirementFeeRate },
  };
  if (!looksComplete(d)) throw new Error('Backup data was incomplete');
  return d;
}

export async function fromBackup(mode, fetchImpl = fetch) {
  const m = mode === 'pve' ? 'pve' : 'regular';
  const files = ['items', 'items_en', 'tasks', 'tasks_en', 'hideout', 'hideout_en', 'traders', 'traders_en'];
  const [items, itemsEn, tasks, tasksEn, hideout, hideoutEn, traders, tradersEn] =
    await Promise.all(files.map(f => getJson(fetchImpl, `${BACKUP}/${m}/${f}`, {}, 30_000)));
  return convertBackup({ items, itemsEn, tasks, tasksEn, hideout, hideoutEn, traders, tradersEn });
}

// ---------- Maps: extracts, transits, bosses, raid length ----------
// Loaded separately from prices so a problem here never breaks the price list.

export const MAPS_QUERY = `query StashAdvisorMaps($gm: GameMode) {
  maps(gameMode: $gm) {
    id name normalizedName raidDuration players minPlayerLevel maxPlayerLevel wiki
    bosses { boss { name } spawnChance }
    extracts { name faction }
    transits { description map { name normalizedName } }
  }
}`;

// One shape for both sources; bosses grouped by name (Raiders, Rogues etc. come as many spawn groups).
export function tidyMaps(list) {
  return (list || []).filter(m => m && m.normalizedName).map(m => {
    const bosses = new Map();
    for (const b of m.bosses || []) {
      const name = b.boss?.name ?? b.name;
      if (!name) continue;
      const cur = bosses.get(name) || { name, chance: 0, groups: 0 };
      cur.chance = Math.max(cur.chance, Number(b.spawnChance) || 0);
      cur.groups++;
      bosses.set(name, cur);
    }
    const seen = new Set();
    const extracts = [];
    for (const e of m.extracts || []) {
      const key = `${e.faction}|${e.name}`;
      if (!e.name || seen.has(key)) continue;
      seen.add(key);
      extracts.push({ name: e.name, faction: e.faction || null });
    }
    return {
      id: m.id,
      name: m.name,
      normalizedName: m.normalizedName,
      raidDuration: m.raidDuration ?? null,
      players: m.players ?? null,
      minPlayerLevel: m.minPlayerLevel ?? 0,
      maxPlayerLevel: m.maxPlayerLevel ?? 100,
      wiki: m.wiki ?? null,
      bosses: [...bosses.values()].sort((a, b) => b.chance - a.chance || a.name.localeCompare(b.name)),
      extracts,
      transits: (m.transits || []).map(t => ({ description: t.description, to: t.map?.normalizedName ?? null })),
    };
  });
}

export function convertMaps({ maps, mapsEn }) {
  const t = key => mapsEn?.data?.[key] ?? key;
  const all = maps.data.maps || {};
  const mobs = maps.data.mobs || {};
  return Object.values(all).map(x => ({
    id: x.id,
    name: t(x.name),
    normalizedName: x.normalizedName,
    raidDuration: x.raidDuration,
    players: x.players,
    minPlayerLevel: x.minPlayerLevel,
    maxPlayerLevel: x.maxPlayerLevel,
    wiki: x.wiki,
    bosses: (x.bosses || []).map(b => ({ name: t(mobs[b.mob]?.name ?? b.mob), spawnChance: b.spawnChance })),
    extracts: (x.extracts || []).map(e => ({ name: t(e.name), faction: e.faction })),
    transits: (x.transits || []).map(tr => ({ description: t(tr.description), map: all[tr.map] ? { normalizedName: all[tr.map].normalizedName } : null })),
  }));
}

export async function loadMaps(mode, fetchImpl = fetch, { skipApi = false } = {}) {
  if (!skipApi) {
    try {
      const json = await getJson(fetchImpl, API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: MAPS_QUERY, variables: { gm: mode } }),
      }, 15_000);
      const list = json?.data?.maps;
      if (Array.isArray(list) && list.length) return tidyMaps(list);
    } catch { /* fall through to the backup files */ }
  }
  const m = mode === 'pve' ? 'pve' : 'regular';
  const [maps, mapsEn] = await Promise.all(['maps', 'maps_en'].map(f => getJson(fetchImpl, `${BACKUP}/${m}/${f}`, {}, 20_000)));
  return tidyMaps(convertMaps({ maps, mapsEn }));
}

// Netlify functions can return at most 6 MB, and the full data is about 5.6 MB.
// Drop what the page never uses: every trader offer except the best one (the page only uses the best),
// quest objectives that are not item hand-ins, and item slugs.
const HAND_IN = new Set(['giveItem', 'plantItem']);
export function compact(d) {
  for (const i of d.items) {
    let best = null;
    for (const s of i.sellFor || []) {
      if (s.vendor?.normalizedName === 'flea-market' || !s.priceRUB) continue;
      if (!best || s.priceRUB > best.priceRUB) best = s;
    }
    i.sellFor = best ? [best] : [];
    delete i.normalizedName;
  }
  for (const t of d.tasks) {
    // Where the quest happens: its own map, or the one map all its objectives point at. Null = any map.
    const objMaps = [...new Set((t.objectives || []).flatMap(o => (o.maps || []).map(m => m?.id)).filter(Boolean))];
    t.mapId = t.map?.id || (objMaps.length === 1 ? objMaps[0] : null);
    delete t.map;
    t.objectives = (t.objectives || []).filter(o => HAND_IN.has(o.type) && o.items?.length);
    for (const o of t.objectives) delete o.maps;
  }
  return d;
}

// Try the API, then the backup files. Throws with both reasons if neither works.
// Map details are added on top; if they fail, prices still load (with an empty map list).
export async function loadFresh(mode, fetchImpl = fetch) {
  let result;
  try {
    result = { data: compact(await fromApi(mode, fetchImpl)), source: 'api' };
  } catch (apiErr) {
    try {
      result = { data: compact(await fromBackup(mode, fetchImpl)), source: 'backup' };
    } catch (backupErr) {
      throw new Error(`tarkov.dev API: ${apiErr.message}. Backup files: ${backupErr.message}`);
    }
  }
  result.data.maps = await loadMaps(mode, fetchImpl, { skipApi: result.source === 'backup' }).catch(() => []);
  return result;
}
