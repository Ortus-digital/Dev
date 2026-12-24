/**
 * Orçamentos no banco: leitura, gravação, contatos do comercial, aprovação
 * e recusa.
 *
 * Usa `dados` (lib/local/consulta), que fala com a nuvem no navegador e com
 * o banco local no desktop. O banco local não tem RPC nem transação entre
 * linhas, então cada operação de várias linhas é feita em passos que podem
 * rodar de novo sem duplicar nada (ver aprovarOrcamento).
 *
 * Nunca embute `profissionais` a partir de orcamentos: há três chaves para
 * a mesma tabela (profissional, comercial, quem criou) e o PostgREST recusa.
 * Os nomes vêm da equipe já carregada na tela (fetchUserEquipe).
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { gravarLote, modoDados, type OperacaoLote } from '@/lib/local/cliente';
import { supabase } from '@/lib/supabase';
import { consultaEmAberto, recusa } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { emBlocos, lerTudo } from '@/lib/paginar';
import {
  acharCobertura,
  centavos,
  formatarDia,
  formatarDinheiro,
  numero,
  uuidDerivado,
  valorFinal,
  type AprovacaoDesfeita,
  type CanalContato,
  type Cobertura,
  type ContatoComercial,
  type MotivoContato,
  type Orcamento,
  type OrcamentoItem,
  type StatusOrcamento,
  type TratamentoDoPaciente,
} from '@/lib/orcamentos';

export type { AprovacaoDesfeita, Cobertura };

const SELECT_ORCAMENTO = '*, pacientes(id, nome, telefone, responsavel_telefone)';

/** O que a tela mostra: regra do Ortus passa, texto técnico do banco vira a frase da operação. */
function erro(e: { message?: string } | null | undefined, padrao: string): Error {
  return recusa(fraseDeErro(e, padrao), e);
}

const EM_ABERTO: StatusOrcamento[] = ['rascunho', 'enviado', 'em_aberto', 'expirado'];
const MUDOU = 'Este orçamento mudou em outra tela. Feche e abra de novo para conferir.';
const SEM_PERMISSAO = 'Você não tem permissão para fazer isso nesta clínica.';

const semLinha = (data: unknown) => !Array.isArray(data) || data.length === 0;

/** A gravação não achou o orçamento e o banco não diz por quê: ele saiu, mudou de situação ou a pessoa não pode mexer nele. */
async function porQueNaoGravou(id: string, esperados: StatusOrcamento[]): Promise<Error> {
  const atual = await obterOrcamento(id);
  if (!atual) return recusa('Este orçamento não existe mais. Atualize a tela.');
  return recusa(esperados.includes(atual.status) ? SEM_PERMISSAO : MUDOU);
}

/** Muda o orçamento só se ele ainda estiver num dos status esperados (duas pessoas decidindo ao mesmo tempo). */
async function mudarOrcamento(id: string, esperados: StatusOrcamento[], mudanca: Record<string, unknown>, falha: string): Promise<void> {
  const { data, error } = await tabelas.from('orcamentos').update(mudanca).eq('id', id).in('status', esperados).select('id');
  if (error) throw erro(error, falha);
  if (semLinha(data)) throw await porQueNaoGravou(id, esperados);
}

function paraOrcamento(linha: Record<string, unknown>): Orcamento {
  return {
    ...(linha as unknown as Orcamento),
    clinica_id: Number(linha.clinica_id),
    profissional_id: linha.profissional_id == null ? null : Number(linha.profissional_id),
    comercial_id: linha.comercial_id == null ? null : Number(linha.comercial_id),
    criado_por: linha.criado_por == null ? null : Number(linha.criado_por),
    valor_total: numero(linha.valor_total),
    desconto: numero(linha.desconto),
  };
}

function paraItem(linha: Record<string, unknown>): OrcamentoItem {
  return {
    ...(linha as unknown as OrcamentoItem),
    clinica_id: Number(linha.clinica_id),
    tratamento_base_id: linha.tratamento_base_id == null ? null : Number(linha.tratamento_base_id),
    quantidade: Math.max(1, Math.round(numero(linha.quantidade) || 1)),
    valor_unitario: numero(linha.valor_unitario),
    valor_total: numero(linha.valor_total),
    ordem: Math.round(numero(linha.ordem)),
  };
}

