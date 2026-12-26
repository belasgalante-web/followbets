// Lectura de canales de Telegram con la cuenta de Daniel (22/12, pedido de Daniel): para levantar
// solos los picks que publican tipsters en canales (también privados, a los que Daniel ya está
// unido). Usa la API oficial y gratuita de Telegram para cuentas de usuario (MTProto, librería
// GramJS). Las credenciales (api_id / api_hash de my.telegram.org) y el código de inicio de sesión
// los carga Daniel desde la app (pantalla "Conectar Telegram", se abre con
// https://followbets.netlify.app/#tg=<PROBABLES_KEY>); Claude nunca los ve. La sesión queda en
// Blobs (store "telegram", clave "sesion") y solo la usa esta función, para LEER.
//
// Todas las acciones piden key = PROBABLES_KEY (POST JSON o ?key=).
//   POST {action:"enviar-codigo", key, apiId, apiHash, telefono}  → Telegram manda el código a la app
//   POST {action:"conectar", key, codigo, password?}               → guarda la sesión
//        (si la cuenta tiene verificación en dos pasos responde {necesitaPassword:true})
//   GET  ?action=estado&key=                                        → {conectado, usuario}
//   GET  ?action=canales&key=                                       → canales a los que está unido
//   GET  ?action=mensajes&key=&canal=<link t.me/+..., @usuario o id>&desde=<id>&limite=30
//        → {canal:{id,titulo}, mensajes:[{id, fecha, texto, foto:bool}]} (más nuevos primero)
//   GET  ?action=foto&key=&canal=&id=<msgId>                        → la imagen del mensaje (JPEG)
//   GET  ?action=desconectar&key=                                   → cierra la sesión en Telegram
// Canales seguidos (22/12): la tarea horaria del bot de picks lee lo nuevo de cada uno.
//   POST {action:"seguir", key, canales:[id,…]}  → los guarda con el cursor en el último mensaje
//        actual (no levanta lo viejo). canales:"todos" = todos los canales a los que está unido.
//   POST {action:"pendientes", key}              → mensajes nuevos (más viejos primero) de cada canal
//        seguido: {canales:[{id,titulo,mensajes:[…]}]}. Un canal al que Daniel se unió y que todavía
//        no estaba en la lista se suma solo, levantando los mensajes de HOY (desde 00:00 de Buenos Aires).
//   POST {action:"marcar", key, canal:id, ultimo:msgId} → avanza el cursor de ese canal
//   GET  ?action=seguidos&key=                   → la lista con sus cursores
const { getStore, connectLambda } = require("@netlify/blobs");
const { TelegramClient, Api } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { computeCheck } = require("telegram/Password");


// Vista previa de un link (26/12/2026, Daniel): hay tipsters que publican el pick como link a su posteo de X y
// Telegram arma la vista previa (título, texto e imagen) en sus propios servidores. La leemos con la misma
// conexión oficial: no se entra a X. La imagen de la vista previa se baja con action=foto, igual que una foto.
function vistaPrevia(m) {
  const w = m.media && m.media.webpage;
  if (!w || !(w.title || w.description || w.photo)) return null;
  return { sitio: w.siteName || null, url: w.url || null, titulo: w.title || null, texto: w.description || null, foto: !!w.photo };
}
function mensajeJson(m, conGrupo) {
  const prev = vistaPrevia(m);
  const fotoPropia = !!(m.media && (m.media.photo || (m.media.document && /image/.test(m.media.document.mimeType || ""))));
  const o = { id: m.id, fecha: new Date(m.date * 1000).toISOString(), texto: m.message || "", foto: fotoPropia || !!(prev && prev.foto) };
  if (prev) o.vistaPrevia = prev;
  if (conGrupo) o.grupo = m.groupedId ? String(m.groupedId) : null;
  return o;
}

