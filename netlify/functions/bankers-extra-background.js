// Función de fondo (hasta 15 min): arma las Líneas bankers de NBA y de jugadores de fútbol y NFL
// para una fecha (?fecha=AAAA-MM-DD, de hoy a 5 días). La llaman seguras-diario.js (17 h, siempre
// rearma la de mañana) y seguras.js si al abrir la app todavía no están. Ver lib/bankers-extra.js.
// &rearmar=1 la vuelve a armar, salvo que ya tenga resultados.

const { connectLambda, getStore } = require("@netlify/blobs");
const { generarExtra, leerExtra, VERSION } = require("./lib/bankers-extra");
const { fechaArgentina } = require("./lib/seguras-comun");

exports.handler = async function (event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const permitidas = [0, 1, 2, 3, 4, 5].map(d => fechaArgentina(new Date(Date.now() + d * 86400000)));
  if (!permitidas.includes(p.fecha)) return { statusCode: 400, body: "Fecha fuera de rango" };
  const doc = await leerExtra(p.fecha);
  const yaResuelta = doc && Object.values(doc.partidos).some(x => x.candidatos.some(c => c.resultado));
  if (doc && (doc.completo || yaResuelta) && (p.rearmar !== "1" || yaResuelta)) return { statusCode: 200, body: "Ya está armada" };
  const nuevo = await generarExtra(p.fecha, { "x-apisports-key": process.env.API_FOOTBALL_KEY }, 10 * 60000);
  console.log("bankers-extra", p.fecha, JSON.stringify(nuevo.resumen));
  if (!nuevo.completo) await getStore("seguras").delete(`dia-extra-pedido:v${VERSION}:${p.fecha}`).catch(() => {});
  return { statusCode: 200, body: JSON.stringify(nuevo.resumen) };
};
