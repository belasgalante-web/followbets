// TEMPORAL (rama nfl-espn): muestras y comparación de fuentes. No publicar.
const API = "https://v1.american-football.api-sports.io", ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";
exports.handler = async function (event) {
  const p = event.queryStringParameters || {}, headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY };
  const j = async (u, h) => { const r = await fetch(u, { headers: h, signal: AbortSignal.timeout(9000) }); return r.ok ? r.json() : { http: r.status }; };
  const a = r => j(API + r, headers).then(d => d.response || d), e = r => j(r.startsWith("http") ? r : ESPN + r);
  const out = {};
  try {
    const sb = await e("/scoreboard?dates=20261224"), ev = sb.events[0];
    if (p.modo === "api") {
      const [g, evs, t, pl] = await Promise.all([a("/games?id=21737"), a("/games/events?id=21737"), a("/games/statistics/teams?id=21737"), a("/games/statistics/players?id=21737")]);
      Object.assign(out, { g, evs, t: t[0], pl: pl.map(x => ({ team: x.team, groups: x.groups.map(k => ({ name: k.name, n: k.players.length, uno: k.players[0] })) })) });
    } else if (p.modo === "espn") {
      const s = await e(`/summary?event=${ev.id}`);
      Object.assign(out, { claves: Object.keys(s), evento: { id: ev.id, date: ev.date, season: ev.season, week: ev.week }, comp: { ...s.header.competitions[0], competitors: s.header.competitions[0].competitors.map(c => ({ id: c.id, homeAway: c.homeAway, score: c.score, linescores: c.linescores, team: { id: c.team.id, abbreviation: c.team.abbreviation, displayName: c.team.displayName } })), broadcasts: 0 },
        teams: s.boxscore.teams[0].statistics.map(x => [x.name, x.label, x.displayValue]), players: s.boxscore.players.map(t => ({ t: t.team.id, cats: t.statistics.map(c => ({ name: c.name, keys: c.keys.join(), n: c.athletes.length, uno: [c.athletes[0] && c.athletes[0].athlete.id, c.athletes[0] && c.athletes[0].athlete.displayName, c.athletes[0] && c.athletes[0].stats] })) })),
        scoring: s.scoringPlays, sbStatus: ev.status, sbVenue: ev.competitions[0].venue });
    } else {
      const [st, pla, st2, ro, te, cal] = await Promise.all([a("/standings?league=1&season=2026"), a("/players?team=12&season=2026"), e("https://site.api.espn.com/apis/v2/sports/football/nfl/standings?level=3"), e("/teams/21/roster"), e("/teams?limit=40"), e("/teams/21/schedule")]);
      Object.assign(out, { st: st[0], stN: st.length, pla: pla.slice(0, 2), plaN: pla.length, st2: JSON.stringify(st2).slice(0, 3500), ro: { g: ro.athletes.map(x => [x.position, x.items.length]), uno: ro.athletes[0].items[0] }, te: te.sports[0].leagues[0].teams.map(t => `${t.team.id}:${t.team.displayName}`).join("|"), ids: st.map(x => `${x.team.id}:${x.team.name}`).join("|"), cal: JSON.stringify(cal.events[0]).slice(0, 1500), calN: cal.events.length });
    }
  } catch (x) { out.error = x.stack; }
  return { statusCode: 200, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: JSON.stringify(out) };
};
