// Datos para prueba-nfl.html: las dos fuentes ahora mismo + lo registrado. ?demo=1 usa un partido terminado.
const { connectLambda, getStore } = require("@netlify/blobs");
const { buscarIds, leerEspn, leerApiPartido, leerApiJugadores, resumen } = require("./lib/prueba-nfl-comun");

exports.handler = async function (event) {
  connectLambda(event);
  const headers = { "x-apisports-key": process.env.API_FOOTBALL_KEY }, store = getStore("prueba-nfl");
  const cual = (event.queryStringParameters || {}).demo ? "demo" : "hoy";
  const salida = (codigo, o, seg) => ({ statusCode: codigo, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(seg ? { "Netlify-CDN-Cache-Control": `public, max-age=${seg}`, "Netlify-Vary": "query=demo" } : {}) }, body: JSON.stringify(o) });
  if ((event.queryStringParameters || {}).ensayo) { const d = await store.get("registro-ensayo", { type: "json" }).catch(() => null); return salida(200, d && { vueltas: d.vueltas, lecturas: d.lecturas, errores: d.errores, vistos: Object.keys(d.vistos).length, bytes: JSON.stringify(d).length }); }
  try {
    let ids = await store.get(`ids-${cual}`, { type: "json" }).catch(() => null);
    if (!ids) { ids = await buscarIds(cual, headers); if (ids.espn && ids.api) await store.setJSON(`ids-${cual}`, ids); }
    const seguro = p => p.catch(e => ({ error: e.message }));
    const [espn, api, apiJug, registro] = await Promise.all([seguro(leerEspn(ids.espn)), seguro(leerApiPartido(ids.api, headers)), seguro(leerApiJugadores(ids.api, headers)), cual === "hoy" ? store.get("registro", { type: "json" }).catch(() => null) : null]);
    let grabando = !!(registro && Date.now() - registro.latido < 150000);
    const falta = Date.parse(ids.inicio) - Date.now();
    if (cual === "hoy" && !grabando && !(registro && registro.terminado) && falta < 20 * 60000 && falta > -6 * 3600000) {
      const pedido = Number(await store.get("arranque").catch(() => 0)) || 0;
      if (Date.now() - pedido > 120000) {
        await store.set("arranque", String(Date.now()));
        await fetch(`https://${event.headers.host}/.netlify/functions/prueba-nfl-background`, { method: "POST" }).catch(() => {});
      }
      grabando = true;
    }
    return salida(200, { ahora: Date.now(), inicio: ids.inicio, espn, api: { ...api, jugadores: apiJug.error ? {} : apiJug }, grabando, registro: registro ? { ...resumen(registro), errores: registro.errores, lecturas: registro.lecturas, terminado: !!registro.terminado } : null }, 8);
  } catch (e) { return salida(502, { error: e.message }); }
};
