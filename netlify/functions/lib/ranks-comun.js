// Solapa Ranks de básquet y tenis (29/12/2026, pedido de Daniel: mismo formato que fútbol y NFL). Todas las
// ligas devuelven lo mismo y las dibuja una sola función de index.html (renderStatsPortadaLiga):
//   podio {titulo, unidad, items:[{foto, nombre, equipo, escudo, valor}]} · jugadores y equipos: carruseles
//   [{label, filas:[{escudo, nombre, valor}]}] · ganador {local, empate, visitante} · tira {titulo, items:[{marcador, porcentaje}]}
const TOP_JUGADORES = 8, TOP_EQUIPOS = 15; // los mismos que NFL
const uno = v => Number(v).toFixed(1);
const porc = (a, b) => b ? Math.round(100 * a / b) : 0;
const MARGENES = ["1-5", "6-10", "11-15", "16-20", "21+"];
const margen = puntos => Math.min(4, Math.floor((puntos - 1) / 5));
function finales(locales, porMargen, total) {
  if (!total) return { ganador: null, tira: null };
  const l = porc(locales, total);
  return { ganador: { local: l, empate: 0, visitante: 100 - l, partidos: total },
    tira: { titulo: "Por cuántos puntos se gana", items: MARGENES.map((m, i) => ({ marcador: m, porcentaje: porc(porMargen[i], total) })) } };
}
// Los mejores de una lista de {…, v}: de mayor a menor, sin los que no llegan al mínimo (v null).
const mejores = (lista, valor, cuantos) => lista.map(x => ({ x, v: valor(x) })).filter(o => o.v !== null && o.v !== undefined && !isNaN(o.v)).sort((a, b) => b.v - a.v).slice(0, cuantos);
module.exports = { TOP_JUGADORES, TOP_EQUIPOS, uno, porc, margen, finales, mejores };
