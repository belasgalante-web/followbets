// Programada cada 6 horas (Daniel, 25/12/2026: un equipo de NCAA vuelve a jugar a la semana, no hay apuro):
// dispara ncaa-historico-background (la base propia de NCAA fútbol americano), que suma los partidos nuevos
// de la temporada vigente. Si ya hay una corriendo, no hace nada.
exports.handler = async function () {
  await fetch(`${process.env.URL || "https://followbets.netlify.app"}/.netlify/functions/ncaa-historico-background`, { method: "POST" }).catch(() => {});
  return { statusCode: 200, body: "ok" };
};
