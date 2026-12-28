// Aplicativo de Windows: mescla de edições, conversa com a nuvem, login de um renovador só, repasse ao site, aviso de
// versão, processos que sobram, porta, gravação em disco, consulta local e os textos da tela de Sincronização.
// Nada aqui abre o SQLite (o banco e a sincronização estão em scripts/desktop-*-teste.mjs): roda sem
// módulo nativo e sem internet.
import test, { after, before, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

process.env.NEXT_PUBLIC_ORTUS_APLICATIVO = '1';
process.env.ORTUS_SITE_URL = 'https://site.local/';

const require = createRequire(import.meta.url);
const { desfazer, desfazerSoIsto, diferenca, dividir, igual, juntar, ler, mesclar, mudancasDe, refazer, soOQueContinua } = require('../desktop/lib/mescla.cjs');
const { def } = require('../desktop/lib/esquema.cjs');
const { criarNuvem } = require('../desktop/lib/nuvem.cjs');
const { criarLogin } = require('../desktop/lib/login.cjs');
const { comparar, criarAvisoDeVersao, lerAviso } = require('../desktop/lib/versao.cjs');
const { criarRegistroDeFilhos } = require('../desktop/lib/filhos.cjs');
const { portaDaJanela } = require('../desktop/lib/porta.cjs');
const { gravarInteiro } = require('../desktop/lib/gravarInteiro.cjs');
const { api } = await import('@/lib/api');
const { entrarNoDesktop } = await import('@/lib/local/sessaoNavegador');
const { enderecoDoSite, repassarAoSite, soNoSite } = await import('@/lib/local/site');
const { dados: tabelas } = await import('@/lib/local/consulta');
const { atualizar, listarArquivosUI, listarConflitosUI, modoDados, modoDadosSincrono } = await import('@/lib/local/cliente');
const textos = await import('@/app/configuracoes/sincronizacao/textos');
const { aplicarAlteracoes, diferencas } = await import('@/lib/fichaMescla');
const { condicoesDaFicha, medicamentosDaFicha } = await import('@/lib/alertasClinicos');

// O registro do programa vai para o console; aqui ele só atrapalha a leitura.
for (const nome of ['info', 'warn', 'log', 'error']) console[nome] = () => {};
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-aplicativo-'));
const fetchDeVerdade = globalThis.fetch;
after(() => {
  globalThis.fetch = fetchDeVerdade;
  fs.rmSync(pasta, { recursive: true, force: true });
});

// ------------------------------------------------------------------ mescla
describe('mescla de edições feitas em lugares diferentes', () => {
  const t = {
    pk: 'id',
    colunas: { id: 'texto', nome: 'texto', telefone: 'texto', valor: 'real', valor_original: 'real', status: 'texto', data_pagamento: 'data', ficha: 'json', updated_at: 'data' },
    calculadas: { valor: 'valor_original' },
  };
  const dente = (cond, faces = {}) => ({ cond, faces });
  const ficha = { odontograma: { 16: dente('normal'), 17: dente('normal') }, alergias: 'dipirona', marcacoes_hof: [{ id: 'a', x: 1, y: 1 }], tags: ['x'] };
  const base = { id: '1', nome: 'Ana', telefone: '1', ficha };
  const editar = (de, para) => mudancasDe(t, de, para, Object.keys(para));
  const comFicha = (mudar) => {
    const nova = structuredClone(ficha);
    mudar(nova);
    return { ...base, ficha: nova };
  };

  test('campos diferentes: ficam os dois, sem pergunta', () => {
    const r = mesclar(t, { ...base, telefone: '2' }, editar(base, { ...base, nome: 'Ana B' }), { oNossoVale: false });
    assert.deepEqual([r.linha.nome, r.linha.telefone, r.disputas], ['Ana B', '2', []]);
  });

  test('mesmo campo: vale quem o relógio do servidor disser, e a outra versão fica guardada', () => {
    const m = editar(base, { ...base, nome: 'Aqui' });
    assert.equal(mesclar(t, { ...base, nome: 'Lá' }, m, { oNossoVale: false }).linha.nome, 'Lá');
    const r = mesclar(t, { ...base, nome: 'Lá' }, m, { oNossoVale: true });
    assert.equal(r.linha.nome, 'Aqui');
    assert.deepEqual(r.disputas, [{ coluna: 'nome', nosso: 'Aqui', deles: 'Lá' }]);
  });

  test('os dois chegaram ao mesmo valor: nada a decidir nem a enviar', () => {
    const r = mesclar(t, { ...base, nome: 'Ana B' }, editar(base, { ...base, nome: 'Ana B' }), { oNossoVale: false });
    assert.deepEqual([r.disputas, r.ficam], [[], {}]);
  });

  test('ficha: dente daqui, dente e alergia de lá', () => {
    const deles = comFicha((f) => { f.alergias = 'penicilina'; f.odontograma[18] = dente('ausente'); });
    const r = mesclar(t, deles, editar(base, comFicha((f) => { f.odontograma[16] = dente('coroa'); })), { oNossoVale: false });
    assert.deepEqual(r.disputas, []);
    assert.deepEqual(r.linha.ficha, { ...deles.ficha, odontograma: { 16: dente('coroa'), 17: dente('normal'), 18: dente('ausente') } });
  });

  test('ficha: o mesmo dente nos dois lados é disputa do dente inteiro, e só dele', () => {
    const nossa = comFicha((f) => { f.odontograma[16] = dente('normal', { O: 'carie' }); f.odontograma[17] = dente('ausente'); });
    const deles = comFicha((f) => { f.odontograma[16] = dente('coroa', { M: 'restaurado' }); });
    const r = mesclar(t, deles, editar(base, nossa), { oNossoVale: false });
    assert.deepEqual(r.linha.ficha.odontograma, { 16: dente('coroa', { M: 'restaurado' }), 17: dente('ausente') });
    assert.deepEqual(r.disputas, [{ coluna: 'ficha', caminho: ['odontograma', '16'], nosso: dente('normal', { O: 'carie' }), deles: dente('coroa', { M: 'restaurado' }) }]);
  });

  test('marcações com id entram, saem e mudam inteiras, sem perder as do outro', () => {
    const nossa = comFicha((f) => { f.marcacoes_hof = [{ id: 'a', x: 9, y: 1 }, { id: 'b', x: 2 }]; });
    const deles = comFicha((f) => { f.marcacoes_hof = [{ id: 'a', x: 1, y: 1 }, { id: 'c', x: 3 }]; });
    const r = mesclar(t, deles, editar(base, nossa), { oNossoVale: false });
    assert.deepEqual(r.linha.ficha.marcacoes_hof, [{ id: 'a', x: 9, y: 1 }, { id: 'c', x: 3 }, { id: 'b', x: 2 }]);
    assert.deepEqual(r.disputas, []);
    // Cada um mexeu num canto do mesmo ponto: metade de um com metade do outro não quer dizer nada.
    const outroCanto = mesclar(t, comFicha((f) => { f.marcacoes_hof[0].y = 5; }), editar(base, comFicha((f) => { f.marcacoes_hof[0].x = 7; })), { oNossoVale: false });
    assert.equal(outroCanto.disputas.length, 1);
    assert.deepEqual(outroCanto.linha.ficha.marcacoes_hof, [{ id: 'a', x: 1, y: 5 }]);
  });

  test('trocar a ordem de uma lista é mudar a lista', () => {
    const de = { itens: [{ id: 1 }, { id: 2 }] };
    const para = { itens: [{ id: 2 }, { id: 1 }] };
    assert.deepEqual(diferenca(de, para), [{ caminho: ['itens'], de: de.itens, para: para.itens }]);
    assert.deepEqual(refazer(de, diferenca(de, para)), para);
  });

  test('lista sem id é um valor só', () => {
    assert.deepEqual(diferenca({ tags: ['x'] }, { tags: ['x', 'y'] }), [{ caminho: ['tags'], de: ['x'], para: ['x', 'y'] }]);
  });

  test('retirar o que ninguém tocou vale; retirar o que o outro mudou é disputa', () => {
    const m = editar(base, comFicha((f) => { delete f.alergias; }));
    assert.equal('alergias' in mesclar(t, base, m, { oNossoVale: false }).linha.ficha, false);
    const r = mesclar(t, comFicha((f) => { f.alergias = 'outra'; }), m, { oNossoVale: false });
    assert.equal(r.linha.ficha.alergias, 'outra');
    assert.equal(r.disputas.length, 1);
  });

  test('edições seguidas viram uma, e voltar ao valor de antes some', () => {
    const um = editar(base, { ...base, nome: 'B', telefone: '9' });
    const dois = editar({ ...base, nome: 'B' }, { ...base, nome: 'Ana' });
    assert.deepEqual(juntar(um, dois), { telefone: { de: '1', para: '9' } });
  });

  test('desfazer devolve o que era, e refazer o que ficou', () => {
    const depois = comFicha((f) => { f.odontograma[16] = dente('coroa'); delete f.alergias; f.marcacoes_hof.push({ id: 'z', x: 0 }); });
    const lista = diferenca(ficha, depois.ficha);
    assert.ok(igual(refazer(ficha, lista), depois.ficha));
    assert.ok(igual(desfazer(depois.ficha, lista), ficha));
  });

  test('receber um débito: a disputa na situação decide a edição inteira, e a lista mostra tudo dela', () => {
    const debito = { id: 1, status: 'pendente', valor: 100, valor_original: null, data_pagamento: null };
    const m = editar(debito, { ...debito, status: 'pago', data_pagamento: '2026-12-23T10:00:00.000Z' });
    const r = mesclar(t, { ...debito, status: 'cancelado' }, m, { oNossoVale: false, decidirJunto: true });
    assert.deepEqual([r.linha.status, r.linha.data_pagamento, r.ficam], ['cancelado', null, {}]);
    assert.deepEqual(r.disputas.map((d) => d.coluna).sort(), ['data_pagamento', 'status']);
  });

  test('débito em partes: o que falta é conta do banco e nunca vira disputa', () => {
    const debito = { id: 1, status: 'pendente', valor: 100, valor_original: 100 };
    const r = mesclar(t, { ...debito, valor: 30 }, editar(debito, { ...debito, valor: 60 }), { oNossoVale: true, decidirJunto: true });
    assert.deepEqual([r.linha.valor, r.disputas, r.ficam], [30, [], {}]);
  });

  test('…e na versão que acabou de subir daqui, o recebimento que veio depois vai com o valor recebido', () => {
    const debito = { id: 1, status: 'pendente', valor: 300, valor_original: 450 };
    const m = editar(debito, { ...debito, valor: 150, status: 'pago' });
    const r = mesclar(t, debito, m, { oNossoVale: true, decidirJunto: true, soNossa: true });
    assert.deepEqual([r.linha.valor, r.linha.status, r.disputas, r.ficam.valor], [150, 'pago', [], { de: 300, para: 150 }]);
  });

  test('parcelado nos dois computadores: vale o parcelamento de lá, sem uma pergunta sobre o número de parcelas', () => {
    const td = { ...t, colunas: { ...t.colunas, parcela: 'inteiro', parcelas: 'inteiro' }, semDisputa: ['parcela', 'parcelas'] };
    const debito = { id: 1, status: 'pendente', valor: 900, valor_original: null, parcela: null, parcelas: null };
    const meu = mudancasDe(td, debito, { ...debito, valor: 225, valor_original: 900, parcela: 1, parcelas: 4 }, ['valor', 'valor_original', 'parcela', 'parcelas']);
    for (const oNossoVale of [true, false]) {
      const r = mesclar(td, { ...debito, valor: 300, valor_original: 900, parcela: 1, parcelas: 3 }, meu, { oNossoVale, decidirJunto: true });
      assert.deepEqual([r.linha.valor, r.linha.parcelas, r.disputas, r.ficam], [300, 3, [], {}]);
    }
    // Só este computador parcelou: a marca vai.
    assert.equal(mesclar(td, { ...debito, descricao: 'x' }, meu, { oNossoVale: true, decidirJunto: true }).linha.parcelas, 4);
  });

  test('aprovado nos dois lados: a hora de cada um não vira pergunta; com a situação em disputa, a hora vai com ela', () => {
    const to = { pk: 'id', colunas: { id: 'texto', status: 'texto', aprovado_em: 'data', recusado_em: 'data' }, semDisputa: ['aprovado_em', 'recusado_em'] };
    const antes = { id: '1', status: 'pendente', aprovado_em: null, recusado_em: null };
    const meu = mudancasDe(to, antes, { ...antes, status: 'aprovado', aprovado_em: '10:01' }, ['status', 'aprovado_em']);
    const igualLa = mesclar(to, { ...antes, status: 'aprovado', aprovado_em: '10:00' }, meu, { oNossoVale: true, decidirJunto: true });
    assert.deepEqual([igualLa.linha.aprovado_em, igualLa.disputas, igualLa.ficam], ['10:00', [], {}]);
    const recusadoLa = { ...antes, status: 'recusado', recusado_em: '10:00' };
    const vale = mesclar(to, recusadoLa, meu, { oNossoVale: true, decidirJunto: true });
    assert.deepEqual([vale.linha.status, vale.linha.aprovado_em, vale.disputas.map((d) => d.coluna)], ['aprovado', '10:01', ['status', 'aprovado_em']]);
    const naoVale = mesclar(to, recusadoLa, meu, { oNossoVale: false, decidirJunto: true });
    assert.deepEqual([naoVale.linha, naoVale.ficam], [recusadoLa, {}]);
  });

  test('a mesma cobrança cancelada em dois computadores: a hora e o motivo de cada um não viram pergunta', () => {
    const td = def('paciente_debitos');
    const debito = { id: 1, status: 'pendente', valor: 100, cancelado_em: null, cancelado_motivo: null };
    const meu = mudancasDe(td, debito, { ...debito, status: 'cancelado', cancelado_em: '10:01', cancelado_motivo: 'negociado' }, ['status', 'cancelado_em', 'cancelado_motivo']);
    const la = { ...debito, status: 'cancelado', cancelado_em: '10:00', cancelado_motivo: 'desistiu' };
    for (const oNossoVale of [true, false]) {
      const r = mesclar(td, la, meu, { oNossoVale, decidirJunto: true });
      assert.deepEqual([r.linha.cancelado_motivo, r.disputas, r.ficam], ['desistiu', [], {}]);
    }
    // Recebida lá: aí sim há o que decidir, com o motivo junto.
    assert.deepEqual(mesclar(td, { ...debito, status: 'pago' }, meu, { oNossoVale: false, decidirJunto: true }).disputas.map((d) => d.coluna), ['status', 'cancelado_em', 'cancelado_motivo']);
  });

  test('mesclar de novo com a mesma nuvem não muda nada', () => {
    const m = editar(base, comFicha((f) => { f.alergias = 'z'; }));
    const um = mesclar(t, { ...base, telefone: '7' }, m, { oNossoVale: false });
    const dois = mesclar(t, { ...base, telefone: '7' }, um.ficam, { oNossoVale: false });
    assert.ok(igual(um.linha, dois.linha));
    assert.deepEqual(um.ficam, dois.ficam);
  });

  test('condições e medicamentos: o que os dois puseram fica, e o que um tirou sai', () => {
    const daFicha = (o) => ({ ficha: o });
    const m = mudancasDe(t, daFicha({ condicoes: ['Hipertensão', 'Asma'], medicamentos: ['Losartana'] }), daFicha({ condicoes: ['Hipertensão', 'Alergia a dipirona'], medicamentos: ['Losartana'] }), ['ficha']);
    for (const oNossoVale of [true, false]) {
      const r = mesclar(t, daFicha({ condicoes: ['Hipertensão', 'Asma', 'Diabetes'], medicamentos: ['Losartana', 'Metformina'] }), m, { oNossoVale });
      assert.deepEqual(r.linha.ficha, { condicoes: ['Hipertensão', 'Diabetes', 'Alergia a dipirona'], medicamentos: ['Losartana', 'Metformina'] });
      assert.deepEqual(r.disputas, []);
    }
  });

  test('condições: a primeira da ficha, a mesma nos dois lados e a que já tinha saído', () => {
    const daFicha = (o) => ({ ficha: o });
    const primeira = mudancasDe(t, daFicha({}), daFicha({ condicoes: ['Alergia a látex'] }), ['ficha']);
    assert.deepEqual(mesclar(t, daFicha({}), primeira, { oNossoVale: false }).linha.ficha, { condicoes: ['Alergia a látex'] });
    const jaTinha = mesclar(t, daFicha({ condicoes: ['alergia a látex '] }), primeira, { oNossoVale: false });
    assert.deepEqual([jaTinha.linha.ficha.condicoes, jaTinha.disputas, jaTinha.ficam], [['alergia a látex '], [], {}]);
    const tirou = mudancasDe(t, daFicha({ condicoes: ['Asma'] }), daFicha({ condicoes: [] }), ['ficha']);
    const r = mesclar(t, daFicha({ condicoes: ['Diabetes'] }), tirou, { oNossoVale: false });
    assert.deepEqual([r.linha.ficha.condicoes, r.disputas], [['Diabetes'], []]);
  });

  test('a mesma configuração criada em dois computadores: ficam as chaves dos dois', () => {
    const nossa = { ficha: { json: diferenca(undefined, { fim: '18:00', cores: { b: 2 } }) } };
    const r = mesclar({ ...t, porCampo: true }, { ficha: { inicio: '08:00', cores: { a: 1 } } }, nossa, { oNossoVale: true });
    assert.deepEqual([r.linha.ficha, r.disputas], [{ inicio: '08:00', fim: '18:00', cores: { a: 1, b: 2 } }, []]);
  });

  // ------------------------------------------------ ficha em branco e ficha antiga
  const daFicha = (o) => ({ ficha: o });
  const tf = { ...t, porCampo: true };
  /** As duas pessoas partem da mesma ficha; `minhas` são gravações seguidas, somadas como a fila soma. */
  const osDois = (deOnde, minhas, dela, oNossoVale) => {
    let antes = deOnde;
    let soma = {};
    for (const depois of minhas) {
      soma = juntar(soma, mudancasDe(tf, daFicha(antes), daFicha(depois), ['ficha']));
      antes = depois;
    }
    return { soma, ...mesclar(tf, daFicha(dela), soma, { oNossoVale }) };
  };
  const EM_BRANCO = { 'ficha vazia': {}, 'ficha que nunca foi gravada': null };
  for (const [nome, deOnde] of Object.entries(EM_BRANCO)) {
    test(`${nome}: a primeira coisa que cada um marca fica`, () => {
      const pares = [
        ['odontograma', { 26: dente('coroa') }, { 16: dente('normal', { O: 'carie' }) }],
        ['marcacoes_hof', [{ id: 'a', x: 1 }], [{ id: 'b', x: 2 }]],
        ['hof_fotos', [{ id: 'f1', storagePath: 'x' }], [{ id: 'f2', storagePath: 'y' }]],
        ['condicoes', ['Alergia a dipirona'], ['Diabetes']],
        ['medicamentos', ['AAS'], ['Losartana']],
        ['anamnese', { queixa: 'dor' }, { historico: 'canal' }],
      ];
      for (const oNossoVale of [true, false]) {
        for (const [parte, minha, dela] of pares) {
          const r = osDois(deOnde, [{ [parte]: minha }], { [parte]: dela }, oNossoVale);
          const juntos = Array.isArray(minha) ? [...dela, ...minha] : { ...dela, ...minha };
          assert.deepEqual([parte, r.linha.ficha[parte], r.disputas], [parte, juntos, []]);
        }
        const r = osDois(deOnde, [{ odontograma: { 26: dente('coroa') } }], { condicoes: ['Alergia a dipirona'], texto_livre: 'dela' }, oNossoVale);
        assert.deepEqual([r.linha.ficha, r.disputas], [{ condicoes: ['Alergia a dipirona'], texto_livre: 'dela', odontograma: { 26: dente('coroa') } }, []]);
      }
    });

    test(`${nome}: dois dentes marcados em duas gravações, com outra pessoa marcando dois`, () => {
      const minhas = [{ odontograma: { 26: dente('coroa') } }, { odontograma: { 26: dente('coroa'), 27: dente('coroa') } }];
      const r = osDois(deOnde, minhas, { odontograma: { 16: dente('normal'), 17: dente('normal') } }, false);
      assert.deepEqual([Object.keys(r.linha.ficha.odontograma), r.disputas], [['16', '17', '26', '27'], []]);
      // O mesmo dente nos dois lados continua sendo disputa, e só dele.
      const mesmo = osDois(deOnde, minhas, { odontograma: { 26: dente('implante') } }, false);
      assert.deepEqual(mesmo.disputas.map((d) => d.caminho), [['odontograma', '26']]);
      assert.deepEqual(mesmo.linha.ficha.odontograma, { 26: dente('implante'), 27: dente('coroa') });
    });
  }

  test('ficha antiga, com as condições soltas: tirar a única, ou todas, é uma mudança', () => {
    for (const antiga of [{ Gestante: true }, { Gestante: true, Fumante: true, medicamentos: 'AAS, Losartana' }]) {
      const m = mudancasDe(tf, daFicha(antiga), daFicha({ ...antiga, condicoes: [] }), ['ficha']);
      const r = mesclar(tf, daFicha({ ...antiga, texto_livre: 'dela' }), m, { oNossoVale: false });
      assert.deepEqual([r.linha.ficha, r.disputas], [{ ...antiga, texto_livre: 'dela', condicoes: [] }, []]);
      assert.deepEqual(condicoesDaFicha(r.linha.ficha), []);
      // Descartar devolve a ficha antiga, e não uma lista vazia que esconderia as condições.
      assert.deepEqual(desfazerSoIsto(r.linha.ficha, m.ficha.json), { ...antiga, texto_livre: 'dela' });
    }
  });

  test('ficha antiga: tirar todas aqui e incluir lá é decisão da pessoa, e a de lá não sai', () => {
    const antiga = { Gestante: true };
    for (const oNossoVale of [true, false]) {
      const tirou = osDois(antiga, [{ ...antiga, condicoes: [] }], { ...antiga, condicoes: ['Gestante', 'Asma'] }, oNossoVale);
      assert.deepEqual(tirou.linha.ficha.condicoes, ['Gestante', 'Asma']);
      assert.deepEqual(tirou.disputas.map((d) => [d.caminho, d.nosso, d.deles, d.fica]), [[['condicoes'], [], ['Gestante', 'Asma'], 'remoto']]);
      const incluiu = osDois(antiga, [{ ...antiga, condicoes: ['Gestante', 'Fumante'] }], { ...antiga, condicoes: ['Gestante', 'Asma'] }, oNossoVale);
      assert.deepEqual([incluiu.linha.ficha.condicoes, incluiu.disputas], [['Gestante', 'Asma', 'Fumante'], []]);
    }
  });

  test('lista de taxas esvaziada de propósito continua sendo uma mudança', () => {
    assert.deepEqual(mudancasDe(tf, daFicha({ a: 1 }), daFicha({ a: 1, taxas: [] }), ['ficha']), { ficha: { json: [{ caminho: ['taxas'], para: [] }] } });
    assert.deepEqual(mudancasDe(tf, daFicha({ a: 1 }), daFicha({ a: 1, marcacoes_hof: [], odontograma: {} }), ['ficha']), {});
  });

  test('odontograma trocado inteiro contra o que outra pessoa marcou: nenhum dente sai, e a escolha vai para a lista', () => {
    for (const oNossoVale of [true, false]) {
      const inteiro = { ficha: { json: [{ caminho: ['odontograma'], para: { 16: dente('coroa'), 26: dente('coroa') } }] } };
      const r = mesclar(tf, daFicha({ odontograma: { 16: dente('normal'), 17: dente('normal') } }), inteiro, { oNossoVale });
      assert.deepEqual(r.linha.ficha.odontograma, { 16: dente('normal'), 17: dente('normal'), 26: dente('coroa') });
      assert.deepEqual(r.disputas.map((d) => [d.caminho, d.fica]), [[['odontograma'], 'remoto']]);
      const vazio = mesclar(tf, daFicha(ficha), { ficha: { de: { alergias: 'x' }, para: null } }, { oNossoVale });
      assert.deepEqual([vazio.linha.ficha, vazio.ficam, vazio.disputas[0].fica], [ficha, {}, 'remoto']);
    }
  });

  test('pedaço criado e depois completado é um pedaço só, e desfazer não deixa sobra', () => {
    const um = [{ caminho: ['anamnese'], para: { queixa: 'dor' } }];
    const dois = [{ caminho: ['anamnese', 'historico'], para: 'canal' }];
    assert.deepEqual(juntar({ ficha: { json: um } }, { ficha: { json: dois } }), { ficha: { json: [{ caminho: ['anamnese'], para: { queixa: 'dor', historico: 'canal' } }] } });
    const partes = { ficha: { json: [{ caminho: ['odontograma', '16'], de: dente('normal'), para: dente('coroa') }] } };
    const inteiro = { ficha: { json: [{ caminho: ['odontograma'], de: { 16: dente('coroa') }, para: { 11: dente('coroa') } }] } };
    assert.deepEqual(juntar(partes, inteiro).ficha.json, [{ caminho: ['odontograma'], de: { 16: dente('normal') }, para: { 11: dente('coroa') } }]);
  });

  test('duas recusas do mesmo campo: a segunda só leva a primeira se partiu dela', () => {
    const um = { telefone: { de: '1', para: '2' }, nome: { de: 'A', para: 'B' } };
    assert.deepEqual(soOQueContinua(um, { telefone: { de: '2', para: '3' } }), um);
    // No meio a nuvem mandou o 7, e foi dele que a pessoa partiu.
    assert.deepEqual(soOQueContinua(um, { telefone: { de: '7', para: '3' } }), { nome: um.nome });
    assert.deepEqual(dividir(um, { telefone: { de: '2', para: '3' } }), { juntas: { telefone: um.telefone }, resto: { nome: um.nome } });
    const naFicha = { ficha: { json: [{ caminho: ['odontograma', '16'], para: dente('coroa') }, { caminho: ['texto_livre'], para: 'a' }] } };
    assert.deepEqual(dividir(naFicha, { ficha: { json: [{ caminho: ['texto_livre'], de: 'a', para: 'b' }] } }), {
      juntas: { ficha: { json: [naFicha.ficha.json[1]] } }, resto: { ficha: { json: [naFicha.ficha.json[0]] } },
    });
  });

  test('ao acaso: o que alguém põe na ficha fica nela ou vai para a lista, de qualquer ficha em diante', () => {
    let a = 20261224;
    const sorte = () => { a = (Math.imul(a, 48271) >>> 0) % 2147483647; return a / 2147483647; };
    const ate = (n) => Math.floor(sorte() * n);
    let n = 0;
    const novo = (p) => `${p}${(n += 1)}`;
    const PARTIDAS = [
      () => null, () => ({}), () => ({ Gestante: true }), () => ({ Gestante: true, Fumante: true, medicamentos: 'AAS, Losartana' }), () => ({ odontograma: {}, condicoes: [] }), () => ({ marcacoes_hof: [{ x: 1 }, { x: 2 }] }),
      () => ({ odontograma: { 11: dente('coroa') }, condicoes: ['Diabetes', 'Asma'], medicamentos: ['AAS'], marcacoes_hof: [{ id: 'z', x: 1 }], hof_fotos: [], texto_livre: 'plano' }),
    ];
    /** Uma gravação da tela de ficha: ela lê a ficha do jeito dela e manda só a diferença. */
    const mexer = (antes, feitos) => {
      const f = antes ?? {};
      const tela = {
        odontograma: structuredClone(f.odontograma ?? {}), condicoes: condicoesDaFicha(f), medicamentos: medicamentosDaFicha(f), hof_fotos: structuredClone(f.hof_fotos ?? []), texto_livre: f.texto_livre ?? '',
        marcacoes_hof: (f.marcacoes_hof ?? []).map((m, i) => ({ ...m, id: String(m.id ?? `antiga-${i}`) })),
      };
      const lista = ['condicoes', 'medicamentos', 'marcacoes_hof', 'hof_fotos'][ate(4)];
      const sorteado = ate(8);
      if (sorteado < 2) {
        const [d, v] = [String(11 + ate(6)), novo('d')];
        tela.odontograma[d] = dente(v);
        feitos.push(['odontograma', d, v]);
      } else if (sorteado === 2 && tela[lista].length) {
        const [fora] = tela[lista].splice(ate(tela[lista].length), 1);
        feitos.push([`-${lista}`, fora.id ?? fora]);
      } else if (sorteado === 3) feitos.push(['texto_livre', tela.texto_livre = novo('t')]);
      else {
        const v = novo('Item ');
        tela[lista].push(lista === 'condicoes' || lista === 'medicamentos' ? v : { id: v, x: 1 });
        feitos.push([`+${lista}`, v]);
      }
      return aplicarAlteracoes(f, diferencas(f, tela, { condicoes: condicoesDaFicha(f), medicamentos: medicamentosDaFicha(f) })).ficha;
    };
    for (let rodada = 0; rodada < 3_000; rodada += 1) {
      const partida = PARTIDAS[ate(PARTIDAS.length)]();
      const meus = [];
      const dela = [];
      const minhas = [];
      for (let i = 0; i <= ate(4); i += 1) minhas.push(mexer(minhas.at(-1) ?? partida, meus));
      let outra = partida;
      for (let i = 0; i < ate(4); i += 1) outra = mexer(outra, dela);
      const oNossoVale = sorte() < 0.5;
      const { linha, disputas, ficam, soma } = osDois(partida, minhas, outra, oNossoVale);
      const f = linha.ficha ?? {};
      const naLista = JSON.stringify(disputas);
      const naFicha = { condicoes: condicoesDaFicha(f), medicamentos: medicamentosDaFicha(f), marcacoes_hof: (f.marcacoes_hof ?? []).map((m) => m.id), hof_fotos: (f.hof_fotos ?? []).map((m) => m.id) };
      const caso = () => JSON.stringify({ partida, minhas, outra, f, disputas, oNossoVale });
      for (const feitos of [meus, dela]) {
        feitos.forEach(([oque, qual, valor], i) => {
          const depois = feitos.slice(i + 1);
          if (oque[0] === '+' && !depois.some(([o, q]) => o === `-${oque.slice(1)}` && q === qual)) assert.ok(naFicha[oque.slice(1)].includes(qual), caso());
          if (oque === 'odontograma' && !depois.some(([o, q]) => o === oque && q === qual)) assert.ok(f.odontograma?.[qual]?.cond === valor || naLista.includes(`"${valor}"`), caso());
          if (oque === 'texto_livre' && !depois.some(([o]) => o === oque)) assert.ok(f.texto_livre === qual || naLista.includes(`"${qual}"`), caso());
        });
      }
      // O que sobrou para enviar leva a nuvem ao que está na tela, e a soma das gravações volta ao começo.
      if (ficam.ficha) assert.ok(igual(refazer(outra, ficam.ficha.json), f), caso());
      if (soma.ficha) assert.deepEqual(condicoesDaFicha(desfazerSoIsto(minhas.at(-1), soma.ficha.json)).sort(), condicoesDaFicha(partida).sort(), caso());
    }
  });

  // Os mesmos casos que rodam em lib/fichaMescla.ts e na função `ficha_mesclar` do banco.
  const casos = JSON.parse(fs.readFileSync(new URL('./ficha-mescla-casos.json', import.meta.url), 'utf8'));
  const chave = (texto) => ({ texto: texto.trim().toLowerCase() });
  const comoCaminhos = (ficha_, alteracao) => {
    const { caminho, valor, remover, incluir, retirar } = alteracao;
    if (incluir || retirar) {
      return [
        ...(retirar ?? []).map((texto) => ({ caminho: [...caminho, chave(texto)], de: texto })),
        ...(incluir ?? []).map((texto) => ({ caminho: [...caminho, chave(texto)], para: texto.trim() })),
      ];
    }
    // Sem `esperado` a alteração vale sobre o que houver: é o que a tela via.
    const de = 'esperado' in alteracao ? alteracao.esperado : ler(ficha_, caminho);
    return [{ caminho, ...(de == null ? {} : { de }), ...(remover ? {} : { para: valor }) }];
  };
  for (const caso of casos) {
    test(`igual ao site e ao banco: ${caso.nome}`, () => {
      const r = mesclar({ colunas: { ficha: 'json' } }, { ficha: caso.ficha }, { ficha: { json: caso.alteracoes.flatMap((a) => comoCaminhos(caso.ficha, a)) } }, { oNossoVale: false });
      assert.deepEqual(r.linha.ficha, caso.resultado);
      assert.deepEqual(r.disputas.map((d) => ({ caminho: d.caminho, atual: d.deles ?? null })), caso.conflitos);
    });
  }
});

// ------------------------------------------------------------------- nuvem
/** O que a nuvem usa do banco deste computador: onde guarda a diferença do relógio. */
const semBanco = () => ({ obterMeta: () => null, definirMeta: () => {} });

describe('a conversa com a nuvem', () => {
  const ANA = { access_token: 'passe-1', user: { id: 'ana' } };
  let vistos;
  let respostas;
  /** `respostas`: uma por pedido, na ordem; a última se repete. */
  const ligar = (sessaoAtual = async () => ({ situacao: 'valida', sessao: ANA }), banco = semBanco()) => criarNuvem({
    banco, site: 'https://site.local', sessaoAtual,
    buscar: async (url, opcoes) => {
      vistos.push({ url, ...opcoes, corpo: opcoes.body && JSON.parse(opcoes.body) });
      const resposta = respostas.length > 1 ? respostas.shift() : respostas[0];
      return resposta();
    },
  });
  const json = (status, corpo, headers) => () => Response.json(corpo, { status, headers });
  const pagina = (status) => () => new Response('<html>Acesso bloqueado</html>', { status, headers: { 'content-type': 'text/html' } });
  const erroDe = (promessa) => promessa.then(() => assert.fail('devia recusar'), ({ status, codigo, dica, chave, frase }) => ({ status, codigo, dica, chave, frase }));
  beforeEach(() => { vistos = []; });

  test('ler e gravar vão pela porta de dados, com o login da pessoa e mais nada', async () => {
    respostas = [json(200, { dados: [{ id: 1 }] })];
    const nuvem = ligar();
    const filtros = [{ col: 'id', op: 'eq', valor: 1 }];
    assert.deepEqual(await nuvem.ler(ANA, 'pacientes', { campos: 'id', filtros, limite: 5 }), [{ id: 1 }]);
    await nuvem.incluir(ANA, 'pacientes', { dados: { id: 1 } });
    await nuvem.incluir(ANA, 'whatsapp_envios', { dados: { id: 1 }, chaves: ['clinica_id', 'chave'] });
    await nuvem.mudar(ANA, 'pacientes', { filtros, dados: { nome: 'x' }, campos: 'id, nome' });
    await nuvem.excluir(ANA, 'pacientes', { filtros, campos: 'id' });
    assert.deepEqual(vistos.map((v) => v.corpo), [
      { tabela: 'pacientes', op: 'select', campos: 'id', filtros, limite: 5 },
      { tabela: 'pacientes', op: 'insert', volta: true, dados: { id: 1 } },
      { tabela: 'whatsapp_envios', op: 'upsert', volta: true, ignorarRepetidos: true, dados: { id: 1 }, chaves: ['clinica_id', 'chave'] },
      { tabela: 'pacientes', op: 'update', volta: true, filtros, dados: { nome: 'x' }, campos: 'id, nome' },
      { tabela: 'pacientes', op: 'delete', volta: true, filtros, campos: 'id' },
    ]);
    for (const v of vistos) {
      assert.deepEqual([v.url, v.method, v.redirect], ['https://site.local/api/dados', 'POST', 'manual']);
      assert.deepEqual(v.headers, { 'Content-Type': 'application/json', Authorization: 'Bearer passe-1' });
    }
  });

  test('quais tabelas têm novidade: uma pergunta só, e resposta que não bate com ela não serve', async () => {
    const nuvem = ligar();
    const pedidos = [{ tabela: 'pacientes', filtros: [] }, { tabela: 'tarefas', filtros: [] }];
    respostas = [json(200, { tem: [true, false] })];
    assert.deepEqual(await nuvem.novidades(ANA, pedidos), [true, false]);
    assert.deepEqual([vistos[0].url, vistos[0].corpo], ['https://site.local/api/dados/novidades', { pedidos }]);
    for (const estranha of [{}, { tem: [true] }, { tem: null }]) {
      respostas = [json(200, estranha)];
      assert.equal((await erroDe(nuvem.novidades(ANA, pedidos))).status, 502, JSON.stringify(estranha));
    }
  });

  test('contar, gravar sem ler de volta e chamar rota', async () => {
    const nuvem = ligar();
    respostas = [json(200, { dados: null, total: 41 }), json(200, { dados: null }), json(200, { ativo: true }), json(200, { ok: true })];
    assert.equal(await nuvem.contar(ANA, 'pacientes'), 41);
    assert.deepEqual(await nuvem.incluir(ANA, 'audit_log', { dados: { acao: 'x' }, volta: false }), []);
    assert.deepEqual(await nuvem.chamar(ANA, '/aplicativo/acesso'), { ativo: true });
    assert.deepEqual(await nuvem.chamar(ANA, '/armazenamento', { acao: 'apagar' }), { ok: true });
    assert.deepEqual(vistos.slice(2).map((v) => [v.method, v.url, v.corpo]), [['GET', 'https://site.local/api/aplicativo/acesso', undefined], ['POST', 'https://site.local/api/armazenamento', { acao: 'apagar' }]]);
  });

  test('recusa do banco chega com o código, a dica e a chave que se repetiu; frase, só a que é para a pessoa', async () => {
    const nuvem = ligar();
    const recusar = (status, corpo) => { respostas = [json(status, corpo)]; return erroDe(nuvem.mudar(ANA, 'agendamentos', { filtros: [], dados: {} })); };
    assert.deepEqual(await recusar(400, { code: 'P0001', message: 'Este horário já está ocupado.', hint: 'horario_ocupado' }), { status: 400, codigo: 'P0001', dica: 'horario_ocupado', chave: '', frase: 'Este horário já está ocupado.' });
    assert.deepEqual(await recusar(409, { code: '23505', message: 'duplicate key value violates unique constraint "agendamentos_pkey"', hint: null }), { status: 409, codigo: '23505', dica: '', chave: 'agendamentos_pkey', frase: null });
    assert.equal((await recusar(403, { code: '42501', message: 'new row violates row-level security policy for table "agendamentos"' })).frase, null);
    assert.equal((await recusar(403, { code: '42501', message: 'Seu acesso não permite mudar a ficha do paciente.' })).frase, 'Seu acesso não permite mudar a ficha do paciente.');
    assert.equal((await recusar(413, { erro: 'O armazenamento da clínica está cheio.' })).frase, 'O armazenamento da clínica está cheio.');
  });

  test('página da rede no caminho nunca é recusa, com o número que for', async () => {
    const nuvem = ligar();
    for (const status of [200, 302, 400, 401, 403, 404, 500, 503]) {
      respostas = [pagina(status)];
      const erro = await erroDe(nuvem.ler(ANA, 'pacientes'));
      assert.deepEqual([erro.status, erro.codigo, erro.frase], [502, '', null], String(status));
    }
    // Estes dois quem responde é o Nginx do próprio site, sem a API saber.
    for (const status of [413, 429]) {
      respostas = [pagina(status)];
      assert.equal((await erroDe(nuvem.ler(ANA, 'pacientes'))).status, status);
    }
    for (const estranha of [{}, [], { dados: null }, { linhas: [] }]) {
      respostas = [json(200, estranha)];
      assert.equal((await erroDe(nuvem.ler(ANA, 'pacientes'))).status, 502, JSON.stringify(estranha));
    }
  });

  test('passe recusado antes da hora: renova uma vez e repete; recusado de novo, desiste', async () => {
    const pedidos = [];
    const semLogin = json(401, { code: 'sem_login', message: 'Sua sessão expirou. Entre de novo.' });
    const nuvem = ligar(async ({ forcar = false } = {}) => {
      pedidos.push(forcar);
      return { situacao: 'valida', sessao: { ...ANA, access_token: pedidos.includes(true) ? 'passe-2' : 'passe-1' } };
    });
    respostas = [semLogin, json(200, { dados: [] })];
    assert.deepEqual(await nuvem.ler(ANA, 'pacientes'), []);
    assert.deepEqual([pedidos, vistos.map((v) => v.headers.Authorization)], [[false, true], ['Bearer passe-1', 'Bearer passe-2']]);
    // Quem começou com o passe velho segue com o novo, sem outra recusa.
    vistos = [];
    await nuvem.ler(ANA, 'pacientes');
    assert.deepEqual(vistos.map((v) => v.headers.Authorization), ['Bearer passe-2']);

    respostas = [semLogin];
    vistos = [];
    assert.equal((await erroDe(ligar().ler(ANA, 'pacientes'))).status, 401);
    assert.equal(vistos.length, 1, 'o login não mudou: não há por que repetir');
  });

  test('outra pessoa entrou no meio: o pedido continua sendo de quem o começou', async () => {
    respostas = [json(200, { dados: [] })];
    await ligar(async () => ({ situacao: 'valida', sessao: { access_token: 'da-bia', user: { id: 'bia' } } })).ler(ANA, 'pacientes');
    assert.equal(vistos[0].headers.Authorization, 'Bearer passe-1');
  });

  test('a diferença do relógio é medida nas respostas da API, e guardada', async () => {
    const guardado = [];
    const banco = { obterMeta: () => '5000', definirMeta: (chave, valor) => guardado.push([chave, valor]) };
    const nuvem = ligar(undefined, banco);
    assert.deepEqual([nuvem.desvio(), nuvem.hora()], [5000, null], 'antes da primeira resposta vale a da última vez');
    const daqui = Date.now() + 2 * 3_600_000;
    respostas = [json(200, { dados: [] }, { date: new Date(daqui).toUTCString() })];
    await nuvem.ler(ANA, 'pacientes');
    assert.ok(Math.abs(nuvem.desvio() - 2 * 3_600_000) < 1_500, String(nuvem.desvio()));
    assert.deepEqual([nuvem.hora(), guardado], [Math.floor(daqui / 1000) * 1000, [['desvio_ms', nuvem.desvio()]]]);
    // A hora de quem bloqueia a rede não é a da nuvem.
    respostas = [() => new Response('<html>', { status: 403, headers: { date: new Date(0).toUTCString() } })];
    await erroDe(nuvem.ler(ANA, 'pacientes'));
    assert.ok(nuvem.desvio() > 3_600_000);
  });
});

// ------------------------------------------------------------------- login
const USUARIO = '00000000-0000-4000-8000-0000000000aa';
const EMAIL = 'ana@x.test';
const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;

/** O login da API (api/src/login/login.service.ts): cada chave vale uma vez, com um minuto de folga, e 60 dias sem uso encerram. */
function nuvemDeLogin() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const chaves = new Map();
  let seq = 0;
  let ativa = true;
  let usadaEm = 0;
  const segundos = () => Math.floor(Date.now() / 1000);
  const nuvem = {
    fora: false,
    renovacoes: 0,
    encerrar: () => { ativa = false; },
    sessao(mae = null) {
      const chave = `R${(seq += 1)}`;
      chaves.set(chave, { mae, trocada: 0 });
      usadaEm = Date.now();
      return {
        access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: USUARIO, exp: segundos() + 3600, n: (seq += 1) })}.ass`,
        refresh_token: chave, token_type: 'bearer', expires_in: 3600, expires_at: segundos() + 3600, user: { id: USUARIO, email: EMAIL },
      };
    },
    renovar(chave) {
      nuvem.renovacoes += 1;
      const atual = chaves.get(chave);
      // Já trocada: vale por um minuto, ou se a que a substituiu nunca foi usada (a resposta se perdeu).
      const copiada = Boolean(atual?.trocada) && Date.now() - atual.trocada > MINUTO && [...chaves.values()].some((outra) => outra.mae === chave && outra.trocada);
      if (copiada || Date.now() - usadaEm > 60 * DIA) ativa = false;
      if (!atual || !ativa) return [400, { code: 'refresh_token_not_found', message: 'Seu acesso terminou. Entre de novo.' }];
      atual.trocada ||= Date.now();
      return [200, nuvem.sessao(chave)];
    },
    async atender(url, opcoes = {}) {
      if (nuvem.fora) throw new TypeError('fetch failed');
      const json = (status, dados) => Response.json(dados, { status });
      const corpo = () => JSON.parse(Buffer.from(opcoes.body));
      const { pathname } = new URL(url);
      if (pathname === '/api/login/renovar') return json(...nuvem.renovar(corpo().refresh_token));
      if (pathname === '/api/login/entrar') {
        return corpo().senha === 'certa' ? json(200, nuvem.sessao()) : json(400, { code: 'invalid_credentials', message: 'E-mail ou senha incorretos.' });
      }
      assert.equal(pathname, '/api/dados');
      const passe = new Headers(opcoes.headers).get('authorization')?.slice(7) || '';
      const { exp = 0 } = JSON.parse(Buffer.from(passe.split('.')[1] || 'e30', 'base64url'));
      return ativa && exp > segundos() ? json(200, { dados: [] }) : json(401, { code: 'sem_login', message: 'Sua sessão expirou. Entre de novo.' });
    },
  };
  return nuvem;
}

/** O login de verdade da janela (lib/login.ts), com o navegador de mentira de que ele precisa em volta. */
async function abrirNavegador() {
  const guardado = new Map();
  const avisos = new Map();
  const addEventListener = (nome, fn) => avisos.set(nome, fn);
  const globais = {
    window: { addEventListener },
    document: { addEventListener, visibilityState: 'visible' },
    localStorage: { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => guardado.set(k, v), removeItem: (k) => guardado.delete(k) },
  };
  for (const [nome, value] of Object.entries(globais)) Object.defineProperty(globalThis, nome, { value, configurable: true });
  // O temporizador dela não entra no teste: quem pede a renovação é cada caso.
  const { setInterval: deVerdade } = globalThis;
  globalThis.setInterval = () => 0;
  const { login } = await import('../lib/login.ts?janela');
  globalThis.setInterval = deVerdade;
  return {
    login,
    esquecer: () => guardado.clear(),
    avisar: (nome) => avisos.get(nome)(),
    fechar: () => { for (const nome of Object.keys(globais)) delete globalThis[nome]; },
  };
}

describe('login: só o programa renova, a janela pergunta a ele', () => {
  const agoraDeVerdade = Date.now;
  let adiantado = 0;
  let navegador;
  let parar = () => {};
  Date.now = () => agoraDeVerdade() + adiantado;
  before(async () => { navegador = await abrirNavegador(); });
  after(() => {
    parar();
    navegador.fechar();
    Date.now = agoraDeVerdade;
  });
  beforeEach(() => { adiantado = 0; });

  /** Um computador: o login do programa, a nuvem vista por ele e a janela com o login de verdade das telas. */
  async function computador({ desvioMs = () => 0, inicial } = {}) {
    const nuvem = nuvemDeLogin();
    const { access_token, refresh_token, expires_at, user } = inicial ?? nuvem.sessao();
    const arquivo = path.join(fs.mkdtempSync(path.join(pasta, 'login-')), 'sessao.json');
    fs.writeFileSync(arquivo, JSON.stringify({ access_token, refresh_token, expires_at, user }));
    const c = { nuvem, arquivo, eventos: [], conferidasAqui: [], perderResposta: false, recusas: 0 };
    const buscar = async (url, opcoes) => {
      const resposta = await nuvem.atender(url, opcoes);
      if (c.perderResposta) {
        c.perderResposta = false;
        throw new TypeError('fetch failed');
      }
      return resposta;
    };
    c.programa = criarNuvem({ banco: semBanco(), site: 'https://site.local', sessaoAtual: (opcoes) => c.login.sessaoAtual(opcoes), buscar });
    c.abrir = () => criarLogin({ arquivo, desvioMs, renovar: c.programa.renovar, aoRenovar: () => navegador.avisar('ortus:login-renovado'), aoRecusar: () => { c.recusas += 1; } });
    c.login = c.abrir();

    // A janela fala com o Next do computador: o login guardado é com o programa, e o resto ele repassa ao site.
    const doPrograma = {
      '/api/local/sessao/renovar': async () => c.login.renovarParaJanela(),
      '/api/local/sessao': async ({ dados }) => ({ corpo: c.login.guardar(dados) }),
      '/api/local/entrar': async ({ senha }) => {
        c.conferidasAqui.push(senha);
        return { corpo: c.login.ler() };
      },
    };
    globalThis.fetch = async (endereco, opcoes = {}) => {
      if (endereco instanceof URL) return nuvem.atender(endereco, opcoes);
      if (!doPrograma[endereco]) return repassarAoSite(new Request(`http://127.0.0.1:3000${endereco}`, opcoes));
      const { status = 200, corpo } = await doPrograma[endereco](JSON.parse(opcoes.body ?? 'null'));
      return Response.json(corpo, { status });
    };
    parar();
    navegador.esquecer();
    navegador.login.usar({ access_token, refresh_token, expires_at, user });
    parar = navegador.login.aoMudar((evento) => { c.eventos.push(evento); });
    c.sessaoDaJanela = async () => (await navegador.login.sessao()).sessao;
    c.lerNaNuvem = async () => (await api.dados({ tabela: 'x', op: 'select' })).error?.code ?? 'ok';
    c.janelaVolta = () => {
      navegador.avisar('visibilitychange');
      return c.sessaoDaJanela();
    };
    await c.sessaoDaJanela();
    return c;
  }

  test('minimizado por duas horas: a janela continua logada e a nuvem responde', async () => {
    const c = await computador();
    for (const minutos of [59.5, 118.8]) {
      adiantado = minutos * MINUTO;
      await c.login.sessaoAtual();
    }
    adiantado = 130 * MINUTO;
    await c.janelaVolta();
    assert.ok(await c.sessaoDaJanela());
    assert.equal(await c.lerNaNuvem(), 'ok');
    assert.ok(!c.eventos.includes('saiu'));
  });

  test('três pedidos juntos gastam um token só', async () => {
    const c = await computador();
    adiantado = 70 * MINUTO;
    const [a, janela, b] = await Promise.all([c.login.sessaoAtual(), c.login.renovarParaJanela(), c.login.sessaoAtual()]);
    assert.equal(c.nuvem.renovacoes, 1);
    assert.deepEqual([janela.corpo.refresh_token, b.sessao.refresh_token], [a.sessao.refresh_token, a.sessao.refresh_token]);
  });

  test('aberto no dia seguinte sem internet: abre, e isso não é "entre de novo"', async () => {
    const c = await computador();
    adiantado = 14 * 60 * MINUTO;
    c.nuvem.fora = true;
    await c.janelaVolta();
    assert.ok(await c.sessaoDaJanela());
    assert.equal((await c.login.sessaoAtual()).situacao, 'sem_rede');
    c.nuvem.fora = false;
    await c.login.sessaoAtual();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await c.sessaoDaJanela()).access_token, c.login.ler().access_token, 'a internet voltou: a janela passa a usar o login novo');
    assert.equal(await c.lerNaNuvem(), 'ok');
  });

  test('resposta da renovação perdida no caminho: a próxima tentativa recupera', async () => {
    const c = await computador();
    adiantado = 59.5 * MINUTO;
    c.perderResposta = true;
    assert.equal((await c.login.sessaoAtual()).situacao, 'sem_rede');
    adiantado = 75 * MINUTO;
    assert.equal((await c.login.sessaoAtual()).situacao, 'renovada');
  });

  test('token velho da tela não passa por cima do novo, e o resto que ela mandou entra', async () => {
    const c = await computador();
    const velha = c.login.ler();
    adiantado = 59.5 * MINUTO;
    await c.login.sessaoAtual();
    const { refresh_token: novo } = c.login.ler();
    assert.deepEqual(c.login.guardar({ ...velha, perfil: { id: 5 } }), { trocouDePessoa: false });
    assert.deepEqual([c.login.ler().refresh_token, c.login.ler().perfil], [novo, { id: 5 }]);
  });

  test('outra pessoa entrou: o login é o dela, mesmo com validade menor', async () => {
    const c = await computador();
    const dela = { ...c.nuvem.sessao(), expires_at: 1, user: { id: 'outra', email: 'b@x.test' } };
    assert.deepEqual(c.login.guardar(dela), { trocouDePessoa: true });
    assert.equal(c.login.ler().user.id, 'outra');
  });

  test('senha trocada: o programa e a janela param juntos, e entrar de novo resolve', async () => {
    const c = await computador();
    adiantado = 61 * MINUTO;
    c.nuvem.encerrar();
    assert.equal((await c.login.sessaoAtual()).situacao, 'recusada');
    assert.equal(c.recusas, 1);
    await c.janelaVolta();
    assert.ok(c.eventos.includes('saiu'));
    assert.equal(c.abrir().ler().precisa_entrar, true, 'fechar e abrir o programa não esquece a recusa');
    c.login.guardar({ ...c.login.ler(), access_token: 'x', expires_at: c.login.ler().expires_at });
    assert.equal((await c.login.sessaoAtual()).situacao, 'recusada', 'a tela com o token antigo não reabre a conta');
    const nova = nuvemDeLogin().sessao();
    c.login.guardar({ ...nova, user: { id: USUARIO, email: EMAIL } });
    assert.equal((await c.login.sessaoAtual()).situacao, 'valida');
  });

  test('entrar com a senha vale sempre, mesmo com validade menor que a do login encerrado', async () => {
    const c = await computador();
    c.login.encerrar();
    const { access_token, refresh_token, expires_at } = c.nuvem.sessao();
    const dela = { access_token, refresh_token, expires_at: expires_at - 60, user: { id: USUARIO, email: EMAIL } };
    c.login.guardar(dela);
    assert.equal(c.login.ler().precisa_entrar, true, 'a tela repetindo o token não reabre');
    assert.deepEqual(c.login.guardar({ ...dela, entrou: true }), { trocouDePessoa: false });
    assert.deepEqual([c.login.ler().refresh_token, 'entrou' in c.login.ler()], [refresh_token, false]);
    assert.equal((await c.login.sessaoAtual()).situacao, 'valida');
  });

  test('servidor com defeito ou sobrecarregado não é senha errada', async () => {
    const c = await computador();
    adiantado = 61 * MINUTO;
    for (const status of [500, 503, 429]) {
      c.nuvem.renovar = () => [status, { message: 'x' }];
      assert.equal((await c.login.sessaoAtual()).situacao, 'sem_rede', String(status));
    }
    assert.ok(!c.login.ler().precisa_entrar);
  });

  test('página de bloqueio da rede no lugar da nuvem não tira a pessoa da conta', async () => {
    const c = await computador();
    adiantado = 61 * MINUTO;
    for (const status of [200, 403]) {
      c.nuvem.atender = async () => new Response('<html>Acesso bloqueado</html>', { status, headers: { 'content-type': 'text/html' } });
      assert.equal((await c.login.sessaoAtual()).situacao, 'sem_rede', String(status));
      assert.equal((await c.login.renovarParaJanela()).status, 200, 'a tela continua aberta');
    }
    assert.ok(!c.login.ler().precisa_entrar);
  });

  test('internet travada: a tela abre com o login de antes e recebe o novo quando ele chega', async () => {
    const c = await computador();
    adiantado = 61 * MINUTO;
    const atender = c.nuvem.atender;
    let soltar;
    c.nuvem.atender = (url, opcoes) => (url.endsWith('/login/renovar') ? new Promise((resolve) => { soltar = () => resolve(atender(url, opcoes)); }) : atender(url, opcoes));
    const inicio = agoraDeVerdade();
    const r = await c.login.renovarParaJanela();
    assert.ok(r.status === 200 && r.corpo.expires_in === 600 && agoraDeVerdade() - inicio < 4_000);
    soltar();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.notEqual(c.login.ler().refresh_token, r.corpo.refresh_token);
    assert.equal((await c.sessaoDaJanela()).access_token, c.login.ler().access_token);
  });

  test('saiu da conta com a renovação no ar: a resposta não traz o login de volta', async () => {
    const c = await computador();
    adiantado = 61 * MINUTO;
    const renovando = c.login.sessaoAtual();
    c.login.gravar(null);
    assert.deepEqual(await renovando, { situacao: 'sem_sessao', sessao: null });
    assert.equal(c.login.ler(), null);
    assert.equal((await c.login.renovarParaJanela()).status, 400);
  });

  test('entrar com a senha: quem confere é o site, e sem internet, este computador', async () => {
    const c = await computador();
    const comInternet = await entrarNoDesktop(EMAIL, 'certa');
    assert.deepEqual([comInternet.online, c.login.ler().refresh_token], [true, comInternet.session.refresh_token], 'o programa fica com o login novo');
    await assert.rejects(entrarNoDesktop(EMAIL, 'errada'), /senha incorretos/);
    assert.deepEqual(c.conferidasAqui, [], 'senha errada não é falta de internet');
    c.nuvem.fora = true;
    const { online, user } = await entrarNoDesktop(EMAIL, 'certa');
    assert.deepEqual([online, user.id, c.conferidasAqui], [false, USUARIO, ['certa']]);
  });

  test('computador parado por mais de 60 dias: pede para entrar de novo, e o que ele guarda continua', async () => {
    const c = await computador();
    c.login.gravar({ ...c.login.ler(), verificador: { hash: 'h' } });
    adiantado = 61 * DIA;
    c.nuvem.fora = true;
    assert.equal((await c.login.renovarParaJanela()).status, 200, 'sem internet, abre e trabalha');
    c.nuvem.fora = false;
    assert.equal((await c.login.sessaoAtual()).situacao, 'recusada');
    assert.deepEqual([c.recusas, c.login.ler().user.id, c.login.ler().verificador], [1, USUARIO, { hash: 'h' }]);
  });

  test('login que a API não conhece, guardado por uma versão anterior do programa: o primeiro pedido descobre', async () => {
    const antigo = { access_token: 'de-outro-servidor', refresh_token: 'antigo', expires_at: Math.floor(Date.now() / 1000) + 3000, user: { id: USUARIO, email: EMAIL } };
    const c = await computador({ inicial: antigo });
    c.nuvem.fora = true;
    await assert.rejects(c.programa.ler(antigo, 'pacientes'), /fetch failed/);
    assert.ok(!c.login.ler().precisa_entrar, 'sem internet não se sabe: continua trabalhando');
    c.nuvem.fora = false;
    await assert.rejects(c.programa.ler(antigo, 'pacientes'), { status: 401 });
    assert.deepEqual([c.recusas, c.login.ler().precisa_entrar], [1, true]);
    await c.janelaVolta();
    assert.equal((await c.login.renovarParaJanela()).status, 400);
  });

  test('relógio do computador duas horas adiantado: o login bom não parece vencido', async () => {
    adiantado = 120 * MINUTO;
    let nuvem;
    const c = await computador({ desvioMs: () => -120 * MINUTO });
    nuvem = c.nuvem;
    c.login.gravar({ ...c.login.ler(), expires_at: Math.floor(agoraDeVerdade() / 1000) + 3600 });
    assert.equal((await c.login.sessaoAtual()).situacao, 'valida');
    assert.equal(nuvem.renovacoes, 0);
    const { corpo } = await c.login.renovarParaJanela();
    assert.ok(Math.abs(corpo.expires_at - Date.now() / 1000 - 3600) < 5, 'a janela recebe a validade na hora deste computador');
  });

  test('conta desligada, e clínica que saiu da lista de quem abre sem internet', async () => {
    const c = await computador();
    c.login.gravar({ ...c.login.ler(), clinicas: [{ id: 1, nome: 'A' }, { id: 2, nome: 'B' }] });
    c.login.tirarClinica(1);
    assert.deepEqual(c.login.ler().clinicas, [{ id: 2, nome: 'B' }]);
    c.login.encerrar();
    assert.equal((await c.login.sessaoAtual()).situacao, 'recusada');
    assert.equal((await c.login.renovarParaJanela()).status, 400);
  });
});

