// POST /api/leads/cron?tarea=buscar|repartir|respuestas|seguimientos · lo llama n8n con la cabecera x-leads-secret.
//   buscar        coge la siguiente búsqueda pendiente, trae 20 empresas de Google Maps y evalúa hasta LOTE nuevas
//                 (auditoría de su web + Claude). Las de nota ≥ 70 quedan «cualificado» con su borrador.
//   repartir      08:30: manda a Telegram los cualificados, los más antiguos primero, hasta el límite diario; salen solos 3 h después.
//   respuestas    lee Gmail: cada respuesta de un lead se clasifica, se prepara la contestación y va a Telegram.
//                 Después ordena la bandeja (lib/server/bandeja.ts): etiqueta lo nuevo y archiva lo automático.
//   calendly      solo las reservas de Calendly (lib/server/calendly.ts); también va dentro de respuestas y bandeja.
//   seguimientos  a los 3 y 8 días sin respuesta prepara un seguimiento corto; a los 15 días, el lead pasa a «perdido».
//   enviar        envío automático: como mucho UN email por pasada, de los borradores que llevan 3 h en Telegram sin que
//                 nadie los pare. Solo en horario de oficina, con tope diario y freno si hay rebotes (ver prospeccion.ts).
// Cada pasada hace pocas peticiones (límite de subpeticiones de Cloudflare): n8n la repite cada pocos minutos.
import { json } from "../../../lib/server/nl";
import {
  Ctx, Lead, Mensaje, NOTA_MINIMA, analizarRespuesta, yaContactado, auditarWeb, buscarPlaces, descarteRapido, dominioDe, enviarTarjeta, evaluar,
  historial, limiteDia, nuevoMensaje, patchLead, redactarSeguimiento, respuestasNuevas, tarjetasHoy, tg, chats,
  SECTORES_ACTIVOS, AUTO_DESDE, MARGEN_AUTO_H, REBOTES_FRENO, ajusteAuto, aprobarYEnviar, avisarFalloIA, falloIA, autoDia, getLead, guardarAjusteAuto, hoyMadrid, motivoNoAuto, rebotes, recibeCorreo, ventanaEnvio,
} from "../../../lib/server/prospeccion";
import { db } from "../../../lib/server/nl";
import { reservasCalendly } from "../../../lib/server/calendly";
import { ordenarBandeja } from "../../../lib/server/bandeja";

const LOTE = 3;                 // empresas evaluadas por pasada (cada una: 1-3 peticiones a su web + 1 a Claude)
const site = (ctx: Ctx) => new URL(ctx.request.url).origin;

type Busqueda = { id: string; sector: string; consulta: string; zona: string; page_token: string | null; encontrados: number; cualificados: number };

export async function onRequestPost(ctx: Ctx) {
  const { env, request } = ctx;
  if (!env.LEADS_SECRET || request.headers.get("x-leads-secret") !== env.LEADS_SECRET) return json({ ok: false, error: "No autorizado" }, 401);
  const tarea = new URL(request.url).searchParams.get("tarea") || "";
  try {
    if (tarea === "buscar") return json({ ok: true, ...(await buscar(ctx)) });
    if (tarea === "repartir") return json({ ok: true, ...(await repartir(ctx)) });
    if (tarea === "enviar") return json({ ok: true, ...(await enviarSolos(ctx)) });
    // Reservas de Calendly: de día y de noche, y sin que un fallo aquí pare lo demás
    const calendly = tarea === "respuestas" || tarea === "bandeja" || tarea === "calendly" ? await reservasCalendly(ctx.env, site(ctx)).catch((e) => ({ error: String(e).slice(0, 300) })) : null;
    if (tarea === "calendly") return json({ ok: true, calendly });
    if (tarea === "respuestas") {
      const r = await respuestas(ctx);
      const hilos = new Set((await db<{ gmail_thread_id: string }[]>(ctx.env, "leads?gmail_thread_id=not.is.null&select=gmail_thread_id")).map((l) => l.gmail_thread_id));
      const bandeja = await ordenarBandeja(ctx.env, { hilosLeads: hilos }).catch((e) => ({ error: String(e) }));
      return json({ ok: true, ...r, calendly, bandeja });
    }
    if (tarea === "bandeja") {   // de noche, solo ordenar el correo
      const hilos = new Set((await db<{ gmail_thread_id: string }[]>(ctx.env, "leads?gmail_thread_id=not.is.null&select=gmail_thread_id")).map((l) => l.gmail_thread_id));
      return json({ ok: true, calendly, bandeja: await ordenarBandeja(ctx.env, { hilosLeads: hilos }) });
    }
    if (tarea === "seguimientos") return json({ ok: true, ...(await seguimientos(ctx)) });
    return json({ ok: false, error: "tarea desconocida" }, 400);
  } catch (e: any) {
    return json({ ok: false, error: String(e?.message || e).slice(0, 500) }, 500);
  }
}

