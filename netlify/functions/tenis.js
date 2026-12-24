// Tenis ATP y WTA, singles (24/12/2026): resultados set por set, H2H, líneas de games y marcador en vivo.
// Todo sale de ESPN. Historial desde 2020 en blobs "tenis" (lo junta tenis-guardar.js). Sin aces, breaks ni
// dobles faltas: ESPN no los trae. Mismas acciones y misma forma que nba.js y mlb.js.
//   ?action=dia&fecha=  ·  partido&id=  ·  previa&local=&visitante=&antes=  ·  equipo&id=  ·  jugadores  ·  estado
const { connectLambda, getStore } = require("@netlify/blobs");
const { hoyArgentina, sumarDias, diaArgentina } = require("./lib/nba-comun");
const T = require("./lib/tenis-comun");
const CUANTOS = 130; // casi dos temporadas: los partidos a 5 sets son pocos por año
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/tennis";

let memoria = null; // historial armado; los años cerrados no cambian y el actual se relee cada 10 minutos
async function historial() {
  if (memoria && Date.now() - memoria.ts < 10 * 60000) return memoria.h;
  const s = getStore("tenis"), hoy = new Date().getUTCFullYear(), viejos = (memoria && memoria.anios) || {}, anios = {};
  const claves = []; for (let a = Number(T.DESDE.slice(0, 4)); a <= hoy + 1; a++) claves.push(a);
  await Promise.all(claves.map(async a => { anios[a] = a < hoy && viejos[a] ? viejos[a] : await s.get(`a:${a}`, { type: "json" }); }));
  const lista = claves.map(a => anios[a]).filter(Boolean);
  memoria = { ts: Date.now(), anios, hasta: lista.length ? lista[lista.length - 1].hasta : null, h: T.historial(lista) };
  return memoria.h;
}

exports.handler = async function (event) {
  const p = event.queryStringParameters || {}, valido = id => /^6\d{9}$/.test(id || "");
  try {
    connectLambda(event);
    if (p.action === "dia") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.fecha || "")) return error(400, "Falta el parámetro 'fecha' (AAAA-MM-DD).");
      const partidos = [...await ejemplos(event, p.fecha), ...await partidosEspn(p.fecha, sumarDias(p.fecha, 1))].filter(x => diaArgentina(x.inicio) === p.fecha).sort((a, b) => a.inicio.localeCompare(b.inicio));
      const activo = partidos.some(x => T.enJuego(x.estado) || (x.estado === "NS" && Date.parse(x.inicio) < Date.now() + 10 * 60000));
      return ok({ partidos }, activo ? 20 : p.fecha >= hoyArgentina() ? 300 : 3600);
    }
    if (p.action === "partido") {
      if (!valido(p.id)) return error(400, "Falta el parámetro 'id'.");
      const hoy = hoyArgentina(), buscar = async (a, b) => (await partidosEspn(a, b)).find(x => x.id === p.id);
      // Primero los de estos días (en vivo), después el historial y por último los que vienen.
      const x = /^69999990/.test(p.id) ? (await Promise.all([hoy, sumarDias(hoy, 1)].map(f => ejemplos(event, f)))).flat().find(e => e.id === p.id) : await buscar(sumarDias(hoy, -1), sumarDias(hoy, 1)) || (await historial()).porId(p.id) || await buscar(hoy, sumarDias(hoy, 21));
      if (!x) return error(404, "No se encontró ese partido.");
      const horas = (Date.now() - Date.parse(x.inicio)) / 3600000;
      return ok({ partido: x, equipos: {}, jugadores: {}, curva: null }, x.estado === "FT" ? (horas > 24 ? 86400 : 300) : x.estado === "NS" && horas < 0 ? 120 : 20);
    }
    if (p.action === "previa") {
      const antes = new Date(p.antes || "");
      if (!valido(p.local) || !valido(p.visitante) || isNaN(antes)) return error(400, "Faltan los parámetros 'local', 'visitante' y/o 'antes'.");
      const h = await historial(), L = Number(p.local), V = Number(p.visitante), a = antes.toISOString();
      const local = h.ultimos(L, a, CUANTOS), visitante = h.ultimos(V, a, CUANTOS), h2h = h.ultimos(L, a, 15, V);
      return ok(unificar(T.conNombres({ local: local.map(T.paraHistorial), visitante: visitante.map(T.paraHistorial), h2h: h2h.map(T.paraHistorial), plantel_local: [], plantel_visitante: [] }, [...local, ...visitante, ...h2h]), h, [L, V]), 600);
    }
    if (p.action === "equipo") {
      if (!valido(p.id)) return error(400, "Falta el parámetro 'id'.");
      const h = await historial(), id = Number(p.id), yo = h.canon(id), hoy = hoyArgentina(), pasados = h.ultimos(id, null, CUANTOS);
      let nuevos = [];
      try { nuevos = (await partidosEspn(sumarDias(hoy, -1), sumarDias(hoy, 21))).filter(x => h.canon(x.local.id) === yo || h.canon(x.visitante.id) === yo); } catch (e) { /* sale igual con el historial */ }
      const ya = new Set(pasados.map(x => x.id)), recien = nuevos.filter(x => x.estado === "FT" && !ya.has(x.id) && x.cuartosLocal.length).reverse();
      const todos = [...recien, ...pasados], proximos = nuevos.filter(x => x.estado === "NS"), enJuego = nuevos.filter(x => T.enJuego(x.estado));
      return ok(unificar(T.conNombres({ pasados: todos.map(T.paraHistorial), proximos: proximos.map(T.paraHistorial), enJuego, plantel: [], promedios: {} }, [...todos, ...proximos, ...enJuego]), h, [id]), enJuego.length ? 60 : 600);
    }
    if (p.action === "jugadores") return ok({ lista: (await historial()).lista(4) }, 21600);
    if (p.action === "estado") { const h = await historial(); return ok({ hasta: memoria.hasta, partidos: h.total, jugadores: h.jugadores, porAnio: Object.fromEntries(Object.entries(memoria.anios).map(([a, g]) => [a, g ? g.partidos.length : 0])) }, 60); }
    return error(400, "Acción no reconocida.");
  } catch (e) {
    console.error("tenis", p.action, e.message);
    return error(502, "No se pudo conectar con el servicio de estadísticas.");
  }
};

