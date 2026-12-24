/** Por onde sai a conversa do WhatsApp: pela tela do Ortus, com o número da clínica, ou pelo WhatsApp do aparelho. */
import { podeAbrir, type Acesso } from '@/lib/acessoModulos';
import { moduleForPath } from '@/lib/permissionPresets';
import { WHATSAPP_ATIVO } from '@/lib/whatsappCliente';

const TELA = '/whatsapp';

/** A tela WhatsApp do Ortus abre para esta pessoa, com esta clínica? Quem não a abre usa o WhatsApp do aparelho. */
export function conversaNoOrtus(acesso: Acesso, clinicaId: number): boolean {
  const modulo = moduleForPath(TELA);
  return WHATSAPP_ATIVO && podeAbrir(acesso, TELA) && (!modulo || !acesso.conhecido || acesso.pode(modulo, clinicaId));
}

export function enderecoDaConversa(com: { telefone: string; clinicaId: number; pacienteId: string; nome?: string | null; texto?: string }): string {
  const params = new URLSearchParams({ telefone: com.telefone, clinica: String(com.clinicaId) });
  if (com.texto) params.set('texto', com.texto);
  if (com.nome?.trim()) params.set('nome', com.nome.trim());
  params.set('paciente', com.pacienteId);
  return `${TELA}?${params.toString()}`;
}