// ---------------------------------------------------------------------
async function buscar(ctx: Ctx) {
  const { env } = ctx;
  // 1) primero, terminar de evaluar las empresas que quedaron en «encontrado» en pasadas anteriores
  let pendientes = await db<Lead[]>(env, `leads?etapa=eq.encontrado&nota=is.null&fuente=eq.google_maps&order=created_at.asc&limit=${LOTE}&select=*`);
  let busqueda: Busqueda | null = null;
  let nuevos = 0, descartados = 0;
  if (!pendientes.length) {
    // 2) si no hay, siguiente búsqueda de la cola
    busqueda = (await db<Busqueda[]>(env, "lead_busquedas?estado=in.(pendiente,en_curso)&order=prioridad.asc,created_at.asc&limit=1&select=*"))[0] || null;
    if (!busqueda) return { hecho: "No quedan búsquedas pendientes: añade más en Leads › Búsquedas" };
    const { places, next } = await buscarPlaces(env, busqueda.consulta, busqueda.zona, busqueda.page_token);
    const ya = new Set((await db<{ place_id: string }[]>(env, `leads?place_id=in.(${places.map((p) => `"${p.id}"`).join(",") || '""'})&select=place_id`)).map((r) => r.place_id));
    const dominios = new Set((await db<{ dominio: string }[]>(env, `leads?dominio=in.(${places.map((p) => dominioDe(p.websiteUri)).filter(Boolean).map((d) => `"${d}"`).join(",") || '""'})&select=dominio`)).map((r) => r.dominio));
    const vistos = new Set<string>();   // la misma empresa puede salir dos veces en una búsqueda (dos fichas, misma web)
    const filas = places.filter((p) => {
      const d = dominioDe(p.websiteUri);
      if (ya.has(p.id) || (d && (dominios.has(d) || vistos.has(d)))) return false;
      if (d) vistos.add(d);
      return true;
    }).map((p) => {
      const motivo = descarteRapido(p, busqueda!.sector === "turismo" ? (/receptiv|dmc|incoming/i.test(busqueda!.consulta) ? 10 : 60) : 3);   // turismo: con equipo de guías hay cientos de reseñas; los receptivos B2B tienen pocas
      if (motivo) descartados++; else nuevos++;
      return {
        fuente: "google_maps", place_id: p.id, empresa: p.displayName?.text || "?", sector: busqueda!.sector, tipo: p.primaryTypeDisplayName?.text || busqueda!.consulta,
        ciudad: busqueda!.zona, direccion: p.formattedAddress || null, web: p.websiteUri || null, dominio: dominioDe(p.websiteUri),
        telefono: p.internationalPhoneNumber || p.nationalPhoneNumber || null, rating: p.rating ?? null, resenas: p.userRatingCount ?? 0,
        etapa: motivo ? "descartado" : "encontrado", motivo, nota: motivo ? 0 : null,
        auditoria: { resenasGoogle: (p.reviews || []).slice(0, 5).map((r) => `${r.rating}★ ${r.relativePublishTimeDescription || ""}: ${(r.text?.text || "").slice(0, 400)}`) },
      };
    });
    if (filas.length) await db(env, "leads?on_conflict=place_id", { method: "POST", body: filas, prefer: "resolution=ignore-duplicates" });
    await db(env, `lead_busquedas?id=eq.${busqueda.id}`, { method: "PATCH", body: {
      estado: next ? "en_curso" : "hecho", page_token: next, encontrados: busqueda.encontrados + nuevos, ...(next ? {} : { hecho_at: new Date().toISOString() }),
    } });
    pendientes = await db<Lead[]>(env, `leads?etapa=eq.encontrado&nota=is.null&fuente=eq.google_maps&order=created_at.asc&limit=${LOTE}&select=*`);
  }

  // 3) evaluar el lote
  const hechos: { empresa: string; nota: number }[] = [];
  for (const lead of pendientes) {
    const resenas: string[] = (lead.auditoria as any)?.resenasGoogle || [];
    try {
      const a = await auditarWeb(lead.web!);
      const ev = await evaluar(env, lead, a, resenas);
      const email = ev.email_elegido && a.emails.includes(ev.email_elegido.toLowerCase()) ? ev.email_elegido.toLowerCase() : a.emails[0] || null;
      const repetido = ev.nota >= NOTA_MINIMA && email ? await yaContactado(env, { id: lead.id, email, dominio: lead.dominio }) : null;
      const bueno = ev.nota >= NOTA_MINIMA && !!email && !!ev.cuerpo && !repetido;
      await patchLead(env, lead.id, {
        nota: ev.nota, motivo: repetido ? `Repetida: ${repetido}` : ev.motivo, senales: ev.senales, servicio: ev.servicio, valor_estimado: ev.valor_estimado, gancho: ev.gancho,
        email, emails: a.emails, contacto_nombre: ev.contacto_nombre, whatsapp: a.whatsapp, linkedin_url: a.linkedin,
        auditoria: { ...a, texto: a.texto.slice(0, 3000), resenasGoogle: resenas },
        etapa: bueno ? "cualificado" : "descartado",
        proxima_accion: bueno ? "Aprobar el primer email" : ev.nota >= NOTA_MINIMA ? "Buen encaje pero sin email: buscar contacto (LinkedIn/teléfono)" : null,
      });
      hechos.push({ empresa: lead.empresa, nota: ev.nota });
      if (bueno) {
        if (busqueda) await db(env, `lead_busquedas?id=eq.${busqueda.id}`, { method: "PATCH", body: { cualificados: busqueda.cualificados + 1 } });
        // Se queda «cualificado»: a las 08:30 `repartir` manda las tarjetas, primero las más antiguas (17-12-2026). Antes la
        // búsqueda nocturna mandaba las suyas y se comía el cupo del día, y las de días anteriores no salían nunca.
        await nuevoMensaje(env, { lead_id: lead.id, canal: "email", direccion: "saliente", tipo: "primero", asunto: ev.asunto, cuerpo: ev.cuerpo!, estado: "borrador" });
      }
    } catch (e: any) {
      if (falloIA(e)) {                              // la culpa no es de la empresa: se queda «encontrado» para la próxima pasada
        await avisarFalloIA(env, e).catch(() => null);
        return { parado: String(e?.message || e).slice(0, 200), evaluados: hechos };
      }
      await patchLead(env, lead.id, { nota: 0, etapa: "descartado", motivo: `Error al evaluar: ${String(e?.message || e).slice(0, 200)}` });
      hechos.push({ empresa: lead.empresa, nota: -1 });
    }
  }
  return { busqueda: busqueda ? `${busqueda.consulta} · ${busqueda.zona}` : "(lote pendiente)", nuevos, descartados, evaluados: hechos };
}

