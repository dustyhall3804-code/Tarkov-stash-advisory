// Picture matching for Tarkov stash screenshots, free and on-device (no AI).
// tarkov.dev renders every item's "grid image" the same way the game draws the tile, at 63 px per cell.
// We shrink both the screenshot tile and the reference picture to a few samples per cell, ignore the
// text strips (name at the top, counts/durability at the bottom) and the background colour, and keep the
// closest item of the same size (or the same size turned sideways, since items can be rotated).
// The same code runs in the browser (scanning) and in Node (building the picture database).

export const PER_CELL = 8;   // samples per cell side
export const CAP = 32;       // most samples along one side, so big items stay small
export const REF_CELL = 63;  // tarkov.dev grid images: 63 px per cell (+1 px border)

export const dims = (w, h) => [Math.min(w * PER_CELL, CAP), Math.min(h * PER_CELL, CAP)];

// The name label in the top-right cell. Labels tell look-alikes apart (PS / PRS ammo, 6L23 / 6L31
// magazines) and show where each item ends. Labels are right-aligned, so a fixed window lines up; text
// brightness is scaled to the label's brightest pixel (tarkov.dev's small labels are dimmer than the game's),
// and the text's width (as a share of the cell) is compared separately: "PRS" is wider than "PS".
export const LABEL_W = 56, LABEL_H = 9;
const LABEL_Y0 = 0.02, LABEL_Y1 = 0.22;
// cellX/cellY: top-left of the top-right cell, in source pixels.
// Returns Float32Array(LABEL_W*LABEL_H + 1): the text map (0..1), then the text width (0..1 of the cell).
export function labelStrip(src, sw, sh, ch, cellX, cellY, cellW, cellH) {
  const ax = Math.max(0, Math.floor(cellX)), bx = Math.min(sw, Math.ceil(cellX + cellW));
  const ay = Math.max(0, Math.floor(cellY + LABEL_Y0 * cellH)), by = Math.min(sh, Math.ceil(cellY + LABEL_Y1 * cellH));
  const w = Math.max(1, bx - ax), h = Math.max(1, by - ay);
  const out = new Float32Array(LABEL_W * LABEL_H + 1);
  const L = new Float32Array(w * h);
  let maxL = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((ay + y) * sw + ax + x) * ch;
    const l = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
    L[y * w + x] = l;
    if (x > w * 0.4 && l > maxL) maxL = l;
  }
  if (maxL < 130) return out; // no label here
  const lo = 105, hi = Math.max(140, maxL);
  const t = Float32Array.from(L, l => Math.max(0, Math.min(1, (l - lo) / (hi - lo))) ** 2);
  const map = resample(t, w, h, 1, cellX - ax, cellY + LABEL_Y0 * cellH - ay, cellX + cellW - ax, cellY + LABEL_Y1 * cellH - ay, LABEL_W, LABEL_H);
  out.set(map);
  // text width: walk left from the right edge over columns with text, allowing letter and word gaps
  const col = new Float32Array(LABEL_W);
  for (let x = 0; x < LABEL_W; x++) for (let y = 0; y < LABEL_H; y++) col[x] += map[y * LABEL_W + x];
  const cmax = Math.max(...col);
  if (cmax <= 0) return out;
  let right = -1;
  for (let x = LABEL_W - 1; x >= LABEL_W * 0.6; x--) if (col[x] > cmax * 0.25) { right = x; break; }
  if (right < 0) return out;
  let left = right, gap = 0;
  for (let x = right - 1; x >= 0; x--) { if (col[x] > cmax * 0.25) { left = x; gap = 0; } else if (++gap > 4) break; }
  out[LABEL_W * LABEL_H] = (right + 1 - left) / LABEL_W;
  return out;
}
// ---------- resampling (area average, fractional edges) ----------
// src: Uint8 or Float32 array, sw x sh, ch channels. Region (x0,y0)-(x1,y1) in source pixels -> ow x oh.
export function resample(src, sw, sh, ch, x0, y0, x1, y1, ow, oh) {
  const tmp = new Float32Array(ow * Math.ceil(y1 - y0 + 2) * ch);
  const ys = Math.max(0, Math.floor(y0)), ye = Math.min(sh, Math.ceil(y1));
  const fx = (x1 - x0) / ow;
  // horizontal pass: for each source row in range, ow output columns
  for (let y = ys; y < ye; y++) {
    const row = (y - ys) * ow * ch;
    for (let o = 0; o < ow; o++) {
      const a = x0 + o * fx, b = a + fx;
      const acc = [0, 0, 0, 0];
      let wsum = 0;
      for (let x = Math.max(0, Math.floor(a)); x < Math.min(sw, Math.ceil(b)); x++) {
        const w = Math.min(b, x + 1) - Math.max(a, x);
        if (w <= 0) continue;
        const i = (y * sw + x) * ch;
        for (let k = 0; k < ch; k++) acc[k] += src[i + k] * w;
        wsum += w;
      }
      for (let k = 0; k < ch; k++) tmp[row + o * ch + k] = wsum ? acc[k] / wsum : 0;
    }
  }
  // vertical pass
  const out = new Float32Array(ow * oh * ch);
  const fy = (y1 - y0) / oh;
  for (let o = 0; o < oh; o++) {
    const a = y0 + o * fy, b = a + fy;
    for (let x = 0; x < ow; x++) {
      const acc = [0, 0, 0, 0];
      let wsum = 0;
      for (let y = Math.max(ys, Math.floor(a)); y < Math.min(ye, Math.ceil(b)); y++) {
        const w = Math.min(b, y + 1) - Math.max(a, y);
        if (w <= 0) continue;
        const i = ((y - ys) * ow + x) * ch;
        for (let k = 0; k < ch; k++) acc[k] += tmp[i + k] * w;
        wsum += w;
      }
      for (let k = 0; k < ch; k++) out[(o * ow + x) * ch + k] = wsum ? acc[k] / wsum : 0;
    }
  }
  return out;
}

