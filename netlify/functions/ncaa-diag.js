// TEMPORAL (rama ncaa-espn). No publicar.
const { connectLambda, getStore } = require("@netlify/blobs");
const { pedirAmericano } = require("./lib/nfl-fuente");
exports.handler = async function (event) {
  connectLambda(event);
  const p = event.queryStringParameters || {}, headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY };
  let out;
  if (p.ruta) { const t = Date.now(), d = await pedirAmericano(p.ruta, headers), f = g => g.game ? `${g.league.id} ${g.game.id} ${g.game.week} ${g.game.date.date} ${g.game.date.time} ${g.teams.home.id}:${g.teams.home.name} ${g.scores.home.total}-${g.scores.away.total} ${g.teams.away.id}:${g.teams.away.name} ${g.game.status.short}` : g; out = JSON.stringify({ ms: Date.now() - t, n: (d.response || []).length, errors: d.errors, r: p.corto ? (d.response || []).map(f) : d.response }, null, p.corto ? 1 : 0).slice(0, Number(p.max) || 4000); }
  else out = JSON.stringify(await getStore("nfl-espn").get("informe-ncaa", { type: "json" }), null, 1).slice(0, 40000);
  return { statusCode: 200, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: out || "nada" };
};
