// Netlify Function: GET /api/data/regular  or  /api/data/pve
// Returns items, quests, hideout and flea settings for the page.
// Order: a copy saved in the last 15 minutes -> tarkov.dev API -> tarkov.dev backup files -> the last copy that ever worked.
// The last good copy is kept in Netlify Blobs, so it survives redeploys and tarkov.dev outages.

import { loadFresh } from '../lib/tarkov-data.mjs';

const FRESH_MS = 15 * 60 * 1000;

const json = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export function makeHandler({ getStore, load = loadFresh, now = () => Date.now() }) {
  return async (req) => {
    if (req.method !== 'GET') return json(405, { error: 'Use GET' });
    const mode = new URL(req.url).pathname.split('/').pop() === 'pve' ? 'pve' : 'regular';
    const key = `snapshot-${mode}`;

    let store = null;
    let saved = null;
    try {
      store = await getStore();
      saved = await store.get(key, { type: 'json' });
    } catch { /* storage unavailable: still try a live load */ }

    const reply = (snap, stale, problem) => json(200, JSON.stringify({ ...snap, stale, problem: problem || null }));

    if (saved?.data && now() - saved.savedAt < FRESH_MS) return reply(saved, false);

    try {
      const { data, source } = await load(mode);
      const snap = { savedAt: now(), source, data };
      if (store) await store.setJSON(key, snap).catch(() => {});
      return reply(snap, false);
    } catch (e) {
      if (saved?.data) return reply(saved, true, e.message);
      return json(503, { error: `Prices are unavailable right now and none have been saved yet. ${e.message}` });
    }
  };
}

export default makeHandler({
  getStore: async () => (await import('@netlify/blobs')).getStore('tarkov-data'),
});

export const config = { path: '/api/data/:mode' };
