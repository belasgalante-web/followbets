// Diagnóstico puntual, descartable — confirma si /games acepta un pedido solo por
// fecha (igual que /fixtures?date=X en fútbol), o si hace falta league+season.
// Prueba primero solo con fecha; si falla o viene vacío, prueba agregando league+season.

const BASE_URL = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const fecha = p.fecha || "2024-09-08"; // domingo real de NFL/NCAA 2024

  try {
    const soloFecha = await (await fetch(`${BASE_URL}/games?date=${fecha}`, { headers })).json();
    const conLigaNFL = await (await fetch(`${BASE_URL}/games?date=${fecha}&league=1&season=2024`, { headers })).json();
    const conLigaNCAA = await (await fetch(`${BASE_URL}/games?date=${fecha}&league=2&season=2024`, { headers })).json();

    // ¿El filtro de fecha respeta el parámetro timezone? Se compara el día en Argentina de
    // cada partido devuelto con y sin timezone (si respeta, todos coinciden con la fecha pedida).
    const TZ = "America/Argentina/Buenos_Aires";
    const conTz = await (await fetch(`${BASE_URL}/games?date=${fecha}&timezone=${TZ}`, { headers })).json();
    const diaAR = g => new Date(g.game.date.timestamp * 1000).toLocaleDateString("en-CA", { timeZone: TZ });
    const resumenDias = j => (j.response || []).reduce((acc, g) => { const k = diaAR(g); acc[k] = (acc[k] || 0) + 1; return acc; }, {});

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        soloFecha: { cantidad: soloFecha.response ? soloFecha.response.length : 0, errores: soloFecha.errors || null },
        conLigaNFL: { cantidad: conLigaNFL.response ? conLigaNFL.response.length : 0, errores: conLigaNFL.errors || null },
        conLigaNCAA: { cantidad: conLigaNCAA.response ? conLigaNCAA.response.length : 0, errores: conLigaNCAA.errors || null },
        diasEnArgentina_sinTimezone: resumenDias(soloFecha),
        diasEnArgentina_conTimezone: resumenDias(conTz),
        pedida: fecha
      }, null, 2)
    };
  } catch (e) {
    return { statusCode: 200, body: JSON.stringify({ error: e.message }) };
  }
};
