"use client";

// Lo que está haciendo el motor de leads ahora (POST /api/leads/accion {accion:"vivo"}). Se refresca solo cada 20 s con la pestaña a la vista.
import { useCallback, useEffect, useState } from "react";
import { Mail, Radar as IconoRadar, Send, Sparkles } from "lucide-react";
import { SENALES, type Radar, type TipoSenal } from "@/lib/radar";
import type { EnVivo } from "@/lib/server/enVivo";

const TAREAS: Record<string, string> = { enviar: "Envío", respuestas: "Respuestas", radar: "Radar", buscar: "Búsqueda y notas", seguimientos: "Seguimientos", redactar: "Redacción a medida", aprender: "Aprendizaje", bandeja: "Bandeja", repartir: "Reparto", diario: "Revisión diaria", calendly: "Calendly" };
const TIPO: Record<string, string> = { primero: "Primer email", seguimiento1: "Seguimiento 1", seguimiento2: "Seguimiento 2" };
const COLOR: Record<TipoSenal, string> = { empleo: "info", quejas: "warn", crecimiento: "ok" };
const FILA = { textAlign: "left", cursor: "pointer", width: "100%", font: "inherit", color: "inherit" } as const;
const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
const cuando = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "ahora" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
};
const Senal = ({ r }: { r: Radar }) => <span className={`mx-pill ${COLOR[r.tipo]}`} title={r.prueba}><i />{SENALES[r.tipo]}</span>;