// ---------- descriptors ----------
// A descriptor is { w, h, cw, chh, rgb: Float32Array(cw*chh*3), mask: Uint8Array(cw*chh) } in tile orientation.
// mask = 1 where the sample may be compared (not a text strip).
const TEXT_TOP = 0.26;    // name text: top quarter of the top cell row
const TEXT_BOTTOM = 0.26; // counts, durability, FIR mark: bottom quarter of the bottom cell row

export function textMask(w, h) {
  const [cw, chh] = dims(w, h);
  const mask = new Uint8Array(cw * chh);
  const cellRows = chh / h; // samples per cell vertically
  for (let y = 0; y < chh; y++) {
    const cy = (y + 0.5) / cellRows; // in cells from the top
    const ok = cy > TEXT_TOP && cy < h - TEXT_BOTTOM;
    for (let x = 0; x < cw; x++) mask[y * cw + x] = ok ? 1 : 0;
  }
  return mask;
}

// From an item-size sample grid (w*PER_CELL x h*PER_CELL, 3 channels) to the capped descriptor.
export function fromCellSamples(samples, w, h) {
  const [cw, chh] = dims(w, h);
  const sw = w * PER_CELL, sh = h * PER_CELL;
  const rgb = (cw === sw && chh === sh) ? Float32Array.from(samples) : resample(samples, sw, sh, 3, 0, 0, sw, sh, cw, chh);
  return { w, h, cw, chh, rgb, mask: textMask(w, h) };
}

// Turn a descriptor 90 degrees (dir 1 = clockwise, -1 = anticlockwise). Its mask turns with it.
export function rotate(d, dir) {
  const { cw, chh } = d;
  const rgb = new Float32Array(d.rgb.length), mask = new Uint8Array(d.mask.length);
  // new width = chh, new height = cw
  for (let y = 0; y < chh; y++) for (let x = 0; x < cw; x++) {
    const nx = dir > 0 ? chh - 1 - y : y;
    const ny = dir > 0 ? x : cw - 1 - x;
    const si = y * cw + x, di = ny * chh + nx;
    rgb[di * 3] = d.rgb[si * 3]; rgb[di * 3 + 1] = d.rgb[si * 3 + 1]; rgb[di * 3 + 2] = d.rgb[si * 3 + 2];
    mask[di] = d.mask[si];
  }
  return { w: d.h, h: d.w, cw: chh, chh: cw, rgb, mask, rotated: dir };
}

// Features compared between tiles: brightness, and edge strength (which ignores the background colour).
export function features(d) {
  const n = d.cw * d.chh;
  const L = new Float32Array(n), Cb = new Float32Array(n), Cr = new Float32Array(n), G = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = d.rgb[i * 3], g = d.rgb[i * 3 + 1], b = d.rgb[i * 3 + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    L[i] = l; Cb[i] = b - l; Cr[i] = r - l;
  }
  for (let y = 0; y < d.chh; y++) for (let x = 0; x < d.cw; x++) {
    const at = (xx, yy) => L[Math.min(d.chh - 1, Math.max(0, yy)) * d.cw + Math.min(d.cw - 1, Math.max(0, xx))];
    const gx = at(x + 1, y) - at(x - 1, y), gy = at(x, y + 1) - at(x, y - 1);
    G[y * d.cw + x] = Math.hypot(gx, gy);
  }
  return { ...d, L, Cb, Cr, G };
}

function corr(a, b, m) {
  let n = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.length; i++) if (m[i]) { sa += a[i]; sb += b[i]; n++; }
  if (n < 4) return 0;
  const ma = sa / n, mb = sb / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) if (m[i]) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da > 1e-6 && db > 1e-6 ? num / Math.sqrt(da * db) : 0;
}

// Similarity 0..1 (1 = same picture) between a screenshot tile and a reference, same orientation and size.
export function artSimilarity(tile, ref) {
  const m = new Uint8Array(tile.mask.length);
  for (let i = 0; i < m.length; i++) m[i] = tile.mask[i] & ref.mask[i];
  const cl = corr(tile.L, ref.L, m), cg = corr(tile.G, ref.G, m);
  const cc = (corr(tile.Cb, ref.Cb, m) + corr(tile.Cr, ref.Cr, m)) / 2;
  return Math.max(0, 0.35 * cl + 0.45 * cg + 0.2 * cc);
}
// 0..1: same text shape (allowing a small shift) and same text width.
export function labelSimilarity(a, b) {
  const N = LABEL_W * LABEL_H, wa = a[N], wb = b[N];
  if (!wa || !wb) return wa === wb ? 0.5 : 0; // both without text: neutral; only one with text: no match
  let best = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) {
    let n = 0, sa = 0, sb = 0;
    for (let y = Math.max(0, dy); y < LABEL_H + Math.min(0, dy); y++) for (let x = Math.max(0, dx); x < LABEL_W + Math.min(0, dx); x++) { sa += a[y * LABEL_W + x]; sb += b[(y - dy) * LABEL_W + x - dx]; n++; }
    const ma = sa / n, mb = sb / n;
    let num = 0, da = 0, db = 0;
    for (let y = Math.max(0, dy); y < LABEL_H + Math.min(0, dy); y++) for (let x = Math.max(0, dx); x < LABEL_W + Math.min(0, dx); x++) {
      const p = a[y * LABEL_W + x] - ma, q = b[(y - dy) * LABEL_W + x - dx] - mb;
      num += p * q; da += p * p; db += q * q;
    }
    if (da > 1e-6 && db > 1e-6) best = Math.max(best, num / Math.sqrt(da * db));
  }
  const width = Math.exp(-Math.abs(wa - wb) * 9);
  return Math.max(0, 0.6 * best + 0.4 * width);
}
export const LABEL_WEIGHT = 0.4;
const TOP_N = 40;     // labels are always checked for this many best picture matches
const MIN_ART = 0.2;  // ...and for every other match at least this close
const GUN_ART = 0.85; // a gun matched by its label counts this much of the best gun-picture likeness
const NO_LABEL = 0.6; // label score given to items whose label can't be checked
const LEARN_ART = 0.95; // picture match needed before a label's letters are learned from
export function similarity(tile, ref, tileLabel, refLabel) {
  const art = artSimilarity(tile, ref);
  if (!tileLabel || !refLabel) return art;
  return (1 - LABEL_WEIGHT) * art + LABEL_WEIGHT * labelSimilarity(tileLabel, refLabel);
}
export const labelFeature = strip => strip;

