"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, X, Send, RefreshCw, Trash2, Search, Sparkles, Mail, Phone, Globe, Linkedin, MessageCircle, Flame, Target, Inbox, CalendarCheck, Trophy, Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/AuthContext";
import Portal from "@/components/Portal";
import LeadsEnVivo from "@/components/LeadsEnVivo";
import { SENALES } from "@/lib/radar";

// ALDIA LEADS (09-12-2026): lo que encuentra y escribe el motor (functions/api/leads/*). Aquí se ve el embudo, la ficha de
// cada empresa con su nota y sus pruebas, y la conversación; lo mismo que se aprueba en Telegram se puede aprobar aquí.
type Senal = { senal: string; prueba: string };
type Lead = {
  id: string; created_at: string; updated_at: string; fuente: string; empresa: string; sector: string | null; tipo: string | null; ciudad: string | null;
  web: string | null; telefono: string | null; whatsapp: string | null; email: string | null; emails: string[]; linkedin_url: string | null;
  contacto_nombre: string | null; rating: number | null; resenas: number | null; nota: number | null; motivo: string | null; senales: Senal[];
  servicio: string | null; gancho: string | null; valor_estimado: number | null; etapa: string; proxima_accion: string | null; proxima_fecha: string | null;
  ultimo_envio: string | null; seguimientos: number; notas: string | null; auditoria: any;
};
type Mensaje = { id: string; created_at: string; lead_id: string; canal: string; direccion: string; tipo: string | null; asunto: string | null; cuerpo: string; estado: string; clasificacion: string | null; enviado_at: string | null };
type Busqueda = { id: string; sector: string; consulta: string; zona: string; prioridad: number; estado: string; encontrados: number; cualificados: number };

const COLUMNAS = [
  { id: "aprobar", label: "Listos para salir", etapas: ["pendiente", "cualificado"], color: "#00C46A" },
  { id: "contactado", label: "Contactados", etapas: ["contactado"], color: "#6B7280" },
  { id: "respondio", label: "Han respondido", etapas: ["respondio"], color: "#F59E0B" },
  { id: "reunion", label: "Reunión", etapas: ["reunion"], color: "#3B82F6" },
  { id: "propuesta", label: "Propuesta", etapas: ["propuesta"], color: "#8B5CF6" },
  { id: "ganado", label: "Ganados", etapas: ["ganado"], color: "#111" },
];
const ETAPAS = ["encontrado", "cualificado", "pendiente", "contactado", "respondio", "reunion", "propuesta", "ganado", "perdido", "baja", "descartado"];
const SERVICIO: Record<string, string> = { automatizacion: "Automatización", agentes: "Agentes y chatbots", apps: "App a medida", webs: "Web", saas: "SaaS" };
const euros = (n: number | null) => (n ? `${Math.round(n).toLocaleString("es-ES")} €` : "");
const fecha = (s: string | null) => (s ? new Date(s).toLocaleDateString("es-ES", { day: "numeric", month: "short" }) : "");
const colorNota = (n: number | null) => (n == null ? "var(--text-muted)" : n >= 80 ? "var(--ok)" : n >= 70 ? "#B7791F" : "var(--text-muted)");

