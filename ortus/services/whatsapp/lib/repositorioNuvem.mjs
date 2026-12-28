import { createRequire } from 'node:module';
import { FRASE_INTERROMPIDO, TIPOS_DE_HORARIO, desdeAPrimeira, marcaVale } from './regras.mjs';

/**
 * Repositório do servidor: o Postgres do Ortus, com SQL direto. Vale quando o
 * serviço NÃO roda dentro do aplicativo de computador; lá quem atende é o
 * repositorioLocal.mjs, e este arquivo não abre conexão nenhuma.
 *
 * O serviço no servidor não guarda mensagens no banco (elas vivem em memória
 * no server.mjs), por isso os métodos de mensagens são vazios.
 */

const exigir = createRequire(import.meta.url);

/** Um comando preso pararia o agendador de todas as clínicas. */
const TEMPO_LIMITE_MS = 20_000;

/** O papel do servidor, em UTC e com prazo: o mesmo que a API usa (api/src/banco/banco.service.ts). */
const OPCOES = [
  'role=service_role',
  'timezone=UTC',
  'search_path=public',
  'request.jwt.claims={"role":"service_role"}',
  `statement_timeout=${TEMPO_LIMITE_MS}`,
].map((opcao) => `-c ${opcao}`).join(' ');

/** Número é número e data é texto ISO, como a linha aparece em JSON. */
const LEITORES = {
  20: Number, // bigint
  1082: (v) => v, // date
  1184: (v) => v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'), // timestamptz
};

function abrirBanco() {
  const { Pool, types } = exigir('pg');
  const banco = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 3,
    connectionTimeoutMillis: 10_000,
    query_timeout: TEMPO_LIMITE_MS,
    application_name: 'ortus-whatsapp',
    options: OPCOES,
    types: { getTypeParser: (tipo, formato) => LEITORES[tipo] ?? types.getTypeParser(tipo, formato) },
  });
  // Sem ouvinte, uma conexão parada que o banco derruba levaria junto o WhatsApp de todas as clínicas.
  banco.on('error', (err) => console.warn(`conexão com o banco caiu: ${err.message}`));
  return banco;
}

const CONSULTA_COM_PACIENTE = `
  SELECT a.id, a.data_hora, a.procedimento, a.created_at, a.updated_at, a.tipo_registro, a.observacoes, a.paciente_id,
         p.nome AS paciente_nome, p.telefone AS paciente_telefone
    FROM agendamentos a
    LEFT JOIN pacientes p ON p.id = a.paciente_id`;

/** O formato único do contrato: `{ ...agendamento, paciente }`. */
const comPaciente = ({ paciente_nome, paciente_telefone, ...agendamento }) => ({
  ...agendamento,
  paciente: agendamento.paciente_id ? { id: agendamento.paciente_id, nome: paciente_nome, telefone: paciente_telefone } : null,
});

