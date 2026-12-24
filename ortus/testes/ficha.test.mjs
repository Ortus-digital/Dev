// Regras da ficha do paciente: mescla, gravação, alergias, cadastro e documento emitido.
// Rodar: node --import ./testes/gancho.mjs --test testes/ficha.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'chave-de-teste';

const { aplicarAlteracoes, diferencas, igual, juntarTextos } = await import('@/lib/fichaMescla');
const { criarGravador, retomar } = await import('@/app/pacientes/[id]/gravadorFicha');
const { fraseDoArquivo } = await import('@/app/pacientes/[id]/fraseDoArquivo');
const { profissionalSugerido } = await import('@/app/pacientes/[id]/equipeDaFicha');
const { nuvemTrouxeTudo } = await import('@/app/pacientes/[id]/useFichaClinica');
const { acompanharGravacao, gravacoesDoPaciente } = await import('@/lib/rascunhos');
const { alergiasNegadas, alertasDoPaciente, condicoesDaFicha, medicamentosDaFicha, mencoesDeAlergia, textoDeAlergia } = await import('@/lib/alertasClinicos');
const { mudancasDoCadastro } = await import('@/lib/cadastroPaciente');
const { maisNovoPrimeiro } = await import('@/lib/db/types');
const { atualizarAnamnese } = await import('@/lib/db/anamneses');
const { criarEvolucao } = await import('@/lib/db/evolucoes');
const { acharSemResposta, incluirSemDobrar } = await import('@/lib/db/inclusao');
const { MudouEmOutraTela } = await import('@/lib/db/cancelamento');
const { camposSemValor, impressaoDoEmitido } = await import('@/lib/documentoEmitido');
const { logoDaClinica, montarCabecalho } = await import('@/lib/cabecalhoClinica');
const { buildPrintDocument } = await import('@/lib/printDocument');
const { caminhoDaMiniatura, rowToDocumentoUI } = await import('@/lib/db/documentos');
const { regraDoCaminho } = await import('@/lib/caminhosArquivo');
const { contasDaUnidade, levarContasEmAberto, totalDosTratamentos } = await import('@/lib/fichaPaciente');
const { imagemParaGuardar } = await import('@/app/pacientes/[id]/imagemDoDocumento');
const { aplicarTratamentoNoSnapshot, listarMarcacoesOdontograma, procedimentoFaz, sugestaoUnica } = await import('@/lib/odontogram/marcacoes');
const { useOdontogramStore } = await import('@/store/useOdontogramStore');

// ---------------------------------------------------------------- mescla
// Os mesmos casos rodam na função do banco (scripts/testar-regras-banco.mjs): mudou aqui, muda lá.
const casos = JSON.parse(fs.readFileSync(new URL('./ficha-mescla-casos.json', import.meta.url), 'utf8'));
for (const c of casos) {
  test(`mescla: ${c.nome}`, () => {
    const antes = structuredClone(c.ficha);
    const r = aplicarAlteracoes(c.ficha, c.alteracoes);
    assert.ok(igual(r.ficha, c.resultado), JSON.stringify(r.ficha));
    assert.deepEqual(r.conflitos, c.conflitos);
    assert.deepEqual(c.ficha, antes, 'não mexe no objeto recebido');
  });
}
test('mescla: aplicar as diferenças leva da base à tela, e não sobra diferença', () => {
  const base = { odontograma: { 16: { cond: 'normal', faces: { O: 'carie' }, nota: 'antiga' } }, texto_livre: 'a', condicoes: ['Diabetes'], medicamentos: 'AAS; Losartana', marcacoes_hof: [{ id: 'a', x: 1 }], outra: 1 };
  const tela = { odontograma: { 16: { cond: 'normal', faces: { O: 'tratado' } }, 21: { cond: 'coroa', faces: {} } }, texto_livre: 'b', condicoes: ['Fumante'], medicamentos: ['AAS'], marcacoes_hof: [{ id: 'b', x: 2 }] };
  const antigas = { medicamentos: ['AAS', 'Losartana'] };
  const r = aplicarAlteracoes(base, diferencas(base, tela, antigas));
  assert.equal(r.conflitos.length, 0);
  assert.equal(r.ficha.odontograma[16].nota, 'antiga', 'o que a tela não conhece no dente fica');
  assert.equal(r.ficha.outra, 1);
  assert.deepEqual(diferencas(r.ficha, tela, antigas), []);
});
test('mescla: dente sem marcação é igual a dente ausente', () => {
  assert.deepEqual(diferencas({ odontograma: { 16: { cond: 'normal', faces: {} } } }, { odontograma: {} }), []);
});
test('mescla: dois textos no mesmo campo, nada se perde', () => {
  assert.equal(juntarTextos('dor', 'dor no 16', 'dor'), 'dor no 16');
  assert.equal(juntarTextos('dor', 'dor', 'dor no 26'), 'dor no 26');
  assert.equal(juntarTextos('', 'dela', 'meu'), 'dela\nmeu');
  assert.equal(juntarTextos('a b', 'a c', 'x b'), 'a c\n\nx b');
});

// ---------------------------------------------------------------- cadastro
test('cadastro: só o que mudou, e campo limpo vira nulo', () => {
  const linha = { nome: 'Marina', telefone: '1', clinica_id: 1, plano_id: null, data_nascimento: '1990-05-10', ficha_medica: { a: 1 }, foto_url: 'x', updated_at: 'v' };
  assert.deepEqual(mudancasDoCadastro(linha, { ...linha, telefone: '2', data_nascimento: '', ficha_medica: { a: 2 }, foto_url: 'y', updated_at: 'w' }), { telefone: '2', data_nascimento: null });
  assert.deepEqual(mudancasDoCadastro(linha, { ...linha, clinica_id: '1', plano_id: '', email: undefined }), {});
  assert.deepEqual(mudancasDoCadastro(linha, { ...linha, clinica_id: '2' }), { clinica_id: 2 });
});
test('listas: mais novo primeiro, sem data no fim', () => {
  const lista = [{ id: 1, data: null, criado_em: '2' }, { id: 2, data: '2026-12-01', criado_em: '1' }, { id: 3, data: '2026-12-01', criado_em: '9' }, { id: 4, data: '2026-12-17', criado_em: '0' }];
  assert.deepEqual(maisNovoPrimeiro(lista).map((x) => x.id), [4, 3, 2, 1]);
});

// ---------------------------------------------------------------- gravação automática
const vazar = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
function montar(inicial, extra = {}) {
  const banco = { ficha: structuredClone(inicial), gravacoes: [], falhar: 0, demora: 0 };
  const tela = { odontograma: {}, texto_livre: '', anamnese: '', condicoes: [], medicamentos: [], marcacoes_hof: [], hof_fotos: [], ...structuredClone(inicial) };
  const eventos = []; const conflitos = [];
  const g = criarGravador({
    base: structuredClone(inicial),
    lerTela: () => structuredClone(tela),
    lerAntigas: () => ({}),
    gravar: async (alt) => {
      if (banco.demora) await new Promise((r) => setTimeout(r, banco.demora));
      if (banco.falhar > 0) { banco.falhar -= 1; throw Object.assign(new Error('Failed to fetch'), {}); }
      const r = aplicarAlteracoes(banco.ficha, alt);
      banco.ficha = structuredClone(r.ficha); banco.gravacoes.push(alt);
      return { ficha: structuredClone(r.ficha), conflitos: r.conflitos };
    },
    mostrar: (f) => { for (const k of Object.keys(tela)) if (f[k] !== undefined) tela[k] = structuredClone(f[k]); },
    aoMudarSituacao: (s) => eventos.push(s),
    aoConflitar: (c) => conflitos.push(...c),
    valeRepetir: () => true,
    ...extra,
  });
  return { g, banco, tela, eventos, conflitos };
}
const T16 = { cond: 'normal', faces: { V: 'carie' } };
const T26 = { cond: 'coroa', faces: {} };

test('abrir sem mexer não grava nada, nem ao sair', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 }, texto_livre: 'plano' });
  t.mock.timers.tick(60000); await vazar();
  assert.deepEqual(await m.g.encerrar(), []);
  assert.equal(m.banco.gravacoes.length, 0);
});

