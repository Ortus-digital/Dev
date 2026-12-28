import { Injectable } from '@nestjs/common';
import { TEMPLATES_COMUNICACAO_PADRAO, type TemplateComunicacao } from '@/lib/configDefaults';
import { fusoValido } from '@/lib/fuso';
import { RESERVA_DE_LEMBRETE, modeloDoLembrete, type CanalLembrete } from '@/lib/lembretesModelo';
import { emBlocos } from '@/lib/paginar';
import { recebeSms } from '@/lib/telefoneSms';
import { BancoService } from '../banco/banco.service';
import { RegistroService } from '../comum/registro.service';
import { EMAILS_POR_LOTE, RECUSAS_EM_SERIE, emailValido, enviarEmails, resendConfigurado } from '../email/email';
import { descreverLote, emailDoLembrete, janelaDeAmanha, montarLembrete, resumoDoLembrete, type Clinica, type Consulta, type Lembrete } from './regras';
import { enviarSmsTwilio, smsTwilioConfigurado } from './sms';

const ORIGEM = 'rotina/lembretes';
/** Até quando começa um envio novo. O que sobrar vai na chamada seguinte do agendador. */
const PRAZO_MS = 40_000;
/** SMS vai um por chamada; alguns ao mesmo tempo. */
const SMS_POR_LOTE = 8;

export type EstadoCanal =
  | 'enviado' | 'ja_enviado' | 'sem_destino' | 'desligado' | 'canal_nao_configurado' | 'mudou' | 'recusado' | 'erro' | 'pendente';

export type OpcoesLembretes = {
  /** false = só conta o que sairia, sem enviar nem reservar. */
  enviar: boolean;
  clinicaId?: number | null;
  agendamentoId?: number | null;
  agora?: Date;
};

export type ItemLembrete = { agendamento_id: number; clinica_id: number; email: EstadoCanal; sms: EstadoCanal };

export type ResumoLembretes = {
  clinicas: number;
  agendamentos_amanha: number;
  enviados_email: number;
  enviados_sms: number;
  ja_enviados: number;
  sem_destino: number;
  /** A clínica desligou o lembrete deste canal em Configurações > Comunicação. */
  desligados: number;
  /** Clínicas puladas porque a assinatura está em modo de consulta (fatura vencida, suspensa ou cancelada). */
  clinicas_em_modo_consulta: number;
  /** Endereço ou número que o provedor não aceita. A consulta continua na lista de lembretes da Agenda. */
  recusados: number;
  erros: number;
  pendentes: number;
  resend_configurado: boolean;
  twilio_configurado: boolean;
  cota_de_email_esgotada: boolean;
  interrompido_por_tempo: boolean;
  modo: 'envio' | 'simulacao';
};

type Saida = Lembrete & { item: ItemLembrete };
/** `anterior`: o que uma passada que caiu já tinha entregado ao provedor ('' = nada). */
type Lote = { saidas: Saida[]; anterior: string };
type Passada = { ate: number; resumo: ResumoLembretes };
/** O que aconteceu com cada envio, do jeito que serve para os dois canais. */
type Envio = { ok: boolean; erro?: string; status?: number; adiado?: boolean; cota?: boolean; recusado?: boolean; incerto?: boolean; chamada?: number };

/**
 * Lembrete das consultas de amanhã, por e-mail e SMS.
 *
 * Garantias:
 *  - "amanhã" é o dia seguinte no fuso da clínica;
 *  - um lembrete por consulta e por canal: a linha em `lembretes_agenda` é
 *    reservada ANTES do envio (a chave única barra a segunda tentativa, mesmo
 *    com duas passadas ao mesmo tempo), ganha a hora de verdade quando o envio
 *    sai e é desfeita se o provedor recusar;
 *  - consulta remarcada, cancelada, que passou a outro paciente ou cujo contato
 *    mudou entre a leitura e o envio não é reservada, e não sai;
 *  - se o processo cair entre reservar e enviar, a reserva vence em dez minutos e
 *    a passada seguinte retoma aquele lote. A Resend reconhece o mesmo envio por
 *    24 horas: quem já tinha recebido não recebe de novo. Se o lote mudou nesse
 *    meio-tempo (uma consulta cancelada, por exemplo), ela não o reconheceria: aí
 *    vai só quem mudou, e os outros contam como avisados. A coluna `lote` guarda
 *    o que foi entregue ao provedor;
 *  - a clínica que desligou o lembrete (lib/lembretesModelo.ts) não manda;
 *  - o que não coube no tempo ou na cota fica `pendente`, a passada volta com
 *    `ok: false` e a próxima continua dali;
 *  - o retorno e os registros só carregam números e contagens.
 */