export function criarRepositorioNuvem() {
  const configurado = Boolean(process.env.DATABASE_URL);
  const banco = configurado ? abrirBanco() : null;

  const linhas = async (sql, valores = []) => (await banco.query(sql, valores)).rows;
  /** Quantas linhas mudaram. */
  const executar = async (sql, valores) => (await banco.query(sql, valores)).rowCount;

  // ------------------------------------------------------------- clínica
  /** O id chega canônico (só dígitos) do server.mjs. Sem banco configurado não dá para saber: null. */
  async function clinicaExiste(clinicaId) {
    if (!configurado) return null;
    return (await linhas('SELECT id FROM clinicas WHERE id = $1', [clinicaId])).length > 0;
  }

  async function clinica(clinicaId) {
    const [dados] = await linhas('SELECT nome, telefone, fuso_horario FROM clinicas WHERE id = $1', [clinicaId]);
    return dados || {};
  }

  async function configAutomacoes(clinicaId) {
    const [config] = await linhas(
      `SELECT valor
         FROM configuracoes_clinica
        WHERE clinica_id = $1 AND chave = 'whatsapp_automacoes'`,
      [clinicaId],
    );
    return config?.valor || null;
  }

  /**
   * A clínica pode gravar (assinatura em dia ou em atraso)? Em modo de consulta nada sai em nome
   * dela. Conta ao vivo no banco (`clinica_aceita_escrita`); erro sobe para o agendador, que
   * pula a clínica nesta rodada.
   */
  async function aceitaEscrita(clinicaId) {
    const [resposta] = await linhas('SELECT clinica_aceita_escrita($1) AS aceita', [clinicaId]);
    if (typeof resposta?.aceita !== 'boolean') throw new Error('clinica_aceita_escrita sem resposta booleana');
    return resposta.aceita;
  }

  // ------------------------------------------------------------- agendadas
  function agendadasPendentes(clinicaId, agoraISO) {
    return linhas(
      `SELECT id, nome, telefone, texto, erro, updated_at
         FROM whatsapp_agendadas
        WHERE clinica_id = $1 AND status = 'pendente' AND enviar_em <= $2
        ORDER BY enviar_em, id`,
      [clinicaId, agoraISO],
    );
  }

  /** Só um computador (ou servidor) encontra a mensagem ainda pendente. */
  async function reservarAgendada(clinicaId, id) {
    return (await executar(
      `UPDATE whatsapp_agendadas
          SET status = 'enviando'
        WHERE id = $1 AND clinica_id = $2 AND status = 'pendente'`,
      [id, clinicaId],
    )) > 0;
  }

  async function concluirAgendada(id, { status, erro }) {
    await executar(
      `UPDATE whatsapp_agendadas
          SET status = $2, erro = $3, enviada_em = coalesce($4, enviada_em)
        WHERE id = $1`,
      [id, status, erro ? String(erro).slice(0, 500) : null, status === 'enviada' ? new Date().toISOString() : null],
    );
  }

  // ---------------------------------------------------------------- envios
  function enviosDoTipo(clinicaId, tipos, desdeISO) {
    return linhas(
      `SELECT chave, status, erro, paciente_id, created_at, updated_at
         FROM whatsapp_envios
        WHERE clinica_id = $1 AND tipo = ANY ($2) AND created_at >= $3
        ORDER BY created_at, id`,
      [clinicaId, [].concat(tipos), desdeISO],
    );
  }

  /**
   * As mensagens de cada uma destas consultas que dizem o horário: na chave (`lembrete:9:202612241300`) ou, nas da
   * versão 0.1.0 (`lembrete:9`), só no texto.
   */
  async function enviosDasConsultas(clinicaId, consultas) {
    if (!consultas.length) return [];
    return linhas(
      `SELECT chave, status, erro, paciente_id, created_at, updated_at, texto
         FROM whatsapp_envios
        WHERE clinica_id = $1 AND created_at >= $2
          AND split_part(chave, ':', 1) = ANY ($3) AND split_part(chave, ':', 2) = ANY ($4)
        ORDER BY created_at, id`,
      [clinicaId, desdeAPrimeira(consultas), TIPOS_DE_HORARIO, consultas.map((ag) => String(ag.id))],
    );
  }

  async function contarEnvios(clinicaId, tipo, desdeISO) {
    const [{ total }] = await linhas(
      `SELECT count(*) AS total
         FROM whatsapp_envios
        WHERE clinica_id = $1 AND tipo = $2 AND created_at >= $3`,
      [clinicaId, tipo, desdeISO],
    );
    return total;
  }

  /** A chave é única por clínica: quem grava primeiro manda. */
  async function reservarEnvio(clinicaId, chave, { tipo, paciente_id, nome, telefone, texto }) {
    const [reserva] = await linhas(
      `INSERT INTO whatsapp_envios (clinica_id, chave, status, tipo, paciente_id, nome, telefone, texto)
       VALUES ($1, $2, 'enviando', $3, $4, $5, $6, $7)
       ON CONFLICT (clinica_id, chave) DO NOTHING
       RETURNING id`,
      [clinicaId, chave, tipo, paciente_id, nome, telefone, texto],
    );
    return reserva || null;
  }

  async function concluirEnvio(id, erro) {
    await executar(
      'UPDATE whatsapp_envios SET status = $2, erro = $3 WHERE id = $1',
      [id, erro ? 'falha' : 'enviada', erro ? String(erro).slice(0, 500) : null],
    );
  }

  /** Envio reservado há muito tempo e nunca concluído: o processo caiu no meio. */
  async function soltarPresas(clinicaId, antesISO) {
    for (const tabela of ['whatsapp_envios', 'whatsapp_agendadas']) {
      await executar(
        `UPDATE ${tabela}
            SET status = 'falha', erro = $2
          WHERE clinica_id = $1 AND status = 'enviando' AND updated_at < $3`,
        [clinicaId, FRASE_INTERROMPIDO, antesISO],
      );
    }
  }

  /** Número negativo é de registro criado num aplicativo de computador. */
  async function outroComputador(clinicaId) {
    return (await linhas(
      `SELECT id
         FROM whatsapp_envios
        WHERE clinica_id = $1 AND id < 0 AND created_at >= $2
        LIMIT 1`,
      [clinicaId, new Date(Date.now() - 86_400_000).toISOString()],
    )).length > 0;
  }

  // ------------------------------------------------------------- consultas
  async function agendamentosParaConfirmacao(clinicaId, desdeISO, agoraISO) {
    return (await linhas(
      `${CONSULTA_COM_PACIENTE}
        WHERE a.clinica_id = $1 AND a.status = 'agendado' AND a.created_at >= $2 AND a.data_hora > $3
        ORDER BY a.created_at, a.id`,
      [clinicaId, desdeISO, agoraISO],
    )).map(comPaciente);
  }

  async function agendamentosParaLembrete(clinicaId, deISO, ateISO) {
    return (await linhas(
      `${CONSULTA_COM_PACIENTE}
        WHERE a.clinica_id = $1 AND a.status = 'agendado' AND a.data_hora > $2 AND a.data_hora <= $3
        ORDER BY a.data_hora, a.id`,
      [clinicaId, deISO, ateISO],
    )).map(comPaciente);
  }

  /** Consultas que alguém mudou desde então. Pode ter sido o valor: quem diz se foi o horário é o histórico de mensagens. */
  function agendamentosMudados(clinicaId, desdeISO, agoraISO) {
    return linhas(
      `SELECT id, paciente_id, data_hora, procedimento, created_at, updated_at
         FROM agendamentos
        WHERE clinica_id = $1 AND status = 'agendado' AND updated_at >= $2 AND data_hora > $3
        ORDER BY id`,
      [clinicaId, desdeISO, agoraISO],
    );
  }

  async function agendamentosParaPosConsulta(clinicaId, deISO, ateISO) {
    return (await linhas(
      `${CONSULTA_COM_PACIENTE}
        WHERE a.clinica_id = $1 AND a.status IN ('concluido', 'fiado') AND a.data_hora >= $2 AND a.data_hora <= $3
        ORDER BY a.data_hora, a.id`,
      [clinicaId, deISO, ateISO],
    )).map(comPaciente);
  }

  function agendamentosParaRetorno(clinicaId, inicioISO) {
    return linhas(
      `SELECT id, paciente_id, data_hora, status, tipo_registro, observacoes
         FROM agendamentos
        WHERE clinica_id = $1 AND status IN ('agendado', 'concluido', 'fiado') AND data_hora >= $2
          AND paciente_id IS NOT NULL
        ORDER BY id`,
      [clinicaId, inicioISO],
    );
  }

  /** Como a consulta está neste instante: ela pode ter mudado depois que a rodada começou. */
  async function agendamentoAgora(clinicaId, id) {
    const [agendamento] = await linhas(
      'SELECT status, data_hora, paciente_id, updated_at FROM agendamentos WHERE id = $1 AND clinica_id = $2',
      [id, clinicaId],
    );
    return agendamento || null;
  }

  /** Consultas que já tiveram lembrete, pelo serviço (chave antiga, sem a data) ou pela clínica (`lembretes_agenda`), e quando. */
  async function lembretesEnviados(clinicaId, consultas, horasDaMarca) {
    const marcas = await linhas(
      `SELECT agendamento_id, enviado_em
         FROM lembretes_agenda
        WHERE canal IN ('whatsapp', 'manual') AND agendamento_id = ANY ($1)`,
      [consultas.map((ag) => ag.id)],
    );
    const antigas = await linhas(
      `SELECT chave, created_at
         FROM whatsapp_envios
        WHERE clinica_id = $1 AND status <> 'falha' AND chave = ANY ($2)`,
      [clinicaId, consultas.map((ag) => `lembrete:${ag.id}`)],
    );
    const quando = new Map(consultas.map((ag) => [String(ag.id), ag.data_hora]));
    const vistos = new Map();
    const anotar = (id, feitaEm) => {
      if (marcaVale(feitaEm, quando.get(id), horasDaMarca)) vistos.set(id, Math.max(vistos.get(id) || 0, Date.parse(feitaEm)));
    };
    for (const m of marcas) anotar(String(m.agendamento_id), m.enviado_em);
    for (const e of antigas) anotar(e.chave.slice('lembrete:'.length), e.created_at);
    return vistos;
  }

  /** A marca que a Agenda também lê, uma por consulta e canal. */
  async function marcarLembrete(clinicaId, agendamentoId) {
    await executar(
      `INSERT INTO lembretes_agenda (agendamento_id, clinica_id, canal, enviado_em)
       VALUES ($1, $2, 'whatsapp', $3)
       ON CONFLICT (agendamento_id, canal) DO UPDATE SET clinica_id = EXCLUDED.clinica_id, enviado_em = EXCLUDED.enviado_em`,
      [agendamentoId, clinicaId, new Date().toISOString()],
    );
  }

  // ------------------------------------------------------------- pacientes
  /** `dias` em MM-DD. */
  function aniversariantes(clinicaId, dias) {
    return linhas(
      `SELECT id, nome, telefone, data_nascimento
         FROM pacientes
        WHERE clinica_id = $1 AND to_char(data_nascimento, 'MM-DD') = ANY ($2) AND telefone IS NOT NULL
        ORDER BY id`,
      [clinicaId, dias],
    );
  }

  async function pacientesPorIds(clinicaId, ids) {
    const unicos = [...new Set((ids || []).filter(Boolean).map(String))];
    if (!unicos.length) return [];
    // Sem filtro de clínica: a consulta já é da clínica certa, e o paciente pode ser de outra unidade da mesma rede.
    return linhas('SELECT id, nome, telefone FROM pacientes WHERE id = ANY ($1) AND telefone IS NOT NULL', [unicos]);
  }

  return {
    modalidade: 'nuvem',
    configurado,
    agendadorAtivo: configurado,
    verificar: () => linhas('SELECT 1'),
    clinicaExiste,
    clinica,
    configAutomacoes,
    aceitaEscrita,
    // O histórico de mensagens continua só em memória.
    salvarMensagem: async () => null,
    apagarMensagem: async () => {},
    listarMensagens: async () => [],
    listarConversas: async () => [],
    agendadasPendentes,
    reservarAgendada,
    concluirAgendada,
    enviosDoTipo,
    enviosDasConsultas,
    contarEnvios,
    reservarEnvio,
    concluirEnvio,
    soltarPresas,
    outroComputador,
    agendamentosParaConfirmacao,
    agendamentosParaLembrete,
    agendamentosMudados,
    agendamentosParaPosConsulta,
    agendamentosParaRetorno,
    porEmDia: async () => {}, // aqui a leitura já é a do servidor
    agendamentoAgora,
    lembretesEnviados,
    marcarLembrete,
    aniversariantes,
    pacientesPorIds,
  };
}
