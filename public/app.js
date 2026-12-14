// app.js — mapa de gasolineras con precios oficiales.
import './capacitor-init.js';
import {
  FUELS, FUEL_ORDER, CURRENCIES, tilesForBounds, distanceKm, priceScale, netSaving, quantile,
  formatPrice, formatMoney, formatKm, esc,
} from './core.js';
import {
  LANGS, detectLang, setLang, getLang, locale, decimalSep, t, fuelName, countryName, resetCaches, timeAgo, translatePage,
} from './i18n.js';

const CFG = window.APP_CONFIG || {};
const isNative = !!window.Capacitor?.isNativePlatform?.();
const PUBLIC_URL = (CFG.publicUrl || '').replace(/\/$/, '');
const DATA_URL = isNative ? `${PUBLIC_URL}/data` : (CFG.dataUrl || 'data');
const DEFAULT_SETTINGS = { liters: 50, consumption: 6.5, radius: 10, hideRestricted: true };

const $ = (sel) => document.querySelector(sel);
const store = {
  get(k, d) { try { const v = localStorage.getItem(`surtidor:${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`surtidor:${k}`, JSON.stringify(v)); } catch { /* modo privado */ } },
};

setLang(detectLang(store.get('lang', null)));

const state = {
  fuel: FUELS[store.get('fuel', 'g95')] ? store.get('fuel', 'g95') : 'g95',
  sort: store.get('sort', 'price'),
  settings: { ...DEFAULT_SETTINGS, ...store.get('settings', {}) },
  favorites: store.get('favorites', []), // [{ key, name, place }]
  index: null,
  tiles: new Map(),   // 'ES/40_-4' -> estaciones
  pending: new Map(),
  user: null,
  follow: false,      // el mapa sigue tu ubicación hasta que lo mueves tú
  locatedAt: 0,
  ref: null,
  pinnedRef: null,    // punto de referencia fijado mientras la app mueve el mapa a una gasolinera de la lista
  ranked: [],
  nearest: null,
  median: null,
  view: 'list',       // list | favs | detail
  selectedKey: null,
  loadedAt: 0,
  fuelsShown: '',
};

// ── Vista inicial: la guardada; si no, la del país del móvil ─────────────────
const REGION_VIEWS = {
  ES: { center: [40.3, -3.7], zoom: 6 }, PT: { center: [39.6, -8.0], zoom: 7 }, FR: { center: [46.6, 2.4], zoom: 6 },
  MX: { center: [23.6, -102.5], zoom: 5 },
};
function initialView() {
  const saved = store.get('view', null);
  if (saved?.center) return saved;
  const tags = (navigator.languages || [navigator.language || '']).map((l) => String(l).split('-'));
  for (const [lng, region] of tags) if (region && REGION_VIEWS[region.toUpperCase()]) return REGION_VIEWS[region.toUpperCase()];
  for (const [lng] of tags) {
    const byLang = { es: 'ES', pt: 'PT', fr: 'FR' }[String(lng).toLowerCase()];
    if (byLang) return REGION_VIEWS[byLang];
  }
  return CFG.defaultView || REGION_VIEWS.ES;
}

// ── Mapa ─────────────────────────────────────────────────────────────────────
const startView = initialView();
const map = L.map('map', { zoomControl: false, preferCanvas: true, minZoom: 3 }).setView(startView.center, startView.zoom);
if (matchMedia('(min-width: 900px)').matches) L.control.zoom({ position: 'bottomright' }).addTo(map);
L.tileLayer(CFG.tiles.url, { maxZoom: CFG.tiles.maxZoom || 19, attribution: CFG.tiles.attribution }).addTo(map);
const layer = L.layerGroup().addTo(map);
const renderer = L.canvas({ padding: 0.4 });
let userMarker = null;

// ── Utilidades de interfaz ───────────────────────────────────────────────────
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}
function setLoading(on) { $('#bar').hidden = !on; }
function openSheet(open) {
  $('#sheet').classList.toggle('open', open);
  document.body.classList.toggle('sheet-open', open);
  $('#sheet-handle').setAttribute('aria-expanded', String(open));
}
function splitKey(key) {
  const [cc, tile, ...rest] = String(key).split('/');
  return { cc, tile, id: rest.join('/') };
}
function findStation(key) {
  const { cc, tile, id } = splitKey(key);
  return state.tiles.get(`${cc}/${tile}`)?.find((s) => String(s.i) === id) || null;
}
function countryOf(cc) { return state.index?.countries.find((c) => c.code === cc); }
function stationName(st) { return st.n || (st.m ? t('motorwayStation') : t('station')); }
function stationPlace(st) { return [st.d, st.c].filter(Boolean).join(', '); }
function stationHours(st) { return st.h || (st.t ? t('open24') : ''); }

// Moneda de cada país (euro, peso mexicano…)
function currencyCode(cc) { return countryOf(cc)?.currency || 'EUR'; }
function cur(cc) { return CURRENCIES[currencyCode(cc)] || CURRENCIES.EUR; }
function unit(f, cc) { return `${cur(cc).symbol}/${FUELS[f]?.per || 'L'}`; }
function price(p, cc) { return formatPrice(p, cur(cc).digits, decimalSep()); }
function money(v, cc) {
  const ccy = currencyCode(cc);
  // En español, los pesos con la misma coma decimal que los precios («1101,00 $» junto a «22,02 $/L»),
  // no «$1,101.00» con punto decimal.
  if (ccy === 'MXN' && getLang() === 'es' && Number.isFinite(v)) {
    return `${v.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur(cc).symbol}`;
  }
  return formatMoney(v, ccy, locale());
}
function km(v) { return formatKm(v, decimalSep()); }
function num(n) { return Number(n).toLocaleString(locale()); }
/** «1 gasolinera» / «12 gasolineras» (antes salía «1 gasolineras»). */
function stationsText(n) { return n === 1 ? t('stationsOne') : t('stationsN', { n: num(n) }); }

// ── Datos ────────────────────────────────────────────────────────────────────
async function loadIndex() {
  const res = await fetch(`${DATA_URL}/index.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const idx = await res.json();
  if (state.index && state.index.generated !== idx.generated) state.tiles.clear();
  state.index = idx;
  state.loadedAt = Date.now();
  renderCredits();
}

function getTile(cc, key) {
  const id = `${cc}/${key}`;
  if (state.tiles.has(id)) return Promise.resolve(state.tiles.get(id));
  if (state.pending.has(id)) return state.pending.get(id);
  const p = fetch(`${DATA_URL}/${cc}/${key}.json?v=${encodeURIComponent(state.index.generated)}`)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((j) => {
      const list = j.stations.map((s) => Object.assign(s, { cc, tile: key, key: `${id}/${s.i}` }));
      state.tiles.set(id, list);
      return list;
    })
    .finally(() => state.pending.delete(id));
  state.pending.set(id, p);
  return p;
}

// ── Combustibles de los países que se ven ────────────────────────────────────
/** Países con gasolineras dentro de la zona (y cuántas teselas suyas se ven). */
function visibleCountries(b) {
  const out = [];
  const deg = state.index?.tileDeg || 1;
  const s = b.getSouth(), w = b.getWest(), n = b.getNorth(), e = b.getEast();
  for (const c of state.index?.countries || []) {
    let count = 0;
    for (const key of Object.keys(c.tiles)) {
      const [la, lo] = key.split('_').map(Number);
      if (la + deg >= s && la <= n && lo + deg >= w && lo <= e) count += c.tiles[key].n;
    }
    if (count) out.push({ c, n: count });
  }
  return out.sort((x, y) => y.n - x.n);
}

/** Ajusta la lista de combustibles a los países visibles; si el elegido no existe allí, usa el principal del país. */
function syncFuels(b) {
  const countries = state.index?.countries || [];
  const vis = visibleCountries(b.pad(0.3));
  const pool = (vis.length ? vis.map((v) => v.c) : countries);
  const set = new Set(pool.flatMap((c) => c.fuels || FUEL_ORDER));
  const available = FUEL_ORDER.filter((f) => set.has(f));
  if (available.length && !available.includes(state.fuel)) {
    const main = (vis[0]?.c || countries[0])?.fuels?.find((f) => available.includes(f)) || available[0];
    state.fuel = main;
    store.set('fuel', main);
  }
  const sig = `${getLang()}|${state.fuel}|${available.join(',')}`;
  if (sig !== state.fuelsShown) {
    state.fuelsShown = sig;
    renderFuels(available.length ? available : FUEL_ORDER);
  }
}

// ── Pintar el mapa y la lista ────────────────────────────────────────────────
let seq = 0;
let refreshTimer;
function refreshSoon() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 120); }

async function refresh() {
  if (!state.index) return;
  const my = ++seq;
  const c = map.getCenter();
  store.set('view', { center: [+c.lat.toFixed(5), +c.lng.toFixed(5)], zoom: map.getZoom() });
  const b = map.getBounds().pad(0.15);
  syncFuels(map.getBounds());
  const keys = tilesForBounds(b.getSouth(), b.getWest(), b.getNorth(), b.getEast(), state.index.tileDeg);
  const needed = [];
  for (const country of state.index.countries) for (const k of keys) if (country.tiles[k]) needed.push([country.code, k]);

  if (map.getZoom() < (CFG.detailZoom || 9) || needed.length > 16) { renderOverview(b); return; }
  // La lista "cerca de ti" abarca todo el radio elegido, aunque parte quede fuera de la pantalla.
  const ref = refPoint(), dLat = state.settings.radius / 110, dLon = dLat / Math.max(0.2, Math.cos((ref.lat * Math.PI) / 180));
  const around = tilesForBounds(ref.lat - dLat, ref.lon - dLon, ref.lat + dLat, ref.lon + dLon, state.index.tileDeg);
  for (const country of state.index.countries) for (const k of around) if (!keys.includes(k) && country.tiles[k]) needed.push([country.code, k]);
  setLoading(true);
  try {
    const lists = await Promise.all(needed.map(([cc, k]) => getTile(cc, k).catch(() => [])));
    if (my !== seq) return;
    renderStations(lists.flat(), b);
  } finally {
    if (my === seq) setLoading(false);
  }
}

function renderOverview(b) {
  layer.clearLayers();
  // Agrupa teselas para que las burbujas no se pisen: ~130 px entre burbujas a cualquier zoom.
  const z = map.getZoom();
  const pxPerDeg = (256 * 2 ** z) / 360;
  const g = Math.max(state.index.tileDeg, Math.ceil(130 / pxPerDeg));
  const groups = new Map();
  for (const country of state.index.countries) {
    for (const [key, tl] of Object.entries(country.tiles)) {
      const p = tl.min?.[state.fuel];
      if (p === undefined) continue;
      const [la, lo] = key.split('_').map(Number);
      const gk = `${country.currency}|${Math.floor(la / g)}_${Math.floor(lo / g)}`; // nunca mezcla monedas
      const cur0 = groups.get(gk) || { n: 0, lat: 0, lon: 0, p: Infinity, cc: country.code, currency: country.currency };
      cur0.lat += tl.lat * tl.n; cur0.lon += tl.lon * tl.n; cur0.n += tl.n; cur0.p = Math.min(cur0.p, p);
      groups.set(gk, cur0);
    }
  }
  const items = [...groups.values()]
    .map((x) => ({ ...x, lat: x.lat / x.n, lon: x.lon / x.n }))
    .filter((x) => b.contains([x.lat, x.lon]));
  // Una escala de color por moneda (un precio en pesos no se compara con uno en euros).
  const scales = {};
  for (const ccy of new Set(items.map((i) => i.currency))) scales[ccy] = priceScale(items.filter((i) => i.currency === ccy).map((i) => i.p));
  const target = g > 1 ? z + 2 : Math.max(CFG.detailZoom || 9, 11);
  for (const it of items) {
    const html = `<div class="zone" style="--c:${scales[it.currency](it.p).color}"><b>${price(it.p, it.cc)}</b><span>${stationsText(it.n)}</span></div>`;
    L.marker([it.lat, it.lon], { icon: L.divIcon({ className: 'pin-w', html, iconSize: [0, 0] }), keyboard: false })
      .on('click', () => map.flyTo([it.lat, it.lon], target))
      .addTo(layer);
  }
  state.ranked = [];
  state.overview = { zones: items.length };
  if (state.view === 'list') renderList();
}

/** Punto desde el que se mide el radio: tu ubicación si está a la vista; si no, el centro del mapa. */
function refPoint() {
  // Si la app movió el mapa para enseñar una gasolinera elegida en la lista, se sigue midiendo desde el mismo punto.
  if (state.pinnedRef) return state.pinnedRef;
  const c = map.getCenter();
  const useUser = state.user && map.getBounds().pad(0.5).contains([state.user.lat, state.user.lon]);
  return useUser ? { lat: state.user.lat, lon: state.user.lon, kind: 'user' } : { lat: c.lat, lon: c.lng, kind: 'center' };
}

function pinIcon(value, cc, color, best, sel) {
  const cls = `pin${best ? ' best' : ''}${sel ? ' sel' : ''}`;
  const html = `<div class="${cls}" style="--c:${color}">${best ? `<i>${esc(t('cheapest'))}</i>` : ''}<b>${price(value, cc)}</b></div>`;
  return L.divIcon({ className: 'pin-w', html, iconSize: [0, 0] });
}

function renderStations(all, b) {
  state.overview = null;
  const f = state.fuel, s = state.settings;
  const withFuel = all.filter((st) => st.p[f] !== undefined && !(s.hideRestricted && st.r));
  const inView = withFuel.filter((st) => b.contains([st.a, st.o]));

  state.ref = refPoint();

  for (const st of withFuel) st.dist = distanceKm(state.ref.lat, state.ref.lon, st.a, st.o);
  const near = withFuel.filter((st) => st.dist <= s.radius);
  const nearest = near.reduce((m, st) => (!m || st.dist < m.dist ? st : m), null);
  for (const st of near) {
    st.saving = nearest && nearest.cc === st.cc ? netSaving({
      price: st.p[f], distKm: st.dist, refPrice: nearest.p[f], refDistKm: nearest.dist,
      liters: +s.liters, consumption: +s.consumption,
    }) : null;
  }
  const sorters = {
    price: (x, y) => x.p[f] - y.p[f] || x.dist - y.dist,
    dist: (x, y) => x.dist - y.dist,
    saving: (x, y) => (y.saving ?? -1e9) - (x.saving ?? -1e9) || x.p[f] - y.p[f],
  };
  near.sort(sorters[state.sort] || sorters.price);
  state.ranked = near;
  state.nearest = nearest;
  state.median = quantile(near.map((x) => x.p[f]).sort((x, y) => x - y), 0.5);
  state.refCc = nearest?.cc || near[0]?.cc || inView[0]?.cc || 'ES';
  state.scale = priceScale(near.length >= 5 ? near.map((x) => x.p[f]) : inView.map((x) => x.p[f]));
  const best = near.length ? near.reduce((m, x) => (x.p[f] < m.p[f] ? x : m)) : null;

  layer.clearLayers();
  const viewScale = priceScale(inView.map((x) => x.p[f]));
  const dense = inView.length > 220 || map.getZoom() < 12;
  for (const st of inView) {
    const color = viewScale(st.p[f]).color;
    const isBest = st === best, isSel = st.key === state.selectedKey;
    const m = dense && !isBest && !isSel
      ? L.circleMarker([st.a, st.o], { renderer, radius: 6, weight: 1.5, color: '#fff', fillColor: color, fillOpacity: 1, bubblingMouseEvents: false })
      : L.marker([st.a, st.o], { icon: pinIcon(st.p[f], st.cc, color, isBest, isSel), zIndexOffset: isBest ? 1000 : isSel ? 900 : 0, keyboard: false });
    m.on('click', () => select(st.key)).addTo(layer);
  }
  if (state.view === 'detail') renderDetail(); else renderList();
}

function savingTag(st) {
  if (!Number.isFinite(st.saving)) return '';
  if (st === state.nearest) return `<span class="tag">${esc(t('nearest'))}</span>`;
  if (st.saving >= 0.2) return `<span class="tag good">${esc(t('youSave', { x: money(st.saving, st.cc) }))}</span>`;
  if (st.saving <= -0.2) return `<span class="tag bad">${esc(t('notWorth'))}</span>`;
  return `<span class="tag">${esc(t('aboutSame'))}</span>`;
}

function rowHTML(st, i) {
  const f = state.fuel;
  const color = state.scale ? state.scale(st.p[f]).color : 'currentColor';
  return `<li><button type="button" class="row${st.key === state.selectedKey ? ' is-sel' : ''}" data-key="${esc(st.key)}">
    <span class="rank">${i + 1}</span>
    <span class="main"><strong>${esc(stationName(st))}</strong>
      <span class="addr">${esc(stationPlace(st))}</span>
      <span class="meta">${km(st.dist)} ${savingTag(st)}</span></span>
    <span class="price" style="--c:${color}"><b>${price(st.p[f], st.cc)}</b><small>${unit(f, st.cc)}</small></span>
  </button></li>`;
}

function renderList() {
  $('#listview').hidden = false;
  $('#detail').hidden = true;
  const f = state.fuel, label = fuelName(f);
  const title = $('#sheet-title'), sub = $('#sheet-sub'), list = $('#list');
  for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.sort === state.sort));
  $('#btn-favs').setAttribute('aria-pressed', String(state.view === 'favs'));
  $('#btn-favs').textContent = state.favorites.length ? t('favoritesN', { n: state.favorites.length }) : t('favorites');

  if (state.view === 'favs') return renderFavs();
  if (!state.index) return;
  if (state.overview) {
    title.textContent = t('zoomIn');
    sub.textContent = state.overview.zones ? t('bubblesHelp', { fuel: label }) : t('zoomHelp', { fuel: label });
    list.innerHTML = `<li class="empty"><button type="button" class="btn primary" data-act="locate">${esc(t('seeNearMe'))}</button></li>`;
    return;
  }
  const r = state.ranked, cc = state.refCc;
  title.textContent = r.length ? t('cheapestTitle', { fuel: label }) : t('noneWithin', { fuel: label, r: state.settings.radius });
  sub.textContent = [
    state.ref?.kind === 'user' ? t('nearYou') : t('aroundCenter'),
    t('radiusKm', { r: state.settings.radius }),
    stationsText(r.length),
    ...(Number.isFinite(state.median) ? [t('average', { p: `${price(state.median, cc)} ${unit(f, cc)}` })] : []),
  ].join(' · ');
  list.innerHTML = r.slice(0, 50).map(rowHTML).join('') || `<li class="empty">${esc(t('noResults'))}</li>`;
}

