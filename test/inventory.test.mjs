import assert from 'node:assert/strict';
import { data as base } from './mock-data.mjs';
import { DEFAULT_SETTINGS, rowCount, mergeShots, shotTotal, whereKey, pendingForInventory, groupQuests, progressGroup, invAdd, invSet, inventoryDiff, invTake, haveFor, hideoutPlan, questPlan, useForHideout, useForQuest } from '../public/logic.js';

const S = (o = {}) => ({ ...DEFAULT_SETTINGS, stationLevels: {}, completedTasks: [], ...o });
// Add a second station so station-level requirements can be checked.
const data = structuredClone(base);
data.hideoutStations.push({ id: 'h2', name: 'Vents', normalizedName: 'vents', levels: [
  { level: 1, itemRequirements: [{ count: 1, item: { id: 'gpu' }, attributes: [{ name: 'foundInRaid', value: 'true' }] }],
    stationLevelRequirements: [{ station: { normalizedName: 'lavatory', name: 'Lavatory' }, level: 1 }],
    traderRequirements: [{ trader: { name: 'Mechanic' }, requirementType: 'level', value: 2 }],
    skillRequirements: [{ name: 'Hideout Management', level: 5 }] },
] });

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };

t('adding stacks counts and FIR, never more FIR than total', () => {
  const inv = {};
  invAdd(inv, 'bolts', 3, 0);
  invAdd(inv, 'bolts', 2, 2);
  assert.deepEqual(inv.bolts, { n: 5, fir: 2 });
  invSet(inv, 'bolts', 1, 4);
  assert.deepEqual(inv.bolts, { n: 1, fir: 1 });
  invSet(inv, 'bolts', 0, 0);
  assert.equal(inv.bolts, undefined);
});
t('taking items uses non-FIR copies first unless FIR is required', () => {
  const inv = { salewa: { n: 5, fir: 2 } };
  assert.equal(invTake(inv, 'salewa', 3, false), 3);
  assert.deepEqual(inv.salewa, { n: 2, fir: 2 });
  assert.equal(invTake(inv, 'salewa', 5, true), 2);
  assert.equal(inv.salewa, undefined);
});
t('FIR requirements only count FIR copies', () => {
  const inv = { gpu: { n: 3, fir: 1 } };
  assert.equal(haveFor(inv, 'gpu', true), 1);
  assert.equal(haveFor(inv, 'gpu', false), 3);
});
t('hideout: next level is ready when items are in the inventory', () => {
  const plans = hideoutPlan(data, S(), { bolts: { n: 1, fir: 0 } });
  const lav = plans.find(p => p.normalizedName === 'lavatory');
  assert.equal(lav.level, 1);
  assert.ok(lav.ready);
  assert.equal(plans[0].normalizedName, 'lavatory', 'ready ones come first');
});
t('hideout: money is listed, not counted as a missing item', () => {
  const lav = hideoutPlan(data, S({ stationLevels: { lavatory: 1 } }), { bolts: { n: 2, fir: 0 } }).find(p => p.normalizedName === 'lavatory');
  assert.equal(lav.level, 2);
  assert.equal(lav.money, 100000);
  assert.ok(lav.ready);
});
t('hideout: blocked until the other area is built; trader and skill needs listed', () => {
  const inv = { gpu: { n: 1, fir: 1 } };
  let v = hideoutPlan(data, S(), inv).find(p => p.normalizedName === 'vents');
  assert.ok(v.itemsReady && !v.stationsMet && !v.ready);
  assert.deepEqual(v.traders, ['Mechanic loyalty 2']);
  assert.deepEqual(v.skills, ['Hideout Management 5']);
  v = hideoutPlan(data, S({ stationLevels: { lavatory: 1 } }), inv).find(p => p.normalizedName === 'vents');
  assert.ok(v.ready);
});
t('hideout: non-FIR copy does not satisfy a FIR need', () => {
  const v = hideoutPlan(data, S({ stationLevels: { lavatory: 1 } }), { gpu: { n: 1, fir: 0 } }).find(p => p.normalizedName === 'vents');
  assert.equal(v.ready, false);
});
t('hideout: fully built areas drop out', () => {
  const plans = hideoutPlan(data, S({ stationLevels: { lavatory: 2, vents: 1 } }), {});
  assert.equal(plans.length, 0);
});
t('quests: only quests you hold something for; ready ones first', () => {
  const inv = { gpu: { n: 2, fir: 0 }, salewa: { n: 3, fir: 1 } };
  const plans = questPlan(data, S({ level: 25 }), inv);
  assert.deepEqual(plans.map(p => p.name), ['Farming Part 4', 'Shortage']);
  assert.ok(plans[0].ready);
  assert.equal(plans[1].ready, false, 'Shortage needs FIR Salewas');
  assert.equal(plans[1].parts[0].have, 1);
});
t('quests: done and other-faction quests are left out; level lock is flagged', () => {
  const inv = { gpu: { n: 2, fir: 0 }, bolts: { n: 9, fir: 0 } };
  assert.equal(questPlan(data, S({ completedTasks: ['t2'], faction: 'BEAR' }), inv).length, 0);
  assert.deepEqual(questPlan(data, S({ completedTasks: ['t2'], faction: 'USEC' }), inv).map(p => p.id), ['t3']);
  const low = questPlan(data, S({ level: 10, faction: 'BEAR' }), inv).find(p => p.id === 't2');
  assert.equal(low.levelOk, false);
});
t('handing in and building take the right items out', () => {
  const inv = { gpu: { n: 3, fir: 1 }, bolts: { n: 2, fir: 0 } };
  const q = questPlan(data, S({ level: 25 }), inv).find(p => p.id === 't2');
  useForQuest(inv, q);
  assert.deepEqual(inv.gpu, { n: 1, fir: 1 });
  const lav = hideoutPlan(data, S(), inv).find(p => p.normalizedName === 'lavatory');
  useForHideout(inv, lav);
  assert.deepEqual(inv.bolts, { n: 1, fir: 0 });
});

