// Netlify Function: Google sign-in and saved data, at /api/account/...
//   GET    /api/account/config  -> { enabled, googleClientId }
//   POST   /api/account/login   { credential } (the ID token from the Google button) -> { user, data, updatedAt }
//   GET    /api/account/me      -> { user, data, updatedAt }, or { user: null } when signed out
//   PUT    /api/account/data    { data } -> { updatedAt }
//   POST   /api/account/logout
//   DELETE /api/account/data    -> deletes everything saved for this account
//
// Needs two environment variables in Netlify:
//   GOOGLE_CLIENT_ID  the OAuth "Web application" client ID from Google Cloud
//   SESSION_SECRET    any long random string; it signs the sign-in cookie
// Without them the page simply hides the sign-in button and keeps data in the browser only.
// Saved data lives in Netlify Blobs (store "accounts"), one entry per Google account id.

import { createHmac, timingSafeEqual } from 'node:crypto';

const COOKIE = 'tsa_session';
const SESSION_DAYS = 30;
const MAX_BYTES = 512 * 1024;

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
});

const b64 = s => Buffer.from(s).toString('base64url');
const unb64 = s => Buffer.from(s, 'base64url').toString();
const sign = (payload, secret) => createHmac('sha256', secret).update(payload).digest('base64url');

export function makeSession(user, secret, now = Date.now()) {
  const payload = b64(JSON.stringify({ sub: user.sub, name: user.name, email: user.email, exp: now + SESSION_DAYS * 864e5 }));
  return `${payload}.${sign(payload, secret)}`;
}

export function readSession(value, secret, now = Date.now()) {
  const [payload, sig] = String(value || '').split('.');
  if (!payload || !sig) return null;
  const want = Buffer.from(sign(payload, secret));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(unb64(payload));
    return s.exp > now && s.sub ? s : null;
  } catch { return null; }
}

const cookieOf = req => (req.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const setCookie = (value, maxAge) => `${COOKIE}=${value}; Path=/api/account; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// Asks Google whether the ID token is genuine, unexpired and made for this site.
export async function verifyGoogle(credential, clientId) {
  const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('Google did not accept that sign-in. Try again.');
  const t = await res.json();
  if (t.aud !== clientId) throw new Error('That sign-in was made for a different site.');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)) throw new Error('That sign-in did not come from Google.');
  if (Number(t.exp) * 1000 < Date.now()) throw new Error('That sign-in expired. Try again.');
  return { sub: String(t.sub), email: t.email_verified === 'true' || t.email_verified === true ? String(t.email || '') : '', name: String(t.name || t.given_name || t.email || 'Player') };
}

// Only accept changes sent by this site's own page.
const sameSite = req => {
  const origin = req.headers.get('origin');
  return !origin || origin === new URL(req.url).origin;
};

export function makeHandler({ getStore, verify = verifyGoogle, env = process.env, now = () => Date.now() }) {
  return async (req) => {
    const clientId = env.GOOGLE_CLIENT_ID || '';
    const secret = env.SESSION_SECRET || '';
    const enabled = Boolean(clientId && secret.length >= 16);
    const action = new URL(req.url).pathname.split('/').filter(Boolean).pop();

    if (action === 'config') return json(200, { enabled, googleClientId: enabled ? clientId : null });
    if (!enabled) return json(503, { error: 'Sign-in is not set up on this site (GOOGLE_CLIENT_ID and SESSION_SECRET).' });
    if (req.method !== 'GET' && !sameSite(req)) return json(403, { error: 'Blocked: request from another site.' });

    const store = await getStore();
    const load = async sub => (await store.get(`user-${sub}`, { type: 'json' })) || null;

    if (action === 'login' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      if (!body.credential) return json(400, { error: 'Missing Google credential.' });
      let user;
      try { user = await verify(String(body.credential), clientId); } catch (e) { return json(401, { error: e.message }); }
      const saved = await load(user.sub);
      return json(200, { user: { name: user.name, email: user.email }, data: saved?.data ?? null, updatedAt: saved?.updatedAt ?? null },
        { 'Set-Cookie': setCookie(makeSession(user, secret, now()), SESSION_DAYS * 86400) });
    }

    if (action === 'logout' && req.method === 'POST') return json(200, { ok: true }, { 'Set-Cookie': setCookie('', 0) });

    const session = readSession(cookieOf(req), secret, now());
    // Signed out is a normal answer for "who am I", not an error.
    if (!session && action === 'me') return json(200, { user: null }, cookieOf(req) ? { 'Set-Cookie': setCookie('', 0) } : {});
    if (!session) return json(401, { error: 'Not signed in.' }, cookieOf(req) ? { 'Set-Cookie': setCookie('', 0) } : {});
    const user = { name: session.name, email: session.email };

    if (action === 'me' && req.method === 'GET') {
      const saved = await load(session.sub);
      return json(200, { user, data: saved?.data ?? null, updatedAt: saved?.updatedAt ?? null });
    }

    if (action === 'data' && req.method === 'PUT') {
      const text = await req.text();
      if (text.length > MAX_BYTES) return json(413, { error: 'Too much data to save.' });
      let body;
      try { body = JSON.parse(text); } catch { return json(400, { error: 'Bad data.' }); }
      if (!body || typeof body.data !== 'object' || Array.isArray(body.data)) return json(400, { error: 'Bad data.' });
      const updatedAt = now();
      await store.setJSON(`user-${session.sub}`, { data: body.data, updatedAt, email: session.email });
      return json(200, { updatedAt });
    }

    if (action === 'data' && req.method === 'DELETE') {
      await store.delete(`user-${session.sub}`);
      return json(200, { ok: true }, { 'Set-Cookie': setCookie('', 0) });
    }

    return json(404, { error: 'Unknown account action.' });
  };
}

export default makeHandler({
  // Strong consistency: a save on one device is seen straight away on the next.
  getStore: async () => (await import('@netlify/blobs')).getStore({ name: 'accounts', consistency: 'strong' }),
});

export const config = { path: ['/api/account/config', '/api/account/login', '/api/account/logout', '/api/account/me', '/api/account/data'] };
