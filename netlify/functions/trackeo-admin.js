// Lee y agrega los eventos que guarda trackeo-evento.js, para la pantalla "Estadísticas de
// uso" (modo admin, dentro de la app). Protegido con el mismo PIN compartido que ya usa
// Picks (variable de entorno TIPSTER_PIN) — no hace falta un segundo secreto.
//
// v2 (03/10/2026) — la pantalla ahora permite ver todo por día o por mes, por visitas o por
// dispositivos únicos, y filtrar por un día/mes puntual. Para eso esta función devuelve UN
// RESUMEN POR DÍA (desde que arrancó el registro hasta hoy) y el frontend arma el resto:
//   - visitas: cantidad de aperturas de la app (eventos seccion="app"). Antes "Visitas por
//     día" contaba TODOS los eventos (cada solapa y pestaña abierta), y quedaba inflado.
//   - dispositivos del día (cualquier evento), y por cada solapa / pestaña de ficha de
//     partido / pestaña de ficha de equipo: veces abierta + qué dispositivos la abrieron
//     (hace falta la lista, no solo la cantidad: los únicos de un mes NO son la suma de los
//     únicos de cada día — el mismo celular cuenta una sola vez).
//
// Costo: leer evento por evento es lento, así que cada día YA TERMINADO se resume una sola
// vez y se guarda en la clave "resumen:<fecha>" (nunca cambia más). Solo el día de HOY se
// recalcula en cada consulta. Los ids de dispositivo se mandan comprimidos a índices.
//
// Excluir dispositivos (03/10/2026): &excluir=<id1>,<id2> saca por completo los eventos de esos
// dispositivos (el del propio admin, para no inflar las métricas con su uso). Por eso el
// resumen guarda los conteos POR DISPOSITIVO (v3), no solo el total.
//
// v4 (24/12/2026, rediseño): el resumen de cada día suma la hora de cada apertura (horas),
// la vista de Picks, los partidos abiertos por deporte y liga, lo elegido en el buscador y,
// de cada apertura, país, provincia, app instalada o navegador, tipo de equipo y de dónde
// llegó. Se guarda en otra clave ("resumen4:<fecha>") para no pisar los "resumen:" que lee la
// versión anterior (los Blobs son los mismos en la vista previa y en producción). v5: "resumen5:"
// (misma forma, con la limpieza de robots de abajo). Como rehacer
// todos los días viejos puede tardar, hay un tope de tiempo: los días que no llegan a
// rehacerse usan el resumen anterior (sin horas) y la respuesta trae "incompleto": true; la
// próxima consulta sigue desde ahí.
//
// Uso: ?pin=<TIPSTER_PIN>   (opcional &recalcular=1 para rehacer los resúmenes guardados,
//      &excluir=<ids separados por coma>)

const { getStore, connectLambda } = require("@netlify/blobs");

const TZ = "America/Argentina/Buenos_Aires";
// Primer día con eventos registrados (el registro de uso arrancó el 01/10/2026). Los días
// anteriores no se consultan: evita cientos de lecturas vacías.
const TRACKEO_DESDE = "2026-10-01";
const MAX_DIAS = 400;
const TAMANO_LOTE = 40;
const TOPE_MS = 7000; // tiempo máximo para rehacer resúmenes viejos en una consulta
// Limpieza (24/12/2026): del 18 al 24/12 casi todos los "dispositivos" eran el robot de Netlify que
// saca una captura de cada deploy, navegadores de prueba y scripts, que entraban por las vistas
// previas y los links fijos de cada deploy (cada uno con su propio almacenamiento, así que cada
// visita era un dispositivo nuevo). Revisando los registros de Netlify de esos días, solo estos
// dispositivos entraron de verdad por followbets.netlify.app con un navegador común. Para los
// eventos de esos días anteriores a LIMPIEZA_HASTA_TS, solo cuentan estos. Desde entonces el filtro
// está en trackeo-evento (no guarda robots ni pruebas).
const LIMPIEZA_DESDE = "2026-12-18";
const LIMPIEZA_HASTA_TS = "2026-12-24T18:40:00Z";
const REALES = new Set([
  "e064a565-6aec-460a-9fab-4e1d8e539b3d", "64999e6b-9608-42e3-a949-ea44e9c3ddef",
  "acf0e21a-0f43-4a59-9744-de71a63ac7d1", "06d50a0a-1a4a-4d6a-98ce-6dad61b42916",
  "f0e3a481-4f9f-4c3b-b034-7476916e80ce", "97808e51-fd60-42c2-b8f3-1e93be9ce5c3",
  "4466687e-d0ee-4091-b262-4c67c33d3933", "6804cae4-a232-49e5-8b20-02a9b03f2288",
  "2f306c07-ee74-446a-8710-a1230bff63ce", "1315f6ab-d79e-417a-a650-8f9f97c00c96",
  "e1d30ff3-98fc-4483-b156-d26f8a09026f", "fccec612-c6cc-4d5e-ab60-13429fec7c63"
]);
function eventoLimpio(ev) {
  if (ev.fecha < LIMPIEZA_DESDE) return true;
  if ((ev.ts || "") >= LIMPIEZA_HASTA_TS) return true;
  return REALES.has(ev.dispositivo);
}

