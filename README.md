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
4. In Netlify: **Site configuration > Environment variables**, add `GEMINI_API_KEY` = your key. Optional: `GEMINI_MODEL` to force a model. By default it tries `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-flash-latest`, `gemini-3.5-flash-lite` and `gemini-flash-lite-latest`; if Google has retired all of those, it asks Google which Flash models your key can use and tries the newest.
5. Recommended: also add `SCAN_PASSCODE` = any word you pick. Friends get asked for it the first time they scan, and their browser remembers it. Without it, anyone who finds the URL can spend your Gemini quota.
6. Redeploy. Send your friends the URL (and the passcode).

## Inventory tab

- Scan up to 30 screenshots at once (the best source is the in-game stash search, which lays every item out instead of hiding them in containers), then press **Add these to my inventory** (or **Replace my inventory with these** after scanning your whole stash). You can also add items by name and change counts by hand.
- Each item keeps a total count and how many are Found in Raid, so FIR-only hand-ins are checked properly.
- Adding to the inventory only adds what changed since the last add, so pressing the button twice, or adding again after scanning more screenshots, never counts anything twice.
- The scan ignores your equipped gear on the left of the gear screen and records which window (stash, or a container window such as "Junk" or "Tri-Zip") each item is in. With **Same window or stash panel in several screenshots: count it once** ticked (on by default), a window that shows up in several screenshots is counted once, and different windows add up. Untick it only when every screenshot shows different items (for example, search results scrolled a full page at a time).
- The short name printed on the tile decides the item. The AI's guess of the full name is only used when the tile text matches nothing, and then the result says "the AI guessed it: check it".
- Dog tags (whose tiles show a player's nickname, not an item name) are read as BEAR or USEC tags, and a nickname is never mistaken for an item. Quests that need tags from players of a minimum level show it.
- Filter by category, search, show only items needed for quests or hideout, only items safe to sell, or only FIR items.
- **What I can build** checks the next level of every hideout area against your items, plus the other areas it needs first. Trader loyalty and skill levels are listed but not checked.
- **Quests I can hand in** lists open quests you hold items for, ready ones first.
- Both quest lists (here and on the Quest items tab) can be grouped by how close you are, trader, map or level. Long groups start folded; click a heading to open it.
- "Mark as built" and "Hand in" update your profile and take the used items out of your inventory. Both have Undo.
- Saved in each person's browser, one inventory for PvP and one for PvE.

## Maps tab

- 13 maps (images in `public/maps/`), with zoom (scroll, pinch, double-click, + / - keys), drag to move, and full screen.
- Beside each map: raid time, player count, bosses with spawn chance, extracts grouped by PMC / Scav / shared, and transits (click one to jump to that map). These come from the same tarkov.dev data as prices.
- Ground Zero shows the under-21 or 21+ version based on the PMC level in My profile.
- Map art credits are shown under each map. Most maps are by Re3MR (re3mr.com, CC BY-NC-SA 4.0: free for non-commercial use with credit). The Lab map was drawn for an old game version, so some details may be out of date.

## How the call is made

1. If open quests (giveItem / plantItem objectives) or unbuilt hideout levels need the item, keep that many. Warns if the quest needs Found in Raid.
2. Otherwise compare the best trader price against flea price minus the listing fee (same formula tarkov.dev uses; Intel Center 3 discount applied if set). Flea wins only if it beats the trader by 10% or 2,000 RUB, whichever is bigger. Flea level locks and flea-banned items fall back to traders.
3. Hints for cheap consumables (keep for raids), gear (keep if you'd run it) and anything over 50k per slot.

## Limits to know

- The Analyze button stays off until prices have loaded: it needs the item list to match what the AI reads. On a brand-new site, prices must load once successfully before there is a saved copy to fall back on.

- The AI reads the short-name labels on item tiles. Small or cluttered screenshots cause misreads; the page flags fuzzy matches and lets you correct any row.
- Gemini's free tier is rate limited and Google may use free-tier inputs to improve its products. If friends hit limits, enable billing on the key.
- Scans are limited to 20 per minute per IP address (the page waits and carries on when it hits the limit) (Netlify's built-in rate limit, free on all plans). Without `SCAN_PASSCODE`, anyone with the URL can still use your key's quota within that limit.
- If a Gemini model is retired, rate limited, overloaded or unreachable, the function tries the next one and remembers which one worked. A bad key stops straight away with Google's error message. If nothing works, the error lists what each model said.

## Tests

`npm test` runs the decision logic tests, the inventory tests, the scan function tests (with a fake Gemini) and the data function tests (with a small fake tarkov.dev dataset). No key or network needed.
