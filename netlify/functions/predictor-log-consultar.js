// Consulta si ya existe una predicción CONGELADA para un partido+mercado — la que se
// calculó un día antes del arranque (predictor-log-diario.js) o, más raro, la que ya
// quedó guardada en el backfill histórico si el partido ya arrancó. El Predictor en
// vivo la usa para decidir si mostrar este número fijo en vez de calcular de nuevo.
// Uso: ?market=goles&fixtureId=1493129

const { getStore, connectLambda } = require("@netlify/blobs");
const { MERCADOS_VALIDOS, claveLog } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  if (!p.market || !p.fixtureId) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?market=X&fixtureId=Y" }) };
  if (!MERCADOS_VALIDOS.includes(p.market)) return { statusCode: 400, body: JSON.stringify({ error: "Mercado inválido" }) };

  const storeLog = getStore("log-predicciones");
  const registro = await storeLog.get(claveLog(p.market, p.fixtureId), { type: "json" }).catch(() => null);

  if (!registro) return { statusCode: 200, body: JSON.stringify({ existe: false }) };
  return { statusCode: 200, body: JSON.stringify({ existe: true, prediccion: registro.prediccion, calculadoEn: registro.calculadoEn }) };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ existe: false, error: err.message }) });
  }
};
