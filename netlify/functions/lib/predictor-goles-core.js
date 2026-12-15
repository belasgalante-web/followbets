// Núcleo de cálculo del Predictor de Líneas — mercado Goles, v1.
//
// Diferencia estructural con Faltas/Remates/Tarjetas: acá NO alcanza con un solo
// "total esperado" — hace falta la expectativa de goles del LOCAL y del VISITANTE por
// separado (ataque y defensa de cada uno), porque el modelo de referencia académico
// para este mercado (Dixon-Coles, 1997) trabaja con una matriz de probabilidades
// local×visitante, no con un Poisson único sobre el total.
//
// Sin la corrección de correlación de Dixon-Coles (el parámetro rho para los resultados
// bajos: 0-0, 1-0, 0-1, 1-1) todavía — ese parámetro hay que estimarlo con datos
// propios, no importarlo de la literatura sin medir. Queda como primer candidato a
// sumar después de este backtest, mismo criterio que posesión en Remates.
//
// Sin árbitro (no hay relación conocida con la cantidad de goles) y sin ajuste de
// clásico (etiquetado para analizar, no aplicado — mismo criterio que Remates).

const { getStore } = require("@netlify/blobs");
const stats = require("./predictor-stats");
const { LIGAS_OBJETIVO, claveIndiceEquipo, claveIndiceLiga, claveFixture, esDerbi } = require("./partidos-comun");
const eloCore = require("./predictor-elo-core");
const fatigaCore = require("./predictor-fatiga-core");
const { obtenerHistoricoParaLineaJusta } = require("./calibracion-historica");

// Pesos del ensamble — redistribuidos desde el documento de referencia (Elo 20, xG 22,
// Localía 10, H2H 1, Forma 8, Fatiga 5 = 66 de 100 construible con nuestros datos) a
// que sumen 100 entre los 4 bloques que sí armamos como piezas de ensamble. Localía,
// H2H y Forma NO son bloques propios — viven adentro del bloque "goles reales" (ya
// hacían eso antes de este cambio), así que su peso queda agrupado ahí.
const PESO_XG = 22 / 66;         // 33.3%
const PESO_ELO = 20 / 66;        // 30.3%
const PESO_GOLES_REALES = (10 + 1 + 8) / 66; // 28.8% -- localía+H2H+forma, ya incluidos en el cálculo de goles reales
const PESO_FATIGA = 5 / 66;      // 7.6%
// Punto de partida a validar con backtest, como todo lo demás en este proyecto — no
// son verdades definitivas, son la redistribución de los pesos iniciales del documento.

const LAMBDA_DECAY_DEFAULT = 0.02;
const K_SHRINKAGE_LOCALIA = 6;
const K_SHRINKAGE_H2H = 6;
const K_SHRINKAGE_XG = 8; // mismo valor de partida que en Tiros al Arco, no validado todavía con datos propios
const N_SIMULACIONES = 10000;
const VENTANA_PARTIDOS = 40;
const MAX_GOLES_POR_EQUIPO = 8; // matriz 9x9 (0 a 8 goles cada uno) — cubre >99.9% de los casos reales

// Corrección de Dixon-Coles (1997) — el Poisson independiente subestima/sobreestima
// los 4 resultados de baja anotación (0-0, 1-0, 0-1, 1-1) porque en la realidad los
// goles del local y el visitante no son del todo independientes entre sí. rho es el
// parámetro que mide esa dependencia — NO se importa de la literatura sin medir, se
// estima con nuestros propios datos (ver predictor-dixon-coles-fit.js).
//
// A diferencia de un factor con shrinkage "natural" (como xG, donde la muestra efectiva
// se recalcula por partido), rho es una constante fija por liga — una vez estimada, se
// aplicaría con la misma fuerza siempre, sin ningún mecanismo que la frene si la
// estimación de origen fue ruidosa (y con pocas decenas de partidos, sí lo es: las
// curvas de verosimilitud que vimos en Serie A y La Liga tenían saltos bruscos, señal
// de ruido, no de una correlación real bien determinada). Por eso NO se aplica el rho
// estimado tal cual — se lo encoge hacia 0 según cuánta muestra tuvo esa estimación,
// mismo mecanismo de shrinkage que el resto del proyecto. Con poca muestra (como ahora),
// el rho aplicado queda cerca de 0 aunque el estimado no lo sea — y si en el futuro se
// vuelve a estimar con muchos más partidos, el mecanismo solo le permite pesar más.
const K_SHRINKAGE_RHO = 200; // deliberadamente alto — la señal es sutil y ruidosa con
// pocos cientos de partidos, hace falta bastante más evidencia que para H2H o localía
// antes de confiar en el número tal cual.

