// Diagnóstico puntual: un jugador aparece como titular en el partido (pestaña Formaciones)
// pero su ficha individual (que sale de action=stats-multi, /fixtures?ids=) lo muestra como
// "No jugó" en ESE partido. Este endpoint reproduce exactamente lo que ve la app (players[]
// de /fixtures?ids=) Y lo compara con /fixtures/lineups (la fuente de la pestaña Formaciones)
// para confirmar si es un problema de ID duplicado en la API (mismo jugador con dos IDs
// distintos según el endpoint) o si directamente la API no tiene sus stats para ese partido.
//
// Uso: ?equipo1=Racing&equipo2=Boca&jugador=Blanco[&fecha=2026-09-27]
//   (fecha opcional, formato YYYY-MM-DD, para desambiguar si hay varios cruces entre los dos)

const BASE_URL = "https://v3.football.api-sports.io";

async function llamar(path, headers) {
  try {
    const resp = await fetch(`${BASE_URL}${path}`, { headers });
    return await resp.json();
  } catch (e) {
    return { error: e.message };
  }
}

function normalizar(s) {
  return (s || "")
    .toString()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().trim();
}

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};

  if (!p.equipo1 || !p.equipo2 || !p.jugador) {
    return responder(400, { error: "Pasá equipo1=Nombre&equipo2=Nombre&jugador=Apellido (y opcionalmente fecha=YYYY-MM-DD)." });
  }

  // 1) Buscar el equipo1 para sacar su ID.
  const busquedaEquipo = await llamar(`/teams?search=${encodeURIComponent(p.equipo1)}`, headers);
  const equipo1 = (busquedaEquipo.response || [])[0];
  if (!equipo1) return responder(200, { error: "no_encontre_equipo1", detalle: busquedaEquipo });
  const team1Id = equipo1.team.id;

  // 2) Traer sus últimos fixtures y quedarnos con el que cruza contra equipo2 (y la fecha, si la dieron).
  const ultimosFixtures = await llamar(`/fixtures?team=${team1Id}&last=20`, headers);
  const e2Norm = normalizar(p.equipo2);
  let candidatos = (ultimosFixtures.response || []).filter(f => {
    const home = normalizar(f.teams.home.name), away = normalizar(f.teams.away.name);
    return home.includes(e2Norm) || away.includes(e2Norm) || e2Norm.includes(home) || e2Norm.includes(away);
  });
  if (p.fecha) candidatos = candidatos.filter(f => f.fixture.date.slice(0, 10) === p.fecha);
  if (!candidatos.length) {
    return responder(200, {
      error: "no_encontre_el_cruce",
      equipo1_resuelto: equipo1.team.name,
      ultimos_fixtures_equipo1: (ultimosFixtures.response || []).map(f => ({ id: f.fixture.id, fecha: f.fixture.date.slice(0, 10), partido: `${f.teams.home.name} vs ${f.teams.away.name}` }))
    });
  }
  const fixtureId = candidatos[0].fixture.id;

  // 3) Traer en paralelo: lineups (fuente de "Formaciones"), y /fixtures?ids= (lo que usa
  // realmente la ficha del jugador vía action=stats-multi de football.js).
  const [lineups, viaAppStatsMulti] = await Promise.all([
    llamar(`/fixtures/lineups?fixture=${fixtureId}`, headers),
    llamar(`/fixtures?ids=${fixtureId}`, headers)
  ]);

  const jugNorm = normalizar(p.jugador);

  // 4) Buscar al jugador en las lineups (ambos equipos, titulares + suplentes).
  let enLineup = null, equipoEnLineup = null;
  (lineups.response || []).forEach(lado => {
    (lado.startXI || []).concat(lado.substitutes || []).forEach(entry => {
      if (entry.player && normalizar(entry.player.name).includes(jugNorm)) {
        enLineup = entry.player;
        equipoEnLineup = lado.team;
      }
    });
  });

  // 5) Buscar al jugador dentro de item.players (mismo shape que arma stats-multi en football.js).
  const item = (viaAppStatsMulti.response || [])[0] || null;
  let enStatsMulti = null, equipoEnStats = null;
  if (item) {
    (item.players || []).forEach(bloqueEquipo => {
      (bloqueEquipo.players || []).forEach(pj => {
        if (pj.player && normalizar(pj.player.name).includes(jugNorm)) {
          enStatsMulti = pj;
          equipoEnStats = bloqueEquipo.team;
        }
      });
    });
  }

  // El propio ítem que devuelve /fixtures?ids= (lo que usa stats-multi) puede traer las
  // lineups anidadas, igual que /fixtures?id= (single) ya las trae para match-detail — si es
  // así, la app podría usarlas como respaldo cuando falten las stats del jugador, en vez de
  // mostrar "No jugó".
  let enLineupDeStatsMulti = null;
  if (item && Array.isArray(item.lineups) && item.lineups.length) {
    item.lineups.forEach(lado => {
      (lado.startXI || []).concat(lado.substitutes || []).forEach(entry => {
        if (entry.player && normalizar(entry.player.name).includes(jugNorm)) enLineupDeStatsMulti = entry.player;
      });
    });
  }

  return responder(200, {
    fixtureId,
    partido: candidatos[0] ? `${candidatos[0].teams.home.name} ${candidatos[0].goals.home}-${candidatos[0].goals.away} ${candidatos[0].teams.away.name} (${candidatos[0].fixture.date.slice(0, 10)})` : null,
    encontrado_en_lineups: enLineup ? { id: enLineup.id, nombre: enLineup.name, numero: enLineup.number, posicion: enLineup.pos, equipo: equipoEnLineup ? equipoEnLineup.name : null } : "NO estaba en ninguna lineup (ni titular ni suplente) — raro si vos lo viste como titular",
    item_trae_lineups_anidadas: item ? (Array.isArray(item.lineups) && item.lineups.length > 0) : "no_hay_item",
    encontrado_en_lineups_anidadas_de_fixtures_ids: enLineupDeStatsMulti,
    encontrado_en_stats_multi_ids: enStatsMulti ? {
      id: enStatsMulti.player.id,
      nombre: enStatsMulti.player.name,
      minutos: enStatsMulti.statistics && enStatsMulti.statistics[0] ? enStatsMulti.statistics[0].games.minutes : null,
      equipo: equipoEnStats ? equipoEnStats.name : null
    } : "NO aparece en /fixtures?ids= (players[]) — esto es lo que hace que la app muestre 'No jugó'",
    diagnostico: (enLineup && enStatsMulti && String(enLineup.id) !== String(enStatsMulti.player.id))
      ? `ID DISTINTO entre lineup (${enLineup.id}) y stats (${enStatsMulti.player.id}) — es el mismo jugador pero la API lo tiene duplicado con dos IDs. Por eso la ficha no lo encuentra: busca por el ID de las stats, no por nombre.`
      : (enLineup && !enStatsMulti)
      ? "La API directamente no tiene estadísticas de este jugador para este partido puntual (bug/demora de datos de la API, no del código de la app)."
      : (enLineup && enStatsMulti)
      ? "Mismo ID en ambos lados — si igual mostraba 'No jugó', el problema está en cómo la app cruza los datos, no en la API."
      : "No se pudo determinar — revisar los datos crudos de abajo."
  });
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(bodyObj, null, 2) };
}
