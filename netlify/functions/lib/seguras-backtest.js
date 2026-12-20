// Simulación hacia atrás de las "Líneas bankers" (Daniel, 20/12/2026): para cada partido
// ya jugado y guardado en "partidos-completos", calcula qué líneas banker habrían salido
// con los partidos previos de cada equipo (mismo criterio y mismos mínimos que el día a
// día — lib/seguras-comun.js) y si se cumplieron. Así las estadísticas de rendimiento
// (por liga, mercado, liga × mercado, equipo) tienen miles de líneas desde el día uno,
// sin gastar pedidos a la API.
//
// Se guarda por liga en el store "seguras", clave bt:liga:{id} =
// { ligaId, nombre, generado, filas: [[dia, mercadoIdx, lado, teamId, ok, n, t, etq], ...] }
//   dia = días desde 1970 (UTC) · lado 0=local 1=visitante 2=total · teamId 0 en totales
//   n/t = racha de la línea (ej. 9 de 10) · etq = rival 0 respaldada 1 neutral 2 a contramano 3 sin dato
// y los nombres de equipos en bt:equipos = { [id]: { n: nombre, l: ligaId } }.

const { getStore } = require("@netlify/blobs");
const { LIGAS_OBJETIVO, claveFixture, claveIndiceEquipo, claveIndiceLiga } = require("./partidos-comun");
const { candidatosFutbol, MERCADOS_FUTBOL, statFutbol } = require("./seguras-comun");

const TIPOS = MERCADOS_FUTBOL.map(m => m.tipo);

function valorReal(entradaHome, tipo, lado) {
  const v = (propio) => tipo === "Goals"
    ? (propio ? entradaHome.golesPropios : entradaHome.golesRecibidos)
    : statFutbol(propio ? entradaHome.estadisticasPropias : entradaHome.estadisticasRival, tipo);
  if (lado === 0) return v(true);
  if (lado === 1) return v(false);
  const a = v(true), b = v(false);
  return a === null || b === null || a === undefined || b === undefined ? null : a + b;
}

async function backtestLiga(ligaId) {
  const store = getStore("partidos-completos");
  const partidos = ((await store.get(claveIndiceLiga(ligaId), { type: "json" }).catch(() => null)) || [])
    .filter(p => p.golesHome !== null && p.golesHome !== undefined && new Date(p.fecha).getTime() < Date.now())
    .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

  const indices = new Map();
  const ids = new Set();
  partidos.forEach(p => { ids.add(p.homeId); ids.add(p.awayId); });
  const lista = [...ids];
  for (let i = 0; i < lista.length; i += 10) {
    const lote = lista.slice(i, i + 10);
    const docs = await Promise.all(lote.map(id => store.get(claveIndiceEquipo(id), { type: "json" }).catch(() => null)));
    lote.forEach((id, k) => indices.set(id, docs[k] || []));
  }

  const filas = [];
  for (const p of partidos) {
    const idxH = indices.get(p.homeId) || [], idxA = indices.get(p.awayId) || [];
    const entradaH = idxH.find(e => e.fixtureId === p.fixtureId && e.esLocal);
    if (!entradaH) continue;
    const fx = { fixture: { id: p.fixtureId, date: p.fecha }, league: { id: ligaId }, teams: { home: { id: p.homeId }, away: { id: p.awayId } } };
    const dia = Math.floor(new Date(p.fecha).getTime() / 86400000);
    for (const c of candidatosFutbol(fx, idxH, idxA)) {
      const lado = c.equipo === "home" ? 0 : c.equipo === "away" ? 1 : 2;
      const real = valorReal(entradaH, c.mercado, lado);
      if (real === null || real === undefined) continue;
      const etq = { resp: 0, neu: 1, contra: 2 }[c.etiqueta];
      filas.push([dia, TIPOS.indexOf(c.mercado), lado, lado === 0 ? p.homeId : lado === 1 ? p.awayId : 0, real > c.linea ? 1 : 0, c.n, c.t, etq === undefined ? 3 : etq]);
    }
  }

  // Nombres: un partido guardado por equipo alcanza.
  const nombres = {};
  let nombreLiga = null;
  const pendientes = new Set(lista);
  for (let i = partidos.length - 1; i >= 0 && pendientes.size; i--) {
    const p = partidos[i];
    if (!pendientes.has(p.homeId) && !pendientes.has(p.awayId)) continue;
    const doc = await store.get(claveFixture(p.fixtureId), { type: "json" }).catch(() => null);
    if (!doc || !doc.teams) continue;
    if (!nombreLiga && doc.league) nombreLiga = doc.league.name;
    [doc.teams.home, doc.teams.away].forEach(t => { if (t && pendientes.has(t.id)) { nombres[t.id] = { n: t.name, l: ligaId }; pendientes.delete(t.id); } });
  }

  await getStore("seguras").setJSON(`bt:liga:${ligaId}`, { ligaId, nombre: nombreLiga, generado: new Date().toISOString(), partidos: partidos.length, filas });
  return { ligaId, partidos: partidos.length, lineas: filas.length, nombres };
}

async function backtestTodas(ligas) {
  const resumen = [];
  const store = getStore("seguras");
  const equipos = (await store.get("bt:equipos", { type: "json" }).catch(() => null)) || {};
  for (const id of (ligas && ligas.length ? ligas : LIGAS_OBJETIVO)) {
    try {
      const r = await backtestLiga(id);
      Object.assign(equipos, r.nombres);
      resumen.push({ ligaId: id, partidos: r.partidos, lineas: r.lineas });
    } catch (e) {
      resumen.push({ ligaId: id, error: e.message });
    }
  }
  await store.setJSON("bt:equipos", equipos);
  await store.setJSON("bt:estado", { generado: new Date().toISOString(), resumen });
  await store.delete("stats:cache:7").catch(() => {});
  await store.delete("stats:cache:30").catch(() => {});
  await store.delete("stats:cache:todo").catch(() => {});
  return resumen;
}

module.exports = { backtestLiga, backtestTodas, TIPOS };
