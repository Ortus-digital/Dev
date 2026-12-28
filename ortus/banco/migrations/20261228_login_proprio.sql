-- =====================================================================
-- ORTUS — Login próprio, no Postgres da casa
--
--   auth.users    continua sendo a conta (e-mail e senha em bcrypt). Conta
--                 trazida do Supabase entra com a mesma senha de antes.
--   auth.sessoes  cada aparelho em que a pessoa entrou. Apagar a linha
--                 encerra o acesso daquele aparelho na hora.
--   auth.chaves   as chaves que renovam o login, guardadas só em resumo
--                 (sha256). Cada uma vale uma vez, e a sessão tem uma viva
--                 por vez: usar outra é sinal de que alguém a copiou.
--   auth.links    links de uso único que vão por e-mail (senha e primeiro
--                 acesso), também só em resumo.
--
-- Quem mexe nestas tabelas é só a API (papel service_role). As pessoas
-- (papéis anon e authenticated) não leem nem gravam nada aqui.
-- Idempotente — seguro reexecutar.
-- =====================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = 0;

-- Um e-mail, uma conta, com maiúscula ou sem.
CREATE UNIQUE INDEX IF NOT EXISTS users_email_minusculo ON auth.users (lower(email));

CREATE TABLE IF NOT EXISTS auth.sessoes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    criada_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
    usada_em    TIMESTAMPTZ NOT NULL DEFAULT now(),
    origem      TEXT -- resumo do endereço de onde entrou; o endereço em si não fica guardado
);
CREATE INDEX IF NOT EXISTS sessoes_da_pessoa ON auth.sessoes (user_id);
CREATE INDEX IF NOT EXISTS sessoes_paradas ON auth.sessoes (usada_em);

CREATE TABLE IF NOT EXISTS auth.chaves (
    resumo      TEXT PRIMARY KEY,
    sessao_id   UUID NOT NULL REFERENCES auth.sessoes(id) ON DELETE CASCADE,
    mae         TEXT,
    criada_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
    trocada_em  TIMESTAMPTZ,
    anulada_em  TIMESTAMPTZ -- outra tomou o lugar dela sem ninguém a ter usado
);
CREATE INDEX IF NOT EXISTS chaves_da_sessao ON auth.chaves (sessao_id);
CREATE INDEX IF NOT EXISTS chaves_filhas ON auth.chaves (mae);

CREATE TABLE IF NOT EXISTS auth.links (
    resumo      TEXT PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    tipo        TEXT NOT NULL CHECK (tipo IN ('senha')),
    criado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
    vence_em    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS links_da_pessoa ON auth.links (user_id, tipo);

REVOKE ALL ON auth.users, auth.sessoes, auth.chaves, auth.links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.users, auth.sessoes, auth.chaves, auth.links TO service_role;

-- ---------------------------------------------------------------------
-- Quem fica sem unidade nenhuma não renova mais o login, seja qual for o
-- caminho: saiu da equipe, a unidade foi excluída, a rede foi excluída.
--
-- Não é na hora de propósito. O passe que a pessoa já tem vence em até uma
-- hora, e nesse meio-tempo o banco não mostra nada a ela; é com ele que o
-- aplicativo do computador descobre que perdeu o acesso e apaga a cópia dos
-- dados. A sessão envelhece além do prazo sem uso (60 dias, em
-- api/src/login/token.ts), e a próxima troca de chave a encerra.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.encerrar_login_sem_unidade()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE auth.sessoes s
       SET usada_em = now() - interval '61 days'
      FROM public.profissionais p
     WHERE p.id = OLD.profissional_id AND s.user_id = p.user_id AND NOT coalesce(p.is_super_admin, false)
       AND NOT EXISTS (SELECT 1 FROM public.profissionais_clinicas pc WHERE pc.profissional_id = p.id);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.encerrar_login_sem_unidade() FROM PUBLIC, anon, authenticated;

-- No fim da transação: quem sai de uma unidade e entra em outra no mesmo passo não perde o login.
DROP TRIGGER IF EXISTS trg_encerrar_login_sem_unidade ON public.profissionais_clinicas;
CREATE CONSTRAINT TRIGGER trg_encerrar_login_sem_unidade
    AFTER DELETE ON public.profissionais_clinicas
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.encerrar_login_sem_unidade();

COMMENT ON TABLE auth.sessoes IS 'Aparelhos em que cada pessoa entrou. Só a API lê e grava.';
COMMENT ON TABLE auth.chaves IS 'Chaves que renovam o login, só em resumo. Só a API lê e grava.';
COMMENT ON TABLE auth.links IS 'Links de uso único mandados por e-mail, só em resumo. Só a API lê e grava.';

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261228_login_proprio')
ON CONFLICT (id) DO NOTHING;

COMMIT;
