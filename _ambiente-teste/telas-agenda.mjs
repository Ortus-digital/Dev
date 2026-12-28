// Agenda, popup de agendamento, Pacientes, Laboratório, Tarefas e Tratamentos num navegador de verdade. Cada grupo monta a
// própria rede (clínicas, pessoas e pacientes com um começo de nome só dele) e apaga no fim: não depende de mais ninguém.
import { sql } from './util.mjs';
import { esperar, aparece, ate, clicar, escolherUnidade, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const MODELO = 'ana.admin@maissorriso.test'; // de quem vem a senha das contas daqui
const FUSO = 'America/Sao_Paulo';
const um = async (consulta, params = []) => (await sql(consulta, params))[0];
/** O texto da tela com espaço comum: o R$ vem separado por um espaço que não quebra. */
const lido = async (p) => (await texto(p)).replace(/\u00a0/g, ' ');
const popup = (p) => p.evaluate(() => ([...document.querySelectorAll('[role=dialog]')].pop()?.innerText || '').replace(/\u00a0/g, ' '));
const semPopup = (p) => ate(async () => p.evaluate(() => !document.querySelector('[role=dialog]')), { tempo: 9000 });
/** AAAA-MM-DD daqui a alguns dias, no fuso da clínica. */
const diaDaqui = (dias) => new Date(Date.now() + dias * 86_400_000).toLocaleDateString('en-CA', { timeZone: FUSO });
const naTela = (dia) => dia.split('-').reverse().join('/');

async function apagarRede(nome) {
  const clinicas = (await sql('SELECT c.id FROM clinicas c JOIN redes r ON r.id = c.rede_id WHERE r.nome = $1', [nome])).map((c) => Number(c.id));
  const emails = `${nome.toLowerCase().replace(/ /g, '.')}.%@x.test`;
  if (clinicas.length > 0) {
    const ids = [`{${clinicas.join(',')}}`];
    for (const tabela of ['chamadas', 'chamadas_senhas', 'configuracoes_clinica', 'lembretes_agenda', 'paciente_debitos', 'agendamentos', 'paciente_tratamentos', 'orcamentos', 'kanban_cartoes', 'kanban_colunas', 'tarefas', 'pacientes', 'planos_tratamentos', 'planos', 'tratamentos_base', 'especialidades']) {
      await sql(`DELETE FROM ${tabela} WHERE clinica_id::text = ANY (SELECT unnest($1::bigint[])::text)`, ids);
    }
    await sql('DELETE FROM clinicas WHERE id = ANY ($1::bigint[])', ids);
  }
  await sql('DELETE FROM profissionais WHERE email LIKE $1', [emails]);
  // A auditoria do que elas fizeram continua, sem apontar para um login que vai sumir.
  await sql('UPDATE audit_log SET user_id = NULL WHERE user_id IN (SELECT id FROM auth.users WHERE email LIKE $1)', [emails]);
  await sql('DELETE FROM auth.users WHERE email LIKE $1', [emails]);
  await sql('DELETE FROM redes WHERE nome = $1', [nome]);
}

/** Vínculo com mais uma clínica, da mesma rede ou (com `convidado`) de outra. */
async function entrarNaClinica(profissional, clinica, modulos, convidado = false) {
  await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id, convidado) VALUES ($1, $2, $3)', [profissional, clinica, convidado]);
  for (const modulo of modulos) await sql('INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING', [profissional, clinica, modulo]);
}