export default function LeadsEnVivo({ token, abrir }: { token: string; abrir: (id: string) => void }) {
  const [d, setD] = useState<EnVivo | null>(null);
  const [error, setError] = useState("");
  const [todos, setTodos] = useState(false);

  const cargar = useCallback(async () => {
    if (!token) return;
    try {
      const r = await fetch("/api/leads/accion", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ accion: "vivo" }) });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error);
      setD(j); setError("");
    } catch (e: any) { setError(e?.message || "sin conexión"); }
  }, [token]);
  useEffect(() => {
    cargar();
    const refrescar = () => { if (!document.hidden) cargar(); };
    const t = setInterval(refrescar, 20_000);
    document.addEventListener("visibilitychange", refrescar);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", refrescar); };
  }, [cargar]);

  if (!d) return error ? <div className="card"><p className="text-sm" style={{ margin: 0, color: "var(--bad)" }}>No se ha podido leer el estado: {error}</p></div> : <div className="mx-skeleton" style={{ height: 260, borderRadius: 18 }} />;

  const ap = d.aprendizaje;
  const salen = d.cola.filter((c) => !c.pega);
  const conSenal = salen.filter((c) => c.radar).length;
  const estado = d.pausa ? ["bad", "En pausa"] : d.horario ? ["ok", "Enviando"] : ["", "Fuera de horario"];
  const orden = [...salen, ...d.cola.filter((c) => c.pega)];   // las que esperan OK no ocupan turno
  const lista = todos ? orden : orden.slice(0, 12);

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: "1rem" }}>
        <span className={`mx-pill ${estado[0]}`}><i />{estado[1]}</span>
        <span className="text-sm text-secondary">{d.pausa || `Busca y prepara las 24 horas. Envía ${d.tope} emails al día, todos los días, de 9:30 a 18:30.`}</span>
        <span className="text-xs text-muted" style={{ marginLeft: "auto", color: error ? "var(--bad)" : undefined }}>{error ? `Sin conexión: datos de las ${hora(d.at)}` : `Actualizado a las ${hora(d.at)}`}</span>
      </div>

      <div className="mx-stats">
        <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Enviados hoy</span><span className="mx-ico"><Send /></span></div><div className="mx-stat-value">{d.hoy.length}</div><div className="mx-stat-sub">de {d.tope} al día</div></div>
        <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Listos para salir</span><span className="mx-ico ink"><Mail /></span></div><div className="mx-stat-value">{salen.length}</div><div className="mx-stat-sub">{d.escribiendo} más escribiéndose</div></div>
        <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Con señal del radar</span><span className="mx-ico ok"><IconoRadar /></span></div><div className="mx-stat-value">{conSenal}</div><div className="mx-stat-sub">salen las primeras</div></div>
        <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Por evaluar</span><span className="mx-ico"><Sparkles /></span></div><div className="mx-stat-value">{d.pendientes}</div><div className="mx-stat-sub">{d.porEvaluar.length} con señal</div></div>
      </div>

      <div className="grid-2-1">
        <div className="card">
          <h3 className="section-title">Próximos emails, en orden</h3>
          {!d.cola.length && <p className="text-sm text-muted">{d.escribiendo ? "Se están escribiendo los siguientes, uno a uno." : "No hay emails preparados. La búsqueda traerá más en las próximas horas."}</p>}
          <div className="lc-list">
            {lista.map((c) => (
              <button key={`${c.id}${c.tipo}`} className="lc-item" style={FILA} onClick={() => abrir(c.id)}>
                <div className="lc-top"><b>{c.empresa}</b><span>{[TIPO[c.tipo], c.ciudad, c.calidad && `calidad ${String(c.calidad).replace(".", ",")}`].filter(Boolean).join(" · ")}</span></div>
                {(c.radar || c.pega) && <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
                  {c.radar && <><Senal r={c.radar} /><span className="text-xs text-secondary">{c.radar.resumen}</span></>}
                  {c.pega && <span className="text-xs" style={{ color: "var(--bad)" }}>Espera vuestro OK: {c.pega}</span>}
                </div>}
              </button>
            ))}
          </div>
          {d.cola.length > 12 && <button className="btn-ghost lc-btn" style={{ marginTop: 10 }} onClick={() => setTodos(!todos)}>{todos ? "Ver menos" : `Ver los ${d.cola.length}`}</button>}
        </div>

        <div className="card">
          <h3 className="section-title">Enviados hoy</h3>
          {!d.hoy.length ? <p className="text-sm text-muted">Hoy no ha salido ninguno{d.horario ? " todavía" : ""}.</p> : (
            <div className="lc-list">{d.hoy.map((h, i) => <button key={i} className="lc-item" style={FILA} onClick={() => abrir(h.id)}><div className="lc-top"><b>{h.empresa}</b><span>{hora(h.at)}</span></div></button>)}</div>
          )}

          <h3 className="section-title" style={{ marginTop: "1.5rem" }}>Qué señal funciona mejor</h3>
          <div className="lc-list">{(Object.keys(SENALES) as TipoSenal[]).map((t) => {
            const p = d.pesos[t];
            return <div key={t} className="lc-item"><div className="lc-top"><b>{SENALES[t]}</b><span>{p?.enviados ? `${p.positivas} conversaciones de ${p.enviados} emails` : "aún sin envíos"}</span></div></div>;
          })}</div>

          <h3 className="section-title" style={{ marginTop: "1.5rem" }}>Qué ha hecho el sistema</h3>
          {!d.tareas.length && <p className="text-sm text-muted">Sin actividad registrada todavía.</p>}
          <div className="lc-list">{d.tareas.map((t) => (
            <div key={t.tarea} className="lc-item"><div className="lc-top"><b>{TAREAS[t.tarea] || t.tarea}</b><span>{cuando(t.at)}</span></div><p className="text-xs" style={{ margin: "4px 0 0", lineHeight: 1.45, color: t.ok ? "var(--text-secondary)" : "var(--bad)", overflowWrap: "anywhere" }}>{t.texto}</p></div>
          ))}</div>
        </div>
      </div>

      <div className="card" style={{ marginTop: "1.25rem" }}>
        <h3 className="section-title">Lo que va aprendiendo</h3>
        <p className="text-sm text-secondary" style={{ margin: "4px 0 12px" }}>
          {ap.total.enviados ? `${ap.total.positivas} conversaciones de ${ap.total.enviados} empresas de turismo contactadas. ` : ""}Ritmo actual: {d.tope} al día ({ap.ritmo.motivo}). Cada día mide las respuestas y ajusta los siguientes emails.
        </p>
        <div className="grid-2-1">
          <div>
            <div className="eyebrow" style={{ marginBottom: 6 }}>Formas de escribir que compiten</div>
            <div className="lc-list">
              {ap.enfoques.map((e) => {
                const r = ap.resultados[e.id];
                return (
                  <div key={e.id} className="lc-item" style={{ opacity: e.activo ? 1 : 0.55 }} title={e.instruccion}>
                    <div className="lc-top"><b>{e.nombre}</b><span>{r?.enviados ? `${r.positivas} de ${r.enviados}` : "aún sin datos"}</span></div>
                    <p className="text-xs text-secondary" style={{ margin: "4px 0 0" }}>{e.activo ? (r?.enviados || 0) < 40 ? "Probando: hacen falta unos 40 emails para sacar conclusiones" : `${Math.round((ap.prob[e.id] || 0) * 100)} % de probabilidad de ser la mejor` : `Retirada: ${e.motivo}`}</p>
                  </div>
                );
              })}
            </div>
            <div className="eyebrow" style={{ margin: "16px 0 6px" }}>Lecciones que ya aplica</div>
            {!ap.lecciones.length ? <p className="text-sm text-muted">Todavía ninguna con pruebas suficientes.</p>
              : <div className="lc-list">{ap.lecciones.map((l, i) => <div key={i} className="lc-item"><p className="text-sm" style={{ margin: 0, lineHeight: 1.5 }}>{l.texto}</p><p className="text-xs text-muted" style={{ margin: "4px 0 0", lineHeight: 1.45 }}>{l.prueba}</p></div>)}</div>}
          </div>
          <div>
            <div className="eyebrow" style={{ marginBottom: 6 }}>Cambios que ha hecho solo</div>
            {!ap.diario.length ? <p className="text-sm text-muted">Aún ninguno.</p>
              : <div className="lc-list">{ap.diario.slice(0, 8).map((x) => <div key={x.fecha} className="lc-item"><div className="lc-top"><b>{new Date(`${x.fecha}T12:00:00`).toLocaleDateString("es-ES", { day: "numeric", month: "long" })}</b></div>{x.que.map((q, i) => <p key={i} className="text-xs text-secondary" style={{ margin: "4px 0 0", lineHeight: 1.45 }}>{q}</p>)}</div>)}</div>}
          </div>
        </div>
      </div>

      {!!d.porEvaluar.length && (
        <div className="card" style={{ marginTop: "1.25rem" }}>
          <h3 className="section-title">Detectadas por el radar, pendientes de nota</h3>
          <p className="text-sm text-secondary" style={{ margin: "4px 0 8px" }}>Son las primeras que se evalúan. Solo las que pasan de 70 reciben un email.</p>
          <div className="lc-list">
            {d.porEvaluar.map((e) => (
              <button key={e.id} className="lc-item" style={FILA} onClick={() => abrir(e.id)}>
                <div className="lc-top"><b>{e.empresa}</b><span>{[e.ciudad, e.resenas && `${e.resenas} reseñas`].filter(Boolean).join(" · ")}</span></div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}><Senal r={e.radar} /><span className="text-xs text-secondary">{e.radar.resumen}</span></div>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
