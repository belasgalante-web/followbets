// Función de fondo: rearma la simulación hacia atrás de las Líneas bankers de equipos de NFL
// (lib/seguras-backtest-nfl.js). La dispara seguras-backtest-diario.js todos los días.

const { connectLambda } = require("@netlify/blobs");
const { backtestNfl } = require("./lib/seguras-backtest-nfl");

exports.handler = async function (event) {
  connectLambda(event);
  const resumen = await backtestNfl().catch(e => ({ error: e.message }));
  console.log("seguras-backtest-nfl", JSON.stringify(resumen));
  return { statusCode: 200, body: JSON.stringify(resumen) };
};
