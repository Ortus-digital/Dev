export type RespostaRapida = { id: string; nome: string; corpo: string };

/** Chave em `configuracoes_clinica`. Gravada por qualquer pessoa com acesso à tela (RLS em 20261230_whatsapp_conversa). */
export const CHAVE_RESPOSTAS_RAPIDAS_WHATSAPP = 'whatsapp_respostas_rapidas';

export const RESPOSTAS_RAPIDAS_PADRAO: RespostaRapida[] = [
  { id: 'rapida_ola', nome: 'Olá', corpo: 'Olá {{paciente_nome}}! Aqui é da {{clinica_nome}}. Como posso ajudar?' },
  { id: 'rapida_confirmar', nome: 'Confirmar', corpo: 'Olá {{paciente_nome}}! Podemos confirmar sua consulta na {{clinica_nome}}?' },
  { id: 'rapida_lembrete', nome: 'Lembrete', corpo: 'Oi {{paciente_nome}}, passando para lembrar da sua consulta na {{clinica_nome}}. Se precisar remarcar, é só responder por aqui.' },
  { id: 'rapida_chegou', nome: 'Chegou a vez', corpo: '{{paciente_nome}}, sua vez chegou. Estamos te aguardando na recepção da {{clinica_nome}}.' },
  { id: 'rapida_obrigado', nome: 'Obrigado', corpo: 'Obrigado, {{paciente_nome}}! Qualquer dúvida, a {{clinica_nome}} está à disposição.' },
];

/**
 * Lista salva pela clínica. Sem nada salvo, valem as respostas padrão; lista
 * salva, mesmo vazia, é o que a clínica escolheu (ela pode ter apagado todas).
 */
export function normalizarRespostasRapidas(valor: unknown): RespostaRapida[] {
  if (valor == null) return RESPOSTAS_RAPIDAS_PADRAO;
  if (!Array.isArray(valor)) return RESPOSTAS_RAPIDAS_PADRAO;
  return valor
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item, i) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `rapida_${i + 1}`,
      nome: typeof item.nome === 'string' ? item.nome.trim().slice(0, 60) : '',
      corpo: typeof item.corpo === 'string' ? item.corpo.trim().slice(0, 4000) : '',
    }))
    .filter((item) => item.nome && item.corpo);
}
