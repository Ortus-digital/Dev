// Configurações, Equipe e Tratamentos: planilhas, importação entre unidades, fuso pelo estado, cargo, comissão e avaliação.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CARGOS, agendaDoCargo, formatarValorComissao, lerValorComissao, opcoesDeCargo, valorComissaoNoCampo,
} from '@/app/ajustes/equipe/regrasEquipe';
import { baixarTabelaTratamentos, planilhaDeTratamentos } from '@/lib/exportarTratamentos';
import { fusoDoEstado } from '@/lib/fusoDoEstado';
import { PREFS_PADRAO, juntarPreferencias, lerConfigImportada } from '@/lib/importarConfiguracoes';
import { enderecoEmLinha, montarPlanilha } from '@/lib/planilha';
import { pareceAvaliacao } from '@/lib/precoTratamento';

// ---------------------------------------------------------------- planilhas
test('planilha: ponto e vírgula, vírgula no número, acento e nada que vire fórmula', () => {
  const texto = montarPlanilha(['Nome', 'Valor'], [['Ana "Bia"\nSá', 1250.5], ['=SOMA(A1)', 0], ['-', null]]);
  assert.equal(texto, '\uFEFF"Nome";"Valor"\n"Ana ""Bia"" Sá";"1250,50"\n"\'=SOMA(A1)";"0,00"\n"\'-";""');
});

test('endereço do paciente numa coluna: o que há no cadastro, e o campo antigo de reserva', () => {
  assert.equal(
    enderecoEmLinha({ rua: 'Rua das Flores', numero: '100', complemento: 'ap 4', bairro: 'Centro', cidade: 'Campinas', uf: 'SP', cep: '13000-000', endereco: 'velho' }),
    'Rua das Flores, 100, ap 4 - Centro - Campinas/SP - CEP 13000-000',
  );
  assert.equal(enderecoEmLinha({ cidade: 'Campinas', uf: null, rua: '  ' }), 'Campinas');
  assert.equal(enderecoEmLinha({ endereco: ' Av. Brasil, 9 ' }), 'Av. Brasil, 9');
  assert.equal(enderecoEmLinha({}), '');
});

test('tabela de tratamentos: Particular na frente, preço de cada convênio e quem ele não cobre', () => {
  const linhas = planilhaDeTratamentos({
    planos: [{ id: 'z', nome: 'Zeta', tipo: 'convenio' }, { id: 'p', nome: 'Particular', tipo: 'particular' }, { id: 'a', nome: 'Alfa', tipo: 'convenio' }],
    especialidades: [{ id: 'e', nome: 'Clínica geral' }],
    tratamentos: [
      { id: 1, nome: 'Limpeza', especialidade_id: 'e', valor_sugerido: '1250.50', custo_padrao: null, codigo_tuss_padrao: '81000065', ativo: true },
      { id: 2, nome: 'Outro', especialidade_id: null, valor_sugerido: 0, custo_padrao: 5, codigo_tuss_padrao: null, ativo: false },
    ],
    precos: [{ plano_id: 'a', tratamento_id: 1, valor: 90, custo: 10, codigo_tuss: null, ativo: true }],
  }).split('\n').slice(1);
  assert.deepEqual(linhas, [
    '"Particular";"Clínica geral";"Limpeza";"1250,50";"";"81000065";"sim"',
    '"Particular";"";"Outro";"0,00";"5,00";"";"não"',
    '"Alfa";"Clínica geral";"Limpeza";"90,00";"10,00";"";"sim"',
    '"Alfa";"";"Outro";"";"";"";"não"',
    '"Zeta";"Clínica geral";"Limpeza";"";"";"";"não"',
    '"Zeta";"";"Outro";"";"";"";"não"',
  ]);
});

