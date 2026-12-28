-- =====================================================================
-- ORTUS — Acesso: o que cada pessoa lê e grava em cada clínica
--
-- A marcação de Equipe (Agenda, Financeiro, Ficha do paciente…) vale no
-- banco: para o site, para o aplicativo e para qualquer integração.
--
-- Regras:
--   1. Conta desligada (profissionais.ativo = false) não lê nem grava nada.
--      Quem liga e desliga é outro administrador, nunca a própria pessoa.
--   2. Módulo nas policies: administrador passa sempre; os outros precisam
--      do módulo marcado em Equipe, na clínica do dado.
--   3. O perfil de outra pessoa só é mudado por quem administra todas as
--      unidades em que ela é da casa.
--   4. A marca de matriz é do suporte; a matriz não se exclui.
--   5. Uma pessoa entra uma vez só em cada clínica. Vínculo apagado leva as
--      permissões; equipe_remover_acesso tira alguém de uma unidade. O nome
--      de quem saiu continua nos registros.
--      Quem volta por convite, ou já é da rede, entra como da casa.
--   6. Painel: saas_acesso_definir troca as unidades de uma pessoa numa
--      transação; mover e excluir unidade conferem matriz e pacientes.
--   7. Paciente troca de unidade só dentro da rede e por administrador. O que
--      está sem unidade aparece só para o dono da plataforma, que põe na certa.
--   8. Consulta só vai para profissional que trabalha na rede; débito,
--      tratamento e pedido de prótese ficam na clínica do paciente ou em outra
--      da mesma rede.
--   9. Mensagem agendada e mensagem enviada guardam quem gravou.
--  10. Auditoria: autor e hora são do banco; vínculo, permissão, nível de
--      acesso, conta desligada e troca de unidade ficam registrados.
--  11. acesso_do_aplicativo() diz ao aplicativo o que a pessoa pode, para
--      ele se ajustar quando o acesso muda.
--  12. Registro de clínica não sai da rede pela mão de quem está logado.
--  13. O número de um registro novo é do banco. De fora só vem o negativo, que
--      é o do aplicativo de computador sem internet.
--  14. Convite vale enquanto quem convidou cuida da unidade.
--  15. O aviso de assinatura suspensa é só para quem entra naquela clínica.
--
-- Aplicar junto com 20261224, 20261225, 20261226 e 20261227: a comissão, por
-- exemplo, passa a nascer no banco (20261225) e deixa de ser gravada pela tela.
--
-- Idempotente — seguro reexecutar.
-- =====================================================================

BEGIN;

-- Trocar policy trava a tabela por um instante. Se alguma estiver presa numa
-- transação longa, a migration desiste em vez de deixar o site esperando.
SET LOCAL lock_timeout = '15s';
-- Sem limite de tempo por comando: num banco grande a conversão passa do que o servidor deixa, e repetir falharia sempre.
SET LOCAL statement_timeout = 0;

-- Sem um dono ativo ninguém entra no painel depois desta migration.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.profissionais p WHERE p.is_super_admin)
       AND NOT EXISTS (SELECT 1 FROM public.profissionais p WHERE p.is_super_admin AND coalesce(p.ativo, true)) THEN
        RAISE EXCEPTION 'Nenhum dono da plataforma está com a conta ativa. Corrija profissionais.ativo antes de aplicar.';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- 1. Índices do vínculo (toda conferência de acesso passa por aqui)
-- ---------------------------------------------------------------------
-- A mesma pessoa uma vez só em cada clínica. Onde está repetida fica o vínculo da casa, o mais antigo; as permissões
-- são por pessoa e clínica, e não mudam.
DELETE FROM public.profissionais_clinicas a
 USING public.profissionais_clinicas b
 WHERE a.profissional_id = b.profissional_id AND a.clinica_id = b.clinica_id
   AND (coalesce(a.convidado, false)::int, a.id) > (coalesce(b.convidado, false)::int, b.id);
CREATE UNIQUE INDEX IF NOT EXISTS profissionais_clinicas_pessoa_clinica_idx
    ON public.profissionais_clinicas (profissional_id, clinica_id);
CREATE INDEX IF NOT EXISTS profissionais_clinicas_clinica_idx
    ON public.profissionais_clinicas (clinica_id);
-- Quem aparece nos registros de uma clínica (ver profissionais_dos_registros, na seção 4).
CREATE INDEX IF NOT EXISTS agendamentos_clinica_profissional_idx
    ON public.agendamentos (clinica_id, profissional_id) WHERE profissional_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orcamentos_clinica_profissional_idx
    ON public.orcamentos (clinica_id, profissional_id) WHERE profissional_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS paciente_tratamentos_clinica_profissional_idx
    ON public.paciente_tratamentos (clinica_id, profissional_id) WHERE profissional_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tarefas_clinica_responsavel_idx
    ON public.tarefas (clinica_id, responsavel_id) WHERE responsavel_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. Funções de acesso: a conta precisa estar ativa
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profissionais p
         WHERE p.user_id = auth.uid() AND p.is_super_admin = true AND coalesce(p.ativo, true)
    );
$$;

