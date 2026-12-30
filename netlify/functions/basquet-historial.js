// Función programada (cada 10 minutos): junta de a poco el historial de las ligas de básquet que usan
// el plan gratis de API-Basketball. Ver lib/basquet-historial-comun.js. Avance: basquet-ligas?action=estado
const { connectLambda, getStore } = require("@netlify/blobs");
const { hoyArgentina, sumarDias } = require("./lib/nba-comun");
const { leer, guardar, pedirApi, apiDelDia, calendario, archivar, recientes } = require("./basquet-ligas").interno;
const { avanzar } = require("./lib/basquet-historial-comun");

exports.handler = async function (event) {
  connectLambda(event);
  const hoy = hoyArgentina();
  const d = {
    leer, guardar, pedirApi, calendario, archivar, recientes,
    claves: async prefix => (await getStore("basquet-ligas").list({ prefix })).blobs.map(b => b.key),
    dias: async () => { const l = []; for (const n of [-1, 0, 1]) l.push(...await apiDelDia(sumarDias(hoy, n))); return l; }
  };
  try {
    const r = await avanzar(d, new Date().toISOString().slice(0, 10));
    console.log("basquet-historial", JSON.stringify(r));
    return { statusCode: 200, body: JSON.stringify(r) };
  } catch (e) { console.error("basquet-historial", e.message); return { statusCode: 500, body: e.message }; }
};
