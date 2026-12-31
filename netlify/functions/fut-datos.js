// Jugadores de fútbol desde ESPN para la app (tanda 1 de la migración, 31/12/2026; decisión de Daniel: TODO lo de
// jugadores sale de ESPN, en vivo y terminado; partidos, equipos y el resto siguen en API-Football).
// La app pide con ids de la API; acá se traducen a ESPN (tablas fut_enlace / fut_equipo de Supabase) y se devuelve
// la misma forma que `players` de API-Football (ids de jugador = 3.000.000.000 + id de ESPN, ver lib/fut-enlace.js).
//   ?action=partido&fixture=ID             jugadores de un partido (vivo: summary de ESPN; cerrado: base propia)
//   ?action=partidos&fixtures=ID1-ID2-…    lo mismo para varios (hasta 20), como stats-multi
//   ?action=equipo&team=ID&n=20[&antes=ISO] últimos partidos de un equipo con sus jugadores (base propia)
//   ?action=jugador&id=ID_APP[&n=60]        ficha: datos y partidos del jugador (base propia)
//   ?action=buscar&q=texto                  buscador de jugadores (base propia)
//   ?action=plantel&team=ID                 quiénes jugaron en el equipo los últimos 180 días, con foto de la API
//   ?action=mapa                            ligas y equipos ya enlazados (control)
// Un partido sin enlace se busca una vez en el scoreboard de ESPN (por liga, fecha y equipos) y el enlace queda guardado.
const { getStore, connectLambda } = require("@netlify/blobs");
const F = require("./lib/fut-jugadores-comun");
const E = require("./lib/fut-enlace");

const API = "https://v3.football.api-sports.io";
const VARY = "query=action|fixture|fixtures|team|n|antes|id|q";

function ok(cuerpo, segundos) {
  return { statusCode: 200, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=0, must-revalidate",
    "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`, "Netlify-Vary": VARY }, body: JSON.stringify(cuerpo) };
}
const mal = (c, m) => ({ statusCode: c, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify({ error: m }) });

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
async function enlazar(fixtureId) {
  const d = await pedirApi(`/fixtures?id=${fixtureId}`);
  const f = ((d && d.response) || [])[0];
  if (!f) return null;
  const m = await mapa();
  const a = E.apiCorto(f);
  let slugs = (m.ligas[String(a.lg)] || []).slice(0, 4);
  if (!slugs.length) return null;   // liga sin par en ESPN: no hay jugadores de ESPN
  const dias = [-1, 0].map(k => new Date((a.t + k * 86400 + 3 * 3600) * 1000).toISOString().slice(0, 10).replace(/-/g, ""));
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
async function partidos(ids) {
  const m = await mapa();
  const filas = (await F.rpc("fut_lee_partidos", { p_api_ids: ids })) || [];
  const porApi = new Map(filas.map(p => [String(p.api), p]));
  const resultados = {};
  let menorCache = 600;
  await Promise.all(ids.map(async id => {
    let p = porApi.get(String(id));
    let enlace = p ? { espn: p.espn, liga: p.liga } : null;
    if (!enlace) {
      enlace = await enlazar(id).catch(() => null);
      if (!enlace) { resultados[id] = { players: [], fuente: "sin-espn" }; return; }
    }
    // Cerrado en la base: se lee de ahí.
    if (p && p.cerrado) {
      resultados[id] = { players: E.aPlayersApi(p.jugadores, m.equipos, { terminado: true, localNombre: p.local_nombre, visitaNombre: p.visita_nombre }),
        fuente: "base", completo: p.completo, estado: "FT", espn: p.espn };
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
        localNombre: c.partido.local_nombre, visitaNombre: c.partido.visita_nombre }),
      fuente: "espn", completo: c.partido.completo, estado: c.partido.estado, reloj: enJuego ? reloj : null, espn: enlace.espn
    };
    menorCache = Math.min(menorCache, enJuego ? 30 : c.partido.terminado ? 120 : 300);
  }));
  return { resultados, cache: menorCache };
}

