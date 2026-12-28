import { createHash } from 'node:crypto';
import { enderecoDoServico } from '../comum/servicosExternos';

/**
 * Envio de e-mail pela Resend (servidor).
 *
 * Regra da casa: e-mail só "saiu" quando a Resend respondeu 2xx. Chave
 * ausente, remetente ausente ou recusa da Resend voltam como `ok: false`
 * com o motivo — quem chama decide o que mostrar, mas nunca trata como
 * enviado.
 *
 * `enviarEmail` manda um. `enviarEmails` manda vários por chamada (a Resend
 * aceita até 100 em /emails/batch) e devolve um resultado para cada um.
 *
 * Recusas que passam sozinhas não são defeito do e-mail:
 *   - ritmo (429 por segundo): espera o que a Resend pedir e continua;
 *   - cota do dia ou do mês (429): para, e o que sobrou volta com
 *     `adiado: true`, para a próxima passada.
 *
 * Variáveis: RESEND_API_KEY e RESEND_FROM_EMAIL (remetente num domínio
 * verificado na Resend, ex.: "Ortus <nao-responda@seudominio.com.br>").
 */

export type ResultadoEmail =
  | { ok: true; id: string | null }
  /**
   * `adiado`   não é defeito deste e-mail (tempo, ritmo ou `cota`): vai na próxima passada.
   * `recusado` a Resend não aceita este endereço ou este texto: insistir dá no mesmo.
   * `incerto`  ela não respondeu e pode ter aceitado: repetir com `semRepetir` não manda em dobro.
   * `geral`    a chave, o remetente, a rede deste servidor ou a própria Resend: nenhum e-mail sairia agora, e a
   *            culpa não é deste.
   * `chamada`  em `enviarEmails`: quem tem o mesmo número foi (ou iria) junto, e é a chamada inteira que a Resend reconhece.
   */
  | { ok: false; erro: string; status?: number; adiado?: boolean; cota?: boolean; recusado?: boolean; incerto?: boolean; geral?: boolean; chamada?: number };

export type PedidoEmail = {
  para: string | string[];
  assunto: string;
  texto: string;
  html?: string;
  /** Endereço que recebe a resposta (ex.: o e-mail da clínica no lembrete). */
  responderPara?: string | null;
  /** Rótulo para as estatísticas da Resend: "convite", "lembrete", "cobranca"… */
  categoria?: string;
};

/** Limite da Resend por chamada em /emails/batch. */
export const EMAILS_POR_LOTE = 100;
/** A Resend aceita 2 chamadas por segundo por conta. */
const ENTRE_CHAMADAS_MS = 550;
const TEMPO_LIMITE_MS = 15_000;
/** Depois do prazo nenhuma chamada começa; a que já estava no ar tem mais isto para responder. */
const FOLGA_MS = 8_000;
/** Tantas recusas de conteúdo sem nenhum aceite: o defeito é do servidor (remetente, por exemplo), não dos endereços. */
export const RECUSAS_EM_SERIE = 5;

// Só o que a Resend aceita: um endereço com acento ou ponto dobrado derrubaria a chamada inteira.
const EMAIL_VALIDO = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;

export function emailValido(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.length <= 254 && EMAIL_VALIDO.test(valor.trim());
}

/** Remetente configurado, ou '' quando falta. Sem remetente padrão: domínio não verificado a Resend recusa. */
function remetente(): string {
  return (process.env.RESEND_FROM_EMAIL || '').trim();
}

export function resendConfigurado(): boolean {
  return Boolean((process.env.RESEND_API_KEY || '').trim() && remetente());
}

/** O que falta para o e-mail funcionar, em português, ou null quando está tudo configurado. */
export function pendenciaDoEmail(): string | null {
  if (!(process.env.RESEND_API_KEY || '').trim()) return 'RESEND_API_KEY não configurada';
  if (!remetente()) return 'RESEND_FROM_EMAIL não configurado';
  return null;
}

