// =====================================================================
// RADAR (26-12-2026): escribir primero a quien tiene el problema AHORA. Lo comparten el servidor (functions/api/leads/cron.ts)
// y el panel (Leads › En vivo), para que la cola que se ve sea la misma que sale.
//   pista  = lo que detectan las expresiones de aquí al leer su web y sus reseñas (sin IA): sirve para evaluar antes
//   radar  = la señal confirmada por Claude al evaluar: sirve para enviar antes y para elegir el tema del email
// Se guarda dentro de leads.auditoria: { pista, radar, radar_visto, radar_reev }.
// =====================================================================
export type TipoSenal = "empleo" | "quejas" | "crecimiento";
export type Radar = { tipo: TipoSenal; fuerza: number; resumen: string; prueba?: string; url?: string | null; at: string };
export type Pesos = Partial<Record<TipoSenal, { enviados: number; positivas: number }>>;

export const SENALES: Record<TipoSenal, string> = { empleo: "Buscan gente", quejas: "Fallos de organización", crecimiento: "Están creciendo" };

const BUSCA_GENTE = /(estamos ampliando|ampliamos (el |nuestro )?equipo|estamos contratando|buscamos (gu[ií]as?|personal|persona|gente|coordinador|monitor|comercial|administrativ|profesional|agente|talento)|se buscan? (gu[ií]as?|personal)|vacantes? (abiertas?|disponibles?)|puestos? (abiertos?|vacantes?)|posiciones abiertas|we(’|'| a)re hiring|open (positions|roles|vacancies)|looking for (new talent|(new |passionate |motivated |professional |official |local |freelance )*(tour )?guides?|a (tour|booking|operations|reservations?)))/i;
const PAGINA_EMPLEO = /(trabaja con nosotros|[uú]nete a(l| nuestro) equipo|ofertas? de empleo|work with us|join (our|the) team|env[ií]a(nos)? tu (cv|curr[ií]culum))/i;
const QUEJA = /(no (se )?(ha |han )?present|no apareci|nadie (contest|respond|apareci|vino|nos)|no (contest|respond)[a-záéíóú]*|sin (respuesta|avisar)|(han|ha|nos|me) (lo )?cancel|cancelaron|cancelad[oa]|duplicad|overbook|desorganiz|mal[ao]? (organizaci|gesti)|p[ée]sima (organizaci|gesti)|cambi(aron|ado) (la |de )?(hora|gu[ií]a|tour)|never showed|didn.t show|no.?show|no one (showed|answered|came)|nobody (showed|answered|came)|disorgani[sz]ed|double.?book|last.?minute cancel|cancell?ed (our|the|my))/i;
const RECIENTE = /hace (un|una|\d+) (d[ií]as?|semanas?)|hace (un mes|[2-6] meses)|(a|\d+) (days?|weeks?) ago|a month ago|[2-6] months ago/i;

const trozo = (t: string, i: number) => t.slice(Math.max(0, i - 40), i + 160).replace(/\s+/g, " ").trim();

/** Lo que se ve sin IA. null = nada que indique que el problema es de ahora. */
export function buscarPista(o: { empleo?: { url: string; texto: string } | null; portada?: string; resenas?: string[]; ahora?: string }): Radar | null {
  const at = o.ahora || new Date().toISOString();
  const quejas = (o.resenas || []).filter((r) => /^[123]★/.test(r) && RECIENTE.test(r.slice(0, 40)) && QUEJA.test(r));
  if (quejas.length > 1) return { tipo: "quejas", fuerza: 3, resumen: `${quejas.length} reseñas recientes con fallos de organización`, prueba: quejas[0].slice(0, 240), url: null, at };
  for (const [texto, url] of [[o.empleo?.texto || "", o.empleo?.url || null], [o.portada || "", null]] as const) {
    const m = BUSCA_GENTE.exec(texto);
    if (m) return { tipo: "empleo", fuerza: 3, resumen: "Su web dice que buscan gente", prueba: trozo(texto, m.index), url, at };
  }
  if (quejas.length) return { tipo: "quejas", fuerza: 2, resumen: "Reseña reciente con un fallo de organización", prueba: quejas[0].slice(0, 240), url: null, at };
  if (o.empleo && PAGINA_EMPLEO.test(o.empleo.texto)) return { tipo: "empleo", fuerza: 1, resumen: "Tienen página de empleo", prueba: trozo(o.empleo.texto, o.empleo.texto.search(PAGINA_EMPLEO)), url: o.empleo.url, at };
  return null;
}

export const POSITIVAS = ["respondio", "reunion", "propuesta", "ganado"];
/** Cuánto rinde cada señal: conversaciones abiertas entre emails enviados. */
export function pesosDe(filas: { tipo: string | null; etapa: string }[]): Pesos {
  const p: Pesos = {};
  for (const f of filas) {
    if (!f.tipo) continue;
    const x = (p[f.tipo as TipoSenal] ||= { enviados: 0, positivas: 0 });
    x.enviados++; if (POSITIVAS.includes(f.etapa)) x.positivas++;
  }
  return p;
}
/** Orden de la cola: fuerza de la señal corregida por lo que ha rendido (con pocos datos casi no corrige). 0 = sin señal. */
export function puntos(r: Radar | null | undefined, pesos: Pesos = {}) {
  if (!r) return 0;
  const p = pesos[r.tipo] || { enviados: 0, positivas: 0 };
  return r.fuerza * ((p.positivas + 1) / (p.enviados + 20)) * 20;
}
export const ordenarCola = <T extends { created_at: string; radar?: Radar | null }>(cola: T[], pesos: Pesos = {}) =>
  [...cola].sort((a, b) => puntos(b.radar, pesos) - puntos(a.radar, pesos) || a.created_at.localeCompare(b.created_at));