/** Orçamentos das clínicas pedidas (todas as páginas), do mais novo para o mais antigo. */
export async function listarOrcamentos(opts: {
  clinicaIds: number[];
  pacienteId?: string;
  status?: StatusOrcamento[];
  /** Criados a partir deste instante. */
  desde?: string;
  /** Aprovados ou recusados a partir deste instante, mesmo que criados muito antes. */
  decididos?: { coluna: 'aprovado_em' | 'recusado_em'; desde: string };
}): Promise<Orcamento[]> {
  if (opts.clinicaIds.length === 0) return [];
  const linhas = await lerTudo<Record<string, unknown>>((de, ate) => {
    let q = tabelas.from('orcamentos').select(SELECT_ORCAMENTO).in('clinica_id', opts.clinicaIds);
    if (opts.pacienteId) q = q.eq('paciente_id', opts.pacienteId);
    if (opts.status?.length) q = q.in('status', opts.status);
    if (opts.desde) q = q.gte('created_at', opts.desde);
    if (opts.decididos) q = q.gte(opts.decididos.coluna, opts.decididos.desde);
    return q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(de, ate);
  });
  return linhas.map(paraOrcamento);
}

export async function obterOrcamento(id: string): Promise<Orcamento | null> {
  const { data, error } = await tabelas.from('orcamentos').select(SELECT_ORCAMENTO).eq('id', id).maybeSingle();
  if (error) throw erro(error, 'Não foi possível abrir o orçamento.');
  return data ? paraOrcamento(data as Record<string, unknown>) : null;
}

/** Itens de vários orçamentos de uma vez, agrupados por orçamento. */
export async function listarItens(orcamentoIds: string[]): Promise<Map<string, OrcamentoItem[]>> {
  const mapa = new Map<string, OrcamentoItem[]>();
  for (const bloco of emBlocos(Array.from(new Set(orcamentoIds)))) {
    const linhas = await lerTudo<Record<string, unknown>>((de, ate) =>
      tabelas.from('orcamento_itens')
        .select('*')
        .in('orcamento_id', bloco)
        .order('orcamento_id', { ascending: true })
        .order('ordem', { ascending: true })
        .order('id', { ascending: true })
        .range(de, ate),
    );
    for (const linha of linhas) {
      const item = paraItem(linha);
      const lista = mapa.get(item.orcamento_id) || [];
      lista.push(item);
      mapa.set(item.orcamento_id, lista);
    }
  }
  return mapa;
}

/**
 * Itens que já viraram tratamento e continuam valendo: não se muda nem se tira. O item cujo tratamento foi cancelado
 * (aprovação desfeita) volta a ser livre, para o orçamento reaberto poder ser refeito.
 */
export async function itensPresos(itens: OrcamentoItem[]): Promise<Set<string>> {
  const ligados = itens.filter((i) => i.tratamento_id);
  if (ligados.length === 0) return new Set();
  const vivos = new Set<string>();
  for (const bloco of emBlocos(ligados.map((i) => String(i.tratamento_id)))) {
    const { data, error } = await tabelas.from('paciente_tratamentos').select('id, status').in('id', bloco);
    if (error) throw erro(error, 'Não foi possível conferir os tratamentos deste orçamento.');
    for (const t of (data || []) as { id: string; status: string | null }[]) if (t.status !== 'cancelado') vivos.add(String(t.id));
  }
  return new Set(ligados.filter((i) => vivos.has(String(i.tratamento_id))).map((i) => i.id));
}

export type ItemEditado = {
  /** Item novo já chega com o id que vai ter: salvar de novo depois de uma falha não o repete. */
  id: string;
  tratamento_base_id: number | null;
  procedimento: string;
  dente: string | null;
  quantidade: number;
  valor_unitario: number;
};

export type OrcamentoEditado = {
  /** Orçamento novo já chega com o id que vai ter: salvar de novo depois de uma falha não cria outro. */
  id: string;
  novo: boolean;
  clinica_id: number;
  paciente_id: string;
  profissional_id: number | null;
  comercial_id: number | null;
  validade: string | null;
  desconto: number;
  observacoes: string | null;
  status?: StatusOrcamento;
  criado_por?: number | null;
};

/**
 * Cria ou atualiza o orçamento e os itens. Itens que saíram da lista são
 * apagados depois que o resto foi gravado. Se falhar no meio, salvar de novo
 * termina o que faltou (os ids vêm da tela e não mudam entre as tentativas).
 */
