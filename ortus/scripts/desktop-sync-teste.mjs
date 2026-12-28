#!/usr/bin/env node
/**
 * Teste do motor de sincronização contra uma nuvem de mentira.
 *
 * A nuvem e os computadores estão em scripts/desktop-nuvem.mjs: o motor e o
 * SQLite são os de verdade.
 *
 * Cobre o que não dá para conferir só lendo o código: cópia inicial com
 * muitas linhas de mesmo carimbo, reenvio depois de queda de rede sem
 * duplicar, conflito entre dois computadores com as duas versões guardadas,
 * exclusão compartilhada, coluna que a nuvem tem e o espelho não, banco local
 * de versão anterior com a fila cheia, banco danificado, nuvem que ainda não
 * recebeu a atualização, relógio errado, várias pessoas no mesmo computador,
 * acesso retirado e quantos pedidos faz um computador parado.
 *
 * Não fala com a internet.
 *
 * Uso: node scripts/desktop-sync-teste.mjs   (roda junto do npm run desktop:teste)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  CLINICA, PESSOA, RECUSA_CONSULTA, check, conflitos, criarMaquina, esperar, micros, noPassado, noRegistro, novaPasta, paciente, pendentes, rodar, textoDeMicros, uuid,
} from './desktop-nuvem.mjs';

const require = createRequire(import.meta.url);
const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const Database = require('better-sqlite3');
const { criarBanco } = require(path.join(raiz, 'desktop', 'lib', 'sqlite.cjs'));
const { TABELAS, ORDEM_SYNC, sqlCriacao } = require(path.join(raiz, 'desktop', 'lib', 'esquema.cjs'));

// ------------------------------------------------------------------- cenários
async function cenarioCopiaInicial(nuvem) {
  // 1.203 pacientes com EXATAMENTE o mesmo carimbo: é o que a migration que
  // criou `updated_at` com DEFAULT now() deixou em toda linha que já existia.
  const mesmoCarimbo = nuvem.agora();
  for (let i = 1; i <= 1203; i += 1) nuvem.semear('pacientes', paciente(i), mesmoCarimbo);
  for (let i = 2001; i <= 2010; i += 1) nuvem.semear('pacientes', paciente(i));

  const a = criarMaquina(nuvem, 'a');
  nuvem.pedidos.length = 0;
  const estado = await Promise.race([a.ciclo(), esperar(20_000).then(() => ({ estado: 'TRAVOU' }))]);
  check('cópia inicial termina com 1.203 linhas de mesmo carimbo', estado.estado === 'sincronizado', estado.estado);
  check('cópia inicial traz todas as linhas', a.banco.contar('pacientes') === 1213, a.banco.contar('pacientes'));
  check('cópia inicial não fica em laço', nuvem.pedidosDe('pacientes').length <= 4, `${nuvem.pedidosDe('pacientes').length} pedidos`);

  nuvem.pedidos.length = 0;
  await a.ciclo();
  const ocioso = nuvem.pedidosDe('pacientes');
  const pergunta = nuvem.rotaDeNovidades ? nuvem.perguntas.at(-1).find((p) => p.tabela === 'pacientes') : ocioso[0];
  check('ciclo sem novidade não lê a tabela, ou lê uma vez só quando não dá para perguntar antes', ocioso.length === (nuvem.rotaDeNovidades ? 0 : 1), `${ocioso.length} pedidos`);
  check('ciclo sem novidade não baixa de novo o que já tem', JSON.stringify(pergunta?.filtros ?? null).includes('{"op":"and","valor":[{"col":"updated_at","op":"eq"'), JSON.stringify(pergunta?.filtros));

  // Internet lenta: 500 fichas de uma vez não chegam no tempo limite.
  nuvem.paginaQueCabe = 150;
  const lenta = criarMaquina(nuvem, 'lenta', null, PESSOA, { prazoMs: 1_500 });
  const devagar = await lenta.ciclo();
  nuvem.paginaQueCabe = Infinity;
  check('internet lenta: a página diminui sozinha e a clínica desce inteira', devagar.estado === 'sincronizado' && lenta.banco.contar('pacientes') === 1213, `${devagar.estado} ${lenta.banco.contar('pacientes')}`);

  // Posição guardada só com o carimbo, sem a chave.
  const b = criarMaquina(nuvem, 'b');
  b.banco.definirMeta('bootstrap_completo', '1');
  b.banco.definirPosicao('pacientes', { t: mesmoCarimbo, id: null });
  await b.ciclo();
  check('posição só com o carimbo não perde linha de mesmo carimbo', b.banco.contar('pacientes') === 1213, b.banco.contar('pacientes'));
  return { a, b };
}

/** Quais tabelas têm novidade, numa pergunta só: o que ela poupa, e o que não pode ficar para trás por causa dela. */
async function cenarioNovidades(nuvem) {
  const pc = criarMaquina(nuvem, 'parado');
  const TODAS = ORDEM_SYNC.filter((tabela) => !TABELAS[tabela].soInclui).length + 1; // e os avisos de exclusão
  const evolucao = (n, dono, carimbo) => nuvem.semear('paciente_evolucoes', { id: uuid(n), paciente_id: uuid(dono), texto: `Evolução ${n}` }, carimbo);
  /** Um ciclo, e o que a nuvem ouviu nele. */
  const ciclo = async () => {
    nuvem.chamadas = 0;
    nuvem.pedidos.length = 0;
    const { estado, agendaLida } = await pc.ciclo();
    return { estado, agendaLida, chamadas: nuvem.chamadas, lidas: nuvem.pedidos.map((p) => p.tabela) };
  };
  /** Com a rota, só o que tem novidade é lido. Sem ela, a pergunta falha e tudo é lido. */
  const leuSo = ({ chamadas, lidas }, ...tabelas) => (nuvem.rotaDeNovidades
    ? chamadas === 1 + tabelas.length && lidas.join() === tabelas.join()
    : chamadas === 1 + TODAS && new Set(lidas).size === TODAS);
  nuvem.semear('pacientes', paciente(9000));
  evolucao(9001, 9000);
  await pc.ciclo();

  let foi = await ciclo();
  check('parado: um pedido por ciclo, e a agenda conta como lida', leuSo(foi) && foi.estado === 'sincronizado' && foi.agendaLida, JSON.stringify(foi));
  const tarefa = nuvem.semear('tarefas', { id: uuid(9002), clinica_id: CLINICA, titulo: 'Ligar' });
  foi = await ciclo();
  check('novidade numa tabela: lê só ela', leuSo(foi, 'tarefas') && Boolean(pc.banco.obter('tarefas', tarefa.id)), JSON.stringify(foi));
  nuvem.tabelas.get('tarefas').delete(tarefa.id);
  nuvem.tabelas.get('sync_exclusoes').set('x9002', { id: 930001, tabela: 'tarefas', linha_id: tarefa.id, clinica_id: CLINICA, excluido_em: nuvem.agora() });
  foi = await ciclo();
  check('excluída em outro computador: lê só os avisos de exclusão', leuSo(foi, 'sync_exclusoes') && !pc.banco.obter('tarefas', tarefa.id), JSON.stringify(foi));

  // A releitura de minuto em minuto. Que horas são lá, o computador sabe pela resposta anterior.
  const passar = async (segundos) => {
    nuvem.adiantada += segundos * 1000;
    await pc.ciclo();
  };
  await passar(200);
  await pc.ciclo(); // esta releitura ainda alcança o que acabou de ser lido
  await passar(61);
  foi = await ciclo();
  check('parado há alguns minutos: na hora de reler, também é um pedido só', leuSo(foi), JSON.stringify(foi));
  nuvem.semear('tarefas', { id: uuid(9003), clinica_id: CLINICA, titulo: 'De agora' });
  await ciclo();
  const atrasada = nuvem.semear('tarefas', { id: uuid(9004), clinica_id: CLINICA, titulo: 'Começou antes' }, textoDeMicros((Date.now() + nuvem.adiantada - 40_000) * 1000));
  await ciclo();
  const antes = Boolean(pc.banco.obter('tarefas', atrasada.id));
  await passar(61);
  foi = await ciclo();
  check('gravação que começou antes da última lida e apareceu depois: chega na releitura, só com a tabela dela', !antes && leuSo(foi, 'tarefas') && Boolean(pc.banco.obter('tarefas', atrasada.id)), JSON.stringify([antes, foi]));

  // O paciente desce e o servidor cai antes do prontuário dele, que é mais antigo que a última evolução lida.
  evolucao(9101, 9100, '2020-01-01T00:00:00+00:00');
  nuvem.semear('pacientes', paciente(9100));
  nuvem.aoPedir = (op, tabela) => { if (op === 'select' && tabela === 'paciente_evolucoes') throw Object.assign(new Error('fora do ar'), { status: 503 }); };
  const caiu = await ciclo();
  const semProntuario = Boolean(pc.banco.obter('pacientes', uuid(9100))) && !pc.banco.obter('paciente_evolucoes', uuid(9101));
  nuvem.aoPedir = () => {};
  foi = await ciclo();
  check('paciente que chegou sem o prontuário: ele desce no ciclo seguinte, mesmo sem paciente novo', caiu.estado === 'erro' && semProntuario && foi.estado === 'sincronizado' && Boolean(pc.banco.obter('paciente_evolucoes', uuid(9101))), JSON.stringify([caiu.estado, semProntuario, foi]));
  foi = await ciclo();
  check('…e depois disso volta a ser um pedido só', leuSo(foi), JSON.stringify(foi));

  if (!nuvem.rotaDeNovidades) return;
  nuvem.aoPedir = (op) => { if (op === 'novidades') throw Object.assign(new Error('canceling statement due to statement timeout'), { status: 504, code: '57014' }); };
  nuvem.semear('tarefas', { id: uuid(9005), clinica_id: CLINICA, titulo: 'Pergunta recusada' });
  foi = await ciclo();
  nuvem.aoPedir = () => {};
  check('o banco recusa a pergunta: lê todas, e a novidade chega', foi.estado === 'sincronizado' && new Set(foi.lidas).size === TODAS && Boolean(pc.banco.obter('tarefas', uuid(9005))), JSON.stringify(foi));
}