function renderFavs() {
  $('#sheet-title').textContent = t('yourFavs');
  $('#sheet-sub').textContent = t('favsHelp');
  const f = state.fuel;
  $('#list').innerHTML = state.favorites.map((fav, i) => {
    const st = findStation(fav.key);
    const p = st?.p[f];
    const cc = splitKey(fav.key).cc;
    return `<li><button type="button" class="row" data-key="${esc(fav.key)}">
      <span class="rank">${i + 1}</span>
      <span class="main"><strong>${esc(fav.name)}</strong><span class="addr">${esc(fav.place)}</span></span>
      <span class="price"><b>${p !== undefined ? price(p, cc) : '—'}</b><small>${p !== undefined ? unit(f, cc) : ''}</small></span>
    </button></li>`;
  }).join('') || `<li class="empty">${esc(t('noFavs'))}</li>`;
}

function navLinks(st) {
  const ll = `${st.a},${st.o}`;
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${ll}`,
    waze: `https://waze.com/ul?ll=${ll}&navigate=yes`,
    apple: `https://maps.apple.com/?daddr=${ll}`,
  };
}

function renderDetail() {
  const st = findStation(state.selectedKey);
  if (!st) { state.view = 'list'; renderList(); return; }
  $('#listview').hidden = true;
  const el = $('#detail');
  el.hidden = false;
  const f = state.fuel, s = state.settings, p = st.p[f], cc = st.cc;
  const country = countryOf(cc);
  const updated = st.u || country?.stationsUpdated || country?.updated;
  const isFav = state.favorites.some((x) => x.key === st.key);
  const dist = state.ref ? distanceKm(state.ref.lat, state.ref.lon, st.a, st.o) : null;
  const has = p !== undefined;
  const fill = has ? p * s.liters : null;
  const vsMedian = has && Number.isFinite(state.median) && state.refCc === cc ? (state.median - p) * s.liters : null;
  const color = has && state.scale ? state.scale(p).color : 'var(--brand)';
  const links = navLinks(st);
  const target = isNative ? '' : ' target="_blank" rel="noopener"';
  const isApple = /iPad|iPhone|Macintosh/.test(navigator.userAgent);
  const rows = FUEL_ORDER.filter((k) => st.p[k] !== undefined).map((k) =>
    `<tr class="${k === f ? 'cur' : ''}"><th scope="row">${esc(fuelName(k))}</th><td>${price(st.p[k], cc)} <small>${unit(k, cc)}</small></td></tr>`).join('');
  const hours = stationHours(st);

  let compare = '';
  if (Number.isFinite(vsMedian)) {
    compare = Math.abs(vsMedian) < 0.25
      ? `<dd>${esc(t('onAverage'))}</dd>`
      : `<dd class="${vsMedian > 0 ? 'good' : 'bad'}">${esc(vsMedian > 0 ? t('youSave', { x: money(vsMedian, cc) }) : t('youPayMore', { x: money(-vsMedian, cc) }))}</dd>`;
  }

  el.innerHTML = `
    <div class="d-head">
      <button type="button" class="ghost" data-act="back">${esc(t('back'))}</button>
      <button type="button" class="ghost" data-act="fav" aria-pressed="${isFav}">${esc(isFav ? t('saved') : t('saveFav'))}</button>
    </div>
    <h2>${esc(stationName(st))}</h2>
    <p class="muted">${esc([stationPlace(st), dist !== null ? km(dist) : ''].filter(Boolean).join(' · '))}</p>
    ${st.r ? `<p class="warn">${esc(t('restricted'))}</p>` : ''}
    ${has ? `<div class="hero" style="--c:${color}">
        <span>${esc(fuelName(f))}</span><b>${price(p, cc)}</b><small>${unit(f, cc)}</small>
      </div>
      <dl class="calc">
        <div><dt>${esc(t('fillUp', { l: s.liters }))}</dt><dd>${money(fill, cc)}</dd></div>
        ${compare ? `<div><dt>${esc(t('vsAverage'))}</dt>${compare}</div>` : ''}
      </dl>` : `<p class="warn">${esc(t('doesNotSell', { fuel: fuelName(f) }))}</p>`}
    <div class="actions">
      <a class="btn primary" href="${links.google}"${target}>${esc(t('directions'))}</a>
      <a class="btn" href="${links.waze}"${target}>Waze</a>
      ${isApple ? `<a class="btn" href="${links.apple}"${target}>${esc(t('maps'))}</a>` : ''}
      <button type="button" class="btn" data-act="share">${esc(t('share'))}</button>
    </div>
    <table class="prices"><caption>${esc(t('allPrices'))}</caption><tbody>${rows}</tbody></table>
    ${hours ? `<p><strong>${esc(t('hours'))}</strong> ${esc(hours)}</p>` : ''}
    <p class="muted small">${esc(t('priceNote', { source: country?.source || countryName(cc), ago: updated ? t('updatedAgo', { ago: timeAgo(updated) }) : '' }))}</p>`;
}