CREATE OR REPLACE FUNCTION public.user_has_clinic_access(target_clinica_id BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.is_super_admin() OR EXISTS (
        SELECT 1
          FROM public.profissionais_clinicas pc
          JOIN public.profissionais p ON p.id = pc.profissional_id
         WHERE pc.clinica_id = target_clinica_id
           AND p.user_id = auth.uid()
           AND coalesce(p.ativo, true)
    );
$$;

CREATE OR REPLACE FUNCTION public.user_has_clinic_access(target_clinica_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.is_super_admin() OR EXISTS (
        SELECT 1
          FROM public.profissionais_clinicas pc
          JOIN public.profissionais p ON p.id = pc.profissional_id
         WHERE pc.clinica_id::TEXT = target_clinica_id
           AND p.user_id = auth.uid()
           AND coalesce(p.ativo, true)
    );
$$;

CREATE OR REPLACE FUNCTION public.user_is_clinic_admin(p_clinica BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.is_super_admin() OR EXISTS (
        SELECT 1
          FROM public.profissionais_clinicas pc
          JOIN public.profissionais p ON p.id = pc.profissional_id
         WHERE pc.clinica_id = p_clinica
           AND pc.convidado = false
           AND p.user_id = auth.uid()
           AND p.nivel_acesso = 'admin'
           AND coalesce(p.ativo, true)
    );
$$;

CREATE OR REPLACE FUNCTION public.user_is_rede_admin(p_rede UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.is_super_admin() OR (p_rede IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.profissionais_clinicas pc
          JOIN public.profissionais p ON p.id = pc.profissional_id
         WHERE pc.clinica_id = public.rede_matriz(p_rede)
           AND pc.convidado = false
           AND p.user_id = auth.uid()
           AND p.nivel_acesso = 'admin'
           AND coalesce(p.ativo, true)
    ));
$$;

CREATE OR REPLACE FUNCTION public.user_e_membro_da_clinica(p_clinica BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT auth.uid() IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.profissionais_clinicas pc
          JOIN public.profissionais p ON p.id = pc.profissional_id
         WHERE pc.clinica_id = p_clinica
           AND p.user_id = auth.uid()
           AND coalesce(p.ativo, true)
    );
$$;

-- A própria linha continua legível com a conta desligada: é por ela que a
-- tela sabe dizer "seu acesso está desligado".
CREATE OR REPLACE FUNCTION public.user_can_see_profissional(target_id BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        EXISTS (SELECT 1 FROM public.profissionais p WHERE p.id = target_id AND p.user_id = auth.uid())
        OR public.is_super_admin()
        OR EXISTS (
            SELECT 1
              FROM public.profissionais_clinicas pc_alvo
              JOIN public.profissionais_clinicas pc_meu ON pc_meu.clinica_id = pc_alvo.clinica_id
              JOIN public.profissionais me ON me.id = pc_meu.profissional_id
             WHERE pc_alvo.profissional_id = target_id
               AND me.user_id = auth.uid()
               AND coalesce(me.ativo, true)
        );
$$;

CREATE OR REPLACE FUNCTION public.clinica_rede(p_clinica BIGINT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT c.rede_id FROM public.clinicas c
     WHERE c.id = p_clinica
       AND (
            public.is_super_admin()
            OR public.user_has_clinic_access(p_clinica)
            OR EXISTS (
                SELECT 1
                  FROM public.clinicas c2
                  JOIN public.profissionais_clinicas pc ON pc.clinica_id = c2.id AND pc.convidado = false
                  JOIN public.profissionais p ON p.id = pc.profissional_id
                 WHERE c2.rede_id = c.rede_id AND p.user_id = auth.uid() AND coalesce(p.ativo, true)
            )
       );
$$;

CREATE OR REPLACE FUNCTION public.profissional_e_da_rede(p_profissional BIGINT, p_rede UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT p_rede IS NOT NULL
       AND (public.is_super_admin() OR public.user_is_rede_admin(p_rede) OR EXISTS (
            SELECT 1
              FROM public.clinicas c
              JOIN public.profissionais_clinicas pc ON pc.clinica_id = c.id AND pc.convidado = false
              JOIN public.profissionais p ON p.id = pc.profissional_id
             WHERE c.rede_id = p_rede AND p.user_id = auth.uid() AND p.nivel_acesso = 'admin' AND coalesce(p.ativo, true)
       ))
       AND EXISTS (
            SELECT 1
              FROM public.profissionais_clinicas pc
              JOIN public.clinicas c ON c.id = pc.clinica_id
             WHERE pc.profissional_id = p_profissional
               AND pc.convidado = false
               AND c.rede_id = p_rede
       );
$$;

-- Administrador com a conta desligada não conta: a matriz ficaria sem ninguém.
CREATE OR REPLACE FUNCTION public.matriz_admins_restantes(p_clinica BIGINT, p_sem_profissional BIGINT)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT count(DISTINCT p.id)::int
      FROM public.profissionais_clinicas pc
      JOIN public.profissionais p ON p.id = pc.profissional_id
     WHERE pc.clinica_id = p_clinica
       AND pc.convidado = false
       AND p.nivel_acesso = 'admin'
       AND coalesce(p.ativo, true)
       AND p.id <> p_sem_profissional;
$$;

-- ---------------------------------------------------------------------
-- 3. Módulos
--
-- As que devolvem conjunto são as usadas nas policies, dentro de
-- ARRAY(SELECT …): o banco calcula o conjunto uma vez por consulta, e não uma
-- vez por linha. As duas últimas respondem sobre uma clínica só e servem a
-- gatilhos e funções. Em PL/pgSQL porque o plano fica guardado na conexão:
-- toda leitura de toda tela passa por aqui. O ::bigint é porque estas tabelas
-- nasceram no painel do Supabase: o número delas pode ser integer.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clinicas_da_pessoa()
RETURNS SETOF BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
ROWS 10
AS $$
DECLARE
    v_eu RECORD;
BEGIN
    SELECT p.id, p.is_super_admin INTO v_eu FROM public.profissionais p WHERE p.user_id = auth.uid() AND coalesce(p.ativo, true);
    IF NOT FOUND THEN
        RETURN;
    ELSIF v_eu.is_super_admin THEN
        RETURN QUERY SELECT c.id::bigint FROM public.clinicas c;
    ELSE
        RETURN QUERY SELECT DISTINCT pc.clinica_id::bigint FROM public.profissionais_clinicas pc WHERE pc.profissional_id = v_eu.id;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.clinicas_com_modulo(p_modulos TEXT[])
RETURNS SETOF BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
ROWS 10
AS $$
DECLARE
    v_eu RECORD;
BEGIN
    SELECT p.id, p.is_super_admin, p.nivel_acesso INTO v_eu
      FROM public.profissionais p WHERE p.user_id = auth.uid() AND coalesce(p.ativo, true);
    IF NOT FOUND THEN
        RETURN;
    ELSIF v_eu.is_super_admin THEN
        RETURN QUERY SELECT c.id::bigint FROM public.clinicas c;
    ELSE
        RETURN QUERY
        SELECT DISTINCT pc.clinica_id::bigint
          FROM public.profissionais_clinicas pc
         WHERE pc.profissional_id = v_eu.id
           AND ((v_eu.nivel_acesso = 'admin' AND pc.convidado = false)
                OR EXISTS (
                    SELECT 1 FROM public.permissoes_modulos pm
                     WHERE pm.profissional_id = v_eu.id
                       AND pm.clinica_id = pc.clinica_id
                       AND pm.pode_acessar = true
                       AND pm.modulo::text = ANY (p_modulos)
                ));
    END IF;
END;
$$;

-- Onde a pessoa trabalha, sem a exceção do dono da plataforma: conversa de equipe é só da equipe.
CREATE OR REPLACE FUNCTION public.clinicas_com_vinculo()
RETURNS SETOF BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
ROWS 10
AS $$
BEGIN
    RETURN QUERY
    SELECT DISTINCT pc.clinica_id::bigint
      FROM public.profissionais p
      JOIN public.profissionais_clinicas pc ON pc.profissional_id = p.id
     WHERE p.user_id = auth.uid() AND coalesce(p.ativo, true);
END;
$$;

-- As redes de que a pessoa administra a matriz.
CREATE OR REPLACE FUNCTION public.redes_da_pessoa()
RETURNS SETOF UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
ROWS 2
AS $$
BEGIN
    RETURN QUERY
    SELECT DISTINCT c.rede_id
      FROM public.profissionais p
      JOIN public.profissionais_clinicas pc ON pc.profissional_id = p.id AND pc.convidado = false
      JOIN public.clinicas c ON c.id = pc.clinica_id
     WHERE p.user_id = auth.uid() AND p.nivel_acesso = 'admin' AND coalesce(p.ativo, true)
       AND c.rede_id IS NOT NULL AND public.rede_matriz(c.rede_id) = c.id;
END;
$$;

-- Quem trabalha em alguma clínica da pessoa, ela inclusive.
CREATE OR REPLACE FUNCTION public.equipe_da_pessoa()
RETURNS SETOF BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
ROWS 50
AS $$
BEGIN
    RETURN QUERY
    SELECT DISTINCT pc.profissional_id::bigint FROM public.profissionais_clinicas pc
     WHERE pc.clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa()));
END;
$$;

CREATE OR REPLACE FUNCTION public.user_tem_algum_modulo(p_clinica BIGINT, p_modulos TEXT[])
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN EXISTS (SELECT 1 FROM public.clinicas_com_modulo(p_modulos) AS m(id) WHERE m.id = p_clinica);
END;
$$;

CREATE OR REPLACE FUNCTION public.user_tem_modulo(p_clinica BIGINT, p_modulo TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN EXISTS (SELECT 1 FROM public.clinicas_com_modulo(ARRAY[p_modulo]) AS m(id) WHERE m.id = p_clinica);
END;
$$;

DO $$
DECLARE
    f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'clinicas_da_pessoa()', 'clinicas_com_modulo(TEXT[])', 'clinicas_com_vinculo()', 'redes_da_pessoa()', 'equipe_da_pessoa()',
        'user_tem_algum_modulo(BIGINT, TEXT[])', 'user_tem_modulo(BIGINT, TEXT)'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- 4. Perfil de outra pessoa
--
-- O nível de acesso e a conta ligada valem em todas as unidades. Por isso
-- só muda quem administra todas as unidades em que a pessoa é da casa. O
-- administrador da matriz responde pelas unidades da rede dele.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.user_gerencia_profissional(p_profissional BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT public.is_super_admin() OR (
        EXISTS (
            SELECT 1 FROM public.profissionais_clinicas pc
             WHERE pc.profissional_id = p_profissional AND pc.convidado = false
        )
        AND NOT EXISTS (
            SELECT 1
              FROM public.profissionais_clinicas pc
              JOIN public.clinicas c ON c.id = pc.clinica_id
             WHERE pc.profissional_id = p_profissional
               AND pc.convidado = false
               AND NOT (public.user_is_clinic_admin(pc.clinica_id) OR public.user_is_rede_admin(c.rede_id))
        )
    );
$$;

CREATE OR REPLACE FUNCTION public.proteger_profissionais()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- O painel não pode ficar sem dono: vale até para o próprio dono.
    IF TG_OP = 'UPDATE' AND auth.role() = 'authenticated'
       AND OLD.is_super_admin AND coalesce(OLD.ativo, true)
       AND NOT (NEW.is_super_admin AND coalesce(NEW.ativo, true)) THEN
        -- Dois donos saindo ao mesmo tempo: o segundo espera e vê que ficou sozinho.
        PERFORM pg_advisory_xact_lock(hashtext('donos_da_plataforma'));
        IF NOT EXISTS (
            SELECT 1 FROM public.profissionais p
             WHERE p.id <> OLD.id AND p.is_super_admin AND coalesce(p.ativo, true)
        ) THEN
            RAISE EXCEPTION 'A plataforma precisa de pelo menos um dono com a conta ativa.'
                USING ERRCODE = 'P0001', HINT = 'ultimo_dono';
        END IF;
    END IF;

    IF auth.role() IS NULL OR auth.role() = 'service_role' OR public.is_super_admin() THEN
        RETURN coalesce(NEW, OLD);
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF coalesce(OLD.is_super_admin, false) THEN
            RAISE EXCEPTION 'Sem permissão para remover este usuário.' USING ERRCODE = '42501', HINT = 'sem_permissao';
        END IF;
        RETURN OLD;
    END IF;

    IF coalesce(OLD.is_super_admin, false) AND OLD.user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Sem permissão para alterar este usuário.' USING ERRCODE = '42501', HINT = 'sem_permissao';
    END IF;
    IF NEW.is_super_admin IS DISTINCT FROM OLD.is_super_admin
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.id IS DISTINCT FROM OLD.id THEN
        RAISE EXCEPTION 'Sem permissão para alterar o acesso deste usuário.' USING ERRCODE = '42501', HINT = 'sem_permissao';
    END IF;

    -- Sem nenhuma unidade da casa o nível não vale nada, e o banco o devolve
    -- a comum (saída da equipe e volta por convite). Subir, nunca.
    IF NEW.nivel_acesso IS DISTINCT FROM OLD.nivel_acesso
       AND NOT public.user_gerencia_profissional(OLD.id)
       AND NOT (NEW.nivel_acesso = 'comum' AND NOT EXISTS (
            SELECT 1 FROM public.profissionais_clinicas pc
             WHERE pc.profissional_id = OLD.id AND pc.convidado = false
       )) THEN
        RAISE EXCEPTION 'Só quem administra todas as unidades desta pessoa pode mudar o nível de acesso dela.'
            USING ERRCODE = '42501', HINT = 'nivel_de_acesso';
    END IF;

    -- Nunca pela própria pessoa. O pedido de exclusão da conta fica em
    -- exclusao_solicitada_em, que ela mesma preenche.
    IF coalesce(NEW.ativo, true) IS DISTINCT FROM coalesce(OLD.ativo, true)
       AND (OLD.user_id IS NOT DISTINCT FROM auth.uid() OR NOT public.user_gerencia_profissional(OLD.id)) THEN
        RAISE EXCEPTION 'Quem liga ou desliga o acesso de alguém é outro administrador, que cuide de todas as unidades da pessoa.'
            USING ERRCODE = '42501', HINT = 'conta_ativa';
    END IF;
    RETURN NEW;
END;
$$;

-- A trava da matriz passa a valer também para "desligar a conta" e segura
-- duas pessoas que se tiram ao mesmo tempo.
CREATE OR REPLACE FUNCTION public.proteger_admin_da_matriz_perfil()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v RECORD;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' OR public.is_super_admin()
       OR OLD.nivel_acesso IS DISTINCT FROM 'admin' OR NOT coalesce(OLD.ativo, true) THEN
        RETURN coalesce(NEW, OLD);
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.nivel_acesso IS NOT DISTINCT FROM 'admin' AND coalesce(NEW.ativo, true) THEN
        RETURN NEW;
    END IF;
    -- Matrizes em que esta pessoa é a última administradora.
    FOR v IN
        SELECT pc.clinica_id, c.rede_id
          FROM public.profissionais_clinicas pc
          JOIN public.clinicas c ON c.id = pc.clinica_id
         WHERE pc.profissional_id = OLD.id AND pc.convidado = false
           AND c.rede_id IS NOT NULL AND public.rede_matriz(c.rede_id) = pc.clinica_id
         ORDER BY pc.clinica_id
    LOOP
        PERFORM pg_advisory_xact_lock(hashtext('matriz_admins:' || v.rede_id::text));
        IF public.matriz_admins_restantes(v.clinica_id, OLD.id) = 0 THEN
            RAISE EXCEPTION 'A matriz precisa de pelo menos um administrador. Promova outra pessoa antes.'
                USING ERRCODE = 'P0001', HINT = 'ultimo_administrador';
        END IF;
    END LOOP;
    RETURN coalesce(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_proteger_admin_da_matriz_perfil ON public.profissionais;
CREATE TRIGGER trg_proteger_admin_da_matriz_perfil
    BEFORE UPDATE OF nivel_acesso, ativo OR DELETE ON public.profissionais
    FOR EACH ROW EXECUTE FUNCTION public.proteger_admin_da_matriz_perfil();

CREATE OR REPLACE FUNCTION public.proteger_admin_da_matriz_vinculo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rede UUID;
    v_admin BOOLEAN;
BEGIN
    -- Só vale para pedido de pessoa logada; servidor e dono da plataforma passam.
    IF coalesce(auth.role(), '') <> 'authenticated' OR public.is_super_admin() OR OLD.convidado THEN
        RETURN coalesce(NEW, OLD);
    END IF;
    SELECT c.rede_id INTO v_rede FROM public.clinicas c WHERE c.id = OLD.clinica_id;
    IF v_rede IS NULL OR public.rede_matriz(v_rede) IS DISTINCT FROM OLD.clinica_id THEN
        RETURN coalesce(NEW, OLD);
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.clinica_id IS NOT DISTINCT FROM OLD.clinica_id
       AND NEW.profissional_id IS NOT DISTINCT FROM OLD.profissional_id AND NOT NEW.convidado THEN
        RETURN NEW;
    END IF;
    -- A linha da pessoa antes da trava da rede: é a ordem de quem muda o nível ou desliga a conta dela.
    SELECT p.nivel_acesso = 'admin' AND coalesce(p.ativo, true) INTO v_admin
      FROM public.profissionais p WHERE p.id = OLD.profissional_id FOR NO KEY UPDATE;
    IF coalesce(v_admin, false) THEN
        PERFORM pg_advisory_xact_lock(hashtext('matriz_admins:' || v_rede::text));
        IF public.matriz_admins_restantes(OLD.clinica_id, OLD.profissional_id) = 0 THEN
            RAISE EXCEPTION 'A matriz precisa de pelo menos um administrador. Promova outra pessoa antes.'
                USING ERRCODE = 'P0001', HINT = 'ultimo_administrador';
        END IF;
    END IF;
    RETURN coalesce(NEW, OLD);
END;
$$;

-- Conta desligada não mexe nem no próprio perfil.
DROP POLICY IF EXISTS profissionais_update ON public.profissionais;
CREATE POLICY profissionais_update ON public.profissionais FOR UPDATE TO authenticated
    USING ((user_id = auth.uid() AND coalesce(ativo, true)) OR public.user_gerencia_profissional(id))
    WITH CHECK ((user_id = auth.uid() AND coalesce(ativo, true)) OR public.user_gerencia_profissional(id));

-- O nome de quem saiu da equipe continua nos registros da clínica (consulta,
-- tarefa, orçamento, tratamento). Só essas tabelas contam, porque nelas o
-- banco confere que a pessoa trabalha na rede na hora de gravar. É uma
-- função à parte para não abrir junto os horários ocupados do Google de quem
-- já saiu.
CREATE OR REPLACE FUNCTION public.profissionais_dos_registros()
RETURNS SETOF BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
ROWS 50
AS $$
DECLARE
    v_clinica BIGINT;
    v_pessoa BIGINT;
BEGIN
    -- Salta de pessoa em pessoa pelo índice (clínica, profissional): não lê a agenda inteira para achar dez nomes.
    FOREACH v_clinica IN ARRAY ARRAY(SELECT public.clinicas_da_pessoa()) LOOP
        v_pessoa := -9223372036854775807;
        LOOP
            v_pessoa := least(
                (SELECT min(a.profissional_id) FROM public.agendamentos a WHERE a.clinica_id = v_clinica AND a.profissional_id > v_pessoa),
                (SELECT min(o.profissional_id) FROM public.orcamentos o WHERE o.clinica_id = v_clinica AND o.profissional_id > v_pessoa),
                (SELECT min(tr.profissional_id) FROM public.paciente_tratamentos tr WHERE tr.clinica_id = v_clinica AND tr.profissional_id > v_pessoa),
                (SELECT min(t.responsavel_id) FROM public.tarefas t WHERE t.clinica_id = v_clinica AND t.responsavel_id > v_pessoa));
            EXIT WHEN v_pessoa IS NULL;
            RETURN NEXT v_pessoa;
        END LOOP;
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.profissionais_dos_registros() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.profissionais_dos_registros() TO authenticated, service_role;

-- O nome de quem atende vem junto de quase toda lista. Cada conjunto se calcula
-- uma vez por consulta, e o dos registros só quando aparece alguém de fora da
-- equipe.
DROP POLICY IF EXISTS profissionais_select ON public.profissionais;
CREATE POLICY profissionais_select ON public.profissionais FOR SELECT TO authenticated
    USING (
        user_id = (SELECT auth.uid())
        OR (SELECT public.is_super_admin())
        OR id = ANY (ARRAY(SELECT public.equipe_da_pessoa()))
        OR id = ANY (ARRAY(SELECT public.profissionais_dos_registros()))
    );

-- ---------------------------------------------------------------------
-- 5. Clínica: a marca de matriz é do suporte, e a matriz não se exclui
-- ---------------------------------------------------------------------
-- O que uma unidade guarda de dinheiro e agenda, mesmo sem nenhum paciente no
-- cadastro (ele pode ter ido para outra unidade e o histórico ficou).
CREATE OR REPLACE FUNCTION public.clinica_tem_movimento(p_clinica BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (SELECT 1 FROM public.agendamentos x WHERE x.clinica_id = p_clinica)
        OR EXISTS (SELECT 1 FROM public.despesas x WHERE x.clinica_id = p_clinica)
        OR EXISTS (SELECT 1 FROM public.paciente_debitos x WHERE x.clinica_id = p_clinica)
        OR EXISTS (SELECT 1 FROM public.orcamentos x WHERE x.clinica_id = p_clinica)
        OR EXISTS (SELECT 1 FROM public.paciente_tratamentos x WHERE x.clinica_id = p_clinica)
        OR EXISTS (SELECT 1 FROM public.comissoes_lancamentos x WHERE x.clinica_id = p_clinica);
$$;
REVOKE ALL ON FUNCTION public.clinica_tem_movimento(BIGINT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.proteger_clinicas()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.role() IS NULL OR auth.role() = 'service_role' OR public.is_super_admin() THEN
        RETURN coalesce(NEW, OLD);
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF OLD.rede_id IS NOT NULL AND public.rede_matriz(OLD.rede_id) = OLD.id THEN
            RAISE EXCEPTION 'A matriz não pode ser excluída por aqui. Fale com o suporte do Ortus.'
                USING ERRCODE = 'P0001', HINT = 'matriz_protegida';
        END IF;
        IF EXISTS (SELECT 1 FROM public.pacientes pa WHERE pa.clinica_id = OLD.id) THEN
            RAISE EXCEPTION 'Esta unidade ainda tem pacientes. Mude os pacientes de unidade antes de excluir.'
                USING ERRCODE = 'P0001', HINT = 'unidade_com_pacientes';
        END IF;
        IF public.clinica_tem_movimento(OLD.id) THEN
            RAISE EXCEPTION 'Esta unidade tem consultas ou lançamentos no financeiro. Excluir levaria o histórico junto.'
                USING ERRCODE = 'P0001', HINT = 'unidade_com_movimento';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'INSERT' THEN
        -- O aplicativo reenvia a linha inteira de uma clínica que já existe
        -- (incluir ou atualizar). Quem confere a mudança é o ramo do UPDATE.
        IF EXISTS (SELECT 1 FROM public.clinicas c WHERE c.id = NEW.id) THEN
            RETURN NEW;
        END IF;
        NEW.limite_armazenamento_mb := 512;
        NEW.is_matriz := false;
        IF (SELECT count(*) FROM public.clinicas WHERE rede_id = NEW.rede_id) >= 10 THEN
            RAISE EXCEPTION 'Limite de 10 unidades por rede. Fale com o suporte.' USING ERRCODE = '42501', HINT = 'limite_unidades';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.limite_armazenamento_mb IS DISTINCT FROM OLD.limite_armazenamento_mb
       OR NEW.rede_id IS DISTINCT FROM OLD.rede_id
       OR NEW.is_matriz IS DISTINCT FROM OLD.is_matriz THEN
        RAISE EXCEPTION 'Só o suporte pode mudar a rede, a matriz ou o limite de armazenamento.'
            USING ERRCODE = '42501', HINT = 'so_suporte';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_proteger_clinicas ON public.clinicas;
CREATE TRIGGER trg_proteger_clinicas
    BEFORE INSERT OR UPDATE OR DELETE ON public.clinicas
    FOR EACH ROW EXECUTE FUNCTION public.proteger_clinicas();

-- O limite de unidades do plano conta unidade nova. A que já existe e volta
-- inteira do aplicativo não é nova; o resto da conferência é o mesmo.
CREATE OR REPLACE FUNCTION public.plano_conferir_unidades()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_id_antigo BIGINT;
    v_nome TEXT;
    v_limite INTEGER;
    v_usadas INTEGER;
BEGIN
    IF NEW.rede_id IS NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.rede_id IS NOT DISTINCT FROM OLD.rede_id THEN
            RETURN NEW;
        END IF;
        v_id_antigo := OLD.id;
    ELSIF EXISTS (SELECT 1 FROM public.clinicas c WHERE c.id = NEW.id) THEN
        RETURN NEW;
    END IF;
    SELECT pl.nome, pl.limite_unidades INTO v_nome, v_limite
      FROM public.redes r
      LEFT JOIN public.planos_saas pl ON pl.codigo = r.plano
     WHERE r.id = NEW.rede_id;
    IF v_limite IS NULL THEN
        RETURN NEW;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('plano_unidades:' || NEW.rede_id::text));
    SELECT count(*) INTO v_usadas
      FROM public.clinicas c
     WHERE c.rede_id = NEW.rede_id AND (v_id_antigo IS NULL OR c.id <> v_id_antigo);
    IF v_usadas >= v_limite THEN
        RAISE EXCEPTION '%', public.plano_frase_unidades(v_nome, v_limite) USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.plano_conferir_unidades() FROM PUBLIC, anon, authenticated;

-- A mesma leitura de antes (onde trabalha, ou a rede de que administra a
-- matriz), sem perguntar linha a linha. rede_id entra na conta para a unidade
-- recém-criada já ser vista por quem a criou.
DROP POLICY IF EXISTS clinicas_select ON public.clinicas;
CREATE POLICY clinicas_select ON public.clinicas FOR SELECT TO authenticated
    USING (
        (SELECT public.is_super_admin())
        OR id = ANY (ARRAY(SELECT public.clinicas_da_pessoa()))
        OR rede_id = ANY (ARRAY(SELECT public.redes_da_pessoa()))
    );

-- ---------------------------------------------------------------------
-- 6. Vínculo apagado leva as permissões e o nível, e avisa os aplicativos
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.vinculo_apagado()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM public.permissoes_modulos pm
     WHERE pm.profissional_id = OLD.profissional_id
       AND pm.clinica_id = OLD.clinica_id
       AND NOT EXISTS (
            SELECT 1 FROM public.profissionais_clinicas pc
             WHERE pc.profissional_id = OLD.profissional_id AND pc.clinica_id = OLD.clinica_id
       );
    -- Sem nenhuma unidade da casa, o nível de administrador não fica guardado
    -- para uma volta futura: quem receber a pessoa promove de novo, se quiser.
    IF NOT OLD.convidado THEN
        UPDATE public.profissionais p SET nivel_acesso = 'comum'
         WHERE p.id = OLD.profissional_id
           AND p.nivel_acesso = 'admin'
           AND NOT p.is_super_admin
           AND NOT EXISTS (
                SELECT 1 FROM public.profissionais_clinicas pc
                 WHERE pc.profissional_id = OLD.profissional_id AND pc.convidado = false
           );
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.vinculo_apagado() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_vinculo_apagado ON public.profissionais_clinicas;
CREATE TRIGGER trg_vinculo_apagado
    AFTER DELETE ON public.profissionais_clinicas
    FOR EACH ROW EXECUTE FUNCTION public.vinculo_apagado();

DROP TRIGGER IF EXISTS trg_registrar_exclusao ON public.profissionais_clinicas;
CREATE TRIGGER trg_registrar_exclusao
    AFTER DELETE ON public.profissionais_clinicas
    FOR EACH ROW EXECUTE FUNCTION public.registrar_exclusao();

-- Permissão sem vínculo não vale nada e atrapalharia um convite novo, que
-- marca os módulos pelo cargo.
DELETE FROM public.permissoes_modulos pm
 WHERE NOT EXISTS (
    SELECT 1 FROM public.profissionais_clinicas pc
     WHERE pc.profissional_id = pm.profissional_id AND pc.clinica_id = pm.clinica_id
 );

-- ---------------------------------------------------------------------
-- 7. Tirar o acesso de alguém e responder convite
-- ---------------------------------------------------------------------
-- Convite pendente perde uma unidade. Sem nenhuma, é cancelado, e o aviso (um
-- só por pessoa) sai quando não sobra outro convite esperando resposta.
CREATE OR REPLACE FUNCTION public.convite_tirar_unidade(p_convite BIGINT, p_clinica BIGINT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sobra BIGINT[];
    v_pessoa UUID;
BEGIN
    SELECT array_remove(cv.clinica_ids, p_clinica), cv.convidado_user_id INTO v_sobra, v_pessoa
      FROM public.convites_equipe cv WHERE cv.id = p_convite AND cv.status = 'pendente' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    IF coalesce(array_length(v_sobra, 1), 0) > 0 THEN
        UPDATE public.convites_equipe SET clinica_ids = v_sobra WHERE id = p_convite;
        RETURN;
    END IF;
    UPDATE public.convites_equipe SET status = 'cancelado', respondido_em = now() WHERE id = p_convite;
    DELETE FROM public.notificacoes n
     WHERE n.user_id = v_pessoa AND n.tipo = 'convite' AND n.lida = false
       AND NOT EXISTS (SELECT 1 FROM public.convites_equipe cv WHERE cv.convidado_user_id = v_pessoa AND cv.status = 'pendente');
END;
$$;
REVOKE ALL ON FUNCTION public.convite_tirar_unidade(BIGINT, BIGINT) FROM PUBLIC, anon, authenticated;

-- Esta pessoa administra a unidade hoje? A mesma conta de user_is_clinic_admin e user_is_rede_admin, para quem não é
-- o dono do pedido.
CREATE OR REPLACE FUNCTION public.profissional_administra(p_profissional BIGINT, p_clinica BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profissionais p
         WHERE p.id = p_profissional AND coalesce(p.ativo, true)
           AND (p.is_super_admin OR (p.nivel_acesso = 'admin' AND EXISTS (
                SELECT 1 FROM public.profissionais_clinicas pc
                 WHERE pc.profissional_id = p.id AND pc.convidado = false
                   AND (pc.clinica_id = p_clinica
                        OR pc.clinica_id = (SELECT public.rede_matriz(c.rede_id) FROM public.clinicas c WHERE c.id = p_clinica)))))
    );
$$;
REVOKE ALL ON FUNCTION public.profissional_administra(BIGINT, BIGINT) FROM PUBLIC, anon, authenticated;

-- Tira a pessoa da unidade e cancela os convites que a trariam de volta e os que ela mesma fez para lá.
-- Devolve { removido, clinicas_restantes, convites }: convites é quantos dos que ela fez perderam esta unidade.
CREATE OR REPLACE FUNCTION public.equipe_remover_acesso(p_profissional BIGINT, p_clinica BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rede UUID;
    v_pessoa RECORD;
    v_convites BIGINT[];
    v_convite BIGINT;
    v_feitos INTEGER;
    v_apagados INTEGER;
    v_restantes INTEGER;
BEGIN
    IF p_profissional IS NULL OR p_clinica IS NULL THEN
        RAISE EXCEPTION 'Informe a pessoa e a unidade.' USING ERRCODE = '22023';
    END IF;
    SELECT c.rede_id INTO v_rede FROM public.clinicas c WHERE c.id = p_clinica;
    IF NOT (public.user_is_clinic_admin(p_clinica) OR public.user_is_rede_admin(v_rede)) THEN
        RAISE EXCEPTION 'Só um administrador desta unidade pode tirar o acesso de alguém.'
            USING ERRCODE = '42501', HINT = 'sem_permissao';
    END IF;

    -- Convite, vínculo, pessoa e rede, sempre nesta ordem: é a de quem aceita um convite, muda o nível de alguém
    -- ou apaga o vínculo direto. Dois pedidos ao mesmo tempo entram um depois do outro.
    SELECT array_agg(x.id), count(*) FILTER (WHERE x.feito_por_ela) INTO v_convites, v_feitos FROM (
        SELECT cv.id, cv.convidante_profissional_id = p_profissional AS feito_por_ela FROM public.convites_equipe cv
         WHERE cv.status = 'pendente' AND p_clinica = ANY (cv.clinica_ids)
           AND (cv.convidado_profissional_id = p_profissional OR cv.convidante_profissional_id = p_profissional
                OR cv.convidado_user_id = (SELECT p.user_id FROM public.profissionais p WHERE p.id = p_profissional))
         ORDER BY cv.id FOR UPDATE) x;
    PERFORM 1 FROM public.profissionais_clinicas pc
      WHERE pc.profissional_id = p_profissional AND pc.clinica_id = p_clinica ORDER BY pc.id FOR UPDATE;
    SELECT p.id, p.user_id, p.nome, p.nivel_acesso, p.is_super_admin INTO v_pessoa
      FROM public.profissionais p WHERE p.id = p_profissional FOR NO KEY UPDATE;
    IF v_pessoa.id IS NULL THEN
        RAISE EXCEPTION 'Pessoa não encontrada.' USING ERRCODE = 'P0001', HINT = 'pessoa_nao_encontrada';
    END IF;
    IF v_pessoa.user_id IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Você não pode tirar o próprio acesso. Peça a outro administrador.'
            USING ERRCODE = 'P0001', HINT = 'proprio_acesso';
    END IF;
    IF v_pessoa.is_super_admin THEN
        RAISE EXCEPTION 'O acesso da equipe do Ortus não muda por aqui.' USING ERRCODE = 'P0001', HINT = 'dono_da_plataforma';
    END IF;

    IF v_rede IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('matriz_admins:' || v_rede::text));
    END IF;
    -- Quem perdeu o acesso enquanto esperava a vez não tira mais ninguém.
    IF NOT (public.user_is_clinic_admin(p_clinica) OR public.user_is_rede_admin(v_rede)) THEN
        RAISE EXCEPTION 'Seu acesso a esta unidade acabou de mudar. Atualize a tela.'
            USING ERRCODE = '42501', HINT = 'sem_permissao';
    END IF;
    -- A trava do vínculo não olha o dono da plataforma; aqui vale para todos.
    IF v_rede IS NOT NULL AND public.rede_matriz(v_rede) = p_clinica
       AND v_pessoa.nivel_acesso = 'admin'
       AND EXISTS (SELECT 1 FROM public.profissionais_clinicas pc
                    WHERE pc.profissional_id = p_profissional AND pc.clinica_id = p_clinica AND pc.convidado = false)
       AND public.matriz_admins_restantes(p_clinica, p_profissional) = 0 THEN
        RAISE EXCEPTION 'A matriz precisa de pelo menos um administrador. Promova outra pessoa antes.'
            USING ERRCODE = 'P0001', HINT = 'ultimo_administrador';
    END IF;

    DELETE FROM public.profissionais_clinicas pc
     WHERE pc.profissional_id = p_profissional AND pc.clinica_id = p_clinica;
    GET DIAGNOSTICS v_apagados = ROW_COUNT;

    -- Convite pendente que ainda traria a pessoa de volta a esta unidade, ou que ela fez para outra pessoa entrar.
    FOREACH v_convite IN ARRAY coalesce(v_convites, ARRAY[]::BIGINT[]) LOOP
        PERFORM public.convite_tirar_unidade(v_convite, p_clinica);
    END LOOP;

    -- Só as unidades desta rede: o trabalho da pessoa em outro lugar não é
    -- assunto de quem administra aqui.
    SELECT count(DISTINCT pc.clinica_id) INTO v_restantes
      FROM public.profissionais_clinicas pc
      JOIN public.clinicas c ON c.id = pc.clinica_id
     WHERE pc.profissional_id = p_profissional AND v_rede IS NOT NULL AND c.rede_id = v_rede;
    RETURN jsonb_build_object('removido', v_apagados > 0, 'clinicas_restantes', v_restantes, 'convites', v_feitos);
END;
$$;
REVOKE ALL ON FUNCTION public.equipe_remover_acesso(BIGINT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.equipe_remover_acesso(BIGINT, BIGINT) TO authenticated, service_role;

-- Resposta ao convite: quem é da casa entra como da casa.
CREATE OR REPLACE FUNCTION public.equipe_responder_convite(p_id BIGINT, p_aceitar BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_convite RECORD;
    v_email TEXT := lower(coalesce(auth.jwt() ->> 'email', ''));
    v_prof BIGINT;
    v_clinicas BIGINT[];
    v_cargo TEXT;
    v_modulos TEXT[];
    v_casa_fora BOOLEAN;
    v_casa_aqui BOOLEAN;
BEGIN
    SELECT * INTO v_convite FROM public.convites_equipe WHERE id = p_id FOR UPDATE;
    IF v_convite.id IS NULL THEN
        RAISE EXCEPTION 'Convite não encontrado.' USING ERRCODE = 'P0002';
    END IF;

    IF v_convite.status <> 'pendente' THEN
        RAISE EXCEPTION 'Este convite já foi respondido.' USING ERRCODE = '22023';
    END IF;

    IF v_convite.expires_at < now() THEN
        UPDATE public.convites_equipe SET status = 'expirado', respondido_em = now() WHERE id = p_id;
        RAISE EXCEPTION 'Este convite expirou.' USING ERRCODE = '22023';
    END IF;

    IF NOT (v_convite.convidado_user_id = auth.uid() OR lower(v_convite.convidado_email) = v_email) THEN
        RAISE EXCEPTION 'Este convite não é seu.' USING ERRCODE = '42501';
    END IF;

    IF NOT p_aceitar THEN
        UPDATE public.convites_equipe
           SET status = 'recusado', respondido_em = now()
         WHERE id = p_id;
        -- O aviso é um só por pessoa: fecha quando não sobra convite pendente.
        UPDATE public.notificacoes n
           SET lida = true
         WHERE n.user_id = auth.uid() AND n.tipo = 'convite' AND n.lida = false
           AND NOT EXISTS (SELECT 1 FROM public.convites_equipe cv WHERE cv.convidado_user_id = auth.uid() AND cv.status = 'pendente');
        RETURN jsonb_build_object('status', 'recusado');
    END IF;

    SELECT p.id INTO v_prof FROM public.profissionais p WHERE p.user_id = auth.uid();
    IF v_prof IS NULL THEN
        RAISE EXCEPTION 'Perfil profissional não encontrado.' USING ERRCODE = 'P0002';
    END IF;

    -- Unidade que deixou de existir depois do convite fica de fora.
    SELECT array_agg(c.id ORDER BY c.id) INTO v_clinicas FROM public.clinicas c WHERE c.id = ANY (v_convite.clinica_ids);
    IF v_clinicas IS NULL THEN
        RAISE EXCEPTION 'A unidade deste convite não existe mais. Peça um convite novo a quem convidou.'
            USING ERRCODE = 'P0001', HINT = 'convite_sem_unidade';
    END IF;
    -- Vale para as unidades de que quem convidou ainda cuida. Convite antigo, sem o nome de quem fez, passa.
    IF v_convite.convidante_profissional_id IS NOT NULL THEN
        SELECT array_agg(x ORDER BY x) INTO v_clinicas
          FROM unnest(v_clinicas) AS x WHERE public.profissional_administra(v_convite.convidante_profissional_id, x);
        IF v_clinicas IS NULL THEN
            RAISE EXCEPTION 'Quem fez este convite não cuida mais da equipe desta clínica. Peça um convite novo.'
                USING ERRCODE = 'P0001', HINT = 'convite_sem_valor';
        END IF;
    END IF;

    -- Convidado é quem tem casa em outra rede. Quem já é desta rede, ou não
    -- tem casa nenhuma (saiu da equipe e voltou), entra como da casa.
    SELECT EXISTS (SELECT 1 FROM public.profissionais_clinicas pc JOIN public.clinicas c ON c.id = pc.clinica_id
                    WHERE pc.profissional_id = v_prof AND pc.convidado = false AND c.rede_id IS DISTINCT FROM v_convite.rede_id),
           EXISTS (SELECT 1 FROM public.profissionais_clinicas pc JOIN public.clinicas c ON c.id = pc.clinica_id
                    WHERE pc.profissional_id = v_prof AND pc.convidado = false AND c.rede_id = v_convite.rede_id)
      INTO v_casa_fora, v_casa_aqui;
    -- Quem chega sem casa chega como comum: quem administra promove, se quiser.
    IF NOT v_casa_fora AND NOT v_casa_aqui THEN
        UPDATE public.profissionais SET nivel_acesso = 'comum'
         WHERE id = v_prof AND nivel_acesso = 'admin' AND NOT is_super_admin;
    END IF;

    INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id, permissao, convidado)
    SELECT v_prof, cid, 'funcionario', v_casa_fora AND NOT v_casa_aqui
      FROM unnest(v_clinicas) AS cid
     WHERE NOT EXISTS (
        SELECT 1 FROM public.profissionais_clinicas pc
        WHERE pc.profissional_id = v_prof AND pc.clinica_id = cid
     )
    ON CONFLICT DO NOTHING;

    -- O convidado entra com os módulos do cargo informado no convite (os
    -- mesmos conjuntos de lib/permissionPresets.ts).
    v_cargo := lower(coalesce(v_convite.cargo, ''));
    v_modulos := CASE
        WHEN v_cargo LIKE '%recep%' THEN ARRAY['agenda', 'ficha_paciente', 'orcamentos', 'conversas']
        WHEN v_cargo LIKE '%comerc%' OR v_cargo LIKE '%vend%'
            THEN ARRAY['agenda', 'ficha_paciente', 'orcamentos', 'conversas']
        WHEN v_cargo LIKE '%dent%' OR v_cargo LIKE '%ortod%' OR v_cargo LIKE '%implant%'
            THEN ARRAY['agenda', 'ficha_paciente', 'controle_protese', 'orcamentos', 'conversas']
        WHEN v_cargo LIKE '%financ%' OR v_cargo LIKE '%contab%'
            THEN ARRAY['financeiro', 'inteligencia', 'ficha_paciente', 'orcamentos', 'conversas']
        WHEN v_cargo LIKE '%gestor%' OR v_cargo LIKE '%admin%' OR v_cargo LIKE '%sócio%' OR v_cargo LIKE '%socio%'
            THEN ARRAY['agenda', 'ficha_paciente', 'controle_protese', 'financeiro', 'inteligencia', 'orcamentos', 'conversas']
        WHEN v_cargo LIKE '%auxiliar%' OR v_cargo LIKE '%protét%' OR v_cargo LIKE '%prote%'
            THEN ARRAY['agenda', 'ficha_paciente', 'controle_protese', 'orcamentos', 'conversas']
        ELSE ARRAY['agenda', 'ficha_paciente', 'orcamentos', 'conversas']
    END;

    INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar)
    SELECT v_prof, cid, m.modulo, m.modulo = ANY (v_modulos)
      FROM unnest(v_clinicas) AS cid
     CROSS JOIN (VALUES ('agenda'), ('configuracoes'), ('controle_protese'), ('estoque'), ('ficha_paciente'),
                        ('financeiro'), ('inteligencia'), ('loja'), ('marketing'),
                        ('orcamentos'), ('conversas')) AS m(modulo)
     WHERE NOT EXISTS (
        SELECT 1 FROM public.permissoes_modulos pm
        WHERE pm.profissional_id = v_prof AND pm.clinica_id = cid
     )
    ON CONFLICT (profissional_id, clinica_id, modulo) DO NOTHING;

    UPDATE public.convites_equipe
       SET status = 'aceito', respondido_em = now(), convidado_profissional_id = v_prof
     WHERE id = p_id;
    UPDATE public.notificacoes n
       SET lida = true
     WHERE n.user_id = auth.uid() AND n.tipo = 'convite' AND n.lida = false
       AND NOT EXISTS (SELECT 1 FROM public.convites_equipe cv WHERE cv.convidado_user_id = auth.uid() AND cv.status = 'pendente');

    -- Avisa quem convidou.
    IF v_convite.convidante_profissional_id IS NOT NULL THEN
        INSERT INTO public.notificacoes (user_id, titulo, mensagem, tipo)
        SELECT p.user_id, 'Convite aceito',
               coalesce(v_convite.convidado_nome, v_convite.convidado_email) || ' aceitou o convite e agora participa da equipe.',
               'mensagem'
          FROM public.profissionais p
         WHERE p.id = v_convite.convidante_profissional_id AND p.user_id IS NOT NULL;
    END IF;

    RETURN jsonb_build_object('status', 'aceito', 'clinicas', to_jsonb(v_clinicas));
END;
$$;
REVOKE ALL ON FUNCTION public.equipe_responder_convite(BIGINT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.equipe_responder_convite(BIGINT, BOOLEAN) TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8. Painel: unidades de uma pessoa, mover, excluir e salvar
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.saas_acesso_definir(p_profissional BIGINT, p_rede UUID, p_clinicas BIGINT[], p_modulos TEXT[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_pessoa RECORD;
    v_quer BIGINT[];
    v_tem BIGINT[];
    v_entrar BIGINT[];
    v_sair BIGINT[];
    v_convidado BOOLEAN;
    v_matriz BIGINT;
    v_convites BIGINT[];
BEGIN
    IF coalesce(auth.role(), '') <> 'service_role' THEN
        PERFORM public.saas_exigir_dono();
    END IF;
    IF p_profissional IS NULL OR p_rede IS NULL OR p_clinicas IS NULL THEN
        RAISE EXCEPTION 'Informe a pessoa, a clínica e as unidades.' USING ERRCODE = '22023';
    END IF;

    SELECT p.id, p.nivel_acesso, p.is_super_admin INTO v_pessoa
      FROM public.profissionais p WHERE p.id = p_profissional;
    IF v_pessoa.id IS NULL THEN
        RAISE EXCEPTION 'Pessoa não encontrada.' USING ERRCODE = 'P0001', HINT = 'pessoa_nao_encontrada';
    END IF;
    IF v_pessoa.is_super_admin THEN
        RAISE EXCEPTION 'O acesso da equipe do Ortus não muda por aqui.' USING ERRCODE = 'P0001', HINT = 'dono_da_plataforma';
    END IF;

    SELECT coalesce(array_agg(DISTINCT x ORDER BY x), ARRAY[]::BIGINT[]) INTO v_quer FROM unnest(p_clinicas) AS x;
    IF EXISTS (SELECT 1 FROM unnest(v_quer) AS x
                WHERE NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.id = x AND c.rede_id = p_rede)) THEN
        RAISE EXCEPTION 'Só dá para marcar unidades desta clínica.' USING ERRCODE = 'P0001', HINT = 'unidade_de_outra_rede';
    END IF;

    -- Convites, vínculos, pessoa e rede: a mesma ordem de equipe_remover_acesso.
    SELECT array_agg(x.id) INTO v_convites FROM (
        SELECT cv.id FROM public.convites_equipe cv
         WHERE cv.status = 'pendente' AND cv.rede_id = p_rede
           AND p_profissional IN (cv.convidado_profissional_id, cv.convidante_profissional_id)
         ORDER BY cv.id FOR UPDATE) x;
    PERFORM 1 FROM public.profissionais_clinicas pc JOIN public.clinicas c ON c.id = pc.clinica_id
      WHERE pc.profissional_id = p_profissional AND c.rede_id = p_rede ORDER BY pc.id FOR UPDATE OF pc;
    SELECT p.nivel_acesso INTO v_pessoa.nivel_acesso FROM public.profissionais p WHERE p.id = p_profissional FOR NO KEY UPDATE;
    PERFORM pg_advisory_xact_lock(hashtext('matriz_admins:' || p_rede::text));

    SELECT coalesce(array_agg(pc.clinica_id ORDER BY pc.clinica_id), ARRAY[]::BIGINT[]), coalesce(bool_and(pc.convidado), true)
      INTO v_tem, v_convidado
      FROM public.profissionais_clinicas pc
      JOIN public.clinicas c ON c.id = pc.clinica_id
     WHERE pc.profissional_id = p_profissional AND c.rede_id = p_rede;
    IF array_length(v_tem, 1) IS NULL THEN
        RAISE EXCEPTION 'Esta pessoa ainda não entra nesta clínica. Convide ou cadastre primeiro.'
            USING ERRCODE = 'P0001', HINT = 'fora_da_rede';
    END IF;

    SELECT coalesce(array_agg(x ORDER BY x), ARRAY[]::BIGINT[]) INTO v_entrar FROM unnest(v_quer) AS x WHERE x <> ALL (v_tem);
    SELECT coalesce(array_agg(x ORDER BY x), ARRAY[]::BIGINT[]) INTO v_sair FROM unnest(v_tem) AS x WHERE x <> ALL (v_quer);

    v_matriz := public.rede_matriz(p_rede);
    IF v_matriz = ANY (v_sair) AND v_pessoa.nivel_acesso = 'admin'
       AND EXISTS (SELECT 1 FROM public.profissionais_clinicas pc
                    WHERE pc.profissional_id = p_profissional AND pc.clinica_id = v_matriz AND pc.convidado = false)
       AND public.matriz_admins_restantes(v_matriz, p_profissional) = 0 THEN
        RAISE EXCEPTION 'A matriz precisa de pelo menos um administrador. Promova outra pessoa antes.'
            USING ERRCODE = 'P0001', HINT = 'ultimo_administrador';
    END IF;

    -- Quem só entra nesta rede por convite continua convidado nas unidades novas.
    INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id, permissao, convidado)
    SELECT p_profissional, x, 'funcionario', v_convidado FROM unnest(v_entrar) AS x
    ON CONFLICT DO NOTHING;

    INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar)
    SELECT p_profissional, x, m.modulo, m.modulo = ANY (coalesce(p_modulos, ARRAY[]::TEXT[]))
      FROM unnest(v_entrar) AS x
     CROSS JOIN (VALUES ('agenda'), ('configuracoes'), ('controle_protese'), ('estoque'), ('ficha_paciente'),
                        ('financeiro'), ('inteligencia'), ('loja'), ('marketing'),
                        ('orcamentos'), ('conversas')) AS m(modulo)
    ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = EXCLUDED.pode_acessar;

    DELETE FROM public.profissionais_clinicas pc
     WHERE pc.profissional_id = p_profissional AND pc.clinica_id = ANY (v_sair);
    PERFORM public.convite_tirar_unidade(cv.id, x)
       FROM public.convites_equipe cv, unnest(v_sair) AS x WHERE cv.id = ANY (v_convites) AND x = ANY (cv.clinica_ids);

    RETURN jsonb_build_object('entrou', to_jsonb(v_entrar), 'saiu', to_jsonb(v_sair), 'convidado', v_convidado);
END;
$$;
REVOKE ALL ON FUNCTION public.saas_acesso_definir(BIGINT, UUID, BIGINT[], TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_acesso_definir(BIGINT, UUID, BIGINT[], TEXT[]) TO authenticated, service_role;

-- O detalhe da rede passa a dizer, por unidade, se a pessoa é convidada e
-- qual é a matriz; e mostra quem pediu a exclusão da conta. O resto é igual.
CREATE OR REPLACE FUNCTION public.saas_rede_detalhe(p_rede UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rede JSONB;
BEGIN
    PERFORM public.saas_exigir_dono();

    SELECT jsonb_build_object(
        'id', r.id, 'nome', r.nome, 'plano', r.plano, 'ativa', r.ativa,
        'valor_mensal_centavos', r.valor_mensal_centavos, 'dia_vencimento', r.dia_vencimento,
        'cnpj', r.cnpj, 'contato_nome', r.contato_nome, 'contato_email', r.contato_email,
        'contato_telefone', r.contato_telefone, 'observacao', r.observacao,
        'created_at', r.created_at, 'status_financeiro', public.rede_status_financeiro(r.id)
    ) INTO v_rede
    FROM public.redes r WHERE r.id = p_rede;

    IF v_rede IS NULL THEN
        RAISE EXCEPTION 'Rede não encontrada.' USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object(
        'rede', v_rede,
        'clinicas', (
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id', c.id, 'nome', c.nome, 'is_matriz', c.is_matriz, 'cidade', c.cidade, 'uf', c.uf,
                'email', c.email, 'telefone', c.telefone, 'logo_url', c.logo_url,
                'cep', c.cep, 'rua', c.rua, 'numero', c.numero, 'complemento', c.complemento,
                'bairro', c.bairro,
                'limite_armazenamento_mb', c.limite_armazenamento_mb,
                'armazenamento_bytes', public.armazenamento_uso_clinica(c.id),
                'profissionais', (SELECT count(*) FROM public.profissionais_clinicas pc WHERE pc.clinica_id = c.id),
                'pacientes', (SELECT count(*) FROM public.pacientes pa WHERE pa.clinica_id = c.id)
            ) ORDER BY c.is_matriz DESC, c.nome), '[]'::jsonb)
            FROM public.clinicas c WHERE c.rede_id = p_rede
        ),
        'profissionais', (
            SELECT coalesce(jsonb_agg(item ORDER BY item->>'nome'), '[]'::jsonb) FROM (
                SELECT jsonb_build_object(
                    'id', p.id, 'user_id', p.user_id, 'nome', p.nome, 'cargo', p.cargo,
                    'nivel_acesso', p.nivel_acesso, 'is_super_admin', p.is_super_admin,
                    'ativo', coalesce(p.ativo, true), 'exclusao_solicitada_em', p.exclusao_solicitada_em,
                    'email', u.email, 'telefone', p.telefone, 'created_at', p.created_at,
                    'clinicas_rede', (
                        SELECT coalesce(jsonb_agg(jsonb_build_object(
                                   'id', c.id, 'nome', c.nome, 'is_matriz', c.is_matriz, 'convidado', pc.convidado
                               ) ORDER BY c.nome), '[]'::jsonb)
                          FROM public.profissionais_clinicas pc
                          JOIN public.clinicas c ON c.id = pc.clinica_id
                         WHERE pc.profissional_id = p.id AND c.rede_id = p_rede
                    ),
                    'outras_redes', (
                        SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', r2.id, 'nome', r2.nome)), '[]'::jsonb)
                          FROM public.profissionais_clinicas pc
                          JOIN public.clinicas c2 ON c2.id = pc.clinica_id
                          JOIN public.redes r2 ON r2.id = c2.rede_id
                         WHERE pc.profissional_id = p.id AND c2.rede_id IS DISTINCT FROM p_rede
                    ),
                    'clinicas_fora_da_rede', (
                        SELECT coalesce(jsonb_agg(jsonb_build_object('id', c3.id, 'nome', c3.nome) ORDER BY c3.nome), '[]'::jsonb)
                          FROM public.profissionais_clinicas pc
                          JOIN public.clinicas c3 ON c3.id = pc.clinica_id
                         WHERE pc.profissional_id = p.id AND c3.rede_id IS NULL
                    )
                ) AS item
                FROM public.profissionais p
                LEFT JOIN auth.users u ON u.id = p.user_id
                WHERE p.id IN (
                    SELECT pc.profissional_id
                      FROM public.profissionais_clinicas pc
                      JOIN public.clinicas c ON c.id = pc.clinica_id
                     WHERE c.rede_id = p_rede
                )
            ) s
        ),
        'faturas', (
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id', f.id, 'competencia', f.competencia, 'vencimento', f.vencimento,
                'valor_centavos', f.valor_centavos, 'status', f.status, 'pago_em', f.pago_em,
                'metodo', f.metodo, 'observacao', f.observacao
            ) ORDER BY f.competencia DESC), '[]'::jsonb)
            FROM public.faturas f WHERE f.rede_id = p_rede
        ),
        'convites', (
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id', cv.id, 'email', cv.convidado_email, 'status', cv.status,
                'criado_em', cv.criado_em, 'convidante', cv.convidante_nome, 'clinica_ids', cv.clinica_ids
            ) ORDER BY cv.criado_em DESC), '[]'::jsonb)
            FROM public.convites_equipe cv WHERE cv.rede_id = p_rede
        )
    );
END;
$$;
REVOKE ALL ON FUNCTION public.saas_rede_detalhe(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_rede_detalhe(UUID) TO authenticated, service_role;

-- Unidade que sai do ar: nunca a matriz, nunca com pacientes.
CREATE OR REPLACE FUNCTION public.saas_clinica_excluir(p_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clinica RECORD;
    v_pacientes BIGINT;
BEGIN
    PERFORM public.saas_exigir_dono();
    SELECT id, rede_id, is_matriz INTO v_clinica FROM public.clinicas WHERE id = p_id FOR UPDATE;
    IF v_clinica.id IS NULL THEN
        RAISE EXCEPTION 'Unidade não encontrada.' USING ERRCODE = 'P0002';
    END IF;
    IF v_clinica.is_matriz OR public.rede_matriz(v_clinica.rede_id) = p_id THEN
        RAISE EXCEPTION 'A unidade principal não pode ser apagada.' USING ERRCODE = 'P0001', HINT = 'unidade_principal';
    END IF;
    SELECT count(*) INTO v_pacientes FROM public.pacientes WHERE clinica_id = p_id;
    IF v_pacientes > 0 THEN
        RAISE EXCEPTION 'Esta unidade tem % no cadastro. Apagar levaria o prontuário junto.',
            CASE WHEN v_pacientes = 1 THEN '1 paciente' ELSE v_pacientes || ' pacientes' END
            USING ERRCODE = 'P0001', HINT = 'unidade_com_pacientes';
    END IF;
    IF public.clinica_tem_movimento(p_id) THEN
        RAISE EXCEPTION 'Esta unidade tem consultas ou lançamentos no financeiro. Apagar levaria o histórico junto.'
            USING ERRCODE = 'P0001', HINT = 'unidade_com_movimento';
    END IF;
    DELETE FROM public.clinicas WHERE id = p_id;
    RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.saas_clinica_excluir(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_clinica_excluir(BIGINT) TO authenticated, service_role;

-- Mover uma unidade para outra rede, que já existe ou nasce agora. Ela só
-- chega como matriz se a rede de destino está vazia: quem administra a unidade
-- movida não passa a administrar a rede inteira. A rede que ficou sem nenhuma
-- unidade sai da cobrança automática (origem_vazia na resposta); a fatura que
-- ela já tinha em aberto continua lá, para o dono receber ou cancelar.
DROP FUNCTION IF EXISTS public.saas_clinica_mover(BIGINT, UUID);
CREATE OR REPLACE FUNCTION public.saas_clinica_mover(p_clinica BIGINT, p_rede UUID DEFAULT NULL, p_rede_nova TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clinica RECORD;
    v_destino UUID := p_rede;
    v_nome TEXT := nullif(btrim(coalesce(p_rede_nova, '')), '');
    v_raiz BOOLEAN;
    v_vazia BOOLEAN;
    v_convite BIGINT;
BEGIN
    PERFORM public.saas_exigir_dono();
    IF (p_rede IS NULL) = (v_nome IS NULL) THEN
        RAISE EXCEPTION 'Escolha a clínica de destino ou informe o nome da nova.' USING ERRCODE = 'P0001', HINT = 'destino';
    END IF;
    SELECT id, rede_id INTO v_clinica FROM public.clinicas WHERE id = p_clinica FOR UPDATE;
    IF v_clinica.id IS NULL THEN
        RAISE EXCEPTION 'Unidade não encontrada.' USING ERRCODE = 'P0002';
    END IF;
    IF v_clinica.rede_id IS NOT NULL AND public.rede_matriz(v_clinica.rede_id) = p_clinica
       AND EXISTS (SELECT 1 FROM public.clinicas c WHERE c.rede_id = v_clinica.rede_id AND c.id <> p_clinica) THEN
        RAISE EXCEPTION 'Esta é a unidade principal e ainda tem filiais. Mova ou apague as filiais antes.'
            USING ERRCODE = 'P0001', HINT = 'raiz_com_filiais';
    END IF;
    IF v_destino IS NULL THEN
        INSERT INTO public.redes (nome) VALUES (left(v_nome, 120)) RETURNING id INTO v_destino;
    ELSIF NOT EXISTS (SELECT 1 FROM public.redes r WHERE r.id = v_destino) THEN
        RAISE EXCEPTION 'Clínica de destino não encontrada.' USING ERRCODE = 'P0002';
    ELSIF v_destino IS NOT DISTINCT FROM v_clinica.rede_id THEN
        RAISE EXCEPTION 'A unidade já está nesta clínica.' USING ERRCODE = 'P0001', HINT = 'mesma_rede';
    END IF;
    IF (SELECT count(*) FROM public.clinicas c WHERE c.rede_id = v_destino) >= 10 THEN
        RAISE EXCEPTION 'Limite de 10 unidades por clínica.' USING ERRCODE = 'P0001', HINT = 'limite_unidades';
    END IF;
    v_raiz := NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.rede_id = v_destino);
    UPDATE public.clinicas SET rede_id = v_destino, is_matriz = v_raiz WHERE id = p_clinica;
    v_vazia := v_clinica.rede_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.rede_id = v_clinica.rede_id);
    IF v_vazia THEN
        UPDATE public.redes SET cobranca_automatica = false, atualizado_em = now() WHERE id = v_clinica.rede_id AND cobranca_automatica;
    END IF;
    -- Convite feito pela clínica antiga não abre a unidade que saiu de lá.
    FOR v_convite IN
        SELECT cv.id FROM public.convites_equipe cv
         WHERE cv.status = 'pendente' AND p_clinica = ANY (cv.clinica_ids) AND cv.rede_id IS DISTINCT FROM v_destino ORDER BY cv.id
    LOOP
        PERFORM public.convite_tirar_unidade(v_convite, p_clinica);
    END LOOP;
    RETURN jsonb_build_object('rede_id', v_destino, 'raiz', v_raiz, 'origem_vazia', v_vazia);
END;
$$;
REVOKE ALL ON FUNCTION public.saas_clinica_mover(BIGINT, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_clinica_mover(BIGINT, UUID, TEXT) TO authenticated, service_role;

-- Cadastro da rede: em cobrança automática o valor não vai a zero.
CREATE OR REPLACE FUNCTION public.saas_rede_salvar(p_id UUID, p_dados JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    PERFORM public.saas_exigir_dono();

    IF (p_dados->>'valor_mensal_centavos')::INTEGER <= 0
       AND EXISTS (SELECT 1 FROM public.redes r WHERE r.id = p_id AND r.cobranca_automatica) THEN
        RAISE EXCEPTION 'Esta clínica está em cobrança automática: o valor mensal não pode ser zero. Desligue a cobrança antes.'
            USING ERRCODE = 'P0001', HINT = 'cobranca_sem_valor';
    END IF;

    UPDATE public.redes SET
        nome = coalesce(nullif(btrim(p_dados->>'nome'), ''), nome),
        plano = coalesce(nullif(btrim(p_dados->>'plano'), ''), plano),
        ativa = coalesce((p_dados->>'ativa')::BOOLEAN, ativa),
        valor_mensal_centavos = coalesce((p_dados->>'valor_mensal_centavos')::INTEGER, valor_mensal_centavos),
        dia_vencimento = coalesce((p_dados->>'dia_vencimento')::SMALLINT, dia_vencimento),
        cnpj = CASE WHEN p_dados ? 'cnpj' THEN nullif(btrim(p_dados->>'cnpj'), '') ELSE cnpj END,
        contato_nome = CASE WHEN p_dados ? 'contato_nome' THEN nullif(btrim(p_dados->>'contato_nome'), '') ELSE contato_nome END,
        contato_email = CASE WHEN p_dados ? 'contato_email' THEN nullif(btrim(p_dados->>'contato_email'), '') ELSE contato_email END,
        contato_telefone = CASE WHEN p_dados ? 'contato_telefone' THEN nullif(btrim(p_dados->>'contato_telefone'), '') ELSE contato_telefone END,
        observacao = CASE WHEN p_dados ? 'observacao' THEN nullif(btrim(p_dados->>'observacao'), '') ELSE observacao END,
        atualizado_em = now()
    WHERE id = p_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rede não encontrada.' USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.saas_rede_salvar(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_rede_salvar(UUID, JSONB) TO authenticated, service_role;

-- Situação da fatura pelo painel (redefine a de 20261126): a paga pelo provedor não reabre nem se cancela por aqui,
-- como já valia em saas_fatura_salvar. Estornar e contestar continuam, porque é assim que se registra o que houve lá.
-- Baixa feita à mão não guarda a referência de um pagamento do provedor (o recusado, o Pix que ninguém pagou, o
-- estornado): assim ela pode ser desfeita, e o que chegar depois daquele pagamento vai para conferência.
CREATE OR REPLACE FUNCTION public.saas_fatura_status(p_id BIGINT, p_status TEXT, p_pago_em DATE DEFAULT NULL, p_metodo TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_f RECORD;
BEGIN
    PERFORM public.saas_exigir_dono();
    IF p_status IS NULL OR p_status NOT IN ('aberta', 'paga', 'cancelada', 'estornada', 'contestada') THEN
        RAISE EXCEPTION 'Situação da fatura inválida.' USING ERRCODE = '22023';
    END IF;
    -- Travada antes de olhar: o aviso de pagamento pode chegar no mesmo instante.
    SELECT f.status, f.pagamento_ref INTO v_f FROM public.faturas f WHERE f.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Fatura não encontrada.' USING ERRCODE = 'P0002';
    END IF;
    IF v_f.status = 'paga' AND v_f.pagamento_ref IS NOT NULL AND p_status IN ('aberta', 'cancelada') THEN
        RAISE EXCEPTION 'Fatura paga pelo provedor: valor e situação não mudam por aqui. O estorno é feito no Mercado Pago.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.faturas SET
        status = p_status,
        pago_em = CASE WHEN p_status = 'paga' THEN coalesce(p_pago_em, public.hoje_br())
                       WHEN p_status IN ('estornada', 'contestada') THEN pago_em ELSE NULL END,
        metodo = CASE WHEN p_status = 'paga' THEN coalesce(p_metodo, metodo)
                      WHEN p_status IN ('estornada', 'contestada') THEN metodo ELSE NULL END,
        estornado_em = CASE WHEN p_status = 'estornada' THEN coalesce(estornado_em, now()) ELSE estornado_em END,
        contestado_em = CASE WHEN p_status = 'contestada' THEN coalesce(contestado_em, now()) ELSE contestado_em END,
        pagamento_ref = CASE WHEN p_status = 'paga' AND (v_f.status <> 'paga' OR pagamento_status IS DISTINCT FROM 'aprovado') THEN NULL ELSE pagamento_ref END,
        atualizado_em = now()
    WHERE id = p_id;
    RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.saas_fatura_status(BIGINT, TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_fatura_status(BIGINT, TEXT, DATE, TEXT) TO authenticated, service_role;

-- Lançar ou editar fatura (redefine a de 20261126): só muda a referência do pagamento, como acima.
CREATE OR REPLACE FUNCTION public.saas_fatura_salvar(
    p_rede UUID,
    p_competencia DATE,
    p_vencimento DATE,
    p_valor_centavos INTEGER,
    p_status TEXT DEFAULT 'aberta',
    p_observacao TEXT DEFAULT NULL,
    p_pago_em DATE DEFAULT NULL,
    p_metodo TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_id BIGINT;
    v_atual public.faturas%ROWTYPE;
    v_existe BOOLEAN;
    v_valor INTEGER := coalesce(p_valor_centavos, 0);
BEGIN
    PERFORM public.saas_exigir_dono();

    IF p_rede IS NULL OR p_competencia IS NULL OR p_vencimento IS NULL THEN
        RAISE EXCEPTION 'Rede, competência e vencimento são obrigatórios.' USING ERRCODE = '22023';
    END IF;
    IF v_valor < 0 THEN
        RAISE EXCEPTION 'Valor inválido.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_atual FROM public.faturas
     WHERE rede_id = p_rede AND competencia = p_competencia
     FOR UPDATE;
    v_existe := FOUND;

    IF p_status NOT IN ('aberta', 'paga', 'cancelada')
       AND NOT (v_existe AND p_status IN ('estornada', 'contestada') AND p_status = v_atual.status) THEN
        RAISE EXCEPTION 'Situação da fatura inválida.' USING ERRCODE = '22023';
    END IF;
    IF v_existe AND v_atual.status = 'paga' AND v_atual.pagamento_ref IS NOT NULL
       AND (p_status <> 'paga' OR v_valor <> v_atual.valor_centavos) THEN
        RAISE EXCEPTION 'Fatura paga pelo provedor: valor e situação não mudam por aqui. O estorno é feito no Mercado Pago.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.faturas (rede_id, competencia, vencimento, valor_centavos, status, observacao, pago_em, metodo)
    VALUES (p_rede, p_competencia, p_vencimento, v_valor, p_status, p_observacao,
            CASE WHEN p_status = 'paga' THEN coalesce(p_pago_em, public.hoje_br()) ELSE p_pago_em END, p_metodo)
    ON CONFLICT (rede_id, competencia) DO UPDATE SET
        vencimento = EXCLUDED.vencimento,
        valor_centavos = EXCLUDED.valor_centavos,
        status = EXCLUDED.status,
        observacao = EXCLUDED.observacao,
        pago_em = CASE WHEN EXCLUDED.status IN ('estornada', 'contestada') THEN public.faturas.pago_em ELSE EXCLUDED.pago_em END,
        metodo = CASE WHEN EXCLUDED.status IN ('estornada', 'contestada') THEN public.faturas.metodo ELSE EXCLUDED.metodo END,
        link_pagamento = CASE WHEN EXCLUDED.valor_centavos IS DISTINCT FROM public.faturas.valor_centavos THEN NULL ELSE public.faturas.link_pagamento END,
        link_expira_em = CASE WHEN EXCLUDED.valor_centavos IS DISTINCT FROM public.faturas.valor_centavos THEN NULL ELSE public.faturas.link_expira_em END,
        pagamento_ref = CASE WHEN EXCLUDED.status = 'paga' AND (public.faturas.status <> 'paga' OR public.faturas.pagamento_status IS DISTINCT FROM 'aprovado')
                             THEN NULL ELSE public.faturas.pagamento_ref END,
        atualizado_em = now()
    RETURNING id INTO v_id;

    RETURN jsonb_build_object('id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.saas_fatura_salvar(UUID, DATE, DATE, INTEGER, TEXT, TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_fatura_salvar(UUID, DATE, DATE, INTEGER, TEXT, TEXT, DATE, TEXT) TO authenticated, service_role;

-- As que já receberam baixa à mão com a referência antiga, e as redes que já ficaram sem nenhuma unidade.
UPDATE public.faturas SET pagamento_ref = NULL
 WHERE status = 'paga' AND pagamento_ref IS NOT NULL AND pagamento_status <> 'aprovado';
UPDATE public.redes r SET cobranca_automatica = false
 WHERE r.cobranca_automatica AND NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.rede_id = r.id);

-- Próxima cobrança (redefine a de 20261124): a data da fatura que a rotina vai criar, com a mesma conta de
-- assinatura_gerar_competencias. O mês corrente ainda é cobrado até 10 dias depois do vencimento, e a fatura nunca
-- nasce com menos de 5 dias de prazo. Mudou uma, muda a outra.
CREATE OR REPLACE FUNCTION public.assinatura_proxima_cobranca(p_rede UUID, p_hoje DATE DEFAULT NULL)
RETURNS DATE
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_hoje DATE := coalesce(p_hoje, public.hoje_br());
    v_r public.redes%ROWTYPE;
    v_aberta DATE;
    v_dia INTEGER;
    v_mes DATE;
    v_data DATE;
BEGIN
    SELECT * INTO v_r FROM public.redes WHERE id = p_rede;
    IF NOT FOUND OR NOT v_r.cobranca_automatica OR v_r.cancelada_em IS NOT NULL OR NOT v_r.ativa THEN
        RETURN NULL;
    END IF;
    SELECT min(f.vencimento) INTO v_aberta
      FROM public.faturas f
     WHERE f.rede_id = p_rede AND f.status IN ('aberta', 'estornada', 'contestada');
    IF v_aberta IS NOT NULL THEN
        RETURN v_aberta;
    END IF;
    v_dia := least(greatest(v_r.dia_vencimento, 1), 28);
    v_mes := date_trunc('month', v_hoje)::date;
    FOR i IN 0..24 LOOP
        v_data := make_date(extract(year FROM v_mes)::int, extract(month FROM v_mes)::int, v_dia);
        IF (i > 0 OR v_hoje <= v_data + 10) AND NOT EXISTS (
            SELECT 1 FROM public.faturas f
             WHERE f.rede_id = p_rede AND date_trunc('month', f.competencia)::date = v_mes
        ) THEN
            RETURN greatest(v_data, v_hoje + 5);
        END IF;
        v_mes := (v_mes + interval '1 month')::date;
    END LOOP;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.assinatura_proxima_cobranca(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assinatura_proxima_cobranca(UUID, DATE) TO service_role;

-- Situação da assinatura (redefine a de 20261124): muda só o aviso de atraso. Ele saía uma vez por fatura, e a clínica que
-- pagou atrasada e teve o pagamento estornado ou contestado chegava ao bloqueio sem e-mail nenhum.
CREATE OR REPLACE FUNCTION public.assinatura_recalcular(p_rede UUID, p_hoje DATE DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_hoje DATE := coalesce(p_hoje, public.hoje_br());
    v_r public.redes%ROWTYPE;
    v_divida DATE;
    v_fatura BIGINT;
    v_antes TEXT;
    v_depois TEXT;
BEGIN
    SELECT * INTO v_r FROM public.redes WHERE id = p_rede FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- Fatura estornada ou contestada volta a ser dívida, contada a partir do
    -- dia do estorno (não do vencimento antigo, que já passou há muito).
    -- E nenhuma dívida conta de antes de a régua valer (regua_desde): ligar a
    -- cobrança automática ou reativar a assinatura com fatura antiga em aberto
    -- começa em atraso, com os dias de tolerância, nunca direto em modo de consulta.
    SELECT d.ref, d.id INTO v_divida, v_fatura
      FROM (
        SELECT f.id,
               greatest(
                   CASE f.status
                       WHEN 'estornada' THEN greatest(f.vencimento, coalesce((f.estornado_em AT TIME ZONE 'America/Sao_Paulo')::date, f.vencimento))
                       WHEN 'contestada' THEN greatest(f.vencimento, coalesce((f.contestado_em AT TIME ZONE 'America/Sao_Paulo')::date, f.vencimento))
                       ELSE f.vencimento
                   END,
                   coalesce(v_r.regua_desde, f.vencimento)
               ) AS ref
          FROM public.faturas f
         WHERE f.rede_id = p_rede AND f.status IN ('aberta', 'estornada', 'contestada')
      ) d
     ORDER BY d.ref, d.id
     LIMIT 1;

    v_antes := v_r.assinatura_status;
    v_depois := public.assinatura_estado(
        v_r.ativa, v_r.cancelada_em IS NOT NULL, v_r.cobranca_automatica,
        v_divida, v_r.bloqueio_suspenso_ate, v_hoje
    );

    IF v_r.divida_desde IS DISTINCT FROM v_divida OR v_antes IS DISTINCT FROM v_depois THEN
        UPDATE public.redes SET
            divida_desde = v_divida,
            assinatura_status = v_depois,
            bloqueada_em = CASE WHEN v_depois = 'bloqueada' THEN coalesce(bloqueada_em, now()) ELSE NULL END
        WHERE id = p_rede;
    END IF;

    IF v_antes IS DISTINCT FROM v_depois AND v_r.cobranca_automatica THEN
        IF v_depois = 'em_atraso' AND v_antes <> 'bloqueada' AND v_fatura IS NOT NULL THEN
            INSERT INTO public.assinatura_avisos (rede_id, fatura_id, tipo)
            VALUES (p_rede, v_fatura, 'fatura_atrasada')
            ON CONFLICT (fatura_id, tipo) WHERE fatura_id IS NOT NULL AND tipo IN ('fatura_gerada', 'fatura_atrasada')
            DO UPDATE SET criado_em = now(), enviado_em = NULL, destinatarios = NULL, tentativas = 0, tentado_em = NULL,
                          reservado_em = NULL, erro = NULL
             -- Já avisada, paga e devolvida: é dívida nova, e o e-mail de atraso sai de novo.
             WHERE assinatura_avisos.enviado_em IS NOT NULL
               AND EXISTS (SELECT 1 FROM public.faturas f WHERE f.id = v_fatura AND f.status IN ('estornada', 'contestada'));
        ELSIF v_depois = 'bloqueada' THEN
            INSERT INTO public.assinatura_avisos (rede_id, fatura_id, tipo)
            VALUES (p_rede, v_fatura, 'acesso_bloqueado');
        ELSIF v_depois = 'ativa' AND v_antes = 'bloqueada' THEN
            INSERT INTO public.assinatura_avisos (rede_id, tipo) VALUES (p_rede, 'acesso_reaberto');
        END IF;
    END IF;

    RETURN jsonb_build_object('rede_id', p_rede, 'antes', v_antes, 'depois', v_depois, 'divida_desde', v_divida);
END;
$$;
REVOKE ALL ON FUNCTION public.assinatura_recalcular(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assinatura_recalcular(UUID, DATE) TO service_role;

-- "Tentar de novo" num aviso de cobrança que falhou: volta para a fila com todas as tentativas, e a próxima passada
-- da rotina manda (ou dispensa, se já não fizer sentido).
CREATE OR REPLACE FUNCTION public.saas_aviso_tentar(p_aviso BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_enviado TIMESTAMPTZ;
BEGIN
    PERFORM public.saas_exigir_dono();
    SELECT a.enviado_em INTO v_enviado FROM public.assinatura_avisos a WHERE a.id = p_aviso FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Aviso não encontrado. Atualize a tela.' USING ERRCODE = 'P0002';
    END IF;
    IF v_enviado IS NOT NULL THEN
        RAISE EXCEPTION 'Este aviso já saiu da fila. Atualize a tela.' USING ERRCODE = 'P0001', HINT = 'aviso_fechado';
    END IF;
    UPDATE public.assinatura_avisos SET tentativas = 0, erro = NULL, reservado_em = NULL WHERE id = p_aviso;
    RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.saas_aviso_tentar(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_aviso_tentar(BIGINT) TO authenticated, service_role;

-- Compras e pendências (redefine a de 20261126): a lista traz primeiro a compra que espera alguém (paga sem conta, ou
-- com a conta criada e o link de acesso que não saiu). As mais novas sem pagamento completam as 60.
CREATE OR REPLACE FUNCTION public.saas_assinaturas_pendencias()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    PERFORM public.saas_exigir_dono();
    RETURN jsonb_build_object(
        'pedidos', (
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'id', p.id, 'criado_em', p.criado_em, 'status', p.status, 'plano_nome', p.plano_nome,
                       'valor_centavos', p.valor_centavos, 'clinica_nome', p.clinica_nome, 'responsavel_nome', p.responsavel_nome,
                       'email', p.email, 'pagamento_status', p.pagamento_status, 'pagamento_detalhe', p.pagamento_detalhe,
                       'pagamento_meio', p.pagamento_meio, 'pagamento_em', p.pagamento_em, 'rede_id', p.rede_id,
                       'provisionado_em', p.provisionado_em, 'provisionamento_erro', p.provisionamento_erro,
                       'provisionamento_tentativas', p.provisionamento_tentativas,
                       'email_acesso_em', p.email_acesso_em, 'email_acesso_erro', p.email_acesso_erro
                   ) ORDER BY p.espera DESC, p.criado_em DESC), '[]'::jsonb)
              FROM (SELECT *, (status = 'pago' OR (status = 'provisionado' AND email_acesso_em IS NULL)) AS espera
                      FROM public.assinatura_pedidos ORDER BY espera DESC, criado_em DESC LIMIT 60) p
        ),
        'revisar', (
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'id', e.id, 'criado_em', e.criado_em, 'vezes', e.vezes, 'pagamento_ref', e.pagamento_ref,
                       'referencia', e.referencia, 'estado', e.estado, 'detalhe', e.detalhe, 'valor_centavos', e.valor_centavos,
                       'meio', e.meio, 'alvo', e.alvo, 'pedido_id', e.pedido_id, 'fatura_id', e.fatura_id, 'rede_id', e.rede_id,
                       'rede_nome', (SELECT r.nome FROM public.redes r WHERE r.id = e.rede_id), 'motivo', e.motivo
                   ) ORDER BY e.criado_em DESC), '[]'::jsonb)
              FROM public.pagamento_eventos e WHERE e.resultado = 'revisar' AND e.resolvido_em IS NULL
        ),
        'avisos_com_erro', (
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'id', a.id, 'criado_em', a.criado_em, 'tipo', a.tipo, 'rede_id', a.rede_id,
                       'rede_nome', (SELECT r.nome FROM public.redes r WHERE r.id = a.rede_id),
                       'tentativas', a.tentativas, 'erro', a.erro
                   ) ORDER BY a.criado_em DESC), '[]'::jsonb)
              FROM (SELECT * FROM public.assinatura_avisos WHERE enviado_em IS NULL AND tentativas > 0 ORDER BY criado_em DESC LIMIT 40) a
        )
    );
END;
$$;
REVOKE ALL ON FUNCTION public.saas_assinaturas_pendencias() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saas_assinaturas_pendencias() TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9. O que a pessoa pode (o aplicativo compara e se ajusta)
--
-- { ativo, clinicas: { "<id>": ["agenda", …] } }. ["*"] = administra a clínica.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acesso_do_aplicativo()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT jsonb_build_object(
        'ativo', coalesce((SELECT coalesce(p.ativo, true) FROM public.profissionais p WHERE p.user_id = auth.uid()), false),
        'clinicas', coalesce((
            SELECT jsonb_object_agg(m.id::text, CASE
                       WHEN public.user_is_clinic_admin(m.id) THEN '["*"]'::jsonb
                       ELSE coalesce((
                            SELECT jsonb_agg(pm.modulo ORDER BY pm.modulo)
                              FROM public.permissoes_modulos pm
                              JOIN public.profissionais p ON p.id = pm.profissional_id
                             WHERE p.user_id = auth.uid() AND pm.clinica_id = m.id AND pm.pode_acessar
                       ), '[]'::jsonb) END)
              FROM public.clinicas_da_pessoa() AS m(id)
        ), '{}'::jsonb)
    );
$$;
REVOKE ALL ON FUNCTION public.acesso_do_aplicativo() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acesso_do_aplicativo() TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 10. Paciente: troca de unidade e ficha
-- ---------------------------------------------------------------------
-- "Prefiro não informar" não cabia nas 10 letras da coluna. A lista de valores aceitos continua a mesma. Se uma vista
-- feita à mão no banco usar a coluna, ela fica como está: não é motivo para parar a atualização.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'pacientes' AND column_name = 'sexo' AND data_type <> 'text') THEN
        ALTER TABLE public.pacientes ALTER COLUMN sexo TYPE TEXT;
    END IF;
EXCEPTION WHEN feature_not_supported THEN
    RAISE NOTICE 'pacientes.sexo continua com 10 letras: uma vista do banco usa a coluna.';
END;
$$;

CREATE OR REPLACE FUNCTION public.pacientes_conferir_mudanca()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rede UUID;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN NEW;
    END IF;

    -- Cadastro antigo sem unidade: o dono da plataforma põe na certa.
    IF OLD.clinica_id IS NULL AND public.is_super_admin() THEN
        RETURN NEW;
    END IF;

    IF NEW.clinica_id IS DISTINCT FROM OLD.clinica_id THEN
        SELECT c.rede_id INTO v_rede FROM public.clinicas c WHERE c.id = OLD.clinica_id;
        IF v_rede IS NULL
           OR NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.id = NEW.clinica_id AND c.rede_id = v_rede)
           OR NOT (public.user_is_clinic_admin(OLD.clinica_id) OR public.user_is_rede_admin(v_rede)) THEN
            RAISE EXCEPTION 'Só um administrador pode mudar o paciente de unidade, e só entre unidades da mesma clínica.'
                USING ERRCODE = '42501', HINT = 'transferencia_nao_permitida';
        END IF;
    END IF;

    -- Quem marca consulta altera o cadastro, mas não a ficha clínica.
    IF coalesce(NEW.ficha_medica, '{}'::jsonb) <> coalesce(OLD.ficha_medica, '{}'::jsonb)
       AND NOT public.user_tem_modulo(OLD.clinica_id, 'ficha_paciente') THEN
        RAISE EXCEPTION 'Seu acesso não permite mudar a ficha do paciente.'
            USING ERRCODE = '42501', HINT = 'sem_modulo';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.pacientes_conferir_mudanca() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_pacientes_conferir_mudanca ON public.pacientes;
CREATE TRIGGER trg_pacientes_conferir_mudanca
    BEFORE UPDATE OF clinica_id, ficha_medica ON public.pacientes
    FOR EACH ROW EXECUTE FUNCTION public.pacientes_conferir_mudanca();

-- Os computadores da unidade antiga precisam saber que o paciente saiu de lá.
-- Um segundo antes: quem entra nas duas unidades continua com o cadastro, que
-- tem carimbo mais novo.
CREATE OR REPLACE FUNCTION public.pacientes_avisar_troca_de_unidade()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF OLD.clinica_id IS NOT NULL AND NEW.clinica_id IS DISTINCT FROM OLD.clinica_id THEN
        INSERT INTO public.sync_exclusoes (tabela, linha_id, clinica_id, usuario_id, excluido_em)
        VALUES ('pacientes', OLD.id::text, OLD.clinica_id, auth.uid(),
                greatest(now() - interval '1 second', least(OLD.updated_at, now() - interval '1 millisecond')))
        ON CONFLICT (tabela, linha_id) DO UPDATE
            SET clinica_id = EXCLUDED.clinica_id, usuario_id = EXCLUDED.usuario_id, excluido_em = EXCLUDED.excluido_em;
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.pacientes_avisar_troca_de_unidade() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_pacientes_avisar_troca_de_unidade ON public.pacientes;
CREATE TRIGGER trg_pacientes_avisar_troca_de_unidade
    AFTER UPDATE OF clinica_id ON public.pacientes
    FOR EACH ROW EXECUTE FUNCTION public.pacientes_avisar_troca_de_unidade();

-- ---------------------------------------------------------------------
-- 11. Consulta só vai para quem trabalha na clínica ou na rede dela
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agendamentos_validar_profissional()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rede UUID;
BEGIN
    IF NEW.profissional_id IS NULL OR NEW.clinica_id IS NULL
       OR coalesce(auth.role(), '') <> 'authenticated' OR public.is_super_admin() THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.profissional_id IS NOT DISTINCT FROM OLD.profissional_id
           AND NEW.clinica_id IS NOT DISTINCT FROM OLD.clinica_id THEN
            RETURN NEW;
        END IF;
    ELSIF EXISTS (
        -- Reenvio do aplicativo: a consulta já existe com esta pessoa, que pode ter saído da equipe depois.
        SELECT 1 FROM public.agendamentos a
         WHERE a.id = NEW.id AND a.profissional_id = NEW.profissional_id AND a.clinica_id = NEW.clinica_id
    ) THEN
        RETURN NEW;
    END IF;

    SELECT c.rede_id INTO v_rede FROM public.clinicas c WHERE c.id = NEW.clinica_id;
    IF NOT EXISTS (
        SELECT 1
          FROM public.profissionais_clinicas pc
          JOIN public.clinicas c ON c.id = pc.clinica_id
         WHERE pc.profissional_id = NEW.profissional_id
           AND (pc.clinica_id = NEW.clinica_id OR (v_rede IS NOT NULL AND c.rede_id = v_rede))
    ) THEN
        RAISE EXCEPTION 'O profissional escolhido não trabalha nesta clínica.'
            USING ERRCODE = 'P0001', HINT = 'profissional_de_fora';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.agendamentos_validar_profissional() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_agendamentos_validar_profissional ON public.agendamentos;
CREATE TRIGGER trg_agendamentos_validar_profissional
    BEFORE INSERT OR UPDATE OF profissional_id, clinica_id ON public.agendamentos
    FOR EACH ROW EXECUTE FUNCTION public.agendamentos_validar_profissional();

-- ---------------------------------------------------------------------
-- 12. Débito, tratamento e pedido de prótese: a clínica é a do paciente ou
--     outra da mesma rede
--
-- Gatilho, e não policy: quem trabalha só na unidade antiga não vê mais o
-- cadastro do paciente que mudou de unidade, e o pedido dele precisa seguir
-- até a entrega onde nasceu.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.paciente_lancamento_validar_clinica()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clinica BIGINT;
BEGIN
    IF NEW.clinica_id IS NULL OR coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.clinica_id IS NOT DISTINCT FROM OLD.clinica_id
       AND NEW.paciente_id IS NOT DISTINCT FROM OLD.paciente_id THEN
        RETURN NEW;
    END IF;
    SELECT p.clinica_id INTO v_clinica FROM public.pacientes p WHERE p.id = NEW.paciente_id;
    -- Comparação em texto: no quadro de próteses clinica_id é texto.
    IF v_clinica IS NULL OR v_clinica::text = NEW.clinica_id::text OR EXISTS (
        SELECT 1 FROM public.clinicas a JOIN public.clinicas b ON b.rede_id = a.rede_id
         WHERE a.id = v_clinica AND b.id::text = NEW.clinica_id::text
    ) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION '%', CASE WHEN TG_TABLE_NAME = 'kanban_cartoes'
        THEN 'O paciente deste pedido é de outra clínica.'
        ELSE 'Este lançamento precisa ser da clínica do paciente.' END
        USING ERRCODE = '42501', HINT = 'clinica_do_paciente';
END;
$$;
REVOKE ALL ON FUNCTION public.paciente_lancamento_validar_clinica() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_paciente_lancamento_clinica ON public.paciente_debitos;
CREATE TRIGGER trg_paciente_lancamento_clinica
    BEFORE INSERT OR UPDATE OF clinica_id, paciente_id ON public.paciente_debitos
    FOR EACH ROW EXECUTE FUNCTION public.paciente_lancamento_validar_clinica();
DROP TRIGGER IF EXISTS trg_paciente_lancamento_clinica ON public.paciente_tratamentos;
CREATE TRIGGER trg_paciente_lancamento_clinica
    BEFORE INSERT OR UPDATE OF clinica_id, paciente_id ON public.paciente_tratamentos
    FOR EACH ROW EXECUTE FUNCTION public.paciente_lancamento_validar_clinica();
DROP TRIGGER IF EXISTS trg_paciente_lancamento_clinica ON public.kanban_cartoes;
CREATE TRIGGER trg_paciente_lancamento_clinica
    BEFORE INSERT OR UPDATE OF clinica_id, paciente_id ON public.kanban_cartoes
    FOR EACH ROW EXECUTE FUNCTION public.paciente_lancamento_validar_clinica();

-- ---------------------------------------------------------------------
-- 13. WhatsApp: quem gravou, e o registro de envio que não muda
-- ---------------------------------------------------------------------
ALTER TABLE public.whatsapp_mensagens ADD COLUMN IF NOT EXISTS criado_por UUID;
COMMENT ON COLUMN public.whatsapp_mensagens.criado_por IS
    'Conta que gravou a mensagem pela API. O banco preenche; o que vier da tela é ignorado.';

CREATE OR REPLACE FUNCTION public.whatsapp_carimbar_autor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- O serviço do WhatsApp grava com a chave do servidor e informa o autor.
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN NEW;
    END IF;
    -- Quem muda o texto ou o telefone responde pela mensagem.
    IF TG_OP = 'INSERT'
       OR NEW.texto IS DISTINCT FROM OLD.texto
       OR (to_jsonb(NEW) ->> 'telefone') IS DISTINCT FROM (to_jsonb(OLD) ->> 'telefone') THEN
        NEW.criado_por := auth.uid();
    ELSE
        NEW.criado_por := OLD.criado_por;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_carimbar_autor() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_whatsapp_carimbar_autor ON public.whatsapp_agendadas;
CREATE TRIGGER trg_whatsapp_carimbar_autor
    BEFORE INSERT OR UPDATE ON public.whatsapp_agendadas
    FOR EACH ROW EXECUTE FUNCTION public.whatsapp_carimbar_autor();
DROP TRIGGER IF EXISTS trg_whatsapp_carimbar_autor ON public.whatsapp_mensagens;
CREATE TRIGGER trg_whatsapp_carimbar_autor
    BEFORE INSERT OR UPDATE ON public.whatsapp_mensagens
    FOR EACH ROW EXECUTE FUNCTION public.whatsapp_carimbar_autor();

-- A chave do envio é o que impede o mesmo lembrete de sair duas vezes.
CREATE OR REPLACE FUNCTION public.whatsapp_envios_congelar()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF coalesce(auth.role(), '') = 'authenticated'
       AND (NEW.chave IS DISTINCT FROM OLD.chave OR NEW.clinica_id IS DISTINCT FROM OLD.clinica_id) THEN
        RAISE EXCEPTION 'O registro de um envio não muda de mensagem nem de clínica.'
            USING ERRCODE = '42501', HINT = 'envio_registrado';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_envios_congelar() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_whatsapp_envios_congelar ON public.whatsapp_envios;
CREATE TRIGGER trg_whatsapp_envios_congelar
    BEFORE UPDATE ON public.whatsapp_envios
    FOR EACH ROW EXECUTE FUNCTION public.whatsapp_envios_congelar();

-- ---------------------------------------------------------------------
-- 14. Auditoria
--
-- O que a tela manda leva autor e hora do banco e a marca origem = tela. O
-- que os gatilhos abaixo gravam não tem essa marca: é o registro do banco.
-- O aplicativo envia depois o que foi feito sem internet: criado_em é a hora
-- em que chegou, e a hora que o computador informou fica em detalhes.feito_em.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_log_carimbar()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_feito TIMESTAMPTZ := NEW.criado_em;
BEGIN
    -- Função e gatilho do banco rodam como o dono do schema e passam.
    IF current_user NOT IN ('authenticated', 'anon') THEN
        RETURN NEW;
    END IF;
    -- Número negativo é o que o aplicativo cria: fica, para o reenvio da mesma
    -- linha não virar outra. Os positivos são da sequência.
    IF NEW.id IS NULL OR NEW.id >= 0 THEN
        NEW.id := nextval(pg_get_serial_sequence('public.audit_log', 'id'));
    END IF;
    NEW.user_id := auth.uid();
    NEW.criado_em := now();
    NEW.profissional_nome := coalesce((SELECT p.nome FROM public.profissionais p WHERE p.user_id = auth.uid()), 'Sem perfil');
    NEW.detalhes := CASE WHEN jsonb_typeof(NEW.detalhes) = 'object' THEN NEW.detalhes - 'feito_em'
                         WHEN NEW.detalhes IS NULL THEN '{}'::jsonb
                         ELSE jsonb_build_object('valor', NEW.detalhes) END
        || jsonb_build_object('origem', 'tela')
        || CASE WHEN v_feito < now() - interval '1 minute' THEN jsonb_build_object('feito_em', v_feito) ELSE '{}'::jsonb END;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.audit_log_carimbar() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_audit_log_carimbar ON public.audit_log;
CREATE TRIGGER trg_audit_log_carimbar
    BEFORE INSERT ON public.audit_log
    FOR EACH ROW EXECUTE FUNCTION public.audit_log_carimbar();

CREATE OR REPLACE FUNCTION public.auditoria_registrar(p_acao TEXT, p_entidade TEXT, p_id TEXT, p_detalhes JSONB)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    INSERT INTO public.audit_log (user_id, profissional_nome, acao, entidade, entidade_id, detalhes)
    VALUES (
        auth.uid(),
        coalesce((SELECT p.nome FROM public.profissionais p WHERE p.user_id = auth.uid()),
                 CASE WHEN auth.uid() IS NULL THEN 'Sistema (automático)' ELSE 'Sem perfil' END),
        p_acao, p_entidade, p_id, p_detalhes
    );
$$;
REVOKE ALL ON FUNCTION public.auditoria_registrar(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- Só o que explica a mudança de acesso: nada de documento, endereço ou ficha.
CREATE OR REPLACE FUNCTION public.auditar_acesso()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_velho JSONB := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
    v_novo JSONB := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
    v_linha JSONB := coalesce(v_novo, v_velho);
    v_campos TEXT[];
    v_antes JSONB;
    v_depois JSONB;
BEGIN
    v_campos := CASE TG_TABLE_NAME
        WHEN 'profissionais_clinicas' THEN ARRAY['profissional_id', 'clinica_id', 'convidado']
        WHEN 'profissionais' THEN ARRAY['nivel_acesso', 'ativo', 'is_super_admin']
        WHEN 'pacientes' THEN ARRAY['clinica_id']
    END;
    SELECT jsonb_object_agg(c, v_velho -> c), jsonb_object_agg(c, v_novo -> c) INTO v_antes, v_depois FROM unnest(v_campos) AS c;
    IF TG_OP = 'UPDATE' AND v_antes = v_depois THEN
        RETURN NULL;
    END IF;
    PERFORM public.auditoria_registrar(
        lower(TG_OP), TG_TABLE_NAME, v_linha ->> 'id',
        jsonb_strip_nulls(jsonb_build_object(
            'antes', CASE WHEN TG_OP <> 'INSERT' THEN v_antes END,
            'depois', CASE WHEN TG_OP <> 'DELETE' THEN v_depois END
        ))
    );
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.auditar_acesso() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_auditar_acesso ON public.profissionais_clinicas;
CREATE TRIGGER trg_auditar_acesso
    AFTER INSERT OR UPDATE OR DELETE ON public.profissionais_clinicas
    FOR EACH ROW EXECUTE FUNCTION public.auditar_acesso();
DROP TRIGGER IF EXISTS trg_auditar_acesso ON public.profissionais;
CREATE TRIGGER trg_auditar_acesso
    AFTER UPDATE OF nivel_acesso, ativo, is_super_admin OR DELETE ON public.profissionais
    FOR EACH ROW EXECUTE FUNCTION public.auditar_acesso();
DROP TRIGGER IF EXISTS trg_auditar_acesso ON public.pacientes;
CREATE TRIGGER trg_auditar_acesso
    AFTER UPDATE OF clinica_id ON public.pacientes
    FOR EACH ROW EXECUTE FUNCTION public.auditar_acesso();

-- Permissões: a tela grava os onze módulos de uma vez. Uma linha por pessoa
-- e clínica, com o que ligou e o que desligou.
CREATE OR REPLACE FUNCTION public.auditar_permissoes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public.auditoria_registrar('insert', 'permissoes_modulos', d.profissional_id::text,
                    jsonb_build_object('clinica_id', d.clinica_id, 'ligou', jsonb_agg(d.modulo ORDER BY d.modulo)))
           FROM depois d WHERE d.pode_acessar GROUP BY d.profissional_id, d.clinica_id;
    ELSIF TG_OP = 'UPDATE' THEN
        PERFORM public.auditoria_registrar('update', 'permissoes_modulos', d.profissional_id::text,
                    jsonb_build_object('clinica_id', d.clinica_id,
                        'ligou', coalesce(jsonb_agg(d.modulo ORDER BY d.modulo) FILTER (WHERE d.pode_acessar), '[]'::jsonb),
                        'desligou', coalesce(jsonb_agg(d.modulo ORDER BY d.modulo) FILTER (WHERE NOT coalesce(d.pode_acessar, false)), '[]'::jsonb)))
           FROM antes a JOIN depois d ON d.id = a.id
          WHERE coalesce(a.pode_acessar, false) <> coalesce(d.pode_acessar, false)
          GROUP BY d.profissional_id, d.clinica_id;
    ELSE
        PERFORM public.auditoria_registrar('delete', 'permissoes_modulos', a.profissional_id::text,
                    jsonb_build_object('clinica_id', a.clinica_id, 'desligou', jsonb_agg(a.modulo ORDER BY a.modulo)))
           FROM antes a WHERE a.pode_acessar GROUP BY a.profissional_id, a.clinica_id;
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.auditar_permissoes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_auditar_permissoes_insert ON public.permissoes_modulos;
CREATE TRIGGER trg_auditar_permissoes_insert
    AFTER INSERT ON public.permissoes_modulos REFERENCING NEW TABLE AS depois
    FOR EACH STATEMENT EXECUTE FUNCTION public.auditar_permissoes();
DROP TRIGGER IF EXISTS trg_auditar_permissoes_update ON public.permissoes_modulos;
CREATE TRIGGER trg_auditar_permissoes_update
    AFTER UPDATE ON public.permissoes_modulos REFERENCING OLD TABLE AS antes NEW TABLE AS depois
    FOR EACH STATEMENT EXECUTE FUNCTION public.auditar_permissoes();
DROP TRIGGER IF EXISTS trg_auditar_permissoes_delete ON public.permissoes_modulos;
CREATE TRIGGER trg_auditar_permissoes_delete
    AFTER DELETE ON public.permissoes_modulos REFERENCING OLD TABLE AS antes
    FOR EACH STATEMENT EXECUTE FUNCTION public.auditar_permissoes();

-- ---------------------------------------------------------------------
-- 15. Policies por módulo
--
-- Quem pode, por tabela e operação: 'membro' é qualquer pessoa da clínica;
-- 'admin' é administrador da clínica; os outros são módulos (basta um) e o
-- administrador sempre passa; '-' é ninguém pela API.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.regra(p_quem TEXT, p_coluna TEXT)
RETURNS TEXT
LANGUAGE sql
AS $$
    SELECT CASE p_quem
        WHEN 'membro' THEN format('%s = ANY (ARRAY(SELECT public.clinicas_da_pessoa()))', p_coluna)
        WHEN 'admin' THEN format('public.user_is_clinic_admin(%s)', p_coluna)
        ELSE format('%s = ANY (ARRAY(SELECT public.clinicas_com_modulo(%L::text[])))', p_coluna, '{' || replace(p_quem, ' ', '') || '}')
    END;
$$;

-- Policy a mais soma acesso. As destas tabelas em versões anteriores do projeto tinham outros nomes e valiam para
-- qualquer pessoa da clínica: se alguma sobrou no banco, sai aqui.
DO $$
DECLARE
    v_p RECORD;
BEGIN
    FOR v_p IN
        SELECT tablename, policyname FROM pg_policies
         WHERE schemaname = 'public'
           AND (policyname = tablename || '_all'
                OR policyname IN ('pac_trat_all', 'pac_anam_all', 'pac_doc_all', 'pac_evo_all', 'prontuarios_clinica', 'kanban_colunas_escrita',
                                  'profissionais_update_self', 'profissionais_update_admin', 'profissionais_delete_admin',
                                  'clinicas_insert_rede', 'clinicas_select_rede', 'notificacoes_insert_propria', 'notificacoes_delete_propria',
                                  'permissoes_select', 'permissoes_insert', 'permissoes_update', 'permissoes_delete',
                                  'audit_log_select_super_admin', 'audit_log_insert_authenticated', 'servicos_super_admin', 'tipos_procedimentos_super_admin',
                                  'backups_select_super_admin', 'backups_delete_super_admin', 'Membros da clínica podem ler/escrever configurações'))
    LOOP
        EXECUTE format('DROP POLICY %I ON public.%I', v_p.policyname, v_p.tablename);
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.criar_policies(p_tabela TEXT, p_ler TEXT, p_incluir TEXT, p_alterar TEXT, p_apagar TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p_tabela || '_select', p_tabela);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p_tabela || '_insert', p_tabela);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p_tabela || '_update', p_tabela);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p_tabela || '_delete', p_tabela);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (%s)', p_tabela || '_select', p_tabela, p_ler);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (%s)', p_tabela || '_insert', p_tabela, p_incluir);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', p_tabela || '_update', p_tabela, p_alterar, p_alterar);
    IF p_apagar IS NOT NULL THEN
        EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (%s)', p_tabela || '_delete', p_tabela, p_apagar);
    END IF;
