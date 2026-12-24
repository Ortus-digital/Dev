-- =====================================================================
-- Agenda: horário ocupado, lembrete remarcado, lista de pacientes e índices
--
-- * O banco confere se o profissional já tem consulta no horário, em qualquer
--   unidade, e recusa (hint horario_ocupado) a não ser que a pessoa tenha
--   escolhido encaixar. Cancelar, faltou, concluir e receber nunca são
--   barrados. Consulta marcada no aplicativo sem internet nunca se perde:
--   se o horário foi ocupado antes de ela chegar, entra como encaixe e quem
--   marcou e quem atende são avisados.
-- * Consulta sem duração informada usa o intervalo da agenda do profissional.
-- * Clínica de estado em outro fuso, que ainda estava no de Brasília, passa
--   para o dela (uma vez só); a que nasce ou muda de estado já fica no certo.
-- * Consulta que muda de dia, de hora, de unidade ou de paciente volta a
--   receber lembrete, e só a clínica da consulta marca o lembrete dela.
-- * Quem entra, sai ou é desligado da clínica tem a agenda do Google acertada,
--   e a consulta de quem perdeu a conexão aparece como não enviada.
-- * Chamar de novo a mesma consulta no mesmo dia repete a senha.
-- * Resposta do suporte vira aviso para quem da clínica escreveu.
-- * Lista de pacientes com busca no banco (sem acento, por nome, CPF ou
--   telefone), a etapa de entrega das próteses e os índices que faltavam.
--
-- Depende de 20261223_acesso, 20261224_prontuario e 20261225_dinheiro.
-- Pode rodar de novo sem estragar nada.
-- =====================================================================
BEGIN;

-- Tabela presa por outra transação: desiste em vez de deixar o site esperando.
SET LOCAL lock_timeout = '15s';
-- Sem limite de tempo por comando: num banco grande a conversão passa do que o servidor deixa, e repetir falharia sempre.
SET LOCAL statement_timeout = 0;

DO $$
BEGIN
    IF to_regprocedure('public.debito_receber(bigint,numeric,numeric,jsonb,text,text,numeric,timestamptz)') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migration 20261225_dinheiro.sql.';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- 1. Horário ocupado e encaixe
-- ---------------------------------------------------------------------
ALTER TABLE public.agendamentos ADD COLUMN IF NOT EXISTS encaixe BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN public.agendamentos.encaixe IS 'O horário já estava ocupado e a consulta foi marcada mesmo assim.';

-- Sem padrão fixo: quem não informa recebe o intervalo do profissional (gatilho abaixo).
ALTER TABLE public.agendamentos ALTER COLUMN duracao_minutos DROP DEFAULT;

-- agendamentos nasceu no painel do Supabase, e o tipo da coluna não está em nenhuma migration. DOUBLE PRECISION recebe
-- qualquer tipo de número (smallint, integer, bigint, numeric) sem conversão escrita em cada chamada.
CREATE OR REPLACE FUNCTION public.agenda_minutos(p_minutos DOUBLE PRECISION)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT CASE WHEN coalesce(p_minutos, 0) < 5 THEN 60 ELSE least(p_minutos, 720)::integer END;
$$;

