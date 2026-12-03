"use client";

// LinkedIn de Millán: lo lee n8n 3 veces al día del perfil público con Apify (9:00, 14:00 y 20:00) y lo guarda
// /api/linkedin/stats en app_settings «linkedin_stats». Aquí se relee cada minuto.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { addDays } from "@/lib/social";

export type LIPost = { id: string; url?: string; texto?: string; fecha?: string; reacciones: number; comentarios: number; compartidos: number;
  tipos?: { type: string; count: number }[]; imagen?: string | null; repost?: boolean };
export type LIStats = {
  cuenta?: { nombre?: string; usuario?: string; titular?: string; foto?: string | null; seguidores: number; conexiones?: number };
  posts: LIPost[];
  historial: Record<string, { seguidores?: number; conexiones?: number; interacciones?: number }>;
  actualizado?: string; fuente?: string;
};

export const LI_PROFILE = "https://www.linkedin.com/in/aldiaprojectt/";
export const interacciones = (p: LIPost) => (p.reacciones || 0) + (p.comentarios || 0) + (p.compartidos || 0);

export function useLinkedInStats(): LIStats | null {
  const [li, setLi] = useState<LIStats | null>(null);
  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from("app_settings").select("value").eq("key", "linkedin_stats").maybeSingle();
      if (data?.value) setLi(data.value as LIStats);
    };
    load(); const t = setInterval(load, 60000); return () => clearInterval(t);
  }, []);
  return li;
}

/** Seguidores apuntados el último día que hay hasta esa fecha (incluida). */
export function followersOn(li: LIStats, day: string): number | null {
  const d = Object.keys(li.historial || {}).filter((x) => x <= day && li.historial[x].seguidores != null).sort().pop();
  return d ? li.historial[d].seguidores! : null;
}

/** Seguidores al acabar la semana que empieza en «week» y cuántos entraron en ella (contra el último dato de la semana anterior). */
export function followersWeek(li: LIStats | null, week: string) {
  if (!li) return { now: null as number | null, delta: null as number | null };
  const now = followersOn(li, addDays(week, 6));
  // si no hay dato de la semana anterior (primera semana), se compara con la primera lectura de esta
  const firstThisWeek = Object.keys(li.historial || {}).filter((d) => d >= week && d <= addDays(week, 6) && li.historial[d].seguidores != null).sort()[0];
  const before = followersOn(li, addDays(week, -1)) ?? (firstThisWeek ? li.historial[firstThisWeek].seguidores! : null);
  return { now, delta: now !== null && before !== null ? now - before : null };
}
