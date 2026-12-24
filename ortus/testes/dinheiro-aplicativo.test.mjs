// Dinheiro no aplicativo sem internet: as funções das telas gravando no SQLite de verdade (desktop/lib/sqlite.cjs). O banco do
// computador não tem gatilho nem função: a conta que no site é do banco tem de sair igual daqui.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://nuvem.local';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'publica';
process.env.NEXT_PUBLIC_ORTUS_APLICATIVO = '1';

const { criarBanco } = createRequire(import.meta.url)('../desktop/lib/sqlite.cjs');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-dinheiro-'));
const banco = criarBanco(path.join(pasta, 'ortus.db'), { maquinaTag: 1 });

/** O que a prova faz antes de um pedido chegar ao banco: outra pessoa mexendo no meio, ou a leitura que falha. */
let antes = null;
const fetchDeVerdade = globalThis.fetch;
// O mesmo que a rota /api/local/db faz com o pedido da tela.
globalThis.fetch = async (url, opcoes) => {
  assert.equal(String(url), '/api/local/db', 'sem internet a tela só fala com o banco do computador');
  const pedido = JSON.parse(opcoes.body);
  try {
    antes?.(pedido);
    if (pedido.op === 'lote') return Response.json({ dados: banco.gravarLote(pedido.operacoes) });
    const { tabela, op = 'select', filtros = [], ordem = [], limite, offset, dados, id, chaves = [], ignorarRepetidos = false } = pedido;
    if (op === 'count') return Response.json({ total: banco.contar(tabela, { filtros }) });
    if (op === 'select') return Response.json({ dados: banco.consultar(tabela, { filtros, ordem, limite, offset }) });
    return Response.json({ dados: banco.gravarPedido({ tabela, op, dados, id, filtros, chaves, ignorarRepetidos }) });
  } catch (e) {
    return Response.json({ erro: e.message, codigo: e.codigo }, { status: 409 });
  }
};
after(() => {
  globalThis.fetch = fetchDeVerdade;
  banco.fechar();
  fs.rmSync(pasta, { recursive: true, force: true });
});

const orcamentos = await import('@/lib/db/orcamentos.ts');
const { listarAReceber } = await import('@/lib/aReceber.ts');
const { voltarComissaoParaPagar } = await import('@/lib/comissoes.ts');
const { cancelarConta, criarDebito, listarNaoPagos, parcelarConta, parcelarDebito, receberConta } = await import('@/lib/debitosPaciente.ts');
const { TAXAS_MAQUININHA_PADRAO } = await import('@/lib/configDefaults.ts');
const { montarRecebimento, opcoesDeForma } = await import('@/lib/dinheiro.ts');
const { fraseDeErro } = await import('@/lib/fraseDeErro.ts');
const { atualizarLancamento, lerLancamento } = await import('@/lib/lancamentos.ts');
const { concluirAtendimento, consultaVirarDebito, lerConsultaParaConcluir, receberDebitoPorId } = await import('@/lib/recebimentoAgendamento.ts');

const formas = opcoesDeForma(TAXAS_MAQUININHA_PADRAO);
const forma = (nome) => formas.find((f) => f.value === nome);
const receber = (partes, repassar = false) => montarRecebimento(partes.map(([nome, valor, parcelas = 1]) => ({ opcao: forma(nome), parcelas, valor })), repassar);
const por = (tabela, dados) => banco.gravar(tabela, 'insert', dados);
const ler = (tabela, id) => banco.consultar(tabela, { filtros: [{ col: 'id', op: 'eq', valor: id }], ordem: [] })[0];
const frase = async (fn) => { try { await fn(); return null; } catch (e) { return fraseDeErro(e, 'FRASE PADRÃO'); } };
const agora = () => new Date().toISOString();

por('clinicas', { id: 1, nome: 'Matriz' });
por('profissionais', { id: 7, nome: 'Ana', user_id: crypto.randomUUID() });
function paciente(nome) {
  const id = crypto.randomUUID();
  por('pacientes', { id, nome, clinica_id: 1 });
  return id;
}
const salvo = (pac, itens) => orcamentos.salvarOrcamento(
  { id: crypto.randomUUID(), novo: true, clinica_id: 1, paciente_id: pac, profissional_id: 7, comercial_id: null, validade: null, desconto: 0, observacoes: null },
  itens.map(([procedimento, valor]) => ({ id: crypto.randomUUID(), tratamento_base_id: null, procedimento, dente: null, quantidade: 1, valor_unitario: valor })),
);
async function aprovado(pac, itens) {
  const orc = await salvo(pac, itens);
  await orcamentos.aprovarOrcamento(orc);
  return orc.id;
}
/** A consulta que a Agenda marca coberta pelo orçamento, atendida e concluída com R$ 0,00. */
async function atender(pac, procedimento) {
  const cobertura = await orcamentos.coberturaDoOrcamento(pac, { procedimento });
  const id = Number(por('agendamentos', {
    paciente_id: pac, clinica_id: 1, profissional_id: 7, data_hora: agora(), status: 'agendado', procedimento, valor: 0, valor_final: 0,
    orcamento_id: cobertura.orcamentoId, tratamento_id: cobertura.tratamentoId,
  }).id);
  await concluirAtendimento(await lerConsultaParaConcluir(id), { tipo: 'sem_valor' });
  return { id, tratamentoId: cobertura.tratamentoId };
}

