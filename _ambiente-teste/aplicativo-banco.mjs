// O encontro do aplicativo de Windows com o banco: o motor de sincronização de verdade (ortus/desktop/lib)
// contra a API e o Postgres do ambiente, com todas as migrations, as permissões e os gatilhos valendo. Cada computador
// é um SQLite em memória neste processo.
//
//   bash reiniciar.sh && node aplicativo-banco.mjs     (ambiente recém-subido: o teste mexe nas contas de exemplo)
//
// Migration que muda nome de coluna, regra de gatilho ou permissão usada pelo aplicativo reprova aqui.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { USUARIOS } from './seed.mjs';
import { API, entrar, sql } from './util.mjs';

const ORTUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ortus');
const requerer = createRequire(path.join(ORTUS, 'package.json'));
const { criarBanco } = requerer('./desktop/lib/sqlite.cjs');
const { criarNuvem } = requerer('./desktop/lib/nuvem.cjs');
const { criarLogin } = requerer('./desktop/lib/login.cjs');
const { criarSync } = requerer('./desktop/lib/sync.cjs');
const { criarArquivos } = requerer('./desktop/lib/arquivos.cjs');
const { criarReservaWhatsapp } = requerer('./desktop/lib/reservaWhatsapp.cjs');
const { AO_EXCLUIR, ORDEM_SYNC, TABELAS } = requerer('./desktop/lib/esquema.cjs');

// As funções das telas (lib/…), no modo aplicativo: gravam no SQLite do computador em que a tela está aberta.
process.env.NEXT_PUBLIC_ORTUS_APLICATIVO = '1';
await import(pathToFileURL(path.join(ORTUS, 'testes', 'gancho.mjs')).href);
const daTela = (nome) => import(pathToFileURL(path.join(ORTUS, `${nome}.ts`)).href);
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** O que cada computador guarda em disco. */
const DISCO = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-aplicativo-'));
let bons = 0;
const falhas = [];
function ver(nome, ok, detalhe = null) {
  if (ok) bons += 1;
  else falhas.push(nome);
  console.log(`${ok ? '  ok   ' : '  FALHA'} ${nome}${ok || detalhe == null ? '' : `  → ${JSON.stringify(detalhe)?.slice(0, 900)}`}`);
}
const assunto = (titulo) => console.log(`\n== ${titulo}`);
// O motor escreve no log a cada recusa esperada: só atrapalha a leitura daqui.
const mostrar = console.log;
for (const nome of ['warn', 'error', 'info']) console[nome] = () => {};
console.log = (...args) => { if (!/^\d{4}-\d{2}-\d{2}T\S+ \[/.test(String(args[0]))) mostrar(...args); };

// ------------------------------------------------------------------- nuvem
/** O banco direto, sem passar pela API: é assim que o teste confere, e é assim que "alguém mexe no site". */
const db = { query: async (texto, params = []) => ({ rows: await sql(texto, params) }) };
const um = async (texto, params = []) => (await sql(texto, params))[0];

/** `perderResposta`: a próxima gravação entra no banco, mas a conexão cai antes de a resposta voltar. `antesDe`: o que acontece no banco um instante antes do pedido. */
const nuvem = { fora: false, perderResposta: false, antesDe: null, pedidos: [], recusas: [], daEquipe: new Set() };

/** A rede entre o computador e a API. */
async function pedirANuvem(endereco, opcoes) {
  if (nuvem.fora) throw new TypeError('fetch failed');
  const caminho = endereco.slice(`${API}/api/`.length);
  const { tabela, op, campos = '*' } = caminho === 'dados' ? JSON.parse(opcoes.body) : {};
  const pedido = tabela ? `${op} ${tabela}` : caminho;
  nuvem.pedidos.push(pedido);
  if (nuvem.antesDe?.pedido === pedido) {
    const { fazer } = nuvem.antesDe;
    nuvem.antesDe = null;
    await fazer();
  }
  if (tabela === 'profissionais') nuvem.daEquipe.add(campos);
  const resposta = await fetch(endereco, opcoes);
  if (nuvem.perderResposta && tabela && op !== 'select') {
    nuvem.perderResposta = false;
    throw new TypeError('fetch failed');
  }
  if (!resposta.ok) nuvem.recusas.push({ pedido, status: resposta.status, ...(await resposta.clone().json()) });
  return resposta;
}

/** A porta de dados do aplicativo (app/api/local/db/route.ts), no computador em que a tela está aberta. */
let telaAberta = null;
function portaLocal({ tabela, op = 'select', filtros, ordem, limite, offset, operacoes, ...resto }) {
  const { banco } = telaAberta;
  try {
    if (op === 'lote') return Response.json({ dados: banco.gravarLote(operacoes) });
    if (op === 'count') return Response.json({ total: banco.contar(tabela, { filtros, daPessoa: true }) });
    if (op === 'select') return Response.json({ dados: banco.consultar(tabela, { filtros, ordem, limite, offset, daPessoa: true }) });
    return Response.json({ dados: banco.gravarPedido({ tabela, op, filtros, ...resto, daPessoa: true }) });
  } catch (err) {
    return Response.json({ erro: err.message, codigo: err.codigo }, { status: err.status || 500 });
  }
}

const rede = globalThis.fetch;
globalThis.fetch = async (endereco, opcoes = {}) => (endereco === '/api/local/db' ? portaLocal(JSON.parse(opcoes.body)) : rede(endereco, opcoes));

const pessoas = {};
for (const [chave, { email }] of Object.entries(USUARIOS)) {
  const { token, user } = await entrar(email);
  pessoas[chave] = { chave, email, token, id: user.id, prof: Number((await um('SELECT id FROM profissionais WHERE user_id = $1', [user.id])).id) };
}
const clinicaDe = async (nome) => Number((await um('SELECT id FROM clinicas WHERE nome = $1', [nome])).id);
const A = await clinicaDe('Mais Sorriso');
const B = await clinicaDe('Mais Sorriso Centro');
const { ana, bia, caio, dani, fabi } = pessoas;

// ------------------------------------------------------------- computadores
function computador(nome, quem) {
  const pc = { quem, desligada: false, perdeu: [] };
  const sessaoAtual = async () => ({ situacao: nuvem.fora ? 'sem_rede' : 'valida', sessao: { access_token: pc.quem.token, user: { id: pc.quem.id } } });
  pc.banco = criarBanco(':memory:', { instalacaoId: nome, usuarioAtual: () => pc.quem.id });
  const daqui = criarNuvem({ banco: pc.banco, site: API, sessaoAtual, buscar: pedirANuvem });
  pc.sync = criarSync({
    banco: pc.banco, nuvem: daqui, sessaoAtual,
    aoDesligar: () => { pc.desligada = true; },
    aoPerderClinica: (clinica, dados) => pc.perdeu.push({ clinica, ...dados }),
  });
  pc.reserva = criarReservaWhatsapp({ banco: pc.banco, nuvem: daqui, sessaoAtual });
  pc.arquivos = criarArquivos({ banco: pc.banco, nuvem: daqui, site: API, sessaoAtual, pasta: path.join(DISCO, nome) });
  pc.rodar = async (vezes = 1) => {
    let estado = null;
    for (let i = 0; i < vezes; i += 1) estado = await pc.sync.sincronizarAgora({ semEsperar: true });
    return estado;
  };
  pc.entrar = async (outra) => {
    pc.quem = outra;
    await pc.sync.trocouDePessoa();
    return pc.rodar();
  };
  pc.lista = () => pc.banco.listarConflitos();
  pc.resumo = () => pc.lista().map((c) => [c.tabela, c.resolucao, c.motivo, c.frase, c.campos]);
  pc.limpar = () => pc.lista().forEach((c) => pc.banco.resolverConflito(c.id, 'local'));
  pc.gravar = (...args) => pc.banco.gravar(...args);
  pc.obter = (...args) => pc.banco.obter(...args);
  pc.todos = (tabela, filtro = {}) => pc.banco.consultar(tabela, { filtros: Object.entries(filtro).map(([col, valor]) => ({ col, op: 'eq', valor })) });
  /** Roda funções das telas neste computador (`semInternet`: a nuvem não responde enquanto isso). */
  pc.naTela = async (fazer, { semInternet = true } = {}) => {
    telaAberta = pc;
    nuvem.fora = semInternet;
    try {
      return await fazer();
    } finally {
      nuvem.fora = false;
      telaAberta = null;
    }
  };
  return pc;
}
const ultimas = () => nuvem.recusas.slice(-2);

// ------------------------------------------------------------------- espelho
assunto('Espelho do aplicativo x banco');
{
  const { rows } = await db.query(`SELECT table_name AS t, column_name AS c, is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO' AND is_generated = 'NEVER' AS obrigatoria, data_type AS tipo
    FROM information_schema.columns WHERE table_schema = 'public'`);
  const noBanco = new Map(rows.map((x) => [`${x.t}.${x.c}`, x]));
  const doEspelho = Object.entries(TABELAS).flatMap(([t, d]) => Object.entries(d.colunas).map(([c, tipo]) => ({ nome: `${t}.${c}`, tipo })));
  ver('toda coluna do espelho existe no banco', doEspelho.every((x) => noBanco.has(x.nome)), doEspelho.filter((x) => !noBanco.has(x.nome)).map((x) => x.nome));
  const FAMILIA = { bigint: 'inteiro', integer: 'inteiro', smallint: 'inteiro', numeric: 'real', real: 'real', 'double precision': 'real', boolean: 'bool', date: 'dia', 'timestamp with time zone': 'data', 'timestamp without time zone': 'data', jsonb: 'json', json: 'json', ARRAY: 'json' };
  const trocados = doEspelho.filter((x) => noBanco.has(x.nome) && (FAMILIA[noBanco.get(x.nome).tipo] ?? 'texto') !== x.tipo);
  ver('cada coluna tem no espelho o tipo do banco', !trocados.length, trocados.map((x) => `${x.nome}: ${x.tipo}/${noBanco.get(x.nome).tipo}`));
  const faltam = rows.filter((x) => TABELAS[x.t] && x.obrigatoria && !(x.c in TABELAS[x.t].colunas)).map((x) => `${x.t}.${x.c}`);
  ver('nenhuma coluna obrigatória e sem padrão ficou fora do espelho', !faltam.length, faltam);

  const EQUIPE = ['id', 'user_id', 'nome', 'cargo', 'foto_url', 'nivel_acesso', 'ativo', 'is_super_admin', 'precisa_trocar_senha', 'conselho', 'cro', 'created_at', 'updated_at'];
  ver('da equipe só descem as colunas combinadas', JSON.stringify(Object.keys(TABELAS.profissionais.colunas).sort()) === JSON.stringify([...EQUIPE].sort()), Object.keys(TABELAS.profissionais.colunas));

  // Quem sai junto e quem fica sem o registro excluído: o aplicativo repete a regra das chaves do banco.
  const { rows: chaves } = await db.query(`SELECT c.conrelid::regclass::text AS filha, a.attname::text AS coluna, c.confrelid::regclass::text AS mae, c.confdeltype::text AS acao
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`);
  const esta = (lista, { filha, coluna }) => (lista ?? []).some(([f, c]) => f === filha && c === coluna);
  const erradas = chaves.filter(({ filha, mae }) => TABELAS[filha] && TABELAS[mae] && filha !== mae && !['clinicas', 'profissionais'].includes(mae)).filter((c) => {
    const { saem, ficam } = AO_EXCLUIR[c.mae] ?? {};
    // O que é do paciente e tem clínica recebe o próprio aviso de exclusão.
    return c.acao === 'n' ? !esta(ficam, c) : !esta(saem, c) && !(c.mae === 'pacientes' && TABELAS[c.filha].clinicaCol);
  });
  const inventadas = Object.entries(AO_EXCLUIR).flatMap(([mae, { saem = [], ficam = [] }]) => [...saem.map((x) => [mae, 'c', ...x]), ...ficam.map((x) => [mae, 'n', ...x])])
    .filter(([mae, acao, filha, coluna]) => !chaves.some((c) => c.mae === mae && c.acao === acao && c.filha === filha && c.coluna === coluna));
  ver('ao excluir, sai junto e fica sem o que o banco tira e solta', !erradas.length && !inventadas.length, [erradas, inventadas]);

  // Quem inclui e muda (`grava`): os módulos de cada parte da regra são os da política do banco.
  const { rows: politicas } = await db.query(`SELECT tablename AS t, cmd, coalesce(with_check, qual) AS regra FROM pg_policies WHERE schemaname = 'public' AND cmd IN ('INSERT', 'UPDATE')`);
  const modulosEm = (texto) => [...new Set([...texto.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]))].sort();
  const foraDaRegra = Object.entries(TABELAS).filter(([, d]) => d.grava).flatMap(([t, d]) => politicas.filter((x) => x.t === t).filter(({ regra }) => {
    const [daClinica, doPaciente = ''] = regra.split('EXISTS');
    return JSON.stringify([modulosEm(daClinica), modulosEm(doPaciente)]) !== JSON.stringify([[...d.grava.clinica].sort(), [...d.grava.paciente].sort()]);
  }).map((x) => [t, x.cmd, x.regra]));
  ver('quem o computador deixa gravar cobrança é quem o banco deixa', politicas.some((x) => TABELAS[x.t]?.grava) && !foraDaRegra.length, foraDaRegra);
}

