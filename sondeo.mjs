const UA = 'Mozilla/5.0 (compatible; SurtidorApp/1.0; +https://github.com/danieltolosalopez-ops/Surtidor)';
import { execSync } from 'node:child_process';
for (const u of ['https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv', 'https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv']) {
  try { const r = await fetch(u, { headers: { 'User-Agent': UA } }); console.log('fetch', r.status); } catch (e) { console.log('fetch error', e.message, e.cause?.code, e.cause?.message); }
  try { console.log(execSync(`curl -sS -m 60 -A "Mozilla/5.0" -o /tmp/f.csv -w "%{http_code} %{size_download} %{ssl_verify_result}" "${u}" 2>&1; echo; head -c 600 /tmp/f.csv; echo; wc -l /tmp/f.csv`).toString()); } catch (e) { console.log('curl', e.stdout?.toString(), e.stderr?.toString()); }
}
try { console.log(execSync('curl -sSv -m 30 -o /dev/null https://www.mimit.gov.it/ 2>&1 | head -40').toString()); } catch (e) { console.log(e.stdout?.toString()); }
for (const [n, u] of [['WB', 'https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&mrnev=1&per_page=3'],
  ['WD', 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent('SELECT ?m ?mLabel ?h WHERE { ?m wdt:P31 wd:Q8502; wdt:P2044 ?h. FILTER(?h > 8000) SERVICE wikibase:label { bd:serviceParam wikibase:language "es,en". } } LIMIT 3')]]) {
  try { const r = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'application/json' } }); console.log(`\n== ${n} ${r.status}\n` + (await r.text()).slice(0, 1200)); } catch (e) { console.log(n, 'error', e.message); }
}
