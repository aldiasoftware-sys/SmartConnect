const TAREA = {
  "*/20 22,23,0-4 * * *": "buscar",
  "30 7 * * *": "repartir",
  "*/10 6-21 * * *": "respuestas",
  "0 8,15 * * 1-5": "seguimientos",
  "5,35 22,23,0-5 * * *": "bandeja",
};
export default {
  async scheduled(event, env, ctx) {
    const tarea = TAREA[event.cron];
    if (!tarea || env.PAUSA === "1") return;
    ctx.waitUntil(fetch(`${env.BASE}/api/leads/cron?tarea=${tarea}`, { method: "POST", headers: { "x-leads-secret": env.LEADS_SECRET } })
      .then(async (r) => console.log(tarea, r.status, (await r.text()).slice(0, 500))));
  },
};
