// Rebuilds the picture reader's item database in public/scan/ (icons.json, icons.bin, meta.json).
// Run it after a Tarkov patch adds items:
//   npm install --no-save sharp
//   node scripts/build-scan-db.mjs
// It downloads every item's grid picture from tarkov.dev (about 5,500 files, 60 MB, cached in
// .scan-cache/ so later runs only fetch new items) and takes a few minutes. glyphs.json (letter and
// checkmark shapes learned from real screenshots) is kept as it is.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'public/scan');
const CACHE = path.join(root, '.scan-cache');
const M = await import(pathToFileURL(path.join(root, 'public/iconmatch.js')).href);
let sharp;
try { sharp = (await import('sharp')).default; } catch { console.error('Needs sharp: run  npm install --no-save sharp  first.'); process.exit(1); }

const get = async url => {
  for (let t = 0; ; t++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r;
    } catch (e) { if (t >= 2) throw e; }
  }
};
console.log('Loading the item list from json.tarkov.dev…');
const all = (await (await get('https://json.tarkov.dev/regular/items')).json()).data.items;
const en = (await (await get('https://json.tarkov.dev/regular/items_en')).json()).data;
const tr = k => en[k] ?? k;
const items = Object.values(all);

fs.mkdirSync(CACHE, { recursive: true });
const todo = items.filter(i => i.width && i.height && !fs.existsSync(path.join(CACHE, `${i.id}.webp`)));
console.log(`Downloading ${todo.length} new pictures…`);
let failed = 0;
const q = [...todo];
await Promise.all(Array.from({ length: 16 }, async () => {
  while (q.length) {
    const i = q.shift();
    try { fs.writeFileSync(path.join(CACHE, `${i.id}.webp`), Buffer.from(await (await get(i.gridImageLink || `https://assets.tarkov.dev/${i.id}-grid-image.webp`)).arrayBuffer())); }
    catch { failed++; }
  }
}));
if (failed) console.log(`${failed} pictures could not be downloaded; those items are left out.`);

const entries = [];
for (const it of items) {
  const f = path.join(CACHE, `${it.id}.webp`);
  if (!fs.existsSync(f) || !it.width || !it.height || it.id === 'customdogtags12345678910') continue;
  const { data, info } = await sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const samples = M.resample(data, info.width, info.height, 3, 0, 0, info.width, info.height, it.width * M.PER_CELL, it.height * M.PER_CELL);
  const d = M.fromCellSamples(samples, it.width, it.height);
  const label = M.labelStrip(data, info.width, info.height, 3, (info.width - 1) / it.width * (it.width - 1), 0, (info.width - 1) / it.width, (info.height - 1) / it.height);
  entries.push({ id: it.id, w: it.width, h: it.height, rgb: d.rgb, label });
}
const { index, bin } = M.packDb(entries);

// What the in-game label says for each item (English client), and which items need special handling:
// presets and modded guns show their gun's short name; player dog tags show the player's name.
const base = i => (i.types.includes('preset') && all[i.properties?.baseItem]) || i;
const isTag = i => /^((double|marked) )?dogtag (bear|usec)$/i.test(tr(i.name));
const meta = { version: 1, built: new Date().toISOString().slice(0, 10), names: {}, guns: [], labelOnly: [], noLabel: [], canon: {} };
const inDb = new Set(entries.map(e => e.id));
for (const i of items) {
  if (i.types.includes('gun')) meta.labelOnly.push([i.id, tr(i.shortName)]);
  if (!inDb.has(i.id)) continue;
  meta.names[i.id] = tr(base(i).shortName);
  if (i.types.includes('gun') || i.types.includes('preset')) meta.guns.push(i.id);
  if (base(i) !== i) meta.canon[i.id] = base(i).id;
  if (isTag(i)) { meta.noLabel.push(i.id); meta.canon[i.id] = 'tag:' + tr(i.name); }
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icons.json'), JSON.stringify(index));
fs.writeFileSync(path.join(OUT, 'icons.bin'), bin);
fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta));
console.log(`Done: ${entries.length} items, ${(bin.length / 1048576).toFixed(1)} MB. Bump V in public/scanworker.js so browsers fetch the new files.`);
