import 'server-only';
import pacote from '@/package.json';
import {
  SEM_DESTINATARIO,
  ehDeCobranca,
  emailsDosDonos,
  emailsFixos,
  fraseDaCompraSemConta,
  fraseDoAcessoQueNaoSaiu,
  fraseDoPagamentoAConferir,
} from '@/lib/alertas';
import { decifrar } from '@/lib/cifra';
import { conferirConfiguracao, type EstadoDoServidor, type ItemDeConfiguracao } from '@/lib/configServidor';
import { enviarEmail, pendenciaDoEmail } from '@/lib/email';
import { emailAlertaCobranca, emailAlertaOperacao, emailConfiguracaoIncompleta, emailLivre, type EmailPronto } from '@/lib/emailModelos';
import { enderecoPublico, origemParaEmail } from '@/lib/origemApp';
import { pendenciaDoPagamento } from '@/lib/pagamentos';
import { registrarFalha } from '@/lib/registro';
import { ROTINAS, executarRotina, type NomeRotina } from '@/lib/rotinas';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { avisoSemSentido, type TipoDeAviso } from '@/lib/assinaturas';
import { avisoSemDestino, MAX_TENTATIVAS_AVISO } from '@/lib/assinaturasServidor';
import { chamarWhatsappGateway, modoWhatsapp, type MotivoFalha } from '@/lib/whatsappGateway';

/**
 * Saúde do servidor e vigia da operação (passo a passo em docs/OPERACAO.md).
 *
 *   saudePublica()  GET /api/saude, para o monitor externo: se o banco
 *                   responde, se a configuração obrigatória existe, se o vigia
 *                   está dando sinal e a versão. Nada de clínica, e-mail,
 *                   contagem nem nome ou valor de variável.
 *   rodarVigia()    GET /api/saude/vigia, só o agendador: confere as rotinas,
 *                   a configuração do servidor, as falhas desde a última
 *                   conferência, o gateway do WhatsApp e o que ficou parado na
 *                   cobrança; abre e fecha alertas em `alertas_operacao` e
 *                   avisa os donos por e-mail quando algo para, uma vez por dia
 *                   enquanto durar e quando volta.
 */

type Admin = ReturnType<typeof createSupabaseAdmin>;

const ORIGEM = 'api/saude/vigia';
const CATEGORIA_EMAIL = 'alerta';
const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;
const TEMPO_CONSULTA_MS = 5_000;
const TEMPO_GATEWAY_MS = 5_000;
/** Falhas desde a última conferência: o alerta abre acima de 20 e só fecha com 10 ou menos, para não abrir e fechar a cada execução. */
const FALHAS_ABRE = 20;
const FALHAS_FECHA = 10;
/** Cada chamada de rotina dura no máximo 2 min: começou há mais de 20 e não fechou, foi interrompida. */
const EXECUCAO_INTERROMPIDA_MS = 20 * 60_000;
/** Janela das falhas: do começo da última passada do vigia até agora, com piso e teto. */
const JANELA_MINIMA_MS = HORA_MS;
const JANELA_MAXIMA_MS = 26 * HORA_MS;
/** O e-mail volta enquanto o problema durar. Um pouco menos de um dia: a passada da Vercel atrasa até 59 min. */
const REPETIR_AVISO_MS = 20 * HORA_MS;
const GUARDA_FALHAS_DIAS = 30;
const GUARDA_EXECUCOES_DIAS = 90;
const SAUDE_GUARDADA_MS = 10_000;
const ROTULOS: Record<string, string> = {
  banco: 'Banco de dados',
  falhas: 'Falhas do servidor',
  whatsapp: 'Gateway do WhatsApp',
  cobranca_emails: 'E-mails de cobrança',
};
const ROTULOS_DE_GRUPO: Record<string, string> = {
  config: 'Configuração do servidor',
  aviso: 'Configuração do servidor',
  pagamento: 'Pagamento a conferir',
  compra: 'Compra paga sem conta',
  acesso: 'Link de acesso que não saiu',
};

const MOTIVOS_GATEWAY: Record<MotivoFalha, string> = {
  nao_configurado: 'falta o segredo do gateway neste servidor',
  nao_instalado: 'o serviço não está instalado neste servidor',
  abrindo: 'o serviço não respondeu',
  parou: 'o serviço não respondeu',
  recusou: 'o serviço recusou o segredo deste servidor',
  demorou: `o serviço não respondeu em ${TEMPO_GATEWAY_MS / 1000} segundos`,
  servico: 'o serviço respondeu com erro',
};

type AlertaLinha = { chave: string; parado_desde: string; avisado_em: string | null; detalhe: string | null };
type Batimento = { iniciou_em: string; terminou_em: string | null; ok: boolean | null; resumo?: Record<string, unknown> | null };
type Situacao = { estado: 'ok' | 'sem_registro' } | { estado: 'parada' | 'falhou' | 'nao_terminou'; em: string };
type Leitura<T> = { ok: true; valor: T } | { ok: false; erro: unknown };

