'use strict';

const fs = require('node:fs');
const { gravarInteiro } = require('./gravarInteiro.cjs');
const log = require('./log.cjs');

/**
 * O login deste computador (`sessao.json`).
 *
 * A janela e o sincronizador usam a mesma sessão do Supabase, e cada renovação
 * gasta o token anterior. Se os dois renovassem por conta própria, um deixaria o
 * outro com token vencido e a conta sairia sozinha. Por isso só este módulo
 * renova, uma vez por vez, e os dois perguntam a ele.
 */

const TEMPO_LIMITE_MS = 10_000;
/** Validade que a janela recebe quando não há internet: o bastante para seguir aberta até a próxima pergunta. */
const FOLGA_SEM_REDE_S = 10 * 60;
/** Internet lenta não pode segurar a abertura da tela: passado isso, ela abre e recebe o login novo depois. */
const ESPERA_DA_JANELA_MS = 3_000;

/**
 * @param {object} ctx
 * @param {string} ctx.arquivo
 * @param {() => { url: string, anonKey: string }} ctx.obterConfig
 * @param {() => number} [ctx.desvioMs]  diferença para o relógio da nuvem. A validade do token é na hora de lá:
 *   com o relógio do computador errado, um login bom pareceria vencido (e seria renovado sem parar).
 * @param {(sessao: object) => void} [ctx.aoRenovar]
 * @param {() => void} [ctx.aoRecusar]  a nuvem não renova mais: senha trocada ou acesso encerrado
 */
