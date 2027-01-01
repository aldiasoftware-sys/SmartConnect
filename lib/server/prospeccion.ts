// ALDIA LEADS · motor de captación (09-12-2026). Lo usan las funciones de functions/api/leads/*.
// Buscar (Google Places) → auditar su web → Claude puntúa 0-100 y redacta → Telegram para aprobar → Gmail envía.
// Aquí viven todas las claves: nunca llegan al navegador.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Radar } from "../radar";
import type { Calidad, Ficha, Intento } from "./redactor";
import { z } from "zod";
import { Env as NlEnv, db } from "./nl";

export type Env = NlEnv & {
  ANTHROPIC_API_KEY?: string;
  GOOGLE_PLACES_KEY?: string;
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REFRESH_TOKEN?: string;
  /** Nombre que ve el cliente en el «De:» (por defecto «Guille · ALDIA Project») */
  LEADS_FROM_NAME?: string;
  LEADS_TELEGRAM_TOKEN?: string;
  /** chat_id de quien aprueba (varios separados por comas: el primero recibe las tarjetas) */
  LEADS_TELEGRAM_CHAT?: string;
  /** secreto compartido con n8n (cabecera x-leads-secret) y con el webhook de Telegram */
  LEADS_SECRET?: string;
  /** enlace para reservar la llamada (Google Calendar / Cal.com); si falta, se propone la auditoría de la web */
  LEADS_CALENDAR_URL?: string;
  /** tarjetas nuevas al día como mucho (por defecto 15) */
  LEADS_LIMITE_DIA?: string;
  /** emails en frío que salen al día como mucho, contando los que aprueba Guille (por defecto 10) */
  LEADS_AUTO_DIA?: string;   // fija los emails al día y anula el ritmo automático
  LEADS_GASTO_DIA?: string;  // tope en $ al día de buscar + redactar + seguimientos + aprender (2)
  GASTO?: Gasto;
  LEADS_AUTO_MAX?: string;   // hasta dónde puede subir solo (25)
};
export type Ctx = { request: Request; env: Env };
/** Gasto de la tarea en curso; lo crea cron.ts en cada petición y `parse` lo va sumando. */
export type Gasto = { tarea: string; dia: string; previo: number; usd: number; llamadas: number };

export const MODEL = "claude-opus-5-5";
// 01-01-2027: escribir y juzgar, con el mejor; leer webs y puntuar empresas, con el barato (mitad de precio)
export const MODEL_ESCRIBIR = "claude-opus-5-6";
export const MODEL_LEER = "claude-sonnet-5-6";
/** $ por millón de tokens: entrada, salida, lectura de caché (escribir caché = entrada × 1,25). */
const PRECIO: Record<string, [number, number, number]> = { "claude-opus-5-6": [4, 20, 0.2], "claude-opus-5-5": [4, 20, 0.2], "claude-sonnet-5-6": [2, 10, 0.1] };
export const NOTA_MINIMA = 70;
export const AUDITORIA_URL = "https://aldiaproject.es/auditoria.html";
/** Vídeo de la presentación de Fun & Tickets: el ejemplo de cliente (agencia de turismo) que va al final del primer email. */
export const VIDEO_FT_URL = "https://www.youtube.com/watch?v=SUOxpAf6USU";

/** Sectores a los que se escribe en frío (17-12-2026, decisión de Guille: de momento solo turismo). Los seguimientos
 *  y las respuestas de leads ya contactados de otros sectores siguen su curso. */
export const SECTORES_ACTIVOS = ["turismo"];
export const sectorActivo = (sector?: string | null) => SECTORES_ACTIVOS.includes((sector || "").toLowerCase());

/** Garantiza que el primer email lleva el vídeo, encima de la firma, aunque Claude se lo salte. */
export function conVideo(cuerpo: string, sector?: string | null): string {
  cuerpo = cuerpo.replace(/Os escribimos porque vuestro email aparece en vuestra web\./, "Hemos encontrado vuestro email en vuestra web.");   // que no se repita «Os escribimos porque»
  if (cuerpo.includes("SUOxpAf6USU")) return cuerpo;
  const linea = esTurismo(sector)
    ? `Por si os sirve de contexto, aquí está el caso de Fun & Tickets en vídeo: ${VIDEO_FT_URL}`
    : `Y para que veáis hasta dónde llegamos, un ejemplo con un cliente nuestro, una agencia de turismo: ${VIDEO_FT_URL}`;
  const i = cuerpo.search(/\n(Un saludo,?\n)?Guille/);   // justo encima de la firma
  return i === -1 ? `${cuerpo}\n\n${linea}` : `${cuerpo.slice(0, i).trimEnd()}\n\n${linea}\n${cuerpo.slice(i)}`;
}
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36";

export type Lead = {
  id: string; empresa: string; sector: string | null; tipo: string | null; ciudad: string | null; direccion: string | null;
  web: string | null; dominio: string | null; telefono: string | null; whatsapp: string | null; email: string | null; emails: string[];
  linkedin_url: string | null; contacto_nombre: string | null; rating: number | null; resenas: number | null; nota: number | null;
  motivo: string | null; senales: { senal: string; prueba: string }[]; servicio: string | null; gancho: string | null;
  etapa: string; gmail_thread_id: string | null; ultimo_envio: string | null; seguimientos: number; auditoria: Auditoria | null;
  valor_estimado: number | null; notas: string | null;
};
export type Mensaje = {
  id: string; lead_id: string; canal: string; direccion: string; tipo: string | null; asunto: string | null; cuerpo: string;
  estado: string; clasificacion: string | null; gmail_message_id: string | null; telegram_msg_id: number | null; created_at: string;
};

// =====================================================================
// 1. Google Places (Text Search New)
// =====================================================================
export type Place = {
  id: string; displayName?: { text: string }; formattedAddress?: string; websiteUri?: string; nationalPhoneNumber?: string;
  internationalPhoneNumber?: string; rating?: number; userRatingCount?: number; primaryTypeDisplayName?: { text: string };
  businessStatus?: string; reviews?: { rating?: number; text?: { text: string }; relativePublishTimeDescription?: string }[];
};