t('hideout: a level that needs nothing (Stash 1) is skipped', () => {
  const d = structuredClone(data);
  d.hideoutStations.push({ id: 'h3', name: 'Stash', normalizedName: 'stash', levels: [{ level: 1, itemRequirements: [] }] });
  assert.equal(hideoutPlan(d, S(), {}).some(p => p.normalizedName === 'stash'), false);
});
t('quests: "any of these" shows the item you actually hold', () => {
  const d = structuredClone(data);
  d.tasks.push({ id: 't9', name: 'Any meds', factionName: 'Any', trader: { name: 'Therapist' },
    objectives: [{ id: 'o9', type: 'giveItem', count: 2, foundInRaid: false, items: [{ id: 'gpu' }, { id: 'salewa' }] }] });
  const p = questPlan(d, S(), { salewa: { n: 2, fir: 0 } }).find(x => x.id === 't9');
  assert.equal(p.parts[0].show, 'salewa');
  assert.ok(p.ready);
});

t('quests: all=true includes quests with nothing collected; includeDone keeps finished ones', () => {
  const s = S({ completedTasks: ['t1'], faction: 'BEAR' });
  assert.deepEqual(questPlan(data, s, {}, { all: true }).map(p => p.id), ['t2']);
  const withDone = questPlan(data, s, {}, { all: true, includeDone: true });
  assert.deepEqual(withDone.map(p => [p.id, p.done]), [['t2', false], ['t1', true]]);
});
t('groups: by progress, trader, map and level', () => {
  const d = structuredClone(data);
  d.tasks[0].mapId = 'm-customs';
  const plans = questPlan(d, S({ completedTasks: ['t3'], level: 30 }), { gpu: { n: 1, fir: 0 }, salewa: { n: 3, fir: 3 } }, { all: true, includeDone: true });
  const by = key => groupQuests(plans, key, id => (id === 'm-customs' ? 'Customs' : null)).map(g => `${g.label}:${g.plans.map(p => p.id).join(',')}`);
  assert.deepEqual(by('progress'), ['Ready to hand in:t1', 'Almost there (half or more):t2', 'Completed:t3']);
  assert.deepEqual(by('trader'), ['Therapist:t1', 'Peacekeeper:t3', 'Mechanic:t2']);
  assert.deepEqual(by('map'), ['Customs:t1', 'Any map / hand-in only:t2,t3']);
  assert.deepEqual(by('level'), ['Level 1 to 10:t1,t3', 'Level 11 to 20:t2']);
  assert.equal(groupQuests(plans, 'none').length, 1);
  assert.equal(progressGroup(plans.find(p => p.id === 't2')), 'almost');
});

