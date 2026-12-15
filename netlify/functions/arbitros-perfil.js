// Devuelve el perfil de un árbitro para mostrar en la pestaña "Árbitro" de la ficha de
// partido. Recibe el nombre tal cual viene de la API (?nombre=..., ya sin el país, como lo
// arma la app) y lo resuelve contra el mapeo para encontrar su historial guardado.
//
// Manda la lista COMPLETA de partidos con datos completos (no promedios ya calculados): los
// filtros de "últimos 10" / "esta competencia" se combinan del lado del cliente, así que es
// ahí donde conviene calcular promedios, máx/mín y % de cumplimiento por línea — sobre
// cualquier combinación de filtros, sin ida y vuelta al servidor.

const { getStore, connectLambda } = require("@netlify/blobs");
const { resolverClave, conCharsetUTF8 } = require("./lib/arbitros-comun");
const MAPEO = require("./lib/arbitros-mapeo");

const BASE_URL = "https://v3.football.api-sports.io";

async function handlerInterno(event) {
  connectLambda(event);
  const nombre = (event.queryStringParameters || {}).nombre;
  if (!nombre) {
    return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro nombre." }) };
  }

  const { clave, mapeado } = resolverClave(nombre);
  const store = getStore("arbitros");

  let historial = [];
  try {
    historial = await store.get(clave, { type: "json" }) || [];
  } catch (e) {
    // No hay nada guardado para este árbitro todavía: seguimos con historial vacío.
  }

  const nombreMostrar = mapeado ? MAPEO[clave.replace("arbitro:", "")][0] : nombre;

  // Solo consideramos partidos con los tres datos completos (algunas ligas de perfil más bajo
  // no traen faltas o tarjetas) — mezclar partidos incompletos correría el promedio para abajo
  // sin que sea representativo.
  const conDatos = historial.filter(p =>
    p.tarjetasAmarillasLocal !== null && p.tarjetasAmarillasVisitante !== null &&
    p.faltasLocal !== null && p.faltasVisitante !== null
  );

  const partidos = conDatos
    .map(p => ({
      fecha: p.fecha,
      liga: p.liga,
      ligaId: p.ligaId,
      equipoLocal: p.equipoLocal,
      equipoLocalId: p.equipoLocalId,
      equipoVisitante: p.equipoVisitante,
      equipoVisitanteId: p.equipoVisitanteId,
      ligaPais: p.ligaPais || null,
      amarillas: (p.tarjetasAmarillasLocal || 0) + (p.tarjetasAmarillasVisitante || 0),
      rojas: (p.tarjetasRojasLocal || 0) + (p.tarjetasRojasVisitante || 0),
      faltas: (p.faltasLocal || 0) + (p.faltasVisitante || 0)
    }))
    .sort((a, b) => new Date(b.fecha) - new Date(a.fecha));

  // Logo de cada competición — no se guardó históricamente (solo el país, que sirve para
  // ligas locales pero no para copas internacionales sin bandera propia). En vez de tener
  // que re-escanear todo lo ya guardado, lo pedimos puntual acá: son pocas competiciones
  // distintas por árbitro (normalmente 3-8), así que es barato hacerlo cada vez.
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (API_KEY) {
    const ligaIdsUnicos = [...new Set(partidos.map(p => p.ligaId).filter(Boolean))];
    const headers = { "x-apisports-key": API_KEY };
    const logosPorLiga = {};
    await Promise.all(ligaIdsUnicos.map(async ligaId => {
      try {
        const resp = await fetch(`${BASE_URL}/leagues?id=${ligaId}`, { headers });
        const data = await resp.json();
        if (data.response && data.response[0] && data.response[0].league) {
          logosPorLiga[ligaId] = data.response[0].league.logo || null;
        }
      } catch (e) { /* sin logo para esta, no pasa nada — el frontend ya cae a la bandera */ }
    }));
    partidos.forEach(p => { p.ligaLogo = logosPorLiga[p.ligaId] || null; });
  }

  // País del árbitro: tomamos el más frecuente entre todo su historial (no solo conDatos),
  // por si algún partido puntual vino con el país mal informado por la API.
  const conteoPaises = {};
  historial.forEach(p => { if (p.arbitroPais) conteoPaises[p.arbitroPais] = (conteoPaises[p.arbitroPais] || 0) + 1; });
  let pais = null, maxConteo = 0;
  for (const [nombrePais, conteo] of Object.entries(conteoPaises)) {
    if (conteo > maxConteo) { pais = nombrePais; maxConteo = conteo; }
  }

  return {
    statusCode: 200,
    body: JSON.stringify({ mapeado, nombreMostrar, pais, totalPartidos: partidos.length, partidos })
  };
};

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