export async function buscarPlaces(env: Env, consulta: string, zona: string, pageToken?: string | null) {
  if (!env.GOOGLE_PLACES_KEY) throw new Error("Falta GOOGLE_PLACES_KEY");
  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-goog-api-key": env.GOOGLE_PLACES_KEY,
      "x-goog-fieldmask": "places.id,places.displayName,places.formattedAddress,places.websiteUri,places.nationalPhoneNumber,places.internationalPhoneNumber,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.businessStatus,places.reviews,nextPageToken",
    },
    body: JSON.stringify({ textQuery: `${consulta} en ${zona}`, languageCode: "es", regionCode: "ES", pageSize: 20, ...(pageToken ? { pageToken } : {}) }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Places ${res.status}: ${j?.error?.message || ""}`.slice(0, 300));
  return { places: (j.places || []) as Place[], next: (j.nextPageToken as string) || null };
}

/** Descarte rápido sin gastar IA: cerrados, sin web, cadenas y franquicias, muy pocas reseñas. */
const CADENAS = /(vivagym|basic-?fit|mcfit|dorsia|vitaldent|sanitas|quir[oó]n|hm hospitales|adeslas|dentix|caser|mapfre|smile ?company|corporaci[oó]n dermoest|centros? ideal|clinicas? baviera|fisiogestion|bodyfit|kiwoko|tiendanimal|anicura|getyourguide|civitatis|viator|tripadvisor|city ?sightseeing|juli[aà] travel|hop.?on)/i;
/** Clientes y empresas propias: nunca se les escribe. */
const PROPIOS = /(fun ?(and|&|y) ?tickets|funandtickets|silva ?stylo|aldiaproject|aldia project)/i;
export function descarteRapido(p: Place, minResenas = 15): string | null {   // B2B tiene pocas reseñas en Google: el cron pasa 3
  if (p.businessStatus && p.businessStatus !== "OPERATIONAL") return "No está operativo";
  if (!p.websiteUri) return "Sin web (no hay de dónde sacar email ni señales)";
  if (PROPIOS.test(`${p.displayName?.text} ${p.websiteUri}`)) return "Es cliente o empresa nuestra";
  if (CADENAS.test(`${p.displayName?.text} ${p.websiteUri}`)) return "Cadena o franquicia";
  if ((p.userRatingCount || 0) < minResenas) return "Muy pocas reseñas (negocio muy pequeño o nuevo)";
  if (/(facebook|instagram|linktr\.ee|wa\.me|google\.com|business\.site)/i.test(p.websiteUri)) return "Sin web propia";
  return null;
}

export const dominioDe = (url?: string | null) => {
  try { return url ? new URL(url).hostname.replace(/^www\./, "").toLowerCase() : null; } catch { return null; }
};

// =====================================================================
// 2. Auditoría de su web (sin IA: texto, emails, tecnología, señales)
// =====================================================================
export type Auditoria = {
  url: string; ok: boolean; titulo: string; texto: string; emails: string[]; telefonos: string[]; whatsapp: string | null;
  linkedin: string | null; instagram: string | null; tecnologia: string[]; reservas: string[]; chat: string[]; paginas: string[]; error?: string; resenasGoogle?: string[];
  empleo?: { url: string; texto: string } | null;
  pista?: Radar | null; radar?: Radar | null; radar_visto?: string; radar_reev?: string;   // ver lib/radar.ts
  ficha?: Ficha | null; calidad?: Calidad | null; intentos_email?: number; intento?: Intento;   // lib/server/redactor.ts
  enfoque?: string;      // qué forma de email se ha probado con ellos (lib/server/aprender.ts)
};

const TECH: [string, RegExp][] = [
  ["WordPress", /wp-content|wordpress/i], ["Wix", /wix\.com|wixstatic/i], ["Squarespace", /squarespace/i], ["Shopify", /cdn\.shopify|shopify/i],
  ["Webflow", /webflow/i], ["Jimdo", /jimdo/i], ["Google Sites", /sites\.google/i], ["Next.js", /__next/i], ["WooCommerce", /woocommerce/i],
  // software de gestión (si lo nombran, hay procesos internos que conectar)
  ["SAP", /\bSAP\b/], ["Navision / Business Central", /navision|business central|dynamics 365/i], ["Sage", /\bsage\b/i], ["A3", /\ba3 ?(erp|innuva|asesor|nom)/i],
  ["Holded", /holded/i], ["Odoo", /odoo/i], ["Salesforce", /salesforce/i], ["HubSpot", /hubspot/i], ["Zoho", /zoho/i], ["Factorial", /factorial/i],
  ["Área de clientes", /(área|portal|zona) (de )?clientes|acceso clientes|client(e)? login/i],
  // señales de tamaño
  ["Ofertas de empleo", /trabaja con nosotros|únete a nuestro equipo|ofertas de empleo|careers|empleo/i],
  ["Varias sedes", /delegaciones|nuestras sedes|oficinas en|centros en|sucursales|almacenes en/i],
  ["Flota / técnicos", /flota|furgonetas|camiones|técnicos propios|equipo técnico|cuadrillas/i],
  ["Certificación ISO", /iso ?9001|iso ?14001/i],
];
const RESERVAS: [string, RegExp][] = [
  ["Bokun", /bokun/i], ["FareHarbor", /fareharbor/i], ["Rezdy", /rezdy/i], ["TuriTop", /turitop/i], ["Regiondo", /regiondo/i],
  ["Checkfront", /checkfront/i], ["Peek", /peek\.com|peekpro/i], ["Bookeo", /bookeo/i], ["Trekksoft", /trekksoft/i], ["Xola", /xola/i],
  ["Civitatis (widget)", /civitatis/i], ["GetYourGuide (widget)", /getyourguide/i], ["Viator (widget)", /viator\.com/i], ["Ventrata", /ventrata/i],
  ["Doctoralia", /doctoralia/i], ["Clinic Cloud", /cliniccloud/i], ["Setmore", /setmore/i], ["Calendly", /calendly/i], ["Booksy", /booksy/i],
  ["Treatwell", /treatwell/i], ["Fresha", /fresha/i], ["Reservio", /reservio/i], ["SimplyBook", /simplybook/i], ["Acuity", /acuityscheduling/i],
  ["Timp", /timp\.pro|gettimp/i], ["Bewe", /bewe\.(io|co)/i], ["Gesden", /gesden/i], ["Koibox", /koibox/i], ["Flowww", /flowww/i],
  ["Mindbody", /mindbody/i], ["Deporsite", /deporsite/i], ["Stripe", /js\.stripe\.com/i], ["Redsys", /redsys|sis\.redsys/i], ["Escape room (motor)", /escapeall|bookingkit|erbooking/i],
];
const CHAT: [string, RegExp][] = [
  ["Tidio", /tidio/i], ["Crisp", /crisp\.chat/i], ["Intercom", /intercom/i], ["Tawk", /tawk\.to/i], ["ManyChat", /manychat/i],
  ["Zendesk", /zdassets|zendesk/i], ["HubSpot", /hs-scripts|hubspot/i], ["Joinchat (WhatsApp)", /joinchat|wa\.me|api\.whatsapp/i],
  ["Chatbot IA", /botpress|voiceflow|chatbase|landbot|dialogflow|typebot/i],
];

const EMAIL_MALO = /(\.(png|jpe?g|gif|webp|svg)$|sentry|wixpress|example\.|domain\.|email\.com$|tuemail|youremail|@sentry|godaddy|cloudflare|@2x|u00|agpd\.es|aepd\.es|^(tu|you|your|name|nombre|email|correo)@|^(legal|lopd|rgpd|gdpr|dpo|dpd|privacidad|privacy|protecciondedatos|careers|jobs|empleo|rrhh|cv|webmaster|no-?reply|abuse)@)/i;
/** Direcciones de atención al cliente: solo si no hay otra. */
const EMAIL_ULTIMO = /^(soporte|support|help|ayuda|reclamaciones|marketing|comercialsur)@/i;
const PAGINA_EMPLEO_URL = /trabaj[ao]|empleo|unete|career|\/jobs?\b|vacan|join-|work-with/i;
const PAGINA_LEGAL_URL = /legal|privacidad|privacy|terminos|condiciones|terms|impress/i;
/** Emails ocultos por Cloudflare (data-cfemail). */
const cfEmail = (h: string) => { const k = parseInt(h.slice(0, 2), 16); return (h.slice(2).match(/../g) || []).map((x) => String.fromCharCode(parseInt(x, 16) ^ k)).join(""); };
/** Emails de un texto mirando solo alrededor de cada «@»: pasar la expresión por un HTML entero con código o imágenes incrustadas
 *  llegaba a 3 s de CPU y Cloudflare corta la petición (error 1102). */
function emailsEn(t: string): string[] {
  const out: string[] = [];
  for (let i = t.indexOf("@"), n = 0; i >= 0 && n < 400; i = t.indexOf("@", i + 1), n++) {
    const antes = t.slice(Math.max(0, i - 64), i).match(/[a-z0-9._%+-]+$/i), despues = t.slice(i + 1, i + 80).match(/^[a-z0-9.-]+\.[a-z]{2,}/i);
    if (antes && despues) out.push(`${antes[0]}@${despues[0]}`);
  }
  return out;
}
export const limpiaHtml = (h: string) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>/gi, " ")
  .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section)>/gi, "\n").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#?\w+;/g, " ").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

export async function bajar(url: string, ms = 8000): Promise<{ html: string; url: string } | null> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { "user-agent": UA, accept: "text/html", "accept-language": "es-ES,es" }, redirect: "follow", signal: ctl.signal });
    if (!r.ok || !(r.headers.get("content-type") || "").includes("html")) return null;
    return { html: (await r.text()).slice(0, 400_000), url: r.url };
  } catch { return null; } finally { clearTimeout(t); }
}

/** Lee la portada y hasta 3 páginas útiles (contacto, empleo, reservas); si no aparece ningún email, también aviso legal y privacidad. Máximo 7 peticiones. */
export async function auditarWeb(web: string): Promise<Auditoria> {
  const base: Auditoria = { url: web, ok: false, titulo: "", texto: "", emails: [], telefonos: [], whatsapp: null, linkedin: null, instagram: null, tecnologia: [], reservas: [], chat: [], paginas: [] };
  const home = await bajar(web);
  if (!home) return { ...base, error: "La web no responde o no es HTML" };
  const htmls = [home.html]; const paginas = [home.url];
  const hrefs = Array.from(home.html.matchAll(/href=(?:["']([^"'#]+)["']|([^\s"'>#]+))/gi)).map((m) => (m[1] || m[2]).replace(/&amp;/g, "&"));
  const host = dominioDe(home.url);
  const internas = Array.from(new Set(hrefs.map((h) => { try { return new URL(h, home.url).toString(); } catch { return ""; } })
    .filter((u) => u && dominioDe(u) === host)));
  const utiles = internas.filter((u) => /contact|contacto|reserv|book|cita|precio|tarifa|sobre|nosotros|about|equipo|empresa|quienes|servicios|trabaja|empleo|sedes|delegaciones/i.test(u));
  const deEmpleo = internas.find((u) => PAGINA_EMPLEO_URL.test(u.replace(/\?.*$/, "")));
  const ordenadas = [...utiles.filter((u) => /contact/i.test(u)).slice(0, 1), ...(deEmpleo ? [deEmpleo] : []), ...utiles.filter((u) => /reserv|book|cita/i.test(u)), ...utiles].filter((u, i, a) => a.indexOf(u) === i);
  for (const u of ordenadas.slice(0, 3)) { const p = await bajar(u, 6000); if (p) { htmls.push(p.html); paginas.push(p.url); } }
  const vistos = new Set<string>(); let leidos = 0;
  const buscarEmails = () => {                       // cada página se mira una sola vez
    for (; leidos < htmls.length; leidos++) {
      // muchas webs esconden el email letra a letra (&#105;&#110;…)
      const t = htmls[leidos].replace(/&#(x?)([0-9a-f]{2,4});/gi, (_, x, n) => String.fromCharCode(parseInt(n, x ? 16 : 10))).replace(/%40/g, "@");
      const ocultos = Array.from(t.matchAll(/data-cfemail="([0-9a-f]+)"/gi)).map((m) => cfEmail(m[1]));
      const mailtos = Array.from(t.matchAll(/mailto:([^"'?\s>]{3,120})/gi)).map((m) => { try { return decodeURIComponent(m[1]); } catch { return m[1]; } });
      const suyos = emailsEn(t).filter((e) => host && e.toLowerCase().endsWith(`@${host}`));   // en el código solo valen los de su dominio
      for (const e of [...mailtos, ...ocultos, ...emailsEn(limpiaHtml(t)), ...suyos]) vistos.add(e.toLowerCase().trim().replace(/[.,;:]+$/, ""));
    }
    const orden = (e: string) => (EMAIL_ULTIMO.test(e) ? 2 : 0) + (host && e.endsWith(`@${host}`) ? 0 : 1);
    return Array.from(vistos).filter((e) => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e) && !EMAIL_MALO.test(e)).sort((x, y) => orden(x) - orden(y)).slice(0, 8);
  };
  let emails = buscarEmails();
  if (!emails.length) {
    // sin email a la vista: aviso legal, privacidad y las direcciones de contacto habituales aunque la portada no las enlace
    const raiz = new URL(home.url).origin;
    const probar = [...internas.filter((u) => /contact/i.test(u)).slice(1, 2), ...["/contacto", "/contact"].filter(() => !paginas.some((u) => /contact/i.test(u))).map((x) => raiz + x),
      ...internas.filter((u) => PAGINA_LEGAL_URL.test(u)).slice(0, 2), `${raiz}/aviso-legal`].filter((u, i, l) => !paginas.includes(u) && l.indexOf(u) === i).slice(0, 3);
    for (const u of probar) { if (emails.length) break; const p = await bajar(u, 6000); if (p) { htmls.push(p.html); paginas.push(p.url); emails = buscarEmails(); } }
  }
  const iEmpleo = paginas.findIndex((u, i) => i > 0 && PAGINA_EMPLEO_URL.test(u.replace(/\?.*$/, "")));
  const empleo = iEmpleo > 0 ? { url: paginas[iEmpleo], texto: limpiaHtml(htmls[iEmpleo]).slice(0, 6000) } : null;
  const todo = htmls.join("\n");
  const wa = todo.match(/(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{8,15})/i);
  const tels = Array.from(new Set((limpiaHtml(todo).match(/(?:\+34[\s.]?)?[6789]\d{2}[\s.]?\d{2,3}[\s.]?\d{2,3}[\s.]?\d{0,3}/g) || []).map((t) => t.replace(/[\s.]/g, "")).filter((t) => t.length >= 9))).slice(0, 4);
  const li = todo.match(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|in)\/[^"'\s<>?]+/i);
  const ig = todo.match(/https?:\/\/(?:www\.)?instagram\.com\/[^"'\s<>?/]+/i);
  const titulo = (home.html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || "").trim().slice(0, 160);
  const texto = htmls.map((h, i) => `--- ${paginas[i]} ---\n${limpiaHtml(h).slice(0, i === 0 ? 4500 : 2500)}`).join("\n\n");
  const hits = (list: [string, RegExp][]) => list.filter(([, rx]) => rx.test(todo)).map(([n]) => n);
  return { ...base, url: home.url, ok: true, titulo, texto, emails, telefonos: tels, whatsapp: wa ? wa[1] : null, linkedin: li ? li[0] : null,
    instagram: ig ? ig[0] : null, tecnologia: hits(TECH), reservas: hits(RESERVAS), chat: hits(CHAT), paginas, empleo };
}

// =====================================================================
// 3. Claude: puntuar y redactar
// =====================================================================
export const anthropic = (env: Env) => new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1 });

export const SOBRE_ALDIA = `ALDIA Project (aldiaproject.es) es un estudio español de automatización e IA para pymes. Equipo pequeño: Guille y Millán.
Qué hacemos:
- Automatización de procesos internos con IA: pedidos que entran solos en el ERP, facturas y albaranes leídos y contabilizados, cobros conciliados, partes de trabajo y firmas en el móvil, planificación de rutas, técnicos o turnos, presupuestos en minutos, informes que se hacen solos; conectamos las herramientas que ya usan (ERP, CRM, Excel, email, plataformas) sin cambiarlas (n8n, Supabase, Claude).
- Paneles de dirección: todos los datos de la empresa en un sitio, en tiempo real, con alertas y un asistente que responde preguntas sobre sus datos.
- Agentes y chatbots: atienden 24/7 en web, WhatsApp o Telegram, conectados a sus sistemas (consultan pedidos, stock, agenda) y registran lo que hacen.
- Apps a medida: paneles internos, portales de cliente, partes de trabajo en el móvil, datos centralizados.
- Webs que convierten: rápidas, con SEO técnico y formularios conectados a CRM o WhatsApp.
- SaaS: construimos productos de suscripción completos.
Casos reales:
- Fun & Tickets (agencia de tours en Madrid, una de las grandes de su sector): más de 43.000 reservas al año, y han multiplicado por 2,5 sus reservas desde 2022 sin que el trabajo de oficina crezca con ellas. Las reservas de GetYourGuide, Viator, Tripadvisor, Headout y Civitatis entran solas en su app (unas 150 al día, 99,96 % sin errores, unas 5 h al día de trabajo manual menos). Las liquidaciones de guías y los cobros por canal (millones de euros al año) se cuadran solos, al céntimo. Hemos medido unas 3.500 horas al año de tareas a mano que desaparecen (el trabajo de unas 2 personas). Reseñas de todas las plataformas en un panel.
- SOLO para empresas de turismo y actividades. A cualquier otro sector NO se le menciona Fun & Tickets.
- Cómo usar las cifras (solo turismo): abre el párrafo del caso con la cifra MÁS GRANDE que encaje con su dolor (43.000 reservas al año, millones de euros cuadrados al céntimo, ×2,5 en reservas, 3.500 horas al año), en una sola frase rotunda; máximo 2-3 cifras por email. NUNCA digas que el crecimiento de F&T lo causamos nosotros ni inventes porcentajes de facturación: solo estas cifras.
- Silva Stylo Studio (barbería en Camarma): app propia de citas con recordatorios que sustituyó a Setmore.
Forma de empezar: auditoría gratuita (llamada de 45 min) en la que decimos qué automatizar primero y cuánto tiempo devuelve. Luego piloto de 2-4 semanas (1.500-4.000 €) y mantenimiento mensual.`;

const CLIENTE_IDEAL = `A quién SÍ buscamos (nota alta): empresas que se puedan permitir un proyecto serio y que lo NECESITEN por dentro.
- Tamaño: de unas 10 a 250 personas, con gerencia o dirección accesible y facturación de cientos de miles a decenas de millones. Señales: equipo o departamentos en la web, varias sedes o delegaciones, flota o técnicos, ofertas de empleo (sobre todo administrativo, operaciones, atención al cliente), clientes empresa, certificaciones ISO, muchos servicios o productos, años de trayectoria.
- Necesidad INTERNA (lo que más puntúa): procesos que hoy pasan a mano entre personas y programas: pedidos que llegan por email/teléfono y se teclean en el ERP, facturas y albaranes que se pican, partes de trabajo en papel, planificación de rutas, técnicos o turnos en Excel, presupuestos que tardan días, cobros y conciliaciones a mano, stock que no cuadra, datos repartidos en 4 herramientas sin un panel de dirección, liquidaciones o comisiones calculadas en hojas de cálculo, informes que alguien monta cada lunes.
- Atención al cliente automática (chatbot, WhatsApp) solo suma si va CONECTADA a esos procesos internos; por sí sola no justifica nota alta.
- Sectores que encajan muy bien: transporte y logística, distribución y mayoristas, instalaciones y mantenimiento, construcción y reformas, limpieza y servicios a empresas, seguridad, eventos y catering, formación, asesorías y gestorías, inmobiliarias con gestión de alquileres, alquiler de maquinaria, fabricación ligera, y en turismo los operadores grandes (excursiones, receptivos, DMC, turismo activo con equipo) que venden en GetYourGuide/Viator/Civitatis (el caso F&T es idéntico).
A quién NO (nota máx. 55): negocios de menos de ~10 personas (una clínica de barrio, un estudio, un autónomo), cadenas y franquicias, quienes solo necesitarían un chatbot o una web, los que ya tienen todo integrado y sin quejas, webs abandonadas, administraciones públicas, competidores (agencias de marketing, desarrollo o automatización).`;

/** Turismo (17-12-2026): buscamos operadores que viven el mismo problema que tenía Fun & Tickets. */
const CLIENTE_IDEAL_TURISMO = `A quién SÍ buscamos (nota alta): operadores de turismo que viven el mismo problema que tenía Fun & Tickets.
- Operadores de tours, free tours, excursiones, visitas guiadas, receptivos/DMC, turismo activo y experiencias CON EQUIPO: varios guías o monitores (nombres distintos en las reseñas), varias rutas o actividades al día, varios idiomas, grupos y privados.
- Volumen: cientos o miles de reseñas, venta en varias plataformas (GetYourGuide, Viator, Civitatis, Tripadvisor, Headout) o motor de reservas propio (Bokun, FareHarbor, TuriTop, Regiondo, Rezdy, Ventrata…), oficinas o puntos de encuentro fijos, ofertas de empleo para guías.
- Cuanto más se parezca su operativa a la de F&T, más nota: muchas reservas que llegan por varios canales, muchos guías que asignar y liquidar, cobros por canal que cuadrar, presupuestos de grupos.
A quién NO (nota máx. 55): guías autónomos o negocios de 1-3 personas, hoteles y alojamientos, restaurantes, tiendas, alquiler de bicis, barcos o coches sin guías, oficinas de turismo públicas, museos y monumentos, grandes multinacionales y cadenas, plataformas y agencias online (GetYourGuide, Civitatis…), competidores (software de reservas, agencias de marketing o desarrollo).
Escala: 80 o más solo con pruebas claras de equipo de guías Y volumen; 70-79 si encaja pero con menos pruebas; por debajo de 70 si no se ve el problema.`;
const clienteIdeal = (sector?: string | null) => (esTurismo(sector) ? CLIENTE_IDEAL_TURISMO : CLIENTE_IDEAL);

/** Primer email a turismo (17-12-2026, pedido de Guille): profesional, sin vender; el caso F&T despierta el interés
 *  y la pregunta invita a que nos cuenten su caso por email. Objetivo único: que contesten. */
const ESTILO_TURISMO = `Cómo escribimos a un operador de turismo (email en frío, España, B2B). Objetivo ÚNICO: que contesten. En este email NO vendemos nada: contamos un caso real que se parece al suyo y les hacemos una pregunta fácil sobre cómo trabajan.
Tono: profesional, sereno, de igual a igual, como alguien del sector que escribe a un colega. Español de España, tratando de vosotros, plural de empresa («en ALDIA hemos montado»), nunca «yo».
Prohibido el lenguaje comercial: «solución», «optimizar», «potenciar», «siguiente nivel», «transformación digital», «IA de última generación», «sin compromiso», «oportunidad», «¿os interesa?», «gratis», exclamaciones, emojis, negritas y mayúsculas de énfasis.
Longitud: 90-130 palabras de cuerpo (sin contar firma, enlace ni línea de baja). Párrafos de 1-2 frases: que se lea en 30 segundos en el móvil.
Estructura, en este orden:
1. Saludo: «Hola, {nombre}:» si sabemos el nombre del responsable; si no, «Hola, equipo de {empresa}:».
2. Quiénes somos y por qué les escribimos: en ALDIA hemos montado el sistema con el que Fun & Tickets (operador de tours de Madrid, más de 43.000 reservas al año) lleva su operativa, y les escribimos porque un detalle REAL y concreto de SU negocio, sacado de las pruebas (sus guías nombrados en las reseñas, sus rutas, idiomas, canales de venta, grupos, su motor de reservas…), se parece mucho a lo que tenía F&T. 1-2 frases.
3. El caso, en 2-3 frases sobrias, como hechos y sin adjetivos, con 1-2 cifras reales como mucho, elegidas por lo que más se parezca a SU operativa: las reservas de todas las plataformas entran solas en un mismo sitio; los guías se asignan y se liquidan al céntimo, sin hojas de cálculo; los cobros por canal cuadran solos; unas 3.500 horas al año de trabajo de oficina menos.
4. UNA sola pregunta concreta sobre SU operativa, que se pueda contestar en una línea y que a un gerente le apetezca contestar. Basada en lo que hemos visto, sin dar por hecho que lo hacen mal. Ejemplos de tono (no los copies): «¿Cómo lleváis hoy la asignación y la liquidación de los guías: hoja de cálculo, un programa propio, algo dentro de Bokun?» · «Las reservas de GetYourGuide y Civitatis, ¿las pasáis a mano o ya os entran solas?».
5. El ofrecimiento, una frase: si nos lo contáis por aquí en un par de líneas, os decimos con franqueza qué automatizaríamos en vuestro caso y qué no merece la pena; y si lo preferís, lo vemos en una videollamada corta. Sin presión.
6. En su propia línea, el vídeo del caso: @@VIDEO@@
7. Firma exacta: «Un saludo,\\nGuille\\nALDIA Project · aldiaproject.es».
8. Última línea, aparte: «Hemos encontrado vuestro email en vuestra web. Si no es un tema para vosotros, respondednos "no" y no volvemos a escribir.»
Asunto: 2-6 palabras, sobrio, en minúscula salvo nombres propios, que parezca escrito por una persona y no por marketing; mejor si nombra a F&T o algo suyo (p. ej. «{empresa} y el caso de Fun & Tickets», «pregunta sobre vuestros guías», «reservas y guías en {empresa}»). Nada de «propuesta», «colaboración», «oportunidad», «gratis».
Credibilidad: solo las cifras del caso F&T de arriba; nunca inventes datos suyos (número de guías, de reservas, qué programa usan) que no estén en las pruebas; nunca digas que hemos hecho crecer a F&T; no nombres a otros clientes.
Nada de precios, plazos, auditoría ni más enlaces que el del vídeo.
Nota de LinkedIn: null.`;

const ESTILO_BASE = `Cómo escribimos (email en frío, España, B2B). El email tiene que VENDER: que el gerente piense «esto lo quiero yo».
- 100 % PERSONALIZADO: salvo la firma, el enlace y la línea de baja, ninguna frase puede servir igual para otra empresa. Usa su nombre, sus servicios, su zona, sus herramientas, lo que dicen sus clientes. Si una frase se puede copiar a otro email, reescríbela.
- Español de España, tuteo, seguro y directo, con energía pero sin sonar a publicidad. Plural de empresa («en ALDIA automatizamos», «vimos», «os montamos»), nunca «yo».
- 120-160 palabras en el cuerpo (sin contar firma, enlaces ni línea de baja). Párrafos de 1-2 frases. Sin emojis, sin negritas, sin más enlaces que el de la auditoría y el del vídeo.
- Estructura:
  1. Apertura: un detalle REAL y concreto de su negocio sacado de las pruebas (una reseña, cómo reservan, una plataforma). Nunca genérico.
  2. El cuello de botella que eso crea y lo que les cuesta (horas, reservas que se pierden, errores, crecer = contratar más oficina). Una frase, con tensión.
  3. @@PRUEBA@@
  4. Lo que haríamos con ELLOS en concreto (una frase: qué cuello de botella quitamos primero y qué ganan).
  5. Cierre: una pregunta suave y abierta, en tono de propuesta, SIN pedir llamada ni reunión (p. ej. «¿Os encajaría algo así en [empresa]?», «¿Tiene sentido que os contemos cómo lo veríamos?»).
- Tono de idea o propuesta, no de afirmación: «se nos ocurre», «podríamos», «una idea sería», «por lo que vemos». Nunca damos por hecho cómo trabajan por dentro.
- Credibilidad: NUNCA nombres a un cliente de otro sector ni digas «varias empresas de vuestro sector». Nada de cifras inventadas.
- Ingresos: habla de ingresos como lo que GANAN ELLOS (vender más con el mismo equipo, no perder reservas, crecer sin contratar). NUNCA afirmes que hemos subido la facturación de un cliente ni des un % de ingresos: no está medido y si lo comprueban perdemos credibilidad.
- Justo debajo de la pregunta, en su propia línea y solo en este primer email: «Por si os sirve, aquí podéis pedir una auditoría gratuita: https://aldiaproject.es/auditoria.html» En seguimientos y respuestas NO se repite.
- Justo después, en su propia línea y solo en este primer email, el VÍDEO como ejemplo de cliente: @@VIDEO@@ Una sola frase, natural, adaptada a ellos (puedes variar las palabras, no el enlace). Es lo último antes de la firma.
- Firma exacta: «Guille\\nALDIA Project · aldiaproject.es».
- Última línea, aparte y discreta: «Hemos visto vuestro email en vuestra web. Si no os interesa, contestad "no" y no volvemos a escribir.»
- Asunto: 3-7 palabras, concreto a ellos y con gancho de resultado (p. ej. «citas de {empresa} sin teléfono», «grupos de {empresa} sin correos de ida y vuelta»). En minúscula salvo nombres propios. Nada de «propuesta», «colaboración», «oportunidad».
- Nunca prometas precios ni plazos, ni digas «IA de última generación». Solo cifras de los casos de arriba.
Nota de LinkedIn (para la invitación): máximo 280 caracteres, mismo detalle concreto, sin pitch, termina en pregunta corta.`;

const PRUEBA_TURISMO = `La prueba, en bloque visual con 3 líneas que empiezan por «– », cada una un resultado rotundo con cifra real del caso Fun & Tickets, elegidas según su dolor. Escribe las 3 líneas PARA ELLOS: elige las cifras que respondan a SU cuello de botella y conéctalas con su caso («igual que vuestros grupos de colegios…»); el ejemplo es solo de tono, NO lo copies literal.
     «Es exactamente lo que hacemos. En Fun & Tickets, una de las grandes agencias de tours de Madrid:
     – Más de 43.000 reservas al año entran solas en su app, sin copiar nada a mano.
     – Millones de euros en cobros y liquidaciones de guías cuadrados al céntimo, automáticamente.
     – Unas 3.500 horas al año de gestión eliminadas: el trabajo de 2 personas, que ahora se dedica a vender.»`;

const PRUEBA_OTROS = `Cómo lo resolveríamos EN SU EMPRESA, en bloque visual con 3 líneas que empiezan por «– », con el vocabulario de su sector (pedidos, albaranes, obras, rutas, técnicos, alumnos…). Cada línea es una pieza concreta de su OPERACIÓN INTERNA que automatizaríamos y lo que les da (horas, errores, control, velocidad). Como mucho una de las tres puede ser de atención al cliente, y solo si va conectada a sus sistemas. PROHIBIDO mencionar Fun & Tickets, turismo, tours o cualquier cliente de otro sector, y PROHIBIDO dar cifras de resultados (no tenemos casos medidos en su sector). Cada pieza tiene que salir de lo que hemos visto en SU web (sus servicios, su forma de trabajar, su software, sus ofertas de empleo). El ejemplo es solo de tono para una distribuidora, NO lo copies:
     «Es justo lo que montamos por dentro de empresas como la vuestra:
     – Los pedidos que os llegan por email y WhatsApp entran solos en el ERP, sin teclearlos, y el cliente recibe la confirmación al momento.
     – Albaranes y facturas de proveedor leídos y cuadrados con los pedidos, con aviso solo cuando algo no coincide.
     – Un panel de dirección con ventas, márgenes y stock por almacén en tiempo real, sin esperar al informe del lunes.»
  NO digas que esas piezas concretas «ya funcionan en producción» ni «ya lo tenemos en producción»: son lo que montaríamos para ellos. Como mucho: «es el tipo de sistema que montamos por dentro de empresas» (verdad, sin nombres ni cifras).`;

/** Reglas de redacción según el sector del lead: el caso Fun & Tickets solo se cuenta a turismo. */
export const esTurismo = (sector?: string | null) => (sector || "").toLowerCase() === "turismo";
const VIDEO_TURISMO = `«Por si os sirve de contexto, aquí está el caso de Fun & Tickets en vídeo: ${VIDEO_FT_URL}» (puedes variar las palabras, no el enlace).`;
const VIDEO_OTROS = `«Y para que veáis hasta dónde llegamos, un ejemplo con un cliente nuestro, una agencia de turismo: ${VIDEO_FT_URL}». Preséntalo SOLO como muestra de la calidad del trabajo, dejando claro que es de otro sector: sin nombrar a la empresa, sin cifras y sin decir que es lo que haríamos con ellos.`;
const estilo = (sector?: string | null) => esTurismo(sector)
  ? ESTILO_TURISMO.replace("@@VIDEO@@", VIDEO_TURISMO)
  : ESTILO_BASE.replace("@@PRUEBA@@", PRUEBA_OTROS).replace("@@VIDEO@@", VIDEO_OTROS);
void PRUEBA_TURISMO;   // estilo anterior de turismo (hasta el 17-12), se guarda como referencia

export const EvaluacionSchema = z.object({
  nota: z.number().int().min(0).max(100).describe("Encaje con ALDIA de 0 a 100. 70 o más = merece escribirles."),
  motivo: z.string().describe("Una frase: por qué esa nota."),
  senales: z.array(z.object({ senal: z.string(), prueba: z.string().describe("Cita o dato literal de la web o de una reseña") })).describe("De 0 a 5 señales de dolor con su prueba."),
  servicio: z.enum(["automatizacion", "agentes", "apps", "webs", "saas"]).describe("Lo primero que les ofreceríamos."),
  valor_estimado: z.number().describe("Euros estimados del primer proyecto (piloto)."),
  email_elegido: z.string().nullable().describe("El mejor email de la lista para escribir (de la empresa, mejor gerencia/info que reservas); null si no hay."),
  contacto_nombre: z.string().nullable().describe("Nombre de pila del dueño/gerente si aparece en la web; null si no."),
  gancho: z.string().describe("El detalle concreto con el que abrimos el email."),
  asunto: z.string().nullable().describe("Solo si nota >= 70."),
  cuerpo: z.string().nullable().describe("Solo si nota >= 70: email completo con saludo, cuerpo, firma y línea de baja."),
  linkedin: z.string().nullable().describe("Solo si nota >= 70: nota de invitación de LinkedIn."),
  radar: z.object({
    tipo: z.enum(["empleo", "quejas", "crecimiento"]),
    fuerza: z.number().int().min(1).max(3).describe("3 = clara y actual; 2 = probable; 1 = débil o sin fecha"),
    resumen: z.string().describe("6-12 palabras para el equipo, p. ej. «Buscan guías y coordinador de tours»"),
    prueba: z.string().describe("Cita literal corta de la web o de la reseña"),
  }).nullable().describe("Señal de que el problema lo tienen AHORA; null si no hay ninguna."),
});
export type Evaluacion = z.infer<typeof EvaluacionSchema>;

/** Suma lo que ha costado una llamada. Se guarda en cada una: si algo tumba la función a medias, lo gastado ya consta. */
async function apuntarGasto(env: Env, model: string, u: any) {
  const g = env.GASTO;
  if (!g || !u) return;
  const [e, s, c] = PRECIO[model] || PRECIO[MODEL];
  g.usd += ((u.input_tokens || 0) * e + (u.cache_creation_input_tokens || 0) * e * 1.25 + (u.cache_read_input_tokens || 0) * c + (u.output_tokens || 0) * s) / 1e6;
  g.llamadas++;
  await db(env, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: { key: `leads_gasto_${g.tarea}`, value: { dia: g.dia, usd: Math.round((g.previo + g.usd) * 1e4) / 1e4 }, updated_at: new Date().toISOString() } });
}
/** Lo gastado hoy, por tarea (cada tarea escribe solo su fila, así no se pisan). */
export async function gastoDeHoy(env: Env): Promise<Record<string, number>> {
  const filas = await db<{ key: string; value: { dia: string; usd: number } }[]>(env, "app_settings?key=like.leads_gasto_*&select=key,value");
  return Object.fromEntries(filas.filter((f) => f.value.dia === hoyMadrid()).map((f) => [f.key.replace("leads_gasto_", ""), f.value.usd]));
}

export async function parse<T extends z.ZodType>(env: Env, schema: T, system: string, user: string, effort: "low" | "medium" | "high" = "medium", model = MODEL): Promise<z.infer<T>> {
  const msg = await anthropic(env).beta.messages.parse({
    model, max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    output_config: { effort, format: betaZodOutputFormat(schema) },
    messages: [{ role: "user", content: user }],
  } as any);
  await apuntarGasto(env, model, msg.usage);
  if (msg.stop_reason === "refusal") throw new Error("Claude no quiso responder a esta petición");
  if (!msg.parsed_output) throw new Error(`Respuesta de Claude sin formato (${msg.stop_reason})`);
  return msg.parsed_output as z.infer<T>;
}

const RADAR = `SEÑALES DE MOMENTO (campo «radar»): ¿hay una prueba de que el problema de organización lo tienen AHORA?
- empleo: dicen en su web que buscan guías, coordinadores, personal de reservas, operaciones u oficina. Una página genérica de «trabaja con nosotros» sin puesto ni frase de que buscan gente es fuerza 1.
- quejas: reseñas de 1-3★ de los últimos 6 meses por fallos de ORGANIZACIÓN: guía que no aparece, cancelación a última hora, nadie contesta, reserva perdida o duplicada. No cuentan las quejas por precio, por el trato o por el contenido de la visita.
- crecimiento: abren en otra ciudad o anuncian ampliación, con fecha o frase clara de que es de ahora.
Elige la más fuerte. Sin prueba literal, null.`;

export async function evaluar(env: Env, lead: Pick<Lead, "empresa" | "sector" | "tipo" | "ciudad" | "rating" | "resenas" | "web">, a: Auditoria, resenas: string[], guia?: string): Promise<Evaluacion> {
  const system = `Eres el responsable comercial de ALDIA. Decides qué empresas merecen un email.\n\n${SOBRE_ALDIA}\n\n${clienteIdeal(lead.sector)}\n\n${esTurismo(lead.sector) ? "Aquí SOLO decides si merece un email y por qué; el email lo escribe otra persona después. Deja asunto, cuerpo y linkedin en null." : estilo(lead.sector)}\n\n${esTurismo(lead.sector) ? RADAR : "Campo «radar»: null."}${guia && esTurismo(lead.sector) ? `\n\n${guia}` : ""}\n\nSé exigente: preferimos 3 leads buenos a 20 regulares. Si no hay pruebas de dolor, la nota no pasa de 60. No inventes nada que no esté en los datos. ${a.emails.length ? "" : "No hay email: puntúa igual, pero deja email_elegido en null."}`;
  const user = `EMPRESA: ${lead.empresa}
Sector buscado: ${lead.sector} · Tipo en Google: ${lead.tipo || "?"} · Zona: ${lead.ciudad || "?"}
Google: ${lead.rating ?? "?"}★ con ${lead.resenas ?? 0} reseñas
Web: ${a.url} · Título: ${a.titulo}
Tecnología detectada: ${a.tecnologia.join(", ") || "nada reconocible"}
Motor de reservas/citas/pagos detectado: ${a.reservas.join(", ") || "ninguno"}
Chat/WhatsApp en la web: ${a.chat.join(", ") || "ninguno"}${a.whatsapp ? ` (WhatsApp ${a.whatsapp})` : ""}
Emails encontrados: ${a.emails.join(", ") || "ninguno"}
LinkedIn: ${a.linkedin || "no"} · Instagram: ${a.instagram || "no"}

RESEÑAS RECIENTES DE GOOGLE:
${resenas.length ? resenas.map((r) => `- ${r}`).join("\n") : "(sin reseñas de texto)"}

TEXTO DE SU WEB:
${a.ok ? a.texto : `(no se pudo leer: ${a.error})`}${a.empleo ? `\n\nSU PÁGINA DE EMPLEO (${a.empleo.url}):\n${a.empleo.texto.slice(0, 3000)}` : ""}`;
  const ev = await parse(env, EvaluacionSchema, system, user, "medium", esTurismo(lead.sector) ? MODEL_LEER : MODEL);
  return ev.cuerpo ? { ...ev, cuerpo: conVideo(ev.cuerpo, lead.sector) } : ev;
}

const SeguimientoSchema = z.object({ cuerpo: z.string() });
const SEGUIMIENTO_TURISMO = (n: 1 | 2) => `Ahora escribes un SEGUIMIENTO en el mismo hilo (sin asunto, va como respuesta). Mismo tono que el primero: profesional, sereno, sin vender y sin lenguaje comercial. Sin reprochar que no han contestado. Sin enlaces. Siempre en plural de empresa («no os contamos», «creemos»), nunca en primera persona del singular. No propongas llamada ni reunión.
${n === 1
  ? `Seguimiento 1: 40-70 palabras. Aporta UNA idea nueva y concreta para SU operativa que no saliera en el primero, nombrando un tour, horario, canal o condición suya (de los hechos), y contada como algo que podrían ver funcionando. Si encaja, media frase de que así trabaja ya Fun & Tickets, sin repetir cifras del primero. Cómo trabajan por dentro no lo sabemos: en condicional. Después, una pregunta todavía más fácil que la del primero: que se conteste con una palabra o una línea. Nada que sirva igual para otra empresa.`
  : `Seguimiento 2 y último: 35-60 palabras. Les dejamos UNA sola cosa útil y muy suya, de una frase, que se entienda sin haber leído los anteriores: un momento concreto de su operativa (un tour, una hora, un canal, un idioma, de los hechos) y qué dejaría de hacerse a mano ahí. Que sea distinta de lo ya contado en el hilo. Después, con naturalidad, que no escribimos más sobre esto y que con una palabra suya se lo contamos cuando les venga bien. Prohibido «entendemos que ahora no es prioridad», «aquí estamos», «¿lo dejamos para más adelante?» y cualquier frase que valga igual para otra empresa.`}
Solo se propone lo que ya funciona en Fun & Tickets: juntar solas las reservas de varios canales, asignar los guías en una app y que cada uno vea sus servicios en el móvil, cuadrar liquidaciones y cobros, o ver todas las reseñas en un panel. Frases completas, que se entiendan a la primera; nada de plantillas, archivos ni ejemplos prometidos.
Firma: «Un saludo,\\nGuille\\nALDIA Project · aldiaproject.es». Mantén la línea de baja del primer email al final.`;

export async function redactarSeguimiento(env: Env, lead: Lead, historial: Mensaje[], n: 1 | 2): Promise<string | null> {
  const system = esTurismo(lead.sector) ? `${SOBRE_ALDIA}\n\n${SEGUIMIENTO_TURISMO(n)}` : `${SOBRE_ALDIA}\n\n${estilo(lead.sector)}\n\nAhora escribes un SEGUIMIENTO en el mismo hilo (sin asunto, va como respuesta). ${n === 1
    ? `Seguimiento 1: 50-80 palabras. Aporta algo nuevo y potente: ${esTurismo(lead.sector) ? "una cifra del caso Fun & Tickets que no saliera en el primero" : "otra pieza concreta que montaríamos en su negocio (sin casos de otros sectores ni cifras)"}, y qué automatizaríamos primero en su caso y qué ganarían. Sin reprochar que no han contestado. Sin el bloque de 3 líneas. Personalizado a ESTA empresa: nada que sirva igual para otra.`
    : "Seguimiento 2 y último: 30-45 palabras. Cierre amable: dejamos de escribir, la puerta queda abierta, y la pregunta «¿lo dejamos para más adelante?»."} Firma igual y mantén la línea de baja. En los seguimientos NO propongas llamada ni pongas el enlace de la auditoría: aporta una idea y pregunta si les encaja.`;
  const fi = lead.auditoria?.ficha;
  const user = `Empresa: ${lead.empresa} (${lead.tipo || lead.sector}, ${lead.ciudad})\n${fi ? `Hechos comprobados de su negocio:\n${fi.hechos.map((h) => `- ${h.dato}`).join("\n")}\nIdeas para ellos:\n${fi.ideas.map((x) => `- ${x.idea} → ${x.ganan}`).join("\n")}\n` : ""}${esTurismo(lead.sector) ? "" : `Gancho: ${lead.gancho}\nSeñales: ${lead.senales.map((s) => s.senal).join("; ")}`}${lead.auditoria?.radar?.tipo === "quejas" ? "\nNUNCA menciones quejas, reseñas negativas ni cancelaciones, ni insinúes que tienen un problema." : ""}\n\nHilo hasta ahora:\n${historial.filter((m) => m.estado === "enviado" || m.estado === "recibido").map((m) => `[${m.direccion}] ${m.cuerpo}`).join("\n---\n")}`;
  if (!esTurismo(lead.sector)) return (await parse(env, SeguimientoSchema, system, user, "low")).cuerpo;
  let aviso = "";
  for (let i = 0; i < 2; i++) {
    const { cuerpo } = await parse(env, SeguimientoSchema, system, user + aviso, "low", MODEL_ESCRIBIR);
    const mal = malSeguimiento(cuerpo);
    if (!mal) return cuerpo;
    aviso = `\n\nTu versión anterior no vale porque ${mal}. Escríbela de nuevo sin eso.`;
  }
  return null;   // no se guarda: se vuelve a intentar en otra pasada
}
/** Reglas que un primer email a turismo tiene que cumplir sí o sí, sin depender de la IA. */
export function malPrimero(c: string, asunto: string): string | null {
  const cuerpo = c.split(/\n[^\n]*SUOxpAf6USU/)[0], n = cuerpo.split(/\s+/).length, tras = cuerpo.replace(/^Hola[^\n]*\n+/, "");
  if (!c.includes(VIDEO_FT_URL)) return "falta el enlace del vídeo";
  if (!/Un saludo,\nGuille\nALDIA Project · aldiaproject\.es/.test(c)) return "la firma no es exacta";
  if (!LINEA_BAJA.test(c)) return "falta la línea de baja exacta";
  if (n > 150) return `es demasiado largo (${n} palabras; máximo 120)`;
  if (n < 45) return "es demasiado corto";
  if (/^[^.?]*(ALDIA|Fun & Tickets|hemos montado)/.test(tras)) return "la primera frase habla de nosotros y tiene que hablar de ellos";
  if ((cuerpo.match(/\?/g) || []).length !== 1) return "tiene que haber exactamente una pregunta";
  if (NOMBRA_QUEJA.test(cuerpo) || /[123]\s?★|mala experiencia/i.test(cuerpo)) return "alude a quejas, cancelaciones o problemas";
  if (/(^|[^\p{L}])(yo|creo|pienso|quería|me gustaría|he visto|escribo)(?!\p{L})/iu.test(cuerpo)) return "habla en primera persona del singular";
  if (/soluci[oó]n|optimiz|potenciar|siguiente nivel|sin compromiso|oportunidad|enhorabuena|nos encanta|con franqueza|se parece mucho a|[!¡—*]|\p{Extended_Pictographic}/iu.test(cuerpo)) return "usa palabras o signos prohibidos (lenguaje comercial, exclamaciones, rayas, emojis o negritas)";
  if (/videollamada|una llamada|reuni[oó]n/i.test(cuerpo)) return "propone una llamada o reunión";
  if (/€|euros|precio de|presupuesto de/i.test(cuerpo)) return "habla de dinero";
  if (asunto.length > 70 || /ALDIA|Fun & Tickets|propuesta/i.test(asunto)) return "el asunto es largo o habla de nosotros";
  if (/\[[^\]\n]{2,40}\]|\{[^}\n]{2,40}\}/.test(c)) return "tiene huecos sin rellenar";
  return null;
}
/** Lo que un seguimiento a turismo nunca puede llevar (los textos salen sin que nadie los lea). */
export function malSeguimiento(c: string): string | null {
  if (/(^|[^\p{L}])(conté|creo|pienso|escribí|quería|quiero|me gustaría|soy|he visto)(?!\p{L})/iu.test(c)) return "habla en primera persona del singular (tiene que ser plural de empresa)";
  if (/llamada|reuni[oó]n|videollamada|\d+ minutos/i.test(c)) return "propone una llamada o alude a llamadas";
  if (NOMBRA_QUEJA.test(c) || /mala experiencia|sin respuesta|[123]\s?★|problema/i.test(c)) return "alude a quejas o problemas de sus clientes";
  if (/no es (una )?prioridad|aquí estamos|dejamos para más adelante/i.test(c)) return "usa frases de plantilla que valen para cualquiera";
  if (!LINEA_BAJA.test(c)) return "le falta la línea de baja";
  return null;
}

export const RespuestaSchema = z.object({
  clasificacion: z.enum(["interesado", "pregunta", "mas_adelante", "no", "baja", "automatico"]),
  resumen: z.string().describe("Qué dice el cliente, en una frase."),
  etapa: z.enum(["respondio", "reunion", "perdido", "baja"]).describe("reunion solo si ya ha aceptado una fecha concreta."),
  cuerpo: z.string().nullable().describe("Respuesta propuesta (null si es baja, automático o un no rotundo)."),
  whatsapp: z.string().nullable().describe("Teléfono móvil si lo ha dado, en formato 34XXXXXXXXX; si no, null."),
  proxima_accion: z.string().describe("Qué tenemos que hacer nosotros ahora, en 6-10 palabras."),
});
export async function analizarRespuesta(env: Env, lead: Lead, historial: Mensaje[], entrante: string) {
  const cal = `Solo si ELLOS piden hablar, una reunión o una demo: ofrece dos huecos concretos (mañana o pasado, 10:00 o 17:00)${env.LEADS_CALENDAR_URL ? ` o este enlace: ${env.LEADS_CALENDAR_URL}` : ""}. Si no lo piden, NO propongas llamada, reunión ni enlace.`;
  const system = `${SOBRE_ALDIA}\n\nUn posible cliente ha contestado a nuestro email. Clasifica su respuesta y redacta la nuestra.\nReglas de la respuesta: español de España, tuteo, plural de empresa, contesta exactamente lo que dice, sin presionar. Tono de IDEA o PROPUESTA, nunca de afirmación ni de venta directa: «se nos ocurre», «una idea sería», «podríamos plantear», «por lo que nos cuentas». Usa lo que nos ha dicho para ajustar el planteamiento.\nSi pide información: 120-200 palabras, 3-4 ideas concretas para SU caso en líneas que empiezan por «– », y 1-2 preguntas para entender mejor su proceso; si en el hilo todavía no está el vídeo, una línea antes de la firma con el ejemplo de cliente (agencia de turismo): ${VIDEO_FT_URL}. Si no, breve (máximo 90 palabras).\nObjetivo: que siga la conversación y nos cuente su proceso, NO forzar una llamada. ${cal}\nPrecio: SOLO si lo pregunta. Entonces: depende del alcance, primero vemos su proceso y damos precio cerrado; como referencia, los pilotos suelen ir de 1.500 a 4.000 €. Si no lo pregunta, no hables de dinero.\nSi dice «más adelante»: agradece y pregunta si le escribimos en 2-3 meses.\nSi dice que no o pide la baja: cuerpo null (no se contesta salvo un no educado, en cuyo caso cuerpo = una línea de agradecimiento).\nFirma: «Guille\\nALDIA Project».`;
  const user = `Empresa: ${lead.empresa} (${lead.tipo || lead.sector}, ${lead.ciudad})\n\nHilo:\n${historial.filter((m) => m.estado === "enviado" || m.estado === "recibido").map((m) => `[${m.direccion === "saliente" ? "NOSOTROS" : "ELLOS"}] ${m.cuerpo}`).join("\n---\n")}\n\nNUEVA RESPUESTA DE ELLOS:\n${entrante}`;
  return parse(env, RespuestaSchema, system, user, "medium");
}

// =====================================================================
// 4. Gmail (envío y lectura con OAuth del buzón de ALDIA)
// =====================================================================
let tokenCache: { t: string; exp: number } | null = null;
export async function gmailToken(env: Env) {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.t;
  if (!env.GMAIL_REFRESH_TOKEN || !env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) throw new Error("Falta conectar Gmail (GMAIL_*)");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: "refresh_token" }),
  });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`Gmail token: ${j.error_description || j.error}`);
  tokenCache = { t: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tokenCache.t;
}
export async function gmail(env: Env, path: string, init: { method?: string; body?: unknown } = {}) {
  const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    method: init.method || "GET", headers: { authorization: `Bearer ${await gmailToken(env)}`, "content-type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Gmail ${r.status}: ${j?.error?.message || ""}`);
  return j;
}
const b64url = (s: string) => { const bytes = new TextEncoder().encode(s); let bin = ""; bytes.forEach((b) => (bin += String.fromCharCode(b))); return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const encWord = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64url(s).replace(/-/g, "+").replace(/_/g, "/")}?=`;

const b64mime = (s: string) => (b64url(s).replace(/-/g, "+").replace(/_/g, "/") + "===").slice(0, Math.ceil(b64url(s).length / 4) * 4).replace(/(.{76})/g, "$1\r\n");

// Pie con el logo (18-12-2026). Manda el que está puesto en Gmail › Ajustes › Firma; este solo se usa si Gmail no lo da.
const FIRMA_RESERVA = `<table cellpadding="0" cellspacing="0" border="0" style="color:#111;border-collapse:collapse"><tr><td style="padding:4px 16px 4px 0;vertical-align:middle"><a href="https://aldiaproject.es"><img src="https://aldia-world.vercel.app/assets/logo-mark.png" width="60" alt="ALDIA" style="display:block;border:0;width:60px;height:auto"></a></td><td style="border-left:2px solid #5B8CFF;padding:2px 0 2px 16px;vertical-align:middle"><div style="font-size:16px;font-weight:bold;line-height:20px">Guillermo García López</div><div style="font-size:13px;color:#5B8CFF;font-weight:bold;line-height:18px">CEO · ALDIA</div><div style="font-size:12px;color:#555;line-height:18px;padding-top:6px">+34 676 07 28 48</div><div style="font-size:12px;color:#555;line-height:18px">aldiasoftware@gmail.com</div><div style="font-size:12px;line-height:18px"><a href="https://aldiaproject.es" style="color:#111;font-weight:bold;text-decoration:none">aldiaproject.es</a></div></td></tr></table>`;
let firmaCache: { html: string; exp: number } | null = null;
export async function firmaGmail(env: Env): Promise<string> {
  if (firmaCache && firmaCache.exp > Date.now()) return firmaCache.html;
  const r = await gmail(env, "settings/sendAs").catch(() => null);
  const html = (r?.sendAs || []).find((s: any) => s.isDefault)?.signature;
  if (!html) return FIRMA_RESERVA;
  firmaCache = { html, exp: Date.now() + 36e5 };
  return html;
}
/** El mismo texto en HTML: la firma escrita se cambia por el pie con el logo y la línea de baja queda debajo, en pequeño. */
export function cuerpoHtml(texto: string, firma: string): string {
  const parrafos = (t: string, estilo: string) => t.trim().split(/\n{2,}/).filter(Boolean)
    .map((p) => `<p style="${estilo}">${escH(p).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, "<br>")}</p>`).join("");
  const m = texto.match(/\n(?:Un saludo,?\s*\n+)?Guille\s*\n+ALDIA Project[^\n]*/);
  const antes = m ? texto.slice(0, m.index) : texto, despues = m ? texto.slice(m.index! + m[0].length) : "";
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#111;max-width:600px">${parrafos(antes, "margin:0 0 14px")}<p style="margin:0 0 16px">Un saludo,</p>${firma.replace(/<td style="padding:4px 16px/, '<td width="76" style="width:76px;padding:4px 16px')}${despues.trim() ? parrafos(despues, "margin:16px 0 0;font-size:12px;color:#666") : ""}</div>`;
}

