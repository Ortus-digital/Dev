#!/usr/bin/env node
/**
 * O que a pessoa escreveu não se perde: o motor de sincronização de verdade contra a nuvem de mentira
 * (scripts/desktop-nuvem.mjs), nos caminhos em que um texto, uma ficha ou uma exclusão poderia sumir sem aviso.
 *
 * Cada cenário tem a sua nuvem e os seus computadores. Contra o banco de verdade, com as permissões e os gatilhos, a
 * prova é _ambiente-teste/aplicativo-banco.mjs.
 *
 * Uso: node scripts/desktop-perdas-teste.mjs   (roda junto do npm run desktop:teste)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  CLINICA, PESSOA, RECUSA_CONSULTA, check, conflitos, criarMaquina, esperar, micros, novaPasta, paciente, pendentes, rodar, textoDeMicros, uuid,
} from './desktop-nuvem.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { sqlCriacao } = require('../desktop/lib/esquema.cjs');

const [ANA, BIA] = ['e', 'f'].map((letra) => `00000000-0000-4000-8000-00000000000${letra}`);
const OUTRA = 18;
const json = (valor) => JSON.stringify(valor);
const igual = (a, b) => json(a) === json(b);
/** A pessoa pede para sincronizar agora. */
const jaJa = (pc) => pc.sync.sincronizarAgora({ semEsperar: true });
const dente = (cond, faces = {}) => ({ cond, faces });
const consulta = (n, extra = {}) => ({ id: n, paciente_id: uuid(1), clinica_id: CLINICA, data_hora: '2027-05-01T12:00:00+00:00', status: 'confirmado', created_at: '2026-12-01T10:00:00+00:00', ...extra });
/** Uma hora do servidor, em relação a agora. */
const ha = (nuvem, segundos) => textoDeMicros((Date.now() + nuvem.adiantada - segundos * 1000) * 1000);
const campos = (c) => (c.operacao?.mudancas ? Object.keys(c.operacao.mudancas) : null);

/** Assinatura suspensa: cada gravação é recusada, e a pessoa continua trabalhando. */
async function recusasSeguidas(nuvem) {
  for (const ordem of ['da mais nova para a mais velha', 'da mais velha para a mais nova']) {
    const pc = criarMaquina(nuvem, 'suspensa');
    const alvo = nuvem.semear('pacientes', paciente(1, { telefone: '0' }));
    nuvem.semear('agendamentos', consulta(801));
    await pc.ciclo();
    nuvem.recusar = () => RECUSA_CONSULTA;
    for (const telefone of ['1', '2', '3']) {
      pc.banco.gravar('pacientes', 'update', { telefone }, alvo.id);
      await pc.ciclo();
    }
    pc.banco.gravar('pacientes', 'update', { email: 'novo@x.test' }, alvo.id);
    await pc.ciclo();
    pc.banco.gravar('agendamentos', 'update', { observacoes: 'trazer exame' }, 801);
    await pc.ciclo();
    pc.banco.gravar('agendamentos', 'update', { status: 'concluido', data_pagamento: '2026-12-24T12:00:00.000Z' }, 801);
    await pc.ciclo();
    const lista = conflitos(pc);
    check(`modo de consulta: um item por registro, de antes da primeira mudança até depois da última (${ordem})`,
      lista.length === 2 && igual(lista.find((c) => c.tabela === 'pacientes').operacao.mudancas, { telefone: { de: '0', para: '3' }, email: { de: null, para: 'novo@x.test' } }) && igual(campos(lista[0]).sort(), ['data_pagamento', 'observacoes', 'status']), json(lista.map((c) => c.operacao)));
    nuvem.recusar = () => false;
    for (const c of ordem.startsWith('da mais nova') ? lista : [...lista].reverse()) pc.banco.resolverConflito(c.id, 'local');
    await pc.ciclo();
    const [la, marcada] = [nuvem.obter('pacientes', alvo.id), nuvem.obter('agendamentos', 801)];
    check('…"tentar enviar de novo": a nuvem e o computador ficam com o último valor', la.telefone === '3' && la.email === 'novo@x.test' && marcada.status === 'concluido' && marcada.observacoes === 'trazer exame' && pc.banco.obter('pacientes', alvo.id).telefone === '3' && !conflitos(pc).length && !pendentes(pc), json([la.telefone, la.email, marcada.status, conflitos(pc).length]));
  }

  // Descartar devolve o que está na nuvem, também na ficha preenchida em mais de uma vez.
  const pc = criarMaquina(nuvem, 'descarta');
  const alvo = nuvem.semear('pacientes', paciente(1, { telefone: '0', ficha_medica: { condicoes: ['Asma'] } }));
  await pc.ciclo();
  nuvem.recusar = () => RECUSA_CONSULTA;
  const ficha = () => pc.banco.obter('pacientes', alvo.id).ficha_medica;
  for (const mudar of [(f) => ({ ...f, anamnese: { queixa: 'dor' } }), (f) => ({ ...f, anamnese: { ...f.anamnese, historico: 'canal' } }), (f) => ({ ...f, odontograma: { 16: dente('coroa') }, condicoes: [] })]) {
    pc.banco.gravar('pacientes', 'update', { ficha_medica: mudar(ficha()), telefone: String(Math.random()) }, alvo.id);
    await pc.ciclo();
  }
  const [unico, ...resto] = conflitos(pc);
  nuvem.recusar = () => false;
  pc.banco.resolverConflito(unico.id, 'remoto');
  await pc.ciclo();
  const volta = pc.banco.obter('pacientes', alvo.id);
  check('descartar a ficha preenchida em três vezes devolve a da nuvem', !resto.length && volta.telefone === '0' && igual(volta.ficha_medica.condicoes, ['Asma']) && !Object.keys(volta.ficha_medica.anamnese ?? {}).length && !Object.keys(volta.ficha_medica.odontograma ?? {}).length && igual(nuvem.obter('pacientes', alvo.id).ficha_medica, { condicoes: ['Asma'] }) && !pendentes(pc), json(volta));

  // Mudou e voltou ao que era: não há o que decidir.
  nuvem.recusar = () => RECUSA_CONSULTA;
  for (const telefone of ['9', '0']) {
    pc.banco.gravar('pacientes', 'update', { telefone }, alvo.id);
    await pc.ciclo();
  }
  await pc.ciclo();
  check('mudou, foi recusado e a pessoa voltou atrás: a lista fica vazia', !conflitos(pc).length && !pendentes(pc) && pc.banco.obter('pacientes', alvo.id).telefone === '0', json(conflitos(pc).map((c) => c.operacao)));

  // Recusado por uma regra, corrigido em seguida.
  nuvem.recusar = (tabela, linha) => (linha.telefone === 'ruim' ? { status: 400, code: 'P0001', message: 'Telefone inválido.' } : false);
  pc.banco.gravar('pacientes', 'update', { telefone: 'ruim', cidade: 'Natal' }, alvo.id);
  await pc.ciclo();
  const recusado = conflitos(pc).length;
  pc.banco.gravar('pacientes', 'update', { telefone: 'bom' }, alvo.id);
  const sobrou = conflitos(pc);
  await pc.ciclo();
  check('corrigir o campo recusado tira só ele da lista, e o que é novo sobe', recusado === 1 && sobrou.length === 1 && igual(campos(sobrou[0]), ['cidade']) && nuvem.obter('pacientes', alvo.id).telefone === 'bom', json([recusado, sobrou.map(campos), nuvem.obter('pacientes', alvo.id).telefone]));
  pc.banco.resolverConflito(sobrou[0]?.id, 'local');
  await pc.ciclo();
  check('…e o resto da edição vai quando ela pede', nuvem.obter('pacientes', alvo.id).cidade === 'Natal' && nuvem.obter('pacientes', alvo.id).telefone === 'bom' && !conflitos(pc).length);

  // A pessoa muda de novo com a primeira gravação ainda no ar.
  nuvem.recusar = (tabela, linha) => (linha.telefone === 'A' ? RECUSA_CONSULTA : false);
  nuvem.aoPedir = (metodo, tabela) => {
    if (metodo !== 'PATCH' || tabela !== 'pacientes') return;
    nuvem.aoPedir = () => {};
    pc.banco.gravar('pacientes', 'update', { telefone: 'B' }, alvo.id);
  };
  pc.banco.gravar('pacientes', 'update', { telefone: 'A' }, alvo.id);
  await pc.ciclo();
  const noMeio = [conflitos(pc).length, pendentes(pc)];
  await pc.ciclo();
  check('mudou de novo enquanto a primeira ia e era recusada: vale a segunda, sem item na lista', igual(noMeio, [0, 1]) && nuvem.obter('pacientes', alvo.id).telefone === 'B' && !conflitos(pc).length && !pendentes(pc), json([noMeio, nuvem.obter('pacientes', alvo.id).telefone]));

  // Outra pessoa mudou o mesmo campo depois da recusa.
  nuvem.recusar = () => RECUSA_CONSULTA;
  pc.banco.gravar('pacientes', 'update', { telefone: 'minha', nome: 'Nome daqui' }, alvo.id);
  await pc.ciclo();
  nuvem.recusar = () => false;
  nuvem.semear('pacientes', { ...nuvem.obter('pacientes', alvo.id), telefone: 'dela' });
  await pc.ciclo();
  pc.banco.resolverConflito(conflitos(pc)[0]?.id, 'local');
  await pc.ciclo();
  const [disputa] = conflitos(pc);
  check('"tentar de novo" não passa por cima do que outra pessoa mudou depois: vira escolha, e o resto sobe', nuvem.obter('pacientes', alvo.id).telefone === 'dela' && nuvem.obter('pacientes', alvo.id).nome === 'Nome daqui' && disputa?.escolhido === 'remoto' && igual(disputa.campos, [{ coluna: 'telefone', nosso: 'minha', deles: 'dela' }]), json([nuvem.obter('pacientes', alvo.id), disputa?.campos]));
  pc.banco.resolverConflito(disputa.id, 'local');
  await pc.ciclo();
  check('…e a escolha dela vale', nuvem.obter('pacientes', alvo.id).telefone === 'minha' && !conflitos(pc).length);

  // Exclusão recusada, e a pessoa continua trabalhando no registro que voltou.
  nuvem.recusar = () => RECUSA_CONSULTA;
  pc.banco.gravar('agendamentos', 'delete', null, 801);
  await pc.ciclo();
  pc.banco.gravar('agendamentos', 'update', { observacoes: 'fica' }, 801);
  await pc.ciclo();
  const doRegistro = conflitos(pc).filter((c) => c.tabela === 'agendamentos');
  nuvem.recusar = () => false;
  for (const c of doRegistro) pc.banco.resolverConflito(c.id, 'local');
  await pc.ciclo();
  check('exclusão recusada e depois o registro editado: "tentar de novo" não o exclui', doRegistro.length === 1 && doRegistro[0].operacao.op === 'update' && nuvem.obter('agendamentos', 801)?.observacoes === 'fica', json(doRegistro.map((c) => c.operacao)));
}

/** A alteração de ficha espera na fila, e a linha não está mais neste computador na hora de enviar. */
async function colunaInteiraNuncaVazia(nuvem) {
  const CASOS = [
    ['pacientes', 'ficha_medica', paciente(11), { condicoes: ['Alergia a penicilina'], odontograma: { 16: dente('coroa') } }, (v) => ({ ...v, odontograma: { ...v.odontograma, 11: dente('normal', { O: 'carie' }) } })],
    ['paciente_anamneses', 'respostas', { id: uuid(12), paciente_id: uuid(11), status: 'rascunho' }, { q1: 'Dor', q2: 'Não' }, (v) => ({ ...v, q3: 'Penicilina' })],
    ['configuracoes_clinica', 'valor', { id: 13, clinica_id: CLINICA, chave: 'preferencias' }, { fuso: 'America/Recife', nome: 'Centro' }, (v) => ({ ...v, telefone: '82' })],
    ['kanban_cartoes', 'checklist', { id: 14, clinica_id: String(CLINICA), paciente_id: uuid(11), created_at: '2026-12-01T10:00:00+00:00' }, { cor: true, molde: false }, (v) => ({ ...v, molde: true })],
  ];
  for (const [tabela, coluna, linha, valor, mudar] of CASOS) {
    for (const leitura of ['falha no banco', 'volta ao normal']) {
      const pc = criarMaquina(nuvem, 'sem-linha');
      nuvem.semear(tabela, { ...linha, [coluna]: valor });
      await pc.ciclo();
      nuvem.foraDoAr = true;
      pc.banco.gravar(tabela, 'update', { [coluna]: mudar(pc.banco.obter(tabela, linha.id)[coluna]) }, linha.id);
      pc.banco.removerRemoto(tabela, linha.id);
      nuvem.foraDoAr = false;
      const enviados = [];
      nuvem.recusar = (t, l, metodo) => { if (t === tabela && metodo !== 'DELETE') enviados.push(l[coluna]); return false; };
      if (leitura === 'falha no banco') nuvem.aoPedir = (metodo, t) => { if (metodo === 'GET' && t === tabela) throw Object.assign(new Error('canceling statement due to statement timeout'), { status: 500, code: '57014' }); };
      await jaJa(pc);
      nuvem.aoPedir = () => {};
      await jaJa(pc);
      nuvem.recusar = () => false;
      const la = nuvem.obter(tabela, linha.id)[coluna];
      check(`${tabela}.${coluna} com a linha fora do computador (a leitura ${leitura}): nunca sobe vazia, e a alteração chega`, enviados.every(Boolean) && igual(Object.keys(la).sort(), Object.keys(mudar(valor)).sort()) && igual(la, { ...valor, ...mudar(valor) }) && igual(pc.banco.obter(tabela, linha.id)[coluna], la) && !pendentes(pc) && !conflitos(pc).length, json([enviados, la, pendentes(pc)]));
      nuvem.tabelas.get(tabela).delete(String(linha.id));
    }
  }

  // Uma pessoa edita a ficha e outra, no mesmo computador, exclui o paciente antes do envio.
  const pc = criarMaquina(nuvem, 'duas-pessoas', null, ANA);
  const alvo = nuvem.semear('pacientes', paciente(15, { ficha_medica: { condicoes: ['Alergia a penicilina'] } }));
  await pc.ciclo();
  nuvem.foraDoAr = true;
  pc.banco.gravar('pacientes', 'update', { ficha_medica: { condicoes: ['Alergia a penicilina'], texto_livre: 'canal no 36' } }, alvo.id);
  pc.pessoa = BIA;
  pc.banco.gravar('pacientes', 'delete', null, alvo.id);
  nuvem.foraDoAr = false;
  nuvem.recusar = (tabela, linha, metodo) => metodo === 'DELETE';
  await pc.ciclo();
  await pc.ciclo();
  nuvem.recusar = () => false;
  check('uma pessoa edita a ficha, outra exclui o paciente e a nuvem não deixa: a ficha fica inteira, com a edição', igual(nuvem.obter('pacientes', alvo.id).ficha_medica, { condicoes: ['Alergia a penicilina'], texto_livre: 'canal no 36' }) && Boolean(pc.banco.obter('pacientes', alvo.id)), json(nuvem.obter('pacientes', alvo.id).ficha_medica));
  pc.banco.listarConflitos().forEach((c) => pc.banco.resolverConflito(c.id, 'local'));
}

