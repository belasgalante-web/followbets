// Lógica común de jugadores de fútbol desde ESPN: la usan fut-datos.js y football.js (con &jug=espn).
// Ver la cabecera de fut-datos.js y lib/fut-enlace.js.
const { getStore } = require("@netlify/blobs");
const F = require("./fut-jugadores-comun");
const E = require("./fut-enlace");

const API = "https://v3.football.api-sports.io";

async function pedirApi(ruta) {
  const r = await fetch(`${API}${ruta}`, { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY }, signal: AbortSignal.timeout(10000) });
  return r.json();
}

// Mapa ligas/equipos, guardado 10 minutos en memoria de la función.
let mapaCache = null, mapaT = 0;
async function mapa() {
  if (mapaCache && Date.now() - mapaT < 600000) return mapaCache;
  mapaCache = (await F.rpc("fut_mapa", {})) || { ligas: {}, equipos: {} };
  mapaT = Date.now();
  return mapaCache;
}

// Busca en ESPN el partido de la API que todavía no tiene enlace. Devuelve {espn, liga} o null.
const sinEnlace = new Map();   // partidos ya buscados sin éxito (en esta instancia), para no repetir la búsqueda enseguida
async function enlazar(fixtureId, fx) {
  const visto = sinEnlace.get(String(fixtureId));
  if (visto && Date.now() - visto < 3 * 3600e3) return null;
  let f = fx && fx.fixture && fx.teams ? fx : null;
  if (!f) { const d = await pedirApi(`/fixtures?id=${fixtureId}`); f = ((d && d.response) || [])[0]; }
  if (!f) return null;
  const r0 = await enlazarFixture(f);
  if (!r0) sinEnlace.set(String(fixtureId), Date.now());
  return r0;
}
async function enlazarFixture(f) {
  const m = await mapa();
  const a = E.apiCorto(f);
  let slugs = (m.ligas[String(a.lg)] || []).slice(0, 4);
  if (!slugs.length) return null;   // liga sin par en ESPN: no hay jugadores de ESPN
  // ESPN arma el día del scoreboard en hora de EE.UU.: se mira el día UTC y el de 5 horas antes.
  const dias = [0, -5 * 3600].map(k => new Date((a.t + k) * 1000).toISOString().slice(0, 10).replace(/-/g, ""));
  const espn = [];
  await Promise.all(slugs.flatMap(s => [...new Set(dias)].map(async dd => {
    const sb = await F.pedirEspn(`${F.ESPN_SITE}/${s}/scoreboard?dates=${dd}`).catch(() => null);
    ((sb && sb.events) || []).forEach(e => { const c = E.espnCorto(e, s); if (c) espn.push(c); });
  })));
  const r = E.emparejar([a], espn, m.equipos);
  if (!r.enlaces.length) return null;
  const clave = process.env.PROBABLES_KEY;
  await F.rpc("fut_enlazar", { p_clave: clave, p_enlaces: r.enlaces, p_equipos: r.equipos, p_ligas: r.ligas }).catch(() => {});
  r.equipos.forEach(x => { m.equipos[x.espn] = x.api; });
  return { espn: r.enlaces[0].espn, liga: r.enlaces[0].liga, fixture: f };
}

