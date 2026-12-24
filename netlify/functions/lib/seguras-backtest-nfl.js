// Simulación hacia atrás de las Líneas bankers de EQUIPOS de NFL (puntos del equipo y total del
// partido) — Daniel, 24/12/2026: que tengan la barra "Se cumple % · casos parecidos" como los
// jugadores, y que se oculten las que den menos de 80% (igual que en fútbol).
//
// Para cada partido guardado en "nfl-historico" (temporada regular y playoffs, desde 2022) arma
// las líneas que habrían salido con los partidos previos de cada equipo, con el MISMO criterio del
// día a día (candidatosNfl de lib/seguras-comun.js), y anota si se cumplieron.
//
// Store "seguras", clave bt:nfl = { generado, partidos, filas: [[dia, lado, teamId, ok, n, t, etq]],
//   comb: {"lado|racha|etq": [ok, t]} (también con "*" en etq) }
//   lado 0 = local, 1 = visitante, 2 = total · racha 10 = 10/10 · etq 0 respaldada 1 neutral 2 a contramano 3 sin dato
// seguras.js le pega a cada línea de equipo de NFL su % esperado (esperadoNfl).

const { getStore } = require("@netlify/blobs");
const { claveNflPartido, claveNflIndiceTemporada, TEMPORADAS_OBJETIVO, ETAPAS_OBJETIVO } = require("./nfl-historico");
const { candidatosNfl, numero } = require("./seguras-comun");

const CLAVE = "bt:nfl";
const MINIMO_CASOS = 30; // igual que fútbol (segEsperado en la app)
const HISTORIA = 14;     // mismos partidos previos que lee seguras-generar.js
const rachaDe = (n, t) => t === 10 ? n : Math.round(n / t * 10);
const ETQ = { resp: 0, neu: 1, contra: 2 };

async function backtestNfl() {
  const store = getStore("nfl-historico");
  const lista = (await Promise.all(TEMPORADAS_OBJETIVO.map(t => store.get(claveNflIndiceTemporada(t), { type: "json" }).catch(() => null))))
    .flatMap(l => l || []).filter(x => ETAPAS_OBJETIVO.includes(x.stage) && x.fecha && new Date(x.fecha).getTime() < Date.now());
  const ids = [...new Set(lista.map(x => x.gameId))];

  // Solo lo necesario de cada partido: equipos y puntos.
  const partidos = [];
  for (let i = 0; i < ids.length; i += 25) {
    const lote = ids.slice(i, i + 25);
    const docs = await Promise.all(lote.map(id => store.get(claveNflPartido(id), { type: "json" }).catch(() => null)));
    docs.forEach((d, k) => {
      if (!d || !d.teams || !d.scores || !d.scores.home || !d.scores.away) return;
      const ph = numero(d.scores.home.total), pa = numero(d.scores.away.total);
      if (ph === null || pa === null) return;
      const e = lista.find(x => x.gameId === lote[k]);
      partidos.push({
        gameId: lote[k], fecha: e.fecha, ts: new Date(e.fecha).getTime(), homeId: d.teams.home.id, awayId: d.teams.away.id,
        doc: { teams: { home: { id: d.teams.home.id }, away: { id: d.teams.away.id } }, scores: { home: { total: ph }, away: { total: pa } } }
      });
    });
  }
  partidos.sort((a, b) => a.ts - b.ts);

  // Partidos de cada equipo en cada condición, del más viejo al más nuevo.
  const porEquipo = new Map();
  const agregar = (teamId, esLocal, p, oponenteId) => {
    const k = `${teamId}|${esLocal ? 1 : 0}`;
    if (!porEquipo.has(k)) porEquipo.set(k, []);
    porEquipo.get(k).push({ entrada: { oponenteId, fecha: p.fecha }, partido: p.doc, ts: p.ts });
  };
  partidos.forEach(p => { agregar(p.homeId, true, p, p.awayId); agregar(p.awayId, false, p, p.homeId); });
  const previos = (teamId, esLocal, ts) => (porEquipo.get(`${teamId}|${esLocal ? 1 : 0}`) || [])
    .filter(x => x.ts < ts).slice(-HISTORIA).reverse();

  const filas = [], comb = {};
  const sumar = (k, ok) => { const a = comb[k] || (comb[k] = [0, 0]); a[0] += ok; a[1] += 1; };
  for (const p of partidos) {
    const ph = previos(p.homeId, true, p.ts), pa = previos(p.awayId, false, p.ts);
    for (const c of candidatosNfl(p.homeId, p.awayId, ph, pa)) {
      const lado = c.equipo === "home" ? 0 : c.equipo === "away" ? 1 : 2;
      const sh = p.doc.scores.home.total, sa = p.doc.scores.away.total;
      const real = lado === 0 ? sh : lado === 1 ? sa : sh + sa;
      const ok = real > c.linea ? 1 : 0, etq = ETQ[c.etiqueta] === undefined ? 3 : ETQ[c.etiqueta];
      filas.push([Math.floor(p.ts / 86400000), lado, lado === 0 ? p.homeId : lado === 1 ? p.awayId : 0, ok, c.n, c.t, etq]);
      const r = rachaDe(c.n, c.t);
      [[r, etq], [r, "*"], ["*", etq], ["*", "*"]].forEach(([rr, e]) => sumar(`${lado}|${rr}|${e}`, ok));
    }
  }
  const out = { generado: new Date().toISOString(), partidos: partidos.length, lineas: filas.length, filas, comb };
  await getStore("seguras").setJSON(CLAVE, out);
  return { partidos: partidos.length, lineas: filas.length };
}

async function leerBacktestNfl() {
  return getStore("seguras").get(CLAVE, { type: "json" }).catch(() => null);
}

// % esperado de una línea de equipo de NFL: misma racha, lado y tipo de rival; si no hay 30+ casos
// se va generalizando (sin rival, después cualquier racha). null si no hay histórico.
function esperadoNfl(bt, c) {
  if (!bt || !bt.comb) return null;
  const lado = c.equipo === "home" ? 0 : c.equipo === "away" ? 1 : 2, r = rachaDe(c.n, c.t);
  const etq = ETQ[c.etiqueta] === undefined ? 3 : ETQ[c.etiqueta];
  for (const [rr, e, conRival] of [[r, etq, true], [r, "*", false], ["*", etq, true], ["*", "*", false]]) {
    const a = bt.comb[`${lado}|${rr}|${e}`];
    if (a && a[1] >= MINIMO_CASOS) return { ok: a[0], t: a[1], conRival };
  }
  return null;
}
const pasa = e => !!e && Math.round(e.ok / e.t * 100) >= 80; // mismo redondeo que la app

module.exports = { backtestNfl, leerBacktestNfl, esperadoNfl, pasa };
