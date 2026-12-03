// Maps tab: a zoomable map image plus a readable panel of extracts, transits and bosses
// (the panel uses live tarkov.dev data, so it stays current when the game changes).

const RE3MR = { text: 'Map by Re3MR', url: 'https://re3mr.com', license: 'CC BY-NC-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' };

export const MAP_LIST = [
  { key: 'customs', label: 'Customs', data: ['customs'], credit: RE3MR },
  { key: 'factory', label: 'Factory', data: ['factory'], credit: RE3MR },
  { key: 'woods', label: 'Woods', data: ['woods'], credit: RE3MR },
  { key: 'shoreline', label: 'Shoreline', data: ['shoreline'], credit: RE3MR },
  { key: 'interchange', label: 'Interchange', data: ['interchange'], credit: RE3MR },
  { key: 'reserve', label: 'Reserve', data: ['reserve'], credit: RE3MR },
  { key: 'lighthouse', label: 'Lighthouse', data: ['lighthouse'], credit: RE3MR },
  { key: 'streets-of-tarkov', label: 'Streets', data: ['streets-of-tarkov'], credit: RE3MR },
  // Ground Zero is a different map version below and above level 21; the profile level picks one.
  { key: 'ground-zero', label: 'Ground Zero', data: ['ground-zero', 'ground-zero-21'], credit: RE3MR },
  { key: 'the-lab', label: 'The Lab', data: ['the-lab'], credit: { text: 'Map by u/monkimonkimonk (drawn for game version 0.12.6, some details may be out of date)', url: null } },
  { key: 'the-labyrinth', label: 'Labyrinth', data: ['the-labyrinth'], credit: RE3MR },
  { key: 'terminal', label: 'Terminal', data: ['terminal'], credit: RE3MR },
  { key: 'icebreaker', label: 'Icebreaker', data: ['icebreaker'], credit: RE3MR },
];

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STORE_KEY = 'tsa-map';

// Pick the tarkov.dev map entry for this image, using the player's level for Ground Zero.
export function pickMapData(entry, maps, level) {
  const found = entry.data.map(k => (maps || []).find(m => m.normalizedName === k)).filter(Boolean);
  if (found.length < 2) return found[0] || null;
  return found.find(m => level >= (m.minPlayerLevel || 0) && level <= (m.maxPlayerLevel ?? 100)) || found[0];
}

