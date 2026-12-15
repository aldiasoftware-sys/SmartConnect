"use client";

// Clases en directo (masterclass y las que vengan): inscritos, de dónde vienen, qué quieren crear y los datos de cada clase.
// Las inscripciones llegan desde aldiaproject.es/masterclass por /api/contacto a contact_messages (también salen en «Mensajes web»):
// el mensaje empieza por «🎓 Inscripción a la masterclass en directo (<edición>)» y trae «Quiere crear:» y «Viene de:».
// Los datos de cada clase (fecha, enlace del directo, plazas) se guardan en app_settings «directos».
import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Check, Copy, Download, ExternalLink, Link2, Mail, Pencil, Plus, Radio, Search, Sparkles, Target, TrendingUp, Users, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { getSetting, setSetting } from "@/lib/store";
import { AreaChart, CountUp } from "@/components/charts";

type Clase = { titulo: string; fecha: string | null; enlace: string; web: string; plazas: number; discord?: string };
type Clases = Record<string, Clase>;
type Inscrito = { id: string; created_at: string; nombre: string; email: string; edicion: string; interes: string; fuente: string; pagina: string; estado: string };

const KEY = "directos";
const WEB = "https://aldiaproject.es/masterclass";
const BASE: Clases = {
  "masterclass-1": { titulo: "Así hacemos vídeos con IA que enganchan", fecha: null, enlace: "", web: WEB, plazas: 100,
    discord: "https://discord.com/channels/1568717330437902386/1568722164633313360/1582446153386164375" },
};
const REDES = [
  { id: "discord", label: "Discord" }, { id: "tiktok", label: "TikTok" }, { id: "instagram", label: "Instagram" }, { id: "youtube", label: "YouTube" },
  { id: "linkedin", label: "LinkedIn" }, { id: "newsletter", label: "Newsletter" }, { id: "whatsapp", label: "WhatsApp" },
];
const COLORES = ["#1e3a8a", "#5B8CFF", "#8b5cf6", "#0bb07b", "#f59e0b", "#e5484d", "#14b8a6", "#64748b"];

const fmt = (n: number) => n.toLocaleString("es-ES");
const dia = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
const corto = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-ES", { day: "numeric", month: "short" });
const cuando = (iso: string) => new Date(iso).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });
const fuenteBonita = (f: string) => {
  const x = f.toLowerCase();
  const r = REDES.find((r) => x.includes(r.id) || (r.id === "linkedin" && x.includes("lnkd")) || (r.id === "youtube" && x.includes("youtu")));
  return r ? r.label : x === "web" || x.includes("aldiaproject") ? "Web (directo)" : x.includes("google") ? "Google" : f || "Web (directo)";
};

/** «🎓 Inscripción a la masterclass en directo (masterclass-1)\nQuiere crear: …\nViene de: tiktok · página /masterclass» */
function parse(m: { id: string; created_at: string; nombre_cliente: string; correo_cliente: string; mensaje_cliente: string; estado: string }): Inscrito | null {
  const t = m.mensaje_cliente || "";
  if (!/inscripci[oó]n a la masterclass/i.test(t)) return null;
  const ed = t.match(/\(([\w-]+)\)/)?.[1] || "masterclass-1";
  const interes = t.match(/Quiere crear:\s*(.+)/)?.[1]?.trim() || "—";
  const viene = t.match(/Viene de:\s*([^\n·]+)(?:·\s*página\s*(\S+))?/);
  return { id: m.id, created_at: m.created_at, nombre: m.nombre_cliente, email: m.correo_cliente, edicion: ed, interes: interes === "—" ? "Sin decir" : interes,
    fuente: fuenteBonita((viene?.[1] || "web").trim()), pagina: viene?.[2] || "", estado: m.estado };
}

