// Predictor de Líneas NFL — mercado Puntos Totales, v1. Endpoint HTTP.
// El cálculo vive en lib/nfl-predictor-core.js (compartido con el backtest en
// nfl-predictor-backtest.js — misma fórmula, no una reimplementación aparte).
//
// Mismo motor de historial completo que nfl-predictor-ganador.js (ver ese archivo para el
// porqué de recorrer toda la liga y no solo los dos equipos de hoy) — factorizado en
// lib/nfl-predictor-core para no duplicarlo entre los dos endpoints.

const { getStore, connectLambda } = require("@netlify/blobs");
const { TEMPORADAS_OBJETIVO, claveNflIndiceTemporada, claveNflPartido } = require("./lib/nfl-historico");
const core = require("./lib/nfl-predictor-core");

const MODEL_VERSION = "nfl-totales-v1";
const TAMANO_LOTE_FETCH = 40;

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}

async function cargarHistorialCompleto(store, antesDe) {
  const indices = await Promise.all(TEMPORADAS_OBJETIVO.map(s => store.get(claveNflIndiceTemporada(s), { type: "json" }).catch(() => null)));
  let entradas = [];
  TEMPORADAS_OBJETIVO.forEach((season, i) => {
    (indices[i] || []).forEach(e => { if (new Date(e.fecha).getTime() < antesDe) entradas.push({ ...e, season }); });
  });
  entradas.sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

  const gameIds = entradas.map(e => e.gameId);
  const partidos = [];
  const totalesLiga = [];
  for (let i = 0; i < gameIds.length; i += TAMANO_LOTE_FETCH) {
    const lote = entradas.slice(i, i + TAMANO_LOTE_FETCH);
    const docs = await Promise.all(lote.map(e => store.get(claveNflPartido(e.gameId), { type: "json" }).catch(() => null)));
    lote.forEach((e, idx) => {
      const doc = docs[idx];
      const puntosHome = doc && doc.scores && doc.scores.home ? doc.scores.home.total : null;
      const puntosAway = doc && doc.scores && doc.scores.away ? doc.scores.away.total : null;
      if (puntosHome === null || puntosHome === undefined || puntosAway === null || puntosAway === undefined) return;
      partidos.push({ gameId: e.gameId, season: e.season, fecha: e.fecha, homeId: e.homeId, awayId: e.awayId, puntosHome, puntosAway });
      totalesLiga.push(puntosHome + puntosAway);
    });
  }
  return { partidos, totalesLiga };
}

exports.handler = async function (event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const { homeId, awayId, kickoff, fixtureId } = p;
  if (!homeId || !awayId || !kickoff) {
    return responder(400, { error: "Faltan parámetros: homeId, awayId, kickoff son obligatorios." });
  }
  const forzar = p.forzar === "1";
  const store = getStore("nfl-historico");
  const storePred = getStore("predicciones");
  const claveCache = fixtureId ? `nfl-totales:${fixtureId}:${MODEL_VERSION}` : null;

  if (claveCache && !forzar) {
    try {
      const cacheado = await storePred.get(claveCache, { type: "json" });
      if (cacheado) return responder(200, cacheado);
    } catch (e) { /* nada cacheado todavía, seguimos */ }
  }

  try {
    const kickoffTime = new Date(kickoff).getTime();
    const { partidos, totalesLiga } = await cargarHistorialCompleto(store, kickoffTime);
    if (partidos.length < 50) {
      return responder(200, {
        error: "insufficient_data", model_version: MODEL_VERSION,
        message: "Todavía no hay suficiente historial de la NFL antes de esta fecha para calcular Puntos Totales de forma confiable.",
        partidos_disponibles: partidos.length
      });
    }

    const estado = core.construirEstadoDesdeHistorial(partidos);
    const pred = core.predecirPartido(estado, homeId, awayId);

    // Sobredispersión de la liga hasta esta fecha (mismo criterio que el backtest:
    // varianza > media*1.05 -> Binomial Negativa; si no, Poisson). Look-ahead-safe: solo
    // usa los mismos partidos anteriores al kickoff que ya cargamos para el Elo.
    const mediaLiga = totalesLiga.reduce((a, b) => a + b, 0) / totalesLiga.length;
    const varianzaLiga = totalesLiga.reduce((a, v) => a + Math.pow(v - mediaLiga, 2), 0) / totalesLiga.length;
    const dispersion = core.ajustarDispersion(mediaLiga, varianzaLiga);

    const { lineaJusta, lineas } = core.calcularLineasDesdePMF(pred.total_esperado, dispersion);
    const pmfFn = k => dispersion.tipo === "binomial_negativa" ? core.nbPMF(k, pred.total_esperado, dispersion.r) : core.poissonPMFExacta(k, pred.total_esperado);
    const maxK = Math.ceil(pred.total_esperado * 3) + 30;
    const percentiles = {
      p10: core.percentilDesdePMF(pmfFn, 0.10, maxK), p25: core.percentilDesdePMF(pmfFn, 0.25, maxK),
      p50: core.percentilDesdePMF(pmfFn, 0.50, maxK), p75: core.percentilDesdePMF(pmfFn, 0.75, maxK),
      p90: core.percentilDesdePMF(pmfFn, 0.90, maxK)
    };

    const nMin = Math.min(pred.n_partidos_home, pred.n_partidos_away);
    const confianzaScore = Math.min(1, nMin / 12);
    const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

    const factores = [
      `Ataque/defensa multiplicativo — local anota ${pred.exp_home.toFixed(1)} esperados, visitante ${pred.exp_away.toFixed(1)}, total ${pred.total_esperado.toFixed(1)}.`,
      `${pred.n_partidos_home} partidos considerados del local, ${pred.n_partidos_away} del visitante.`,
      dispersion.tipo === "binomial_negativa"
        ? `Sobredispersión real detectada en el anotado de la NFL — se usó Binomial Negativa (r=${dispersion.r.toFixed(2)}) en vez de Poisson.`
        : "Sin sobredispersión detectable en el anotado hasta esta fecha — se usó Poisson.",
      "Validado con backtest histórico (rolling-origin): la cobertura de los percentiles de este modelo rondó los valores esperados (ver nfl-predictor-backtest.js) — el error absoluto típico (~10-11 puntos) refleja la variabilidad real del anotado de la NFL, no una falla de calibración."
    ];
    if (confianzaScore < 0.4) factores.push("Confianza reducida por poca muestra de alguno de los dos equipos todavía.");

    const resultado = {
      market: "totales", model: "ataque-defensa-" + dispersion.tipo, model_version: MODEL_VERSION,
      timestamp: new Date().toISOString(),
      expected_value: Number(pred.total_esperado.toFixed(1)),
      fair_line: lineaJusta, lines: lineas, percentiles,
      distribution_type: dispersion.tipo,
      confidence: { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
      features_used: {
        home_points_expected: Number(pred.exp_home.toFixed(2)), away_points_expected: Number(pred.exp_away.toFixed(2)),
        home_matches_used: pred.n_partidos_home, away_matches_used: pred.n_partidos_away,
        league_average_total: Number(mediaLiga.toFixed(2)), league_variance_total: Number(varianzaLiga.toFixed(2))
      },
      explanation: factores,
      look_ahead_safe: true
    };

    if (claveCache && !forzar) {
      try { await storePred.setJSON(claveCache, resultado); } catch (e) { /* si falla el cacheo, igual devolvemos el resultado */ }
    }
    return responder(200, resultado);
  } catch (err) {
    return responder(502, { error: "No se pudo calcular la predicción.", detalle: err.message });
  }
};
