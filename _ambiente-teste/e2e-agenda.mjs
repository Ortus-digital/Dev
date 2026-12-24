// Agenda, Pacientes, Laboratório, Tarefas e Tratamentos: as leituras e gravações que as telas fazem, pela API do banco, como
// cada pessoa do seed. O que aparece na tela está em telas-agenda.mjs. Uso (ambiente no ar): node e2e-agenda.mjs
import { entrar, fim, ok, secao, sql } from './util.mjs';

const MARCA = 'e2e agenda';
const id = async (tabela, nome) => Number((await sql(`SELECT id FROM ${tabela} WHERE nome = $1`, [nome]))[0].id);
const gente = {
  ana: await entrar('ana.admin@maissorriso.test'), bia: await entrar('bia.recepcao@maissorriso.test'), fabi: await entrar('fabi.financeiro@maissorriso.test'),
  rui: await entrar('rui.restrito@maissorriso.test'), dani: await entrar('dani.dentista@bemestar.test'),
};
const clinica = await id('clinicas', 'Mais Sorriso');
const filial = await id('clinicas', 'Mais Sorriso Centro');
const outraRede = await id('clinicas', 'Clínica Bem Estar');
const [profAna, profBia] = [await id('profissionais', 'Ana Prado'), await id('profissionais', 'Bia Nunes')];
const daqui = (dias, hora) => { const d = new Date(Date.now() + dias * 86_400_000); d.setUTCHours(hora, 0, 0, 0); return d.toISOString(); };

async function limpar() {
  await sql('DELETE FROM lembretes_agenda WHERE agendamento_id IN (SELECT id FROM agendamentos WHERE procedimento LIKE $1)', [`${MARCA}%`]);
  await sql('DELETE FROM paciente_debitos WHERE descricao LIKE $1', [`${MARCA}%`]);
  await sql('DELETE FROM agendamentos WHERE procedimento LIKE $1', [`${MARCA}%`]);
  await sql('DELETE FROM kanban_cartoes WHERE paciente_nome LIKE $1', [`${MARCA}%`]);
  await sql('DELETE FROM kanban_colunas WHERE titulo LIKE $1', [`${MARCA}%`]);
  await sql('DELETE FROM tarefas WHERE titulo LIKE $1', [`${MARCA}%`]);
  await sql('DELETE FROM pacientes WHERE nome LIKE $1', [`${MARCA}%`]);
}
await limpar();
const paciente = (await sql('INSERT INTO pacientes (nome, telefone, clinica_id) VALUES ($1, $2, $3) RETURNING id', [`${MARCA} João Conceição`, '(11)9 7777-6655', clinica]))[0].id;
const deFora = (await sql('INSERT INTO pacientes (nome, clinica_id) VALUES ($1, $2) RETURNING id', [`${MARCA} de fora`, outraRede]))[0].id;
const consulta = (resto = {}) => ({ clinica_id: clinica, paciente_id: paciente, profissional_id: profAna, data_hora: daqui(60, 13), duracao_minutos: 30, procedimento: MARCA, status: 'agendado', valor: 100, desconto: 0, valor_final: 100, ...resto });
const marcar = (quem, resto) => quem.c.from('agendamentos').insert([consulta(resto)]).select('id');
const lida = async (n) => (await sql('SELECT status, valor_liquido::float8 AS valor_liquido, data_pagamento, estornado_por_nome, encaixe FROM agendamentos WHERE id = $1', [n]))[0];

