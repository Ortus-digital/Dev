import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CAIXA_VAZIO, abrirResultado, consultaEmAberto, diaDe, dividirEmParcelas, erroDasParcelas, erroDoValor, inicioDoDia, instanteDoPagamento, lerDinheiro,
  montarCaixa, montarContasAReceber, montarRecebimento, opcoesDeForma, paraCampo, porForma, recortarCaixa, recusa, resumoAReceber, situacaoLancamento, somarMeses, totalizarCaixa,
} from '@/lib/dinheiro.ts';
import { fraseDeErro } from '@/lib/fraseDeErro.ts';
import { acharCobertura, formatarDia, lerQuantidade, mesmoProcedimento, resumoDaAprovacaoDesfeita } from '@/lib/orcamentos.ts';
import { TAXAS_MAQUININHA_PADRAO } from '@/lib/configDefaults.ts';

// Estes arquivos também leem o banco e pedem o endereço dele ao carregar. Aqui só entram as contas, e a resposta perdida, com o banco imitado.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'http://localhost';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'teste';
const { resumirMeta } = await import('@/lib/metas.ts');
const { avisoDeOutraUnidade } = await import('@/lib/aReceber.ts');
const { VALOR_EM_DEBITOS, criarDebito, podeMudarValor } = await import('@/lib/debitosPaciente.ts');
const { criarLancamento } = await import('@/lib/lancamentos.ts');

const formas = opcoesDeForma(TAXAS_MAQUININHA_PADRAO);
const forma = (value) => formas.find((f) => f.value === value);
const NOV = ['2026-11-01', '2026-11-30'];
const DEZ = ['2026-12-01', '2026-12-31'];
const caixa = (d, p) => montarCaixa({ consultas: [], debitos: [], lancamentos: [], ...d }, ...p);

test('consulta de novembro paga em dezembro entra em dezembro, pelo líquido', () => {
  const consultas = [{ id: 1, status: 'concluido', data_hora: '2026-11-28T13:00:00Z', data_pagamento: '2026-12-10T13:00:00Z', valor_final: 1000, valor_bruto: 1000, valor_liquido: 970, taxa_nome: 'Crédito 3x' }];
  assert.equal(caixa({ consultas }, NOV).entradas, 0);
  const dez = caixa({ consultas }, DEZ);
  assert.equal(dez.entradas, 970);
  assert.equal(dez.taxas, 30);
  assert.equal(dez.linhas[0].dia, '2026-12-10');
});

test('pagamento às 21h30 do dia 30 fica no mês certo (Brasília)', () => {
  const consultas = [{ id: 1, status: 'concluido', data_hora: '2026-12-01T00:30:00Z', data_pagamento: null, valor_final: 200 }];
  assert.equal(diaDe('2026-12-01T00:30:00Z'), '2026-11-30');
  assert.equal(caixa({ consultas }, NOV).entradas, 200);
  assert.equal(caixa({ consultas }, DEZ).entradas, 0);
});

test('cartão com taxa: R$ 10.000 em 12x a 4,5% entra por R$ 9.550', () => {
  const r = montarRecebimento([{ opcao: forma('credito:Visa/Master'), parcelas: 12, valor: 10000 }], false);
  assert.deepEqual([r.quitado, r.bruto, r.liquido, r.taxaNome], [10000, 10000, 9550, 'Crédito 12x']);
  const debitos = [{ id: 7, status: 'pago', valor: 10000, valor_liquido: r.liquido, formas: r.formas, data_pagamento: '2026-12-05T15:00:00Z' }];
  const c = caixa({ debitos }, DEZ);
  assert.deepEqual([c.entradas, c.taxas, c.linhas[0].bruto, c.linhas[0].forma], [9550, 450, 10000, 'Crédito 12x']);
});

test('repassar a taxa: o paciente paga a mais e a clínica recebe o valor cheio', () => {
  const r = montarRecebimento([{ opcao: forma('credito:Visa/Master'), parcelas: 12, valor: 1000 }], true);
  assert.deepEqual([r.quitado, r.bruto, r.liquido], [1000, 1047.12, 1000]);
});

