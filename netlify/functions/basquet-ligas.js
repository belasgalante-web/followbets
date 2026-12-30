// Básquet fuera de NBA/NCAA: marcador, cuartos y lo básico de equipo (24/12/2026). Dos fuentes:
//   - Euroliga y EuroCup: su propia API pública, sin clave ni tope. Trae la temporada entera, así que
//     además hay historial, H2H, líneas de puntos y posiciones. Vivo cada 20 segundos.
//   - Las demás (LIGAS_API: FIBA, España, Argentina, Turquía, Grecia, Italia, Francia, Brasil, Uruguay):
//     API-Basketball con el plan gratis. 100 pedidos por día (de 21 a 21 h de acá) y solo ayer, hoy y
//     mañana. Un pedido trae el día entero de todas las ligas; en vivo se renueva cada 5 a 15 minutos, según lo gastado.
//     Los resultados se van guardando: el historial de cada equipo arranca el 23/12/2026.
//
// Mismas acciones y misma forma que nba.js: dia, partido, previa, equipo, posiciones. Además:
//   ?action=clubes     equipos conocidos (para el buscador): Euroliga, EuroCup y los que ya jugaron en las demás ligas
//   ?action=ranks&copa=E · ?action=ranks&copa=18   solapa Ranks de Euroliga y Liga Nacional (solo equipos)
//   ?action=estado     pedidos de API-Basketball usados hoy y avance de la carga de historial
//
// Store "basquet-ligas": euro:{E|U}{año} · dia:{fecha} · j:{id} (partido terminado) · eq:{id} (partidos
// de cada equipo) · clubes (los vistos en las demás ligas) · st2:{id} (estadísticas) · cuota:{día UTC}.

const { connectLambda, getStore } = require("@netlify/blobs");
const { hoyArgentina, sumarDias, diaArgentina } = require("./lib/nba-comun");
const C = require("./lib/basquet-ligas-comun");
const R = require("./lib/ranks-comun");
const { MAX_EQUIPO, pares } = require("./lib/basquet-historial-comun");

const API = "https://v1.basketball.api-sports.io", EURO = "https://api-live.euroleague.net", EURO_VIVO = "https://live.euroleague.net/api";
const TOPE_DIARIO = 95, RESERVA_FICHAS = 20; // los últimos 20 pedidos del día quedan para la lista de partidos
// Solo se muestran ligas con historial completo (Daniel, 24/12/2026). De API-Basketball, por ahora la Liga
// Nacional (29/12/2026). Las demás se guardan igual pero no se muestran: para sumar una, su id acá y el
// selector en index.html (BASQUET_SELECTOR).
const LIGAS_VISIBLES = [18];
const visible = x => LIGAS_VISIBLES.some(l => x.liga && x.liga.id === `api-${l}`);
const MIN = 60000, HORA = 60 * MIN;