// -------------------------------------------------------------------- agenda
const pc1 = computador('um', ana);
const pc2 = computador('dois', ana);
let estado = await pc1.rodar();
await pc2.rodar();
const paciente = pc1.todos('pacientes', { clinica_id: A })[0];
const consulta = (pc, mais = {}) => pc.gravar('agendamentos', 'insert', {
  paciente_id: paciente.id, clinica_id: A, profissional_id: ana.prof, data_hora: '2027-06-01T13:00:00.000Z', procedimento: 'Avaliação',
  status: 'agendado', duracao_minutos: 60, valor: 100, desconto: 0, valor_final: 100, observacoes: null, ...mais,
});

assunto('Agenda');
{
  ver('a cópia inicial termina sem recusa nenhuma', estado.estado === 'sincronizado' && !nuvem.recusas.length, [estado, nuvem.recusas.slice(0, 3)]);
  ver('o banco diz onde a pessoa entra', nuvem.pedidos.includes('aplicativo/acesso'));

  const nova = consulta(pc1);
  await pc1.rodar();
  ver('consulta criada no aplicativo chega ao banco', Boolean(await um('SELECT 1 AS x FROM agendamentos WHERE id = $1', [nova.id])), [pc1.resumo(), ultimas()]);
  ver('…e a daqui ganha os padrões que o banco pôs', pc1.obter('agendamentos', nova.id).encaixe === false);

  const perdida = consulta(pc1, { data_hora: '2027-06-02T13:00:00.000Z' });
  nuvem.perderResposta = true;
  estado = await pc1.rodar();
  pc1.gravar('agendamentos', 'update', { observacoes: 'depois' }, perdida.id);
  await pc1.rodar();
  const gravada = await um('SELECT observacoes FROM agendamentos WHERE id = $1', [perdida.id]);
  ver('a resposta da inclusão se perde e a pessoa edita: sobe uma vez só, com a edição, sem pergunta', estado.estado === 'offline' && gravada?.observacoes === 'depois' && pc1.banco.contarOutbox() === 0 && !pc1.lista().length, [estado.estado, gravada, pc1.resumo()]);

  // Limite de um por vez: dois computadores marcam o mesmo horário sem internet.
  await db.query('UPDATE profissionais_horarios SET limite_simultaneo = 1 WHERE profissional_id = $1', [ana.prof]);
  const segunda = consulta(pc2, { procedimento: 'Outra' });
  await pc2.rodar();
  ver('horário já ocupado: a consulta nova entra como encaixe', (await um('SELECT encaixe FROM agendamentos WHERE id = $1', [segunda.id]))?.encaixe === true && pc2.obter('agendamentos', segunda.id).encaixe === true, [pc2.resumo(), ultimas()]);
  ver('…com um aviso só', pc2.lista().filter((c) => c.motivo === 'horario_ocupado' && c.resolucao === 'aviso').length === 1, pc2.resumo());
  const movida = consulta(pc1, { data_hora: '2027-06-01T18:00:00.000Z' });
  await pc1.rodar();
  pc1.gravar('agendamentos', 'update', { data_hora: '2027-06-01T13:00:00.000Z' }, movida.id);
  await pc1.rodar();
  const la = await um('SELECT encaixe, data_hora FROM agendamentos WHERE id = $1', [movida.id]);
  ver('mudar para um horário ocupado: vai como encaixe, com aviso', la.encaixe === true && new Date(la.data_hora).toISOString() === '2027-06-01T13:00:00.000Z' && pc1.lista().some((c) => c.motivo === 'horario_ocupado'), [la, pc1.resumo(), ultimas()]);
  pc1.limpar();
  pc2.limpar();

  await db.query("INSERT INTO lembretes_agenda (agendamento_id, clinica_id, canal) VALUES ($1, $2, 'whatsapp')", [segunda.id, A]);
  await pc2.rodar();
  const marca = () => pc2.todos('lembretes_agenda', { agendamento_id: segunda.id }).length;
  const tinha = marca();
  pc2.gravar('agendamentos', 'update', { data_hora: '2027-06-03T13:00:00.000Z' }, segunda.id);
  await pc2.rodar(2);
  ver('remarcar no aplicativo solta a marca do lembrete aqui também', tinha === 1 && marca() === 0, [tinha, marca(), pc2.resumo()]);
}

// ----------------------------------------------------------- mesmo registro
assunto('O mesmo registro em dois computadores');
{
  await pc1.rodar();
  await pc2.rodar();
  pc1.gravar('profissionais', 'update', { cro: 'CRO-SE 1234' }, ana.prof);
  pc1.gravar('clinicas', 'update', { telefone: '(11) 3333-0001' }, A);
  pc1.gravar('pacientes', 'update', { ...pc1.obter('pacientes', paciente.id), telefone: '(11) 91111-1111' }, paciente.id);
  pc2.gravar('pacientes', 'update', { ...pc2.obter('pacientes', paciente.id), email: 'novo@x.test' }, paciente.id);
  await pc1.rodar();
  await pc2.rodar();
  await pc1.rodar();
  ver('o próprio perfil e os dados da clínica sobem', (await um('SELECT cro FROM profissionais WHERE id = $1', [ana.prof])).cro === 'CRO-SE 1234' && (await um('SELECT telefone FROM clinicas WHERE id = $1', [A])).telefone === '(11) 3333-0001', ultimas());
  const juntos = await um('SELECT telefone, email FROM pacientes WHERE id = $1', [paciente.id]);
  ver('telefone de um e e-mail do outro: ficam os dois, sem pergunta', juntos.telefone === '(11) 91111-1111' && juntos.email === 'novo@x.test' && !pc1.lista().length && !pc2.lista().length, [juntos, pc1.resumo(), pc2.resumo()]);
  ver('…e os dois computadores ficam iguais ao banco', pc1.obter('pacientes', paciente.id).email === 'novo@x.test' && pc2.obter('pacientes', paciente.id).telefone === '(11) 91111-1111');

  const ficha = (pc) => pc.obter('pacientes', paciente.id).ficha_medica || {};
  const dente = { cond: 'normal', faces: { O: 'carie' } };
  pc1.gravar('pacientes', 'update', { ficha_medica: { ...ficha(pc1), odontograma: { ...ficha(pc1).odontograma, 16: dente } } }, paciente.id);
  pc2.gravar('pacientes', 'update', { ficha_medica: { ...ficha(pc2), condicoes: ['Alergia a dipirona'] } }, paciente.id);
  await pc1.rodar();
  await pc2.rodar();
  await pc1.rodar();
  const { ficha_medica: nova } = await um('SELECT ficha_medica FROM pacientes WHERE id = $1', [paciente.id]);
  ver('ficha: dente de um e alergia do outro', JSON.stringify(nova.odontograma?.['16']) === JSON.stringify(dente) && nova.condicoes?.includes('Alergia a dipirona') && !pc1.lista().length && !pc2.lista().length, [nova, pc1.resumo(), pc2.resumo()]);

  pc1.gravar('configuracoes_clinica', 'insert', { clinica_id: A, chave: 'teste_unico', valor: { a: 1 } });
  await db.query(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'teste_unico', '{"b":2}')`, [A]);
  await pc1.rodar(2);
  const configuracoes = (await db.query("SELECT valor FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'teste_unico'", [A])).rows;
  ver('a mesma configuração criada em dois lugares vira uma, com o que os dois puseram', configuracoes.length === 1 && configuracoes[0].valor.a === 1 && configuracoes[0].valor.b === 2 && !pc1.lista().length, [configuracoes, pc1.resumo()]);
}

// ------------------------------------------------------- funções das telas
const orcamentos = await daTela('lib/db/orcamentos');
const debitos = await daTela('lib/debitosPaciente');
const recebimento = await daTela('lib/recebimentoAgendamento');
const daComissao = await daTela('lib/comissoes');
const { listarAReceber } = await daTela('lib/aReceber');
const { dividirEmParcelas, montarRecebimento, opcoesDeForma } = await daTela('lib/dinheiro');
const { TAXAS_MAQUININHA_PADRAO } = await daTela('lib/configDefaults');
const { excluirTratamento } = await daTela('lib/db/tratamentos');
const { hojeNoFuso } = await daTela('lib/fuso');
const { dados: tabelas } = await daTela('lib/local/consulta');
const { camposDoConflito, textoDoAviso, textosDoConflito } = await daTela('app/configuracoes/sincronizacao/textos');

const agora = () => new Date().toISOString();
const pix = (valor) => montarRecebimento([{ opcao: opcoesDeForma(TAXAS_MAQUININHA_PADRAO).find((f) => f.value === 'pix'), parcelas: 1, valor }], false);
const contas = (pac) => listarAReceber({ clinicaIds: [], pacienteId: pac });
const receberConta = async (pac, valor) => debitos.receberConta((await contas(pac))[0], pix(valor), agora());
const novoPaciente = async (nome, clinica = A) => (await um('INSERT INTO pacientes (id, nome, clinica_id) VALUES (gen_random_uuid(), $1, $2) RETURNING id', [nome, clinica])).id;
/** Consulta de uma hora atrás, pronta para concluir. */
const atendida = async (pac, valor) => Number((await um(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, procedimento, status, valor, valor_final, encaixe)
  VALUES ($1, $2, $3, now() - interval '1 hour', 'Limpeza', 'agendado', $4::numeric, $4::numeric, true) RETURNING id`, [pac, A, ana.prof, valor])).id);
/** As linhas deste paciente em que o computador e o banco não dizem a mesma coisa. */
async function diferencasDo(pc, pac) {
  const saida = [];
  for (const tabela of ['agendamentos', 'paciente_debitos', 'orcamentos', 'orcamento_itens', 'paciente_tratamentos', 'comissoes_lancamentos']) {
    const onde = tabela === 'orcamento_itens' ? 'orcamento_id IN (SELECT id FROM orcamentos WHERE paciente_id = $1)' : 'paciente_id = $1';
    const la = new Map((await db.query(`SELECT to_jsonb(x) AS l FROM ${tabela} x WHERE ${onde}`, [pac])).rows.map(({ l }) => [String(l.id), pc.banco.paraApi(tabela, pc.banco.paraLinha(tabela, l))]));
    const aqui = new Map((tabela === 'orcamento_itens' ? pc.todos('orcamentos', { paciente_id: pac }).flatMap((o) => pc.todos(tabela, { orcamento_id: o.id })) : pc.todos(tabela, { paciente_id: pac })).map((l) => [String(l.id), l]));
    for (const id of new Set([...la.keys(), ...aqui.keys()])) if (JSON.stringify(la.get(id)) !== JSON.stringify(aqui.get(id))) saida.push([tabela, id, la.has(id) ? 'banco' : '-', aqui.has(id) ? 'computador' : '-', la.get(id)?.status, aqui.get(id)?.status]);
  }
  return saida;
}
const dinheiroDo = async (pac) => um(`SELECT coalesce(sum(valor) FILTER (WHERE status = 'pendente'), 0)::float AS aberto, coalesce(sum(valor) FILTER (WHERE status = 'pago'), 0)::float AS pago FROM paciente_debitos WHERE paciente_id = $1`, [pac]);
/** Os computadores conversam com o banco até nada mais mudar. */
const casar = async (...pcs) => { for (let i = 0; i < 3; i += 1) for (const pc of pcs) await pc.rodar(); };

// ----------------------------------------------------------- número repetido
assunto('O mesmo número em registros diferentes');
{
  const NUMERO = -230_000_000_000_555;
  const pac = await novoPaciente('Número Repetido');
  await casar(pc1, pc2);
  consulta(pc1, { id: NUMERO, paciente_id: pac, data_hora: '2027-10-01T13:00:00.000Z', procedimento: 'Da recepção' });
  consulta(pc2, { id: NUMERO, paciente_id: pac, data_hora: new Date(Date.now() - 3_600_000).toISOString(), procedimento: 'Do consultório', valor: 200, valor_final: 200 });
  await pc2.naTela(async () => recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(NUMERO), { tipo: 'recebido', recebimento: pix(80), quando: agora() }));
  await casar(pc1, pc2);
  const [doPc2, ...mais] = (await db.query("SELECT id::text AS id, status FROM agendamentos WHERE procedimento = 'Do consultório'")).rows;
  const deles = (await db.query('SELECT DISTINCT agendamento_id::text AS a FROM paciente_debitos WHERE paciente_id = $1', [pac])).rows.map((d) => d.a);
  ver('duas consultas com o mesmo número, na mesma clínica: ficam as duas, cada uma com o seu', doPc2 && !mais.length && doPc2.id !== String(NUMERO) && doPc2.status === 'concluido' && (await um('SELECT procedimento FROM agendamentos WHERE id = $1', [NUMERO]))?.procedimento === 'Da recepção', [doPc2, mais, pc2.resumo(), ultimas()]);
  ver('…o recebimento em partes acompanha a consulta dele', deles.length === 1 && deles[0] === doPc2?.id && JSON.stringify(await dinheiroDo(pac)) === JSON.stringify({ aberto: 120, pago: 80 }), [deles, await dinheiroDo(pac)]);
  ver('…e os dois computadores ficam iguais ao banco, sem nada para decidir', !(await diferencasDo(pc1, pac)).length && !(await diferencasDo(pc2, pac)).length && !pc1.lista().length && !pc2.lista().length, [await diferencasDo(pc1, pac), await diferencasDo(pc2, pac), pc1.resumo(), pc2.resumo()]);

  // De outra clínica: a recusa do banco não diz de quem é, e quem está aqui não enxerga a linha.
  const vizinha = computador('vizinha', caio);
  await vizinha.rodar();
  const dela = vizinha.todos('pacientes')[0];
  vizinha.gravar('agendamentos', 'insert', { id: NUMERO, paciente_id: dela.id, clinica_id: dela.clinica_id, profissional_id: caio.prof, data_hora: '2027-10-03T13:00:00.000Z', procedimento: 'De outra clínica', status: 'agendado', duracao_minutos: 30, valor: 50, valor_final: 50 });
  await vizinha.rodar();
  const la = await um("SELECT id::text AS id FROM agendamentos WHERE procedimento = 'De outra clínica'");
  ver('número que já é de outra clínica: a consulta sobe com outro, sem recusa', la && la.id !== String(NUMERO) && !vizinha.lista().length && !vizinha.banco.contarOutbox() && Boolean(vizinha.obter('agendamentos', la.id)), [la, vizinha.resumo(), ultimas()]);

  const minha = consulta(pc1, { paciente_id: pac, data_hora: '2027-10-05T13:00:00.000Z', procedimento: 'Resposta perdida' });
  nuvem.perderResposta = true;
  await pc1.rodar(2);
  ver('a própria consulta, com a resposta perdida, é reconhecida e não ganha outro número', (await db.query("SELECT id::text AS id FROM agendamentos WHERE procedimento = 'Resposta perdida'")).rows.map((l) => l.id).join() === String(minha.id) && !pc1.lista().length, pc1.resumo());
}

