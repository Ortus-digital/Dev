// Regras puras da agenda, da busca e da lista de Pacientes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { anotarToque, canalTocado, lerTocados } from '@/components/agenda/lembretesTocados';
import { horaForaDoFuso } from '@/components/agenda/relogioDaClinica';
import { lugarDaEtapaNova } from '@/components/proteses/etapas';
import { formatarDataDigitada, lerData, dataPorExtenso, formatarHoraDigitada, lerHora } from '@/lib/dataDigitada';
import { filtrarPacientes, resumirPaciente } from '@/lib/filtroPacientes';
import { colunasQueMudaram, linhaDaConsulta } from '@/lib/linhaConsulta';
import { mascaraNumero } from '@/lib/mascaras';
import { criarFila, mesmoValor, soOQueMudou } from '@/lib/mudancas';
import { validarPaciente } from '@/lib/pacienteValidation';
import { planoNaUnidade, procedimentosDoPaciente, valorNaAgenda } from '@/lib/precoTratamento';
import { avaliarHorario, picoSimultaneo, precisaConferir, ocupaHorario, duracaoValida, textoDuracao } from '@/lib/regrasHorario';
import { pacienteCombina, digitosDaBusca, semAcento, padraoContem, palavrasDaBusca } from '@/lib/textoBusca';

// ---- dataDigitada
{
const HOJE = '2026-12-23';
/** Digita letra por letra no fim do campo, como a pessoa faz. */
const digitar = (texto, f = formatarDataDigitada) => [...texto].reduce((campo, c) => f(campo + c, campo), '');
const lida = (texto, o = {}) => lerData(texto, { hoje: HOJE, ...o }).iso;

test('digitar só números põe as barras', () => {
  assert.equal(digitar('25122026'), '25/12/2026');
  assert.equal(digitar('01022026'), '01/02/2026');
  assert.equal(digitar('251226'), '25/12/26');
});
test('digitar com barra e sem zero à esquerda', () => {
  assert.equal(digitar('5/3/2026'), '05/03/2026');
  assert.equal(digitar('1/2/2026'), '1/02/2026');
  assert.equal(lida(digitar('1/2/2026')), '2026-02-01');
  assert.equal(lida(digitar('1/1/2026')), '2026-01-01');
  assert.equal(digitar('531985'), '05/03/1985');
});
test('ano com dois números', () => {
  assert.equal(lida('25/12/26'), '2026-12-25');
  assert.equal(lida('15/03/85'), '1985-03-15');
  assert.equal(lida('01/01/46'), '2046-01-01');
  assert.equal(lida('01/01/47'), '1947-01-01');
  assert.equal(lida('15/03/30', { passado: true }), '1930-03-15');
  assert.equal(lida('24/12/26', { passado: true }), '1926-12-24');
  assert.equal(lida('23/12/26', { passado: true }), '2026-12-23');
});
test('data impossível ou incompleta não vira outra data', () => {
  for (const t of ['31/02/2026', '29/02/2026', '32/01/2026', '10/13/2026', '00/10/2026', '25/12/0026', '25/12/2206', '25/12/1026']) {
    const r = lerData(t, { hoje: HOJE });
    assert.equal(r.iso, null, t); assert.match(r.erro, /não existe/, t);
  }
  for (const t of ['25', '25/12', '25/12/2', '25/12/202', '/12/2026', '25//2026']) {
    const r = lerData(t, { hoje: HOJE });
    assert.equal(r.iso, null, t); assert.ok(r.erro, t);
  }
  assert.equal(lida('29/02/2028'), '2028-02-29');
  assert.match(lerData('24/12/2026', { hoje: HOJE, passado: true }).erro, /depois de hoje/);
});
test('campo vazio é vazio, sem erro', () => {
  assert.deepEqual(lerData('', { hoje: HOJE }), { iso: '', erro: null });
  assert.deepEqual(lerData('   ', { hoje: HOJE }), { iso: '', erro: null });
});
test('corrigir no meio não embaralha', () => {
  assert.equal(formatarDataDigitada('1/12/2026', '17/12/2026'), '1/12/2026');
  assert.equal(formatarDataDigitada('18/12/2026', '1/12/2026'), '18/12/2026');
  assert.equal(formatarDataDigitada('17/1/2026', '17/12/2026'), '17/1/2026');
  assert.equal(formatarDataDigitada('1712/2026', '17/12/2026'), '1712/2026');
  assert.equal(lida('1712/2026'), '2026-12-17');
  assert.equal(formatarDataDigitada('25/', '25/1'), '25/');
  assert.equal(formatarDataDigitada('25', '25/'), '25');
  assert.equal(formatarDataDigitada('', '2'), '');
  assert.equal(formatarDataDigitada('2', '17/12/2026'), '2');
});
test('colar em vários formatos', () => {
  for (const t of ['25/12/2026', '25-12-2026', '25.12.2026', '25 12 2026', '2026-12-25', '2026-12-25T10:00:00Z', '25122026', '25/12/2026 14:30', 'Nascimento: 25/12/2026']) {
    assert.equal(lida(formatarDataDigitada(t, '')), '2026-12-25', t);
    assert.equal(lida(formatarDataDigitada(t, '17/12/2025')), t.length < 10 ? lida(formatarDataDigitada(t, '17/12/2025')) : '2026-12-25', t);
  }
  assert.equal(lida(formatarDataDigitada('25122026', '17/12/2025')), '2026-12-25', 'colar por cima de uma data maior');
});
test('escrever a data do banco', () => {
  assert.equal(dataPorExtenso('2026-12-17'), '17/12/2026');
  assert.equal(dataPorExtenso('2026-12-17T03:00:00Z'), '17/12/2026');
  assert.equal(dataPorExtenso(''), ''); assert.equal(dataPorExtenso(null), ''); assert.equal(dataPorExtenso('x'), '');
});
test('hora', () => {
  assert.equal(digitar('1430', formatarHoraDigitada), '14:30');
  assert.equal(digitar('930', formatarHoraDigitada), '09:30');
  assert.equal(digitar('9:05', formatarHoraDigitada), '09:05');
  assert.equal(digitar('14h30', formatarHoraDigitada), '14:30');
  assert.equal(formatarHoraDigitada('14:3', '14:30'), '14:3');
  const h = (t) => lerHora(t).hora;
  assert.equal(h('14:30'), '14:30'); assert.equal(h('1430'), '14:30'); assert.equal(h('930'), '09:30'); assert.equal(h('9'), '09:00');
  assert.equal(h('14'), '14:00'); assert.equal(h('14:3'), '14:30'); assert.equal(h('14:7'), '14:07'); assert.equal(h('09:'), '09:00');
  assert.equal(h('14:30:00'), '14:30'); assert.equal(h(''), '');
  for (const t of ['25:00', '14:75', '2460', '99999', ':30']) assert.equal(h(t), null, t);
});
}

