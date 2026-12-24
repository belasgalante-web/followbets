// Generación y resolución de "Seguras del día" — compartido entre la función programada
// (seguras-diario.js, 7:00 de Argentina) y el endpoint que lee la app (seguras.js).
//
// Documento guardado: store "seguras", clave dia:{YYYY-MM-DD} =
// { fecha, generado, completo, procesados:[clave], partidos:{clave: {info, candidatos}},
//   resultadosActualizados }
// donde clave = "f-{fixtureId}" (fútbol) o "n-{gameId}" (NFL).

const { getStore } = require("@netlify/blobs");
const { LIGAS_OBJETIVO, claveIndiceEquipo } = require("./partidos-comun");
const { claveNflIndiceEquipo, claveNflPartido, ETAPAS_OBJETIVO } = require("./nfl-historico");
const { candidatosFutbol, candidatosNfl, valorRealFutbol, valorNfl, fechaArgentina } = require("./seguras-comun");

const BASE_URL = "https://v3.football.api-sports.io";
const BASE_URL_AMERICANO = "https://v1.american-football.api-sports.io";
const TZ = "America/Argentina/Buenos_Aires";
const LIGA_NFL = 1;

const FUTBOL_FINAL = ["FT", "AET", "PEN"];
const FUTBOL_VIVO = ["1H", "HT", "2H", "ET", "BT", "P", "LIVE", "INT", "SUSP"];
const FUTBOL_ANULADO = ["PST", "CANC", "ABD", "AWD", "WO"];
const NFL_FINAL = ["FT", "AOT"];
const NFL_VIVO = ["Q1", "Q2", "Q3", "Q4", "OT", "HT"];
const NFL_ANULADO = ["CANC", "PST"];

// Subir VERSION cuando cambia el criterio: un día ya guardado con otra versión se rearma.
const VERSION = 3; // 3: mínimos por mercado/liga y NFL solo puntos (20/12/2026)
function claveDia(fecha) { return `dia:${fecha}`; }

async function leerDia(fecha) {
  return getStore("seguras").get(claveDia(fecha), { type: "json" }).catch(() => null);
}
async function guardarDia(doc) {
  await getStore("seguras").setJSON(claveDia(doc.fecha), doc);
}

async function pedirJSON(url, headers) {
  const r = await fetch(url, { headers });
  return r.json();
}
function erroresApi(data) {
  if (!data || !data.errors) return [];
  return Array.isArray(data.errors) ? data.errors : Object.values(data.errors);
}

// Partidos de fútbol del día: primero el caché que ya mantiene partidos-dia-cache.js
// (sin gastar pedidos); si no está (otro día), un pedido a la API.
async function partidosFutbolDelDia(fecha, headers) {
  let lista = null;
  const cache = await getStore("games-cache").get(`fixtures-dia-${fecha}`, { type: "json" }).catch(() => null);
  if (cache && Array.isArray(cache.response)) lista = cache.response;
  if (!lista) {
    const data = await pedirJSON(`${BASE_URL}/fixtures?date=${fecha}&timezone=${encodeURIComponent(TZ)}`, headers);
    if (erroresApi(data).length) throw new Error("API fútbol: " + JSON.stringify(data.errors));
    lista = data.response || [];
  }
  return lista.filter(f => f && f.fixture && LIGAS_OBJETIVO.includes(f.league.id));
}

// NFL del día (zona Argentina): mismo criterio que fixtures-dia-americano de football.js.
async function partidosNflDelDia(fecha, headers) {
  const sig = new Date(`${fecha}T00:00:00Z`); sig.setUTCDate(sig.getUTCDate() + 1);
  const fechas = [fecha, sig.toISOString().slice(0, 10)];
  const porId = new Map();
  for (const f of fechas) {
    try {
      const d = await pedirJSON(`${BASE_URL_AMERICANO}/games?date=${f}&timezone=${encodeURIComponent(TZ)}`, headers);
      if (erroresApi(d).length) continue;
      (d.response || []).forEach(g => { if (g && g.game && g.league && g.league.id === LIGA_NFL) porId.set(g.game.id, g); });
    } catch (e) { /* sin NFL ese día */ }
  }
  return [...porId.values()].filter(g => {
    const ts = g.game.date && g.game.date.timestamp;
    return ts && fechaArgentina(new Date(ts * 1000)) === fecha;
  });
}