export async function enviarEmail(env: Env, o: { to: string; asunto: string; cuerpo: string; threadId?: string | null; inReplyTo?: string | null }) {
  const limite = `aldia-${crypto.randomUUID()}`, html = cuerpoHtml(o.cuerpo, await firmaGmail(env));
  const from = `${encWord(env.LEADS_FROM_NAME || "Guille · ALDIA Project")} <me>`;
  const headers = [
    `To: ${o.to}`, `Subject: ${encWord(o.asunto)}`, "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${limite}"`,
    ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`, `References: ${o.inReplyTo}`] : []),
  ];
  void from; // Gmail pone el remitente de la cuenta; el nombre visible se configura en Gmail › Ajustes › Cuentas
  const parte = (tipo: string, t: string) => `--${limite}\r\nContent-Type: ${tipo}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64mime(t)}\r\n`;
  const raw = b64url(`${headers.join("\r\n")}\r\n\r\n${parte("text/plain", o.cuerpo)}${parte("text/html", html)}--${limite}--`);
  const sent = await gmail(env, "messages/send", { method: "POST", body: { raw, ...(o.threadId ? { threadId: o.threadId } : {}) } });
  return { id: sent.id as string, threadId: sent.threadId as string };
}

/** Message-ID del último mensaje del hilo (para que el seguimiento quede encadenado). */
export async function ultimoMessageId(env: Env, threadId: string) {
  const t = await gmail(env, `threads/${threadId}?format=metadata&metadataHeaders=Message-ID`);
  const last = (t.messages || []).at(-1);
  return (last?.payload?.headers || []).find((h: any) => /^message-id$/i.test(h.name))?.value || null;
}

