// Uso puntual, una sola vez: borra los jobs de backfill que quedaron con progreso pero
// 0 guardados reales (el bug de la clave de API faltante), para que se puedan recrear
// desde cero con predictor-log-historico-iniciar-todos. Solo borra si guardados===0
// (nunca toca un job que sí tenga datos reales guardados).

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const storeJobs = getStore("log-historico-jobs");

  const borrados = [];
  let cursor;
  do {
    const resultado = await storeJobs.list({ cursor });
    for (const b of resultado.blobs) {
      const job = await storeJobs.get(b.key, { type: "json" }).catch(() => null);
      if (job && !job.terminado && job.guardados === 0 && job.yaExistian === 0 && job.cursor > 0) {
        await storeJobs.delete(b.key);
        borrados.push(b.key);
      }
    }
    cursor = resultado.cursor;
  } while (cursor);

  return {
    statusCode: 200,
    body: JSON.stringify({ mensaje: `${borrados.length} jobs sin guardados reales, borrados para recrear.`, borrados })
  };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