// ---------- the picture database ----------
// Binary layout: for each item, in index order, cw*chh*3 bytes of RGB samples (unrotated, uncapped grid
// shrunk to the descriptor size). The JSON index lists [id, w, h] per item.
export function packDb(entries) {
  const N = LABEL_W * LABEL_H;
  const parts = entries.map(e => Uint8Array.from([...e.rgb, ...Array.from(e.label.subarray(0, N), v => v * 255), e.label[N] * 255], v => Math.max(0, Math.min(255, Math.round(v)))));
  const total = parts.reduce((a, p) => a + p.length, 0);
  const bin = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { bin.set(p, o); o += p.length; }
  return { index: entries.map(e => [e.id, e.w, e.h]), bin };
}

export function loadDb(index, bin) {
  const bySize = new Map(); // "WxH" on screen -> [{ id, feat }]
  const add = (k, v) => { if (!bySize.has(k)) bySize.set(k, []); bySize.get(k).push(v); };
  let o = 0;
  for (const [id, w, h] of index) {
    const [cw, chh] = dims(w, h);
    const n = cw * chh * 3;
    const d = { w, h, cw, chh, rgb: Float32Array.from(bin.subarray(o, o + n)), mask: textMask(w, h) };
    o += n;
    const N = LABEL_W * LABEL_H;
    const label = new Float32Array(N + 1);
    for (let k = 0; k < N; k++) label[k] = bin[o + k] / 255;
    label[N] = bin[o + N] / 255;
    o += N + 1;
    add(`${w}x${h}`, { id, rot: 0, feat: features(d), label });
    if (w !== h) for (const dir of [1, -1]) add(`${h}x${w}`, { id, rot: dir, feat: features(rotate(d, dir)), label });
  }
  return { bySize, sizes: [...bySize.keys()].map(k => k.split('x').map(Number)) };
}

// ---------- finding the grid ----------
// gray: Float32Array W*H. Returns { pitch, x0, y0, cols, rows } or null.
export function findGrid(gray, W, H) {
  const col = new Float32Array(W), row = new Float32Array(H);
  const g = (x, y) => gray[y * W + x];
  for (let y = 0; y < H; y += 2) for (let x = 2; x < W - 2; x++) { const d = g(x, y) - (g(x - 2, y) + g(x + 2, y)) / 2; if (d > 0) col[x] += Math.min(d, 40); }
  for (let y = 2; y < H - 2; y++) for (let x = 0; x < W; x += 2) { const d = g(x, y) - (g(x, y - 2) + g(x, y + 2)) / 2; if (d > 0) row[y] += Math.min(d, 40); }
  const best = (prof, len) => {
    let top = null;
    for (let p = 40; p <= 220; p += 0.1) {
      const bins = new Float32Array(Math.ceil(p) + 1);
      for (let x = 0; x < len; x++) bins[Math.floor(x % p)] += prof[x];
      let mi = 0;
      for (let i = 0; i < bins.length; i++) if (bins[i] + (bins[i + 1] || 0) > bins[mi] + (bins[mi + 1] || 0)) mi = i;
      const score = (bins[mi] + (bins[mi + 1] || 0)) / (len / p);
      if (!top || score > top.score * 1.02) top = { p, phase: mi, score };
    }
    return top;
  };
  const bx = best(col, W), by = best(row, H);
  if (!bx || !by) return null;
  const pitch = (bx.p + by.p) / 2;
  // the grid's extent: the longest run of strong line positions
  const run = (prof, phase, p, len) => {
    const pos = [];
    for (let x = phase; x < len; x += p) pos.push(x);
    const str = pos.map(x => (prof[Math.round(x)] || 0) + (prof[Math.round(x) + 1] || 0) + (prof[Math.round(x) - 1] || 0));
    const med = [...str].sort((a, b) => a - b)[Math.floor(str.length * 0.75)] || 1;
    const strong = str.map((v, i) => (v >= med * 0.3 ? i : -1)).filter(i => i >= 0);
    if (strong.length < 2) return { first: 0, n: 0 };
    let a = strong[0], b = strong[strong.length - 1];
    if (pos[b] + p <= len + 0.12 * p) b++; // the grid can run to (or a little past) the edge of the screenshot
    return { first: pos[a], n: b - a };
  };
  const cx = run(col, bx.phase + 1, pitch, W), cy = run(row, by.phase + 1, pitch, H);
  if (cx.n < 1 || cy.n < 1) return null;
  return { pitch, x0: cx.first, y0: cy.first, cols: cx.n, rows: cy.n };
}

