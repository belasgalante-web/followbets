// Herramienta de diagnóstico — muestra el JSON CRUDO que devuelve API-Football para un
// partido puntual, en varios endpoints a la vez, SIN el filtrado/recorte que hace el
// resto de la app. Pensada para explorar qué información existe en la API más allá de
// lo que hoy usamos — no para producción.
//
// Uso:
//   ?equipo1=Barracas&equipo2=Argentinos  -> busca el partido EN VIVO entre esos dos
//   ?fixtureId=1493121                    -> si ya tenés el ID, va directo

const BASE_URL = "https://v3.football.api-sports.io";

async function llamar(path, headers) {
  try {
    const resp = await fetch(`${BASE_URL}${path}`, { headers });
    return await resp.json();
  } catch (e) {
    return { error: e.message };
  }
}

exports.handler = async function (event) {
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