END;
$$;

DO $$
DECLARE
    t RECORD;
BEGIN
    -- Tabelas com a clínica na própria linha.
    FOR t IN SELECT * FROM (VALUES
        ('pacientes',          'membro', 'ficha_paciente,agenda,orcamentos,controle_protese', 'ficha_paciente,agenda', 'admin'),
        ('agendamentos',       'membro', 'agenda,ficha_paciente', 'agenda,ficha_paciente,financeiro,inteligencia', 'agenda'),
        ('despesas',           'financeiro,inteligencia', 'financeiro', 'financeiro', 'financeiro'),
        ('centros_custo',      'membro', 'financeiro,configuracoes', 'financeiro,configuracoes', 'financeiro,configuracoes'),
        ('orcamentos',         'orcamentos,ficha_paciente,inteligencia,financeiro,agenda', 'orcamentos,ficha_paciente', 'orcamentos,ficha_paciente', 'orcamentos'),
        ('orcamento_itens',    'orcamentos,ficha_paciente,inteligencia,financeiro', 'orcamentos,ficha_paciente', 'orcamentos,ficha_paciente', 'orcamentos,ficha_paciente'),
        ('orcamento_contatos', 'orcamentos,ficha_paciente,inteligencia,financeiro', 'orcamentos,ficha_paciente', 'orcamentos,ficha_paciente', 'orcamentos'),
        ('tratamentos_base',   'membro', 'configuracoes', 'configuracoes', 'configuracoes'),
        ('planos',             'membro', 'configuracoes', 'configuracoes', 'configuracoes'),
        ('planos_tratamentos', 'membro', 'configuracoes', 'configuracoes', 'configuracoes'),
        ('especialidades',     'membro', 'configuracoes', 'configuracoes', 'configuracoes'),
        ('lembretes_agenda',   'membro', 'agenda,ficha_paciente', 'agenda,ficha_paciente', 'agenda,ficha_paciente'),
        ('whatsapp_agendadas', 'ficha_paciente,agenda', 'ficha_paciente,agenda', 'ficha_paciente,agenda', 'ficha_paciente'),
        ('whatsapp_mensagens', 'ficha_paciente,agenda', 'ficha_paciente,agenda', 'ficha_paciente,agenda', 'ficha_paciente'),
        ('whatsapp_envios',    'ficha_paciente,agenda', 'ficha_paciente,agenda', 'ficha_paciente,agenda', '-')
    ) AS x(tabela, ler, incluir, alterar, apagar) LOOP
        PERFORM pg_temp.criar_policies(t.tabela,
            pg_temp.regra(t.ler, 'clinica_id'), pg_temp.regra(t.incluir, 'clinica_id'),
            pg_temp.regra(t.alterar, 'clinica_id'),
            CASE WHEN t.apagar <> '-' THEN pg_temp.regra(t.apagar, 'clinica_id') END);
    END LOOP;

    -- Tabelas do paciente: vale a clínica do paciente.
    FOR t IN SELECT * FROM (VALUES
        ('paciente_evolucoes',   'ficha_paciente', 'ficha_paciente', 'ficha_paciente', 'ficha_paciente'),
        ('paciente_anamneses',   'ficha_paciente', 'ficha_paciente', 'ficha_paciente', 'ficha_paciente'),
        ('paciente_documentos',  'ficha_paciente', 'ficha_paciente', 'ficha_paciente', 'ficha_paciente'),
        ('anamnese_links',       'ficha_paciente', 'ficha_paciente', 'ficha_paciente', 'ficha_paciente'),
        ('anamneses',            'ficha_paciente', 'ficha_paciente', 'ficha_paciente', 'admin'),
        ('anexos',               'ficha_paciente', 'ficha_paciente', 'ficha_paciente', 'admin'),
        ('prontuarios',          'ficha_paciente', 'ficha_paciente', 'ficha_paciente', 'admin'),
        ('paciente_tratamentos', 'ficha_paciente,orcamentos,agenda,inteligencia,financeiro', 'ficha_paciente,orcamentos', 'ficha_paciente,orcamentos', 'ficha_paciente'),
        ('paciente_debitos',     'ficha_paciente,financeiro,orcamentos,inteligencia,agenda', 'ficha_paciente,financeiro,orcamentos', 'ficha_paciente,financeiro,orcamentos', 'admin')
    ) AS x(tabela, ler, incluir, alterar, apagar) LOOP
        PERFORM pg_temp.criar_policies(t.tabela,
            format('EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = %I.paciente_id AND %s)', t.tabela, pg_temp.regra(t.ler, 'p.clinica_id')),
            format('EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = %I.paciente_id AND %s)', t.tabela, pg_temp.regra(t.incluir, 'p.clinica_id')),
            format('EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = %I.paciente_id AND %s)', t.tabela, pg_temp.regra(t.alterar, 'p.clinica_id')),
            format('EXISTS (SELECT 1 FROM public.pacientes p WHERE p.id = %I.paciente_id AND %s)', t.tabela, pg_temp.regra(t.apagar, 'p.clinica_id')));
    END LOOP;