exports.handler = async function (event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  try {
    if (p.action === "dia") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.fecha || "")) return error(400, "Falta el parámetro 'fecha' (AAAA-MM-DD).");
      const listas = await Promise.all([euroDelDia("E", p.fecha), euroDelDia("U", p.fecha), apiVisibles(p.fecha)].map(x => Promise.resolve(x)).map(x => x.catch(e => { console.error("basquet-ligas", e.message); return null; })));
      if (listas.every(l => l === null)) throw new Error("sin fuentes");
      // Al abrir hoy se cierra también ayer (un pedido, si algo quedó sin terminar): si no, faltaría en el historial.
      if (p.fecha === hoyArgentina()) await apiDelDia(sumarDias(p.fecha, -1)).catch(() => {});
      const partidos = listas.flatMap(l => l || []).sort((a, b) => a.inicio.localeCompare(b.inicio));
      const activo = partidos.some(x => C.enJuego(x.estado) || (x.estado === "NS" && Math.abs(Date.parse(x.inicio) - Date.now()) < 15 * MIN));
      return ok({ partidos: partidos.map(C.conNombreLocal) }, activo ? 20 : p.fecha >= hoyArgentina() ? 300 : 1800);
    }
    if (p.action === "partido") {
      if (!/^\d{10}$/.test(p.id || "")) return error(400, "Falta el parámetro 'id'.");
      const x = await (Number(p.id) >= C.BASE_EURO ? fichaEuro(p.id) : fichaApi(p.id));
      if (!x) return error(404, "No se encontró ese partido.");
      const horas = (Date.now() - Date.parse(x.partido.inicio)) / HORA;
      return ok({ jugadores: {}, curva: null, ...x, partido: C.conNombreLocal(x.partido) }, x.partido.estado === "FT" ? (horas > 24 && Object.keys(x.equipos).length ? 86400 : 300) : x.partido.estado === "NS" && horas < 0 ? 120 : 20);
    }
    if (p.action === "previa") {
      const antes = new Date(p.antes || "");
      if (!/^\d{10}$/.test(p.local || "") || !/^\d{10}$/.test(p.visitante || "") || isNaN(antes)) return error(400, "Faltan los parámetros 'local', 'visitante' y/o 'antes'.");
      const L = Number(p.local), V = Number(p.visitante), corte = antes.toISOString();
      const [dl, dv] = await Promise.all([jugadosDe(L), jugadosDe(V)]);
      const previos = l => l.filter(x => x.inicio < corte);
      const local = previos(dl).slice(0, 20), visitante = previos(dv).slice(0, 20), h2h = previos(dl).filter(x => x.local.id === V || x.visitante.id === V).slice(0, 20);
      return ok(C.conNombres({ local: local.map(C.paraHistorial), visitante: visitante.map(C.paraHistorial), h2h: h2h.map(C.paraHistorial), plantel_local: [], plantel_visitante: [] }, [...local, ...visitante, ...h2h]), 1800);
    }
    if (p.action === "equipo") {
      if (!/^\d{10}$/.test(p.id || "")) return error(400, "Falta el parámetro 'id'.");
      const id = Number(p.id), es = x => x.local.id === id || x.visitante.id === id, hoy = hoyArgentina();
      let proximos;
      if (id >= C.BASE_EURO) { const t = await temporada(C.copaDe(id).clave, anioActual()); proximos = t.juegos.filter(j => (j.l === id || j.v === id) && j.pl === undefined && Date.parse(j.ini) > Date.now() - 5 * HORA).map(j => C.partidoEuro(j, t.clubes)); }
      else {
        const manana = sumarDias(hoy, 1), [cerca, lejos] = await Promise.all([Promise.all([hoy, manana].map(f => apiDelDia(f).catch(() => []))), calendario().catch(() => [])]);
        proximos = cerca.flat().filter(x => x.estado === "NS").concat(lejos.filter(x => diaArgentina(x.inicio) > manana)).filter(es);
      }
      const vivos = (id >= C.BASE_EURO ? await euroDelDia(C.copaDe(id).clave, hoy) : await apiDelDia(hoy).catch(() => [])).filter(x => es(x) && C.enJuego(x.estado));
      const fuera = new Set(vivos.map(x => x.id)), pasados = (await jugadosDe(id)).slice(0, 20);
      proximos = proximos.filter(x => !fuera.has(x.id)).slice(0, 30);
      return ok(C.conNombres({ pasados: pasados.map(C.paraHistorial), proximos: proximos.map(C.paraHistorial), enJuego: vivos.map(C.conNombreLocal), plantel: [], promedios: {} }, [...pasados, ...proximos, ...vivos]), vivos.length ? 60 : 600);
    }
    if (p.action === "posiciones") {
      if (LIGAS_VISIBLES.includes(Number(p.copa))) return ok({ grupos: tablaLiga(await jugadosLiga(Number(p.copa), anioActual())) }, 600);
      const copa = C.COPAS[p.copa];
      if (!copa) return error(400, "Falta el parámetro 'copa'.");
      const anio = anioActual(), t = await temporada(copa.clave, anio);
      const ronda = Math.max(0, ...t.juegos.filter(j => j.pl !== undefined && j.f === "RS").map(j => j.r || 0));
      if (!ronda) return ok({ grupos: [] }, 3600);
      return ok({ grupos: C.tablaEuro(copa, await pedir(`${EURO}/v3/competitions/${copa.clave}/seasons/${copa.clave}${anio}/rounds/${ronda}/basicstandings`)) }, 600);
    }
    if (p.action === "ranks") {
      if (p.copa !== "E" && p.copa !== "18") return error(400, "Falta el parámetro 'copa'.");
      return ok(await ranks(p.copa), 1800);
    }
    if (p.action === "clubes") {
      const [e, u, otros] = await Promise.all([temporada("E", anioActual()), temporada("U", anioActual()), clubesVisibles()]);
      return ok({ equipos: { ...otros, ...u.clubes, ...e.clubes } }, 3 * 3600);
    }
    if (p.action === "estado") return ok({ usados: await usados(), tope: TOPE_DIARIO, carga: await leer("carga") }, 0);
    return error(400, "Acción no reconocida.");
  } catch (e) {
    console.error("basquet-ligas", p.action, e.message);
    return error(502, "No se pudo conectar con el servicio de estadísticas.");
  }
};