/** A API não devolve mais que um tanto de cada vez, e ficha antiga, com foto embutida, passa disso fácil. Aqui, kB no lugar de MB. */
async function cenarioFichasPesadas(nuvem) {
  const KB = 1024;
  nuvem.tetoDaResposta = 40 * KB;
  const comFicha = (n, tamanho) => nuvem.semear('pacientes', paciente(n, { ficha_medica: { texto_livre: 'x'.repeat(tamanho) } }));
  const semTravar = (pc) => Promise.race([pc.ciclo(), esperar(20_000).then(() => ({ estado: 'TRAVOU' }))]);
  for (let i = 0; i < 30; i += 1) comFicha(9200 + i, KB);
  let estado;
  let emUso;
  const daApi = nuvem.recusaDoTeto;
  for (const [quem, recusa] of [['o banco não monta no prazo dele', { status: 504, code: '57014' }], ['o banco não junta num texto só', { status: 400, code: '54000' }], ['a API não devolve de uma vez', daApi]]) {
    nuvem.recusaDoTeto = recusa;
    emUso = criarMaquina(nuvem, 'pesadas');
    ({ estado } = await semTravar(emUso));
    check(`30 fichas que ${quem}: a cópia inicial termina, com todas`, estado === 'sincronizado' && emUso.banco.contar('pacientes') === 30, `${estado} ${emUso.banco.contar('pacientes')}`);
  }

  nuvem.semear('pacientes', paciente(9300));
  comFicha(9301, 50 * KB);
  for (let i = 2; i < 60; i += 1) nuvem.semear('pacientes', paciente(9300 + i));
  const novo = criarMaquina(nuvem, 'gigante');
  for (const [quem, pc] of [['computador em uso', emUso], ['instalação nova', novo]]) {
    ({ estado } = await semTravar(pc));
    check(`ficha que não cabe nem sozinha (${quem}): só ela fica de fora, e o registro diz qual é`, estado === 'sincronizado' && pc.banco.contar('pacientes') === 89 && !pc.banco.obter('pacientes', uuid(9301)) && noRegistro(`pacientes ${uuid(9301)} não desce`), `${estado} ${pc.banco.contar('pacientes')}`);
  }
  nuvem.pedidos.length = 0;
  await novo.ciclo();
  check('…e ela não é pedida de novo a cada ciclo', nuvem.pedidosDe('pacientes').length === (nuvem.rotaDeNovidades ? 0 : 1), nuvem.pedidosDe('pacientes').length);

  // O prontuário de quem chega, mais antigo que a última leitura, vem pela lista de pacientes.
  nuvem.semear('paciente_evolucoes', { id: uuid(9400), paciente_id: uuid(9300), texto: 'De agora' });
  await novo.ciclo();
  for (let i = 0; i < 40; i += 1) nuvem.semear('paciente_evolucoes', { id: uuid(9410 + i), paciente_id: uuid(9401), texto: 'x'.repeat(i === 20 ? 50 * KB : KB) }, '2020-01-01T00:00:00+00:00');
  nuvem.semear('pacientes', paciente(9401));
  ({ estado } = await semTravar(novo));
  check('prontuário pesado de um paciente que chega: desce inteiro, menos a evolução que não cabe', estado === 'sincronizado' && novo.banco.contar('paciente_evolucoes') === 40 && !novo.banco.obter('paciente_evolucoes', uuid(9430)) && novo.banco.obterMeta('filhas_a_buscar') == null, `${estado} ${novo.banco.contar('paciente_evolucoes')}`);

  // Uma ficha que cresceu depois de descer, excluída aqui sem permissão: a recusa não consegue trazê-la de volta, e a fila anda.
  comFicha(9300, 50 * KB);
  novo.banco.gravar('pacientes', 'delete', null, uuid(9300));
  const depois = novo.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'Atrás da exclusão' });
  nuvem.recusar = (tabela, linha, op) => op === 'delete';
  await semTravar(novo);
  nuvem.recusar = () => false;
  check('exclusão recusada de uma ficha que não cabe: vira aviso, e o que vem atrás dela sobe', pendentes(novo) === 0 && conflitos(novo).some((c) => c.motivo === 'exclusao_recusada') && Boolean(nuvem.obter('tarefas', depois.id)), JSON.stringify([pendentes(novo), conflitos(novo).map((c) => c.motivo)]));
}

async function cenarioSemInternet(nuvem, a) {
  nuvem.foraDoAr = true;
  const novo = a.banco.gravar('pacientes', 'insert', { nome: 'Criado sem internet', clinica_id: CLINICA, telefone: '82911110000' });
  const agendamento = a.banco.gravar('agendamentos', 'insert', {
    paciente_id: novo.id,
    clinica_id: CLINICA,
    data_hora: '2026-12-01T12:00:00.000Z',
    procedimento: 'Avaliação',
  });
  a.banco.gravar('pacientes', 'update', { telefone: '82922220000' }, novo.id);
  a.banco.gravar('pacientes', 'update', { telefone: '82933330000' }, novo.id);
  const antes = pendentes(a);
  const offline = await a.ciclo();
  check('sem internet o indicador mostra offline', offline.estado === 'offline', offline.estado);
  check('sem internet nada sai da fila', pendentes(a) === antes && antes === 4, `${antes} → ${pendentes(a)}`);

  nuvem.foraDoAr = false;
  const online = await a.ciclo();
  check('com a rede de volta a fila esvazia', pendentes(a) === 0 && online.estado === 'sincronizado', `${pendentes(a)} ${online.estado}`);
  // O WhatsApp só dá por olhado o mês do recesso com a agenda em dia: a nuvem responder não basta.
  nuvem.paginaDaRede = { status: 503 };
  const comErro = await a.ciclo();
  nuvem.paginaDaRede = null;
  check('a agenda só conta como lida quando a nuvem a mandou', !offline.agendaLida && online.agendaLida && comErro.online && !comErro.agendaLida, JSON.stringify([offline, online, comErro].map((e) => e.agendaLida)));
  check('paciente criado offline chega uma vez só', nuvem.linhas('pacientes').filter((l) => l.nome === 'Criado sem internet').length === 1);
  check('a nuvem recebe o último estado', nuvem.obter('pacientes', novo.id)?.telefone === '82933330000', nuvem.obter('pacientes', novo.id)?.telefone);
  check('agendamento sobe com o id criado aqui (negativo)', Number(agendamento.id) < 0 && Boolean(nuvem.obter('agendamentos', agendamento.id)), agendamento.id);
  check('o carimbo local passa a ser o do servidor', a.banco.obter('pacientes', novo.id)?.updated_at === new Date(micros(nuvem.obter('pacientes', novo.id).updated_at) / 1000).toISOString());

  // A nuvem grava, mas a resposta se perde (queda de rede no meio do envio).
  const perdido = a.banco.gravar('pacientes', 'insert', { nome: 'Resposta perdida', clinica_id: CLINICA });
  nuvem.perderRespostaDoProximoEnvio = true;
  await a.ciclo();
  check('resposta perdida: a escrita continua na fila', pendentes(a) === 1, pendentes(a));
  check('resposta perdida: a nuvem já tinha gravado', Boolean(nuvem.obter('pacientes', perdido.id)));
  // A pessoa edita de novo antes do reenvio.
  a.banco.gravar('pacientes', 'update', { telefone: '82944440000' }, perdido.id);
  const semConflito = conflitos(a).length;
  await a.ciclo();
  check('reenvio não duplica a linha', nuvem.linhas('pacientes').filter((l) => l.nome === 'Resposta perdida').length === 1);
  check('reenvio não é tratado como conflito', conflitos(a).length === semConflito, conflitos(a).length);
  check('reenvio leva a edição mais nova', nuvem.obter('pacientes', perdido.id)?.telefone === '82944440000' && pendentes(a) === 0);
  return { novo, agendamento };
}

