'use strict';

const log = require('./log.cjs');

/**
 * Reserva de mensagem do WhatsApp na nuvem.
 *
 * Cada computador com o WhatsApp ligado tem o próprio agendador. Quem decide
 * qual deles manda é a chave única de `whatsapp_envios` (e a situação de
 * `whatsapp_agendadas`) no banco da nuvem: o primeiro que grava, manda.
 *
 * Sem resposta da nuvem a mensagem espera, a não ser que só este computador
 * venha mandando mensagens desta clínica: aí não há com quem repetir.
 *
 * `{ espere: true, motivo }` quer dizer que nada sai agora:
 *   sem_nuvem  a nuvem não respondeu e pode haver outro computador mandando
 *   login      ninguém entrou no Ortus neste computador
 *   permissao  quem entrou não tem Agenda nem Ficha nesta clínica
 *   consulta   assinatura em modo de consulta
 */

const TEMPO_LIMITE_MS = 8_000;
const TRINTA_DIAS_MS = 30 * 86_400_000;
const UM_DIA_MS = 86_400_000;
/** Depois de um pedido sem resposta, as próximas reservas não esperam o tempo limite de novo. */
const PAUSA_SEM_NUVEM_MS = 30_000;
const VALIDADE_DO_HISTORICO_MS = 60_000;
/** O que o serviço pode gravar junto com a reserva. */
const CAMPOS_DO_ENVIO = ['tipo', 'paciente_id', 'nome', 'telefone', 'texto'];

/** Por que a nuvem recusou, ou null quando ela só não respondeu direito (fora do ar, sobrecarregada). */
function motivoDaRecusa(err) {
  if (err.status === 402) return 'consulta';
  if (err.status === 401 || err.status === 403) return 'permissao';
  return null;
}

/** O pedido chegou e o problema é deste registro, não da ligação com a nuvem. */
const recusouORegistro = (err) => err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status) && !motivoDaRecusa(err);