// ---- horario
{
const DIA = '2026-12-21'; // segunda
const ms = (h, d = DIA) => new Date(`${d}T${h}:00`).getTime();
const c = (de, ate, x = {}) => ({ inicio: ms(de), fim: ms(ate), ...x });
const EXPEDIENTE = { inicio: '08:00', fim: '18:00', intervalo: 30, limiteSimultaneo: 1, observacoes: '', dias: { seg: true, ter: true, qua: true, qui: true, sex: true, sab: false, dom: false } };
const base = { data: DIA, hora: '09:00', duracao: 60, profissional: 'Ana', horario: EXPEDIENTE, consultas: [], google: [] };

test('horário livre não avisa', () => {
  assert.equal(avaliarHorario(base), null);
  assert.equal(avaliarHorario({ ...base, consultas: [c('08:00', '09:00'), c('10:00', '11:00')] }), null, 'encostar não é ocupar');
});
test('consulta de uma hora ocupa a hora inteira', () => {
  const a = avaliarHorario({ ...base, hora: '09:30', duracao: 30, consultas: [c('09:00', '10:00', { paciente: 'Maria' })] });
  assert.deepEqual(a.motivos, ['ocupado']); assert.equal(a.titulo, 'Horário ocupado');
  assert.match(a.mensagem, /09:00 às 10:00 \(Maria\)/);
});
test('consulta que começa depois e termina por cima', () => {
  assert.ok(avaliarHorario({ ...base, duracao: 120, consultas: [c('10:30', '11:00')] }));
  assert.equal(avaliarHorario({ ...base, duracao: 90, consultas: [c('10:30', '11:00')] }), null);
});
test('sem expediente salvo ainda confere, com limite de uma por vez', () => {
  assert.deepEqual(avaliarHorario({ ...base, horario: null, consultas: [c('09:00', '10:00')] }).motivos, ['ocupado']);
  assert.equal(avaliarHorario({ ...base, horario: null, hora: '22:00' }), null, 'sem expediente não há "fora do expediente"');
});
test('outra unidade aparece na frase', () => {
  assert.match(avaliarHorario({ ...base, consultas: [c('09:00', '10:00', { paciente: 'Rui', clinica: 'Centro' })] }).mensagem, /\(Rui, Centro\)/);
});
test('limite de duas ao mesmo tempo', () => {
  const dois = { ...EXPEDIENTE, limiteSimultaneo: 2 };
  assert.equal(avaliarHorario({ ...base, horario: dois, consultas: [c('09:00', '10:00')] }), null);
  assert.ok(avaliarHorario({ ...base, horario: dois, consultas: [c('09:00', '10:00'), c('09:30', '10:30')] }));
  assert.equal(avaliarHorario({ ...base, horario: dois, consultas: [c('09:00', '09:30'), c('09:30', '10:00')] }), null, 'em sequência nunca estão juntas');
  assert.equal(picoSimultaneo(c('09:00', '10:00'), [c('09:00', '09:30'), c('09:30', '10:00')]), 1);
  assert.equal(picoSimultaneo(c('09:00', '10:00'), []), 0);
});
test('compromisso do Google', () => {
  const a = avaliarHorario({ ...base, google: [c('09:30', '12:00')] });
  assert.deepEqual(a.motivos, ['google']); assert.match(a.mensagem, /Google Agenda das 09:30 às 12:00/);
});
test('expediente', () => {
  const fora = (p) => avaliarHorario({ ...base, ...p });
  assert.deepEqual(fora({ hora: '07:00' }).motivos, ['expediente']);
  assert.equal(fora({ hora: '07:00' }).titulo, 'Fora do expediente');
  assert.match(fora({ hora: '17:30' }).mensagem, /fim do expediente/);
  assert.equal(fora({ hora: '17:00' }), null);
  assert.match(fora({ data: '2026-12-20' }).mensagem, /não atende aos domingos/);
  assert.match(fora({ data: '2026-12-26' }).mensagem, /não atende aos sábados/);
});
test('minuto quebrado é aceito', () => assert.equal(avaliarHorario({ ...base, hora: '09:10', duracao: 20 }), null));
test('ocupado e fora do expediente saem juntos', () => {
  const a = avaliarHorario({ ...base, hora: '17:30', consultas: [c('17:00', '18:00')] });
  assert.deepEqual(a.motivos, ['ocupado', 'expediente']); assert.equal(a.mensagem.split('\n').length, 2); assert.equal(a.titulo, 'Horário ocupado');
});
test('quando conferir', () => {
  const antes = { data_hora: '2026-12-21T12:00:00+00:00', duracao_minutos: null, profissional_id: 7, status: 'agendado' };
  const igual = { data_hora: '2026-12-21T12:00:00.000Z', duracao_minutos: 60, profissional_id: '7', status: 'agendado' };
  assert.equal(precisaConferir(antes, igual), false, 'nada mudou');
  for (const status of ['cancelado', 'faltou', 'concluido', 'fiado']) assert.equal(precisaConferir(antes, { ...igual, status, data_hora: '2026-12-22T12:00:00Z' }), false, status);
  assert.equal(precisaConferir(antes, { ...igual, data_hora: '2026-12-21T12:30:00Z' }), true);
  assert.equal(precisaConferir(antes, { ...igual, duracao_minutos: 90 }), true);
  assert.equal(precisaConferir({ ...antes, duracao_minutos: 60 }, { ...igual, duracao_minutos: 30 }), false, 'encurtar libera, não ocupa');
  assert.equal(precisaConferir({ ...antes, status: 'concluido' }, igual), false, 'reabrir no mesmo lugar: já ocupava');
  assert.equal(ocupaHorario({ status: 'falta' }), false);
  assert.equal(precisaConferir(antes, { ...igual, profissional_id: 8 }), true);
  assert.equal(precisaConferir(antes, { ...igual, profissional_id: null }), false);
  assert.equal(precisaConferir({ ...antes, status: 'cancelado' }, igual), true, 'voltou a valer');
  assert.equal(precisaConferir({ ...antes, status: 'concluido' }, igual), false, 'reabrir não é remarcar');
  assert.equal(precisaConferir(null, igual), true); assert.equal(precisaConferir(null, { ...igual, profissional_id: '' }), false);
});
test('quem ocupa e duração', () => {
  assert.equal(ocupaHorario({ status: 'agendado' }), true); assert.equal(ocupaHorario({ status: null }), true); assert.equal(ocupaHorario({ status: 'fiado' }), true);
  assert.equal(ocupaHorario({ status: 'cancelado' }), false); assert.equal(ocupaHorario({ status: 'faltou' }), false);
  assert.equal(ocupaHorario({ status: 'fiado', tipo_registro: 'debito_manual' }), false); assert.equal(ocupaHorario({ status: 'fiado', observacoes: 'Débito manual' }), false);
  assert.equal(duracaoValida(null), 60); assert.equal(duracaoValida(0), 60); assert.equal(duracaoValida('45'), 45); assert.equal(duracaoValida(5000), 720);
  assert.equal(textoDuracao(45), '45 min'); assert.equal(textoDuracao(60), '1 h'); assert.equal(textoDuracao(90), '1 h 30'); assert.equal(textoDuracao(120), '2 h');
});
}