export function textoDe(payload: any): string {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) return decodeB64(payload.body.data);
  for (const p of payload.parts || []) { const t = textoDe(p); if (t) return t; }
  if (payload.mimeType === "text/html" && payload.body?.data) return limpiaHtml(decodeB64(payload.body.data));
  return "";
}
/** Todo el contenido del correo sin limpiar (con los enlaces del HTML). */
export function crudoDe(payload: any): string {
  return [payload?.body?.data && /^text\/html/.test(payload.mimeType) ? decodeB64(payload.body.data) : "", ...(payload?.parts || []).map(crudoDe)].join("\n").trim();
}
function decodeB64(d: string) { const bin = atob(d.replace(/-/g, "+").replace(/_/g, "/")); return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))); }
/** Quita la cita del email anterior («El lun, … escribió:» y líneas con «>»). */
export const sinCita = (t: string) => t.split(/\n(?:El .{5,80} escribió:|On .{5,80} wrote:|-{2,} ?Mensaje original|From: )/)[0].split("\n").filter((l) => !l.startsWith(">")).join("\n").trim();

/** Mensajes recibidos en los últimos días que pertenecen a hilos de leads. */
export async function respuestasNuevas(env: Env, hilos: Set<string>, dias = 3) {
  const list = await gmail(env, `messages?q=${encodeURIComponent(`in:inbox newer_than:${dias}d -from:me`)}&maxResults=50`);
  const ids = (list.messages || []).filter((m: any) => hilos.has(m.threadId)) as { id: string; threadId: string }[];
  const out: { id: string; threadId: string; de: string; texto: string; fecha: string }[] = [];
  for (const m of ids.slice(0, 10)) {
    const full = await gmail(env, `messages/${m.id}?format=full`);
    const h = (n: string) => (full.payload?.headers || []).find((x: any) => x.name.toLowerCase() === n)?.value || "";
    out.push({ id: m.id, threadId: m.threadId, de: h("from"), texto: sinCita(textoDe(full.payload)).slice(0, 4000), fecha: new Date(Number(full.internalDate)).toISOString() });
  }
  return out;
}

