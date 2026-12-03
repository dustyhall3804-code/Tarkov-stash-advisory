import assert from 'node:assert/strict';
process.env.GEMINI_API_KEY = 'test-key';
delete process.env.GEMINI_MODEL;
delete process.env.SCAN_PASSCODE;

// Fake Gemini. `plan` maps a model name to what it does: a status number, 'ok', or 'throw' (network error).
let plan = {};
let calls = [];
const okItems = [{ label: 'LEDX', guess: 'LEDX Skin Transilluminator', count: 1, fir: true }, { label: '<script>', count: 'x' }, { label: '', count: 2 }];
globalThis.fetch = async (url, opts) => {
  const model = url.match(/models\/([^:]+):/)[1];
  calls.push({ model, body: JSON.parse(opts.body), key: opts.headers['x-goog-api-key'] });
  const what = plan[model] ?? 404;
  if (what === 'throw') throw new TypeError('fetch failed');
  if (what === 'ok') return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(okItems) }] } }] }), { status: 200 });
  return new Response(JSON.stringify({ error: { message: `fake error ${what}` } }), { status: what });
};
const { default: handler, config } = await import('../netlify/functions/scan.mjs');
const req = (b, headers = {}) => new Request('http://x/api/scan', { method: 'POST', body: JSON.stringify(b), headers });
const img = { image: 'aGVsbG8=', mimeType: 'image/jpeg' };
const run = async (p, b = img, headers) => { plan = p; calls = []; const r = await handler(req(b, headers)); return { r, j: await r.json() }; };
let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

await t('falls back after a 404 and cleans the item list', async () => {
  const { r, j } = await run({ 'gemini-flash-latest': 'ok' });
  assert.equal(r.status, 200);
  assert.equal(j.model, 'gemini-flash-latest');
  assert.equal(j.items.length, 2, 'empty labels dropped');
  assert.equal(j.items[1].count, 1, 'bad count coerced');
  assert.equal(calls[0].key, 'test-key');
  assert.equal(calls[0].body.contents[0].parts[0].inlineData.data, 'aGVsbG8=');
});
await t('a network error on one model tries the next', async () => {
  const { r, j } = await run({ 'gemini-3.5-flash': 'throw', 'gemini-flash-latest': 'ok' });
  assert.equal(r.status, 200);
  assert.equal(j.model, 'gemini-flash-latest');
});
await t('network errors everywhere give a clear 502, not a crash', async () => {
  const { r, j } = await run({ 'gemini-3.5-flash': 'throw', 'gemini-flash-latest': 'throw', 'gemini-2.5-flash': 'throw' });
  assert.equal(r.status, 502);
  assert.match(j.error, /Could not reach Gemini/);
});
await t('a 429 or 503 on one model tries the next', async () => {
  let { j } = await run({ 'gemini-3.5-flash': 429, 'gemini-flash-latest': 'ok' });
  assert.equal(j.model, 'gemini-flash-latest');
  ({ j } = await run({ 'gemini-3.5-flash': 503, 'gemini-flash-latest': 404, 'gemini-2.5-flash': 'ok' }));
  assert.equal(j.model, 'gemini-2.5-flash');
});
await t('rate limit is reported even when a later model is missing', async () => {
  const { r } = await run({ 'gemini-3.5-flash': 429, 'gemini-flash-latest': 404, 'gemini-2.5-flash': 404 });
  assert.equal(r.status, 429);
});
await t('a bad key (403) stops right away', async () => {
  const { r, j } = await run({ 'gemini-3.5-flash': 403, 'gemini-flash-latest': 'ok' });
  assert.equal(r.status, 502);
  assert.equal(calls.length, 1);
  assert.match(j.error, /403/);
});
await t('input checks', async () => {
  assert.equal((await run({}, { image: 'aGVsbG8=', mimeType: 'text/html' })).r.status, 400);
  assert.equal((await handler(new Request('http://x/api/scan'))).status, 405);
  assert.equal((await run({}, { image: 'A'.repeat(8_000_000) })).r.status, 413);
});
await t('passcode: required when set, accepted when right', async () => {
  process.env.SCAN_PASSCODE = 'squad';
  let { r, j } = await run({ 'gemini-3.5-flash': 'ok' });
  assert.equal(r.status, 401);
  assert.equal(j.needPasscode, true);
  assert.equal(calls.length, 0, 'Gemini not called without the passcode');
  ({ r } = await run({ 'gemini-3.5-flash': 'ok' }, img, { 'x-scan-passcode': 'wrong' }));
  assert.equal(r.status, 401);
  ({ r } = await run({ 'gemini-3.5-flash': 'ok' }, img, { 'x-scan-passcode': 'squad' }));
  assert.equal(r.status, 200);
  delete process.env.SCAN_PASSCODE;
});
await t('missing API key gives 500', async () => {
  delete process.env.GEMINI_API_KEY;
  assert.equal((await run({})).r.status, 500);
  process.env.GEMINI_API_KEY = 'test-key';
});
await t('rate limit rule is declared', async () => {
  assert.equal(config.path, '/api/scan');
  assert.ok(config.rateLimit.windowLimit > 0 && config.rateLimit.windowSize <= 180);
});

console.log(`\nscan function: ${passed} checks passed`);
