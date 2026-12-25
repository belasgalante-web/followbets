// TEMPORAL (rama ncaa-espn). No publicar.
const API = "https://v1.american-football.api-sports.io", ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/college-football";
exports.handler = async function (event) {
  const p = event.queryStringParameters || {}, headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY }, out = {};
  const j = async (u, h) => { const r = await fetch(u, { headers: h, signal: AbortSignal.timeout(9000) }); return r.ok ? r.json() : { http: r.status, u }; };
  const a = r => j(API + r, headers).then(d => d.response || d), e = r => j(r.startsWith("http") ? r : ESPN + r);
  try {
    out.cuota = await a("/status").then(x => x.requests);
    const seas = await Promise.all([2022, 2023, 2024, 2025, 2026].map(s => a(`/games?league=2&season=${s}`)));
    out.api = seas.map(l => { const c = {}, k = {}; (l.length ? l : []).forEach(g => { c[g.game.stage] = (c[g.game.stage] || 0) + 1; k[`${g.game.stage}|${g.game.week}`] = (k[`${g.game.stage}|${g.game.week}`] || 0) + 1; }); return { n: l.length, c, k: Object.keys(k).join(" ; "), eq: new Set((l.length ? l : []).flatMap(g => [g.teams.home.id, g.teams.away.id])).size, sinNombre: (l.length ? l : []).filter(g => !g.teams.home.name || !g.teams.away.name).length }; });
    const prox = seas[4].filter(g => g.game.date.timestamp * 1000 > Date.now()); out.prox = prox.map(g => `${g.game.id} ${g.game.date.date} ${g.game.week} ${g.teams.home.id}:${g.teams.home.name}-${g.teams.away.id}:${g.teams.away.name}`);
    const ult = seas[4].filter(g => g.game.status.short === "FT").slice(-1)[0]; out.ult = ult;
    out.st = (await a("/standings?league=2&season=2026")).slice(0, 2);
    const sb = await Promise.all(["&seasontype=2&week=1", "&seasontype=2&week=16", "&seasontype=3&week=1", "&seasontype=3&week=2", "&seasontype=3&week=999"].map(x => e(`/scoreboard?dates=2026&groups=90&limit=500${x}`)));
    out.sb = sb.map(d => ({ n: (d.events || []).length, http: d.http, uno: d.events && d.events[0] && [d.events[0].id, d.events[0].name, d.events[0].week, d.events[0].season, d.events[0].competitions[0].notes] }));
    out.cal = ((sb[0].leagues || [{}])[0].calendar || []).map(c => [c.label, c.value, (c.entries || []).map(x => `${x.value}:${x.label}`).join()]);
    const s80 = await e("https://site.api.espn.com/apis/v2/sports/football/college-football/standings?level=3&season=2026"), s81 = await e("https://site.api.espn.com/apis/v2/sports/football/college-football/standings?group=81&season=2026");
    out.stE = [s80, s81].map(s => ({ http: s.http, n: s.name, ch: (s.children || []).map(c => `${c.name}(${c.standings ? c.standings.entries.length : 0}) ${(c.children || []).map(x => `${x.name}:${x.standings ? x.standings.entries.length : 0}`).join("/")}`) }));
    const en = s80.children && (s80.children[0].standings || s80.children[0].children[0].standings).entries[0]; out.stats = en && en.stats.map(x => `${x.name}|${x.type}=${x.displayValue}`).join(" ");
    const sch = await e("/teams/52/schedule?season=2026&seasontype=2"); out.sch = { n: (sch.events || []).length, c: sch.events && JSON.stringify({ ...sch.events[0].competitions[0], competitors: sch.events[0].competitions[0].competitors.map(c => ({ ...c, team: c.team.displayName, leaders: 0 })), broadcasts: 0 }).slice(0, 1200) };
  } catch (x) { out.error = x.stack; }
  return { statusCode: 200, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: JSON.stringify(out) };
};