// Genera (o continúa) la lista del día. presupuestoMs corta el proceso para no pasarse del
// límite de la función; lo que falta queda para la próxima llamada (completo:false).
async function generarDia(fecha, headers, presupuestoMs) {
  const inicio = Date.now();
  let doc = await leerDia(fecha);
  if (!doc || doc.version !== VERSION) doc = { version: VERSION, fecha, generado: null, completo: false, procesados: [], partidos: {}, resultadosActualizados: null };
  if (doc.completo) return doc;
  const hechos = new Set(doc.procesados);

  const storeFutbol = getStore("partidos-completos");
  const futbol = await partidosFutbolDelDia(fecha, headers);
  let cortado = false;

  // Fútbol: de a 6 partidos en paralelo (2 lecturas de índice por partido).
  const pendientesF = futbol.filter(f => !hechos.has(`f-${f.fixture.id}`));
  for (let i = 0; i < pendientesF.length; i += 6) {
    if (Date.now() - inicio > presupuestoMs) { cortado = true; break; }
    const lote = pendientesF.slice(i, i + 6);
    await Promise.all(lote.map(async f => {
      const [ih, ia] = await Promise.all([
        storeFutbol.get(claveIndiceEquipo(f.teams.home.id), { type: "json" }).catch(() => null),
        storeFutbol.get(claveIndiceEquipo(f.teams.away.id), { type: "json" }).catch(() => null)
      ]);
      const clave = `f-${f.fixture.id}`;
      doc.partidos[clave] = {
        info: {
          deporte: "futbol", id: f.fixture.id, kickoff: f.fixture.date,
          liga: { id: f.league.id, nombre: f.league.name, logo: f.league.logo },
          home: { id: f.teams.home.id, nombre: f.teams.home.name, logo: f.teams.home.logo },
          away: { id: f.teams.away.id, nombre: f.teams.away.name, logo: f.teams.away.logo }
        },
        candidatos: candidatosFutbol(f, ih, ia).map(c => ({ ...c, resultado: null }))
      };
      doc.procesados.push(clave);
    }));
  }

  // NFL: solo si sobra tiempo (cada equipo son 1 + hasta 14 lecturas).
  if (!cortado && Date.now() - inicio < presupuestoMs) {
    let nfl = [];
    try { nfl = await partidosNflDelDia(fecha, headers); } catch (e) { nfl = []; }
    const storeNfl = getStore("nfl-historico");
    for (const g of nfl) {
      const clave = `n-${g.game.id}`;
      if (hechos.has(clave)) continue;
      if (Date.now() - inicio > presupuestoMs) { cortado = true; break; }
      const kickoff = g.game.date.timestamp * 1000;
      const historial = async (teamId, esLocal) => {
        const idx = (await storeNfl.get(claveNflIndiceEquipo(teamId), { type: "json" }).catch(() => null)) || [];
        const entradas = idx
          .filter(e => e.esLocal === esLocal && ETAPAS_OBJETIVO.includes(e.stage) && new Date(e.fecha).getTime() < kickoff)
          .sort((a, b) => new Date(b.fecha) - new Date(a.fecha))
          .slice(0, 14);
        const docs = await Promise.all(entradas.map(e => storeNfl.get(claveNflPartido(e.gameId), { type: "json" }).catch(() => null)));
        return entradas.map((entrada, i) => ({ entrada, partido: docs[i] })).filter(x => x.partido);
      };
      const [ph, pa] = await Promise.all([historial(g.teams.home.id, true), historial(g.teams.away.id, false)]);
      doc.partidos[clave] = {
        info: {
          deporte: "nfl", id: g.game.id, kickoff: new Date(kickoff).toISOString(),
          liga: { id: LIGA_NFL, nombre: "NFL", logo: g.league && g.league.logo },
          home: { id: g.teams.home.id, nombre: g.teams.home.name, logo: g.teams.home.logo },
          away: { id: g.teams.away.id, nombre: g.teams.away.name, logo: g.teams.away.logo }
        },
        candidatos: candidatosNfl(g.teams.home.id, g.teams.away.id, ph, pa).map(c => ({ ...c, resultado: null }))
      };
      doc.procesados.push(clave);
    }
  }

  doc.completo = !cortado;
  doc.generado = new Date().toISOString();
  await guardarDia(doc);
  return doc;
}

