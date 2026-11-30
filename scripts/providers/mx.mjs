// México — precios al público de gasolinas y diésel por estación (datos abiertos publicados por
// la autoridad reguladora de energía: Comisión Nacional de Energía, antes CRE). Acceso libre, sin clave.
// Dos XML: estaciones (con coordenadas) y precios vigentes.

import { parseCoord, parsePrice, validLatLon, titleCase } from '../../public/core.js';

export const meta = {
  code: 'MX',
  name: 'México',
  currency: 'MXN',
  source: 'Comisión Nacional de Energía (antes CRE) — precios de gasolinas y diésel',
  sourceUrl: 'https://www.gob.mx/cne',
  license: 'Datos abiertos del Gobierno de México (Libre Uso MX)',
};

const PLACES = 'https://publicacionexterna.azurewebsites.net/publicaciones/places';
const PRICES = 'https://publicacionexterna.azurewebsites.net/publicaciones/prices';
const FUELS = { regular: 'regular', premium: 'premium', diesel: 'diesel' };
const inBounds = (lat, lon) => lat > 14 && lat < 33.2 && lon > -118.6 && lon < -86.5;

export async function fetchStations({ fetchText }) {
  const [places, prices] = await Promise.all([
    fetchText(PLACES, { headers: { Accept: 'application/xml' } }),
    fetchText(PRICES, { headers: { Accept: 'application/xml' } }),
  ]);
  return parse(places, prices);
}

const unxml = (s) => String(s ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim();

/** Quita la forma jurídica del nombre: "ESTACION HIPODROMO SA DE CV" -> "Estacion Hipodromo". */
export function cleanName(name) {
  const s = unxml(name).replace(/[,.]?\s+(S\.?\s?A\.?\s?P\.?\s?I\.?|S\.?\s?A\.?|S\.?\s?DE\s?R\.?\s?L\.?|S\.?\s?C\.?|S\.?\s?A\.?\s?S\.?)(\s+DE\s+C\.?\s?V\.?)?\.?\s*$/i, '').trim();
  return titleCase(s || unxml(name));
}

export function parse(placesXml, pricesXml, now = Date.now()) {
  const places = new Map();
  for (const m of String(placesXml).matchAll(/<place\s+place_id="(\d+)"\s*>([\s\S]*?)<\/place>/g)) {
    const body = m[2];
    const lon = parseCoord(/<x>([^<]*)<\/x>/.exec(body)?.[1]);
    const lat = parseCoord(/<y>([^<]*)<\/y>/.exec(body)?.[1]);
    if (!validLatLon(lat, lon) || !inBounds(lat, lon)) continue;
    places.set(m[1], { name: cleanName(/<name>([\s\S]*?)<\/name>/.exec(body)?.[1] || ''), lat, lon });
  }
  if (places.size < 3000) throw new Error(`Respuesta incompleta (${places.size} estaciones)`);

  const prices = new Map();
  for (const m of String(pricesXml).matchAll(/<place\s+place_id="(\d+)"\s*>([\s\S]*?)<\/place>/g)) {
    const p = prices.get(m[1]) || {};
    for (const g of m[2].matchAll(/<gas_price\s+type="([^"]+)"\s*>([^<]*)<\/gas_price>/g)) {
      const code = FUELS[g[1].toLowerCase()];
      if (!code) continue;
      const value = parsePrice(g[2], code, 'MXN');
      if (value !== null) p[code] = value;
    }
    prices.set(m[1], p);
  }

  const updated = new Date(now).toISOString(); // el XML no trae fecha: es el precio vigente al descargarlo
  const stations = [];
  for (const [id, pl] of places) {
    const p = prices.get(id);
    if (!p || !Object.keys(p).length) continue;
    stations.push({
      id, lat: pl.lat, lon: pl.lon, name: pl.name, address: '', city: '', province: '', postcode: '',
      hours: '', restricted: false, prices: p, updated,
    });
  }
  if (stations.length < 3000) throw new Error(`Muy pocas estaciones con precio (${stations.length})`);
  return stations;
}
