import assert from 'node:assert/strict';
import { convertBackup, compact } from '../netlify/lib/tarkov-data.mjs';
import { makeHandler } from '../netlify/functions/data.mjs';
import { DEFAULT_SETTINGS, buildNeeds, decide, isCurrency } from '../public/logic.js';

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

// ---- A tiny backup dataset in json.tarkov.dev's layout (ids + separate English tables) ----
const RUB = 'rub1', LEDX = 'ledx1', THER = 'trader-ther', MECH = 'trader-mech';
const filler = Object.fromEntries(Array.from({ length: 1000 }, (_, n) => [`f${n}`, { id: `f${n}`, name: `f${n} Name`, shortName: `f${n} ShortName`, width: 1, height: 1, basePrice: 1, types: [], categories: ['cat-barter'] }]));
const backup = {
  items: { data: {
    items: {
      [LEDX]: { id: LEDX, name: `${LEDX} Name`, shortName: `${LEDX} ShortName`, normalizedName: 'ledx', width: 1, height: 1, basePrice: 200000, lastLowPrice: 880000, avg24hPrice: 900000, types: ['meds'], iconLink: 'i', minLevelForFlea: 0, categories: ['cat-med', 'cat-item'],
        sellToTrader: [{ trader: MECH, priceRUB: 100000 }, { trader: THER, priceRUB: 140000 }] },
      [RUB]: { id: RUB, name: `${RUB} Name`, shortName: `${RUB} ShortName`, width: 1, height: 1, basePrice: 1, types: [], categories: ['cat-money', 'cat-item'] },
      ...filler,
    },
    itemCategories: {
      'cat-med': { id: 'cat-med', name: 'cat-med Name', parent: 'cat-item' },
      'cat-money': { id: 'cat-money', name: 'cat-money Name', parent: 'cat-item' },
      'cat-barter': { id: 'cat-barter', name: 'cat-barter Name', parent: 'cat-item' },
      'cat-item': { id: 'cat-item', name: 'cat-item Name', parent: null },
    },
    fleaMarket: { enabled: true, minPlayerLevel: 15, sellOfferFeeRate: 0.05, sellRequirementFeeRate: 0.05 },
  } },
  itemsEn: { data: { [`${LEDX} Name`]: 'LEDX Skin Transilluminator', [`${LEDX} ShortName`]: 'LEDX', [`${RUB} Name`]: 'Roubles', [`${RUB} ShortName`]: 'RUB', 'cat-med Name': 'Medical supplies', 'cat-money Name': 'Money', 'cat-item Name': 'Item', 'cat-barter Name': 'Barter item' } },
  tasks: { data: { tasks: {
    q1: { id: 'q1', name: 'q1 name', trader: THER, factionName: 'Any', kappaRequired: true, minPlayerLevel: 5, wikiLink: 'w',
      objectives: [
        { id: 'o1', type: 'giveItem', count: 2, optional: false, foundInRaid: true, items: [LEDX] },
        { id: 'o2', type: 'visit', optional: false, maps: ['map-customs'] },
        { id: 'o3', type: 'giveItem', count: 5, optional: false, foundInRaid: true, dogTagLevel: 15, items: ['59f32bb586f774757e1e8442'] },
      ] },
  } } },
  tasksEn: { data: { 'q1 name': 'Medical Help' } },
  hideout: { data: {
    h1: { id: 'h1', name: 'area_med_name', normalizedName: 'medstation', levels: [
      { level: 1, itemRequirements: [{ item: LEDX, count: 1, attributes: { foundInRaid: true } }, { item: RUB, count: 50000, attributes: {} }] },
    ] },
  } },
  hideoutEn: { data: { area_med_name: 'Medstation' } },
  traders: { data: { [THER]: { id: THER, name: `${THER} Nickname`, normalizedName: 'therapist' }, [MECH]: { id: MECH, name: `${MECH} Nickname`, normalizedName: 'mechanic' } } },
  tradersEn: { data: { [`${THER} Nickname`]: 'Therapist', [`${MECH} Nickname`]: 'Mechanic' } },
};

const d = compact(convertBackup(structuredClone(backup)));
const ledx = d.items.find(i => i.id === LEDX);
const rub = d.items.find(i => i.id === RUB);

