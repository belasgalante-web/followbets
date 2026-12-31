// Herramienta de diagnóstico — muestra el JSON CRUDO que devuelve API-Football para un
// partido puntual, en varios endpoints a la vez, SIN el filtrado/recorte que hace el
// resto de la app. Pensada para explorar qué información existe en la API más allá de
// lo que hoy usamos — no para producción.
//
// Uso:
//   ?equipo1=Barracas&equipo2=Argentinos  -> busca el partido EN VIVO entre esos dos
//   ?fixtureId=1493121                    -> si ya tenés el ID, va directo
//
// Desde el 31/12/2026, modo ESPN (prueba para tomar las estadísticas de JUGADOR de fútbol de
// ESPN: API-Football no le cuenta al jugador los tiros bloqueados). No usa la API paga.
//   ?fuente=espn&liga=eng.1&fecha=20261230&equipo=Manchester United
//        -> busca el partido en el scoreboard de ESPN de ese día y devuelve, por jugador,
//           sus estadísticas (y las del equipo). &crudo=1 agrega el summary completo.
//   ?fuente=espn&cobertura=1[&ligas=arg.1,bra.1]
//        -> por cada liga, toma la última fecha jugada de su calendario, abre un partido
//           terminado y cuenta cuántos jugadores traen estadísticas (para saber en qué ligas
//           ESPN tiene datos por jugador).

const BASE_URL = "https://v3.football.api-sports.io";

async function llamar(path, headers) {
  try {
    const resp = await fetch(`${BASE_URL}${path}`, { headers });
    return await resp.json();
  } catch (e) {
    return { error: e.message };
  }
}

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const LIGAS_COBERTURA = ["eng.1","eng.2","esp.1","ita.1","ger.1","fra.1","por.1","ned.1","tur.1","sco.1","bel.1",
  "uefa.champions","uefa.europa","conmebol.libertadores","conmebol.sudamericana","arg.1","arg.2","arg.copa","bra.1",
  "bra.2","mex.1","usa.1","col.1","chi.1","uru.1","par.1","ecu.1","per.1","ksa.1"];

async function espnJson(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!r.ok) return { error: `HTTP ${r.status}` };
    return await r.json();
  } catch (e) { return { error: e.message }; }
}

function sinAcentos(t) { return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }

function jugadoresDeSummary(sum) {
  return (sum.rosters || []).map(eq => ({
    equipo: eq.team && eq.team.displayName,
    jugadores: (eq.roster || []).map(j => {
      const st = {};
      (j.stats || []).forEach(x => { st[x.name] = x.value; });
      return {
        nombre: j.athlete && j.athlete.displayName, id: j.athlete && j.athlete.id,
        titular: !!j.starter, entro: !!j.subbedIn, salio: !!j.subbedOut,
        posicion: j.position && j.position.abbreviation, stats: st
      };
    })
  }));
}

function equiposDeSummary(sum) {
  return ((sum.boxscore && sum.boxscore.teams) || []).map(t => {
    const st = {};
    (t.statistics || []).forEach(x => { st[x.name] = x.displayValue; });
    return { equipo: t.team && t.team.displayName, stats: st };
  });
}

