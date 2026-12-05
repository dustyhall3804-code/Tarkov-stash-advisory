// Reads stash screenshots in the browser, off the main thread. Free: no server, no AI.
// Loads the item picture database once (about 6 MB, then cached by the browser).
import { loadDb, scanImage, optionsFromMeta, learnedFrom } from './iconmatch.js';

const V = 1; // bump when the files in scan/ change
let ready = null;
async function init() {
  const get = async (f, type) => {
    const res = await fetch(`scan/${f}?v=${V}`);
    if (!res.ok) throw new Error(`Could not load the picture database (${f}: ${res.status}).`);
    return type === 'bin' ? new Uint8Array(await res.arrayBuffer()) : res.json();
  };
  const [index, bin, meta, glyphs] = await Promise.all([get('icons.json'), get('icons.bin', 'bin'), get('meta.json'), get('glyphs.json')]);
  return { db: loadDb(index, bin), glyphs, meta };
}

self.onmessage = async e => {
  const { id, width, height, buffer, learned, learnedVersion, bgra } = e.data;
  try {
    ready ||= init().catch(err => { ready = null; throw err; });
    const base = await ready;
    const { db, meta } = base;
    // letters learned in this browser: rebuild the options only when they changed
    if (!base.opts || base.learnedVersion !== learnedVersion) { base.opts = optionsFromMeta(meta, base.glyphs, learned || {}); base.learnedVersion = learnedVersion; }
    const opts = base.opts;
    const data = new Uint8ClampedArray(buffer);
    // Windows screen captures come as blue-green-red: swap to red-green-blue
    if (bgra) for (let i = 0; i < data.length; i += 4) { const b = data[i]; data[i] = data[i + 2]; data[i + 2] = b; }
    const res = scanImage({ data, width, height, channels: 4 }, db, opts);
    const tiles = res.tiles.map(t => ({
      c: t.c, r: t.r, w: t.w, h: t.h, id: t.id, canon: opts.canon.get(t.id) ?? t.id, text: meta.names[t.id] || '',
      score: t.score, art: t.art, label: t.label, sure: t.sure, cut: t.cut, count: t.count, countText: t.countText, fir: !!t.fir, level: t.level ?? null,
      alts: (t.alts || []).map(a => ({ id: a.id, canon: opts.canon.get(a.id) ?? a.id, text: meta.names[a.id] || '' })),
    }));
    self.postMessage({ id, grid: res.grid, tiles, learn: learnedFrom(res.tiles) });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
