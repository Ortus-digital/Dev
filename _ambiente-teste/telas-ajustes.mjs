// Configurações, Equipe e Tratamentos nas telas: cargo e comissão, fechar com mudança em outra aba, convites de quem sai,
// o nome da unidade nos campos, avaliação pelo nome, taxas por bandeira, planilhas, ajustes levados de uma unidade para
// outra, logo e fuso da unidade, e quem abre unidade nova.
// Cada grupo cria a própria rede, com um começo de nome só dele, e apaga o que criou.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from './util.mjs';
import { aparece, ate, clicar, escolherUnidade, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const MODULOS = ['agenda', 'configuracoes', 'controle_protese', 'estoque', 'ficha_paciente', 'financeiro', 'inteligencia', 'loja', 'marketing', 'orcamentos', 'conversas'];
const um = async (consulta, params = []) => (await sql(consulta, params))[0];

/** Rede com matriz e filial. As pessoas entram com a senha das contas de exemplo. */
async function criarRede(prefixo) {
  await apagarRede(prefixo);
  const rede = await um('INSERT INTO redes (nome) VALUES ($1) RETURNING id', [`${prefixo} Rede`]);
  const unidade = async (nome, matriz) => Number((await um('INSERT INTO clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, $3) RETURNING id', [`${prefixo} ${nome}`, rede.id, matriz])).id);
  const norte = await unidade('Norte', true);
  const sul = await unidade('Sul', false);
  /** `modulos`: { idDaUnidade: ['agenda', …] }. Quem administra vai com listas vazias. */
  const criarPessoa = async (nome, { nivel = 'comum', cargo = 'Recepcionista', modulos = {} } = {}) => {
    const email = `${prefixo}.${nome}@x.test`.toLowerCase();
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
  const pessoas = `${prefixo.toLowerCase()}.%@x.test`;
  await sql('DELETE FROM convites_equipe WHERE convidado_email LIKE $1', [pessoas]);
  await sql('DELETE FROM pacientes WHERE clinica_id IN (SELECT c.id FROM clinicas c JOIN redes r ON r.id = c.rede_id WHERE r.nome = $1)', [`${prefixo} Rede`]);
  await sql('DELETE FROM profissionais WHERE email LIKE $1', [pessoas]);
  for (let volta = 1; ; volta += 1) {
    // A auditoria do que elas fizeram continua, sem apontar para um login que vai sumir. A da última ação pode chegar depois.
    await sql('UPDATE audit_log SET user_id = NULL WHERE user_id IN (SELECT id FROM auth.users WHERE email LIKE $1)', [pessoas]);
    try {
      await sql('DELETE FROM auth.users WHERE email LIKE $1', [pessoas]);
      break;
    } catch (e) {
      if (volta === 3) throw e;
    }
  }
  await sql('DELETE FROM clinicas WHERE rede_id IN (SELECT id FROM redes WHERE nome = $1)', [`${prefixo} Rede`]);
  await sql('DELETE FROM redes WHERE nome = $1', [`${prefixo} Rede`]);
}

/** O campo daquele rótulo na janela de cima (ou na tela, sem janela aberta). */
const campoDe = (p, rotulo) => ate(async () => (await p.evaluateHandle((r) => {
  const limpo = (t) => (t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  const visivel = (el) => { const c = el.getBoundingClientRect(); return c.width > 0 && c.height > 0; };
  const onde = [...document.querySelectorAll('[role=dialog]')].pop() || document;
  const direto = [...onde.querySelectorAll('input, textarea')].find((i) => visivel(i) && !i.disabled && i.getAttribute('aria-label') === r);
  if (direto) return direto;
  const titulo = [...onde.querySelectorAll('label > span, label')].find((s) => visivel(s) && limpo(s.innerText) === r);
  const dentro = (el) => el?.querySelector('input:not([disabled]):not([type=checkbox]), textarea') || null;
  return dentro(titulo) || dentro(titulo?.parentElement);
}, rotulo)).asElement());
async function escrever(p, rotulo, valor) {
  const campo = await campoDe(p, rotulo);
  if (!campo) throw new Error(`não achei o campo "${rotulo}": ${(await texto(p)).slice(-400)}`);
  await campo.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); });
  await p.keyboard.press('Backspace');
  await p.keyboard.type(valor, { delay: 5 });
}
const valorDe = async (p, rotulo) => (await campoDe(p, rotulo))?.evaluate((el) => el.value) ?? null;
/** Escolhe na lista suspensa daquele rótulo, na janela de cima. */
async function escolher(p, rotulo, opcao) {
  const lista = await ate(async () => (await p.evaluateHandle((r) => {
    const onde = [...document.querySelectorAll('[role=dialog]')].pop() || document;
    const titulo = [...onde.querySelectorAll('label > span')].find((s) => s.innerText.replace(/\*/g, '').trim() === r);
    const botao = titulo?.parentElement.querySelector('button');
    return botao && !botao.disabled ? botao : null;
  }, rotulo)).asElement());
  if (!lista) throw new Error(`não achei a lista "${rotulo}": ${(await texto(p)).slice(-400)}`);
  await lista.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.click(); });
  await clicar(p, opcao, { seletor: '[role=option]' });
}
const rotuloDaLista = (p, rotulo) => p.evaluate((r) => {
  const onde = [...document.querySelectorAll('[role=dialog]')].pop() || document;
  return [...onde.querySelectorAll('label > span')].find((s) => s.innerText.replace(/\*/g, '').trim() === r)?.parentElement.querySelector('button')?.innerText.trim() ?? null;
}, rotulo);
const janela = (p) => p.evaluate(() => [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].map((d) => d.innerText).join('\n').replace(/\s+/g, ' '));
const chave = (p, rotulo) => p.evaluate((r) => [...document.querySelectorAll('[role=dialog] input[role=switch]')].find((i) => i.closest('label')?.innerText.trim() === r)?.checked ?? null, rotulo);