function criarLogin({ arquivo, obterConfig, desvioMs = () => 0, aoRenovar = () => {}, aoRecusar = () => {}, buscar = (url, opcoes) => fetch(url, opcoes) }) {
  let emAndamento = null;
  let memoria; // só este processo grava o arquivo

  /** Agora, na hora da nuvem, em segundos. */
  const agora = () => Math.floor((Date.now() + desvioMs()) / 1000);
  const validade = (sessao) => Number(sessao?.expires_at || 0);

  function ler() {
    if (memoria === undefined) {
      try {
        memoria = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      } catch {
        memoria = null;
      }
    }
    return memoria ? { ...memoria } : null;
  }

  function gravar(dados) {
    memoria = dados ? { ...dados } : null;
    try {
      if (dados == null) fs.rmSync(arquivo, { force: true });
      else gravarInteiro(arquivo, JSON.stringify(dados, null, 2));
    } catch (err) {
      log.aviso('login: falha ao gravar a sessão', err);
    }
  }

  /**
   * O que a tela mandou guardar. Token que não é mais novo que o guardado, da mesma pessoa, não entra: a
   * tela pode estar com um de antes da última renovação, ou de antes de o acesso ser encerrado. Quem acabou
   * de entrar com a senha (`entrou`) traz sempre o que vale.
   */
  function guardar(nova) {
    const atual = ler();
    const mesmaPessoa = Boolean(atual?.user?.id) && atual.user.id === nova?.user?.id;
    const { precisa_entrar: _recusado, acesso_pronto: _daApi, entrou = false, ...limpa } = nova;
    if (mesmaPessoa && !entrou && validade(nova) <= validade(atual)) {
      gravar({
        ...limpa,
        access_token: atual.access_token,
        refresh_token: atual.refresh_token,
        expires_at: atual.expires_at,
        ...(atual.precisa_entrar ? { precisa_entrar: true } : {}),
      });
    } else gravar(limpa);
    return { trocouDePessoa: !mesmaPessoa };
  }

  async function perguntarANuvem(sessao) {
    const { url, anonKey } = obterConfig();
    let resposta;
    try {
      resposta = await buscar(`${url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: sessao.refresh_token }),
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
    } catch {
      return { situacao: 'sem_rede', sessao };
    }
    const dados = await resposta.json().catch(() => null);
    // Enquanto a resposta vinha, a pessoa pode ter saído ou entrado com outra conta.
    const guardada = ler();
    if (guardada?.refresh_token !== sessao.refresh_token) return { situacao: guardada ? 'valida' : 'sem_sessao', sessao: guardada };
    if (resposta.ok && dados?.access_token) {
      const nova = {
        ...guardada,
        access_token: dados.access_token,
        refresh_token: dados.refresh_token || sessao.refresh_token,
        expires_at: dados.expires_at || agora() + Number(dados.expires_in || 3600),
        user: dados.user?.id ? { ...guardada.user, ...dados.user } : guardada.user,
      };
      gravar(nova);
      aoRenovar(nova);
      return { situacao: 'renovada', sessao: nova };
    }
    // Recusa de verdade: senha trocada, acesso encerrado ou conta apagada. Servidor com defeito (5xx), excesso (429)
    // e página de bloqueio da rede (que não traz o motivo) não são recusa.
    if ([400, 401, 403].includes(resposta.status) && (dados?.error_code || dados?.error || dados?.msg)) {
      gravar({ ...guardada, precisa_entrar: true });
      aoRecusar();
      return { situacao: 'recusada', sessao: null };
    }
    return { situacao: 'sem_rede', sessao };
  }

  /**
   * Sessão pronta para uso, renovada se faltar menos que `minimo` segundos.
   * @returns {Promise<{ situacao: 'valida'|'renovada'|'sem_rede'|'recusada'|'sem_sessao', sessao: object|null }>}
   */
  async function sessaoAtual({ minimo = 60, forcar = false } = {}) {
    const sessao = ler();
    if (!sessao?.access_token || !sessao.refresh_token) return { situacao: 'sem_sessao', sessao: null };
    if (sessao.precisa_entrar) return { situacao: 'recusada', sessao: null };
    if (!forcar && validade(sessao) > agora() + minimo) return { situacao: 'valida', sessao };
    emAndamento ??= perguntarANuvem(sessao).finally(() => { emAndamento = null; });
    return emAndamento;
  }

  /** Resposta no formato do Supabase, para o cliente da janela (que acha que falou com ele). */
  async function renovarParaJanela() {
    let relogio;
    const demorou = new Promise((resolve) => {
      relogio = setTimeout(() => resolve({ situacao: 'sem_rede', sessao: ler() }), ESPERA_DA_JANELA_MS);
    });
    const { situacao, sessao } = await Promise.race([sessaoAtual({ minimo: 120 }), demorou]);
    clearTimeout(relogio);
    if (!sessao || sessao.precisa_entrar) {
      return { status: 400, corpo: { code: 400, error_code: 'refresh_token_not_found', msg: situacao === 'recusada' ? 'Acesso encerrado.' : 'Nenhuma sessão neste computador.' } };
    }
    const falta = validade(sessao) - agora();
    const dura = situacao === 'sem_rede' ? Math.max(falta, FOLGA_SEM_REDE_S) : falta;
    return {
      status: 200,
      corpo: {
        access_token: sessao.access_token,
        refresh_token: sessao.refresh_token,
        token_type: 'bearer',
        expires_in: dura,
        // A janela compara com o relógio deste computador, certo ou errado.
        expires_at: Math.floor(Date.now() / 1000) + dura,
        user: { aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, ...sessao.user },
      },
    };
  }

  /** O acesso acabou (conta desligada pela clínica): este computador pede para entrar de novo. */
  function encerrar() {
    const sessao = ler();
    if (sessao) gravar({ ...sessao, precisa_entrar: true });
  }

  /** A pessoa não entra mais nesta clínica: ela sai da lista que abre o programa sem internet. */
  function tirarClinica(clinicaId) {
    const sessao = ler();
    if (sessao?.clinicas) gravar({ ...sessao, clinicas: sessao.clinicas.filter((c) => String(c.id) !== String(clinicaId)) });
  }

  return { ler, gravar, guardar, encerrar, tirarClinica, sessaoAtual, renovarParaJanela };
}

module.exports = { criarLogin };