// =====================================================================
// 5. Telegram (aprobar desde el móvil)
// =====================================================================
export async function tg(env: Env, method: string, body: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${env.LEADS_TELEGRAM_TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j: any = await r.json();
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
  return j.result;
}
export const chats = (env: Env) => (env.LEADS_TELEGRAM_CHAT || "").split(",").map((s) => s.trim()).filter(Boolean);
const escH = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
const cortar = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// ---------------------------------------------------------------------
// Envío automático (15-12-2026): el email sale solo si nadie lo para. Todo aquí va a proteger la cuenta de Gmail:
// pocos al día, solo en horario de oficina, separados, solo a direcciones del dominio de la empresa y freno si rebotan.
// ---------------------------------------------------------------------
export const NOTA_AUTO = 80;
/** Turismo sale solo desde la nota mínima (17-12-2026, Guille: «100 % automático»); el resto de sectores, desde 80. */
export const notaAuto = (sector?: string | null) => (esTurismo(sector) ? NOTA_MINIMA : NOTA_AUTO);
/** Solo salen solos los borradores creados desde que existe el aviso «Sale solo» en la tarjeta: los anteriores esperan OK. */
export const AUTO_DESDE = "2026-12-15T14:00:00Z";
export const REBOTES_FRENO = 2;          // rebotes en 3 días que paran el envío automático
/** Emails al día: lo decide el propio sistema (lib/server/aprender.ts), salvo que se fije LEADS_AUTO_DIA. */
export const topeDia = async (env: Env) => Number(env.LEADS_AUTO_DIA) || (await db<{ tope: number | null }[]>(env, "app_settings?key=eq.leads_aprendizaje&select=tope:value->ritmo->tope"))[0]?.tope || 10;
const CASO_FT = /fun\s*(&|and|y)\s*tickets|43\.000|3\.500 horas|99,96/i;
const NOMBRA_QUEJA = /queja|reclamaci|reseñas? (negativ|mala)|cancel(aron|ó|aci[oó]n)|plant[oó]n|no se present|no apareci|última hora/i;
const LINEA_BAJA = /no (volvemos|volveremos) a escribir/i;

/** Minutos que quedan de la jornada de envío: todos los días del año, 9:30-18:30 de Madrid. 0 = fuera de horario. */
export function minutosDeEnvio(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  const min = Number(p.hour) * 60 + Number(p.minute);
  return min >= 570 && min < 1110 ? 1110 - min : 0;
}
/** Reparte los que faltan entre lo que queda de día, con algo de azar para que no salgan a intervalos fijos. */
export function tocaEnviar(quedan: number, minutos: number, desdeUltimo: number | null, azar = Math.random()) {
  if (quedan <= 0 || minutos <= 0) return false;
  if (desdeUltimo === null) return azar < 0.4 || minutos < 480;      // el primero, entre las 9:30 y las 10:30
  return desdeUltimo >= Math.max(15, (minutos / quedan) * (0.75 + azar * 0.4));
}

/** Por qué este borrador NO puede salir solo (null = puede). Las respuestas a un cliente nunca salen solas. */
export const EN_REDACCION = "se está escribiendo su email a medida";
export function motivoNoAuto(lead: Lead, m: Mensaje): string | null {
  if (m.canal !== "email" || !/^(primero|seguimiento[12])$/.test(m.tipo || "")) return "las respuestas las apruebas tú";
  if (!sectorActivo(lead.sector)) return "de momento solo escribimos en frío a turismo";
  if (m.tipo === "primero" && (lead.nota ?? 0) < notaAuto(lead.sector)) return `nota por debajo de ${notaAuto(lead.sector)}`;
  const dom = (lead.email || "").toLowerCase().split("@")[1];
  if (!dom) return "no tiene email";
  // Vale cualquier email que publiquen ellos en su web, aunque sea de otro dominio (26-12-2026, Guille: nada de aprobar a mano)
  const suyo = esTurismo(lead.sector) && (lead.emails || []).includes((lead.email || "").toLowerCase());
  if (m.tipo === "primero" && !suyo && (!lead.dominio || (dom !== lead.dominio && !dom.endsWith("." + lead.dominio) && !lead.dominio.endsWith("." + dom)))) return "el email no es del dominio de su web";
  if (!esTurismo(lead.sector) && CASO_FT.test(m.cuerpo)) return "nombra el caso Fun & Tickets a una empresa que no es de turismo";
  if (lead.auditoria?.radar?.tipo === "quejas" && NOMBRA_QUEJA.test(m.cuerpo)) return "el email parece mencionar una queja de sus clientes";
  if (m.tipo === "primero" && esTurismo(lead.sector) && !lead.auditoria?.calidad) return EN_REDACCION;
  if (!LINEA_BAJA.test(m.cuerpo)) return "le falta la línea de baja";
  if (m.cuerpo.length > 2600 || /\[[^\]\n]{2,40}\]/.test(m.cuerpo)) return "el texto tiene huecos o es demasiado largo";
  return null;
}

