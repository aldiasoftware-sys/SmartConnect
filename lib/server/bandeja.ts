// =====================================================================
// Ordenar la bandeja de aldiasoftware@gmail.com
// Cada correo nuevo recibe UNA etiqueta. Lo de personas (clientes, leads,
// gente que escribe) y lo urgente (seguridad, facturas) se queda en la
// bandeja; lo automático (Discord, LinkedIn, redes, herramientas,
// publicidad) se archiva con su etiqueta: no se borra nada.
// Lo llama el reloj de ALDIA Leads cada 10 min (tarea «respuestas»).
// =====================================================================
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { esAvisoCalendly } from "./calendly";
import { anthropic, gmail, type Env } from "./prospeccion";

export type Categoria = { nombre: string; bandeja: boolean; color: { backgroundColor: string; textColor: string } };

export const CATEGORIAS: Record<string, Categoria> = {
  leads:        { nombre: "Leads",          bandeja: true,  color: { backgroundColor: "#16a766", textColor: "#ffffff" } },
  clientes:     { nombre: "Clientes",       bandeja: true,  color: { backgroundColor: "#4a86e8", textColor: "#ffffff" } },
  clientesAuto: { nombre: "Clientes",       bandeja: false, color: { backgroundColor: "#4a86e8", textColor: "#ffffff" } },   // avisos automáticos de sus apps
  importante:   { nombre: "Importante",     bandeja: true,  color: { backgroundColor: "#a479e2", textColor: "#ffffff" } },   // una persona escribe algo que hay que atender
  personas:     { nombre: "Otros",          bandeja: false, color: { backgroundColor: "#e3d7ff", textColor: "#000000" } },   // ventas en frío, invitaciones, cosas sin acción
  seguridad:    { nombre: "Seguridad",      bandeja: true,  color: { backgroundColor: "#cc3a21", textColor: "#ffffff" } },
  seguridadVieja: { nombre: "Seguridad",    bandeja: false, color: { backgroundColor: "#cc3a21", textColor: "#ffffff" } },
  facturas:     { nombre: "Facturas",       bandeja: false,  color: { backgroundColor: "#ffad47", textColor: "#ffffff" } },
  discord:      { nombre: "Discord",        bandeja: false, color: { backgroundColor: "#a4c2f4", textColor: "#000000" } },
  linkedin:     { nombre: "LinkedIn",       bandeja: false, color: { backgroundColor: "#c9daf8", textColor: "#000000" } },
  redes:        { nombre: "Redes sociales", bandeja: false, color: { backgroundColor: "#f6c5be", textColor: "#000000" } },
  herramientas: { nombre: "Herramientas",   bandeja: false, color: { backgroundColor: "#cccccc", textColor: "#000000" } },
  publicidad:   { nombre: "Publicidad",     bandeja: false, color: { backgroundColor: "#efefef", textColor: "#666666" } },
};