test('grava só o dente que mudou, depois da pausa', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 }, texto_livre: 'plano' });
  m.tela.odontograma['26'] = T26; m.g.mudou();
  t.mock.timers.tick(799); await vazar(); assert.equal(m.banco.gravacoes.length, 0);
  t.mock.timers.tick(1); await vazar();
  assert.deepEqual(m.banco.gravacoes, [[{ caminho: ['odontograma', '26'], valor: T26, esperado: null }]]);
  assert.equal(m.eventos.at(-1), 'salvo');
});

test('o que outra pessoa gravou no meio não se perde e aparece na tela', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 }, condicoes: ['Diabetes'] });
  m.banco.ficha.odontograma['36'] = T26; m.banco.ficha.condicoes = ['Diabetes', 'Alergia Antibiótico'];
  m.tela.odontograma['26'] = T26; m.g.mudou(); t.mock.timers.tick(800); await vazar();
  assert.deepEqual(Object.keys(m.banco.ficha.odontograma).sort(), ['16', '26', '36']);
  assert.deepEqual(m.tela.condicoes, ['Diabetes', 'Alergia Antibiótico']);
  assert.deepEqual(m.tela.odontograma['36'], T26);
});

test('mesmo dente mudado pelas duas: fica o que já estava gravado e a tela avisa', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 } });
  m.banco.ficha.odontograma['16'] = { cond: 'extracao', faces: {} };
  m.tela.odontograma['16'] = T26; m.g.mudou(); t.mock.timers.tick(800); await vazar();
  assert.equal(m.banco.ficha.odontograma['16'].cond, 'extracao');
  assert.equal(m.tela.odontograma['16'].cond, 'extracao');
  assert.equal(m.conflitos.length, 1);
});

test('mesmo texto escrito pelas duas: os dois ficam', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ anamnese: 'Dor no 16.' });
  m.banco.ficha.anamnese = 'Dor no 16. Retorno em 7 dias.';
  m.tela.anamnese = 'Dor no 16. Usa AAS.'; m.g.mudou();
  t.mock.timers.tick(800); await vazar(); t.mock.timers.tick(800); await vazar();
  assert.equal(m.tela.anamnese, 'Dor no 16. Retorno em 7 dias. Usa AAS.');
  assert.equal(m.banco.ficha.anamnese, m.tela.anamnese);
});

test('sair antes da pausa grava a última marcação', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({});
  m.tela.odontograma['26'] = T26; m.g.mudou();
  const fim = m.g.encerrar(); m.tela.odontograma = {}; // a tela limpa o odontograma logo depois
  assert.deepEqual(await fim, []);
  assert.deepEqual(m.banco.ficha.odontograma, { 26: T26 });
});

test('mexer enquanto a gravação vai: a mudança nova também sobe', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({}); m.banco.demora = 300;
  m.tela.odontograma['26'] = T26; m.g.mudou(); t.mock.timers.tick(800); await vazar();
  m.tela.odontograma['16'] = T16; m.g.mudou();
  t.mock.timers.tick(300); await vazar();
  assert.deepEqual(Object.keys(m.tela.odontograma).sort(), ['16', '26']);
  t.mock.timers.tick(800); await vazar(); t.mock.timers.tick(300); await vazar();
  assert.deepEqual(Object.keys(m.banco.ficha.odontograma).sort(), ['16', '26']);
  assert.equal(m.eventos.at(-1), 'salvo');
});

test('falha avisa e tenta de novo sozinha', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({}); m.banco.falhar = 2;
  m.tela.texto_livre = 'plano'; m.g.mudou(); t.mock.timers.tick(800); await vazar();
  assert.equal(m.eventos.at(-1), 'falhou'); assert.equal(m.g.temPendencia(), true);
  t.mock.timers.tick(2000); await vazar(); assert.equal(m.eventos.at(-1), 'falhou');
  t.mock.timers.tick(5000); await vazar(); assert.equal(m.eventos.at(-1), 'salvo');
  assert.equal(m.banco.ficha.texto_livre, 'plano');
});

test('sair sem conseguir gravar devolve o que ficou de fora', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({}); m.banco.falhar = 99;
  m.tela.texto_livre = 'plano'; m.g.mudou();
  let sobra = null; m.g.encerrar().then((r) => { sobra = r; });
  for (const ms of [0, 1500, 4000, 8000]) { t.mock.timers.tick(ms); await vazar(); }
  const falta = { caminho: ['texto_livre'], valor: 'plano', esperado: null };
  assert.deepEqual(sobra, [{ ...falta, enviados: [falta] }], 'com o que foi mandado e ficou sem resposta');
});

/** Como `montar`, com a internet caindo depois de o banco gravar: `perder` respostas não voltam. */
function montarPerdendo(inicial, extra = {}) {
  const m = montar(inicial, extra); m.banco.perder = 0;
  const gravar = async (alt) => {
    const r = aplicarAlteracoes(m.banco.ficha, alt); m.banco.ficha = structuredClone(r.ficha); m.banco.gravacoes.push(alt);
    if (m.banco.perder > 0) { m.banco.perder -= 1; throw new TypeError('Failed to fetch'); }
    return { ficha: structuredClone(r.ficha), conflitos: r.conflitos };
  };
  return Object.assign(m, montar(inicial, { gravar, ...extra }), { banco: m.banco });
}
const passar = async (t, ...tempos) => { for (const ms of tempos) { t.mock.timers.tick(ms); await vazar(); } };

test('resposta perdida: a pessoa continua escrevendo e marcando, e não briga com ela mesma', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montarPerdendo({}); m.banco.perder = 1;
  m.tela.anamnese = 'Paciente relata dor'; m.tela.odontograma['16'] = { cond: 'normal', faces: { O: 'carie' } }; m.g.mudou();
  await passar(t, 800); assert.equal(m.banco.ficha.anamnese, 'Paciente relata dor'); assert.equal(m.eventos.at(-1), 'falhou');
  m.tela.anamnese = 'Paciente relata dor no 16 ao mastigar'; m.tela.odontograma['16'] = { cond: 'normal', faces: { O: 'carie', M: 'carie' } }; m.g.mudou();
  await passar(t, 800, 800, 800);
  assert.equal(m.banco.ficha.anamnese, 'Paciente relata dor no 16 ao mastigar');
  assert.deepEqual(m.banco.ficha.odontograma['16'].faces, { O: 'carie', M: 'carie' });
  assert.deepEqual(m.conflitos, [], 'sem aviso de outra pessoa');
  assert.equal(m.eventos.at(-1), 'salvo');
});

test('resposta perdida e a pessoa desfaz: o que entrou no banco sai de lá também', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montarPerdendo({ condicoes: ['Diabetes'] }); m.banco.perder = 1;
  m.tela.odontograma['26'] = T26; m.tela.condicoes = ['Diabetes', 'Fumante']; m.tela.anamnese = 'x'; m.g.mudou(); await passar(t, 800);
  assert.deepEqual(m.banco.ficha.odontograma, { 26: T26 });
  delete m.tela.odontograma['26']; m.tela.condicoes = ['Diabetes']; m.tela.anamnese = ''; m.g.mudou(); await passar(t, 800, 800, 800);
  assert.deepEqual(m.banco.ficha.odontograma, {}); assert.deepEqual(m.banco.ficha.condicoes, ['Diabetes']); assert.equal(m.banco.ficha.anamnese, '');
  assert.deepEqual(m.conflitos, []);
});

test('resposta perdida e outra pessoa escreve em cima: os dois textos ficam, sem o começo repetido', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montarPerdendo({}); m.banco.perder = 1;
  m.tela.anamnese = 'Dor no 16.'; m.g.mudou(); await passar(t, 800);
  m.banco.ficha.anamnese = 'Dor no 16. Retorno em 7 dias.';
  m.tela.anamnese = 'Dor no 16. Usa AAS.'; m.g.mudou(); await passar(t, 800, 800, 800);
  assert.equal(m.banco.ficha.anamnese, 'Dor no 16. Retorno em 7 dias. Usa AAS.'); assert.equal(m.conflitos.length, 1);
});