// ---------------------------------------------------------------------
async function repartir(ctx: Ctx) {
  const { env } = ctx;
  let hueco = Math.min(limiteDia(env), autoDia(env)) - (await tarjetasHoy(env));   // tantas tarjetas como emails pueden salir hoy
  if (hueco <= 0) return { enviadas: 0 };
  const leads = await db<Lead[]>(env, `leads?etapa=eq.cualificado&sector=in.(${SECTORES_ACTIVOS.join(",")})&order=created_at.asc,nota.desc&limit=${hueco}&select=*`);
  let enviadas = 0;
  for (const l of leads) {
    const m = (await db<Mensaje[]>(env, `lead_mensajes?lead_id=eq.${l.id}&canal=eq.email&tipo=eq.primero&estado=eq.borrador&select=*&limit=1`))[0];
    if (!m) continue;
    await enviarTarjeta(env, l, m, site(ctx));
    await patchLead(env, l.id, { etapa: "pendiente" });
    enviadas++; hueco--;
  }
  return { enviadas };
}

// ---------------------------------------------------------------------
async function respuestas(ctx: Ctx) {
  const { env } = ctx;
  const activos = await db<Lead[]>(env, "leads?gmail_thread_id=not.is.null&etapa=in.(contactado,respondio,reunion,propuesta)&select=*");
  if (!activos.length) return { nuevas: 0 };
  const porHilo = new Map(activos.map((l) => [l.gmail_thread_id!, l]));
  const llegadas = await respuestasNuevas(env, new Set(porHilo.keys()));
  if (!llegadas.length) return { nuevas: 0 };
  const vistos = new Set((await db<{ gmail_message_id: string }[]>(env, `lead_mensajes?gmail_message_id=in.(${llegadas.map((m) => `"${m.id}"`).join(",")})&select=gmail_message_id`)).map((r) => r.gmail_message_id));
  let nuevas = 0;
  for (const r of llegadas.filter((m) => !vistos.has(m.id)).slice(0, 2)) {   // Claude tarda: 2 por pasada
    const lead = porHilo.get(r.threadId)!;
    const hist = await historial(env, lead.id);
    await nuevoMensaje(env, { lead_id: lead.id, canal: "email", direccion: "entrante", tipo: "respuesta", cuerpo: r.texto || "(vacío)", estado: "recibido", gmail_message_id: r.id });
    let an: Awaited<ReturnType<typeof analizarRespuesta>>;
    try { an = await analizarRespuesta(env, lead, hist, r.texto); }
    catch (e: any) {                                 // ya está guardada y no se volverá a leer: que al menos llegue el aviso
      await patchLead(env, lead.id, { ultima_respuesta: r.fecha, proxima_accion: "Contestar a mano (la IA no pudo redactar)" });
      const chat = chats(env)[0];
      if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `💬 ${lead.empresa} ha contestado y no he podido preparar la respuesta (falla la IA). Contesta tú desde Gmail:\n\n${(r.texto || "(vacío)").slice(0, 1500)}` });
      nuevas++;
      continue;
    }
    await db(env, `lead_mensajes?gmail_message_id=eq.${r.id}`, { method: "PATCH", body: { clasificacion: an.clasificacion } });
    if (an.clasificacion === "automatico") continue;      // fuera de la oficina, etc.: no cuenta como respuesta
    await patchLead(env, lead.id, {
      etapa: an.etapa, ultima_respuesta: r.fecha, proxima_accion: an.proxima_accion,
      ...(an.whatsapp ? { whatsapp: an.whatsapp } : {}),
    });
    nuevas++;
    const icono = { interesado: "🔥", pregunta: "❓", mas_adelante: "⏳", no: "🚫", baja: "🚫", automatico: "🤖" }[an.clasificacion];
    if (an.cuerpo) {
      const m = await nuevoMensaje(env, { lead_id: lead.id, canal: "email", direccion: "saliente", tipo: "respuesta", cuerpo: an.cuerpo, estado: "borrador" });
      const chat = chats(env)[0];
      if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `${icono} ${lead.empresa} ha contestado: ${an.resumen}`, disable_notification: false });
      await enviarTarjeta(env, { ...lead, whatsapp: an.whatsapp || lead.whatsapp }, m, site(ctx));
    } else {
      const chat = chats(env)[0];
      if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `${icono} ${lead.empresa}: ${an.resumen}\n(No hace falta contestar; lo he movido a «${an.etapa}».)` });
    }
  }
  return { nuevas };
}