const store = () => getStore("basquet-ligas");
const leer = clave => store().get(clave, { type: "json" }).catch(() => null);
const guardar = (clave, v) => store().setJSON(clave, v).catch(() => {});

// ---------- Euroliga / EuroCup ----------
const anioActual = () => { const d = new Date(); return d.getUTCMonth() >= 7 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; };
async function temporada(clave, anio) {
  const k = `euro:${clave}${anio}`, g = await leer(k), ahora = Date.now();
  // Vale 6 horas; 5 minutos si hay un partido que ya tendría que haber terminado y no figura.
  const falta = g && g.juegos.some(j => j.pl === undefined && Date.parse(j.ini) < ahora - 100 * MIN && Date.parse(j.ini) > ahora - 12 * HORA);
  if (g && ahora - g.ts < (anio < anioActual() ? 30 * 24 * HORA : falta ? 5 * MIN : 6 * HORA)) return g;
  try {
    const t = C.temporadaEuro(C.COPAS[clave], anio, await pedir(`${EURO}/v2/competitions/${clave}/seasons/${clave}${anio}/games?limit=1000`));
    if (!t.juegos.length) throw new Error(`temporada ${clave}${anio} vacía`);
    await guardar(k, { ts: ahora, ...t });
    return t;
  } catch (e) { if (g) return g; throw e; }
}
async function conVivo(j, clubes) {
  const x = C.partidoEuro(j, clubes), desde = Date.now() - Date.parse(j.ini);
  if (x.estado === "FT" || desde < -10 * MIN || desde > 6 * HORA) return x;
  const { copa, anio, codigo } = C.datosPartido(j.id);
  return C.aplicarVivoEuro(x, await pedir(`${EURO_VIVO}/Header?gamecode=${codigo}&seasoncode=${copa.clave}${anio}`).catch(() => null));
}
async function euroDelDia(clave, fecha) {
  const t = await temporada(clave, anioActual());
  return Promise.all(t.juegos.filter(j => diaArgentina(j.ini) === fecha).map(j => conVivo(j, t.clubes)));
}
async function fichaEuro(id) {
  const { copa, anio, codigo } = C.datosPartido(id), t = await temporada(copa.clave, anio), j = t.juegos.find(x => String(x.id) === id);
  if (!j) return null;
  const partido = await conVivo(j, t.clubes), equipos = {};
  if (partido.estado !== "NS") {
    const e = C.estadisticasEuro(await pedir(`${EURO_VIVO}/Boxscore?gamecode=${codigo}&seasoncode=${copa.clave}${anio}`).catch(() => null));
    if (e) { equipos[j.l] = e[0]; equipos[j.v] = e[1]; }
  }
  return { partido, equipos };
}
// Partidos terminados de un equipo, del más nuevo al más viejo.
async function jugadosDe(id) {
  if (id < C.BASE_EURO) return (await leer(`eq:${id}`)) || [];
  const clave = C.copaDe(id).clave, anio = anioActual();
  const ts = await Promise.all([temporada(clave, anio), temporada(clave, anio - 1).catch(() => ({ juegos: [], clubes: {} }))]);
  return ts.flatMap(t => t.juegos.filter(j => (j.l === id || j.v === id) && j.pl !== undefined).map(j => C.partidoEuro(j, t.clubes))).sort((a, b) => b.inicio.localeCompare(a.inicio));
}

