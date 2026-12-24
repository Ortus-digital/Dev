import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import type { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { cifrar, decifrar } from '@/lib/cifra';
import { fusoValido } from '@/lib/fuso';
import { horarioOcupado, idDoEvento, type ItemDoGoogle } from '@/lib/googleRegras';
import { ACESSO_GOOGLE_RETIRADO } from '@/lib/googleTextos';
import { emBlocos, lerTudo } from '@/lib/paginar';
import { registrarFalha } from '@/lib/registro';
import { enderecoDeTeste } from '@/lib/servicosExternos';

/**
 * Google Agenda (servidor).
 *
 * - A equipe da Ortus cola o Client ID e o segredo na tela de Integrações
 *   (plataforma_integracoes, segredo cifrado).
 * - Cada profissional conecta a própria agenda (OAuth, refresh token
 *   cifrado em google_conexoes).
 * - O gatilho em agendamentos enche google_fila; processarFilaGoogle cria,
 *   altera ou cancela o evento na agenda de quem atende. O evento leva só o
 *   primeiro nome do paciente e o tipo da consulta, e só vai para quem tem
 *   vínculo com a clínica.
 * - Cada consulta é reservada antes de enviar, e o evento tem um id fixo por
 *   consulta e profissional: rodar duas vezes, ou desligar e ligar a mesma
 *   conta, altera o mesmo evento em vez de criar outro.
 * - lerBloqueiosGoogle lê os compromissos marcados direto no Google e grava
 *   em google_bloqueios (sem título), que a agenda da Ortus respeita. A
 *   leitura é sempre a do período inteiro, com os repetidos abertos dia a dia.
 * - Se o Google falhar, a consulta já está salva no Ortus: o evento fica
 *   "falha" (a agenda avisa) e a fila tenta de novo, com espera crescente.
 * - Quem tira a permissão na conta do Google só volta conectando de novo. Aí
 *   entram na fila as consultas futuras e os eventos que ficaram lá de
 *   consultas que deixaram de valer nesse meio-tempo.
 *
 * Ambiente de teste: Client ID começando com "teste-" usa o Google falso
 * (ORTUS_TESTE_URL_GOOGLE, pela regra de lib/servicosExternos.ts: só fora de
 * produção ou com ORTUS_HOMOLOGACAO=1). Credenciais reais usam o Google de
 * verdade em qualquer ambiente.
 */

type Admin = ReturnType<typeof createSupabaseAdmin>;

export const ESCOPOS = 'openid email https://www.googleapis.com/auth/calendar.events';
const MAX_TENTATIVAS = 8;
/** Enquanto uma execução cuida da consulta, as outras não a veem. Vence sozinha se ela cair no meio. */
const RESERVA_MS = 3 * 60_000;
/** Período lido do Google para os horários ocupados. */
const DIAS_DE_LEITURA = 120;
/** Cookie que prende o consentimento ao navegador que começou a conexão. */
export const COOKIE_ESTADO = 'ortus_google_estado';

export type ConfigGoogle = { ativo: boolean; clientId: string; clientSecret: string | null };

type Enderecos = { auth: string; token: string; revoke: string; userinfo: string; api: string };

export class ErroGoogle extends Error {
  status: number;
  constructor(mensagem: string, status = 0) {
    super(mensagem);
    this.status = status;
  }
}

/** Só a pessoa resolve, conectando de novo: repetir a chamada não muda nada. */
class AcessoRetirado extends ErroGoogle {
  constructor() {
    super(ACESSO_GOOGLE_RETIRADO, 400);
  }
}
/** A pessoa voltou do Google sem marcar a permissão da agenda: a conta liga, mas nenhuma consulta iria para lá. */
export class SemPermissaoDaAgenda extends ErroGoogle {
  constructor() {
    super('Faltou marcar a permissão da agenda na tela do Google.', 403);
  }
}
/** Marca do evento que continua no Google porque a pessoa desligou a conexão. Sai quando ela ligar de novo. */
const FICOU_NO_GOOGLE = 'ficou_no_google';

export function ehClienteDeTeste(clientId: string) {
  return clientId.startsWith('teste-');
}

export function enderecosGoogle(clientId: string): Enderecos {
  if (ehClienteDeTeste(clientId)) {
    const base = enderecoDeTeste('GOOGLE');
    if (!base) throw new ErroGoogle('Client ID de teste só funciona no ambiente de teste.');
    const publica = enderecoDeTeste('GOOGLE_PUBLICA') || base;
    return {
      auth: `${publica}/o/oauth2/v2/auth`,
      token: `${base}/token`,
      revoke: `${base}/revoke`,
      userinfo: `${base}/userinfo`,
      api: `${base}/calendar/v3`,
    };
  }
  return {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    revoke: 'https://oauth2.googleapis.com/revoke',
    userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
    api: 'https://www.googleapis.com/calendar/v3',
  };
}

export function urlDeRetorno(origem: string) {
  return `${origem.replace(/\/$/, '')}/api/google/retorno`;
}

const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');

/** null = ninguém ligou ainda. Lança se o banco não responder: isso não é "desligada". */
export async function carregarConfigGoogle(admin: Admin): Promise<ConfigGoogle | null> {
  const { data, error } = await admin.from('plataforma_integracoes').select('ativo, config, segredo_cifrado').eq('chave', 'google').maybeSingle();
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  if (!data) return null;
  const clientId = String((data.config as { client_id?: string } | null)?.client_id || '').trim();
  let clientSecret: string | null = null;
  try {
    if (data.segredo_cifrado) clientSecret = decifrar(String(data.segredo_cifrado));
  } catch { /* a chave de cifra mudou: fica sem segredo, e o vigia avisa os donos */ }
  return { ativo: Boolean(data.ativo) && Boolean(clientId), clientId, clientSecret };
}

async function configPronta(admin: Admin): Promise<ConfigGoogle> {
  const cfg = await carregarConfigGoogle(admin);
  if (!cfg?.ativo || !temSegredo(cfg)) throw new ErroGoogle('O Google Agenda não está disponível no Ortus agora. Fale com o suporte.');
  return cfg;
}
const temSegredo = (cfg: ConfigGoogle) => Boolean(cfg.clientSecret) || ehClienteDeTeste(cfg.clientId);

async function postForm(url: string, campos: Record<string, string>) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(campos).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const dados = await r.json().catch(() => ({}));
  return { status: r.status, dados: dados as Record<string, unknown> };
}

