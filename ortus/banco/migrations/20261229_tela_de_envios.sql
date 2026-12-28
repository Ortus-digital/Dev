-- =====================================================================
-- 20261229_tela_de_envios.sql
--
-- A tela de envios (develop → staging → produção e voltar versão) é outro
-- programa, para continuar de pé quando o Ortus não está. Quem entra nela
-- são os donos da plataforma, com o mesmo e-mail e senha daqui.
--
-- Esta função é tudo o que ela enxerga deste banco: diz se um e-mail é de
-- dono e devolve o resumo da senha, para ela conferir. Ninguém a chama por
-- padrão; a instalação da esteira dá a permissão só ao login da tela, e só
-- no banco de produção (deploy/esteira/instalar.sh).
--
-- Idempotente. Não muda dado nenhum.
-- =====================================================================

BEGIN;

CREATE OR REPLACE FUNCTION auth.dono_da_plataforma(p_email TEXT)
RETURNS TABLE (id UUID, nome TEXT, resumo TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT u.id, p.nome::text, u.encrypted_password::text
      FROM auth.users u
      JOIN public.profissionais p ON p.user_id = u.id
     WHERE lower(u.email) = lower(p_email)
       AND p.is_super_admin AND coalesce(p.ativo, true)
       AND u.encrypted_password IS NOT NULL AND coalesce(u.banned_until <= now(), true);
$$;
REVOKE ALL ON FUNCTION auth.dono_da_plataforma(TEXT) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION auth.dono_da_plataforma(TEXT) IS 'Só para a tela de envios (deploy/esteira): confere se um e-mail é de dono da plataforma.';

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261229_tela_de_envios')
ON CONFLICT (id) DO NOTHING;

COMMIT;
