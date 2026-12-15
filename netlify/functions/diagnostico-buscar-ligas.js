// Diagnóstico — busca el ID exacto de varias ligas por nombre, para confirmar antes de
// extender la cobertura del Predictor/Árbitros a ligas nuevas (no hay que adivinar IDs).
//
// Uso: ?q=Brasil,Ligue 1,Bundesliga,Eredivisie,Primeira Liga,Turquia,Liga MX,MLS
// (separados por coma — cada término se busca por separado)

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
        .filter(l => l.league.type === "League") // filtramos copas nacionales, solo ligas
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