/** ¿El dominio recibe correo? (registro MX). null = no se ha podido comprobar. */
export async function recibeCorreo(dominio: string): Promise<boolean | null> {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(dominio)}&type=MX`, { headers: { accept: "application/dns-json" } });
    if (!r.ok) return null;
    const j: any = await r.json();
    if (j.Status === 3) return false;                                   // el dominio no existe
    if (j.Status !== 0) return null;
    return (j.Answer || []).some((a: any) => a.type === 15 && !/^\d+ \.$/.test(a.data));
  } catch { return null; }
}

/** Correos devueltos en los últimos días: si suben, Gmail empieza a desconfiar de la cuenta. */
export async function rebotes(env: Env, dias = 3) {
  const r = await gmail(env, `messages?q=${encodeURIComponent(`from:(mailer-daemon OR postmaster) newer_than:${dias}d`)}&maxResults=20`);
  return (r.messages || []).length as number;
}

/** ¿El fallo es de la cuenta o del servicio de Claude (límite de gasto, saldo, clave, saturación) y no de la empresa evaluada? */
export const falloIA = (e: any) => {
  const t = String(e?.message || e);
  return e instanceof Anthropic.APIConnectionError || (e instanceof Anthropic.APIError && ([401, 403, 408, 409, 429].includes(Number(e.status)) || Number(e.status) >= 500 || /usage limits|credit balance/i.test(t)));
};
/** Avisa por Telegram de que la IA no responde, como mucho una vez al día. */
export async function avisarFalloIA(env: Env, e: any) {
  const chat = chats(env)[0];
  if (!chat) return;
  const dia = hoyMadrid();
  const previo = (await db<{ value: { dia?: string } }[]>(env, "app_settings?key=eq.leads_ia_aviso&select=value"))[0]?.value;
  if (previo?.dia && previo.dia >= dia) return;   // con una fecha futura en «dia» se silencia hasta entonces
  await tg(env, "sendMessage", { chat_id: chat, text: `🛑 ALDIA Leads está parado: Claude no responde, así que no hay tarjetas ni emails nuevos.\n\n${String(e?.message || e).slice(0, 300)}\n\nNo se pierde ninguna empresa: sigue solo cuando vuelva.` });
  await db(env, "app_settings?on_conflict=key", { method: "POST", body: { key: "leads_ia_aviso", value: { dia }, updated_at: new Date().toISOString() }, prefer: "resolution=merge-duplicates" });
}

export type AjusteAuto = { pausa?: boolean; motivo?: string; solo?: boolean; at?: string };   // solo = la ha puesto el sistema y se quita sola
export const ajusteAuto = async (env: Env) => ((await db<{ value: AjusteAuto }[]>(env, "app_settings?key=eq.leads_auto&select=value"))[0]?.value || {}) as AjusteAuto;
export const guardarAjusteAuto = (env: Env, value: AjusteAuto) =>
  db(env, "app_settings?on_conflict=key", { method: "POST", body: { key: "leads_auto", value, updated_at: new Date().toISOString() }, prefer: "resolution=merge-duplicates" });

export function tarjeta(lead: Lead, m: Mensaje, site: string) {
  const cab = m.tipo === "respuesta" ? "💬 <b>Respuesta para</b>" : m.tipo?.startsWith("seguimiento") ? `🔁 <b>Seguimiento ${m.tipo.slice(-1)} para</b>` : "🎯 <b>Lead nuevo</b>";
  const lineas = [
    `${cab} <b>${escH(lead.empresa)}</b> · ${lead.nota ?? "?"}/100`,
    `${escH([lead.tipo, lead.ciudad].filter(Boolean).join(" · "))}${lead.rating ? ` · ${lead.rating}★ (${lead.resenas})` : ""}`,
    lead.motivo && m.tipo === "primero" ? `<i>${escH(cortar(lead.motivo, 220))}</i>` : "",
    lead.senales?.length && m.tipo === "primero" ? lead.senales.slice(0, 3).map((s) => `• ${escH(cortar(s.senal, 90))}`).join("\n") : "",
    "",
    `<b>Para:</b> ${escH(lead.email || "—")}`,
    m.asunto ? `<b>Asunto:</b> ${escH(m.asunto)}` : "",
    `<blockquote expandable>${escH(cortar(m.cuerpo, 2500))}</blockquote>`,
    "",
    m.estado === "borrador" ? (motivoNoAuto(lead, m) ? `✋ Espera tu OK: ${escH(motivoNoAuto(lead, m)!)}.` : `⏱ Sale solo (cualquier día, de 9:30 a 18:30). No hace falta que lo apruebes.`) : "",
  ].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""));
  const kb: { text: string; callback_data?: string; url?: string }[][] = [
    [{ text: "✅ Enviar", callback_data: `env:${m.id}` }, { text: "✏️ Cambiar", callback_data: `edi:${m.id}` }],
    [{ text: "🔄 Otra versión", callback_data: `otr:${m.id}` }, { text: "❌ Descartar", callback_data: `des:${m.id}` }],
  ];
  const extra: { text: string; url: string }[] = [];
  if (lead.web) extra.push({ text: "🌐 Web", url: lead.web });
  extra.push({ text: "📋 Ficha", url: `${site}/leads?id=${lead.id}` });
  kb.push(extra);
  if (lead.whatsapp && m.tipo === "respuesta") kb.push([{ text: "💚 Abrir WhatsApp con el mensaje", url: `https://wa.me/${lead.whatsapp.replace(/\D/g, "")}?text=${encodeURIComponent(m.cuerpo)}` }]);
  return { text: lineas.join("\n"), parse_mode: "HTML", reply_markup: { inline_keyboard: kb }, link_preview_options: { is_disabled: true } };
}

