// Bot de Telegram de FollowBets (22/12, pedido de Daniel): Daniel le reenvía o manda picks de
// tipsters (mensajes reenviados de canales, capturas, links de X o texto suelto) y una tarea
// programada de Claude los interpreta y los carga en Picks (picks.js, con key). El bot solo
// atiende al chat de Daniel (el primero que manda /start con el código de vinculación).
//
// Webhook (lo llama Telegram):  POST con header X-Telegram-Bot-Api-Secret-Token
// Todo lo demás pide key = PROBABLES_KEY:
//   POST {action:"configurar", key, token}   → valida el token del bot (lo carga Daniel en la
//        pantalla #tg=…), registra el webhook y devuelve el link de vinculación t.me/<bot>?start=…
//   GET  ?action=estado&key=                  → {configurado, bot, vinculado}
//   GET  ?action=cola&key=                    → mensajes recibidos sin procesar (más viejos primero)
//   GET  ?action=foto&key=&file=<file_id>     → la imagen (JPEG) de un mensaje
//   POST {action:"procesado", key, ids:[…], resultado} → los saca de la cola (quedan en historial)
//   POST {action:"responder", key, texto}     → le escribe a Daniel por el bot
// Fotos de perfil de tipsters (22/12, pedido de Daniel):
//   GET  ?action=avatares                     → PÚBLICO. {avatares:{tipsterId: versión}} de los que tienen foto
//   GET  ?action=avatar&tipster=<id>          → PÚBLICO. La imagen guardada (para <img src>)
//   POST {action:"avatar-set", key, tipster, chat | file | url}
//        chat = "@usuario" o id del canal/grupo de Telegram → toma su foto de perfil (getChat)
//        file = file_id de una foto que Daniel mandó al bot
//        url  = imagen pública (ej. https://unavatar.io/x/usuario para la foto de X)
//   POST {action:"avatar-set", key, tipster, borrar:true} → la saca
const { getStore, connectLambda } = require("@netlify/blobs");
const crypto = require("crypto");

const URL_WEBHOOK = "https://followbets.netlify.app/.netlify/functions/telegram-bot";