/** Guarda o que a página manda baixar, sem baixar. */
const guardarDownloads = (p) => p.evaluateOnNewDocument(() => {
  window.__baixou = [];
  const criar = URL.createObjectURL.bind(URL);
  const conteudos = new Map();
  URL.createObjectURL = (coisa) => { const url = criar(coisa); if (coisa instanceof Blob) conteudos.set(url, coisa.arrayBuffer()); return url; };
  const clicarNele = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function click() {
    if (!this.download) return clicarNele.call(this);
    const nome = this.download;
    void conteudos.get(this.href)?.then((bytes) => window.__baixou.push({ nome, texto: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) }));
    return undefined;
  };
});
/** Faz o que baixa e devolve o arquivo. */
async function baixar(p, fazer) {
  await p.evaluate(() => { window.__baixou.length = 0; });
  await fazer();
  const arquivo = await ate(async () => p.evaluate(() => window.__baixou[0] || null), { tempo: 20000 });
  if (!arquivo) throw new Error(`nada foi baixado: ${(await texto(p)).slice(-300)}`);
  return arquivo;
}
const linhasDe = (csv) => csv.replace(/^\uFEFF/, '').split('\n').map((l) => l.slice(1, -1).split('";"'));

export const grupos = {
  async ajustes_equipe(nav, ok) {
    const P = 'AjusteE';
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const duda = await r.criarPessoa('Duda', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const nina = await r.criarPessoa('Nina', { cargo: 'Dentista', modulos: { [r.norte]: ['agenda', 'ficha_paciente'] } });
    const rui = await r.criarPessoa('Rui', { cargo: 'Dentista', modulos: { [r.norte]: ['agenda', 'ficha_paciente'] } });
    const pac = await um('INSERT INTO pacientes (nome, clinica_id) VALUES ($1, $2) RETURNING id', [`Paciente ${P}`, r.norte]);
    await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status)
      VALUES ($1, $2, $3, (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '10 hours') AT TIME ZONE 'America/Sao_Paulo', 30, 'Avaliação', 'agendado')`, [pac.id, r.norte, rui.id]);
    await sql(`INSERT INTO convites_equipe (rede_id, clinica_ids, convidado_email, convidante_profissional_id, convidante_nome, cargo) VALUES ($1, $2::bigint[], $3, $4, 'Duda', 'Auxiliar')`,
      [r.rede, `{${r.norte}}`, `${P.toLowerCase()}.leo@x.test`, duda.id]);
    const janelas = [];
    const abrir = async (p, nome) => {
      await p.evaluate((n) => [...document.querySelectorAll('tbody tr')].find((tr) => tr.innerText.includes(n))?.querySelector('td:last-child button')?.click(), nome);
      if (!(await aparece(p, 'Perfis rápidos'))) throw new Error(`o editor de ${nome} não abriu`);
    };
    try {
      const n = await pessoa(nav, nina.email); janelas.push(n);
      const veORui = () => aparece(n.pagina, `Paciente ${P}`, { tempo: 6000 });
      await irPara(n.pagina, '/agenda');
      await aparece(n.pagina, 'Agenda');
      ok('cargo Dentista: a consulta do colega não aparece na agenda dela', !(await veORui()));

      const v = await pessoa(nav, vera.email); janelas.push(v);
      const p = v.pagina;
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/ajustes/equipe');
      await aparece(p, nina.nome);

      await clicar(p, 'Adicionar', { seletor: 'button' });
      await escrever(p, 'Nome', 'Pessoa Nova');
      await escrever(p, 'E-mail', `${P.toLowerCase()}.nova@x.test`);
      ok('o cadastro começa sem cargo', (await rotuloDaLista(p, 'Cargo')) === 'Escolha o cargo', await rotuloDaLista(p, 'Cargo'));
      await clicar(p, 'Cadastrar', { seletor: '[role=dialog] button' });
      ok('e não cadastra ninguém sem ele', await aparece(p, 'Escolha o cargo da pessoa.'), await janela(p));
      await escolher(p, 'Cargo', 'Recepcionista');
      ok('escolhido, a tela diz que agenda a pessoa vê', await aparece(p, 'vê e marca na agenda de todos'));
      await clicar(p, 'Fechar', { seletor: '[role=dialog] button' });
      await clicar(p, 'Fechar sem salvar', { seletor: 'button', tempo: 3000 }).catch(() => undefined);

      await abrir(p, nina.nome);
      ok('a janela da pessoa mostra o cargo de agora', (await rotuloDaLista(p, 'Cargo')) === 'Dentista' && (await janela(p)).includes('só na própria agenda'), await janela(p));
      await escolher(p, 'Cargo', 'Recepcionista');
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      ok('mudar o cargo grava', await aparece(p, 'Alterações salvas.') && (await um('SELECT cargo FROM profissionais WHERE id = $1', [nina.id])).cargo === 'Recepcionista', (await texto(p)).slice(-300));
      const [permitidos] = await sql(`SELECT array_agg(modulo ORDER BY modulo)::text AS m FROM permissoes_modulos WHERE profissional_id = $1 AND pode_acessar`, [nina.id]);
      ok('e não mexe nos módulos dela', permitidos.m === '{agenda,ficha_paciente}', permitidos.m);
      await irPara(n.pagina, '/agenda');
      ok('com o cargo novo, a consulta do colega aparece', await veORui(), (await texto(n.pagina)).slice(0, 300));

      await clicar(p, 'Comissão', { seletor: '[role=dialog] button' });
      await escolher(p, 'Tipo', 'Valor Fixo (R$)');
      await escrever(p, 'Valor', '1.250,50');
      await clicar(p, 'Adicionar', { seletor: '[role=dialog] button' });
      const valor = async () => Number((await um('SELECT valor FROM comissoes_regras WHERE profissional_id = $1', [nina.id]))?.valor ?? 0);
      ok('"1.250,50" de comissão é mil duzentos e cinquenta e cinquenta', Boolean(await ate(async () => (await valor()) === 1250.5)), String(await valor()));
      ok('e a lista mostra assim', await aparece(p, 'R$ 1.250,50'));
      await clicar(p, 'Editar', { seletor: '[role=dialog] button' });
      ok('ao editar, o valor volta com vírgula', (await valorDe(p, 'Valor')) === '1250,5', await valorDe(p, 'Valor'));
      await escrever(p, 'Valor', '1.300');
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      ok('e "1.300" é mil e trezentos', Boolean(await ate(async () => (await valor()) === 1300)), String(await valor()));
      await clicar(p, 'Fechar', { seletor: '[role=dialog] button' });

      await abrir(p, duda.nome);
      await clicar(p, 'Retirar acesso desta unidade', { seletor: '[role=dialog] button' });
      ok('antes de retirar, diz que o convite que ela fez deixa de valer', await aparece(p, 'Um convite que Duda fez para esta unidade ainda não foi respondido'), await janela(p));
      await clicar(p, 'Retirar acesso', { seletor: '[role=dialog] button' });
      ok('e depois confirma', await aparece(p, 'Um convite que Duda tinha feito para esta unidade deixou de valer.'), await janela(p));
      const convite = await um('SELECT status FROM convites_equipe WHERE convidado_email = $1', [`${P.toLowerCase()}.leo@x.test`]);
      ok('o convite não vale mais', convite.status !== 'pendente', convite.status);
      ok('nenhum erro de página', janelas.every((j) => j.erros.length === 0), janelas.flatMap((j) => j.erros)[0]);
    } finally {
      for (const j of janelas) await j.fechar();
      await apagarRede(P);
    }
  },

  // Cargo trocado e por salvar, e a pessoa em outra aba: fechar levava a mudança embora calado.
  async ajustes_outra_aba(nav, ok) {
    const P = 'AjusteO';
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [] } });
    const nina = await r.criarPessoa('Nina', { cargo: 'Dentista', modulos: { [r.norte]: ['agenda'] } });
    const v = await pessoa(nav, vera.email);
    const p = v.pagina;
    const cargo = async () => (await um('SELECT cargo FROM profissionais WHERE id = $1', [nina.id])).cargo;
    const abrir = async () => {
      await p.evaluate((n) => [...document.querySelectorAll('tbody tr')].find((tr) => tr.innerText.includes(n))?.querySelector('td:last-child button')?.click(), nina.nome);
      await aparece(p, 'Perfis rápidos');
    };
    /** O Fechar do rodapé, e não o X. */
    const fecharEmbaixo = () => p.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].filter((b) => b.innerText.trim() === 'Fechar').pop().click());
    const fechou = () => ate(async () => p.evaluate(() => !document.querySelector('[role=dialog], [role=alertdialog]')), { tempo: 4000 }).then(Boolean);
    try {
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/ajustes/equipe');
      await aparece(p, nina.nome);
      await abrir();
      await escolher(p, 'Cargo', 'Recepcionista');
      await clicar(p, 'Comissão', { seletor: '[role=dialog] button' });
      await fecharEmbaixo();
      ok('fechar na Comissão com o cargo por salvar pergunta, dizendo onde', await aparece(p, 'O que mudou em Permissões ainda não foi salvo.'), await janela(p));
      await clicar(p, 'Voltar e salvar', { seletor: 'button' });
      ok('voltar mostra a aba, com o cargo escolhido', (await ate(async () => (await rotuloDaLista(p, 'Cargo')) === 'Recepcionista', { tempo: 4000 })) === true, await janela(p));
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      await aparece(p, 'Alterações salvas.');
      ok('e dali o cargo é gravado', (await cargo()) === 'Recepcionista', await cargo());

      await clicar(p, 'Comissão', { seletor: '[role=dialog] button' });
      await escrever(p, 'Valor', '30');
      await fecharEmbaixo();
      ok('regra escrita e não adicionada também pergunta', await aparece(p, 'O que mudou em Comissão ainda não foi salvo.'), await janela(p));
      await clicar(p, 'Voltar e salvar', { seletor: 'button' });
      await clicar(p, 'Limpar', { seletor: '[role=dialog] button' });
      await fecharEmbaixo();
      ok('sem nada por salvar, fecha direto', await fechou(), await janela(p));

      await abrir();
      await escolher(p, 'Cargo', 'Dentista');
      await clicar(p, 'Cancelar', { seletor: '[role=dialog] button' });
      ok('e o Cancelar larga o que está à vista sem perguntar', await fechou() && (await cargo()) === 'Recepcionista', await janela(p));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },

  // O que muda entre duas unidades costuma estar no fim do nome: com a rede na frente, as duas apareciam cortadas iguais.
  async ajustes_nome_da_unidade(nav, ok) {
    const P = 'AjusteN';
    const r = await criarRede(P);
    const nomes = [`${P} Odontologia Integrada Unidade Norte`, `${P} Odontologia Integrada Unidade Sul`];
    await sql('UPDATE clinicas SET nome = $2 WHERE id = $1', [r.norte, nomes[0]]);
    await sql('UPDATE clinicas SET nome = $2 WHERE id = $1', [r.sul, nomes[1]]);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const v = await pessoa(nav, vera.email);
    const p = v.pagina;
    /** O campo Clínica da janela de cima: o que ele diz e se o nome ficou cortado. */
    const campoClinica = () => p.evaluate(() => {
      const onde = [...document.querySelectorAll('[role=dialog]')].pop();
      const titulo = [...(onde?.querySelectorAll('span') || [])].find((s) => s.innerText.replace(/\*/g, '').trim() === 'Clínica');
      const nome = titulo?.parentElement.querySelector('button[aria-haspopup=listbox] span');
      return nome ? { nome: nome.innerText.trim(), cortado: nome.scrollWidth > nome.clientWidth + 1 || nome.scrollHeight > nome.clientHeight + 1 } : null;
    });
    /** As opções da lista aberta: nome, rede e se alguma coisa do nome ficou de fora. */
    const lista = () => ate(async () => p.evaluate(() => {
      const opcoes = [...document.querySelectorAll('[role=listbox] [role=option]')].filter((o) => o.getBoundingClientRect().height > 0);
      const caixa = opcoes[0]?.closest('[role=listbox]').getBoundingClientRect();
      return opcoes.length ? opcoes.map((o) => { const c = o.getBoundingClientRect(); const n = o.querySelector('span span') || o.querySelector('span'); return { linhas: o.innerText.split('\n'), inteira: n.scrollWidth <= n.clientWidth + 1 && c.bottom <= caixa.bottom + 1 && c.bottom <= window.innerHeight }; }) : null;
    }));
    const conferirLista = async (onde) => {
      const l = (await lista())?.filter((o) => o.linhas[0].startsWith(P));
      ok(`${onde}: a lista diz cada unidade inteira, com a rede embaixo`, JSON.stringify(l?.map((o) => o.linhas[0]).sort()) === JSON.stringify(nomes) && l.every((o) => o.inteira && o.linhas[1] === `${P} Rede`), JSON.stringify(l));
      await p.keyboard.press('Escape');
    };
    try {
      await escolherUnidade(p, nomes[1]);
      await irPara(p, '/agenda');
      await clicar(p, 'Novo agendamento', { seletor: 'button' });
      const agendamento = await ate(async () => { const c = await campoClinica(); return c?.nome === nomes[1] ? c : null; });
      ok('Novo agendamento: o campo Clínica mostra a unidade inteira', Boolean(agendamento) && !agendamento.cortado, JSON.stringify(await campoClinica()));
      await clicar(p, 'Novo', { seletor: '[role=dialog] button' });
      await aparece(p, 'Identificação');
      const cadastro = await ate(async () => { const c = await campoClinica(); return c?.nome === nomes[1] ? c : null; });
      ok('Novo paciente: idem', Boolean(cadastro) && !cadastro.cortado, JSON.stringify(await campoClinica()));
      await clicar(p, nomes[1], { seletor: '[role=dialog] button[aria-haspopup=listbox]' });
      await conferirLista('Novo paciente');

      // Com uma unidade no menu a consulta fica nela; em "Todas" é que se escolhe.
      await escolherUnidade(p, 'Todas as clínicas');
      await irPara(p, '/agenda');
      await clicar(p, 'Novo agendamento', { seletor: 'button' });
      await clicar(p, 'Selecione...', { seletor: '[role=dialog] button[aria-haspopup=listbox]' });
      await conferirLista('Novo agendamento');

      await irPara(p, '/ajustes/equipe');
      await aparece(p, vera.nome);
      await clicar(p, 'Adicionar', { seletor: 'button' });
      const unidades = await ate(async () => p.evaluate(() => { const l = [...document.querySelectorAll('[role=dialog] label')].filter((x) => x.querySelector('input[type=checkbox]')).map((x) => { const n = x.querySelector('span span'); return { nome: n.innerText.trim(), cortado: n.scrollWidth > n.clientWidth + 1 }; }); return l.length ? l : null; }));
      ok('Equipe, Unidades de acesso: idem', JSON.stringify(unidades?.map((u) => u.nome).sort()) === JSON.stringify(nomes) && unidades.every((u) => !u.cortado), JSON.stringify(unidades));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },

  async ajustes_tratamentos(nav, ok) {
    const P = 'AjusteT';
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [] } });
    await sql(`INSERT INTO especialidades (clinica_id, nome) SELECT $1, 'Clínica geral' WHERE NOT EXISTS (SELECT 1 FROM especialidades WHERE clinica_id = $1)`, [r.norte]);
    const v = await pessoa(nav, vera.email);
    const p = v.pagina;
    try {
      await irPara(p, '/ajustes/tratamentos');
      await clicar(p, 'Novo tratamento', { seletor: 'button', tempo: 20000 });
      ok('"Aceita faces" saiu da janela', !(await janela(p)).includes('Aceita faces'));
      await escrever(p, 'Nome', 'Avaliação de implante');
      ok('nome de avaliação liga a chave sozinha', (await chave(p, 'Consulta ou avaliação')) === true, String(await chave(p, 'Consulta ou avaliação')));
      await escrever(p, 'Nome', 'Limpeza');
      ok('trocado o nome, ela desliga', (await chave(p, 'Consulta ou avaliação')) === false);
      await p.evaluate(() => [...document.querySelectorAll('[role=dialog] input[role=switch]')].find((i) => i.closest('label')?.innerText.trim() === 'Consulta ou avaliação').click());
      await escrever(p, 'Nome', 'Primeira visita');
      ok('mexida à mão, o nome não manda mais', (await chave(p, 'Consulta ou avaliação')) === true);
      await escolher(p, 'Especialidade', 'Clínica geral').catch(() => undefined);
      await escrever(p, 'Valor', '1.250,50');
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      const salvo = await ate(async () => um('SELECT avaliacao, valor_sugerido::float AS valor FROM tratamentos_base WHERE clinica_id = $1 AND nome = $2', [r.norte, 'Primeira visita']));
      ok('grava como avaliação e com o valor certo', salvo?.avaliacao === true && salvo.valor === 1250.5, JSON.stringify(salvo));

      for (const tamanho of ['computador', 'celular']) {
        if (tamanho === 'celular') await p.setViewport(CELULAR);
        await irPara(p, '/ajustes/tratamentos');
        await clicar(p, 'Novo plano', { exato: false, seletor: 'button', tempo: 20000 });
        await aparece(p, 'Do Particular');
        const cortados = await p.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].filter((b) => ['Do Particular', 'Vazio', 'Escolher'].includes(b.innerText.trim())).map((b) => `${b.innerText.trim()}: ${b.scrollWidth}/${b.clientWidth}`));
        ok(`novo plano no ${tamanho}: as três escolhas cabem`, cortados.length === 3 && cortados.every((x) => { const [a, b] = x.split(': ')[1].split('/').map(Number); return a <= b; }), cortados.join(' | '));
      }
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },

  async ajustes_unidades(nav, ok) {
    const P = 'AjusteU';
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const filial = await r.criarPessoa('Caio', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.sul]: [] } });
    const PONTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await sql(`UPDATE clinicas SET logo_url = $2, cnpj = '11.222.333/0001-44', horario_inicio = '07:30', emitir_notas_em_nome = 'profissional' WHERE id = $1`, [r.norte, PONTO]);
    await sql(`UPDATE clinicas SET logo_url = '/logo-que-nao-existe.png' WHERE id = $1`, [r.sul]);
    const janelas = [];
    try {
      const v = await pessoa(nav, vera.email); janelas.push(v);
      const p = v.pagina;
      // O CEP é consultado fora do Ortus: quem responde aqui é a prova.
      await p.evaluateOnNewDocument(() => {
        const original = window.fetch;
        window.fetch = (entrada, opcoes) => (String(entrada?.url || entrada).includes('viacep.com.br')
          ? Promise.resolve(new Response(JSON.stringify({ logradouro: 'Av. Eduardo Ribeiro', bairro: 'Centro', localidade: 'Manaus', uf: 'AM' }), { status: 200, headers: { 'content-type': 'application/json' } }))
          : original.call(window, entrada, opcoes));
      });
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/configuracoes?aba=clinicas');
      await aparece(p, r.nomeSul);
      const logoNaLista = (unidade) => p.evaluate((nome) => [...document.querySelectorAll('span')].some((s) => s.getBoundingClientRect().width > 0 && s.innerText.trim() === nome && s.closest('.flex.min-w-0')?.querySelector('img')), unidade);
      ok('a logo salva aparece na lista de unidades', Boolean(await ate(() => logoNaLista(r.nomeNorte))));
      ok('logo que não carrega dá lugar ao ícone', Boolean(await ate(async () => !(await logoNaLista(r.nomeSul)))));
      ok('e o CNPJ também', await aparece(p, '11.222.333/0001-44'));
      ok('quem administra a clínica principal pode abrir outra', await aparece(p, 'Nova clínica'));

      await clicar(p, `Editar ${r.nomeNorte}`, { seletor: 'button' });
      await aparece(p, 'Editar clínica');
      await campoDe(p, 'Nome');
      ok('os campos sem uso saíram da janela', !/Notas fiscais|Início|Término/.test(await janela(p)), await janela(p));
      await escrever(p, 'CEP', '69010-001');
      await p.keyboard.press('Tab');
      ok('o CEP de Manaus preenche o fuso de Manaus', Boolean(await ate(async () => (await rotuloDaLista(p, 'Fuso horário'))?.startsWith('Manaus'))), await rotuloDaLista(p, 'Fuso horário'));
      await escrever(p, 'Número', '10');
      await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
      const salva = await ate(async () => { const c = await um('SELECT fuso_horario, uf, logo_url, horario_inicio::text AS inicio, emitir_notas_em_nome AS notas FROM clinicas WHERE id = $1', [r.norte]); return c.uf === 'AM' ? c : null; });
      ok('grava o fuso, e a logo continua', salva?.fuso_horario === 'America/Manaus' && salva.logo_url === PONTO, `${JSON.stringify(salva)} ${await janela(p)}`);
      ok('o que saiu da tela fica guardado como estava', salva?.inicio?.startsWith('07:30') && salva.notas === 'profissional', JSON.stringify(salva));

      await clicar(p, 'Nova clínica', { seletor: 'button' });
      await escrever(p, 'Nome', `${P} Leste`);
      await escrever(p, 'CNPJ', '123.456.789-01');
      ok('quem atende sem empresa escreve o CPF, e ele fica como está', (await valorDe(p, 'CNPJ')) === '123.456.789-01', await valorDe(p, 'CNPJ'));
      await escrever(p, 'CNPJ', '12345678000195');
      ok('CNPJ digitado corrido ganha a pontuação', (await valorDe(p, 'CNPJ')) === '12.345.678/0001-95', await valorDe(p, 'CNPJ'));
      await escrever(p, 'CEP', '69010-001');
      await ate(async () => (await rotuloDaLista(p, 'Fuso horário'))?.startsWith('Manaus'));
      await escrever(p, 'Número', '20');
      await clicar(p, 'Cadastrar', { exato: false, seletor: '[role=dialog] button' });
      const nova = await ate(() => um('SELECT c.rede_id, c.fuso_horario FROM clinicas c JOIN profissionais_clinicas pc ON pc.clinica_id = c.id WHERE c.nome = $1 AND pc.profissional_id = $2', [`${P} Leste`, vera.id]));
      ok('a unidade nova nasce na mesma rede, com o fuso do estado e com ela na equipe', nova?.rede_id === r.rede && nova.fuso_horario === 'America/Manaus', `${JSON.stringify(nova)} ${await janela(p)}`);
      ok('e entra na lista', await aparece(p, `${P} Leste`));

      const c = await pessoa(nav, filial.email); janelas.push(c);
      await irPara(c.pagina, '/configuracoes?aba=clinicas');
      await aparece(c.pagina, 'Unidades');
      await aparece(c.pagina, r.nomeSul);
      ok('quem administra só a filial não vê "Nova clínica"', !(await aparece(c.pagina, 'Nova clínica', { tempo: 4000 })), (await texto(c.pagina)).slice(0, 400));
      ok('nenhum erro de página', janelas.every((j) => j.erros.length === 0), janelas.flatMap((j) => j.erros)[0]);
    } finally {
      for (const j of janelas) await j.fechar();
      await apagarRede(P);
    }
  },

  async ajustes_levar(nav, ok) {
    const P = 'AjusteL';
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [], [r.sul]: [] } });
    const prefs = {
      [r.norte]: { nome_clinica: 'Sorriso Norte', slogan: 'Do Norte', cnpj: '11.111.111/0001-11', cabecalho_documentos: 'Rua do Norte, 1', rodape_documentos: 'Norte agradece', duracao_consulta_padrao: 45, cor_tema: 'rose', horario_abertura: '07:00' },
      [r.sul]: { nome_clinica: 'Sorriso Sul', slogan: 'Do Sul', cnpj: '22.222.222/0002-22', cabecalho_documentos: 'Rua do Sul, 2', rodape_documentos: 'Sul agradece', duracao_consulta_padrao: 30, cor_tema: 'blue', horario_abertura: '09:00' },
    };
    for (const [clinica, valor] of Object.entries(prefs)) await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'preferencias', $2::jsonb)`, [Number(clinica), JSON.stringify(valor)]);
    const guardado = async (clinica) => (await um(`SELECT valor FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'preferencias'`, [clinica])).valor;
    const arquivo = path.join(os.tmpdir(), `ortus-ajustes-${process.pid}.json`);
    const v = await pessoa(nav, vera.email);
    const p = v.pagina;
    await guardarDownloads(p);
    /** Página recém-aberta ainda lê os ajustes da unidade e pede para esperar: tenta de novo, como a pessoa faria. */
    const importar = async () => {
      const campo = await ate(async () => p.$('input[type=file][accept*=json]:not([disabled])'), { tempo: 20000 });
      await ate(async () => {
        await campo.uploadFile(arquivo);
        await ate(() => janela(p), { tempo: 4000 });
        if (!(await janela(p)).includes('Espere as configurações')) return true;
        await clicar(p, 'OK', { seletor: '[role=alertdialog] button' });
        return false;
      }, { tempo: 25000, passo: 500 });
    };
    try {
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/configuracoes?aba=geral');
      ok('a aba Geral abre com o que está guardado', await aparece(p, 'Preferências gerais') && Boolean(await ate(async () => p.evaluate(() => [...document.querySelectorAll('input')].some((i) => i.value === 'Do Norte')))));
      const geral = await texto(p);
      ok('sem cor do tema, abertura, fechamento e dias', !/Cor do tema|Abertura|Fechamento|Dias de atendimento/.test(geral), geral.slice(0, 500));
      await irPara(p, '/configuracoes?aba=backup');
      await aparece(p, 'Exportar configurações');
      await ate(async () => !(await texto(p)).includes('Carregando'));
      const saiu = await baixar(p, () => ate(async () => {
        await clicar(p, 'Exportar configurações', { seletor: 'button' });
        await ate(async () => (await janela(p)) || p.evaluate(() => window.__baixou.length > 0), { tempo: 4000 });
        if (!(await janela(p)).includes('Espere as configurações')) return true;
        await clicar(p, 'OK', { seletor: '[role=alertdialog] button' });
        return false;
      }, { tempo: 25000, passo: 500 }));
      fs.writeFileSync(arquivo, saiu.texto);

      await escolherUnidade(p, r.nomeSul);
      await irPara(p, '/configuracoes?aba=backup');
      await aparece(p, 'Importar configurações');
      await importar();
      ok('ao levar para outra unidade, a pergunta diz o que não muda', await aparece(p, 'O nome, o CNPJ, o cabeçalho e o rodapé dos documentos continuam os desta unidade.'), await janela(p));
      await clicar(p, 'Importar', { seletor: '[role=alertdialog] button, [role=dialog] button' });
      await aparece(p, 'Configurações importadas.');
      const sul = await ate(async () => { const x = await guardado(r.sul); return x.slogan === 'Do Norte' ? x : null; });
      ok('os ajustes chegam', sul?.duracao_consulta_padrao === 45, JSON.stringify(sul));
      ok('e a receita da filial continua com o nome, o CNPJ e o endereço dela',
        sul?.nome_clinica === 'Sorriso Sul' && sul.cnpj === '22.222.222/0002-22' && sul.cabecalho_documentos === 'Rua do Sul, 2' && sul.rodape_documentos === 'Sul agradece', JSON.stringify(sul));
      ok('o que saiu da tela continua guardado como estava', sul?.cor_tema === 'blue' && sul.horario_abertura === '09:00', JSON.stringify(sul));

      await sql(`UPDATE configuracoes_clinica SET valor = valor || '{"nome_clinica": "Errado", "slogan": "Errado"}'::jsonb WHERE clinica_id = $1 AND chave = 'preferencias'`, [r.norte]);
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/configuracoes?aba=backup');
      await aparece(p, 'Importar configurações');
      await importar();
      await aparece(p, 'Continuar?');
      ok('na mesma unidade, a pergunta não fala em manter o nome', !(await janela(p)).includes('continuam os desta unidade'), await janela(p));
      await clicar(p, 'Importar', { seletor: '[role=alertdialog] button, [role=dialog] button' });
      const norte = await ate(async () => { const x = await guardado(r.norte); return x.slogan === 'Do Norte' ? x : null; });
      ok('e o arquivo devolve tudo, com o nome', norte?.nome_clinica === 'Sorriso Norte' && norte.cor_tema === 'rose', JSON.stringify(norte));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      fs.rmSync(arquivo, { force: true });
      await apagarRede(P);
    }
  },

  async ajustes_planilhas(nav, ok) {
    const P = 'AjusteP';
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [] } });
    await sql(`INSERT INTO pacientes (nome, telefone, clinica_id, rua, numero, complemento, bairro, cidade, uf, cep) VALUES ('=Maria; "Bia"', '11999990000', $1, 'Rua das Flores', '100', 'ap 4', 'Centro', 'Campinas', 'SP', '13000-000')`, [r.norte]);
    await sql(`INSERT INTO pacientes (nome, clinica_id, endereco) VALUES ('Zeca Antigo', $1, 'Av. Brasil, 9')`, [r.norte]);
    await sql(`INSERT INTO planos (clinica_id, nome, tipo) SELECT $1, 'Particular', 'particular' WHERE NOT EXISTS (SELECT 1 FROM planos WHERE clinica_id = $1 AND tipo = 'particular')`, [r.norte]);
    for (let i = 1; i <= 5; i += 1) await sql(`INSERT INTO planos (clinica_id, nome, tipo) VALUES ($1, $2, 'convenio')`, [r.norte, `Convênio ${i}`]);
    await sql(`INSERT INTO tratamentos_base (clinica_id, nome, valor_sugerido, ativo) SELECT $1, 'Procedimento ' || lpad(g::text, 3, '0'), 1250.5, true FROM generate_series(1, 250) g`, [r.norte]);
    await sql(`INSERT INTO planos_tratamentos (clinica_id, plano_id, tratamento_id, valor, ativo)
      SELECT $1, p.id, t.id, 50, true FROM planos p CROSS JOIN tratamentos_base t WHERE p.clinica_id = $1 AND t.clinica_id = $1 AND p.tipo <> 'particular'
      ON CONFLICT (plano_id, tratamento_id) DO UPDATE SET valor = 50, ativo = true`, [r.norte]);
    const v = await pessoa(nav, vera.email);
    const p = v.pagina;
    await guardarDownloads(p);
    try {
      await escolherUnidade(p, r.nomeNorte);
      await irPara(p, '/configuracoes?aba=geral');
      await aparece(p, 'Tabela de tratamentos');
      const tabela = await baixar(p, () => clicar(p, 'Exportar', { seletor: 'button' }));
      const linhas = linhasDe(tabela.texto).slice(1);
      ok('a tabela sai inteira: 250 do Particular e 250 de cada um dos 5 convênios', linhas.length === 1500, String(linhas.length));
      ok('com o preço de todos os convênios', linhas.filter((l) => l[0].startsWith('Convênio') && l[3] === '50,00' && l[6] === 'sim').length === 1250, String(linhas.filter((l) => l[3] === '50,00').length));
      ok('em colunas que o Excel daqui abre, com vírgula no preço', tabela.texto.startsWith('\uFEFF"Plano";') && linhas[0][3] === '1250,50', tabela.texto.slice(0, 200));

      await irPara(p, '/configuracoes?aba=backup');
      await aparece(p, 'Exportar pacientes');
      const pacientes = await baixar(p, () => clicar(p, 'Exportar pacientes', { seletor: 'button' }));
      const deLa = linhasDe(pacientes.texto).filter((l) => l[8] === r.nomeNorte);
      ok('os pacientes saem com o endereço inteiro', deLa.some((l) => l[7] === 'Rua das Flores, 100, ap 4 - Centro - Campinas/SP - CEP 13000-000'), JSON.stringify(deLa));
      ok('o cadastro antigo sai com o endereço que tem', deLa.some((l) => l[0] === 'Zeca Antigo' && l[7] === 'Av. Brasil, 9'), JSON.stringify(deLa));
      ok('e nome que começa com = não vira fórmula', deLa.some((l) => l[0] === `'=Maria; ""Bia""`), JSON.stringify(deLa.map((l) => l[0])));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },

  async ajustes_taxas(nav, ok) {
    const P = 'AjusteX';
    const r = await criarRede(P);
    const vera = await r.criarPessoa('Vera', { nivel: 'admin', cargo: 'Gestor', modulos: { [r.norte]: [] } });
    const v = await pessoa(nav, vera.email);
    const p = v.pagina;
    const taxa = (nome) => valorDe(p, `Taxa de ${nome}, em %`);
    const guardadas = async () => (await um(`SELECT valor FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'taxas_maquininha'`, [r.norte]))?.valor;
    try {
      await irPara(p, '/configuracoes?aba=taxas');
      await aparece(p, 'Débito Elo', { tempo: 20000 });
      const debitos = [await taxa('Débito Elo'), await taxa('Débito Amex'), await taxa('Débito Hipercard')];
      ok('cada bandeira do débito mostra a própria taxa', JSON.stringify(debitos) === JSON.stringify(['1,8', '2,2', '2']), JSON.stringify(debitos));
      ok('a legenda diz que o prazo é só anotação', await aparece(p, 'só anotação. O caixa conta no dia do pagamento.'));
      await escrever(p, 'Taxa de Débito Amex, em %', '2,75');
      await p.keyboard.press('Tab');
      const depois = await ate(guardadas);
      const doDebito = (bandeira) => depois?.find((t) => t.tipo === 'debito' && t.bandeira === bandeira)?.taxa_percentual;
      ok('mudar uma não muda as outras', doDebito('Amex') === 2.75 && doDebito('Elo') === 1.8 && doDebito('Hipercard') === 2, JSON.stringify([doDebito('Elo'), doDebito('Amex'), doDebito('Hipercard')]));

      // Crédito com taxa diferente por bandeira (veio de outra unidade, por importação): uma linha para cada.
      const lista = depois.map((t) => (t.bandeira === 'Amex' && t.parcela === 1 ? { ...t, taxa_percentual: 9.9 } : t));
      await sql(`UPDATE configuracoes_clinica SET valor = $2::jsonb WHERE clinica_id = $1 AND chave = 'taxas_maquininha'`, [r.norte, JSON.stringify(lista)]);
      await irPara(p, '/configuracoes?aba=taxas');
      await aparece(p, 'À vista · Amex', { tempo: 20000 });
      ok('no crédito, taxas diferentes aparecem uma por linha', (await taxa('À vista · Amex')) === '9,9' && (await taxa('À vista · Elo')) === '2,5', JSON.stringify([await taxa('À vista · Elo'), await taxa('À vista · Amex')]));
      ok('nenhum erro de página', v.erros.length === 0, v.erros[0]);
    } finally {
      await v.fechar();
      await apagarRede(P);
    }
  },
};
