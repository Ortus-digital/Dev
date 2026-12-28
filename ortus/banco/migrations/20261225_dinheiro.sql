-- =====================================================================
-- Dinheiro: recebimento, débito em partes, orçamento desfeito e comissão
--
-- * A consulta lembra do tratamento e do orçamento que a cobrem e das formas
--   de pagamento. O débito ganha vencimento, parcela, taxa, valor líquido,
--   profissional e a situação "cancelado".
-- * O dia em que o dinheiro entrou é do banco quando a tela não informa.
--   Consulta ou débito que deixa de estar pago não guarda pagamento.
-- * Recebimento só se desfaz por quem diz que está desfazendo (estornado_em).
--   Consulta com cobrança em Débitos não muda de situação nem se exclui antes
--   de a cobrança ser cancelada lá.
-- * Orçamento aprovado só sai dessa situação quando a aprovação é desfeita, e
--   os itens dele não mudam. Desfazer deixa na ficha o tratamento que já teve
--   consulta atendida. Aprovar de novo leva o valor novo para a ficha e para a
--   comissão.
-- * Valor recebido que muda ou sai do caixa fica na auditoria: quanto era,
--   quanto ficou, quem mudou e quando.
-- * O que falta de um débito é conta do banco: valor original menos o que já
--   foi separado em partes e parcelas. Vale também quando dois computadores
--   sem internet recebem partes do mesmo débito.
-- * A dívida não cresce por causa de duas gravações do mesmo dinheiro. Vale a
--   primeira que chega ao banco; a que não cabe no que ainda falta é recusada
--   com frase (debitos_caber). Consulta tem uma cobrança só, e cobrança, parte
--   e parcela são sempre do mesmo paciente.
-- * debito_receber, debito_parcelar, consulta_virar_debito e
--   orcamento_desfazer_aprovacao mexem em mais de uma linha de uma vez.
-- * A comissão nasce no banco, uma por origem e regra: consulta recebida,
--   débito recebido, tratamento concluído, orçamento aprovado. Desfez, a
--   comissão pendente é cancelada; se já tinha sido paga, entra a diferença
--   como valor negativo a descontar. A tela não grava mais comissão.
-- * Lançamento feito ou corrigido numa versão antiga do site ou do aplicativo
--   traz a taxa num JSON da clínica: o banco a leva para as colunas.
--
-- Depende de 20261223_acesso e 20261224_prontuario. Pode rodar de novo sem
-- estragar nada: a conversão dos dados antigos só acontece na primeira vez.
-- =====================================================================
BEGIN;

-- Tabela presa por outra transação: desiste em vez de deixar o site esperando.
SET LOCAL lock_timeout = '15s';
-- Sem limite de tempo por comando: num banco grande a conversão passa do que o servidor deixa, e repetir falharia sempre.
SET LOCAL statement_timeout = 0;

DO $$
BEGIN
    IF to_regprocedure('public.user_tem_algum_modulo(bigint,text[])') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migration 20261223_acesso.sql.';
    END IF;
    IF to_regprocedure('public.meu_nome()') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migration 20261224_prontuario.sql.';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- 1. Colunas
-- ---------------------------------------------------------------------
ALTER TABLE public.agendamentos
    ADD COLUMN IF NOT EXISTS tratamento_id UUID REFERENCES public.paciente_tratamentos(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS orcamento_id UUID REFERENCES public.orcamentos(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS formas JSONB,
    ADD COLUMN IF NOT EXISTS estornado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS estorno_motivo TEXT,
    ADD COLUMN IF NOT EXISTS estornado_por_nome TEXT;
COMMENT ON COLUMN public.agendamentos.orcamento_id IS 'Orçamento aprovado que cobre esta consulta: o valor é cobrado por ele e a consulta vale 0 no caixa.';
COMMENT ON COLUMN public.agendamentos.formas IS 'Lista das formas de pagamento: [{valor, valor_liquido, taxa_id, taxa_nome, taxa_percentual}].';

ALTER TABLE public.paciente_debitos
    ADD COLUMN IF NOT EXISTS vencimento DATE,
    ADD COLUMN IF NOT EXISTS valor_original NUMERIC(12, 2),
    ADD COLUMN IF NOT EXISTS valor_liquido NUMERIC(12, 2),
    ADD COLUMN IF NOT EXISTS taxa_id TEXT,
    ADD COLUMN IF NOT EXISTS taxa_nome TEXT,
    ADD COLUMN IF NOT EXISTS taxa_percentual NUMERIC(5, 2),
    ADD COLUMN IF NOT EXISTS formas JSONB,
    ADD COLUMN IF NOT EXISTS profissional_id BIGINT REFERENCES public.profissionais(id) ON DELETE SET NULL,
    -- Sem chave estrangeira: quem confere é debitos_caber, porque a origem tem de ser um débito do mesmo paciente.
    ADD COLUMN IF NOT EXISTS origem_debito_id BIGINT,
    ADD COLUMN IF NOT EXISTS parcela INTEGER,
    ADD COLUMN IF NOT EXISTS parcelas INTEGER,
    ADD COLUMN IF NOT EXISTS cancelado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelado_motivo TEXT,
    ADD COLUMN IF NOT EXISTS estornado_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS estorno_motivo TEXT,
    ADD COLUMN IF NOT EXISTS cancelado_por_nome TEXT,
    ADD COLUMN IF NOT EXISTS estornado_por_nome TEXT;
COMMENT ON COLUMN public.paciente_debitos.valor_original IS
    'Valor antes de separar partes e parcelas. Preenchido, o valor do débito pendente é calculado pelo banco.';
ALTER TABLE public.paciente_debitos DROP CONSTRAINT IF EXISTS paciente_debitos_status_check;
ALTER TABLE public.paciente_debitos ADD CONSTRAINT paciente_debitos_status_check
    CHECK (status IN ('pendente', 'pago', 'cancelado'));

ALTER TABLE public.despesas
    ADD COLUMN IF NOT EXISTS data_pagamento DATE,
    ADD COLUMN IF NOT EXISTS status_anterior TEXT,
    ADD COLUMN IF NOT EXISTS forma_pagamento TEXT,
    ADD COLUMN IF NOT EXISTS taxa_id TEXT,
    ADD COLUMN IF NOT EXISTS taxa_nome TEXT,
    ADD COLUMN IF NOT EXISTS taxa_percentual NUMERIC(5, 2),
    ADD COLUMN IF NOT EXISTS valor_liquido NUMERIC(12, 2);
ALTER TABLE public.despesas ALTER COLUMN status SET DEFAULT 'concluido';

ALTER TABLE public.comissoes_lancamentos
    ADD COLUMN IF NOT EXISTS origem TEXT,
    ADD COLUMN IF NOT EXISTS origem_id TEXT,
    ADD COLUMN IF NOT EXISTS gatilho TEXT,
    ADD COLUMN IF NOT EXISTS competencia DATE,
    ADD COLUMN IF NOT EXISTS pago_por TEXT;
ALTER TABLE public.comissoes_lancamentos DROP CONSTRAINT IF EXISTS comissoes_lancamentos_origem_check;
ALTER TABLE public.comissoes_lancamentos ADD CONSTRAINT comissoes_lancamentos_origem_check
    CHECK (origem IS NULL OR origem IN ('agendamento', 'debito', 'tratamento', 'orcamento', 'ajuste'));
-- A comissão guarda o número da regra de que nasceu mesmo depois de a regra ser excluída: sem ele o banco não saberia que
-- aquela origem já tem a comissão dela.
DO $$
DECLARE
    v_chave TEXT;
BEGIN
    FOR v_chave IN SELECT conname FROM pg_constraint
                    WHERE contype = 'f' AND conrelid = 'public.comissoes_lancamentos'::regclass AND confrelid = 'public.comissoes_regras'::regclass LOOP
        EXECUTE format('ALTER TABLE public.comissoes_lancamentos DROP CONSTRAINT %I', v_chave);
    END LOOP;
END;
$$;
COMMENT ON COLUMN public.comissoes_lancamentos.regra_id IS 'Regra que gerou a comissão. Pode já ter sido excluída.';
COMMENT ON COLUMN public.comissoes_lancamentos.competencia IS 'Dia (de Brasília) a que a comissão pertence: o do recebimento, da conclusão ou da aprovação.';

-- ---------------------------------------------------------------------
-- 2. Dados antigos (uma vez só)
-- ---------------------------------------------------------------------
-- O JSON antigo foi escrito por várias versões da tela: número ou data que não
-- cabe fica de fora, sem parar o resto.
CREATE OR REPLACE FUNCTION public.numero_possivel(p_texto TEXT, p_maximo NUMERIC)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT CASE WHEN p_texto ~ '^\d{1,12}(\.\d+)?$' THEN
        CASE WHEN round(p_texto::numeric, 2) <= p_maximo THEN round(p_texto::numeric, 2) END
    END;
$$;
REVOKE ALL ON FUNCTION public.numero_possivel(TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION pg_temp.data_possivel(p_texto TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
AS $$
BEGIN
    RETURN CASE WHEN p_texto ~ '^\d{4}-\d{2}-\d{2}' THEN p_texto::timestamptz END;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.ortus_schema_migrations WHERE id = '20261225_dinheiro') THEN
        RETURN;
    END IF;

    -- Taxa, forma e cancelamento que só existiam no JSON lancamentos_meta da clínica.
    CREATE TEMP TABLE meta_antiga ON COMMIT DROP AS
    SELECT c.clinica_id, e.key AS chave, e.value AS dado
      FROM public.configuracoes_clinica c
     CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(c.valor) = 'object' THEN c.valor ELSE '{}'::jsonb END) e
     WHERE c.chave = 'lancamentos_meta' AND jsonb_typeof(e.value) = 'object';

    UPDATE public.agendamentos a SET
        valor_liquido = public.numero_possivel(m.dado ->> 'valor_liquido', 9999999999),
        valor_bruto = coalesce(a.valor_bruto, public.numero_possivel(m.dado ->> 'valor_bruto', 9999999999)),
        taxa_id = coalesce(a.taxa_id, m.dado ->> 'taxa_id'),
        taxa_nome = coalesce(a.taxa_nome, m.dado ->> 'taxa_nome', m.dado ->> 'forma_label'),
        taxa_percentual = coalesce(a.taxa_percentual, public.numero_possivel(m.dado ->> 'taxa_percentual', 100)),
        formas = coalesce(a.formas, CASE WHEN jsonb_typeof(m.dado -> 'formas') = 'array' THEN m.dado -> 'formas' END)
      FROM meta_antiga m
     WHERE m.chave = 'ag_' || a.id AND m.clinica_id = a.clinica_id
       AND a.status = 'concluido' AND a.valor_liquido IS NULL
       AND public.numero_possivel(m.dado ->> 'valor_liquido', 9999999999) IS NOT NULL;

    UPDATE public.despesas d SET
        forma_pagamento = coalesce(d.forma_pagamento, m.dado ->> 'forma_label', m.dado ->> 'taxa_nome'),
        taxa_id = coalesce(d.taxa_id, m.dado ->> 'taxa_id'),
        taxa_nome = coalesce(d.taxa_nome, m.dado ->> 'taxa_nome'),
        taxa_percentual = coalesce(d.taxa_percentual, public.numero_possivel(m.dado ->> 'taxa_percentual', 100)),
        valor_liquido = coalesce(d.valor_liquido, public.numero_possivel(m.dado ->> 'valor_liquido', 9999999999))
      FROM meta_antiga m
     WHERE m.chave = 'manual_' || d.id AND m.clinica_id = d.clinica_id;

    UPDATE public.despesas d SET
        status = 'cancelado', status_anterior = coalesce(d.status_anterior, d.status),
        motivo_cancelamento = coalesce(d.motivo_cancelamento, m.dado ->> 'motivo'),
        cancelado_em = coalesce(d.cancelado_em, pg_temp.data_possivel(m.dado ->> 'cancelado_em'), now())
      FROM meta_antiga m
     WHERE m.chave = 'man_' || d.id AND m.clinica_id = d.clinica_id
       AND m.dado ->> 'status' = 'cancelado' AND d.status IS DISTINCT FROM 'cancelado';

    -- Comissão antiga ganha o mês a que pertence e, quando veio de uma consulta, a origem. A repetida da mesma
    -- consulta e da mesma regra que ainda não foi paga é cancelada. Sem situação é a pagar: vazia, ninguém a via.
    UPDATE public.comissoes_lancamentos l SET
        status = coalesce(l.status, 'pendente'),
        competencia = coalesce(l.competencia, (coalesce(l.created_at, now()) AT TIME ZONE 'America/Sao_Paulo')::date),
        gatilho = coalesce(l.gatilho, (SELECT r.gatilho FROM public.comissoes_regras r WHERE r.id = l.regra_id));
    WITH repetidas AS (
        SELECT l.id, row_number() OVER (PARTITION BY l.agendamento_id, l.regra_id
                                        ORDER BY (l.status = 'pago') DESC, l.created_at, l.id) AS ordem
          FROM public.comissoes_lancamentos l
         WHERE l.origem IS NULL AND l.agendamento_id IS NOT NULL AND l.regra_id IS NOT NULL
           AND l.status <> 'cancelado'
           AND coalesce(l.gatilho, 'debito_recebido') = 'debito_recebido'
    )
    UPDATE public.comissoes_lancamentos l SET
        origem = CASE WHEN r.ordem = 1 THEN 'agendamento' END,
        origem_id = CASE WHEN r.ordem = 1 THEN l.agendamento_id::text END,
        gatilho = 'debito_recebido',
        status = CASE WHEN r.ordem > 1 AND l.status = 'pendente' THEN 'cancelado' ELSE l.status END,
        descricao = CASE WHEN r.ordem > 1 AND l.status = 'pendente' THEN 'Repetida: ' || coalesce(l.descricao, 'comissão') ELSE l.descricao END
      FROM repetidas r WHERE r.id = l.id;

    -- Situação que as telas não conhecem some das listas e não aceita baixa.
    UPDATE public.despesas SET status = CASE lower(btrim(status)) WHEN 'pendente' THEN 'andamento' WHEN 'cancelada' THEN 'cancelado' ELSE 'concluido' END
     WHERE status IS NULL OR status NOT IN ('concluido', 'andamento', 'cancelado');
    UPDATE public.despesas SET tipo = CASE lower(btrim(tipo)) WHEN 'receita' THEN 'entrada' ELSE 'saida' END
     WHERE tipo IS NULL OR lower(btrim(tipo)) IN ('receita', 'despesa', '');
    -- Débito sem clínica não entra no caixa de ninguém: vale a do paciente.
    UPDATE public.paciente_debitos d SET clinica_id = p.clinica_id
      FROM public.pacientes p WHERE p.id = d.paciente_id AND d.clinica_id IS NULL;

    -- Regra "orçamento aprovado" não gerava nada até aqui. Fica desligada para ninguém ser surpreendido:
    -- quem quiser usar liga de novo em Equipe.
    UPDATE public.comissoes_regras SET ativo = false WHERE gatilho = 'orcamento_aprovado' AND coalesce(ativo, true);
END;
$$;
DROP FUNCTION pg_temp.data_possivel(TEXT);

-- A conversão acima roda uma vez só, e as versões antigas do site e do aplicativo continuam uns dias no ar. Elas gravam
-- a taxa do lançamento manual em lancamentos_meta, nunca nas colunas. As de agora não gravam esse JSON: os três
-- gatilhos abaixo só agem por versão antiga.

-- Lançamento é de quem tem o Financeiro. Na versão antiga a recepção também grava este JSON, inteiro, ao receber uma
-- consulta: a parte dos lançamentos fica como está no banco, porque é dela que os dois gatilhos tiram o líquido.
CREATE OR REPLACE FUNCTION public.lancamentos_meta_do_financeiro()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_velho JSONB := CASE WHEN TG_OP = 'UPDATE' AND jsonb_typeof(OLD.valor) = 'object' THEN OLD.valor ELSE '{}'::jsonb END;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' OR public.user_tem_modulo(NEW.clinica_id, 'financeiro')
       -- "Incluir ou atualizar" de linha que já existe: a passagem de UPDATE confere.
       OR (TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM public.configuracoes_clinica c WHERE c.clinica_id = NEW.clinica_id AND c.chave = NEW.chave)) THEN
        RETURN NEW;
    END IF;
    SELECT coalesce(jsonb_object_agg(x.key, x.value), '{}'::jsonb) INTO NEW.valor
      FROM (SELECT * FROM jsonb_each(CASE WHEN jsonb_typeof(NEW.valor) = 'object' THEN NEW.valor ELSE '{}'::jsonb END) n WHERE n.key !~ '^man(ual)?_'
            UNION ALL
            SELECT * FROM jsonb_each(v_velho) v WHERE v.key ~ '^man(ual)?_') x;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lancamentos_meta_do_financeiro() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_lancamentos_meta_do_financeiro ON public.configuracoes_clinica;
CREATE TRIGGER trg_lancamentos_meta_do_financeiro
    BEFORE INSERT OR UPDATE ON public.configuracoes_clinica
    FOR EACH ROW WHEN (NEW.chave = 'lancamentos_meta') EXECUTE FUNCTION public.lancamentos_meta_do_financeiro();

CREATE OR REPLACE FUNCTION public.lancamentos_meta_para_colunas()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_novo JSONB := CASE WHEN jsonb_typeof(NEW.valor) = 'object' THEN NEW.valor ELSE '{}'::jsonb END;
    v_velho JSONB := CASE WHEN TG_OP = 'UPDATE' AND jsonb_typeof(OLD.valor) = 'object' THEN OLD.valor ELSE '{}'::jsonb END;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN NULL; -- cópia de segurança e manutenção trazem as colunas certas
    END IF;
    -- O que mudou no JSON. O valor cheio tem de ser o da linha: se o lançamento ainda vem atrás, quem acerta é o outro gatilho.
    UPDATE public.despesas d SET
        forma_pagamento = coalesce(m.dado ->> 'forma_label', m.dado ->> 'taxa_nome'), taxa_id = m.dado ->> 'taxa_id', taxa_nome = m.dado ->> 'taxa_nome',
        taxa_percentual = public.numero_possivel(m.dado ->> 'taxa_percentual', 100), valor_liquido = public.numero_possivel(m.dado ->> 'valor_liquido', 9999999999)
      FROM (SELECT CASE WHEN e.key ~ '^manual_-?\d{1,18}$' THEN substr(e.key, 8)::bigint END AS id, e.value AS dado
              FROM jsonb_each(v_novo) e WHERE e.value IS DISTINCT FROM v_velho -> e.key AND jsonb_typeof(e.value) = 'object') m
     WHERE d.id = m.id AND d.clinica_id = NEW.clinica_id
       AND coalesce(public.numero_possivel(m.dado ->> 'valor_bruto', 9999999999), d.valor::numeric) = d.valor::numeric;
    -- Saiu do JSON logo depois de a linha ser gravada: a pessoa tirou a forma e a taxa. Fora disso, sumir não quer dizer
    -- nada, porque o aplicativo antigo manda o JSON inteiro, sem o que outros gravaram depois.
    UPDATE public.despesas d SET forma_pagamento = NULL, taxa_id = NULL, taxa_nome = NULL, taxa_percentual = NULL, valor_liquido = NULL
      FROM (SELECT CASE WHEN e.key ~ '^manual_-?\d{1,18}$' THEN substr(e.key, 8)::bigint END AS id, e.value AS dado
              FROM jsonb_each(v_velho) e WHERE NOT v_novo ? e.key AND jsonb_typeof(e.value) = 'object') m
     WHERE d.id = m.id AND d.clinica_id = NEW.clinica_id AND d.updated_at > now() - interval '1 minute'
       AND d.valor_liquido IS NOT DISTINCT FROM public.numero_possivel(m.dado ->> 'valor_liquido', 9999999999);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.lancamentos_meta_para_colunas() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_lancamentos_meta_para_colunas ON public.configuracoes_clinica;
CREATE TRIGGER trg_lancamentos_meta_para_colunas
    AFTER INSERT OR UPDATE ON public.configuracoes_clinica
    FOR EACH ROW WHEN (NEW.chave = 'lancamentos_meta') EXECUTE FUNCTION public.lancamentos_meta_para_colunas();

-- O aplicativo antigo manda a configuração antes do lançamento: quando o valor muda e ninguém diz o líquido novo, a
-- linha procura o JSON que acabou de chegar. Sem ele, a taxa que ela já tinha vale para o valor novo.
CREATE OR REPLACE FUNCTION public.despesas_liquido_da_versao_antiga()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    m JSONB;
    v_bruto NUMERIC;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' OR (TG_OP = 'UPDATE' AND NEW.valor IS NOT DISTINCT FROM OLD.valor)
       OR (NEW.valor_liquido, NEW.forma_pagamento, NEW.taxa_id, NEW.taxa_percentual) IS DISTINCT FROM (OLD.valor_liquido, OLD.forma_pagamento, OLD.taxa_id, OLD.taxa_percentual) THEN
        RETURN NEW;
    END IF;
    SELECT c.valor -> ('manual_' || NEW.id) INTO m FROM public.configuracoes_clinica c
     WHERE c.clinica_id = NEW.clinica_id AND c.chave = 'lancamentos_meta' AND (TG_OP = 'INSERT' OR c.updated_at >= OLD.updated_at);
    v_bruto := public.numero_possivel(m ->> 'valor_bruto', 9999999999);
    IF jsonb_typeof(m) = 'object' AND (v_bruto = NEW.valor::numeric OR (TG_OP = 'INSERT' AND v_bruto IS NULL)) THEN
        NEW.forma_pagamento := coalesce(m ->> 'forma_label', m ->> 'taxa_nome');
        NEW.taxa_id := m ->> 'taxa_id';
        NEW.taxa_nome := m ->> 'taxa_nome';
        NEW.taxa_percentual := public.numero_possivel(m ->> 'taxa_percentual', 100);
        NEW.valor_liquido := public.numero_possivel(m ->> 'valor_liquido', 9999999999);
    ELSIF OLD.valor_liquido IS NOT NULL AND OLD.valor > 0 THEN
        NEW.valor_liquido := CASE WHEN OLD.valor_liquido = round(OLD.valor::numeric * (1 - OLD.taxa_percentual / 100), 2)
            THEN round(NEW.valor::numeric * (1 - OLD.taxa_percentual / 100), 2)
            -- Taxa repassada ou recebimento em várias formas: a mesma proporção.
            ELSE round(NEW.valor::numeric * OLD.valor_liquido / OLD.valor::numeric, 2) END;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.despesas_liquido_da_versao_antiga() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_despesas_liquido_da_versao_antiga ON public.despesas;
CREATE TRIGGER trg_despesas_liquido_da_versao_antiga
    BEFORE INSERT OR UPDATE ON public.despesas
    FOR EACH ROW EXECUTE FUNCTION public.despesas_liquido_da_versao_antiga();

-- ---------------------------------------------------------------------
-- 3. Consulta: vínculo com o tratamento e o orçamento, e o dia do pagamento
-- ---------------------------------------------------------------------
-- Quanto a consulta cobra do paciente: valor menos desconto, nunca negativo, como na tela.
CREATE OR REPLACE FUNCTION public.consulta_cobra(a public.agendamentos)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$ SELECT round(greatest(0, coalesce(a.valor_final::numeric, a.valor::numeric)), 2) $$;

-- Quanto dinheiro mora na própria consulta: o que entrou no caixa por ela ou o fiado que ainda se deve. Zero quando o
-- valor está em Débitos ou no orçamento, e enquanto ela não foi atendida.
CREATE OR REPLACE FUNCTION public.consulta_guarda(a public.agendamentos)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT greatest(0, CASE a.status
        WHEN 'concluido' THEN coalesce(a.valor_liquido::numeric, a.valor_final::numeric, a.valor::numeric)
        WHEN 'fiado' THEN coalesce(a.valor_final::numeric, a.valor::numeric) END);
$$;

-- As formas de pagamento contam de quanto era a conta que a pessoa viu: somam o valor cheio ou, com a taxa repassada, o
-- que ficou para a clínica. Sem formas (versão antiga) ou com número ilegível não há o que comparar.
CREATE OR REPLACE FUNCTION public.formas_fecham(p_formas JSONB, p_valor NUMERIC)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT coalesce((
        SELECT abs(sum(f.cheio) - p_valor) < 0.02 OR abs(sum(f.liquido) - p_valor) < 0.02
          FROM (SELECT public.numero_possivel(x ->> 'valor', 9999999999) AS cheio,
                       public.numero_possivel(coalesce(x ->> 'valor_liquido', x ->> 'valor'), 9999999999) AS liquido
                  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_formas) = 'array' THEN p_formas ELSE '[]'::jsonb END) x) f
        HAVING count(*) > 0 AND count(f.cheio) = count(*) AND count(f.liquido) = count(*)), true);
