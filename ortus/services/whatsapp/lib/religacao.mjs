import { esperaParaReligar, tipoDeQueda } from './regras.mjs';

/**
 * Quem caiu, quantas vezes e quando tentar de novo. Fica fora da sessão, que é
 * trocada a cada tentativa. Só decide: quem abre o navegador é o server.mjs.
 *
 *  - queda de rede ou do navegador: volta sozinho, com espera cada vez maior;
 *  - conta que saiu no celular, bloqueio, código novo na tela: para na hora e
 *    espera uma pessoa;
 *  - motivo que o Ortus não conhece: tenta poucas vezes e para. Em nenhum caso
 *    sai da conta: quem desconecta é a pessoa, no botão da tela.
 */

/** Conexão que durou menos que isso não zera a conta: senão uma queda a cada minuto religaria para sempre. */
const CONEXAO_FIRME_MS = 10 * 60_000;
const TENTATIVAS_SEM_CONHECER = 3;

export function criarReligacao({ agora = () => Date.now() } = {}) {
  /** @type {Map<string, { falhas: number, desconhecidas: number, em: number, conectouEm: number|null }>} */
  const quedas = new Map();

  /** Anota uma queda. true = o Ortus vai tentar voltar sozinho. */
  function caiu(clinicaId, motivo) {
    const tipo = tipoDeQueda(motivo);
    const antes = quedas.get(clinicaId);
    const firme = antes?.conectouEm != null && agora() - antes.conectouEm >= CONEXAO_FIRME_MS;
    const conta = antes && !firme ? antes : { falhas: 0, desconhecidas: 0 };
    const desconhecidas = conta.desconhecidas + (tipo === 'desconhecida' ? 1 : 0);
    if (tipo === 'pessoa' || desconhecidas > TENTATIVAS_SEM_CONHECER) {
      quedas.delete(clinicaId);
      return false;
    }
    quedas.set(clinicaId, { falhas: conta.falhas + 1, desconhecidas, em: agora(), conectouEm: null });
    return true;
  }

  function conectou(clinicaId) {
    const queda = quedas.get(clinicaId);
    if (queda) queda.conectouEm = agora();
  }

  /** A pessoa assumiu (desconectou, ou o WhatsApp pediu o código de novo): não há mais o que tentar. */
  function esquecer(clinicaId) {
    quedas.delete(clinicaId);
  }

  /** Está caída e vai voltar sozinha? */
  function esperando(clinicaId) {
    return quedas.has(clinicaId) && quedas.get(clinicaId).conectouEm === null;
  }

  /** Clínicas cuja espera já passou. */
  function naHora() {
    return [...quedas]
      .filter(([, q]) => q.conectouEm === null && agora() - q.em >= esperaParaReligar(q.falhas))
      .map(([clinicaId]) => clinicaId);
  }

  return { caiu, conectou, esquecer, esperando, naHora };
}