// --------------------------------------------------------------------- OAuth

/**
 * Começa a conexão: guarda o "state" (só o hash) e devolve o endereço do
 * consentimento. Quem chama põe o `estado` no cookie do navegador
 * (COOKIE_ESTADO): a volta só vale no navegador que começou.
 */
export async function iniciarConexao(admin: Admin, d: { profissionalId: number; usuarioId: string; origem: string; volta?: string }): Promise<{ url: string; estado: string }> {
  const cfg = await configPronta(admin);
  const end = enderecosGoogle(cfg.clientId);
  const estado = randomBytes(32).toString('base64url');
  await admin.from('google_oauth_estados').delete().lt('expira_em', new Date().toISOString());
  const { error } = await admin.from('google_oauth_estados').insert({
    estado_hash: sha256(estado),
    profissional_id: d.profissionalId,
    usuario_id: d.usuarioId,
    volta: d.volta || '/perfil',
  });
  if (error) throw error;
  const url = new URL(end.auth);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', urlDeRetorno(d.origem));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', ESCOPOS);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', estado);
  return { url: url.toString(), estado };
}

/** Volta do Google: troca o código pelo refresh token (cifrado) e põe as consultas futuras na fila. */
export async function concluirConexao(admin: Admin, d: { estado: string; codigo: string; origem: string }) {
  const { data: est, error: erroEstado } = await admin.from('google_oauth_estados').select('*').eq('estado_hash', sha256(d.estado)).maybeSingle();
  if (erroEstado) throw erroEstado;
  const { error: erroUso } = await admin.from('google_oauth_estados').delete().eq('estado_hash', sha256(d.estado));
  if (erroUso) throw erroUso;
  if (!est || new Date(est.expira_em) < new Date()) throw new ErroGoogle('O pedido de conexão expirou. Tente de novo.');
  const cfg = await configPronta(admin);
  const end = enderecosGoogle(cfg.clientId);
  const troca = await postForm(end.token, {
    code: d.codigo,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret || '',
    redirect_uri: urlDeRetorno(d.origem),
    grant_type: 'authorization_code',
  });
  const refresh = String(troca.dados.refresh_token || '');
  const access = String(troca.dados.access_token || '');
  if (troca.status !== 200 || !refresh) throw new ErroGoogle('O Google não liberou o acesso à agenda. Tente de novo.', troca.status);
  // A resposta diz o que a pessoa permitiu. Sem a agenda, a conexão que já funcionava fica como estava.
  const permitido = String(troca.dados.scope || '');
  if (permitido && !permitido.includes('/auth/calendar')) throw new SemPermissaoDaAgenda();

  let email: string | null = null;
  try {
    const r = await fetch(end.userinfo, { headers: { Authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(10_000) });
    if (r.ok) email = String(((await r.json()) as { email?: string }).email || '') || null;
  } catch { /* sem o e-mail a conexão vale do mesmo jeito */ }

  const refreshCifrado = cifrar(refresh);
  const { error } = await admin.from('google_conexoes').upsert({
    profissional_id: est.profissional_id,
    usuario_id: est.usuario_id,
    email_google: email,
    refresh_token_cifrado: refreshCifrado,
    ativo: true,
    sync_token: null,
    ultima_leitura_em: null,
    ultimo_erro: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'profissional_id' });
  if (error) throw error;
  if (access) cacheAcesso.set(chaveDoCache(refreshCifrado), { token: access, expira: Date.now() + 50 * 60_000 });

  // Consultas de agora em diante desse profissional vão para a agenda dele, da mais próxima para a mais distante.
  // Quem chama já manda processar a fila dessas clínicas; o que não couber fica para a rotina rápida.
  const profissionalId = Number(est.profissional_id);
  const linhas: NaFila[] = [];
  try {
    const futuras = await lerTudo<{ id: number; clinica_id: number }>((de, ate) => admin.from('agendamentos')
      .select('id, clinica_id')
      .eq('profissional_id', profissionalId)
      .gte('data_hora', new Date(Date.now() - 86_400_000).toISOString())
      .neq('status', 'cancelado')
      .order('data_hora').order('id').range(de, ate));
    linhas.push(...futuras.map((a) => ({ agendamento_id: a.id, clinica_id: a.clinica_id })), ...(await eventosQueSobraram(admin, profissionalId)));
    for (const bloco of emBlocos(linhas, 200)) {
      const { error: erroFila } = await admin.from('google_fila').insert(bloco);
      if (erroFila) throw erroFila;
    }
  } catch (erro) {
    // A conexão já vale. O que não entrou na fila vai quando a consulta mudar.
    await registrarFalha({ origem: 'google/conectar', extra: { etapa: 'fila' } }, erro);
  }
  return {
    volta: String(est.volta || '/perfil'),
    profissionalId,
    clinicaIds: [...new Set(linhas.map((l) => Number(l.clinica_id)))],
  };
}

type NaFila = { agendamento_id: number; clinica_id: number };

/**
 * Eventos que ficaram na agenda desta pessoa de consultas que, enquanto ela
 * estava desligada, foram canceladas, apagadas, passadas a outro profissional
 * ou são de uma clínica de que ela saiu. Voltam para a fila, que tira cada um.
 * Se ela conectou outra conta do Google, o evento não existe lá e a fila só
 * fecha a linha.
 */
async function eventosQueSobraram(admin: Admin, profissionalId: number): Promise<NaFila[]> {
  const la = await lerTudo<NaFila>((de, ate) => admin.from('google_eventos').select('agendamento_id, clinica_id')
    .eq('profissional_id', profissionalId).not('google_event_id', 'is', null).or(`estado.neq.removido,ultimo_erro.eq.${FICOU_NO_GOOGLE}`)
    .order('agendamento_id').range(de, ate));
  if (!la.length) return [];
  const { data: vinculos, error: erroVinculos } = await admin.from('profissionais_clinicas').select('clinica_id').eq('profissional_id', profissionalId);
  if (erroVinculos) throw erroVinculos;
  const clinicas = new Set((vinculos || []).map((v) => Number(v.clinica_id)));
  const sobras: NaFila[] = [];
  for (const bloco of emBlocos(la, 200)) {
    const ids = bloco.map((e) => e.agendamento_id);
    const { data, error } = await admin.from('agendamentos').select('id, clinica_id').in('id', ids).eq('profissional_id', profissionalId).or('status.is.null,status.neq.cancelado');
    if (error) throw error;
    const valem = new Set((data || []).filter((a) => clinicas.has(Number(a.clinica_id))).map((a) => Number(a.id)));
    const fora = bloco.filter((e) => !valem.has(Number(e.agendamento_id)));
    if (!fora.length) continue;
    const { error: erroMarca } = await admin.from('google_eventos').update({ estado: 'pendente', ultimo_erro: null })
      .eq('profissional_id', profissionalId).in('agendamento_id', fora.map((e) => e.agendamento_id));
    if (erroMarca) throw erroMarca;
    sobras.push(...fora);
  }
  return sobras;
}

export async function desconectar(admin: Admin, profissionalId: number) {
  const { data: con, error } = await admin.from('google_conexoes').select('refresh_token_cifrado').eq('profissional_id', profissionalId).maybeSingle();
  if (error) throw error;
  if (con) {
    cacheAcesso.delete(chaveDoCache(String(con.refresh_token_cifrado)));
    try {
      const cfg = await carregarConfigGoogle(admin);
      if (cfg?.clientId) await postForm(enderecosGoogle(cfg.clientId).revoke, { token: decifrar(String(con.refresh_token_cifrado)) });
    } catch { /* revogar é cortesia: a conexão some daqui de qualquer jeito */ }
  }
  const atualizado_em = new Date().toISOString();
  const passos = [
    () => admin.from('google_bloqueios').delete().eq('profissional_id', profissionalId),
    () => admin.from('google_eventos').update({ estado: 'removido', ultimo_erro: FICOU_NO_GOOGLE, atualizado_em }).eq('profissional_id', profissionalId).neq('estado', 'removido'),
    () => admin.from('google_conexoes').delete().eq('profissional_id', profissionalId),
  ];
  for (const passo of passos) {
    const { error: erro } = await passo();
    if (erro) throw erro;
  }
}

// -------------------------------------------------------------------- tokens

/**
 * Token de acesso guardado por CONEXÃO (resumo do refresh token cifrado), não
 * por profissional: quem desliga e conecta outra conta do Google não reaproveita
 * o token da conta anterior, nem numa cópia deste módulo que não viu o
 * "desligar" (cada rota pode ter a sua).
 */
const cacheAcesso = new Map<string, { token: string; expira: number }>();
const chaveDoCache = (refreshCifrado: string) => sha256(refreshCifrado);

type Conexao = { profissional_id: number; refresh_token_cifrado: string; calendario_id: string; ativo: boolean };

async function tokenDeAcesso(admin: Admin, cfg: ConfigGoogle, con: Conexao, { renovar = false } = {}): Promise<string> {
  const chave = chaveDoCache(con.refresh_token_cifrado);
  const guardado = renovar ? null : cacheAcesso.get(chave);
  if (guardado && guardado.expira > Date.now()) return guardado.token;
  cacheAcesso.delete(chave);
  const r = await postForm(enderecosGoogle(cfg.clientId).token, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret || '',
    refresh_token: decifrar(con.refresh_token_cifrado),
    grant_type: 'refresh_token',
  });
  if (r.status === 400 && r.dados.error === 'invalid_grant') {
    // Só esta conexão: se o profissional já conectou de novo, a nova fica.
    await admin.from('google_conexoes')
      .update({ ativo: false, ultimo_erro: ACESSO_GOOGLE_RETIRADO })
      .eq('profissional_id', con.profissional_id)
      .eq('refresh_token_cifrado', con.refresh_token_cifrado);
    throw new AcessoRetirado();
  }
  const token = String(r.dados.access_token || '');
  if (r.status !== 200 || !token) throw new ErroGoogle(`O Google não renovou o acesso (HTTP ${r.status}).`, r.status);
  cacheAcesso.set(chave, { token, expira: Date.now() + (Number(r.dados.expires_in) || 3600) * 1000 - 120_000 });
  return token;
}

