// Backtest del Predictor de Líneas de NFL (Ganador + Puntos Totales) contra la base
// histórica propia ("nfl-historico") — SIN función programada (schedule), invocable
// directo por URL: abrir el link en el celular alcanza, no hace falta computadora.
//
// Validación "rolling-origin", no un split al azar (pedido explícito de la referencia que
// el usuario compartió, sección 18, y mismo criterio que ya usa el resto del proyecto):
// se recorren los partidos en orden cronológico estricto y CADA predicción se evalúa
// contra el estado de Elo/ataque-defensa construido únicamente con partidos ANTERIORES —
// nunca se usa un partido para predecirse a sí mismo ni a uno anterior.
//
// Parámetros de query opcionales:
//   ?hasta=2025        -> solo procesa temporadas hasta esa (inclusive). Por defecto,
//                          todas las de TEMPORADAS_OBJETIVO. Siempre arranca desde la
//                          primera temporada objetivo, para que el Elo se construya bien
//                          desde el principio (no se puede "empezar" en el medio).
//   ?muestra=15         -> cuántos partidos recientes devolver con el detalle completo
//                          (para chequear a ojo). Default 15.
//
// Nota de honestidad, para no maquillar el resultado: el parámetro r de la Binomial
// Negativa de Puntos Totales se ajusta acá con la varianza observada de TODO el período
// evaluado (no de forma incremental partido a partido) — es una simplificación de v1,
// razonable porque r es un parámetro estructural de la liga (cuánto varía el anotado
// alrededor de lo esperado), no algo que dependa del partido puntual. La MEDIA de cada
// partido (total_esperado) sí es 100% look-ahead-safe. Si el backtest confirma que vale
// la pena, se puede ajustar r de forma expandible más adelante.

const { getStore, connectLambda } = require("@netlify/blobs");
const {
  TEMPORADAS_OBJETIVO, claveNflIndiceTemporada, claveNflPartido
} = require("./lib/nfl-historico");
const core = require("./lib/nfl-predictor-core");

const TAMANO_LOTE_FETCH = 40;

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj, null, 2) };
}

async function fetchEnLotes(store, gameIds, tamanoLote) {
  const resultados = new Map();
  for (let i = 0; i < gameIds.length; i += tamanoLote) {
    const lote = gameIds.slice(i, i + tamanoLote);
    const docs = await Promise.all(lote.map(id => store.get(claveNflPartido(id), { type: "json" }).catch(() => null)));
    lote.forEach((id, idx) => resultados.set(id, docs[idx]));
  }
  return resultados;
}

