// Función programada (cada hora, solo en la app publicada): suma al historial de tenis los partidos que
// terminaron, abra alguien la app o no. Si estuvo parada, se pone al día sola. Avance: tenis?action=estado
const { connectLambda, getStore } = require("@netlify/blobs");
const { sumarDias } = require("./lib/nba-comun");
const T = require("./lib/tenis-comun");
const { rango } = require("./tenis").interno;

exports.handler = async function (event) {
  connectLambda(event);
  const s = getStore("tenis");
  try {
    const r = await T.avanzar({
      hay: async () => (await s.list({ prefix: "a:" })).blobs.map(b => b.key.slice(2)), leer: a => s.get(`a:${a}`, { type: "json" }), guardar: (a, g) => s.setJSON(`a:${a}`, g), rango
    }, new Date().toISOString().slice(0, 10), sumarDias, Number((event.queryStringParameters || {}).anio) || null);
    console.log("tenis-guardar", JSON.stringify(r));
    return { statusCode: 200, body: JSON.stringify(r) };
  } catch (e) { console.error("tenis-guardar", e.message); return { statusCode: 500, body: e.message }; }
};
