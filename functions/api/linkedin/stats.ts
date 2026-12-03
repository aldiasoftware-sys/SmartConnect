// POST /api/linkedin/stats · datos del LinkedIn de Millán (los manda n8n 3 veces al día, leídos del perfil público con Apify).
// Se guardan en app_settings «linkedin_stats» con un historial por día (seguidores, conexiones e interacciones) para las gráficas.
// Va con el mismo secreto compartido que los flujos de Discord («x-discord-secret»).
import { Ctx, errorResponse, json } from "../../../lib/server/discord";
import { dayMadrid, getSettingSrv, setSettingSrv } from "../../../lib/server/comunidad";

const KEY = "linkedin_stats";

type Post = { id: string; url?: string; texto?: string; fecha?: string; reacciones: number; comentarios: number; compartidos: number;
  tipos?: { type: string; count: number }[]; imagen?: string | null; repost?: boolean };
type Stats = { cuenta?: { nombre?: string; usuario?: string; titular?: string; foto?: string | null; seguidores: number; conexiones?: number };
  posts: Post[]; historial: Record<string, { seguidores?: number; conexiones?: number; interacciones?: number }>; actualizado?: string; fuente?: string };

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const inter = (p: Post) => p.reacciones + p.comentarios + p.compartidos;

export async function onRequestPost(ctx: Ctx) {
  const secret = ctx.request.headers.get("x-discord-secret") || "";
  if (!ctx.env.DISCORD_SECRET || secret !== ctx.env.DISCORD_SECRET) return json({ ok: false, error: "No autorizado" }, 401);
  try {
    const body: any = await ctx.request.json().catch(() => ({}));
    const prev = await getSettingSrv<Stats | null>(ctx.env, KEY, null) || { posts: [], historial: {} };
    const now = new Date().toISOString();
    const hoy = dayMadrid(now);

    // perfil: si esta lectura no lo trae (Apify falló), se queda el anterior
    const c = body.cuenta;
    const cuenta = c && Number.isFinite(Number(c.seguidores)) && Number(c.seguidores) > 0
      ? { nombre: String(c.nombre || ""), usuario: String(c.usuario || ""), titular: String(c.titular || "").slice(0, 240), foto: c.foto || null,
          seguidores: num(c.seguidores), conexiones: num(c.conexiones) }
      : prev.cuenta;

    // posts: se mezclan con los que ya había (Apify solo trae los últimos) y se guardan hasta 60
    const byId = new Map<string, Post>((prev.posts || []).map((p) => [p.id, p]));
    for (const p of Array.isArray(body.posts) ? body.posts : []) {
      if (!p?.id) continue;
      byId.set(String(p.id), {
        id: String(p.id), url: p.url || undefined, texto: String(p.texto || "").slice(0, 600), fecha: p.fecha || undefined,
        reacciones: num(p.reacciones), comentarios: num(p.comentarios), compartidos: num(p.compartidos),
        tipos: Array.isArray(p.tipos) ? p.tipos.map((t: any) => ({ type: String(t.type), count: num(t.count) })) : [],
        imagen: p.imagen || null, repost: !!p.repost,
      });
    }
    const posts = [...byId.values()].sort((a, b) => (b.fecha || "").localeCompare(a.fecha || "")).slice(0, 60);

    const historial = { ...(prev.historial || {}) };
    historial[hoy] = {
      seguidores: cuenta?.seguidores ?? historial[hoy]?.seguidores,
      conexiones: cuenta?.conexiones ?? historial[hoy]?.conexiones,
      interacciones: posts.reduce((a, p) => a + inter(p), 0),
    };
    // se guarda como mucho un año de días
    for (const d of Object.keys(historial).sort().slice(0, -366)) delete historial[d];

    const value: Stats = { cuenta, posts, historial, actualizado: now, fuente: "Apify (perfil público)" };
    await setSettingSrv(ctx.env, KEY, value);
    return json({ ok: true, seguidores: cuenta?.seguidores ?? null, posts: posts.length, dia: hoy });
  } catch (e) { return errorResponse(e); }
}
