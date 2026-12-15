// Uso puntual, una sola vez: borra TODOS los jobs de los mercados que tenían el bug de
// nEfectivo faltante (corners, remates, tarjetas, faltas — las 12 ligas de cada uno),
// para que se recreen desde cero ahora que el bug está corregido. Solo borra el
// progreso/tracking — las predicciones que sí llegaron a guardarse (pocas) quedan
// intactas en log-predicciones y se reconocen solas al recrear el job.
// Uso: ?markets=corners,remates,tarjetas,faltas

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const markets = (p.markets || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!markets.length) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?markets=corners,remates,tarjetas,faltas" }) };

  const storeJobs = getStore("log-historico-jobs");
  const borrados = [];
  let cursor;
  do {
    const resultado = await storeJobs.list({ cursor });
    for (const b of resultado.blobs) {
      const mercadoDeLaClave = b.key.split(":")[0];
      if (markets.includes(mercadoDeLaClave)) {
        await storeJobs.delete(b.key);
        borrados.push(b.key);
      }
    }
    cursor = resultado.cursor;
  } while (cursor);

  return { statusCode: 200, body: JSON.stringify({ mensaje: `${borrados.length} jobs borrados para recrear.`, borrados }) };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
