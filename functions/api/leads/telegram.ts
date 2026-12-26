// POST /api/leads/telegram · webhook del bot @aldialeads_bot (secret_token = LEADS_SECRET).
// Botones de cada tarjeta: ✅ Enviar · ✏️ Cambiar · 🔄 Otra versión · ❌ Descartar. Solo hacen caso a los chats de LEADS_TELEGRAM_CHAT.
// «Cambiar» pide una respuesta: una indicación («más corto», «menciona sus excursiones a Toledo») o el texto entero empezando por «=».
// Lo que tarda (Claude, Gmail) va en waitUntil para contestar a Telegram al momento.
import { json, db } from "../../../lib/server/nl";
import {
  Env, Lead, Mensaje, ajusteAuto, aprobarYEnviar, topeDia, guardarAjusteAuto, chats, descartar, enviarTarjeta, getLead, getMensaje, hoyMadrid, nuevoMensaje, otraVersion, tg,
} from "../../../lib/server/prospeccion";

type Ctx = { request: Request; env: Env; waitUntil: (p: Promise<unknown>) => void };
const site = (ctx: Ctx) => new URL(ctx.request.url).origin;
const TAG = /#m:([0-9a-f-]{36})/;

export async function onRequestPost(ctx: Ctx) {
  const { env, request } = ctx;
  if (!env.LEADS_SECRET || request.headers.get("x-telegram-bot-api-secret-token") !== env.LEADS_SECRET) return json({ ok: false }, 401);
  const u: any = await request.json().catch(() => ({}));
  const permitidos = chats(env);

  if (u.callback_query) {
    const q = u.callback_query;
    if (!permitidos.includes(String(q.from?.id))) return json({ ok: true });
    const [accion, id] = String(q.data || "").split(":");
    const quien = q.from?.first_name || String(q.from?.id);
    const chat = q.message?.chat?.id, mid = q.message?.message_id;
    const marcar = (txt: string) => tg(env, "editMessageReplyMarkup", { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: [[{ text: txt, callback_data: "nada" }]] } }).catch(() => null);
    const aviso = (text: string) => tg(env, "answerCallbackQuery", { callback_query_id: q.id, text }).catch(() => null);

    const trabajo = (async () => {
      try {
        if (accion === "env") {
          await marcar("⏳ Enviando…");
          const r = await aprobarYEnviar(env, id, quien);
          await marcar(r.ya ? "✅ Ya estaba enviado" : r.m.canal === "email" ? `✅ Enviado a ${r.lead?.email}` : "✅ Hecho");
        } else if (accion === "des") {
          await descartar(env, id, quien); await marcar("❌ Descartado");
        } else if (accion === "otr") {
          await marcar("⏳ Escribiendo otra versión…");
          const nuevo = await otraVersion(env, id);
          await marcar("🔄 Sustituido por la versión de abajo");
          await enviarTarjeta(env, (await getLead(env, nuevo.lead_id))!, nuevo, site(ctx));
        } else if (accion === "edi") {
          const m = await getMensaje(env, id);
          await tg(env, "sendMessage", { chat_id: chat, text: `✏️ Contesta a este mensaje con cómo lo quieres («más corto», «menciona X», «sin la cifra»…) o con el texto entero empezando por «=».\n#m:${m?.id}`, reply_markup: { force_reply: true, input_field_placeholder: "Más corto y más directo…" } });
        } else if (accion === "lnk") {
          await aprobarYEnviar(env, id, quien); await marcar("✅ Invitación enviada");
        }
      } catch (e: any) {
        await tg(env, "sendMessage", { chat_id: chat, text: `⚠️ ${String(e?.message || e).slice(0, 300)}`, reply_to_message_id: mid }).catch(() => null);
        if (accion === "env") await marcar("⚠️ No se envió (mira el aviso)");
      }
    })();
    ctx.waitUntil(trabajo);
    await aviso(accion === "env" ? "Enviando…" : accion === "otr" ? "Escribiendo otra versión…" : "Hecho");
    return json({ ok: true });
  }

  const msg = u.message;
  if (msg && permitidos.includes(String(msg.chat?.id))) {
    const texto: string = msg.text || "";
    const ref = TAG.exec(msg.reply_to_message?.text || "");
    if (ref) {            // respuesta a «✏️ Cambiar»
      ctx.waitUntil((async () => {
        try {
          const viejo = await getMensaje(env, ref[1]);
          if (!viejo) throw new Error("Ese borrador ya no existe");
          let nuevo: Mensaje;
          if (texto.startsWith("=")) {
            await db(env, `lead_mensajes?id=eq.${viejo.id}`, { method: "PATCH", body: { estado: "descartado" } });
            nuevo = await nuevoMensaje(env, { lead_id: viejo.lead_id, canal: viejo.canal, direccion: "saliente", tipo: viejo.tipo, asunto: viejo.asunto, cuerpo: texto.slice(1).trim(), estado: "borrador" });
          } else {
            await tg(env, "sendChatAction", { chat_id: msg.chat.id, action: "typing" });
            nuevo = await otraVersion(env, viejo.id, texto);
          }
          if (viejo.telegram_msg_id) await tg(env, "editMessageReplyMarkup", { chat_id: msg.chat.id, message_id: viejo.telegram_msg_id, reply_markup: { inline_keyboard: [[{ text: "✏️ Cambiado (abajo la nueva)", callback_data: "nada" }]] } }).catch(() => null);
          await enviarTarjeta(env, (await getLead(env, nuevo.lead_id))!, nuevo, site(ctx));
        } catch (e: any) {
          await tg(env, "sendMessage", { chat_id: msg.chat.id, text: `⚠️ ${String(e?.message || e).slice(0, 300)}` });
        }
      })());
      return json({ ok: true });
    }
    if (/^\/(pausa|seguir)/.test(texto)) {
      const pausa = texto.startsWith("/pausa");
      ctx.waitUntil(guardarAjusteAuto(env, pausa ? { pausa: true, motivo: "lo paraste tú" } : {})
        .then(async () => tg(env, "sendMessage", { chat_id: msg.chat.id, text: pausa ? "⏸ Envío automático parado. Nada sale sin tu OK hasta que escribas /seguir." : `▶️ Envío automático en marcha: hasta ${await topeDia(env)} emails al día, todos los días.` }))
        .catch((e) => tg(env, "sendMessage", { chat_id: msg.chat.id, text: `⚠️ ${String(e?.message || e).slice(0, 300)}` })));
      return json({ ok: true });
    }
    if (/^\/(start|hoy|estado)/.test(texto)) ctx.waitUntil(resumen(env, msg.chat.id, site(ctx)));
  }
  return json({ ok: true });
}

