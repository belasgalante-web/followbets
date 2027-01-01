# FollowBets — notas para trabajar en este repo

## Regla obligatoria: diagnósticos

Antes de crear una función `diagnostico-*.js` nueva, **revisar primero la lista de abajo**
(o correr `ls netlify/functions/diagnostico-*.js` y leer el comentario de cabecera de cada
una) para ver si ya existe una que cubra la necesidad, aunque sea parcialmente. Casi siempre
conviene **extender una existente** (agregarle un endpoint, un parámetro opcional) en vez de
crear una nueva con superposición. Esto ya se pasó por alto más de una vez en esta misma
sesión — no repetirlo.

Cuando de verdad haga falta una nueva, mantenerla en el mismo estilo: comentario de cabecera
explicando qué prueba y por qué, uso documentado con query params de ejemplo, sin tocar el
comportamiento de producción.

## Inventario de diagnósticos (netlify/functions/diagnostico-*.js)

- **diagnostico-basquet-ligas.js** — plan, ligas, partidos del día y estadísticas de equipo de API-Basketball (mismo proveedor, suscripción aparte). `?fecha=&ligas=1`, `?partido=`, `?catalogo=texto`, `?liga=&temporada=`, `?h2h=A-B`
- **diagnostico-buscar-copas.js** — busca IDs de copas (`type:"Cup"`) por nombre de país. `?q=Brazil,France,...`
- **diagnostico-buscar-ligas.js** — busca IDs exactos de ligas por nombre. `?q=Brasil,Ligue 1,...`
- **diagnostico-buscar-partido.js** — busca un equipo puntual entre todos los partidos de un día. `?date=&equipo=`
- **diagnostico-busqueda-jugador.js** — JSON crudo de `/players?search=`. `?q=Messi`
- **diagnostico-contar-resultado.js** — cuenta claves `log:resultado:` en Blobs, paginando bien.
- **diagnostico-cuotas-historicas.js** — confirma si la API todavía tiene cuotas pre-partido de un partido ya terminado. `?equipo1=&equipo2=&fecha=`
- **diagnostico-cuotas-lineas.js** — catálogo de mercados de cuotas (Predictor de Líneas) para un partido no iniciado. `?equipo1=&equipo2=` Desde 21/12, `?fuente=betano&ruta=/...` prueba si la página pública de Betano Argentina responde desde Netlify (estado, señales de bloqueo, JSON embebido).
- **diagnostico-elo.js** — ranking Elo de todos los equipos de una liga en un momento puntual.
- **diagnostico-equipo-id.js** — crudo de `/teams?id=X`. `?id=`
- **diagnostico-jugador-no-jugo.js** — para UN jugador puntual: compara si está en `/fixtures/lineups` (Formaciones) vs si tiene estadísticas en `/fixtures?ids=` (lo que usa la ficha del jugador). Confirma huecos de datos de la API a nivel jugador. `?equipo1=&equipo2=&jugador=&fecha=`
- **diagnostico-jugador-pases.js** — dato crudo de pases de un jugador en un partido puntual. `?fecha=&equipo1=&equipo2=&jugador=`
- **diagnostico-llaves.js** — crudo de cómo la API arma llaves de un torneo de eliminación directa. `?league=&season=&round=`
- **diagnostico-nfl-buscar-equipos.js** — confirma que `/teams?search=` (americano) encuentra equipos NFL/NCAA. `?q=`
- **diagnostico-nfl-campos-jugador.js** — lee partidos YA guardados en Blobs y lista qué estadísticas de jugador tenemos guardadas (sin gastar requests). `?gameId=` o `?todos=1`
- **diagnostico-nfl-crudo.js** — crudo de `/games` (americano) sin procesamiento. `?fecha=&league=`
- **diagnostico-nfl-datos-crudos.js** — crudo de `/games` para un día de temporada vieja. `?fecha=&season=&liga=`
- **diagnostico-nfl-eventos-jugador.js** — confirma si a un evento de touchdown le falta el jugador en la API. `?equipo1=&equipo2=&fecha=`
- **diagnostico-nfl-fecha.js** — confirma si `/games` acepta pedido solo por fecha o necesita league+season.
- **diagnostico-nfl-h2h-resultados.js** — confirma si `&last=`/`&h2h=` funcionan en la API americana. `?team1=&team2=`
- **diagnostico-nfl-historico-estado.js** — estado del backfill NFL: cursor, cantidad de claves por tipo, muestra de cada tipo guardado en el store `nfl-historico`. Desde 25/12, `?liga=ncaa` muestra la base de NCAA (`ncaa-historico`): cursor con el informe de la última corrida, partidos por temporada, planteles y un partido de muestra.
- **diagnostico-nfl-key.js** — confirma que la API_FOOTBALL_KEY autentica también contra la API americana.
- **diagnostico-nfl-partido.js** — forma real de un partido americano (eventos, stats equipo/jugador). `?id=` o `?equipo1=&equipo2=`
- **diagnostico-nfl-posiciones-ncaa.js** — qué campos de conferencia/división trae cada equipo NCAA. `?season=`
- **diagnostico-nfl-posiciones.js** — por qué la tabla de posiciones de un partido americano puede salir vacía (coverage, temporada vigente vs anterior). `?season=`
- **diagnostico-nfl-roster.js** — por qué el Roster de un equipo NFL devuelve 0 jugadores. `?team=`
- **diagnostico-nfl-todos-los-endpoints.js** — pega contra TODOS los endpoints relevantes de la API americana para un partido puntual. `?fecha=&season=&liga=`
- **diagnostico-outliers-goles.js** — lista completa de outliers de un backtest de Goles ya guardado. `?leagueId=&n=`
- **diagnostico-partido-crudo-hoy.js** — igual que diagnostico-partido-crudo.js pero para un partido de HOY que todavía no arrancó. `?equipo1=&equipo2=`
- **diagnostico-partido-crudo.js** — JSON crudo de varios endpoints de un partido puntual (fixture, statistics, **players** ← agregado 2026-09-30, events, lineups, predictions). `?fixtureId=` o `?equipo1=&equipo2=` (busca en vivo). Desde 31/12, `?fuente=espn&liga=eng.1&fecha=AAAAMMDD[,AAAAMMDD]&equipo=` lee el partido de ESPN (estadísticas por jugador y equipo, `&crudo=1` el summary entero) y `?fuente=espn&cobertura=1[&ligas=]` dice en qué ligas ESPN trae estadísticas por jugador (sin usar la API paga). `?fuente=fotmob|fox|sofascore&fecha=&equipo=&jugador=` (o `&url=`) prueba las páginas y datos públicos de FotMob, Fox Sports y SofaScore, sin claves ajenas ni saltar bloqueos (FotMob y SofaScore bloquean desde Netlify, 31/12). `?fuente=comparar&fixtureId=&liga=` pone lado a lado API-Football y ESPN jugador por jugador (en vivo o terminado), y `?fuente=crudo&host=espn|espnweb|espncore|api&ruta=&key=` (clave PROBABLES_KEY) devuelve cualquier ruta cruda de ESPN o de la API.
- **diagnostico-partido-por-id.js** — compara un partido pedido por su propio ID contra el pedido masivo del día (detecta datos más viejos/cacheados en el masivo). `?id=`
- **diagnostico-pick-pendiente.js** — para un pick de Tipster pendiente: compara `/fixtures?ids=` (bulk, 1 solo id), `/fixtures?ids=` con un id inválido al lado (ve si rompe el lote entero), `/fixtures?id=` (singular) y `/fixtures/statistics` (dedicado) — mismo espíritu que diagnostico-jugador-no-jugo.js pero a nivel PARTIDO/equipo en vez de jugador. Desde 07/11 también muestra, por fuente y por equipo, los valores de las estadísticas pedidas (por defecto amarillas y rojas) y las tarjetas de los eventos con su comentario. Desde 14/12, `&half=1` agrega la respuesta cruda de `/fixtures/statistics?...&half=true` (estadísticas por tiempo). `?date=&home=&away=&stats=&half=`
- **diagnostico-predictor-un-partido.js** — corre `calcularPrediccion` para un mercado puntual y devuelve el error completo con stack trace. `?market=&fixtureId=` o `?market=&equipo1=&equipo2=` (busca el partido en vivo, sin tener el ID)
- **diagnostico-standings-crudo.js** — crudo de `/standings` de una liga, sin el filtrado de leyenda que hace football.js. `?league=`
- **diagnostico-stats-rankings.js** — prueba endpoints candidatos para una futura pestaña de rankings (jugadores/árbitros/equipos). `?league=&season=`
- **diagnostico-stats-vivo.js** — compara el estado de un partido (NS/1H/2H/FT) contra sus estadísticas crudas, para ver si solo el estado está desactualizado o también los datos. `?id=`

