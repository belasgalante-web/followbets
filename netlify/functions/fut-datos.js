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
//   ?action=traducir&fixture=ID&nombre=B. Fernandes[&team=ID]  jugador de la API → id de ESPN (apuestas y picks viejos)
// Un partido sin enlace se busca una vez en el scoreboard de ESPN (por liga, fecha y equipos) y el enlace queda guardado.
const { connectLambda } = require("@netlify/blobs");
const F = require("./lib/fut-jugadores-comun");
const E = require("./lib/fut-enlace");
const D = require("./lib/fut-datos-comun");
const { mapa, partidos, completarFotos } = D;

const VARY = "query=action|fixture|fixtures|team|n|antes|id|q|nombre";

function ok(cuerpo, segundos) {
  return { statusCode: 200, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=0, must-revalidate",
    "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`, "Netlify-Vary": VARY }, body: JSON.stringify(cuerpo) };
}
const mal = (c, m) => ({ statusCode: c, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify({ error: m }) });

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
    if (q.action === "traducir") {
      if (!q.fixture || !q.nombre) return mal(400, "Faltan fixture y nombre.");
      const m = await D.traducirJugador(q.fixture, q.nombre, q.team || null);
      return ok({ jugador: m }, m ? 86400 : 600);
    }
    return mal(400, "Acción desconocida.");
  } catch (e) {
    return mal(500, e.message);
  }
};

