// Consulta el progreso de un backtest grande de Goles — mismo patrón que
// predictor-backtest-resultado-estado.js.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");
const { parsearFlagsBase, claveJobGoles } = require("./lib/backtest-goles-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  if (!leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro leagueId." }) };

  const n = Math.min(500, Math.max(1, parseInt(p.n, 10) || 100));
  const flags = parsearFlagsBase(p);
  const clave = claveJobGoles(leagueId, n, flags);

  const storeJobs = getStore("backtest-jobs-goles");
  const job = await storeJobs.get(clave, { type: "json" }).catch(() => null);
  if (!job) return { statusCode: 200, body: JSON.stringify({ error: "no_iniciado", message: "Este backtest no fue iniciado todavía — llamá primero a predictor-backtest-goles-iniciar con los mismos parámetros." }) };

  if (job.terminado) return { statusCode: 200, body: JSON.stringify(job.reporte) };
  return { statusCode: 200, body: JSON.stringify({ terminado: false, procesados: job.cursor, total: job.fixtureIds.length }) };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