## Otras notas del proyecto

- Backend: Netlify Functions + Netlify Blobs. Frontend: `index.html` (single file).
- El usuario (Daniel) trabaja solo desde el celular — no tiene computadora. Los links van
  siempre en texto plano, completos (con el dominio `https://followbets.netlify.app/` ya
  puesto, nunca un placeholder), y los pasos que requieren acción suya van numerados.
- Deploy (desde 18/12/2026): el código vive en GitHub, `belasgalante-web/followbets`, rama
  `main`, y Netlify despliega solo con cada push. Claude hace commit + push; Daniel ya no sube
  zips. Antes de cada push: `node --check` sobre cada archivo backend tocado y sobre el
  `<script>` inline de `index.html` (extraído a un archivo temporal). Cada push = un deploy =
  créditos de Netlify: agrupar los cambios en tandas y pushear una vez por tanda.
- Textos de aclaración en la app (notas, avisos tipo "solo publicamos…", explicaciones de cómo
  se ordena algo): SIEMPRE al pie de la pantalla o de la lista, debajo del último elemento, en
  letra chica. Nunca arriba (regla de Daniel, 23/12/2026).
- Tipsters (24/12/2026): las notas al pie de Picks y Ranking dicen qué picks entran y cuáles no. Desde el 25/12/2026
  es un texto fijo escrito por Daniel, en `tpaNotaPie()` (lo usan las dos pantallas; Ranking suma arriba la línea de
  "Ordenado por…"). Si cambia un criterio de `tpaStats`/`tpaMetricas` o de la tarea que carga los picks, avisarle a
  Daniel y actualizar ese texto en la misma tanda.
  Períodos 7 días / 30 días / Histórico (27/12, Daniel) en Ranking y en el perfil (`tpaStats`: `per.d7/d30/hist` y `listas`).
  Perfil = opción C del lienzo (27/12): selector de período, unidades en grande con curva (`tpaCurva`), acierto y Yield con
  barrita (`tpaPerfilNumeros`) e historial en línea de tiempo con las unidades de cada pick (`tpaPerfilFilaHist`).
  Ranking ordenable por Yield, Unidades o % de acierto (`TPA_ORDENES`), por defecto Unidades (Daniel, 26/12);
  desde el 27/12 por Yield o % de acierto solo tienen posición los tipsters con 4+ apuestas resueltas en el período
  (`TPA_MIN_RANKING_TASA`), y hay período "Hoy" (picks resueltos hoy en hora ARG, por el inicio del último partido;
  `per.hoy`) que se muestra solo por Unidades; el perfil del
  tipster dice desde qué fecha hay picks suyos (el `publicadoEn` más viejo de los que cuentan). ROI no va aparte porque con estos datos da igual
  que el Yield. El "+" de nuevo pick se sacó: el admin publica un pick al final del registro de una apuesta
  (`ofrecerPublicarComoPick`), como Belicosis.
  Desde el 25/12/2026 (regla de Daniel): `picks.js` rechaza todo pick sin cuota (>1), suelto o combinada, y las
  selecciones de tipsters `tg-` sin partido (homeName/awayName, salvo `futuro`). Los sin cuota guardados antes se
  ocultan en la app (`pickTieneCuota`). En cada línea de un pick va siempre el partido a la izquierda (`textoAlcanceLeg`,
  también para jugador; si falta, `equiposDeLeg` lo toma del partido ya pedido) y el pronóstico a la derecha.
  En las combinadas (27/12, Daniel): una línea arriba con el partido y otra abajo con el pronóstico; varias
  selecciones del mismo partido llevan el partido una sola vez (`gruposLegsPorPartido`).
  Bandera de la liga en el tarjetón y el detalle (27/12): si el partido no empezó, sale de la lista de Games del día
  (`tpaPartidoDeGames`; si ese día no está cargado, `tpaPedirDiaGames` pide fixtures-dia-cache una vez). El selector de
  tipsters conserva su scroll al re-dibujarse. Admin: el resultado de un pick se corrige con 4 botones (`admResOpciones`).