// ---------------------------------------------------------------- prontuário
assunto('Prontuário');
{
  const evolucao = pc1.gravar('paciente_evolucoes', 'insert', { paciente_id: paciente.id, texto: 'Primeira', data: '2026-12-23', legacy_id: 'z1', profissional_nome: 'Ana', profissional_id: ana.prof });
  await pc1.rodar();
  const la = await um('SELECT autor_user_id FROM paciente_evolucoes WHERE id = $1', [evolucao.id]);
  ver('a evolução sobe com a autoria do banco', la?.autor_user_id === ana.id && Boolean(pc1.obter('paciente_evolucoes', evolucao.id).registrado_em), [la, ultimas()]);

  pc1.gravar('paciente_evolucoes', 'update', { texto: 'Mudada' }, evolucao.id);
  await pc1.rodar();
  let [item] = pc1.lista().filter((c) => c.tabela === 'paciente_evolucoes');
  ver('mudar o texto é recusado, com a frase do banco', item?.resolucao === 'recusado' && item.motivo === 'regra' && Boolean(item.frase), pc1.resumo());
  pc1.banco.resolverConflito(item.id, 'remoto');
  ver('…e "Descartar" devolve o texto de antes', pc1.obter('paciente_evolucoes', evolucao.id).texto === 'Primeira' && pc1.banco.contarOutbox() === 0);

  pc1.gravar('paciente_evolucoes', 'delete', null, evolucao.id);
  await pc1.rodar();
  [item] = pc1.lista().filter((c) => c.tabela === 'paciente_evolucoes');
  ver('apagar é recusado: ela volta para a ficha, com aviso e a frase', Boolean(pc1.obter('paciente_evolucoes', evolucao.id)) && item?.motivo === 'exclusao_recusada' && Boolean(item.frase) && item.versao_local?.texto === 'Primeira', pc1.resumo());
  pc1.limpar();

  pc1.gravar('paciente_evolucoes', 'update', { cancelado_em: new Date().toISOString(), cancelado_motivo: 'Paciente errado' }, evolucao.id);
  await pc1.rodar();
  await pc2.rodar();
  ver('cancelar com motivo sobe e chega ao outro computador, com o nome de quem cancelou', pc2.obter('paciente_evolucoes', evolucao.id)?.cancelado_motivo === 'Paciente errado' && Boolean(pc2.obter('paciente_evolucoes', evolucao.id).cancelado_por_nome), [pc1.resumo(), ultimas()]);

  const some = pc1.gravar('pacientes', 'insert', { nome: 'Some', clinica_id: A });
  pc1.gravar('paciente_evolucoes', 'insert', { paciente_id: some.id, texto: 'dele', legacy_id: '9' });
  await pc1.rodar();
  await pc2.rodar();
  const tinha = pc2.todos('paciente_evolucoes', { paciente_id: some.id }).length;
  pc1.gravar('pacientes', 'delete', null, some.id);
  await pc1.rodar();
  await pc2.rodar();
  ver('paciente excluído leva as evoluções dos outros computadores', tinha === 1 && !pc2.todos('paciente_evolucoes', { paciente_id: some.id }).length && !pc2.obter('pacientes', some.id), [tinha, pc1.resumo(), ultimas()]);
}

// ------------------------------------------------------------------ dinheiro
assunto('Dinheiro');
{
  const debito = pc1.gravar('paciente_debitos', 'insert', { paciente_id: paciente.id, clinica_id: A, descricao: 'Canal', valor: 1000, status: 'pendente' });
  await pc1.rodar();
  await pc2.rodar();
  const receberParte = (pc, valor) => {
    const atual = pc.obter('paciente_debitos', debito.id);
    pc.banco.gravarLote([
      { tabela: 'paciente_debitos', op: 'insert', dados: { paciente_id: paciente.id, clinica_id: A, descricao: 'Canal', valor, valor_liquido: valor, status: 'pago', data_pagamento: new Date().toISOString(), forma_pagamento: 'pix', formas: [{ forma: 'pix', valor }], origem_debito_id: debito.id } },
      { tabela: 'paciente_debitos', op: 'update', id: debito.id, dados: { valor: atual.valor - valor, valor_original: atual.valor_original ?? atual.valor }, esperado: { status: 'pendente', valor: atual.valor } },
    ]);
  };
  receberParte(pc1, 300);
  receberParte(pc2, 200);
  for (let i = 0; i < 3; i += 1) {
    await pc1.rodar();
    await pc2.rodar();
  }
  const la = await um('SELECT valor::float AS falta, valor_original::float AS era FROM paciente_debitos WHERE id = $1', [debito.id]);
  ver('R$ 300 num computador e R$ 200 no outro, sem internet: faltam R$ 500 nos três lugares, sem pergunta', la.falta === 500 && la.era === 1000 && [pc1, pc2].every((pc) => pc.obter('paciente_debitos', debito.id).valor === 500 && !pc.lista().length), [la, pc1.resumo(), pc2.resumo(), ultimas()]);

  {
    const pac = await novoPaciente('Paga uma parte');
    await pc1.rodar();
    const id = await pc1.naTela(() => debitos.criarDebito({ pacienteId: pac, clinicaId: A, descricao: 'Placa', valor: 200, profissionalId: ana.prof }));
    await pc1.rodar();
    await pc1.naTela(() => receberConta(pac, 80));
    const antes = pc1.obter('paciente_debitos', id).valor;
    await pc1.rodar();
    ver('recebeu 80 de 200: assim que sobe, a tela continua dizendo que faltam 120', antes === 120 && pc1.obter('paciente_debitos', id).valor === 120, [antes, pc1.obter('paciente_debitos', id).valor, await dinheiroDo(pac)]);
  }

  await db.query('DELETE FROM comissoes_regras WHERE profissional_id = $1', [ana.prof]);
  await db.query("INSERT INTO comissoes_regras (profissional_id, clinica_id, gatilho, tipo, valor, ativo) VALUES ($1, $2, 'debito_recebido', 'percentual', 40, true)", [ana.prof, A]);
  const feita = consulta(pc1, { data_hora: '2027-06-07T13:00:00.000Z' });
  await pc1.rodar();
  pc1.gravar('agendamentos', 'update', { status: 'concluido', forma_pagamento: 'pix', valor_liquido: 88, data_pagamento: new Date().toISOString() }, feita.id);
  await pc1.rodar(2);
  const comissoes = (await db.query("SELECT id FROM comissoes_lancamentos WHERE origem = 'agendamento' AND origem_id = $1", [String(feita.id)])).rows;
  ver('concluir no aplicativo: a comissão nasce no banco e desce', comissoes.length === 1 && pc1.todos('comissoes_lancamentos', { origem_id: String(feita.id) }).length === 1, [comissoes, pc1.resumo(), ultimas()]);
  const antiga = pc1.gravar('comissoes_lancamentos', 'insert', { profissional_id: ana.prof, clinica_id: A, agendamento_id: feita.id, regra_id: (await um('SELECT id FROM comissoes_regras LIMIT 1')).id, descricao: 'de tela antiga', valor_base: 100, valor_comissao: 40, status: 'pendente' });
  await pc1.rodar();
  ver('comissão lançada por versão anterior do aplicativo: o banco descarta e a daqui sai, sem dobrar', pc1.banco.contarOutbox() === 0 && !pc1.lista().length && !(await um('SELECT 1 AS x FROM comissoes_lancamentos WHERE id = $1', [antiga.id])) && !pc1.obter('comissoes_lancamentos', antiga.id), [pc1.resumo(), ultimas()]);
}

