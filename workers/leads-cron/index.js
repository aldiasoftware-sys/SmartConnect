const TAREA = {
  "*/20 * * * *": ["buscar", "seguimientos", "redactar"],   // el tope de gasto diario lo lleva cron.ts (LEADS_GASTO_DIA)
  "30 7 * * *": ["repartir", "diario"],
  "*/10 6-21 * * *": ["respuestas", "enviar"],   // el plan gratis solo da 5 relojes: el envío automático va con este
  "0 8,15 * * *": "aprender",
  "5,35 22,23,0-5 * * *": ["bandeja", "radar"],
};
export default {
  async scheduled(event, env, ctx) {
    const tareas = [TAREA[event.cron] || []].flat();
    if (!tareas.length || env.PAUSA === "1") return;
    for (const tarea of tareas)
      ctx.waitUntil(fetch(`${env.BASE}/api/leads/cron?tarea=${tarea}`, { method: "POST", headers: { "x-leads-secret": env.LEADS_SECRET } })
        .then(async (r) => console.log(tarea, r.status, (await r.text()).slice(0, 500))));
  },
};
