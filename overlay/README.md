# Tarkov Stash Overlay (Windows)

A small tray app for Tarkov Stash Advisor. Press **F8** in your stash and the screenshot goes
straight to your Stash Advisor page, which reads it. A short result ("Found 42 items, 2 need a
check") pops up in the top-right corner over the game.

- **Screenshots only.** It takes a picture of the screen, like the Windows snipping tool. It never reads
  or changes the game's memory or files, and it does not touch the game's process.
- **Stays on your computer.** The screenshot goes to the Stash Advisor page open in your own browser over
  `ws://127.0.0.1:47615`, which other computers can't reach. Only the site address you enter in
  Settings may connect. The app sends nothing to the internet itself.
- **One inventory.** The reading happens in your normal browser tab, so your Google sign-in and saved
  inventory are the same ones you already use.

## Run it

You need Node.js (https://nodejs.org, the LTS version) once, to set it up.

```
cd overlay
npm install
npm start
```

To make a single `.exe` you can copy anywhere: `npm run dist`. The file appears in `overlay/dist/`
(`TarkovStashOverlay-1.0.0.exe`). Windows SmartScreen may warn about it because it isn't code-signed:
click **More info > Run anyway**.

## First start

1. The Settings window opens. Enter your site address (for example `https://your-site.netlify.app`),
   pick a hotkey if F8 doesn't suit you, and press **Save**. Settings are kept in
   `%APPDATA%\Tarkov Stash Overlay\config.json`.
2. Set Tarkov to **Borderless** (Settings > Graphics > Screen mode). In exclusive full screen, Windows
   screenshots come out black (the app tells you if that happens).
3. Open your Stash Advisor site in your browser, go to the **Scan** tab and tick **Overlay app**. It
   says "connected (F8 takes a screenshot)". Your browser may ask once to let the page reach apps on
   this device: allow it. The tick is remembered.
4. In game, open your stash or Item Search and press F8. Scroll, press again. Overlapping screenshots
   are only counted once.
5. Back in the browser, check any "Check" rows and press **Add these to my inventory** (or **Replace**,
   which first lists exactly what would change).

Screenshots taken while the page isn't open are kept (up to 30) and sent when it connects.

The app lives in the tray (bottom right, next to the clock). Right-click the icon for: take a screenshot
now, open the site, settings, saved screenshots (if you turned on "save each screenshot"), quit.

## If something doesn't work

- **Nothing happens on F8 in game**: another program may use that key. Pick another in Settings
  (F7, F10 or Alt+S).
- **"app not running" on the page**: start the app; the page looks for it every few seconds.
- **"set up for a different site address"**: the address in Settings must match the address in your
  browser's address bar exactly (https, same domain).
- **Port 47615 in use**: the app is probably already running (check the tray).
