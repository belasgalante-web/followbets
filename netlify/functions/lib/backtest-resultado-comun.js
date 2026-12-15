// Piezas compartidas entre el backtest síncrono (predictor-backtest.js, para n chicos)
// y el backtest grande en segundo plano (predictor-backtest-resultado-grande-*.js) —
// evaluar un partido puntual y armar el reporte final son EXACTAMENTE el mismo cálculo
// en los dos casos, lo único que cambia es cómo se reparte el trabajo en el tiempo.

const resultadoCore = require("./predictor-resultado-core");
const stats = require("./predictor-stats");

async function evaluarPartidoResultado(partidoCompleto, leagueId, headers, flags) {
  try {
    if (!partidoCompleto || !partidoCompleto.teams || !partidoCompleto.teams.home || !partidoCompleto.teams.away || !partidoCompleto.fixture) {
      return { tipo: "sin_dato" };
    }
    const homeId = partidoCompleto.teams.home.id, awayId = partidoCompleto.teams.away.id;
    if (!partidoCompleto.goals || partidoCompleto.goals.home === null || partidoCompleto.goals.away === null) {
      return { tipo: "sin_dato" };
    }
    const real = partidoCompleto.goals.home > partidoCompleto.goals.away ? "local"
      : (partidoCompleto.goals.home === partidoCompleto.goals.away ? "empate" : "visitante");

    let prediccion;
    try {
      prediccion = await resultadoCore.calcularPrediccion({
        fixtureId: partidoCompleto.fixture.id, homeId, awayId, kickoff: partidoCompleto.fixture.date,
        referee: partidoCompleto.fixture.referee, leagueId, headers, ...flags
      });
    } catch (e) {
      return { tipo: "error", fecha: partidoCompleto.fixture.date, equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`, error: e.message };
    }
    if (prediccion.error) return { tipo: "insuficiente" };

    return {
      tipo: "ok",
      fixtureId: partidoCompleto.fixture.id, fecha: partidoCompleto.fixture.date,
      equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`,
      real, probabilities: prediccion.probabilities, most_likely: prediccion.most_likely,
      is_derby: prediccion.context_adjustment ? !!prediccion.context_adjustment.is_derby : false
    };
  } catch (e) {
    // Red de seguridad final — cualquier forma inesperada de dato que no hayamos
    // previsto arriba cae acá, y el partido se cuenta como error en vez de tirar abajo
    // toda la tanda (que es lo que pasaba antes: un solo partido raro dejaba el cursor
    // trabado para siempre, reintentando la misma tanda rota cada 2 minutos).
    return { tipo: "error", fecha: partidoCompleto && partidoCompleto.fixture ? partidoCompleto.fixture.date : null, equipos: "desconocido", error: e.message };
  }
}

function construirReporteResultado(leagueId, nPedido, nEncontrados, resultados, saltados, muestraErrores) {
  if (!resultados.length) {
    return {
      market: "resultado", league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: 0,
      timestamp: new Date().toISOString(), model_version: stats.MODEL_VERSION_RESULTADO,
      error: "sin_resultados", saltados, muestra_errores: muestraErrores
    };
  }

  const aciertos = resultados.filter(r => r.most_likely === r.real).length;
  const precision = aciertos / resultados.length;

  let sumaBrier = 0;
  resultados.forEach(r => {
    ["local", "empate", "visitante"].forEach(cat => {
      const prob = r.probabilities[cat] / 100;
      const ocurrio = r.real === cat ? 1 : 0;
      sumaBrier += Math.pow(prob - ocurrio, 2);
    });
  });
  const brierMultclase = sumaBrier / resultados.length;

  const calibracionPorCategoria = {};
  ["local", "empate", "visitante"].forEach(cat => {
    const baldes = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].slice(0, -1).map(inicio => {
      const enBalde = resultados.filter(r => r.probabilities[cat] >= inicio && r.probabilities[cat] < inicio + 10);
      if (!enBalde.length) return null;
      const probPromedio = enBalde.reduce((a, r) => a + r.probabilities[cat], 0) / enBalde.length;
      const frecuenciaReal = enBalde.filter(r => r.real === cat).length / enBalde.length;
      return { rango: `${inicio}-${inicio + 10}%`, cantidad: enBalde.length, probabilidad_promedio: Number(probPromedio.toFixed(1)), frecuencia_real: Number((frecuenciaReal * 100).toFixed(1)) };
    }).filter(Boolean);
    calibracionPorCategoria[cat] = baldes;
  });

  const distribucionReal = {
    local: resultados.filter(r => r.real === "local").length,
    empate: resultados.filter(r => r.real === "empate").length,
    visitante: resultados.filter(r => r.real === "visitante").length
  };

  const derbis = resultados.filter(r => r.is_derby);
  const comparacionDerbis = derbis.length ? {
    n_clasicos: derbis.length,
    precision_clasicos: Number((derbis.filter(r => r.most_likely === r.real).length / derbis.length).toFixed(3)),
    nota: "Comparación informativa — el modelo NO usa is_derby para ajustar el cálculo en este mercado todavía."
  } : null;

  return {
    market: "resultado", league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: resultados.length,
    timestamp: new Date().toISOString(), model_version: stats.MODEL_VERSION_RESULTADO,
    precision: Number(precision.toFixed(3)), brier_score_multiclase: Number(brierMultclase.toFixed(3)),
    distribucion_real: distribucionReal, calibracion_por_categoria: calibracionPorCategoria,
    comparacion_clasicos: comparacionDerbis, saltados, muestra_errores: muestraErrores,
    detalle_partidos: resultados.map(r => ({
      fixtureId: r.fixtureId, fecha: r.fecha, equipos: r.equipos, is_derby: r.is_derby,
      real: r.real, prediccion: r.most_likely, acerto: r.most_likely === r.real, probabilidades: r.probabilities
    })).sort((a, b) => new Date(b.fecha) - new Date(a.fecha))
  };
}

async function obtenerCandidatosDesdeBase(storePartidos, leagueId, n, offset) {
  offset = offset || 0;
  const { claveIndiceLiga, claveFixture } = require("./partidos-comun");
  const indice = await storePartidos.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null) || [];
  const margen = Math.min(indice.length, (n + offset) * 3);
  const candidatosIds = indice.slice(0, margen).map(e => e.fixtureId);
  const partidos = await Promise.all(candidatosIds.map(id => storePartidos.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos
    .filter(p => p && p.fixture && p.fixture.status && ["FT", "AET", "PEN"].includes(p.fixture.status.short))
    .slice(offset, offset + n);
}

// Parseo de flags y armado de clave del job — compartido entre
// predictor-backtest-resultado-iniciar.js y -estado.js, así nunca pueden desincronizarse
// entre sí (ver lib/backtest-job-comun.js para el porqué).
const { textoPesos, parsearFlagsBase } = require("./backtest-job-comun");

function parsearFlagsResultado(p) {
  return { usarArbitro: p.usarArbitro === "no" ? "no" : "si", ...parsearFlagsBase(p) };
}

function claveJobResultado(leagueId, n, flags) {
  return `resultado:${leagueId}:${n}:${flags.usarArbitro}:${flags.usarXg}:${flags.usarFactorLocalia}:${flags.usarElo}:${flags.usarFatiga}:${flags.usarH2H}:${flags.lambdaOverride || "def"}:${textoPesos(flags.pesosOverride)}`;
}

module.exports = { evaluarPartidoResultado, construirReporteResultado, obtenerCandidatosDesdeBase, parsearFlagsResultado, claveJobResultado };