function rotuloDoAlerta(chave: string): string {
  const rotina = chave.startsWith('rotina:') ? chave.slice('rotina:'.length) : '';
  if (rotina && rotina in ROTINAS) return ROTINAS[rotina as NomeRotina].rotulo;
  return ROTULOS[chave] ?? ROTULOS_DE_GRUPO[chave.split(':')[0]] ?? chave;
}

function quando(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  const fuso = { timeZone: 'America/Sao_Paulo' } as const;
  const dia = data.toLocaleDateString('pt-BR', { ...fuso, day: '2-digit', month: '2-digit' });
  const hora = data.toLocaleTimeString('pt-BR', { ...fuso, hour: '2-digit', minute: '2-digit' });
  return `${dia} às ${hora} (Brasília)`;
}

/** Consulta trivial, com tempo limite: banco travado conta como banco fora. */
async function bancoResponde(admin: Admin): Promise<Leitura<true>> {
  try {
    const { error } = await admin
      .from('ortus_schema_migrations')
      .select('id')
      .limit(1)
      .abortSignal(AbortSignal.timeout(TEMPO_CONSULTA_MS));
    return error ? { ok: false, erro: error } : { ok: true, valor: true };
  } catch (erro) {
    return { ok: false, erro };
  }
}

async function ultimoBatimento(admin: Admin, rotina: NomeRotina): Promise<Leitura<Batimento | null>> {
  try {
    const { data, error } = await admin
      .from('rotinas_execucoes')
      .select('iniciou_em, terminou_em, ok, resumo')
      .eq('rotina', rotina)
      .order('iniciou_em', { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(TEMPO_CONSULTA_MS));
    if (error) return { ok: false, erro: error };
    return { ok: true, valor: ((data || []) as Batimento[])[0] ?? null };
  } catch (erro) {
    return { ok: false, erro };
  }
}

/**
 * A rotina rápida repete em minutos (na VM) ou em poucas horas (na Vercel), e uma passada ruim, com o Google fora do
 * ar por exemplo, se conserta sozinha na seguinte. Só vira alerta se nenhuma deu certo dentro da tolerância.
 */
async function deuCertoHaPouco(admin: Admin, rotina: NomeRotina, agora: number): Promise<boolean> {
  const { data, error } = await admin.from('rotinas_execucoes').select('id').eq('rotina', rotina).eq('ok', true)
    .gte('iniciou_em', new Date(agora - ROTINAS[rotina].toleranciaHoras * HORA_MS).toISOString()).limit(1);
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

/** Rotina sem batimento dentro da tolerância está parada; batimento com ok=false, falhou. */
function situacaoDaRotina(linha: Batimento | null, toleranciaHoras: number, agora: number): Situacao {
  if (!linha) return { estado: 'sem_registro' };
  const inicio = Date.parse(linha.iniciou_em);
  if (!Number.isFinite(inicio) || agora - inicio > toleranciaHoras * HORA_MS) return { estado: 'parada', em: linha.iniciou_em };
  if (linha.ok === false) return { estado: 'falhou', em: linha.iniciou_em };
  if (!linha.terminou_em && agora - inicio > EXECUCAO_INTERROMPIDA_MS) return { estado: 'nao_terminou', em: linha.iniciou_em };
  return { estado: 'ok' };
}

/** O que sobrou de uma passada pela metade, para o alerta dizer o tamanho do problema e onde está o motivo. */
function sobraDaRotina(resumo: Batimento['resumo']): string {
  const pendentes = Number(resumo?.pendentes ?? resumo?.avisos_pendentes ?? 0);
  const falhos = Number(resumo?.avisos_falhos ?? 0);
  const partes = [
    resumo?.provedor_sem_resposta === true ? 'O Mercado Pago não respondeu à conferência dos pagamentos.' : '',
    falhos > 0 ? `${falhos === 1 ? 'Um e-mail de cobrança não saiu' : `${falhos} e-mails de cobrança não saíram`}: o motivo está na aba Assinaturas do painel.` : '',
    pendentes > 0 ? `${pendentes === 1 ? 'Ficou 1 envio' : `Ficaram ${pendentes} envios`} para a próxima passada.` : '',
    resumo?.cota_de_email_esgotada === true ? 'O limite de envios da Resend acabou.' : '',
    resumo?.interrompido_por_tempo === true ? 'O tempo da passada acabou; a próxima continua dali.' : '',
  ].filter(Boolean);
  return partes.length ? partes.join(' ') : 'O motivo está nas falhas do servidor.';
}

function descreverRotina(nome: NomeRotina, situacao: Situacao, resumo?: Batimento['resumo']): string | null {
  const { rotulo, toleranciaHoras } = ROTINAS[nome];
  const esperado = `O vigia espera uma execução a cada ${toleranciaHoras} h no máximo; confira o agendador (cron da Vercel ou timer da VM).`;
  switch (situacao.estado) {
    case 'ok':
      return null;
    case 'sem_registro':
      return `${rotulo}: nenhuma execução registrada. ${esperado}`;
    case 'parada':
      return `${rotulo}: a última execução começou em ${quando(situacao.em)}. ${esperado}`;
    case 'falhou':
      return `${rotulo}: a execução de ${quando(situacao.em)} não terminou bem. ${sobraDaRotina(resumo)}`;
    case 'nao_terminou':
      return `${rotulo}: a execução que começou em ${quando(situacao.em)} não terminou (o processo foi interrompido, por exemplo por tempo limite).`;
  }
}

// ---------------------------------------------------------------------
// GET /api/saude
// ---------------------------------------------------------------------

export type EstadoAgendador = 'ok' | 'atrasado' | 'falhou' | 'sem_registro' | 'desconhecido';

export type SaudePublica = {
  ok: boolean;
  banco: 'ok' | 'erro';
  configuracao: 'ok' | 'incompleta';
  agendador: EstadoAgendador;
  versao: string;
  verificado_em: string;
};

export type RespostaSaude = { status: number; corpo: SaudePublica };

/** O que dá para saber sem ler o banco. O resto o vigia confere e deixa em `alertas_operacao`. */
function basicoConfigurado(): boolean {
  return enderecoPublico().fonte !== 'nenhum' && [
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.CRON_SECRET,
  ].every((valor) => Boolean((valor || '').trim()));
}

/** Há item obrigatório de configuração em aberto? A resposta pública nunca diz qual. */
async function configuracaoEmAberto(admin: Admin): Promise<boolean> {
  try {
    const { data, error } = await admin.from('alertas_operacao').select('chave').like('chave', 'config:%').limit(1)
      .abortSignal(AbortSignal.timeout(TEMPO_CONSULTA_MS));
    return !error && (data?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

function versao(): string {
  const commit = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7);
  return commit ? `${pacote.version}+${commit}` : pacote.version;
}

function estadoDoVigia(situacao: Situacao): EstadoAgendador {
  if (situacao.estado === 'ok' || situacao.estado === 'sem_registro') return situacao.estado;
  return situacao.estado === 'parada' ? 'atrasado' : 'falhou';
}

async function medirSaude(agora: number): Promise<RespostaSaude> {
  let configuracao: SaudePublica['configuracao'] = basicoConfigurado() ? 'ok' : 'incompleta';
  let banco: SaudePublica['banco'] = 'erro';
  let agendador: EstadoAgendador = 'desconhecido';
  try {
    const admin = createSupabaseAdmin();
    const [teste, vigia, emAberto] = await Promise.all([bancoResponde(admin), ultimoBatimento(admin, 'vigia'), configuracaoEmAberto(admin)]);
    if (emAberto) configuracao = 'incompleta';
    // Sem await: com o banco travado, gravar a falha também travaria a resposta ao monitor.
    if (teste.ok) banco = 'ok';
    else void registrarFalha({ origem: 'api/saude', extra: { etapa: 'banco' } }, teste.erro);
    if (vigia.ok) agendador = estadoDoVigia(situacaoDaRotina(vigia.valor, ROTINAS.vigia.toleranciaHoras, agora));
  } catch (erro) {
    void registrarFalha({ origem: 'api/saude', extra: { etapa: 'inesperado' } }, erro);
  }
  const corpo: SaudePublica = {
    ok: banco === 'ok' && configuracao === 'ok' && agendador === 'ok',
    banco,
    configuracao,
    agendador,
    versao: versao(),
    verificado_em: new Date(agora).toISOString(),
  };
  // 503 quando o banco não responde ou quando o vigia, que já rodou, parou de dar sinal.
  const status = banco === 'erro' || agendador === 'atrasado' || agendador === 'falhou' ? 503 : 200;
  return { status, corpo };
}

let saudeGuardada: { ate: number; resposta: Promise<RespostaSaude> } | null = null;

/** A rota é pública: uma rajada de chamadas reaproveita a mesma medição por 10 s em vez de consultar o banco a cada uma. */
export function saudePublica(): Promise<RespostaSaude> {
  const agora = Date.now();
  if (saudeGuardada && saudeGuardada.ate > agora) return saudeGuardada.resposta;
  const resposta = medirSaude(agora);
  saudeGuardada = { ate: agora + SAUDE_GUARDADA_MS, resposta };
  return resposta;
}

// ---------------------------------------------------------------------
// GET /api/saude/vigia
// ---------------------------------------------------------------------

export type ItemVigia = { chave: string; rotulo: string; detalhe: string; desde: string; avisado: boolean };

/** Números e verdadeiro/falso no primeiro e no segundo nível: é o que o deploy/oracle/chamar-rotina.sh leva para o journal. */
export type RespostaVigia = {
  processado_em: string;
  /** O vigia conseguiu conferir tudo (banco de pé e nenhuma exceção). */
  ok: boolean;
  banco: boolean;
  tudo_normal: boolean;
  alertas_abertos: number;
  alertas_novos: number;
  alertas_fechados: number;
  email: { configurado: boolean; destinatarios: number; enviados: number; nao_enviados: number };
  conferido: { rotinas: number; whatsapp: boolean; falhas: number; janela_horas: number };
  limpeza: { falhas_apagadas: number; execucoes_apagadas: number };
  itens: ItemVigia[];
  avisos: string[];
};

function respostaVazia(agora: Date): RespostaVigia {
  return {
    processado_em: agora.toISOString(),
    ok: false,
    banco: false,
    tudo_normal: false,
    alertas_abertos: 0,
    alertas_novos: 0,
    alertas_fechados: 0,
    email: { configurado: !pendenciaDoEmail(), destinatarios: 0, enviados: 0, nao_enviados: 0 },
    conferido: { rotinas: 0, whatsapp: false, falhas: 0, janela_horas: 0 },
    limpeza: { falhas_apagadas: 0, execucoes_apagadas: 0 },
    itens: [],
    avisos: [],
  };
}

/** Com o banco fora não há `alertas_operacao`: quem lembra se o aviso já saiu é este processo. */
let bancoForaDesde: string | null = null;
let bancoForaAvisado = false;

async function vigiaSemBanco(agora: Date, erro: unknown): Promise<{ status: number; corpo: RespostaVigia }> {
  void registrarFalha({ origem: ORIGEM, extra: { etapa: 'banco' } }, erro);
  const desde = bancoForaDesde ?? agora.toISOString();
  bancoForaDesde = desde;
  const corpo = respostaVazia(agora);
  const detalhe = `${ROTULOS.banco}: não respondeu ao vigia desde ${quando(desde)}.`;
  corpo.avisos.push('O banco não respondeu: nada foi conferido nem gravado nesta execução.');
  // O e-mail dos donos mora no banco: com ele fora, só a lista fixa serve.
  const para = emailsFixos();
  corpo.email.destinatarios = para.length;
  if (!bancoForaAvisado) {
    const pendencia = pendenciaDoEmail();
    if (pendencia) {
      corpo.email.nao_enviados = 1;
      corpo.avisos.push(`O e-mail de alerta não saiu: ${pendencia}.`);
    } else if (para.length === 0) {
      corpo.email.nao_enviados = 1;
      corpo.avisos.push('O e-mail de alerta não saiu: com o banco fora, só ALERTA_EMAILS diz para quem mandar.');
    } else {
      const envio = await enviarEmail({ para, ...emailAlertaOperacao({ voltou: false, itens: [detalhe], origem: origemParaEmail() }), categoria: CATEGORIA_EMAIL });
      bancoForaAvisado = envio.ok;
      if (envio.ok) corpo.email.enviados = 1;
      else {
        corpo.email.nao_enviados = 1;
        corpo.avisos.push(`O e-mail de alerta não saiu: ${envio.erro}`);
      }
    }
  }
  corpo.alertas_abertos = 1;
  corpo.itens.push({ chave: 'banco', rotulo: ROTULOS.banco, detalhe, desde, avisado: bancoForaAvisado });
  return { status: 503, corpo };
}

/** Desde quando contar as falhas: o começo da última passada inteira do vigia. Assim nenhuma fica entre duas passadas. */
async function inicioDaJanela(admin: Admin, agora: number): Promise<number> {
  const { data, error } = await admin.from('rotinas_execucoes').select('iniciou_em')
    .eq('rotina', 'vigia').eq('ok', true).order('iniciou_em', { ascending: false }).limit(1);
  if (error) throw error;
  const ultima = Date.parse(data?.[0]?.iniciou_em ?? '');
  const desde = Number.isFinite(ultima) ? ultima : agora - JANELA_MAXIMA_MS;
  return Math.max(agora - JANELA_MAXIMA_MS, Math.min(desde, agora - JANELA_MINIMA_MS));
}

async function contarFalhas(admin: Admin, desde: number): Promise<{ total: number; principais: string }> {
  const { data, count, error } = await admin
    .from('falhas_servidor')
    .select('origem', { count: 'exact' })
    .gte('criado_em', new Date(desde).toISOString())
    .order('criado_em', { ascending: false })
    .limit(500);
  if (error) throw error;
  const linhas = (data || []) as Array<{ origem: string | null }>;
  const porOrigem = new Map<string, number>();
  for (const { origem } of linhas) porOrigem.set(origem || '?', (porOrigem.get(origem || '?') ?? 0) + 1);
  const principais = [...porOrigem.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([origem, n]) => `${origem} (${n})`)
    .join(', ');
  return { total: count ?? linhas.length, principais };
}

/** Só no modo servidor (processo sempre ligado) e com a aba ligada; no aplicativo e sem gateway não há o que vigiar. */
async function conferirGateway(): Promise<{ conferido: boolean; problema: string | null }> {
  if (modoWhatsapp() !== 'servidor' || process.env.NEXT_PUBLIC_WHATSAPP_ATIVO === '0') return { conferido: false, problema: null };
  let resposta = await chamarWhatsappGateway('/saude', { tempoLimiteMs: TEMPO_GATEWAY_MS });
  if (!resposta.ok) {
    // Um reinício do serviço leva poucos segundos: só conta como parado se falhar duas vezes seguidas.
    await new Promise<void>((resolve) => setTimeout(resolve, 3_000));
    resposta = await chamarWhatsappGateway('/saude', { tempoLimiteMs: TEMPO_GATEWAY_MS });
  }
  if (resposta.ok) return { conferido: true, problema: null };
  return { conferido: true, problema: `${ROTULOS.whatsapp}: ${MOTIVOS_GATEWAY[resposta.motivo]} (duas tentativas seguidas em /saude).` };
}

/** Os segredos guardados abrem com a chave de hoje? Um basta para saber: todos usam a mesma. */
async function situacaoDosSegredos(admin: Admin): Promise<EstadoDoServidor['segredos']> {
  const [integracoes, conexoes] = await Promise.all([
    admin.from('plataforma_integracoes').select('segredo_cifrado').not('segredo_cifrado', 'is', null).limit(1),
    admin.from('google_conexoes').select('refresh_token_cifrado').eq('ativo', true).limit(1),
  ]);
  if (integracoes.error) throw integracoes.error;
  if (conexoes.error) throw conexoes.error;
  const guardados = [integracoes.data?.[0]?.segredo_cifrado, conexoes.data?.[0]?.refresh_token_cifrado].filter(Boolean).map(String);
  if (!guardados.length) return 'nenhum';
  try {
    guardados.forEach((g) => decifrar(g));
    return 'legivel';
  } catch {
    return 'ilegivel';
  }
}

async function lerConfiguracao(admin: Admin): Promise<ItemDeConfiguracao[]> {
  const [segredos, pagamento, redes, planos, google] = await Promise.all([
    situacaoDosSegredos(admin),
    pendenciaDoPagamento(),
    admin.from('redes').select('id', { count: 'exact', head: true }).eq('cobranca_automatica', true),
    admin.from('planos_saas').select('codigo', { count: 'exact', head: true }).eq('ativo', true).eq('publico', true).gt('valor_centavos', 0),
    admin.from('plataforma_integracoes').select('ativo, config, segredo_cifrado').eq('chave', 'google').maybeSingle(),
  ]);
  for (const lido of [redes, planos, google]) if (lido.error) throw lido.error;
  const g = google.data as { ativo: boolean; config: { client_id?: string } | null; segredo_cifrado: string | null } | null;
  return conferirConfiguracao({
    env: { ...process.env, TWILIO_FROM: process.env.TWILIO_FROM || process.env.TWILIO_FROM_NUMBER },
    endereco: enderecoPublico().fonte,
    segredos,
    pagamento,
    redesComCobranca: redes.count ?? 0,
    planosAVenda: planos.count ?? 0,
    googleIncompleto: Boolean(g?.ativo && (!g.config?.client_id || !g.segredo_cifrado)),
  });
}

type AvisoParado = {
  tipo: TipoDeAviso; tentativas: number; erro: string | null;
  faturas: { status: string } | null; redes: { assinatura_status: string | null } | null;
};

/** E-mails de cobrança que dependem do dono: gastaram as tentativas ou não têm para quem ir. O que perdeu o sentido não conta. */
function fraseDosAvisosParados(parados: AvisoParado[]): string | null {
  const valem = parados.filter((a) => !avisoSemSentido(a.tipo, a.faturas?.status, a.redes ? a.redes.assinatura_status : undefined));
  const semDestino = valem.filter((a) => avisoSemDestino(a.erro)).length;
  const esgotados = valem.filter((a) => !avisoSemDestino(a.erro) && a.tentativas >= MAX_TENTATIVAS_AVISO).length;
  if (!semDestino && !esgotados) return null;
  return [
    esgotados && `${esgotados === 1 ? 'Um e-mail de cobrança não saiu' : `${esgotados} e-mails de cobrança não saíram`} depois de ${MAX_TENTATIVAS_AVISO} tentativas.`,
    semDestino && `${semDestino === 1 ? 'Um e-mail de cobrança não tem' : `${semDestino} e-mails de cobrança não têm`} para quem ir: falta o e-mail do contato no Cadastro da clínica.`,
    'O motivo de cada um está na aba Assinaturas do painel; consertada a causa, use Tentar de novo.',
  ].filter(Boolean).join(' ');
}

/** O que a cobrança deixou esperando uma pessoa. As mesmas chaves que `alertarDonos` abre na hora (lib/assinaturasServidor.ts). */
async function pendenciasDaCobranca(admin: Admin): Promise<Map<string, string>> {
  const achados = new Map<string, string>();
  const [revisar, semConta, semAcesso, avisos] = await Promise.all([
    admin.from('pagamento_eventos').select('pagamento_ref, motivo').eq('resultado', 'revisar').is('resolvido_em', null).order('criado_em').limit(100),
    admin.from('assinatura_pedidos').select('id, provisionamento_erro').eq('status', 'pago').not('provisionamento_erro', 'is', null).limit(100),
    admin.from('assinatura_pedidos').select('id, email_acesso_erro').eq('status', 'provisionado').is('email_acesso_em', null).not('email_acesso_erro', 'is', null).limit(100),
    admin.from('assinatura_avisos').select('tipo, tentativas, erro, faturas(status), redes(assinatura_status)').is('enviado_em', null).gt('tentativas', 0).order('id', { ascending: false }).limit(500),
  ]);
  for (const lido of [revisar, semConta, semAcesso, avisos]) if (lido.error) throw lido.error;
  for (const e of revisar.data || []) achados.set(`pagamento:${e.pagamento_ref}`, fraseDoPagamentoAConferir(String(e.pagamento_ref), e.motivo));
  for (const p of semConta.data || []) achados.set(`compra:${p.id}`, fraseDaCompraSemConta(p.provisionamento_erro));
  for (const p of semAcesso.data || []) achados.set(`acesso:${p.id}`, fraseDoAcessoQueNaoSaiu(p.email_acesso_erro));
  const parados = fraseDosAvisosParados((avisos.data || []) as unknown as AvisoParado[]);
  if (parados) achados.set('cobranca_emails', parados);
  return achados;
}

type Levantamento = { problemas: Map<string, string>; rotinas: number; whatsapp: boolean; falhas: number; janelaMs: number };

async function levantarProblemas(admin: Admin, agora: number, abertos: Map<string, AlertaLinha>): Promise<Levantamento> {
  const problemas = new Map<string, string>();
  let rotinas = 0;
  for (const nome of Object.keys(ROTINAS) as NomeRotina[]) {
    // O vigia não confere a si mesmo: quem percebe que ele parou é o GET /api/saude.
    if (nome === 'vigia') continue;
    const lido = await ultimoBatimento(admin, nome);
    if (!lido.ok) throw lido.erro;
    rotinas += 1;
    const situacao = situacaoDaRotina(lido.valor, ROTINAS[nome].toleranciaHoras, agora);
    if (nome === 'rapida' && ['falhou', 'nao_terminou'].includes(situacao.estado) && await deuCertoHaPouco(admin, nome, agora)) continue;
    const detalhe = descreverRotina(nome, situacao, lido.valor?.resumo);
    if (detalhe) problemas.set(`rotina:${nome}`, detalhe);
  }

  const desde = await inicioDaJanela(admin, agora);
  const falhas = await contarFalhas(admin, desde);
  if (falhas.total > (abertos.has('falhas') ? FALHAS_FECHA : FALHAS_ABRE)) {
    problemas.set('falhas', `${ROTULOS.falhas}: ${falhas.total} desde ${quando(new Date(desde).toISOString())} (o alerta abre acima de ${FALHAS_ABRE}). Mais frequentes: ${falhas.principais}.`);
  }

  const gateway = await conferirGateway();
  if (gateway.problema) problemas.set('whatsapp', gateway.problema);

  for (const item of await lerConfiguracao(admin)) problemas.set(`${item.nivel === 'aviso' ? 'aviso' : 'config'}:${item.chave}`, item.texto);
  for (const [chave, detalhe] of await pendenciasDaCobranca(admin)) problemas.set(chave, detalhe);
  return { problemas, rotinas, whatsapp: gateway.conferido, falhas: falhas.total, janelaMs: agora - desde };
}

/** Um e-mail por assunto: o que parou, o que falta completar e o que a cobrança deixou para uma pessoa. */
function emailsDosAlertas(linhas: Array<Pick<AlertaLinha, 'chave' | 'detalhe'>>, origem: string): Array<{ chaves: string[]; pronto: EmailPronto }> {
  const texto = (l: Pick<AlertaLinha, 'chave' | 'detalhe'>) => l.detalhe || rotuloDoAlerta(l.chave);
  const avisos = linhas.filter((l) => l.chave.startsWith('aviso:'));
  const cobranca = linhas.filter((l) => ehDeCobranca(l.chave));
  const operacao = linhas.filter((l) => !avisos.includes(l) && !cobranca.includes(l));
  const saida: Array<{ chaves: string[]; pronto: EmailPronto }> = [];
  const somar = (grupo: typeof linhas, montar: (itens: string[]) => EmailPronto) => {
    if (grupo.length) saida.push({ chaves: grupo.map((l) => l.chave), pronto: montar(grupo.map(texto)) });
  };
  somar(operacao, (itens) => emailAlertaOperacao({ voltou: false, itens, origem }));
  somar(cobranca, (itens) => emailAlertaCobranca({ itens, origem }));
  somar(avisos, (itens) => emailConfiguracaoIncompleta({ itens, origem }));
  return saida;
}

/** Parte voltou e parte continua parada: o modelo do alerta diria "Tudo voltou ao normal", então vai o e-mail de texto pronto. */
function emailVoltouEmParte(voltaram: string[], continuam: string[]): EmailPronto {
  return emailLivre({
    assunto: `[Ortus] De volta ao normal: ${voltaram.length === 1 ? voltaram[0] : `${voltaram.length} itens`}`,
    titulo: 'Parte da operação voltou ao normal',
    texto: [
      `De volta ao normal: ${voltaram.join(', ')}.`,
      `Ainda com problema: ${continuam.join(', ')}. ${continuam.length === 1 ? 'O alerta continua aberto; outro aviso sai quando ele voltar.' : 'Os alertas continuam abertos; outro aviso sai quando cada um voltar.'}`,
    ].join('\n\n'),
  });
}

async function limparAntigos(admin: Admin, agora: number): Promise<RespostaVigia['limpeza']> {
  const [falhas, execucoes] = await Promise.all([
    admin.from('falhas_servidor').delete().lt('criado_em', new Date(agora - GUARDA_FALHAS_DIAS * DIA_MS).toISOString()).select('id'),
    admin.from('rotinas_execucoes').delete().lt('iniciou_em', new Date(agora - GUARDA_EXECUCOES_DIAS * DIA_MS).toISOString()).select('id'),
  ]);
  if (falhas.error) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'limpar_falhas' } }, falhas.error);
  if (execucoes.error) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'limpar_execucoes' } }, execucoes.error);
  return { falhas_apagadas: falhas.data?.length ?? 0, execucoes_apagadas: execucoes.data?.length ?? 0 };
}