// -------------------------------------------------------- repasse ao site
describe('o que só o site faz', () => {
  let visto = null;
  const responder = (resposta) => {
    globalThis.fetch = async (url, opcoes) => {
      visto = { url: String(url), cabecalhos: Object.fromEntries(opcoes.headers), metodo: opcoes.method, corpo: opcoes.body && Buffer.from(opcoes.body).toString() };
      return resposta();
    };
  };
  const pedir = (caminho, corpo = '{"a":1}') => repassarAoSite(new Request(`http://127.0.0.1:3000${caminho}`, {
    method: 'POST',
    body: corpo,
    headers: { authorization: 'Bearer tk', 'content-type': 'application/json', cookie: 'ortus_auth=1; segredo=x', origin: 'http://127.0.0.1:3000', 'x-ortus-janela': 'SEGREDO' },
  }));
  beforeEach(() => { process.env.ORTUS_SITE_URL = 'https://site.local/'; });

  test('quais rotas vão ao site: todas, menos as do que mora no computador', () => {
    for (const rota of [
      '/api/anamnese/gerar-link', '/api/relatos', '/api/painel/redes/12', '/api/public/recuperar-senha', '/api/public/tv/abc', '/api/equipe', '/api/google/status',
      '/api/login/entrar', '/api/dados', '/api/whatsappx', '/api/armazenamentos', '/api/publico/midia',
    ]) assert.ok(soNoSite(rota), rota);
    for (const rota of [
      '/api/local/db', '/api/local/sessao/renovar', '/api/whatsapp', '/api/musica/spotify/iniciar', '/api/armazenamento', '/api/armazenamento/arquivo',
      '/api/public/midia/clinicas/1/logo.png', '/dashboard', '/apito', '/',
    ]) assert.ok(!soNoSite(rota), rota);
  });

  test('leva o login e o corpo; não leva o segredo da janela, os cookies nem a origem', async () => {
    responder(() => Response.json({ url: 'x' }, { headers: { 'set-cookie': 'a=1' } }));
    const r = await pedir('/api/anamnese/gerar-link?x=1');
    assert.deepEqual([r.status, visto.url, visto.corpo, visto.cabecalhos], [200, 'https://site.local/api/anamnese/gerar-link?x=1', '{"a":1}', { accept: 'application/json', authorization: 'Bearer tk', 'content-type': 'application/json' }]);
    assert.equal(r.headers.get('set-cookie'), null);
  });

  test('não sai do endereço do site', async () => {
    responder(() => Response.json({}));
    await pedir('//golpe.example/api/relatos').catch(() => {});
    assert.ok(visto.url.startsWith('https://site.local/'));
  });

  test('sem internet e página HTML viram frase, nos dois campos que as telas leem', async () => {
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    const semRede = await pedir('/api/relatos');
    const dados = await semRede.json();
    assert.deepEqual([semRede.status, dados.code, dados.erro, dados.message], [503, 'rede', dados.error, dados.error]);
    assert.match(dados.erro, /internet/);
    for (const resposta of [new Response('<html>', { status: 500, headers: { 'content-type': 'text/html' } }), new Response(null, { status: 302, headers: { location: '/login', 'content-length': '0' } })]) {
      responder(() => resposta);
      assert.equal((await pedir('/api/relatos')).status, 502);
    }
  });

  test('a recusa da API passa como veio, e a resposta vazia também', async () => {
    responder(() => Response.json({ code: 'P0001', message: 'Convite vencido.' }, { status: 409 }));
    const recusa = await pedir('/api/equipe/convites');
    assert.deepEqual([recusa.status, await recusa.json()], [409, { code: 'P0001', message: 'Convite vencido.' }]);
    responder(() => new Response(null, { status: 204 }));
    assert.deepEqual([(await pedir('/api/login/sair')).status, (await pedir('/api/login/sair')).body], [204, null]);
    responder(() => new Response('', { status: 200, headers: { 'content-length': '0' } }));
    const vazia = await pedir('/api/conversas/canais/1/lido');
    assert.deepEqual([vazia.status, await vazia.text()], [200, '']);
  });

  test('internet travada: depois de uma espera longa, os próximos não esperam de novo por um tempo', async (t) => {
    // No passado, para a pausa não alcançar os outros testes.
    let agora = Date.now() - DIA;
    t.mock.method(Date, 'now', () => agora);
    let tentativas = 0;
    const falhar = (demora) => { globalThis.fetch = async () => { tentativas += 1; agora += demora; throw new TypeError('fetch failed'); }; };
    falhar(10);
    for (let i = 0; i < 3; i += 1) assert.equal((await pedir('/api/conversas/canais')).status, 503);
    assert.equal(tentativas, 3, 'falha na hora não segura ninguém: cada um tenta');
    falhar(10_000);
    for (let i = 0; i < 3; i += 1) assert.equal((await pedir('/api/conversas/canais')).status, 503);
    assert.equal(tentativas, 4);
    agora += 30_000;
    responder(() => Response.json({ ok: true }));
    assert.equal((await pedir('/api/conversas/canais')).status, 200);
  });

  test('pedido grande demais nem sai do computador', async () => {
    visto = null;
    responder(() => Response.json({}));
    assert.equal((await pedir('/api/relatos', 'x'.repeat(6 * 1024 * 1024 + 1))).status, 413);
    assert.equal(visto, null);
    assert.equal((await pedir('/api/relatos', 'x'.repeat(6 * 1024 * 1024))).status, 200, 'até o teto da API, passa');
  });

  test('instalador sem o endereço, ou com endereço sem https, diz o que fazer', async () => {
    process.env.ORTUS_SITE_URL = 'http://site.local';
    assert.equal(enderecoDoSite(), '');
    assert.equal((await pedir('/api/relatos')).status, 503);
    process.env.ORTUS_SITE_URL = 'http://127.0.0.1:4000';
    assert.equal(enderecoDoSite(), 'http://127.0.0.1:4000');
  });
});

