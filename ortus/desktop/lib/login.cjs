'use strict';

const fs = require('node:fs');
const { gravarInteiro } = require('./gravarInteiro.cjs');
const log = require('./log.cjs');

/**
 * O login deste computador (`sessao.json`).
 *
 * Quem entra recebe um passe (`access_token`), que vai em cada pedido e vale uma
 * hora, e uma chave (`refresh_token`), que troca o passe vencido por outro e vale
 * uma vez. A janela e o sincronizador usam o mesmo login: se os dois renovassem
 * por conta própria, um deixaria o outro com chave gasta e a conta sairia
 * sozinha. Por isso só este módulo renova, uma vez por vez, e os dois perguntam
 * a ele. Resposta que se perde no caminho não é problema: a API aceita de novo a
 * chave cuja sucessora nunca foi usada.
 */

/** Validade que a janela recebe quando não há internet: o bastante para seguir aberta até a próxima pergunta. */
const FOLGA_SEM_REDE_S = 10 * 60;
/** Internet lenta não pode segurar a abertura da tela: passado isso, ela abre e recebe o login novo depois. */
const ESPERA_DA_JANELA_MS = 3_000;

/**
 * @param {object} ctx
 * @param {string} ctx.arquivo
 * @param {(chave: string) => Promise<object>} ctx.renovar  troca a chave na nuvem (desktop/lib/nuvem.cjs)
 * @param {() => number} [ctx.desvioMs]  diferença para o relógio da nuvem. A validade do passe é na hora de lá:
 *   com o relógio do computador errado, um login bom pareceria vencido (e seria renovado sem parar).
 * @param {(sessao: object) => void} [ctx.aoRenovar]
 * @param {() => void} [ctx.aoRecusar]  a nuvem não renova mais: senha trocada, acesso encerrado ou muito tempo sem uso
 */
function criarLogin({ arquivo, renovar, desvioMs = () => 0, aoRenovar = () => {}, aoRecusar = () => {} }) {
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
   * O que a tela mandou guardar. Login que não é mais novo que o guardado, da mesma pessoa, não entra: a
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
    let dados = null;
    let falha = null;
    try {
      dados = await renovar(sessao.refresh_token);
    } catch (err) {
      falha = err;
    }
    // Enquanto a resposta vinha, a pessoa pode ter saído ou entrado com outra conta.
    const guardada = ler();
    if (guardada?.refresh_token !== sessao.refresh_token) return { situacao: guardada ? 'valida' : 'sem_sessao', sessao: guardada };
    if (dados?.access_token && dados.refresh_token) {
      const nova = {
        ...guardada,
        access_token: dados.access_token,
        refresh_token: dados.refresh_token,
        expires_at: dados.expires_at || agora() + Number(dados.expires_in || 3600),
        user: { ...guardada.user, ...dados.user },
      };
      gravar(nova);
      aoRenovar(nova);
      return { situacao: 'renovada', sessao: nova };
    }
    // Recusa de verdade: senha trocada, acesso encerrado, conta apagada ou computador parado há muito tempo. Servidor com
    // defeito (5xx), excesso (429) e página de bloqueio da rede (que não traz o código) não são recusa.
    if ([400, 401, 403].includes(falha?.status) && falha.codigo) {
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

  /** O mesmo que a API responderia, para o login da janela (lib/login.ts). */
  async function renovarParaJanela() {
    let relogio;
    const demorou = new Promise((resolve) => {
      relogio = setTimeout(() => resolve({ situacao: 'sem_rede', sessao: ler() }), ESPERA_DA_JANELA_MS);
    });
    const { situacao, sessao } = await Promise.race([sessaoAtual({ minimo: 120 }), demorou]);
    clearTimeout(relogio);
    if (!sessao || sessao.precisa_entrar) {
      const frase = situacao === 'recusada' ? 'Seu acesso terminou. Entre de novo.' : 'Ninguém entrou neste computador.';
      return { status: 400, corpo: { code: 'refresh_token_not_found', message: frase, erro: frase } };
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
        user: { id: sessao.user?.id, email: sessao.user?.email ?? null },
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