function escapar(texto: string): string {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const pausa = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Uma chamada por vez, no ritmo que a Resend aceita, para todo este processo. */
let livreEm = 0;
async function esperarVez() {
  const agora = Date.now();
  const espera = Math.max(0, livreEm - agora);
  livreEm = Math.max(agora, livreEm) + ENTRE_CHAMADAS_MS;
  if (espera > 0) await pausa(espera);
}

type Corpo = Record<string, unknown>;

function montarCorpo(pedido: PedidoEmail): { corpo: Corpo } | { erro: string } {
  const destinatarios = (Array.isArray(pedido.para) ? pedido.para : [pedido.para]).map((p) => String(p || '').trim()).filter(Boolean);
  if (destinatarios.length === 0) return { erro: 'Destinatário vazio.' };
  if (destinatarios.some((p) => !emailValido(p))) return { erro: 'Endereço de e-mail inválido.' };
  const corpo: Corpo = {
    from: remetente(),
    to: destinatarios,
    subject: pedido.assunto.slice(0, 200),
    text: pedido.texto,
    html: pedido.html || `<p>${escapar(pedido.texto).replace(/\n/g, '<br/>')}</p>`,
  };
  if (pedido.responderPara && emailValido(pedido.responderPara)) corpo.reply_to = pedido.responderPara.trim();
  if (pedido.categoria) corpo.tags = [{ name: 'categoria', value: pedido.categoria.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 50) }];
  return { corpo };
}

type Recusa = {
  ok: false;
  erro: string;
  status?: number;
  /**
   * ritmo: chamadas demais agora. cota: acabou o dia ou o mês. conteudo: algum e-mail da chamada foi recusado.
   * sem_rede: o pedido nem saiu deste servidor. sem_resposta: saiu, e não se sabe o que houve.
   */
  tipo: 'ritmo' | 'cota' | 'conteudo' | 'sem_rede' | 'sem_resposta' | 'outro';
  esperarMs?: number;
};

/** A Resend devolve `{ name, message, statusCode }`. Fica só a mensagem, sem repetir o destinatário. */
async function lerRecusa(resposta: Response): Promise<Recusa> {
  const bruto = await resposta.text().catch(() => '');
  let mensagem = bruto;
  let nome = '';
  try {
    const dados = JSON.parse(bruto) as { message?: unknown; name?: unknown };
    if (typeof dados.name === 'string') nome = dados.name;
    if (typeof dados.message === 'string' && dados.message) mensagem = dados.message;
    else if (nome) mensagem = nome;
  } catch {
    /* corpo não é JSON: usa o texto */
  }
  mensagem = mensagem.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[e-mail]').slice(0, 240).trim();
  const { status } = resposta;
  const cota = status === 429 && /quota/i.test(`${nome} ${mensagem}`);
  const segundos = Number(resposta.headers.get('retry-after'));
  return {
    ok: false,
    status,
    erro: mensagem ? `A Resend recusou o envio (${status}): ${mensagem}` : `A Resend recusou o envio (${status}).`,
    // 409: a mesma chamada ainda está sendo atendida lá; esperar e perguntar de novo devolve o resultado dela.
    tipo: cota ? 'cota' : status === 429 || status === 409 ? 'ritmo' : status === 400 || status === 422 ? 'conteudo' : 'outro',
    ...(Number.isFinite(segundos) && segundos > 0 ? { esperarMs: Math.min(segundos, 30) * 1000 } : {}),
  };
}

/** Falhas de antes da ligação: a Resend com certeza não recebeu nada. */
const NAO_SAIU = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT']);