exports.handler = async function (event) {
  connectLambda(event);
  const q = event.queryStringParameters || {};
  try {
    if (q.action === "partido" || q.action === "partidos") {
      const ids = String(q.fixture || q.fixtures || "").split(/[-,]/).map(Number).filter(Boolean).slice(0, 20);
      if (!ids.length) return mal(400, "Falta fixture.");
      const r = await partidos(ids);
      if (q.action === "partido") return ok(r.resultados[ids[0]], r.cache);
      return ok({ resultados: r.resultados }, r.cache);
    }
    if (q.action === "equipo") {
      const team = Number(q.team);
      if (!team) return mal(400, "Falta team.");
      const m = await mapa();
      const lista = (await F.rpc("fut_lee_equipo", { p_api_team: team, p_n: Number(q.n) || 20, p_antes: q.antes || new Date().toISOString() })) || [];
      const partidosEq = lista.map(p => {
        const esLocal = Number(m.equipos[p.local_id]) === team;
        return {
          fixture: p.api || null, espn: p.espn, liga: p.liga, fecha: p.fecha, completo: p.completo,
          local: { id: m.equipos[p.local_id] != null ? Number(m.equipos[p.local_id]) : null, nombre: p.local_nombre, goles: p.goles_local },
          visitante: { id: m.equipos[p.visita_id] != null ? Number(m.equipos[p.visita_id]) : null, nombre: p.visita_nombre, goles: p.goles_visita },
          esLocal,
          players: E.aPlayersApi(p.jugadores, m.equipos, { terminado: true, localNombre: p.local_nombre, visitaNombre: p.visita_nombre })
        };
      });
      return ok({ team, partidos: partidosEq }, 900);
    }
    if (q.action === "jugador") {
      const espnId = E.idEspn(q.id) || Number(q.id);
      if (!espnId) return mal(400, "Falta id.");
      const m = await mapa();
      const r = (await F.rpc("fut_lee_jugador", { p_id: espnId, p_n: Number(q.n) || 60 })) || {};
      const j = r.jugador || null;
      const pts = (r.partidos || []).map(x => {
        const equipo = m.equipos[x.equipo_id] != null ? Number(m.equipos[x.equipo_id]) : null;
        const rival = m.equipos[x.rival_id] != null ? Number(m.equipos[x.rival_id]) : null;
        const st = E.aPlayersApi([{ ...x, nombre: j && j.nombre }], m.equipos, { terminado: true })[0].players[0].statistics[0];
        return { fixture: x.api || null, espn: x.partido_id, fecha: x.fecha, liga: x.liga, temporada: x.temporada, equipo, rival,
          local: x.local, equipoNombre: x.local ? x.local_nombre : x.visita_nombre, rivalNombre: x.local ? x.visita_nombre : x.local_nombre,
          golesEquipo: x.local ? x.goles_local : x.goles_visita, golesRival: x.local ? x.goles_visita : x.goles_local, statistics: st };
      });
      return ok({ jugador: j && { id: E.idApp(j.id), espnId: j.id, nombre: j.nombre, posicion: E.letraPuesto(j.posicion), puesto: j.posicion, foto: j.foto },
        partidos: pts }, 900);
    }
    if (q.action === "buscar") {
      const t = String(q.q || "").trim();
      if (t.length < 3) return ok({ jugadores: [] }, 3600);
      const r = (await F.rpc("fut_buscar_jugador", { p_q: t, p_n: 20 })) || [];
      return ok({ jugadores: r.map(j => ({ id: E.idApp(j.id), nombre: j.nombre, posicion: E.letraPuesto(j.posicion), foto: j.foto })) }, 3600);
    }
    if (q.action === "plantel") {
      const team = Number(q.team);
      if (!team) return mal(400, "Falta team.");
      const lista = (await F.rpc("fut_plantel", { p_api_team: team, p_dias: 180 })) || [];
      await completarFotos(team, lista).catch(() => {});
      return ok({ team, jugadores: lista.map(j => ({ id: E.idApp(j.id), nombre: j.nombre, foto: j.foto || null,
        posicion: E.letraPuesto(j.posicion), puesto: j.posicion, partidos: j.partidos, titular: j.titular, ultimo: j.ultimo })) }, 3600);
    }
    if (q.action === "mapa") return ok(await mapa(), 300);
    return mal(400, "Acción desconocida.");
  } catch (e) {
    return mal(500, e.message);
  }
};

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