exports.handler = async function (event) {
  connectLambda(event);
  try {
    const p = event.queryStringParameters || {};
    const hasta = p.hasta ? Number(p.hasta) : null;
    const nMuestra = p.muestra ? Number(p.muestra) : 15;
    const temporadas = TEMPORADAS_OBJETIVO.filter(t => !hasta || t <= hasta);

    const store = getStore("nfl-historico");

    // Paso 1: traer los índices de temporada (livianos) y armar la lista de partidos a
    // procesar, ya con `season` etiquetado (el índice de temporada no lo trae, viene de
    // qué clave lo leímos).
    const indices = await Promise.all(temporadas.map(s => store.get(claveNflIndiceTemporada(s), { type: "json" }).catch(() => null)));
    let entradas = [];
    temporadas.forEach((season, i) => {
      (indices[i] || []).forEach(e => entradas.push({ ...e, season }));
    });
    entradas.sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

    if (!entradas.length) {
      return responder(200, { error: "sin_datos", mensaje: "No hay partidos en la base histórica para las temporadas pedidas todavía." });
    }

    // Paso 2: traer el marcador final de cada partido — en lotes chicos, uno a la vez,
    // para no acumular en memoria los docs completos (traen estadísticas de jugador,
    // pesan bastante) más de lo necesario. Se descarta el doc apenas se extrae el marcador.
    const gameIds = entradas.map(e => e.gameId);
    const docsPorId = await fetchEnLotes(store, gameIds, TAMANO_LOTE_FETCH);

    const partidos = [];
    let sinMarcador = 0;
    entradas.forEach(e => {
      const doc = docsPorId.get(e.gameId);
      const puntosHome = doc && doc.scores && doc.scores.home ? doc.scores.home.total : null;
      const puntosAway = doc && doc.scores && doc.scores.away ? doc.scores.away.total : null;
      if (puntosHome === null || puntosHome === undefined || puntosAway === null || puntosAway === undefined) { sinMarcador++; return; }
      partidos.push({ gameId: e.gameId, season: e.season, fecha: e.fecha, homeId: e.homeId, awayId: e.awayId, puntosHome, puntosAway });
    });

    // Paso 3: correr el motor secuencial (look-ahead-safe) sobre todos los partidos.
    const resultados = core.procesarEloYPuntosSecuencial(partidos);

    if (!resultados.length) {
      return responder(200, { error: "sin_resultados", mensaje: "Se encontraron partidos pero ninguno tenía marcador final utilizable.", entradas_totales: entradas.length, sin_marcador: sinMarcador });
    }

    // ---- Ajuste de sobredispersión de Puntos Totales (ver nota de cabecera) ----
    const totalesReales = resultados.map(r => r.total_real);
    const mediaTotales = totalesReales.reduce((a, b) => a + b, 0) / totalesReales.length;
    const varianzaTotales = totalesReales.reduce((a, v) => a + Math.pow(v - mediaTotales, 2), 0) / totalesReales.length;
    const dispersion = core.ajustarDispersion(mediaTotales, varianzaTotales);

    // ---- Métricas de Ganador ----
    let sumaLogLoss = 0, sumaBrier = 0, aciertos = 0;
    let sumaLogLossPit = 0, sumaBrierPit = 0, aciertosPit = 0;
    // ---- Métricas de Puntos Totales ----
    let sumaErrorAbs = 0, sumaErrorCuad = 0;
    let dentroP25P75 = 0, dentroP10P90 = 0;

    const porTemporada = {};

    resultados.forEach(r => {
      const y = r.home_gano ? 1 : 0;
      const pElo = Math.min(0.999, Math.max(0.001, r.prob_home_elo));
      sumaLogLoss += -(y * Math.log(pElo) + (1 - y) * Math.log(1 - pElo));
      sumaBrier += Math.pow(pElo - y, 2);
      if ((pElo > 0.5 ? 1 : 0) === y) aciertos++;

      const pPit = Math.min(0.999, Math.max(0.001, r.prob_home_pitagorica));
      sumaLogLossPit += -(y * Math.log(pPit) + (1 - y) * Math.log(1 - pPit));
      sumaBrierPit += Math.pow(pPit - y, 2);
      if ((pPit > 0.5 ? 1 : 0) === y) aciertosPit++;

      const errorTotal = r.total_real - r.total_esperado;
      sumaErrorAbs += Math.abs(errorTotal);
      sumaErrorCuad += errorTotal * errorTotal;

      const pmfFn = k => dispersion.tipo === "binomial_negativa" ? core.nbPMF(k, r.total_esperado, dispersion.r) : core.poissonPMFExacta(k, r.total_esperado);
      const maxK = Math.ceil(r.total_esperado * 3) + 20;
      const p25 = core.percentilDesdePMF(pmfFn, 0.25, maxK), p75 = core.percentilDesdePMF(pmfFn, 0.75, maxK);
      const p10 = core.percentilDesdePMF(pmfFn, 0.10, maxK), p90 = core.percentilDesdePMF(pmfFn, 0.90, maxK);
      if (r.total_real >= p25 && r.total_real <= p75) dentroP25P75++;
      if (r.total_real >= p10 && r.total_real <= p90) dentroP10P90++;

      if (!porTemporada[r.season]) porTemporada[r.season] = { n: 0, aciertos: 0, sumaLogLoss: 0, sumaErrorAbs: 0 };
      const pt = porTemporada[r.season];
      pt.n++; pt.aciertos += (pElo > 0.5 ? 1 : 0) === y ? 1 : 0; pt.sumaLogLoss += -(y * Math.log(pElo) + (1 - y) * Math.log(1 - pElo)); pt.sumaErrorAbs += Math.abs(errorTotal);
    });

    const n = resultados.length;
    const porTemporadaResumen = Object.keys(porTemporada).sort().map(season => {
      const pt = porTemporada[season];
      return {
        temporada: Number(season), partidos: pt.n,
        ganador_accuracy: Number((pt.aciertos / pt.n * 100).toFixed(1)),
        ganador_log_loss: Number((pt.sumaLogLoss / pt.n).toFixed(4)),
        totales_mae: Number((pt.sumaErrorAbs / pt.n).toFixed(2))
      };
    });

    const muestraDetalle = resultados.slice(-nMuestra).map(r => ({
      gameId: r.gameId, temporada: r.season, fecha: r.fecha,
      elo_home: r.elo_home_antes, elo_away: r.elo_away_antes,
      prob_home_elo_pct: Number((r.prob_home_elo * 100).toFixed(1)),
      home_gano: r.home_gano,
      puntos_home: r.puntos_home_real, puntos_away: r.puntos_away_real,
      total_esperado: Number(r.total_esperado.toFixed(1)), total_real: r.total_real
    }));

    return responder(200, {
      alcance: { temporadas_procesadas: temporadas, partidos_en_indice: entradas.length, partidos_sin_marcador: sinMarcador, partidos_evaluados: n },
      ganador: {
        modelo: "elo (fivethirtyeight, k=20, hfa=65, regresion 1/3 entre temporadas)",
        log_loss: Number((sumaLogLoss / n).toFixed(4)),
        brier_score: Number((sumaBrier / n).toFixed(4)),
        accuracy_pct: Number((aciertos / n * 100).toFixed(1)),
        referencia_contraste_pitagorica: {
          log_loss: Number((sumaLogLossPit / n).toFixed(4)),
          brier_score: Number((sumaBrierPit / n).toFixed(4)),
          accuracy_pct: Number((aciertosPit / n * 100).toFixed(1))
        },
        nota: "log_loss y brier mas bajos = mejor. accuracy > 50% supera una moneda; el local en la NFL gana historicamente ~57-58% de las veces segun la literatura publica, asi que un modelo sin nada de habilidad predictiva ya rondaria eso con 'siempre elegir local'."
      },
      puntos_totales: {
        modelo: "ataque/defensa multiplicativo + " + dispersion.tipo,
        dispersion: dispersion.tipo === "binomial_negativa" ? { tipo: "binomial_negativa", r_estimado: Number(dispersion.r.toFixed(2)), media_liga: Number(mediaTotales.toFixed(2)), varianza_liga: Number(varianzaTotales.toFixed(2)) } : { tipo: "poisson", media_liga: Number(mediaTotales.toFixed(2)), varianza_liga: Number(varianzaTotales.toFixed(2)) },
        mae: Number((sumaErrorAbs / n).toFixed(2)),
        rmse: Number(Math.sqrt(sumaErrorCuad / n).toFixed(2)),
        cobertura_50_pct: Number((dentroP25P75 / n * 100).toFixed(1)),
        cobertura_80_pct: Number((dentroP10P90 / n * 100).toFixed(1)),
        nota: "cobertura_50 deberia rondar 50% y cobertura_80 deberia rondar 80% si la distribucion esta bien calibrada -- muy por debajo = el modelo esta mas seguro de lo que deberia (percentiles muy angostos); muy por arriba = le sobra incertidumbre (percentiles muy anchos)."
      },
      por_temporada: porTemporadaResumen,
      muestra_ultimos_partidos: muestraDetalle
    });
  } catch (err) {
    return responder(502, { error: "error_inesperado", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 6).join(" | ") });
  }
};
