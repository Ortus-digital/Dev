// Equipe: quem cria funcionário, o limite por hora e o registro de quem criou; mudar o acesso de alguém e tirar a pessoa
// de uma unidade, com as tarefas e o login dela.
import { api, entrar, fim, limparEmails, ok, secao, sql } from './util.mjs';

const ROTA = '/api/admin/criar-usuario';
const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const caio = await entrar('caio.admin@bemestar.test');
const idDaClinica = async (nome) => Number((await sql('SELECT id FROM clinicas WHERE nome = $1', [nome]))[0].id);
const [RAIZ, FILIAL, VIZINHA] = [await idDaClinica('Mais Sorriso'), await idDaClinica('Mais Sorriso Centro'), await idDaClinica('Clínica Bem Estar')];
const idDaPessoa = async (email) => Number((await sql('SELECT id FROM profissionais WHERE email = $1', [email]))[0].id);
const [ANA, BIA, CAIO] = [await idDaPessoa(ana.email), await idDaPessoa(bia.email), await idDaPessoa(caio.email)];
const chave = `equipe:criar:${ANA}`;
const novo = (n, extra) => ({ nome: `Teste Acesso ${n}`, email: `teste.acesso${n}@x.test`, cargo: 'Recepcionista', clinicas: [RAIZ], ...extra });
const limpar = async () => {
  await sql(`DELETE FROM tarefas WHERE titulo = 'Teste Acesso'`);
  await sql(`DELETE FROM convites_equipe WHERE convidado_email LIKE 'teste.acesso%@x.test'`);
  await sql(`DELETE FROM profissionais WHERE nome LIKE 'Teste Acesso %'`);
  await sql(`DELETE FROM auth.users WHERE email LIKE 'teste.acesso%@x.test'`);
  await sql('DELETE FROM limites_publicos WHERE chave = $1', [chave]);
};
const criar = (quem, corpo) => api(quem, ROTA, { metodo: 'POST', corpo });
const contar = async (texto, params = []) => Number((await sql(texto, params))[0].n);
const TECNICO = /violates|constraint|duplicate key|relation|column|syntax/i;

/** Uma rota de /equipe sobre alguém, com o método de verdade. */
const daPessoa = async (quem, id, acao, { metodo = 'GET', corpo } = {}) => {
  const r = await api(quem, `/api/equipe/pessoas/${id}/${acao}`, { metodo, corpo });
  return { status: r.status, dados: r.dados };
};
const mudar = (quem, id, corpo) => daPessoa(quem, id, 'acesso', { metodo: 'PATCH', corpo });
const retirar = (quem, id, corpo) => daPessoa(quem, id, 'retirar', { metodo: 'POST', corpo });
const modulosDe = async (id, clinica) => (await sql('SELECT modulo FROM permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2 AND pode_acessar ORDER BY modulo', [id, clinica])).map((l) => l.modulo);
const linha = (clinica_id, modulo, pode_acessar) => ({ clinica_id, modulo, pode_acessar });

