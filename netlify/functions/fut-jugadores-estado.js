// Estado de la base propia de jugadores de fútbol (ESPN → Supabase), pedido de Daniel 31/12/2026.
// GET: resumen de la base (partidos, filas de jugador, ligas al día, tamaño) + informe de la última corrida.
// ?iniciar=1&key=PROBABLES_KEY dispara una corrida ya (si no hay otra en curso).
const { connectLambda, getStore } = require("@netlify/blobs");
const F = require("./lib/fut-jugadores-comun");

exports.handler = async function (event) {
  connectLambda(event);
  const q = event.queryStringParameters || {};
  const store = getStore("fut-jugadores");
  if (q.iniciar && q.key && q.key === process.env.PROBABLES_KEY) {
    await fetch(`${process.env.URL || "https://followbets.netlify.app"}/.netlify/functions/fut-jugadores-background`, { method: "POST" }).catch(() => {});
  }
  const [resumen, informe, lock] = await Promise.all([
    F.rpc("fut_resumen", {}).catch(e => ({ error: e.message })),
    store.get("informe", { type: "json" }).catch(() => null),
    store.get("lock", { type: "json" }).catch(() => null)
  ]);
  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify({ corriendo: !!(lock && Date.now() - lock.t < 14 * 60 * 1000), resumen, ultimaCorrida: informe }, null, 2)
  };
};