/** Tras enviar el primer email: la nota de LinkedIn lista para pegar (LinkedIn se envía a mano). */
async function ofrecerLinkedIn(env: Env, lead: Lead) {
  const nota = (await db<Mensaje[]>(env, `lead_mensajes?lead_id=eq.${lead.id}&canal=eq.linkedin&estado=eq.borrador&select=*&limit=1`))[0];
  if (!nota) return;
  const buscar = lead.linkedin_url || `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${lead.empresa} ${lead.ciudad || ""}`)}`;
  await tg(env, "sendMessage", {
    chat_id: chats(env)[0], parse_mode: "HTML",
    text: `🔗 <b>LinkedIn · ${lead.empresa}</b>\nBusca al dueño o gerente, «Conectar» › «Añadir nota» y pega:\n\n<code>${nota.cuerpo.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!))}</code>`,
    reply_markup: { inline_keyboard: [[{ text: "🔎 Abrir LinkedIn", url: buscar }], [{ text: "✅ Invitación enviada", callback_data: `lnk:${nota.id}` }, { text: "❌ No lo encuentro", callback_data: `des:${nota.id}` }]] },
  });
}

async function resumen(env: Env, chat: number, site: string) {
  const ls = await db<{ etapa: string }[]>(env, "leads?select=etapa");
  const n = (e: string) => ls.filter((l) => l.etapa === e).length;
  const hoy = hoyMadrid();
  const auto = await ajusteAuto(env).catch(() => ({} as { pausa?: boolean; motivo?: string }));
  const env_hoy = (await db<{ id: string }[]>(env, `lead_mensajes?estado=eq.enviado&canal=eq.email&enviado_at=gte.${hoy}T00:00:00&select=id`)).length;
  await tg(env, "sendMessage", { chat_id: chat, parse_mode: "HTML", text: [
    "📊 <b>ALDIA Leads</b>",
    `Analizadas: ${ls.length} · descartadas: ${n("descartado")}`,
    `Para aprobar: ${n("pendiente")} · en cola: ${n("cualificado")}`,
    `Contactadas: ${n("contactado")} · han respondido: ${n("respondio")}`,
    `Reuniones: ${n("reunion")} · propuestas: ${n("propuesta")} · ganadas: ${n("ganado")}`,
    `Emails enviados hoy: ${env_hoy} de ${await topeDia(env)}`,
    auto.pausa ? `Envío automático: PARADO (${auto.motivo || "sin motivo"}) · /seguir` : "Envío automático: en marcha · /pausa para pararlo",
    `\n${site}/leads`,
  ].join("\n") });
}