END;
$$;

-- Paciente sem unidade (cadastro antigo) aparece só para o dono da plataforma, que é quem pode pôr na certa.
DROP POLICY IF EXISTS pacientes_select ON public.pacientes;
CREATE POLICY pacientes_select ON public.pacientes FOR SELECT TO authenticated USING (
    clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa()))
    OR (clinica_id IS NULL AND (SELECT public.is_super_admin()))
);
DROP POLICY IF EXISTS pacientes_update ON public.pacientes;
CREATE POLICY pacientes_update ON public.pacientes FOR UPDATE TO authenticated
    USING (
        clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['ficha_paciente', 'agenda'])))
        OR (clinica_id IS NULL AND (SELECT public.is_super_admin()))
    )
    WITH CHECK (
        clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['ficha_paciente', 'agenda'])))
        OR (clinica_id IS NULL AND (SELECT public.is_super_admin()))
    );

-- O caixa de uma unidade mostra o que ela recebeu, mesmo que o paciente
-- seja cadastrado (ou tenha ido) em outra unidade da rede.
DROP POLICY IF EXISTS paciente_debitos_select ON public.paciente_debitos;
CREATE POLICY paciente_debitos_select ON public.paciente_debitos FOR SELECT TO authenticated USING (
    clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'inteligencia'])))
    OR EXISTS (
        SELECT 1 FROM public.pacientes p
         WHERE p.id = paciente_debitos.paciente_id
           AND p.clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['ficha_paciente', 'financeiro', 'orcamentos', 'inteligencia', 'agenda'])))
    )
);

