// Diagnóstico — para la idea de una futura pestaña "Stats" (rankings entre pares:
// jugadores, árbitros, equipos). Prueba de una sola vez varios endpoints candidatos de
// la API para confirmar cuáles existen realmente y qué traen, antes de diseñar nada.
//
// Uso: ?league=128&season=2026  (128 = Liga Profesional Argentina por defecto)

const BASE_URL = "https://v3.football.api-sports.io";

async function llamar(path, headers) {
  try {
    const resp = await fetch(`${BASE_URL}${path}`, { headers });
    const data = await resp.json();
    return { ok: true, results: data.results, errors: data.errors, muestra: (data.response || []).slice(0, 2) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function llamarEquipoStats(path, headers) {
  try {
    const resp = await fetch(`${BASE_URL}${path}`, { headers });
    const data = await resp.json();
    // A diferencia de casi todos los demás endpoints, este devuelve el "response" como
    // un objeto único (no un array) — es la estadística de UN equipo puntual.
    return { ok: true, results: data.results, errors: data.errors, muestra: data.response || null };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const league = p.league || "128";
  const season = p.season || new Date().getFullYear().toString();

  const [
    topscorers, topassists, topyellow, topred,
    playersPagina1, teamStatsUnEquipo
  ] = await Promise.all([
    llamar(`/players/topscorers?league=${league}&season=${season}`, headers),
    llamar(`/players/topassists?league=${league}&season=${season}`, headers),
    llamar(`/players/topyellowcards?league=${league}&season=${season}`, headers),
    llamar(`/players/topredcards?league=${league}&season=${season}`, headers),
    llamar(`/players?league=${league}&season=${season}&page=1`, headers),
    llamarEquipoStats(`/teams/statistics?league=${league}&season=${season}&team=451`, headers) // Boca por defecto, solo para ver la forma del dato
  ]);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      league, season,
      resumen: {
        "/players/topscorers": topscorers.ok ? `results: ${topscorers.results}` : topscorers.error,
        "/players/topassists": topassists.ok ? `results: ${topassists.results}` : topassists.error,
        "/players/topyellowcards": topyellow.ok ? `results: ${topyellow.results}` : topyellow.error,
        "/players/topredcards": topred.ok ? `results: ${topred.results}` : topred.error,
        "/players (listado paginado, para ver campos de stats por jugador)": playersPagina1.ok ? `results: ${playersPagina1.results}` : playersPagina1.error,
        "/teams/statistics (un equipo puntual, para ver si trae posesión/remates promedio)": teamStatsUnEquipo.ok ? "ok" : teamStatsUnEquipo.error
      },
      muestra_topscorers: topscorers.muestra,
      muestra_topassists: topassists.muestra,
      muestra_topyellowcards: topyellow.muestra,
      muestra_players_pagina1: playersPagina1.muestra,
      muestra_teams_statistics: teamStatsUnEquipo.muestra
    }, null, 2)
  };
};
