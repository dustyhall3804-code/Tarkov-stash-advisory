import assert from 'node:assert/strict';
process.env.GEMINI_API_KEY = 'test-key';
delete process.env.GEMINI_MODEL;
delete process.env.SCAN_PASSCODE;

// Fake Gemini. `plan` maps a model name to: 'ok', 'throw' (network error), a status number,
// or [status, message]. Models not in the plan act retired, like gemini-2.5-flash does for new keys.
let plan = {};
let listed = [];
let calls = [];
const RETIRED = [404, 'This model models/x is no longer available to new users. Please update your code.'];
const okItems = [{ label: 'LEDX', guess: 'LEDX Skin Transilluminator', count: 1, fir: true }, { label: '<script>', count: 'x' }, { label: '', count: 2 }];
globalThis.fetch = async (url, opts = {}) => {
  if (/\/models\?pageSize/.test(url)) {
    calls.push({ model: 'LIST' });
    return new Response(JSON.stringify({ models: listed }), { status: 200 });
  }
  const model = url.match(/models\/([^:]+):/)[1];
  calls.push({ model, body: JSON.parse(opts.body), key: opts.headers['x-goog-api-key'] });
  const what = plan[model] ?? RETIRED;
  if (what === 'throw') throw new TypeError('fetch failed');
  if (what === 'ok') return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(okItems) }] } }] }), { status: 200 });
  const [status, message] = Array.isArray(what) ? what : [what, `fake error ${what}`];
  return new Response(JSON.stringify({ error: { message } }), { status });
};

// A fresh copy of the function for each test, so "last model that worked" starts empty.
let n = 0;
const load = async () => import(`../netlify/functions/scan.mjs?fresh=${n++}`);
let mod = await load();
const req = (b, headers = {}) => new Request('http://x/api/scan', { method: 'POST', body: JSON.stringify(b), headers });
const img = { image: 'aGVsbG8=', mimeType: 'image/jpeg' };
const run = async (p, b = img, headers) => { plan = p; calls = []; const r = await mod.default(req(b, headers)); return { r, j: await r.json() }; };
let passed = 0;
const t = async (name, fn) => { mod = await load(); listed = []; await fn(); passed++; console.log('ok -', name); };

await t('uses the first current model and cleans the item list', async () => {
  const { r, j } = await run({ 'gemini-3.8-flash': 'ok' });
  assert.equal(r.status, 200);
  assert.equal(j.model, 'gemini-3.8-flash');
  assert.equal(j.items.length, 2, 'empty labels dropped');
  assert.equal(j.items[1].count, 1, 'bad count coerced');
  assert.equal(calls[0].key, 'test-key');
  assert.equal(calls[0].body.contents[0].parts[0].inlineData.data, 'aGVsbG8=');
});
await t('retired models (any status) are skipped until one works', async () => {
  const { r, j } = await run({ 'gemini-3.8-flash': [400, 'no longer available'], 'gemini-3.6-flash': [403, 'not available to new users'], 'gemini-flash-latest': 'ok' });
  assert.equal(r.status, 200);
  assert.equal(j.model, 'gemini-flash-latest');
});
await t('when every known name is retired, asks Google for this key\'s models', async () => {
  listed = [
    { name: 'models/gemini-3.9-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.9-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
    { name: 'models/gemini-3.9-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4.0-flash', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
  ];
  const { r, j } = await run({ 'gemini-3.9-flash': 'ok' });
  assert.equal(r.status, 200);
  assert.equal(j.model, 'gemini-3.9-flash');
  const order = calls.map(c => c.model);
  assert.ok(order.includes('LIST'));
  assert.ok(!order.includes('gemini-3.9-flash-image'), 'image models skipped');
  assert.ok(!order.includes('gemini-4.0-flash'), 'models without generateContent skipped');
  assert.equal(order.filter(m => m === 'gemini-3.8-flash').length, 1, 'no model tried twice');
});
await t('remembers the model that worked and tries it first next time', async () => {
  await run({ 'gemini-flash-lite-latest': 'ok' });
  await run({ 'gemini-flash-lite-latest': 'ok', 'gemini-3.8-flash': 'ok' });
  assert.equal(calls[0].model, 'gemini-flash-lite-latest');
  assert.equal(calls.length, 1);
});
await t('GEMINI_MODEL is tried before the built-in list', async () => {
  process.env.GEMINI_MODEL = 'gemini-custom';
  mod = await load();
  const { j } = await run({ 'gemini-custom': 'ok', 'gemini-3.8-flash': 'ok' });
  assert.equal(j.model, 'gemini-custom');
  delete process.env.GEMINI_MODEL;
});
await t('a network error on one model tries the next', async () => {
  const { r, j } = await run({ 'gemini-3.8-flash': 'throw', 'gemini-3.6-flash': 'ok' });
  assert.equal(r.status, 200);
  assert.equal(j.model, 'gemini-3.6-flash');
});
await t('a bad API key stops right away with a clear message', async () => {
  const { r, j } = await run({ 'gemini-3.8-flash': [400, 'API key not valid. Please pass a valid API key.'], 'gemini-3.6-flash': 'ok' });
  assert.equal(r.status, 502);
  assert.equal(calls.length, 1);
  assert.match(j.error, /API key/);
});
await t('rate limited everywhere gives 429', async () => {
  const { r } = await run({ 'gemini-3.8-flash': 429, 'gemini-3.6-flash': 429 });
  assert.equal(r.status, 429);
});
await t('nothing works: 502 naming each model and its error', async () => {
  const { r, j } = await run({ 'gemini-3.6-flash': 'throw' });
  assert.equal(r.status, 502);
  assert.match(j.error, /No Gemini model worked/);
  assert.match(j.error, /gemini-3\.8-flash: This model models\/x is no longer available to new users\./);
  assert.match(j.error, /gemini-3\.6-flash: Could not reach Gemini/);
  assert.doesNotMatch(j.error, /Please update your code/, 'messages trimmed to their first sentence');
});
await t('input checks', async () => {
  assert.equal((await run({}, { image: 'aGVsbG8=', mimeType: 'text/html' })).r.status, 400);
  assert.equal((await mod.default(new Request('http://x/api/scan'))).status, 405);
  assert.equal((await run({}, { image: 'A'.repeat(8_000_000) })).r.status, 413);
});
await t('passcode: required when set, accepted when right', async () => {
  process.env.SCAN_PASSCODE = 'squad';
  let { r, j } = await run({ 'gemini-3.8-flash': 'ok' });
  assert.equal(r.status, 401);
  assert.equal(j.needPasscode, true);
  assert.equal(calls.length, 0, 'Gemini not called without the passcode');
  ({ r } = await run({ 'gemini-3.8-flash': 'ok' }, img, { 'x-scan-passcode': 'wrong' }));
  assert.equal(r.status, 401);
  ({ r } = await run({ 'gemini-3.8-flash': 'ok' }, img, { 'x-scan-passcode': 'squad' }));
  assert.equal(r.status, 200);
  delete process.env.SCAN_PASSCODE;
});
await t('missing API key gives 500', async () => {
  delete process.env.GEMINI_API_KEY;
  assert.equal((await run({})).r.status, 500);
  process.env.GEMINI_API_KEY = 'test-key';
});
await t('rate limit rule is declared', async () => {
  assert.equal(mod.config.path, '/api/scan');
  assert.ok(mod.config.rateLimit.windowLimit > 0 && mod.config.rateLimit.windowSize <= 180);
});

console.log(`\nscan function: ${passed} checks passed`);