@Injectable()
export class LembretesService {
  constructor(private readonly banco: BancoService, private readonly registro: RegistroService) {}

  /** Por quais canais este servidor consegue mandar. */
  canais(): Record<CanalLembrete, boolean> {
    return { email: resendConfigurado(), sms: smsTwilioConfigurado() };
  }

  async processar({ enviar, clinicaId = null, agendamentoId = null, agora = new Date() }: OpcoesLembretes): Promise<{ ok: boolean; resumo: ResumoLembretes; itens: ItemLembrete[] }> {
    const ate = Date.now() + PRAZO_MS;
    const canais = this.canais();
    const clinicas = await this.clinicas(clinicaId, agora);
    const doDia = await this.consultasDeAmanha([...clinicas.values()], agendamentoId);
    // O envio é um serviço da assinatura: clínica em modo de consulta não manda lembrete.
    const deAmanha = doDia.filter((c) => clinicas.get(c.clinica_id)!.em_dia);
    const paradas = new Set(doDia.map((c) => c.clinica_id).filter((id) => !clinicas.get(id)!.em_dia));
    const resumo: ResumoLembretes = {
      clinicas: clinicas.size, agendamentos_amanha: deAmanha.length, enviados_email: 0, enviados_sms: 0, ja_enviados: 0, sem_destino: 0, desligados: 0,
      clinicas_em_modo_consulta: paradas.size, recusados: 0, erros: 0, pendentes: 0, resend_configurado: canais.email, twilio_configurado: canais.sms,
      cota_de_email_esgotada: false, interrompido_por_tempo: false, modo: enviar ? 'envio' : 'simulacao',
    };

    const itens: ItemLembrete[] = deAmanha.map((c) => ({ agendamento_id: c.id, clinica_id: c.clinica_id, email: 'canal_nao_configurado', sms: 'canal_nao_configurado' }));
    for (const canal of ['email', 'sms'] as const) {
      if (!canais[canal]) continue;
      const lotes = this.separar(canal, deAmanha, clinicas, itens, agora, resumo);
      for (const lote of enviar ? lotes : []) {
        if (Date.now() >= ate || (canal === 'email' && emailParou(resumo))) break;
        await this.mandar(canal, lote, { ate, resumo });
      }
    }

    resumo.pendentes = itens.filter((i) => i.email === 'pendente').length + itens.filter((i) => i.sms === 'pendente').length;
    // Só vale chamar de novo já se o que faltou foi tempo: cota e credencial recusada dariam a mesma resposta.
    resumo.interrompido_por_tempo = enviar && resumo.pendentes > 0 && Date.now() >= ate;
    // Recusa isolada é do cadastro do paciente. Quando nenhum foi aceito, nem antes nem agora, o defeito é do servidor.
    const nadaSaiu = resumo.recusados > 1 && resumo.enviados_email + resumo.enviados_sms + resumo.ja_enviados === 0;
    // Passada pela metade não é sucesso: o vigia precisa ver que ficou gente sem lembrete.
    return { ok: resumo.erros === 0 && !nadaSaiu && (!enviar || resumo.pendentes === 0), resumo, itens };
  }

  // ---------------------------------------------------------------- leitura

  private async clinicas(clinicaId: number | null, agora: Date): Promise<Map<number, Clinica>> {
    const linhas = await this.banco.linhas<Omit<Clinica, 'fuso' | 'inicio' | 'fim' | 'modelos'> & { fuso_horario: string | null; modelos: unknown }>(
      `SELECT c.id, c.nome, c.email, c.telefone, c.cnpj, c.rua, c.numero, c.bairro, c.cidade, c.uf, c.fuso_horario,
              cc.valor AS modelos, clinica_aceita_escrita(c.id) AS em_dia
         FROM clinicas c
         LEFT JOIN configuracoes_clinica cc ON cc.clinica_id = c.id AND cc.chave = 'templates_comunicacao'
        WHERE $1::bigint IS NULL OR c.id = $1`,
      [clinicaId],
    );
    return new Map(linhas.map(({ fuso_horario, modelos, ...clinica }) => {
      const fuso = fusoValido(fuso_horario);
      // Lista vazia vale: a clínica apagou todos os modelos, e o de fábrica não entra no lugar.
      const daClinica = Array.isArray(modelos) ? modelos.filter(bemEscrito) : TEMPLATES_COMUNICACAO_PADRAO;
      return [clinica.id, { ...clinica, fuso, ...janelaDeAmanha(agora, fuso), modelos: daClinica }];
    }));
  }

