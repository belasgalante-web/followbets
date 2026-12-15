// Consulta el progreso de un backtest grande — mismo patrón que
// partidos-reindex-status.js. Recibe los mismos parámetros que se usaron para
// iniciarlo (leagueId, n, y los flags), reconstruye la misma clave, y devuelve
// cuánto lleva o el reporte final si ya terminó.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");
// Misma función que usa -iniciar.js — importada, no reimplementada, para que nunca pueda
// desincronizarse y dejar de encontrar un job que sí existe (ver lib/backtest-job-comun.js).
const { parsearFlagsResultado, claveJobResultado } = require("./lib/backtest-resultado-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  if (!leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro leagueId." }) };

  const n = Math.min(500, Math.max(1, parseInt(p.n, 10) || 100));
  const flags = parsearFlagsResultado(p);
  const clave = claveJobResultado(leagueId, n, flags);

  const storeJobs = getStore("backtest-jobs-resultado");
  const job = await storeJobs.get(clave, { type: "json" }).catch(() => null);
  if (!job) return { statusCode: 200, body: JSON.stringify({ error: "no_iniciado", message: "Este backtest no fue iniciado todavía — llamá primero a predictor-backtest-resultado-iniciar con los mismos parámetros." }) };

  if (job.terminado) {
    return { statusCode: 200, body: JSON.stringify(job.reporte) };
  }
  return {
    statusCode: 200,
    body: JSON.stringify({ terminado: false, procesados: job.cursor, total: job.fixtureIds.length })
  };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