-- E quem cuida do dinheiro da unidade recebe o que ela cobrou, pelo mesmo motivo.
DROP POLICY IF EXISTS paciente_debitos_insert ON public.paciente_debitos;
CREATE POLICY paciente_debitos_insert ON public.paciente_debitos FOR INSERT TO authenticated WITH CHECK (
    clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro'])))
    OR EXISTS (
        SELECT 1 FROM public.pacientes p
         WHERE p.id = paciente_debitos.paciente_id
           AND p.clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['ficha_paciente', 'financeiro', 'orcamentos'])))
    )
);
DROP POLICY IF EXISTS paciente_debitos_update ON public.paciente_debitos;
CREATE POLICY paciente_debitos_update ON public.paciente_debitos FOR UPDATE TO authenticated
    USING (
        clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro'])))
        OR EXISTS (
            SELECT 1 FROM public.pacientes p
             WHERE p.id = paciente_debitos.paciente_id
               AND p.clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['ficha_paciente', 'financeiro', 'orcamentos'])))
        )
    )
    WITH CHECK (
        clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro'])))
        OR EXISTS (
            SELECT 1 FROM public.pacientes p
             WHERE p.id = paciente_debitos.paciente_id
               AND p.clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['ficha_paciente', 'financeiro', 'orcamentos'])))
        )
    );