// ----------------------------------------- orçamento e cobrança sem internet
assunto('Orçamento, cobrança e comissão sem internet');
{
  const novoOrcamento = (pac, itens) => orcamentos.salvarOrcamento({ id: crypto.randomUUID(), novo: true, clinica_id: A, paciente_id: pac, profissional_id: ana.prof, comercial_id: null, validade: null, desconto: 0, observacoes: null, criado_por: null },
    itens.map(([procedimento, valor]) => ({ id: crypto.randomUUID(), tratamento_base_id: null, procedimento, dente: null, quantidade: 1, valor_unitario: valor })));
  const reler = async (o) => orcamentos.obterOrcamento(o.id);
  const desfazer = async (o) => orcamentos.desfazerAprovacao(await reler(o), 'errei o valor');
  const reabrir = async (o) => orcamentos.reabrirOrcamento(await reler(o), null);
  const aprovar = async (o) => orcamentos.aprovarOrcamento(await reler(o), null);
  const mudar = async (o, valor) => orcamentos.salvarOrcamento({ ...(await reler(o)), novo: false }, (await orcamentos.listarItens([o.id])).get(o.id).map((i) => ({ ...i, valor_unitario: valor })));
  const noBanco = async (o, pac) => ({ orcamento: await um('SELECT status, valor_total::float AS valor FROM orcamentos WHERE id = $1', [o.id]) ?? null, ...(await dinheiroDo(pac)) });

  const CASOS = [
    ['desfaz a aprovação, muda de 1.000 para 1.200 e aprova', async (o) => { await desfazer(o); await reabrir(o); await mudar(o, 1200); await aprovar(o); }, { orcamento: { status: 'aprovado', valor: 1200 }, aberto: 1200, pago: 0 }],
    ['o mesmo, com o tratamento riscado excluído na ficha', async (o, pac) => { await desfazer(o); await excluirTratamento(pc1.todos('paciente_tratamentos', { paciente_id: pac })[0].id); await reabrir(o); await mudar(o, 1200); await aprovar(o); }, { orcamento: { status: 'aprovado', valor: 1200 }, aberto: 1200, pago: 0 }],
    ['desfaz e aprova pelo mesmo valor', async (o) => { await desfazer(o); await reabrir(o); await aprovar(o); }, { orcamento: { status: 'aprovado', valor: 1000 }, aberto: 1000, pago: 0 }],
    ['desfaz a aprovação e exclui o orçamento', async (o) => { await desfazer(o); await orcamentos.excluirOrcamento(await reler(o)); }, { orcamento: null, aberto: 0, pago: 0 }],
    ['recebe 300, desfaz, muda para 1.200 e aprova', async (o, pac) => { await receberConta(pac, 300); await desfazer(o); await reabrir(o); await mudar(o, 1200); await aprovar(o); }, { orcamento: { status: 'aprovado', valor: 1200 }, aberto: 900, pago: 300 }],
  ];
  for (const [nome, passos, esperado] of CASOS) {
    const pac = await novoPaciente(nome);
    await pc1.rodar();
    const o = await pc1.naTela(() => novoOrcamento(pac, [['Canal', 1000]]));
    await pc1.naTela(() => aprovar(o));
    await pc1.rodar(2);
    await pc1.naTela(() => passos(o, pac));
    await pc1.rodar(2);
    const la = await noBanco(o, pac);
    ver(`${nome}: a nuvem termina igual ao computador`, JSON.stringify(la) === JSON.stringify(esperado) && !(await diferencasDo(pc1, pac)).length && !pc1.lista().length, [la, await diferencasDo(pc1, pac), pc1.resumo(), ultimas()]);
    pc1.limpar();
  }

  // Do começo ao fim sem internet.
  for (const [nome, passos, esperado] of [
    ['orçamento feito e aprovado sem internet', async () => {}, { orcamento: { status: 'aprovado', valor: 900 }, aberto: 900, pago: 0 }],
    ['orçamento feito, aprovado, desfeito e excluído sem internet', async (o) => { await desfazer(o); await orcamentos.excluirOrcamento(await reler(o)); }, { orcamento: null, aberto: 0, pago: 0 }],
  ]) {
    const pac = await novoPaciente(nome);
    await pc1.rodar();
    const o = await pc1.naTela(async () => { const novo = await novoOrcamento(pac, [['Canal', 600], ['Limpeza', 300]]); await aprovar(novo); await passos(novo); return novo; });
    await pc1.rodar(2);
    ver(`${nome}: sobe inteiro, sem aviso nenhum`, JSON.stringify(await noBanco(o, pac)) === JSON.stringify(esperado) && !(await diferencasDo(pc1, pac)).length && !pc1.lista().length, [await noBanco(o, pac), await diferencasDo(pc1, pac), pc1.resumo(), ultimas()]);
    pc1.limpar();
  }

  // Consulta recebida em parte por engano: desfaz, cancela a cobrança, como a frase manda, e reabre.
  {
    const pac = await novoPaciente('Cancela e Reabre');
    const id = await atendida(pac, 200);
    await pc1.rodar();
    await pc1.naTela(async () => recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(id), { tipo: 'recebido', recebimento: pix(80), quando: agora() }));
    await pc1.rodar();
    await pc1.naTela(async () => {
      const parte = pc1.todos('paciente_debitos', { paciente_id: pac }).find((d) => d.status === 'pago');
      await debitos.estornarRecebimento({ tabela: 'paciente_debitos', id: parte.id }, 'paciente errado');
      for (const conta of await contas(pac)) await debitos.cancelarConta(conta, 'paciente errado');
      await tabelas.from('agendamentos').update({ status: 'agendado', valor: 200, valor_final: 200 }).eq('id', id).select('id');
    });
    await pc1.rodar(2);
    ver('cancelar a cobrança e reabrir a consulta sem internet: nenhuma recusa', (await um('SELECT status FROM agendamentos WHERE id = $1', [id])).status === 'agendado' && (await dinheiroDo(pac)).aberto === 0 && !pc1.lista().length, [await dinheiroDo(pac), pc1.resumo(), ultimas()]);
    pc1.limpar();
  }

  // …e concluída de novo como "ficou em aberto": o que ele deve é da consulta, mesmo que alguém mexa nela no site, ou que nada tivesse subido.
  for (const [nome, jaSubiu, noSite] of [['com o recebimento já na nuvem', true, false], ['com alguém mudando a observação dela no site', true, true], ['tudo antes de subir', false, false]]) {
    const pac = await novoPaciente(`Reaberta ${nome}`);
    const id = await atendida(pac, 200);
    await pc1.rodar();
    const concluir = async (como) => recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(id), como);
    const refazer = async () => {
      const parte = pc1.todos('paciente_debitos', { paciente_id: pac }).find((d) => d.status === 'pago');
      await debitos.estornarRecebimento({ tabela: 'paciente_debitos', id: parte.id }, 'paciente errado');
      for (const conta of await contas(pac)) await debitos.cancelarConta(conta, 'paciente errado');
      await tabelas.from('agendamentos').update({ status: 'agendado', ...recebimento.pagamentoDesfeito('Mudou para Agendado na Agenda') }).eq('id', id).select('id');
      await concluir({ tipo: 'em_aberto' });
    };
    await pc1.naTela(async () => {
      await concluir({ tipo: 'recebido', recebimento: pix(80), quando: agora() });
      if (!jaSubiu) await refazer();
    });
    if (jaSubiu) {
      await pc1.rodar(2);
      await pc1.naTela(refazer);
    }
    if (noSite) await db.query("UPDATE agendamentos SET observacoes = 'mudou no site' WHERE id = $1", [id]);
    await pc1.rodar(3);
    const la = await um('SELECT status, valor_liquido::float AS liquido FROM agendamentos WHERE id = $1', [id]);
    const deve = (await pc1.naTela(() => contas(pac), { semInternet: false })).map((c) => c.valor);
    ver(`reabre e conclui em aberto, ${nome}: continua devendo 200`, la.status === 'fiado' && JSON.stringify(deve) === '[200]' && !pc1.lista().length && !pc1.banco.contarOutbox(), [la, deve, await dinheiroDo(pac), pc1.resumo(), ultimas()]);
    pc1.limpar();
  }

  // Recebe uma parte e perdoa o resto sem internet; no site, sem saber, marcaram "ficou em aberto": ele não volta a dever o que já pagou.
  {
    const pac = await novoPaciente('Perdoa o resto');
    const id = await atendida(pac, 200);
    await pc1.rodar();
    await pc1.naTela(async () => {
      await recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(id), { tipo: 'recebido', recebimento: pix(80), quando: agora() });
      for (const conta of await contas(pac)) await debitos.cancelarConta(conta, 'desconto no resto');
    });
    await esperar(1100);
    await db.query("UPDATE agendamentos SET status = 'fiado' WHERE id = $1", [id]);
    await pc1.rodar(3);
    const deve = (await pc1.naTela(() => contas(pac), { semInternet: false })).map((c) => c.valor);
    ver('recebe 80 de 200, perdoa o resto, e no site marcam "ficou em aberto": não volta a dever nada', !deve.length && (await dinheiroDo(pac)).pago === 80, [deve, await dinheiroDo(pac), pc1.resumo(), ultimas()]);
    pc1.limpar();
  }
  // …nem a que estava em aberto e o site passou para outro dia é dada por feita: o paciente ainda vem.
  {
    const pac = await novoPaciente('Remarcada no site');
    const id = await atendida(pac, 200);
    await db.query("UPDATE agendamentos SET status = 'fiado' WHERE id = $1", [id]);
    await pc1.rodar();
    await pc1.naTela(async () => {
      await receberConta(pac, 80);
      for (const conta of await contas(pac)) await debitos.cancelarConta(conta, 'desconto no resto');
    });
    await esperar(1100);
    await db.query("UPDATE agendamentos SET status = 'agendado', data_hora = now() + interval '7 days' WHERE id = $1", [id]);
    await pc1.rodar(3);
    const la = await um('SELECT status, data_hora > now() AS futura FROM agendamentos WHERE id = $1', [id]);
    ver('fiada aqui recebida em parte e perdoada, e remarcada no site: continua agendada para o dia novo', la.status === 'agendado' && la.futura && (await dinheiroDo(pac)).pago === 80, [la, await dinheiroDo(pac), pc1.resumo(), ultimas()]);
    pc1.limpar();
  }
  // …mas a consulta que o site reabriu, depois de cancelar a cobrança, cobra de novo: a parte recebida aqui, sem saber disso, não a dá por paga.
  {
    const pac = await novoPaciente('Reaberta no site');
    const id = await atendida(pac, 200);
    await pc1.rodar();
    await pc1.naTela(async () => recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(id), { tipo: 'recebido', recebimento: pix(80), quando: agora() }));
    await pc1.rodar(2);
    await pc1.naTela(() => receberConta(pac, 50));
    await db.query("UPDATE paciente_debitos SET status = 'pendente', estornado_em = now() WHERE paciente_id = $1 AND status = 'pago'", [pac]);
    await db.query("UPDATE paciente_debitos SET status = 'cancelado' WHERE paciente_id = $1", [pac]);
    await db.query("UPDATE agendamentos SET status = 'agendado', estornado_em = now() WHERE id = $1", [id]);
    await db.query("UPDATE agendamentos SET status = 'fiado' WHERE id = $1", [id]);
    await pc1.rodar(3);
    const la = await um('SELECT status FROM agendamentos WHERE id = $1', [id]);
    ver('consulta reaberta no site enquanto o computador recebia mais uma parte: continua em aberto', la.status === 'fiado' && (await dinheiroDo(pac)).pago === 50, [la, await dinheiroDo(pac), pc1.resumo(), ultimas()]);
    pc1.limpar();
  }

  // O tratamento riscado é excluído e a aprovação refeita o cria de novo, com o mesmo número: a consulta marcada em seguida é dele.
  {
    const pac = await novoPaciente('Recriado');
    await pc1.rodar();
    const o = await pc1.naTela(() => novoOrcamento(pac, [['Canal', 1000]]));
    await pc1.naTela(() => aprovar(o));
    await pc1.rodar(2);
    const marcada = await pc1.naTela(async () => {
      await desfazer(o);
      await excluirTratamento(pc1.todos('paciente_tratamentos', { paciente_id: pac })[0].id);
      await reabrir(o);
      await aprovar(o);
      const cobertura = await orcamentos.coberturaDoOrcamento(pac, { procedimento: 'Canal' });
      return consulta(pc1, { paciente_id: pac, data_hora: '2027-12-01T13:00:00.000Z', procedimento: 'Canal', valor: 0, valor_final: 0, orcamento_id: cobertura.orcamentoId, tratamento_id: cobertura.tratamentoId });
    });
    await pc1.rodar(2);
    const la = await um('SELECT a.tratamento_id::text AS dela, t.id::text AS tratamento FROM agendamentos a, paciente_tratamentos t WHERE a.id = $1 AND t.paciente_id = $2', [marcada.id, pac]);
    ver('tratamento excluído e recriado pela aprovação: a consulta marcada depois continua ligada a ele', la && la.dela === la.tratamento && !pc1.lista().length, [la, pc1.resumo(), ultimas()]);
    pc1.limpar();
  }

  // A comissão paga e o recebimento desfeito, sem internet: o mesmo resultado do site.
  await db.query('DELETE FROM comissoes_regras WHERE profissional_id = $1', [ana.prof]);
  await db.query("INSERT INTO comissoes_regras (profissional_id, clinica_id, gatilho, tipo, valor, ativo) VALUES ($1, $2, 'debito_recebido', 'percentual', 30, true)", [ana.prof, A]);
  {
    const pac = await novoPaciente('Comissão Paga');
    const id = await atendida(pac, 1000);
    await pc1.rodar();
    await pc1.naTela(async () => recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(id), { tipo: 'recebido', recebimento: pix(1000), quando: agora() }));
    await pc1.rodar(2);
    await pc1.naTela(async () => {
      const [comissao] = pc1.todos('comissoes_lancamentos', { paciente_id: pac });
      await daComissao.pagarComissoes([comissao.id], hojeNoFuso());
      await debitos.estornarRecebimento({ tabela: 'agendamentos', id }, 'engano');
    });
    await pc1.rodar(2);
    const la = (await db.query('SELECT valor_comissao::float AS v, status FROM comissoes_lancamentos WHERE paciente_id = $1 ORDER BY valor_comissao DESC', [pac])).rows.map((c) => [c.v, c.status]);
    ver('comissão paga e recebimento desfeito sem internet: fica paga, com o acerto a descontar', JSON.stringify(la) === JSON.stringify([[300, 'pago'], [-300, 'pendente']]) && !pc1.lista().length, [la, pc1.resumo(), ultimas()]);
    pc1.limpar();
  }
  await db.query('DELETE FROM comissoes_regras WHERE profissional_id = $1', [ana.prof]);

  // O recebimento inteiro estava errado: desfeito, dividido e recebido de novo antes de a internet voltar.
  for (const [nome, refazer, esperado, entrada = 0] of [
    ['parcela em duas e recebe a primeira', async (pac, id) => { await debitos.parcelarConta((await contas(pac)).find((c) => c.refId === id), dividirEmParcelas(450, 2, '2027-01-10')); await receberConta(pac, 225); }, { aberto: 225, pago: 225 }],
    ['recebe 100 e depois o resto', async (pac) => { await receberConta(pac, 100); await receberConta(pac, 350); }, { aberto: 0, pago: 450 }],
    ['parcela em três, recebe a primeira, desfaz e recebe de novo', async (pac, id) => { await debitos.parcelarConta((await contas(pac)).find((c) => c.refId === id), dividirEmParcelas(450, 3, '2027-01-10')); await receberConta(pac, 150); await debitos.estornarRecebimento({ tabela: 'paciente_debitos', id }, 'forma errada'); await receberConta(pac, 150); }, { aberto: 300, pago: 150 }],
    ['que tinha entrada de 150, parcela o resto em duas e recebe a primeira', async (pac, id) => { await debitos.parcelarConta((await contas(pac)).find((c) => c.refId === id), dividirEmParcelas(300, 2, '2027-01-10')); await receberConta(pac, 150); }, { aberto: 150, pago: 300 }, 150],
    ['que tinha entrada de 150, recebe 100 e depois o resto', async (pac) => { await receberConta(pac, 100); await receberConta(pac, 200); }, { aberto: 0, pago: 450 }, 150],
  ]) {
    const pac = await novoPaciente(`Desfaz e ${nome}`);
    await casar(pc1, pc2);
    const id = await pc1.naTela(() => debitos.criarDebito({ pacienteId: pac, clinicaId: A, descricao: 'Canal', valor: 450, profissionalId: ana.prof }));
    await pc1.naTela(async () => {
      if (entrada) await receberConta(pac, entrada);
      await receberConta(pac, 450 - entrada);
    });
    await casar(pc1, pc2);
    await pc1.naTela(async () => {
      await debitos.estornarRecebimento({ tabela: 'paciente_debitos', id }, 'forma errada');
      await refazer(pac, id);
    });
    await casar(pc1, pc2);
    const { aberto, pago } = await dinheiroDo(pac);
    ver(`sem internet, desfaz o recebimento de 450, ${nome}: a nuvem fica igual, sem pergunta`, JSON.stringify({ aberto, pago }) === JSON.stringify(esperado) && !pc1.lista().length && !pc1.banco.contarOutbox() && !(await diferencasDo(pc1, pac)).length && !(await diferencasDo(pc2, pac)).length, [aberto, pago, pc1.resumo(), await diferencasDo(pc1, pac), ultimas()]);
    pc1.limpar();
  }

  // "O débito dele continua na aba Débitos", diz a ficha ao excluir o tratamento: recebido em parte antes de a exclusão subir, o dinheiro entra.
  {
    const pac = await novoPaciente('Tratamento excluído');
    const tratamento = pc1.gravar('paciente_tratamentos', 'insert', { paciente_id: pac, clinica_id: A, procedimento: 'Canal', valor: 300, status: 'andamento' });
    await pc1.naTela(() => debitos.criarDebito({ pacienteId: pac, clinicaId: A, descricao: 'Canal', valor: 300, tratamentoId: tratamento.id, profissionalId: ana.prof }));
    await casar(pc1, pc2);
    await pc1.naTela(async () => {
      await excluirTratamento(tratamento.id);
      await receberConta(pac, 100);
    });
    await casar(pc1, pc2);
    const { aberto, pago } = await dinheiroDo(pac);
    ver('exclui o tratamento e recebe 100 do débito dele, sem internet: entra no caixa e faltam 200, sem pergunta', aberto === 200 && pago === 100 && !pc1.lista().length && !(await diferencasDo(pc1, pac)).length, [aberto, pago, pc1.resumo(), await diferencasDo(pc1, pac), ultimas()]);
    pc1.limpar();
  }

  // O pedaço recebido é da parcela em que entrou, mesmo com o resto dela cancelado: não abate das outras.
  for (const [nome, passos, esperado] of [
    ['cancela os 100 que faltam da 2ª (negociado) e recebe a 1ª inteira', async (_o, pac, [primeira]) => { await debitos.cancelarConta((await contas(pac)).find((c) => c.valor === 100), 'negociado'); await receberConta(pac, primeira.valor); }, { aberto: 0, pago: 400 }],
    ['desfaz a aprovação', async (o) => { await desfazer(o); }, { aberto: 0, pago: 150 }],
    ['desfaz a aprovação e aprova de novo', async (o) => { await desfazer(o); await reabrir(o); await aprovar(o); }, { aberto: 350, pago: 150 }],
  ]) {
    const pac = await novoPaciente(`Parcela: ${nome}`);
    await casar(pc1, pc2);
    const o = await pc1.naTela(() => novoOrcamento(pac, [['Canal', 500]]));
    await pc1.naTela(async () => { await aprovar(o); await debitos.parcelarConta((await contas(pac))[0], dividirEmParcelas(500, 2, '2027-01-10')); });
    await casar(pc1, pc2);
    await pc1.naTela(async () => {
      const parcelas = await contas(pac);
      await debitos.receberConta(parcelas[1], pix(150), agora());
      await passos(o, pac, parcelas);
    });
    await casar(pc1, pc2);
    ver(`sem internet, recebe 150 da 2ª parcela e ${nome}: o dinheiro entra, sem pergunta`, JSON.stringify(await dinheiroDo(pac)) === JSON.stringify(esperado) && !pc1.lista().length && !pc1.banco.contarOutbox() && !(await diferencasDo(pc1, pac)).length && !(await diferencasDo(pc2, pac)).length, [await dinheiroDo(pac), pc1.resumo(), await diferencasDo(pc1, pac), ultimas()]);
    pc1.limpar();
  }

  // Dois computadores sem internet no mesmo dinheiro: a dívida não cresce, e o que o banco não aceita chega com a frase dele.
  const NOS_DOIS = [
    ['a mesma consulta recebida em parte nos dois (80 e 50)', async (pac) => atendida(pac, 200), async (pac, id, i) => recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(id), { tipo: 'recebido', recebimento: pix([80, 50][i]), quando: agora() }), 200],
    ['a mesma consulta: um recebe tudo, o outro uma parte', async (pac) => atendida(pac, 200), async (pac, id, i) => recebimento.concluirAtendimento(await recebimento.lerConsultaParaConcluir(id), { tipo: 'recebido', recebimento: pix([200, 80][i]), quando: agora() }), 200],
    ['o mesmo débito parcelado nos dois', async (pac) => pc1.naTela(() => debitos.criarDebito({ pacienteId: pac, clinicaId: A, descricao: 'Canal', valor: 900, profissionalId: ana.prof })), async (pac, _id, i) => debitos.parcelarConta((await contas(pac))[0], dividirEmParcelas(900, 3 + i, '2027-01-10')), 900],
    ['o mesmo débito: um recebe tudo, o outro uma parte', async (pac) => pc1.naTela(() => debitos.criarDebito({ pacienteId: pac, clinicaId: A, descricao: 'Canal', valor: 100, profissionalId: ana.prof })), async (pac, _id, i) => receberConta(pac, [100, 30][i]), 100],
    ['o mesmo orçamento aprovado nos dois', async (pac) => pc1.naTela(() => novoOrcamento(pac, [['Canal', 600], ['Limpeza', 300]])), async (_pac, o) => aprovar(o), 900],
    ['o mesmo orçamento: um aprova, o outro muda os itens', async (pac) => pc1.naTela(() => novoOrcamento(pac, [['Canal', 600], ['Limpeza', 300]])), async (_pac, o, i) => (i === 0 ? aprovar(o) : mudar(o, 100)), 900],
  ];
  for (const [nome, preparar, fazer, valor] of NOS_DOIS) {
    const pac = await novoPaciente(nome);
    await casar(pc1, pc2);
    const alvo = await preparar(pac);
    await casar(pc1, pc2);
    for (const [i, pc] of [pc1, pc2].entries()) await pc.naTela(() => fazer(pac, alvo, i));
    await casar(pc1, pc2);
    const { aberto, pago } = await dinheiroDo(pac);
    const recusados = [...pc1.lista(), ...pc2.lista()].filter((c) => c.resolucao === 'recusado');
    ver(`${nome}: a dívida não passa de ${valor}`, aberto + Math.min(pago, valor) <= valor, [aberto, pago]);
    ver('…toda recusa traz a frase do banco, e é ela que a tela mostra', recusados.every((c) => c.frase && textosDoConflito(c).explicacao === c.frase), recusados.map((c) => [c.tabela, c.motivo, c.frase]));
    const aToa = [...pc1.lista(), ...pc2.lista()].filter((c) => c.campos?.length && c.campos.every(({ coluna }) => TABELAS[c.tabela].semDisputa?.includes(coluna)));
    ver('…e nada é perguntado só por causa da hora ou de um número interno', !aToa.length, aToa.map((c) => [c.tabela, c.campos]));
    for (const pc of [pc1, pc2]) pc.lista().forEach((c) => pc.banco.resolverConflito(c.id, 'remoto'));
    await casar(pc1, pc2);
    ver('…e "Descartar" deixa os dois computadores iguais ao banco', !(await diferencasDo(pc1, pac)).length && !(await diferencasDo(pc2, pac)).length && !pc1.lista().length && !pc2.lista().length, [await diferencasDo(pc1, pac), await diferencasDo(pc2, pac), pc1.resumo(), pc2.resumo()]);
  }
}

