// Listado de partidos finalizados de una liga, desde una fecha, con el pronóstico de
// Faltas que hicimos y el resultado real — equipos, árbitro, línea justa/esperado, y
// faltas reales. Uso: ?leagueId=128&desde=2026-07-01

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveIndiceLiga, claveFixture } = require("./lib/partidos-comun");
const { claveLog } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  const desde = p.desde;
  if (!leagueId || !desde) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?leagueId=X&desde=YYYY-MM-DD" }) };

  const storePartidos = getStore("partidos-completos");
  const storeLog = getStore("log-predicciones");

  const indiceLiga = await storePartidos.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null) || [];
  const desdeMs = new Date(desde).getTime();
  const candidatos = indiceLiga.filter(e => new Date(e.fecha).getTime() >= desdeMs);

  const filas = await Promise.all(candidatos.map(async (e) => {
    const [registroLog, partidoCompleto] = await Promise.all([
      storeLog.get(claveLog("faltas", e.fixtureId), { type: "json" }).catch(() => null),
      storePartidos.get(claveFixture(e.fixtureId), { type: "json" }).catch(() => null)
    ]);
    if (!registroLog) return null; // sin predicción de Faltas guardada para este partido
    return {
      fixtureId: e.fixtureId,
      fecha: e.fecha,
      local: registroLog.homeName,
      visitante: registroLog.awayName,
      arbitro: partidoCompleto ? (partidoCompleto.fixture.referee || null) : null,
      faltasEsperadas: registroLog.prediccion ? registroLog.prediccion.expected_value : null,
      lineaJusta: registroLog.prediccion ? registroLog.prediccion.fair_line : null,
      faltasReales: registroLog.resultadoReal,
      ajusteArbitroAplicado: registroLog.prediccion ? (registroLog.prediccion.referee_adjustment !== null && registroLog.prediccion.referee_adjustment !== undefined) : null,
      detalleAjusteArbitro: registroLog.prediccion ? registroLog.prediccion.referee_adjustment : null
    };
  }));

  const filasValidas = filas.filter(Boolean).sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

  return {
    statusCode: 200,
    body: JSON.stringify({
      leagueId, desde,
      totalPartidosEnLaLiga: indiceLiga.length,
      candidatosDesdeLaFecha: candidatos.length,
      conPrediccionDeFaltas: filasValidas.length,
      partidos: filasValidas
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
