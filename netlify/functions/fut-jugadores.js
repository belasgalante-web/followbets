// Programada cada 15 minutos: dispara fut-jugadores-background (base propia de jugadores de fútbol desde ESPN,
// pedido de Daniel 31/12/2026). Si ya hay una corriendo, esa no hace nada.
exports.handler = async function () {
  await fetch(`${process.env.URL || "https://followbets.netlify.app"}/.netlify/functions/fut-jugadores-background`, { method: "POST" }).catch(() => {});
  return { statusCode: 200, body: "ok" };
};
