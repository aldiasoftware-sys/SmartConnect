# Aldia Smart Connect · instrucciones para Claude

## Repo y despliegue
- GitHub: `aldiasoftware-sys/SmartConnect` (rama `main`). Local de Guille: `~/Proyectos/SmartConnect`.
- Next.js 14 con `output: "export"` → `npx next build` genera `out/`, que se sube a Cloudflare Pages (aldiasmart.pages.dev). No hay servidor: todo va del navegador a Supabase.
- Supabase: ref `ponniiubkyssgoevgbal` (no está en la cuenta del MCP de Guille). El SQL se pega a mano en el SQL Editor; generar también un PDF en el Escritorio.

## Seguridad (obligatorio)
- Login real con Supabase Auth (`lib/AuthContext.tsx`): sin sesión solo se ve `/login`. No hay registro; las cuentas se crean en Supabase → Authentication → Users.
- RLS: **todas** las tablas usan la política «Solo equipo» (`public.is_team()`, email en `team_access`). La define `seguridad_rls.sql`, que se ejecuta siempre al final.
- Nunca `USING (true)` ni políticas para `anon`. La única excepción es INSERT en `contact_messages`, para el formulario web.
- Lo público que necesita clave secreta va en **Cloudflare Pages Functions** (`functions/`, se despliegan solas con el push; código común en `lib/server/`). Ahí, y solo ahí, se usan `SUPABASE_SERVICE_ROLE_KEY` y `RESEND_API_KEY`. Probar en local: `npx next build && npx wrangler@3 pages dev out`.
- Páginas abiertas sin login: `OPEN_PATHS` en `lib/AuthContext.tsx` (hoy solo `/n`).
- Al crear una tabla nueva: crearla y volver a ejecutar `seguridad_rls.sql` (le aplica la política sola).

