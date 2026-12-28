-- =====================================================================
-- Prontuário: autoria, histórico e ficha gravada por partes
--
-- * Evolução e anamnese guardam quem registrou, de qual conta e a que horas
--   chegou ao banco. Autor, nome e hora são do banco quando quem grava é uma
--   pessoa logada.
-- * Evolução gravada não muda de texto: cancela-se com motivo ou recebe um
--   complemento. Anamnese pode ser corrigida e a versão anterior fica guardada.
--   Nenhuma das duas se apaga; a exclusão do paciente continua levando tudo.
-- * prontuario_versoes guarda como estava antes de cada mudança em evolução,
--   anamnese, documento, tratamento e na ficha clínica. Só leitura pela API.
-- * ficha_mesclar grava só o que mudou na ficha, para duas pessoas poderem
--   trabalhar no mesmo paciente.
--
-- prontuario_versoes não tem os gatilhos comuns (updated_at, registro de
-- exclusão, modo de consulta) de propósito: ninguém a grava pela API, ela não
-- vai para o aplicativo e as tabelas de origem já têm esses gatilhos.
--
-- Depende de 20261223_acesso. Pode rodar de novo sem estragar nada.
-- =====================================================================
BEGIN;

-- Tabela presa por outra transação: desiste em vez de deixar o site esperando.
SET LOCAL lock_timeout = '15s';
-- Sem limite de tempo por comando: num banco grande a conversão passa do que o servidor deixa, e repetir falharia sempre.
SET LOCAL statement_timeout = 0;

DO $$
BEGIN
    IF to_regprocedure('public.user_tem_modulo(bigint,text)') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migration 20261223_acesso.sql.';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- 1. Colunas
--
-- profissional_id e autor_user_id não têm chave estrangeira de propósito:
-- apagar uma conta não pode mexer em quem assinou o registro.
-- ---------------------------------------------------------------------
ALTER TABLE public.paciente_evolucoes
    ADD COLUMN IF NOT EXISTS profissional_id BIGINT,
    ADD COLUMN IF NOT EXISTS autor_user_id UUID,
    ADD COLUMN IF NOT EXISTS registrado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelado_por_nome TEXT,
    ADD COLUMN IF NOT EXISTS cancelado_motivo TEXT,
    ADD COLUMN IF NOT EXISTS complemento_de UUID REFERENCES public.paciente_evolucoes(id) ON DELETE CASCADE;

ALTER TABLE public.paciente_anamneses
    ADD COLUMN IF NOT EXISTS profissional_id BIGINT,
    ADD COLUMN IF NOT EXISTS profissional_nome TEXT,
    ADD COLUMN IF NOT EXISTS editado_por_nome TEXT,
    ADD COLUMN IF NOT EXISTS autor_user_id UUID,
    ADD COLUMN IF NOT EXISTS registrado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelado_por_nome TEXT,
    ADD COLUMN IF NOT EXISTS cancelado_motivo TEXT;

COMMENT ON COLUMN public.paciente_evolucoes.registrado_em IS
    'Hora em que a linha chegou ao banco. criado_em pode ser anterior: é a hora do computador que gravou sem internet.';
COMMENT ON COLUMN public.paciente_anamneses.editado_por_nome IS
    'Quem corrigiu por último. A resposta de antes está em prontuario_versoes.';
COMMENT ON COLUMN public.paciente_anamneses.registrado_em IS
    'Hora em que a linha chegou ao banco. criado_em pode ser anterior: é a hora do computador que gravou sem internet.';

CREATE INDEX IF NOT EXISTS paciente_evolucoes_complemento_idx
    ON public.paciente_evolucoes (complemento_de) WHERE complemento_de IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. Quem assina
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.meu_nome()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT coalesce(nullif(btrim(p.nome), ''), p.usuario_email, p.email)
      FROM public.profissionais p WHERE p.user_id = auth.uid() LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.meu_nome() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.meu_nome() TO authenticated;