function Cuenta({ fecha }: { fecha: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const t = new Date(fecha).getTime() - now;
  if (t <= -3 * 3600e3) return <span className="dx-cd done">Ya se emitió</span>;
  if (t <= 0) return <span className="dx-cd live"><i /> En directo ahora</span>;
  const s = Math.floor(t / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return <span className="dx-cd">{d > 0 ? `Faltan ${d} d ${h} h ${p(m)} min` : `Faltan ${p(h)}:${p(m)}:${p(x)}`}</span>;
}

/** reparto (fuentes / intereses) en barras horizontales */
function Reparto({ datos }: { datos: [string, number][] }) {
  const max = Math.max(1, ...datos.map(([, n]) => n)), tot = datos.reduce((a, [, n]) => a + n, 0);
  if (!datos.length) return <p className="text-sm text-secondary" style={{ padding: "1rem 0" }}>Aún sin inscritos.</p>;
  return (
    <div className="dx-bars">
      {datos.map(([k, n], i) => (
        <div key={k}>
          <span title={k}>{k}</span>
          <i><em style={{ width: `${(n / max) * 100}%`, background: COLORES[i % COLORES.length] }} /></i>
          <b>{n}</b><small>{Math.round((n / tot) * 100)} %</small>
        </div>
      ))}
    </div>
  );
}

export default function DirectosPage() {
  const [clases, setClases] = useState<Clases | null>(null);
  const [ed, setEd] = useState("masterclass-1");
  const [todos, setTodos] = useState<Inscrito[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<(Clase & { id: string; nuevo?: boolean }) | null>(null);
  const [copiado, setCopiado] = useState("");

  useEffect(() => { document.title = "Clases en directo · Aldia Smart Connect"; }, []);
  useEffect(() => { getSetting<Clases>(KEY, {}).then((c) => setClases({ ...BASE, ...c })).catch(() => setClases(BASE)); }, []);

  // inscritos: se releen cada minuto (llegan solos desde la web)
  useEffect(() => {
    const load = async () => {
      const { data, error } = await supabase.from("contact_messages").select("id,created_at,nombre_cliente,correo_cliente,mensaje_cliente,estado")
        .ilike("mensaje_cliente", "%inscripci%masterclass%").order("created_at", { ascending: false }).limit(2000);
      if (error) { setErr(error.message); return; }
      setErr(""); setTodos((data || []).map(parse).filter((x): x is Inscrito => !!x));
    };
    load(); const t = setInterval(load, 60000); return () => clearInterval(t);
  }, []);

  const C = clases?.[ed];
  const ins = useMemo(() => (todos || []).filter((i) => i.edicion === ed), [todos, ed]);
  const hoy = dia(new Date().toISOString());
  const hace = (n: number) => dia(new Date(Date.now() - n * 86400e3).toISOString());
  const n7 = ins.filter((i) => dia(i.created_at) > hace(7)).length, n7prev = ins.filter((i) => dia(i.created_at) > hace(14) && dia(i.created_at) <= hace(7)).length;
  const nHoy = ins.filter((i) => dia(i.created_at) === hoy).length;
  const cuenta = (k: "fuente" | "interes") => Object.entries(ins.reduce<Record<string, number>>((a, i) => ((a[i[k]] = (a[i[k]] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]);
  const fuentes = cuenta("fuente"), intereses = cuenta("interes");
  // inscritos acumulados por día, desde el primero hasta hoy
  const serie = useMemo(() => {
    if (!ins.length) return [] as { d: string; n: number; total: number }[];
    const por: Record<string, number> = {}; ins.forEach((i) => { const d = dia(i.created_at); por[d] = (por[d] || 0) + 1; });
    const out: { d: string; n: number; total: number }[] = []; let total = 0;
    for (let d = Object.keys(por).sort()[0]; d <= hoy; d = dia(new Date(new Date(`${d}T12:00:00`).getTime() + 86400e3).toISOString())) { total += por[d] || 0; out.push({ d, n: por[d] || 0, total }); }
    return out;
  }, [ins, hoy]);
  const lista = ins.filter((i) => !q || `${i.nombre} ${i.email} ${i.interes} ${i.fuente}`.toLowerCase().includes(q.toLowerCase()));
  const pct = C?.plazas ? (ins.length / C.plazas) * 100 : null;

  const copiar = async (txt: string, id: string) => { try { await navigator.clipboard.writeText(txt); setCopiado(id); setTimeout(() => setCopiado(""), 1800); } catch { /* sin portapapeles */ } };
  const csv = () => {
    const esc = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
    const filas = [["Nombre", "Email", "Quiere crear", "Viene de", "Fecha"], ...ins.map((i) => [i.nombre, i.email, i.interes, i.fuente, cuando(i.created_at)])];
    const url = URL.createObjectURL(new Blob(["﻿" + filas.map((f) => f.map(esc).join(";")).join("\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `inscritos-${ed}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const guardar = async () => {
    if (!edit || !clases) return;
    const { id, nuevo, ...c } = edit;
    const sig = { ...clases, [id]: { ...c, plazas: Number(c.plazas) || 0, fecha: c.fecha || null } };
    try { await setSetting(KEY, sig); setClases(sig); setEd(id); setEdit(null); } catch (e: any) { alert(`No se pudo guardar: ${e?.message || e}`); }
  };

  return (
    <div className="page-wrapper" style={{ maxWidth: 1400 }}>
      <div className="page-header">
        <div>
          <div className="eyebrow">Objetivo 1 · Comunidad · Captar</div>
          <h2 className="page-title">Clases en directo</h2>
          <p className="page-subtitle">Masterclass y directos de ALDIA: quién se apunta, desde qué red y qué quiere crear. Las inscripciones llegan solas desde la web.</p>
        </div>
        <div className="flex items-center" style={{ gap: 10, flexWrap: "wrap" }}>
          <button className="btn-ghost" style={{ width: "auto" }} onClick={() => setEdit({ id: `masterclass-${Object.keys(clases || {}).length + 1}`, titulo: "", fecha: null, enlace: "", web: WEB, plazas: 100, nuevo: true })}><Plus style={{ width: 16, height: 16 }} /> Nueva clase</button>
          <a className="btn-primary" style={{ textDecoration: "none" }} href={C?.web || WEB} target="_blank" rel="noreferrer"><ExternalLink style={{ width: 17, height: 17 }} /> Ver la web</a>
        </div>
      </div>

      {err && <div className="banner"><X /><div><b>No se pudieron leer los inscritos.</b> {err}</div></div>}

      {clases && Object.keys(clases).length > 1 && (
        <div className="seg" style={{ marginBottom: "1.25rem" }}>
          {Object.entries(clases).map(([id, c]) => <button key={id} className={ed === id ? "on" : ""} onClick={() => setEd(id)}>{c.titulo || id}</button>)}
        </div>
      )}

      {/* la clase */}
      {C && (
        <div className="dx-hero">
          <div className="dx-hero-l">
            <span className="dx-live"><Radio /> {id2label(ed)} · gratis · online</span>
            <h3>{C.titulo}</h3>
            <div className="dx-meta">
              <span className="cap"><CalendarClock /> {C.fecha ? new Date(C.fecha).toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }) : "Fecha por decidir"}</span>
              {C.fecha ? <Cuenta fecha={C.fecha} /> : <span className="dx-cd done">Ponle fecha para avisar a los inscritos</span>}
            </div>
            <div className="dx-actions">
              {C.enlace ? <a href={C.enlace} target="_blank" rel="noreferrer" className="dx-btn on"><Radio /> Enlace del directo</a> : <span className="dx-btn off"><Radio /> Sin enlace del directo</span>}
              {C.discord && <a href={C.discord} target="_blank" rel="noreferrer" className="dx-btn"><Sparkles /> Anuncio en Discord</a>}
              <button className="dx-btn" onClick={() => setEdit({ id: ed, ...C })}><Pencil /> Editar</button>
            </div>
          </div>
          <div className="dx-hero-r">
            <Plazas n={ins.length} pct={Math.min(100, pct ?? 0)} />
            <small>{C.plazas ? <>de <b>{fmt(C.plazas)}</b> plazas · {Math.round(pct || 0)} %</> : "inscritos"}</small>
          </div>
        </div>
      )}

      <div className="grid-4" style={{ marginBottom: "1.25rem" }}>
        <div className="card kpi"><div className="kpi-label">Inscritos <Users /></div><div className="kpi-value">{todos ? <CountUp value={ins.length} /> : "…"}</div><div className="kpi-sub">{nHoy ? `+${nHoy} hoy` : "ninguno hoy todavía"}</div></div>
        <div className="card kpi"><div className="kpi-label">Últimos 7 días <TrendingUp /></div><div className="kpi-value">+{n7}</div><div className="kpi-sub">{n7prev ? `${n7 >= n7prev ? "+" : ""}${Math.round(((n7 - n7prev) / n7prev) * 100)} % frente a la semana anterior` : "frente a 0 la semana anterior"}</div></div>
        <div className="card kpi"><div className="kpi-label">Red que más trae <Link2 /></div><div className="kpi-value" style={{ fontSize: "1.6rem" }}>{fuentes[0]?.[0] || "—"}</div><div className="kpi-sub">{fuentes[0] ? `${fuentes[0][1]} de ${ins.length} inscritos` : "aún sin datos"}</div></div>
        <div className="card kpi"><div className="kpi-label">Lo que más quieren <Target /></div><div className="kpi-value" style={{ fontSize: "1.15rem", lineHeight: 1.3 }}>{intereses[0]?.[0] || "—"}</div><div className="kpi-sub">{intereses[0] ? `${Math.round((intereses[0][1] / ins.length) * 100)} % de los inscritos` : "aún sin datos"}</div></div>
      </div>

      <div className="grid-2-1" style={{ marginBottom: "1.25rem" }}>
        <div className="card">
          <div className="flex justify-between items-center" style={{ marginBottom: 12 }}><h3 style={{ fontWeight: 600 }}>Inscritos acumulados</h3><span className="text-xs text-secondary">Se actualiza solo cada minuto</span></div>
          {serie.length >= 2
            ? <AreaChart labels={serie.map((s) => corto(s.d))} series={[{ id: "t", label: "inscritos", color: "#5B8CFF", values: serie.map((s) => s.total) }]} height={240}
                tipLabel={(i) => `${corto(serie[i].d)} · +${serie[i].n} ese día`} goal={C?.plazas ? { value: C.plazas, label: `${C.plazas} plazas` } : undefined} />
            : <div className="dx-empty">{ins.length ? `${ins.length} ${ins.length === 1 ? "inscrito" : "inscritos"} hoy. La curva se dibuja en cuanto haya dos días.` : "La curva aparece con los primeros inscritos."}</div>}
        </div>
        <div className="card">
          <h3 style={{ fontWeight: 600, marginBottom: 4 }}>De dónde vienen</h3>
          <p className="text-xs text-secondary" style={{ marginBottom: 12 }}>Por el enlace con <code>?r=red</code> o la web de la que llegan.</p>
          <Reparto datos={fuentes} />
        </div>
      </div>

      <div className="grid-2-1" style={{ marginBottom: "1.25rem" }}>
        <div className="card">
          <h3 style={{ fontWeight: 600, marginBottom: 4 }}>Enlaces para cada red</h3>
          <p className="text-xs text-secondary" style={{ marginBottom: 12 }}>Usa el de cada sitio al compartir la clase y aquí sabrás de dónde viene cada inscrito.</p>
          <div className="dx-links">
            {REDES.map((r) => {
              const url = `${(C?.web || WEB).replace(/\/$/, "")}?r=${r.id}`;
              const n = ins.filter((i) => i.fuente === r.label).length;
              return (
                <button key={r.id} onClick={() => copiar(url, r.id)} title={url}>
                  <b>{r.label}</b><code>?r={r.id}</code><span className="dx-n">{n}</span>
                  {copiado === r.id ? <Check className="ok" /> : <Copy />}
                </button>
              );
            })}
          </div>
        </div>
        <div className="card">
          <h3 style={{ fontWeight: 600, marginBottom: 4 }}>Qué quieren crear</h3>
          <p className="text-xs text-secondary" style={{ marginBottom: 12 }}>Lo eligen al apuntarse: sirve para enfocar la clase.</p>
          <Reparto datos={intereses} />
        </div>
      </div>

      <div className="card">
        <div className="flex justify-between items-center" style={{ gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
          <h3 style={{ fontWeight: 600 }}>Inscritos <span className="text-secondary" style={{ fontWeight: 500 }}>({ins.length})</span></h3>
          <div className="flex items-center" style={{ gap: 8, flexWrap: "wrap" }}>
            <label className="dx-search"><Search /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar nombre, email…" /></label>
            <button className="btn-ghost" style={{ width: "auto" }} disabled={!ins.length} onClick={() => copiar(ins.map((i) => i.email).join(", "), "emails")}>{copiado === "emails" ? <Check style={{ width: 15, height: 15 }} /> : <Mail style={{ width: 15, height: 15 }} />} {copiado === "emails" ? "Copiados" : "Copiar emails"}</button>
            <button className="btn-ghost" style={{ width: "auto" }} disabled={!ins.length} onClick={csv}><Download style={{ width: 15, height: 15 }} /> CSV</button>
          </div>
        </div>
        <div className="dx-table">
          <div className="dx-tr dx-th"><span>Persona</span><span>Quiere crear</span><span>Viene de</span><span>Cuándo</span></div>
          {lista.map((i) => (
            <div key={i.id} className="dx-tr">
              <span className="dx-who"><i>{(i.nombre || "?").trim()[0]?.toUpperCase()}</i><span><b>{i.nombre}</b><a href={`mailto:${i.email}`}>{i.email}</a></span></span>
              <span>{i.interes}</span>
              <span><em className="dx-tag">{i.fuente}</em></span>
              <span className="text-secondary">{cuando(i.created_at)}</span>
            </div>
          ))}
          {todos && !lista.length && <p className="text-sm text-secondary" style={{ padding: "1.25rem .5rem" }}>{ins.length ? "Nadie coincide con la búsqueda." : "Todavía no se ha apuntado nadie. Comparte los enlaces de arriba."}</p>}
          {!todos && !err && <p className="text-sm text-secondary" style={{ padding: "1.25rem .5rem" }}>Cargando…</p>}
        </div>
      </div>

      {edit && (
        <div className="dx-modal" onClick={() => setEdit(null)}>
          <div className="dx-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center" style={{ marginBottom: 14 }}>
              <h3 style={{ fontWeight: 600 }}>{edit.nuevo ? "Nueva clase en directo" : "Editar la clase"}</h3>
              <button className="dx-x" onClick={() => setEdit(null)}><X /></button>
            </div>
            {edit.nuevo && <label className="dx-f"><span>Código de la edición (el que usa la web)</span><input value={edit.id} onChange={(e) => setEdit({ ...edit, id: e.target.value.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-") })} /></label>}
            <label className="dx-f"><span>Título</span><input value={edit.titulo} onChange={(e) => setEdit({ ...edit, titulo: e.target.value })} placeholder="Así hacemos vídeos con IA que enganchan" /></label>
            <label className="dx-f"><span>Fecha y hora (Madrid)</span><input type="datetime-local" value={edit.fecha ? toLocal(edit.fecha) : ""} onChange={(e) => setEdit({ ...edit, fecha: e.target.value ? new Date(e.target.value).toISOString() : null })} /></label>
            <label className="dx-f"><span>Enlace del directo (Meet, YouTube, Zoom…)</span><input value={edit.enlace} onChange={(e) => setEdit({ ...edit, enlace: e.target.value.trim() })} placeholder="https://meet.google.com/…" /></label>
            <label className="dx-f"><span>Web de inscripción</span><input value={edit.web} onChange={(e) => setEdit({ ...edit, web: e.target.value.trim() })} /></label>
            <div className="grid-2" style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 12 }}>
              <label className="dx-f"><span>Plazas</span><input type="number" min={0} value={edit.plazas} onChange={(e) => setEdit({ ...edit, plazas: Number(e.target.value) })} /></label>
              <label className="dx-f"><span>Anuncio en Discord (enlace al mensaje)</span><input value={edit.discord || ""} onChange={(e) => setEdit({ ...edit, discord: e.target.value.trim() })} /></label>
            </div>
            <p className="text-xs text-secondary" style={{ margin: "4px 0 14px" }}>La fecha de la web (aldiaproject.es) se cambia aparte, en su código.</p>
            <div className="flex" style={{ gap: 8, justifyContent: "flex-end" }}>
              <button className="btn-ghost" style={{ width: "auto" }} onClick={() => setEdit(null)}>Cancelar</button>
              <button className="btn-primary" style={{ width: "auto" }} disabled={!edit.id || !edit.titulo} onClick={guardar}><Check style={{ width: 16, height: 16 }} /> Guardar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** anillo grande del hero: inscritos dentro, % de plazas en el arco */
function Plazas({ n, pct }: { n: number; pct: number }) {
  const S = 136, r = S / 2 - 8, c = 2 * Math.PI * r;
  return (
    <svg width={S} height={S} className="dx-ring">
      <circle cx={S / 2} cy={S / 2} r={r} fill="none" stroke="rgba(255,255,255,.14)" strokeWidth="9" />
      <circle cx={S / 2} cy={S / 2} r={r} fill="none" stroke="url(#dxg)" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${Math.max(0.01, pct / 100) * c} ${c}`} transform={`rotate(-90 ${S / 2} ${S / 2})`} style={{ transition: "stroke-dasharray 1s cubic-bezier(.2,.8,.2,1)" }} />
      <defs><linearGradient id="dxg" x1="0" x2="1"><stop offset="0" stopColor="#8b5cf6" /><stop offset="1" stopColor="#5B8CFF" /></linearGradient></defs>
      <text x="50%" y="47%" textAnchor="middle" fill="#fff" fontSize="38" fontWeight="600" letterSpacing="-1.5">{n}</text>
      <text x="50%" y="66%" textAnchor="middle" fill="rgba(255,255,255,.7)" fontSize="11" fontWeight="600" letterSpacing="1.5">INSCRITOS</text>
    </svg>
  );
}

const id2label = (id: string) => id.replace(/-(\d+)$/, " #$1").replace(/^masterclass/, "Masterclass");
/** ISO → valor de <input type="datetime-local"> en hora local */
const toLocal = (iso: string) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