await t('backup: English names, categories and traders are filled in', () => {
  assert.equal(ledx.name, 'LEDX Skin Transilluminator');
  assert.equal(ledx.shortName, 'LEDX');
  assert.deepEqual(ledx.category, { name: 'Medical supplies', parent: { name: 'Item' } });
  assert.ok(isCurrency(rub));
});
await t('compact keeps only the best trader offer', () => {
  assert.deepEqual(ledx.sellFor, [{ priceRUB: 140000, vendor: { name: 'Therapist', normalizedName: 'therapist' } }]);
});
await t('quests: names, trader, and only hand-in objectives kept', () => {
  const q = d.tasks[0];
  assert.equal(q.name, 'Medical Help');
  assert.equal(q.trader.name, 'Therapist');
  assert.deepEqual(q.objectives[0], { id: 'o1', type: 'giveItem', optional: false, count: 2, foundInRaid: true, items: [{ id: LEDX }] });
  assert.equal(q.objectives.length, 2);
});
await t('quests: dog tag minimum level and the quest map are kept', () => {
  const q = d.tasks[0];
  assert.equal(q.objectives[1].dogTagLevel, 15);
  assert.equal(q.mapId, 'map-customs');
});
await t('hideout: FIR flag converted, money still recognised', () => {
  const reqs = d.hideoutStations[0].levels[0].itemRequirements;
  assert.equal(d.hideoutStations[0].name, 'Medstation');
  assert.deepEqual(reqs[0].attributes, [{ name: 'foundInRaid', value: 'true' }]);
  assert.ok(isCurrency(reqs[1].item));
});
await t('converted data drives the keep/sell logic', () => {
  const s = { ...DEFAULT_SETTINGS };
  const v = decide(ledx, 4, s, d.fleaMarket, buildNeeds(d, s));
  assert.equal(v.verdict, 'KEEP_SOME');
  assert.equal(v.keep, 3); // 2 for the quest + 1 for the hideout
});
await t('incomplete backup is rejected', () => {
  const broken = structuredClone(backup);
  broken.items.data.items = { [LEDX]: broken.items.data.items[LEDX] };
  assert.throws(() => convertBackup(broken), /incomplete/);
});

// ---- Maps ----
const mapsBackup = {
  maps: { data: {
    maps: {
      gz: { id: 'gz', name: 'gz Name', normalizedName: 'ground-zero', raidDuration: 30, players: '9-10', minPlayerLevel: 0, maxPlayerLevel: 20, wiki: 'w',
        bosses: [], extracts: [{ name: 'ex_a', faction: 'pmc' }, { name: 'ex_a', faction: 'pmc' }, { name: 'ex_b', faction: 'shared' }],
        transits: [{ description: 'TR_1', map: 'st' }] },
      gz21: { id: 'gz21', name: 'gz21 Name', normalizedName: 'ground-zero-21', raidDuration: 30, players: '9-12', minPlayerLevel: 0, maxPlayerLevel: 100,
        bosses: [{ mob: 'raider', spawnChance: 0.3 }, { mob: 'raider', spawnChance: 0.6 }, { mob: 'priest', spawnChance: 0.02 }], extracts: [{ name: 'ex_c' }], transits: [] },
      st: { id: 'st', name: 'st Name', normalizedName: 'streets-of-tarkov', bosses: [], extracts: [], transits: [] },
    },
    mobs: { raider: { name: 'raider' }, priest: { name: 'priest' } },
  } },
  mapsEn: { data: { 'gz Name': 'Ground Zero', 'gz21 Name': 'Ground Zero 21+', 'st Name': 'Streets of Tarkov', ex_a: 'Emercom Checkpoint', ex_b: 'Scav Checkpoint (Co-op)', ex_c: 'Mira Ave', TR_1: 'Transit to Streets of Tarkov', raider: 'Raider', priest: 'Cultist Priest' } },
};
const { convertMaps, tidyMaps } = await import('../netlify/lib/tarkov-data.mjs');
const { pickMapData, MAP_LIST } = await import('../public/maps.js');
const maps = tidyMaps(convertMaps(mapsBackup));
const gz = maps.find(m => m.normalizedName === 'ground-zero');
const gz21 = maps.find(m => m.normalizedName === 'ground-zero-21');

