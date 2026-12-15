// Núcleo de cálculo del Predictor de Líneas — mercado Remates (Tiros totales), v1.
//
// Estructura compartida con Faltas (rival + localía + H2H, todo con recencia y
// shrinkage), pero con dos diferencias conceptuales deliberadas:
// 1. SIN ajuste de árbitro — el árbitro no tiene relación real con cuántos remates se
//    producen (a diferencia de faltas, donde sí influye cuánto cobra).
// 2. SIN ajuste de clásico — a diferencia de faltas (donde un clásico suele significar
//    más intensidad y más faltas), en remates no hay evidencia de que el efecto vaya
//    siempre en la misma dirección. El partido SÍ se etiqueta como clásico en la
//    salida (is_derby), para poder analizarlo con el backtest antes de decidir si
//    conviene agregarlo como ajuste real.
//
// Deliberadamente NO incluye todavía: posesión y diferencia de nivel entre equipos —
// quedan como próximo paso, para sumarlos de a uno y comparar el backtest antes/después
// de cada uno, en vez de mezclar matemática sin validar desde el arranque.
//
// Lee de nuestra base propia (partidos-completos) — no le pide nada a la API en vivo
// para el cálculo en sí, mismo esquema que predictor-faltas-core.js.

const { getStore } = require("@netlify/blobs");
const stats = require("./predictor-stats");
const { LIGAS_OBJETIVO, claveIndiceEquipo, claveFixture, esDerbi } = require("./partidos-comun");
const { obtenerHistoricoParaLineaJusta } = require("./calibracion-historica");

const LAMBDA_DECAY_DEFAULT = 0.02;
const K_SHRINKAGE_LOCALIA = 6;
const K_SHRINKAGE_H2H = 6;
const N_SIMULACIONES = 10000;
const VENTANA_PARTIDOS = 40;
const STAT_TIPO = "Total Shots";

