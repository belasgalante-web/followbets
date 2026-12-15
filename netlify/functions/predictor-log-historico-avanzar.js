// Corre cada 1 minuto — procesa tandas de varios jobs de backfill pendientes en la
// misma corrida, hasta agotar un presupuesto de tiempo seguro dentro del límite de 30
// segundos de las funciones programadas. Dos cosas importantes en este diseño:
//
// 1) Concurrencia limitada dentro de cada tanda (no todos a la vez): procesar 35
//    partidos en simultáneo saturaba algo (probablemente pedidos concurrentes a Netlify
//    Blobs o a la API en vivo para historial de árbitro) y hacía fallar partidos que
//    individualmente funcionan bien — confirmado probando los mismos partidos uno por
//    uno. Con un límite de cuántos corren a la vez, se evita eso sin perder demasiado
//    ritmo.
//
// 2) Reintento automático de los que fallaron: antes, un partido que fallaba quedaba
//    saltado para siempre (el cursor ya había avanzado). Ahora se guarda la lista de
//    fixtures que fallaron por job, y en cada corrida se reintentan primero (en tandas
//    chicas) antes de seguir con partidos nuevos — así nada queda perdido en el camino.

const { getStore, connectLambda } = require("@netlify/blobs");
const { backfillUnPartido, ejecutarConLimite } = require("./lib/log-historico-comun");
const { claveFixture } = require("./lib/partidos-comun");

const TAMANO_TANDA = 35; // por job, por vuelta
const CONCURRENCIA_MAXIMA = 8; // cuántos corren en simultáneo dentro de una tanda
const TAMANO_REINTENTO = 10; // cuántos fixtures fallidos se reintentan por vuelta
const PRESUPUESTO_MS = 26000; // deja ~4s de margen sobre el límite de 30s de Netlify

async function listarJobsPendientes(storeJobs) {
  const pendientes = [];
  let cursor;
  do {
    const resultado = await storeJobs.list({ cursor });
    for (const b of resultado.blobs) {
      const job = await storeJobs.get(b.key, { type: "json" }).catch(() => null);
      if (job && Array.isArray(job.fixtureIds) && !job.terminado) {
        if (!Array.isArray(job.fixturesConError)) job.fixturesConError = []; // jobs viejos, antes de este cambio
        pendientes.push({ clave: b.key, job });
      }
    }
    cursor = resultado.cursor;
  } while (cursor);
  pendientes.sort((a, b) => (a.job.cursor / a.job.fixtureIds.length) - (b.job.cursor / b.job.fixtureIds.length));
  return pendientes;
}

function aplicarResultado(job, fixtureId, r) {
  if (r.tipo === "guardado") { job.guardados++; return; }
  if (r.tipo === "ya_existia") { job.yaExistian++; return; }
  if (r.tipo === "sin_resultado_real") { job.saltados.sin_resultado_real++; return; }
  if (r.tipo === "insuficiente") { job.saltados.insuficiente++; return; }
  if (r.tipo === "error") {
    job.saltados.error_calculo++;
    if (!job.fixturesConError.includes(fixtureId)) job.fixturesConError.push(fixtureId);
    if (job.muestraErrores.length < 5) job.muestraErrores.push({ fixtureId, error: r.error, stack: r.stack });
  }
}

async function procesarTanda(storeLog, storePartidos, job, fixtureIds, headers) {
  const partidos = (await Promise.all(fixtureIds.map(id => storePartidos.get(claveFixture(id), { type: "json" }).catch(() => null)))).filter(Boolean);
  await ejecutarConLimite(partidos, CONCURRENCIA_MAXIMA, async partidoCompleto => {
    const r = await backfillUnPartido(storeLog, job.market, partidoCompleto, job.leagueId, headers).catch(e => ({ tipo: "error", error: e.message, stack: e.stack }));
    aplicarResultado(job, partidoCompleto.fixture.id, r);
    // Un reintento que sale bien (o que ahora es un skip legítimo, no un error) sale de
    // la lista de pendientes de reintento.
    if (r.tipo !== "error") {
      const i = job.fixturesConError.indexOf(partidoCompleto.fixture.id);
      if (i !== -1) job.fixturesConError.splice(i, 1);
    }
  });
}

async function procesarUnJob(storeLog, storePartidos, clave, job, headers) {
  // Primero, una tanda chica de reintentos de lo que había fallado antes.
  if (job.fixturesConError.length) {
    const aReintentar = job.fixturesConError.slice(0, TAMANO_REINTENTO);
    await procesarTanda(storeLog, storePartidos, job, aReintentar, headers);
  }
  // Después, partidos nuevos según el cursor normal.
  const nuevosIds = job.fixtureIds.slice(job.cursor, job.cursor + TAMANO_TANDA);
  if (nuevosIds.length) await procesarTanda(storeLog, storePartidos, job, nuevosIds, headers);
  job.cursor += nuevosIds.length;
  if (job.cursor >= job.fixtureIds.length && !job.fixturesConError.length) job.terminado = true;
  return job.cursor;
}

exports.handler = async function (event) {
  connectLambda(event);
  const inicio = Date.now();
  const API_KEY = process.env.API_FOOTBALL_KEY;
  const headers = API_KEY ? { "x-apisports-key": API_KEY } : {};
  const storeDiag = getStore("backtest-diagnostico");
  const bitacora = async (datos) => {
    try { await storeDiag.setJSON("ultima-corrida-log-historico", { timestamp: new Date().toISOString(), ...datos }); } catch (e) { /* nunca debe tumbar nada */ }
  };
  const resumenCorrida = [];
  try {
    const storeJobs = getStore("log-historico-jobs");
    const storeLog = getStore("log-predicciones");
    const storePartidos = getStore("partidos-completos");

    const pendientes = await listarJobsPendientes(storeJobs);
    if (!pendientes.length) {
      await bitacora({ etapa: "sin_jobs_pendientes" });
      return { statusCode: 200, body: "Sin backfills de log histórico pendientes." };
    }

    for (const { clave, job } of pendientes) {
      if (Date.now() - inicio > PRESUPUESTO_MS) break;
      const cursorDespues = await procesarUnJob(storeLog, storePartidos, clave, job, headers);
      await storeJobs.setJSON(clave, job);
      resumenCorrida.push(`${clave} -> ${cursorDespues}/${job.fixtureIds.length}${job.fixturesConError.length ? ` (${job.fixturesConError.length} reintentando)` : ""}${job.terminado ? " TERMINADO" : ""}`);
    }

    await bitacora({ etapa: "tandas_guardadas", jobsAtendidos: resumenCorrida.length, detalle: resumenCorrida, msUsados: Date.now() - inicio });
    return { statusCode: 200, body: resumenCorrida.join(" | ") || "Sin avance esta vuelta." };
  } catch (err) {
    await bitacora({ etapa: "error", mensaje: err.message, stack: err.stack, resumenParcial: resumenCorrida });
    return { statusCode: 200, body: `ERROR en avanzar (log histórico): ${err.message}` };
  }
};
