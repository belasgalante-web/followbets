// Líneas bankers de NBA y NCAA básquet (partido, equipo y jugador) y de jugadores de fútbol y NFL (24/12/2026).
// Se arma aparte de las de equipo de fútbol/NFL (seguras-generar.js) en la función de fondo
// bankers-extra-background.js, y seguras.js junta las dos cosas para la app.
//
// Criterio: de los últimos 10 partidos se prueba la línea que se superó 8, 9 y 10 veces y queda la
// MÁS ALTA que históricamente se cumplió el 80% o más (simulación hacia atrás). "8 de 10" solo no
// alcanza: en puntos de jugador de NBA se cumple el 69%.
//   NBA equipo/total: últimos 10 en la misma condición (local/visitante). Jugadores: últimos 10 que
//   jugó (NBA, NFL) o en que fue titular (fútbol), en cualquier condición: acierta igual o más y
//   usa partidos más recientes.
//
// En fútbol los valores son chicos y la racha sola no alcanza (remates 10 de 10: 73%). Ahí los
// "casos parecidos" son la misma línea en jugadores con promedio parecido (de a 0,5), superada al
// menos 8 de 10. Así una de remates +0.5 distingue al que patea 1 por partido del que patea 4.
//
// NCAA básquet: solo partidos con un top 25 (o March Madness). Series de los últimos 10 de la misma
// temporada en cualquier condición, histórico propio (tabla ncaa_banker_hist, se rearma los lunes).
//
// Store "seguras": dia-extra:v{VERSION}:{fecha} (la lista; con la versión en la clave, una versión de
// prueba no pisa la lista de producción) · jug:futbol-espn:{liga} (desde el 31/12/2026, de la base de ESPN) y jug:nfl (planilla corta de
// cada jugador, se le suman solo los partidos nuevos) · bt:jug:futbol-espn y bt:jug:nfl:v{VERSION} (histórico; el de NFL lleva
// la versión porque desde la 4 también cuenta la etiqueta del rival y la versión de prueba comparte Blobs).
// El histórico de NBA está en Supabase (tabla nba_banker_hist, se rearma los lunes).

const { getStore } = require("@netlify/blobs");
const { LIGAS_OBJETIVO, claveFixture, claveIndiceLiga } = require("./partidos-comun");
const { claveNflPartido, claveNflIndiceTemporada, TEMPORADAS_OBJETIVO, ETAPAS_OBJETIVO, extraerLineasJugadores } = require("./nfl-historico");
const { partidosFutbolDelDia, partidosNflDelDia } = require("./seguras-generar");
const { pedirAmericano, leerIds } = require("./nfl-fuente");
const { fotoDeIdApp } = require("./nfl-espn");
const { wilson, etiquetaRival } = require("./seguras-comun");
const { LIGAS, ligaDe, partidoDeFicha, partidoDeLista, diaArgentina, sumarDias } = require("./nba-comun");
const FJ = require("./fut-jugadores-comun");
const FE = require("./fut-enlace");
const FD = require("./fut-datos-comun");

const VERSION = 5; // subirla rearma los días ya guardados (4: jugadores de NFL contra la defensa rival; 5: jugadores de fútbol de ESPN)
const SUPABASE = "https://ruavohbwvrcxhqpdalmw.supabase.co";
const SUPABASE_PUBLICABLE = "sb_publishable_zVqglmwbE7dA-eYQIICNkA_ADXyjJGf";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports";
const UMBRAL_ESPERADO = 0.8, MINIMO_CASOS = 100;

