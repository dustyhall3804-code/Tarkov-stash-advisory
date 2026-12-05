// Link to the Windows overlay app (tarkov-stash-overlay). The app takes a screenshot when you press
// its hotkey in game and sends it to this page over a connection that never leaves this computer
// (ws://127.0.0.1). The page reads it like a dropped screenshot and sends back a one-line summary,
// which the app shows on top of the game. The app only accepts this site's address.

export const OVERLAY_PORT = 47615;
const KEY = 'tsa-overlay-link';

export function overlayWanted() { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }
export function setOverlayWanted(on) {
  try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}

// onCapture(arrayBuffer of a PNG), onStatus('connecting' | 'connected' | 'off' | 'refused' | 'stopped', hello)
export function linkOverlay({ onCapture, onStatus, port = OVERLAY_PORT }) {
  let ws = null, timer = null, stopped = false;
  const retry = () => { clearTimeout(timer); timer = setTimeout(open, 4000); };
  function open() {
    if (stopped) return;
    let hello = null;
    try { ws = new WebSocket(`ws://127.0.0.1:${port}`); } catch { onStatus('off'); retry(); return; }
    ws.binaryType = 'arraybuffer';
    ws.onmessage = e => {
      if (typeof e.data !== 'string') { onCapture(e.data); return; }
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'hello') { hello = m; onStatus('connected', m); }
    };
    ws.onclose = e => {
      ws = null;
      if (stopped) return;
      // 4003: the app is running but set up for a different site address.
      onStatus(e.code === 4003 ? 'refused' : 'off', hello);
      retry();
    };
  }
  onStatus('connecting');
  open();
  return {
    send(msg) { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)); },
    stop() { stopped = true; clearTimeout(timer); ws?.close(); onStatus('stopped'); },
  };
}
