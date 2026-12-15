// Diagnóstico puntual — solo cuenta cuántas claves existen con el prefijo
// "log:resultado:", paginando correctamente por todas las páginas, sin hacer ningún
// trabajo pesado por cada una. Sirve para confirmar si la paginación de .list() está
// devolviendo todo lo que debería, o se corta antes de tiempo.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

exports.handler = async function (event) {
  connectLambda(event);
  try {
    const storeLog = getStore("log-predicciones");
    let cursor;
    let total = 0;
    let paginas = 0;
    const tamanosPorPagina = [];
    do {
      const pagina = await storeLog.list({ prefix: "log:resultado:", cursor });
      tamanosPorPagina.push(pagina.blobs.length);
      total += pagina.blobs.length;
      paginas++;
      cursor = pagina.cursor;
    } while (cursor);

    return conCharsetUTF8({
      statusCode: 200,
      body: JSON.stringify({ totalClaves: total, cantidadPaginas: paginas, tamanosPorPagina }, null, 2)
    });
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: err.message, stack: err.stack }) });
  }
};
