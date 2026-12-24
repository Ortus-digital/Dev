/**
 * Gravação da ficha clínica de UM paciente: junta o que mudou por um instante, grava
 * só a diferença, traz o que outra pessoa mudou e tenta de novo quando falha.
 *
 * Só nasce depois que a ficha deste paciente chegou do banco: sem ela não há com o
 * que comparar, e por isso não há como gravar uma ficha vazia por cima da verdadeira.
 *
 * Sem React de propósito: a regra é testada em testes/ficha.test.mjs.
 */
import { aplicarAlteracoes, diferencas, igual, juntarTextos, limparTextos, type AlteracaoFicha, type ConflitoFicha, type FichaJson, type ListasAntigas, type PassoDaFicha } from '@/lib/fichaMescla';

export type SituacaoGravacao = 'salvo' | 'pendente' | 'salvando' | 'falhou';
export type RespostaDaMescla = { ficha: FichaJson; updated_at?: string | null; conflitos?: ConflitoFicha[] };
/** O que não subiu até a saída, com o que já tinha sido mandado para o mesmo lugar e ficou sem resposta. */
export type Pendente = AlteracaoFicha & { enviados?: AlteracaoFicha[] };

export type OpcoesDoGravador = {
  base: FichaJson;
  /** A ficha como está na tela agora, no formato do banco. */
  lerTela: () => FichaJson;
  /** Condições e medicamentos lidos do formato antigo do JSON. */
  lerAntigas: (ficha: FichaJson) => ListasAntigas;
  gravar: (alteracoes: AlteracaoFicha[]) => Promise<RespostaDaMescla>;
  /** Põe na tela a ficha que ficou valendo. */
  mostrar: (ficha: FichaJson) => void;
  aoMudarSituacao: (situacao: SituacaoGravacao, erro?: unknown) => void;
  aoConflitar: (conflitos: ConflitoFicha[]) => void;
  /** Recusa que repetir não resolve (sem permissão, modo de consulta): espera a pessoa agir. */
  valeRepetir: (erro: unknown) => boolean;
  espera?: number;
  limite?: number;
  novasTentativas?: number[];
  /** Mandado pela tela de antes, desta mesma pessoa, e ainda sem resposta. */
  enviados?: AlteracaoFicha[];
};

export type GravadorDaFicha = ReturnType<typeof criarGravador>;

/**
 * Duas pessoas mudaram a mesma parte. Dente não dá para juntar: fica o que já está no banco. O resto não se escolhe
 * entre um e outro, fica o das duas: os textos, e as condições e medicamentos (que no formato antigo da ficha vão
 * inteiros na primeira gravação, e ali pode estar uma alergia).
 */
function juntar(ficha: FichaJson, caminho: PassoDaFicha[], antes: unknown, deles: unknown, minha: unknown) {
  const parte = caminho.length === 1 ? caminho[0] : null;
  const texto = (valor: unknown) => (typeof valor === 'string' ? valor : '');
  const lista = (valor: unknown) => (Array.isArray(valor) ? valor : []);
  if (parte === 'texto_livre' || parte === 'anamnese') ficha[parte] = juntarTextos(texto(antes), texto(deles), texto(minha));
  if (parte === 'condicoes' || parte === 'medicamentos') ficha[parte] = limparTextos([...lista(deles), ...lista(minha)]);
}

type Lugar = { caminho: PassoDaFicha[] };
const noMesmoLugar = (a: Lugar) => (b: Lugar) => igual(a.caminho, b.caminho);
/** O valor que cada envio deixaria naquele lugar. */
const valoresDe = (enviados: AlteracaoFicha[]) => enviados.map((a) => (a.remover ? null : a.valor));

/**
 * O texto de onde a outra pessoa partiu: o que esta tela mandou e ficou sem resposta, se o dela começa por ele; senão,
 * o que a tela tinha antes. Com o ponto de partida errado, o mesmo trecho sairia duas vezes.
 */
function deOndePartiu(antes: unknown, atual: unknown, enviados: unknown[]): unknown {
  const nosso = enviados.filter((v): v is string => typeof v === 'string' && v !== '' && typeof atual === 'string' && atual.startsWith(v));
  return nosso.length ? nosso.reduce((a, b) => (b.length > a.length ? b : a)) : antes;
}