/** Uma rede só do grupo, com uma clínica. `gente`: { apelido: { nome, cargo, admin, modulos } }. O nome vira e-mail: sem acento. */
async function montarRede(nome, gente) {
  await apagarRede(nome);
  const rede = await um('INSERT INTO redes (nome) VALUES ($1) RETURNING id', [nome]);
  const clinica = Number((await um('INSERT INTO clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, true) RETURNING id', [nome, rede.id])).id);
  const pessoas = {};
  for (const [apelido, g] of Object.entries(gente)) {
    const email = `${nome.toLowerCase().replace(/ /g, '.')}.${apelido}@x.test`;
    const conta = await um(`INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
      SELECT gen_random_uuid(), $1, encrypted_password, now(), jsonb_build_object('nome', $2::text) FROM auth.users WHERE email = $3 RETURNING id`, [email, g.nome, MODELO]);
    const prof = await um('INSERT INTO profissionais (user_id, nome, cargo, nivel_acesso, email, precisa_trocar_senha) VALUES ($1, $2, $3, $4, $5, false) RETURNING id', [conta.id, g.nome, g.cargo, g.admin ? 'admin' : 'comum', email]);
    await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [prof.id, clinica]);
    for (const modulo of g.modulos || []) await sql('INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING', [prof.id, clinica, modulo]);
    pessoas[apelido] = { id: Number(prof.id), email, nome: g.nome };
  }
  return {
    clinica, pessoas,
    /** Mais uma unidade da mesma rede, com as pessoas dadas e os módulos delas. */
    unidade: async (nomeDela, quem, modulos = ['agenda', 'ficha_paciente']) => {
      const id = Number((await um('INSERT INTO clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, false) RETURNING id', [nomeDela, rede.id])).id);
      for (const p of quem) await entrarNaClinica(p.id, id, modulos);
      return id;
    },
    paciente: async (quem, plano = null) => (await um(`INSERT INTO pacientes (nome, telefone, clinica_id, plano_id) VALUES ($1, '(11) 98888-7777', $2, $3) RETURNING id`, [quem, clinica, plano])).id,
    consulta: async (pacienteId, prof, dia, hora, resto = {}) => Number((await um(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status, valor, valor_final, valor_liquido, data_pagamento)
      VALUES ($1, $2, $3, ($4 || ' ' || $5 || ':00 ${FUSO}')::timestamptz, 30, $6, $7, $8::numeric, $8::numeric, $9::numeric, CASE WHEN $9::numeric IS NULL THEN NULL ELSE now() END) RETURNING id`,
    [pacienteId, clinica, prof, dia, hora, resto.procedimento || 'Limpeza', resto.status || 'agendado', resto.valor ?? 100, resto.recebido ?? null])).id),
    apagar: () => apagarRede(nome),
  };
}
const linha = (id) => um(`SELECT status, valor::float8 AS valor, valor_liquido::float8 AS valor_liquido, data_pagamento, profissional_id, procedimento, estornado_por_nome, to_char(data_hora AT TIME ZONE '${FUSO}', 'HH24:MI') AS hora FROM agendamentos WHERE id = $1`, [id]);

/** Escreve no campo do popup (ou da tela) com aquele rótulo, aria-label ou placeholder, trocando o que estava lá. */
async function escrever(p, rotulo, valor) {
  const campo = await ate(async () => (await p.evaluateHandle((r) => {
    const limpo = (t) => (t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const visivel = (el) => { const c = el.getBoundingClientRect(); return c.width > 0 && c.height > 0; };
    const onde = [...document.querySelectorAll('[role=dialog]')].pop() || document;
    const campos = [...onde.querySelectorAll('input, textarea')].filter((i) => visivel(i) && !i.disabled);
    const direto = campos.find((i) => i.getAttribute('aria-label') === r || i.placeholder === r || limpo(i.closest('label')?.querySelector('span')?.innerText) === r);
    if (direto) return direto;
    const titulo = [...onde.querySelectorAll('span, label')].find((s) => visivel(s) && limpo(s.innerText) === r);
    return titulo?.parentElement?.querySelector('input:not([disabled]), textarea') || null;
  }, rotulo)).asElement());
  if (!campo) throw new Error(`não achei o campo "${rotulo}": ${(await popup(p)).slice(0, 400)}`);
  await campo.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus(); el.select?.(); });
  await p.keyboard.press('Backspace');
  await p.keyboard.type(valor, { delay: 5 });
  await p.evaluate(() => document.activeElement?.blur());
}
/** Abre a lista do popup com aquele rótulo, digita (se houver busca) e escolhe pelo texto. */
async function escolher(p, rotulo, opcao, busca = '') {
  const lista = await ate(async () => (await p.evaluateHandle((r) => {
    const limpo = (t) => (t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const onde = [...document.querySelectorAll('[role=dialog]')].pop() || document;
    let n = [...onde.querySelectorAll('span, label')].find((s) => limpo(s.innerText) === r)?.parentElement;
    const botao = () => [...n.querySelectorAll('button')].find((b) => b.parentElement.classList.contains('relative'));
    for (let i = 0; n && !botao() && i < 3; i += 1) n = n.parentElement;
    // Desligado: ainda está chegando de quem é a agenda.
    return n && botao() && !botao().disabled ? botao() : null;
  }, rotulo)).asElement());
  if (!lista) throw new Error(`não achei a lista "${rotulo}": ${(await popup(p)).slice(0, 400)}`);
  await lista.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.click(); });
  if (busca) {
    await ate(async () => p.evaluate(() => document.activeElement?.tagName === 'INPUT'));
    await p.keyboard.type(busca, { delay: 5 });
  }
  // Só na lista aberta: o mesmo nome pode estar na agenda que ficou atrás do popup.
  const item = await ate(async () => (await p.evaluateHandle((t) => [...document.querySelectorAll('[role=listbox] button')]
    .filter((b) => b.getBoundingClientRect().width > 0 && b.innerText.replace(/\s+/g, ' ').includes(t)).pop() || null, opcao)).asElement());
  if (!item) throw new Error(`não achei "${opcao}" na lista "${rotulo}"`);
  await item.click();
}
/** Abre "Novo agendamento" já com data e hora, e espera as listas chegarem. */
async function novaConsulta(p, dia, hora) {
  await clicar(p, 'Novo agendamento', { seletor: 'button' });
  await aparece(p, 'Paciente, horário e procedimento.');
  await escrever(p, 'dd/mm/aaaa', naTela(dia));
  await escrever(p, 'Hora', hora.replace(':', ''));
}
const salvar = async (p) => {
  await ate(async () => p.evaluate(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.innerText.trim() === 'Salvar'); return b && !b.disabled; }));
  await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
};
const desligado = (p, rotulo) => p.evaluate((r) => [...document.querySelectorAll('[role=dialog] button')].find((b) => b.innerText.trim() === r)?.disabled ?? null, rotulo);
/** O que está escolhido na lista do popup com aquele rótulo. */
const escolhido = (p, rotulo) => p.evaluate((r) => {
  const limpo = (t) => (t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  const onde = [...document.querySelectorAll('[role=dialog]')].pop();
  let n = [...(onde?.querySelectorAll('span, label') || [])].find((s) => limpo(s.innerText) === r)?.parentElement;
  const botao = () => [...n.querySelectorAll('button')].find((b) => b.parentElement.classList.contains('relative'));
  for (let i = 0; n && !botao() && i < 3; i += 1) n = n.parentElement;
  return n && botao() ? limpo(botao().innerText) : null;
}, rotulo);
/** Clica no botão da menor caixa que tem o texto: a linha da lista, o cartão do quadro. */
async function clicarNaLinha(p, trecho, rotulo) {
  const alvo = await ate(async () => (await p.evaluateHandle((t, r) => {
    const limpo = (v) => (v || '').replace(/\s+/g, ' ').trim();
    const visivel = (el) => { const c = el.getBoundingClientRect(); return c.width > 0 && c.height > 0; };
    const caixas = [...document.querySelectorAll('li, div, article, section')].filter((c) => visivel(c) && c.innerText.includes(t));
    for (const caixa of caixas.sort((a, b) => a.innerText.length - b.innerText.length)) {
      const botao = [...caixa.querySelectorAll('button, a')].find((b) => visivel(b) && !b.disabled && (limpo(b.innerText) === r || b.getAttribute('aria-label') === r));
      if (botao) return botao;
    }
    return null;
  }, trecho, rotulo)).asElement(), { tempo: 9000 });
  if (!alvo) throw new Error(`não achei "${rotulo}" na linha de "${trecho}": ${(await lido(p)).slice(0, 700)}`);
  await alvo.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await alvo.click().catch(() => alvo.evaluate((el) => el.click()));
}
/**
 * Os pedidos desta página que batem com a regra caem (como sem internet), demoram, ou chegam e só a resposta se perde. Vale até ela recarregar.
 * A regra olha um `trecho` do endereço, a `tabela` que está sendo gravada, ou um texto do `corpo`.
 */
const naRede = (p, regra) => p.evaluate((r) => {
  window.__rede ??= { regras: [], original: window.fetch };
  window.__rede.regras.push(r);
  window.fetch = async (entrada, opcoes) => {
    const url = String(entrada?.url || entrada);
    const metodo = opcoes?.method || entrada?.method || 'GET';
    const corpo = typeof opcoes?.body === 'string' ? opcoes.body : '';
    const pedido = url.endsWith('/api/dados') && corpo ? JSON.parse(corpo) : {};
    const vale = window.__rede.regras.find((x) => (!x.trecho || url.includes(x.trecho)) && (!x.metodo || x.metodo === metodo)
      && (!x.tabela || (pedido.tabela === x.tabela && !['select', 'count'].includes(pedido.op))) && (!x.corpo || corpo.includes(x.corpo)));
    if (vale?.cair) throw new TypeError('Failed to fetch');
    if (vale?.perde) { await window.__rede.original.call(window, entrada, opcoes); throw new TypeError('Failed to fetch'); }
    if (vale?.demora) await new Promise((seguir) => setTimeout(seguir, vale.demora));
    return window.__rede.original.call(window, entrada, opcoes);
  };
}, regra);
const redeNormal = (p) => p.evaluate(() => { if (window.__rede) window.__rede.regras = []; });
/** Guarda o que a página mandou abrir em outra janela, sem abrir. */
const semJanelaNova = (p) => p.evaluate(() => { window.__abriu = null; window.open = (url) => { window.__abriu = String(url); return { opener: null, close() {} }; }; });
/** Leva a agenda até o dia, na visão pedida. */
async function verDia(p, dia, visao = 'Dia') {
  await irPara(p, '/agenda');
  // A tela pode ainda estar se montando no primeiro toque: só segue quando o título já é de um dia só.
  const umDiaSo = () => p.evaluate(() => /^\d+ de \S+ de \d{4}/.test(document.querySelector('h1')?.innerText || ''));
  await ate(async () => { if (await umDiaSo()) return true; await clicar(p, visao); return umDiaSo(); });
  const faltam = Math.round((new Date(`${dia}T12:00:00Z`) - new Date(`${diaDaqui(0)}T12:00:00Z`)) / 86_400_000);
  for (let i = 0; i < faltam; i += 1) await clicar(p, 'Próximo');
}
const cabeNaTela = (p) => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1);

export const grupos = {
  async agenda_marcar(nav, ok) {
    const rede = await montarRede('Telas Marcar', {
      rita: { nome: 'Rita Balcão', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] },
      davi: { nome: 'Davi Molar', cargo: 'Dentista', modulos: ['agenda', 'ficha_paciente'] },
      dora: { nome: 'Dora Canino', cargo: 'Dentista', modulos: ['agenda', 'ficha_paciente'] },
    });
    const { rita, davi, dora } = rede.pessoas;
    await rede.paciente('José Marcado');
    const dia = diaDaqui(2);
    const recepcao = await pessoa(nav, rita.email);
    const p = recepcao.pagina;
    await irPara(p, '/agenda');

    await novaConsulta(p, dia, '10:15');
    await escolher(p, 'Profissional', dora.nome);
    await escolher(p, 'Paciente', 'José Marcado', 'jose');
    await escrever(p, 'Procedimento', 'Revisão anual');
    await escrever(p, 'Valor (R$)', '1.250,50');
    ok('o total entende ponto e vírgula', await ate(async () => (await popup(p)).includes('R$ 1.250,50')), (await popup(p)).slice(0, 500));
    await p.keyboard.press('Escape');
    ok('ESC com o popup preenchido pergunta antes', await aparece(p, 'Fechar sem salvar?'));
    await clicar(p, 'Continuar preenchendo');
    await salvar(p);
    ok('recepção marca em clínica sem catálogo', await aparece(p, 'Agendamento salvo.'), (await popup(p)).slice(0, 500));
    const gravadas = () => sql('SELECT id, profissional_id, procedimento, valor::float8 AS valor, encaixe FROM agendamentos WHERE clinica_id = $1 ORDER BY id', [rede.clinica]);
    const [primeira] = await gravadas();
    ok('para o profissional que ela escolheu, com o valor certo', Number(primeira?.profissional_id) === dora.id && primeira?.procedimento === 'Revisão anual' && primeira?.valor === 1250.5, JSON.stringify(primeira));

    await semPopup(p);
    await novaConsulta(p, dia, '10:30');
    await escolher(p, 'Profissional', dora.nome);
    await escolher(p, 'Paciente', 'José Marcado', 'jose');
    await escrever(p, 'Procedimento', 'Limpeza');
    await salvar(p);
    ok('horário ocupado avisa', await aparece(p, 'Encaixar mesmo assim'));
    await clicar(p, 'Escolher outro horário');
    ok('desistir não grava e mantém o que foi escrito', (await gravadas()).length === 1 && (await popup(p)).includes('José Marcado'));
    await salvar(p);
    await clicar(p, 'Encaixar mesmo assim');
    ok('e deixa encaixar', Boolean(await ate(async () => (await gravadas()).filter((l) => l.encaixe).length === 1)), JSON.stringify(await gravadas()));

    const dentista = await pessoa(nav, davi.email);
    await irPara(dentista.pagina, '/agenda');
    await novaConsulta(dentista.pagina, dia, '14:00');
    ok('quem atende marca na própria agenda', Boolean(await ate(async () => (await popup(dentista.pagina)).includes(davi.nome))) && !(await popup(dentista.pagina)).includes('Qualquer um'), (await popup(dentista.pagina)).slice(0, 300));
    ok('nenhum erro de página', recepcao.erros.length + dentista.erros.length === 0, recepcao.erros[0] || dentista.erros[0]);
    await recepcao.fechar(); await dentista.fechar(); await rede.apagar();
  },

  async agenda_duas_pessoas(nav, ok) {
    const rede = await montarRede('Telas Duas', {
      rita: { nome: 'Rita Dupla', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] },
      davi: { nome: 'Davi Duplo', cargo: 'Dentista', modulos: ['agenda'] },
    });
    const { rita, davi } = rede.pessoas;
    const dia = diaDaqui(1);
    const alfa = await rede.consulta(await rede.paciente('Alfa Duplo'), davi.id, dia, '08:00');
    const beta = await rede.consulta(await rede.paciente('Beta Duplo'), davi.id, dia, '09:00', { status: 'concluido', recebido: 60 });
    const gama = await rede.consulta(await rede.paciente('Gama Duplo'), davi.id, dia, '10:00', { status: 'concluido', recebido: 100 });
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, agendamento_id, descricao, valor, status) SELECT paciente_id, clinica_id, id, 'Restante', 40, 'pendente' FROM agendamentos WHERE id = $1`, [beta]);
    const recepcao = await pessoa(nav, rita.email);
    const p = recepcao.pagina;
    await verDia(p, dia);

    await clicar(p, 'Alfa Duplo', { exato: false, seletor: 'button' });
    await aparece(p, 'Editar agendamento');
    await sql(`UPDATE agendamentos SET status = 'concluido', data_pagamento = now(), valor_bruto = 100, valor_liquido = 100 WHERE id = $1`, [alfa]);
    await escrever(p, 'Hora', '1130');
    await salvar(p);
    ok('recebida em outra tela: a edição é recusada', await aparece(p, 'Esta consulta mudou em outra tela.'), (await popup(p)).slice(0, 500));
    const depois = await linha(alfa);
    ok('e o recebimento continua lá', depois.status === 'concluido' && depois.valor_liquido === 100 && depois.data_pagamento && depois.hora === '08:00', JSON.stringify(depois));
    await clicar(p, 'OK');
    await clicar(p, 'Cancelar', { seletor: '[role=dialog] button' });
    if (await aparece(p, 'Fechar sem salvar?', { tempo: 800 })) await clicar(p, 'Fechar sem salvar');
    await semPopup(p);

    await clicar(p, 'Beta Duplo', { exato: false, seletor: 'button' });
    ok('consulta com valor em Débitos avisa', await ate(async () => /Débitos/.test(await popup(p))), (await popup(p)).slice(0, 600));
    ok('e não deixa reabrir nem excluir', (await desligado(p, 'Agendado')) === true && (await desligado(p, 'Excluir')) === true);
    await clicar(p, 'Cancelar', { seletor: '[role=dialog] button' });
    await semPopup(p);

    await clicar(p, 'Gama Duplo', { exato: false, seletor: 'button' });
    await ate(async () => (await desligado(p, 'Agendado')) === false);
    await clicar(p, 'Agendado', { seletor: '[role=dialog] button' });
    await salvar(p);
    ok('reabrir uma recebida avisa que sai do caixa', await aparece(p, 'tira o valor do caixa'));
    await clicar(p, 'Mudar');
    ok('desfaz o recebimento e guarda quem desfez', Boolean(await ate(async () => { const l = await linha(gama); return l.status === 'agendado' && !l.data_pagamento && l.estornado_por_nome === rita.nome; })), JSON.stringify(await linha(gama)));
    await semPopup(p);
    await clicar(p, 'Gama Duplo', { exato: false, seletor: 'button' });
    ok('e o popup mostra quem foi', await ate(async () => (await popup(p)).includes(`Recebimento desfeito por ${rita.nome}`)), (await popup(p)).slice(0, 700));
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar(); await rede.apagar();
  },

  async agenda_quem_ve(nav, ok) {
    const rede = await montarRede('Telas Ver', {
      rita: { nome: 'Rita Vista', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] },
      davi: { nome: 'Davi Visto', cargo: 'Dentista', modulos: ['agenda', 'ficha_paciente'] },
      dora: { nome: 'Dora Vista', cargo: 'Dentista', modulos: ['agenda'] },
    });
    const { rita, davi, dora } = rede.pessoas;
    const amanha = diaDaqui(1);
    await rede.consulta(await rede.paciente('Paciente Do Davi'), davi.id, amanha, '09:00');
    await rede.consulta(await rede.paciente('Paciente Da Dora'), dora.id, amanha, '09:00');
    const [recepcao, dentista] = [await pessoa(nav, rita.email), await pessoa(nav, davi.email)];
    await verDia(recepcao.pagina, amanha, 'Profissionais');
    ok('recepção vê a agenda e os lembretes de todos', await aparece(recepcao.pagina, 'Paciente Da Dora') && await aparece(recepcao.pagina, 'Paciente Do Davi') && await aparece(recepcao.pagina, '2 consulta(s) amanhã'), (await lido(recepcao.pagina)).slice(0, 700));
    await verDia(dentista.pagina, amanha, 'Profissionais');
    ok('dentista vê a própria', await aparece(dentista.pagina, 'Paciente Do Davi'));
    ok('e só ela, com os próprios lembretes', await aparece(dentista.pagina, '1 consulta(s) amanhã') && !(await lido(dentista.pagina)).includes('Paciente Da Dora') && !(await lido(dentista.pagina)).includes(dora.nome), (await lido(dentista.pagina)).slice(0, 700));
    ok('nenhum erro de página', recepcao.erros.length + dentista.erros.length === 0, recepcao.erros[0] || dentista.erros[0]);
    await recepcao.fechar(); await dentista.fechar(); await rede.apagar();
  },

  async agenda_mes(nav, ok) {
    const rede = await montarRede('Telas Mes', { ada: { nome: 'Ada Mensal', cargo: 'Dentista', admin: true } });
    const hoje = diaDaqui(0);
    const nomes = ['Um Mensal', 'Dois Mensal', 'Tres Mensal', 'Quatro Mensal'];
    for (const [i, nome] of nomes.entries()) await rede.consulta(await rede.paciente(nome), rede.pessoas.ada.id, hoje, `${String(8 + i).padStart(2, '0')}:00`);
    const eu = await pessoa(nav, rede.pessoas.ada.email, { janela: { width: 1366, height: 620 } });
    const p = eu.pagina;
    await irPara(p, '/agenda');
    await clicar(p, 'Mês');
    const rotulo = `Ver as 4 consultas do dia ${Number(hoje.slice(8))}`;
    ok('janela baixa: o dia cheio diz que tem mais consultas', Boolean(await ate(async () => p.evaluate((r) => {
      const botao = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === r);
      const [b, celula] = [botao?.getBoundingClientRect(), botao?.parentElement.parentElement.getBoundingClientRect()];
      return b && b.height > 0 && b.bottom <= celula.bottom + 1;
    }, rotulo))), (await lido(p)).slice(0, 600));
    await clicar(p, rotulo);
    ok('e o toque abre o dia com todas', (await Promise.all(nomes.map((nome) => aparece(p, nome)))).every(Boolean), (await lido(p)).slice(0, 600));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar(); await rede.apagar();
  },

  async agenda_pacientes(nav, ok) {
    const rede = await montarRede('Telas Lista', { rita: { nome: 'Rita Lista', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] } });
    await sql(`INSERT INTO pacientes (nome, telefone, clinica_id) SELECT 'Paciente ' || lpad(n::text, 4, '0'), '(11) 90000-' || lpad(n::text, 4, '0'), $1 FROM generate_series(1, 1100) n`, [rede.clinica]);
    await rede.paciente('Zuleica Conceição');
    const recepcao = await pessoa(nav, rede.pessoas.rita.email);
    const p = recepcao.pagina;
    await irPara(p, '/pacientes');
    ok('mais de mil pacientes: o total é o de verdade', await aparece(p, '1.101 pacientes'), (await lido(p)).slice(0, 300));
    await escrever(p, 'Buscar paciente', 'zuleica conceicao');
    ok('acha quem está depois do milésimo, sem acento', await aparece(p, 'Zuleica Conceição') && await aparece(p, '1 paciente'), (await lido(p)).slice(0, 500));
    ok('e esconde os outros', Boolean(await ate(async () => !(await lido(p)).includes('Paciente 0001'))));
    await clicar(p, 'Agendar consulta');
    ok('agendar pela lista abre com o paciente', Boolean(await ate(async () => /Novo agendamento[\s\S]*Zuleica Conceição/.test(await popup(p)))), (await popup(p)).slice(0, 400));
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar(); await rede.apagar();
  },

  async agenda_tarefas(nav, ok) {
    const rede = await montarRede('Telas Tarefa', { rita: { nome: 'Rita Tarefa', cargo: 'Recepcionista', modulos: ['agenda'] } });
    const { rita } = rede.pessoas;
    const { id } = await um(`INSERT INTO tarefas (clinica_id, titulo, prioridade, status, responsavel_id) VALUES ($1, 'Pedir material', 'media', 'a_fazer', $2) RETURNING id`, [rede.clinica, rita.id]);
    const tarefa = () => um('SELECT titulo, status, prioridade FROM tarefas WHERE id = $1', [id]);
    const recepcao = await pessoa(nav, rita.email);
    const p = recepcao.pagina;
    await irPara(p, '/tarefas');
    await aparece(p, 'Pedir material');
    await sql(`UPDATE tarefas SET status = 'concluido' WHERE id = $1`, [id]);
    await clicar(p, 'Avançar status');
    ok('concluída em outra tela: avançar não reabre', await aparece(p, 'mudou ou foi excluída em outra tela') && (await tarefa()).status === 'concluido', JSON.stringify(await tarefa()));
    await clicar(p, 'OK').catch(() => undefined);

    await clicar(p, 'Editar tarefa');
    await escrever(p, 'Título', 'Pedir luvas');
    await sql(`UPDATE tarefas SET status = 'em_andamento', prioridade = 'alta' WHERE id = $1`, [id]);
    await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
    ok('duas pessoas na mesma tarefa: as duas mudanças ficam', Boolean(await ate(async () => { const t = await tarefa(); return t.titulo === 'Pedir luvas' && t.status === 'em_andamento' && t.prioridade === 'alta'; })), JSON.stringify(await tarefa()));
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar(); await rede.apagar();
  },

  async agenda_laboratorio(nav, ok) {
    const rede = await montarRede('Telas Lab', { lia: { nome: 'Lia Laboratório', cargo: 'Protética', modulos: ['controle_protese', 'ficha_paciente'] } });
    const paciente = await rede.paciente('Ivo Coroa');
    const quem = await pessoa(nav, rede.pessoas.lia.email);
    const p = quem.pagina;
    await irPara(p, '/proteses');
    ok('clínica nova ganha as etapas', await aparece(p, 'Solicitado') && await aparece(p, 'Finalizado / Entregue'), (await lido(p)).slice(0, 400));
    const etapas = await ate(async () => { const l = await sql('SELECT id, titulo FROM kanban_colunas WHERE clinica_id = $1 ORDER BY ordem, id', [String(rede.clinica)]); return l.length > 2 ? l : null; });
    const { id } = await um(`INSERT INTO kanban_cartoes (coluna_id, clinica_id, paciente_id, paciente_nome, categoria, tipo_protese, posicao, status) VALUES ($1, $2, $3, 'Ivo Coroa', 'Fixa', 'Coroa', 'Superior', 'espera') RETURNING id`, [etapas[0].id, String(rede.clinica), paciente]);
    await irPara(p, '/proteses');
    await aparece(p, 'Ivo Coroa');
    await sql('UPDATE kanban_cartoes SET coluna_id = $2 WHERE id = $1', [id, etapas[2].id]);
    await clicar(p, 'Avançar etapa');
    ok('outra pessoa já tinha levado adiante: não volta para trás', await aparece(p, 'ele mudou de etapa em outra tela') && String((await um('SELECT coluna_id FROM kanban_cartoes WHERE id = $1', [id])).coluna_id) === String(etapas[2].id));
    ok('nenhum erro de página', quem.erros.length === 0, quem.erros[0]);
    await quem.fechar(); await rede.apagar();
  },

  async agenda_tratamentos(nav, ok) {
    const rede = await montarRede('Telas Tabela', { ada: { nome: 'Ada Tabela', cargo: 'Gestora', admin: true } });
    const particular = (await um(`SELECT id FROM planos WHERE clinica_id = $1 AND tipo = 'particular'`, [rede.clinica]))?.id
      ?? (await um(`INSERT INTO planos (clinica_id, nome, tipo, ativo) VALUES ($1, 'Particular', 'particular', true) RETURNING id`, [rede.clinica])).id;
    const convenio = async (nome) => (await um(`INSERT INTO planos (clinica_id, nome, tipo, ativo) VALUES ($1, $2, 'convenio', true) RETURNING id`, [rede.clinica, nome])).id;
    const [sorrir, viver] = [await convenio('Convênio Sorrir'), await convenio('Convênio Viver')];
    const esp = await um(`INSERT INTO especialidades (clinica_id, nome, ativo) VALUES ($1, 'Clínica geral', true) RETURNING id`, [rede.clinica]);
    const item = await um(`INSERT INTO tratamentos_base (clinica_id, especialidade_id, nome, valor_sugerido, ativo) VALUES ($1, $2, 'Polimento', 200, true) RETURNING id`, [rede.clinica, esp.id]);
    for (const [plano, valor] of [[particular, 200], [sorrir, 90], [viver, 70]]) await sql('INSERT INTO planos_tratamentos (plano_id, clinica_id, tratamento_id, valor, ativo) VALUES ($1, $2, $3, $4, true) ON CONFLICT (plano_id, tratamento_id) DO UPDATE SET valor = excluded.valor, ativo = true', [plano, rede.clinica, item.id, valor]);
    await rede.paciente('Caio Convênio', sorrir);
    const gestora = await pessoa(nav, rede.pessoas.ada.email);
    const p = gestora.pagina;
    await irPara(p, '/ajustes/tratamentos');
    await clicar(p, 'Convênio Sorrir');
    await clicar(p, 'Editar Polimento em Convênio Sorrir');
    await escrever(p, 'Valor', '95,50');
    await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
    await aparece(p, 'Tratamento atualizado.');
    const precos = async () => Object.fromEntries((await sql('SELECT plano_id, valor::float8 AS valor FROM planos_tratamentos WHERE tratamento_id = $1', [item.id])).map((l) => [l.plano_id, l.valor]));
    const agora = await precos();
    ok('o preço do convênio muda só nele', agora[sorrir] === 95.5 && agora[viver] === 70 && agora[particular] === 200, JSON.stringify(agora));

    await irPara(p, '/agenda');
    await novaConsulta(p, diaDaqui(3), '15:00');
    await escolher(p, 'Paciente', 'Caio Convênio', 'caio');
    await escolher(p, 'Procedimento', 'Polimento', 'polimento');
    ok('e a agenda cobra a tabela do convênio', Boolean(await ate(async () => (await popup(p)).includes('R$ 95,50'))), (await popup(p)).slice(0, 600));

    // O convênio é cadastrado por unidade. Atendido na filial, o paciente da matriz paga o do mesmo nome de lá; o que ela não tem é dito.
    const filial = await rede.unidade('Tabela Centro', [rede.pessoas.ada]);
    const la = await um(`INSERT INTO planos (clinica_id, nome, tipo, ativo) VALUES ($1, 'convenio sorrir', 'convenio', true) RETURNING id`, [filial]);
    const polimento = await um(`INSERT INTO tratamentos_base (clinica_id, nome, valor_sugerido, ativo) VALUES ($1, 'Polimento', 210, true) RETURNING id`, [filial]);
    await sql('INSERT INTO planos_tratamentos (plano_id, clinica_id, tratamento_id, valor, ativo) VALUES ($1, $2, $3, 88, true)', [la.id, filial, polimento.id]);
    await rede.paciente('Vitor Viver', viver);
    await escolherUnidade(p, 'Tabela Centro');
    await irPara(p, '/agenda');
    await novaConsulta(p, diaDaqui(3), '16:00');
    await escolher(p, 'Paciente', 'Caio Convênio', 'caio');
    await escolher(p, 'Procedimento', 'Polimento', 'polimento');
    ok('na filial, o convênio do paciente da matriz vale com o preço de lá', Boolean(await ate(async () => (await popup(p)).includes('R$ 88,00'))) && !(await popup(p)).includes('não está cadastrado'), (await popup(p)).slice(0, 600));
    await escolher(p, 'Paciente', 'Vitor Viver', 'vitor');
    ok('e o que a filial não tem é dito, com o preço do Particular', await aparece(p, 'O convênio do paciente (Convênio Viver) não está cadastrado nesta unidade.') && Boolean(await ate(async () => (await popup(p)).includes('R$ 210,00'))), (await popup(p)).slice(0, 600));
    ok('nenhum erro de página', gestora.erros.length === 0, gestora.erros[0]);
    await gestora.fechar(); await rede.apagar();
  },

  async agenda_celular(nav, ok) {
    const rede = await montarRede('Telas Palma', { ada: { nome: 'Ada Palma', cargo: 'Dentista', admin: true } });
    await rede.consulta(await rede.paciente('Paciente de Nome Bem Comprido da Silva Sauro'), rede.pessoas.ada.id, diaDaqui(0), '10:00');
    const eu = await pessoa(nav, rede.pessoas.ada.email, { janela: CELULAR });
    const p = eu.pagina;
    for (const [caminho, marca] of [['/agenda', 'Novo'], ['/pacientes', 'Novo paciente'], ['/proteses', 'Solicitado'], ['/tarefas', 'Nova tarefa'], ['/ajustes/tratamentos', 'Particular']]) {
      await irPara(p, caminho);
      await aparece(p, marca);
      ok(`${caminho} cabe na largura do celular`, await cabeNaTela(p));
    }
    await irPara(p, '/agenda');
    await clicar(p, 'Novo agendamento');
    await aparece(p, 'Paciente, horário e procedimento.');
    ok('o Salvar do popup fica à vista', Boolean(await ate(async () => p.evaluate(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.innerText.trim() === 'Salvar')?.getBoundingClientRect(); return b && b.top > 0 && b.bottom <= window.innerHeight; }))));
    ok('e o popup cabe na largura', await cabeNaTela(p));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar(); await rede.apagar();
  },

  // A consulta fica na unidade do atendimento, e não na do cadastro do paciente.
  async agenda_unidade(nav, ok) {
    const gente = { rita: { nome: 'Rita Unidade', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] } };
    const rede = await montarRede('Telas Unidade', gente);
    const vizinha = await montarRede('Telas Vizinha', {});
    const { rita } = rede.pessoas;
    const centro = await rede.unidade('Unidade Centro', [rita]);
    await entrarNaClinica(rita.id, vizinha.clinica, ['agenda', 'ficha_paciente'], true);
    const [pedro, vera] = [await rede.paciente('Pedro Da Matriz'), await vizinha.paciente('Vera Vizinha')];
    const dia = diaDaqui(2);
    const onde = async (paciente) => Number((await um('SELECT clinica_id FROM agendamentos WHERE paciente_id = $1 ORDER BY id DESC LIMIT 1', [paciente]))?.clinica_id);
    const recepcao = await pessoa(nav, rita.email);
    const p = recepcao.pagina;
    await escolherUnidade(p, 'Unidade Centro');

    await irPara(p, '/pacientes');
    await clicar(p, 'Filtros', { exato: false, seletor: 'button' });
    await p.evaluate(() => { const r = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'Clínica' && l.getBoundingClientRect().width > 0); r.parentElement.querySelector('button').click(); });
    await ate(async () => p.evaluate(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.innerText.trim() === 'Todas as clínicas').pop(); b?.click(); return Boolean(b); }));
    await aparece(p, 'Pedro Da Matriz');
    await clicarNaLinha(p, 'Pedro Da Matriz', 'Agendar consulta');
    await aparece(p, 'Paciente, horário e procedimento.');
    await ate(async () => (await escolhido(p, 'Paciente'))?.includes('Pedro Da Matriz'));
    await escrever(p, 'dd/mm/aaaa', naTela(dia));
    await escrever(p, 'Procedimento', 'Limpeza');
    ok('com a filial no menu, a consulta do paciente da matriz fica na filial', (await escolhido(p, 'Clínica'))?.includes('Unidade Centro'), await escolhido(p, 'Clínica'));
    await salvar(p);
    await aparece(p, 'Agendamento salvo.');
    ok('e é lá que ela é gravada', (await onde(pedro)) === centro, String(await onde(pedro)));
    await verDia(p, dia);
    ok('aparece na agenda da filial', await aparece(p, 'Pedro Da Matriz'), (await lido(p)).slice(0, 500));

    await novaConsulta(p, dia, '15:00');
    await escolher(p, 'Paciente', 'Pedro Da Matriz', 'pedro');
    ok('a busca do popup acha quem tem o cadastro na outra unidade', (await escolhido(p, 'Paciente'))?.includes('Pedro Da Matriz') && (await escolhido(p, 'Clínica'))?.includes('Unidade Centro'), (await popup(p)).slice(0, 300));
    await clicar(p, 'Cancelar', { seletor: '[role=dialog] button' });
    await semPopup(p);

    await p.evaluate((detail) => window.dispatchEvent(new CustomEvent('ortus:novo-agendamento', { detail })), { pacienteId: vera, pacienteNome: 'Vera Vizinha', clinicaId: String(vizinha.clinica) });
    ok('paciente de outra rede: a consulta vai para a clínica dele, e o popup diz', await aparece(p, 'Este paciente é de outra rede') && (await escolhido(p, 'Clínica'))?.includes('Telas Vizinha'), (await popup(p)).slice(0, 400));
    await clicar(p, 'Cancelar', { seletor: '[role=dialog] button' });
    await semPopup(p);

    await escolherUnidade(p, 'Todas as');
    await irPara(p, '/agenda');
    await novaConsulta(p, dia, '16:00');
    await escolher(p, 'Paciente', 'Pedro Da Matriz', 'pedro');
    await ate(async () => (await escolhido(p, 'Clínica'))?.includes('Telas Unidade'));
    await escolher(p, 'Clínica', 'Unidade Centro');
    ok('em "Todas", trocar para outra unidade da rede não tira o paciente', (await escolhido(p, 'Paciente'))?.includes('Pedro Da Matriz') && (await escolhido(p, 'Clínica'))?.includes('Unidade Centro'), (await popup(p)).slice(0, 300));
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar(); await rede.apagar(); await vizinha.apagar();
  },

  // Abrir a conversa não é mandar o lembrete: quem diz que mandou é a pessoa.
  async agenda_lembretes(nav, ok) {
    const rede = await montarRede('Telas Lembrar', {
      rita: { nome: 'Rita Lembrar', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] },
      sara: { nome: 'Sara Lembrar', cargo: 'Secretária', modulos: ['agenda'] },
    });
    const amanha = diaDaqui(1);
    const consultas = {};
    for (const [i, nome] of ['Lia Lembrada', 'Noel Lembrado', 'Ruth Lembrada'].entries()) {
      const paciente = await rede.paciente(nome);
      await sql('UPDATE pacientes SET email = $2 WHERE id = $1', [paciente, `p${i}@x.test`]);
      consultas[nome] = await rede.consulta(paciente, null, amanha, `${String(9 + i).padStart(2, '0')}:00`);
    }
    const marcas = async (nome) => (await sql('SELECT canal FROM lembretes_agenda WHERE agendamento_id = $1', [consultas[nome]])).map((l) => l.canal).join();
    const recepcao = await pessoa(nav, rede.pessoas.rita.email);
    const p = recepcao.pagina;
    await irPara(p, '/agenda');
    await aparece(p, '3 consulta(s) amanhã');
    await clicarNaLinha(p, 'Lia Lembrada', 'WhatsApp');
    await ate(async () => new URL(p.url()).pathname === '/whatsapp');
    ok('tocar em WhatsApp não marca o lembrete como enviado', (await marcas('Lia Lembrada')) === '', await marcas('Lia Lembrada'));
    await irPara(p, '/agenda');
    ok('na volta, a linha pergunta se mandou', await aparece(p, 'Mandou o lembrete?') && await aparece(p, '3 consulta(s) amanhã'), (await lido(p)).slice(0, 700));
    await clicarNaLinha(p, 'Lia Lembrada', 'Ainda não');
    ok('"Ainda não" devolve os botões e nada fica marcado', Boolean(await ate(async () => !(await lido(p)).includes('Mandou o lembrete?'))) && (await marcas('Lia Lembrada')) === '');

    await semJanelaNova(p);
    await clicarNaLinha(p, 'Noel Lembrado', 'E-mail');
    ok('o e-mail também pergunta', await aparece(p, 'Mandou o lembrete?') && String(await p.evaluate(() => window.__abriu)).startsWith('mailto:p1@x.test') && (await marcas('Noel Lembrado')) === '', await p.evaluate(() => window.__abriu));
    await clicarNaLinha(p, 'Noel Lembrado', 'Sim, mandei');
    ok('"Sim, mandei" marca e tira a consulta da lista', await aparece(p, '2 consulta(s) amanhã') && Boolean(await ate(async () => (await marcas('Noel Lembrado')) === 'email')), await marcas('Noel Lembrado'));
    await clicarNaLinha(p, 'Ruth Lembrada', 'SMS');
    ok('e o SMS', await aparece(p, 'Mandou o lembrete?') && (await marcas('Ruth Lembrada')) === '', await marcas('Ruth Lembrada'));

    const secretaria = await pessoa(nav, rede.pessoas.sara.email);
    const s = secretaria.pagina;
    await irPara(s, '/agenda');
    await aparece(s, '2 consulta(s) amanhã');
    await semJanelaNova(s);
    await clicarNaLinha(s, 'Lia Lembrada', 'WhatsApp');
    ok('quem não abre a tela do WhatsApp usa o do aparelho', Boolean(await ate(async () => String(await s.evaluate(() => window.__abriu)).startsWith('https://wa.me/55'))) && new URL(s.url()).pathname === '/agenda', `${s.url()} ${await s.evaluate(() => window.__abriu)}`);
    ok('e a pergunta aparece ali mesmo', await aparece(s, 'Mandou o lembrete?'));
    ok('nenhum erro de página', recepcao.erros.length + secretaria.erros.length === 0, recepcao.erros[0] || secretaria.erros[0]);
    await recepcao.fechar(); await secretaria.fechar(); await rede.apagar();
  },

  // Paciente com o cadastro em outra unidade da rede: a tarefa dele, que ficou na antiga, continua editável, e a nova pode ser dele.
  async agenda_tarefa_transferido(nav, ok) {
    const rede = await montarRede('Telas Mudou', { ada: { nome: 'Ada Mudou', cargo: 'Gestora', admin: true } });
    const nova = await rede.unidade('Mudou Centro', [rede.pessoas.ada], []);
    const ivo = await rede.paciente('Ivo Mudou');
    const { id } = await um(`INSERT INTO tarefas (clinica_id, titulo, prioridade, status, paciente_id) VALUES ($1, 'Ligar para o Ivo', 'media', 'a_fazer', $2) RETURNING id`, [rede.clinica, ivo]);
    await sql('UPDATE pacientes SET clinica_id = $2 WHERE id = $1', [ivo, nova]);
    const gestora = await pessoa(nav, rede.pessoas.ada.email);
    const p = gestora.pagina;
    await escolherUnidade(p, 'Telas Mudou');
    await irPara(p, '/tarefas');
    await aparece(p, 'Ligar para o Ivo');
    await clicar(p, 'Editar tarefa');
    await escrever(p, 'Título', 'Ligar hoje');
    ok('o título para no que cabe no banco', (await p.evaluate(() => document.querySelector('[role=dialog] input[placeholder="Nome da tarefa"]').maxLength)) === 255);
    await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
    ok('mudar só o título salva', await aparece(p, 'Tarefa atualizada!') && (await um('SELECT titulo FROM tarefas WHERE id = $1', [id])).titulo === 'Ligar hoje', (await lido(p)).slice(-300));
    await clicar(p, 'Nova tarefa', { seletor: 'button' });
    await escrever(p, 'Título', 'Levar a guia');
    await p.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].filter((b) => b.innerText.includes('Nenhum paciente') || b.innerText.includes('Buscar paciente')).pop().click());
    await ate(async () => p.evaluate(() => { const b = [...document.querySelectorAll('[role=listbox] button')].find((x) => x.innerText.includes('Ivo Mudou') && x.innerText.includes('Mudou Centro')); b?.click(); return Boolean(b); }));
    await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
    await aparece(p, 'Levar a guia');
    const outra = await ate(async () => um(`SELECT clinica_id, paciente_id FROM tarefas WHERE titulo = 'Levar a guia' AND clinica_id = $1`, [rede.clinica]));
    ok('e dá para criar outra para ele, na unidade de antes', outra?.paciente_id === ivo, JSON.stringify(outra));
    ok('nenhum erro de página', gestora.erros.length === 0, gestora.erros[0]);
    await gestora.fechar(); await rede.apagar();
  },

  // Com a gravação em curso, fechar não é desistir: os botões esperam.
  async agenda_gravando(nav, ok) {
    const rede = await montarRede('Telas Gravando', { ada: { nome: 'Ada Gravando', cargo: 'Gestora', admin: true } });
    await rede.paciente('Bento Gravando');
    const eu = await pessoa(nav, rede.pessoas.ada.email);
    const p = eu.pagina;
    const fechar = () => p.evaluate(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); const b = (r) => [...(d?.querySelectorAll('button') || [])].find((x) => x.getAttribute('aria-label') === r || x.innerText.trim() === r); return [b('Cancelar')?.disabled ?? null, b('Fechar')?.disabled ?? null]; });
    const quantas = async (tabela) => Number((await um(`SELECT count(*)::int AS n FROM ${tabela} WHERE clinica_id::text = $1`, [String(rede.clinica)])).n);
    await irPara(p, '/agenda');
    await novaConsulta(p, diaDaqui(2), '10:00');
    await escolher(p, 'Paciente', 'Bento Gravando', 'bento');
    await escrever(p, 'Procedimento', 'Limpeza');
    await naRede(p, { tabela: 'agendamentos', demora: 2500 });
    await salvar(p);
    ok('gravando a consulta, Cancelar e o X ficam desligados', Boolean(await ate(async () => (await fechar()).every((x) => x === true), { tempo: 2000 })), JSON.stringify(await fechar()));
    // O botão apaga um instante antes de a janela travar o Esc: ninguém toca nele tão depressa.
    await esperar(200);
    await p.keyboard.press('Escape');
    await esperar(200);
    const depois = await lido(p);
    ok('e o Esc não fecha nem pergunta', depois.includes('Paciente, horário e procedimento.') && !depois.includes('Fechar sem salvar?'), depois.slice(-500));
    ok('a consulta é gravada uma vez e o popup fecha', await aparece(p, 'Agendamento salvo.') && Boolean(await semPopup(p)) && (await quantas('agendamentos')) === 1);

    await irPara(p, '/tarefas');
    await clicar(p, 'Nova tarefa');
    await escrever(p, 'Título', 'Conferir estoque');
    await naRede(p, { tabela: 'tarefas', demora: 2500 });
    await clicar(p, 'Salvar', { seletor: '[role=dialog] button' });
    ok('na tarefa, igual', Boolean(await ate(async () => (await fechar()).every((x) => x === true), { tempo: 2000 })), JSON.stringify(await fechar()));
    ok('e ela é criada uma vez', await aparece(p, 'Tarefa criada!') && (await quantas('tarefas')) === 1);
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar(); await rede.apagar();
  },

  // A internet cai depois de enviar: a consulta e a tarefa já estão gravadas, a tela diz que falhou e a pessoa toca de novo.
  async agenda_resposta_perdida(nav, ok) {
    const rede = await montarRede('Telas Perdida', { rita: { nome: 'Rita Perdida', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] }, ada: { nome: 'Dra. Ada Perdida', cargo: 'Dentista', modulos: ['agenda'] } });
    await rede.paciente('Bento Perdido');
    const eu = await pessoa(nav, rede.pessoas.rita.email);
    const p = eu.pagina;
    const quantas = async (tabela) => Number((await um(`SELECT count(*)::int AS n FROM ${tabela} WHERE clinica_id::text = $1`, [String(rede.clinica)])).n);
    const falhar = async (tabela) => {
      await naRede(p, { tabela, perde: true });
      await salvar(p);
      const aviso = () => p.evaluate(() => [...document.querySelectorAll('[role=alertdialog]')].map((d) => d.innerText).join(' | '));
      if (!(await ate(async () => /\bOK\s*$/.test(await aviso()), { tempo: 20000 }))) throw new Error(`a tela não disse que falhou: ${await aviso() || (await popup(p)).slice(0, 500)}`);
      await clicar(p, 'OK', { seletor: '[role=alertdialog] button' });
      await redeNormal(p);
      return (await quantas(tabela)) === 1;
    };
    const marcar = async () => {
      await novaConsulta(p, diaDaqui(2), '10:00');
      await escolher(p, 'Paciente', 'Bento Perdido', 'bento');
      await escrever(p, 'Procedimento', 'Limpeza');
    };
    await irPara(p, '/agenda');
    await marcar();
    ok('a consulta foi gravada e a tela diz que falhou', await falhar('agendamentos'), String(await quantas('agendamentos')));
    await salvar(p);
    ok('tocar de novo reconhece a que já está lá', await aparece(p, 'Agendamento salvo.') && (await quantas('agendamentos')) === 1, String(await quantas('agendamentos')));
    await semPopup(p);
    await marcar();
    await salvar(p);
    ok('e a mesma consulta marcada de propósito, sem falha, é outra', Boolean(await ate(async () => (await quantas('agendamentos')) === 2)), String(await quantas('agendamentos')));
    // Com profissional escolhido o horário é conferido antes, e a consulta que já entrou não pode ser tomada por outra pessoa no lugar.
    await sql('DELETE FROM agendamentos WHERE clinica_id = $1', [rede.clinica]);
    await semPopup(p);
    await marcar();
    await escolher(p, 'Profissional', 'Dra. Ada Perdida');
    ok('com profissional: gravada, e a tela diz que falhou', await falhar('agendamentos'), String(await quantas('agendamentos')));
    await salvar(p);
    ok('tocar de novo não pergunta por encaixe nem marca outra', await aparece(p, 'Agendamento salvo.') && (await quantas('agendamentos')) === 1 && !(await texto(p)).includes('Encaixar'), `${await quantas('agendamentos')} ${(await texto(p)).slice(-300)}`);
    await semPopup(p);

    await irPara(p, '/tarefas');
    await clicar(p, 'Nova tarefa');
    await escrever(p, 'Título', 'Ligar para o fornecedor');
    ok('a tarefa também', await falhar('tarefas'), String(await quantas('tarefas')));
    await salvar(p);
    ok('e fica uma só', await aparece(p, 'Tarefa criada!') && (await quantas('tarefas')) === 1, String(await quantas('tarefas')));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar(); await rede.apagar();
  },

  // Orçamento aprovado cobre a consulta uma vez. Depois de atendida, a próxima com o mesmo nome é cobrada, e o popup diz por quê.
  async agenda_ja_atendida(nav, ok) {
    const rede = await montarRede('Telas Sessao', { rita: { nome: 'Rita Sessão', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] } });
    const { clinica } = rede;
    const item = await um(`INSERT INTO tratamentos_base (clinica_id, nome, valor_sugerido, ativo) VALUES ($1, 'Limpeza', 180, true) RETURNING id`, [clinica]);
    const comOrcamento = async (nome, unidade = clinica) => {
      const paciente = await rede.paciente(nome);
      const orc = await um(`INSERT INTO orcamentos (clinica_id, paciente_id, status, valor_total, aprovado_em) VALUES ($1, $2, 'aprovado', 180, now()) RETURNING id`, [unidade, paciente]);
      await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id) VALUES ($1, $2, 'Orçamento aprovado (1 item)', 180, 'pendente', $3)`, [paciente, clinica, orc.id]);
      const trat = await um(`INSERT INTO paciente_tratamentos (paciente_id, clinica_id, procedimento, valor, status, orcamento_id) VALUES ($1, $2, 'Limpeza', 180, 'planejado', $3) RETURNING id`, [paciente, clinica, orc.id]);
      return { paciente, orcamento: orc.id, tratamento: trat.id };
    };
    await comOrcamento('Nina Primeira');
    const bruno = await comOrcamento('Bruno Segunda');
    const feita = await rede.consulta(bruno.paciente, null, diaDaqui(-200), '09:00', { valor: 0, status: 'concluido' });
    await sql('UPDATE agendamentos SET orcamento_id = $2, tratamento_id = $3 WHERE id = $1', [feita, bruno.orcamento, bruno.tratamento]);
    const recepcao = await pessoa(nav, rede.pessoas.rita.email);
    const p = recepcao.pagina;
    await irPara(p, '/agenda');
    const marcar = async (quem, hora) => {
      await novaConsulta(p, diaDaqui(3), hora);
      await escolher(p, 'Paciente', quem, quem.split(' ')[0].toLowerCase());
      await escolher(p, 'Procedimento', 'Limpeza', 'limpeza');
    };
    const fecharPopup = async () => { await clicar(p, 'Cancelar', { seletor: '[role=dialog] button' }); await semPopup(p); };

    await marcar('Nina Primeira', '10:00');
    ok('a primeira consulta do orçamento fica em R$ 0,00', await aparece(p, 'A consulta fica em R$ 0,00') && /Total\s+R\$ 0,00/.test(await popup(p)), (await popup(p)).slice(-500));
    await fecharPopup();
    await marcar('Bruno Segunda', '11:00');
    ok('já atendida: a próxima começa cobrando, e o popup diz', await aparece(p, 'Uma consulta deste tratamento já foi atendida.') && Boolean(await ate(async () => /Total\s+R\$ 180,00/.test(await popup(p)))), (await popup(p)).slice(-500));
    await clicar(p, 'Deixar em R$ 0,00', { exato: false, seletor: '[role=dialog] button' });
    ok('e dá para dizer que é outra sessão', Boolean(await ate(async () => /Total\s+R\$ 0,00/.test(await popup(p)))), (await popup(p)).slice(-500));
    await clicar(p, 'Cobrar mesmo assim', { seletor: '[role=dialog] button' });
    await salvar(p);
    await aparece(p, 'Agendamento salvo.');
    const nova = await um('SELECT valor::float8 AS valor, orcamento_id, tratamento_id, tratamento_base_id FROM agendamentos WHERE paciente_id = $1 ORDER BY id DESC LIMIT 1', [bruno.paciente]);
    ok('cobrada, ela não aponta para o orçamento antigo', nova.valor === 180 && !nova.orcamento_id && !nova.tratamento_id && Number(nova.tratamento_base_id) === Number(item.id), JSON.stringify(nova));

    // Veio de uma unidade em que a Rita não entra, com o orçamento aprovado lá: não cobra de novo, e diz o que ela tem de conferir.
    await semPopup(p);
    await comOrcamento('Lara De Fora', await rede.unidade('Telas Sessao Antiga', []));
    await marcar('Lara De Fora', '14:00');
    ok('orçamento de outra unidade: fica em R$ 0,00 e a tela lembra de conferir se já foi feito lá', await aparece(p, 'num orçamento aprovado em outra unidade') && await aparece(p, 'Se ele já foi feito lá, toque em Cobrar mesmo assim.') && Boolean(await ate(async () => /Total\s+R\$ 0,00/.test(await popup(p)))), (await popup(p)).slice(-500));
    await clicar(p, 'Cobrar mesmo assim', { seletor: '[role=dialog] button' });
    ok('e um toque volta o preço', Boolean(await ate(async () => /Total\s+R\$ 180,00/.test(await popup(p)))), (await popup(p)).slice(-500));
    await fecharPopup();
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar(); await rede.apagar();
  },

  // Os atalhos da busca filtram também com a lista de Pacientes já aberta.
  async agenda_atalhos_busca(nav, ok) {
    const rede = await montarRede('Telas Atalho', { ada: { nome: 'Ada Atalho', cargo: 'Gestora', admin: true } });
    const devedor = await rede.paciente('Davi Devedor');
    await rede.paciente('Ema Em Dia');
    await rede.consulta(await rede.paciente('Rui Recente'), null, diaDaqui(-3), '09:00', { status: 'concluido', recebido: 100 });
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Aparelho', 80, 'pendente')`, [devedor, rede.clinica]);
    const eu = await pessoa(nav, rede.pessoas.ada.email);
    const p = eu.pagina;
    const pelaBusca = async (atalho) => {
      await p.keyboard.down('Control'); await p.keyboard.press('k'); await p.keyboard.up('Control');
      await clicar(p, atalho, { exato: false, seletor: '[role=dialog] button' });
      await semPopup(p);
    };
    const so = (nome, fora) => ate(async () => { const t = await lido(p); return t.includes(nome) && !t.includes(fora); });
    await irPara(p, '/pacientes');
    await aparece(p, '3 pacientes');
    await escrever(p, 'Buscar paciente', 'ema');
    await so('Ema Em Dia', 'Davi Devedor');
    await pelaBusca('Pacientes com débito');
    ok('"Pacientes com débito" filtra a lista aberta, e a busca de antes sai', Boolean(await so('Davi Devedor', 'Ema Em Dia')) && await aparece(p, '1 paciente'), (await lido(p)).slice(0, 500));
    await pelaBusca('Sem consulta há 30 dias');
    ok('"Sem consulta há 30 dias" troca o filtro', Boolean(await so('Ema Em Dia', 'Rui Recente')) && await aparece(p, '2 pacientes'), (await lido(p)).slice(0, 500));
    await clicar(p, 'Limpar', { seletor: 'button' });
    await aparece(p, '3 pacientes');
    await pelaBusca('Sem consulta há 30 dias');
    ok('o mesmo atalho vale de novo depois de limpar', await aparece(p, '2 pacientes'), (await lido(p)).slice(0, 500));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar(); await rede.apagar();
  },

  // Etapa nova do Laboratório entra antes da entrega: "Avançar" passa por ela.
  async agenda_etapa_nova(nav, ok) {
    const rede = await montarRede('Telas Etapa', { lia: { nome: 'Lia Etapa', cargo: 'Protética', modulos: ['controle_protese', 'ficha_paciente'] } });
    const paciente = await rede.paciente('Ivo Ponte');
    const quem = await pessoa(nav, rede.pessoas.lia.email);
    const p = quem.pagina;
    const ordem = async () => (await sql('SELECT titulo FROM kanban_colunas WHERE clinica_id = $1 ORDER BY ordem, id', [String(rede.clinica)])).map((c) => c.titulo);
    await irPara(p, '/proteses');
    await aparece(p, 'Finalizado / Entregue');
    await clicar(p, 'Quadro', { seletor: 'button' });
    await escrever(p, 'Ex: Ajuste final, Polimento...', 'Em acabamento');
    await clicar(p, 'Criar Quadro');
    await aparece(p, 'Novo quadro criado.');
    ok('no banco, a etapa nova fica antes da entrega', Boolean(await ate(async () => (await ordem()).slice(-2).join() === 'Em acabamento,Finalizado / Entregue')), (await ordem()).join(' > '));
    const naPagina = () => p.evaluate(() => [...document.querySelectorAll('section h2')].map((h) => h.innerText.trim()));
    ok('e na tela também', Boolean(await ate(async () => (await naPagina()).slice(-2).join() === 'Em acabamento,Finalizado / Entregue')), (await naPagina()).join(' > '));
    const ajuste = await um(`SELECT id FROM kanban_colunas WHERE clinica_id = $1 AND titulo = 'Aguardando Ajuste'`, [String(rede.clinica)]);
    const { id } = await um(`INSERT INTO kanban_cartoes (coluna_id, clinica_id, paciente_id, paciente_nome, categoria, tipo_protese, posicao, status) VALUES ($1, $2, $3, 'Ivo Ponte', 'Fixa', 'Fixa adesiva', 'Superior', 'espera') RETURNING id`, [ajuste.id, String(rede.clinica), paciente]);
    await irPara(p, '/proteses');
    await aparece(p, 'Ivo Ponte');
    await clicarNaLinha(p, 'Ivo Ponte', 'Avançar etapa');
    ok('"Avançar" passa por ela', await aparece(p, 'Pedido movido para Em acabamento.') && Boolean(await ate(async () => (await um('SELECT c.titulo FROM kanban_cartoes k JOIN kanban_colunas c ON c.id = k.coluna_id WHERE k.id = $1', [id])).titulo === 'Em acabamento')));

    // O quadro da filial acha quem tem o cadastro na matriz: oferecer "Cadastrar" criaria o paciente de novo.
    const filial = await rede.unidade('Etapa Centro', [rede.pessoas.lia], ['controle_protese', 'ficha_paciente']);
    await escolherUnidade(p, 'Etapa Centro');
    await irPara(p, '/proteses');
    await aparece(p, 'Finalizado / Entregue');
    await clicar(p, 'Novo pedido', { seletor: 'button' });
    // A janela chega em pedaços: sem esperar o botão, a prova tropeçava nela de vez em quando.
    await ate(async () => p.evaluate(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.innerText.includes('Buscar paciente')); b?.click(); return Boolean(b); }));
    await ate(async () => p.evaluate(() => { const b = [...document.querySelectorAll('[role=listbox] button')].find((x) => x.innerText.includes('Ivo Ponte')); b?.click(); return Boolean(b); }));
    await clicar(p, 'Fixa', { exato: false, seletor: '[role=dialog] button' });
    await clicar(p, 'Protocolo', { seletor: '[role=dialog] button' });
    await clicar(p, 'Criar Pedido', { seletor: '[role=dialog] button' });
    await aparece(p, 'Pedido de prótese criado.');
    const novo = await um('SELECT clinica_id, paciente_id FROM kanban_cartoes WHERE tipo_protese = $1 ORDER BY id DESC LIMIT 1', ['Protocolo']);
    ok('o quadro da filial acha o paciente da matriz, e o pedido fica nela', novo?.paciente_id === paciente && Number(novo.clinica_id) === filial, JSON.stringify(novo));
    ok('nenhum erro de página', quem.erros.length === 0, quem.erros[0]);
    await quem.fechar(); await rede.apagar();
  },

  async agenda_endereco(nav, ok) {
    const rede = await montarRede('Telas Endereco', { rita: { nome: 'Rita Endereço', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] } });
    const recepcao = await pessoa(nav, rede.pessoas.rita.email);
    const p = recepcao.pagina;
    await irPara(p, '/pacientes');
    await clicar(p, 'Novo paciente', { seletor: 'button' });
    await escrever(p, 'Nome completo do paciente', 'Sem Número');
    await escolher(p, 'Sexo', 'Feminino');
    // Sem consultar o CEP de verdade: quem responde é a prova.
    await naRede(p, { trecho: 'viacep.com.br', cair: true });
    await escrever(p, '00000-000', '01001000');
    await escrever(p, 'Rua / Avenida', 'Rua das Flores');
    await escrever(p, 'Nº', '123A');
    const numero = () => p.evaluate(() => document.querySelector('[role=dialog] input[placeholder="Nº"]').value);
    ok('o número aceita letra', (await numero()) === '123A', await numero());
    await escrever(p, 'Nº', 'S/N');
    ok('e "S/N"', (await numero()) === 'S/N', await numero());
    await escrever(p, 'Bairro', 'Centro');
    await escrever(p, 'Cidade', 'São Paulo');
    await escolher(p, 'UF', 'SP');
    await clicar(p, 'Cadastrar', { seletor: '[role=dialog] button' });
    ok('e grava como foi escrito', Boolean(await ate(async () => (await um('SELECT numero FROM pacientes WHERE clinica_id = $1', [rede.clinica]))?.numero === 'S/N')), (await popup(p)).slice(-300));
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar(); await rede.apagar();
  },

  // A Agenda marca com o cadastro que já existe na rede: cadastrar a mesma pessoa de novo na filial avisa, e diz onde ela está.
  async agenda_repetido(nav, ok) {
    const rede = await montarRede('Telas Repetido', { rita: { nome: 'Rita Repetida', cargo: 'Recepcionista', modulos: ['agenda', 'ficha_paciente'] } });
    const filial = await rede.unidade('Repetido Centro', [rede.pessoas.rita]);
    const marta = await rede.paciente('Marta Da Matriz');
    await sql(`UPDATE pacientes SET cpf = '529.982.247-25' WHERE id = $1`, [marta]);
    const recepcao = await pessoa(nav, rede.pessoas.rita.email);
    const p = recepcao.pagina;
    const cadastrar = async (nome, cpf) => {
      await escrever(p, 'Nome completo do paciente', nome);
      await escrever(p, '000.000.000.00', cpf);
      await clicar(p, 'Cadastrar', { seletor: '[role=dialog] button' });
    };
    await escolherUnidade(p, 'Repetido Centro');
    await irPara(p, '/pacientes');
    await clicar(p, 'Novo paciente', { seletor: 'button' });
    await aparece(p, 'Identificação');
    await naRede(p, { trecho: 'viacep.com.br', cair: true });
    await escolher(p, 'Sexo', 'Feminino');
    for (const [campo, valor] of [['00000-000', '01001000'], ['Rua / Avenida', 'Rua A'], ['Nº', '1'], ['Bairro', 'Centro'], ['Cidade', 'São Paulo']]) await escrever(p, campo, valor);
    await escolher(p, 'UF', 'SP');
    await cadastrar('marta da matriz', '');
    ok('mesmo nome em outra unidade da rede: avisa e diz qual', await aparece(p, 'Já existe um paciente chamado Marta Da Matriz em Telas Repetido.'), (await popup(p)).slice(-400));
    await cadastrar('Marta M. Souza', '52998224725');
    ok('mesmo CPF: idem, com o nome do cadastro', await aparece(p, 'Este CPF já está cadastrado em Telas Repetido, em nome de Marta Da Matriz.'), (await popup(p)).slice(-400));
    ok('e nada foi gravado', (await sql('SELECT id FROM pacientes WHERE clinica_id = $1', [filial])).length === 0);
    await cadastrar('Marta Outra Pessoa', '');
    ok('quem é outra pessoa entra sem aviso', Boolean(await ate(async () => (await sql('SELECT id FROM pacientes WHERE clinica_id = $1', [filial])).length === 1)), (await popup(p)).slice(-400));
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar(); await rede.apagar();
  },

  async agenda_chamada_tv(nav, ok) {
    const rede = await montarRede('Telas Chamada', { ada: { nome: 'Ada Chamada', cargo: 'Gestora', admin: true } });
    const guardada = { mostrar: 'senha', locais: ['Sala Azul'], voz: false };
    await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'chamada_tv', $2::jsonb)`, [rede.clinica, JSON.stringify(guardada)]);
    const hoje = diaDaqui(0);
    const consulta = await rede.consulta(await rede.paciente('Zeca Chamado'), rede.pessoas.ada.id, hoje, '12:00');
    const eu = await pessoa(nav, rede.pessoas.ada.email);
    const p = eu.pagina;
    const senhas = async () => (await sql('SELECT senha, agendamento_id FROM chamadas WHERE clinica_id = $1 ORDER BY created_at, id', [rede.clinica]));
    await verDia(p, hoje);
    ok('no computador, a Agenda tem o botão Senha', await aparece(p, 'Senha'));
    await clicar(p, 'Senha', { seletor: 'button' });
    ok('ele gera e chama a próxima senha', await aparece(p, 'Senha 001 chamada na TV · Sala Azul.'), (await lido(p)).slice(-300));
    await clicar(p, 'OK');
    await clicar(p, 'Zeca Chamado', { exato: false, seletor: 'button' });
    await clicar(p, 'Chamar', { seletor: '[role=dialog] button' });
    ok('em clínica que usa só a senha, quem chama a consulta vê o número', await aparece(p, 'Senha 002') && await aparece(p, 'diga o número ao paciente'), (await lido(p)).slice(-400));
    await clicar(p, 'OK');
    await clicar(p, 'Chamar', { seletor: '[role=dialog] button' });
    await aparece(p, 'Senha 002');
    ok('chamar de novo a mesma consulta repete o número', Boolean(await ate(async () => { const l = (await senhas()).filter((s) => Number(s.agendamento_id) === consulta); return l.length === 2 && l.every((s) => Number(s.senha) === 2); })), JSON.stringify(await senhas()));

    await naRede(p, { trecho: '/api/chamadas', metodo: 'POST', cair: true });
    await clicar(p, 'OK');
    await clicar(p, 'Chamar', { seletor: '[role=dialog] button' });
    ok('sem conexão, a frase é para pessoas', await aparece(p, 'Sem conexão com o servidor.') && !(await lido(p)).includes('Failed to fetch'), (await lido(p)).slice(-300));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar(); await rede.apagar();
  },

  async agenda_config_tv(nav, ok) {
    const rede = await montarRede('Telas Painel', { ada: { nome: 'Ada Painel', cargo: 'Gestora', admin: true } });
    const guardada = { mostrar: 'senha', locais: ['Sala Azul', 'Raio-X'], voz: false };
    await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'chamada_tv', $2::jsonb)`, [rede.clinica, JSON.stringify(guardada)]);
    const eu = await pessoa(nav, rede.pessoas.ada.email);
    const p = eu.pagina;
    const salvarLigado = () => p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === 'Salvar' && x.getBoundingClientRect().width > 0); return b ? !b.disabled : false; });
    await irPara(p, '/configuracoes');
    await clicar(p, 'Geral', { exato: false, seletor: 'button' });
    await naRede(p, { corpo: 'chamada_tv', cair: true });
    await clicar(p, 'Chamada na TV', { exato: false, seletor: 'button' });
    ok('a leitura que falha avisa e não mostra o padrão', await aparece(p, 'Tentar de novo') && !(await lido(p)).includes('Consultório 1'), (await lido(p)).slice(0, 900));
    ok('nem deixa salvar', (await salvarLigado()) === false);
    await redeNormal(p);
    await clicar(p, 'Tentar de novo', { seletor: 'button' });
    ok('tentando de novo aparece o que a clínica tem', await aparece(p, 'Sala Azul') && await aparece(p, 'Raio-X') && await salvarLigado(), (await lido(p)).slice(0, 900));
    await clicar(p, 'Salvar', { seletor: 'button' });
    await aparece(p, 'Chamada na TV salva.');
    const { valor } = await um(`SELECT valor FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'chamada_tv'`, [rede.clinica]);
    ok('e salvar não troca nada', valor.mostrar === 'senha' && valor.voz === false && valor.locais.join() === 'Sala Azul,Raio-X', JSON.stringify(valor));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar(); await rede.apagar();
  },

  // A TV da sala de espera e o link que o paciente recebe não pedem nada de cookies: cobria a chamada e o botão Enviar.
  async agenda_sem_aviso_de_cookies(nav, ok) {
    const eu = await pessoa(nav, MODELO);
    const p = eu.pagina;
    // Navegador novo: ninguém respondeu ao aviso ainda.
    await p.evaluateOnNewDocument(() => localStorage.removeItem('ortus_cookie_consent'));
    for (const [caminho, mostra] of [['/agenda', true], [`/tv/${'x'.repeat(40)}`, false], [`/anamnese/${'x'.repeat(40)}`, false]]) {
      await irPara(p, caminho);
      await ate(async () => (await texto(p)).trim().length > 20);
      const viu = await aparece(p, 'Privacidade e Cookies', { tempo: mostra ? 9000 : 2500 });
      ok(`${caminho.slice(0, 12)} ${mostra ? 'mostra' : 'não mostra'} o aviso de cookies`, viu === mostra, (await texto(p)).slice(0, 200));
    }
    await eu.fechar();
  },

  async agenda_fuso(nav, ok) {
    const rede = await montarRede('Telas Fuso', { ada: { nome: 'Ada Fuso', cargo: 'Gestora', admin: true }, rita: { nome: 'Rita Fuso', cargo: 'Recepcionista', modulos: ['agenda'] } });
    await sql(`UPDATE clinicas SET fuso_horario = 'America/Manaus' WHERE id = $1`, [rede.clinica]);
    const gestora = await pessoa(nav, rede.pessoas.ada.email);
    const recepcao = await pessoa(nav, rede.pessoas.rita.email);
    await irPara(gestora.pagina, '/agenda');
    ok('fuso da clínica diferente do computador: quem administra é avisado', await aparece(gestora.pagina, 'fuso') && Boolean(await gestora.pagina.$('a[href="/configuracoes?aba=clinicas"]')), (await lido(gestora.pagina)).slice(0, 700));
    await irPara(recepcao.pagina, '/agenda');
    await aparece(recepcao.pagina, 'Novo agendamento');
    ok('quem não muda isso não vê o aviso', !(await aparece(recepcao.pagina, 'fuso', { tempo: 2500 })));
    await sql(`UPDATE clinicas SET fuso_horario = 'America/Fortaleza' WHERE id = $1`, [rede.clinica]);
    await irPara(gestora.pagina, '/agenda');
    await aparece(gestora.pagina, 'Novo agendamento');
    ok('mesma hora em outra cidade não avisa', !(await aparece(gestora.pagina, 'fuso', { tempo: 2500 })));
    ok('nenhum erro de página', gestora.erros.length + recepcao.erros.length === 0, gestora.erros[0] || recepcao.erros[0]);
    await gestora.fechar(); await recepcao.fechar(); await rede.apagar();
  },
};