  /** Da mais cedo para a mais tarde: se a cota acabar no meio, quem é atendido primeiro já foi avisado. */
  private consultasDeAmanha(clinicas: Clinica[], agendamentoId: number | null): Promise<Consulta[]> {
    return this.banco.linhas<Consulta>(
      `SELECT a.id, a.clinica_id, a.paciente_id, a.data_hora, p.nome AS paciente, p.email, p.telefone,
              (SELECT jsonb_object_agg(l.canal, jsonb_build_object(
                        'caiu', l.enviado_em = $5 AND l.updated_at < now() - interval '10 minutes',
                        'lote', coalesce(l.lote, ''),
                        'desde', l.updated_at))
                 FROM lembretes_agenda l
                WHERE l.agendamento_id = a.id AND l.clinica_id = a.clinica_id AND l.canal IN ('email', 'sms')) AS marcas
         FROM unnest($1::bigint[], $2::timestamptz[], $3::timestamptz[]) AS amanha(clinica_id, inicio, fim)
         JOIN agendamentos a ON a.clinica_id = amanha.clinica_id AND a.data_hora >= amanha.inicio AND a.data_hora < amanha.fim
         JOIN clinicas c ON c.id = a.clinica_id
         LEFT JOIN pacientes p ON p.id = a.paciente_id
         LEFT JOIN clinicas dele ON dele.id = p.clinica_id
        WHERE coalesce(a.status, 'agendado') = 'agendado'
          -- Lançamento financeiro avulso mora na mesma tabela e não é consulta.
          AND a.tipo_registro IS DISTINCT FROM 'debito_manual' AND a.observacoes IS DISTINCT FROM 'Débito manual'
          -- Paciente de outra rede (gravado antes da trava do banco) não recebe o texto desta clínica.
          AND (p.clinica_id IS NULL OR p.clinica_id = a.clinica_id OR dele.rede_id = c.rede_id)
          AND ($4::bigint IS NULL OR a.id = $4)
        ORDER BY a.data_hora, a.id`,
      [clinicas.map((c) => c.id), clinicas.map((c) => c.inicio.toISOString()), clinicas.map((c) => c.fim.toISOString()), agendamentoId, RESERVA_DE_LEMBRETE],
    );
  }

  /** Diz como está cada consulta neste canal e junta em lotes o que falta mandar: primeiro os novos, depois o que uma passada deixou no meio. */
  private separar(canal: CanalLembrete, consultas: Consulta[], clinicas: Map<number, Clinica>, itens: ItemLembrete[], agora: Date, resumo: ResumoLembretes): Lote[] {
    const novas: Saida[] = [];
    // O lote que ficou pela metade é refeito igual, por isso anda junto.
    const retomadas = new Map<string, Lote>();
    consultas.forEach((consulta, i) => {
      const item = itens[i];
      const clinica = clinicas.get(consulta.clinica_id)!;
      const modelo = modeloDoLembrete(clinica.modelos, canal);
      const marca = consulta.marcas?.[canal];
      const destino = canal === 'email' ? (consulta.email || '').trim() : (consulta.telefone || '').replace(/\D/g, '');
      if (!modelo) { item[canal] = 'desligado'; resumo.desligados += 1; return; }
      if (marca && !marca.caiu) { item[canal] = 'ja_enviado'; resumo.ja_enviados += 1; return; }
      if (canal === 'email' ? !emailValido(destino) : !recebeSms(destino)) { item[canal] = 'sem_destino'; resumo.sem_destino += 1; return; }
      item[canal] = 'pendente';
      const saida: Saida = { ...montarLembrete(consulta, clinica, modelo, destino, agora), item };
      if (!marca) { novas.push(saida); return; }
      const chave = marca.lote || marca.desde;
      const lote = retomadas.get(chave) ?? { saidas: [], anterior: marca.lote };
      lote.saidas.push(saida);
      retomadas.set(chave, lote);
    });
    return [...emBlocos(novas, canal === 'email' ? EMAILS_POR_LOTE : SMS_POR_LOTE).map((saidas) => ({ saidas, anterior: '' })), ...retomadas.values()];
  }

  // ------------------------------------------------------------------ envio

