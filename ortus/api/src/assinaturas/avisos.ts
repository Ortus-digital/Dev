import { avisoSemSentido, mesDaCompetencia, type EstadoAssinatura, type StatusFatura, type TipoDeAviso } from '@/lib/assinaturas';
import {
  emailAcessoBloqueado, emailAcessoReaberto, emailFaturaAtrasada, emailFaturaGerada, type EmailPronto,
} from '../email/modelos';

/** Os e-mails de cobrança (tabela `assinatura_avisos`): o que fazer com cada um que está na fila. Conta pura. */

export const MAX_TENTATIVAS_AVISO = 6;
/** Falta para quem mandar: não é falha do envio, e o e-mail sai assim que o contato for preenchido. O vigia avisa os donos. */
export const SEM_DESTINO = 'sem destinatário: a clínica não tem e-mail de contato nem administrador com login na unidade principal';
export const avisoSemDestino = (erro: string | null | undefined): boolean => Boolean(erro?.startsWith('sem destinatário'));

/** Um aviso reservado, com a situação de agora da clínica e da fatura. */
export type Aviso = {
  id: number;
  tipo: TipoDeAviso;
  tentativas: number;
  erro: string | null;
  rede: string;
  contato_nome: string | null;
  assinatura_status: EstadoAssinatura;
  /** Para quem vai. */
  para: string[];
  // Da fatura; nulos nos avisos que não são de uma.
  fatura_status: StatusFatura | null;
  competencia: string | null;
  vencimento: string | null;
  valor_centavos: number | null;
  dias_de_atraso: number | null;
  bloqueio_em: string | null;
  em_conferencia: boolean;
  em_analise: boolean;
  /** O e-mail de atraso desta mesma fatura também está na fila. */
  tem_o_de_atraso: boolean;
};

export type Decisao =
  | { fazer: 'mandar'; email: EmailPronto }
  /** Perdeu o sentido: sai da fila sem e-mail, dizendo por quê. */
  | { fazer: 'dispensar'; motivo: string }
  /** Volta para a fila como estava. `pendente`: falta algo do nosso lado, e a passada não conta como inteira. */
  | { fazer: 'esperar'; pendente: boolean }
  | { fazer: 'sem_destino' };

/**
 * O que fazer com um aviso agora. Vale a situação de hoje, não a de quando ele
 * nasceu: ele pode sair horas ou dias depois.
 */
export function decidirAviso(a: Aviso, { origem, semComoPagar }: { origem: string; semComoPagar: boolean }): Decisao {
  const motivo = avisoSemSentido(a.tipo, a.fatura_status, a.assinatura_status);
  if (motivo) return { fazer: 'dispensar', motivo };
  const daFatura = a.tipo === 'fatura_gerada' || a.tipo === 'fatura_atrasada';
  if (daFatura && a.em_conferencia) return { fazer: 'dispensar', motivo: 'um pagamento desta fatura está em conferência' };
  if (a.tipo === 'fatura_gerada' && a.tem_o_de_atraso && a.assinatura_status === 'em_atraso') {
    return { fazer: 'dispensar', motivo: 'a fatura venceu antes de o e-mail sair, e vai só o de atraso' };
  }
  // Cartão em análise: se for recusado, o e-mail sai depois; se for aprovado, nem precisa.
  if (daFatura && a.em_analise) return { fazer: 'esperar', pendente: false };
  // O dono mudou o vencimento depois do aviso: espera, porque ela pode vencer de novo.
  if (a.tipo === 'fatura_atrasada' && a.assinatura_status === 'ativa') return { fazer: 'esperar', pendente: false };
  // Gastou as tentativas: só sai se o dono pedir. A que não tinha para quem ir sai quando houver.
  if (a.tentativas >= MAX_TENTATIVAS_AVISO && !avisoSemDestino(a.erro)) return { fazer: 'esperar', pendente: false };
  // Sem como pagar, a fatura também espera: um "Ver e pagar" que não abre só confunde.
  if (daFatura && semComoPagar) return { fazer: 'esperar', pendente: true };
  if (!a.para.length) return { fazer: 'sem_destino' };
  return { fazer: 'mandar', email: emailDoAviso(a, origem) };
}

function emailDoAviso(a: Aviso, origem: string): EmailPronto {
  const { rede } = a;
  const valorCentavos = a.valor_centavos ?? 0;
  const competencia = mesDaCompetencia(a.competencia);
  switch (a.tipo) {
    case 'fatura_gerada':
      return emailFaturaGerada({ nome: a.contato_nome, rede, competencia, valorCentavos, vencimento: a.vencimento ?? '', origem });
    case 'fatura_atrasada':
      return emailFaturaAtrasada({ rede, competencia, valorCentavos, diasAtraso: Math.max(0, a.dias_de_atraso ?? 0), bloqueioEm: a.bloqueio_em, origem });
    case 'acesso_bloqueado':
      return emailAcessoBloqueado({ rede, valorCentavos, origem });
    default:
      return emailAcessoReaberto({ rede, origem });
  }
}
