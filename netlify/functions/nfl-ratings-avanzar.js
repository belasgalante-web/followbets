// Recorre la base histórica de NFL (store "nfl-historico") en orden CRONOLÓGICO —
// temporada por temporada, y dentro de cada temporada partido por partido por fecha —
// aplicando el Elo (netlify/functions/lib/nfl-elo.js) y guardando los ratings resultantes
// en un store propio ("nfl-elo"), separado del histórico: los ratings son una capa
// derivada, no el dato crudo, y así un recálculo (?reset=1) nunca toca los partidos guardados.
//
// Mismo mecanismo de cursor resumible que nfl-backfill.js — pensado para correr como cron
// una vez el backfill esté terminado, nunca antes: correrlo sobre una base incompleta daría
// ratings calculados con partidos de temporadas salteados a mitad de camino, que después
// habría que volver a rehacer desde cero igual.
//
// Guarda también, por partido, la probabilidad que el modelo le daba al local ANTES del
// resultado (historial:{gameId}) — sin eso no se puede hacer backtest después: no alcanza
// con el rating final, hace falta lo que el modelo "sabía" en cada momento.
//
// Las acciones manuales (?reset=1, ?estado=1) viven en nfl-ratings-admin.js, una función SIN
// cron — esta función tiene schedule en netlify.toml, y Netlify bloquea las llamadas
// manuales directas por URL a una función programada. Ver el comentario al principio de
// nfl-ratings-admin.js para el detalle completo.

const { getStore, connectLambda } = require("@netlify/blobs");
const { TEMPORADAS_OBJETIVO, claveNflPartido, claveNflIndiceTemporada } = require("./lib/nfl-historico");
const { ELO_INICIAL, aplicarPartido } = require("./lib/nfl-elo");

const TOPE_POR_CORRIDA = 40;

function claveEquipoRating(teamId) { return `equipo:${teamId}`; }
function claveHistorialElo(gameId) { return `historial:${gameId}`; }

async function obtenerRating(store, cacheEquipos, teamId) {
  if (cacheEquipos.has(teamId)) return cacheEquipos.get(teamId);
  const guardado = await store.get(claveEquipoRating(teamId), { type: "json" }).catch(() => null);
  const rating = guardado || { teamId, elo: ELO_INICIAL, partidos: 0 };
  cacheEquipos.set(teamId, rating);
  return rating;
}

exports.handler = async function (event) {
  connectLambda(event);
  const storeElo = getStore("nfl-elo");
  const storeHistorico = getStore("nfl-historico");

  try {
    let cursor = await storeElo.get("cursor", { type: "json" });
    if (!cursor) cursor = { temporadaIdx: 0, indice: 0, terminado: false };
    if (cursor.terminado && cursor.temporadaIdx < TEMPORADAS_OBJETIVO.length) {
      cursor.terminado = false; // se agregó una temporada nueva al objetivo desde la última vez
    }
    // Partidos nuevos en la última temporada (el backfill ahora los agrega cada hora): si el
    // índice de esa temporada creció desde que se terminó, se retoma justo después del
    // último partido ya procesado. El índice se recorre ordenado por fecha y los nuevos son
    // siempre posteriores, así que las posiciones ya procesadas no se mueven.
    if (cursor.terminado) {
      const ultimaIdx = TEMPORADAS_OBJETIVO.length - 1;
      let indiceUltima = await storeHistorico.get(claveNflIndiceTemporada(TEMPORADAS_OBJETIVO[ultimaIdx]), { type: "json" }).catch(() => null);
      indiceUltima = (indiceUltima || []).slice().sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
      let yaProcesados = cursor.procesadosUltima;
      if (yaProcesados === undefined || yaProcesados === null) {
        // Cursor de antes de este cambio: se busca el primer partido sin historial de Elo.
        yaProcesados = 0;
        for (const e of indiceUltima) {
          const h = await storeElo.get(claveHistorialElo(e.gameId), { type: "json" }).catch(() => null);
          if (!h) break;
          yaProcesados++;
        }
      }
      if (indiceUltima.length > yaProcesados) {
        cursor.temporadaIdx = ultimaIdx;
        cursor.indice = yaProcesados;
        cursor.terminado = false;
      }
    }
    if (cursor.terminado) {
      return responder(200, { mensaje: "Ratings NFL al día, no hay partidos nuevos para procesar." });
    }

    const cacheEquipos = new Map();
    let procesados = 0;
    let saltados = 0; // partidos sin score final válido (no debería pasar, pero no se asume)

    while (procesados < TOPE_POR_CORRIDA && !cursor.terminado) {
      const temporada = TEMPORADAS_OBJETIVO[cursor.temporadaIdx];
      let indiceTemporada = await storeHistorico.get(claveNflIndiceTemporada(temporada), { type: "json" }).catch(() => null);
      indiceTemporada = (indiceTemporada || []).slice().sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

      if (cursor.indice >= indiceTemporada.length) {
        if (cursor.temporadaIdx === TEMPORADAS_OBJETIVO.length - 1) cursor.procesadosUltima = indiceTemporada.length;
        cursor.temporadaIdx++;
        cursor.indice = 0;
        if (cursor.temporadaIdx >= TEMPORADAS_OBJETIVO.length) cursor.terminado = true;
        continue;
      }

      const entrada = indiceTemporada[cursor.indice];
      cursor.indice++;

      const partido = await storeHistorico.get(claveNflPartido(entrada.gameId), { type: "json" }).catch(() => null);
      const puntosHome = partido && partido.scores && partido.scores.home ? partido.scores.home.total : null;
      const puntosAway = partido && partido.scores && partido.scores.away ? partido.scores.away.total : null;
      if (puntosHome === null || puntosHome === undefined || puntosAway === null || puntosAway === undefined) {
        saltados++;
        procesados++;
        continue;
      }

      const homeId = entrada.homeId, awayId = entrada.awayId;
      const ratingHome = await obtenerRating(storeElo, cacheEquipos, homeId);
      const ratingAway = await obtenerRating(storeElo, cacheEquipos, awayId);

      const r = aplicarPartido({
        eloHomeAntes: ratingHome.elo, eloAwayAntes: ratingAway.elo,
        puntosHome, puntosAway
      });

      cacheEquipos.set(homeId, { teamId: homeId, elo: r.eloHomeDespues, partidos: ratingHome.partidos + 1 });
      cacheEquipos.set(awayId, { teamId: awayId, elo: r.eloAwayDespues, partidos: ratingAway.partidos + 1 });

      await storeElo.setJSON(claveHistorialElo(entrada.gameId), {
        gameId: entrada.gameId, fecha: entrada.fecha, season: temporada,
        homeId, awayId, puntosHome, puntosAway,
        eloHomeAntes: ratingHome.elo, eloAwayAntes: ratingAway.elo,
        probHomeAntes: r.probHomeAntes,
        eloHomeDespues: r.eloHomeDespues, eloAwayDespues: r.eloAwayDespues,
        resultadoHome: r.resultadoHome
      });

      procesados++;
    }

    await Promise.all([...cacheEquipos.values()].map(r => storeElo.setJSON(claveEquipoRating(r.teamId), r)));
    await storeElo.setJSON("cursor", cursor);

    return responder(200, {
      procesados, saltados,
      equiposActualizados: cacheEquipos.size,
      terminado: cursor.terminado,
      progreso: cursor.terminado ? "terminado" : `temporada ${TEMPORADAS_OBJETIVO[cursor.temporadaIdx]}, partido ${cursor.indice}`
    });
  } catch (err) {
    return responder(502, { error: "Falló el cálculo de ratings NFL.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