## Quiénes y qué
- **ALDIA Project** (aldiaproject.es): automatización e IA para empresas. Equipo: **Guille** y **Millán**. Lema: «Automatiza hoy. Lidera mañana.»
- Textos públicos SIEMPRE en plural, como empresa («automatizamos», «te decimos»), nunca en primera persona del singular.
- Estilo visual: el de aldiaproject.es (claro, Inter, botones negros, acento verde #00FF88 con moderación).

## Roadmap de arranque (04-11-2026 → 31-01-2027, 12 semanas)
Dos objetivos, un mismo motor: **crear comunidad** y **vender servicios y SaaS**. La comunidad ES el canal comercial.
Atraer → Capturar (palabra clave → DM → email) → Nutrir (newsletter, directos) → Convertir (diagnóstico → auditoría → piloto) → Productizar (SaaS cuando 3 clientes tengan el mismo problema).

| Fase | Fechas | Comunidad | Servicios | SaaS | Hito |
|---|---|---|---|---|---|
| S0 Preparar | 4–8 nov | Perfiles, enlace único, 20 ideas, recurso, newsletter | 2 sectores, oferta de diagnóstico, 30 empresas en CRM | Plantilla de problemas repetidos | Todo listo para publicar el lun 9 |
| S1–S4 Arrancar | 9 nov–6 dic | 4 reels/sem, 2 posts LinkedIn, newsletter quincenal, palabra clave + DM | 10 contactos y 2 diagnósticos/sem, demo sector A | Anotar el problema de cada conversación | 16 reels, 8 diagnósticos, 1ª propuesta |
| S5–S8 Validar | 7 dic–3 ene | 5 reels/sem, YouTube piloto, newsletter semanal, 1er directo | Auditorías de pago, 1–2 pilotos, demo sector B | Elegir candidato, landing + lista de espera | Primeros ingresos y lista de espera |
| S9–S12 Escalar | 4–31 ene | 1 reel/día, 2 vídeos largos/mes, comunidad cerrada 30–50 | Caso de éxito, 1er mantenimiento, alianza con agencia | Demo navegable, 1–3 pilotos o preventas | Revisión trimestral |

**Metas (S4/S8/S12):** reels 16/36/60 · newsletter 50/150/300 · comunidad —/—/30–50 · diagnósticos 8/16/24 · propuestas 1/4/8 · clientes de pago 0–1/2/3–4 · lista de espera SaaS —/20/50.
**Revisiones:** 4-dic, 4-ene (candidato SaaS), 29-ene (trimestral).
**No hacer en 90 días:** SaaS completo, más de 5 canales, proyectos sin alcance cerrado, automatizar la publicación sin estándar de calidad.

**Oferta:** Diagnóstico exprés 30 min (gratis) → Auditoría 1–2 sem (300–600 €, se descuenta) → Piloto 2–4 sem (1.500–4.000 €) → Mantenimiento (150–500 €/mes).
**Rutina comercial:** L 15 empresas al CRM · M–J 10 mensajes + 5 seguimientos · J 3 vídeos de demo · V actualizar pipeline · a diario responder leads en < 24 h.
**SaaS solo si en S12:** ≥3 clientes mismo problema · ≥50 en espera · ≥1 piloto pagado · hay margen. Un solo candidato a la vez.

**Contenido:** L noticia IA · M automatización en 30 s («Comenta PALABRA») · X tutorial · J caso de sector · V construyendo ALDIA · S stories (Pregunta del viernes) · D descanso. Publicación 20:30 (probar 13:30 en S3).
Reel: gancho 0–2 s · contexto 2–8 s · demostración 8–35 s · cierre 35–45 s.
Lotes: L guiones 1 h · M grabación 2 h · X montaje 2 h · J calidad y programación 45 min · V métricas y newsletter 45 min. Diario 1 h.
Métrica principal: **conversaciones con potenciales clientes por semana**.
Reglas: retención 3 s < 60 % → rehacer gancho · visionado medio < 40 % → acortar · visitas al perfil sin seguidores → revisar bio.
Checklist antes de publicar: gancho en 2 s también en texto · una sola idea · subtítulos en zona segura · demostración real · datos con fuente · un único CTA · portada legible · ≤3 hashtags · palabra clave configurada · audio limpio.

| Sem | Lunes | Martes | Miércoles | Jueves |
|---|---|---|---|---|
| S1 9–13 nov | Qué cambia para una pyme | Facturas a mano · FACTURAS | Formulario → WhatsApp en 5 min | 3 tareas que automatizar mañana |
| S2 16–20 nov | Noticia con fuente verificada | WhatsApp 24/7 · WHATSAPP | Tu primer agente con Claude | Lo que aprendimos en un diagnóstico |
| S3 23–27 nov | Noticia (probar 13:30) | Citas para clínicas · CITAS | n8n en 60 s | Cuánto cuesta automatizar |
| S4 30 nov–4 dic | Noticia + resumen del mes | Plazos en expedientes · PLAZOS | Vídeos de ALDIA con IA · SISTEMA | Antes y después (datos reales) |

## Plan de funciones del dashboard (banco de ideas, 05-11)
Prioridad: 1) Contenido · 2) CRM · 3) Cuadro semanal y metas · 4) Registro de problemas (SaaS). ★ = sección nueva.
- ★ **Inicio / Esta semana:** «Semana X de 12» con fase e hito; tareas de la semana; cuenta atrás a revisiones; frases fijas; métrica principal arriba.
- **Tareas:** precargar las 10 tareas de S0; etiqueta por área (Comunidad · Servicios · SaaS · Interno). **Gantt:** 4 fases como barras + hitos (lun 9, S4, S8, S12).
- ★ **Contenido:** banco de ideas (tema, pilar, gancho, palabra, sector, prioridad); calendario por pilar; estados idea → guion → grabado → montado → revisado → programado → publicado; ficha de guion 0–2/2–8/8–35/35–45; checklist de 10 puntos obligatorio para «programado»; una pieza en 5 formatos; vista de lotes; rampa de cadencia; hora 20:30 vs 13:30; S1–S4 precargado; casillas de fuente y permiso del cliente.
- ★ **Palabras clave y recursos:** palabra → recurso, enlace, reel de origen, respuesta automática sí/no; contador comentarios → DMs → emails; biblioteca de recursos.
- **Redes:** + Instagram (YouTube desde S5); métricas por pieza; alertas con las reglas; ganador y perdedor de la semana.
- ★ **Comunidad y newsletter:** suscriptores vs meta; ediciones «ALDIA Intelligence»; directos; comunidad cerrada; rituales; Pregunta del viernes → banco de ideas; regla de 24 h.
- ★ **CRM:** empresa, sector, contacto, problema, etapa, valor, próxima acción con fecha; embudo por escalera de oferta; origen; contadores de rutina comercial; ficha de diagnóstico; generador de propuesta; precios reales; demos por sector; alianzas.
- **Sales/Analítica:** ingresos por escalón (MRR); clientes de pago vs meta; casos de éxito y permisos.
- ★ **SaaS:** problemas repetidos; detector de patrones (≥3 empresas); candidatos puntuados; lista de espera vs 50; semáforo 4 criterios; pilotos y preventas.
- **Check-in → Revisión del viernes:** datos → ganador → perdedor → leads → una decisión; tabla S1–S12 automática; metas verde/ámbar/rojo; registro de cambios.
- **Equipo:** roles Cara y guion / Sistema y montaje / Comunidad y comercial; carga 6–7 h/sem + 1 h/día; checklist diario.

