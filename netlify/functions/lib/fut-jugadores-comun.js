// Base propia de estadísticas de JUGADORES de fútbol (pedido de Daniel, 31/12/2026).
// Fuente: ESPN (gratis, no oficial). API-Football no le cuenta al jugador los tiros bloqueados; ESPN sí,
// y la suma de sus jugadores coincide con el total del equipo. Se guardan en Supabase (proyecto
// followbets-datos, tablas fut_*), desde el 1/1/2025, solo en las competiciones donde ESPN trae
// estadísticas por jugador (LIGAS_FUT, relevadas el 31/12/2026 abriendo partidos reales de cada una).
// Lo usan fut-jugadores-background (carga) y, más adelante, las pantallas de jugadores.

const SUPABASE = "https://ruavohbwvrcxhqpdalmw.supabase.co";
const SUPABASE_PUBLICABLE = "sb_publishable_zVqglmwbE7dA-eYQIICNkA_ADXyjJGf";
const ESPN_SITE = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const ESPN_CORE = "https://sports.core.api.espn.com/v2/sports/soccer/leagues";
const DESDE = "2025-01-01";

// Competiciones con estadísticas por jugador en ESPN (151 completas + 3 a medias). Relevado el 31/12/2026.
const LIGAS_FUT = [
  // Argentina y Sudamérica
  "arg.1", "arg.copa", "arg.supercopa", "arg.supercopa.internacional",
  "conmebol.libertadores", "conmebol.sudamericana", "conmebol.recopa", "fifa.worldq.conmebol", "conmebol.america", "conmebol.america.femenina",
  "bra.1", "bra.2", "bra.copa_do_brazil", "bra.camp.paulista",
  "chi.1", "chi.copa_chi", "col.1", "col.superliga", "per.1", "par.1", "ecu.1", "bol.1",
  // Inglaterra
  "eng.1", "eng.2", "eng.3", "eng.4", "eng.fa", "eng.league_cup", "eng.trophy", "eng.charity", "eng.w.1", "eng.w.fa", "eng.w.promotion.relegation",
  // España, Italia, Alemania, Francia
  "esp.1", "esp.2", "esp.copa_del_rey", "esp.super_cup", "esp.w.1", "esp.joan_gamper",
  "ita.1", "ita.2", "ita.coppa_italia", "ita.super_cup",
  "ger.1", "ger.2", "ger.dfb_pokal", "ger.super_cup", "ger.playoff.relegation", "ger.2.promotion.relegation",
  "fra.1", "fra.2", "fra.super_cup", "fra.w.1", "fra.1.promotion.relegation",
  // Resto de Europa
  "por.1", "por.1.promotion.relegation", "ned.1", "ned.2", "ned.cup", "ned.supercup", "ned.playoff.relegation",
  "bel.1", "bel.promotion.relegation", "sco.1", "sco.2", "sco.cis", "sco.tennents", "sco.challenge",
  "sco.1.promotion.relegation", "sco.2.promotion.relegation", "tur.1", "gre.1", "den.1", "swe.1", "swe.1.promotion.relegation",
  "nor.1", "nor.1.promotion.relegation", "rus.1",
  // UEFA y selecciones de Europa
  "uefa.champions", "uefa.europa", "uefa.europa.conf", "uefa.super_cup", "uefa.nations", "fifa.worldq.uefa",
  "uefa.champions_qual", "uefa.europa_qual", "uefa.euro", "uefa.euro_u21", "uefa.euro.u19", "uefa.wchampions", "uefa.weuro",
  "fifa.wworldq.uefa", "fifa.wcq.ply", "fifa.wwcq.ply",
  // Norte y Centroamérica
  "usa.1", "concacaf.leagues.cup", "usa.open", "usa.usl.1", "usa.usl.l1", "usa.usl.l1.cup", "usa.nwsl", "usa.nwsl.cup", "usa.w.usl.1",
  "mex.1", "mex.campeon", "mex.w.1", "concacaf.champions", "concacaf.nations.league", "concacaf.gold", "concacaf.w.gold",
  "concacaf.central.american.cup", "campeones.cup", "concacaf.womens.championship", "concacaf.w.champions_cup",
  // Asia, Oceanía y África
  "ksa.1", "ksa.kings.cup", "jpn.1", "chn.1", "ind.1", "aus.1", "aus.w.1", "rsa.1",
  "afc.champions", "afc.cup", "aff.championship", "afc.w.asian.cup",
  "caf.champions", "caf.confed", "caf.nations", "caf.nations_qual", "caf.w.nations",
  // FIFA y amistosos de pretemporada
  "fifa.world", "fifa.cwc", "fifa.intercontinental_cup", "fifa.world.u20", "fifa.world.u17", "fifa.wworld.u17",
  "fifa.olympics", "fifa.w.olympics", "fifa.w.champions_cup", "global.u20.intercontinental_cup",
  "friendly.emirates_cup", "global.pinatar_cup", "fifa.shebelieves", "jpn.world_challenge",
  // A medias (algunos partidos sí y otros no): se guarda cada partido marcado completo o no
  "fifa.friendly"
];