async function cenarioConflito(nuvem, a, b) {
  await b.ciclo();
  const antes = conflitos(a).length;

  // 1) Campos diferentes, ao mesmo tempo: os dois ficam, sem pergunta.
  const alvo = uuid(2001);
  a.banco.gravar('pacientes', 'update', { nome: 'Nome dado em A' }, alvo);
  await esperar(25);
  b.banco.gravar('pacientes', 'update', { telefone: '82955550000' }, alvo);
  await b.ciclo();
  nuvem.pedidos.length = 0;
  await a.ciclo();
  const juntos = nuvem.obter('pacientes', alvo);
  check('campos diferentes: a nuvem fica com os dois', juntos.nome === 'Nome dado em A' && juntos.telefone === '82955550000', JSON.stringify(juntos));
  check('campos diferentes: este computador também', a.banco.obter('pacientes', alvo).telefone === '82955550000');
  check('campos diferentes: nenhum conflito', conflitos(a).length === antes, conflitos(a).length);
  await b.ciclo();
  check('o nome chega ao outro computador', b.banco.obter('pacientes', alvo).nome === 'Nome dado em A');

  // 2) O mesmo campo: fica o editado por último, e a outra versão espera a pessoa.
  const mesmo = uuid(2002);
  a.banco.gravar('pacientes', 'update', { nome: 'Nome dado em A', email: 'a@clinica.test' }, mesmo);
  await esperar(1200);
  b.banco.gravar('pacientes', 'update', { nome: 'Nome dado em B' }, mesmo);
  await b.ciclo();
  await a.ciclo();
  const [conflito] = conflitos(a).filter((c) => c.linha_id === mesmo);
  check('mesmo campo: vence o editado por último', nuvem.obter('pacientes', mesmo).nome === 'Nome dado em B' && conflito?.escolhido === 'remoto', conflito?.escolhido);
  check('mesmo campo: o resto da edição não se perde', nuvem.obter('pacientes', mesmo).email === 'a@clinica.test');
  check('a disputa guarda só o campo em questão', JSON.stringify(conflito?.campos) === JSON.stringify([{ coluna: 'nome', nosso: 'Nome dado em A', deles: 'Nome dado em B' }]), JSON.stringify(conflito?.campos));
  check('nada fica preso na fila', pendentes(a) === 0, pendentes(a));
  a.banco.resolverConflito(conflito.id, 'local');
  await a.ciclo();
  check('"manter este computador" sobe para a nuvem', nuvem.obter('pacientes', mesmo).nome === 'Nome dado em A', nuvem.obter('pacientes', mesmo).nome);
  check('resolver não gera conflito novo', conflitos(a).length === antes, conflitos(a).length);
  await b.ciclo();
  check('a decisão chega ao outro computador', b.banco.obter('pacientes', mesmo).nome === 'Nome dado em A');

  // 3) Edição que vale junta (recebimento): a disputa decide a edição inteira.
  const debito = nuvem.semear('paciente_debitos', { id: 901, clinica_id: CLINICA, paciente_id: uuid(2007), descricao: 'Canal', valor: 300, status: 'pendente', data_pagamento: null });
  await a.ciclo();
  a.banco.gravar('paciente_debitos', 'update', { status: 'pago', data_pagamento: '2026-12-01T10:00:00.000Z' }, debito.id);
  await esperar(1200);
  nuvem.semear('paciente_debitos', { ...debito, status: 'cancelado' });
  await a.ciclo();
  const final = nuvem.obter('paciente_debitos', debito.id);
  check('débito: não fica cancelado com data de pagamento', final.status === 'cancelado' && final.data_pagamento === null, JSON.stringify(final));
  a.banco.resolverConflito(conflitos(a).find((c) => c.tabela === 'paciente_debitos').id, 'remoto');

  // 4) Editar a mesma linha duas vezes seguidas não é conflito consigo mesmo.
  const terceiro = uuid(2003);
  a.banco.gravar('pacientes', 'update', { telefone: '82977770001' }, terceiro);
  await a.ciclo();
  a.banco.gravar('pacientes', 'update', { telefone: '82977770002' }, terceiro);
  await a.ciclo();
  await a.ciclo();
  check('edições seguidas do mesmo computador não viram conflito', conflitos(a).length === antes, conflitos(a).length);
  check('a nuvem fica com a última edição', nuvem.obter('pacientes', terceiro)?.telefone === '82977770002');
}

async function cenarioExclusao(nuvem, a, b) {
  await a.ciclo();
  await b.ciclo();
  const antes = conflitos(a).length;

  // Exclusão comum: some nos dois, sem pedir decisão a ninguém.
  const comum = uuid(2004);
  b.banco.gravar('pacientes', 'delete', {}, comum);
  await b.ciclo();
  await a.ciclo();
  check('exclusão feita em B chega a A', a.banco.obter('pacientes', comum) === null && nuvem.obter('pacientes', comum) === null);
  check('exclusão comum não vira conflito', conflitos(a).length === antes, conflitos(a).length);
  await a.ciclo();
  check('linha excluída não volta para a nuvem', nuvem.obter('pacientes', comum) === null);

  // A editou (sem rede) e, depois, B excluiu: a exclusão é mais nova.
  const disputado = uuid(2005);
  noPassado(2, () => a.banco.gravar('pacientes', 'update', { nome: 'Editado antes da exclusão' }, disputado));
  b.banco.gravar('pacientes', 'delete', {}, disputado);
  await b.ciclo();
  await a.ciclo();
  const [conflito] = conflitos(a).filter((c) => c.linha_id === disputado);
  check('exclusão mais nova vence a edição antiga', a.banco.obter('pacientes', disputado) === null);
  check('a edição que a exclusão apagou fica guardada', conflito?.versao_local?.nome === 'Editado antes da exclusão' && conflito?.versao_remota === null, JSON.stringify(conflito?.versao_local?.nome));
  a.banco.resolverConflito(conflito.id, 'local');
  check('"manter este computador" devolve o registro na hora', a.banco.obter('pacientes', disputado)?.nome === 'Editado antes da exclusão');
  await a.ciclo();
  check('o registro recuperado volta para a nuvem', nuvem.obter('pacientes', disputado)?.nome === 'Editado antes da exclusão');
  await b.ciclo();
  check('e reaparece no outro computador', b.banco.obter('pacientes', disputado)?.nome === 'Editado antes da exclusão');
}

async function cenarioRecusa(nuvem, a) {
  const antes = conflitos(a).length;
  const escritas = () => nuvem.escritas().length;

  // 1) RLS ou gatilho da nuvem (403, 42501): recusa definitiva já na primeira resposta.
  nuvem.recusar = (tabela, linha) => tabela === 'tarefas' && linha.titulo === 'recusada pela nuvem';
  const recusada = a.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'recusada pela nuvem' });
  // Mesma tabela, criada depois: na ordem de envio fica atrás do item recusado.
  const aceita = a.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'atrás do item recusado' });
  nuvem.pedidos.length = 0;
  const estado = await a.ciclo();
  const envios = nuvem.pedidosDe('tarefas').filter((p) => p.op === 'insert').length;
  check('item recusado não trava o envio dos demais', Boolean(nuvem.obter('tarefas', aceita.id)));
  check('item recusado é tentado uma vez só', envios === 2, `${envios} envios (1 recusado + 1 aceito)`);
  const [porPermissao] = conflitos(a).filter((c) => c.linha_id === recusada.id);
  check(
    'permissão negada (403) vira conflito recusado na primeira resposta',
    porPermissao?.resolucao === 'recusado' && porPermissao?.motivo === 'permissao' && pendentes(a) === 0 && estado.conflitos === antes + 1,
    `${porPermissao?.resolucao} ${porPermissao?.motivo} fila=${pendentes(a)}`,
  );
  check(
    'a versão recusada fica guardada e a linha daqui não é apagada',
    porPermissao?.versao_local?.titulo === 'recusada pela nuvem' && a.banco.obter('tarefas', recusada.id)?.titulo === 'recusada pela nuvem',
  );
  nuvem.pedidos.length = 0;
  await a.ciclo();
  await a.ciclo();
  check('sem laço: a escrita recusada não é reenviada sozinha', escritas() === 0, `${escritas()} escritas`);
  a.banco.resolverConflito(porPermissao.id, 'remoto');
  check('desistir do item recusado tira a linha daqui', a.banco.obter('tarefas', recusada.id) === null && conflitos(a).length === antes);
  nuvem.recusar = () => false;
  await a.ciclo();

  // 2) Modo de consulta (402, PT402): toda gravação da clínica é recusada; a leitura continua.
  const alvo = uuid(2006);
  nuvem.recusar = () => RECUSA_CONSULTA;
  a.banco.gravar('pacientes', 'update', { telefone: '82988880000' }, alvo);
  a.banco.gravar('tarefas', 'delete', {}, aceita.id);
  const deFora = nuvem.semear('pacientes', paciente(3001, { nome: 'Criado no site durante a suspensão' }));
  nuvem.pedidos.length = 0;
  await a.ciclo();
  const recusadas = conflitos(a).filter((c) => c.resolucao === 'recusado' && c.motivo === 'consulta');
  check('modo de consulta: edição e exclusão viram conflito recusado na hora', recusadas.length === 2 && pendentes(a) === 0, `${recusadas.length} conflitos, fila=${pendentes(a)}`);
  check('modo de consulta: a nuvem continua como estava', nuvem.obter('pacientes', alvo)?.telefone !== '82988880000' && Boolean(nuvem.obter('tarefas', aceita.id)));
  check('modo de consulta: nada é apagado neste computador', a.banco.obter('pacientes', alvo)?.telefone === '82988880000');
  check('modo de consulta: a leitura continua (o que entrou na nuvem desce)', a.banco.obter('pacientes', deFora.id)?.nome === 'Criado no site durante a suspensão');
  const escritasNaSuspensao = escritas();
  await a.ciclo();
  await a.ciclo();
  check('modo de consulta: sem laço de tentativas', escritas() === escritasNaSuspensao, `${escritasNaSuspensao} → ${escritas()} escritas`);

  // Assinatura regularizada: a pessoa decide cada recusa.
  nuvem.recusar = () => false;
  const edicao = recusadas.find((c) => c.tabela === 'pacientes');
  const exclusao = recusadas.find((c) => c.tabela === 'tarefas');
  a.banco.resolverConflito(edicao.id, 'local');
  a.banco.resolverConflito(exclusao.id, 'remoto');
  await a.ciclo();
  check('regularizado: "tentar enviar de novo" sobe a edição', nuvem.obter('pacientes', alvo)?.telefone === '82988880000', nuvem.obter('pacientes', alvo)?.telefone);
  check('regularizado: "descartar" a exclusão recusada traz o registro de volta da nuvem', a.banco.obter('tarefas', aceita.id)?.titulo === 'atrás do item recusado');
  check('regularizado: nenhum conflito novo', conflitos(a).length === antes, conflitos(a).length);

  // A internet cai entre a recusa da exclusão e a leitura do registro que volta.
  const doMeio = nuvem.semear('pacientes', paciente(3002));
  await a.ciclo();
  nuvem.recusar = (tabela, linha, op) => {
    if (op !== 'delete') return false;
    nuvem.foraDoAr = true;
    return true;
  };
  a.banco.gravar('pacientes', 'delete', null, doMeio.id);
  await a.ciclo();
  const noMeio = [a.banco.obter('pacientes', doMeio.id), pendentes(a)];
  nuvem.foraDoAr = false;
  nuvem.recusar = (tabela, linha, op) => op === 'delete';
  await a.ciclo();
  check('exclusão recusada com a internet caindo no meio: nada se perde, e o registro volta', noMeio[0] === null && noMeio[1] === 1 && a.banco.obter('pacientes', doMeio.id)?.nome === doMeio.nome && pendentes(a) === 0, JSON.stringify(noMeio));
  a.banco.resolverConflito(conflitos(a).find((c) => c.motivo === 'exclusao_recusada').id, 'local');

  // Um registro que derruba o servidor toda vez não segura os outros.
  nuvem.recusar = (tabela, linha) => (linha.titulo === 'derruba' ? { status: 503, code: 'XX000', message: 'erro interno' } : false);
  const derruba = a.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'derruba' });
  const normal = a.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'normal' });
  let comDefeito = null;
  for (let i = 0; i < 4; i += 1) comDefeito = await a.ciclo();
  check('registro que derruba o servidor espera, e os outros passam na frente', Boolean(nuvem.obter('tarefas', normal.id)) && pendentes(a) === 1 && comDefeito.estado === 'erro' && conflitos(a).length === antes, JSON.stringify([pendentes(a), comDefeito.estado]));
  nuvem.recusar = () => false;
  comDefeito = await a.sync.sincronizarAgora({ semEsperar: true });
  check('…e sobe quando o servidor é consertado', Boolean(nuvem.obter('tarefas', derruba.id)) && comDefeito.estado === 'sincronizado', comDefeito.estado);

  // 3) Constraint, coluna ou tabela que a nuvem não tem: 12 ciclos antes de virar conflito.
  nuvem.recusar = (tabela, linha) => (tabela === 'tarefas' && linha.titulo === 'duplicada' ? { status: 409, code: '23505', message: 'duplicate key' } : false);
  const duplicada = a.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'duplicada' });
  await a.ciclo();
  check('constraint (409) continua na fila depois da primeira recusa', pendentes(a) === 1, pendentes(a));
  for (let i = 0; i < 12; i += 1) await a.ciclo();
  const [rejeitada] = conflitos(a).filter((c) => c.linha_id === duplicada.id);
  check('depois de 12 ciclos vira conflito recusado (motivo "rejeitado")', rejeitada?.resolucao === 'recusado' && rejeitada?.motivo === 'rejeitado' && pendentes(a) === 0, `${rejeitada?.resolucao} ${rejeitada?.motivo} fila=${pendentes(a)}`);
  a.banco.resolverConflito(rejeitada.id, 'remoto');
  nuvem.recusar = () => false;
  await a.ciclo();
}

