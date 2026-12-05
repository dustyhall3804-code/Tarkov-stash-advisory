// Netlify Function: POST /api/scan  { image: <base64>, mimeType: "image/jpeg" }
// Sends the screenshot to Gemini and returns the item labels it can read.
// The Google API key lives in the GEMINI_API_KEY environment variable, never in the browser.
// Optional: set SCAN_PASSCODE so only people you give the passcode to can use your key.

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
// Google retires model names often (gemini-2.5-flash and gemini-3.5-flash are already gone for new keys).
// Try these in order; if none works, ask Google which Flash models this key can use and try those.
const MODELS = [...new Set([
  process.env.GEMINI_MODEL,
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-flash-latest',
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
].filter(Boolean))];
const MAX_DISCOVERED = 3;
const MAX_BYTES = 5 * 1024 * 1024;
// Netlify allows 60 s per request. Most failures (retired model, quota) come back in under a second;
// this cap stops one stalled model from using up the whole minute.
const CALL_TIMEOUT_MS = 20_000;
const TOTAL_BUDGET_MS = 50_000;

// The model that last worked on this server instance; tried first next time.
let lastGood = null;

// A bad or missing API key will fail on every model, so stop instead of trying the rest.
const isKeyProblem = r => r.status === 401 || /api key|api_key/i.test(r.body?.error?.message || '');

const PROMPT = `This is a screenshot from Escape from Tarkov. It can be:
- the stash grid,
- the character/gear screen: equipped gear slots on the LEFT, the stash grid on the RIGHT, and open container windows on top. Each window has a title bar with the container's name (for example "Tri-Zip", "T H I C C Item case", "Osprey MK4A (A)", "Junk box"). Windows can overlap each other,
- a search or filtered view that shows matching items laid out in one list or grid.

LIST: every item tile inside the stash grid, inside an open container window, or in the search results.
DO NOT LIST:
- the equipped gear slots on the left side of the gear screen (earpiece, headwear, face cover, armband, body armor, eyewear, tactical rig, the player's own dog tag slot, secure container / pouch, sheath, holster, on sling, on back, backpack, pockets, special slots) and the quick-use bar,
- window title bars, tab names, menu text, money balances, health, weight or any other interface text,
- tiles that are mostly covered or cut off at the edge so the name cannot be read,
- items hidden inside containers that are not open.
A container tile itself (a case, backpack or rig lying in the stash grid) IS an item: list it once.

Every item tile has a SHORT NAME printed in its top-right corner (for example "Salewa", "GPU", "M4A1", "Tushonka", "LEDX", "Bolts", "TG meeting").

For each entry return:
- label: the short name text exactly as printed on the tile. Copy the letters; do not expand or correct them.
- guess: the full in-game item name ONLY if you are sure it is the item whose short name is printed on the tile, otherwise "". Never guess from a word that only looks similar.
- where: the title of the window the tile is in, exactly as shown; "stash" for the stash grid; "search" for a search results view.
- count: each separate tile is 1. Only use a number on the tile when it is a STACK SIZE: a plain number in the bottom-right corner of stackable items like ammo, money or some barter items.
  Do NOT treat these as counts: durability, uses or resource numbers like "85/100", "0/40", "400/400" or "3/3", armor class, ammo loaded in a magazine, key uses, or the level number on a dog tag. Those tiles count as 1.
- fir: true only if the tile shows the small "found in raid" checkmark icon, otherwise false.
- dogtag: true only for dog tags, otherwise false.

Dog tags: a dog tag tile shows a small metal tag picture, a dead player's NICKNAME at the top (like "Killa_Hunter99" or "Thiccie_S") and usually a level number at the bottom. The nickname is NOT an item name: never use it as the label or guess, and never turn it into an item ("Thiccie" is not a THICC case).
- For a dog tag set dogtag true, and set label and guess to "Dogtag BEAR" or "Dogtag USEC" when the faction is visible, otherwise "Dogtag".
- Combine all dog tags of the same faction in the same window into one entry, with count = number of tags.

Combine identical items in the same window into one entry and add their counts. Never list the same tile twice. Only list items that are actually visible; do not invent items. If a label is unreadable, skip it.`;

const SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      label: { type: 'STRING' },
      guess: { type: 'STRING' },
      count: { type: 'INTEGER' },
      fir: { type: 'BOOLEAN' },
      where: { type: 'STRING' },
      dogtag: { type: 'BOOLEAN' },
    },
    required: ['label', 'count'],
  },
};

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