export async function salvarOrcamento(orc: OrcamentoEditado, itens: ItemEditado[]): Promise<Orcamento> {
  const limpos = itens
    .map((item) => ({ ...item, procedimento: item.procedimento.trim() }))
    .filter((item) => item.procedimento.length > 0);
  const total = valorFinal(limpos, orc.desconto);
  const agora = new Date().toISOString();

  const base = {
    clinica_id: orc.clinica_id,
    paciente_id: orc.paciente_id,
    profissional_id: orc.profissional_id,
    comercial_id: orc.comercial_id,
    validade: orc.validade,
    desconto: centavos(numero(orc.desconto)),
    valor_total: total,
    observacoes: orc.observacoes?.trim() || null,
  };

  const { id } = orc;
  if (orc.novo && !(await obterOrcamento(id))) {
    const { error } = await tabelas.from('orcamentos').insert({
      id,
      ...base,
      status: orc.status || 'rascunho',
      status_desde: agora,
      criado_por: orc.criado_por ?? null,
    });
    if (error) throw erro(error, 'Não foi possível criar o orçamento.');
  } else {
    // Aprovado enquanto esta tela estava aberta: mudar os itens agora deixaria a cobrança com outro valor.
    await mudarOrcamento(id, EM_ABERTO, base, 'Não foi possível salvar o orçamento.');
  }

  const atuais = (await listarItens([id])).get(id) || [];
  const manter = new Set(limpos.map((item) => item.id));
  for (let i = 0; i < limpos.length; i += 1) {
    const item = limpos[i];
    const quantidade = Math.max(1, Math.round(numero(item.quantidade) || 1));
    const valorUnitario = centavos(numero(item.valor_unitario));
    const payload = {
      clinica_id: orc.clinica_id,
      orcamento_id: id,
      tratamento_base_id: item.tratamento_base_id,
      procedimento: item.procedimento,
      dente: item.dente?.trim() || null,
      quantidade,
      valor_unitario: valorUnitario,
      valor_total: centavos(quantidade * valorUnitario),
      ordem: i,
    };
    if (atuais.some((a) => a.id === item.id)) {
      const { data, error } = await tabelas.from('orcamento_itens').update(payload).eq('id', item.id).select('id');
      if (error) throw erro(error, 'Não foi possível salvar um item do orçamento. Salve de novo.');
      if (semLinha(data)) throw recusa('Um procedimento deste orçamento mudou em outra tela. Feche e abra de novo para conferir.');
    } else {
      const { error } = await tabelas.from('orcamento_itens').insert({ id: item.id, ...payload });
      if (error) throw erro(error, 'Não foi possível salvar um item do orçamento. Salve de novo.');
    }
  }
  for (const antigo of atuais) {
    if (manter.has(antigo.id)) continue;
    const { data, error } = await tabelas.from('orcamento_itens').delete().eq('id', antigo.id).select('id');
    if (error) throw erro(error, 'Não foi possível remover um item do orçamento. Salve de novo.');
    // Sem linha: outra pessoa já tirou (é o que se queria) ou o banco recusou, e aí o item continua lá.
    if (semLinha(data) && (await listarItens([id])).get(id)?.some((a) => a.id === antigo.id)) throw recusa(SEM_PERMISSAO);
  }

  const salvo = await obterOrcamento(id);
  if (!salvo) throw recusa('O orçamento foi gravado, mas não voltou do banco.');
  return salvo;
}

/** Troca o status (enviado, em aberto, de volta a rascunho) e marca desde quando. */
export async function mudarStatus(orc: Orcamento, status: StatusOrcamento): Promise<void> {
  if (status === 'aprovado' || status === 'recusado') {
    throw recusa('Use aprovar ou recusar.');
  }
  const agora = new Date().toISOString();
  const payload: Record<string, unknown> = { status, status_desde: agora };
  if (status === 'enviado' && !orc.enviado_em) payload.enviado_em = agora;
  await mudarOrcamento(orc.id, EM_ABERTO, payload, 'Não foi possível mudar o status.');
}

export async function excluirOrcamento(orc: Orcamento): Promise<void> {
  if (orc.status === 'aprovado') {
    throw recusa('Orçamento aprovado não pode ser excluído: ele já virou tratamento.');
  }
  await debitosDoOrcamento(orc.id); // sem poder conferir a cobrança, não exclui pela metade
  await limparAprovacaoIncompleta(orc.id, 'Orçamento excluído.');
  const { data, error } = await tabelas.from('orcamentos').delete().eq('id', orc.id).neq('status', 'aprovado').select('id');
  if (error) throw erro(error, 'Não foi possível excluir o orçamento.');
  if (semLinha(data)) throw await porQueNaoGravou(orc.id, ['recusado', ...EM_ABERTO]);
}

/**
 * Débitos que este orçamento já gerou e ninguém cancelou (o que foi pago antes de desfazer uma aprovação conta). Pede
 * `vencimento` de propósito: o banco que ainda não recebeu a coluna recusa aqui, antes de alguém gravar a primeira linha.
 */
async function debitosDoOrcamento(id: string): Promise<{ id: number; valor: number; status: string }[]> {
  const { data, error } = await tabelas.from('paciente_debitos').select('id, valor, status, vencimento').eq('orcamento_id', id).neq('status', 'cancelado');
  if (error) throw erro(error, 'Não foi possível conferir o débito.');
  return ((data || []) as { id: number | string; valor: number | string; status: string }[])
    .map((d) => ({ id: Number(d.id), valor: numero(d.valor), status: d.status }));
}

