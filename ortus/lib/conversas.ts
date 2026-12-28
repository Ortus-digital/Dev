/**
 * Conversas da equipe e com o suporte da Ortus (navegador).
 *
 * Tudo vai à API, nunca ao banco local do desktop: chat só faz sentido com
 * internet. Sem conexão, as telas avisam. Quem vê o quê é o banco que decide
 * (migration 20261201_conversas); aqui só há o pedido e a frase do erro.
 */
import { api, type Resposta } from '@/lib/api';
import { naoLidaPelaClinica, type Canal, type ConversaSuporte, type MensagemEquipe, type MensagemSuporte } from '@/lib/conversasRegras';
import { fraseDeErro } from '@/lib/fraseDeErro';

export * from '@/lib/conversasRegras';

export function semInternet(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function falha(e: unknown, padrao: string): Error {
  if (semInternet()) return new Error('Sem internet: as conversas voltam quando a conexão voltar.');
  return new Error(fraseDeErro(e, padrao));
}

async function ler<T>(pedido: Promise<Resposta<T>>, padrao: string): Promise<T> {
  const { data, error } = await pedido;
  if (error) throw falha(error, padrao);
  return data;
}

/** As de depois de um instante, ou as de antes. */
const recorte = (desde?: string | null, antes?: string | null) =>
  (desde ? `?desde=${encodeURIComponent(desde)}` : antes ? `?antes=${encodeURIComponent(antes)}` : '');

// ------------------------------------------------------------------ equipe

export function listarCanais(clinicaId: number): Promise<Canal[]> {
  return ler(api.get<Canal[]>(`/conversas/canais?clinica=${clinicaId}`), 'Não foi possível carregar os canais.');
}

export async function criarCanal(clinicaId: number, nome: string): Promise<Canal> {
  const { data, error } = await api.post<Canal>('/conversas/canais', { clinica_id: clinicaId, nome: nome.trim() });
  if (error?.code === '23505') throw new Error('Já existe um canal com esse nome.');
  if (error) throw falha(error, 'Não foi possível criar o canal.');
  return data;
}

export async function arquivarCanal(id: string): Promise<void> {
  await ler(api.post(`/conversas/canais/${id}/arquivar`), 'Não foi possível arquivar o canal.');
}

/** As últimas mensagens do canal, da mais antiga para a mais nova: todas, só as de depois de um instante ou só as de antes. */
export function listarMensagens(canalId: string, desde?: string | null, antes?: string | null): Promise<MensagemEquipe[]> {
  return ler(api.get<MensagemEquipe[]>(`/conversas/canais/${canalId}/mensagens${recorte(desde, antes)}`), 'Não foi possível carregar as mensagens.');
}

export function enviarMensagem(canalId: string, texto: string): Promise<MensagemEquipe> {
  return ler(api.post<MensagemEquipe>(`/conversas/canais/${canalId}/mensagens`, { texto: texto.trim() }), 'Não foi possível enviar a mensagem.');
}

export async function apagarMensagem(id: string): Promise<void> {
  await ler(api.apagar(`/conversas/mensagens/${id}`), 'Não foi possível apagar a mensagem.');
}

export async function marcarCanalLido(canalId: string): Promise<void> {
  await api.post(`/conversas/canais/${canalId}/lido`);
}

/** Não lidas por canal da clínica (as próprias mensagens não contam). */
export async function naoLidasPorCanal(clinicaId: number): Promise<Map<string, number>> {
  const linhas = await ler(api.get<{ canal_id: string; nao_lidas: number }[]>(`/conversas/nao-lidas?clinica=${clinicaId}`), 'Não foi possível contar as mensagens novas.');
  return new Map(linhas.map((l) => [l.canal_id, l.nao_lidas]));
}

// ----------------------------------------------------------------- suporte

/** Abre (ou devolve) a conversa da clínica com o suporte da Ortus. */
export async function abrirSuporte(clinicaId: number): Promise<string> {
  return (await ler(api.post<{ id: string }>('/suporte/abrir', { clinica_id: clinicaId }), 'Não foi possível abrir a conversa com o suporte.')).id;
}

export function listarMensagensSuporte(conversaId: string, desde?: string | null, antes?: string | null): Promise<MensagemSuporte[]> {
  return ler(api.get<MensagemSuporte[]>(`/suporte/conversas/${conversaId}/mensagens${recorte(desde, antes)}`), 'Não foi possível carregar a conversa.');
}

/** Envia ao suporte. Clínica, lado e autor são definidos pelo banco, nunca pelo navegador. */
export async function enviarMensagemSuporte(conversaId: string, texto: string): Promise<MensagemSuporte> {
  const mensagem = await ler(api.post<MensagemSuporte>(`/suporte/conversas/${conversaId}/mensagens`, { texto: texto.trim() }), 'Não foi possível enviar a mensagem.');
  // Do lado da clínica, pede para avisar a Ortus: só sai e-mail se ninguém estiver olhando. Se este pedido se perder, a
  // rotina do servidor avisa depois; a mensagem já está gravada.
  if (mensagem.lado === 'clinica') void api.post('/suporte/avisar', { conversaId });
  return mensagem;
}

export async function marcarSuporteLido(conversaId: string): Promise<void> {
  await api.post(`/suporte/conversas/${conversaId}/lida`);
}

/** Lado da Ortus: todas as conversas, da mais recente para a mais antiga. */
export function listarConversasSuporte(): Promise<ConversaSuporte[]> {
  return ler(api.get<ConversaSuporte[]>('/suporte/conversas'), 'Não foi possível carregar as conversas de suporte.');
}

/** Batimento do painel de suporte: avisa ao servidor que alguém da Ortus está olhando. */
export async function baterPresencaSuporte(): Promise<void> {
  await api.post('/suporte/presenca');
}

/** O suporte respondeu e ninguém da clínica leu ainda? Falha de leitura conta como não. */
export async function suporteRespondeu(clinicaId: number): Promise<boolean> {
  const { data } = await api.get<Pick<ConversaSuporte, 'ultima_da_ortus_em' | 'clinica_leu_ate'> | null>(`/suporte/leitura?clinica=${clinicaId}`);
  return data ? naoLidaPelaClinica(data) : false;
}