-- Marcada, atendida ou fiado ocupam o horário; cancelada, falta e débito lançado à mão, não.
CREATE OR REPLACE FUNCTION public.agenda_ocupa(p_status TEXT, p_tipo TEXT, p_observacoes TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT coalesce(p_status, 'agendado') NOT IN ('cancelado', 'faltou', 'falta')
       AND p_tipo IS DISTINCT FROM 'debito_manual' AND p_observacoes IS DISTINCT FROM 'Débito manual';
$$;
REVOKE ALL ON FUNCTION public.agenda_minutos(DOUBLE PRECISION), public.agenda_ocupa(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- O fuso do estado: a mesma lista de lib/fusoDoEstado.ts, que a tela usa quando o CEP preenche o endereço.
CREATE OR REPLACE FUNCTION public.fuso_do_estado(p_uf TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT CASE WHEN upper(btrim(p_uf)) = 'AC' THEN 'America/Rio_Branco'
                WHEN upper(btrim(p_uf)) IN ('AM', 'MS', 'MT', 'RO', 'RR') THEN 'America/Manaus'
                ELSE 'America/Sao_Paulo' END;
$$;

-- Clínica criada em qualquer tela, ou que muda de estado, fica no fuso de lá: é por ele que o lembrete diz a hora ao
-- paciente. O fuso que a pessoa escolher depois, sem mudar o estado, vale.
CREATE OR REPLACE FUNCTION public.clinicas_fuso_do_estado()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_certo TEXT := public.fuso_do_estado(NEW.uf);
BEGIN
    IF nullif(btrim(coalesce(NEW.uf, '')), '') IS NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF coalesce(nullif(btrim(NEW.fuso_horario), ''), 'America/Sao_Paulo') = 'America/Sao_Paulo' THEN
            NEW.fuso_horario := v_certo;
        END IF;
    ELSIF NEW.uf IS DISTINCT FROM OLD.uf AND NEW.fuso_horario IS NOT DISTINCT FROM OLD.fuso_horario
          -- Recife, Fortaleza e Bahia marcam a mesma hora de São Paulo: quem está numa delas não precisa mudar.
          AND (v_certo <> 'America/Sao_Paulo' OR NEW.fuso_horario IN ('America/Manaus', 'America/Rio_Branco')) THEN
        NEW.fuso_horario := v_certo;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fuso_do_estado(TEXT), public.clinicas_fuso_do_estado() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_clinicas_fuso_do_estado ON public.clinicas;
CREATE TRIGGER trg_clinicas_fuso_do_estado
    BEFORE INSERT OR UPDATE OF uf ON public.clinicas
    FOR EACH ROW EXECUTE FUNCTION public.clinicas_fuso_do_estado();

CREATE OR REPLACE FUNCTION public.agendamentos_conferir_horario()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_atual public.agendamentos;
    v_fim TIMESTAMPTZ;
    v_limite INTEGER;
    v_juntas INTEGER;
    v_nesta_unidade BOOLEAN;
BEGIN
    -- O aplicativo antigo manda a linha inteira, com nulo no que não conhece: vale o que já está no banco ou o padrão.
    IF TG_OP = 'INSERT' THEN
        SELECT * INTO v_atual FROM public.agendamentos a WHERE a.id = NEW.id;
    ELSE
        v_atual := OLD;
    END IF;
    NEW.encaixe := coalesce(NEW.encaixe, v_atual.encaixe, false);
    NEW.parte_indice := coalesce(NEW.parte_indice, v_atual.parte_indice, 0);
    NEW.parte_total := coalesce(NEW.parte_total, v_atual.parte_total, 1);
    IF coalesce(NEW.duracao_minutos, 0) <= 0 THEN
        NEW.duracao_minutos := coalesce(v_atual.duracao_minutos,
            (SELECT h.intervalo_minutos FROM public.profissionais_horarios h
              WHERE h.profissional_id = NEW.profissional_id AND h.clinica_id = NEW.clinica_id AND h.intervalo_minutos BETWEEN 5 AND 720), 60);
    END IF;
    IF TG_OP = 'INSERT' AND v_atual.id IS NOT NULL THEN
        RETURN NEW; -- "incluir ou atualizar" de linha que já existe: a passagem de UPDATE confere
    END IF;

    -- Só consulta que ainda vai acontecer, gravada por uma pessoa. Rotina do servidor e manutenção passam.
    IF coalesce(auth.role(), '') <> 'authenticated' OR NEW.profissional_id IS NULL OR NEW.data_hora IS NULL
       OR coalesce(NEW.status, 'agendado') IN ('concluido', 'fiado')
       OR NOT public.agenda_ocupa(NEW.status, NEW.tipo_registro, NEW.observacoes) THEN
        RETURN NEW;
    END IF;
    -- Continua no mesmo lugar (ou encurtou) e já ocupava o horário: nada a conferir.
    IF TG_OP = 'UPDATE'
       AND NEW.data_hora IS NOT DISTINCT FROM OLD.data_hora
       AND public.agenda_minutos(NEW.duracao_minutos) <= public.agenda_minutos(OLD.duracao_minutos)
       AND NEW.profissional_id IS NOT DISTINCT FROM OLD.profissional_id
       AND public.agenda_ocupa(OLD.status, OLD.tipo_registro, OLD.observacoes) THEN
        RETURN NEW;
    END IF;

    -- A resposta sobre o horário é para quem grava nesta clínica e escolheu alguém da rede. Para os outros vale a recusa
    -- que vem em seguida (a do profissional de fora ou a da policy), igual com o horário livre ou ocupado.
    IF (TG_OP = 'INSERT' OR NEW.clinica_id IS DISTINCT FROM OLD.clinica_id OR NEW.profissional_id IS DISTINCT FROM OLD.profissional_id)
       AND NOT (public.user_tem_algum_modulo(NEW.clinica_id, ARRAY['agenda', 'ficha_paciente', 'financeiro', 'inteligencia'])
                AND EXISTS (SELECT 1 FROM public.profissionais_clinicas pc
                              JOIN public.clinicas dele ON dele.id = pc.clinica_id
                              JOIN public.clinicas desta ON desta.id = dele.id OR desta.rede_id = dele.rede_id
                             WHERE pc.profissional_id = NEW.profissional_id AND desta.id = NEW.clinica_id)) THEN
        RETURN NEW;
    END IF;

    -- Duas pessoas marcando para o mesmo profissional ao mesmo tempo entram uma depois da outra.
    PERFORM pg_advisory_xact_lock(hashtextextended('agenda:' || NEW.profissional_id::text, 0));

    v_fim := NEW.data_hora + make_interval(mins => public.agenda_minutos(NEW.duracao_minutos));
    SELECT greatest(coalesce(max(h.limite_simultaneo), 1), 1) INTO v_limite
      FROM public.profissionais_horarios h
     WHERE h.profissional_id = NEW.profissional_id AND h.clinica_id = NEW.clinica_id;

    -- O maior número de consultas acontecendo juntas dentro do período pedido: duas em sequência contam uma.
    WITH cruzam AS (
        SELECT a.data_hora AS ini, a.data_hora + make_interval(mins => public.agenda_minutos(a.duracao_minutos)) AS fim, a.clinica_id
          FROM public.agendamentos a
         WHERE a.profissional_id = NEW.profissional_id
           AND a.id IS DISTINCT FROM NEW.id
           AND a.data_hora < v_fim
           AND a.data_hora > NEW.data_hora - interval '720 minutes'
           AND public.agenda_ocupa(a.status, a.tipo_registro, a.observacoes)
    ), instantes AS (
        SELECT NEW.data_hora AS t UNION SELECT c.ini FROM cruzam c WHERE c.ini > NEW.data_hora
    )
    SELECT coalesce(max((SELECT count(*) FROM cruzam c WHERE c.ini <= i.t AND c.fim > i.t)), 0),
           coalesce((SELECT bool_or(c.clinica_id = NEW.clinica_id) FROM cruzam c WHERE c.fim > NEW.data_hora), true)
      INTO v_juntas, v_nesta_unidade
      FROM instantes i;

    IF v_juntas < v_limite THEN
        NEW.encaixe := false; -- o horário está livre: o encaixe de antes não vale para o lugar novo
        RETURN NEW;
    END IF;
    IF NEW.encaixe THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' AND NEW.id < 0 THEN
        -- Número negativo é de consulta marcada no aplicativo de Windows. Ela já existe no computador da clínica
        -- e talvez para o paciente: recusar aqui seria perdê-la. Entra como encaixe, com aviso.
        NEW.encaixe := true;
        INSERT INTO public.notificacoes (user_id, titulo, mensagem, tipo)
        SELECT DISTINCT x.quem, 'Consulta marcada sem internet caiu em horário ocupado',
               'A consulta de ' || coalesce((SELECT p.nome FROM public.pacientes p WHERE p.id = NEW.paciente_id), 'paciente')
               || ' em ' || to_char(NEW.data_hora AT TIME ZONE coalesce(
                      (SELECT nullif(c.fuso_horario, '') FROM public.clinicas c WHERE c.id = NEW.clinica_id), 'America/Sao_Paulo'), 'DD/MM "às" HH24:MI')
               || ' entrou como encaixe porque o horário já estava ocupado. Confira a agenda.', 'agenda'
          FROM (VALUES (auth.uid()), ((SELECT p.user_id FROM public.profissionais p WHERE p.id = NEW.profissional_id))) AS x(quem)
         WHERE x.quem IS NOT NULL;
        RETURN NEW;
    END IF;
    RAISE EXCEPTION '%', CASE WHEN v_nesta_unidade
        THEN 'Este profissional já tem consulta neste horário.'
        ELSE 'Este profissional já tem consulta neste horário em outra unidade.' END
        USING ERRCODE = 'P0001', HINT = 'horario_ocupado';
END;
$$;
REVOKE ALL ON FUNCTION public.agendamentos_conferir_horario() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_agendamentos_conferir_horario ON public.agendamentos;
CREATE TRIGGER trg_agendamentos_conferir_horario
    BEFORE INSERT OR UPDATE ON public.agendamentos
    FOR EACH ROW EXECUTE FUNCTION public.agendamentos_conferir_horario();

-- Dados antigos (uma vez só).
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.ortus_schema_migrations WHERE id = '20261226_agenda_e_indices') THEN
        RETURN;
    END IF;
    -- Horário de atendimento que só existe na configuração da clínica (versões antigas) passa para a tabela que o banco lê.
    INSERT INTO public.profissionais_horarios (profissional_id, clinica_id, inicio, fim, intervalo_minutos, limite_simultaneo, dias_semana, observacoes)
    SELECT p.id, c.clinica_id, (c.valor ->> 'inicio')::time, (c.valor ->> 'fim')::time,
           CASE WHEN c.valor ->> 'intervalo' ~ '^\d{1,3}$' AND (c.valor ->> 'intervalo')::int >= 5 THEN (c.valor ->> 'intervalo')::int ELSE 30 END,
           CASE WHEN c.valor ->> 'limiteSimultaneo' ~ '^\d{1,2}$' THEN greatest((c.valor ->> 'limiteSimultaneo')::int, 1) ELSE 1 END,
           c.valor -> 'dias', nullif(c.valor ->> 'observacoes', '')
      FROM public.configuracoes_clinica c
      JOIN public.profissionais p ON c.chave = 'horario_profissional_' || p.id
     WHERE jsonb_typeof(c.valor -> 'dias') = 'object'
       AND c.valor ->> 'inicio' ~ '^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$' AND c.valor ->> 'fim' ~ '^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$'
       AND EXISTS (SELECT 1 FROM public.profissionais_clinicas pc WHERE pc.profissional_id = p.id AND pc.clinica_id = c.clinica_id)
    ON CONFLICT (profissional_id, clinica_id) DO NOTHING;

    -- Nenhuma tela deixava escolher a duração: 60 era só o padrão da coluna. A consulta que ainda vai acontecer passa a
    -- ocupar o intervalo da agenda do profissional, que é o espaço que a tela já respeitava ao marcar.
    UPDATE public.agendamentos a SET duracao_minutos = h.intervalo_minutos
      FROM public.profissionais_horarios h
     WHERE h.profissional_id = a.profissional_id AND h.clinica_id = a.clinica_id
       AND a.data_hora > now() AND coalesce(a.status, 'agendado') = 'agendado' AND a.grupo_id IS NULL
       AND a.duracao_minutos = 60 AND h.intervalo_minutos BETWEEN 5 AND 59;

    -- Toda clínica nascia com o fuso de Brasília, e o lembrete dizia ao paciente a hora de lá. As de estado em outro
    -- fuso que nunca mexeram no campo passam para o do estado. Quem já escolheu outro fica como está.
    UPDATE public.clinicas c SET fuso_horario = public.fuso_do_estado(c.uf)
     WHERE public.fuso_do_estado(c.uf) <> 'America/Sao_Paulo'
       AND coalesce(nullif(btrim(c.fuso_horario), ''), 'America/Sao_Paulo') = 'America/Sao_Paulo';

    -- Marca de lembrete gravada em clínica que não é a da consulta: a da mesma rede acompanha a consulta, a de outra sai,
    -- senão o paciente ficaria sem o aviso.
    UPDATE public.lembretes_agenda l SET clinica_id = a.clinica_id
      FROM public.agendamentos a JOIN public.clinicas da ON da.id = a.clinica_id
     WHERE a.id = l.agendamento_id AND l.clinica_id <> a.clinica_id
       AND EXISTS (SELECT 1 FROM public.clinicas dl WHERE dl.id = l.clinica_id AND dl.rede_id = da.rede_id);
    DELETE FROM public.lembretes_agenda l USING public.agendamentos a
     WHERE a.id = l.agendamento_id AND l.clinica_id <> a.clinica_id;
END;
$$;

-- ---------------------------------------------------------------------
-- 2. Lembrete: de quem é a marca, e quando a consulta volta a receber;
--    mensagem com carimbo
-- ---------------------------------------------------------------------
ALTER TABLE public.lembretes_agenda ADD COLUMN IF NOT EXISTS lote TEXT;
COMMENT ON COLUMN public.lembretes_agenda.lote IS
    'Resumo do lote de e-mails em que este lembrete foi entregue ao provedor. Só o servidor grava e lê: serve para retomar um envio sem repetir.';

-- A marca diz que o paciente já foi avisado, e vale uma por consulta e canal. Por isso só a clínica da consulta a põe.
CREATE OR REPLACE FUNCTION public.lembretes_agenda_conferir()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clinica BIGINT;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN NEW;
    END IF;
    SELECT a.clinica_id INTO v_clinica FROM public.agendamentos a WHERE a.id = NEW.agendamento_id;
    IF v_clinica IS DISTINCT FROM NEW.clinica_id THEN
        IF NOT EXISTS (SELECT 1 FROM public.clinicas a JOIN public.clinicas b ON b.rede_id = a.rede_id WHERE a.id = v_clinica AND b.id = NEW.clinica_id) THEN
            RAISE EXCEPTION 'A consulta não é desta clínica.' USING ERRCODE = 'P0001', HINT = 'outra_clinica';
        END IF;
        NEW.clinica_id := v_clinica; -- mudou de unidade dentro da rede: a marca vai junto
    END IF;
    NEW.lote := CASE WHEN TG_OP = 'UPDATE' THEN OLD.lote END;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lembretes_agenda_conferir() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_lembretes_agenda_conferir ON public.lembretes_agenda;
CREATE TRIGGER trg_lembretes_agenda_conferir
    BEFORE INSERT OR UPDATE ON public.lembretes_agenda
    FOR EACH ROW EXECUTE FUNCTION public.lembretes_agenda_conferir();

-- Mudou o dia, a hora, a unidade ou o paciente: quem vem à consulta ainda não recebeu o lembrete certo.
CREATE OR REPLACE FUNCTION public.agendamentos_remarcado()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM public.lembretes_agenda l WHERE l.agendamento_id = NEW.id;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.agendamentos_remarcado() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_agendamentos_remarcado ON public.agendamentos;
CREATE TRIGGER trg_agendamentos_remarcado
    AFTER UPDATE OF data_hora, clinica_id, paciente_id ON public.agendamentos
    FOR EACH ROW WHEN (OLD.data_hora IS DISTINCT FROM NEW.data_hora OR OLD.clinica_id IS DISTINCT FROM NEW.clinica_id
                       OR OLD.paciente_id IS DISTINCT FROM NEW.paciente_id)
    EXECUTE FUNCTION public.agendamentos_remarcado();

-- Mensagem do WhatsApp entregue ou lida ganha carimbo novo e chega aos outros computadores.
DROP TRIGGER IF EXISTS trg_updated_at ON public.whatsapp_mensagens;
CREATE TRIGGER trg_updated_at
    BEFORE UPDATE ON public.whatsapp_mensagens
    FOR EACH ROW EXECUTE FUNCTION public.tocar_updated_at();

-- ---------------------------------------------------------------------
-- 3. Google: entrou, saiu ou foi desligado da clínica; a fila de quem perdeu a
--    conexão; a senha da chamada; o aviso do suporte
--
-- As consultas futuras dessa pessoa voltam para a fila. Quem envia
-- (lib/googleAgenda.ts) confere o vínculo de novo e põe ou tira cada evento da
-- agenda dela.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.google_enfileirar_vinculo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_prof BIGINT;
BEGIN
    IF TG_TABLE_NAME = 'profissionais' THEN
        v_prof := NEW.id;
    ELSIF TG_OP = 'DELETE' THEN
        v_prof := OLD.profissional_id;
    ELSE
        v_prof := NEW.profissional_id;
    END IF;
    INSERT INTO public.google_fila (agendamento_id, clinica_id)
    SELECT a.id, a.clinica_id
      FROM public.agendamentos a
     WHERE a.profissional_id = v_prof
       AND a.data_hora > now()
       AND coalesce(a.status, '') <> 'cancelado'
       AND EXISTS (SELECT 1 FROM public.google_conexoes g WHERE g.profissional_id = v_prof);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.google_enfileirar_vinculo() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_google_vinculo ON public.profissionais_clinicas;
CREATE TRIGGER trg_google_vinculo
    AFTER INSERT OR DELETE ON public.profissionais_clinicas
    FOR EACH ROW EXECUTE FUNCTION public.google_enfileirar_vinculo();

DROP TRIGGER IF EXISTS trg_google_ativo ON public.profissionais;
CREATE TRIGGER trg_google_ativo
    AFTER UPDATE OF ativo ON public.profissionais
    FOR EACH ROW WHEN (OLD.ativo IS DISTINCT FROM NEW.ativo)
    EXECUTE FUNCTION public.google_enfileirar_vinculo();

-- O que mudou na agenda (redefine a de 20261203): vai para a fila também a consulta de quem ligou o Google e teve o
-- acesso retirado lá. Quem envia marca a falha com o motivo, e a agenda avisa que a consulta não foi ao Google. Quem
-- desligou por aqui não tem mais conexão, e a consulta dele não entra.
CREATE OR REPLACE FUNCTION public.google_enfileirar_agendamento()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_id BIGINT;
    v_clinica BIGINT;
    v_profs BIGINT[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_id := OLD.id;
        v_clinica := OLD.clinica_id;
        v_profs := ARRAY[OLD.profissional_id];
    ELSE
        -- Débito manual não é consulta.
        IF NEW.tipo_registro = 'debito_manual' OR NEW.observacoes = 'Débito manual' THEN
            RETURN NEW;
        END IF;
        IF TG_OP = 'UPDATE'
           AND NEW.data_hora IS NOT DISTINCT FROM OLD.data_hora
           AND NEW.duracao_minutos IS NOT DISTINCT FROM OLD.duracao_minutos
           AND NEW.profissional_id IS NOT DISTINCT FROM OLD.profissional_id
           AND NEW.paciente_id IS NOT DISTINCT FROM OLD.paciente_id
           AND NEW.procedimento IS NOT DISTINCT FROM OLD.procedimento
           AND (coalesce(NEW.status, '') = 'cancelado') = (coalesce(OLD.status, '') = 'cancelado') THEN
            RETURN NEW;
        END IF;
        v_id := NEW.id;
        v_clinica := NEW.clinica_id;
        v_profs := CASE WHEN TG_OP = 'UPDATE' THEN ARRAY[NEW.profissional_id, OLD.profissional_id] ELSE ARRAY[NEW.profissional_id] END;
    END IF;

    IF EXISTS (SELECT 1 FROM public.google_conexoes g WHERE g.profissional_id = ANY (v_profs))
       OR EXISTS (SELECT 1 FROM public.google_eventos e WHERE e.agendamento_id = v_id AND e.estado <> 'removido') THEN
        INSERT INTO public.google_fila (agendamento_id, clinica_id) VALUES (v_id, v_clinica);
    END IF;
    RETURN coalesce(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.google_enfileirar_agendamento() FROM PUBLIC, anon, authenticated;

-- Chamada na TV (redefine a de 20261202): a senha criada para uma consulta é dela até o fim do dia. Chamar de novo, em
-- outra sala ou porque o paciente não ouviu, repete o número que ele tem na mão.
CREATE OR REPLACE FUNCTION public.chamadas_preparar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rede UUID;
    v_fuso TEXT;
    v_paciente RECORD;
    v_modo TEXT;
    v_partes TEXT[];
BEGIN
    SELECT c.rede_id, coalesce(nullif(c.fuso_horario, ''), 'America/Sao_Paulo') INTO v_rede, v_fuso
      FROM public.clinicas c WHERE c.id = NEW.clinica_id;

    IF NEW.agendamento_id IS NOT NULL THEN
        SELECT a.paciente_id INTO NEW.paciente_id
          FROM public.agendamentos a
         WHERE a.id = NEW.agendamento_id
           AND (a.clinica_id = NEW.clinica_id OR EXISTS (
                SELECT 1 FROM public.clinicas b WHERE b.id = a.clinica_id AND v_rede IS NOT NULL AND b.rede_id = v_rede));
        IF NEW.paciente_id IS NULL THEN
            RAISE EXCEPTION 'O agendamento não é desta clínica.' USING ERRCODE = 'P0001';
        END IF;
    END IF;

    v_modo := coalesce(
        (SELECT cc.valor ->> 'mostrar' FROM public.configuracoes_clinica cc
          WHERE cc.clinica_id = NEW.clinica_id AND cc.chave = 'chamada_tv' LIMIT 1),
        'nome');

    IF NEW.paciente_id IS NOT NULL THEN
        SELECT p.nome, p.clinica_id INTO v_paciente FROM public.pacientes p WHERE p.id = NEW.paciente_id;
        IF v_paciente.clinica_id IS NULL OR (v_paciente.clinica_id <> NEW.clinica_id AND NOT EXISTS (
            SELECT 1 FROM public.clinicas b WHERE b.id = v_paciente.clinica_id AND v_rede IS NOT NULL AND b.rede_id = v_rede)) THEN
            RAISE EXCEPTION 'O paciente não é desta clínica.' USING ERRCODE = 'P0001';
        END IF;
        IF v_modo = 'senha' AND NEW.senha IS NULL THEN
            -- Duas salas chamando a mesma consulta no mesmo instante: a segunda espera e acha o número da primeira.
            PERFORM pg_advisory_xact_lock(hashtextextended('chamada:' || NEW.clinica_id::text, 0));
            SELECT c.senha INTO NEW.senha FROM public.chamadas c
             WHERE c.clinica_id = NEW.clinica_id AND c.senha IS NOT NULL AND c.paciente_id = NEW.paciente_id
               AND c.agendamento_id IS NOT DISTINCT FROM NEW.agendamento_id
               AND c.created_at >= date_trunc('day', now() AT TIME ZONE v_fuso) AT TIME ZONE v_fuso
             ORDER BY c.created_at DESC LIMIT 1;
            IF NEW.senha IS NULL THEN
                NEW.senha := public.chamada_proxima_senha(NEW.clinica_id);
            END IF;
        END IF;
        IF v_modo = 'senha' THEN
            NEW.nome_exibicao := NULL;
        ELSE
            v_partes := regexp_split_to_array(btrim(coalesce(v_paciente.nome, '')), '\s+');
            NEW.nome_exibicao := initcap(lower(v_partes[1]))
                || CASE WHEN array_length(v_partes, 1) > 1
                        THEN ' ' || upper(left(v_partes[array_length(v_partes, 1)], 1)) || '.'
                        ELSE '' END;
        END IF;
    ELSE
        NEW.nome_exibicao := NULL;
    END IF;

    NEW.local := nullif(btrim(coalesce(NEW.local, '')), '');
    IF coalesce(auth.role(), '') = 'authenticated' THEN
        NEW.chamado_por := public.meu_profissional_id();
        NEW.created_at := now();
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.chamadas_preparar() FROM PUBLIC, anon, authenticated;
-- Paciente excluído leva as chamadas dele. A chave só esvaziava o paciente, e a chamada feita pelo nome, que não tem
-- senha, não aceita ficar sem ele: a exclusão era recusada.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.chamadas'::regclass AND conname = 'chamadas_paciente_id_fkey' AND confdeltype <> 'c') THEN
        ALTER TABLE public.chamadas DROP CONSTRAINT chamadas_paciente_id_fkey,
            ADD CONSTRAINT chamadas_paciente_id_fkey FOREIGN KEY (paciente_id) REFERENCES public.pacientes(id) ON DELETE CASCADE;
    END IF;
END;
$$;

-- Resposta do suporte vira aviso em Mensagens para quem da clínica escreveu nos últimos 30 dias e ainda trabalha nela.
-- Um por vez: só volta a avisar depois que alguém da clínica leu a conversa. (Redefine a de 20261201_conversas; os
-- carimbos são os mesmos.)
CREATE OR REPLACE FUNCTION public.suporte_mensagens_carimbar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clinica BIGINT;
    v_avisar BOOLEAN;
BEGIN
    SELECT c.clinica_id, NEW.lado = 'ortus' AND (c.ultima_da_ortus_em IS NULL OR coalesce(c.clinica_leu_ate >= c.ultima_da_ortus_em, false))
      INTO v_clinica, v_avisar
      FROM public.suporte_conversas c WHERE c.id = NEW.conversa_id FOR UPDATE;
    UPDATE public.suporte_conversas
       SET ultima_mensagem_em = NEW.created_at,
           ultima_da_clinica_em = CASE WHEN NEW.lado = 'clinica' THEN NEW.created_at ELSE ultima_da_clinica_em END,
           ultima_da_ortus_em = CASE WHEN NEW.lado = 'ortus' THEN NEW.created_at ELSE ultima_da_ortus_em END,
           clinica_leu_ate = CASE WHEN NEW.lado = 'clinica' THEN NEW.created_at ELSE clinica_leu_ate END,
           ortus_leu_ate = CASE WHEN NEW.lado = 'ortus' THEN NEW.created_at ELSE ortus_leu_ate END
     WHERE id = NEW.conversa_id;
    IF v_avisar THEN
        INSERT INTO public.notificacoes (user_id, titulo, mensagem, tipo)
        SELECT DISTINCT m.autor_user_id, 'O suporte do Ortus respondeu', 'Abra Ajuda e toque em Ver a resposta do suporte.', 'mensagem'
          FROM public.suporte_mensagens m
          JOIN public.profissionais p ON p.user_id = m.autor_user_id AND coalesce(p.ativo, true)
          JOIN public.profissionais_clinicas pc ON pc.profissional_id = p.id AND pc.clinica_id = v_clinica
         WHERE m.conversa_id = NEW.conversa_id AND m.lado = 'clinica' AND m.created_at > now() - interval '30 days';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.suporte_mensagens_carimbar() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Lista e busca de pacientes
-- ---------------------------------------------------------------------
-- Minúsculas e sem acento, igual a semAcento (lib/textoBusca.ts). Texto só com
-- letras simples não passa pela parte cara. Sem SET search_path de propósito:
-- com ele o Postgres não embute a função na consulta, e a busca em 20 mil nomes
-- leva seis vezes mais; aqui só há função do próprio Postgres.
-- Mudou esta conta? Refaça o índice pacientes_busca_idx.
CREATE OR REPLACE FUNCTION public.texto_busca(p_texto TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT CASE WHEN octet_length(p_texto) = char_length(p_texto) THEN lower(p_texto)
                ELSE lower(regexp_replace(normalize(coalesce(p_texto, ''), NFD), '[\u0300-\u036f]', '', 'g')) END;
$$;
REVOKE ALL ON FUNCTION public.texto_busca(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.texto_busca(TEXT) TO authenticated, service_role;

-- security_invoker: cada pessoa vê pela lista o mesmo que veria nas tabelas.
DROP VIEW IF EXISTS public.v_pacientes_lista;
CREATE VIEW public.v_pacientes_lista
WITH (security_invoker = true)
AS
SELECT
    p.id, p.created_at, p.clinica_id, p.nome, p.telefone, p.email, p.cpf, p.foto_url, p.plano_id,
    c.nome AS clinica_nome,
    pl.tipo AS plano_tipo,
    CASE WHEN pl.id IS NULL OR pl.tipo = 'particular' THEN 'Particular' ELSE pl.nome END AS plano_rotulo,
    -- O começo do nome: um texto inteiro colado ali não caberia no índice.
    public.texto_busca(left(p.nome, 200)) AS nome_busca,
    regexp_replace(coalesce(p.telefone, ''), '\D', '', 'g') AS telefone_digitos,
    regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') AS cpf_digitos,
    -- LIMIT 1 em vez de EXISTS: com EXISTS o Postgres pode ler a agenda inteira da clínica para mostrar 50 linhas.
    CASE
        WHEN (SELECT a.id FROM public.agendamentos a
               WHERE a.paciente_id = p.id AND a.data_hora > now() AND coalesce(a.status, 'agendado') = 'agendado'
               LIMIT 1) IS NOT NULL THEN 'agendado'
        WHEN (SELECT a.id FROM public.agendamentos a
               WHERE a.paciente_id = p.id AND a.tipo_registro IS DISTINCT FROM 'debito_manual'
                 AND a.observacoes IS DISTINCT FROM 'Débito manual'
               LIMIT 1) IS NOT NULL THEN 'ativo'
        ELSE 'novo'
    END AS situacao,
    (SELECT a.data_hora FROM public.agendamentos a
      WHERE a.paciente_id = p.id AND a.status IN ('concluido', 'fiado')
        AND a.tipo_registro IS DISTINCT FROM 'debito_manual' AND a.observacoes IS DISTINCT FROM 'Débito manual'
      ORDER BY a.data_hora DESC LIMIT 1) AS ultima_consulta,
    (deve.paciente_id IS NOT NULL) AS tem_debito,
    pendente.procedimentos AS procedimentos_pendentes
FROM public.pacientes p
LEFT JOIN public.clinicas c ON c.id = p.clinica_id
LEFT JOIN public.planos pl ON pl.id = p.plano_id
-- Estas duas são filtros, e filtro olha a clínica inteira: o conjunto se calcula uma vez. Consulta que não usa a
-- coluna não paga por ela (uma linha por paciente: o Postgres tira a junção).
LEFT JOIN (
    SELECT a.paciente_id FROM public.agendamentos a WHERE a.status = 'fiado' AND a.paciente_id IS NOT NULL
    UNION
    SELECT d.paciente_id FROM public.paciente_debitos d WHERE d.status = 'pendente'
) deve ON deve.paciente_id = p.id
LEFT JOIN (
    SELECT t.paciente_id, public.texto_busca(string_agg(t.procedimento, ' | ')) AS procedimentos
      FROM public.paciente_tratamentos t
     WHERE coalesce(t.status, '') NOT IN ('concluido', 'cancelado')
     GROUP BY t.paciente_id
) pendente ON pendente.paciente_id = p.id;
REVOKE ALL ON public.v_pacientes_lista FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.v_pacientes_lista TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Próteses: a etapa de entrega é uma marca da coluna, não o título dela
-- ---------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'kanban_colunas' AND column_name = 'exige_provas') THEN
        ALTER TABLE public.kanban_colunas ADD COLUMN exige_provas BOOLEAN NOT NULL DEFAULT false;
        UPDATE public.kanban_colunas SET exige_provas = true WHERE lower(btrim(titulo)) = 'finalizado / entregue';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- 6. Índices que faltavam
--
-- Chave estrangeira sem índice faz o banco ler a tabela inteira para excluir
-- um paciente, uma consulta ou um tratamento; clínica e data são os filtros
-- de todas as telas de lista.
-- ---------------------------------------------------------------------
-- A ordem da lista de Pacientes (a mesma expressão de nome_busca) e o filtro por clínica.
CREATE INDEX IF NOT EXISTS pacientes_busca_idx ON public.pacientes (clinica_id, public.texto_busca(left(nome, 200)), id);
CREATE INDEX IF NOT EXISTS agendamentos_fiado_idx ON public.agendamentos (clinica_id, data_hora) WHERE status = 'fiado';
-- A última consulta de cada paciente (ultima_consulta da lista): a condição é a mesma da vista, para nem abrir a tabela.
CREATE INDEX IF NOT EXISTS agendamentos_visitas_idx ON public.agendamentos (paciente_id, data_hora DESC) INCLUDE (clinica_id)
    WHERE status IN ('concluido', 'fiado') AND tipo_registro IS DISTINCT FROM 'debito_manual' AND observacoes IS DISTINCT FROM 'Débito manual';
CREATE INDEX IF NOT EXISTS despesas_clinica_data_idx ON public.despesas (clinica_id, data);
CREATE INDEX IF NOT EXISTS paciente_tratamentos_clinica_idx ON public.paciente_tratamentos (clinica_id, status);
CREATE INDEX IF NOT EXISTS paciente_debitos_agendamento_idx ON public.paciente_debitos (agendamento_id) WHERE agendamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS paciente_debitos_tratamento_idx ON public.paciente_debitos (tratamento_id) WHERE tratamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS comissoes_lancamentos_paciente_idx ON public.comissoes_lancamentos (paciente_id) WHERE paciente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS comissoes_lancamentos_agendamento_idx ON public.comissoes_lancamentos (agendamento_id) WHERE agendamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS comissoes_lancamentos_regra_idx ON public.comissoes_lancamentos (regra_id) WHERE regra_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orcamento_itens_tratamento_idx ON public.orcamento_itens (tratamento_id) WHERE tratamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orcamento_contatos_so_paciente_idx ON public.orcamento_contatos (paciente_id);
CREATE INDEX IF NOT EXISTS tarefas_paciente_idx ON public.tarefas (paciente_id) WHERE paciente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS anamnese_links_paciente_idx ON public.anamnese_links (paciente_id);
CREATE INDEX IF NOT EXISTS anamneses_paciente_idx ON public.anamneses (paciente_id);
CREATE INDEX IF NOT EXISTS anexos_paciente_idx ON public.anexos (paciente_id);
CREATE INDEX IF NOT EXISTS prontuarios_paciente_idx ON public.prontuarios (paciente_id);
CREATE INDEX IF NOT EXISTS chamadas_paciente_idx ON public.chamadas (paciente_id) WHERE paciente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS chamadas_agendamento_idx ON public.chamadas (agendamento_id) WHERE agendamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS whatsapp_agendadas_paciente_idx ON public.whatsapp_agendadas (paciente_id) WHERE paciente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS whatsapp_envios_paciente_idx ON public.whatsapp_envios (paciente_id) WHERE paciente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS kanban_colunas_clinica_idx ON public.kanban_colunas (clinica_id);
CREATE INDEX IF NOT EXISTS kanban_cartoes_clinica_idx ON public.kanban_cartoes (clinica_id);
CREATE INDEX IF NOT EXISTS kanban_cartoes_coluna_idx ON public.kanban_cartoes (coluna_id);
CREATE INDEX IF NOT EXISTS kanban_cartoes_paciente_idx ON public.kanban_cartoes (paciente_id) WHERE paciente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS google_eventos_profissional_idx ON public.google_eventos (profissional_id);

-- ---------------------------------------------------------------------
-- 7. Fecho
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon;

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261226_agenda_e_indices')
ON CONFLICT (id) DO NOTHING;

COMMIT;