test('duas formas no mesmo recebimento aparecem separadas no relatório', () => {
  const r = montarRecebimento([{ opcao: forma('dinheiro'), parcelas: 1, valor: 300 }, { opcao: forma('credito:Elo'), parcelas: 3, valor: 700 }], false);
  assert.equal(r.liquido, 977.6);
  const c = caixa({ consultas: [{ id: 1, status: 'concluido', data_hora: '2026-12-02T13:00:00Z', data_pagamento: '2026-12-02T14:00:00Z', valor_final: 1000, valor_bruto: 1000, valor_liquido: 977.6, formas: r.formas }] }, DEZ);
  assert.deepEqual(porForma(c.linhas).map((f) => [f.nome, f.bruto, f.liquido]), [['Crédito 3x', 700, 677.6], ['Dinheiro', 300, 300]]);
  assert.equal(c.linhas[0].forma, 'Dinheiro + Crédito 3x');
});

test('débito recebido em parte: a parte paga entra no caixa e o resto continua a receber', () => {
  const debitos = [
    { id: 8, paciente_id: 'p1', status: 'pago', valor: 300, valor_liquido: 300, origem_debito_id: 5, data_pagamento: '2026-12-10T15:00:00Z', created_at: '2026-12-10T15:00:00Z' },
    { id: 5, paciente_id: 'p1', status: 'pendente', valor: 700, valor_original: 1000, created_at: '2026-10-05T15:00:00Z' },
  ];
  assert.equal(caixa({ debitos }, DEZ).entradas, 300);
  const [conta] = montarContasAReceber({ consultas: [], debitos });
  assert.deepEqual([conta.valor, conta.valorOriginal, conta.vencimento], [700, 1000, '2026-10-05']);
});

test('orçamento aprovado com consulta marcada: cobra uma vez só', () => {
  const orcamento = [{ id: 9, orcamento_id: 'o1', status: 'pago', valor: 1000, data_pagamento: '2026-12-12T15:00:00Z' }];
  const consultas = [{ id: 2, orcamento_id: 'o1', status: 'concluido', data_hora: '2026-12-11T13:00:00Z', valor: 0, valor_final: 0 }];
  const c = caixa({ consultas, debitos: orcamento }, DEZ);
  assert.equal(c.entradas, 1000);
  assert.equal(c.linhas.length, 1);
  assert.equal(c.linhas[0].origem, 'orcamento');
});

test('consulta que virou débito não soma de novo', () => {
  const consultas = [{ id: 3, status: 'concluido', data_hora: '2026-12-03T13:00:00Z', valor_final: 1000, valor_bruto: 0, valor_liquido: 0 }];
  const debitos = [{ id: 10, agendamento_id: 3, status: 'pago', valor: 400, data_pagamento: '2026-12-03T14:00:00Z' }];
  assert.equal(caixa({ consultas, debitos }, DEZ).entradas, 400);
});

test('entrada em aberto não é dinheiro; conta a pagar só sai quando é paga', () => {
  const lancamentos = [
    { id: 1, tipo: 'entrada', status: 'andamento', valor: 2000, data: '2026-12-20' },
    { id: 2, tipo: 'saida', status: 'andamento', valor: 3000, data: '2026-12-05' },
    { id: 3, tipo: 'saida', status: 'concluido', valor: 500, data: '2026-11-30', data_pagamento: '2026-12-02', categoria: 'Aluguel' },
    { id: 4, tipo: 'entrada', status: null, valor: 100, data: '2026-12-01' },
    { id: 5, tipo: 'saida', status: 'cancelado', valor: 999, data: '2026-12-01' },
  ];
  const dez = caixa({ lancamentos }, DEZ);
  assert.deepEqual([dez.entradas, dez.saidas, dez.resultado], [100, 500, -400]);
  assert.equal(caixa({ lancamentos }, NOV).saidas, 0);
  assert.equal(montarContasAReceber({ consultas: [], debitos: [], lancamentos })[0].valor, 2000);
});

test('Financeiro e Relatórios: a mesma conta aberta em linhas dá o mesmo resultado', () => {
  const dados = {
    consultas: [{ id: 1, status: 'concluido', data_hora: '2026-12-02T13:00:00Z', valor_final: 1000 }],
    debitos: [{ id: 2, status: 'pago', valor: 5000, data_pagamento: '2026-12-09T13:00:00Z' }],
    lancamentos: [{ id: 3, tipo: 'saida', status: 'andamento', valor: 3000, data: '2026-12-10' }, { id: 4, tipo: 'entrada', status: 'andamento', valor: 2000, data: '2026-12-10' }],
  };
  const c = caixa(dados, DEZ);
  const r = abrirResultado(c);
  assert.equal(c.resultado, 6000);
  assert.equal(r.consultas + r.debitos + r.manuais - r.taxas - r.despesas, c.resultado);
});

