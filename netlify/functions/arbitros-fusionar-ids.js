// Herramienta puntual — fusiona el historial de DOS árbitros que ya tenían ID confirmado
// propio, cuando resulta que en realidad son la misma persona (ej. "Alessandro Zanotti" y
// "Andrea Zanotti" resultaron ser un solo árbitro). Distinto de arbitros-limpieza.js, que
// solo resuelve partidos SIN id todavía — acá los dos IDs ya eran válidos, así que hay que
// mover el historial a mano.
//
// Uso: ?desde=arb483&hacia=arb565
// "desde" es el ID que va a desaparecer — su historial se suma al de "hacia", sin duplicar
// partidos que ya estuvieran en los dos (por fixtureId), y la clave "desde" se borra al final.
// No toca arbitros-mapeo.js — eso lo edita Daniel a mano, esta herramienta solo mueve los
// partidos ya guardados.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  if (!p.desde || !p.hacia) {
    return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?desde=arbXXX&hacia=arbYYY" }) };
  }
  const claveDesde = `arbitro:${p.desde}`;
  const claveHacia = `arbitro:${p.hacia}`;
  const store = getStore("arbitros");

  const [historialDesde, historialHacia] = await Promise.all([
    store.get(claveDesde, { type: "json" }).catch(() => null),
    store.get(claveHacia, { type: "json" }).catch(() => null)
  ]);

  if (!historialDesde) {
    return { statusCode: 200, body: JSON.stringify({ mensaje: `No había nada guardado bajo ${p.desde} — nada para fusionar.` }) };
  }

  const combinado = [...(historialHacia || [])];
  let agregados = 0;
  for (const partido of historialDesde) {
    if (!combinado.some(x => x.fixtureId === partido.fixtureId)) {
      combinado.push(partido);
      agregados++;
    }
  }

  await store.setJSON(claveHacia, combinado);
  await store.delete(claveDesde);

  return {
    statusCode: 200,
    body: JSON.stringify({
      mensaje: `Fusionado ${p.desde} -> ${p.hacia}`,
      partidosDesde: historialDesde.length,
      partidosHaciaAntes: (historialHacia || []).length,
      partidosAgregadosSinDuplicar: agregados,
      partidosHaciaAhora: combinado.length
    })
  };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
