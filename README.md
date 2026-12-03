# Stash Advisor (Tarkov keep or sell)

Screenshot your Escape from Tarkov stash, get a keep / sell-to-flea / sell-to-trader call for every item.

- **Prices, quests and hideout needs** come from the free tarkov.dev data through this site's `/api/data` function (refreshed every 15 min). Nothing to update after a wipe or season reset.
  - If the tarkov.dev API is down, the function reads tarkov.dev's backup data files (json.tarkov.dev) instead.
  - If both are down, it serves the last prices that worked (saved in Netlify Blobs, kept across redeploys) and the page says how old they are. Each browser also keeps its own last copy.
- **Screenshot reading** goes through a Netlify Function that calls Google Gemini. Your API key stays on the server.
- **Per-person progress** (level, faction, finished quests, hideout levels, PvP/PvE) is saved in each friend's own browser.

## Deploy (about 10 minutes)

Netlify's drag-and-drop deploy does NOT run functions, so use Git:

1. Create a new GitHub repo and push this folder to it.
2. In Netlify: **Add new site > Import an existing project**, pick the repo. Leave build command empty. Publish directory and functions folder are read from `netlify.toml`.
3. Get a Gemini key at https://aistudio.google.com/apikey
4. In Netlify: **Site configuration > Environment variables**, add `GEMINI_API_KEY` = your key. Optional: `GEMINI_MODEL` to force a model (default tries `gemini-3.5-flash`, then `gemini-flash-latest`, then `gemini-2.5-flash`).
5. Recommended: also add `SCAN_PASSCODE` = any word you pick. Friends get asked for it the first time they scan, and their browser remembers it. Without it, anyone who finds the URL can spend your Gemini quota.
6. Redeploy. Send your friends the URL (and the passcode).

## How the call is made

1. If open quests (giveItem / plantItem objectives) or unbuilt hideout levels need the item, keep that many. Warns if the quest needs Found in Raid.
2. Otherwise compare the best trader price against flea price minus the listing fee (same formula tarkov.dev uses; Intel Center 3 discount applied if set). Flea wins only if it beats the trader by 10% or 2,000 RUB, whichever is bigger. Flea level locks and flea-banned items fall back to traders.
3. Hints for cheap consumables (keep for raids), gear (keep if you'd run it) and anything over 50k per slot.

## Limits to know

- The Analyze button stays off until prices have loaded: it needs the item list to match what the AI reads. On a brand-new site, prices must load once successfully before there is a saved copy to fall back on.

- The AI reads the short-name labels on item tiles. Small or cluttered screenshots cause misreads; the page flags fuzzy matches and lets you correct any row.
- Gemini's free tier is rate limited and Google may use free-tier inputs to improve its products. If friends hit limits, enable billing on the key.
- Scans are limited to 10 per minute per IP address (Netlify's built-in rate limit, free on all plans). Without `SCAN_PASSCODE`, anyone with the URL can still use your key's quota within that limit.
- If one Gemini model is missing, rate limited, overloaded or unreachable, the function tries the next one. A bad key stops straight away with Google's error message.

## Tests

`npm test` runs the decision logic tests, the scan function tests (with a fake Gemini) and the data function tests (with a small fake tarkov.dev dataset). No key or network needed.
