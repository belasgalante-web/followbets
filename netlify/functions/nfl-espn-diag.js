// TEMPORAL (rama nfl-espn): informe y pruebas sueltas. No publicar.
const { connectLambda, getStore } = require("@netlify/blobs");
const { pedirAmericano } = require("./lib/nfl-fuente");
exports.handler = async function (event) {
  connectLambda(event);
  const p = event.queryStringParameters || {}, headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY };
  let out;
  if (p.ruta) { const t = Date.now(), d = await pedirAmericano(p.ruta, headers); out = JSON.stringify({ ms: Date.now() - t, n: (d.response || []).length, d }).slice(0, Number(p.max) || 4000); }
  else { const i = await getStore("nfl-espn").get("informe", { type: "json" }).catch(() => null); const v = p.k ? i && i[p.k] : i; out = JSON.stringify(p.c ? Object.fromEntries(Object.entries(v || {}).filter(([k]) => k.includes(p.c))) : v, null, 1).slice(0, 40000); }
  return { statusCode: 200, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: out || "nada" };
};
