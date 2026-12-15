// Predictor de Líneas NFL — mercado Ganador (moneyline), v1. Endpoint HTTP.
// El cálculo vive en lib/nfl-predictor-core.js (compartido con el backtest en
// nfl-predictor-backtest.js — misma fórmula, no una reimplementación aparte).
//
// A diferencia de fútbol (donde el cálculo mira solo el historial de los DOS equipos del
// partido), Elo necesita la RED completa de resultados de la liga para tener sentido — el
// rating de un equipo depende de a quién le ganó/perdió, y qué rating tenía ESE rival en
// ESE momento. Por eso este endpoint recorre toda la historia disponible en "nfl-historico"
// antes del kickoff pedido, no solo los partidos de los dos equipos de hoy.
//
// Parámetros: homeId, awayId (ids de equipo tal como los devuelve la API, SIN el prefijo
// "americano-" que usa el frontend — ver nombreCortoAny/normalizarPartidoAmericano),
// kickoff (fecha ISO del partido a predecir), fixtureId (opcional, solo para el caché).

const { getStore, connectLambda } = require("@netlify/blobs");
const { TEMPORADAS_OBJETIVO, claveNflIndiceTemporada, claveNflPartido } = require("./lib/nfl-historico");
const core = require("./lib/nfl-predictor-core");

const MODEL_VERSION = "nfl-ganador-v1";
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
  for (let i = 0; i < gameIds.length; i += TAMANO_LOTE_FETCH) {
    const lote = entradas.slice(i, i + TAMANO_LOTE_FETCH);
    const docs = await Promise.all(lote.map(e => store.get(claveNflPartido(e.gameId), { type: "json" }).catch(() => null)));
    lote.forEach((e, idx) => {
      const doc = docs[idx];
      const puntosHome = doc && doc.scores && doc.scores.home ? doc.scores.home.total : null;
      const puntosAway = doc && doc.scores && doc.scores.away ? doc.scores.away.total : null;
      if (puntosHome === null || puntosHome === undefined || puntosAway === null || puntosAway === undefined) return;
      partidos.push({ gameId: e.gameId, season: e.season, fecha: e.fecha, homeId: e.homeId, awayId: e.awayId, puntosHome, puntosAway });
    });
  }
  return partidos;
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
  const claveCache = fixtureId ? `nfl-ganador:${fixtureId}:${MODEL_VERSION}` : null;

  if (claveCache && !forzar) {
    try {
      const cacheado = await storePred.get(claveCache, { type: "json" });
      if (cacheado) return responder(200, cacheado);
    } catch (e) { /* nada cacheado todavía, seguimos */ }
  }

  try {
    const kickoffTime = new Date(kickoff).getTime();
    const partidos = await cargarHistorialCompleto(store, kickoffTime);
    if (partidos.length < 50) {
      return responder(200, {
        error: "insufficient_data", model_version: MODEL_VERSION,
        message: "Todavía no hay suficiente historial de la NFL antes de esta fecha para calcular Elo de forma confiable.",
        partidos_disponibles: partidos.length
      });
    }

    const estado = core.construirEstadoDesdeHistorial(partidos);
    const pred = core.predecirPartido(estado, homeId, awayId);

    const probHomePct = Number((pred.prob_home_elo * 100).toFixed(1));
    const probAwayPct = Number((100 - probHomePct).toFixed(1));
    const masProbable = probHomePct >= probAwayPct ? "local" : "visitante";

    const nMin = Math.min(pred.n_partidos_home, pred.n_partidos_away);
    const confianzaScore = Math.min(1, nMin / 12);
    const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

    const factores = [
      `Elo antes de este partido — local ${pred.elo_home}, visitante ${pred.elo_away} (diferencia de ${pred.dif_elo} puntos incluyendo la ventaja de localía).`,
      `Sistema de FiveThirtyEight para NFL (nfl-elo-game): rating inicial 1505, K=20, ventaja de localía +65, con regresión de 1/3 hacia la media entre temporadas.`,
      `Contraste secundario (Pitagórica, exponente 2.37): ${(pred.prob_home_pitagorica * 100).toFixed(1)}% para el local — informativo, no se mezcló con el Elo.`,
      `${pred.n_partidos_home} partidos considerados del local, ${pred.n_partidos_away} del visitante, dentro del historial propio de la NFL (2022 en adelante).`,
      "Validado con backtest histórico (rolling-origin, nunca mirando resultados futuros) antes de habilitarse: ver nfl-predictor-backtest.js para los números de calibración."
    ];
    if (confianzaScore < 0.4) factores.push("Confianza reducida por poca muestra de alguno de los dos equipos todavía.");

    const resultado = {
      market: "ganador", model: "elo-fivethirtyeight-nfl", model_version: MODEL_VERSION,
      timestamp: new Date().toISOString(),
      probabilities: { local: probHomePct, visitante: probAwayPct },
      most_likely: masProbable,
      confidence: { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
      features_used: {
        elo_home: pred.elo_home, elo_away: pred.elo_away, dif_elo: pred.dif_elo,
        pitagorica_home_pct: Number((pred.prob_home_pitagorica * 100).toFixed(1)),
        home_matches_used: pred.n_partidos_home, away_matches_used: pred.n_partidos_away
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
