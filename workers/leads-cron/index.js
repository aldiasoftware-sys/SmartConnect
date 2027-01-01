const TAREA = {
  // PARADO 28-12-2026 por gasto de Claude (36 $ el 26-12 y 30 $ el 27-12). Para reanudar: ["buscar", "seguimientos", "redactar"]
  "*/20 * * * *": [],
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
