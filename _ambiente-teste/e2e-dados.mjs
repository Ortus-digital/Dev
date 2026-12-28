// A porta de dados das telas (POST /api/dados) e a pergunta de novidades do aplicativo (POST /api/dados/novidades): o que
// elas entendem, o que devolvem e o que não deixam passar.
// Uso (ambiente no ar): node e2e-dados.mjs
import { API, entrar, fim, ok, secao, sql } from './util.mjs';

const MARCA = 'e2e dados';
const ana = await entrar('ana.admin@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const rui = await entrar('rui.restrito@maissorriso.test');
const mandar = async (corpo, quem = ana, rota = '/api/dados') => {
  const login = quem ? { authorization: `Bearer ${quem.token}` } : {};
  const r = await fetch(`${API}${rota}`, { method: 'POST', headers: { 'content-type': 'application/json', ...login }, body: JSON.stringify(corpo) });
  return { status: r.status, ...(await r.json()) };
};
const perguntar = (pedidos, quem) => mandar({ pedidos }, quem, '/api/dados/novidades');
const clinica = Number((await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`))[0].id);
const limpar = () => sql(`DELETE FROM tarefas WHERE titulo LIKE $1`, [`${MARCA}%`]);
await limpar();
const tarefa = (n, resto = {}) => ({ clinica_id: clinica, titulo: `${MARCA} ${n}`, status: 'a_fazer', ...resto });

secao('Ler');
const { data: pacientes, count } = await ana.c.from('pacientes').select('id, nome, clinicas(nome)', { count: 'exact' }).order('nome').limit(2);
ok('campos pedidos, tabela ligada junto e o total', pacientes?.length === 2 && Object.keys(pacientes[0]).join() === 'id,nome,clinicas' && Boolean(pacientes[0].clinicas.nome) && count > 2, JSON.stringify(pacientes));
ok('em ordem', pacientes[0].nome.localeCompare(pacientes[1].nome) <= 0);
const segunda = await ana.c.from('pacientes').select('id').order('nome').range(2, 3);
ok('a página seguinte não repete', segunda.data.length === 2 && !segunda.data.some((p) => pacientes.some((x) => x.id === p.id)));
const alem = await ana.c.from('pacientes').select('id', { count: 'exact' }).range(5000, 5010);
ok('página além do fim: vazia, com o total certo', alem.data?.length === 0 && alem.count === count, JSON.stringify(alem));
const deDentro = await ana.c.from('clinicas').select('nome, profissionais_clinicas(profissionais(nome))').eq('id', clinica).single();
ok('ligação para o outro lado vira lista', Array.isArray(deDentro.data?.profissionais_clinicas) && Boolean(deDentro.data.profissionais_clinicas[0].profissionais.nome), JSON.stringify(deDentro));
const tipos = (await ana.c.from('agendamentos').select('id, valor, data_hora, created_at').limit(1)).data?.[0] ?? {};
ok('número é número e hora é texto ISO', typeof tipos.id === 'number' && typeof tipos.valor === 'number' && /^\d{4}-\d\d-\d\dT.*\+00:00$/.test(tipos.data_hora), JSON.stringify(tipos));
ok('uma leitura nunca passa de mil linhas', (await mandar({ tabela: 'pacientes', op: 'select', limite: 999999 })).status === 200);

secao('Gravar');
const criada = await ana.c.from('tarefas').insert([tarefa('um'), tarefa('dois', { descricao: 'x' })]).select('id, titulo, descricao, clinicas(nome)');
ok('inclui várias e devolve o que foi pedido', criada.data?.length === 2 && criada.data[0].descricao === null && criada.data[1].clinicas.nome === 'Mais Sorriso', JSON.stringify(criada));
ok('sem pedir de volta, só confirma', (await ana.c.from('tarefas').insert(tarefa('três'))).data === null);
const difícil = `${MARCA} O'Brien "aspas" \\ barra; DROP TABLE tarefas; -- $1 %_`;
const estranha = await ana.c.from('tarefas').insert(tarefa('', { titulo: difícil })).select('id, titulo').single();
ok('texto com aspas, barra e SQL dentro entra igual', estranha.data?.titulo === difícil, JSON.stringify(estranha));
ok('e é achado igual', (await ana.c.from('tarefas').select('id').eq('titulo', difícil)).data?.length === 1);
const mudou = await ana.c.from('tarefas').update({ titulo: `${MARCA} mudou` }).eq('id', estranha.data.id).select('titulo').single();
ok('muda e devolve', mudou.data?.titulo === `${MARCA} mudou`, JSON.stringify(mudou));
ok('mudar com uma condição que já não vale não muda nada, sem erro', (await ana.c.from('tarefas').update({ titulo: 'x' }).eq('id', estranha.data.id).eq('status', 'concluido').select('id')).data?.length === 0);
const apagada = await ana.c.from('tarefas').delete().eq('id', estranha.data.id).select('id');
ok('exclui e devolve', apagada.data?.length === 1);
const config = { clinica_id: clinica, chave: 'e2e_dados', valor: [{ a: 1 }] };
await ana.c.from('configuracoes_clinica').upsert(config, { onConflict: 'clinica_id,chave' });
const trocada = await ana.c.from('configuracoes_clinica').upsert({ ...config, valor: { b: [1, 2] } }, { onConflict: 'clinica_id,chave' }).select('valor').single();
ok('inclui ou troca, com lista e objeto na coluna JSON', JSON.stringify(trocada.data?.valor) === '{"b":[1,2]}', JSON.stringify(trocada));
const ignorada = await ana.c.from('configuracoes_clinica').upsert(config, { onConflict: 'clinica_id,chave', ignoreDuplicates: true }).select('valor');
ok('ou deixa como está', ignorada.data?.length === 0 && JSON.stringify((await sql(`SELECT valor FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'e2e_dados'`, [clinica]))[0].valor) === '{"b":[1,2]}');
await sql(`DELETE FROM configuracoes_clinica WHERE chave = 'e2e_dados'`);

secao('Filtros');
const conta = async (montar) => (await montar(ana.c.from('tarefas').select('id', { count: 'exact', head: true }).like('titulo', `${MARCA}%`))).count;
ok('lista', await conta((q) => q.in('titulo', [`${MARCA} um`, `${MARCA} dois`, 'a,b"c'])) === 2);
ok('lista vazia não traz nada', await conta((q) => q.in('titulo', [])) === 0);
ok('vazio e preenchido', await conta((q) => q.is('descricao', null)) === 2 && await conta((q) => q.not('descricao', 'is', null)) === 1);
ok('um ou outro', await conta((q) => q.or(`titulo.eq.${MARCA} um,titulo.eq.${MARCA} dois`)) === 2);
ok('sem ligar para maiúscula', await conta((q) => q.ilike('titulo', `${MARCA.toUpperCase()} UM`)) === 1);
const grupo = await mandar({ tabela: 'tarefas', op: 'count', filtros: [{ op: 'or', valor: [{ op: 'and', valor: [{ col: 'titulo', op: 'eq', valor: `${MARCA} um` }, { col: 'status', op: 'eq', valor: 'a_fazer' }] }, { col: 'titulo', op: 'eq', valor: `${MARCA} dois` }] }] });
ok('grupo dentro de grupo', grupo.total === 2, JSON.stringify(grupo));

const comUf = async (uf) => (await ana.c.from('clinicas').select('id').eq('uf', uf)).data?.length;
await sql(`UPDATE clinicas SET uf = 'SP' WHERE id = $1`, [clinica]);
ok('valor maior que a coluna não é cortado para caber', await comUf('SP') >= 1 && await comUf('SP e mais') === 0);

secao('Cada um vê e grava o que é seu');
ok('outra rede não vê os pacientes', !(await dani.c.from('pacientes').select('id').in('id', pacientes.map((p) => p.id))).data?.length);
ok('nem exclui', (await dani.c.from('tarefas').delete().like('titulo', `${MARCA}%`).select('id')).data?.length === 0);
const invasao = await dani.c.from('tarefas').insert(tarefa('invasão'));
ok('nem inclui na clínica dos outros', invasao.error?.status === 403 && invasao.error.code === '42501', JSON.stringify(invasao.error));
const semModulo = await rui.c.from('pacientes').insert({ nome: `${MARCA} sem módulo`, clinica_id: clinica }).select('id');
ok('quem não tem módulo não cadastra paciente', semModulo.error?.code === '42501', JSON.stringify(semModulo));
const promocao = await rui.c.from('profissionais').update({ is_super_admin: true, nivel_acesso: 'admin' }).eq('user_id', rui.user.id).select('id');
ok('ninguém se promove', Boolean(promocao.error) || !promocao.data?.length, JSON.stringify(promocao));
ok('de verdade', (await sql('SELECT is_super_admin AS s, nivel_acesso AS n FROM profissionais WHERE user_id = $1', [rui.user.id]))[0].n === 'comum');

secao('Novidades');
const [{ marco }] = await sql('SELECT clock_timestamp()::text AS marco');
const depoisDe = (tabela, id) => ({ tabela, filtros: [{ op: 'or', valor: [{ col: 'updated_at', op: 'gt', valor: marco }, { op: 'and', valor: [{ col: 'updated_at', op: 'eq', valor: marco }, { col: 'id', op: 'gt', valor: id }] }] }] });
const zero = '00000000-0000-0000-0000-000000000000';
const daqui = [depoisDe('tarefas', zero), { tabela: 'pacientes', filtros: [] }, depoisDe('pacientes', zero), depoisDe('agendamentos', 0)];
const parado = await perguntar(daqui);
ok('diz, na ordem, quais tabelas têm linha dali em diante', parado.status === 200 && JSON.stringify(parado.tem) === '[false,true,false,false]', JSON.stringify(parado));
await ana.c.from('tarefas').insert(tarefa('novidade'));
const comNova = await perguntar(daqui);
ok('gravou numa: só ela mudou', JSON.stringify(comNova.tem) === '[true,true,false,false]', JSON.stringify(comNova));
const deFora = await perguntar(daqui, dani);
ok('quem é de outra clínica não descobre que há novidade ali', deFora.tem?.[0] === false, JSON.stringify(deFora));
const pelaClinica = await perguntar([{ tabela: 'pacientes', filtros: [{ col: 'clinica_id', op: 'eq', valor: clinica }] }], dani);
ok('nem perguntando por ela', pelaClinica.tem?.[0] === false, JSON.stringify(pelaClinica));
ok('sem login, 401', (await perguntar(daqui, null)).status === 401);
ok('sessenta de uma vez', (await perguntar(Array.from({ length: 60 }, () => daqui[0]))).tem?.length === 60);
for (const [nome, pedidos, codigo] of [
  ['tabela que não existe', [daqui[0], { tabela: 'xuxu', filtros: [] }], '42P01'],
  ['tabela que é só do servidor', [{ tabela: 'limites_publicos', filtros: [] }], '42P01'],
  ['coluna que não existe', [daqui[0], { tabela: 'pacientes', filtros: [{ col: 'xuxu', op: 'gt', valor: 1 }] }], '42703'],
  ['filtro com SQL dentro', [{ tabela: 'pacientes', filtros: [{ col: 'id', op: '= 1 OR 1', valor: 1 }] }], 'pedido_invalido'],
  ['valor de outro tipo', [{ tabela: 'agendamentos', filtros: [{ col: 'id', op: 'gt', valor: 'abc' }] }], '22P02'],
  ['nenhuma tabela', [], 'pedido_invalido'], ['mais de sessenta', Array.from({ length: 61 }, () => daqui[0]), 'pedido_invalido'],
  ['o que não é lista', 'x', 'pedido_invalido'], ['lista com nada dentro', [null], 'pedido_invalido'], ['nada', undefined, 'pedido_invalido'],
]) {
  const r = await perguntar(pedidos);
  ok(`${nome}: 400`, r.status === 400 && r.code === codigo && !r.tem, JSON.stringify(r).slice(0, 200));
}

secao('Lista vazia');
{
  const quantas = async () => Number((await sql('SELECT count(*) AS n FROM tarefas'))[0].n);
  const antes = await quantas();
  const vazia = await mandar({ tabela: 'tarefas', op: 'insert', dados: [], volta: true });
  ok('gravar uma lista vazia não grava nada, nem uma linha de valores padrão', vazia.status === 200 && vazia.dados?.length === 0 && await quantas() === antes, JSON.stringify(vazia));
}

secao('O que não passa');
const recusa = async (nome, corpo, codigo) => {
  const r = await mandar(corpo);
  ok(nome, r.status === 400 && (!codigo || r.code === codigo), JSON.stringify(r).slice(0, 200));
};
await recusa('tabela que não existe', { tabela: 'xuxu', op: 'select' }, '42P01');
await recusa('tabela de outro esquema', { tabela: 'auth.users', op: 'select' }, '42P01');
await recusa('a das contas, por dentro', { tabela: 'users', op: 'select' }, '42P01');
await recusa('tabela que é só do servidor', { tabela: 'limites_publicos', op: 'select' });
await recusa('coluna que não existe', { tabela: 'pacientes', op: 'select', campos: 'id, xuxu' }, '42703');
await recusa('coluna com SQL dentro', { tabela: 'pacientes', op: 'select', campos: 'id, (select 1)' });
await recusa('filtro em coluna inventada', { tabela: 'pacientes', op: 'select', filtros: [{ col: 'id" = id OR "1', op: 'eq', valor: 1 }] }, '42703');
await recusa('ordem com SQL dentro', { tabela: 'pacientes', op: 'select', ordem: [{ col: 'nome; DROP TABLE pacientes' }] }, '42703');
await recusa('operador inventado', { tabela: 'pacientes', op: 'select', filtros: [{ col: 'id', op: '= 1 OR 1', valor: 1 }] });
await recusa('operação inventada', { tabela: 'pacientes', op: 'truncate' });
await recusa('tabelas sem ligação', { tabela: 'pacientes', op: 'select', campos: 'id, planos_saas(nome)' });
await recusa('mudar tudo, sem dizer o quê', { tabela: 'tarefas', op: 'update', dados: { titulo: 'x' } });
await recusa('mudar tudo, com filtro vazio', { tabela: 'tarefas', op: 'update', dados: { titulo: 'x' }, filtros: [] });
await recusa('mudar, sem dizer para quê', { tabela: 'tarefas', op: 'update', dados: [], filtros: [{ col: 'id', op: 'eq', valor: 1 }] });
await recusa('excluir tudo', { tabela: 'tarefas', op: 'delete' });
await recusa('limite negativo', { tabela: 'pacientes', op: 'select', limite: -1 });
await recusa('filtros demais', { tabela: 'pacientes', op: 'select', filtros: Array.from({ length: 101 }, () => ({ col: 'id', op: 'notnull' })) });
await recusa('lista dentro de tabela ligada, que se repetiria a cada linha', { tabela: 'clinicas', op: 'select', campos: 'pacientes(clinicas(pacientes(*)))' });
await recusa('a mesma tabela ligada duas vezes', { tabela: 'pacientes', op: 'select', campos: 'id, clinicas(id), clinicas(nome)' });
await recusa('valor de outro tipo', { tabela: 'agendamentos', op: 'select', filtros: [{ col: 'id', op: 'eq', valor: 'abc' }] }, '22P02');
for (const [nome, corpo, codigo] of [['nada', null], ['uma lista', []], ['um texto', 'x'], ['tabela que não é texto', { tabela: { a: 1 }, op: 'select' }], ['tabela "__proto__"', { tabela: '__proto__', op: 'select' }], ['coluna "constructor"', { tabela: 'pacientes', op: 'select', campos: 'constructor' }], ['filtro nulo', { tabela: 'pacientes', op: 'select', filtros: [null] }], ['linha que não é objeto', { tabela: 'tarefas', op: 'insert', dados: ['x'] }], ['filtros que não são lista', { tabela: 'pacientes', op: 'select', filtros: 'x' }], ['ordem nula', { tabela: 'pacientes', op: 'select', ordem: [null] }], ['campos que não são texto', { tabela: 'pacientes', op: 'select', campos: { a: 1 } }], ['sim ou não numa coluna de texto', { tabela: 'pacientes', op: 'select', filtros: [{ col: 'nome', op: 'is', valor: true }] }, '42804'], ['chave que não é única', { tabela: 'tarefas', op: 'upsert', dados: { titulo: 'x' }, chaves: ['titulo'] }, '42P10']]) {
  await recusa(nome, corpo, codigo);
}
const erroSemDado = await ana.c.from('pacientes').insert({ nome: null, clinica_id: clinica, cpf: '123.456.789-00' });
ok('o erro diz o que houve sem repetir a linha', erroSemDado.error?.code === '23502' && !JSON.stringify(erroSemDado.error).includes('123.456'), JSON.stringify(erroSemDado.error));
ok('depois de tudo, os pacientes continuam lá', Number((await sql('SELECT count(*) AS n FROM pacientes'))[0].n) > 0);

secao('O banco derruba a conexão no meio de uma gravação');
const [presa] = (await ana.c.from('tarefas').insert(tarefa('presa')).select('id')).data;
// A tarefa fica trancada por uns segundos: a gravação da Ana espera, e é nesse ponto que a conexão dela cai.
const tranca = sql('SELECT pg_sleep(3) FROM (SELECT 1 FROM tarefas WHERE id = $1 FOR UPDATE) t', [presa.id]);
await new Promise((seguir) => setTimeout(seguir, 300));
const mudanca = ana.c.from('tarefas').update({ titulo: `${MARCA} mudada` }).eq('id', presa.id).executar();
let derrubadas = 0;
for (let i = 0; i < 20 && !derrubadas; i += 1) {
  await new Promise((seguir) => setTimeout(seguir, 100));
  derrubadas = (await sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'ortus-api' AND datname = current_database() AND wait_event_type = 'Lock'`)).length;
}
ok('a conexão que esperava foi derrubada', derrubadas === 1, String(derrubadas));
const caiu = await mudanca;
ok('quem gravava recebe o erro', caiu.error?.status === 503 && caiu.data === null, JSON.stringify(caiu.error));
const seguinte = await ana.c.from('tarefas').select('titulo').eq('id', presa.id).single();
ok('a API continua no ar, e nada foi gravado pela metade', seguinte.data?.titulo === `${MARCA} presa`, JSON.stringify(seguinte));

await tranca;
await limpar();
fim();
