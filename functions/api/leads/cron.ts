// POST /api/leads/cron?tarea=buscar|repartir|respuestas|seguimientos · lo llama n8n con la cabecera x-leads-secret.
//   buscar        coge la siguiente búsqueda pendiente, trae 20 empresas de Google Maps y evalúa hasta LOTE nuevas
//                 (auditoría de su web + Claude). Las de nota ≥ 70 quedan «cualificado» con su borrador.
//   radar         de noche: relee webs de empresas sin contactar, busca señales de que el problema es de ahora (lib/radar.ts) y
//                 recupera las buenas que se descartaron sin email. Sin IA: la confirma Claude al evaluar.
//   repartir      08:30: a Telegram SOLO los que no pueden salir solos (motivoNoAuto), por si quieres aprobarlos; el resto no pide nada.
//   respuestas    lee Gmail: cada respuesta de un lead se clasifica, se prepara la contestación y va a Telegram.
//                 Después ordena la bandeja (lib/server/bandeja.ts): etiqueta lo nuevo y archiva lo automático.
//   calendly      solo las reservas de Calendly (lib/server/calendly.ts); también va dentro de respuestas y bandeja.
//   seguimientos  a los 3 y 8 días sin respuesta prepara un seguimiento corto; a los 15 días, el lead pasa a «perdido».
//   diario        08:30: revisa todo el correo, pone al día las fichas y deja el informe en Novedades (lib/server/diario.ts).
//   enviar        envío automático, sin aprobación (25-12-2026): como mucho UN email por pasada, repartidos de 9:30 a 18:30, L-V,
//                 con tope diario y freno si hay rebotes (ver prospeccion.ts). Después avisa por Telegram sin sonido.
// Cada pasada hace pocas peticiones (límite de subpeticiones de Cloudflare): n8n la repite cada pocos minutos.
import { json } from "../../../lib/server/nl";
import {
  Ctx, Lead, Mensaje, NOTA_MINIMA, analizarRespuesta, yaContactado, auditarWeb, buscarPlaces, descarteRapido, dominioDe, enviarTarjeta, evaluar,
  historial, nuevoMensaje, patchLead, redactarSeguimiento, respuestasNuevas, tg, chats,
  SECTORES_ACTIVOS, REBOTES_FRENO, ajusteAuto, aprobarYEnviar, avisarFalloIA, falloIA, autoDia, guardarAjusteAuto, hoyMadrid, motivoNoAuto, rebotes, recibeCorreo, minutosDeEnvio, tocaEnviar,
} from "../../../lib/server/prospeccion";
import { db } from "../../../lib/server/nl";
import { reservasCalendly } from "../../../lib/server/calendly";
import { ordenarBandeja } from "../../../lib/server/bandeja";
import { SENALES, buscarPista } from "../../../lib/radar";
import { colaDeEnvio } from "../../../lib/server/enVivo";
import { type Respuesta, revisionDiaria } from "../../../lib/server/diario";

const LOTE = 3;                 // empresas evaluadas por pasada (cada una: 1-3 peticiones a su web + 1 a Claude)
const site = (ctx: Ctx) => new URL(ctx.request.url).origin;

type Busqueda = { id: string; sector: string; consulta: string; zona: string; page_token: string | null; encontrados: number; cualificados: number };

export async function onRequestPost(ctx: Ctx) {
  const { env, request } = ctx;
  if (!env.LEADS_SECRET || request.headers.get("x-leads-secret") !== env.LEADS_SECRET) return json({ ok: false, error: "No autorizado" }, 401);
  const tarea = new URL(request.url).searchParams.get("tarea") || "";
  const r = await ejecutar(ctx, tarea);
  await latido(ctx, tarea, r.clone()).catch(() => null);
  return r;
}