async function chamar(caminho: '/emails' | '/emails/batch', corpo: unknown, chave: string, ate: number): Promise<{ ok: true; dados: unknown } | Recusa> {
  await esperarVez();
  try {
    const resposta = await fetch(`${enderecoDoServico('RESEND', 'https://api.resend.com')}${caminho}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${(process.env.RESEND_API_KEY || '').trim()}`,
        'Content-Type': 'application/json',
        // Repetir a chamada com a mesma chave não manda duas vezes.
        'Idempotency-Key': chave,
      },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(Math.max(1000, Math.min(TEMPO_LIMITE_MS, ate + FOLGA_MS - Date.now()))),
    });
    if (!resposta.ok) return await lerRecusa(resposta);
    return { ok: true, dados: await resposta.json().catch(() => ({})) };
  } catch (e) {
    const codigo = String((e as { cause?: { code?: unknown } } | null)?.cause?.code ?? '');
    if (NAO_SAIU.has(codigo)) return { ok: false, tipo: 'sem_rede', erro: 'E-mail não enviado: este servidor não conseguiu chegar à Resend.' };
    const motivo = e instanceof Error && e.name === 'TimeoutError' ? 'a Resend não respondeu a tempo' : 'falha de rede ao falar com a Resend';
    return { ok: false, tipo: 'sem_resposta', erro: `E-mail não enviado: ${motivo}.` };
  }
}

/**
 * Ritmo e falta de resposta: espera e tenta de novo com a mesma chave, enquanto couber no prazo.
 *
 * A chave é sorteada, porque o alerta que volta todo dia tem o mesmo texto e não pode ser engolido. Com
 * `semRepetir` ela sai do próprio conteúdo: por 24 horas a Resend reconhece o mesmo envio e não manda de novo,
 * mesmo que a repetição venha de outra passada da rotina.
 */
async function insistir(caminho: '/emails' | '/emails/batch', corpo: unknown, ate: number, semRepetir = false) {
  const chave = semRepetir ? `ortus-${createHash('sha256').update(JSON.stringify(corpo)).digest('hex')}` : crypto.randomUUID();
  let ficouSemResposta = false;
  for (let tentativa = 1; ; tentativa += 1) {
    const r = await chamar(caminho, corpo, chave, ate);
    if (r.ok) return r;
    // Se uma chamada anterior ficou sem resposta, a rede que caiu ou a cota que acabou agora não dizem que ela não chegou.
    const final: Recusa = ficouSemResposta && ['ritmo', 'cota', 'sem_rede'].includes(r.tipo) ? { ...r, tipo: 'sem_resposta' } : r;
    ficouSemResposta ||= r.tipo === 'sem_resposta';
    if (!['ritmo', 'sem_rede', 'sem_resposta'].includes(r.tipo)) return final;
    const espera = r.esperarMs ?? Math.min(1000 * 2 ** (tentativa - 1), 8000);
    if (tentativa >= (r.tipo === 'ritmo' ? 6 : 2) || Date.now() + espera > ate) return final;
    await pausa(espera);
  }
}

/** O que a recusa quer dizer para quem vai decidir se tenta de novo. */
function marcasDa(r: Recusa): Pick<Extract<ResultadoEmail, { ok: false }>, 'adiado' | 'cota' | 'recusado' | 'incerto' | 'geral'> {
  if (r.tipo === 'cota') return { adiado: true, cota: true };
  if (r.tipo === 'ritmo') return { adiado: true };
  if (r.tipo === 'conteudo') return { recusado: true };
  return r.tipo === 'sem_resposta' ? { incerto: true } : { geral: true };
}

const idDe = (dados: unknown): string | null => {
  const id = (dados as { id?: unknown } | null)?.id;
  return typeof id === 'string' ? id : null;
};

export async function enviarEmail(pedido: PedidoEmail): Promise<ResultadoEmail> {
  const pendencia = pendenciaDoEmail();
  if (pendencia) return { ok: false, erro: `E-mail não configurado: ${pendencia}.` };
  const montado = montarCorpo(pedido);
  if ('erro' in montado) return { ok: false, erro: montado.erro, recusado: true };
  // Há gente esperando a resposta: insiste por poucos segundos.
  const r = await insistir('/emails', montado.corpo, Date.now() + 6_000);
  return r.ok ? { ok: true, id: idDe(r.dados) } : { ok: false, erro: r.erro, status: r.status, ...marcasDa(r) };
}