test('desfazer a aprovação não leva embora o tratamento que já teve consulta atendida', async () => {
  const pac = paciente('Atendida Antes');
  const orc = await aprovado(pac, [['Canal', 1200], ['Coroa', 800]]);
  const consulta = await atender(pac, 'Canal');
  const r = await orcamentos.desfazerAprovacao(await orcamentos.obterOrcamento(orc), 'desistiu do resto');
  assert.deepEqual([r.valorCancelado, r.tratamentosCancelados, r.tratamentosMantidos], [2000, 1, 1]);
  const situacao = banco.consultar('paciente_tratamentos', { filtros: [{ col: 'paciente_id', op: 'eq', valor: pac }], ordem: [] }).map((t) => [t.procedimento, t.status]).sort();
  assert.deepEqual(situacao, [['Canal', 'andamento'], ['Coroa', 'cancelado']]);
  assert.equal(ler('agendamentos', consulta.id).tratamento_id, consulta.tratamentoId);
  // E o trabalho feito pode ser cobrado.
  assert.deepEqual((await listarNaoPagos(pac)).map((i) => [i.descricao, i.valor]), [['Canal', 1200]]);

  // Cobrado à parte uma vez só; e o mesmo orçamento aprovado de novo cobra o resto.
  const canal = { pacienteId: pac, clinicaId: 1, descricao: 'Canal', valor: 1200, tratamentoId: consulta.tratamentoId };
  await criarDebito(canal);
  assert.match(await frase(() => criarDebito(canal)), /já foi cobrado, em Débitos ou no orçamento aprovado/);
  await orcamentos.reabrirOrcamento(await orcamentos.obterOrcamento(orc), null);
  const reaberto = await orcamentos.obterOrcamento(orc);
  assert.equal(await orcamentos.faltaCobrar(reaberto), 800);
  assert.equal((await orcamentos.aprovarOrcamento(reaberto)).aCobrar, 800);
  assert.equal((await listarAReceber({ clinicaIds: [], pacienteId: pac })).reduce((s, c) => s + c.valor, 0), 2000);
  const coroa = banco.consultar('paciente_tratamentos', { filtros: [{ col: 'paciente_id', op: 'eq', valor: pac }], ordem: [] }).find((t) => t.procedimento === 'Coroa');
  assert.match(await frase(() => criarDebito({ ...canal, descricao: 'Coroa', valor: 800, tratamentoId: coroa.id })), /já foi cobrado, em Débitos ou no orçamento aprovado/);
});