// ---------- Solapa Ranks ----------
// Todo sale de los resultados ya guardados: no gasta pedidos de API-Basketball. Si la temporada recién
// arranca (menos de 20 partidos), se muestra la anterior.
async function ranks(copa) {
  const pedida = anioActual();
  for (const anio of [pedida, pedida - 1]) {
    const l = copa === "E" ? await temporada("E", anio).then(t => t.juegos.filter(j => j.pl !== undefined).map(j => C.partidoEuro(j, t.clubes))).catch(() => []) : await jugadosLiga(Number(copa), anio);
    if (l.length < 20 && anio === pedida) continue;
    return { temporada: `${anio}-${String(anio + 1).slice(2)}`, anterior: anio !== pedida, ...calcularRanks(l) };
  }
}
async function jugadosLiga(liga, anio) {
  const equipos = (await leer(`liga:${liga}`)) || [], m = new Map(), desde = `${anio}-08-01`, hasta = `${anio + 1}-08-01`;
  (await Promise.all(equipos.map(id => jugadosDe(C.BASE_API + id)))).flat()
    .filter(x => x.liga && x.liga.id === `api-${liga}` && x.estado === "FT" && x.pl !== null && x.inicio >= desde && x.inicio < hasta).forEach(x => m.set(x.id, x));
  return [...m.values()];
}
function calcularRanks(partidos) {
  const eqs = new Map(), porMargen = [0, 0, 0, 0, 0]; let locales = 0;
  partidos.sort((a, b) => a.inicio.localeCompare(b.inicio)).forEach(x => {
    [[x.local, x.pl, x.pv, true], [x.visitante, x.pv, x.pl, false]].forEach(([e, f, c, local]) => {
      if (!eqs.has(e.id)) eqs.set(e.id, { nombre: C.nombreClub(e.corto), logo: e.logo, pj: 0, g: 0, f: 0, c: 0, racha: 0, locPj: 0, locG: 0 });
      const o = eqs.get(e.id), gano = f > c;
      o.pj++; o.f += f; o.c += c; if (gano) { o.g++; o.racha++; } else o.racha = 0;
      if (local) { o.locPj++; if (gano) o.locG++; }
    });
    if (x.pl > x.pv) locales++;
    porMargen[R.margen(Math.abs(x.pl - x.pv))]++;
  });
  const todos = [...eqs.values()], cat = (label, valor, texto) => ({ label, filas: R.mejores(todos, valor, R.TOP_EQUIPOS).map(({ x, v }) => ({ escudo: x.logo, nombre: x.nombre, valor: texto(v) })) });
  const podio = [...todos].sort((a, b) => b.g / b.pj - a.g / a.pj || b.g - a.g || (b.f - b.c) / b.pj - (a.f - a.c) / a.pj).slice(0, 3);
  return {
    partidos: partidos.length,
    podio: { titulo: "Mejor récord", unidad: "ganados-perdidos", items: podio.map(x => ({ foto: x.logo, esEscudo: true, nombre: x.nombre, equipo: `${R.porc(x.g, x.pj)}% ganados`, valor: `${x.g}-${x.pj - x.g}` })) },
    jugadores: [],
    equipos: [cat("Puntos anotados", x => x.f / x.pj, R.uno), cat("Puntos permitidos", x => x.c / x.pj, R.uno), cat("Puntos totales por partido", x => (x.f + x.c) / x.pj, R.uno),
      cat("Racha ganadora", x => x.racha || null, String), cat("Victorias de local", x => x.locPj ? R.porc(x.locG, x.locPj) : null, v => v + "%")],
    ...R.finales(locales, porMargen, partidos.length)
  };
}