/** Deja en app_settings lo último que ha hecho cada tarea: es lo que se ve en Leads › En vivo. */
async function latido({ env }: Ctx, tarea: string, r: Response) {
  if (r.status === 400) return;
  const j: any = await r.json();
  const texto = !j.ok ? `Error: ${String(j.error).slice(0, 160)}`
    : j.parado ? "Parado: Claude no responde"
    : tarea === "enviar" ? (j.enviado ? `Enviado a ${j.enviado} (${j.hoy} de ${autoDia(env)} hoy)` : `Sin envío: ${j.motivo}`)
    : tarea === "buscar" ? (j.evaluados?.length ? `Evaluadas: ${j.evaluados.map((e: any) => `${String(e.empresa).slice(0, 40)} (${e.nota})`).join(", ")}` : j.hecho || `${j.busqueda}: ${j.nuevos} nuevas`)
    : tarea === "radar" ? !j.leidas ? "Todas las webs al día (se releen cada 14 días)" : `${j.leidas} webs leídas · ${j.pistas?.length || 0} con señal · ${j.recuperadas?.length || 0} recuperadas`
    : tarea === "respuestas" ? (j.nuevas ? `${j.nuevas} respuestas nuevas` : "Correo revisado, sin respuestas nuevas")
    : tarea === "seguimientos" ? `${j.preparados} seguimientos preparados`
    : tarea === "bandeja" ? "Bandeja ordenada" : "Hecho";
  const at = new Date().toISOString();
  await db(env, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: { key: `leads_latido_${tarea}`, value: { at, ok: !!j.ok && !j.parado, texto }, updated_at: at } });
}

