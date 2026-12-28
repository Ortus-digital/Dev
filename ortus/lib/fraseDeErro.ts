/**
 * Frase para mostrar à pessoa quando uma gravação ou leitura das telas da
 * clínica falha. Só passa o que foi escrito para pessoas: o aviso do modo de
 * consulta ("Assinatura suspensa…") e as regras do Ortus levantadas pelos
 * gatilhos e funções do banco (códigos P0001, 22023 e 42501, em português).
 * Falha de rede, sessão vencida e recusa de permissão viram frase fixa; o
 * resto vira o `padrao` da tela. Texto técnico cru ("TypeError: Failed to
 * fetch", "violates row-level security…") nunca chega à tela.
 */

export const FRASE_MODO_CONSULTA =
  'Assinatura suspensa: o sistema está em modo de consulta. Os dados continuam disponíveis para leitura; para voltar a gravar, regularize o pagamento em Assinatura.';

/** Uma frase só para ler e para gravar: a tela usa algo que o banco ainda não tem. */
export const FRASE_BANCO_DESATUALIZADO =
  'O banco de dados ainda não recebeu a atualização que esta tela usa. Avise o suporte do Ortus.';

const FRASE_SEM_PERMISSAO = 'Você não tem permissão para fazer isso nesta clínica.';

/** Texto que o Postgres escreve sozinho: não é para a pessoa. */
const TECNICO = /row-level security|permission denied|must be owner|violates|constraint|syntax|null value|duplicate key|invalid input|does not exist|[{}]/i;

function partes(erro: unknown): { mensagem: string; codigo: string } {
  if (typeof erro === 'string') return { mensagem: erro.trim(), codigo: '' };
  if (erro && typeof erro === 'object') {
    const alvo = erro as { message?: unknown; code?: unknown };
    return {
      mensagem: typeof alvo.message === 'string' ? alvo.message.trim() : '',
      codigo: typeof alvo.code === 'string' ? alvo.code : '',
    };
  }
  return { mensagem: '', codigo: '' };
}

export function ehModoConsulta(erro: unknown): boolean {
  const { mensagem, codigo } = partes(erro);
  return codigo === 'PT402' || /^Assinatura suspensa/i.test(mensagem);
}

/** Função, tabela, coluna ou ligação que o banco ainda não tem (migration não aplicada). */
export function bancoDesatualizado(erro: unknown): boolean {
  return ['42883', '42703', '42P01', 'sem_ligacao'].includes(partes(erro).codigo);
}

/**
 * O pedido saiu e a resposta não chegou (internet caiu, servidor reiniciou): pode ter gravado ou não, e tocar de novo
 * não pode gravar em dobro. Com qualquer outro código, alguém respondeu que não gravou.
 */
export function ficouSemResposta(erro: unknown): boolean {
  return ['', 'rede', 'sem_resposta'].includes(partes(erro).codigo);
}

export function fraseDeErro(erro: unknown, padrao: string): string {
  const { mensagem, codigo } = partes(erro);
  if (ehModoConsulta(erro)) return mensagem || FRASE_MODO_CONSULTA;
  if (bancoDesatualizado(erro)) return FRASE_BANCO_DESATUALIZADO;
  if (codigo === 'rede' || /failed to fetch|networkerror|network error|load failed|fetch failed/i.test(mensagem)) {
    return 'Sem conexão com o servidor. Confira a internet e tente de novo.';
  }
  if (codigo === 'sem_login') return 'Sua sessão expirou. Entre de novo para continuar.';
  // Regra do próprio Ortus, escrita para pessoas nos gatilhos e funções do banco.
  if (['P0001', '22023', '42501'].includes(codigo) && mensagem && !TECNICO.test(mensagem)) return mensagem;
  if (codigo === '42501' || /row-level security|permission denied/i.test(mensagem)) return FRASE_SEM_PERMISSAO;
  // Limites das colunas: o campo da tela aceitou mais do que cabe.
  if (codigo === '22001') return 'Um dos textos é longo demais para o campo. Encurte e tente de novo.';
  if (codigo === '22003') return 'Um dos números é grande demais. Confira e tente de novo.';
  return padrao;
}