test('resposta perdida, saída e volta à ficha: vale o que a pessoa deixou por último', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montarPerdendo({}); m.banco.perder = 1;
  m.tela.anamnese = 'Dor'; m.g.mudou(); await passar(t, 800);
  m.tela.anamnese = 'Dor no 16'; m.g.mudou();
  const herdadas = m.g.entregar();
  const volta = retomar(structuredClone(m.banco.ficha), herdadas);
  assert.equal(volta.ficha.anamnese, 'Dor no 16'); assert.deepEqual(volta.conflitos, []);
});

test('recusa do banco (com código) não conta como mandada: outra pessoa continua sendo outra pessoa', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let recusar = true; const m = montar({}); const g = montar({}, { gravar: async (alt) => {
    if (recusar) { recusar = false; throw Object.assign(new Error('deadlock'), { code: '40P01' }); }
    const r = aplicarAlteracoes(m.banco.ficha, alt); m.banco.ficha = structuredClone(r.ficha); return { ficha: structuredClone(r.ficha), conflitos: r.conflitos };
  } });
  g.tela.odontograma['16'] = T26; g.g.mudou(); await passar(t, 800);
  m.banco.ficha.odontograma = { 16: T26 }; g.tela.odontograma['16'] = T16; g.g.mudou(); await passar(t, 800, 800);
  assert.deepEqual(g.conflitos.map((c) => c.caminho), [['odontograma', '16']], 'o mesmo valor, marcado por outra pessoa, ainda é conflito');
});

test('quem não para de mexer é gravado a cada 5 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({});
  for (let i = 0; i < 24; i += 1) { m.tela.texto_livre += 'a'; m.g.mudou(); t.mock.timers.tick(500); await vazar(); }
  assert.ok(m.banco.gravacoes.length >= 2);
});

test('ficha lida de novo entra na tela sem derrubar o que não subiu', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 } });
  m.tela.texto_livre = 'meu'; m.g.mudou();
  m.banco.ficha.odontograma['36'] = T26;
  await m.g.conferir(async () => structuredClone(m.banco.ficha));
  assert.deepEqual(Object.keys(m.tela.odontograma).sort(), ['16', '36']);
  assert.equal(m.tela.texto_livre, 'meu');
  t.mock.timers.tick(800); await vazar();
  assert.equal(m.banco.ficha.texto_livre, 'meu');
  assert.deepEqual(Object.keys(m.banco.ficha.odontograma).sort(), ['16', '36']);
});

test('leitura pedida antes de uma gravação não tira da tela o que acabou de ser salvo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 } });
  let chegar; const leitura = m.g.conferir(() => new Promise((r) => { chegar = () => r({ odontograma: { 16: T16 } }); }));
  m.tela.odontograma['26'] = T26; m.g.mudou(); t.mock.timers.tick(800); await vazar();
  chegar(); await leitura;
  assert.deepEqual(Object.keys(m.tela.odontograma).sort(), ['16', '26']);
});

test('leitura que volta com uma gravação no caminho diz que não entrou: quem confere alergia lê de novo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ condicoes: [] }); m.banco.falhar = 2;
  m.tela.texto_livre = 'plano'; m.g.mudou(); assert.equal(await m.g.descarregar(), false, 'a internet caiu: tenta de novo em 2 s');
  m.banco.ficha.condicoes = ['Alergia a dipirona']; m.banco.demora = 1000;
  let chegar; const leitura = m.g.conferir(() => new Promise((r) => { const f = structuredClone(m.banco.ficha); chegar = () => r(f); }));
  t.mock.timers.tick(2000); await vazar(); chegar();
  assert.equal(await leitura, false); assert.deepEqual(m.tela.condicoes, []);
  t.mock.timers.tick(1000); await vazar(); assert.equal(m.eventos.at(-1), 'falhou');
  assert.equal(await m.g.conferir(async () => structuredClone(m.banco.ficha)), true);
  assert.deepEqual(m.tela.condicoes, ['Alergia a dipirona']); assert.equal(m.tela.texto_livre, 'plano');
});

test('duas pessoas no mesmo ponto do HOF: a dose corrigida não volta, o excluído não ressuscita, e a pessoa é avisada', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ponto = (id, resto) => ({ id, x: 45.30612244897959, texto: id, tipo: 'toxina', dosagem: '6', produto: '', ...resto });
  const m = montar({ marcacoes_hof: [ponto('a'), ponto('b'), ponto('c')] });
  m.banco.ficha.marcacoes_hof = [ponto('a', { dosagem: '12' }), ponto('c')];
  m.tela.marcacoes_hof = [ponto('a', { produto: 'Botox' }), ponto('b', { dosagem: '4' }), ponto('c', { dosagem: '8' }), ponto('novo')]; m.g.mudou();
  t.mock.timers.tick(800); await vazar();
  assert.deepEqual(m.banco.ficha.marcacoes_hof, [ponto('a', { dosagem: '12' }), ponto('c', { dosagem: '8' }), ponto('novo')]);
  assert.deepEqual(m.tela.marcacoes_hof, m.banco.ficha.marcacoes_hof); assert.deepEqual(m.conflitos.map((c) => c.caminho[1].id), ['a', 'b']);
  // Sozinha, com a resposta perdida no meio, a pessoa não disputa com ela mesma.
  const so = montarPerdendo({ marcacoes_hof: [ponto('a')] }); so.banco.perder = 1;
  so.tela.marcacoes_hof = [ponto('a', { dosagem: '12' }), ponto('novo')]; so.g.mudou(); await passar(t, 800);
  so.tela.marcacoes_hof = [ponto('a', { dosagem: '15' }), ponto('novo', { dosagem: '3' })]; so.g.mudou(); await passar(t, 800, 800, 800);
  assert.deepEqual(so.banco.ficha.marcacoes_hof, so.tela.marcacoes_hof); assert.equal(so.banco.ficha.marcacoes_hof[0].dosagem, '15'); assert.deepEqual(so.conflitos, []);
  so.tela.marcacoes_hof = []; so.g.mudou(); await passar(t, 800); assert.deepEqual(so.banco.ficha.marcacoes_hof, []);
});

test('mexer enquanto a gravação vai não desfaz o que outra pessoa gravou nesse meio tempo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 } }); m.banco.demora = 300;
  m.tela.texto_livre = 'plano'; m.g.mudou(); t.mock.timers.tick(800); await vazar();
  m.banco.ficha.odontograma['16'] = { cond: 'extracao', faces: {} };
  m.tela.odontograma['26'] = T26; m.g.mudou(); t.mock.timers.tick(300); await vazar();
  assert.equal(m.tela.odontograma['16'].cond, 'extracao');
  t.mock.timers.tick(800); await vazar(); t.mock.timers.tick(300); await vazar();
  assert.equal(m.banco.ficha.odontograma['16'].cond, 'extracao');
  assert.deepEqual(m.banco.ficha.odontograma['26'], T26);
});

test('mexer no mesmo dente enquanto a gravação vai: vale o que a outra pessoa gravou, com aviso', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ odontograma: { 16: T16 } }); m.banco.demora = 300;
  m.tela.texto_livre = 'plano'; m.g.mudou(); t.mock.timers.tick(800); await vazar();
  m.banco.ficha.odontograma['16'] = { cond: 'extracao', faces: {} };
  m.tela.odontograma['16'] = T26; m.g.mudou();
  for (const ms of [300, 800, 300]) { t.mock.timers.tick(ms); await vazar(); }
  assert.equal(m.banco.ficha.odontograma['16'].cond, 'extracao');
  assert.equal(m.tela.odontograma['16'].cond, 'extracao');
  assert.deepEqual(m.conflitos.map((c) => c.caminho), [['odontograma', '16']]);
});

test('gravar pedido por dois ao mesmo tempo: os dois só voltam com tudo no banco', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({}); m.banco.demora = 300;
  m.tela.texto_livre = 'a'; m.g.mudou(); void m.g.descarregar();
  m.tela.texto_livre = 'ab'; m.g.mudou();
  const voltas = [];
  for (let i = 0; i < 2; i += 1) m.g.descarregar().then((ok) => voltas.push([ok, m.banco.ficha.texto_livre]));
  t.mock.timers.tick(300); await vazar(); assert.deepEqual(voltas, []);
  t.mock.timers.tick(300); await vazar(); assert.deepEqual(voltas, [[true, 'ab'], [true, 'ab']]);
});

