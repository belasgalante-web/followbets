// Reinicia el cursor del reindex de partidos. Existe separada de partidos-reindex.js
// porque esa SÍ está programada (netlify.toml) — y hay sospecha fundada de que
// invocarla a mano por HTTP con ?forzar=1 no ejecuta nada en la práctica (posible
// restricción de la plataforma sobre funciones programadas). Esta función NO está
// programada, así que un pedido HTTP normal sí la ejecuta con certeza. Una vez que
// esto reinicia el cursor, la función programada (cada 2 minutos) retoma sola desde
// cero, sin que haga falta tocar nada más.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const store = getStore("partidos-completos");
  await store.setJSON("reindex:cursor", { procesados: 0, terminado: false });
  return { statusCode: 200, body: JSON.stringify({ mensaje: "Cursor de reindex reiniciado a cero. La función programada (cada 2 minutos) va a retomar sola." }) };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
