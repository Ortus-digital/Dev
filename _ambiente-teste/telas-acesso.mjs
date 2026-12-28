// Acesso nas telas: menu, "Todas as clínicas", quem não está em clínica nenhuma, conta desligada, o link do convite, a tela
// Equipe, o foco nas janelas, o seletor de unidade e as janelas no celular pequeno, e Meu perfil.
// Cada grupo cria a própria rede, com um começo de nome só dele, e apaga o que criou.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { entrar, sql } from './util.mjs';
import { aparece, ate, clicar, escolherUnidade, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const MODULOS = ['agenda', 'configuracoes', 'controle_protese', 'estoque', 'ficha_paciente', 'financeiro', 'inteligencia', 'loja', 'marketing', 'orcamentos', 'conversas'];
const um = async (consulta, params = []) => (await sql(consulta, params))[0];

/** Rede com matriz e filial. As pessoas entram com a senha das contas de exemplo. */
async function criarRede(prefixo) {
  const rede = await um('INSERT INTO redes (nome) VALUES ($1) RETURNING id', [`${prefixo} Rede`]);
  const unidade = async (nome, matriz) => Number((await um('INSERT INTO clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, $3) RETURNING id', [`${prefixo} ${nome}`, rede.id, matriz])).id);
  const norte = await unidade('Norte', true);
  const sul = await unidade('Sul', false);
  /** `modulos`: { idDaUnidade: ['agenda', …] }. Quem administra vai com listas vazias. */
  const criarPessoa = async (nome, { nivel = 'comum', cargo = 'Recepcionista', modulos = {} } = {}) => {
    const email = `${prefixo}.${nome}@x.test`.toLowerCase().replace(/\s+/g, '');
    await sql(
      `INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
       SELECT md5($1)::uuid, $1, encrypted_password, now(), '{}'::jsonb FROM auth.users WHERE email = 'ana.admin@maissorriso.test'`, [email]);
    const p = await um(
      `INSERT INTO profissionais (user_id, nome, cargo, nivel_acesso, email, precisa_trocar_senha) VALUES (md5($1)::uuid, $2, $3, $4, $1, false) RETURNING id`,
      [email, `${nome} ${prefixo}`, cargo, nivel]);
    for (const [clinica, ligados] of Object.entries(modulos)) {
      await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [p.id, Number(clinica)]);
      await sql('INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, $2, m, m = ANY ($3::text[]) FROM unnest($4::text[]) AS m', [p.id, Number(clinica), ligados, MODULOS]);
    }
    return { id: Number(p.id), email, nome: `${nome} ${prefixo}` };
  };
  return { rede: rede.id, norte, sul, nomeNorte: `${prefixo} Norte`, nomeSul: `${prefixo} Sul`, criarPessoa };
}
async function apagarRede(prefixo) {
  // A auditoria do que elas fizeram continua, sem apontar para um login que vai sumir.
  await sql('UPDATE audit_log SET user_id = NULL WHERE user_id IN (SELECT id FROM auth.users WHERE email LIKE $1)', [`${prefixo.toLowerCase()}.%@x.test`]);
  await sql('DELETE FROM convites_equipe WHERE convidado_email LIKE $1', [`${prefixo.toLowerCase()}.%@x.test`]);
  await sql('DELETE FROM profissionais WHERE email LIKE $1', [`${prefixo.toLowerCase()}.%@x.test`]);
  await sql('DELETE FROM auth.users WHERE email LIKE $1', [`${prefixo.toLowerCase()}.%@x.test`]);
  await sql('DELETE FROM clinicas WHERE rede_id IN (SELECT id FROM redes WHERE nome = $1)', [`${prefixo} Rede`]);
  await sql('DELETE FROM redes WHERE nome = $1', [`${prefixo} Rede`]);
}

const caminho = (p) => new URL(p.url()).pathname;
const chega = (p, alvo, tempo = 12000) => ate(async () => caminho(p) === alvo, { tempo }).then(Boolean);
const menu = (p) => p.evaluate(() => [...new Set([...document.querySelectorAll('aside a[href]')].map((a) => a.getAttribute('href')))]);
/** Espera o menu ter (e não ter) os itens: ele acompanha a resposta do banco. */
const menuFica = (p, { com = [], sem = [] }) => ate(async () => {
  const m = await menu(p);
  return com.every((h) => m.includes(h)) && sem.every((h) => !m.includes(h));
}).then(Boolean);
const NEGADA = 'Esta tela não está liberada para você nesta clínica';

/** A chave de um módulo no editor da Equipe, pela linha que tem o nome dele. */
const chaveDoModulo = (p, rotulo, tocar = false) => p.evaluate((r, clicarNela) => {
  const linha = [...document.querySelectorAll('[role=dialog] p')].find((x) => x.innerText.trim() === r)?.closest('.flex.items-center');
  const chave = linha?.querySelector('input[role=switch]');
  if (chave && clicarNela) chave.click();
  return chave ? chave.checked : null;
}, rotulo, tocar);