/** Chamada à Calendar API em nome da conexão; com 401 (token velho ou revogado), renova uma vez. */
async function apiDaConexao(admin: Admin, cfg: ConfigGoogle, con: Conexao, metodo: string, caminho: string, corpo?: unknown) {
  const r = await api(cfg, await tokenDeAcesso(admin, cfg, con), metodo, caminho, corpo);
  if (r.status !== 401) return r;
  return api(cfg, await tokenDeAcesso(admin, cfg, con, { renovar: true }), metodo, caminho, corpo);
}

async function api(cfg: ConfigGoogle, token: string, metodo: string, caminho: string, corpo?: unknown) {
  const r = await fetch(`${enderecosGoogle(cfg.clientId).api}${caminho}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const dados = r.status === 204 ? {} : await r.json().catch(() => ({}));
  return { status: r.status, dados: dados as Record<string, unknown> };
}

// --------------------------------------------------------------------- envio

type Agendamento = {
  id: number;
  clinica_id: number;
  profissional_id: number | null;
  data_hora: string;
  duracao_minutos: number | null;
  procedimento: string | null;
  status: string | null;
  tipo_registro: string | null;
  pacientes: { nome?: string | null } | { nome?: string | null }[] | null;
};

/** O evento: primeiro nome e tipo da consulta, sem dado clínico, valor ou telefone. */
export function montarEvento(ag: Pick<Agendamento, 'id' | 'clinica_id' | 'data_hora' | 'duracao_minutos' | 'procedimento' | 'pacientes'>) {
  const pac = Array.isArray(ag.pacientes) ? ag.pacientes[0] : ag.pacientes;
  const nome = String(pac?.nome || '').trim().split(/\s+/)[0] || 'Paciente';
  const tipo = String(ag.procedimento || '').replace(/^tratamento:\s*/i, '').trim().slice(0, 60) || 'Consulta';
  const inicio = new Date(ag.data_hora);
  const fim = new Date(inicio.getTime() + (Number(ag.duracao_minutos) || 60) * 60_000);
  return {
    summary: `${nome} · ${tipo}`,
    description: 'Consulta marcada no Ortus.',
    start: { dateTime: inicio.toISOString() },
    end: { dateTime: fim.toISOString() },
    extendedProperties: { private: { ortus_agendamento: String(ag.id), ortus_clinica: String(ag.clinica_id) } },
  };
}

const curto = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

export type ResultadoFila = { processados: number; enviados: number; removidos: number; falhas: number; ignorado?: string };

export async function processarFilaGoogle(admin: Admin, opts: { limite?: number; clinicaIds?: number[]; prazoMs?: number } = {}): Promise<ResultadoFila> {
  const r: ResultadoFila = { processados: 0, enviados: 0, removidos: 0, falhas: 0 };
  const cfg = await carregarConfigGoogle(admin);
  if (!cfg?.ativo || !temSegredo(cfg)) { r.ignorado = cfg?.ativo ? 'sem o segredo do Google' : 'integração desligada'; return r; }
  const inicio = Date.now();
  const prazo = opts.prazoMs ?? 40_000;
  const limite = opts.limite ?? 50;

  let q = admin.from('google_fila').select('agendamento_id').lte('proxima_tentativa_em', new Date().toISOString()).order('id').limit(limite * 3);
  if (opts.clinicaIds?.length) q = q.in('clinica_id', opts.clinicaIds);
  const { data: fila, error } = await q;
  if (error) throw error;
  const consultas = [...new Set(((fila || []) as { agendamento_id: number }[]).map((f) => Number(f.agendamento_id)))].slice(0, limite);
  const vinculos: MemoriaDeVinculos = new Map();

  for (const agendamentoId of consultas) {
    if (Date.now() - inicio > prazo) break;
    // Reserva: só leva as linhas quem conseguir empurrar a hora delas. A rotina e duas telas salvando ao mesmo
    // tempo leem a mesma fila; sem isto, cada uma mandaria a mesma consulta.
    const { data: minhas, error: erroReserva } = await admin.from('google_fila')
      .update({ proxima_tentativa_em: new Date(Date.now() + RESERVA_MS).toISOString() })
      .eq('agendamento_id', agendamentoId)
      .lte('proxima_tentativa_em', new Date().toISOString())
      .select('id, tentativas');
    if (erroReserva) throw erroReserva;
    if (!minhas?.length) continue;
    const ids = minhas.map((f) => Number(f.id));
    r.processados += 1;
    try {
      const resultado = await sincronizarAgendamento(admin, cfg, agendamentoId, vinculos);
      r.enviados += resultado.enviado ? 1 : 0;
      r.removidos += resultado.removidos;
      await admin.from('google_fila').delete().in('id', ids);
    } catch (e) {
      const semVolta = e instanceof AcessoRetirado;
      if (!semVolta) r.falhas += 1;
      const tentativas = Math.max(...minhas.map((f) => Number(f.tentativas) || 0)) + 1;
      if (semVolta || tentativas >= MAX_TENTATIVAS) {
        await admin.from('google_fila').delete().in('id', ids);
      } else {
        const espera = Math.min(2 ** tentativas, 60) * 60_000;
        await admin.from('google_fila').update({
          tentativas,
          proxima_tentativa_em: new Date(Date.now() + espera).toISOString(),
          ultimo_erro: curto(e),
        }).in('id', ids);
      }
    }
  }
  return r;
}

type RespostaGoogle = { status: number; dados: Record<string, unknown> };

/**
 * Cria ou altera o evento. `conhecido` é o id guardado da última vez (inclusive
 * de uma conexão anterior). Id que já existe no Google (409) é alterado, e o
 * `status` traz de volta o evento que tinha sido apagado.
 */
async function gravarEvento(
  chamar: (metodo: string, caminho: string, corpo?: unknown) => Promise<RespostaGoogle>,
  corpo: Record<string, unknown>,
  conhecido: string | null,
  fixo: string,
): Promise<string> {
  const conferir = (r: RespostaGoogle) => {
    if (r.status >= 300 || !r.dados.id) throw new ErroGoogle(`O Google recusou o evento (HTTP ${r.status}).`, r.status);
    return String(r.dados.id);
  };
  const alterar = (id: string) => chamar('PATCH', `/events/${encodeURIComponent(id)}`, { ...corpo, status: 'confirmed' });
  const sumiu = (r: RespostaGoogle) => r.status === 404 || r.status === 410;
  if (conhecido) {
    const r = await alterar(conhecido);
    if (!sumiu(r)) return conferir(r);
  }
  // O segundo id só é usado se o Google guardar o primeiro como apagado e não deixar trazer de volta.
  for (const id of [fixo, `${fixo}b`]) {
    const criado = await chamar('POST', '/events', { id, ...corpo });
    if (criado.status !== 409) return conferir(criado);
    const alterado = await alterar(id);
    if (!sumiu(alterado)) return conferir(alterado);
  }
  throw new ErroGoogle('O Google não aceitou o evento desta consulta.', 409);
}

type MemoriaDeVinculos = Map<string, boolean>;

/**
 * A consulta só vai para o Google de quem a enxerga no Ortus: vínculo com a
 * clínica dela e pessoa ativa. Quem saiu da clínica deixa de receber, e o que
 * já estava na agenda dela sai.
 */
async function trabalhaNaClinica(admin: Admin, profissionalId: number, clinicaId: number, memoria: MemoriaDeVinculos): Promise<boolean> {
  const chave = `${profissionalId}:${clinicaId}`;
  const guardado = memoria.get(chave);
  if (guardado !== undefined) return guardado;
  const { data, error } = await admin.from('profissionais_clinicas')
    .select('profissional_id, profissionais(ativo)').eq('profissional_id', profissionalId).eq('clinica_id', clinicaId).limit(1);
  if (error) throw new ErroGoogle('Não foi possível conferir o vínculo do profissional.');
  const linha = data?.[0] as { profissionais: { ativo: boolean | null } | { ativo: boolean | null }[] | null } | undefined;
  const pessoa = Array.isArray(linha?.profissionais) ? linha.profissionais[0] : linha?.profissionais;
  const vale = Boolean(linha) && pessoa?.ativo !== false;
  memoria.set(chave, vale);
  return vale;
}

async function lerAgendamento(admin: Admin, id: number): Promise<Agendamento | null> {
  const { data, error } = await admin.from('agendamentos')
    .select('id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status, tipo_registro, pacientes(nome)')
    .eq('id', id)
    .maybeSingle();
  // Falha de leitura não é consulta apagada: tratar como apagada tiraria o evento do Google.
  if (error) throw new ErroGoogle('Não foi possível ler a consulta.');
  return (data as unknown as Agendamento | null) ?? null;
}

const COLUNAS_CONEXAO = 'profissional_id, refresh_token_cifrado, calendario_id, ativo';

/** A conexão da pessoa, com o acesso valendo ou não. */
async function conexaoDe(admin: Admin, profissionalId: number): Promise<Conexao | null> {
  const { data, error } = await admin.from('google_conexoes').select(COLUNAS_CONEXAO).eq('profissional_id', profissionalId).maybeSingle();
  if (error) throw new ErroGoogle('Não foi possível ler a conexão do profissional.');
  return (data as Conexao | null) ?? null;
}

/**
 * Deixa o Google igual à consulta. Se ela mudar enquanto o evento viaja (outra
 * pessoa remarcou), faz de novo com o que vale agora: a última escrita é sempre
 * a do estado atual.
 */
async function sincronizarAgendamento(admin: Admin, cfg: ConfigGoogle, agendamentoId: number, vinculos: MemoriaDeVinculos) {
  let agend = await lerAgendamento(admin, agendamentoId);
  let enviado = false;
  let removidos = 0;
  for (let volta = 0; volta < 3; volta += 1) {
    const r = await levarAoGoogle(admin, cfg, agendamentoId, agend, vinculos);
    enviado = r.enviado;
    removidos += r.removidos;
    const depois = await lerAgendamento(admin, agendamentoId);
    if (JSON.stringify(depois) === JSON.stringify(agend)) break;
    agend = depois;
  }
  return { enviado, removidos };
}

async function levarAoGoogle(admin: Admin, cfg: ConfigGoogle, agendamentoId: number, agend: Agendamento | null, vinculos: MemoriaDeVinculos) {
  const { data: eventosLidos, error: erroEventos } = await admin.from('google_eventos').select('*').eq('agendamento_id', agendamentoId);
  if (erroEventos) throw new ErroGoogle('Não foi possível ler o estado da consulta no Google.');
  const eventos = (eventosLidos || []) as { profissional_id: number; google_event_id: string | null; estado: string; clinica_id: number }[];

  let alvo: Conexao | null = null;
  if (agend && agend.status !== 'cancelado' && agend.tipo_registro !== 'debito_manual' && agend.profissional_id
    && await trabalhaNaClinica(admin, Number(agend.profissional_id), Number(agend.clinica_id), vinculos)) {
    alvo = await conexaoDe(admin, Number(agend.profissional_id));
  }

  // 1. Tira o evento das agendas que não são mais de quem atende (cancelou, trocou de profissional, apagou, saiu da clínica).
  let removidos = 0;
  for (const ev of eventos) {
    if (ev.estado === 'removido') continue;
    if (alvo && ev.profissional_id === alvo.profissional_id) continue;
    const con = await conexaoDe(admin, ev.profissional_id);
    let saiu = !ev.google_event_id;
    if (con?.ativo && ev.google_event_id) {
      try {
        const del = await apiDaConexao(admin, cfg, con, 'DELETE', `/calendars/${encodeURIComponent(con.calendario_id)}/events/${encodeURIComponent(ev.google_event_id)}`);
        if (del.status >= 400 && del.status !== 404 && del.status !== 410) throw new ErroGoogle(`O Google não apagou o evento (HTTP ${del.status}).`, del.status);
        saiu = true;
      } catch (e) {
        if (!(e instanceof AcessoRetirado)) throw e;
      }
    }
    // Sem acesso ao Google da pessoa o evento fica lá, marcado: `eventosQueSobraram` tira quando ela conectar de novo.
    const { error } = await admin.from('google_eventos').update({ estado: 'removido', ultimo_erro: saiu ? null : FICOU_NO_GOOGLE, atualizado_em: new Date().toISOString() })
      .eq('agendamento_id', agendamentoId).eq('profissional_id', ev.profissional_id);
    if (error) throw new ErroGoogle('Não foi possível guardar o estado da consulta no Google.');
    if (saiu) removidos += 1;
  }
  if (!alvo || !agend) return { enviado: false, removidos };

  // 2. Cria ou atualiza na agenda de quem atende.
  const con = alvo;
  const fixo = idDoEvento(Number(agend.id), Number(con.profissional_id));
  const linha = eventos.find((e) => Number(e.profissional_id) === Number(con.profissional_id));
  const anotar = async (campos: Record<string, unknown>) => {
    const { error } = await admin.from('google_eventos').upsert({
      agendamento_id: agend.id, profissional_id: con.profissional_id, clinica_id: agend.clinica_id,
      ultimo_erro: null, atualizado_em: new Date().toISOString(), ...campos,
    }, { onConflict: 'agendamento_id,profissional_id' });
    if (error) throw new ErroGoogle('Não foi possível guardar o estado da consulta no Google.');
  };
  // Anota antes de criar: se o processo cair no meio, um cancelamento depois ainda sabe qual evento tirar.
  if (!linha || linha.estado === 'removido') await anotar({ google_event_id: linha?.google_event_id ?? fixo, estado: 'pendente' });
  try {
    if (!con.ativo) throw new AcessoRetirado();
    const cal = `/calendars/${encodeURIComponent(con.calendario_id)}`;
    const id = await gravarEvento((metodo, caminho, corpo) => apiDaConexao(admin, cfg, con, metodo, `${cal}${caminho}`, corpo), montarEvento(agend), linha?.google_event_id ?? null, fixo);
    await anotar({ google_event_id: id, estado: 'enviado' });
    return { enviado: true, removidos };
  } catch (e) {
    await anotar({ google_event_id: linha?.google_event_id ?? fixo, estado: 'falha', ultimo_erro: curto(e) }).catch(() => undefined);
    throw e;
  }
}

// ----------------------------------------------------------------- bloqueios

export type ResultadoBloqueios = { conexoes: number; gravados: number; apagados: number; falhas: number };

/**
 * O período inteiro, sempre com a mesma pergunta. A leitura "só do que mudou"
 * do Google devolve os repetidos de outro jeito e fica presa ao período da
 * primeira leitura; perguntar tudo custa uma chamada e não tem esses casos.
 */
async function compromissosDoPeriodo(admin: Admin, cfg: ConfigGoogle, con: Conexao): Promise<Map<string, { inicio: string; fim: string }>> {
  const ocupados = new Map<string, { inicio: string; fim: string }>();
  const busca = new URLSearchParams({
    timeMin: new Date(Date.now() - 86_400_000).toISOString(),
    timeMax: new Date(Date.now() + DIAS_DE_LEITURA * 86_400_000).toISOString(),
    singleEvents: 'true',
    maxResults: '2500',
    fields: 'timeZone,nextPageToken,items(id,status,transparency,start,end,extendedProperties/private)',
  });
  for (let pagina = 0; pagina < 10; pagina += 1) {
    const resp = await apiDaConexao(admin, cfg, con, 'GET', `/calendars/${encodeURIComponent(con.calendario_id)}/events?${busca.toString()}`);
    if (resp.status !== 200) throw new ErroGoogle(`O Google não listou a agenda (HTTP ${resp.status}).`, resp.status);
    const fuso = fusoValido(resp.dados.timeZone);
    for (const it of (resp.dados.items || []) as ItemDoGoogle[]) {
      const horario = horarioOcupado(it, fuso);
      if (horario) ocupados.set(it.id, horario);
    }
    const proxima = String(resp.dados.nextPageToken || '');
    if (!proxima) break;
    busca.set('pageToken', proxima);
  }
  return ocupados;
}

/** Compromissos marcados direto no Google viram horários ocupados no Ortus (sem título). */
export async function lerBloqueiosGoogle(
  admin: Admin,
  opts: { intervaloMin?: number; prazoMs?: number; clinicaIds?: number[]; profissionalId?: number } = {},
): Promise<ResultadoBloqueios> {
  const r: ResultadoBloqueios = { conexoes: 0, gravados: 0, apagados: 0, falhas: 0 };
  const cfg = await carregarConfigGoogle(admin);
  if (!cfg?.ativo || !temSegredo(cfg)) return r;
  const inicio = Date.now();
  const limite = new Date(Date.now() - (opts.intervaloMin ?? 5) * 60_000).toISOString();
  const vencida = `ultima_leitura_em.is.null,ultima_leitura_em.lt.${limite}`;
  let q = admin.from('google_conexoes').select(COLUNAS_CONEXAO)
    .eq('ativo', true).eq('bloquear_horarios', true)
    .or(vencida)
    .order('ultima_leitura_em', { ascending: true, nullsFirst: true })
    .limit(50);
  if (opts.profissionalId) q = q.eq('profissional_id', opts.profissionalId);
  if (opts.clinicaIds) {
    const { data: equipe, error: erroEquipe } = await admin.from('profissionais_clinicas').select('profissional_id').in('clinica_id', opts.clinicaIds);
    if (erroEquipe) throw erroEquipe;
    const profs = [...new Set((equipe || []).map((v) => Number(v.profissional_id)))];
    if (!profs.length) return r;
    q = q.in('profissional_id', profs);
  }
  const { data, error } = await q;
  if (error) throw error;
  for (const con of (data || []) as Conexao[]) {
    if (Date.now() - inicio > (opts.prazoMs ?? 30_000)) break;
    // Uma leitura por vez para cada agenda: várias telas abertas não perguntam a mesma coisa ao Google.
    const { data: minha, error: erroVez } = await admin.from('google_conexoes')
      .update({ ultima_leitura_em: new Date().toISOString() })
      .eq('profissional_id', con.profissional_id).or(vencida)
      .select('profissional_id');
    if (erroVez) throw erroVez;
    if (!minha?.length) continue;
    r.conexoes += 1;
    try {
      const ocupados = await compromissosDoPeriodo(admin, cfg, con);
      const guardados = await lerTudo<{ google_event_id: string; inicio: string; fim: string }>((de, ate) => admin.from('google_bloqueios')
        .select('google_event_id, inicio, fim').eq('profissional_id', con.profissional_id).order('google_event_id').range(de, ate));
      const antes = new Map(guardados.map((b) => [b.google_event_id, b]));
      const igual = (a: string, b: string) => new Date(a).getTime() === new Date(b).getTime();
      const gravar = [...ocupados].filter(([id, h]) => { const b = antes.get(id); return !b || !igual(b.inicio, h.inicio) || !igual(b.fim, h.fim); });
      const apagar = guardados.map((b) => b.google_event_id).filter((id) => !ocupados.has(id));
      for (const bloco of emBlocos(gravar, 500)) {
        const { error: erro } = await admin.from('google_bloqueios').upsert(bloco.map(([id, h]) => ({
          profissional_id: con.profissional_id, google_event_id: id, ...h, atualizado_em: new Date().toISOString(),
        })), { onConflict: 'profissional_id,google_event_id' });
        if (erro) throw erro;
      }
      for (const bloco of emBlocos(apagar, 100)) {
        const { error: erro } = await admin.from('google_bloqueios').delete().eq('profissional_id', con.profissional_id).in('google_event_id', bloco);
        if (erro) throw erro;
      }
      r.gravados += gravar.length;
      r.apagados += apagar.length;
      await admin.from('google_conexoes').update({ sync_token: null, ultimo_erro: null }).eq('profissional_id', con.profissional_id);
    } catch (e) {
      if (e instanceof AcessoRetirado) continue; // já ficou marcado na conexão; quem resolve é a pessoa
      r.falhas += 1;
      await admin.from('google_conexoes').update({ ultimo_erro: e instanceof ErroGoogle ? curto(e) : 'Não foi possível guardar os horários lidos do Google.' }).eq('profissional_id', con.profissional_id);
      await registrarFalha({ origem: 'google/bloqueios', extra: { profissional: con.profissional_id } }, e);
    }
  }
  return r;
}
