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
//   redactar      escribe un primer email a medida por pasada, con juez de calidad (lib/server/redactor.ts).
//   aprender      una vez al día: mide, ajusta el ritmo, cambia enfoques, saca lecciones y repone búsquedas (lib/server/aprender.ts).
//   diario        08:30: revisa todo el correo, pone al día las fichas y deja el informe en Novedades (lib/server/diario.ts).
//   enviar        envío automático, sin aprobación (25-12-2026): como mucho UN email por pasada, repartidos de 9:30 a 18:30, todos los días,
//                 con tope diario y freno si hay rebotes (ver prospeccion.ts). Después avisa por Telegram sin sonido.
// Cada pasada hace pocas peticiones (límite de subpeticiones de Cloudflare): n8n la repite cada pocos minutos.
import { json } from "../../../lib/server/nl";
import {
  Ctx, Lead, Mensaje, NOTA_MINIMA, analizarRespuesta, yaContactado, auditarWeb, buscarPlaces, descarteRapido, dominioDe, enviarTarjeta, evaluar,
  gastoDeHoy, getLead, historial, nuevoMensaje, patchLead, redactarSeguimiento, respuestasNuevas, tg, chats,
  SECTORES_ACTIVOS, REBOTES_FRENO, ajusteAuto, aprobarYEnviar, avisarFalloIA, falloIA, topeDia, guardarAjusteAuto, hoyMadrid, motivoNoAuto, EN_REDACCION, rebotes, recibeCorreo, minutosDeEnvio, tocaEnviar,
} from "../../../lib/server/prospeccion";
import { db } from "../../../lib/server/nl";
import { reservasCalendly } from "../../../lib/server/calendly";
import { ordenarBandeja } from "../../../lib/server/bandeja";
import { type Radar, SENALES, buscarPista, puntos } from "../../../lib/radar";
import { aprender, guiaDe, leccionesDe, leerAprendizaje } from "../../../lib/server/aprender";
import { type Ficha, type Intento, hacerFicha, juzgarEmails, redactarPrimero } from "../../../lib/server/redactor";
import { colaDeEnvio } from "../../../lib/server/enVivo";
import { type Respuesta, revisionDiaria } from "../../../lib/server/diario";

const MAX_EVALUADAS_DIA = 20;   // tope de gasto en IA al día
const DIAS_RESERVA = 3;          // con emails preparados para estos días, no hace falta evaluar más
/** Cuánto hay que dejar libre del tope del día ($) para que empiece cada tarea. Escribir para antes, y así quedan seguimientos y aprendizaje. */
const RESERVA_GASTO: Record<string, number> = { redactar: 0.55, buscar: 0.5, seguimientos: 0.3, aprender: 0.2 };
const LOTE = 3;                 // empresas evaluadas por pasada (cada una: 1-3 peticiones a su web + 1 a Claude)
const site = (ctx: Ctx) => new URL(ctx.request.url).origin;

type Busqueda = { id: string; sector: string; consulta: string; zona: string; page_token: string | null; encontrados: number; cualificados: number };

export async function onRequestPost(ctx: Ctx) {
  const { env, request } = ctx;
  if (!env.LEADS_SECRET || request.headers.get("x-leads-secret") !== env.LEADS_SECRET) return json({ ok: false, error: "No autorizado" }, 401);
  const tarea = new URL(request.url).searchParams.get("tarea") || "";
  const dia = hoyMadrid(), gasto = await gastoDeHoy(env), total = Object.values(gasto).reduce((a, b) => a + b, 0);
  const conGasto: Ctx = { request, env: { ...env, GASTO: { tarea, dia, previo: gasto[tarea] || 0, usd: 0, llamadas: 0 } } };
  const tope = Number(env.LEADS_GASTO_DIA) || 2;
  // Las respuestas a clientes y las reservas nunca se paran por el tope
  const r = tarea in RESERVA_GASTO && total > tope - RESERVA_GASTO[tarea]
    ? json({ ok: true, hecho: `Tope de gasto del día: ${total.toFixed(2)} $ de ${tope} $`, preparados: 0 })
    : await ejecutar(conGasto, tarea);
  if (new URL(request.url).searchParams.get("prueba") === "1") return r;
  await latido(ctx, tarea, r.clone()).catch(() => null);
  return r;
}

