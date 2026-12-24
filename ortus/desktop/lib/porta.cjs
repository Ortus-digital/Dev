'use strict';

const net = require('node:net');

/**
 * Só escutamos em 127.0.0.1: nada fica exposto na rede local. A API de dados e o
 * WhatsApp usam porta livre escolhida em runtime. A da janela é a 3000, porque o
 * Spotify e o YouTube só devolvem o login para o endereço cadastrado; com ela
 * ocupada o programa abre em outra e só essas duas conexões ficam de fora.
 */

/** Lista fixa: o navegador guarda a clínica escolhida por endereço, e uma porta sorteada a esqueceria todo dia. */
const PORTAS_DA_JANELA = [3000, 3917, 3918, 3919, 3921, 3922];

function portaLivre() {
  return new Promise((resolve, reject) => {
    const servidor = net.createServer();
    servidor.unref();
    servidor.on('error', reject);
    servidor.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      const { port } = servidor.address();
      servidor.close(() => resolve(port));
    });
  });
}

/** A porta está livre agora? Reservada pelo Windows (EACCES) conta como ocupada. */
function estaLivre(porta) {
  return new Promise((resolve) => {
    const servidor = net.createServer();
    servidor.unref();
    servidor.once('error', () => resolve(false));
    servidor.listen({ port: porta, host: '127.0.0.1', exclusive: true }, () => servidor.close(() => resolve(true)));
  });
}

/** A primeira livre da lista; com todas ocupadas, uma sorteada. */
async function portaDaJanela(portas = PORTAS_DA_JANELA) {
  for (const porta of portas) if (await estaLivre(porta)) return porta;
  return portaLivre();
}

/** Espera uma porta responder (usado antes de abrir a janela). */
function esperarPorta(porta, { timeoutMs = 60_000, intervaloMs = 250, caminho = '/' } = {}) {
  const inicio = Date.now();
  return new Promise((resolve, reject) => {
    const tentar = () => {
      const socket = net.connect({ port: porta, host: '127.0.0.1' });
      socket.setTimeout(1_500);
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      const falhar = () => {
        socket.destroy();
        if (Date.now() - inicio > timeoutMs) {
          reject(new Error(`A porta ${porta}${caminho} não respondeu em ${Math.round(timeoutMs / 1000)}s.`));
          return;
        }
        setTimeout(tentar, intervaloMs);
      };
      socket.once('error', falhar);
      socket.once('timeout', falhar);
    };
    tentar();
  });
}

module.exports = { portaLivre, portaDaJanela, esperarPorta };
