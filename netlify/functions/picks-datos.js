// La app lee de acá los datos de los partidos de los picks de tipsters (26/12/2026, pedido de Daniel):
// los guarda picks-datos-vivo cada 2 minutos mientras hay partidos en juego (ver lib/picks-datos-comun.js),
// así todos los usuarios ven lo mismo y nadie consulta la API por su cuenta.
// POST {claves: ["fut:123", "am:456", "nba:basquet-789"], fechasAm: {"456": "2026-12-26"}, mitades: ["123"]} → {datos: {clave: d}}
// (mitades: partidos de fútbol que necesitan estadísticas por tiempo, solo si hay que pedirlos)
// Si alguna clave todavía no está guardada (un pick recién cargado de un partido ya empezado), la pide
// una vez y la guarda para los demás.
const { connectLambda } = require("@netlify/blobs");
const { store, pedirClaves, guardar } = require("./lib/picks-datos-comun");

const respond = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" }, body: JSON.stringify(obj) });

exports.handler = async function (event) {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  try { connectLambda(event); } catch (e) {}
  let body = {};
  try { body = JSON.parse(event.body || "{}"); } catch (e) { return respond(400, { error: "Pedido inválido." }); }
  const claves = [...new Set((body.claves || []).filter(k => /^(fute?|am|nba):[\w-]{1,40}$/.test(k)))].slice(0, 600);
  const st = store();
  const datos = {}, faltan = [];
  await Promise.all(claves.map(async k => {
    const v = await st.get(k, { type: "json" }).catch(() => null);
    if (v) datos[k] = v.d; else faltan.push(k);
  }));
  if (faltan.length) {
    const nuevos = await pedirClaves(faltan.slice(0, 60), body.fechasAm || {}, (body.mitades || []).slice(0, 30));
    await guardar(st, nuevos).catch(() => {});
    Object.entries(nuevos).forEach(([k, v]) => { datos[k] = v.d; });
  }
  return respond(200, { datos });
};