// ---------------------------------------- o mesmo orçamento em dois lugares
assunto('Orçamento aprovado num lugar e mudado ou recusado no outro');
{
  const novo = (pac, valor) => orcamentos.salvarOrcamento({ id: crypto.randomUUID(), novo: true, clinica_id: A, paciente_id: pac, profissional_id: ana.prof, comercial_id: null, validade: null, desconto: 0, observacoes: null, criado_por: null },
    [{ id: crypto.randomUUID(), tratamento_base_id: null, procedimento: 'Canal', dente: null, quantidade: 1, valor_unitario: valor }]);
  const reler = (o) => orcamentos.obterOrcamento(o.id);
  const aprovar = async (o) => orcamentos.aprovarOrcamento(await reler(o), null);
  const recusar = async (o) => orcamentos.recusarOrcamento(await reler(o), 'caro');
  const mudar = async (o, valor) => orcamentos.salvarOrcamento({ ...(await reler(o)), novo: false }, (await orcamentos.listarItens([o.id])).get(o.id).map((i) => ({ ...i, valor_unitario: valor })));
  const la = async (o, pac) => [(await um('SELECT status FROM orcamentos WHERE id = $1', [o.id])).status, (await dinheiroDo(pac)).aberto, (await db.query("SELECT status FROM paciente_tratamentos WHERE orcamento_id = $1", [o.id])).rows.map((t) => t.status).join()];
  const preparar = async (nome) => {
    const pac = await novoPaciente(nome);
    await casar(pc1, pc2);
    const o = await pc1.naTela(() => novo(pac, 200));
    await casar(pc1, pc2);
    return [pac, o];
  };

  const [pac, o] = await preparar('Preço mudou');
  await pc2.naTela(() => mudar(o, 500));
  await pc2.rodar();
  await pc1.naTela(() => aprovar(o));
  await casar(pc1, pc2);
  const aviso = pc1.lista();
  ver('aprovado aqui por R$ 200, com o preço já em R$ 500: não fica aprovado, e um aviso só diz por quê', (await la(o, pac))[0] !== 'aprovado' && aviso.length === 1 && aviso[0].motivo === 'orcamento_mudou' && /200,00.*500,00/.test(textoDoAviso(aviso[0]).texto) && !pc2.lista().length, [await la(o, pac), pc1.resumo(), ultimas()]);
  pc1.limpar();
  await pc1.naTela(() => aprovar(o));
  await casar(pc1, pc2);
  ver('…aprovado de novo: a cobrança fecha em R$ 500, sem repetir a que já tinha subido', JSON.stringify(await la(o, pac)) === JSON.stringify(['aprovado', 500, 'planejado']) && ![pc1, pc2].some((pc) => pc.lista().length) && !(await diferencasDo(pc1, pac)).length, [await la(o, pac), pc1.resumo(), await diferencasDo(pc1, pac), ultimas()]);

  {
    const [dono, orc] = await preparar('Um parcela e outro desfaz');
    await pc1.naTela(() => aprovar(orc));
    await casar(pc1, pc2);
    await pc1.naTela(async () => debitos.parcelarConta((await contas(dono))[0], dividirEmParcelas(200, 4, '2027-01-10')));
    await pc2.naTela(async () => orcamentos.desfazerAprovacao(await reler(orc), 'desistiu'));
    await casar(pc1, pc2);
    ver('um computador parcela a cobrança enquanto o outro desfaz a aprovação: nenhuma parcela fica em aberto', JSON.stringify(await la(orc, dono)) === JSON.stringify(['recusado', 0, 'cancelado']) && ![pc1, pc2].some((pc) => pc.lista().length || pc.banco.contarOutbox()) && !(await diferencasDo(pc1, dono)).length && !(await diferencasDo(pc2, dono)).length, [await la(orc, dono), pc1.resumo(), pc2.resumo(), await diferencasDo(pc1, dono), ultimas()]);
    for (const pc of [pc1, pc2]) pc.limpar();
  }

  for (const [quemAprova, escolha] of [[pc1, 'recusa'], [pc1, 'aprovação'], [pc2, 'recusa'], [pc2, 'aprovação']]) {
    const [dono, orc] = await preparar(`Um aprova e outro recusa ${quemAprova === pc1 ? 1 : 2} ${escolha}`);
    const quemRecusa = quemAprova === pc1 ? pc2 : pc1;
    await quemAprova.naTela(() => aprovar(orc));
    await esperar(5);
    await quemRecusa.naTela(() => recusar(orc));
    // Chega primeiro à nuvem ora a aprovação, ora a recusa.
    for (const pc of [pc2, pc1]) await pc.rodar(2);
    await casar(pc1, pc2);
    const porOra = await la(orc, dono);
    const [lista, ...mais] = [pc1, pc2].flatMap((pc) => pc.lista().map((c) => [pc, c]));
    ver(`um computador aprova e o outro recusa (chega antes a ${quemAprova === pc2 ? 'aprovação' : 'recusa'}): por ora vale a aprovação, com uma pergunta só`, JSON.stringify(porOra) === JSON.stringify(['aprovado', 200, 'planejado']) && lista?.[1].tabela === 'orcamentos' && !mais.length, [porOra, pc1.resumo(), pc2.resumo(), ultimas()]);
    const daqui = lista?.[0] === quemRecusa ? 'recusa' : 'aprovação';
    lista?.[0].banco.resolverConflito(lista[1].id, escolha === daqui ? 'local' : 'remoto');
    await casar(pc1, pc2);
    const fim = await la(orc, dono);
    ver(`…quem escolhe a ${escolha} fica com ${escolha === 'recusa' ? 'nada em aberto e o tratamento cancelado' : 'a cobrança e o tratamento'}, igual nos dois computadores`, JSON.stringify(fim) === JSON.stringify(escolha === 'recusa' ? ['recusado', 0, 'cancelado'] : ['aprovado', 200, 'planejado']) && ![pc1, pc2].some((pc) => pc.lista().length) && !(await diferencasDo(pc1, dono)).length && !(await diferencasDo(pc2, dono)).length, [fim, pc1.resumo(), pc2.resumo(), await diferencasDo(pc1, dono), ultimas()]);
  }

  // O outro mandou para o paciente, ou mudou o preço e recusou. Do orçamento aprovado o banco só aceita a recusa, sem mexer no valor.
  for (const [nome, noOutro, situacao] of [
    ['marca "Enviado"', async (orc) => orcamentos.mudarStatus(await reler(orc), 'enviado'), 'enviado'],
    ['muda o preço e recusa', async (orc) => { await mudar(orc, 500); await recusar(orc); }, 'recusado'],
  ]) {
    const [dono, orc] = await preparar(`Um aprova e outro ${nome}`);
    await pc1.naTela(() => aprovar(orc));
    await esperar(5);
    await pc2.naTela(() => noOutro(orc));
    await pc1.rodar(2);
    await pc2.rodar(2);
    await casar(pc1, pc2);
    const perguntas = pc2.lista().filter((c) => c.tabela === 'orcamentos').length;
    for (const c of pc2.lista()) pc2.banco.resolverConflito(c.id, 'local');
    await casar(pc2, pc1);
    const fim = await la(orc, dono);
    ver(`um computador aprova e o outro ${nome}: quem fica com a do outro termina com ela, sem cobrança e sem o orçamento aprovado por baixo`, perguntas === 1 && fim[0] === situacao && fim[1] === 0 && fim[2] === 'cancelado' && ![pc1, pc2].some((pc) => pc.lista().length || pc.banco.contarOutbox()), [perguntas, fim, pc1.resumo(), pc2.resumo(), ultimas()]);
    for (const pc of [pc1, pc2]) pc.limpar();
  }

  // Com a assinatura suspensa as duas etapas são recusadas e viram um item só na lista: "Tentar enviar de novo" manda a recusa antes.
  {
    const [dono, orc] = await preparar('Assinatura suspensa');
    await pc1.naTela(() => aprovar(orc));
    await casar(pc1, pc2);
    const suspender = (sim) => db.query('UPDATE redes SET ativa = $2 WHERE id = (SELECT rede_id FROM clinicas WHERE id = $1)', [A, !sim]);
    await suspender(true);
    await pc1.naTela(async () => { await orcamentos.desfazerAprovacao(await reler(orc), 'errei o preço'); await orcamentos.reabrirOrcamento(await reler(orc), null); });
    await pc1.rodar(2);
    await suspender(false);
    const recusadas = pc1.lista().length;
    for (const c of [...pc1.lista()].reverse()) pc1.banco.resolverConflito(c.id, 'local');
    await casar(pc1, pc2);
    const fim = await la(orc, dono);
    ver('aprovação desfeita e orçamento reaberto com a assinatura suspensa: depois de regularizar, "Tentar enviar de novo" leva os dois', recusadas === 3 && JSON.stringify(fim) === JSON.stringify(['em_aberto', 0, 'cancelado']) && ![pc1, pc2].some((pc) => pc.lista().length || pc.banco.contarOutbox()), [recusadas, fim, pc1.resumo(), ultimas()]);
    for (const pc of [pc1, pc2]) pc.limpar();
  }
}

