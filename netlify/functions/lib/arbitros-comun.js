// Lógica compartida entre arbitros-scan.js (corrida diaria), arbitros-backfill.js (carga
// histórica) y arbitros-limpieza.js (fusión de duplicados). Vive en una subcarpeta para que
// Netlify no la publique como una función propia — solo se usa como módulo interno.

const MAPEO = require("./arbitros-mapeo");

// Las 27 competiciones acordadas. Se guarda cualquier árbitro que dirija en ellas,
// sea o no argentino.
const LIGAS_A_ESCANEAR = [
  128, 130, 810, 1178, 517,       // Argentina
  13, 11, 541, 34, 9,             // Sudamérica
  140, 143, 556,                  // España
  39, 45,                         // Inglaterra (sin EFL Cup ni Community Shield)
  135, 137, 547,                  // Italia
  2, 3, 848, 531, 32, 4, 5,       // Europa
  1, 15,                          // Mundial
  71, 73, 632,                    // Brasil (Serie A, Copa do Brasil, Supercopa do Brasil)
  61, 66, 65, 526,                // Francia (Ligue 1, Coupe de France, Coupe de la Ligue, Trophée des Champions)
  78, 81, 529,                    // Alemania (Bundesliga, DFB Pokal, Super Cup)
  88, 543,                        // Holanda (Eredivisie, Super Cup)
  94, 550, 97,                    // Portugal (Primeira Liga, Super Cup, Taça da Liga)
  203, 551,                       // Turquía (Süper Lig, Super Cup)
  262, 857, 264,                  // México (Liga MX, Campeón de Campeones, Copa MX)
  253                             // Estados Unidos (Major League Soccer)
];