async function pedirEspn(url, intentos = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`ESPN ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= intentos - 1) throw e;
      await new Promise(res => setTimeout(res, 700 * (i + 1)));
    }
  }
}

async function rpc(funcion, parametros) {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/${funcion}`, {
    method: "POST", signal: AbortSignal.timeout(30000),
    headers: { apikey: SUPABASE_PUBLICABLE, "Content-Type": "application/json" },
    body: JSON.stringify(parametros)
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Supabase ${funcion} ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

// "45'" → 45, "90'+3'" → 93
function minuto(txt) {
  const m = String(txt || "").match(/(\d+)'?(?:\s*\+\s*(\d+))?/);
  return m ? Number(m[1]) + Number(m[2] || 0) : null;
}

const STATS = { g: "totalGoals", a: "goalAssists", t: "totalShots", ta: "shotsOnTarget", fc: "foulsCommitted", fr: "foulsSuffered",
  am: "yellowCards", ro: "redCards", off: "offsides", ataj: "saves", gr: "goalsConceded" };

// Convierte el summary de ESPN en { partido, jugadores } con la forma que guarda fut_guardar.
function convertirSummary(sum, liga) {
  const comp = ((sum && sum.header && sum.header.competitions) || [])[0];
  if (!comp) return null;
  const st = (comp.status && comp.status.type) || {};
  const h = (comp.competitors || []).find(c => c.homeAway === "home"), a = (comp.competitors || []).find(c => c.homeAway === "away");
  if (!h || !a) return null;
  const partido = {
    id: Number(sum.header.id || comp.id), liga, fecha: comp.date, temporada: sum.header.season && sum.header.season.year,
    local_id: Number(h.team.id), visita_id: Number(a.team.id), local_nombre: h.team.displayName, visita_nombre: a.team.displayName,
    goles_local: h.score != null ? Number(h.score) : null, goles_visita: a.score != null ? Number(a.score) : null,
    estado: st.name || null, terminado: !!st.completed
  };
  const jugadores = [];
  let tiros = 0, faltas = 0;
  for (const eq of sum.rosters || []) {
    const equipoId = Number(eq.team && eq.team.id);
    const esLocal = equipoId === partido.local_id;
    for (const p of eq.roster || []) {
      if (!p.athlete || !(p.starter || p.subbedIn)) continue;
      const s = {}; (p.stats || []).forEach(x => { s[x.name] = x.value; });
      const subs = (p.plays || []).filter(x => x.substitution).map(x => minuto(x.clock && x.clock.displayValue));
      const pos = p.position && p.position.abbreviation;
      const fila = {
        jugador_id: Number(p.athlete.id), nombre: p.athlete.displayName, equipo_id: equipoId,
        rival_id: esLocal ? partido.visita_id : partido.local_id, local: esLocal, titular: !!p.starter,
        entro: p.subbedIn ? (subs[0] ?? null) : null,
        salio: p.subbedOut ? (p.subbedIn ? (subs[1] ?? null) : (subs[0] ?? null)) : null,
        reemplaza: p.subbedIn && p.subbedInFor && p.subbedInFor.athlete ? Number(p.subbedInFor.athlete.id) : null,
        posicion: pos || null, posicion_habitual: pos && pos !== "SUB" ? pos : null
      };
      for (const [k, n] of Object.entries(STATS)) fila[k] = s[n] != null ? Math.round(Number(s[n])) : null;
      // ESPN a veces repite un jugador en el plantel del partido: se queda una sola fila (la primera) y se
      // completan los datos que le falten. Antes, el duplicado frenaba el guardado del partido entero.
      const previa = jugadores.find(x => x.jugador_id === fila.jugador_id);
      if (previa) { for (const k of Object.keys(STATS)) if (previa[k] == null && fila[k] != null) previa[k] = fila[k]; continue; }
      tiros += fila.t || 0; faltas += fila.fc || 0;
      jugadores.push(fila);
    }
  }
  // "completo" = trae tiros o faltas por jugador. Si no, ESPN solo cargó goles, tarjetas y cambios: esos ceros no son datos.
  partido.completo = jugadores.length > 0 && (tiros > 0 || faltas > 0);
  return { partido, jugadores };
}

module.exports = { SUPABASE, SUPABASE_PUBLICABLE, ESPN_SITE, ESPN_CORE, DESDE, LIGAS_FUT, pedirEspn, rpc, convertirSummary, minuto };
