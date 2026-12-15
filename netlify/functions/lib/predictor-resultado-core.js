// Núcleo de cálculo del Predictor de Líneas — mercado Resultado (1X2), v1.
//
// No es un mercado de total con línea Over/Under como los otros 6 — es elegir entre 3
// resultados excluyentes (gana local, empate, gana visitante). Reutiliza EXACTAMENTE
// la misma matriz de probabilidades local×visitante que ya construimos para Goles (el
// mismo modelo académico de referencia, Dixon-Coles, sirve para los dos mercados) — no
// se repite el cálculo de ataque/defensa/H2H, se llama a la función compartida.
//
// Aviso conocido de la literatura, confirmado con varias fuentes independientes (no una
// sospecha nuestra): el EMPATE es, de lejos, el resultado más difícil de calibrar bien
// en cualquier modelo de fútbol — es un hallazgo tan repetido que lo tratamos como
// comportamiento esperado del mercado, no como un bug a perseguir si el backtest lo
// confirma.
//
// SÍ incluye ajuste de árbitro (a diferencia de Goles) — hay evidencia académica real,
// incluido un estudio específico sobre Liga Profesional Argentina, de que árbitros
// individuales favorecen sistemáticamente al local en el RESULTADO, no solo en tarjetas.
// El método académico "correcto" (efectos fijos por árbitro en una regresión que
// controla por fuerza de cada equipo) es un proyecto de infraestructura aparte que no
// tenemos — en su lugar, comparamos la tasa de victorias locales de cada árbitro contra
// el promedio de la liga (con shrinkage por muestra), una aproximación más simple que
// captura la misma idea sin necesitar un motor de regresión nuevo.
//
// Sin ajuste de clásico (etiquetado, no aplicado) — mismo criterio que Goles.

const { getStore } = require("@netlify/blobs");
const stats = require("./predictor-stats");
const { calcularExpectativasYMatriz } = require("./predictor-goles-core");
const { resolverClave, extraerNombreCompleto } = require("./arbitros-comun");
const { claveIndiceLiga, claveIndiceArbitroResultado } = require("./partidos-comun");
const { obtenerHistoricoConfianza } = require("./calibracion-historica");

const K_SHRINKAGE_ARBITRO_RESULTADO = 15; // muestra chica de árbitros pesa poco a propósito, esto es una aproximación
const VENTANA_LIGA_BASE = 300; // partidos recientes de la liga para calcular el promedio base de victorias locales
const SESGO_MAXIMO_PP = 12; // tope al ajuste, en puntos porcentuales — no dejamos que un solo factor domine todo

