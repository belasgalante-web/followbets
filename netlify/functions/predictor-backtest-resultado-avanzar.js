// Corre cada 2 minutos — procesa UNA tanda del backtest grande más antiguo que siga
// activo. Mismo patrón EXACTO que partidos-reindex.js, que ya sabemos que funciona
// bien en este proyecto (no el enfoque de "función de fondo" que probamos antes:
// el contrato real de esas funciones en Netlify no es el que asumí — no devuelven
// una respuesta de la forma en que las armé, y no tenemos forma de confirmar con
// certeza qué estaba pasando ahí adentro).
//
// La tanda es chica a propósito (3, no 8) para entrar cómoda dentro del límite duro
// de 30 segundos que tienen las funciones programadas — ese era el problema real:
// con tandas de 8, una corrida lenta del motor de Resultado (4 sub-modelos por
// partido: goles reales, xG, Elo, Fatiga) podía superar los 30s, y la función moría
// a la fuerza antes de guardar el progreso — por eso el cursor nunca avanzaba.
//
// Descubre los jobs activos LISTANDO las claves del store por prefijo, en vez de
// mantener una lista aparte que hay que leer-modificar-escribir (esa lista tenía una
// condición de carrera real: dos "iniciar" casi al mismo tiempo podían pisarse).

const { getStore, connectLambda } = require("@netlify/blobs");
const { evaluarPartidoResultado, construirReporteResultado } = require("./lib/backtest-resultado-comun");
const { claveFixture } = require("./lib/partidos-comun");

const TAMANO_TANDA = 3;

async function encontrarJobPendiente(storeJobs) {
  let cursor;
  do {
    const resultado = await storeJobs.list({ cursor });
    for (const b of resultado.blobs) {
      const job = await storeJobs.get(b.key, { type: "json" }).catch(() => null);
      // Validamos la forma real de un job (no cualquier JSON guardado bajo este store
      // cuenta — quedó un resto "_activos" de una versión anterior, un array plano sin
      // .terminado ni .fixtureIds, que sin este chequeo se trataba como job válido y
      // rompía todo al intentar leer job.fixtureIds.slice(...) de un array).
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
    try { await storeDiag.setJSON("ultima-corrida", { timestamp: new Date().toISOString(), ...datos }); } catch (e) { /* nunca debe tumbar nada */ }
  };
  try {
    const storeJobs = getStore("backtest-jobs-resultado");
    const storeReportes = getStore("backtest-reportes");
    const storePartidos = getStore("partidos-completos");

    const encontrado = await encontrarJobPendiente(storeJobs);
    if (!encontrado) {
      await bitacora({ etapa: "sin_jobs_pendientes" });
      return { statusCode: 200, body: "Sin backtests grandes pendientes." };
    }
    const { clave, job } = encontrado;
    await bitacora({ etapa: "procesando_job", clave, cursor_antes: job.cursor, total: job.fixtureIds.length });

    const tandaIds = job.fixtureIds.slice(job.cursor, job.cursor + TAMANO_TANDA);
    const tanda = (await Promise.all(tandaIds.map(id => storePartidos.get(claveFixture(id), { type: "json" }).catch(() => null)))).filter(Boolean);

    const resultadosTanda = await Promise.all(tanda.map(partidoCompleto =>
      evaluarPartidoResultado(partidoCompleto, job.leagueId, {}, job.flags)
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
      const reporte = construirReporteResultado(job.leagueId, job.n, job.nEncontrados, job.resultados, job.saltados, job.muestraErrores);
      job.reporte = reporte;
      try { await storeReportes.setJSON(clave, reporte); } catch (e) { /* si falla el cacheo, igual queda en el job */ }
    }

    await storeJobs.setJSON(clave, job);
    await bitacora({ etapa: "tanda_guardada", clave, cursor_despues: job.cursor, terminado: job.terminado });
    return { statusCode: 200, body: `${clave} -> ${job.cursor}/${job.fixtureIds.length}${job.terminado ? " — TERMINADO" : ""}` };
  } catch (err) {
    await bitacora({ etapa: "error", mensaje: err.message, stack: err.stack });
    return { statusCode: 200, body: `ERROR en avanzar: ${err.message}` };
  }
};
