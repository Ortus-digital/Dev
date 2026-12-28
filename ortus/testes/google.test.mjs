// Regras da integração com o Google Agenda. Sem banco e sem rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { enderecosGoogle, horarioOcupado, idDoEvento, montarEvento } = await import('@/api/src/google/regras');

/** Roda com estas variáveis e devolve as de antes. */
function comAmbiente(valores, fazer) {
  const antes = Object.fromEntries(Object.keys(valores).map((nome) => [nome, process.env[nome]]));
  const usar = (mapa) => { for (const [nome, valor] of Object.entries(mapa)) if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor; };
  usar(valores);
  try { return fazer(); } finally { usar(antes); }
}

test('o id do evento é fixo, aceito pelo Google e diferente por pessoa e por site', () => {
  const noSite = (endereco, ...ids) => comAmbiente({ NEXT_PUBLIC_APP_URL: endereco }, () => idDoEvento(...ids));
  const id = noSite('https://a.test', 7, 3);
  assert.match(id, /^[a-v0-9]{5,1024}$/);
  assert.equal(noSite('https://a.test', 7, 3), id);
  assert.notEqual(noSite('https://a.test', 7, 4), id);
  assert.notEqual(noSite('https://a.test', 8, 3), id);
  // A demonstração e a produção, ligadas na mesma conta do Google, não disputam o mesmo evento.
  assert.notEqual(noSite('https://b.test', 7, 3), id);
});

test('o que ocupa e o que não ocupa o horário', () => {
  const fuso = 'America/Sao_Paulo';
  const hora = { id: 'a', start: { dateTime: '2027-01-05T10:00:00-03:00' }, end: { dateTime: '2027-01-05T11:00:00-03:00' } };
  assert.deepEqual(horarioOcupado(hora, fuso), { inicio: '2027-01-05T13:00:00.000Z', fim: '2027-01-05T14:00:00.000Z' });
  assert.deepEqual(horarioOcupado({ id: 'b', start: { date: '2027-01-05' }, end: { date: '2027-01-06' } }, fuso), { inicio: '2027-01-05T03:00:00.000Z', fim: '2027-01-06T03:00:00.000Z' });
  assert.equal(horarioOcupado({ ...hora, transparency: 'transparent' }, fuso), null);
  assert.equal(horarioOcupado({ ...hora, status: 'cancelled' }, fuso), null);
  assert.equal(horarioOcupado({ ...hora, extendedProperties: { private: { ortus_agendamento: '9' } } }, fuso), null);
});

test('o evento leva só o primeiro nome e o tipo da consulta', () => {
  const consulta = { id: 9, clinica_id: 2, data_hora: '2027-01-05T13:00:00+00:00', duracao_minutos: 45, procedimento: 'Tratamento: Limpeza', paciente: '  Marina Souza Alves' };
  const evento = montarEvento(consulta);
  assert.equal(evento.summary, 'Marina · Limpeza');
  assert.deepEqual([evento.start.dateTime, evento.end.dateTime], ['2027-01-05T13:00:00.000Z', '2027-01-05T13:45:00.000Z']);
  assert.doesNotMatch(JSON.stringify(evento), /Souza|Alves/);
  assert.equal(montarEvento({ ...consulta, paciente: null, procedimento: null, duracao_minutos: null }).summary, 'Paciente · Consulta');
});

test('credencial de verdade nunca fala com o Google falso, e a de teste nunca com o de verdade', () => {
  const falso = { ORTUS_TESTE_URL_GOOGLE: 'http://127.0.0.1:9/google', ORTUS_HOMOLOGACAO: '1', NODE_ENV: 'production' };
  comAmbiente(falso, () => {
    for (const url of Object.values(enderecosGoogle('123-abc.apps.googleusercontent.com'))) assert.match(url, /^https:\/\/([a-z0-9]+\.)?(google|googleapis)\.com\//);
    for (const url of Object.values(enderecosGoogle('teste-ortus'))) assert.match(url, /^http:\/\/127\.0\.0\.1:9\/google\//);
  });
  // Em produção, sem a marca de homologação, o endereço de teste não vale.
  comAmbiente({ ...falso, ORTUS_HOMOLOGACAO: undefined }, () => assert.throws(() => enderecosGoogle('teste-ortus'), /ambiente de teste/));
});
