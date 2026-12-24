// Endpoint que lee la app para "Seguras del día" (Picks).
//   GET ?fecha=YYYY-MM-DD   (por defecto, hoy en Argentina)
// Devuelve las líneas del día ordenadas de la más segura a la menos segura, cada una con
// su partido y, si el partido ya empezó, su resultado (vivo / se cumplió / no se cumplió).
// Si la lista de hoy todavía no está completa (la función programada no corrió o se cortó),
// sigue generándola acá con un presupuesto chico; la app vuelve a pedir si completo:false.

const { connectLambda, getStore } = require("@netlify/blobs");
const { generarDia, resolverResultados, leerDia, VERSION } = require("./lib/seguras-generar");
const { fechaArgentina } = require("./lib/seguras-comun");
const { leerExtra, resolverExtra, VERSION: VERSION_EXTRA } = require("./lib/bankers-extra");
const { leerBacktestNfl, esperadoNfl, pasa } = require("./lib/seguras-backtest-nfl");

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const params = event.queryStringParameters || {};
  const hoy = fechaArgentina();
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(params.fecha || "") ? params.fecha : hoy;

  try {
    const inicio = Date.now();
    let doc = await leerDia(fecha);
    // Solo se genera para hoy (o si piden regenerar a mano con &generar=1).
    const manana = fechaArgentina(new Date(Date.now() + 86400000));
    if ((!doc || !doc.completo || doc.version !== VERSION) && (fecha === hoy || fecha === manana || params.generar === "1")) {
      doc = await generarDia(fecha, headers, 6500);
    }
    // NBA y jugadores (lib/bankers-extra.js). Si faltan para hoy o mañana se piden a la función de
    // fondo, como mucho una vez cada 20 minutos; la app los ve en el próximo refresco.
    let extra = await leerExtra(fecha), armando = false;
    if ((!extra || !extra.completo) && (fecha === hoy || fecha === manana)) armando = await pedirExtra(event, fecha);
    if (extra && Date.now() - inicio < 5000) extra = await resolverExtra(extra, headers);
    // Diagnóstico: % cumplido por mercado de jugador (NFL: |racha; fútbol: |línea|promedio) y cuántas líneas dio cada partido.
    if (params.solo === "jugadores") {
      const h = {};
      for (const d of ["futbol", "nfl"]) {
        const b = await getStore("seguras").get(d === "nfl" ? `bt:jug:nfl:v${VERSION_EXTRA}` : `bt:jug:${d}`, { type: "json" }).catch(() => null);
        h[d] = Object.entries((b && b.h) || {}).filter(([, [ok, t]]) => t >= 100 && ok / t >= 0.7).map(([k, [ok, t]]) => `${k} ${Math.round(ok / t * 100)}% (${t})`);
      }
      return responder(200, { resumen: extra && extra.resumen, partidos: extra && Object.entries(extra.partidos).map(([k, p]) => `${k} ${p.info.liga.nombre} ${p.candidatos.length}`), h });
    }
    // Diagnóstico NFL contra la defensa rival: % cumplido por mercado y racha, en total y según la
    // etiqueta del rival (resp = la defensa la permite, neu, contra, sin = pocos partidos del rival).
    if (params.solo === "nfl-rival") {
      const b = await getStore("seguras").get(`bt:jug:nfl:v${VERSION_EXTRA}`, { type: "json" }).catch(() => null), h = (b && b.h) || {}, out = {};
      const pct = a => a ? `${Math.round(a[0] / a[1] * 100)}% (${a[1]})` : "-";
      Object.keys(h).filter(k => k.split("|").length === 2).sort().forEach(k => {
        out[k] = { todos: pct(h[k]), resp: pct(h[`${k}|resp`]), neu: pct(h[`${k}|neu`]), contra: pct(h[`${k}|contra`]), sin: pct(h[`${k}|sin`]) };
      });
      const lineas = extra ? Object.values(extra.partidos).filter(p => p.info.deporte === "nfl").flatMap(p => p.candidatos.map(c =>
        `${c.jugador.nombre} +${c.linea} ${c.mercadoLabel} ${c.n}/10 · ${c.rival ? `${c.rival.rol} ${c.rival.n}/${c.rival.t}` : "sin rival"} · ${c.etiqueta} · ${Math.round(c.esp.ok / c.esp.t * 100)}% (${c.esp.t})${c.esp.conRival ? " con rival" : ""}`)) : [];
      return responder(200, { version: VERSION_EXTRA, generado: b && b.generado, resumen: extra && extra.resumen, mercados: out, lineas });
    }
    // Equipos de NFL: % esperado con la simulación hacia atrás (bt:nfl); la app oculta las de menos de 80%.
    const conNfl = doc && Object.values(doc.partidos).some(p => p.info.deporte === "nfl" && p.candidatos.length);
    const btNfl = conNfl || params.solo === "nfl-equipos" ? await leerBacktestNfl() : null;
    if (params.solo === "nfl-equipos") {
      const lineas = doc ? Object.values(doc.partidos).filter(p => p.info.deporte === "nfl").flatMap(p => p.candidatos.map(c => {
        const e = esperadoNfl(btNfl, c), lado = c.equipo === "total" ? "Total" : (c.equipo === "home" ? p.info.home : p.info.away).nombre;
        return `${p.info.home.nombre} – ${p.info.away.nombre} · ${lado} +${c.linea} · ${c.n}/${c.t} · ${c.etiqueta} · ${e ? `${Math.round(e.ok / e.t * 100)}% (${e.t})${e.conRival ? " con rival" : ""}${pasa(e) ? "" : " · SE OCULTA"}` : "sin histórico"}`;
      })) : [];
      const comb = {};
      Object.entries((btNfl && btNfl.comb) || {}).sort().forEach(([k, [ok, t]]) => { comb[k] = `${Math.round(ok / t * 100)}% (${t})`; });
      // Líneas históricas que la app habría mostrado (% esperado >= 80) y cuántas se cumplieron.
      const lados = ["local", "visitante", "total"], quedan = {};
      ((btNfl && btNfl.filas) || []).forEach(([dia, lado, teamId, ok, n, t, etq]) => {
        const e = esperadoNfl(btNfl, { equipo: ["home", "away", "total"][lado], n, t, etiqueta: ["resp", "neu", "contra", "sin"][etq] });
        const a = quedan[lados[lado]] || (quedan[lados[lado]] = { lineas: 0, seMuestran: 0, cumplidasDeLasQueSeMuestran: 0 });
        a.lineas++; if (pasa(e)) { a.seMuestran++; a.cumplidasDeLasQueSeMuestran += ok; }
      });
      return responder(200, { generado: btNfl && btNfl.generado, partidos: btNfl && btNfl.partidos, lineasHistoricas: btNfl && btNfl.lineas, hoy: lineas, quedan, comb });
    }
    if (!doc && !extra) return responder(200, { fecha, completo: true, items: [], resumen: { ok: 0, ko: 0, total: 0 } });
    // Si ya se usó buena parte del tiempo armando la lista, los resultados quedan para el próximo pedido.
    if (doc && Date.now() - inicio < 5000) doc = await resolverResultados(doc, headers, params.forzar === "1");

    // Respuesta compacta: los datos del partido van una sola vez (partidos[pk]) y cada
    // línea lo referencia.
    const items = [];
    const partidos = {};
    [...Object.entries(doc ? doc.partidos : {}), ...Object.entries(extra ? extra.partidos : {})].forEach(([pk, p]) => {
      partidos[pk] = p.info;
      p.candidatos.forEach(c => {
        const { puntaje, ...resto } = c;
        if (p.info.deporte === "nfl" && !c.jugador && !c.esp) { const e = esperadoNfl(btNfl, c); if (e) resto.esp = e; }
        items.push({ pk, puntaje, ...resto });
      });
    });
    items.sort((a, b) => b.puntaje - a.puntaje || b.t - a.t);
    const ok = items.filter(x => x.resultado && x.resultado.estado === "ok").length;
    const ko = items.filter(x => x.resultado && x.resultado.estado === "ko").length;
    const resumen = { ok, ko, total: items.length }, completo = (!doc || doc.completo) && !armando;
    if (params.solo === "resumen") return responder(200, { fecha, completo, resumen });
    // Se mandan todas (tope 3000): con menos, los contadores de los filtros no coincidían con el resumen.
    const limite = Math.min(parseInt(params.limite, 10) || 3000, 3000);
    const enviados = items.slice(0, limite);
    const pksUsados = new Set(enviados.map(x => x.pk));
    Object.keys(partidos).forEach(pk => { if (!pksUsados.has(pk)) delete partidos[pk]; });
    return responder(200, { fecha, completo, generado: (doc || extra).generado, partidos, items: enviados, resumen });
  } catch (err) {
    return responder(502, { error: "No se pudo armar Seguras del día.", detalle: err.message });
  }
};

// true si se está armando ahora. En una versión de prueba llama a su propia función de fondo.
async function pedirExtra(event, fecha) {
  const store = getStore("seguras"), clave = `dia-extra-pedido:v${VERSION_EXTRA}:${fecha}`;
  const ultimo = await store.get(clave).catch(() => null);
  if (ultimo && Date.now() - Number(ultimo) < 20 * 60000) return Date.now() - Number(ultimo) < 5 * 60000;
  await store.set(clave, String(Date.now()));
  const host = event.headers && event.headers.host;
  const r = await fetch(`https://${host || "followbets.netlify.app"}/.netlify/functions/bankers-extra-background?fecha=${fecha}`, { method: "POST", signal: AbortSignal.timeout(4000) }).catch(() => null);
  return !!r;
}

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