/** Quem está com o foco: o texto (ou o nome), se é campo de digitar e se está dentro da janela de cima. */
const foco = (p) => p.evaluate(() => {
  const a = document.activeElement;
  // A pergunta fica por cima de qualquer janela.
  const janela = [...document.querySelectorAll('[role=alertdialog]')].at(-1) || [...document.querySelectorAll('[role=dialog]')].at(-1);
  return {
    nome: (a.innerText || a.getAttribute('aria-label') || a.placeholder || '').replace(/\s+/g, ' ').trim(),
    digita: a.matches('input:not([type=checkbox]), textarea'),
    dentro: Boolean(janela?.contains(a)),
    papel: janela?.getAttribute('role') || null,
  };
});
const focoEm = (p, nome, opcoes) => ate(async () => (await foco(p)).nome === nome, { tempo: 4000, ...opcoes }).then(Boolean);
const teclas = async (p, ...quais) => { for (const tecla of quais) await p.keyboard.press(tecla); };
const janelas = (p) => p.evaluate(() => document.querySelectorAll('[role=dialog], [role=alertdialog]').length);
/** Põe o foco num botão da janela de cima (ou da tela), como quem chega nele com o Tab. */
const irAoBotao = (p, regra) => p.evaluate((r) => {
  const onde = [...document.querySelectorAll('[role=dialog]')].at(-1) || document;
  const alvo = [...onde.querySelectorAll('button')].find((b) => new RegExp(r).test(b.innerText.trim() || b.getAttribute('aria-label') || ''));
  alvo?.focus();
  return Boolean(alvo);
}, regra);

