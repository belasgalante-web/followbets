// Diagnóstico — muestra el índice de un equipo puntual, para confirmar que el
// reindex lo dejó enriquecido con estadísticas completas (no solo fixtureId/fecha).

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveIndiceEquipo } = require("./lib/partidos-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const teamId = (event.queryStringParameters || {}).teamId;
  if (!teamId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro teamId." }) };

  const store = getStore("partidos-completos");
  const indice = await store.get(claveIndiceEquipo(teamId), { type: "json" }).catch(() => null);

  return {
    statusCode: 200,
    body: JSON.stringify({
      teamId,
      existe_la_clave: indice !== null,
      cantidad_entradas: indice ? indice.length : 0,
      primeras_2_completas: indice ? indice.slice(0, 2) : null
    }, null, 2)
  };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