/** O acesso acaba com trabalho por enviar, e volta depois. */
async function acessoQueVaiEVolta(nuvem) {
  const pc = criarMaquina(nuvem, 'acesso', null, ANA);
  for (let i = 0; i < 30; i += 1) nuvem.semear('pacientes', paciente(100 + i));
  const total = nuvem.linhas('pacientes').length;
  const podeTudo = { ativo: true, clinicas: { [CLINICA]: ['*'], [OUTRA]: ['agenda'] } };
  nuvem.acesso.set(ANA, podeTudo);
  nuvem.enxerga = (quem, tabela, linha) => !nuvem.acesso.has(quem) || linha.clinica_id == null || Number(linha.clinica_id) in nuvem.acesso.get(quem).clinicas;
  nuvem.recusar = (tabela, linha, metodo, quem) => !nuvem.enxerga(quem, tabela, linha);
  await pc.ciclo();
  const tinha = pc.banco.contar('pacientes');

  // Sem internet: três registros mexidos, um deles duas vezes.
  nuvem.foraDoAr = true;
  const novo = pc.banco.gravar('pacientes', 'insert', { nome: 'Não subiu', clinica_id: CLINICA });
  pc.banco.gravar('pacientes', 'update', { telefone: '9' }, uuid(100));
  pc.banco.gravar('pacientes', 'update', { telefone: '8' }, uuid(100));
  pc.banco.gravar('pacientes', 'delete', null, uuid(101));
  nuvem.foraDoAr = false;
  nuvem.acesso.set(ANA, { ativo: true, clinicas: { [OUTRA]: ['agenda'] } });
  await jaJa(pc);
  const recusadas = conflitos(pc).filter((c) => c.resolucao === 'recusado').length;
  await jaJa(pc);
  const [aviso, ...outros] = conflitos(pc);
  check('acesso retirado: o que a nuvem já tinha recusado entra na conta do aviso', recusadas === 2 && !outros.length && aviso?.motivo === 'acesso_retirado' && aviso.versao_local.descartadas.pacientes === 2 && igual(pc.descartou.map(([, quantas]) => quantas), [2]) && !pc.banco.contar('pacientes'), json([recusadas, aviso?.versao_local, pc.descartou]));
  pc.banco.resolverConflito(aviso.id, 'local');
  nuvem.acesso.set(ANA, podeTudo);
  await jaJa(pc);
  await jaJa(pc);
  check('acesso devolvido: desce tudo, também o que a pessoa tinha excluído e não chegou a subir', tinha === total && pc.banco.contar('pacientes') === total && Boolean(pc.banco.obter('pacientes', uuid(101))) && !pc.banco.obter('pacientes', novo.id), json([tinha, total, pc.banco.contar('pacientes')]));

  // A internet cai logo depois de os dados saírem, antes de o acesso novo ser guardado.
  for (const reabre of [false, true]) {
    const caindo = criarMaquina(nuvem, 'caindo', null, ANA, { aoPerderClinica: () => { nuvem.foraDoAr = true; } });
    await caindo.ciclo();
    nuvem.acesso.set(ANA, { ativo: true, clinicas: { [OUTRA]: ['agenda'] } });
    await jaJa(caindo);
    await jaJa(caindo);
    const vazio = [nuvem.foraDoAr, caindo.banco.contar('pacientes')];
    nuvem.foraDoAr = false;
    nuvem.acesso.set(ANA, podeTudo);
    if (reabre) caindo.banco.fechar();
    const depois = reabre ? criarMaquina(nuvem, 'caindo', caindo.arquivo, ANA) : caindo;
    const estado = await jaJa(depois);
    check(`acesso tirado e devolvido com a internet caindo no meio${reabre ? ', e o programa reaberto' : ''}: a clínica desce inteira`, igual(vazio, [true, 0]) && estado.estado === 'sincronizado' && depois.banco.contar('pacientes') === total, json([vazio, estado.estado, depois.banco.contar('pacientes'), total]));
  }

  // Quem não entra naquela clínica não precisa ler a dela inteira de novo.
  nuvem.acesso.set(BIA, { ativo: true, clinicas: { [OUTRA]: ['*'] } });
  nuvem.semear('pacientes', paciente(150, { clinica_id: OUTRA }));
  const dividido = criarMaquina(nuvem, 'dividido', null, BIA);
  await dividido.ciclo();
  await dividido.entrar(ANA);
  await dividido.ciclo();
  await dividido.entrar(BIA);
  await dividido.ciclo();
  const posicoes = (quem) => dividido.banco.bruto.prepare('SELECT COUNT(*) AS n FROM sync_posicoes WHERE usuario = ?').get(quem).n;
  check('sair da frente os dados de uma clínica: quem entra nela relê do começo, e só quem entra nela', posicoes(ANA) === 0 && posicoes(BIA) > 0, json([posicoes(ANA), posicoes(BIA)]));
  nuvem.acesso.clear();
  nuvem.enxerga = () => true;
  nuvem.recusar = () => false;
}

/** Uma gravação que demora aparece com o carimbo da hora em que começou, mais antigo que o que já foi lido. */
async function gravacaoQueDemora(nuvem) {
  const pc = criarMaquina(nuvem, 'demora');
  nuvem.semear('pacientes', paciente(200));
  await pc.ciclo();
  const tarefa = nuvem.semear('tarefas', { id: uuid(202), clinica_id: CLINICA, titulo: 'sai depois' });
  await pc.ciclo();
  const devolvido = nuvem.semear('pacientes', paciente(201, { nome: 'Devolvido da cópia' }), ha(nuvem, 50));
  nuvem.tabelas.get('tarefas').delete(tarefa.id);
  nuvem.tabelas.get('sync_exclusoes').set('demora', { id: 910001, tabela: 'tarefas', linha_id: tarefa.id, clinica_id: CLINICA, excluido_em: ha(nuvem, 0) });
  nuvem.tabelas.get('sync_exclusoes').set('normal', { id: 910002, tabela: 'tarefas', linha_id: uuid(299), clinica_id: CLINICA, excluido_em: ha(nuvem, -1) });
  nuvem.pedidos.length = 0;
  await pc.ciclo();
  const pedidos = nuvem.pedidosDe('pacientes').length;
  const antes = Boolean(pc.banco.obter('pacientes', devolvido.id));
  // Um minuto depois, pelo relógio da nuvem.
  nuvem.adiantada += 61_000;
  await pc.ciclo();
  check('gravação que demorou a aparecer chega em até um minuto, sem pedir tudo a cada ciclo', !antes && pedidos === 1 && pc.banco.obter('pacientes', devolvido.id)?.nome === 'Devolvido da cópia', json([antes, pedidos]));
  check('…e o aviso de exclusão também', !pc.banco.obter('tarefas', tarefa.id));

  const outra = nuvem.semear('pacientes', paciente(203, { nome: 'Outra que demorou' }), ha(nuvem, 40));
  await jaJa(pc);
  check('…"Sincronizar agora" confere na hora', pc.banco.obter('pacientes', outra.id)?.nome === 'Outra que demorou');

  // Reler a mesma versão não mexe no que espera decisão na tela.
  nuvem.recusar = () => RECUSA_CONSULTA;
  const recente = nuvem.semear('pacientes', paciente(204, { telefone: '1' }));
  await jaJa(pc);
  pc.banco.gravar('pacientes', 'update', { telefone: 'recusado' }, recente.id);
  await jaJa(pc);
  await jaJa(pc);
  check('reler o que já se tinha não apaga da tela o que foi recusado', pc.banco.obter('pacientes', recente.id).telefone === 'recusado' && conflitos(pc).length === 1);
  pc.banco.resolverConflito(conflitos(pc)[0]?.id, 'remoto');
  nuvem.recusar = () => false;
  nuvem.adiantada = 0;
}

/** Excluído, mantido e excluído de novo: vale a hora da nuvem, em qualquer ordem de chegada. */
async function exclusoesEHoras(nuvem) {
  const pc = criarMaquina(nuvem, 'exclui');
  const voltou = nuvem.semear('tarefas', { id: uuid(301), clinica_id: CLINICA, titulo: 'Ligar para o convênio' });
  nuvem.tabelas.get('sync_exclusoes').set('x301', { id: 920001, tabela: 'tarefas', linha_id: voltou.id, clinica_id: CLINICA, excluido_em: textoDeMicros(micros(voltou.updated_at) - 5_000_000) });
  await pc.ciclo();
  nuvem.foraDoAr = true;
  pc.banco.gravar('tarefas', 'delete', null, voltou.id);
  pc.banco.limparPosicoes();
  nuvem.foraDoAr = false;
  await pc.ciclo();
  check('aviso de exclusão antigo não consome a exclusão nova: ela chega à nuvem', !nuvem.obter('tarefas', voltou.id) && !pendentes(pc) && !conflitos(pc).length);

  // Computador 40 minutos adiantado (visto daqui, a nuvem está 40 minutos atrás).
  nuvem.adiantada = -40 * 60_000;
  const adiantado = criarMaquina(nuvem, 'adiantado');
  const disputada = nuvem.semear('tarefas', { id: uuid(302), clinica_id: CLINICA, titulo: 'Pedir material' }, ha(nuvem, 60));
  await adiantado.ciclo();
  nuvem.foraDoAr = true;
  adiantado.banco.gravar('tarefas', 'delete', null, disputada.id);
  nuvem.foraDoAr = false;
  nuvem.tabelas.get('tarefas').delete(disputada.id);
  nuvem.tabelas.get('sync_exclusoes').set('x302', { id: 920002, tabela: 'tarefas', linha_id: disputada.id, clinica_id: CLINICA, excluido_em: ha(nuvem, 0) });
  await adiantado.ciclo();
  nuvem.semear('tarefas', { ...disputada, titulo: 'Pedir material (urgente)' }, ha(nuvem, -2));
  await adiantado.ciclo();
  check('relógio adiantado não esconde o registro que alguém trouxe de volta', adiantado.banco.obter('tarefas', disputada.id)?.titulo === 'Pedir material (urgente)');
}