export default function LeadsPage() {
  const { session } = useAuth();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [busquedas, setBusquedas] = useState<Busqueda[]>([]);
  const [sinTablas, setSinTablas] = useState(false);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [vista, setVista] = useState<"vivo" | "embudo" | "revisar" | "busquedas">("vivo");
  const [anadir, setAnadir] = useState(false);

  async function load() {
    const [l, b] = await Promise.all([
      supabase.from("leads").select("*").order("nota", { ascending: false, nullsFirst: false }).limit(2000),
      supabase.from("lead_busquedas").select("*").order("prioridad").order("created_at"),
    ]);
    if (l.error && /42P01|PGRST205|does not exist|could not find/i.test(`${l.error.code} ${l.error.message}`)) { setSinTablas(true); return; }
    setLeads((l.data as Lead[]) || []); setBusquedas((b.data as Busqueda[]) || []);
  }
  useEffect(() => {
    load();
    const id = new URLSearchParams(window.location.search).get("id");
    if (id) setAbierto(id);
  }, []);

  const n = (etapas: string[]) => leads.filter((l) => etapas.includes(l.etapa)).length;
  const analizadas = leads.filter((l) => l.nota != null).length;
  const contactados = n(["contactado", "respondio", "reunion", "propuesta", "ganado", "perdido"]);
  const respondieron = n(["respondio", "reunion", "propuesta", "ganado"]);
  const enJuego = leads.filter((l) => ["respondio", "reunion", "propuesta"].includes(l.etapa)).reduce((s, l) => s + (l.valor_estimado || 0), 0);

  if (sinTablas) return (
    <div className="page-wrapper"><div className="page-header"><div><div className="eyebrow">Comercial</div><h2 className="page-title">Leads</h2></div></div>
      <div className="banner"><Inbox /><div><b>Faltan las tablas.</b> Ejecuta <code>leads_setup.sql</code> en Supabase y después <code>seguridad_rls.sql</code>.</div></div></div>
  );

  return (
    <div className="page-wrapper" style={{ maxWidth: 1600 }}>
      <div className="page-header">
        <div>
          <div className="eyebrow">Comercial · buscar y cerrar</div>
          <h2 className="page-title">Leads</h2>
          <p className="page-subtitle">Cada noche buscamos empresas en Google Maps, leemos su web y sus reseñas y les damos una nota de 0 a 100. Las de 70 o más reciben un email que sale solo; el radar pone primero a las que muestran ahora el problema que resolvemos.</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn-secondary" onClick={load}><RefreshCw style={{ width: 16, height: 16 }} /> Actualizar</button>
          <button className="btn-primary" onClick={() => setAnadir(true)}><Plus style={{ width: 17, height: 17 }} /> Añadir empresa</button>
        </div>
      </div>

      {vista !== "vivo" && <div className="grid-4" style={{ marginBottom: "1.25rem" }}>
        <div className="card kpi"><div className="kpi-label">Analizadas <Search /></div><div className="kpi-value">{analizadas}</div><div className="kpi-sub">{n(["cualificado", "pendiente", "contactado", "respondio", "reunion", "propuesta", "ganado", "perdido", "baja"])} con nota ≥ 70</div></div>
        <div className="card kpi"><div className="kpi-label">Contactadas <Mail /></div><div className="kpi-value">{contactados}</div><div className="kpi-sub">{n(["pendiente", "cualificado"])} preparadas para salir</div></div>
        <div className="card kpi"><div className="kpi-label">Respuestas <Flame /></div><div className="kpi-value">{contactados ? `${Math.round((respondieron / contactados) * 100)}%` : "—"}</div><div className="kpi-sub">{respondieron} han contestado</div></div>
        <div className="card kpi"><div className="kpi-label">En juego <Trophy /></div><div className="kpi-value">{euros(enJuego) || "—"}</div><div className="kpi-sub">{n(["reunion"])} reuniones · {n(["ganado"])} ganados</div></div>
      </div>}

      <div style={{ display: "flex", gap: 6, marginBottom: "1rem", flexWrap: "wrap" }}>
        {([["vivo", "En vivo"], ["embudo", "Embudo"], ["revisar", `Descartadas (${n(["descartado", "perdido", "baja"])})`], ["busquedas", `Búsquedas (${busquedas.filter((b) => b.estado !== "hecho").length} pendientes)`]] as const).map(([id, label]) => (
          <button key={id} className={vista === id ? "btn-primary" : "btn-secondary"} style={{ height: 34 }} onClick={() => setVista(id)}>{label}</button>
        ))}
      </div>

      {vista === "vivo" && <LeadsEnVivo token={session?.access_token || ""} abrir={setAbierto} />}

      {vista === "embudo" && (
        <div className="pipe">
          {COLUMNAS.map((c) => {
            const col = leads.filter((l) => c.etapas.includes(l.etapa));
            return (
              <div key={c.id} className="pipe-col">
                <div className="column-header" style={{ margin: "0.125rem 0.25rem 0.375rem" }}><span className="st-dot" style={{ textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 600 }}><i style={{ background: c.color }} />{c.label}</span><span className="count-badge">{col.length}</span></div>
                {col.map((l) => <Tarjeta key={l.id} l={l} color={c.color} onClick={() => setAbierto(l.id)} />)}
                {!col.length && <div className="text-xs text-muted" style={{ padding: "0.5rem 0.25rem" }}>{c.id === "aprobar" ? "Esta noche llegan más." : "—"}</div>}
              </div>
            );
          })}
        </div>
      )}

      {vista === "revisar" && (
        <div className="card" style={{ padding: 0 }}>
          <p className="text-sm text-secondary" style={{ padding: "0.875rem 1rem 0" }}>Revisad de vez en cuando si alguna merecía la pena: si la nota se equivoca, abrid la ficha y movedla a «Cualificado» para escribirle.</p>
          <div className="lc-list" style={{ padding: "0 1rem 1rem" }}>
            {leads.filter((l) => ["descartado", "perdido", "baja"].includes(l.etapa)).slice(0, 300).map((l) => (
              <button key={l.id} className="lc-item" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => setAbierto(l.id)}>
                <div className="lc-top"><b>{l.empresa} <span style={{ color: colorNota(l.nota), fontWeight: 700 }}>{l.nota ?? "—"}</span></b><span>{l.etapa} · {[l.tipo, l.ciudad].filter(Boolean).join(" · ")}</span></div>
                {l.motivo && <p className="lc-quote">{l.motivo}</p>}
              </button>
            ))}
          </div>
        </div>
      )}

      {vista === "busquedas" && <Busquedas lista={busquedas} recargar={load} />}

      {abierto && <Ficha id={abierto} token={session?.access_token || ""} cerrar={() => { setAbierto(null); history.replaceState(null, "", "/leads"); }} recargar={load} />}
      {anadir && <Anadir token={session?.access_token || ""} cerrar={() => setAnadir(false)} abrir={(id) => { setAnadir(false); load(); setAbierto(id); }} />}
    </div>
  );
}

