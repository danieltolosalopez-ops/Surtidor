#!/usr/bin/env node
// Genera los datos del juego a partir de fuentes abiertas:
//   - Banco Mundial (CC BY 4.0): población, superficie, esperanza de vida y PIB por habitante de cada país.
//   - Wikidata (CC0): ciudades, montañas, ríos, rascacielos, lagos e islas, con sus nombres en varios idiomas.
// Uso: node scripts/datos.mjs [carpeta_salida]    (por defecto public/datos)
// Lo ejecuta GitHub una vez al mes (workflow «Generar los datos»).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { INICIO, ORDEN_CATS, azar, generarReto, numeroDelDia, fechaLocal } from '../public/juego.js';

const SALIDA = path.resolve(process.argv[2] || 'public/datos');
const IDIOMAS = ['es', 'en', 'fr', 'pt', 'it', 'de'];
const UA = 'MasOMenosGame/1.0 (https://github.com/danieltolosalopez-ops/MasOMenos; juego educativo)';
const DIAS_FUTUROS = 400;     // retos diarios que se dejan preparados
const DIAS_FIJOS = 15;        // los días ya jugados y los próximos 15 no cambian al regenerar

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedir(url, { accept = 'application/json', intentos = 4 } = {}) {
  let ultimo;
  for (let i = 1; i <= intentos; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept }, signal: AbortSignal.timeout(120000) });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return await res.json();
    } catch (e) {
      ultimo = e;
      console.warn(`  reintento ${i}/${intentos}: ${e.message}`);
      await esperar(4000 * i);
    }
  }
  throw ultimo;
}

// ── Banco Mundial ────────────────────────────────────────────────────────────
const WB = 'https://api.worldbank.org/v2';
async function indicador(codigo) {
  const [, filas] = await pedir(`${WB}/country/all/indicator/${codigo}?format=json&mrnev=1&per_page=1000`);
  const m = new Map();
  for (const f of filas || []) if (f.value !== null && f.countryiso3code) m.set(f.countryiso3code, Number(f.value));
  return m;
}

async function paises() {
  console.log('Banco Mundial…');
  const [, lista] = await pedir(`${WB}/country?format=json&per_page=1000`);
  const nombres = new Intl.DisplayNames(['es'], { type: 'region' });
  const reales = lista.filter((p) => p.region?.id !== 'NA' && /^[A-Z]{2}$/.test(p.iso2Code))
    .filter((p) => { try { return nombres.of(p.iso2Code) !== p.iso2Code; } catch { return false; } });
  const [pob, sup, tierra, vida, pib] = await Promise.all(
    ['SP.POP.TOTL', 'AG.SRF.TOTL.K2', 'AG.LND.TOTL.K2', 'SP.DYN.LE00.IN', 'NY.GDP.PCAP.CD'].map(indicador));
  const cats = { pais_pob: [], pais_area: [], pais_dens: [], pais_vida: [], pais_pib: [] };
  for (const p of reales) {
    const id = p.id, iso = p.iso2Code;
    const habitantes = pob.get(id);
    if (!(habitantes >= 1e6)) continue; // países conocidos: más de un millón de habitantes
    cats.pais_pob.push([iso, Math.round(habitantes)]);
    if (sup.get(id) > 0) cats.pais_area.push([iso, Math.round(sup.get(id))]);
    if (tierra.get(id) > 0) cats.pais_dens.push([iso, Math.round(habitantes / tierra.get(id))]);
    if (vida.get(id) > 40 && vida.get(id) < 95) cats.pais_vida.push([iso, Math.round(vida.get(id) * 10) / 10]);
    if (pib.get(id) > 100) cats.pais_pib.push([iso, Math.round(pib.get(id))]);
  }
  for (const [c, l] of Object.entries(cats)) console.log(`  ${c}: ${l.length}`);
  return cats;
}

// ── Wikidata ─────────────────────────────────────────────────────────────────
const SPARQL = 'https://query.wikidata.org/sparql?format=json&query=';
async function consulta(q) {
  const j = await pedir(SPARQL + encodeURIComponent(q), { accept: 'application/sparql-results+json' });
  return j.results.bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value])));
}
const qid = (uri) => uri.split('/').pop();

/**
 * Cosas de Wikidata. Para no saturar el servicio, los candidatos salen del buscador de Wikidata
 * (los más enlazados de cada tipo que tienen el dato) y después se piden sus valores por lotes.
 *   tipos: clases (P31) · prop: propiedad con el valor · fama: mínimo de artículos en Wikipedia ·
 *   escala: de la unidad normalizada (SI) a la del juego · rango: valores razonables.
 */