test('sair com o mesmo texto mudado por outra pessoa: os dois ficam, e a pessoa é avisada', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({ anamnese: 'Dor no 16.', odontograma: { 16: T16 } });
  m.banco.ficha.anamnese = 'Dor no 16. Retorno em 7 dias.'; m.banco.ficha.odontograma['36'] = T26;
  m.tela.anamnese = 'Dor no 16. Usa AAS.'; m.g.mudou();
  const fim = m.g.encerrar(); m.tela.odontograma = {};
  assert.deepEqual(await fim, []);
  assert.equal(m.banco.ficha.anamnese, 'Dor no 16. Retorno em 7 dias. Usa AAS.');
  assert.deepEqual(Object.keys(m.banco.ficha.odontograma).sort(), ['16', '36'], 'o dente que a outra pessoa marcou fica');
  assert.equal(m.conflitos.length, 1);
});

test('condições no formato antigo e duas pessoas: fica a alergia que cada uma pôs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const antiga = { Diabetes: true };
  const m = montar(antiga, { lerAntigas: (f) => ({ condicoes: condicoesDaFicha(f), medicamentos: medicamentosDaFicha(f) }) });
  m.banco.ficha.condicoes = ['Diabetes', 'Alergia a látex'];
  m.tela.condicoes = ['Diabetes', 'Alergia a dipirona']; m.g.mudou();
  for (let i = 0; i < 2; i += 1) { t.mock.timers.tick(800); await vazar(); }
  assert.deepEqual(m.banco.ficha.condicoes, ['Diabetes', 'Alergia a látex', 'Alergia a dipirona']);
  assert.deepEqual(m.tela.condicoes, m.banco.ficha.condicoes);
  assert.equal(m.conflitos.length, 1);
  const sobra = retomar({ condicoes: ['Alergia a látex'] }, [{ caminho: ['condicoes'], valor: ['Alergia a dipirona'], esperado: null }]);
  assert.deepEqual(sobra.ficha.condicoes, ['Alergia a látex', 'Alergia a dipirona']);
});

test('sair com recusa que repetir não resolve volta na hora, com o motivo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const m = montar({}, { valeRepetir: () => false, gravar: async () => { throw Object.assign(new Error('Você não pode alterar esta ficha.'), { code: '42501' }); } });
  m.tela.texto_livre = 'plano'; m.g.mudou();
  assert.equal((await m.g.encerrar()).length, 1);
  assert.equal(m.g.erro().code, '42501');
});

test('o que não subiu na saída volta sobre a ficha de agora', () => {
  const pendentes = [
    { caminho: ['anamnese'], valor: 'Dor no 16. Usa AAS.', esperado: 'Dor no 16.' },
    { caminho: ['odontograma', '16'], valor: T26, esperado: T16 },
    { caminho: ['odontograma', '26'], valor: T26, esperado: null },
  ];
  const agora = { anamnese: 'Dor no 16. Retorno em 7 dias.', odontograma: { 16: { cond: 'extracao', faces: {} } } };
  const r = retomar(agora, pendentes);
  assert.equal(r.ficha.anamnese, 'Dor no 16. Retorno em 7 dias. Usa AAS.');
  assert.equal(r.ficha.odontograma['16'].cond, 'extracao', 'dente disputado fica como está no banco');
  assert.deepEqual(r.ficha.odontograma['26'], T26);
  assert.deepEqual(r.conflitos.map((c) => c.caminho), [['anamnese'], ['odontograma', '16']]);
  assert.deepEqual(retomar(agora, []), { ficha: agora, conflitos: [] });
});

// ---------------------------------------------------------------- registros do prontuário
/** Tabela de mentira no lugar da rede. `perder` = grava e a resposta não chega. */
function rede(t) {
  const banco = { linhas: [], perder: 0 };
  t.mock.method(globalThis, 'fetch', async (alvo, opcoes = {}) => {
    const url = new URL(String(alvo?.url || alvo), 'http://127.0.0.1:1');
    if (!url.pathname.startsWith('/rest/')) throw new TypeError('Failed to fetch');
    const filtros = [...url.searchParams].filter(([, v]) => v.startsWith('eq.')).map(([k, v]) => [k, v.slice(3)]);
    const achadas = () => banco.linhas.filter((l) => filtros.every(([k, v]) => String(l[k]) === v));
    const responder = (corpo, status = 200) => {
      if (banco.perder > 0 && opcoes.method !== 'GET') { banco.perder -= 1; throw new TypeError('Failed to fetch'); }
      return new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
    };
    if (opcoes.method === 'POST') {
      const linha = JSON.parse(opcoes.body);
      if (linha.id == null) Object.assign(linha, { id: banco.linhas.length + 1, created_at: new Date().toISOString() }); // o número é do banco
      if (banco.linhas.some((l) => l.id === linha.id)) return responder({ code: '23505', message: 'duplicate key value violates unique constraint' }, 409);
      banco.linhas.push(linha);
      return responder(linha);
    }
    if (opcoes.method === 'PATCH') {
      const mudou = banco.barrar ? [] : achadas();
      mudou.forEach((l) => Object.assign(l, JSON.parse(opcoes.body), { updated_at: `${l.updated_at}+` }));
      return responder(mudou);
    }
    return responder(achadas());
  });
  return banco;
}

test('registrar de novo depois de uma resposta perdida não grava em dobro', async (t) => {
  const banco = rede(t); banco.perder = 1;
  const texto = { texto: 'Raspagem', data: '2026-12-23', profissional: 'Bia' };
  await assert.rejects(criarEvolucao('p1', texto), { message: /Failed to fetch/ });
  assert.equal(banco.linhas.length, 1);
  const salva = await criarEvolucao('p1', texto);
  assert.equal(banco.linhas.length, 1);
  assert.equal(salva.id, banco.linhas[0].id);
  // O mesmo texto registrado de propósito outra vez é outro registro, sempre.
  assert.notEqual((await criarEvolucao('p1', texto)).id, salva.id);
  await criarEvolucao('p1', texto);
  assert.equal(new Set(banco.linhas.map((l) => l.id)).size, 3);
});

test('débito, lançamento, consulta e tarefa: o toque depois da resposta perdida acha o que entrou, e dois iguais de propósito são dois', async (t) => {
  const banco = rede(t); const conta = { paciente_id: 'p1', descricao: 'Limpeza', valor: 700 };
  const lancar = () => incluirSemDobrar('paciente_debitos', conta, ['paciente_id', 'descricao', 'valor']);
  assert.equal((await lancar()).id, 1);
  banco.perder = 1; await assert.rejects(lancar(), { message: /Failed to fetch/ }); assert.equal(banco.linhas.length, 2);
  assert.equal((await lancar()).id, 2, 'a que entrou sem resposta, e não a de antes'); assert.equal(banco.linhas.length, 2);
  assert.equal((await lancar()).id, 3, 'lançada outra vez de propósito');
  // A consulta que já entrou é achada antes de conferir o horário, e "Encaixar mesmo assim" não a transforma em outra.
  const consulta = { paciente_id: 'p1', data_hora: '2027-01-12T13:00:00.000Z' }; const iguais = ['paciente_id', 'data_hora'];
  assert.equal(await acharSemResposta('agendamentos', consulta, iguais), null, 'sem tentativa não há o que achar');
  banco.perder = 1; await assert.rejects(incluirSemDobrar('agendamentos', { ...consulta, encaixe: false }, iguais));
  assert.equal((await acharSemResposta('agendamentos', { ...consulta, encaixe: true }, iguais)).id, 4);
  assert.equal(await acharSemResposta('agendamentos', consulta, iguais), null, 'achada uma vez, a tentativa acabou');
});

test('texto mudado depois de uma resposta perdida é outro registro', async (t) => {
  const banco = rede(t); banco.perder = 1;
  await assert.rejects(criarEvolucao('p2', { texto: 'Raspagem', data: '2026-12-23' }));
  assert.equal((await criarEvolucao('p2', { texto: 'Raspagem e profilaxia', data: '2026-12-23' })).texto, 'Raspagem e profilaxia');
  assert.equal(banco.linhas.length, 2);
});