export function initMaps({ getData, getLevel }) {
  const chips = document.querySelector('#mapChips');
  const viewer = document.querySelector('#viewer');
  const img = document.querySelector('#mapImg');
  const info = document.querySelector('#mapInfo');
  const loading = document.querySelector('#mapLoading');

  let current = null;
  try { current = MAP_LIST.find(m => m.key === localStorage.getItem(STORE_KEY)) || null; } catch { /* storage blocked */ }
  current = current || MAP_LIST[0];

  chips.innerHTML = MAP_LIST.map(m => `<button class="chip" role="tab" data-key="${m.key}">${esc(m.label)}</button>`).join('');
  chips.addEventListener('click', e => {
    const b = e.target.closest('.chip');
    if (b) select(MAP_LIST.find(m => m.key === b.dataset.key));
  });

  // ---------- zoom / pan ----------
  const v = { s: 1, x: 0, y: 0, fit: 1, w: 0, h: 0 };
  const apply = () => { img.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.s})`; };
  const box = () => viewer.getBoundingClientRect();
  function clamp() {
    const r = box();
    const iw = v.w * v.s, ih = v.h * v.s;
    v.x = iw <= r.width ? (r.width - iw) / 2 : Math.min(0, Math.max(r.width - iw, v.x));
    v.y = ih <= r.height ? (r.height - ih) / 2 : Math.min(0, Math.max(r.height - ih, v.y));
  }
  function fit() {
    const r = box();
    if (!v.w || !r.width || !r.height) return;
    v.fit = Math.min(r.width / v.w, r.height / v.h);
    v.s = v.fit;
    clamp(); apply();
  }
  function zoomAt(factor, cx, cy) {
    const max = Math.max(v.fit * 10, 3);
    const s = Math.min(max, Math.max(v.fit, v.s * factor));
    v.x = cx - (cx - v.x) * (s / v.s);
    v.y = cy - (cy - v.y) * (s / v.s);
    v.s = s;
    clamp(); apply();
  }
  const center = () => { const r = box(); return [r.width / 2, r.height / 2]; };

  img.addEventListener('load', () => {
    v.w = img.naturalWidth; v.h = img.naturalHeight;
    loading.hidden = true;
    fit();
  });
  img.addEventListener('error', () => { loading.textContent = 'Could not load this map image.'; });

  viewer.addEventListener('wheel', e => {
    e.preventDefault();
    const r = box();
    zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  viewer.addEventListener('dblclick', e => {
    const r = box();
    zoomAt(2, e.clientX - r.left, e.clientY - r.top);
  });

  // One finger / mouse drags; two fingers pinch.
  const pts = new Map();
  let last = null;
  const pinchState = () => {
    const [a, b] = [...pts.values()];
    const r = box();
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top };
  };
  viewer.addEventListener('pointerdown', e => {
    if (e.target.closest('.viewer-ctl')) return;
    viewer.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = pts.size === 2 ? pinchState() : { x: e.clientX, y: e.clientY };
    viewer.classList.add('grabbing');
  });
  viewer.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const p = pinchState();
      if (last?.d) zoomAt(p.d / last.d, p.cx, p.cy);
      v.x += p.cx - last.cx; v.y += p.cy - last.cy;
      clamp(); apply();
      last = p;
    } else if (pts.size === 1 && last) {
      v.x += e.clientX - last.x; v.y += e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      clamp(); apply();
    }
  });
  const up = e => {
    pts.delete(e.pointerId);
    last = pts.size === 1 ? { ...[...pts.values()][0] } : null;
    if (!pts.size) viewer.classList.remove('grabbing');
  };
  viewer.addEventListener('pointerup', up);
  viewer.addEventListener('pointercancel', up);

  viewer.addEventListener('keydown', e => {
    const step = 80;
    const [cx, cy] = center();
    const keys = {
      '+': () => zoomAt(1.4, cx, cy), '=': () => zoomAt(1.4, cx, cy), '-': () => zoomAt(1 / 1.4, cx, cy), '0': fit,
      ArrowLeft: () => { v.x += step; }, ArrowRight: () => { v.x -= step; }, ArrowUp: () => { v.y += step; }, ArrowDown: () => { v.y -= step; },
    };
    if (!keys[e.key]) return;
    e.preventDefault();
    keys[e.key]();
    clamp(); apply();
  });

  document.querySelector('#zoomIn').addEventListener('click', () => zoomAt(1.5, ...center()));
  document.querySelector('#zoomOut').addEventListener('click', () => zoomAt(1 / 1.5, ...center()));
  document.querySelector('#zoomReset').addEventListener('click', fit);
  const fullBtn = document.querySelector('#zoomFull');
  fullBtn.hidden = !viewer.requestFullscreen;
  fullBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else viewer.requestFullscreen?.().catch(() => {});
  });

  // Refit when the viewer changes size (window resize, full screen, or the tab becoming visible).
  let wasFit = true;
  new ResizeObserver(() => {
    if (!v.w) return;
    if (wasFit || Math.abs(v.s - v.fit) < 1e-6) fit(); else { clamp(); apply(); }
  }).observe(viewer);
  viewer.addEventListener('pointerdown', () => { wasFit = false; });
  viewer.addEventListener('wheel', () => { wasFit = false; }, { passive: true });
  // The map loads while its tab is hidden (zero size), so also fit when the tab is opened.
  // (Size watching alone is not enough: some browsers pause it for background windows.)
  document.querySelector('[data-tab=maps]')?.addEventListener('click', () => setTimeout(() => {
    if (v.w && (wasFit || Math.abs(v.s - v.fit) < 1e-6 || !img.style.transform)) fit();
  }, 0));

  // ---------- selection + info panel ----------
  function select(entry) {
    current = entry;
    try { localStorage.setItem(STORE_KEY, entry.key); } catch { /* storage blocked */ }
    chips.querySelectorAll('.chip').forEach(c => {
      const on = c.dataset.key === entry.key;
      c.classList.toggle('on', on);
      c.setAttribute('aria-selected', on);
    });
    const src = `maps/${entry.key}.webp`;
    if (!img.src.endsWith(src)) {
      v.w = 0;
      wasFit = true;
      loading.hidden = false;
      loading.textContent = 'Loading map…';
      img.alt = `${entry.label} map`;
      img.src = src;
    }
    renderInfo();
  }

  function renderInfo() {
    const entry = current;
    const d = pickMapData(entry, getData()?.maps, getLevel());
    const src = `maps/${entry.key}.webp`;
    const c = entry.credit;
    const credit = `<p class="credit">${c.url ? `<a href="${c.url}" target="_blank" rel="noopener">${esc(c.text)}</a>` : esc(c.text)}${c.license ? ` · <a href="${c.licenseUrl}" target="_blank" rel="noopener">${esc(c.license)}</a>` : ''} · <a href="${src}" target="_blank" rel="noopener">Open full size</a>${d?.wiki ? ` · <a href="${esc(d.wiki)}" target="_blank" rel="noopener">Wiki</a>` : ''}</p>`;

    if (!d) {
      info.innerHTML = `<h2>${esc(entry.label)}</h2><p class="hint">${getData() ? 'Live extract details for this map will appear after the next price refresh.' : 'Extract and boss details appear once prices have loaded.'}</p>${credit}`;
      return;
    }

    const facts = [
      d.raidDuration ? `${d.raidDuration} min` : null,
      d.players ? `${esc(d.players)} players` : null,
      d.maxPlayerLevel < 100 ? `Level ${d.minPlayerLevel || 1}–${d.maxPlayerLevel}` : d.minPlayerLevel > 1 ? `Level ${d.minPlayerLevel}+` : null,
    ].filter(Boolean).map(f => `<span>${f}</span>`).join('');

    const bosses = d.bosses.length
      ? `<ul class="bosses">${d.bosses.map(b => `<li><span>${esc(b.name)}${b.groups > 1 ? ` <small>×${b.groups}</small>` : ''}</span><b>${Math.round(b.chance * 100)}%</b></li>`).join('')}</ul>`
      : '<p class="hint">None listed.</p>';

    const groups = [
      ['pmc', 'PMC', 'f-pmc'],
      ['scav', 'Scav', 'f-scav'],
      ['shared', 'PMC or Scav', 'f-shared'],
      [null, 'Extracts', 'f-any'],
    ];
    const byName = (a, b) => a.name.localeCompare(b.name);
    const extracts = groups.map(([f, label, cls]) => {
      const list = d.extracts.filter(e => e.faction === f).sort(byName);
      if (!list.length) return '';
      return `<h3><span class="fdot ${cls}"></span>${label} <small>${list.length}</small></h3><ul class="exlist">${list.map(e => `<li>${esc(e.name)}</li>`).join('')}</ul>`;
    }).join('') || '<p class="hint">No extracts listed for this map. Check the map image.</p>';

    const transits = d.transits.length
      ? `<h3><span class="fdot f-transit"></span>Transits <small>${d.transits.length}</small></h3><ul class="exlist">${d.transits.map(t => {
          const target = MAP_LIST.find(m => m.data.includes(t.to));
          return `<li>${target ? `<button class="linkbtn" data-goto="${target.key}">${esc(t.description)}</button>` : esc(t.description)}</li>`;
        }).join('')}</ul>`
      : '';

    info.innerHTML = `
      <h2>${esc(d.name)}</h2>
      <div class="facts">${facts}</div>
      <h3>Bosses &amp; spawn chance</h3>${bosses}
      ${extracts}
      ${transits}
      <p class="hint">Keys, flares and payments some extracts need are marked on the map image.</p>
      ${credit}`;
  }

  info.addEventListener('click', e => {
    const k = e.target.closest('[data-goto]')?.dataset.goto;
    if (k) select(MAP_LIST.find(m => m.key === k));
  });

  select(current);
  return { refresh: renderInfo };
}
