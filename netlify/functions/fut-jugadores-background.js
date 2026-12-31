// Carga de la base propia de JUGADORES de fútbol desde ESPN (pedido de Daniel, 31/12/2026). Ver lib/fut-jugadores-comun.js.
// Función de fondo (15 min). La dispara fut-jugadores.js cada 15 minutos; si ya hay una corriendo, no hace nada.
// En cada corrida, en este orden:
//   1. Relee los partidos terminados: a los 10 minutos del final y otra vez al día siguiente (ahí queda cerrado).
//      ESPN, como la API, corrige algún número después del final.
//   2. Suma los partidos que terminaron ayer y hoy en las ligas que juegan (calendario de cada liga, 1 vez por día).
//   3. Con el tiempo que sobra, carga el historial desde el 1/1/2025, liga por liga, de a 45 días.
// 1 pedido a ESPN (summary) por partido. Estado: https://followbets.netlify.app/.netlify/functions/fut-jugadores-estado
const { connectLambda, getStore } = require("@netlify/blobs");
const F = require("./lib/fut-jugadores-comun");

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
    const recientes = [];
    await enTandas(ligasHoy, 6, async liga => {
      for (const d of dias) {
        try {
          const sb = await F.pedirEspn(`${F.ESPN_SITE}/${liga}/scoreboard?dates=${espnDia(d)}`);
          ((sb && sb.events) || []).forEach(e => { if (e.status && e.status.type && e.status.type.completed) recientes.push({ liga, id: Number(e.id) }); });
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

    // 3. Historial desde el 1/1/2025.
    const estado = new Map(((await F.rpc("fut_carga_estado", { p_clave: clave })) || []).map(c => [c.slug, c]));
    const tope = fechaTxt(ahora - 2 * DIA);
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