test('corrigir anamnese: a resposta perdida não vira "outra pessoa mudou", e a mudança de outra pessoa vira', async (t) => {
  const banco = rede(t);
  banco.linhas.push({ id: 'a1', data: '2026-12-01', respostas: { q1: 'x' }, updated_at: 'v1' });
  const aberta = { id: 'a1', updated_at: 'v1' };
  banco.perder = 1;
  await assert.rejects(atualizarAnamnese(aberta, { data: '2026-12-01', respostas: { q1: 'y' } }, null), { message: /Failed to fetch/ });
  assert.deepEqual((await atualizarAnamnese(aberta, { data: '2026-12-01', respostas: { q1: 'y' } }, null)).respostas, { q1: 'y' });
  await assert.rejects(atualizarAnamnese(aberta, { data: '2026-12-01', respostas: { q1: 'z' } }, null), MudouEmOutraTela);
});

test('corrigir anamnese que só mudou de carimbo (subiu para a nuvem) salva; se o conteúdo é outro, ou foi cancelada, não', async (t) => {
  const banco = rede(t); const cinco = { sim_nao: 'Sim', texto: 'Penicilina' };
  banco.linhas.push({ id: 'a2', data: '2026-12-01', respostas: { q1: 'x', q4: { sim_nao: 'Não', texto: '' } }, cancelado_em: null, updated_at: 'v2' });
  const aberta = { id: 'a2', updated_at: 'v1', data: '2026-12-01', respostas: { q4: { texto: '', sim_nao: 'Não' }, q1: 'x' } };
  const salva = await atualizarAnamnese(aberta, { data: '2026-12-01', respostas: { q1: 'x', q4: cinco } }, null);
  assert.deepEqual(salva.respostas.q4, cinco);
  // A segunda correção, a partir da que voltou, com o carimbo mudando de novo no meio.
  banco.linhas[0].updated_at = 'outro';
  assert.equal((await atualizarAnamnese(salva, { data: '2026-12-01', respostas: { q1: 'y', q4: cinco } }, null)).respostas.q1, 'y');
  banco.linhas[0].updated_at = 'v9'; banco.linhas[0].respostas = { q1: 'de outra pessoa' };
  await assert.rejects(atualizarAnamnese(salva, { data: '2026-12-01', respostas: { q1: 'z' } }, null), MudouEmOutraTela);
  Object.assign(banco.linhas[0], { respostas: salva.respostas, cancelado_em: '2026-12-02' });
  await assert.rejects(atualizarAnamnese(salva, { data: '2026-12-01', respostas: { q1: 'z' } }, null), MudouEmOutraTela);
});

test('contas em aberto vão com o paciente, e a que não foi vira erro', async (t) => {
  const banco = rede(t);
  const conta = (id, status, clinica_id) => ({ id, paciente_id: 'p9', clinica_id, status, valor: 10 });
  banco.linhas.push(conta(1, 'pendente', 1), conta(2, 'pago', 1), conta(3, 'pendente', 3), conta(4, 'cancelado', 1));
  await levarContasEmAberto('p9', 1, 2);
  assert.deepEqual(banco.linhas.map((l) => l.clinica_id), [2, 1, 3, 1]);
  // A regra de acesso barra sem erro: nenhuma linha volta, e a conta continua lá.
  banco.linhas.push(conta(5, 'pendente', 1)); banco.barrar = true;
  await assert.rejects(levarContasEmAberto('p9', 1, 2), /não permite mudar as contas/);
});

test('o que o paciente deve na unidade: consulta em aberto e débito dela, sem o que já foi pago e sem o da outra', () => {
  const consultas = [{ id: 1, clinica_id: 1, status: 'fiado', valor_final: 150, data_hora: '2026-12-01T12:00:00Z' }, { id: 2, clinica_id: 1, status: 'concluido', valor_final: 90 }];
  const debitos = [{ id: 1, clinica_id: 1, status: 'pendente', valor: 70.59 }, { id: 2, clinica_id: '1', status: 'pendente', valor: '70.60' }, { id: 3, clinica_id: 1, status: 'pago', valor: 10 }, { id: 4, clinica_id: 2, status: 'pendente', valor: 999 }];
  const { contas, total } = contasDaUnidade(consultas, debitos, 1);
  assert.equal(contas.length, 3); assert.equal(total, 291.19);
});

test('miniatura do documento: o caminho sai do arquivo dele, e nunca do que está escrito na linha', () => {
  const linha = (storage_path, meta) => rowToDocumentoUI({ id: 'd', nome: 'raiox.jpg', tipo: 'image/jpeg', storage_path, meta });
  assert.equal(linha('pacientes/p/documentos/1_raiox.jpg', { temMiniatura: true }).temMiniatura, true);
  for (const meta of [{}, { temMiniatura: 'pacientes/outro/documentos/x.jpg' }, { temMiniatura: 1 }]) assert.equal(linha('pacientes/p/documentos/1_raiox.jpg', meta).temMiniatura, false);
  assert.equal(linha(null, { temMiniatura: true }).temMiniatura, false);
  const uuid = '11111111-1111-4111-8111-111111111111';
  const maior = `pacientes/${uuid}/documentos/1700000000000_${'a'.repeat(60)}.jpeg`;
  assert.ok(regraDoCaminho(caminhoDaMiniatura(maior))?.tipos.has('image/jpeg'), 'o armazenamento aceita o caminho');
});

test('imagem de documento é guardada como veio, com o tipo que os bytes dizem', async () => {
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]); const webp = new TextEncoder().encode('RIFF....WEBPVP8 ');
  const a = await imagemParaGuardar(new File([jpg], 'raiox.JPG', { type: 'image/jpeg' }));
  assert.deepEqual(new Uint8Array(await a.arquivo.arrayBuffer()), jpg); assert.equal(a.tipo, 'image/jpeg'); assert.equal(a.extensao, 'jpg');
  const b = await imagemParaGuardar(new File([webp], 'foto.jpg', { type: 'image/jpeg' }));
  assert.equal(b.tipo, 'image/webp'); assert.equal(b.extensao, 'webp'); assert.equal(b.arquivo.type, 'image/webp');
});

test('arquivo recusado: a pessoa lê o motivo da rota, e nunca o texto técnico', () => {
  assert.equal(fraseDoArquivo(new Error('Arquivo grande demais. O limite para este tipo é 10 MB.'), 'padrão'), 'Arquivo grande demais. O limite para este tipo é 10 MB.');
  assert.equal(fraseDoArquivo(new Error('The resource already exists'), 'padrão'), 'padrão');
  assert.match(fraseDoArquivo(new TypeError('Failed to fetch'), 'padrão'), /^Sem conexão/);
});

