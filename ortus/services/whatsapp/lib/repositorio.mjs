/**
 * Escolhe onde o gateway do WhatsApp lê e grava dados.
 *
 *   ORTUS_LOCAL_DB=1  → SQLite da clínica (aplicativo de computador, via API do Electron)
 *   caso contrário    → o Postgres do Ortus, em DATABASE_URL (servidor)
 *
 * O server.mjs só conhece o contrato abaixo; nenhuma regra de negócio fica
 * duplicada entre os dois lados.
 *
 * Contrato:
 *   modalidade: 'local' | 'nuvem'
 *   configurado: boolean            há banco configurado neste processo?
 *   agendadorAtivo: boolean         liga/desliga rodarAgendador
 *   verificar(): Promise<unknown>   o banco responde? Uma vez, ao subir; lança quando não
 *
 *   clinicaExiste(clinicaId) → boolean|null   null = sem banco neste processo
 *   clinica(clinicaId) → { nome, telefone, fuso_horario }
 *   configAutomacoes(clinicaId) → objeto|null
 *   aceitaEscrita(clinicaId) → boolean      false = modo de consulta: nada sai em nome dela
 *
 *   salvarMensagem(clinicaId, mensagem) → linha|null
 *   apagarMensagem(clinicaId, mensagemId)          apaga do histórico local ("apagar para mim")
 *   listarMensagens(clinicaId, chatId, limite) → mensagem[]
 *   listarConversas(clinicaId) → conversa[]
 *
 *   agendadasPendentes(clinicaId, agoraISO)
 *   reservarAgendada(clinicaId, id) → boolean
 *   concluirAgendada(id, { status, erro })
 *   enviosDoTipo(clinicaId, tipo ou tipos, desdeISO) → { chave, status, erro, paciente_id, created_at, updated_at }[]
 *   enviosDasConsultas(clinicaId, { id, created_at }[]) → os que dizem o horário delas (mesmo formato, mais texto)
 *   contarEnvios(clinicaId, tipo, desdeISO) → number
 *   reservarEnvio(clinicaId, chave, dados) → { id }|null   null = outro já tem
 *   concluirEnvio(id, erro)
 *   soltarPresas(clinicaId, antesISO)       "enviando" antigo vira falha
 *   outroComputador(clinicaId) → boolean    outro lugar também mandou nas últimas 24 h
 *
 *   agendamentosParaConfirmacao(clinicaId, desdeISO, agoraISO)
 *   agendamentosParaLembrete(clinicaId, deISO, ateISO)
 *   agendamentosMudados(clinicaId, desdeISO, agoraISO) → sem o paciente, só `paciente_id`
 *   agendamentosParaPosConsulta(clinicaId, deISO, ateISO)
 *   agendamentosParaRetorno(clinicaId, inicioISO)
 *   porEmDia()                              busca o que mudou na nuvem, onde há cópia própria; `false` = não conseguiu
 *   agendamentoAgora(clinicaId, id) → { status, data_hora, paciente_id, updated_at }|null
 *   lembretesEnviados(clinicaId, { id, data_hora }[], horasDaMarca) → Map<id, ms>   quando foi lembrada
 *   marcarLembrete(clinicaId, agendamentoId)
 *   aniversariantes(clinicaId, ['MM-DD'])
 *   pacientesPorIds(clinicaId, ids)
 *
 * As duas reservas podem lançar um erro com `espere: true` e `motivo`
 * ('sem_nuvem', 'login', 'permissao' ou 'consulta'): nada pode sair agora.
 * As listas vêm inteiras. Quem limita é o agendador, depois de tirar o que já foi.
 * Os agendamentos vêm sempre normalizados como `{ ...agendamento, paciente }`.
 */

import { criarRepositorioLocal } from './repositorioLocal.mjs';
import { criarRepositorioNuvem } from './repositorioNuvem.mjs';
import { criarRepositorioApi } from './repositorioApi.mjs';

export function criarRepositorio() {
  if (String(process.env.WHATSAPP_REPOSITORIO || '') === 'api'
    || (process.env.ORTUS_AGENTE_URL && process.env.ORTUS_AGENTE_TOKEN)) {
    return criarRepositorioApi();
  }
  return String(process.env.ORTUS_LOCAL_DB || '') === '1'
    ? criarRepositorioLocal()
    : criarRepositorioNuvem();
}
