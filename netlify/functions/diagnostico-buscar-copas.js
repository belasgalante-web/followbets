// Diagnóstico — mismo criterio que diagnostico-buscar-ligas.js, pero filtrando por
// COPAS (type: "Cup") en vez de ligas — necesario para extender la inferencia de
// nacionalidad de árbitros a países nuevos.
//
// Uso: ?q=Brazil,France,Germany,Netherlands,Portugal,Turkey,Mexico,USA

const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const terminos = (p.q || "Brazil,France,Germany,Netherlands,Portugal,Turkey,Mexico,USA").split(",").map(s => s.trim());

  const resultados = {};
  for (const termino of terminos) {
    try {
      const resp = await fetch(`${BASE_URL}/leagues?search=${encodeURIComponent(termino)}`, { headers });
      const data = await resp.json();
      resultados[termino] = (data.response || [])
        .filter(l => l.league.type === "Cup")
        .map(l => ({ id: l.league.id, nombre: l.league.name, pais: l.country.name }));
    } catch (e) {
      resultados[termino] = { error: e.message };
    }
  }

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(resultados, null, 2)
  };
};