// ---------- scanning a screenshot ----------
// Is there a name label in this cell's top strip? Label text is bright with a dark outline.
// ---------- reading the name label, letter by letter ----------
// In-game labels are crisp light text, right-aligned at the top of the item's top-right cell. Each letter is
// cut out and compared with letter shapes learned from real screenshots (glyphs.json), so "PP" and "BP",
// "PRS" and "PS", "6L23" and "6L31" are told apart even when their pictures are the same.
export const GW = 10, GH = 14;
const LINE_H = 0.16; // from the top of the letters to below the tails of g, p, y (share of a cell)
const MAX_GLYPH = 0.3, END_GAP = 0.14; // two touching letters at most

// right: the item's right edge; top: its top edge; left: how far left the text may go (labels can spill).
// Returns { glyphs: [{ map, w }], gaps: [] } left to right, w = width as a share of the cell; null if no text.
export function readLabel(gray, W, H, right, top, P, left) {
  return readText(gray, W, H, left, right - 0.012 * P, top - 0.015 * P, P, 'right');
}

// Text in a band 0.255 of a cell tall starting at bandTop, between xa and xb, anchored to one side
// (labels and stack counts are right-aligned, dog tag levels left-aligned).
export function readText(gray, W, H, xa, xb, bandTop, P, align = 'right', bandH = 0.255, topMax = 0.1) {
  const x1 = Math.min(W, Math.round(xb)), x0 = Math.max(0, Math.round(xa));
  const y0 = Math.max(0, Math.round(bandTop)), y1 = Math.min(H, Math.round(bandTop + bandH * P));
  const rw = x1 - x0, rh = y1 - y0;
  if (rw < 4 || rh < 4) return null;
  let hi = 0;
  const xs0 = align === 'right' ? Math.max(x0, x1 - Math.round(0.4 * P)) : x0, xs1 = align === 'right' ? x1 : Math.min(x1, x0 + Math.round(0.4 * P));
  for (let y = y0; y < y1; y++) for (let x = xs0; x < xs1; x++) hi = Math.max(hi, gray[y * W + x]);
  if (hi < 155) return null;
  // text is light grey (about 160-200); item borders are dimmer, item art can be brighter
  const thr = Math.min(150, Math.max(135, hi * 0.72));
  const on = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) on[y * rw + x] = gray[(y0 + y) * W + x0 + x] >= thr ? 1 : 0;
  // frame lines are not letters: a row lit most of the way across, or a column at the edge lit far below the text
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw;) {
    if (!on[y * rw + x]) { x++; continue; }
    let e = x;
    while (e < rw && on[y * rw + e]) e++;
    if (e - x > 0.45 * P) on.fill(0, y * rw + x, y * rw + e); // a straight line longer than any word
    x = e;
  }
  const litRun = (x, ya, yb) => {
    ya = Math.max(0, Math.round(ya)); yb = Math.min(H, Math.round(yb));
    if (yb - ya < 3) return false;
    for (let y = ya; y < yb; y++) if (gray[y * W + x0 + x] < 110) return false;
    return true;
  };
  const edge = Math.round(0.04 * P);
  for (let x = 0; x < rw; x++) {
    if (align === 'right' ? x < rw - edge : x >= edge) continue;
    if (litRun(x, y1 + 0.05 * P, y1 + 0.25 * P) || litRun(x, y0 - 0.25 * P, y0 - 0.05 * P)) for (let y = 0; y < rh; y++) on[y * rw + x] = 0;
  }
  // connected blobs of light pixels
  const comp = new Int32Array(rw * rh).fill(-1), blobs = [];
  for (let i = 0; i < rw * rh; i++) {
    if (!on[i] || comp[i] >= 0) continue;
    const id = blobs.length, st = [i];
    const bl = { l: rw, r: -1, t: rh, b: -1, art: false };
    comp[i] = id;
    while (st.length) {
      const p = st.pop(), px = p % rw, py = (p - px) / rw;
      if (px < bl.l) bl.l = px; if (px > bl.r) bl.r = px; if (py < bl.t) bl.t = py; if (py > bl.b) bl.b = py;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const qx = px + dx, qy = py + dy;
        if (qx < 0 || qy < 0 || qx >= rw || qy >= rh) continue;
        const q = qy * rw + qx;
        if (on[q] && comp[q] < 0) { comp[q] = id; st.push(q); }
      }
    }
    blobs.push(bl);
  }
  // the text line: the tops of tall letters (capitals, digits, b d f h k l) near the anchored side
  const near = bl => align === 'right' ? bl.r >= rw - 0.6 * P : bl.l <= 0.6 * P;
  const tall = blobs.filter(bl => bl.t > 0 && bl.b - bl.t + 1 >= 0.11 * P && bl.b - bl.t + 1 <= 0.17 * P && bl.r - bl.l + 1 <= 0.15 * P && near(bl) && bl.t < topMax * P);
  if (!tall.length) return null;
  const lt = Math.min(...tall.map(bl => bl.t)); // (small letters are shorter, and g p y start lower)
  const lb = Math.min(rh, Math.round(lt + LINE_H * P)); // below the tails of g, p, y
  for (const bl of blobs) bl.art = bl.t < lt - 0.02 * P || bl.b >= lb || (bl.r - bl.l + 1) > MAX_GLYPH * P;
  // letters: blobs that overlap left to right belong together (the dot on an i, the parts of a %)
  const parts = blobs.map((bl, id) => ({ ...bl, ids: [id] })).filter(bl => !bl.art).sort((p, q) => p.l - q.l);
  const letters = [];
  for (const p of parts) {
    const last = letters[letters.length - 1];
    if (last && p.l <= last.r) { last.r = Math.max(last.r, p.r); last.t = Math.min(last.t, p.t); last.b = Math.max(last.b, p.b); last.ids.push(...p.ids); }
    else letters.push({ ...p, ids: [...p.ids] });
  }
  // walk left from the right edge; a wide gap, or art beside the text, ends the label
  const artAt = new Uint8Array(rw);
  for (const bl of blobs) if (bl.art && bl.t < lt + 0.08 * P && bl.b > lt) for (let x = bl.l; x <= bl.r; x++) artAt[x] = 1;
  if (!letters.length) return null;
  const order = align === 'right' ? letters.slice().reverse() : letters;
  const first = order[0];
  if (align === 'right' ? first.r < rw - 1 - Math.round(0.12 * P) : first.l > Math.round(0.12 * P)) return null;
  const chosen = [first];
  for (let k = 1; k < order.length; k++) {
    const prev = chosen[chosen.length - 1], cur = order[k];
    const ga = align === 'right' ? cur.r + 1 : prev.r + 1, gb = align === 'right' ? prev.l : cur.l;
    if (gb - ga > END_GAP * P) break;
    let blocked = false;
    for (let x = ga; x < gb; x++) if (artAt[x]) blocked = true;
    if (blocked) break;
    chosen.push(cur);
  }
  if (align === 'right') chosen.reverse();
  const m0 = Math.max(0, Math.round(lt - 0.012 * P)), mh = lb - m0;
  const lo = thr - 50, span = Math.max(40, hi - lo);
  const glyphs = [], gaps = [];
  chosen.forEach((g, n) => {
    const gw = g.r - g.l + 1, t = new Float32Array(gw * mh), mine = new Set(g.ids);
    for (let y = 0; y < mh; y++) for (let x = 0; x < gw; x++) {
      const i = (m0 + y) * rw + g.l + x;
      if (on[i] && mine.has(comp[i])) t[y * gw + x] = Math.max(0, Math.min(1, (gray[(y0 + m0 + y) * W + x0 + g.l + x] - lo) / span));
    }
    glyphs.push({ map: resample(t, gw, mh, 1, 0, 0, gw, mh, GW, GH), w: gw / P });
    if (n) gaps.push((g.l - chosen[n - 1].r - 1) / P);
  });
  return { glyphs, gaps, width: (chosen[chosen.length - 1].r + 1 - chosen[0].l) / P };
}

