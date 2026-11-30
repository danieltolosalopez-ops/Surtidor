// Capturas para Google Play y App Store (las hace GitHub: Actions → Capturas de las tiendas).
// Necesita internet: precios de la web publicada, mapa y buscador. IDIOMA=es|en|fr|pt (por defecto es).
const IDIOMA = process.env.IDIOMA || 'es';
const LUGAR = { es: 'Madrid, España', en: 'Lisbon, Portugal', fr: 'Lyon, France', pt: 'Porto, Portugal' }[IDIOMA] || 'Madrid, España';

export default async ({ ir, js, captura, escribir, esperar }) => {
  await ir('');
  await js(`localStorage.clear(); localStorage.setItem('surtidor:lang', ${JSON.stringify(JSON.stringify(IDIOMA))}); localStorage.setItem('surtidor:geoAsked', 'true'); true`);
  await ir(''); await esperar(5000);
  await escribir('#q', LUGAR);
  await js("document.querySelector('#search').requestSubmit()");
  await esperar(7000);
  await captura('01-mapa');
  await js("document.querySelector('#sheet-handle').click()"); await esperar(2000);
  await captura('02-lista');
  const filas = await js("document.querySelectorAll('#list button.row').length");
  if (!filas) throw new Error('La lista no tiene gasolineras: ' + await js("document.querySelector('#sheet-sub').textContent"));
  await js("document.querySelector('#list button.row').click()");
  await esperar(2500);
  await captura('03-detalle');
  await js("document.querySelector('#btn-settings').click()"); await esperar(800);
  await captura('04-ajustes');
};