const n = v => { const x = parseFloat(v); return isNaN(x) ? 0 : x; };
// Mínimos: por debajo la línea es demasiado fácil y no se muestra. Los de jugador de NBA están
// repetidos en la función interno.nba_banker_hist_rearmar de Supabase.
const MERCADOS = {
  futbol: [
    // 31/12/2026: jugadores de fútbol desde ESPN (base propia, fut_planilla), que sí cuenta los tiros bloqueados:
    // vuelven los remates. ESPN no da entradas: ese mercado se sacó.
    { k: "jf_tiros", label: "remates", min: 0.5, v: s => n(s.shots && s.shots.total) },
    { k: "jf_arco", label: "remates al arco", min: 0.5, v: s => n(s.shots && s.shots.on) },
    { k: "jf_fcom", label: "faltas cometidas", min: 0.5, v: s => n(s.fouls && s.fouls.committed) },
    { k: "jf_frec", label: "faltas recibidas", min: 0.5, v: s => n(s.fouls && s.fouls.drawn) },
    { k: "jf_ataj", label: "atajadas", min: 1.5, v: s => n(s.goals && s.goals.saves) },
    { k: "jf_goles", label: "goles", min: 0.5, v: s => n(s.goals && s.goals.total) },
    { k: "jf_asist", label: "asistencias", min: 0.5, v: s => n(s.goals && s.goals.assists) },
    { k: "jf_amar", label: "tarjetas amarillas", min: 0.5, v: s => n(s.cards && s.cards.yellow) }
  ],
  nfl: [
    { k: "jn_pyds", label: "yardas de pase", min: 149.5, v: e => nfl(e, "pase", "yards") },
    { k: "jn_comp", label: "pases completos", min: 14.5, v: e => n(String(nflCrudo(e, "pase", "comp att") || "0").split("/")[0]) },
    { k: "jn_ptd", label: "TD de pase", min: 0.5, v: e => nfl(e, "pase", "passing touch downs") },
    { k: "jn_ryds", label: "yardas de carrera", min: 24.5, v: e => nfl(e, "corrida", "yards") },
    { k: "jn_acar", label: "acarreos", min: 7.5, v: e => nfl(e, "corrida", "total rushes") },
    { k: "jn_recyds", label: "yardas de recepción", min: 19.5, v: e => nfl(e, "recepcion", "yards") },
    { k: "jn_rec", label: "recepciones", min: 1.5, v: e => nfl(e, "recepcion", "total receptions") },
    { k: "jn_td", label: "TD anotados", min: 0.5, v: e => nfl(e, "corrida", "rushing touch downs") + nfl(e, "recepcion", "receiving touch downs") },
    { k: "jn_tack", label: "tackles", min: 3.5, v: e => nfl(e, "defensa", "tackles") },
    { k: "jn_sacks", label: "sacks", min: 0.5, v: e => nfl(e, "defensa", "sacks") }
  ],
  // Orden de las series que devuelve la función nba_bankers.
  nbaEquipo: [
    { k: "Points", label: "puntos", equipo: 102.5, total: 209.5 }, { k: "nba_reb", label: "rebotes", equipo: 37.5, total: 79.5 },
    { k: "nba_ast", label: "asistencias", equipo: 21.5, total: 45.5 }, { k: "nba_t3", label: "triples", equipo: 9.5, total: 21.5 },
    { k: "nba_rob", label: "robos", equipo: 5.5, total: 12.5 }, { k: "nba_tap", label: "tapas", equipo: 2.5, total: 6.5 }, { k: "nba_per", label: "pérdidas", equipo: 9.5, total: 21.5 }
  ],
  // NCAA básquet: mismos campos, mínimos más bajos (40 minutos y menos ritmo). Los de jugador están
  // repetidos en interno.ncaa_banker_hist_rearmar.
  ncaaEquipo: [
    { k: "Points", label: "puntos", equipo: 61.5, total: 129.5 }, { k: "nba_reb", label: "rebotes", equipo: 28.5, total: 61.5 },
    { k: "nba_ast", label: "asistencias", equipo: 9.5, total: 20.5 }, { k: "nba_t3", label: "triples", equipo: 4.5, total: 10.5 },
    { k: "nba_rob", label: "robos", equipo: 3.5, total: 9.5 }, { k: "nba_tap", label: "tapas", equipo: 1.5, total: 3.5 }, { k: "nba_per", label: "pérdidas", equipo: 8.5, total: 18.5 }
  ],
  ncaaJugador: [
    { k: "nba_pts", label: "puntos", min: 9.5 }, { k: "nba_reb", label: "rebotes", min: 3.5 }, { k: "nba_ast", label: "asistencias", min: 2.5 },
    { k: "nba_t3", label: "triples", min: 0.5 }, { k: "nba_pra", label: "pts + reb + ast", min: 14.5 }, { k: "nba_rob", label: "robos", min: 0.5 }, { k: "nba_tap", label: "tapas", min: 0.5 }
  ],
  nbaJugador: [
    { k: "nba_pts", label: "puntos", min: 12.5 }, { k: "nba_reb", label: "rebotes", min: 4.5 }, { k: "nba_ast", label: "asistencias", min: 3.5 },
    { k: "nba_t3", label: "triples", min: 1.5 }, { k: "nba_pra", label: "pts + reb + ast", min: 19.5 }, { k: "nba_rob", label: "robos", min: 0.5 }, { k: "nba_tap", label: "tapas", min: 0.5 }
  ]
};
const CAMPOS_NBA_JUG = { nba_pts: j => j.pts, nba_reb: j => j.reb, nba_ast: j => j.ast, nba_t3: j => j.t3 || 0, nba_pra: j => j.pts + j.reb + j.ast, nba_rob: j => j.rob, nba_tap: j => j.tap };

function nflCrudo(estadisticas, categoria, campo) {
  const lista = estadisticas && estadisticas[categoria];
  if (!Array.isArray(lista)) return null;
  const x = lista.find(s => String(s.name).toLowerCase() === campo);
  return x ? x.value : null;
}
function nfl(e, categoria, campo) { return n(nflCrudo(e, categoria, campo)); }

// ---------- Elección de la línea ----------
// valores: exactamente 10. esperado(racha) → [cumplidas, casos] o null.
function elegirLinea(valores, minimo, esperado, minCasos = MINIMO_CASOS) {
  const orden = valores.slice().sort((a, b) => b - a);
  for (const r of [8, 9, 10]) {
    const linea = orden[r - 1] - 0.5;
    if (linea < minimo) return null; // las siguientes son todavía más bajas
    const superadas = valores.filter(v => v > linea).length;
    const h = esperado(superadas, linea);
    if (h && h[1] >= minCasos && h[0] / h[1] >= UMBRAL_ESPERADO) return { linea, n: superadas, t: 10, esp: { ok: h[0], t: h[1] } };
  }
  return null;
}
const promedioParecido = valores => Math.min(Math.round(valores.reduce((a, b) => a + b, 0) / valores.length * 2) / 2, 8);
// casos(linea, promedio) → [cumplidas, casos]
function elegirLineaFutbol(valores, minimo, casos) {
  const orden = valores.slice().sort((a, b) => b - a), prom = promedioParecido(valores);
  for (let linea = orden[7] - 0.5; linea >= minimo; linea--) {
    const h = casos(linea, prom);
    if (h && h[1] >= MINIMO_CASOS && h[0] / h[1] >= UMBRAL_ESPERADO) return { linea, n: valores.filter(v => v > linea).length, t: 10, esp: { ok: h[0], t: h[1] } };
  }
  return null;
}
const redondear = x => Math.round(x * 1000) / 1000;
function candidatoJugador(lado, jugador, m, serie, esperado, elegir = elegirLinea) {
  const e = elegir(serie.map(x => x.v), m.min, esperado);
  if (!e) return null;
  return { equipo: lado, jugador, mercado: m.k, mercadoLabel: m.label, linea: e.linea, n: e.n, t: e.t, esp: e.esp, serie, rival: null, etiqueta: "sin", puntaje: redondear(wilson(e.n, e.t) - 0.03), resultado: null };
}

