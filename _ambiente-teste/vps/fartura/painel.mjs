// O painel do dono: redes que assinam, faturas, compras, pagamentos a conferir, relatos e conversas com o suporte.
import { HOJE, dia, instante, primeiroDoMes, somarDias, somarMeses } from './base.mjs';

const CLIENTES = [
  // nome, cidade, plano, meses de casa, situação
  ['Odonto Vila Nova', 'Ribeirão Preto', 'clinica', 11, 'em_dia'], ['Sorriso do Vale', 'São José dos Campos', 'profissional', 9, 'em_dia'], ['Clínica Dente de Leite', 'Sorocaba', 'basico', 7, 'em_dia'],
  ['Espaço Oral Prime', 'Campinas', 'clinica', 10, 'atrasada'], ['OdontoCenter Jundiaí', 'Jundiaí', 'profissional', 6, 'em_dia'], ['Dr. Sorriso Popular', 'Guarulhos', 'basico', 5, 'atrasada'],
  ['Instituto Bucal Leme', 'Santos', 'clinica', 8, 'em_dia'], ['Clínica Raiz Forte', 'Bauru', 'profissional', 4, 'aberta'], ['Odonto Kids Moema', 'São Paulo', 'profissional', 3, 'em_dia'],
  ['Rede Sorria Mais', 'Osasco', 'clinica', 12, 'cancelada'], ['Clínica Ponte Nova', 'Piracicaba', 'basico', 2, 'em_dia'], ['Implantes Tatuapé', 'São Paulo', 'clinica', 1, 'aberta'],
];
const RELATOS = [
  ['bug', 'Agenda não mostra o sábado', 'Na visão da semana o sábado some no celular. No computador aparece.', 'resolvido', -40], ['sugestao', 'Imprimir orçamento em meia página', 'Gastamos muito papel. Dá para imprimir dois por folha?', 'em_analise', -12],
  ['bug', 'Foto do paciente fica girada', 'Quando tiro a foto pelo iPhone ela aparece deitada.', 'em_analise', -6], ['sugestao', 'Aniversariantes do mês', 'Seria ótimo ter uma lista de aniversariantes para mandar parabéns.', 'aberto', -3],
  ['bug', 'Total do dia não bate', 'O total do dia no financeiro ficou diferente do caixa por causa de um recebimento em dinheiro.', 'descartado', -25], ['sugestao', 'Assinar documento no tablet', 'O paciente poderia assinar o contrato direto na tela.', 'aberto', -1],
];