export const grupos = {
  async acesso_modulos(nav, ok) {
    const P = 'AcessoA';
    await apagarRede(P);
    const r = await criarRede(P);
    const nina = await r.criarPessoa('Nina', { modulos: { [r.norte]: ['agenda', 'ficha_paciente', 'financeiro', 'conversas'], [r.sul]: ['agenda'] } });
    const rita = await r.criarPessoa('Rita', { modulos: { [r.norte]: [] } });
    const janelas = [];
    try {
      const n = await pessoa(nav, nina.email); janelas.push(n);
      let p = n.pagina;
      await irPara(p, '/selecao');
      ok('com duas unidades, a escolha oferece "Todas as clínicas"', await aparece(p, 'Todas as clínicas'));
      await escolherUnidade(p, r.nomeNorte);
      ok('na matriz o menu tem o Financeiro', await menuFica(p, { com: ['/financeiro', '/pacientes', '/agenda'], sem: ['/ajustes/equipe', '/configuracoes', '/relatorios'] }), JSON.stringify(await menu(p)));
      await escolherUnidade(p, 'Todas as clínicas');
      ok('em "Todas" só o que pode nas duas', await menuFica(p, { com: ['/agenda', '/tarefas'], sem: ['/financeiro', '/pacientes', '/conversas'] }), JSON.stringify(await menu(p)));
      await irPara(p, '/financeiro');
      ok('e o endereço digitado volta ao Início', await chega(p, '/dashboard'), p.url());
      ok('dizendo que é por estar em "Todas"', await aparece(p, 'Em Todas as clínicas só abre'));
      await escolherUnidade(p, r.nomeSul);
      await irPara(p, '/pacientes');
      ok('na filial, sem Pacientes, diz quem libera', await aparece(p, NEGADA), p.url());
      // Quem administra liberou agora: o que o navegador lembrava é de antes.
      await sql(`UPDATE permissoes_modulos SET pode_acessar = true WHERE profissional_id = $1 AND clinica_id = $2 AND modulo = 'ficha_paciente'`, [nina.id, r.sul]);
      await irPara(p, '/pacientes');
      ok('liberado agora, abre na primeira vez', await chega(p, '/pacientes') && !(await texto(p)).includes(NEGADA), p.url());
      ok('nenhum erro de página', n.erros.length === 0, n.erros[0]);

      const t = await pessoa(nav, rita.email); janelas.push(t);
      p = t.pagina;
      ok('sem módulo nenhum, entra no Início', await chega(p, '/dashboard'), p.url());
      ok('e o menu só tem Início, Ajuda e perfil', await ate(async () => JSON.stringify((await menu(p)).sort()) === JSON.stringify(['/ajuda', '/dashboard', '/perfil'])).then(Boolean), JSON.stringify(await menu(p)));
      await irPara(p, '/agenda');
      ok('a Agenda não abre', await chega(p, '/dashboard') && await aparece(p, NEGADA), p.url());
      await irPara(p, '/selecao');
      await aparece(p, r.nomeNorte);
      ok('com uma unidade só, não há "Todas as clínicas"', !(await texto(p)).includes('Todas as clínicas'));
      ok('nenhum erro de página', t.erros.length === 0, t.erros[0]);
    } finally {
      for (const j of janelas) await j.fechar();
      await apagarRede(P);
    }
  },

  async acesso_sem_clinica(nav, ok) {
    const P = 'AcessoB';
    await apagarRede(P);
    const r = await criarRede(P);
    const lia = await r.criarPessoa('Lia');
    const davi = await r.criarPessoa('Davi', { modulos: { [r.norte]: ['agenda'] } });
    const janelas = [];
    try {
      const l = await pessoa(nav, lia.email); janelas.push(l);
      let p = l.pagina;
      await irPara(p, '/agenda');
      ok('quem não está em clínica nenhuma cai na escolha, que explica', await aparece(p, 'Sua conta ainda não está em nenhuma clínica.') && caminho(p) === '/selecao', p.url());
      await clicar(p, 'Ver convites');
      ok('e o caminho dos convites abre', await chega(p, '/perfil') && await aparece(p, 'Não há convites em aberto.'), p.url());
      ok('nenhum erro de página', l.erros.length === 0, l.erros[0]);

      const d = await pessoa(nav, davi.email); janelas.push(d);
      p = d.pagina;
      await sql('UPDATE profissionais SET ativo = false WHERE id = $1', [davi.id]);
      await irPara(p, '/agenda');
      ok('conta desligada vê a explicação, não listas vazias', await aparece(p, 'Seu acesso está desativado'), (await texto(p)).slice(0, 200));
      await clicar(p, 'Tentar de novo');
      ok('continua desligada: a tela diz', await aparece(p, 'O acesso continua desativado.'));
      await sql('UPDATE profissionais SET ativo = true WHERE id = $1', [davi.id]);
      await clicar(p, 'Tentar de novo');
      ok('religada, volta para onde estava', await menuFica(p, { com: ['/agenda'] }) && caminho(p) === '/agenda', p.url());
      ok('nenhum erro de página', d.erros.length === 0, d.erros[0]);
    } finally {
      for (const j of janelas) await j.fechar();
      await apagarRede(P);
    }
  },

  async convite(nav, ok) {
    const P = 'ConviteA';
    await apagarRede(P);
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const nina = await r.criarPessoa('Nina', { modulos: { [r.norte]: ['agenda'] } });
    const leo = await r.criarPessoa('Leo');
    const { data } = await (await entrar(vera.email)).c.post('/equipe/convites', { email: leo.email, clinicas: [r.sul], cargo: 'Dentista' });
    const id = data.id;
    // A chave vai só no e-mail, e outro grupo pode limpar a caixa de saída no meio: aqui ela é conhecida.
    await sql(`UPDATE convites_equipe SET aceite_hash = encode(sha256('chave-certa'), 'hex') WHERE id = $1`, [id]);
    const confirmado = async () => (await um('SELECT email_confirmado_em AS em FROM convites_equipe WHERE id = $1', [id])).em !== null;
    const janelas = [];
    try {
      const n = await pessoa(nav, nina.email); janelas.push(n);
      await irPara(n.pagina, `/convite?id=${id}&chave=chave-certa`);
      ok('outra conta não confirma o convite alheio, nem com o link certo', await aparece(n.pagina, 'Link de confirmação inválido') && !(await confirmado()), (await texto(n.pagina)).slice(-300));

      const l = await pessoa(nav, leo.email); janelas.push(l);
      const p = l.pagina;
      await irPara(p, `/convite?id=${id}`);
      ok('link cortado: a tela pede para abrir de novo', await aparece(p, 'O link do convite está incompleto.'), (await texto(p)).slice(-300));
      await irPara(p, `/convite?id=${id}&chave=chave-errada`);
      ok('chave errada não confirma', await aparece(p, 'Link de confirmação inválido') && !(await confirmado()), (await texto(p)).slice(-300));
      const cortar = (pedido) => (pedido.url().endsWith('/confirmar') ? pedido.abort() : pedido.continue());
      await p.setRequestInterception(true);
      p.on('request', cortar);
      await irPara(p, `/convite?id=${id}&chave=chave-certa`);
      ok('sem internet, a tela diz que é a conexão', await aparece(p, 'Sem conexão com a internet.') && !(await confirmado()), (await texto(p)).slice(-300));
      p.off('request', cortar);
      await p.setRequestInterception(false);
      await irPara(p, `/convite?id=${id}&chave=chave-certa`);
      ok('o link certo confirma, e a chave sai da barra de endereço', await aparece(p, 'E-mail confirmado') && await confirmado() && !p.url().includes('chave'), p.url());
      await clicar(p, 'Responder ao convite');
      await clicar(p, 'Aceitar', { tempo: 15000 });
      ok('aceito, a tela diz de que equipe a pessoa faz parte', await aparece(p, `Você agora também faz parte da equipe de ${r.nomeSul}.`), (await texto(p)).slice(-300));
      const vinculos = await sql('SELECT clinica_id FROM profissionais_clinicas WHERE profissional_id = $1', [leo.id]);
      ok('e entra só na unidade do convite', vinculos.length === 1 && Number(vinculos[0].clinica_id) === r.sul, JSON.stringify(vinculos));
      ok('nenhum erro de página', janelas.every((j) => j.erros.length === 0), janelas.flatMap((j) => j.erros)[0]);
    } finally {
      for (const j of janelas) await j.fechar();
      await apagarRede(P);
    }
  },

  async equipe(nav, ok) {
    const P = 'EquipeA';
    await apagarRede(P);
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const segunda = await r.criarPessoa('Duda', { nivel: 'admin', cargo: 'Dentista', modulos: { [r.norte]: [], [r.sul]: [] } });
    const nina = await r.criarPessoa('Nina', { modulos: { [r.norte]: ['agenda', 'orcamentos'], [r.sul]: ['agenda'] } });
    const pac = await um('INSERT INTO pacientes (nome, clinica_id) VALUES ($1, $2) RETURNING id', [`Paciente ${P}`, r.norte]);
    await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status) VALUES ($1, $2, $3, now() + interval '3 days', 30, 'Avaliação', 'agendado')`, [pac.id, r.norte, nina.id]);
    await sql(`INSERT INTO tarefas (clinica_id, titulo, status, responsavel_id) VALUES ($1, 'Tarefa ${P}', 'a_fazer', $2)`, [r.norte, nina.id]);
    const permissoes = async (prof, clinica) => (await sql('SELECT modulo FROM permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2 AND pode_acessar ORDER BY modulo', [prof, clinica])).map((x) => x.modulo);
    const janelas = [];
    const abrir = async (p, nome) => {
      await p.evaluate((n) => [...document.querySelectorAll('tbody tr')].find((tr) => tr.innerText.includes(n))?.querySelector('td:last-child button')?.click(), nome);
      if (!(await aparece(p, 'Perfis rápidos'))) throw new Error(`o editor de ${nome} não abriu`);
    };
    /** Escolhe a unidade no alto da janela do editor. */
    const naUnidade = async (p, nome) => {
      await p.evaluate(() => document.querySelector('[role=dialog] h2')?.parentElement?.querySelector('button')?.click());
      await p.evaluate((n) => [...document.querySelectorAll('body > div button')].reverse().find((b) => b.innerText.trim() === n)?.click(), nome);
      await ate(async () => p.evaluate((n) => document.querySelector('[role=dialog] h2')?.parentElement?.innerText.includes(n), nome));
    };
    try {
      const v = await pessoa(nav, vera.email); janelas.push(v);
      const n = await pessoa(nav, nina.email); janelas.push(n);
      const p = v.pagina;
      await escolherUnidade(p, r.nomeNorte);
      await escolherUnidade(n.pagina, r.nomeNorte);
      ok('a Nina começa com Orçamentos no menu', await menuFica(n.pagina, { com: ['/orcamentos'] }));
      await irPara(p, '/ajustes/equipe');
      ok('a Equipe lista as três pessoas', await aparece(p, nina.nome) && await aparece(p, segunda.nome));

      await abrir(p, nina.nome);
      ok('o editor mostra o que está ligado', (await chaveDoModulo(p, 'Orçamentos')) === true && (await chaveDoModulo(p, 'Financeiro')) === false);
      await chaveDoModulo(p, 'Orçamentos', true);
      // O cargo decide de quem é a agenda que a pessoa vê: quem cadastrou errado corrige aqui.
      await clicar(p, 'Recepcionista', { seletor: '[role=dialog] button[aria-haspopup=listbox]' });
      await clicar(p, 'Financeiro', { seletor: '[role=option]' });
      await naUnidade(p, r.nomeSul);
      await chaveDoModulo(p, 'Financeiro', true);
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      ok('salva', await aparece(p, 'Alterações salvas.'), (await texto(p)).slice(-300));
      ok('cada unidade ficou com o seu', JSON.stringify([await permissoes(nina.id, r.norte), await permissoes(nina.id, r.sul)]) === JSON.stringify([['agenda'], ['agenda', 'financeiro']]),
        JSON.stringify([await permissoes(nina.id, r.norte), await permissoes(nina.id, r.sul)]));
      ok('e o cargo novo foi gravado', (await um('SELECT cargo FROM profissionais WHERE id = $1', [nina.id])).cargo === 'Financeiro');
      await clicar(p, 'Fechar', { seletor: '[role=dialog] button' });
      await irPara(n.pagina, '/dashboard');
      ok('e o menu da Nina perde Orçamentos', await menuFica(n.pagina, { com: ['/agenda'], sem: ['/orcamentos'] }), JSON.stringify(await menu(n.pagina)));

      await abrir(p, segunda.nome);
      await clicar(p, 'Comum', { seletor: '[role=dialog] button' });
      ok('rebaixar sugere os módulos do cargo', await aparece(p, 'Sugestão pelo cargo'));
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      const comum = await ate(async () => (await um('SELECT 1 FROM profissionais WHERE id = $1 AND nivel_acesso = $2', [segunda.id, 'comum'])) !== undefined);
      const nasDuas = [await permissoes(segunda.id, r.norte), await permissoes(segunda.id, r.sul)];
      ok('rebaixar salva: ela vira comum com os módulos do cargo nas duas unidades', Boolean(comum) && nasDuas.every((m) => m.includes('agenda') && m.includes('controle_protese')), JSON.stringify([comum, nasDuas]));
      await ate(async () => p.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].find((b) => b.innerText.trim() === 'Salvar')?.disabled === true));
      await clicar(p, 'Fechar', { seletor: '[role=dialog] button' });

      await abrir(p, vera.nome);
      ok('não há como tirar o próprio acesso', !(await texto(p)).includes('Retirar acesso desta unidade'));
      await clicar(p, 'Comum', { seletor: '[role=dialog] button' });
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      await clicar(p, 'Mudar para Comum', { seletor: 'button' });
      ok('a última administradora não se rebaixa: a frase do banco aparece', await aparece(p, 'A matriz precisa de pelo menos um administrador'), (await texto(p)).slice(-400));
      await clicar(p, 'OK', { seletor: 'button' });
      ok('e o botão volta para Admin', await ate(async () => p.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].find((b) => b.innerText.trim() === 'Admin')?.getAttribute('aria-pressed') === 'true')).then(Boolean));
      await clicar(p, 'Fechar', { seletor: '[role=dialog] button' });

      await abrir(p, nina.nome);
      await clicar(p, 'Retirar acesso desta unidade', { seletor: '[role=dialog] button' });
      ok('antes de retirar, diz as consultas marcadas', await aparece(p, 'Há 1 consulta marcada com Nina'), (await texto(p)).slice(-500));
      ok('e as tarefas abertas', await aparece(p, '1 tarefa aberta fica com'));
      await clicar(p, 'Retirar acesso', { seletor: '[role=dialog] button' });
      ok('retirou, e diz onde ela ainda entra', await aparece(p, `${nina.nome} não entra mais em ${r.nomeNorte}.`) && await aparece(p, 'Ainda entra em 1 unidade da rede.'), (await texto(p)).slice(-400));
      await clicar(p, 'OK', { seletor: 'button' });
      const [tarefa] = await sql(`SELECT responsavel_id FROM tarefas WHERE titulo = 'Tarefa ${P}'`);
      const [consulta] = await sql('SELECT profissional_id FROM agendamentos WHERE paciente_id = $1', [pac.id]);
      ok('a tarefa ficou sem responsável e a consulta continua', tarefa.responsavel_id === null && Number(consulta.profissional_id) === nina.id, JSON.stringify([tarefa, consulta]));
      await sql('DELETE FROM profissionais_clinicas WHERE profissional_id = $1', [nina.id]);
      await irPara(n.pagina, '/agenda');
      ok('sem nenhuma unidade, a Nina vê o caminho dos convites', await aparece(n.pagina, 'Sua conta ainda não está em nenhuma clínica.'), n.pagina.url());

      await clicar(p, 'Adicionar', { seletor: 'button' });
      await p.waitForSelector('[role=dialog] input[type=email]');
      await p.type('[role=dialog] input[placeholder^="Ex.: Dra."]', nina.nome);
      await p.type('[role=dialog] input[type=email]', nina.email);
      await clicar(p, 'Cadastrar', { seletor: '[role=dialog] button' });
      ok('sem escolher o cargo, não cadastra', await aparece(p, 'Escolha o cargo da pessoa.'), (await texto(p)).slice(-400));
      await clicar(p, 'Escolha o cargo', { seletor: '[role=dialog] button[aria-haspopup=listbox]' });
      await clicar(p, 'Recepcionista', { seletor: '[role=option]' });
      await clicar(p, 'Cadastrar', { seletor: '[role=dialog] button' });
      ok('chamar de volta com o mesmo e-mail vira convite', await aparece(p, 'responde em Meu perfil', { tempo: 20000 }), (await texto(p)).slice(-400));
      await clicar(p, 'OK', { seletor: 'button' });
      await clicar(n.pagina, 'Ver convites');
      ok('e a Nina vê o convite no perfil dela', await aparece(n.pagina, 'Aceitar'), (await texto(n.pagina)).slice(0, 600));
      ok('nenhum erro de página', v.erros.length === 0 && n.erros.length === 0, v.erros[0] || n.erros[0]);
    } finally {
      for (const j of janelas) await j.fechar();
      await sql('DELETE FROM pacientes WHERE id = $1', [pac.id]);
      await apagarRede(P);
    }
  },

  async equipe_celular(nav, ok) {
    const P = 'EquipeB';
    await apagarRede(P);
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const nina = await r.criarPessoa('Nina', { modulos: { [r.norte]: ['agenda'] } });
    const v = await pessoa(nav, vera.email, { janela: CELULAR });
    const p = v.pagina;
    const cabe = () => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    try {
      await irPara(p, '/selecao');
      await aparece(p, r.nomeNorte);
      ok('/selecao cabe na largura do celular', (await cabe()) <= 1, `sobram ${await cabe()}px`);
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/ajustes/equipe');
      await aparece(p, nina.nome);
      ok('/ajustes/equipe cabe na largura do celular', (await cabe()) <= 1, `sobram ${await cabe()}px`);
      await clicar(p, nina.nome, { exato: false, seletor: 'li button' });
      await aparece(p, 'Perfis rápidos');
      const fora = await p.evaluate(() => [...document.querySelectorAll('[role=dialog] button, [role=dialog] input')].filter((el) => { const c = el.getBoundingClientRect(); return c.width && (c.right > window.innerWidth + 1 || c.left < -1); }).length);
      ok('o editor cabe, com Salvar e Retirar acesso à vista', fora === 0 && (await texto(p)).includes('Retirar acesso desta unidade'), `${fora} fora da tela`);
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },

  async janelas(nav, ok) {
    const P = 'JanelaA';
    await apagarRede(P);
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [] } });
    const pac = await um('INSERT INTO pacientes (nome, clinica_id) VALUES ($1, $2) RETURNING id', [`Paciente ${P}`, r.norte]);
    const avisar = () => sql(`INSERT INTO notificacoes (user_id, titulo, mensagem, tipo) VALUES (md5($1)::uuid, 'Aviso ${P}', 'Teste', 'sistema')`, [vera.email]);
    await avisar();
    const v = await pessoa(nav, vera.email);
    const p = v.pagina;
    const inteiras = [];
    p.on('request', (pedido) => {
      const { tabela, op, campos } = pedido.url().endsWith('/api/dados') ? JSON.parse(pedido.postData() || '{}') : {};
      if (tabela === 'profissionais' && op === 'select' && (!campos || /(^|,)\s*\*/.test(campos))) inteiras.push(pedido.postData());
    });
    try {
      await irPara(p, '/tarefas');
      await aparece(p, 'Nova tarefa');
      await irAoBotao(p, '^Nova tarefa$');
      await teclas(p, 'Enter');
      ok('a janela abre com o cursor no primeiro campo', await focoEm(p, 'Nome da tarefa'), JSON.stringify(await foco(p)));
      ok('e tem nome para o leitor de tela', await p.evaluate(() => document.getElementById(document.querySelector('[role=dialog]').getAttribute('aria-labelledby'))?.innerText) === 'Nova tarefa');
      await p.keyboard.type('Comprar luvas');
      await teclas(p, 'Tab');
      ok('o que se digita entra nela, e o Tab vai para o campo seguinte', (await foco(p)).nome === 'Detalhes da tarefa' && await p.evaluate(() => document.querySelector('[role=dialog] input').value) === 'Comprar luvas', JSON.stringify(await foco(p)));
      let saiu = null;
      for (let i = 0; i < 40 && !saiu; i += 1) { await teclas(p, 'Tab'); const f = await foco(p); if (!f.dentro) saiu = `${i + 1}º Tab: ${f.nome}`; }
      await p.keyboard.down('Shift');
      for (let i = 0; i < 20 && !saiu; i += 1) { await teclas(p, 'Tab'); const f = await foco(p); if (!f.dentro) saiu = `${i + 1}º Shift+Tab: ${f.nome}`; }
      await p.keyboard.up('Shift');
      ok('o Tab dá a volta dentro da janela, para a frente e para trás', saiu === null, saiu);

      await irAoBotao(p, '^Média$');
      await teclas(p, 'Enter');
      ok('a lista aberta pelo teclado começa na opção escolhida', await ate(async () => p.evaluate(() => document.activeElement.getAttribute('role') === 'option' && document.activeElement.innerText.trim() === 'Média')).then(Boolean), JSON.stringify(await foco(p)));
      await teclas(p, 'ArrowDown', 'Enter');
      const prioridade = await ate(async () => { const f = await foco(p); return f.dentro && ['Alta', 'Baixa'].includes(f.nome) ? f.nome : null; });
      ok('a seta escolhe outra, e o foco volta para o campo', Boolean(prioridade), JSON.stringify(await foco(p)));
      await irAoBotao(p, '^Nenhum paciente$');
      await teclas(p, 'Enter');
      ok('a lista de paciente abre no campo de busca', await focoEm(p, 'Nome, telefone ou CPF'), JSON.stringify(await foco(p)));
      await teclas(p, 'Escape');
      ok('Esc fecha só a lista', await focoEm(p, 'Nenhum paciente') && await janelas(p) === 1, JSON.stringify(await foco(p)));
      await irAoBotao(p, '^Abrir calendário$');
      await teclas(p, 'Enter');
      ok('o calendário aberto pelo teclado começa no dia de hoje', await ate(async () => p.evaluate(() => document.activeElement.getAttribute('aria-current') === 'date')).then(Boolean), JSON.stringify(await foco(p)));
      await teclas(p, 'Enter');
      ok('escolhido o dia, o foco volta para o botão do calendário', await focoEm(p, 'Abrir calendário') && await p.evaluate(() => /^\d{2}\/\d{2}\/\d{4}$/.test(document.querySelector('[role=dialog] input[placeholder="dd/mm/aaaa"]').value)), JSON.stringify(await foco(p)));

      await teclas(p, 'Escape');
      ok('Esc com algo preenchido pergunta, com o foco em continuar', await focoEm(p, 'Continuar preenchendo') && (await foco(p)).papel === 'alertdialog', JSON.stringify(await foco(p)));
      await teclas(p, 'Tab', 'Tab', 'Tab', 'Tab');
      ok('e o Tab não sai da pergunta', (await foco(p)).dentro, JSON.stringify(await foco(p)));
      await irAoBotao(p, '^Salvar$');
      await teclas(p, 'Tab');
      ok('nem quando o foco ficou na janela de trás', (await foco(p)).dentro, JSON.stringify(await foco(p)));
      await clicar(p, 'Continuar preenchendo');
      ok('continuar devolve o foco a quem estava com ele', await focoEm(p, 'Salvar') || (await foco(p)).dentro, JSON.stringify(await foco(p)));
      await teclas(p, 'Escape');
      await clicar(p, 'Fechar sem salvar');
      ok('fechada, o foco volta para o botão que abriu', await ate(async () => (await janelas(p)) === 0) !== null && await focoEm(p, 'Nova tarefa'), JSON.stringify(await foco(p)));

      // O aviso sai no mesmo instante em que a janela do orçamento abre por baixo: o Enter continua respondendo a ele.
      await irPara(p, '/orcamentos');
      await clicar(p, 'Novo orçamento', { exato: false, seletor: 'button' });
      await clicar(p, 'Buscar paciente', { exato: false, seletor: '[role=dialog] button' });
      await focoEm(p, 'Nome, telefone ou CPF');
      await p.keyboard.type(P);
      await clicar(p, `Paciente ${P}`, { exato: false, seletor: '[role=option]' });
      const escreverEm = async (rotulo, valor) => { await p.evaluate((r) => [...document.querySelectorAll('[role=dialog] input')].find((i) => i.getAttribute('aria-label') === r || i.placeholder === r)?.focus(), rotulo); await p.keyboard.type(valor); };
      await ate(async () => p.evaluate(() => Boolean(document.querySelector('[role=dialog] input[placeholder="Digite o procedimento"]'))));
      await escreverEm('Digite o procedimento', 'Moldagem');
      await escreverEm('Valor unitário', '100');
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      await aparece(p, 'Orçamento criado.');
      await ate(async () => (await janelas(p)) === 2, { tempo: 4000 });
      ok('aviso com outra janela abrindo por baixo: o foco fica no OK', await focoEm(p, 'OK') && (await foco(p)).papel === 'alertdialog', JSON.stringify(await foco(p)));
      await teclas(p, 'Enter');
      ok('e o Enter fecha só o aviso', await ate(async () => (await janelas(p)) === 1, { tempo: 4000 }).then(Boolean), JSON.stringify(await foco(p)));

      await irPara(p, '/mensagens');
      await aparece(p, `Aviso ${P}`);
      await irAoBotao(p, '^Mais opções$');
      await teclas(p, 'Enter');
      ok('o menu dos três pontos abre na primeira opção', await focoEm(p, 'Marcar como lida'), JSON.stringify(await foco(p)));
      await teclas(p, 'ArrowDown');
      // Enter segurado: a primeira batida escolhe Excluir; as repetidas não podem responder à pergunta.
      for (let i = 0; i < 6; i += 1) { await p.keyboard.down('Enter'); await new Promise((seguir) => setTimeout(seguir, 60)); }
      await p.keyboard.up('Enter');
      ok('segurar o Enter não confirma a exclusão', await focoEm(p, 'Apagar') && (await texto(p)).includes(`Aviso ${P}`), JSON.stringify(await foco(p)));
      await teclas(p, 'Escape');
      ok('desistir devolve o foco aos três pontos', await focoEm(p, 'Mais opções'), JSON.stringify(await foco(p)));
      await teclas(p, 'Enter', 'ArrowDown', 'Enter');
      await focoEm(p, 'Apagar');
      await teclas(p, 'Enter');
      ok('sem nenhum aviso, o painel diz que não há', await aparece(p, 'Nenhuma notificação'), (await texto(p)).slice(-300));
      ok('ninguém lê a linha inteira de profissionais', inteiras.length === 0, inteiras[0]);
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await sql('DELETE FROM orcamentos WHERE paciente_id = $1', [pac.id]);
      await sql('DELETE FROM pacientes WHERE id = $1', [pac.id]);
      await sql('DELETE FROM notificacoes WHERE user_id = md5($1)::uuid', [vera.email]);
      await apagarRede(P);
    }
  },

  async janelas_celular(nav, ok) {
    const P = 'JanelaB';
    await apagarRede(P);
    const r = await criarRede(P);
    // Rede e unidades com nome comprido, como nas clínicas de verdade: o que muda entre elas está no fim.
    await sql('UPDATE redes SET nome = $2 WHERE id = $1', [r.rede, `${P} Rede de Odontologia Integrada`]);
    const unidades = [`${P} Odontologia Unidade Norte`, `${P} Odontologia Unidade Sul`];
    await sql('UPDATE clinicas SET nome = $2 WHERE id = $1', [r.norte, unidades[0]]);
    await sql('UPDATE clinicas SET nome = $2 WHERE id = $1', [r.sul, unidades[1]]);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const v = await pessoa(nav, vera.email, { janela: CELULAR });
    const p = v.pagina;
    const noTopo = () => p.evaluate(() => {
      const b = [...document.querySelectorAll('header button[aria-haspopup=listbox]')].find((x) => x.getBoundingClientRect().width > 0);
      const nome = b?.querySelector('span');
      return nome ? { nome: nome.innerText.trim(), cortado: nome.scrollWidth > nome.clientWidth + 1 || nome.scrollHeight > nome.clientHeight + 1 } : null;
    });
    try {
      // Ajuste de uma versão antiga, esquecido no navegador: trocar de unidade não o grava em nenhuma delas.
      await p.evaluate(() => localStorage.setItem('ortus_preferencias', JSON.stringify({ nome_clinica: 'Outra clínica', cnpj: '00.000.000/0001-00' })));
      for (const unidade of unidades) {
        await escolherUnidade(p, unidade);
        await irPara(p, '/tarefas');
        const topo = await ate(async () => { const x = await noTopo(); return x?.nome === unidade ? x : null; });
        ok(`o topo do celular diz a unidade: ${unidade}`, Boolean(topo) && !topo.cortado, JSON.stringify(await noTopo()));
      }
      const gravadas = await sql("SELECT clinica_id, valor FROM configuracoes_clinica WHERE clinica_id = ANY($1) AND chave = 'preferencias'", [[r.norte, r.sul]]);
      ok('trocar de unidade não grava ajuste nenhum nela', gravadas.length === 0, JSON.stringify(gravadas));
      await p.tap('header button[aria-haspopup=listbox]');
      const lista = await ate(async () => p.evaluate(() => { const o = [...document.querySelectorAll('[role=listbox] [role=option]')].map((x) => x.innerText.split('\n')); return o.length >= 3 ? o : null; }));
      ok('na lista de troca a unidade vem primeiro e a rede embaixo', JSON.stringify(lista?.slice(1).map((l) => l[0]).sort()) === JSON.stringify(unidades) && lista.slice(1).every((l) => l[1]?.includes('Rede de Odontologia')), JSON.stringify(lista));
      await teclas(p, 'Escape');
      await clicar(p, 'Nova tarefa', { exato: false, seletor: 'button' });
      await p.waitForSelector('[role=dialog]');
      ok('no celular a janela abre sem chamar o teclado', await ate(async () => { const f = await foco(p); return f.dentro && !f.digita; }).then(Boolean), JSON.stringify(await foco(p)));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await sql('UPDATE redes SET nome = $2 WHERE id = $1', [r.rede, `${P} Rede`]);
      await apagarRede(P);
    }
  },

  async celular_pequeno(nav, ok) {
    const P = 'JanelaC';
    await apagarRede(P);
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const v = await pessoa(nav, vera.email, { janela: { ...CELULAR, width: 360, height: 640 } });
    const p = v.pagina;
    try {
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/pacientes');
      await clicar(p, 'Novo paciente', { seletor: 'button', exato: false });
      await aparece(p, 'Identificação');
      // Cada lista da janela, aberta onde a pessoa a alcança: nenhuma opção pode ficar fora da tela sem rolar.
      const quantas = await p.evaluate(() => { const l = [...document.querySelectorAll('[role=dialog] button[aria-haspopup=listbox]')].filter((b) => !b.disabled); l.forEach((b, i) => { b.dataset.prova = String(i); }); return l.length; });
      const fora = [];
      for (let i = 0; i < quantas; i += 1) {
        const campo = await p.$(`[data-prova="${i}"]`);
        await campo.evaluate((b) => b.scrollIntoView({ block: 'end' }));
        await campo.tap();
        const lista = await ate(async () => p.evaluate(() => {
          const l = [...document.querySelectorAll('[role=listbox]')].pop();
          if (!l) return null;
          l.scrollTop = l.scrollHeight;
          const ultima = [...l.querySelectorAll('[role=option]')].pop().getBoundingClientRect();
          return { topo: Math.round(l.getBoundingClientRect().top), fim: Math.round(ultima.bottom), tela: window.innerHeight };
        }), { tempo: 4000 });
        if (!lista || lista.topo < 0 || lista.fim > lista.tela) fora.push({ i, ...lista });
        await teclas(p, 'Escape');
      }
      ok(`as ${quantas} listas de Novo paciente cabem na tela, até a última opção`, quantas > 3 && fora.length === 0, JSON.stringify(fora));
      await irPara(p, '/financeiro');
      await clicar(p, 'Novo lançamento', { seletor: 'button', exato: false });
      const chave = await ate(async () => p.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].find((b) => b.innerText.trim() === 'Receita')?.getBoundingClientRect().height));
      ok('em Novo lançamento, Receita e Despesa têm altura de toque', chave >= 40, String(chave));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },

  // Voltar do aparelho e recarregar com uma janela escrita: perguntam antes, como o toque fora dela.
  async voltar_do_celular(nav, ok) {
    const P = 'JanelaV';
    await apagarRede(P);
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [] } });
    const v = await pessoa(nav, vera.email, { janela: CELULAR });
    const p = v.pagina;
    const voltar = async () => { await p.goBack({ timeout: 2500 }).catch(() => undefined); await new Promise((seguir) => setTimeout(seguir, 700)); };
    const novaTarefa = async () => { await clicar(p, 'Nova tarefa', { exato: false, seletor: 'button' }); await p.waitForSelector('[role=dialog] input[placeholder="Nome da tarefa"]'); };
    try {
      await irPara(p, '/dashboard');
      await aparece(p, 'Consultas do dia');
      // Vai pelo menu, como a pessoa: a volta é para a tela anterior do próprio Ortus.
      await clicar(p, 'Abrir menu', { seletor: 'button' });
      await clicar(p, 'Tarefas', { exato: false, seletor: '#menu-mobile a' });
      await chega(p, '/tarefas');
      await novaTarefa();
      await p.tap('[role=dialog] input[placeholder="Nome da tarefa"]');
      await p.keyboard.type('Comprar luvas');
      await voltar();
      ok('Voltar com a janela escrita pergunta, sem sair da tela', (await texto(p)).includes('Fechar sem salvar?') && caminho(p) === '/tarefas', `${p.url()} ${(await texto(p)).slice(-200)}`);
      await clicar(p, 'Continuar preenchendo', { seletor: 'button' });
      const escrito = await p.evaluate(() => document.querySelector('[role=dialog] input[placeholder="Nome da tarefa"]')?.value);
      ok('e continuar mantém o que foi escrito', escrito === 'Comprar luvas', String(escrito));
      await p.reload({ waitUntil: 'domcontentloaded' });
      ok('recarregar também pergunta', v.perguntas.length === 1, String(v.perguntas.length));
      await aparece(p, 'Nova tarefa');
      await novaTarefa();
      await voltar();
      ok('Voltar com a janela vazia só fecha a janela', (await janelas(p)) === 0 && caminho(p) === '/tarefas', `${p.url()} ${await janelas(p)}`);
      await novaTarefa();
      await p.tap('[role=dialog] button[aria-haspopup=listbox]');
      const comLista = await ate(async () => (await p.$('[role=listbox]')) !== null);
      await voltar();
      ok('com uma lista aberta na janela, o Voltar fecha só a lista', Boolean(comLista) && (await p.$('[role=listbox]')) === null && (await janelas(p)) === 1, `${await janelas(p)} ${(await texto(p)).slice(-200)}`);
      await clicar(p, 'Cancelar', { seletor: '[role=dialog] button' });
      await voltar();
      ok('e o Voltar seguinte, sem janela, vai para a tela anterior', await chega(p, '/dashboard'), p.url());
      await p.reload({ waitUntil: 'domcontentloaded' });
      ok('sem nada aberto, recarregar não pergunta', v.perguntas.length === 1, String(v.perguntas.length));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },

  async perfil(nav, ok) {
    const P = 'PerfilA';
    await apagarRede(P);
    const r = await criarRede(P);
    const lia = await r.criarPessoa('Lia', { modulos: { [r.norte]: ['agenda'] } });
    const grande = path.join(os.tmpdir(), `ortus-foto-grande-${process.pid}.png`);
    const l = await pessoa(nav, lia.email);
    const p = l.pagina;
    try {
      await irPara(p, '/perfil');
      const campo = await ate(async () => (await p.evaluateHandle((n) => [...document.querySelectorAll('form input')].find((i) => i.value === n) || null, lia.nome)).asElement());
      await campo.evaluate((el) => { el.focus(); el.select(); });
      await teclas(p, 'Backspace', 'Space', 'Space');
      await clicar(p, 'Salvar', { seletor: 'form button' });
      ok('nome só com espaços é recusado, dizendo o que falta', await aparece(p, 'Informe o seu nome.'), (await texto(p)).slice(-300));
      await clicar(p, 'OK', { seletor: 'button' });
      const [antes] = await sql('SELECT nome FROM profissionais WHERE id = $1', [lia.id]);
      ok('e o nome gravado continua', antes.nome === lia.nome, JSON.stringify(antes));

      fs.writeFileSync(grande, Buffer.alloc(9 * 1024 * 1024));
      const arquivo = await p.$('input[type=file]');
      await arquivo.uploadFile(grande);
      ok('foto grande demais: a frase diz o motivo, e não a internet', await aparece(p, 'A foto original passa de 8 MB.'), (await texto(p)).slice(-300));
      ok('nenhum erro de página', l.erros.length === 0, l.erros[0]);
    } finally {
      await l.fechar();
      fs.rmSync(grande, { force: true });
      await apagarRede(P);
    }
  },
};
