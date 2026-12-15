// Piezas de un backtest grande (Resultado/Goles) que son IDÉNTICAS entre los dos mercados
// y, dentro de cada mercado, entre su -iniciar.js y su -estado.js: cómo se parsean los
// flags comunes desde la querystring y cómo se arma el texto de los pesos del ensamble
// para la clave del job. Viven en un solo lugar a propósito — antes estaban copiados a
// mano en 4 archivos (iniciar y estado × resultado y goles), y esa duplicación ya generó
// un bug real: al agregar los pesos del ensamble se actualizó la clave en los 2 -iniciar.js
// pero se pudo haber dejado desactualizada en algún -estado.js, dejando un job huérfano
// (existe en Blobs pero nadie puede reconstruir su clave para consultarlo). Ahora, si algo
// cambia acá, cambia para los 4 archivos a la vez — no hay forma de que se desincronicen.

// Redondeado (con .toFixed) para no generar un job nuevo por ruido de coma flotante — así
// una búsqueda de recalibración puede lanzar varias combinaciones sin que se pisen entre
// sí ni con el backtest "normal" (pesos por defecto = sin sufijo de pesos, "def").
function textoPesos(p) {
  if (!p) return "def";
  const r = v => v === undefined || v === null || v === "" ? "-" : Number(v).toFixed(4);
  return `xg${r(p.xg)}_elo${r(p.elo)}_gr${r(p.golesReales)}_fat${r(p.fatiga)}`;
}

// Los flags que comparten Resultado y Goles (Resultado le suma usarArbitro aparte, ver
// backtest-resultado-comun.js). "p" es event.queryStringParameters tal cual.
function parsearFlagsBase(p) {
  return {
    usarXg: p.usarXg === "no" ? "no" : "si",
    usarFactorLocalia: p.usarFactorLocalia === "no" ? "no" : "si",
    usarElo: p.usarElo === "no" ? "no" : "si",
    usarFatiga: p.usarFatiga === "no" ? "no" : "si",
    usarH2H: p.usarH2H === "no" ? "no" : "si",
    lambdaOverride: p.lambda || null,
    // Búsqueda de recalibración de pesos del ensamble. Los 4 son opcionales e
    // independientes — no hace falta que sumen 1, el cálculo ya renormaliza solo según
    // qué señales estén disponibles para cada partido.
    pesosOverride: (p.pesoXg || p.pesoElo || p.pesoGolesReales || p.pesoFatiga) ? {
      xg: p.pesoXg || null, elo: p.pesoElo || null, golesReales: p.pesoGolesReales || null, fatiga: p.pesoFatiga || null
    } : null
  };
}

module.exports = { textoPesos, parsearFlagsBase };
