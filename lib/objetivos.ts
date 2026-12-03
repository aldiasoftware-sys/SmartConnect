"use client";

// Objetivo de seguidores de cada red para cada mes. Se pide el día 1 (components/ObjetivosMes.tsx) y en Redes
// la gráfica grande lo usa como techo: el objetivo es el 100 %. Se guarda en app_settings «objetivos_redes»:
// { "2026-12": { youtube: 100, tiktok: 500, instagram: 900, linkedin: 850 }, ... }
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { setSetting } from "@/lib/store";

export type RedObjetivo = "youtube" | "tiktok" | "instagram" | "linkedin";
export type Objetivos = Record<string, Partial<Record<RedObjetivo, number>>>;

export const KEY_OBJETIVOS = "objetivos_redes";
export const REDES_OBJETIVO: { id: RedObjetivo; nombre: string; unidad: string; stats: string }[] = [
  { id: "youtube", nombre: "YouTube", unidad: "suscriptores", stats: "youtube_stats" },
  { id: "tiktok", nombre: "TikTok", unidad: "seguidores", stats: "tiktok_stats" },
  { id: "instagram", nombre: "Instagram", unidad: "seguidores", stats: "instagram_stats" },
  { id: "linkedin", nombre: "LinkedIn", unidad: "seguidores", stats: "linkedin_stats" },
];

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
/** «2026-12» del mes en curso (hora local) */
export const mesActual = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
/** «diciembre» */
export const nombreMes = (mes: string) => MESES[Number(mes.slice(5, 7)) - 1] || mes;
/** «dic» */
export const mesCorto = (mes: string) => nombreMes(mes).slice(0, 3);

/** Seguidores actuales de cada red, de lo que suben el PC, el Mac y n8n a app_settings. */
export function seguidoresDe(red: RedObjetivo, value: any): number | null {
  if (!value) return null;
  const n = red === "youtube" ? value.canal?.suscriptores : value.cuenta?.seguidores;
  return Number.isFinite(Number(n)) ? Number(n) : null;
}

/** Abre el formulario desde cualquier sitio (p. ej. el botón «Objetivo del mes» de Redes). */
export const abrirObjetivos = () => window.dispatchEvent(new CustomEvent("sc-abrir-objetivos"));
/** Avisa a quien los muestre de que han cambiado. */
const avisarCambio = (o: Objetivos) => window.dispatchEvent(new CustomEvent("sc-objetivos", { detail: o }));

export async function cargarObjetivos(): Promise<Objetivos> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", KEY_OBJETIVOS).maybeSingle();
  return (data?.value as Objetivos) || {};
}

export async function guardarObjetivosMes(mes: string, vals: Partial<Record<RedObjetivo, number>>) {
  const todos = await cargarObjetivos();   // se relee justo antes para no pisar lo que haya puesto el otro
  const nuevo = { ...todos, [mes]: { ...(todos[mes] || {}), ...vals } };
  await setSetting(KEY_OBJETIVOS, nuevo);
  avisarCambio(nuevo);
  return nuevo;
}

/** Objetivos guardados (se releen al cambiar y cada 5 minutos). */
export function useObjetivos(): Objetivos | null {
  const [o, setO] = useState<Objetivos | null>(null);
  useEffect(() => {
    let vivo = true;
    const load = () => cargarObjetivos().then((x) => vivo && setO(x)).catch(() => vivo && setO({}));
    const onChange = (e: Event) => setO((e as CustomEvent).detail as Objetivos);
    load(); const t = setInterval(load, 300000);
    window.addEventListener("sc-objetivos", onChange);
    return () => { vivo = false; clearInterval(t); window.removeEventListener("sc-objetivos", onChange); };
  }, []);
  return o;
}