/** Põe sobre a ficha recém-lida o que não subiu na última saída. */
export function retomar(ficha: FichaJson, pendentes: Pendente[]): { ficha: FichaJson; conflitos: ConflitoFicha[] } {
  const primeira = aplicarAlteracoes(ficha, pendentes);
  const enviadosPara = (c: ConflitoFicha) => valoresDe(pendentes.find(noMesmoLugar(c))?.enviados ?? []);
  // O que está no banco é o que esta mesma pessoa mandou: vale o que ela deixou por último.
  const nossos = primeira.conflitos.filter((c) => enviadosPara(c).some((v) => igual(v, c.atual)));
  const refeitas = nossos.map((c) => ({ ...pendentes.find(noMesmoLugar(c))!, esperado: c.atual }));
  const nova = { ...aplicarAlteracoes(primeira.ficha, refeitas).ficha };
  const conflitos = primeira.conflitos.filter((c) => !nossos.includes(c));
  for (const c of conflitos) {
    const minha = pendentes.find(noMesmoLugar(c));
    juntar(nova, c.caminho, deOndePartiu(minha?.esperado, c.atual, enviadosPara(c)), c.atual, minha?.valor);
  }
  return { ficha: nova, conflitos };
}

/** Horas sem internet somam muitas tentativas: bastam as últimas. */
const ENVIOS_LEMBRADOS = 60;

