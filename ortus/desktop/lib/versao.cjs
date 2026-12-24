'use strict';

const log = require('./log.cjs');

/**
 * Aviso de versão nova. O site publica um arquivo com a versão atual, o endereço
 * do instalador e o que mudou (`public/assets/aplicativo.json`); quem publica o
 * arquivo decide a hora do aviso, depois de testar o instalador.
 *
 * O programa só avisa: quem baixa e instala é a pessoa, e nada é bloqueado.
 */

const A_CADA_MS = 6 * 60 * 60_000;
const TEMPO_LIMITE_MS = 10_000;

/** `1.2.3` em três números, ou `null`. */
function partes(versao) {
  const m = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(String(versao || ''));
  return m ? m.slice(1).map(Number) : null;
}

/** Negativo quando `a` é mais antiga que `b`. Versão ilegível nunca é mais nova. */
function comparar(a, b) {
  const x = partes(a);
  const y = partes(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** O que o arquivo do site diz para quem está na versão `atual`. `null` = nada a avisar. */
function lerAviso(dados, atual) {
  if (!dados || comparar(atual, dados.versao) >= 0) return null;
  const baixar = String(dados.baixar || '');
  if (!/^https:\/\/[^\s]+$/.test(baixar)) return null;
  return {
    versao: String(dados.versao),
    baixar,
    novidades: (Array.isArray(dados.novidades) ? dados.novidades : []).filter((n) => typeof n === 'string').slice(0, 10).map((n) => n.slice(0, 200)),
    // Abaixo da mínima a sincronização pode não ser mais segura com o banco de agora.
    obrigatoria: comparar(atual, dados.minima) < 0,
  };
}

function criarAvisoDeVersao({ obterConfig, versao, buscar = (url, opcoes) => fetch(url, opcoes) }) {
  let aviso = null;
  let timer = null;

  async function conferir() {
    const { site } = obterConfig();
    if (!site) return aviso;
    try {
      const resposta = await buscar(`${site}/assets/aplicativo.json`, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
      if (resposta.ok) aviso = lerAviso(await resposta.json(), versao);
    } catch (err) {
      log.info('versao: não foi possível conferir agora', err instanceof Error ? err.message : err);
    }
    return aviso;
  }

  function iniciar() {
    void conferir();
    timer = setInterval(() => void conferir(), A_CADA_MS);
    timer.unref?.();
  }

  return { iniciar, conferir, parar: () => clearInterval(timer), aviso: () => aviso };
}

module.exports = { criarAvisoDeVersao, comparar, lerAviso };