async function verificar(admin: Admin, agoraData: Date): Promise<RespostaVigia> {
  const agora = agoraData.getTime();
  const corpo = respostaVazia(agoraData);
  corpo.banco = true;

  const lidos = await admin.from('alertas_operacao').select('chave, parado_desde, avisado_em, detalhe');
  if (lidos.error) throw lidos.error;
  const abertos = new Map(((lidos.data || []) as AlertaLinha[]).map((linha) => [linha.chave, linha]));

  const { problemas, rotinas, whatsapp, falhas, janelaMs } = await levantarProblemas(admin, agora, abertos);
  corpo.conferido = { rotinas, whatsapp, falhas, janela_horas: Math.round(janelaMs / HORA_MS) };

  // Abre o que parou agora; do que continua parado, só atualiza a descrição.
  const novos = new Set<string>();
  for (const [chave, detalhe] of problemas) {
    const atual = abertos.get(chave);
    if (atual) {
      if (atual.detalhe !== detalhe) {
        const { error } = await admin.from('alertas_operacao').update({ detalhe }).eq('chave', chave);
        if (error) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'atualizar_alerta' } }, error);
      }
      continue;
    }
    const { error } = await admin.from('alertas_operacao').insert({ chave, detalhe, parado_desde: agoraData.toISOString() });
    // 23505: outra execução do vigia abriu o mesmo alerta agora há pouco.
    if (!error) novos.add(chave);
    else if (error.code !== '23505') await registrarFalha({ origem: ORIGEM, extra: { etapa: 'abrir_alerta' } }, error);
  }

  // Fecha o que voltou. O DELETE devolve a linha: só quem apagou avisa a volta, e só do que tinha sido avisado.
  const voltaram: string[] = [];
  for (const chave of abertos.keys()) {
    if (problemas.has(chave)) continue;
    const { data, error } = await admin.from('alertas_operacao').delete().eq('chave', chave).select('chave, avisado_em');
    if (error) {
      await registrarFalha({ origem: ORIGEM, extra: { etapa: 'fechar_alerta' } }, error);
      continue;
    }
    for (const linha of (data || []) as Array<Pick<AlertaLinha, 'chave' | 'avisado_em'>>) {
      corpo.alertas_fechados += 1;
      // Configuração completada e caso de cobrança resolvido são trabalho do próprio dono: não geram "voltou ao normal".
      if (linha.avisado_em && !linha.chave.startsWith('aviso:') && !ehDeCobranca(linha.chave)) voltaram.push(rotuloDoAlerta(linha.chave));
    }
  }
  if (bancoForaDesde) {
    if (bancoForaAvisado) voltaram.push(ROTULOS.banco);
    bancoForaDesde = null;
    bancoForaAvisado = false;
  }

  // E-mail de "parou": o que abriu agora, o que ficou sem aviso numa passada anterior (Resend fora, por exemplo) e, uma vez
  // por dia, o que continua parado. O que só falta completar sai uma vez.
  const pendencia = pendenciaDoEmail();
  const origem = origemParaEmail();
  const repetirAntesDe = new Date(agora - REPETIR_AVISO_MS).toISOString();
  const venceu = (chave: string) => {
    const avisado = abertos.get(chave)?.avisado_em;
    return !avisado || (!chave.startsWith('aviso:') && new Date(avisado).toISOString() < repetirAntesDe);
  };
  const aAvisar = [...problemas.keys()].filter((chave) => novos.has(chave) || (abertos.has(chave) && venceu(chave)));
  // Os destinatários só são procurados quando há o que mandar: a lista dos donos custa uma consulta por dono.
  const para = !pendencia && (aAvisar.length > 0 || voltaram.length > 0) ? await emailsDosDonos(admin) : [];
  corpo.email.destinatarios = para.length;
  if (aAvisar.length > 0) {
    if (pendencia || para.length === 0) {
      corpo.email.nao_enviados += 1;
      corpo.avisos.push(`O alerta ficou registrado, mas o e-mail não saiu: ${pendencia ? `${pendencia}.` : SEM_DESTINATARIO}`);
    } else {
      // Reserva antes de enviar: com duas execuções juntas, só uma manda o e-mail de cada alerta.
      const reserva = await admin
        .from('alertas_operacao')
        .update({ avisado_em: agoraData.toISOString() })
        .in('chave', aAvisar)
        .or(`avisado_em.is.null,avisado_em.lt.${repetirAntesDe}`)
        .select('chave, detalhe');
      if (reserva.error) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'reservar_aviso' } }, reserva.error);
      const reservados = (reserva.data || []) as Array<Pick<AlertaLinha, 'chave' | 'detalhe'>>;
      for (const { chaves, pronto } of emailsDosAlertas(reservados, origem)) {
        const envio = await enviarEmail({ para, ...pronto, categoria: CATEGORIA_EMAIL });
        if (envio.ok) { corpo.email.enviados += 1; continue; }
        corpo.email.nao_enviados += 1;
        corpo.avisos.push(`O alerta ficou registrado, mas o e-mail não saiu: ${envio.erro} A próxima execução tenta de novo.`);
        const { error: erroVolta } = await admin.from('alertas_operacao').update({ avisado_em: null }).in('chave', chaves);
        if (erroVolta) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'desfazer_aviso' } }, erroVolta);
        await registrarFalha({ origem: ORIGEM, extra: { etapa: 'email_parou', status: envio.status ?? 0 } }, new Error(envio.erro));
      }
    }
  }

  // E-mail de "voltou".
  if (voltaram.length > 0) {
    if (pendencia || para.length === 0) {
      corpo.email.nao_enviados += 1;
      corpo.avisos.push(`O alerta foi fechado, mas o e-mail de volta ao normal não saiu: ${pendencia ? `${pendencia}.` : SEM_DESTINATARIO}`);
    } else {
      const continuam = [...new Set([...problemas.keys()].filter((chave) => !chave.startsWith('aviso:') && !ehDeCobranca(chave)).map(rotuloDoAlerta))];
      const pronto = continuam.length === 0
        ? emailAlertaOperacao({ voltou: true, itens: voltaram, origem })
        : emailVoltouEmParte(voltaram, continuam);
      const envio = await enviarEmail({ para, ...pronto, categoria: CATEGORIA_EMAIL });
      if (envio.ok) corpo.email.enviados += 1;
      else {
        corpo.email.nao_enviados += 1;
        corpo.avisos.push(`O alerta foi fechado, mas o e-mail de volta ao normal não saiu: ${envio.erro}`);
        await registrarFalha({ origem: ORIGEM, extra: { etapa: 'email_voltou', status: envio.status ?? 0 } }, new Error(envio.erro));
      }
    }
  }

  corpo.limpeza = await limparAntigos(admin, agora);

  const depois = await admin.from('alertas_operacao').select('chave, parado_desde, avisado_em, detalhe').order('parado_desde', { ascending: true });
  if (depois.error) throw depois.error;
  corpo.itens = ((depois.data || []) as AlertaLinha[]).map((linha) => ({
    chave: linha.chave,
    rotulo: rotuloDoAlerta(linha.chave),
    detalhe: linha.detalhe || '',
    desde: linha.parado_desde,
    avisado: Boolean(linha.avisado_em),
  }));
  corpo.alertas_abertos = corpo.itens.length;
  corpo.alertas_novos = novos.size;
  corpo.tudo_normal = corpo.itens.every((item) => item.chave.startsWith('aviso:'));
  corpo.ok = true;
  return corpo;
}

