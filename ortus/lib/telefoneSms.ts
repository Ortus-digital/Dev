/** O telefone para SMS. Contas puras, para as telas e para a API. */

/** Só os dígitos, sem o zero de discagem na frente ("011 9…"). */
const digitosDe = (telefone: string | null | undefined) => (telefone || '').replace(/\D/g, '').replace(/^0+/, '');

/** Celular brasileiro: DDD e nove dígitos começando em 9. Fixo não recebe SMS. */
export function recebeSms(telefone: string | null | undefined): boolean {
  return /^(?:55)?\d{2}9\d{8}$/.test(digitosDe(telefone));
}

/** "+5511988887777", ou '' quando não parece telefone daqui. */
export function numeroParaSms(telefone: string | null | undefined): string {
  const digitos = digitosDe(telefone);
  if (digitos.startsWith('55') && digitos.length >= 12) return `+${digitos}`;
  return digitos.length >= 10 ? `+55${digitos}` : '';
}