// ---------------------------------------------------------------------
const DIAS = 864e5;
async function seguimientos(ctx: Ctx) {
  const { env } = ctx;
  const ahora = Date.now();
  const contactados = await db<Lead[]>(env, "leads?etapa=eq.contactado&ultima_respuesta=is.null&ultimo_envio=not.is.null&order=ultimo_envio.asc&limit=30&select=*");
  let preparados = 0, perdidos = 0;
  for (const l of contactados) {
    const dias = (ahora - Date.parse(l.ultimo_envio!)) / DIAS;
    const borrador = (await db<{ id: string }[]>(env, `lead_mensajes?lead_id=eq.${l.id}&estado=eq.borrador&canal=eq.email&select=id&limit=1`))[0];
    if (borrador) continue;   // ya hay uno esperando aprobación
    if (l.seguimientos >= 2 && dias >= 7) { await patchLead(env, l.id, { etapa: "perdido", proxima_accion: null, notas: [l.notas, "Sin respuesta tras 2 seguimientos."].filter(Boolean).join("\n") }); perdidos++; continue; }
    const toca = (l.seguimientos === 0 && dias >= 3) || (l.seguimientos === 1 && dias >= 5);
    if (!toca || preparados >= 2) continue;
    const hist = await historial(env, l.id);
    let cuerpo: string;
    try { cuerpo = await redactarSeguimiento(env, l, hist, (l.seguimientos + 1) as 1 | 2); }
    catch (e: any) {
      if (!falloIA(e)) throw e;
      await avisarFalloIA(env, e).catch(() => null);
      return { preparados, perdidos, parado: String(e?.message || e).slice(0, 200) };
    }
    const m = await nuevoMensaje(env, { lead_id: l.id, canal: "email", direccion: "saliente", tipo: `seguimiento${l.seguimientos + 1}`, cuerpo, estado: "borrador" });
    await enviarTarjeta(env, l, m, site(ctx));
    preparados++;
  }
  return { preparados, perdidos };
}