/**
 * Quanto dos tratamentos deste orçamento já é cobrado por fora dele: a aprovação foi desfeita, o que já tinha começado foi
 * lançado em Débitos e agora o mesmo orçamento volta a ser aprovado. Cobrar tudo de novo pediria esse valor duas vezes.
 */
async function cobradoPorFora(id: string): Promise<number> {
  const tratamentos = await tabelas.from('paciente_tratamentos').select('id').eq('orcamento_id', id);
  if (tratamentos.error) throw erro(tratamentos.error, 'Não foi possível conferir os tratamentos.');
  let soma = 0;
  for (const bloco of emBlocos(((tratamentos.data || []) as { id: string }[]).map((t) => String(t.id)))) {
    const { data, error } = await tabelas.from('paciente_debitos').select('id, valor').in('tratamento_id', bloco).is('orcamento_id', null).neq('status', 'cancelado');
    if (error) throw erro(error, 'Não foi possível conferir o débito.');
    for (const d of (data || []) as { valor: number | string }[]) soma += numero(d.valor);
  }
  return centavos(soma);
}

/** Quanto a aprovação ainda vai cobrar: o valor do orçamento menos o que já foi recebido dele ou cobrado à parte. */
export async function faltaCobrar(orc: Orcamento): Promise<number> {
  const [debitos, porFora] = await Promise.all([debitosDoOrcamento(orc.id), cobradoPorFora(orc.id)]);
  const pago = debitos.filter((d) => d.status === 'pago').reduce((s, d) => s + d.valor, 0);
  return Math.max(0, centavos(orc.valor_total - pago - porFora));
}

/**
 * A aprovação que parou no meio (internet caiu, ou alguém recusou enquanto ela criava as linhas) já deixou dívida e
 * tratamento planejado. Quando o orçamento não vai valer, eles saem junto: não existe dívida de orçamento recusado.
 */
async function limparAprovacaoIncompleta(id: string, motivo: string): Promise<void> {
  const debitos = await tabelas.from('paciente_debitos')
    .update({ status: 'cancelado', cancelado_em: new Date().toISOString(), cancelado_motivo: motivo })
    .eq('orcamento_id', id).eq('status', 'pendente').select('id');
  const tratamentos = await tabelas.from('paciente_tratamentos').update({ status: 'cancelado' })
    .eq('orcamento_id', id).eq('status', 'planejado').select('id');
  if (debitos.error || tratamentos.error) {
    throw recusa('Não deu para conferir se sobrou cobrança deste orçamento. Veja os Débitos e os tratamentos na ficha do paciente.', debitos.error || tratamentos.error);
  }
}

/**
 * Aprova: cada item vira um tratamento planejado do paciente (com o
 * profissional do orçamento), o valor final vira um débito com vencimento e o
 * orçamento fica aprovado. Cada passo confere se já foi feito, então repetir
 * depois de uma falha no meio não duplica tratamento nem débito. Devolve o
 * débito que ficou em aberto, para quem quiser parcelar.
 */