test('dívida de outubro continua em dezembro, com total, vencido e por paciente', () => {
  const contas = montarContasAReceber({
    consultas: [{ id: 1, paciente_id: 'p1', status: 'fiado', data_hora: '2026-12-20T13:00:00Z', valor_final: 800, pacientes: { nome: 'Ana' } }],
    debitos: [
      { id: 2, paciente_id: 'p2', status: 'pendente', valor: 10000, created_at: '2026-10-05T13:00:00Z', pacientes: { nome: 'Bruno' } },
      { id: 3, paciente_id: 'p1', status: 'pendente', valor: 250, created_at: '2026-12-01T13:00:00Z', vencimento: '2027-01-10', pacientes: { nome: 'Ana' } },
      { id: 4, paciente_id: 'p1', status: 'cancelado', valor: 999, created_at: '2026-12-01T13:00:00Z' },
    ],
  });
  const r = resumoAReceber(contas, '2026-12-23');
  assert.deepEqual([r.total, r.vencido, r.aVencer], [11050, 10800, 250]);
  assert.deepEqual(r.pacientes.map((p) => [p.paciente, p.total, p.vencido]), [['Bruno', 10000, 10000], ['Ana', 1050, 800]]);
  assert.deepEqual(r.faixas.map((f) => f.valor), [250, 800, 0, 10000, 0]);
});

test('débito antigo gravado como consulta não entra em conta nenhuma', () => {
  const consultas = [{ id: 1, status: 'fiado', observacoes: 'Débito manual', data_hora: '2026-08-03T13:00:00Z', valor_final: 50 }, { id: 2, status: 'concluido', tipo_registro: 'debito_manual', data_hora: '2026-12-03T13:00:00Z', valor_final: 50 }];
  assert.equal(caixa({ consultas }, DEZ).entradas, 0);
  assert.equal(montarContasAReceber({ consultas, debitos: [] }).length, 0);
});

test('só a consulta em aberto pode ser concluída pelo Início', () => {
  assert.deepEqual(['agendado', null, 'fiado', 'faltou', 'concluido', 'cancelado'].map(consultaEmAberto), [true, true, false, false, false, false]);
});

test('parcelas fecham o valor e vencem no mesmo dia do mês', () => {
  assert.deepEqual(dividirEmParcelas(1000, 3, '2026-01-31'), [
    { valor: 333.34, vencimento: '2026-01-31' }, { valor: 333.33, vencimento: '2026-02-28' }, { valor: 333.33, vencimento: '2026-03-31' }]);
  assert.equal(somarMeses('2026-12-15', 2), '2027-02-15');
});

test('valor digitado do jeito brasileiro', () => {
  assert.deepEqual(['1.234,56', '1.500', '350,9', '350.90', 'R$ 80', '', 'abc'].map(lerDinheiro), [1234.56, 1500, 350.9, 350.9, 80, 0, 0]);
  assert.deepEqual(['1.250,50', '2.000', '1.000,00', '10.000', '1250,50'].map(lerDinheiro), [1250.5, 2000, 1000, 10000, 1250.5]);
  assert.deepEqual([paraCampo(1250.5), paraCampo(10000), paraCampo(0)], ['1250,50', '10000,00', '']);
  for (const v of [1250.5, 0.01, 10000, 99.9]) assert.equal(lerDinheiro(paraCampo(v)), v);
});

test('o que não é um valor é dito, em vez de virar zero', () => {
  for (const t of ['', '  ', '0', '1250', '1.250', '1.250,50', '10.000,00', '1.234.567,8', '350,9', '350.90', ',50', '80,', 'R$ 80']) assert.equal(erroDoValor(t, 'o desconto'), '', t);
  for (const t of ['abc', '1.2.3', '1,2,3', '-', ',', '1.250.50', '1.2500', '1250,505', '50000,0010.000', '3 mil']) assert.match(erroDoValor(t, 'o desconto'), /^Confira o desconto: escreva só o valor/, t);
  assert.match(erroDoValor('-5', 'o valor de Canal'), /^Confira o valor de Canal: não pode ser negativo/);
});