// ---- textoBusca
{
const lista = [
  { nome: 'Maria Aparecida da Silva', telefone: '(11)9 8888-7777', cpf: '123.456.789.09' },
  { nome: 'João Vítor Mendes', telefone: null, cpf: null },
  { nome: 'Érica Conceição', telefone: '+55 11 97777-6666', cpf: '98765432100' },
];
const acha = (t) => lista.filter((p) => pacienteCombina(p, t)).map((p) => p.nome.split(' ')[0]);
test('nome filtra de verdade', () => {
  assert.deepEqual(acha('maria'), ['Maria']); assert.deepEqual(acha('zzzz'), []); assert.deepEqual(acha('MARIA silva'), ['Maria']); assert.deepEqual(acha('silva maria'), ['Maria']);
});
test('sem olhar acento', () => { assert.deepEqual(acha('joao'), ['João']); assert.deepEqual(acha('erica conceicao'), ['Érica']); assert.deepEqual(acha('vítor'), ['João']); });
test('telefone e CPF pelos dígitos', () => {
  assert.deepEqual(acha('8888-7777'), ['Maria']); assert.deepEqual(acha('(11) 98888'), ['Maria']); assert.deepEqual(acha('12345678909'), ['Maria']); assert.deepEqual(acha('+55 11 97777'), ['Érica']); assert.deepEqual(acha('987.654.321-00'), ['Érica']);
  assert.equal(digitosDaBusca('5511988887777'), '11988887777'); assert.equal(digitosDaBusca('55'), '55'); assert.equal(digitosDaBusca('maria 2'), '');
});
test('campo vazio devolve todo mundo e curinga não vira busca aberta', () => {
  assert.equal(acha('').length, 3); assert.equal(padraoContem('100%'), '%100_%'); assert.deepEqual(palavrasDaBusca('  a   b '), ['a', 'b']); assert.equal(semAcento('ÇÃÕÉÍÚü'), 'caoeiuu');
});
}

