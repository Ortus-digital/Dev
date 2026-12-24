import { FRASE_INTERROMPIDO, TIPOS_DE_HORARIO, desdeAPrimeira, marcaVale } from './regras.mjs';

/**
 * Repositório da nuvem (Supabase com service role), usado quando o gateway
 * NÃO roda dentro do desktop: o agendador lê `whatsapp_agendadas`,
 * `agendamentos`, `pacientes` e `configuracoes_clinica` pelo PostgREST. Em modo
 * desktop este arquivo não é usado — lá vale repositorioLocal.mjs.
 *
 * O gateway em nuvem não persiste mensagens (elas vivem em memória no
 * server.mjs), por isso os métodos de mensagens são vazios.
 */

const PAGINA = 1000;
/** Defesa contra laço sem fim, não um limite de uso: passar daqui é erro, nunca lista cortada em silêncio. */
const MAXIMO_DE_PAGINAS = 200;
const TEMPO_LIMITE_MS = 20_000;
const COLUNAS_ENVIO = 'chave,status,erro,paciente_id,created_at,updated_at';
const SELECT_AGENDAMENTO = 'id,data_hora,procedimento,created_at,updated_at,tipo_registro,observacoes,pacientes(id,nome,telefone)';
/** Valor numa lista `in.(…)`: entre aspas, para vírgula e parêntese não separarem nada. */
const naLista = (valores) => encodeURIComponent(valores.map((v) => `"${v}"`).join(','));

function umPaciente(valor) {
  return Array.isArray(valor) ? valor[0] || null : valor || null;
}

/** Achata o embed `pacientes(...)` no formato único `agendamento.paciente`. */
function comPaciente(linhas) {
  return (linhas || []).map((linha) => {
    const { pacientes, ...resto } = linha;
    return { ...resto, paciente: umPaciente(pacientes) };
  });
}

