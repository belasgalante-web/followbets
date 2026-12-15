// Fatiga/calendario — señal aparte, mide el descanso relativo entre los dos equipos
// (días desde su partido anterior). Solo opina sobre el MARGEN, no sobre el total de
// goles — no tenemos base para afirmar que la fatiga cambia cuánto se anota en total,
// sí que puede inclinar la balanza a favor del equipo más descansado.
//
// La escala de conversión (cuántos días de diferencia equivalen a cuánto margen de
// gol) es un punto de partida razonable, NO medida con datos propios todavía — misma
// honestidad que con Elo y Dixon-Coles, a validar con backtest.

const { claveIndiceEquipo } = require("./partidos-comun");

const DIAS_DESCANSO_TOPE = 7; // capamos la diferencia para no dejar que un dato raro (primer partido de la temporada, error de calendario) dispare el ajuste
const DIAS_A_MARGEN = 0.03; // "cada día de descanso de diferencia, ~0.03 goles de margen" — punto de partida, no calibrado

async function diasDescansoEquipo(store, teamId, kickoffTime) {
  const indice = await store.get(claveIndiceEquipo(teamId), { type: "json" }).catch(() => null) || [];
  const anteriores = indice.filter(e => new Date(e.fecha).getTime() < kickoffTime);
  if (!anteriores.length) return null; // no tenemos partido previo de este equipo — no calculamos nada
  const fechaUltimo = new Date(anteriores[0].fecha).getTime(); // el índice ya viene ordenado de más reciente a más viejo
  const dias = (kickoffTime - fechaUltimo) / (1000 * 60 * 60 * 24);
  return dias;
}

async function calcularFatigaParaPartido(storePartidos, homeId, awayId, kickoffTime) {
  const [diasHome, diasAway] = await Promise.all([
    diasDescansoEquipo(storePartidos, homeId, kickoffTime),
    diasDescansoEquipo(storePartidos, awayId, kickoffTime)
  ]);
  if (diasHome === null || diasAway === null) return null; // falta el dato de alguno de los dos, no ajustamos nada

  let diferencia = diasHome - diasAway;
  diferencia = Math.max(-DIAS_DESCANSO_TOPE, Math.min(DIAS_DESCANSO_TOPE, diferencia));
  const margenGolesImplicado = diferencia * DIAS_A_MARGEN;

  return {
    dias_descanso_home: Number(diasHome.toFixed(1)), dias_descanso_away: Number(diasAway.toFixed(1)),
    diferencia_dias_capada: Number(diferencia.toFixed(1)), margen_goles_implicado: Number(margenGolesImplicado.toFixed(3))
  };
}

module.exports = { calcularFatigaParaPartido };
