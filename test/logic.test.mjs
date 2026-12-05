import assert from 'node:assert/strict';
import { data } from './mock-data.mjs';
import { DEFAULT_SETTINGS, buildNeeds, buildMatcher, decide, fleaFee, priceInfo, callDiffers } from '../public/logic.js';

const S = (o = {}) => ({ ...DEFAULT_SETTINGS, ...o });
const byId = id => data.items.find(i => i.id === id);
let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };

t('flea fee is positive and smaller than price for a normal item', () => {
  const fee = fleaFee(byId('ledx'), 880000, data.fleaMarket);
  assert.ok(fee > 0 && fee < 880000, `fee ${fee}`);
});
t('Intel Center 3 lowers the fee by about 30%', () => {
  const a = fleaFee(byId('gpu'), 510000, data.fleaMarket);
  const b = fleaFee(byId('gpu'), 510000, data.fleaMarket, { intelCenter3: true });
  assert.ok(Math.abs(b / a - 0.7) < 0.01, `${a} -> ${b}`);
});
t('LEDX with no quest use: sell on flea', () => {
  const s = S();
  const v = decide(byId('ledx'), 1, s, data.fleaMarket, buildNeeds(data, s));
  assert.equal(v.verdict, 'SELL_FLEA');
});
t('Below flea level: falls back to trader', () => {
  const s = S({ level: 10 });
  const v = decide(byId('ledx'), 1, s, data.fleaMarket, buildNeeds(data, s));
  assert.equal(v.verdict, 'SELL_TRADER');
  assert.match(v.reasons.join(' '), /level 15/);
});
t('Salewa needed for Shortage: keep 3, sell the 4th (findItem not double counted)', () => {
  const s = S();
  const v = decide(byId('salewa'), 4, s, data.fleaMarket, buildNeeds(data, s));
  assert.equal(v.verdict, 'KEEP_SOME');
  assert.equal(v.keep, 3);
  assert.equal(v.sell, 1);
});
t('Non-FIR Salewa gets a FIR warning', () => {
  const s = S();
  const v = decide(byId('salewa'), 1, s, data.fleaMarket, buildNeeds(data, s), { fir: false });
  assert.match(v.reasons.join(' '), /Found in Raid/);
});
t('Completed quest releases its items', () => {
  const s = S({ completedTasks: ['t1'] });
  const v = decide(byId('salewa'), 2, s, data.fleaMarket, buildNeeds(data, s));
  assert.notEqual(v.verdict, 'KEEP');
});
t('Faction filter: BEAR ignores USEC-only quest, hideout still needs bolts', () => {
  const s = S({ faction: 'BEAR' });
  const needs = buildNeeds(data, s);
  assert.equal(needs.get('bolts').filter(n => n.kind === 'quest').length, 0);
  assert.equal(needs.get('bolts').filter(n => n.kind === 'hideout').length, 2);
});
t('Built hideout levels and money are not counted', () => {
  const s = S({ faction: 'BEAR', stationLevels: { lavatory: 2 } });
  const needs = buildNeeds(data, s);
  assert.equal(needs.get('bolts'), undefined);
  assert.equal(needs.get('rub'), undefined);
});
t('noFlea gun goes to trader with a gear hint', () => {
  const s = S();
  const v = decide(byId('m4'), 1, s, data.fleaMarket, buildNeeds(data, s));
  assert.equal(v.verdict, 'SELL_TRADER');
  assert.match(v.reasons.join(' '), /Gear/);
});
t('Cheap food gets a keep-for-raids hint', () => {
  const s = S();
  const v = decide(byId('tush'), 1, s, data.fleaMarket, buildNeeds(data, s));
  assert.match(v.reasons.join(' '), /consumable/);
});
t('Currency is never sold', () => {
  const s = S();
  assert.equal(decide(byId('rub'), 50000, s, data.fleaMarket, buildNeeds(data, s)).label, 'Currency');
});
t('Per-slot value divides by item size', () => {
  const p = priceInfo(byId('tri'), S(), data.fleaMarket);
  assert.equal(p.perSlot, Math.round(p.best / 25));
});
const match = buildMatcher(data.items);
t('Matcher: exact short name', () => assert.equal(match('LEDX').item.id, 'ledx'));
t('Matcher: prefers base item over preset for shared short name', () => assert.equal(match('M4A1').item.id, 'm4'));
t('Matcher: a guess that fits the tile text is used', () => assert.equal(match('GPU', 'Graphics card').how, 'short name'));
t('Matcher: a guess the tile text does not support is only a flagged fallback', () => {
  const m = match('xx', 'Graphics card');
  assert.equal(m.item.id, 'gpu');
  assert.equal(m.how, 'guess');
});
t('Matcher: OCR typo still matches', () => assert.equal(match('Tushonca').item.id, 'tush'));
t('Matcher: junk is rejected', () => assert.equal(match('qqzz').item, null));

