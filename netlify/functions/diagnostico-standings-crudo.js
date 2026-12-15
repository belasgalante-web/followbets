// Diagnóstico — muestra el JSON CRUDO de /standings para una liga puntual, sin el
// filtrado que hace football.js (que solo arma una leyenda cuando eq.description
// viene con algo adentro). Pensado para confirmar si un hueco en la leyenda es
// decisión de la API o un bug nuestro.
//
// Uso: ?league=2  (Champions League)

const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  if (!p.league) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?league=2 (o el ID que quieras)." }) };

  // Misma lógica de football.js para elegir la temporada vigente.
  let season = p.season;
  if (!season) {
    const respLigas = await fetch(`${BASE_URL}/leagues?id=${p.league}`, { headers });
    const dataLigas = await respLigas.json();
    const liga = (dataLigas.response || [])[0];
    const temporadas = liga ? (liga.seasons || []) : [];
    const hoy = new Date().toISOString().slice(0, 10);
    const porFecha = temporadas.find(s => s.start && s.end && s.start <= hoy && hoy <= s.end);
    const porFlag = temporadas.find(s => s.current);
    const masReciente = temporadas.slice().sort((a, b) => b.year - a.year)[0];
    const elegida = porFecha || porFlag || masReciente;
    season = elegida ? elegida.year : null;
  }
  if (!season) return { statusCode: 200, body: JSON.stringify({ error: "No se pudo determinar la temporada." }) };

  const resp = await fetch(`${BASE_URL}/standings?league=${p.league}&season=${season}`, { headers });
  const data = await resp.json();

  // Resumen rápido: description exacta que trae CADA fila, tal cual vino.
  const tabla = (data.response || [])[0];
  const grupos = tabla ? (tabla.league.standings || []) : [];
  const resumen = grupos.map((g, i) => ({
    grupo: g[0] ? (g[0].group || `Grupo ${i + 1}`) : `Grupo ${i + 1}`,
    filas: g.map(eq => ({ rank: eq.rank, equipo: eq.team.name, description: eq.description }))
  }));

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ league: p.league, season, resumen_description_por_fila: resumen, crudo_completo: data }, null, 2)
  };
};
