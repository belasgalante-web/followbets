// Devuelve país real y escudo de una lista de equipos (por ID), con caché propio en
// Blobs — así solo pedimos a la API los equipos que todavía no vimos nunca, sin
// importar cuántas veces se abra la ventana de "Equipos dirigidos" de cualquier árbitro.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const BASE_URL = "https://v3.football.api-sports.io";
const TAMANO_LOTE = 10; // pedidos en paralelo por tanda, para no pegar contra el rate limit

async function handlerInterno(event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta configurar API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };

  const idsCrudos = (event.queryStringParameters || {}).ids || "";
  const ids = [...new Set(idsCrudos.split(",").map(s => s.trim()).filter(Boolean))];
  if (!ids.length) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro 'ids'." }) };

  // Modo diagnóstico — muestra la respuesta CRUDA de la API para estos IDs, sin pasar
  // por el caché ni por el procesamiento normal. Existe para entender casos puntuales
  // donde un equipo real (Belgrano, Estudiantes de Río Cuarto, etc.) sigue devolviendo
  // "sin país" incluso después de reintentar — así confirmamos si el hueco está en la
  // fuente (la API) o en algo de nuestro lado, antes de asumir cualquiera de las dos.
  if ((event.queryStringParameters || {}).debug === "1") {
    const crudos = await Promise.all(ids.map(async id => {
      try {
        const resp = await fetch(`${BASE_URL}/teams?id=${encodeURIComponent(id)}`, { headers });
        const data = await resp.json();
        return { id, respuesta_cruda: data };
      } catch (e) {
        return { id, error: e.message };
      }
    }));
    return { statusCode: 200, body: JSON.stringify(crudos, null, 2) };
  }

  const store = getStore("equipos-info");
  const resultados = {};
  const pendientes = [];

  await Promise.all(ids.map(async id => {
    const cacheado = await store.get(`equipo:${id}`, { type: "json" }).catch(() => null);
    // Si en algún momento cacheamos "sin país" (por un fallo pasajero de la API, por
    // ejemplo), no lo tratamos como resuelto para siempre — reintentamos, porque el
    // dato real sí existe la mayoría de las veces.
    if (cacheado && cacheado.country) resultados[id] = cacheado;
    else pendientes.push(id);
  }));

  for (let i = 0; i < pendientes.length; i += TAMANO_LOTE) {
    const lote = pendientes.slice(i, i + TAMANO_LOTE);
    await Promise.all(lote.map(async id => {
      try {
        const resp = await fetch(`${BASE_URL}/teams?id=${encodeURIComponent(id)}`, { headers });
        const data = await resp.json();
        const item = (data.response || [])[0];
        const info = { country: item && item.team ? (item.team.country || null) : null, logo: item && item.team ? (item.team.logo || null) : null };
        resultados[id] = info;
        await store.setJSON(`equipo:${id}`, info);
      } catch (e) {
        resultados[id] = { country: null, logo: null };
      }
    }));
  }

  return { statusCode: 200, body: JSON.stringify({ resultados }) };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