async function cenarioColunas(nuvem) {
  // A nuvem tem uma coluna que o espelho deste programa ainda não conhece.
  nuvem.colunas.get('profissionais_clinicas').add('coluna_do_futuro');
  nuvem.semear('profissionais_clinicas', { id: 501, profissional_id: 9, clinica_id: CLINICA, permissao: 'admin', convidado: false, coluna_do_futuro: 'x' });
  nuvem.semear('profissionais_clinicas', { id: 502, profissional_id: 10, clinica_id: CLINICA, permissao: 'funcionario', convidado: true, coluna_do_futuro: 'y' });

  // Banco criado por uma versão anterior: sem `convidado`, já com as linhas e
  // com o cursor no fim (o pull incremental não as traria de novo).
  const arquivo = path.join(novaPasta('antigo'), 'ortus.db');
  const antigo = new Database(arquivo);
  const semConvidado = sqlCriacao('profissionais_clinicas').replace(', "convidado" INTEGER', '');
  antigo.exec(semConvidado);
  antigo.exec('CREATE TABLE sync_cursor (tabela TEXT PRIMARY KEY, cursor TEXT)');
  antigo.exec('CREATE TABLE sync_meta (chave TEXT PRIMARY KEY, valor TEXT)');
  // Lista de conflitos de antes da coluna `motivo`, com um conflito pendente.
  antigo.exec(`CREATE TABLE sync_conflitos (id INTEGER PRIMARY KEY AUTOINCREMENT, tabela TEXT NOT NULL, linha_id TEXT NOT NULL,
    clinica_id TEXT, versao_local TEXT, versao_remota TEXT, escolhido TEXT NOT NULL, resolucao TEXT NOT NULL DEFAULT 'auto',
    detectado_em TEXT NOT NULL, resolvido_em TEXT)`);
  antigo.prepare("INSERT INTO sync_conflitos (tabela, linha_id, versao_local, versao_remota, escolhido, resolucao, detectado_em) VALUES ('tarefas', '-1', ?, 'null', 'local', 'recusado', '2026-11-01T00:00:00.000Z')")
    .run(JSON.stringify({ id: -1, titulo: 'recusada numa versão anterior' }));
  antigo.prepare('INSERT INTO profissionais_clinicas (id, profissional_id, clinica_id, permissao, updated_at) VALUES (?, ?, ?, ?, ?)').run(501, 9, CLINICA, 'admin', '2026-11-01T00:00:00.000Z');
  antigo.prepare('INSERT INTO profissionais_clinicas (id, profissional_id, clinica_id, permissao, updated_at) VALUES (?, ?, ?, ?, ?)').run(502, 10, CLINICA, 'funcionario', '2026-11-01T00:00:00.000Z');
  antigo.prepare('INSERT INTO sync_cursor (tabela, cursor) VALUES (?, ?)').run('profissionais_clinicas', '2099-01-01T00:00:00+00:00');
  antigo.prepare('INSERT INTO sync_meta (chave, valor) VALUES (?, ?)').run('bootstrap_completo', '1');
  const antes = antigo.prepare('PRAGMA table_info("profissionais_clinicas")').all().map((c) => c.name);
  antigo.close();
  check('banco antigo de teste não tem a coluna', !antes.includes('convidado'), antes.join(','));

  const c = criarMaquina(nuvem, 'c', arquivo);
  const depois = c.banco.bruto.prepare('PRAGMA table_info("profissionais_clinicas")').all().map((col) => col.name);
  check('banco antigo ganha a coluna convidado ao abrir', depois.includes('convidado'), depois.join(','));
  check('linhas antigas continuam lá', c.banco.contar('profissionais_clinicas') === 2);
  const colunasConflito = c.banco.bruto.prepare('PRAGMA table_info("sync_conflitos")').all().map((col) => col.name);
  check('banco antigo ganha o motivo da recusa nos conflitos', colunasConflito.includes('motivo'), colunasConflito.join(','));
  check('conflito de antes continua na lista (sem motivo)', c.banco.listarConflitos().some((x) => x.linha_id === '-1' && x.motivo === null && x.versao_local?.titulo === 'recusada numa versão anterior'));
  check('a posição da tabela é zerada para baixar de novo', c.banco.obterPosicao('profissionais_clinicas') === null);
  const estado = await c.ciclo();
  check('pull com coluna desconhecida da nuvem não quebra', estado.estado === 'sincronizado', `${estado.estado} ${estado.ultimoErro || ''}`);
  check('convidado desce para as linhas que já existiam', c.banco.obter('profissionais_clinicas', 502)?.convidado === true && c.banco.obter('profissionais_clinicas', 501)?.convidado === false, JSON.stringify(c.banco.obter('profissionais_clinicas', 502)));
  check('coluna desconhecida não entra no espelho', !('coluna_do_futuro' in (c.banco.obter('profissionais_clinicas', 501) || {})));

  // Edição local numa linha que tem coluna desconhecida: o envio não a apaga na nuvem.
  c.banco.gravar('profissionais_clinicas', 'update', { permissao: 'admin' }, 501);
  const fim = await c.ciclo();
  check('envio de linha com coluna desconhecida é aceito', fim.estado === 'sincronizado' && pendentes(c) === 0, `${fim.estado} ${fim.ultimoErro || ''}`);
  check('a coluna desconhecida continua intacta na nuvem', nuvem.obter('profissionais_clinicas', 501)?.coluna_do_futuro === 'x');
  return c;
}

