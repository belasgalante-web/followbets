// Diagnóstico: qué da API-Basketball (mismo proveedor y clave que fútbol, suscripción aparte) para
// las ligas que no son NBA/NCAA. Sin parámetros: plan, ligas y partidos del día. ?fecha=AAAA-MM-DD
// ?partido=ID: estadísticas de equipos de un partido. Gasta 2 o 3 pedidos del plan de básquet.
const BASE = "https://v1.basketball.api-sports.io";
const LIGAS = /euroleague|eurocup|acb|liga a\b|lnb|nbb|bsl|super ligi|lega a|a1|basket league|liga uruguaya|lub|fiba|world cup|americup|eurobasket|champions league/i;
const PAISES = ["Spain", "Argentina", "Turkey", "Greece", "Italy", "France", "Brazil", "Uruguay", "Europe", "World"];
exports.handler = async function (event) {
  const h = { "x-apisports-key": process.env.API_FOOTBALL_KEY }, p = event.queryStringParameters || {};
  const pedir = async r => (await fetch(BASE + r, { headers: h })).json();
  const salir = o => ({ statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(o) });
  if (p.catalogo) { const d = await pedir("/leagues"); return salir((d.response || []).filter(l => new RegExp(p.catalogo, "i").test(`${l.country.name} ${l.name}`)).map(l => `${l.id} ${l.country.name} · ${l.name} ${Math.max(...l.seasons.map(s => parseInt(s.season, 10)))}`)); }
  // ?buscar=lanus: equipos por nombre, con su id (un pedido).
  if (p.buscar) { const d = await pedir(`/teams?search=${encodeURIComponent(p.buscar)}`); return salir({ errores: d.errors, equipos: (d.response || []).map(t => `${t.id} ${t.name} ${t.country && t.country.name}`) }); }
  // ?liga=18&temporada=2025-2026: cuántos partidos de una temporada entera da el plan actual (un pedido).
  if (p.liga) {
    const d = await pedir(`/games?league=${Number(p.liga)}&season=${encodeURIComponent(p.temporada || "")}`), r = d.response || [], g = r[r.length - 1];
    return salir({ errores: d.errors, total: r.length, terminados: r.filter(x => ["FT", "AOT"].includes(x.status.short)).length, conCuartos: r.filter(x => x.scores.home.quarter_1 !== null).length,
      desde: r[0] && r[0].date, hasta: g && g.date, idMedio: r.length && r[Math.floor(r.length / 2)].id });
  }
  // ?h2h=333-339: todos los cruces entre dos equipos (un pedido).
  if (/^\d+-\d+$/.test(p.h2h || "")) {
    const d = await pedir(`/games?h2h=${p.h2h}`), r = d.response || [];
    return salir({ errores: d.errors, total: r.length, partidos: r.map(g => `${g.id} ${g.date.slice(0, 10)} ${g.league.name} ${g.league.season} ${g.status.short} ${g.scores.home.total}-${g.scores.away.total} C1 ${g.scores.home.quarter_1}`) });
  }
  // ?equipos=18&temporada=2026-2027: equipos de una liga y si la tabla está abierta (dos pedidos).
  if (p.equipos) {
    const q = `league=${Number(p.equipos)}&season=${encodeURIComponent(p.temporada || "")}`, [e, t] = await Promise.all([pedir(`/teams?${q}`), pedir(`/standings?${q}`)]);
    return salir({ errores: [e.errors, t.errors], equipos: (e.response || []).map(x => `${x.id} ${x.name}`), tabla: (t.response || []).flat().map(x => `${x.team.id} ${x.team.name} ${x.games && x.games.played}`) });
  }
  if (p.partido) return salir(await pedir(`/games/statistics/teams?id=${p.partido}`));
  const fecha = p.fecha || new Date().toISOString().slice(0, 10);
  const [estado, ligas, partidos] = await Promise.all([pedir("/status"), p.ligas ? pedir("/leagues") : null, pedir(`/games?date=${fecha}&timezone=America/Argentina/Buenos_Aires`)]);
  const L = ligas && (ligas.response || []).filter(l => PAISES.includes(l.country.name) && LIGAS.test(l.name)).map(l => `${l.country.name} · ${l.name} (${l.id}) ${l.seasons.map(s => s.season).slice(-2).join("/")}`);
  const G = (partidos.response || []).filter(g => PAISES.includes(g.country.name));
  return salir({ plan: estado.response && { suscripcion: estado.response.subscription, pedidos: estado.response.requests }, errores: partidos.errors, total: partidos.results,
    ligas: L, partidos: G.slice(0, 40).map(g => ({ id: g.id, liga: `${g.country.name} ${g.league.name}`, hora: g.time, est: g.status.short, l: g.teams.home.name, v: g.teams.away.name, sl: g.scores.home, sv: g.scores.away })) });
};
