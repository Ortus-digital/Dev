-- =====================================================================
-- 20261230_whatsapp_conversa.sql
--
-- Conversa do WhatsApp mais parecida com o aplicativo:
--   * a mensagem guarda a citação (resposta a outra mensagem) e se foi apagada;
--   * as respostas rápidas da clínica podem ser salvas por quem usa a tela
--     (qualquer pessoa com Agenda ou Ficha), não só pelo administrador.
--
-- Idempotente. Não muda dado nenhum.
-- =====================================================================

BEGIN;

ALTER TABLE public.whatsapp_mensagens ADD COLUMN IF NOT EXISTS citacao_texto TEXT;
ALTER TABLE public.whatsapp_mensagens ADD COLUMN IF NOT EXISTS citacao_autor TEXT;
ALTER TABLE public.whatsapp_mensagens ADD COLUMN IF NOT EXISTS citacao_de_mim BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.whatsapp_mensagens ADD COLUMN IF NOT EXISTS apagada BOOLEAN NOT NULL DEFAULT FALSE;

-- Configurações que qualquer membro com Agenda/Ficha usa no dia a dia: a
-- meta do financeiro já era assim e as respostas rápidas do WhatsApp agora também.
DROP POLICY IF EXISTS configuracoes_clinica_insert ON public.configuracoes_clinica;
CREATE POLICY configuracoes_clinica_insert ON public.configuracoes_clinica FOR INSERT TO authenticated WITH CHECK (
    public.user_is_clinic_admin(clinica_id)
    OR (chave IN ('lancamentos_meta', 'whatsapp_respostas_rapidas')
        AND clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'ficha_paciente', 'agenda', 'inteligencia']))))
);

DROP POLICY IF EXISTS configuracoes_clinica_update ON public.configuracoes_clinica;
CREATE POLICY configuracoes_clinica_update ON public.configuracoes_clinica FOR UPDATE TO authenticated
    USING (
        public.user_is_clinic_admin(clinica_id)
        OR (chave IN ('lancamentos_meta', 'whatsapp_respostas_rapidas')
            AND clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'ficha_paciente', 'agenda', 'inteligencia']))))
    )
    WITH CHECK (
        public.user_is_clinic_admin(clinica_id)
        OR (chave IN ('lancamentos_meta', 'whatsapp_respostas_rapidas')
            AND clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro', 'ficha_paciente', 'agenda', 'inteligencia']))))
    );

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261230_whatsapp_conversa')
ON CONFLICT (id) DO NOTHING;

COMMIT;