// ---------- Planilla corta por jugador ----------
// fila = [partidoId, ts, equipoId, rivalId, jugadorId, valor1, valor2, …] (en el orden de MERCADOS)
async function leerEnTandas(store, claves, tanda, hacer, vencio) {
  for (let i = 0; i < claves.length; i += tanda) {
    if (vencio()) return false;
    const lote = claves.slice(i, i + tanda);
    const docs = await Promise.all(lote.map(c => store.get(c.clave, { type: "json" }).catch(() => null)));
    lote.forEach((c, k) => { if (docs[k]) hacer(docs[k], c); });
  }
  return true;
}
function filasFutbol(doc) {
  const ts = Math.floor(new Date(doc.fixture.date).getTime() / 1000), filas = [], nombres = {};
  const todos = (doc.players || []).flatMap(t => t.players || []);
  // Partidos con cobertura pobre traen la planilla en null: no son ceros.
  if (!todos.some(p => p.statistics && p.statistics[0] && p.statistics[0].shots && p.statistics[0].shots.total)) return { filas, nombres };
  doc.players.forEach(t => {
    const rival = t.team.id === doc.teams.home.id ? doc.teams.away.id : doc.teams.home.id;
    (t.players || []).forEach(p => {
      const s = p.statistics && p.statistics[0];
      if (!s || !s.games || !s.games.minutes || s.games.substitute) return; // solo titulares
      filas.push([doc.fixture.id, ts, t.team.id, rival, p.player.id, ...MERCADOS.futbol.map(m => m.v(s))]);
      nombres[p.player.id] = p.player.name;
    });
  });
  return { filas, nombres };
}
function filasNfl(doc) {
  const ts = doc.game.date && doc.game.date.timestamp, nombres = {};
  const filas = extraerLineasJugadores(doc.estadisticasJugadores).map(l => {
    nombres[l.playerId] = l.nombre;
    return [doc.game.id, ts, l.teamId, l.teamId === doc.teams.home.id ? doc.teams.away.id : doc.teams.home.id, l.playerId, ...MERCADOS.nfl.map(m => m.v(l.estadisticas))];
  });
  return { filas, nombres };
}
async function actualizarPlanilla(clave, pendientesDe, origen, extraer, vencio) {
  const seguras = getStore("seguras");
  const doc = (await seguras.get(clave, { type: "json" }).catch(() => null)) || { hechos: [], filas: [], nombres: {} };
  const hechos = new Set(doc.hechos), faltan = (await pendientesDe()).filter(x => !hechos.has(x.id));
  const completa = await leerEnTandas(origen, faltan, 25, (d, c) => {
    const r = extraer(d);
    doc.filas.push(...r.filas); Object.assign(doc.nombres, r.nombres); doc.hechos.push(c.id);
  }, vencio);
  if (faltan.length) { doc.filas.sort((a, b) => a[1] - b[1]); await seguras.setJSON(clave, doc); }
  return { doc, completa };
}
// Planilla de titulares de una liga de la API desde la base propia de ESPN (jug:futbol-espn:{liga}). Se le suman los
// partidos nuevos de a 150 (fut_planilla). Equipos con el id de ESPN (se pasan al de la API al leer); jugadores con el id de la app.
async function planillaFutbolEspn(liga, mapa, vencio) {
  const seguras = getStore("seguras"), clave = `jug:futbol-espn:${liga}`;
  const slugs = (mapa.ligas && mapa.ligas[String(liga)]) || [];
  const doc = (await seguras.get(clave, { type: "json" }).catch(() => null)) || { hasta: null, filas: [], nombres: {}, fotos: {} };
  if (!slugs.length) return { doc, completa: true };
  let cambio = false, completa = true;
  for (let vuelta = 0; vuelta < 40; vuelta++) {
    if (vencio()) { completa = false; break; }
    const r = await FJ.rpc("fut_planilla", { p_slugs: slugs, p_desde: doc.hasta || "2025-01-01T00:00:00Z", p_n: 150 });
    const filas = (r && r.filas) || [];
    if (!filas.length) break;
    filas.forEach(f => {
      const [pid, ts, eq, riv, jug, t, ta, fc, fr, ataj, g, a, am, pos] = f;
      const st = { shots: { total: t, on: ta }, fouls: { committed: fc, drawn: fr }, goals: { saves: pos === "G" ? ataj : null, total: g, assists: a }, cards: { yellow: am } };
      const id = FE.idApp(jug);
      doc.filas.push([pid, ts, eq, riv, id,
        ...MERCADOS.futbol.map(m => m.v(st))]);
    });
    Object.entries(r.nombres || {}).forEach(([k, v]) => { const id = FE.idApp(k); doc.nombres[id] = v[0]; if (v[1]) doc.fotos[id] = v[1]; });
    doc.hasta = r.hasta; cambio = true;
    if (filas.length < 10) break;
  }
  if (cambio) { doc.filas.sort((a, b) => a[1] - b[1]); await seguras.setJSON(clave, doc); }
  // Equipos guardados con el id de ESPN; se pasan al de la API al usarlos (el mapa de equipos se va completando).
  const aApi = e => (mapa.equipos[e] != null ? Number(mapa.equipos[e]) : -e);
  return { doc: { ...doc, filas: doc.filas.map(f => [f[0], f[1], aApi(f[2]), aApi(f[3]), ...f.slice(4)]) }, completa };
}
function historico(filas, mercados, sumar) {
  const porJugador = new Map();
  filas.forEach(f => { const l = porJugador.get(f[4]); if (l) l.push(f); else porJugador.set(f[4], [f]); });
  porJugador.forEach(lista => {
    for (let i = 10; i < lista.length; i++) mercados.forEach((m, k) => {
      const orden = [];
      for (let j = i - 10; j < i; j++) orden.push(lista[j][5 + k]);
      orden.sort((a, b) => b - a);
      [8, 9, 10].forEach(r => { const linea = orden[r - 1] - 0.5; if (linea >= m.min) sumar(m.k, r, lista[i][5 + k] > linea ? 1 : 0); });
    });
  });
}
function historicoFutbol(filas, sumar) {
  const porJugador = new Map();
  filas.forEach(f => { const l = porJugador.get(f[4]); if (l) l.push(f); else porJugador.set(f[4], [f]); });
  porJugador.forEach(lista => {
    for (let i = 10; i < lista.length; i++) MERCADOS.futbol.forEach((m, k) => {
      const v = [];
      for (let j = i - 10; j < i; j++) v.push(lista[j][5 + k]);
      const orden = v.slice().sort((a, b) => b - a), prom = promedioParecido(v);
      for (let linea = orden[7] - 0.5; linea >= m.min; linea--) sumar(`${m.k}|${linea}|${prom}`, lista[i][5 + k] > linea ? 1 : 0);
    });
  });
}
function acumulador() {
  const h = {};
  return { h, sumar: (clave, ok) => { const a = h[clave] || (h[clave] = [0, 0]); a[0] += ok; a[1]++; } };
}
// Jugadores del equipo que aparecieron en alguno de sus últimos 3 partidos, con sus últimos 10.
function seriesDelEquipo(filas, equipoId, antesDe) {
  const previas = filas.filter(f => f[1] < antesDe);
  const partidos = [...new Set(previas.filter(f => f[2] === equipoId).map(f => f[0]))].slice(-3), recientes = new Set(partidos);
  const ids = new Set(previas.filter(f => f[2] === equipoId && recientes.has(f[0])).map(f => f[4]));
  const porJugador = new Map([...ids].map(id => [id, []]));
  previas.forEach(f => { const l = porJugador.get(f[4]); if (l) l.push(f); });
  return [...porJugador].map(([id, l]) => [id, l.slice(-10)]).filter(([, l]) => l.length === 10 && l[9][2] === equipoId);
}
function candidatosDePlanilla(filas, nombres, mercados, info, foto, esperado, elegir) {
  const antes = Math.floor(new Date(info.kickoff).getTime() / 1000);
  return ["home", "away"].flatMap(lado => seriesDelEquipo(filas, info[lado].id, antes).flatMap(([id, lista]) =>
    mercados.map((m, k) => candidatoJugador(lado, { id, nombre: nombres[id], foto: foto(id) }, m, lista.map(f => ({ v: f[5 + k], r: f[3] })), (...x) => esperado(m.k, ...x), elegir)).filter(Boolean)));
}