test('quantidade digitada: inteiro de 1 a 999, e em branco vale 1', () => {
  assert.deepEqual(['3', '', ' 12 ', '0', '-2', '1,5', '1000', 'abc'].map(lerQuantidade), [3, 1, 12, 1, 1, 2, 999, 1]);
});

test('o dia do pagamento vira um instante do dia certo em Brasília', () => {
  assert.equal(diaDe(instanteDoPagamento('2026-12-10', '2026-12-23')), '2026-12-10');
  const agora = new Date('2026-12-24T01:30:00Z');
  assert.equal(diaDe(instanteDoPagamento('2026-12-23', '2026-12-23', agora)), '2026-12-23');
  assert.equal(inicioDoDia('2026-12-31', 1), '2027-01-01T03:00:00.000Z');
});

test('situação do lançamento manual, inclusive linha antiga', () => {
  assert.deepEqual([null, 'concluido', 'pago', 'andamento', 'pendente', 'cancelado'].map(situacaoLancamento), ['pago', 'pago', 'pago', 'aberto', 'aberto', 'cancelado']);
  assert.equal(CAIXA_VAZIO.entradas, 0);
});

test('o mês recortado de um período maior dá o mesmo resultado do mês lido sozinho (Relatórios = Financeiro)', () => {
  const dados = {
    consultas: [
      { id: 1, status: 'concluido', profissional_id: 7, data_hora: '2026-11-28T13:00:00Z', data_pagamento: '2026-12-10T13:00:00Z', valor_final: 1000, valor_liquido: 970 },
      { id: 2, status: 'concluido', profissional_id: 8, data_hora: '2026-11-05T13:00:00Z', data_pagamento: '2026-11-05T13:00:00Z', valor_final: 300, valor_liquido: 300 },
    ],
    debitos: [{ id: 9, status: 'pago', orcamento_id: 'o', profissional_id: 7, valor: 5000, valor_liquido: 5000, data_pagamento: '2026-12-02T13:00:00Z' }],
    lancamentos: [
      { id: 1, tipo: 'saida', status: 'concluido', valor: 1200, data: '2026-11-30', data_pagamento: '2026-12-03', categoria: 'Aluguel' },
      { id: 2, tipo: 'saida', status: 'andamento', valor: 3000, data: '2026-12-20', categoria: 'Laboratório' },
      { id: 3, tipo: 'entrada', status: 'andamento', valor: 2000, data: '2026-12-20', categoria: 'Kit' },
    ],
  };
  const inteiro = caixa(dados, [NOV[0], DEZ[1]]);
  const dezembro = recortarCaixa(inteiro, ...DEZ);
  assert.deepEqual(dezembro, caixa(dados, DEZ));
  assert.deepEqual([dezembro.entradas, dezembro.saidas, dezembro.resultado], [5970, 1200, 4770]);
  assert.equal(abrirResultado(dezembro).resultado, 4770);
  assert.equal(totalizarCaixa(dezembro.linhas.filter((l) => l.profissionalId === 8)).entradas, 0);
});

test('o tratamento do orçamento é o mesmo procedimento, com ou sem quantidade, acento e prefixo da ficha', () => {
  assert.equal(mesmoProcedimento('Tratamento: Restauração', 'restauracao'), true);
  assert.equal(mesmoProcedimento('Limpeza (2x)', 'Limpeza'), true);
  assert.equal(mesmoProcedimento('Limpeza', 'Limpeza profunda'), false);
  assert.equal(mesmoProcedimento('', ''), false);
});

test('a recusa escrita para a pessoa passa inteira; erro técnico vira a frase da tela', () => {
  assert.equal(fraseDeErro(recusa('Este débito já foi recebido.'), 'padrão'), 'Este débito já foi recebido.');
  assert.equal(fraseDeErro({ code: '23514', message: 'violates check constraint' }, 'padrão'), 'padrão');
});