const RHO_POR_LIGA = {
  // Estimado con predictor-dixon-coles-fit.js el 06/09/2026. El rho aplicado en la
  // predicción NUNCA es este valor crudo — pasa por shrinkage hacia 0 según nMuestra
  // antes de usarse (ver calcularRhoAplicado). Con esta muestra (~80 partidos por
  // liga), el efecto real aplicado hoy es mínimo en las 4 — crece solo si se vuelve a
  // estimar más adelante con muchos más partidos y la señal sigue sosteniéndose.
  "128": { rho: -0.01, nMuestra: 80 }, // Liga Profesional Argentina
  "39": { rho: -0.15, nMuestra: 78 },  // Premier League
  "135": { rho: -0.05, nMuestra: 79 }, // Serie A
  "140": { rho: 0.17, nMuestra: 77 }   // La Liga
};

function calcularRhoAplicado(leagueId) {
  const datos = RHO_POR_LIGA[leagueId];
  if (!datos) return 0;
  return stats.shrinkage(datos.rho, 0, datos.nMuestra, K_SHRINKAGE_RHO);
}

function tauDixonColes(x, y, lambda, mu, rho) {
  if (x === 0 && y === 0) return 1 - (lambda * mu * rho);
  if (x === 0 && y === 1) return 1 + (lambda * rho);
  if (x === 1 && y === 0) return 1 + (mu * rho);
  if (x === 1 && y === 1) return 1 - rho;
  return 1;
}

function aplicarDixonColes(matrizBase, lambda, mu, rho) {
  if (!rho) return matrizBase; // rho=0 -> no hay nada que corregir, devolvemos la misma matriz
  const matriz = matrizBase.map(fila => fila.slice());
  for (let x = 0; x <= 1; x++) {
    for (let y = 0; y <= 1; y++) {
      if (matriz[x] && matriz[x][y] !== undefined) {
        matriz[x][y] *= tauDixonColes(x, y, lambda, mu, rho);
      }
    }
  }
  // Renormalizamos: tocar 4 celdas corre la suma total un poquito, hay que devolverla a 1.
  let suma = 0;
  for (let h = 0; h < matriz.length; h++) for (let a = 0; a < matriz[h].length; a++) suma += matriz[h][a];
  for (let h = 0; h < matriz.length; h++) for (let a = 0; a < matriz[h].length; a++) matriz[h][a] /= suma;
  return matriz;
}

// Núcleo genérico: dado el historial de dos equipos y su H2H (en la unidad que sea —
// goles reales o xG), calcula las expectativas ajustadas por localía+rival+H2H. Se usa
// DOS VECES: una con la serie de goles reales, otra con la serie de xG — cada una un
// modelo completo aparte, no mezclados entre sí (ver nota de cabecera sobre el
// ensamble). Antes esto vivía mezclado dentro de un solo cálculo; se separó para poder
// ensamblar xG como bloque propio del 33% en vez de una mezcla fija adentro de goles.
function calcularExpectativasGenerico(serieHome, serieAway, serieH2H, kickoff, lambda, factorLocaliaLiga, kShrinkageH2H) {
  const fHome = calcularTasasConLocalia(serieHome, kickoff, lambda, "local", factorLocaliaLiga);
  const fAway = calcularTasasConLocalia(serieAway, kickoff, lambda, "visitante", factorLocaliaLiga);

  if (!fHome.n || !fAway.n) return { error: true, fHome, fAway };

  const referencia = (fHome.propios + fAway.propios + fHome.recibidos + fAway.recibidos) / 4;
  let exp_home = fHome.propios * (fAway.recibidos / referencia);
  let exp_away = fAway.propios * (fHome.recibidos / referencia);

  let h2hInfo = null;
  if (serieH2H.length) {
    const pesosH2H = stats.pesosDecaimiento(serieH2H.map(x => x.fecha), kickoff, lambda);
    const nH2HEfectivo = stats.muestraEfectiva(pesosH2H);
    const promHomeH2H = stats.mediaPonderada(serieH2H.map(x => x.valorHomeId), pesosH2H);
    const promAwayH2H = stats.mediaPonderada(serieH2H.map(x => x.valorAwayId), pesosH2H);
    exp_home = stats.shrinkage(promHomeH2H, exp_home, nH2HEfectivo, kShrinkageH2H);
    exp_away = stats.shrinkage(promAwayH2H, exp_away, nH2HEfectivo, kShrinkageH2H);
    h2hInfo = {
      matches_used: serieH2H.length, effective_sample: Number(nH2HEfectivo.toFixed(1)),
      weight_applied: Number((nH2HEfectivo / (nH2HEfectivo + kShrinkageH2H)).toFixed(2))
    };
  }

  return { error: false, exp_home, exp_away, fHome, fAway, referencia, h2hInfo };
}

