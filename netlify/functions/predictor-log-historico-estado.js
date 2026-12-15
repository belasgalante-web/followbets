// Consulta el estado de uno o todos los jobs de backfill del log histórico.
// Uso: ?market=goles&leagueId=128  (uno puntual)  o sin parámetros (lista todos)

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const storeJobs = getStore("log-historico-jobs");

  if (p.market && p.leagueId) {
    const job = await storeJobs.get(`${p.market}:${p.leagueId}`, { type: "json" }).catch(() => null);
    if (!job) return { statusCode: 200, body: JSON.stringify({ error: "no_encontrado" }) };
    return { statusCode: 200, body: JSON.stringify(job) };
  }

  const jobs = [];
  let cursor;
  do {
    const resultado = await storeJobs.list({ cursor });
    for (const b of resultado.blobs) {
      const job = await storeJobs.get(b.key, { type: "json" }).catch(() => null);
      if (job) {
        jobs.push({
          clave: job.clave, market: job.market, leagueId: job.leagueId,
          progreso: `${job.cursor}/${job.fixtureIds.length}`, terminado: job.terminado,
          guardados: job.guardados, yaExistian: job.yaExistian, saltados: job.saltados
        });
      }
    }
    cursor = resultado.cursor;
  } while (cursor);

  const pendientes = jobs.filter(j => !j.terminado).length;
  return { statusCode: 200, body: JSON.stringify({ totalJobs: jobs.length, pendientes, jobs }) };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
