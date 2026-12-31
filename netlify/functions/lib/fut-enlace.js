// Enlace API-Football ↔ ESPN para jugadores de fútbol (tanda 1 de la migración, 31/12/2026).
// La app sigue hablando con ids de la API (partido, equipo, liga); los jugadores salen de ESPN.
// Acá: emparejar partidos de los dos lados (por hora de inicio ±15' y nombres de equipos, o por equipos ya enlazados)
// y convertir los jugadores de ESPN a la forma de `players` de API-Football, para tocar lo menos posible las pantallas.

// Ids de jugador en la app: 3.000.000.000 + id de ESPN (nunca chocan con los de la API, que son chicos).
const OFFSET_JUGADOR = 3e9;
const idApp = espnId => OFFSET_JUGADOR + Number(espnId);
const idEspn = appId => Number(appId) >= OFFSET_JUGADOR ? Number(appId) - OFFSET_JUGADOR : null;

function norm(s) {
  return String(s || "").replace(/æ/gi, "ae").replace(/ø/gi, "o").replace(/ß/g, "ss").replace(/đ/gi, "d").replace(/ł/gi, "l").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\b(fc|cf|sc|ac|cd|ca|club|de|the|afc|sd|ud|fk|sk|if|bk|cs|w)\b/g, " ").replace(/[^a-z0-9]/g, "");
}
// Parecido entre dos nombres (0..1): contenido uno en otro = 1; si no, bigramas en común.
function parecido(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 1;
  const bi = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const A = bi(a), B = bi(b); let c = 0;
  for (const [k, n] of A) c += Math.min(n, B.get(k) || 0);
  return (2 * c) / Math.max(1, a.length + b.length - 2);
}

// api: [{id, t (segundos), lg, h, hn, a, an}]   espn: [{id, liga, t, h, hn, a, an}]   equipos: {espnId: apiId}
// Devuelve { enlaces:[{api, espn, liga, fecha}], equipos:[{espn, api, nombre}], ligas:[{api, slug}] }
function emparejar(api, espn, equipos = {}) {
  const porT = new Map();
  espn.forEach(e => { const k = Math.floor(e.t / 600); if (!porT.has(k)) porT.set(k, []); porT.get(k).push(e); });
  const usados = new Set(), out = { enlaces: [], equipos: [], ligas: [] }, ligasVistas = new Set();
  for (const a of api) {
    let mejor = null, pm = 0;
    const k = Math.floor(a.t / 600);
    for (const kk of [k - 1, k, k + 1]) for (const e of porT.get(kk) || []) {
      if (usados.has(e.id) || Math.abs(e.t - a.t) > 900) continue;
      const sh = Number(equipos[e.h]) === Number(a.h) ? 1 : parecido(a.hn, e.hn);
      const sa = Number(equipos[e.a]) === Number(a.a) ? 1 : parecido(a.an, e.an);
      // Un equipo seguro (mismo nombre o ya enlazado) y la misma hora (±5') alcanzan: "Wolves" / "Wolverhampton
      // Wanderers", "FC Copenhagen" / "F.C. København" no se parecen por letras.
      const s = sh + sa >= 1.4 ? sh + sa : (Math.max(sh, sa) >= 1 && Math.abs(e.t - a.t) <= 300 ? 1.4 : 0);
      if (s > pm) { pm = s; mejor = e; }
    }
    if (!mejor || pm < 1.4) continue;
    usados.add(mejor.id);
    out.enlaces.push({ api: a.id, espn: Number(mejor.id), liga: mejor.liga, fecha: new Date(mejor.t * 1000).toISOString() });
    out.equipos.push({ espn: Number(mejor.h), api: a.h, nombre: mejor.hn }, { espn: Number(mejor.a), api: a.a, nombre: mejor.an });
    const kl = `${a.lg}|${mejor.liga}`;
    if (a.lg && !ligasVistas.has(kl)) { ligasVistas.add(kl); out.ligas.push({ api: a.lg, slug: mejor.liga }); }
  }
  return out;
}

// Fixture de API-Football → forma corta para emparejar.
const apiCorto = f => ({ id: f.fixture.id, t: f.fixture.timestamp, lg: f.league && f.league.id,
  h: f.teams.home.id, hn: f.teams.home.name, a: f.teams.away.id, an: f.teams.away.name });