function renderCredits() {
  const parts = state.index.countries.map((c) => {
    const warn = c.stale ? ` <span class="tag bad">${esc(t('delayed'))}</span>` : '';
    return `<a href="${esc(c.sourceUrl)}"${isNative ? '' : ' target="_blank" rel="noopener"'}>${esc(countryName(c.code, c.name))}</a>: ${esc(timeAgo(c.updated))}${warn}`;
  });
  $('#credits').innerHTML = `${esc(t('officialPrices'))} · ${parts.join(' · ')} · <a href="${esc(CFG.privacyUrl || 'privacy.html')}#${getLang()}">${esc(t('privacy'))}</a>`;
}

function renderFuels(list = FUEL_ORDER) {
  $('#fuels').innerHTML = list.map((k) =>
    `<button type="button" class="chip" data-fuel="${k}" aria-pressed="${k === state.fuel}">${esc(fuelName(k))}</button>`).join('');
  $(`.chip[data-fuel="${state.fuel}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest' });
}

// ── Acciones ─────────────────────────────────────────────────────────────────
function select(key) {
  state.selectedKey = key;
  state.view = 'detail';
  history.replaceState(null, '', `#${key}`);
  openSheet(true);
  renderDetail();
  const st = findStation(key);
  if (st && !map.getBounds().contains([st.a, st.o])) {
    // Mover el mapa hasta la gasolinera no cambia el punto de referencia: si no, la ficha decía «0 m»
    // y al volver la lista ya no era «Cerca de ti». Si luego mueves tú el mapa, se vuelve a lo normal.
    state.pinnedRef = state.ref;
    appPan = true;
    map.once('moveend', () => { appPan = false; });
    map.panTo([st.a, st.o]);
  }
  refreshSoon();
}

async function goToKey(key) {
  const { cc, tile, id } = splitKey(key);
  if (!state.index || !countryOf(cc)?.tiles[tile]) { toast(t('gone')); return; }
  const list = await getTile(cc, tile).catch(() => null);
  const st = list?.find((x) => String(x.i) === id);
  if (!st) { toast(t('gone')); return; }
  map.setView([st.a, st.o], Math.max(map.getZoom(), 14));
  select(key);
}

function backToList() {
  state.view = 'list';
  state.selectedKey = null;
  history.replaceState(null, '', location.pathname + location.search);
  renderList();
  refreshSoon();
}

function toggleFav(st) {
  const i = state.favorites.findIndex((x) => x.key === st.key);
  if (i >= 0) state.favorites.splice(i, 1);
  else state.favorites.push({ key: st.key, name: stationName(st), place: stationPlace(st) });
  store.set('favorites', state.favorites);
  renderDetail();
}

async function share(st) {
  const url = `${isNative ? PUBLIC_URL : location.href.split('#')[0]}#${st.key}`;
  const p = st.p[state.fuel];
  // Sin dirección (México no la publica) se quitan los paréntesis vacíos: «Nombre: …» en vez de «Nombre (): …».
  const text = (p !== undefined
    ? t('shareText', { name: stationName(st), place: stationPlace(st), fuel: fuelName(state.fuel), price: `${price(p, st.cc)} ${unit(state.fuel, st.cc)}` })
    : `${stationName(st)} (${stationPlace(st)})`).replace(' ()', '');
  try {
    if (navigator.share) { await navigator.share({ title: CFG.appName, text, url }); return; }
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast(t('linkCopied'));
  } catch { /* el usuario canceló */ }
}

function drawUser() {
  if (!state.user) return;
  const ll = [state.user.lat, state.user.lon];
  if (!userMarker) {
    userMarker = L.marker(ll, { icon: L.divIcon({ className: 'pin-w', html: '<div class="me"></div>', iconSize: [0, 0] }), keyboard: false, interactive: false, zIndexOffset: 2000 }).addTo(map);
  } else userMarker.setLatLng(ll);
}

// ── Ubicación ────────────────────────────────────────────────────────────────
function geoPlugin() {
  // En la app móvil se usa el plugin nativo (evita el doble aviso de permiso en iPhone).
  return isNative ? (window.Capacitor.Plugins?.Geolocation || window.Capacitor.registerPlugin?.('Geolocation')) : null;
}

let moving = false; // el mapa se está moviendo por la app (no por la persona)
let appPan = false; // la app está moviendo el mapa hasta la gasolinera elegida
function locate(auto = false) {
  const nativeGeo = geoPlugin();
  if (!nativeGeo && !navigator.geolocation) { if (!auto) toast(t('noGeo')); return; }
  const btn = $('#btn-locate');
  btn.classList.add('busy');
  const ok = (pos) => {
    btn.classList.remove('busy');
    store.set('geoOk', true);
    state.user = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    state.follow = true;
    state.locatedAt = Date.now();
    drawUser();
    moving = true;
    map.flyTo([state.user.lat, state.user.lon], Math.max(map.getZoom(), 13), { duration: auto ? 0.6 : 0.8 });
    map.once('moveend', () => { moving = false; });
  };
  const fail = (err) => {
    btn.classList.remove('busy');
    const denied = err?.code === 1 || /denied|permission/i.test(err?.message || '');
    if (denied) store.set('geoOk', false);
    if (!auto) toast(denied ? t('geoDenied') : t('geoFailed'));
  };
  const opts = { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 };
  if (nativeGeo) nativeGeo.getCurrentPosition(opts).then(ok, fail);
  else navigator.geolocation.getCurrentPosition(ok, fail, opts);
}

/**
 * Al abrir: si ya diste permiso, te localiza sin preguntar. La primera vez lo pide una sola vez
 * (el sistema muestra su aviso); si lo rechazas, no vuelve a insistir: queda el botón «Mi ubicación».
 */
async function autoLocate() {
  const nativeGeo = geoPlugin();
  let status = null;
  try {
    status = nativeGeo
      ? (await nativeGeo.checkPermissions())?.location
      : (await navigator.permissions?.query({ name: 'geolocation' }))?.state;
  } catch { /* navegador sin API de permisos */ }
  if (status === 'denied') return;
  if (status === 'granted' || store.get('geoOk', false)) { locate(true); return; }
  if (store.get('geoAsked', false)) return;
  store.set('geoAsked', true);
  locate(true);
}

let lastSearch = 0;
async function search(q) {
  q = q.trim();
  if (!q) return;
  if (Date.now() - lastSearch < 1100) return; // límite de uso de Nominatim
  lastSearch = Date.now();
  const cc = (state.index?.countries || []).map((c) => c.code.toLowerCase()).join(',');
  const url = `${CFG.geocoder}?format=jsonv2&limit=1&accept-language=${getLang()}${cc ? `&countrycodes=${cc}` : ''}&q=${encodeURIComponent(q)}`;
  setLoading(true);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const [hit] = await res.json();
    if (!hit) { toast(t('notFound')); return; }
    state.follow = false;
    const [s, n, w, e] = hit.boundingbox.map(Number);
    map.fitBounds([[s, w], [n, e]], { maxZoom: 14 });
    if (map.getZoom() < 11) map.setZoom(11);
    $('#q').blur();
  } catch {
    toast(t('searchDown'));
  } finally {
    setLoading(false);
  }
}