$$;
REVOKE ALL ON FUNCTION public.consulta_cobra(public.agendamentos) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consulta_guarda(public.agendamentos) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.formas_fecham(JSONB, NUMERIC) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.agendamentos_conferir_pagamento()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_antes TEXT;
    v_paciente UUID;
    v_recebe BOOLEAN;
    v_mudou_preco BOOLEAN;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        v_antes := OLD.status;
    ELSIF EXISTS (SELECT 1 FROM public.agendamentos a WHERE a.id = NEW.id) THEN
        RETURN NEW; -- "incluir ou atualizar" de linha que já existe: a passagem de UPDATE confere
    END IF;

    IF NEW.tratamento_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR NEW.tratamento_id IS DISTINCT FROM OLD.tratamento_id OR NEW.paciente_id IS DISTINCT FROM OLD.paciente_id) THEN
        SELECT t.paciente_id INTO v_paciente FROM public.paciente_tratamentos t WHERE t.id = NEW.tratamento_id;
        IF FOUND AND v_paciente IS DISTINCT FROM NEW.paciente_id THEN
            RAISE EXCEPTION 'O tratamento escolhido é de outro paciente.' USING ERRCODE = 'P0001', HINT = 'outro_paciente';
        ELSIF NOT FOUND AND EXISTS (SELECT 1 FROM public.sync_exclusoes s WHERE s.tabela = 'paciente_tratamentos' AND s.linha_id = NEW.tratamento_id::text) THEN
            NEW.tratamento_id := NULL; -- apagado enquanto o computador estava sem internet: a consulta não se perde por isso
        END IF;
    END IF;
    IF NEW.orcamento_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR NEW.orcamento_id IS DISTINCT FROM OLD.orcamento_id OR NEW.paciente_id IS DISTINCT FROM OLD.paciente_id) THEN
        SELECT o.paciente_id INTO v_paciente FROM public.orcamentos o WHERE o.id = NEW.orcamento_id;
        IF FOUND AND v_paciente IS DISTINCT FROM NEW.paciente_id THEN
            RAISE EXCEPTION 'O orçamento escolhido é de outro paciente.' USING ERRCODE = 'P0001', HINT = 'outro_paciente';
        ELSIF NOT FOUND AND EXISTS (SELECT 1 FROM public.sync_exclusoes s WHERE s.tabela = 'orcamentos' AND s.linha_id = NEW.orcamento_id::text) THEN
            NEW.orcamento_id := NULL;
        END IF;
    END IF;

    IF TG_OP = 'UPDATE' AND coalesce(auth.role(), '') = 'authenticated' THEN
        v_recebe := public.consulta_guarda(NEW) > 0 AND public.consulta_guarda(NEW) <> public.consulta_guarda(OLD);
        v_mudou_preco := public.consulta_cobra(NEW) <> public.consulta_cobra(OLD);
        -- Recebida em parte ou parcelada, o dinheiro da consulta mora em Débitos: receber, deixar em aberto, reabrir, mudar
        -- o preço ou o paciente por aqui faria a mesma dívida existir duas vezes, ou a diferença sumir.
        IF (v_recebe OR v_mudou_preco OR NEW.paciente_id IS DISTINCT FROM OLD.paciente_id OR (v_antes = 'concluido' AND NEW.status IS DISTINCT FROM 'concluido'))
           AND EXISTS (SELECT 1 FROM public.paciente_debitos x WHERE x.agendamento_id = OLD.id AND x.paciente_id = OLD.paciente_id AND x.status <> 'cancelado') THEN
            RAISE EXCEPTION '%', CASE WHEN v_recebe
                THEN 'O valor desta consulta já está em Débitos, lançado em outra tela. Confira lá quanto falta.'
                ELSE 'O valor desta consulta está em Débitos. Para mudar ou excluir, desfaça o recebimento no Financeiro, em Extrato, e cancele a cobrança em Débitos. Sem acesso ao Financeiro, peça a quem administra a clínica.' END
                USING ERRCODE = 'P0001', HINT = 'consulta_com_debito';
        END IF;
        -- Quem desfaz um recebimento diz que está desfazendo (estornado_em). Sem essa marca, quem gravou não sabia que a
        -- consulta já tinha sido recebida: não se apaga o caixa por causa de uma tela ou de um computador atrasado. Vale para
        -- mudar a situação e para passar para Débitos o valor que já entrou inteiro.
        IF v_antes = 'concluido' AND NEW.estornado_em IS NOT DISTINCT FROM OLD.estornado_em
           AND ((NEW.status IS DISTINCT FROM 'concluido' AND OLD.data_pagamento IS NOT NULL)
                OR (NEW.status = 'concluido' AND NEW.valor_liquido = 0 AND public.consulta_guarda(OLD) > 0 AND public.consulta_cobra(NEW) > 0)) THEN
            RAISE EXCEPTION 'Esta consulta já foi recebida em outra tela. Atualize a agenda antes de mudar a situação.'
                USING ERRCODE = 'P0001', HINT = 'consulta_ja_recebida';
        END IF;
        -- O preço mudou num lugar e a consulta foi recebida pelo preço velho no outro: a diferença não some sem ninguém ver.
        IF NEW.status = 'concluido' AND NOT public.formas_fecham(NEW.formas, public.consulta_cobra(NEW)) THEN
            IF v_antes IS DISTINCT FROM 'concluido' OR NEW.formas IS DISTINCT FROM OLD.formas THEN
                RAISE EXCEPTION 'O valor desta consulta mudou em outra tela. Confira na agenda e receba de novo.' USING ERRCODE = 'P0001', HINT = 'valor_mudou';
            ELSIF v_mudou_preco AND NEW.valor_liquido IS NOT DISTINCT FROM OLD.valor_liquido THEN
                RAISE EXCEPTION 'Esta consulta já foi recebida. Para mudar o valor, desfaça o recebimento no Financeiro, em Extrato.'
                    USING ERRCODE = 'P0001', HINT = 'consulta_ja_recebida';
            END IF;
        END IF;
    END IF;

    IF NEW.status = 'concluido' THEN
        -- Só há dia de pagamento quando entrou dinheiro (consulta que virou débito tem líquido 0).
        IF v_antes IS DISTINCT FROM 'concluido' AND NEW.data_pagamento IS NULL
           AND coalesce(NEW.valor_liquido, NEW.valor_final, NEW.valor, 0) > 0 THEN
            NEW.data_pagamento := CASE WHEN TG_OP = 'INSERT' THEN least(coalesce(NEW.data_hora, now()), now()) ELSE now() END;
        END IF;
    ELSIF v_antes = 'concluido' THEN
        NEW.data_pagamento := NULL;
        NEW.valor_bruto := NULL;
        NEW.valor_liquido := NULL;
        NEW.taxa_id := NULL;
        NEW.taxa_nome := NULL;
        NEW.taxa_percentual := NULL;
        NEW.formas := NULL;
    END IF;
    IF coalesce(auth.role(), '') = 'authenticated' THEN
        IF NEW.estornado_em IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.estornado_em IS DISTINCT FROM OLD.estornado_em) THEN
            -- O nome que já estava na linha é de quem desfez da outra vez.
            NEW.estornado_por_nome := public.nome_de_quem_fez(
                CASE WHEN TG_OP = 'INSERT' OR NEW.estornado_por_nome IS DISTINCT FROM OLD.estornado_por_nome THEN NEW.estornado_por_nome END);
        ELSIF TG_OP = 'UPDATE' THEN
            NEW.estornado_por_nome := OLD.estornado_por_nome;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.agendamentos_conferir_pagamento() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_agendamentos_conferir_pagamento ON public.agendamentos;
