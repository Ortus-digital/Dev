import { api, type Resposta } from '@/lib/api';
import { dados as tabelas } from '@/lib/local/consulta';
import { fraseDeErro } from '@/lib/fraseDeErro';

/**
 * Convites de equipe entre redes.
 *
 * Convidar, confirmar, responder e cancelar são rotas da API (api/src/equipe),
 * que chamam a função do banco com a identidade da pessoa. O que dá errado
 * chega aqui como exceção, com o código e a frase do banco.
 */

export type ConviteStatus = 'pendente' | 'aceito' | 'recusado' | 'cancelado' | 'expirado';

export type ConviteClinica = {
    id: number | string;
    nome: string;
};

export type ConviteEquipe = {
    id: number;
    rede_id: string | null;
    clinica_ids: Array<number | string>;
    convidado_user_id: string | null;
    convidado_profissional_id: number | string | null;
    convidado_email: string;
    convidado_nome: string | null;
    convidante_profissional_id: number | string | null;
    convidante_nome: string | null;
    cargo: string | null;
    mensagem: string | null;
    status: ConviteStatus;
    criado_em: string;
    respondido_em: string | null;
    expires_at: string;
};

export type MeuConvite = {
    id: number;
    status: ConviteStatus;
    criado_em: string;
    expires_at: string;
    convidante_nome: string | null;
    cargo: string | null;
    mensagem: string | null;
    clinicas: ConviteClinica[];
    rede_nome: string | null;
};

export type ConviteEnviado = {
    id: number;
    rede_id: string | null;
    clinicas: Array<number | string>;
};

export type ConviteRespondido = {
    status: 'aceito' | 'recusado';
    clinicas?: Array<number | string>;
};

export type ConviteCancelado = {
    status: 'cancelado';
};

export type EnviarConviteParams = {
    email: string;
    clinicaIds: number[];
    cargo?: string | null;
    mensagem?: string | null;
};

function lerErro(error: unknown): { message: string; code?: string } {
    const { message, code } = (error && typeof error === 'object' ? error : {}) as { message?: unknown; code?: unknown };
    return { message: typeof message === 'string' ? message.trim() : '', code: typeof code === 'string' ? code : undefined };
}

/** A resposta da rota, ou a exceção que as telas esperam. */
async function exigir<T>(pedido: Promise<Resposta<T>>): Promise<T> {
    const { data, error } = await pedido;
    if (error) throw error;
    return data as T;
}

/** O e-mail ainda não tem conta no Ortus: em vez de convidar, cadastra. */
export function conviteErroSemConta(error: unknown): boolean {
    return lerErro(error).code === 'P0002';
}

/**
 * A frase para a tela. As regras do convite chegam escritas para pessoas, com o código das regras do Ortus; o resto
 * (rede, sessão, erro do banco) vira a frase de sempre ou a da tela, nunca o texto cru.
 */
export function mensagemErroConvite(error: unknown, fallback = 'Não foi possível concluir a operação com convites.'): string {
    const { message, code } = lerErro(error);
    // P0002 é o "não encontrado" das funções de convite: também é regra.
    return fraseDeErro({ message, code: code === 'P0002' ? 'P0001' : code }, fallback);
}

export function enviarConviteEquipe({ email, clinicaIds, cargo, mensagem }: EnviarConviteParams): Promise<ConviteEnviado> {
    return exigir(api.post<ConviteEnviado>('/equipe/convites', { email, clinicas: clinicaIds, cargo, mensagem }));
}

export type AvisoPorEmail = { enviado: boolean; erro?: string };

/**
 * Pede ao servidor o e-mail do convite ('convite') ou do aceite ('aceito').
 * Nunca lança: o convite já está gravado. Sem o e-mail a pessoa não tem o link
 * que libera a resposta, então quem convidou precisa saber: `enviado: false`
 * vem com o que fazer.
 */