// Compartido con predictor-resultado-core.js — ambos mercados necesitan exactamente la
// misma matriz local×visitante, calculada una sola vez, no reimplementada dos veces.
//
// ENSAMBLE (siguiendo el documento de referencia, pesos redistribuidos entre lo que
// podemos construir con nuestros datos — ver notas de la sesión): el TOTAL de goles
// esperado sale solo de goles-reales y xG (Elo y Fatiga no opinan sobre el total, solo
// sobre el margen); el MARGEN sale de los cuatro bloques: goles-reales (con
// localía/H2H/forma ya adentro), xG, Elo, y Fatiga.
async function calcularExpectativasYMatriz({ fixtureId, homeId, awayId, kickoff, leagueId, market, modelVersion, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride, pesosOverride }) {
  if (leagueId && !LIGAS_OBJETIVO.includes(Number(leagueId))) {
    return {
      fixtureId, market, model_version: modelVersion,
      error: "liga_no_soportada",
      message: "El Predictor de Líneas solo está disponible para Liga Profesional Argentina, Premier League, Serie A y La Liga por ahora."
    };
  }
  const usarXgFinal = usarXg !== "no";
  const usarFactorLocaliaFinal = usarFactorLocalia !== "no";
  const usarEloFinal = usarElo !== "no";
  const usarFatigaFinal = usarFatiga !== "no";
  const usarH2HFinal = usarH2H !== "no"; // por defecto SÍ se usa — parámetro de diagnóstico para medir su aporte real

  const kickoffTime = new Date(kickoff).getTime();
  const lambda = (lambdaOverride !== undefined && lambdaOverride !== null && lambdaOverride !== "") ? Number(lambdaOverride) : LAMBDA_DECAY_DEFAULT;
  // Pesos del ensamble, overrideables para la búsqueda de recalibración (predictor-backtest-*-iniciar).
  // Se pueden pasar parciales — lo que no venga en pesosOverride usa el valor de siempre. El
  // resto del cálculo ya renormaliza según qué señales estén realmente disponibles para cada
  // partido puntual, así que estos números NO necesitan sumar 1: son pesos relativos.
  const ov = pesosOverride || {};
  const pesoXgR = (ov.xg !== undefined && ov.xg !== null && ov.xg !== "") ? Number(ov.xg) : PESO_XG;
  const pesoEloR = (ov.elo !== undefined && ov.elo !== null && ov.elo !== "") ? Number(ov.elo) : PESO_ELO;
  const pesoGolesRealesR = (ov.golesReales !== undefined && ov.golesReales !== null && ov.golesReales !== "") ? Number(ov.golesReales) : PESO_GOLES_REALES;
  const pesoFatigaR = (ov.fatiga !== undefined && ov.fatiga !== null && ov.fatiga !== "") ? Number(ov.fatiga) : PESO_FATIGA;
  const partidoEsDerbi = esDerbi(homeId, awayId);
  const storePartidos = getStore("partidos-completos");

  const [pasadosHome, pasadosAway, pasadosH2H, factorLocaliaLiga] = await Promise.all([
    obtenerHistorialEquipo(storePartidos, homeId, kickoffTime, VENTANA_PARTIDOS),
    obtenerHistorialEquipo(storePartidos, awayId, kickoffTime, VENTANA_PARTIDOS),
    usarH2HFinal ? obtenerH2H(storePartidos, homeId, awayId, kickoffTime) : Promise.resolve([]),
    usarFactorLocaliaFinal ? calcularFactorLocaliaLiga(storePartidos, leagueId, kickoffTime) : Promise.resolve(null)
  ]);

  const serieHome = construirSerieGoles(pasadosHome, homeId);
  const serieAway = construirSerieGoles(pasadosAway, awayId);
  const serieH2H = construirSerieGolesH2H(pasadosH2H, homeId, awayId).map(x => ({ fecha: x.fecha, valorHomeId: x.golesHomeId, valorAwayId: x.golesAwayId }));

  const base = calcularExpectativasGenerico(serieHome, serieAway, serieH2H, kickoff, lambda, factorLocaliaLiga, K_SHRINKAGE_H2H);
  if (base.error) {
    return {
      fixtureId, market, model_version: modelVersion,
      error: "insufficient_data",
      message: "No hay suficientes partidos con datos de goles para uno de los dos equipos en nuestra base todavía.",
      data_window: { home_matches_used: base.fHome.n, away_matches_used: base.fAway.n }
    };
  }
  const { fHome, fAway, referencia, h2hInfo } = base;
  let homeExpGoles = base.exp_home, awayExpGoles = base.exp_away;

  // ---- xG: modelo COMPLETO aparte (no mezclado adentro de goles reales) — mismo
  // esqueleto (localía+rival+H2H), corriendo con xG de punta a punta.
  let xgInfo = null, homeExpXg = null, awayExpXg = null;
  if (usarXgFinal) {
    const serieHomeXg = construirSerieXg(pasadosHome, homeId);
    const serieAwayXg = construirSerieXg(pasadosAway, awayId);
    const serieH2HXg = construirSerieXgH2H(pasadosH2H, homeId, awayId);
    const baseXg = calcularExpectativasGenerico(serieHomeXg, serieAwayXg, serieH2HXg, kickoff, lambda, factorLocaliaLiga, K_SHRINKAGE_H2H);
    if (!baseXg.error) {
      homeExpXg = baseXg.exp_home; awayExpXg = baseXg.exp_away;
      xgInfo = { home_expected: Number(homeExpXg.toFixed(3)), away_expected: Number(awayExpXg.toFixed(3)), home_n: baseXg.fHome.n, away_n: baseXg.fAway.n };
    }
  }

  // ---- Elo: fuerza estructural — solo margen.
  let eloInfo = null, margenElo = null;
  if (usarEloFinal && leagueId) {
    const eloResultado = await eloCore.calcularEloParaPartido(storePartidos, leagueId, homeId, awayId, kickoffTime);
    if (eloResultado) { margenElo = eloResultado.margen_goles_implicado; eloInfo = eloResultado; }
  }

  // ---- Fatiga: descanso relativo — solo margen.
  let fatigaInfo = null, margenFatiga = null;
  if (usarFatigaFinal) {
    const fatigaResultado = await fatigaCore.calcularFatigaParaPartido(storePartidos, homeId, awayId, kickoffTime);
    if (fatigaResultado) { margenFatiga = fatigaResultado.margen_goles_implicado; fatigaInfo = fatigaResultado; }
  }

  // ---- Ensamble: total sale de goles-reales + xG (los únicos con opinión sobre el
  // total); margen sale de los cuatro bloques disponibles, renormalizando los pesos
  // según qué señales realmente estén disponibles para ESTE partido puntual (por
  // ejemplo, si no hay Elo por falta de muestra de liga, su 30.3% se reparte entre las
  // que sí están, no se pierde silenciosamente).
  const margenGoles = homeExpGoles - awayExpGoles;
  const totalGoles = homeExpGoles + awayExpGoles;
  let homeExp, awayExp, ensambleInfo;

  if (homeExpXg !== null) {
    const margenXg = homeExpXg - awayExpXg;
    const totalXg = homeExpXg + awayExpXg;
    const pesoTotalGoles = pesoGolesRealesR / (pesoGolesRealesR + pesoXgR);
    const pesoTotalXg = pesoXgR / (pesoGolesRealesR + pesoXgR);
    const totalFinal = pesoTotalGoles * totalGoles + pesoTotalXg * totalXg;

    const bloquesMargen = [{ peso: pesoGolesRealesR, valor: margenGoles }, { peso: pesoXgR, valor: margenXg }];
    if (margenElo !== null) bloquesMargen.push({ peso: pesoEloR, valor: margenElo });
    if (margenFatiga !== null) bloquesMargen.push({ peso: pesoFatigaR, valor: margenFatiga });
    const pesoTotal = bloquesMargen.reduce((a, b) => a + b.peso, 0);
    const margenFinal = bloquesMargen.reduce((a, b) => a + (b.peso / pesoTotal) * b.valor, 0);

    homeExp = Math.max(0.15, (totalFinal + margenFinal) / 2);
    awayExp = Math.max(0.15, (totalFinal - margenFinal) / 2);
    ensambleInfo = {
      pesos_usados: {
        goles_reales: Number((pesoTotalGoles).toFixed(3)), xg: Number((pesoTotalXg).toFixed(3)),
        elo_en_margen: margenElo !== null ? Number((pesoEloR / pesoTotal).toFixed(3)) : 0,
        fatiga_en_margen: margenFatiga !== null ? Number((pesoFatigaR / pesoTotal).toFixed(3)) : 0
      },
      margen_goles_reales: Number(margenGoles.toFixed(3)), margen_xg: Number(margenXg.toFixed(3)),
      margen_elo: margenElo !== null ? Number(margenElo.toFixed(3)) : null,
      margen_fatiga: margenFatiga !== null ? Number(margenFatiga.toFixed(3)) : null,
      margen_final: Number(margenFinal.toFixed(3)), total_final: Number(totalFinal.toFixed(3))
    };
  } else {
    // Sin xG disponible: el total sale solo de goles reales, y el margen se reparte
    // entre goles-reales + lo que esté disponible de Elo/Fatiga.
    const bloquesMargen = [{ peso: pesoGolesRealesR, valor: margenGoles }];
    if (margenElo !== null) bloquesMargen.push({ peso: pesoEloR, valor: margenElo });
    if (margenFatiga !== null) bloquesMargen.push({ peso: pesoFatigaR, valor: margenFatiga });
    const pesoTotal = bloquesMargen.reduce((a, b) => a + b.peso, 0);
    const margenFinal = bloquesMargen.reduce((a, b) => a + (b.peso / pesoTotal) * b.valor, 0);
    homeExp = Math.max(0.15, (totalGoles + margenFinal) / 2);
    awayExp = Math.max(0.15, (totalGoles - margenFinal) / 2);
    ensambleInfo = { pesos_usados: { goles_reales: 1, xg: 0 }, margen_final: Number(margenFinal.toFixed(3)), total_final: Number(totalGoles.toFixed(3)) };
  }

  // ---- Matriz de probabilidades local×visitante (Poisson independiente, corregido
  // con Dixon-Coles a continuación) ----
  const probsHome = poissonPMF(homeExp, MAX_GOLES_POR_EQUIPO);
  const probsAway = poissonPMF(awayExp, MAX_GOLES_POR_EQUIPO);
  const matriz0 = []; // matriz[h][a] = P(local=h, visitante=a), antes de Dixon-Coles
  for (let h = 0; h <= MAX_GOLES_POR_EQUIPO; h++) {
    const fila = [];
    for (let a = 0; a <= MAX_GOLES_POR_EQUIPO; a++) {
      fila.push(probsHome[h] * probsAway[a]);
    }
    matriz0.push(fila);
  }
  const rhoLiga = calcularRhoAplicado(leagueId);
  const matriz = aplicarDixonColes(matriz0, homeExp, awayExp, rhoLiga);

  return { fHome, fAway, homeExp, awayExp, matriz, h2hInfo, partidoEsDerbi, referencia, serieHome, serieAway, serieH2H, xgInfo, rhoLiga, factorLocaliaLiga, eloInfo, fatigaInfo, ensambleInfo };
}

