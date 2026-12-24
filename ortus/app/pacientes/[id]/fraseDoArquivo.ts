import { fraseDeErro } from '@/lib/fraseDeErro';

/** Texto em português, escrito para a pessoa pela rota de arquivos ou pela própria tela. O do armazenamento vem em inglês. */
const PARA_A_PESSOA = /[à-ú]|arquivo|envio|foto|tipo|tente/i;

/**
 * Falha ao enviar, abrir ou apagar um arquivo. A recusa da rota já diz o motivo certo (grande demais, tipo não
 * permitido, armazenamento cheio), mas vem sem código: sem isto a tela mandaria conferir a internet.
 */
export function fraseDoArquivo(erro: unknown, padrao: string): string {
  const mensagem = erro instanceof Error && !(erro instanceof TypeError) ? erro.message.trim() : '';
  return fraseDeErro(erro, PARA_A_PESSOA.test(mensagem) ? mensagem : padrao);
}