CREATE TRIGGER trg_agendamentos_conferir_pagamento
    BEFORE INSERT OR UPDATE ON public.agendamentos
    FOR EACH ROW EXECUTE FUNCTION public.agendamentos_conferir_pagamento();

-- Excluir também: sem a consulta, a cobrança ficaria em Débitos sem dizer de onde veio.
CREATE OR REPLACE FUNCTION public.agendamentos_conferir_exclusao()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF coalesce(auth.role(), '') = 'authenticated'
       AND EXISTS (SELECT 1 FROM public.paciente_debitos x WHERE x.agendamento_id = OLD.id AND x.paciente_id = OLD.paciente_id AND x.status <> 'cancelado')
       -- Paciente excluído leva a consulta e o débito juntos.
       AND EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = OLD.paciente_id) THEN
        RAISE EXCEPTION 'O valor desta consulta está em Débitos. Para mudar ou excluir, desfaça o recebimento no Financeiro, em Extrato, e cancele a cobrança em Débitos. Sem acesso ao Financeiro, peça a quem administra a clínica.'
            USING ERRCODE = 'P0001', HINT = 'consulta_com_debito';
    END IF;
    RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.agendamentos_conferir_exclusao() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_agendamentos_conferir_exclusao ON public.agendamentos;
CREATE TRIGGER trg_agendamentos_conferir_exclusao
    BEFORE DELETE ON public.agendamentos
    FOR EACH ROW EXECUTE FUNCTION public.agendamentos_conferir_exclusao();