// Numbers at the bottom of a cell: stack counts (bottom right) and dog tag levels (bottom left).
// They are white, yellow or red, so pass the brightest channel (not luma) as 'bright'.
const DIGITS = '0123456789/';
export function readNumber(bright, W, H, cellX, cellY, w, h, P, align, glyphs) {
  const xa = cellX + 0.03 * P, xb = cellX + w * P - 0.012 * P;
  const rd = readText(bright, W, H, align === 'right' ? xb - 0.9 * P : xa, align === 'right' ? xb : xa + 0.9 * P, cellY + (h - 0.4) * P, P, align, 0.4, 0.3);
  if (!rd) return null;
  let text = '', sure = 1;
  for (const g of rd.glyphs) {
    let best = '?', bs = 0;
    for (const ch of DIGITS) { const t = glyphs['#' + ch] || glyphs[ch]; if (t) { const v = glyphSimilarity(g, t); if (v > bs) { bs = v; best = ch; } } }
    if (bs < 0.55) best = '?';
    text += best; sure = Math.min(sure, bs);
  }
  return { text, sure };
}

// ---------- Found in Raid mark ----------
// A small ring with a tick at the item's bottom right (above the count, if there is one).
export const FIR_N = 16, FIR_SIZE = 0.18, FIR_MIN = 0.6; // template samples per side; mark size as a share of a cell
export function firPatch(bright, W, H, x, y, P) {
  return resample(bright, W, H, 1, x, y, x + FIR_SIZE * P, y + FIR_SIZE * P, FIR_N, FIR_N);
}
// Best match of the mark in the bottom-right corner of an item: 0..1.
export function firScore(bright, W, H, right, bottom, P, tpl) {
  const step = FIR_SIZE * P / FIR_N; // search in template-sized steps of about 1.4 px at 1080p
  const gx = Math.round(0.42 * P / step), gy = Math.round(0.7 * P / step);
  const x0 = right - 0.42 * P, y0 = bottom - 0.7 * P;
  const grid = resample(bright, W, H, 1, x0, y0, x0 + gx * step, y0 + gy * step, gx, gy);
  const N = FIR_N * FIR_N;
  let tm = 0; for (let i = 0; i < N; i++) tm += tpl[i]; tm /= N;
  let tv = 0; for (let i = 0; i < N; i++) tv += (tpl[i] - tm) ** 2;
  let best = 0;
  for (let oy = 0; oy + FIR_N <= gy; oy++) for (let ox = 0; ox + FIR_N <= gx; ox++) {
    let m = 0;
    for (let y = 0; y < FIR_N; y++) for (let x = 0; x < FIR_N; x++) m += grid[(oy + y) * gx + ox + x];
    m /= N;
    let num = 0, v = 0;
    for (let y = 0; y < FIR_N; y++) for (let x = 0; x < FIR_N; x++) {
      const p = grid[(oy + y) * gx + ox + x] - m, q = tpl[y * FIR_N + x] - tm;
      num += p * q; v += p * p;
    }
    if (v > 1e-6) best = Math.max(best, num / Math.sqrt(v * tv));
  }
  return best;
}