- TIROS TOTALES DE JUGADOR de fútbol OCULTOS (30/12/2026, Daniel): API-Football no le cuenta al jugador los tiros que le
  bloquean (en el equipo sí: total = al arco + afuera + bloqueados; lo de los jugadores suma solo al arco + afuera) y las
  casas sí los cuentan. Con `OCULTAR_TIROS_JUGADOR_FUTBOL` (index.html) no se muestran en Plantel, pestaña Jugadores,
  Estadísticas → Jugadores, ficha del jugador ni bankers (`jf_tiros` comentado en `lib/bankers-extra.js`), y
  `statJugadorFutbolSolo` devuelve null: apuestas y picks de ese mercado quedan para marcar a mano. Tiros al arco sí
  coinciden y siguen. Los tiros del EQUIPO no tienen el problema. Para volver, la llave en false y descomentar jf_tiros.
  Las dos tareas de picks (:22 y :52) los siguen cargando como `jugador` pero los marcan "(a mano)" en el mensaje del bot.
- BASE PROPIA DE JUGADORES DE FÚTBOL desde ESPN (31/12/2026, pedido de Daniel; tanda 0 de la migración de jugadores
  a ESPN, ver la auditoría "FollowBets: auditoría API-Football vs ESPN (fútbol)"). Supabase `followbets-datos`, tablas
  `fut_liga`, `fut_partido` (id de ESPN; `completo` = trae tiros/faltas por jugador, si no son solo goles y tarjetas;
  `api_fixture_id` para unir con API-Football; `cerrado`), `fut_jugador` (`foto` de API-Football por nombre),
  `fut_jp` (fila por jugador y partido: titular, entro/salio, reemplaza, g a t ta fc fr am ro off ataj gr), `fut_carga`.
  RLS sin políticas: se escribe y lee solo por RPC (`fut_guardar`, `fut_estado`, `fut_para_releer`, `fut_ligas_guardar`,
  `fut_carga_avance`, `fut_carga_estado`; la clave es PROBABLES_KEY, guardada como sha256 en `fut_config`).
  `lib/fut-jugadores-comun.js` (LIGAS_FUT = las 151 competiciones con jugadores en ESPN, `convertirSummary`),
  `fut-jugadores-background.js` (relee a los 10' del final y al día siguiente; suma lo de ayer/hoy; historial desde
  1/1/2025 de a 45 días), `fut-jugadores.js` (programada cada 15') y `fut-jugadores-estado.js` (resumen; `?iniciar=1&key=`).
  Decisión de Daniel: TODO lo de jugadores sale de ESPN (vivo y terminado); partidos, equipos, árbitros, estadísticas de
  equipo y por tiempo siguen en API-Football. Fotos de jugador: de la API, buscadas por nombre.
  Tanda 1 (31/12/2026): enlace API ↔ ESPN en Supabase — `fut_enlace` (fixture de la API → partido de ESPN),
  `fut_equipo` (equipo ESPN → API, se queda con el que más veces coincidió), `fut_liga_api` (liga API → competiciones
  ESPN, puede ser más de una). Los arma `fut-jugadores-background` (paso 3: ayer/hoy con games-cache + scoreboards;
  historial de a 4 días por corrida con 1 pedido a la API por día, cursor `enlace-cursor` en el store `fut-jugadores`,
  solo días ya cargados en el 90% de las ligas). Emparejar y convertir: `lib/fut-enlace.js` (hora ±15' + nombres o
  equipo ya enlazado; `aPlayersApi` devuelve la forma de `players` de API-Football con `cambios` ya armados).
  Ids de jugador en la app = 3.000.000.000 + id de ESPN (`idApp`/`idEspn`). Lectura para la app: `fut-datos.js`
  (`action=partido|partidos|equipo|jugador|buscar|plantel|mapa`; vivo = summary de ESPN, cerrado = base; un partido sin
  enlace se busca una vez en el scoreboard y queda guardado). RPCs de lectura públicas: `fut_lee_partidos`,
  `fut_lee_equipo`, `fut_lee_jugador`, `fut_buscar_jugador`, `fut_plantel`, `fut_mapa`, `fut_partidos_rango`.
  SQL en `supabase/fut_enlaces.sql`.
  Tanda 2 (31/12/2026, versión de prueba): llave `JUGADORES_ESPN` en index.html → `JUG_ESPN` ('&jug=espn') en
  stats-multi, match-detail (ficha y vivo), team-squad y search-player; football.js responde con `lib/fut-datos-comun.js`
  (`reemplazarPlayers`, `plantelApi`, `buscarApi`; player-info con id ≥ 3e9 → `fichaApi`). Liga sin ESPN = `players` vacío
  (`jugadoresFuente: "sin-espn"`). Tiros totales vuelven (`OCULTAR_TIROS_JUGADOR_FUTBOL = !JUGADORES_ESPN`).
  `adjuntarCambiosFutbol` respeta los cambios de ESPN. Formaciones y eventos siguen con ids de la API: al tocar un
  jugador, `futIdEspnDesdeApi` lo busca por nombre entre los jugadores de ESPN del partido.
  Tanda 3 (31/12/2026, versión de prueba): picks-datos guarda los partidos de fútbol con clave `fute:` (stats-multi
  &jug=espn, con `cambios`); un pick de jugador cargado con id de la API (< 3e9) sigue con `fut:` (jugadores de la API,
  `tipsterEvalApi`) y Tiros totales de esos queda a mano. `picks-datos-comun` pide a `DEPLOY_URL` (la versión de prueba
  usa su propio football.js). Apuestas: `futTraducirApuestasViejas` pasa una vez las de jugador de fútbol (activas y
  pendientes del historial) al id de ESPN con `fut-datos?action=traducir` (`jugadorIdApi` guarda el viejo). Bankers de
  jugadores de fútbol (VERSION 5 de bankers-extra): planilla de titulares desde Supabase (`fut_planilla`, blob
  `jug:futbol-espn:{liga}`, equipos ESPN pasados a la API al leer), histórico `bt:jug:futbol-espn`, vuelven los remates
  y se sacaron las entradas; se resuelven con los jugadores de ESPN (`FD.partidos`). Ranks: stats-dashboard con
  &jug=espn arma goleadores, asistencias y amarillas con `fut_ranks` (misma forma de la API).
  CORTE hecho el 31/12/2026 (PR #58): las dos tareas de picks (:22 y :52) usan `team-squad&jug=espn` y ya no marcan
  "(a mano)" los Tiros totales.
  Regla de 3 años (1/1/2027, Daniel): SOLO las filas por jugador (fut_jp, nba_jugador_partido, ncaa_jugador_partido)
  se guardan 3 años; partidos y estadísticas de equipo quedan completos. RPC `jugadores_recortar(clave, max)`, que la
  carga (`fut-jugadores-background`, paso 0b) llama una vez por mes (blob `recorte-mes`). Después de un borrado grande
  hace falta compactar a mano (VACUUM FULL) para que baje el tamaño de la base.
  Nacionalidad, bandera y edad (1/1/2027): `plantelEspn(liga, equipoEspn)` en `lib/fut-datos-comun.js` (roster de ESPN,
  blob `plantel-espn:{liga}:{equipo}`, 7 días); match-detail (&jug=espn) los agrega a cada jugador (`player.flag`,
  `nationality`, `age`) y `fichaApi` a la ficha. Estadísticas → Jugadores de fútbol rediseñada (`FUT_ST_CATS`: Ataque,
  Atajadas, Disciplina; `dpStFutCabecera`, clases `st-fut*`). Ficha del jugador de fútbol = opción B del lienzo
  (`jugLineasHtml`/`jugSublinea`, sin Rating ni dorsal).
- Si Daniel pide el zip igual (respaldo), SIEMPRE se llama `followbets-netlify.zip`.
- Respaldo de mis datos (29/12/2026, pedido de Daniel): en iPhone la app instalada guarda todo (apuestas, Bank, escaleras,
  favoritos, admin) en un espacio propio que se borra al quitarla de la pantalla de inicio, y el ícono solo se actualiza
  quitándola y volviéndola a agregar. Menú del perfil → "Respaldo de mis datos": sube todas las claves `rt_…` y
  `calFavColores` (gzip + base64) a `respaldo.js` (store `respaldos`, clave `r:{CODIGO}`) y da un código de 8 caracteres
  (`ABCD-EFGH`); "Restaurar" lo busca, muestra un resumen, reemplaza esas claves y recarga (`restaurandoRespaldo` frena
  `guardarEstado` mientras tanto). Si se agrega una clave nueva a `guardarEstado`, entra sola (va por prefijo).
- Cuando se agrega, borra o cambia un diagnóstico, actualizar el inventario de este archivo
  (tanto en el zip como en el documento CLAUDE.md del proyecto) en la misma tanda.
- NBA (24/12/2026): no usa API-Football. `netlify/functions/nba.js` (+ `lib/nba-comun.js`) lee en vivo
  de ESPN (fuente pública no oficial) y el historial 2009-10 → hoy del proyecto de Supabase
  `followbets-datos` (funciones `nba_previa`, `nba_equipo`, `nba_jugador` y `nba_buscar`, solo lectura; se actualiza sola a las 11 y 15 h). Ids con
  prefijo `basquet-`; en `index.html` todo lo propio empieza con `nba` (bloque "NBA (básquet)").
  Las URLs de `nba` van SIN `&_=Date.now()`: la copia compartida del CDN depende de eso.
  Si se agrega un parámetro nuevo a la función, sumarlo a `Netlify-Vary`.
  Apuestas: mercados con tipo propio `nba_…` (los puntos de equipo son `Points`); `esPorCuartos(p)` =
  americano o NBA. Seguimiento: `aplicarResultadoAFixtureBasquet`, un pedido `action=partido` por
  partido. Por cuarto/mitad solo hay puntos (la 2ª mitad y el 4º van sin alargue). Jugador que no
  entró = "Sin dato", se marca a mano. Ficha de equipo, favoritos y buscador: `action=equipo` y
  `action=buscar`. Ficha de jugador (`abrirPantallaJugadorNBA`, `action=jugador`): Líneas, Partidos y
  Temporadas. Picks de Tipster con NBA: los evalúa la app (`tipsterEvalNBA` + `nbaFichaAPartido`),
  igual que fútbol y NFL; `picks.js` solo los guarda.
- NCAA de básquet masculino (24/12/2026): usa la misma función `nba.js` y el mismo bloque de `index.html`
  que NBA (`_deporte:'basquet'`). Sus ids llevan 1.000.000.000 sumado (`basquet-1000000150`), también en
  la base: `esNcaaId` / `ligaDe` dicen la liga. Historial desde 2022-23 en tablas `ncaa_…` del mismo
  Supabase (función `ncaa-sync`, por partes; todos los días la parte `diario`). Dos tiempos: el 1º viaja como
  estado Q1 y el 2º como Q3, y `nbaFichaAPartido` acomoda los puntos igual. Games muestra solo partidos con
  top 25, March Madness o favoritos hasta tocar "Ver todos" (`ncaaRecortar`). La lista de los 365 equipos con
  su conferencia (`NCAA_EQUIPOS`) está escrita en `index.html`: revisarla cada noviembre. Bankers: solo partidos con top 25
  (RPC `ncaa_bankers`, histórico `ncaa_banker_hist`, se rearma los lunes).
- Otras ligas de básquet (24/12/2026): `basquet-ligas.js` + `lib/basquet-ligas-comun.js`, misma forma que
  `nba.js`. Euroliga y EuroCup salen de su API oficial (sin clave ni tope; ids desde 3.000.000.000). Las
  demás (FIBA, España, Argentina, Turquía, Grecia, Italia, Francia, Brasil, Uruguay) de API-Basketball con el
  plan GRATIS: 100 pedidos por día y solo ayer/hoy/mañana (ids desde 2.000.000.000). Nunca agregar pedidos
  sin pasar por `pedirApi`, que lleva la cuenta (`?action=estado`).
  Historial y clubes del buscador se arman con lo que va apareciendo desde el 23/12/2026. En sus estadísticas
  los tiros de campo vienen sin los triples: `estadisticasApi` los suma. Sin jugadores, por decisión de Daniel. No se muestra
  ninguna liga sin historial: las visibles están en `LIGAS_VISIBLES`. La Liga Nacional (18)
  se publicó el 29/12/2026 y se APAGÓ el 30/12 en toda la app: API-Basketball da finales equivocados y los corrige horas
  después. No prenderla sin una fuente de resultados confiable y OK de Daniel (`LIGA_NACIONAL_VISIBLE` en index.html y
  `LIGAS_VISIBLES`). REGLA de Daniel: una liga visible se muestra en TODAS las solapas por igual (Games, ligas principales,
  buscador, Ranks, Posiciones); si no puede estar en todas o sus resultados no son confiables, queda apagada en todas. Pasado mañana
  en adelante sale de `calendario()` (clave `sin-resultado`, armada con los cruces), que `basquet-historial` refresca: la semana que viene y lo
  jugado que no quedó archivado. El plan cuenta ayer/hoy/mañana en UTC: a las 21 h de acá deja de dar el de ayer; en vivo
  se pide cada 5, 8 o 15 minutos según lo gastado. Posiciones se calcula con los resultados (% de victorias).
  `basquet-historial.js` lo va juntando (Argentina, España y Brasil) con los cruces de cada par de equipos;
  avance en `basquet-ligas?action=estado`. Prender una liga solo con su historial completo y OK de Daniel.
- MLB publicada pero OCULTA (`BEISBOL_VISIBLE=false`; `mlb-guardar` comentada en netlify.toml) hasta que se confirme la temporada 2027.
- MLB (24/12/2026): `mlb.js` + `lib/mlb-comun.js`. En `index.html` viaja como una liga más de básquet
  (`_deporte:'basquet'`, ids desde 4.000.000.000, `esMlbId`) con botón propio (`beisbol`); las dos comparten la
  lista del día y `basquetVisibles` muestra solo la del deporte prendido. Historial 2020–2026 en
  `lib/mlb-historial.json`, hecho con los game logs de Retrosheet (github.com/chadwickbureau/retrosheet), que piden
  citarlos: no sacar `MLB_NOTA`. Partidos nuevos y vivo: ESPN (que rechaza los pedidos hechos desde Supabase). Sin
  jugadores, salvo el nombre del abridor. `mlb-guardar.js`
  (cada hora) suma los terminados al blob `mlb/nuevos`, abra alguien la app o no, y se pone al día solo si estuvo
  parado; avance en `mlb?action=estado`. Posiciones se calcula con historial + guardados.
- Tenis (24/12/2026): `tenis.js` + `lib/tenis-comun.js`, ATP y WTA, singles, con clasificación. Viaja como una liga más
  de básquet (ids desde 6.000.000.000, `esTenisId`, botón `tenis`); los "equipos" son los jugadores, el escudo es la
  bandera, `goals` son los sets y los games de cada set van en `_nba.cuartosLocal/cuartosVisitante` con `tb`. Todo
  sale de ESPN: NO trae aces, breaks ni dobles faltas. Historial desde 2020 en blobs `tenis` (`a:{año}`, un blob
  entero por año); `tenis-guardar.js` (cada hora) carga el año que falte o suma lo terminado; avance en
  `tenis?action=estado`. Apuestas: Ganador va por sets; games y hándicap usan `p.games`; por retiro quedan sin dato.
  Sin fotos de jugadores (decisión de Daniel, 24/12): bandera + apellido en vertical bajo cada barra (`tenisApellido`).
  Filtros propios (`tenisFil`, uno por solapa): formato Todos/3/5 sets en H2H y Líneas (solo ATP) y Grand Slams/Todos
  también en Resultados (`tenisEsGS`, por nombre del torneo, sin clasificación).
  Pestaña H2H en la ficha del jugador (24/12/2026, `tenisH2HCargar`/`tenisH2HRender`): `tenis?action=rivales&id=` trae todos
  sus partidos del historial; la app los agrupa por rival (récord, racha actual, cruces al tocar) y suma los recién
  terminados de `action=equipo`. Orden: más enfrentamientos primero, empate por cruce más reciente.
- Fútbol americano por ESPN (25/12/2026): todo pedido pasa por `pedirAmericano(ruta, headers)` de
  `lib/nfl-fuente.js`, que recibe la ruta de la API paga y contesta con su misma forma, traducida de ESPN en
  `lib/nfl-espn.js` (NFL y NCAA). Nunca llamar directo a api-sports desde otro archivo. Volver atrás: `FUENTE_NFL` o
  `FUENTE_NCAA` = "api" (la API paga quedó apagada, no borrada, por decisión de Daniel). Desde el 26/12/2026 sin respaldo
  automático: si ESPN no contesta, esa liga queda vacía; un partido viejo fuera de las tablas de ids (Division II/III)
  queda sin datos. Escudos de NFL y NCAA y fotos de jugadores también de ESPN (`logoNfl` en `index.html`, `SIGLA` y
  `fotoDeIdApp` en `lib/nfl-espn.js`); `football.js` cambia al responder las fotos y escudos guardados en la base con la
  dirección de API-Sports (`imagenesAEspn`, con las tablas de ids al revés).
  Las únicas que llaman a la API paga son las herramientas manuales `nfl/ncaa-ids-armar-background` y los diagnósticos.
  Ids: partidos, equipos y jugadores conservan el de siempre con las tablas `ids-*` del blob `nfl-espn`. Las arman
  `nfl-ids-armar-background` y `ncaa-ids-armar-background` (?planteles=1), que solo agregan y dejan un informe. Los nuevos
  usan el de ESPN: NFL partidos ≥ 1e8 y jugadores 1e9 + id; NCAA partidos 1e9 + id, jugadores 2e9 + id, equipos 1e6 + id.
  No borrar esas tablas: se perdería el enlace con historial, favoritos y apuestas.
  ESPN no acepta rangos de fechas: el calendario de NFL se pide por semana (`cal3:{temporada}`, 6 h) y el de NCAA por
  equipo (`ncaa-eq1:{equipo}:{temporada}`). La temporada es la del año en que arranca hasta julio (`temporadaVigente`).
  Los fumbles forzados salen del relato. NCAA: solo Division I (FBS y FCS); no tiene historial de jugadores ni Predictor.
  Los 49 partidos de NFL con alargue de 2022 a 2024 se cargaron a mano el 25/12/2026 y se recalculó el Elo.
- **Ficha de americano en vivo** (26/12/2026): el ciclo de cada minuto trae solo la pestaña abierta; al cambiar a
  Resumen o Estadísticas, `dpIrATab` pide los datos en el momento. Los TD de defensa y equipos especiales dicen la
  jugada (fumble recuperado, intercepción devuelta…); si ESPN no da el nombre, la jugada va de título.
- Líneas bankers: dos listas que `seguras.js` junta. Equipos de fútbol y NFL: `lib/seguras-generar.js`
  (`dia:{fecha}`). NBA (partido, equipo, jugador) y jugadores de fútbol y NFL: `lib/bankers-extra.js`
  (`dia-extra:v{VERSION}:{fecha}`), que arma la función de fondo `bankers-extra-background.js`; la dispara
  `seguras-diario.js` a las 17 h o `seguras.js` si al abrir la app falta. Toma la línea más alta que
  históricamente se cumplió ≥80%; cada línea trae su histórico en `esp`. El de NBA está en Supabase
  (`nba_banker_hist`, se rearma los lunes; los mínimos de jugador están repetidos ahí).
  Los Blobs son los mismos en la versión de prueba y en producción.
  Jugadores de NFL (24/12/2026, versión 4): cada línea se contrasta con la defensa rival (últimos 10 partidos
  del rival, lo que le permitió al jugador del mismo rol del otro equipo; el rol es el puesto habitual del
  jugador en su equipo en pases completos, acarreos, recepciones, toques, tackles o sacks). Da la segunda fila
  de fichas, la etiqueta y el % esperado por `mercado|racha|etiqueta` (si no llega a 100 casos, sin etiqueta).
  Histórico en `bt:jug:nfl:v{VERSION}`. Medición: `seguras?solo=nfl-rival&fecha=`.
- Estadísticas de uso (24/12/2026, v3 de la pantalla): `trackeo-evento.mjs` es función v2 (lee `context.geo`;
  la IP no se guarda) y en cada apertura guarda país, provincia, modo (instalada/navegador), equipo y origen.
  También registra `partido` (deporte|liga) y `busqueda` (tipo|nombre elegido). `trackeo-admin.js` resume por día en
  `resumen:<fecha>` del store nuevo.
  El id del dispositivo tiene respaldo en la cookie `fb_disp` (HttpOnly, 400 días) que pone `trackeo-evento`: si
  llega, manda la cookie y el frontend readopta ese id en `rt_device_id`. No se registran robots (user agent,
  incluido Claude-Agent y `node`) ni pedidos desde vistas previas o links fijos de deploy (`*--followbets.netlify.app`):
  el robot de Netlify abre cada deploy y cada uno contaba como dispositivo nuevo. Reinicio a cero (24/12/2026, pedido
  de Daniel): eventos y resúmenes nuevos van al store `trackeo-uso-v2`; lo del 01/10 al reinicio queda archivado sin
  tocar en `trackeo-uso` (para volver atrás, leer ese store).
  La pantalla ya no tiene selector Dispositivos/Visitas: muestra dispositivos, y las visitas en su recuadro y el horario.
- Base propia de NCAA fútbol americano (25/12/2026, pedido de Daniel): store `ncaa-historico`, partidos terminados de
  Division I desde la temporada 2023 (Daniel: más atrás no suma, los planteles universitarios cambian mucho), todo de
  ESPN con 1 pedido (summary) por partido. Mismo esquema que `nfl-historico` pero liviano (sin índices por jugador ni
  buscador). Posición de cada jugador en `pos-eq:{equipo}:{temporada}` (plantel de ESPN). La carga la hace
  `ncaa-historico-background` (la dispara `ncaa-historico` cada 4 h, decisión de Daniel: no hay apuro): sigue temporada
  por temporada y, completa, suma los partidos nuevos de la vigente. Los índices `equipo:`/`liga-temporada:` se llevan en memoria
  y se escriben al final de cada temporada: releerlos después de cada lote perdía partidos (Blobs devuelve la versión
  vieja un rato). `?reindexar=1` los rearma desde los `partido:`; `?reiniciar=1` revisa de nuevo todas las temporadas.
  Primera carga completa el 25/12/2026: 6.614 partidos (unos 1.600-1.700 por temporada, FBS y FCS).
- Pestaña Jugadores de NFL y NCAA (25/12/2026, opción A): `football?action=americano-jugadores&home=&away=&liga=1|2`
  lee la base de cada liga (guardado 2 h en `cache-jugadores:`; `&fresco=1` lo recalcula). Frontend `nflRenderJugadores`
  (formato de NBA + gráfico azul de la defensa rival). El orden del puesto (WR2, TE1) sale del uso en los últimos 6
  partidos del equipo; en la defensa se toma, en cada partido del rival, al jugador de ese puesto que quedó en el mismo
  lugar en el mercado elegido. Sin posición conocida se deduce de lo que hizo (no distingue WR de TE). La vieja
  `nfl-matchup-jugadores` queda sin uso.
- Pestaña Jugadores de fútbol (26/12/2026, pedido de Daniel): después de Líneas, solo antes del partido, formato de NBA
  sin datos del rival. No pide nada nuevo: arma el plantel con los últimos 20 partidos que ya trae Líneas
  (`dpCargarLineas2`, `players` de stats-multi); por jugador, sus últimos 10 jugados. Mercados `DP_JUG_MERCADOS`: Goles,
  Asistencias, Tarjetas (amarillas + rojas), Remates, Al arco, Faltas recibidas y cometidas; Atajadas solo para
  arqueros (van al final de la tira). Funciones `dpJug*` / `dpRenderJugadores`.
- Estadísticas → Jugadores (26/12/2026, pedido de Daniel): selector Equipos | Jugadores en Estadísticas de fútbol
  (opción B: Ataque, Pases, Defensa, Disciplina; arquero aparte; punto verde = en cancha, sale de los cambios) y de
  NFL/NCAA (opción A: Pases, Carreras, Recepciones, Defensa, Pateo). Funciones `dpSt*` (estado por partido en
  `dpStJug`), `dpRenderEstadisticas` y `nflRenderEstadisticas` (las de equipos pasaron a `…Equipos`). En vivo, NFL
  pide también `players` si esa vista está abierta. **Destacados se quitó en todos los deportes** (filtro en
  `tabsDisponibles`); su código quedó sin uso.
- Picks publicados como link (26/12/2026, regla de Daniel): `telegram.js` devuelve en cada mensaje `vistaPrevia`
  ({sitio, url, titulo, texto, foto}) cuando trae un link con vista previa (ej. un posteo de X), y `action=foto` baja la
  imagen de esa vista previa si el mensaje no tiene foto propia. Todo sale de Telegram: no se entra a X. Las dos tareas
  de picks (:22 y :52) cargan el pick que haya en la vista previa, con origenTg del mensaje del link.
- Mercados de jugador de fútbol en picks (26/12/2026, pedido de Daniel): las tareas de picks ya no los cargan "a mano";
  van como `categoria:"jugador"` con `jugadorId` del plantel (`team-squad`) y los resuelve `statJugadorFutbol`
  (Goals, Assists, Total Shots, Shots on Goal, Cards, Fouls = cometidas, Fouls Drawn = recibidas, Goalkeeper Saves).
  "Ambos equipos reciben tarjeta" va como `ambos_equipos` con tipo `Cards`. `picks.js` (`update`) acepta `cambios.legs`
  con la misma cantidad de selecciones, para corregir picks ya cargados.
- Regla de sustitución (26/12/2026, pedido de Daniel, como Betsson/Bet365/Betano): en mercados de jugador de fútbol de
  tiros, tiros al arco, faltas cometidas/recibidas y tarjetas (`TIPOS_SIGUE_SUPLENTE`), si el jugador sale, lo de su
  reemplazo (y del reemplazo del reemplazo) se suma. `adjuntarCambiosFutbol(players, events)` deja en cada grupo de
  players `.cambios=[{sale, entra}]` (el que entra se reconoce por games.substitute); lo usan `aplicarResultadoAFixture`
  (Bets) y `pseudoPartidoDesdePick` (picks). Goles, asistencias y atajadas, solo del jugador.
- Resultados de picks en el servidor (26/12/2026, pedido de Daniel: todos ven lo mismo, sin una consulta a la API por
  usuario): `picks-datos-vivo` (programada cada 2 min) mira los picks y, solo si hay partidos empezados sin terminar,
  pide sus datos (fútbol por stats-multi en lotes de 20; americano por fixtures-dia-americano + match-detail-americano;
  NBA/NCAA básquet por nba?action=partido) y los guarda en el store `picks-datos` (`fut:`/`am:`/`nba:` + `indice`).
  Un partido terminado se sigue pidiendo 10 minutos más (Daniel: remates, offsides o tarjetas del final la API los
  publica tarde; `fin` en el índice, `cerrado()`) y después no se vuelve a pedir; uno con más de 8 h sin terminar, como mucho una vez por hora. La app lee
  con POST a `picks-datos` (`evaluarTodosLosPicks`, solo partidos ya empezados); si falta algo, esa función lo pide una
  vez y lo guarda. `refrescarPicksEnVivo` relee cada 2 min con Picks a la vista, al volver a la pestaña o a la app.
  Lógica común en `lib/picks-datos-comun.js` (recorta cada partido de fútbol a lo que usa la app).
  Picks de 1er y 2do tiempo (28/12, Daniel): `pseudoPartidoDesdePick` lleva el marcador del entretiempo y de los 90' y
  `stats1h/stats2h`; para las líneas por tiempo que no son goles (`legNecesitaMitad`, como `usaStatsPorTiempo`) el servidor
  pide stats-multi con `&half=` (índice `mit`; un partido ya cerrado sin esos datos se pide una vez más). Algunas ligas
  chicas no traen estadísticas por tiempo: esos quedan para marcar a mano.
  Admin (28/12): arriba de Picks, aviso "N picks para marcar" (`tpaPicksParaMarcar`: terminados sin resultado, sin
  contar el hándicap que termina en la línea, `tpaLegEsPush`); al guardar una corrección se aplica en la copia local.
  En el perfil, un pick terminado sin resultado dice PENDIENTE y no cuenta como anulado.
- Ranks con más ligas (29/12/2026, pedido de Daniel: sumar deportes SIN cambiar el formato de fútbol y NFL). `STATS_PAISES`
  suma NCAA fútbol americano (misma portada y función que NFL, `nfl-stats-dashboard?liga=ncaa`), NBA, NCAA básquet, Euroliga,
  Liga Nacional, ATP y WTA. Básquet y tenis los dibuja `renderStatsPortadaLiga` con los componentes de siempre; todas mandan
  la forma de `lib/ranks-comun.js` (`nba?action=ranks&liga=`, `basquet-ligas?action=ranks&copa=E|18`, `tenis?action=ranks&circuito=`).
  NBA y NCAA salen de las funciones `nba_ranks` y `ncaa_ranks` de Supabase (jugadores con 60% o más de los partidos). NCAA
  fútbol americano: solo FBS, resultado guardado en `ranks:{temporada}` de `ncaa-historico`, se recalcula al sumar partidos; el
  rating de QB es la fórmula de la NCAA (15+ pases por partido). Euroliga y Liga Nacional: solo equipos;
  Ranks no gasta pedidos. Una liga nueva = una fila en
  `STATS_PAISES` con `url`.