-- ---------------------------------------------------------------------
-- 4. Débito
-- ---------------------------------------------------------------------
-- A cobrança que já existe, e não foi cancelada, para a mesma consulta, o mesmo orçamento ou o mesmo tratamento. Primeiro
-- a que ainda está em aberto.
CREATE OR REPLACE FUNCTION public.cobranca_que_vale(p_paciente UUID, p_agendamento BIGINT, p_orcamento UUID, p_tratamento UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT d.id FROM public.paciente_debitos d
     WHERE d.paciente_id = p_paciente AND d.origem_debito_id IS NULL AND d.status <> 'cancelado'
       AND CASE WHEN p_agendamento IS NOT NULL THEN d.agendamento_id = p_agendamento
                WHEN p_orcamento IS NOT NULL THEN d.orcamento_id = p_orcamento
                ELSE d.tratamento_id = p_tratamento AND d.agendamento_id IS NULL AND d.orcamento_id IS NULL END
     ORDER BY (d.status = 'pendente') DESC, d.created_at DESC, d.id DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.cobranca_que_vale(UUID, BIGINT, UUID, UUID) FROM PUBLIC, anon, authenticated;

-- O que uma pessoa grava em Débitos tem de caber no que ainda se deve. O site e um computador sem internet recebem,
-- parcelam ou cobram a mesma conta sem um saber do outro: vale a primeira gravação que chega, e a que não cabe é recusada
-- com frase, porque dois registros do mesmo pagamento são mais comuns que dois pagamentos. Exceção: a parte paga de uma
-- cobrança cancelada entra, porque o dinheiro é real e não há dívida para crescer.
-- Roda antes de debitos_conferir (a ordem é a do nome do gatilho), que faz as contas.
CREATE OR REPLACE FUNCTION public.debitos_caber()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    a public.agendamentos;
    o public.paciente_debitos;
    v_outra BIGINT;
    v_orcamento UUID;
    v_tamanho NUMERIC;
    v_cobra NUMERIC;
    v_cabe NUMERIC;
BEGIN
    IF NEW.origem_debito_id = NEW.id THEN
        NEW.origem_debito_id := NULL; -- parte de si mesmo: a conta do que falta daria sempre zero
    END IF;
    -- A conta que o próprio banco refaz (outro gatilho, chave estrangeira) não é gravação de ninguém.
    IF coalesce(auth.role(), '') <> 'authenticated' OR pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM public.paciente_debitos d WHERE d.id = NEW.id) THEN
        RETURN NEW; -- "incluir ou atualizar" de linha que já existe: a passagem de UPDATE confere
    END IF;

    -- Quem não tem acesso à clínica do paciente ouve a recusa da policy, igual para conta aberta, recebida ou inexistente.
    IF TG_OP = 'INSERT' AND NOT EXISTS (
        SELECT 1 FROM public.pacientes p LEFT JOIN public.clinicas dele ON dele.id = p.clinica_id
                 JOIN public.clinicas c ON c.id = coalesce(p.clinica_id, NEW.clinica_id) OR c.rede_id = dele.rede_id
         WHERE p.id = NEW.paciente_id AND public.user_has_clinic_access(c.id)) THEN
        RETURN NEW;
    END IF;

    -- Consulta, tratamento, orçamento e partes são do mesmo paciente. A numeração é uma só para todas as clínicas: é aqui que
    -- se garante que a conta de um paciente não mexe na de outro.
    IF ((NEW.paciente_id IS DISTINCT FROM OLD.paciente_id OR NEW.agendamento_id IS DISTINCT FROM OLD.agendamento_id)
        AND EXISTS (SELECT 1 FROM public.agendamentos x WHERE x.id = NEW.agendamento_id AND x.paciente_id IS DISTINCT FROM NEW.paciente_id))
       OR ((NEW.paciente_id IS DISTINCT FROM OLD.paciente_id OR NEW.tratamento_id IS DISTINCT FROM OLD.tratamento_id)
        AND EXISTS (SELECT 1 FROM public.paciente_tratamentos x WHERE x.id = NEW.tratamento_id AND x.paciente_id <> NEW.paciente_id))
       OR ((NEW.paciente_id IS DISTINCT FROM OLD.paciente_id OR NEW.orcamento_id IS DISTINCT FROM OLD.orcamento_id)
        AND EXISTS (SELECT 1 FROM public.orcamentos x WHERE x.id = NEW.orcamento_id AND x.paciente_id <> NEW.paciente_id))
       OR (TG_OP = 'UPDATE' AND NEW.paciente_id <> OLD.paciente_id
        AND (OLD.origem_debito_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.paciente_debitos f WHERE f.origem_debito_id = OLD.id AND f.paciente_id = OLD.paciente_id))) THEN
        RAISE EXCEPTION 'Esta cobrança aponta para o registro de outro paciente.' USING ERRCODE = 'P0001', HINT = 'outro_paciente';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        NEW.valor_original := coalesce(OLD.valor_original, NEW.valor_original); -- quanto valia antes de ser dividido não muda depois
        -- Dividido num computador que não sabia que o débito já tinha sido recebido, cancelado ou parcelado: a linha fica como
        -- está aqui, e as partes e parcelas daquela divisão são conferidas uma a uma, abaixo.
        IF (OLD.parcelas IS NOT NULL AND NEW.parcelas IS DISTINCT FROM OLD.parcelas)
           OR (OLD.status <> 'pendente' AND NEW.status = OLD.status AND (NEW.parcelas, NEW.valor_original) IS DISTINCT FROM (OLD.parcelas, OLD.valor_original)) THEN
            NEW.valor := OLD.valor;
            NEW.valor_original := OLD.valor_original;
            NEW.vencimento := OLD.vencimento;
            NEW.parcela := OLD.parcela;
            NEW.parcelas := OLD.parcelas;
        END IF;
        IF NEW.origem_debito_id IS DISTINCT FROM OLD.origem_debito_id
           OR (OLD.origem_debito_id IS NOT NULL AND coalesce(NEW.valor_original, NEW.valor) <> coalesce(OLD.valor_original, OLD.valor)) THEN
            RAISE EXCEPTION 'A parte de um débito não muda de valor nem passa para outro.' USING ERRCODE = 'P0001', HINT = 'origem_da_parte';
        END IF;
        -- Recebido pelo valor que o débito tinha antes de alguém receber uma parte, parcelar ou corrigir. A versão antiga não
        -- diz as formas, mas manda junto o valor que conhecia.
        IF NEW.status = 'pago' AND (NEW.status, NEW.valor, NEW.valor_liquido, NEW.formas) IS DISTINCT FROM (OLD.status, OLD.valor, OLD.valor_liquido, OLD.formas)
           AND (NEW.valor_liquido > NEW.valor + 0.005 OR NOT public.formas_fecham(NEW.formas, NEW.valor)
                OR (NEW.formas IS NULL AND OLD.status = 'pendente' AND NEW.valor <> OLD.valor
                    AND (OLD.valor_original IS NOT NULL OR OLD.parcelas IS NOT NULL OR OLD.origem_debito_id IS NOT NULL))) THEN
            RAISE EXCEPTION 'O valor em aberto deste débito mudou em outra tela. Confira em Débitos quanto falta e receba de novo.'
                USING ERRCODE = 'P0001', HINT = 'valor_mudou';
        END IF;
        RETURN NEW;
    END IF;

    v_tamanho := coalesce(NEW.valor_original, NEW.valor);
    IF v_tamanho < 0 OR (v_tamanho = 0 AND NEW.origem_debito_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Informe um valor maior que zero.' USING ERRCODE = 'P0001', HINT = 'valor_invalido';
    END IF;
    -- Quem exclui o paciente, o orçamento, o tratamento ou a consulta segura primeiro o que está excluindo. Aqui a ordem é a
    -- mesma, antes de qualquer outra trava: ninguém fica esperando em círculo.
    PERFORM public.travar_antes_do_debito(NEW.paciente_id, NEW.orcamento_id, NEW.tratamento_id, NEW.agendamento_id);

    IF NEW.origem_debito_id IS NOT NULL THEN
        -- Parte ou parcela: cabe no débito de onde saiu?
        SELECT * INTO o FROM public.paciente_debitos d WHERE d.id = NEW.origem_debito_id AND d.paciente_id = NEW.paciente_id FOR NO KEY UPDATE;
        IF o.id IS NULL OR o.status = 'cancelado' THEN
            SELECT * INTO a FROM public.agendamentos x WHERE x.id = NEW.agendamento_id;
            v_outra := public.cobranca_que_vale(NEW.paciente_id, NEW.agendamento_id, NEW.orcamento_id, NEW.tratamento_id);
            IF v_outra IS NULL AND o.id IS NULL THEN
                -- A cobrança desta consulta foi cancelada no banco depois de a consulta ser atendida, e a de lá foi recusada por isso.
                SELECT d.id INTO v_outra FROM public.paciente_debitos d
                 WHERE d.agendamento_id = a.id AND d.paciente_id = NEW.paciente_id AND d.origem_debito_id IS NULL
                   AND a.status = 'concluido' AND d.updated_at > a.updated_at ORDER BY d.updated_at DESC LIMIT 1;
            END IF;
            IF NEW.status = 'pago' AND v_outra IS NOT NULL
               AND (o.id IS NULL OR v_tamanho > coalesce(o.valor_original, o.valor) - o.valor + 0.005
                    - (SELECT coalesce(sum(coalesce(f.valor_original, f.valor)), 0) FROM public.paciente_debitos f
                        WHERE f.origem_debito_id = o.id AND f.paciente_id = o.paciente_id)) THEN
                -- O débito de origem foi recusado porque já havia outra cobrança, ou foi cancelado por quem não sabia desta parte e
                -- refeito: o que foi pago abate da que vale. Cancelado já com ela descontada, a parte é dele mesmo.
                NEW.origem_debito_id := v_outra;
                SELECT * INTO o FROM public.paciente_debitos d WHERE d.id = v_outra FOR NO KEY UPDATE;
            ELSIF o.id IS NULL AND v_outra IS NOT NULL THEN
                RAISE EXCEPTION 'Esta conta já está em Débitos, lançada em outra tela. Confira lá antes de parcelar de novo.'
                    USING ERRCODE = 'P0001', HINT = 'debito_parcelado';
            ELSIF o.id IS NULL AND a.status = 'concluido' AND public.consulta_guarda(a) > 0 THEN
                RAISE EXCEPTION 'Esta conta já foi recebida em outra tela. Se entrou dinheiro a mais, devolva ao paciente ou lance como receita.'
                    USING ERRCODE = 'P0001', HINT = 'debito_fechado';
            ELSIF o.id IS NULL AND a.status IN ('cancelado', 'faltou', 'falta') THEN
                RAISE EXCEPTION 'Esta consulta foi cancelada ou o paciente faltou. Confira a situação dela na agenda antes de cobrar.'
                    USING ERRCODE = 'P0001', HINT = 'consulta_nao_atendida';
            ELSIF o.id IS NULL THEN
                -- Como a chave estrangeira diria: o aplicativo espera o débito de origem, que pode estar a caminho.
                RAISE EXCEPTION 'O débito de onde esta parte saiu não está aqui. Atualize a tela.' USING ERRCODE = '23503', HINT = 'debito_nao_encontrado';
            END IF;
        END IF;
        SELECT coalesce(o.valor_original, o.valor) - coalesce(sum(coalesce(f.valor_original, f.valor)), 0) INTO v_cabe
          FROM public.paciente_debitos f WHERE f.origem_debito_id = o.id AND f.paciente_id = o.paciente_id;
        IF NOT (o.status = 'pendente' OR (o.status = 'cancelado' AND NEW.status = 'pago')) THEN
            v_cabe := v_cabe - o.valor;
        ELSIF NEW.status <> 'pago' THEN
            v_cabe := v_cabe - 0.01; -- o débito de onde a parcela sai é a primeira delas: não pode ficar vazio
        END IF;
        IF v_tamanho > v_cabe + 0.005 OR (NEW.status <> 'pago' AND NEW.parcelas <> o.parcelas) THEN
            RAISE EXCEPTION '%', CASE
                WHEN NEW.status <> 'pago' THEN 'Este débito já foi recebido ou parcelado em outra tela. Confira em Débitos antes de parcelar de novo.'
                WHEN o.status = 'pendente' THEN 'Este valor não cabe no que falta deste débito, que mudou em outra tela. Confira em Débitos quanto falta e receba de novo.'
                ELSE 'Esta conta já foi recebida em outra tela. Se entrou dinheiro a mais, devolva ao paciente ou lance como receita.' END
                USING ERRCODE = 'P0001', HINT = CASE WHEN NEW.status <> 'pago' THEN 'debito_parcelado' WHEN o.status = 'pendente' THEN 'valor_maior' ELSE 'debito_fechado' END;
        END IF;
        IF NEW.status = 'pago' AND o.status = 'cancelado' THEN
            -- Recebida em parte e com o resto perdoado antes de subir: o dinheiro da consulta mora aqui, e o "ficou em aberto" de
            -- quem não sabia não cobra tudo de novo. A que foi reaberta (estornado_em, ou de volta para Agendado) fica como está.
            UPDATE public.agendamentos x SET status = 'concluido', data_pagamento = NULL, valor_bruto = 0, valor_liquido = 0,
                taxa_id = NULL, taxa_nome = NULL, taxa_percentual = NULL, formas = NULL
             WHERE x.id = NEW.agendamento_id AND x.paciente_id = NEW.paciente_id AND x.status = 'fiado' AND x.estornado_em IS NULL
               AND public.user_tem_algum_modulo(x.clinica_id, ARRAY['agenda', 'ficha_paciente', 'financeiro', 'inteligencia']);
        END IF;

    ELSIF NEW.agendamento_id IS NOT NULL THEN
        -- Uma consulta tem uma cobrança só, com o preço que está no banco.
        SELECT * INTO a FROM public.agendamentos x WHERE x.id = NEW.agendamento_id FOR NO KEY UPDATE;
        IF public.cobranca_que_vale(NEW.paciente_id, NEW.agendamento_id, NULL, NULL) IS NOT NULL THEN
            RAISE EXCEPTION 'Esta consulta já tem a cobrança em Débitos, lançada em outra tela. Confira lá quanto falta.' USING ERRCODE = 'P0001', HINT = 'consulta_com_debito';
        ELSIF a.status = 'concluido' AND public.consulta_guarda(a) > 0 THEN
            RAISE EXCEPTION 'Esta conta já foi recebida em outra tela. Se entrou dinheiro a mais, devolva ao paciente ou lance como receita.'
                USING ERRCODE = 'P0001', HINT = 'debito_fechado';
        ELSIF a.status IN ('cancelado', 'faltou', 'falta') THEN
            RAISE EXCEPTION 'Esta consulta foi cancelada ou o paciente faltou. Confira a situação dela na agenda antes de cobrar.'
                USING ERRCODE = 'P0001', HINT = 'consulta_nao_atendida';
        END IF;
        IF NEW.status <> 'cancelado' AND a.id IS NOT NULL THEN
            v_cobra := public.consulta_cobra(a);
            IF a.status = 'concluido' AND EXISTS (SELECT 1 FROM public.paciente_debitos d WHERE d.agendamento_id = a.id AND d.paciente_id = a.paciente_id
                                                   AND d.origem_debito_id IS NULL AND d.updated_at > a.updated_at) THEN
                RAISE EXCEPTION 'A cobrança desta consulta foi cancelada em outra tela. Se o paciente ainda deve, adicione um débito novo.'
                    USING ERRCODE = 'P0001', HINT = 'debito_fechado';
            ELSIF v_cobra = 0 THEN
                RAISE EXCEPTION 'Esta consulta não tem valor a receber.' USING ERRCODE = 'P0001', HINT = 'sem_valor';
            ELSIF v_tamanho <> v_cobra AND NEW.status = 'pago' THEN
                RAISE EXCEPTION 'O valor desta consulta mudou em outra tela. Confira na agenda e receba de novo.' USING ERRCODE = 'P0001', HINT = 'valor_mudou';
            ELSIF NEW.valor_original IS NULL THEN
                NEW.valor := v_cobra;
            ELSE
                NEW.valor_original := v_cobra;
            END IF;
        END IF;
        IF NEW.status <> 'cancelado' AND a.id IS NOT NULL AND a.status IS DISTINCT FROM 'concluido' THEN
            -- O valor sai da consulta e passa a morar em Débitos, como em consulta_virar_debito: o "ficou em aberto" que chegou
            -- antes não continua cobrando a mesma coisa.
            IF NOT public.user_tem_algum_modulo(a.clinica_id, ARRAY['agenda', 'ficha_paciente', 'financeiro', 'inteligencia']) THEN
                RAISE EXCEPTION 'Seu acesso não permite concluir esta consulta.' USING ERRCODE = '42501', HINT = 'sem_modulo';
            END IF;
            UPDATE public.agendamentos SET status = 'concluido', data_pagamento = NULL, valor_bruto = 0, valor_liquido = 0,
                taxa_id = NULL, taxa_nome = NULL, taxa_percentual = NULL, formas = NULL
             WHERE id = a.id;
        END IF;

    ELSIF NEW.tratamento_id IS NOT NULL AND NEW.orcamento_id IS NULL AND NEW.status <> 'cancelado' THEN
        -- Tratamento marcado como não pago: na lista da tela só aparece o que ninguém cobrou ainda. O orçamento que está sendo
        -- aprovado agora tem a cobrança antes de mudar de situação.
        SELECT t.orcamento_id INTO v_orcamento FROM public.paciente_tratamentos t WHERE t.id = NEW.tratamento_id;
        PERFORM 1 FROM public.orcamentos q WHERE q.id = v_orcamento FOR NO KEY UPDATE;
        PERFORM 1 FROM public.paciente_tratamentos t WHERE t.id = NEW.tratamento_id FOR NO KEY UPDATE;
        IF EXISTS (SELECT 1 FROM public.paciente_debitos d WHERE d.tratamento_id = NEW.tratamento_id AND d.paciente_id = NEW.paciente_id AND d.status <> 'cancelado')
           OR EXISTS (SELECT 1 FROM public.orcamentos q WHERE q.id = v_orcamento AND q.status = 'aprovado')
           OR EXISTS (SELECT 1 FROM public.paciente_debitos d WHERE d.orcamento_id = v_orcamento AND d.status = 'pendente') THEN
            RAISE EXCEPTION 'Este tratamento já foi cobrado, em Débitos ou no orçamento aprovado. Confira antes de lançar de novo.'
                USING ERRCODE = 'P0001', HINT = 'tratamento_ja_cobrado';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.debitos_caber() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_debitos_caber ON public.paciente_debitos;
CREATE TRIGGER trg_debitos_caber
    BEFORE INSERT OR UPDATE ON public.paciente_debitos
    FOR EACH ROW EXECUTE FUNCTION public.debitos_caber();

-- As contas do banco: clínica, profissional, dia do pagamento e quanto ainda falta.
CREATE OR REPLACE FUNCTION public.debitos_conferir()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_antes TEXT;
    v_total NUMERIC;
    v_falta NUMERIC;
    v_partes NUMERIC;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        v_antes := OLD.status;
    ELSIF EXISTS (SELECT 1 FROM public.paciente_debitos d WHERE d.id = NEW.id) THEN
        RETURN NEW;
    END IF;
    IF v_antes = 'cancelado' AND NEW.status <> 'cancelado' AND coalesce(auth.role(), '') = 'authenticated' THEN
        RAISE EXCEPTION 'Esta cobrança foi cancelada em outra tela. Atualize a tela e, se precisar, lance outra.'
            USING ERRCODE = 'P0001', HINT = 'debito_fechado';
    END IF;
    IF TG_OP = 'INSERT' AND NEW.clinica_id IS NULL THEN
        NEW.clinica_id := (SELECT p.clinica_id FROM public.pacientes p WHERE p.id = NEW.paciente_id); -- sem clínica não entra no caixa de ninguém
    END IF;

    -- De quem é o trabalho: sem isso a comissão do recebimento não tem para quem ir.
    IF NEW.profissional_id IS NULL AND (TG_OP = 'INSERT' OR OLD.profissional_id IS NULL) THEN
        NEW.profissional_id := coalesce(
            (SELECT t.profissional_id FROM public.paciente_tratamentos t WHERE t.id = NEW.tratamento_id),
            (SELECT o.profissional_id FROM public.orcamentos o WHERE o.id = NEW.orcamento_id),
            (SELECT a.profissional_id FROM public.agendamentos a WHERE a.id = NEW.agendamento_id));
    END IF;

    -- Um orçamento não cobra mais que o valor dele (duas pessoas aprovando ao mesmo tempo, dois computadores sem internet),
    -- contando o que foi cobrado à parte dos tratamentos que continuaram na ficha quando a aprovação foi desfeita. Quem
    -- aprovou sem saber do que já foi pago ou cobrado fica com a cobrança do que falta.
    -- NO KEY: segura outra aprovação, mas não quem está recebendo uma parte (que só confere que o orçamento existe).
    IF TG_OP = 'INSERT' AND NEW.orcamento_id IS NOT NULL AND NEW.origem_debito_id IS NULL AND NEW.status <> 'cancelado' THEN
        SELECT o.valor_total INTO v_total FROM public.orcamentos o WHERE o.id = NEW.orcamento_id FOR NO KEY UPDATE;
        SELECT v_total - coalesce(sum(x.valor), 0) INTO v_falta FROM (
            SELECT d.valor FROM public.paciente_debitos d WHERE d.orcamento_id = NEW.orcamento_id AND d.status <> 'cancelado'
            UNION ALL
            SELECT d.valor FROM public.paciente_tratamentos t JOIN public.paciente_debitos d ON d.tratamento_id = t.id
             WHERE t.orcamento_id = NEW.orcamento_id AND d.orcamento_id IS NULL AND d.status <> 'cancelado') x;
        IF coalesce(NEW.valor_original, NEW.valor) > v_falta + 0.01 THEN
            IF v_falta <= 0 OR NEW.status = 'pago' THEN
                RAISE EXCEPTION 'Este orçamento já tem a cobrança lançada.' USING ERRCODE = 'P0001', HINT = 'orcamento_ja_cobrado';
            END IF;
            NEW.valor := v_falta;
            NEW.valor_original := CASE WHEN NEW.valor_original IS NOT NULL THEN v_falta END;
        END IF;
    END IF;

    -- O que falta = valor original menos o que já foi separado em partes e parcelas do mesmo paciente.
    IF NEW.status IN ('pendente', 'cancelado') AND NEW.valor_original IS NOT NULL THEN
        SELECT coalesce(sum(coalesce(f.valor_original, f.valor)), 0) INTO v_partes
          FROM public.paciente_debitos f WHERE f.origem_debito_id = NEW.id AND f.paciente_id = NEW.paciente_id;
        IF NEW.status = 'cancelado' THEN
            NEW.valor := least(NEW.valor, greatest(0, NEW.valor_original - v_partes)); -- o que foi pago deixa de contar como cancelado
        ELSE
            NEW.valor := greatest(0, NEW.valor_original - v_partes);
            IF NEW.valor = 0 AND v_partes > 0 THEN
                NEW.status := 'cancelado';
                NEW.cancelado_motivo := 'Não falta nada: o valor foi recebido ou está nas outras parcelas.';
            END IF;
        END IF;
    END IF;

    IF NEW.status = 'pago' THEN
        IF v_antes IS DISTINCT FROM 'pago' AND NEW.data_pagamento IS NULL THEN
            NEW.data_pagamento := now();
        END IF;
    ELSIF v_antes = 'pago' THEN
        -- Como na consulta: quem desfaz um recebimento diz que está desfazendo. Tela ou computador atrasado não apaga o que entrou.
        IF coalesce(auth.role(), '') = 'authenticated' AND NEW.estornado_em IS NOT DISTINCT FROM OLD.estornado_em THEN
            RAISE EXCEPTION 'Este débito já foi recebido em outra tela. Atualize a tela antes de mudar.'
                USING ERRCODE = 'P0001', HINT = 'debito_ja_recebido';
        END IF;
        NEW.data_pagamento := NULL;
        NEW.valor_liquido := NULL;
        NEW.taxa_id := NULL;
        NEW.taxa_nome := NULL;
        NEW.taxa_percentual := NULL;
        NEW.formas := NULL;
        NEW.forma_pagamento := NULL;
    END IF;
    IF NEW.status = 'cancelado' THEN
        NEW.cancelado_em := coalesce(NEW.cancelado_em, now());
    ELSE
        NEW.cancelado_em := NULL;
        NEW.cancelado_motivo := NULL;
        NEW.cancelado_por_nome := NULL;
    END IF;
    IF coalesce(auth.role(), '') = 'authenticated' THEN
        IF NEW.status = 'cancelado' THEN
            NEW.cancelado_por_nome := CASE WHEN v_antes = 'cancelado' THEN OLD.cancelado_por_nome ELSE public.nome_de_quem_fez(NEW.cancelado_por_nome) END;
        END IF;
        IF NEW.estornado_em IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.estornado_em IS DISTINCT FROM OLD.estornado_em) THEN
            NEW.estornado_por_nome := public.nome_de_quem_fez(
                CASE WHEN TG_OP = 'INSERT' OR NEW.estornado_por_nome IS DISTINCT FROM OLD.estornado_por_nome THEN NEW.estornado_por_nome END);
        ELSIF TG_OP = 'UPDATE' THEN
            NEW.estornado_por_nome := OLD.estornado_por_nome;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.debitos_conferir() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_debitos_conferir ON public.paciente_debitos;
