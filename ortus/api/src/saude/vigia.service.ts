import { Injectable } from '@nestjs/common';
import { avisoSemSentido, type TipoDeAviso } from '@/lib/assinaturas';
import { ROTINAS, type NomeRotina } from '@/lib/rotinas';
import { chamarWhatsappGateway, modoWhatsapp, type MotivoFalha } from '@/lib/whatsappGateway';
import { r2Configurado } from '../arquivos/r2';
import { avisoSemDestino, MAX_TENTATIVAS_AVISO } from '../assinaturas/avisos';
import { PagamentoService } from '../assinaturas/pagamento.service';
import { BancoService, json } from '../banco/banco.service';
import { decifrar } from '../comum/cifra';
import { enderecoPublico, origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { RotinasService } from '../comum/rotinas.service';
import { enviarEmail, pendenciaDoEmail } from '../email/email';
import { emailAlertaCobranca, emailAlertaOperacao, emailConfiguracaoIncompleta, emailLivre, type EmailPronto } from '../email/modelos';
import {
  ehDeCobranca, emailsFixos, fraseDaCompraSemConta, fraseDoAcessoQueNaoSaiu, fraseDoPagamentoAConferir, SEM_DESTINATARIO,
} from './alertas';
import { AlertasService } from './alertas.service';
import { conferirConfiguracao, type ItemDeConfiguracao } from './configuracao';
import { aceitaGravar, espacoNoDisco, pastaDasCopias, problemaDaCopia, problemaDoDisco, versao } from './maquina';

/**
 * Saúde do servidor e vigia da operação (passo a passo em docs/OPERACAO.md).
 *
 *   saude()  GET /api/saude, para o monitor externo: se o banco responde, se a
 *            configuração obrigatória existe, se o vigia está dando sinal e a
 *            versão. Nada de clínica, e-mail, contagem nem nome ou valor de
 *            variável.
 *   rodar()  GET /api/saude/vigia, só o agendador: confere as rotinas, a cópia
 *            diária do banco, o disco, a configuração do servidor, as falhas
 *            desde a última conferência, o gateway do WhatsApp e o que ficou
 *            parado na cobrança; abre e fecha alertas em `alertas_operacao` e
 *            avisa os donos por e-mail quando algo para, uma vez por dia
 *            enquanto durar e quando volta.
 */

const ORIGEM = 'api/saude/vigia';
const CATEGORIA_EMAIL = 'alerta';
const HORA_MS = 3_600_000;
const TEMPO_CONSULTA_MS = 5_000;
const TEMPO_GATEWAY_MS = 5_000;
/** Falhas desde a última conferência: o alerta abre acima de 20 e só fecha com 10 ou menos, para não abrir e fechar a cada execução. */
const FALHAS_ABRE = 20;
const FALHAS_FECHA = 10;
/** Cada chamada de rotina dura no máximo 2 min: começou há mais de 20 e não fechou, foi interrompida. */
const EXECUCAO_INTERROMPIDA_MS = 20 * 60_000;
/** Janela das falhas: do começo da última passada do vigia até agora, com piso e teto. */
const JANELA_MINIMA_HORAS = 1;
const JANELA_MAXIMA_HORAS = 26;
/** O e-mail volta enquanto o problema durar. Um pouco menos de um dia, para não pular um dia por minutos. */
const REPETIR_AVISO_MS = 20 * HORA_MS;
const GUARDA_FALHAS_DIAS = 30;
const GUARDA_EXECUCOES_DIAS = 90;
const SAUDE_GUARDADA_MS = 10_000;

const ROTULOS: Record<string, string> = {
  banco: 'Banco de dados',
  falhas: 'Falhas do servidor',
  whatsapp: 'Gateway do WhatsApp',
  copia_banco: 'Cópia diária do banco',
  disco: 'Disco do servidor',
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
  sem_agente: 'o auxiliar do WhatsApp não está conectado',
};

type Alerta = { chave: string; parado_desde: string; avisado_em: string | null; detalhe: string | null };
type Batimento = { iniciou_em: string; terminou_em: string | null; ok: boolean | null; resumo?: Record<string, unknown> | null };
type Situacao = { estado: 'ok' | 'sem_registro' } | { estado: 'parada' | 'falhou' | 'nao_terminou'; em: string };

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

/** Banco travado conta como banco fora: o monitor e o vigia não esperam por ele. */
const comPrazo = <T>(consulta: Promise<T>): Promise<T> => Promise.race([
  consulta,
  new Promise<never>((_, recusar) => { setTimeout(recusar, TEMPO_CONSULTA_MS, new Error('O banco não respondeu a tempo.')).unref(); }),
]);

/** Rotina sem batimento dentro da tolerância está parada; batimento com ok=false, falhou. */
function situacaoDaRotina(linha: Batimento | null | undefined, toleranciaHoras: number, agora: number): Situacao {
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
  const esperado = `O vigia espera uma execução a cada ${toleranciaHoras} h no máximo; confira o timer dela na VM.`;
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

export type EstadoAgendador = 'ok' | 'atrasado' | 'falhou' | 'sem_registro' | 'desconhecido';

export type SaudePublica = {
  ok: boolean;
  banco: 'ok' | 'erro';
  configuracao: 'ok' | 'incompleta';
  agendador: EstadoAgendador;
  versao: string;
  verificado_em: string;
};

type RespostaSaude = { status: number; corpo: SaudePublica };

export type ItemVigia = { chave: string; rotulo: string; detalhe: string; desde: string; avisado: boolean };

/** Números e verdadeiro/falso no primeiro e no segundo nível: é o que o deploy/chamar-rotina.sh leva para o journal. */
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

/** Um e-mail por assunto: o que parou, o que falta completar e o que a cobrança deixou para uma pessoa. */
function emailsDosAlertas(linhas: Array<Pick<Alerta, 'chave' | 'detalhe'>>, origem: string): Array<{ chaves: string[]; pronto: EmailPronto }> {
  const texto = (l: Pick<Alerta, 'chave' | 'detalhe'>) => l.detalhe || rotuloDoAlerta(l.chave);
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

type Levantamento = { problemas: Map<string, string>; rotinas: number; whatsapp: boolean; falhas: number; janelaMs: number };

@Injectable()
export class VigiaService {
  private guardada: { ate: number; resposta: Promise<RespostaSaude> } | null = null;

  /** Com o banco fora não há `alertas_operacao`: quem lembra se o aviso já saiu é este processo. */
  private bancoFora: { desde: string; avisado: boolean } | null = null;

  constructor(
    private readonly banco: BancoService,
    private readonly registro: RegistroService,
    private readonly rotinas: RotinasService,
    private readonly alertas: AlertasService,
    private readonly pagamento: PagamentoService,
  ) {}

  // ---------------------------------------------------------------------
  // GET /api/saude
  // ---------------------------------------------------------------------

  /** A rota é pública: uma rajada de chamadas reaproveita a mesma medição por 10 s em vez de consultar o banco a cada uma. */
  saude(): Promise<RespostaSaude> {
    const agora = Date.now();
    if (this.guardada && this.guardada.ate > agora) return this.guardada.resposta;
    const resposta = this.medir(agora);
    this.guardada = { ate: agora + SAUDE_GUARDADA_MS, resposta };
    return resposta;
  }

  /** A API está de pé e o banco responde? É só o que a publicação precisa saber da versão que acabou de subir. */
  async viva(): Promise<boolean> {
    return comPrazo(this.banco.valor('SELECT 1')).then(() => true, () => false);
  }

  private async medir(agora: number): Promise<RespostaSaude> {
    let banco: SaudePublica['banco'] = 'erro';
    let agendador: EstadoAgendador = 'desconhecido';
    // O que dá para saber sem ler o banco. O resto o vigia confere e deixa em `alertas_operacao`.
    let completa = enderecoPublico().fonte !== 'nenhum' && Boolean((process.env.CRON_SECRET || '').trim());
    try {
      const lido = (await comPrazo(this.banco.linha<{ vigia: Batimento | null; falta_configurar: boolean }>(
        `SELECT (SELECT to_json(r)
                   FROM (SELECT iniciou_em, terminou_em, ok FROM rotinas_execucoes
                          WHERE rotina = 'vigia' ORDER BY iniciou_em DESC LIMIT 1) AS r) AS vigia,
                EXISTS (SELECT 1 FROM alertas_operacao WHERE chave LIKE 'config:%') AS falta_configurar`,
      )))!;
      banco = 'ok';
      completa &&= !lido.falta_configurar;
      const { estado } = situacaoDaRotina(lido.vigia, ROTINAS.vigia.toleranciaHoras, agora);
      agendador = estado === 'ok' || estado === 'sem_registro' ? estado : estado === 'parada' ? 'atrasado' : 'falhou';
    } catch (erro) {
      // Sem esperar: com o banco travado, gravar a falha também travaria a resposta ao monitor.
      void this.registro.falha({ origem: 'api/saude', extra: { etapa: 'banco' } }, erro);
    }
    return {
      // 503 quando o banco não responde ou quando o vigia, que já rodou, parou de dar sinal.
      status: banco === 'erro' || agendador === 'atrasado' || agendador === 'falhou' ? 503 : 200,
      corpo: {
        ok: banco === 'ok' && completa && agendador === 'ok',
        banco,
        configuracao: completa ? 'ok' : 'incompleta',
        agendador,
        versao: versao(),
        verificado_em: new Date(agora).toISOString(),
      },
    };
  }

  // ---------------------------------------------------------------------
  // GET /api/saude/vigia
  // ---------------------------------------------------------------------

  /** Uma passada do vigia. 200 quando conferiu (mesmo achando problema), 503 quando o banco não respondeu, 500 quando parou no meio. */
  async rodar(): Promise<{ status: number; corpo: RespostaVigia }> {
    const agora = new Date();
    try {
      await comPrazo(this.banco.valor('SELECT 1'));
    } catch (erro) {
      return this.semBanco(agora, erro);
    }
    const saida: { corpo?: RespostaVigia } = {};
    const { ok } = await this.rotinas.executar('vigia', async () => {
      const corpo = await this.verificar(agora);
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
    if (ok && saida.corpo) return { status: 200, corpo: saida.corpo };
    const corpo = respostaVazia(agora);
    corpo.banco = true;
    corpo.avisos.push('O vigia parou com erro antes de terminar. O motivo está nas falhas do servidor (origem rotina/vigia).');
    return { status: 500, corpo };
  }

  private async semBanco(agora: Date, erro: unknown): Promise<{ status: number; corpo: RespostaVigia }> {
    void this.registro.falha({ origem: ORIGEM, extra: { etapa: 'banco' } }, erro);
    const fora = this.bancoFora ??= { desde: agora.toISOString(), avisado: false };
    const corpo = respostaVazia(agora);
    const detalhe = `${ROTULOS.banco}: não respondeu ao vigia desde ${quando(fora.desde)}.`;
    corpo.avisos.push('O banco não respondeu: nada foi conferido nem gravado nesta execução.');
    // O e-mail dos donos mora no banco: com ele fora, só a lista fixa serve.
    const para = emailsFixos();
    corpo.email.destinatarios = para.length;
    if (!fora.avisado) {
      const pendencia = pendenciaDoEmail();
      let motivo = pendencia ? `${pendencia}.` : para.length === 0 ? 'com o banco fora, só ALERTA_EMAILS diz para quem mandar.' : '';
      if (!motivo) {
        const envio = await enviarEmail({ para, ...emailAlertaOperacao({ voltou: false, itens: [detalhe], origem: origemParaEmail() }), categoria: CATEGORIA_EMAIL });
        fora.avisado = envio.ok;
        if (!envio.ok) motivo = envio.erro;
      }
      if (motivo) {
        corpo.email.nao_enviados = 1;
        corpo.avisos.push(`O e-mail de alerta não saiu: ${motivo}`);
      } else {
        corpo.email.enviados = 1;
      }
    }
    corpo.alertas_abertos = 1;
    corpo.itens.push({ chave: 'banco', rotulo: ROTULOS.banco, detalhe, desde: fora.desde, avisado: fora.avisado });
    return { status: 503, corpo };
  }

  private async verificar(agoraData: Date): Promise<RespostaVigia> {
    const agora = agoraData.getTime();
    const corpo = respostaVazia(agoraData);
    corpo.banco = true;

    const lerAlertas = () => this.banco.linhas<Alerta>('SELECT chave, parado_desde, avisado_em, detalhe FROM alertas_operacao ORDER BY parado_desde');
    const abertos = new Map((await lerAlertas()).map((alerta) => [alerta.chave, alerta]));

    const { problemas, rotinas, whatsapp, falhas, janelaMs } = await this.levantarProblemas(agora, abertos);
    corpo.conferido = { rotinas, whatsapp, falhas, janela_horas: Math.round(janelaMs / HORA_MS) };

    // Abre o que parou agora; do que continua parado, só atualiza a descrição.
    const achados = json([...problemas].map(([chave, detalhe]) => ({ chave, detalhe })));
    await this.banco.executar(
      `UPDATE alertas_operacao AS a SET detalhe = x.detalhe
         FROM jsonb_to_recordset($1) AS x(chave text, detalhe text)
        WHERE a.chave = x.chave AND a.detalhe IS DISTINCT FROM x.detalhe`,
      [achados],
    );
    // Outra execução pode ter aberto o mesmo alerta agora há pouco: só conta como novo o que nasceu aqui.
    const novos = new Set((await this.banco.linhas<{ chave: string }>(
      `INSERT INTO alertas_operacao (chave, detalhe, parado_desde)
       SELECT x.chave, x.detalhe, $2::timestamptz FROM jsonb_to_recordset($1) AS x(chave text, detalhe text)
       ON CONFLICT (chave) DO NOTHING
       RETURNING chave`,
      [achados, agoraData.toISOString()],
    )).map((linha) => linha.chave));

    // Fecha o que voltou. O DELETE devolve a linha: só quem apagou avisa a volta, e só do que tinha sido avisado.
    const fechados = await this.banco.linhas<Pick<Alerta, 'chave' | 'avisado_em'>>(
      'DELETE FROM alertas_operacao WHERE chave = ANY ($1) RETURNING chave, avisado_em', [[...abertos.keys()].filter((chave) => !problemas.has(chave))],
    );
    corpo.alertas_fechados = fechados.length;
    // Configuração completada e caso de cobrança resolvido são trabalho do próprio dono: não geram "voltou ao normal".
    const voltaram = fechados.filter((a) => a.avisado_em && !a.chave.startsWith('aviso:') && !ehDeCobranca(a.chave)).map((a) => rotuloDoAlerta(a.chave));
    if (this.bancoFora?.avisado) voltaram.push(ROTULOS.banco);
    this.bancoFora = null;

    // E-mail de "parou": o que abriu agora, o que ficou sem aviso numa passada anterior (Resend fora, por exemplo) e, uma vez
    // por dia, o que continua parado. O que só falta completar sai uma vez.
    const pendencia = pendenciaDoEmail();
    const origem = origemParaEmail();
    const repetirAntesDe = agora - REPETIR_AVISO_MS;
    const venceu = (chave: string) => {
      const avisado = abertos.get(chave)?.avisado_em;
      return !avisado || (!chave.startsWith('aviso:') && Date.parse(avisado) < repetirAntesDe);
    };
    const aAvisar = [...problemas.keys()].filter((chave) => novos.has(chave) || (abertos.has(chave) && venceu(chave)));
    const para = !pendencia && (aAvisar.length > 0 || voltaram.length > 0) ? await this.alertas.emailsDosDonos() : [];
    const semEnvio = pendencia ? `${pendencia}.` : para.length === 0 ? SEM_DESTINATARIO : null;
    corpo.email.destinatarios = para.length;
    if (aAvisar.length > 0 && semEnvio) {
      corpo.email.nao_enviados += 1;
      corpo.avisos.push(`O alerta ficou registrado, mas o e-mail não saiu: ${semEnvio}`);
    } else if (aAvisar.length > 0) {
      // Reserva antes de enviar: com duas execuções juntas, só uma manda o e-mail de cada alerta.
      const reservados = await this.banco.linhas<Pick<Alerta, 'chave' | 'detalhe'>>(
        `UPDATE alertas_operacao SET avisado_em = $1
          WHERE chave = ANY ($2) AND (avisado_em IS NULL OR avisado_em < $3)
          RETURNING chave, detalhe`,
        [agoraData.toISOString(), aAvisar, new Date(repetirAntesDe).toISOString()],
      );
      for (const { chaves, pronto } of emailsDosAlertas(reservados, origem)) {
        const envio = await enviarEmail({ para, ...pronto, categoria: CATEGORIA_EMAIL });
        if (envio.ok) { corpo.email.enviados += 1; continue; }
        corpo.email.nao_enviados += 1;
        corpo.avisos.push(`O alerta ficou registrado, mas o e-mail não saiu: ${envio.erro} A próxima execução tenta de novo.`);
        await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'email_parou', status: envio.status ?? 0 } }, new Error(envio.erro));
        await this.banco.executar('UPDATE alertas_operacao SET avisado_em = NULL WHERE chave = ANY ($1)', [chaves]);
      }
    }

    // E-mail de "voltou".
    if (voltaram.length > 0) {
      let motivo = semEnvio;
      if (!motivo) {
        const continuam = [...new Set([...problemas.keys()].filter((chave) => !chave.startsWith('aviso:') && !ehDeCobranca(chave)).map(rotuloDoAlerta))];
        const pronto = continuam.length === 0
          ? emailAlertaOperacao({ voltou: true, itens: voltaram, origem })
          : emailVoltouEmParte(voltaram, continuam);
        const envio = await enviarEmail({ para, ...pronto, categoria: CATEGORIA_EMAIL });
        if (!envio.ok) {
          motivo = envio.erro;
          await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'email_voltou', status: envio.status ?? 0 } }, new Error(envio.erro));
        }
      }
      if (motivo) {
        corpo.email.nao_enviados += 1;
        corpo.avisos.push(`O alerta foi fechado, mas o e-mail de volta ao normal não saiu: ${motivo}`);
      } else {
        corpo.email.enviados += 1;
      }
    }

    corpo.limpeza = {
      falhas_apagadas: await this.banco.executar('DELETE FROM falhas_servidor WHERE criado_em < now() - make_interval(days => $1)', [GUARDA_FALHAS_DIAS]),
      execucoes_apagadas: await this.banco.executar('DELETE FROM rotinas_execucoes WHERE iniciou_em < now() - make_interval(days => $1)', [GUARDA_EXECUCOES_DIAS]),
    };

    corpo.itens = (await lerAlertas()).map((alerta) => ({
      chave: alerta.chave,
      rotulo: rotuloDoAlerta(alerta.chave),
      detalhe: alerta.detalhe || '',
      desde: alerta.parado_desde,
      avisado: Boolean(alerta.avisado_em),
    }));
    corpo.alertas_abertos = corpo.itens.length;
    corpo.alertas_novos = novos.size;
    corpo.tudo_normal = corpo.itens.every((item) => item.chave.startsWith('aviso:'));
    corpo.ok = true;
    return corpo;
  }

  // ---------------------------------------------------------------------
  // O que cada conferência acha
  // ---------------------------------------------------------------------

  private async levantarProblemas(agora: number, abertos: Map<string, Alerta>): Promise<Levantamento> {
    const problemas = new Map<string, string>();
    // O vigia não confere a si mesmo: quem percebe que ele parou é o GET /api/saude.
    const nomes = (Object.keys(ROTINAS) as NomeRotina[]).filter((nome) => nome !== 'vigia');
    const ultimas = await this.banco.linhas<Batimento & { rotina: NomeRotina }>(
      `SELECT DISTINCT ON (rotina) rotina, iniciou_em, terminou_em, ok, resumo
         FROM rotinas_execucoes
        WHERE rotina = ANY ($1)
        ORDER BY rotina, iniciou_em DESC`,
      [nomes],
    );
    for (const nome of nomes) {
      const ultima = ultimas.find((linha) => linha.rotina === nome);
      const situacao = situacaoDaRotina(ultima, ROTINAS[nome].toleranciaHoras, agora);
      if (nome === 'rapida' && ['falhou', 'nao_terminou'].includes(situacao.estado) && await this.deuCertoHaPouco(nome)) continue;
      const detalhe = descreverRotina(nome, situacao, ultima?.resumo);
      if (detalhe) problemas.set(`rotina:${nome}`, detalhe);
    }

    const { desde, total, principais } = await this.contarFalhas();
    if (total > (abertos.has('falhas') ? FALHAS_FECHA : FALHAS_ABRE)) {
      problemas.set('falhas', `${ROTULOS.falhas}: ${total} desde ${quando(desde)} (o alerta abre acima de ${FALHAS_ABRE}). Mais frequentes: ${principais}.`);
    }

    const copia = await problemaDaCopia(pastaDasCopias(), agora);
    if (copia) problemas.set('copia_banco', `${ROTULOS.copia_banco}: ${copia} Veja o timer da cópia na VM.`);
    const pastaDosArquivos = (process.env.ORTUS_ARQUIVOS_PASTA || '').trim();
    const disco = problemaDoDisco(await espacoNoDisco(['/', pastaDasCopias(), pastaDosArquivos].filter(Boolean)), abertos.has('disco'));
    if (disco) problemas.set('disco', `${ROTULOS.disco}: ${disco}`);

    const gateway = await this.conferirGateway();
    if (gateway.problema) problemas.set('whatsapp', gateway.problema);

    for (const item of await this.lerConfiguracao(pastaDosArquivos)) problemas.set(`${item.nivel === 'aviso' ? 'aviso' : 'config'}:${item.chave}`, item.texto);
    for (const [chave, detalhe] of await this.pendenciasDaCobranca()) problemas.set(chave, detalhe);
    return { problemas, rotinas: nomes.length, whatsapp: gateway.conferido, falhas: total, janelaMs: agora - Date.parse(desde) };
  }

  /**
   * A rotina rápida repete em minutos, e uma passada ruim, com o Google fora do ar por exemplo, se conserta sozinha na
   * seguinte. Só vira alerta se nenhuma deu certo dentro da tolerância.
   */
  private async deuCertoHaPouco(rotina: NomeRotina): Promise<boolean> {
    return (await this.banco.valor<boolean>(
      `SELECT EXISTS (SELECT 1 FROM rotinas_execucoes
                       WHERE rotina = $1 AND ok AND iniciou_em > now() - make_interval(hours => $2))`,
      [rotina, ROTINAS[rotina].toleranciaHoras],
    )) === true;
  }

  /** As falhas desde o começo da última passada inteira do vigia (assim nenhuma fica entre duas), e de onde vieram as mais frequentes. */
  private async contarFalhas(): Promise<{ desde: string; total: number; principais: string }> {
    const desde = (await this.banco.valor<string>(
      // Sem nenhuma passada ainda, vale o teto.
      `SELECT greatest(now() - make_interval(hours => $2),
                       least(now() - make_interval(hours => $1), coalesce(max(iniciou_em), '-infinity')))
         FROM rotinas_execucoes
        WHERE rotina = 'vigia' AND ok`,
      [JANELA_MINIMA_HORAS, JANELA_MAXIMA_HORAS],
    ))!;
    const origens = await this.banco.linhas<{ origem: string; vezes: number; total: number }>(
      `SELECT origem, count(*) AS vezes, sum(count(*)) OVER () AS total
         FROM falhas_servidor
        WHERE criado_em >= $1
        GROUP BY origem
        ORDER BY vezes DESC, max(criado_em) DESC
        LIMIT 3`,
      [desde],
    );
    return { desde, total: origens[0]?.total ?? 0, principais: origens.map((o) => `${o.origem} (${o.vezes})`).join(', ') };
  }

  /** Só quando este servidor tem o gateway configurado; sem ele não há o que vigiar. */
  private async conferirGateway(): Promise<{ conferido: boolean; problema: string | null }> {
    if (modoWhatsapp() !== 'servidor') return { conferido: false, problema: null };
    let resposta = await chamarWhatsappGateway('/saude', { tempoLimiteMs: TEMPO_GATEWAY_MS });
    if (!resposta.ok) {
      // Um reinício do serviço leva poucos segundos: só conta como parado se falhar duas vezes seguidas.
      await new Promise<void>((resolve) => { setTimeout(resolve, 3_000); });
      resposta = await chamarWhatsappGateway('/saude', { tempoLimiteMs: TEMPO_GATEWAY_MS });
    }
    if (resposta.ok) return { conferido: true, problema: null };
    return { conferido: true, problema: `${ROTULOS.whatsapp}: ${MOTIVOS_GATEWAY[resposta.motivo]} (duas tentativas seguidas em /saude).` };
  }

  private async lerConfiguracao(pastaDosArquivos: string): Promise<ItemDeConfiguracao[]> {
    const [lido, pagamento, pastaAceitaArquivo] = await Promise.all([
      this.banco.linha<{ redes: number; planos: number; google_incompleto: boolean; da_integracao: string | null; do_google: string | null }>(
        `SELECT (SELECT count(*) FROM redes WHERE cobranca_automatica) AS redes,
                (SELECT count(*) FROM planos_saas WHERE ativo AND publico AND valor_centavos > 0) AS planos,
                EXISTS (SELECT 1 FROM plataforma_integracoes
                         WHERE chave = 'google' AND ativo
                           AND (coalesce(config ->> 'client_id', '') = '' OR coalesce(segredo_cifrado, '') = '')) AS google_incompleto,
                (SELECT segredo_cifrado FROM plataforma_integracoes WHERE segredo_cifrado IS NOT NULL LIMIT 1) AS da_integracao,
                (SELECT refresh_token_cifrado FROM google_conexoes WHERE ativo LIMIT 1) AS do_google`,
      ),
      this.pagamento.pendencia(),
      pastaDosArquivos && !r2Configurado() ? aceitaGravar(pastaDosArquivos) : false,
    ]);
    // Os segredos guardados abrem com a chave de hoje? Um de cada basta para saber: todos usam a mesma.
    const guardados = [lido!.da_integracao, lido!.do_google].filter((segredo): segredo is string => Boolean(segredo));
    const abre = (segredo: string) => { try { decifrar(segredo); return true; } catch { return false; } };
    return conferirConfiguracao({
      env: { ...process.env, TWILIO_FROM: process.env.TWILIO_FROM || process.env.TWILIO_FROM_NUMBER },
      endereco: enderecoPublico().fonte,
      pastaAceitaArquivo,
      segredos: !guardados.length ? 'nenhum' : guardados.every(abre) ? 'legivel' : 'ilegivel',
      pagamento,
      redesComCobranca: lido!.redes,
      planosAVenda: lido!.planos,
      googleIncompleto: lido!.google_incompleto,
    });
  }

  /** O que a cobrança deixou esperando uma pessoa. As mesmas chaves que `alertarDonos` abre na hora em que acontece. */
  private async pendenciasDaCobranca(): Promise<Map<string, string>> {
    const achados = new Map<string, string>();
    const casos = await this.banco.linhas<{ tipo: 'pagamento' | 'compra' | 'acesso'; ref: string; motivo: string | null }>(
      `SELECT 'pagamento' AS tipo, pagamento_ref AS ref, motivo
         FROM pagamento_eventos
        WHERE resultado = 'revisar' AND resolvido_em IS NULL
       UNION ALL
       SELECT 'compra', id::text, provisionamento_erro
         FROM assinatura_pedidos
        WHERE status = 'pago' AND provisionamento_erro IS NOT NULL
       UNION ALL
       SELECT 'acesso', id::text, email_acesso_erro
         FROM assinatura_pedidos
        WHERE status = 'provisionado' AND email_acesso_em IS NULL AND email_acesso_erro IS NOT NULL
       ORDER BY tipo, ref
       LIMIT 300`,
    );
    for (const { tipo, ref, motivo } of casos) {
      achados.set(`${tipo}:${ref}`, tipo === 'pagamento' ? fraseDoPagamentoAConferir(ref, motivo) : tipo === 'compra' ? fraseDaCompraSemConta(motivo) : fraseDoAcessoQueNaoSaiu(motivo));
    }
    const parados = await this.avisosParados();
    if (parados) achados.set('cobranca_emails', parados);
    return achados;
  }

  /** E-mails de cobrança que dependem do dono: gastaram as tentativas ou não têm para quem ir. O que perdeu o sentido não conta. */
  private async avisosParados(): Promise<string | null> {
    const parados = await this.banco.linhas<{ tipo: TipoDeAviso; tentativas: number; erro: string | null; fatura: string | null; rede: string | null }>(
      `SELECT a.tipo, a.tentativas, a.erro, f.status AS fatura, r.assinatura_status AS rede
         FROM assinatura_avisos a
         JOIN redes r ON r.id = a.rede_id
         LEFT JOIN faturas f ON f.id = a.fatura_id
        WHERE a.enviado_em IS NULL AND a.tentativas > 0
        ORDER BY a.id DESC
        LIMIT 500`,
    );
    const valem = parados.filter((a) => !avisoSemSentido(a.tipo, a.fatura, a.rede));
    const semDestino = valem.filter((a) => avisoSemDestino(a.erro)).length;
    const esgotados = valem.filter((a) => !avisoSemDestino(a.erro) && a.tentativas >= MAX_TENTATIVAS_AVISO).length;
    if (!semDestino && !esgotados) return null;
    return [
      esgotados && `${esgotados === 1 ? 'Um e-mail de cobrança não saiu' : `${esgotados} e-mails de cobrança não saíram`} depois de ${MAX_TENTATIVAS_AVISO} tentativas.`,
      semDestino && `${semDestino === 1 ? 'Um e-mail de cobrança não tem' : `${semDestino} e-mails de cobrança não têm`} para quem ir: falta o e-mail do contato no Cadastro da clínica.`,
      'O motivo de cada um está na aba Assinaturas do painel; consertada a causa, use Tentar de novo.',
    ].filter(Boolean).join(' ');
  }
}