// Ask Google which models this key can use; keep plain Flash / Flash-Lite text models, newest first.
async function discoverModels(key) {
  try {
    const res = await fetch(`${API_BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return [];
    const body = await res.json();
    const ver = n => (n.match(/gemini-([\d.]+)/)?.[1] || '0').split('.').map(Number);
    const newer = (a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); } return 0; };
    return (body.models || [])
      .filter(m => (m.supportedGenerationMethods || m.supportedActions || []).includes('generateContent'))
      .map(m => String(m.name || '').replace(/^models\//, ''))
      .filter(n => /^gemini-[\d.]+-flash(-lite)?$/.test(n))
      .sort((a, b) => newer(a, b) || (a.endsWith('-lite') - b.endsWith('-lite')));
  } catch {
    return [];
  }
}

async function callGemini(model, key, image, mimeType, timeoutMs = CALL_TIMEOUT_MS) {
  let res;
  try {
    res = await fetch(`${API_BASE}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType, data: image } }, { text: PROMPT }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const why = e?.name === 'TimeoutError' ? 'it took too long to answer' : 'the request failed';
    return { ok: false, status: 0, body: { error: { message: `Could not reach Gemini (${why}). Try again in a moment.` } } };
  }
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

function readItems(body) {
  const text = body?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '[]';
  let items;
  try { items = JSON.parse(text); } catch { items = []; }
  if (!Array.isArray(items)) items = [];
  return items
    .filter(x => x && typeof x.label === 'string' && x.label.trim())
    .slice(0, 300)
    .map(x => ({ label: x.label.trim(), guess: String(x.guess || '').trim(), count: Math.max(1, Math.min(1_000_000, parseInt(x.count, 10) || 1)), fir: !!x.fir, where: String(x.where || 'stash').trim().slice(0, 60) || 'stash', dogtag: !!x.dogtag }));
}

export default async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'Use POST' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return json(500, { error: 'GEMINI_API_KEY is not set in Netlify environment variables.' });

  const passcode = process.env.SCAN_PASSCODE;
  if (passcode && req.headers.get('x-scan-passcode') !== passcode) {
    return json(401, { error: 'This site needs a passcode to scan. Ask whoever sent you the link.', needPasscode: true });
  }

  let payload;
  try { payload = await req.json(); } catch { return json(400, { error: 'Body must be JSON' }); }
  const { image, mimeType = 'image/jpeg' } = payload || {};
  if (typeof image !== 'string' || !image.length) return json(400, { error: 'Missing image' });
  if (image.length * 0.75 > MAX_BYTES) return json(413, { error: 'Image too large (max 5 MB). The page shrinks images automatically; try a smaller crop.' });
  if (!/^image\/(png|jpeg|webp)$/.test(mimeType)) return json(400, { error: 'Only PNG, JPEG or WebP' });

  const started = Date.now();
  const tried = [];
  const attempt = async model => {
    const left = TOTAL_BUDGET_MS - (Date.now() - started);
    const r = await callGemini(model, key, image, mimeType, Math.max(1_000, Math.min(CALL_TIMEOUT_MS, left)));
    tried.push({ model, ...r });
    if (r.ok) lastGood = model;
    return r;
  };
  const outOfTime = () => Date.now() - started > TOTAL_BUDGET_MS;

  const order = [...new Set([lastGood, ...MODELS].filter(Boolean))];
  for (const model of order) {
    const r = await attempt(model);
    if (r.ok) return json(200, { model, items: readItems(r.body) });
    if (isKeyProblem(r) || outOfTime()) return failure(tried);
  }
  // Every known name failed: find out what this key can actually use.
  const found = (await discoverModels(key)).filter(m => !order.includes(m)).slice(0, MAX_DISCOVERED);
  for (const model of found) {
    if (outOfTime()) break;
    const r = await attempt(model);
    if (r.ok) return json(200, { model, items: readItems(r.body) });
    if (isKeyProblem(r)) break;
  }
  return failure(tried);
};

function failure(tried) {
  const last = tried[tried.length - 1];
  if (last && isKeyProblem(last)) {
    return json(502, { error: `Gemini rejected the API key: ${last.body?.error?.message || last.status}. Check GEMINI_API_KEY in Netlify.` });
  }
  // A rate limit is the most useful thing to report: the other models failing usually just means "retired".
  if (tried.some(r => r.status === 429)) return json(429, { error: 'Gemini rate limit hit. Wait a minute and try again.' });
  const short = s => String(s || '').split(/(?<=\.)\s/)[0].slice(0, 140);
  const detail = tried.map(r => `${r.model}: ${short(r.body?.error?.message) || `error ${r.status}`}`).join(' | ');
  return json(502, { error: `No Gemini model worked. Set GEMINI_MODEL in Netlify to a current model name from aistudio.google.com. Details: ${detail}` });
}

export const config = {
  path: '/api/scan',
  // Netlify's built-in limit (works on the free plan): at most 20 scans per minute from one IP address.
  // The page waits and retries when it hits this, so long batches of screenshots still finish.
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