// ---- filtroPacientes
{
const AGORA = new Date('2026-12-23T12:00:00Z').getTime(); const dia = (n) => new Date(AGORA + n * 86400000).toISOString();
const linha = (id, nome, consultas = [], trat = [], deb = false, x = {}) => ({ id, nome, telefone: null, email: null, cpf: null, foto_url: null, clinica_id: 1, plano_id: null, clinica_nome: 'A', plano_rotulo: 'Particular', ...resumirPaciente(consultas, trat, deb, AGORA), ...x });
const L = [linha('1', 'Élida', [{ data_hora: dia(3), status: 'agendado' }]), linha('2', 'bruno', [{ data_hora: dia(-10), status: 'fiado' }]), linha('3', 'Ana', [{ data_hora: dia(5), status: 'cancelado' }, { data_hora: dia(-90), status: 'concluido' }], [{ procedimento: 'Restauração', status: 'planejado' }]), linha('4', 'Zeca', [], [], true, { clinica_id: 2 }), linha('5', 'Caio', [{ data_hora: dia(-1), status: 'concluido', tipo_registro: 'debito_manual' }])];
const F = { termo: '', clinica: 'todas', situacao: 'todos', comDebito: false, semConsultaDias: null, procedimento: '', ordem: { campo: 'nome', dir: 'asc' } }; const q = (f = {}) => filtrarPacientes(L, { ...F, ...f }, AGORA).map((p) => p.nome);
test('ordem sem olhar acento nem maiúscula', () => { assert.deepEqual(q(), ['Ana', 'bruno', 'Caio', 'Élida', 'Zeca']); assert.deepEqual(q({ ordem: { campo: 'nome', dir: 'desc' } }), ['Zeca', 'Élida', 'Caio', 'bruno', 'Ana']); });
test('busca por nome filtra', () => { assert.deepEqual(q({ termo: 'elida' }), ['Élida']); assert.deepEqual(q({ termo: 'xyz' }), []); });
test('situação: cancelada no futuro não é agendado; débito manual não é consulta', () => { assert.deepEqual(q({ situacao: 'agendado' }), ['Élida']); assert.deepEqual(q({ situacao: 'novo' }), ['Caio', 'Zeca']); assert.deepEqual(q({ situacao: 'ativo' }), ['Ana', 'bruno']); });
test('com débito junta fiado e conta em aberto', () => { assert.deepEqual(q({ comDebito: true }), ['bruno', 'Zeca']); });
test('sem consulta: quem foi atendido e ficou devendo foi atendido', () => { assert.deepEqual(q({ semConsultaDias: 30 }), ['Ana', 'Caio', 'Élida', 'Zeca']); });
test('clínica e procedimento pendente', () => { assert.deepEqual(q({ clinica: '2' }), ['Zeca']); assert.deepEqual(q({ procedimento: 'restauracao' }), ['Ana']); });
}