/**
 * Uma passada do vigia. 200 quando conferiu (mesmo achando problema), 503
 * quando o banco não respondeu, 500 quando parou no meio.
 */
export async function rodarVigia(): Promise<{ status: number; corpo: RespostaVigia }> {
  const agora = new Date();
  let admin: Admin | null = null;
  try {
    admin = createSupabaseAdmin();
  } catch (erro) {
    return vigiaSemBanco(agora, erro);
  }
  const banco = await bancoResponde(admin);
  if (!banco.ok) return vigiaSemBanco(agora, banco.erro);

  const cliente = admin;
  const saida: { corpo?: RespostaVigia } = {};
  const resultado = await executarRotina(cliente, 'vigia', async () => {
    const corpo = await verificar(cliente, agora);
    saida.corpo = corpo;
    return {
      ok: true,
      resumo: {
        alertas_abertos: corpo.alertas_abertos,
        alertas_novos: corpo.alertas_novos,
        alertas_fechados: corpo.alertas_fechados,
        emails_enviados: corpo.email.enviados,
        emails_nao_enviados: corpo.email.nao_enviados,
        falhas_apagadas: corpo.limpeza.falhas_apagadas,
        execucoes_apagadas: corpo.limpeza.execucoes_apagadas,
      },
    };
  });
  if (resultado.ok && saida.corpo) return { status: 200, corpo: saida.corpo };
  const corpo = respostaVazia(agora);
  corpo.banco = true;
  corpo.avisos.push('O vigia parou com erro antes de terminar. O motivo está nas falhas do servidor (origem rotina/vigia).');
  return { status: 500, corpo };
}
