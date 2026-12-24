// "Seguras del día" (Picks): para cada partido del día de las ligas donde guardamos datos
// (las 12 de fútbol de LIGAS_OBJETIVO + NFL), busca por equipo y por mercado la línea MÁS
// ALTA que ese equipo superó en al menos el 80% de sus últimos 10 partidos en la MISMA
// condición que hoy (local/visitante). Lo que el rival concedió en su condición se guarda
// como contexto (Respaldada / Neutral / A contramano) pero NO filtra — pedido explícito de
// Daniel (20/12/2026): "que River lo haya hecho el 100% de las veces ya da la pauta".
//
// Todo sale de nuestras bases históricas (store "partidos-completos" para fútbol,
// "nfl-historico" para NFL): calcular la lista no gasta pedidos a la API salvo el listado
// de partidos del día. El resultado (se cumplió / no) lo completa seguras.js después.

const UMBRAL = 0.8;
const ULTIMOS = 10;
const MINIMO_PARTIDOS = 6;

// Mercados de fútbol: tipo = nombre de la estadística en la API ("Cards" = amarillas+rojas).
const MERCADOS_FUTBOL = [
  { tipo: "Goals", label: "goles" },
  { tipo: "Total Shots", label: "remates" },
  { tipo: "Shots on Goal", label: "remates al arco" },
  { tipo: "Corner Kicks", label: "córners" },
  { tipo: "Cards", label: "tarjetas" },
  { tipo: "Fouls", label: "faltas" },
  { tipo: "Offsides", label: "offsides" }
];
// NFL: solo puntos (Daniel, 20/12/2026: "en NFL solo midamos puntos, no yardas").
const MERCADOS_NFL = [
  { tipo: "Points", label: "puntos" }
];

// Líneas mínimas por mercado (equipo / total del partido) — definidas por Daniel el
// 20/12/2026. Una línea por debajo del mínimo no se muestra (no se fuerza hacia arriba).
// Algunas cambian entre ligas europeas y el resto (Argentina, Brasil, México, MLS).
const LIGAS_EUROPEAS = [39, 135, 140, 61, 78, 88, 94, 203];
const MINIMOS = {
  "Goals":         { equipo: 0.5,  total: { europa: 1.5,  resto: 0.5 } },
  "Total Shots":   { equipo: 6.5,  total: 18.5 },
  "Shots on Goal": { equipo: 1.5,  total: { europa: 6.5,  resto: 5.5 } },
  "Corner Kicks":  { equipo: 2.5,  total: 6.5 },
  "Cards":         { equipo: 1.5,  total: { europa: 2.5,  resto: 3.5 } },
  "Fouls":         { equipo: 9.5,  total: { europa: 18.5, resto: 20.5 } },
  "Offsides":      { equipo: 1.5,  total: 2.5 },
  "Points":        { equipo: 13.5, total: 30.5 }
};
function lineaMinima(tipo, esTotal, ligaId) {
  const m = MINIMOS[tipo];
  if (!m) return 0.5;
  const v = esTotal ? m.total : m.equipo;
  if (typeof v === "number") return v;
  return LIGAS_EUROPEAS.includes(Number(ligaId)) ? v.europa : v.resto;
}
const NFL_RUTAS = {
  "Passing Yards": ["passing.total", "passing.yards"],
  "Rushing Yards": ["rushings.total", "rushing.total", "rushing.yards"]
};

function numero(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = parseFloat(String(v).replace("%", ""));
  return isNaN(n) ? null : n;
}

// Valor de una estadística de fútbol a partir del array crudo [{type, value}].
// La API manda null cuando una estadística fue 0 (ej. 0 offsides) — pero también hay
// partidos de cobertura pobre donde vienen TODAS en null. Para no leer esos como "0" se
// exige que el partido tenga al menos posesión o remates con dato real.
function statsConDatos(stats) {
  if (!Array.isArray(stats)) return false;
  return stats.some(x => (x.type === "Ball Possession" || x.type === "Total Shots") && x.value !== null && x.value !== undefined);
}
function statFutbol(stats, tipo) {
  if (!statsConDatos(stats)) return null;
  const buscar = t => { const s = stats.find(x => x.type === t); return s ? s.value : undefined; };
  if (tipo === "Cards") {
    const am = buscar("Yellow Cards"), ro = buscar("Red Cards");
    if (am === undefined && ro === undefined) return null;
    return (numero(am) || 0) + (numero(ro) || 0);
  }
  const v = buscar(tipo);
  if (v === undefined) return null;
  return v === null ? 0 : numero(v);
}

