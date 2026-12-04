"use client";

// «Publicación»: cada vídeo en su hora (Millán 11:00, Guille 17:00) con el estado en YouTube, Instagram y TikTok.
// Dos vistas: Mes (calendario: cada día con sus vídeos; al pulsar un día sale su detalle debajo) y Semana (agenda día a día).
// Lo escribe la skill aldia-youtube (app_settings «publicando») mientras trabaja y aquí se relee cada 4 s.
// TikTok aún va a mano: «A mano» con un «Hecho».
import { useEffect, useState } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Rows } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { BrandLogo } from "@/components/AccountIcon";

type Red = "youtube" | "instagram" | "tiktok";
type Fase = "subiendo" | "procesando" | "programado" | "publicado" | "error";
type Item = { clave: string; red: Red; fase: Fase; quien?: string; archivo?: string | null; titulo: string; pct?: number | null; hora?: string | null; link?: string | null; dia: string; at: string };
type Video = { clave: string; titulo: string; quien?: string; hora: string; archivo?: string | null; redes: Partial<Record<Red, Item>> };
type Vista = "mes" | "semana";
type Estado = "ok" | "plan" | "run" | "bad" | "late" | "wait" | "off" | "pend";

const QUIEN: Record<string, string> = { millan: "Millán", guille: "Guille" };
const REDES: Red[] = ["youtube", "instagram", "tiktok"];
const RED_NOMBRE: Record<Red, string> = { youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok" };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const lunes = (d = new Date()) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const HORA = (s?: string | null) => (s ? new Date(s).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : "");
const DIAS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const DIAS_CORTOS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const TURNOS = [{ hora: "11:00", quien: "millan" }, { hora: "17:00", quien: "guille" }];
const VISTA_KEY = "sc-publicacion-vista";

export default function PublishLive({ dark = false }: { dark?: boolean }) {
  const [raw, setRaw] = useState<Record<string, Item>>({});
  const [vista, setVista] = useState<Vista>("mes");
  const [semana, setSemana] = useState(0);   // 0 = esta semana
  const [mes, setMes] = useState(0);         // 0 = este mes
  const [sel, setSel] = useState(iso(new Date()));
  const [, setTick] = useState(0);
  const load = async () => {
    const { data } = await supabase.from("app_settings").select("value").eq("key", "publicando").maybeSingle();
    setRaw((data?.value as Record<string, Item>) || {});
  };
  useEffect(() => { load(); const t = setInterval(() => { load(); setTick((x) => x + 1); }, 4000); return () => clearInterval(t); }, []);
  useEffect(() => { try { const v = localStorage.getItem(VISTA_KEY); if (v === "mes" || v === "semana") setVista(v); } catch { /* */ } }, []);
  const cambiarVista = (v: Vista) => { setVista(v); try { localStorage.setItem(VISTA_KEY, v); } catch { /* */ } };

  async function hecho(v: { clave: string; titulo: string; quien?: string }) {
    const { data } = await supabase.from("app_settings").select("value").eq("key", "publicando").maybeSingle();
    const val = { ...((data?.value as Record<string, Item>) || {}) };
    const at = new Date().toISOString();
    val[`${v.clave}|tiktok`] = { clave: v.clave, red: "tiktok", fase: "publicado", titulo: v.titulo, quien: v.quien, hora: at, dia: at.slice(0, 10), at, link: null };
    await supabase.from("app_settings").upsert({ key: "publicando", value: val, updated_at: at }, { onConflict: "key" });
    setRaw(val);
  }

  const now = Date.now();
  const hoy = iso(new Date());
  const fase = (i?: Item): Fase | undefined => (i && i.fase === "programado" && i.hora && new Date(i.hora).getTime() <= now ? "publicado" : i?.fase);

  // un vídeo = todas sus redes; su día y hora son los de YouTube (o los de la primera red que tenga)
  const videos = new Map<string, Video>();
  for (const i of Object.values(raw)) {
    const v = videos.get(i.clave) || { clave: i.clave, titulo: i.titulo, quien: i.quien, hora: i.hora || i.at, redes: {} };
    v.redes[i.red] = i;
    if (i.red === "youtube" && i.hora) v.hora = i.hora;
    if (!v.quien && i.quien) v.quien = i.quien;
    if (!v.archivo && i.archivo) v.archivo = i.archivo;
    if (i.titulo && (i.red === "youtube" || !v.titulo)) v.titulo = i.titulo;
    videos.set(i.clave, v);
  }
  const porDia = (d: Date | string) => { const k = typeof d === "string" ? d : iso(d); return [...videos.values()].filter((v) => iso(new Date(v.hora)) === k).sort((a, b) => a.hora.localeCompare(b.hora)); };
  const limite = (() => { const x = new Date(); x.setDate(x.getDate() + 6); return iso(x); })();
  const faltan = (d: Date, vs: Video[]) => (iso(d) < hoy || iso(d) > limite ? [] : TURNOS.filter((t) => !vs.some((v) => v.quien === t.quien && v.redes.youtube)));
  const enCurso = Object.values(raw).filter((i) => i.fase === "subiendo" || i.fase === "procesando").length;

  // estado de una red de un vídeo (el mismo para el chip grande y el puntito del calendario)
  const estadoRed = (v: Video, red: Red): { cls: Estado; txt: string; i?: Item; f?: Fase } => {
    const i = v.redes[red]; const f = fase(i);
    if (red === "tiktok" && f !== "publicado" && iso(new Date(v.hora)) < hoy) return { cls: "ok", txt: "Hecho" };   // al acabar su día se da por subido
    if (red === "tiktok" && f !== "publicado") return { cls: "pend", txt: "A mano", i, f };
    if (!i && red === "youtube") return { cls: "off", txt: "No va" };
    const pasada = new Date(v.hora).getTime() < now;
    const txt = f === "subiendo" ? `Subiendo ${i?.pct ?? 0} %` : f === "procesando" ? "Procesando…" : f === "publicado" ? `Publicado ${HORA(i?.hora)}`
      : f === "programado" ? `Programado ${HORA(i?.hora)}` : f === "error" ? "Error" : pasada ? "Pendiente" : `Saldrá a las ${HORA(v.hora)}`;
    const cls: Estado = f === "subiendo" || f === "procesando" ? "run" : f === "publicado" ? "ok" : f === "programado" ? "plan" : f === "error" ? "bad" : pasada ? "late" : "wait";
    return { cls, txt, i, f };
  };
  // estado del vídeo entero: lo peor de sus redes
  const ORDEN: Estado[] = ["bad", "late", "run", "pend", "wait", "plan", "ok", "off"];
  const estadoVideo = (v: Video) => REDES.map((r) => estadoRed(v, r).cls).filter((c) => c !== "off").sort((a, b) => ORDEN.indexOf(a) - ORDEN.indexOf(b))[0] || "wait";

  const chip = (v: Video, red: Red) => {
    const { cls, txt, i, f } = estadoRed(v, red);
    if (cls === "pend") {
      return <span className="pw-chip pend"><BrandLogo platform="tiktok" size={16} /><span>A mano</span>
        <button className="pw-done" onClick={() => hecho(v)} title="Ya lo he subido a TikTok"><Check /> Hecho</button></span>;
    }
    const inner = <><BrandLogo platform={red} size={16} /><span>{txt}</span>{(f === "subiendo" || f === "procesando") && <i className="pw-run" style={{ width: `${f === "procesando" ? 100 : Math.max(6, i?.pct ?? 6)}%` }} />}</>;
    return i?.link ? <a className={`pw-chip ${cls}`} href={i.link} target="_blank" rel="noreferrer" title="Abrir">{inner}</a> : <span className={`pw-chip ${cls}`}>{inner}</span>;
  };

  // filas de un día (las dos vistas): vídeos y huecos de los turnos, por hora
  const filas = (d: Date) => {
    const vs = porDia(d); const pasado = iso(d) < hoy;
    const items = [...faltan(d, vs).map((t) => ({ t, v: null as Video | null })), ...vs.map((v) => ({ t: null as (typeof TURNOS)[number] | null, v }))]
      .sort((a, b) => (a.t ? a.t.hora : HORA(a.v!.hora)).localeCompare(b.t ? b.t.hora : HORA(b.v!.hora)));
    return (
      <div className="pw-rows">
        {items.map(({ t, v }) => t ? (
          <div key={`f-${t.quien}`} className="pw-row ghost">
            <span className="pw-time">{t.hora}</span>
            <span className={`pw-who ${t.quien}`}>{QUIEN[t.quien]}</span>
            <span className="pw-title">Falta vídeo</span>
            <span className="pw-chips" />
          </div>
        ) : v && (
          <div key={v.clave} className="pw-row">
            <span className="pw-time">{HORA(v.hora)}</span>
            <span className={`pw-who ${v.quien || ""}`}>{QUIEN[v.quien || ""] || "—"}</span>
            {v.archivo ? <a className="pw-title link" href={`/archivos?abrir=${encodeURIComponent(v.archivo)}`} title={`Abrir en Archivos · ${v.titulo}`}>{v.titulo}</a>
              : <span className="pw-title" title={v.titulo}>{v.titulo}</span>}
            <span className="pw-chips">{REDES.map((r) => <span key={r}>{chip(v, r)}</span>)}</span>
          </div>
        ))}
        {pasado && vs.length === 0 && <span className="pw-none">Ese día no salió nada.</span>}
      </div>
    );
  };

  // ---------- semana ----------
  const iniSem = lunes(); iniSem.setDate(iniSem.getDate() + 7 * semana);
  const diasSem = Array.from({ length: 7 }, (_, k) => { const d = new Date(iniSem); d.setDate(iniSem.getDate() + k); return d; });
  const totalSem = diasSem.reduce((n, d) => n + porDia(d).length, 0);

  // ---------- mes ----------
  const base = new Date(); const primero = new Date(base.getFullYear(), base.getMonth() + mes, 1);
  const ultimo = new Date(primero.getFullYear(), primero.getMonth() + 1, 0);
  const iniMes = lunes(primero);
  const nCeldas = Math.ceil(((ultimo.getTime() - iniMes.getTime()) / 86400000 + 1) / 7) * 7;
  const celdas = Array.from({ length: nCeldas }, (_, k) => { const d = new Date(iniMes); d.setDate(iniMes.getDate() + k); return d; });
  const delMes = celdas.filter((d) => d.getMonth() === primero.getMonth());
  const vidMes = delMes.flatMap((d) => porDia(d));
  const resumen = {
    publicados: vidMes.filter((v) => estadoVideo(v) === "ok").length,
    programados: vidMes.filter((v) => ["plan", "wait", "run", "pend"].includes(estadoVideo(v))).length,
    huecos: delMes.reduce((n, d) => n + faltan(d, porDia(d)).length, 0),
  };
  const mayus = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const nombreMes = mayus(primero.toLocaleDateString("es-ES", { month: "long", year: "numeric" }));
  const selDate = (() => { const [y, m, dd] = sel.split("-").map(Number); return new Date(y, m - 1, dd); })();
  const irMes = (n: number) => {
    setMes(n);
    const p = new Date(base.getFullYear(), base.getMonth() + n, 1);
    setSel(n === 0 ? hoy : iso(p));   // al cambiar de mes se selecciona el día 1 (o hoy en el mes en curso)
  };

  return (
    <section className={`pw ${dark ? "dark" : ""}`}>
      <header className="pw-head">
        <span className={`pw-live ${enCurso ? "busy" : ""}`} />
        <b>{vista === "mes" ? nombreMes : "Publicación de la semana"}</b>
        <small>{enCurso ? "el PC está subiendo ahora mismo" : vista === "mes"
          ? `${resumen.publicados} publicados · ${resumen.programados} programados${resumen.huecos ? ` · ${resumen.huecos} por preparar esta semana` : ""}`
          : "Millán 11:00 · Guille 17:00"}</small>
        <div className="pm-switch" role="tablist" aria-label="Vista">
          <button role="tab" aria-selected={vista === "mes"} className={vista === "mes" ? "on" : ""} onClick={() => cambiarVista("mes")}><CalendarDays /> Mes</button>
          <button role="tab" aria-selected={vista === "semana"} className={vista === "semana" ? "on" : ""} onClick={() => cambiarVista("semana")}><Rows /> Semana</button>
        </div>
        <div className="pw-nav">
          {vista === "mes" ? (<>
            <button onClick={() => irMes(mes - 1)} aria-label="Mes anterior"><ChevronLeft /></button>
            <button className="pm-today" onClick={() => irMes(0)} disabled={mes === 0 && sel === hoy}>Hoy</button>
            <button onClick={() => irMes(mes + 1)} aria-label="Mes siguiente"><ChevronRight /></button>
          </>) : (<>
            <button onClick={() => setSemana(semana - 1)} aria-label="Semana anterior"><ChevronLeft /></button>
            <span>{semana === 0 ? "Esta semana" : `${diasSem[0].getDate()}–${diasSem[6].getDate()} ${diasSem[6].toLocaleDateString("es-ES", { month: "short" })}`}</span>
            <button onClick={() => setSemana(semana + 1)} aria-label="Semana siguiente"><ChevronRight /></button>
          </>)}
        </div>
      </header>

      {vista === "mes" ? (
        <>
          <div className="pm-grid" role="grid" aria-label={`Publicación de ${nombreMes}`}>
            {DIAS_CORTOS.map((d) => <div key={d} className="pm-dow" role="columnheader">{d}</div>)}
            {celdas.map((d) => {
              const k = iso(d); const vs = porDia(d); const huecos = faltan(d, vs);
              const fuera = d.getMonth() !== primero.getMonth();
              const eventos = [...huecos.map((t) => ({ t, v: null as Video | null })), ...vs.map((v) => ({ t: null as (typeof TURNOS)[number] | null, v }))]
                .sort((a, b) => (a.t ? a.t.hora : HORA(a.v!.hora)).localeCompare(b.t ? b.t.hora : HORA(b.v!.hora)));
              return (
                <button key={k} role="gridcell" aria-selected={sel === k}
                  className={`pm-cell ${fuera ? "out" : ""} ${k === hoy ? "today" : ""} ${sel === k ? "sel" : ""} ${k < hoy ? "past" : ""}`}
                  onClick={() => setSel(k)} title={`${d.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" })} · ${vs.length} vídeo${vs.length === 1 ? "" : "s"}`}>
                  <span className="pm-num">{d.getDate()}</span>
                  <span className="pm-evs">
                    {eventos.map(({ t, v }) => t ? (
                      <span key={`f-${t.quien}`} className={`pm-ev ghost ${t.quien}`}><b>{t.hora}</b><span className="pm-ev-t">Falta vídeo</span></span>
                    ) : v && (
                      <span key={v.clave} className={`pm-ev ${v.quien || ""} st-${estadoVideo(v)}`}>
                        <b>{HORA(v.hora)}</b><span className="pm-ev-t" title={v.titulo}>{v.titulo}</span>
                        <span className="pm-dots" aria-label={REDES.map((r) => `${RED_NOMBRE[r]}: ${estadoRed(v, r).txt}`).join(", ")}>
                          {REDES.map((r) => <i key={r} className={`st-${estadoRed(v, r).cls}`} title={`${RED_NOMBRE[r]}: ${estadoRed(v, r).txt}`} />)}
                        </span>
                      </span>
                    ))}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="pm-detail">
            <div className="pm-detail-head">
              <b>{sel === hoy ? "Hoy · " : ""}{mayus(selDate.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" }))}</b>
              <span className="pm-legend">
                <span><i className="st-ok" /> Publicado</span><span><i className="st-plan" /> Programado</span><span><i className="st-pend" /> A mano</span>
                <span><i className="st-late" /> Pendiente</span><span><i className="st-bad" /> Error</span>
              </span>
            </div>
            {filas(selDate)}
          </div>
        </>
      ) : totalSem === 0 ? <p className="pw-empty">Nada programado esta semana.</p> : (
        <div className="pw-days">
          {diasSem.map((d, k) => {
            const vs = porDia(d); const esHoy = iso(d) === hoy; const pasado = iso(d) < hoy;
            return (
              <div key={k} className={`pw-day ${esHoy ? "today" : ""} ${pasado ? "past" : ""} ${vs.length ? "" : "pw-free"}`}>
                <div className="pw-date"><b>{esHoy ? "Hoy" : DIAS[k]}</b><span>{esHoy ? DIAS[k].toLowerCase() : ""} {d.getDate()}</span></div>
                {filas(d)}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