## Newsletter «ALDIA Intelligence» (06-11, decidido: propia con Resend)
- Tablas: `newsletter_setup.sql` (newsletter_subscribers, newsletter_editions, newsletter_sends) + volver a ejecutar `seguridad_rls.sql`.
- **Quitada del menú Comunidad el 25-11** (borrado el panel `/newsletter`; siguen la página pública `/n`, las funciones y las tablas). Estaba así: panel `/newsletter`: ediciones con vista previa en vivo, prueba al propio email, envío con reanudación; suscriptores (CSV, baja, borrar, invitar desde Comunidad); pestaña Captar (enlaces `?src=` y formulario HTML para aldiaproject.es).
- Público `/n`: alta con doble confirmación (`?src=PALABRA` guarda el origen), `?estado=…` y baja `?baja=<token>`.
- Funciones: `/api/newsletter/subscribe` (POST JSON o formulario), `confirm` (GET), `baja` (GET → /n; POST da de baja, también one-click RFC 8058), `send` (POST, solo equipo con su JWT; 10×100 por llamada), `estado` (GET, solo equipo).
- Plantilla del correo en `lib/newsletter.ts` (la comparten vista previa y envío). Bloques: noticia (con fuente), automatización, herramienta, caso, recurso, nota; un solo CTA (diagnóstico gratis).
- Variables en Cloudflare Pages: `RESEND_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEWSLETTER_FROM` («ALDIA Intelligence <newsletter@aldiaproject.es>», dominio verificado en Resend), opcionales `NEWSLETTER_REPLY_TO`, `NEWSLETTER_ORIGINS` (https://aldiaproject.es), `NEWSLETTER_SITE`.
- Resend gratis: 100 correos/día y 3.000/mes; al pasar de ~100 suscriptores, plan Pro. Resend también lo usará ALDIA Reviews.
- Metas: 50 (S4, 6-dic) · 150 (S8, 3-ene) · 300 (S12, 31-ene). Quincenal hasta el 6-dic, semanal después; sale el viernes.

## Proyectos (13-11, sustituye a Planificación)
- `/proyectos` (menú Equipo): portada con todos los proyectos y cronograma común; ficha con pestañas Resumen · Tareas (lista por áreas y tablero) · Cronograma (Gantt por áreas con hitos, se arrastra) · Notas (nota, decisión, pregunta, riesgo, reunión, análisis) · Roles (si el proyecto tiene matriz). `/planificacion` redirige aquí.
- Tablas: `proyectos_setup.sql` (projects, project_tasks, project_notes; trae su propia política «Solo equipo»). Se genera con `python3 scripts/proyectos_seed.py`, que también carga el plan «Renovación app F&T» y pasa lo de gantt_items a «Equipo ALDIA · Interno». Se puede ejecutar varias veces.
- Áreas, principios y matriz de roles van en `projects.meta` (JSON). Tipos y cálculos en `lib/projects.ts`; vistas en `components/proyectos/`.

## Banco de ideas de contenido
- Lunes: noticia para pymes · herramienta nueva · resumen del mes · normativa IA.
- Martes (palabra): FACTURAS · WHATSAPP · CITAS · PLAZOS · PRESUPUESTO · RESEÑAS · COBROS · LEADS · INFORME · EMAIL.
- Miércoles: formulario → WhatsApp · primer agente con Claude · n8n en 60 s · SISTEMA · de Sheets a un panel.
- Jueves (datos reales y permiso): 3 tareas · lo aprendido en un diagnóstico · cuánto cuesta · Silva Stylo (de Setmore a su app) · F&T sin reservas duplicadas.
- Viernes: construimos nuestro panel · respuesta automática con n8n · primera semana de números · el error de la semana.
- Recursos: «10 automatizaciones para pymes» · plantillas n8n · calculadora de coste · checklist «¿lista para la IA?».
- Candidatos SaaS: ALDIA Docs / Agents / Monitor; ALDIA Reviews; app de citas (Silva Stylo).

## Pendiente de decidir
- [ ] Los 2 sectores (A y B) y un problema por sector
- [ ] Reels con cara o sin cara
- [ ] ManyChat o flujo propio en n8n
- [x] Newsletter: propia con Resend (06-11)
- [ ] Responsables de cada rol

## Reuniones › Actas (17-11, app de Mac «Reuniones ALDIA»)
- Skill `reuniones-aldia` (en Skills): app de Mac que graba, transcribe en local (Whisper) y escribe el acta con Claude; sube cada reunión a `reuniones` con origen «Grabada» y las columnas `acta`, `transcripcion`, `peticiones` y `clave_local` (upsert por `clave_local`). SQL: `reuniones_actas.sql`.
- En `/reuniones`: botón «Actas» (`components/ActasReuniones.tsx`, Markdown mínimo propio) y «Ver acta» en la ficha. Las grabadas no piden «¿Asistirás?» (`lib/asistencia.ts`).

## ALDIA Leads (09-12-2026) · buscar y cerrar clientes
- Sección `/leads` (menú Comercial): embudo (Para aprobar → Contactados → Han respondido → Reunión → Propuesta → Ganados), ficha con nota 0-100, señales con prueba, borradores editables y conversación; pestañas Descartadas (revisar la nota) y Búsquedas (cola sector × zona).
- Decisiones de Guille: **Claude redacta, Guille aprueba** cada mensaje (Telegram o panel); primer contacto **email + LinkedIn** (LinkedIn a mano); WhatsApp solo cuando el lead ya contestó (botón wa.me con el texto); sectores: desde el 09-12 empresas de 10-250 personas con procesos internos (sector «empresas»: logística, distribución, instalaciones, servicios a edificios…) + turismo grande; negocios con citas pequeños PAUSADOS. El caso F&T solo se cuenta a turismo.
- Motor: `lib/server/prospeccion.ts` (Google Places Text Search → auditoría de su web sin IA → Claude `claude-opus-5-5` con salida estructurada puntúa y redacta → Telegram → Gmail API). Nunca se escribe a clientes propios (regex PROPIOS: F&T, Silva Stylo) ni a cadenas.
- Funciones: `/api/leads/cron?tarea=buscar|repartir|respuestas|seguimientos` (cabecera `x-leads-secret`), `/api/leads/telegram` (webhook de @aldialeads_bot, secret_token = LEADS_SECRET), `/api/leads/accion` (panel, JWT del equipo).
- Reloj: Worker `aldia-leads-cron` (`workers/leads-cron`, `npx wrangler@3 deploy` desde esa carpeta). Pausa: secreto `PAUSA=1` en el Worker (borrarlo para reanudar).
- Tablas: `leads_setup.sql` (leads, lead_mensajes, lead_busquedas) + volver a ejecutar `seguridad_rls.sql`.
- Secretos en Cloudflare Pages (aldiasmart): GOOGLE_PLACES_KEY, GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, LEADS_TELEGRAM_TOKEN, LEADS_TELEGRAM_CHAT, LEADS_SECRET, ANTHROPIC_API_KEY; opcionales LEADS_CALENDAR_URL, LEADS_FROM_NAME. Copia local en el Llavero (cuenta `aldia-leads`) y `~/.aldia/leads/oauth-client.json`.
- Google Cloud: proyecto `aldia-leads` de aldiasoftware@gmail.com (Places API New + Gmail API; OAuth «ALDIA Leads» en producción, sin verificar). Envía desde aldiasoftware@gmail.com (aldiaproject.es no tiene buzón). **Resend NO** para correo en frío (lo prohíbe y es la cuenta de la newsletter).
- **Envío automático (15-12-2026, decisión de Guille):** `tarea=enviar` (va con el reloj de `respuestas`, cada 10 min). El primer email y los seguimientos salen solos si la tarjeta lleva 3 h en Telegram sin que nadie la descarte. Las respuestas a un cliente siguen esperando OK. Protección de la cuenta de Gmail, todo en `prospeccion.ts`: nota ≥ 80 (`NOTA_AUTO`), email del dominio de su web, dominio con MX, con línea de baja, caso F&T solo a turismo; L-V no festivos 11:30-13:30 y 16:00-18:30; un email por pasada y pasadas en blanco al azar; tope `LEADS_AUTO_DIA` (10, cuenta también los aprobados a mano); se para solo con 2 rebotes en 3 días o si Gmail rechaza. `/pausa` y `/seguir` en el bot (`app_settings` «leads_auto»). No salen solos los borradores anteriores a `AUTO_DESDE`.
- **Solo turismo (17-12-2026, decisión de Guille):** `SECTORES_ACTIVOS = ["turismo"]` en `prospeccion.ts`; búsquedas de empresas y citas en «pausada»; 95 búsquedas de turismo en 27 ciudades de España (free tour · tours y visitas guiadas · excursiones de un día · receptivos · turismo activo). Primer email = `ESTILO_TURISMO`: profesional y SIN vender: quiénes somos (el sistema de F&T) + por qué ellos (detalle real) + caso en 2-3 frases + UNA pregunta fácil sobre su operativa + ofrecimiento de decirles por email qué automatizaríamos; solo el enlace del vídeo, sin auditoría. Seguimientos en `SEGUIMIENTO_TURISMO`. Turismo sale solo desde nota 70 (`notaAuto`); cliente ideal en `CLIENTE_IDEAL_TURISMO`; descarte rápido con < 60 reseñas (receptivos < 10).
- Ritmo: ≈ 50 empresas evaluadas por noche (quedan «cualificado»); a las 08:30 se reparten a Telegram los más antiguos primero, tantos como envíos caben en el día (10), y salen solos desde las 11:30; seguimientos a los 3 y 8 días; «perdido» a los 15 sin respuesta.
- Reservas de Calendly (15-12): `lib/server/calendly.ts` lee los avisos de notifications@calendly.com (nueva, cambio, cancelación) → `reuniones` (origen «Calendly», `clave_local` = `calendly-<id>`), lead a «reunion» y aviso por Telegram. Etiqueta «Reuniones» = ya tratado. Corre en `tarea=respuestas|bandeja` (10 min de día, 30 de noche) o suelta con `tarea=calendly`.
- Bandeja de aldiasoftware@gmail.com (09-12): `lib/server/bandeja.ts` pone UNA etiqueta a cada correo (en la bandeja SOLO Leads, Clientes, Importante —persona que espera algo, lo decide Claude Haiku— y Seguridad de las últimas 24 h; se archivan Otros, Facturas, Discord, LinkedIn, Redes sociales, Herramientas y Publicidad). Corre en cada pasada de `tarea=respuestas` y de noche con `tarea=bandeja`. Nunca borra. Para un remitente nuevo: añadir su dominio a la regex de su grupo.
- **Sin aprobación (25-12-2026, decisión de Guille; manda sobre lo anterior):** el primer email y los seguimientos salen solos sin tarjeta ni espera, 10 al día repartidos de 9:30 a 18:30, L-V no festivos (`minutosDeEnvio` y `tocaEnviar`); tras cada envío, aviso sin sonido en Telegram. Solo llega tarjeta para aprobar si `motivoNoAuto` lo impide (p. ej. email de otro dominio) y para las respuestas a clientes. Siguen el tope, el freno por rebotes, el candado de repetidos y `/pausa`.
- **Candado de repetidos por teléfono (26-12-2026):** `yaContactado` también compara teléfono y WhatsApp (una empresa puede tener varias marcas y webs).
- **Primeros emails a medida (26-12-2026, decisión de Guille: «lo más importante es la calidad»; manda sobre cualquier plantilla anterior):** `evaluar` ya solo puntúa; el email a turismo lo escribe `tarea=redactar` (cada 20 min, uno por pasada, reserva de 2 días) con `lib/server/redactor.ts`: lee su web a fondo → ficha de hechos con cita literal comprobada → 3 versiones → un «gerente» las puntúa → se pule la mejor. Pasa con nota ≥7, personal y valor ≥7, sin nada sin prueba y sin frases ya usadas con otra empresa; a los 3 intentos fallidos se descarta la empresa. Sin `auditoria.calidad`, `motivoNoAuto` no deja salir un primer email. Lo que se puede afirmar de Fun & Tickets está en `YA_HECHO`: no ampliarlo sin que sea verdad.
- **24 h, 365 días y aprendiendo (26-12-2026, decisión de Guille; manda sobre lo anterior):** se envía TODOS los días de 9:30 a 18:30 (nunca de noche). `buscar` y `seguimientos` corren cada 20 min las 24 h; `buscar` para si hay emails listos para 3 días o ya van 20 evaluadas. `tarea=aprender` (09:00, `lib/server/aprender.ts` + matemática en `lib/aprender.ts`): mide conversaciones por enfoque/señal/ciudad, reparte los emails entre enfoques (Thompson), retira el perdedor a partir de 40 envíos y escribe otro, saca lecciones con pruebas que entran en `evaluar`, mueve el ritmo (`topeDia`: +2/semana si va limpio hasta 25, −4 si hay devueltos o bajas) y repone búsquedas. Estado en `app_settings` «leads_aprendizaje». Las pausas del sistema se levantan solas a los 3 días (`solo`); `/pausa` solo con `/seguir`. `vigilar` avisa si una tarea se para o falla 3 veces. Lo que NO puede aprender: `motivoNoAuto`, candado de repetidos, cifras reales y línea de baja.
- **Coste y calidad (01-01-2027, decisión de Guille: tope de 2 $ al día):** `parse` apunta lo que cuesta cada llamada en `app_settings` «leads_gasto_<tarea>» y `cron.ts` no arranca `redactar`, `buscar`, `seguimientos` ni `aprender` si queda menos de `RESERVA_GASTO` (las respuestas a clientes y Calendly nunca se paran). Tope en la variable `LEADS_GASTO_DIA` (2). Escribe y juzga Opus 5.6; Sonnet 5.6 lee webs y puntúa empresas. Solo se propone lo que YA funciona en Fun & Tickets, sin molde fijo. Sale con 7,3 o más (8 en «solo puede ser para esta empresa»); si no llega, el texto se guarda en `auditoria.intento` y el segundo y último intento lo mejora. Probar sin guardar ni enviar: `tarea=redactar&prueba=1&id=<lead>` (`&vs=1` lo compara a ciegas con el enviado; `&juez=1` puntúa el enviado). Lanzar en serie: en paralelo el contador de gasto se pisa.
- **Pie con logo (01-01-2027):** `enviarEmail` manda texto + HTML; en el HTML la firma escrita se cambia por la de Gmail › Ajustes › Firma (`firmaGmail`, con copia de reserva). Cambiar el pie = cambiarlo en Gmail.
- **Radar (26-12-2026):** `tarea=radar` (de noche, con el reloj de `bandeja`, 3 webs por pasada, relectura a los 14 días) busca en su web y en sus reseñas señales de que el problema lo tienen ahora: empleo, quejas de organización, crecimiento (`lib/radar.ts`, sin IA → `auditoria.pista`); al evaluar, Claude la confirma (`auditoria.radar`) y el email parte de ella. Las que tienen señal se evalúan y se envían primero, y pesan más los tipos que abren conversaciones (`puntos`). Las quejas NUNCA se mencionan en el email (`NOMBRA_QUEJA` lo bloquea). También recupera, una sola vez, las de nota ≥ 70 descartadas sin email. Panel: Leads › En vivo (`lib/server/enVivo.ts`; `colaDeEnvio` es la misma cola que usa el envío; cada tarea deja su `app_settings` «leads_latido_<tarea>»), se refresca cada 20 s.
- **Revisión diaria (25-12-2026):** `tarea=diario` (08:30, con el reloj de `repartir`; también «Revisar ahora» en /novedades) → `lib/server/diario.ts`: lee todo el correo nuevo, engancha respuestas que llegan por otro hilo, saca de la lista los rebotes, pone al día la próxima acción de las fichas abiertas y guarda el informe en `app_settings` «informe_diario» (45 días) y Telegram. No escribe a clientes. Los leads sin nota (metidos a mano, como la prueba ALDIA Tours del 21-12) no reciben seguimiento automático.