export async function aprovarOrcamento(orc: Orcamento, vencimento: string | null = null): Promise<{ debitoId: number | null; aCobrar: number }> {
  const atual = await obterOrcamento(orc.id);
  if (!atual) throw recusa('Este orçamento não existe mais. Atualize a tela.');
  if (atual.status === 'recusado') throw recusa('Este orçamento foi recusado. Reabra-o antes de aprovar.');
  if (atual.status === 'aprovado') throw recusa('Este orçamento já foi aprovado. Atualize a tela.');
  // Vale o que a pessoa viu: outro valor quer dizer que alguém mudou o orçamento com esta tela aberta.
  if (atual.valor_total !== orc.valor_total) throw recusa(MUDOU);
  const itens = (await listarItens([atual.id])).get(atual.id) || [];
  if (itens.length === 0) throw recusa('Este orçamento está sem procedimentos. Inclua pelo menos um antes de aprovar.');
  const soma = valorFinal(itens, atual.desconto);
  if (soma !== atual.valor_total) {
    throw recusa(`Os procedimentos somam ${formatarDinheiro(soma)} e o orçamento está com ${formatarDinheiro(atual.valor_total)}. Abra em Editar, confira e salve antes de aprovar.`);
  }
  // Conferido antes de criar os tratamentos: se a cobrança não puder ser lida, nada é gravado.
  await debitosDoOrcamento(atual.id);
  const porFora = await cobradoPorFora(atual.id);
  // Dia de Brasília: com o dia em UTC, aprovar depois das 21h datava o tratamento de amanhã.
  const hoje = hojeNoFuso();
  const nota = `Do orçamento aprovado em ${formatarDia(hoje)}.`;

  for (let i = 0; i < itens.length; i += 1) {
    const item = itens[i];
    const tratamentoId = item.tratamento_id || (await uuidDerivado(`orcamento-item:${item.id}`));
    const { data: existe, error: erroBusca } = await tabelas.from('paciente_tratamentos')
      .select('id, status')
      .eq('id', tratamentoId)
      .maybeSingle();
    if (erroBusca) throw erro(erroBusca, 'Não foi possível conferir os tratamentos.');
    const tratamento = {
      procedimento: item.quantidade > 1 ? `${item.procedimento} (${item.quantidade}x)` : item.procedimento,
      dente: item.dente,
      valor: item.valor_total,
      status: 'planejado',
      data: hoje,
      observacoes: nota,
      orcamento_id: atual.id,
      profissional_id: atual.profissional_id,
    };
    if (!existe) {
      const { error } = await tabelas.from('paciente_tratamentos').insert({
        id: tratamentoId,
        paciente_id: atual.paciente_id,
        clinica_id: atual.clinica_id,
        legacy_id: `${Date.now()}${i}`,
        ...tratamento,
      });
      // 23505: outra pessoa aprovou no mesmo instante e já criou este tratamento.
      if (error && error.code !== '23505') throw erro(error, 'Não foi possível criar o tratamento do orçamento.');
    } else if ((existe as { status?: string }).status === 'cancelado') {
      // A aprovação tinha sido desfeita: o tratamento volta a valer.
      const { error } = await tabelas.from('paciente_tratamentos').update(tratamento).eq('id', tratamentoId).eq('status', 'cancelado').select('id');
      if (error) throw erro(error, 'Não foi possível retomar o tratamento do orçamento.');
    }
    if (item.tratamento_id !== tratamentoId) {
      const { data, error } = await tabelas.from('orcamento_itens').update({ tratamento_id: tratamentoId }).eq('id', item.id).select('id');
      if (error) throw erro(error, 'Não foi possível ligar o item ao tratamento.');
      if (semLinha(data)) throw recusa(MUDOU);
    }
  }

  // O que já foi cobrado deste orçamento (tentativa anterior, ou parte paga antes de desfazer) não é cobrado de novo.
  let debitos = await debitosDoOrcamento(atual.id);
  if (debitos.some((d) => d.status === 'pendente') && centavos(debitos.reduce((s, d) => s + d.valor, porFora)) > atual.valor_total) {
    // A aprovação parou no meio e o orçamento diminuiu depois: a dívida com o valor antigo sai e nasce a certa.
    const { error } = await tabelas.from('paciente_debitos')
      .update({ status: 'cancelado', cancelado_em: new Date().toISOString(), cancelado_motivo: 'O valor do orçamento mudou antes da aprovação.' })
      .eq('orcamento_id', atual.id).eq('status', 'pendente').select('id');
    if (error) throw erro(error, 'Não foi possível acertar o valor a receber.');
    debitos = await debitosDoOrcamento(atual.id);
  }
  const aCobrar = centavos(atual.valor_total - debitos.reduce((s, d) => s + d.valor, porFora));
  if (aCobrar > 0) {
    const qtd = itens.length;
    const { error } = await tabelas.from('paciente_debitos').insert({
      paciente_id: atual.paciente_id,
      clinica_id: atual.clinica_id,
      descricao: `Orçamento aprovado (${qtd} ${qtd === 1 ? 'item' : 'itens'})`,
      valor: aCobrar,
      status: 'pendente',
      vencimento: vencimento || hoje,
      orcamento_id: atual.id,
      profissional_id: atual.profissional_id,
    });
    if (error && (error as { hint?: string }).hint !== 'orcamento_ja_cobrado') throw erro(error, 'Não foi possível lançar o valor a receber.');
    debitos = await debitosDoOrcamento(atual.id);
  }

  const agora = new Date().toISOString();
  const { data, error } = await tabelas.from('orcamentos').update({
    status: 'aprovado',
    status_desde: agora,
    aprovado_em: agora,
    recusado_em: null,
    motivo_recusa: null,
    proximo_contato: null,
  }).eq('id', atual.id).in('status', EM_ABERTO).select('id');
  if (error) throw erro(error, 'O orçamento ainda não ficou aprovado. Toque em Aprovar de novo: o que já foi criado não se repete.');
  if (semLinha(data)) {
    const agoraEsta = (await obterOrcamento(atual.id))?.status;
    if (agoraEsta === 'aprovado') throw recusa('Este orçamento acabou de ser aprovado em outra tela. O valor entrou uma vez só. Atualize a tela.');
    if (agoraEsta === 'recusado') {
      await limparAprovacaoIncompleta(atual.id, 'Orçamento recusado durante a aprovação.');
      throw recusa('Este orçamento foi recusado em outra tela e não foi aprovado. Atualize a tela.');
    }
    throw await porQueNaoGravou(atual.id, EM_ABERTO);
  }
  const pendentes = debitos.filter((d) => d.status === 'pendente');
  return {
    debitoId: pendentes.length === 1 ? pendentes[0].id : null,
    aCobrar: centavos(pendentes.reduce((s, d) => s + d.valor, 0)),
  };
}

