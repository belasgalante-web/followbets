// Herramienta de diagnóstico — mismo espíritu que diagnostico-partido-crudo.js, pero
// para un partido que TODAVÍA NO ARRANCÓ y se juega hoy (no busca entre los partidos en
// vivo, busca entre los de la fecha de hoy). Muestra el JSON CRUDO de varios endpoints
// a la vez, sin el filtrado que hace el resto de la app — incluidos los que
// típicamente vienen vacíos antes del pitazo inicial (estadísticas, eventos), a pedido.
//
// Uso:
//   ?equipo1=Newells&equipo2=Velez  -> busca el partido de HOY entre esos dos
//   ?fixtureId=1493121              -> si ya tenés el ID, va directo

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
  let homeId = null, awayId = null;

  if (!fixtureId) {
    if (!p.equipo1 || !p.equipo2) {
      return { statusCode: 400, body: JSON.stringify({ error: "Pasá fixtureId=X, o equipo1=Nombre&equipo2=Nombre para buscarlo entre los partidos de HOY." }) };
    }
    const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
    const deHoy = await llamar(`/fixtures?date=${hoy}`, headers);
    const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
    const match = (deHoy.response || []).find(f => {
      const home = f.teams.home.name.toLowerCase(), away = f.teams.away.name.toLowerCase();
      return (home.includes(e1) && away.includes(e2)) || (home.includes(e2) && away.includes(e1));
    });
    if (!match) {
      return {
        statusCode: 200,
        body: JSON.stringify({
          error: "no_encontrado",
          message: "No encontré ese partido entre los de hoy.",
          partidos_de_hoy: (deHoy.response || []).map(f => ({ fixtureId: f.fixture.id, equipos: `${f.teams.home.name} vs ${f.teams.away.name}`, estado: f.fixture.status.short, hora: f.fixture.date }))
        })
      };
    }
    fixtureId = match.fixture.id;
    homeId = match.teams.home.id; awayId = match.teams.away.id;
    fixtureEncontrado = match;
  }

  // Si no vinimos por la búsqueda de hoy, necesitamos los IDs de los equipos para el
  // H2H — los sacamos del propio /fixtures?id= antes de pedir el resto.
  const fixtureBase = await llamar(`/fixtures?id=${fixtureId}`, headers);
  if (!homeId && fixtureBase.response && fixtureBase.response[0]) {
    homeId = fixtureBase.response[0].teams.home.id;
    awayId = fixtureBase.response[0].teams.away.id;
  }

  const [estadisticas, eventos, alineaciones, predicciones, cuotas, h2h, lesionados] = await Promise.all([
    llamar(`/fixtures/statistics?fixture=${fixtureId}`, headers),
    llamar(`/fixtures/events?fixture=${fixtureId}`, headers),
    llamar(`/fixtures/lineups?fixture=${fixtureId}`, headers),
    llamar(`/predictions?fixture=${fixtureId}`, headers),
    llamar(`/odds?fixture=${fixtureId}`, headers),
    homeId && awayId ? llamar(`/fixtures/headtohead?h2h=${homeId}-${awayId}`, headers) : Promise.resolve({ error: "sin_ids_equipos" }),
    llamar(`/injuries?fixture=${fixtureId}`, headers)
  ]);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      fixtureId,
      encontrado_por_busqueda: fixtureEncontrado ? `${fixtureEncontrado.teams.home.name} vs ${fixtureEncontrado.teams.away.name}` : null,
      crudo: {
        "/fixtures?id=": fixtureBase,
        "/fixtures/statistics?fixture=": estadisticas,
        "/fixtures/events?fixture=": eventos,
        "/fixtures/lineups?fixture=": alineaciones,
        "/predictions?fixture=": predicciones,
        "/odds?fixture=": cuotas,
        "/fixtures/headtohead?h2h=": h2h,
        "/injuries?fixture=": lesionados
      }
    }, null, 2)
  };
};
