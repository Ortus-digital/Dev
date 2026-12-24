// Dinheiro nas telas, num navegador de verdade: Início, Orçamentos, Financeiro e Relatórios. Cada grupo monta a própria
// rede (clínicas, pessoas e pacientes com um começo de nome só dele) e apaga no fim: os totais não dependem de mais ninguém.
import { sql } from './util.mjs';
import { ate, clicar, escolherUnidade, esperar, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const MODELO = 'ana.admin@maissorriso.test'; // de quem vem a senha das contas daqui
const COM_FICHA = ['agenda', 'ficha_paciente', 'orcamentos'];
const um = async (consulta, params = []) => (await sql(consulta, params))[0];
/** O texto da tela com espaço comum: o R$ vem separado por um espaço que não quebra. */
const lido = async (p) => (await texto(p)).replace(/\u00a0/g, ' ');
const ver = (p, regra, tempo = 12000) => ate(async () => { const t = await lido(p); return regra instanceof RegExp ? regra.test(t) : t.includes(regra); }, { tempo });
/** O valor que aparece logo abaixo (ou ao lado) de um rótulo. */
const valorDe = async (p, rotulo) => (await lido(p)).match(new RegExp(`${rotulo}\\s+(-?R\\$ [\\d.]+,\\d{2}|—)`))?.[1] ?? null;
/** O valor da linha de uma tabela dos relatórios. */
const naTabela = async (p, conta) => (await lido(p)).match(new RegExp(`(?:^|\\n)${conta}\\t(-?R\\$ [\\d.]+,\\d{2})`))?.[1] ?? null;
const reais = (n) => `R$ ${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const entrar = pessoa;

async function apagarRede(nome) {
  const clinicas = (await sql('SELECT c.id FROM clinicas c JOIN redes r ON r.id = c.rede_id WHERE r.nome = $1', [nome])).map((c) => Number(c.id));
  const emails = `${nome.toLowerCase().replace(/ /g, '.')}.%@x.test`;
  if (clinicas.length > 0) {
    for (const tabela of ['configuracoes_clinica', 'comissoes_lancamentos', 'comissoes_regras', 'paciente_debitos', 'agendamentos', 'despesas', 'orcamento_contatos', 'orcamento_itens', 'orcamentos', 'metas_vendas', 'paciente_tratamentos', 'pacientes']) {
      await sql(`DELETE FROM ${tabela} WHERE clinica_id = ANY ($1::bigint[])`, [`{${clinicas.join(',')}}`]);
    }
    await sql('DELETE FROM clinicas WHERE id = ANY ($1::bigint[])', [`{${clinicas.join(',')}}`]);
  }
  await sql('DELETE FROM profissionais WHERE email LIKE $1', [emails]);
  // A auditoria do que elas fizeram continua, sem apontar para um login que vai sumir.
  await sql('UPDATE audit_log SET user_id = NULL WHERE user_id IN (SELECT id FROM auth.users WHERE email LIKE $1)', [emails]);
  await sql('DELETE FROM auth.users WHERE email LIKE $1', [emails]);
  await sql('DELETE FROM redes WHERE nome = $1', [nome]);
}

/** Uma rede só do grupo. `gente`: { apelido: { nome, cargo, admin, modulos, so } }, em todas as unidades ou só nas de `so` (0 é a primeira). */
async function montarRede(nome, { unidades = [nome], gente }) {
  await apagarRede(nome);
  const rede = await um('INSERT INTO redes (nome) VALUES ($1) RETURNING id', [nome]);
  const clinicas = [];
  for (const [i, unidade] of unidades.entries()) clinicas.push(Number((await um('INSERT INTO clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, $3) RETURNING id', [unidade, rede.id, i === 0])).id));
  const pessoas = {};
  for (const [apelido, g] of Object.entries(gente)) {
    const email = `${nome.toLowerCase().replace(/ /g, '.')}.${apelido}@x.test`;
    const conta = await um(`INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
      SELECT gen_random_uuid(), $1, encrypted_password, now(), jsonb_build_object('nome', $2::text) FROM auth.users WHERE email = $3 RETURNING id`, [email, g.nome, MODELO]);
    const prof = await um(`INSERT INTO profissionais (user_id, nome, cargo, nivel_acesso, email, precisa_trocar_senha) VALUES ($1, $2, $3, $4, $5, false) RETURNING id`, [conta.id, g.nome, g.cargo, g.admin ? 'admin' : 'comum', email]);
    for (const clinica of clinicas.filter((_, i) => !g.so || g.so.includes(i))) {
      await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [prof.id, clinica]);
      for (const modulo of g.modulos || []) await sql('INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING', [prof.id, clinica, modulo]);
    }
    pessoas[apelido] = { id: Number(prof.id), email, nome: g.nome };
  }
  const clinica = clinicas[0];
  return {
    clinica, clinicas, pessoas,
    paciente: async (quem, onde = clinica) => (await um(`INSERT INTO pacientes (nome, telefone, clinica_id) VALUES ($1, '(11) 98888-7777', $2) RETURNING id`, [quem, onde])).id,
    /** Consulta de hoje que já começou (perto da meia-noite, a do começo do dia). */
    consulta: async (pacienteId, prof, valor, procedimento, minutos = 60) => Number((await um(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status, valor, valor_final)
      VALUES ($1, $2, $3, greatest(date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo', now() - make_interval(mins => $6::int)), 30, $5, 'agendado', $4::numeric, $4::numeric) RETURNING id`,
    [pacienteId, clinica, prof, valor, procedimento, minutos])).id),
    apagar: () => apagarRede(nome),
  };
}

/** Clica no botão que está dentro da linha (ou cartão) com aquele texto. */
async function clicarEm(p, trecho, rotulo, caixa = 'li') {
  const alvo = await ate(async () => (await p.evaluateHandle((t, r, s) => {
    const limpo = (v) => (v || '').replace(/\s+/g, ' ').trim();
    const visivel = (el) => { const c = el.getBoundingClientRect(); return c.width > 0 && c.height > 0; };
    const linhas = [...document.querySelectorAll(s)].filter((l) => visivel(l) && limpo(l.innerText).includes(t));
    for (const linha of linhas.sort((a, b) => a.innerText.length - b.innerText.length)) {
      const botao = [...linha.querySelectorAll('button, a')].find((b) => visivel(b) && !b.disabled && (r === null || limpo(b.innerText) === r || b.getAttribute('aria-label') === r));
      if (botao) return botao;
    }
    return null;
  }, trecho, rotulo, caixa)).asElement(), { tempo: 9000 });
  if (!alvo) throw new Error(`não achei "${rotulo ?? 'botão'}" na linha de "${trecho}": ${(await lido(p)).slice(-500)}`);
  await alvo.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.click(); });
}

