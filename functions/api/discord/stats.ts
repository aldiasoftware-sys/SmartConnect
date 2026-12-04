// GET /api/discord/stats · métricas en vivo del servidor + histórico diario (solo equipo)
// Rápido (04-12-2026): lo de Discord y el historial se leen a la vez; la foto del día y la caché se guardan después de
// responder (waitUntil); si alguien lo pidió hace menos de 3 min se responde con eso. «?fresco=1» (botón Actualizar) lo salta.
import { Ctx, INVITE_URL, activity, errorResponse, guildCounts, json, snapshot, teamUser } from "../../../lib/server/discord";
import { db } from "../../../lib/server/nl";
import { getSettingSrv, setSettingSrv } from "../../../lib/server/comunidad";

const CACHE_KEY = "discord_stats_cache";
const CACHE_MS = 3 * 60_000;

export async function onRequestGet(ctx: Ctx & { waitUntil?: (p: Promise<unknown>) => void }) {
  if (!(await teamUser(ctx))) return json({ ok: false, error: "Solo para el equipo" }, 401);
  const later = (p: Promise<unknown>) => { const safe = p.catch(() => null); if (ctx.waitUntil) ctx.waitUntil(safe); return safe; };
  try {
    const fresco = new URL(ctx.request.url).searchParams.has("fresco");
    if (!fresco && ctx.env.SUPABASE_SERVICE_ROLE_KEY) {
      const c = await getSettingSrv<{ at: string; data: any } | null>(ctx.env, CACHE_KEY, null).catch(() => null);
      if (c?.at && Date.now() - Date.parse(c.at) < CACHE_MS) return json({ ...c.data, cachedAt: c.at });
    }

    const [g, act, rows] = await Promise.all([
      guildCounts(ctx.env),
      activity(ctx.env),
      ctx.env.SUPABASE_SERVICE_ROLE_KEY
        ? db<any[]>(ctx.env, "discord_snapshots?select=day,members,online,messages_7d&order=day.desc&limit=120").catch(() => null)
        : Promise.resolve(null),
    ]);
    const data = { ok: true, guild: g, invite: INVITE_URL, activity: act, history: (rows || []).reverse(), historyReady: rows !== null,
      serviceKey: !!ctx.env.SUPABASE_SERVICE_ROLE_KEY };

    // después de responder: la foto de hoy y la caché (si no hay waitUntil, se espera aquí)
    const tasks = Promise.all([
      snapshot(ctx.env, g.members, g.online, act.messages7d),
      ctx.env.SUPABASE_SERVICE_ROLE_KEY ? setSettingSrv(ctx.env, CACHE_KEY, { at: new Date().toISOString(), data }) : null,
    ]);
    if (ctx.waitUntil) later(tasks); else await later(tasks);
    return json(data);
  } catch (e) { return errorResponse(e); }
}
