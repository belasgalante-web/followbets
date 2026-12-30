// Dashboard de la pestaña Ranks para fútbol americano (NFL) — mockup aprobado en varias
// rondas (ver /areas/followbets-pendientes.md): recuadro principal = QB con mayor rating
// promedio (no goleador), 2do/3ero = misma estadística; columna Jugadores = top 8 en
// Yardas de recepción / Yardas de carrera / Sacks / Tackles; columna Equipos = top 15 en
// Puntos anotados por partido / Puntos permitidos por partido / Posesión por partido /
// Yardas de penalidad por partido; se mantiene el gráfico "Ganador" (Local/Empate/Visitante);
// se sacan el árbol de "Resultado frecuente" y los recuadros de árbitro/faltas (no aplican).
//
// A diferencia del dashboard de fútbol (stats-dashboard.js), acá NO se pide nada en vivo a
// la API — todo sale de lo que ya tenemos guardado en el store "nfl-historico" (mismo
// bloqueador que describía el pendiente viejo, ya resuelto por nfl-backfill.js/nfl-ratings-
// avanzar.js): leemos el índice de la temporada (liga-temporada:{season}) y, para cada
// partido finalizado, el documento completo (partido:{gameId}, que ya trae estadísticas de
// equipo y de jugador fusionadas) — se agrega todo en memoria, sin releer nada dos veces.
//
// Nombres de campo de la API (possession con un solo "s" tal como la devuelve la API real,
// rating de pasador incluido, etc.) confirmados con datos reales por la ficha de partido NFL
// que ya existe en el frontend (nflAplanar/nflJugadoresPlanos/nflStat en index.html) — se
// portan las mismas rutas acá para no volver a adivinar nombres de campo.

const { getStore, connectLambda } = require("@netlify/blobs");
const { leerIds, leerIdsNcaa } = require("./lib/nfl-fuente");
const { fotoDeIdApp } = require("./lib/nfl-espn");
const { TEMPORADAS_OBJETIVO, STATUS_FINALIZADOS_AMERICANO, claveNflIndiceTemporada, claveNflPartido } = require("./lib/nfl-historico");

// ?liga=ncaa (29/12/2026): la misma portada con la base propia de NCAA ("ncaa-historico"), solo equipos de FBS y sus
// partidos. Son unos 900 por temporada: el resultado queda guardado en "ranks:{temporada}" y se recalcula cuando el
// índice suma partidos. El rating de la planilla universitaria no viene, así que se calcula con la fórmula de la NCAA
// sobre toda la temporada, para quienes tiraron al menos 15 pases por partido de su equipo.
const VERSION_RANKS_NCAA = 2, MIN_PASES_NCAA = 15;
async function enTandas(lista, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < lista.length) { const k = i++; out[k] = await fn(lista[k]); } })); return out; }

// Mínimo de partidos con pase para que el promedio de rating de un QB entre al ranking —
// sin esto, un QB con 1 pase en garbage time y un rating altísimo por azar taparía a los
// titulares de toda la temporada.
const MIN_PARTIDOS_RATING_QB = 3;
const TOP_JUGADORES = 8;
const TOP_EQUIPOS = 15;

// ---------- Mismo parseo de estadísticas de equipo que ya usa la ficha de partido NFL ----------
function nflAplanar(obj, prefijo, salida) {
  if (obj === null || obj === undefined) return;
  if (Array.isArray(obj)) {
    obj.forEach(it => {
      if (it && typeof it === "object" && (it.name !== undefined || it.type !== undefined) && "value" in it) {
        salida[(prefijo ? prefijo + "." : "") + String(it.name !== undefined ? it.name : it.type).toLowerCase().trim().replace(/\s+/g, "_")] = it.value;
      } else nflAplanar(it, prefijo, salida);
    });
    return;
  }
  if (typeof obj === "object") {
    Object.keys(obj).forEach(k => nflAplanar(obj[k], prefijo ? prefijo + "." + k.toLowerCase() : k.toLowerCase(), salida));
    return;
  }
  salida[prefijo] = obj;
}
function nflNum(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return isFinite(v) ? v : null;
  const x = parseFloat(String(v).replace(/,/g, ""));
  return isNaN(x) ? null : x;
}
function valorDeRutas(mapa, rutas) {
  for (const r of rutas) {
    const v = mapa[r];
    if (v !== null && v !== undefined && v !== "") return v;
  }
  return null;
}
// "MM:SS" de tiempo de posesión -> segundos.
function posesionASegundos(v) {
  if (v === null || v === undefined) return null;
  const m = String(v).trim().match(/^(\d+):(\d{2})$/);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  return nflNum(v);
}
// "5-45" (cantidad-yardas) de penalidades -> solo las yardas.
function penalidadYardas(v) {
  if (v === null || v === undefined) return null;
  const m = String(v).trim().match(/^(\d+)\s*[-\/]\s*(\d+)$/);
  if (m) return Number(m[2]);
  return nflNum(v);
}