/**
 * Desfaz a aprovação: cancela o que ninguém pagou e o que não começou, e guarda o motivo. No site quem faz é o banco;
 * no aplicativo são as mesmas contas, gravadas de uma vez.
 */
export async function desfazerAprovacao(orc: Orcamento, motivo: string): Promise<AprovacaoDesfeita> {
  const texto = motivo.trim();
  if (!texto) throw recusa('Informe o motivo.');
  // Lidas antes: depois de desfazer, a consulta não aponta mais para o orçamento.
  const lidas = await tabelas.from('agendamentos').select('id, data_hora, status, tratamento_id').eq('orcamento_id', orc.id);
  if (lidas.error) throw erro(lidas.error, 'Não foi possível desfazer a aprovação. Tente de novo.');
  const marcadas = ((lidas.data || []) as { id: number | string; data_hora: string; status: string | null; tratamento_id: string | null }[])
    .filter((c) => consultaEmAberto(c.status)).sort((a, b) => a.data_hora.localeCompare(b.data_hora));
  const consultas = marcadas.map((c) => ({ id: Number(c.id), data_hora: c.data_hora }));

  if ((await modoDados()) !== 'local') {
    const { data, error } = await supabase.rpc('orcamento_desfazer_aprovacao', { p_orcamento: orc.id, p_motivo: texto });
    if (error) throw erro(error, 'Não foi possível desfazer a aprovação. Tente de novo.');
    const r = data as Record<string, unknown>;
    return {
      debitosCancelados: numero(r.debitos_cancelados), valorCancelado: numero(r.valor_cancelado), tratamentosCancelados: numero(r.tratamentos_cancelados),
      tratamentosMantidos: numero(r.tratamentos_mantidos), consultasMarcadas: numero(r.consultas_marcadas), consultas, valorPago: numero(r.valor_pago),
    };
  }

  const [debitos, tratamentos] = await Promise.all([
    tabelas.from('paciente_debitos').select('id, valor, status').eq('orcamento_id', orc.id),
    tabelas.from('paciente_tratamentos').select('id, status').eq('orcamento_id', orc.id),
  ]);
  for (const r of [debitos, tratamentos]) if (r.error) throw erro(r.error, 'Não foi possível desfazer a aprovação. Tente de novo.');
  type Linha = { id: string | number; status: string; valor?: number };
  const abertos = ((debitos.data || []) as Linha[]).filter((d) => d.status === 'pendente');
  const pagos = ((debitos.data || []) as Linha[]).filter((d) => d.status === 'pago');
  const doOrcamento = (tratamentos.data || []) as Linha[];
  const planejados = doOrcamento.filter((t) => t.status === 'planejado');
  // Consulta atendida é tratamento começado, mesmo que ninguém tenha mudado a situação dele na ficha: fica, e pode ser cobrado.
  const atendidos = await comConsultaAtendida(orc.paciente_id, planejados.map((t) => String(t.id)));
  const comecaram = planejados.filter((t) => atendidos.has(String(t.id)));
  const cancelar = planejados.filter((t) => !atendidos.has(String(t.id)));
  const mantidos = comecaram.length + doOrcamento.filter((t) => t.status !== 'planejado' && t.status !== 'cancelado').length;
  // O vínculo com o tratamento cancelado sai junto: senão a consulta pareceria coberta por um débito que não existe mais.
  const saem = new Set([...cancelar, ...doOrcamento.filter((t) => t.status === 'cancelado')].map((t) => String(t.id)));
  const agora = new Date().toISOString();
  const operacoes: OperacaoLote[] = [
    ...abertos.map((d): OperacaoLote => ({
      tabela: 'paciente_debitos', op: 'update', id: d.id, esperado: { status: 'pendente' },
      dados: { status: 'cancelado', cancelado_em: agora, cancelado_motivo: `Aprovação desfeita: ${texto}` },
    })),
    ...comecaram.map((t): OperacaoLote => ({ tabela: 'paciente_tratamentos', op: 'update', id: t.id, esperado: { status: 'planejado' }, dados: { status: 'andamento' } })),
    ...cancelar.map((t): OperacaoLote => ({ tabela: 'paciente_tratamentos', op: 'update', id: t.id, esperado: { status: 'planejado' }, dados: { status: 'cancelado' } })),
    ...marcadas.map((c): OperacaoLote => ({
      tabela: 'agendamentos', op: 'update', id: c.id, esperado: { status: c.status },
      dados: { orcamento_id: null, ...(c.tratamento_id && saem.has(String(c.tratamento_id)) ? { tratamento_id: null } : {}) },
    })),
    {
      tabela: 'orcamentos', op: 'update', id: orc.id, esperado: { status: 'aprovado' }, dados: {
        status: 'recusado', status_desde: agora, aprovado_em: null, recusado_em: agora, proximo_contato: null,
        motivo_recusa: `Aprovação de ${formatarDia(orc.aprovado_em)} desfeita: ${texto}`.slice(0, 1000),
      },
    },
  ];
  await gravarLote(operacoes);
  const soma = (lista: Linha[]) => centavos(lista.reduce((s, d) => s + numero(d.valor), 0));
  return {
    debitosCancelados: abertos.length, valorCancelado: soma(abertos), tratamentosCancelados: cancelar.length,
    tratamentosMantidos: mantidos, consultasMarcadas: marcadas.length, consultas, valorPago: soma(pagos),
  };
}