// Jugadores de varios partidos de la API. Devuelve {resultados: {id: {players, fuente, completo, estado}}}
async function partidos(ids, fxPorId = {}) {
  const m = await mapa();
  const filas = (await F.rpc("fut_lee_partidos", { p_api_ids: ids })) || [];
  const porApi = new Map(filas.map(p => [String(p.api), p]));
  const resultados = {};
  let menorCache = 600;
  await Promise.all(ids.map(async id => {
    let p = porApi.get(String(id));
    let enlace = p ? { espn: p.espn, liga: p.liga } : null;
    if (!enlace) {
      enlace = await enlazar(id, fxPorId[id]).catch(() => null);
      if (!enlace) { resultados[id] = { players: [], fuente: "sin-espn" }; return; }
    }
    const fx = fxPorId[id];
    const deFx = fx && fx.teams ? { localId: fx.teams.home.id, visitaId: fx.teams.away.id, localLogo: fx.teams.home.logo, visitaLogo: fx.teams.away.logo,
      localNombre: fx.teams.home.name, visitaNombre: fx.teams.away.name } : {};
    // Cancha neutral: ESPN puede poner de local al que la API pone de visitante. Si el mapa de equipos lo dice, se invierte.
    const espnLocal = p ? p.local_id : null;
    if (fx && espnLocal != null && Number(m.equipos[espnLocal]) === Number(fx.teams.away.id)) {
      [deFx.localId, deFx.visitaId] = [deFx.visitaId, deFx.localId]; [deFx.localLogo, deFx.visitaLogo] = [deFx.visitaLogo, deFx.localLogo];
      [deFx.localNombre, deFx.visitaNombre] = [deFx.visitaNombre, deFx.localNombre];
    }
    // Cerrado en la base: se lee de ahí.
    if (p && p.cerrado) {
      resultados[id] = { players: E.aPlayersApi(p.jugadores, m.equipos, { terminado: true, localNombre: p.local_nombre, visitaNombre: p.visita_nombre, ...deFx }),
        fuente: "base", completo: p.completo, estado: "FT", espn: p.espn, liga: enlace.liga };
      return;
    }
    // En vivo o recién terminado: summary de ESPN.
    const sum = await F.pedirEspn(`${F.ESPN_SITE}/${enlace.liga}/summary?event=${enlace.espn}`).catch(() => null);
    const c = sum && F.convertirSummary(sum, enlace.liga);
    if (!c) { resultados[id] = { players: [], fuente: "error-espn", espn: enlace.espn }; menorCache = Math.min(menorCache, 30); return; }
    const comp = sum.header.competitions[0];
    const reloj = comp.status && comp.status.displayClock;
    const enJuego = !c.partido.terminado && comp.status && comp.status.type && comp.status.type.state === "in";
    resultados[id] = {
      players: E.aPlayersApi(c.jugadores, m.equipos, { terminado: c.partido.terminado, minutoActual: F.minuto(reloj),
        localNombre: c.partido.local_nombre, visitaNombre: c.partido.visita_nombre, ...deFx }),
      fuente: "espn", completo: c.partido.completo, estado: c.partido.estado, reloj: enJuego ? reloj : null, espn: enlace.espn, liga: enlace.liga
    };
    menorCache = Math.min(menorCache, enJuego ? 30 : c.partido.terminado ? 120 : 300);
  }));
  return { resultados, cache: menorCache };
}

// Nacionalidad, bandera y edad (1/1/2027, pedido de Daniel): salen del plantel de ESPN del equipo, guardado 7 días en
// Blobs (plantel-espn:{liga}:{equipo}). Un jugador que ya no está en el plantel queda sin esos datos.
const plantelesMem = new Map();
async function plantelEspn(liga, equipo) {
  const k = `plantel-espn2:${liga}:${equipo}`;
  const mem = plantelesMem.get(k);
  if (mem && Date.now() - mem.t < 6 * 3600e3) return mem.j;
  const store = getStore("fut-jugadores");
  let g = await store.get(k, { type: "json" }).catch(() => null);
  if (!g || Date.now() - g.t > 7 * 864e5) {
    const r = await F.pedirEspn(`${F.ESPN_SITE}/${liga}/teams/${equipo}/roster`).catch(() => null);
    const lista = (r && r.athletes) || [];
    if (lista.length || !g) {
      g = { t: Date.now(), j: {} };
      lista.forEach(a => { if (a && a.id) g.j[a.id] = [a.citizenship || null, (a.flag && a.flag.href) || null, a.dateOfBirth ? String(a.dateOfBirth).slice(0, 10) : null, a.displayName || a.fullName || null]; });
      await store.setJSON(k, g).catch(() => {});
    }
  }
  plantelesMem.set(k, { t: Date.now(), j: g.j });
  return g.j;
}
function edadDe(nac) {
  if (!nac) return null;
  const n = new Date(nac), h = new Date();
  let e = h.getUTCFullYear() - n.getUTCFullYear();
  if (h.getUTCMonth() < n.getUTCMonth() || (h.getUTCMonth() === n.getUTCMonth() && h.getUTCDate() < n.getUTCDate())) e--;
  return e;
}
// Agrega nationality, flag, birth y age a cada jugador de un `players` de ESPN.
async function agregarNacionalidad(players, liga) {
  if (!liga) return;
  await Promise.all((players || []).map(async g => {
    if (!g.team || !g.team.espnId) return;
    const mapa = await plantelEspn(liga, g.team.espnId).catch(() => ({}));
    (g.players || []).forEach(p => {
      const x = mapa[p.player.espnId];
      if (!x) return;
      p.player.nationality = x[0]; p.player.flag = x[1]; p.player.birth = x[2]; p.player.age = edadDe(x[2]);
    });
  }));
}

