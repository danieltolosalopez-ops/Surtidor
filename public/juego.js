// juego.js — lógica de «Más o Menos» sin dependencias (la usan la app y el generador de datos).

/** Fecha del primer reto diario (reto n.º 1). */
export const INICIO = '2026-11-30';
export const RONDAS = 10;

/**
 * Categorías. grupo: 'pais' (nombre del país lo pone el navegador) o 'cosa' (nombres de Wikidata).
 * formato: cómo se escribe el número (ver formatear()).
 */
export const CATS = {
  pais_pob:  { grupo: 'pais', formato: 'compacto', emoji: '👥' },
  pais_area: { grupo: 'pais', formato: 'grande', emoji: '🗺️' },
  pais_dens: { grupo: 'pais', formato: 'entero', emoji: '🏘️' },
  pais_vida: { grupo: 'pais', formato: 'decimal', emoji: '⏳' },
  pais_pib:  { grupo: 'pais', formato: 'dolares', emoji: '💵' },
  ciudad:    { grupo: 'cosa', formato: 'compacto', emoji: '🏙️' },
  montana:   { grupo: 'cosa', formato: 'entero', emoji: '⛰️' },
  rio:       { grupo: 'cosa', formato: 'entero', emoji: '🌊' },
  edificio:  { grupo: 'cosa', formato: 'entero', emoji: '🏢' },
  lago:      { grupo: 'cosa', formato: 'grande', emoji: '💧' },
  isla:      { grupo: 'cosa', formato: 'grande', emoji: '🏝️' },
};
export const ORDEN_CATS = Object.keys(CATS);

// ── Azar reproducible ────────────────────────────────────────────────────────
export function semilla(texto) {
  let h = 2166136261;
  for (const c of String(texto)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function azar(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function barajar(lista, rnd) {
  const a = [...lista];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ── Fechas ───────────────────────────────────────────────────────────────────
const p2 = (n) => String(n).padStart(2, '0');
export function fechaLocal(d = new Date()) { return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; }
/** Días entre dos fechas AAAA-MM-DD (sin problemas de cambio de hora). */
export function diasEntre(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}
export function numeroDelDia(fecha, inicio = INICIO) { return diasEntre(inicio, fecha) + 1; }

// ── Dificultad ───────────────────────────────────────────────────────────────
/** Proporción (mayor/menor) permitida entre los dos valores según lo avanzado de la partida. */
export function margen(paso) {
  if (paso < 3) return [1.6, 8];
  if (paso < 6) return [1.25, 2.6];
  if (paso < 10) return [1.1, 1.7];
  return [1.04, 1.4];
}
const proporcion = (a, b) => Math.max(a, b) / Math.max(1e-9, Math.min(a, b));

/**
 * Elige un rival para `a` dentro de su categoría con la dificultad del paso indicado.
 * items: [{ id, v, … }]. Evita los ids de `usados`. Si no hay ninguno en el margen, amplía el margen.
 */
export function elegirRival(items, a, paso, rnd, usados = new Set()) {
  let [lo, hi] = margen(paso);
  for (let intento = 0; intento < 6; intento++) {
    const cand = items.filter((x) => x.id !== a.id && !usados.has(x.id) && x.v !== a.v && (() => { const r = proporcion(a.v, x.v); return r >= lo && r <= hi; })());
    if (cand.length) return cand[Math.floor(rnd() * cand.length)];
    lo = Math.max(1.01, lo / 1.3); hi *= 1.6;
  }
  const resto = items.filter((x) => x.id !== a.id && x.v !== a.v && !usados.has(x.id));
  return resto.length ? resto[Math.floor(rnd() * resto.length)] : null;
}

/** Un par (a, b) nuevo de una categoría. */
export function elegirPar(items, paso, rnd, usados = new Set()) {
  const libres = items.filter((x) => !usados.has(x.id));
  for (let i = 0; i < 20 && libres.length; i++) {
    const a = libres[Math.floor(rnd() * libres.length)];
    const b = elegirRival(items, a, paso, rnd, new Set([...usados, a.id]));
    if (b) return [a, b];
  }
  return null;
}

/**
 * Reto diario: RONDAS pares de categorías variadas y dificultad creciente.
 * porCat: { cat: [{ id, v }] }. Devuelve [[cat, idA, idB], …].
 */
export function generarReto(porCat, rnd) {
  const cats = ORDEN_CATS.filter((c) => (porCat[c] || []).length >= 8);
  if (!cats.length) return [];
  let orden = barajar(cats, rnd);
  while (orden.length < RONDAS) orden = orden.concat(barajar(cats, rnd));
  const usados = new Set(), reto = [];
  for (let i = 0; i < RONDAS; i++) {
    const cat = orden[i];
    const par = elegirPar(porCat[cat], Math.round((i / (RONDAS - 1)) * 10), rnd, usados);
    if (!par) continue;
    usados.add(par[0].id); usados.add(par[1].id);
    reto.push([cat, par[0].id, par[1].id]);
  }
  return reto;
}

/** ¿Acierta? respuesta 'mas' | 'menos': si B tiene más o menos que A. Empate: vale cualquiera. */
export function acierta(a, b, respuesta) {
  if (b.v === a.v) return true;
  return respuesta === (b.v > a.v ? 'mas' : 'menos');
}

// ── Resultado y compartir ────────────────────────────────────────────────────
export function cuadros(aciertos) { return aciertos.map((x) => (x ? '🟩' : '🟥')).join(''); }
export function textoCompartir({ titulo, numero, aciertos, url }) {
  const n = aciertos.filter(Boolean).length;
  return `${titulo} #${numero} 🌍 ${n}/${aciertos.length}\n${cuadros(aciertos)}\n${url}`;
}

/** Estadísticas del reto diario. */
export function actualizarEstadisticas(est, numero, aciertos) {
  const e = { jugados: 0, puntos: 0, racha: 0, mejorRacha: 0, ultimo: 0, dist: Array(RONDAS + 1).fill(0), ...est };
  if (e.ultimo === numero) return e;
  const n = aciertos.filter(Boolean).length;
  e.jugados += 1;
  e.puntos += n;
  e.racha = e.ultimo === numero - 1 ? e.racha + 1 : 1;
  e.mejorRacha = Math.max(e.mejorRacha, e.racha);
  e.dist = [...e.dist];
  e.dist[n] = (e.dist[n] || 0) + 1;
  e.ultimo = numero;
  return e;
}

// ── Números ──────────────────────────────────────────────────────────────────
/** Escribe el valor de una categoría en el idioma dado: 48,6 millones · 505.990 · 83,1 · 34.567 US$ */
export function formatear(valor, formato, locale = 'es-ES') {
  if (!Number.isFinite(valor)) return '—';
  const nf = (o) => new Intl.NumberFormat(locale, o).format(valor);
  switch (formato) {
    case 'compacto': return valor >= 1e6 ? nf({ notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 }) : nf({ maximumFractionDigits: 0 });
    case 'grande': return valor >= 1e6 ? nf({ notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 2 }) : nf({ maximumFractionDigits: valor < 10 ? 1 : 0 });
    case 'decimal': return nf({ minimumFractionDigits: 1, maximumFractionDigits: 1 });
    case 'dolares': return nf({ style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
    default: return nf({ maximumFractionDigits: 0 });
  }
}

/** Bandera a partir del código de país (ES -> 🇪🇸). */
export function bandera(iso) {
  if (!/^[A-Z]{2}$/.test(iso || '')) return '';
  return String.fromCodePoint(...[...iso].map((c) => 0x1F1E6 + c.charCodeAt(0) - 65));
}