test('parcelas só valem quando fecham em centavos, com data e nenhuma zerada', () => {
  const tres = dividirEmParcelas(100, 3, '2026-12-10');
  assert.equal(erroDasParcelas(tres, 100), null);
  assert.match(erroDasParcelas(tres, 100.01), /fechar o valor/);
  assert.match(erroDasParcelas(dividirEmParcelas(0.05, 12, '2026-12-10'), 0.05), /pequeno demais/);
  assert.match(erroDasParcelas([{ valor: 50, vencimento: '2026-12-10' }, { valor: 50, vencimento: '' }], 100), /primeiro vencimento/);
  assert.match(erroDasParcelas([{ valor: 100, vencimento: '2026-12-10' }], 100), /pelo menos duas/);
});

test('recebimento de versão antiga guarda o nome da forma em outro campo', () => {
  const consultas = [{ id: 1, status: 'concluido', data_hora: '2026-12-02T13:00:00Z', valor_final: 100, valor_liquido: 97, formas: [{ taxa_nome: 'Crédito 3x', valor: 100, valor_liquido: 97 }] }];
  const c = caixa({ consultas }, DEZ);
  assert.equal(c.linhas[0].forma, 'Crédito 3x');
  assert.deepEqual(porForma(c.linhas), [{ nome: 'Crédito 3x', quantidade: 1, bruto: 100, liquido: 97 }]);
  const semNome = caixa({ consultas: [{ ...consultas[0], formas: [{ valor: 100 }] }] }, DEZ);
  assert.deepEqual(porForma(semNome.linhas), [{ nome: 'Não informada', quantidade: 1, bruto: 100, liquido: 100 }]);
});

test('conta que já foi recebida e desfeita diz quando, quem e por quê', () => {
  const [conta, outra] = montarContasAReceber({
    consultas: [{ id: 1, paciente_id: 'p1', status: 'fiado', data_hora: '2026-12-01T13:00:00Z', valor_final: 100, estornado_em: '2026-12-24T01:00:00Z', estorno_motivo: 'cartão recusado', estornado_por_nome: 'Bia' }],
    debitos: [{ id: 2, paciente_id: 'p1', status: 'pendente', valor: 50, created_at: '2026-12-02T13:00:00Z' }],
  });
  assert.deepEqual(conta.desfeito, { dia: '2026-12-23', motivo: 'cartão recusado', por: 'Bia' });
  assert.equal(outra.desfeito, null);
});

test('o valor só muda em débito lançado à mão e inteiro', () => {
  const conta = (d) => montarContasAReceber({ consultas: [], debitos: [{ id: 1, status: 'pendente', valor: 100, created_at: '2026-12-02T13:00:00Z', ...d }] })[0];
  assert.equal(podeMudarValor(conta({})), true);
  for (const d of [{ orcamento_id: 'o' }, { parcela: 1, parcelas: 3 }, { valor_original: 300 }, { agendamento_id: 9 }, { origem_debito_id: 5 }]) {
    assert.equal(podeMudarValor(conta(d)), false, JSON.stringify(d));
  }
});

test('orçamento aprovado cobre a consulta do mesmo tratamento, e só ela', () => {
  const t = (id, extra) => ({ id, procedimento: 'Canal', status: 'planejado', orcamento_id: 'o1', data: '2026-12-01', ...extra });
  const dados = (tratamentos, extra = {}) => ({ tratamentos, comDebito: new Set(), aprovados: new Map([['o1', '2026-12-01T13:00:00Z']]), doCatalogo: new Set(), atendidos: new Set(), ...extra });
  const canal = { procedimento: 'Tratamento: canal' };
  assert.deepEqual(acharCobertura(dados([t('t1')]), canal), { tratamentoId: 't1', orcamentoId: 'o1', procedimento: 'Canal', aprovadoEm: '2026-12-01T13:00:00Z', jaAtendida: false, deOutraUnidade: false });
  // Orçamento que não está aprovado, outro procedimento e tratamento sem cobrança não cobrem nada.
  assert.equal(acharCobertura(dados([t('t1', { orcamento_id: 'o2' })]), canal), null);
  assert.equal(acharCobertura(dados([t('t1')]), { procedimento: 'Limpeza' }), null);
  assert.equal(acharCobertura(dados([t('t1', { orcamento_id: null })]), canal), null);
  // Tratamento avulso com débito lançado: a cobrança é o débito.
  assert.equal(acharCobertura(dados([t('t1', { orcamento_id: null })], { comDebito: new Set(['t1']) }), canal).orcamentoId, null);
  // Com o vínculo gravado na consulta vale ele, e nenhum parecido.
  assert.equal(acharCobertura(dados([t('t1')]), { ...canal, tratamentoId: 't9' }), null);
  // O item do catálogo acha mesmo com outro nome.
  assert.equal(acharCobertura(dados([t('t1'), t('t2', { procedimento: 'Endodontia' })], { doCatalogo: new Set(['t2']) }), canal).tratamentoId, 't2');
  // O que ainda não terminou vem antes do concluído; entre dois iguais, o mais novo.
  assert.equal(acharCobertura(dados([t('velho', { status: 'concluido', data: '2026-12-20' }), t('t1'), t('t2', { data: '2026-12-10' })]), canal).tratamentoId, 't2');
  assert.equal(acharCobertura(dados([t('velho', { status: 'concluido' })]), canal).tratamentoId, 'velho');
});