-- Comissão: cada um vê a sua; o conjunto é de quem cuida do dinheiro.
DROP POLICY IF EXISTS comissoes_regras_select ON public.comissoes_regras;
CREATE POLICY comissoes_regras_select ON public.comissoes_regras FOR SELECT TO authenticated USING (
    clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'inteligencia'])))
    OR (profissional_id = (SELECT public.meu_profissional_id()) AND clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa())))
);
DROP POLICY IF EXISTS comissoes_lancamentos_select ON public.comissoes_lancamentos;
CREATE POLICY comissoes_lancamentos_select ON public.comissoes_lancamentos FOR SELECT TO authenticated USING (
    clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'inteligencia'])))
    OR (profissional_id = (SELECT public.meu_profissional_id()) AND clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa())))
);
DROP POLICY IF EXISTS comissoes_lancamentos_insert ON public.comissoes_lancamentos;
CREATE POLICY comissoes_lancamentos_insert ON public.comissoes_lancamentos FOR INSERT TO authenticated
    WITH CHECK (public.user_is_clinic_admin(clinica_id));

-- Horário de atendimento: Configurações ou a própria pessoa.
SELECT pg_temp.criar_policies('profissionais_horarios', r.membro, r.gravar, r.gravar, r.gravar)
  FROM (SELECT pg_temp.regra('membro', 'clinica_id') AS membro,
               format('%s OR (profissional_id = (SELECT public.meu_profissional_id()) AND %s)',
                      pg_temp.regra('configuracoes', 'clinica_id'), pg_temp.regra('membro', 'clinica_id')) AS gravar) r;

