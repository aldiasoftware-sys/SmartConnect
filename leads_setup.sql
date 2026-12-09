-- =====================================================================
-- ALDIA LEADS · buscar, cualificar y cerrar clientes (09-12-2026)
-- Ejecutar en Supabase → SQL Editor (ya trae su política «Solo equipo»).
-- Se puede ejecutar varias veces.
--
-- leads           una empresa (de Google Maps, la web, Discord o a mano) con su nota 0-100
-- lead_mensajes   todo lo que se escribe o se recibe: borradores, enviados, respuestas
-- lead_busquedas  la cola de búsquedas (sector × zona) que recorre el buscador de noche
-- =====================================================================

CREATE TABLE IF NOT EXISTS leads (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  fuente           TEXT NOT NULL DEFAULT 'google_maps',   -- google_maps · web · discord · linkedin · manual
  place_id         TEXT UNIQUE,                            -- Google Places (evita repetidos)
  empresa          TEXT NOT NULL,
  sector           TEXT,                                   -- turismo · citas · servicios
  tipo             TEXT,                                   -- p. ej. «free tour», «fisioterapia»
  ciudad           TEXT,
  direccion        TEXT,
  web              TEXT,
  dominio          TEXT,
  telefono         TEXT,
  whatsapp         TEXT,
  email            TEXT,                                   -- el elegido para escribir
  emails           JSONB NOT NULL DEFAULT '[]',            -- todos los encontrados en su web
  linkedin_url     TEXT,
  contacto_nombre  TEXT,
  contacto_cargo   TEXT,
  rating           NUMERIC,
  resenas          INTEGER,
  nota             INTEGER,                                -- 0-100: encaje con ALDIA
  motivo           TEXT,                                   -- por qué esa nota, en una frase
  senales          JSONB NOT NULL DEFAULT '[]',            -- [{señal, prueba}]
  servicio         TEXT,                                   -- automatizacion · agentes · apps · webs · saas
  gancho           TEXT,                                   -- el detalle concreto con el que abrimos
  valor_estimado   NUMERIC,                                -- € del primer proyecto
  etapa            TEXT NOT NULL DEFAULT 'encontrado'
                   CHECK (etapa IN ('encontrado','descartado','cualificado','pendiente','contactado',
                                    'respondio','reunion','propuesta','ganado','perdido','baja')),
  proxima_accion   TEXT,
  proxima_fecha    DATE,
  gmail_thread_id  TEXT,
  ultimo_envio     TIMESTAMPTZ,
  ultima_respuesta TIMESTAMPTZ,
  seguimientos     INTEGER NOT NULL DEFAULT 0,
  notas            TEXT,
  auditoria        JSONB                                   -- lo que se leyó de su web (para revisar la nota)
);
CREATE INDEX IF NOT EXISTS leads_etapa_idx ON leads (etapa);
CREATE INDEX IF NOT EXISTS leads_nota_idx ON leads (nota DESC);
CREATE INDEX IF NOT EXISTS leads_dominio_idx ON leads (dominio);

CREATE TABLE IF NOT EXISTS lead_mensajes (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  lead_id          UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  canal            TEXT NOT NULL CHECK (canal IN ('email','linkedin','whatsapp','llamada','nota')),
  direccion        TEXT NOT NULL CHECK (direccion IN ('saliente','entrante')),
  tipo             TEXT,                                   -- primero · seguimiento1 · seguimiento2 · respuesta
  asunto           TEXT,
  cuerpo           TEXT NOT NULL,
  estado           TEXT NOT NULL DEFAULT 'borrador'
                   CHECK (estado IN ('borrador','enviado','descartado','recibido','error')),
  clasificacion    TEXT,                                   -- entrantes: interesado · pregunta · mas_adelante · no · baja · automatico
  enviado_at       TIMESTAMPTZ,
  gmail_message_id TEXT,
  telegram_msg_id  BIGINT,
  aprobado_por     TEXT,
  error            TEXT
);
CREATE INDEX IF NOT EXISTS lead_mensajes_lead_idx ON lead_mensajes (lead_id, created_at);
CREATE INDEX IF NOT EXISTS lead_mensajes_estado_idx ON lead_mensajes (estado);
CREATE UNIQUE INDEX IF NOT EXISTS lead_mensajes_gmail_idx ON lead_mensajes (gmail_message_id) WHERE gmail_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS lead_busquedas (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  sector           TEXT NOT NULL,
  consulta         TEXT NOT NULL,                          -- lo que se busca en Google Maps
  zona             TEXT NOT NULL,
  prioridad        INTEGER NOT NULL DEFAULT 5,
  estado           TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','en_curso','hecho','pausada')),
  page_token       TEXT,
  encontrados      INTEGER NOT NULL DEFAULT 0,
  cualificados     INTEGER NOT NULL DEFAULT 0,
  hecho_at         TIMESTAMPTZ,
  UNIQUE (consulta, zona)
);

-- updated_at automático
CREATE OR REPLACE FUNCTION leads_touch() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
DROP TRIGGER IF EXISTS leads_touch ON leads;
CREATE TRIGGER leads_touch BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION leads_touch();

ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_mensajes ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_busquedas ENABLE ROW LEVEL SECURITY;

-- Primeras búsquedas: sector A (turismo y actividades) y B (negocios con citas), Comunidad de Madrid primero.
INSERT INTO lead_busquedas (sector, consulta, zona, prioridad) VALUES
  ('turismo', 'empresa de tours y excursiones', 'Madrid', 1),
  ('turismo', 'free tour', 'Madrid', 1),
  ('turismo', 'excursiones de un día desde Madrid', 'Madrid', 1),
  ('turismo', 'actividades turísticas y experiencias', 'Toledo', 2),
  ('turismo', 'visitas guiadas', 'Segovia', 2),
  ('turismo', 'empresa de turismo activo', 'Sierra de Guadarrama', 2),
  ('turismo', 'empresa de tours', 'Barcelona', 3),
  ('turismo', 'empresa de tours', 'Sevilla', 3),
  ('turismo', 'empresa de excursiones', 'Valencia', 3),
  ('turismo', 'empresa de tours', 'Granada', 3),
  ('turismo', 'empresa de tours', 'Málaga', 3),
  ('turismo', 'escape room', 'Madrid', 4),
  ('citas', 'clínica de fisioterapia', 'Madrid', 1),
  ('citas', 'centro de estética', 'Madrid', 2),
  ('citas', 'clínica dental', 'Madrid', 2),
  ('citas', 'centro de psicología', 'Madrid', 2),
  ('citas', 'academia de idiomas', 'Madrid', 3),
  ('citas', 'centro de pilates', 'Madrid', 3),
  ('citas', 'clínica veterinaria', 'Madrid', 3),
  ('citas', 'clínica de fisioterapia', 'Alcalá de Henares', 2),
  ('citas', 'clínica de fisioterapia', 'Getafe', 3),
  ('citas', 'clínica de fisioterapia', 'Alcobendas', 3)
ON CONFLICT (consulta, zona) DO NOTHING;



-- Política «Solo equipo» para estas 3 tablas (lo mismo que hace seguridad_rls.sql, sin tocar las demás)
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['leads','lead_mensajes','lead_busquedas'] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS "Solo equipo" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Solo equipo" ON public.%I FOR ALL TO authenticated USING (public.is_team()) WITH CHECK (public.is_team())', t);
  END LOOP;
END $$;

SELECT tablename, policyname FROM pg_policies WHERE tablename IN ('leads','lead_mensajes','lead_busquedas');
