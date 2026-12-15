// Diagnóstico — muestra el crudo de cómo la API representa las llaves de un torneo de
// eliminación directa (Copa Libertadores por defecto). No hay un endpoint de "bracket"
// como tal: se arma a partir de /fixtures/rounds (la lista de fases) y /fixtures
// filtrado por cada fase, agrupando ida/vuelta por los dos equipos.
//
// Uso:
//   ?league=13&season=2026          -> Copa Libertadores por defecto (13)
//   ?league=13&season=2026&round=Nombre exacto de la fase (de la lista que devuelve rounds)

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
  const league = p.league || "13"; // Copa Libertadores
  const season = p.season || new Date().getFullYear().toString();

  const rounds = await llamar(`/fixtures/rounds?league=${league}&season=${season}`, headers);

  if (p.round) {
    const fixtures = await llamar(`/fixtures?league=${league}&season=${season}&round=${encodeURIComponent(p.round)}`, headers);
    const resumen = (fixtures.response || []).map(f => ({
      fixtureId: f.fixture.id, fecha: f.fixture.date, estado: f.fixture.status.short,
      equipos: `${f.teams.home.name} vs ${f.teams.away.name}`,
      resultado: `${f.goals.home ?? "-"}-${f.goals.away ?? "-"}`
    }));
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ league, season, round_pedida: p.round, resumen_partidos: resumen, crudo_fixtures: fixtures }, null, 2)
    };
  }

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      league, season,
      mensaje: "Esta es la lista de fases (rounds) que trae la API para este torneo. Volvé a llamar con &round=NombreExacto para ver los partidos de una fase puntual (ej. octavos, cuartos).",
      crudo_rounds: rounds
    }, null, 2)
  };
};