CREATE TRIGGER trg_debitos_conferir
    BEFORE INSERT OR UPDATE ON public.paciente_debitos
    FOR EACH ROW EXECUTE FUNCTION public.debitos_conferir();

-- A parte ou parcela mudou: o débito de onde ela saiu refaz a conta do que falta.
CREATE OR REPLACE FUNCTION public.debitos_acertar_origem()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW.origem_debito_id IS NOT DISTINCT FROM OLD.origem_debito_id
       AND coalesce(NEW.valor_original, NEW.valor) IS NOT DISTINCT FROM coalesce(OLD.valor_original, OLD.valor) THEN
        RETURN NULL;
    END IF;
    UPDATE public.paciente_debitos d SET valor_original = coalesce(d.valor_original, d.valor)
     WHERE d.status IN ('pendente', 'cancelado')
       AND d.paciente_id = CASE WHEN TG_OP = 'DELETE' THEN OLD.paciente_id ELSE NEW.paciente_id END
       AND d.id IN (CASE WHEN TG_OP <> 'DELETE' THEN NEW.origem_debito_id END, CASE WHEN TG_OP <> 'INSERT' THEN OLD.origem_debito_id END);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.debitos_acertar_origem() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_debitos_acertar_origem ON public.paciente_debitos;
CREATE TRIGGER trg_debitos_acertar_origem
    AFTER INSERT OR UPDATE OR DELETE ON public.paciente_debitos
    FOR EACH ROW EXECUTE FUNCTION public.debitos_acertar_origem();

-- Orçamento aprovado já virou tratamento e cobrança. Só deixa de ser aprovado quando a aprovação é desfeita (vira
-- recusado), não muda de valor e não se exclui: a cópia atrasada de uma tela ou de um computador não o reabre.
CREATE OR REPLACE FUNCTION public.orcamento_aprovado_proteger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' OR OLD.status <> 'aprovado' THEN
        RETURN coalesce(NEW, OLD);
    END IF;
    IF TG_OP = 'DELETE' THEN
        -- Paciente excluído: o que é dele vai junto.
        IF EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = OLD.paciente_id) THEN
            RAISE EXCEPTION 'Orçamento aprovado não se exclui: ele já virou tratamento e cobrança. Desfaça a aprovação antes.'
                USING ERRCODE = 'P0001', HINT = 'orcamento_aprovado';
        END IF;
        RETURN OLD;
    END IF;
    IF NEW.status NOT IN ('aprovado', 'recusado') OR NEW.valor_total <> OLD.valor_total OR NEW.desconto IS DISTINCT FROM OLD.desconto
       OR NEW.paciente_id <> OLD.paciente_id THEN
        RAISE EXCEPTION 'Este orçamento já foi aprovado em outra tela. Atualize antes de mudar.'
            USING ERRCODE = 'P0001', HINT = 'orcamento_aprovado';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.orcamento_aprovado_proteger() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_orcamento_aprovado_proteger ON public.orcamentos;
CREATE TRIGGER trg_orcamento_aprovado_proteger
    BEFORE UPDATE OR DELETE ON public.orcamentos
    FOR EACH ROW EXECUTE FUNCTION public.orcamento_aprovado_proteger();

-- Aprovação desfeita pelo aplicativo depois de o paciente mudar de unidade: a pessoa pode não alcançar mais a cobrança, o
-- tratamento e as consultas que foram com ele, e o paciente continuaria devendo um orçamento recusado. Sai aqui, como no
-- site (`orcamento_desfazer_aprovacao`), só o que ela não pode gravar (as mesmas regras das policies de alteração). O que
-- ela pode vem linha por linha do próprio aplicativo: um recebimento feito no computador pode ainda estar a caminho, e
-- cancelar a cobrança antes recusaria o dinheiro.
CREATE OR REPLACE FUNCTION public.orcamento_recusado_limpar()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_unidade BIGINT;
BEGIN
    SELECT p.clinica_id INTO v_unidade FROM public.pacientes p WHERE p.id = NEW.paciente_id;
    IF NOT public.user_tem_algum_modulo(v_unidade, ARRAY['ficha_paciente', 'financeiro', 'orcamentos']) THEN
        UPDATE public.paciente_debitos d SET status = 'cancelado', cancelado_motivo = left(coalesce(NEW.motivo_recusa, 'Aprovação desfeita.'), 500)
         WHERE d.orcamento_id = NEW.id AND d.status = 'pendente' AND NOT public.user_tem_modulo(d.clinica_id, 'financeiro');
    END IF;
    IF NOT public.user_tem_algum_modulo(v_unidade, ARRAY['ficha_paciente', 'orcamentos']) THEN
        UPDATE public.paciente_tratamentos t SET status = CASE WHEN EXISTS (
                SELECT 1 FROM public.agendamentos a WHERE a.tratamento_id = t.id AND a.paciente_id = t.paciente_id AND a.status IN ('concluido', 'fiado'))
            THEN 'andamento' ELSE 'cancelado' END
         WHERE t.orcamento_id = NEW.id AND t.status = 'planejado';
    END IF;
    -- A consulta que ela pode gravar também sai aqui quando não alcança o tratamento: o aplicativo dela não sabe que ele foi cancelado.
    UPDATE public.agendamentos a SET orcamento_id = NULL, tratamento_id = CASE
            WHEN EXISTS (SELECT 1 FROM public.paciente_tratamentos t WHERE t.id = a.tratamento_id AND (t.status = 'cancelado'
                -- Quem pode cancela o tratamento logo em seguida: a gravação dele vem atrás desta.
                OR (t.orcamento_id = NEW.id AND t.status = 'planejado' AND NOT EXISTS (
                    SELECT 1 FROM public.agendamentos x WHERE x.tratamento_id = t.id AND x.paciente_id = t.paciente_id AND x.status IN ('concluido', 'fiado'))))) THEN NULL
            ELSE a.tratamento_id END
     WHERE a.orcamento_id = NEW.id AND coalesce(a.status, 'agendado') NOT IN ('concluido', 'fiado', 'faltou', 'falta', 'cancelado')
       AND NOT (public.user_tem_algum_modulo(a.clinica_id, ARRAY['agenda', 'ficha_paciente', 'financeiro', 'inteligencia'])
                AND public.user_tem_algum_modulo(v_unidade, ARRAY['ficha_paciente', 'orcamentos']));
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.orcamento_recusado_limpar() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_orcamento_recusado_limpar ON public.orcamentos;
CREATE TRIGGER trg_orcamento_recusado_limpar
    AFTER UPDATE ON public.orcamentos
    FOR EACH ROW WHEN (OLD.status = 'aprovado' AND NEW.status = 'recusado') EXECUTE FUNCTION public.orcamento_recusado_limpar();

-- O tratamento que a aprovação cria para um item tem número certo, a mesma conta de uuidDerivado em lib/orcamentos.ts.
CREATE OR REPLACE FUNCTION public.tratamento_do_item(p_item UUID)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT encode(set_byte(set_byte(b, 6, (get_byte(b, 6) & 15) | 80), 8, (get_byte(b, 8) & 63) | 128), 'hex')::uuid
      FROM (SELECT substring(sha256(convert_to('orcamento-item:' || p_item::text, 'UTF8')) FROM 1 FOR 16) AS b) x;
$$;
REVOKE ALL ON FUNCTION public.tratamento_do_item(UUID) FROM PUBLIC, anon, authenticated;

-- Os itens também: o que o paciente aprovou é o que se imprime de novo e o que se cobra. O computador que estava sem
-- internet manda o orçamento já aprovado antes dos itens dele. Por isso a referência é o tratamento, que a aprovação
-- cria com o valor combinado e que chega primeiro: passa a gravação que deixa o item igual ao que foi aprovado, e a
-- edição de quem não sabia da aprovação é recusada.
CREATE OR REPLACE FUNCTION public.orcamento_itens_proteger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_item public.orcamento_itens := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    o public.orcamentos;
    t public.paciente_tratamentos;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated'
       -- Ligar ao tratamento, reordenar ou perder o item do catálogo não muda o que foi combinado.
       OR (TG_OP = 'UPDATE' AND (NEW.orcamento_id, NEW.procedimento, NEW.dente, NEW.quantidade, NEW.valor_unitario, NEW.valor_total)
                 IS NOT DISTINCT FROM (OLD.orcamento_id, OLD.procedimento, OLD.dente, OLD.quantidade, OLD.valor_unitario, OLD.valor_total))
       OR (TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM public.orcamento_itens i WHERE i.id = NEW.id)) THEN
        RETURN v_item;
    END IF;
    SELECT * INTO o FROM public.orcamentos x WHERE x.status = 'aprovado' AND x.id IN (NEW.orcamento_id, OLD.orcamento_id) LIMIT 1;
    -- Paciente excluído leva o orçamento e os itens juntos.
    IF o.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = o.paciente_id) THEN
        RETURN v_item;
    END IF;

    SELECT * INTO t FROM public.paciente_tratamentos x
     WHERE x.orcamento_id = o.id AND x.status <> 'cancelado' AND x.id IN (v_item.tratamento_id, public.tratamento_do_item(v_item.id))
     ORDER BY (x.id = v_item.tratamento_id) DESC NULLS LAST LIMIT 1;
    IF TG_OP = 'DELETE' THEN
        -- Item tirado antes de aprovar: a aprovação não criou tratamento para ele, e os que ela criou já fecham o valor.
        IF t.id IS NULL AND (SELECT coalesce(sum(x.valor), 0) FROM public.paciente_tratamentos x WHERE x.orcamento_id = o.id AND x.status <> 'cancelado')
                            >= o.valor_total + coalesce(o.desconto, 0) - 0.01 THEN
            RETURN OLD;
        END IF;
    ELSIF NEW.orcamento_id = o.id AND t.valor = NEW.valor_total
          AND (TG_OP = 'INSERT' OR OLD.valor_total <> t.valor OR OLD.dente IS DISTINCT FROM t.dente
               OR t.procedimento <> OLD.procedimento || CASE WHEN OLD.quantidade > 1 THEN ' (' || OLD.quantidade || 'x)' ELSE '' END) THEN
        RETURN NEW;
    ELSIF TG_OP = 'INSERT' AND (SELECT coalesce(sum(i.valor_total), 0) FROM public.orcamento_itens i WHERE i.orcamento_id = o.id) + NEW.valor_total
                               <= o.valor_total + coalesce(o.desconto, 0) + 0.01 THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Este orçamento já foi aprovado em outra tela. Atualize antes de mudar.' USING ERRCODE = 'P0001', HINT = 'orcamento_aprovado';
END;
$$;
REVOKE ALL ON FUNCTION public.orcamento_itens_proteger() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_orcamento_itens_proteger ON public.orcamento_itens;
CREATE TRIGGER trg_orcamento_itens_proteger
    BEFORE INSERT OR UPDATE OR DELETE ON public.orcamento_itens
    FOR EACH ROW EXECUTE FUNCTION public.orcamento_itens_proteger();

-- Excluir e corrigir continuam permitidos. O que já tinha sido recebido e mudou, ou saiu do caixa, fica registrado:
-- quanto era, quanto ficou, quem mudou e quando.
CREATE OR REPLACE FUNCTION public.recebido_registrar_mudanca()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_velho JSONB := to_jsonb(OLD);
    v_novo JSONB := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(NEW) END;
    v_antes JSONB;
    v_depois JSONB;
BEGIN
    IF coalesce(v_velho ->> 'valor_liquido', v_velho ->> 'valor_final', v_velho ->> 'valor', '0')::numeric <= 0 THEN
        RETURN NULL; -- nada tinha entrado por esta linha
    END IF;
    SELECT jsonb_object_agg(c, v_velho -> c), jsonb_object_agg(c, v_novo -> c) INTO v_antes, v_depois
      FROM unnest(ARRAY['status', 'valor', 'valor_final', 'valor_liquido', 'data_pagamento', 'clinica_id', 'paciente_id']) AS c WHERE v_velho ? c;
    PERFORM public.auditoria_registrar(lower(TG_OP), TG_TABLE_NAME, v_velho ->> 'id',
        jsonb_strip_nulls(jsonb_build_object('antes', v_antes, 'depois', CASE WHEN TG_OP = 'UPDATE' THEN v_depois END)));
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.recebido_registrar_mudanca() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_recebido_registrar_mudanca ON public.agendamentos;
CREATE TRIGGER trg_recebido_registrar_mudanca
    AFTER UPDATE ON public.agendamentos
    FOR EACH ROW WHEN (OLD.status = 'concluido'
        AND (OLD.status, OLD.valor, OLD.valor_final, OLD.valor_liquido, OLD.data_pagamento, OLD.clinica_id, OLD.paciente_id)
            IS DISTINCT FROM (NEW.status, NEW.valor, NEW.valor_final, NEW.valor_liquido, NEW.data_pagamento, NEW.clinica_id, NEW.paciente_id))
    EXECUTE FUNCTION public.recebido_registrar_mudanca();
DROP TRIGGER IF EXISTS trg_recebido_registrar_exclusao ON public.agendamentos;
CREATE TRIGGER trg_recebido_registrar_exclusao
    AFTER DELETE ON public.agendamentos
    FOR EACH ROW WHEN (OLD.status = 'concluido') EXECUTE FUNCTION public.recebido_registrar_mudanca();
DROP TRIGGER IF EXISTS trg_recebido_registrar_mudanca ON public.paciente_debitos;
CREATE TRIGGER trg_recebido_registrar_mudanca
    AFTER UPDATE ON public.paciente_debitos
    FOR EACH ROW WHEN (OLD.status = 'pago'
        AND (OLD.status, OLD.valor, OLD.valor_liquido, OLD.data_pagamento, OLD.clinica_id, OLD.paciente_id)
            IS DISTINCT FROM (NEW.status, NEW.valor, NEW.valor_liquido, NEW.data_pagamento, NEW.clinica_id, NEW.paciente_id))
    EXECUTE FUNCTION public.recebido_registrar_mudanca();
