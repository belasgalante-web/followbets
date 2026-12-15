// Piezas compartidas entre el backtest síncrono de Goles (predictor-backtest.js, para n
// chicos) y el backtest grande en segundo plano (predictor-backtest-goles-*.js) — mismo
// patrón que ya armamos para Resultado, adaptado a las métricas de Goles (MAE/RMSE/
// dispersión, no precisión/Brier multi-clase, porque acá se predice un número, no una
// categoría).

const golesCore = require("./predictor-goles-core");
const stats = require("./predictor-stats");
const { esDerbi } = require("./partidos-comun");

async function evaluarPartidoGoles(partidoCompleto, leagueId, headers, flags) {
  try {
    if (!partidoCompleto || !partidoCompleto.teams || !partidoCompleto.teams.home || !partidoCompleto.teams.away || !partidoCompleto.fixture) {
      return { tipo: "sin_dato" };
    }
    const homeId = partidoCompleto.teams.home.id, awayId = partidoCompleto.teams.away.id;
    if (!partidoCompleto.goals || partidoCompleto.goals.home === null || partidoCompleto.goals.away === null) {
      return { tipo: "sin_dato" };
    }
    const totalReal = partidoCompleto.goals.home + partidoCompleto.goals.away;

    let prediccion;
    try {
      prediccion = await golesCore.calcularPrediccion({
        fixtureId: partidoCompleto.fixture.id, homeId, awayId, kickoff: partidoCompleto.fixture.date,
        referee: partidoCompleto.fixture.referee, leagueId, headers, ...flags
      });
    } catch (e) {
      return { tipo: "error", fecha: partidoCompleto.fixture.date, equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`, error: e.message };
    }
    if (prediccion.error) return { tipo: "insuficiente" };

    const diferencialGol = Math.abs(partidoCompleto.goals.home - partidoCompleto.goals.away);

    return {
      tipo: "ok",
      fixtureId: partidoCompleto.fixture.id, fecha: partidoCompleto.fixture.date,
      equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`,
      real: totalReal, expected_value: prediccion.expected_value, fair_line: prediccion.fair_line,
      std_dev: prediccion.std_dev, diferencial_gol: diferencialGol,
      lines: prediccion.lines, confidence: prediccion.confidence.label,
      is_derby: esDerbi(homeId, awayId)
    };
  } catch (e) {
    return { tipo: "error", fecha: partidoCompleto && partidoCompleto.fixture ? partidoCompleto.fixture.date : null, equipos: "desconocido", error: e.message };
  }
}

function calcularMetricas(resultados) {
  const errores = resultados.map(r => r.expected_value - r.real);
  const mae = errores.reduce((a, e) => a + Math.abs(e), 0) / errores.length;
  const rmse = Math.sqrt(errores.reduce((a, e) => a + e * e, 0) / errores.length);
  const sesgoPromedio = errores.reduce((a, e) => a + e, 0) / errores.length;

  const puntosCalibración = [];
  resultados.forEach(r => { r.lines.forEach(l => { puntosCalibración.push({ prob: l.over / 100, ocurrio: r.real > l.linea ? 1 : 0 }); }); });
  const brier = puntosCalibración.length ? puntosCalibración.reduce((a, p) => a + Math.pow(p.prob - p.ocurrio, 2), 0) / puntosCalibración.length : null;

  return { n: resultados.length, mae: Number(mae.toFixed(2)), rmse: Number(rmse.toFixed(2)), sesgo_promedio: Number(sesgoPromedio.toFixed(2)), brier_score: brier !== null ? Number(brier.toFixed(3)) : null };
}

function calcularDispersión(resultados) {
  const conStdDev = resultados.filter(r => r.std_dev && r.std_dev > 0);
  if (!conStdDev.length) return null;
  const desvioModeloPromedio = conStdDev.reduce((a, r) => a + r.std_dev, 0) / conStdDev.length;
  const errores = conStdDev.map(r => r.expected_value - r.real);
  const mediaErrores = errores.reduce((a, e) => a + e, 0) / errores.length;
  const desvioRealObservado = Math.sqrt(errores.reduce((a, e) => a + Math.pow(e - mediaErrores, 2), 0) / errores.length);
  const estandarizados = conStdDev.map(r => (r.expected_value - r.real) / r.std_dev);
  const mediaEstandarizados = estandarizados.reduce((a, e) => a + e, 0) / estandarizados.length;
  const desvioEstandarizado = Math.sqrt(estandarizados.reduce((a, e) => a + Math.pow(e - mediaEstandarizados, 2), 0) / estandarizados.length);
  return {
    n: conStdDev.length, desvio_modelo_promedio: Number(desvioModeloPromedio.toFixed(2)),
    desvio_real_observado: Number(desvioRealObservado.toFixed(2)), desvio_estandarizado: Number(desvioEstandarizado.toFixed(2)),
    lectura: desvioEstandarizado > 1.15 ? "el modelo subestima la variabilidad real (líneas alejadas del centro van a salir mal calibradas)"
      : (desvioEstandarizado < 0.85 ? "el modelo sobreestima la variabilidad real" : "la variabilidad asumida está razonablemente calibrada")
  };
}

// Un "outlier" se define por z-score, no por múltiplo fijo ni por diferencia absoluta
// fija — ninguno de los dos funciona bien en los dos extremos a la vez: un múltiplo
// fijo (real >= esperado*1.5) dispara con facilidad cuando el esperado ya es bajo
// (esperado=1.96 → alcanza con 3 goles, ni siquiera una desviación estándar de
// diferencia); una diferencia absoluta fija se queda corta cuando el esperado es alto
// (esperado=2.51 → una diferencia de 1.49 sería justo el borde, pero en partidos con
// esperado alto esa misma diferencia absoluta es mucho menos rara).
//
// El z-score normaliza por la dispersión NATURAL de cada partido puntual (el std_dev
// que el propio motor ya calcula, no algo que inventamos acá) — así que un partido
// cuenta como outlier según qué tan lejos cayó de lo esperado EN RELACIÓN a cuánto se
// esperaba que pudiera variar, no en términos absolutos ni proporcionales fijos.
function calcularAnalisisOutliers(resultados, umbralZ) {
  const conStdDev = resultados.filter(r => r.std_dev && r.std_dev > 0);
  if (!conStdDev.length) return null;
  const conZ = conStdDev.map(r => ({ ...r, z_score: (r.real - r.expected_value) / r.std_dev }));
  const outliers = conZ.filter(r => Math.abs(r.z_score) >= umbralZ);
  const resto = conZ.filter(r => Math.abs(r.z_score) < umbralZ);
  if (!outliers.length) return { umbral_z: umbralZ, n_outliers: 0, mensaje: "No hubo partidos que superaran el umbral en esta muestra." };
  const promedioDif = arr => arr.reduce((a, r) => a + Math.abs(r.real - r.expected_value), 0) / arr.length;
  return {
    umbral_z: umbralZ, n_outliers: outliers.length, n_resto: resto.length,
    diferencial_gol_promedio_outliers: Number(promedioDif(outliers).toFixed(2)),
    diferencial_gol_promedio_resto: resto.length ? Number(promedioDif(resto).toFixed(2)) : null,
    ejemplos_outliers: outliers.slice(0, 8).map(r => ({ equipos: r.equipos, real: r.real, esperado: r.expected_value, z_score: Number(r.z_score.toFixed(2)) }))
  };
}

function construirReporteGoles(leagueId, nPedido, nEncontrados, resultados, saltados, muestraErrores) {
  if (!resultados.length) {
    return {
      market: "goles", league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: 0,
      timestamp: new Date().toISOString(), model_version: stats.MODEL_VERSION_GOLES,
      error: "sin_resultados", saltados, muestra_errores: muestraErrores
    };
  }
  const metricas = calcularMetricas(resultados);
  const dispersión = calcularDispersión(resultados);
  const analisisOutliers = calcularAnalisisOutliers(resultados, 2);

  const puntosCalibración = [];
  resultados.forEach(r => { r.lines.forEach(l => { puntosCalibración.push({ prob: l.over / 100, ocurrio: r.real > l.linea ? 1 : 0 }); }); });
  const baldes = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].slice(0, -1).map(inicio => {
    const enBalde = puntosCalibración.filter(p => p.prob * 100 >= inicio && p.prob * 100 < inicio + 10);
    if (!enBalde.length) return null;
    const probPromedio = enBalde.reduce((a, p) => a + p.prob, 0) / enBalde.length;
    const frecuenciaReal = enBalde.reduce((a, p) => a + p.ocurrio, 0) / enBalde.length;
    return { rango: `${inicio}-${inicio + 10}%`, cantidad: enBalde.length, probabilidad_promedio: Number((probPromedio * 100).toFixed(1)), frecuencia_real: Number((frecuenciaReal * 100).toFixed(1)) };
  }).filter(Boolean);

  const derbis = resultados.filter(r => r.is_derby);
  const noDerbis = resultados.filter(r => !r.is_derby);
  const comparacionDerbis = derbis.length ? {
    clasicos: calcularMetricas(derbis), resto: calcularMetricas(noDerbis),
    nota: "Comparación informativa — el modelo NO usa is_derby para ajustar el cálculo en este mercado todavía."
  } : null;

  return {
    market: "goles", league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: resultados.length,
    timestamp: new Date().toISOString(), model_version: stats.MODEL_VERSION_GOLES,
    mae: metricas.mae, rmse: metricas.rmse, sesgo_promedio: metricas.sesgo_promedio, brier_score: metricas.brier_score,
    dispersion: dispersión, analisis_outliers: analisisOutliers, calibracion_por_balde: baldes,
    comparacion_clasicos: comparacionDerbis, saltados, muestra_errores: muestraErrores,
    detalle_partidos: resultados.map(r => ({
      fixtureId: r.fixtureId, fecha: r.fecha, equipos: r.equipos, is_derby: r.is_derby,
      real: r.real, esperado: r.expected_value, linea_justa: r.fair_line,
      error: Number((r.expected_value - r.real).toFixed(2)), confianza: r.confidence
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
// predictor-backtest-goles-iniciar.js y -estado.js (ver lib/backtest-job-comun.js).
const { textoPesos, parsearFlagsBase } = require("./backtest-job-comun");

function claveJobGoles(leagueId, n, flags) {
  return `goles:${leagueId}:${n}:${flags.usarXg}:${flags.usarFactorLocalia}:${flags.usarElo}:${flags.usarFatiga}:${flags.usarH2H}:${flags.lambdaOverride || "def"}:${textoPesos(flags.pesosOverride)}`;
}

module.exports = { evaluarPartidoGoles, construirReporteGoles, obtenerCandidatosDesdeBase, parsearFlagsBase, claveJobGoles };
