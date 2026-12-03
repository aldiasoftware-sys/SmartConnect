"use client";

// Objetivo de seguidores del mes, red por red. Sale solo desde el día 1 de cada mes hasta que se rellena
// («Recordármelo mañana» lo aparta hasta el día siguiente) y se puede abrir cuando se quiera desde Redes.
// En Redes, la gráfica grande toma ese objetivo como el 100 %.
import { useEffect, useState } from "react";
import { Target, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthContext";
import { fmt, today } from "@/lib/social";
import { REDES_OBJETIVO, RedObjetivo, cargarObjetivos, guardarObjetivosMes, mesActual, nombreMes, seguidoresDe } from "@/lib/objetivos";
import { BrandLogo } from "./AccountIcon";
import Portal from "./Portal";

const POSPUESTO = "sc-objetivos-pospuesto";   // día en que se pulsó «Recordármelo mañana»
const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.round(Number(v))));

export default function ObjetivosMes() {
  const { session } = useAuth();
  const [open, setOpen] = useState(false);
  const [mes, setMes] = useState(mesActual());
  const [vals, setVals] = useState<Record<string, string>>({});
  const [ahora, setAhora] = useState<Partial<Record<RedObjetivo, number>>>({});
  const [antes, setAntes] = useState<Partial<Record<RedObjetivo, number>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // al abrir: los objetivos que ya hubiera, los del mes anterior y los seguidores de hoy de cada red
  async function preparar(m: string) {
    const [todos, { data }] = await Promise.all([
      cargarObjetivos(),
      supabase.from("app_settings").select("key,value").in("key", REDES_OBJETIVO.map((r) => r.stats)),
    ]);
    const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
    const prev = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
    setAntes(todos[prev] || {});
    setVals(Object.fromEntries(REDES_OBJETIVO.map((r) => [r.id, todos[m]?.[r.id] != null ? String(todos[m]![r.id]) : ""])));
    setAhora(Object.fromEntries(REDES_OBJETIVO.map((r) => [r.id, seguidoresDe(r.id, (data || []).find((x: any) => x.key === r.stats)?.value)]).filter(([, v]) => v != null)));
    return todos;
  }

  // sale solo: del día 1 en adelante, mientras el mes no tenga objetivos y no se haya pospuesto hoy
  useEffect(() => {
    if (!session) return;
    (async () => {
      const m = mesActual();
      const todos = await cargarObjetivos().catch(() => null);
      if (!todos) return;
      const hecho = REDES_OBJETIVO.some((r) => todos[m]?.[r.id] != null);
      let pospuesto = ""; try { pospuesto = localStorage.getItem(POSPUESTO) || ""; } catch { /* */ }
      if (!hecho && pospuesto !== today()) { setMes(m); await preparar(m); setOpen(true); }
    })();
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  // y a mano, desde Redes
  useEffect(() => {
    const abrir = async () => { const m = mesActual(); setMes(m); setError(""); await preparar(m); setOpen(true); };
    window.addEventListener("sc-abrir-objetivos", abrir);
    return () => window.removeEventListener("sc-abrir-objetivos", abrir);
  }, []);

  if (!open) return null;

  const cerrar = (posponer = false) => {
    if (posponer) { try { localStorage.setItem(POSPUESTO, today()); } catch { /* */ } }
    setOpen(false);
  };

  async function guardar() {
    setSaving(true); setError("");
    try {
      const v = Object.fromEntries(REDES_OBJETIVO.map((r) => [r.id, num(vals[r.id] || "")]).filter(([, n]) => n !== null)) as Partial<Record<RedObjetivo, number>>;
      if (!Object.keys(v).length) { setError("Pon al menos un objetivo."); setSaving(false); return; }
      await guardarObjetivosMes(mes, v);
      setOpen(false);
    } catch (e: any) { setError(e?.message || "No se ha podido guardar."); }
    setSaving(false);
  }

  return (
    <Portal>
      <div className="dialog-overlay" onClick={() => cerrar(true)}>
        <div className="dialog" onClick={(e) => e.stopPropagation()}>
          <div className="dialog-head">
            <div>
              <span className="chip" style={{ marginBottom: "0.75rem", textTransform: "capitalize" }}><Target style={{ width: 13, height: 13 }} /> {nombreMes(mes)} {mes.slice(0, 4)}</span>
              <h3 style={{ fontSize: "1.375rem", fontWeight: 500, letterSpacing: "-0.03em" }}>Objetivos del mes</h3>
              <p className="section-sub">¿A cuántos seguidores queremos llegar a final de {nombreMes(mes)}? En Redes, la gráfica grande toma cada objetivo como el 100 %.</p>
            </div>
            <button className="icon-btn" onClick={() => cerrar(true)} aria-label="Cerrar"><X /></button>
          </div>

          <div className="dialog-body">
            {REDES_OBJETIVO.map((r) => {
              const hoy = ahora[r.id];
              const pasado = antes[r.id];
              const ayuda = [hoy != null ? `Hoy: ${fmt(hoy)} ${r.unidad}` : "Sin datos de hoy", pasado != null ? `objetivo del mes pasado: ${fmt(pasado)}` : ""].filter(Boolean).join(" · ");
              return (
                <div key={r.id} className="ci-row">
                  <div className="ci-acc">
                    <BrandLogo platform={r.id} size={36} />
                    <div><b>{r.nombre}{r.id === "linkedin" ? " · Millán" : ""}</b><small>{ayuda}</small></div>
                  </div>
                  <input type="number" min={0} inputMode="numeric" placeholder={hoy != null ? String(Math.ceil(hoy * 1.1)) : "0"} value={vals[r.id] || ""}
                    onChange={(e) => setVals({ ...vals, [r.id]: e.target.value })} aria-label={`Objetivo de ${r.nombre}`} />
                </div>
              );
            })}
            <p className="section-sub" style={{ padding: "0.5rem 0 0" }}>Las que dejes vacías no tendrán objetivo este mes. Se puede cambiar cuando quieras desde Redes.</p>
            {error && <p style={{ color: "var(--bad)", fontSize: "0.8125rem", marginTop: "0.75rem" }}>{error}</p>}
          </div>

          <div className="dialog-foot">
            <button className="btn-secondary" onClick={() => cerrar(true)}>Recordármelo mañana</button>
            <button className="btn-primary" onClick={guardar} disabled={saving}>{saving ? "Guardando…" : "Guardar objetivos"}</button>
          </div>
        </div>
      </div>
    </Portal>
  );
}