// ---------------------------------------------------------------- alergias
test('alergia gravada pela ficha aparece', () => {
  assert.equal(textoDeAlergia({ condicoes: ['Alergia Antibiótico', 'Hipertensão'] }), 'Alergia a antibiótico');
  assert.deepEqual(alertasDoPaciente({ condicoes: ['Alergia Antibiótico', 'Hipertensão'], medicamentos: ['Losartana', 'AAS'] }), { alergias: ['Alergia a antibiótico'], condicoes: ['Hipertensão'], medicamentos: 'Losartana, AAS' });
});
test('texto livre digitado conta', () => {
  for (const t of ['Alergia a dipirona', 'ALÉRGICO a penicilina', 'alergica a latex', 'Hipersensibilidade a látex']) assert.equal(textoDeAlergia({ condicoes: [t] }), t);
});
test('negação não vira alerta', () => {
  for (const t of ['Sem alergias', 'Nega alergia', 'Não tem alergia', 'Nenhuma alergia', 'Não alérgico', 'Nega alergias medicamentosas']) assert.equal(textoDeAlergia({ condicoes: [t] }), null, t);
});
test('frase que nega e ainda assim diz alguma coisa aparece: na dúvida, a pessoa lê', () => {
  for (const t of ['Sem alergias, exceto dipirona', 'Não é alérgico, mas passou mal com anestesia', 'Não. Alergia só a camarão']) assert.equal(textoDeAlergia({ condicoes: [t] }), t);
  for (const t of ['Não posso tomar dipirona', 'Nada de penicilina', 'não sei']) assert.equal(textoDeAlergia({}, an({ q6: t })), `${t} (anamnese de 12/10/2026)`);
});
test('formatos antigos', () => {
  assert.equal(textoDeAlergia({ 'Alergia Anestésico': true }), 'Alergia a anestésico');
  assert.equal(textoDeAlergia({ alergias: 'dipirona' }), 'dipirona');
  assert.equal(textoDeAlergia({ alergia: 'látex', alergias: ['Látex', 'iodo'] }), 'Látex, iodo');
  assert.deepEqual(condicoesDaFicha({ Diabetes: true, Fumante: false }), ['Diabetes']);
  assert.deepEqual(condicoesDaFicha({ condicoes: [], Diabetes: true }), []);
  assert.deepEqual(medicamentosDaFicha({ medicamentos: 'AAS; Losartana\nMetformina' }), ['AAS', 'Losartana', 'Metformina']);
});
test('ficha vazia ou ausente', () => { for (const f of [null, undefined, {}, [], 'x']) assert.equal(textoDeAlergia(f), null); });
const perguntas = [{ id: 'q4', label: 'Possui alergia a algum medicamento?', tipo: 'sim_nao_texto' }, { id: 'q6', label: 'Possui alguma alergia?', tipo: 'texto' }, { id: 'q8', label: 'Ja teve alguma reacao a anestesico?', tipo: 'sim_nao' }, { id: 'q1', label: 'Queixa principal', tipo: 'texto' }];
const an = (respostas, extra = {}) => [{ data: '2026-10-12', perguntas_snapshot: perguntas, respostas, ...extra }];
test('alergia respondida na anamnese aparece', () => {
  assert.equal(textoDeAlergia({}, an({ q4: { sim_nao: 'Sim', texto: 'Penicilina' } })), 'Penicilina (anamnese de 12/10/2026)');
  assert.equal(textoDeAlergia({}, an({ q4: { sim_nao: 'Sim', texto: '' } })), 'Possui alergia a algum medicamento: sim (anamnese de 12/10/2026)');
  assert.equal(textoDeAlergia({}, an({ q8: 'Sim' })), 'Ja teve alguma reacao a anestesico: sim (anamnese de 12/10/2026)');
  assert.equal(textoDeAlergia({}, an({ q6: 'amendoim' })), 'amendoim (anamnese de 12/10/2026)');
});
test('a mesma resposta em duas anamneses aparece uma vez, com a data da mais nova', () => {
  const r = { q4: { sim_nao: 'Sim', texto: 'Penicilina' } };
  assert.equal(textoDeAlergia({}, [...an(r), ...an(r, { data: '2026-12-01' })]), 'Penicilina (anamnese de 01/12/2026)');
});
test('anamnese que nega, em branco ou cancelada não aparece', () => {
  for (const r of [{ q4: { sim_nao: 'Não', texto: '' } }, { q4: { sim_nao: '', texto: '' } }, { q6: 'não' }, { q6: 'Nenhuma' }, { q6: '-' }, { q6: 'Não que eu saiba' }, { q6: 'nunca tive' }, { q6: 'N/A' }, { q8: 'Não' }, { q1: 'Reação ao frio no 26' }, { q1: 'Dor. Sem alergias' }]) assert.equal(textoDeAlergia({}, an(r)), null, JSON.stringify(r));
  assert.equal(textoDeAlergia({}, an({ q6: 'amendoim' }, { cancelado_em: '2026-10-13' })), null);
});

test('resposta que afirma uma coisa e nega outra é um sim; "Alergias, nenhuma" continua um não', () => {
  for (const t of ['Sou alérgico a medicamentos, não a alimentos', 'Alergia alimentar, não a medicamentos', 'Alergia a alimentos. Medicamentos não', 'Não a medicamentos, tenho alergia a alimentos', 'Tenho alergia a medicamento não a alimento', 'Não tenho alergia alimentar, a medicamentos tenho', 'Sem alergia a medicamentos, tenho a alimentos',
    'Alergia a remédio e não a alimentos', 'Refere alergia medicamentosa e nega alimentar', 'Alimentos não, alergia a medicamentos', 'Teve reação adversa a medicamento. Nega alergias', 'Já tive alergia a remédio, hoje não']) {
    assert.equal(textoDeAlergia({}, an({ q6: t })), `${t} (anamnese de 12/10/2026)`); assert.equal(textoDeAlergia({ condicoes: [t] }), t);
  }
  // Só o assunto, em resposta à pergunta de alergia.
  for (const t of ['Medicamentos. Alimentos não', 'Remédio não, alimentos']) assert.equal(textoDeAlergia({}, an({ q6: t })), `${t} (anamnese de 12/10/2026)`);
  for (const t of ['Alergias, nenhuma', 'Alergia a medicamentos, não', 'Nega alergia, reações adversas', 'Nega alergia a medicamentos, alimentos', 'Não tenho alergia a medicamentos nem a alimentos', 'Não. Nunca tive', 'Não tem, nunca teve alergia', 'Nao q eu saiba',
    'n tenho alergia a medicamentos nem alimentos', 'Não  tenho alergia a medicamentos e alimentos', 'Alergia a medicamento: não, alimento: não', 'Paciente refere não ter alergia', 'Não que eu tenha conhecimento']) {
    assert.equal(textoDeAlergia({}, an({ q6: t })), null, t); assert.equal(textoDeAlergia({ condicoes: [t] }), null, t);
  }
});

test('alergia contada em outra pergunta também aparece, só com a frase dela', () => {
  assert.equal(textoDeAlergia({}, an({ q1: 'Dor no 16. Tenho alergia a penicilina.\nTomo losartana' })), 'Tenho alergia a penicilina (anamnese de 12/10/2026)');
  const doenca = [{ id: 'q2', label: 'Possui alguma doença sistêmica?', tipo: 'sim_nao_texto' }, { id: 'q5', label: 'Tem intolerância a algum remédio?', tipo: 'sim_nao_texto' }];
  assert.equal(textoDeAlergia({}, an({ q2: { sim_nao: 'Sim', texto: 'Asma e alergia a dipirona' } }, { perguntas_snapshot: doenca })), 'Asma e alergia a dipirona (anamnese de 12/10/2026)');
  assert.equal(textoDeAlergia({}, an({ q5: { sim_nao: 'Sim', texto: 'Ibuprofeno' } }, { perguntas_snapshot: doenca })), 'Ibuprofeno (anamnese de 12/10/2026)');
  const naDoenca = (texto) => textoDeAlergia({}, an({ q2: { sim_nao: 'Sim', texto } }, { perguntas_snapshot: doenca }));
  // Negar a alergia junto com outras coisas é o que mais se escreve num prontuário: não é alerta.
  for (const t of ['Hipertensão. Nega alergias e diabetes', 'Não possui comorbidades nem alergias', 'Dor no 16, sem alergias', 'Paciente nega alergias, hipertensão e cardiopatia', 'Mãe nega alergias']) assert.equal(naDoenca(t), null, t);
  // Basta um nome, um verbo que afirma ou um "exceto" para aparecer.
  for (const t of ['Nega diabetes, alergia a penicilina', 'Nega diabetes, tem alergia', 'Nega alergias, exceto dipirona', 'Não tomo dipirona por alergia', 'Sem comorbidades, alérgico', 'Rinite alérgica']) assert.equal(naDoenca(t), `${t} (anamnese de 12/10/2026)`);
});
test('observações e evoluções que falam de alergia: a receita mostra o trecho', () => {
  assert.deepEqual(mencoesDeAlergia(['Dor no 16. Paciente alérgica a látex. Retorno em 7 dias', null, 'Nega alergias e diabetes', 'paciente alérgica a látex']), ['Paciente alérgica a látex', 'Nega alergias e diabetes']);
  assert.deepEqual(mencoesDeAlergia(['Paciente nega alergias.', 'Hipersensibilidade dentinária no 14', 'Reação ao frio', '', undefined]), []);
  assert.deepEqual(mencoesDeAlergia(['Edema de glote com amoxicilina em 2019']), ['Edema de glote com amoxicilina em 2019']);
});
test('o que o leitor entende como um não ainda aparece na receita, e a reação anotada vem antes', () => {
  const snap = [{ id: 'q2', label: 'Possui alguma doença sistêmica?', tipo: 'sim_nao_texto' }, { id: 'q6', label: 'Possui alguma alergia?', tipo: 'texto' }];
  const respondida = an({ q2: { sim_nao: 'Sim', texto: 'Hipertensão. Nega alergias e diabetes' }, q6: 'Não' }, { perguntas_snapshot: snap });
  assert.equal(textoDeAlergia({}, respondida), null);
  assert.deepEqual(alergiasNegadas(respondida), ['Nega alergias e diabetes']);
  assert.deepEqual(alergiasNegadas(an({ q2: { sim_nao: 'Sim', texto: 'Asma. Alergia a dipirona' } }, { perguntas_snapshot: snap })), [], 'esta já é alerta');
  assert.deepEqual(alergiasNegadas([{ ...respondida[0], cancelado_em: '2026-12-01' }]), []);
  const evolucoes = ['Nega alergias e febre', 'Nega alergias e dor', 'Nega alergias e tontura', 'Apresentou alergia à dipirona em 2024'];
  assert.deepEqual(mencoesDeAlergia(evolucoes), ['Apresentou alergia à dipirona em 2024', 'Nega alergias e febre', 'Nega alergias e dor']);
});
test('no aplicativo, "nenhuma alergia" só sem aviso quando a nuvem trouxe tudo', () => {
  for (const estado of ['sincronizado', 'sincronizando']) assert.equal(nuvemTrouxeTudo({ online: true, estado }), true, estado);
  for (const nuvem of [null, { online: false, estado: 'offline' }, { online: true, estado: 'login' }, { online: true, estado: 'erro' }]) assert.equal(nuvemTrouxeTudo(nuvem), false, JSON.stringify(nuvem));
});