test('o procedimento do orçamento que já foi atendido não sai de graça na vez seguinte', async () => {
  const pac = paciente('Limpeza Anual');
  await aprovado(pac, [['Limpeza', 180]]);
  assert.equal((await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Limpeza' })).jaAtendida, false);
  const { tratamentoId } = await atender(pac, 'Limpeza');
  assert.equal((await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Limpeza' })).jaAtendida, true);
  assert.equal((await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Limpeza', tratamentoId })).jaAtendida, false);
});

test('quem só entra na unidade nova não lê o orçamento da antiga, e a consulta continua coberta', async (t) => {
  const pac = paciente('Mudou De Unidade');
  await aprovado(pac, [['Limpeza', 180]]);
  const rede = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, opcoes) => (JSON.parse(opcoes.body).tabela === 'orcamentos' ? Promise.resolve(Response.json({ dados: [] })) : rede(url, opcoes)));
  const achada = await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Limpeza' });
  assert.ok(achada?.orcamentoId, 'cobraria de novo o que o orçamento já cobra');
  assert.equal(achada.deOutraUnidade, true, 'daqui não dá para saber se já foi feito lá');
  assert.equal((await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Limpeza', tratamentoId: achada.tratamentoId })).deOutraUnidade, false);
  assert.equal(await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Canal' }), null);
  // Aprovação desfeita lá: a cobrança saiu, e o que já tinha começado continua na ficha sem ninguém cobrar.
  const [debito] = banco.consultar('paciente_debitos', { filtros: [{ col: 'paciente_id', op: 'eq', valor: pac }], ordem: [] });
  banco.gravar('paciente_debitos', 'update', { status: 'cancelado' }, debito.id);
  assert.equal(await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Limpeza' }), null);
});

test('sem poder ler o que já foi cobrado, aprovar, recusar e excluir não gravam pela metade', async () => {
  const pac = paciente('Pela Metade');
  const orc = await salvo(pac, [['Canal', 900]]);
  // O que ficou de uma aprovação que parou no meio.
  const solto = por('paciente_tratamentos', { id: crypto.randomUUID(), paciente_id: pac, clinica_id: 1, procedimento: 'Coroa', status: 'planejado', valor: 100, data: '2026-12-01', orcamento_id: orc.id }).id;
  antes = (pedido) => { if (pedido.tabela === 'paciente_debitos') throw Object.assign(new Error('sem leitura'), { codigo: '42703' }); };
  const respostas = [await frase(() => orcamentos.aprovarOrcamento(orc)), await frase(() => orcamentos.recusarOrcamento(orc, 'caro')), await frase(() => orcamentos.excluirOrcamento(orc))];
  antes = null;
  for (const r of respostas) assert.match(r, /ainda não recebeu a atualização/);
  const tratamentos = banco.consultar('paciente_tratamentos', { filtros: [{ col: 'paciente_id', op: 'eq', valor: pac }], ordem: [] });
  assert.deepEqual(tratamentos.map((t) => [t.id, t.status]), [[solto, 'planejado']]);
  assert.equal((await orcamentos.obterOrcamento(orc.id)).status, 'rascunho');
});

test('corrigir a descrição de uma receita recebida não refaz a taxa', async () => {
  for (const [nome, partes, repassar, liquido] of [
    ['Kit com a taxa por conta do cliente', [['credito:Visa/Master', 1000, 12]], true, 1000],
    ['Kit em duas formas', [['pix', 400], ['credito:Visa/Master', 600, 12]], false, 973],
  ]) {
    const id = Number(por('despesas', { clinica_id: 1, tipo: 'entrada', descricao: nome, valor: 1000, data: '2026-12-01', status: 'andamento', categoria: 'Geral' }).id);
    const conta = (await listarAReceber({ clinicaIds: [1], comManuais: true })).find((c) => c.id === `man_${id}`);
    await receberConta(conta, receber(partes, repassar), agora());
    const antesDaCorrecao = await lerLancamento(id);
    assert.equal(antesDaCorrecao.valor_liquido, liquido);
    const editado = { tipo: 'entrada', descricao: `${nome} (corrigido)`, valor: 1000, categoria: 'Kits', pacienteId: null, forma: antesDaCorrecao.forma_pagamento, taxa: null, pagoEm: antesDaCorrecao.data_pagamento, vencimento: '2026-12-01' };
    await atualizarLancamento(id, 'concluido', editado, antesDaCorrecao.valor);
    const depois = await lerLancamento(id);
    assert.deepEqual([depois.descricao, depois.categoria], [`${nome} (corrigido)`, 'Kits']);
    for (const coluna of ['valor', 'valor_liquido', 'taxa_id', 'taxa_nome', 'taxa_percentual', 'forma_pagamento']) assert.equal(depois[coluna], antesDaCorrecao[coluna], coluna);
    // Alguém mudou o valor com o popup aberto: a correção não passa por cima.
    banco.gravar('despesas', 'update', { valor: 2000 }, id);
    assert.match(await frase(() => atualizarLancamento(id, 'concluido', editado, antesDaCorrecao.valor)), /este lançamento mudou/);
    // Mexendo no dinheiro, a conta é refeita.
    await atualizarLancamento(id, 'concluido', { ...editado, valor: 500, taxa: { id: 'x', nome: 'Crédito', percentual: 4 } });
    assert.deepEqual([(await lerLancamento(id)).valor, (await lerLancamento(id)).valor_liquido], [500, 480]);
  }
});

test('comissão paga com acerto pendente não volta para "A pagar"', async () => {
  const comissao = (dados) => por('comissoes_lancamentos', {
    id: crypto.randomUUID(), clinica_id: 1, profissional_id: 7, origem: 'agendamento', origem_id: '55', gatilho: 'debito_recebido', regra_id: null, percentual_comissao: 30,
    descricao: 'Recebimento', valor_base: 1000, valor_comissao: 300, status: 'pago', data_pagamento: '2026-12-20', competencia: '2026-12-10', ...dados,
  }).id;
  const regra = crypto.randomUUID();
  for (const comRegra of [regra, null]) {
    const origem = comRegra ? '55' : '56';
    const paga = comissao({ regra_id: comRegra, origem_id: origem });
    const acerto = comissao({ regra_id: comRegra, origem_id: origem, descricao: 'Estorno: Recebimento', valor_comissao: -300, status: 'pendente', data_pagamento: null });
    assert.match(await frase(() => voltarComissaoParaPagar(paga)), /já tem um acerto a pagar/);
    assert.equal(ler('comissoes_lancamentos', paga).status, 'pago');
    banco.gravar('comissoes_lancamentos', 'update', { status: 'cancelado' }, acerto);
    await voltarComissaoParaPagar(paga);
    assert.deepEqual([ler('comissoes_lancamentos', paga).status, ler('comissoes_lancamentos', paga).data_pagamento], ['pendente', null]);
  }
  // Outra regra da mesma origem não é acerto desta.
  const paga = comissao({ origem_id: '57' });
  comissao({ origem_id: '57', percentual_comissao: null, valor_comissao: 50, status: 'pendente', data_pagamento: null });
  await voltarComissaoParaPagar(paga);
  assert.equal(ler('comissoes_lancamentos', paga).status, 'pendente');
});

test('o débito que mudou entre a leitura e a gravação não é recebido inteiro', async () => {
  const pac = paciente('No Meio');
  const id = await criarDebito({ pacienteId: pac, clinicaId: 1, descricao: 'Placa', valor: 100 });
  const [conta] = await listarAReceber({ clinicaIds: [], pacienteId: pac });
  // A sincronização traz uma parte recebida em outro computador no instante em que a pessoa confirma.
  antes = (pedido) => { if (pedido.op === 'lote') { antes = null; banco.gravar('paciente_debitos', 'update', { valor: 60, valor_original: 100 }, id); } };
  assert.match(await frase(() => receberConta(conta, receber([['pix', 100]]), agora())), /mudou em outra tela/);
  antes = null;
  assert.deepEqual([ler('paciente_debitos', id).status, ler('paciente_debitos', id).valor], ['pendente', 60]);
});

test('sem internet, a recusa é a mesma frase do banco', async () => {
  const doBanco = fs.readFileSync(new URL('../supabase/migrations/20261225_dinheiro.sql', import.meta.url), 'utf8');
  const pac = paciente('Recusado');
  const debito = (dados) => criarDebito({ pacienteId: pac, clinicaId: 1, descricao: 'Placa', valor: 100, ...dados });
  const consulta = (dados) => Number(por('agendamentos', { paciente_id: pac, clinica_id: 1, profissional_id: 7, data_hora: agora(), status: 'agendado', procedimento: 'Canal', valor: 90, valor_final: 90, ...dados }).id);
  const conta = async (id) => (await listarAReceber({ clinicaIds: [], pacienteId: pac })).find((c) => c.refId === id);

  const parcelado = await debito();
  await parcelarConta(await conta(parcelado), [{ valor: 50, vencimento: '2027-01-10' }, { valor: 50, vencimento: '2027-02-10' }]);
  const cancelado = await debito();
  await cancelarConta(await conta(cancelado), 'lançado em dobro');
  const inteiro = await debito();
  const comDebito = consulta();
  await consultaVirarDebito(comDebito);
  banco.gravar('agendamentos', 'update', { status: 'fiado' }, comDebito); // voltou de outro computador como "em aberto"
  const tratamento = (dados) => por('paciente_tratamentos', { id: crypto.randomUUID(), paciente_id: pac, clinica_id: 1, procedimento: 'Coroa', status: 'andamento', valor: 100, data: '2026-12-01', ...dados }).id;
  const cobrado = tratamento();
  await debito({ tratamentoId: cobrado });
  // Aprovação que parou no meio: a cobrança existe e o orçamento ainda não está aprovado.
  const parado = (await salvo(pac, [['Lente', 100]])).id;
  por('paciente_debitos', { paciente_id: pac, clinica_id: 1, descricao: 'Orçamento aprovado (1 item)', valor: 100, status: 'pendente', orcamento_id: parado });
  const doParado = tratamento({ procedimento: 'Lente', orcamento_id: parado });

  for (const [caso, fazer] of Object.entries({
    'parcelar de novo': () => parcelarDebito(parcelado, [{ valor: 25, vencimento: '2027-01-10' }, { valor: 25, vencimento: '2027-02-10' }]),
    'receber o que foi cancelado': () => receberDebitoPorId(cancelado, receber([['pix', 100]]), agora()),
    'receber mais do que falta': () => receberDebitoPorId(inteiro, receber([['pix', 150]]), agora()),
    'consulta que já tem débito': () => consultaVirarDebito(comDebito),
    'consulta sem valor': async () => consultaVirarDebito(consulta({ valor: 0, valor_final: 0 })),
    'tratamento já cobrado': () => debito({ tratamentoId: cobrado }),
    'tratamento de orçamento que está sendo aprovado': () => debito({ tratamentoId: doParado }),
  })) {
    const dita = await frase(fazer);
    assert.ok(dita && doBanco.includes(`'${dita}'`), `${caso}: ${dita}`);
  }
});