test('procedimento do orçamento que já teve consulta atendida é dito a quem marca outro igual', () => {
  const t = (id, extra) => ({ id, procedimento: 'Limpeza', status: 'planejado', orcamento_id: 'o1', data: '2026-01-10', ...extra });
  const dados = (tratamentos, atendidos) => ({ tratamentos, comDebito: new Set(), aprovados: new Map([['o1', null], ['o2', null]]), doCatalogo: new Set(), atendidos: new Set(atendidos) });
  const limpeza = { procedimento: 'Limpeza' };
  assert.equal(acharCobertura(dados([t('t1')], []), limpeza).jaAtendida, false);
  // A limpeza do ano seguinte: o tratamento continua "planejado", porque concluir a consulta não muda a situação dele.
  assert.equal(acharCobertura(dados([t('t1')], ['t1']), limpeza).jaAtendida, true);
  assert.equal(acharCobertura(dados([t('t1', { status: 'andamento' })], ['t1']), limpeza).jaAtendida, true);
  // Quem marca a partir do próprio tratamento já disse que é outra sessão dele.
  assert.equal(acharCobertura(dados([t('t1')], ['t1']), { ...limpeza, tratamentoId: 't1' }).jaAtendida, false);
  // Com um orçamento novo do mesmo procedimento, vale o que ainda não foi atendido, mesmo que o outro seja mais novo.
  const dois = acharCobertura(dados([t('feito', { data: '2026-12-20' }), t('novo', { orcamento_id: 'o2' })], ['feito']), limpeza);
  assert.deepEqual([dois.tratamentoId, dois.jaAtendida], ['novo', false]);
});

test('orçamento de uma unidade em que a pessoa não entra: a tela avisa, e quem marca decide', () => {
  const t = (id, extra) => ({ id, procedimento: 'Limpeza', status: 'planejado', orcamento_id: 'de-la', data: '2026-01-10', ...extra });
  const dados = (tratamentos) => ({ tratamentos, comDebito: new Set(), aprovados: new Map([['de-la', null], ['daqui', null]]), doCatalogo: new Set(), atendidos: new Set(), deFora: new Set(['de-la']) });
  assert.equal(acharCobertura(dados([t('t1')]), { procedimento: 'Limpeza' }).deOutraUnidade, true);
  // A partir do próprio tratamento não há dúvida; e, tendo um orçamento daqui, vale o daqui.
  assert.equal(acharCobertura(dados([t('t1')]), { procedimento: 'Limpeza', tratamentoId: 't1' }).deOutraUnidade, false);
  const daqui = acharCobertura(dados([t('t1', { data: '2026-12-20' }), t('t2', { orcamento_id: 'daqui' })]), { procedimento: 'Limpeza' });
  assert.deepEqual([daqui.tratamentoId, daqui.deOutraUnidade], ['t2', false]);
});

test('conta de paciente que mudou de unidade não fica sem nome para quem só vê a antiga', () => {
  const pago = { id: 1, clinica_id: 64, status: 'pago', valor: 80, descricao: 'Limpeza', data_pagamento: '2026-12-10T12:00:00Z' };
  const { linhas } = montarCaixa({ consultas: [], lancamentos: [], debitos: [{ ...pago, paciente_id: 'p1', pacientes: null }, { ...pago, id: 2, paciente_id: 'p2', pacientes: { nome: 'Ana' } }] }, '2026-12-01', '2026-12-31');
  assert.deepEqual(linhas.map((l) => l.descricao).sort(), ['Ana - Limpeza', 'Paciente de outra unidade - Limpeza']);
});