// ---------------------------------------------------------------- sair com a gravação no caminho
test('gravação no caminho: vale até a última terminar, solta quando falha, e fechar pergunta só enquanto ela vai', async (t) => {
  let fechar; const antes = globalThis.window; globalThis.window = { addEventListener: (_nome, f) => { fechar = f; } }; t.after(() => { globalThis.window = antes; });
  const pergunta = () => { let sim = false; fechar({ preventDefault: () => { sim = true; } }); return sim; };
  const abrir = () => { let fim; const p = new Promise((ok, ruim) => { fim = { ok, ruim }; }); return { p, ...fim }; };
  assert.equal(gravacoesDoPaciente('p1'), null);
  const [a, b, c] = [abrir(), abrir(), abrir()]; let acabou = false;
  const primeira = acompanharGravacao('documento:p1', () => a.p); const segunda = acompanharGravacao('documento:p1', () => b.p); const outro = acompanharGravacao('documento:p2', () => c.p);
  void gravacoesDoPaciente('p1').then(() => { acabou = true; });
  b.ok('b'); assert.equal(await segunda, 'b'); await vazar(); assert.equal(acabou, false, 'o primeiro arquivo ainda sobe'); assert.equal(pergunta(), true);
  a.ruim(new Error('caiu')); await assert.rejects(primeira, /caiu/); await vazar(); assert.equal(acabou, true); assert.equal(gravacoesDoPaciente('p1'), null);
  assert.equal(pergunta(), true, 'o do outro paciente'); c.ok(); await outro; await vazar(); assert.equal(pergunta(), false);
});

// ---------------------------------------------------------------- quem fez, quem assina
test('quem está na conta vem escolhido se faz tratamento, com qualquer nome de especialidade', () => {
  for (const cargo of ['Dentista', 'Cirurgiã-dentista', 'Odontopediatra', 'Odontólogo', 'Ortodontista', 'Implantodontista', 'Bucomaxilo', 'Clínico geral', 'Dra. Ana']) {
    assert.equal(profissionalSugerido([{ id: 1, cargo }, { id: 2, cargo: 'Dentista' }], 1), '1', cargo);
  }
});
test('quem não assina não vem escolhido: vale o único dentista, e com dois ninguém', () => {
  for (const cargo of ['Recepcionista', 'Auxiliar de dentista', 'Técnico em saúde bucal', 'TSB', 'Higienista', 'Financeiro', '', null]) {
    assert.equal(profissionalSugerido([{ id: 1, cargo }, { id: 2, cargo: 'Dentista' }], 1), '2', String(cargo));
    assert.equal(profissionalSugerido([{ id: 1, cargo }, { id: 2, cargo: 'Dentista' }, { id: 3, cargo: 'Ortodontista' }], 1), '', String(cargo));
    assert.equal(profissionalSugerido([{ id: 1, cargo }, { id: 2, cargo: 'Dentista' }, { id: 3, cargo: 'Ortodontista', ativo: false }], 1), '2', String(cargo));
  }
});

// ---------------------------------------------------------------- documento emitido
test('campos sem valor são apontados', () => assert.deepEqual(camposSemValor('{{clinica_cnpj}} e 【Telefone da clínica】 e {{clinica_cnpj}}'), ['clinica cnpj', 'Telefone da clínica']));
test('cabeçalho: configurado vence, senão os dados da unidade', () => {
  assert.deepEqual(montarCabecalho({ nome: 'Sol', cnpj: '1', telefone: '11 9', rua: 'A', numero: '10', bairro: 'Centro', cidade: 'Aju', uf: 'SE' }, null), { nome: 'Sol', linhas: ['CNPJ 1', '11 9', 'A, 10 · Centro · Aju/SE'], rodape: '' });
  assert.deepEqual(montarCabecalho({ nome: 'Sol', telefone: '11 9' }, { nome_clinica: 'Clínica Sol', cabecalho_documentos: 'Rua B, 20\n(79) 9999', rodape_documentos: 'Volte sempre' }), { nome: 'Clínica Sol', linhas: ['Rua B, 20', '(79) 9999'], rodape: 'Volte sempre' });
  assert.deepEqual(montarCabecalho({ nome: 'Sol', cnpj: '1' }, { slogan: 'Odontologia da família' }).linhas, ['Odontologia da família', 'CNPJ 1']);
});
test('segunda via sai da cópia, escapada, com a data da primeira', () => {
  const doc = { tipo: 'receita', titulo: 'Receituário', texto: '1. <b>Dipirona</b>\nse dor', paciente_nome: 'Marina', paciente_cpf: '', profissional_id: 1, profissional_nome: 'Ana Prado', profissional_registro: 'CRO-SE 123', clinica_nome: 'Clínica Sol', clinica_linhas: ['CNPJ 1'], rodape: '', modelo: '', emitido_em: '2026-12-01T15:00:00Z', emitido_por: 'Ana' };
  const html = buildPrintDocument(impressaoDoEmitido(doc, { segundaVia: true, cancelamento: { cancelado_em: '2026-12-02T10:00:00Z', cancelado_por_nome: 'Ana', cancelado_motivo: 'dose errada' } }));
  assert.match(html, /<h1>Clínica Sol<\/h1>/); assert.match(html, /&lt;b&gt;Dipirona/); assert.doesNotMatch(html, /<b>Dipirona/);
  assert.match(html, /01\/12\/2026/); assert.match(html, /Segunda via/); assert.match(html, /Documento cancelado em 02\/12\/2026.*dose errada/); assert.match(html, /CRO-SE 123/);
});

