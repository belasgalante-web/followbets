// Corre cada 2 minutos — procesa UNA tanda del backtest grande de Goles más antiguo
// que siga activo. Mismo patrón exacto que predictor-backtest-resultado-avanzar.js
// (tandas chicas por el límite de 30 segundos de las funciones programadas, bitácora
// de diagnóstico, red de seguridad con try/catch en todos los niveles, descubrimiento
// de jobs por listado en vez de una lista compartida que se puede pisar).

const { getStore, connectLambda } = require("@netlify/blobs");
const { evaluarPartidoGoles, construirReporteGoles } = require("./lib/backtest-goles-comun");
const { claveFixture } = require("./lib/partidos-comun");

const TAMANO_TANDA = 3;

async function encontrarJobPendiente(storeJobs) {
  let cursor;
  do {
    const resultado = await storeJobs.list({ cursor });
    for (const b of resultado.blobs) {
      const job = await storeJobs.get(b.key, { type: "json" }).catch(() => null);
      if (job && Array.isArray(job.fixtureIds) && !job.terminado) return { clave: b.key, job };
    }
    cursor = resultado.cursor;
  } while (cursor);
  return null;
}

exports.handler = async function (event) {
  connectLambda(event);
  const storeDiag = getStore("backtest-diagnostico");
  const bitacora = async (datos) => {
    try { await storeDiag.setJSON("ultima-corrida-goles", { timestamp: new Date().toISOString(), ...datos }); } catch (e) { /* nunca debe tumbar nada */ }
  };
  try {
    const storeJobs = getStore("backtest-jobs-goles");
    const storeReportes = getStore("backtest-reportes");
    const storePartidos = getStore("partidos-completos");

    const encontrado = await encontrarJobPendiente(storeJobs);
    if (!encontrado) {
      await bitacora({ etapa: "sin_jobs_pendientes" });
      return { statusCode: 200, body: "Sin backtests grandes de Goles pendientes." };
    }
    const { clave, job } = encontrado;
    await bitacora({ etapa: "procesando_job", clave, cursor_antes: job.cursor, total: job.fixtureIds.length });

    const tandaIds = job.fixtureIds.slice(job.cursor, job.cursor + TAMANO_TANDA);
    const tanda = (await Promise.all(tandaIds.map(id => storePartidos.get(claveFixture(id), { type: "json" }).catch(() => null)))).filter(Boolean);

    const resultadosTanda = await Promise.all(tanda.map(partidoCompleto =>
      evaluarPartidoGoles(partidoCompleto, job.leagueId, {}, job.flags)
    ));

    resultadosTanda.forEach(r => {
      if (r.tipo === "sin_dato") { job.saltados.dato_goles_faltante++; return; }
      if (r.tipo === "error") {
        job.saltados.error_calculo++;
        if (job.muestraErrores.length < 5) job.muestraErrores.push({ fecha: r.fecha, equipos: r.equipos, error: r.error });
        return;
      }
      if (r.tipo === "insuficiente") { job.saltados.datos_insuficientes++; return; }
      const { tipo, ...resto } = r;
      job.resultados.push(resto);
    });

    job.cursor += tandaIds.length;

    if (job.cursor >= job.fixtureIds.length) {
      job.terminado = true;
      const reporte = construirReporteGoles(job.leagueId, job.n, job.nEncontrados, job.resultados, job.saltados, job.muestraErrores);
      job.reporte = reporte;
      try { await storeReportes.setJSON(clave, reporte); } catch (e) { /* si falla el cacheo, igual queda en el job */ }
    }

    await storeJobs.setJSON(clave, job);
    await bitacora({ etapa: "tanda_guardada", clave, cursor_despues: job.cursor, terminado: job.terminado });
    return { statusCode: 200, body: `${clave} -> ${job.cursor}/${job.fixtureIds.length}${job.terminado ? " — TERMINADO" : ""}` };
  } catch (err) {
    await bitacora({ etapa: "error", mensaje: err.message, stack: err.stack });
    return { statusCode: 200, body: `ERROR en avanzar (goles): ${err.message}` };
  }
};