export function glyphSimilarity(g, t) {
  let ma = 0, mb = 0;
  const N = GW * GH;
  for (let i = 0; i < N; i++) { ma += g.map[i]; mb += t.map[i]; }
  ma /= N; mb /= N;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < N; i++) { const p = g.map[i] - ma, q = t.map[i] - mb; num += p * q; da += p * p; db += q * q; }
  const c = da > 1e-6 && db > 1e-6 ? num / Math.sqrt(da * db) : 0;
  return Math.max(0, 0.65 * c + 0.35 * Math.exp(-Math.abs(Math.log(g.w / t.w)) * 4));
}

// glyphs: { char: { map, w } } learned from screenshots. Returns 0..1 for how well the label reads as text.
// Letters may touch (two letters in one cut) or break apart; unknown letters count as a neutral 0.5.
export function textScore(read, text, glyphs, cache = new Map()) {
  const chars = [...String(text).replace(/\s+/g, '')];
  const G = read.glyphs, n = chars.length, m = G.length;
  if (!n || !m) return 0;
  const one = (ch, j) => {
    const key = ch + '|' + j;
    if (!cache.has(key)) cache.set(key, glyphs[ch] ? glyphSimilarity(G[j], glyphs[ch]) : 0.5);
    return cache.get(key);
  };
  const width = ch => glyphs[ch]?.w;
  // best[i][j]: best total for the first i letters over the first j cuts
  const best = Array.from({ length: n + 1 }, () => new Float32Array(m + 1).fill(-1e9));
  best[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const v = best[i][j];
    if (v < -1e8) continue;
    if (i < n && j < m) best[i + 1][j + 1] = Math.max(best[i + 1][j + 1], v + one(chars[i], j));
    if (i + 1 < n && j < m) { // two letters touching
      const wa = width(chars[i]), wb = width(chars[i + 1]);
      const s = wa && wb ? 0.75 * Math.exp(-Math.abs(Math.log((wa + wb) / G[j].w)) * 4) : 0.35;
      best[i + 2][j + 1] = Math.max(best[i + 2][j + 1], v + 2 * s);
    }
    if (i < n && j + 1 < m) best[i + 1][j + 2] = Math.max(best[i + 1][j + 2], v + 0.3); // one letter in two pieces
    if (i < n) best[i + 1][j] = Math.max(best[i + 1][j], v); // letter not found
    if (j < m) best[i][j + 1] = Math.max(best[i][j + 1], v); // extra mark
  }
  return Math.max(0, Math.min(1, best[n][m] / Math.max(n, m)));
}

function labelInk(gray, W, H, x0, y0, P) {
  let n = 0, edge = 0;
  const y1 = Math.min(H - 3, Math.round(y0 + P * 0.2)), xs = Math.round(x0 + P * 0.15), xe = Math.min(W - 3, Math.round(x0 + P) - 1);
  for (let y = Math.max(3, Math.round(y0) + 2); y < y1; y++) for (let x = Math.max(3, xs); x < xe; x++) {
    const l = gray[y * W + x];
    if (l < 150) continue;
    if (gray[y * W + x + 3] < l - 90 || gray[y * W + x - 3] < l - 90 || gray[(y + 3) * W + x] < l - 90 || gray[(y - 3) * W + x] < l - 90) { n++; if (x > x0 + P * 0.965) edge++; }
  }
  return { ink: n / (P * P), spill: edge / (P * P) > 0.0002 };
}

// img: { data (RGBA or RGB bytes), width, height, channels }. db: from loadDb.
// Returns { grid, tiles: [{ c, r, w, h, id, rot, score, art, label }] }.
// brightest colour channel per pixel: counts are drawn in white, yellow or red
export function brightest(data, W, H, CH) {
  const out = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { const j = i * CH; out[i] = Math.max(data[j], data[j + 1], data[j + 2]); }
  return out;
}