  /**
   * Manda um lote. Se uma passada que caiu já o tinha entregado e ele continua
   * igual, vai de novo inteiro, porque a Resend reconhece. Se mudou, ou se é SMS,
   * que é pago e ninguém reconhece, quem continua igual conta como avisado e só
   * quem mudou recebe.
   */
  private async mandar(canal: CanalLembrete, { saidas, anterior }: Lote, { ate, resumo }: Passada): Promise<void> {
    let lote = await this.reservar(canal, saidas, resumo);
    if (anterior && (canal === 'sms' || anterior !== descreverLote(lote, canal))) {
      const jaForam = new Set(anterior.split(' ').slice(1));
      const iguais = lote.filter((s) => jaForam.has(resumoDoLembrete(s)));
      iguais.forEach((s) => { s.item[canal] = 'ja_enviado'; });
      resumo.ja_enviados += iguais.length;
      await this.confirmar(canal, iguais);
      lote = lote.filter((s) => !iguais.includes(s));
    }
    if (!lote.length) return;
    const texto = descreverLote(lote, canal);
    const refeito = canal === 'email' && anterior === texto;
    await this.anotar(canal, lote, texto);
    const envios: Envio[] = canal === 'email'
      ? await enviarEmails(lote.map(emailDoLembrete), { ate, semRepetir: true, refeito })
      : await Promise.all(lote.map((s) => enviarSmsTwilio(s.destino, s.texto)));

    const sairam: Saida[] = [];
    const voltam: Saida[] = [];
    /** Pode ter ido. Por chamada à Resend: é cada uma delas que ela reconhece se for refeita. */
    const emDuvida = new Map<number, Saida[]>();
    const motivos = new Map<string, { quantos: number; status: number; clinicaId: number }>();
    lote.forEach((s, i) => {
      const envio = envios[i];
      const duvidar = () => { emDuvida.set(envio.chamada ?? 0, [...(emDuvida.get(envio.chamada ?? 0) ?? []), s]); };
      if (envio.ok) {
        s.item[canal] = 'enviado';
        resumo[canal === 'email' ? 'enviados_email' : 'enviados_sms'] += 1;
        sairam.push(s);
        return;
      }
      // Refeito igual, ele só deixa de estar em dúvida com um aceite ou com a recusa do endereço: se a cota acabou ou a
      // Resend está fora, a reserva fica como estava para a próxima passada.
      if (envio.adiado) {
        if (envio.cota) resumo.cota_de_email_esgotada = true;
        if (refeito) duvidar();
        else voltam.push(s);
        return;
      }
      s.item[canal] = envio.recusado ? 'recusado' : 'erro';
      resumo[envio.recusado ? 'recusados' : 'erros'] += 1;
      // Sem resposta, pode ter saído. E-mail: a reserva fica e o mesmo lote é refeito depois, sem mandar em dobro.
      // SMS não tem essa garantia e é pago: conta como enviado.
      if (canal === 'sms') (envio.incerto ? sairam : voltam).push(s);
      else if (envio.incerto || (refeito && !envio.recusado)) duvidar();
      else voltam.push(s);
      const erro = envio.erro || 'O provedor recusou o envio.';
      motivos.set(erro, { quantos: (motivos.get(erro)?.quantos ?? 0) + 1, status: envio.status ?? 0, clinicaId: s.consulta.clinica_id });
    });
    await this.confirmar(canal, sairam);
    await this.desfazer(canal, voltam);
    // Um endereço recusado parte o lote em chamadas menores: cada pedaço em dúvida fica anotado como foi.
    for (const parte of emDuvida.values()) if (parte.length < lote.length) await this.anotar(canal, parte, descreverLote(parte, canal));
    // Uma falha por motivo, não por paciente: cem recusas iguais dizem a mesma coisa.
    for (const [erro, { quantos, status, clinicaId }] of motivos) {
      await this.registro.falha({ origem: ORIGEM, clinicaId, extra: { etapa: 'envio', canal, status, quantos } }, new Error(erro));
    }
  }

  // ---------------------------------------------------------------- a marca