/** Banco deixado pela versão 0.1.0, com trabalho que ainda não tinha subido. */
async function cenarioVersaoAnterior(nuvem) {
  const intacto = nuvem.semear('pacientes', paciente(4001, { telefone: '1', email: 'site@x.test', cidade: 'Natal' }));
  const mexido = nuvem.semear('pacientes', paciente(4002, { telefone: '1' }));
  const iso = (linha) => new Date(micros(linha.updated_at) / 1000).toISOString();
  const [baseIntacto, baseMexido] = [iso(intacto), iso(mexido)];

  const arquivo = path.join(novaPasta('v010'), 'ortus.db');
  const antigo = new Database(arquivo);
  for (const tabela of ORDEM_SYNC) antigo.exec(sqlCriacao(tabela).replaceAll(/, "(cancelado_por_nome|estornado_por_nome|encaixe|valor_original|autor_user_id|exige_provas|criado_por|rg)" \w+/g, ''));
  antigo.exec(`
    CREATE TABLE sync_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, tabela TEXT NOT NULL, linha_id TEXT NOT NULL, clinica_id TEXT, op TEXT NOT NULL,
      payload TEXT, updated_at TEXT NOT NULL, criado_em TEXT NOT NULL, tentativas INTEGER NOT NULL DEFAULT 0, ultimo_erro TEXT, base TEXT);
    CREATE TABLE sync_conflitos (id INTEGER PRIMARY KEY AUTOINCREMENT, tabela TEXT NOT NULL, linha_id TEXT NOT NULL, clinica_id TEXT, versao_local TEXT,
      versao_remota TEXT, escolhido TEXT NOT NULL, resolucao TEXT NOT NULL DEFAULT 'auto', motivo TEXT, detectado_em TEXT NOT NULL, resolvido_em TEXT);
    CREATE TABLE sync_cursor (tabela TEXT PRIMARY KEY, cursor TEXT, posicao TEXT);
    CREATE TABLE sync_tombstones (tabela TEXT NOT NULL, linha_id TEXT NOT NULL, excluido_em TEXT NOT NULL, PRIMARY KEY (tabela, linha_id));
    CREATE TABLE sync_meta (chave TEXT PRIMARY KEY, valor TEXT);
    INSERT INTO sync_meta VALUES ('bootstrap_completo', '1');
  `);
  const agora = new Date().toISOString();
  const porNaTabela = (tabela, linha) => {
    const colunas = Object.keys(linha);
    antigo.prepare(`INSERT INTO "${tabela}" (${colunas.join(', ')}) VALUES (${colunas.map(() => '?').join(', ')})`).run(...Object.values(linha).map((v) => (v && typeof v === 'object' ? JSON.stringify(v) : v)));
  };
  // A versão anterior mandava a linha inteira, com vazio em tudo o que a pessoa não preencheu, e não dizia o que mudou.
  const inteira = (tabela, linha) => ({ ...Object.fromEntries(Object.keys(TABELAS[tabela].colunas).map((c) => [c, null])), ...linha });
  const enfileirar = (tabela, op, linha, base) => antigo.prepare('INSERT INTO sync_outbox (tabela, linha_id, clinica_id, op, payload, updated_at, criado_em, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(tabela, String(linha.id), String(CLINICA), op, op === 'delete' ? null : JSON.stringify(inteira(tabela, linha)), agora, agora, base);
  const nova = { ...paciente(4003, { nome: 'Cadastrada antes da atualização' }), created_at: agora, updated_at: agora };
  porNaTabela('pacientes', nova);
  enfileirar('pacientes', 'insert', nova, null);
  const editada = { ...paciente(4001, { telefone: '99', email: 'site@x.test', cidade: 'Natal' }), updated_at: agora };
  porNaTabela('pacientes', editada);
  enfileirar('pacientes', 'update', editada, baseIntacto);
  const disputada = { ...paciente(4002, { telefone: '99' }), updated_at: agora };
  porNaTabela('pacientes', disputada);
  enfileirar('pacientes', 'update', disputada, baseMexido);
  // Consulta que a versão anterior não conseguia mandar: já tinha saído da fila como recusada.
  const consulta = { id: -987654321, paciente_id: nova.id, clinica_id: CLINICA, data_hora: '2027-01-05T12:00:00.000Z', procedimento: 'Limpeza', status: 'agendado', updated_at: agora };
  porNaTabela('agendamentos', consulta);
  antigo.prepare("INSERT INTO sync_conflitos (tabela, linha_id, clinica_id, versao_local, versao_remota, escolhido, resolucao, motivo, detectado_em) VALUES ('agendamentos', ?, ?, ?, 'null', 'local', 'recusado', 'rejeitado', ?)")
    .run(String(consulta.id), CLINICA, JSON.stringify(inteira('agendamentos', consulta)), agora);
  antigo.close();
  // Depois disso, alguém mexeu no site.
  nuvem.semear('pacientes', { ...mexido, email: 'novo@x.test' });

  const c = criarMaquina(nuvem, 'v010', arquivo);
  check('atualização: o banco da versão anterior abre com a fila inteira', !c.refeito && pendentes(c) === 3, pendentes(c));
  await c.ciclo();
  await c.ciclo();
  check('atualização: o cadastro que esperava sobe', nuvem.obter('pacientes', nova.id)?.nome === 'Cadastrada antes da atualização');
  const um = nuvem.obter('pacientes', intacto.id);
  check('atualização: a edição sobe sem apagar o que só a nuvem tem', um.telefone === '99' && um.email === 'site@x.test' && um.cidade === 'Natal', JSON.stringify(um));
  const dois = nuvem.obter('pacientes', mexido.id);
  check('atualização: o que mudou no site enquanto isso continua', dois.email === 'novo@x.test' && c.banco.obter('pacientes', mexido.id).email === 'novo@x.test', JSON.stringify(dois));
  check('atualização: o telefone que ficou diferente dos dois lados vai para a pessoa decidir', conflitos(c).filter((x) => x.linha_id === mexido.id).flatMap((x) => x.campos.map((y) => y.coluna)).join() === 'telefone', JSON.stringify(conflitos(c).map((x) => x.campos)));
  check('atualização: a consulta recusada pela versão anterior sobe sozinha', Boolean(nuvem.obter('agendamentos', consulta.id)) && !conflitos(c).some((x) => x.tabela === 'agendamentos'));
  check('atualização: nada fica preso', pendentes(c) === 0, pendentes(c));
}

/** Energia que caiu durante a escrita, ou disco com defeito. */
async function cenarioBancoDanificado(nuvem) {
  const pc = criarMaquina(nuvem, 'danificado');
  await pc.ciclo();
  nuvem.foraDoAr = true;
  const novo = pc.banco.gravar('pacientes', 'insert', { nome: 'Só neste computador', clinica_id: CLINICA });
  pc.banco.gravar('pacientes', 'update', { telefone: '777' }, uuid(2010));
  const pagina = pc.banco.bruto.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'pacientes'").get().rootpage;
  const tamanho = pc.banco.bruto.pragma('page_size', { simple: true });
  pc.banco.fechar();
  const fd = fs.openSync(pc.arquivo, 'r+');
  fs.writeSync(fd, Buffer.alloc(tamanho, 0x5a), 0, tamanho, (pagina - 1) * tamanho);
  fs.closeSync(fd);
  nuvem.foraDoAr = false;

  const de = criarMaquina(nuvem, 'danificado', pc.arquivo);
  check('banco danificado: abre outro, guarda o antigo e traz o que não tinha subido', de.refeito?.recuperadas === 2 && fs.existsSync(de.refeito.guardado), JSON.stringify(de.refeito));
  check('…o que só existia aqui volta para a tela na hora', de.banco.obter('pacientes', novo.id)?.nome === 'Só neste computador');
  const estado = await de.ciclo();
  check('…o resto desce da nuvem e a fila sobe', estado.estado === 'sincronizado' && de.banco.contar('pacientes') === nuvem.linhas('pacientes').length && nuvem.obter('pacientes', novo.id) && nuvem.obter('pacientes', uuid(2010)).telefone === '777', `${estado.estado} ${de.banco.contar('pacientes')}/${nuvem.linhas('pacientes').length}`);

  // A cópia guardada tem dados da clínica: sai sozinha depois de um tempo.
  const velha = `${pc.arquivo}.danificado-${Date.now() - 31 * 86_400_000}`;
  fs.writeFileSync(velha, 'x');
  // Uma que não se consegue apagar (aqui, uma pasta) não impede o programa de abrir.
  fs.mkdirSync(`${pc.arquivo}.danificado-1`);
  de.banco.fechar();
  de.banco = criarMaquina(nuvem, 'danificado', pc.arquivo).banco;
  check('cópia do banco danificado: a recente fica, a de mais de um mês sai', fs.existsSync(de.refeito.guardado) && !fs.existsSync(velha));

  const lixo = path.join(novaPasta('lixo'), 'ortus.db');
  fs.writeFileSync(lixo, Buffer.alloc(8192, 7));
  const outro = criarMaquina(nuvem, 'lixo', lixo);
  check('arquivo que nem é um banco: o programa abre mesmo assim', outro.refeito?.recuperadas === 0 && (await outro.ciclo()).estado === 'sincronizado');
}

/** Programa novo com o banco da nuvem ainda sem a atualização. */
async function cenarioNuvemAntiga(nuvem) {
  const pc = criarMaquina(nuvem, 'adiantado');
  await pc.ciclo();
  nuvem.colunas.get('tarefas').delete('prioridade');
  const presas = Array.from({ length: 100 }, (_, i) => pc.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: `presa ${i}`, prioridade: 'alta' }));
  const livre = pc.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'livre' });
  await pc.ciclo();
  const estado = await pc.ciclo();
  check('nuvem sem a coluna: as presas esperam e a livre sobe, mesmo com 100 na frente', Boolean(nuvem.obter('tarefas', livre.id)) && pendentes(pc) === 100, pendentes(pc));
  check('…o indicador diz por quê, e nada vira recusa', estado.faltaAtualizacao === true && estado.estado === 'erro' && conflitos(pc).length === 0, JSON.stringify([estado.faltaAtualizacao, estado.estado]));
  nuvem.pedidos.length = 0;
  await pc.ciclo();
  check('…sem insistir a cada ciclo', nuvem.pedidosDe('tarefas').filter((p) => p.op === 'insert').length === 0);
  nuvem.colunas.get('tarefas').add('prioridade');
  await pc.sync.sincronizarAgora({ semEsperar: true });
  await pc.sync.sincronizarAgora({ semEsperar: true });
  const fim = await pc.ciclo();
  check('…a atualização chega e tudo sobe', presas.every((t) => nuvem.obter('tarefas', t.id)) && pendentes(pc) === 0 && fim.faltaAtualizacao === false && fim.estado === 'sincronizado', `${pendentes(pc)} ${fim.estado}`);
}