async function calcularPrediccion({ fixtureId, homeId, awayId, kickoff, leagueId, referee, headers, usarArbitro, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride, pesosOverride }) {
  const base = await calcularExpectativasYMatriz({
    fixtureId, homeId, awayId, kickoff, leagueId, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride, pesosOverride,
    market: "resultado", modelVersion: stats.MODEL_VERSION_RESULTADO
  });
  if (base.error) return base;
  const { fHome, fAway, homeExp, awayExp, matriz, h2hInfo, partidoEsDerbi, xgInfo, rhoLiga, eloInfo, fatigaInfo, ensambleInfo } = base;
  const usarArbitroFinal = usarArbitro !== "no"; // por defecto SÍ se usa, salvo pedido explícito de diagnóstico

  // Sumamos la matriz por triángulos: encima de la diagonal = gana local, la diagonal
  // misma = empate, debajo = gana visitante.
  let probLocal = 0, probEmpate = 0, probVisitante = 0;
  for (let h = 0; h < matriz.length; h++) {
    for (let a = 0; a < matriz[h].length; a++) {
      if (h > a) probLocal += matriz[h][a];
      else if (h === a) probEmpate += matriz[h][a];
      else probVisitante += matriz[h][a];
    }
  }
  const suma = probLocal + probEmpate + probVisitante;
  probLocal /= suma; probEmpate /= suma; probVisitante /= suma;

  // ---- Ajuste de árbitro: sesgo del árbitro a favor del local, vs. el promedio de la liga ----
  const kickoffTime = new Date(kickoff).getTime();
  let arbitroInfo = null;
  if (usarArbitroFinal && referee && leagueId) {
    const nombreCompleto = extraerNombreCompleto(referee);
    if (nombreCompleto) {
      const { clave, mapeado } = resolverClave(nombreCompleto);
      if (mapeado) {
        const storePartidos = getStore("partidos-completos");
        const [indiceArbitro, indiceLiga] = await Promise.all([
          storePartidos.get(claveIndiceArbitroResultado(clave), { type: "json" }).catch(() => null),
          storePartidos.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null)
        ]);

        const partidosArbitro = (indiceArbitro || []).filter(e =>
          new Date(e.fecha).getTime() < kickoffTime && e.golesHome !== null && e.golesAway !== null
        );
        const partidosLiga = (indiceLiga || []).filter(e =>
          new Date(e.fecha).getTime() < kickoffTime && e.golesHome !== null && e.golesAway !== null
        ).slice(0, VENTANA_LIGA_BASE);

        if (partidosArbitro.length && partidosLiga.length) {
          const tasaArbitro = partidosArbitro.filter(e => e.golesHome > e.golesAway).length / partidosArbitro.length;
          const tasaLiga = partidosLiga.filter(e => e.golesHome > e.golesAway).length / partidosLiga.length;
          const nEfectivoArbitro = partidosArbitro.length;
          const tasaArbitroConShrinkage = stats.shrinkage(tasaArbitro, tasaLiga, nEfectivoArbitro, K_SHRINKAGE_ARBITRO_RESULTADO);
          let sesgoPP = (tasaArbitroConShrinkage - tasaLiga) * 100;
          sesgoPP = Math.max(-SESGO_MAXIMO_PP, Math.min(SESGO_MAXIMO_PP, sesgoPP));

          arbitroInfo = {
            referee_matches_used: partidosArbitro.length, referee_effective_sample: nEfectivoArbitro,
            referee_home_win_rate: Number((tasaArbitro * 100).toFixed(1)),
            league_baseline_home_win_rate: Number((tasaLiga * 100).toFixed(1)),
            league_baseline_sample: partidosLiga.length,
            bias_applied_pp: Number(sesgoPP.toFixed(2))
          };

          // Corremos probLocal el sesgo, y reescalamos empate/visitante proporcionalmente
          // para que las 3 probabilidades sigan sumando 100%.
          const nuevoProbLocal = Math.max(0.01, Math.min(0.98, probLocal + sesgoPP / 100));
          const restante = 1 - nuevoProbLocal;
          const factorReescalado = (probEmpate + probVisitante) > 0 ? restante / (probEmpate + probVisitante) : 1;
          probEmpate *= factorReescalado;
          probVisitante *= factorReescalado;
          probLocal = nuevoProbLocal;
        }
      }
    }
  }

  const opciones = [
    { clave: "local", prob: probLocal },
    { clave: "empate", prob: probEmpate },
    { clave: "visitante", prob: probVisitante }
  ];
  const masProbable = opciones.reduce((a, b) => (b.prob > a.prob ? b : a));

  // Antes era una suma simple (fHome.n + fAway.n) — un equipo con muchísima muestra
  // podía "tapar" a un rival con casi nada en el total combinado. La media armónica
  // queda dominada por el lado con menos datos, reflejando mejor el caso real (ver
  // predictor-stats.js para el detalle).
  const nEfectivoEquipos = stats.muestraEfectivaCombinada(fHome.n, fAway.n);
  const puntajeMuestra = Math.min(1, nEfectivoEquipos / 15);
  const confianzaScore = 0.75 * puntajeMuestra + 0.25 * (h2hInfo ? 1 : 0.7);
  const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

  const factores = [];
  factores.push(`${fHome.n} partidos de local considerados — hace ${fHome.propios.toFixed(2)} goles/partido, recibe ${fHome.recibidos.toFixed(2)}.`);
  factores.push(`${fAway.n} partidos de visitante considerados — hace ${fAway.propios.toFixed(2)} goles/partido, recibe ${fAway.recibidos.toFixed(2)}.`);
  if (h2hInfo) {
    factores.push(`H2H: ${h2hInfo.matches_used} enfrentamientos directos con datos — incorporado con un peso de ${(h2hInfo.weight_applied * 100).toFixed(0)}%.`);
  } else {
    factores.push("Sin enfrentamientos directos con datos disponibles — no se aplicó ajuste de H2H.");
  }
  if (xgInfo) {
    factores.push(`xG considerado como modelo completo aparte — esperado local ${xgInfo.home_expected}, visitante ${xgInfo.away_expected}.`);
  }
  if (eloInfo) {
    factores.push(`Elo considerado como señal de fuerza estructural — rating local ${eloInfo.rating_home}, visitante ${eloInfo.rating_away}.`);
  }
  if (fatigaInfo) {
    factores.push(`Fatiga considerada — descanso de ${fatigaInfo.dias_descanso_home} días para el local, ${fatigaInfo.dias_descanso_away} para el visitante.`);
  }
  if (ensambleInfo) {
    factores.push(`Ensamble siguiendo pesos redistribuidos del documento de referencia (Elo, xG, goles reales con localía/H2H/forma, Fatiga) — punto de partida a validar con backtest.`);
  }
  if (arbitroInfo) {
    factores.push(`Árbitro: gana el local ${arbitroInfo.referee_home_win_rate}% de sus partidos dirigidos (muestra: ${arbitroInfo.referee_matches_used}), contra ${arbitroInfo.league_baseline_home_win_rate}% de promedio en la liga — ajuste aplicado: ${arbitroInfo.bias_applied_pp > 0 ? "+" : ""}${arbitroInfo.bias_applied_pp} puntos porcentuales a favor del local. Aproximación simple (no controla por fuerza de los equipos como haría una regresión formal), a validar con backtest.`);
  } else {
    factores.push("Sin datos de árbitro suficientes para este partido — no se aplicó ajuste.");
  }
  factores.push("Sin ajuste de clásico en este mercado — etiquetado para análisis, no aplicado.");
  factores.push("El empate es, en cualquier modelo de fútbol, el resultado más difícil de calibrar — es esperable que su probabilidad sea menos precisa que la de local/visitante.");
  if (confianzaScore < 0.4) factores.push("Confianza reducida por insuficiencia de datos.");

  const historico = await obtenerHistoricoConfianza("resultado", masProbable.prob * 100);

  return {
    fixtureId, market: "resultado", model: "resultado-poisson-bivariado", model_version: stats.MODEL_VERSION_RESULTADO,
    timestamp: new Date().toISOString(),
    probabilities: {
      local: Number((probLocal * 100).toFixed(1)),
      empate: Number((probEmpate * 100).toFixed(1)),
      visitante: Number((probVisitante * 100).toFixed(1))
    },
    most_likely: masProbable.clave,
    confidence: historico
      ? { historico_pct: historico.porcentajeHistorico, historico_muestra: historico.muestra, historico_muestra_chica: historico.muestraChica, rango: historico.rango }
      : { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
    features_used: {
      home_goals_expected: Number(homeExp.toFixed(3)), away_goals_expected: Number(awayExp.toFixed(3)),
      home_goals_for_per_match: Number(fHome.propios.toFixed(2)), home_goals_against_per_match: Number(fHome.recibidos.toFixed(2)),
      away_goals_for_per_match: Number(fAway.propios.toFixed(2)), away_goals_against_per_match: Number(fAway.recibidos.toFixed(2)),
      home_matches_used: fHome.n, away_matches_used: fAway.n
    },
    referee_adjustment: arbitroInfo,
    h2h_adjustment: h2hInfo,
    xg_adjustment: xgInfo,
    elo_adjustment: eloInfo,
    fatiga_adjustment: fatigaInfo,
    ensamble: ensambleInfo,
    context_adjustment: { is_derby: partidoEsDerbi, derby_list_scope: "Argentina, Inglaterra, Italia, España", applied: false },
    explanation: factores,
    look_ahead_safe: true
  };
}

module.exports = { calcularPrediccion };
