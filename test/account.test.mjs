import assert from 'node:assert/strict';
import { makeHandler, makeSession, readSession } from '../netlify/functions/account.mjs';

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

const SECRET = 'test-secret-0123456789abcdef';
const env = { GOOGLE_CLIENT_ID: 'client-1', SESSION_SECRET: SECRET };
const mem = new Map();
const store = {
  get: async k => mem.get(k) ?? null,
  setJSON: async (k, v) => { mem.set(k, v); },
  delete: async k => { mem.delete(k); },
};
const verify = async cred => {
  if (cred !== 'good-token') throw new Error('Google did not accept that sign-in.');
  return { sub: 'g-123', email: 'player@example.com', name: 'Player' };
};
const handler = makeHandler({ getStore: async () => store, verify, env });
const BASE = 'https://stash.example';
const call = (path, { method = 'GET', body, cookie, origin } = {}) => handler(new Request(`${BASE}/api/account/${path}`, {
  method,
  body: body == null ? undefined : JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) },
}));
const cookieFrom = res => res.headers.get('set-cookie').split(';')[0];

await t('config hides sign-in when it is not set up', async () => {
  const off = makeHandler({ getStore: async () => store, verify, env: {} });
  const body = await (await off(new Request(`${BASE}/api/account/config`))).json();
  assert.deepEqual(body, { enabled: false, googleClientId: null });
  assert.equal((await off(new Request(`${BASE}/api/account/me`))).status, 503);
});
await t('config gives the client id when set up', async () => {
  assert.deepEqual(await (await call('config')).json(), { enabled: true, googleClientId: 'client-1' });
});
await t('a bad Google token is refused and sets no cookie', async () => {
  const res = await call('login', { method: 'POST', body: { credential: 'forged' } });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
});
let cookie;
await t('sign in: new account has no data, cookie is HttpOnly and Secure', async () => {
  const res = await call('login', { method: 'POST', body: { credential: 'good-token' } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data, null);
  assert.equal(body.user.name, 'Player');
  const raw = res.headers.get('set-cookie');
  assert.match(raw, /HttpOnly/);
  assert.match(raw, /Secure/);
  assert.match(raw, /SameSite=Lax/);
  cookie = cookieFrom(res);
});
await t('saved data comes back on the next visit and the next sign-in', async () => {
  const data = { 'tsa-inventory-regular': '{"gpu":{"n":2,"fir":1}}', 'tsa-settings': '{"level":30}' };
  assert.equal((await call('data', { method: 'PUT', body: { data }, cookie, origin: BASE })).status, 200);
  assert.deepEqual((await (await call('me', { cookie })).json()).data, data);
  const again = await (await call('login', { method: 'POST', body: { credential: 'good-token' } })).json();
  assert.deepEqual(again.data, data);
  assert.ok(again.updatedAt > 0);
});
await t('no cookie, or a tampered cookie, is not signed in', async () => {
  assert.equal((await (await call('me')).json()).user, null);
  assert.equal((await call('data', { method: 'PUT', body: { data: {} } })).status, 401);
  const [payload, sig] = cookie.split('=')[1].split('.');
  const evil = Buffer.from(JSON.stringify({ sub: 'someone-else', exp: Date.now() + 1e9 })).toString('base64url');
  assert.equal((await (await call('me', { cookie: `tsa_session=${evil}.${sig}` })).json()).user, null);
  assert.equal((await call('data', { method: 'PUT', body: { data: {} }, cookie: `tsa_session=${payload}.x${sig.slice(1)}` })).status, 401);
});
await t('sessions expire', async () => {
  const s = makeSession({ sub: 'a', name: 'n', email: '' }, SECRET, 0);
  assert.ok(readSession(s, SECRET, 1000));
  assert.equal(readSession(s, SECRET, 31 * 864e5), null);
  assert.equal(readSession(s, 'other-secret-0123456789', 1000), null);
});
await t('changes from another website are blocked', async () => {
  const res = await call('data', { method: 'PUT', body: { data: {} }, cookie, origin: 'https://evil.example' });
  assert.equal(res.status, 403);
});
await t('bad or oversized data is refused', async () => {
  assert.equal((await call('data', { method: 'PUT', body: { data: [1, 2] }, cookie })).status, 400);
  assert.equal((await call('data', { method: 'PUT', body: { data: { big: 'x'.repeat(600 * 1024) } }, cookie })).status, 413);
});
await t('delete removes the saved data and signs out', async () => {
  const res = await call('data', { method: 'DELETE', cookie, origin: BASE });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(mem.size, 0);
});

console.log(`\naccount: ${passed} checks passed`);