/** O campo com aquele nome: aria-label, placeholder ou o rótulo em cima dele. O último da tela é o do popup de cima. */
async function acharCampo(p, rotulo) {
  const campo = await ate(async () => (await p.evaluateHandle((r) => {
    const visivel = (el) => { const c = el.getBoundingClientRect(); return c.width > 0 && c.height > 0; };
    const limpo = (t) => (t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const campos = [...document.querySelectorAll('input, textarea')].filter((i) => visivel(i) && !i.disabled);
    return campos.filter((i) => i.getAttribute('aria-label') === r || i.placeholder === r || limpo(i.closest('label')?.querySelector('span')?.innerText) === r).pop() || null;
  }, rotulo)).asElement());
  if (!campo) throw new Error(`não achei o campo "${rotulo}"`);
  await campo.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  return campo;
}
/** Escreve no campo com aquele nome, trocando o que estava lá. */
async function escrever(p, rotulo, valor) {
  const campo = await acharCampo(p, rotulo);
  await campo.evaluate((el) => { el.focus(); el.select?.(); });
  await p.keyboard.press('Backspace');
  await campo.type(valor, { delay: 5 });
}
/** Clica no campo e digita, sem apagar nada antes: é o que a pessoa faz. */
async function clicarEDigitar(p, rotulo, valor) {
  const campo = await acharCampo(p, rotulo);
  await campo.click();
  await campo.type(valor, { delay: 5 });
}
/** O que a pessoa enxerga: o elemento está na janela, sem nada por cima. `achar` devolve o elemento, dentro da página. */
const aVista = (p, achar, ...args) => ate(async () => (await p.evaluateHandle(achar, ...args)).asElement()?.evaluate((el) => {
  const c = el.getBoundingClientRect();
  const topo = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
  return Boolean(topo) && (el === topo || el.contains(topo));
}), { tempo: 4000 });
const botaoDoPopup = (rotulo) => [...document.querySelectorAll('[role=dialog] button')].filter((b) => b.innerText.trim() === rotulo).pop();
/** Guarda os endereços por que a página passa sem recarregar: a tela do WhatsApp limpa o dela assim que o lê. */
const guardarRotas = (p) => p.evaluate(() => {
  window.__rotas = [];
  const original = window.history.pushState;
  window.history.pushState = function guardar(...dados) { window.__rotas.push(String(dados[2] ?? '')); return original.apply(this, dados); };
});
/** Os dados com que a tela do WhatsApp foi aberta; null se não foi. */
const conversaAberta = (p) => ate(async () => {
  const rota = (await p.evaluate(() => window.__rotas || [])).find((r) => r.includes('/whatsapp?'));
  return rota ? Object.fromEntries(new URL(rota, 'http://x').searchParams) : null;
});
/** Guarda o que a página manda para a janela de impressão, sem abrir janela. */
const guardarPapel = (p) => p.evaluate(() => {
  window.__papel = '';
  window.open = () => ({ closed: false, close() {}, focus() {}, document: { body: {}, open() { window.__papel = ''; }, write(h) { window.__papel += h; }, close() {} } });
});
const papel = (p) => p.evaluate(() => {
  const folha = new DOMParser().parseFromString(window.__papel || '', 'text/html');
  folha.querySelectorAll('style, script').forEach((e) => e.remove());
  const logo = folha.querySelector('.ortus-clinic-logo')?.dataset.src || '';
  return `${(folha.body.textContent || '').replace(/\s+/g, ' ')} ${logo && `logo:${logo.split('/').pop()}`}`;
});
const DADOS_DA_CLINICA = { nome_clinica: 'Clínica do Papel', cnpj: '12.345.678/0001-90', slogan: 'Odontologia da família', cabecalho_documentos: 'Rua das Flores, 100\n(11) 3333-4444', rodape_documentos: 'Volte sempre' };
const NO_IMPRESSO = ['Clínica do Papel', 'CNPJ 12.345.678/0001-90', 'Odontologia da família', 'Rua das Flores, 100', '(11) 3333-4444', 'Volte sempre', 'logo:logo-1766500000000.png'];
const comDadosDaClinica = async (clinica) => {
  await sql('UPDATE clinicas SET logo_url = $2 WHERE id = $1', [clinica, `clinicas/${clinica}/logo-1766500000000.png`]);
  await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'preferencias', $2::jsonb)
    ON CONFLICT (clinica_id, chave) DO UPDATE SET valor = excluded.valor`, [clinica, JSON.stringify(DADOS_DA_CLINICA)]);
};

/** O último botão visível com aquele texto: o do popup que está por cima. */
async function clicarNoPopup(p, rotulo) {
  const alvo = await ate(async () => (await p.evaluateHandle((r) => {
    const limpo = (v) => (v || '').replace(/\s+/g, ' ').trim();
    return [...document.querySelectorAll('[role=dialog] button')].filter((b) => { const c = b.getBoundingClientRect(); return c.width > 0 && !b.disabled && limpo(b.innerText) === r; }).pop() || null;
  }, rotulo)).asElement(), { tempo: 9000 });
  if (!alvo) throw new Error(`não achei "${rotulo}" no popup: ${(await lido(p)).slice(-500)}`);
  await alvo.click().catch(() => alvo.evaluate((el) => el.click()));
}
const fecharAviso = (p) => clicar(p, 'OK', { seletor: 'button', tempo: 9000 });
const semPopup = (p) => ate(async () => p.evaluate(() => !document.querySelector('[role=dialog]')), { tempo: 9000 });
const cabeNaTela = (p) => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1);

export const grupos = {
  async dinheiro_inicio(nav, ok) {
    const rede = await montarRede('Telas Inicio', { gente: {
      rita: { nome: 'Rita Balcão', cargo: 'Recepcionista', modulos: COM_FICHA },
      davi: { nome: 'Davi Molar', cargo: 'Dentista', modulos: COM_FICHA },
      dora: { nome: 'Dora Canino', cargo: 'Dentista', modulos: COM_FICHA },
      nilo: { nome: 'Nilo Sem Módulo', cargo: 'Auxiliar', modulos: [] },
    } });
    const { davi, dora, rita, nilo } = rede.pessoas;
    const [alfa, beta, gama] = [await rede.paciente('Alfa Inicial'), await rede.paciente('Beta Inicial'), await rede.paciente('Gama Inicial')];
    const c1 = await rede.consulta(alfa, davi.id, 200, 'Limpeza', 90);
    const c2 = await rede.consulta(beta, dora.id, 300, 'Selante', 60);
    const c3 = await rede.consulta(gama, davi.id, 100, 'Polimento', 30);
    const recepcao = await entrar(nav, rita.email);
    const p = recepcao.pagina;
    await irPara(p, '/dashboard');
    ok('quem não atende vê a agenda de todos', await ver(p, 'Alfa Inicial') && await ver(p, 'Beta Inicial'));
    ok('com o nome de quem atende', await ver(p, 'Selante · Dora Canino'), (await lido(p)).slice(0, 900));

    await clicarEm(p, 'Alfa Inicial', null);
    await clicarEm(p, 'Alfa Inicial', 'Concluir');
    ok('concluir pergunta o que aconteceu com o valor', await ver(p, 'O que aconteceu com o valor?'));
    await clicarNoPopup(p, 'Recebido agora');
    await clicarNoPopup(p, 'Concluir');
    ok('recebida inteira: entrou uma vez', Boolean(await ate(async () => { const c = await um('SELECT status, valor_liquido FROM agendamentos WHERE id = $1', [c1]); return c.status === 'concluido' && Number(c.valor_liquido) > 0; })));
    await semPopup(p);

    await clicarEm(p, 'Beta Inicial', null);
    await clicarEm(p, 'Beta Inicial', 'Concluir');
    await ver(p, 'O que aconteceu com o valor?');
    await clicarNoPopup(p, 'Ficou em aberto');
    await clicarNoPopup(p, 'Concluir');
    ok('em aberto: vira conta a receber', Boolean(await ate(async () => (await um('SELECT status FROM agendamentos WHERE id = $1', [c2])).status === 'fiado')));
    await semPopup(p);
    ok('o cartão da paciente mostra o que falta', await ver(p, /Em aberto\s+R\$ 300,00/), (await lido(p)).match(/Em aberto[\s\S]{0,40}/)?.[0]);

    await clicarEm(p, 'Gama Inicial', null);
    await clicarEm(p, 'Gama Inicial', 'Concluir');
    await ver(p, 'O que aconteceu com o valor?');
    await clicarNoPopup(p, 'Recebido agora');
    await escrever(p, 'Valor em PIX', '40');
    ok('receber em parte diz quanto continua em aberto', await ver(p, 'Faltam R$ 60,00, que continuam em aberto.'));
    await clicarNoPopup(p, 'Concluir');
    ok('em parte: 40 no caixa e 60 a receber', Boolean(await ate(async () => {
      const linhas = await sql('SELECT status, valor FROM paciente_debitos WHERE paciente_id = $1 ORDER BY valor', [gama]);
      return linhas.length === 2 && linhas[0].status === 'pago' && Number(linhas[0].valor) === 40 && linhas[1].status === 'pendente' && Number(linhas[1].valor) === 60;
    })), JSON.stringify(await sql('SELECT status, valor FROM paciente_debitos WHERE paciente_id = $1', [gama])));
    await semPopup(p);

    // O que ficou em aberto é recebido dali mesmo, sem sair do Início.
    await clicarEm(p, 'Beta Inicial', null);
    if (!(await ver(p, /Em aberto\s+R\$ 300,00/, 4000))) await clicarEm(p, 'Beta Inicial', null);
    await clicarEm(p, 'Beta Inicial', 'Receber');
    ok('Receber abre a conta', await ver(p, 'Registrar recebimento'));
    await clicarNoPopup(p, 'Receber R$ 300,00');
    ok('a conta foi paga', Boolean(await ate(async () => (await um('SELECT status FROM agendamentos WHERE id = $1', [c2])).status === 'concluido')));
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Escova', 25, 'pendente')`, [gama, rede.clinica]);
    await irPara(p, '/dashboard');
    await clicarEm(p, 'Gama Inicial', null);
    ok('com duas contas, o cartão soma as duas', await ver(p, /Em aberto\s+R\$ 85,00/), (await lido(p)).match(/Em aberto[\s\S]{0,40}/)?.[0]);
    await clicarEm(p, 'Gama Inicial', 'Receber');
    ok('e Receber mostra a lista para escolher', await ver(p, 'R$ 85,00 em aberto'));
    await clicarEm(p, 'Escova', 'Receber', '[role=dialog] div.divide-y > div');
    await clicarNoPopup(p, 'Receber R$ 25,00');
    ok('recebe a escolhida e a outra continua', Boolean(await ate(async () => { const d = await sql(`SELECT valor FROM paciente_debitos WHERE paciente_id = $1 AND status = 'pendente'`, [gama]); return d.length === 1 && Number(d[0].valor) === 60; })));
    ok('nenhum erro de página', recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar();

    const dentista = await entrar(nav, davi.email);
    await irPara(dentista.pagina, '/dashboard');
    ok('quem atende vê a sua agenda', await ver(dentista.pagina, 'Alfa Inicial'));
    ok('e não a dos outros', !(await lido(dentista.pagina)).includes('Beta Inicial'));
    await dentista.fechar();

    const auxiliar = await entrar(nav, nilo.email);
    await irPara(auxiliar.pagina, '/dashboard');
    await ver(auxiliar.pagina, 'Alfa Inicial');
    await clicarEm(auxiliar.pagina, 'Alfa Inicial', null);
    await esperar(1500);
    const semModulo = await lido(auxiliar.pagina);
    ok('sem módulo não há Concluir, Receber, Novo agendamento nem valores', !/\n(Concluir|Receber|Novo agendamento)\n/.test(semModulo) && !/Em aberto\s+R\$/.test(semModulo) && !semModulo.includes('R$ 200,00'), semModulo.slice(0, 900));
    ok('e a alergia não é dada como "nenhuma"', !semModulo.includes('Nenhuma registrada'));
    await auxiliar.fechar();
    ok('a consulta em parte não ficou aberta', (await um('SELECT status FROM agendamentos WHERE id = $1', [c3])).status === 'concluido');
    await rede.apagar();
  },

  async dinheiro_orcamento(nav, ok) {
    const rede = await montarRede('Telas Orcamento', { gente: { olga: { nome: 'Olga Venda', cargo: 'Dentista responsável', admin: true }, rita: { nome: 'Rita Porta', cargo: 'Recepcionista', modulos: ['agenda', 'orcamentos'] } } });
    const { olga } = rede.pessoas;
    const paciente = await rede.paciente('Delfim Orçado');
    const eu = await entrar(nav, olga.email);
    const p = eu.pagina;
    await irPara(p, '/orcamentos');
    await clicar(p, 'Novo orçamento');
    await ver(p, 'Paciente, procedimentos e validade.');
    await clicar(p, 'Buscar paciente', { exato: false, seletor: '[role=dialog] button' });
    await escrever(p, 'Nome, telefone ou CPF', 'delfim');
    await clicar(p, 'Delfim Orçado', { exato: false, seletor: '[role=option], [role=listbox] button, body > div button' });
    await escrever(p, 'Digite o procedimento', 'Implante');
    await escrever(p, 'Valor unitário', '3000');
    await clicarNoPopup(p, 'Salvar');
    await ver(p, 'Orçamento criado.');
    await fecharAviso(p);
    const orc = await ate(async () => um('SELECT id, valor_total, profissional_id FROM orcamentos WHERE paciente_id = $1', [paciente]));
    ok('quem atende já vem como profissional', Number(orc?.profissional_id) === olga.id, String(orc?.profissional_id));
    ok('o orçamento foi criado uma vez, com o total', Number(orc?.valor_total) === 3000 && (await sql('SELECT id FROM orcamentos WHERE paciente_id = $1', [paciente])).length === 1);
    await clicarNoPopup(p, 'Aprovar');
    ok('aprovar pergunta como o paciente vai pagar', await ver(p, 'Como o paciente vai pagar?'));
    await clicarNoPopup(p, 'Aprovar');
    await ver(p, 'Orçamento aprovado.');
    await fecharAviso(p);
    const debitos = await sql('SELECT valor, status FROM paciente_debitos WHERE paciente_id = $1', [paciente]);
    ok('a dívida nasce uma vez', debitos.length === 1 && Number(debitos[0].valor) === 3000, JSON.stringify(debitos));

    // Consulta do mesmo procedimento marcada com preço: ao concluir, a tela avisa que já está cobrado.
    const consulta = await rede.consulta(paciente, olga.id, 3000, 'Implante');
    await irPara(p, '/dashboard');
    await clicar(p, 'Concluir');
    ok('avisa que o procedimento está no orçamento aprovado', await ver(p, /Implante está no orçamento aprovado em \d{2}\/\d{2}\/\d{4}\. Confira antes de cobrar de novo\./));
    await clicarNoPopup(p, 'Já está no orçamento aprovado');
    await clicarNoPopup(p, 'Concluir');
    ok('a consulta fica com zero e não cobra de novo', Boolean(await ate(async () => { const c = await um('SELECT status, valor_final FROM agendamentos WHERE id = $1', [consulta]); return c.status === 'concluido' && Number(c.valor_final) === 0; })));
    ok('o paciente continua devendo o orçamento uma vez', Number((await um(`SELECT coalesce(sum(valor), 0) AS s FROM paciente_debitos WHERE paciente_id = $1 AND status = 'pendente'`, [paciente])).s) === 3000);
    await semPopup(p);

    // Outra consulta igual, com preço: pode ser outra sessão do mesmo tratamento ou um procedimento novo. A tela conta que ele já foi atendido.
    await rede.consulta(paciente, olga.id, 3000, 'Implante', 30);
    await irPara(p, '/dashboard');
    await clicar(p, 'Concluir');
    ok('na vez seguinte, diz que o tratamento já teve consulta atendida', await ver(p, 'Uma consulta deste tratamento já foi atendida: se esta é outra sessão dele, não cobre de novo.'));
    await clicarNoPopup(p, 'Cancelar');
    await semPopup(p);

    // Consulta marcada que contava com o orçamento: ao desfazer, a tela diz qual ficou sem preço.
    const tratamento = await um('SELECT id, status FROM paciente_tratamentos WHERE orcamento_id = $1', [orc.id]);
    await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, procedimento, status, valor, valor_final, orcamento_id, tratamento_id) VALUES ($1, $2, $3, '2031-05-20 14:30:00-03', 'Implante', 'agendado', 0, 0, $4, $5)`, [paciente, rede.clinica, olga.id, orc.id, tratamento.id]);
    await irPara(p, '/orcamentos');
    await clicar(p, 'Lista', { seletor: 'button' });
    await clicar(p, 'Delfim Orçado', { exato: false, seletor: 'td, li button' });
    await clicarNoPopup(p, 'Desfazer aprovação');
    await escrever(p, 'Motivo', 'paciente desistiu');
    await clicarNoPopup(p, 'Desfazer aprovação');
    ok('desfazer diz quanto saiu de A receber', await ver(p, 'R$ 3.000,00 saíram de A receber.'), (await lido(p)).slice(-600));
    ok('e o dia e a hora da consulta que ficou sem preço', await ver(p, '20/05/2031 às 14:30', 4000));
    ok('o tratamento que já teve consulta atendida continua na ficha, e a tela diz', tratamento.status === 'planejado' && await ver(p, '1 tratamento já começado continua na ficha, sem cobrança.', 4000)
      && (await um('SELECT status FROM paciente_tratamentos WHERE id = $1', [tratamento.id])).status === 'andamento', (await lido(p)).slice(-600));
    await fecharAviso(p);
    ok('nada ficou a receber', (await sql(`SELECT id FROM paciente_debitos WHERE paciente_id = $1 AND status = 'pendente'`, [paciente])).length === 0);
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar();

    const recepcao = await entrar(nav, rede.pessoas.rita.email);
    await irPara(recepcao.pagina, '/orcamentos');
    await clicar(recepcao.pagina, 'Novo orçamento');
    await ver(recepcao.pagina, 'Paciente, procedimentos e validade.');
    ok('a recepção escolhe o dentista, não vem como profissional', await ver(recepcao.pagina, 'Sem profissional') && recepcao.erros.length === 0, recepcao.erros[0]);
    await recepcao.fechar();
    await rede.apagar();
  },

  // Dinheiro digitado como no resto do Ortus, o motivo da recusa à vista e o impresso com os dados da clínica.
  async dinheiro_editor(nav, ok) {
    const rede = await montarRede('Telas Editor', { gente: { nara: { nome: 'Nara Caneta', cargo: 'Dentista responsável', admin: true } } });
    await comDadosDaClinica(rede.clinica);
    const paciente = await rede.paciente('Nina Milhar');
    const eu = await entrar(nav, rede.pessoas.nara.email, { janela: { width: 1366, height: 650 } });
    const p = eu.pagina;
    await irPara(p, '/orcamentos');
    await clicar(p, 'Novo orçamento');
    await ver(p, 'Paciente, procedimentos e validade.');
    await clicar(p, 'Buscar paciente', { exato: false, seletor: '[role=dialog] button' });
    await escrever(p, 'Nome, telefone ou CPF', 'nina');
    await clicar(p, 'Nina Milhar', { exato: false, seletor: '[role=option], [role=listbox] button, body > div button' });
    await escrever(p, 'Digite o procedimento', 'Canal');
    await clicarEDigitar(p, 'Valor unitário', '1.250,50');
    await clicarEDigitar(p, 'Quantidade', '3');
    ok('ponto de milhar e quantidade valem o que está escrito', await ver(p, 'Total R$ 3.751,50'), (await lido(p)).match(/Subtotal[^\n]*/)?.[0]);
    await escrever(p, 'Desconto (R$)', 'mil');
    await clicarNoPopup(p, 'Salvar');
    ok('desconto que não é um número é dito, não vira zero', await ver(p, 'Confira o desconto'));
    await escrever(p, 'Desconto (R$)', '1.000,00');
    await clicarNoPopup(p, 'Salvar');
    await ver(p, 'Orçamento criado.');
    await fecharAviso(p);
    const orc = await um('SELECT id, valor_total, desconto FROM orcamentos WHERE paciente_id = $1', [paciente]);
    const item = await um('SELECT quantidade, valor_unitario, valor_total FROM orcamento_itens WHERE orcamento_id = $1', [orc.id]);
    ok('e é isso que fica gravado', [orc.valor_total, orc.desconto, item.quantidade, item.valor_unitario, item.valor_total].map(Number).join(' ') === '2751.5 1000 3 1250.5 3751.5', JSON.stringify([orc, item]));

    // Muitos procedimentos: o que nasce no fim da parte que rola tem de vir para a vista.
    await sql(`INSERT INTO orcamento_itens (id, orcamento_id, clinica_id, procedimento, quantidade, valor_unitario, valor_total, ordem)
      SELECT gen_random_uuid(), $1, $2, 'Procedimento ' || n, 1, 10, 10, n FROM generate_series(1, 9) n`, [orc.id, rede.clinica]);
    await sql('UPDATE orcamentos SET valor_total = valor_total + 90 WHERE id = $1', [orc.id]);
    await irPara(p, '/orcamentos');
    await clicar(p, 'Lista', { seletor: 'button' });
    await clicar(p, 'Nina Milhar', { exato: false, seletor: 'td, li button' });
    await ver(p, 'Procedimento 9');
    await clicarNoPopup(p, 'Recusado');
    const campoDoMotivo = () => [...document.querySelectorAll('[role=dialog] input')].find((i) => /achou caro/.test(i.placeholder));
    ok('Recusado: o motivo aparece na hora, com o cursor nele', await aVista(p, campoDoMotivo) && await aVista(p, botaoDoPopup, 'Confirmar recusa') && await p.evaluate(() => /achou caro/.test(document.activeElement?.placeholder || '')));
    await p.evaluate(() => document.querySelector('[role=dialog] .overflow-y-auto')?.scrollTo(0, 0));
    await clicarNoPopup(p, 'Recusado');
    ok('tocar de novo, depois de rolar, traz de volta', await aVista(p, campoDoMotivo));

    await guardarPapel(p);
    await clicarNoPopup(p, 'Imprimir');
    const folha = (await papel(p)).replace(/\u00a0/g, ' ');
    ok('o orçamento impresso leva o cabeçalho, o CNPJ, a logo e o rodapé da clínica', NO_IMPRESSO.every((x) => folha.includes(x)), NO_IMPRESSO.filter((x) => !folha.includes(x)).join(', '));
    ok('com o total e a validade', folha.includes('R$ 2.841,50') && folha.includes('Este orçamento vale até a data indicada'), folha.slice(0, 400));

    await clicarNoPopup(p, 'Editar');
    await ver(p, 'Editar orçamento');
    await clicarNoPopup(p, 'Adicionar');
    ok('Adicionar: a linha nova vem para a vista, com o cursor nela', await aVista(p, () => [...document.querySelectorAll('[role=dialog] [aria-label="Valor unitário"]')].pop())
      && Boolean(await ate(async () => p.evaluate(() => { const linha = [...document.querySelectorAll('[role=dialog] [aria-label="Valor unitário"]')].pop().closest('.grid'); return linha.contains(document.activeElement); }), { tempo: 4000 })));
    await escrever(p, 'Valor unitário', '50');
    await p.evaluate(() => document.querySelector('[role=dialog] .overflow-y-auto')?.scrollTo(0, 0));
    await clicarNoPopup(p, 'Salvar');
    ok('item com valor e sem procedimento não some calado: a frase aparece à vista', await aVista(p, () => [...document.querySelectorAll('[role=dialog] [role=alert]')].find((e) => /Escolha o procedimento do item de/.test(e.innerText))), (await lido(p)).slice(-500));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar();
    await rede.apagar();
  },

  // Conversar pelo WhatsApp do Ortus tira a pessoa da tela: ao voltar, o registro do contato abre sozinho.
  async dinheiro_contato(nav, ok) {
    const rede = await montarRede('Telas Contato', { gente: { vera: { nome: 'Vera Venda', cargo: 'Comercial', modulos: COM_FICHA }, soorc: { nome: 'Sônia Só Orçamento', cargo: 'Comercial', modulos: ['orcamentos'] } } });
    const [ivo, lia] = [await rede.paciente('Ivo Parado'), await rede.paciente('Lia Parada')];
    for (const pac of [ivo, lia]) {
      await sql(`INSERT INTO orcamentos (clinica_id, paciente_id, status, valor_total, created_at, status_desde, enviado_em) VALUES ($1, $2, 'enviado', 500, now() - interval '20 days', now() - interval '20 days', now() - interval '20 days')`, [rede.clinica, pac]);
    }
    const contatos = async (pac) => sql('SELECT canal, motivo, resumo, orcamento_id FROM orcamento_contatos WHERE paciente_id = $1', [pac]);
    const eu = await entrar(nav, rede.pessoas.vera.email);
    const p = eu.pagina;
    const abrirOportunidades = async () => { await irPara(p, '/orcamentos'); await clicar(p, 'Oportunidades', { exato: false, seletor: 'button' }); };
    await abrirOportunidades();
    await guardarRotas(p);
    await clicarEm(p, 'Ivo Parado', 'WhatsApp', 'section > div > div');
    const conversa = await conversaAberta(p);
    ok('a conversa abre no WhatsApp do Ortus, com a mensagem pronta', conversa?.paciente === ivo && conversa.clinica === String(rede.clinica) && /orçamento/.test(conversa.texto || ''), JSON.stringify(conversa));
    await irPara(p, '/orcamentos');
    ok('ao voltar, o registro do contato abre sozinho', await ver(p, 'Você abriu a conversa no WhatsApp.') && await ver(p, 'Ivo Parado · Orçamento'), (await lido(p)).slice(-500));
    await escrever(p, 'O que foi conversado', 'Vai falar com a esposa');
    await clicarNoPopup(p, 'Registrar');
    await ver(p, 'Contato registrado.');
    await fecharAviso(p);
    const [contato] = await contatos(ivo);
    ok('e fica registrado como WhatsApp, no orçamento dele', contato?.canal === 'whatsapp' && contato.motivo === 'orcamento' && contato.resumo === 'Vai falar com a esposa' && Boolean(contato.orcamento_id), JSON.stringify(contato));
    await clicar(p, 'Oportunidades', { exato: false, seletor: 'button' });
    ok('quem foi contatado sai da lista, e o outro continua', await ver(p, 'Lia Parada') && Boolean(await ate(async () => !(await lido(p)).includes('Ivo Parado'))));

    // Não falou: cancelar não registra nada nem volta a perguntar.
    await guardarRotas(p);
    await clicarEm(p, 'Lia Parada', 'WhatsApp', 'section > div > div');
    await conversaAberta(p);
    await irPara(p, '/orcamentos');
    await ver(p, 'Lia Parada · Orçamento');
    await clicarNoPopup(p, 'Cancelar');
    await semPopup(p);
    await irPara(p, '/orcamentos');
    await ver(p, 'Funil comercial');
    await esperar(1200);
    ok('cancelado: não pergunta de novo nem registra', !(await lido(p)).includes('Você abriu a conversa') && (await contatos(lia)).length === 0);
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar();

    // Quem não abre a tela do WhatsApp do Ortus conversa pelo aparelho, e o registro abre ali mesmo.
    const outra = await entrar(nav, rede.pessoas.soorc.email);
    const q = outra.pagina;
    await irPara(q, '/orcamentos');
    await clicar(q, 'Oportunidades', { exato: false, seletor: 'button' });
    await ver(q, 'Lia Parada');
    await q.evaluate(() => { window.__abriu = ''; window.open = (url) => { window.__abriu = String(url); return { opener: null }; }; });
    await clicarEm(q, 'Lia Parada', 'WhatsApp', 'section > div > div');
    ok('sem acesso à tela, a conversa abre no aparelho', Boolean(await ate(async () => /^https:\/\/wa\.me\/55/.test(await q.evaluate(() => window.__abriu)))) && new URL(q.url()).pathname === '/orcamentos', q.url());
    ok('e o registro abre na hora', await ver(q, 'O que foi conversado'));
    await outra.fechar();
    await rede.apagar();
  },

  async dinheiro_receber(nav, ok) {
    const rede = await montarRede('Telas Receber', { gente: { gil: { nome: 'Gil Caixa', cargo: 'Financeiro', modulos: ['financeiro', 'inteligencia'] }, dina: { nome: 'Dina Dente', cargo: 'Dentista', modulos: COM_FICHA } } });
    const paciente = await rede.paciente('Épico Devedor');
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status, created_at) VALUES ($1, $2, 'Aparelho', 1000, 'pendente', now() - interval '40 days')`, [paciente, rede.clinica]);
    const eu = await entrar(nav, rede.pessoas.gil.email);
    const p = eu.pagina;
    await irPara(p, '/financeiro');
    ok('dívida de outro mês está em A receber', await ver(p, /A receber\s+R\$ 1\.000,00\s+R\$ 1\.000,00 vencido/), (await lido(p)).slice(0, 700));
    await clicar(p, 'A receber', { seletor: 'button' });
    await escrever(p, 'Buscar paciente', 'epico');
    ok('a busca não olha acento', await ver(p, 'Épico Devedor'));
    await clicarEm(p, 'Épico Devedor', null);
    await clicarEm(p, 'Aparelho', 'Receber', 'li, div.divide-y > div');
    await ver(p, 'Registrar recebimento');
    await escrever(p, 'Valor em PIX', '1.500');
    ok('não deixa receber mais do que falta', await ver(p, 'Passa R$ 500,00 do que está em aberto.'));
    await escrever(p, 'Valor em PIX', '333,34');
    await clicarNoPopup(p, 'Receber R$ 333,34');
    ok('diz quanto entrou e quanto falta', await ver(p, 'Recebidos R$ 333,34. Faltam R$ 666,66.'));
    ok('a lista mostra o que falta', await ver(p, 'de R$ 1.000,00'));

    await clicarEm(p, 'Aparelho', 'Mais opções', 'li, div.divide-y > div');
    await clicar(p, 'Parcelar', { seletor: 'button, [role=menuitem]' });
    await ver(p, 'Primeiro vencimento');
    await clicarNoPopup(p, 'Parcelar');
    await ver(p, 'Dividido em 2 parcelas.');
    const parcelas = await sql(`SELECT valor FROM paciente_debitos WHERE paciente_id = $1 AND status = 'pendente'`, [paciente]);
    ok('as parcelas fecham em centavos', parcelas.length === 2 && Math.round(parcelas.reduce((s, x) => s + Number(x.valor), 0) * 100) === 66666, JSON.stringify(parcelas));

    await clicar(p, 'Caixa', { seletor: 'button' });
    ok('o recebido está nas entradas do mês', await ver(p, /Entradas\s+R\$ 333,34/));
    await clicarEm(p, 'Épico Devedor - Aparelho', 'Mais opções');
    await clicar(p, 'Desfazer recebimento', { seletor: 'button, [role=menuitem]' });
    await escrever(p, 'Motivo', 'cartão recusado');
    await clicarNoPopup(p, 'Desfazer recebimento');
    ok('desfeito: sai do caixa', await ver(p, /Entradas\s+R\$ 0,00/));
    await clicar(p, 'A receber', { seletor: 'button' });
    await clicarEm(p, 'Épico Devedor', null);
    ok('e volta a receber com quem desfez e o motivo', await ver(p, /Recebimento desfeito em \d{2}\/\d{2}\/\d{4} por Gil Caixa: cartão recusado/), (await lido(p)).slice(-700));

    // Conta a pagar: vence num dia, sai do caixa no dia em que é paga.
    await clicar(p, 'Caixa', { seletor: 'button' });
    await sql(`INSERT INTO despesas (clinica_id, descricao, valor, data, categoria, tipo, status) VALUES ($1, 'Conta de luz', 321.5, current_date - 40, 'Contas', 'saida', 'andamento')`, [rede.clinica]);
    await irPara(p, '/financeiro');
    ok('a conta atrasada aparece em A pagar', await ver(p, 'a pagar R$ 321,50'));
    await clicar(p, 'A pagar', { exato: false, seletor: '[role=tab]' });
    await clicarEm(p, 'Conta de luz', 'Marcar como paga');
    await clicarNoPopup(p, 'Marcar como paga');
    ok('paga: entrou nas saídas do mês', await ver(p, /Saídas\s+R\$ 321,50/));
    await clicar(p, 'Extrato', { exato: false, seletor: '[role=tab]' });
    await clicarEm(p, 'Conta de luz', 'Mais opções');
    await clicar(p, 'Cancelar lançamento', { seletor: 'button, [role=menuitem]' });
    await escrever(p, 'Motivo', 'lançada em dobro');
    await clicarNoPopup(p, 'Cancelar lançamento');
    ok('cancelada: sai das saídas', await ver(p, /Saídas\s+R\$ 0,00/));
    await clicar(p, 'Cancelados', { exato: false, seletor: '[role=tab]' });
    ok('e fica em Cancelados com o motivo', await ver(p, 'Motivo: lançada em dobro'));

    // Receita recebida em duas formas, com taxa: corrigir a descrição não refaz a conta do que entrou.
    const kit = await um(`INSERT INTO despesas (clinica_id, descricao, valor, valor_liquido, forma_pagamento, taxa_nome, data, data_pagamento, categoria, tipo, status)
      VALUES ($1, 'Kit de clareamentu', 1000, 973, 'PIX + Crédito 12x', 'PIX + Crédito 12x', current_date, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 'Kits', 'entrada', 'concluido') RETURNING id`, [rede.clinica]);
    await irPara(p, '/financeiro');
    await clicarEm(p, 'Kit de clareamentu', 'Mais opções');
    await clicar(p, 'Editar', { seletor: 'button, [role=menuitem]' });
    ok('editar mostra o que entrou de verdade', await ver(p, 'Entra no caixa: R$ 973,00') && await ver(p, 'Já descontada (PIX + Crédito 12x)'), (await lido(p)).slice(-700));
    await escrever(p, 'Descrição', 'Kit de clareamento');
    await clicar(p, 'Salvar', { exato: false, seletor: '[role=dialog] button[type=submit]' });
    ok('corrigida a descrição, o caixa não muda', await ver(p, /Entradas\s+R\$ 973,00/) && await ver(p, 'Kit de clareamento')
      && await um('SELECT valor_liquido, taxa_nome FROM despesas WHERE id = $1', [kit.id]).then((l) => Number(l.valor_liquido) === 973 && l.taxa_nome === 'PIX + Crédito 12x'), (await lido(p)).slice(0, 700));

    await clicar(p, 'Intervalo', { seletor: 'button' });
    await p.evaluate(() => { const campo = [...document.querySelectorAll('label')].find((l) => l.innerText.trim().startsWith('De'))?.querySelector('input'); campo?.focus(); campo?.select(); });
    await p.keyboard.press('Backspace');
    await p.keyboard.press('Tab');
    ok('sem as duas datas a tela pede o período, sem mostrar zero', await ver(p, 'Escolha as duas datas, com o fim depois do começo.') && (await valorDe(p, 'Entradas')) === '—', String(await valorDe(p, 'Entradas')));

    // A consulta ficou em aberto e o orçamento aprovado cobra o mesmo procedimento: a tela avisa, e o caminho que ela indica funciona.
    const dobro = await rede.paciente('Hugo Dobrado');
    const consulta = await rede.consulta(dobro, rede.pessoas.dina.id, 200, 'Canal', 60);
    await sql(`UPDATE agendamentos SET status = 'fiado' WHERE id = $1`, [consulta]);
    const orc = await um(`INSERT INTO orcamentos (clinica_id, paciente_id, status, valor_total, aprovado_em) VALUES ($1, $2, 'aprovado', 200, now()) RETURNING id`, [rede.clinica, dobro]);
    await sql(`INSERT INTO paciente_tratamentos (paciente_id, clinica_id, procedimento, valor, status, orcamento_id) VALUES ($1, $2, 'Canal', 200, 'planejado', $3)`, [dobro, rede.clinica, orc.id]);
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id) VALUES ($1, $2, 'Orçamento aprovado', 200, 'pendente', $3)`, [dobro, rede.clinica, orc.id]);
    await irPara(p, '/financeiro');
    await clicar(p, 'A receber', { seletor: 'button' });
    await clicarEm(p, 'Hugo Dobrado', null);
    await clicarEm(p, 'Canal', 'Receber', 'li, div.divide-y > div');
    ok('avisa que o orçamento aprovado também cobra', await ver(p, 'Canal também está num orçamento aprovado deste paciente.'), (await lido(p)).slice(-600));
    await clicarNoPopup(p, 'Cancelar');
    await clicarEm(p, 'Canal', 'Mais opções', 'li, div.divide-y > div');
    await clicar(p, 'Cancelar cobrança', { seletor: 'button, [role=menuitem]' });
    await escrever(p, 'Motivo', 'cobrada no orçamento');
    await clicarNoPopup(p, 'Cancelar cobrança');
    ok('cancelada por ali: só o orçamento continua a receber', Boolean(await ate(async () => (await um('SELECT status FROM agendamentos WHERE id = $1', [consulta])).status !== 'fiado')) && await ver(p, 'Orçamento aprovado'), JSON.stringify(await um('SELECT status, valor_final FROM agendamentos WHERE id = $1', [consulta])));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar();
    await rede.apagar();
  },

  async dinheiro_comissao(nav, ok) {
    const rede = await montarRede('Telas Comissao', { gente: { alma: { nome: 'Alma Chefe', cargo: 'Dentista responsável', admin: true }, beto: { nome: 'Beto Broca', cargo: 'Dentista', modulos: COM_FICHA }, gina: { nome: 'Gina Conta', cargo: 'Financeiro', modulos: ['financeiro'] } } });
    const { alma, beto, gina } = rede.pessoas;
    await sql(`INSERT INTO comissoes_regras (profissional_id, clinica_id, gatilho, tipo, valor, ativo) VALUES ($1, $2, 'debito_recebido', 'percentual', 30, true)`, [beto.id, rede.clinica]);
    const paciente = await rede.paciente('Fausto Comissionado');
    const consulta = await rede.consulta(paciente, beto.id, 1000, 'Faceta');
    const eu = await entrar(nav, alma.email);
    const p = eu.pagina;
    await irPara(p, '/dashboard');
    await ver(p, 'Fausto Comissionado');
    await clicar(p, 'Concluir');
    await ver(p, 'O que aconteceu com o valor?');
    await clicarNoPopup(p, 'Recebido agora');
    await clicarNoPopup(p, 'Concluir');
    await ate(async () => (await um('SELECT status FROM agendamentos WHERE id = $1', [consulta])).status === 'concluido');
    const liquido = Number((await um('SELECT valor_liquido FROM agendamentos WHERE id = $1', [consulta])).valor_liquido);
    const esperada = Math.round(liquido * 30) / 100;
    const lancada = await sql('SELECT valor_comissao FROM comissoes_lancamentos WHERE clinica_id = $1', [rede.clinica]);
    ok('o recebimento lança a comissão uma vez, sobre o que entrou', lancada.length === 1 && Number(lancada[0].valor_comissao) === esperada, JSON.stringify([liquido, lancada]));

    const financeiro = await entrar(nav, gina.email);
    await irPara(financeiro.pagina, '/financeiro');
    await clicar(financeiro.pagina, 'Comissões', { seletor: 'button' });
    ok('quem cuida do Financeiro vê a comissão', await ver(financeiro.pagina, 'Beto Broca'));
    ok('mas só o administrador marca como paga', await ver(financeiro.pagina, 'Quem marca comissão como paga é o administrador da clínica.') && !(await lido(financeiro.pagina)).includes('Marcar como paga'));
    await financeiro.fechar();

    await irPara(p, '/financeiro');
    await clicar(p, 'Comissões', { seletor: 'button' });
    await clicarEm(p, 'Beto Broca', 'Marcar como paga', 'section');
    await clicarNoPopup(p, 'Marcar como paga');
    ok('ao pagar, oferece lançar a despesa com o valor certo', await ver(p, `Lançar também a despesa de ${reais(esperada)} no caixa?`), (await lido(p)).slice(-400));
    await clicar(p, 'Lançar despesa', { seletor: 'button' });
    await ver(p, 'Novo lançamento');
    await clicar(p, 'Salvar', { exato: false, seletor: '[role=dialog] button[type=submit]' });
    ok('a despesa entrou uma vez', Boolean(await ate(async () => { const d = await sql(`SELECT valor, status FROM despesas WHERE clinica_id = $1`, [rede.clinica]); return d.length === 1 && Number(d[0].valor) === esperada && d[0].status === 'concluido'; })));
    ok('a comissão está paga', (await um('SELECT status FROM comissoes_lancamentos WHERE clinica_id = $1', [rede.clinica])).status === 'pago');

    // O recebimento foi desfeito depois de a comissão ser paga: o acerto está a pagar, e a paga não volta por cima dele.
    await sql(`UPDATE agendamentos SET status = 'fiado', estornado_em = now(), estorno_motivo = 'cartão recusado' WHERE id = $1`, [consulta]);
    await irPara(p, '/financeiro');
    await clicar(p, 'Comissões', { seletor: 'button' });
    await clicar(p, 'Pagas', { seletor: 'button' });
    await clicarEm(p, 'Beto Broca', null, 'section');
    await clicarEm(p, 'Faceta', 'Mais opções');
    await clicar(p, 'Voltar para "A pagar"', { seletor: 'button, [role=menuitem]' });
    ok('comissão com acerto a pagar não volta para "A pagar"', await ver(p, 'Esta comissão já tem um acerto a pagar.') && (await sql(`SELECT id FROM comissoes_lancamentos WHERE clinica_id = $1 AND status = 'pendente'`, [rede.clinica])).length === 1, (await lido(p)).slice(-400));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar();
    await rede.apagar();
  },

  async dinheiro_relatorios(nav, ok) {
    const rede = await montarRede('Telas Relatorio', { unidades: ['Telas Relatorio Um', 'Telas Relatorio Dois'], gente: { iara: { nome: 'Iara Soma', cargo: 'Dentista responsável', admin: true }, nilo: { nome: 'Nilo Desligado', cargo: 'Dentista', modulos: COM_FICHA } } });
    const { iara, nilo } = rede.pessoas;
    const [a, b] = rede.clinicas;
    const [pa, pb] = [await rede.paciente('Hugo Um', a), await rede.paciente('Hugo Dois', b)];
    // Mais de mil recebimentos numa unidade: o banco entrega mil por vez.
    await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, data_pagamento, procedimento, status, valor, valor_final, valor_bruto, valor_liquido)
      SELECT $1, $2, $3, now(), now(), 'Lote', 'concluido', 10.1, 10.1, 10.1, 9.8 FROM generate_series(1, 1100)`, [pa, a, iara.id]);
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, valor_liquido, status, data_pagamento) VALUES ($1, $2, 'Canal', 500.05, 500.05, 'pago', now())`, [pb, b]);
    await sql(`INSERT INTO despesas (clinica_id, descricao, valor, data, data_pagamento, categoria, tipo, status) VALUES ($1, 'Aluguel', 700, current_date, current_date, 'Aluguel', 'saida', 'concluido'), ($2, 'Material', 80.5, current_date, current_date, 'Material', 'saida', 'concluido')`, [a, b]);
    await sql(`INSERT INTO metas_vendas (clinica_id, mes, valor) VALUES ($1, date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')::date, 50000)`, [a]);
    const eu = await entrar(nav, iara.email);
    const p = eu.pagina;
    const lerDuas = async (unidade, entradas, resultado) => {
      await escolherUnidade(p, unidade);
      await irPara(p, '/financeiro');
      ok(`${unidade}: entradas e resultado no Financeiro`, Boolean(await ate(async () => (await valorDe(p, 'Entradas')) === reais(entradas) && (await valorDe(p, 'Resultado')) === reais(resultado))), `${await valorDe(p, 'Entradas')} / ${await valorDe(p, 'Resultado')}`);
      ok(`${unidade}: o cartão da meta mostra o mesmo caixa`, Boolean(await ate(async () => (await valorDe(p, 'Entrou no caixa')) === reais(entradas))), String(await valorDe(p, 'Entrou no caixa')));
      await irPara(p, '/relatorios');
      await clicar(p, 'Faturamento', { exato: false, seletor: 'button' });
      ok(`${unidade}: Relatórios dá o mesmo número`, Boolean(await ate(async () => (await naTabela(p, 'Entrou no caixa')) === reais(entradas) && (await naTabela(p, 'Resultado')) === reais(resultado))), `${await naTabela(p, 'Entrou no caixa')} / ${await naTabela(p, 'Resultado')}`);
    };
    const [ea, eb] = [1100 * 9.8, 500.05];
    await lerDuas('Telas Relatorio Um', ea, ea - 700);
    await lerDuas('Telas Relatorio Dois', eb, eb - 80.5);
    await lerDuas('Todas as clínicas', ea + eb, ea + eb - 780.5);
    await irPara(p, '/financeiro');
    ok('em "Todas" a meta diz que só uma clínica tem', await ver(p, /na clínica que tem meta/));
    ok('e cada linha diz a unidade', await ver(p, 'Telas Relatorio Dois'));

    // A meta de quem teve a conta desligada no meio do mês continua podendo ser tirada.
    const metaDoNilo = async () => (await sql('SELECT valor FROM metas_vendas WHERE clinica_id = $1 AND profissional_id = $2', [a, nilo.id])).length;
    await sql(`INSERT INTO metas_vendas (clinica_id, mes, valor, profissional_id) VALUES ($1, date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')::date, 1000, $2)`, [a, nilo.id]);
    await sql('UPDATE profissionais SET ativo = false WHERE id = $1', [nilo.id]);
    await escolherUnidade(p, 'Telas Relatorio Um');
    await irPara(p, '/financeiro');
    await clicar(p, 'Editar meta', { seletor: 'button' });
    await ver(p, 'Campo vazio tira a meta.');
    await escrever(p, 'Meta de Nilo Desligado', ' ');
    await clicarNoPopup(p, 'Salvar');
    ok('conta desligada: a meta que ficou pode ser tirada', Boolean(await ate(async () => (await metaDoNilo()) === 0)), String(await metaDoNilo()));
    await fecharAviso(p);
    await semPopup(p);
    await clicar(p, 'Editar meta', { seletor: 'button' });
    await ver(p, 'Campo vazio tira a meta.');
    await escrever(p, 'Meta da clínica (R$)', '10.000');
    await clicarNoPopup(p, 'Salvar');
    ok('meta escrita com ponto de milhar vale o que está escrito', Boolean(await ate(async () => Number((await um('SELECT valor FROM metas_vendas WHERE clinica_id = $1 AND profissional_id IS NULL', [a])).valor) === 10000)), JSON.stringify(await sql('SELECT valor FROM metas_vendas WHERE clinica_id = $1', [a])));
    await fecharAviso(p);

    // A lista de relatórios diz o que é cada número; Comparar só aparece onde muda alguma coisa; o PDF leva os dados da clínica.
    await comDadosDaClinica(a);
    await irPara(p, '/relatorios');
    const temComparar = () => p.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Comparar'));
    ok('o número ao lado de Produção por profissional diz que é o ticket médio', await ver(p, 'Produção por profissional · ticket médio'));
    ok('Comparar está na lista', await temComparar());
    await clicar(p, 'Faturamento', { exato: false, seletor: 'button' });
    await ver(p, 'Entrou no caixa');
    ok('e não dentro de um relatório, onde não mudaria nada', !(await temComparar()));
    await guardarPapel(p);
    await clicar(p, 'Imprimir ou salvar em PDF', { seletor: 'button' });
    const folha = await papel(p);
    ok('o PDF leva o cabeçalho da clínica e a unidade do relatório', NO_IMPRESSO.every((x) => folha.includes(x)) && folha.includes('Telas Relatorio Um'), NO_IMPRESSO.filter((x) => !folha.includes(x)).join(', ') || folha.slice(0, 400));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar();
    await rede.apagar();
  },

  // Paciente que veio de outra unidade com dívida lá: quem recebe sabe em que caixa o dinheiro entra. E o WhatsApp do cartão.
  async dinheiro_unidades(nav, ok) {
    const rede = await montarRede('Telas Mudanca', { unidades: ['Unidade Antiga', 'Unidade Nova'], gente: {
      rosa: { nome: 'Rosa Nova', cargo: 'Recepcionista', modulos: COM_FICHA, so: [1] },
      caio: { nome: 'Caio Chefe', cargo: 'Dentista responsável', admin: true },
      fabio: { nome: 'Fábio Antigo', cargo: 'Financeiro', modulos: ['financeiro'], so: [0] },
    } });
    const [antiga, nova] = rede.clinicas;
    const paciente = await rede.paciente('Tadeu Mudado', nova);
    await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status, valor, valor_final)
      VALUES ($1, $2, $3, date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo' + interval '20 hours', 30, 'Retorno', 'agendado', 0, 0)`, [paciente, nova, rede.pessoas.caio.id]);
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Limpeza', 70.59, 'pendente')`, [paciente, antiga]);
    const linkDoZap = (p) => ate(async () => p.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.innerText.trim() === 'WhatsApp' && a.getBoundingClientRect().width > 0)?.getAttribute('href')));
    const abrirCartao = async (p) => { await irPara(p, '/dashboard'); await ver(p, 'Tadeu Mudado'); if (!(await ver(p, /Em aberto\s+R\$/, 3000))) await clicarEm(p, 'Tadeu Mudado', null); await ver(p, /Em aberto\s+R\$/); };

    const recepcao = await entrar(nav, rede.pessoas.rosa.email);
    const p = recepcao.pagina;
    await abrirCartao(p);
    ok('sem o WhatsApp do Ortus ligado, a conversa abre no aparelho só com a saudação', Boolean(await ate(async () => { const l = decodeURIComponent(await linkDoZap(p) || ''); return /^https:\/\/wa\.me\/5511988887777\?text=/.test(l) && l.includes('Tadeu') && !/comparecer/i.test(l); })), await linkDoZap(p));
    await clicarEm(p, 'Tadeu Mudado', 'Receber');
    ok('conta de outra unidade: a tela diz em que caixa entra', await ver(p, 'Conta de outra unidade: o valor entra no caixa de lá.'), (await lido(p)).slice(-500));
    await clicarNoPopup(p, 'Cancelar');
    await semPopup(p);
    await recepcao.fechar();

    // Quem trabalha nas duas vê o nome da unidade, e só na conta que é de lá.
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Escova', 25, 'pendente')`, [paciente, nova]);
    const chefe = await entrar(nav, rede.pessoas.caio.email);
    const c = chefe.pagina;
    // Como se o WhatsApp da clínica estivesse conectado ao Ortus.
    await c.evaluateOnNewDocument(() => {
      const original = window.fetch;
      window.fetch = (url, opcoes) => (String(url?.url || url).includes('/api/whatsapp?')
        ? Promise.resolve(new Response(JSON.stringify({ configurado: true, modo: 'servidor', status: 'conectado', podeConversar: true, podeConectar: true }), { headers: { 'content-type': 'application/json' } }))
        : original.call(window, url, opcoes));
    });
    await escolherUnidade(c, 'Unidade Nova');
    await abrirCartao(c);
    ok('conectado, a conversa abre dentro do Ortus, com a saudação', Boolean(await ate(async () => { const u = new URL(await linkDoZap(c), 'http://x'); return u.pathname === '/whatsapp' && u.searchParams.get('paciente') === paciente && u.searchParams.get('clinica') === String(nova) && /Tadeu/.test(u.searchParams.get('texto') || '') && !/comparecer/i.test(u.searchParams.get('texto')); })), await linkDoZap(c));
    await clicarEm(c, 'Tadeu Mudado', 'Receber');
    ok('com o nome da unidade, para quem a conhece', await ver(c, 'Conta da unidade Unidade Antiga: o valor entra no caixa de lá.'), (await lido(c)).slice(-600));
    ok('e só na conta que é de lá', (await lido(c)).split('o valor entra no caixa de lá').length === 2);
    await clicarEm(c, 'Limpeza', 'Receber', '[role=dialog] div.divide-y > div');
    await ver(c, 'Registrar recebimento');
    ok('e de novo na hora de receber', Boolean(await ate(async () => (await lido(c)).split('Conta da unidade Unidade Antiga').length === 3)));
    await chefe.fechar();

    // Quem só cuida do dinheiro da unidade antiga vê a conta, mas não o cadastro.
    const antigo = await entrar(nav, rede.pessoas.fabio.email);
    const f = antigo.pagina;
    await irPara(f, '/financeiro');
    await clicar(f, 'A receber', { seletor: 'button' });
    await clicarEm(f, 'Paciente de outra unidade', null);
    ok('a conta que ficou na unidade antiga diz por que não tem nome', await ver(f, 'O cadastro está em outra unidade da rede.') && await ver(f, 'R$ 70,59'), (await lido(f)).slice(-500));
    const erros = [...recepcao.erros, ...chefe.erros, ...antigo.erros];
    ok('nenhum erro de página', erros.length === 0, erros[0]);
    await antigo.fechar();
    await rede.apagar();
  },

  async dinheiro_celular(nav, ok) {
    const rede = await montarRede('Telas Bolso', { gente: { zeca: { nome: 'Zeca Bolso', cargo: 'Dentista responsável', admin: true } } });
    const paciente = await rede.paciente('Kátia de Nome Bem Comprido da Silva Albuquerque');
    await rede.consulta(paciente, rede.pessoas.zeca.id, 1234.56, 'Restauração em resina de quatro faces com pino');
    await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'Tratamento de canal com três raízes e retratamento', 12345.67, 'pendente')`, [paciente, rede.clinica]);
    const eu = await entrar(nav, rede.pessoas.zeca.email, { janela: CELULAR });
    const p = eu.pagina;
    await irPara(p, '/dashboard');
    await ver(p, 'Kátia de Nome');
    await clicar(p, 'Concluir');
    await ver(p, 'O que aconteceu com o valor?');
    await clicarNoPopup(p, 'Recebido agora');
    ok('concluir cabe no celular', await cabeNaTela(p));
    await clicarNoPopup(p, 'Cancelar');
    await semPopup(p);
    await irPara(p, '/financeiro');
    await clicar(p, 'A receber', { seletor: 'button' });
    await clicarEm(p, 'Kátia de Nome', null);
    await clicarEm(p, 'Tratamento de canal', 'Receber', 'li, div.divide-y > div');
    await ver(p, 'Registrar recebimento');
    ok('receber cabe no celular', await cabeNaTela(p));
    await clicarNoPopup(p, 'Cancelar');
    await semPopup(p);
    await irPara(p, '/orcamentos');
    await clicar(p, 'Novo orçamento');
    await ver(p, 'Paciente, procedimentos e validade.');
    ok('o editor de orçamento cabe no celular', await cabeNaTela(p));
    await clicarNoPopup(p, 'Cancelar');
    await semPopup(p);

    // Recusar com muitos procedimentos: o motivo nasce no fim da parte que rola.
    const orc = await um(`INSERT INTO orcamentos (clinica_id, paciente_id, status, valor_total, status_desde) VALUES ($1, $2, 'enviado', 1000, now()) RETURNING id`, [rede.clinica, paciente]);
    await sql(`INSERT INTO orcamento_itens (id, orcamento_id, clinica_id, procedimento, quantidade, valor_unitario, valor_total, ordem)
      SELECT gen_random_uuid(), $1, $2, 'Procedimento ' || n, 1, 100, 100, n FROM generate_series(1, 10) n`, [orc.id, rede.clinica]);
    await irPara(p, '/orcamentos');
    await clicar(p, 'Lista', { seletor: 'button' });
    await clicar(p, 'Kátia de Nome', { exato: false, seletor: 'td, li button' });
    await ver(p, 'Procedimento 10');
    await clicarNoPopup(p, 'Recusado');
    ok('no celular, o motivo da recusa e o botão aparecem na hora', await aVista(p, () => [...document.querySelectorAll('[role=dialog] input')].find((i) => /achou caro/.test(i.placeholder))) && await aVista(p, botaoDoPopup, 'Confirmar recusa'));
    ok('nenhum erro de página', eu.erros.length === 0, eu.erros[0]);
    await eu.fechar();
    await rede.apagar();
  },
};