  /**
   * Reserva antes de enviar, e devolve só o que é desta passada.
   *
   * É um comando só. `valem` são as consultas que continuam como foram lidas: a
   * trava segura quem estiver remarcando neste instante até a reserva estar
   * gravada, e aí o gatilho da consulta a apaga. A marca entra se não havia
   * nenhuma; se havia, só toma o lugar da que outra clínica pôs (é uma por consulta
   * e canal, e o paciente ficaria sem aviso) ou de uma reserva vencida.
   */
  private async reservar(canal: CanalLembrete, saidas: Saida[], resumo: ResumoLembretes): Promise<Saida[]> {
    let linhas: { id: number; minha: boolean }[];
    try {
      linhas = await this.banco.linhas(
        `WITH valem AS (
           SELECT a.id, a.clinica_id
             FROM unnest($3::bigint[], $4::uuid[], $5::timestamptz[], $6::text[]) AS lida(id, paciente_id, data_hora, contato)
             JOIN agendamentos a ON a.id = lida.id
             JOIN pacientes p ON p.id = a.paciente_id
            WHERE coalesce(a.status, 'agendado') = 'agendado'
              AND a.paciente_id = lida.paciente_id
              AND a.data_hora = lida.data_hora
              AND CASE WHEN $1::text = 'email' THEN p.email ELSE p.telefone END = lida.contato
            ORDER BY a.id
              FOR SHARE OF a
         ), minhas AS (
           INSERT INTO lembretes_agenda AS l (agendamento_id, clinica_id, canal, enviado_em)
           SELECT id, clinica_id, $1::text, $2::timestamptz FROM valem
           ON CONFLICT (agendamento_id, canal) DO UPDATE
              SET clinica_id = EXCLUDED.clinica_id, enviado_em = EXCLUDED.enviado_em, updated_at = now()
            WHERE l.clinica_id <> EXCLUDED.clinica_id
               OR (l.enviado_em = EXCLUDED.enviado_em AND l.updated_at < now() - interval '10 minutes')
           RETURNING l.agendamento_id
         )
         SELECT valem.id, minhas.agendamento_id IS NOT NULL AS minha
           FROM valem
           LEFT JOIN minhas ON minhas.agendamento_id = valem.id`,
        [
          canal, RESERVA_DE_LEMBRETE,
          saidas.map((s) => s.consulta.id), saidas.map((s) => s.consulta.paciente_id), saidas.map((s) => s.consulta.data_hora),
          saidas.map((s) => s.consulta[canal === 'email' ? 'email' : 'telefone']),
        ],
      );
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'reserva', canal } }, erro);
      saidas.forEach((s) => { s.item[canal] = 'erro'; });
      resumo.erros += saidas.length;
      return [];
    }
    const minhas = new Map(linhas.map((l) => [l.id, l.minha]));
    return saidas.filter((s) => {
      const minha = minhas.get(s.consulta.id);
      if (minha === undefined) s.item[canal] = 'mudou';
      else if (!minha) { s.item[canal] = 'ja_enviado'; resumo.ja_enviados += 1; }
      return minha === true;
    });
  }

  /** Guarda em cada reserva o que vai ser entregue agora: se a passada cair, a seguinte sabe o que já pode ter ido. */
  private anotar(canal: CanalLembrete, lote: Saida[], texto: string): Promise<void> {
    return this.naMarca('lote', canal, lote, 'UPDATE lembretes_agenda SET lote = $4 WHERE canal = $1 AND agendamento_id = ANY ($2) AND enviado_em = $3', [RESERVA_DE_LEMBRETE, texto]);
  }

  /** O envio saiu: a reserva vira marca. Se isto falhar, a passada seguinte retoma e a Resend não manda de novo. */
  private confirmar(canal: CanalLembrete, lote: Saida[]): Promise<void> {
    return this.naMarca('confirmar', canal, lote, 'UPDATE lembretes_agenda SET enviado_em = now(), lote = NULL WHERE canal = $1 AND agendamento_id = ANY ($2)');
  }

  /** Só desfaz reserva: a marca que alguém da clínica fez nesse meio-tempo fica. */
  private desfazer(canal: CanalLembrete, lote: Saida[]): Promise<void> {
    return this.naMarca('desfazer', canal, lote, 'DELETE FROM lembretes_agenda WHERE canal = $1 AND agendamento_id = ANY ($2) AND enviado_em = $3', [RESERVA_DE_LEMBRETE]);
  }

  /** Falha aqui não para a passada: a reserva vence, e a seguinte continua dali. */
  private async naMarca(etapa: string, canal: CanalLembrete, lote: Saida[], sql: string, resto: unknown[] = []): Promise<void> {
    if (!lote.length) return;
    await this.banco.executar(sql, [canal, lote.map((s) => s.consulta.id), ...resto])
      .catch((erro) => this.registro.falha({ origem: ORIGEM, extra: { etapa, canal } }, erro));
  }
}

/** Modelo gravado sem texto não conta: um estragado numa clínica pararia o lembrete de todas. */
const bemEscrito = (m: Partial<TemplateComunicacao> | null): m is TemplateComunicacao => typeof m?.corpo === 'string' && typeof (m.assunto ?? '') === 'string';

/** Recusas em série sem nenhum aceite: é o remetente, não os endereços. Os outros lotes teriam a mesma resposta. */
const emailParou = (resumo: ResumoLembretes) => resumo.cota_de_email_esgotada || (resumo.enviados_email === 0 && resumo.recusados >= RECUSAS_EM_SERIE);