export async function encherPainel({ sql, grava, s, g, pessoas, clinicas }) {
  const planos = new Map((await sql('SELECT codigo, nome, valor_centavos FROM public.planos_saas')).rows.map((p) => [p.codigo, p]));
  const faturas = [];
  let redes = 0;
  for (const [nome, cidade, plano, meses, situacao] of CLIENTES) {
    const p = planos.get(plano);
    const inicio = somarDias(dia(0), -meses * 30 - s.int(0, 12));
    const vence = Math.min(28, Number(inicio.slice(8)));
    const contato = g.nome(s.chance(0.6) ? 'feminino' : 'masculino');
    const rede = (await sql(`INSERT INTO public.redes (nome, plano, valor_mensal_centavos, dia_vencimento, contato_nome, contato_email, contato_telefone, assinatura_inicio, cobranca_automatica, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, $9) RETURNING id`, [nome, plano, p.valor_centavos, vence, contato, g.email(contato).replace('@paciente', `@${nome.normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase()}`), g.celular('11'), inicio, instante(inicio, 10)])).rows[0].id;
    const clinica = Number((await sql(`INSERT INTO public.clinicas (nome, rede_id, is_matriz, cidade, uf, telefone, email, created_at) VALUES ($1, $2, true, $3, 'SP', $4, $5, $6) RETURNING id`, [nome, rede, cidade, g.celular('11'), `contato@${nome.normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase()}.test`, instante(inicio, 10)])).rows[0].id);
    const dono = Number((await sql(`INSERT INTO public.profissionais (nome, cargo, nivel_acesso, email, precisa_trocar_senha, created_at) VALUES ($1, 'Dentista responsável', 'admin', $2, true, $3) RETURNING id`, [contato, `${contato.split(' ')[0].normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase()}.${redes}@cliente.test`, instante(inicio, 10)])).rows[0].id);
    await sql('INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [dono, clinica]);
    redes += 1;
    for (let m = 0; m < meses; m += 1) {
      const competencia = somarMeses(primeiroDoMes(HOJE), m - meses + 1);
      if (competencia < primeiroDoMes(inicio)) continue;
      const vencimento = `${competencia.slice(0, 7)}-${String(vence).padStart(2, '0')}`;
      const ultima = m === meses - 1;
      const penultima = m === meses - 2;
      let status = 'paga';
      if (situacao === 'atrasada' && (ultima || penultima)) status = 'aberta';
      if (situacao === 'aberta' && ultima) status = 'aberta';
      if (situacao === 'cancelada' && ultima) status = 'cancelada';
      const pagoEm = status === 'paga' ? somarDias(vencimento, s.int(-3, 4)) : null;
      faturas.push({ rede_id: rede, competencia, vencimento: situacao === 'aberta' && ultima ? dia(6) : vencimento, valor_centavos: p.valor_centavos, status, pago_em: pagoEm && pagoEm <= HOJE ? pagoEm : pagoEm ? HOJE : null, metodo: pagoEm ? s.um(['pix', 'cartao', 'boleto']) : null, origem: 'manual', criado_em: instante(competencia, 8) });
    }
    if (situacao === 'cancelada') await sql(`UPDATE public.redes SET cancelada_em = $2, cancelamento_motivo = 'Encerrou as atividades', ativa = false WHERE id = $1`, [rede, instante(dia(-9), 11)]);
  }
  await grava.gravar('faturas', faturas);

  // Compras feitas no site: uma esperando pagamento, uma que venceu e uma que foi cancelada.
  const compra = (nome, responsavel, status, criado, extra = {}) => ({ plano: 'profissional', plano_nome: planos.get('profissional').nome, valor_centavos: planos.get('profissional').valor_centavos, clinica_nome: nome, responsavel_nome: responsavel, email: `${nome.normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase()}@compra.test`, aceite_termos_em: instante(criado, 10), status, criado_em: instante(criado, 10), atualizado_em: instante(criado, 10), ...extra });
  await grava.gravar('assinatura_pedidos', [
    compra('Clínica Aurora', 'Beatriz Sampaio', 'aguardando_pagamento', dia(0), { link_expira_em: instante(dia(3), 18) }), compra('Odonto Serra', 'Felipe Andrade', 'expirado', dia(-12)), compra('Studio Dental Lapa', 'Renata Moraes', 'cancelado', dia(-20)),
  ]);
  // Dois pagamentos que o sistema não soube a quem ligar: o dono resolve à mão.
  await grava.gravar('pagamento_eventos', [
    ['exemplo-0001', 'aprovado', 9700, 'Pagamento sem referência de fatura', -2], ['exemplo-0002', 'contestado', 29700, 'Contestação aberta pelo cartão', -1],
  ].map(([ref, estado, valor, motivo, d]) => ({ origem: 'aviso', provedor: 'exemplo', pagamento_ref: ref, estado, estado_provedor: estado, detalhe: motivo, valor_centavos: valor, moeda: 'BRL', meio: 'pix', alvo: 'desconhecido', resultado: 'revisar', motivo, criado_em: instante(dia(d), 14), atualizado_em: instante(dia(d), 14) })));

  const quem = [['ana', clinicas.matriz], ['bia', clinicas.matriz], ['caio', clinicas.bem], ['igor', clinicas.filial], ['fabi', clinicas.matriz], ['tiago', clinicas.matriz]];
  await grava.gravar('relatos_suporte', RELATOS.map(([tipo, assunto, descricao, status, d], i) => { const [chave, clinica] = quem[i % quem.length]; return { tipo, assunto, descricao, autor_user_id: pessoas[chave].user, autor_profissional_id: pessoas[chave].id, autor_nome: pessoas[chave].nome, clinica_id: clinica, clinica_nome: { [clinicas.matriz]: 'Mais Sorriso', [clinicas.filial]: 'Mais Sorriso Centro', [clinicas.bem]: 'Clínica Bem Estar' }[clinica], status, criado_em: instante(dia(d), 11), atualizado_em: status === 'aberto' ? null : instante(somarDias(dia(d), 1), 15) }; }));

  const CONVERSAS = [
    [clinicas.matriz, [['clinica', 'ana', 'Oi! Como faço para mudar a taxa da máquina de cartão?', -5], ['ortus', 'gabriel', 'Oi, Ana! Em Configurações > Financeiro > Taxas. Depois de salvar, os próximos recebimentos já usam a taxa nova.', -5], ['clinica', 'ana', 'Achei, obrigada!', -5], ['clinica', 'ana', 'Outra dúvida: dá para ter duas agendas para a mesma dentista?', 0]]],
    [clinicas.bem, [['clinica', 'caio', 'Bom dia. O paciente quer nota fiscal, o Ortus emite?', -2], ['ortus', 'juliano', 'Bom dia, Caio! Ainda não emite, está no nosso plano para o ano que vem.', -2]]],
  ];
  for (const [clinica, falas] of CONVERSAS) {
    const id = (await sql('INSERT INTO public.suporte_conversas (clinica_id, criada_em) VALUES ($1, $2) ON CONFLICT (clinica_id) DO UPDATE SET criada_em = EXCLUDED.criada_em RETURNING id', [clinica, instante(dia(falas[0][3]), 9)])).rows[0].id;
    let minuto = 9 * 60;
    for (const [lado, chave, texto, d] of falas) {
      const autor = lado === 'clinica' ? pessoas[chave] : (await sql(`SELECT user_id AS user, nome FROM public.profissionais WHERE email = $1`, [`${chave}@ortus.test`])).rows[0];
      await sql('INSERT INTO public.suporte_mensagens (conversa_id, clinica_id, autor_user_id, autor_nome, lado, texto, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, clinica, autor.user, autor.nome, lado, texto, instante(dia(d), Math.floor(minuto / 60), minuto % 60)]);
      minuto += s.int(4, 50);
    }
  }
  return { redes, faturas: faturas.length };
}