// ---------- NFL: contra la defensa rival (24/12/2026, pedido de Daniel) ----------
// Para cada jugador se mira qué le permitió la defensa rival, en sus últimos 10 partidos, al
// jugador del MISMO ROL del otro equipo (no al total: en carrera y recepción el total mezcla
// varios jugadores). El rol sale del puesto que ocupa el jugador dentro de su equipo en su
// métrica de volumen (pases completos, acarreos, recepciones, toques, tackles, sacks): la mediana
// de sus últimos 10 partidos. Eso da una segunda fila de fichas, la etiqueta (Respaldada /
// Neutral / A contramano, igual que en los bankers de equipo) y el % esperado: los casos
// parecidos se cuentan también por esa etiqueta, y si no llegan a 100 se usa el % sin rival.
// Todo sale de la planilla jug:nfl (filas con equipo y rival de cada partido): no gasta pedidos.
const GRUPOS_NFL = {
  pase: { orden: [1, 0], rol: r => r === 1 ? "QB rival" : `pasador ${r} rival` },
  carrera: { orden: [4, 3], rol: r => r === 1 ? "corredor principal rival" : `corredor ${r} rival` },
  recepcion: { orden: [6, 5], rol: r => `receptor ${r} rival` },
  toques: { orden: [10, 7], rol: r => r === 1 ? "el rival con más toques" : `el rival ${r}º en toques` },
  tackles: { orden: [8], rol: r => `el rival ${r}º en tackles` },
  sacks: { orden: [9, 8], rol: r => `el rival ${r}º en sacks` }
};
const GRUPO_DE_MERCADO_NFL = ["pase", "pase", "pase", "carrera", "carrera", "recepcion", "recepcion", "toques", "tackles", "sacks"];
// Casos con la misma etiqueta del rival: alcanza con 30 (como en los bankers de equipo de fútbol).
// Con menos, se usa el % sin rival, salvo que la defensa vaya a contramano: en todos los mercados
// con datos suficientes esas líneas quedan por debajo del 80% (medido el 24/12), así que no se muestran.
const RANGO_MAX = 5, RIVAL_MIN_PARTIDOS = 6, RANGO_SIN = 99, MINIMO_CASOS_RIVAL = 30;
// Valor de la métrica de orden k de una fila (10 = toques: acarreos + recepciones).
const metrica = (f, k) => k === 10 ? f[5 + 4] + f[5 + 6] : f[5 + k];