/** Registro que depende de outro, e resposta que se perde com outra pessoa mexendo no meio. */
async function cenarioDependencia(nuvem) {
  nuvem.vinculos = { agendamentos: { paciente_id: 'pacientes' }, paciente_evolucoes: { paciente_id: 'pacientes' } };
  const pc = criarMaquina(nuvem, 'depende');
  await pc.ciclo();
  nuvem.recusar = (tabela, linha) => (tabela === 'pacientes' && linha.nome === 'Sem CPF' ? { status: 400, code: 'P0001', message: 'Informe o CPF.' } : false);
  const mae = pc.banco.gravar('pacientes', 'insert', { nome: 'Sem CPF', clinica_id: CLINICA });
  const consulta = pc.banco.gravar('agendamentos', 'insert', { paciente_id: mae.id, clinica_id: CLINICA, data_hora: '2027-02-01T12:00:00Z' });
  await pc.ciclo();
  const [recusa] = conflitos(pc);
  check('regra do banco: a frase chega à pessoa', conflitos(pc).length === 1 && recusa.motivo === 'regra' && recusa.frase === 'Informe o CPF.', JSON.stringify(conflitos(pc).map((c) => [c.motivo, c.frase])));
  let estado = null;
  for (let i = 0; i < 3; i += 1) estado = await pc.sync.sincronizarAgora({ semEsperar: true });
  check('…e o indicador não fica "sincronizando" à espera de uma decisão', estado.estado === 'sincronizado' && estado.conflitos === 1 && estado.pendentes === 1, JSON.stringify(estado));
  check('a consulta espera o paciente sem virar recusa nem gastar tentativa', pendentes(pc) === 1 && pc.banco.bruto.prepare('SELECT tentativas FROM sync_outbox').get().tentativas === 0 && conflitos(pc).length === 1, pendentes(pc));
  nuvem.recusar = () => false;
  pc.banco.gravar('pacientes', 'update', { cpf: '123' }, mae.id);
  check('corrigir o registro recusado tira a recusa da lista', conflitos(pc).length === 0);
  await pc.sync.sincronizarAgora({ semEsperar: true });
  check('…e ele sobe inteiro, com a consulta atrás', nuvem.obter('pacientes', mae.id)?.cpf === '123' && Boolean(nuvem.obter('agendamentos', consulta.id)) && pendentes(pc) === 0, pendentes(pc));

  // A inclusão chegou, a resposta se perdeu, outra pessoa editou lá e esta editou aqui.
  const perdida = pc.banco.gravar('pacientes', 'insert', { nome: 'Perdida', clinica_id: CLINICA, telefone: '1' });
  nuvem.perderRespostaDoProximoEnvio = true;
  await pc.ciclo();
  nuvem.semear('pacientes', { ...nuvem.obter('pacientes', perdida.id), email: 'de-la@x.test' });
  pc.banco.gravar('pacientes', 'update', { telefone: '2' }, perdida.id);
  await pc.ciclo();
  const final = nuvem.obter('pacientes', perdida.id);
  check('resposta perdida com edição dos dois lados: ficam as duas, sem pergunta', final.telefone === '2' && final.email === 'de-la@x.test' && conflitos(pc).length === 0 && pendentes(pc) === 0, JSON.stringify([final.telefone, final.email, conflitos(pc).length]));

  // Paciente excluído em outro computador com evolução escrita aqui, ainda sem subir.
  const alvo = nuvem.semear('pacientes', paciente(4100));
  await pc.ciclo();
  const evolucao = pc.banco.gravar('paciente_evolucoes', 'insert', { paciente_id: alvo.id, texto: 'Texto que só existe aqui' });
  nuvem.tabelas.get('pacientes').delete(alvo.id);
  nuvem.tabelas.get('sync_exclusoes').set('x4100', { id: 900001, tabela: 'pacientes', linha_id: alvo.id, clinica_id: CLINICA, excluido_em: nuvem.agora() });
  await pc.ciclo();
  const [guardada] = conflitos(pc);
  check('paciente excluído lá com evolução pendente aqui: o texto fica na lista', guardada?.tabela === 'paciente_evolucoes' && guardada.motivo === 'vinculo' && guardada.versao_local.texto === 'Texto que só existe aqui' && pendentes(pc) === 0, JSON.stringify(guardada?.versao_local));
  check('…o paciente e a evolução saem da tela, e os arquivos dele também', pc.banco.obter('pacientes', alvo.id) === null && pc.banco.obter('paciente_evolucoes', evolucao.id) === null && pc.sairam.includes(alvo.id));
  pc.banco.resolverConflito(guardada.id, 'remoto');
  nuvem.vinculos = {};
}

/** Rede de empresa ou antivírus que põe uma página própria no lugar da resposta da nuvem. */
async function cenarioRedeNoCaminho(nuvem) {
  const pc = criarMaquina(nuvem, 'bloqueio');
  await pc.ciclo();
  const novo = pc.banco.gravar('pacientes', 'insert', { nome: 'Atrás do bloqueio', clinica_id: CLINICA });
  pc.banco.gravar('pacientes', 'update', { telefone: '555' }, uuid(2003));
  pc.banco.gravar('audit_log', 'insert', { acao: 'teste' });
  const antes = pendentes(pc);
  for (const [status, ops] of [[200], [403], [302], [404], [200, ['insert', 'update']], [403, ['insert', 'update']], [404, ['insert', 'update']]]) {
    nuvem.paginaDaRede = { status, ops };
    const estado = await pc.sync.sincronizarAgora({ semEsperar: true });
    check(`página de bloqueio com ${status}${ops ? ' só nos envios' : ''}: nada some, nada vira recusa`, antes === 3 && pendentes(pc) === antes && !conflitos(pc).length && Boolean(pc.banco.obter('pacientes', novo.id)) && estado.estado === 'erro', JSON.stringify([pendentes(pc), conflitos(pc).length, estado.estado]));
  }
  nuvem.paginaDaRede = null;
  const fim = await pc.sync.sincronizarAgora({ semEsperar: true });
  check('…e a rede liberada, sobe tudo', fim.estado === 'sincronizado' && pendentes(pc) === 0 && Boolean(nuvem.obter('pacientes', novo.id)) && nuvem.obter('pacientes', uuid(2003)).telefone === '555' && nuvem.linhas('audit_log').some((l) => l.acao === 'teste'), JSON.stringify([fim.estado, pendentes(pc)]));

  // Lista importada no site: cada paciente traz evolução mais antiga que a última leitura.
  for (let i = 0; i < 120; i += 1) {
    nuvem.semear('paciente_evolucoes', { id: uuid(8000 + i), paciente_id: uuid(7000 + i), texto: 'Importada' }, '2020-01-01T00:00:00+00:00');
    nuvem.semear('pacientes', paciente(7000 + i));
  }
  nuvem.pedidos.length = 0;
  await pc.ciclo();
  const pedidos = nuvem.pedidosDe('paciente_evolucoes').length;
  check('muitos pacientes de uma vez: o prontuário deles desce junto, em poucos pedidos', pc.banco.contar('paciente_evolucoes', { filtros: [{ col: 'texto', op: 'eq', valor: 'Importada' }] }) === 120 && pedidos <= 4, `${pc.banco.contar('paciente_evolucoes')} em ${pedidos} pedidos`);
  for (let i = 0; i < 120; i += 1) {
    nuvem.tabelas.get('paciente_evolucoes').delete(uuid(8000 + i));
    nuvem.tabelas.get('pacientes').delete(uuid(7000 + i));
  }
}

