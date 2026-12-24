'use strict';

const fs = require('node:fs');

/** Antivírus e indexador do Windows seguram o arquivo por instantes: a troca espera um pouco e tenta de novo. */
const OCUPADO = new Set(['EPERM', 'EACCES', 'EBUSY']);
const TENTATIVAS = 10;
const ENTRE_TENTATIVAS_MS = 30;

function trocarArquivo(de, para) {
  for (let volta = 1; ; volta += 1) {
    try {
      fs.renameSync(de, para);
      return;
    } catch (err) {
      if (volta >= TENTATIVAS || !OCUPADO.has(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ENTRE_TENTATIVAS_MS);
    }
  }
}

/**
 * Grava num arquivo novo, espera ele chegar ao disco e só então troca o antigo. Se faltar energia ou
 * espaço no meio, fica o de antes ou o de agora, nunca um pela metade.
 */
function gravarInteiro(arquivo, conteudo) {
  const temporario = `${arquivo}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(temporario, 'w', 0o600);
    try {
      fs.writeFileSync(fd, conteudo);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    trocarArquivo(temporario, arquivo);
  } catch (err) {
    fs.rmSync(temporario, { force: true });
    throw err;
  }
}

module.exports = { gravarInteiro };
