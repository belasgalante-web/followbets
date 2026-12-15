// Diagnóstico puntual — confirma con datos reales por qué la búsqueda de jugadores no
// devuelve resultados. Muestra el JSON crudo completo de /players?search=X, incluido
// cualquier campo "errors" que la API devuelva (por ejemplo, si exige otro parámetro
// además de "search").
//
// Uso: ?q=Messi

const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const q = p.q || "Messi";

  try {
    const resp = await fetch(`${BASE_URL}/players?search=${encodeURIComponent(q)}`, { headers });
    const data = await resp.json();
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ query: q, crudo: data }, null, 2)
    };
  } catch (e) {
    return { statusCode: 200, body: JSON.stringify({ error: e.message }) };
  }
};
