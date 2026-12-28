-- =====================================================================
-- ORTUS — Equipe: dados pessoais só pelo servidor, e convite só de quem é
-- Idempotente — seguro reexecutar.
-- =====================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------
-- 1. Cadastro da equipe
-- ---------------------------------------------------------------------
-- As telas e o aplicativo pedem só as colunas abaixo, e o banco passa a
-- entregar só elas a quem está logado: CPF, telefone, e-mail e endereço
-- ficam para a API (papel service_role). Tela que precisar de outra coluna
-- da equipe precisa também do GRANT SELECT (coluna) numa migration.
REVOKE SELECT ON TABLE public.profissionais FROM authenticated;
GRANT SELECT (id, user_id, nome, cargo, foto_url, nivel_acesso, ativo, is_super_admin,
              precisa_trocar_senha, conselho, cro, created_at, updated_at)
    ON TABLE public.profissionais TO authenticated;

-- ---------------------------------------------------------------------
-- 2. Convite
-- ---------------------------------------------------------------------
-- As duas funções são as de antes (20261125 e 20261223), com uma mudança só:
-- quando não dá para dizer de quem é o convite, ele não é de quem está
-- pedindo (IS NOT TRUE).
CREATE OR REPLACE FUNCTION public.equipe_confirmar_email(p_convite BIGINT, p_chave TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_convite RECORD;
    v_email TEXT := lower(coalesce(auth.jwt() ->> 'email', ''));
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Entre na sua conta para confirmar o convite.' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_convite FROM public.convites_equipe WHERE id = p_convite FOR UPDATE;
    -- Convite inexistente, de outra pessoa ou com chave errada respondem igual.
    IF v_convite.id IS NULL
       OR (v_convite.convidado_user_id = auth.uid() OR lower(v_convite.convidado_email) = v_email) IS NOT TRUE
       OR v_convite.aceite_hash IS NULL
       OR coalesce(p_chave, '') = ''
       OR v_convite.aceite_hash <> encode(sha256(convert_to(p_chave, 'UTF8')), 'hex') THEN
        RAISE EXCEPTION 'Link de confirmação inválido ou substituído por um e-mail mais novo. Peça a quem convidou para reenviar o convite.'
            USING ERRCODE = '22023';
    END IF;
    IF v_convite.status <> 'pendente' THEN
        RAISE EXCEPTION 'Este convite já foi respondido.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.convites_equipe
       SET email_confirmado_em = now(), email_confirmado_por = auth.uid()
     WHERE id = p_convite;
    RETURN jsonb_build_object('confirmado', true, 'convite', p_convite);
END;
$$;

REVOKE ALL ON FUNCTION public.equipe_confirmar_email(BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.equipe_confirmar_email(BIGINT, TEXT) TO authenticated, service_role;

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

    IF (v_convite.convidado_user_id = auth.uid() OR lower(v_convite.convidado_email) = v_email) IS NOT TRUE THEN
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

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261228_equipe')
ON CONFLICT (id) DO NOTHING;

COMMIT;