-- Tarefa: a equipe toda usa; apaga quem cuida da agenda ou o responsável.
SELECT pg_temp.criar_policies('tarefas', r.membro, r.membro, r.membro,
        format('%s OR (responsavel_id = (SELECT public.meu_profissional_id()) AND %s)', pg_temp.regra('agenda', 'clinica_id'), r.membro))
  FROM (SELECT pg_temp.regra('membro', 'clinica_id') AS membro) r;

-- Quadro de próteses (clinica_id é texto nessas duas tabelas).
SELECT pg_temp.criar_policies('kanban_colunas',
        'clinica_id IS NULL OR clinica_id = ANY (ARRAY(SELECT c::text FROM public.clinicas_da_pessoa() AS c))', r.gravar, r.gravar, r.gravar)
  FROM (SELECT 'clinica_id = ANY (ARRAY(SELECT c::text FROM public.clinicas_com_modulo(ARRAY[''controle_protese'']) AS c))' AS gravar) r;

-- O pedido também nasce na lista de Pacientes; mover e apagar são do quadro.
-- Cartão antigo sem clínica vale pela clínica do paciente, e ao ser gravado de
-- novo passa a ter a dele. Que o paciente é da mesma rede, quem confere é o
-- gatilho da seção 12.
SELECT pg_temp.criar_policies('kanban_cartoes',
        format('clinica_id = ANY (ARRAY(SELECT c::text FROM public.clinicas_da_pessoa() AS c)) OR EXISTS (SELECT 1 FROM public.pacientes pa WHERE pa.id = kanban_cartoes.paciente_id AND %s)',
               pg_temp.regra('membro', 'pa.clinica_id')),
        'clinica_id = ANY (ARRAY(SELECT c::text FROM public.clinicas_com_modulo(ARRAY[''controle_protese'', ''ficha_paciente'']) AS c))',
        r.no_quadro, r.no_quadro)
  FROM (SELECT format('clinica_id = ANY (ARRAY(SELECT c::text FROM public.clinicas_com_modulo(ARRAY[''controle_protese'']) AS c)) OR (clinica_id IS NULL AND EXISTS (SELECT 1 FROM public.pacientes pa WHERE pa.id = kanban_cartoes.paciente_id AND %s))',
                      pg_temp.regra('controle_protese', 'pa.clinica_id')) AS no_quadro) r;