function indiceRivalNfl(filas) {
  const porEquipoPartido = new Map(), partidosEquipo = new Map();
  filas.forEach((f, i) => {
    const c = `${f[0]}|${f[2]}`;
    let l = porEquipoPartido.get(c);
    if (!l) {
      porEquipoPartido.set(c, l = []);
      const lista = partidosEquipo.get(f[2]) || (partidosEquipo.set(f[2], []), partidosEquipo.get(f[2]));
      lista.push({ g: f[0], ts: f[1], rival: f[3] });
    }
    l.push(i);
  });
  partidosEquipo.forEach(l => l.sort((a, b) => a.ts - b.ts));
  const posicion = new Map(); // `${equipo}|${partido}` -> lugar en la lista de partidos del equipo
  partidosEquipo.forEach((l, eq) => l.forEach((x, k) => posicion.set(`${eq}|${x.g}`, k)));
  // Puesto de cada fila dentro de su equipo en ese partido, por grupo, y filas ordenadas.
  const rango = filas.map(() => ({})), ordenadas = new Map();
  porEquipoPartido.forEach((idx, c) => Object.entries(GRUPOS_NFL).forEach(([gr, def]) => {
    const orden = idx.filter(i => metrica(filas[i], def.orden[0]) > 0).sort((a, b) => {
      for (const k of def.orden) { const d = metrica(filas[b], k) - metrica(filas[a], k); if (d) return d; }
      return 0;
    });
    orden.forEach((i, k) => { rango[i][gr] = k + 1; });
    ordenadas.set(`${c}|${gr}`, orden);
  }));
  return { filas, partidosEquipo, posicion, rango, ordenadas, cache: new Map(), lugar: new Map(filas.map((f, i) => [f, i])) };
}
// Puesto habitual del jugador (mediana de sus últimos partidos), de 1 a RANGO_MAX.
function rangoHabitual(ix, idxFilas, grupo) {
  const r = idxFilas.map(i => ix.rango[i][grupo] || RANGO_SIN).sort((a, b) => a - b);
  return Math.min(r[Math.floor((r.length - 1) / 2)], RANGO_MAX);
}
// Últimos 10 partidos de la defensa `defensa` antes del lugar `hasta` de su lista: lo que hizo el
// jugador con puesto `rango` del equipo que tuvo enfrente, en el mercado k.
function serieDefensa(ix, defensa, hasta, k, rango) {
  const c = `${defensa}|${hasta}|${k}|${rango}`;
  if (ix.cache.has(c)) return ix.cache.get(c);
  const lista = ix.partidosEquipo.get(defensa) || [], grupo = GRUPO_DE_MERCADO_NFL[k];
  const serie = lista.slice(Math.max(0, hasta - 10), hasta).map(x => {
    const orden = ix.ordenadas.get(`${x.g}|${x.rival}|${grupo}`) || [], i = orden[rango - 1];
    return { v: i === undefined ? 0 : ix.filas[i][5 + k], r: x.rival };
  });
  ix.cache.set(c, serie);
  return serie;
}
function etiquetaContra(serie, linea) {
  if (serie.length < RIVAL_MIN_PARTIDOS) return { n: 0, t: 0, etq: "sin" };
  const n = serie.filter(x => x.v > linea).length;
  return { n, t: serie.length, etq: etiquetaRival(n, serie.length) };
}
// Histórico con rival: suma `${mercado}|${racha}` (como antes) y `${mercado}|${racha}|${etiqueta}`.
function historicoNfl(ix, sumar) {
  const porJugador = new Map();
  ix.filas.forEach((f, i) => { const l = porJugador.get(f[4]); if (l) l.push(i); else porJugador.set(f[4], [i]); });
  porJugador.forEach(lista => {
    for (let i = 10; i < lista.length; i++) {
      const f = ix.filas[lista[i]], previas = lista.slice(i - 10, i), hasta = ix.posicion.get(`${f[3]}|${f[0]}`);
      const rangos = {};
      MERCADOS.nfl.forEach((m, k) => {
        const orden = previas.map(j => ix.filas[j][5 + k]).sort((a, b) => b - a);
        [8, 9, 10].forEach(r => {
          const linea = orden[r - 1] - 0.5;
          if (linea < m.min) return;
          const ok = f[5 + k] > linea ? 1 : 0, gr = GRUPO_DE_MERCADO_NFL[k];
          sumar(`${m.k}|${r}`, ok);
          if (hasta === undefined) return;
          const rg = rangos[gr] || (rangos[gr] = rangoHabitual(ix, previas, gr));
          sumar(`${m.k}|${r}|${etiquetaContra(serieDefensa(ix, f[3], hasta, k, rg), linea).etq}`, ok);
        });
      });
    }
  });
}
function candidatosNflJugadores(ix, nombres, info, foto, h) {
  const antes = Math.floor(new Date(info.kickoff).getTime() / 1000), out = [];
  ["home", "away"].forEach(lado => {
    const rivalId = info[lado === "home" ? "away" : "home"].id, hasta = (ix.partidosEquipo.get(rivalId) || []).filter(x => x.ts < antes).length;
    seriesDelEquipo(ix.filas, info[lado].id, antes).forEach(([id, lista]) => {
      const idxFilas = lista.map(f => ix.lugar.get(f));
      MERCADOS.nfl.forEach((m, k) => {
        const gr = GRUPO_DE_MERCADO_NFL[k], rg = rangoHabitual(ix, idxFilas, gr), riv = serieDefensa(ix, rivalId, hasta, k, rg);
        const serie = lista.map(f => ({ v: f[5 + k], r: f[3] }));
        const e = elegirLinea(serie.map(x => x.v), m.min, (r, linea) => {
          const etq = etiquetaContra(riv, linea).etq, conRival = h[`${m.k}|${r}|${etq}`];
          if (conRival && conRival[1] >= MINIMO_CASOS_RIVAL) return conRival;
          if (etq === "contra") return null;
          const sin = h[`${m.k}|${r}`];
          return sin && sin[1] >= MINIMO_CASOS ? sin : null;
        }, MINIMO_CASOS_RIVAL);
        if (!e) return;
        const c = etiquetaContra(riv, e.linea), conRival = h[`${m.k}|${e.n}|${c.etq}`];
        out.push({ equipo: lado, base: lado, jugador: { id, nombre: nombres[id], foto: foto(id) }, mercado: m.k, mercadoLabel: m.label, linea: e.linea, n: e.n, t: e.t,
          esp: { ...e.esp, conRival: !!(conRival && conRival[1] >= MINIMO_CASOS_RIVAL) }, serie,
          rival: c.t ? { n: c.n, t: c.t, serie: riv, rol: GRUPOS_NFL[gr].rol(rg) } : null, etiqueta: c.etq,
          puntaje: redondear(wilson(e.n, e.t) + { resp: 0.06, neu: 0, contra: -0.06, sin: -0.03 }[c.etq]), resultado: null });
      });
    });
  });
  return out;
}

