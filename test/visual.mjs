// Prueba visual sin internet: sirve la app con datos de prueba y una imitación de Leaflet.
// Uso: npm test && PW_PATH=/ruta/a/node_modules/ node test/visual.mjs  (requiere playwright y Chrome)
// Hace capturas en test/screens y falla (código 1) si hay errores de JavaScript o algo no aparece.
import { createRequire } from 'node:module';
import { cp, mkdir, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

const require = createRequire(process.env.PW_PATH || import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve('test/site');
await rm(root, { recursive: true, force: true });
await mkdir(root, { recursive: true });
await cp('public', root, { recursive: true });
await cp('test/out', path.join(root, 'data'), { recursive: true });
const stub = await readFile('test/leaflet-stub.js', 'utf8');
// La librería real del mapa no está en el repositorio (se copia al publicar): aquí se usa la imitación.
await mkdir(path.join(root, 'vendor/leaflet'), { recursive: true });
await writeFile(path.join(root, 'vendor/leaflet/leaflet.js'), stub);
await writeFile(path.join(root, 'vendor/leaflet/leaflet.css'), '');

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    const file = path.join(root, p.endsWith('/') ? `${p}index.html` : p);
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(5199);

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { executablePath: '/usr/bin/google-chrome' });
const errors = [];
async function page(ctxOpts) {
  const ctx = await browser.newContext(ctxOpts);
  await ctx.route('https://unpkg.com/**', (r) => r.fulfill({ status: 200, contentType: r.request().url().endsWith('.css') ? 'text/css' : 'text/javascript', body: r.request().url().endsWith('.css') ? '' : stub }));
  await ctx.route('http://localhost:5199/', async (r) => {
    const html = (await readFile(path.join(root, 'index.html'), 'utf8')).replace(/\s+integrity="[^"]+"/g, '');
    r.fulfill({ status: 200, contentType: 'text/html', body: html });
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  pg.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return pg;
}

const out = 'test/screens';
await mkdir(out, { recursive: true });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'es-ES' };

// 1) Primera visita, sin permiso de ubicación: vista general de España
let pg = await page(mobile);
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(800);
await pg.screenshot({ path: `${out}/1-overview.png` });

// 2) Con ubicación en Madrid
pg = await page({ ...mobile, geolocation: { latitude: 40.4168, longitude: -3.7038 }, permissions: ['geolocation'] });
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(1200);
await pg.screenshot({ path: `${out}/2-cerca.png` });
await pg.click('#sheet-handle');
await pg.waitForTimeout(500);
await pg.click('.seg [data-sort="saving"]');
await pg.waitForTimeout(500);
await pg.screenshot({ path: `${out}/3-lista-ahorro.png` });
await pg.click('#list .row');
await pg.waitForTimeout(500);
await pg.screenshot({ path: `${out}/4-ficha.png` });
await pg.click('[data-act="fav"]');
await pg.click('[data-act="back"]');
await pg.click('#btn-favs');
await pg.waitForTimeout(400);
const favText = await pg.textContent('#list');
await pg.click('#btn-settings');
await pg.waitForTimeout(300);
await pg.screenshot({ path: `${out}/5-ajustes.png` });

// 3) Escritorio
pg = await page({ viewport: { width: 1280, height: 800 }, geolocation: { latitude: 41.3874, longitude: 2.1686 }, permissions: ['geolocation'], locale: 'es-ES' });
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(1200);
await pg.screenshot({ path: `${out}/6-escritorio.png` });

// 4) Enlace compartido directo a una gasolinera de Francia
pg = await page(mobile);
const frIndex = JSON.parse(await readFile('test/out/index.json', 'utf8')).countries.find((c) => c.code === 'FR');
const frTile = Object.keys(frIndex.tiles)[0];
const frId = JSON.parse(await readFile(`test/out/FR/${frTile}.json`, 'utf8')).stations[0].i;
await pg.goto(`http://localhost:5199/#FR/${frTile}/${frId}`);
await pg.waitForTimeout(1000);
const deepTitle = await pg.textContent('#detail h2').catch(() => null);

// 5) La lista del radio incluye las gasolineras de las zonas vecinas aunque no se vean en pantalla
//    (el este de Sevilla está junto al límite de zona del meridiano 6° O).
const { distanceKm } = await import('../public/core.js');
const allStations = [];
for (const cc of ['ES', 'FR']) for (const f of await readdir(`test/out/${cc}`)) allStations.push(...JSON.parse(await readFile(`test/out/${cc}/${f}`, 'utf8')).stations);
const [sevLat, sevLon] = [37.39, -5.94];
pg = await page({ ...mobile, geolocation: { latitude: sevLat, longitude: sevLon }, permissions: ['geolocation'] });
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(1200);
const radiusShown = Number((/(\d+) gasolineras/.exec(await pg.textContent('#sheet-sub')) || [])[1]);
const radiusReal = allStations.filter((s) => s.p.g95 !== undefined && !s.r && distanceKm(sevLat, sevLon, s.a, s.o) <= 10).length;

// 6) Con las favoritas abiertas, al llegar precios nuevos (recarga cada 10 min) siguen mostrando su precio
const frFav = JSON.parse(await readFile(`test/out/FR/${frTile}.json`, 'utf8')).stations.find((s) => s.p.g95 !== undefined);
pg = await page({ ...mobile, geolocation: { latitude: 40.4168, longitude: -3.7038 }, permissions: ['geolocation'] });
await pg.addInitScript((k) => localStorage.setItem('surtidor:favorites', JSON.stringify([{ key: k, name: 'Favorita', place: 'Francia' }])), `FR/${frTile}/${frFav.i}`);
let generation = 0;
await pg.route('**/data/index.json*', async (r) => { const res = await r.fetch(); const j = await res.json(); j.generated = `prueba-${generation++}`; await r.fulfill({ response: res, json: j }); });
await pg.clock.install();
await pg.goto('http://localhost:5199/');
await pg.clock.runFor(3000);
await pg.click('#btn-favs');
await pg.clock.runFor(2000);
await pg.waitForTimeout(800);
await pg.clock.runFor(10 * 60000 + 2000);
await pg.waitForTimeout(800);
await pg.clock.runFor(3000);
await pg.waitForTimeout(800);
const favAfterReload = await pg.textContent('#list');

// 7) Con el mapa alejado y las favoritas abiertas, cambiar el idioma traduce la lista al momento
pg = await page(mobile);
await pg.addInitScript((k) => { localStorage.setItem('surtidor:favorites', JSON.stringify([{ key: k, name: 'Favorita', place: 'Francia' }])); localStorage.setItem('surtidor:geoAsked', 'true'); }, `FR/${frTile}/${frFav.i}`);
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(1000);
await pg.click('#btn-favs');
await pg.waitForTimeout(600);
await pg.click('#btn-settings');
await pg.selectOption('#lang-select', 'pt');
await pg.click('#settings-form button[value="save"]');
await pg.waitForTimeout(800);
const langTitle = await pg.textContent('#sheet-title');
const langFavBtn = await pg.textContent('#btn-favs');
const langFavList = await pg.textContent('#list');

// 8) México no publica direcciones: la ficha no empieza por «·» y el texto para compartir no lleva «()»
pg = await page({ ...mobile, geolocation: { latitude: 19.43, longitude: -99.13 }, permissions: ['geolocation'] });
await pg.addInitScript(() => Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { window.__compartido = d.text; } }));
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(1200);
await pg.click('#sheet-handle');
await pg.waitForTimeout(400);
await pg.click('#list .row');
await pg.waitForTimeout(500);
const mxPlace = (await pg.textContent('#detail p.muted')).trim();
const mxFill = (await pg.textContent('#detail .calc dd')).trim();
await pg.click('[data-act="share"]');
await pg.waitForTimeout(300);
const mxShare = await pg.evaluate(() => window.__compartido || '');