/** Manda (o reemplaza) la tarjeta de un borrador y apunta el message_id. */
export async function enviarTarjeta(env: Env, lead: Lead, m: Mensaje, site: string) {
  const chat = chats(env)[0];
  if (!chat || !env.LEADS_TELEGRAM_TOKEN) return null;
  const r = await tg(env, "sendMessage", { chat_id: chat, ...tarjeta(lead, m, site) });
  await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { telegram_msg_id: r.message_id } });
  return r.message_id as number;
}

// =====================================================================
// 6. Base de datos
// =====================================================================
export const getLead = async (env: Env, id: string) => (await db<Lead[]>(env, `leads?id=eq.${id}&select=*`))[0] || null;
export const getMensaje = async (env: Env, id: string) => (await db<Mensaje[]>(env, `lead_mensajes?id=eq.${id}&select=*`))[0] || null;
export const historial = (env: Env, leadId: string) => db<Mensaje[]>(env, `lead_mensajes?lead_id=eq.${leadId}&order=created_at.asc&select=*`);
export const patchLead = (env: Env, id: string, body: Partial<Lead> & Record<string, unknown>) => db(env, `leads?id=eq.${id}`, { method: "PATCH", body });
export async function nuevoMensaje(env: Env, body: Partial<Mensaje> & { lead_id: string; canal: string; direccion: string; cuerpo: string }) {
  return (await db<Mensaje[]>(env, "lead_mensajes", { method: "POST", body, prefer: "return=representation" }))[0];
}

