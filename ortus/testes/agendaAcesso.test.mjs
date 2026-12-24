import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apareceNaAgenda, atendePacientes, escopoDaAgenda, mesmaRede, profissionaisDaAgenda, unidadeDaConsulta, unidadesDaRede, veAgendaDeTodos, veTodosNaClinica } from '@/lib/agendaAcesso.ts';

test('recepção e quem não atende marca para todos', () => {
  for (const cargo of ['Recepcionista', 'recepção', 'Comercial', 'Vendas', 'Gestor', 'Financeiro', 'Auxiliar', 'Auxiliar de dentista', 'Secretária', 'Recepcionista da clínica', 'Gerente odontológica', 'Administradora da clínica', 'Atendente', '', null, undefined]) {
    assert.equal(veAgendaDeTodos({ administra: false, convidado: false, cargo }), true, String(cargo));
  }
});

test('quem atende fica na própria agenda', () => {
  for (const cargo of ['Dentista', 'Ortodontista', 'Implantodontista', 'Clínico geral', 'Cirurgião-dentista', 'Endodontista', 'Periodontista', 'Odontopediatra', 'Protesista', 'Odontólogo', 'Odontóloga', 'Bucomaxilofacial', 'Dentista e gestora', 'Dra. ', 'TSB']) {
    assert.equal(atendePacientes(cargo), true, cargo);
    assert.equal(veAgendaDeTodos({ administra: false, convidado: false, cargo }), false, cargo);
  }
});

test('administrador vê tudo; convidado de outra rede, só a dele', () => {
  assert.equal(veAgendaDeTodos({ administra: true, convidado: false, cargo: 'Dentista' }), true);
  assert.equal(veAgendaDeTodos({ administra: false, convidado: true, cargo: 'Recepcionista' }), false);
});

// ---- a mesma regra, clínica por clínica
const pessoa = (o = {}) => ({ profissionalId: '7', cargo: 'Dentista', admin: false, donoPlataforma: false, ...o });
const CLINICAS = [{ id: 1 }, { id: '2', convidado: true }];

test('administrador vê a clínica dele inteira e, onde é convidado, só o que é dele', () => {
  assert.deepEqual(escopoDaAgenda(pessoa({ admin: true }), CLINICAS), { inteiras: ['1'], soMinhas: ['2'] });
  assert.deepEqual(escopoDaAgenda(pessoa({ cargo: 'Recepcionista' }), CLINICAS), { inteiras: ['1'], soMinhas: ['2'] });
  assert.deepEqual(escopoDaAgenda(pessoa(), CLINICAS), { inteiras: [], soMinhas: ['1', '2'] });
  assert.deepEqual(escopoDaAgenda(pessoa({ donoPlataforma: true }), CLINICAS), { inteiras: ['1', '2'], soMinhas: [] });
});

test('login sem cadastro de profissional não filtra: quem decide é o banco', () => {
  assert.deepEqual(escopoDaAgenda(pessoa({ profissionalId: '', admin: true }), CLINICAS), { inteiras: ['1', '2'], soMinhas: [] });
});

test('clínica que ainda não se conhece vale como a da pessoa, sem convite', () => {
  assert.equal(veTodosNaClinica(pessoa(), undefined), false);
  assert.equal(veTodosNaClinica(pessoa({ admin: true }), undefined), true);
});

test('sem clínica nenhuma não há o que mostrar', () => {
  assert.deepEqual(escopoDaAgenda(pessoa(), []), { inteiras: [], soMinhas: [] });
});

test('consulta, coluna e horário ocupado seguem o escopo', () => {
  const eu = pessoa({ admin: true });
  const escopo = escopoDaAgenda(eu, CLINICAS);
  assert.equal(apareceNaAgenda(eu, escopo, 1, 8), true);
  assert.equal(apareceNaAgenda(eu, escopo, 1, null), true);
  assert.equal(apareceNaAgenda(eu, escopo, 2, 8), false);
  assert.equal(apareceNaAgenda(eu, escopo, 2, 7), true);
  assert.equal(apareceNaAgenda(eu, escopo, 2, null), false);
  assert.equal(apareceNaAgenda(eu, escopo, 3, 7), false);
  assert.equal(apareceNaAgenda(eu, escopo, null, 7), false);
});

test('nos filtros entra só quem tem a agenda à vista', () => {
  const equipe = [{ id: 7, clinicas: ['1', '2'] }, { id: 8, clinicas: ['1'] }, { id: 9, clinicas: ['2'] }, { id: 10, clinicas: [] }];
  const ids = (eu) => profissionaisDaAgenda(equipe, eu, escopoDaAgenda(eu, CLINICAS)).map((p) => p.id);
  assert.deepEqual(ids(pessoa({ admin: true })), [7, 8]);
  assert.deepEqual(ids(pessoa()), [7]);
  assert.deepEqual(ids(pessoa({ donoPlataforma: true })), [7, 8, 9]);
});

// ---- em que unidade fica a consulta
const UNIDADES = [{ id: 1, rede_id: 'a' }, { id: '2', rede_id: 'a' }, { id: 3, rede_id: 'b' }, { id: 4, rede_id: null }];

test('a consulta fica na unidade do atendimento, mesmo com o cadastro em outra da rede', () => {
  assert.equal(unidadeDaConsulta('2', 1, UNIDADES), '2');
  assert.equal(unidadeDaConsulta('1', '1', UNIDADES), '1');
});
test('sem unidade escolhida vale a do cadastro; sem cadastro, a escolhida', () => {
  assert.equal(unidadeDaConsulta('', 1, UNIDADES), '1');
  for (const semCadastro of [null, undefined, '']) assert.equal(unidadeDaConsulta('2', semCadastro, UNIDADES), '2');
});
test('paciente de outra rede só pode ser marcado na dele', () => {
  assert.equal(unidadeDaConsulta('2', 3, UNIDADES), '3');
  assert.equal(unidadeDaConsulta('4', 1, UNIDADES), '1', 'unidade sem rede não é parente de ninguém');
});
test('unidade que não está na lista, ou lista sem a rede: quem decide é o banco', () => {
  assert.equal(mesmaRede(2, 99, UNIDADES), null);
  assert.equal(mesmaRede(1, 2, [{ id: 1 }, { id: 2 }]), null);
  assert.equal(unidadeDaConsulta('2', 99, UNIDADES), '2');
  assert.equal(unidadeDaConsulta('2', 1, []), '2');
  assert.equal(mesmaRede(1, '1', []), true);
});
test('a busca do paciente cobre a rede da unidade, e nunca outra', () => {
  assert.deepEqual(unidadesDaRede('2', UNIDADES), [1, '2']);
  assert.deepEqual(unidadesDaRede(3, UNIDADES), [3]);
  assert.deepEqual(unidadesDaRede(4, UNIDADES), [4]);
  assert.deepEqual(unidadesDaRede(9, []), [9], 'lista que ainda não chegou: só a dela');
});
