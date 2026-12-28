/**
 * Chamada de pacientes na TV (navegador).
 *
 * As chamadas e os links vão direto para o site: é dele que a TV lê, então
 * chamar precisa de internet, inclusive no aplicativo. A preferência (nome ou
 * senha) e os locais ficam em configuracoes_clinica (chave chamada_tv), que
 * sincroniza normalmente.
 */
import { api } from '@/lib/api';
import { carregarConfigComErro, salvarConfig } from '@/lib/configClinica';
import { fraseDeErro } from '@/lib/fraseDeErro';

export type ConfigChamada = {
  /** O que a TV mostra: primeiro nome + inicial ("Maria S.") ou só a senha. */
  mostrar: 'nome' | 'senha';
  /** Locais de atendimento (consultórios, salas, guichês). */
  locais: string[];
  /** Falar a chamada em voz alta nas TVs que têm voz. */
  voz: boolean;
};

export const CONFIG_CHAMADA_PADRAO: ConfigChamada = { mostrar: 'nome', locais: ['Consultório 1', 'Consultório 2'], voz: true };

export type LinkTv = { id: string; nome: string; ativo: boolean; created_at: string; revogado_em: string | null };

export type ChamadaFeita = { id: string; senha: number | null; nome_exibicao: string | null; local: string | null; created_at: string };

/** Erro com a frase pronta para a tela. */
function falha(e: unknown, padrao: string): Error {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return new Error('Sem internet: a chamada na TV precisa de conexão.');
  return new Error(fraseDeErro(e, padrao));
}

/** Lança quando a leitura falha: com o padrão no lugar, Salvar trocaria o que a clínica escolheu, e a TV mostraria nome onde só vale a senha. */
export async function carregarConfigChamada(clinicaId: number): Promise<ConfigChamada> {
  let valor: Partial<ConfigChamada> | null;
  try {
    valor = await carregarConfigComErro<Partial<ConfigChamada> | null>(clinicaId, 'chamada_tv', CONFIG_CHAMADA_PADRAO);
  } catch (e) {
    throw falha(e instanceof Error ? e.cause : e, 'Não foi possível carregar a configuração da chamada na TV. Confira a internet e tente de novo.');
  }
  return {
    mostrar: valor?.mostrar === 'senha' ? 'senha' : 'nome',
    locais: Array.isArray(valor?.locais) ? valor!.locais.filter((l) => typeof l === 'string' && l.trim()).map((l) => l.trim().slice(0, 60)) : CONFIG_CHAMADA_PADRAO.locais,
    voz: valor?.voz !== false,
  };
}

export async function salvarConfigChamada(clinicaId: number, config: ConfigChamada): Promise<void> {
  await salvarConfig(clinicaId, 'chamada_tv', config);
}

/** Chama o paciente de um agendamento (ou um paciente) num local. O nome que a TV mostra é montado pelo banco. */
export async function chamarPaciente(opts: { clinicaId: number; agendamentoId?: number | null; pacienteId?: string | null; local: string | null }): Promise<ChamadaFeita> {
  const { data, error } = await api.post<ChamadaFeita>('/chamadas', {
    clinica_id: opts.clinicaId, agendamento_id: opts.agendamentoId, paciente_id: opts.pacienteId, local: opts.local,
  });
  if (error) throw falha(error, 'Não foi possível chamar o paciente.');
  return data;
}

/** Gera a próxima senha do dia e chama no local escolhido. */
export async function chamarSenha(opts: { clinicaId: number; local: string | null }): Promise<ChamadaFeita> {
  const { data, error } = await api.post<ChamadaFeita>('/chamadas/senha', { clinica_id: opts.clinicaId, local: opts.local });
  if (error) throw falha(error, 'Não foi possível chamar a senha.');
  return data;
}

export async function listarLinksTv(clinicaId: number): Promise<LinkTv[]> {
  const { data, error } = await api.get<LinkTv[]>(`/chamadas/tvs/${clinicaId}`);
  if (error) throw falha(error, 'Não foi possível carregar os links das TVs.');
  return data;
}

/** Cria o link de uma TV. O link completo aparece agora, uma vez: perdeu, crie outro e revogue o antigo. */
export async function criarLinkTv(clinicaId: number, nome: string): Promise<{ link: string; registro: LinkTv }> {
  const { data, error } = await api.post<{ link: string; registro: LinkTv }>('/chamadas/tvs', { clinica_id: clinicaId, nome });
  if (error) throw falha(error, 'Não foi possível criar o link da TV.');
  return data;
}

export async function revogarLinkTv(id: string): Promise<void> {
  const { error } = await api.post(`/chamadas/tvs/${id}/revogar`);
  if (error) throw falha(error, 'Não foi possível revogar o link.');
}

/** Texto que a TV mostra e fala para uma chamada. */
export function textoDaChamada(c: Pick<ChamadaFeita, 'senha' | 'nome_exibicao'>): string {
  if (c.nome_exibicao) return c.nome_exibicao;
  if (c.senha) return `Senha ${String(c.senha).padStart(3, '0')}`;
  return 'Paciente';
}
