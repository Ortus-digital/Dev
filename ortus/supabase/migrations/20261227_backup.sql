-- =====================================================================
-- ORTUS — Cópia de segurança de todas as tabelas e devolução do que falta
--
--   backups          ganha onde está guardada (`onde`), quando terminou
--                    (`concluido_em`), quantas linhas tem e o último erro.
--   backup_partes    as linhas de cada tabela, em partes de até uns 4 MB. A
--                    parte que foi para o armazenamento externo fica sem
--                    `dados` e com o endereço em `chave`.
--   backup_tabelas   o que entra na cópia: todas as tabelas de clínica, na
--                    ordem em que voltam. Tabela nova entra sozinha.
--   backup_fotografar  tira a cópia, tudo na mesma transação.
--   backup_devolver  recoloca o que está na cópia e não existe mais. Não
--                    apaga nem altera o que existe, a não ser a ligação que
--                    ficou vazia quando o outro registro foi apagado: ela volta
--                    a apontar para ele. Acesso tirado de alguém não volta por
--                    engano: vínculo, permissão, conexão do Google e TV de
--                    chamada só voltam junto com a clínica ou a pessoa que
--                    também estava apagada. Item de orçamento e marca de
--                    lembrete só voltam junto com o orçamento ou a consulta.
--
-- As funções antigas (criar_backup_completo e restaurar_backup) guardavam seis
-- tabelas e, ao restaurar, apagavam tudo antes de regravar. Passam a recusar
-- com a frase do que fazer. As cópias antigas são convertidas.
--
-- Só o servidor chama (service_role): o dono da plataforma usa pela tela.
-- Idempotente — seguro reexecutar.
-- =====================================================================

BEGIN;

-- Tabela presa por outra transação: desiste em vez de deixar o site esperando.
SET LOCAL lock_timeout = '15s';
-- Sem limite de tempo por comando: num banco grande a conversão passa do que o servidor deixa, e repetir falharia sempre.
SET LOCAL statement_timeout = 0;

-- ---------------------------------------------------------------------
-- 1. Onde a cópia fica guardada
-- ---------------------------------------------------------------------
ALTER TABLE public.backups
    ADD COLUMN IF NOT EXISTS concluido_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS onde TEXT NOT NULL DEFAULT 'banco',
    ADD COLUMN IF NOT EXISTS linhas BIGINT,
    ADD COLUMN IF NOT EXISTS erro TEXT;

CREATE TABLE IF NOT EXISTS public.backup_partes (
    id BIGSERIAL PRIMARY KEY,
    backup_id BIGINT NOT NULL REFERENCES public.backups(id) ON DELETE CASCADE,
    tabela TEXT NOT NULL,
    parte INTEGER NOT NULL,
    linhas INTEGER NOT NULL,
    -- As linhas, como estavam. NULL = esta parte já saiu do banco e mora em `chave`. JSON e não JSONB: o texto
    -- se grava em um terço do tempo, e a cópia inteira tem 55 segundos.
    dados JSON,
    chave TEXT,
    bytes INTEGER,
    sha256 TEXT,
    UNIQUE (backup_id, tabela, parte),
    CHECK (dados IS NOT NULL OR chave IS NOT NULL)
);
-- Grava em metade do tempo e ocupa o mesmo. Servidor sem lz4 fica com a compressão de sempre.
DO $$
BEGIN
    ALTER TABLE public.backup_partes ALTER COLUMN dados SET COMPRESSION lz4;
EXCEPTION WHEN feature_not_supported THEN
    NULL;
END;
$$;
ALTER TABLE public.backup_partes ENABLE ROW LEVEL SECURITY;
-- A policy existe pelo padrão do projeto; sem GRANT, ninguém chega na tabela pela API.
DROP POLICY IF EXISTS backup_partes_select ON public.backup_partes;
CREATE POLICY backup_partes_select ON public.backup_partes FOR SELECT TO authenticated USING (public.is_super_admin());
REVOKE ALL ON TABLE public.backup_partes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.backup_partes_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.backup_partes TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.backup_partes_id_seq TO service_role;