export const hoyMadrid = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());

/** Cuántas tarjetas de lead nuevo se han mandado hoy (para no pasar del límite diario). */

// =====================================================================
// 7. Acciones (las usan Telegram y el panel)
// =====================================================================
// ---------------------------------------------------------------------
// Nunca escribir dos veces a la misma empresa en frío
// ---------------------------------------------------------------------
export const GRATIS = /^(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|me|msn|protonmail|proton|gmx|aol|telefonica|movistar)\./i;
const YA_TOCADO = "pendiente,contactado,respondio,reunion,propuesta,ganado,perdido,baja";

/** Motivo por el que NO hay que escribir a este lead (otro lead con el mismo email o dominio ya contactado, o ya le escribimos desde Gmail); null si está limpio. */
export async function yaContactado(env: Env, lead: { id: string; email: string | null; dominio: string | null; telefono?: string | null; whatsapp?: string | null }) {
  const email = (lead.email || "").toLowerCase();
  const domEmail = email.split("@")[1] || "";
  const dominios = [...new Set([lead.dominio, GRATIS.test(domEmail) ? null : domEmail].filter(Boolean) as string[])];
  const filtros = [email ? `email.ilike.${encodeURIComponent(email)}` : "", ...dominios.map((d) => `dominio.eq.${encodeURIComponent(d)}`), ...dominios.map((d) => `email.ilike.${encodeURIComponent("*@" + d)}`),
    // mismo teléfono = misma empresa con otra marca y otra web (26-12-2026: «A Pie» en Sevilla, Córdoba y Málaga)
    ...[...new Set([lead.telefono, lead.whatsapp].map((x) => (x || "").replace(/\D/g, "").slice(-9)).filter((x) => /^[6-9]\d{8}$/.test(x)))]
      .flatMap((x) => [`telefono.ilike.*${x.split("").join("*")}`, `whatsapp.ilike.*${x.split("").join("*")}`])].filter(Boolean);
  if (filtros.length) {
    const otros = await db<{ empresa: string; etapa: string }[]>(env, `leads?id=neq.${lead.id}&etapa=in.(${YA_TOCADO})&or=(${filtros.join(",")})&select=empresa,etapa&limit=1`);
    if (otros[0]) return `Ya está en marcha como «${otros[0].empresa}» (${otros[0].etapa})`;
  }
  const q = [email && `to:${email}`, ...dominios.map((d) => `to:${d}`)].filter(Boolean).join(" OR ");
  if (q) {
    const r = await gmail(env, `messages?q=${encodeURIComponent(`in:sent (${q})`)}&maxResults=1`).catch(() => null);
    if (r?.messages?.length) return "Ya le escribimos desde Gmail";
    // …o ellos nos escribieron alguna vez (17-12-2026): ya hay relación, no se les escribe en frío
    const de = q.replace(/\bto:/g, "from:");
    const r2 = await gmail(env, `messages?q=${encodeURIComponent(`in:anywhere (${de})`)}&maxResults=1`).catch(() => null);
    if (r2?.messages?.length) return "Ya tenemos correos suyos en Gmail";
  }
  return null;
}

export async function aprobarYEnviar(env: Env, msgId: string, quien: string) {
  const m = await getMensaje(env, msgId);
  if (!m) throw new Error("Ese borrador ya no existe");
  if (m.estado !== "borrador") return { ya: true, m };
  const lead = await getLead(env, m.lead_id);
  if (!lead) throw new Error("Lead no encontrado");
  if (["baja", "perdido", "descartado"].includes(lead.etapa)) throw new Error(`El lead está en «${lead.etapa}»: no se envía`);
  if (m.canal !== "email") {   // LinkedIn / WhatsApp se envían a mano: solo se marca
    await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { estado: "enviado", enviado_at: new Date().toISOString(), aprobado_por: quien } });
    return { ya: false, m, lead };
  }
  if (!lead.email) throw new Error("Este lead no tiene email");
  if (m.tipo === "primero") {   // candado: un solo primer email por empresa
    const previos = await db<{ id: string }[]>(env, `lead_mensajes?lead_id=eq.${lead.id}&canal=eq.email&direccion=eq.saliente&estado=eq.enviado&select=id&limit=1`);
    const motivo = previos.length || lead.ultimo_envio ? "A esta empresa ya le enviamos el primer email" : await yaContactado(env, lead);
    if (motivo) {
      await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { estado: "descartado", error: motivo } });
      if (!previos.length && !lead.ultimo_envio) await patchLead(env, lead.id, { etapa: "descartado", motivo, proxima_accion: null });
      throw new Error(`No se envía: ${motivo}`);
    }
  }
  const inReplyTo = lead.gmail_thread_id && m.tipo !== "primero" ? await ultimoMessageId(env, lead.gmail_thread_id).catch(() => null) : null;
  const asunto = m.asunto || (await db<Mensaje[]>(env, `lead_mensajes?lead_id=eq.${lead.id}&tipo=eq.primero&select=asunto&limit=1`))[0]?.asunto || lead.empresa;
  const sent = await enviarEmail(env, { to: lead.email, asunto: m.tipo === "primero" ? asunto : `Re: ${asunto.replace(/^re:\s*/i, "")}`, cuerpo: m.cuerpo, threadId: m.tipo === "primero" ? null : lead.gmail_thread_id, inReplyTo });
  const ahora = new Date().toISOString();
  await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { estado: "enviado", enviado_at: ahora, gmail_message_id: sent.id, aprobado_por: quien } });
  const seguimiento = m.tipo?.startsWith("seguimiento");
  await patchLead(env, lead.id, {
    gmail_thread_id: lead.gmail_thread_id || sent.threadId, ultimo_envio: ahora,
    etapa: m.tipo === "respuesta" ? lead.etapa : "contactado",
    seguimientos: seguimiento ? lead.seguimientos + 1 : lead.seguimientos,
    proxima_accion: m.tipo === "respuesta" ? "Esperar su respuesta" : "Esperar respuesta (seguimiento automático)",
  });
  return { ya: false, m, lead };
}

export async function descartar(env: Env, msgId: string, quien: string) {
  const m = await getMensaje(env, msgId);
  if (!m || m.estado !== "borrador") return m;
  await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { estado: "descartado", aprobado_por: quien } });
  if (m.tipo === "primero") await patchLead(env, m.lead_id, { etapa: "descartado", proxima_accion: null });
  return m;
}

/** Nueva versión del primer email (o de la respuesta) pidiendo a Claude otro enfoque. */
export async function otraVersion(env: Env, msgId: string, indicacion?: string) {
  const m = await getMensaje(env, msgId);
  if (!m) throw new Error("Borrador no encontrado");
  const lead = await getLead(env, m.lead_id);
  if (!lead) throw new Error("Lead no encontrado");
  const Schema = z.object({ asunto: z.string().nullable(), cuerpo: z.string() });
  const system = `${SOBRE_ALDIA}\n\n${estilo(lead.sector)}\n\nReescribe este ${m.tipo === "primero" ? "primer email" : "mensaje"} con otro enfoque (otro detalle de apertura u otra forma de plantear el problema). ${m.tipo === "primero" ? "" : "Es una respuesta en un hilo: asunto null."}`;
  const user = `Empresa: ${lead.empresa} (${lead.tipo || lead.sector}, ${lead.ciudad})\nSeñales y pruebas:\n${lead.senales.map((s) => `- ${s.senal}: ${s.prueba}`).join("\n")}\n\n${lead.auditoria?.radar?.tipo === "quejas" ? "NUNCA menciones quejas, reseñas negativas ni cancelaciones de sus clientes.\n\n" : ""}Versión actual:\nAsunto: ${m.asunto}\n${m.cuerpo}\n\n${indicacion ? `INDICACIÓN DE GUILLE (manda sobre todo lo demás): ${indicacion}` : "Hazla distinta y, si puedes, más corta."}`;
  const r = await parse(env, Schema, system, user, "medium");
  await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { estado: "descartado" } });
  return nuevoMensaje(env, { lead_id: lead.id, canal: m.canal, direccion: "saliente", tipo: m.tipo, asunto: m.tipo === "primero" ? r.asunto || m.asunto : null, cuerpo: m.tipo === "primero" ? conVideo(r.cuerpo, lead.sector) : r.cuerpo, estado: "borrador" });
}
