// Criação de funcionário pela Equipe: quem pode, o limite por hora e o registro de quem criou.
import { admin, api, entrar, fim, limparEmails, ok, secao, sql } from './util.mjs';

const ROTA = '/api/admin/criar-usuario';
const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const [clinA] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const [clinB] = await sql(`SELECT id FROM clinicas WHERE nome = 'Clínica Bem Estar'`);
const [profAna] = await sql(`SELECT id FROM profissionais WHERE email = $1`, [ana.email]);
const chave = `equipe:criar:${profAna.id}`;
const novo = (n) => ({ nome: `Teste Acesso ${n}`, email: `teste.acesso${n}@x.test`, cargo: 'Recepcionista', clinicas: [clinA.id] });
const limpar = async () => {
  await sql(`DELETE FROM profissionais WHERE nome LIKE 'Teste Acesso %'`);
  await sql(`DELETE FROM auth.users WHERE email LIKE 'teste.acesso%@x.test'`);
  await sql('DELETE FROM limites_publicos WHERE chave = $1', [chave]);
};
const criar = (quem, corpo) => api(quem, ROTA, { metodo: 'POST', corpo });
const TECNICO = /violates|constraint|duplicate key|relation|column|syntax/i;

try {
  await limpar();
  secao('Quem pode criar');
  ok('sem login: 401', (await criar(null, novo(1))).status === 401);
  ok('membro comum: 403', (await criar(bia, novo(1))).status === 403);
  ok('em clínica que não administra: 403', (await criar(ana, { ...novo(1), clinicas: [clinB.id] })).status === 403);
  ok('sem unidade: 400', (await criar(ana, { ...novo(1), clinicas: [] })).status === 400);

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
  for (let i = 0; i < 20; i += 1) await admin.rpc('limite_publico_consumir', { p_chave: chave, p_maximo: 20, p_janela_segundos: 3600 });
  const cheio = await criar(ana, novo(2));
  ok('passou do limite: 429, com o que fazer', cheio.status === 429 && /uma hora/.test(cheio.dados?.error || ''), JSON.stringify(cheio.dados));
  ok('e nenhum login nasceu', (await sql(`SELECT 1 FROM auth.users WHERE email = 'teste.acesso2@x.test'`)).length === 0);
} finally {
  await limpar();
  await limparEmails();
}
fim();
