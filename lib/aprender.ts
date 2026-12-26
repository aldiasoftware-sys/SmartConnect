// Matemática del aprendizaje de leads (sin IA ni base de datos): qué enfoque probar, cuál retirar y cuántos emails al día.
export type Enfoque = { id: string; nombre: string; instruccion: string; activo: boolean; creado: string; retirado?: string; motivo?: string };
export type Resultado = { enviados: number; positivas: number };

/** Punto de partida prudente: como si cada enfoque nuevo ya tuviera 1 conversación en 26 emails. Evita sacar conclusiones con 5 envíos. */
const A0 = 1, B0 = 25;
function gamma(k: number): number {                       // Marsaglia-Tsang
  if (k < 1) return gamma(k + 1) * Math.pow(Math.random() || 1e-9, 1 / k);
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
    const v = Math.pow(1 + c * x, 3);
    if (v > 0 && Math.log(Math.random() || 1e-9) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}
const muestra = (r?: Resultado) => {
  const p = r?.positivas || 0, n = Math.max(r?.enviados || 0, p);
  const a = gamma(A0 + p), b = gamma(B0 + n - p);
  return a / (a + b);
};
/** Reparte los emails entre enfoques: los que van mejor salen más, pero los nuevos siempre tienen su oportunidad (Thompson). */
export function elegirEnfoque(enfoques: Enfoque[], datos: Record<string, Resultado>): Enfoque | null {
  const act = enfoques.filter((e) => e.activo);
  return act.map((e) => ({ e, v: muestra(datos[e.id]) })).sort((x, y) => y.v - x.v)[0]?.e || null;
}
/** Probabilidad de que cada enfoque activo sea el mejor. */
export function probMejor(enfoques: Enfoque[], datos: Record<string, Resultado>, n = 1500): Record<string, number> {
  const act = enfoques.filter((e) => e.activo); const g: Record<string, number> = Object.fromEntries(act.map((e) => [e.id, 0]));
  for (let i = 0; i < n && act.length; i++) g[act.map((e) => ({ id: e.id, v: muestra(datos[e.id]) })).sort((x, y) => y.v - x.v)[0].id] += 1 / n;
  return g;
}
export const MIN_PARA_RETIRAR = 40;
/** El enfoque que ya ha tenido 40 emails y casi seguro no es el mejor. Nunca deja menos de dos. */
export function paraRetirar(enfoques: Enfoque[], datos: Record<string, Resultado>): Enfoque | null {
  const act = enfoques.filter((e) => e.activo); if (act.length < 3) return null;
  const p = probMejor(enfoques, datos);
  return act.filter((e) => (datos[e.id]?.enviados || 0) >= MIN_PARA_RETIRAR && p[e.id] < 0.1).sort((a, b) => p[a.id] - p[b.id])[0] || null;
}

export type Ritmo = { tope: number; desde: string; motivo: string };
/** Emails al día: sube de 2 en 2 cada semana si todo va limpio, y baja en cuanto la cuenta sufre. */
export function siguienteRitmo(r: Ritmo, d: { hoy: string; max: number; enviados7: number; devueltos7: number; bajas7: number; listos: number }): Ritmo {
  const dias = Math.round((Date.parse(d.hoy) - Date.parse(r.desde)) / 864e5);
  if (dias >= 1 && (d.devueltos7 >= 3 || (d.enviados7 >= 20 && d.bajas7 / d.enviados7 > 0.08)) && r.tope > 6 && dias >= 3)
    return { tope: Math.max(6, r.tope - 4), desde: d.hoy, motivo: d.devueltos7 >= 3 ? `${d.devueltos7} correos devueltos en 7 días` : `${d.bajas7} bajas en 7 días` };
  if (dias >= 7 && r.tope < d.max && d.devueltos7 <= 1 && d.enviados7 >= r.tope * 5 && d.bajas7 / Math.max(1, d.enviados7) <= 0.05 && d.listos >= r.tope * 2)
    return { tope: Math.min(d.max, r.tope + 2), desde: d.hoy, motivo: "una semana limpia: sin devueltos ni quejas" };
  return r;
}
