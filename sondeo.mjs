// Sondeo de fuentes de datos (se borra después).
const UA = 'Mozilla/5.0 (compatible; SurtidorApp/1.0; +https://github.com/danieltolosalopez-ops/Surtidor)';
const urls = [
  ['IT anagrafica', 'https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv', 'csv'],
  ['IT prezzi', 'https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv', 'csv'],
  ['PT tipos', 'https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/GetTiposCombustiveis', 'txt'],
  ['PT lisboa', 'https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/PesquisarPostos?idDistrito=11&qtdPorPagina=3&pagina=1', 'txt'],
  ['PT todo', 'https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/PesquisarPostos?qtdPorPagina=99999&pagina=1', 'json'],
  ['PT posto', 'https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/GetDadosPosto?id=65167', 'txt'],
  ['UK portal', 'https://www.developer.fuel-finder.service.gov.uk/access-latest-fuelprices', 'links'],
  ['UK guia', 'https://www.gov.uk/guidance/access-the-latest-fuel-prices-and-forecourt-data-via-api-or-email', 'links'],
  ['MX places', 'https://publicacionexterna.azurewebsites.net/publicaciones/places', 'txt'],
  ['MX prices', 'https://publicacionexterna.azurewebsites.net/publicaciones/prices', 'txt'],
  ['WB pob', 'https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&mrnev=1&per_page=3', 'txt'],
  ['WD sparql', 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent('SELECT ?m ?mLabel ?h WHERE { ?m wdt:P31 wd:Q8502; wdt:P2044 ?h. FILTER(?h > 8000) SERVICE wikibase:label { bd:serviceParam wikibase:language "es,en". } } LIMIT 3'), 'txt'],
];
for (const [name, url, kind] of urls) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: AbortSignal.timeout(90000) });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    console.log(`\n===== ${name} → HTTP ${res.status} ${res.headers.get('content-type')} ${buf.length} bytes ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (kind === 'csv') console.log(text.split(/\r?\n/).slice(0, 4).join('\n') + `\n… líneas: ${text.split(/\n/).length}`);
    else if (kind === 'links') console.log([...text.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => /csv|download|fuel|api|price/i.test(h)).slice(0, 40).join('\n'));
    else if (kind === 'json') { const j = JSON.parse(text); const r = j.resultado || j; console.log('total', Array.isArray(r) ? r.length : typeof r, JSON.stringify(Array.isArray(r) ? r[0] : r).slice(0, 1200)); const comb = new Map(); if (Array.isArray(r)) for (const x of r) comb.set(x.Combustivel, (comb.get(x.Combustivel) || 0) + 1); console.log([...comb].slice(0, 30)); const ids = new Set(Array.isArray(r) ? r.map((x) => x.Id) : []); console.log('postos distintos', ids.size); }
    else console.log(text.slice(0, 1500));
  } catch (e) {
    console.log(`\n===== ${name} → ERROR ${e.message}`);
  }
}