// Marca cada línea: vivo (con el valor que lleva), ok / ko (al terminar) o anulado.
// Throttle: como mucho una vez cada 90 s por día, y solo para partidos ya empezados que
// todavía no quedaron resueltos — así la pantalla puede pedirlo seguido sin gastar API.
async function resolverResultados(doc, headers, forzar) {
  const ahora = Date.now();
  if (!forzar && doc.resultadosActualizados && ahora - new Date(doc.resultadosActualizados).getTime() < 90000) return doc;
  const pendientes = Object.entries(doc.partidos).filter(([, p]) =>
    new Date(p.info.kickoff).getTime() <= ahora && p.candidatos.some(c => !c.resultado || c.resultado.estado === "vivo" || c.resultado.enVivo));
  if (!pendientes.length) return doc;

  const marcar = (p, estadoPartido, valorDe) => {
    p.candidatos.forEach(c => {
      if (c.resultado && c.resultado.estado !== "vivo" && !c.resultado.enVivo) return;
      if (estadoPartido === "anulado") { c.resultado = { estado: "anulado", valor: null }; return; }
      const v = valorDe(c);
      if (v === null || v === undefined) return;
      if (estadoPartido === "final") c.resultado = { estado: v > c.linea ? "ok" : "ko", valor: v };
      // Todas las líneas son "más de": si en vivo ya la superó, ya no se puede deshacer → cumplida.
      else if (estadoPartido === "vivo") c.resultado = v > c.linea ? { estado: "ok", valor: v, enVivo: true } : { estado: "vivo", valor: v };
    });
  };

  // Fútbol: /fixtures?ids= trae estado + estadísticas de hasta 20 partidos por pedido.
  const futbol = pendientes.filter(([, p]) => p.info.deporte === "futbol");
  for (let i = 0; i < futbol.length; i += 20) {
    const lote = futbol.slice(i, i + 20);
    try {
      const data = await pedirJSON(`${BASE_URL}/fixtures?ids=${lote.map(([, p]) => p.info.id).join("-")}`, headers);
      const porId = new Map((data.response || []).map(f => [f.fixture.id, f]));
      lote.forEach(([, p]) => {
        const f = porId.get(p.info.id);
        if (!f) return;
        const st = f.fixture.status.short;
        const estado = FUTBOL_FINAL.includes(st) ? "final" : FUTBOL_VIVO.includes(st) ? "vivo" : FUTBOL_ANULADO.includes(st) ? "anulado" : null;
        if (estado) marcar(p, estado, c => valorRealFutbol(f, c));
      });
    } catch (e) { /* se reintenta en la próxima */ }
  }

  // NFL: estado y puntos con /games?id=; yardas con /games/statistics/teams?id=.
  const nfl = pendientes.filter(([, p]) => p.info.deporte === "nfl");
  for (const [, p] of nfl) {
    try {
      const d = await pedirJSON(`${BASE_URL_AMERICANO}/games?id=${p.info.id}`, headers);
      const g = (d.response || [])[0];
      if (!g) continue;
      const st = g.game.status && g.game.status.short;
      const estado = NFL_FINAL.includes(st) ? "final" : NFL_VIVO.includes(st) ? "vivo" : NFL_ANULADO.includes(st) ? "anulado" : null;
      if (!estado) continue;
      let estad = [];
      if (estado !== "anulado" && p.candidatos.some(c => c.mercado !== "Points")) {
        const ds = await pedirJSON(`${BASE_URL_AMERICANO}/games/statistics/teams?id=${p.info.id}`, headers);
        estad = ds.response || [];
      }
      const partido = { teams: g.teams, scores: g.scores, estadisticasEquipos: estad };
      const val = (teamId, c) => valorNfl(partido, teamId, c.mercado);
      marcar(p, estado, c => {
        if (c.equipo === "home") return val(p.info.home.id, c);
        if (c.equipo === "away") return val(p.info.away.id, c);
        const a = val(p.info.home.id, c), b = val(p.info.away.id, c);
        return a === null || b === null ? null : a + b;
      });
    } catch (e) { /* se reintenta en la próxima */ }
  }

  doc.resultadosActualizados = new Date().toISOString();
  await guardarDia(doc);
  return doc;
}

module.exports = { generarDia, resolverResultados, leerDia, guardarDia, claveDia, VERSION, partidosFutbolDelDia, partidosNflDelDia };
