// Carga del historial de las ligas de API-Basketball con el plan gratis (24/12/2026). El plan no deja
// pedir por liga la temporada actual ni la pasada, pero /games?h2h=A-B trae todos los cruces de dos
// equipos, también los nuevos y los que faltan jugar. Se pide cada par de equipos una sola vez.
//
// Store "basquet-ligas": liga:{id} (equipos conocidos) · cruce:{A}-{B} (partidos del par) · carga (avance).
// Con todo cargado, se vuelven a pedir los pares que juegan en los próximos días (refrescar), por si
// cambió el día o la hora: de ahí sale el calendario que muestra la app.
//
// Cuando una liga tiene todos sus pares, se arma eq:{id} de cada equipo, que es lo que lee la app.

const C = require("./basquet-ligas-comun");
const LIGAS_CARGA = [18, 117, 26]; // Argentina, España, Brasil: en este orden
const TEMPORADA_BASE = "2024-2025"; // la última que el plan gratis da por liga: de ahí salen los equipos
const DESDE = "2022-07-01", TOPE_CARGA = 85, TOPE_REFRESCO = 60, POR_VUELTA = 5, MAX_EQUIPO = 250;

const pares = ids => { const l = [...ids].sort((a, b) => a - b); return l.flatMap((a, i) => l.slice(i + 1).map(b => `${a}-${b}`)); };

// d: { leer, guardar, claves(prefijo), pedirApi(ruta, tope), dias() → listas de ayer, hoy y mañana }
async function avanzar(d, hoyUTC) {
  const carga = (await d.leer("carga")) || {};
  const resumen = { ts: new Date().toISOString(), dia: carga.dia || null, armadas: carga.armadas || {}, ligas: {} };
  // Resultados nuevos (quedan archivados) y equipos que no estaban en la temporada base.
  let vistos = [];
  // Dos veces por día, a las 2 y a las 9 de acá: con los partidos de anoche terminados y todavía dentro de
  // los días que da el plan (a las 21 h de acá deja de dar el de ayer).
  const hora = new Date().getUTCHours(), turno = `${hoyUTC}${hora >= 12 ? "b" : "a"}`;
  if (hora >= 5 && carga.dia !== turno) { vistos = await d.dias(); resumen.dia = turno; }
  const hechos = new Set((await d.claves("cruce:")).map(k => k.slice(6)));
  let cupo = POR_VUELTA;
  for (const liga of LIGAS_CARGA) {
    let equipos = await d.leer(`liga:${liga}`);
    if (!equipos) {
      if (cupo <= 0) continue;
      const r = await d.pedirApi(`/teams?league=${liga}&season=${TEMPORADA_BASE}`, TOPE_CARGA);
      cupo--;
      if (!r || !r.length) continue;
      equipos = r.map(t => t.id);
      await d.guardar(`liga:${liga}`, equipos);
    }
    const nuevos = [...new Set(vistos.filter(x => x.liga.id === `api-${liga}`).flatMap(x => [x.local.id, x.visitante.id]).map(id => id - C.BASE_API))].filter(id => !equipos.includes(id));
    if (nuevos.length) { equipos = equipos.concat(nuevos); await d.guardar(`liga:${liga}`, equipos); }
    const todos = pares(equipos), faltan = todos.filter(p => !hechos.has(p)), tanda = faltan.slice(0, Math.max(0, cupo));
    cupo -= tanda.length;
    let listos = 0;
    for (const par of tanda) {
      const r = await d.pedirApi(`/games?h2h=${par}&timezone=America/Argentina/Buenos_Aires`, TOPE_CARGA);
      if (!r) { cupo = 0; break; } // se terminó el cupo del día
      await d.guardar(`cruce:${par}`, r.filter(g => g.date >= DESDE).map(C.partidoApi).filter(Boolean));
      hechos.add(par); listos++;
    }
    const quedan = faltan.length - listos;
    resumen.ligas[liga] = { equipos: equipos.length, pares: todos.length, faltan: quedan };
    // Se arma en la vuelta siguiente a la última carga, para leer todo ya asentado.
    if (!faltan.length && resumen.armadas[liga] !== equipos.length) { await armar(d, equipos, todos); resumen.armadas[liga] = equipos.length; }
  }
  if (d.calendario && Object.values(resumen.ligas).every(l => !l.faltan)) { await repasar(d); await refrescar(d, hoyUTC); }
  await d.guardar("carga", resumen);
  return resumen;
}