// ---- o que a edição grava
{
const instante = (hora) => new Date(`2027-02-01T${hora}:00`).toISOString();
/** A consulta como o banco devolve: ids em número, hora com outro formato, dinheiro às vezes em texto. */
const gravada = {
  id: 50, clinica_id: 1, paciente_id: 'p2', profissional_id: 7, data_hora: instante('09:00').replace('.000Z', '+00:00'), duracao_minutos: 60, procedimento: 'Limpeza',
  tratamento_base_id: null, tratamento_id: null, orcamento_id: null, cor: 'blue', valor: '90.00', desconto: 0, valor_final: '90.00', observacoes: null, status: 'agendado', encaixe: false,
};
const noPopup = { id: 50, clinica_id: '1', paciente_id: 'p2', profissional_id: '7', data: '2027-02-01', hora: '09:00', duracao: 60, procedimento: 'Limpeza', tratamento_base_id: null, valor: 90, desconto: 0, observacoes: '', cor: 'blue', status: 'agendado', tratamento_id: null, orcamento_id: null };
const mudou = (parte = {}, antes = {}, encaixe = false) => { const a = { ...gravada, ...antes }; return colunasQueMudaram(linhaDaConsulta({ ...noPopup, ...parte }, encaixe, a), a); };

test('abrir e salvar sem mexer não grava coluna nenhuma', () => assert.deepEqual(mudou(), {}));
test('remarcar manda só a hora: o que outra pessoa mudou fica', () => assert.deepEqual(mudou({ hora: '10:30' }), { data_hora: instante('10:30') }));
test('trocar o profissional para ninguém', () => assert.deepEqual(mudou({ profissional_id: null }), { profissional_id: null }));
test('mexer no dinheiro manda as três colunas juntas', () => {
  assert.deepEqual(mudou({ valor: 100 }), { valor: 100, desconto: 0, valor_final: 100 });
  assert.deepEqual(mudou({ desconto: 10.005 }), { valor: 90, desconto: 10.01, valor_final: 79.99 });
});
test('valor final antigo que não bate não é reescrito por quem só remarcou', () => {
  assert.deepEqual(mudou({ hora: '10:00' }, { valor_final: null }), { data_hora: instante('10:00') });
  assert.deepEqual(mudou({}, { valor: '89.999999' }), {});
});
test('procedimento e item do catálogo vão juntos; tratamento e orçamento também', () => {
  assert.deepEqual(mudou({ procedimento: 'Canal', tratamento_base_id: 2 }), { procedimento: 'Canal', tratamento_base_id: 2 });
  assert.deepEqual(mudou({ valor: 0, tratamento_id: 't-1', orcamento_id: 'o-1' }), { valor: 0, desconto: 0, valor_final: 0, tratamento_id: 't-1', orcamento_id: 'o-1' });
});
test('coluna nova só vai quando diz algo, para o banco que ainda não a tem', () => {
  const comum = linhaDaConsulta(noPopup, false, null);
  for (const coluna of ['encaixe', 'tratamento_id', 'orcamento_id']) assert.equal(coluna in comum, false, coluna);
  assert.equal(linhaDaConsulta(noPopup, true, null).encaixe, true);
  assert.deepEqual(mudou({}, { encaixe: true }), { encaixe: false });
});
test('desfazer o recebimento vai junto com a situação', () => {
  const extra = { data_pagamento: null, estornado_em: '2027-01-01T00:00:00.000Z', estorno_motivo: 'Mudou' };
  const m = mudou({ extra }, { status: 'concluido', data_pagamento: '2026-12-20' });
  assert.deepEqual(Object.keys(m).sort(), ['data_pagamento', 'estornado_em', 'estorno_motivo', 'status']);
});

test('vazio, nulo e ausente são a mesma coisa; número e texto também', () => {
  assert.equal(mesmoValor('', null), true); assert.equal(mesmoValor(undefined, ''), true); assert.equal(mesmoValor(7, '7'), true);
  assert.equal(mesmoValor(0, null), false); assert.equal(mesmoValor(false, null), false); assert.equal(mesmoValor('a', 'b'), false);
});
test('lista e objeto comparam pelo conteúdo, sem olhar a ordem das chaves', () => {
  assert.equal(mesmoValor([{ tarefa: 'Prova', feito: true }], [{ feito: true, tarefa: 'Prova' }]), true);
  assert.equal(mesmoValor([{ tarefa: 'Prova', feito: true }], [{ feito: false, tarefa: 'Prova' }]), false);
  assert.equal(mesmoValor(['a', 'b'], ['b', 'a']), false);
  assert.deepEqual(soOQueMudou({ titulo: 'Novo', responsavel_id: null, status: 'a_fazer' }, { titulo: 'Velho', status: 'a_fazer' }), { titulo: 'Novo' });
});
test('fila: a segunda gravação espera a primeira, e uma que falha não trava as outras', async () => {
  const naFila = criarFila(); const ordem = [];
  const demora = (nome, ms, falha) => () => new Promise((ok, erro) => setTimeout(() => { ordem.push(nome); (falha ? erro : ok)(nome); }, ms));
  const a = naFila(demora('a', 20)); const b = naFila(demora('b', 1, true)).catch(() => 'falhou'); const c = naFila(demora('c', 1));
  assert.deepEqual(await Promise.all([a, b, c]), ['a', 'falhou', 'c']);
  assert.deepEqual(ordem, ['a', 'b', 'c']);
});
}