/** Situações da consulta em que o trabalho já foi feito. */
const ATENDIDA = ['concluido', 'fiado'];

/** Destes tratamentos do paciente, os que já tiveram consulta atendida. */
async function comConsultaAtendida(pacienteId: string, tratamentoIds: string[]): Promise<Set<string>> {
  const achados = new Set<string>();
  for (const bloco of emBlocos(tratamentoIds)) {
    const { data, error } = await tabelas.from('agendamentos').select('id, tratamento_id').eq('paciente_id', pacienteId).in('tratamento_id', bloco).in('status', ATENDIDA);
    if (error) throw erro(error, 'Não foi possível conferir as consultas deste orçamento. Tente de novo.');
    for (const c of (data || []) as { tratamento_id: string }[]) achados.add(String(c.tratamento_id));
  }
  return achados;
}

/**
 * O que a consulta vai cobrar já está cobrado em outro lugar? Procura, entre os tratamentos que o paciente
 * ainda não terminou, o que veio de um orçamento aprovado (ou que já tem débito lançado) e corresponde ao
 * que está sendo marcado. Quem marca grava a consulta com valor zero, `orcamento_id` e `tratamento_id`.
 *
 * `incluirConcluidos` é só de quem conclui o atendimento: a consulta foi marcada com preço e o tratamento já foi
 * dado como terminado na ficha. Na hora de marcar não vale, senão o mesmo procedimento no ano seguinte sairia de graça.
 * Pelo mesmo motivo vem `jaAtendida`: ninguém muda a situação do tratamento só por concluir a consulta dele.
 */
export async function coberturaDoOrcamento(
  pacienteId: string,
  alvo: { procedimento?: string | null; tratamentoBaseId?: number | string | null; tratamentoId?: string | null; incluirConcluidos?: boolean },
): Promise<Cobertura | null> {
  const [tratamentos, debitos, orcamentos, atendidas] = await Promise.all([
    tabelas.from('paciente_tratamentos').select('id, procedimento, status, orcamento_id, data').eq('paciente_id', pacienteId)
      .in('status', ['andamento', 'planejado', ...(alvo.incluirConcluidos ? ['concluido'] : [])]),
    tabelas.from('paciente_debitos').select('id, tratamento_id, orcamento_id').eq('paciente_id', pacienteId).neq('status', 'cancelado'),
    tabelas.from('orcamentos').select('id, aprovado_em, status').eq('paciente_id', pacienteId),
    tabelas.from('agendamentos').select('id, tratamento_id').eq('paciente_id', pacienteId).in('status', ATENDIDA).not('tratamento_id', 'is', null),
  ]);
  for (const r of [tratamentos, debitos, orcamentos, atendidas]) if (r.error) throw erro(r.error, 'Não foi possível conferir os orçamentos do paciente.');
  const linhas = (tratamentos.data || []) as TratamentoDoPaciente[];
  if (linhas.length === 0) return null;
  const lidos = (orcamentos.data || []) as { id: string; aprovado_em: string | null; status: string }[];
  const aprovados = new Map(lidos.filter((o) => o.status === 'aprovado').map((o) => [o.id, o.aprovado_em]));
  // O paciente veio de outra unidade: o orçamento e as consultas ficaram lá, e quem só entra nesta não os lê. O tratamento e a
  // cobrança vieram com ele: enquanto ela não for cancelada, o orçamento vale. Se o trabalho já foi feito, quem marca é que diz.
  const cobram = new Set(((debitos.data || []) as { orcamento_id: string | null }[]).map((d) => d.orcamento_id));
  const deFora = new Set(linhas.map((t) => t.orcamento_id).filter((id): id is string => Boolean(id) && cobram.has(id) && !lidos.some((o) => o.id === id)));
  for (const id of deFora) aprovados.set(id, null);
  const ids = (r: { data: unknown }) => new Set(((r.data || []) as { tratamento_id: string | null }[]).map((d) => d.tratamento_id).filter((id): id is string => Boolean(id)));

  let doCatalogo = new Set<string>();
  if (!alvo.tratamentoId && alvo.tratamentoBaseId && aprovados.size > 0) {
    const itens = await tabelas.from('orcamento_itens').select('tratamento_id')
      .in('orcamento_id', [...aprovados.keys()]).eq('tratamento_base_id', Number(alvo.tratamentoBaseId));
    if (itens.error) throw erro(itens.error, 'Não foi possível conferir os orçamentos do paciente.');
    doCatalogo = ids(itens);
  }
  return acharCobertura({ tratamentos: linhas, comDebito: ids(debitos), aprovados, doCatalogo, atendidos: ids(atendidas), deFora }, alvo);
}