-- As cópias antigas passam para o formato novo (uma parte por tabela). Só sai de `dados` o que foi inteiro
-- para as partes: cópia num formato que não é o de sempre continua guardada como está.
INSERT INTO public.backup_partes (backup_id, tabela, parte, linhas, dados)
SELECT b.id, e.key, 0, jsonb_array_length(e.value), e.value::json
  FROM public.backups b
 CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(b.dados) = 'object' THEN b.dados ELSE '{}'::jsonb END) e
 WHERE jsonb_typeof(e.value) = 'array'
ON CONFLICT DO NOTHING;
-- Sem esta marca a rotina do servidor as trataria como cópia que parou no meio, e apagaria.
UPDATE public.backups b SET concluido_em = coalesce(b.criado_em, now()) WHERE b.dados IS NOT NULL AND b.concluido_em IS NULL;
UPDATE public.backups b SET
    dados = NULL, linhas = (SELECT sum(p.linhas) FROM public.backup_partes p WHERE p.backup_id = b.id)
 WHERE jsonb_typeof(b.dados) = 'object'
   AND NOT EXISTS (
        SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(b.dados) = 'object' THEN b.dados ELSE '{}'::jsonb END) e
         WHERE NOT EXISTS (SELECT 1 FROM public.backup_partes p WHERE p.backup_id = b.id AND p.tabela = e.key AND p.dados::jsonb = e.value));

-- ---------------------------------------------------------------------
-- 2. O que entra na cópia, na ordem em que volta (pai antes de filho)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.backup_tabelas()
RETURNS TABLE (tabela TEXT, nivel INTEGER)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    WITH RECURSIVE t AS (
        SELECT c.oid, c.relname::text AS nome
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r'
           -- Registro técnico, fila e controle: não é dado de clínica, e devolver faria mal
           -- (sync_exclusoes apagaria de novo nos computadores o que acabou de voltar).
           AND c.relname <> ALL (ARRAY[
               'backups', 'backup_partes', 'ortus_schema_migrations', 'falhas_servidor', 'rotinas_execucoes',
               'alertas_operacao', 'limites_publicos', 'armazenamento_envios', 'google_oauth_estados',
               'google_fila', 'google_bloqueios', 'sync_exclusoes', 'suporte_presenca',
               -- Vence em dias, e quem apagou quis cancelar o link.
               'anamnese_links'
           ])
    ), fk AS (
        SELECT DISTINCT x.conrelid AS filho, x.confrelid AS pai
          FROM pg_constraint x
         WHERE x.contype = 'f' AND x.conrelid <> x.confrelid
           AND x.conrelid IN (SELECT oid FROM t) AND x.confrelid IN (SELECT oid FROM t)
    ), n AS (
        SELECT t.oid, t.nome, 0 AS nivel FROM t
        UNION
        SELECT f.oid, f.nome, n.nivel + 1
          FROM n JOIN fk ON fk.pai = n.oid JOIN t f ON f.oid = fk.filho
         WHERE n.nivel < 20
    )
    SELECT n.nome, max(n.nivel) FROM n GROUP BY n.nome ORDER BY 2, 1;
$$;