export function criarRepositorioNuvem() {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const configurado = Boolean(url && chave);

  async function db(caminho, { method = 'GET', body, prefer } = {}) {
    const resposta = await fetch(`${url}/rest/v1/${caminho}`, {
      method,
      headers: {
        apikey: chave,
        Authorization: `Bearer ${chave}`,
        'content-type': 'application/json',
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Uma ligação presa pararia o agendador de todas as clínicas.
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    const texto = await resposta.text();
    if (!resposta.ok) {
      // O corpo do erro traz a linha recusada em `details` (nome, telefone e
      // texto da mensagem). Só o código e a mensagem do banco entram no erro,
      // que acaba no log do serviço.
      let resumo = '';
      try {
        const corpo = JSON.parse(texto);
        resumo = [corpo?.code, corpo?.message].filter((parte) => typeof parte === 'string' && parte).join(' ');
      } catch {
        /* corpo que não é JSON não é repetido */
      }
      throw new Error(`Supabase ${resposta.status}${resumo ? `: ${resumo.slice(0, 200)}` : ''}`);
    }
    return texto ? JSON.parse(texto) : null;
  }

  /** Todas as linhas, página por página. O `order` do caminho precisa terminar na chave, para nada repetir nem faltar. */
  async function dbTodos(caminho) {
    const linhas = [];
    for (let pagina = 0; pagina < MAXIMO_DE_PAGINAS; pagina += 1) {
      const lidas = await db(`${caminho}&limit=${PAGINA}&offset=${pagina * PAGINA}`);
      linhas.push(...(lidas || []));
      if (!lidas || lidas.length < PAGINA) return linhas;
    }
    throw new Error(`leitura sem fim em ${caminho.split('?')[0]}`);
  }

  async function contar(caminho) {
    const resposta = await fetch(`${url}/rest/v1/${caminho}&limit=1`, {
      headers: { apikey: chave, Authorization: `Bearer ${chave}`, Prefer: 'count=exact' },
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (!resposta.ok) throw new Error(`Supabase ${resposta.status} ao contar`);
    // `content-range: 0-0/12`
    const total = Number(String(resposta.headers.get('content-range') || '').split('/')[1]);
    if (!Number.isFinite(total)) throw new Error('Supabase não devolveu a contagem');
    return total;
  }

  /** O id chega canônico (só dígitos) do server.mjs. Sem banco configurado não dá para saber: null. */
  async function clinicaExiste(clinicaId) {
    if (!configurado) return null;
    const linhas = await db(`clinicas?id=eq.${clinicaId}&select=id&limit=1`);
    return Boolean(linhas?.length);
  }

  async function clinica(clinicaId) {
    const linhas = await db(`clinicas?id=eq.${clinicaId}&select=nome,telefone,fuso_horario`);
    return linhas?.[0] || {};
  }

  async function configAutomacoes(clinicaId) {
    const config = await db(`configuracoes_clinica?clinica_id=eq.${clinicaId}&chave=eq.whatsapp_automacoes&select=valor`);
    return config?.[0]?.valor || null;
  }

  /**
   * A clínica pode gravar (assinatura em dia ou em atraso)? Em modo de consulta nada sai em nome
   * dela. Conta ao vivo no banco (`clinica_aceita_escrita`); erro sobe para o agendador, que
   * pula a clínica nesta rodada.
   */
  async function aceitaEscrita(clinicaId) {
    const resposta = await db('rpc/clinica_aceita_escrita', { method: 'POST', body: { p_clinica: Number(clinicaId) } });
    if (typeof resposta !== 'boolean') throw new Error('clinica_aceita_escrita sem resposta booleana');
    return resposta;
  }

  // Nuvem não persiste mensagens: o histórico continua só em memória.
  async function salvarMensagem() {
    return null;
  }

  async function listarMensagens() {
    return [];
  }

  async function listarConversas() {
    return [];
  }

  // ------------------------------------------------------------- agendadas
  async function agendadasPendentes(clinicaId, agoraISO) {
    return dbTodos(
      `whatsapp_agendadas?clinica_id=eq.${clinicaId}&status=eq.pendente&enviar_em=lte.${encodeURIComponent(agoraISO)}`
      + '&order=enviar_em.asc,id.asc&select=id,nome,telefone,texto,erro,updated_at',
    );
  }

  async function reservarAgendada(clinicaId, id) {
    const reservada = await db(`whatsapp_agendadas?id=eq.${id}&clinica_id=eq.${clinicaId}&status=eq.pendente`, {
      method: 'PATCH',
      body: { status: 'enviando' },
      prefer: 'return=representation',
    });
    return Boolean(reservada?.length);
  }

  async function concluirAgendada(id, { status, erro }) {
    await db(`whatsapp_agendadas?id=eq.${id}`, {
      method: 'PATCH',
      body: {
        status,
        erro: erro ? String(erro).slice(0, 500) : null,
        ...(status === 'enviada' ? { enviada_em: new Date().toISOString() } : {}),
      },
    });
  }

  // ---------------------------------------------------------------- envios
  async function enviosDoTipo(clinicaId, tipos, desdeISO) {
    return dbTodos(
      `whatsapp_envios?clinica_id=eq.${clinicaId}&tipo=in.(${[].concat(tipos).join(',')})&created_at=gte.${encodeURIComponent(desdeISO)}`
      + `&order=created_at.asc,id.asc&select=${COLUNAS_ENVIO}`,
    );
  }

  /** As mensagens de cada uma destas consultas que dizem o horário: na chave ou, nas da versão 0.1.0, só no texto. */
  async function enviosDasConsultas(clinicaId, consultas) {
    const linhas = [];
    for (let i = 0; i < consultas.length; i += 30) {
      const bloco = consultas.slice(i, i + 30);
      const chaves = bloco.flatMap((ag) => TIPOS_DE_HORARIO.flatMap((tipo) => [`chave.like.${tipo}:${ag.id}:*`, `chave.eq.${tipo}:${ag.id}`]));
      linhas.push(...await dbTodos(
        `whatsapp_envios?clinica_id=eq.${clinicaId}&created_at=gte.${encodeURIComponent(desdeAPrimeira(bloco))}&or=(${chaves.join(',')})`
        + `&order=created_at.asc,id.asc&select=${COLUNAS_ENVIO},texto`,
      ));
    }
    return linhas;
  }

  async function contarEnvios(clinicaId, tipo, desdeISO) {
    return contar(`whatsapp_envios?clinica_id=eq.${clinicaId}&tipo=eq.${tipo}&created_at=gte.${encodeURIComponent(desdeISO)}&select=id`);
  }

  async function reservarEnvio(clinicaId, chaveDoEnvio, dados) {
    const linhas = await db('whatsapp_envios?on_conflict=clinica_id,chave', {
      method: 'POST',
      body: { clinica_id: Number(clinicaId), chave: chaveDoEnvio, status: 'enviando', ...dados },
      prefer: 'resolution=ignore-duplicates,return=representation',
    });
    return linhas?.[0] ? { id: linhas[0].id } : null;
  }

  async function concluirEnvio(id, erro) {
    await db(`whatsapp_envios?id=eq.${id}`, {
      method: 'PATCH',
      body: erro ? { status: 'falha', erro: String(erro).slice(0, 500) } : { status: 'enviada', erro: null },
    });
  }

  /** Envio reservado há muito tempo e nunca concluído: o processo caiu no meio. */
  async function soltarPresas(clinicaId, antesISO) {
    const presas = `clinica_id=eq.${clinicaId}&status=eq.enviando&updated_at=lt.${encodeURIComponent(antesISO)}`;
    const body = { status: 'falha', erro: FRASE_INTERROMPIDO };
    await db(`whatsapp_envios?${presas}`, { method: 'PATCH', body });
    await db(`whatsapp_agendadas?${presas}`, { method: 'PATCH', body });
  }

  /** Número negativo é de registro criado num aplicativo de computador. */
  async function outroComputador(clinicaId) {
    const desde = new Date(Date.now() - 86_400_000).toISOString();
    const linhas = await db(`whatsapp_envios?clinica_id=eq.${clinicaId}&id=lt.0&created_at=gte.${encodeURIComponent(desde)}&select=id&limit=1`);
    return Boolean(linhas?.length);
  }

  // ------------------------------------------------------------- consultas
  async function agendamentosParaConfirmacao(clinicaId, desdeISO, agoraISO) {
    return comPaciente(await dbTodos(
      `agendamentos?clinica_id=eq.${clinicaId}&status=eq.agendado&created_at=gte.${encodeURIComponent(desdeISO)}`
      + `&data_hora=gt.${encodeURIComponent(agoraISO)}&order=created_at.asc,id.asc&select=${SELECT_AGENDAMENTO}`,
    ));
  }

  async function agendamentosParaLembrete(clinicaId, deISO, ateISO) {
    return comPaciente(await dbTodos(
      `agendamentos?clinica_id=eq.${clinicaId}&status=eq.agendado&data_hora=gt.${encodeURIComponent(deISO)}`
      + `&data_hora=lte.${encodeURIComponent(ateISO)}&order=data_hora.asc,id.asc&select=${SELECT_AGENDAMENTO}`,
    ));
  }

  /** Consultas que alguém mudou desde então. Pode ter sido o valor: quem diz se foi o horário é o histórico de mensagens. */
  async function agendamentosMudados(clinicaId, desdeISO, agoraISO) {
    return dbTodos(
      `agendamentos?clinica_id=eq.${clinicaId}&status=eq.agendado&data_hora=gt.${encodeURIComponent(agoraISO)}`
      + `&updated_at=gte.${encodeURIComponent(desdeISO)}&order=id.asc&select=id,paciente_id,data_hora,procedimento,created_at,updated_at`,
    );
  }

  async function agendamentosParaPosConsulta(clinicaId, deISO, ateISO) {
    return comPaciente(await dbTodos(
      `agendamentos?clinica_id=eq.${clinicaId}&status=in.(concluido,fiado)&data_hora=gte.${encodeURIComponent(deISO)}`
      + `&data_hora=lte.${encodeURIComponent(ateISO)}&order=data_hora.asc,id.asc&select=${SELECT_AGENDAMENTO}`,
    ));
  }

  async function agendamentosParaRetorno(clinicaId, inicioISO) {
    return dbTodos(
      `agendamentos?clinica_id=eq.${clinicaId}&status=in.(agendado,concluido,fiado)&data_hora=gte.${encodeURIComponent(inicioISO)}`
      + '&paciente_id=not.is.null&order=id.asc&select=id,paciente_id,data_hora,status,tipo_registro,observacoes',
    );
  }

  /** Como a consulta está neste instante: ela pode ter mudado depois que a rodada começou. */
  async function agendamentoAgora(clinicaId, id) {
    const linhas = await db(`agendamentos?id=eq.${id}&clinica_id=eq.${clinicaId}&select=status,data_hora,paciente_id,updated_at`);
    return linhas?.[0] || null;
  }

  /** Consultas que já tiveram lembrete, pelo serviço (chave antiga, sem a data) ou pela clínica (`lembretes_agenda`), e quando. */
  async function lembretesEnviados(clinicaId, consultas, horasDaMarca) {
    const vistos = new Map();
    const anotar = (id, feitaEm, dataHora) => {
      if (marcaVale(feitaEm, dataHora, horasDaMarca)) vistos.set(id, Math.max(vistos.get(id) || 0, Date.parse(feitaEm)));
    };
    for (let i = 0; i < consultas.length; i += 100) {
      const bloco = consultas.slice(i, i + 100);
      const quando = new Map(bloco.map((ag) => [String(ag.id), ag.data_hora]));
      const marcas = await db(
        `lembretes_agenda?canal=in.(whatsapp,manual)&agendamento_id=in.(${bloco.map((ag) => ag.id).join(',')})&select=agendamento_id,enviado_em`,
      );
      const antigas = await db(
        `whatsapp_envios?clinica_id=eq.${clinicaId}&status=neq.falha&chave=in.(${naLista(bloco.map((ag) => `lembrete:${ag.id}`))})&select=chave,created_at`,
      );
      for (const m of marcas || []) anotar(String(m.agendamento_id), m.enviado_em, quando.get(String(m.agendamento_id)));
      for (const e of antigas || []) {
        const id = String(e.chave).slice('lembrete:'.length);
        anotar(id, e.created_at, quando.get(id));
      }
    }
    return vistos;
  }

  async function marcarLembrete(clinicaId, agendamentoId) {
    await db('lembretes_agenda?on_conflict=agendamento_id,canal', {
      method: 'POST',
      body: {
        agendamento_id: agendamentoId,
        clinica_id: Number(clinicaId),
        canal: 'whatsapp',
        enviado_em: new Date().toISOString(),
      },
      prefer: 'resolution=merge-duplicates',
    });
  }

  // ------------------------------------------------------------- pacientes
  /** `dias` em MM-DD. O PostgREST não filtra pelo dia do mês: a escolha é feita aqui. */
  async function aniversariantes(clinicaId, dias) {
    const pacientes = await dbTodos(
      `pacientes?clinica_id=eq.${clinicaId}&data_nascimento=not.is.null&telefone=not.is.null&order=id.asc&select=id,nome,telefone,data_nascimento`,
    );
    return pacientes.filter((p) => dias.includes(String(p.data_nascimento).slice(5, 10)));
  }

  async function pacientesPorIds(clinicaId, ids) {
    const unicos = [...new Set((ids || []).filter(Boolean).map(String))];
    if (!unicos.length) return [];
    return (await db(`pacientes?id=in.(${unicos.join(',')})&telefone=not.is.null&select=id,nome,telefone`)) || [];
  }

  return {
    modalidade: 'nuvem',
    configurado,
    agendadorAtivo: configurado,
    verificar: async () => {},
    clinicaExiste,
    clinica,
    configAutomacoes,
    aceitaEscrita,
    salvarMensagem,
    listarMensagens,
    listarConversas,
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
    porEmDia: async () => {}, // aqui a leitura já é a da nuvem
    agendamentoAgora,
    lembretesEnviados,
    marcarLembrete,
    aniversariantes,
    pacientesPorIds,
  };
}
