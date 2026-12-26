// POST /api/leads/accion · lo usa el panel Leads (solo equipo, con su sesión de Supabase).
// { accion: "enviar" | "descartar" | "otra", mensaje, indicacion? }   lo mismo que los botones de Telegram
// { accion: "guardar", mensaje, asunto?, cuerpo }                         editar un borrador a mano
// { accion: "revisar" }                                                  hacer ahora la revisión diaria (Novedades)
// { accion: "vivo" }                                                     estado del motor para Leads › En vivo
// { accion: "anadir", web, sector? }                                      evaluar ya una empresa que conocéis (por su web)
import { json, teamUser } from "../../../lib/server/nl";
import {
  Env, NOTA_MINIMA, aprobarYEnviar, auditarWeb, descartar, dominioDe, evaluar, getMensaje, nuevoMensaje, otraVersion,
} from "../../../lib/server/prospeccion";
import { db } from "../../../lib/server/nl";
import { revisionDiaria } from "../../../lib/server/diario";
import { estadoEnVivo } from "../../../lib/server/enVivo";
import { procesarRespuesta } from "./cron";

type Ctx = { request: Request; env: Env };

export async function onRequestPost(ctx: Ctx) {
  const quien = await teamUser(ctx as any);
  if (!quien) return json({ ok: false, error: "Solo el equipo" }, 401);
  const b: any = await ctx.request.json().catch(() => ({}));
  const { env } = ctx;
  try {
    switch (b.accion) {
      case "enviar": return json({ ok: true, ...(await aprobarYEnviar(env, b.mensaje, quien)) });
      case "descartar": return json({ ok: true, mensaje: await descartar(env, b.mensaje, quien) });
      case "otra": return json({ ok: true, mensaje: await otraVersion(env, b.mensaje, b.indicacion || undefined) });
      case "vivo": return json({ ok: true, ...(await estadoEnVivo(env)) });
      case "revisar": return json({ ok: true, ...(await revisionDiaria(env, new URL(ctx.request.url).origin, (l, r) => procesarRespuesta(ctx, l, r))) });
      case "guardar": {
        const m = await getMensaje(env, b.mensaje);
        if (!m || m.estado !== "borrador") throw new Error("Solo se pueden cambiar borradores");
        await db(env, `lead_mensajes?id=eq.${m.id}`, { method: "PATCH", body: { cuerpo: String(b.cuerpo || m.cuerpo), ...(b.asunto !== undefined ? { asunto: b.asunto } : {}) } });
        return json({ ok: true });
      }
      case "anadir": {
        let web = String(b.web || "").trim();
        if (!/^https?:\/\//.test(web)) web = `https://${web}`;
        const dominio = dominioDe(web);
        if (!dominio) throw new Error("Web no válida");
        const ya = (await db<{ id: string }[]>(env, `leads?dominio=eq.${encodeURIComponent(dominio)}&select=id`))[0];
        if (ya) return json({ ok: true, id: ya.id, ya: true });
        const a = await auditarWeb(web);
        if (!a.ok) throw new Error(a.error || "No se pudo leer la web");
        const empresa = (a.titulo.split(/[|\-–·:]/)[0] || dominio).trim().slice(0, 80);
        const base = { empresa, sector: b.sector || null, tipo: null, ciudad: b.ciudad || null, rating: null, resenas: null, web };
        const ev = await evaluar(env, base, a, []);
        const email = ev.email_elegido && a.emails.includes(ev.email_elegido.toLowerCase()) ? ev.email_elegido.toLowerCase() : a.emails[0] || null;
        const bueno = ev.nota >= NOTA_MINIMA && !!email && (!!ev.cuerpo || b.sector === "turismo");
        const [lead] = await db<{ id: string }[]>(env, "leads", { method: "POST", prefer: "return=representation", body: {
          fuente: "manual", empresa, sector: b.sector || null, ciudad: b.ciudad || null, web, dominio, nota: ev.nota, motivo: ev.motivo, senales: ev.senales,
          servicio: ev.servicio, valor_estimado: ev.valor_estimado, gancho: ev.gancho, email, emails: a.emails, contacto_nombre: ev.contacto_nombre,
          whatsapp: a.whatsapp, linkedin_url: a.linkedin, auditoria: { ...a, texto: a.texto.slice(0, 3000), radar: ev.radar ? { ...ev.radar, url: a.empleo?.url || a.url, at: new Date().toISOString() } : null },
          etapa: bueno ? "cualificado" : "descartado", proxima_accion: bueno ? b.sector === "turismo" ? "Se le está escribiendo un email a medida" : "Aprobar el primer email" : null,
        } });
        // añadida a mano: el borrador se guarda aunque la nota sea baja (lo decidís vosotros)
        if (ev.cuerpo && email) await nuevoMensaje(env, { lead_id: lead.id, canal: "email", direccion: "saliente", tipo: "primero", asunto: ev.asunto, cuerpo: ev.cuerpo, estado: "borrador" });
        return json({ ok: true, id: lead.id, nota: ev.nota });
      }
      default: return json({ ok: false, error: "acción desconocida" }, 400);
    }
  } catch (e: any) {
    return json({ ok: false, error: String(e?.message || e).slice(0, 400) }, 400);
  }
}