// Si el jugador pedido es uno de los repetidos de ESPN, la respuesta vuelve con el id que se pidió.
function unificar(r, h, ids) {
  let txt = JSON.stringify(r);
  ids.forEach(id => { const c = h.canon(id); if (c !== id) txt = txt.split(String(c)).join(String(id)); });
  return JSON.parse(txt);
}
const guardados = {}; // respuesta de ESPN de los últimos segundos (un Grand Slam pesa 2 MB)
async function rango(desde, hasta) {
  const f = `${desde.replace(/-/g, "")}-${hasta.replace(/-/g, "")}`, g = guardados[f];
  if (g && Date.now() - g.ts < 15000) return g.eventos;
  const l = await Promise.all(["atp", "wta"].map(async t => {
    const r = await fetch(`${ESPN}/${t}/scoreboard?limit=500&dates=${f}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`ESPN ${r.status}`);
    return (await r.json()).events || [];
  }));
  const m = new Map(); // los torneos combinados vienen en los dos circuitos: queda el más completo
  l.flat().forEach(e => { const n = x => (x.groupings || []).reduce((a, b) => a + (b.competitions || []).length, 0), y = m.get(e.id); if (!y || n(e) > n(y)) m.set(e.id, e); });
  Object.keys(guardados).forEach(k => { if (Date.now() - guardados[k].ts > 15000) delete guardados[k]; });
  return (guardados[f] = { ts: Date.now(), eventos: [...m.values()] }).eventos;
}
async function partidosEspn(desde, hasta) {
  const m = new Map(); (await rango(desde, hasta)).flatMap(T.deEvento).forEach(x => m.set(x.id, T.publico(x)));
  return [...m.values()].sort((a, b) => a.inicio.localeCompare(b.inicio));
}
function ok(cuerpo, segundos) {
  return { statusCode: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=0, must-revalidate",
    "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`, "Netlify-Vary": "query=action|fecha|id|local|visitante|antes" }, body: JSON.stringify(cuerpo) };
}
function error(statusCode, mensaje) {
  return { statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify({ error: mensaje }) };
}
exports.interno = { rango };

// TEMPORAL: cruces inventados, solo en la versión de prueba, para ver las pantallas mientras no haya cuadros
// sorteados. Se borra antes de publicar.
async function ejemplos(event, fecha) {
  const host = (event.headers || {}).host || "", hoy = hoyArgentina();
  if (!/^deploy-preview-/.test(host) || (fecha !== hoy && fecha !== sumarDias(hoy, 1))) return [];
  const l = (await historial()).lista(4), j = n => { const x = l.find(y => y[1] === n); return x && { id: x[0], nombre: x[1], corto: x[2], abr: "", logo: x[3] ? `https://a.espncdn.com/i/teamlogos/countries/500/${x[3]}.png` : null, pais: x[4], color: null }; };
  const p = (n, a, b, wta, o) => ({ id: `699999900${n}`, inicio: `${fecha}T23:00:00.000Z`, sinHora: false, estado: "NS", texto: null, liga: { id: wta ? "wta" : "atp", nombre: `EJEMPLO, no es real · ${wta ? "WTA" : "ATP"}`, pais: "", flag: null },
    ronda: "Final", retiro: false, cinco: false, wta, local: j(a), visitante: j(b), pl: null, pv: null, cuartosLocal: [], cuartosVisitante: [], tb: [], ...o });
  const r = fecha === hoy
    ? [p(1, "Francisco Cerundolo", "Tomas Martin Etcheverry", false, { inicio: `${fecha}T15:00:00.000Z`, estado: "Q3", texto: "Set 3", pl: 1, pv: 1, cuartosLocal: [6, 6, 3], cuartosVisitante: [4, 7, 2], tb: [[1, 5, 7]] })]
    : [p(2, "Carlos Alcaraz", "Jannik Sinner", false, { cinco: true }), p(3, "Novak Djokovic", "Alexander Zverev", false, {}), p(4, "Aryna Sabalenka", "Iga Swiatek", true, {})];
  return r.filter(x => x.local && x.visitante);
}