function openSettings() {
  const form = $('#settings-form');
  form.liters.value = state.settings.liters;
  form.consumption.value = state.settings.consumption;
  form.radius.value = String(state.settings.radius);
  form.hideRestricted.checked = !!state.settings.hideRestricted;
  form.lang.innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  form.lang.value = getLang();
  $('#settings').showModal();
}

/** Cambia todos los textos al idioma elegido. */
function applyLanguage() {
  resetCaches();
  translatePage();
  state.fuelsShown = '';
  if (!state.index) { renderFuels(); return; }
  renderCredits();
  // Se repinta ya la vista abierta: con el mapa alejado, refresh() no repinta las favoritas ni la ficha.
  if (state.view === 'detail') renderDetail(); else renderList();
  refresh();
}

// ── Eventos ──────────────────────────────────────────────────────────────────
$('#fuels').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fuel]');
  if (!b) return;
  state.fuel = b.dataset.fuel;
  store.set('fuel', state.fuel);
  for (const c of document.querySelectorAll('#fuels .chip')) c.setAttribute('aria-pressed', String(c.dataset.fuel === state.fuel));
  state.fuelsShown = '';
  refresh();
});

document.querySelector('.seg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sort]');
  if (!b) return;
  state.sort = b.dataset.sort;
  store.set('sort', state.sort);
  if (state.sort === 'saving' && !state.user) toast(t('savingFrom'));
  refresh();
});

