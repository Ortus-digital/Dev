import 'server-only';
import { createHash } from 'node:crypto';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { TEMPLATES_COMUNICACAO_PADRAO, type TemplateComunicacao } from '@/lib/configDefaults';
import { aplicarVariaveisDocumento, dataPorExtenso, type DocumentoContexto } from '@/lib/documentVariables';
import { EMAILS_POR_LOTE, RECUSAS_EM_SERIE, emailValido, enviarEmails, resendConfigurado, type PedidoEmail } from '@/lib/email';
import { emailLivre } from '@/lib/emailModelos';
import { bancoDesatualizado } from '@/lib/fraseDeErro';
import { RESERVA_DE_LEMBRETE, modeloDoLembrete, type CanalLembrete } from '@/lib/lembretesModelo';
import { emBlocos, lerTudo } from '@/lib/paginar';
import { enviarSmsTwilio, recebeSms, smsTwilioConfigurado } from '@/lib/sms';
import { registrarFalha } from '@/lib/registro';
import { instanteLocal, partesLocais, fusoValido } from '@/lib/fuso';

/**
 * Lembrete de consulta de 24 h — versão do servidor.
 *
 * Garantias:
 *  - "amanhã" é o dia seguinte no fuso da clínica, não no do servidor;
 *  - um lembrete por agendamento e por canal: a linha em `lembretes_agenda`
 *    é reservada ANTES do envio (a chave única barra a segunda tentativa,
 *    mesmo com dois agendadores rodando ao mesmo tempo), ganha a hora de
 *    verdade quando o envio sai e é desfeita se o provedor recusar;
 *  - se o processo cair entre reservar e enviar, a reserva vence e a passada
 *    seguinte retoma aquele lote. A Resend reconhece o mesmo envio por 24
 *    horas: quem já tinha recebido não recebe de novo. Se o lote mudou nesse
 *    meio-tempo (uma consulta cancelada, por exemplo), ela não reconheceria:
 *    aí vai só quem mudou, e os outros contam como avisados. `lote` guarda o
 *    que foi entregue ao provedor;
 *  - os envios saem em lotes; consulta remarcada, cancelada ou que passou a
 *    outro paciente entre a leitura e o envio sai do lote;
 *  - a clínica que desligou o lembrete (lib/lembretesModelo.ts) não manda;
 *  - o que não coube no tempo ou na cota fica `pendente`, a passada volta com
 *    `ok: false` e a próxima continua dali;
 *  - o retorno e os logs só carregam ids e contagens.
 */

type Admin = ReturnType<typeof createSupabaseAdmin>;
export type EstadoCanal =
  | 'enviado' | 'ja_enviado' | 'sem_destino' | 'desligado' | 'canal_nao_configurado' | 'mudou' | 'recusado' | 'erro' | 'pendente';