/** O passe não vale mais, embora não tenha vencido: a pessoa trocou a senha em outro computador, ou o segredo do login mudou. */
async function cenarioPasseRecusado(nuvem) {
  const pc = criarMaquina(nuvem, 'passe');
  await pc.ciclo();
  const novo = pc.banco.gravar('pacientes', 'insert', { nome: 'Com o passe velho', clinica_id: CLINICA });
  // Deixa de valer com o ciclo já andando, na hora de enviar.
  nuvem.aoPedir = (op, tabela) => {
    if (op !== 'insert' || tabela !== 'pacientes') return;
    nuvem.aoPedir = () => {};
    nuvem.passeMinimo = 1;
    throw Object.assign(new Error('Sua sessão expirou. Entre de novo.'), { status: 401, code: 'sem_login' });
  };
  let estado = await pc.ciclo();
  check('passe recusado no meio do envio: renova uma vez, e a mesma linha sobe', estado.estado === 'sincronizado' && pc.renovacoes === 1 && nuvem.obter('pacientes', novo.id)?.nome === 'Com o passe velho' && pendentes(pc) === 0, JSON.stringify([estado.estado, pc.renovacoes, pendentes(pc)]));
  nuvem.passeMinimo = 2;
  const deLa = nuvem.semear('pacientes', paciente(4150));
  estado = await pc.ciclo();
  check('…e na leitura também: o ciclo segue com o login novo', estado.estado === 'sincronizado' && pc.renovacoes === 2 && Boolean(pc.banco.obter('pacientes', deLa.id)), JSON.stringify([estado.estado, pc.renovacoes]));

  nuvem.passeMinimo = 3;
  pc.encerrada = true;
  const preso = pc.banco.gravar('pacientes', 'insert', { nome: 'Espera entrar', clinica_id: CLINICA });
  estado = await pc.ciclo();
  check('acesso encerrado: pede para entrar de novo, e nada sai da fila nem vira recusa', estado.estado === 'login' && pendentes(pc) === 1 && !conflitos(pc).length && !nuvem.obter('pacientes', preso.id), JSON.stringify([estado.estado, pendentes(pc)]));
  pc.encerrada = false;
  pc.renovacoes = 3;
  estado = await pc.ciclo();
  check('…e entrou de novo, sobe', estado.estado === 'sincronizado' && Boolean(nuvem.obter('pacientes', preso.id)) && pendentes(pc) === 0, JSON.stringify([estado.estado, pendentes(pc)]));
  nuvem.passeMinimo = 0;
}

/** O relógio deste computador está errado: quem decide "o último" é a hora do servidor. */
async function cenarioRelogio(nuvem) {
  // A nuvem duas horas atrás: visto de lá, este computador está duas horas adiantado.
  nuvem.adiantada = -2 * 3_600_000;
  const pc = criarMaquina(nuvem, 'relogio');
  const alvo = nuvem.semear('pacientes', paciente(4200, { nome: 'Antes' }), textoDeMicros((Date.now() + nuvem.adiantada - 60_000) * 1000));
  await pc.ciclo();
  pc.banco.gravar('pacientes', 'update', { nome: 'Daqui' }, alvo.id);
  await esperar(1_200);
  nuvem.semear('pacientes', { ...alvo, nome: 'De lá, depois' }, textoDeMicros((Date.now() + nuvem.adiantada) * 1000));
  await pc.ciclo();
  check('relógio adiantado não ganha de quem editou depois', nuvem.obter('pacientes', alvo.id).nome === 'De lá, depois' && conflitos(pc)[0]?.escolhido === 'remoto', nuvem.obter('pacientes', alvo.id).nome);
  check('a diferença do relógio é medida', Math.abs(pc.nuvem.desvio() + 2 * 3_600_000) < 1_500, pc.nuvem.desvio());
  nuvem.adiantada = 0;
}

