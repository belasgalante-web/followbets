// Programada cada 15 minutos: dispara ncaa-historico-background (la base propia de NCAA fútbol americano).
// La de fondo decide sola qué hacer: seguir la carga desde 2023 o, ya completa, sumar los partidos nuevos
// una vez por hora. Si ya hay una corriendo, no hace nada.
exports.handler = async function () {
  await fetch(`${process.env.URL || "https://followbets.netlify.app"}/.netlify/functions/ncaa-historico-background`, { method: "POST" }).catch(() => {});
  return { statusCode: 200, body: "ok" };
};
