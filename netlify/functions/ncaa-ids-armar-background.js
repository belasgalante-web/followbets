// Tabla que une los ids de siempre (API paga) con los de ESPN para NCAA fútbol americano (Division I):
// equipos, partidos desde 2022 y planteles de la temporada vigente. Deja un informe en nfl-espn/informe-ncaa.
// Solo agrega, nunca cambia un id ya asignado. ?comparar=N compara N partidos dato por dato (3 pedidos cada uno).
const { connectLambda, getStore } = require("@netlify/blobs");
const T = require("./lib/nfl-espn");
const { pedirApi: apiDirecta, pedirEspn, tableroNcaa, temporadaVigente, ESPN_NCAA } = require("./lib/nfl-fuente");

const plano = n => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, "and").replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z]/g, "");
// La API paga corta a los 300 pedidos por minuto: de a uno cada 250 ms, y si igual corta, se espera.
let turno = Promise.resolve();
async function pedirApi(ruta, headers) {
  for (let i = 0; i < 4; i++) {
    const mio = turno; turno = mio.then(() => new Promise(r => setTimeout(r, 250))); await mio;
    const d = await apiDirecta(ruta, headers), e = d.errors && Object.values(d.errors);
    if (!e || !e.length) return d;
    if (!/minute|rate/i.test(e.join())) throw new Error(e.join());
    await new Promise(r => setTimeout(r, 20000));
  }
  throw new Error("API paga: demasiados pedidos");
}
async function enTandas(lista, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < lista.length) { const x = lista[i++]; await fn(x); } })); }
const lados = e => { const c = e.competitions[0].competitors, f = l => c.find(x => x.homeAway === l); return [f("home").team, f("away").team]; };

