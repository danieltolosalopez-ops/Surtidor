// Portugal — "Preços dos Combustíveis Online" (DGEG, Direção-Geral de Energia e Geologia).
// Los postos comunican el precio cada vez que lo cambian (Decreto-Lei 243/2008). Acceso libre, sin clave.

import { parseCoord, parsePrice, validLatLon, titleCase } from '../../public/core.js';
import { localToISO } from './_time.mjs';

export const meta = {
  code: 'PT',
  name: 'Portugal',
  currency: 'EUR',
  source: 'DGEG — Preços dos Combustíveis Online',
  sourceUrl: 'https://precoscombustiveis.dgeg.gov.pt/',
  license: 'Dados públicos da DGEG (reutilização citando a fonte)',
};

// Una fila por posto y combustible.
const URL = 'https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/PesquisarPostos?qtdPorPagina=99999&pagina=1';

// Nombre oficial del combustible -> código de la app (los demás —agrícola, calefacción, mezcla— no son de automoción).
const FUELS = {
  'gasolina simples 95': 'g95',
  'gasolina especial 95': 'g95p',
  'gasolina 98': 'g98',
  'gasoleo simples': 'diesel',
  'gasoleo especial': 'dieselp',
  'gpl auto': 'glp',
  'gnc (gas natural comprimido) - €/kg': 'gnc',
  'gnl (gas natural liquefeito) - €/kg': 'gnl',
};
// Si un posto no tiene "Gasolina 98" pero sí "Gasolina especial 98", se usa como 98.
const FALLBACK_98 = 'gasolina especial 98';
// Precios sin actualizar en más de 90 días: probablemente el posto ya no los vende.
const MAX_AGE_DAYS = 90;
// Portugal continental, Madeira y Azores.
const inBounds = (lat, lon) => lat > 32 && lat < 42.3 && lon > -31.6 && lon < -6;

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export async function fetchStations({ fetchText }) {
  return parse(await fetchText(URL, { headers: { Accept: 'application/json' }, timeoutMs: 180000 }));
}

export function parse(text, now = Date.now()) {
  const json = JSON.parse(String(text).replace(/^﻿/, ''));
  const rows = json?.resultado;
  if (!Array.isArray(rows) || rows.length < 3000) {
    throw new Error(`Respuesta incompleta (${Array.isArray(rows) ? rows.length : 0} filas)`);
  }
  const byId = new Map();
  const limit = new Date(now - MAX_AGE_DAYS * 86400000).toISOString();
  for (const r of rows) {
    const lat = parseCoord(r.Latitude), lon = parseCoord(r.Longitude);
    if (!validLatLon(lat, lon) || !inBounds(lat, lon)) continue;
    const fuelName = norm(r.Combustivel);
    const code = FUELS[fuelName] || (fuelName === FALLBACK_98 ? 'g98*' : null);
    if (!code) continue;
    const price = parsePrice(String(r.Preco ?? '').replace(/[^\d,.]/g, ''), code.replace('*', ''));
    if (price === null) continue;
    const updated = toISO(r.DataAtualizacao);
    if (updated && updated < limit) continue;

    const id = String(r.Id);
    let st = byId.get(id);
    if (!st) {
      const brand = String(r.Marca || '').trim();
      st = {
        id, lat, lon,
        name: titleCase(brand && !/^(genérico|generico|outro|outra)$/i.test(brand) ? brand : String(r.Nome || '').trim()),
        address: titleCase(String(r.Morada || '').trim()),
        city: titleCase(String(r.Localidade || r.Municipio || '').trim()),
        province: String(r.Distrito || ''),
        postcode: String(r.CodPostal || ''),
        hours: '',
        restricted: false,
        motorway: /auto-?estrada/i.test(String(r.TipoPosto || '')),
        prices: {},
        updated: null,
        fallback98: null,
      };
      byId.set(id, st);
    }
    if (code === 'g98*') st.fallback98 = price;
    else st.prices[code] = price;
    if (updated && (!st.updated || updated > st.updated)) st.updated = updated;
  }
  const stations = [];
  for (const st of byId.values()) {
    if (st.prices.g98 === undefined && st.fallback98 !== null) st.prices.g98 = st.fallback98;
    delete st.fallback98;
    if (!Object.keys(st.prices).length) continue;
    st.updated ||= new Date(now).toISOString();
    stations.push(st);
  }
  if (stations.length < 1000) throw new Error(`Muy pocos postos con precio (${stations.length})`);
  return stations;
}

/** "2026-11-30 12:45" en hora de Lisboa -> ISO. */
function toISO(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(value || '').trim());
  return m ? localToISO(m[1], m[2], m[3], m[4], m[5], m[6] || 0, 'Europe/Lisbon') : null;
}
