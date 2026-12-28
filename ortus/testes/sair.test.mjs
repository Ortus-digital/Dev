// Sair no aplicativo de computador. Num arquivo só dele: o build do aplicativo liga esta variável, e ela vale para o processo inteiro.
//   node --import ./testes/gancho.mjs --test testes/sair.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_ORTUS_APLICATIVO = '1';

test('sair sem internet: o aplicativo pergunta antes; o site e quem está conectado, não', async () => {
  const { login, ErroDeLogin } = await import('@/lib/login');
  const { confirmarSaida } = await import('@/lib/sessao');
  const navegador = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const rede = (ligada) => Object.defineProperty(globalThis, 'navigator', { value: { onLine: ligada }, configurable: true });
  const conferir = login.conferir;
  let perguntas = [];
  const responder = (sim) => (mensagem, opcoes) => { perguntas.push({ mensagem, ...opcoes }); return Promise.resolve(sim); };
  try {
    rede(true);
    login.conferir = async () => true;
    assert.equal(await confirmarSaida(responder(false)), true, 'com internet sai direto');
    login.conferir = async () => false;
    assert.equal(await confirmarSaida(responder(false)), true, 'login que já acabou também sai direto');
    assert.equal(perguntas.length, 0);

    rede(false);
    assert.equal(await confirmarSaida(responder(false)), false, 'sem rede, quem desiste fica');
    assert.equal(await confirmarSaida(responder(true)), true, 'e quem confirma sai');
    // Rede ligada, mas sem chegar à nuvem: o sistema não sabe, a pergunta sim.
    rede(true);
    login.conferir = async () => { throw new ErroDeLogin('Sem conexão com o servidor.', 'rede', 0); };
    assert.equal(await confirmarSaida(responder(false)), false);
    login.conferir = async () => { throw new ErroDeLogin('O servidor não respondeu.', 'sem_resposta', 503); };
    assert.equal(await confirmarSaida(responder(false)), false);
    assert.equal(perguntas.length, 4);
    assert.match(perguntas[0].mensagem, /só dá para entrar de novo quando a conexão voltar/);
    assert.equal(perguntas[0].focoNoCancelar, true, 'o Enter não sai');
  } finally {
    login.conferir = conferir;
    if (navegador) Object.defineProperty(globalThis, 'navigator', navegador);
  }
});