await t('maps: English names, duplicate extracts dropped, transits point at a map', () => {
  assert.equal(gz.name, 'Ground Zero');
  assert.deepEqual(gz.extracts, [{ name: 'Emercom Checkpoint', faction: 'pmc' }, { name: 'Scav Checkpoint (Co-op)', faction: 'shared' }]);
  assert.deepEqual(gz.transits, [{ description: 'Transit to Streets of Tarkov', to: 'streets-of-tarkov' }]);
  assert.deepEqual(gz21.extracts, [{ name: 'Mira Ave', faction: null }]);
});
await t('maps: boss spawn groups merged, highest chance kept, sorted by chance', () => {
  assert.deepEqual(gz21.bosses, [{ name: 'Raider', chance: 0.6, groups: 2 }, { name: 'Cultist Priest', chance: 0.02, groups: 1 }]);
});
await t('maps: the API shape (boss { name }) gives the same result', () => {
  const api = tidyMaps([{ normalizedName: 'x', name: 'X', bosses: [{ boss: { name: 'Killa' }, spawnChance: 0.6 }], extracts: [], transits: [{ description: 'To Y', map: { normalizedName: 'y' } }] }]);
  assert.deepEqual(api[0].bosses, [{ name: 'Killa', chance: 0.6, groups: 1 }]);
  assert.equal(api[0].transits[0].to, 'y');
});
await t('maps: Ground Zero picks the version for the player level', () => {
  const entry = MAP_LIST.find(m => m.key === 'ground-zero');
  assert.equal(pickMapData(entry, maps, 15).normalizedName, 'ground-zero');
  assert.equal(pickMapData(entry, maps, 30).normalizedName, 'ground-zero-21');
  assert.equal(pickMapData(MAP_LIST.find(m => m.key === 'customs'), maps, 30), null, 'missing map data is null, not an error');
});
await t('maps: every map in the list has an image file', async () => {
  const { existsSync } = await import('node:fs');
  for (const m of MAP_LIST) assert.ok(existsSync(new URL(`../public/maps/${m.key}.webp`, import.meta.url)), m.key);
});

// ---- The /api/data function ----
function fakeStore(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { m, get: async k => m.get(k) ?? null, setJSON: async (k, v) => { m.set(k, structuredClone(v)); } };
}
const req = (mode = 'regular') => new Request(`http://x/api/data/${mode}`);
const NOW = 1_000_000_000;
const snapAt = (ago, tag = 'old') => ({ savedAt: NOW - ago, source: 'api', data: { tag, items: [1] } });

await t('fresh saved copy is served without calling tarkov.dev', async () => {
  let calls = 0;
  const store = fakeStore({ 'snapshot-regular': snapAt(60_000) });
  const h = makeHandler({ getStore: async () => store, load: async () => { calls++; }, now: () => NOW });
  const j = await (await h(req())).json();
  assert.equal(calls, 0);
  assert.equal(j.data.tag, 'old');
  assert.equal(j.stale, false);
});
await t('old saved copy is refreshed and the new one saved', async () => {
  const store = fakeStore({ 'snapshot-pve': snapAt(60 * 60_000) });
  let asked;
  const h = makeHandler({ getStore: async () => store, load: async m => { asked = m; return { data: { tag: 'new' }, source: 'backup' }; }, now: () => NOW });
  const j = await (await h(req('pve'))).json();
  assert.equal(asked, 'pve');
  assert.equal(j.data.tag, 'new');
  assert.equal(j.source, 'backup');
  assert.equal(store.m.get('snapshot-pve').data.tag, 'new');
});
await t('tarkov.dev fully down: last good copy is served, marked stale', async () => {
  const store = fakeStore({ 'snapshot-regular': snapAt(5 * 60 * 60_000) });
  const h = makeHandler({ getStore: async () => store, load: async () => { throw new Error('both down'); }, now: () => NOW });
  const r = await h(req());
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.stale, true);
  assert.equal(j.problem, 'both down');
  assert.equal(j.data.tag, 'old');
});
await t('nothing saved and tarkov.dev down: clear 503', async () => {
  const h = makeHandler({ getStore: async () => fakeStore(), load: async () => { throw new Error('both down'); }, now: () => NOW });
  const r = await h(req());
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /both down/);
});
await t('storage broken: still serves a live load', async () => {
  const h = makeHandler({ getStore: async () => { throw new Error('no blobs'); }, load: async () => ({ data: { tag: 'live' }, source: 'api' }), now: () => NOW });
  assert.equal((await (await h(req())).json()).data.tag, 'live');
});
await t('anything but pve means PvP', async () => {
  let asked;
  const h = makeHandler({ getStore: async () => fakeStore(), load: async m => { asked = m; return { data: {}, source: 'api' }; }, now: () => NOW });
  await h(req('../../etc'));
  assert.equal(asked, 'regular');
});

console.log(`\ndata function: ${passed} checks passed`);