// Fotos: las de la API (plantel por id de equipo, 1 pedido guardado 30 días), emparejadas por nombre.
async function completarFotos(team, lista) {
  const faltan = lista.filter(j => !j.foto);
  if (!faltan.length) return;
  const store = getStore("fut-jugadores");
  const clave = `fotos-api:${team}`;
  let guardado = await store.get(clave, { type: "json" }).catch(() => null);
  if (!guardado || Date.now() - guardado.t > 30 * 864e5) {
    const d = await pedirApi(`/players/squads?team=${team}`);
    const pl = (((d && d.response) || [])[0] || {}).players || [];
    guardado = { t: Date.now(), jugadores: pl.map(p => ({ id: p.id, nombre: p.name, foto: p.photo })) };
    await store.setJSON(clave, guardado).catch(() => {});
  }
  const fotos = [];
  for (const j of faltan) {
    // La API usa "B. Fernandes"; ESPN "Bruno Fernandes": se compara el apellido y la inicial.
    const partes = E.norm(j.nombre.split(" ").slice(-1)[0]), ini = E.norm(j.nombre)[0];
    const cand = guardado.jugadores.filter(p => {
      const n = String(p.nombre || "");
      const ap = E.norm(n.split(" ").slice(-1)[0]);
      return ap === partes && (!ini || E.norm(n)[0] === ini) || E.parecido(n, j.nombre) > 0.85;
    });
    if (cand.length === 1) { j.foto = cand[0].foto; fotos.push({ id: j.id, foto: cand[0].foto, api: cand[0].id }); }
  }
  if (fotos.length) await F.rpc("fut_fotos", { p_clave: process.env.PROBABLES_KEY, p_fotos: fotos });
}

// ---------- Respuestas con la forma de API-Football (para football.js con &jug=espn) ----------
const POS_API = { G: "Goalkeeper", D: "Defender", M: "Midfielder", F: "Attacker" };
const logoEquipo = id => (id ? `https://media.api-sports.io/football/teams/${id}.png` : null);

// Ficha del jugador (id de la app ≥ 3e9) con la forma de player-info.
async function fichaApi(appId) {
  const espnId = E.idEspn(appId);
  if (!espnId) return null;
  const m = await mapa();
  const r = (await F.rpc("fut_lee_jugador", { p_id: espnId, p_n: 40 })) || {};
  const j = r.jugador;
  if (!j) return null;
  const ult = (r.partidos || [])[0];
  const eqApi = ult && m.equipos[ult.equipo_id] != null ? Number(m.equipos[ult.equipo_id]) : null;
  const eqNombre = ult ? (ult.local ? ult.local_nombre : ult.visita_nombre) : null;
  let nac = null;
  if (ult && ult.liga) { const mp = await plantelEspn(ult.liga, ult.equipo_id).catch(() => ({})); nac = mp[j.id] || null; }
  const partes = String(j.nombre || "").split(" ");
  return {
    player: { id: E.idApp(j.id), name: j.nombre, firstname: partes.length > 1 ? partes[0] : null, lastname: partes.length > 1 ? partes.slice(1).join(" ") : j.nombre,
      age: nac ? edadDe(nac[2]) : null, nationality: nac ? nac[0] : null, flag: nac ? nac[1] : null, birth: { date: nac ? nac[2] : null }, photo: j.foto || null },
    statistics: [{ team: { id: eqApi, name: eqNombre, logo: logoEquipo(eqApi), national: false }, league: { name: ult ? ult.liga : null },
      games: { position: POS_API[E.letraPuesto(j.posicion)] || null } }]
  };
}

// Plantel con la forma de team-squad (quiénes jugaron en los últimos 180 días).
async function plantelApi(team) {
  const lista = (await F.rpc("fut_plantel", { p_api_team: Number(team), p_dias: 180 })) || [];
  await completarFotos(Number(team), lista).catch(() => {});
  return lista.map(j => ({ id: E.idApp(j.id), name: j.nombre, age: null, number: null,
    position: POS_API[E.letraPuesto(j.posicion)] || null, photo: j.foto || null, partidos: j.partidos }));
}

// Buscador con la forma de search-player.
async function buscarApi(q) {
  const t = String(q || "").trim();
  if (t.length < 3) return [];
  const m = await mapa();
  const lista = ((await F.rpc("fut_buscar_jugador", { p_q: t, p_n: 15 })) || []);
  const out = await Promise.all(lista.map(async j => {
    const r = await F.rpc("fut_lee_jugador", { p_id: j.id, p_n: 1 }).catch(() => null);
    const ult = r && (r.partidos || [])[0];
    const eqApi = ult && m.equipos[ult.equipo_id] != null ? Number(m.equipos[ult.equipo_id]) : null;
    return { player: { id: E.idApp(j.id), name: j.nombre, photo: j.foto || null },
      statistics: [{ team: { id: eqApi, name: ult ? (ult.local ? ult.local_nombre : ult.visita_nombre) : null, logo: logoEquipo(eqApi) },
        league: { name: ult ? ult.liga : null }, games: { position: POS_API[E.letraPuesto(j.posicion)] || null } }], _fecha: ult ? ult.fecha : null };
  }));
  // Los que jugaron más recientemente primero; sin partidos al final.
  return out.sort((a, b) => String(b._fecha || "").localeCompare(String(a._fecha || "")));
}

