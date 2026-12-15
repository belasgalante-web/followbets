// Núcleo de cálculo del Predictor de Líneas — mercado Tarjetas, v1.
//
// Regla de puntos, confirmada con 4 partidos reales (no supuesta):
// - Amarilla = 1 punto.
// - Roja directa (sin 2 amarillas previas de ese jugador en el partido) = 2 puntos.
// - Roja que sigue a la 2ª amarilla del mismo jugador = 1 punto (no 2), para que la
//   secuencia amarilla+amarilla+roja sume 3 en total (regla de la casa de apuestas).
// - Tarjetas a DT o a jugadores fuera de cancha: confirmado con 2 casos reales que la
//   API ni siquiera las incluye en el array de eventos — no hace falta filtrarlas
//   nosotros, ya vienen afuera.
//
// Estructura igual a Faltas (rival + localía + H2H + árbitro con cascada + ajuste de
// clásico) — a diferencia de Remates, acá SÍ tiene sentido el árbitro (es el factor
// más asociado a cuántas tarjetas hay) y el clásico (más intensidad, más tarjetas).
//
// El promedio del árbitro usa la Opción A acordada: amarillas×1 + rojas×2, sin el
// ajuste exacto de doble-amarilla (esa distinción vive en el store de árbitros, que
// todavía guarda cuentas crudas, no puntos) — aproximación aceptada a sabiendas,
// pendiente de mejora si el backtest muestra que el árbitro pesa más de lo esperado.

const { getStore } = require("@netlify/blobs");
const { resolverClave } = require("./arbitros-comun");
const MAPEO = require("./arbitros-mapeo");
const stats = require("./predictor-stats");
const { LIGAS_OBJETIVO, claveIndiceEquipo, claveFixture, esDerbi } = require("./partidos-comun");
const { obtenerHistoricoParaLineaJusta } = require("./calibracion-historica");

const LAMBDA_DECAY_DEFAULT = 0.02;
const K_SHRINKAGE_ARBITRO = 10;
const K_SHRINKAGE_LOCALIA = 6;
const K_SHRINKAGE_H2H = 6;
const K_SHRINKAGE_ARBITRO_DERBI = 4;
const K_SHRINKAGE_ARBITRO_COMP = 5;
const N_SIMULACIONES = 10000;
const VENTANA_PARTIDOS = 40;

