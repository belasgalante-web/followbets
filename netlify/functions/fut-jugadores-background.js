// Carga de la base propia de JUGADORES de fútbol desde ESPN (pedido de Daniel, 31/12/2026). Ver lib/fut-jugadores-comun.js.
// Función de fondo (15 min). La dispara fut-jugadores.js cada 15 minutos; si ya hay una corriendo, no hace nada.
// En cada corrida, en este orden:
//   1. Relee los partidos terminados: a los 10 minutos del final y otra vez al día siguiente (ahí queda cerrado).
//      ESPN, como la API, corrige algún número después del final.
//   2. Suma los partidos que terminaron ayer y hoy en las ligas que juegan (calendario de cada liga, 1 vez por día).
//   3. Enlaza los partidos de ESPN con los de API-Football (tablas fut_enlace / fut_equipo): los de ayer y hoy con la
//      lista del día que ya tiene guardada la app (games-cache), y el historial de a 4 días por corrida (1 pedido a la
//      API por día), a medida que el historial de jugadores de ese día ya está cargado.
//   4. Con el tiempo que sobra, carga el historial desde el 1/1/2025, liga por liga, de a 45 días.
// 1 pedido a ESPN (summary) por partido. Estado: https://followbets.netlify.app/.netlify/functions/fut-jugadores-estado
const { connectLambda, getStore } = require("@netlify/blobs");
const F = require("./lib/fut-jugadores-comun");
const E = require("./lib/fut-enlace");

const LIMITE_MS = 12.5 * 60 * 1000;
const SIMULTANEOS = 4;
const TRAMO_DIAS = 45;
const DIA = 864e5;

const fechaTxt = d => new Date(d).toISOString().slice(0, 10);
const espnDia = d => fechaTxt(d).replace(/-/g, "");

async function enTandas(lista, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < lista.length) { const x = lista[i++]; await fn(x); } }));
}

