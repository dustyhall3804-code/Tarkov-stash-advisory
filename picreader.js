// The free picture reader: finds the stash grid in a screenshot and matches every tile against
// pictures of all items (like RatScanner, but the whole screen at once). Runs in a web worker.

import { mergeGlyphs } from './iconmatch.js';

let worker = null, seq = 0;
// Letters learned from this browser's own scans. Saved under tsa-glyphs (also synced to a signed-in account).
const LEARN_KEY = 'tsa-glyphs';
let savedText = null;
function loadLearned() { try { savedText = localStorage.getItem(LEARN_KEY); return JSON.parse(savedText || '{}') || {}; } catch { return {}; } }
let learned = loadLearned(), learnedVersion = 0;
// Signing in can replace the saved letters with the account's copy: reload them if they changed.
function refreshLearned() { let now = null; try { now = localStorage.getItem(LEARN_KEY); } catch { return; } if (now !== savedText) { learned = loadLearned(); learnedVersion++; } }
export function learnedCount() { refreshLearned(); return Object.values(learned).reduce((n, g) => n + (g.n || 0), 0); }
export function forgetLearned() { learned = {}; learnedVersion++; savedText = null; try { localStorage.removeItem(LEARN_KEY); } catch { /* storage blocked */ } }
let onLearn = null;
export function setLearnListener(fn) { onLearn = fn; }
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./scanworker.js', import.meta.url), { type: 'module' });
  worker.onmessage = e => { const w = waiting.get(e.data.id); if (w) { waiting.delete(e.data.id); e.data.error ? w.reject(new Error(e.data.error)) : w.resolve(e.data); } };
  worker.onerror = e => { for (const w of waiting.values()) w.reject(new Error(e.message || 'The picture reader stopped.')); waiting.clear(); worker = null; };
  return worker;
}

// file -> { grid, tiles, bitmap }; tiles: { c, r, w, h, id, canon, text, sure, cut, count, fir, level, alts }
export async function readPicture(file) {
  refreshLearned();
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const img = g.getImageData(0, 0, c.width, c.height);
  return { ...(await scan(img.data.buffer, img.width, img.height)), bitmap: bmp };
}

// Raw pixels (RGBA, or BGRA straight from a Windows screen capture) -> { grid, tiles }
export function readPixels(buffer, width, height, { bgra = false } = {}) {
  refreshLearned();
  return scan(buffer, width, height, bgra);
}

async function scan(buffer, width, height, bgra = false) {
  const id = ++seq;
  const out = await new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, width, height, buffer, learned, learnedVersion, bgra }, [buffer]);
  });
  if (out.learn && Object.keys(out.learn).length) {
    learned = mergeGlyphs(learned, out.learn);
    learnedVersion++;
    try { savedText = JSON.stringify(learned); localStorage.setItem(LEARN_KEY, savedText); } catch { /* storage full or blocked */ }
    onLearn?.();
  }
  return out;
}

// A small picture of one tile, for the results list.
export function tileCrop(bitmap, grid, t, size = 64) {
  const { pitch: P, x0, y0 } = grid;
  const sw = t.w * P, sh = t.h * P, k = size / Math.max(sw, sh);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
  c.getContext('2d').drawImage(bitmap, x0 + t.c * P, y0 + t.r * P, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

// Screenshots of a scrolled stash overlap: the same block of items, in the same layout, shifted up or
// down. Tiles in a block already seen in an earlier screenshot are marked seen, so they count once.
// Search pages show different items, so nothing lines up and everything counts.
export function markSeen(tiles, earlier) {
  const key = t => `${t.canon}|${t.w}x${t.h}`;
  for (const prev of earlier) {
    const at = new Map(prev.map(t => [`${t.c},${t.r}`, t]));
    const rowsPrev = Math.max(0, ...prev.map(t => t.r + t.h)), rowsNow = Math.max(0, ...tiles.map(t => t.r + t.h));
    let best = null;
    for (let dy = -rowsNow + 1; dy < rowsPrev; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const inside = tiles.filter(t => t.r + dy >= 0 && t.r + dy < rowsPrev);
        if (inside.length < 3) continue;
        const same = inside.filter(t => { const p = at.get(`${t.c + dx},${t.r + dy}`); return p && key(p) === key(t); });
        const rowsIn = new Set(inside.map(t => t.r)).size; // a real overlap is more than a single row
        if (rowsIn >= 2 && same.length >= 4 && same.length >= 0.6 * inside.length && (!best || same.length > best.same.length)) best = { same };
      }
    }
    if (best) for (const t of best.same) t.seen = true;
  }
  return tiles;
}
