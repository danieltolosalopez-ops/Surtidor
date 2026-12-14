// Pruebas rápidas sin dependencias: node test/core.test.mjs
import assert from 'node:assert/strict';
import { parsePrice, tileKey, tilesForBounds, distanceKm, netSaving, priceScale, normKey, titleCase, formatPrice, timeAgo, esc } from '../public/core.js';
import { madridToISO, parse as parseES } from '../scripts/providers/es.mjs';
import { parse as parsePT } from '../scripts/providers/pt.mjs';
import { parse as parseFR, MIN_STATIONS as FR_MIN } from '../scripts/providers/fr.mjs';
import { cleanName as cleanMX } from '../scripts/providers/mx.mjs';
import { _dicts, setLang, t, fuelName } from '../public/i18n.js';

assert.equal(parsePrice('1,589', 'g95'), 1.589);
assert.equal(parsePrice('1589', 'g95'), 1.589, 'milésimas');
assert.equal(parsePrice('0,001', 'g95'), null, 'fuera de rango');
assert.equal(parsePrice('', 'g95'), null);
assert.equal(parsePrice('13,5', 'h2'), 13.5, 'hidrógeno €/kg');

assert.equal(tileKey(40.42, -3.70), '40_-4');
assert.equal(tileKey(-33.9, 151.2), '-34_151');
assert.deepEqual(tilesForBounds(40.1, -3.9, 40.8, -3.1), ['40_-4']);
assert.equal(tilesForBounds(39.5, -4.5, 41.5, -2.5).length, 9);

const madBcn = distanceKm(40.4168, -3.7038, 41.3874, 2.1686);
assert.ok(madBcn > 495 && madBcn < 510, `Madrid-Barcelona ${madBcn}`);

// 50 L, 6 L/100 km: 10 cts más barata pero 5 km más lejos (13 km extra ida+vuelta) -> 5 € - 0,78 l*1,5 = 3,83 €
assert.equal(netSaving({ price: 1.5, distKm: 6, refPrice: 1.6, refDistKm: 1, liters: 50, consumption: 6 }), 3.83);
assert.ok(netSaving({ price: 1.59, distKm: 30, refPrice: 1.6, refDistKm: 1, liters: 40, consumption: 7 }) < 0, 'no compensa');

const sc = priceScale([1.4, 1.5, 1.6, 1.7, 1.8]);
assert.ok(sc(1.4).t === 0 && sc(1.8).t === 1);