// Evento del scoreboard de ESPN → forma corta.
function espnCorto(e, liga) {
  const c = (e.competitions || [])[0] || {};
  const h = (c.competitors || []).find(x => x.homeAway === "home"), a = (c.competitors || []).find(x => x.homeAway === "away");
  if (!h || !a) return null;
  return { id: Number(e.id), liga, t: Math.floor(new Date(e.date).getTime() / 1000),
    h: Number(h.team.id), hn: h.team.displayName, a: Number(a.team.id), an: a.team.displayName,
    estado: c.status && c.status.type && c.status.type.name, terminado: !!(c.status && c.status.type && c.status.type.completed) };
}
// Fila de fut_partido (fut_partidos_rango) → forma corta.
const baseCorto = p => ({ id: Number(p.id), liga: p.liga, t: Math.floor(new Date(p.fecha).getTime() / 1000),
  h: p.local_id, hn: p.local_nombre, a: p.visita_id, an: p.visita_nombre });

// Puesto de ESPN (CD-L, AM-R, LB…) → letra de API-Football (G, D, M, F).
function letraPuesto(pos) {
  const p = String(pos || "").toUpperCase();
  if (!p || p === "SUB") return null;
  if (p === "G" || p === "GK") return "G";
  if (/^(CD|LB|RB|SW|D|LWB|RWB|CB)/.test(p)) return "D";
  if (/^(F|CF|LF|RF|RCF|LCF|ST|LW|RW)/.test(p)) return "F";
  return "M";
}

// Filas de jugador (formato fut_jp / convertirSummary) → `players` de API-Football, agrupado por equipo.
// equipos: {espnId: apiId}. info: {localId, visitaId (de la API), localNombre, visitaNombre, terminado, minutoActual}
function aPlayersApi(filas, equipos, info = {}) {
  const grupos = new Map();
  for (const j of filas || []) {
    const espnEq = Number(j.equipo_id);
    // Si se conoce el partido de la API, local y visitante salen de ahí (seguro); si no, del mapa de equipos.
    let apiEq = info.localId != null ? Number(j.local ? info.localId : info.visitaId) : (equipos[espnEq] != null ? Number(equipos[espnEq]) : null);
    const key = apiEq != null ? apiEq : `e${espnEq}`;
    if (!grupos.has(key)) grupos.set(key, { team: { id: apiEq, name: j.local ? info.localNombre : info.visitaNombre,
      logo: (j.local ? info.localLogo : info.visitaLogo) || null, espnId: espnEq }, players: [] });
    const fin = j.salio != null ? j.salio : (info.terminado === false && info.minutoActual ? info.minutoActual : 90);
    const ini = j.titular ? 0 : (j.entro != null ? j.entro : null);
    const minutos = ini == null ? null : Math.max(0, fin - ini);
    const pos = letraPuesto(j.posicion) || letraPuesto(j.pos_hab || j.posicion_habitual);
    const v = x => (x == null ? null : Number(x));
    grupos.get(key).players.push({
      player: { id: idApp(j.jugador_id), name: j.nombre || null, photo: j.foto || null, espnId: Number(j.jugador_id) },
      statistics: [{
        games: { minutes: minutos, number: null, position: pos, rating: null, captain: false, substitute: !j.titular },
        offsides: v(j.off),
        shots: { total: v(j.t), on: v(j.ta) },
        goals: { total: v(j.g), conceded: pos === "G" ? v(j.gr) : null, assists: v(j.a), saves: pos === "G" ? v(j.ataj) : null },
        passes: { total: null, key: null, accuracy: null },
        tackles: { total: null, blocks: null, interceptions: null },
        duels: { total: null, won: null }, dribbles: { attempts: null, success: null, past: null },
        fouls: { drawn: v(j.fr), committed: v(j.fc) },
        cards: { yellow: v(j.am), red: v(j.ro) },
        penalty: { won: null, commited: null, scored: null, missed: null, saved: null },
        // Datos propios de ESPN que la API no da así: entrada/salida y a quién reemplazó.
        espn: { entro: j.entro, salio: j.salio, reemplaza: j.reemplaza != null ? idApp(j.reemplaza) : null, puesto: j.posicion }
      }]
    });
  }
  // Cambios ya armados con ESPN (sale → entra), con los ids de la app: los usa la regla de sustitución.
  for (const g of grupos.values()) {
    g.cambios = g.players.map(p => p.statistics[0].espn).map((e, i) => e.reemplaza != null ? { sale: String(e.reemplaza), entra: String(g.players[i].player.id) } : null).filter(Boolean);
  }
  // Local primero.
  return [...grupos.values()].sort((x, y) => (x.team.id === Number(info.localId) ? -1 : y.team.id === Number(info.localId) ? 1 : 0));
}

module.exports = { OFFSET_JUGADOR, idApp, idEspn, norm, parecido, emparejar, apiCorto, espnCorto, baseCorto, letraPuesto, aPlayersApi };
