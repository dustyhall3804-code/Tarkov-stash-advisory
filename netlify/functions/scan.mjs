// Netlify Function: POST /api/scan  { image: <base64>, mimeType: "image/jpeg" }
// Sends the screenshot to Gemini and returns the item labels it can read.
// The Google API key lives in the GEMINI_API_KEY environment variable, never in the browser.
// Optional: set SCAN_PASSCODE so only people you give the passcode to can use your key.

const MODELS = [...new Set([process.env.GEMINI_MODEL, 'gemini-3.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash'].filter(Boolean))];
const MAX_BYTES = 5 * 1024 * 1024;
// Netlify allows 60 s per request; leave room to try a second model if the first one stalls.
const CALL_TIMEOUT_MS = 25_000;
// Failures where another model may still work: model missing (404), that model's quota used up (429),
// Google overloaded (5xx), or the request never got an answer (0 = network error or timeout).
// 400 / 401 / 403 mean a bad request or a bad key, which no other model will fix.
const TRY_NEXT = new Set([0, 404, 429, 500, 502, 503, 504]);

const PROMPT = `This is a screenshot of an Escape from Tarkov inventory or stash grid.
Every item tile has a SHORT NAME printed in its top-right corner (for example "Salewa", "GPU", "M4A1", "Tushonka", "LEDX", "Bolts").
Stackable items (ammo, money, some barter items) show a quantity number in the bottom-right corner.

Return one entry per distinct item you can see:
- label: the short name text exactly as printed on the tile
- guess: the full in-game item name if you recognise it, otherwise ""
- count: total quantity across all copies of that item (add stack numbers; separate tiles each count as 1 unless they show a stack number)
- fir: true only if the tile shows the small "found in raid" checkmark icon, otherwise false

Rules: only list items that are actually visible. Do not list items hidden inside closed containers. Do not invent items. If a label is unreadable, skip it.`;

const SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      label: { type: 'STRING' },
      guess: { type: 'STRING' },
      count: { type: 'INTEGER' },
      fir: { type: 'BOOLEAN' },
    },
    required: ['label', 'count'],
  },
};

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

async function callGemini(model, key, image, mimeType) {
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType, data: image } }, { text: PROMPT }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA },
      }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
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
    .map(x => ({ label: x.label.trim(), guess: String(x.guess || '').trim(), count: Math.max(1, Math.min(1_000_000, parseInt(x.count, 10) || 1)), fir: !!x.fir }));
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

  const tried = [];
  for (const model of MODELS) {
    const r = await callGemini(model, key, image, mimeType);
    if (r.ok) return json(200, { model, items: readItems(r.body) });
    tried.push(r);
    if (!TRY_NEXT.has(r.status)) break;
  }

  const last = tried[tried.length - 1];
  // Report the most useful failure: a rate limit on any model beats "model not found" on another.
  if (tried.some(r => r.status === 429)) return json(429, { error: 'Gemini rate limit hit. Wait a minute and try again.' });
  const msg = last?.body?.error?.message || `Gemini error ${last?.status}`;
  return json(502, { error: msg });
};

export const config = {
  path: '/api/scan',
  // Netlify's built-in limit (works on the free plan): at most 10 scans per minute from one IP address.
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