-- Assina a pessoa logada. O computador da clínica pode enviar pela conta de
-- uma pessoa o que outra escreveu sem internet: aí o registro continua no nome
-- de quem escreveu e diz quem enviou.
CREATE OR REPLACE FUNCTION public.prontuario_autor(
    p_paciente UUID, p_profissional BIGINT, p_nome TEXT, OUT o_id BIGINT, OUT o_nome TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clinica BIGINT;
    v_rede UUID;
    v_nome TEXT := nullif(btrim(coalesce(p_nome, '')), '');
    v_outro_id BIGINT;
    v_outro_nome TEXT;
BEGIN
    o_id := public.meu_profissional_id();
    o_nome := public.meu_nome();
    IF p_profissional IS NOT DISTINCT FROM o_id
       OR (p_profissional IS NULL AND lower(coalesce(v_nome, '')) IN ('', lower(coalesce(o_nome, '')))) THEN
        RETURN;
    END IF;

    SELECT pa.clinica_id, c.rede_id INTO v_clinica, v_rede
      FROM public.pacientes pa LEFT JOIN public.clinicas c ON c.id = pa.clinica_id
     WHERE pa.id = p_paciente;
    -- Só gente da clínica ou da rede: o nome de quem é de fora não aparece aqui.
    SELECT p.id, btrim(p.nome) INTO v_outro_id, v_outro_nome
      FROM public.profissionais p
     WHERE p.id IS DISTINCT FROM o_id
       AND (p.id = p_profissional OR (p_profissional IS NULL AND lower(btrim(p.nome)) = lower(v_nome)))
       AND EXISTS (
            SELECT 1 FROM public.profissionais_clinicas pc
              JOIN public.clinicas c ON c.id = pc.clinica_id
             WHERE pc.profissional_id = p.id
               AND (pc.clinica_id = v_clinica OR (v_rede IS NOT NULL AND c.rede_id = v_rede)))
     ORDER BY p.id LIMIT 1;

    -- Quem escreveu saiu da equipe antes de o computador enviar: vale o nome que veio.
    IF v_outro_id IS NULL AND p_profissional IS NOT NULL THEN
        v_outro_nome := v_nome;
    END IF;
    IF v_outro_nome IS NOT NULL THEN
        o_id := v_outro_id;
        o_nome := v_outro_nome || ' (enviado por ' || coalesce(o_nome, 'outra conta') || ')';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.prontuario_autor(UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;

-- Para o nome que fica ao lado de uma correção ou de um cancelamento.
CREATE OR REPLACE FUNCTION public.nome_de_quem_fez(p_nome TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT CASE WHEN lower(btrim(coalesce(p_nome, ''))) IN ('', lower(e.eu)) THEN e.eu
                ELSE btrim(p_nome) || ' (enviado por ' || e.eu || ')' END
      FROM (SELECT coalesce(public.meu_nome(), 'Conta sem perfil') AS eu) e;
$$;
REVOKE ALL ON FUNCTION public.nome_de_quem_fez(TEXT) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Evolução e anamnese: assinar, corrigir, cancelar
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prontuario_proteger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_evolucao BOOLEAN := TG_TABLE_NAME = 'paciente_evolucoes';
    v_autor RECORD;
BEGIN
    -- Servidor (o paciente que responde pelo link, manutenção): o autor é o que
    -- vier na linha; o banco só anota a hora em que ela chegou.
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        IF TG_OP = 'INSERT' THEN
            NEW.registrado_em := coalesce(NEW.registrado_em, now());
        END IF;
        RETURN coalesce(NEW, OLD);
    END IF;

    IF TG_OP = 'DELETE' THEN
        -- Paciente excluído: o que é dele vai junto.
        IF NOT EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = OLD.paciente_id) THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION '%', CASE WHEN v_evolucao
            THEN 'Evolução não se apaga. Cancele informando o motivo: o texto continua no prontuário.'
            ELSE 'Anamnese não se apaga. Cancele informando o motivo: as respostas continuam no prontuário.' END
            USING ERRCODE = 'P0001', HINT = 'cancele_em_vez_de_apagar';
    END IF;

    IF TG_OP = 'INSERT' THEN
        -- O aplicativo manda "incluir ou atualizar": se a linha já existe, quem confere é a passagem de UPDATE.
        IF v_evolucao THEN
            IF EXISTS (SELECT 1 FROM public.paciente_evolucoes e WHERE e.id = NEW.id) THEN
                RETURN NEW;
            END IF;
            IF NEW.complemento_de IS NOT NULL AND EXISTS (
                SELECT 1 FROM public.paciente_evolucoes e WHERE e.id = NEW.complemento_de AND e.paciente_id <> NEW.paciente_id
            ) THEN
                RAISE EXCEPTION 'O complemento precisa ser do mesmo paciente.' USING ERRCODE = 'P0001', HINT = 'outro_paciente';
            END IF;
        ELSIF EXISTS (SELECT 1 FROM public.paciente_anamneses a WHERE a.id = NEW.id) THEN
            RETURN NEW;
        END IF;

        SELECT * INTO v_autor FROM public.prontuario_autor(NEW.paciente_id, NEW.profissional_id, NEW.profissional_nome);
        NEW.profissional_id := v_autor.o_id;
        NEW.profissional_nome := coalesce(v_autor.o_nome, NEW.profissional_nome);
        NEW.autor_user_id := auth.uid();
        NEW.registrado_em := now();
        NEW.criado_em := least(coalesce(NEW.criado_em, now()), now());
    ELSE
        IF NEW.paciente_id IS DISTINCT FROM OLD.paciente_id THEN
            RAISE EXCEPTION 'Este registro é de outro paciente.' USING ERRCODE = 'P0001', HINT = 'outro_paciente';
        END IF;
        IF v_evolucao THEN
            IF NEW.texto IS DISTINCT FROM OLD.texto OR NEW.data IS DISTINCT FROM OLD.data
               OR NEW.complemento_de IS DISTINCT FROM OLD.complemento_de THEN
                RAISE EXCEPTION 'Evolução gravada não muda. Cancele com o motivo ou acrescente um complemento.'
                    USING ERRCODE = 'P0001', HINT = 'evolucao_imutavel';
            END IF;
        ELSIF NEW.respostas IS DISTINCT FROM OLD.respostas OR NEW.data IS DISTINCT FROM OLD.data THEN
            IF OLD.cancelado_em IS NOT NULL THEN
                RAISE EXCEPTION 'Esta anamnese foi cancelada e não muda mais.' USING ERRCODE = 'P0001', HINT = 'anamnese_cancelada';
            END IF;
            -- O aplicativo informa quem corrigiu sem internet; se foi outra pessoa, diz também quem enviou.
            NEW.editado_por_nome := public.nome_de_quem_fez(CASE WHEN NEW.editado_por_nome IS DISTINCT FROM OLD.editado_por_nome THEN NEW.editado_por_nome END);
        ELSE
            NEW.editado_por_nome := OLD.editado_por_nome;
        END IF;
        NEW.profissional_id := OLD.profissional_id;
        NEW.profissional_nome := OLD.profissional_nome;
        NEW.autor_user_id := OLD.autor_user_id;
        NEW.registrado_em := OLD.registrado_em;
        NEW.criado_em := OLD.criado_em;
        -- Cancelamento não se desfaz: reenvio de cópia antiga não traz o registro de volta.
        IF OLD.cancelado_em IS NOT NULL THEN
            NEW.cancelado_em := OLD.cancelado_em;
            NEW.cancelado_por_nome := OLD.cancelado_por_nome;
            NEW.cancelado_motivo := OLD.cancelado_motivo;
            RETURN NEW;
        END IF;
    END IF;

    IF NEW.cancelado_em IS NULL THEN
        NEW.cancelado_por_nome := NULL;
        NEW.cancelado_motivo := NULL;
        RETURN NEW;
    END IF;

    NEW.cancelado_motivo := nullif(btrim(coalesce(NEW.cancelado_motivo, '')), '');
    IF NEW.cancelado_motivo IS NULL THEN
        RAISE EXCEPTION 'Informe o motivo do cancelamento.' USING ERRCODE = 'P0001', HINT = 'motivo_obrigatorio';
    END IF;
    NEW.cancelado_em := least(NEW.cancelado_em, now());
    NEW.cancelado_por_nome := public.nome_de_quem_fez(NEW.cancelado_por_nome);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.prontuario_proteger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prontuario_proteger ON public.paciente_evolucoes;
CREATE TRIGGER trg_prontuario_proteger
    BEFORE INSERT OR UPDATE OR DELETE ON public.paciente_evolucoes
    FOR EACH ROW EXECUTE FUNCTION public.prontuario_proteger();
DROP TRIGGER IF EXISTS trg_prontuario_proteger ON public.paciente_anamneses;
CREATE TRIGGER trg_prontuario_proteger
    BEFORE INSERT OR UPDATE OR DELETE ON public.paciente_anamneses
    FOR EACH ROW EXECUTE FUNCTION public.prontuario_proteger();

-- ---------------------------------------------------------------------
-- 3b. Documento emitido pela ficha
-- ---------------------------------------------------------------------
-- Receita, atestado e contrato emitidos pela ficha: a linha de paciente_documentos com tipo "ortus/…" é a cópia do
-- que foi impresso. Ela não muda nem se apaga; cancela-se com motivo e continua no prontuário. Arquivo enviado
-- (imagem, PDF) continua podendo ser excluído.
ALTER TABLE public.paciente_documentos
    ADD COLUMN IF NOT EXISTS cancelado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelado_por_nome TEXT,
    ADD COLUMN IF NOT EXISTS cancelado_motivo TEXT;

CREATE OR REPLACE FUNCTION public.documento_emitido_proteger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    -- Preenchidos aqui: a cópia que o aplicativo reenvia pode não ter ou trazer outro valor.
    c_do_banco CONSTANT TEXT[] := ARRAY['emitido_por', 'emitido_em'];
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN coalesce(NEW, OLD);
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF coalesce(OLD.tipo, '') NOT LIKE 'ortus/%'
           OR NOT EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = OLD.paciente_id) THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'Documento emitido não se apaga. Cancele informando o motivo: a cópia continua no prontuário.'
            USING ERRCODE = 'P0001', HINT = 'cancele_em_vez_de_apagar';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF coalesce(NEW.tipo, '') NOT LIKE 'ortus/%'
           OR EXISTS (SELECT 1 FROM public.paciente_documentos d WHERE d.id = NEW.id) THEN
            RETURN NEW;
        END IF;
        NEW.criado_em := least(coalesce(NEW.criado_em, now()), now());
        NEW.meta := coalesce(NEW.meta, '{}'::jsonb) || jsonb_build_object(
            'emitido_por', public.nome_de_quem_fez(NEW.meta ->> 'emitido_por'),
            'emitido_em', NEW.criado_em);
        -- Emitido e cancelado sem internet: as duas coisas chegam juntas. O cancelamento vale se vier com o motivo.
        NEW.cancelado_motivo := nullif(btrim(coalesce(NEW.cancelado_motivo, '')), '');
        IF NEW.cancelado_em IS NULL OR NEW.cancelado_motivo IS NULL THEN
            NEW.cancelado_em := NULL; NEW.cancelado_por_nome := NULL; NEW.cancelado_motivo := NULL;
        ELSE
            NEW.cancelado_em := least(NEW.cancelado_em, now());
            NEW.cancelado_por_nome := public.nome_de_quem_fez(NEW.cancelado_por_nome);
        END IF;
        RETURN NEW;
    END IF;

    IF coalesce(OLD.tipo, '') NOT LIKE 'ortus/%' THEN
        IF coalesce(NEW.tipo, '') LIKE 'ortus/%' THEN
            RAISE EXCEPTION 'Este documento é um arquivo enviado.' USING ERRCODE = 'P0001', HINT = 'documento_imutavel';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.paciente_id IS DISTINCT FROM OLD.paciente_id OR NEW.tipo IS DISTINCT FROM OLD.tipo OR NEW.nome IS DISTINCT FROM OLD.nome
       OR NEW.storage_path IS DISTINCT FROM OLD.storage_path OR (NEW.meta - c_do_banco) IS DISTINCT FROM (OLD.meta - c_do_banco) THEN
        RAISE EXCEPTION 'Documento emitido não muda. Cancele com o motivo e emita outro.'
            USING ERRCODE = 'P0001', HINT = 'documento_imutavel';
    END IF;
    NEW.meta := OLD.meta;
    NEW.criado_em := OLD.criado_em;
    IF OLD.cancelado_em IS NOT NULL OR NEW.cancelado_em IS NULL THEN
        NEW.cancelado_em := OLD.cancelado_em;
        NEW.cancelado_por_nome := OLD.cancelado_por_nome;
        NEW.cancelado_motivo := OLD.cancelado_motivo;
        RETURN NEW;
    END IF;
    NEW.cancelado_motivo := nullif(btrim(coalesce(NEW.cancelado_motivo, '')), '');
    IF NEW.cancelado_motivo IS NULL THEN
        RAISE EXCEPTION 'Informe o motivo do cancelamento.' USING ERRCODE = 'P0001', HINT = 'motivo_obrigatorio';
    END IF;
    NEW.cancelado_em := least(NEW.cancelado_em, now());
    NEW.cancelado_por_nome := public.nome_de_quem_fez(NEW.cancelado_por_nome);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.documento_emitido_proteger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_documento_emitido_proteger ON public.paciente_documentos;
CREATE TRIGGER trg_documento_emitido_proteger
    BEFORE INSERT OR UPDATE OR DELETE ON public.paciente_documentos
    FOR EACH ROW EXECUTE FUNCTION public.documento_emitido_proteger();

-- ---------------------------------------------------------------------
-- 4. Histórico: como estava antes de cada mudança
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.prontuario_versoes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tabela TEXT NOT NULL CHECK (tabela IN (
        'pacientes', 'paciente_evolucoes', 'paciente_anamneses', 'paciente_documentos', 'paciente_tratamentos')),
    linha_id TEXT NOT NULL,
    paciente_id UUID NOT NULL REFERENCES public.pacientes(id) ON DELETE CASCADE,
    clinica_id BIGINT,
    motivo TEXT NOT NULL CHECK (motivo IN ('edicao', 'cancelamento', 'exclusao')),
    versao JSONB NOT NULL,
    autor_user_id UUID,
    autor_nome TEXT,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.prontuario_versoes IS
    'A linha como estava antes da mudança. Em "pacientes" guarda só a ficha_medica, no máximo uma vez por pessoa a cada 15 minutos.';
CREATE INDEX IF NOT EXISTS prontuario_versoes_paciente_idx ON public.prontuario_versoes (paciente_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS prontuario_versoes_linha_idx ON public.prontuario_versoes (tabela, linha_id, criado_em DESC);

ALTER TABLE public.prontuario_versoes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS prontuario_versoes_select ON public.prontuario_versoes;
CREATE POLICY prontuario_versoes_select ON public.prontuario_versoes FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.pacientes p
                    WHERE p.id = prontuario_versoes.paciente_id AND p.clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['ficha_paciente'])))));
