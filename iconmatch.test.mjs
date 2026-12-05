import assert from 'node:assert/strict';
import fs from 'node:fs';
import { textScore, GW, GH, loadDb, optionsFromMeta, resample, readText, mergeGlyphs, learnedFrom, LEARN_CAP } from '../public/iconmatch.js';
import { markSeen } from '../public/picreader.js';

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };

// two made-up letter shapes: a vertical bar and a horizontal bar
const bar = vertical => Float32Array.from({ length: GW * GH }, (_, i) => { const x = i % GW, y = Math.floor(i / GW); return (vertical ? Math.abs(x - GW / 2) < 2 : Math.abs(y - GH / 2) < 2) ? 1 : 0; });
const glyphs = { I: { map: bar(true), w: 0.03 }, H: { map: bar(false), w: 0.08 } };
const read = text => ({ glyphs: [...text].map(c => ({ map: glyphs[c].map, w: glyphs[c].w })) });

t('a label reads best as its own text', () => {
  assert.ok(textScore(read('IH'), 'IH', glyphs) > 0.95);
  assert.ok(textScore(read('IH'), 'HI', glyphs) < 0.6);
  assert.ok(textScore(read('IH'), 'IHI', glyphs) < textScore(read('IH'), 'IH', glyphs));
});
t('unknown letters count as neutral, spaces are ignored', () => {
  const s = textScore(read('IH'), 'I Z', glyphs);
  assert.ok(s > 0.6 && s < 0.9, String(s));
});

t('white text on a dark cell is found and cut into letters', () => {
  // 3 bright bars, right-aligned, near the top of a 126 px cell
  const W = 140, H = 140, P = 126, g = new Float32Array(W * H).fill(25);
  for (const x0 of [96, 106, 116]) for (let y = 4; y < 20; y++) for (let x = x0; x < x0 + 4; x++) g[y * W + x] = 190;
  const rd = readText(g, W, H, 0, P - 1.5, -2, P, 'right');
  assert.equal(rd.glyphs.length, 3);
});

const tile = (c, r, canon, w = 1, h = 1) => ({ c, r, w, h, canon });
t('overlapping stash screenshots: the shared block counts once', () => {
  const a = [tile(0, 5, 'x'), tile(1, 5, 'y'), tile(2, 5, 'z'), tile(0, 6, 'q'), tile(1, 6, 'x'), tile(3, 6, 'w')];
  const b = [tile(0, 0, 'x'), tile(1, 0, 'y'), tile(2, 0, 'z'), tile(0, 1, 'q'), tile(1, 1, 'x'), tile(3, 1, 'w'), tile(0, 2, 'new')];
  markSeen(b, [a]);
  assert.deepEqual(b.filter(x => x.seen).length, 6);
  assert.ok(!b[6].seen);
});
t('different search pages: nothing is skipped', () => {
  const a = [tile(0, 0, 'a'), tile(1, 0, 'b'), tile(2, 0, 'c'), tile(0, 1, 'd'), tile(1, 1, 'e')];
  const b = [tile(0, 0, 'f'), tile(1, 0, 'g'), tile(2, 0, 'h'), tile(0, 1, 'a'), tile(1, 1, 'b')];
  markSeen(b, [a]);
  assert.equal(b.filter(x => x.seen).length, 0);
});

t('the shipped picture database loads and covers the items', () => {
  const index = JSON.parse(fs.readFileSync(new URL('../public/scan/icons.json', import.meta.url)));
  const bin = new Uint8Array(fs.readFileSync(new URL('../public/scan/icons.bin', import.meta.url)));
  const db = loadDb(index, bin);
  assert.ok(index.length > 4000);
  assert.ok(db.bySize.get('1x1').length > 1000);
  const meta = JSON.parse(fs.readFileSync(new URL('../public/scan/meta.json', import.meta.url)));
  const opts = optionsFromMeta(meta, JSON.parse(fs.readFileSync(new URL('../public/scan/glyphs.json', import.meta.url))));
  assert.ok(opts.glyphs.P && opts.glyphs['#4'] && opts.glyphs.FIR, 'letters, count digits and the FIR mark');
  assert.equal(opts.names.get('5447a9cd4bdc2dbd208b4567'), 'M4A1');
  assert.equal(opts.canon.get('59f32c3b86f77472a31742f0'), 'tag:Dogtag USEC');
  assert.ok(opts.noLabel.has('59f32bb586f774757e1e8442'));
});

t('resample averages areas', () => {
  const src = Float32Array.from([0, 0, 100, 100]);
  assert.deepEqual(Array.from(resample(src, 4, 1, 1, 0, 0, 4, 1, 2, 1)), [0, 100]);
});

t('learned letters: averaged per letter, new letters added, capped', () => {
  const on = Array(GW * GH).fill(1), off = Array(GW * GH).fill(0);
  const add = learnedFrom([{ learn: [{ ch: 'g', w: 0.08, map: on }, { ch: 'g', w: 0.1, map: off }] }, { learn: [{ ch: 'y', w: 0.07, map: on }] }, {}]);
  assert.deepEqual(Object.keys(add).sort(), ['g', 'y']);
  assert.equal(add.g.n, 2);
  assert.equal(add.g.map[0], 128);
  assert.equal(add.g.w, 0.09);
  const base = { a: { n: 3, w: 0.08, map: Array(GW * GH).fill(0) }, FIR: { n: 1, w: 0.2, map: [1] } };
  const out = mergeGlyphs(base, { ...add, a: { n: 1, w: 0.08, map: Array(GW * GH).fill(200) }, FIR: { n: 9, w: 1, map: off }, bad: { n: 1, w: 1, map: [1, 2] } });
  assert.equal(out.a.n, 4);
  assert.equal(out.a.map[5], 50, 'weighted by how many examples each side has');
  assert.equal(out.FIR, base.FIR, 'the FIR mark is never changed');
  assert.ok(out.g && out.y && !out.bad);
  assert.equal(base.a.map[5], 0, 'the built-in letters are not changed in place');
  let big = {};
  for (let i = 0; i < 30; i++) big = mergeGlyphs(big, { z: { n: 50, w: 0.05, map: on } });
  assert.equal(big.z.n, LEARN_CAP);
  const opts = optionsFromMeta({ names: {}, guns: [], labelOnly: [], noLabel: [], canon: {} }, base, out);
  assert.ok(opts.glyphs.g && Math.abs(opts.glyphs.g.map[0] - 128 / 255) < 1e-6, 'learned letters reach the reader');
});

console.log(`\niconmatch: ${passed} checks passed`);
