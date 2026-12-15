// Diagnóstico puntual, descartable — devuelve la respuesta CRUDA de la API de fútbol
// americano para /games, sin ningún procesamiento nuestro (ni el filtro de día en Argentina,
// ni la normalización que arma la app). Para ver tal cual lo que manda el proveedor.
//
// Uso: ?fecha=YYYY-MM-DD&league=2   (league: 1=NFL, 2=NCAA — por defecto 2)
// Sin ?fecha, usa el día de MAÑANA en hora Argentina.
// Gasta 1 pedido del plan.

const BASE_URL_AMERICANO = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const league = p.league || "2";

  let fecha = p.fecha;
  if (!fecha) {
    const manana = new Date();
    manana.setDate(manana.getDate() + 1);
    fecha = manana.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  }

  try {
    const resp = await fetch(`${BASE_URL_AMERICANO}/games?date=${fecha}&league=${league}&timezone=America/Argentina/Buenos_Aires`, { headers });
    const data = await resp.json();
    // Se devuelve TAL CUAL vino de la API — nada se filtra, oculta ni renombra acá.
    return salida({ fecha_consultada: fecha, league_consultada: league, respuesta_cruda_de_la_api: data });
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj, null, 2) };
}