// ---------- Mismo parseo de estadísticas de jugador que ya usa la ficha de partido NFL ----------
function nflJugadoresPlanos(playersResp) {
  const mapa = new Map();
  (playersResp || []).forEach(eq => {
    if (!eq || !eq.team) return;
    (eq.groups || []).forEach(gr => {
      const gnombre = String(gr.name || "").toLowerCase().trim();
      (gr.players || []).forEach(pl => {
        if (!pl || !pl.player) return;
        const key = eq.team.id + ":" + pl.player.id;
        if (!mapa.has(key)) mapa.set(key, { player: pl.player, team: eq.team, grupos: {} });
        const stats = mapa.get(key).grupos[gnombre] = mapa.get(key).grupos[gnombre] || {};
        (pl.statistics || []).forEach(st => { if (st && st.name !== undefined) stats[String(st.name).toLowerCase().trim()] = st.value; });
      });
    });
  });
  return [...mapa.values()];
}
function nflStat(j, grupos, alias) {
  for (const g of grupos) {
    const st = j.grupos[g];
    if (!st) continue;
    for (const a of alias) { if (a in st) { const x = nflNum(st[a]); if (x !== null) return x; } }
  }
  return null;
}
const G_PASE = ["passing"], G_TERR = ["rushing"], G_REC = ["receiving"], G_DEF = ["defensive", "defense"];

