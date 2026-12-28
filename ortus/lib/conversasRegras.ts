/** Conversas da equipe e com o suporte: os formatos e as contas que servem às telas e à API. Sem rede. */

export type Canal = {
  id: string;
  clinica_id: number;
  nome: string;
  geral: boolean;
  arquivado: boolean;
  created_at: string;
};

export type MensagemEquipe = {
  id: string;
  canal_id: string;
  autor_id: number | null;
  texto: string;
  created_at: string;
  /** Mensagem otimista, ainda não confirmada pelo banco. */
  enviando?: boolean;
};

export type ConversaSuporte = {
  id: string;
  clinica_id: number;
  ultima_mensagem_em: string | null;
  ultima_da_clinica_em: string | null;
  ultima_da_ortus_em: string | null;
  clinica_leu_ate: string | null;
  ortus_leu_ate: string | null;
  clinicas?: { nome?: string | null } | null;
};

export type MensagemSuporte = {
  id: string;
  conversa_id: string;
  lado: 'clinica' | 'ortus';
  autor_nome: string | null;
  autor_user_id: string | null;
  texto: string;
  created_at: string;
  enviando?: boolean;
};

export const TEXTO_MAX = 4000;
/** Mensagens lidas por vez: ao abrir, e a cada "Ver mensagens anteriores". */
export const MENSAGENS_POR_VEZ = 80;

/** Junta as que chegaram às que já estão na tela, sem repetir e em ordem. A que ainda está indo fica no fim. */
export function juntarMensagens<M extends { id: string; created_at: string; enviando?: boolean }>(atuais: M[], novas: M[]): M[] {
  const ids = new Set(novas.map((m) => m.id));
  const gravadas = [...atuais.filter((m) => !m.enviando && !ids.has(m.id)), ...novas];
  gravadas.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  return [...gravadas, ...atuais.filter((m) => m.enviando)];
}

export function naoLidaPelaOrtus(c: Pick<ConversaSuporte, 'ultima_da_clinica_em' | 'ortus_leu_ate'>): boolean {
  return Boolean(c.ultima_da_clinica_em) && (!c.ortus_leu_ate || c.ultima_da_clinica_em! > c.ortus_leu_ate);
}

export function naoLidaPelaClinica(c: Pick<ConversaSuporte, 'ultima_da_ortus_em' | 'clinica_leu_ate'>): boolean {
  return Boolean(c.ultima_da_ortus_em) && (!c.clinica_leu_ate || c.ultima_da_ortus_em! > c.clinica_leu_ate);
}
