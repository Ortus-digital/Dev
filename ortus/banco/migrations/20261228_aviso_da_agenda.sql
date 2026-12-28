-- =====================================================================
-- 20261228_aviso_da_agenda.sql
--
-- Quem atende recebe um aviso, em Mensagens, quando outra pessoa marca ou
-- cancela uma consulta dele.
--
-- No banco antigo quem fazia isso eram duas funções criadas à mão no painel,
-- que nunca estiveram no repositório: a base as traz vazias. Aqui a regra
-- ganha corpo e prova (scripts/testar-regras-banco.mjs).
--
-- Só o que ainda vai acontecer, e nunca o que a própria pessoa fez.
-- Idempotente. Não muda dado nenhum.
-- =====================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

CREATE OR REPLACE FUNCTION public.agendamentos_avisar_quem_atende()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_cancelada BOOLEAN := TG_OP = 'UPDATE';
BEGIN
    INSERT INTO public.notificacoes (user_id, titulo, mensagem, tipo)
    SELECT p.user_id,
           CASE WHEN v_cancelada THEN 'Consulta cancelada' ELSE 'Nova consulta para você' END,
           coalesce((SELECT x.nome FROM public.pacientes x WHERE x.id = NEW.paciente_id), 'Paciente') || ', '
             || to_char(NEW.data_hora AT TIME ZONE coalesce(nullif(c.fuso_horario, ''), 'America/Sao_Paulo'), 'DD/MM "às" HH24:MI')
             || coalesce(' (' || c.nome || ')', '')
             || CASE WHEN v_cancelada THEN '. Cancelada por ' ELSE '. Marcada por ' END
             || coalesce((SELECT quem.nome FROM public.profissionais quem WHERE quem.user_id = auth.uid()), 'alguém da equipe') || '.',
           'agenda'
      FROM public.profissionais p
      LEFT JOIN public.clinicas c ON c.id = NEW.clinica_id
     WHERE p.id = NEW.profissional_id AND coalesce(p.ativo, true)
       -- Rotina do servidor e carga de dados não têm pessoa: ninguém é avisado.
       AND p.user_id <> auth.uid()
       -- Marcada sem internet em horário já ocupado: o aviso do encaixe acabou de sair, e diz a mesma coisa.
       AND NOT EXISTS (SELECT 1 FROM public.notificacoes n
                        WHERE n.user_id = p.user_id AND n.tipo = 'agenda' AND n.created_at = now()
                          AND n.titulo LIKE 'Consulta marcada sem internet%');
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.agendamentos_avisar_quem_atende() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_agendamentos_avisar_nova ON public.agendamentos;
CREATE TRIGGER trg_agendamentos_avisar_nova
    AFTER INSERT ON public.agendamentos
    FOR EACH ROW
    WHEN (NEW.data_hora > now() AND coalesce(NEW.status, 'agendado') IN ('agendado', 'confirmado') AND NEW.tipo_registro IS DISTINCT FROM 'debito_manual')
    EXECUTE FUNCTION public.agendamentos_avisar_quem_atende();

DROP TRIGGER IF EXISTS trg_agendamentos_avisar_cancelada ON public.agendamentos;
CREATE TRIGGER trg_agendamentos_avisar_cancelada
    AFTER UPDATE OF status ON public.agendamentos
    FOR EACH ROW
    WHEN (NEW.data_hora > now() AND NEW.status = 'cancelado' AND OLD.status IS DISTINCT FROM 'cancelado')
    EXECUTE FUNCTION public.agendamentos_avisar_quem_atende();

-- As duas antigas saem, com os gatilhos delas onde houver: senão seriam dois avisos.
DROP FUNCTION IF EXISTS public.notificar_novo_agendamento() CASCADE;
DROP FUNCTION IF EXISTS public.notificar_cancelamento() CASCADE;

INSERT INTO public.ortus_schema_migrations (id) VALUES ('20261228_aviso_da_agenda')
ON CONFLICT (id) DO NOTHING;

COMMIT;
