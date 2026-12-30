import { avisarMudancaNaAssinatura } from '@/lib/assinaturaCliente';
import { login } from '@/lib/login';

export type StatusSessao = 'desconectado' | 'iniciando' | 'qr' | 'conectado' | 'falha' | 'offline';

/** Onde o WhatsApp roda: no aplicativo de computador, num servidor sempre ligado ou em lugar nenhum. */
export type ModoWhatsapp = 'aplicativo' | 'servidor' | 'agente' | 'indisponivel';

export type PausaDoEnvio = 'sem_sinal' | 'sem_nuvem' | 'login' | 'permissao' | 'consulta';

export type Sessao = {
  configurado: boolean;
  modo?: ModoWhatsapp;
  status: StatusSessao;
  qr?: string | null;
  numero?: string | null;
  nome?: string | null;
  erro?: string | null;
  agendador?: boolean;
  /** Caiu e o Ortus está tentando voltar sozinho: a tela não pede o QR. */
  religando?: boolean;
  /** Por que as mensagens automáticas e agendadas estão esperando, mesmo com o WhatsApp conectado. */
  pausa?: PausaDoEnvio | null;
  /** Outro computador (ou o servidor) também manda mensagens desta clínica. */
  outro?: boolean;
  /** Iniciar, ver o QR e desconectar: administrador da clínica que não entrou por convite. */
  podeConectar?: boolean;
  /** Ler as conversas e enviar: o módulo que abre esta tela. */
  podeConversar?: boolean;
  /** No modo agente, se o auxiliar local está conectado ao Ortus agora. */
  agenteConectado?: boolean;
};

export type Conversa = {
  id: string;
  nome: string;
  telefone: string | null;
  grupo: boolean;
  ultima: string;
  ultimaDeMim: boolean;
  em: number;
  naoLidas: number;
  paciente: { id: string; nome: string } | null;
};

export type Citacao = { texto: string; autor?: string | null; deMim?: boolean; tipo?: string };

export type Mensagem = {
  id: string;
  chatId: string;
  deMim: boolean;
  texto: string;
  tipo: string;
  temMidia: boolean;
  arquivo: string | null;
  em: number;
  ack: number | null;
  autor?: string | null;
  /** Mensagem respondida (citação). */
  citacao?: Citacao | null;
  /** Apagada para todos. */
  apagada?: boolean;
};

export type Midia = { mimetype: string; data: string; nome: string | null };

export type PacienteBusca = { id: string; nome: string; telefone: string | null };

export function urlWhatsapp(clinicaId: string, params: Record<string, string> = {}) {
  return `/api/whatsapp?${new URLSearchParams({ clinicaId, ...params }).toString()}`;
}

/** Erro cuja mensagem foi escrita para a tela, pelo servidor ou por estas telas. */
export class ErroWhatsapp extends Error {}

export async function chamarWhatsapp<T = unknown>(caminho: string, corpo?: Record<string, unknown>): Promise<T> {
  const { sessao: session } = await login.sessao();
  let resposta: Response;
  try {
    resposta = await fetch(caminho, {
      method: corpo ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token || ''}`,
      },
      body: corpo ? JSON.stringify(corpo) : undefined,
      cache: 'no-store',
    });
  } catch {
    // O navegador descreve a falha de rede em inglês ("Failed to fetch").
    throw new ErroWhatsapp('Sem conexão com o Ortus. Confira a internet e tente de novo.');
  }
  const dados = await resposta.json().catch(() => ({}));
  // 402 = modo de consulta: a faixa de assinatura confere de novo e aparece na hora.
  if (resposta.status === 402) avisarMudancaNaAssinatura();
  if (!resposta.ok) {
    const erro = (dados as { erro?: unknown }).erro;
    throw new ErroWhatsapp(typeof erro === 'string' && erro ? erro : 'Não foi possível falar com o WhatsApp.');
  }
  return dados as T;
}

/** Só mensagem escrita para a tela aparece. Erro de biblioteca ou do navegador vira o aviso padrão. */
export function mensagemDeErro(err: unknown, padrao: string) {
  return err instanceof ErroWhatsapp && err.message ? err.message : padrao;
}

export function iniciais(nome: string) {
  return nome.trim().split(/\s+/).slice(0, 2).map((parte) => parte[0] || '').join('').toUpperCase() || '?';
}

export function primeiroNome(nome: string | null | undefined) {
  return String(nome || '').trim().split(/\s+/)[0] || '';
}
