import {
  FRASE_TELEFONE,
  TIPOS_DE_HORARIO,
  agendadaPronta,
  aplicarVariaveis,
  avisoDeMudanca,
  chaveConfirmacao,
  chaveDoPaciente,
  chaveLembrete,
  comHorarioDoTexto,
  copiaAtrasada,
  dentroDaJanela,
  depoisDaFalha,
  digitosTelefone,
  dizOHorario,
  doPaciente,
  ehConsulta,
  fusoValido,
  inicioDoDia,
  jaSabeDoHorario,
  marcaDeOutraPessoa,
  marcaDeOutroHorario,
  modeloDaMudanca,
  noFuso,
  numeroNaoRecebe,
  primeiroNome,
  proximaTentativa,
  separarChave,
  telefoneParaGuardar,
  ultimaMensagem,
} from './regras.mjs';

/**
 * Mensagens agendadas e automáticas de uma clínica. Não conhece o navegador nem
 * o banco: recebe `repositorio` (nuvem ou computador) e `enviar`.
 *
 * Toda automática segue o mesmo caminho: listar os candidatos, tirar os que já
 * têm envio, limitar, reservar, mandar e anotar. O limite vem DEPOIS de tirar os
 * que já foram: senão os primeiros da lista ocupariam o lugar dos outros para
 * sempre. A reserva vem ANTES de mandar e é única no banco: com dois
 * computadores ligados, só um consegue.
 *
 * Confirmação, mudança de horário e lembrete dizem o dia e a hora da consulta, e
 * andam juntos: a última que o paciente recebeu tem de estar certa, e ele não
 * recebe duas que dizem a mesma coisa.
 */

/** Por etapa e por rodada: cada envio espera alguns segundos, e as outras clínicas também esperam a vez. */
const POR_RODADA = 10;
const AGENDADAS_POR_RODADA = 20;
/** Pacientes lidos por vez: o convite de retorno olha meses de agenda. */
const BLOCO = 50;
/** Um registro que o banco recusa não segura os outros. Três seguidos já é o banco, não o registro. */
const RECUSAS_SEGUIDAS = 3;
const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const DIA = 24 * HORA;
const FRASE_PADRAO = 'Não foi possível enviar.';

const iso = (ms) => new Date(ms).toISOString();
const limitar = (valor, padrao, minimo, maximo) => Math.min(Math.max(Number(valor) || padrao, minimo), maximo);
const horasDoLembrete = (regra) => limitar(regra.horasAntes, 24, 1, 72);
/** Envios de uma lista, separados pela consulta que está na chave. */
function porConsulta(envios) {
  const mapa = new Map();
  for (const linha of envios) {
    const id = String(linha.chave).split(':')[1];
    if (!mapa.has(id)) mapa.set(id, []);
    mapa.get(id).push(linha);
  }
  return mapa;
}
const bissexto = (ano) => (ano % 4 === 0 && ano % 100 !== 0) || ano % 400 === 0;

/**
 * @param {object} ctx
 * @param {object} ctx.repositorio            contrato em repositorio.mjs
 * @param {(c: object, telefone: string, texto: string) => Promise<void>} ctx.enviar  lança quando a mensagem não saiu
 * @param {(err: unknown) => string} [ctx.fraseDaFalha]  a frase que vai para o histórico, que a clínica lê
 * @param {(clinicaId: string, etapa: string, err: unknown) => void} [ctx.registrar]
 * @param {() => number} [ctx.agora]
 * @param {(ms: number) => Promise<void>} [ctx.pausa]
 */