// 8b) Al tocar en la lista «Cerca de ti» una gasolinera que no se ve en pantalla, la app mueve el mapa hasta ella:
//     la ficha debe dar la misma distancia que la lista (antes decía «0 m») y, al volver, la lista sigue siendo «Cerca de ti».
pg = await page({ ...mobile, geolocation: { latitude: 40.42, longitude: -3.70 }, permissions: ['geolocation'] });
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(1200);
await pg.click('#sheet-handle');
await pg.waitForTimeout(400);
const farRows = await pg.evaluate(() => [...document.querySelectorAll('#list .row')].map((r) => ({ key: r.dataset.key, dist: r.querySelector('.meta').textContent.trim().split(/\s+/).slice(0, 2).join(' ') })));
const panChecks = [];
for (const row of farRows.slice(0, 8)) {
  await pg.click(`#list .row[data-key="${row.key}"]`);
  await pg.waitForTimeout(500);
  const place = (await pg.textContent('#detail p.muted')).trim();
  await pg.click('[data-act="back"]');
  await pg.waitForTimeout(500);
  const sub = await pg.textContent('#sheet-sub');
  panChecks.push({ list: row.dist, place, near: sub.startsWith('Cerca de ti') });
}
const panBad = panChecks.filter((c) => !c.place.endsWith(c.list) || !c.near);

