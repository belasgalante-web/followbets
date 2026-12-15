// Búsqueda de árbitros por nombre parcial, para el buscador global de la app.
// Primero busca en el mapeo estático (rápido, sin tocar Blobs); recién para los que
// matchean (normalmente pocos) se lee su historial para sacar el país más frecuente
// y así poder mostrar la bandera en el resultado — igual que ya hacemos en la ficha.

const { getStore, connectLambda } = require("@netlify/blobs");
const MAPEO = require("./lib/arbitros-mapeo");
const { normalizarParaMatch, conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const q = ((event.queryStringParameters || {}).q || "").trim();
  if (q.length < 3) {
    return { statusCode: 200, body: JSON.stringify({ resultados: [] }) };
  }
  const qNorm = normalizarParaMatch(q);

  const resultados = [];
  for (const [id, variantes] of Object.entries(MAPEO)) {
    const hay = variantes.some(v => normalizarParaMatch(v).includes(qNorm));
    if (hay) {
      resultados.push({ id, nombreMostrar: variantes[0] });
    }
  }
  resultados.sort((a, b) => a.nombreMostrar.localeCompare(b.nombreMostrar));
  const limitados = resultados.slice(0, 20);

  const arbStore = getStore("arbitros");
  await Promise.all(limitados.map(async r => {
    try {
      const historial = await arbStore.get(`arbitro:${r.id}`, { type: "json" }) || [];
      const conteo = {};
      historial.forEach(p => { if (p.arbitroPais) conteo[p.arbitroPais] = (conteo[p.arbitroPais] || 0) + 1; });
      let pais = null, max = 0;
      for (const [nombrePais, cant] of Object.entries(conteo)) { if (cant > max) { max = cant; pais = nombrePais; } }
      r.pais = pais;
    } catch (e) { r.pais = null; }
  }));

  return {
    statusCode: 200,
    body: JSON.stringify({ resultados: limitados })
  };
};

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