exports.handler = async function (event) {
  connectLambda(event);
  const clave = process.env.PROBABLES_KEY;
  const inicio = Date.now(), hayTiempo = () => Date.now() - inicio < LIMITE_MS;
  const store = getStore("fut-jugadores");
  const lock = await store.get("lock", { type: "json" }).catch(() => null);
  if (lock && Date.now() - lock.t < 14 * 60 * 1000) return { statusCode: 200 };
  await store.setJSON("lock", { t: Date.now() });

  const inf = { inicio: new Date(inicio).toISOString(), releidos: 0, nuevos: 0, historial: 0, incompletos: 0, ligasCargadas: [], errores: [] };
  const error = (txt) => { if (inf.errores.length < 40) inf.errores.push(txt); };

  // Guarda un partido. cerrar = no se vuelve a leer.
  async function guardar(liga, id, cerrar) {
    const sum = await F.pedirEspn(`${F.ESPN_SITE}/${liga}/summary?event=${id}`);
    const c = sum && F.convertirSummary(sum, liga);
    if (!c || !c.partido.terminado) return false;
    c.partido.cerrado = !!cerrar;
    await F.rpc("fut_guardar", { p_clave: clave, p_partido: c.partido, p_jugadores: c.jugadores });
    if (!c.partido.completo) inf.incompletos++;
    return true;
  }

  try {
    // 0. Lista de ligas en la base (una vez por día).
    const hoyTxt = fechaTxt(Date.now());
    const marca = await store.get("ligas-guardadas", { type: "text" }).catch(() => null);
    if (marca !== hoyTxt) {
      await F.rpc("fut_ligas_guardar", { p_clave: clave, p_ligas: F.LIGAS_FUT.map(slug => ({ slug, activa: true })) });
      await store.set("ligas-guardadas", hoyTxt);
    }
    // 0b. Regla de 3 años (1/1/2027, Daniel): una vez por mes se borran las filas de jugador (fútbol, NBA y NCAA
    // básquet) de más de 3 años, de a 20.000 por tabla y vuelta hasta que no quede nada o se acabe el tiempo.
    const mes = hoyTxt.slice(0, 7);
    if ((await store.get("recorte-mes", { type: "text" }).catch(() => null)) !== mes) {
      const rec = { futbol: 0, nba: 0, ncaa: 0 };
      for (let i = 0; i < 30 && hayTiempo(); i++) {
        const r = await F.rpc("jugadores_recortar", { p_clave: clave, p_max: 20000 });
        if (!r) break;
        rec.futbol += r.futbol; rec.nba += r.nba; rec.ncaa += r.ncaa;
        if (!r.futbol && !r.nba && !r.ncaa) { await store.set("recorte-mes", mes); break; }
      }
      inf.recorte = rec;
    }

    // 1. Relecturas.
    const releer = (await F.rpc("fut_para_releer", { p_clave: clave })) || [];
    const ahora = Date.now();
    const tocaReleer = releer.filter(p => p.lecturas <= 1 || ahora - new Date(p.fin).getTime() > 20 * 3600 * 1000);
    await enTandas(tocaReleer, SIMULTANEOS, async p => {
      if (!hayTiempo()) return;
      try { if (await guardar(p.liga, p.id, p.lecturas >= 2)) inf.releidos++; } catch (e) { error(`releer ${p.id}: ${e.message}`); }
    });

    // 2. Partidos de ayer y hoy en las ligas que juegan esos días.
    const dias = [fechaTxt(ahora - DIA), hoyTxt];
    const calendarios = (await store.get("calendarios", { type: "json" }).catch(() => null)) || { dia: null, ligas: {} };
    if (calendarios.dia !== hoyTxt) {
      calendarios.dia = hoyTxt; calendarios.ligas = {};
      await enTandas(F.LIGAS_FUT, 6, async liga => {
        try {
          const sb = await F.pedirEspn(`${F.ESPN_SITE}/${liga}/scoreboard`);
          const cal = (((sb && sb.leagues) || [])[0] || {}).calendar || [];
          const fechas = new Set();
          const juntar = x => {
            if (!x) return;
            if (typeof x === "string") { if (/^\d{4}-\d\d-\d\d/.test(x)) fechas.add(x.slice(0, 10)); return; }
            if (Array.isArray(x)) return x.forEach(juntar);
            if (typeof x === "object") { juntar(x.startDate); juntar(x.endDate); juntar(x.entries); }
          };
          juntar(cal);
          ((sb && sb.events) || []).forEach(e => fechas.add(String(e.date).slice(0, 10)));
          calendarios.ligas[liga] = [...fechas].filter(f => f >= fechaTxt(ahora - 3 * DIA) && f <= fechaTxt(ahora + 3 * DIA));
        } catch (e) { calendarios.ligas[liga] = dias; error(`calendario ${liga}: ${e.message}`); }
      });
      await store.setJSON("calendarios", calendarios);
    }
    const ligasHoy = F.LIGAS_FUT.filter(l => {
      const f = calendarios.ligas[l];
      // Calendario vacío o por rangos: se mira igual si tiene alguna fecha cerca.
      return !f || f.some(x => dias.includes(x) || Math.abs(new Date(x) - ahora) < 2 * DIA);
    });
    inf.ligasHoy = ligasHoy.length;
    const recientes = [], eventosDia = [];
    await enTandas(ligasHoy, 6, async liga => {
      for (const d of dias) {
        try {
          const sb = await F.pedirEspn(`${F.ESPN_SITE}/${liga}/scoreboard?dates=${espnDia(d)}`);
          ((sb && sb.events) || []).forEach(e => {
            const c = E.espnCorto(e, liga); if (c) eventosDia.push(c);
            if (e.status && e.status.type && e.status.type.completed) recientes.push({ liga, id: Number(e.id) });
          });
        } catch (e) { error(`scoreboard ${liga} ${d}: ${e.message}`); }
      }
    });
    if (recientes.length) {
      const ya = new Set(((await F.rpc("fut_estado", { p_clave: clave, p_ids: recientes.map(r => r.id) })) || []).map(r => Number(r.id)));
      await enTandas(recientes.filter(r => !ya.has(r.id)), SIMULTANEOS, async r => {
        if (!hayTiempo()) return;
        try { if (await guardar(r.liga, r.id, false)) inf.nuevos++; } catch (e) { error(`nuevo ${r.id}: ${e.message}`); }
      });
    }

    // 3. Enlaces con API-Football.
    const mapa = (await F.rpc("fut_mapa", {}).catch(() => null)) || { equipos: {} };
    const enlazar = async (api, espn) => {
      const r = E.emparejar(api, espn, mapa.equipos);
      if (!r.enlaces.length) return 0;
      await F.rpc("fut_enlazar", { p_clave: clave, p_enlaces: r.enlaces, p_equipos: r.equipos, p_ligas: r.ligas });
      r.equipos.forEach(x => { mapa.equipos[x.espn] = x.api; });
      return r.enlaces.length;
    };
    inf.enlacesHoy = 0; inf.enlacesHistorial = 0;
    try {
      // 3a. Ayer y hoy (fecha de Argentina, como la guarda games-cache). Solo los que todavía no se enlazaron.
      const hechos = (await store.get("enlaces-recientes", { type: "json" }).catch(() => null)) || {};
      const cache = getStore("games-cache"), api = [];
      for (const d of [fechaTxt(ahora - 3 * 3600e3 - DIA), fechaTxt(ahora - 3 * 3600e3)]) {
        const g = await cache.get(`fixtures-dia-${d}`, { type: "json" }).catch(() => null);
        ((g && g.response) || []).forEach(f => { if (!hechos[f.fixture.id]) api.push(E.apiCorto(f)); });
      }
      const yaEspn = new Set(Object.values(hechos));
      const espnLibres = eventosDia.filter(e => !yaEspn.has(e.id));
      if (api.length && espnLibres.length) {
        const r = E.emparejar(api, espnLibres, mapa.equipos);
        if (r.enlaces.length) {
          await F.rpc("fut_enlazar", { p_clave: clave, p_enlaces: r.enlaces, p_equipos: r.equipos, p_ligas: r.ligas });
          r.enlaces.forEach(x => { hechos[x.api] = x.espn; });
          inf.enlacesHoy = r.enlaces.length;
        }
      }
      // Se vacía al pasar los 3000 (unos 2-3 días de partidos): lo ya enlazado se reescribe igual, sin daño.
      await store.setJSON("enlaces-recientes", Object.keys(hechos).length > 3000 ? {} : hechos);
    } catch (e) { error(`enlaces hoy: ${e.message}`); }

    // 3b. Historial de enlaces: un día por vez (1 pedido a la API), solo si el 90% de las ligas ya tiene cargado ese día.
    const estado = new Map(((await F.rpc("fut_carga_estado", { p_clave: clave })) || []).map(c => [c.slug, c]));
    const tope = fechaTxt(ahora - 2 * DIA);
    try {
      const hastas = F.LIGAS_FUT.map(l => (estado.get(l) || {}).hasta || "2024-12-31").sort();
      const cargadoHasta = hastas[Math.floor(hastas.length * 0.1)];
      let cursor = (await store.get("enlace-cursor", { type: "text" }).catch(() => null)) || "2024-12-31";
      for (let i = 0; i < 4 && hayTiempo(); i++) {
        const d = fechaTxt(new Date(cursor).getTime() + DIA);
        if (d > cargadoHasta || d > tope) break;
        const r = await fetch(`https://v3.football.api-sports.io/fixtures?date=${d}`, { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY }, signal: AbortSignal.timeout(20000) });
        const j = await r.json();
        if (j.errors && Object.keys(j.errors).length) { error(`api ${d}: ${JSON.stringify(j.errors).slice(0, 120)}`); break; }
        const api = (j.response || []).map(E.apiCorto);
        const filas = (await F.rpc("fut_partidos_rango", { p_desde: `${fechaTxt(new Date(d).getTime() - DIA)}T00:00:00Z`, p_hasta: `${fechaTxt(new Date(d).getTime() + 2 * DIA)}T00:00:00Z` })) || [];
        inf.enlacesHistorial += await enlazar(api, filas.filter(f => !f.enlazado).map(E.baseCorto));
        cursor = d;
        await store.set("enlace-cursor", cursor);
      }
      inf.enlaceCursor = cursor;
    } catch (e) { error(`enlaces historial: ${e.message}`); }

    // 4. Historial desde el 1/1/2025.
    for (const liga of F.LIGAS_FUT) {
      if (!hayTiempo()) break;
      const c = estado.get(liga);   // terminado = al día; igual se sigue corriendo el tope día a día
      let hasta = c ? c.hasta : fechaTxt(new Date(F.DESDE).getTime() - DIA);
      while (hayTiempo() && hasta < tope) {
        const desde = fechaTxt(new Date(hasta).getTime() + DIA);
        const fin = [fechaTxt(new Date(hasta).getTime() + TRAMO_DIAS * DIA), tope].sort()[0];
        const ids = [];
        let pagina = 1, paginas = 1;
        try {
          do {
            const r = await F.pedirEspn(`${F.ESPN_CORE}/${liga}/events?dates=${espnDia(desde)}-${espnDia(fin)}&limit=100&page=${pagina}`);
            ((r && r.items) || []).forEach(it => { const m = String(it.$ref || "").match(/\/events\/(\d+)/); if (m) ids.push(Number(m[1])); });
            paginas = (r && r.pageCount) || 1; pagina++;
          } while (pagina <= paginas && pagina <= 20);
        } catch (e) { error(`lista ${liga} ${desde}: ${e.message}`); break; }
        let guardados = 0, completo = true;
        if (ids.length) {
          const ya = new Set();
          for (let i = 0; i < ids.length; i += 300) {
            ((await F.rpc("fut_estado", { p_clave: clave, p_ids: ids.slice(i, i + 300) })) || []).forEach(r => ya.add(Number(r.id)));
          }
          const faltan = ids.filter(id => !ya.has(id));
          await enTandas(faltan, SIMULTANEOS, async id => {
            if (!hayTiempo()) { completo = false; return; }
            try { if (await guardar(liga, id, true)) guardados++; }
            catch (e) { completo = false; error(`historial ${liga} ${id}: ${e.message}`); }
          });
        }
        inf.historial += guardados;
        if (!completo) { if (guardados) await F.rpc("fut_carga_avance", { p_clave: clave, p_slug: liga, p_hasta: hasta, p_terminado: false, p_partidos: guardados }); break; }
        hasta = fin;
        await F.rpc("fut_carga_avance", { p_clave: clave, p_slug: liga, p_hasta: hasta, p_terminado: hasta >= tope, p_partidos: guardados });
      }
      if (hasta >= tope) inf.ligasCargadas.push(liga);
    }
  } catch (e) {
    error(`general: ${e.message}`);
  } finally {
    inf.fin = new Date().toISOString();
    inf.segundos = Math.round((Date.now() - inicio) / 1000);
    await store.setJSON("informe", inf).catch(() => {});
    await store.delete("lock").catch(() => {});
  }
  return { statusCode: 200 };
};