const CLIENTES = /(^|\.)(funandtickets\.(com|app)|silvastylostudio\.es)$/;
const DISCORD = /(^|\.)discord(app)?\.com$/;
const LINKEDIN = /(^|\.)linkedin\.com$/;
const REDES = /(^|\.)(facebookmail\.com|facebook\.com|meta\.com|instagram\.com|tiktok\.com|twitch\.tv|youtube\.com|x\.com|twitter\.com|threads\.net|pinterest\.com)$/;
const HERRAMIENTAS = /(^|\.)(github\.com|netlify\.com|hostinger\.com|supabase\.(com|io)|notion\.(so|com)|openai\.com|anthropic\.com|claude\.com|heygen\.com|runwayml\.com|apify\.com|dropbox\.com|brevo\.com|setmore\.com|fathom\.video|bokun\.io|tramitapp\.com|cloudflare\.com|vercel\.com|google\.com|n8n\.io|resend\.(com|dev)|elevenlabs\.io|higgsfield\.ai|stripe\.com|link\.com|canva\.com|figma\.com|zoom\.us|calendly\.com|telegram\.org|whatsapp\.com|apple\.com|microsoft\.com|godaddy\.com)$/;
const PUBLICIDAD = /(^|\.)(hbomax\.com|microsoftadvertising\.com)$|^(learn|comms|marketing|news|newsletter|promo|promos|offers|info|em|e|mail|email|updates|go|hello)\./;
const SEGURIDAD = /(c[oó]digo|\bcode\b|\bPIN\b|contrase[ñn]a|password|inicio de sesi[oó]n|sign[- ]?in|nueva conexi[oó]n|new (login|sign)|alerta de seguridad|security alert|alerte de s[ée]curit[ée]|verifica|verify|two-step|2fa|acceso a tu cuenta)/i;
const FACTURAS = /(factura|invoice|receipt|recibo|tu pago|your payment|payment (received|failed)|cargo|renovaci[oó]n|subscription renew|pedido confirmado)/i;
const AUTOMATICO = /(citas|reservas|avisos|no-?reply|noreply|notifications?|mailer|bounce|newsletter|news|marketing|updates?|info|team|hello|support|soporte)@/i;
/** Remitentes que nunca son una persona. Sin info@, hello@ o team@: muchos clientes escriben desde ahí (17-12: la
 *  respuesta de Marga, de FollowMe Toledo, desde info@ acabó archivada en «Publicidad»). */
const MAQUINA = /(no-?reply|noreply|notifications?|mailer|bounce|newsletter|news|marketing|updates?)@/i;

export function clasificar(m: { de: string; asunto: string; lista: boolean }, esLead: boolean): keyof typeof CATEGORIAS {
  if (esLead) return "leads";
  const email = (m.de.match(/<([^>]+)>/)?.[1] || m.de).trim().toLowerCase();
  const dom = email.split("@")[1] || "";
  if (CLIENTES.test(dom)) return AUTOMATICO.test(email) ? "clientesAuto" : "clientes";
  if (SEGURIDAD.test(m.asunto)) return "seguridad";
  // Solo es «factura» si la manda una máquina: si la escribe una persona (18-12: Sandra, de TourReview, con
  // «renovación» en el asunto, acabó archivada), pasa a «personas» y decide Claude Haiku.
  if (FACTURAS.test(m.asunto) && !LINKEDIN.test(dom) && (m.lista || AUTOMATICO.test(email))) return "facturas";
  if (DISCORD.test(dom)) return "discord";
  if (LINKEDIN.test(dom)) return "linkedin";
  if (REDES.test(dom)) return "redes";
  if (PUBLICIDAD.test(dom) && !HERRAMIENTAS.test(dom.split(".").slice(-2).join("."))) return "publicidad";
  if (HERRAMIENTAS.test(dom)) return "herramientas";
  if (m.lista || MAQUINA.test(email)) return "publicidad";
  return "personas";
}

/** Crea las etiquetas que falten y devuelve nombre → id. */
export async function etiquetas(env: Env) {
  const r = await gmail(env, "labels");
  const ids = new Map<string, string>((r.labels || []).map((l: any) => [l.name.toLowerCase(), l.id]));   // Gmail no distingue mayúsculas (ya existía «importante»)
  for (const c of Object.values(CATEGORIAS)) {
    if (ids.has(c.nombre.toLowerCase())) continue;   // (Clientes y Seguridad aparecen dos veces: se crean una sola)
    const n = await gmail(env, "labels", { method: "POST", body: { name: c.nombre, labelListVisibility: "labelShow", messageListVisibility: "show", color: c.color } })
      .catch(() => gmail(env, "labels", { method: "POST", body: { name: c.nombre, labelListVisibility: "labelShow", messageListVisibility: "show" } }));
    ids.set(c.nombre.toLowerCase(), n.id);
  }
  return ids;
}