/** Deja en app_settings lo último que ha hecho cada tarea: es lo que se ve en Leads › En vivo. */
async function latido({ env }: Ctx, tarea: string, r: Response) {
  if (r.status === 400) return;
  const j: any = await r.json();
  const texto = !j.ok ? `Error: ${String(j.error).slice(0, 160)}`
    : j.parado ? "Parado: Claude no responde"
    : tarea === "enviar" ? (j.enviado ? `Enviado a ${j.enviado} (${j.hoy} de ${j.tope} hoy)` : `Sin envío: ${j.motivo}`)
    : tarea === "buscar" ? (j.evaluados?.length ? `Evaluadas: ${j.evaluados.map((e: any) => `${String(e.empresa).slice(0, 40)} (${e.nota})`).join(", ")}` : j.hecho || `${j.busqueda}: ${j.nuevos} nuevas`)
    : tarea === "radar" ? !j.leidas ? "Todas las webs al día (se releen cada 14 días)" : `${j.leidas} webs leídas · ${j.pistas?.length || 0} con señal · ${j.recuperadas?.length || 0} recuperadas`
    : tarea === "respuestas" ? (j.nuevas ? `${j.nuevas} respuestas nuevas` : "Correo revisado, sin respuestas nuevas")
    : tarea === "seguimientos" ? j.hecho || `${j.preparados} seguimientos preparados`
    : tarea === "redactar" ? j.hecho || (j.nota ? `Email para ${j.empresa}: calidad ${j.nota} sobre 10` : `${j.empresa}: descartado el texto, ${j.fallo}`)
    : tarea === "aprender" ? j.hecho ? String(j.hecho) : j.que?.length ? j.que.join(" · ") : `Sin cambios: ${j.total?.positivas} conversaciones de ${j.total?.enviados} emails`
    : tarea === "bandeja" ? "Bandeja ordenada" : "Hecho";
  const at = new Date().toISOString(), ok = !!j.ok && !j.parado;
  if (ok && tarea === "aprender" && j.hecho) return;
  const previo = ok ? 0 : (await db<{ value: { fallos?: number } }[]>(env, `app_settings?key=eq.leads_latido_${tarea}&select=value`))[0]?.value?.fallos || 0;
  await db(env, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: { key: `leads_latido_${tarea}`, value: { at, ok, texto, fallos: ok ? 0 : previo + 1 }, updated_at: at } });
}