// ------------------------------------------------------- versão, processos, disco
describe('aviso de versão nova', () => {
  const nova = { versao: '0.10.0', minima: '0.9.0', baixar: 'https://exemplo.com/Ortus-Setup-0.10.0.exe', novidades: ['uma', 2, 'x'.repeat(300)] };

  test('compara número a número, não como texto', () => {
    assert.ok(comparar('0.9.0', '0.10.0') < 0);
    assert.ok(comparar('1.0.0', '0.10.0') > 0);
    assert.equal(comparar('0.2.0', '0.2.0'), 0);
    assert.equal(comparar('nada', '0.2.0'), 0);
  });

  test('avisa quem está atrás, e diz quando está atrás demais', () => {
    assert.deepEqual(lerAviso(nova, '0.9.0'), { versao: '0.10.0', baixar: nova.baixar, novidades: ['uma', 'x'.repeat(200)], obrigatoria: false });
    assert.equal(lerAviso(nova, '0.8.9').obrigatoria, true);
    assert.equal(lerAviso(nova, '0.10.0'), null);
    assert.equal(lerAviso(nova, '0.11.0'), null);
  });

  test('arquivo inválido, sem endereço ou com http não avisa ninguém', () => {
    for (const dados of [null, {}, { versao: 'x' }, { ...nova, baixar: '' }, { ...nova, baixar: 'http://exemplo.com/a.exe' }, { ...nova, baixar: 'javascript:alert(1)' }]) assert.equal(lerAviso(dados, '0.1.0'), null);
    const publicado = JSON.parse(fs.readFileSync(new URL('../public/assets/aplicativo.json', import.meta.url), 'utf8'));
    assert.equal(comparar(publicado.versao, publicado.minima) >= 0, true, 'o arquivo do site nunca exige mais do que a versão que ele oferece');
  });

  test('sem internet fica com o último aviso', async () => {
    let fora = false;
    const aviso = criarAvisoDeVersao({ site: 'https://site.local', versao: '0.1.0', buscar: async () => { if (fora) throw new TypeError('fetch failed'); return Response.json(nova); } });
    assert.equal((await aviso.conferir()).versao, '0.10.0');
    fora = true;
    assert.equal((await aviso.conferir()).versao, '0.10.0');
  });

  // O indicador como a pessoa o vê, sem ela tocar nele: o componente de verdade, com os estados já preenchidos.
  function indicador(estado, { aberto = false } = {}) {
    const { ModuleKind, JsxEmit, transpileModule } = require('typescript');
    const fonte = fs.readFileSync(new URL('../components/dashboard/SyncStatus.tsx', import.meta.url), 'utf8');
    const js = transpileModule(fonte, { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const cheio = { estado: 'sincronizado', pendentes: 0, conflitos: 0, avisos: 0, arquivos: { esperando: 0, parados: 0 }, ultimoEnvioOk: null, recado: null, versao: '0.2.0', atualizacao: null, ...estado };
    const valores = [true, cheio, aberto, false, false]; // desktop, estado, aberto, forcando, navegadorOffline
    const react = { useState: () => [valores.shift(), () => {}], useEffect: () => {}, useCallback: (f) => f, useRef: () => ({ current: null }) };
    const modulo = { exports: {} };
    new Function('require', 'module', 'exports', js)((nome) => (nome === 'react' ? react : nome === '@/lib/local/cliente' ? {} : require(nome)), modulo, modulo.exports);
    return require('react-dom/server').renderToStaticMarkup(modulo.exports.default());
  }

  test('o indicador fechado já diz que saiu uma versão nova', () => {
    const semAviso = indicador({});
    assert.ok(semAviso.includes('Sincronizado') && !semAviso.includes('Versão nova'));
    const comAviso = indicador({ atualizacao: { versao: '0.3.0', obrigatoria: false } });
    assert.match(comAviso, /<button[^>]*aria-label="Backup: Sincronizado\. Há uma versão nova do Ortus"[^>]*>.*Versão nova<\/span><\/button>/s);
    assert.ok(!comAviso.includes('Sincronizar agora'), 'fechado');
    assert.match(indicador({ estado: 'offline', pendentes: 3, atualizacao: { versao: '0.3.0', obrigatoria: false } }), /Sem internet.*>3<.*Versão nova/s);
    assert.match(indicador({ atualizacao: { versao: '0.3.0', obrigatoria: true } }), /Atualize o Ortus/);
    assert.match(indicador({ atualizacao: { versao: '0.3.0', obrigatoria: false } }, { aberto: true }), /href="\/configuracoes\/sincronizacao"[^>]*>Há uma versão nova do Ortus \(0\.3\.0\)\./);
  });
});

describe('processos que sobraram de um fechamento forçado', () => {
  const registro = (arquivo, vivos) => {
    const mortos = [];
    return { mortos, r: criarRegistroDeFilhos({ arquivo, programa: (pid) => vivos[pid] ?? '', matar: (pid) => mortos.push(pid) }) };
  };

  test('encerra os do próprio Ortus; número reaproveitado por outro programa e processo desta execução ficam', () => {
    const arquivo = path.join(pasta, 'filhos.json');
    const antes = registro(arquivo, {}).r;
    for (const pid of [101, 102, 103]) antes.anotar(pid, '/programas/Ortus.exe');
    const { mortos, r } = registro(arquivo, { 101: 'Ortus.exe', 102: 'chrome.exe', 103: 'ORTUS.EXE' });
    assert.equal(r.encerrarOrfaos([103]), true);
    assert.deepEqual(mortos, [101]);
  });

  test('fechamento normal não deixa rastro, e queda deixa', () => {
    const arquivo = path.join(pasta, 'filhos2.json');
    const primeira = registro(arquivo, {}).r;
    assert.equal(primeira.encerrarOrfaos(), false, 'primeira abertura');
    primeira.anotar(7, 'Ortus.exe');
    primeira.despedir();
    primeira.esquecer(7);
    assert.equal(registro(arquivo, {}).r.encerrarOrfaos(), false, 'depois de fechar direito');
    assert.equal(registro(arquivo, {}).r.encerrarOrfaos(), true, 'depois de cair');
    fs.writeFileSync(arquivo, '{pela metade');
    assert.equal(registro(arquivo, {}).r.encerrarOrfaos(), true, 'arquivo cortado no meio');
  });
});

test('porta ocupada: abre na próxima da lista, e com todas ocupadas numa sorteada', async () => {
  const ocupar = () => new Promise((resolve) => {
    const servidor = net.createServer();
    servidor.listen(0, '127.0.0.1', () => resolve(servidor));
  });
  const [a, b] = [await ocupar(), await ocupar()];
  const portas = [a.address().port, b.address().port];
  await new Promise((resolve) => b.close(resolve));
  assert.equal(await portaDaJanela(portas), portas[1]);
  const sorteada = await portaDaJanela([portas[0]]);
  assert.ok(sorteada > 0 && sorteada !== portas[0]);
  a.close();
});

test('gravação em disco: troca o arquivo inteiro e não deixa sobra quando falha', () => {
  const arquivo = path.join(fs.mkdtempSync(path.join(pasta, 'disco-')), 'a.json');
  gravarInteiro(arquivo, 'um');
  gravarInteiro(arquivo, Buffer.from('dois'));
  assert.equal(fs.readFileSync(arquivo, 'utf8'), 'dois');
  const pastaNoLugar = path.join(path.dirname(arquivo), 'b.json');
  fs.mkdirSync(pastaNoLugar);
  fs.writeFileSync(path.join(pastaNoLugar, 'x'), '');
  assert.throws(() => gravarInteiro(pastaNoLugar, 'x'));
  assert.deepEqual(fs.readdirSync(path.dirname(arquivo)).sort(), ['a.json', 'b.json']);
});

// ----------------------------------------------------------- consulta local
describe('consulta das telas no banco do computador', () => {
  let pedidos = [];
  let responder = () => ({ dados: [] });
  beforeEach(() => {
    pedidos = [];
    globalThis.fetch = async (url, opcoes) => {
      assert.equal(url, '/api/local/db', 'no aplicativo as telas não falam com a nuvem');
      const corpo = JSON.parse(opcoes.body);
      pedidos.push(corpo);
      const { status = 200, ...dados } = responder(corpo);
      return Response.json(dados, { status });
    };
  });

  test('no aplicativo o modo é local desde o começo, sem perguntar', async () => {
    assert.equal(modoDadosSincrono(), 'local');
    assert.equal(await modoDados(), 'local');
    assert.deepEqual(pedidos, []);
  });

  test('ordem com vazios, corte e contagem junto com as linhas', async () => {
    responder = ({ op }) => (op === 'count' ? { total: 41 } : { dados: [{ id: 1, nome: 'Ana', cor: 'x' }] });
    const r = await tabelas.from('pacientes').select('id, nome', { count: 'exact' }).order('nome', { ascending: false, nullsFirst: false }).range(20, 39);
    assert.deepEqual([r.data, r.error, r.count], [[{ id: 1, nome: 'Ana' }], null, 41]);
    assert.deepEqual([pedidos[0].ordem, pedidos[0].limite, pedidos[0].offset], [[{ col: 'nome', asc: false, nulosPrimeiro: false }], 20, 20]);
  });

  test('embutidos: um para um, um para muitos, e tabela que não fica no computador vem vazia', async () => {
    responder = ({ tabela }) => ({
      agendamentos: { dados: [{ id: 1, paciente_id: 'p1', rede_id: 9 }, { id: 2, paciente_id: 'p2', rede_id: 9 }] },
      pacientes: { dados: [{ id: 'p1', nome: 'Ana', cpf: '1' }] },
      lembretes_agenda: { dados: [{ id: 7, agendamento_id: 1, canal: 'sms' }, { id: 8, agendamento_id: 1, canal: 'whatsapp' }] },
      redes: { status: 404, erro: 'x', codigo: 'fora_do_computador' },
    })[tabela];
    const { data, error } = await tabelas.from('agendamentos').select('id, pacientes(nome), lembretes_agenda(canal), redes(nome)');
    assert.equal(error, null);
    assert.deepEqual(data, [
      { id: 1, pacientes: { nome: 'Ana' }, lembretes_agenda: [{ canal: 'sms' }, { canal: 'whatsapp' }], redes: null },
      { id: 2, pacientes: null, lembretes_agenda: [], redes: null },
    ]);
  });

  test('leitura que falha é erro, nunca lista vazia', async () => {
    responder = ({ tabela }) => (tabela === 'pacientes' ? { dados: [{ id: 'p1' }] } : { status: 500, erro: 'Falha.' });
    const embutido = await tabelas.from('pacientes').select('id, paciente_evolucoes(texto)');
    assert.equal(embutido.data, null);
    assert.equal(embutido.error.message, 'Falha.');
    responder = () => ({ status: 409, erro: 'Isto mudou em outra tela.', codigo: 'P0001' });
    const { error } = await tabelas.from('pacientes').update({ nome: 'x' }).eq('id', 'p1').select('id');
    assert.deepEqual([error.message, error.code], ['Isto mudou em outra tela.', 'P0001']);
  });

  test('editar o que não existe mais é erro, e não "salvo"', async () => {
    responder = () => ({ dados: null });
    await assert.rejects(atualizar('pacientes', 'p1', { nome: 'x' }), { code: 'P0001' });
  });

  test('lista da Sincronização que não pôde ser lida é erro, e não "nada para decidir"', async () => {
    globalThis.fetch = async () => Response.json({ erro: 'Conferindo o seu acesso.', codigo: 'P0001' }, { status: 503 });
    await assert.rejects(listarConflitosUI(), { message: 'Conferindo o seu acesso.', code: 'P0001' });
    await assert.rejects(listarArquivosUI(), { message: 'Conferindo o seu acesso.', code: 'P0001' });
  });

  test('filtro que o banco do computador não conhece é erro, não é pulado', async () => {
    responder = () => ({ dados: [{ id: 1 }] });
    assert.match((await tabelas.from('pacientes').select('id').or('nome.fts.ana,id.eq.1')).error.message, /não conheço: nome\.fts\.ana/);
    assert.match((await tabelas.from('pacientes').select('id').not('nome', 'like', 'a%')).error.message, /não conheço: not\.like/);
    assert.deepEqual(pedidos, []);
  });

  test('uma linha: nenhuma é erro em single e nulo em maybeSingle', async () => {
    responder = () => ({ dados: [] });
    assert.equal((await tabelas.from('pacientes').select('id').single()).error.code, 'sem_linha_unica');
    assert.deepEqual(await tabelas.from('pacientes').select('id').maybeSingle(), { data: null, error: null });
  });

  test('gravação vai num pedido só, com o filtro e as chaves', async () => {
    responder = () => ({ dados: [{ id: 5, canal: 'sms' }] });
    await tabelas.from('lembretes_agenda').upsert({ agendamento_id: 1, canal: 'sms' }, { onConflict: 'agendamento_id,canal', ignoreDuplicates: true });
    const { data } = await tabelas.from('pacientes').update({ nome: 'x' }).eq('id', 'p1').eq('updated_at', 'z').select('id');
    assert.deepEqual([pedidos[0].op, pedidos[0].chaves, pedidos[0].ignorarRepetidos], ['upsert', ['agendamento_id', 'canal'], true]);
    assert.deepEqual([pedidos[1].op, pedidos[1].filtros.length, data], ['update', 2, [{ id: 5 }]]);
    assert.equal(pedidos.length, 2);
  });
});

// ------------------------------------------------------ textos da Sincronização
describe('o que a tela de Sincronização escreve', () => {
  const conflito = (dados) => ({ id: 1, tabela: 'pacientes', linha_id: 'p1', clinica_id: '1', versao_local: null, versao_remota: null, escolhido: 'remoto', resolucao: 'auto', detectado_em: '2026-12-23T12:00:00Z', ...dados });

  test('disputa mostra só os campos em disputa, com nome de gente', () => {
    const campos = textos.camposDoConflito(conflito({
      versao_local: { nome: 'Ana' }, versao_remota: { nome: 'Ana' },
      campos: [
        { coluna: 'telefone', nosso: '821', deles: '829' },
        { coluna: 'ficha_medica', caminho: ['odontograma', '16'], nosso: { cond: 'normal', faces: {} }, deles: undefined },
        { coluna: 'profissional_id', nosso: 5, deles: 6 },
        { coluna: 'valor', nosso: 100.5, deles: null },
      ],
    }), { profissionais: new Map([['5', 'Dra. Bia']]) });
    assert.deepEqual(campos.map((c) => c.rotulo), ['Telefone', 'Odontograma, dente 16', 'Profissional', 'Valor']);
    assert.deepEqual([campos[1].aqui, campos[1].nuvem, campos[2].aqui, campos[2].nuvem, campos[3].nuvem], ['Sem marcação', 'Sem marcação', 'Dra. Bia', 'Outra pessoa', '(vazio)']);
    assert.match(campos[3].aqui, /R\$\s100,50/);
  });

  test('edição recusada mostra o que a pessoa tinha feito', () => {
    const c = conflito({ resolucao: 'recusado', motivo: 'regra', frase: 'Este horário já está ocupado.', operacao: { op: 'update', mudancas: { data_hora: { de: '2026-12-24T12:00:00Z', para: '2026-12-24T13:00:00Z' }, status: { de: 'agendado', para: 'em_andamento' } } } });
    assert.deepEqual(textos.camposDoConflito(c).map((x) => x.rotulo), ['Data e hora', 'Situação']);
    assert.equal(textos.camposDoConflito(c)[1].aqui, 'Em andamento');
    const feita = conflito({ resolucao: 'recusado', motivo: 'consulta', operacao: { op: 'update', mudancas: { status: { de: 'confirmado', para: 'concluido' } } } });
    assert.equal(textos.camposDoConflito(feita)[0].aqui, 'Concluído');
    assert.equal(textos.textosDoConflito(c).explicacao, 'Este horário já está ocupado.');
  });

  test('evolução que não subiu aparece com o texto inteiro: pode ser a única cópia', () => {
    const texto = 'Paciente relata dor. '.repeat(30).trim();
    const c = conflito({ tabela: 'paciente_evolucoes', resolucao: 'recusado', motivo: 'vinculo', operacao: { op: 'insert' }, versao_local: { id: 'e1', texto, paciente_id: 'p1' } });
    assert.equal(textos.camposDoConflito(c).find((x) => x.rotulo === 'Texto').aqui, texto);
    assert.match(textos.textosDoConflito(c).confirmarRemoto, /não volta/);
  });

  test('o odontograma e a ficha inteiros aparecem dente a dente, e não "(sem detalhes)"', () => {
    const cariado = { cond: 'normal', faces: { O: 'carie' } };
    const [odontograma, ficha] = textos.camposDoConflito(conflito({
      campos: [
        { coluna: 'ficha_medica', caminho: ['odontograma'], nosso: { 16: cariado, 26: { cond: 'coroa', faces: {} }, 11: null }, deles: {} },
        { coluna: 'ficha_medica', nosso: { odontograma: { 16: cariado }, condicoes: ['Asma'], Gestante: true, hof_fotos: [], texto_livre: '' }, deles: null },
      ],
    }));
    assert.match(odontograma.aqui, /^Dente 16: .*cárie\. Dente 26: Coroa$/);
    assert.equal(odontograma.nuvem, 'Sem marcação');
    assert.match(ficha.aqui, /^Odontograma: Dente 16: .*\. Condições: Asma\. Gestante: Sim$/);
    const ponto = textos.camposDoConflito(conflito({ campos: [{ coluna: 'ficha_medica', caminho: ['marcacoes_hof', { id: 'a' }], nosso: { id: 'a', x: 0.31, y: 0.2, texto: 'glabela', tipo: 'toxina' }, deles: undefined }] }))[0];
    assert.equal(ponto.aqui, 'Texto: glabela, Tipo: Toxina');
  });

  test('a lista de condições que só passou a existir não vira linha na tela', () => {
    const edicao = (json) => textos.camposDoConflito(conflito({ resolucao: 'recusado', motivo: 'consulta', operacao: { op: 'update', mudancas: { ficha_medica: { json } } } })).map((c) => [c.rotulo, c.aqui, c.nuvem]);
    const nasceu = { caminho: ['condicoes'], para: [], nasce: true, soltas: true };
    assert.deepEqual(edicao([nasceu, { caminho: ['condicoes', { texto: 'asma' }], para: 'Asma' }]), [['Condições', 'Asma', '(não tem)']]);
    assert.deepEqual(edicao([nasceu]), [['Condições', '(vazio)', '(não tem)']]);
  });

  test('exclusão de um lado, edição do outro', () => {
    const c = conflito({ versao_remota: { nome: 'Ana', status: 'ativo' } });
    assert.equal(textos.textosDoConflito(c).local, 'Manter excluído');
    assert.equal(textos.camposDoConflito(c)[0].aqui, 'Registro excluído');
    assert.equal(textos.textosDoConflito(c).explicacao, '');
    // Quem é da unidade antiga vê como excluído o que só mudou de unidade.
    assert.match(textos.textosDoConflito(conflito({ versao_local: { nome: 'Ana' } })).explicacao, /excluído, ou passou para uma unidade/);
  });

  test('dinheiro que a nuvem não aceitou aparece com o valor', () => {
    const recusado = (tabela, versao_local) => textos.camposDoConflito(conflito({ tabela, versao_local, resolucao: 'recusado', motivo: 'permissao', operacao: { op: 'insert' } })).map((c) => `${c.rotulo}: ${c.aqui.replace(/\s/g, ' ')}`);
    assert.deepEqual(recusado('paciente_debitos', { descricao: 'Canal', status: 'pago', valor: 300 }), ['Descrição: Canal', 'Situação: Pago', 'Valor: R$ 300,00']);
    assert.equal(recusado('agendamentos', { procedimento: 'Limpeza', data_hora: '2026-12-24T12:00:00Z', status: 'concluido', valor: 200 }).at(-1), 'Valor: R$ 200,00');
  });

  test('orçamento decidido em dois lugares: a lista diz o que vai junto, e o aviso diz o que mudou', () => {
    const disputa = conflito({ tabela: 'orcamentos', versao_local: {}, versao_remota: {}, campos: [{ coluna: 'status', nosso: 'aprovado', deles: 'recusado' }] });
    assert.match(textos.textosDoConflito(disputa).explicacao, /cobrança em aberto e os tratamentos planejados .* saem junto/);
    assert.equal(textos.textosDoConflito({ ...disputa, campos: [{ coluna: 'status', nosso: 'enviado', deles: 'recusado' }] }).explicacao, '');
    const aviso = (aqui, agora) => textos.textoDoAviso(conflito({ tabela: 'orcamentos', resolucao: 'aviso', motivo: 'orcamento_mudou', versao_local: { valor_total: aqui }, versao_remota: { valor_total: agora } })).texto.replace(/\s/g, ' ');
    assert.match(aviso(200, 500), /aqui era R\$ 200,00 e agora é R\$ 500,00/);
    assert.match(aviso(200, 200), /^A situação dele mudou em outra tela\./);
  });

  test('avisos dizem o que aconteceu e com quem', () => {
    const encaixe = textos.textoDoAviso(conflito({ tabela: 'agendamentos', resolucao: 'aviso', motivo: 'horario_ocupado', versao_remota: { data_hora: '2026-12-24T12:00:00Z' } }));
    assert.match(encaixe.titulo, /encaixe: .*24\/12\/2026/);
    const perdeu = textos.textoDoAviso(conflito({ tabela: 'clinicas', resolucao: 'aviso', motivo: 'acesso_retirado', versao_local: { nome: 'Centro', descartadas: { pacientes: 2, agendamentos: 1 } } }));
    assert.match(perdeu.titulo, /Centro/);
    assert.match(perdeu.texto, /Paciente \(2\), Agendamento \(1\)/);
    assert.match(textos.textoDoAviso(conflito({ resolucao: 'aviso', motivo: 'exclusao_recusada', frase: 'Paciente com débito.' })).texto, /^Paciente com débito\. O registro voltou/);
  });

  test('arquivo pelo nome que a pessoa deu', () => {
    const P = '11111111-1111-4111-8111-111111111111';
    assert.equal(textos.nomeDoArquivo({ caminho: `pacientes/${P}/documentos/1760000000000_raio-x.jpg`, op: 'enviar' }), 'Documento raio-x.jpg');
    assert.equal(textos.nomeDoArquivo({ caminho: `pacientes/${P}/avatar.jpg`, op: 'enviar' }), 'Foto de perfil');
    assert.equal(textos.nomeDoArquivo({ caminho: `pacientes/${P}/hof/1.jpg`, op: 'apagar' }), 'Exclusão: Foto da harmonização facial');
  });
});
