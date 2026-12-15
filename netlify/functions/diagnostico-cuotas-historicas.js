// Diagnóstico puntual — confirma si la API todavía tiene las cuotas PRE-PARTIDO de un
// partido que YA TERMINÓ, buscándolo por fecha y equipos. Solo pide el endpoint de
// cuotas (no todo el crudo), porque es lo único que estamos verificando acá.
//
// Uso: ?equipo1=NombreEquipo&equipo2=OtroEquipo&fecha=2026-09-01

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

  if (!p.fecha || !p.equipo1 || !p.equipo2) {
    return { statusCode: 400, body: JSON.stringify({ error: "Pasá fecha=YYYY-MM-DD, equipo1=Nombre y equipo2=Nombre." }) };
  }

  const deEseDia = await llamar(`/fixtures?date=${p.fecha}`, headers);
  const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
  const match = (deEseDia.response || []).find(f => {
    const home = f.teams.home.name.toLowerCase(), away = f.teams.away.name.toLowerCase();
    return (home.includes(e1) && away.includes(e2)) || (home.includes(e2) && away.includes(e1));
  });

  if (!match) {
    return {
      statusCode: 200,
      body: JSON.stringify({
        error: "no_encontrado",
        message: "No encontré ese partido en esa fecha.",
        partidos_de_ese_dia: (deEseDia.response || []).map(f => ({ fixtureId: f.fixture.id, equipos: `${f.teams.home.name} vs ${f.teams.away.name}`, estado: f.fixture.status.short }))
      })
    };
  }

  const cuotas = await llamar(`/odds?fixture=${match.fixture.id}`, headers);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      fixtureId: match.fixture.id,
      equipos: `${match.teams.home.name} vs ${match.teams.away.name}`,
      estado_partido: match.fixture.status.short,
      resultado_final: `${match.goals.home}-${match.goals.away}`,
      hay_cuotas: (cuotas.response || []).length > 0,
      crudo_odds: cuotas
    }, null, 2)
  };
};