function Tarjeta({ l, color, onClick }: { l: Lead; color: string; onClick: () => void }) {
  return (
    <button className="post-card" style={{ borderLeftColor: color, padding: "0.75rem" }} onClick={onClick}>
      <div className="pc-top"><span>{l.tipo || l.sector}</span><span style={{ color: colorNota(l.nota), fontWeight: 700 }}>{l.nota ?? "—"}</span></div>
      <div className="pc-title" style={{ fontSize: "0.9375rem" }}>{l.empresa}</div>
      {l.gancho && <div className="text-xs text-secondary" style={{ marginTop: 4, lineHeight: 1.4 }}>{l.gancho}</div>}
      <div className="flex justify-between items-center" style={{ marginTop: 8, gap: 6 }}>
        <span className="text-xs text-muted">{l.ciudad}{l.ultimo_envio ? ` · ${fecha(l.ultimo_envio)}` : ""}</span>
        <b className="text-sm">{euros(l.valor_estimado)}</b>
      </div>
      {l.proxima_accion && <div className="text-xs text-muted" style={{ marginTop: 6 }}>→ {l.proxima_accion}</div>}
    </button>
  );
}

async function accion(token: string, body: Record<string, unknown>) {
  const r = await fetch("/api/leads/accion", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ ok: false, error: "Sin servidor (prueba en aldiasmart.pages.dev)" }));
  if (!j.ok) throw new Error(j.error || "Error");
  return j;
}

