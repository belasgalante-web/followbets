// TEMPORAL (rama nfl-espn): compara picks ya cargados con las dos fuentes. No publicar.
const { connectLambda, getStore } = require("@netlify/blobs");
const { pedirAmericano, pedirApi } = require("./lib/nfl-fuente");
const PISTAS = { "Passing Yards": [["Passing", "yards"]], "Rushing Yards": [["Rushing", "yards"]], "Receiving Yards": [["Receiving", "yards"]], Receptions: [["Receiving", "total receptions"]], "Passing Attempts": [["Passing", "comp att"]], "Rushing Attempts": [["Rushing", "total rushes"]], "Total Yards": [["Passing", "yards"], ["Rushing", "yards"], ["Receiving", "yards"]], "TD Anotados": [["Rushing", "rushing touch downs"], ["Receiving", "receiving touch downs"]] };
exports.handler = async function (event) {
  connectLambda(event);
  const headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY }, op = { name: "tipster-picks" };
  if (process.env.NETLIFY_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) { op.siteID = process.env.NETLIFY_SITE_ID; op.token = process.env.NETLIFY_BLOBS_TOKEN; }
  const store = getStore(op), { blobs } = await store.list();
  const picks = (await Promise.all(blobs.map(b => store.get(b.key, { type: "json" })))).filter(Boolean);
  const legs = picks.flatMap(p => (p.legs && p.legs.length ? p.legs : [p]).filter(l => l.deporte === "americano").map(l => ({ ...l, manual: p.resultadoManual || null })));
  const ids = [...new Set(legs.map(l => String(l.fixtureId).replace("americano-", "")))], datos = {}, out = { picks: picks.length, legs: legs.length, partidos: ids.length, porCategoria: {}, nfl: 0, noNfl: 0, dif: [], jugadores: [] };
  const jug = (d, id, tipo) => { let total = null; (d.response || []).forEach(t => t.groups.forEach(g => (PISTAS[tipo] || []).forEach(([n, k]) => { if (g.name !== n) return; const p = g.players.find(x => String(x.player.id) === String(id)); if (p) { const s = p.statistics.find(x => x.name === k); total = (total || 0) + (s ? parseFloat(String(s.value).split("/").pop()) || 0 : 0); } }))); return total; };
  for (const id of ids) {
    const conJug = legs.some(l => String(l.fixtureId).replace("americano-", "") === id && l.categoria === "jugador");
    const [a, e, ja, je] = await Promise.all([pedirApi(`/games?id=${id}`, headers), pedirAmericano(`/games?id=${id}`, headers), conJug ? pedirApi(`/games/statistics/players?id=${id}`, headers) : {}, conJug ? pedirAmericano(`/games/statistics/players?id=${id}`, headers) : {}]);
    datos[id] = { a: (a.response || [])[0], e: (e.response || [])[0], ja, je };
  }
  legs.forEach(l => {
    const d = datos[String(l.fixtureId).replace("americano-", "")], g = d.a || d.e;
    out.porCategoria[l.categoria || "linea"] = (out.porCategoria[l.categoria || "linea"] || 0) + 1;
    if (g && g.league.id === 1) out.nfl++; else out.noNfl++;
  });
  Object.entries(datos).forEach(([id, d]) => {
    const f = g => g ? JSON.stringify([g.game.id, g.game.status.short, g.game.date.timestamp, g.teams.home.id, g.teams.away.id, ...["home", "away"].flatMap(k => ["quarter_1", "quarter_2", "quarter_3", "quarter_4", "overtime", "total"].map(q => g.scores[k][q]))]) : null;
    if (f(d.a) !== f(d.e)) out.dif.push({ id, api: f(d.a), espn: f(d.e) });
  });
  legs.filter(l => l.categoria === "jugador").forEach(l => { const d = datos[String(l.fixtureId).replace("americano-", "")]; out.jugadores.push(`${l.fixtureId} ${l.jugadorNombre || l.jugador || l.label || ""} ${l.jugadorId} ${l.tipo}: api ${jug(d.ja, l.jugadorId, l.tipo)} | espn ${jug(d.je, l.jugadorId, l.tipo)}`); });
  const ij = await getStore("nfl-espn").get("ids-jugadores", { type: "json" }), rev = Object.fromEntries(Object.entries(ij).map(([e, a]) => [a, e]));
  out.enlace = await Promise.all([...new Set(legs.filter(l => l.categoria === "jugador").map(l => l.jugadorId))].map(async id => { const d = rev[id] && await (await fetch(`https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/athletes/${rev[id]}`)).json(); return `${id} -> ESPN ${rev[id]} ${d && d.athlete && d.athlete.displayName} (${d && d.athlete && d.athlete.team && d.athlete.team.displayName})`; }));
  return { statusCode: 200, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: JSON.stringify(out, null, 1) };
};