// Valor propio / concedido de una entrada del índice equipo:{id} de fútbol.
function valorEntradaFutbol(e, tipo, propio) {
  if (tipo === "Goals") return propio ? e.golesPropios : e.golesRecibidos;
  return statFutbol(propio ? e.estadisticasPropias : e.estadisticasRival, tipo);
}

// Línea más alta (x.5) superada en >= UMBRAL de los valores. null si ni +0.5 llega.
function lineaSegura(valores) {
  if (valores.length < MINIMO_PARTIDOS) return null;
  const max = Math.max(...valores);
  let mejor = null;
  for (let L = 0.5; L < max; L += 1) {
    const arriba = valores.filter(v => v > L).length;
    if (arriba / valores.length >= UMBRAL) mejor = { linea: L, n: arriba, t: valores.length };
    else break;
  }
  return mejor;
}

// Límite inferior de Wilson (z=1.28): 10/10 pesa más que 6/6, que pesa más que 8/10.
function wilson(n, t) {
  if (!t) return 0;
  const z = 1.28, p = n / t;
  return (p + z * z / (2 * t) - z * Math.sqrt((p * (1 - p) + z * z / (4 * t)) / t)) / (1 + z * z / t);
}

function etiquetaRival(rn, rt) {
  if (!rt) return "sin";
  const p = rn / rt;
  return p >= 0.8 ? "resp" : p >= 0.6 ? "neu" : "contra";
}

// Arma los candidatos de UN partido a partir de las dos series (ya filtradas por condición
// y ordenadas de la más vieja a la más nueva). serieX = [{v, vc, rivalId, fecha}] donde
// v = lo propio y vc = lo concedido en ese partido, para un mercado dado.
function candidatosDeMercado(mercado, serieHome, serieAway, ligaId) {
  const out = [];
  const mk = (equipo, principal, contexto, valorP, valorC, base) => {
    const vals = principal.map(valorP);
    const r = lineaSegura(vals);
    if (!r) return;
    // Descarta líneas regaladas: por debajo del mínimo de ese mercado (y liga).
    if (r.linea < lineaMinima(mercado.tipo, equipo === "total", ligaId)) return;
    const ctxVals = contexto.map(valorC);
    const rn = ctxVals.filter(v => v > r.linea).length;
    const rt = ctxVals.length;
    const etq = etiquetaRival(rn, rt);
    const bonus = { resp: 0.06, neu: 0, contra: -0.06, sin: -0.03 }[etq];
    out.push({
      equipo, base: base || equipo, mercado: mercado.tipo, mercadoLabel: mercado.label, linea: r.linea, n: r.n, t: r.t,
      serie: principal.map((x, i) => ({ v: vals[i], r: x.rivalId })),
      rival: { n: rn, t: rt, serie: contexto.map((x, i) => ({ v: ctxVals[i], r: x.rivalId })) },
      etiqueta: etq, puntaje: Math.round((wilson(r.n, r.t) + bonus) * 1000) / 1000
    });
  };
  // Equipo a favor: lo que hizo el equipo / lo que le hicieron al rival en su condición.
  mk("home", serieHome, serieAway, x => x.v, x => x.vc);
  mk("away", serieAway, serieHome, x => x.v, x => x.vc);
  // Total del partido: se toma como principal la serie de cada lado y se queda la mejor.
  const tot = x => x.v + x.vc;
  const antes = out.length;
  mk("total", serieHome, serieAway, tot, tot, "home");
  mk("total", serieAway, serieHome, tot, tot, "away");
  const totales = out.splice(antes);
  if (totales.length) {
    totales.sort((a, b) => b.puntaje - a.puntaje);
    out.push(totales[0]);
  }
  return out;
}