// Carga las teselas de las favoritas para mostrar su precio actual.
function loadFavTiles() {
  Promise.all(state.favorites.map((f) => { const k = splitKey(f.key); return getTile(k.cc, k.tile).catch(() => null); }))
    .then(() => state.view === 'favs' && renderList());
}

$('#btn-favs').addEventListener('click', () => {
  state.view = state.view === 'favs' ? 'list' : 'favs';
  if (state.view === 'favs') {
    openSheet(true);
    loadFavTiles();
  }
  renderList();
});

$('#list').addEventListener('click', (e) => {
  if (e.target.closest('[data-act="locate"]')) { locate(false); return; }
  const b = e.target.closest('[data-key]');
  if (!b) return;
  if (state.view === 'favs') goToKey(b.dataset.key); else select(b.dataset.key);
});

$('#detail').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const st = findStation(state.selectedKey);
  if (act === 'back') backToList();
  else if (act === 'fav' && st) toggleFav(st);
  else if (act === 'share' && st) share(st);
});

$('#sheet-handle').addEventListener('click', () => openSheet(!$('#sheet').classList.contains('open')));
$('#btn-locate').addEventListener('click', () => locate(false));
$('#btn-settings').addEventListener('click', openSettings);
$('#search').addEventListener('submit', (e) => { e.preventDefault(); search($('#q').value); });

