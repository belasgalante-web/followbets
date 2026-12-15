// Chequeo de estado del snapshot de calibración — a diferencia de la función programada
// en sí (que "Run now" no muestra su respuesta), esta SÍ se puede abrir directo desde el
// navegador para ver en qué quedó la última corrida.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

exports.handler = async function (event) {
  connectLambda(event);
  try {
    const storeReportes = getStore("reportes");
    const progreso = await storeReportes.get("calibracion-snapshot-progreso", { type: "json" }).catch(() => null);
    const snapshot = await storeReportes.get("calibracion-snapshot-actual", { type: "json" }).catch(() => null);

    if (!progreso) {
      return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ estado: "Todavía no corrió ninguna vez." }) });
    }

    return conCharsetUTF8({
      statusCode: 200,
      body: JSON.stringify({
        estado: progreso.terminado ? "LISTO — el snapshot ya está guardado y disponible." : "Todavía no terminó — hace falta 'Run now' de nuevo.",
        terminado: progreso.terminado,
        procesados: progreso.procesados,
        snapshotActualizadoEn: snapshot ? snapshot.actualizado : null
      }, null, 2)
    });
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: err.message }) });
  }
};