/** Recusa: o orçamento sai do funil e guarda o motivo (o histórico fica). */
export async function recusarOrcamento(orc: Orcamento, motivo: string): Promise<void> {
  if (orc.status === 'aprovado') throw recusa('Orçamento aprovado não pode ser recusado.');
  await debitosDoOrcamento(orc.id); // sem poder conferir a cobrança, não recusa pela metade
  const agora = new Date().toISOString();
  await mudarOrcamento(orc.id, EM_ABERTO, {
    status: 'recusado',
    status_desde: agora,
    recusado_em: agora,
    motivo_recusa: motivo.trim() || null,
    proximo_contato: null,
  }, 'Não foi possível recusar o orçamento.');
  await limparAprovacaoIncompleta(orc.id, 'Orçamento recusado.');
}

/** Reabre um orçamento recusado ou vencido: volta a "em aberto" com nova validade. */
export async function reabrirOrcamento(orc: Orcamento, novaValidade: string | null): Promise<void> {
  const agora = new Date().toISOString();
  await mudarOrcamento(orc.id, ['recusado', ...EM_ABERTO], {
    status: 'em_aberto',
    status_desde: agora,
    recusado_em: null,
    motivo_recusa: null,
    validade: novaValidade,
  }, 'Não foi possível reabrir o orçamento.');
}

export type NovoContato = {
  /** Vem da tela: registrar de novo depois de uma falha não repete o contato. */
  id: string;
  clinica_id: number;
  paciente_id: string;
  orcamento_id: string | null;
  motivo: MotivoContato;
  canal: CanalContato;
  resumo: string | null;
  proximo_contato: string | null;
  feito_por: number | null;
};

/** Registra o que foi conversado e, se for de um orçamento, marca a data do contato nele. */
export async function registrarContato(contato: NovoContato): Promise<void> {
  const agora = new Date().toISOString();
  const { data: ja, error: erroJa } = await tabelas.from('orcamento_contatos').select('id').eq('id', contato.id).maybeSingle();
  if (erroJa) throw erro(erroJa, 'Não foi possível registrar o contato.');
  if (!ja) {
    const { error } = await tabelas.from('orcamento_contatos').insert({ ...contato, resumo: contato.resumo?.trim() || null });
    if (error) throw erro(error, 'Não foi possível registrar o contato.');
  }
  if (contato.orcamento_id) {
    const { data, error } = await tabelas.from('orcamentos').update({
      ultimo_contato_em: agora,
      proximo_contato: contato.proximo_contato,
    }).eq('id', contato.orcamento_id).select('id');
    if (error || semLinha(data)) throw erro(error, 'O contato foi registrado, mas a data para ligar de novo não entrou no orçamento. Toque em Registrar de novo.');
  }
}

/** Contatos das clínicas a partir de uma data (para o funil de oportunidades). */
export async function listarContatos(opts: { clinicaIds: number[]; desde?: string; pacienteId?: string; orcamentoId?: string }): Promise<ContatoComercial[]> {
  if (opts.clinicaIds.length === 0) return [];
  const linhas = await lerTudo<Record<string, unknown>>((de, ate) => {
    let q = tabelas.from('orcamento_contatos').select('*').in('clinica_id', opts.clinicaIds);
    if (opts.desde) q = q.gte('created_at', opts.desde);
    if (opts.pacienteId) q = q.eq('paciente_id', opts.pacienteId);
    if (opts.orcamentoId) q = q.eq('orcamento_id', opts.orcamentoId);
    return q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(de, ate);
  });
  return linhas.map((l) => ({
    ...(l as unknown as ContatoComercial),
    clinica_id: Number(l.clinica_id),
    feito_por: l.feito_por == null ? null : Number(l.feito_por),
  }));
}