REVOKE ALL ON TABLE public.prontuario_versoes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.prontuario_versoes TO authenticated;

-- Foto embutida no JSON vira uma marca: a versão não duplica a imagem.
CREATE OR REPLACE FUNCTION public.json_sem_imagem(p_json JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT CASE WHEN p_json::text LIKE '%"data:image/%'
                THEN regexp_replace(p_json::text, '"data:image/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+"', '"[imagem]"', 'g')::jsonb
                ELSE p_json END;
$$;
REVOKE ALL ON FUNCTION public.json_sem_imagem(JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prontuario_guardar_versao()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_antes JSONB;
    v_depois JSONB;
    v_paciente UUID;
    v_clinica BIGINT;
    v_motivo TEXT := CASE WHEN TG_OP = 'DELETE' THEN 'exclusao' ELSE 'edicao' END;
BEGIN
    IF TG_TABLE_NAME = 'pacientes' THEN
        IF coalesce(OLD.ficha_medica, '{}'::jsonb) = '{}'::jsonb OR EXISTS (
            -- A ficha se salva sozinha a cada pausa na digitação: basta como estava antes de a pessoa começar.
            SELECT 1 FROM public.prontuario_versoes v
             WHERE v.tabela = 'pacientes' AND v.linha_id = OLD.id::text
               AND v.autor_user_id IS NOT DISTINCT FROM auth.uid()
               AND v.criado_em > now() - interval '15 minutes'
        ) THEN
            RETURN NULL;
        END IF;
        v_paciente := OLD.id;
        v_clinica := OLD.clinica_id;
        v_antes := public.json_sem_imagem(jsonb_build_object('ficha_medica', OLD.ficha_medica));
    ELSE
        v_antes := to_jsonb(OLD);
        v_paciente := OLD.paciente_id;
        IF TG_OP = 'UPDATE' THEN
            v_depois := to_jsonb(NEW);
            -- O aplicativo reenvia a linha inteira: sem mudança de conteúdo não há versão.
            IF v_antes - ARRAY['updated_at', 'atualizado_em'] = v_depois - ARRAY['updated_at', 'atualizado_em'] THEN
                RETURN NULL;
            END IF;
            IF v_antes ->> 'cancelado_em' IS NULL AND v_depois ->> 'cancelado_em' IS NOT NULL THEN
                v_motivo := 'cancelamento';
            END IF;
            v_antes := public.json_sem_imagem(v_antes);
        END IF;
        SELECT p.clinica_id INTO v_clinica FROM public.pacientes p WHERE p.id = v_paciente;
        IF NOT FOUND THEN
            RETURN NULL; -- paciente excluído: o histórico vai junto
        END IF;
    END IF;

    INSERT INTO public.prontuario_versoes (tabela, linha_id, paciente_id, clinica_id, motivo, versao, autor_user_id, autor_nome)
    VALUES (TG_TABLE_NAME, OLD.id::text, v_paciente, v_clinica, v_motivo, v_antes, auth.uid(), public.meu_nome());
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.prontuario_guardar_versao() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['paciente_evolucoes', 'paciente_anamneses', 'paciente_documentos', 'paciente_tratamentos'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_prontuario_versao ON public.%I', t);
        EXECUTE format('CREATE TRIGGER trg_prontuario_versao AFTER UPDATE OR DELETE ON public.%I
                        FOR EACH ROW EXECUTE FUNCTION public.prontuario_guardar_versao()', t);
    END LOOP;
END;
$$;
DROP TRIGGER IF EXISTS trg_prontuario_versao ON public.pacientes;
CREATE TRIGGER trg_prontuario_versao
    AFTER UPDATE OF ficha_medica ON public.pacientes
    FOR EACH ROW WHEN (OLD.ficha_medica IS DISTINCT FROM NEW.ficha_medica)
    EXECUTE FUNCTION public.prontuario_guardar_versao();

-- ---------------------------------------------------------------------
-- 5. Ficha: gravar só o que mudou
--
-- p_alteracoes é uma lista aplicada em ordem, com a linha do paciente travada.
-- Cada item aponta um lugar da ficha em "caminho":
--   ["texto_livre"]                    a parte inteira;
--   ["odontograma", "16"]              um dente;
--   ["marcacoes_hof", {"id": "…"}]     um item de lista, pelo id;
-- e traz "valor", ou "remover": true, ou "incluir"/"retirar" (listas de texto).
-- "esperado" é o que a tela via antes: se o banco já tem outra coisa ali, a
-- alteração não entra e volta em "conflitos" para a pessoa decidir.
-- A mesma regra existe na tela (lib/fichaMescla) para o banco do aplicativo.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ficha_mesclar(p_paciente UUID, p_alteracoes JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    -- Partes da ficha que a tela grava. Nome fora da lista é erro de quem chamou.
    c_partes CONSTANT TEXT[] := ARRAY['odontograma', 'texto_livre', 'marcacoes_hof', 'hof_fotos',
                                      'condicoes', 'medicamentos', 'anamnese'];
    v_antes JSONB;
    v_ficha JSONB;
    v_quando TIMESTAMPTZ;
    v_conflitos JSONB := '[]'::jsonb;
    v_item JSONB;
    v_chave TEXT;
    v_passo JSONB;
    v_dente TEXT;
    v_id TEXT;
    v_parte JSONB;
    v_atual JSONB;
    v_novo JSONB;
    v_remover BOOLEAN;
BEGIN
    IF jsonb_typeof(p_alteracoes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_alteracoes) NOT BETWEEN 1 AND 1000 THEN
        RAISE EXCEPTION 'Alteração da ficha inválida.' USING ERRCODE = '22023';
    END IF;

    -- A linha fica travada até o fim: duas gravações ao mesmo tempo entram uma depois da outra. NO KEY para não
    -- segurar quem está marcando consulta ou lançando débito deste paciente.
    SELECT coalesce(p.ficha_medica, '{}'::jsonb), p.updated_at
      INTO v_antes, v_quando
      FROM public.pacientes p
     WHERE p.id = p_paciente
       FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Paciente não encontrado, ou você não pode alterar esta ficha.' USING ERRCODE = 'P0001', HINT = 'ficha_sem_acesso';
    END IF;
    -- Ficha que não é um objeto (texto ou lista solta) não tem partes: começa vazia, e a de antes vai para o histórico.
    v_ficha := CASE WHEN jsonb_typeof(v_antes) = 'object' THEN v_antes ELSE '{}'::jsonb END;

    FOR v_item IN SELECT e.valor FROM jsonb_array_elements(p_alteracoes) WITH ORDINALITY AS e(valor, ordem) ORDER BY e.ordem LOOP
        v_chave := v_item #>> '{caminho,0}';
        v_passo := v_item #> '{caminho,1}';
        IF v_chave IS NULL OR NOT (v_chave = ANY (c_partes)) OR jsonb_array_length(v_item -> 'caminho') > 2 THEN
            RAISE EXCEPTION 'Alteração da ficha inválida.' USING ERRCODE = '22023';
        END IF;
        v_parte := v_ficha -> v_chave;
        v_remover := coalesce((v_item ->> 'remover')::boolean, false);
        v_novo := CASE WHEN v_remover THEN NULL ELSE v_item -> 'valor' END;

        -- Lista de textos (condições, medicamentos): inclui e retira sem tocar no que a outra pessoa pôs.
        IF v_item ? 'incluir' OR v_item ? 'retirar' THEN
            SELECT coalesce(jsonb_agg(u.texto ORDER BY u.posicao), '[]'::jsonb) INTO v_parte
              FROM (
                SELECT DISTINCT ON (lower(btrim(t.texto))) btrim(t.texto) AS texto, t.posicao
                  FROM (
                    SELECT a.texto, a.ordem AS posicao
                      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_parte) = 'array' THEN v_parte ELSE '[]'::jsonb END)
                           WITH ORDINALITY AS a(texto, ordem)
                     WHERE NOT EXISTS (
                        SELECT 1 FROM jsonb_array_elements_text(coalesce(v_item -> 'retirar', '[]'::jsonb)) AS r(texto)
                         WHERE lower(btrim(r.texto)) = lower(btrim(a.texto)))
                    UNION ALL
                    SELECT b.texto, 1000000 + b.ordem
                      FROM jsonb_array_elements_text(coalesce(v_item -> 'incluir', '[]'::jsonb)) WITH ORDINALITY AS b(texto, ordem)
                  ) AS t
                 WHERE btrim(coalesce(t.texto, '')) <> ''
                 ORDER BY lower(btrim(t.texto)), t.posicao
              ) AS u;
            v_ficha := jsonb_set(v_ficha, ARRAY[v_chave], v_parte, true);
            CONTINUE;
        END IF;

        -- O que está gravado hoje no lugar que vai mudar.
        IF v_passo IS NULL THEN
            v_atual := v_parte;
        ELSIF jsonb_typeof(v_passo) = 'string' THEN
            v_dente := v_passo #>> '{}';
            v_atual := CASE WHEN jsonb_typeof(v_parte) = 'object' THEN v_parte -> v_dente END;
        ELSE
            v_id := v_passo ->> 'id';
            IF coalesce(v_id, '') = '' THEN
                RAISE EXCEPTION 'Alteração da ficha inválida.' USING ERRCODE = '22023';
            END IF;
            v_atual := NULL;
            IF jsonb_typeof(v_parte) = 'array' THEN
                SELECT x.valor INTO v_atual FROM jsonb_array_elements(v_parte) AS x(valor) WHERE x.valor ->> 'id' = v_id LIMIT 1;
            END IF;
        END IF;

        -- Outra pessoa mudou este lugar depois do que a tela viu: não grava por cima, devolve para a tela decidir.
        IF v_item ? 'esperado'
           AND coalesce(v_atual, 'null'::jsonb) IS DISTINCT FROM (v_item -> 'esperado') THEN
            IF coalesce(v_atual, 'null'::jsonb) IS DISTINCT FROM coalesce(v_novo, 'null'::jsonb) THEN
                v_conflitos := v_conflitos || jsonb_build_array(jsonb_build_object(
                    'caminho', v_item -> 'caminho', 'atual', coalesce(v_atual, 'null'::jsonb)));
            END IF;
            CONTINUE;
        END IF;
        IF NOT v_remover AND NOT (v_item ? 'valor') THEN
            RAISE EXCEPTION 'Alteração da ficha inválida.' USING ERRCODE = '22023';
        END IF;

        IF v_passo IS NULL THEN
            v_ficha := CASE WHEN v_remover THEN v_ficha - v_chave ELSE jsonb_set(v_ficha, ARRAY[v_chave], v_novo, true) END;
        ELSIF jsonb_typeof(v_passo) = 'string' THEN
            v_parte := CASE WHEN jsonb_typeof(v_parte) = 'object' THEN v_parte ELSE '{}'::jsonb END;
            v_parte := CASE WHEN v_remover THEN v_parte - v_dente ELSE v_parte || jsonb_build_object(v_dente, v_novo) END;
            v_ficha := jsonb_set(v_ficha, ARRAY[v_chave], v_parte, true);
        ELSE
            v_parte := CASE WHEN jsonb_typeof(v_parte) = 'array' THEN v_parte ELSE '[]'::jsonb END;
            IF v_remover THEN
                SELECT coalesce(jsonb_agg(x.valor ORDER BY x.ordem), '[]'::jsonb) INTO v_parte
                  FROM jsonb_array_elements(v_parte) WITH ORDINALITY AS x(valor, ordem)
                 WHERE x.valor ->> 'id' IS DISTINCT FROM v_id;
            ELSIF v_atual IS NULL THEN
                v_parte := v_parte || jsonb_build_array(v_novo);
            ELSE
                SELECT jsonb_agg(CASE WHEN x.valor ->> 'id' = v_id THEN v_novo ELSE x.valor END ORDER BY x.ordem) INTO v_parte
                  FROM jsonb_array_elements(v_parte) WITH ORDINALITY AS x(valor, ordem);
            END IF;
            v_ficha := jsonb_set(v_ficha, ARRAY[v_chave], v_parte, true);
        END IF;
    END LOOP;

    IF v_ficha IS DISTINCT FROM v_antes THEN
        UPDATE public.pacientes p SET ficha_medica = v_ficha WHERE p.id = p_paciente RETURNING p.updated_at INTO v_quando;
    END IF;
    RETURN jsonb_build_object('ficha', v_ficha, 'updated_at', v_quando, 'conflitos', v_conflitos);
END;
$$;
REVOKE ALL ON FUNCTION public.ficha_mesclar(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ficha_mesclar(UUID, JSONB) TO authenticated;

-- ---------------------------------------------------------------------
-- 6. Fecho
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon;

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261224_prontuario')
ON CONFLICT (id) DO NOTHING;

COMMIT;