test('logo: só a guardada no Ortus, sempre pelo mesmo caminho, e fora do que não é logo', () => {
  const interno = '/api/public/midia/clinicas/7/logo-1700000000000.png';
  for (const url of [`${interno}?v=17`, 'https://x.supabase.co/storage/v1/object/public/arquivos_ortus/clinicas/7/logo-1700000000000.png', 'https://cdn.clinica.test/clinicas/7/logo-1700000000000.png?v=2']) assert.equal(logoDaClinica(url), interno, url);
  for (const url of ['', null, 'https://fora.test/logo.png', 'javascript:alert(1)', '/api/public/midia/clinicas/7/../logo-1.png', 'clinicas/7/contrato.pdf']) assert.equal(logoDaClinica(url), null, String(url));
  assert.equal(montarCabecalho({ nome: 'Sol', logo_url: interno }, null).logo, interno);
});
test('impresso: nome, linhas, logo e rodapé vêm do cabeçalho da clínica; sem logo, a marca do Ortus como sempre', () => {
  const cabecalho = { nome: 'Clínica "Sol"', linhas: ['CNPJ 1'], rodape: 'Volte sempre', logo: '/api/public/midia/clinicas/7/logo-1.png' };
  const com = buildPrintDocument({ title: 'Orçamento', cabecalho, bodyHtml: '', footerNote: 'Vale 30 dias.' });
  assert.match(com, /<h1>Clínica &quot;Sol&quot;<\/h1>/); assert.match(com, /CNPJ 1/); assert.match(com, /Volte sempre · Vale 30 dias\./);
  assert.match(com, /id="logo-da-clinica" hidden data-src="\/api\/public\/midia\/clinicas\/7\/logo-1\.png" alt="Clínica &quot;Sol&quot;"/);
  assert.match(com, /onclick="ortusImprimir\(\)"/); assert.match(com, /id="marca-ortus" hidden/);
  const sem = buildPrintDocument({ title: 'Orçamento', cabecalho: { ...cabecalho, logo: undefined }, bodyHtml: '' });
  assert.doesNotMatch(sem, /logo-da-clinica|ortusImprimir|marca-ortus/); assert.match(sem, /onclick="window\.print\(\)"/);
});
test('a cópia do documento emitido guarda a logo que saiu, e só uma logo do Ortus', () => {
  const linha = (meta) => rowToDocumentoUI({ id: 'd', nome: 'Receituário', tipo: 'ortus/receita', criado_em: '2026-12-01T15:00:00Z', meta: { texto: 'x', clinica_nome: 'Sol', ...meta } }).emitido;
  assert.match(buildPrintDocument(impressaoDoEmitido(linha({ clinica_logo: '/api/public/midia/clinicas/7/logo-1.png' }), { segundaVia: true })), /data-src="\/api\/public\/midia\/clinicas\/7\/logo-1\.png"/);
  for (const clinica_logo of [undefined, 'https://fora.test/x.png', 7]) assert.doesNotMatch(buildPrintDocument(impressaoDoEmitido(linha({ clinica_logo }))), /logo-da-clinica/);
});

// ---------------------------------------------------------------- tratamentos
test('total dos tratamentos: o desconto do orçamento sai na parte de cada um', () => {
  const de = (valor, orcamento_id) => ({ valor, orcamento_id });
  assert.deepEqual(totalDosTratamentos([de(1200, 'a'), de(800, 'a'), de(50.1)], [{ id: 'a', valor_total: 1600, desconto: 400 }]), { soma: 2050.1, desconto: 400, total: 1650.1, semDescontos: false });
  assert.deepEqual(totalDosTratamentos([de(1200, 'a')], [{ id: 'a', valor_total: '1600', desconto: '400' }]), { soma: 1200, desconto: 240, total: 960, semDescontos: false }, 'só um dos dois itens');
  assert.equal(totalDosTratamentos([de(100, 'a')], [{ id: 'a', valor_total: 0, desconto: 150 }]).total, 0, 'desconto maior que a soma');
  assert.equal(totalDosTratamentos([de(100, 'a')], []).semDescontos, true, 'orçamento que não deu para ler');
  assert.equal(totalDosTratamentos([de(100)], []).semDescontos, false);
});

// ---------------------------------------------------------------- odontograma
const CARIE = { cond: 'normal', faces: { O: 'carie' } }; const COROA = { cond: 'coroa', faces: {} }; const IMPLANTE = { cond: 'implante', faces: { M: 'restaurado' } };
const paraTratar = (arcada) => listarMarcacoesOdontograma(arcada).filter((m) => m.precisaTratamento).map((m) => m.num);
test('coroa e implante começam para tratar; feitos, a marcação fica e o dente sai da lista', () => {
  const antes = { 16: CARIE, 26: COROA, 36: IMPLANTE, 46: { cond: 'coroa', faces: { D: 'carie' } } };
  assert.deepEqual(paraTratar(antes), [16, 26, 36, 46]);
  const { next, changed } = aplicarTratamentoNoSnapshot(antes, [], [26, 36, 46]);
  assert.equal(changed, true); assert.deepEqual(paraTratar(next), [16, 46], 'a cárie embaixo da coroa continua para tratar');
  assert.deepEqual(listarMarcacoesOdontograma(next).map((m) => m.resumo), ['Oclusal/Incisal: cárie', 'Coroa feita', 'Implante feito · Mesial: restauração', 'Coroa feita · Distal: cárie']);
  assert.deepEqual(antes[26], COROA, 'não mexe no objeto recebido');
  assert.equal(aplicarTratamentoNoSnapshot(next, [], [26]).changed, false); assert.equal(aplicarTratamentoNoSnapshot(antes, [], [16, 99]).changed, false);
  assert.equal(sugestaoUnica(listarMarcacoesOdontograma({ 46: next[46] })), 'Restauração', 'coroa feita não é sugerida de novo');
});
test('concluir como antes: cárie vira tratado e extração vira ausente, sem tocar na coroa', () => {
  const { next } = aplicarTratamentoNoSnapshot({ 16: CARIE, 38: { cond: 'extracao', faces: {} }, 26: COROA }, [16, 38, 26]);
  assert.deepEqual(next, { 16: { cond: 'normal', faces: { O: 'tratado' } }, 38: { cond: 'ausente', faces: {} }, 26: COROA });
});
test('a coroa só vem como pronta quando o procedimento é ela', () => {
  for (const nome of ['Coroa', 'Coroa de zircônia', 'COROA METALOCERÂMICA', 'Prótese fixa']) assert.equal(procedimentoFaz(nome, 'coroa'), true, nome);
  for (const nome of ['Tratamento de canal', 'Coroa provisória', 'Moldagem para coroa', 'Limpeza', 'Implante', '']) assert.equal(procedimentoFaz(nome, 'coroa'), false, nome);
  assert.equal(procedimentoFaz('Implante dentário', 'implante'), true); assert.equal(procedimentoFaz('Avaliação de implante', 'implante'), false); assert.equal(procedimentoFaz('Extração', 'extracao'), false);
});
test('feito: grava, desmarca, some quando a condição muda e sobrevive a uma versão que não o conhece', () => {
  const s = () => useOdontogramStore.getState();
  s().loadFromLegacy({ 26: COROA, 16: CARIE }); s().setFeito(26, true); s().setFeito(16, true);
  const gravado = s().getLegacySnapshot(); assert.deepEqual(gravado, { 26: { cond: 'coroa', faces: { feito: 'coroa' } }, 16: CARIE });
  assert.deepEqual(diferencas({ odontograma: { 26: COROA, 16: CARIE } }, { odontograma: gravado }).map((a) => a.caminho[1]), ['26'], 'a mescla vê a mudança');
  // A versão anterior lê cond e regrava faces como veio.
  const antiga = Object.fromEntries(Object.entries(gravado).map(([n, d]) => [n, { cond: d.cond, faces: { ...d.faces } }]));
  s().loadFromLegacy(antiga); assert.deepEqual(diferencas({ odontograma: gravado }, { odontograma: s().getLegacySnapshot() }), []);
  // Pintar uma face não desfaz; limpar as faces também não; trocar a condição começa de novo.
  s().setActiveTool('restaurado'); s().applyTool(26, 'O'); s().setActiveTool('higido'); s().applyTool(26, null); assert.deepEqual(s().getLegacySnapshot()[26], { cond: 'coroa', faces: { feito: 'coroa' } });
  s().setToothStatus(26, 'implante'); assert.deepEqual(s().getLegacySnapshot()[26], { cond: 'implante', faces: {} });
  s().setFeito(26, true); s().setFeito(26, false); assert.deepEqual(s().getLegacySnapshot()[26], { cond: 'implante', faces: {} });
  s().setActiveTool('carie'); s().resetAll();
});
test('a vista 3D só mostra: não escuta clique nem marca dente', () => {
  const fonte = fs.readFileSync(new URL('../components/Odontogram3D.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(fonte, /onClick|onPointer|onDoubleClick|applyTool|setToothStatus|setFeito/);
});
