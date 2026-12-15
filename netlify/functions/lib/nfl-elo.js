// Ratings de fuerza de equipo NFL estilo Elo, con ajuste por margen de victoria y
// localía — mismo método (simplificado) que usaba FiveThirtyEight para NFL/NBA. Ver el
// mensaje donde se investigó el enfoque para la justificación completa: con datos de
// partido (no play-by-play) es lo más simple que da resultados serios y publicados.
//
// Solo necesita, por partido: quién jugó de local, el resultado final, y el orden
// cronológico. No hace falta "entrenar" nada — se recorre la historia una vez, de
// partido en partido, y el rating de cada equipo se actualiza incrementalmente.

const ELO_INICIAL = 1500;
// K moderado — más alto reacciona más rápido a partidos recientes, más bajo es más
// estable. 20 es el valor de referencia que usan la mayoría de las réplicas públicas
// del método de 538 para deportes de puntaje alto como NFL/NBA.
const K_BASE = 20;
// Ventaja de localía en puntos de Elo. El valor histórico de 538 para NFL rondaba
// 48-65 según la temporada — se arranca en 48 (conservador) y es el primer parámetro
// a ajustar una vez que tengamos backtest propio contra nuestros datos.
const VENTAJA_LOCAL = 48;

// Probabilidad de que gane el equipo 1, dada la diferencia de Elo (ya con la ventaja
// de localía sumada de antemano por quien llama a esta función).
function probabilidadVictoria(eloDiferencia) {
  return 1 / (1 + Math.pow(10, -eloDiferencia / 400));
}

// Multiplicador por margen de victoria con corrección de autocorrelación: un resultado
// ajustado (favorito gana como se esperaba) mueve poco el rating; una sorpresa grande
// lo mueve mucho — sin esto, un equipo fuerte goleando a uno débil infla su rating de
// forma artificial partido tras partido.
function multiplicadorMargen(margenAbsoluto, eloGanador, eloPerdedor) {
  const diferenciaElo = Math.max(1, eloGanador - eloPerdedor);
  return Math.log(margenAbsoluto + 1) * (2.2 / (diferenciaElo * 0.001 + 2.2));
}

// Aplica un partido ya finalizado a los ratings actuales de ambos equipos y devuelve
// los nuevos ratings junto con todo lo necesario para backtest (probabilidad que el
// modelo le daba al local ANTES de conocer el resultado).
function aplicarPartido({ eloHomeAntes, eloAwayAntes, puntosHome, puntosAway }) {
  const diferenciaConLocalia = (eloHomeAntes + VENTAJA_LOCAL) - eloAwayAntes;
  const probHomeAntes = probabilidadVictoria(diferenciaConLocalia);

  const margen = puntosHome - puntosAway;
  let resultadoHome; // 1 = ganó local, 0 = ganó visitante, 0.5 = empate
  if (margen > 0) resultadoHome = 1;
  else if (margen < 0) resultadoHome = 0;
  else resultadoHome = 0.5;

  const margenAbsoluto = Math.abs(margen);
  const eloGanador = margen >= 0 ? eloHomeAntes : eloAwayAntes;
  const eloPerdedor = margen >= 0 ? eloAwayAntes : eloHomeAntes;
  // Empate (raro en NFL, pero pasa) — sin margen que premiar, multiplicador neutro.
  const mult = margenAbsoluto === 0 ? 1 : multiplicadorMargen(margenAbsoluto, eloGanador, eloPerdedor);

  const delta = K_BASE * mult * (resultadoHome - probHomeAntes);

  return {
    probHomeAntes,
    eloHomeDespues: eloHomeAntes + delta,
    eloAwayDespues: eloAwayAntes - delta,
    resultadoHome
  };
}

module.exports = { ELO_INICIAL, K_BASE, VENTAJA_LOCAL, probabilidadVictoria, multiplicadorMargen, aplicarPartido };
