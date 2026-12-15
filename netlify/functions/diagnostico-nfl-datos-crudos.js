// Diagnóstico puntual, descartable — devuelve tal cual la viene la API de fútbol americano
// (v1.american-football.api-sports.io) para un día de una temporada vieja, para ver qué
// campos trae /games antes de decidir si sirven para algo (Predictor, historial, etc.).
// Se llama con ?fecha=YYYY-MM-DD&season=YYYY&liga=1 (liga 1=NFL, 2=NCAA). Por default,
// un domingo real de la semana 1 de la temporada 2023 (3 temporadas atrás de la 2026).

const BASE_URL = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const fecha = p.fecha || "2023-09-10"; // domingo de semana 1, temporada 2023
  const season = p.season || "2023";
  const liga = p.liga || "1"; // 1=NFL, 2=NCAA

  try {
    const partidosResp = await fetch(`${BASE_URL}/games?date=${fecha}&league=${liga}&season=${season}`, { headers });
    const partidos = await partidosResp.json();

    let estadisticasPrimerPartido = null;
    let primerFixtureId = partidos.response && partidos.response[0] ? partidos.response[0].game.id : null;
    if (primerFixtureId) {
      const statsResp = await fetch(`${BASE_URL}/games/statistics/teams?id=${primerFixtureId}`, { headers });
      estadisticasPrimerPartido = await statsResp.json();
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        pedido: { fecha, season, liga },
        cantidadPartidos: partidos.response ? partidos.response.length : 0,
        errores: partidos.errors || null,
        rateLimit: partidos.parameters || null,
        // el array completo, tal cual la devuelve la API — la "info cruda" de cada partido
        partidosCrudo: partidos.response || [],
        // estadísticas de equipo del primer partido del día, como muestra de otro endpoint
        primerFixtureId,
        estadisticasCrudo: estadisticasPrimerPartido
      }, null, 2)
    };
  } catch (e) {
    return { statusCode: 200, body: JSON.stringify({ error: e.message }) };
  }
};