async function ejecutar(ctx: Ctx, tarea: string) {
  const { env } = ctx;
  try {
    if (tarea === "buscar") return json({ ok: true, ...(await buscar(ctx)) });
    if (tarea === "radar") return json({ ok: true, ...(await radar(ctx)) });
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
    if (tarea === "diario") return json({ ok: true, ...(await revisionDiaria(env, site(ctx), (l, r) => procesarRespuesta(ctx, l, r))) });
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
  const POR_EVALUAR = "leads?etapa=eq.encontrado&nota=is.null&fuente=eq.google_maps";
  let pendientes = await db<Lead[]>(env, `${POR_EVALUAR}&auditoria->pista->>fuerza=gte.2&order=auditoria->pista->>fuerza.desc,created_at.asc&limit=${LOTE}&select=*`);   // con señal, antes
  if (pendientes.length < LOTE) {
    const ya = pendientes.map((l) => l.id);
    pendientes.push(...await db<Lead[]>(env, `${POR_EVALUAR}${ya.length ? `&id=not.in.(${ya.join(",")})` : ""}&order=created_at.asc&limit=${LOTE - ya.length}&select=*`));
  }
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
    pendientes = await db<Lead[]>(env, `${POR_EVALUAR}&order=created_at.asc&limit=${LOTE}&select=*`);
  }

  // 3) evaluar el lote
  const hechos: { empresa: string; nota: number }[] = [];
  for (const lead of pendientes) {
    const resenas: string[] = (lead.auditoria as any)?.resenasGoogle || [];
    // si una web tumba la función a media lectura, a la tercera se aparta en vez de atascar la cola
    const intentos = Number((lead.auditoria as any)?.intentos || 0);
    if (intentos >= 3) { await patchLead(env, lead.id, { nota: 0, etapa: "descartado", motivo: "Error al evaluar: su web no se puede leer" }); continue; }
    await patchLead(env, lead.id, { auditoria: { ...(lead.auditoria || {}), intentos: intentos + 1 } as any });
    try {
      const a = await auditarWeb(lead.web!);
      if (!a.emails.length) a.emails = lead.emails || [];   // los que encontró el radar, si la web falla justo ahora
      const ev = await evaluar(env, lead, a, resenas);
      const email = ev.email_elegido && a.emails.includes(ev.email_elegido.toLowerCase()) ? ev.email_elegido.toLowerCase() : a.emails[0] || null;
      const repetido = ev.nota >= NOTA_MINIMA && email ? await yaContactado(env, { id: lead.id, email, dominio: lead.dominio, telefono: lead.telefono, whatsapp: a.whatsapp }) : null;
      const bueno = ev.nota >= NOTA_MINIMA && !!email && !!ev.cuerpo && !repetido;
      await patchLead(env, lead.id, {
        nota: ev.nota, motivo: repetido ? `Repetida: ${repetido}` : ev.motivo, senales: ev.senales, servicio: ev.servicio, valor_estimado: ev.valor_estimado, gancho: ev.gancho,
        email, emails: a.emails, contacto_nombre: ev.contacto_nombre, whatsapp: a.whatsapp, linkedin_url: a.linkedin,
        auditoria: {
          ...a, texto: a.texto.slice(0, 3000), empleo: a.empleo ? { ...a.empleo, texto: a.empleo.texto.slice(0, 1200) } : null, resenasGoogle: resenas,
          pista: lead.auditoria?.pista || null, radar_visto: new Date().toISOString(), radar_reev: lead.auditoria?.radar_reev,
          radar: ev.radar ? { ...ev.radar, url: ev.radar.tipo === "quejas" ? null : a.empleo?.url || a.url, at: new Date().toISOString() } : null,
        },
        etapa: bueno ? "cualificado" : "descartado",
        proxima_accion: bueno ? "El primer email sale solo" : ev.nota >= NOTA_MINIMA ? "Buen encaje pero sin email: buscar contacto (LinkedIn/teléfono)" : null,
      });
      hechos.push({ empresa: lead.empresa, nota: ev.nota });
      if (bueno) {
        if (busqueda) await db(env, `lead_busquedas?id=eq.${busqueda.id}`, { method: "PATCH", body: { cualificados: busqueda.cualificados + 1 } });
        // Se queda «cualificado» con su borrador: `enviar` lo coge cuando le toque, los más antiguos primero.
        await nuevoMensaje(env, { lead_id: lead.id, canal: "email", direccion: "saliente", tipo: "primero", asunto: ev.asunto, cuerpo: ev.cuerpo!, estado: "borrador" });
      }
    } catch (e: any) {
      if (falloIA(e)) {                              // la culpa no es de la empresa: se queda «encontrado» para la próxima pasada
        await patchLead(env, lead.id, { auditoria: { ...(lead.auditoria || {}), intentos } as any });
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
const LOTE_RADAR = 3;           // webs por pasada (Cloudflare limita las peticiones y la CPU)
const RELEER_DIAS = 14;
async function radar(ctx: Ctx) {
  const { env } = ctx;
  const base = "leads?sector=eq.turismo&fuente=eq.google_maps&web=not.is.null&ultimo_envio=is.null&or=(etapa.in.(encontrado,cualificado,pendiente),and(etapa.eq.descartado,nota.gte.55))";
  let lote = await db<Lead[]>(env, `${base}&auditoria->>radar_visto=is.null&order=nota.desc.nullslast,created_at.asc&limit=${LOTE_RADAR}&select=*`);
  if (!lote.length) lote = await db<Lead[]>(env, `${base}&auditoria->>radar_visto=lt.${new Date(Date.now() - RELEER_DIAS * 864e5).toISOString()}&order=auditoria->>radar_visto.asc&limit=${LOTE_RADAR}&select=*`);
  const pistas: string[] = [], recuperadas: string[] = [];
  // marcadas ANTES de leerlas: si una web enorme tumba la pasada, la siguiente no vuelve a atascarse en ella
  const at = new Date().toISOString();
  await Promise.all(lote.map((l) => patchLead(env, l.id, { auditoria: { ...(l.auditoria || {}), radar_visto: at } as Lead["auditoria"] })));
  await Promise.all(lote.map(async (l) => {
    const previa = (l.auditoria || {}) as NonNullable<Lead["auditoria"]>;
    const a = await auditarWeb(l.web!).catch(() => null);
    const pista = buscarPista({ empleo: a?.empleo, portada: a?.texto?.slice(0, 4500), resenas: previa.resenasGoogle });
    const emails = a?.emails?.length ? a.emails : l.emails || [];
    if (pista && pista.fuerza >= 2) pistas.push(`${l.empresa}: ${pista.resumen}`);
    // Vuelve a evaluarse UNA vez: buena nota y sin email que ahora sí aparece, o señal clara que la evaluación anterior no conocía
    const repetida = /^(Repetida|Correo devuelto|El dominio)/.test(l.motivo || "");
    const nota = l.nota ?? 0;
    const conEmail = l.etapa === "descartado" && nota >= NOTA_MINIMA && !l.email && emails.length > 0;
    const conSenal = (l.etapa === "cualificado" || l.etapa === "pendiente" || (l.etapa === "descartado" && nota < NOTA_MINIMA)) && !previa.radar && (pista?.fuerza ?? 0) >= 2;
    const otra = !previa.radar_reev && !repetida && (conEmail || conSenal);
    if (otra) {
      await db(env, `lead_mensajes?lead_id=eq.${l.id}&estado=eq.borrador`, { method: "PATCH", body: { estado: "descartado", error: "Se reescribe con la señal del radar" } });
      recuperadas.push(l.empresa);
    }
    await patchLead(env, l.id, {
      auditoria: { ...previa, ...(a?.empleo ? { empleo: { ...a.empleo, texto: a.empleo.texto.slice(0, 1200) } } : {}), pista: pista || null, radar_visto: at, ...(otra ? { radar_reev: at } : {}) },
      ...(otra ? { etapa: "encontrado", nota: null, emails, proxima_accion: "Volver a evaluar (radar)" } : {}),
    });
  }));
  return { leidas: lote.length, pistas, recuperadas };
}

// ---------------------------------------------------------------------
async function repartir(ctx: Ctx) {
  const { env } = ctx;
  const cola = await db<(Mensaje & { leads: Lead })[]>(env, `lead_mensajes?estado=eq.borrador&canal=eq.email&tipo=eq.primero&telegram_msg_id=is.null&leads.etapa=eq.cualificado&leads.sector=in.(${SECTORES_ACTIVOS.join(",")})&order=created_at.asc&limit=100&select=*,leads!inner(*)`);
  let enviadas = 0;
  for (const { leads: lead, ...m } of cola) {
    if (enviadas >= 5 || !motivoNoAuto(lead, m)) continue;
    await enviarTarjeta(env, lead, m, site(ctx));
    await patchLead(env, lead.id, { etapa: "pendiente" });
    enviadas++;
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
    if (await procesarRespuesta(ctx, lead, r)) nuevas++;
  }
  return { nuevas };
}

/** Guarda la respuesta de un lead, la clasifica, mueve su ficha y manda el borrador de contestación a Telegram. false = era automática. */
export async function procesarRespuesta(ctx: Ctx, lead: Lead, r: Respuesta) {
  const { env } = ctx;
  const hist = await historial(env, lead.id);
  await nuevoMensaje(env, { lead_id: lead.id, canal: "email", direccion: "entrante", tipo: "respuesta", cuerpo: r.texto || "(vacío)", estado: "recibido", gmail_message_id: r.id });
  let an: Awaited<ReturnType<typeof analizarRespuesta>>;
  try { an = await analizarRespuesta(env, lead, hist, r.texto); }
  catch (e: any) {                                 // ya está guardada y no se volverá a leer: que al menos llegue el aviso
    await patchLead(env, lead.id, { ultima_respuesta: r.fecha, proxima_accion: "Contestar a mano (la IA no pudo redactar)" });
    const chat = chats(env)[0];
    if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `💬 ${lead.empresa} ha contestado y no he podido preparar la respuesta (falla la IA). Contesta tú desde Gmail:\n\n${(r.texto || "(vacío)").slice(0, 1500)}` });
    return true;
  }
  await db(env, `lead_mensajes?gmail_message_id=eq.${r.id}`, { method: "PATCH", body: { clasificacion: an.clasificacion } });
  if (an.clasificacion === "automatico") return false;      // fuera de la oficina, etc.: no cuenta como respuesta
  await patchLead(env, lead.id, {
    etapa: an.etapa, ultima_respuesta: r.fecha, proxima_accion: an.proxima_accion,
    ...(an.whatsapp ? { whatsapp: an.whatsapp } : {}),
  });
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
  return true;
}

// ---------------------------------------------------------------------
const DIAS = 864e5;
async function seguimientos(ctx: Ctx) {
  const { env } = ctx;
  const ahora = Date.now();
  const contactados = await db<Lead[]>(env, "leads?etapa=eq.contactado&nota=not.is.null&ultima_respuesta=is.null&ultimo_envio=not.is.null&order=ultimo_envio.asc&limit=30&select=*");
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
    if (motivoNoAuto(l, m)) await enviarTarjeta(env, l, m, site(ctx));   // el resto sale solo, sin pedir nada
    preparados++;
  }
  return { preparados, perdidos };
}

// ---------------------------------------------------------------------
/** Envío automático. Devuelve siempre por qué ha enviado o no, para verlo en el registro del reloj. */
async function enviarSolos(ctx: Ctx) {
  const { env } = ctx;
  if ((await ajusteAuto(env)).pausa) return { enviado: null, motivo: "en pausa" };
  const minutos = minutosDeEnvio();
  if (!minutos) return { enviado: null, motivo: "fuera de horario" };
  const desde = new Date(`${hoyMadrid()}T00:00:00+01:00`).toISOString();
  const hoy = await db<{ enviado_at: string }[]>(env, `lead_mensajes?estado=eq.enviado&canal=eq.email&direccion=eq.saliente&tipo=in.(primero,seguimiento1,seguimiento2)&enviado_at=gte.${desde}&select=enviado_at&order=enviado_at.desc`);
  if (hoy.length >= autoDia(env)) return { enviado: null, motivo: "tope del día" };
  if (!tocaEnviar(autoDia(env) - hoy.length, minutos, hoy[0] ? (Date.now() - Date.parse(hoy[0].enviado_at)) / 60_000 : null)) return { enviado: null, motivo: "aún no toca (se reparten por el día)" };
  const chat = chats(env)[0];
  const devueltos = await rebotes(env);
  if (devueltos >= REBOTES_FRENO) {
    await guardarAjusteAuto(env, { pausa: true, motivo: `${devueltos} correos devueltos en 3 días` });
    if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `🛑 He parado el envío automático: ${devueltos} correos devueltos en 3 días, y eso pone en riesgo la cuenta de Gmail. Mira los rebotes en la bandeja y escribe /seguir cuando quieras reanudar. Tus aprobaciones a mano siguen funcionando.` });
    return { enviado: null, motivo: "freno por rebotes" };
  }
  const { cola } = await colaDeEnvio(env);
  let intentos = 0;
  for (const { leads: lead, radar: senal, pega, ...m } of cola) {
    if (pega) continue;
    if (++intentos > 4) break;                        // límite de subpeticiones de Cloudflare: el resto, en otra pasada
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
      if (chat && !m.telegram_msg_id) await tg(env, "sendMessage", { chat_id: chat, disable_notification: true, link_preview_options: { is_disabled: true }, text: `✅ ${m.tipo === "primero" ? "Email" : "Seguimiento"} enviado a ${lead.empresa} (${lead.email}) · ${hoy.length + 1} de ${autoDia(env)} hoy${senal ? `\n📡 ${SENALES[senal.tipo]}: ${senal.resumen}` : ""}\n${site(ctx)}/leads?id=${lead.id}` }).catch(() => null);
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