test('exportar a tabela lê tudo, mesmo quando o banco devolve no máximo mil linhas por vez', async () => {
  const planos = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, nome: i ? `Convênio ${i}` : 'Particular', tipo: i ? 'convenio' : 'particular' }));
  const tratamentos = Array.from({ length: 1250 }, (_, i) => ({ id: i + 1, nome: `T${i + 1}`, especialidade_id: null, valor_sugerido: 10, custo_padrao: null, codigo_tuss_padrao: null, ativo: true }));
  const precos = planos.slice(1).flatMap((p) => tratamentos.map((t) => ({ plano_id: p.id, tratamento_id: t.id, valor: 50, custo: null, codigo_tuss: null, ativo: true })));
  const tabelas = { planos, especialidades: [], tratamentos_base: tratamentos, planos_tratamentos: precos };
  const db = { from: (tabela) => {
    const q = { select: () => q, eq: () => q, in: () => q, order: () => q, range: async (de, ate) => ({ data: tabelas[tabela].slice(de, Math.min(ate + 1, de + 1000)), error: null }) };
    return q;
  } };
  let baixado = null;
  const antes = { document: globalThis.document, criar: URL.createObjectURL, soltar: URL.revokeObjectURL };
  globalThis.document = { createElement: () => ({ click() {} }) };
  URL.createObjectURL = (blob) => { baixado = blob; return 'blob:x'; };
  URL.revokeObjectURL = () => {};
  try {
    await baixarTabelaTratamentos(db, 1);
  } finally {
    globalThis.document = antes.document;
    URL.createObjectURL = antes.criar;
    URL.revokeObjectURL = antes.soltar;
  }
  const linhas = (await baixado.text()).split('\n').slice(1);
  assert.equal(linhas.length, 7500);
  assert.equal(linhas.filter((l) => l.includes('"50,00"') && l.endsWith('"sim"')).length, 6250, 'todos os preços de convênio');
});

// ---------------------------------------------------------------- importar configurações
const ARQUIVO = {
  versao: 1,
  unidade: { id: '1', nome: 'Matriz' },
  preferencias: {
    nome_clinica: 'Matriz', slogan: 'Sorria', cnpj: '11.111.111/0001-11', cabecalho_documentos: 'Rua A', rodape_documentos: 'Matriz agradece',
    duracao_consulta_padrao: 45, cor_tema: 'rose', horario_abertura: '07:00', dias_atendimento: { seg: true },
  },
};
const FILIAL = { ...PREFS_PADRAO, nome_clinica: 'Filial', cnpj: '22.222.222/0002-22', cabecalho_documentos: 'Rua B', rodape_documentos: 'Filial agradece', cor_tema: 'blue', horario_abertura: '09:00' };

test('levar os ajustes para outra unidade não leva o nome, o CNPJ, o cabeçalho nem o rodapé', () => {
  const lido = lerConfigImportada(ARQUIVO);
  assert.equal(lido.unidade, '1');
  const depois = juntarPreferencias(FILIAL, lido.config.preferencias, lido.unidade === '2');
  assert.deepEqual(
    [depois.nome_clinica, depois.cnpj, depois.cabecalho_documentos, depois.rodape_documentos],
    ['Filial', '22.222.222/0002-22', 'Rua B', 'Filial agradece'],
  );
  assert.deepEqual([depois.slogan, depois.duracao_consulta_padrao], ['Sorria', 45], 'o resto vai');
  assert.deepEqual([depois.cor_tema, depois.horario_abertura], ['blue', '09:00'], 'o que saiu da tela continua guardado como estava');
});

test('na mesma unidade o arquivo devolve tudo; arquivo antigo, sem dizer de onde saiu, vale como de outra', () => {
  const lido = lerConfigImportada(ARQUIVO);
  assert.equal(juntarPreferencias(FILIAL, lido.config.preferencias, true).nome_clinica, 'Matriz');
  const antigo = lerConfigImportada({ versao: 1, preferencias: { ...ARQUIVO.preferencias, slogan: 7 } });
  assert.equal(antigo.unidade, null);
  assert.equal('slogan' in antigo.config.preferencias, false, 'valor de outro tipo não entra');
  assert.equal(juntarPreferencias({ ...FILIAL, slogan: 'Fica' }, antigo.config.preferencias, false).slogan, 'Fica');
});

