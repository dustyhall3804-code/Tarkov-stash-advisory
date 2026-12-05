// Draws the F8 badges and the F7 box. Positions arrive in screen points relative to this display.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const k = n => (n == null ? '-' : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const rub = n => `${Math.round(n || 0).toLocaleString('en-US')} ₽`;
const TRADER = { Prapor: 'PRAP', Therapist: 'THER', Fence: 'FENCE', Skier: 'SKIER', Peacekeeper: 'PEACE', Mechanic: 'MECH', Ragman: 'RAG', Jaeger: 'JAEG', Ref: 'REF' };

// colour group and the few words on the badge
function kind(t) {
  if (!t.found || t.unsure) return 'check';
  if (t.verdict === 'KEEP' || t.verdict === 'KEEP_SOME') return 'KEEP';
  if (t.verdict === 'SELL_FLEA') return 'FLEA';
  if (t.verdict === 'SELL_TRADER') return 'TRADER';
  return 'NONE';
}
function badgeText(t) {
  if (!t.found) return '?';
  if (t.unsure) return '? CHECK';
  if (t.verdict === 'KEEP') return 'KEEP';
  if (t.verdict === 'KEEP_SOME') return `KEEP ${t.keep}`;
  if (t.verdict === 'SELL_FLEA') return `FLEA ${k(t.fleaNet)}`;
  if (t.verdict === 'SELL_TRADER') return `${TRADER[t.trader?.name] || (t.trader?.name || 'TRADER').toUpperCase()} ${k(t.trader?.price)}`;
  return 'NO BUYER';
}

function drawBadges(b, keys) {
  const box = $('badges'), sum = $('sum');
  if (!b) { box.innerHTML = ''; sum.hidden = true; return; }
  box.replaceChildren(...b.tiles.map(t => {
    const d = document.createElement('div');
    d.className = `tile ${kind(t)}${t.unsure || !t.found ? ' check' : ''}`;
    Object.assign(d.style, { left: `${t.x}px`, top: `${t.y}px`, width: `${t.w}px`, height: `${t.h}px` });
    const span = document.createElement('span');
    span.className = 'badge';
    span.textContent = badgeText(t);
    span.style.fontSize = `${Math.max(10, Math.min(15, Math.round(Math.min(t.w, t.h) * 0.2)))}px`;
    d.append(span);
    return d;
  }));
  const s = b.sum;
  sum.innerHTML = `<b>Sell ${s.sell} item${s.sell === 1 ? '' : 's'}: about ${rub(s.value)}</b><br>`
    + `<span class="k">Keep ${s.keep}</span>${s.check ? ` · <span class="c">Check ${s.check}</span> (point at it and press ${esc(keys.item)})` : ''}`
    + `<small>${esc(keys.item)} on any item for details · ${esc(keys.screen)} again hides this</small>`;
  sum.hidden = false;
}

function tipHtml(tip, keys) {
  if (tip.message) return { cls: tip.warn ? 'warn' : 'NONE', html: `<div class="line">${esc(tip.message)}</div>` };
  const t = tip.tile;
  if (!t.found) return { cls: 'check', html: `<div class="name">Not recognised</div><div class="line">This item could not be matched. Try again with the mouse still, or check it on the website.</div>` };
  const lines = [];
  lines.push(`<div class="name">${esc(t.name)}${t.count > 1 ? ` <span class="count">× ${t.count}</span>` : ''}</div>`);
  if (t.fir) lines.push('<div class="fir">✓ Found in raid</div>');
  lines.push(`<div class="verdict">${esc(t.label)}</div>`);
  if (t.unsure) lines.push(`<div class="warnline">Not sure this is the right item${t.alts.length ? `: it could also be ${esc(t.alts.join(', '))}` : ''}.</div>`);
  const prices = [];
  if (t.fleaNet) prices.push(`Flea ${rub(t.fleaNet)} after the ${rub(t.listing - t.fleaNet)} fee`);
  else if (t.fleaWhy) prices.push(esc(t.fleaWhy));
  if (t.trader) prices.push(`${esc(t.trader.name)} pays ${rub(t.trader.price)}`);
  if (t.slots > 1 && t.best) prices.push(`${rub(t.perSlot)} per slot (${t.slots} slots)`);
  if (t.count > 1 && t.value) prices.push(`This stack: about ${rub(t.value)}`);
  if (prices.length) lines.push(`<div class="line">${prices.join('<br>')}</div>`);
  if (t.needs.length) {
    lines.push('<hr>');
    for (const n of t.needs) lines.push(`<div class="need">${n.kind === 'quest' ? 'Quest' : 'Hideout'}: ${esc(n.source)} × ${n.count}${n.fir ? ' (found in raid)' : ''}</div>`);
    if (t.moreNeeds) lines.push(`<div class="muted">+ ${t.moreNeeds} more</div>`);
  }
  if (t.have) lines.push(`<div class="muted">In your inventory: ${t.have.n}${t.have.fir ? ` (${t.have.fir} found in raid)` : ''}</div>`);
  for (const r of t.reasons.filter(r => /Warning|Cheap|Gear|High value/.test(r))) lines.push(`<div class="muted">${esc(r)}</div>`);
  const cls = t.unsure ? 'check' : kind(t);
  return { cls, html: lines.join('') };
}

function drawTip(tip, keys) {
  const el = $('tip');
  if (!tip) { el.hidden = true; return; }
  const { cls, html } = tipHtml(tip, keys);
  el.className = `tip ${cls}`;
  el.innerHTML = html;
  el.hidden = false;
  // beside the item: right of it if there is room, else left; never over it
  const W = window.innerWidth, H = window.innerHeight, w = el.offsetWidth, h = el.offsetHeight, gap = 10;
  const r = tip.box || { x: tip.at.x, y: tip.at.y, w: 0, h: 0 };
  let x = r.x + r.w + gap;
  if (x + w > W - 4) x = r.x - w - gap;
  if (x < 4) x = Math.min(W - w - 4, Math.max(4, r.x + r.w / 2 - w / 2));
  let y = Math.min(Math.max(4, r.y), H - h - 4);
  if (x === Math.min(W - w - 4, Math.max(4, r.x + r.w / 2 - w / 2))) y = r.y + r.h + gap + h < H ? r.y + r.h + gap : Math.max(4, r.y - h - gap);
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

window.hud.on(({ badges, tip, keys }) => { drawBadges(badges, keys); drawTip(tip, keys); });