// ---------------------------------------------------------------------
/** Envío automático. Devuelve siempre por qué ha enviado o no, para verlo en el registro del reloj. */
async function enviarSolos(ctx: Ctx) {
  const { env } = ctx;
  if ((await ajusteAuto(env)).pausa) return { enviado: null, motivo: "en pausa" };
  if (!ventanaEnvio()) return { enviado: null, motivo: "fuera de horario" };
  const desde = new Date(`${hoyMadrid()}T00:00:00+01:00`).toISOString();
  const hoy = await db<{ enviado_at: string }[]>(env, `lead_mensajes?estado=eq.enviado&canal=eq.email&direccion=eq.saliente&tipo=in.(primero,seguimiento1,seguimiento2)&enviado_at=gte.${desde}&select=enviado_at&order=enviado_at.desc`);
  if (hoy.length >= autoDia(env)) return { enviado: null, motivo: "tope del día" };
  if (hoy[0] && Date.now() - Date.parse(hoy[0].enviado_at) < 12 * 60_000) return { enviado: null, motivo: "acaba de salir otro" };
  if (Math.random() < 0.45) return { enviado: null, motivo: "pasada en blanco (para que no salgan a intervalos fijos)" };
  const chat = chats(env)[0];
  const devueltos = await rebotes(env);
  if (devueltos >= REBOTES_FRENO) {
    await guardarAjusteAuto(env, { pausa: true, motivo: `${devueltos} correos devueltos en 3 días` });
    if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `🛑 He parado el envío automático: ${devueltos} correos devueltos en 3 días, y eso pone en riesgo la cuenta de Gmail. Mira los rebotes en la bandeja y escribe /seguir cuando quieras reanudar. Tus aprobaciones a mano siguen funcionando.` });
    return { enviado: null, motivo: "freno por rebotes" };
  }
  const antes = new Date(Date.now() - MARGEN_AUTO_H * 3600_000).toISOString();
  const cola = await db<Mensaje[]>(env, `lead_mensajes?estado=eq.borrador&canal=eq.email&direccion=eq.saliente&tipo=in.(primero,seguimiento1,seguimiento2)&telegram_msg_id=not.is.null&created_at=lte.${antes}&created_at=gte.${AUTO_DESDE}&order=created_at.asc&limit=8&select=*`);
  for (const m of cola) {
    const lead = await getLead(env, m.lead_id);
    if (!lead || lead.etapa !== (m.tipo === "primero" ? "pendiente" : "contactado") || motivoNoAuto(lead, m)) continue;
    const marcar = (text: string) => chat && m.telegram_msg_id ? tg(env, "editMessageReplyMarkup", { chat_id: chat, message_id: m.telegram_msg_id, reply_markup: { inline_keyboard: [[{ text, callback_data: "nada" }]] } }).catch(() => null) : null;
    const mx = await recibeCorreo(lead.email!.split("@")[1]);
    if (mx === null) continue;                        // no se ha podido comprobar: se intenta en otra pasada
    if (!mx) {
      await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { estado: "descartado", error: "El dominio del email no recibe correo" } });
      if (m.tipo === "primero") await patchLead(env, lead.id, { etapa: "descartado", motivo: "El dominio de su email no recibe correo", proxima_accion: null });
      await marcar("🚫 No enviado: ese dominio no recibe correo");
      continue;
    }
    try {
      await aprobarYEnviar(env, m.id, "auto");
      await marcar(`✅ Enviado solo a ${lead.email}`);
      return { enviado: lead.empresa, hoy: hoy.length + 1 };
    } catch (e: any) {
      const motivo = String(e?.message || e).slice(0, 200);
      await marcar("⚠️ No se envió");
      if (/Gmail (4|5)\d\d/.test(motivo)) {          // Gmail rechaza: no insistir
        await guardarAjusteAuto(env, { pausa: true, motivo });
        if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `🛑 Gmail ha rechazado un envío (${motivo}). He parado el envío automático; escribe /seguir para reanudar.` });
        return { enviado: null, motivo };
      }
    }
  }
  return { enviado: null, motivo: "nada listo" };
}
