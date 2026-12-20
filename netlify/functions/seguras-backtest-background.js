// Función de fondo (hasta 15 min): rearma la simulación hacia atrás de las Líneas bankers
// para todas las ligas (o ?ligas=128,39). La dispara seguras-backtest-diario.js todos los
// días después de que partidos-scan guardó los partidos del día anterior. Ver
// lib/seguras-backtest.js.

const { connectLambda } = require("@netlify/blobs");
const { backtestTodas } = require("./lib/seguras-backtest");

exports.handler = async function (event) {
  connectLambda(event);
  const params = event.queryStringParameters || {};
  const ligas = (params.ligas || "").split(",").map(x => parseInt(x, 10)).filter(Boolean);
  const resumen = await backtestTodas(ligas);
  console.log("seguras-backtest", JSON.stringify(resumen));
  return { statusCode: 200, body: JSON.stringify(resumen) };
};