async function calcularPrediccion({ fixtureId, homeId, awayId, kickoff, leagueId, headers, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride, pesosOverride }) {
  const base = await calcularExpectativasYMatriz({
    fixtureId, homeId, awayId, kickoff, leagueId, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride, pesosOverride,
    market: "goles", modelVersion: stats.MODEL_VERSION_GOLES
  });
  if (base.error) return base;
  const { fHome, fAway, homeExp, awayExp, matriz, h2hInfo, partidoEsDerbi, serieHome, serieAway, serieH2H, referencia, xgInfo, rhoLiga, factorLocaliaLiga, eloInfo, fatigaInfo, ensambleInfo } = base;
  const lambda = LAMBDA_DECAY_DEFAULT;

  // Distribución del TOTAL (suma de las diagonales de la matriz)
  const totalMax = MAX_GOLES_POR_EQUIPO * 2;
  const probsTotalPorValor = new Array(totalMax + 1).fill(0);
  for (let h = 0; h <= MAX_GOLES_POR_EQUIPO; h++) {
    for (let a = 0; a <= MAX_GOLES_POR_EQUIPO; a++) {
      probsTotalPorValor[h + a] += matriz[h][a];
    }
  }
  const valoresTotal = probsTotalPorValor.map((_, i) => i);

  const semilla = stats.semillaDesdeTexto(`goles:${fixtureId}:${stats.MODEL_VERSION_GOLES}:${homeExp.toFixed(4)}:${awayExp.toFixed(4)}`);
  const muestras = stats.muestrearDesdePMF(valoresTotal, probsTotalPorValor, N_SIMULACIONES, semilla);
  const resumen = stats.resumenDistribucion(muestras);
  const histograma = stats.calcularHistograma(muestras);
  const { lineaJusta, lineas } = stats.calcularLineasYProbabilidades(muestras, resumen.media);

  const pesosHome = stats.pesosDecaimiento(serieHome.map(x => x.fecha), kickoff, lambda);
  const pesosAway = stats.pesosDecaimiento(serieAway.map(x => x.fecha), kickoff, lambda);
  const nEfectivoEquipos = stats.muestraEfectivaCombinada(stats.muestraEfectiva(pesosHome), stats.muestraEfectiva(pesosAway));
  const puntajeMuestra = Math.min(1, nEfectivoEquipos / 15);
  const confianzaScore = 0.75 * puntajeMuestra + 0.25 * (serieH2H.length ? 1 : 0.7);
  const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

  const factores = [];
  factores.push(`${fHome.n} partidos de ${fHome.nombreCondicion} considerados (de local hoy) — hace ${fHome.propios.toFixed(2)} goles/partido, recibe ${fHome.recibidos.toFixed(2)}${fHome.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de local: ${fHome.nCondicion} partidos, ${fHome.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  factores.push(`${fAway.n} partidos considerados (de visitante hoy) — hace ${fAway.propios.toFixed(2)} goles/partido, recibe ${fAway.recibidos.toFixed(2)}${fAway.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de visitante: ${fAway.nCondicion} partidos, ${fAway.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  if (h2hInfo) {
    factores.push(`H2H: ${h2hInfo.matches_used} enfrentamientos directos con datos — se incorporó con un peso de ${(h2hInfo.weight_applied * 100).toFixed(0)}%.`);
  } else {
    factores.push("Sin enfrentamientos directos con datos disponibles — no se aplicó ajuste de H2H.");
  }
  if (xgInfo) {
    factores.push(`xG considerado como modelo COMPLETO aparte (no mezclado adentro del de goles reales) — esperado local ${xgInfo.home_expected}, visitante ${xgInfo.away_expected}, con ${xgInfo.home_n}/${xgInfo.away_n} partidos de muestra.`);
  }
  if (factorLocaliaLiga && factorLocaliaLiga.nMuestra >= 20) {
    factores.push(`Ventaja de localía de la liga considerada al ajustar por poca muestra propia — local anota en promedio un factor de ${factorLocaliaLiga.factorLocal.toFixed(2)}x sobre el general (medido con ${factorLocaliaLiga.nMuestra} partidos propios).`);
  }
  if (eloInfo) {
    factores.push(`Elo considerado como señal de fuerza estructural — rating local ${eloInfo.rating_home}, visitante ${eloInfo.rating_away}, calculado con ${eloInfo.n_partidos_liga_usados} partidos de la liga.`);
  }
  if (fatigaInfo) {
    factores.push(`Fatiga considerada — descanso de ${fatigaInfo.dias_descanso_home} días para el local, ${fatigaInfo.dias_descanso_away} para el visitante.`);
  }
  if (ensambleInfo) {
    factores.push(`Ensamble: total de goles combinado ${(ensambleInfo.pesos_usados.goles_reales * 100).toFixed(0)}% goles reales / ${(ensambleInfo.pesos_usados.xg * 100).toFixed(0)}% xG. Margen combinado con Elo (${(ensambleInfo.pesos_usados.elo_en_margen * 100).toFixed(0)}%) y Fatiga (${(ensambleInfo.pesos_usados.fatiga_en_margen * 100).toFixed(0)}%) cuando estuvieron disponibles. Pesos redistribuidos desde el documento de referencia sobre lo que podemos construir con nuestros datos — punto de partida a validar con backtest, no verdades fijas.`);
  }
  factores.push("Sin ajuste de árbitro ni de clásico en este mercado — no hay evidencia de que influyan en la cantidad de goles.");
  factores.push(rhoLiga
    ? `Corrección de Dixon-Coles aplicada para los resultados bajos (0-0, 1-0, 0-1, 1-1), con ρ=${rhoLiga.toFixed(3)} estimado con datos propios de esta liga.`
    : "Sin corrección de correlación (Dixon-Coles) todavía para esta liga — pendiente de estimar con datos propios.");
  if (confianzaScore < 0.4) factores.push("Confianza reducida por insuficiencia de datos.");

  const historico = await obtenerHistoricoParaLineaJusta("goles", lineaJusta, lineas);

  return {
    fixtureId, market: "goles", model: "goles-poisson-bivariado", model_version: stats.MODEL_VERSION_GOLES,
    timestamp: new Date().toISOString(),
    expected_value: resumen.media, median: resumen.mediana, mode: resumen.moda, std_dev: resumen.desvio,
    percentiles: resumen.percentiles, fair_line: lineaJusta,
    distribution_type: "poisson_bivariado", lines: lineas, distribution_histogram: histograma,
    confidence: historico
      ? { historico_pct: historico.porcentajeHistorico, historico_muestra: historico.muestra, historico_muestra_chica: historico.muestraChica, rango: historico.rango }
      : { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
    features_used: {
      home_goals_expected: Number(homeExp.toFixed(3)), away_goals_expected: Number(awayExp.toFixed(3)),
      home_goals_for_per_match: Number(fHome.propios.toFixed(2)), home_goals_against_per_match: Number(fHome.recibidos.toFixed(2)),
      away_goals_for_per_match: Number(fAway.propios.toFixed(2)), away_goals_against_per_match: Number(fAway.recibidos.toFixed(2)),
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
    opponent_adjustment: { home_adjusted: Number(homeExp.toFixed(2)), away_adjusted: Number(awayExp.toFixed(2)) },
    h2h_adjustment: h2hInfo,
    xg_adjustment: xgInfo,
    elo_adjustment: eloInfo,
    fatiga_adjustment: fatigaInfo,
    ensamble: ensambleInfo,
    venue_adjustment: null,
    context_adjustment: { is_derby: partidoEsDerbi, derby_list_scope: "Argentina, Inglaterra, Italia, España", applied: false },
    context_info: null,
    explanation: factores,
    look_ahead_safe: true
  };
}

// ---------- Poisson exacto (no muestreado) para armar la matriz local×visitante ----------
function poissonPMF(lambda, maxK) {
  const pmf = [];
  const expNegLambda = Math.exp(-lambda);
  let factorial = 1;
  for (let k = 0; k <= maxK; k++) {
    if (k > 0) factorial *= k;
    pmf.push((Math.pow(lambda, k) * expNegLambda) / factorial);
  }
  // La cola que se corta en maxK se le suma al último balde, para que sume 1 exacto.
  const suma = pmf.reduce((a, b) => a + b, 0);
  pmf[maxK] += Math.max(0, 1 - suma);
  return pmf;
}

// ---------- Lectura de nuestra base propia ----------

// Factor de localía de la LIGA (no del equipo) — cuánto más/menos se espera anotar de
// local que el promedio general, medido con nuestros propios datos (índice de liga, ya
// tiene golesHome/golesAway, no hace falta traer cada partido completo). Se usa como
// destino del shrinkage en vez del promedio mezclado del equipo — ver nota en
// calcularTasasConLocalia sobre por qué esto importa.
const VENTANA_FACTOR_LOCALIA = 300;
// El factor de localía mide cuánto MEJOR rinde un equipo específicamente por jugar de
// local — NO cuánto ganan en general los equipos que jugaron de local en la muestra
// (esas dos cosas se confundían antes: un equipo dominante que gana igual de local y
// de visitante inflaba el promedio de "local" sin que eso fuera realmente ventaja de
// localía, y diluía la señal real para equipos parejos).
//
// Por eso: para CADA equipo con muestra propia suficiente, calculamos su propio ratio
// (lo que promedia de local ÷ lo que promedia en general) — y recién ahí promediamos
// esos ratios entre los equipos de la liga. Un equipo fuerte que gana igual en los dos
// lados aporta un ratio cercano a 1 (ninguna ventaja de localía específica), no infla
// el número solo por ser fuerte.
async function calcularFactorLocaliaLiga(store, leagueId, kickoffTime) {
  const indice = await store.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null) || [];
  const partidos = indice
    .filter(e => new Date(e.fecha).getTime() < kickoffTime && e.golesHome !== null && e.golesHome !== undefined && e.golesAway !== null && e.golesAway !== undefined && e.homeId && e.awayId)
    .slice(0, VENTANA_FACTOR_LOCALIA);
  if (partidos.length < 20) return { factorLocal: 1, factorVisitante: 1, nMuestra: partidos.length };

  const statsEquipo = {};
  const acumular = (teamId, goles, esLocal) => {
    if (!statsEquipo[teamId]) statsEquipo[teamId] = { sumaLocal: 0, nLocal: 0, sumaVisitante: 0, nVisitante: 0, sumaTotal: 0, nTotal: 0 };
    const s = statsEquipo[teamId];
    if (esLocal) { s.sumaLocal += goles; s.nLocal++; } else { s.sumaVisitante += goles; s.nVisitante++; }
    s.sumaTotal += goles; s.nTotal++;
  };
  partidos.forEach(p => {
    acumular(p.homeId, p.golesHome, true);
    acumular(p.awayId, p.golesAway, false);
  });

  const MIN_MUESTRA_EQUIPO = 5; // mínimo de partidos DE LOCAL (o de visitante) propios para que el equipo entre al promedio
  const ratiosLocal = [], ratiosVisitante = [];
  Object.values(statsEquipo).forEach(s => {
    if (s.nTotal < MIN_MUESTRA_EQUIPO * 2) return; // sin suficiente muestra general, su propio promedio general no es confiable como referencia
    const promGeneral = s.sumaTotal / s.nTotal;
    if (!promGeneral) return;
    if (s.nLocal >= MIN_MUESTRA_EQUIPO) ratiosLocal.push((s.sumaLocal / s.nLocal) / promGeneral);
    if (s.nVisitante >= MIN_MUESTRA_EQUIPO) ratiosVisitante.push((s.sumaVisitante / s.nVisitante) / promGeneral);
  });

  // Con pocos equipos aportando su propio ratio, el promedio entre ratios queda tan
  // poco confiable como el problema que estamos arreglando — en ese caso, no corregimos.
  if (ratiosLocal.length < 5 || ratiosVisitante.length < 5) return { factorLocal: 1, factorVisitante: 1, nMuestra: partidos.length };

  const factorLocal = ratiosLocal.reduce((a, r) => a + r, 0) / ratiosLocal.length;
  const factorVisitante = ratiosVisitante.reduce((a, r) => a + r, 0) / ratiosVisitante.length;

  return {
    factorLocal: Number(factorLocal.toFixed(4)), factorVisitante: Number(factorVisitante.toFixed(4)),
    nMuestra: partidos.length, nEquiposConsiderados: Math.max(ratiosLocal.length, ratiosVisitante.length)
  };
}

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

// A partir de partidos completos, arma la serie de goles a favor/en contra de un equipo.
function construirSerieGoles(partidosCompletos, teamId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.goals || item.goals.home === null || item.goals.away === null) return;
    const esLocal = String(item.teams.home.id) === String(teamId);
    const propios = esLocal ? item.goals.home : item.goals.away;
    const rival = esLocal ? item.goals.away : item.goals.home;
    serie.push({ fecha: item.fixture.date, propios, rival, esLocal });
  });
  return serie;
}

// xG viene de "statistics" (por equipo), no de "goals" (que es el resultado real) — es
// un array separado, con su propia cobertura incompleta caso por caso.
function construirSerieXg(partidosCompletos, teamId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const esLocal = String(item.teams.home.id) === String(teamId);
    const statsPropias = item.statistics.find(s => String(s.team.id) === String(teamId));
    const statsRival = item.statistics.find(s => String(s.team.id) !== String(teamId));
    const valorXg = (statsEquipo) => {
      if (!statsEquipo) return null;
      const entrada = statsEquipo.find(s => s.type === "expected_goals");
      return entrada && entrada.value !== null ? Number(entrada.value) : null;
    };
    const propios = valorXg(statsPropias ? statsPropias.statistics : null);
    const rival = valorXg(statsRival ? statsRival.statistics : null);
    if (propios === null || rival === null) return;
    serie.push({ fecha: item.fixture.date, propios, rival, esLocal });
  });
  return serie;
}