exports.handler = async function (event) {
  connectLambda(event);
  const store = getStore("telegram");
  const q = event.queryStringParameters || {};
  let b = {};
  if (event.httpMethod === "POST") { try { b = JSON.parse(event.body || "{}"); } catch (e) { return respond(400, { error: "JSON inválido" }); } }
  const p = { ...q, ...b };
  if (!process.env.PROBABLES_KEY || p.key !== process.env.PROBABLES_KEY) return respond(401, { error: "Clave incorrecta" });

  let client = null;
  try {
    const action = p.action;

    if (action === "enviar-codigo") {
      const apiId = Number(p.apiId), apiHash = String(p.apiHash || "").trim(), telefono = String(p.telefono || "").replace(/[^\d+]/g, "");
      if (!apiId || !apiHash || !telefono) return respond(400, { error: "Faltan api_id, api_hash o teléfono" });
      client = nuevoCliente(apiId, apiHash, "");
      await client.connect();
      const r = await client.sendCode({ apiId, apiHash }, telefono);
      await store.setJSON("pendiente", { apiId, apiHash, telefono, phoneCodeHash: r.phoneCodeHash, sesion: client.session.save(), creado: new Date().toISOString() });
      return respond(200, { ok: true, porApp: !!r.isCodeViaApp });
    }

    if (action === "conectar") {
      const pend = await store.get("pendiente", { type: "json" }).catch(() => null);
      if (!pend) return respond(400, { error: "Primero pedí el código" });
      client = nuevoCliente(pend.apiId, pend.apiHash, pend.sesion);
      await client.connect();
      try {
        if (!pend.esperaPassword) {
          await client.invoke(new Api.auth.SignIn({ phoneNumber: pend.telefono, phoneCodeHash: pend.phoneCodeHash, phoneCode: String(p.codigo || "").trim() }));
        } else {
          throw { errorMessage: "SESSION_PASSWORD_NEEDED" };
        }
      } catch (e) {
        if (e && e.errorMessage === "SESSION_PASSWORD_NEEDED") {
          if (!p.password) {
            await store.setJSON("pendiente", { ...pend, esperaPassword: true, sesion: client.session.save() });
            return respond(200, { necesitaPassword: true });
          }
          const pwd = await client.invoke(new Api.account.GetPassword());
          await client.invoke(new Api.auth.CheckPassword({ password: await computeCheck(pwd, String(p.password)) }));
        } else throw e;
      }
      const yo = await client.getMe();
      await store.setJSON("sesion", { apiId: pend.apiId, apiHash: pend.apiHash, sesion: client.session.save(), usuario: nombreUsuario(yo), conectado: new Date().toISOString() });
      await store.delete("pendiente");
      return respond(200, { ok: true, usuario: nombreUsuario(yo) });
    }

    const ses = await store.get("sesion", { type: "json" }).catch(() => null);
    if (action === "estado") return respond(200, { conectado: !!ses, usuario: ses ? ses.usuario : null, desde: ses ? ses.conectado : null });
    if (!ses) return respond(400, { error: "Telegram no está conectado" });
    client = nuevoCliente(ses.apiId, ses.apiHash, ses.sesion);
    await client.connect();

    if (action === "desconectar") {
      await client.invoke(new Api.auth.LogOut()).catch(() => null);
      await store.delete("sesion");
      return respond(200, { ok: true });
    }

    if (action === "canales") {
      const dialogos = await client.getDialogs({ limit: 200 });
      return respond(200, { canales: dialogos.filter(d => d.isChannel).map(d => ({ id: String(d.id), titulo: d.title, usuario: d.entity && d.entity.username || null })) });
    }

    if (action === "seguir") {
      const dialogos = (await client.getDialogs({ limit: 200 })).filter(d => d.isChannel);
      const elegidos = p.canales === "todos" ? dialogos : dialogos.filter(d => (p.canales || []).map(String).includes(String(d.id)));
      const lista = [];
      for (const d of elegidos) {
        const [ult] = await client.getMessages(d.entity, { limit: 1 });
        lista.push({ id: String(d.id), titulo: d.title, ultimo: ult ? ult.id : 0 });
      }
      await store.setJSON("seguidos", lista);
      return respond(200, { ok: true, seguidos: lista });
    }
    if (action === "seguidos") {
      const lista = (await store.get("seguidos", { type: "json" }).catch(() => null)) || [];
      for (const c of lista) c.ultimo = await leerCursor(store, c);
      return respond(200, { seguidos: lista });
    }
    // 25/12: el cursor de cada canal se guarda en su propia clave ("cursor:<id>"). Antes iba
    // dentro de "seguidos", una sola lista para todos los canales: al marcar dos canales
    // seguidos, el segundo "marcar" leía la lista vieja (Blobs tarda unos segundos en
    // propagar) y pisaba el cursor del primero. Así AllSportsPicks volvió a mostrar mensajes
    // ya leídos y la corrida siguiente cargó otra vez el pick de Baish–Al Safa.
    if (action === "marcar") {
      const lista = (await store.get("seguidos", { type: "json" }).catch(() => null)) || [];
      const c = lista.find(x => x.id === String(p.canal));
      if (!c) return respond(404, { error: "Ese canal no está en seguidos" });
      const previo = await leerCursor(store, c);
      const nuevo = Math.max(previo, Number(p.ultimo) || 0);
      if (nuevo > previo) await store.setJSON("cursor:" + c.id, { ultimo: nuevo, marcado: new Date().toISOString() });
      return respond(200, { ok: true, ultimo: nuevo });
    }
    if (action === "pendientes") {
      let lista = (await store.get("seguidos", { type: "json" }).catch(() => null)) || [];
      const dialogos = (await client.getDialogs({ limit: 200 })).filter(d => d.isChannel);
      // 22/12: se siguen TODOS los canales a los que está unido Daniel. Un canal nuevo se suma
      // solo y uno que dejó se saca.
      // 23/12: el canal nuevo arranca con el cursor al comienzo del DÍA (00:00 hora de Buenos
      // Aires), así se levantan los picks de hoy publicados antes de unirse. Los de partidos que
      // ya empezaron los descarta la tarea horaria. Lo anterior a hoy no se levanta.
      let cambio = false;
      const nuevos = new Set();
      const inicioDia = Math.floor(Date.parse(new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10) + "T00:00:00-03:00") / 1000);
      for (const d of dialogos) {
        if (!lista.some(x => x.id === String(d.id))) {
          const recientes = await client.getMessages(d.entity, { limit: 100 });
          const previo = recientes.find(m => m.date < inicioDia); // vienen del más nuevo al más viejo
          let ultimo = 0;
          if (previo) ultimo = previo.id;
          else if (recientes.length) ultimo = recientes[recientes.length - 1].id - 1; // >100 hoy: desde el más viejo traído
          lista.push({ id: String(d.id), titulo: d.title, ultimo, sumado: new Date().toISOString() });
          await store.delete("cursor:" + String(d.id)).catch(() => null); // por si es un canal que se había dejado
          nuevos.add(String(d.id));
          cambio = true;
        }
      }
      const antes = lista.length;
      lista = lista.filter(x => dialogos.some(d => String(d.id) === x.id));
      if (cambio || lista.length !== antes) await store.setJSON("seguidos", lista);
      const out = [];
      for (const c of lista) {
        const d = dialogos.find(x => String(x.id) === c.id);
        if (!d) { out.push({ id: c.id, titulo: c.titulo, error: "ya no estás unido" }); continue; }
        const desde = nuevos.has(c.id) ? (c.ultimo || 0) : await leerCursor(store, c);
        const msgs = await client.getMessages(d.entity, { limit: nuevos.has(c.id) ? 100 : 40, minId: desde });
        out.push({ id: c.id, titulo: c.titulo, mensajes: msgs.reverse().map(m => mensajeJson(m, true)) });
      }
      return respond(200, { canales: out });
    }

    if (action === "mensajes" || action === "foto") {
      const entidad = await resolverCanal(client, String(p.canal || ""));
      if (!entidad) return respond(404, { error: "No encontré el canal (¿estás unido?)" });
      if (action === "foto") {
        const [m] = await client.getMessages(entidad, { ids: [Number(p.id)] });
        const w = m && m.media && m.media.webpage;
        const media = m && m.media && (m.media.photo || m.media.document) ? m.media : (w && w.photo) || null;
        if (!media) return respond(404, { error: "Ese mensaje no tiene imagen" });
        const buf = await client.downloadMedia(media, {});
        return { statusCode: 200, headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" }, body: Buffer.from(buf).toString("base64"), isBase64Encoded: true };
      }
      const limite = Math.min(Number(p.limite) || 30, 100);
      const opc = { limit: limite };
      if (p.desde) opc.minId = Number(p.desde);
      const msgs = await client.getMessages(entidad, opc);
      return respond(200, {
        canal: { id: String(entidad.id), titulo: entidad.title || null },
        mensajes: msgs.map(m => mensajeJson(m, false))
      });
    }

    return respond(400, { error: "Acción desconocida" });
  } catch (e) {
    return respond(500, { error: (e && (e.errorMessage || e.message)) || String(e) });
  } finally {
    if (client) { try { await client.disconnect(); } catch (e) {} try { await client.destroy(); } catch (e) {} }
  }
};