test('arquivo fora do formato é recusado inteiro', () => {
  assert.ok('erro' in lerConfigImportada([]));
  assert.ok('erro' in lerConfigImportada({ versao: 1 }));
  assert.ok('erro' in lerConfigImportada({ ...ARQUIVO, taxas_maquininha: [{ id: 'pix', nome: 'PIX', bandeira: 'PIX', tipo: 'pix', taxa_percentual: 200, prazo_recebimento_dias: 0 }] }));
  assert.ok('erro' in lerConfigImportada({ ...ARQUIVO, preferencias: 'x' }));
});

// ---------------------------------------------------------------- fuso
test('fuso pelo estado: preenche o certo, respeita a escolha e não troca o que já marca a mesma hora', () => {
  const sp = 'America/Sao_Paulo';
  for (const uf of ['AM', 'RR', 'RO', 'MT', 'MS']) assert.equal(fusoDoEstado(uf, sp, ''), 'America/Manaus', uf);
  assert.equal(fusoDoEstado('AC', sp, ''), 'America/Rio_Branco');
  assert.equal(fusoDoEstado('SP', sp, ''), sp);
  assert.equal(fusoDoEstado('PE', 'America/Recife', 'PE'), 'America/Recife');
  assert.equal(fusoDoEstado('SP', 'America/Manaus', 'AM'), sp, 'mudou de estado');
  assert.equal(fusoDoEstado('AM', sp, 'AM'), 'America/Manaus', 'cadastro antigo que ficou no padrão');
  assert.equal(fusoDoEstado('AM', 'America/Rio_Branco', 'AM'), 'America/Rio_Branco', 'oeste do Amazonas, escolhido à mão');
  assert.equal(fusoDoEstado('', 'America/Manaus', ''), 'America/Manaus');
});

// ---------------------------------------------------------------- equipe
test('cargo: a lista inclui o que a pessoa já tem, e a tela diz que agenda ele mostra', () => {
  assert.deepEqual(opcoesDeCargo().map((o) => o.value), CARGOS);
  assert.deepEqual(opcoesDeCargo('Recepcionista').length, CARGOS.length);
  assert.equal(opcoesDeCargo('Dentista responsável')[0].value, 'Dentista responsável');
  assert.match(agendaDoCargo('Dentista'), /só na própria agenda/);
  assert.match(agendaDoCargo('Recepcionista'), /agenda de todos/);
  assert.match(agendaDoCargo(''), /define a agenda/);
});

test('comissão: ponto de milhar, vírgula e o valor de volta no campo', () => {
  for (const [digitado, valor] of [['1.250,50', 1250.5], ['1.250', 1250], ['1250,5', 1250.5], ['250', 250], ['12,345', 12.35], ['R$ 80,00', 80]]) {
    assert.deepEqual(lerValorComissao('valor_fixo', digitado), { valor }, digitado);
  }
  assert.deepEqual(lerValorComissao('percentual', '12,5'), { valor: 12.5 });
  for (const [tipo, digitado] of [['valor_fixo', ''], ['valor_fixo', '0'], ['valor_fixo', '-5'], ['percentual', '100,01'], ['percentual', 'abc']]) {
    assert.ok('erro' in lerValorComissao(tipo, digitado), `${tipo} ${digitado}`);
  }
  // Editar e salvar sem mexer grava o mesmo número.
  for (const valor of [1250.5, '1250.50', 12.5, 1000, 33.33]) assert.deepEqual(lerValorComissao('valor_fixo', valorComissaoNoCampo(valor)), { valor: Number(valor) });
  assert.equal(formatarValorComissao('valor_fixo', 1250.5), 'R$ 1.250,50');
});

// ---------------------------------------------------------------- tratamentos
test('nome de consulta ou avaliação liga a chave sozinha', () => {
  for (const sim of ['Avaliação', 'AVALIACAO INICIAL', 'Consulta de retorno', 'Reavaliação']) assert.equal(pareceAvaliacao(sim), true, sim);
  for (const nao of ['Limpeza', 'Canal', '']) assert.equal(pareceAvaliacao(nao), false, nao);
});