// H2H de xG (mismo patrón que construirSerieGolesH2H, pero con expected_goals) — cada
// partido pasado, sin importar quién jugó de local en ESE partido.
function construirSerieXgH2H(partidosCompletos, homeId, awayId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const homeIdJugoDeLocal = String(item.teams.home.id) === String(homeId);
    const statsHomeIdEquipo = item.statistics.find(s => String(s.team.id) === String(homeId));
    const statsAwayIdEquipo = item.statistics.find(s => String(s.team.id) === String(awayId));
    const valorXg = (statsEquipo) => {
      if (!statsEquipo) return null;
      const entrada = statsEquipo.statistics.find(s => s.type === "expected_goals");
      return entrada && entrada.value !== null ? Number(entrada.value) : null;
    };
    const valorHomeId = valorXg(statsHomeIdEquipo);
    const valorAwayId = valorXg(statsAwayIdEquipo);
    if (valorHomeId === null || valorAwayId === null) return;
    serie.push({ fecha: item.fixture.date, valorHomeId, valorAwayId });
  });
  return serie;
}

// H2H: goles de CADA equipo (homeId/awayId de HOY) en cada enfrentamiento pasado —
// cuidado, en el partido pasado cualquiera de los dos pudo haber jugado de local o de
// visitante, no asumimos que la localía se repite.
function construirSerieGolesH2H(partidosCompletos, homeId, awayId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.goals || item.goals.home === null || item.goals.away === null) return;
    const homeIdJugoDeLocal = String(item.teams.home.id) === String(homeId);
    const golesHomeId = homeIdJugoDeLocal ? item.goals.home : item.goals.away;
    const golesAwayId = homeIdJugoDeLocal ? item.goals.away : item.goals.home;
    serie.push({ fecha: item.fixture.date, golesHomeId, golesAwayId });
  });
  return serie;
}