export function scanImage(img, db, opts = {}) {
  const { data, width: W, height: H, channels: CH } = img;
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = 0.299 * data[i * CH] + 0.587 * data[i * CH + 1] + 0.114 * data[i * CH + 2];
  const grid = opts.grid || findGrid(gray, W, H);
  if (!grid) return { grid: null, tiles: [] };
  const { pitch: P, x0, y0, cols, rows } = grid;
  const S = PER_CELL;
  let bright = null;
  const glyphs = opts.glyphs || null, names = opts.names || null; // names: Map id -> label text (short name)
  const labelOnly = opts.labelOnly || null, gunIds = opts.gunIds || null; // [{ id, text }] base guns; Set of gun and preset ids
  const noLabel = opts.noLabel || null, canon = opts.canon || null; // canon: Map id -> what it counts as (preset -> its gun) // Set of ids whose label shows something else (dog tags: the player's name)
  const cells = resample(data, W, H, CH, x0, y0, x0 + cols * P, y0 + rows * P, cols * S, rows * S);
  const sampleRect = (c, r, w, h) => {
    const out = new Float32Array(w * S * h * S * 3);
    for (let y = 0; y < h * S; y++) for (let x = 0; x < w * S; x++) {
      const si = ((r * S + y) * cols * S + (c * S + x)) * CH, di = (y * w * S + x) * 3;
      out[di] = cells[si]; out[di + 1] = cells[si + 1]; out[di + 2] = cells[si + 2];
    }
    return out;
  };
  const at = (c, r) => r * cols + c;
  // per cell: flatness (empty cells) and label ink
  const stat = [], ink = new Float32Array(cols * rows), spill = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const s = sampleRect(c, r, 1, 1), n = s.length / 3;
    const m = [0, 0, 0];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) m[k] += s[i * 3 + k] / n;
    const ml = 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2];
    let v = 0;
    for (let i = 0; i < n; i++) v += (0.299 * s[i * 3] + 0.587 * s[i * 3 + 1] + 0.114 * s[i * 3 + 2] - ml) ** 2 / n;
    stat.push({ m, ml, sd: Math.sqrt(v) });
    const li = labelInk(gray, W, H, x0 + c * P, y0 + r * P, P);
    ink[at(c, r)] = li.ink; spill[at(c, r)] = li.spill ? 1 : 0;
  }
  // Empty cells are a flat, dark, neutral grey (about 25,25,25). Learn the exact shade from this screenshot,
  // but only from cells in that range, so a plain coloured item background is never taken for empty.
  const neutral = s => Math.abs(s.m[0] - s.m[1]) < 5 && Math.abs(s.m[1] - s.m[2]) < 5;
  const flat = stat.filter(s => s.sd < 4 && neutral(s) && s.ml > 12 && s.ml < 40);
  const emptyL = flat.length >= 3 ? flat.map(s => s.ml).sort((a, b) => a - b)[Math.floor(flat.length / 2)] : 25;
  const empty = stat.map((s, i) => s.sd < 4 && neutral(s) && Math.abs(s.ml - emptyL) < 5 && ink[i] < 0.0025);
  const labeled = Array.from(ink, v => v >= 0.0025);

  const labelOf = (c, r) => labelFeature(labelStrip(data, W, H, CH, x0 + c * P, y0 + r * P, P, P));
  const taken = new Uint8Array(cols * rows);
  const tiles = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i0 = at(c, r);
    if (taken[i0]) continue;
    if (empty[i0]) { taken[i0] = 1; continue; }
    // Candidate sizes: the item's top-right cell carries its label, cells below the top row carry none.
    const cands = [];
    for (const [w, h] of db.sizes) {
      if (c + w > cols || r + h > rows) continue;
      let ok = labeled[at(c + w - 1, r)];
      for (let y = r; y < r + h && ok; y++) for (let x = c; x < c + w; x++) {
        const i = at(x, y);
        if (taken[i] || empty[i] || (y > r && labeled[i]) || (y === r && x < c + w - 1 && labeled[i] && !spill[i])) { ok = false; break; }
      }
      if (!ok) continue;
      // A non-empty, unlabeled cell straight below that nothing above could explain is suspicious.
      let orphans = 0;
      if (r + h < rows) for (let x = c; x < c + w; x++) { const i = at(x, r + h); if (!taken[i] && !empty[i] && !labeled[i]) orphans++; }
      cands.push({ w, h, orphans });
    }
    if (!cands.length) { taken[i0] = 1; continue; }
    // pass 1: compare pictures; pass 2: read the label for the best few
    const pool = [];
    for (const { w, h, orphans } of cands) {
      const tile = features(fromCellSamples(sampleRect(c, r, w, h), w, h));
      let gunArt = 0;
      for (const ref of db.bySize.get(`${w}x${h}`)) {
        const art = artSimilarity(tile, ref.feat);
        pool.push({ ref, w, h, orphans, art });
        if (gunIds?.has(ref.id) && art > gunArt) gunArt = art;
      }
      // Guns are modded, so they rarely look like any stock picture: the label says which gun, and the
      // likeness to gun pictures in general says how big it is.
      if (glyphs && labelOnly && w * h >= 2 && gunArt > 0) for (const g of labelOnly) pool.push({ ref: { id: g.id, rot: false }, text: g.text, w, h, orphans, art: GUN_ART * gunArt });
    }
    pool.sort((p, q) => q.art - p.art);
    // with letter shapes, every reasonable picture match gets its name checked (a modded gun looks
    // different from the stock picture, but its label still reads the same)
    const top = glyphs ? pool.filter((p, k) => k < TOP_N || p.art >= MIN_ART) : pool.slice(0, TOP_N).filter((p, k) => k === 0 || p.art >= 0.3);
    const texts = new Map();
    let best = null;
    const runners = [];
    const reads = new Map(), olds = new Map(), caches = new Map();
    for (const p of top) {
      const { ref, w, h, orphans, art } = p;
      const text = p.text ?? names?.get(ref.id);
      let lab;
      if (glyphs && text) {
        if (!reads.has(w)) { reads.set(w, readLabel(gray, W, H, x0 + (c + w) * P, y0 + r * P, P, x0 + (c - 1) * P)); caches.set(w, new Map()); }
        const rd = reads.get(w);
        const key = w + '|' + text;
        if (!texts.has(key)) texts.set(key, rd ? textScore(rd, text, glyphs, caches.get(w)) : 0);
        lab = texts.get(key);
      } else {
        if (!olds.has(w)) olds.set(w, labelOf(c + w - 1, r));
        lab = labelSimilarity(olds.get(w), ref.label);
      }
      if (noLabel?.has(ref.id)) lab = NO_LABEL; // a dog tag's label is the player's name, not the item's
      const score = (1 - LABEL_WEIGHT) * art + LABEL_WEIGHT * lab - 0.04 * orphans;
      if (!best || score > best.score) best = { c, r, w, h, id: ref.id, rot: ref.rot, score, art, label: lab };
      // runners-up (one per item) for "did you mean" choices
      const ru = runners.find(q => q.id === ref.id);
      if (!ru) runners.push({ id: ref.id, w, h, rot: ref.rot, score, art }); else if (score > ru.score) Object.assign(ru, { w, h, rot: ref.rot, score, art });
      if (opts.debug) (opts.top ||= new Map()).set(`${c},${r}`, [...(opts.top.get(`${c},${r}`) || []), { id: ref.id, w, h, score, art, lab }].sort((p, q) => q.score - p.score).slice(0, opts.topK || 4));
    }
    if (!best) { taken[i0] = 1; continue; }
    for (let y = r; y < r + best.h; y++) for (let x = c; x < c + best.w; x++) taken[at(x, y)] = 1;
    // close runners-up that are really something else (a preset of the same gun is not)
    const key = id => canon?.get(id) ?? id, near = noLabel?.has(best.id) ? 0.015 : 0.03;
    const seen = new Set([key(best.id)]);
    best.alts = runners.filter(q => q.score >= best.score - near).sort((p, q) => q.score - p.score)
      .filter(q => !seen.has(key(q.id)) && seen.add(key(q.id))).slice(0, 3);
    // part of the item is outside the screenshot
    best.cut = x0 + (c + best.w) * P > W + 0.05 * P || y0 + (r + best.h) * P > H + 0.05 * P;
    if (glyphs) {
      bright ||= brightest(data, W, H, CH);
      const cellX = x0 + c * P, cellY = y0 + r * P;
      // stack size: a plain number at the bottom right (a "/" means uses, durability or rounds: not a stack)
      const n = readNumber(bright, W, H, cellX, cellY, best.w, best.h, P, 'right', glyphs);
      const t = n?.text.replace(/^\?+/, '') || '';
      best.count = /^\d+$/.test(t) && n.sure >= 0.6 ? Number(t) : 1;
      best.countText = n?.text || '';
      if (glyphs.FIR) best.fir = firScore(bright, W, H, cellX + best.w * P, cellY + best.h * P, P, glyphs.FIR.map) >= FIR_MIN;
      if (noLabel?.has(best.id)) { // dog tag: its level is at the bottom left
        const lv = readNumber(bright, W, H, cellX, cellY, best.w, best.h, P, 'left', glyphs);
        const lt = lv?.text.replace(/\?+$/, '') || '';
        best.level = /^\d{1,3}$/.test(lt) && lv.sure >= 0.6 ? Number(lt) : null;
        best.count = 1;
      }
    }
    // part of an item cut off by the screenshot's edge is only trusted on a strong match
    best.sure = !best.alts.length && (best.cut ? best.score >= 0.85 : best.score >= 0.75 || (best.label >= 0.8 && best.art >= 0.4));
    // Self-learning: when the picture alone is a near-certain match, the label must spell that item's
    // name, so its letters are handed back as new examples (most useful for letters not seen before).
    const text = names?.get(best.id), rd = reads.get(best.w);
    if (glyphs && rd && text && best.sure && !best.cut && best.art >= LEARN_ART && !noLabel?.has(best.id) && !gunIds?.has(best.id)) {
      const chars = [...text.replace(/\s+/g, '')];
      if (chars.length === rd.glyphs.length) best.learn = chars.map((ch, k) => ({ ch, w: rd.glyphs[k].w, map: rd.glyphs[k].map }));
    }
    tiles.push(best);
  }
  return { grid, tiles, labeled, empty };
}