exports.handler = async function (event) {
  connectLambda(event);
  const q = event.queryStringParameters || {}, headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY }, store = getStore("nfl-espn");
  const inf = { inicio: new Date().toISOString(), temporadas: {}, dif: {}, iguales: 0, comparados: 0, errores: [] };
  const leer = k => store.get(k, { type: "json" }).catch(() => null);
  const anotar = (campo, a, b, donde) => { if (String(a ?? "") === String(b ?? "")) { inf.iguales++; return; } const d = inf.dif[campo] || (inf.dif[campo] = { n: 0, ej: [] }); d.n++; if (d.ej.length < 3) d.ej.push(`${donde}: ${a} | ${b}`); };
  try {
    const P = (!q.desde0 && await leer("ids-partidos-ncaa")) || {}, J = (!q.desde0 && await leer("ids-jugadores-ncaa")) || {}, E = (!q.desde0 && await leer("ids-equipos-ncaa")) || {};
    const div = {}; for (const [g, n] of [[80, "FBS"], [81, "FCS"]]) (function ver(c) { ((c.standings && c.standings.entries) || []).forEach(e => { div[e.team.id] = n; }); (c.children || []).forEach(ver); })(await pedirEspn(`https://site.api.espn.com/apis/v2/sports/football/college-football/standings?group=${g}&season=${temporadaVigente()}`));
    const temporadas = []; for (let t = 2022; t <= temporadaVigente(); t++) temporadas.push(t);
    const api = {}, espn = {};
    for (const t of temporadas) {
      api[t] = ((await pedirApi(`/games?league=2&season=${t}`, headers)).response || []).filter(g => /^F[BC]S/.test(g.game.stage) && g.teams.home.name && g.teams.away.name && g.teams.home.name !== "TBA");
      const sem = [...Array.from({ length: 16 }, (_, i) => `seasontype=2&week=${i + 1}`), "seasontype=3&week=1", "seasontype=3&week=999"], m = new Map();
      await enTandas(sem, 5, async s => (await tableroNcaa(`dates=${t}&${s}`)).filter(e => e.competitions && e.competitions[0] && (e.competitions[0].competitors || []).length === 2 && e.competitions[0].competitors.every(c => c.team)).forEach(e => m.set(e.id, { id: e.id, ts: Date.parse(e.date) / 1000, l: lados(e).map(x => ({ id: x.id, location: x.location, displayName: x.displayName, short: x.shortDisplayName })), tipo: e.season.type, ev: t === temporadaVigente() ? e : null })));
      espn[t] = [...m.values()].filter(e => e.l.every(x => Number(x.id) > 0));
    }
    // 1) Equipos: por nombre dentro del mismo cruce; después, por el rival ya conocido el mismo día.
    const votos = {}, lugar = {}, votar = (x, a, t) => { lugar[x.id] = x.location; const v = votos[x.id] || (votos[x.id] = {}), k = v[a.id] || (v[a.id] = { n: 0, nombre: a.name, ultima: 0 }); k.n++; k.ultima = Math.max(k.ultima, t); };
    const mismo = (x, a) => [x.location, x.displayName, x.short].some(n => plano(n) === plano(a.name));
    const cerca = (e, g, d = 1.6) => Math.abs(e.ts - g.game.date.timestamp) < d * 86400;
    for (let vuelta = 0; vuelta < 2; vuelta++) {
      const conocido = {}; Object.entries(votos).forEach(([x, v]) => { conocido[x] = Number(Object.entries(v).sort((a, b) => b[1].n - a[1].n)[0][0]); });
      for (const t of temporadas) for (const g of api[t]) {
        const h = g.teams.home, a = g.teams.away;
        for (const e of espn[t]) {
          if (!cerca(e, g)) continue;
          for (const [x, y] of [[e.l[0], e.l[1]], [e.l[1], e.l[0]]]) {
            const ok1 = mismo(x, h) || conocido[x.id] === h.id, ok2 = mismo(y, a) || conocido[y.id] === a.id;
            if (ok1 && ok2 && !vuelta) { votar(x, h, t); votar(y, a, t); }
            else if (vuelta && ok1 !== ok2 && Math.abs(e.ts - g.game.date.timestamp) < 6 * 3600) { if (ok1 && !conocido[y.id]) votar(y, a, t); if (ok2 && !conocido[x.id]) votar(x, h, t); }
          }
        }
      }
    }
    const usados = new Set(Object.values(E).map(x => x[0])); inf.dudas = [];
    Object.entries(votos).map(([x, v]) => { const o = Object.entries(v).sort((a, b) => b[1].ultima - a[1].ultima || b[1].n - a[1].n); return { x, id: Number(o[0][0]), k: o[0][1], otros: o.slice(1) }; }).sort((a, b) => (div[b.x] ? 1 : 0) - (div[a.x] ? 1 : 0) || b.k.n - a.k.n).forEach(c => {
      if (c.otros.length) inf.dudas.push(`${c.x}: ${c.k.nombre} ${c.id} x${c.k.n} / ${c.otros.map(o => `${o[1].nombre} ${o[0]} x${o[1].n}`).join(", ")}`);
      if (E[c.x]) return;
      if (usados.has(c.id)) { inf.dudas.push(`${c.x} -> ${c.k.nombre} ${c.id} ya usado`); return; }
      const otros = c.otros.filter(o => o[1].n > 3 && !usados.has(Number(o[0]))).map(o => Number(o[0]));
      E[c.x] = [c.id, lugar[c.x] || c.k.nombre, div[c.x] || "", otros]; usados.add(c.id); otros.forEach(o => usados.add(o));
      if (div[c.x] && plano(lugar[c.x]) !== plano(c.k.nombre)) (inf.nombres = inf.nombres || []).push(`${c.k.nombre} -> ${lugar[c.x]}`);
    });
    // 2) Partidos: los dos equipos y fecha cercana.
    const deApi = Object.fromEntries(Object.entries(E).flatMap(([x, a]) => [a[0], ...a[3]].map(i => [i, x]))), pares = [];
    for (const t of temporadas) {
      const libres = new Map(); espn[t].forEach(e => { const k = [e.l[0].id, e.l[1].id].sort().join("-"); (libres.get(k) || libres.set(k, []).get(k)).push(e); });
      const sin = []; let inv = 0;
      api[t].forEach(g => {
        const l = libres.get([deApi[g.teams.home.id], deApi[g.teams.away.id]].map(String).sort().join("-")) || [], i = l.map((e, k) => [Math.abs(e.ts - g.game.date.timestamp), k]).filter(x => x[0] < 6 * 86400).sort((a, b) => a[0] - b[0]).map(x => x[1])[0] ?? -1;
        if (i < 0) { sin.push(`${g.game.id} ${g.game.stage.slice(0, 3)} ${g.game.week} ${g.teams.home.id}:${g.teams.home.name}-${g.teams.away.id}:${g.teams.away.name} ${g.game.date.date} ${g.game.status.short}`); return; }
        const e = l.splice(i, 1)[0];
        if (!P[e.id]) P[e.id] = g.game.id;
        if (e.l[0].id !== deApi[g.teams.home.id]) inv++;
        pares.push({ e, g, t });
      });
      inf.temporadas[t] = { api: api[t].length, espn: espn[t].length, enlazados: api[t].length - sin.length, invertidos: inv, sinPar: sin.length, ej: sin.slice(0, 12) };
    }
    inf.equipos = { total: Object.keys(E).length, FBS: Object.values(E).filter(x => x[2] === "FBS").length, FCS: Object.values(E).filter(x => x[2] === "FCS").length, faltanDeD1: Object.keys(div).filter(x => !E[x]) };
    await store.setJSON("ids-equipos-ncaa", E); await store.setJSON("ids-partidos-ncaa", P);
    const ids = { ncaa: true, p: P, e: E, j: J };
    pares.filter(x => x.t === temporadaVigente()).forEach(({ e, g }) => {
      const x = T.partido(e.ev, ids); if (!x) { inf.errores.push(`${g.game.id} sin traducir`); return; }
      ["stage", "week"].forEach(k => anotar(`partido ${k}`, k === "week" && /^\d+$/.test(g.game.week) ? `Week ${g.game.week}` : g.game[k], x.game[k], g.game.id));
      anotar("partido hora", g.game.date.timestamp, x.game.date.timestamp, g.game.id); anotar("partido estado", g.game.status.short, x.game.status.short, g.game.id);
      ["home", "away"].forEach(l => { anotar("equipo id", g.teams[l].id, x.teams[l].id, g.game.id); if (!["NS", "CANC", "PST"].includes(g.game.status.short)) Object.keys(x.scores[l]).forEach(k => anotar(`marcador ${k}`, g.scores[l][k], x.scores[l][k], g.game.id)); });
    });
    // 3) Planteles.
    if (q.planteles) {
      const uJ = new Set(Object.values(J)); let sumados = 0, total = 0, sinNada = 0;
      await enTandas(Object.entries(E).filter(x => x[1][2]), 6, async ([x, [id]]) => {
        try {
          const [a, b] = await Promise.all([pedirApi(`/players?team=${id}&season=${temporadaVigente()}`, headers), pedirEspn(`${ESPN_NCAA}/teams/${x}/roster`)]);
          if (!(a.response || []).length) { sinNada++; return; }
          const pl = T.plantel(b, { ncaa: true });
          pl.forEach(y => { const e = y.id - T.BASE_JUGADOR_NCAA; total++; if (J[e]) return; let c = a.response.filter(z => plano(z.name) === plano(y.name)); if (c.length > 1) c = c.filter(z => z.number === y.number); if (c.length === 1 && !uJ.has(c[0].id)) { J[e] = c[0].id; uJ.add(c[0].id); sumados++; } });
        } catch (err) { inf.errores.push(`plantel ${x}: ${err.message}`); }
      });
      inf.planteles = { total, sumados, equiposSinPlantelApi: sinNada };
      await store.setJSON("ids-jugadores-ncaa", J);
    } else if (!(await leer("ids-jugadores-ncaa"))) await store.setJSON("ids-jugadores-ncaa", J);
    // 4) Comparación completa de una muestra repartida.
    const jugados = pares.filter(x => x.t === temporadaVigente() && ["FT", "AOT"].includes(x.g.game.status.short)), N = Number(q.comparar) || 0, paso = Math.max(1, Math.floor(jugados.length / (N || 1)));
    const muestra = N ? jugados.filter((_, i) => i % paso === 0).slice(0, N) : [], jug = { mismos: 0, otroId: 0, sinTabla: 0, ej: [] };
    await enTandas(muestra, 5, async ({ e, g }) => {
      try {
        const id = g.game.id, r = await Promise.all([pedirApi(`/games/events?id=${id}`, headers), pedirApi(`/games/statistics/teams?id=${id}`, headers), pedirApi(`/games/statistics/players?id=${id}`, headers), pedirEspn(`${ESPN_NCAA}/summary?event=${e.id}`)]);
        const [ev, eq, pl] = r.slice(0, 3).map(d => d.response || []), s = r[3], x = T.partido(e.ev, ids), ev2 = T.eventos(s, ids), eq2 = T.estadisticasEquipos(s, x, ids), pl2 = T.estadisticasJugadores(s, ids);
        inf.comparados++;
        anotar("eventos cantidad", ev.length, ev2.length, id);
        if (ev.length === ev2.length) ev.forEach((a, i) => { ["type", "minute", "quarter"].forEach(k => anotar(`evento ${k}`, a[k], ev2[i][k], id)); anotar("evento texto", String(a.comment || "").trim(), ev2[i].comment, id); anotar("evento equipo", a.team.id, ev2[i].team.id, id); anotar("evento marcador", `${a.score.home}-${a.score.away}`, `${ev2[i].score.home}-${ev2[i].score.away}`, id); });
        anotar("equipos con datos", eq.length, eq2.length, id);
        eq.forEach(a => { const b = eq2.find(z => z.team.id === a.team.id); if (b) Object.entries(a.statistics).forEach(([k, o]) => Object.entries(o || {}).forEach(([k2, v]) => anotar(`equipo ${k}.${k2}`, v, b.statistics[k] ? b.statistics[k][k2] : undefined, id))); });
        anotar("jugadores con datos", pl.length, pl2.length, id);
        pl.forEach(a => { const b = pl2.find(z => z.team.id === a.team.id); if (!b) return; a.groups.forEach(ga => { const gb = b.groups.find(z => z.name === ga.name); if (!gb) { if (ga.players.length) anotar(`grupo ${ga.name}`, ga.players.length, 0, id); return; }
          ga.players.forEach(m => { const c = gb.players.filter(z => plano(z.player.name) === plano(m.player.name)); if (c.length !== 1) { anotar("jugador sin par", m.player.name, c.length, `${id} ${ga.name}`); return; }
            if (c[0].player.id === m.player.id) jug.mismos++; else { jug[c[0].player.id >= T.BASE_JUGADOR_NCAA ? "sinTabla" : "otroId"]++; if (jug.ej.length < 8) jug.ej.push(`${m.player.name} ${m.player.id} | ${c[0].player.id}`); }
            m.statistics.forEach(k => { const w = c[0].statistics.find(z => z.name === k.name); if (w) anotar(`jugador ${ga.name}.${k.name}`, k.value, w.value, `${id} ${m.player.name}`); }); }); }); });
      } catch (err) { if (inf.errores.length < 20) inf.errores.push(`${g.game.id}: ${err.message}`); }
    });
    inf.jugadores = jug;
  } catch (x) { inf.error = x.stack; }
  inf.fin = new Date().toISOString();
  await store.setJSON("informe-ncaa", inf);
  return { statusCode: 200 };
};