$('#settings').addEventListener('close', () => {
  if ($('#settings').returnValue !== 'save') return;
  const form = $('#settings-form');
  state.settings = {
    liters: Math.min(200, Math.max(5, Number(form.liters.value) || DEFAULT_SETTINGS.liters)),
    consumption: Math.min(30, Math.max(2, Number(form.consumption.value) || DEFAULT_SETTINGS.consumption)),
    radius: Number(form.radius.value) || DEFAULT_SETTINGS.radius,
    hideRestricted: form.hideRestricted.checked,
  };
  store.set('settings', state.settings);
  if (form.lang.value && form.lang.value !== getLang()) {
    setLang(form.lang.value);
    store.set('lang', form.lang.value);
    applyLanguage();
    return;
  }
  refresh();
});

map.on('moveend', refreshSoon);
map.on('dragstart', () => { if (!moving) state.follow = false; });
map.on('movestart', () => { if (!appPan) state.pinnedRef = null; });
map.on('click', () => { if (matchMedia('(max-width: 899px)').matches) openSheet(false); });

// Al llegar precios nuevos se vacía la caché de teselas: las favoritas abiertas se vuelven a cargar.
async function reloadData() {
  try { await loadIndex(); refresh(); if (state.view === 'favs') loadFavTiles(); } catch { /* sin conexión */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  // Si vuelves a la app tras un rato y el mapa te seguía, se actualiza tu posición.
  if (state.follow && Date.now() - state.locatedAt > 5 * 60000) locate(true);
  if (Date.now() - state.loadedAt < 10 * 60000) return;
  reloadData();
});
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  reloadData();
}, 10 * 60000);

// ── Arranque ─────────────────────────────────────────────────────────────────
async function start() {
  translatePage();
  renderFuels();
  try {
    await loadIndex();
  } catch {
    $('#sheet-title').textContent = t('offline');
    $('#sheet-sub').textContent = t('offlineHelp');
    return;
  }
  const hash = decodeURIComponent(location.hash.slice(1));
  const sharedLink = /^[A-Z]{2}\/-?\d+_-?\d+\/.+/.test(hash);
  if (sharedLink) await goToKey(hash);
  else refresh();

  // Ubicación automática (salvo si se abre el enlace de una gasolinera compartida).
  if (!sharedLink) autoLocate();

  if (isNative) import('./ads.js').then((m) => m.initAds(CFG.ads)).catch(() => {});
  else if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

start();