assert.equal(normKey('Longitud (WGS84)'), 'longitud wgs84');
assert.equal(normKey('Precio Gases licuados del petróleo'), 'precio gases licuados del petroleo');
assert.equal(normKey('C.P.'), 'c p');
assert.equal(titleCase('AVENIDA DE LA CONSTITUCIÓN, 12'), 'Avenida de la Constitución, 12');
assert.equal(formatPrice(1.5), '1,500');
assert.equal(esc('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
assert.equal(timeAgo(new Date(Date.now() - 12 * 60000).toISOString()), 'hace 12 min');

// Hora peninsular -> UTC (invierno UTC+1, verano UTC+2)
assert.equal(madridToISO('24/11/2026 16:23:45'), '2026-11-24T15:23:45.000Z');
assert.equal(madridToISO('15/07/2026 10:00:00'), '2026-07-15T08:00:00.000Z');

assert.throws(() => parseES('<html>error</html>'), /XML/);

// Coordenadas intercambiadas (se corrigen) y estaciones fuera de España (se descartan)
const base = { 'Rótulo': 'PRUEBA', 'Precio Gasolina 95 E5': '1,500' };
const fake = Array.from({ length: 1000 }, (_, i) => ({ ...base, IDEESS: String(i), Latitud: '40,4', 'Longitud (WGS84)': '-3,7' }));
fake.push({ ...base, IDEESS: 'swap', Latitud: '-8,612', 'Longitud (WGS84)': '42,345' });
fake.push({ ...base, IDEESS: 'fuera', Latitud: '48,857', 'Longitud (WGS84)': '2,352' });
fake.push({ ...base, IDEESS: 'hierro', Latitud: '27,745', 'Longitud (WGS84)': '-18,021' });
const parsedES = parseES(JSON.stringify({ Fecha: '24/11/2026 16:23:45', ListaEESSPrecio: fake }));
const sw = parsedES.find((s) => s.id === 'swap');
assert.deepEqual([sw.lat, sw.lon], [42.345, -8.612], 'latitud y longitud intercambiadas');
assert.equal(parsedES.some((s) => s.id === 'fuera'), false, 'fuera de España');
assert.ok(parsedES.some((s) => s.id === 'hierro'), 'Canarias (El Hierro) se mantiene');

// Monedas: el peso mexicano tiene otro rango de precios y no se interpreta como milésimas
assert.equal(parsePrice('23.59', 'regular', 'MXN'), 23.59);
assert.equal(parsePrice('23.59', 'regular'), null, 'en euros sería un precio absurdo');
assert.equal(parsePrice('2000', 'regular', 'MXN'), null);
assert.equal(formatPrice(1.5, 3, '.'), '1.500');

// Portugal: filas por combustible -> una estación con todos sus precios
const ptRows = [];
for (let i = 0; i < 1500; i++) {
  ptRows.push({ Id: i, Marca: 'GALP', Nome: 'X', Combustivel: 'Gasolina simples 95', Preco: '1,904 €', DataAtualizacao: '2026-11-30 12:45', Latitude: 38.7, Longitude: -9.1, Morada: 'RUA A', Localidade: 'LISBOA' });
  ptRows.push({ Id: i, Marca: 'GALP', Nome: 'X', Combustivel: 'Gasóleo simples', Preco: '2,086 €', DataAtualizacao: '2026-11-30 10:00', Latitude: 38.7, Longitude: -9.1 });
  ptRows.push({ Id: i, Marca: 'GALP', Nome: 'X', Combustivel: 'Gasóleo de aquecimento', Preco: '1,200 €', Latitude: 38.7, Longitude: -9.1 });
}
ptRows.push({ Id: 'esp98', Marca: 'Genérico', Nome: 'Posto Sul', Combustivel: 'Gasolina especial 98', Preco: '2,134 €', DataAtualizacao: '2026-11-30 10:00', Latitude: 41.1, Longitude: -8.6 });
ptRows.push({ Id: 'viejo', Marca: 'BP', Combustivel: 'Gasolina simples 95', Preco: '1,500 €', DataAtualizacao: '2025-01-01 10:00', Latitude: 41.1, Longitude: -8.6 });
const parsedPT = parsePT(JSON.stringify({ resultado: ptRows }), Date.parse('2026-11-30T15:00:00Z'));
const p0 = parsedPT.find((s) => s.id === '0');
assert.deepEqual(p0.prices, { g95: 1.904, diesel: 2.086 }, 'sin gasóleo de calefacción');
assert.equal(p0.updated, '2026-11-30T12:45:00.000Z', 'hora de Lisboa (invierno = UTC)');
assert.equal(p0.name, 'Galp');
assert.deepEqual(parsedPT.find((s) => s.id === 'esp98').prices, { g98: 2.134 }, 'especial 98 como 98 si no hay otra');
assert.equal(parsedPT.find((s) => s.id === 'esp98').name, 'Posto Sul', 'marca genérica: se usa el nombre');
assert.equal(parsedPT.some((s) => s.id === 'viejo'), false, 'precios de hace más de 90 días fuera');

// Francia: una exportación a medias (como la de 2.793 estaciones del 06/12/2026) se rechaza
const frRow = (i) => ({ id: i, geom: { lat: 48.8, lon: 2.3 }, adresse: 'RUE A', ville: 'PARIS', gazole_prix: 1.65, gazole_maj: '2026-12-06T01:00:00+00:00' });
assert.throws(() => parseFR(JSON.stringify(Array.from({ length: 2793 }, (_, i) => frRow(i)))), /Muy pocas/, 'Francia a medias');
// …y también la de 6.567 del 11/12/2026, que pasó el mínimo anterior (6.000)
assert.throws(() => parseFR(JSON.stringify(Array.from({ length: 6567 }, (_, i) => frRow(i)))), /Muy pocas/, 'Francia a dos tercios');
assert.equal(parseFR(JSON.stringify(Array.from({ length: FR_MIN }, (_, i) => frRow(i)))).length, FR_MIN);

// México: nombres sin forma jurídica
assert.equal(cleanMX('ESTACION HIPODROMO SA DE CV'), 'Estacion Hipodromo');
assert.equal(cleanMX('SERVICIO LOS ALAMOS, S.A. DE C.V.'), 'Servicio los Alamos');
assert.equal(cleanMX('DIAZ GAS S DE RL DE CV'), 'Diaz Gas');

// Francés: ningún combustible queda tras «du»/«de» delante de vocal o h («du Essence ordinaire», «pas de Hydrogène»)
setLang('fr');
for (const code of Object.keys(_dicts.fr.fuels)) {
  for (const key of ['bubblesHelp', 'zoomHelp', 'noneWithin', 'doesNotSell']) {
    const s = t(key, { fuel: fuelName(code), r: 10 });
    assert.doesNotMatch(s, /\b(du|de) [AEIOUYHÉÈaeiouyhéè]/, `francés: ${key} con ${code}: «${s}»`);
  }
}
setLang('es');

// Con una sola gasolinera se escribe en singular en los 4 idiomas («1 gasolinera», no «1 gasolineras»)
for (const [l, d] of Object.entries(_dicts)) {
  assert.match(d.stationsOne || '', /^1 \S+$/, `${l}: falta el singular de stationsN`);
  assert.notEqual(d.stationsOne, d.stationsN.replace('{n}', '1'), `${l}: el singular es igual que el plural`);
}

console.log('core: todas las pruebas OK');
