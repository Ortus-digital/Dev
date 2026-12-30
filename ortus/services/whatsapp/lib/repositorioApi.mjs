/**
 * Repositório do serviço do WhatsApp rodando no auxiliar local: cada consulta
 * ao banco (agendadas, automações, reservas) vai por HTTPS ao Ortus usando o
 * token do auxiliar. Assim o Baileys fica na máquina da clínica sem abrir o
 * Postgres para a internet.
 */

const BASE = () => String(process.env.ORTUS_AGENTE_URL || '').replace(/\/$/, '');
const TOKEN = () => String(process.env.ORTUS_AGENTE_TOKEN || '');

async function rpc(metodo, args) {
  const base = BASE();
  const token = TOKEN();
  if (!base || !token) throw new Error('Auxiliar do WhatsApp sem endereço ou token do Ortus.');
  let resposta;
  try {
    resposta = await fetch(`${base}/api/agente/whatsapp/repositorio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ortus-agente-token': token },
      body: JSON.stringify({ metodo, args }),
      signal: AbortSignal.timeout(Number(process.env.ORTUS_AGENTE_PRAZO_MS) || 45_000),
    });
  } catch (err) {
    const erro = new Error('Sem conexão com o Ortus.');
    erro.espere = true;
    erro.motivo = 'sem_nuvem';
    throw Object.assign(erro, { cause: err });
  }
  const corpo = await resposta.json().catch(() => null);
  if (!resposta.ok) throw new Error(corpo?.erro || `Ortus respondeu HTTP ${resposta.status}.`);
  if (corpo && corpo.ok === false) {
    const erro = new Error(corpo.erro || 'Falha no banco do Ortus.');
    if (corpo.espere) erro.espere = true;
    if (corpo.motivo) erro.motivo = corpo.motivo;
    throw erro;
  }
  const dados = corpo?.dados;
  if (dados && typeof dados === 'object' && Array.isArray(dados.__map)) return new Map(dados.__map);
  return dados;
}

export function criarRepositorioApi() {
  const configurado = Boolean(BASE() && TOKEN());
  const rpcSemClinica = new Set(['concluirAgendada', 'concluirEnvio', 'porEmDia', 'verificar']);
  const metodo = (nome) => (...args) => rpc(nome, rpcSemClinica.has(nome) ? args : args);
  return {
    modalidade: 'nuvem',
    configurado,
    agendadorAtivo: configurado,
    verificar: () => rpc('verificar', []),
    clinicaExiste: (clinicaId) => rpc('clinicaExiste', [clinicaId]),
    clinica: (clinicaId) => rpc('clinica', [clinicaId]),
    configAutomacoes: (clinicaId) => rpc('configAutomacoes', [clinicaId]),
    aceitaEscrita: (clinicaId) => rpc('aceitaEscrita', [clinicaId]),
    // O histórico das conversas continua em memória no gateway local.
    salvarMensagem: async () => null,
    apagarMensagem: async () => {},
    listarMensagens: async () => [],
    listarConversas: async () => [],
    agendadasPendentes: metodo('agendadasPendentes'),
    reservarAgendada: metodo('reservarAgendada'),
    concluirAgendada: metodo('concluirAgendada'),
    enviosDoTipo: metodo('enviosDoTipo'),
    enviosDasConsultas: metodo('enviosDasConsultas'),
    contarEnvios: metodo('contarEnvios'),
    reservarEnvio: metodo('reservarEnvio'),
    concluirEnvio: metodo('concluirEnvio'),
    soltarPresas: metodo('soltarPresas'),
    outroComputador: metodo('outroComputador'),
    agendamentosParaConfirmacao: metodo('agendamentosParaConfirmacao'),
    agendamentosParaLembrete: metodo('agendamentosParaLembrete'),
    agendamentosMudados: metodo('agendamentosMudados'),
    agendamentosParaPosConsulta: metodo('agendamentosParaPosConsulta'),
    agendamentosParaRetorno: metodo('agendamentosParaRetorno'),
    porEmDia: async () => {},
    agendamentoAgora: metodo('agendamentoAgora'),
    lembretesEnviados: metodo('lembretesEnviados'),
    marcarLembrete: metodo('marcarLembrete'),
    aniversariantes: metodo('aniversariantes'),
    pacientesPorIds: metodo('pacientesPorIds'),
  };
}
