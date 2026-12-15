// Diagnóstico — muestra el ranking de Elo de TODOS los equipos de una liga en un
// momento puntual, para confirmar si un 1500/1500 en un partido es un cálculo real
// (dos equipos genuinamente parejos) o el síntoma de que algo no está procesando bien
// el historial.

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveIndiceLiga } = require("./lib/partidos-comun");
const { calcularRatings, ELO_INICIAL } = require("./lib/predictor-elo-core");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  if (!p.leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro leagueId." }) };

  const kickoffTime = p.fecha ? new Date(p.fecha).getTime() : Date.now();
  const store = getStore("partidos-completos");
  const indice = await store.get(claveIndiceLiga(p.leagueId), { type: "json" }).catch(() => null) || [];

  const conEquipos = indice.filter(e => e.homeId !== undefined && e.awayId !== undefined);
  const partidosAntes = indice
    .filter(e => new Date(e.fecha).getTime() < kickoffTime && e.homeId !== undefined && e.awayId !== undefined)
    .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

  const ratings = calcularRatings(partidosAntes);
  const ranking = [...ratings.entries()]
    .map(([teamId, rating]) => ({ teamId, rating: Number(rating.toFixed(1)) }))
    .sort((a, b) => b.rating - a.rating);

  const enExactamenteInicial = ranking.filter(r => r.rating === ELO_INICIAL);

  // Prueba específica del punto que se arregló: llamamos calcularEloParaPartido con los
  // IDs como TEXTO (igual que llegan desde la URL real de una predicción), para
  // confirmar contra el servidor desplegado — no solo en el cálculo general de arriba,
  // que nunca estuvo roto.
  let pruebaConTexto = null;
  if (p.homeId && p.awayId) {
    const { calcularEloParaPartido } = require("./lib/predictor-elo-core");
    pruebaConTexto = await calcularEloParaPartido(store, p.leagueId, String(p.homeId), String(p.awayId), kickoffTime);
  }

  return {
    statusCode: 200,
    body: JSON.stringify({
      league_id: p.leagueId,
      total_entradas_indice: indice.length,
      con_homeId_awayId: conEquipos.length,
      partidos_usados_antes_de_la_fecha: partidosAntes.length,
      equipos_con_rating: ranking.length,
      equipos_en_valor_inicial_exacto: enExactamenteInicial.length,
      prueba_calcularEloParaPartido_con_texto: pruebaConTexto,
      ranking_completo: ranking
    }, null, 2)
  };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message, stack: err.stack }) });
  }
};
