// Diagnóstico — compara el estado de UN partido puntual consultado por su propio ID
// contra lo que devuelve el pedido masivo de "todos los partidos del día". Sirve para
// confirmar si el pedido masivo trae datos más viejos/cacheados que el pedido puntual.
// Uso: ?id=1234567
const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  if (!p.id) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?id=X" }) };

  const resp = await fetch(`${BASE_URL}/fixtures?id=${encodeURIComponent(p.id)}`, { headers });
  const data = await resp.json();
  const f = (data.response || [])[0];

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(f ? {
      home: f.teams.home.name, away: f.teams.away.name,
      estado: f.fixture.status.short, minuto: f.fixture.status.elapsed,
      fecha: f.fixture.date
    } : { error: "No se encontró ese ID" }, null, 2)
  };
};