try {
  secao('Quem marca e quem exclui');
  const daBia = await marcar(gente.bia);
  ok('recepção marca para a dentista', daBia.data?.length === 1, daBia.error?.message);
  const primeira = Number(daBia.data?.[0]?.id);
  ok('quem não tem módulo não marca', Boolean((await marcar(gente.rui, { data_hora: daqui(60, 15) })).error));
  ok('nem quem é de outra rede', Boolean((await marcar(gente.dani, { data_hora: daqui(60, 15) })).error));
  const daFabi = await marcar(gente.fabi, { data_hora: daqui(60, 16) });
  ok('quem tem a Ficha do paciente marca', daFabi.data?.length === 1, daFabi.error?.message);
  const semAgenda = await gente.fabi.c.from('agendamentos').delete().eq('id', daFabi.data?.[0]?.id).select('id');
  ok('mas sem a Agenda não exclui: volta sem linha, e a tela avisa', !semAgenda.error && semAgenda.data?.length === 0, JSON.stringify(semAgenda.error || semAgenda.data));
  const trocado = await marcar(gente.bia, { paciente_id: deFora, data_hora: daqui(60, 17) });
  ok('paciente de outra rede é recusado', Boolean(trocado.error), JSON.stringify(trocado.data));

  const naFilial = await marcar(gente.ana, { clinica_id: filial, data_hora: daqui(60, 18) });
  ok('paciente da matriz é marcado na filial, onde vai ser atendido', naFilial.data?.length === 1, naFilial.error?.message);

  secao('Horário ocupado');
  const cheio = await marcar(gente.ana);
  ok('o banco recusa e diz que é o horário', cheio.error?.hint === 'horario_ocupado', JSON.stringify(cheio.error));
  const encaixada = await marcar(gente.ana, { encaixe: true });
  ok('como encaixe entra', encaixada.data?.length === 1, encaixada.error?.message);
  const faltou = await gente.bia.c.from('agendamentos').update({ status: 'faltou' }).eq('id', primeira).eq('status', 'agendado').select('id');
  ok('mudar a situação com dois no horário não esbarra nele', faltou.data?.length === 1, faltou.error?.message);
  const livre = await marcar(gente.bia, { procedimento: `${MARCA} vaga`, encaixe: false, data_hora: daqui(61, 13) });
  ok('outro dia continua livre', livre.data?.length === 1, livre.error?.message);

  secao('Popup aberto antes de um recebimento');
  const aberta = Number(livre.data?.[0]?.id);
  await sql(`UPDATE agendamentos SET status = 'concluido', data_pagamento = now(), valor_bruto = 100, valor_liquido = 100 WHERE id = $1`, [aberta]);
  const atrasada = await gente.bia.c.from('agendamentos').update({ data_hora: daqui(61, 18), status: 'agendado' }).eq('id', aberta).eq('status', 'agendado').select('id');
  ok('a edição confere a situação e não acha linha', !atrasada.error && atrasada.data?.length === 0, JSON.stringify(atrasada));
  const semMarca = await gente.bia.c.from('agendamentos').update({ status: 'agendado', data_pagamento: null, valor_liquido: null }).eq('id', aberta).select('id');
  ok('e sem dizer que desfaz o recebimento o banco recusa', semMarca.error?.hint === 'consulta_ja_recebida', JSON.stringify(semMarca.error || semMarca.data));
  const depois = await lida(aberta);
  ok('o pagamento continua lá', depois.status === 'concluido' && depois.valor_liquido === 100 && depois.data_pagamento, JSON.stringify(depois));

  secao('Consulta com valor em Débitos');
  const [debito] = await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, agendamento_id, descricao, valor, status) VALUES ($1, $2, $3, $4, 40, 'pendente') RETURNING id`, [paciente, clinica, aberta, `${MARCA} restante`]);
  const desfazer = { status: 'agendado', data_pagamento: null, valor_liquido: null, estornado_em: new Date().toISOString(), estorno_motivo: 'Mudou para Agendado na Agenda' };
  const comDebito = await gente.bia.c.from('agendamentos').update(desfazer).eq('id', aberta).select('id');
  ok('não se reabre', comDebito.error?.hint === 'consulta_com_debito', JSON.stringify(comDebito.error || comDebito.data));
  await sql('DELETE FROM paciente_debitos WHERE id = $1', [debito.id]);
  const desfeita = await gente.bia.c.from('agendamentos').update(desfazer).eq('id', aberta).eq('status', 'concluido').select('id');
  ok('sem débito, reabre', desfeita.data?.length === 1, desfeita.error?.message);
  ok('e fica escrito quem desfez', (await lida(aberta)).estornado_por_nome === 'Bia Nunes', JSON.stringify(await lida(aberta)));

  secao('Lembretes');
  const marca = { clinica_id: clinica, agendamento_id: aberta, canal: 'whatsapp', enviado_em: new Date().toISOString() };
  const r1 = await gente.bia.c.from('lembretes_agenda').upsert(marca, { onConflict: 'agendamento_id,canal' });
  const r2 = await gente.ana.c.from('lembretes_agenda').upsert(marca, { onConflict: 'agendamento_id,canal' });
  ok('duas pessoas marcam o mesmo lembrete sem erro nem repetição', !r1.error && !r2.error && Number((await sql('SELECT count(*)::int AS n FROM lembretes_agenda WHERE agendamento_id = $1', [aberta]))[0].n) === 1, r1.error?.message || r2.error?.message);

  secao('Lista e busca de pacientes');
  const vista = (quem) => quem.c.from('v_pacientes_lista').select('id, nome, telefone_digitos', { count: 'exact' });
  const porNome = await vista(gente.bia).ilike('nome_busca', '%joao conceicao%');
  ok('acha sem acento', porNome.data?.length === 1 && porNome.data[0].id === paciente, porNome.error?.message || JSON.stringify(porNome.data));
  ok('acha pelos números do telefone, seja qual for a máscara', (await vista(gente.bia).ilike('telefone_digitos', '%77776655%')).data?.length === 1);
  ok('outra rede não vê', (await vista(gente.dani).ilike('nome_busca', '%joao conceicao%')).data?.length === 0);
  await sql(`INSERT INTO pacientes (nome, clinica_id) SELECT $1 || ' ' || lpad(n::text, 4, '0'), $2 FROM generate_series(1, 1100) n`, [`${MARCA} lote`, clinica]);
  const inteira = () => vista(gente.bia).eq('clinica_id', clinica).ilike('nome_busca', `%${MARCA} lote%`).order('nome_busca').order('id');
  const pagina = await inteira().range(1050, 1099);
  ok('mais de mil: o total é o de verdade e a última página chega', pagina.count === 1100 && pagina.data?.length === 50 && pagina.data[49].nome.endsWith('1100'), JSON.stringify([pagina.count, pagina.data?.length]));

  secao('Tarefas');
  const [tarefa] = await sql(`INSERT INTO tarefas (clinica_id, titulo, prioridade, status, responsavel_id) VALUES ($1, $2, 'media', 'concluido', $3) RETURNING id`, [clinica, `${MARCA} luvas`, profBia]);
  const atras = await gente.fabi.c.from('tarefas').update({ status: 'em_andamento' }).eq('id', tarefa.id).eq('status', 'a_fazer').select('id');
  ok('avançar com a lista atrasada não reabre a concluída', !atras.error && atras.data?.length === 0, JSON.stringify(atras));
  ok('quem não é responsável nem tem a Agenda não exclui', (await gente.fabi.c.from('tarefas').delete().eq('id', tarefa.id).select('id')).data?.length === 0);
  ok('o responsável exclui', (await gente.bia.c.from('tarefas').delete().eq('id', tarefa.id).select('id')).data?.length === 1);

  const [doTransferido] = await sql(`INSERT INTO tarefas (clinica_id, titulo, prioridade, status, paciente_id) VALUES ($1, $2, 'media', 'a_fazer', $3) RETURNING id`, [clinica, `${MARCA} ligar`, paciente]);
  await sql('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [paciente, filial]);
  ok('a tarefa de quem mudou de unidade continua editável', (await gente.bia.c.from('tarefas').update({ titulo: `${MARCA} ligar hoje` }).eq('id', doTransferido.id).select('id')).data?.length === 1);
  const daRede = await gente.bia.c.from('tarefas').insert([{ clinica_id: clinica, titulo: `${MARCA} da rede`, prioridade: 'media', status: 'a_fazer', paciente_id: paciente }]).select('id');
  ok('e a nova pode ser dele, na unidade de antes', daRede.data?.length === 1, daRede.error?.message);
  const daVizinha = await gente.bia.c.from('tarefas').insert([{ clinica_id: clinica, titulo: `${MARCA} de fora`, prioridade: 'media', status: 'a_fazer', paciente_id: deFora }]).select('id');
  ok('de paciente de outra rede, não', Boolean(daVizinha.error), JSON.stringify(daVizinha.data));
  await sql('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [paciente, clinica]);

  secao('Laboratório');
  const etapas = await sql('SELECT id FROM kanban_colunas WHERE clinica_id::text = $1 ORDER BY ordem, id', [String(clinica)]);
  const [pedido] = await sql(`INSERT INTO kanban_cartoes (coluna_id, clinica_id, paciente_nome, paciente_id, status) VALUES ($1, $2, $3, $4, 'espera') RETURNING id`, [etapas[2].id, String(clinica), `${MARCA} coroa`, paciente]);
  const mover = (quem, de, para) => quem.c.from('kanban_cartoes').update({ coluna_id: para }).eq('id', pedido.id).eq('coluna_id', de).eq('clinica_id', String(clinica)).select('id');
  ok('mover com o quadro atrasado não leva o pedido para trás', (await mover(gente.ana, etapas[0].id, etapas[1].id)).data?.length === 0);
  ok('na etapa certa, move', (await mover(gente.ana, etapas[2].id, etapas[3].id)).data?.length === 1);
  ok('sem o módulo Laboratório não move', (await mover(gente.bia, etapas[3].id, etapas[0].id)).data?.length === 0);
  await sql('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [paciente, filial]);
  const doOutro = await mover(gente.ana, etapas[3].id, etapas[1].id);
  ok('o pedido de quem mudou de unidade segue andando no quadro em que nasceu', doOutro.data?.length === 1, doOutro.error?.message);
  await sql('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [paciente, clinica]);
  // Etapa nova antes da entrega: a entrega anda um número. As duas gravações da tela, numa etapa só deste teste.
  const [entrega] = await sql(`INSERT INTO kanban_colunas (clinica_id, titulo, ordem, exige_provas) VALUES ($1, $2, 90, true) RETURNING id`, [String(clinica), `${MARCA} entrega`]);
  const andar = (quem) => quem.c.from('kanban_colunas').update({ ordem: 91 }).eq('clinica_id', String(clinica)).eq('titulo', `${MARCA} entrega`).select('id');
  ok('sem o módulo, a ordem das etapas não muda', (await andar(gente.bia)).data?.length === 0);
  ok('com o módulo, a entrega dá lugar à etapa nova', (await andar(gente.ana)).data?.length === 1 && !(await gente.ana.c.from('kanban_colunas').insert([{ titulo: `${MARCA} polir`, ordem: 90, clinica_id: String(clinica) }]).select('id').single()).error);
  ok('e as duas ficam na ordem', (await sql('SELECT titulo FROM kanban_colunas WHERE clinica_id = $1 AND titulo LIKE $2 ORDER BY ordem, id', [String(clinica), `${MARCA}%`])).map((c) => c.titulo).join() === `${MARCA} polir,${MARCA} entrega`, String(entrega.id));

  secao('Tratamentos');
  const [item] = await sql(`SELECT id, valor_sugerido::float8 AS valor FROM tratamentos_base WHERE clinica_id = $1 AND nome = 'Limpeza'`, [clinica]);
  const barrado = await gente.bia.c.from('tratamentos_base').update({ valor_sugerido: 1 }).eq('id', item.id).select('id');
  ok('sem Configurações o preço não muda, e a tela sabe', !barrado.error && barrado.data?.length === 0 && (await sql('SELECT valor_sugerido::float8 AS valor FROM tratamentos_base WHERE id = $1', [item.id]))[0].valor === item.valor);
} finally {
  await limpar();
}
fim();