// ---- preço na agenda
{
const canal = { id: 2, valor_sugerido: 1200 }; const limpeza = { id: '3', valor_sugerido: '180.00' }; const avaliacao = { id: 1, valor_sugerido: null };
const convenio = { id: 'pl1', tipo: 'convenio' }; const particular = { id: 'pl0', tipo: 'particular' };
const linhas = [{ plano_id: 'pl1', tratamento_id: 3, valor: 90, ativo: true }, { plano_id: 'pl1', tratamento_id: 2, valor: 800, ativo: false }, { plano_id: 'pl2', tratamento_id: 2, valor: 1, ativo: true }];

test('convênio cobra a tabela dele; o que ele não cobre sai pelo particular', () => {
  assert.equal(valorNaAgenda(limpeza, convenio, linhas), '90');
  assert.equal(valorNaAgenda(canal, convenio, linhas), '1200');
  assert.equal(valorNaAgenda(limpeza, particular, linhas), '180.00');
  assert.equal(valorNaAgenda(limpeza, null, linhas), '180.00');
  assert.equal(valorNaAgenda(avaliacao, null, linhas), null);
  assert.equal(valorNaAgenda(null, convenio, linhas), null);
});
test('paciente cadastrado em outra unidade: vale o convênio de mesmo nome da que atende', () => {
  const daqui = [{ id: 'p', nome: 'Particular', tipo: 'particular', ativo: true }, { id: 'velho', nome: 'Amil', tipo: 'convenio', ativo: false }, { id: 'amil', nome: ' AMIL', tipo: 'convenio', ativo: true }];
  assert.equal(planoNaUnidade(daqui, 'amil', '')?.id, 'amil', 'o do cadastro, quando é desta unidade');
  assert.equal(planoNaUnidade(daqui, 'amil-de-la', 'Amil')?.id, 'amil');
  assert.equal(planoNaUnidade(daqui, 'sorrir-de-la', 'Sorrir'), null);
  assert.equal(planoNaUnidade(daqui, 'particular-de-la', ''), null);
  assert.equal(planoNaUnidade(daqui, null, ''), null);
});
test('coberto e sem preço fica sem sugestão', () => assert.equal(valorNaAgenda(limpeza, convenio, [{ plano_id: 'pl1', tratamento_id: 3, valor: null, ativo: true }]), null));
test('o que o convênio cobre vem primeiro, e o resto continua na lista, marcado', () => {
  assert.deepEqual(procedimentosDoPaciente([canal, limpeza], convenio, linhas).map((p) => [String(p.id), p.foraDoConvenio]), [['3', false], ['2', true]]);
  assert.deepEqual(procedimentosDoPaciente([canal, limpeza], null, []).map((p) => p.foraDoConvenio), [false, false]);
});
}