// ---------- NBA ----------
async function ncaaDelDia(fecha) {
  const dias = await Promise.all([sumarDias(fecha, -1), fecha].map(async f => {
    const r = await fetch(`${ESPN}/${LIGAS.ncaa.espn}/scoreboard?limit=400&groups=50&dates=${f.replace(/-/g, "")}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`ESPN ${r.status}`);
    return r.json();
  }));
  const ids = new Set(dias.flatMap(d => (d.events || []).map(e => partidoDeLista(e, LIGAS.ncaa)))
    .filter(x => x && x.estado === "NS" && diaArgentina(x.inicio) === fecha && (x.local.rk || x.visitante.rk || x.torneo)).map(x => Number(x.id)));
  return ids.size ? consultar("ncaa_bankers", { p_partidos: [...ids] }) : { partidos: [], equipos: {}, historico: [] };
}
const nbaDelDia = fecha => consultar("nba_bankers", { p_fecha: fecha });
async function consultar(funcion, parametros) {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/${funcion}`, { method: "POST", signal: AbortSignal.timeout(40000),
    headers: { apikey: SUPABASE_PUBLICABLE, "Content-Type": "application/json" }, body: JSON.stringify(parametros) });
  if (!r.ok) throw new Error(`Supabase ${r.status}`);
  return r.json();
}
function candidatosNba(p, hist, liga = "nba") {
  const out = [], esp = (ambito, k) => r => hist[`${ambito}|${k}|${r}`] || null;
  const foto = j => j.foto || (liga === "ncaa" ? `https://a.espncdn.com/i/headshots/mens-college-basketball/players/full/${j.id - LIGAS.ncaa.base}.png` : null);
  MERCADOS[`${liga}Equipo`].forEach((m, i) => {
    const agregar = (equipo, base, principal, contexto, vP, vC, ambito, minimo) => {
      if (principal.length < 10) return null;
      const serie = principal.map(x => ({ v: vP(x), r: x.r })), e = elegirLinea(serie.map(x => x.v), minimo, esp(ambito, m.k));
      if (!e) return null;
      const riv = contexto.map(x => ({ v: vC(x), r: x.r })), rn = riv.filter(x => x.v > e.linea).length, etq = etiquetaRival(rn, riv.length);
      return { equipo, base, mercado: m.k, mercadoLabel: m.label, linea: e.linea, n: e.n, t: e.t, esp: e.esp, serie, rival: { n: rn, t: riv.length, serie: riv },
        etiqueta: etq, puntaje: redondear(wilson(e.n, e.t) + { resp: 0.06, neu: 0, contra: -0.06, sin: -0.03 }[etq]), resultado: null };
    };
    const L = p.serieLocal, V = p.serieVisitante, propio = x => x.v[i], concedido = x => x.c[i], total = x => x.v[i] + x.c[i];
    out.push(agregar("home", "home", L, V, propio, concedido, "equipo", m.equipo), agregar("away", "away", V, L, propio, concedido, "equipo", m.equipo));
    const totales = [agregar("total", "home", L, V, total, total, "total", m.total), agregar("total", "away", V, L, total, total, "total", m.total)].filter(Boolean);
    out.push(totales.sort((a, b) => b.puntaje - a.puntaje)[0]);
  });
  [["home", p.jugLocal], ["away", p.jugVisitante]].forEach(([lado, lista]) => lista.forEach(j => MERCADOS[`${liga}Jugador`].forEach((m, i) =>
    out.push(candidatoJugador(lado, { id: j.id, nombre: j.nombre, foto: foto(j) }, m, j.serie.map(x => ({ v: x.v[i], r: x.r })), esp("jugador", m.k))))));
  return out.filter(Boolean);
}

// ---------- Armado del día ----------
const claveExtra = fecha => `dia-extra:v${VERSION}:${fecha}`;
async function leerExtra(fecha) {
  const leer = clave => getStore("seguras").get(clave, { type: "json" }).catch(() => null);
  const d = await leer(claveExtra(fecha));
  if (d) return d;
  // Los días anteriores a la versión 3 quedaron con la clave vieja: se leen tal como salieron.
  return fecha < diaArgentina(Date.now()) ? leer(`dia-extra:${fecha}`) : null;
}
async function generarExtra(fecha, headers, presupuestoMs) {
  const inicio = Date.now(), vencio = () => Date.now() - inicio > presupuestoMs, seguras = getStore("seguras");
  const partidos = {}, resumen = {};
  const equipo = t => ({ id: t.id, nombre: t.name, logo: t.logo });

  const basquet = async (liga, nombre, pedir) => {
    const d = await pedir(fecha), hist = {};
    d.historico.forEach(([a, k, r, ok, t]) => { hist[`${a}|${k}|${r}`] = [ok, t]; });
    const eq = id => ({ id, nombre: (d.equipos[id] || {}).nombre });
    d.partidos.forEach(p => { partidos[`b-${p.id}`] = { info: { deporte: liga, id: p.id, kickoff: p.inicio, liga: { id: liga, nombre }, home: eq(p.local), away: eq(p.visitante) }, candidatos: candidatosNba(p, hist, liga) }; });
    resumen[liga] = d.partidos.length;
  };
  await basquet("nba", "NBA", nbaDelDia).catch(e => { resumen.errorNba = e.message; });
  await basquet("ncaa", "NCAA", ncaaDelDia).catch(e => { resumen.errorNcaa = e.message; });

  try {
    const { doc, completa } = await actualizarPlanilla("jug:nfl", async () => (await Promise.all(TEMPORADAS_OBJETIVO.map(t =>
      getStore("nfl-historico").get(claveNflIndiceTemporada(t), { type: "json" }).catch(() => null)))).flatMap(l => l || [])
      .filter(x => ETAPAS_OBJETIVO.includes(x.stage)).map(x => ({ id: x.gameId, clave: claveNflPartido(x.gameId) })), getStore("nfl-historico"), filasNfl, vencio);
    const { h, sumar } = acumulador(), ix = indiceRivalNfl(doc.filas);
    historicoNfl(ix, sumar);
    await seguras.setJSON(`bt:jug:nfl:v${VERSION}`, { generado: new Date().toISOString(), h });
    resumen.nfl = { partidosLeidos: doc.hechos.length, completa };
    // foto de ESPN también para los jugadores viejos (tabla de ids de nfl-espn, al revés)
    const espnDeApp = completa ? await leerIds().then(t => Object.fromEntries(Object.entries(t.j).map(([e, a]) => [a, e]))).catch(() => null) : null;
    if (completa) (await partidosNflDelDia(fecha, headers)).forEach(g => {
      const info = { deporte: "nfl", id: g.game.id, kickoff: new Date(g.game.date.timestamp * 1000).toISOString(), liga: { id: 1, nombre: "NFL", logo: g.league.logo }, home: equipo(g.teams.home), away: equipo(g.teams.away) };
      partidos[`n-${g.game.id}`] = { info, candidatos: candidatosNflJugadores(ix, doc.nombres, info, id => fotoDeIdApp(id, espnDeApp), h) };
    });
  } catch (e) { resumen.errorNfl = e.message; }

  try {
    const planillas = new Map(), { h, sumar } = acumulador();
    let completa = true;
    const mapa = await FD.mapa();
    for (const liga of LIGAS_OBJETIVO) {
      const r = await planillaFutbolEspn(liga, mapa, vencio);
      completa = completa && r.completa;
      planillas.set(liga, r.doc);
      historicoFutbol(r.doc.filas, sumar);
    }
    await seguras.setJSON("bt:jug:futbol-espn", { generado: new Date().toISOString(), h });
    resumen.futbol = { filas: [...planillas.values()].reduce((s, d) => s + d.filas.length, 0), completa, fuente: "espn" };
    if (completa) (await partidosFutbolDelDia(fecha, headers)).forEach(f => {
      const d = planillas.get(f.league.id);
      if (!d) return;
      const info = { deporte: "futbol", id: f.fixture.id, kickoff: f.fixture.date, liga: { id: f.league.id, nombre: f.league.name, logo: f.league.logo }, home: equipo(f.teams.home), away: equipo(f.teams.away) };
      partidos[`f-${f.fixture.id}`] = { info, candidatos: candidatosDePlanilla(d.filas, d.nombres, MERCADOS.futbol, info, id => (d.fotos || {})[id] || null, (k, linea, prom) => h[`${k}|${linea}|${prom}`], elegirLineaFutbol) };
    });
  } catch (e) { resumen.errorFutbol = e.message; }

  const completo = !resumen.errorNba && !resumen.errorNcaa && !resumen.errorNfl && !resumen.errorFutbol && resumen.nfl.completa && resumen.futbol.completa;
  const doc = { version: VERSION, fecha, generado: new Date().toISOString(), completo, resumen, partidos, resultadosActualizados: null };
  await seguras.setJSON(claveExtra(fecha), doc);
  return doc;
}

// ---------- Resultados ----------
// La app no muestra el vivo de estas líneas: se resuelven recién cuando el partido pudo haber
// terminado, un pedido por partido (fútbol, de a 20) y como mucho cada 3 minutos.
const DURACION_MIN = { futbol: 105, nfl: 165, nba: 125, ncaa: 105 };
async function resolverExtra(doc, headers) {
  const ahora = Date.now();
  if (doc.resultadosActualizados && ahora - Date.parse(doc.resultadosActualizados) < 180000) return doc;
  const pendientes = Object.values(doc.partidos).filter(p => ahora - Date.parse(p.info.kickoff) > DURACION_MIN[p.info.deporte] * 60000 && p.candidatos.some(c => !c.resultado));
  if (!pendientes.length) return doc;
  const anular = p => p.candidatos.forEach(c => { c.resultado = { estado: "anulado", valor: null }; });
  // valorDe devuelve null si el jugador no jugó (en fútbol, si no fue titular): la línea no cuenta.
  const cerrar = (p, valorDe) => p.candidatos.forEach(c => {
    const v = valorDe(c);
    c.resultado = v === null || v === undefined ? { estado: "anulado", valor: null } : { estado: v > c.linea ? "ok" : "ko", valor: v };
  });
  const pedir = async (url, h) => (await fetch(url, { headers: h, signal: AbortSignal.timeout(8000) })).json();
  const mercado = (lista, k) => lista.find(m => m.k === k);

  const futbol = pendientes.filter(p => p.info.deporte === "futbol");
  const tareas = [];
  for (let i = 0; i < futbol.length; i += 20) {
    const lote = futbol.slice(i, i + 20);
    tareas.push(async () => {
      const d = await pedir(`https://v3.football.api-sports.io/fixtures?ids=${lote.map(p => p.info.id).join("-")}`, headers);
      const fx = {}; (d.response || []).forEach(x => { fx[x.fixture.id] = x; });
      const terminados = lote.filter(p => fx[p.info.id] && ["FT", "AET", "PEN"].includes(fx[p.info.id].fixture.status.short)).map(p => p.info.id);
      const espn = terminados.length ? await FD.partidos(terminados, fx).catch(() => null) : null;
      lote.forEach(p => {
        const f = (d.response || []).find(x => x.fixture.id === p.info.id), st = f && f.fixture.status.short;
        if (["PST", "CANC", "ABD", "AWD", "WO"].includes(st)) return anular(p);
        if (!["FT", "AET", "PEN"].includes(st)) return;
        // Jugadores de ESPN (mismos ids que la planilla).
        const ex = espn && espn.resultados[p.info.id];
        if (!ex || !(ex.players || []).length || !ex.completo) return;
        const jugadores = ex.players.flatMap(t => t.players || []);
        cerrar(p, c => {
          const j = jugadores.find(x => x.player.id === c.jugador.id), s = j && j.statistics && j.statistics[0];
          return s && s.games && s.games.minutes && !s.games.substitute ? mercado(MERCADOS.futbol, c.mercado).v(s) : null;
        });
      });
    });
  }
  pendientes.filter(p => p.info.deporte === "nfl").forEach(p => tareas.push(async () => {
    const g = ((await pedirAmericano(`/games?id=${p.info.id}`, headers)).response || [])[0], st = g && g.game.status.short;
    if (["CANC", "PST"].includes(st)) return anular(p);
    if (!["FT", "AOT"].includes(st)) return;
    const lineas = extraerLineasJugadores((await pedirAmericano(`/games/statistics/players?id=${p.info.id}`, headers)).response);
    if (lineas.length) cerrar(p, c => { const l = lineas.find(x => x.playerId === c.jugador.id); return l ? mercado(MERCADOS.nfl, c.mercado).v(l.estadisticas) : null; });
  }));
  pendientes.filter(p => p.info.deporte === "nba" || p.info.deporte === "ncaa").forEach(p => tareas.push(async () => {
    const x = partidoDeFicha(await pedir(`${ESPN}/${ligaDe(p.info.id).espn}/summary?event=${Number(p.info.id) - ligaDe(p.info.id).base}`), ligaDe(p.info.id));
    if (!x) return;
    if (["PST", "CANC"].includes(x.partido.estado)) return anular(p);
    const L = x.equipos[p.info.home.id], V = x.equipos[p.info.away.id];
    if (x.partido.estado !== "FT" || !L || !V) return;
    const jugadores = Object.values(x.jugadores).flat(), campo = c => c.mercado.replace("nba_", "");
    cerrar(p, c => {
      if (c.jugador) { const j = jugadores.find(y => y.id === c.jugador.id); return j && j.min > 0 ? CAMPOS_NBA_JUG[c.mercado](j) : null; }
      const l = c.mercado === "Points" ? x.partido.pl : L[campo(c)], v = c.mercado === "Points" ? x.partido.pv : V[campo(c)];
      return c.equipo === "home" ? l : c.equipo === "away" ? v : l + v;
    });
  }));
  await Promise.all(tareas.map(t => t().catch(() => {}))); // lo que falle se reintenta en la próxima
  doc.resultadosActualizados = new Date().toISOString();
  await getStore("seguras").setJSON(claveExtra(doc.fecha), doc);
  return doc;
}

module.exports = { VERSION, generarExtra, resolverExtra, leerExtra, elegirLinea, candidatosNba, candidatosDePlanilla, filasFutbol, filasNfl, historico, acumulador, MERCADOS, indiceRivalNfl, historicoNfl, candidatosNflJugadores };