-- ---------------------------------------------------------------------
-- 3. Fotografar: todas as tabelas, em partes de até uns 4 MB
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.backup_fotografar(p_tipo TEXT DEFAULT 'automatico', p_obs TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '55s'
-- Todas as tabelas no mesmo instante.
SET default_transaction_isolation = 'repeatable read'
AS $$
DECLARE
    v_id BIGINT;
    v_t TEXT;
    v_linhas BIGINT;
    v_partes INTEGER;
    v_kb BIGINT;
BEGIN
    IF NOT pg_try_advisory_xact_lock(hashtext('ortus_backup')) THEN
        RAISE EXCEPTION 'Já há uma cópia de segurança sendo feita. Espere terminar.' USING ERRCODE = 'P0001', HINT = 'backup_em_andamento';
    END IF;

    INSERT INTO public.backups (tipo, observacao) VALUES (left(coalesce(p_tipo, 'automatico'), 40), left(p_obs, 200))
    RETURNING id INTO v_id;

    FOR v_t IN SELECT b.tabela FROM public.backup_tabelas() b LOOP
        EXECUTE format($f$
            INSERT INTO public.backup_partes (backup_id, tabela, parte, linhas, dados, bytes)
            SELECT $1, %L, y.parte, count(*), json_agg(y.j), sum(octet_length(y.j::text))
              FROM (
                SELECT x.j, (sum(octet_length(x.j::text)) OVER (ROWS UNBOUNDED PRECEDING) / 4000000)::int AS parte
                  FROM (SELECT row_to_json(t.*) AS j FROM public.%I t OFFSET 0) x
              ) y
             GROUP BY y.parte
        $f$, v_t, v_t) USING v_id;
    END LOOP;

    -- As contas de acesso, sem a senha: servem para refazer os logins num banco novo.
    INSERT INTO public.backup_partes (backup_id, tabela, parte, linhas, dados)
    SELECT v_id, 'auth.users', 0, count(*), json_agg(json_build_object(
               'id', u.id, 'email', u.email, 'created_at', u.created_at,
               'raw_user_meta_data', u.raw_user_meta_data, 'raw_app_meta_data', u.raw_app_meta_data))
      FROM auth.users u
    HAVING count(*) > 0;

    SELECT coalesce(sum(p.linhas), 0), count(*), coalesce(sum(p.bytes), 0) / 1024
      INTO v_linhas, v_partes, v_kb
      FROM public.backup_partes p WHERE p.backup_id = v_id;
    UPDATE public.backups SET linhas = v_linhas, tamanho_kb = v_kb WHERE id = v_id;

    RETURN jsonb_build_object('id', v_id, 'linhas', v_linhas, 'partes', v_partes, 'kb', v_kb);
END;
$$;

-- ---------------------------------------------------------------------
-- 4. Devolver: recoloca o que está na cópia e não existe mais.
--    Não apaga linha que existe, e da que existe só preenche a ligação que ficou vazia.
--      p_clinica    só o que é desta clínica (NULL = todas)
--      p_pacientes  só o que é destes pacientes (NULL = tudo da clínica)
--      p_simular    faz a conta inteira e desfaz
--    Resposta: { simulacao, total, tabelas: {tabela: n}, nao_voltaram: {tabela: n},
--                religados: {tabela: n}, pacientes: [{id, nome}] (até 500) }.
--    nao_voltaram = estava na cópia, falta no banco e não pôde voltar: hoje existe
--    outro registro igual (mesmo CPF, por exemplo) ou falta aquilo de que ele depende.
--    religados = continuou no banco e voltou a apontar para um registro que voltou
--    (o débito para o tratamento, o pedido de prótese para o paciente).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.backup_devolver(
    p_id BIGINT,
    p_clinica BIGINT DEFAULT NULL,
    p_pacientes UUID[] DEFAULT NULL,
    p_simular BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '55s'
SET lock_timeout = '10s'
AS $$
DECLARE
    r RECORD;
    f RECORD;
    v_cols TEXT[];
    v_sel TEXT[];
    v_onde TEXT;
    v_filtro TEXT;
    v_chave TEXT[];
    v_mesma TEXT;
    v_soltas TEXT;
    v_religar TEXT;
    v_n BIGINT;
    v_faltam BIGINT;
    v_religadas BIGINT;
    v_lista JSONB;
    v_por_tabela JSONB := '{}'::jsonb;
    v_nao_voltaram JSONB := '{}'::jsonb;
    v_religados JSONB := '{}'::jsonb;
    v_total BIGINT := 0;
    v_pacientes JSONB := '[]'::jsonb;
    v_clinicas_fora BIGINT[];
    v_pessoas_fora BIGINT[];
    v_ids_pacientes UUID[] := p_pacientes;
    v_ids_orcamentos UUID[];
    v_ids_consultas BIGINT[];
    v_ids_equipe BIGINT[];
    v_ids_redes UUID[];
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.backup_partes p WHERE p.backup_id = p_id) THEN
        RAISE EXCEPTION 'Esta cópia não existe mais.' USING ERRCODE = 'P0001', HINT = 'backup_ausente';
    END IF;
    -- Enquanto devolve, ninguém esvazia as partes desta cópia: metade voltaria sem ninguém perceber.
    PERFORM 1 FROM public.backup_partes p WHERE p.backup_id = p_id FOR SHARE;
    IF EXISTS (SELECT 1 FROM public.backup_partes p WHERE p.backup_id = p_id AND p.dados IS NULL) THEN
        RAISE EXCEPTION 'A cópia ainda não foi trazida inteira do armazenamento.' USING ERRCODE = 'P0001', HINT = 'backup_incompleto';
    END IF;

    -- Clínicas e pessoas que estão na cópia e não existem mais: só elas trazem o acesso de volta.
    SELECT coalesce(array_agg((e ->> 'id')::bigint), '{}') INTO v_clinicas_fora
      FROM public.backup_partes p, json_array_elements(p.dados) e
     WHERE p.backup_id = p_id AND p.tabela = 'clinicas' AND NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.id = (e ->> 'id')::bigint);
    SELECT coalesce(array_agg((e ->> 'id')::bigint), '{}') INTO v_pessoas_fora
      FROM public.backup_partes p, json_array_elements(p.dados) e
     WHERE p.backup_id = p_id AND p.tabela = 'profissionais' AND NOT EXISTS (SELECT 1 FROM public.profissionais x WHERE x.id = (e ->> 'id')::bigint);

    -- O que é da clínica ou dos pacientes escolhidos, lido da cópia uma vez só.
    IF p_pacientes IS NOT NULL THEN
        v_ids_orcamentos := ARRAY(SELECT x.id FROM public.backup_partes p, json_to_recordset(p.dados) AS x(id UUID, paciente_id UUID)
                                   WHERE p.backup_id = p_id AND p.tabela = 'orcamentos' AND x.paciente_id = ANY (p_pacientes));
        v_ids_consultas := ARRAY(SELECT x.id FROM public.backup_partes p, json_to_recordset(p.dados) AS x(id BIGINT, paciente_id UUID)
                                  WHERE p.backup_id = p_id AND p.tabela = 'agendamentos' AND x.paciente_id = ANY (p_pacientes));
    ELSIF p_clinica IS NOT NULL THEN
        v_ids_pacientes := ARRAY(SELECT x.id FROM public.backup_partes p, json_to_recordset(p.dados) AS x(id UUID, clinica_id BIGINT)
                                  WHERE p.backup_id = p_id AND p.tabela = 'pacientes' AND x.clinica_id = p_clinica);
        v_ids_equipe := ARRAY(SELECT x.profissional_id FROM public.backup_partes p, json_to_recordset(p.dados) AS x(profissional_id BIGINT, clinica_id BIGINT)
                               WHERE p.backup_id = p_id AND p.tabela = 'profissionais_clinicas' AND x.clinica_id = p_clinica);
        v_ids_redes := ARRAY(SELECT x.rede_id FROM public.backup_partes p, json_to_recordset(p.dados) AS x(id BIGINT, rede_id UUID)
                              WHERE p.backup_id = p_id AND p.tabela = 'clinicas' AND x.id = p_clinica);
    END IF;

    BEGIN
        -- O número de cada registro que voltou: é por ele que se acha o que ficou solto.
        CREATE TEMP TABLE voltaram (tabela TEXT, id TEXT) ON COMMIT DROP;
        FOR r IN SELECT b.tabela, to_regclass('public.' || quote_ident(b.tabela)) AS rel
                   FROM public.backup_tabelas() b
                  WHERE EXISTS (SELECT 1 FROM public.backup_partes p WHERE p.backup_id = p_id AND p.tabela = b.tabela)
                  ORDER BY b.nivel, b.tabela
        LOOP
            -- Colunas que existem hoje e vieram na cópia (coluna criada depois fica com o padrão dela).
            SELECT array_agg(a.attname::text ORDER BY a.attnum) INTO v_cols
              FROM pg_attribute a
             WHERE a.attrelid = r.rel AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
               AND a.attname::text IN (
                   SELECT json_object_keys(p.dados -> 0) FROM public.backup_partes p
                    WHERE p.backup_id = p_id AND p.tabela = r.tabela AND p.parte = (
                        SELECT min(q.parte) FROM public.backup_partes q WHERE q.backup_id = p_id AND q.tabela = r.tabela)
               );
            IF v_cols IS NULL THEN CONTINUE; END IF;

            -- De quem é a linha, quando a pessoa escolheu uma clínica ou alguns pacientes.
            v_filtro := 'true';
            IF p_pacientes IS NOT NULL THEN
                v_filtro := CASE
                    WHEN r.tabela = 'pacientes' THEN 'x.id = ANY ($3)'
                    WHEN 'paciente_id' = ANY (v_cols) THEN 'x.paciente_id = ANY ($3)'
                    WHEN 'orcamento_id' = ANY (v_cols) THEN 'x.orcamento_id = ANY ($6)'
                    WHEN 'agendamento_id' = ANY (v_cols) THEN 'x.agendamento_id = ANY ($7)'
                    ELSE 'false'
                END;
                IF p_clinica IS NOT NULL AND r.tabela = 'pacientes' THEN v_filtro := v_filtro || ' AND x.clinica_id = $2'; END IF;
            ELSIF p_clinica IS NOT NULL THEN
                v_filtro := CASE
                    WHEN r.tabela = 'clinicas' THEN 'x.id = $2'
                    WHEN r.tabela = 'redes' THEN 'x.id = ANY ($9)'
                    WHEN r.tabela = 'profissionais' THEN 'x.id = ANY ($8)'
                    WHEN 'clinica_id' = ANY (v_cols) THEN 'x.clinica_id::text = $2::text'
                    WHEN 'paciente_id' = ANY (v_cols) THEN 'x.paciente_id = ANY ($3)'
                    ELSE 'false'
                END;
            END IF;
            v_filtro := CASE
                WHEN r.tabela IN ('profissionais_clinicas', 'permissoes_modulos') THEN format('(%s) AND (x.clinica_id = ANY ($4) OR x.profissional_id = ANY ($5))', v_filtro)
                WHEN r.tabela = 'google_conexoes' THEN format('(%s) AND x.profissional_id = ANY ($5)', v_filtro)
                WHEN r.tabela = 'chamadas_tv' THEN format('(%s) AND x.clinica_id = ANY ($4)', v_filtro)
                -- Parte de um registro que continuou existindo saiu de propósito: o item tirado do orçamento, a marca de
                -- lembrete da consulta remarcada. Só volta com o registro inteiro (que nesta ordem já passou).
                WHEN r.tabela = 'orcamento_itens' THEN format('(%s) AND x.orcamento_id::text IN (SELECT v.id FROM pg_temp.voltaram v WHERE v.tabela = ''orcamentos'')', v_filtro)
                WHEN r.tabela = 'lembretes_agenda' THEN format('(%s) AND x.agendamento_id::text IN (SELECT v.id FROM pg_temp.voltaram v WHERE v.tabela = ''agendamentos'')', v_filtro)
                -- E-mail de cobrança que não tinha saído não sai agora.
                WHEN r.tabela = 'assinatura_avisos' THEN format('(%s) AND x.enviado_em IS NOT NULL', v_filtro)
                ELSE v_filtro
            END;

            -- Cada chave estrangeira: sem o pai, a coluna que aceita vazio fica vazia; senão a linha não volta.
            v_sel := v_cols;
            v_onde := '';
            -- Rede que volta chega com a cobrança automática desligada: ligar de novo é decisão do dono.
            IF r.tabela = 'redes' THEN
                v_sel := array_replace(v_sel, 'cobranca_automatica', '@false');
            END IF;
            FOR f IN
                SELECT a.attname::text AS col, x.confrelid::regclass::text AS pai, af.attname::text AS ref,
                       x.conrelid = x.confrelid AS propria,
                       NOT a.attnotnull AND (x.confdeltype = 'n' OR np.nspname = 'auth') AS pode_vazia
                  FROM pg_constraint x
                  JOIN pg_attribute a ON a.attrelid = x.conrelid AND a.attnum = x.conkey[1]
                  JOIN pg_attribute af ON af.attrelid = x.confrelid AND af.attnum = x.confkey[1]
                  JOIN pg_class cp ON cp.oid = x.confrelid JOIN pg_namespace np ON np.oid = cp.relnamespace
                 WHERE x.contype = 'f' AND x.conrelid = r.rel AND array_length(x.conkey, 1) = 1
                   AND a.attname::text = ANY (v_cols)
            LOOP
                IF f.pode_vazia THEN
                    v_sel := array_replace(v_sel, f.col, format(
                        '@CASE WHEN EXISTS (SELECT 1 FROM %s z WHERE z.%I = c.%I)%s THEN c.%I END',
                        f.pai, f.ref, f.col,
                        CASE WHEN f.propria THEN format(' OR EXISTS (SELECT 1 FROM pg_temp.devolver z WHERE z.%I = c.%I)', f.ref, f.col) ELSE '' END,
                        f.col));
                ELSE
                    v_onde := v_onde || format(
                        ' AND (c.%I IS NULL OR EXISTS (SELECT 1 FROM %s z WHERE z.%I = c.%I)%s)',
                        f.col, f.pai, f.ref, f.col,
                        CASE WHEN f.propria THEN format(' OR EXISTS (SELECT 1 FROM pg_temp.devolver z WHERE z.%I = c.%I)', f.ref, f.col) ELSE '' END);
                END IF;
            END LOOP;

            SELECT array_agg(a.attname::text ORDER BY a.attnum), string_agg(format('z.%1$I = x.%1$I', a.attname), ' AND ') INTO v_chave, v_mesma
              FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
             WHERE i.indrelid = r.rel AND i.indisprimary;
            IF v_chave IS NULL THEN CONTINUE; END IF; -- sem chave não dá para saber o que falta

            -- Ligação que o banco esvazia quando o outro registro é apagado (ON DELETE SET NULL), e esse outro acabou de voltar.
            SELECT string_agg(format('(z.%1$I IS NULL AND x.%1$I::text IN (SELECT v.id FROM pg_temp.voltaram v WHERE v.tabela = %2$L))', a.attname, cp.relname), ' OR '),
                   string_agg(format('%1$I = CASE WHEN z.%1$I IS NULL AND x.%1$I::text IN (SELECT v.id FROM pg_temp.voltaram v WHERE v.tabela = %2$L) THEN x.%1$I ELSE z.%1$I END', a.attname, cp.relname), ', ')
              INTO v_soltas, v_religar
              FROM pg_constraint k
              JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
              JOIN pg_class cp ON cp.oid = k.confrelid AND cp.relnamespace = 'public'::regnamespace
             WHERE k.contype = 'f' AND k.confdeltype = 'n' AND k.conrelid = r.rel AND array_length(k.conkey, 1) = 1
               AND a.attname::text = ANY (v_cols) AND v_por_tabela ? cp.relname::text;

            -- Só o que falta no banco (pela chave da tabela) e o que ficou solto: numa cópia inteira, quase tudo ainda está
            -- lá. As partes são lidas uma vez só para as duas coisas, porque a devolução inteira tem 55 segundos.
            EXECUTE format($f$
                CREATE TEMP TABLE devolver ON COMMIT DROP AS
                SELECT x.*, z.%5$I IS NULL AS falta_no_banco
                  FROM public.backup_partes p CROSS JOIN LATERAL json_populate_recordset(NULL::public.%1$I, p.dados) x
                  LEFT JOIN public.%1$I z ON %3$s
                 WHERE p.backup_id = $1 AND p.tabela = %1$L
                   AND ((z.%5$I IS NULL AND (%2$s)) OR (z.%5$I IS NOT NULL AND (%4$s)))
            $f$, r.tabela, v_filtro, v_mesma, coalesce(v_soltas, 'false'), v_chave[1])
            USING p_id, p_clinica, v_ids_pacientes, v_clinicas_fora, v_pessoas_fora, v_ids_orcamentos, v_ids_consultas, v_ids_equipe, v_ids_redes;
            GET DIAGNOSTICS v_n = ROW_COUNT;
            -- Nada a devolver aqui: a tabela não é travada, e quem está trabalhando não espera.
            IF v_n = 0 THEN
                DROP TABLE pg_temp.devolver;
                CONTINUE;
            END IF;
            SELECT count(*) INTO v_faltam FROM pg_temp.devolver c WHERE c.falta_no_banco;

            -- Gatilhos de regra e de aviso ficam desligados só durante esta gravação: voltar uma linha não é
            -- marcar consulta de novo, nem gerar comissão, notificação ou evento no Google.
            EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', r.tabela);
            EXECUTE format($f$
                WITH novas AS (
                    INSERT INTO public.%1$I AS alvo (%2$s) OVERRIDING SYSTEM VALUE
                    SELECT %3$s FROM pg_temp.devolver c WHERE c.falta_no_banco %4$s
                    ON CONFLICT DO NOTHING
                    RETURNING to_jsonb(alvo.*) AS j
                ), anotadas AS (
                    INSERT INTO pg_temp.voltaram SELECT %1$L, n.j ->> 'id' FROM novas n WHERE n.j ? 'id'
                ), sem_registro AS (
                    -- O aplicativo apagaria de novo o que acabou de voltar.
                    DELETE FROM public.sync_exclusoes s USING novas n
                     WHERE s.tabela = %1$L AND s.linha_id = coalesce(n.j ->> 'id', n.j ->> 'caminho')
                )
                SELECT count(*),
                       CASE WHEN %1$L = 'pacientes' THEN (
                           SELECT jsonb_agg(jsonb_build_object('id', q.j ->> 'id', 'nome', q.j ->> 'nome') ORDER BY q.j ->> 'nome')
                             FROM (SELECT o.j FROM novas o ORDER BY o.j ->> 'nome' LIMIT 500) q
                       ) END
                  FROM novas
            $f$, r.tabela,
                (SELECT string_agg(quote_ident(u.c), ', ' ORDER BY u.i) FROM unnest(v_cols) WITH ORDINALITY u(c, i)),
                (SELECT string_agg(
                            CASE WHEN e.e = 'updated_at' THEN 'now()'
                                 WHEN left(e.e, 1) = '@' THEN substr(e.e, 2)
                                 ELSE 'c.' || quote_ident(e.e) END, ', ' ORDER BY e.i)
                   FROM unnest(v_sel) WITH ORDINALITY e(e, i)),
                v_onde)
            INTO v_n, v_lista;
            IF v_religar IS NOT NULL THEN
                EXECUTE format('UPDATE public.%I AS z SET %s%s FROM pg_temp.devolver x WHERE NOT x.falta_no_banco AND %s', r.tabela, v_religar,
                               CASE WHEN 'updated_at' = ANY (v_cols) THEN ', updated_at = now()' ELSE '' END, v_mesma);
                GET DIAGNOSTICS v_religadas = ROW_COUNT;
                IF v_religadas > 0 THEN v_religados := v_religados || jsonb_build_object(r.tabela, v_religadas); END IF;
            END IF;
            EXECUTE format('ALTER TABLE public.%I ENABLE TRIGGER USER', r.tabela);
            DROP TABLE pg_temp.devolver;

            IF v_n > 0 THEN
                v_por_tabela := v_por_tabela || jsonb_build_object(r.tabela, v_n);
                v_total := v_total + v_n;
            END IF;
            IF v_faltam > v_n THEN v_nao_voltaram := v_nao_voltaram || jsonb_build_object(r.tabela, v_faltam - v_n); END IF;
            IF r.tabela = 'pacientes' THEN v_pacientes := coalesce(v_lista, '[]'::jsonb); END IF;
        END LOOP;

        -- As consultas futuras que voltaram vão de novo para o Google de quem atende.
        INSERT INTO public.google_fila (agendamento_id, clinica_id)
        SELECT a.id, a.clinica_id
          FROM public.agendamentos a
          JOIN public.google_conexoes g ON g.profissional_id = a.profissional_id
         WHERE a.updated_at = now() AND a.data_hora > now() AND a.status <> 'cancelado';

        -- A situação da assinatura da rede que voltou, agora sem a cobrança automática.
        PERFORM public.assinatura_recalcular(v.id::uuid) FROM pg_temp.voltaram v WHERE v.tabela = 'redes';
        DROP TABLE pg_temp.voltaram;

        IF p_simular THEN
            RAISE EXCEPTION 'simulacao' USING ERRCODE = 'OR001';
        END IF;
    EXCEPTION WHEN SQLSTATE 'OR001' THEN
        NULL; -- a conta fica nas variáveis; a gravação foi desfeita
    END;

    RETURN jsonb_build_object('simulacao', p_simular, 'total', v_total, 'tabelas', v_por_tabela,
                              'nao_voltaram', v_nao_voltaram, 'religados', v_religados, 'pacientes', v_pacientes);
