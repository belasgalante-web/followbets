// Diagnóstico puntual — muestra la respuesta cruda de /teams?id=X, para investigar por qué
// un ID de equipo puntual no resuelve nombre/escudo en el dashboard de Stats.
// Uso: ?id=437

const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  if (!p.id) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?id=437" }) };

  try {
    const resp = await fetch(`${BASE_URL}/teams?id=${p.id}`, { headers });
    const data = await resp.json();
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(data, null, 2)
    };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