// ---------- loading what the website ships (scan/meta.json, scan/glyphs.json) ----------
// learned: letters this browser picked up from its own scans ({ char: { n, w, map 0..255 } }),
// averaged in with the shipped examples.
export function optionsFromMeta(meta, glyphsRaw, learned = {}) {
  const raw = mergeGlyphs(glyphsRaw || {}, learned);
  const glyphs = {};
  for (const [k, v] of Object.entries(raw)) glyphs[k] = { w: v.w, map: Float32Array.from(v.map, x => (k === 'FIR' ? x : x / 255)) };
  return {
    glyphs,
    names: new Map(Object.entries(meta.names || {})),
    gunIds: new Set(meta.guns || []),
    labelOnly: (meta.labelOnly || []).map(([id, text]) => ({ id, text })),
    noLabel: new Set(meta.noLabel || []),
    canon: new Map(Object.entries(meta.canon || {})),
  };
}

// Adds new examples to a letter set: a running average, kept within a few hundred examples so that
// the letters keep adapting a little. Both sides: { char: { n, w, map (0..255) } }.
export const LEARN_CAP = 200;
export function mergeGlyphs(base, add) {
  const out = { ...base };
  for (const [ch, g] of Object.entries(add || {})) {
    if (ch === 'FIR' || !g?.map || g.map.length !== GW * GH || !(g.n > 0)) continue;
    const b = out[ch];
    if (!b) { out[ch] = { n: Math.min(g.n, LEARN_CAP), w: g.w, map: g.map.slice() }; continue; }
    const nb = b.n || 1, na = g.n, tot = nb + na;
    out[ch] = { n: Math.min(tot, LEARN_CAP), w: (b.w * nb + g.w * na) / tot, map: b.map.map((v, i) => Math.round((v * nb + g.map[i] * na) / tot)) };
  }
  return out;
}
// New examples from one scan's tiles -> the same shape, ready to merge and save.
export function learnedFrom(tiles) {
  const acc = {};
  for (const t of tiles) for (const l of t.learn || []) {
    const a = acc[l.ch] ||= { n: 0, w: 0, map: new Float32Array(GW * GH) };
    a.n++; a.w += l.w;
    for (let i = 0; i < a.map.length; i++) a.map[i] += l.map[i];
  }
  const out = {};
  for (const [ch, a] of Object.entries(acc)) out[ch] = { n: a.n, w: +(a.w / a.n).toFixed(4), map: Array.from(a.map, v => Math.round(v / a.n * 255)) };
  return out;
}