const COSAS = {
  ciudad: {
    consulta: '{ ?x wdt:P31 wd:Q1637706 } UNION { ?estado wdt:P31 wd:Q3624078 ; wdt:P36 ?x }',
    valor: '?x p:P1082 ?st . ?st ps:P1082 ?v ; wikibase:rank ?rank . OPTIONAL { ?st pq:P585 ?fecha }',
    fama: 60, max: 220, escala: 1, rango: [100000, 45e6], elegir: 'reciente',
  },
  montana: {
    tipos: ['Q8502', 'Q8072', 'Q169358', 'Q207326'], prop: 'P2044',
    valor: '?x p:P2044 ?st . ?st psn:P2044/wikibase:quantityAmount ?v ; wikibase:rank ?rank .',
    fama: 30, max: 150, escala: 1, rango: [300, 8900], elegir: 'mayor',
  },
  rio: {
    tipos: ['Q4022'], prop: 'P2043',
    valor: '?x p:P2043 ?st . ?st psn:P2043/wikibase:quantityAmount ?v ; wikibase:rank ?rank .',
    fama: 40, max: 150, escala: 1 / 1000, rango: [40, 7200], elegir: 'mayor',
  },
  edificio: {
    tipos: ['Q11303', 'Q18142', 'Q1440300', 'Q11166728'], prop: 'P2048', extra: 'FILTER EXISTS { ?x wdt:P1619|wdt:P571 [] }',
    valor: '?x p:P2048 ?st . ?st psn:P2048/wikibase:quantityAmount ?v ; wikibase:rank ?rank .',
    fama: 25, max: 120, escala: 1, rango: [60, 900], elegir: 'mayor',
  },
  lago: {
    tipos: ['Q23397', 'Q188025', 'Q131681'], prop: 'P2046',
    valor: '?x p:P2046 ?st . ?st psn:P2046/wikibase:quantityAmount ?v ; wikibase:rank ?rank .',
    fama: 35, max: 120, escala: 1 / 1e6, rango: [5, 400000], elegir: 'mayor',
  },
  isla: {
    tipos: ['Q23442', 'Q33837'], prop: 'P2046',
    valor: '?x p:P2046 ?st . ?st psn:P2046/wikibase:quantityAmount ?v ; wikibase:rank ?rank .',
    fama: 50, max: 150, escala: 1 / 1e6, rango: [20, 2.2e6], elegir: 'mayor',
  },
};

/** Los elementos más enlazados de un tipo que tienen la propiedad (buscador de Wikidata). */
async function candidatos(tipos, prop, porTipo = 1500) {
  const ids = new Set();
  for (const tipo of tipos) {
    for (let off = 0; off < porTipo; off += 500) {
      const q = `haswbstatement:P31=${tipo} haswbstatement:${prop}`;
      const j = await pedir(`https://www.wikidata.org/w/api.php?action=query&list=search&format=json&srnamespace=0&srlimit=500&srsort=incoming_links_desc&srprop=&sroffset=${off}&srsearch=${encodeURIComponent(q)}`);
      for (const r of j.query?.search || []) ids.add(r.title);
      if (!j.continue) break;
      await esperar(500);
    }
  }
  return [...ids].filter((id) => /^Q\d+$/.test(id));
}

function elegirValor(filas, modo) {
  const pref = filas.filter((f) => f.rank.endsWith('PreferredRank'));
  const usar = pref.length ? pref : filas;
  if (modo === 'reciente') {
    const conFecha = usar.filter((f) => f.fecha).sort((a, b) => b.fecha.localeCompare(a.fecha));
    if (conFecha.length) return Number(conFecha[0].v);
  }
  return Math.max(...usar.map((f) => Number(f.v)));
}

async function etiquetas(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 120) {
    const lote = ids.slice(i, i + 120).map((id) => `wd:${id}`).join(' ');
    const filas = await pedir(SPARQL + encodeURIComponent(
      `SELECT ?x ?l WHERE { VALUES ?x { ${lote} } ?x rdfs:label ?l . FILTER(LANG(?l) IN (${IDIOMAS.map((l) => `"${l}"`).join(',')})) }`),
    { accept: 'application/sparql-results+json' });
    for (const b of filas.results.bindings) {
      const id = qid(b.x.value), lang = b.l['xml:lang'];
      if (!out.has(id)) out.set(id, {});
      out.get(id)[lang] = b.l.value;
    }
    await esperar(1000);
  }
  return out;
}

const filasDe = (c, patron) => `SELECT ?x ?v ?rank ?fecha ?iso ?links WHERE {
  ${patron}
  ?x wikibase:sitelinks ?links . FILTER(?links >= ${c.fama})
  ${c.extra || ''}
  ${c.valor}
  FILTER(?rank != wikibase:DeprecatedRank)
  OPTIONAL { ?x wdt:P17 ?pais . ?pais wdt:P297 ?iso }
}`;