// Dog tags: many versions share one name, and tiles show a player nickname, not a short name.
const tagItems = [
  ...data.items,
  { id: 'tag-bear-eod', name: 'Dogtag BEAR', shortName: 'BEAR', types: ['barter'] },
  { id: '59f32bb586f774757e1e8442', name: 'Dogtag BEAR', shortName: 'BEAR', types: ['barter'] },
  { id: '59f32c3b86f77472a31742f0', name: 'Dogtag USEC', shortName: 'USEC', types: ['barter'] },
  { id: 'customdogtags12345678910', name: 'Dogtag', shortName: 'Dogtag', types: ['preset'] },
];
const tagMatch = buildMatcher(tagItems);
t('Dog tags: faction picks the standard BEAR / USEC item', () => {
  assert.equal(tagMatch('Dogtag BEAR', 'Dogtag BEAR').item.id, '59f32bb586f774757e1e8442');
  assert.equal(tagMatch('Dogtag USEC', '').item.id, '59f32c3b86f77472a31742f0');
  assert.equal(tagMatch('usec dog tag', '').item.id, '59f32c3b86f77472a31742f0');
});
t('Dog tags: a nickname label still matches when the guess says dog tag', () => {
  assert.equal(tagMatch('Killa_Hunter99', 'Dogtag BEAR').item.id, '59f32bb586f774757e1e8442');
});
t('Dog tags: unknown faction falls back to the plain Dogtag item', () => {
  assert.equal(tagMatch('Dogtag', '').item.id, 'customdogtags12345678910');
});
t('Dog tags: "Bear" as part of another name is not a dog tag', () => {
  assert.notEqual(tagMatch('Bolts', 'Bolts').how, 'dog tag');
});

// Real misreads from a gear-screen scan.
const keyItems = [
  ...tagItems,
  { id: 'labs', name: 'TerraGroup Labs access keycard', shortName: 'Access', types: ['keys'] },
  { id: 'tgkey', name: 'TerraGroup meeting room key', shortName: 'TG meeting', types: ['keys'] },
  { id: 'thicc', name: 'THICC Weapon case', shortName: 'THICC', types: ['container'] },
];
const km = buildMatcher(keyItems);
t('Matcher: "TG meetin" is the meeting room key even when the AI guessed a Labs keycard', () => {
  assert.equal(km('TG meetin', 'TerraGroup Labs access keycard').item.id, 'tgkey');
});
t('Matcher: a dog tag nickname is never a THICC case', () => {
  assert.equal(km('Thiccie_S', 'Dogtag', { dogtag: true }).how, 'dog tag');
  assert.equal(km('Thiccie_S', '', { dogtag: true }).item.id, 'customdogtags12345678910');
  assert.notEqual(km('Thiccie_S', '').item?.id, 'thicc', 'a longer nickname does not fuzzy-match THICC');
  assert.equal(km('Thiccie_S', 'THICC Weapon case').how, 'guess', 'a bare guess is flagged for checking');
});
t('Matcher: the dogtag flag keeps the faction', () => {
  assert.equal(km('Dogtag USEC', '', { dogtag: true }).item.id, '59f32c3b86f77472a31742f0');
});

t('look-alikes only need a check when the call or the money differs', () => {
  const noFlea = { enabled: false };
  const item = (id, trader, price, types = []) => ({ id, types, width: 1, height: 1, sellFor: [{ vendor: { name: trader, normalizedName: trader.toLowerCase() }, priceRUB: price }] });
  const needs = new Map([['q', [{ kind: 'quest', source: 'Q', count: 1, fir: false }]]]);
  const set = DEFAULT_SETTINGS;
  assert.equal(callDiffers([item('a', 'Therapist', 5000), item('b', 'Therapist', 6000)], 1, set, noFlea, needs), false, 'same trader, similar money');
  assert.equal(callDiffers([item('a', 'Therapist', 5000), item('b', 'Mechanic', 6000)], 1, set, noFlea, needs), true, 'different trader');
  assert.equal(callDiffers([item('a', 'Therapist', 5000), item('q', 'Therapist', 5000)], 1, set, noFlea, needs), true, 'one is needed for a quest');
  assert.equal(callDiffers([item('a', 'Therapist', 5000), item('b', 'Therapist', 60000)], 1, set, noFlea, needs), true, 'very different money');
  assert.equal(callDiffers([item('a', 'Therapist', 5000)], 1, set, noFlea, needs), false);
});

console.log(`\n${passed} tests passed`);