try {
  await limpar();
  secao('Quem pode criar');
  ok('sem login: 401', (await criar(null, novo(1))).status === 401);
  ok('membro comum: 403', (await criar(bia, novo(1))).status === 403);
  ok('em clínica que não administra: 403', (await criar(ana, novo(1, { clinicas: [VIZINHA] }))).status === 403);
  ok('sem unidade: 400', (await criar(ana, novo(1, { clinicas: [] }))).status === 400);

  secao('Criação');
  const criado = await criar(ana, novo(1));
  ok('administradora cria, com senha de 10 caracteres sem os que se confundem', criado.status === 200 && /^[A-HJ-NP-Za-hjkm-np-z2-9]{10}$/.test(criado.dados?.senha_temporaria || ''), JSON.stringify(criado.dados?.error));
  const id = criado.dados?.profissional_id;
  const modulos = (await sql('SELECT modulo FROM permissoes_modulos WHERE profissional_id = $1 AND pode_acessar ORDER BY modulo', [id])).map((l) => l.modulo);
  ok('com os módulos do cargo', JSON.stringify(modulos) === JSON.stringify(['agenda', 'conversas', 'ficha_paciente', 'orcamentos']), JSON.stringify(modulos));
  const [registro] = await sql(`SELECT profissional_nome, user_id, detalhes FROM audit_log WHERE acao = 'criou' AND entidade = 'profissional' AND entidade_id = $1`, [String(id)]);
  ok('a auditoria diz quem criou', registro?.profissional_nome === 'Ana Prado' && registro.user_id === ana.user.id, JSON.stringify(registro));
  const repetido = await criar(ana, novo(1));
  ok('o mesmo e-mail de novo: 409, com frase', repetido.status === 409 && !TECNICO.test(JSON.stringify(repetido.dados)), JSON.stringify(repetido.dados));

  secao('Limite por hora');
  await sql('INSERT INTO limites_publicos (chave) SELECT $1 FROM generate_series(1, 20)', [chave]);
  const cheio = await criar(ana, novo(2));
  ok('passou do limite: 429, com o que fazer', cheio.status === 429 && /uma hora/.test(cheio.dados?.error || ''), JSON.stringify(cheio.dados));
  ok('e nenhum login nasceu', (await sql(`SELECT 1 FROM auth.users WHERE email = 'teste.acesso2@x.test'`)).length === 0);
  await sql('DELETE FROM limites_publicos WHERE chave = $1', [chave]);

  secao('Tudo ou nada');
  // O plano só é conferido no vínculo, quando a conta e o perfil já foram gravados: os dois têm de sair junto.
  const [rede] = await sql('SELECT r.id, r.plano FROM redes r JOIN clinicas c ON c.rede_id = r.id WHERE c.id = $1', [RAIZ]);
  await sql(`UPDATE redes SET plano = 'basico' WHERE id = $1`, [rede.id]);
  const semVaga = await criar(ana, novo(3));
  await sql('UPDATE redes SET plano = $2 WHERE id = $1', [rede.id, rede.plano]);
  ok('equipe completa no plano: 409 com a frase do plano', semVaga.status === 409 && /^O plano Básico permite 1 profissional/.test(semVaga.dados?.error || ''), JSON.stringify(semVaga.dados));
  ok('e não sobra login nem perfil', await contar(`SELECT (SELECT count(*) FROM auth.users WHERE email = 'teste.acesso3@x.test') + (SELECT count(*) FROM profissionais WHERE nome = 'Teste Acesso 3') AS n`) === 0);
  const dois = await Promise.all([1, 2].map(() => criar(ana, novo(4))));
  ok('dois cliques ao mesmo tempo criam uma conta só', dois.map((r) => r.status).sort().join() === '200,409' && await contar(`SELECT count(*) AS n FROM profissionais WHERE nome = 'Teste Acesso 4'`) === 1, dois.map((r) => r.status).join());

  secao('Mudar o acesso de alguém');
  ok('sem login: 401', (await mudar(null, id, { cargo: 'Gestor' })).status === 401 && (await daPessoa(null, id, 'acesso')).status === 401);
  const ficha = await daPessoa(ana, id, 'acesso');
  ok('a tela lê o nível, o cargo e os módulos', ficha.dados?.ficha?.nivel_acesso === 'comum' && ficha.dados.ficha.cargo === 'Recepcionista' && ficha.dados.modulos?.length === 11, JSON.stringify(ficha.dados));
  const porEla = [await mudar(bia, BIA, { nivel_acesso: 'admin' }), await mudar(bia, id, { modulos: [linha(RAIZ, 'financeiro', true)] }), await mudar(bia, BIA, { modulos: [linha(RAIZ, 'financeiro', true)] })];
  ok('membro comum não muda o próprio acesso nem o dos outros: 403', porEla.every((r) => r.status === 403), porEla.map((r) => r.status).join());
  const deFora = [await mudar(caio, id, { nivel_acesso: 'admin' }), await mudar(caio, id, { modulos: [linha(RAIZ, 'financeiro', true)] }), await mudar(caio, id, { cargo: 'Gestor' })];
  ok('nem o administrador de outra clínica', deFora.every((r) => r.status === 403), deFora.map((r) => r.status).join());
  ok('e nada mudou', await contar(`SELECT count(*) AS n FROM permissoes_modulos WHERE profissional_id = ANY ($1) AND modulo = 'financeiro' AND pode_acessar`, [[BIA, id]]) === 0
    && await contar(`SELECT count(*) AS n FROM profissionais WHERE id = ANY ($1) AND nivel_acesso = 'comum' AND cargo = 'Recepcionista'`, [[BIA, id]]) === 2);
  const certo = await mudar(ana, id, { modulos: [linha(RAIZ, 'financeiro', true), linha(RAIZ, 'orcamentos', false)], cargo: 'Financeiro' });
  ok('quem administra grava os módulos e o cargo de uma vez', certo.status === 200 && (await modulosDe(id, RAIZ)).join() === 'agenda,conversas,ficha_paciente,financeiro'
    && await contar(`SELECT count(*) AS n FROM profissionais WHERE id = $1 AND cargo = 'Financeiro'`, [id]) === 1, JSON.stringify(certo.dados));
  ok('nível que não existe: 400', (await mudar(ana, id, { nivel_acesso: 'dono' })).status === 400);
  // Também é da casa em outra clínica: o nível vale nas duas, então a Ana sozinha não muda. E os módulos do mesmo pedido não ficam pela metade.
  await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [id, VIZINHA]);
  const junto = await mudar(ana, id, { modulos: [linha(RAIZ, 'marketing', true)], nivel_acesso: 'admin' });
  ok('se o nível é recusado, os módulos do mesmo pedido também não entram', junto.status === 403 && junto.dados?.message && !TECNICO.test(junto.dados.message) && !(await modulosDe(id, RAIZ)).includes('marketing'), JSON.stringify(junto.dados));
  await sql('DELETE FROM profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2', [id, VIZINHA]);
  await sql('UPDATE profissionais SET ativo = false WHERE id = $1', [id]);
  const religar = [await daPessoa(bia, id, 'reativar', { metodo: 'POST' }), await daPessoa(caio, id, 'reativar', { metodo: 'POST' }), await daPessoa(ana, id, 'reativar', { metodo: 'POST' })];
  ok('só quem administra a pessoa reativa o acesso dela', religar.map((r) => r.status).join() === '403,403,200' && await contar('SELECT count(*) AS n FROM profissionais WHERE id = $1 AND ativo', [id]) === 1, religar.map((r) => r.status).join());
  const redesDaAna = await api(ana, '/api/equipe/redes');
  const redesDaBia = await api(bia, '/api/equipe/redes');
  ok('a Ana administra a clínica principal da rede dela, e a Bia nenhuma', redesDaAna.dados?.length === 1 && redesDaBia.dados?.length === 0, JSON.stringify([redesDaAna.dados, redesDaBia.dados]));

  secao('Tirar alguém da equipe');
  const criada = await criar(ana, novo(5, { clinicas: [RAIZ, FILIAL] }));
  const sai = criada.dados?.profissional_id;
  const pessoa = await entrar('teste.acesso5@x.test', criada.dados?.senha_temporaria);
  await sql(`INSERT INTO tarefas (clinica_id, titulo, status, responsavel_id) VALUES ($1, 'Teste Acesso', 'a_fazer', $2), ($1, 'Teste Acesso', 'concluido', $2)`, [RAIZ, sai]);
  await sql(`INSERT INTO convites_equipe (rede_id, clinica_ids, convidado_email, convidante_profissional_id, convidante_nome) SELECT rede_id, ARRAY[id], 'teste.acesso6@x.test', $2, 'Teste' FROM clinicas WHERE id = $1`, [RAIZ, sai]);
  ok('a tela sabe do convite que ela fez para esta unidade', (await daPessoa(ana, sai, `convites?clinica=${RAIZ}`)).dados?.total === 1 && (await daPessoa(ana, sai, `convites?clinica=${FILIAL}`)).dados?.total === 0);
  const negadas = [await retirar(null, sai, { clinica: RAIZ }), await retirar(bia, sai, { clinica: RAIZ }), await retirar(caio, sai, { clinica: RAIZ }), await retirar(ana, ANA, { clinica: RAIZ }), await retirar(ana, sai, {})];
  ok('sem login, sem administrar, a si mesma ou sem dizer a unidade: ninguém tira', negadas[0].status === 401 && negadas.slice(1, 3).every((r) => r.status === 403) && negadas.slice(3).every((r) => r.status === 400 && r.dados?.message && !TECNICO.test(r.dados.message)), JSON.stringify(negadas.map((r) => [r.status, r.dados?.message])));
  const saiu = await retirar(ana, sai, { clinica: RAIZ, tarefas_para: BIA });
  ok('tirada de uma unidade, continua na outra', saiu.dados?.removido === true && saiu.dados.clinicas_restantes === 1 && await contar('SELECT count(*) AS n FROM profissionais_clinicas WHERE profissional_id = $1', [sai]) === 1, JSON.stringify(saiu.dados));
  ok('a tarefa aberta passa para quem ficou, e a concluída fica com ela', saiu.dados?.tarefas_com_ela === 0 && await contar(`SELECT count(*) AS n FROM tarefas WHERE titulo = 'Teste Acesso' AND ((status = 'a_fazer' AND responsavel_id = $1) OR (status = 'concluido' AND responsavel_id = $2))`, [BIA, sai]) === 2);
  ok('o convite que ela tinha feito deixa de valer', saiu.dados?.convites === 1 && await contar(`SELECT count(*) AS n FROM convites_equipe WHERE convidado_email = 'teste.acesso6@x.test' AND status = 'cancelado'`) === 1);
  ok('com outra unidade, o login dela segue', !(await pessoa.c.renovar()).error);

  const alheio = await retirar(caio, sai, { clinica: VIZINHA });
  ok('tirar quem nunca trabalhou na unidade não mexe em nada dela', alheio.dados?.removido === false && !(await pessoa.c.renovar()).error, JSON.stringify(alheio.dados));
  await sql(`INSERT INTO tarefas (clinica_id, titulo, status, responsavel_id) VALUES ($1, 'Teste Acesso', 'a_fazer', $2)`, [FILIAL, sai]);
  const saiuDeVez = await retirar(ana, sai, { clinica: FILIAL, tarefas_para: CAIO });
  ok('quem receberia a tarefa não trabalha lá: a pessoa sai do mesmo jeito, e a resposta diz que a tarefa ficou', saiuDeVez.dados?.removido === true && saiuDeVez.dados.clinicas_restantes === 0 && saiuDeVez.dados.tarefas_com_ela === null, JSON.stringify(saiuDeVez.dados));
  const oQueVe = [await pessoa.c.from('pacientes').select('id'), await pessoa.c.from('agendamentos').select('id'), await pessoa.c.from('clinicas').select('id')];
  ok('sem unidade nenhuma, o passe que ela ainda tem não mostra nada', oQueVe.every((r) => !r.error && r.data.length === 0), JSON.stringify(oQueVe.map((r) => r.error || r.data.length)));
  ok('e o login não se renova mais', Boolean((await pessoa.c.renovar()).error));
  ok('a sessão dela acabou', await contar('SELECT count(*) AS n FROM auth.sessoes WHERE user_id = $1', [pessoa.user.id]) === 0);
  ok('entrando de novo, ela ainda vê a própria conta, para responder um convite', Boolean((await entrar('teste.acesso5@x.test', criada.dados?.senha_temporaria)).token));
} finally {
  await limpar();
  await limparEmails();
}
fim();