export function criarAgendador({
  repositorio,
  enviar,
  fraseDaFalha = () => FRASE_PADRAO,
  registrar = () => {},
  agora = () => Date.now(),
  pausa = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  function variaveis(c, paciente, ag) {
    return {
      paciente_nome: primeiroNome(paciente?.nome),
      clinica_nome: c.clinica.nome,
      clinica_telefone: c.clinica.telefone,
      ...(ag ? {
        data_consulta: new Date(ag.data_hora).toLocaleDateString('pt-BR', { timeZone: c.fuso, day: '2-digit', month: '2-digit' }),
        hora_consulta: new Date(ag.data_hora).toLocaleTimeString('pt-BR', { timeZone: c.fuso, hour: '2-digit', minute: '2-digit' }),
        procedimento: ag.procedimento || '',
      } : {}),
    };
  }

  /** null quando saiu; senão, a frase da falha. */
  async function mandar(c, telefone, texto, rotulo) {
    if (!digitosTelefone(telefone)) return FRASE_TELEFONE;
    try {
      await enviar(c, telefone, texto);
      return null;
    } catch (err) {
      registrar(c.id, rotulo, err);
      return fraseDaFalha(err) || FRASE_PADRAO;
    }
  }

  /** Devolve uma função que reserva e conta as recusas seguidas. `undefined` = o banco recusou só este registro. */
  function reservas(c, rotulo) {
    let recusas = 0;
    return async (pedir) => {
      try {
        const resposta = await pedir();
        recusas = 0;
        return resposta;
      } catch (err) {
        recusas += 1;
        if (err?.espere || recusas === RECUSAS_SEGUIDAS) throw err;
        registrar(c.id, `${rotulo}: reserva recusada`, err);
        return undefined;
      }
    };
  }

  /** O envio já terminou: uma piscada da rede não pode deixar o histórico sem o resultado. */
  async function anotar(c, rotulo, gravar) {
    for (let volta = 1; ; volta += 1) {
      try {
        await gravar();
        return;
      } catch (err) {
        if (volta === 3) {
          registrar(c.id, `${rotulo}: resultado não anotado`, err);
          return;
        }
        await pausa(volta * 2_000);
      }
    }
  }

  /**
   * Manda, na ordem recebida, o que ainda não foi.
   *
   * @param {Array<{ base: string, paciente?: object, pacienteId?: string, texto?: string, ag?: object }>} candidatos
   * @param {{ desde?: number, envios?: object[], maximo?: number, situacoes?: string[], completar?: Function, depois?: Function }} opcoes
   *   `desde`      até onde olhar no histórico para saber o que já foi
   *   `envios`     o histórico, quando quem chama já leu
   *   `situacoes`  relê a consulta na hora: remarcada, cancelada, apagada ou com outro paciente no meio da rodada não recebe
   *   `completar`  preenche paciente e texto de um bloco de candidatos
   * @returns {Promise<{ sobrou: boolean, esperando: boolean }>} alguém não coube nesta rodada; alguém aguarda nova tentativa
   */
  async function despachar(c, tipo, candidatos, { desde, envios, maximo = POR_RODADA, situacoes, completar = async (bloco) => bloco, depois }) {
    if (!candidatos.length) return { sobrou: false, esperando: false };
    const porBase = new Map();
    for (const linha of envios || await repositorio.enviosDoTipo(c.id, tipo, iso(desde))) {
      const [base] = separarChave(linha.chave);
      if (!porBase.has(base)) porBase.set(base, []);
      porBase.get(base).push(linha);
    }
    let esperando = false;
    const prontos = [];
    for (const x of candidatos) {
      const tentativa = proximaTentativa(x.base, porBase.get(x.base), agora());
      if (tentativa?.espera) esperando = true;
      if (tentativa?.chave) prontos.push({ ...x, chave: tentativa.chave });
      if (tentativa && x.ag) c.cuidadas.add(String(x.ag.id));
    }

    let feitos = 0;
    let mexida = false;
    const reservar = reservas(c, tipo);
    for (let i = 0; i < prontos.length; i += BLOCO) {
      for (const x of await completar(prontos.slice(i, i + BLOCO))) {
        const telefone = String(x.paciente?.telefone || '').trim();
        if (!telefone) continue;
        if (feitos >= maximo || !(await c.ligado())) return { sobrou: true, esperando };
        if (situacoes) {
          // Computador que acabou de acordar tem a agenda de horas atrás: antes da primeira da rodada, põe em dia.
          c.emDia ??= repositorio.porEmDia();
          await c.emDia;
          const hoje = await repositorio.agendamentoAgora(c.id, x.ag.id);
          if (!hoje || !situacoes.includes(hoje.status) || Date.parse(hoje.data_hora) !== Date.parse(x.ag.data_hora)) continue;
          if (hoje.paciente_id && String(hoje.paciente_id) !== String(x.paciente.id)) continue;
          // Mexeram nela, e a cópia daqui não sabia: a chave que outro computador já pode ter usado é outra. Decide de novo
          // na próxima rodada, com a agenda em dia.
          if (hoje.updated_at && Date.parse(hoje.updated_at) !== Date.parse(x.ag.updated_at)) { mexida = true; continue; }
        }
        const reserva = await reservar(() => repositorio.reservarEnvio(c.id, x.chave, {
          tipo,
          paciente_id: x.paciente.id || null,
          nome: x.paciente.nome || null,
          telefone: telefoneParaGuardar(telefone),
          texto: x.texto,
        }));
        if (!reserva) continue; // outro computador chegou antes, ou o banco recusou
        feitos += 1;
        const falha = await mandar(c, telefone, x.texto, tipo);
        if (falha) esperando = true;
        await anotar(c, tipo, () => repositorio.concluirEnvio(reserva.id, falha));
        if (!falha && depois) await anotar(c, tipo, () => depois(x));
      }
    }
    return { sobrou: mexida, esperando };
  }

  const deConsulta = (c, ag, texto, base) => ({
    base, ag, paciente: ag.paciente || {}, texto: aplicarVariaveis(texto, variaveis(c, ag.paciente, ag)),
  });

  // -------------------------------------------------------------------
  // Etapas
  // -------------------------------------------------------------------

  async function agendadas(c) {
    let feitas = 0;
    let espera = null;
    const reservar = reservas(c, 'agendada');
    for (const item of await repositorio.agendadasPendentes(c.id, iso(agora()))) {
      if (!agendadaPronta(item, agora())) continue;
      if (feitas >= AGENDADAS_POR_RODADA || !(await c.ligado())) break;
      let reservada = false;
      try {
        reservada = await reservar(() => repositorio.reservarAgendada(c.id, item.id));
      } catch (err) {
        // Uma que espera a nuvem não segura a que foi agendada agora neste computador.
        if (!err?.espere) throw err;
        espera = err;
      }
      if (!reservada) continue;
      feitas += 1;
      const falha = await mandar(c, item.telefone, aplicarVariaveis(item.texto, variaveis(c, item)), 'agendada');
      await anotar(c, 'agendada', () => repositorio.concluirAgendada(item.id, falha ? depoisDaFalha(item, falha) : { status: 'enviada', erro: null }));
    }
    if (espera) throw espera;
  }

  /** As mensagens de horário dos últimos dias, por consulta. Uma leitura por rodada serve à confirmação e ao lembrete. */
  async function historicoRecente(c) {
    c.historico ??= porConsulta(await repositorio.enviosDoTipo(c.id, TIPOS_DE_HORARIO, iso(agora() - 5 * DIA)));
    return c.historico;
  }

  /**
   * A consulta mudou de horário depois de uma mensagem: sai outra, com o horário
   * novo e a frase de que ele mudou. Não espera a véspera: o paciente tem na mão
   * um horário que não vale mais.
   */
  async function mudanca(c) {
    if (!c.cfg.confirmacao?.ativo && !c.cfg.lembrete?.ativo) return;
    // De hora em hora olha as mudanças dos últimos dias, ou desde a última vez que olhou, se faz mais tempo. Ao abrir,
    // as do último mês: a clínica pode voltar do recesso, com a agenda remarcada de casa e o programa fechado. No resto
    // do tempo, só as de agora há pouco e as que ainda esperam.
    const { completa, espera = Infinity } = c.memoria.mudancas || {};
    const tudo = !completa || agora() >= completa;
    const desde = !completa ? agora() - 30 * DIA
      : tudo ? Math.min(agora() - 4 * DIA, completa - 2 * HORA) : Math.min(agora() - 30 * MINUTO, espera);
    // Sem ninguém logado, ou sem a nuvem, a agenda daqui pode ser de antes do recesso: a olhada longa só conta com ela em dia.
    const emDia = !tudo || await (c.emDia ??= repositorio.porEmDia()) !== false;
    const mudadas = await repositorio.agendamentosMudados(c.id, iso(desde), iso(agora()));
    const historico = porConsulta(await repositorio.enviosDasConsultas(c.id, mudadas));
    const linhasDe = (ag) => historico.get(String(ag.id)) || [];
    const chavesDe = (ag) => linhasDe(ag).map((linha) => linha.chave);
    // Freio: este horário já foi avisado daqui, e ninguém mandou outra desta consulta depois. Sem a nuvem, a mensagem é
    // anotada com a hora do computador; com ele atrasado, ela parece mais velha que a anterior e sairia de novo sem parar.
    const avisadas = c.memoria.avisadas ??= new Map();
    const jaAvisei = (ag) => {
      const minha = avisadas.get(String(ag.id));
      return minha?.data_hora === Date.parse(ag.data_hora) && chavesDe(ag).every((chave) => minha.chaves.includes(chave));
    };
    const avisar = mudadas
      .filter((ag) => !jaAvisei(ag))
      .map((ag) => {
        const { data_consulta, hora_consulta } = variaveis(c, null, ag);
        const linhas = comHorarioDoTexto(doPaciente(linhasDe(ag), ag), ag, c.cfg, { data_consulta, hora_consulta });
        const aviso = avisoDeMudanca(ag, linhas, agora());
        return { ag, pacienteId: ag.paciente_id, espera: aviso?.espera, base: aviso?.base && chaveDoPaciente(aviso.base, linhasDe(ag), ag) };
      })
      .filter((x) => x.base || x.espera);
    for (const x of avisar) if (x.espera) c.cuidadas.add(String(x.ag.id));
    const guardar = (abertas) => {
      c.memoria.mudancas = {
        completa: tudo && emDia ? agora() + HORA : completa,
        espera: abertas ? Math.min(...avisar.map((x) => Date.parse(x.ag.updated_at || '') || desde)) : Infinity,
      };
    };
    guardar(avisar.length > 0); // se a reserva for recusada o envio para aqui, e a próxima rodada não precisa olhar o mês de novo

    // Na véspera ela vale como o lembrete, e a Agenda fica sabendo.
    const vespera = c.cfg.lembrete?.ativo ? horasDoLembrete(c.cfg.lembrete) * HORA : 0;
    const { sobrou, esperando } = await despachar(c, 'mudanca', avisar.filter((x) => x.base), {
      envios: [...historico.values()].flat(),
      situacoes: ['agendado'],
      completar: (bloco) => comCadastro(c, modeloDaMudanca(c.cfg.confirmacao), bloco),
      depois: async (x) => {
        avisadas.set(String(x.ag.id), { data_hora: Date.parse(x.ag.data_hora), chaves: [...chavesDe(x.ag), x.chave] });
        if (Date.parse(x.ag.data_hora) - agora() <= vespera) await repositorio.marcarLembrete(c.id, x.ag.id);
      },
    });
    guardar(sobrou || esperando || avisar.some((x) => x.espera));
  }

  async function confirmacao(c, regra) {
    const ligadaEm = Date.parse(regra.desde || '');
    if (!ligadaEm) return;
    const desde = Math.max(ligadaEm, agora() - 48 * HORA);
    const lista = await repositorio.agendamentosParaConfirmacao(c.id, iso(desde), iso(agora()));
    if (!lista.length) return;
    const historico = await historicoRecente(c);
    // Quem já recebeu uma mensagem desta consulta não é mais novidade: se o horário mudou, é a etapa de cima.
    const linhasDe = (ag) => historico.get(String(ag.id));
    const novas = lista.filter((ag) => ehConsulta(ag) && !ultimaMensagem(doPaciente(linhasDe(ag), ag)));
    await despachar(
      c, 'confirmacao',
      novas.map((ag) => deConsulta(c, ag, regra.texto, chaveDoPaciente(chaveConfirmacao(ag), linhasDe(ag), ag))),
      { envios: [...historico.values()].flat(), situacoes: ['agendado'] },
    );
  }

  async function lembrete(c, regra) {
    const horas = horasDoLembrete(regra);
    const lista = (await repositorio.agendamentosParaLembrete(c.id, iso(agora() + 30 * MINUTO), iso(agora() + horas * HORA))).filter(ehConsulta);
    if (!lista.length) return;
    // Também conta o lembrete que a clínica mandou pela Agenda.
    const marcas = await repositorio.lembretesEnviados(c.id, lista.map(({ id, data_hora }) => ({ id, data_hora })), Math.max(horas, 48));
    const historico = await historicoRecente(c);
    const semHorario = !dizOHorario(regra.texto);
    const faltam = lista.filter((ag) => {
      const id = String(ag.id);
      if (c.cuidadas.has(id)) return false;
      const linhas = doPaciente(historico.get(id), ag);
      const ultima = ultimaMensagem(linhas);
      if (jaSabeDoHorario(ag, ultima, horas, semHorario) || copiaAtrasada(ag, ultima) || numeroNaoRecebe(ag, linhas, horas)) return false;
      return !marcas.has(id) || marcaDeOutroHorario(marcas.get(id), ag, ultima) || marcaDeOutraPessoa(marcas.get(id), ag, historico.get(id));
    });
    await despachar(
      c, 'lembrete',
      faltam.map((ag) => deConsulta(c, ag, regra.texto, chaveDoPaciente(chaveLembrete(ag), historico.get(String(ag.id)), ag))),
      { envios: [...historico.values()].flat(), situacoes: ['agendado'], depois: (x) => repositorio.marcarLembrete(c.id, x.ag.id) },
    );
  }

  async function posConsulta(c, regra) {
    const ligadaEm = Date.parse(regra.desde || '');
    if (!ligadaEm) return;
    const ate = agora() - limitar(regra.horasDepois, 2, 1, 72) * HORA;
    const de = Math.max(ligadaEm, ate - 48 * HORA);
    if (de >= ate) return;
    const lista = await repositorio.agendamentosParaPosConsulta(c.id, iso(de), iso(ate));
    await despachar(
      c, 'pos_consulta',
      lista.filter(ehConsulta).map((ag) => deConsulta(c, ag, regra.texto, `pos_consulta:${ag.id}`)),
      { desde: agora() - 7 * DIA, situacoes: ['concluido', 'fiado'] },
    );
  }

  async function aniversario(c, regra) {
    if (c.hoje.hm < (regra.hora || '09:00')) return;
    // A lista do dia é lida uma vez por hora; quem já recebeu está no histórico.
    const guardada = c.memoria.aniversariantes;
    if (guardada?.dia !== c.hoje.dia || agora() - guardada.em > HORA) {
      const dias = [`${c.hoje.mes}-${c.hoje.diaMes}`];
      // Quem nasceu em 29 de fevereiro recebe no dia 28 quando o ano não é bissexto.
      if (dias[0] === '02-28' && !bissexto(c.hoje.ano)) dias.push('02-29');
      c.memoria.aniversariantes = { dia: c.hoje.dia, em: agora(), lista: await repositorio.aniversariantes(c.id, dias) };
    }
    await despachar(
      c, 'aniversario',
      c.memoria.aniversariantes.lista.map(({ id }) => ({ base: `aniversario:${id}:${c.hoje.ano}`, pacienteId: id })),
      // Relê na hora: o cadastro pode ter sido corrigido ou apagado depois que a lista foi lida.
      { desde: agora() - 2 * DIA, completar: (bloco) => comCadastro(c, regra.texto, bloco) },
    );
  }

  /** Preenche paciente e texto com o cadastro de agora. Quem não existe mais fica sem telefone, e não recebe. */
  async function comCadastro(c, texto, bloco) {
    const pacientes = new Map((await repositorio.pacientesPorIds(c.id, bloco.map((x) => x.pacienteId))).map((p) => [String(p.id), p]));
    return bloco.map((x) => {
      const paciente = pacientes.get(String(x.pacienteId)) || {};
      return { ...x, paciente, texto: aplicarVariaveis(texto, variaveis(c, paciente, x.ag)) };
    });
  }

  async function retorno(c, regra) {
    const meses = limitar(regra.meses, 6, 1, 36);
    const limiteDia = limitar(regra.limiteDia, 20, 1, 100);
    const marca = `${c.hoje.dia} ${meses} ${limiteDia}`;
    const guardado = c.memoria.retorno;
    if (guardado?.marca === marca && agora() < guardado.ate) return;
    const descansar = (ate) => { c.memoria.retorno = { marca, ate }; };

    // O limite do dia é contado no histórico: reiniciar o programa não zera, e outro computador também conta.
    const feitosHoje = await repositorio.contarEnvios(c.id, 'retorno', inicioDoDia(new Date(agora()), c.fuso).toISOString());
    if (feitosHoje >= limiteDia) {
      descansar(agora() + HORA);
      return;
    }
    const corte = new Date(agora());
    corte.setMonth(corte.getMonth() - meses);
    const inicio = new Date(corte);
    inicio.setMonth(inicio.getMonth() - 12);
    const ultima = new Map();
    for (const ag of (await repositorio.agendamentosParaRetorno(c.id, inicio.toISOString())).filter(ehConsulta)) {
      const atual = ultima.get(ag.paciente_id);
      if (!atual || Date.parse(ag.data_hora) > Date.parse(atual.data_hora)) ultima.set(ag.paciente_id, ag);
    }
    const alvos = [...ultima.values()].filter((ag) => ag.status !== 'agendado' && Date.parse(ag.data_hora) <= corte.getTime());

    const { sobrou, esperando } = await despachar(
      c, 'retorno',
      alvos.map((ag) => ({ base: `retorno:${ag.paciente_id}:${ag.id}`, pacienteId: ag.paciente_id })),
      {
        desde: inicio.getTime(),
        maximo: Math.min(POR_RODADA, limiteDia - feitosHoje),
        completar: (bloco) => comCadastro(c, regra.texto, bloco),
      },
    );
    // Ler meses de agenda a cada minuto pesa: sem mais ninguém hoje, só volta a olhar amanhã.
    if (!sobrou) descansar(esperando ? agora() + 10 * MINUTO : Infinity);
  }

  const AUTOMATICAS = { confirmacao, lembrete, pos_consulta: posConsulta, aniversario, retorno };

  /** Envio que ficou no meio porque o programa fechou: aparece como falha, em vez de "Enviando" para sempre. */
  async function soltarPresas(id) {
    await repositorio.soltarPresas(id, iso(agora() - HORA));
  }

  /**
   * Uma rodada de uma clínica.
   *
   * @param {string} id
   * @param {{ ligado: () => boolean | Promise<boolean>, reserva?: { nome?: string, telefone?: string }, memoria?: object }} opcoes
   *   `ligado`   o WhatsApp da clínica continua conectado?
   *   `reserva`  nome e telefone do próprio WhatsApp, para quando o cadastro não tem
   *   `memoria`  objeto da clínica que sobrevive entre as rodadas
   * @returns {Promise<{ espera: string|null }>} por que nada saiu: 'consulta', 'permissao', 'login', 'sem_nuvem' ou null
   */
  async function processarClinica(id, { ligado, reserva = {}, memoria = {}, ...extra }) {
    // Assinatura em modo de consulta: nenhuma mensagem sai em nome da clínica, como nos lembretes do site.
    if ((await repositorio.aceitaEscrita(id)) !== true) return { espera: 'consulta' };
    const [dados, cfg] = await Promise.all([repositorio.clinica(id), repositorio.configAutomacoes(id)]);
    const fuso = fusoValido(dados?.fuso_horario);
    const c = {
      ...extra,
      id,
      ligado,
      memoria,
      fuso,
      cfg: cfg && typeof cfg === 'object' ? cfg : {},
      hoje: noFuso(new Date(agora()), fuso),
      clinica: { nome: dados?.nome || reserva.nome || '', telefone: dados?.telefone || reserva.telefone || '' },
      // Consultas que uma etapa desta rodada vai avisar: as de trás não mandam outra por cima.
      cuidadas: new Set(),
    };

    const etapas = [['envios interrompidos', () => soltarPresas(id)], ['agendadas', () => agendadas(c)]];
    if (dentroDaJanela(c.hoje.hm, c.cfg.janela)) {
      etapas.push(['mudança de horário', () => mudanca(c)]);
      for (const [nome, etapa] of Object.entries(AUTOMATICAS)) {
        const regra = c.cfg[nome];
        if (regra?.ativo && regra.texto) etapas.push([nome, () => etapa(c, regra)]);
      }
    }
    for (const [nome, etapa] of etapas) {
      if (!(await c.ligado())) break;
      try {
        await etapa();
      } catch (err) {
        // Sem a nuvem não dá para saber se outro computador já mandou: tudo fica para a próxima rodada.
        if (err?.espere) return { espera: err.motivo || 'sem_nuvem' };
        registrar(id, nome, err);
      }
    }
    return { espera: null };
  }

  return { processarClinica, soltarPresas };
}