async function calcularPrediccion({ fixtureId, homeId, awayId, kickoff, leagueId, headers, formulaRival, lambdaOverride, usarH2H }) {
  if (leagueId && !LIGAS_OBJETIVO.includes(Number(leagueId))) {
    return {
      fixtureId, market: "remates", model_version: stats.MODEL_VERSION_REMATES,
      error: "liga_no_soportada",
      message: "El Predictor de Líneas solo está disponible para Liga Profesional Argentina, Premier League, Serie A y La Liga por ahora."
    };
  }

  const kickoffTime = new Date(kickoff).getTime();
  const lambda = (lambdaOverride !== undefined && lambdaOverride !== null && lambdaOverride !== "") ? Number(lambdaOverride) : LAMBDA_DECAY_DEFAULT;
  const partidoEsDerbi = esDerbi(homeId, awayId);
  const storePartidos = getStore("partidos-completos");

  const [pasadosHome, pasadosAway, pasadosH2H] = await Promise.all([
    obtenerHistorialEquipo(storePartidos, homeId, kickoffTime, VENTANA_PARTIDOS),
    obtenerHistorialEquipo(storePartidos, awayId, kickoffTime, VENTANA_PARTIDOS),
    obtenerH2H(storePartidos, homeId, awayId, kickoffTime)
  ]);

  const serieHome = construirSerieRemates(pasadosHome, homeId);
  const serieAway = construirSerieRemates(pasadosAway, awayId);
  const serieH2H = (usarH2H === "no") ? [] : construirSerieRematesTotal(pasadosH2H);

  const fHome = calcularTasasConLocalia(serieHome, kickoff, lambda, "local");
  const fAway = calcularTasasConLocalia(serieAway, kickoff, lambda, "visitante");

  if (!fHome.n || !fAway.n) {
    return {
      fixtureId, market: "remates", model_version: stats.MODEL_VERSION_REMATES,
      error: "insufficient_data",
      message: "No hay suficientes partidos con datos de remates para uno de los dos equipos en nuestra base todavía.",
      data_window: { home_matches_used: fHome.n, away_matches_used: fAway.n }
    };
  }

  const referencia = (fHome.propios + fAway.propios + fHome.permitidos + fAway.permitidos) / 4;
  // Dos formas de combinar "cuánto genera este equipo" con "cuánto le permite hacer el
  // rival" — en diagnóstico para ver cuál calibra mejor contra el resultado real.
  // 'ratio' (default, la misma lógica que ya validamos en Faltas): pondera por cociente
  // contra una referencia común. 'promedio': promedio directo entre ambas señales, sin
  // pasar por una referencia — evita el sesgo hacia abajo que puede meter un cociente
  // cuando hay mucha varianza partido a partido (sospecha a confirmar con esto).
  let homeAjustadoPorRival, awayAjustadoPorRival;
  if (formulaRival === "promedio") {
    homeAjustadoPorRival = (fHome.propios + fAway.permitidos) / 2;
    awayAjustadoPorRival = (fAway.propios + fHome.permitidos) / 2;
  } else {
    homeAjustadoPorRival = fHome.propios * (fAway.permitidos / referencia);
    awayAjustadoPorRival = fAway.propios * (fHome.permitidos / referencia);
  }
  const expectativaEquipos = homeAjustadoPorRival + awayAjustadoPorRival;

  let expectativaFinal = expectativaEquipos;
  let h2hInfo = null;
  if (serieH2H.length) {
    const pesosH2H = stats.pesosDecaimiento(serieH2H.map(x => x.fecha), kickoff, lambda);
    const promH2H = stats.mediaPonderada(serieH2H.map(x => x.total), pesosH2H);
    const nH2HEfectivo = stats.muestraEfectiva(pesosH2H);
    expectativaFinal = stats.shrinkage(promH2H, expectativaEquipos, nH2HEfectivo, K_SHRINKAGE_H2H);
    h2hInfo = {
      matches_used: serieH2H.length, effective_sample: Number(nH2HEfectivo.toFixed(1)),
      avg_shots_h2h: Number(promH2H.toFixed(2)),
      weight_applied: Number((nH2HEfectivo / (nH2HEfectivo + K_SHRINKAGE_H2H)).toFixed(2))
    };
  }

  const pesosHome = stats.pesosDecaimiento(serieHome.map(x => x.fecha), kickoff, lambda);
  const pesosAway = stats.pesosDecaimiento(serieAway.map(x => x.fecha), kickoff, lambda);
  const totalesHome = serieHome.map(x => x.propios + x.rival);
  const totalesAway = serieAway.map(x => x.propios + x.rival);
  const varHome = stats.varianzaPonderada(totalesHome, pesosHome, stats.mediaPonderada(totalesHome, pesosHome));
  const varAway = stats.varianzaPonderada(totalesAway, pesosAway, stats.mediaPonderada(totalesAway, pesosAway));
  const varianzaEstimada = (varHome !== null && varAway !== null) ? (varHome + varAway) / 2 : expectativaFinal;

  const ajusteDist = stats.ajustarDistribucion(expectativaFinal, varianzaEstimada);
  const semilla = stats.semillaDesdeTexto(`remates:${fixtureId}:${stats.MODEL_VERSION_REMATES}:${expectativaFinal.toFixed(4)}:${varianzaEstimada.toFixed(4)}`);
  const muestras = stats.simularDistribucion(ajusteDist, N_SIMULACIONES, semilla);
  const resumen = stats.resumenDistribucion(muestras);
  const histograma = stats.calcularHistograma(muestras);
  const { lineaJusta, lineas } = stats.calcularLineasYProbabilidades(muestras, resumen.media);

  const nEfectivoEquipos = stats.muestraEfectivaCombinada(stats.muestraEfectiva(pesosHome), stats.muestraEfectiva(pesosAway));
  const puntajeMuestra = Math.min(1, nEfectivoEquipos / 15);
  const confianzaScore = 0.7 * puntajeMuestra + 0.15 * (ajusteDist.sobredispersion ? 1 : 0.6) + 0.15 * (serieH2H.length ? 1 : 0.7);
  const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

  const factores = [];
  factores.push(`${fHome.n} partidos de ${fHome.nombreCondicion} considerados (de local hoy) — genera ${fHome.propios.toFixed(1)} remates/partido, permite ${fHome.permitidos.toFixed(1)}${fHome.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de local: ${fHome.nCondicion} partidos, ${fHome.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  factores.push(`${fAway.n} partidos considerados (de visitante hoy) — genera ${fAway.propios.toFixed(1)} remates/partido, permite ${fAway.permitidos.toFixed(1)}${fAway.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de visitante: ${fAway.nCondicion} partidos, ${fAway.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  if (h2hInfo) {
    factores.push(`H2H: ${h2hInfo.matches_used} enfrentamientos directos con datos, promedian ${h2hInfo.avg_shots_h2h} remates — se incorporó con un peso de ${(h2hInfo.weight_applied * 100).toFixed(0)}%.`);
  } else {
    factores.push("Sin enfrentamientos directos con datos de remates disponibles — no se aplicó ajuste de H2H.");
  }
  factores.push(`Sin ajuste de árbitro ni de clásico en este mercado — no hay evidencia de que influyan en el volumen de remates (a diferencia de faltas).`);
  factores.push(`Distribución elegida: ${ajusteDist.tipo === "binomial_negativa" ? "Binomial Negativa" : "Poisson"}.`);
  if (confianzaScore < 0.4) factores.push("Confianza reducida por insuficiencia de datos.");

  const historico = await obtenerHistoricoParaLineaJusta("remates", lineaJusta, lineas);

  return {
    fixtureId, market: "remates", model: "remates-negbinom-poisson", model_version: stats.MODEL_VERSION_REMATES,
    timestamp: new Date().toISOString(),
    expected_value: resumen.media, median: resumen.mediana, mode: resumen.moda, std_dev: resumen.desvio,
    percentiles: resumen.percentiles, fair_line: lineaJusta,
    distribution_type: ajusteDist.tipo, lines: lineas, distribution_histogram: histograma,
    confidence: historico
      ? { historico_pct: historico.porcentajeHistorico, historico_muestra: historico.muestra, historico_muestra_chica: historico.muestraChica, rango: historico.rango }
      : { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
    features_used: {
      home_shots_for_per_match: Number(fHome.propios.toFixed(2)),
      home_shots_against_per_match: Number(fHome.permitidos.toFixed(2)),
      away_shots_for_per_match: Number(fAway.propios.toFixed(2)),
      away_shots_against_per_match: Number(fAway.permitidos.toFixed(2)),
      reference_baseline: Number(referencia.toFixed(2)),
      home_condition_specific_sample: fHome.nCondicion, away_condition_specific_sample: fAway.nCondicion
    },
    data_window: {
      home_matches_used: fHome.n, away_matches_used: fAway.n,
      home_effective_sample: Number(stats.muestraEfectiva(pesosHome).toFixed(1)),
      away_effective_sample: Number(stats.muestraEfectiva(pesosAway).toFixed(1)),
      lambda_decay: lambda, window_requested: VENTANA_PARTIDOS, fuente: "base propia"
    },
    referee_adjustment: null,
    opponent_adjustment: { home_adjusted: Number(homeAjustadoPorRival.toFixed(2)), away_adjusted: Number(awayAjustadoPorRival.toFixed(2)) },
    h2h_adjustment: h2hInfo,
    venue_adjustment: null,
    context_adjustment: { is_derby: partidoEsDerbi, applied: false, note: "Etiquetado para análisis — todavía no ajusta el cálculo en este mercado." },
    context_info: null,
    explanation: factores,
    look_ahead_safe: true
  };
}

// ---------- Lectura de nuestra base propia ----------

async function obtenerHistorialEquipo(store, teamId, kickoffTime, limite) {
  const indice = await store.get(claveIndiceEquipo(teamId), { type: "json" }).catch(() => null) || [];
  const idsPasados = indice.filter(e => new Date(e.fecha).getTime() < kickoffTime).slice(0, limite).map(e => e.fixtureId);
  const partidos = await Promise.all(idsPasados.map(id => store.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos.filter(Boolean);
}

async function obtenerH2H(store, homeId, awayId, kickoffTime) {
  const indiceHome = await store.get(claveIndiceEquipo(homeId), { type: "json" }).catch(() => null) || [];
  const idsH2H = indiceHome
    .filter(e => String(e.rivalId) === String(awayId) && new Date(e.fecha).getTime() < kickoffTime)
    .slice(0, 20)
    .map(e => e.fixtureId);
  const partidos = await Promise.all(idsH2H.map(id => store.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos.filter(Boolean);
}

function valorRemates(statisticsEquipo) {
  if (!statisticsEquipo) return null;
  const entrada = statisticsEquipo.find(s => s.type === STAT_TIPO);
  return entrada && entrada.value !== null ? Number(entrada.value) : null;
}

function construirSerieRemates(partidosCompletos, teamId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const esLocal = String(item.teams.home.id) === String(teamId);
    const statsPropias = item.statistics.find(s => String(s.team.id) === String(teamId));
    const statsRival = item.statistics.find(s => String(s.team.id) !== String(teamId));
    const propios = valorRemates(statsPropias ? statsPropias.statistics : null);
    const rival = valorRemates(statsRival ? statsRival.statistics : null);
    if (propios === null || rival === null) return;
    serie.push({ fecha: item.fixture.date, propios, rival, esLocal });
  });
  return serie;
}

function construirSerieRematesTotal(partidosCompletos) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const vals = item.statistics.map(s => valorRemates(s.statistics)).filter(v => v !== null);
    if (vals.length < 2) return;
    serie.push({ fecha: item.fixture.date, total: vals[0] + vals[1] });
  });
  return serie;
}

function calcularTasasConLocalia(serie, kickoff, lambda, condicion) {
  if (!serie.length) return { n: 0, propios: null, permitidos: null, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };

  const pesosGeneral = stats.pesosDecaimiento(serie.map(x => x.fecha), kickoff, lambda);
  const propiosGeneral = stats.mediaPonderada(serie.map(x => x.propios), pesosGeneral);
  const permitidosGeneral = stats.mediaPonderada(serie.map(x => x.rival), pesosGeneral);

  const filtro = condicion === "local" ? x => x.esLocal : x => !x.esLocal;
  const serieCond = serie.filter(filtro);

  if (!serieCond.length) {
    return { n: serie.length, propios: propiosGeneral, permitidos: permitidosGeneral, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };
  }

  const pesosCond = stats.pesosDecaimiento(serieCond.map(x => x.fecha), kickoff, lambda);
  const nEfectivoCond = stats.muestraEfectiva(pesosCond);
  const propiosCond = stats.mediaPonderada(serieCond.map(x => x.propios), pesosCond);
  const permitidosCond = stats.mediaPonderada(serieCond.map(x => x.rival), pesosCond);

  const propios = stats.shrinkage(propiosCond, propiosGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);
  const permitidos = stats.shrinkage(permitidosCond, permitidosGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);

  return {
    n: serie.length, propios, permitidos, nCondicion: serieCond.length,
    nombreCondicion: condicion, usoShrinkage: nEfectivoCond < K_SHRINKAGE_LOCALIA * 2,
    nEfectivo: nEfectivoCond
  };
}

module.exports = { calcularPrediccion, valorRemates };