function calcularTasasConLocalia(serie, kickoff, lambda, condicion, factorLocalia) {
  if (!serie.length) return { n: 0, propios: null, recibidos: null, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };

  const pesosGeneral = stats.pesosDecaimiento(serie.map(x => x.fecha), kickoff, lambda);
  const propiosGeneral = stats.mediaPonderada(serie.map(x => x.propios), pesosGeneral);
  const recibidosGeneral = stats.mediaPonderada(serie.map(x => x.rival), pesosGeneral);

  const filtro = condicion === "local" ? x => x.esLocal : x => !x.esLocal;
  const serieCond = serie.filter(filtro);

  // El promedio general mezcla local+visitante, así que por definición no tiene la
  // ventaja/desventaja de localía — encoger directamente hacia él diluye esa ventaja
  // justo cuando hay poca muestra de la condición (que es cuando más se necesita).
  // Se corrige el destino del shrinkage con el factor de liga: lo que ESPERAMOS que
  // este equipo haga de local, dado lo que hace en general, no lo que hace en general
  // sin distinguir dónde jugó.
  const factorPropios = condicion === "local" ? (factorLocalia ? factorLocalia.factorLocal : 1) : (factorLocalia ? factorLocalia.factorVisitante : 1);
  const factorRecibidos = condicion === "local" ? (factorLocalia ? factorLocalia.factorVisitante : 1) : (factorLocalia ? factorLocalia.factorLocal : 1);
  const propiosGeneralAjustado = propiosGeneral * factorPropios;
  const recibidosGeneralAjustado = recibidosGeneral * factorRecibidos;

  if (!serieCond.length) {
    return { n: serie.length, propios: propiosGeneralAjustado, recibidos: recibidosGeneralAjustado, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };
  }

  const pesosCond = stats.pesosDecaimiento(serieCond.map(x => x.fecha), kickoff, lambda);
  const nEfectivoCond = stats.muestraEfectiva(pesosCond);
  const propiosCond = stats.mediaPonderada(serieCond.map(x => x.propios), pesosCond);
  const recibidosCond = stats.mediaPonderada(serieCond.map(x => x.rival), pesosCond);

  const propios = stats.shrinkage(propiosCond, propiosGeneralAjustado, nEfectivoCond, K_SHRINKAGE_LOCALIA);
  const recibidos = stats.shrinkage(recibidosCond, recibidosGeneralAjustado, nEfectivoCond, K_SHRINKAGE_LOCALIA);

  return {
    n: serie.length, propios, recibidos, nCondicion: serieCond.length,
    nombreCondicion: condicion, usoShrinkage: nEfectivoCond < K_SHRINKAGE_LOCALIA * 2,
    nEfectivo: nEfectivoCond
  };
}

module.exports = { calcularPrediccion, construirSerieGoles, calcularExpectativasYMatriz, tauDixonColes, aplicarDixonColes, RHO_POR_LIGA, calcularRhoAplicado, calcularFactorLocaliaLiga };