async function cosas() {
  const cats = {};
  for (const [cat, c] of Object.entries(COSAS)) {
    console.log(`Wikidata: ${cat}…`);
    let filas = [];
    try {
      if (c.consulta) filas = await consulta(filasDe(c, c.consulta));
      else {
        const ids = await candidatos(c.tipos, c.prop);
        console.log(`  ${ids.length} candidatos`);
        for (let i = 0; i < ids.length; i += 250) {
          filas = filas.concat(await consulta(filasDe(c, `VALUES ?x { ${ids.slice(i, i + 250).map((id) => `wd:${id}`).join(' ')} }`)));
          await esperar(1000);
        }
      }
    } catch (e) {
      console.warn(`  ${cat}: no se pudo (${e.message}); se omite esta vez`);
      continue;
    }
    const porId = new Map();
    for (const f of filas) {
      const id = qid(f.x);
      if (!porId.has(id)) porId.set(id, { filas: [], isos: new Set(), links: Number(f.links) });
      const e = porId.get(id);
      e.filas.push(f);
      if (f.iso) e.isos.add(f.iso);
    }
    let lista = [...porId].map(([id, e]) => ({ id, v: elegirValor(e.filas, c.elegir) * c.escala, isos: [...e.isos].sort().slice(0, 2), links: e.links }))
      .filter((x) => Number.isFinite(x.v) && x.v >= c.rango[0] && x.v <= c.rango[1])
      .sort((a, b) => b.links - a.links)
      .slice(0, c.max);
    const nombres = await etiquetas(lista.map((x) => x.id));
    lista = lista.filter((x) => nombres.get(x.id)?.en || nombres.get(x.id)?.es);
    // Fuera repetidos por nombre (p. ej. dos entradas para el mismo lago)
    const vistos = new Set();
    lista = lista.filter((x) => { const k = (nombres.get(x.id).en || nombres.get(x.id).es).toLowerCase(); if (vistos.has(k)) return false; vistos.add(k); return true; });
    const redondeo = (v) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
    cats[cat] = lista.map((x) => [x.id, redondeo(x.v), x.isos.join(','), nombres.get(x.id)]);
    console.log(`  ${cat}: ${cats[cat].length} (de ${porId.size})`);
    await esperar(1500);
  }
  return cats;
}

// ── Retos diarios ────────────────────────────────────────────────────────────
async function retos(cats, anterior) {
  const porCat = Object.fromEntries(Object.entries(cats).map(([c, l]) => [c, l.map((x) => ({ id: x[0], v: x[1] }))]));
  const existe = new Set(Object.entries(porCat).flatMap(([c, l]) => l.map((x) => `${c}/${x.id}`)));
  const hoy = numeroDelDia(fechaLocal());
  const dias = [];
  for (let n = 1; n <= Math.max(hoy, 1) + DIAS_FUTUROS; n++) {
    const viejo = anterior?.inicio === INICIO ? anterior.dias?.[n - 1] : null;
    const valido = viejo?.length && viejo.every(([c, a, b]) => existe.has(`${c}/${a}`) && existe.has(`${c}/${b}`));
    if (valido && n <= hoy + DIAS_FIJOS) dias.push(viejo);
    else dias.push(generarReto(porCat, azar(Date.now() ^ (n * 7919))));
  }
  return { inicio: INICIO, dias };
}

async function main() {
  await mkdir(SALIDA, { recursive: true });
  const anterior = await readFile(path.join(SALIDA, 'diario.json'), 'utf8').then(JSON.parse).catch(() => null);
  const previos = await readFile(path.join(SALIDA, 'items.json'), 'utf8').then(JSON.parse).catch(() => null);
  let cats;
  try { cats = { ...(await paises()) }; } catch (e) { console.warn(`Banco Mundial no disponible (${e.message})`); cats = {}; }
  Object.assign(cats, await cosas());
  // Si una fuente falla este mes, se conservan los datos anteriores de esa categoría.
  for (const c of ORDEN_CATS) if (!(cats[c]?.length >= 20) && previos?.cats?.[c]?.length) { cats[c] = previos.cats[c]; console.warn(`  ${c}: se reutilizan los datos anteriores`); }
  const faltan = ORDEN_CATS.filter((c) => (cats[c] || []).length < 20);
  if (faltan.length > 3) throw new Error(`Faltan datos en demasiadas categorías: ${faltan.join(', ')}`);
  const items = {
    v: 1, generado: new Date().toISOString(),
    fuentes: { paises: 'Banco Mundial (CC BY 4.0)', cosas: 'Wikidata (CC0)' },
    cats: Object.fromEntries(ORDEN_CATS.filter((c) => cats[c]?.length >= 20).map((c) => [c, cats[c]])),
  };
  await writeFile(path.join(SALIDA, 'items.json'), JSON.stringify(items));
  const diario = await retos(items.cats, anterior);
  await writeFile(path.join(SALIDA, 'diario.json'), JSON.stringify(diario));
  console.log(`Listo: ${Object.values(items.cats).reduce((a, l) => a + l.length, 0)} elementos en ${Object.keys(items.cats).length} categorías; ${diario.dias.length} retos diarios.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
