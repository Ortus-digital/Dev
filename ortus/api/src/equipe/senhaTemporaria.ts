/** Senha de primeiro acesso: sem caracteres que se confundem (0/O, 1/I/l), porque alguém vai digitar à mão. */
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';

export function gerarSenhaTemporaria(tamanho = 10): string {
  const sorteio = new Uint32Array(tamanho);
  globalThis.crypto.getRandomValues(sorteio);
  return Array.from(sorteio, (n) => ALFABETO[n % ALFABETO.length]).join('');
}
