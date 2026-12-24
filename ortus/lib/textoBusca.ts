/** Busca por nome, telefone e CPF: o que é igual na tela e no banco. Puro, sem banco. */

const COMBINANTES = /[̀-ͯ]/g;

/** Minúsculas e sem acento: "João" e "joao" são o mesmo texto. Par da função texto_busca do banco. */
export function semAcento(texto: string | null | undefined): string {
  return String(texto || '').normalize('NFD').replace(COMBINANTES, '').toLowerCase();
}

const soDigitos = (texto: string | null | undefined) => String(texto || '').replace(/\D/g, '');

/** Dígitos do termo quando ele parece telefone ou CPF (só números e sinais de máscara), sem o DDI 55. */
export function digitosDaBusca(termo: string): string {
  const limpo = termo.trim();
  if (!/\d/.test(limpo) || !/^[\d\s().+\-/]+$/.test(limpo)) return '';
  const digitos = soDigitos(limpo);
  // DDI: "+55" na frente, ou o número inteiro com ele (55 + DDD + 8 ou 9 dígitos).
  if (digitos.length > 2 && digitos.startsWith('55') && (limpo.startsWith('+') || digitos.length >= 12)) return digitos.slice(2);
  return digitos;
}

/** As palavras digitadas: "maria silva" acha Maria Aparecida Silva. */
export function palavrasDaBusca(termo: string): string[] {
  return termo.trim().split(/\s+/).filter(Boolean).slice(0, 5);
}

/** Texto digitado dentro de um ilike: os curingas viram _ (um caractere qualquer) e o termo continua inteiro. */
export function padraoContem(texto: string): string {
  return `%${texto.replace(/[%_*\\]/g, '_')}%`;
}

export type CamposDaBusca = { nome?: string | null; telefone?: string | null; cpf?: string | null };

/** Nome pelas palavras, em qualquer ordem e sem olhar acento; telefone e CPF só pelos dígitos. */
export function pacienteCombina(p: CamposDaBusca, termo: string): boolean {
  const digitos = digitosDaBusca(termo);
  if (digitos) return soDigitos(p.telefone).includes(digitos) || soDigitos(p.cpf).includes(digitos);
  const nome = semAcento(p.nome);
  return palavrasDaBusca(termo).every((palavra) => nome.includes(semAcento(palavra)));
}