DROP TRIGGER IF EXISTS trg_recebido_registrar_exclusao ON public.paciente_debitos;
CREATE TRIGGER trg_recebido_registrar_exclusao
    AFTER DELETE ON public.paciente_debitos
    FOR EACH ROW WHEN (OLD.status = 'pago') EXECUTE FUNCTION public.recebido_registrar_mudanca();

-- ---------------------------------------------------------------------
-- 5. Operações que mexem em mais de uma linha
-- ---------------------------------------------------------------------
-- Quem exclui um paciente, um tratamento ou uma consulta segura primeiro o que está excluindo e depois os
-- débitos que apontam para ele. As operações abaixo seguem a mesma ordem: ninguém fica esperando em círculo.
-- Roda com o acesso de quem chama; o que a pessoa não pode mudar fica sem trava, e a gravação decide.
CREATE OR REPLACE FUNCTION public.travar_antes_do_debito(p_paciente UUID, p_orcamento UUID, p_tratamento UUID, p_agendamento BIGINT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
    PERFORM 1 FROM public.pacientes p WHERE p.id = p_paciente FOR KEY SHARE;
    PERFORM 1 FROM public.orcamentos o WHERE o.id = p_orcamento FOR KEY SHARE;
    PERFORM 1 FROM public.paciente_tratamentos t WHERE t.id = p_tratamento FOR KEY SHARE;
    PERFORM 1 FROM public.agendamentos a WHERE a.id = p_agendamento FOR KEY SHARE;
END;
$$;

-- p_valor é quanto da dívida foi pago. O que o paciente desembolsou de fato
-- (com taxa repassada, por exemplo) vai em p_formas; p_liquido é o que entrou.
CREATE OR REPLACE FUNCTION public.debito_receber(
    p_debito BIGINT, p_valor NUMERIC, p_liquido NUMERIC, p_formas JSONB,
    p_taxa_id TEXT DEFAULT NULL, p_taxa_nome TEXT DEFAULT NULL, p_taxa_percentual NUMERIC DEFAULT NULL,
    p_quando TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v public.paciente_debitos;
    v_valor NUMERIC := round(coalesce(p_valor, 0), 2);
    v_liquido NUMERIC := round(coalesce(p_liquido, p_valor), 2);
    v_quando TIMESTAMPTZ := least(coalesce(p_quando, now()), now());
    v_pago BIGINT;
BEGIN
    SELECT * INTO v FROM public.paciente_debitos WHERE id = p_debito;
    PERFORM public.travar_antes_do_debito(v.paciente_id, v.orcamento_id, v.tratamento_id, v.agendamento_id);
    SELECT * INTO v FROM public.paciente_debitos WHERE id = p_debito FOR UPDATE;
    IF v.id IS NULL THEN
        IF EXISTS (SELECT 1 FROM public.paciente_debitos WHERE id = p_debito) THEN
            RAISE EXCEPTION 'Seu acesso não permite mexer neste débito.' USING ERRCODE = '42501', HINT = 'sem_modulo';
        END IF;
        RAISE EXCEPTION 'Este débito não foi encontrado. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'debito_nao_encontrado';
    END IF;
    IF v.status <> 'pendente' THEN
        RAISE EXCEPTION 'Este débito já foi recebido ou não está mais em aberto. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'debito_fechado';
    END IF;
    IF v_valor <= 0 OR v_liquido < 0 THEN
        RAISE EXCEPTION 'Informe quanto foi recebido.' USING ERRCODE = 'P0001', HINT = 'valor_invalido';
    END IF;
    IF v_valor > v.valor THEN
        RAISE EXCEPTION 'O valor recebido passa do que está em aberto. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'valor_maior';
    END IF;

    IF v_valor = v.valor THEN
        UPDATE public.paciente_debitos SET status = 'pago', data_pagamento = v_quando, valor_liquido = v_liquido, formas = p_formas,
            taxa_id = p_taxa_id, taxa_nome = p_taxa_nome, taxa_percentual = p_taxa_percentual, forma_pagamento = p_taxa_nome
         WHERE id = p_debito;
        RETURN jsonb_build_object('pago_id', p_debito, 'restante_id', NULL, 'restante', 0);
    END IF;

    -- Parte: o que foi pago vira uma linha; o débito fica com o que falta (debitos_acertar_origem faz a conta).
    INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status, data_pagamento, valor_liquido, formas,
        taxa_id, taxa_nome, taxa_percentual, forma_pagamento, orcamento_id, tratamento_id, agendamento_id, profissional_id,
        origem_debito_id, vencimento, parcela, parcelas)
    VALUES (v.paciente_id, v.clinica_id, v.descricao, v_valor, 'pago', v_quando, v_liquido, p_formas,
        p_taxa_id, p_taxa_nome, p_taxa_percentual, p_taxa_nome, v.orcamento_id, v.tratamento_id, v.agendamento_id, v.profissional_id,
        p_debito, v.vencimento, v.parcela, v.parcelas)
    RETURNING id INTO v_pago;
    RETURN jsonb_build_object('pago_id', v_pago, 'restante_id', p_debito,
        'restante', (SELECT d.valor FROM public.paciente_debitos d WHERE d.id = p_debito));
END;
$$;

CREATE OR REPLACE FUNCTION public.debito_parcelar(p_debito BIGINT, p_parcelas JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v public.paciente_debitos;
    v_n INTEGER := CASE WHEN jsonb_typeof(p_parcelas) = 'array' THEN jsonb_array_length(p_parcelas) ELSE 0 END;
    v_ids BIGINT[];
    v_novo BIGINT;
BEGIN
    SELECT * INTO v FROM public.paciente_debitos WHERE id = p_debito;
    PERFORM public.travar_antes_do_debito(v.paciente_id, v.orcamento_id, v.tratamento_id, v.agendamento_id);
    SELECT * INTO v FROM public.paciente_debitos WHERE id = p_debito FOR UPDATE;
    IF v.id IS NULL THEN
        IF EXISTS (SELECT 1 FROM public.paciente_debitos WHERE id = p_debito) THEN
            RAISE EXCEPTION 'Seu acesso não permite mexer neste débito.' USING ERRCODE = '42501', HINT = 'sem_modulo';
        END IF;
        RAISE EXCEPTION 'Este débito não foi encontrado. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'debito_nao_encontrado';
    END IF;
    IF v.status <> 'pendente' THEN
        RAISE EXCEPTION 'Este débito já foi recebido ou não está mais em aberto. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'debito_fechado';
    END IF;
    IF v.parcelas IS NOT NULL THEN
        RAISE EXCEPTION 'Este débito já está parcelado.' USING ERRCODE = 'P0001', HINT = 'debito_parcelado';
    END IF;
    IF v_n NOT BETWEEN 2 AND 60 THEN
        RAISE EXCEPTION 'Escolha de 2 a 60 parcelas.' USING ERRCODE = 'P0001', HINT = 'parcelas_invalidas';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_parcelas) x
                WHERE coalesce((x ->> 'valor')::numeric, 0) <= 0 OR nullif(x ->> 'vencimento', '') IS NULL)
       OR (SELECT sum((x ->> 'valor')::numeric) FROM jsonb_array_elements(p_parcelas) x) <> v.valor THEN
        RAISE EXCEPTION 'A soma das parcelas precisa fechar o valor do débito.' USING ERRCODE = 'P0001', HINT = 'soma_diferente';
    END IF;

    -- A primeira parcela é a própria linha: quem já aponta para o débito continua certo.
    UPDATE public.paciente_debitos SET vencimento = (p_parcelas -> 0 ->> 'vencimento')::date, parcela = 1, parcelas = v_n WHERE id = p_debito;
    v_ids := ARRAY[p_debito];
    FOR i IN 1 .. v_n - 1 LOOP
        INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id, tratamento_id, agendamento_id,
            profissional_id, origem_debito_id, vencimento, parcela, parcelas)
        VALUES (v.paciente_id, v.clinica_id, v.descricao, (p_parcelas -> i ->> 'valor')::numeric, 'pendente', v.orcamento_id, v.tratamento_id,
            v.agendamento_id, v.profissional_id, p_debito, (p_parcelas -> i ->> 'vencimento')::date, i + 1, v_n)
        RETURNING id INTO v_novo;
        v_ids := v_ids || v_novo;
    END LOOP;
    RETURN jsonb_build_object('ids', to_jsonb(v_ids));
END;
$$;

-- Atendeu e não recebeu: a consulta fica concluída com 0 no caixa e o valor vira débito do paciente.
CREATE OR REPLACE FUNCTION public.consulta_virar_debito(p_agendamento BIGINT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    a public.agendamentos;
    v_valor NUMERIC;
    v_id BIGINT;
BEGIN
    SELECT * INTO a FROM public.agendamentos WHERE id = p_agendamento;
    PERFORM public.travar_antes_do_debito(a.paciente_id, NULL, a.tratamento_id, NULL);
    SELECT * INTO a FROM public.agendamentos WHERE id = p_agendamento FOR UPDATE;
    IF a.id IS NULL THEN
        IF EXISTS (SELECT 1 FROM public.agendamentos WHERE id = p_agendamento) THEN
            RAISE EXCEPTION 'Seu acesso não permite concluir esta consulta.' USING ERRCODE = '42501', HINT = 'sem_modulo';
        END IF;
        RAISE EXCEPTION 'Esta consulta não foi encontrada. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'consulta_nao_encontrada';
    END IF;
    IF a.status = 'concluido' THEN
        RAISE EXCEPTION 'Esta consulta já foi concluída. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'consulta_ja_concluida';
    END IF;
    IF a.status IN ('cancelado', 'faltou', 'falta') THEN
        RAISE EXCEPTION 'Esta consulta foi cancelada ou o paciente faltou.' USING ERRCODE = 'P0001', HINT = 'consulta_nao_atendida';
    END IF;
    IF a.paciente_id IS NULL THEN
        RAISE EXCEPTION 'A consulta não tem paciente.' USING ERRCODE = 'P0001', HINT = 'sem_paciente';
    END IF;
    IF EXISTS (SELECT 1 FROM public.paciente_debitos d WHERE d.agendamento_id = p_agendamento AND d.paciente_id = a.paciente_id AND d.status <> 'cancelado') THEN
        RAISE EXCEPTION 'Esta consulta já tem um débito lançado.' USING ERRCODE = 'P0001', HINT = 'consulta_com_debito';
    END IF;
    v_valor := greatest(0, round(coalesce(a.valor_final, a.valor, 0)::numeric, 2));
    IF v_valor = 0 THEN
        RAISE EXCEPTION 'Esta consulta não tem valor a receber.' USING ERRCODE = 'P0001', HINT = 'sem_valor';
    END IF;

    UPDATE public.agendamentos SET status = 'concluido', data_pagamento = NULL, valor_bruto = 0, valor_liquido = 0,
        taxa_id = NULL, taxa_nome = NULL, taxa_percentual = NULL, formas = NULL
     WHERE id = p_agendamento;
    INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status, agendamento_id, tratamento_id, profissional_id, created_at)
    VALUES (a.paciente_id, a.clinica_id, coalesce(nullif(btrim(a.procedimento), ''), 'Atendimento'), v_valor, 'pendente',
        a.id, a.tratamento_id, a.profissional_id, least(coalesce(a.data_hora, now()), now()))
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

