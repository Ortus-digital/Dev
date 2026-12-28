// Dinheiro da clínica pela API — ponta a ponta: receber, parcelar, passar a consulta para Débitos e desfazer uma
// aprovação. A conta e a permissão são das funções do banco (scripts/testar-regras-banco.mjs prova cada regra); aqui se
// prova que elas chegam à tela inteiras: o resultado, e na recusa o código, a frase e a dica.
import { isDeepStrictEqual } from 'node:util';
import { api, entrar, fim, ok, secao, sql } from './util.mjs';

const bia = await entrar('bia.recepcao@maissorriso.test');
const fabi = await entrar('fabi.financeiro@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const [matriz] = await sql(`SELECT id, rede_id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const [centro] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso Centro'`);
const paciente = async (clinica) => (await sql(`INSERT INTO pacientes (nome, clinica_id) VALUES ('E2E Cobranças', $1) RETURNING id`, [clinica]))[0].id;
const daqui = await paciente(matriz.id);
const doCentro = await paciente(centro.id);

const debito = async (valor, pac = daqui, clinica = matriz.id) => Number((await sql(
  `INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'E2E coroa', $3, 'pendente') RETURNING id`, [pac, clinica, valor]))[0].id);
const consulta = async (dados = {}) => {
  const { valor = 150, status = 'agendado' } = dados;
  return Number((await sql(
    `INSERT INTO agendamentos (paciente_id, clinica_id, data_hora, procedimento, status, valor, valor_final) VALUES ($1, $2, now() - interval '1 hour', 'E2E limpeza', $3, $4, $4) RETURNING id`,
    [daqui, matriz.id, status, valor]))[0].id);
};
const ler = async (id) => (await sql(`SELECT id::int AS id, valor::float AS valor, status, valor_liquido::float AS liquido, formas, taxa_nome, parcela, parcelas, vencimento::text AS vencimento, origem_debito_id::int AS origem, agendamento_id::int AS consulta FROM paciente_debitos WHERE id = $1`, [id]))[0];
/** O que a tela usa para decidir: status, código, dica e frase. */
const recusou = (r, status, code, hint, frase) => r.data === null && r.error.status === status && r.error.code === code && r.error.hint === hint && r.error.message === frase;
const ver = (r) => JSON.stringify(r.error || r.data);

try {
  secao('Receber');
  const receber = (quem, id, corpo) => quem.c.post(`/cobrancas/debitos/${id}/receber`, corpo);
  const d1 = await debito(300);
  const formas = [{ nome: 'Crédito', parcelas: 2, valor: 100, valor_liquido: 97.5 }];
  const parte = await receber(bia, d1, { valor: 100, liquido: 97.5, formas, taxa_id: 'credito', taxa_nome: 'Crédito 2x', taxa_percentual: 2.5, quando: new Date().toISOString() });
  ok('em parte: devolve a linha paga e quanto falta', parte.data?.pago_id > 0 && parte.data.pago_id !== d1 && parte.data.restante_id === d1 && parte.data.restante === 200, ver(parte));
  const paga = await ler(parte.data.pago_id);
  ok('a parte paga guarda o líquido, a taxa e as formas', paga.status === 'pago' && paga.valor === 100 && paga.liquido === 97.5 && paga.taxa_nome === 'Crédito 2x' && isDeepStrictEqual(paga.formas, formas) && paga.origem === d1, JSON.stringify(paga));
  const demais = await receber(bia, d1, { valor: 200.01, liquido: 200.01, formas: [] });
  ok('mais do que falta', recusou(demais, 400, 'P0001', 'valor_maior', 'O valor recebido passa do que está em aberto. Atualize a tela.'), ver(demais));
  const nada = await receber(bia, d1, {});
  ok('sem dizer quanto', recusou(nada, 400, 'P0001', 'valor_invalido', 'Informe quanto foi recebido.'), ver(nada));
  const [um, dois] = await Promise.all([1, 2].map(() => receber(bia, d1, { valor: 200, liquido: 200, formas: [], taxa_nome: 'Pix' })));
  const [entrou, ficou] = um.error ? [dois, um] : [um, dois];
  ok('dois toques ao mesmo tempo: o dinheiro entra uma vez', entrou.data?.pago_id === d1 && entrou.data.restante === 0 && recusou(ficou, 400, 'P0001', 'debito_fechado', 'Este débito já foi recebido ou não está mais em aberto. Atualize a tela.'), ver(um) + ver(dois));
  const deFora = await receber(dani, await debito(50), { valor: 50, liquido: 50, formas: [] });
  ok('outra clínica nem sabe que o débito existe', recusou(deFora, 400, 'P0001', 'debito_nao_encontrado', 'Este débito não foi encontrado. Atualize a tela.'), ver(deFora));
  const soVe = await receber(fabi, await debito(50, doCentro, centro.id), { valor: 50, liquido: 50, formas: [] });
  ok('quem só vê a agenda da unidade não recebe', recusou(soVe, 403, '42501', 'sem_modulo', 'Seu acesso não permite mexer neste débito.'), ver(soVe));
  ok('sem login, 401', (await api(null, `/api/cobrancas/debitos/${d1}/receber`, { metodo: 'POST', corpo: {} })).status === 401);
  const torto = await receber(bia, '1;DROP', { valor: 1 });
  ok('id que não é número é recusado, e o texto técnico não é frase para a pessoa', torto.error?.status === 400 && torto.error.code === '22P02', ver(torto));

  secao('Parcelar');
  const parcelar = (id, parcelas) => bia.c.post(`/cobrancas/debitos/${id}/parcelar`, { parcelas });
  const d2 = await debito(100);
  const tres = [{ valor: 33.34, vencimento: '2027-01-10' }, { valor: 33.33, vencimento: '2027-02-10' }, { valor: 33.33, vencimento: '2027-03-10' }];
  const errada = await parcelar(d2, [tres[0], tres[1]]);
  ok('soma que não fecha', recusou(errada, 400, 'P0001', 'soma_diferente', 'A soma das parcelas precisa fechar o valor do débito.'), ver(errada));
  for (const [caso, parcelas] of [['uma parcela só', [tres[0]]], ['o que não é uma lista', 'três'], ['nada', undefined]]) {
    const r = await parcelar(d2, parcelas);
    ok(`${caso}: recusa`, recusou(r, 400, 'P0001', 'parcelas_invalidas', 'Escolha de 2 a 60 parcelas.'), ver(r));
  }
  const parceladas = await parcelar(d2, tres);
  const linhas = await Promise.all((parceladas.data?.ids || []).map(ler));
  ok('três parcelas, a primeira no próprio débito', linhas.length === 3 && linhas[0].id === d2 && linhas.every((l, i) => l.parcela === i + 1 && l.parcelas === 3 && l.valor === tres[i].valor && l.vencimento === tres[i].vencimento && l.status === 'pendente'), JSON.stringify(linhas));
  const outraVez = await parcelar(d2, tres);
  ok('parcelar de novo', recusou(outraVez, 400, 'P0001', 'debito_parcelado', 'Este débito já está parcelado.'), ver(outraVez));

  secao('Consulta que vira débito');
  const virar = (quem, id) => quem.c.post(`/cobrancas/consultas/${id}/virar-debito`);
  const c1 = await consulta();
  const virou = await virar(bia, c1);
  const nasceu = await ler(virou.data?.debito_id ?? 0);
  const [depois] = await sql(`SELECT status, valor_bruto::float AS bruto, valor_liquido::float AS liquido FROM agendamentos WHERE id = $1`, [c1]);
  ok('a consulta fica concluída com zero no caixa, e o valor vai para Débitos', typeof virou.data?.debito_id === 'number' && nasceu.valor === 150 && nasceu.status === 'pendente' && nasceu.consulta === c1 && depois.status === 'concluido' && depois.bruto === 0 && depois.liquido === 0, `${ver(virou)} ${JSON.stringify([nasceu, depois])}`);
  for (const [caso, id, hint, frase] of [
    ['de novo', c1, 'consulta_ja_concluida', 'Esta consulta já foi concluída. Atualize a tela.'],
    ['sem valor', await consulta({ valor: 0 }), 'sem_valor', 'Esta consulta não tem valor a receber.'],
    ['de quem faltou', await consulta({ status: 'faltou' }), 'consulta_nao_atendida', 'Esta consulta foi cancelada ou o paciente faltou.'],
    ['que não existe', 999_999_999, 'consulta_nao_encontrada', 'Esta consulta não foi encontrada. Atualize a tela.'],
  ]) {
    const r = await virar(bia, id);
    ok(`consulta ${caso}`, recusou(r, 400, 'P0001', hint, frase), ver(r));
  }
  ok('outra clínica não conclui a daqui', (await virar(dani, await consulta())).error?.hint === 'consulta_nao_encontrada');

  secao('Desfazer uma aprovação');
  const [{ id: orcamento }] = await sql(
    `INSERT INTO orcamentos (clinica_id, paciente_id, status, valor_total, aprovado_em, status_desde) VALUES ($1, $2, 'aprovado', 440, now(), now()) RETURNING id`, [matriz.id, daqui]);
  const tratamentos = await Promise.all([['Limpeza', 180, 'planejado'], ['Restauração', 260, 'andamento']].map(async ([nome, valor, status], i) => (await sql(
    `INSERT INTO paciente_tratamentos (paciente_id, clinica_id, legacy_id, procedimento, valor, status, data, orcamento_id) VALUES ($1, $2, $3, $4, $5, $6, current_date, $7) RETURNING id`,
    [daqui, matriz.id, `e2e-cob-${i}`, nome, valor, status, orcamento]))[0].id));
  await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id) VALUES ($1, $2, 'Orçamento aprovado (2 itens)', 440, 'pendente', $3)`, [daqui, matriz.id, orcamento]);
  const desfazer = (quem, corpo) => quem.c.post(`/cobrancas/orcamentos/${orcamento}/desfazer-aprovacao`, corpo);
  const semMotivo = await desfazer(bia, { motivo: '  ' });
  ok('sem motivo', recusou(semMotivo, 400, 'P0001', 'motivo_obrigatorio', 'Informe o motivo.'), ver(semMotivo));
  const deLa = await desfazer(dani, { motivo: 'x' });
  ok('outra clínica', recusou(deLa, 400, 'P0001', 'orcamento_nao_encontrado', 'Este orçamento não foi encontrado. Atualize a tela.'), ver(deLa));
  await sql(`UPDATE redes SET ativa = false WHERE id = $1`, [matriz.rede_id]);
  const suspensa = await desfazer(bia, { motivo: 'desistiu' });
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [matriz.rede_id]);
  ok('em modo de consulta: 402, e a frase da assinatura', suspensa.error?.status === 402 && suspensa.error.code === 'PT402' && /^Assinatura suspensa/.test(suspensa.error.message), ver(suspensa));
  const intacto = await sql(`SELECT status FROM paciente_debitos WHERE orcamento_id = $1`, [orcamento]);
  ok('e nada ficou pela metade', intacto.length === 1 && intacto[0].status === 'pendente', JSON.stringify(intacto));
  const desfeita = await desfazer(bia, { motivo: 'desistiu do resto' });
  ok('devolve em número o que foi desfeito e o que ficou', JSON.stringify(Object.entries(desfeita.data || {}).sort()) === JSON.stringify([
    ['consultas_marcadas', 0], ['debitos_cancelados', 1], ['tratamentos_cancelados', 1], ['tratamentos_mantidos', 1], ['valor_cancelado', 440], ['valor_pago', 0]]), ver(desfeita));
  const situacoes = await sql(`SELECT id, status FROM paciente_tratamentos WHERE id = ANY ($1::uuid[]) ORDER BY valor`, [tratamentos]);
  const [recusado] = await sql(`SELECT status, motivo_recusa FROM orcamentos WHERE id = $1`, [orcamento]);
  ok('o que começou continua na ficha, e o orçamento guarda o motivo', situacoes.map((t) => t.status).join() === 'cancelado,andamento' && recusado.status === 'recusado' && /desistiu do resto$/.test(recusado.motivo_recusa), JSON.stringify([situacoes, recusado]));
  const repetida = await desfazer(bia, { motivo: 'de novo' });
  ok('de novo', recusou(repetida, 400, 'P0001', 'orcamento_nao_aprovado', 'Este orçamento não está mais aprovado. Atualize a tela.'), ver(repetida));
} finally {
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [matriz.rede_id]);
  for (const id of [daqui, doCentro]) {
    await sql(`DELETE FROM paciente_debitos WHERE paciente_id = $1`, [id]);
    await sql(`DELETE FROM paciente_tratamentos WHERE paciente_id = $1`, [id]);
    await sql(`DELETE FROM orcamentos WHERE paciente_id = $1`, [id]);
    await sql(`DELETE FROM agendamentos WHERE paciente_id = $1`, [id]);
    await sql(`DELETE FROM pacientes WHERE id = $1`, [id]);
  }
}
fim();