/** Ordena lo que hay en la bandeja sin etiqueta nuestra. `query` por defecto: lo de los últimos 2 días. */
export async function ordenarBandeja(env: Env, o: { hilosLeads?: Set<string>; query?: string; max?: number } = {}) {
  const ids = await etiquetas(env);
  const nuestras = new Set(Object.values(CATEGORIAS).map((c) => ids.get(c.nombre.toLowerCase())!));
  const max = o.max ?? 60;
  const lista: { id: string; threadId: string }[] = [];
  let token = "";
  do {
    const r = await gmail(env, `messages?q=${encodeURIComponent(o.query || "in:inbox newer_than:2d")}&maxResults=${Math.min(max, 500)}${token ? `&pageToken=${token}` : ""}`);
    lista.push(...(r.messages || []));
    token = r.nextPageToken || "";
  } while (token && lista.length < max);
  const grupos = new Map<string, string[]>();
  const hace1dia = Date.now() - 86400_000;
  let vistos = 0;
  for (const m of lista.slice(0, max)) {
    const d = await gmail(env, `messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe`);
    if ((d.labelIds || []).some((l: string) => nuestras.has(l))) continue;
    const h = (n: string) => (d.payload?.headers || []).find((x: any) => x.name.toLowerCase() === n)?.value || "";
    if (esAvisoCalendly(h("from"))) continue;   // las citas las trata calendly.ts: se quedan en la bandeja con la etiqueta «Reuniones»
    let cat: string = clasificar({ de: h("from"), asunto: h("subject"), lista: !!h("list-unsubscribe") }, !!o.hilosLeads?.has(m.threadId));
    if (cat === "seguridad" && Number(d.internalDate) < hace1dia) cat = "seguridadVieja";   // un código viejo ya no sirve: fuera de la bandeja
    if (cat === "personas" && env.ANTHROPIC_API_KEY && (await esImportante(env, h("from"), h("subject"), d.snippet || "").catch(() => true))) cat = "importante";
    grupos.set(cat, [...(grupos.get(cat) || []), m.id]);
    vistos++;
  }
  const resumen: Record<string, number> = {};
  for (const [cat, msgs] of grupos) {
    const c = CATEGORIAS[cat];
    for (let i = 0; i < msgs.length; i += 1000)
      await gmail(env, "messages/batchModify", { method: "POST", body: { ids: msgs.slice(i, i + 1000), addLabelIds: [ids.get(c.nombre.toLowerCase())], removeLabelIds: c.bandeja ? [] : ["INBOX"] } });
    resumen[c.nombre] = (resumen[c.nombre] || 0) + msgs.length;
  }
  // Lo que ya caducó: códigos de seguridad de ayer fuera de la bandeja.
  const viejos = await gmail(env, `messages?q=${encodeURIComponent("in:inbox label:Seguridad older_than:1d")}&maxResults=100`);
  if (viejos.messages?.length) await gmail(env, "messages/batchModify", { method: "POST", body: { ids: viejos.messages.map((m: any) => m.id), removeLabelIds: ["INBOX"] } });
  return { ordenados: vistos, ...resumen };
}

/** Claude Haiku decide si el correo de una persona merece estar en la bandeja. Si falla, se queda (mejor ver de más que perder algo). */
async function esImportante(env: Env, de: string, asunto: string, extracto: string) {
  const msg: any = await anthropic(env).beta.messages.parse({
    model: "claude-haiku-5-5", max_tokens: 200,
    system: "Ordenas el correo de ALDIA Project (estudio de automatización e IA para pymes; equipo: Guille y Millán). Decide si este correo lo escribe una persona que espera algo de nosotros y hay que atenderlo: un cliente o posible cliente, un proveedor con algo concreto, un compañero, una cita o presupuesto, algo con fecha o dinero. NO es importante: venta en frío o prospección dirigida a nosotros, newsletters, invitaciones genéricas o automáticas, encuestas, avisos sin acción.",
    output_config: { format: betaZodOutputFormat(z.object({ importante: z.boolean() })) },
    messages: [{ role: "user", content: `De: ${de}\nAsunto: ${asunto}\nExtracto: ${extracto.slice(0, 600)}` }],
  } as any);
  return msg.parsed_output?.importante !== false;
}