// API-Basketball a veces cierra un partido con un marcador a medias y lo corrige horas después (28/12/2026:
// Ferro-San Lorenzo quedó 78-71 y fue 91-80). Cada final se vuelve a pedir a las 8, 24, 48 y 96 horas de
// empezado, hasta 3 por vuelta; si cambió, se pisa el resultado y se vuelven a pedir sus estadísticas.
const REPASOS = [8, 24, 48, 96], DIAS_REPASO = 10;
const tocaRepaso = (inicio, ahora) => REPASOS.filter(h => ahora - Date.parse(inicio) >= h * 3600000).length;
async function repasar(d) {
  const ahora = Date.now(), finales = await d.recientes(new Date(ahora - DIAS_REPASO * 86400000).toISOString());
  const hechos = (await d.leer("repasos")) || {}, vigentes = new Set(finales.map(x => x.id));
  const tocan = finales.filter(x => (hechos[x.id] || 0) < tocaRepaso(x.inicio, ahora)).slice(0, 3);
  for (const x of tocan) {
    const par = [x.local.id, x.visitante.id].map(id => id - C.BASE_API).sort((a, b) => a - b).join("-");
    const r = await d.pedirApi(`/games?h2h=${par}&timezone=America/Argentina/Buenos_Aires`, TOPE_REFRESCO);
    if (!r) return;
    const l = r.filter(g => g.date >= DESDE).map(C.partidoApi).filter(Boolean), y = l.find(z => z.id === x.id);
    if (l.length) await d.guardar(`cruce:${par}`, l);
    if (y && y.estado === "FT" && y.pl !== null && JSON.stringify([y.pl, y.pv, y.cuartosLocal, y.cuartosVisitante]) !== JSON.stringify([x.pl, x.pv, x.cuartosLocal, x.cuartosVisitante])) {
      await d.archivar([y]);
      await d.guardar(`st2:${x.id}`, { ts: 0, fin: false, equipos: {} });
    }
    hechos[x.id] = tocaRepaso(x.inicio, ahora);
    await d.guardar("repasos", Object.fromEntries(Object.entries(hechos).filter(([id]) => vigentes.has(id))));
  }
}

// Primero los que se jugaron y no quedaron archivados; después, los de la semana que viene.
// Hasta 3 pares por vuelta, cada uno como mucho una vez por día, y solo si sobran pedidos.
async function refrescar(d, hoyUTC) {
  const en = n => new Date(Date.now() + n * 86400000).toISOString(), vistos = (await d.leer("refrescos")) || {};
  const par = x => [x.local.id, x.visitante.id].map(id => id - C.BASE_API).sort((a, b) => a - b).join("-");
  const sinResultado = await d.calendario(), atrasados = [];
  for (const x of sinResultado.filter(x => x.inicio < en(-0.2) && vistos[par(x)] !== hoyUTC)) if (!(await d.leer(`j:${x.id}`))) atrasados.push(x);
  const tocan = [...new Set([...atrasados, ...sinResultado.filter(x => x.inicio > en(1) && x.inicio < en(8))].map(par))].filter(p => vistos[p] !== hoyUTC).slice(0, 3);
  for (const p of tocan) {
    const r = await d.pedirApi(`/games?h2h=${p}&timezone=America/Argentina/Buenos_Aires`, TOPE_REFRESCO);
    if (!r) return;
    const l = r.filter(g => g.date >= DESDE).map(C.partidoApi).filter(Boolean), ids = new Set(atrasados.map(x => x.id));
    if (l.length) await d.guardar(`cruce:${p}`, l);
    const nuevos = l.filter(x => ids.has(x.id) && x.estado === "FT" && x.pl !== null);
    if (nuevos.length) await d.archivar(nuevos);
    vistos[p] = hoyUTC;
    await d.guardar("refrescos", Object.fromEntries(Object.entries(vistos).filter(([, dia]) => dia === hoyUTC)));
  }
}

async function armar(d, equipos, todos) {
  const porEquipo = new Map(equipos.map(id => [id, new Map()]));
  for (let i = 0; i < todos.length; i += 20) {
    await Promise.all(todos.slice(i, i + 20).map(async par => {
      const l = await d.leer(`cruce:${par}`);
      if (!l) throw new Error(`falta el cruce ${par}`);
      par.split("-").forEach(id => l.filter(x => x.estado === "FT" && x.pl !== null).forEach(x => porEquipo.get(Number(id)).set(x.id, x)));
    }));
  }
  await Promise.all([...porEquipo].map(async ([id, m]) => {
    const clave = `eq:${C.BASE_API + id}`;
    ((await d.leer(clave)) || []).forEach(x => m.set(x.id, x)); // lo que se fue guardando día a día manda
    await d.guardar(clave, [...m.values()].sort((a, b) => b.inicio.localeCompare(a.inicio)).slice(0, MAX_EQUIPO));
  }));
}

module.exports = { avanzar, repasar, pares, LIGAS_CARGA, MAX_EQUIPO };