// ---------- Fútbol ----------
// fixture = objeto crudo de /fixtures. indiceHome/indiceAway = equipo:{id} de partidos-completos.
function candidatosFutbol(fixture, indiceHome, indiceAway) {
  const kickoff = new Date(fixture.fixture.date).getTime();
  const base = (indice, esLocal) => (indice || [])
    .filter(e => e.esLocal === esLocal && new Date(e.fecha).getTime() < kickoff && e.golesPropios !== null && e.golesPropios !== undefined)
    .sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
  const bh = base(indiceHome, true), ba = base(indiceAway, false);
  const out = [];
  MERCADOS_FUTBOL.forEach(m => {
    const serie = lista => lista
      .map(e => ({ v: valorEntradaFutbol(e, m.tipo, true), vc: valorEntradaFutbol(e, m.tipo, false), rivalId: e.rivalId, fecha: e.fecha }))
      .filter(x => x.v !== null && x.vc !== null)
      .slice(0, ULTIMOS).reverse();
    out.push(...candidatosDeMercado(m, serie(bh), serie(ba), fixture.league && fixture.league.id));
  });
  return out;
}

// ---------- NFL ----------
function aplanar(obj, prefijo, mapa) {
  if (obj === null || obj === undefined) return;
  if (typeof obj !== "object") { mapa[prefijo] = obj; return; }
  Object.keys(obj).forEach(k => aplanar(obj[k], prefijo ? `${prefijo}.${k}` : k, mapa));
}
function valorNfl(partido, teamId, tipo) {
  if (tipo === "Points") {
    const esHome = String(partido.teams.home.id) === String(teamId);
    const sc = partido.scores && (esHome ? partido.scores.home : partido.scores.away);
    return sc ? numero(sc.total) : null;
  }
  const entrada = (partido.estadisticasEquipos || []).find(x => x.team && String(x.team.id) === String(teamId));
  if (!entrada) return null;
  const mapa = {};
  aplanar(entrada.statistics, "", mapa);
  for (const r of NFL_RUTAS[tipo] || []) {
    const v = numero(mapa[r]);
    if (v !== null) return v;
  }
  return null;
}
// partidosHome/Away = [{entrada (índice), partido (doc partido:{id})}] ya filtrados por
// condición y ordenados del más nuevo al más viejo.
function candidatosNfl(homeId, awayId, partidosHome, partidosAway) {
  const out = [];
  MERCADOS_NFL.forEach(m => {
    const serie = (lista, teamId) => lista
      .map(({ entrada, partido }) => ({ v: valorNfl(partido, teamId, m.tipo), vc: valorNfl(partido, entrada.oponenteId, m.tipo), rivalId: entrada.oponenteId, fecha: entrada.fecha }))
      .filter(x => x.v !== null && x.vc !== null)
      .slice(0, ULTIMOS).reverse();
    out.push(...candidatosDeMercado(m, serie(partidosHome, homeId), serie(partidosAway, awayId), "nfl"));
  });
  return out;
}

// Valor real de un candidato en el partido de hoy (para marcar si se cumplió).
function valorRealFutbol(fixtureConStats, c) {
  const home = fixtureConStats.teams.home.id, away = fixtureConStats.teams.away.id;
  const st = id => { const s = (fixtureConStats.statistics || []).find(x => String(x.team.id) === String(id)); return s ? s.statistics : null; };
  const val = (id, esHome) => c.mercado === "Goals"
    ? (fixtureConStats.goals ? (esHome ? fixtureConStats.goals.home : fixtureConStats.goals.away) : null)
    : statFutbol(st(id), c.mercado);
  const vh = val(home, true), va = val(away, false);
  if (c.equipo === "home") return vh;
  if (c.equipo === "away") return va;
  return vh === null || va === null ? null : vh + va;
}

function fechaArgentina(d) {
  return (d || new Date()).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
}

module.exports = {
  UMBRAL, ULTIMOS, MINIMO_PARTIDOS, MERCADOS_FUTBOL, MERCADOS_NFL, MINIMOS, lineaMinima,
  candidatosFutbol, candidatosNfl, valorRealFutbol, valorNfl, statFutbol, fechaArgentina, numero, wilson, etiquetaRival
};
