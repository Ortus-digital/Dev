'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { gravarInteiro } = require('./gravarInteiro.cjs');
const log = require('./log.cjs');

/**
 * Processos que este programa abriu (servidor local e WhatsApp).
 *
 * Fechado à força, o Ortus não consegue encerrá-los: eles continuam vivos,
 * segurando a porta 3000 e o perfil do WhatsApp, e a próxima abertura não acha
 * nenhum dos dois livre. O número de cada um fica em `userData/filhos.json`; ao
 * abrir, o que sobrou é encerrado. O fechamento normal apaga o arquivo: ele
 * existir na abertura quer dizer que a última vez terminou no susto.
 */

const PRAZO_MS = 5_000;
const semExe = (nome) => String(nome || '').toLowerCase().replace(/\.exe$/, '');

/** Nome do programa que está usando este número agora, ou '' se não há nenhum. */
function programaDe(pid) {
  if (process.platform === 'win32') {
    const { stdout } = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: PRAZO_MS });
    return /^"([^"]+)"/.exec(String(stdout || '').trim())?.[1] ?? '';
  }
  const { stdout } = spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: PRAZO_MS });
  return path.basename(String(stdout || '').trim());
}

function encerrar(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/F', '/T'], { windowsHide: true, timeout: PRAZO_MS });
  else process.kill(pid, 'SIGKILL');
}

function criarRegistroDeFilhos({ arquivo, programa = programaDe, matar = encerrar }) {
  let filhos = [];
  let despediu = false;

  const gravar = () => {
    if (despediu) return;
    try {
      gravarInteiro(arquivo, JSON.stringify(filhos));
    } catch (err) {
      log.aviso('filhos: falha ao gravar', err);
    }
  };

  /**
   * Encerra o que sobrou da execução anterior. O Windows reaproveita os números: só vale se o programa
   * com aquele número ainda for o mesmo, e nunca um processo desta execução (`meus`).
   * @returns {boolean} a execução anterior terminou sem se despedir?
   */
  function encerrarOrfaos(meus = []) {
    let noSusto = true;
    let sobraram = [];
    try {
      sobraram = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    } catch (err) {
      noSusto = err.code !== 'ENOENT';
    }
    for (const { pid, nome } of Array.isArray(sobraram) ? sobraram : []) {
      if (!Number.isInteger(pid) || pid <= 0 || meus.includes(pid)) continue;
      try {
        if (!semExe(nome) || semExe(programa(pid)) !== semExe(nome)) continue;
        log.aviso(`filhos: encerrando ${nome} (${pid}), que sobrou da última vez`);
        matar(pid);
      } catch (err) {
        log.aviso('filhos: não foi possível encerrar o que sobrou', err);
      }
    }
    gravar();
    return noSusto;
  }

  function anotar(pid, executavel) {
    if (!pid) return;
    filhos.push({ pid, nome: path.basename(executavel) });
    gravar();
  }

  function esquecer(pid) {
    filhos = filhos.filter((f) => f.pid !== pid);
    gravar();
  }

  /** Fechamento normal: não sobra ninguém. */
  function despedir() {
    despediu = true;
    fs.rmSync(arquivo, { force: true });
  }

  return { encerrarOrfaos, anotar, esquecer, despedir };
}

module.exports = { criarRegistroDeFilhos };
