// Muestra qué pasó en la última corrida de la función de fondo del backtest grande —
// para diagnosticar sin depender de interpretar los números de duración de Netlify,
// que para funciones "background" no reflejan el trabajo real (solo la confirmación
// instantánea de que se recibió la invocación).

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const storeDiag = getStore("backtest-diagnostico");
  const ultimaResultado = await storeDiag.get("ultima-corrida", { type: "json" }).catch(() => null);
  const ultimaGoles = await storeDiag.get("ultima-corrida-goles", { type: "json" }).catch(() => null);
  const ultimaLogHistorico = await storeDiag.get("ultima-corrida-log-historico", { type: "json" }).catch(() => null);
  const ultimaLogDiario = await storeDiag.get("ultima-corrida-log-diario", { type: "json" }).catch(() => null);
  const ultimaRosterScanNFL = await storeDiag.get("ultima-corrida-nfl-roster-scan", { type: "json" }).catch(() => null);
  const ultimaReprocesarCategoriasNFL = await storeDiag.get("ultima-corrida-reprocesar-categorias-nfl", { type: "json" }).catch(() => null);
  const ultimaReprocesarEquipoJugadoresNFL = await storeDiag.get("ultima-corrida-reprocesar-equipojugadores-nfl", { type: "json" }).catch(() => null);
  return {
    statusCode: 200,
    body: JSON.stringify({
      resultado: ultimaResultado || { mensaje: "Todavía no hay ninguna corrida registrada." },
      goles: ultimaGoles || { mensaje: "Todavía no hay ninguna corrida registrada." },
      logHistorico: ultimaLogHistorico || { mensaje: "Todavía no hay ninguna corrida registrada." },
      logDiario: ultimaLogDiario || { mensaje: "Todavía no hay ninguna corrida registrada." },
      rosterScanNFL: ultimaRosterScanNFL || { mensaje: "Todavía no hay ninguna corrida registrada." },
      reprocesarCategoriasNFL: ultimaReprocesarCategoriasNFL || { mensaje: "Todavía no hay ninguna corrida registrada." },
      reprocesarEquipoJugadoresNFL: ultimaReprocesarEquipoJugadoresNFL || { mensaje: "Todavía no hay ninguna corrida registrada." }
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