-- Roda como dono porque mexe também na agenda: quem cuida de orçamento pode não
-- ter o módulo Agenda, e metade da operação não pode ficar para trás.
CREATE OR REPLACE FUNCTION public.orcamento_desfazer_aprovacao(p_orcamento UUID, p_motivo TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    o public.orcamentos;
    v_motivo TEXT := nullif(btrim(coalesce(p_motivo, '')), '');
    v_debitos INTEGER;
    v_valor NUMERIC;
    v_cancelados INTEGER;
    v_mantidos INTEGER;
    v_consultas INTEGER;
    v_pago NUMERIC;
BEGIN
    SELECT * INTO o FROM public.orcamentos WHERE id = p_orcamento;
    PERFORM 1 FROM public.pacientes p WHERE p.id = o.paciente_id FOR KEY SHARE;
    -- NO KEY: quem está recebendo uma parte deste orçamento termina; o que sobrar em aberto é cancelado aqui.
    SELECT * INTO o FROM public.orcamentos WHERE id = p_orcamento FOR NO KEY UPDATE;
    IF o.id IS NULL OR NOT public.user_tem_algum_modulo(o.clinica_id, ARRAY['orcamentos', 'ficha_paciente']) THEN
        RAISE EXCEPTION 'Este orçamento não foi encontrado. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'orcamento_nao_encontrado';
    END IF;
    IF o.status <> 'aprovado' THEN
        RAISE EXCEPTION 'Este orçamento não está mais aprovado. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'orcamento_nao_aprovado';
    END IF;
    IF v_motivo IS NULL THEN
        RAISE EXCEPTION 'Informe o motivo.' USING ERRCODE = 'P0001', HINT = 'motivo_obrigatorio';
    END IF;

    WITH c AS (
        UPDATE public.paciente_debitos SET status = 'cancelado', cancelado_motivo = left('Aprovação desfeita: ' || v_motivo, 500)
         WHERE orcamento_id = p_orcamento AND status = 'pendente' RETURNING valor)
    SELECT count(*), coalesce(sum(valor), 0) INTO v_debitos, v_valor FROM c;
    -- Consulta atendida é tratamento começado, mesmo que ninguém tenha mudado a situação dele na ficha: continua lá e pode ser cobrado.
    UPDATE public.paciente_tratamentos t SET status = 'andamento'
     WHERE t.orcamento_id = p_orcamento AND t.status = 'planejado'
       AND EXISTS (SELECT 1 FROM public.agendamentos a WHERE a.tratamento_id = t.id AND a.paciente_id = t.paciente_id AND a.status IN ('concluido', 'fiado'));
    WITH c AS (
        UPDATE public.paciente_tratamentos SET status = 'cancelado'
         WHERE orcamento_id = p_orcamento AND status = 'planejado' RETURNING 1)
    SELECT count(*) INTO v_cancelados FROM c;
    SELECT count(*) INTO v_mantidos FROM public.paciente_tratamentos
     WHERE orcamento_id = p_orcamento AND status NOT IN ('planejado', 'cancelado');
    -- Consulta marcada que o orçamento cobria volta a precisar de preço: a tela avisa quantas são. O vínculo com o
    -- tratamento cancelado sai junto, senão a consulta pareceria coberta por um débito que não existe mais.
    WITH c AS (
        UPDATE public.agendamentos SET orcamento_id = NULL, tratamento_id = CASE
               WHEN EXISTS (SELECT 1 FROM public.paciente_tratamentos t WHERE t.id = agendamentos.tratamento_id AND t.status = 'cancelado') THEN NULL
               ELSE tratamento_id END
         WHERE orcamento_id = p_orcamento AND coalesce(status, 'agendado') NOT IN ('concluido', 'fiado', 'faltou', 'falta', 'cancelado') RETURNING 1)
    SELECT count(*) INTO v_consultas FROM c;
    SELECT coalesce(sum(d.valor), 0) INTO v_pago FROM public.paciente_debitos d WHERE d.orcamento_id = p_orcamento AND d.status = 'pago';

    UPDATE public.orcamentos SET status = 'recusado', status_desde = now(), aprovado_em = NULL, recusado_em = now(), proximo_contato = NULL,
        motivo_recusa = left('Aprovação de ' || to_char(coalesce(o.aprovado_em, now()) AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY')
                             || ' desfeita: ' || v_motivo, 1000)
     WHERE id = p_orcamento;

    RETURN jsonb_build_object('debitos_cancelados', v_debitos, 'valor_cancelado', v_valor, 'tratamentos_cancelados', v_cancelados,
        'tratamentos_mantidos', v_mantidos, 'consultas_marcadas', v_consultas, 'valor_pago', v_pago);
END;
$$;

DO $$
DECLARE
    f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'debito_receber(BIGINT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT, NUMERIC, TIMESTAMPTZ)', 'debito_parcelar(BIGINT, JSONB)',
        'consulta_virar_debito(BIGINT)', 'orcamento_desfazer_aprovacao(UUID, TEXT)', 'travar_antes_do_debito(UUID, UUID, UUID, BIGINT)'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- 6. Comissão: levar o que está lançado até o que deveria estar
--
-- Para cada regra compara o que a origem vale agora com o que já foi pago e
-- com o que está pendente, e acerta a linha pendente (no máximo uma por
-- origem e regra). Rodar de novo não muda nada. Quem já tem comissão desta
-- origem continua nas regras e no percentual da época: mudar, excluir ou criar
-- regra depois não mexe no que passou. A numeração das consultas e dos débitos
-- é uma só para a plataforma inteira: só conta o que é da rede da clínica.
-- ---------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS comissoes_pendente_uidx ON public.comissoes_lancamentos
    (origem, origem_id, gatilho, regra_id, profissional_id, clinica_id)
    WHERE status = 'pendente' AND origem IS NOT NULL AND origem <> 'ajuste';
CREATE INDEX IF NOT EXISTS comissoes_origem_idx ON public.comissoes_lancamentos (origem, origem_id) WHERE origem IS NOT NULL;

CREATE OR REPLACE FUNCTION public.comissao_acertar(
    p_origem TEXT, p_origem_id TEXT, p_gatilho TEXT, p_clinica BIGINT, p_profissional BIGINT, p_paciente UUID, p_agendamento BIGINT,
    p_base NUMERIC, p_descricao TEXT, p_dia DATE, p_criar BOOLEAN, p_fracao NUMERIC DEFAULT 1)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    r RECORD;
    v_falta NUMERIC;
    v_descricao TEXT;
    v_hoje DATE := public.hoje_br();
    v_rede BIGINT[] := ARRAY(SELECT c.id FROM public.clinicas c JOIN public.clinicas esta ON esta.id = p_clinica WHERE c.id = esta.id OR c.rede_id = esta.rede_id);
BEGIN
    -- Quem estiver pagando estas comissões agora termina antes: a conta abaixo lê o resultado.
    PERFORM 1 FROM public.comissoes_lancamentos l
      WHERE l.origem = p_origem AND l.origem_id = p_origem_id AND l.gatilho = p_gatilho AND l.status <> 'cancelado' AND l.clinica_id = ANY (v_rede) FOR UPDATE;

    FOR r IN
        WITH tem AS (
            SELECT l.regra_id, l.percentual_comissao AS percentual, l.profissional_id, l.clinica_id,
                   coalesce(sum(l.valor_comissao) FILTER (WHERE l.status = 'pago'), 0) AS pago,
                   coalesce(sum(l.valor_comissao) FILTER (WHERE l.status = 'pendente'), 0) AS pendente,
                   coalesce(max(l.valor_comissao), 0) AS fixo
              FROM public.comissoes_lancamentos l
             WHERE l.origem = p_origem AND l.origem_id = p_origem_id AND l.gatilho = p_gatilho AND l.status <> 'cancelado' AND l.clinica_id = ANY (v_rede)
             GROUP BY 1, 2, 3, 4
        )
        SELECT t.regra_id, t.percentual, t.profissional_id, t.clinica_id, t.pago, t.pendente,
               CASE WHEN p_base <= 0 OR t.profissional_id IS DISTINCT FROM p_profissional OR t.clinica_id IS DISTINCT FROM p_clinica THEN 0
                    WHEN t.percentual IS NOT NULL THEN round(p_base * t.percentual / 100, 2)
                    ELSE t.fixo END AS alvo
          FROM tem t
        UNION ALL
        SELECT g.id, CASE WHEN g.tipo = 'percentual' THEN least(g.valor, 100) END, g.profissional_id, g.clinica_id, 0, 0,
               round(CASE WHEN g.tipo = 'percentual' THEN p_base * least(g.valor, 100) / 100 ELSE g.valor * p_fracao END, 2)
          FROM public.comissoes_regras g
         WHERE p_criar AND p_base > 0 AND coalesce(g.ativo, true) AND g.valor > 0
           AND g.clinica_id = p_clinica AND g.profissional_id = p_profissional AND g.gatilho = p_gatilho
           AND NOT EXISTS (SELECT 1 FROM tem t WHERE t.regra_id = g.id AND t.profissional_id = g.profissional_id AND t.clinica_id = g.clinica_id)
           -- Já há comissão desta origem: só volta a que tinha sido cancelada junto com ela, não a de uma regra criada depois.
           AND (NOT EXISTS (SELECT 1 FROM tem t WHERE t.profissional_id = g.profissional_id AND t.clinica_id = g.clinica_id)
                OR EXISTS (SELECT 1 FROM public.comissoes_lancamentos l WHERE l.origem = p_origem AND l.origem_id = p_origem_id AND l.gatilho = p_gatilho
                              AND l.regra_id = g.id AND l.profissional_id = g.profissional_id AND l.clinica_id = g.clinica_id))
    LOOP
        v_falta := r.alvo - r.pago;
        IF v_falta = 0 THEN
            UPDATE public.comissoes_lancamentos l SET status = 'cancelado'
             WHERE l.origem = p_origem AND l.origem_id = p_origem_id AND l.gatilho = p_gatilho AND l.status = 'pendente'
               AND l.regra_id IS NOT DISTINCT FROM r.regra_id AND l.percentual_comissao IS NOT DISTINCT FROM r.percentual
               AND l.profissional_id = r.profissional_id AND l.clinica_id = r.clinica_id;
            CONTINUE;
        END IF;

        v_descricao := CASE WHEN r.pago = 0 THEN '' WHEN v_falta < 0 THEN 'Estorno: ' ELSE 'Diferença: ' END || p_descricao;
        UPDATE public.comissoes_lancamentos l SET
            descricao = v_descricao,
            valor_comissao = v_falta,
            valor_base = CASE WHEN r.pago = 0 THEN p_base ELSE 0 END,
            competencia = CASE WHEN r.pago = 0 THEN coalesce(p_dia, l.competencia) ELSE l.competencia END
         WHERE l.origem = p_origem AND l.origem_id = p_origem_id AND l.gatilho = p_gatilho AND l.status = 'pendente'
           AND l.regra_id IS NOT DISTINCT FROM r.regra_id AND l.percentual_comissao IS NOT DISTINCT FROM r.percentual
           AND l.profissional_id = r.profissional_id AND l.clinica_id = r.clinica_id;
        CONTINUE WHEN FOUND;

        -- O acerto do que já foi pago entra no mês de hoje: o mês pago não muda.
        INSERT INTO public.comissoes_lancamentos (profissional_id, clinica_id, paciente_id, agendamento_id, regra_id, descricao,
            valor_base, percentual_comissao, valor_comissao, status, origem, origem_id, gatilho, competencia)
        SELECT r.profissional_id, r.clinica_id, p_paciente, p_agendamento, r.regra_id, v_descricao,
               CASE WHEN r.pago = 0 THEN p_base ELSE 0 END, r.percentual, v_falta, 'pendente', p_origem, p_origem_id, p_gatilho,
               CASE WHEN r.pago = 0 THEN coalesce(p_dia, v_hoje) ELSE v_hoje END
         WHERE EXISTS (SELECT 1 FROM public.profissionais p WHERE p.id = r.profissional_id)
           AND EXISTS (SELECT 1 FROM public.clinicas c WHERE c.id = r.clinica_id);
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.comissao_acertar(TEXT, TEXT, TEXT, BIGINT, BIGINT, UUID, BIGINT, NUMERIC, TEXT, DATE, BOOLEAN, NUMERIC)
    FROM PUBLIC, anon, authenticated;

-- Consulta recebida. Fiado, cancelada, falta e excluída não geram; coberta por orçamento vale 0.
CREATE OR REPLACE FUNCTION public.comissao_da_consulta()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_antes NUMERIC := 0;
    v_agora NUMERIC := 0;
    v_dia DATE;
BEGIN
    IF TG_OP <> 'INSERT' AND OLD.status = 'concluido' THEN
        v_antes := greatest(0, coalesce(OLD.valor_liquido, OLD.valor_final, OLD.valor, 0));
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.status = 'concluido' THEN
        v_agora := greatest(0, coalesce(NEW.valor_liquido, NEW.valor_final, NEW.valor, 0));
    END IF;
    IF v_antes = 0 AND v_agora = 0 THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'DELETE' THEN
        -- Paciente excluído leva a consulta junto, mas o trabalho foi feito: a comissão fica.
        IF OLD.paciente_id IS NULL OR EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = OLD.paciente_id) THEN
            PERFORM public.comissao_acertar('agendamento', OLD.id::text, 'debito_recebido', OLD.clinica_id, OLD.profissional_id, OLD.paciente_id,
                NULL, 0, coalesce(OLD.procedimento, 'Atendimento'), NULL, false);
        END IF;
        RETURN NULL;
    END IF;
    IF TG_OP = 'UPDATE' AND v_antes = v_agora
       AND NEW.profissional_id IS NOT DISTINCT FROM OLD.profissional_id AND NEW.clinica_id IS NOT DISTINCT FROM OLD.clinica_id
       AND NEW.data_pagamento IS NOT DISTINCT FROM OLD.data_pagamento THEN
        RETURN NULL;
    END IF;

    v_dia := (coalesce(NEW.data_pagamento, NEW.data_hora) AT TIME ZONE 'America/Sao_Paulo')::date;
    PERFORM public.comissao_acertar('agendamento', NEW.id::text, 'debito_recebido', NEW.clinica_id, NEW.profissional_id, NEW.paciente_id, NEW.id,
        v_agora, 'Recebimento: ' || coalesce(nullif(btrim(NEW.procedimento), ''), 'Atendimento'),
        CASE WHEN v_agora > 0 THEN v_dia END,
        -- Consulta antiga que só muda de valor não ganha comissão que não tinha.
        v_antes = 0 OR NEW.profissional_id IS DISTINCT FROM OLD.profissional_id OR NEW.clinica_id IS DISTINCT FROM OLD.clinica_id);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.comissao_do_debito()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_antes NUMERIC := 0;
    v_agora NUMERIC := 0;
    v_clinica BIGINT;
    v_total NUMERIC;
BEGIN
    IF TG_OP <> 'INSERT' AND OLD.status = 'pago' THEN
        v_antes := greatest(0, coalesce(OLD.valor_liquido, OLD.valor, 0));
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.status = 'pago' THEN
        v_agora := greatest(0, coalesce(NEW.valor_liquido, NEW.valor, 0));
    END IF;
    IF v_antes = 0 AND v_agora = 0 THEN
        RETURN NULL;
    END IF;

    SELECT p.clinica_id INTO v_clinica FROM public.pacientes p WHERE p.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.paciente_id ELSE NEW.paciente_id END;
    IF TG_OP = 'DELETE' THEN
        IF FOUND THEN
            PERFORM public.comissao_acertar('debito', OLD.id::text, 'debito_recebido', coalesce(OLD.clinica_id, v_clinica), OLD.profissional_id,
                OLD.paciente_id, NULL, 0, OLD.descricao, NULL, false);
        END IF;
        RETURN NULL;
    END IF;
    IF TG_OP = 'UPDATE' AND v_antes = v_agora
       AND NEW.profissional_id IS NOT DISTINCT FROM OLD.profissional_id AND NEW.clinica_id IS NOT DISTINCT FROM OLD.clinica_id
       AND NEW.data_pagamento IS NOT DISTINCT FROM OLD.data_pagamento THEN
        RETURN NULL;
    END IF;

    -- Regra de valor fixo é por débito, não por pagamento: a parte paga leva a fração dela no débito inteiro. No orçamento
    -- o inteiro é o valor dele, que pode ter mais de um débito (aprovação desfeita e refeita).
    SELECT q.valor_total INTO v_total FROM public.orcamentos q WHERE q.id = NEW.orcamento_id;
    IF coalesce(v_total, 0) <= 0 THEN
        WITH RECURSIVE sobe AS (
            SELECT d.origem_debito_id, coalesce(d.valor_original, d.valor) AS total, 1 AS nivel FROM public.paciente_debitos d WHERE d.id = NEW.id
            UNION ALL
            SELECT d.origem_debito_id, coalesce(d.valor_original, d.valor), s.nivel + 1
              FROM sobe s JOIN public.paciente_debitos d ON d.id = s.origem_debito_id AND d.paciente_id = NEW.paciente_id WHERE s.nivel < 10
        )
        SELECT s.total INTO v_total FROM sobe s ORDER BY s.nivel DESC LIMIT 1;
    END IF;

    PERFORM public.comissao_acertar('debito', NEW.id::text, 'debito_recebido', coalesce(NEW.clinica_id, v_clinica), NEW.profissional_id,
        NEW.paciente_id, NEW.agendamento_id, v_agora, 'Recebimento: ' || NEW.descricao,
        CASE WHEN v_agora > 0 THEN (NEW.data_pagamento AT TIME ZONE 'America/Sao_Paulo')::date END,
        v_antes = 0 OR NEW.profissional_id IS DISTINCT FROM OLD.profissional_id OR NEW.clinica_id IS DISTINCT FROM OLD.clinica_id,
        CASE WHEN coalesce(v_total, 0) > 0 THEN least(1, NEW.valor / v_total) ELSE 1 END);
    RETURN NULL;
END;
$$;

-- O valor do tratamento com o desconto do orçamento repartido entre os itens.
CREATE OR REPLACE FUNCTION public.tratamento_com_desconto(p_valor NUMERIC, p_orcamento UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT round(greatest(0, coalesce(p_valor, 0) * coalesce((
        SELECT CASE WHEN sum(i.valor_total) > 0 THEN least(1, q.valor_total / sum(i.valor_total)) END
          FROM public.orcamentos q JOIN public.orcamento_itens i ON i.orcamento_id = q.id WHERE q.id = p_orcamento GROUP BY q.valor_total), 1)), 2);
$$;
REVOKE ALL ON FUNCTION public.tratamento_com_desconto(NUMERIC, UUID) FROM PUBLIC, anon, authenticated;

-- Tratamento concluído: o valor com o desconto do orçamento repartido, para quem executou (nunca para quem clicou).
CREATE OR REPLACE FUNCTION public.comissao_do_tratamento()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_feito BOOLEAN := TG_OP <> 'DELETE' AND NEW.status = 'concluido';
    v_estava BOOLEAN := TG_OP <> 'INSERT' AND OLD.status = 'concluido';
    t public.paciente_tratamentos;
    o public.orcamentos;
    v_clinica BIGINT;
BEGIN
    IF NOT v_feito AND NOT v_estava THEN
        RETURN NULL;
    END IF;
    IF TG_OP = 'UPDATE' AND v_feito AND v_estava AND NEW.valor IS NOT DISTINCT FROM OLD.valor
       AND NEW.profissional_id IS NOT DISTINCT FROM OLD.profissional_id AND NEW.clinica_id IS NOT DISTINCT FROM OLD.clinica_id THEN
        RETURN NULL;
    END IF;
    t := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    SELECT p.clinica_id INTO v_clinica FROM public.pacientes p WHERE p.id = t.paciente_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT * INTO o FROM public.orcamentos x WHERE x.id = t.orcamento_id;
    PERFORM public.comissao_acertar('tratamento', t.id::text, 'tratamento_finalizado', coalesce(t.clinica_id, o.clinica_id, v_clinica),
        coalesce(t.profissional_id, o.profissional_id), t.paciente_id, NULL,
        CASE WHEN v_feito THEN public.tratamento_com_desconto(t.valor, t.orcamento_id) ELSE 0 END, 'Tratamento concluído: ' || t.procedimento,
        CASE WHEN v_feito AND NOT v_estava THEN public.hoje_br() END,
        NOT v_estava OR (TG_OP = 'UPDATE' AND (NEW.profissional_id IS DISTINCT FROM OLD.profissional_id
                                               OR NEW.clinica_id IS DISTINCT FROM OLD.clinica_id OR coalesce(OLD.valor, 0) <= 0)));
    RETURN NULL;
END;
$$;

-- A comissão dos tratamentos já concluídos acompanha o valor e o desconto do orçamento aprovado por último. Não cria a que
-- não havia: isso é de quem conclui.
CREATE OR REPLACE FUNCTION public.comissao_dos_concluidos(p_orcamento UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.comissao_acertar('tratamento', t.id::text, 'tratamento_finalizado', coalesce(t.clinica_id, q.clinica_id), coalesce(t.profissional_id, q.profissional_id),
               t.paciente_id, NULL, public.tratamento_com_desconto(t.valor, q.id), 'Tratamento concluído: ' || t.procedimento, NULL, false)
      FROM public.paciente_tratamentos t JOIN public.orcamentos q ON q.id = t.orcamento_id
     WHERE q.id = p_orcamento AND q.status = 'aprovado' AND t.status = 'concluido';
$$;
REVOKE ALL ON FUNCTION public.comissao_dos_concluidos(UUID) FROM PUBLIC, anon, authenticated;

-- Aprovado de novo com outro valor, o tratamento que tinha continuado na ficha passa a valer o que vale o item.
CREATE OR REPLACE FUNCTION public.orcamento_levar_valores()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_TABLE_NAME = 'orcamentos' THEN
        UPDATE public.paciente_tratamentos t SET valor = i.valor_total
          FROM public.orcamento_itens i
         WHERE i.orcamento_id = NEW.id AND t.id = i.tratamento_id AND t.status <> 'cancelado' AND t.valor IS DISTINCT FROM i.valor_total;
        PERFORM public.comissao_dos_concluidos(NEW.id);
    ELSE
        -- Os itens mudados sem internet chegam depois da aprovação, e o desconto se reparte por todos.
        PERFORM public.comissao_dos_concluidos(CASE WHEN TG_OP = 'DELETE' THEN OLD.orcamento_id ELSE NEW.orcamento_id END);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.orcamento_levar_valores() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_orcamento_levar_valores ON public.orcamentos;
CREATE TRIGGER trg_orcamento_levar_valores
    AFTER UPDATE ON public.orcamentos
    FOR EACH ROW WHEN (NEW.status = 'aprovado' AND OLD.status IS DISTINCT FROM 'aprovado') EXECUTE FUNCTION public.orcamento_levar_valores();
DROP TRIGGER IF EXISTS trg_orcamento_levar_valores ON public.orcamento_itens;
CREATE TRIGGER trg_orcamento_levar_valores
    AFTER INSERT OR UPDATE OF valor_total OR DELETE ON public.orcamento_itens
    FOR EACH ROW EXECUTE FUNCTION public.orcamento_levar_valores();

CREATE OR REPLACE FUNCTION public.comissao_do_orcamento()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_agora BOOLEAN := TG_OP <> 'DELETE' AND NEW.status = 'aprovado';
    v_antes BOOLEAN := TG_OP <> 'INSERT' AND OLD.status = 'aprovado';
    o public.orcamentos;
BEGIN
    IF v_agora = v_antes THEN
        RETURN NULL; -- orçamento aprovado não muda de valor nem de profissional pela tela
    END IF;
    o := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    IF NOT EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = o.paciente_id) THEN
        RETURN NULL;
    END IF;
    PERFORM public.comissao_acertar('orcamento', o.id::text, 'orcamento_aprovado', o.clinica_id, o.profissional_id, o.paciente_id, NULL,
        CASE WHEN v_agora THEN o.valor_total ELSE 0 END, 'Orçamento aprovado',
        CASE WHEN v_agora THEN (coalesce(o.aprovado_em, now()) AT TIME ZONE 'America/Sao_Paulo')::date END, v_agora);
    RETURN NULL;
END;
$$;

DO $$
DECLARE
    x RECORD;
BEGIN
    FOR x IN SELECT * FROM (VALUES
        ('comissao_da_consulta', 'agendamentos'), ('comissao_do_debito', 'paciente_debitos'),
        ('comissao_do_tratamento', 'paciente_tratamentos'), ('comissao_do_orcamento', 'orcamentos')
    ) AS v(funcao, tabela) LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%I() FROM PUBLIC, anon, authenticated', x.funcao);
        EXECUTE format('DROP TRIGGER IF EXISTS trg_%s ON public.%I', x.funcao, x.tabela);
        EXECUTE format('CREATE TRIGGER trg_%s AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.%I()',
                       x.funcao, x.tabela, x.funcao);
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- 7. Comissão: o que a pessoa grava e o pagamento
-- ---------------------------------------------------------------------
-- Roda como quem grava (SECURITY INVOKER) de propósito: é assim que separa a
-- gravação direta de uma pessoa da que vem dos gatilhos e funções acima.
CREATE OR REPLACE FUNCTION public.comissoes_lancamentos_conferir()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
    NEW.status := coalesce(NEW.status, 'pendente');
    IF NEW.status <> 'pago' THEN
        NEW.data_pagamento := NULL;
        NEW.pago_por := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'pago' OR NEW.data_pagamento IS DISTINCT FROM OLD.data_pagamento THEN
        -- Só ao pagar ou trocar o dia: comissão paga há tempos, sem dia ou com o dia errado, não barra a exclusão do paciente.
        NEW.data_pagamento := coalesce(NEW.data_pagamento, public.hoje_br());
        IF NEW.data_pagamento > public.hoje_br() THEN
            RAISE EXCEPTION 'A data do pagamento não pode ser no futuro.' USING ERRCODE = 'P0001', HINT = 'data_futura';
        END IF;
        IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'pago' THEN
            NEW.pago_por := coalesce(public.meu_nome(), NEW.pago_por);
        END IF;
    END IF;
    IF current_user NOT IN ('authenticated', 'anon') THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        NEW.origem := OLD.origem;
        NEW.origem_id := OLD.origem_id;
        NEW.gatilho := OLD.gatilho;
        NEW.regra_id := OLD.regra_id;
        IF coalesce(OLD.origem, 'ajuste') <> 'ajuste' THEN
            IF OLD.status = 'cancelado' AND NEW.status <> 'cancelado' THEN
                RAISE EXCEPTION 'Esta comissão foi cancelada: o recebimento, o tratamento ou a aprovação dela foi desfeito. Atualize a tela.'
                    USING ERRCODE = 'P0001', HINT = 'comissao_cancelada';
            END IF;
            -- Valor, de quem é e o mês são conta do banco: a cópia velha de um computador não muda nenhum deles.
            NEW.profissional_id := OLD.profissional_id;
            NEW.clinica_id := OLD.clinica_id;
            NEW.paciente_id := OLD.paciente_id;
            NEW.agendamento_id := OLD.agendamento_id;
            NEW.descricao := OLD.descricao;
            NEW.valor_base := OLD.valor_base;
            NEW.percentual_comissao := OLD.percentual_comissao;
            NEW.valor_comissao := OLD.valor_comissao;
            NEW.competencia := OLD.competencia;
        END IF;
        RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM public.comissoes_lancamentos l WHERE l.id = NEW.id) THEN
        RETURN NEW;
    END IF;
    NEW.origem := 'ajuste';
    NEW.origem_id := NULL;
    NEW.gatilho := NULL;
    NEW.competencia := coalesce(NEW.competencia, public.hoje_br());
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.comissoes_lancamentos_conferir() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_comissoes_lancamentos_conferir ON public.comissoes_lancamentos;
CREATE TRIGGER trg_comissoes_lancamentos_conferir
    BEFORE INSERT OR UPDATE ON public.comissoes_lancamentos
    FOR EACH ROW EXECUTE FUNCTION public.comissoes_lancamentos_conferir();

-- Comissão de regra é do banco. A cópia que uma versão antiga da tela ou do aplicativo ainda manda é descartada sem erro:
-- o recebimento que ela acompanha já gerou a comissão certa. O número dela entra como excluído, para o computador que a
-- mandou apagar a dele em vez de mostrar duas. Roda antes de comissoes_lancamentos_conferir (a ordem é a do nome).
CREATE OR REPLACE FUNCTION public.comissao_descartar()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.comissoes_lancamentos l WHERE l.id = NEW.id) THEN
        RETURN NEW; -- reenvio de uma que o banco já tem
    END IF;
    IF public.user_has_clinic_access(NEW.clinica_id) THEN
        INSERT INTO public.sync_exclusoes (tabela, linha_id, clinica_id, usuario_id, excluido_em)
        VALUES ('comissoes_lancamentos', NEW.id::text, NEW.clinica_id, auth.uid(), now())
        ON CONFLICT (tabela, linha_id) DO UPDATE SET excluido_em = EXCLUDED.excluido_em;
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.comissao_descartar() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_comissao_descartar ON public.comissoes_lancamentos;
CREATE TRIGGER trg_comissao_descartar
    BEFORE INSERT ON public.comissoes_lancamentos
    FOR EACH ROW WHEN (current_user IN ('authenticated', 'anon') AND (NEW.regra_id IS NOT NULL OR coalesce(NEW.origem, 'ajuste') <> 'ajuste'))
    EXECUTE FUNCTION public.comissao_descartar();