END;
$$;

-- ---------------------------------------------------------------------
-- 5. As funções antigas não rodam mais: a de restaurar apagava tudo antes de regravar.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.criar_backup_completo(p_tipo TEXT DEFAULT 'automatico'::TEXT, p_obs TEXT DEFAULT NULL::TEXT)
RETURNS BIGINT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    RAISE EXCEPTION 'A cópia de segurança agora é feita pelo servidor. Recarregue a página.' USING ERRCODE = 'P0001';
END;
$$;
CREATE OR REPLACE FUNCTION public.restaurar_backup(p_id BIGINT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    RAISE EXCEPTION 'A restauração mudou. Recarregue a página e use Configurações > Backup.' USING ERRCODE = 'P0001';
END;
$$;

DROP POLICY IF EXISTS backups_delete ON public.backups;
DROP POLICY IF EXISTS backups_delete_super_admin ON public.backups;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.backups FROM authenticated;

REVOKE ALL ON FUNCTION public.backup_tabelas() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_fotografar(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_devolver(BIGINT, BIGINT, UUID[], BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backup_tabelas() TO service_role;
GRANT EXECUTE ON FUNCTION public.backup_fotografar(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.backup_devolver(BIGINT, BIGINT, UUID[], BOOLEAN) TO service_role;

COMMENT ON TABLE public.backup_partes IS 'Linhas de cada cópia de segurança. Só o servidor lê e grava.';

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon;

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261227_backup')
ON CONFLICT (id) DO NOTHING;

COMMIT;
