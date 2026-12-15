// Lee el job de backtest de Goles YA TERMINADO (guardado en backtest-jobs-goles) y
// devuelve la lista COMPLETA de outliers, no solo los 8 ejemplos que guarda el reporte
// final — sin recalcular nada, el trabajo ya está hecho y guardado.
//
// Uso: ?leagueId=135&n=200

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  if (!leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro leagueId." }) };
  const n = Math.min(500, Math.max(1, parseInt(p.n, 10) || 200));
  const umbralZ = p.umbral ? Number(p.umbral) : 2;

  const clave = `goles:${leagueId}:${n}:si:si:si:si`;
  const storeJobs = getStore("backtest-jobs-goles");
  const job = await storeJobs.get(clave, { type: "json" }).catch(() => null);
  if (!job) return { statusCode: 200, body: JSON.stringify({ error: "no_encontrado", message: "No hay ningún job guardado con esa clave. Probá con los mismos leagueId/n que usaste para iniciar el backtest." }) };
  if (!job.terminado) return { statusCode: 200, body: JSON.stringify({ error: "no_terminado", procesados: job.cursor, total: job.fixtureIds.length }) };

  // z-score, no múltiplo fijo — un múltiplo fijo (real >= esperado*1.5) contamina la
  // lista con partidos donde el esperado ya era bajo (esperado=1.96 → alcanza con 3
  // goles, ni una desviación estándar de diferencia) — el z-score normaliza por la
  // dispersión natural de cada partido puntual (std_dev, que el motor ya calcula).
  const conStdDev = job.resultados.filter(r => r.std_dev && r.std_dev > 0);
  const outliers = conStdDev
    .map(r => ({ ...r, z_score: (r.real - r.expected_value) / r.std_dev }))
    .filter(r => Math.abs(r.z_score) >= umbralZ);
  const conteoEquipos = {};
  outliers.forEach(r => {
    const [home, away] = r.equipos.split(" vs ");
    [home, away].forEach(eq => { conteoEquipos[eq] = (conteoEquipos[eq] || 0) + 1; });
  });
  const ranking = Object.entries(conteoEquipos).sort((a, b) => b[1] - a[1]).map(([equipo, veces]) => ({ equipo, veces }));

  return {
    statusCode: 200,
    body: JSON.stringify({
      league_id: leagueId, umbral_z: umbralZ, n_outliers: outliers.length, n_total_evaluados: job.resultados.length,
      ranking_equipos_en_outliers: ranking,
      outliers_completos: outliers.map(r => ({ equipos: r.equipos, real: r.real, esperado: r.expected_value, z_score: Number(r.z_score.toFixed(2)), fecha: r.fecha })).sort((a, b) => Math.abs(b.z_score) - Math.abs(a.z_score))
    }, null, 2)
  };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
