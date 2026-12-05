# Tarkov Stash Overlay (Windows)

Keep or sell, right on top of the game.

- **F7: one item.** Point at an item (stash, container, backpack, trader screen) and press F7. A box next
  to it says **keep**, **sell on flea** or **sell to which trader**, for how much (after the flea fee),
  the price per slot, and which quests or hideout upgrades need it. Move the mouse away and it goes.
- **F8: the whole screen.** Every item gets a badge: green = sell on flea, yellow = sell to that trader
  (with the price), blue = keep, orange "CHECK" = not sure which item it is *and* it would change the
  answer (point at it and press F7). A box in the corner totals what you can sell. Press F8 again to hide.

About half a second for F7 and one to two seconds for F8 on a 4K screen.

## Safe to use

- It only takes screenshots, like the Windows snipping tool, and reads them itself. It never reads or
  changes the game's memory or files, and doesn't touch the game's process.
- It loads prices, quests and item pictures from your own Stash Advisor site (the address you enter).
- Your level, faction, finished quests, hideout levels and inventory are copied from your site when it is
  open in your browser with **Overlay app** ticked on the Scan tab. That copy travels over
  `ws://127.0.0.1:47615`, which only this computer can reach, and only your site's address may connect.

## Run it

Easiest: run `TarkovStashOverlay-1.1.0.exe` (no install). Windows SmartScreen may warn because it isn't
code-signed: click **More info > Run anyway**.

From this folder instead (needs Node.js from https://nodejs.org):

```
cd overlay
npm install
npm start
```

`npm run dist` builds the single `.exe` into `overlay/dist/`.

## First start

1. The Settings window opens. Enter your site address (for example `https://your-site.netlify.app`) and
   press **Save**. Settings are kept in `%APPDATA%\Tarkov Stash Overlay\`.
2. Set Tarkov to **Borderless** (Settings > Graphics > Screen mode). In exclusive full screen, Windows
   screenshots come out black (the app tells you if that happens).
3. Copy your profile: open your site in your browser, go to the **Scan** tab and tick **Overlay app**. It
   says "connected". Your browser may ask once to let the page reach apps on this device: allow it.
   Until then the app assumes level 15 with no quests or hideout done, so more items say keep.
4. In game: F7 on an item, F8 for the whole stash.

Optional, in Settings: other keys, also send F8 screenshots to the website (to add the items to your
inventory there; on by default), save each F8 screenshot to Pictures, start with Windows.

The app lives in the tray (bottom right, next to the clock). Right-click the icon for: badges for this
screen, open the site, reload prices, settings, quit.

## If something doesn't work

- **Nothing happens on F7 / F8 in game**: another program may use that key. Pick others in Settings.
- **"Could not open your site"**: check the address in Settings, and that the site is deployed with this
  version (it needs `overlay-engine.html`).
- **"No item grid found"**: point at an item inside a grid. Gear slots on your character aren't read.
- **Wrong item**: if the game's own name pop-up covers the item, move the mouse a little and press again.
  The website's Scan tab shows what was read, and **Check** rows let you correct it.
- **Port 47615 in use**: the app is probably already running (check the tray). Quit the old version first.