/** Manter um registro não regrava a versão que a disputa guardou: ele pode ter mudado de novo. */
async function manterNaoRegrava(nuvem) {
  const dono = criarMaquina(nuvem, 'mantem');
  const alvo = nuvem.semear('pacientes', paciente(303, { telefone: '1' }));
  await dono.ciclo();
  nuvem.foraDoAr = true;
  dono.banco.gravar('pacientes', 'delete', null, alvo.id);
  nuvem.foraDoAr = false;
  nuvem.semear('pacientes', { ...alvo, telefone: '2' }, ha(nuvem, -3));
  await dono.ciclo();
  const [disputa] = conflitos(dono);
  nuvem.semear('pacientes', { ...nuvem.obter('pacientes', alvo.id), ficha_medica: { condicoes: ['Alergia a látex'] } }, ha(nuvem, -4));
  await dono.ciclo();
  dono.banco.resolverConflito(disputa.id, 'remoto');
  await dono.ciclo();
  check('"manter a nuvem" depois de ela mudar de novo: o que é mais novo continua lá', disputa.escolhido === 'remoto' && nuvem.obter('pacientes', alvo.id).telefone === '2' && igual(nuvem.obter('pacientes', alvo.id).ficha_medica, { condicoes: ['Alergia a látex'] }) && igual(dono.banco.obter('pacientes', alvo.id).ficha_medica, { condicoes: ['Alergia a látex'] }), json(nuvem.obter('pacientes', alvo.id)));

  // "Manter este computador" numa escolha que ficou velha: outra pessoa já escreveu outra coisa no lugar.
  const quem = criarMaquina(nuvem, 'decide');
  const cadastro = nuvem.semear('pacientes', paciente(305, { telefone: '1', email: 'a@x.test' }));
  const tarefa = nuvem.semear('tarefas', { id: uuid(306), clinica_id: CLINICA, titulo: 'Ligar', descricao: 'manhã', status: 'a_fazer' });
  await quem.ciclo();
  nuvem.foraDoAr = true;
  quem.banco.gravar('pacientes', 'update', { telefone: 'daqui', email: 'daqui@x.test' }, cadastro.id);
  quem.banco.gravar('tarefas', 'update', { titulo: 'Ligar hoje', descricao: 'daqui' }, tarefa.id);
  nuvem.foraDoAr = false;
  nuvem.semear('pacientes', { ...cadastro, telefone: '2', email: 'b@x.test' }, ha(nuvem, -3));
  nuvem.semear('tarefas', { ...tarefa, descricao: 'tarde' }, ha(nuvem, -3));
  await quem.ciclo();
  nuvem.semear('pacientes', { ...nuvem.obter('pacientes', cadastro.id), telefone: 'mais novo' }, ha(nuvem, -4));
  nuvem.semear('tarefas', { ...nuvem.obter('tarefas', tarefa.id), descricao: 'mais nova' }, ha(nuvem, -4));
  await quem.ciclo();
  const respostas = conflitos(quem).map((c) => quem.banco.resolverConflito(c.id, 'local'));
  await quem.ciclo();
  const deNovo = Object.fromEntries(conflitos(quem).map((c) => [c.tabela, c.campos]));
  check('"manter este computador" depois de outra pessoa mudar de novo: o que ela escreveu fica, e a pergunta volta com o valor de agora', nuvem.obter('pacientes', cadastro.id).telefone === 'mais novo' && nuvem.obter('pacientes', cadastro.id).email === 'daqui@x.test' && nuvem.obter('tarefas', tarefa.id).descricao === 'mais nova'
    && igual(respostas, ['voltou', 'voltou']) && igual(deNovo.pacientes, [{ coluna: 'telefone', nosso: 'daqui', deles: 'mais novo' }]) && igual(deNovo.tarefas, [{ coluna: 'titulo', nosso: 'Ligar hoje', deles: 'Ligar' }, { coluna: 'descricao', nosso: 'daqui', deles: 'mais nova' }]), json([nuvem.obter('pacientes', cadastro.id), nuvem.obter('tarefas', tarefa.id), deNovo]));
  for (const c of conflitos(quem)) quem.banco.resolverConflito(c.id, 'local');
  await quem.ciclo();
  check('…e agora a escolha vale', nuvem.obter('pacientes', cadastro.id).telefone === 'daqui' && nuvem.obter('tarefas', tarefa.id).titulo === 'Ligar hoje' && nuvem.obter('tarefas', tarefa.id).descricao === 'daqui' && !conflitos(quem).length && !pendentes(quem), json([nuvem.obter('tarefas', tarefa.id), conflitos(quem).length]));

  // A pessoa excluiu, a nuvem aceitou e a resposta se perdeu: o arquivo também sai do site.
  const documento = nuvem.semear('paciente_documentos', { id: uuid(304), paciente_id: alvo.id, nome: 'raio-x', storage_path: 'pacientes/x/documentos/1_raio-x.jpg', criado_em: '2026-12-01T10:00:00+00:00' });
  await jaJa(dono);
  dono.banco.gravar('paciente_documentos', 'delete', null, documento.id);
  nuvem.perderRespostaDoProximoEnvio = true;
  await jaJa(dono);
  await jaJa(dono);
  check('documento excluído com a resposta perdida: o pedido de apagar o arquivo sai uma vez', igual(dono.arquivosApagados, [documento.storage_path]) && !pendentes(dono), json(dono.arquivosApagados));
}

