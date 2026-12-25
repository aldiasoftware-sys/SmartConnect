"use client";

// Cómo están las cosas hoy. Lo escribe cada mañana a las 08:30 la revisión del correo y del CRM (lib/server/diario.ts)
// en app_settings «informe_diario»; aquí se lee y se puede repetir con «Revisar ahora».
import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Inbox, Mail, MessageCircle, RefreshCw, Send } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { getSetting } from "@/lib/store";
import type { Informe } from "@/lib/server/diario";

const URGENCIA = { alta: ["Urgente", "chip chip-bad"], media: ["Esta semana", "chip"], baja: ["Cuando puedas", "chip"] } as const;
const dia = (f: string) => new Date(`${f}T12:00:00`).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });

export default function NovedadesPage() {
  const { session } = useAuth();
  const [dias, setDias] = useState<Informe[] | null>(null);
  const [sel, setSel] = useState("");
  const [revisando, setRevisando] = useState(false);
  const [error, setError] = useState("");

  const cargar = async () => setDias((await getSetting<{ dias?: Informe[] }>("informe_diario", {})).dias || []);
  useEffect(() => { if (session) cargar(); }, [session?.access_token]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function revisar() {
    setRevisando(true); setError("");
    try {
      const r = await fetch("/api/leads/accion", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session?.access_token}` }, body: JSON.stringify({ accion: "revisar" }) });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error);
      setSel(""); await cargar();
    } catch (e: any) { setError(`No se ha podido revisar: ${e?.message || "sin conexión"}`); }
    setRevisando(false);
  }

  const d = dias?.find((x) => x.fecha === sel) || dias?.[0];
  return (
    <div className="page-wrapper">
      <div className="page-header">
        <div>
          <div className="eyebrow">{d ? `Revisado a las ${hora(d.at)}` : "Comercial"}</div>
          <h2 className="page-title">Novedades</h2>
          <p className="page-subtitle">{d ? dia(d.fecha).replace(/^./, (c) => c.toUpperCase()) : "Cada mañana a las 08:30: el correo revisado y el estado de todo."}</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {!!dias && dias.length > 1 && (
            <select aria-label="Día" value={d?.fecha} onChange={(e) => setSel(e.target.value)} style={{ width: "auto" }}>
              {dias.map((x) => <option key={x.fecha} value={x.fecha}>{dia(x.fecha)}</option>)}
            </select>
          )}
          <button className="btn-secondary" onClick={revisar} disabled={revisando}><RefreshCw style={{ width: 16, height: 16 }} /> {revisando ? "Revisando…" : "Revisar ahora"}</button>
        </div>
      </div>

      {error && <div className="card" style={{ marginBottom: "1.25rem" }}><p className="text-sm" style={{ margin: 0, color: "var(--bad)" }}>{error}</p></div>}
      {!dias && <div className="mx-skeleton" style={{ height: 220, borderRadius: 18 }} />}
      {dias && !d && <div className="card"><p className="text-sm" style={{ margin: 0 }}>Aún no hay ninguna revisión. Pulsa «Revisar ahora» para hacer la primera.</p></div>}

      {d && (
        <>
          <div className="card" style={{ marginBottom: "1.25rem" }}><p style={{ margin: 0, fontSize: "1.0625rem", lineHeight: 1.55 }}>{d.resumen}</p></div>

          <div className="mx-stats">
            <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Emails enviados</span><span className="mx-ico"><Send /></span></div><div className="mx-stat-value">{d.cifras.enviados}</div><div className="mx-stat-sub">desde la revisión anterior · {d.cifras.seguimientos} seguimientos</div></div>
            <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Empresas que contestan</span><span className="mx-ico ok"><MessageCircle /></span></div><div className="mx-stat-value">{d.cifras.respuestas}</div><div className="mx-stat-sub">{d.cifras.conversaciones} conversaciones abiertas</div></div>
            <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Listos para salir</span><span className="mx-ico ink"><Mail /></span></div><div className="mx-stat-value">{d.cifras.listos}</div><div className="mx-stat-sub">{d.cifras.porEvaluar} empresas por evaluar</div></div>
            <div className="mx-stat"><div className="mx-stat-top"><span className="mx-stat-label">Correos recibidos</span><span className="mx-ico"><Inbox /></span></div><div className="mx-stat-value">{d.correo.total}</div><div className="mx-stat-sub">{Object.entries(d.correo.etiquetas).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${n} ${k}`).join(" · ")}</div></div>
          </div>

          <div className="grid-2-1">
            <div className="card">
              <h3 className="section-title">Te toca a ti</h3>
              {d.pendientes.length === 0 ? <p className="text-sm" style={{ color: "var(--text-muted)", display: "flex", gap: 8, alignItems: "center" }}><Check style={{ width: 16, height: 16 }} /> Nada pendiente.</p> : (
                <div className="lc-list">
                  {[...d.pendientes].sort((a, b) => Object.keys(URGENCIA).indexOf(a.urgencia) - Object.keys(URGENCIA).indexOf(b.urgencia)).map((p, i) => (
                    <div key={i} className="lc-item" style={{ display: "flex", gap: 12, alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap" }}>
                      <p className="text-sm" style={{ margin: 0, flex: "1 1 240px", lineHeight: 1.5 }}>{p.que}</p>
                      <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <span className={URGENCIA[p.urgencia][1]}>{URGENCIA[p.urgencia][0]}</span>
                        {p.hilo && <a className="btn-ghost lc-btn" href={`https://mail.google.com/mail/?authuser=aldiasoftware@gmail.com#all/${p.hilo}`} target="_blank" rel="noreferrer"><Mail /> Abrir correo</a>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <h3 className="section-title" style={{ marginTop: "1.5rem" }}>Qué ha pasado</h3>
              {d.novedades.length === 0 ? <p className="text-sm" style={{ color: "var(--text-muted)" }}>Sin novedades desde la revisión anterior.</p>
                : <ul className="text-sm" style={{ margin: "0.75rem 0 0", paddingLeft: "1.125rem", display: "grid", gap: 8, lineHeight: 1.5 }}>{d.novedades.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            </div>
            <div className="card">
              <h3 className="section-title">Esperando respuesta</h3>
              {d.esperando.length === 0 ? <p className="text-sm" style={{ color: "var(--text-muted)" }}>Nadie nos debe respuesta.</p> : (
                <div className="lc-list">{d.esperando.map((p, i) => <div key={i} className="lc-item"><div className="lc-top"><b>{p.quien}</b></div><p className="text-sm" style={{ margin: "4px 0 0", lineHeight: 1.5 }}>{p.que}</p></div>)}</div>
              )}
              {d.sistema.length > 0 && <>
                <h3 className="section-title" style={{ marginTop: "1.5rem" }}>Actualizado solo</h3>
                <ul className="text-sm" style={{ margin: "0.75rem 0 0", paddingLeft: "1.125rem", display: "grid", gap: 6, lineHeight: 1.5 }}>{d.sistema.map((n, i) => <li key={i}>{n}</li>)}</ul>
              </>}
              <Link href="/leads" className="btn-ghost lc-btn" style={{ marginTop: "1rem" }}>Ver los leads</Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
