// Diagnóstico — busca un equipo puntual dentro de todos los partidos del día, para ver si
// el problema está en la API (no viene el partido) o en algo nuestro (viene pero no se
// muestra). Uso: ?date=2026-09-16&equipo=Quito
const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  if (!p.date || !p.equipo) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?date=YYYY-MM-DD&equipo=Texto" }) };

  const resp = await fetch(`${BASE_URL}/fixtures?date=${encodeURIComponent(p.date)}&timezone=America/Argentina/Buenos_Aires`, { headers });
  const data = await resp.json();
  const encontrados = (data.response || []).filter(f =>
    f.teams.home.name.toLowerCase().includes(p.equipo.toLowerCase()) ||
    f.teams.away.name.toLowerCase().includes(p.equipo.toLowerCase())
  );

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      totalPartidosDelDia: (data.response || []).length,
      encontrados: encontrados.map(f => ({
        id: f.fixture.id,
        home: f.teams.home.name, away: f.teams.away.name,
        liga: f.league.name, ligaId: f.league.id,
        fecha: f.fixture.date, estado: f.fixture.status.short
      }))
    }, null, 2)
  };
};