// ------------------------------------------------------- pessoas e permissões
assunto('Várias pessoas no mesmo computador');
{
  const evolucoes = (pc) => pc.todos('paciente_evolucoes', { paciente_id: paciente.id }).map((e) => e.texto);
  nuvem.fora = true;
  pc1.gravar('despesas', 'insert', { clinica_id: A, descricao: 'Luz', valor: 90, data: '2026-12-23', tipo: 'saida', status: 'pago' });
  pc1.gravar('pacientes', 'update', { telefone: '(11) 95555-0000' }, paciente.id);
  nuvem.fora = false;
  await pc1.entrar(bia);
  const luz = async () => (await um("SELECT count(*)::int AS n FROM despesas WHERE descricao = 'Luz'")).n;
  const [antes, telefone] = [await luz(), (await um('SELECT telefone FROM pacientes WHERE id = $1', [paciente.id])).telefone];
  estado = await pc1.rodar();
  ver('a recepção entra: o que ela pode enviar sobe, a despesa espera quem lançou', antes === 0 && telefone === '(11) 95555-0000' && pc1.banco.contarOutbox() === 1 && !pc1.lista().length, [antes, telefone, pc1.resumo(), ultimas()]);
  ver('…e a tela diz de quem é', estado.outros.length === 1 && estado.outros[0].nome === 'Ana Prado' && estado.outros[0].enviar === 1 && estado.pendentes === 0, estado.outros);
  await pc1.entrar(ana);
  ver('…ela volta e a despesa sobe', await luz() === 1 && pc1.banco.contarOutbox() === 0, [pc1.resumo(), ultimas()]);

  // Quem não vê a ficha usa o computador: a evolução escrita no intervalo não pode se perder para quem vê.
  await db.query("UPDATE permissoes_modulos SET pode_acessar = false WHERE profissional_id = $1 AND modulo = 'ficha_paciente'", [bia.prof]);
  await pc1.entrar(bia);
  await pc1.rodar(2);
  await db.query("INSERT INTO paciente_evolucoes (paciente_id, texto, legacy_id) VALUES ($1, 'no intervalo', 'z9')", [paciente.id]);
  await pc1.rodar();
  await pc1.entrar(ana);
  ver('evolução escrita enquanto a recepção usava o computador chega à dentista', evolucoes(pc1).includes('no intervalo'), evolucoes(pc1));
  const balcao = computador('balcao', bia);
  await balcao.rodar();
  ver('sem o módulo, a evolução não desce', balcao.todos('pacientes').length > 0 && !evolucoes(balcao).length, evolucoes(balcao));
  await db.query("UPDATE permissoes_modulos SET pode_acessar = true WHERE profissional_id = $1 AND modulo = 'ficha_paciente'", [bia.prof]);
  await balcao.sync.trocouDePessoa();
  await balcao.rodar();
  ver('ganhou o módulo: as evoluções antigas descem', evolucoes(balcao).includes('no intervalo') && evolucoes(balcao).includes('Primeira'), evolucoes(balcao));

  // Financeiro na matriz, só agenda na filial.
  const caixa = computador('caixa', fabi);
  await caixa.rodar();
  ver('módulo por unidade: Financeiro vê as despesas só de onde o tem', caixa.todos('despesas').length > 0 && caixa.todos('despesas').every((d) => d.clinica_id === A), caixa.todos('despesas').map((d) => d.clinica_id));

  await db.query("INSERT INTO notificacoes (user_id, titulo, mensagem) VALUES ($1, 'só da Ana', 'x')", [ana.id]);
  await pc1.rodar();
  const temAviso = () => pc1.todos('notificacoes', { titulo: 'só da Ana' }).length;
  const comAna = temAviso();
  await pc1.entrar(bia);
  const comBia = temAviso();
  await pc1.entrar(ana);
  ver('aviso pessoal não fica para quem entra depois, e volta com a dona', comAna === 1 && comBia === 0 && temAviso() === 1, [comAna, comBia, temAviso()]);

  pc1.gravar('audit_log', 'insert', { user_id: ana.id, acao: 'exportou', entidade: 'paciente', entidade_id: paciente.id, criado_em: new Date(Date.now() - 3 * 3_600_000).toISOString() });
  await pc1.rodar();
  const registro = await um("SELECT detalhes, user_id FROM audit_log WHERE acao = 'exportou' ORDER BY criado_em DESC LIMIT 1");
  ver('o que se faz no aplicativo entra na auditoria, com a hora em que foi feito', registro?.user_id === ana.id && Boolean(registro.detalhes?.feito_em) && pc1.banco.contarOutbox() === 0 && !pc1.todos('audit_log').length, [registro, ultimas()]);

  const outro = pc1.todos('pacientes', { clinica_id: A }).find((p) => p.id !== paciente.id);
  await balcao.rodar();
  balcao.gravar('pacientes', 'delete', null, outro.id);
  await balcao.rodar();
  ver('exclusão que a permissão barra: o paciente volta, com aviso', Boolean(balcao.obter('pacientes', outro.id)) && balcao.lista().some((c) => c.motivo === 'exclusao_recusada' && c.versao_local?.nome === outro.nome) && Boolean(await um('SELECT 1 AS x FROM pacientes WHERE id = $1', [outro.id])), [balcao.resumo(), ultimas()]);
}

