// Registra Eagles–Texans en las dos fuentes durante 13 minutos y se vuelve a llamar sola hasta que
// las dos marquen final. La arranca prueba-nfl.js cuando se abre la página (desde 20 min antes).
const { connectLambda, getStore } = require("@netlify/blobs");
const { buscarIds, leerEspn, leerApiPartido, leerApiJugadores, anotar, valoresPartido, valoresJugadores } = require("./lib/prueba-nfl-comun");
const dormir = ms => new Promise(r => setTimeout(r, ms));

exports.handler = async function (event) {
  connectLambda(event);
  const headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY }, store = getStore("prueba-nfl");
  let doc = null;
  try { doc = JSON.parse(event.body || "null"); } catch (e) { /* arranque */ }
  // ?ensayo=1: mismo mecanismo con un partido terminado, 3 vueltas de 40 segundos.
  const ensayo = !!((event.queryStringParameters || {}).ensayo || (doc && doc.ensayo)), clave = ensayo ? "registro-ensayo" : "registro";
  if (!doc || !doc.vistos) {
    doc = (!ensayo && await store.get(clave, { type: "json" }).catch(() => null)) || { ensayo, vueltas: 0, ids: await buscarIds(ensayo ? "demo" : "hoy", headers), iniciado: {}, vistos: {}, errores: { e: 0, a: 0 }, lecturas: { e: 0, a: 0 } };
  }
  doc.vueltas = (doc.vueltas || 0) + 1;
  if (doc.terminado || !doc.ids.inicio || (ensayo && doc.vueltas > 3)) return { statusCode: 200, body: "" };
  if (!ensayo && (Date.now() < Date.parse(doc.ids.inicio) - 20 * 60000 || Date.now() > Date.parse(doc.ids.inicio) + 6 * 3600000)) return { statusCode: 200, body: "" };
  const fin = Date.now() + (ensayo ? 40000 : 13 * 60000);
  let ciclo = 0, finE = null, finA = null, guardado = 0;
  while (Date.now() < fin) {
    const t0 = Date.now();
    const leer = async (f, hacer) => { try { doc.lecturas[f]++; await hacer(); } catch (e) { doc.errores[f]++; } };
    await Promise.all([
      leer("e", async () => { const x = await leerEspn(doc.ids.espn), t = Date.now(); anotar(doc, "e", "p", valoresPartido(x), t); if (x.empezo) anotar(doc, "e", "j", valoresJugadores(x.jugadores), t); finE = x.final; }),
      leer("a", async () => { const x = await leerApiPartido(doc.ids.api, headers); anotar(doc, "a", "p", valoresPartido(x), Date.now()); finA = x.final; if (x.empezo && ciclo % 2 === 0) anotar(doc, "a", "j", valoresJugadores(await leerApiJugadores(doc.ids.api, headers)), Date.now()); })
    ]);
    doc.latido = Date.now();
    if (finE && finA) { doc.finales = (doc.finales || 0) + 1; if (doc.finales > 20 && !ensayo) doc.terminado = true; }
    if (Date.now() - guardado > 20000 || doc.terminado) { await store.setJSON(clave, doc).catch(() => {}); guardado = Date.now(); }
    if (doc.terminado) return { statusCode: 200, body: "" };
    ciclo++;
    await dormir(Math.max(1000, 15000 - (Date.now() - t0)));
  }
  await store.setJSON(clave, doc).catch(() => {});
  await fetch(`https://${event.headers.host}/.netlify/functions/prueba-nfl-background`, { method: "POST", body: JSON.stringify(doc) }).catch(() => {});
  return { statusCode: 200, body: "" };
};