async function ejecutar(ctx: Ctx, tarea: string) {
  const { env } = ctx;
  try {
    if (tarea === "buscar") return json({ ok: true, ...(await buscar(ctx)) });
    if (tarea === "redactar" && new URL(ctx.request.url).searchParams.get("prueba") === "1") return json({ ok: true, ...(await probarRedactor(ctx)) });
    if (tarea === "redactar") return json({ ok: true, ...(await redactar(ctx)) });
    if (tarea === "aprender") return json({ ok: true, ...(await aprender(env, new URL(ctx.request.url).searchParams.get("forzar") === "1")) });
    if (tarea === "radar") return json({ ok: true, ...(await radar(ctx)) });
    if (tarea === "repartir") return json({ ok: true, ...(await repartir(ctx)) });
    if (tarea === "enviar") return json({ ok: true, ...(await enviarSolos(ctx)) });
    // Reservas de Calendly: de día y de noche, y sin que un fallo aquí pare lo demás
    const calendly = tarea === "respuestas" || tarea === "bandeja" || tarea === "calendly" ? await reservasCalendly(ctx.env, site(ctx)).catch((e) => ({ error: String(e).slice(0, 300) })) : null;
    if (tarea === "calendly") return json({ ok: true, calendly });
    if (tarea === "respuestas") {
      const r = await respuestas(ctx);
      await vigilar(ctx).catch(() => null);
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
  // Trabaja las 24 h, pero solo gasta si hace falta: con reserva para varios días solo evalúa las que traen señal
  const [ap, tope, contador, listos] = await Promise.all([
    leerAprendizaje(env), topeDia(env),
    db<{ value: { dia: string; n: number } }[]>(env, "app_settings?key=eq.leads_evaluadas&select=value"),
    db<{ id: string }[]>(env, "leads?sector=eq.turismo&etapa=in.(cualificado,pendiente)&ultimo_envio=is.null&select=id&limit=500"),
  ]);
  const hoy = hoyMadrid(), hechas = contador[0]?.value?.dia === hoy ? contador[0].value.n : 0;
  if (hechas >= MAX_EVALUADAS_DIA) return { hecho: `Tope de ${MAX_EVALUADAS_DIA} empresas evaluadas hoy` };
  const llena = listos.length >= tope * DIAS_RESERVA;
  // 1) primero, terminar de evaluar las empresas que quedaron en «encontrado» en pasadas anteriores
  const POR_EVALUAR = "leads?etapa=eq.encontrado&nota=is.null&fuente=eq.google_maps";
  let pendientes = await db<Lead[]>(env, `${POR_EVALUAR}&auditoria->pista->>fuerza=gte.2&order=auditoria->pista->>fuerza.desc,created_at.asc&limit=${LOTE}&select=*`);   // con señal, antes
  if (llena && !pendientes.length) return { hecho: `Reserva llena: ${listos.length} empresas buenas esperando, para unos ${Math.floor(listos.length / tope)} días` };
  if (!llena && pendientes.length < LOTE) {
    const ya = pendientes.map((l) => l.id);
    pendientes.push(...await db<Lead[]>(env, `${POR_EVALUAR}${ya.length ? `&id=not.in.(${ya.join(",")})` : ""}&order=created_at.asc&limit=${LOTE - ya.length}&select=*`));
  }
  let busqueda: Busqueda | null = null;
  let nuevos = 0, descartados = 0;
  if (!pendientes.length) {
    // 2) si no hay, siguiente búsqueda de la cola
    busqueda = (await db<Busqueda[]>(env, "lead_busquedas?estado=in.(pendiente,en_curso)&order=prioridad.asc,created_at.asc&limit=1&select=*"))[0] || null;
    if (!busqueda) return { hecho: "Sin búsquedas pendientes: mañana crea nuevas" };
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
  if (pendientes.length) await db(env, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: { key: "leads_evaluadas", value: { dia: hoy, n: hechas + pendientes.length }, updated_at: new Date().toISOString() } });
  for (const lead of pendientes) {
    const resenas: string[] = (lead.auditoria as any)?.resenasGoogle || [];
    // si una web tumba la función a media lectura, a la tercera se aparta en vez de atascar la cola
    const intentos = Number((lead.auditoria as any)?.intentos || 0);
    if (intentos >= 3) { await patchLead(env, lead.id, { nota: 0, etapa: "descartado", motivo: "Error al evaluar: su web no se puede leer" }); continue; }
    await patchLead(env, lead.id, { auditoria: { ...(lead.auditoria || {}), intentos: intentos + 1 } as any });
    try {
      const a = await auditarWeb(lead.web!);
      if (!a.emails.length) a.emails = lead.emails || [];   // los que encontró el radar, si la web falla justo ahora
      const ev = await evaluar(env, lead, a, resenas, leccionesDe(ap));
      const email = ev.email_elegido && a.emails.includes(ev.email_elegido.toLowerCase()) ? ev.email_elegido.toLowerCase() : a.emails[0] || null;
      const repetido = ev.nota >= NOTA_MINIMA && email ? await yaContactado(env, { id: lead.id, email, dominio: lead.dominio, telefono: lead.telefono, whatsapp: a.whatsapp }) : null;
      const bueno = ev.nota >= NOTA_MINIMA && !!email && !repetido;
      await patchLead(env, lead.id, {
        nota: ev.nota, motivo: repetido ? `Repetida: ${repetido}` : ev.motivo, senales: ev.senales, servicio: ev.servicio, valor_estimado: ev.valor_estimado, gancho: ev.gancho,
        email, emails: a.emails, contacto_nombre: ev.contacto_nombre, whatsapp: a.whatsapp, linkedin_url: a.linkedin,
        auditoria: {
          ...a, texto: a.texto.slice(0, 3000), empleo: a.empleo ? { ...a.empleo, texto: a.empleo.texto.slice(0, 1200) } : null, resenasGoogle: resenas,
          pista: lead.auditoria?.pista || null, radar_visto: new Date().toISOString(), radar_reev: lead.auditoria?.radar_reev,
          radar: ev.radar ? { ...ev.radar, url: ev.radar.tipo === "quejas" ? null : a.empleo?.url || a.url, at: new Date().toISOString() } : null,
        },
        etapa: bueno ? "cualificado" : "descartado",
        proxima_accion: bueno ? "Se le está escribiendo un email a medida" : ev.nota >= NOTA_MINIMA ? "Buen encaje pero sin email: buscar contacto (LinkedIn/teléfono)" : null,
      });
      hechos.push({ empresa: lead.empresa, nota: ev.nota });
      if (bueno) {
        if (busqueda) await db(env, `lead_busquedas?id=eq.${busqueda.id}`, { method: "PATCH", body: { cualificados: busqueda.cualificados + 1 } });
        // Turismo: el email lo escribe después `redactar`, con calma. Otros sectores, el de la evaluación.
        if (ev.cuerpo && lead.sector !== "turismo") await nuevoMensaje(env, { lead_id: lead.id, canal: "email", direccion: "saliente", tipo: "primero", asunto: ev.asunto, cuerpo: ev.cuerpo!, estado: "borrador" });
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
/** ?tarea=redactar&prueba=1&id=<lead>[&ficha=nueva]: escribe el email y lo devuelve con su coste, sin guardar ni enviar nada. */
async function probarRedactor(ctx: Ctx) {
  const { env } = ctx, q = new URL(ctx.request.url).searchParams;
  const lead = await getLead(env, q.get("id") || "");
  if (!lead) return { fallo: "no existe ese lead" };
  const ficha = (q.get("ficha") !== "nueva" && lead.auditoria?.ficha) || await hacerFicha(env, lead);
  if (!ficha) return { empresa: lead.empresa, fallo: "su web no da datos suficientes", gasto: env.GASTO };
  if (q.get("juez") === "1") {   // puntúa el email que ya se le envió: sirve para calibrar el listón
    const m = (await historial(env, lead.id)).find((x) => x.tipo === "primero" && x.estado === "enviado");
    return { empresa: lead.empresa, antes: lead.auditoria?.calidad, ahora: m ? (await juzgarEmails(env, lead, ficha, [{ asunto: m.asunto || "", cuerpo: m.cuerpo }]))[0] : null, gasto: env.GASTO };
  }
  const r = await redactarPrimero(env, lead, ficha, guiaDe(await leerAprendizaje(env))?.texto || "");
  // &vs=1: un juez más exigente compara a ciegas, en orden al azar, el email que se le envió con el nuevo
  const viejo = q.get("vs") === "1" && (await historial(env, lead.id)).find((x) => x.tipo === "primero" && x.estado === "enviado"), nuevo = "cuerpo" in r ? r : r.intento;
  let vs = null;
  if (viejo && nuevo) {
    const par = [{ asunto: viejo.asunto || "", cuerpo: viejo.cuerpo }, { asunto: nuevo.asunto, cuerpo: nuevo.cuerpo }], alReves = Math.random() < 0.5;
    const j = await juzgarEmails(env, lead, ficha, alReves ? par.reverse() : par);
    vs = alReves ? { viejo: j[1], nuevo: j[0] } : { viejo: j[0], nuevo: j[1] };
  }
  return { empresa: lead.empresa, ...r, vs, gasto: env.GASTO };
}

/** Escribe UN primer email a medida (lib/server/redactor.ts). Empieza por las que van a salir antes: con señal y mejor nota. */
async function redactar(ctx: Ctx) {
  const { env } = ctx;
  const [ap, tope, escritos] = await Promise.all([leerAprendizaje(env), topeDia(env), db<{ id: string }[]>(env, "leads?sector=eq.turismo&etapa=in.(cualificado,pendiente)&ultimo_envio=is.null&auditoria->calidad=not.is.null&select=id&limit=500")]);
  if (escritos.length >= tope * 2) return { hecho: `${escritos.length} emails a medida listos, para ${Math.floor(escritos.length / tope)} días` };   // no más: así cada uno sale con lo último aprendido
  const faltan = await db<{ id: string; nota: number; radar: Radar | null; n: string | null }[]>(env, "leads?sector=eq.turismo&etapa=in.(cualificado,pendiente)&ultimo_envio=is.null&email=not.is.null&web=not.is.null&auditoria->calidad=is.null&select=id,nota,radar:auditoria->radar,n:auditoria->>intentos_email&limit=300");
  const id = faltan.filter((l) => Number(l.n || 0) < 2).sort((a, b) => Number(a.n || 0) - Number(b.n || 0) || puntos(b.radar) - puntos(a.radar) || b.nota - a.nota)[0]?.id;
  if (!id) return { hecho: "Todos los emails escritos" };
  const lead = (await db<Lead[]>(env, `leads?id=eq.${id}&select=*`))[0];
  const previa = (lead.auditoria || {}) as NonNullable<Lead["auditoria"]>, n = Number(previa.intentos_email || 0) + 1;
  await patchLead(env, id, { auditoria: { ...previa, intentos_email: n } });   // antes de empezar: si algo lo tumba, no se atasca aquí
  const noVale = async (fallo: string, ficha?: Ficha | null, intento?: Intento) => {
    const ultimo = n >= 2;   // dos intentos: el tercero casi nunca sale y cuesta lo mismo
    await patchLead(env, id, { auditoria: { ...previa, intentos_email: n, ...(ficha ? { ficha } : {}), ...(intento ? { intento } : {}) }, ...(ultimo ? { etapa: "descartado", motivo: `Sin material para un email a la altura: ${fallo}`, proxima_accion: null } : {}) });
    if (ultimo) await db(env, `lead_mensajes?lead_id=eq.${id}&estado=eq.borrador`, { method: "PATCH", body: { estado: "descartado", error: "No llegó a la calidad mínima" } });
    return { empresa: lead.empresa, fallo };
  };
  try {
    const ficha = previa.ficha || await hacerFicha(env, lead);
    if (!ficha) return await noVale("su web no da datos suficientes");
    const guia = guiaDe(ap);
    const r = await redactarPrimero(env, lead, ficha, guia?.texto || "", previa.intento);
    if ("fallo" in r) return await noVale(r.fallo, ficha, r.intento);
    // puede haber cambiado mientras se escribía (enviado a mano, descartado…)
    const ahora = (await db<{ etapa: string; ultimo_envio: string | null }[]>(env, `leads?id=eq.${id}&select=etapa,ultimo_envio`))[0];
    if (!ahora || ahora.ultimo_envio || !["cualificado", "pendiente"].includes(ahora.etapa)) return { empresa: lead.empresa, fallo: "ya no está en cola" };
    await db(env, `lead_mensajes?lead_id=eq.${id}&estado=eq.borrador&canal=eq.email&tipo=eq.primero`, { method: "PATCH", body: { estado: "descartado", error: "Sustituido por el email a medida" } });
    await nuevoMensaje(env, { lead_id: id, canal: "email", direccion: "saliente", tipo: "primero", asunto: r.asunto, cuerpo: r.cuerpo, estado: "borrador" });
    await patchLead(env, id, { contacto_nombre: ficha.responsable, proxima_accion: "El primer email sale solo", auditoria: { ...previa, intento: undefined, intentos_email: n, ficha, calidad: r.calidad, ...(guia ? { enfoque: guia.id } : {}) } });
    return { empresa: lead.empresa, nota: r.calidad.nota };
  } catch (e: any) {
    if (!falloIA(e)) throw e;
    await patchLead(env, id, { auditoria: previa });
    await avisarFalloIA(env, e).catch(() => null);
    return { parado: String(e?.message || e).slice(0, 200) };
  }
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
      auditoria: { ...previa, ...(a?.empleo ? { empleo: { ...a.empleo, texto: a.empleo.texto.slice(0, 1200) } } : {}), pista: pista || null, radar_visto: at, ...(otra ? { radar_reev: at, calidad: null } : {}) },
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
    const pega = motivoNoAuto(lead, m);
    if (enviadas >= 5 || !pega || pega === EN_REDACCION) continue;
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
  const [contactados, borradores, tope] = await Promise.all([
    db<Lead[]>(env, "leads?etapa=eq.contactado&nota=not.is.null&ultima_respuesta=is.null&ultimo_envio=not.is.null&order=ultimo_envio.asc&limit=120&select=*"),
    db<{ lead_id: string }[]>(env, "lead_mensajes?estado=eq.borrador&canal=eq.email&tipo=in.(seguimiento1,seguimiento2)&select=lead_id&limit=500"), topeDia(env),
  ]);
  const esperando = new Set(borradores.map((b) => b.lead_id));
  let preparados = 0, perdidos = 0, descartados = 0;
  for (const l of contactados) {
    const dias = (ahora - Date.parse(l.ultimo_envio!)) / DIAS;
    if (esperando.has(l.id)) continue;   // ya hay uno preparado
    if (perdidos >= 10) break;
    if (l.seguimientos >= 2 && dias >= 7) { await patchLead(env, l.id, { etapa: "perdido", proxima_accion: null, notas: [l.notas, "Sin respuesta tras 2 seguimientos."].filter(Boolean).join("\n") }); perdidos++; continue; }
    if (!SECTORES_ACTIVOS.includes(l.sector || "")) {   // sectores que ya no trabajamos: sin seguimiento, y se cierran a los 15 días
      if (dias >= 15) { await patchLead(env, l.id, { etapa: "perdido", proxima_accion: null, notas: [l.notas, "Sin respuesta; sector en pausa."].filter(Boolean).join("\n") }); perdidos++; }
      continue;
    }
    const toca = (l.seguimientos === 0 && dias >= 3) || (l.seguimientos === 1 && dias >= 5);
    if (!toca || preparados >= 1 || esperando.size + preparados >= tope) continue;   // como mucho, los de un día en cola
    const hist = await historial(env, l.id);
    if (!l.auditoria?.ficha && l.web) {   // sin ficha no hay nada nuevo y suyo que contarles
      const ficha = await hacerFicha(env, l).catch((e) => { if (falloIA(e)) throw e; return null; });
      if (ficha) { l.auditoria = { ...(l.auditoria as any), ficha }; await patchLead(env, l.id, { auditoria: l.auditoria }); }
    }
    let cuerpo: string | null;
    try { cuerpo = await redactarSeguimiento(env, l, hist, (l.seguimientos + 1) as 1 | 2); }
    catch (e: any) {
      if (!falloIA(e)) throw e;
      await avisarFalloIA(env, e).catch(() => null);
      return { preparados, perdidos, parado: String(e?.message || e).slice(0, 200) };
    }
    if (!cuerpo) { descartados++; if (descartados >= 2) break; continue; }
    const m = await nuevoMensaje(env, { lead_id: l.id, canal: "email", direccion: "saliente", tipo: `seguimiento${l.seguimientos + 1}`, cuerpo, estado: "borrador" });
    if (motivoNoAuto(l, m)) await enviarTarjeta(env, l, m, site(ctx));   // el resto sale solo, sin pedir nada
    preparados++;
  }
  return { preparados, perdidos, descartados };
}

// ---------------------------------------------------------------------
/** Envío automático. Devuelve siempre por qué ha enviado o no, para verlo en el registro del reloj. */
async function enviarSolos(ctx: Ctx) {
  const { env } = ctx;
  const ajuste = await ajusteAuto(env);
  if (ajuste.pausa) {
    // las pausas que pone el propio sistema se levantan solas a los 3 días si la cuenta está sana; la de /pausa, solo con /seguir
    if (!ajuste.solo || Date.now() - Date.parse(ajuste.at || "") < 3 * DIAS || (await rebotes(env)) >= REBOTES_FRENO) return { enviado: null, motivo: "en pausa" };
    await guardarAjusteAuto(env, {});
    const c = chats(env)[0];
    if (c) await tg(env, "sendMessage", { chat_id: c, disable_notification: true, text: "▶️ La cuenta vuelve a estar sana: retomo los envíos." }).catch(() => null);
  }
  const minutos = minutosDeEnvio();
  if (!minutos) return { enviado: null, motivo: "fuera de horario" };
  const desde = new Date(`${hoyMadrid()}T00:00:00+01:00`).toISOString();
  const tope = await topeDia(env);
  const hoy = await db<{ enviado_at: string }[]>(env, `lead_mensajes?estado=eq.enviado&canal=eq.email&direccion=eq.saliente&tipo=in.(primero,seguimiento1,seguimiento2)&enviado_at=gte.${desde}&select=enviado_at&order=enviado_at.desc`);
  if (hoy.length >= tope) return { enviado: null, motivo: "tope del día" };
  if (!tocaEnviar(tope - hoy.length, minutos, hoy[0] ? (Date.now() - Date.parse(hoy[0].enviado_at)) / 60_000 : null)) return { enviado: null, motivo: "aún no toca (se reparten por el día)" };
  const chat = chats(env)[0];
  const devueltos = await rebotes(env);
  if (devueltos >= REBOTES_FRENO) {
    await guardarAjusteAuto(env, { pausa: true, solo: true, at: new Date().toISOString(), motivo: `${devueltos} correos devueltos en 3 días` });
    if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `🛑 He parado el envío automático: ${devueltos} correos devueltos en 3 días, y eso pone en riesgo la cuenta de Gmail. Vuelve solo cuando esté limpia (mínimo 3 días); /seguir para reanudar ya. Tus aprobaciones a mano siguen funcionando.` });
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
      if (chat && !m.telegram_msg_id) await tg(env, "sendMessage", { chat_id: chat, disable_notification: true, link_preview_options: { is_disabled: true }, text: `✅ ${m.tipo === "primero" ? "Email" : "Seguimiento"} enviado a ${lead.empresa} (${lead.email}) · ${hoy.length + 1} de ${tope} hoy${senal ? `\n📡 ${SENALES[senal.tipo]}: ${senal.resumen}` : ""}\n${site(ctx)}/leads?id=${lead.id}` }).catch(() => null);
      return { enviado: lead.empresa, hoy: hoy.length + 1, tope };
    } catch (e: any) {
      const motivo = String(e?.message || e).slice(0, 200);
      await marcar("⚠️ No se envió");
      if (/Gmail (4|5)\d\d/.test(motivo)) {          // Gmail rechaza: no insistir
        await guardarAjusteAuto(env, { pausa: true, solo: true, at: new Date().toISOString(), motivo });
        if (chat) await tg(env, "sendMessage", { chat_id: chat, text: `🛑 Gmail ha rechazado un envío (${motivo}). He parado el envío automático y lo reintento solo en 3 días; /seguir para reanudar ya.` });
        return { enviado: null, motivo };
      }
    }
  }
  return { enviado: null, motivo: "nada listo" };
}

// ---------------------------------------------------------------------
/** Se vigila a sí mismo: si una tarea lleva demasiado sin dar señales o falla 3 veces seguidas, avisa por Telegram (una vez al día). */
const MAX_HORAS: Record<string, number> = { enviar: 13, buscar: 2, seguimientos: 2, redactar: 2, radar: 26, bandeja: 26, diario: 26, aprender: 26 };
async function vigilar({ env }: Ctx) {
  const dia = hoyMadrid();
  const filas = await db<{ key: string; value: { at?: string; fallos?: number; texto?: string; dia?: string } }[]>(env, "app_settings?or=(key.like.leads_latido_*,key.eq.leads_vigilancia)&select=key,value");
  if (filas.find((f) => f.key === "leads_vigilancia")?.value.dia === dia) return;
  const mal = filas.flatMap((f) => {
    const t = f.key.replace("leads_latido_", ""), h = (Date.now() - Date.parse(f.value.at || "")) / 36e5;
    if ((f.value.fallos || 0) >= 3) return [`${t}: ${f.value.fallos} fallos seguidos (${f.value.texto})`];
    return MAX_HORAS[t] && h > MAX_HORAS[t] ? [`${t}: ${Math.round(h)} h sin funcionar`] : [];
  });
  const chat = chats(env)[0];
  if (!mal.length || !chat) return;
  await tg(env, "sendMessage", { chat_id: chat, text: `⚠️ Algo no va bien en ALDIA Leads:\n${mal.map((m) => `• ${m}`).join("\n")}` });
  await db(env, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: { key: "leads_vigilancia", value: { dia }, updated_at: new Date().toISOString() } });
}