export function criarGravador(opcoes: OpcoesDoGravador) {
  const { espera = 800, limite = 5000, novasTentativas = [2000, 5000, 15000, 30000] } = opcoes;
  let base = opcoes.base;
  let lerTela = opcoes.lerTela;
  let sujo = false;
  let sujoDesde = 0;
  let falhas = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let emCurso: Promise<boolean> | null = null;
  let encerrado = false;
  let assumido = false;
  let ultimoErro: unknown = null;
  let gravacoes = 0;
  /** Mandado e sem resposta (a internet caiu no meio, o celular suspendeu a página): pode ter entrado no banco ou não. */
  let semResposta: AlteracaoFicha[] = opcoes.enviados ?? [];

  function porGravar(): AlteracaoFicha[] {
    const tela = lerTela();
    const saida = diferencas(base, tela, opcoes.lerAntigas(base));
    // Mandado sem resposta e desfeito na tela: para a base não mudou nada, mas no banco pode estar lá.
    for (const { esperado: _esperado, ...mandada } of semResposta) {
      const seEntrou = aplicarAlteracoes(base, [mandada]).ficha;
      for (const a of diferencas(seEntrou, tela, opcoes.lerAntigas(seEntrou)).filter(noMesmoLugar(mandada))) {
        // Lista de textos inclui e retira quantas vezes for preciso; o resto tem um valor só.
        if (!saida.some((x) => (a.incluir ? igual(x, a) : noMesmoLugar(a)(x)))) saida.push(a);
      }
    }
    return saida;
  }

  function porEntregar(): Pendente[] {
    return porGravar().map((a) => {
      const enviados = semResposta.filter(noMesmoLugar(a));
      return enviados.length ? { ...a, enviados } : a;
    });
  }

  function parar() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function agendar(ms: number) {
    parar();
    timer = setTimeout(() => { void descarregar(); }, ms);
  }

  /** A tela mudou. Grava depois de uma pausa curta; quem não para de mexer é gravado a cada `limite`. */
  function mudou() {
    if (encerrado) return;
    if (!sujo) sujoDesde = Date.now();
    sujo = true;
    if (!emCurso) opcoes.aoMudarSituacao('pendente');
    agendar(Math.max(0, Math.min(espera, sujoDesde + limite - Date.now())));
  }

  /**
   * Troca a base pela ficha que veio do banco, sem perder o que a pessoa mudou e ainda não subiu. `respondeu`: é a
   * resposta de uma gravação, e nela já está o que tiver entrado das anteriores.
   */
  function receber(ficha: FichaJson, minhas: AlteracaoFicha[], conflitosDoBanco: ConflitoFicha[], respondeu: boolean) {
    const agora = lerTela();
    const emConflito = (a: AlteracaoFicha) => conflitosDoBanco.some((c) => igual(c.caminho, a.caminho));
    const aplicado = aplicarAlteracoes(ficha, minhas.filter((a) => !emConflito(a)));
    const todos = [...conflitosDoBanco, ...aplicado.conflitos];
    const enviadosPara = (c: ConflitoFicha) => valoresDe(semResposta.filter(noMesmoLugar(c)));
    // Conflito com o que esta mesma tela mandou não é de outra pessoa: vale o que está na tela, por cima do nosso.
    const daTela = diferencas(ficha, agora, opcoes.lerAntigas(ficha));
    const nossos = todos.filter((c) => enviadosPara(c).some((v) => igual(v, c.atual)));
    const nova = { ...aplicarAlteracoes(aplicado.ficha, daTela.filter((a) => nossos.some(noMesmoLugar(a)))).ficha };
    // O que já está no banco como na tela não tem o que decidir.
    const conflitos = todos.filter((c) => !nossos.includes(c) && daTela.some(noMesmoLugar(c)));
    // O que foi juntado volta a ser gravado.
    for (const c of conflitos) {
      const parte = c.caminho[0] as string;
      juntar(nova, c.caminho, deOndePartiu(base[parte], c.atual, enviadosPara(c)), c.atual, agora[parte]);
    }
    base = ficha;
    if (respondeu) semResposta = [];
    // Depois da saída não há tela: vale esta ficha, com o que a outra pessoa gravou. A foto antiga desfaria o dela.
    if (encerrado) lerTela = () => ({ ...nova, ...opcoes.lerAntigas(nova) });
    else if (diferencas(nova, agora, opcoes.lerAntigas(nova)).length) opcoes.mostrar(nova);
    if (conflitos.length) opcoes.aoConflitar(conflitos);
    if (porGravar().length) {
      if (!sujo) sujoDesde = Date.now();
      sujo = true;
    }
  }

  async function enviar(): Promise<boolean> {
    const alteracoes = porGravar();
    sujo = false;
    if (!alteracoes.length) {
      opcoes.aoMudarSituacao('salvo');
      return true;
    }
    // Como o banco deve ficar se ninguém mais mexer. O que a tela tiver de diferente disto na volta foi mudado enquanto a gravação ia.
    const esperada = aplicarAlteracoes(base, alteracoes).ficha;
    const jaMandado = semResposta;
    semResposta = [...jaMandado, ...alteracoes.filter((a) => !jaMandado.some((x) => igual(x, a)))].slice(-ENVIOS_LEMBRADOS);
    opcoes.aoMudarSituacao('salvando');
    try {
      const resposta = await opcoes.gravar(alteracoes);
      falhas = 0;
      gravacoes += 1;
      receber(resposta.ficha, diferencas(esperada, lerTela(), opcoes.lerAntigas(esperada)), resposta.conflitos ?? [], true);
      opcoes.aoMudarSituacao(sujo ? 'pendente' : 'salvo');
      if (sujo && !encerrado) agendar(espera);
      return true;
    } catch (erro) {
      ultimoErro = erro;
      // Erro com código é o banco dizendo que não gravou. Sem código, a resposta é que não chegou.
      if ((erro as { code?: unknown } | null)?.code) semResposta = jaMandado;
      if (!sujo) sujoDesde = Date.now();
      sujo = true;
      opcoes.aoMudarSituacao('falhou', erro);
      if (!encerrado && opcoes.valeRepetir(erro)) agendar(novasTentativas[Math.min(falhas, novasTentativas.length - 1)]);
      falhas += 1;
      return false;
    }
  }

  /** Grava já. Devolve se está tudo no banco. */
  async function descarregar(): Promise<boolean> {
    parar();
    // Laço: outra chamada que esperava a mesma gravação pode já ter começado a próxima.
    while (emCurso) await emCurso;
    // Assumida por outra tela enquanto esperava: quem grava daqui em diante é ela.
    if (!sujo || assumido) return !sujo;
    parar();
    emCurso = enviar().finally(() => { emCurso = null; });
    return emCurso;
  }

  return {
    mudou,
    descarregar,
    /**
     * A pessoa voltou para a tela: confere se outra mudou a ficha enquanto isso. Leitura pedida antes de uma gravação
     * que já terminou não entra: apagaria da tela o que acabou de ser salvo, e a resposta da gravação já trouxe o que
     * havia no banco. `false` = há uma gravação no caminho, e a leitura não pôde entrar.
     */
    async conferir(reler: () => Promise<FichaJson>): Promise<boolean> {
      const antes = gravacoes;
      const ficha = await reler();
      if (encerrado || gravacoes !== antes) return true;
      if (emCurso) return false;
      receber(ficha, porGravar(), [], false);
      if (sujo) agendar(espera);
      return true;
    },
    /**
     * A pessoa saiu da ficha ou trocou de paciente. Fotografa a tela agora (o odontograma é
     * limpo logo depois) e termina de gravar por trás. Devolve o que não conseguiu gravar; o motivo está em `erro()`.
     */
    async encerrar(pausas: number[] = [1500, 4000, 8000]): Promise<Pendente[]> {
      encerrado = true;
      parar();
      if (!sujo && !emCurso) return [];
      const foto = lerTela();
      lerTela = () => foto;
      sujo = true;
      for (let i = 0; !assumido; i += 1) {
        const subiu = await descarregar();
        // Subiu e ainda há o que gravar: textos de duas pessoas que acabaram de ser juntados.
        if (subiu && !sujo) return [];
        if (i >= pausas.length || (!subiu && !opcoes.valeRepetir(ultimoErro))) return porEntregar();
        if (!subiu) await new Promise((resolve) => setTimeout(resolve, pausas[i]));
      }
      return [];
    },
    erro: () => ultimoErro,
    /** A mesma ficha foi aberta de novo antes de a saída terminar: quem abriu leva o que faltava gravar. */
    entregar(): Pendente[] {
      assumido = true;
      parar();
      return porEntregar();
    },
    temPendencia: () => sujo || emCurso !== null,
  };
}
