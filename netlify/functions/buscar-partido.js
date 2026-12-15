// Busca los partidos de una liga en una o varias fechas puntuales — para encontrar el
// fixtureId correcto de un partido conocido sin tener que adivinarlo. Pide directo a la
// API en vivo (no a nuestra base), así que sirve tanto para partidos ya guardados como
// para confirmar el ID antes de que el backfill/scan los haya guardado.

const { connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const BASE_URL = "https://v3.football.api-sports.io";

async function handlerInterno(event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta configurar API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };

  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId || "128"; // default Liga Profesional Argentina
  const fechasCrudas = (p.fechas || p.fecha || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!fechasCrudas.length) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro fechas (una o varias, separadas por coma, formato YYYY-MM-DD)." }) };

  const resultadosPorFecha = {};
  for (const fecha of fechasCrudas) {
    try {
      const resp = await fetch(`${BASE_URL}/fixtures?league=${encodeURIComponent(leagueId)}&date=${encodeURIComponent(fecha)}&season=2026&timezone=America/Argentina/Buenos_Aires`, { headers });
      const data = await resp.json();
      if (data.errors && (Array.isArray(data.errors) ? data.errors.length : Object.keys(data.errors).length)) {
        resultadosPorFecha[fecha] = { error_api: data.errors };
        continue;
      }
      resultadosPorFecha[fecha] = (data.response || []).map(f => ({
        fixtureId: f.fixture.id,
        equipos: `${f.teams.home.name} vs ${f.teams.away.name}`,
        estado: f.fixture.status.short
      }));
    } catch (e) {
      resultadosPorFecha[fecha] = { error: e.message };
    }
  }

  return { statusCode: 200, body: JSON.stringify(resultadosPorFecha, null, 2) };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
