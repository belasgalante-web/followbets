// Diagnóstico — muestra los eventos de tarjetas (crudos, tal cual los devuelve la API)
// de un partido puntual ya guardado en nuestra base. Existe solo para confirmar el
// formato exacto antes de construir el motor de puntos de Tarjetas — no se usa en el
// cálculo en sí.

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveFixture } = require("./lib/partidos-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const fixtureId = (event.queryStringParameters || {}).fixtureId;
  if (!fixtureId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro fixtureId." }) };

  const store = getStore("partidos-completos");
  const partido = await store.get(claveFixture(fixtureId), { type: "json" }).catch(() => null);
  if (!partido) return { statusCode: 404, body: JSON.stringify({ error: "No tenemos ese partido guardado." }) };

  const mostrarTodo = (event.queryStringParameters || {}).todos === "1";
  const eventosTarjeta = (partido.events || []).filter(e => e.type === "Card");

  return {
    statusCode: 200,
    body: JSON.stringify({
      equipos: `${partido.teams.home.name} vs ${partido.teams.away.name}`,
      total_eventos_tarjeta: eventosTarjeta.length,
      eventos_tarjeta_crudos: eventosTarjeta,
      tipos_de_evento_presentes: [...new Set((partido.events || []).map(e => e.type))],
      todos_los_eventos: mostrarTodo ? (partido.events || []) : undefined,
      tiene_lineups: !!(partido.lineups && partido.lineups.length),
      tiene_substituciones: (partido.events || []).some(e => e.type === "subst")
    }, null, 2)
  };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
