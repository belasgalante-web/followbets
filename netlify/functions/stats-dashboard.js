// Dashboard de la pestaña Stats — para una liga puntual, junta: goleadores y rankings de
// jugadores/equipos (parte en vivo desde la API, parte calculado con datos que YA tenemos
// guardados, sin pedidos nuevos), más el árbitro con más tarjetas y con más faltas (con
// datos ya guardados, aunque acá sí hace falta leer los partidos completos porque el
// árbitro no vive en ningún índice liviano).

const { getStore, connectLambda } = require("@netlify/blobs");
const FJ = require("./lib/fut-jugadores-comun");
const FE = require("./lib/fut-enlace");
const FD = require("./lib/fut-datos-comun");
const { extraerNombreCompleto, resolverClave, esIdValido } = require("./lib/arbitros-comun");
const MAPEO_ARBITROS = require("./lib/arbitros-mapeo");

const BASE_URL = "https://v3.football.api-sports.io";

async function llamarAPI(path, headers, intentos = 2) {
  for (let i = 0; i < intentos; i++) {
    try {
      const resp = await fetch(`${BASE_URL}${path}`, { headers });
      const data = await resp.json();
      if (data.response && data.response.length) return data.response;
      if (i < intentos - 1) await new Promise(r => setTimeout(r, 300)); // espera corta antes de reintentar
    } catch (e) {
      if (i < intentos - 1) await new Promise(r => setTimeout(r, 300));
    }
  }
  return [];
}

function valorEstadistica(statsArray, tipo) {
  if (!statsArray) return null;
  const entry = statsArray.find(s => s.type === tipo);
  if (!entry || entry.value === null || entry.value === undefined) return null;
  const v = typeof entry.value === "string" && entry.value.includes("%") ? parseFloat(entry.value) : Number(entry.value);
  return isNaN(v) ? null : v;
}