function Ficha({ id, token, cerrar, recargar }: { id: string; token: string; cerrar: () => void; recargar: () => void }) {
  const [l, setL] = useState<Lead | null>(null);
  const [msgs, setMsgs] = useState<Mensaje[]>([]);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function load() {
    const [a, b] = await Promise.all([supabase.from("leads").select("*").eq("id", id).single(), supabase.from("lead_mensajes").select("*").eq("lead_id", id).order("created_at")]);
    setL(a.data as Lead); setMsgs((b.data as Mensaje[]) || []);
  }
  useEffect(() => { load(); }, [id]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function hacer(key: string, body: Record<string, unknown>) {
    setOcupado(key); setError("");
    try { await accion(token, body); await load(); recargar(); } catch (e: any) { setError(e.message); } finally { setOcupado(null); }
  }
  async function guardarLead(cambios: Partial<Lead>) {
    setL((x) => (x ? { ...x, ...cambios } : x));
    await supabase.from("leads").update(cambios).eq("id", id); recargar();
  }
  if (!l) return null;
  const borradores = msgs.filter((m) => m.estado === "borrador");
  const hilo = msgs.filter((m) => m.estado === "enviado" || m.estado === "recibido");

  return (
    <Portal>
      <div className="dialog-overlay" onClick={cerrar}>
        <div className="dialog" style={{ maxWidth: 860 }} onClick={(e) => e.stopPropagation()}>
          <div className="dialog-head">
            <div>
              <div className="eyebrow">{[l.tipo, l.ciudad, SERVICIO[l.servicio || ""]].filter(Boolean).join(" · ")}</div>
              <h3 style={{ fontSize: "1.375rem", fontWeight: 500, letterSpacing: "-0.03em" }}>{l.empresa} <span style={{ color: colorNota(l.nota), fontWeight: 700 }}>{l.nota ?? "—"}/100</span></h3>
            </div>
            <button type="button" className="icon-btn" onClick={cerrar} aria-label="Cerrar"><X /></button>
          </div>
          <div className="dialog-body">
            {l.motivo && <p style={{ fontSize: "0.9375rem", lineHeight: 1.55, marginBottom: 12 }}>{l.motivo}</p>}
            <div className="lc-actions" style={{ marginTop: 0, marginBottom: 14 }}>
              {l.web && <a className="btn-secondary lc-btn" href={l.web} target="_blank" rel="noreferrer"><Globe /> Web</a>}
              {l.email && <span className="chip"><Mail style={{ width: 12, height: 12 }} /> {l.email}</span>}
              {l.telefono && <a className="chip" href={`tel:${l.telefono}`}><Phone style={{ width: 12, height: 12 }} /> {l.telefono}</a>}
              {l.whatsapp && <a className="chip chip-ok" href={`https://wa.me/${l.whatsapp.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"><MessageCircle style={{ width: 12, height: 12 }} /> WhatsApp</a>}
              <a className="chip" href={l.linkedin_url || `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(l.empresa)}`} target="_blank" rel="noreferrer"><Linkedin style={{ width: 12, height: 12 }} /> LinkedIn</a>
              {l.rating && <span className="chip">{l.rating}★ · {l.resenas} reseñas</span>}
              {l.valor_estimado ? <span className="chip">≈ {euros(l.valor_estimado)}</span> : null}
            </div>

            {l.auditoria?.radar && (
              <div className="field"><div className="field-top"><span>Señal del radar: {SENALES[l.auditoria.radar.tipo as keyof typeof SENALES]}</span></div>
                <b className="text-sm">{l.auditoria.radar.resumen}</b><div className="text-xs text-secondary" style={{ fontStyle: "italic" }}>«{l.auditoria.radar.prueba}»</div>
                {l.auditoria.radar.tipo === "quejas" && <div className="text-xs text-muted" style={{ marginTop: 4 }}>Solo para vosotros: en el email no se menciona.</div>}
              </div>
            )}

            {!!l.senales?.length && (
              <div className="field"><div className="field-top"><span>Por qué nos interesa</span></div>
                {l.senales.map((s, i) => <div key={i} style={{ marginBottom: 8 }}><b className="text-sm">{s.senal}</b><div className="text-xs text-secondary" style={{ fontStyle: "italic" }}>«{s.prueba}»</div></div>)}
              </div>
            )}

            {l.auditoria?.calidad && (
              <div className="field"><div className="field-top"><span>Calidad del email: {String(l.auditoria.calidad.nota).replace(".", ",")} sobre 10</span></div>
                <div className="text-xs text-secondary">Personal {l.auditoria.calidad.personal} · Valor {l.auditoria.calidad.valor} · Ganas de contestar {l.auditoria.calidad.respuesta} · Natural {l.auditoria.calidad.natural}</div>
              </div>
            )}

            {!!l.auditoria?.ficha?.hechos?.length && (
              <div className="field"><div className="field-top"><span>Lo que sabemos de su negocio</span></div>
                {l.auditoria.ficha.hechos.map((h: { dato: string; cita: string }, i: number) => <div key={i} style={{ marginBottom: 8 }}><b className="text-sm">{h.dato}</b><div className="text-xs text-secondary" style={{ fontStyle: "italic" }}>«{h.cita}»</div></div>)}
              </div>
            )}

            {borradores.map((m) => <Borrador key={m.id} m={m} ocupado={ocupado} hacer={hacer} />)}

            {!!hilo.length && (
              <div className="field"><div className="field-top"><span>Conversación</span></div>
                {hilo.map((m) => (
                  <div key={m.id} style={{ margin: "8px 0", padding: "10px 12px", borderRadius: 12, background: m.direccion === "entrante" ? "var(--brand-soft)" : "var(--bg-secondary)", marginLeft: m.direccion === "entrante" ? 0 : 40, marginRight: m.direccion === "entrante" ? 40 : 0 }}>
                    <div className="text-xs text-muted" style={{ marginBottom: 4 }}>{m.direccion === "entrante" ? "Ellos" : "Nosotros"} · {m.canal} · {fecha(m.enviado_at || m.created_at)}{m.clasificacion ? ` · ${m.clasificacion}` : ""}</div>
                    <div className="field-desc" style={{ maxHeight: "none" }}>{m.cuerpo}</div>
                  </div>
                ))}
              </div>
            )}

            <div className="field">
              <div className="flex gap-4">
                <div className="form-group flex-1"><label>Etapa</label>
                  <select value={l.etapa} onChange={(e) => guardarLead({ etapa: e.target.value })}>{ETAPAS.map((e) => <option key={e} value={e}>{e}</option>)}</select></div>
                <div className="form-group flex-1"><label>Próximo paso</label><input value={l.proxima_accion || ""} onChange={(e) => setL({ ...l, proxima_accion: e.target.value })} onBlur={(e) => guardarLead({ proxima_accion: e.target.value })} /></div>
                <div className="form-group" style={{ width: 160 }}><label>Fecha</label><input type="date" value={l.proxima_fecha || ""} onChange={(e) => guardarLead({ proxima_fecha: e.target.value || null })} /></div>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}><label>Notas</label><textarea rows={3} value={l.notas || ""} onChange={(e) => setL({ ...l, notas: e.target.value })} onBlur={(e) => guardarLead({ notas: e.target.value })} /></div>
            </div>
            {error && <div className="banner" style={{ marginTop: 12 }}><X /><div>{error}</div></div>}
          </div>
        </div>
      </div>
    </Portal>
  );
}

function Borrador({ m, ocupado, hacer }: { m: Mensaje; ocupado: string | null; hacer: (k: string, b: Record<string, unknown>) => Promise<void> }) {
  const [asunto, setAsunto] = useState(m.asunto || "");
  const [cuerpo, setCuerpo] = useState(m.cuerpo);
  const [indicacion, setIndicacion] = useState("");
  const cambiado = cuerpo !== m.cuerpo || asunto !== (m.asunto || "");
  const titulo = m.canal === "linkedin" ? "Nota de LinkedIn (se envía a mano)" : m.tipo === "primero" ? "Primer email · borrador" : m.tipo === "respuesta" ? "Nuestra respuesta · borrador" : `Seguimiento ${m.tipo?.slice(-1)} · borrador`;
  const spin = (k: string) => (ocupado === k ? <Loader2 className="creando-spin" style={{ width: 14, height: 14 }} /> : null);
  return (
    <div className="field" style={{ background: "#F6FFFA", borderRadius: 14, padding: 12, border: "1px solid #CFF5E1" }}>
      <div className="field-top"><span>{titulo}</span></div>
      {m.canal === "email" && m.tipo === "primero" && <input value={asunto} onChange={(e) => setAsunto(e.target.value)} style={{ marginBottom: 8, fontWeight: 600 }} />}
      <textarea rows={Math.min(14, cuerpo.split("\n").length + 2)} value={cuerpo} onChange={(e) => setCuerpo(e.target.value)} style={{ width: "100%", lineHeight: 1.55 }} />
      <div className="lc-actions">
        {cambiado && <button className="btn-secondary lc-btn" disabled={!!ocupado} onClick={() => hacer(`g${m.id}`, { accion: "guardar", mensaje: m.id, asunto, cuerpo })}>{spin(`g${m.id}`)} Guardar cambios</button>}
        <button className="btn-primary lc-btn" disabled={!!ocupado || cambiado} title={cambiado ? "Guarda antes los cambios" : ""} onClick={() => hacer(`e${m.id}`, { accion: "enviar", mensaje: m.id })}>{spin(`e${m.id}`) || <Send />} {m.canal === "email" ? "Enviar" : "Marcar como enviado"}</button>
        <input placeholder="Indicación: más corto, menciona…" value={indicacion} onChange={(e) => setIndicacion(e.target.value)} style={{ height: 30, flex: 1, minWidth: 160, fontSize: 12 }} />
        <button className="btn-secondary lc-btn" disabled={!!ocupado} onClick={() => hacer(`o${m.id}`, { accion: "otra", mensaje: m.id, indicacion })}>{spin(`o${m.id}`) || <Sparkles />} Otra versión</button>
        <button className="btn-ghost lc-btn" disabled={!!ocupado} onClick={() => hacer(`d${m.id}`, { accion: "descartar", mensaje: m.id })}><Trash2 /> Descartar</button>
      </div>
    </div>
  );
}

function Anadir({ token, cerrar, abrir }: { token: string; cerrar: () => void; abrir: (id: string) => void }) {
  const [web, setWeb] = useState(""); const [sector, setSector] = useState("turismo"); const [ciudad, setCiudad] = useState("");
  const [estado, setEstado] = useState(""); const [ocupado, setOcupado] = useState(false);
  async function go(e: React.FormEvent) {
    e.preventDefault(); setOcupado(true); setEstado("Leyendo su web y evaluando (≈ 30 s)…");
    try { const j = await accion(token, { accion: "anadir", web, sector, ciudad }); abrir(j.id); } catch (err: any) { setEstado(err.message); setOcupado(false); }
  }
  return (
    <Portal>
      <div className="dialog-overlay" onClick={cerrar}>
        <form className="dialog" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={go}>
          <div className="dialog-head"><div><div className="eyebrow">Una empresa que ya conocéis</div><h3 style={{ fontSize: "1.25rem", fontWeight: 500 }}>Añadir empresa</h3></div><button type="button" className="icon-btn" onClick={cerrar}><X /></button></div>
          <div className="dialog-body">
            <div className="form-group"><label>Web</label><input autoFocus required value={web} onChange={(e) => setWeb(e.target.value)} placeholder="empresa.com" /></div>
            <div className="flex gap-4">
              <div className="form-group flex-1"><label>Sector</label><select value={sector} onChange={(e) => setSector(e.target.value)}><option value="turismo">Turismo y actividades</option><option value="citas">Negocio con citas</option><option value="servicios">Pymes de servicios</option><option value="otro">Otro</option></select></div>
              <div className="form-group flex-1"><label>Ciudad</label><input value={ciudad} onChange={(e) => setCiudad(e.target.value)} /></div>
            </div>
            {estado && <p className="text-sm text-secondary">{estado}</p>}
          </div>
          <div className="dialog-foot"><span /><button className="btn-primary" disabled={ocupado}>{ocupado ? <Loader2 className="creando-spin" style={{ width: 14, height: 14 }} /> : <Sparkles style={{ width: 16, height: 16 }} />} Evaluar y redactar</button></div>
        </form>
      </div>
    </Portal>
  );
}

function Busquedas({ lista, recargar }: { lista: Busqueda[]; recargar: () => void }) {
  const [nueva, setNueva] = useState({ sector: "turismo", consulta: "", zona: "", prioridad: 3 });
  const porSector = useMemo(() => lista.reduce<Record<string, Busqueda[]>>((acc, b) => ((acc[b.sector] ||= []).push(b), acc), {}), [lista]);
  async function add(e: React.FormEvent) {
    e.preventDefault(); if (!nueva.consulta || !nueva.zona) return;
    await supabase.from("lead_busquedas").insert(nueva); setNueva({ ...nueva, consulta: "" }); recargar();
  }
  async function cambiar(b: Busqueda, estado: string) { await supabase.from("lead_busquedas").update({ estado }).eq("id", b.id); recargar(); }
  return (
    <div className="card">
      <p className="text-sm text-secondary" style={{ marginBottom: 12 }}>Lo que el buscador recorre, en orden de prioridad (1 = primero). Cada búsqueda trae hasta 60 empresas de Google Maps; las repetidas se saltan solas.</p>
      <form onSubmit={add} className="flex gap-4" style={{ alignItems: "flex-end", marginBottom: 16, flexWrap: "wrap" }}>
        <div className="form-group" style={{ marginBottom: 0 }}><label>Sector</label><select value={nueva.sector} onChange={(e) => setNueva({ ...nueva, sector: e.target.value })}><option value="turismo">turismo</option><option value="citas">citas</option><option value="servicios">servicios</option></select></div>
        <div className="form-group flex-1" style={{ marginBottom: 0 }}><label>Qué buscar en Google Maps</label><input value={nueva.consulta} onChange={(e) => setNueva({ ...nueva, consulta: e.target.value })} placeholder="clínica de fisioterapia" /></div>
        <div className="form-group" style={{ marginBottom: 0 }}><label>Dónde</label><input value={nueva.zona} onChange={(e) => setNueva({ ...nueva, zona: e.target.value })} placeholder="Valencia" /></div>
        <div className="form-group" style={{ width: 90, marginBottom: 0 }}><label>Prioridad</label><input type="number" min={1} max={9} value={nueva.prioridad} onChange={(e) => setNueva({ ...nueva, prioridad: Number(e.target.value) })} /></div>
        <button className="btn-primary"><Plus style={{ width: 16, height: 16 }} /> Añadir</button>
      </form>
      {Object.entries(porSector).map(([sector, bs]) => (
        <div key={sector} style={{ marginBottom: 14 }}>
          <div className="eyebrow">{sector}</div>
          <div className="lc-list" style={{ marginTop: 4 }}>
            {bs.map((b) => (
              <div key={b.id} className="lc-item" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, opacity: b.estado === "hecho" ? 0.55 : 1 }}>
                <div className="text-sm"><b>{b.consulta}</b> · {b.zona} <span className="text-xs text-muted">· prioridad {b.prioridad}</span></div>
                <div className="flex items-center" style={{ gap: 8 }}>
                  <span className="text-xs text-muted">{b.encontrados} encontradas · {b.cualificados} buenas</span>
                  <span className={`chip ${b.estado === "hecho" ? "chip-ok" : ""}`}>{b.estado}</span>
                  {b.estado !== "hecho" && <button className="btn-ghost lc-btn" onClick={() => cambiar(b, b.estado === "pausada" ? "pendiente" : "pausada")}>{b.estado === "pausada" ? "Reanudar" : "Pausar"}</button>}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {!lista.length && <p className="text-sm text-muted">Sin búsquedas todavía.</p>}
      <p className="text-xs text-muted" style={{ marginTop: 8 }}><Target style={{ width: 12, height: 12, display: "inline" }} /> <CalendarCheck style={{ width: 12, height: 12, display: "inline" }} /> El motor evalúa 3 empresas cada 10 minutos por la noche y por la mañana os reparte hasta 15 borradores.</p>
    </div>
  );
}