// 9) El texto de ayuda del buscador cabe entero en la caja en los 4 idiomas (móvil de 390 px)
const { _dicts } = await import('../public/i18n.js');
pg = await page(mobile);
await pg.goto('http://localhost:5199/');
await pg.waitForTimeout(600);
const cutHints = await pg.evaluate((hints) => {
  const q = document.querySelector('#q');
  const out = hints.filter(([, txt]) => { q.value = txt; return q.scrollWidth > q.clientWidth; }).map(([l, txt]) => `${l}: «${txt}»`);
  q.value = '';
  return out;
}, Object.entries(_dicts).map(([l, d]) => [l, d.searchPh]));

await browser.close();
server.close();
console.log('Favoritas:', favText.replace(/\s+/g, ' ').trim().slice(0, 120));
console.log('Enlace directo abre:', deepTitle);
const problems = [...errors];
if (!deepTitle) problems.push('El enlace directo a una gasolinera no abrió su ficha');
if (!/€\/L/.test(favText)) problems.push('La lista de favoritas no muestra precio');
console.log(`Radio 10 km en Sevilla: la app muestra ${radiusShown}, hay ${radiusReal}`);
if (radiusShown !== radiusReal) problems.push('La lista del radio no incluye todas las gasolineras cercanas');
if (generation < 2) problems.push('No se llegó a probar la recarga automática de precios');
if (!/€\/L/.test(favAfterReload)) problems.push('Las favoritas pierden el precio tras la recarga automática');
console.log(`Favoritas tras cambiar a portugués: «${langTitle}» / «${langFavBtn}» / «${langFavList.replace(/\s+/g, ' ').trim()}»`);
if (langTitle !== 'Os seus favoritos' || !/^Favoritos/.test(langFavBtn) || !/\d,\d{3}/.test(langFavList)) problems.push('Al cambiar el idioma con las favoritas abiertas y el mapa alejado, la lista no se traduce');
console.log(`México: ficha «${mxPlace}» / llenar «${mxFill}» / compartir «${mxShare}»`);
if (!/^\d[\d.]*,\d{2}\s\$$/.test(mxFill)) problems.push(`En México (español) el importe no usa la coma decimal de los precios: «${mxFill}»`);
if (!/^\d[\d,]* k?m$/.test(mxPlace)) problems.push('En México la ficha muestra un «·» suelto antes de la distancia');
if (!/\$\/L$/.test(mxShare) || mxShare.includes('()')) problems.push('En México el texto para compartir lleva paréntesis vacíos');
console.log(`Fichas desde la lista «Cerca de ti» (Madrid): ${panChecks.length - panBad.length} de ${panChecks.length} con la distancia de la lista`);
if (panChecks.length < 5) problems.push('No se pudo probar la distancia en la ficha (lista demasiado corta)');
if (panBad.length) problems.push(`La ficha no da la misma distancia que la lista o la lista deja de ser «Cerca de ti»: ${panBad.map((c) => `lista ${c.list} / ficha «${c.place}»${c.near ? '' : ' / lista cambiada'}`).join('; ')}`);
if (cutHints.length) problems.push(`El texto de ayuda del buscador no cabe y sale cortado: ${cutHints.join(', ')}`);
console.log(problems.length ? `PROBLEMAS:\n${problems.join('\n')}` : 'Prueba visual OK: sin errores de JavaScript');
process.exit(problems.length ? 1 : 0);
