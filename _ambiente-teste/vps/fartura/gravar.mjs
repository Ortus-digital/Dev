// Leva a história dos pacientes para o banco, na ordem em que uma coisa depende da outra.
import { HOJE, diasEntre, instante, somarDias } from './base.mjs';

/** Data e hora de uma consulta em Brasília. */
export const quandoFoi = (c) => instante(c.dia, Math.floor(c.ini / 60), c.ini % 60);
const pago = (x) => (x.pagamento ? { ...x.pagamento } : { data_pagamento: null, valor_bruto: null, valor_liquido: null, taxa_id: null, taxa_nome: null, taxa_percentual: null, formas: null });

export async function gravarHistorias({ grava, clinicas, pessoas, tabela, tudo, s }) {
  const { pacientes, consultas, orcamentos, itens, contatos, tratamentos, debitos, evolucoes, anamneses, documentos, arquivos } = tudo;

  // Consulta que ficou devendo vira débito, às vezes já pago dias depois.
  for (const c of consultas.filter((x) => x.devendo)) {
    const criado = quandoFoi(c);
    const quando = somarDias(c.dia, s.int(3, 40));
    // Dívida de mais de meio ano já foi resolvida.
    const quitou = quando <= HOJE && (diasEntre(c.dia, HOJE) > 180 || s.chance(0.62));
    debitos.push({ p: c.p, clinica: c.clinica, descricao: c.nome, consulta: c, prof: c.prof, criado, valor: c.valor_final, status: quitou ? 'pago' : 'pendente', pagamento: quitou ? tudo.pagar(c.valor_final, instante(quando, 11, 20)) : null });
  }

  await grava.gravar('pacientes', pacientes.map((p) => ({ id: p.id, ...p.linha, foto_url: p.foto ?? null, ficha_medica: p.ficha })));

  await grava.gravar('orcamentos', orcamentos.map((o) => ({
    id: o.id, clinica_id: clinicas[o.clinica], paciente_id: o.p.id, profissional_id: o.prof.id, comercial_id: o.comercial?.id ?? null, status: o.status, validade: o.validade, valor_total: o.total, desconto: o.desconto, observacoes: o.observacoes,
    status_desde: instante(o.desde, 11), enviado_em: o.enviado ? instante(o.enviado, 10) : null, aprovado_em: o.aprovado ? instante(o.aprovado, 14) : null, recusado_em: o.recusado ? instante(o.recusado, 15) : null, motivo_recusa: o.motivo ?? null,
    proximo_contato: o.proximo ?? null, ultimo_contato_em: o.ultimo ?? null, criado_por: o.prof.id, created_at: instante(o.criado, 10),
  })));

  await grava.gravar('paciente_tratamentos', tratamentos.map((t) => ({
    id: t.id, paciente_id: t.p.id, clinica_id: clinicas[t.clinica], legacy_id: `exemplo-${t.n}`, procedimento: t.nome, dente: t.dente, valor: t.valor, status: t.status, data: t.data, observacoes: 'Do orçamento aprovado.', criado_em: t.criado, orcamento_id: t.o.id, profissional_id: t.prof.id,
  })));
  await grava.gravar('orcamento_itens', itens.map((i) => ({
    id: i.id, clinica_id: clinicas[i.o.clinica], orcamento_id: i.o.id, tratamento_base_id: tabela[i.o.clinica].get(i.nome).id, procedimento: i.nome, dente: i.dente, quantidade: 1, valor_unitario: i.valor, valor_total: i.valor, ordem: i.i, tratamento_id: i.tratamento?.id ?? null, created_at: instante(i.o.criado, 10),
  })));

  const idsConsulta = await grava.reservar('agendamentos', consultas.length);
  consultas.forEach((c, i) => { c.id = idsConsulta[i]; });
  await grava.gravar('agendamentos', consultas.map((c) => {
    const coberta = !!c.orcamento;
    return {
      id: c.id, paciente_id: c.p.id, clinica_id: clinicas[c.clinica], profissional_id: c.prof.id, data_hora: quandoFoi(c), duracao_minutos: c.minutos, procedimento: c.nome, cor: 'blue', status: c.status, observacoes: c.observacoes,
      tratamento_base_id: tabela[c.clinica].get(c.nome)?.id ?? null, valor: c.valor, desconto: c.desconto, valor_final: c.valor_final, tipo_registro: 'agenda', created_at: instante(c.marcada, 9 + (c.id % 9), c.id % 60), encaixe: false,
      tratamento_id: c.tratamento?.id ?? null, orcamento_id: coberta ? c.orcamento.id : null, ...pago(c), ...(c.devendo ? { valor_bruto: 0, valor_liquido: 0 } : {}),
    };
  }));

  const idsDebito = await grava.reservar('paciente_debitos', debitos.length);
  debitos.forEach((d, i) => { d.id = idsDebito[i]; if (d.eu) d.eu.id = d.id; });
  await grava.gravar('paciente_debitos', debitos.map((d) => {
    const { valor_bruto: _bruto, ...pagamento } = pago(d);
    return {
      id: d.id, paciente_id: d.p.id, clinica_id: clinicas[d.clinica], descricao: d.descricao, valor: d.valor, valor_original: d.valorOriginal ?? null, status: d.status, ...pagamento, forma_pagamento: d.pagamento?.taxa_nome ?? null, created_at: d.criado,
      agendamento_id: d.consulta?.id ?? null, orcamento_id: d.orcamento?.id ?? null, tratamento_id: null, profissional_id: d.prof.id, vencimento: d.vencimento ?? null, parcela: d.parcela ?? null, parcelas: d.parcelas ?? null, origem_debito_id: d.mae?.id ?? null,
      cancelado_em: d.cancelado?.em ?? null, cancelado_motivo: d.cancelado?.motivo ?? null, cancelado_por_nome: d.cancelado?.por ?? null,
    };
  }));

  await grava.gravar('orcamento_contatos', contatos.map((k) => ({ clinica_id: clinicas[k.o.clinica], paciente_id: k.p.id, orcamento_id: k.o.id, motivo: 'orcamento', canal: k.canal, resumo: k.resumo, proximo_contato: k === k.o.contatos.at(-1) ? k.o.proximo ?? null : null, feito_por: k.quem.id, created_at: k.quando })));
  await grava.gravar('paciente_evolucoes', evolucoes.map((e, i) => ({ id: s.uuid(), paciente_id: e.p.id, legacy_id: `exemplo-${i}`, texto: e.texto, data: e.dia, profissional_nome: e.prof.nome, profissional_id: e.prof.id, autor_user_id: e.prof.user, criado_em: e.quando, registrado_em: e.quando })));
  await grava.gravar('paciente_anamneses', anamneses.map((a, i) => ({ id: s.uuid(), paciente_id: a.p.id, legacy_id: `exemplo-${i}`, modelo_id: a.modelo, modelo_nome: a.nome, data: a.dia, preenchido_por: a.por, respostas: a.respostas, perguntas_snapshot: a.perguntas, criado_em: a.quando, atualizado_em: a.quando, registrado_em: a.quando, profissional_id: a.prof?.id ?? null, profissional_nome: a.prof?.nome ?? null, autor_user_id: a.prof?.user ?? null })));

  const cabecalho = {};
  for (const [nome, linhas] of Object.entries({ matriz: ['Rua das Flores, 100 — São Paulo', '(11) 4000-0000'], filial: ['Rua das Flores, 100 — Campinas', '(11) 4000-0000'], bem: ['Rua das Flores, 100 — Santos', '(11) 4000-0000'] })) cabecalho[nome] = { nome: { matriz: 'Mais Sorriso', filial: 'Mais Sorriso Centro', bem: 'Clínica Bem Estar' }[nome], linhas };
  await grava.gravar('paciente_documentos', documentos.map((d, i) => ({
    id: s.uuid(), paciente_id: d.p.id, legacy_id: `exemplo-${i}`, nome: d.caminho ? d.titulo : `${d.titulo} - ${d.dia.split('-').reverse().join('-')}`, tipo: d.tipo, storage_path: d.caminho ?? null, criado_em: d.quando,
    meta: d.caminho ? { isImg: true, isPdf: false, tamanho: 0 } : {
      titulo: d.titulo, texto: d.texto, paciente_nome: d.p.nome, paciente_cpf: d.p.linha.cpf, profissional_id: d.prof.id, profissional_nome: d.prof.nome, profissional_registro: 'CRO-SP', clinica_nome: cabecalho[d.clinica].nome, clinica_linhas: cabecalho[d.clinica].linhas, rodape: '', modelo: 'Modelo da clínica', emitido_em: d.quando, emitido_por: d.prof.nome,
    },
  })));

  await grava.gravar('armazenamento_objetos', arquivos.map((a) => ({ caminho: a.caminho, clinica_id: a.p ? clinicas[a.p.clinica] : null, bytes: 0, confirmado: false, atualizado_em: new Date().toISOString() })));
  return { faltas: consultas.filter((c) => c.status === 'faltou').length, dias: diasEntre(consultas[0]?.dia ?? HOJE, HOJE) };
}