async function calcularPrediccion({ fixtureId, homeId, awayId, kickoff, referee, leagueId, headers, lambdaOverride, usarH2H }) {
  if (leagueId && !LIGAS_OBJETIVO.includes(Number(leagueId))) {
    return {
      fixtureId, market: "tarjetas", model_version: stats.MODEL_VERSION_TARJETAS,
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

  const serieHome = construirSerieTarjetas(pasadosHome, homeId);
  const serieAway = construirSerieTarjetas(pasadosAway, awayId);
  const serieH2H = (usarH2H === "no") ? [] : construirSerieTarjetasTotal(pasadosH2H);

  let serieArbitro = [], serieArbitroDerbi = [], serieArbitroCompetencia = [];
  let arbitroNombreMostrar = null, arbitroMapeado = false;
  if (referee) {
    const nombreCrudo = referee.split(",")[0].trim();
    const { clave, mapeado } = resolverClave(nombreCrudo);
    arbitroMapeado = mapeado;
    arbitroNombreMostrar = mapeado ? MAPEO[clave.replace("arbitro:", "")][0] : nombreCrudo;
    const arbStore = getStore("arbitros");
    try {
      const historialArbCompleto = await arbStore.get(clave, { type: "json" }) || [];
      const conDatos = historialArbCompleto.filter(pp =>
        pp.tarjetasAmarillasLocal !== null && pp.tarjetasAmarillasLocal !== undefined &&
        pp.tarjetasAmarillasVisitante !== null && pp.tarjetasAmarillasVisitante !== undefined &&
        new Date(pp.fecha).getTime() < kickoffTime
      );
      const puntosPartido = pp => puntosTarjetasAproximados(pp);
      serieArbitro = conDatos.map(pp => ({ fecha: pp.fecha, puntos: puntosPartido(pp) }));
      if (partidoEsDerbi) {
        serieArbitroDerbi = conDatos
          .filter(pp => esDerbi(pp.equipoLocalId, pp.equipoVisitanteId))
          .map(pp => ({ fecha: pp.fecha, puntos: puntosPartido(pp) }));
      }
      if (leagueId) {
        serieArbitroCompetencia = conDatos
          .filter(pp => String(pp.ligaId) === String(leagueId))
          .map(pp => ({ fecha: pp.fecha, puntos: puntosPartido(pp) }));
      }
    } catch (e) { /* sin historial guardado para este árbitro */ }
  }

  const fHome = calcularTasasConLocalia(serieHome, kickoff, lambda, "local");
  const fAway = calcularTasasConLocalia(serieAway, kickoff, lambda, "visitante");

  if (!fHome.n || !fAway.n) {
    return {
      fixtureId, market: "tarjetas", model_version: stats.MODEL_VERSION_TARJETAS,
      error: "insufficient_data",
      message: "No hay suficientes partidos con datos de tarjetas para uno de los dos equipos en nuestra base todavía.",
      data_window: { home_matches_used: fHome.n, away_matches_used: fAway.n }
    };
  }

  const referencia = (fHome.propias + fAway.propias + fHome.recibidas + fAway.recibidas) / 4;
  const referenciaPartidoTotal = referencia * 2; // igual que en Faltas: el árbitro promedia TOTAL del partido, no por equipo
  const homeAjustadoPorRival = fHome.propias * (fAway.recibidas / referencia);
  const awayAjustadoPorRival = fAway.propias * (fHome.recibidas / referencia);
  const expectativaEquipos = homeAjustadoPorRival + awayAjustadoPorRival;

  let expectativaConH2H = expectativaEquipos;
  let h2hInfo = null;
  if (serieH2H.length) {
    const pesosH2H = stats.pesosDecaimiento(serieH2H.map(x => x.fecha), kickoff, lambda);
    const promH2H = stats.mediaPonderada(serieH2H.map(x => x.total), pesosH2H);
    const nH2HEfectivo = stats.muestraEfectiva(pesosH2H);
    expectativaConH2H = stats.shrinkage(promH2H, expectativaEquipos, nH2HEfectivo, K_SHRINKAGE_H2H);
    h2hInfo = {
      matches_used: serieH2H.length, effective_sample: Number(nH2HEfectivo.toFixed(1)),
      avg_points_h2h: Number(promH2H.toFixed(2)),
      weight_applied: Number((nH2HEfectivo / (nH2HEfectivo + K_SHRINKAGE_H2H)).toFixed(2))
    };
  }

  const nArbitro = serieArbitro.length;
  let factorArbitro = 1, promArbitro = null, nArbitroEfectivo = 0;
  let usoPromedioDerbi = false, promArbitroDerbiCrudo = null;
  let usoPromedioCompetencia = false, promArbitroCompCrudo = null;
  if (nArbitro > 0) {
    const pesosArb = stats.pesosDecaimiento(serieArbitro.map(x => x.fecha), kickoff, lambda);
    const promArbitroGeneral = stats.mediaPonderada(serieArbitro.map(x => x.puntos), pesosArb);
    nArbitroEfectivo = stats.muestraEfectiva(pesosArb);
    promArbitro = promArbitroGeneral;

    if (partidoEsDerbi && serieArbitroDerbi.length) {
      const pesosDerbi = stats.pesosDecaimiento(serieArbitroDerbi.map(x => x.fecha), kickoff, lambda);
      promArbitroDerbiCrudo = stats.mediaPonderada(serieArbitroDerbi.map(x => x.puntos), pesosDerbi);
      const nDerbiEfectivo = stats.muestraEfectiva(pesosDerbi);
      promArbitro = stats.shrinkage(promArbitroDerbiCrudo, promArbitroGeneral, nDerbiEfectivo, K_SHRINKAGE_ARBITRO_DERBI);
      usoPromedioDerbi = true;
    } else if (serieArbitroCompetencia.length) {
      const pesosComp = stats.pesosDecaimiento(serieArbitroCompetencia.map(x => x.fecha), kickoff, lambda);
      promArbitroCompCrudo = stats.mediaPonderada(serieArbitroCompetencia.map(x => x.puntos), pesosComp);
      const nCompEfectivo = stats.muestraEfectiva(pesosComp);
      promArbitro = stats.shrinkage(promArbitroCompCrudo, promArbitroGeneral, nCompEfectivo, K_SHRINKAGE_ARBITRO_COMP);
      usoPromedioCompetencia = true;
    }

    const factorCrudo = promArbitro / referenciaPartidoTotal;
    factorArbitro = stats.shrinkage(factorCrudo, 1, nArbitroEfectivo, K_SHRINKAGE_ARBITRO);
  }

  const expectativaFinal = expectativaConH2H * factorArbitro;

  const pesosHome = stats.pesosDecaimiento(serieHome.map(x => x.fecha), kickoff, lambda);
  const pesosAway = stats.pesosDecaimiento(serieAway.map(x => x.fecha), kickoff, lambda);
  const totalesHome = serieHome.map(x => x.propias + x.rival);
  const totalesAway = serieAway.map(x => x.propias + x.rival);
  const varHome = stats.varianzaPonderada(totalesHome, pesosHome, stats.mediaPonderada(totalesHome, pesosHome));
  const varAway = stats.varianzaPonderada(totalesAway, pesosAway, stats.mediaPonderada(totalesAway, pesosAway));
  const varianzaEstimada = (varHome !== null && varAway !== null) ? (varHome + varAway) / 2 : expectativaFinal;

  const ajusteDist = stats.ajustarDistribucion(expectativaFinal, varianzaEstimada);
  const semilla = stats.semillaDesdeTexto(`tarjetas:${fixtureId}:${stats.MODEL_VERSION_TARJETAS}:${expectativaFinal.toFixed(4)}:${varianzaEstimada.toFixed(4)}`);
  const muestras = stats.simularDistribucion(ajusteDist, N_SIMULACIONES, semilla);
  const resumen = stats.resumenDistribucion(muestras);
  const histograma = stats.calcularHistograma(muestras);
  const { lineaJusta, lineas } = stats.calcularLineasYProbabilidades(muestras, resumen.media);

  const nEfectivoEquipos = stats.muestraEfectivaCombinada(stats.muestraEfectiva(pesosHome), stats.muestraEfectiva(pesosAway));
  const puntajeMuestra = Math.min(1, nEfectivoEquipos / 15);
  const puntajeArbitro = Math.min(1, nArbitroEfectivo / 15);
  const confianzaScore = 0.55 * puntajeMuestra + 0.2 * puntajeArbitro + 0.15 * (ajusteDist.sobredispersion ? 1 : 0.6) + 0.1 * (serieH2H.length ? 1 : 0.7);
  const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

  const factores = [];
  factores.push(`${fHome.n} partidos de ${fHome.nombreCondicion} considerados (de local hoy) — suma ${fHome.propias.toFixed(1)} puntos de tarjeta/partido, permite ${fHome.recibidas.toFixed(1)}${fHome.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de local: ${fHome.nCondicion} partidos, ${fHome.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  factores.push(`${fAway.n} partidos considerados (de visitante hoy) — suma ${fAway.propias.toFixed(1)} puntos de tarjeta/partido, permite ${fAway.recibidas.toFixed(1)}${fAway.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de visitante: ${fAway.nCondicion} partidos, ${fAway.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  if (h2hInfo) {
    factores.push(`H2H: ${h2hInfo.matches_used} enfrentamientos directos con datos, promedian ${h2hInfo.avg_points_h2h} puntos de tarjeta — se incorporó con un peso de ${(h2hInfo.weight_applied * 100).toFixed(0)}%.`);
  } else {
    factores.push("Sin enfrentamientos directos con datos de tarjetas disponibles — no se aplicó ajuste de H2H.");
  }
  if (partidoEsDerbi) {
    factores.push(usoPromedioDerbi
      ? `Clásico. El árbitro dirigió clásicos con datos (promedio ${promArbitroDerbiCrudo.toFixed(1)} puntos) — se usó ese promedio con shrinkage.`
      : `Clásico, pero el árbitro no tiene clásicos previos con datos suficientes.`);
  }
  if (usoPromedioCompetencia) {
    factores.push(`El árbitro dirigió partidos con datos en esta misma competición (promedio ${promArbitroCompCrudo.toFixed(1)} puntos) — se usó ese promedio.`);
  }
  if (nArbitro > 0) {
    factores.push(`Árbitro ${arbitroNombreMostrar}: ${promArbitro.toFixed(1)} puntos de tarjeta/partido usados (muestra efectiva ${nArbitroEfectivo.toFixed(1)}) → factor ${factorArbitro.toFixed(2)}x. Promedio del árbitro aproximado como amarillas×1 + rojas×2 (no distingue rojas por doble amarilla — ver nota de diseño).`);
  } else {
    factores.push(`Sin historial de árbitro disponible${referee ? ` para "${arbitroNombreMostrar}"` : ""} — factor neutro 1.0x.`);
  }
  factores.push(`Distribución elegida: ${ajusteDist.tipo === "binomial_negativa" ? "Binomial Negativa" : "Poisson"}.`);
  if (confianzaScore < 0.4) factores.push("Confianza reducida por insuficiencia de datos.");

  const historico = await obtenerHistoricoParaLineaJusta("tarjetas", lineaJusta, lineas);

  return {
    fixtureId, market: "tarjetas", model: "tarjetas-negbinom-poisson", model_version: stats.MODEL_VERSION_TARJETAS,
    timestamp: new Date().toISOString(),
    expected_value: resumen.media, median: resumen.mediana, mode: resumen.moda, std_dev: resumen.desvio,
    percentiles: resumen.percentiles, fair_line: lineaJusta,
    distribution_type: ajusteDist.tipo, lines: lineas, distribution_histogram: histograma,
    confidence: historico
      ? { historico_pct: historico.porcentajeHistorico, historico_muestra: historico.muestra, historico_muestra_chica: historico.muestraChica, rango: historico.rango }
      : { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
    features_used: {
      home_points_for_per_match: Number(fHome.propias.toFixed(2)),
      home_points_against_per_match: Number(fHome.recibidas.toFixed(2)),
      away_points_for_per_match: Number(fAway.propias.toFixed(2)),
      away_points_against_per_match: Number(fAway.recibidas.toFixed(2)),
      reference_baseline: Number(referencia.toFixed(2)),
      reference_baseline_partido_total: Number(referenciaPartidoTotal.toFixed(2)),
      home_condition_specific_sample: fHome.nCondicion, away_condition_specific_sample: fAway.nCondicion
    },
    data_window: {
      home_matches_used: fHome.n, away_matches_used: fAway.n,
      home_effective_sample: Number(stats.muestraEfectiva(pesosHome).toFixed(1)),
      away_effective_sample: Number(stats.muestraEfectiva(pesosAway).toFixed(1)),
      lambda_decay: lambda, window_requested: VENTANA_PARTIDOS, fuente: "base propia"
    },
    referee_adjustment: nArbitro > 0 ? {
      referee: arbitroNombreMostrar, mapped: arbitroMapeado, matches_used: nArbitro,
      effective_sample: Number(nArbitroEfectivo.toFixed(1)), avg_points_per_match: Number(promArbitro.toFixed(2)),
      adjustment_factor: Number(factorArbitro.toFixed(3)), used_derby_specific_average: usoPromedioDerbi,
      derby_matches_used: serieArbitroDerbi.length, used_competition_specific_average: usoPromedioCompetencia,
      competition_matches_used: serieArbitroCompetencia.length,
      approximation_note: "Promedio aproximado como amarillas×1 + rojas×2 — no distingue rojas por doble amarilla (opción A acordada)."
    } : null,
    opponent_adjustment: { home_adjusted: Number(homeAjustadoPorRival.toFixed(2)), away_adjusted: Number(awayAjustadoPorRival.toFixed(2)) },
    h2h_adjustment: h2hInfo,
    venue_adjustment: null,
    context_adjustment: { is_derby: partidoEsDerbi, derby_list_scope: "Argentina, Inglaterra, Italia, España" },
    context_info: null,
    explanation: factores,
    look_ahead_safe: true
  };
}

// ---------- Cálculo de puntos de tarjeta a partir de eventos crudos ----------
// Confirmado con 4 partidos reales — ver comentario de cabecera del archivo.
function calcularPuntosTarjetasPorEquipo(item) {
  const eventosTarjeta = (item.events || []).filter(e => e.type === "Card" && e.player && e.player.id != null);
  const idHome = item.teams.home.id, idAway = item.teams.away.id;
  const puntos = { home: 0, away: 0 };
  const amarillasPorJugador = new Map();

  const ordenados = eventosTarjeta.slice().sort((a, b) =>
    (a.time.elapsed + (a.time.extra || 0)) - (b.time.elapsed + (b.time.extra || 0))
  );

  ordenados.forEach(ev => {
    const ladoKey = String(ev.team.id) === String(idHome) ? "home" : (String(ev.team.id) === String(idAway) ? "away" : null);
    if (!ladoKey) return;
    const playerId = ev.player.id;
    if (!amarillasPorJugador.has(playerId)) amarillasPorJugador.set(playerId, 0);

    if (ev.detail === "Yellow Card") {
      amarillasPorJugador.set(playerId, amarillasPorJugador.get(playerId) + 1);
      puntos[ladoKey] += 1;
    } else if (ev.detail === "Second Yellow card") {
      // No visto en los 4 partidos argentinos que confirmamos — por si otra liga SÍ usa
      // esta etiqueta explícita, la tratamos como el evento que ya trae la expulsión
      // implícita (vale 2, para sumar junto a la amarilla anterior 1+2=3).
      amarillasPorJugador.set(playerId, amarillasPorJugador.get(playerId) + 1);
      puntos[ladoKey] += 2;
    } else if (ev.detail === "Red Card") {
      const amarillasPrevias = amarillasPorJugador.get(playerId);
      puntos[ladoKey] += (amarillasPrevias >= 2) ? 1 : 2;
    }
  });

  return puntos;
}

// Aproximación (Opción A) para el promedio del árbitro, a partir de las cuentas crudas
// que ya guarda el store de árbitros — ver nota de diseño en la cabecera.
function puntosTarjetasAproximados(entradaArbitro) {
  const am = (entradaArbitro.tarjetasAmarillasLocal || 0) + (entradaArbitro.tarjetasAmarillasVisitante || 0);
  const ro = (entradaArbitro.tarjetasRojasLocal || 0) + (entradaArbitro.tarjetasRojasVisitante || 0);
  return am * 1 + ro * 2;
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

function construirSerieTarjetas(partidosCompletos, teamId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    const puntos = calcularPuntosTarjetasPorEquipo(item);
    const esLocal = String(item.teams.home.id) === String(teamId);
    const propias = esLocal ? puntos.home : puntos.away;
    const rival = esLocal ? puntos.away : puntos.home;
    serie.push({ fecha: item.fixture.date, propias, rival, esLocal });
  });
  return serie;
}

function construirSerieTarjetasTotal(partidosCompletos) {
  const serie = [];
  partidosCompletos.forEach(item => {
    const puntos = calcularPuntosTarjetasPorEquipo(item);
    serie.push({ fecha: item.fixture.date, total: puntos.home + puntos.away });
  });
  return serie;
}

function calcularTasasConLocalia(serie, kickoff, lambda, condicion) {
  if (!serie.length) return { n: 0, propias: null, recibidas: null, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };

  const pesosGeneral = stats.pesosDecaimiento(serie.map(x => x.fecha), kickoff, lambda);
  const propiasGeneral = stats.mediaPonderada(serie.map(x => x.propias), pesosGeneral);
  const recibidasGeneral = stats.mediaPonderada(serie.map(x => x.rival), pesosGeneral);

  const filtro = condicion === "local" ? x => x.esLocal : x => !x.esLocal;
  const serieCond = serie.filter(filtro);

  if (!serieCond.length) {
    return { n: serie.length, propias: propiasGeneral, recibidas: recibidasGeneral, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };
  }

  const pesosCond = stats.pesosDecaimiento(serieCond.map(x => x.fecha), kickoff, lambda);
  const nEfectivoCond = stats.muestraEfectiva(pesosCond);
  const propiasCond = stats.mediaPonderada(serieCond.map(x => x.propias), pesosCond);
  const recibidasCond = stats.mediaPonderada(serieCond.map(x => x.rival), pesosCond);

  const propias = stats.shrinkage(propiasCond, propiasGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);
  const recibidas = stats.shrinkage(recibidasCond, recibidasGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);

  return {
    n: serie.length, propias, recibidas, nCondicion: serieCond.length,
    nombreCondicion: condicion, usoShrinkage: nEfectivoCond < K_SHRINKAGE_LOCALIA * 2,
    nEfectivo: nEfectivoCond
  };
}

module.exports = { calcularPrediccion, calcularPuntosTarjetasPorEquipo };