// Reemplaza `players` de un mapa {fixtureId: {players, fixture}} por los de ESPN.
async function reemplazarPlayers(resultados, op = {}) {
  const ids = Object.keys(resultados).map(Number).filter(Boolean);
  if (!ids.length) return;
  const fx = {}; ids.forEach(id => { if (resultados[id].fixture) fx[id] = resultados[id].fixture; });
  const r = await partidos(ids, fx);
  const fotosNuevas = [];
  for (const id of ids) {
    const x = r.resultados[id] || { players: [], fuente: "sin-espn" };
    const players = x.players || [];
    // Fotos: las de los jugadores de la API del mismo partido (ya vienen en la respuesta), por nombre y equipo.
    const deApi = (resultados[id].players || []).filter(g => g && g.team);
    for (const g of players) {
      const lista = ((deApi.find(a => Number(a.team.id) === Number(g.team.id)) || {}).players || [])
        .filter(a => a.player && a.player.photo).map(a => ({ id: a.player.id, nombre: a.player.name, foto: a.player.photo }));
      if (!lista.length) continue;
      for (const pj of g.players) {
        if (pj.player.photo) continue;
        const m = buscarPorNombre(pj.player.name, lista);
        if (m) { pj.player.photo = m.foto; fotosNuevas.push({ id: pj.player.espnId, foto: m.foto, api: m.id }); }
      }
    }
    resultados[id].players = players;
    if (resultados[id].fixture && typeof resultados[id].fixture === "object") resultados[id].fixture.players = players;
    resultados[id].jugadoresFuente = x.fuente;
    resultados[id].jugadoresCompleto = !!x.completo;
    if (op.nacionalidad) {
      await agregarNacionalidad(players, x.liga).catch(() => {});
      // Plantel completo de cada equipo (nombre, país, bandera): para los suplentes que no entraron, que no vienen en players.
      resultados[id].plantelesEspn = await Promise.all(players.filter(g => g.team && g.team.espnId).map(async g => {
        const mp = await plantelEspn(x.liga, g.team.espnId).catch(() => ({}));
        return { team: g.team.id, jugadores: Object.values(mp).filter(v => v[3] && v[1]).map(v => ({ nombre: v[3], pais: v[0], flag: v[1] })) };
      })).catch(() => []);
    }
  }
  if (fotosNuevas.length) await F.rpc("fut_fotos", { p_clave: process.env.PROBABLES_KEY, p_fotos: fotosNuevas.slice(0, 300) }).catch(() => {});
}

// "B. Fernandes" (API) ↔ "Bruno Fernandes" (ESPN): mismo nombre, o mismo apellido e inicial, o apellido único.
function buscarPorNombre(nombre, lista) {
  const n = s => E.norm(s).length ? String(s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim() : "";
  const q = n(nombre); if (!q) return null;
  const ex = lista.filter(j => n(j.nombre) === q); if (ex.length === 1) return ex[0];
  const pq = q.split(" "), ap = pq[pq.length - 1], ini = pq[0][0];
  let c = lista.filter(j => { const m = n(j.nombre).split(" "); return m[m.length - 1] === ap && m[0][0] === ini; });
  if (c.length === 1) return c[0];
  c = lista.filter(j => n(j.nombre).split(" ").includes(ap));
  return c.length === 1 ? c[0] : null;
}

// Traduce un jugador de la API (nombre) al id de ESPN de la app, dentro de un partido de la API: primero entre los
// jugadores de ESPN del partido (si ya empezó), si no en los planteles de los dos equipos. Para apuestas y picks viejos.
async function traducirJugador(fixtureId, nombre, apiTeamId) {
  const d = await pedirApi(`/fixtures?id=${fixtureId}`);
  const f = ((d && d.response) || [])[0];
  if (!f) return null;
  const r = await partidos([Number(fixtureId)], { [fixtureId]: f }).catch(() => null);
  const x = r && r.resultados[fixtureId];
  let lista = ((x && x.players) || []).filter(g => !apiTeamId || Number(g.team.id) === Number(apiTeamId))
    .flatMap(g => g.players).map(p => ({ id: p.player.id, nombre: p.player.name, foto: p.player.photo }));
  let m = lista.length ? buscarPorNombre(nombre, lista) : null;
  if (!m) {
    const equipos = apiTeamId ? [apiTeamId] : [f.teams.home.id, f.teams.away.id];
    lista = [];
    for (const t of equipos) {
      const pl = (await F.rpc("fut_plantel", { p_api_team: Number(t), p_dias: 365 }).catch(() => [])) || [];
      pl.forEach(j => lista.push({ id: E.idApp(j.id), nombre: j.nombre, foto: j.foto }));
    }
    m = buscarPorNombre(nombre, lista);
  }
  return m;
}

module.exports = { agregarNacionalidad, plantelEspn, traducirJugador, mapa, enlazar, partidos, completarFotos, pedirApi, fichaApi, plantelApi, buscarApi, reemplazarPlayers };