exports.handler = async function (event) {
  connectLambda(event);
  const store = getStore("telegram");
  const cfg = (await store.get("bot:config", { type: "json" }).catch(() => null)) || null;
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));

  try {
    // ---------- Webhook de Telegram ----------
    if (event.httpMethod === "POST" && headers["x-telegram-bot-api-secret-token"]) {
      if (!cfg || headers["x-telegram-bot-api-secret-token"] !== cfg.secret) return respond(401, {});
      const up = JSON.parse(event.body || "{}");
      const m = up.message || up.channel_post;
      if (!m) return respond(200, {});
      const chatId = m.chat && m.chat.id;
      const texto = m.text || m.caption || "";
      if (!cfg.dueno) {
        if (texto.trim() === `/start ${cfg.codigo}`) {
          await store.setJSON("bot:config", { ...cfg, dueno: chatId });
          await tg(cfg.token, "sendMessage", { chat_id: chatId, text: "¡Listo! Quedó vinculado con FollowBets. Reenviame picks de tipsters (mensajes de canales, capturas, links o texto) y los cargo en Picks." });
        }
        return respond(200, {});
      }
      if (chatId !== cfg.dueno) return respond(200, {}); // solo Daniel
      if (/^\/start\b/.test(texto)) return respond(200, {});
      const fo = m.forward_origin || null;
      const origen = fo ? {
        tipo: fo.type,
        canal: fo.chat ? (fo.chat.title || null) : (fo.sender_user ? [fo.sender_user.first_name, fo.sender_user.last_name].filter(Boolean).join(" ") : (fo.sender_user_name || fo.author_signature || null)),
        usuario: fo.chat && fo.chat.username ? fo.chat.username : null,
        canalId: fo.chat ? fo.chat.id : null,
        mensajeId: fo.message_id || null,
        fecha: fo.date ? new Date(fo.date * 1000).toISOString() : null
      } : null;
      const fotos = m.photo || [];
      const foto = fotos.length ? fotos[fotos.length - 1].file_id : (m.document && /image/.test(m.document.mime_type || "") ? m.document.file_id : null);
      const item = {
        id: String(up.update_id), recibido: new Date().toISOString(), fecha: new Date((m.date || 0) * 1000).toISOString(),
        texto, foto, origen, grupo: m.media_group_id || null,
        links: (m.entities || m.caption_entities || []).filter(e => e.type === "text_link").map(e => e.url)
      };
      await store.setJSON(`bot:cola:${item.id}`, item);
      if (!m.media_group_id || fotos.length) {
        await tg(cfg.token, "sendMessage", { chat_id: chatId, text: "Recibido ✅ Lo cargo en Picks en la próxima revisión.", reply_to_message_id: m.message_id }).catch(() => null);
      }
      return respond(200, {});
    }

    const q = event.queryStringParameters || {};

    // ---------- Fotos de perfil (públicas, solo lectura) ----------
    if (event.httpMethod === "GET" && q.action === "avatares") {
      const { blobs } = await store.list({ prefix: "avatar:" });
      const avatares = {};
      for (const x of blobs) {
        const meta = await store.getMetadata(x.key).catch(() => null);
        avatares[x.key.slice(7)] = (meta && meta.metadata && meta.metadata.v) || "1";
      }
      return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ avatares }) };
    }
    if (event.httpMethod === "GET" && q.action === "avatar") {
      const a = await store.get(`avatar:${String(q.tipster || "")}`, { type: "json" }).catch(() => null);
      if (!a) return respond(404, { error: "Sin foto" });
      return { statusCode: 200, headers: { "Content-Type": a.mime || "image/jpeg", "Cache-Control": "public, max-age=604800" }, body: a.b64, isBase64Encoded: true };
    }

    // ---------- Acciones protegidas ----------
    let b = {};
    if (event.httpMethod === "POST") { try { b = JSON.parse(event.body || "{}"); } catch (e) { return respond(400, { error: "JSON inválido" }); } }
    const p = { ...q, ...b };
    if (!process.env.PROBABLES_KEY || p.key !== process.env.PROBABLES_KEY) return respond(401, { error: "Clave incorrecta" });

    if (p.action === "configurar") {
      const token = String(p.token || "").trim();
      const yo = await tg(token, "getMe", {});
      const secret = crypto.randomBytes(24).toString("hex");
      const codigo = crypto.randomBytes(6).toString("hex");
      await tg(token, "setWebhook", { url: URL_WEBHOOK, secret_token: secret, allowed_updates: ["message"], drop_pending_updates: true });
      await store.setJSON("bot:config", { token, secret, codigo, bot: yo.username, dueno: null, configurado: new Date().toISOString() });
      return respond(200, { ok: true, bot: yo.username, link: `https://t.me/${yo.username}?start=${codigo}` });
    }
    if (p.action === "estado") {
      return respond(200, { configurado: !!cfg, bot: cfg ? cfg.bot : null, vinculado: !!(cfg && cfg.dueno), link: cfg && !cfg.dueno ? `https://t.me/${cfg.bot}?start=${cfg.codigo}` : null });
    }
    if (!cfg) return respond(400, { error: "El bot no está configurado" });

    if (p.action === "cola") {
      const { blobs } = await store.list({ prefix: "bot:cola:" });
      const items = [];
      for (const x of blobs) { const it = await store.get(x.key, { type: "json" }).catch(() => null); if (it) items.push(it); }
      items.sort((a, c) => Number(a.id) - Number(c.id));
      return respond(200, { items });
    }
    if (p.action === "avatar-set") {
      const tipster = String(p.tipster || "").trim();
      if (!/^[\w-]{1,80}$/.test(tipster)) return respond(400, { error: "tipster inválido" });
      const k = `avatar:${tipster}`;
      if (p.borrar) { await store.delete(k); return respond(200, { ok: true, borrado: true }); }
      let buf, mime = "image/jpeg", origenFoto;
      if (p.chat) {
        const chat = await tg(cfg.token, "getChat", { chat_id: String(p.chat) });
        if (!chat.photo) return respond(404, { error: "Ese chat no tiene foto de perfil" });
        buf = await bajarArchivoTg(cfg.token, chat.photo.big_file_id);
        origenFoto = `telegram:${p.chat}`;
      } else if (p.file) {
        buf = await bajarArchivoTg(cfg.token, String(p.file));
        origenFoto = "telegram:archivo";
      } else if (p.url) {
        const r = await fetch(String(p.url), { redirect: "follow" });
        mime = (r.headers.get("content-type") || "").split(";")[0].trim();
        if (!r.ok || !/^image\//.test(mime)) return respond(400, { error: `La URL no devolvió una imagen (${r.status} ${mime})` });
        buf = Buffer.from(await r.arrayBuffer());
        origenFoto = String(p.url);
      } else return respond(400, { error: "Falta chat, file o url" });
      if (!buf || !buf.length || buf.length > 1500000) return respond(400, { error: "Imagen vacía o demasiado grande" });
      const v = Date.now().toString(36);
      await store.set(k, JSON.stringify({ mime, b64: buf.toString("base64"), origen: origenFoto, actualizado: new Date().toISOString() }), { metadata: { v } });
      return respond(200, { ok: true, tipster, bytes: buf.length, url: `${URL_WEBHOOK}?action=avatar&tipster=${tipster}&v=${v}` });
    }
    if (p.action === "foto") {
      const buf = await bajarArchivoTg(cfg.token, String(p.file || ""));
      return { statusCode: 200, headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" }, body: buf.toString("base64"), isBase64Encoded: true };
    }
    if (p.action === "procesado") {
      for (const id of (p.ids || [])) {
        const k = `bot:cola:${id}`;
        const it = await store.get(k, { type: "json" }).catch(() => null);
        if (it) { await store.setJSON(`bot:hecho:${id}`, { ...it, procesado: new Date().toISOString(), resultado: p.resultado || null }); await store.delete(k); }
      }
      return respond(200, { ok: true });
    }
    if (p.action === "responder") {
      if (!cfg.dueno) return respond(400, { error: "El bot todavía no está vinculado" });
      await tg(cfg.token, "sendMessage", { chat_id: cfg.dueno, text: String(p.texto || "").slice(0, 4000) });
      return respond(200, { ok: true });
    }
    return respond(400, { error: "Acción desconocida" });
  } catch (e) {
    return respond(500, { error: e.message || String(e) });
  }
};

async function bajarArchivoTg(token, fileId) {
  const f = await tg(token, "getFile", { file_id: fileId });
  const r = await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
  if (!r.ok) throw new Error(`No se pudo bajar el archivo de Telegram (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}

async function tg(token, metodo, params) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) });
  const d = await r.json();
  if (!d.ok) throw new Error(d.description || "Error de Telegram");
  return d.result;
}

function respond(status, obj) {
  return { statusCode: status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(obj) };
}