async function modoEspn(p) {
  if (p.cobertura) {
    const ligas = p.ligas ? p.ligas.split(",") : LIGAS_COBERTURA;
    const hoy = new Date().toISOString().slice(0, 10);
    const out = await Promise.all(ligas.map(async liga => {
      const base = await espnJson(`${ESPN}/${liga}/scoreboard`);
      if (base.error) return { liga, error: base.error };
      const cal = ((base.leagues || [])[0] || {}).calendar || [];
      const fechas = cal.map(c => (typeof c === "string" ? c : c.startDate || "").slice(0, 10)).filter(f => f && f <= hoy).sort();
      let eventos = (base.events || []).filter(e => e.status && e.status.type && e.status.type.completed);
      let fechaUsada = "actual";
      for (let i = fechas.length - 1; i >= 0 && !eventos.length && i >= fechas.length - 4; i--) {
        const sb = await espnJson(`${ESPN}/${liga}/scoreboard?dates=${fechas[i].replace(/-/g, "")}`);
        eventos = (sb.events || []).filter(e => e.status && e.status.type && e.status.type.completed);
        fechaUsada = fechas[i];
      }
      if (!eventos.length) return { liga, nombre: ((base.leagues || [])[0] || {}).name, sinPartidosTerminados: true };
      const ev = eventos[0];
      const sum = await espnJson(`${ESPN}/${liga}/summary?event=${ev.id}`);
      const js = jugadoresDeSummary(sum);
      const todos = js.flatMap(e => e.jugadores);
      const conStats = todos.filter(j => Object.keys(j.stats).length && ("totalShots" in j.stats || "totalGoals" in j.stats));
      const ejemplo = conStats.find(j => j.titular) || conStats[0] || null;
      return {
        liga, nombre: ((base.leagues || [])[0] || {}).name, fecha: fechaUsada, partido: ev.name,
        jugadores: todos.length, jugadoresConStats: conStats.length,
        statsDisponibles: ejemplo ? Object.keys(ejemplo.stats) : [], ejemplo
      };
    }));
    return { modo: "cobertura", ligas: out };
  }

  const liga = p.liga || "eng.1";
  if (!p.fecha || !p.equipo) return { error: "Pasá liga=, fecha=AAAAMMDD y equipo= (o cobertura=1)." };
  const fechas = p.fecha.split(",");
  let ev = null;
  const buscado = sinAcentos(p.equipo);
  for (const f of fechas) {
    const sb = await espnJson(`${ESPN}/${liga}/scoreboard?dates=${f}`);
    ev = (sb.events || []).find(e => sinAcentos(e.name).includes(buscado));
    if (ev) break;
  }
  if (!ev) return { error: "no_encontrado", liga, fechas };
  const sum = await espnJson(`${ESPN}/${liga}/summary?event=${ev.id}`);
  const salida = {
    modo: "partido", liga, eventId: ev.id, partido: ev.name, estado: ev.status && ev.status.type && ev.status.type.name,
    equipos: equiposDeSummary(sum), jugadores: jugadoresDeSummary(sum)
  };
  if (p.crudo) salida.crudo = sum;
  return salida;
}

exports.handler = async function (event) {
  const pEspn = event.queryStringParameters || {};
  if (pEspn.fuente === "espn") {
    const r = await modoEspn(pEspn);
    return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(r, null, 2) };
  }
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};

  let fixtureId = p.fixtureId;
  let fixtureEncontrado = null;

  if (!fixtureId) {
    if (!p.equipo1 || !p.equipo2) {
      return { statusCode: 400, body: JSON.stringify({ error: "Pasá fixtureId=X, o equipo1=Nombre&equipo2=Nombre para buscarlo entre los partidos en vivo ahora mismo." }) };
    }
    const enVivo = await llamar("/fixtures?live=all", headers);
    const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
    const match = (enVivo.response || []).find(f => {
      const home = f.teams.home.name.toLowerCase(), away = f.teams.away.name.toLowerCase();
      return (home.includes(e1) && away.includes(e2)) || (home.includes(e2) && away.includes(e1));
    });
    if (!match) {
      return {
        statusCode: 200,
        body: JSON.stringify({
          error: "no_encontrado",
          message: "No encontré ese partido entre los que están en vivo ahora mismo.",
          partidos_en_vivo_ahora: (enVivo.response || []).map(f => ({ fixtureId: f.fixture.id, equipos: `${f.teams.home.name} vs ${f.teams.away.name}`, estado: f.fixture.status.short }))
        })
      };
    }
    fixtureId = match.fixture.id;
    fixtureEncontrado = match;
  }

  // Llamamos a los endpoints relevantes para un partido puntual EN PARALELO, cada uno
  // devuelto tal cual vino de la API — sin tocar nada.
  const [fixture, estadisticas, jugadores, eventos, alineaciones, predicciones] = await Promise.all([
    llamar(`/fixtures?id=${fixtureId}`, headers),
    llamar(`/fixtures/statistics?fixture=${fixtureId}`, headers),
    // Endpoint DEDICADO de estadísticas por jugador — separado del bulk /fixtures?ids= que
    // usa la app (action=stats-multi). Se agrega para comparar si tiene datos que al bulk
    // le faltaron para algún jugador puntual.
    llamar(`/fixtures/players?fixture=${fixtureId}`, headers),
    llamar(`/fixtures/events?fixture=${fixtureId}`, headers),
    llamar(`/fixtures/lineups?fixture=${fixtureId}`, headers),
    llamar(`/predictions?fixture=${fixtureId}`, headers)
  ]);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      fixtureId,
      encontrado_por_busqueda: fixtureEncontrado ? `${fixtureEncontrado.teams.home.name} vs ${fixtureEncontrado.teams.away.name}` : null,
      crudo: {
        "/fixtures?id=": fixture,
        "/fixtures/statistics?fixture=": estadisticas,
        "/fixtures/players?fixture=": jugadores,
        "/fixtures/events?fixture=": eventos,
        "/fixtures/lineups?fixture=": alineaciones,
        "/predictions?fixture=": predicciones
      }
    }, null, 2)
  };
};
