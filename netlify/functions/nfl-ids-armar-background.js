// Arma la tabla que une los ids de siempre (API paga) con los de ESPN: partidos desde 2022 y jugadores.
// Empareja jugadores partido por partido (mismo equipo y rubro: por nombre; si cambia el apodo, por
// mismos números y mismo apellido). De paso compara todos los datos guardados contra ESPN y deja el
// informe en nfl-espn/informe. Es repetible: solo agrega, nunca cambia un id ya asignado.
const { connectLambda, getStore } = require("@netlify/blobs");
const T = require("./lib/nfl-espn");
const { pedirApi, pedirEspn, tablero, temporadaVigente, ESPN } = require("./lib/nfl-fuente");
const { claveNflPartido } = require("./lib/nfl-historico");

const clave = n => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").trim();
const pegado = n => clave(n).replace(/ /g, ""), apellido = n => clave(n).split(" ").pop();
async function enTandas(lista, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < lista.length) { const x = lista[i++]; await fn(x); } })); }

exports.handler = async function (event) {
  connectLambda(event);
  const headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY }, store = getStore("nfl-espn"), hist = getStore("nfl-historico");
  const inf = { inicio: new Date().toISOString(), temporadas: {}, dif: {}, comparados: 0, iguales: 0, errores: [] };
  const anotarDif = (campo, api, espn, donde) => {
    if (String(api ?? "") === String(espn ?? "")) { inf.iguales++; return; }
    const d = inf.dif[campo] || (inf.dif[campo] = { n: 0, ej: [] }); d.n++; if (d.ej.length < 4) d.ej.push(`${donde}: ${api} | ${espn}`);
  };
  try {
    const p = (await store.get("ids-partidos", { type: "json" }).catch(() => null)) || {}, j = (await store.get("ids-jugadores", { type: "json" }).catch(() => null)) || {};
    const pares = [];
    for (let t = 2022; t <= temporadaVigente(); t++) {
      const [api, ...ev] = await Promise.all([pedirApi(`/games?league=1&season=${t}`, headers), ...[`${t}0725-${t}0930`, `${t}1001-${t}1115`, `${t}1116-${t}1231`, `${t + 1}0101-${t + 1}0228`].map(f => tablero(`dates=${f}`))]);
      const espn = [...new Map(ev.flat().map(e => T.partido(e, {})).filter(Boolean).map(g => [g.game.id, g])).values()].filter(g => Number(g.league.season) === t), libres = new Set(espn), faltan = [];
      let invertidos = 0;
      (api.response || []).forEach(g => {
        const cand = [...libres].filter(e => Math.abs(e.game.date.timestamp - g.game.date.timestamp) < 5 * 86400 && [e.teams.home.id, e.teams.away.id].includes(g.teams.home.id) && [e.teams.home.id, e.teams.away.id].includes(g.teams.away.id));
        const e = cand[0];
        if (!e) { faltan.push(`${g.game.id} ${g.game.stage} ${g.game.week} ${g.teams.home.name}-${g.teams.away.name} ${g.game.date.date} ${g.game.status.short}`); return; }
        libres.delete(e);
        const inv = e.teams.home.id !== g.teams.home.id; if (inv) invertidos++;
        if (!p[e.game.id]) p[e.game.id] = g.game.id;
        pares.push({ e, g, t });
        ["stage", "week"].forEach(k => anotarDif(`partido ${k}`, g.game[k], e.game[k], g.game.id));
        anotarDif("partido hora", g.game.date.timestamp, e.game.date.timestamp, g.game.id);
        anotarDif("partido estado", g.game.status.short, e.game.status.short, g.game.id);
        if (!inv) ["home", "away"].forEach(l => Object.keys(e.scores[l]).forEach(k => anotarDif(`marcador ${k}`, g.scores[l][k], e.scores[l][k], g.game.id)));
      });
      inf.temporadas[t] = { api: (api.response || []).length, espn: espn.length, invertidos, sinPar: faltan, soloEspn: [...libres].map(e => `${e.game.id} ${e.game.stage} ${e.game.week} ${e.teams.home.name}-${e.teams.away.name} ${e.game.status.short}`) };
    }
    await store.setJSON("ids-partidos", p);

    const votos = {}, nombres = {}; // votos[espn][api] = {nombre, numeros}
    const votar = (e, a, tipo) => { const v = votos[e] || (votos[e] = {}); const x = v[a] || (v[a] = { nombre: 0, apellido: 0, numeros: 0 }); x[tipo]++; };
    const jugados = pares.filter(x => ["FT", "AOT"].includes(x.g.game.status.short) && x.g.game.stage !== "Pre Season");
    await enTandas(jugados, 10, async ({ e, g }) => {
      try {
        const [doc, s] = await Promise.all([hist.get(claveNflPartido(g.game.id), { type: "json" }), pedirEspn(`${ESPN}/summary?event=${e.game.id}`)]);
        if (!doc) { inf.sinGuardar = (inf.sinGuardar || 0) + 1; return; }
        inf.comparados++;
        const eq = T.estadisticasEquipos(s, e), jug = T.estadisticasJugadores(s, {}), evs = T.eventos(s);
        anotarDif("eventos cantidad", doc.eventos.length, evs.length, g.game.id);
        if (doc.eventos.length === evs.length) doc.eventos.forEach((x, i) => { ["type", "minute", "quarter"].forEach(k => anotarDif(`evento ${k}`, x[k], evs[i][k], g.game.id)); anotarDif("evento texto", String(x.comment || "").trim(), evs[i].comment, g.game.id); });
        doc.estadisticasEquipos.forEach(a => {
          const b = eq.find(x => x.team.id === a.team.id); if (!b) { anotarDif("equipo sin datos", "si", "no", g.game.id); return; }
          Object.entries(a.statistics).forEach(([k, o]) => Object.entries(o || {}).forEach(([k2, v]) => anotarDif(`equipo ${k}.${k2}`, v, b.statistics[k] ? b.statistics[k][k2] : undefined, g.game.id)));
        });
        if (!doc.estadisticasJugadores.length && jug.length) inf.jugadoresSoloEspn = (inf.jugadoresSoloEspn || 0) + 1;
        doc.estadisticasJugadores.forEach(a => {
          const b = jug.find(x => x.team.id === a.team.id); if (!b) { anotarDif("jugadores sin datos", "si", "no", g.game.id); return; }
          a.groups.forEach(ga => {
            const gb = b.groups.find(x => x.name === ga.name); if (!gb) { if (ga.players.length) anotarDif(`grupo ${ga.name}`, ga.players.length, 0, g.game.id); return; }
            const A = new Set(ga.players), B = new Set(gb.players);
            const firma = x => ["total rushes", "comp att", "yards", "total receptions", "targets", "tackles", "unassisted tackles", "sacks", "total", "average"].map(n => (x.statistics.find(k => k.name === n) || {}).value).join();
            const unir = (x, y, tipo) => { A.delete(x); B.delete(y); votar(y.player.id - T.BASE_JUGADOR, x.player.id, tipo); nombres[x.player.id] = x.player.name; nombres[`e${y.player.id - T.BASE_JUGADOR}`] = y.player.name;
              x.statistics.forEach(k => { const w = y.statistics.find(z => z.name === k.name); if (w) anotarDif(`jugador ${ga.name}.${k.name}`, k.value, w.value, `${g.game.id} ${x.player.name}`); else { inf.campos = inf.campos || {}; const c = `${ga.name}.${k.name}`; inf.campos[c] = (inf.campos[c] || 0) + (k.value && k.value !== "0" ? 1 : 0); } }); };
            [...A].forEach(x => { const y = [...B].filter(z => pegado(z.player.name) === pegado(x.player.name)); if (y.length === 1 && x.player.id) unir(x, y[0], "nombre"); });
            [...A].forEach(x => { const y = [...B].filter(z => apellido(z.player.name) === apellido(x.player.name)); if (y.length === 1 && x.player.id && [...A].filter(z => apellido(z.player.name) === apellido(x.player.name)).length === 1) unir(x, y[0], "apellido"); });
            [...A].forEach(x => { const f = firma(x), y = [...B].filter(z => firma(z) === f); if (y.length === 1 && x.player.id && [...A].filter(z => firma(z) === f).length === 1) unir(x, y[0], "numeros"); });
            if (A.size || B.size) anotarDif("jugadores sin par", [...A].map(x => x.player.name).join("/"), [...B].map(x => x.player.name).join("/"), `${g.game.id} ${ga.name}`);
          });
        });
      } catch (x) { if (inf.errores.length < 20) inf.errores.push(`${g.game.id}: ${x.message}`); inf.fallos = (inf.fallos || 0) + 1; }
    });
    // Un jugador de ESPN toma el id con más votos; un id de siempre no puede quedar en dos jugadores.
    const cands = Object.entries(votos).flatMap(([e, v]) => Object.entries(v).map(([a, x]) => ({ e, a: Number(a), f: x.nombre * 3 + x.apellido * 2 + x.numeros, x }))).filter(c => c.x.nombre || c.x.apellido || c.x.numeros >= 3).sort((a, b) => b.f - a.f);
    const usados = new Set(Object.values(j)); inf.apodos = []; inf.conflictos = [];
    cands.forEach(c => {
      if (j[c.e] === c.a) return;
      if (j[c.e] || usados.has(c.a)) { inf.conflictos.push(`${nombres[`e${c.e}`]} ${c.e} -> ${nombres[c.a]} ${c.a} (${JSON.stringify(c.x)}) ya ${j[c.e] || "usado"}`); return; }
      j[c.e] = c.a; usados.add(c.a);
      if (!c.x.nombre) inf.apodos.push(`${nombres[`e${c.e}`]} = ${nombres[c.a]} (${JSON.stringify(c.x)})`);
    });
    inf.jugadoresPorPartidos = Object.keys(j).length; inf.sinIdDeSiempre = Object.keys(votos).filter(e => !j[e]).length;
    // Plantel actual: los que todavía no sumaron estadísticas.
    let sumados = 0, plantelTotal = 0;
    await enTandas(Object.entries(T.EQUIPOS), 4, async ([espn, [id]]) => {
      try {
        const [a, b] = await Promise.all([pedirApi(`/players?team=${id}&season=${temporadaVigente()}`, headers), pedirEspn(`${ESPN}/teams/${espn}/roster`)]);
        T.plantel(b, {}).forEach(y => { const e = y.id - T.BASE_JUGADOR; plantelTotal++; if (j[e]) return; const x = (a.response || []).filter(z => pegado(z.name) === pegado(y.name)); if (x.length === 1 && !usados.has(x[0].id)) { j[e] = x[0].id; usados.add(x[0].id); sumados++; } });
      } catch (x) { inf.errores.push(`plantel ${espn}: ${x.message}`); }
    });
    inf.plantel = { total: plantelTotal, sumados };
    if (inf.fallos > 30) throw new Error("demasiados partidos sin leer: no se guardan los jugadores");
    await store.setJSON("ids-jugadores", j);
    for (let t = 2022; t <= temporadaVigente(); t++) await store.delete(`cal2:${t}`);
    inf.total = Object.keys(j).length;
  } catch (x) { inf.error = x.stack; }
  inf.fin = new Date().toISOString();
  await store.setJSON("informe", inf);
  return { statusCode: 200 };
};