// Sin tilde, sin mayúsculas, sin espacios de más — la forma en la que comparamos nombres
// para matchear contra el mapeo, así "Yael Falcón Pérez" y "yael falcon perez" son lo mismo.
function normalizarParaMatch(nombre) {
  return nombre
    .replace(/İ/g, "I").replace(/ı/g, "i") // la i turca (con y sin punto) no es una "i acentuada"
                                            // para Unicode — es una letra propia sin descomposición,
                                            // así que el NFD de abajo nunca la toca. Sin este paso,
                                            // "Aydın" y "Aydin" nunca matchean entre sí.
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // saca acentos
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

// Tabla inversa variante-normalizada -> id, armada una sola vez a partir de arbitros-mapeo.js.
const VARIANTE_A_ID = new Map();
for (const [id, variantes] of Object.entries(MAPEO)) {
  for (const variante of variantes) {
    VARIANTE_A_ID.set(normalizarParaMatch(variante), id);
  }
}

// A veces el texto llega con la codificación rota — bytes UTF-8 que en algún punto de la
// cadena se interpretaron como Latin-1 y se volvieron a codificar. Se ve como "EchavarrÃ­a"
// en vez de "Echavarría", o con nombres de otros idiomas (turco, esloveno, etc.) con otros
// caracteres fuera del rango latino común. Lo reparamos reinterpretando los bytes. Si el
// texto no tiene caracteres fuera del rango ASCII básico, o si "repararlo" no cambia nada o
// produce caracteres inválidos, lo dejamos tal cual vino (mejor no tocar que arruinar un
// nombre que ya estaba bien). Un puñado de nombres con corrupción DOBLE (se rompieron dos
// veces en la cadena) pueden quedar parcialmente sin reparar — son casos raros y aislados.
function repararMojibake(texto) {
  if (!texto || !/[\u0080-\u00FF]/.test(texto)) return texto;
  try {
    const reparado = Buffer.from(texto, "latin1").toString("utf8");
    if (reparado !== texto && !reparado.includes("\uFFFD")) return reparado;
  } catch (e) {
    // si algo sale mal, seguimos con el texto original
  }
  return texto;
}

// "S. Martinez, Argentina" -> "S. Martinez"
function extraerNombreCompleto(refereeRaw) {
  if (!refereeRaw) return null;
  const nombre = repararMojibake(refereeRaw.split(",")[0].trim());
  return nombre || null;
}

// "S. Martinez, Argentina" -> "Argentina"
function extraerPais(refereeRaw) {
  if (!refereeRaw) return null;
  const partes = refereeRaw.split(",");
  if (partes.length < 2) return null;
  const pais = repararMojibake(partes[1].trim());
  return pais || null;
}

// Si el nombre matchea alguna variante conocida del mapeo, devuelve su clave final ya
// resuelta a id ("arbitro:arb001"). Si no, devuelve una clave temporal basada en el nombre
// normalizado ("arbitro:_sinid_yael falcon perez") — los partidos NO se pierden, solo quedan
// sin id hasta que Daniel agregue esa variante al mapeo.
function resolverClave(nombreCompleto) {
  const claveNorm = normalizarParaMatch(nombreCompleto);
  const id = VARIANTE_A_ID.get(claveNorm);
  return {
    clave: id ? `arbitro:${id}` : `arbitro:_sinid_${claveNorm}`,
    mapeado: !!id
  };
}

// Guarda un lote de partidos de una sola pasada: agrupa por árbitro (ya resuelto a id cuando
// se puede), y para cada uno hace UN SOLO leer y UN SOLO escribir, en vez de leer-y-escribir
// partido por partido. Esto evita necesitar "consistencia fuerte" de Netlify Blobs (que no
// está disponible en modo compatibilidad Lambda): como nunca releemos una clave después de
// haberla escrito DENTRO de la misma corrida, no hay ventana donde una lectura vieja pueda
// pisar una escritura reciente.
async function guardarLote(store, items) {
  const porClave = new Map(); // clave final -> partidos[]
  const pendientesVistos = new Map(); // nombre sin mapear -> país (puede ser null)

  for (const item of items) {
    const nombreCompleto = extraerNombreCompleto(item.fixture.referee);
    if (!nombreCompleto) continue;
    const { clave, mapeado } = resolverClave(nombreCompleto);
    if (!mapeado) pendientesVistos.set(nombreCompleto, extraerPais(item.fixture.referee));

    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push(item);
  }

  let procesados = 0, nuevos = 0;

  for (const [clave, partidos] of porClave) {
    // Importante: "no pude leer el historial" y "esta clave todavía no existe" son cosas
    // MUY distintas. Netlify Blobs devuelve null (no tira error) cuando una clave
    // simplemente no existe todavía — así que si get() SÍ tira una excepción, es una falla
    // real (de red, lo que sea), no evidencia de que no hay nada guardado. Tratar ambos
    // casos igual ("arrancar vacío") es peligroso: si esta clave YA tenía historial, lo
    // pisaríamos con uno vacío. Por eso, ante una falla de lectura, saltamos esta clave en
    // esta corrida entera — mejor perder una actualización (se reintenta sola en la próxima
    // corrida) que arriesgar borrar meses de historial ya guardado.
    let historial;
    try {
      const existente = await store.get(clave, { type: "json" });
      historial = existente || [];
    } catch (e) {
      continue;
    }

    const idsExistentes = new Set(historial.map(p => p.fixtureId));
    let huboNuevos = false;

    for (const item of partidos) {
      procesados++;
      if (idsExistentes.has(item.fixture.id)) continue; // ya lo teníamos (solapamiento entre corridas)

      const stats = item.statistics || [];
      const statsHome = stats.find(s => s.team && s.team.id === item.teams.home.id);
      const statsAway = stats.find(s => s.team && s.team.id === item.teams.away.id);
      const datosHome = extraerMercados(statsHome);
      const datosAway = extraerMercados(statsAway);

      historial.push({
        fixtureId: item.fixture.id,
        fecha: item.fixture.date,
        liga: item.league.name,
        ligaId: item.league.id,
        equipoLocal: item.teams.home.name,
        equipoLocalId: item.teams.home.id,
        equipoVisitante: item.teams.away.name,
        equipoVisitanteId: item.teams.away.id,
        arbitroNombreCrudo: extraerNombreCompleto(item.fixture.referee),
        arbitroPais: extraerPais(item.fixture.referee),
        ligaPais: item.league.country || null,
        tarjetasAmarillasLocal: datosHome.amarillas,
        tarjetasRojasLocal: datosHome.rojas,
        faltasLocal: datosHome.faltas,
        tarjetasAmarillasVisitante: datosAway.amarillas,
        tarjetasRojasVisitante: datosAway.rojas,
        faltasVisitante: datosAway.faltas
      });
      idsExistentes.add(item.fixture.id);
      nuevos++;
      huboNuevos = true;
    }

    if (huboNuevos) await store.setJSON(clave, historial);
  }

  // Anotamos los nombres sin mapear en la cola de pendientes (una sola lectura+escritura,
  // aparte del loop de arriba, para no romper la garantía de "una lectura, una escritura").
  // Guardamos {nombre, pais} — el país (cuando la API lo manda) sirve para filtrar sin tener
  // que adivinar por el texto del nombre. Comparamos por versión normalizada del nombre (sin
  // acentos, sin mayúsculas) para no listar "Y. Perez" y "Y. Pérez" como si fueran dos
  // pendientes distintos, cuando en realidad van a caer en la misma clave de todos modos.
  if (pendientesVistos.size) {
    let pendientes = [];
    try {
      const existente = await store.get("arbitros:pendientes", { type: "json" });
      if (existente) pendientes = existente;
    } catch (e) {
      // Todavía no existía la cola: arranca vacía.
    }
    const normalizadosExistentes = new Set(pendientes.map(p => normalizarParaMatch(p.nombre)));
    let cambio = false;
    for (const [nombre, pais] of pendientesVistos) {
      const norm = normalizarParaMatch(nombre);
      if (!normalizadosExistentes.has(norm)) {
        pendientes.push({ nombre, pais });
        normalizadosExistentes.add(norm);
        cambio = true;
      }
    }
    if (cambio) await store.setJSON("arbitros:pendientes", pendientes);
  }

  return { procesados, nuevos, pendientesNuevos: pendientesVistos.size };
}

// Cada mercado (amarillas, rojas, faltas) se busca de forma independiente: si a un partido
// le falta uno de los tres (cobertura de estadísticas incompleta, algo que pasa sobre todo
// en ligas de perfil más bajo), los otros dos igual se guardan — nunca se pisan entre sí.
function extraerMercados(statsEquipo) {
  if (!statsEquipo || !statsEquipo.statistics) return { amarillas: null, rojas: null, faltas: null };
  const amarillas = statsEquipo.statistics.find(s => s.type === "Yellow Cards");
  const rojas = statsEquipo.statistics.find(s => s.type === "Red Cards");
  const faltas = statsEquipo.statistics.find(s => s.type === "Fouls");
  return {
    amarillas: amarillas ? amarillas.value : null,
    rojas: rojas ? rojas.value : null,
    faltas: faltas ? faltas.value : null
  };
}

// Chequea si un sufijo de clave (lo que queda después de "arbitro:") es literalmente un id
// conocido del mapeo, como "arb001". Se usa para distinguir claves ya resueltas de cualquier
// otra cosa (pendientes nuevos con prefijo "_sinid_", o restos de nombre en texto plano de
// versiones anteriores de este sistema) que sí conviene volver a intentar resolver.
function esIdValido(sufijo) {
  return Object.prototype.hasOwnProperty.call(MAPEO, sufijo);
}

// Envuelve el resultado de un handler para asegurar que la respuesta siempre declare
// UTF-8 explícitamente — sin esto, el navegador puede llegar a adivinar mal la
// codificación y mostrar tildes/ñ rotas (mismo síntoma que veníamos parchando con
// repararMojibake, pero esto ataca la causa en vez del síntoma).
function conCharsetUTF8(resultado) {
  if (!resultado || typeof resultado !== "object") return resultado;
  // Mismo arreglo que en football.js: codificamos el body en base64 explícitamente,
  // porque sin isBase64Encoded, texto con tildes/ñ puede llegar corrompido al navegador
  // en funciones estilo Lambda (bug conocido, no específico de este proyecto).
  const bodyStr = typeof resultado.body === "string" ? resultado.body : JSON.stringify(resultado.body);
  return {
    ...resultado,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(resultado.headers || {}) },
    body: Buffer.from(bodyStr, "utf-8").toString("base64"),
    isBase64Encoded: true
  };
}

module.exports = {
  LIGAS_A_ESCANEAR,
  guardarLote,
  extraerMercados,
  normalizarParaMatch,
  resolverClave,
  extraerNombreCompleto,
  extraerPais,
  esIdValido,
  repararMojibake,
  conCharsetUTF8
};