exports.handler = async function (event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const ncaa = p.liga === "ncaa";
  const store = getStore(ncaa ? "ncaa-historico" : "nfl-historico");

  try {
    // Sin ?season=, usamos la temporada más reciente que YA tenga partidos finalizados
    // guardados — evita mostrar una portada vacía apenas arranca una temporada nueva antes
    // de que el backfill/scan la haya cargado.
    let season = p.season ? Number(p.season) : null;
    let indiceTemporada = null;
    if (season) {
      indiceTemporada = await store.get(claveNflIndiceTemporada(season), { type: "json" }).catch(() => null) || [];
    } else {
      for (let i = TEMPORADAS_OBJETIVO.length - 1; i >= 0; i--) {
        const s = TEMPORADAS_OBJETIVO[i];
        const idx = await store.get(claveNflIndiceTemporada(s), { type: "json" }).catch(() => null) || [];
        if (idx.length) { season = s; indiceTemporada = idx; break; }
      }
      if (!indiceTemporada) { season = TEMPORADAS_OBJETIVO[TEMPORADAS_OBJETIVO.length - 1]; indiceTemporada = []; }
    }

    if (!indiceTemporada.length) {
      return salida(200, { season, sinDatos: true });
    }

    let esFbs = () => true, tablas = null;
    if (ncaa) {
      const g = await store.get(`ranks:${season}`, { type: "json" }).catch(() => null);
      if (g && g.version === VERSION_RANKS_NCAA && g.n === indiceTemporada.length) return salida(200, g.salida, 1800);
      const ids = tablas = await leerIdsNcaa();
      esFbs = id => (ids.e[ids.eDeApi[id]] || [])[2] === "FBS";
    }
    // Los partidos viejos guardan fotos y escudos con la dirección de API-Sports: se cambian por los de ESPN.
    if (!ncaa) tablas = await leerIds().catch(() => null);
    const espnDeJugador = tablas ? Object.fromEntries(Object.entries(tablas.j).map(([espn, id]) => [id, espn])) : null;
    const foto = (id, actual) => !/api-sports/.test(actual || "") || !espnDeJugador || !espnDeJugador[id] ? actual : ncaa ? `https://a.espncdn.com/i/headshots/college-football/players/full/${espnDeJugador[id]}.png` : fotoDeIdApp(id, espnDeJugador);
    const escudo = (id, actual) => ncaa && tablas.eDeApi[id] ? `https://a.espncdn.com/i/teamlogos/ncaa/500-dark/${tablas.eDeApi[id]}.png` : actual;
    const aLeer = ncaa ? indiceTemporada.filter(e => /^FBS/.test(e.stage || "")) : indiceTemporada;
    const partidos = (await enTandas(aLeer, ncaa ? 80 : aLeer.length, e => store.get(claveNflPartido(e.gameId), { type: "json" }).catch(() => null)))
      .filter(pt => pt && pt.game && pt.game.status && STATUS_FINALIZADOS_AMERICANO.includes(pt.game.status.short)
        && pt.scores && pt.scores.home && pt.scores.away
        && pt.scores.home.total !== null && pt.scores.home.total !== undefined
        && pt.scores.away.total !== null && pt.scores.away.total !== undefined);

    // ---------- Equipos: puntos anotados/permitidos, posesión, yardas de penalidad ----------
    const equipoInfo = new Map(); // teamId -> {name, logo}
    const equipoAcum = new Map(); // teamId -> {puntosA, puntosP, partidos, posesionSuma, posesionN, penalSuma, penalN}
    function equipoDe(teamId, teamObj) {
      if (teamObj && !equipoInfo.has(teamId)) equipoInfo.set(teamId, { name: teamObj.name || null, logo: teamObj.logo || null });
      if (!equipoAcum.has(teamId)) equipoAcum.set(teamId, { puntosA: 0, puntosP: 0, partidos: 0, posesionSuma: 0, posesionN: 0, penalSuma: 0, penalN: 0 });
      return equipoAcum.get(teamId);
    }
    function statsEquipoDe(lista, teamId) {
      const entrada = (lista || []).find(x => x.team && x.team.id === teamId);
      const mapa = {};
      if (entrada) nflAplanar(entrada.statistics, "", mapa);
      return mapa;
    }

    // ---------- Local/Empate/Visitante ----------
    let victoriasLocal = 0, empates = 0, victoriasVisita = 0;

    // ---------- Jugadores: recepción/corrida/sacks/tackles (temporada), rating promedio QB ----------
    const jugAcum = new Map(); // playerId -> {nombre, imagen, teamId, recepcion, corrida, sacks, tackles, ratingSuma, ratingN}
    function jugadorDe(playerId, nombre, imagen, teamId) {
      if (!jugAcum.has(playerId)) jugAcum.set(playerId, { nombre, imagen, teamId, recepcion: 0, corrida: 0, sacks: 0, tackles: 0, ratingSuma: 0, ratingN: 0, pase: [0, 0, 0, 0, 0] });
      const j = jugAcum.get(playerId);
      j.teamId = teamId; // se queda con el último equipo visto
      if (imagen) j.imagen = imagen;
      return j;
    }

    partidos.forEach(pt => {
      const homeId = pt.teams.home && pt.teams.home.id, awayId = pt.teams.away && pt.teams.away.id;
      if (!homeId || !awayId) return;
      const puntosHome = pt.scores.home.total, puntosAway = pt.scores.away.total;

      if (puntosHome > puntosAway) victoriasLocal++; else if (puntosHome < puntosAway) victoriasVisita++; else empates++;

      const eqH = equipoDe(homeId, pt.teams.home), eqA = equipoDe(awayId, pt.teams.away);
      eqH.puntosA += puntosHome; eqH.puntosP += puntosAway; eqH.partidos++;
      eqA.puntosA += puntosAway; eqA.puntosP += puntosHome; eqA.partidos++;

      const statsH = statsEquipoDe(pt.estadisticasEquipos, homeId), statsA = statsEquipoDe(pt.estadisticasEquipos, awayId);
      [[eqH, statsH], [eqA, statsA]].forEach(([eq, st]) => {
        const pos = posesionASegundos(valorDeRutas(st, ["posession.total", "possession.total", "posession", "possession"]));
        if (pos !== null) { eq.posesionSuma += pos; eq.posesionN++; }
        const penal = penalidadYardas(valorDeRutas(st, ["penalties.total", "penalties"]));
        if (penal !== null) { eq.penalSuma += penal; eq.penalN++; }
      });

      const jugadoresPartido = nflJugadoresPlanos(pt.estadisticasJugadores);
      jugadoresPartido.forEach(j => {
        const playerId = j.player.id;
        const acc = jugadorDe(playerId, j.player.name, j.player.image, j.team.id);
        const rec = nflStat(j, G_REC, ["yards", "receiving yards", "yds"]);
        if (rec) acc.recepcion += rec;
        const corr = nflStat(j, G_TERR, ["yards", "rushing yards", "yds"]);
        if (corr) acc.corrida += corr;
        const sacks = nflStat(j, G_DEF, ["sacks", "sack"]);
        if (sacks) acc.sacks += sacks;
        const tackles = nflStat(j, G_DEF, ["total tackles", "tackles", "total", "combined tackles"]);
        if (tackles) acc.tackles += tackles;
        const pase = ncaa && j.grupos.passing;
        if (pase) {
          const [comp, intentos] = String(pase["comp att"] || "").split(/[\/-]/).map(Number);
          [comp, intentos, pase.yards, pase["passing touch downs"], pase.interceptions].forEach((x, i) => { acc.pase[i] += nflNum(x) || 0; });
        }
        const rating = nflStat(j, G_PASE, ["rating"]);
        if (rating !== null) { acc.ratingSuma += rating; acc.ratingN++; }
      });
    });

    function equipoOut(teamId, valor) {
      const info = equipoInfo.get(teamId) || {};
      return { teamId, valor, equipo: { id: teamId, name: info.name, logo: escudo(teamId, info.logo) } };
    }
    function jugadorOut(playerId, j, valor) {
      const info = equipoInfo.get(j.teamId) || {};
      return { playerId, nombre: j.nombre, imagen: foto(playerId, j.imagen), valor, equipo: { id: j.teamId, name: info.name, logo: escudo(j.teamId, info.logo) } };
    }

    const equiposArr = [...equipoAcum.entries()].filter(([id]) => esFbs(id));
    const topEquipos = (calc, decimales) => {
      const conValor = equiposArr.map(([teamId, e]) => ({ teamId, valor: calc(e) })).filter(x => x.valor !== null);
      conValor.sort((a, b) => b.valor - a.valor);
      return conValor.slice(0, TOP_EQUIPOS).map(x => equipoOut(x.teamId, decimales ? Math.round(x.valor * 10) / 10 : Math.round(x.valor)));
    };

    const equipos = {
      puntosAnotados: topEquipos(e => e.partidos ? e.puntosA / e.partidos : null, true),
      puntosPermitidos: topEquipos(e => e.partidos ? e.puntosP / e.partidos : null, true),
      posesionSeg: topEquipos(e => e.posesionN ? e.posesionSuma / e.posesionN : null, false),
      yardasPenalidad: topEquipos(e => e.penalN ? e.penalSuma / e.penalN : null, true)
    };

    const jugArr = [...jugAcum.entries()].filter(([, j]) => esFbs(j.teamId));
    const topJugadores = (campo) => {
      const conValor = jugArr.map(([playerId, j]) => ({ playerId, j, valor: j[campo] })).filter(x => x.valor > 0);
      conValor.sort((a, b) => b.valor - a.valor);
      return conValor.slice(0, TOP_JUGADORES).map(x => jugadorOut(x.playerId, x.j, Math.round(x.valor * 10) / 10));
    };
    const jugadores = {
      recepcion: topJugadores("recepcion"),
      corrida: topJugadores("corrida"),
      sacks: topJugadores("sacks"),
      tackles: topJugadores("tackles")
    };

    const qbConMuestra = ncaa ? jugArr
      .filter(([, j]) => j.pase[1] > 0 && j.pase[1] >= MIN_PASES_NCAA * equipoAcum.get(j.teamId).partidos)
      .map(([playerId, j]) => { const [c, a, y, td, i] = j.pase; return { playerId, j, rating: Math.round((8.4 * y + 330 * td + 100 * c - 200 * i) / a * 10) / 10 }; }) : jugArr
      .filter(([, j]) => j.ratingN >= MIN_PARTIDOS_RATING_QB)
      .map(([playerId, j]) => ({ playerId, j, rating: Math.round((j.ratingSuma / j.ratingN) * 10) / 10, partidos: j.ratingN }));
    qbConMuestra.sort((a, b) => b.rating - a.rating);
    const qbTop3 = qbConMuestra.slice(0, 3).map(x => ({ ...jugadorOut(x.playerId, x.j, x.rating), partidos: x.partidos }));

    const totalConResultado = victoriasLocal + empates + victoriasVisita;
    const ganador = totalConResultado > 0 ? {
      local: Math.round((victoriasLocal / totalConResultado) * 100),
      empate: Math.round((empates / totalConResultado) * 100),
      visitante: Math.round((victoriasVisita / totalConResultado) * 100),
      partidos: totalConResultado
    } : null;

    const cuerpo = { season, sinDatos: false, qbTop3, jugadores, equipos, ganador, partidosConsiderados: partidos.length };
    // Si algún partido no se pudo leer, se muestra igual pero no se guarda.
    if (ncaa && partidos.length === aLeer.length) await store.setJSON(`ranks:${season}`, { version: VERSION_RANKS_NCAA, n: indiceTemporada.length, salida: cuerpo }).catch(() => {});
    return salida(200, cuerpo, ncaa ? 1800 : 0);
  } catch (err) {
    return salida(502, { error: "Falló el dashboard de Ranks NFL.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
  }
};

function salida(statusCode, bodyObj, segundos) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", ...(segundos ? { "Cache-Control": "public, max-age=0, must-revalidate", "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`, "Netlify-Vary": "query=liga|season" } : { "Cache-Control": "no-store" }) }, body: JSON.stringify(bodyObj) };
}
