// Testes de tela: abre o Ortus num navegador de verdade e faz o que a pessoa faz.
// As outras baterias conferem banco e rotas; esta confere o que aparece e o que a tela grava.
// Uso (ambiente e app no ar):  node telas.mjs            todos
//                              node telas.mjs ficha      só os grupos com esse nome
// Cada assunto maior tem o seu arquivo telas-<assunto>.mjs, que exporta `grupos` (e `sozinhos`, se mexer no ambiente inteiro).
import fs from 'node:fs';
import { ok as anotar, fim, sql, TESTE } from './util.mjs';
import { abrirNavegador, aparece, ate, clicar, escolherUnidade, esperar, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const ANA = 'ana.admin@maissorriso.test';
const BIA = 'bia.recepcao@maissorriso.test';
const DONO = 'gabriel@ortus.test';

const lento = (ms) => fetch(`${TESTE}/atraso?ms=${ms}`);
const pacienteDe = async (nome) => (await sql('SELECT id, clinica_id FROM pacientes WHERE nome = $1', [nome]))[0];
const fichaDe = async (id) => (await sql('SELECT ficha_medica FROM pacientes WHERE id = $1', [id]))[0]?.ficha_medica;

const FICHA_CHEIA = {
  odontograma: { 16: { status: 'carie', faces: { O: 'carie' } }, 21: { status: 'restaurado' } },
  texto_livre: 'Canal no 36 em agosto.',
  marcacoes_hof: [{ id: 'hof-1', x: 40, y: 30, tipo: 'botox', dosagem: '4 U' }],
  condicoes: ['Alergia Antibiótico', 'Hipertensão'],
  medicamentos: ['Losartana 50 mg'],
  observacoes_clinicas: 'Prefere consulta de manhã.',
};
/** O mesmo conteúdo dá o mesmo texto: o banco devolve as chaves do JSON em outra ordem. */
const emOrdem = (v) => JSON.stringify(v, (_chave, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
/** O que tinha na ficha e não está mais lá (ou mudou). Chave nova não conta. */
const perdido = (depois) => Object.keys(FICHA_CHEIA).filter((k) => {
  const antes = FICHA_CHEIA[k];
  const agora = depois?.[k];
  if (k === 'odontograma') return !Object.keys(antes).every((dente) => JSON.stringify(agora || {}).includes(dente));
  return emOrdem(agora) !== emOrdem(antes);
});

// Um grupo por assunto. Rodam juntos (cada um com a sua janela); os de `SOZINHOS` mudam o ambiente
// inteiro (internet lenta, por exemplo) e rodam antes, um por vez.
const SOZINHOS = new Set(['ficha']);
const grupos = {
  async ficha(nav, ok) {
    const { id } = await pacienteDe('Marina Souza Alves');
    await sql('UPDATE pacientes SET ficha_medica = $2::jsonb WHERE id = $1', [id, JSON.stringify(FICHA_CHEIA)]);
    const ana = await pessoa(nav, ANA);
    const p = ana.pagina;
    await escolherUnidade(p, 'Mais Sorriso Centro');
    await escolherUnidade(p, 'Mais Sorriso');
    await irPara(p, '/pacientes');
    ok('a lista de pacientes abre', await aparece(p, 'Marina Souza Alves'));

    await lento(1500);
    await clicar(p, 'Marina Souza Alves', { exato: false, seletor: 'a, button, tr, [role=button], li, div[class*=cursor-pointer]' });
    await ate(async () => p.url().includes(`/pacientes/${id}`), { tempo: 15000 });
    await esperar(9000);
    await lento(0);
    await esperar(1500);
    const sumiu = perdido(await fichaDe(id));
    ok('abrir a ficha com internet lenta não apaga nada', sumiu.length === 0, `sumiu: ${sumiu.join(', ')}`);

    await sql('UPDATE pacientes SET ficha_medica = $2::jsonb WHERE id = $1', [id, JSON.stringify(FICHA_CHEIA)]);
    await irPara(p, `/pacientes/${id}`);
    await aparece(p, 'Marina Souza Alves');
    ok('o aviso de alergia aparece na ficha aberta no computador', await aparece(p, /alergia/i, { tempo: 6000 }));
    await ana.fechar();
  },

  async busca(nav, ok) {
    const ana = await pessoa(nav, ANA);
    const p = ana.pagina;
    await escolherUnidade(p, 'Mais Sorriso');
    await irPara(p, '/pacientes');
    await aparece(p, 'Marina Souza Alves');
    await p.evaluate(() => [...document.querySelectorAll('input')].find((i) => /buscar|nome/i.test(i.placeholder || ''))?.focus());
    await p.keyboard.type('luiza', { delay: 30 });
    ok('buscar "luiza" mostra a Luiza', await aparece(p, 'Luiza Fernandes'));
    ok('buscar "luiza" esconde os outros', Boolean(await ate(async () => !(await texto(p)).includes('Pedro Henrique Costa'), { tempo: 5000 })));
    await ana.fechar();
  },

  async acesso(nav, ok) {
    const bia = await pessoa(nav, BIA);
    const p = bia.pagina;
    await irPara(p, '/financeiro');
    ok('recepção sem Financeiro não abre o caixa', Boolean(await ate(async () => p.url().includes('/dashboard'), { tempo: 8000 })), p.url());
    // Quem tem uma clínica só não precisa da opção; quem a escolhe não pode ganhar módulo com ela.
    await irPara(p, '/selecao');
    if (await aparece(p, /todas as cl[ií]nicas/i, { tempo: 5000 })) {
      await clicar(p, 'Todas as clínicas', { exato: false, seletor: 'button' });
      await ate(async () => p.url().includes('/dashboard'));
      await esperar(2500);
    }
    // Pelo menu, sem recarregar a página: é o caminho que só o guarda da tela confere.
    await p.evaluate(() => document.querySelector('a[href="/financeiro"]')?.click());
    await esperar(4000);
    ok('escolher "Todas as clínicas" não abre o Financeiro para quem não tem', !p.url().includes('/financeiro'), p.url());
    await bia.fechar();
  },

  async celular(nav, ok) {
    const ana = await pessoa(nav, ANA, { janela: CELULAR });
    const p = ana.pagina;
    await escolherUnidade(p, 'Mais Sorriso');
    for (const caminho of ['/dashboard', '/agenda', '/pacientes', '/financeiro', '/orcamentos', '/relatorios', '/tarefas']) {
      await irPara(p, caminho);
      await esperar(1200);
      const sobra = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(`${caminho} cabe na largura do celular`, sobra <= 1, `sobram ${sobra}px`);
    }
    ok('nenhum erro de página no caminho', ana.erros.length === 0, ana.erros[0]);
    await ana.fechar();
  },
};

for (const arquivo of fs.readdirSync(import.meta.dirname).filter((f) => /^telas-.+\.mjs$/.test(f)).sort()) {
  const extra = await import(`./${arquivo}`);
  for (const [nome, grupo] of Object.entries(extra.grupos)) {
    if (grupos[nome]) throw new Error(`Dois grupos de tela com o nome "${nome}" (${arquivo}).`);
    grupos[nome] = grupo;
  }
  for (const nome of extra.sozinhos || []) SOZINHOS.add(nome);
}

const pedidos = process.argv.slice(2);
const escolhidos = Object.keys(grupos).filter((g) => pedidos.length === 0 || pedidos.some((x) => g.includes(x)));
const navegador = await abrirNavegador();
// Computador ocupado faz um clique chegar antes da tela. O grupo que falha roda de novo no fim, sozinho: reprova quem falha
// duas vezes. O que precisou repetir fica escrito, porque um tropeço que volta sempre no mesmo lugar é defeito.
const repetir = [];
async function rodar(g, segundaVez = false) {
  const inicio = Date.now();
  const notas = [];
  try {
    await grupos[g](navegador, (nome, cond, extra) => { notas.push([nome, cond, extra]); return Boolean(cond); });
  } catch (e) {
    notas.push(['chegou ao fim', false, e.message]);
  }
  if (!segundaVez && notas.some(([, cond]) => !cond)) {
    repetir.push(g);
    for (const [nome, cond, extra] of notas) if (!cond) console.log(`REPETE [${g}] ${nome}${extra ? ` — ${extra}` : ''}`);
  } else for (const [nome, cond, extra] of notas) anotar(`[${g}] ${nome}`, cond, extra);
  console.log(`      (${g}: ${((Date.now() - inicio) / 1000).toFixed(0)} s)`);
}
try {
  for (const g of escolhidos.filter((x) => SOZINHOS.has(x))) {
    await rodar(g);
    await lento(0);
  }
  // Poucas janelas por vez: com muitas, o computador fica lento e a espera das telas estoura à toa.
  const fila = escolhidos.filter((x) => !SOZINHOS.has(x));
  const vagas = Math.max(1, Number(process.env.JANELAS || 4));
  await Promise.all(Array.from({ length: vagas }, async () => { while (fila.length) await rodar(fila.shift()); }));
  for (const g of repetir) {
    await lento(0);
    await rodar(g, true);
  }
  if (repetir.length) console.log(`\nPrecisaram repetir: ${repetir.join(', ')}`);
} finally {
  await lento(0);
  await navegador.close();
}
fim();