t('scan rows: counts from several screenshots add up, or count once when they overlap', () => {
  const row = { shots: mergeShots({ a: 1 }, { b: 1 }) };
  assert.equal(rowCount(row, false), 2);
  assert.equal(rowCount(row, true), 1);
  const stacks = { shots: { a: 30, b: 60, manual: 5 } };
  assert.equal(rowCount(stacks, false), 95);
  assert.equal(rowCount(stacks, true), 65, 'overlap: biggest screenshot plus typed-in');
  assert.equal(rowCount({ shots: { a: 3 }, manual: 1 }, false), 1, 'a typed count wins');
});
t('scan rows: overlap counts each window once, and different windows add up', () => {
  // The stash panel shows 1 Tri-Zip in three screenshots; the Junk window shows 25 tags in two.
  let row = { shots: {} };
  row.shots = mergeShots(row.shots, { a: { stash: 1 } });
  row.shots = mergeShots(row.shots, { b: { stash: 1 } });
  row.shots = mergeShots(row.shots, { c: { stash: 1 } });
  assert.equal(rowCount(row, true), 1);
  assert.equal(rowCount(row, false), 3);
  const tags = { shots: mergeShots({ a: { junk: 25 } }, { b: { junk: 25, 'osprey mk4a (a)': 2 } }) };
  assert.equal(rowCount(tags, true), 27, 'Junk once (25) plus the 2 in the Osprey');
  assert.equal(shotTotal(tags.shots.b), 27);
  assert.equal(whereKey('  Osprey   MK4A (A) '), 'osprey mk4a (a)');
  assert.equal(whereKey(''), 'stash');
});
t('scan rows: two entries for the same window in one screenshot add up', () => {
  const row = { shots: mergeShots({ a: { junk: 2 } }, { a: { junk: 3 } }) };
  assert.equal(rowCount(row, true), 5);
});
t('scan rows: adding to the inventory twice only adds the difference', () => {
  const row = { count: 3, added: 0 };
  assert.equal(pendingForInventory(row), 3);
  row.added = 3;
  assert.equal(pendingForInventory(row), 0);
  row.count = 5;
  assert.equal(pendingForInventory(row), 2);
  row.count = 1;
  assert.equal(pendingForInventory(row), -2, 'lowering the count takes items back out');
});

t('replace preview lists new, changed and removed items', () => {
  const inv = { a: { n: 5, fir: 0, t: 1 }, b: { n: 2, fir: 2 }, c: { n: 1, fir: 0 }, d: { n: 3, fir: 0 } };
  const rows = [{ item: { id: 'a' }, count: 5, fir: false }, { item: { id: 'b' }, count: 4, fir: true }, { item: { id: 'e' }, count: 10, fir: true },
    { item: { id: 'd' }, count: 2, fir: true }, { item: { id: 'd' }, count: 1, fir: false }, { item: null, count: 3 }];
  const { next, changes } = inventoryDiff(inv, rows);
  assert.deepEqual(next, { a: { n: 5, fir: 0 }, b: { n: 4, fir: 4 }, e: { n: 10, fir: 10 }, d: { n: 3, fir: 2 } });
  assert.deepEqual(changes.map(c => c.id), ['e', 'b', 'c', 'd'], 'a is unchanged; biggest change first');
  assert.deepEqual(changes.find(c => c.id === 'c'), { id: 'c', before: 1, after: 0, firBefore: 0, firAfter: 0 });
  assert.deepEqual(changes.find(c => c.id === 'd'), { id: 'd', before: 3, after: 3, firBefore: 0, firAfter: 2 });
});

console.log(`\ninventory: ${passed} tests passed`);