// ------------------------------------------------------- computador dividido
assunto('Computador dividido: cada pessoa lê o que leria no site');
{
  const noSite = async (quem, tabela) => {
    const ids = [];
    for (let offset = 0; ids.length === offset; offset += 1000) {
      const r = await fetch(`${API}/api/dados`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${quem.token}` },
        body: JSON.stringify({ tabela, op: 'select', campos: 'id', ordem: [{ col: 'id' }], limite: 1000, offset }),
      });
      ids.push(...(await r.json()).dados.map((l) => String(l.id)));
    }
    return ids.sort();
  };
  /** As tabelas em que a tela do computador não mostra o mesmo que o site. */
  const diferentes = async (pc) => {
    const saida = [];
    for (const tabela of ORDEM_SYNC.filter((t) => !TABELAS[t].soInclui)) {
      const la = await noSite(pc.quem, tabela);
      const aqui = pc.banco.consultar(tabela, { daPessoa: true }).map((l) => String(l.id)).sort();
      if (JSON.stringify(la) !== JSON.stringify(aqui) || pc.banco.contar(tabela, { daPessoa: true }) !== la.length) saida.push([tabela, `site ${la.length}`, `computador ${aqui.length}`]);
    }
    return saida;
  };
  // Um registro de cada tipo que tem dono: nas duas unidades, e de um paciente que veio da outra devendo.
  for (const [clinica, i] of [[A, 1], [B, 2]]) {
    const pac = await novoPaciente(`Dividido ${i}`, clinica);
    const orc = (await um('INSERT INTO orcamentos (clinica_id, paciente_id, valor_total) VALUES ($1, $2, 10) RETURNING id', [clinica, pac])).id;
    await db.query("INSERT INTO orcamento_itens (orcamento_id, clinica_id, procedimento, valor_unitario, valor_total) VALUES ($1, $2, 'x', 10, 10)", [orc, clinica]);
    await db.query("INSERT INTO orcamento_contatos (clinica_id, paciente_id, orcamento_id, canal, resultado) VALUES ($1, $2, $3, 'telefone', 'pensando')", [clinica, pac, orc]).catch(async () => db.query('INSERT INTO orcamento_contatos (clinica_id, paciente_id, orcamento_id) VALUES ($1, $2, $3)', [clinica, pac, orc]));
    await db.query("INSERT INTO paciente_tratamentos (paciente_id, clinica_id, procedimento, status) VALUES ($1, $2, 'x', 'planejado')", [pac, clinica]);
    await db.query("INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'x', 10, 'pendente')", [pac, clinica]);
    await db.query("INSERT INTO paciente_evolucoes (paciente_id, texto) VALUES ($1, 'x')", [pac]);
    await db.query("INSERT INTO paciente_anamneses (paciente_id, respostas) VALUES ($1, '{}')", [pac]);
    await db.query("INSERT INTO despesas (clinica_id, descricao, valor, data, tipo, status) VALUES ($1, 'x', 1, '2026-12-01', 'saida', 'pago')", [clinica]);
    await db.query("INSERT INTO whatsapp_mensagens (clinica_id, chat_id, texto, wwebjs_id) VALUES ($1, 'c', 'x', $2)", [clinica, `dividido-${i}`]);
    await db.query("INSERT INTO comissoes_regras (profissional_id, clinica_id, gatilho, tipo, valor, ativo) VALUES ($1, $2, 'orcamento_aprovado', 'percentual', 1, false)", [bia.prof, clinica]);
    const [coluna] = (await db.query("INSERT INTO kanban_colunas (clinica_id, titulo) VALUES ($1, 'x') RETURNING id", [String(clinica)])).rows;
    await db.query("INSERT INTO kanban_cartoes (coluna_id, clinica_id, paciente_id, descricao) VALUES ($1, $2, $3, 'x')", [coluna.id, String(clinica), pac]);
    await db.query('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [pac, clinica]);
    if (clinica === A) {
      const veio = await novoPaciente('Veio Devendo', B);
      await db.query("INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'da antiga', 10, 'pendente')", [veio, B]);
      await db.query("INSERT INTO paciente_tratamentos (paciente_id, clinica_id, procedimento, status) VALUES ($1, $2, 'da antiga', 'planejado')", [veio, B]);
      await db.query('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [veio, A]);
    }
  }
  const dividido = computador('dividido', ana);
  await dividido.rodar(2);
  ver('quem administra lê no computador tudo o que lê no site', !(await diferentes(dividido)).length, await diferentes(dividido));

  const { rows: tinha } = await db.query('SELECT clinica_id, modulo, pode_acessar FROM permissoes_modulos WHERE profissional_id = $1', [bia.prof]);
  const { rows: vinculos } = await db.query('SELECT clinica_id FROM profissionais_clinicas WHERE profissional_id = $1', [bia.prof]);
  const permitir = async (clinica, modulos) => {
    await db.query('DELETE FROM permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2', [bia.prof, clinica]);
    for (const modulo of modulos) await db.query('INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, true)', [bia.prof, clinica, modulo]);
  };
  const MODULOS = ['agenda', 'configuracoes', 'controle_protese', 'ficha_paciente', 'financeiro', 'inteligencia', 'marketing', 'orcamentos', 'conversas'];
  const reprovadas = [];
  for (const modulos of [[], ...MODULOS.map((m) => [m])]) {
    await permitir(A, modulos);
    await dividido.entrar(ana);
    await dividido.rodar();
    await dividido.entrar(bia);
    await dividido.rodar();
    const dif = await diferentes(dividido);
    if (dif.length) reprovadas.push([modulos.join() || 'nenhum módulo', dif]);
  }
  ver('depois de quem administra, uma pessoa com um módulo só (um por vez) lê o mesmo que no site, tabela por tabela', !reprovadas.length, reprovadas);

  // Agenda numa unidade e Financeiro na outra.
  await db.query('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2)', [bia.prof, B]);
  await permitir(A, ['agenda']);
  await permitir(B, ['financeiro']);
  await dividido.entrar(ana);
  await dividido.rodar();
  await dividido.entrar(bia);
  await dividido.rodar();
  ver('módulo diferente em cada unidade: também', !(await diferentes(dividido)).length, await diferentes(dividido));
  const daAna = dividido.todos('despesas').some((d) => d.clinica_id === A);
  await dividido.naTela(async () => dividido.entrar(ana));
  ver('…e a dona volta sem internet com tudo no lugar', daAna && dividido.banco.contar('despesas', { daPessoa: true }) === (await noSite(ana, 'despesas')).length, [daAna, dividido.banco.contar('despesas', { daPessoa: true })]);

  await db.query('DELETE FROM permissoes_modulos WHERE profissional_id = $1', [bia.prof]);
  await db.query('DELETE FROM profissionais_clinicas WHERE profissional_id = $1 AND NOT clinica_id = ANY ($2)', [bia.prof, vinculos.map((v) => Number(v.clinica_id))]);
  for (const { clinica_id: clinica, modulo, pode_acessar: pode } of tinha) await db.query('INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, $4)', [bia.prof, clinica, modulo, pode]);
  ver('toda leitura da equipe diz as colunas', nuvem.daEquipe.size > 0 && [...nuvem.daEquipe].every((s) => !/\*|cpf|telefone|email|endereco/.test(s)), [...nuvem.daEquipe]);
}

// -------------------------------------------------------------- unidade e acesso
assunto('Troca de unidade e acesso');
{
  await db.query('DELETE FROM profissionais_clinicas WHERE profissional_id = $1', [dani.prof]);
  await db.query('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [dani.prof, B]);
  await db.query("INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, $2, m, true FROM unnest(ARRAY['agenda', 'ficha_paciente']) AS m ON CONFLICT DO NOTHING", [dani.prof, B]);
  const soA = computador('matriz', bia);
  const soB = computador('filial', dani);
  await soA.rodar();
  await soB.rodar();
  ver('antes: só a matriz tem o paciente', Boolean(soA.obter('pacientes', paciente.id)) && !soB.obter('pacientes', paciente.id));
  const consultas = soA.todos('agendamentos', { paciente_id: paciente.id }).length;
  await db.query('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [paciente.id, B]);
  await soA.rodar();
  await soB.rodar();
  await pc1.rodar();
  ver('mudou de unidade: sai do computador da antiga, com a ficha; as consultas de lá ficam', !soA.obter('pacientes', paciente.id) && !soA.todos('paciente_evolucoes', { paciente_id: paciente.id }).length && consultas > 0 && soA.todos('agendamentos', { paciente_id: paciente.id }).length === consultas, [consultas, soA.resumo()]);
  ver('…chega ao da nova com as evoluções antigas', Boolean(soB.obter('pacientes', paciente.id)) && soB.todos('paciente_evolucoes', { paciente_id: paciente.id }).some((e) => e.texto === 'Primeira'), soB.todos('paciente_evolucoes', { paciente_id: paciente.id }).map((e) => e.texto));
  ver('…e quem entra nas duas continua com ele', pc1.obter('pacientes', paciente.id)?.clinica_id === B);

  // Paciente que deve muda de unidade: o que está em aberto vai junto, o que já entrou no caixa fica.
  const { levarContasEmAberto } = await daTela('lib/fichaPaciente');
  const devedor = await novoPaciente('Muda devendo');
  await db.query("INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Em aberto', 700, 'pendente')", [devedor, A]);
  await db.query("INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, valor_liquido, status, data_pagamento) VALUES ($1, $2, 'Recebido', 300, 300, 'pago', now())", [devedor, A]);
  const outroDia = consulta(pc1, { data_hora: '2027-09-01T13:00:00.000Z', procedimento: 'Vai para a outra' });
  await pc1.rodar();
  for (const pc of [soA, soB]) await pc.rodar();
  const contasEm = (pc) => pc.todos('paciente_debitos', { paciente_id: devedor }).map((d) => [d.descricao, d.clinica_id]).sort();
  const antesDaMudanca = contasEm(soA);
  const estavaNaAgenda = Boolean(soA.obter('agendamentos', outroDia.id));
  await pc1.naTela(async () => {
    pc1.gravar('pacientes', 'update', { clinica_id: B }, devedor);
    await levarContasEmAberto(devedor, A, B);
    pc1.gravar('agendamentos', 'update', { clinica_id: B }, outroDia.id);
  });
  await pc1.rodar();
  for (const pc of [soA, soB, pc1]) await pc.rodar();
  ver('paciente que deve muda de unidade: a conta em aberto sai do computador da antiga, e o que foi recebido fica no caixa de lá', antesDaMudanca.length === 2 && JSON.stringify(contasEm(soA)) === JSON.stringify([['Recebido', A]]), [antesDaMudanca, contasEm(soA), pc1.resumo(), ultimas()]);
  ver('…e chega ao da nova', contasEm(soB).some(([nome, clinica]) => nome === 'Em aberto' && clinica === B), contasEm(soB));
  ver('consulta passada para a outra unidade: sai da agenda do computador da antiga e aparece na da nova', estavaNaAgenda && !soA.obter('agendamentos', outroDia.id) && [soB, pc1].every((pc) => pc.obter('agendamentos', outroDia.id)?.clinica_id === B), [estavaNaAgenda, soA.obter('agendamentos', outroDia.id)?.clinica_id, soB.obter('agendamentos', outroDia.id)?.clinica_id, pc1.resumo(), ultimas()]);
  ver('…e quem entra nas duas vê as duas', JSON.stringify(contasEm(pc1)) === JSON.stringify([['Em aberto', B], ['Recebido', A]]), contasEm(pc1));

  // A antiga recebe sem internet enquanto alguém leva a conta para a nova: o dinheiro entrou lá, e ninguém paga duas vezes.
  const { carregarConsultasEDebitos, contasDaUnidade, passarConsultasParaDebito, salvarCadastro } = await daTela('lib/fichaPaciente');
  const transferir = (pac) => pc1.naTela(async () => {
    const { consultas: dele, debitos: deve } = await carregarConsultasEDebitos(pac);
    await passarConsultasParaDebito(contasDaUnidade(dele, deve, A).contas);
    await salvarCadastro(pac, { clinica_id: B });
    await levarContasEmAberto(pac, A, B);
  });
  const caixaDe = async (pac) => JSON.stringify((await db.query("SELECT clinica_id::int AS c, sum(valor_liquido)::float AS v FROM paciente_debitos WHERE paciente_id = $1 AND status = 'pago' GROUP BY 1", [pac])).rows.map((l) => [l.c, l.v]));
  const financeiro = async (sim) => {
    await db.query("UPDATE permissoes_modulos SET pode_acessar = $2 WHERE profissional_id = $1 AND modulo = 'financeiro'", [bia.prof, sim]);
    await soA.sync.trocouDePessoa();
  };
  await financeiro(true);
  for (const [nome, criar] of [
    ['débito', (pac) => db.query("INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Canal', 300, 'pendente')", [pac, A])],
    ['consulta em aberto', async (pac) => db.query("UPDATE agendamentos SET status = 'fiado' WHERE id = $1", [await atendida(pac, 300)])],
  ]) {
    const pac = await novoPaciente(`Paga na antiga: ${nome}`);
    await criar(pac);
    await casar(pc1, soA);
    await soA.naTela(() => receberConta(pac, 300));
    await transferir(pac);
    await casar(pc1, soA);
    ver(`${nome} recebido inteiro na antiga, sem internet, enquanto a conta ia para a nova: entra no caixa da antiga e não fica nada em aberto`, (await dinheiroDo(pac)).aberto === 0 && await caixaDe(pac) === JSON.stringify([[A, 300]]) && !soA.lista().length && !soA.banco.contarOutbox() && !(await diferencasDo(pc1, pac)).length, [await dinheiroDo(pac), await caixaDe(pac), soA.resumo(), await diferencasDo(pc1, pac), ultimas()]);
    soA.limpar();
  }
  // Quem só entra na antiga desfaz a aprovação: não enxerga a cobrança, o tratamento e a consulta que já foram com o paciente. O banco tira os três.
  const aprovadoNaAntiga = (pac) => pc1.naTela(async () => {
    const novo = await orcamentos.salvarOrcamento({ id: crypto.randomUUID(), novo: true, clinica_id: A, paciente_id: pac, profissional_id: ana.prof, comercial_id: null, validade: null, desconto: 0, observacoes: null, criado_por: null },
      [{ id: crypto.randomUUID(), tratamento_base_id: null, procedimento: 'Canal', dente: null, quantidade: 1, valor_unitario: 450 }]);
    await orcamentos.aprovarOrcamento(novo, null);
    return novo;
  });
  const tratamentosDo = async (o) => (await um("SELECT string_agg(status, ',') AS s FROM paciente_tratamentos WHERE orcamento_id = $1", [o.id])).s;
  {
    const pac = await novoPaciente('Desfaz na antiga');
    const o = await aprovadoNaAntiga(pac);
    await casar(pc1, soA);
    await transferir(pac);
    await casar(pc1, soA);
    const tratamento = (await um('SELECT id FROM paciente_tratamentos WHERE orcamento_id = $1', [o.id])).id;
    const marcada = consulta(pc1, { paciente_id: pac, clinica_id: B, data_hora: '2027-11-01T13:00:00.000Z', valor: 0, valor_final: 0, orcamento_id: o.id, tratamento_id: tratamento });
    await casar(pc1, soA);
    await soA.naTela(async () => orcamentos.desfazerAprovacao(await orcamentos.obterOrcamento(o.id), 'desistiu'));
    await casar(soA, pc1);
    const la = await um(`SELECT o.status, (SELECT string_agg(t.status, ',') FROM paciente_tratamentos t WHERE t.orcamento_id = o.id) AS tratamentos, a.orcamento_id IS NULL AND a.tratamento_id IS NULL AS solta
      FROM orcamentos o, agendamentos a WHERE o.id = $1 AND a.id = $2`, [o.id, marcada.id]);
    ver('aprovação desfeita na antiga depois de o paciente mudar: nada fica em aberto na nova, e a consulta marcada volta a pedir preço', la?.status === 'recusado' && la.tratamentos === 'cancelado' && la.solta && (await dinheiroDo(pac)).aberto === 0 && !soA.lista().length && !pc1.lista().length && !(await diferencasDo(pc1, pac)).length, [la, await dinheiroDo(pac), soA.resumo(), pc1.resumo(), await diferencasDo(pc1, pac), ultimas()]);
    for (const pc of [soA, pc1]) pc.limpar();
  }
  // A consulta marcada na agenda da antiga é dela, mas o tratamento não: o banco cancela um e solta a outra.
  {
    const pac = await novoPaciente('Consulta na antiga');
    const o = await aprovadoNaAntiga(pac);
    await casar(pc1, soA);
    await transferir(pac);
    await casar(pc1, soA);
    const tratamento = (await um('SELECT id FROM paciente_tratamentos WHERE orcamento_id = $1', [o.id])).id;
    const marcada = consulta(pc1, { paciente_id: pac, clinica_id: A, data_hora: '2027-11-02T13:00:00.000Z', valor: 0, valor_final: 0, orcamento_id: o.id, tratamento_id: tratamento });
    await casar(pc1, soA);
    await soA.naTela(async () => orcamentos.desfazerAprovacao(await orcamentos.obterOrcamento(o.id), 'desistiu'));
    await casar(soA, pc1);
    const la = await um('SELECT orcamento_id IS NULL AND tratamento_id IS NULL AS solta FROM agendamentos WHERE id = $1', [marcada.id]);
    ver('aprovação desfeita na antiga, com a consulta na agenda de lá: ela não fica presa ao tratamento cancelado', la.solta && await tratamentosDo(o) === 'cancelado' && !soA.lista().length && !pc1.lista().length, [la, await tratamentosDo(o), soA.resumo(), pc1.resumo(), ultimas()]);
    for (const pc of [soA, pc1]) pc.limpar();
  }
  // A cobrança que ficou na antiga é dela: recebeu e desfez a aprovação sem internet, e o recebimento, que sobe depois do orçamento, entra.
  {
    const pac = await novoPaciente('Recebe e desfaz', B);
    await casar(pc1, soA);
    const o = await aprovadoNaAntiga(pac);
    await casar(pc1, soA);
    await soA.naTela(async () => {
      await receberConta(pac, 450);
      await orcamentos.desfazerAprovacao(await orcamentos.obterOrcamento(o.id), 'desistiu');
    });
    await casar(soA, pc1);
    ver('quem recebe na antiga e desfaz a aprovação, sem internet: o dinheiro entra, e o tratamento que foi com o paciente sai', await caixaDe(pac) === JSON.stringify([[A, 450]]) && (await dinheiroDo(pac)).aberto === 0 && await tratamentosDo(o) === 'cancelado' && !soA.lista().length && !soA.banco.contarOutbox(), [await dinheiroDo(pac), await tratamentosDo(o), soA.resumo(), ultimas()]);
    soA.limpar();
  }
  // Entra na nova, mas num módulo que não mostra a cobrança: também não alcança.
  {
    await db.query('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [bia.prof, B]);
    await db.query("INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'controle_protese', true)", [bia.prof, B]);
    await soA.sync.trocouDePessoa();
    const pac = await novoPaciente('Só Próteses na nova', B);
    await casar(pc1, soA);
    const o = await aprovadoNaAntiga(pac);
    await db.query('UPDATE paciente_debitos SET clinica_id = $2 WHERE orcamento_id = $1', [o.id, B]);
    await casar(pc1, soA);
    await soA.naTela(async () => orcamentos.desfazerAprovacao(await orcamentos.obterOrcamento(o.id), 'desistiu'));
    await casar(soA, pc1);
    ver('quem entra na nova só com Próteses desfaz a aprovação: nada fica em aberto', (await dinheiroDo(pac)).aberto === 0 && await tratamentosDo(o) === 'cancelado' && !soA.lista().length, [await dinheiroDo(pac), await tratamentosDo(o), soA.resumo(), ultimas()]);
    soA.limpar();
    await db.query('DELETE FROM profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2', [bia.prof, B]);
    await soA.sync.trocouDePessoa();
    await soA.sync.trocouDePessoa();
    await casar(soA);
  }
  // A conta muda de unidade entre a leitura e o envio: fica na lista, e "Tentar enviar de novo" manda o dinheiro como parte paga.
  {
    const pac = await novoPaciente('Muda no meio');
    await db.query("INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Canal', 300, 'pendente')", [pac, A]);
    await casar(pc1, soA);
    await soA.naTela(() => receberConta(pac, 300));
    nuvem.antesDe = { pedido: 'update paciente_debitos', fazer: async () => {
      await db.query('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [pac, B]);
      await db.query('UPDATE paciente_debitos SET clinica_id = $2 WHERE paciente_id = $1', [pac, B]);
    } };
    await soA.rodar();
    const naLista = soA.lista().length;
    for (const c of soA.lista()) soA.banco.resolverConflito(c.id, 'local');
    await casar(soA, pc1);
    ver('a conta mudou de unidade no instante do envio: "Tentar enviar de novo" leva o dinheiro', naLista === 1 && JSON.stringify(await dinheiroDo(pac)) === JSON.stringify({ aberto: 0, pago: 300 }) && !soA.lista().length && !soA.banco.contarOutbox(), [naLista, await dinheiroDo(pac), soA.resumo(), ultimas()]);
    soA.limpar();
  }
  // Sem o Financeiro, a nuvem não aceita dinheiro num paciente que já é de outra unidade: fica na lista com o valor, e quem administra resolve ali mesmo.
  await financeiro(false);
  {
    const pac = await novoPaciente('Paga na recepção');
    await db.query("INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Canal', 300, 'pendente')", [pac, A]);
    await casar(pc1, soA);
    await soA.naTela(() => receberConta(pac, 300));
    await transferir(pac);
    await casar(pc1, soA);
    const [item, ...mais] = soA.lista();
    ver('recebido pela recepção: um item só na lista, com o valor', item?.motivo === 'permissao' && !mais.length && camposDoConflito(item).some((c) => c.rotulo === 'Valor' && /300,00/.test(c.aqui)), [soA.resumo(), ultimas()]);
    await soA.entrar(ana);
    for (const c of soA.lista()) soA.banco.resolverConflito(c.id, 'local');
    await casar(soA, pc1);
    ver('…quem administra entra ali, toca em "Tentar enviar de novo" e o dinheiro entra', (await dinheiroDo(pac)).aberto === 0 && await caixaDe(pac) === JSON.stringify([[A, 300]]) && !soA.lista().length, [await dinheiroDo(pac), await caixaDe(pac), soA.resumo(), ultimas()]);
    await soA.entrar(bia);
  }

  await db.query('UPDATE profissionais SET ativo = false WHERE id = $1', [dani.prof]);
  await soB.rodar(3);
  await soB.sync.trocouDePessoa();
  await soB.sync.trocouDePessoa();
  ver('conta desligada: a sessão fecha e nada fica no computador', soB.desligada && !soB.todos('pacientes').length && !soB.todos('agendamentos').length, [soB.desligada, soB.todos('pacientes').length, ultimas()]);

  await db.query('DELETE FROM profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2', [bia.prof, A]);
  await soA.sync.trocouDePessoa();
  const naPrimeira = soA.todos('pacientes').length;
  await soA.sync.trocouDePessoa();
  ver('acesso retirado: sai na segunda resposta igual, não na primeira', naPrimeira > 0 && !soA.todos('pacientes').length && soA.perdeu.some((p) => p.clinica === A), [naPrimeira, soA.todos('pacientes').length]);
  await db.query('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [bia.prof, A]);
  await soA.sync.trocouDePessoa();
  await soA.rodar();
  ver('acesso devolvido: os pacientes antigos descem de novo', soA.todos('pacientes', { clinica_id: A }).length > 0, soA.todos('pacientes').length);
}

// ------------------------------------------------------------------ WhatsApp
assunto('WhatsApp em dois computadores');
{
  for (const tabela of ['whatsapp_envios', 'whatsapp_agendadas']) await db.query(`DELETE FROM ${tabela}`);
  await db.query("INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'agenda', true) ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = true", [bia.prof, A]);
  const recepcao = computador('recepcao', bia);
  const consultorio = computador('consultorio', bia);
  await recepcao.rodar();
  await consultorio.rodar();
  const mensagem = { tipo: 'lembrete', nome: 'Ana', telefone: '11988887777', texto: 't' };
  const reservas = await Promise.all([recepcao, consultorio].map((pc) => pc.reserva.reservarEnvio(A, 'lembrete:1:202706011300', mensagem)));
  ver('a mesma mensagem, dois computadores: uma reserva só', reservas.filter((r) => r.id != null).length === 1 && (await um('SELECT count(*)::int AS n FROM whatsapp_envios')).n === 1, [reservas, ultimas()]);
  // O número sorteado aqui já é de um envio de outra clínica: a mensagem não pode ficar sem sair por causa disso.
  const NUMERO = -230_000_000_000_888;
  await db.query("INSERT INTO whatsapp_envios (id, clinica_id, chave, tipo, status) VALUES ($1, $2, 'de outra', 'lembrete', 'enviada')", [NUMERO, B]);
  const { novoId } = recepcao.banco;
  const paciente_id = await novoPaciente('Mensagem');
  let sorteios = 0;
  recepcao.banco.novoId = (...args) => ((sorteios += 1) === 1 ? NUMERO : novoId(...args));
  const reserva = await recepcao.reserva.reservarEnvio(A, 'lembrete:2:202706011300', { ...mensagem, paciente_id });
  recepcao.banco.novoId = novoId;
  const dela = await um("SELECT id::text AS id, paciente_id FROM whatsapp_envios WHERE chave = 'lembrete:2:202706011300'");
  ver('número de envio que já é de outra clínica: a mensagem é reservada com outro', sorteios === 2 && reserva.id != null && String(reserva.id) === dela?.id && dela.paciente_id === paciente_id && dela.id !== String(NUMERO), [reserva, dela, ultimas()]);

  const agendada = recepcao.gravar('whatsapp_agendadas', 'insert', { clinica_id: A, telefone: '11988887777', texto: 'oi', enviar_em: '2026-12-01T12:00:00.000Z', status: 'pendente' });
  await recepcao.rodar();
  await consultorio.rodar();
  const pegaram = await Promise.all([recepcao, consultorio].map((pc) => pc.reserva.reservarAgendada(A, agendada.id)));
  ver('mensagem agendada: só um pega', pegaram.filter((r) => r.reservada).length === 1, [pegaram, ultimas()]);
}

// ---------------------------------------------------------------- novidades
assunto('Quais tabelas têm novidade');
{
  const parado = computador('parado', ana);
  await parado.rodar();
  /** Um ciclo comum, e o que ele pediu. */
  const ciclo = async () => {
    nuvem.pedidos.length = 0;
    await parado.sync.sincronizarAgora();
    return nuvem.pedidos.join(', ');
  };
  const incluir = (titulo, demora = 0) => db.query('INSERT INTO tarefas (clinica_id, titulo) SELECT $1::bigint, $2 FROM pg_sleep($3)', [A, titulo, demora]);
  const tem = (titulo) => parado.todos('tarefas', { titulo }).length === 1;
  let pediu = await ciclo();
  ver('computador parado: um pedido por ciclo', pediu === 'dados/novidades', pediu);
  await incluir('Novidade');
  pediu = await ciclo();
  ver('novidade numa tabela: só ela é lida', pediu === 'dados/novidades, select tarefas' && tem('Novidade'), pediu);

  // O carimbo é o da hora em que a gravação começou: quando esta aparece, a posição já passou dele.
  const demorada = incluir('Começou antes', 2);
  await esperar(300);
  await incluir('Começou depois');
  await ciclo();
  const [antes, depois] = [tem('Começou antes'), tem('Começou depois')];
  await demorada;
  await ciclo();
  const semReler = tem('Começou antes');
  await parado.rodar();
  ver('gravação que começou antes de outra e apareceu depois: chega na releitura', !antes && depois && !semReler && tem('Começou antes'), [antes, depois, semReler]);
}

// ------------------------------------------------------------ fichas pesadas
assunto('Fichas que não cabem numa resposta da API');
{
  // Foto antiga embutida na ficha: 30 de 1 MB, e uma que sozinha passa do teto.
  const pesada = (nome, mega) => um(`INSERT INTO pacientes (id, nome, clinica_id, ficha_medica) VALUES (gen_random_uuid(), $1, $2, jsonb_build_object('texto_livre', repeat('x', $3::int * 1048576))) RETURNING id`, [nome, A, mega]);
  for (let i = 0; i < 30; i += 1) await pesada('Pesada', 1);
  const { id: gigante } = await pesada('Gigante', 21);
  const seguinte = await novoPaciente('Depois da gigante');
  const novo = computador('pesado', ana);
  const { estado: fim } = await novo.rodar();
  const pesadas = novo.todos('pacientes', { nome: 'Pesada' });
  ver('instalação nova: a cópia termina, com as 30 inteiras', fim === 'sincronizado' && pesadas.length === 30 && pesadas.every((p) => p.ficha_medica.texto_livre.length === 1048576), [fim, pesadas.length, ultimas()]);
  ver('…e só a que não cabe nem sozinha fica de fora', !novo.obter('pacientes', gigante) && Boolean(novo.obter('pacientes', seguinte)));
  await db.query("DELETE FROM pacientes WHERE nome IN ('Pesada', 'Gigante')");
}

// ------------------------------------------------------------------ arquivos
assunto('Documentos entre computadores');
{
  const [daqui, dela, soAgenda] = [computador('anexa', ana), computador('abre', ana), computador('só agenda', fabi)];
  const laudo = `pacientes/${await novoPaciente('Com documento')}/documentos/1_laudo.pdf`;
  const naFilial = `pacientes/${await novoPaciente('Com documento na filial', B)}/documentos/2_exame.pdf`;
  await casar(daqui, dela, soAgenda);
  const anexar = async (pc, caminho) => {
    await pc.arquivos.guardar(caminho, '%PDF-1.4 laudo');
    pc.arquivos.enfileirar({ caminho, op: 'enviar', tipo: 'application/pdf' });
    await pc.arquivos.rodar();
  };

  await anexar(daqui, laudo);
  ver('o documento anexado aqui vai para o site e abre no outro computador', !daqui.arquivos.listar().length && await dela.arquivos.buscar(laudo) && fs.readFileSync(path.join(DISCO, 'abre', laudo), 'utf8') === '%PDF-1.4 laudo', daqui.arquivos.listar());
  await anexar(daqui, laudo);
  ver('a confirmação se perdeu e ele vai de novo: o site diz que já tem, e a fila anda', !daqui.arquivos.listar().length, daqui.arquivos.listar());
  await anexar(soAgenda, naFilial);
  const [recusado] = soAgenda.arquivos.listar();
  ver('quem não entra na ficha não anexa, e a tela mostra a frase do site', recusado?.parado && /não tem acesso à ficha/.test(recusado.frase), recusado);
  daqui.arquivos.enfileirar({ caminho: laudo, op: 'apagar' });
  await daqui.arquivos.rodar();
  ver('apagado aqui, não abre mais em lugar nenhum', !daqui.arquivos.listar().length && !(await computador('depois', ana).arquivos.buscar(laudo)), daqui.arquivos.listar());
}

// --------------------------------------------------------------------- login
assunto('O login do computador, na API de verdade');
{
  const arquivo = path.join(DISCO, 'sessao.json');
  const banco = criarBanco(':memory:', { instalacaoId: 'login', usuarioAtual: () => caio.id });
  let recusas = 0;
  const daqui = criarNuvem({ banco, site: API, sessaoAtual: (opcoes) => login.sessaoAtual(opcoes) });
  const login = criarLogin({ arquivo, desvioMs: daqui.desvio, renovar: daqui.renovar, aoRecusar: () => { recusas += 1; } });
  const novoLogin = async () => (await entrar(caio.email)).c;
  const conta = await novoLogin();
  login.guardar({ ...conta.sessao, entrou: true });
  const primeira = login.ler();
  const lerPacientes = () => daqui.ler(login.ler(), 'pacientes', { campos: 'id', limite: 1 }).then((linhas) => linhas.length, (err) => err.status);

  const { situacao, sessao: segunda } = await login.sessaoAtual({ forcar: true });
  ver('renova: outro passe e outra chave, da mesma pessoa', situacao === 'renovada' && segunda.refresh_token !== primeira.refresh_token && segunda.user.id === caio.id && segunda.expires_at > Date.now() / 1000 + 3000 && await lerPacientes() === 1, [situacao, segunda?.user]);
  login.gravar(primeira);
  const recuperada = await login.sessaoAtual({ forcar: true });
  ver('a resposta da renovação se perdeu: a chave de antes ainda serve', recuperada.situacao === 'renovada' && await lerPacientes() === 1, recuperada.situacao);
  login.gravar({ ...login.ler(), expires_at: 0 });
  const daJanela = await login.renovarParaJanela();
  ver('a janela recebe pelo programa o mesmo que a API daria', daJanela.status === 200 && JSON.stringify(Object.keys(daJanela.corpo).sort()) === JSON.stringify(Object.keys(conta.sessao).sort()) && daJanela.corpo.user.email === caio.email, daJanela);

  // Em outro aparelho, a pessoa sai de todos.
  const { situacao: antes } = await login.sessaoAtual();
  await (await novoLogin()).post('/login/sair', { todos: true });
  let depois = 1;
  // A API lembra por alguns segundos que a sessão valia.
  for (let i = 0; i < 25 && depois !== 401; i += 1) {
    await esperar(500);
    depois = await lerPacientes();
  }
  ver('acesso encerrado em outro aparelho: o pedido seguinte descobre, e o computador pede para entrar de novo', antes === 'valida' && depois === 401 && recusas === 1 && (await login.sessaoAtual()).situacao === 'recusada' && login.ler().user.id === caio.id, [antes, depois, recusas]);
  login.guardar({ ...(await novoLogin()).sessao, entrou: true });
  ver('…e entrar com a senha resolve', (await login.sessaoAtual()).situacao === 'valida' && await lerPacientes() === 1);
}

const internos = nuvem.recusas.filter((r) => r.status >= 500);
ver('nenhum erro interno do banco no caminho todo', !internos.length, internos.slice(0, 3));

mostrar(`\n${bons} de ${bons + falhas.length} verificações passaram`);
fs.rmSync(DISCO, { recursive: true, force: true });
process.exit(falhas.length ? 1 : 0);
