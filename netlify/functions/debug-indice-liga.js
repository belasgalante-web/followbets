// Diagnóstico — muestra el índice por liga tal cual está guardado (cantidad de
// entradas, primeras y últimas fechas) para entender por qué el backtest no encuentra
// candidatos en una liga puntual.

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveIndiceLiga } = require("./lib/partidos-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  const fixtureId = p.fixtureId;

  const store = getStore("partidos-completos");

  if (fixtureId) {
    const { claveFixture } = require("./lib/partidos-comun");
    const partido = await store.get(claveFixture(fixtureId), { type: "json" }).catch(() => null);
    return {
      statusCode: 200,
      body: JSON.stringify({
        fixtureId, existe: partido !== null,
        campo_league_crudo: partido ? partido.league : null
      }, null, 2)
    };
  }

  if (!leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro leagueId o fixtureId." }) };

  const indice = await store.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null);

  return {
    statusCode: 200,
    body: JSON.stringify({
      leagueId,
      existe_la_clave: indice !== null,
      cantidad_entradas: indice ? indice.length : 0,
      primeras_5: indice ? indice.slice(0, 5) : null,
      ultimas_5: indice ? indice.slice(-5) : null
    }, null, 2)
  };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