exports.handler = async function (event) {
  connectLambda(event);

  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const league = p.league;
  if (!league) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro 'league'." }) };

  const storePartidos = getStore("partidos-completos");

  // Temporada: si no viene ?season=, se usa la temporada VIGENTE de esa liga según la API
  // (current=true). Antes el frontend mandaba el año calendario, y eso falla para las ligas
  // que numeran la temporada por el año de arranque (Europa: entre enero y julio de 2027 la
  // vigente sigue siendo la "2026", y pedir la "2027" daba todo vacío).
  // Rango de fechas real de la temporada, para filtrar TODO lo que viene de nuestros
  // propios datos guardados (los pedidos en vivo a la API ya filtran solos por season).
  // Sin esto, "posesión", "árbitro con más tarjetas", etc. mezclaban partidos de
  // cualquier año que tuviéramos guardado para esa liga.
  // 24/12/2026: entre temporadas la API ya marca como vigente la temporada que viene (ej.
  // Argentina: la 2027 pasó a current=true antes de que se juegue un solo partido) y Ranks
  // quedaba entero en "Sin datos". Ahora se piden TODAS las temporadas de la liga y, si la
  // vigente todavía no arrancó o no tiene ningún partido jugado guardado, se muestra la
  // anterior (avisando en la respuesta con temporadaAnterior=true).
  let season = p.season;
  let temporadaInfo = null;
  let temporadaAnterior = false;
  let temporadaSiguiente = null;
  const infoLiga = await llamarAPI(`/leagues?id=${league}`, headers);
  const temporadas = (infoLiga[0] && infoLiga[0].seasons ? infoLiga[0].seasons : []).slice().sort((a, b) => a.year - b.year);
  if (season) {
    temporadaInfo = temporadas.find(s => String(s.year) === String(season)) || null;
  } else {
    temporadaInfo = temporadas.find(s => s.current) || temporadas[temporadas.length - 1] || null;
    season = temporadaInfo ? temporadaInfo.year : new Date().getFullYear();
  }
  const hoyAR = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  const indiceLiga = await storePartidos.get(`liga:${league}`, { type: "json" }).catch(() => null) || [];
  function jugadosEnRango(t) {
    if (!t || !t.start || !t.end) return 0;
    return indiceLiga.filter(f => f.fecha && f.fecha.slice(0, 10) >= t.start && f.fecha.slice(0, 10) <= t.end
      && f.golesHome !== null && f.golesHome !== undefined).length;
  }
  if (!p.season && temporadaInfo) {
    const noArranco = temporadaInfo.start && temporadaInfo.start > hoyAR;
    if (noArranco || jugadosEnRango(temporadaInfo) === 0) {
      const anterior = temporadas.filter(t => t.year < temporadaInfo.year).pop();
      if (anterior && (jugadosEnRango(anterior) > 0 || noArranco)) {
        temporadaSiguiente = { year: temporadaInfo.year, start: temporadaInfo.start || null };
        temporadaInfo = anterior;
        season = anterior.year;
        temporadaAnterior = true;
      }
    }
  }
  const fechaDesde = temporadaInfo ? temporadaInfo.start : null;
  const fechaHasta = temporadaInfo ? temporadaInfo.end : null;
  function enTemporada(fecha) {
    if (!fechaDesde || !fechaHasta || !fecha) return true; // sin rango confirmado, no filtramos (mejor mostrar de más que romper todo)
    const soloFecha = fecha.slice(0, 10);
    return soloFecha >= fechaDesde && soloFecha <= fechaHasta;
  }

  // ---------- 1. Rankings de jugadores (en vivo, baratos) ----------
  // 31/12/2026: con &jug=espn salen de la base propia de jugadores de ESPN (fut_ranks), con la misma forma de la API.
  let rankEspn = null;
  if (p.jug === "espn") {
    try {
      const mapa = await FD.mapa();
      const slugs = mapa.ligas[String(league)] || [];
      if (slugs.length) {
        const hasta = fechaHasta ? new Date(new Date(fechaHasta).getTime() + 864e5).toISOString() : new Date().toISOString();
        rankEspn = { r: (await FJ.rpc("fut_ranks", { p_slugs: slugs, p_desde: fechaDesde || "2025-01-01", p_hasta: hasta, p_n: 5 })) || {}, mapa };
      } else rankEspn = { r: {}, mapa };
    } catch (e) { rankEspn = { r: {}, mapa: { equipos: {} } }; }
  }
  const [topscorers, topassists, topyellowcards] = rankEspn ? [[], [], []] : await Promise.all([
    llamarAPI(`/players/topscorers?league=${league}&season=${season}`, headers),
    llamarAPI(`/players/topassists?league=${league}&season=${season}`, headers),
    llamarAPI(`/players/topyellowcards?league=${league}&season=${season}`, headers)
  ]);
  const goleadoresTop = topscorers.slice(0, 3);
  const jugadores = {
    asistencias: topassists.slice(0, 5),
    amarillas: topyellowcards.slice(0, 5)
    // remates y faltas por jugador: sin endpoint confirmado todavía, quedan afuera.
  };

  // ---------- 2. Rankings de equipos (con datos ya guardados) ----------
  const indiceLigaTemporada = indiceLiga.filter(f => enTemporada(f.fecha));
  const teamIds = [...new Set(indiceLigaTemporada.flatMap(f => [f.homeId, f.awayId]).filter(Boolean))];

  const indicesEquipo = await Promise.all(
    teamIds.map(id => storePartidos.get(`equipo:${id}`, { type: "json" }).catch(() => null))
  );
  const partidosLigaPorEquipo = teamIds.map((teamId, i) =>
    (indicesEquipo[i] || []).filter(f => String(f.ligaId) === String(league) && enTemporada(f.fecha))
  );

  function top5PromedioEstadistica(tipo) {
    const resultado = teamIds.map((teamId, i) => {
      const valores = partidosLigaPorEquipo[i].map(f => valorEstadistica(f.estadisticasPropias, tipo)).filter(v => v !== null);
      if (!valores.length) return null;
      return { teamId, valor: valores.reduce((a, b) => a + b, 0) / valores.length };
    }).filter(Boolean);
    resultado.sort((a, b) => b.valor - a.valor);
    return resultado.slice(0, 5);
  }

  function top5TotalGoles() {
    const resultado = teamIds.map((teamId, i) => {
      const conDato = partidosLigaPorEquipo[i].filter(f => f.golesPropios !== null && f.golesPropios !== undefined);
      if (!conDato.length) return null;
      return { teamId, valor: conDato.reduce((a, f) => a + f.golesPropios, 0) };
    }).filter(Boolean);
    resultado.sort((a, b) => b.valor - a.valor);
    return resultado.slice(0, 5);
  }

  function top5SinPerder() {
    const resultado = teamIds.map((teamId, i) => {
      let racha = 0;
      for (const partido of partidosLigaPorEquipo[i]) { // ya viene ordenado por fecha descendente
        if (partido.golesPropios === null || partido.golesPropios === undefined) break;
        if (partido.golesRecibidos === null || partido.golesRecibidos === undefined) break;
        if (partido.golesPropios >= partido.golesRecibidos) racha++;
        else break;
      }
      return racha > 0 ? { teamId, valor: racha } : null;
    }).filter(Boolean);
    resultado.sort((a, b) => b.valor - a.valor);
    return resultado.slice(0, 5);
  }

  const equiposRaw = {
    posesion: top5PromedioEstadistica("Ball Possession"),
    remates: top5PromedioEstadistica("Total Shots"),
    amarillas: top5PromedioEstadistica("Yellow Cards"),
    faltas: top5PromedioEstadistica("Fouls"),
    goles: top5TotalGoles(),
    sinPerder: top5SinPerder()
  };

  // Nombre/escudo de los equipos de la liga — primero un solo pedido para todos (eficiente,
  // evita el problema de volumen que tuvimos antes), y para cualquiera que falte ahí (la API
  // no siempre devuelve el plantel completo en este pedido puntual, confirmado con Huracán:
  // existe perfecto por separado pero no aparecía en la lista masiva) completamos con pedidos
  // individuales — son pocos casos sueltos, no los ~30 de antes, así que no vuelve a chocar
  // contra el límite de pedidos por minuto.
  const equiposDeLaLiga = await llamarAPI(`/teams?league=${league}&season=${season}`, headers);
  const equipoPorId = {};
  equiposDeLaLiga.forEach(item => { if (item.team) equipoPorId[item.team.id] = item.team; });

  const idsUsados = [...new Set(Object.values(equiposRaw).flatMap(lista => lista.map(t => t.teamId)))];
  const idsFaltantes = idsUsados.filter(id => !equipoPorId[id]);
  if (idsFaltantes.length) {
    const info = await Promise.all(idsFaltantes.map(id => llamarAPI(`/teams?id=${id}`, headers)));
    idsFaltantes.forEach((id, i) => { if (info[i] && info[i][0]) equipoPorId[id] = info[i][0].team; });
  }

  if (rankEspn) {
    const aApi = j => {
      const eq = rankEspn.mapa.equipos[j.equipo] != null ? Number(rankEspn.mapa.equipos[j.equipo]) : null;
      const t = eq != null ? (equipoPorId[eq] || { id: eq, name: null, logo: `https://media.api-sports.io/football/teams/${eq}.png` }) : null;
      return { player: { id: FE.idApp(j.id), name: j.nombre, photo: j.foto || null },
        statistics: [{ team: t, games: { appearences: j.pj }, goals: { total: j.g, assists: j.a }, cards: { yellow: j.am }, shots: { total: j.t }, fouls: { committed: j.fc } }] };
    };
    goleadoresTop.push(...(rankEspn.r.goles || []).slice(0, 3).map(aApi));
    jugadores.asistencias = (rankEspn.r.asistencias || []).slice(0, 5).map(aApi);
    jugadores.amarillas = (rankEspn.r.amarillas || []).slice(0, 5).map(aApi);
  }

  function redondear(categoria, valor) {
    if (categoria === "posesion") return Math.round(valor);
    if (categoria === "goles" || categoria === "sinPerder") return valor;
    return Math.round(valor * 10) / 10; // remates, amarillas, faltas -> 1 decimal siempre
  }
  const equipos = {};
  Object.entries(equiposRaw).forEach(([categoria, lista]) => {
    equipos[categoria] = lista.map(t => ({ teamId: t.teamId, valor: redondear(categoria, t.valor), equipo: equipoPorId[t.teamId] }));
  });

  // % Local / Empate / Visitante, y resultado (marcador exacto) más frecuente —
  // de toda la liga, no por equipo (un solo dato cada uno).
  let victoriasLocal = 0, empates = 0, victoriasVisita = 0, conResultado = 0;
  const conteoMarcadores = {};
  indiceLigaTemporada.forEach(f => {
    if (f.golesHome === null || f.golesHome === undefined || f.golesAway === null || f.golesAway === undefined) return;
    conResultado++;
    if (f.golesHome > f.golesAway) victoriasLocal++;
    else if (f.golesHome < f.golesAway) victoriasVisita++;
    else empates++;
    const marcador = `${f.golesHome}-${f.golesAway}`;
    conteoMarcadores[marcador] = (conteoMarcadores[marcador] || 0) + 1;
  });
  const resultadosPorc = conResultado > 0 ? {
    local: Math.round((victoriasLocal / conResultado) * 100),
    empate: Math.round((empates / conResultado) * 100),
    visitante: Math.round((victoriasVisita / conResultado) * 100),
    partidos: conResultado
  } : null;

  let marcadoresFrecuentes = null;
  if (conResultado > 0) {
    const ordenados = Object.entries(conteoMarcadores).sort((a, b) => b[1] - a[1]);
    const top5 = ordenados.slice(0, 5).map(([marcador, veces]) => ({ marcador, veces, porcentaje: Math.round((veces / conResultado) * 100) }));
    const restoVeces = ordenados.slice(5).reduce((a, [, veces]) => a + veces, 0);
    marcadoresFrecuentes = {
      top5,
      otros: restoVeces > 0 ? { veces: restoVeces, porcentaje: Math.round((restoVeces / conResultado) * 100) } : null,
      partidos: conResultado
    };
  }

  // ---------- 3. Árbitro con más tarjetas y con más faltas (con datos ya guardados) ----------
  // Acá sí hace falta leer los partidos completos — el árbitro no está en ningún
  // índice liviano. Se hace en un solo Promise.all, sin límite artificial: si una
  // liga tiene muchos partidos guardados esto puede tardar más, a validar en la
  // práctica antes de optimizar con cacheo.
  const fixtureIds = indiceLigaTemporada.map(f => f.fixtureId);
  const partidosCompletos = await Promise.all(
    fixtureIds.map(id => storePartidos.get(`partido:${id}`, { type: "json" }).catch(() => null))
  );

  const tarjetasPorArbitro = {};
  const faltasPorArbitro = {};
  partidosCompletos.forEach(partido => {
    if (!partido || !partido.fixture || !partido.fixture.referee) return;
    const nombreCrudo = extraerNombreCompleto(partido.fixture.referee);
    if (!nombreCrudo) return;
    // Resolvemos contra el mismo mapeo que usa el resto de la app — así "Facundo Tello",
    // "F. Tello", etc. se agrupan bajo una sola identidad en vez de contar como árbitros
    // distintos con menos partidos cada uno (bug real que encontramos: sin esto, un
    // árbitro con variantes de nombre quedaba fragmentado y parecía dirigir muchos menos
    // partidos de los que realmente dirigió).
    const { clave } = resolverClave(nombreCrudo);
    const sufijo = clave.replace("arbitro:", "");
    const claveAgrupacion = sufijo.startsWith("_sinid_") ? nombreCrudo : sufijo;
    const nombreMostrar = esIdValido(sufijo) ? MAPEO_ARBITROS[sufijo][0] : nombreCrudo;

    const statsHome = (partido.statistics || [])[0] ? partido.statistics[0].statistics : null;
    const statsAway = (partido.statistics || [])[1] ? partido.statistics[1].statistics : null;

    const amarillasHome = valorEstadistica(statsHome, "Yellow Cards") || 0;
    const amarillasAway = valorEstadistica(statsAway, "Yellow Cards") || 0;
    const rojasHome = valorEstadistica(statsHome, "Red Cards") || 0;
    const rojasAway = valorEstadistica(statsAway, "Red Cards") || 0;
    const totalTarjetas = amarillasHome + amarillasAway + rojasHome + rojasAway;
    if (!tarjetasPorArbitro[claveAgrupacion]) tarjetasPorArbitro[claveAgrupacion] = { nombre: nombreMostrar, total: 0, partidos: 0 };
    tarjetasPorArbitro[claveAgrupacion].total += totalTarjetas;
    tarjetasPorArbitro[claveAgrupacion].partidos += 1;

    const faltasHome = valorEstadistica(statsHome, "Fouls") || 0;
    const faltasAway = valorEstadistica(statsAway, "Fouls") || 0;
    const totalFaltas = faltasHome + faltasAway;
    if (!faltasPorArbitro[claveAgrupacion]) faltasPorArbitro[claveAgrupacion] = { nombre: nombreMostrar, total: 0, partidos: 0 };
    faltasPorArbitro[claveAgrupacion].total += totalFaltas;
    faltasPorArbitro[claveAgrupacion].partidos += 1;
  });

  function arbitroConMasDeAlgo(porArbitro) {
    let destacado = null, mejorPromedio = -1;
    Object.values(porArbitro).forEach(datos => {
      if (datos.partidos < 3) return; // muestra minima para que el promedio no sea ruido
      const promedio = datos.total / datos.partidos;
      if (promedio > mejorPromedio) {
        mejorPromedio = promedio;
        destacado = { nombre: datos.nombre, promedio: Math.round(promedio * 10) / 10, partidos: datos.partidos };
      }
    });
    return destacado;
  }
  const arbitroDestacado = arbitroConMasDeAlgo(tarjetasPorArbitro);
  const arbitroMasFaltas = arbitroConMasDeAlgo(faltasPorArbitro);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ league, season, temporadaAnterior, temporadaSiguiente, goleadoresTop, jugadores, equipos, resultadosPorc, marcadoresFrecuentes, arbitroDestacado, arbitroMasFaltas })
  };
};