// Nombres legibles — los ids internos no son lo que querés ver en un reporte.
const NOMBRES_TAB = { partidos: "Games", mercados: "Bets", tipster: "Picks", bank: "Bank", stats: "Ranks" };
const NOMBRES_SUBTAB = {
  resumen: "Resumen", destacados: "Destacados", stats: "Estadísticas", form: "Formaciones",
  h2h: "H2H", lineas: "Líneas", resultados: "Resultados", arbitro: "Árbitro",
  posiciones: "Posiciones", predictor: "Predictor de Líneas", jugadores: "Jugadores"
};
const NOMBRES_PICKS = { mis: "Tipsters", seguras: "Líneas bankers" };
const NOMBRES_EQUIPO_TAB = {
  fixture: "Fixture", posiciones: "Posiciones", plantel: "Plantel", roster: "Roster", estadisticas: "Estadísticas"
};

function fechaArgentina(offsetDias) {
  const d = new Date();
  const hoyArg = new Date(d.toLocaleString("en-US", { timeZone: TZ }));
  hoyArg.setDate(hoyArg.getDate() - offsetDias);
  return hoyArg.toLocaleDateString("en-CA");
}

async function porLotes(items, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += TAMANO_LOTE) {
    out.push(...await Promise.all(items.slice(i, i + TAMANO_LOTE).map(fn)));
  }
  return out;
}

// Hora (0-23, zona Argentina) de un evento.
function horaArgentina(ts) {
  const h = Number(new Date(ts).toLocaleString("en-US", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }));
  return Number.isFinite(h) ? h : null;
}

// Resumen crudo de un día (ids internos y de dispositivo tal cual, para poder guardarlo).
// Todo contado POR DISPOSITIVO ({ valor: { id: veces } }), así se puede excluir uno después.
async function resumirDia(store, fecha) {
  const claves = [];
  let cursor;
  do {
    const pagina = await store.list({ prefix: `evento:${fecha}:`, cursor });
    pagina.blobs.forEach(b => claves.push(b.key));
    cursor = pagina.cursor;
  } while (cursor);

  const eventos = await porLotes(claves, k => store.get(k, { type: "json" }).catch(() => null));
  const r = { v: 5, fecha, visitas: {}, dispositivos: [], tab: {}, partido: {}, equipo: {}, picks: {},
    partidos: {}, busqueda: {}, horas: {}, pais: {}, region: {}, modo: {}, so: {}, origen: {} };
  const disp = new Set();
  const grupos = { tab: r.tab, "partido-tab": r.partido, "equipo-tab": r.equipo, "picks-vista": r.picks,
    partido: r.partidos, busqueda: r.busqueda };
  const sumar = (g, valor, d) => {
    if (!valor) return;
    if (!g[valor]) g[valor] = {};
    g[valor][d] = (g[valor][d] || 0) + 1;
  };
  for (const ev of eventos) {
    if (!ev || !eventoLimpio(ev)) continue;
    const d = ev.dispositivo || "sin-id";
    disp.add(d);
    if (ev.seccion === "app") {
      r.visitas[d] = (r.visitas[d] || 0) + 1;
      const h = horaArgentina(ev.ts);
      if (h !== null) sumar(r.horas, String(h), d);
      // Datos de la apertura (solo desde el 24/12/2026; los eventos viejos no los tienen).
      sumar(r.pais, ev.pais, d);
      if (ev.pais && ev.region) sumar(r.region, `${ev.pais}|${ev.region}`, d);
      sumar(r.modo, ev.modo, d);
      sumar(r.so, ev.so, d);
      sumar(r.origen, ev.origen, d);
      continue;
    }
    const g = grupos[ev.seccion];
    if (g) sumar(g, ev.detalle, d);
  }
  r.dispositivos = [...disp];
  return r;
}