// Cursor de un canal: el mayor entre el de su clave propia y el que quedó en "seguidos"
// (los canales marcados antes del 25/12 solo tienen este último).
async function leerCursor(store, c) {
  const propio = await store.get("cursor:" + c.id, { type: "json" }).catch(() => null);
  return Math.max(Number(c.ultimo) || 0, Number(propio && propio.ultimo) || 0);
}

function nuevoCliente(apiId, apiHash, sesion) {
  const c = new TelegramClient(new StringSession(sesion || ""), Number(apiId), apiHash, { connectionRetries: 2, useWSS: false });
  c.setLogLevel("error");
  return c;
}

function nombreUsuario(u) {
  return [u.firstName, u.lastName].filter(Boolean).join(" ") || (u.username ? "@" + u.username : "cuenta conectada");
}

// Acepta https://t.me/+HASH (invitación de canal privado), https://t.me/usuario, @usuario o el id.
async function resolverCanal(client, canal) {
  const inv = canal.match(/(?:t\.me\/\+|t\.me\/joinchat\/)([\w-]+)/);
  if (inv) {
    const r = await client.invoke(new Api.messages.CheckChatInvite({ hash: inv[1] }));
    return r.chat || null; // ChatInviteAlready trae el chat si la cuenta ya está unida
  }
  const usr = canal.match(/t\.me\/(?:s\/)?([\w]+)/);
  const id = usr ? usr[1] : canal.replace(/^@/, "");
  if (/^-?\d+$/.test(id)) {
    const dialogos = await client.getDialogs({ limit: 200 });
    const d = dialogos.find(x => String(x.id) === id);
    return d ? d.entity : null;
  }
  return await client.getEntity(id);
}

function respond(status, obj) {
  return { statusCode: status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(obj) };
}