test('conta de outra unidade diz em que caixa o dinheiro entra', () => {
  const unidades = [{ id: '64', nome: 'Matriz' }, { id: 65, nome: 'Centro' }];
  const da = (clinicaId, ...aqui) => avisoDeOutraUnidade({ clinicaId }, aqui, unidades);
  assert.equal(da(65, 65, 65), '');
  assert.equal(da(65, 65, null), '');
  assert.equal(da(65, null, null), '');
  assert.equal(da(64, 65, 65), 'Conta da unidade Matriz: o valor entra no caixa de lá.');
  // O paciente é desta unidade, mas quem está recebendo está em outra.
  assert.equal(da(64, 64, 65), 'Conta da unidade Matriz: o valor entra no caixa de lá.');
  assert.equal(da(99, 65, 65), 'Conta de outra unidade: o valor entra no caixa de lá.');
});

test('a tela e o banco explicam do mesmo jeito a consulta que tem o valor em Débitos', () => {
  const migration = fs.readFileSync(new URL('../supabase/migrations/20261225_dinheiro.sql', import.meta.url), 'utf8');
  const doBanco = [...migration.matchAll(/RAISE EXCEPTION '(O valor desta consulta está em Débitos[^']*)'/g)].map((m) => m[1]);
  assert.ok(doBanco.length > 0);
  for (const frase of doBanco) assert.equal(frase, VALOR_EM_DEBITOS);
});

test('ao desfazer a aprovação, a tela diz quais consultas ficaram sem preço', () => {
  const zero = { debitosCancelados: 0, valorCancelado: 0, tratamentosCancelados: 0, tratamentosMantidos: 0, consultasMarcadas: 0, consultas: [], valorPago: 0 };
  assert.equal(resumoDaAprovacaoDesfeita(zero), 'Aprovação desfeita.');
  const duas = resumoDaAprovacaoDesfeita({ ...zero, valorCancelado: 500, tratamentosCancelados: 1, consultasMarcadas: 3, consultas: [{ id: 1, data_hora: '2026-12-28T13:00:00Z' }, { id: 2, data_hora: '2026-12-29T14:30:00Z' }], valorPago: 100 });
  assert.match(duas, /R\$\s?500,00 saíram de A receber/);
  assert.match(duas, /Estas consultas contavam com o orçamento e ficaram sem preço\. Abra cada uma na Agenda e ponha o valor:\n28\/12\/2026 às \d{2}:\d{2}\n29\/12\/2026 às \d{2}:\d{2}\nmais 1 consulta em outra unidade/);
  const muitas = Array.from({ length: 13 }, (_, i) => ({ id: i, data_hora: `2026-12-${10 + i}T13:00:00Z` }));
  assert.match(resumoDaAprovacaoDesfeita({ ...zero, consultasMarcadas: 13, consultas: muitas }), /\ne mais 3$/);
});

test('em "Todas as clínicas" a que não tem meta não ajuda a bater a meta das outras', () => {
  const orc = (clinica_id, valor_total) => ({ clinica_id, valor_total, profissional_id: null, aprovado_em: '2026-12-10T13:00:00Z', status: 'aprovado' });
  const meta = (clinica_id, valor) => ({ id: String(clinica_id), clinica_id, mes: '2026-12-01', profissional_id: null, valor });
  const resumo = (metas) => resumirMeta({ clinicaIds: [1, 2], mes: '2026-12', hoje: '2026-12-15', metas, orcamentos: [orc(1, 300), orc(2, 5000)] });
  const parcial = resumo([meta(1, 1000)]);
  assert.deepEqual([parcial.aprovado, parcial.aprovadoNaMeta, parcial.falta, parcial.soAlgumas], [5300, 300, 700, 1]);
  const todas = resumo([meta(1, 1000), meta(2, 9000)]);
  assert.deepEqual([todas.aprovado, todas.aprovadoNaMeta, todas.falta, todas.soAlgumas], [5300, 5300, 4700, null]);
  assert.deepEqual([resumo([]).metaTotal, resumo([]).falta, resumo([]).soAlgumas], [null, null, null]);
});