/**
 * Vários e-mails de uma vez. O resultado vem na ordem dos pedidos.
 *
 * Um endereço que a Resend não aceita derruba a chamada inteira: o lote é
 * dividido ao meio até sobrar só ele, e os outros saem. O mesmo vale para a
 * cota: manda o que ainda cabe. `ate` é o instante (ms) em que para de
 * começar chamadas; `semRepetir`, ver `insistir`. `refeito`: este lote pode já
 * ter ido, e a cota não o divide, porque em pedaços a Resend não o reconhece.
 */
export async function enviarEmails(pedidos: PedidoEmail[], opcoes: { ate?: number; semRepetir?: boolean; refeito?: boolean } = {}): Promise<ResultadoEmail[]> {
  const pendencia = pendenciaDoEmail();
  if (pendencia) return pedidos.map(() => ({ ok: false, erro: `E-mail não configurado: ${pendencia}.` }));
  const ate = opcoes.ate ?? Date.now() + 45_000;
  const saida: ResultadoEmail[] = pedidos.map(() => ({ ok: false, erro: 'Não enviado: o tempo desta passada acabou.', adiado: true }));
  const prontos: Array<{ i: number; corpo: Corpo }> = [];
  pedidos.forEach((pedido, i) => {
    const montado = montarCorpo(pedido);
    if ('erro' in montado) saida[i] = { ok: false, erro: montado.erro, recusado: true };
    else prontos.push({ i, corpo: montado.corpo });
  });

  let parou: Recusa | null = null;
  let aceitos = 0;
  let recusados = 0;
  let chamadas = 0;
  const mandar = async (parte: typeof prontos): Promise<void> => {
    const chamada = chamadas += 1;
    if (parou) {
      const { erro, status, tipo } = parou;
      parte.forEach(({ i }) => { saida[i] = { ok: false, erro, status, adiado: true, chamada, ...(tipo === 'cota' ? { cota: true } : {}) }; });
      return;
    }
    if (Date.now() >= ate) {
      parte.forEach(({ i }) => { Object.assign(saida[i], { chamada }); }); // fica com o "adiado" de partida
      return;
    }
    const r = parte.length === 1
      ? await insistir('/emails', parte[0].corpo, ate, opcoes.semRepetir)
      // O lote não leva `tags`: a Resend não garante esse campo em /emails/batch.
      : await insistir('/emails/batch', parte.map(({ corpo }) => { const { tags: _tags, ...resto } = corpo; return resto; }), ate, opcoes.semRepetir);
    if (r.ok) {
      aceitos += parte.length;
      const ids = parte.length === 1 ? [r.dados] : ((r.dados as { data?: unknown[] } | null)?.data ?? []);
      parte.forEach(({ i }, n) => { saida[i] = { ok: true, id: idDe(ids[n]) }; });
      return;
    }
    if (parte.length > 1 && (r.tipo === 'conteudo' || (r.tipo === 'cota' && !opcoes.refeito))) {
      const meio = Math.ceil(parte.length / 2);
      await mandar(parte.slice(0, meio));
      await mandar(parte.slice(meio));
      return;
    }
    parte.forEach(({ i }) => { saida[i] = { ok: false, erro: r.erro, status: r.status, chamada, ...marcasDa(r) }; });
    if (r.tipo === 'conteudo') recusados += 1;
    // Cota, credencial recusada ou serviço fora: o resto teria a mesma resposta.
    if (r.tipo !== 'conteudo' || (aceitos === 0 && recusados >= RECUSAS_EM_SERIE)) parou = r;
  };
  for (let n = 0; n < prontos.length; n += EMAILS_POR_LOTE) await mandar(prontos.slice(n, n + EMAILS_POR_LOTE));
  return saida;
}