// ---- lembrete: abrir a conversa não é mandar
{
/** O armazenamento do navegador, com o mínimo que a página usa. O Node pode já ter o dele: troca pela definição, e não por atribuição. */
const usar = (value) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true, writable: true });
const navegador = () => { const m = new Map(); return usar({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), get length() { return m.size; } }); };
const amanha = new Date(Date.now() + 86_400_000).toISOString();
const consulta = { id: 50, data_hora: amanha.replace('.000Z', '+00:00') };

test('a pergunta sobrevive a sair da tela, para os três canais', () => {
  for (const canal of ['whatsapp', 'email', 'sms']) {
    navegador();
    anotarToque('7', 50, { canal, consulta: amanha });
    assert.equal(canalTocado(lerTocados('7'), consulta), canal);
  }
});
test('cada pessoa vê as próprias perguntas, e a resposta apaga só a da consulta', () => {
  navegador();
  anotarToque('7', 50, { canal: 'whatsapp', consulta: amanha });
  anotarToque('7', 51, { canal: 'email', consulta: amanha });
  assert.deepEqual(lerTocados('8'), {});
  assert.deepEqual(Object.keys(anotarToque('7', 50, null)), ['51']);
  anotarToque('7', 51, null);
  assert.equal(localStorage.length, 0, 'sem pergunta, nada fica guardado');
});
test('consulta remarcada depois do toque precisa de outro lembrete: a pergunta antiga não vale', () => {
  const tocados = { 50: { canal: 'whatsapp', consulta: amanha } };
  assert.equal(canalTocado(tocados, { ...consulta, data_hora: new Date(Date.parse(amanha) + 3_600_000).toISOString() }), null);
  assert.equal(canalTocado(tocados, { ...consulta, id: 99 }), null);
});
test('o que já passou, ou veio estragado, sai sozinho', () => {
  navegador();
  localStorage.setItem('ortus:lembretes-tocados:7', JSON.stringify({ 1: { canal: 'sms', consulta: '2026-01-01T10:00:00Z' }, 2: null, 3: { canal: 'sms' }, 4: { canal: 'sms', consulta: amanha } }));
  assert.deepEqual(Object.keys(lerTocados('7')), ['4']);
  localStorage.setItem('ortus:lembretes-tocados:7', '{isto não é json');
  assert.deepEqual(lerTocados('7'), {});
  usar(undefined);
  assert.deepEqual(Object.keys(anotarToque('7', 4, { canal: 'sms', consulta: amanha })), ['4'], 'sem armazenamento, vale enquanto a tela está aberta');
});
}