exports.handler = async function (event) {
  connectLambda(event);
  const params = event.queryStringParameters || {};
  const pinEsperado = process.env.TIPSTER_PIN;
  if (!pinEsperado) return respond(500, { error: "El servidor no tiene configurado TIPSTER_PIN." });
  if (params.pin !== pinEsperado) return respond(401, { error: "PIN incorrecto." });

  const store = getStore("trackeo-uso");
  const recalcular = params.recalcular === "1";
  const excluir = new Set((params.excluir || "").split(",").map(x => x.trim()).filter(Boolean).slice(0, 10));
  const vale = d => !excluir.has(d);
  const hoy = fechaArgentina(0);

  const fechas = [];
  for (let i = 0; i < MAX_DIAS; i++) {
    const f = fechaArgentina(i);
    if (f < TRACKEO_DESDE) break;
    fechas.push(f);
  }
  fechas.reverse(); // más viejo primero

  const inicio = Date.now();
  let incompleto = false;
  const resumenes = await porLotes(fechas, async fecha => {
    if (fecha !== hoy && !recalcular) {
      const guardado = await store.get(`resumen5:${fecha}`, { type: "json" }).catch(() => null);
      if (guardado && guardado.v === 5) return guardado;
      if (Date.now() - inicio > TOPE_MS && fecha < LIMPIEZA_DESDE) {
        // Sin tiempo para rehacerlo ahora: va el resumen anterior (sin horas ni datos nuevos).
        const viejo = await store.get(`resumen:${fecha}`, { type: "json" }).catch(() => null);
        if (viejo && viejo.v === 3) { incompleto = true; return viejo; }
      }
    }
    const r = await resumirDia(store, fecha);
    if (fecha !== hoy) await store.setJSON(`resumen5:${fecha}`, r).catch(() => {});
    return r;
  });

  // Comprimir ids de dispositivo a índices y traducir nombres.
  const indice = new Map();
  const idx = d => { if (!indice.has(d)) indice.set(d, indice.size); return indice.get(d); };
  const traducir = (grupo, nombres) => {
    const out = {};
    for (const [k, porDisp] of Object.entries(grupo || {})) {
      const nombre = nombres[k] || k;
      for (const [d, veces] of Object.entries(porDisp)) {
        if (!vale(d)) continue;
        if (!out[nombre]) out[nombre] = { n: 0, d: [] };
        out[nombre].n += veces;
        const i = idx(d);
        if (!out[nombre].d.includes(i)) out[nombre].d.push(i);
      }
    }
    return out;
  };
  const dias = resumenes.map(r => ({
    fecha: r.fecha,
    visitas: Object.entries(r.visitas).filter(([d]) => vale(d)).reduce((s, [, v]) => s + v, 0),
    dispositivos: r.dispositivos.filter(vale).map(idx),
    tab: traducir(r.tab, NOMBRES_TAB),
    partido: traducir(r.partido, NOMBRES_SUBTAB),
    equipo: traducir(r.equipo, NOMBRES_EQUIPO_TAB),
    picks: traducir(r.picks, NOMBRES_PICKS),
    partidos: traducir(r.partidos, {}),
    busqueda: traducir(r.busqueda, {}),
    horas: traducir(r.horas, {}),
    pais: traducir(r.pais, {}),
    region: traducir(r.region, {}),
    modo: traducir(r.modo, {}),
    so: traducir(r.so, {}),
    origen: traducir(r.origen, {}),
    v: r.v
  }));

  return respond(200, { hoy, desde: TRACKEO_DESDE, desdeNuevos: "2026-12-24", incompleto, totalDispositivos: indice.size, excluidos: excluir.size, dias });
};

function respond(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