/** Ana e Caio trabalham na clínica 17 (ele sem ver a ficha); Bia, só na 18. Os três usam o mesmo computador. */
async function cenarioPessoas(nuvem) {
  const [ANA, BIA, CAIO] = ['a', 'b', 'c'].map((letra) => `00000000-0000-4000-8000-00000000000${letra}`);
  const OUTRA = 18;
  const soFicha = new Set(['paciente_evolucoes', 'paciente_anamneses', 'paciente_documentos']);
  const daClinica = (tabela, linha) => (tabela === 'clinicas' ? linha.id : linha.clinica_id ?? nuvem.obter('pacientes', linha.paciente_id)?.clinica_id);
  nuvem.enxerga = (quem, tabela, linha) => {
    if (!nuvem.acesso.has(quem) || ['profissionais', 'sync_exclusoes'].includes(tabela)) return true;
    const modulos = nuvem.acesso.get(quem).clinicas[daClinica(tabela, linha)];
    return Boolean(modulos) && (!soFicha.has(tabela) || modulos.includes('*') || modulos.includes('ficha_paciente'));
  };
  nuvem.recusar = (tabela, linha, op, quem) => nuvem.acesso.has(quem) && !nuvem.enxerga(quem, tabela, linha);
  nuvem.acesso.set(ANA, { ativo: true, clinicas: { [CLINICA]: ['*'] } });
  nuvem.acesso.set(BIA, { ativo: true, clinicas: { [OUTRA]: ['*'] } });
  nuvem.acesso.set(CAIO, { ativo: true, clinicas: { [CLINICA]: ['agenda'] } });
  for (const [id, quem, nome] of [[71, ANA, 'Ana'], [72, BIA, 'Bia'], [73, CAIO, 'Caio']]) nuvem.semear('profissionais', { id, user_id: quem, nome, ativo: true });
  nuvem.semear('clinicas', { id: CLINICA, nome: 'Centro' });
  nuvem.semear('clinicas', { id: OUTRA, nome: 'Praia' });
  nuvem.semear('pacientes', paciente(4301, { clinica_id: OUTRA, nome: 'Da Praia' }));
  nuvem.semear('paciente_evolucoes', { id: uuid(4302), paciente_id: uuid(2001), texto: 'Evolução antiga' });

  const pc = criarMaquina(nuvem, 'dividido', null, ANA);
  await pc.ciclo();
  const doCentro = pc.banco.contar('pacientes');
  check('cada pessoa recebe só o que é das clínicas dela', doCentro > 0 && !pc.banco.obter('pacientes', uuid(4301)) && pc.banco.contar('paciente_evolucoes') === 1);

  // Ana trabalha sem internet e vai embora antes de a conexão voltar.
  nuvem.foraDoAr = true;
  const consulta = pc.banco.gravar('agendamentos', 'insert', { paciente_id: uuid(2001), clinica_id: CLINICA, data_hora: '2027-03-01T12:00:00Z' });
  const evolucao = pc.banco.gravar('paciente_evolucoes', 'insert', { paciente_id: uuid(2001), texto: 'Escrita sem internet' });
  nuvem.foraDoAr = false;
  await pc.entrar(BIA);
  check('Bia entra: nada do Centro fica no computador', pc.banco.clinicasComDados().every((id) => id === OUTRA) && pc.banco.contar('paciente_evolucoes') === 0, pc.banco.clinicasComDados().join());
  check('…o WhatsApp do Centro não é desligado, porque Ana ainda entra lá', pc.perdeu.length === 1 && pc.perdeu[0].definitivo === false && pc.perdeu[0].manterFila === true, JSON.stringify(pc.perdeu.map((p) => p.definitivo)));
  let estado = await pc.ciclo();
  check('…o trabalho da Ana espera, e a tela diz de quem é', pendentes(pc) === 2 && !nuvem.obter('agendamentos', consulta.id) && estado.pendentes === 0 && JSON.stringify(estado.outros) === JSON.stringify([{ nome: 'Ana', enviar: 2, conferir: 0 }]), JSON.stringify(estado.outros));
  check('…e Bia trabalha normalmente', estado.estado === 'sincronizado' && pc.banco.obter('pacientes', uuid(4301))?.nome === 'Da Praia', estado.estado);

  await pc.entrar(CAIO);
  // Enquanto Caio usa o computador, alguém escreve no site uma evolução que ele não enxerga.
  nuvem.semear('paciente_evolucoes', { id: uuid(4303), paciente_id: uuid(2002), texto: 'Escrita no site com Caio logado' });
  estado = await pc.ciclo();
  check('Caio, da mesma clínica, envia a consulta que a Ana deixou', Boolean(nuvem.obter('agendamentos', consulta.id)));
  check('…a evolução ele não pode enviar: espera a Ana, sem virar recusa', !nuvem.obter('paciente_evolucoes', evolucao.id) && pendentes(pc) === 1 && conflitos(pc).length === 0 && estado.outros[0]?.enviar === 1, JSON.stringify(estado.outros));
  check('…e não aparece na tela dele', pc.banco.contar('pacientes') === doCentro && !pc.banco.obter('paciente_evolucoes', uuid(4303)));

  await pc.entrar(ANA);
  check('Ana volta: o que ela escreveu está na tela antes mesmo de subir', pc.banco.obter('paciente_evolucoes', evolucao.id)?.texto === 'Escrita sem internet');
  estado = await pc.ciclo();
  check('…sobe com o login dela', nuvem.obter('paciente_evolucoes', evolucao.id)?.texto === 'Escrita sem internet' && pendentes(pc) === 0 && estado.estado === 'sincronizado', `${pendentes(pc)} ${estado.estado}`);
  check('…e ela recebe o que apareceu enquanto Caio usava', pc.banco.obter('paciente_evolucoes', uuid(4303))?.texto === 'Escrita no site com Caio logado');

  // O WhatsApp do Centro continua ligado com a Bia no computador: a mensagem não é dela.
  await pc.entrar(BIA);
  await pc.ciclo();
  const mensagem = pc.banco.gravar('whatsapp_mensagens', 'insert', { clinica_id: CLINICA, texto: 'Chegou com a Bia logada' });
  await pc.ciclo();
  await pc.sync.trocouDePessoa();
  estado = await pc.ciclo();
  check('mensagem do WhatsApp de outra clínica espera, sem virar recusa de quem está aqui', !conflitos(pc).length && pendentes(pc) === 1 && !nuvem.obter('whatsapp_mensagens', mensagem.id) && pc.banco.clinicasComDados().join() === String(OUTRA), JSON.stringify([conflitos(pc).length, pendentes(pc), pc.banco.clinicasComDados()]));
  await pc.entrar(ANA);
  await pc.ciclo();
  check('…e sobe quando alguém daquela clínica entra', nuvem.obter('whatsapp_mensagens', mensagem.id)?.texto === 'Chegou com a Bia logada' && pendentes(pc) === 0);

  // Entrou e a nuvem parou de responder antes de dizer o que a pessoa pode ver.
  nuvem.foraDoAr = true;
  await pc.entrar(BIA);
  check('nuvem sem resposta na entrada: vale o último acesso dela neste computador', pc.sync.acessoPronto() && !pc.banco.clinicasComDados().includes(CLINICA));
  await pc.entrar('00000000-0000-4000-8000-00000000000d');
  check('…quem nunca usou este computador não vê nada até ela responder', !pc.sync.acessoPronto());
  nuvem.foraDoAr = false;
  await pc.entrar(ANA);
  await pc.ciclo();
  check('…e com a resposta tudo volta', pc.sync.acessoPronto() && pc.banco.contar('pacientes') === doCentro, `${pc.banco.contar('pacientes')} de ${doCentro}`);

  // Computador que a versão anterior deixou com os dados da Ana: ela não anotava de quem era nada.
  const deAntes = criarMaquina(nuvem, 'deantes', null, ANA);
  await deAntes.ciclo();
  const semDono = deAntes.banco.gravar('tarefas', 'insert', { clinica_id: CLINICA, titulo: 'da versão anterior' });
  deAntes.banco.bruto.exec("UPDATE sync_outbox SET usuario_id = NULL; DELETE FROM sync_meta WHERE chave LIKE 'acesso%'; DELETE FROM sync_posicoes");
  deAntes.banco.fechar();
  nuvem.foraDoAr = true;
  const atualizado = criarMaquina(nuvem, 'deantes', deAntes.arquivo, ANA);
  check('recém-atualizado e sem internet: quem já usava continua trabalhando', atualizado.sync.acessoPronto());
  await atualizado.entrar(BIA);
  check('…outra pessoa não vê nada antes de a nuvem responder', !atualizado.sync.acessoPronto());
  nuvem.foraDoAr = false;
  estado = await atualizado.ciclo();
  check('…depois vê só o que é dela, e o que não diz de quem é espera alguém da clínica', atualizado.sync.acessoPronto() && atualizado.banco.clinicasComDados().join() === String(OUTRA) && pendentes(atualizado) === 1 && !conflitos(atualizado).length && JSON.stringify(estado.outros) === JSON.stringify([{ nome: null, enviar: 1, conferir: 0 }]), JSON.stringify([atualizado.banco.clinicasComDados(), pendentes(atualizado), estado.outros]));
  await atualizado.entrar(CAIO);
  await atualizado.ciclo();
  check('…e sobe com ela', nuvem.obter('tarefas', semDono.id)?.titulo === 'da versão anterior' && pendentes(atualizado) === 0);
  nuvem.tabelas.get('tarefas').delete(semDono.id);

  // Enquanto Bia usa o computador, um registro que a Ana editou sem internet é excluído no site.
  const excluida = nuvem.semear('tarefas', { id: uuid(4305), clinica_id: CLINICA, titulo: 'da Ana' });
  // …e um paciente que tem um aviso de saída antigo (mudou de unidade e voltou) recebe uma correção.
  const mudou = nuvem.semear('pacientes', paciente(4306, { telefone: '1' }));
  nuvem.tabelas.get('sync_exclusoes').set('x4306', { id: 900002, tabela: 'pacientes', linha_id: mudou.id, clinica_id: OUTRA, excluido_em: textoDeMicros(micros(mudou.updated_at) - 1_000_000) });
  await pc.ciclo();
  nuvem.foraDoAr = true;
  pc.banco.gravar('tarefas', 'update', { titulo: 'da Ana, editada' }, excluida.id);
  pc.banco.gravar('pacientes', 'update', { telefone: '2' }, mudou.id);
  nuvem.foraDoAr = false;
  await pc.entrar(BIA);
  await pc.ciclo();
  nuvem.tabelas.get('tarefas').delete(excluida.id);
  await esperar(1_100);
  nuvem.tabelas.get('sync_exclusoes').set('x4305', { id: 900003, tabela: 'tarefas', linha_id: excluida.id, clinica_id: CLINICA, excluido_em: nuvem.agora() });
  await pc.entrar(ANA);
  await pc.ciclo();
  await pc.ciclo();
  const [daAna] = conflitos(pc);
  check('excluído no site enquanto a edição esperava a dona voltar: ela fica sabendo', conflitos(pc).length === 1 && daAna.linha_id === excluida.id && daAna.versao_local?.titulo === 'da Ana, editada', JSON.stringify(conflitos(pc).map((c) => [c.tabela, c.versao_local?.titulo])));
  check('aviso de exclusão antigo não derruba o paciente que voltou, nem a correção dele', nuvem.obter('pacientes', mudou.id).telefone === '2' && pc.banco.obter('pacientes', mudou.id)?.telefone === '2');
  pc.banco.resolverConflito(daAna.id, 'remoto');

  // Troca de pessoa com a leitura da anterior no ar.
  nuvem.semear('pacientes', paciente(4304, { nome: 'Chegou no meio' }));
  nuvem.aoPedir = (op, tabela) => {
    if (tabela === 'pacientes') pc.pessoa = BIA;
  };
  await pc.ciclo();
  nuvem.aoPedir = () => {};
  check('troca no meio do ciclo: o que vinha para a anterior não é gravado', pc.banco.obter('pacientes', uuid(4304)) === null);
  check('…nem conta como lido pela nova', pc.banco.bruto.prepare("SELECT COUNT(*) AS n FROM sync_posicoes WHERE usuario = ? AND tabela = 'pacientes' AND posicao LIKE ?").get(BIA, `%${uuid(4304)}%`).n === 0);
  await pc.entrar(ANA);
  await pc.ciclo();
  check('…e Ana recebe quando volta', pc.banco.obter('pacientes', uuid(4304))?.nome === 'Chegou no meio');

  // Acesso retirado, com trabalho que não chegou a subir.
  nuvem.foraDoAr = true;
  pc.banco.gravar('pacientes', 'update', { telefone: 'não subiu' }, uuid(2001));
  nuvem.foraDoAr = false;
  const acessoDaAna = nuvem.acesso.get(ANA);
  nuvem.acesso.set(ANA, { ativo: true, clinicas: { [OUTRA]: ['agenda'] } });
  nuvem.recusar = () => ({ status: 503, message: 'fora' });
  pc.perdeu.length = 0;
  await pc.entrar(ANA);
  check('acesso retirado: a primeira resposta sozinha não apaga nada', pc.banco.contar('pacientes') > 1 && pc.perdeu.length === 0);
  await pc.ciclo();
  check('…a segunda igual tira a clínica do computador', pc.banco.clinicasComDados().join() === String(OUTRA) && pc.perdeu[0]?.clinicaId === CLINICA, pc.banco.clinicasComDados().join());
  const [aviso] = conflitos(pc);
  check('…a pessoa é avisada do que não chegou a subir', aviso?.resolucao === 'aviso' && aviso.motivo === 'acesso_retirado' && aviso.versao_local.nome === 'Centro' && aviso.versao_local.descartadas.pacientes === 1, JSON.stringify(aviso?.versao_local));
  check('…e disputa já resolvida daquela clínica também sai', pc.banco.bruto.prepare('SELECT COUNT(*) AS n FROM sync_conflitos WHERE CAST(clinica_id AS INTEGER) = ? AND resolvido_em IS NOT NULL').get(CLINICA).n === 0);
  const bruto = fs.readFileSync(pc.arquivo);
  check('…e o nome dos pacientes não fica no arquivo', !bruto.includes('Chegou no meio') && !bruto.includes('Escrita sem internet'));
  nuvem.recusar = () => false;
  nuvem.acesso.set(ANA, acessoDaAna);
  await pc.ciclo();
  await pc.entrar(ANA);
  await pc.ciclo();
  check('acesso devolvido: a clínica desce inteira de novo', pc.banco.contar('pacientes') === doCentro + 2, `${pc.banco.contar('pacientes')} de ${doCentro + 2}`);

  // Conta desligada pela clínica.
  nuvem.acesso.set(ANA, { ativo: false, clinicas: {} });
  await pc.entrar(ANA);
  await pc.entrar(ANA);
  check('conta desligada: sai tudo do computador e a sessão fecha', pc.desligada && pc.banco.contar('pacientes') === 0);
  nuvem.enxerga = () => true;
}

// ---------------------------------------------------------------------- roda
await rodar('SINCRONIZAÇÃO (nuvem de mentira)', async (novaNuvem) => {
  const nuvem = await novaNuvem();
  const { a, b } = await cenarioCopiaInicial(nuvem);
  await cenarioSemInternet(nuvem, a);
  await cenarioConflito(nuvem, a, b);
  await cenarioExclusao(nuvem, a, b);
  await cenarioRecusa(nuvem, a);
  await cenarioColunas(nuvem);
  await cenarioVersaoAnterior(nuvem);
  await cenarioBancoDanificado(nuvem);
  await cenarioNuvemAntiga(nuvem);
  await cenarioDependencia(nuvem);
  await cenarioRedeNoCaminho(nuvem);
  await cenarioPasseRecusado(nuvem);
  await cenarioRelogio(nuvem);
  await cenarioPessoas(nuvem);
  await cenarioNovidades(await novaNuvem());
  await cenarioFichasPesadas(await novaNuvem());
});