DROP FUNCTION IF EXISTS public.comissoes_pagar(UUID[], DATE);

-- ---------------------------------------------------------------------
-- 8. Índices das colunas novas
-- ---------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS agendamentos_tratamento_idx ON public.agendamentos (tratamento_id) WHERE tratamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agendamentos_orcamento_idx ON public.agendamentos (orcamento_id) WHERE orcamento_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agendamentos_pagamento_idx ON public.agendamentos (clinica_id, data_pagamento) WHERE data_pagamento IS NOT NULL;
CREATE INDEX IF NOT EXISTS paciente_debitos_origem_idx ON public.paciente_debitos (origem_debito_id) WHERE origem_debito_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS paciente_debitos_profissional_idx ON public.paciente_debitos (profissional_id) WHERE profissional_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS paciente_debitos_abertos_idx ON public.paciente_debitos (clinica_id, vencimento) WHERE status = 'pendente';
CREATE INDEX IF NOT EXISTS paciente_debitos_pagos_idx ON public.paciente_debitos (clinica_id, data_pagamento) WHERE status = 'pago';
CREATE INDEX IF NOT EXISTS comissoes_competencia_idx ON public.comissoes_lancamentos (clinica_id, competencia);

-- ---------------------------------------------------------------------
-- 9. Registro que muda de unidade
-- ---------------------------------------------------------------------
-- Registro que mudou de unidade: os computadores da antiga precisam saber que ele saiu de lá, senão a conta em aberto, a
-- consulta ou a tarefa continua na tela deles. O aviso fica entre a versão antiga e a nova: tira a que os da antiga têm, e
-- quem entra nas duas unidades continua com o registro.
CREATE OR REPLACE FUNCTION public.avisar_troca_de_unidade()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.sync_exclusoes (tabela, linha_id, clinica_id, usuario_id, excluido_em)
    VALUES (TG_TABLE_NAME, OLD.id::text, OLD.clinica_id, auth.uid(),
            greatest(now() - interval '1 second', least(OLD.updated_at, now() - interval '1 millisecond')))
    ON CONFLICT (tabela, linha_id) DO UPDATE
        SET clinica_id = EXCLUDED.clinica_id, usuario_id = EXCLUDED.usuario_id, excluido_em = EXCLUDED.excluido_em;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.avisar_troca_de_unidade() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    v_tabela TEXT;
BEGIN
    FOREACH v_tabela IN ARRAY ARRAY['paciente_debitos', 'agendamentos', 'tarefas'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_avisar_troca_de_unidade ON public.%I', v_tabela);
        EXECUTE format('CREATE TRIGGER trg_avisar_troca_de_unidade AFTER UPDATE OF clinica_id ON public.%I
            FOR EACH ROW WHEN (OLD.clinica_id IS NOT NULL AND NEW.clinica_id IS DISTINCT FROM OLD.clinica_id)
            EXECUTE FUNCTION public.avisar_troca_de_unidade()', v_tabela);
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- 10. Fecho
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon;

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261225_dinheiro')
ON CONFLICT (id) DO NOTHING;

COMMIT;
