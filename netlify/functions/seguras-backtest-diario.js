// Programada — todos los días a las 7:40 de Argentina (10:40 UTC, después de partidos-scan)
// dispara la simulación hacia atrás de las Líneas bankers (seguras-backtest-background.js),
// que corre en segundo plano porque tarda más que el límite de una función programada. También
// dispara la de equipos de NFL (seguras-backtest-nfl-background.js).

exports.handler = async function () {
  const base = process.env.URL || "https://followbets.netlify.app";
  try {
    const r = await fetch(`${base}/.netlify/functions/seguras-backtest-background`, { method: "POST" });
    await fetch(`${base}/.netlify/functions/seguras-backtest-nfl-background`, { method: "POST" }).catch(() => null);
    return { statusCode: 200, body: JSON.stringify({ disparado: true, status: r.status }) };
  } catch (e) {
    return { statusCode: 502, body: JSON.stringify({ error: e.message }) };
  }
};
