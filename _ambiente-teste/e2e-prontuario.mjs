// Prontuário pela API — ponta a ponta: gravar só o que mudou na ficha e ver como um registro estava antes.
// Os casos da mescla rodam na tela (testes/ficha.test.mjs) e na função do banco (scripts/testar-regras-banco.mjs).
import { api, entrar, fim, ok, secao, sql } from './util.mjs';

const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const rui = await entrar('rui.restrito@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const [clinica] = await sql(`SELECT id, rede_id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const [{ id: paciente }] = await sql(`INSERT INTO pacientes (nome, clinica_id, ficha_medica) VALUES ('E2E Prontuário', $1, '{"texto_livre":"plano","odontograma":{"16":{"cond":"normal","faces":{"O":"carie"}}}}') RETURNING id`, [clinica.id]);
const mesclar = (quem, alteracoes, id = paciente) => quem.c.post(`/prontuario/ficha/${id}`, { alteracoes });
const noBanco = async () => (await sql(`SELECT ficha_medica, updated_at FROM pacientes WHERE id = $1`, [paciente]))[0];
const ver = (r) => JSON.stringify(r.error || r.data);

try {
  secao('Ficha: só o que mudou');
  const dente = { cond: 'coroa', faces: {} };
  const r1 = await mesclar(bia, [{ caminho: ['odontograma', '26'], valor: dente, esperado: null }, { caminho: ['condicoes'], incluir: ['Diabetes'] }]);
  ok('grava o dente e a condição, e devolve a ficha inteira', JSON.stringify(r1.data?.ficha?.odontograma?.['26']) === JSON.stringify(dente) && r1.data.ficha.odontograma['16'].faces.O === 'carie' && r1.data.ficha.texto_livre === 'plano' && r1.data.ficha.condicoes.join() === 'Diabetes' && r1.data.conflitos.length === 0, ver(r1));
  const lida = (await bia.c.from('pacientes').select('updated_at').eq('id', paciente).single()).data;
  ok('com o mesmo carimbo de quem lê a ficha', r1.data?.updated_at === lida.updated_at, JSON.stringify([r1.data?.updated_at, lida.updated_at]));
  const juntas = await Promise.all([
    mesclar(ana, [{ caminho: ['odontograma', '36'], valor: dente, esperado: null }]),
    mesclar(bia, [{ caminho: ['odontograma', '46'], valor: dente, esperado: null }]),
    mesclar(ana, [{ caminho: ['medicamentos'], incluir: ['AAS'] }]),
  ]);
  const depois = (await noBanco()).ficha_medica;
  ok('três gravações ao mesmo tempo entram todas', juntas.every((r) => !r.error) && Object.keys(depois.odontograma).sort().join() === '16,26,36,46' && depois.medicamentos.join() === 'AAS', JSON.stringify(depois));
  const disputado = await mesclar(ana, [{ caminho: ['texto_livre'], valor: 'outro plano', esperado: 'o que eu via antes' }]);
  ok('o que outra pessoa mudou não é escrito por cima: volta como conflito', JSON.stringify(disputado.data?.conflitos) === JSON.stringify([{ atual: 'plano', caminho: ['texto_livre'] }]) && (await noBanco()).ficha_medica.texto_livre === 'plano', ver(disputado));

  secao('Ficha: quem pode');
  const antes = await noBanco();
  for (const [caso, quem] of [['outra clínica', dani], ['quem não tem o módulo da ficha', rui]]) {
    const r = await mesclar(quem, [{ caminho: ['texto_livre'], valor: 'x' }]);
    ok(`${caso} não grava, e a frase chega com a dica`, r.error?.status === 400 && r.error.code === 'P0001' && r.error.hint === 'ficha_sem_acesso' && r.error.message === 'Paciente não encontrado, ou você não pode alterar esta ficha.', ver(r));
  }
  for (const [caso, alteracoes] of [['nenhuma alteração', []], ['o que não é uma lista', { caminho: ['texto_livre'] }], ['nada', undefined], ['parte que não existe', [{ caminho: ['senha'], valor: 'x' }]]]) {
    const r = await mesclar(ana, alteracoes);
    ok(`${caso}: recusa`, r.error?.status === 400 && r.error.code === '22023' && r.error.message === 'Alteração da ficha inválida.', ver(r));
  }
  await sql(`UPDATE redes SET ativa = false WHERE id = $1`, [clinica.rede_id]);
  const suspensa = await mesclar(ana, [{ caminho: ['texto_livre'], valor: 'x' }]);
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [clinica.rede_id]);
  ok('em modo de consulta: 402, e a frase da assinatura', suspensa.error?.status === 402 && suspensa.error.code === 'PT402' && /^Assinatura suspensa/.test(suspensa.error.message), ver(suspensa));
  ok('sem login, 401', (await api(null, `/api/prontuario/ficha/${paciente}`, { metodo: 'POST', corpo: { alteracoes: [] } })).status === 401);
  ok('depois das recusas a ficha é a mesma', JSON.stringify(await noBanco()) === JSON.stringify(antes));

  secao('Como estava antes');
  const versoes = (quem, tabela, id) => api(quem, `/api/prontuario/versoes/${tabela}/${id}`);
  const criada = await ana.c.from('paciente_anamneses').insert({ paciente_id: paciente, legacy_id: 'e2e-v', modelo_nome: 'Geral', data: '2026-12-01', preenchido_por: 'profissional', respostas: { q1: 'primeira' } }).select('id').single();
  const id = criada.data.id;
  for (const q1 of ['segunda', 'terceira']) await ana.c.from('paciente_anamneses').update({ respostas: { q1 } }).eq('id', id);
  await ana.c.from('paciente_anamneses').update({ cancelado_em: new Date().toISOString(), cancelado_motivo: 'errada' }).eq('id', id);
  const lista = await versoes(ana, 'paciente_anamneses', id);
  ok('da mais nova para a mais antiga, com o motivo, o conteúdo e quem mudou', lista.status === 200 && lista.dados.map((v) => `${v.motivo}:${v.versao.respostas.q1}`).join() === 'cancelamento:terceira,edicao:segunda,edicao:primeira' && lista.dados.every((v) => v.autor_nome === 'Ana Prado' && v.id && Date.parse(v.criado_em)), JSON.stringify(lista.dados));
  ok('só as colunas que a tela mostra', Object.keys(lista.dados[0]).sort().join() === 'autor_nome,criado_em,id,motivo,versao', JSON.stringify(lista.dados[0]));
  ok('a recepção, que tem o módulo da ficha, também vê', (await versoes(bia, 'paciente_anamneses', id)).dados.length === 3);
  ok('quem não tem o módulo e outra clínica não veem nada', (await versoes(rui, 'paciente_anamneses', id)).dados.length === 0 && (await versoes(dani, 'paciente_anamneses', id)).dados.length === 0);
  ok('sem login, 401', (await versoes(null, 'paciente_anamneses', id)).status === 401);
} finally {
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [clinica.rede_id]);
  await sql(`DELETE FROM pacientes WHERE id = $1`, [paciente]);
}
fim();