/** O mesmo cadastro feito em dois computadores sem internet. */
async function mesmoCadastro(nuvem) {
  nuvem.unicas = { tratamentos_base: ['clinica_id', 'nome'], profissionais_horarios: ['profissional_id', 'clinica_id'] };
  const [primeiro, segundo] = [criarMaquina(nuvem, 'recepcao'), criarMaquina(nuvem, 'consultorio')];
  await primeiro.ciclo();
  await segundo.ciclo();
  nuvem.foraDoAr = true;
  const faceta = (pc, dados) => pc.banco.gravar('tratamentos_base', 'insert', { clinica_id: CLINICA, nome: 'Faceta', ativo: true, ...dados });
  const daqui = faceta(segundo, { valor_sugerido: 900 });
  const marcada = segundo.banco.gravar('agendamentos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, data_hora: '2027-07-01T12:00:00Z', tratamento_base_id: daqui.id });
  const deLa = faceta(primeiro, { valor_sugerido: 1200, descricao: 'Por dente' });
  nuvem.foraDoAr = false;
  await primeiro.ciclo();
  await segundo.ciclo();
  const la = nuvem.linhas('tratamentos_base').filter((t) => t.nome === 'Faceta');
  const [disputa] = conflitos(segundo);
  check('mesmo procedimento em dois computadores: vale o preço digitado por último, com a escolha na lista', la.length === 1 && la[0].valor_sugerido === 1200 && la[0].descricao === 'Por dente' && disputa?.escolhido === 'remoto' && igual(disputa.campos, [{ coluna: 'valor_sugerido', nosso: 900, deles: 1200 }]), json([la, disputa?.campos]));
  check('…e a consulta marcada com o daqui passa a apontar para o de lá', nuvem.obter('agendamentos', marcada.id)?.tratamento_base_id === deLa.id && segundo.banco.obter('agendamentos', marcada.id).tratamento_base_id === deLa.id);
  segundo.banco.resolverConflito(disputa.id, 'local');
  await segundo.ciclo();
  check('…escolhido o daqui, ele sobe', nuvem.obter('tratamentos_base', deLa.id).valor_sugerido === 900);

  // O envio não chegou, a pessoa completou o cadastro, e no meio outro computador criou o mesmo.
  const lente = segundo.banco.gravar('tratamentos_base', 'insert', { clinica_id: CLINICA, nome: 'Lente', valor_sugerido: 1500 });
  nuvem.paginaDaRede = { status: 502, metodos: ['POST'] };
  await segundo.ciclo();
  nuvem.paginaDaRede = null;
  nuvem.semear('tratamentos_base', { id: 930001, clinica_id: CLINICA, nome: 'Lente', valor_sugerido: 1700, custo_padrao: 400, created_at: ha(nuvem, 5) }, ha(nuvem, 5));
  segundo.banco.gravar('tratamentos_base', 'update', { valor_sugerido: 1800, descricao: 'Com prova' }, lente.id);
  await jaJa(segundo);
  await jaJa(segundo);
  const final = nuvem.obter('tratamentos_base', 930001);
  check('cadastro completado depois do envio perdido: fica o que a pessoa completou, e o que só o outro tinha', final.valor_sugerido === 1800 && final.descricao === 'Com prova' && final.custo_padrao === 400 && !segundo.banco.obter('tratamentos_base', lente.id) && conflitos(segundo).length === 1, json([final, conflitos(segundo).map((c) => c.campos)]));
  conflitos(segundo).forEach((c) => segundo.banco.resolverConflito(c.id, 'remoto'));
  await segundo.ciclo();
  check('…"manter a nuvem" devolve o preço de lá e deixa o resto', nuvem.obter('tratamentos_base', 930001).valor_sugerido === 1700 && nuvem.obter('tratamentos_base', 930001).descricao === 'Com prova');
  nuvem.unicas = {};
}

/** A coluna da ficha sobe inteira: o que a nuvem recusou, e espera a pessoa decidir, não pode ir de carona na edição seguinte. */
async function recusaDeCarona(nuvem) {
  for (const [n, escolha] of [[31, 'local'], [32, 'remoto']]) {
    const pc = criarMaquina(nuvem, `carona-${escolha}`);
    const alvo = nuvem.semear('pacientes', paciente(n, { ficha_medica: { odontograma: { 18: dente('cárie') }, condicoes: ['Asma'] } }));
    await pc.ciclo();
    const naFicha = (mudar) => {
      const ficha = structuredClone(pc.banco.obter('pacientes', alvo.id).ficha_medica);
      mudar(ficha);
      pc.banco.gravar('pacientes', 'update', { ficha_medica: ficha }, alvo.id);
    };
    nuvem.recusar = () => RECUSA_CONSULTA;
    naFicha((f) => { f.odontograma[11] = dente('coroa'); f.condicoes.push('Dipirona'); });
    await pc.ciclo();
    nuvem.recusar = () => false;
    naFicha((f) => { f.odontograma[12] = dente('extraído'); });
    await pc.ciclo();
    const la = () => nuvem.obter('pacientes', alvo.id).ficha_medica;
    const [item] = conflitos(pc);
    check(`ficha com uma parte recusada esperando decisão: a edição seguinte sobe só com o que é dela (${escolha})`, igual(la(), { odontograma: { 12: dente('extraído'), 18: dente('cárie') }, condicoes: ['Asma'] }) && conflitos(pc).length === 1 && item?.motivo === 'consulta', json([la(), conflitos(pc).length]));
    pc.banco.resolverConflito(item?.id, escolha);
    await pc.ciclo();
    const fica = escolha === 'local' ? { odontograma: { 11: dente('coroa'), 12: dente('extraído'), 18: dente('cárie') }, condicoes: ['Asma', 'Dipirona'] } : { odontograma: { 12: dente('extraído'), 18: dente('cárie') }, condicoes: ['Asma'] };
    check(`…e ${escolha === 'local' ? '"tentar enviar de novo" põe o resto' : '"descartar" deixa o computador igual à nuvem'}`, igual(la(), fica) && igual(pc.banco.obter('pacientes', alvo.id).ficha_medica, fica) && !conflitos(pc).length && !pendentes(pc), json([la(), pc.banco.obter('pacientes', alvo.id).ficha_medica]));
  }
}

/** A nuvem recusou, e outra pessoa pôs o mesmo valor lá. O item continua na lista, mas o que está na linha já não é dele. */
async function recusaQueOutraPessoaJaFez(nuvem) {
  const debito = { id: 850, paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Limpeza', valor: 100, status: 'pendente', created_at: '2026-12-01T10:00:00+00:00' };
  for (const [n, escolha] of [[41, 'remoto'], [42, 'local'], [43, 'edita antes']]) {
    const pc = criarMaquina(nuvem, `ja-fez-${n}`);
    const alvo = nuvem.semear('pacientes', paciente(n, { telefone: '0', ficha_medica: { condicoes: ['Asma'] } }));
    nuvem.semear('paciente_debitos', debito);
    await pc.ciclo();
    nuvem.recusar = () => RECUSA_CONSULTA;
    pc.banco.gravar('pacientes', 'update', { telefone: '222', ficha_medica: { condicoes: ['Asma', 'Penicilina'] } }, alvo.id);
    pc.banco.gravar('paciente_debitos', 'update', { status: 'pago', data_pagamento: '2026-12-24T12:00:00.000Z', valor_liquido: 100 }, debito.id);
    await pc.ciclo();
    nuvem.recusar = () => false;
    nuvem.semear('pacientes', { ...alvo, telefone: '222', ficha_medica: { condicoes: ['Asma', 'Penicilina'] } });
    nuvem.semear('paciente_debitos', { ...debito, valor: 25, valor_original: 100, status: 'pago', data_pagamento: '2026-12-24T13:00:00+00:00', valor_liquido: 25 });
    await pc.ciclo();
    const tinha = conflitos(pc).length;
    const naFicha = () => nuvem.obter('pacientes', alvo.id).ficha_medica;
    if (escolha === 'edita antes') {
      pc.banco.gravar('pacientes', 'update', { ficha_medica: { ...pc.banco.obter('pacientes', alvo.id).ficha_medica, odontograma: { 11: dente('coroa') } } }, alvo.id);
      await pc.ciclo();
      check('recusado aqui e escrito igual por outra pessoa: a edição seguinte da ficha não tira de lá o que ela pôs', tinha === 2 && igual(naFicha(), { condicoes: ['Asma', 'Penicilina'], odontograma: { 11: dente('coroa') } }), json([tinha, naFicha()]));
    }
    for (const c of conflitos(pc)) pc.banco.resolverConflito(c.id, escolha === 'local' ? 'local' : 'remoto');
    await pc.ciclo();
    const [aqui, la] = [pc.banco.obter('pacientes', alvo.id), nuvem.obter('pacientes', alvo.id)];
    const [conta, contaLa] = [pc.banco.obter('paciente_debitos', debito.id), nuvem.obter('paciente_debitos', debito.id)];
    check(`…${escolha === 'local' ? '"tentar enviar de novo"' : '"descartar"'}: este computador fica com o que está na nuvem (${escolha})`, la.telefone === '222' && aqui.telefone === '222' && igual(aqui.ficha_medica, la.ficha_medica) && conta.status === 'pago' && conta.valor === 25 && conta.valor_liquido === 25 && contaLa.valor_liquido === 25 && !pendentes(pc), json([aqui.telefone, aqui.ficha_medica, la.ficha_medica, conta.status, conta.valor, conta.valor_liquido, pendentes(pc)]));
    if (escolha === 'local') check('…e o recebimento que não é o mesmo volta como escolha', conflitos(pc).length === 1 && conflitos(pc)[0].tabela === 'paciente_debitos' && conflitos(pc)[0].escolhido === 'remoto', json(conflitos(pc).map((c) => [c.tabela, c.escolhido, c.campos])));
  }

  // O mesmo campo recusado duas vezes, com uma versão nova da nuvem no meio: um item só, que desfaz só a última.
  const pc = criarMaquina(nuvem, 'ja-fez-duas');
  const alvo = nuvem.semear('pacientes', paciente(44, { telefone: '0', cidade: 'Natal' }));
  await pc.ciclo();
  nuvem.recusar = () => RECUSA_CONSULTA;
  pc.banco.gravar('pacientes', 'update', { telefone: '1', cidade: 'Recife' }, alvo.id);
  await pc.ciclo();
  nuvem.semear('pacientes', { ...nuvem.obter('pacientes', alvo.id), telefone: '1' });
  await pc.ciclo();
  pc.banco.gravar('pacientes', 'update', { telefone: '2' }, alvo.id);
  await pc.ciclo();
  nuvem.recusar = () => false;
  const itens = conflitos(pc).map((c) => c.operacao.mudancas);
  for (const c of conflitos(pc)) pc.banco.resolverConflito(c.id, 'remoto');
  await pc.ciclo();
  check('recusado, igualado por outra pessoa e recusado de novo: descartar volta ao que a nuvem tem agora', igual(itens, [{ telefone: { de: '1', para: '2' } }, { cidade: { de: 'Natal', para: 'Recife' } }]) && pc.banco.obter('pacientes', alvo.id).telefone === '1' && pc.banco.obter('pacientes', alvo.id).cidade === 'Natal' && !pendentes(pc), json([itens, pc.banco.obter('pacientes', alvo.id).telefone, pc.banco.obter('pacientes', alvo.id).cidade]));
}

/** A conta mudou de lugar na nuvem (foi para outra unidade com o paciente, ou a consulta passou para Débitos) enquanto este computador recebia. */
async function contaQueMudouDeLugar(nuvem) {
  const conta = (id, extra = {}) => ({ id, paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Canal', valor: 300, status: 'pendente', created_at: '2026-12-01T10:00:00+00:00', ...extra });
  const recebido = (valor) => ({ status: 'pago', data_pagamento: '2026-12-24T12:00:00.000Z', valor_liquido: valor, taxa_nome: 'PIX', formas: [{ tipo: 'pix', nome: 'PIX', valor, valor_liquido: valor }] });
  nuvem.enxerga = (_quem, tabela, linha) => tabela !== 'paciente_debitos' || linha.clinica_id === CLINICA;
  let avisos = 0;
  /** Como o banco avisa quem é da unidade antiga: o registro saiu, com a hora da versão que ela conhecia. */
  const mudarDeUnidade = (id) => {
    const linha = nuvem.obter('paciente_debitos', id);
    avisos += 1;
    nuvem.tabelas.get('sync_exclusoes').set(`troca-${avisos}`, { id: 9_000 + avisos, tabela: 'paciente_debitos', linha_id: String(id), clinica_id: CLINICA, excluido_em: linha.updated_at });
    nuvem.semear('paciente_debitos', { ...linha, clinica_id: 99 });
  };
  const partesDe = (id) => nuvem.linhas('paciente_debitos').filter((l) => l.origem_debito_id === id);
  const limpo = (pc) => !conflitos(pc).length && !pendentes(pc);

  for (const [n, antes] of [[861, true], [862, false]]) {
    const pc = criarMaquina(nuvem, `mudou-${n}`);
    nuvem.semear('paciente_debitos', conta(n));
    await pc.ciclo();
    const receber = () => pc.banco.gravarLote([{ tabela: 'paciente_debitos', op: 'update', id: n, esperado: { status: 'pendente', valor: 300 }, dados: { ...recebido(300), forma_pagamento: 'PIX' } }]);
    if (antes) receber();
    mudarDeUnidade(n);
    await esperar(5);
    if (!antes) receber();
    await pc.ciclo();
    const [parte, ...mais] = partesDe(n);
    check(`conta recebida inteira aqui ${antes ? 'antes' : 'depois'} de ir para outra unidade: o dinheiro sobe como parte paga dela, sem pergunta`, parte?.status === 'pago' && parte.valor === 300 && parte.valor_liquido === 300 && parte.clinica_id === CLINICA && parte.forma_pagamento === 'PIX' && parte.formas?.length === 1 && !mais.length && limpo(pc), json([parte, conflitos(pc).map((c) => [c.resolucao, c.motivo])]));
    check('…e a conta sai da tela daqui', !pc.banco.obter('paciente_debitos', n) && pc.banco.obter('paciente_debitos', parte?.id)?.status === 'pago');
  }

  // Só um pedaço: o recebimento já é outra linha, e a conta do que falta é do banco.
  const pedaco = criarMaquina(nuvem, 'mudou-pedaco');
  nuvem.semear('paciente_debitos', conta(863));
  await pedaco.ciclo();
  pedaco.banco.gravarLote([
    { tabela: 'paciente_debitos', op: 'update', id: 863, dados: { valor: 200, valor_original: 300 } },
    { tabela: 'paciente_debitos', op: 'insert', dados: { ...conta(undefined), valor: 100, ...recebido(100), origem_debito_id: 863 } },
  ]);
  mudarDeUnidade(863);
  await pedaco.ciclo();
  check('recebida em parte aqui: sobe a parte, e nada é perguntado por causa do que falta', partesDe(863).length === 1 && partesDe(863)[0].valor === 100 && nuvem.obter('paciente_debitos', 863).valor === 300 && limpo(pedaco), json([partesDe(863), conflitos(pedaco).length]));

  // O que não é dinheiro recebido a pessoa decide, num item só.
  const cancelou = criarMaquina(nuvem, 'mudou-cancelou');
  nuvem.semear('paciente_debitos', conta(864));
  await cancelou.ciclo();
  mudarDeUnidade(864);
  await esperar(5);
  cancelou.banco.gravar('paciente_debitos', 'update', { status: 'cancelado', cancelado_motivo: 'negociado' }, 864);
  await cancelou.ciclo();
  check('cobrança cancelada aqui: vai para a lista uma vez só', conflitos(cancelou).length === 1 && conflitos(cancelou)[0].escolhido === 'remoto' && nuvem.obter('paciente_debitos', 864).status === 'pendente' && !pendentes(cancelou), json(conflitos(cancelou).map((c) => [c.resolucao, c.motivo, c.escolhido])));

  // Recusada antes (assinatura suspensa), e a conta saiu daqui com o item esperando na lista.
  const depois = criarMaquina(nuvem, 'mudou-depois');
  nuvem.semear('paciente_debitos', conta(865));
  nuvem.semear('paciente_debitos', conta(866));
  await depois.ciclo();
  nuvem.recusar = () => RECUSA_CONSULTA;
  depois.banco.gravar('paciente_debitos', 'update', recebido(300), 865);
  depois.banco.gravar('paciente_debitos', 'update', { descricao: 'Canal do 26' }, 866);
  await depois.ciclo();
  nuvem.recusar = () => false;
  mudarDeUnidade(865);
  mudarDeUnidade(866);
  await depois.ciclo();
  const item = (id) => conflitos(depois).find((c) => c.linha_id === String(id));
  const eram = conflitos(depois).length;
  depois.banco.resolverConflito(item(865)?.id, 'local');
  const voltou = depois.banco.resolverConflito(item(866)?.id, 'local');
  await depois.ciclo();
  check('recebimento recusado de uma conta que saiu daqui: "tentar de novo" manda o dinheiro', eram === 2 && partesDe(865).length === 1 && partesDe(865)[0].valor === 300 && !item(865), json([eram, partesDe(865)]));
  check('…e a edição de um registro que saiu volta para a lista dizendo isso, em vez de sumir', voltou === 'voltou' && item(866)?.motivo === 'sumiu', json([voltou, item(866)?.motivo]));

  // Consulta em aberto recebida aqui, e na nuvem o valor dela já está em Débitos.
  const marcada = consulta(867, { paciente_id: uuid(1), status: 'fiado', valor: 200, valor_final: 200, procedimento: 'Limpeza' });
  for (const [n, situacao] of [[1, 'recebida'], [2, 'em aberto']]) {
    const pc = criarMaquina(nuvem, `mudou-consulta-${n}`);
    const id = 867 + n;
    nuvem.semear('agendamentos', { ...marcada, id, status: situacao === 'recebida' ? 'fiado' : 'agendado' });
    await pc.ciclo();
    pc.banco.gravar('agendamentos', 'update', { observacoes: 'trazer exame' }, id);
    pc.banco.gravar('agendamentos', 'update', situacao === 'recebida' ? { ...recebido(200), status: 'concluido', valor_bruto: 200 } : { status: 'fiado' }, id);
    nuvem.semear('agendamentos', { ...marcada, id, status: 'concluido', valor_bruto: 0, valor_liquido: 0 });
    await pc.ciclo();
    const pagas = nuvem.linhas('paciente_debitos').filter((l) => l.agendamento_id === id);
    const la = nuvem.obter('agendamentos', id);
    const certas = situacao === 'recebida' ? pagas.length === 1 && pagas[0].status === 'pago' && pagas[0].valor === 200 && pagas[0].origem_debito_id != null && pagas[0].descricao === 'Limpeza' : !pagas.length;
    check(`consulta ${situacao} aqui, com o valor já em Débitos na nuvem: ${situacao === 'recebida' ? 'o dinheiro sobe como parte paga' : 'nada a decidir'}, e o resto da edição fica`, certas && la.observacoes === 'trazer exame' && la.valor_liquido === 0 && pc.banco.obter('agendamentos', id).valor_liquido === 0 && limpo(pc), json([pagas, la, conflitos(pc).map((c) => [c.resolucao, c.campos])]));
  }
  nuvem.enxerga = () => true;
}

/** Aprovar cria a cobrança e os tratamentos. Quando o mesmo orçamento é decidido em dois lugares, um não pode ficar sem o outro. */
async function orcamentoDecididoEmDoisLugares(nuvem) {
  const ORC = (n) => uuid(9_500 + n);
  const orcamento = (n, extra = {}) => ({ id: ORC(n), clinica_id: CLINICA, paciente_id: uuid(1), status: 'em_aberto', valor_total: 200, desconto: 0, created_at: '2026-12-01T10:00:00+00:00', ...extra });
  /** O que as telas gravam ao aprovar (lib/db/orcamentos.ts): tratamento, cobrança e a situação. */
  const aprovar = (gravar, n) => {
    gravar('paciente_tratamentos', { id: uuid(9_600 + n), paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: ORC(n), procedimento: 'Canal', valor: 200, status: 'planejado' });
    gravar('paciente_debitos', { id: 9_700 + n, paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: ORC(n), descricao: 'Orçamento aprovado', valor: 200, status: 'pendente' });
  };
  const APROVADO = { status: 'aprovado', status_desde: '2026-12-24T12:00:00.000Z', aprovado_em: '2026-12-24T12:00:00.000Z', recusado_em: null, motivo_recusa: null, proximo_contato: null };
  const RECUSADO = { status: 'recusado', status_desde: '2026-12-24T12:30:00.000Z', recusado_em: '2026-12-24T12:30:00.000Z', motivo_recusa: 'caro', proximo_contato: null };
  const aqui = (pc) => (tabela, linha) => pc.banco.gravar(tabela, 'insert', linha);
  const noSite = (tabela, linha) => nuvem.semear(tabela, linha);
  const naNuvem = (n) => [nuvem.obter('orcamentos', ORC(n)).status, nuvem.obter('paciente_debitos', 9_700 + n)?.status, nuvem.obter('paciente_tratamentos', uuid(9_600 + n))?.status];

  // Aprovado aqui por R$ 200, e o site já tinha mudado para R$ 500.
  const velho = criarMaquina(nuvem, 'orc-valor');
  nuvem.semear('orcamentos', orcamento(1));
  await velho.ciclo();
  nuvem.semear('orcamentos', orcamento(1, { valor_total: 500 }));
  aprovar(aqui(velho), 1);
  velho.banco.gravar('orcamentos', 'update', APROVADO, ORC(1));
  await velho.ciclo();
  const [aviso, ...outros] = conflitos(velho);
  check('orçamento aprovado aqui por um valor que o site já tinha mudado: não fica aprovado com a cobrança velha', igual(naNuvem(1), ['em_aberto', 'pendente', 'planejado']) && velho.banco.obter('orcamentos', ORC(1)).status === 'em_aberto' && velho.banco.obter('orcamentos', ORC(1)).valor_total === 500 && !pendentes(velho), json(naNuvem(1)));
  check('…e um aviso só diz os dois valores', !outros.length && aviso?.resolucao === 'aviso' && aviso.motivo === 'orcamento_mudou' && aviso.versao_local.valor_total === 200 && aviso.versao_remota.valor_total === 500, json([aviso?.motivo, outros.length]));
  velho.banco.resolverConflito(aviso?.id, 'local');
  velho.banco.gravar('orcamentos', 'update', APROVADO, ORC(1));
  await velho.ciclo();
  check('…aprovado de novo, com o valor de agora na tela, fica', naNuvem(1)[0] === 'aprovado' && !conflitos(velho).length && !pendentes(velho), json([naNuvem(1), conflitos(velho).length]));

  // Aprovado de um lado e recusado do outro, com qualquer um dos dois por último.
  for (const [n, onde, escolha] of [[2, 'aqui', 'remoto'], [3, 'aqui', 'local'], [4, 'site', 'local'], [5, 'site', 'remoto']]) {
    const pc = criarMaquina(nuvem, `orc-${n}`);
    nuvem.semear('orcamentos', orcamento(n));
    await pc.ciclo();
    const daqui = () => {
      if (onde === 'aqui') aprovar(aqui(pc), n);
      pc.banco.gravar('orcamentos', 'update', onde === 'aqui' ? APROVADO : RECUSADO, ORC(n));
    };
    const doSite = () => {
      if (onde === 'site') aprovar(noSite, n);
      nuvem.semear('orcamentos', orcamento(n, onde === 'aqui' ? RECUSADO : APROVADO));
    };
    // Quem recusou foi sempre o último: pela hora, a recusa é que ficaria.
    if (onde === 'aqui') { daqui(); await esperar(5); doSite(); } else { doSite(); await esperar(5); daqui(); }
    await pc.ciclo();
    const porOra = naNuvem(n);
    const [disputa, ...mais] = conflitos(pc);
    check(`aprovado ${onde} e recusado do outro lado: por ora vale a aprovação, com a cobrança dela, e a pessoa decide (${escolha})`, igual(porOra, ['aprovado', 'pendente', 'planejado']) && !nuvem.obter('orcamentos', ORC(n)).motivo_recusa && disputa?.resolucao === 'auto' && !mais.length && !pendentes(pc), json([porOra, conflitos(pc).map((c) => [c.tabela, c.resolucao, c.motivo])]));
    pc.banco.resolverConflito(disputa?.id, escolha);
    await pc.ciclo();
    const recusou = (onde === 'aqui') === (escolha === 'remoto');
    check(`…escolher a ${recusou ? 'recusa leva junto a cobrança em aberto e o que não começou' : 'aprovação deixa tudo como está'}`, igual(naNuvem(n), recusou ? ['recusado', 'cancelado', 'cancelado'] : ['aprovado', 'pendente', 'planejado']) && !conflitos(pc).length && !pendentes(pc), json([naNuvem(n), conflitos(pc).length, pendentes(pc)]));
  }

  // A pergunta ficou na lista, e alguém desfez a aprovação pela tela do orçamento. A lista não aprova: a cobrança saiu com a aprovação.
  const velha = criarMaquina(nuvem, 'orc-velha');
  nuvem.semear('orcamentos', orcamento(7));
  await velha.ciclo();
  aprovar(noSite, 7);
  nuvem.semear('orcamentos', orcamento(7, APROVADO));
  velha.banco.gravar('orcamentos', 'update', RECUSADO, ORC(7));
  await velha.ciclo();
  const [parada] = conflitos(velha);
  velha.banco.gravar('orcamentos', 'update', { status: 'recusado', aprovado_em: null, recusado_em: '2026-12-24T14:00:00.000Z', motivo_recusa: 'Aprovação desfeita' }, ORC(7));
  velha.banco.gravar('paciente_debitos', 'update', { status: 'cancelado', cancelado_motivo: 'Aprovação desfeita' }, 9_707);
  await velha.ciclo();
  velha.banco.resolverConflito(parada?.id, 'remoto');
  await velha.ciclo();
  check('pergunta antiga, com a aprovação já desfeita: escolher "aprovado" não aprova sem a cobrança, e avisa', parada?.resolucao === 'auto' && igual(naNuvem(7).slice(0, 2), ['recusado', 'cancelado']) && conflitos(velha).length === 1 && conflitos(velha)[0].motivo === 'orcamento_mudou' && !pendentes(velha), json([naNuvem(7), conflitos(velha).map((c) => [c.resolucao, c.motivo])]));

  // Aprovação recusada pela assinatura suspensa, e o preço mudou antes do "tentar de novo".
  const suspensa = criarMaquina(nuvem, 'orc-suspensa');
  nuvem.semear('orcamentos', orcamento(8));
  await suspensa.ciclo();
  nuvem.recusar = () => RECUSA_CONSULTA;
  suspensa.banco.gravar('orcamentos', 'update', APROVADO, ORC(8));
  await suspensa.ciclo();
  nuvem.recusar = () => false;
  nuvem.semear('orcamentos', orcamento(8, { valor_total: 500 }));
  await suspensa.ciclo();
  suspensa.banco.resolverConflito(conflitos(suspensa)[0]?.id, 'local');
  await suspensa.ciclo();
  check('aprovação recusada, e o preço mudou antes de tentar de novo: também não fica aprovado com o valor velho', nuvem.obter('orcamentos', ORC(8)).status === 'em_aberto' && conflitos(suspensa).length === 1 && conflitos(suspensa)[0].motivo === 'orcamento_mudou' && !pendentes(suspensa), json([nuvem.obter('orcamentos', ORC(8)).status, conflitos(suspensa).map((c) => c.motivo)]));

  // Desfeita aqui enquanto a recepção parcelava no site: as parcelas que chegam depois também saem. A que a pessoa reabriu fica.
  const desfez = criarMaquina(nuvem, 'orc-parcelas');
  nuvem.semear('orcamentos', orcamento(9, APROVADO));
  aprovar(noSite, 9);
  noSite('paciente_debitos', { ...nuvem.obter('paciente_debitos', 9_709), id: 9_719, valor: 30, status: 'pago', origem_debito_id: 9_709 });
  await desfez.ciclo();
  desfez.banco.gravar('orcamentos', 'update', { ...RECUSADO, aprovado_em: null }, ORC(9));
  desfez.banco.gravar('paciente_debitos', 'update', { status: 'cancelado', cancelado_motivo: 'Aprovação desfeita' }, 9_709);
  desfez.banco.gravar('paciente_debitos', 'update', { status: 'pendente', estornado_em: '2026-12-24T14:00:00.000Z', estorno_motivo: 'cliente errado' }, 9_719);
  noSite('paciente_debitos', { ...nuvem.obter('paciente_debitos', 9_709), valor: 85, valor_original: 200, parcela: 1, parcelas: 2 });
  noSite('paciente_debitos', { ...nuvem.obter('paciente_debitos', 9_709), id: 9_720, valor_original: null, parcela: 2, origem_debito_id: 9_709 });
  await desfez.ciclo();
  const cobrancas = [9_709, 9_720, 9_719].map((id) => nuvem.obter('paciente_debitos', id).status);
  check('aprovação desfeita aqui e cobrança parcelada em outra tela: nenhuma parcela fica em aberto, e o recebimento desfeito reabre', naNuvem(9)[0] === 'recusado' && igual(cobrancas, ['cancelado', 'cancelado', 'pendente']) && !conflitos(desfez).length && !pendentes(desfez), json([naNuvem(9), cobrancas, conflitos(desfez).map((c) => [c.tabela, c.motivo, c.campos])]));

  // O comercial registrou um contato enquanto a recepção aprovava: a data para ligar de novo não derruba a aprovação.
  const contato = criarMaquina(nuvem, 'orc-contato');
  nuvem.semear('orcamentos', orcamento(6, { proximo_contato: '2026-12-26' }));
  await contato.ciclo();
  aprovar(aqui(contato), 6);
  contato.banco.gravar('orcamentos', 'update', APROVADO, ORC(6));
  await esperar(5);
  nuvem.semear('orcamentos', orcamento(6, { proximo_contato: '2026-12-30', ultimo_contato_em: nuvem.agora() }));
  await contato.ciclo();
  check('contato registrado em outra tela durante a aprovação: o orçamento fica aprovado', igual(naNuvem(6), ['aprovado', 'pendente', 'planejado']) && Boolean(nuvem.obter('orcamentos', ORC(6)).ultimo_contato_em), json(naNuvem(6)));
}

/** O registro já é de uma unidade em que a pessoa não entra: o que ela decide na lista é dela, e não fica preso na fila sem dono. */
async function decisaoSobreRegistroDeOutraUnidade(nuvem) {
  nuvem.acesso.set(ANA, { ativo: true, clinicas: { [CLINICA]: ['*'] } });
  const pc = criarMaquina(nuvem, 'outra-unidade', null, ANA);
  const alvo = nuvem.semear('pacientes', paciente(71));
  // Conta de outra unidade: ela a vê porque o paciente está na dela.
  nuvem.semear('paciente_debitos', { id: 9_801, paciente_id: alvo.id, clinica_id: OUTRA, descricao: 'Canal', valor: 300, status: 'pendente' });
  await pc.ciclo();
  nuvem.recusar = (tabela) => tabela === 'paciente_debitos';
  pc.banco.gravar('paciente_debitos', 'update', { descricao: 'Canal do 26' }, 9_801);
  await pc.ciclo();
  const [item] = conflitos(pc);
  // O paciente volta para a outra unidade com o item esperando na lista.
  nuvem.tabelas.get('sync_exclusoes').set('saiu', { id: 9_100, tabela: 'pacientes', linha_id: alvo.id, clinica_id: CLINICA, excluido_em: alvo.updated_at });
  nuvem.enxerga = (_quem, tabela, linha) => tabela !== 'pacientes' || linha.id !== alvo.id;
  await pc.ciclo();
  pc.banco.resolverConflito(item?.id, 'local');
  await pc.ciclo();
  const [deNovo, ...mais] = conflitos(pc);
  check('"tentar de novo" num registro que passou para outra unidade: a nuvem responde, e o item volta para a pessoa em vez de ficar preso na fila', item?.motivo === 'permissao' && !pendentes(pc) && !mais.length && deNovo?.usuario_id === ANA, json([item?.motivo, pendentes(pc), conflitos(pc).map((c) => [c.motivo, c.usuario_id])]));
}

/** Quem só tem a Agenda não cria cobrança na nuvem. Aqui a consulta subiria concluída e a dívida dela ficaria para trás. */
async function cobrancaSemPermissao(nuvem) {
  const pc = criarMaquina(nuvem, 'so-agenda', null, BIA);
  nuvem.semear('pacientes', paciente(72));
  nuvem.semear('agendamentos', consulta(9_901, { paciente_id: uuid(72), status: 'agendado', valor: 200, valor_final: 200 }));
  nuvem.acesso.set(BIA, { ativo: true, clinicas: { [CLINICA]: ['agenda'] } });
  await pc.ciclo();
  const emParte = () => pc.banco.gravarLote([
    { tabela: 'agendamentos', op: 'update', id: 9_901, esperado: { status: 'agendado' }, dados: { status: 'concluido', valor_bruto: 0, valor_liquido: 0 } },
    { tabela: 'paciente_debitos', op: 'insert', dados: { paciente_id: uuid(72), clinica_id: CLINICA, descricao: 'Limpeza', valor: 200, status: 'pendente', agendamento_id: 9_901 } },
  ]);
  const recusada = (acao) => { try { acao(); return null; } catch (err) { return err; } };
  const err = recusada(emParte);
  check('só com a Agenda, receber em parte é recusado aqui, antes de gravar a metade que a nuvem aceitaria', err?.codigo === 'P0001' && /Financeiro/.test(err.message) && pc.banco.obter('agendamentos', 9_901).status === 'agendado' && !pendentes(pc), json([err?.codigo, pendentes(pc)]));
  nuvem.acesso.set(BIA, { ativo: true, clinicas: { [CLINICA]: ['agenda', 'ficha_paciente'] } });
  await pc.sync.sincronizarAgora({ semEsperar: true });
  check('…e com a ficha do paciente também, entra', recusada(emParte) === null && pendentes(pc) === 2, json(pendentes(pc)));
  await pc.ciclo();
}

/** O que a nuvem recusa por causa de outra linha daqui não é decisão para a pessoa: espera a outra, ou não tem mais assunto. */
async function recusadoPorCausaDeOutraLinha(nuvem) {
  const limpo = (pc) => !conflitos(pc).length && !pendentes(pc);
  const TRATAMENTO = uuid(9_651);
  const ITEM = uuid(9_652);
  const SEM_VALOR = { status: 400, code: 'P0001', message: 'Esta consulta não tem valor a receber.' };
  const SEM_TRATAMENTO = { status: 400, code: 'P0001', message: 'O tratamento deste item não existe mais.' };
  nuvem.semear('agendamentos', consulta(9_951, { status: 'faltou', valor: 200, valor_final: 200 }));
  nuvem.semear('orcamentos', { id: uuid(9_650), clinica_id: CLINICA, paciente_id: uuid(1), status: 'em_aberto', valor_total: 200, desconto: 0 });
  nuvem.semear('orcamento_itens', { id: ITEM, clinica_id: CLINICA, orcamento_id: uuid(9_650), procedimento: 'Canal', quantidade: 1, valor_unitario: 200, valor_total: 200, ordem: 0 });
  nuvem.recusar = (tabela, linha, metodo) => (tabela === 'paciente_debitos' && metodo === 'POST' && linha.agendamento_id ? SEM_VALOR : false);

  // Lançada sem internet, e cancelada também sem internet quando a consulta virou falta.
  const pc = criarMaquina(nuvem, 'nasceu-cancelada');
  await pc.ciclo();
  const cobrar = () => pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Limpeza', valor: 200, status: 'pendente', agendamento_id: 9_951 });
  const cobranca = cobrar();
  pc.banco.gravar('paciente_debitos', 'update', { status: 'cancelado', cancelado_motivo: 'faltou' }, cobranca.id);
  await pc.ciclo();
  check('cobrança criada e cancelada antes de subir, que a nuvem não aceita: não vira pergunta nem fica para trás', limpo(pc) && !pc.banco.obter('paciente_debitos', cobranca.id) && !nuvem.linhas('paciente_debitos').length, json(conflitos(pc).map((c) => [c.motivo, c.frase])));
  cobrar();
  await pc.ciclo();
  check('…a que está valendo, sim: vai para a lista com a frase da nuvem', conflitos(pc).length === 1 && conflitos(pc)[0].motivo === 'regra' && conflitos(pc)[0].frase === SEM_VALOR.message, json(conflitos(pc).map((c) => [c.motivo, c.frase])));

  // Aprovado sem internet: o tratamento foi recusado, e o item do orçamento aponta para ele.
  let semPermissao = true;
  nuvem.recusar = (tabela, linha) => {
    if (tabela === 'paciente_tratamentos') return semPermissao;
    return tabela === 'orcamento_itens' && linha.tratamento_id && !nuvem.obter('paciente_tratamentos', linha.tratamento_id) ? SEM_TRATAMENTO : false;
  };
  for (const escolha of ['local', 'remoto']) {
    semPermissao = true;
    const outro = criarMaquina(nuvem, `item-espera-${escolha}`);
    await outro.ciclo();
    outro.banco.gravar('paciente_tratamentos', 'insert', { id: TRATAMENTO, paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: uuid(9_650), procedimento: 'Canal', valor: 200, status: 'planejado' });
    outro.banco.gravar('orcamento_itens', 'update', { tratamento_id: TRATAMENTO }, ITEM);
    await outro.ciclo();
    const [recusado, ...mais] = conflitos(outro);
    check(`item do orçamento cujo tratamento foi recusado: a pergunta é uma, a do tratamento (${escolha})`, recusado?.tabela === 'paciente_tratamentos' && !mais.length && pendentes(outro) === 1, json([conflitos(outro).map((c) => [c.tabela, c.motivo]), pendentes(outro)]));
    semPermissao = false;
    outro.banco.resolverConflito(recusado?.id, escolha);
    await jaJa(outro);
    const la = nuvem.obter('orcamento_itens', ITEM);
    check(`…${escolha === 'local' ? 'aceito depois, o item vai junto' : 'descartado, o item fica como estava, sem a ligação'}`, limpo(outro) && Boolean(la) && (la.tratamento_id ?? null) === (escolha === 'local' ? TRATAMENTO : null) && (outro.banco.obter('orcamento_itens', ITEM)?.tratamento_id ?? null) === (la.tratamento_id ?? null), json([la, pendentes(outro), conflitos(outro).map((c) => [c.tabela, c.motivo])]));
    nuvem.tabelas.get('paciente_tratamentos').delete(TRATAMENTO);
    nuvem.semear('orcamento_itens', { ...la, tratamento_id: null });
  }
}

/** O recebimento inteiro estava errado: sem internet, a pessoa desfaz, parcela e recebe a primeira. O banco não divide débito recebido. */
async function recebimentoDesfeitoEDividido(nuvem) {
  const pc = criarMaquina(nuvem, 'desfaz-e-divide');
  nuvem.semear('paciente_debitos', { id: 9_971, paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Canal', valor: 450, status: 'pago', data_pagamento: '2026-12-23T12:00:00.000Z', valor_liquido: 450 });
  await pc.ciclo();
  const subiram = [];
  nuvem.recusar = (tabela, linha, metodo) => {
    subiram.push(`${metodo} ${linha.status} ${linha.valor}`);
    const la = nuvem.obter(tabela, metodo === 'POST' ? linha.origem_debito_id : linha.id);
    const dividiu = metodo === 'POST' ? la.valor_original == null : linha.status === 'pago' && la.status === 'pago' && linha.valor !== la.valor;
    return dividiu ? { status: 400, code: 'P0001', hint: 'valor_mudou', message: 'O valor em aberto deste débito mudou em outra tela.' } : false;
  };
  const debito = (dados) => pc.banco.gravar('paciente_debitos', 'update', dados, 9_971);
  debito({ status: 'pendente', data_pagamento: null, valor_liquido: null, estornado_em: '2026-12-24T12:00:00.000Z', estorno_motivo: 'era parcelado' });
  debito({ valor: 225, valor_original: 450, parcela: 1, parcelas: 2 });
  const segunda = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Canal', valor: 225, status: 'pendente', parcela: 2, parcelas: 2, origem_debito_id: 9_971 });
  debito({ status: 'pago', data_pagamento: '2026-12-24T12:01:00.000Z', valor_liquido: 225 });
  await pc.ciclo();
  const primeira = nuvem.obter('paciente_debitos', 9_971);
  check('recebimento desfeito, parcelado e recebido de novo sem internet: o que foi desfeito sobe antes, e nada volta para decidir', igual(subiram, ['PATCH pendente 450', 'PATCH pago 225', 'POST pendente 225']) && primeira.valor === 225 && primeira.valor_original === 450 && primeira.estorno_motivo === 'era parcelado' && nuvem.obter('paciente_debitos', segunda.id)?.valor === 225 && !conflitos(pc).length && !pendentes(pc), json([subiram, conflitos(pc).map((c) => c.motivo)]));

  // Recebido e desfeito sem nunca ter subido: para a nuvem ele continuou em aberto.
  subiram.length = 0;
  pc.banco.gravar('paciente_debitos', 'update', { status: 'pago', data_pagamento: '2026-12-24T13:00:00.000Z', valor_liquido: 225 }, segunda.id);
  pc.banco.gravar('paciente_debitos', 'update', { status: 'pendente', data_pagamento: null, valor_liquido: null }, segunda.id);
  await pc.ciclo();
  check('…recebido e desfeito antes de subir: a nuvem não ouve nada', !subiram.length && !conflitos(pc).length && !pendentes(pc), json([subiram, pendentes(pc)]));

  // O recebimento desfeito nunca tinha subido. Para a nuvem o débito só foi dividido e recebido: numa gravação, senão a divisão chegaria sem as partes.
  nuvem.semear('paciente_debitos', { id: 9_972, paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Coroa', valor: 450, status: 'pendente' });
  await jaJa(pc);
  subiram.length = 0;
  for (const dados of [{ valor: 225, valor_original: 450, parcela: 1, parcelas: 2 }, { status: 'pago', valor_liquido: 220 }, { status: 'pendente', valor_liquido: null, estorno_motivo: 'forma errada' }, { status: 'pago', valor_liquido: 225 }]) pc.banco.gravar('paciente_debitos', 'update', dados, 9_972);
  await pc.ciclo();
  check('dividido, recebido, desfeito e recebido de novo antes de subir: vai numa gravação só, já recebido', igual(subiram, ['PATCH pago 225']) && nuvem.obter('paciente_debitos', 9_972).valor_liquido === 225 && !conflitos(pc).length && !pendentes(pc), json([subiram, conflitos(pc).map((c) => c.motivo)]));

  // Uma parte criada aqui, desfeita e parcelada à parte: nasce inteira, como o débito de onde saiu a conhece, e só depois se divide.
  nuvem.semear('paciente_debitos', { id: 9_975, paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Coroa', valor: 130, valor_original: 330, status: 'pendente' });
  await jaJa(pc);
  subiram.length = 0;
  const solta = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Coroa', valor: 200, status: 'pago', origem_debito_id: 9_975 });
  pc.banco.gravar('paciente_debitos', 'update', { status: 'pendente', estorno_motivo: 'cliente errado' }, solta.id);
  pc.banco.gravar('paciente_debitos', 'update', { valor: 50, valor_original: 200, parcela: 1, parcelas: 4 }, solta.id);
  await pc.ciclo();
  check('parte recebida, desfeita e parcelada antes de subir: nasce inteira, e a divisão dela vai em seguida', igual(subiram, ['POST pendente 200', 'PATCH pendente 50']) && nuvem.obter('paciente_debitos', solta.id)?.parcelas === 4 && !conflitos(pc).length && !pendentes(pc), json([subiram, conflitos(pc).map((c) => c.motivo)]));

  // O débito continua quando o tratamento dele é excluído, e recebido em parte antes de a exclusão subir não nasce apontando para ele.
  nuvem.recusar = () => false;
  nuvem.vinculos = { paciente_debitos: { tratamento_id: 'paciente_tratamentos' } };
  nuvem.semear('paciente_tratamentos', { id: uuid(9_973), paciente_id: uuid(1), clinica_id: CLINICA, procedimento: 'Canal', valor: 300, status: 'andamento' });
  nuvem.semear('paciente_debitos', { id: 9_974, paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Canal', valor: 300, status: 'pendente', tratamento_id: uuid(9_973) });
  await jaJa(pc);
  pc.banco.gravar('paciente_tratamentos', 'delete', null, uuid(9_973));
  const deOnde = pc.banco.obter('paciente_debitos', 9_974);
  const parte = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, descricao: 'Canal', valor: 100, status: 'pago', origem_debito_id: 9_974, tratamento_id: deOnde.tratamento_id });
  await pc.ciclo();
  check('exclui o tratamento e recebe uma parte do débito dele, sem internet: o dinheiro sobe, sem pergunta', deOnde.tratamento_id === uuid(9_973) && nuvem.obter('paciente_debitos', parte.id)?.valor === 100 && !nuvem.obter('paciente_tratamentos', uuid(9_973)) && !conflitos(pc).length && !pendentes(pc), json(conflitos(pc).map((c) => [c.tabela, c.motivo])));
}

/** Dois computadores deram o mesmo número a registros diferentes. */
async function mesmoNumero(nuvem) {
  const NUMERO = -230_000_000_000_777;
  const marcar = (pc, dados = {}) => pc.banco.gravar('agendamentos', 'insert', { id: NUMERO, paciente_id: uuid(1), clinica_id: CLINICA, data_hora: '2027-08-01T12:00:00Z', ...dados });
  const doOutro = () => nuvem.semear('agendamentos', consulta(NUMERO, { procedimento: 'Da recepção', created_at: '2026-12-20T10:00:00+00:00' }));
  const certo = (pc, procedimento) => {
    const [minha, ...mais] = nuvem.linhas('agendamentos').filter((l) => l.procedimento === procedimento);
    return Boolean(minha) && !mais.length && minha.id !== NUMERO && minha.id < 0 && nuvem.obter('agendamentos', NUMERO)?.procedimento === 'Da recepção'
      && pc.banco.obter('agendamentos', minha.id)?.procedimento === procedimento && !pendentes(pc) && !conflitos(pc).length && minha;
  };

  // a) A do outro computador desce antes de a daqui subir.
  const pc = criarMaquina(nuvem, 'numero');
  await pc.ciclo();
  nuvem.foraDoAr = true;
  marcar(pc, { procedimento: 'Daqui' });
  pc.banco.gravar('agendamentos', 'update', { observacoes: 'trazer exame' }, NUMERO);
  const debito = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, valor: 100, status: 'pendente', agendamento_id: NUMERO });
  const parte = pc.banco.gravar('paciente_debitos', 'insert', { id: NUMERO, paciente_id: uuid(1), clinica_id: CLINICA, valor: 40, status: 'pago', origem_debito_id: debito.id });
  nuvem.foraDoAr = false;
  doOutro();
  await pc.ciclo();
  const minha = certo(pc, 'Daqui');
  check('mesmo número em dois computadores da clínica: as duas consultas ficam, cada uma com o seu', minha && minha.observacoes === 'trazer exame' && pc.banco.obter('agendamentos', NUMERO).procedimento === 'Da recepção', json(nuvem.linhas('agendamentos').map((l) => [l.id, l.procedimento])));
  check('…e a cobrança acompanha a consulta dela', nuvem.obter('paciente_debitos', debito.id)?.agendamento_id === minha?.id && nuvem.obter('paciente_debitos', parte.id)?.origem_debito_id === debito.id);

  // b) O número é de outra clínica: a nuvem recusa sem mostrar de quem é.
  const outraClinica = criarMaquina(nuvem, 'outra', null, BIA);
  nuvem.enxerga = (quem, tabela, linha) => quem !== BIA || tabela !== 'agendamentos' || linha.procedimento !== 'Da recepção';
  await outraClinica.ciclo();
  marcar(outraClinica, { procedimento: 'De outra clínica' });
  const cobranca = outraClinica.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, valor: 50, status: 'pendente', agendamento_id: NUMERO });
  await outraClinica.ciclo();
  const dela = certo(outraClinica, 'De outra clínica');
  check('mesmo número em clínicas diferentes: a segunda sobe com outro, no mesmo ciclo, com a cobrança atrás', dela && nuvem.obter('paciente_debitos', cobranca.id)?.agendamento_id === dela.id, json([conflitos(outraClinica).map((c) => c.motivo), pendentes(outraClinica)]));
  nuvem.enxerga = () => true;

  // c) A própria linha, com a resposta perdida, não é confundida com outra (nem com o relógio errado).
  nuvem.adiantada = -90 * 60_000;
  const perdida = criarMaquina(nuvem, 'perdida');
  await perdida.ciclo();
  const minhaMesmo = perdida.banco.gravar('agendamentos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, data_hora: '2027-08-02T12:00:00Z', procedimento: 'Resposta perdida' });
  nuvem.perderRespostaDoProximoEnvio = true;
  await perdida.ciclo();
  perdida.banco.gravar('agendamentos', 'update', { observacoes: 'depois' }, minhaMesmo.id);
  await perdida.ciclo();
  check('resposta perdida, com o relógio errado: a consulta é reconhecida e não dobra', nuvem.linhas('agendamentos').filter((l) => l.procedimento === 'Resposta perdida').length === 1 && nuvem.obter('agendamentos', minhaMesmo.id)?.observacoes === 'depois' && !pendentes(perdida) && !conflitos(perdida).length);
  nuvem.adiantada = 0;

  // d) A daqui tinha sido recusada e espera decisão quando chega a do outro computador.
  nuvem.tabelas.get('agendamentos').delete(String(NUMERO));
  const recusada = criarMaquina(nuvem, 'recusada');
  await recusada.ciclo();
  nuvem.recusar = () => RECUSA_CONSULTA;
  marcar(recusada, { procedimento: 'Recusada antes' });
  await recusada.ciclo();
  nuvem.recusar = () => false;
  doOutro();
  await recusada.ciclo();
  const naTela = recusada.banco.consultar('agendamentos', { filtros: [{ col: 'procedimento', op: 'eq', valor: 'Recusada antes' }] });
  recusada.banco.resolverConflito(conflitos(recusada)[0]?.id, 'local');
  await recusada.ciclo();
  check('número repetido com a daqui esperando decisão: ela continua na tela e sobe com outro número', naTela.length === 1 && certo(recusada, 'Recusada antes'), json([naTela.length, conflitos(recusada).length]));

  // e) Saiu daqui sem resposta e a pessoa a excluiu: a do outro computador não vai junto.
  for (const chegou of [true, false]) {
    if (!chegou) nuvem.tabelas.get('agendamentos').delete(String(NUMERO));
    const arrependida = criarMaquina(nuvem, 'arrependida');
    await arrependida.ciclo();
    const minhaExcluida = marcar(arrependida, { id: chegou ? undefined : NUMERO, procedimento: 'Arrependida' });
    if (chegou) nuvem.perderRespostaDoProximoEnvio = true;
    else nuvem.paginaDaRede = { status: 502, metodos: ['POST'] };
    await arrependida.ciclo();
    nuvem.paginaDaRede = null;
    const naNuvem = Boolean(nuvem.obter('agendamentos', minhaExcluida.id));
    arrependida.banco.gravar('agendamentos', 'delete', null, minhaExcluida.id);
    if (!chegou) doOutro();
    await jaJa(arrependida);
    await jaJa(arrependida);
    check(`consulta excluída depois de sair sem resposta (${chegou ? 'tinha chegado' : 'o número é de outra'}): sai só a daqui`, naNuvem === chegou && !nuvem.linhas('agendamentos').some((l) => l.procedimento === 'Arrependida')
      && nuvem.obter('agendamentos', NUMERO)?.procedimento === 'Da recepção' && !pendentes(arrependida) && !conflitos(arrependida).length, json([naNuvem, nuvem.linhas('agendamentos').map((l) => [l.id, l.procedimento]), pendentes(arrependida), conflitos(arrependida).length]));
  }

  // f) Quadro de prótese e auditoria.
  nuvem.semear('kanban_colunas', { id: NUMERO, clinica_id: String(CLINICA), titulo: 'De lá', created_at: '2026-12-20T10:00:00+00:00' });
  nuvem.tabelas.get('audit_log').set(String(NUMERO), { id: NUMERO, acao: 'de outra pessoa', updated_at: nuvem.agora() });
  const quadro = criarMaquina(nuvem, 'quadro');
  const coluna = quadro.banco.gravar('kanban_colunas', 'insert', { id: NUMERO, clinica_id: String(CLINICA), titulo: 'Daqui' });
  const cartao = quadro.banco.gravar('kanban_cartoes', 'insert', { coluna_id: coluna.id, clinica_id: String(CLINICA), descricao: 'coroa' });
  quadro.banco.gravar('audit_log', 'insert', { id: NUMERO, acao: 'exportou' });
  await quadro.ciclo();
  const novaColuna = nuvem.linhas('kanban_colunas').find((c) => c.titulo === 'Daqui');
  check('etapa da prótese com o número de outra: o pedido vai junto com ela', novaColuna?.id !== NUMERO && nuvem.obter('kanban_cartoes', cartao.id)?.coluna_id === novaColuna?.id && nuvem.obter('kanban_colunas', NUMERO).titulo === 'De lá', json(novaColuna));
  check('…e a auditoria também entra', nuvem.linhas('audit_log').some((l) => l.acao === 'exportou') && nuvem.obter('audit_log', NUMERO).acao === 'de outra pessoa' && !pendentes(quadro));

  // g) O registro passou para uma unidade que a pessoa não vê: o número é dele mesmo, e insistir não pode criar outro.
  const conta = nuvem.semear('paciente_debitos', { id: 950, paciente_id: uuid(1), clinica_id: CLINICA, valor: 700, status: 'pendente', created_at: '2026-12-01T10:00:00+00:00' });
  const ficha = nuvem.semear('pacientes', paciente(951));
  const antiga = criarMaquina(nuvem, 'antiga', null, ANA);
  await antiga.ciclo();
  const [contas, fichas] = [nuvem.linhas('paciente_debitos').length, nuvem.linhas('pacientes').length];
  nuvem.enxerga = (quem, _tabela, linha) => quem !== ANA || linha.clinica_id !== OUTRA;
  nuvem.semear('paciente_debitos', { ...conta, clinica_id: OUTRA });
  nuvem.semear('pacientes', { ...ficha, clinica_id: OUTRA });
  antiga.banco.gravar('paciente_debitos', 'update', { valor: 600 }, conta.id);
  antiga.banco.gravar('pacientes', 'update', { telefone: '(11) 98888-0000' }, ficha.id);
  const motivos = [];
  for (let volta = 0; volta < 3; volta += 1) {
    await jaJa(antiga);
    motivos.push(conflitos(antiga).map((c) => c.motivo).sort().join('+'));
    if (volta < 2) for (const c of conflitos(antiga)) antiga.banco.resolverConflito(c.id, 'local');
  }
  check('registro que passou para uma unidade que a pessoa não vê: tentar de novo não cria outro, e a tela diz que é do acesso', igual(motivos, ['sumiu+sumiu', 'permissao+permissao', 'permissao+permissao']) && nuvem.linhas('paciente_debitos').length === contas && nuvem.linhas('pacientes').length === fichas
    && nuvem.obter('paciente_debitos', conta.id).valor === 700 && !pendentes(antiga), json([motivos, nuvem.linhas('paciente_debitos').length - contas, pendentes(antiga)]));
  for (const c of conflitos(antiga)) antiga.banco.resolverConflito(c.id, 'remoto');
  check('…e descartar tira o registro deste computador', !antiga.banco.obter('paciente_debitos', conta.id) && !antiga.banco.obter('pacientes', ficha.id) && !conflitos(antiga).length);
  nuvem.enxerga = () => true;
}

/** Orçamento, itens, tratamento, cobrança e comissão sobem na ordem em que o banco os aceita, sem recusa à toa. */
async function ordemEVaiEVolta(nuvem) {
  const pc = criarMaquina(nuvem, 'ordem');
  await pc.ciclo();
  const escritas = () => nuvem.pedidos.filter((p) => p.metodo !== 'GET' && !p.tabela.startsWith('rpc/')).map((p) => `${p.metodo} ${p.tabela}`);
  /** O banco: orçamento aprovado só volta a recusado, e os itens dele não mudam. */
  nuvem.recusar = (tabela, linha, metodo) => {
    const recusa = { status: 400, code: 'P0001', hint: 'orcamento_aprovado', message: 'Este orçamento já foi aprovado em outra tela. Atualize antes de mudar.' };
    const la = nuvem.obter('orcamentos', tabela === 'orcamentos' ? linha.id : linha.orcamento_id);
    if (la?.status !== 'aprovado') return false;
    if (tabela === 'orcamento_itens') return recusa;
    return tabela === 'orcamentos' && (metodo === 'DELETE' || !['aprovado', 'recusado'].includes(linha.status) || linha.valor_total !== la.valor_total) ? recusa : false;
  };
  nuvem.vinculos = { orcamento_itens: { orcamento_id: 'orcamentos', tratamento_id: 'paciente_tratamentos' }, paciente_tratamentos: { orcamento_id: 'orcamentos' }, paciente_debitos: { orcamento_id: 'orcamentos', tratamento_id: 'paciente_tratamentos', agendamento_id: 'agendamentos' } };

  // Feito, aprovado, desfeito, mudado e aprovado de novo, tudo sem internet.
  const novo = pc.banco.gravar('orcamentos', 'insert', { clinica_id: CLINICA, paciente_id: uuid(1), status: 'pendente', valor_total: 1000 });
  const item = pc.banco.gravar('orcamento_itens', 'insert', { orcamento_id: novo.id, clinica_id: CLINICA, procedimento: 'Canal', valor_total: 1000 });
  const mudar = (dados, id = novo.id) => pc.banco.gravar('orcamentos', 'update', dados, id);
  const tratamento = pc.banco.gravar('paciente_tratamentos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: novo.id, procedimento: 'Canal', valor: 1000, status: 'planejado' });
  pc.banco.gravar('orcamento_itens', 'update', { tratamento_id: tratamento.id }, item.id);
  const cobranca = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: novo.id, valor: 1000, status: 'pendente' });
  mudar({ status: 'aprovado' });
  nuvem.pedidos.length = 0;
  await pc.ciclo();
  const ordem = escritas();
  check('orçamento feito e aprovado sem internet: sobe em aberto, depois os itens e a cobrança, e a aprovação no fim', igual(ordem, ['POST orcamentos', 'POST paciente_tratamentos', 'POST orcamento_itens', 'POST paciente_debitos', 'PATCH orcamentos']) && nuvem.obter('orcamentos', novo.id).status === 'aprovado' && !conflitos(pc).length, json(ordem));

  nuvem.foraDoAr = true;
  mudar({ status: 'recusado' });
  mudar({ status: 'pendente' });
  mudar({ valor_total: 1200 });
  pc.banco.gravar('orcamento_itens', 'update', { valor_total: 1200 }, item.id);
  mudar({ status: 'aprovado' });
  nuvem.foraDoAr = false;
  await pc.ciclo();
  const la = nuvem.obter('orcamentos', novo.id);
  check('aprovação desfeita, valor mudado e aprovado de novo sem internet: a nuvem fica com o valor novo', la.status === 'aprovado' && la.valor_total === 1200 && nuvem.obter('orcamento_itens', item.id).valor_total === 1200 && !conflitos(pc).length && !pendentes(pc), json([la, conflitos(pc).map((c) => [c.tabela, c.frase])]));

  mudar({ status: 'recusado' });
  mudar({ status: 'aprovado' });
  await pc.ciclo();
  check('desfazer e aprovar de novo o mesmo orçamento não vira recusa', nuvem.obter('orcamentos', novo.id).status === 'aprovado' && !conflitos(pc).length && !pendentes(pc), json(conflitos(pc).map((c) => c.motivo)));

  mudar({ status: 'recusado' });
  pc.banco.gravar('paciente_debitos', 'update', { status: 'cancelado' }, cobranca.id);
  pc.banco.gravar('orcamentos', 'delete', null, novo.id);
  await pc.ciclo();
  check('desfazer a aprovação e excluir: ele sai da nuvem, com os itens daqui, sem pergunta', !nuvem.obter('orcamentos', novo.id) && !pc.banco.obter('orcamento_itens', item.id) && !conflitos(pc).length && !pendentes(pc), json(conflitos(pc).map((c) => [c.tabela, c.motivo])));
  nuvem.tabelas.get('orcamento_itens').clear();

  // Feito, aprovado e excluído antes de a internet voltar: a nuvem nem fica sabendo do orçamento.
  nuvem.foraDoAr = true;
  const some = pc.banco.gravar('orcamentos', 'insert', { clinica_id: CLINICA, paciente_id: uuid(1), status: 'pendente', valor_total: 500 });
  const [i1, i2] = ['Coroa', 'Limpeza'].map((procedimento) => pc.banco.gravar('orcamento_itens', 'insert', { orcamento_id: some.id, clinica_id: CLINICA, procedimento, valor_total: 250 }));
  const riscado = pc.banco.gravar('paciente_tratamentos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: some.id, procedimento: 'Coroa', valor: 250, status: 'planejado' });
  const cancelado = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: some.id, valor: 500, status: 'cancelado' });
  pc.banco.gravar('orcamentos', 'delete', null, some.id);
  nuvem.foraDoAr = false;
  nuvem.pedidos.length = 0;
  await pc.ciclo();
  check('orçamento feito e excluído sem internet: nenhum aviso por procedimento', !conflitos(pc).length && !pendentes(pc) && !escritas().some((e) => /orcamento/.test(e)) && ![i1, i2].some((i) => pc.banco.obter('orcamento_itens', i.id)), json([escritas(), conflitos(pc).map((c) => [c.tabela, c.motivo])]));
  check('…o que era do paciente continua, sem apontar para ele', nuvem.obter('paciente_tratamentos', riscado.id) && !nuvem.obter('paciente_tratamentos', riscado.id).orcamento_id && !nuvem.obter('paciente_debitos', cancelado.id).orcamento_id);

  // Tratamento excluído com o vínculo do item ainda por subir.
  const [orc, trat] = [uuid(601), uuid(602)];
  nuvem.semear('orcamentos', { id: orc, clinica_id: CLINICA, paciente_id: uuid(1), status: 'pendente', valor_total: 100 });
  nuvem.semear('orcamento_itens', { id: uuid(603), orcamento_id: orc, clinica_id: CLINICA, valor_total: 100 });
  nuvem.semear('paciente_tratamentos', { id: trat, paciente_id: uuid(1), clinica_id: CLINICA, orcamento_id: orc, status: 'planejado' });
  await jaJa(pc);
  pc.banco.gravar('orcamento_itens', 'update', { tratamento_id: trat }, uuid(603));
  pc.banco.gravar('paciente_tratamentos', 'delete', null, trat);
  await pc.ciclo();
  check('tratamento excluído antes de o vínculo dele subir: nada para decidir', !conflitos(pc).length && !pendentes(pc) && !nuvem.obter('paciente_tratamentos', trat) && !pc.banco.obter('orcamento_itens', uuid(603)).tratamento_id, json(conflitos(pc).map((c) => [c.tabela, c.motivo])));

  // Recebimento desfeito e a mesma conta recebida em parte. A internet cai no meio do envio: o que já estava na fila não
  // perde a vez, senão a parte chegaria com a conta ainda recebida.
  nuvem.vinculos = {};
  nuvem.recusar = (tabela, linha, metodo) => tabela === 'paciente_debitos' && metodo === 'POST' && nuvem.obter('paciente_debitos', linha.origem_debito_id)?.status === 'pago'
    && { status: 400, code: 'P0001', hint: 'debito_fechado', message: 'Esta conta já foi recebida em outra tela.' };
  nuvem.semear('paciente_debitos', { id: 820, paciente_id: uuid(1), clinica_id: CLINICA, valor: 100, status: 'pago', created_at: '2026-12-01T10:00:00+00:00' });
  await jaJa(pc);
  pc.banco.gravar('paciente_debitos', 'update', { status: 'pendente' }, 820);
  const recebida = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, valor: 40, status: 'pago', origem_debito_id: 820 });
  pc.banco.gravar('paciente_debitos', 'update', { valor: 60, valor_original: 100 }, 820);
  nuvem.paginaDaRede = { status: 502, metodos: ['PATCH', 'POST'] };
  await jaJa(pc);
  nuvem.paginaDaRede = null;
  nuvem.pedidos.length = 0;
  await jaJa(pc);
  check('a internet cai no meio do envio: na volta, cada gravação sobe na ordem em que foi feita', igual(escritas(), ['PATCH paciente_debitos', 'PATCH paciente_debitos', 'POST paciente_debitos']) && nuvem.obter('paciente_debitos', recebida.id)?.valor === 40 && !conflitos(pc).length && !pendentes(pc), json([escritas(), conflitos(pc).map((c) => [c.tabela, c.frase])]));
  nuvem.recusar = () => false;

  // A nuvem recusa a consulta, e a pessoa a descarta: a cobrança que apontava para ela não fica presa.
  nuvem.vinculos = { paciente_debitos: { agendamento_id: 'agendamentos' } };
  nuvem.recusar = (tabela, linha) => tabela === 'agendamentos' && linha.procedimento === 'Recusada' && { status: 400, code: 'P0001', message: 'O profissional escolhido não trabalha nesta clínica.' };
  const recusada = pc.banco.gravar('agendamentos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, data_hora: '2027-10-01T12:00:00Z', procedimento: 'Recusada' });
  const fiado = pc.banco.gravar('paciente_debitos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, valor: 90, status: 'pendente', agendamento_id: recusada.id });
  await jaJa(pc);
  const antesDeDescartar = conflitos(pc).map((c) => [c.tabela, c.motivo]);
  pc.banco.resolverConflito(conflitos(pc)[0]?.id, 'remoto');
  await jaJa(pc);
  check('consulta recusada e descartada: a cobrança que esperava por ela sobe sem ela', igual(antesDeDescartar, [['agendamentos', 'regra']]) && nuvem.obter('paciente_debitos', fiado.id)?.agendamento_id == null && nuvem.obter('paciente_debitos', fiado.id)?.valor === 90
    && !pc.banco.obter('agendamentos', recusada.id) && !conflitos(pc).length && !pendentes(pc), json([antesDeDescartar, conflitos(pc).map((c) => [c.tabela, c.motivo])]));
  nuvem.recusar = () => false;

  // Procedimento que saiu do catálogo em outro computador, com uma consulta esperando para subir.
  nuvem.vinculos = { agendamentos: { tratamento_base_id: 'tratamentos_base' } };
  nuvem.semear('tratamentos_base', { id: 940001, clinica_id: CLINICA, nome: 'Clareamento', created_at: '2026-12-01T10:00:00+00:00' });
  await jaJa(pc);
  nuvem.foraDoAr = true;
  const marcada = pc.banco.gravar('agendamentos', 'insert', { paciente_id: uuid(1), clinica_id: CLINICA, data_hora: '2027-09-01T12:00:00Z', tratamento_base_id: 940001, procedimento: 'Clareamento' });
  nuvem.foraDoAr = false;
  nuvem.tabelas.get('tratamentos_base').delete('940001');
  nuvem.tabelas.get('sync_exclusoes').set('x940001', { id: 940002, tabela: 'tratamentos_base', linha_id: '940001', clinica_id: CLINICA, excluido_em: nuvem.agora() });
  await jaJa(pc);
  check('procedimento excluído do catálogo em outro computador: a consulta marcada com ele sobe', nuvem.obter('agendamentos', marcada.id)?.procedimento === 'Clareamento' && !conflitos(pc).length, json(conflitos(pc).map((c) => [c.tabela, c.motivo])));
  nuvem.vinculos = {};

  // A pessoa cancela a cobrança e reabre a consulta: o banco só aceita a segunda depois da primeira.
  nuvem.semear('agendamentos', consulta(810, { status: 'concluido', valor: 200 }));
  nuvem.semear('paciente_debitos', { id: 811, paciente_id: uuid(1), clinica_id: CLINICA, agendamento_id: 810, valor: 200, status: 'pendente', created_at: '2026-12-01T10:00:00+00:00' });
  await jaJa(pc);
  nuvem.recusar = (tabela, linha) => (tabela === 'agendamentos' && linha.status !== 'concluido' && nuvem.linhas('paciente_debitos').some((d) => d.agendamento_id === linha.id && d.status !== 'cancelado')
    ? { status: 400, code: 'P0001', hint: 'consulta_com_debito', message: 'O valor desta consulta está em Débitos.' } : false);
  pc.banco.gravar('paciente_debitos', 'update', { status: 'cancelado' }, 811);
  pc.banco.gravar('agendamentos', 'update', { status: 'agendado' }, 810);
  await jaJa(pc);
  await jaJa(pc);
  check('cancelar a cobrança e reabrir a consulta: sobem as duas, sem recusa', nuvem.obter('agendamentos', 810).status === 'agendado' && nuvem.obter('paciente_debitos', 811).status === 'cancelado' && !conflitos(pc).length, json(conflitos(pc).map((c) => [c.tabela, c.frase])));
  nuvem.semear('paciente_debitos', { ...nuvem.obter('paciente_debitos', 811), status: 'pendente' });
  nuvem.semear('agendamentos', { ...nuvem.obter('agendamentos', 810), status: 'concluido' });
  await jaJa(pc);
  pc.banco.gravar('agendamentos', 'update', { status: 'cancelado' }, 810);
  await jaJa(pc);
  check('…sem cancelar a cobrança, a recusa aparece com a frase do banco', conflitos(pc)[0]?.frase === 'O valor desta consulta está em Débitos.' && !pendentes(pc), json(conflitos(pc)[0]?.frase));
  pc.banco.resolverConflito(conflitos(pc)[0]?.id, 'remoto');
  nuvem.recusar = () => false;

  // Marcar e desmarcar antes de subir.
  const tarefa = nuvem.semear('tarefas', { id: uuid(610), clinica_id: CLINICA, titulo: 'x', status: 'a_fazer' });
  await jaJa(pc);
  pc.banco.gravar('tarefas', 'update', { status: 'concluido' }, tarefa.id);
  pc.banco.gravar('tarefas', 'update', { status: 'a_fazer' }, tarefa.id);
  nuvem.pedidos.length = 0;
  const estado = await pc.ciclo();
  check('marcou e desmarcou: nada a enviar, nada para decidir', !conflitos(pc).length && !pendentes(pc) && !escritas().length && estado.estado === 'sincronizado', json([escritas(), conflitos(pc).map((c) => c.motivo)]));
  nuvem.semear('tarefas', { ...tarefa, titulo: 'y' });
  await jaJa(pc);
  check('…e o registro continua recebendo o que muda lá', pc.banco.obter('tarefas', tarefa.id).titulo === 'y');

  // A comissão paga sobe antes do recebimento desfeito.
  nuvem.semear('comissoes_lancamentos', { id: uuid(620), clinica_id: CLINICA, profissional_id: 9, valor_comissao: 300, status: 'pendente' });
  await jaJa(pc);
  pc.banco.gravar('paciente_debitos', 'update', { descricao: 'desfeito' }, 811);
  pc.banco.gravar('comissoes_lancamentos', 'update', { status: 'pago' }, uuid(620));
  nuvem.pedidos.length = 0;
  await jaJa(pc);
  check('a comissão paga sobe antes do recebimento que a gerou', escritas()[0] === 'PATCH comissoes_lancamentos', json(escritas()));
}

/** Um computador, várias pessoas da mesma clínica: cada uma lê o que leria no site. */
async function cadaUmLeODele(nuvem) {
  const pc = criarMaquina(nuvem, 'recepcao', null, ANA);
  nuvem.acesso.set(ANA, { ativo: true, clinicas: { [CLINICA]: ['*'] } });
  nuvem.acesso.set(BIA, { ativo: true, clinicas: { [CLINICA]: ['agenda'] } });
  nuvem.semear('profissionais', { id: 81, user_id: BIA, nome: 'Bia', ativo: true });
  nuvem.semear('paciente_evolucoes', { id: uuid(701), paciente_id: uuid(1), texto: 'só a dentista lê' });
  nuvem.semear('paciente_anamneses', { id: uuid(702), paciente_id: uuid(1), respostas: { alergia: 'Penicilina' } });
  nuvem.semear('despesas', { id: 703, clinica_id: CLINICA, descricao: 'Aluguel', valor: 5000, created_at: '2026-12-01T10:00:00+00:00' });
  nuvem.semear('comissoes_lancamentos', { id: uuid(704), clinica_id: CLINICA, profissional_id: 81, valor_comissao: 10 });
  nuvem.semear('agendamentos', consulta(705));
  await pc.ciclo();
  const le = (tabela, opcoes = {}) => pc.banco.consultar(tabela, { ...opcoes, daPessoa: true }).length;
  const daAna = [le('paciente_evolucoes'), le('paciente_anamneses'), le('despesas'), le('comissoes_lancamentos')];
  nuvem.foraDoAr = true;
  await pc.entrar(BIA);
  check('sem acesso conhecido, a segunda pessoa espera; a dona lê tudo', daAna.every((n) => n > 0) && !pc.sync.acessoPronto(), json(daAna));
  nuvem.foraDoAr = false;
  await pc.entrar(BIA);
  check('só com a Agenda: ficha, anamnese e despesas de quem usou antes não aparecem', le('paciente_evolucoes') + le('paciente_anamneses') + le('despesas') === 0 && pc.banco.contar('despesas', { daPessoa: true }) === 0 && le('pacientes') > 0 && le('agendamentos') > 0, json([le('paciente_evolucoes'), le('paciente_anamneses'), le('despesas')]));
  check('…a comissão dela, sim', le('comissoes_lancamentos') === 1);
  check('…e nem por filtro ou número ela muda o que não lê', pc.banco.gravarPedido({ tabela: 'despesas', op: 'update', dados: { valor: 1 }, filtros: [{ col: 'clinica_id', op: 'eq', valor: CLINICA }], daPessoa: true }).length === 0
    && pc.banco.gravarPedido({ tabela: 'despesas', op: 'update', dados: { valor: 1 }, id: 703, daPessoa: true }) === null && !pendentes(pc));
  check('…os dados continuam no computador para a dona', pc.banco.contar('despesas') === 1);
  nuvem.foraDoAr = true;
  await pc.entrar(ANA);
  check('…que volta sem internet e lê tudo', le('despesas') === 1 && le('paciente_evolucoes') > 0 && pc.sync.acessoPronto());
  nuvem.foraDoAr = false;
  nuvem.acesso.clear();
}

/** CPF, endereço, telefone e e-mail da equipe não descem, e saem do banco que já os tinha. */
async function dadosDaEquipe(nuvem) {
  const pessoais = ['cpf', 'telefone', 'email', 'endereco', 'data_nascimento'];
  pessoais.forEach((coluna) => nuvem.colunas.get('profissionais').add(coluna));
  const eu = nuvem.semear('profissionais', { id: 82, user_id: PESSOA, nome: 'Dra. Ana', cargo: 'Dentista', ativo: true, cpf: '111.222.333-44', telefone: '82 9', email: 'a@x.test' });
  const arquivo = path.join(novaPasta('equipe'), 'ortus.db');
  const antigo = new Database(arquivo);
  antigo.exec(sqlCriacao('profissionais').replace('"nome" TEXT', '"nome" TEXT, "cpf" TEXT, "telefone" TEXT'));
  antigo.prepare("INSERT INTO profissionais (id, nome, cpf, telefone, updated_at) VALUES (99, 'Quem já estava', '999.888.777-66', '82 8', '2026-12-01T00:00:00.000Z')").run();
  antigo.close();
  const pc = criarMaquina(nuvem, 'equipe', arquivo);
  const colunas = pc.banco.bruto.prepare('PRAGMA table_info("profissionais")').all().map((c) => c.name);
  check('o banco de uma versão anterior perde as colunas pessoais e fica com as pessoas', !pessoais.some((c) => colunas.includes(c)) && pc.banco.obter('profissionais', 99)?.nome === 'Quem já estava', colunas.join());
  nuvem.pedidos.length = 0;
  await pc.ciclo();
  pc.banco.gravar('profissionais', 'update', { cargo: 'Ortodontista' }, 82);
  await jaJa(pc);
  const pedidos = nuvem.pedidosDe('profissionais').map((p) => decodeURIComponent(new URLSearchParams(p.busca).get('select') || '*'));
  check('toda leitura e gravação da equipe diz as colunas, e nenhuma é pessoal', pedidos.length > 1 && pedidos.every((s) => s !== '*' && !pessoais.some((c) => s.split(',').includes(c))), json([...new Set(pedidos)]));
  check('…e a pessoa continua mudando o próprio cadastro', nuvem.obter('profissionais', 82).cargo === 'Ortodontista' && nuvem.obter('profissionais', 82).cpf === eu.cpf);
  pc.banco.fechar();
  const bruto = fs.readFileSync(arquivo);
  check('…e o CPF não fica no arquivo', !bruto.includes('999.888.777-66') && !bruto.includes('111.222.333-44'));
}

await rodar('NADA SE PERDE (nuvem de mentira)', async (novaNuvem) => {
  const cenarios = [
    recusasSeguidas, recusaDeCarona, recusaQueOutraPessoaJaFez, colunaInteiraNuncaVazia, acessoQueVaiEVolta, gravacaoQueDemora, exclusoesEHoras, manterNaoRegrava,
    mesmoCadastro, mesmoNumero, ordemEVaiEVolta, contaQueMudouDeLugar, orcamentoDecididoEmDoisLugares, decisaoSobreRegistroDeOutraUnidade, cobrancaSemPermissao,
    recusadoPorCausaDeOutraLinha, recebimentoDesfeitoEDividido, cadaUmLeODele, dadosDaEquipe,
  ];
  for (const cenario of cenarios) {
    const nuvem = await novaNuvem();
    nuvem.semear('pacientes', paciente(1));
    // Um cenário que para no meio reprova, e os outros rodam do mesmo jeito.
    await cenario(nuvem).catch((err) => check(`${cenario.name} vai até o fim`, false, err?.stack?.split('\n').slice(0, 2).join(' ')));
  }
});
