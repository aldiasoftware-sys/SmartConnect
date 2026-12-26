// Leads › En vivo: qué está haciendo el sistema ahora mismo. La cola sale de la MISMA función que usa el envío automático,
// así que lo que se ve en el panel es exactamente el orden en que van a salir los emails.
import { db } from "./nl";
import { type Env, type Lead, type Mensaje, AUTO_DESDE, ajusteAuto, topeDia, hoyMadrid, minutosDeEnvio, motivoNoAuto, EN_REDACCION } from "./prospeccion";
import { type Aprendizaje, leerAprendizaje } from "./aprender";
import { type Pesos, type Radar, ordenarCola, pesosDe } from "../radar";

export type EnCola = Mensaje & { leads: Lead; radar: Radar | null; pega: string | null };

/** Borradores en frío en el orden en que salen: primero las empresas con señal, y entre ellas las señales que mejor funcionan. */
export async function colaDeEnvio(env: Env): Promise<{ cola: EnCola[]; pesos: Pesos }> {
  const [cola, enviados] = await Promise.all([
    db<(Mensaje & { leads: Lead })[]>(env, `lead_mensajes?estado=eq.borrador&canal=eq.email&direccion=eq.saliente&tipo=in.(primero,seguimiento1,seguimiento2)&created_at=gte.${AUTO_DESDE}&leads.etapa=in.(cualificado,pendiente,contactado)&order=created_at.asc&limit=200&select=*,leads!inner(*)`),
    db<{ tipo: string | null; etapa: string }[]>(env, "leads?ultimo_envio=not.is.null&auditoria->radar->>tipo=not.is.null&select=etapa,tipo:auditoria->radar->>tipo&limit=1000"),
  ]);
  const pesos = pesosDe(enviados);
  const validos = cola.filter((m) => (m.tipo === "primero") === (m.leads.etapa !== "contactado"))
    .map((m) => ({ ...m, radar: m.tipo === "primero" ? ((m.leads.auditoria?.radar as Radar) || null) : null, pega: motivoNoAuto(m.leads, m) }));
  return { cola: ordenarCola(validos, pesos), pesos };
}

export type Empresa = { id: string; empresa: string; ciudad: string | null; resenas: number | null; nota: number | null; radar: Radar };
export type EnVivo = {
  at: string; pausa: string | null; horario: boolean; tope: number;
  hoy: { empresa: string; id: string; tipo: string; at: string }[];
  cola: { id: string; empresa: string; ciudad: string | null; nota: number | null; tipo: string; asunto: string | null; radar: Radar | null; pega: string | null; calidad: number | null }[];
  escribiendo: number;   // empresas buenas cuyo email a medida aún no está escrito
  aprendizaje: Aprendizaje;
  porEvaluar: Empresa[]; pendientes: number; pesos: Pesos;
  tareas: { tarea: string; at: string; ok: boolean; texto: string }[];
};

export async function estadoEnVivo(env: Env): Promise<EnVivo> {
  const desde = new Date(`${hoyMadrid()}T00:00:00+01:00`).toISOString();
  const [{ cola, pesos }, ajuste, hoy, encontradas, latidos, aprendizaje, tope, sinEscribir] = await Promise.all([
    colaDeEnvio(env), ajusteAuto(env),
    db<{ enviado_at: string; tipo: string; leads: { id: string; empresa: string } }[]>(env, `lead_mensajes?estado=eq.enviado&canal=eq.email&direccion=eq.saliente&tipo=in.(primero,seguimiento1,seguimiento2)&enviado_at=gte.${desde}&order=enviado_at.desc&select=enviado_at,tipo,leads!inner(id,empresa)`),
    db<(Omit<Empresa, "radar"> & { radar: Radar | null })[]>(env, "leads?etapa=eq.encontrado&nota=is.null&fuente=eq.google_maps&select=id,empresa,ciudad,resenas,nota,radar:auditoria->pista&order=created_at.asc&limit=1000"),
    db<{ key: string; value: { at: string; ok: boolean; texto: string } }[]>(env, "app_settings?key=like.leads_latido_*&select=key,value"),
    leerAprendizaje(env), topeDia(env),
    db<{ id: string }[]>(env, "leads?sector=eq.turismo&etapa=in.(cualificado,pendiente)&ultimo_envio=is.null&email=not.is.null&web=not.is.null&auditoria->calidad=is.null&select=id&limit=500"),
  ]);
  return {
    at: new Date().toISOString(), pausa: ajuste.pausa ? ajuste.motivo || "En pausa" : null, horario: !!minutosDeEnvio(), tope, aprendizaje,
    hoy: hoy.map((m) => ({ empresa: m.leads.empresa, id: m.leads.id, tipo: m.tipo, at: m.enviado_at })),
    escribiendo: sinEscribir.length,
    cola: cola.filter((m) => m.pega !== EN_REDACCION).map((m) => ({ id: m.leads.id, empresa: m.leads.empresa, ciudad: m.leads.ciudad, nota: m.leads.nota, tipo: m.tipo || "", asunto: m.asunto, radar: m.radar, pega: m.pega, calidad: m.tipo === "primero" ? m.leads.auditoria?.calidad?.nota ?? null : null })),
    porEvaluar: encontradas.filter((l): l is Empresa => (l.radar?.fuerza ?? 0) >= 2).sort((a, b) => b.radar.fuerza - a.radar.fuerza),
    pendientes: encontradas.length, pesos,
    tareas: latidos.map((l) => ({ tarea: l.key.replace("leads_latido_", ""), ...l.value })).sort((a, b) => b.at.localeCompare(a.at)),
  };
}
