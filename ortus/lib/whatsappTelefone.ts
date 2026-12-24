/**
 * Número para o WhatsApp, só com dígitos e com o código do país; null se não
 * parecer telefone. Quem decide se falta o 55 é o tamanho: 10 ou 11 dígitos é
 * número daqui com DDD, mesmo quando o DDD é 55 (oeste gaúcho). Com + ou 00 na
 * frente vale o código do país que foi escrito.
 * A mesma regra está em services/whatsapp/lib/regras.mjs (o serviço não importa .ts).
 */
export function numeroWhatsapp(telefone: string | null | undefined): string | null {
  const texto = String(telefone || '').trim();
  let digitos = texto.replace(/\D/g, '');
  let comPais = texto.startsWith('+');
  if (digitos.startsWith('00')) {
    digitos = digitos.slice(2);
    comPais = true;
  }
  // Zero do interurbano, com ou sem o número da operadora: (011) e 0 15 11.
  if (digitos.startsWith('0') && (digitos.length === 13 || digitos.length === 14)) digitos = digitos.slice(3);
  else if (digitos.startsWith('0') && (digitos.length === 11 || digitos.length === 12)) digitos = digitos.slice(1);
  const curto = digitos.length === 10 || digitos.length === 11;
  // "+55 99999-1234" tem o tamanho de um número com DDD: é o DDD 55 escrito com o sinal.
  if (curto && (!comPais || digitos.startsWith('55'))) digitos = `55${digitos}`;
  if (digitos.startsWith('0') || digitos.length < (comPais ? 8 : 12) || digitos.length > 15) return null;
  return digitos;
}

/** O número do jeito que fica guardado para o serviço mandar depois: o de outro país leva o +, senão ganharia o 55. */
export function telefoneParaMandar(telefone: string | null | undefined): string | null {
  const numero = numeroWhatsapp(telefone);
  if (!numero) return null;
  return numero.startsWith('55') ? numero : `+${numero}`;
}

/**
 * Chave para comparar telefones: DDD + últimos 8 dígitos.
 * O WhatsApp às vezes guarda celulares sem o 9 inicial, então o número completo não bate.
 */
export function chaveTelefone(telefone: string | null | undefined): string | null {
  // Campo com dois telefones não vira número para mandar, mas ainda serve para comparar.
  const digitos = numeroWhatsapp(telefone)?.replace(/^55/, '') ?? String(telefone || '').replace(/\D/g, '');
  if (digitos.length < 10) return null;
  return `${digitos.slice(0, 2)}${digitos.slice(-8)}`;
}

/**
 * Link que abre a conversa no WhatsApp do próprio aparelho (wa.me). É a saída
 * para quando o WhatsApp do Ortus não existe neste acesso.
 */
export function linkWhatsappDoAparelho(telefone: string | null | undefined, texto?: string | null): string | null {
  const numero = numeroWhatsapp(telefone);
  if (!numero) return null;
  return `https://wa.me/${numero}${texto ? `?text=${encodeURIComponent(texto)}` : ''}`;
}

export function formatarTelefone(telefone: string | null | undefined): string {
  const texto = String(telefone || '').trim();
  let digitos = texto.replace(/\D/g, '');
  // Número de outro país aparece como foi escrito.
  if (texto.startsWith('+') && !digitos.startsWith('55')) return texto;
  if (digitos.length >= 12 && digitos.startsWith('55')) digitos = digitos.slice(2);
  if (digitos.length === 11) return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 7)}-${digitos.slice(7)}`;
  if (digitos.length === 10) return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 6)}-${digitos.slice(6)}`;
  return telefone || '';
}