// ---- SMS: só onde há quem abra
test('o aplicativo de computador não abre SMS, e quem chamou fica sabendo', () => {
  // A marca do aplicativo entra no build: cada caso é um processo.
  const abrir = (aplicativo) => execFileSync(process.execPath, ['--import', './testes/gancho.mjs', '--input-type=module', '-e',
    `globalThis.window = { open: (url) => console.log(url) }; const { abrirSmsCliente } = await import('@/lib/sms'); console.log(abrirSmsCliente('(11) 98888-7777', 'Oi'));`],
  { cwd: new URL('..', import.meta.url), env: { ...process.env, NEXT_PUBLIC_ORTUS_APLICATIVO: aplicativo }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  assert.equal(abrir('1'), 'false');
  assert.equal(abrir(''), 'sms:+5511988887777?body=Oi\ntrue');
});

// ---- fuso da clínica e relógio do aparelho
{
/** Um instante visto por um aparelho naquele fuso: o Node lê o relógio da máquina, então o teste monta o que ele mostraria. */
const aparelho = (iso, horas) => { const d = new Date(Date.parse(iso) + horas * 3_600_000); return Object.assign(new Date(iso), { getDate: () => d.getUTCDate(), getHours: () => d.getUTCHours(), getMinutes: () => d.getUTCMinutes() }); };
const BRASILIA = aparelho('2026-12-24T13:05:00Z', -3); const MANAUS = aparelho('2026-12-24T13:05:00Z', -4);

test('mesma hora não avisa, mesmo com outro nome de fuso ou sem fuso gravado', () => {
  for (const fuso of ['America/Sao_Paulo', 'America/Fortaleza', 'America/Bahia', null, '', 'Isto/NaoExiste']) assert.equal(horaForaDoFuso(fuso, BRASILIA), null, String(fuso));
  assert.equal(horaForaDoFuso('America/Manaus', MANAUS), null);
});
test('clínica de Manaus gravada com Brasília: diz as duas horas', () => {
  assert.deepEqual(horaForaDoFuso(null, MANAUS), { aqui: '09:05', naClinica: '10:05' });
  assert.deepEqual(horaForaDoFuso('America/Rio_Branco', BRASILIA), { aqui: '10:05', naClinica: '08:05' });
});
test('a mesma hora em dias diferentes também avisa', () => {
  assert.ok(horaForaDoFuso('Pacific/Kiritimati', aparelho('2026-12-24T13:05:00Z', -10)));
});
}

// ---- Laboratório: onde entra a etapa nova
{
const etapas = (...numeros) => numeros.map((ordem, i) => ({ id: i + 1, ordem, entrega: i === numeros.length - 1 }));
const lugar = (lista, nova = false) => { const l = lugarDaEtapaNova(lista, (e) => e.entrega, nova); return [l.ordem, l.andam.map((a) => [a.etapa.id, a.ordem])]; };

test('entra antes da entrega, e só a entrega anda', () => assert.deepEqual(lugar(etapas(1, 2, 3, 4, 5)), [5, [[5, 6]]]));
test('com número vago ninguém precisa andar', () => assert.deepEqual(lugar(etapas(1, 2, 3, 9)), [4, []]));
test('etapa que a clínica já tinha depois da entrega continua depois', () => {
  const lista = [...etapas(1, 2, 3), { id: 4, ordem: 4, entrega: false }];
  assert.deepEqual(lugar(lista), [3, [[3, 4], [4, 5]]]);
});
test('outra etapa de entrega vai para o fim; quadro sem entrega também', () => {
  assert.deepEqual(lugar(etapas(1, 2, 3), true), [4, []]);
  assert.deepEqual(lugar(etapas(1, 2, 5).map((e) => ({ ...e, entrega: false }))), [6, []]);
  assert.deepEqual(lugar([]), [1, []]);
});
test('números repetidos de duas pessoas criando ao mesmo tempo: a entrega sai do meio', () => {
  assert.deepEqual(lugar([{ id: 1, ordem: 5, entrega: false }, { id: 2, ordem: 5, entrega: true }]), [6, [[2, 7]]]);
  assert.deepEqual(lugar([{ id: 1, ordem: 1, entrega: true }]), [1, [[1, 2]]]);
});
}

// ---- endereço
{
test('o número aceita o que está na rua', () => {
  assert.deepEqual(['123', '123A', 'S/N', 's/n', '12-14', '12 fundos', ' 7', '45,B', 'nº 8', '12345678901234'].map(mascaraNumero), ['123', '123A', 'S/N', 's/n', '12-14', '12 fundos', '7', '45B', 'nº 8', '1234567890']);
});
test('sem número, a frase diz o que escrever', () => {
  const endereco = { nome: 'Ana', sexo: 'feminino', cep: '01001-000', rua: 'Rua A', bairro: 'Centro', cidade: 'São Paulo', uf: 'SP' };
  assert.match(validarPaciente(endereco), /escreva S\/N/);
  assert.equal(validarPaciente({ ...endereco, numero: 'S/N' }), null);
});
}