export async function avisarConvitePorEmail(conviteId: number, evento: 'convite' | 'aceito'): Promise<AvisoPorEmail> {
    const { data, error } = await api.post<AvisoPorEmail>('/convites/notificar', { conviteId, evento });
    if (error) return { enviado: false, erro: error.code ? fraseDeErro(error, 'O servidor não confirmou o envio.') : error.message };
    return data?.enviado === true ? { enviado: true } : { enviado: false, erro: data?.erro || 'O servidor não confirmou o envio.' };
}

/** Chegou pelo link do e-mail: prova que quem responde lê a caixa de entrada do convidado. */
export async function confirmarConvitePorEmail(id: number, chave: string): Promise<void> {
    await exigir(api.post(`/equipe/convites/${id}/confirmar`, { chave }));
}

export function responderConviteEquipe(id: number, aceitar: boolean): Promise<ConviteRespondido> {
    return exigir(api.post<ConviteRespondido>(`/equipe/convites/${id}/responder`, { aceitar }));
}

export function cancelarConviteEquipe(id: number): Promise<ConviteCancelado> {
    return exigir(api.post<ConviteCancelado>(`/equipe/convites/${id}/cancelar`));
}

function normalizarStatus(valor: unknown): ConviteStatus {
    return valor === 'pendente' || valor === 'aceito' || valor === 'recusado' || valor === 'cancelado' || valor === 'expirado'
        ? valor
        : 'pendente';
}

/** Convites recebidos pela pessoa logada (sem resposta e respondidos). */
export async function listarMeusConvites(): Promise<MeuConvite[]> {
    const data = await exigir(api.get<MeuConvite[]>('/equipe/convites/recebidos'));
    return (data || []).map((row) => ({ ...row, status: normalizarStatus(row.status), clinicas: Array.isArray(row.clinicas) ? row.clinicas : [] }));
}

function normalizarConvitesEquipe(data: unknown): ConviteEquipe[] {
    if (!Array.isArray(data)) return [];
    return (data as ConviteEquipe[]).map((row) => ({
        ...row,
        clinica_ids: Array.isArray(row.clinica_ids) ? row.clinica_ids : [],
        status: normalizarStatus(row.status),
        convidado_email: row.convidado_email || '',
    }));
}

/** Convites enviados para estas clínicas, ou para todas (a visão de quem administra). */
export async function listarConvitesEquipe(clinicaIds: number[], opts?: { todas?: boolean }): Promise<ConviteEquipe[]> {
    const ids = Array.from(new Set(clinicaIds.filter((id) => Number.isFinite(id))));
    if (!opts?.todas && ids.length === 0) return [];
    let consulta = tabelas.from('convites_equipe').select('*');
    if (!opts?.todas) consulta = consulta.overlaps('clinica_ids', ids);
    const { data, error } = await consulta.order('criado_em', { ascending: false }).limit(50);
    if (error) throw error;
    return normalizarConvitesEquipe(data);
}

export function obterStatusConvite(convite: Pick<MeuConvite, 'status' | 'expires_at'>): ConviteStatus {
    if (convite.status !== 'pendente') return convite.status;
    const expiraEm = new Date(convite.expires_at).getTime();
    return Number.isFinite(expiraEm) && expiraEm <= Date.now() ? 'expirado' : 'pendente';
}

export function rotuloStatusConvite(status: ConviteStatus): string {
    switch (status) {
        case 'aceito': return 'Aceito';
        case 'recusado': return 'Recusado';
        case 'cancelado': return 'Cancelado';
        case 'expirado': return 'Expirado';
        default: return 'Pendente';
    }
}

export function formatarDataConvite(valor: string | null | undefined, comHora = false): string {
    if (!valor) return '—';
    const data = new Date(valor);
    if (Number.isNaN(data.getTime())) return '—';
    return data.toLocaleString('pt-BR', comHora
        ? { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function nomesClinicasConvite(clinicas: ConviteClinica[] | null | undefined): string {
    if (!clinicas || clinicas.length === 0) return 'Unidade não informada';
    const nomes = clinicas.map((clinica) => (clinica.nome || '').trim()).filter(Boolean);
    return nomes.length > 0 ? nomes.join(', ') : 'Unidade não informada';
}