function criarReservaWhatsapp({ banco, obterConfig, sessaoAtual, buscar = fetch }) {
  const tagDoId = (id) => Math.floor(-Number(id) / 256) % 4096;
  const feitoAqui = (linha) => Number(linha.id) < 0 && tagDoId(linha.id) === banco.tagMaquina;

  /** Pedidos que a nuvem pode ter recebido sem a resposta chegar aqui: clínica e chave → número da reserva. */
  const semResposta = new Map();
  /** Clínica → { em, sozinho }. Só é consultado sem a nuvem, uma vez por minuto. */
  const historico = new Map();
  /** Clínica → último motivo de recusa que já foi para o log. */
  const recusas = new Map();
  let semNuvemAte = 0;

  function enviosDesde(clinicaId, ms) {
    return banco.consultar('whatsapp_envios', {
      filtros: [
        { col: 'clinica_id', op: 'eq', valor: Number(clinicaId) },
        { col: 'created_at', op: 'gte', valor: new Date(Date.now() - ms).toISOString() },
      ],
    });
  }

  function soEsteComputadorManda(clinicaId) {
    const guardado = historico.get(clinicaId);
    if (guardado && Date.now() - guardado.em < VALIDADE_DO_HISTORICO_MS) return guardado.sozinho;
    const recentes = enviosDesde(clinicaId, TRINTA_DIAS_MS);
    const sozinho = recentes.length > 0 && recentes.every(feitoAqui);
    historico.set(clinicaId, { em: Date.now(), sozinho });
    return sozinho;
  }

  async function pedir(sessao, metodo, caminho, corpo, prefer) {
    const { url, anonKey } = obterConfig();
    const resposta = await buscar(`${url}/rest/v1/${caminho}`, {
      method: metodo,
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${sessao.access_token}`,
        'Content-Type': 'application/json',
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(corpo ? { body: JSON.stringify(corpo) } : {}),
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    const texto = await resposta.text();
    let dados = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      /* resposta que não é do banco: vale o status */
    }
    if (!resposta.ok) {
      throw Object.assign(new Error(`reserva: ${resposta.status} ${dados?.code || ''}`.trim()), { status: resposta.status, codigo: String(dados?.code || '') });
    }
    return Array.isArray(dados) ? dados : [];
  }

  /**
   * `naNuvem` quando ela responde. Sem resposta, `aqui` se ninguém mais pode
   * mandar a mesma mensagem; senão, espera a próxima rodada.
   */
  async function decidir(clinicaId, naNuvem, aqui, { soDaqui = () => false } = {}) {
    const { situacao, sessao } = await sessaoAtual();
    if (!sessao) return { espere: true, motivo: 'login' };
    if (situacao !== 'sem_rede' && Date.now() >= semNuvemAte) {
      try {
        const resposta = await comLoginEmDia(sessao, naNuvem);
        recusas.delete(clinicaId);
        return resposta;
      } catch (err) {
        const motivo = motivoDaRecusa(err);
        if (motivo) {
          // O agendador volta a cada minuto: a mesma recusa entra no log uma vez.
          if (recusas.get(clinicaId) !== motivo) log.aviso('whatsapp: reserva recusada pela nuvem', err.message);
          recusas.set(clinicaId, motivo);
          return { espere: true, motivo };
        }
        if (recusouORegistro(err)) {
          // Um registro que o banco não aceita não pode segurar as outras mensagens.
          log.aviso('whatsapp: a nuvem não aceitou esta reserva', err.message);
          return { id: null, reservada: false };
        }
        semNuvemAte = Date.now() + PAUSA_SEM_NUVEM_MS;
      }
    }
    return soDaqui() || soEsteComputadorManda(clinicaId) ? aqui() : { espere: true, motivo: 'sem_nuvem' };
  }

  /** Com o relógio do computador atrasado o login vence antes do que parece: renova uma vez e repete. */
  async function comLoginEmDia(sessao, naNuvem) {
    try {
      return await naNuvem(sessao);
    } catch (err) {
      if (err.status !== 401) throw err;
      const { situacao, sessao: nova } = await sessaoAtual({ forcar: true });
      if (!nova || situacao === 'sem_rede') throw err;
      return naNuvem(nova);
    }
  }

  function numeroLivre() {
    let id = banco.novoId('whatsapp_envios', banco.tagMaquina);
    while (banco.obter('whatsapp_envios', id)) id = banco.novoId('whatsapp_envios', banco.tagMaquina);
    return id;
  }

  /** @returns {Promise<{ id: number|null } | { espere: true, motivo: string }>} `id: null` = outro já tem esta mensagem. */
  function reservarEnvio(clinicaId, chave, dados = {}) {
    const clinica = Number(clinicaId);
    const daqui = () => banco.consultar('whatsapp_envios', {
      filtros: [{ col: 'clinica_id', op: 'eq', valor: clinica }, { col: 'chave', op: 'eq', valor: chave }], limite: 1,
    })[0];
    if (!chave || daqui()) return Promise.resolve({ id: null });

    const marca = `${clinica}:${chave}`;
    const jaPedida = semResposta.has(marca);
    // O número é o mesmo nas duas pontas e se repete na nova tentativa: é por ele que se reconhece a própria reserva.
    let id = semResposta.get(marca) ?? numeroLivre();
    const linha = { id, clinica_id: clinica, chave, status: 'enviando' };
    for (const campo of CAMPOS_DO_ENVIO) if (dados[campo] !== null && dados[campo] !== undefined) linha[campo] = dados[campo];

    async function naNuvem(sessao) {
      const incluir = async (corpo, tentativas = 3) => {
        try {
          return await pedir(sessao, 'POST', 'whatsapp_envios?on_conflict=clinica_id,chave', corpo, 'resolution=ignore-duplicates,return=representation');
        } catch (err) {
          const mudou = { ...corpo };
          // O número é de outro registro, feito em outro computador: a própria reserva pararia antes, na chave da mensagem.
          if (err.codigo === '23505') mudou.id = id = numeroLivre();
          // Paciente cadastrado agora, que ainda não subiu: o registro vai sem a ligação com ele.
          else if (err.codigo === '23503' && corpo.paciente_id) delete mudou.paciente_id;
          else throw err;
          if (tentativas === 1) throw err;
          return incluir(mudou, tentativas - 1);
        }
      };
      let minha;
      try {
        [minha] = await incluir(linha);
      } catch (err) {
        if (!err.status) semResposta.set(marca, id);
        throw err;
      }
      if (minha) {
        semResposta.delete(marca);
        banco.aplicarRemoto('whatsapp_envios', minha);
        return { id: minha.id };
      }
      let dona = null;
      try {
        [dona] = await pedir(sessao, 'GET', `whatsapp_envios?clinica_id=eq.${clinica}&chave=eq.${encodeURIComponent(chave)}&limit=1`);
      } catch (err) {
        // Sem ter pedido antes, a reserva só pode ser de outro.
        if (!jaPedida) return { id: null };
        throw err;
      }
      semResposta.delete(marca);
      if (dona) banco.aplicarRemoto('whatsapp_envios', dona);
      return { id: jaPedida && dona && String(dona.id) === String(id) ? dona.id : null };
    }

    return decidir(clinica, naNuvem, () => {
      if (daqui()) return { id: null };
      semResposta.delete(marca);
      return { id: banco.gravar('whatsapp_envios', 'insert', linha).id };
    });
  }

  /** @returns {Promise<{ reservada: boolean } | { espere: true, motivo: string }>} */
  function reservarAgendada(clinicaId, id) {
    const clinica = Number(clinicaId);
    const daqui = banco.obter('whatsapp_agendadas', id);
    if (daqui?.status !== 'pendente' || Number(daqui.clinica_id) !== clinica) return Promise.resolve({ reservada: false });
    // Agendada aqui e ainda não enviada para a nuvem: nenhum outro computador sabe dela.
    const aindaNaoSubiu = () => banco.pendenciasDe('whatsapp_agendadas', id).some((p) => p.op === 'insert');

    async function naNuvem(sessao) {
      const alvo = `whatsapp_agendadas?id=eq.${encodeURIComponent(id)}`;
      const [minha] = await pedir(sessao, 'PATCH', `${alvo}&status=eq.pendente`, { status: 'enviando' }, 'return=representation');
      if (minha) {
        banco.aplicarRemoto('whatsapp_agendadas', minha);
        return { reservada: true };
      }
      const [deLa] = await pedir(sessao, 'GET', `${alvo}&limit=1`);
      if (deLa) {
        // Outro computador pegou, ou alguém cancelou. O que foi mudado aqui e ainda não subiu continua valendo.
        if (!banco.temPendencia('whatsapp_agendadas', id)) banco.aplicarRemoto('whatsapp_agendadas', deLa);
        return { reservada: false };
      }
      // Sobe em segundos e sai na próxima rodada, pela nuvem.
      if (aindaNaoSubiu()) return { reservada: false };
      return { espere: true, motivo: 'permissao' };
    }

    return decidir(clinica, naNuvem, () => {
      // Pode ter sido cancelada na tela enquanto a nuvem era consultada.
      if (banco.obter('whatsapp_agendadas', id)?.status !== 'pendente') return { reservada: false };
      banco.gravar('whatsapp_agendadas', 'update', { status: 'enviando' }, id);
      return { reservada: true };
    }, { soDaqui: aindaNaoSubiu });
  }

  /** Outro computador (ou o servidor) também mandou mensagem automática desta clínica nas últimas 24 horas? */
  function outroComputadorManda(clinicaId) {
    return enviosDesde(clinicaId, UM_DIA_MS).some((linha) => !feitoAqui(linha));
  }

  return { reservarEnvio, reservarAgendada, outroComputadorManda };
}

module.exports = { criarReservaWhatsapp };
