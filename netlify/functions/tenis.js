// Tenis ATP y WTA, singles (24/12/2026): resultados set por set, H2H, líneas de games y marcador en vivo.
// Todo sale de ESPN. Historial desde 2020 en blobs "tenis" (lo junta tenis-guardar.js). Sin aces, breaks ni
// dobles faltas: ESPN no los trae. Mismas acciones y misma forma que nba.js y mlb.js.
//   ?action=dia&fecha=  ·  partido&id=  ·  previa&local=&visitante=&antes=  ·  equipo&id=  ·  rivales&id=  ·  jugadores  ·  estado  ·  ranks&circuito=atp|wta
const { connectLambda, getStore } = require("@netlify/blobs");
const { hoyArgentina, sumarDias, diaArgentina } = require("./lib/nba-comun");
const T = require("./lib/tenis-comun");
const R = require("./lib/ranks-comun");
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
      const partidos = (await partidosEspn(p.fecha, sumarDias(p.fecha, 1))).filter(x => diaArgentina(x.inicio) === p.fecha).sort((a, b) => a.inicio.localeCompare(b.inicio));
      const activo = partidos.some(x => T.enJuego(x.estado) || (x.estado === "NS" && Date.parse(x.inicio) < Date.now() + 10 * 60000));
      return ok({ partidos }, activo ? 20 : p.fecha >= hoyArgentina() ? 300 : 3600);
    }
    if (p.action === "partido") {
      if (!valido(p.id)) return error(400, "Falta el parámetro 'id'.");
      const hoy = hoyArgentina(), buscar = async (a, b) => (await partidosEspn(a, b)).find(x => x.id === p.id);
      // Primero los de estos días (en vivo), después el historial y por último los que vienen.
      const x = await buscar(sumarDias(hoy, -1), sumarDias(hoy, 1)) || (await historial()).porId(p.id) || await buscar(hoy, sumarDias(hoy, 21));
      if (!x) return error(404, "No se encontró ese partido.");
      const horas = (Date.now() - Date.parse(x.inicio)) / 3600000;
      return ok({ partido: x, equipos: {}, jugadores: {}, curva: null }, x.estado === "FT" ? (horas > 24 ? 86400 : 300) : x.estado === "NS" && horas < 0 ? 120 : 20);
    }
    if (p.action === "previa") {
      const antes = new Date(p.antes || "");
      if (!valido(p.local) || !valido(p.visitante) || isNaN(antes)) return error(400, "Faltan los parámetros 'local', 'visitante' y/o 'antes'.");
      const h = await historial(), L = Number(p.local), V = Number(p.visitante), a = antes.toISOString();
      const local = h.ultimos(L, a, CUANTOS), visitante = h.ultimos(V, a, CUANTOS), h2h = h.ultimos(L, a, 40, V);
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
    // Pestaña H2H de la ficha del jugador (24/12/2026): todos sus partidos del historial (desde 2020), para
    // agruparlos por rival en la app. Los terminados en las últimas horas los suma la app con los de action=equipo.
    if (p.action === "rivales") {
      if (!valido(p.id)) return error(400, "Falta el parámetro 'id'.");
      const h = await historial(), id = Number(p.id), todos = h.ultimos(id, null, 5000);
      return ok(unificar(T.conNombres({ partidos: todos.map(x => { const { est, ...r } = T.paraHistorial(x); return r; }) }, todos), h, [id]), 1800);
    }
    if (p.action === "ranks") return ok(await ranks(p.circuito === "wta"), 1800);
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
// Solapa Ranks: ranking oficial de ESPN y, del historial, cómo viene cada jugador en el año (cuadro principal,
// sin clasificación). En enero, hasta juntar 200 partidos, se muestra el año anterior.
async function ranks(wta) {
  const [h, oficial] = await Promise.all([historial(), rankingOficial(wta ? "wta" : "atp").catch(e => { console.error("tenis ranking", e.message); return []; })]);
  const todos = h.todos().filter(x => !!x.wta === wta && x.ronda !== "Clasificación"), actual = Number(hoyArgentina().slice(0, 4));
  const del = a => todos.filter(x => x.inicio.slice(0, 4) === String(a));
  let anio = actual, l = del(actual);
  if (l.length < 200) { anio--; l = del(anio); }
  const js = new Map(), sets = new Map(); let completos = 0;
  l.forEach(x => {
    const gl = x.cuartosLocal.reduce((a, b) => a + b, 0), gv = x.cuartosVisitante.reduce((a, b) => a + b, 0);
    [[x.local, x.pl > x.pv, x.cuartosLocal[0] > x.cuartosVisitante[0], true], [x.visitante, x.pv > x.pl, x.cuartosVisitante[0] > x.cuartosLocal[0], false]].forEach(([j, gano, primero, local]) => {
      if (!js.has(j.id)) js.set(j.id, { j, pj: 0, g: 0, set1: 0, tb: 0, tbG: 0, games: 0, comp: 0 });
      const o = js.get(j.id);
      o.pj++; if (gano) o.g++; if (primero) o.set1++;
      x.tb.forEach(t => { o.tb++; if ((t[1] > t[2]) === local) o.tbG++; });
      if (!x.retiro) { o.comp++; o.games += gl + gv; }
    });
    if (!x.retiro) { const k = `${Math.max(x.pl, x.pv)}-${Math.min(x.pl, x.pv)}`; sets.set(k, (sets.get(k) || 0) + 1); completos++; }
  });
  // Mínimos según quien más jugó: con el año completo, unos 30 partidos y unos 12 tie-breaks.
  const masJugo = Math.max(...[...js.values()].map(o => o.pj)), lista = [...js.values()].filter(o => o.pj >= 0.4 * masJugo);
  const minTb = Math.max(4, Math.round(0.15 * masJugo));
  const cat = (label, valor, texto) => ({ label, filas: R.mejores(lista, valor, R.TOP_JUGADORES).map(({ x, v }) => ({ escudo: x.j.logo, nombre: x.j.nombre, valor: texto(v) })) });
  const pct = v => Math.round(v) + "%", victorias = cat("Victorias", o => o.g, String);
  const miles = n => String(n).replace(/\B(?=(\d{3})+$)/g, ".");
  const porNombre = new Map([...js.values()].map(o => [o.j.nombre, o]));
  const puesto = r => { const o = porNombre.get(r.nombre); return { foto: r.logo || (o && o.j.logo), nombre: r.nombre, equipo: o ? `${o.g}-${o.pj - o.g} en ${anio}` : "", valor: miles(r.puntos) }; };
  return {
    temporada: String(anio), anterior: anio !== actual, partidos: l.length, conRanking: oficial.length > 0,
    podio: oficial.length ? { titulo: `Ranking ${wta ? "WTA" : "ATP"}`, unidad: "puntos", items: oficial.slice(0, 3).map(puesto) }
      : { titulo: "Más victorias", unidad: `en ${anio}`, items: R.mejores(lista, o => o.g, 3).map(({ x, v }) => ({ foto: x.j.logo, nombre: x.j.nombre, equipo: `${v}-${x.pj - v}`, valor: String(v) })) },
    jugadores: [...(oficial.length ? [{ label: "Ranking", filas: oficial.slice(0, 10).map(r => ({ escudo: puesto(r).foto, nombre: r.nombre, valor: miles(r.puntos) })) }] : []), victorias,
      cat("Partidos ganados", o => 100 * o.g / o.pj, pct), cat("Primer set ganado", o => 100 * o.set1 / o.pj, pct), cat("Tie-breaks ganados", o => o.tb >= minTb ? 100 * o.tbG / o.tb : null, pct)],
    equipos: [cat("Games por partido", o => o.comp ? o.games / o.comp : null, R.uno), cat("Tie-breaks por partido", o => o.tb / o.pj, v => v.toFixed(2))],
    ganador: null,
    tira: { titulo: "Resultados más repetidos", items: [...sets].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([marcador, n]) => ({ marcador, porcentaje: R.porc(n, completos) })) }
  };
}
async function rankingOficial(circuito) {
  const r = await fetch(`${ESPN}/${circuito}/rankings`, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`ESPN ${r.status}`);
  const d = await r.json(), l = ((d.rankings || [])[0] || {}).ranks || [];
  return l.filter(x => x.current > 0 && x.athlete && x.athlete.displayName && x.points > 0).sort((a, b) => a.current - b.current).slice(0, 10)
    .map(x => ({ nombre: x.athlete.displayName, puntos: Math.round(x.points), logo: (x.athlete.flag && x.athlete.flag.href) || (typeof x.athlete.flag === "string" ? x.athlete.flag : null) }));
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
    "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`, "Netlify-Vary": "query=action|circuito|fecha|id|local|visitante|antes" }, body: JSON.stringify(cuerpo) };
}
function error(statusCode, mensaje) {
  return { statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify({ error: mensaje }) };
}
exports.interno = { rango };