DROP POLICY IF EXISTS kanban_cartoes_update ON public.kanban_cartoes;
CREATE POLICY kanban_cartoes_update ON public.kanban_cartoes FOR UPDATE TO authenticated
    USING (
        clinica_id = ANY (ARRAY(SELECT c::text FROM public.clinicas_com_modulo(ARRAY['controle_protese']) AS c))
        OR (clinica_id IS NULL AND EXISTS (
            SELECT 1 FROM public.pacientes pa
             WHERE pa.id = kanban_cartoes.paciente_id
               AND pa.clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['controle_protese'])))))
    )
    WITH CHECK (clinica_id = ANY (ARRAY(SELECT c::text FROM public.clinicas_com_modulo(ARRAY['controle_protese']) AS c)));

-- lancamentos_meta (taxas de recebimento de versões antigas) é a única chave
-- que não administrador grava, e só com um módulo que recebe dinheiro.
DROP POLICY IF EXISTS configuracoes_clinica_select ON public.configuracoes_clinica;
CREATE POLICY configuracoes_clinica_select ON public.configuracoes_clinica FOR SELECT TO authenticated
    USING (clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa())));
DROP POLICY IF EXISTS configuracoes_clinica_insert ON public.configuracoes_clinica;
CREATE POLICY configuracoes_clinica_insert ON public.configuracoes_clinica FOR INSERT TO authenticated WITH CHECK (
    public.user_is_clinic_admin(clinica_id)
    OR (chave = 'lancamentos_meta' AND clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'ficha_paciente', 'agenda', 'inteligencia']))))
);
DROP POLICY IF EXISTS configuracoes_clinica_update ON public.configuracoes_clinica;
CREATE POLICY configuracoes_clinica_update ON public.configuracoes_clinica FOR UPDATE TO authenticated
    USING (
        public.user_is_clinic_admin(clinica_id)
        OR (chave = 'lancamentos_meta' AND clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'ficha_paciente', 'agenda', 'inteligencia']))))
    )
    WITH CHECK (
        public.user_is_clinic_admin(clinica_id)
        OR (chave = 'lancamentos_meta' AND clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'ficha_paciente', 'agenda', 'inteligencia']))))
    );

-- Leituras que não mudam de regra, só deixam de perguntar linha a linha: a agenda do mês traz centenas de linhas,
-- e a conta de mensagens não lidas passa pela conversa inteira.
DO $$
DECLARE
    v_tabela TEXT;
    v_p RECORD;
BEGIN
    FOREACH v_tabela IN ARRAY ARRAY['google_eventos', 'google_fila', 'chamadas', 'chamadas_senhas', 'metas_vendas', 'profissionais_clinicas',
                                    'suporte_conversas', 'suporte_mensagens'] LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_tabela || '_select', v_tabela);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (%s)', v_tabela || '_select', v_tabela, pg_temp.regra('membro', 'clinica_id'));
    END LOOP;
    -- Registros que só o dono da plataforma lê.
    FOR v_p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND cmd = 'SELECT' AND qual IN ('is_super_admin()', 'public.is_super_admin()') LOOP
        EXECUTE format('ALTER POLICY %I ON public.%I USING ((SELECT public.is_super_admin()))', v_p.policyname, v_p.tablename);
    END LOOP;
END;
$$;
DROP POLICY IF EXISTS conversa_canais_select ON public.conversa_canais;
CREATE POLICY conversa_canais_select ON public.conversa_canais FOR SELECT TO authenticated
    USING (clinica_id = ANY (ARRAY(SELECT public.clinicas_com_vinculo())));
DROP POLICY IF EXISTS conversa_mensagens_select ON public.conversa_mensagens;
CREATE POLICY conversa_mensagens_select ON public.conversa_mensagens FOR SELECT TO authenticated
    USING (clinica_id = ANY (ARRAY(SELECT public.clinicas_com_vinculo())));
DROP POLICY IF EXISTS conversa_leituras_select ON public.conversa_leituras;
CREATE POLICY conversa_leituras_select ON public.conversa_leituras FOR SELECT TO authenticated
    USING (profissional_id = (SELECT public.meu_profissional_id()) AND clinica_id = ANY (ARRAY(SELECT public.clinicas_com_vinculo())));
DROP POLICY IF EXISTS redes_select ON public.redes;
CREATE POLICY redes_select ON public.redes FOR SELECT TO authenticated USING (
    (SELECT public.is_super_admin())
    OR id IN (SELECT c.rede_id FROM public.clinicas c WHERE c.id = ANY (ARRAY(SELECT public.clinicas_da_pessoa())))
);
DROP POLICY IF EXISTS profissional_especialidade_select ON public.profissional_especialidade;
CREATE POLICY profissional_especialidade_select ON public.profissional_especialidade FOR SELECT TO authenticated USING (
    (SELECT public.is_super_admin())
    OR profissional_id = (SELECT public.meu_profissional_id())
    OR profissional_id = ANY (ARRAY(SELECT public.equipe_da_pessoa()))
);
-- Sem módulo na lista, clinicas_com_modulo devolve só as que a pessoa administra.
DROP POLICY IF EXISTS convites_equipe_select ON public.convites_equipe;
CREATE POLICY convites_equipe_select ON public.convites_equipe FOR SELECT TO authenticated USING (
    (SELECT public.is_super_admin())
    OR convidado_user_id = (SELECT auth.uid())
    OR lower(convidado_email) = (SELECT lower(coalesce(auth.jwt() ->> 'email', '')))
    OR clinica_ids && ARRAY(SELECT public.clinicas_com_modulo(ARRAY[]::TEXT[]))
    OR rede_id = ANY (ARRAY(SELECT public.redes_da_pessoa()))
);
DROP POLICY IF EXISTS permissoes_modulos_select ON public.permissoes_modulos;
CREATE POLICY permissoes_modulos_select ON public.permissoes_modulos FOR SELECT TO authenticated
    USING (clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa())) OR profissional_id = (SELECT public.meu_profissional_id()));
DROP POLICY IF EXISTS google_bloqueios_select ON public.google_bloqueios;
CREATE POLICY google_bloqueios_select ON public.google_bloqueios FOR SELECT TO authenticated
    USING (profissional_id = ANY (ARRAY(SELECT public.equipe_da_pessoa())));

-- A mesma conta de antes, perguntando quem é a pessoa uma vez só: o menu a pede a cada minuto.
CREATE OR REPLACE FUNCTION public.conversas_nao_lidas(p_clinica BIGINT)
RETURNS TABLE (canal_id UUID, nao_lidas INTEGER)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    SELECT c.id,
           (SELECT count(*)::int
              FROM public.conversa_mensagens m
             WHERE m.canal_id = c.id
               AND m.created_at > coalesce(l.lido_ate, '-infinity'::timestamptz)
               AND m.autor_id IS DISTINCT FROM (SELECT public.meu_profissional_id()))
      FROM public.conversa_canais c
      LEFT JOIN public.conversa_leituras l
        ON l.canal_id = c.id AND l.profissional_id = (SELECT public.meu_profissional_id())
     WHERE c.clinica_id = p_clinica AND NOT c.arquivado;
$$;
REVOKE ALL ON FUNCTION public.conversas_nao_lidas(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conversas_nao_lidas(BIGINT) TO authenticated;

-- Exclusões que os aplicativos buscam: tabela que só cresce.
DROP POLICY IF EXISTS sync_exclusoes_select ON public.sync_exclusoes;
CREATE POLICY sync_exclusoes_select ON public.sync_exclusoes FOR SELECT TO authenticated
    USING (clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa())) OR (clinica_id IS NULL AND usuario_id = auth.uid()));

DROP FUNCTION pg_temp.criar_policies(TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION pg_temp.regra(TEXT, TEXT);

-- ---------------------------------------------------------------------
-- 16. O que vale para toda tabela que a equipe grava
--
-- Os gatilhos abaixo são criados pelo catálogo, em todas de uma vez. Tabela
-- nova precisa criar os seus: scripts/testar-rls.mjs reprova a que ficar sem.
-- ---------------------------------------------------------------------

-- O registro fica na rede em que nasceu, também para quem trabalha em clínicas
-- de redes diferentes. Mudar de unidade dentro da rede continua valendo. O
-- argumento é a coluna que diz de quem é a linha: a clínica ou, nas tabelas que
-- não têm clínica, o paciente.
-- (pacientes tem a regra própria, em pacientes_conferir_mudanca.)
CREATE OR REPLACE FUNCTION public.registro_fica_na_rede()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_antes JSONB := to_jsonb(OLD);
    v_depois JSONB := to_jsonb(NEW);
    v_de TEXT := v_antes ->> 'clinica_id';
    v_para TEXT := v_depois ->> 'clinica_id';
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' OR public.is_super_admin() THEN
        RETURN NEW;
    END IF;
    IF TG_ARGV[0] = 'paciente_id' THEN
        SELECT p.clinica_id::text INTO v_para FROM public.pacientes p WHERE p.id = (v_depois ->> 'paciente_id')::uuid;
    END IF;
    -- Linha antiga sem clínica é da clínica do paciente dela.
    IF v_de IS NULL AND v_antes ->> 'paciente_id' IS NOT NULL THEN
        SELECT p.clinica_id::text INTO v_de FROM public.pacientes p WHERE p.id = (v_antes ->> 'paciente_id')::uuid;
    END IF;
    -- Sem dono, ou de unidade que está sendo excluída agora: quem decide é a policy.
    IF v_de IS NULL OR NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.id::text = v_de) THEN
        RETURN NEW;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.clinicas a JOIN public.clinicas b ON b.id = a.id OR b.rede_id = a.rede_id
         WHERE a.id::text = v_de AND b.id::text = v_para
    ) THEN
        RAISE EXCEPTION 'Este registro só pode mudar para outra unidade da mesma clínica.'
            USING ERRCODE = '42501', HINT = 'outra_rede';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.registro_fica_na_rede() FROM PUBLIC, anon, authenticated;

-- A numeração é uma só para todas as clínicas, e quem numera é o banco. Número
-- mandado de fora que ainda não saiu da sequência vira o próximo dela, e o
-- número de um registro não muda depois.
CREATE OR REPLACE FUNCTION public.numero_da_sequencia()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sequencia REGCLASS;
    v_existe BOOLEAN;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        NEW.id := OLD.id;
        RETURN NEW;
    END IF;
    -- Negativo é do aplicativo de computador: fica, para o reenvio da mesma linha não virar outra.
    IF NEW.id IS NULL OR NEW.id > 0 THEN
        v_sequencia := pg_get_serial_sequence(format('%I.%I', TG_TABLE_SCHEMA, TG_TABLE_NAME), 'id')::regclass;
        IF NEW.id IS NULL THEN
            NEW.id := nextval(v_sequencia);
        ELSIF NEW.id > coalesce(pg_sequence_last_value(v_sequencia), 0) THEN
            -- "Incluir ou atualizar" de linha que já existe continua achando a linha.
            EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE id = $1)', TG_TABLE_SCHEMA, TG_TABLE_NAME) INTO v_existe USING NEW.id;
            IF NOT v_existe THEN
                NEW.id := nextval(v_sequencia);
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.numero_da_sequencia() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    t RECORD;
    v_coluna TEXT;
BEGIN
    FOR t IN
        SELECT c.relname::text AS nome,
               EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'clinica_id' AND NOT a.attisdropped) AS tem_clinica,
               EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'paciente_id' AND NOT a.attisdropped) AS tem_paciente,
               EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'id' AND a.atttypid IN ('int4'::regtype, 'int8'::regtype))
                   AND pg_get_serial_sequence(format('public.%I', c.relname), 'id') IS NOT NULL AS numerada,
               EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.cmd IN ('UPDATE', 'ALL')) AS altera,
               EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.cmd IN ('INSERT', 'ALL')) AS inclui
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r'
    LOOP
        IF t.altera AND t.nome <> 'pacientes' AND (t.tem_clinica OR t.tem_paciente) THEN
            v_coluna := CASE WHEN t.tem_clinica THEN 'clinica_id' ELSE 'paciente_id' END;
            EXECUTE format('DROP TRIGGER IF EXISTS trg_registro_fica_na_rede ON public.%I', t.nome);
            EXECUTE format('CREATE TRIGGER trg_registro_fica_na_rede BEFORE UPDATE OF %2$I ON public.%1$I
                            FOR EACH ROW WHEN (NEW.%2$I IS DISTINCT FROM OLD.%2$I)
                            EXECUTE FUNCTION public.registro_fica_na_rede(%2$L)', t.nome, v_coluna);
        END IF;
        IF t.inclui AND t.numerada THEN
            EXECUTE format('DROP TRIGGER IF EXISTS trg_numero_da_sequencia ON public.%I', t.nome);
            EXECUTE format('CREATE TRIGGER trg_numero_da_sequencia BEFORE INSERT OR UPDATE OF id ON public.%I
                            FOR EACH ROW EXECUTE FUNCTION public.numero_da_sequencia()', t.nome);
        END IF;
    END LOOP;
END;
$$;

-- Modo de consulta (redefine a de 20261124): o aviso de assinatura suspensa é
-- da clínica em que a pessoa entra. Para as outras vale a recusa de sempre, a da
-- policy, igual para clínica em dia e suspensa. Excluir o que é da própria
-- clínica também não esbarra na assinatura de outra que apontava para ele.
CREATE OR REPLACE FUNCTION public.assinatura_barrar_escrita()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_linhas JSONB[];
    v_linha JSONB;
    v_txt TEXT;
    v_clinica BIGINT;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' THEN
        RETURN coalesce(NEW, OLD);
    END IF;

    v_linhas := CASE TG_OP
        WHEN 'INSERT' THEN ARRAY[to_jsonb(NEW)]
        WHEN 'DELETE' THEN ARRAY[to_jsonb(OLD)]
        ELSE ARRAY[to_jsonb(OLD), to_jsonb(NEW)]
    END;

    FOREACH v_linha IN ARRAY v_linhas LOOP
        v_clinica := NULL;
        IF TG_ARGV[0] = 'paciente' THEN
            v_txt := v_linha ->> 'paciente_id';
            IF v_txt ~ '^[0-9a-fA-F-]{32,36}$' THEN
                SELECT p.clinica_id INTO v_clinica FROM public.pacientes p WHERE p.id = v_txt::uuid;
            END IF;
        ELSE
            v_txt := v_linha ->> 'clinica_id';
            IF v_txt ~ '^[0-9]{1,18}$' THEN
                v_clinica := v_txt::bigint;
            END IF;
        END IF;

        IF v_clinica IS NOT NULL AND NOT public.clinica_aceita_escrita(v_clinica) AND public.user_has_clinic_access(v_clinica) THEN
            RAISE EXCEPTION 'Assinatura suspensa: o sistema está em modo de consulta. Os dados continuam disponíveis para leitura; para voltar a gravar, regularize o pagamento em Assinatura.'
                USING ERRCODE = 'PT402', HINT = 'assinatura_bloqueada';
        END IF;
    END LOOP;

    RETURN coalesce(NEW, OLD);
END;
$$;

-- ---------------------------------------------------------------------
-- 17. Arquivos no Storage
--
-- Documento e foto de HOF seguem a ficha; a foto de perfil do paciente
-- aparece para a equipe. Apagar arquivo é só pela rota do servidor, que
-- confere a permissão e acerta a cota.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.storage_caminho_permitido(p_nome TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_pasta TEXT := split_part(coalesce(p_nome, ''), '/', 1);
    v_dono TEXT := split_part(coalesce(p_nome, ''), '/', 2);
    v_clinica BIGINT;
BEGIN
    IF v_pasta = 'pacientes' AND v_dono ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN
        SELECT pa.clinica_id INTO v_clinica FROM public.pacientes pa WHERE pa.id = v_dono::uuid;
        IF v_clinica IS NULL THEN
            RETURN public.is_super_admin();
        END IF;
        IF split_part(p_nome, '/', 3) = 'avatar.jpg' THEN
            RETURN public.user_has_clinic_access(v_clinica);
        END IF;
        RETURN public.user_tem_modulo(v_clinica, 'ficha_paciente');
    END IF;
    IF v_pasta = 'clinicas' AND v_dono ~ '^[0-9]{1,18}$' THEN
        RETURN public.user_has_clinic_access(v_dono::BIGINT);
    END IF;
    RETURN public.is_super_admin();
END;
$$;
DROP POLICY IF EXISTS arquivos_ortus_delete ON storage.objects;

-- ---------------------------------------------------------------------
-- 18. Privilégios
-- ---------------------------------------------------------------------
-- Só o servidor pergunta se a clínica aceita gravação (lib/escritaLiberada.ts).
REVOKE ALL ON FUNCTION public.clinica_aceita_escrita(BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clinica_aceita_escrita(BIGINT) TO service_role;

-- A API só usa ler, incluir, alterar e apagar.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;

-- Visitante não executa nada do schema public (ver 20261121_seguranca_reforco).
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon;

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261223_acesso')
ON CONFLICT (id) DO NOTHING;

COMMIT;
