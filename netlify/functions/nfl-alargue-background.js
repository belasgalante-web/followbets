// TEMPORAL (rama nfl-alargue, no publicar): suma al historial los partidos terminados que faltan (los de
// alargue, que la API paga mandaba sin estado) y recalcula el Elo entero en orden. ?cargar=1 escribe; sin eso, ensayo.
const { connectLambda, getStore } = require("@netlify/blobs");
const H = require("./lib/nfl-historico");
const { pedirAmericano } = require("./lib/nfl-fuente");
const { ELO_INICIAL, aplicarPartido } = require("./lib/nfl-elo");
exports.handler = async function (event) {
  connectLambda(event);
  const cargar = (event.queryStringParameters || {}).cargar === "1", store = getStore("nfl-historico"), elo = getStore("nfl-elo"), diag = getStore("nfl-espn");
  const inf = { inicio: new Date().toISOString(), cargar, faltan: {}, errores: [] };
  const leer = k => store.get(k, { type: "json" }), indices = async () => Promise.all(H.TEMPORADAS_OBJETIVO.map(t => leer(H.claveNflIndiceTemporada(t))));
  try {
    const cur = await leer("backfill-nfl:cursor"), min = Math.round((Date.now() - (cur.ultimoMantenimiento || 0)) / 60000);
    inf.cursor = { terminado: cur.terminado, minutos: min };
    const antes = await indices(); inf.antes = antes.map(l => l.length);
    const nuevos = [];
    for (let i = 0; i < antes.length; i++) {
      const t = H.TEMPORADAS_OBJETIVO[i], r = await pedirAmericano(`/games?league=1&season=${t}`, {}), ya = new Set(antes[i].map(e => e.gameId));
      if (r.errors.length) throw new Error(r.errors[0]);
      const f = r.response.filter(g => H.STATUS_FINALIZADOS_AMERICANO.includes(g.game.status.short) && H.ETAPAS_OBJETIVO.includes(g.game.stage) && !ya.has(g.game.id));
      inf.faltan[t] = f.map(g => `${g.game.id} ${g.game.week} ${g.teams.home.name} ${g.scores.home.total}-${g.scores.away.total} ${g.teams.away.name} ${g.game.status.short}`);
      nuevos.push(...f);
    }
    nuevos.sort((a, b) => a.game.date.timestamp - b.game.date.timestamp);
    if (cargar) {
      if (!cur.terminado || min > 50) throw new Error("la carga automática está por correr: probar en unos minutos");
      const claveB = H.claveNflIndiceBusquedaJugadores(), previa = await leer(claveB), docs = [];
      await getStore("nfl-espn").setJSON("respaldo-busqueda", previa);
      for (let i = 0; i < nuevos.length; i += 5) {
        docs.push(...await Promise.all(nuevos.slice(i, i + 5).map(async g => {
          const [e, eq, j] = await Promise.all(["/games/events", "/games/statistics/teams", "/games/statistics/players"].map(r => pedirAmericano(`${r}?id=${g.game.id}`, {})));
          if (!e.response.length || eq.response.length !== 2 || j.response.length !== 2) { inf.errores.push(`${g.game.id}: datos incompletos`); return null; }
          return H.fusionarPartido(g, e.response, eq.response, j.response);
        })));
      }
      const buenos = docs.filter(Boolean);
      if (buenos.length) await H.guardarLotePartidosNFL(store, buenos); // una sola escritura de índices
      // El buscador muestra el equipo ACTUAL: lo que ya estaba queda como estaba.
      const m = new Map((await leer(claveB)).map(x => [x.playerId, x])), nuevosJug = [...m.keys()].filter(k => !previa.some(x => x.playerId === k)).length;
      previa.forEach(x => m.set(x.playerId, x));
      await store.setJSON(claveB, [...m.values()]);
      inf.cargados = buenos.length; inf.jugadoresNuevos = nuevosJug; inf.busqueda = [previa.length, m.size];

      // Elo completo en memoria y se escribe todo junto: el Predictor no queda sin datos en el medio.
      await new Promise(r => setTimeout(r, 8000));
      const idx = await indices(); inf.despues = idx.map(l => l.length);
      const eq = new Map(), hist = [], de = id => eq.get(id) || { teamId: id, elo: ELO_INICIAL, partidos: 0 };
      for (let i = 0; i < idx.length; i++) {
        const l = idx[i].slice().sort((a, b) => new Date(a.fecha) - new Date(b.fecha)), ds = [];
        for (let k = 0; k < l.length; k += 40) ds.push(...await Promise.all(l.slice(k, k + 40).map(e => leer(H.claveNflPartido(e.gameId)))));
        l.forEach((e, k) => {
          const s = ds[k] && ds[k].scores, ph = s && s.home.total, pa = s && s.away.total;
          if (ph === null || ph === undefined || pa === null || pa === undefined) { inf.errores.push(`${e.gameId}: sin puntos`); return; }
          const a = de(e.homeId), b = de(e.awayId), r = aplicarPartido({ eloHomeAntes: a.elo, eloAwayAntes: b.elo, puntosHome: ph, puntosAway: pa });
          eq.set(e.homeId, { teamId: e.homeId, elo: r.eloHomeDespues, partidos: a.partidos + 1 }); eq.set(e.awayId, { teamId: e.awayId, elo: r.eloAwayDespues, partidos: b.partidos + 1 });
          hist.push({ gameId: e.gameId, fecha: e.fecha, season: H.TEMPORADAS_OBJETIVO[i], homeId: e.homeId, awayId: e.awayId, puntosHome: ph, puntosAway: pa, eloHomeAntes: a.elo, eloAwayAntes: b.elo, probHomeAntes: r.probHomeAntes, eloHomeDespues: r.eloHomeDespues, eloAwayDespues: r.eloAwayDespues, resultadoHome: r.resultadoHome });
        });
      }
      const ea = Object.fromEntries((await Promise.all([...eq.keys()].map(id => elo.get(`equipo:${id}`, { type: "json" })))).filter(Boolean).map(x => [x.teamId, x]));
      for (let k = 0; k < hist.length; k += 50) await Promise.all(hist.slice(k, k + 50).map(h => elo.setJSON(`historial:${h.gameId}`, h)));
      await Promise.all([...eq.values()].map(x => elo.setJSON(`equipo:${x.teamId}`, x)));
      await elo.setJSON("cursor", { temporadaIdx: idx.length, indice: 0, terminado: true, procesadosUltima: idx[idx.length - 1].length });
      inf.elo = { partidos: hist.length, equipos: eq.size, cambios: [...eq.values()].map(x => `${x.teamId}: ${ea[x.teamId] ? Math.round(ea[x.teamId].elo) + "/" + ea[x.teamId].partidos : "-"} -> ${Math.round(x.elo)}/${x.partidos}`) };
    }
  } catch (e) { inf.error = e.stack; }
  inf.fin = new Date().toISOString();
  await diag.setJSON("alargue", inf);
  return { statusCode: 200 };
};
