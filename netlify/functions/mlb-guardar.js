// Función programada (cada hora, solo en la app publicada): suma al historial de MLB los partidos que
// terminaron, abra alguien la app o no. Si estuvo parada, se pone al día sola (ver guardarNuevos).
// Avance: mlb?action=estado
const { connectLambda, getStore } = require("@netlify/blobs");
const { sumarDias } = require("./lib/nba-comun");
const M = require("./lib/mlb-comun");
const { diaEspn } = require("./mlb").interno;

exports.handler = async function (event) {
  connectLambda(event);
  const store = getStore("mlb");
  // "Hoy" del este de EE. UU. (UTC-5 alcanza): los partidos de la tarde entran el mismo día.
  const hoy = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
  try {
    const r = await M.guardarNuevos({ leer: () => store.get("nuevos", { type: "json" }), guardar: g => store.setJSON("nuevos", g), dia: diaEspn }, hoy, sumarDias);
    console.log("mlb-guardar", JSON.stringify(r));
    return { statusCode: 200, body: JSON.stringify(r) };
  } catch (e) { console.error("mlb-guardar", e.message); return { statusCode: 500, body: e.message }; }
};
