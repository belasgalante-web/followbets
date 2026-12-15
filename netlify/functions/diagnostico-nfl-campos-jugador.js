// Diagnóstico puntual, descartable — a diferencia de diagnostico-nfl-partido.js (que llama
// a la API en vivo), este lee partidos YA GUARDADOS en el store "nfl-historico" (Blobs) y
// lista, grupo por grupo, exactamente qué nombres de estadística de jugador tenemos
// guardados hoy — sin gastar ningún request nuevo a la API.
//
// Uso: sin parámetros, agarra el primer partido:{gameId} que encuentre en el store.
// ?gameId=17377 para uno puntual. ?todos=1 para escanear TODOS los partidos guardados y
// devolver la unión de grupos/estadísticas vistas en cualquiera (más preciso: cubre partidos
// donde algún grupo raro no apareció, ej. sin retornos de punt).
//
// Con ?todos=1 puede haber varios cientos de partidos guardados (4-5 temporadas) — leerlos
// de uno en uno en secuencia superaba el tiempo que tolera un pedido HTTP común desde el
// navegador (confirmado real: ver "Inactivity Timeout" al probarlo). Se lee con concurrencia
// limitada (mismo patrón que ya usa log-historico-comun.js) y con un presupuesto de tiempo:
// si no llega a escanear todos, devuelve igual lo que ya juntó, con un aviso, en vez de nada.

const { getStore, connectLambda } = require("@netlify/blobs");

const CONCURRENCIA_MAXIMA = 8;
const PRESUPUESTO_MS = 8000; // deja margen bajo el límite típico de ~10s para un pedido HTTP común

async function ejecutarConLimite(items, limite, fn) {
  let indice = 0;
  async function trabajador() {
    while (indice < items.length) {
      const miIndice = indice++;
      await fn(items[miIndice], miIndice);
    }
  }
  const trabajadores = Array.from({ length: Math.min(limite, items.length) }, trabajador);
  await Promise.all(trabajadores);
}

exports.handler = async function (event) {
  connectLambda(event);
  const inicio = Date.now();
  const store = getStore("nfl-historico");
  const p = event.queryStringParameters || {};

  try {
    let gameIds = [];
    if (p.gameId) {
      gameIds = [String(p.gameId)];
    } else {
      let claves = [];
      let cursor;
      do {
        const pagina = await store.list({ prefix: "partido:", cursor });
        claves.push(...pagina.blobs.map(b => b.key));
        cursor = pagina.cursor;
      } while (cursor);
      gameIds = p.todos === "1" ? claves.map(k => k.replace("partido:", "")) : claves.slice(0, 1).map(k => k.replace("partido:", ""));
    }
    if (!gameIds.length) return salida({ error: "No hay ningún partido guardado en el store todavía." });

    // grupo (ej. "passing") -> Set de nombres de estadística vistos en ese grupo, en
    // cualquiera de los partidos escaneados.
    const grupos = {};
    let partidosEscaneados = 0, partidosConJugadores = 0, cortadoPorTiempo = false;

    await ejecutarConLimite(gameIds, CONCURRENCIA_MAXIMA, async (gameId) => {
      if (Date.now() - inicio > PRESUPUESTO_MS) { cortadoPorTiempo = true; return; }
      const partido = await store.get(`partido:${gameId}`, { type: "json" }).catch(() => null);
      if (!partido) return;
      partidosEscaneados++;
      const estadisticasJugadores = partido.estadisticasJugadores || [];
      if (!estadisticasJugadores.length) return;
      partidosConJugadores++;
      estadisticasJugadores.forEach(grupoEquipo => {
        (grupoEquipo.groups || []).forEach(grupo => {
          const clave = grupo.name;
          if (!grupos[clave]) grupos[clave] = { jugadoresVistos: 0, estadisticas: new Set(), ejemploJugador: null };
          (grupo.players || []).forEach(pl => {
            grupos[clave].jugadoresVistos++;
            (pl.statistics || []).forEach(st => grupos[clave].estadisticas.add(st.name));
            if (!grupos[clave].ejemploJugador) grupos[clave].ejemploJugador = pl;
          });
        });
      });
    });

    const gruposOut = {};
    Object.keys(grupos).sort().forEach(clave => {
      gruposOut[clave] = {
        jugadoresVistos: grupos[clave].jugadoresVistos,
        estadisticas: [...grupos[clave].estadisticas].sort(),
        ejemploJugador: grupos[clave].ejemploJugador
      };
    });

    return salida({
      gameIdsAEscanear: gameIds.length,
      partidosEncontrados: partidosEscaneados,
      partidosConEstadisticasDeJugador: partidosConJugadores,
      cortadoPorTiempo, // true = no llegó a escanear todos los gameIds; los grupos/estadísticas ya juntados igual son reales, puede faltar algún nombre raro que solo aparecía en un partido no escaneado
      grupos: gruposOut
    });
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify(obj, null, 2)
  };
}