export type OpcoesLembretes = {
  /** false = só conta o que sairia, sem enviar nem reservar. */
  enviar: boolean;
  clinicaId?: string | null;
  agendamentoId?: string | null;
  agora?: Date;
  /** Até quando começa um envio novo. O último ainda leva alguns segundos, e a função tem 60. */
  orcamentoMs?: number;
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

/** Reserva mais velha que isto é de uma passada que caiu no meio. Uma chamada da rotina dura no máximo 2 min. */
const RESERVA_VENCE_MS = 10 * 60_000;
/** SMS vai um por chamada; alguns ao mesmo tempo. */
const SMS_POR_LOTE = 8;

/** Janela [00:00, 24:00) de amanhã no fuso da clínica, em instantes UTC. */
function janelaDeAmanha(agora: Date, fuso: string) {
  const hoje = partesLocais(agora, fuso);
  const inicio = instanteLocal(hoje.ano, hoje.mes, hoje.dia + 1, 0, 0, fuso);
  const fim = instanteLocal(hoje.ano, hoje.mes, hoje.dia + 2, 0, 0, fuso);
  return { inicio, fim };
}

/** Variável que o lembrete não tem (o CPF, por exemplo) some do texto, em vez de sair "{{paciente_cpf}}" para o paciente. */
const preencher = (texto: string, ctx: DocumentoContexto) =>
  aplicarVariaveisDocumento(texto, ctx).replace(/【[^】]*】|\{\{\s*[\w ]+\s*\}\}/g, '');

type LinhaClinica = {
  id: number; nome: string | null; fuso_horario: string | null; email: string | null; telefone: string | null; rede_id: string | null;
  cnpj: string | null; rua: string | null; numero: string | null; bairro: string | null; cidade: string | null; uf: string | null;
};
type Paciente = { nome: string | null; telefone: string | null; email: string | null; clinica_id?: number | string | null };
type Agendamento = {
  id: number;
  data_hora: string;
  clinica_id: number;
  paciente_id: string | null;
  tipo_registro: string | null;
  observacoes: string | null;
  pacientes: Paciente | null;
};
type Clinica = { linha: LinhaClinica; fuso: string; inicio: Date; fim: Date };
type Marca = { agendamento_id: number; clinica_id: number; canal: string; enviado_em: string; updated_at: string; lote?: string | null };
type Saida = { a: Agendamento; item: ItemLembrete; clinica: Clinica; modelo: TemplateComunicacao; ctx: DocumentoContexto; destino: string };
/** O que uma passada que caiu deixou reservado de uma vez só. `lote` vazio: caiu antes de entregar ao provedor. */
type Retomada = { lote: string; saidas: Saida[] };
/** O que aconteceu com cada envio, do jeito que serve para os dois canais. */
type Envio = { ok: boolean; erro?: string; status?: number; adiado?: boolean; cota?: boolean; recusado?: boolean; incerto?: boolean; chamada?: number };

const resumoDe = (texto: string) => createHash('sha256').update(texto).digest('hex');

/**
 * O que faz deste o mesmo lembrete: para quem e para quando. Um texto que a clínica mudou nesse meio-tempo não é
 * motivo para escrever de novo ao paciente; um e-mail corrigido, sim.
 */
const resumoDoLembrete = ({ a, destino }: Saida) => resumoDe(`${a.id}|${destino.toLowerCase()}|${new Date(a.data_hora).toISOString()}`).slice(0, 12);

function contextoDoLembrete(a: Agendamento, { linha, fuso }: Clinica, agora: Date): DocumentoContexto {
  const dois = (n: number) => String(n).padStart(2, '0');
  const consulta = partesLocais(new Date(a.data_hora), fuso);
  const hoje = partesLocais(agora, fuso);
  return {
    paciente_nome: (a.pacientes?.nome || '').trim().split(/\s+/)[0] || 'paciente',
    clinica_nome: linha.nome || 'Clínica',
    clinica_telefone: linha.telefone || '',
    clinica_cnpj: linha.cnpj || '',
    clinica_endereco: [[linha.rua, linha.numero].filter(Boolean).join(', '), linha.bairro, [linha.cidade, linha.uf].filter(Boolean).join('/')].filter(Boolean).join(', '),
    data_consulta: `${dois(consulta.dia)}/${dois(consulta.mes)}`,
    hora_consulta: `${dois(consulta.hora)}:${dois(consulta.minuto)}`,
    data: `${dois(hoje.dia)}/${dois(hoje.mes)}/${hoje.ano}`,
    data_extenso: dataPorExtenso(new Date(hoje.ano, hoje.mes - 1, hoje.dia)),
  };
}

/** A marca de outra clínica ocupa o lugar da certa (uma por consulta e canal), e o paciente ficaria sem aviso. */
async function tirarAlheias(admin: Admin, marcas: Marca[]) {
  const porDono = new Map<string, { clinica: number; canal: string; ids: number[] }>();
  for (const m of marcas) {
    const chave = `${m.clinica_id}:${m.canal}`;
    const grupo = porDono.get(chave) ?? { clinica: m.clinica_id, canal: m.canal, ids: [] };
    grupo.ids.push(m.agendamento_id);
    porDono.set(chave, grupo);
  }
  for (const { clinica, canal, ids } of porDono.values()) {
    for (const bloco of emBlocos(ids, 200)) {
      const { error } = await admin.from('lembretes_agenda').delete().eq('clinica_id', clinica).eq('canal', canal).in('agendamento_id', bloco);
      if (error) await registrarFalha({ origem: 'rotina/lembretes', extra: { etapa: 'marca_de_outra_clinica', canal } }, error);
    }
  }
}

export async function processarLembretes24h(admin: Admin, opcoes: OpcoesLembretes): Promise<{ ok: boolean; resumo: ResumoLembretes; itens: ItemLembrete[] }> {
  const agora = opcoes.agora ?? new Date();
  const ate = Date.now() + (opcoes.orcamentoMs ?? 40_000);
  const temEmail = resendConfigurado();
  const temSms = smsTwilioConfigurado();

  const resumo: ResumoLembretes = {
    clinicas: 0, agendamentos_amanha: 0, enviados_email: 0, enviados_sms: 0, ja_enviados: 0, sem_destino: 0, desligados: 0,
    clinicas_em_modo_consulta: 0, recusados: 0, erros: 0, pendentes: 0, resend_configurado: temEmail, twilio_configurado: temSms,
    cota_de_email_esgotada: false, interrompido_por_tempo: false, modo: opcoes.enviar ? 'envio' : 'simulacao',
  };
  const itens: ItemLembrete[] = [];
  const fim = () => {
    // Recusa isolada é do cadastro do paciente. Quando nenhum foi aceito, nem antes nem agora, o defeito é do servidor.
    const nadaSaiu = resumo.recusados > 1 && resumo.enviados_email + resumo.enviados_sms + resumo.ja_enviados === 0;
    // Passada pela metade não é sucesso: o vigia precisa ver que ficou gente sem lembrete.
    return { ok: resumo.erros === 0 && !nadaSaiu && (!opcoes.enviar || resumo.pendentes === 0), resumo, itens };
  };

  const linhas = await lerTudo<LinhaClinica>((de, para) => {
    let consulta = admin.from('clinicas').select('id, nome, fuso_horario, email, telefone, rede_id, cnpj, rua, numero, bairro, cidade, uf').order('id').range(de, para);
    if (opcoes.clinicaId) consulta = consulta.eq('id', Number(opcoes.clinicaId));
    return consulta;
  });
  const redeDaClinica = new Map(linhas.map((c) => [Number(c.id), c.rede_id ? String(c.rede_id) : null]));
  const clinicas = new Map<number, Clinica>(linhas.map((linha) => {
    const fuso = fusoValido(linha.fuso_horario);
    return [Number(linha.id), { linha, fuso, ...janelaDeAmanha(agora, fuso) }];
  }));
  resumo.clinicas = clinicas.size;
  if (clinicas.size === 0) return fim();

  const menorInicio = new Date(Math.min(...[...clinicas.values()].map((c) => c.inicio.getTime())));
  const maiorFim = new Date(Math.max(...[...clinicas.values()].map((c) => c.fim.getTime())));
  const agendamentos: Agendamento[] = [];
  for (const ids of emBlocos([...clinicas.keys()], 200)) {
    const lidos = await lerTudo<Omit<Agendamento, 'pacientes'> & { pacientes: Paciente | Paciente[] | null }>((de, para) => {
      let consulta = admin
        .from('agendamentos')
        .select('id, data_hora, clinica_id, paciente_id, tipo_registro, observacoes, pacientes(nome, telefone, email, clinica_id)')
        .in('clinica_id', ids)
        .or('status.eq.agendado,status.is.null')
        .gte('data_hora', menorInicio.toISOString())
        .lt('data_hora', maiorFim.toISOString())
        .order('data_hora')
        .order('id')
        .range(de, para);
      if (opcoes.agendamentoId) consulta = consulta.eq('id', Number(opcoes.agendamentoId));
      return consulta;
    });
    for (const a of lidos) {
      agendamentos.push({ ...a, id: Number(a.id), clinica_id: Number(a.clinica_id), pacientes: Array.isArray(a.pacientes) ? a.pacientes[0] ?? null : a.pacientes });
    }
  }
  // Paciente cadastrado em outra unidade: com o filtro de uma clínica só, a rede dela ainda não foi lida.
  const outras = [...new Set(agendamentos.map((a) => Number(a.pacientes?.clinica_id)))].filter((id) => id && !redeDaClinica.has(id));
  for (const bloco of emBlocos(outras, 200)) {
    const { data, error } = await admin.from('clinicas').select('id, rede_id').in('id', bloco);
    if (error) throw error;
    for (const c of data || []) redeDaClinica.set(Number(c.id), c.rede_id ? String(c.rede_id) : null);
  }
  // Da consulta mais cedo para a mais tarde: se a cota acabar no meio, quem é atendido primeiro já foi avisado.
  agendamentos.sort((a, b) => Date.parse(a.data_hora) - Date.parse(b.data_hora) || a.id - b.id);

  const doDia = agendamentos.filter((a) => {
    const clinica = clinicas.get(a.clinica_id);
    if (!clinica) return false;
    // Paciente de outra rede num agendamento (gravado antes da trava do banco): não recebe o texto desta clínica.
    const clinicaDoPaciente = a.pacientes?.clinica_id != null ? Number(a.pacientes.clinica_id) : null;
    if (clinicaDoPaciente != null && clinicaDoPaciente !== a.clinica_id) {
      const redeAg = redeDaClinica.get(a.clinica_id);
      if (!redeAg || redeAg !== redeDaClinica.get(clinicaDoPaciente)) return false;
    }
    // Lançamento financeiro avulso mora na mesma tabela e não é consulta.
    if (a.tipo_registro === 'debito_manual' || a.observacoes === 'Débito manual') return false;
    const quando = new Date(a.data_hora).getTime();
    return quando >= clinica.inicio.getTime() && quando < clinica.fim.getTime();
  });
  const comConsulta = [...new Set(doDia.map((a) => a.clinica_id))];

  // Clínica em modo de consulta (assinatura vencida, suspensa ou cancelada) não recebe lembrete:
  // o envio é um serviço da assinatura. A regra é a mesma que barra a gravação (clinica_aceita_escrita).
  const bloqueadas = new Set<number>();
  for (const bloco of emBlocos(comConsulta.filter((id) => redeDaClinica.get(id)), 20)) {
    await Promise.all(bloco.map(async (id) => {
      const { data: aceita, error } = await admin.rpc('clinica_aceita_escrita', { p_clinica: id });
      // Sem resposta, o lembrete sai: o paciente não fica sem aviso por uma dúvida sobre a assinatura.
      if (error) await registrarFalha({ origem: 'rotina/lembretes', clinicaId: id, extra: { etapa: 'assinatura' } }, error);
      else if (aceita === false) bloqueadas.add(id);
    }));
  }
  resumo.clinicas_em_modo_consulta = bloqueadas.size;
  const deAmanha = doDia.filter((a) => !bloqueadas.has(a.clinica_id));
  resumo.agendamentos_amanha = deAmanha.length;
  if (deAmanha.length === 0) return fim();

  // Modelos de mensagem de cada clínica. Sem conseguir ler, para: mandar o padrão
  // seria escrever para o paciente de quem desligou o lembrete.
  const modelos = new Map<number, TemplateComunicacao[]>();
  for (const bloco of emBlocos(comConsulta, 200)) {
    const { data, error } = await admin
      .from('configuracoes_clinica')
      .select('clinica_id, valor')
      .eq('chave', 'templates_comunicacao')
      .in('clinica_id', bloco);
    if (error) throw error;
    for (const linha of data || []) {
      // Lista vazia vale: a clínica apagou todos os modelos, e o de fábrica não entra no lugar.
      if (Array.isArray(linha.valor)) modelos.set(Number(linha.clinica_id), linha.valor as TemplateComunicacao[]);
    }
  }

  // O que já saiu e o que ficou reservado por uma passada que caiu. No máximo duas linhas por consulta: cabe em cada pedido.
  let temLote = true;
  const lerMarcas = (ids: number[]) => admin.from('lembretes_agenda')
    .select(`agendamento_id, clinica_id, canal, enviado_em, updated_at${temLote ? ', lote' : ''}`)
    .in('agendamento_id', ids).in('canal', ['email', 'sms']);
  const marcas = new Map<string, Marca>();
  /** Marca de clínica que não é a da consulta: não diz nada sobre este paciente. */
  const alheias: Marca[] = [];
  const clinicaDaConsulta = new Map(deAmanha.map((a) => [a.id, a.clinica_id]));
  for (const bloco of emBlocos(deAmanha.map((a) => a.id), 500)) {
    let lidas = await lerMarcas(bloco);
    if (lidas.error && temLote && bancoDesatualizado(lidas.error)) {
      // Sem a coluna o lembrete sai do mesmo jeito; só a retomada de um lote que mudou fica sem conferência.
      temLote = false;
      await registrarFalha({ origem: 'rotina/lembretes', extra: { etapa: 'lote' } }, lidas.error);
      lidas = await lerMarcas(bloco);
    }
    if (lidas.error) throw lidas.error;
    for (const m of (lidas.data || []) as unknown as Marca[]) {
      if (Number(m.clinica_id) === clinicaDaConsulta.get(Number(m.agendamento_id))) marcas.set(`${m.agendamento_id}:${m.canal}`, m);
      else alheias.push(m);
    }
  }
  if (opcoes.enviar) await tirarAlheias(admin, alheias);
  const ehReserva = (m: Marca) => Date.parse(m.enviado_em) === Date.parse(RESERVA_DE_LEMBRETE);
  const venceEm = new Date(Date.now() - RESERVA_VENCE_MS);

  // O que cada consulta precisa, por canal. O lote que ficou pela metade é refeito igual, por isso anda junto.
  const filas: Record<CanalLembrete, Saida[]> = { email: [], sms: [] };
  const retomar: Record<CanalLembrete, Map<string, Retomada>> = { email: new Map(), sms: new Map() };
  for (const a of deAmanha) {
    const clinica = clinicas.get(a.clinica_id)!;
    const item: ItemLembrete = { agendamento_id: a.id, clinica_id: a.clinica_id, email: 'canal_nao_configurado', sms: 'canal_nao_configurado' };
    itens.push(item);
    const ctx = contextoDoLembrete(a, clinica, agora);
    const daClinica = modelos.get(a.clinica_id) || TEMPLATES_COMUNICACAO_PADRAO;
    for (const canal of ['email', 'sms'] as const) {
      if (canal === 'email' ? !temEmail : !temSms) continue;
      const modelo = modeloDoLembrete(daClinica, canal);
      const marca = marcas.get(`${a.id}:${canal}`);
      const caiu = Boolean(marca && ehReserva(marca) && new Date(marca.updated_at) < venceEm);
      const destino = canal === 'email' ? (a.pacientes?.email || '').trim() : (a.pacientes?.telefone || '').replace(/\D/g, '');
      if (!modelo) { item[canal] = 'desligado'; resumo.desligados += 1; continue; }
      if (marca && !caiu) { item[canal] = 'ja_enviado'; resumo.ja_enviados += 1; continue; }
      if (canal === 'email' ? !emailValido(destino) : !recebeSms(destino)) { item[canal] = 'sem_destino'; resumo.sem_destino += 1; continue; }
      item[canal] = 'pendente';
      const saida: Saida = { a, item, clinica, modelo, ctx, destino };
      if (!marca) { filas[canal].push(saida); continue; }
      const grupo = retomar[canal].get(marca.lote || marca.updated_at) ?? { lote: marca.lote || '', saidas: [] };
      grupo.saidas.push(saida);
      retomar[canal].set(marca.lote || marca.updated_at, grupo);
    }
  }

  /** Marca as consultas neste canal e devolve só as que esta execução conseguiu marcar. */
  async function reservar(lote: Saida[], canal: CanalLembrete, retomando: boolean): Promise<Saida[]> {
    const { data, error } = retomando
      ? await admin.from('lembretes_agenda').update({ updated_at: new Date().toISOString() })
        .eq('canal', canal).eq('enviado_em', RESERVA_DE_LEMBRETE).lt('updated_at', venceEm.toISOString())
        .in('agendamento_id', lote.map((s) => s.a.id)).select('agendamento_id')
      : await admin.from('lembretes_agenda').upsert(
        lote.map(({ a }) => ({ clinica_id: a.clinica_id, agendamento_id: a.id, canal, enviado_em: RESERVA_DE_LEMBRETE })),
        { onConflict: 'agendamento_id,canal', ignoreDuplicates: true },
      ).select('agendamento_id');
    if (error) {
      await registrarFalha({ origem: 'rotina/lembretes', extra: { etapa: 'reserva', canal } }, error);
      for (const s of lote) { s.item[canal] = 'erro'; resumo.erros += 1; }
      return [];
    }
    const minhas = new Set((data || []).map((l) => Number(l.agendamento_id)));
    for (const s of lote) if (!minhas.has(s.a.id)) { s.item[canal] = 'ja_enviado'; resumo.ja_enviados += 1; }
    return lote.filter((s) => minhas.has(s.a.id));
  }
  /** Guarda em cada reserva o que vai ser entregue agora: se a passada cair, a seguinte sabe o que já pode ter ido. */
  async function anotarLote(lote: Saida[], canal: CanalLembrete, texto: string) {
    if (!temLote) return;
    const { error } = await admin.from('lembretes_agenda').update({ lote: texto })
      .eq('canal', canal).eq('enviado_em', RESERVA_DE_LEMBRETE).in('agendamento_id', lote.map((s) => s.a.id));
    if (error) await registrarFalha({ origem: 'rotina/lembretes', extra: { etapa: 'lote', canal } }, error);
  }
  /** O envio saiu: a reserva vira marca. Se isto falhar, a passada seguinte retoma e a Resend não manda de novo. */
  async function confirmar(lote: Saida[], canal: CanalLembrete) {
    if (!lote.length) return;
    const { error } = await admin.from('lembretes_agenda').update({ enviado_em: new Date().toISOString(), ...(temLote ? { lote: null } : {}) })
      .eq('canal', canal).in('agendamento_id', lote.map((s) => s.a.id));
    if (error) await registrarFalha({ origem: 'rotina/lembretes', extra: { etapa: 'confirmar', canal } }, error);
  }
  /** Só desfaz reserva: a marca que alguém da clínica fez nesse meio-tempo fica. */
  async function desfazer(lote: Saida[], canal: CanalLembrete) {
    if (!lote.length) return;
    const { error } = await admin.from('lembretes_agenda').delete()
      .eq('canal', canal).eq('enviado_em', RESERVA_DE_LEMBRETE).in('agendamento_id', lote.map((s) => s.a.id));
    if (error) await registrarFalha({ origem: 'rotina/lembretes', extra: { etapa: 'desfazer', canal } }, error);
  }
  /** Tira do lote o que foi remarcado, cancelado, apagado ou passou a outro paciente depois da leitura. */
  async function conferir(lote: Saida[], canal: CanalLembrete, podeTerIdo: boolean): Promise<Saida[]> {
    const { data, error } = await admin.from('agendamentos').select('id, data_hora, status, paciente_id').in('id', lote.map((s) => s.a.id));
    if (error) {
      if (!podeTerIdo) await desfazer(lote, canal);
      throw error;
    }
    const hoje = new Map((data || []).map((l) => [Number(l.id), l]));
    const vale = (s: Saida) => {
      const l = hoje.get(s.a.id);
      return Boolean(l && (l.status ?? 'agendado') === 'agendado' && l.paciente_id === s.a.paciente_id && new Date(l.data_hora).getTime() === new Date(s.a.data_hora).getTime());
    };
    const mudaram = lote.filter((s) => !vale(s));
    mudaram.forEach((s) => { s.item[canal] = 'mudou'; });
    await desfazer(mudaram, canal);
    return lote.filter(vale);
  }

  const pedidoDe = (s: Saida): PedidoEmail => ({
    para: s.destino,
    ...emailLivre({
      assunto: preencher(s.modelo.assunto || 'Lembrete de consulta — {{clinica_nome}}', s.ctx),
      titulo: `Lembrete de consulta — ${s.ctx.clinica_nome}`,
      texto: preencher(s.modelo.corpo, s.ctx),
    }),
    responderPara: s.clinica.linha.email,
    categoria: 'lembrete',
  });
  /** O lote inteiro (o que a Resend reconhece, remetente e texto) e quem está nele. */
  const descreverLote = (lote: Saida[], canal: CanalLembrete) => {
    const inteiro = canal === 'sms' ? 'sms' : resumoDe(JSON.stringify([process.env.RESEND_FROM_EMAIL, lote.map(pedidoDe)]));
    return [inteiro, ...lote.map(resumoDoLembrete)].join(' ');
  };
  const mandar: Record<CanalLembrete, (lote: Saida[], refeito: boolean) => Promise<Envio[]>> = {
    email: (lote, refeito) => enviarEmails(lote.map(pedidoDe), { ate, semRepetir: true, refeito }),
    sms: (lote) => Promise.all(lote.map((s) => enviarSmsTwilio(s.destino, preencher(s.modelo.corpo, s.ctx)))),
  };

  /**
   * `anterior` é o que a passada que caiu tinha entregado ao provedor. Lote de e-mail igual: manda de novo, porque a
   * Resend reconhece. Lote que mudou, ou SMS, que é pago e ninguém reconhece: quem continua igual conta como
   * avisado, e só quem mudou recebe. Refeito igual, ele só deixa de estar em dúvida com um aceite ou com a recusa do
   * endereço: se a cota acabou ou a Resend está fora, a reserva fica como estava para a próxima passada.
   */
  async function processar(bloco: Saida[], canal: CanalLembrete, anterior?: string) {
    const reservados = await reservar(bloco, canal, anterior !== undefined);
    let lote = reservados.length ? await conferir(reservados, canal, Boolean(anterior)) : [];
    if (!lote.length) return;
    if (anterior && (canal === 'sms' || anterior !== descreverLote(lote, canal))) {
      const jaForam = new Set(anterior.split(' ').slice(1));
      const iguais = lote.filter((s) => jaForam.has(resumoDoLembrete(s)));
      iguais.forEach((s) => { s.item[canal] = 'ja_enviado'; });
      resumo.ja_enviados += iguais.length;
      await confirmar(iguais, canal);
      lote = lote.filter((s) => !iguais.includes(s));
      if (!lote.length) return;
    }
    const texto = descreverLote(lote, canal);
    const refeito = canal === 'email' && anterior === texto;
    await anotarLote(lote, canal, texto);
    const envios = await mandar[canal](lote, refeito);
    const sairam: Saida[] = [];
    const voltam: Saida[] = [];
    /** Por chamada à Resend. */
    const emDuvida = new Map<number, Saida[]>();
    const duvidar = (s: Saida, chamada = 0) => { emDuvida.set(chamada, [...(emDuvida.get(chamada) ?? []), s]); };
    const motivos = new Map<string, { n: number; status: number; clinicaId: number }>();
    lote.forEach((s, i) => {
      const envio = envios[i];
      if (envio.ok) {
        s.item[canal] = 'enviado';
        resumo[canal === 'email' ? 'enviados_email' : 'enviados_sms'] += 1;
        sairam.push(s);
        return;
      }
      if (envio.adiado) {
        if (envio.cota) resumo.cota_de_email_esgotada = true;
        if (refeito) duvidar(s, envio.chamada);
        else voltam.push(s);
        return;
      }
      s.item[canal] = envio.recusado ? 'recusado' : 'erro';
      resumo[envio.recusado ? 'recusados' : 'erros'] += 1;
      // Sem resposta, pode ter saído. E-mail: a reserva fica e o mesmo lote é refeito depois, sem mandar em dobro.
      // SMS não tem essa garantia e é pago: conta como enviado.
      if (canal === 'sms') (envio.incerto ? sairam : voltam).push(s);
      else if (envio.incerto || (refeito && !envio.recusado)) duvidar(s, envio.chamada);
      else voltam.push(s);
      const erro = envio.erro || 'O provedor recusou o envio.';
      const m = motivos.get(erro);
      motivos.set(erro, { n: (m?.n ?? 0) + 1, status: envio.status ?? 0, clinicaId: s.a.clinica_id });
    });
    await confirmar(sairam, canal);
    await desfazer(voltam, canal);
    // Um endereço recusado parte o lote em chamadas menores, e é cada uma delas que a Resend reconhece se for refeita.
    for (const parte of emDuvida.values()) if (parte.length < lote.length) await anotarLote(parte, canal, descreverLote(parte, canal));
    // Uma falha por motivo, não por paciente: cem recusas iguais dizem a mesma coisa.
    for (const [erro, m] of motivos) {
      await registrarFalha({ origem: 'rotina/lembretes', clinicaId: m.clinicaId, extra: { etapa: 'envio', canal, status: m.status, quantos: m.n } }, new Error(erro));
    }
  }

  if (opcoes.enviar) {
    const parar = () => Date.now() >= ate;
    // Recusas em série sem nenhum aceite: é o remetente, não os endereços. Os outros lotes teriam a mesma resposta.
    const emailParou = () => resumo.cota_de_email_esgotada || (resumo.enviados_email === 0 && resumo.recusados >= RECUSAS_EM_SERIE);
    for (const bloco of emBlocos(filas.email, EMAILS_POR_LOTE)) {
      if (parar() || emailParou()) break;
      await processar(bloco, 'email');
    }
    for (const { lote, saidas } of retomar.email.values()) {
      if (parar() || emailParou()) break;
      await processar(saidas, 'email', lote);
    }
    for (const bloco of emBlocos(filas.sms, SMS_POR_LOTE)) {
      if (parar()) break;
      await processar(bloco, 'sms');
    }
    for (const { lote, saidas } of retomar.sms.values()) {
      if (parar()) break;
      await processar(saidas, 'sms', lote);
    }
  }

  const pendentes = (canal: CanalLembrete) => itens.filter((i) => i[canal] === 'pendente').length;
  resumo.pendentes = pendentes('email') + pendentes('sms');
  // Só vale chamar de novo já se o que faltou foi tempo: cota e credencial recusada dariam a mesma resposta.
  resumo.interrompido_por_tempo = opcoes.enviar && resumo.pendentes > 0 && Date.now() >= ate;
  return fim();
}