test('débito: tocar de novo depois de uma resposta perdida acha o que já entrou', async (t) => {
  const linhas = [];
  let perder = 1;
  // O id é do banco, e a resposta da primeira gravação não chega.
  t.mock.method(globalThis, 'fetch', async (alvo, opcoes = {}) => {
    const url = new URL(String(alvo?.url || alvo), 'http://localhost');
    if (!url.pathname.startsWith('/rest/')) throw new TypeError('Failed to fetch');
    if (opcoes.method === 'POST') {
      const linha = { id: linhas.length + 1, created_at: new Date().toISOString(), ...JSON.parse(opcoes.body) };
      linhas.push(linha);
      if (perder > 0) { perder -= 1; throw new TypeError('Failed to fetch'); }
      return Response.json(linha);
    }
    return Response.json(linhas.filter((l) => [...url.searchParams].every(([k, v]) => !/^(eq|is)\./.test(v) || String(l[k] ?? null) === v.slice(3))));
  });
  const placa = { pacienteId: 'p1', clinicaId: 1, descricao: 'Placa', valor: 700, vencimento: null };
  await assert.rejects(criarDebito(placa), { message: /Failed to fetch/ });
  assert.equal(await criarDebito(placa), 1);
  assert.equal(linhas.length, 1, 'o paciente deve uma vez só');
  // O mesmo débito lançado de propósito outra vez é outro, sempre.
  assert.equal(await criarDebito(placa), 2);
  // Outro valor depois de uma resposta perdida também é outro débito.
  perder = 1;
  await assert.rejects(criarDebito({ ...placa, valor: 300 }));
  assert.equal(await criarDebito({ ...placa, valor: 350 }), 4);
});

test('o pedido que nem chegou ao banco não se dá por gravado na linha de outra pessoa', async (t) => {
  const created_at = new Date().toISOString();
  const linhas = {
    // A parte paga de outro débito do mesmo paciente, e a despesa igual que outra pessoa lançou no computador dela.
    paciente_debitos: [{ id: 1, created_at, paciente_id: 'p1', clinica_id: 1, descricao: 'Canal', valor: 300, status: 'pago', origem_debito_id: 9, vencimento: null, tratamento_id: null }],
    despesas: [{ id: 1, created_at, clinica_id: 1, user_id: 'outra', tipo: 'saida', categoria: 'Geral', descricao: 'Motoboy', valor: 20, data: '2026-12-24', status: 'concluido' }],
  };
  let cair = false;
  t.mock.method(globalThis, 'fetch', async (alvo, opcoes = {}) => {
    const url = new URL(String(alvo?.url || alvo), 'http://localhost');
    if (!url.pathname.startsWith('/rest/') || (cair && opcoes.method === 'POST')) throw new TypeError('Failed to fetch');
    const lista = linhas[url.pathname.split('/').pop()];
    if (opcoes.method === 'POST') {
      lista.push({ id: lista.length + 1, created_at: new Date().toISOString(), ...JSON.parse(opcoes.body) });
      return Response.json(lista.at(-1));
    }
    return Response.json(lista.filter((l) => [...url.searchParams].every(([k, v]) => !/^(eq|is)\./.test(v) || String(l[k] ?? null) === v.slice(3))));
  });
  for (const lancar of [
    () => criarDebito({ pacienteId: 'p1', clinicaId: 1, descricao: 'Canal', valor: 300, vencimento: null }),
    () => criarLancamento(1, { tipo: 'saida', descricao: 'Motoboy', valor: 20, categoria: 'Geral', pacienteId: null, forma: null, taxa: null, pagoEm: '2026-12-24', vencimento: '2026-12-24' }),
  ]) {
    cair = true;
    await assert.rejects(lancar(), { message: /Failed to fetch/ });
    cair = false;
    await lancar();
  }
  assert.deepEqual([linhas.paciente_debitos.length, linhas.despesas.length], [2, 2]);
});

test('a data na tela é a do dia em Brasília, e a data pura não anda', () => {
  assert.equal(formatarDia('2026-12-23T01:00:00+00:00'), '22/12/2026');
  assert.equal(formatarDia('2026-12-23T01:00:00.123Z'), '22/12/2026');
  assert.equal(formatarDia('2026-12-23'), '23/12/2026');
  assert.equal(formatarDia('2026-12-23T00:00:00'), '23/12/2026');
  assert.deepEqual([formatarDia(null), formatarDia('')], ['—', '—']);
});
