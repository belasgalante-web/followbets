// Diagnóstico — compara el "estado" del partido (NS/1H/2H/FT) contra sus estadísticas
// crudas de tiros/faltas, para ver si el problema es solo el campo de estado o si los
// datos en sí tampoco están actualizados. Uso: ?id=1234567
const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  if (!p.id) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?id=X" }) };

  const [respFixture, respStats, respEvents] = await Promise.all([
    fetch(`${BASE_URL}/fixtures?id=${encodeURIComponent(p.id)}`, { headers }),
    fetch(`${BASE_URL}/fixtures/statistics?fixture=${encodeURIComponent(p.id)}`, { headers }),
    fetch(`${BASE_URL}/fixtures/events?fixture=${encodeURIComponent(p.id)}`, { headers })
  ]);
  const dataFixture = await respFixture.json();
  const dataStats = await respStats.json();
  const dataEvents = await respEvents.json();
  const f = (dataFixture.response || [])[0];

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      estadoFixture: f ? f.fixture.status : null,
      cantidadEstadisticas: (dataStats.response || []).length,
      estadisticas: dataStats.response || [],
      cantidadEventos: (dataEvents.response || []).length,
      ultimosEventos: (dataEvents.response || []).slice(-5)
    }, null, 2)
  };
};