// ---------- API-Basketball (plan gratis) ----------
const claveCuota = () => `cuota:${new Date().toISOString().slice(0, 10)}`;
const usados = async () => Number((await leer(claveCuota())) || 0);
// Devuelve null si ya no quedan pedidos por hoy.
async function pedirApi(ruta, tope) {
  const n = await usados();
  if (n >= tope) return null;
  await guardar(claveCuota(), n + 1);
  const d = await pedir(API + ruta, { "x-apisports-key": process.env.API_FOOTBALL_KEY });
  if (d.errors && Object.keys(d.errors).length) throw new Error(`API-Basketball: ${JSON.stringify(d.errors).slice(0, 200)}`);
  return d.response || [];
}
async function apiDelDia(fecha) {
  const g = await leer(`dia:${fecha}`), hoy = hoyArgentina(), ahora = Date.now();
  // El plan cuenta sus tres días en UTC: después de las 21 h de acá ya no da el de ayer.
  const primero = sumarDias(new Date().toISOString().slice(0, 10), -1);
  if (fecha < primero || fecha > sumarDias(hoy, 1)) return g ? g.partidos : [];
  if (g) {
    const movido = g.partidos.some(x => visible(x) && (C.enJuego(x.estado) || (x.estado === "NS" && Date.parse(x.inicio) < ahora)));
    const cerrado = !g.partidos.some(x => C.enJuego(x.estado) || x.estado === "NS");
    const vale = movido ? (n => n > 70 ? 15 : n > 45 ? 8 : 5)(await usados()) * MIN : fecha < hoy && cerrado ? Infinity : fecha > hoy ? 6 * HORA : 3 * HORA;
    if (ahora - g.ts < vale) return g.partidos;
  }
  try {
    const r = await pedirApi(`/games?date=${fecha}&timezone=America/Argentina/Buenos_Aires`, TOPE_DIARIO);
    if (!r) return g ? g.partidos : [];
    const partidos = r.map(C.partidoApi).filter(Boolean);
    await guardar(`dia:${fecha}`, { ts: ahora, partidos });
    await anotarClubes(partidos);
    const antes = new Set(((g && g.partidos) || []).filter(x => x.estado === "FT").map(x => x.id));
    await archivar(partidos.filter(x => x.estado === "FT" && !antes.has(x.id)));
    return partidos;
  } catch (e) { if (g) return g.partidos; throw e; }
}
// Los clubes de las demás ligas se conocen a medida que aparecen en la lista de un día.
async function anotarClubes(partidos) {
  const vistos = (await leer("clubes")) || {}, antes = JSON.stringify(vistos);
  partidos.forEach(x => [x.local, x.visitante].forEach(e => {
    const pais = /^(Europe|World)$/.test(x.liga.pais || "") ? null : x.liga.pais, v = vistos[e.id];
    if (!v || (!v.pais && pais)) vistos[e.id] = { nombre: e.nombre, corto: e.corto, abr: e.abr, logo: e.logo, pais };
  }));
  if (JSON.stringify(vistos) !== antes) await guardar("clubes", vistos);
  return vistos;
}
// Para el buscador: los clubes que jugaron esta temporada (o la anterior, si recién arranca).
async function clubesVisibles() {
  const out = {};
  for (const liga of LIGAS_VISIBLES) {
    let l = await jugadosLiga(liga, anioActual());
    if (!l.length) l = await jugadosLiga(liga, anioActual() - 1);
    l.map(C.conNombreLocal).forEach(x => [x.local, x.visitante].forEach(e => { out[e.id] = { nombre: e.nombre, corto: e.corto, abr: e.abr, logo: e.logo, pais: x.liga.pais }; }));
  }
  return out;
}
// Partidos de un día de las ligas visibles. Ayer, hoy y mañana salen de la API; antes, del historial;
// después, del calendario armado con los cruces (sin gastar pedidos).
async function apiVisibles(fecha) {
  const hoy = hoyArgentina(), es = x => diaArgentina(x.inicio) === fecha;
  if (fecha > sumarDias(hoy, 1)) return (await calendario()).filter(es);
  if (fecha >= hoy) return (await apiDelDia(fecha)).filter(visible);
  const anio = Number(fecha.slice(0, 4)) - (fecha.slice(5, 7) < "08" ? 1 : 0);
  const deAyer = fecha === sumarDias(hoy, -1) ? (await apiDelDia(fecha).catch(() => [])).filter(visible) : [];
  const guardados = (await Promise.all(LIGAS_VISIBLES.map(l => jugadosLiga(l, anio)))).flat().filter(es), ids = new Set(guardados.map(x => x.id));
  // Lo que quedó a medias (se dejó de poder pedir antes de terminar) no se muestra hasta tener el resultado.
  return guardados.concat(deAyer.filter(x => !ids.has(x.id) && !((x.estado === "NS" || C.enJuego(x.estado)) && Date.now() - Date.parse(x.inicio) > 6 * HORA)));
}
// Partidos sin resultado de las ligas visibles, de los cruces ya guardados (se rearma cada 6 horas). Los de
// los próximos días, y los que se jugaron y no quedaron archivados, los refresca basquet-historial.
async function calendario() {
  const g = await leer("sin-resultado");
  if (g && Date.now() - g.ts < 6 * HORA) return g.partidos;
  const partidos = new Map();
  for (const liga of LIGAS_VISIBLES) {
    const todos = pares((await leer(`liga:${liga}`)) || []);
    for (let i = 0; i < todos.length; i += 60) {
      (await Promise.all(todos.slice(i, i + 60).map(par => leer(`cruce:${par}`)))).flatMap(l => l || [])
        .filter(x => visible(x) && x.estado === "NS").forEach(x => partidos.set(x.id, x));
    }
  }
  const l = [...partidos.values()].sort((a, b) => a.inicio.localeCompare(b.inicio));
  await guardar("sin-resultado", { ts: Date.now(), partidos: l });
  return l;
}
// Tabla de la fase regular: todos contra todos, ordenada por % de victorias como la oficial.
function tablaLiga(partidos) {
  const eqs = new Map();
  partidos.map(C.conNombreLocal).sort((a, b) => a.inicio.localeCompare(b.inicio)).forEach(x => [[x.local, x.pl, x.pv], [x.visitante, x.pv, x.pl]].forEach(([e, f, c]) => {
    if (!eqs.has(e.id)) eqs.set(e.id, { id: e.id, corto: e.corto, logo: e.logo, g: 0, p: 0, dif: 0, ult: [] });
    const o = eqs.get(e.id);
    if (f > c) o.g++; else o.p++;
    o.dif += f - c; o.ult.push(f > c);
  }));
  if (!eqs.size) return [];
  const equipos = [...eqs.values()].map(({ ult, ...e }) => { const u = ult.slice(-10), g = u.filter(Boolean).length; return { ...e, pct: e.g / (e.g + e.p), ult10: `${g}-${u.length - g}` }; })
    .sort((a, b) => b.pct - a.pct || b.g - a.g || b.dif - a.dif).map((e, i) => ({ ...e, pos: i + 1 }));
  return [{ nombre: partidos[0].liga.nombre, equipos }];
}
async function archivar(nuevos) {
  const porEquipo = new Map();
  nuevos.forEach(x => [x.local.id, x.visitante.id].forEach(id => porEquipo.set(id, [...(porEquipo.get(id) || []), x])));
  await Promise.all(nuevos.map(x => guardar(`j:${x.id}`, x)));
  await Promise.all([...porEquipo].map(async ([id, l]) => {
    const viejos = (await leer(`eq:${id}`)) || [], ids = new Set(l.map(x => x.id));
    await guardar(`eq:${id}`, l.concat(viejos.filter(x => !ids.has(x.id))).sort((a, b) => b.inicio.localeCompare(a.inicio)).slice(0, MAX_EQUIPO));
  }));
}
async function fichaApi(id) {
  const hoy = hoyArgentina();
  let partido = await leer(`j:${id}`);
  if (!partido) for (const f of [hoy, sumarDias(hoy, -1), sumarDias(hoy, 1)]) { partido = (await apiDelDia(f).catch(() => [])).find(x => x.id === id); if (partido) break; }
  // Partidos más viejos (los del H2H) o más adelante: del historial o del calendario.
  if (!partido) for (const liga of LIGAS_VISIBLES) partido = partido || (await Promise.all(((await leer(`liga:${liga}`)) || []).map(e => jugadosDe(C.BASE_API + e)))).flat().find(x => x.id === id);
  if (!partido) partido = (await calendario().catch(() => [])).find(x => x.id === id);
  if (!partido) return null;
  if (partido.estado === "NS" || partido.estado === "PST" || partido.estado === "CANC") return { partido, equipos: {} };
  // Estadísticas: al terminar se piden una vez y quedan; en vivo, como mucho cada 10 minutos.
  const g = await leer(`st2:${id}`), fin = partido.estado === "FT", viejo = fin && Date.now() - Date.parse(partido.inicio) > 72 * HORA;
  if (g && (g.fin ? viejo && g.ts > Date.parse(partido.inicio) + 72 * HORA || Object.keys(g.equipos).length || Date.now() - g.ts < 3 * HORA : !fin && Date.now() - g.ts < 10 * MIN)) return { partido, equipos: g.equipos };
  try {
    const r = await pedirApi(`/games/statistics/teams?id=${Number(id) - C.BASE_API}`, TOPE_DIARIO - RESERVA_FICHAS);
    if (!r) return { partido, equipos: (g && g.equipos) || {} };
    const equipos = C.estadisticasApi(r);
    await guardar(`st2:${id}`, { ts: Date.now(), fin, equipos });
    return { partido, equipos };
  } catch (e) { return { partido, equipos: (g && g.equipos) || {} }; }
}

// Partidos terminados de las ligas visibles desde una fecha, para volver a mirar el resultado.
const recientes = async desde => (await Promise.all(LIGAS_VISIBLES.map(l => jugadosLiga(l, anioActual())))).flat().filter(x => x.inicio >= desde).sort((a, b) => b.inicio.localeCompare(a.inicio));
exports.interno = { leer, guardar, pedirApi, apiDelDia, calendario, archivar, recientes }; // los usa basquet-historial.js

async function pedir(url, headers) {
  const r = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} ${r.status}`);
  return r.json();
}
function ok(cuerpo, segundos) {
  return { statusCode: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=0, must-revalidate",
    "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`, "Netlify-Vary": "query=action|copa|fecha|id|local|visitante|antes" }, body: JSON.stringify(cuerpo) };
}
function error(statusCode, mensaje) {
  return { statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify({ error: mensaje }) };
}
