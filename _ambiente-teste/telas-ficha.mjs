// Ficha do paciente, anamnese pelo link e cartão lateral, num navegador de verdade. Cada grupo cria o próprio
// paciente, com nome só dele, e apaga no fim.
import { api, entrar, sql } from './util.mjs';
import { aparece, ate, clicar, escolherUnidade, esperar, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const ANA = 'ana.admin@maissorriso.test';
const BIA = 'bia.recepcao@maissorriso.test';
const FABI = 'fabi.financeiro@maissorriso.test';
const ABAS = 'nav[aria-label="Seções do prontuário"] button';
const NO_POPUP = '[role=dialog] button';

/** Dia no fuso da clínica, como o banco guarda e como a pessoa digita. */
const diaDaqui = (dias) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + dias * 86_400_000));
const comoSeDigita = (dia) => dia.split('-').reverse().join('/');

const doPaciente = async (id) => (await sql('SELECT * FROM pacientes WHERE id = $1', [id]))[0];
const fichaDe = async (id) => (await doPaciente(id))?.ficha_medica || {};
const idDe = async (tabela, nome) => (await sql(`SELECT id FROM ${tabela} WHERE nome = $1`, [nome]))[0].id;

/** Cria o paciente do grupo e o entrega ao teste. No fim fecha as janelas e apaga tudo, mesmo se o teste parar no meio. */
async function comPaciente(nav, nome, { unidade = 'Mais Sorriso', ficha = {} } = {}, testar) {
  const apagar = () => sql('DELETE FROM pacientes WHERE nome = $1', [nome]);
  await apagar();
  const [{ id }] = await sql(
    `INSERT INTO pacientes (nome, telefone, clinica_id, data_nascimento, sexo, cep, rua, numero, bairro, cidade, uf, ficha_medica)
     VALUES ($1, '(11)9 8765-4321', $2, '1990-05-10', 'feminino', '01000-000', 'Rua A', '10', 'Centro', 'São Paulo', 'SP', $3::jsonb) RETURNING id`,
    [nome, await idDe('clinicas', unidade), JSON.stringify(ficha)],
  );
  const janelas = [];
  const abrir = async (email, opcoes) => { const quem = await pessoa(nav, email, opcoes); janelas.push(quem); return quem; };
  try {
    await testar({ id, nome, abrir });
  } finally {
    await Promise.all(janelas.map((j) => j.fechar().catch(() => undefined)));
    await apagar();
  }
}

async function abrirFicha(p, id) {
  await irPara(p, `/pacientes/${id}`);
  if (!(await aparece(p, 'Informações do paciente', { tempo: 25000 }))) throw new Error(`a ficha não abriu: ${(await texto(p)).slice(0, 200)}`);
}
const irAba = (p, nome) => clicar(p, nome, { exato: false, seletor: ABAS });
const okNoAviso = (p) => clicar(p, 'OK', { seletor: 'button' });

/** O campo visível com aquele rótulo, no popup se houver um aberto. */
const acharCampo = (p, rotulo) => p.evaluateHandle((r) => {
  const visivel = (el) => { const c = el.getBoundingClientRect(); return c.width > 0 && c.height > 0; };
  const popups = [...document.querySelectorAll('[role=dialog]')].filter(visivel);
  const raiz = popups.at(-1) || document;
  const limpo = (t) => (t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  for (const nome of [...raiz.querySelectorAll('label, span')].filter((e) => visivel(e) && limpo(e.innerText) === r)) {
    // O campo está dentro do rótulo ou ao lado dele.
    for (const caixa of [nome.closest('label'), nome.parentElement]) {
      const campo = [...(caixa?.querySelectorAll('input, textarea') || [])].find(visivel);
      if (campo) return campo;
    }
  }
  return null;
}, rotulo);
/** Troca o que está no campo e sai dele, como a pessoa faz. */
async function escrever(p, rotulo, valor) {
  const campo = await ate(async () => (await acharCampo(p, rotulo)).asElement());
  if (!campo) throw new Error(`não achei o campo "${rotulo}"`);
  await campo.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus(); el.select?.(); });
  await p.keyboard.press('Backspace');
  await campo.type(valor, { delay: 5 });
  await campo.evaluate((el) => el.blur());
}
const valorDe = async (p, rotulo) => (await acharCampo(p, rotulo)).evaluate((el) => el?.value ?? null);
const desligado = (p, rotulo) => p.evaluate((r) => [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === r).every((b) => b.disabled), rotulo);

/** Abre os três pontos da linha que tem aquele texto e escolhe a opção. */
async function noMenu(p, trecho, opcao) {
  const abriu = await ate(async () => p.evaluate((t) => {
    const botoes = [...document.querySelectorAll('button[aria-label="Mais opções"]')];
    for (let acima = 1; acima <= 3; acima += 1) {
      const botao = botoes.find((b) => { let n = b; for (let i = 0; i < acima; i += 1) n = n?.parentElement; return n?.innerText.includes(t); });
      if (botao) { botao.click(); return true; }
    }
    return false;
  }, trecho));
  if (!abriu) throw new Error(`não achei o menu da linha "${trecho}"`);
  await clicar(p, opcao, { seletor: 'button' });
}

/** Odontograma do computador: escolhe a ferramenta e toca no meio do dente. */
async function marcar(p, dente, ferramenta = 'Cárie') {
  await clicar(p, ferramenta, { seletor: '[data-odonto-raiz] button[aria-pressed]' });
  const tocou = await ate(async () => p.evaluate((n) => {
    const numero = [...document.querySelectorAll('[data-odonto-raiz] .tabular-nums')].find((e) => e.innerText.trim() === String(n));
    const faces = [...(numero?.closest('.select-none')?.querySelectorAll('path.cursor-pointer') || [])];
    faces.at(-1)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return faces.length > 0;
  }, dente));
  if (!tocou) throw new Error(`não achei o dente ${dente}`);
}

/** Guarda o que iria para o papel em `window.__papel`, no lugar de abrir a janela de impressão. */
const guardarImpressos = (p) => p.evaluateOnNewDocument(() => {
  window.__papel = [];
  window.open = () => ({ close() {}, document: { body: {}, open() {}, write: (html) => window.__papel.push(html), close() {} } });
});
const impressos = (p) => p.evaluate(() => window.__papel);
/** O que o Ortus mandou para o papel depois de `antes` impressões. */
const proximoImpresso = (p, antes = 0) => ate(async () => (await impressos(p))[antes]);

/** O texto do popup de cima. */
const noPopup = (p) => p.evaluate(() => [...document.querySelectorAll('[role=dialog]')].at(-1)?.innerText || '');
const popupMostra = async (p, regra) => Boolean(await ate(async () => regra.test(await noPopup(p))));
/** Abre a lista de escolha que tem aquele rótulo, no popup, e escolhe. */
async function escolher(p, rotulo, opcao) {
  await ate(async () => p.evaluate((r) => {
    const nome = [...([...document.querySelectorAll('[role=dialog]')].at(-1)?.querySelectorAll('span') || [])].find((s) => s.innerText.replace('*', '').trim() === r);
    const botao = nome?.parentElement.querySelector('button');
    botao?.click();
    return Boolean(botao);
  }, rotulo));
  // A lista fica fora do popup e é a última coisa desenhada.
  const achou = await ate(async () => p.evaluate((o) => {
    const botao = [...document.querySelectorAll('button')].filter((b) => b.innerText.trim().startsWith(o) && !b.closest('section, table')).at(-1);
    botao?.click();
    return Boolean(botao);
  }, opcao));
  if (!achou) throw new Error(`não achei "${opcao}" em ${rotulo}`);
  await esperar(250);
}
/** Abre o cartão do paciente pela busca de atalhos (Ctrl+K), de qualquer tela. */
async function abrirCartao(p, nome) {
  await p.keyboard.down('Control');
  await p.keyboard.press('k');
  await p.keyboard.up('Control');
  const busca = await p.waitForSelector('input[aria-label="Buscar paciente ou atalho"]', { visible: true });
  await busca.type(nome, { delay: 10 });
  await clicar(p, nome, { exato: false, seletor: 'button', tempo: 15000 });
  await aparece(p, 'Saldo em aberto', { tempo: 20000 });
  return ate(async () => { const t = await noPopup(p); return /Alergias/.test(t) && !/Carregando/.test(t) ? t : null; });
}
/** Navegador que não deixa segurar o Voltar, e quem volta duas vezes seguidas: a pessoa sai da ficha com a janela aberta. */
const semSegurarAVolta = (p) => p.evaluateOnNewDocument(() => Object.defineProperty(window, 'navigation', { value: undefined, configurable: true }));
/** Internet lenta só para gravar: `window.__lento` = quantos milissegundos cada inclusão na ficha espera. */
const gravarDevagar = (p) => p.evaluateOnNewDocument(() => {
  const pedir = window.fetch.bind(window);
  window.fetch = async (alvo, opcoes) => {
    const url = String(alvo?.url || alvo);
    const { tabela, op } = url.endsWith('/api/dados') ? JSON.parse(opcoes?.body || '{}') : {};
    const grava = url.includes('/api/prontuario/ficha/') || (/^paciente_(anamneses|evolucoes|tratamentos|documentos)$/.test(tabela) && !['select', 'count'].includes(op));
    if (window.__lento && grava) await new Promise((seguir) => setTimeout(seguir, window.__lento));
    return pedir(alvo, opcoes);
  };
});
/** Põe um arquivo no campo de envio, como quem escolhe no computador. */
const enviarArquivo = (p, nome, tipo, base64) => p.evaluate((n, t, b) => {
  const bytes = Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const mala = new DataTransfer();
  mala.items.add(new File([bytes], n, { type: t }));
  const campo = document.querySelector('input[type=file][accept*=".pdf"]');
  campo.files = mala.files;
  campo.dispatchEvent(new Event('change', { bubbles: true }));
}, nome, tipo, base64);
/** Toca no botão até o popup abrir: no primeiro toque os dados da clínica podem ainda estar chegando, e a ficha avisa. */
async function abrirPopup(p, botao, titulo) {
  for (let vez = 0; vez < 5; vez += 1) {
    await clicar(p, botao, { seletor: 'button' });
    if (await aparece(p, titulo, { tempo: 2000 })) return;
    await okNoAviso(p);
  }
  throw new Error(`"${botao}" não abriu`);
}
const abrirEmitir = (p) => abrirPopup(p, 'Emitir', 'Emitir documento');
/** Nova anamnese com o modelo de sempre escolhido. */
async function abrirAnamnese(p) {
  await abrirPopup(p, 'Nova anamnese', 'Preenchido por');
  await esperar(400);
  await escolher(p, 'Modelo', 'Anamnese Odonto');
}
/** O paciente responde a anamnese pelo link, no aparelho dele. */
async function responderPeloLink(id, respostas) {
  const { dados } = await api(await entrar(ANA), '/api/anamnese/gerar-link', { metodo: 'POST', corpo: { paciente_id: id, modelo_id: 'geral' } });
  return api(null, `/api/public/anamnese/${dados.url.split('/').pop()}`, { metodo: 'POST', corpo: { respostas } });
}

export const grupos = {
  async ficha_duas_pessoas(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Duas', {}, async ({ id, abrir }) => {
      const [ana, bia] = [await abrir(ANA), await abrir(BIA)].map((x) => x.pagina);
      await escolherUnidade(ana, 'Mais Sorriso');
      await Promise.all([abrirFicha(ana, id), abrirFicha(bia, id)]);

      await clicar(ana, 'Editar', { seletor: 'button' });
      await escrever(ana, 'WhatsApp', '11987650000');
      await irAba(bia, 'Odontograma');
      await marcar(bia, 26);
      await clicar(ana, 'Salvar', { seletor: 'button' });
      const juntos = async () => { const l = await doPaciente(id); return l.telefone.replace(/\D/g, '') === '11987650000' && Boolean(l.ficha_medica.odontograma?.['26']); };
      ok('uma muda o telefone e a outra marca um dente: ficam os dois', Boolean(await ate(juntos)), JSON.stringify(await doPaciente(id)).slice(0, 300));
      await okNoAviso(ana);

      await irAba(ana, 'Odontograma');
      await Promise.all([marcar(ana, 16, 'Cárie'), marcar(bia, 16, 'Coroa')]);
      const avisou = await ate(async () => (await Promise.all([texto(ana), texto(bia)])).some((t) => t.includes('O dente 16 foi mudado por outra pessoa')), { tempo: 20000 });
      ok('as duas marcam o mesmo dente: fica uma marcação, e a outra pessoa lê o aviso', Boolean(avisou) && Boolean((await fichaDe(id)).odontograma?.['16']));
      ok('e o dente 26 continua lá', Boolean((await fichaDe(id)).odontograma?.['26']));
    });
  },

  async ficha_saida_e_internet(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Internet', {}, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(BIA);
      await abrirFicha(p, id);
      await irAba(p, 'Odontograma');
      await marcar(p, 36);
      await clicar(p, 'Voltar para pacientes');
      ok('marcar e sair no mesmo instante grava', Boolean(await ate(async () => (await fichaDe(id)).odontograma?.['36'])));

      await abrirFicha(p, id);
      await irAba(p, 'Odontograma');
      await p.setOfflineMode(true);
      await marcar(p, 46);
      ok('sem internet a ficha diz que não salvou', await aparece(p, 'Não salvou. Tentar de novo', { tempo: 20000 }));
      ok('e a marcação continua na tela', await aparece(p, '2 dentes marcados'));
      await p.setOfflineMode(false);
      ok('a internet volta e ela salva sozinha', Boolean(await ate(async () => (await fichaDe(id)).odontograma?.['46'], { tempo: 45000 })) && await aparece(p, /Salvo às/));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_evolucao(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Evolucao', {}, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(BIA);
      const linhas = () => sql('SELECT * FROM paciente_evolucoes WHERE paciente_id = $1 ORDER BY criado_em', [id]);
      const RELATO = 'Profilaxia sem intercorrência.';
      await abrirFicha(p, id);
      await irAba(p, 'Tratamentos');
      await escrever(p, 'Relato', RELATO);
      await irAba(p, 'Odontograma');
      await irAba(p, 'Tratamentos');
      ok('o texto da evolução sobrevive à troca de aba', (await valorDe(p, 'Relato')) === RELATO);

      await escrever(p, 'Data do atendimento', '31/02/2026');
      ok('data que não existe não registra', await desligado(p, 'Registrar') && (await linhas()).length === 0);
      await escrever(p, 'Data do atendimento', comoSeDigita(diaDaqui(-1)));
      await clicar(p, 'Registrar', { seletor: 'button' });
      const primeira = await ate(async () => (await linhas())[0]);
      ok('grava o dia escrito, com o nome de quem registrou', String(primeira?.data).slice(0, 10) === diaDaqui(-1) && primeira.profissional_nome === 'Bia Nunes', JSON.stringify(primeira));

      await noMenu(p, RELATO, 'Complementar');
      await escrever(p, 'Complemento', 'Retorno em 7 dias.');
      await clicar(p, 'Registrar complemento', { seletor: NO_POPUP });
      ok('complemento entra embaixo, sem mudar o original', Boolean(await ate(async () => (await linhas()).some((l) => l.complemento_de === primeira.id))) && (await linhas())[0].texto === RELATO);

      await noMenu(p, RELATO, 'Cancelar evolução');
      await escrever(p, 'Motivo', 'Paciente errado');
      await clicar(p, 'Cancelar evolução', { seletor: NO_POPUP });
      ok('cancelar guarda o motivo e quem cancelou', Boolean(await ate(async () => { const l = (await linhas())[0]; return l.cancelado_em && l.cancelado_por_nome === 'Bia Nunes' && l.cancelado_motivo === 'Paciente errado'; })), JSON.stringify((await linhas())[0]));
      await abrirFicha(p, id);
      await irAba(p, 'Tratamentos');
      ok('depois de recarregar ela continua na lista, riscada', await aparece(p, /Cancelada por Bia Nunes em .*Motivo: Paciente errado/) && await p.evaluate((t) => [...document.querySelectorAll('p.line-through')].some((e) => e.innerText === t), RELATO));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_receita(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Receita', { ficha: { condicoes: ['Alergia a penicilina'] } }, async ({ id, nome, abrir }) => {
      const { pagina: p } = await abrir(ANA);
      await guardarImpressos(p);
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await irAba(p, 'Documentos');
      await abrirEmitir(p);
      const conteudo = await p.waitForSelector('[role=dialog] textarea', { visible: true });
      ok('a receita abre em branco', (await conteudo.evaluate((el) => el.value)) === '');
      ok('e a alergia aparece na hora de prescrever', await p.evaluate(() => /Alergias:\s*Alergia a penicilina/.test(document.querySelector('[role=dialog]').innerText)));
      await conteudo.type('Dipirona 500 mg, se dor.');
      // Imprimir espera a conferência das alergias.
      await ate(async () => !(await noPopup(p)).includes('Conferindo alergias'));
      await clicar(p, 'Imprimir', { seletor: NO_POPUP });
      const copia = await ate(async () => (await sql(`SELECT * FROM paciente_documentos WHERE paciente_id = $1 AND tipo = 'ortus/receita'`, [id]))[0]);
      ok('a cópia fica no prontuário antes do papel', copia?.meta.texto === 'Dipirona 500 mg, se dor.' && copia.meta.paciente_nome === nome && copia.meta.emitido_por === 'Ana Prado', JSON.stringify(copia?.meta));
      ok('e o papel sai uma vez', Boolean(await ate(async () => (await impressos(p)).length === 1)));

      await abrirFicha(p, id);
      await irAba(p, 'Documentos');
      const cartao = await p.waitForSelector('button[title="Reimprimir"]', { visible: true });
      await cartao.click();
      const segunda = await ate(async () => (await impressos(p))[0]);
      ok('reimprimir traz o mesmo texto, como segunda via', /Dipirona 500 mg, se dor\./.test(segunda || '') && /Segunda via/.test(segunda || ''));
    });
  },

  async ficha_anamnese_link(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Link', {}, async ({ id, nome, abrir }) => {
      const gerado = await api(await entrar(ANA), '/api/anamnese/gerar-link', { metodo: 'POST', corpo: { paciente_id: id, modelo_id: 'geral' } });
      ok('o link é gerado', gerado.status === 200 && /\/anamnese\//.test(gerado.dados?.url || ''), JSON.stringify(gerado.dados));
      const respondidas = () => sql('SELECT * FROM paciente_anamneses WHERE paciente_id = $1', [id]);

      // O paciente, no celular dele, sem conta.
      const contexto = await nav.createBrowserContext();
      try {
        const c = await contexto.newPage();
        await c.setViewport(CELULAR);
        await c.goto(gerado.dados.url, { waitUntil: 'domcontentloaded' });
        ok('o formulário abre com o nome do paciente', await aparece(c, nome, { tempo: 25000 }));
        await clicar(c, 'Enviar anamnese', { seletor: 'button' });
        ok('em branco não envia, e o link continua valendo', await aparece(c, 'Responda às perguntas antes de enviar.') && (await respondidas()).length === 0);
        await c.evaluate(() => {
          const pergunta = [...document.querySelectorAll('section')].find((s) => /alergia a algum medicamento/i.test(s.innerText));
          [...pergunta.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Sim').click();
        });
        const quais = await c.waitForSelector('textarea[aria-label="Especifique a resposta"]', { visible: true });
        await quais.type('Penicilina');
        await clicar(c, 'Enviar anamnese', { seletor: 'button' });
        ok('faltando pergunta, avisa antes', await aparece(c, /Faltam 9 perguntas sem resposta/) && (await respondidas()).length === 0);
        await clicar(c, 'Enviar assim mesmo', { seletor: 'button' });
        ok('envia', await aparece(c, 'Anamnese enviada!', { tempo: 20000 }) && (await respondidas())[0]?.respostas.q4?.texto === 'Penicilina', JSON.stringify(await respondidas()));
        await c.goto(gerado.dados.url, { waitUntil: 'domcontentloaded' });
        ok('o mesmo link não serve duas vezes', await aparece(c, 'Este formulário já foi preenchido.', { tempo: 20000 }));
      } finally {
        await contexto.close();
      }

      const { pagina: p, erros } = await abrir(ANA);
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      ok('a alergia que ele respondeu aparece no alto da ficha', await aparece(p, /Alergias:\s*Penicilina \(anamnese de/));
      await irAba(p, 'Anamnese');
      ok('a lista diz que foi o paciente', await aparece(p, 'Respondida pelo paciente'));
      await clicar(p, 'Corrigir anamnese');
      const campo = await ate(async () => (await p.evaluateHandle(() => [...document.querySelectorAll('[role=dialog] textarea')].find((t) => t.value === 'Penicilina') || null)).asElement());
      await campo.evaluate((el) => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
      await campo.type(' e dipirona');
      await clicar(p, 'Salvar correção', { seletor: NO_POPUP });
      ok('a correção sai com o nome de quem corrigiu', await aparece(p, /Respondida pelo paciente, corrigida por Ana Prado/, { tempo: 20000 }));
      await clicar(p, 'Anamnese Odonto', { exato: false, seletor: 'section button' });
      await clicar(p, 'Ver versões anteriores', { seletor: NO_POPUP });
      ok('e a resposta original continua guardada', await aparece(p, /Como estava antes de/, { tempo: 20000 }) && (await sql(`SELECT versao FROM prontuario_versoes WHERE paciente_id = $1 AND tabela = 'paciente_anamneses'`, [id])).some((v) => v.versao.respostas.q4.texto === 'Penicilina'));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_tratamento(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Tratamento', {}, async ({ id, abrir }) => {
      const [clinica, ana] = [await idDe('clinicas', 'Mais Sorriso'), await idDe('profissionais', 'Ana Prado')];
      const [orcamento] = await sql(
        `INSERT INTO orcamentos (clinica_id, paciente_id, profissional_id, status, validade, valor_total, desconto, aprovado_em) VALUES ($1, $2, $3, 'aprovado', current_date + 30, 1200, 0, now()) RETURNING id`, [clinica, id, ana]);
      const [tratamento] = await sql(
        `INSERT INTO paciente_tratamentos (paciente_id, clinica_id, legacy_id, procedimento, valor, status, data, orcamento_id, profissional_id)
         VALUES ($1, $2, 'tela-ficha', 'Tratamento de canal', 1200, 'planejado', $3, $4, $5) RETURNING id`, [id, clinica, diaDaqui(-5), orcamento.id, ana]);
      await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id) VALUES ($1, $2, 'Orçamento aprovado', 1200, 'pendente', $3)`, [id, clinica, orcamento.id]);
      const noBanco = async () => (await sql('SELECT * FROM paciente_tratamentos WHERE id = $1', [tratamento.id]))[0];
      const consultas = () => sql('SELECT * FROM agendamentos WHERE paciente_id = $1', [id]);

      const { pagina: p, erros } = await abrir(BIA);
      await abrirFicha(p, id);
      await irAba(p, 'Tratamentos');
      await noMenu(p, 'Tratamento de canal', 'Agendar consulta');
      ok('agendar pela ficha abre a agenda preenchida, sem cobrar de novo', await aparece(p, 'Novo agendamento') && await aparece(p, /A consulta fica em R\$\s?0,00/, { tempo: 20000 }));
      // Um dia de semana longe da agenda de exemplo.
      const dia = [33, 34, 35].map(diaDaqui).find((d) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()));
      await escrever(p, 'Data', comoSeDigita(dia));
      await escrever(p, 'Hora', '10:00');
      await clicar(p, 'Salvar', { seletor: NO_POPUP, tempo: 20000 });
      if (await aparece(p, 'Encaixar mesmo assim', { tempo: 4000 })) await clicar(p, 'Encaixar mesmo assim', { seletor: 'button' });
      const consulta = await ate(async () => (await consultas())[0], { tempo: 20000 });
      ok('a consulta entra com valor zero e com quem vai fazer o tratamento', Boolean(consulta) && Number(consulta.valor) === 0 && String(consulta.profissional_id) === String(ana) && consulta.tratamento_id === tratamento.id, JSON.stringify(consulta));
      await okNoAviso(p);

      await clicar(p, 'Editar tratamento');
      await p.evaluate(() => {
        const popup = [...document.querySelectorAll('[role=dialog]')].at(-1);
        [...popup.querySelectorAll('span')].find((s) => s.innerText.trim() === 'Status').parentElement.querySelector('button').click();
      });
      await clicar(p, 'Concluído', { seletor: 'button' });
      await clicar(p, 'Salvar', { seletor: NO_POPUP });
      const feito = await ate(async () => { const t = await noBanco(); return t.status === 'concluido' ? t : null; });
      ok('concluir grava o dia de hoje e mantém quem faz', String(feito?.data).slice(0, 10) === diaDaqui(0) && String(feito.profissional_id) === String(ana) && Number(feito.valor) === 1200, JSON.stringify(feito));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_cadastro(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Cadastro', {}, async ({ id, abrir }) => {
      const bia = (await abrir(BIA)).pagina;
      await abrirFicha(bia, id);
      await clicar(bia, 'Editar', { seletor: 'button' });
      ok('recepção não troca o paciente de unidade', await bia.evaluate(() => [...document.querySelectorAll('label')].find((l) => /^Clínica/.test(l.innerText)).querySelector('button').disabled));

      const p = (await abrir(ANA)).pagina;
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await clicar(p, 'Editar', { seletor: 'button' });
      await escrever(p, 'Nascimento', '31/02/1990');
      ok('nascimento que não existe não salva', await desligado(p, 'Salvar') && String((await doPaciente(id)).data_nascimento).slice(0, 10) === '1990-05-10');
      await escrever(p, 'Nascimento', '');
      await clicar(p, 'Salvar', { seletor: 'button' });
      ok('limpar o nascimento grava em branco', Boolean(await ate(async () => (await doPaciente(id)).data_nascimento === null)));
      await okNoAviso(p);

      await clicar(p, 'Editar', { seletor: 'button' });
      await p.evaluate(() => [...document.querySelectorAll('label')].find((l) => /^Clínica/.test(l.innerText)).querySelector('button').click());
      await clicar(p, 'Mais Sorriso Centro', { exato: false, seletor: 'button' });
      await clicar(p, 'Salvar', { seletor: 'button' });
      ok('trocar de unidade pede confirmação', await aparece(p, /Transferir para .*Mais Sorriso Centro\?/));
      await clicar(p, 'Transferir', { seletor: 'button' });
      const centro = await idDe('clinicas', 'Mais Sorriso Centro');
      ok('e grava a unidade nova', Boolean(await ate(async () => String((await doPaciente(id)).clinica_id) === String(centro))));
    });
  },

  async ficha_alergia(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Alergia', {}, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(ANA);
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await irAba(p, 'Documentos');
      const resposta = await responderPeloLink(id, { q4: { sim_nao: 'Sim', texto: 'Dipirona' } });
      ok('com a ficha aberta, o paciente responde pelo link', resposta.status === 200 && !/Dipirona/.test(await texto(p)), JSON.stringify(resposta.dados));
      await abrirEmitir(p);
      ok('ao abrir a receita a alergia nova está lá', await popupMostra(p, /Alergias:\s*Dipirona \(anamnese de/), await noPopup(p));
      await clicar(p, 'Fechar', { seletor: NO_POPUP });
      ok('e no alto da ficha também', await aparece(p, /Alergias:\s*Dipirona/));

      await p.setOfflineMode(true);
      await abrirEmitir(p);
      ok('sem conseguir ler, a receita diz que não conferiu', Boolean(await ate(async () => /Não deu para conferir as alergias agora/.test(await noPopup(p)), { tempo: 20000 })), await noPopup(p));
      ok('e a alergia que já se sabia continua ali', /Alergias:\s*Dipirona/.test(await noPopup(p)));
      await p.setOfflineMode(false);
      await clicar(p, 'Conferir de novo', { seletor: NO_POPUP });
      ok('Conferir de novo resolve', Boolean(await ate(async () => !/Não deu para conferir|Conferindo/.test(await noPopup(p)), { tempo: 20000 })));
      await clicar(p, 'Fechar', { seletor: NO_POPUP });
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
    await comPaciente(nav, 'Tela Ficha Alergia Link', {}, async ({ id, abrir }) => {
      const p = (await abrir(ANA, { janela: CELULAR })).pagina;
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await irAba(p, 'Anamnese');
      await abrirAnamnese(p);
      await clicar(p, 'Paciente', { seletor: NO_POPUP });
      await clicar(p, 'Gerar link', { seletor: NO_POPUP });
      const url = await ate(async () => p.evaluate(() => document.querySelector('[role=dialog] input[readonly]')?.value));
      await api(null, `/api/public/anamnese/${url.split('/').pop()}`, { metodo: 'POST', corpo: { respostas: { q4: { sim_nao: 'Sim', texto: 'Látex' } } } });
      await clicar(p, 'Fechar', { seletor: NO_POPUP });
      ok('fechar a janela do link traz a resposta do paciente e a alergia', await aparece(p, 'Respondida pelo paciente') && await aparece(p, /Alergias:\s*Látex/));
    });
    const ficha = { anamnese: 'Dor no 16. Paciente alérgica a iodo.', condicoes: ['Dipirona'] };
    await comPaciente(nav, 'Tela Ficha Alergia Receita', { ficha }, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(ANA);
      await guardarImpressos(p);
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await irAba(p, 'Documentos');
      await abrirEmitir(p);
      ok('alergia só nas observações: a receita mostra o trecho, e nunca "nenhuma"', await popupMostra(p, /A ficha fala de alergia:\s*“Paciente alérgica a iodo”/) && !/Nenhuma alergia/.test(await noPopup(p)), await noPopup(p));
      ok('e o que está em Ficha médica também aparece', /Ficha médica:\s*Dipirona/.test(await noPopup(p)));
      await (await p.waitForSelector('[role=dialog] textarea', { visible: true })).type('Amoxicilina 500 mg');
      await ate(async () => !(await noPopup(p)).includes('Conferindo alergias'));
      // Contada na pergunta das doenças, e com a receita já aberta.
      await responderPeloLink(id, { q2: { sim_nao: 'Sim', texto: 'Asma. Tenho alergia a penicilina' } });
      await clicar(p, 'Imprimir', { seletor: NO_POPUP });
      const avisou = await aparece(p, /Chegou agora: Tenho alergia a penicilina/, { tempo: 20000 });
      ok('o paciente responde com a receita aberta: ela avisa em vez de imprimir', avisou && (await impressos(p)).length === 0 && (await sql('SELECT id FROM paciente_documentos WHERE paciente_id = $1', [id])).length === 0);
      await okNoAviso(p);
      await clicar(p, 'Imprimir', { seletor: NO_POPUP });
      ok('e no toque seguinte imprime, com a alergia à vista', Boolean(await proximoImpresso(p)) && /Alergias:\s*Tenho alergia a penicilina/.test(await noPopup(p)), await noPopup(p));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_volta(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Volta', {}, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(BIA, { janela: CELULAR });
      await semSegurarAVolta(p);
      await abrirFicha(p, id);
      // A lista fica à frente da ficha no histórico: avançar tira a pessoa da ficha com o popup aberto, como o gesto do celular.
      await clicar(p, 'Voltar para pacientes');
      await ate(async () => new URL(p.url()).pathname === '/pacientes');
      const sair = async () => { await p.evaluate(() => history.forward()); await ate(async () => new URL(p.url()).pathname === '/pacientes'); await esperar(300); };
      const voltar = async () => { await p.evaluate(() => history.back()); await ate(async () => new URL(p.url()).pathname === `/pacientes/${id}`); };
      const escrito = (trecho, tempo = 15000) => ate(async () => p.evaluate((t) => [...document.querySelectorAll('[role=dialog] textarea, [role=dialog] input')].some((c) => c.value.includes(t)), trecho), { tempo });
      await voltar();
      await aparece(p, 'Informações do paciente', { tempo: 25000 });

      await irAba(p, 'Anamnese');
      await abrirAnamnese(p);
      await p.type('textarea[placeholder="Resposta"]', 'Dor no dente 16');
      await sair();
      await voltar();
      ok('a anamnese preenchida volta com a pessoa', Boolean(await escrito('Dor no dente 16')));
      await clicar(p, 'Salvar', { seletor: NO_POPUP });
      ok('e salva', Boolean(await ate(async () => (await sql('SELECT respostas FROM paciente_anamneses WHERE paciente_id = $1', [id])).length === 1)));

      await irAba(p, 'Documentos');
      await abrirEmitir(p);
      await (await p.waitForSelector('[role=dialog] textarea', { visible: true })).type('Amoxicilina 500 mg');
      await sair();
      const leituras = [];
      p.on('request', (r) => { if (r.url().endsWith('/api/dados') && /"tabela":"pacientes".*paciente_anamneses/.test(r.postData() || '')) leituras.push(r.url()); });
      await voltar();
      ok('a receita escrita volta com a pessoa', Boolean(await escrito('Amoxicilina 500 mg')));
      ok('e as alergias são conferidas outra vez, como em Emitir', Boolean(await ate(async () => leituras.length >= 2, { tempo: 8000 })), `${leituras.length} leitura(s)`);
      await clicar(p, 'Fechar', { seletor: NO_POPUP });

      await irAba(p, 'Tratamentos');
      await clicar(p, 'Novo', { seletor: 'button' });
      await escrever(p, 'Procedimento', 'Raspagem');
      await sair();
      await voltar();
      ok('o tratamento começado volta com a pessoa', Boolean(await escrito('Raspagem')));
      await clicar(p, 'Cancelar', { seletor: NO_POPUP });
      await sair();
      await voltar();
      await aparece(p, 'Informações do paciente', { tempo: 15000 });
      ok('o que foi fechado de propósito não volta', !(await escrito('', 1500)));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_sai_salvando(nav, ok) {
    const ficha = { odontograma: { 16: { cond: 'normal', faces: { O: 'carie' } } } };
    await comPaciente(nav, 'Tela Ficha Outro', { ficha }, async (outro) => {
      await comPaciente(nav, 'Tela Ficha Sai', { ficha }, async ({ id, abrir }) => {
        const { pagina: p, erros } = await abrir(ANA);
        await semSegurarAVolta(p);
        await gravarDevagar(p);
        await guardarImpressos(p);
        await escolherUnidade(p, 'Mais Sorriso');
        await abrirFicha(p, id);
        // Do paciente para o outro sem recarregar: no histórico, um passo separa as duas fichas.
        await abrirCartao(p, outro.nome);
        await clicar(p, 'Abrir prontuário', { exato: false });
        const chegou = (qual) => ate(async () => new URL(p.url()).pathname === `/pacientes/${qual}` && (await texto(p)).includes('Informações do paciente'), { tempo: 20000 });
        await chegou(outro.id);
        const ir = async (passo, qual) => { await p.evaluate((n) => history.go(n), passo); await ate(async () => new URL(p.url()).pathname === `/pacientes/${qual}`); };
        const devagar = (ms) => p.evaluate((n) => { window.__lento = n; }, ms);
        const anamneses = () => sql('SELECT id FROM paciente_anamneses WHERE paciente_id = $1', [id]);
        await ir(-1, id);
        await chegou(id);

        await irAba(p, 'Anamnese');
        await abrirAnamnese(p);
        await p.type('textarea[placeholder="Resposta"]', 'Dor no dente 16');
        await devagar(7000);
        await clicar(p, 'Salvar', { seletor: NO_POPUP });
        await ir(1, outro.id);
        await ir(-1, id);
        await ate(async () => (await noPopup(p)).includes('Nova anamnese'), { tempo: 20000 });
        const parado = () => p.evaluate(() => { const d = [...document.querySelectorAll('[role=dialog]')].at(-1); return Boolean(d?.querySelector('[inert] textarea')) && [...d.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Salvar').disabled; });
        ok('saiu com o Salvar no caminho e voltou: o popup ainda está salvando, e não deixa mudar', Boolean(await ate(parado, { tempo: 5000 })));
        ok('a gravação termina, ele fecha sozinho, e a anamnese é uma só', await aparece(p, 'Anamneses salvas (1)', { tempo: 20000 }) && Boolean(await ate(async () => !(await noPopup(p)))) && (await anamneses()).length === 1, JSON.stringify(await anamneses()));

        const evolucoes = () => sql('SELECT id FROM paciente_evolucoes WHERE paciente_id = $1', [id]);
        await irAba(p, 'Tratamentos');
        await escrever(p, 'Relato', 'Raspagem no 16');
        await clicar(p, 'Registrar', { seletor: 'button' });
        await ir(1, outro.id);
        await ir(-1, id);
        await chegou(id);
        await irAba(p, 'Tratamentos');
        const esperando = (await valorDe(p, 'Relato')) === 'Raspagem no 16' && await desligado(p, 'Registrar');
        ok('a evolução também: espera, entra na lista e sai do campo', esperando && await aparece(p, 'Registros anteriores (1)', { tempo: 20000 }) && Boolean(await ate(async () => (await valorDe(p, 'Relato')) === '')) && (await evolucoes()).length === 1, JSON.stringify(await evolucoes()));

        const sairEVoltar = async (aba) => { await ir(1, outro.id); await ir(-1, id); await chegou(id); await irAba(p, aba); };
        await devagar(4000);
        await noMenu(p, 'Raspagem no 16', 'Complementar');
        await (await p.waitForSelector('[role=dialog] textarea', { visible: true })).type('Sem sangramento');
        await clicar(p, 'Registrar complemento', { seletor: NO_POPUP });
        await sairEVoltar('Tratamentos');
        ok('o complemento aparece quando chega', await aparece(p, 'Sem sangramento', { tempo: 20000 }));

        await irAba(p, 'Documentos');
        await abrirEmitir(p);
        await (await p.waitForSelector('[role=dialog] textarea', { visible: true })).type('Amoxicilina 500 mg');
        await ate(async () => !(await noPopup(p)).includes('Conferindo alergias'));
        const papeis = (await impressos(p)).length;
        await clicar(p, 'Imprimir', { seletor: NO_POPUP });
        await sairEVoltar('Documentos');
        const receitas = () => sql(`SELECT id FROM paciente_documentos WHERE paciente_id = $1 AND tipo = 'ortus/receita'`, [id]);
        ok('a receita sai uma vez, e o popup dela não volta como por imprimir', Boolean(await ate(async () => (await receitas()).length === 1 && !(await noPopup(p)), { tempo: 20000 })) && (await impressos(p)).length === papeis + 1, `${(await receitas()).length} cópia(s), popup ${JSON.stringify((await noPopup(p)).slice(0, 40))}`);
        ok('e a cópia está na lista', await aparece(p, 'Receituário', { tempo: 15000 }));

        await irAba(p, 'HOF');
        const frontal = await ate(async () => (await p.evaluateHandle(() => [...document.querySelectorAll('label')].find((l) => l.innerText.trim() === 'Frontal')?.querySelector('input[type=file]'))).asElement());
        await frontal.evaluate((campo) => new Promise((pronto) => {
          const c = document.createElement('canvas'); c.width = 60; c.height = 80;
          c.toBlob((foto) => { const mala = new DataTransfer(); mala.items.add(new File([foto], 'rosto.png', { type: 'image/png' })); campo.files = mala.files; campo.dispatchEvent(new Event('change', { bubbles: true })); pronto(); }, 'image/png');
        }));
        await sairEVoltar('HOF');
        ok('a foto do HOF também aparece quando chega', Boolean(await ate(async () => p.evaluate(() => document.querySelectorAll('button[aria-label="Excluir foto"]').length === 1), { tempo: 20000 })) && (await fichaDe(id)).hof_fotos?.length === 1, JSON.stringify((await fichaDe(id)).hof_fotos));

        await irAba(p, 'Odontograma');
        await clicar(p, '16', { exato: false, seletor: 'ul button[title]' });
        await escolher(p, 'Status', 'Concluído');
        await devagar(4000);
        await clicar(p, 'Salvar', { seletor: NO_POPUP });
        await ir(1, outro.id);
        await chegou(outro.id);
        await irAba(p, 'Odontograma');
        const tratado = await ate(async () => (await fichaDe(id)).odontograma['16'].faces.O === 'tratado', { tempo: 20000 });
        ok('sair enquanto o tratamento salva: o dente muda na ficha certa', Boolean(tratado), JSON.stringify((await fichaDe(id)).odontograma));
        await esperar(2000);
        ok('e o odontograma do outro paciente, aberto agora, não muda', /1 dente marcado · 1 para tratar/.test(await texto(p)) && (await fichaDe(outro.id)).odontograma['16'].faces.O === 'carie', JSON.stringify((await fichaDe(outro.id)).odontograma));
        ok('nenhum erro de página', erros.length === 0, erros[0]);
      });
    });
  },

  // O Voltar do aparelho com o Salvar no caminho: a pessoa não sai achando que não salvou, nem responde "Fechar sem salvar".
  async ficha_voltar_gravando(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Voltar', {}, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(BIA, { janela: CELULAR });
      await gravarDevagar(p);
      await abrirFicha(p, id);
      // A lista fica à frente da ficha no histórico (ver ficha_volta): avançar é o gesto de sair.
      await clicar(p, 'Voltar para pacientes');
      await ate(async () => new URL(p.url()).pathname === '/pacientes');
      await p.evaluate(() => history.back());
      await aparece(p, 'Informações do paciente', { tempo: 25000 });
      await irAba(p, 'Anamnese');
      await abrirAnamnese(p);
      await p.type('textarea[placeholder="Resposta"]', 'Dor no dente 16');
      const voltar = async () => { await p.goForward({ timeout: 1500 }).catch(() => undefined); await esperar(500); };
      await voltar();
      ok('com respostas escritas, voltar pergunta antes', /Fechar sem salvar\?/.test(await texto(p)) && new URL(p.url()).pathname === `/pacientes/${id}`);
      await clicar(p, 'Continuar preenchendo', { seletor: 'button' });
      await p.evaluate(() => { window.__lento = 5000; });
      await clicar(p, 'Salvar', { seletor: NO_POPUP });
      await voltar();
      const agora = await texto(p);
      ok('com o Salvar no caminho, voltar não pergunta nem sai', !/Fechar sem salvar\?/.test(agora) && new URL(p.url()).pathname === `/pacientes/${id}` && /Nova anamnese/.test(await noPopup(p)));
      ok('e a janela fecha sozinha quando salva', await aparece(p, 'Anamneses salvas (1)', { tempo: 15000 }) && Boolean(await ate(async () => !(await noPopup(p)))));

      // Alergia digitada sem o Enter: o Voltar tira o campo da tela, e ela entra assim mesmo.
      await p.type('input[placeholder^="Ex: Alergia"]', 'Alergia a iodo');
      await voltar();
      ok('a alergia digitada sem Enter não some ao voltar', Boolean(await ate(async () => JSON.stringify((await fichaDe(id)).condicoes) === '["Alergia a iodo"]')) && new URL(p.url()).pathname === '/pacientes', `${p.url()} ${JSON.stringify((await fichaDe(id)).condicoes)}`);
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_odontograma(nav, ok) {
    const odontograma = { 11: { cond: 'coroa', faces: {} }, 16: { cond: 'normal', faces: { O: 'carie' } }, 36: { cond: 'coroa', faces: {} }, 46: { cond: 'implante', faces: {} } };
    await comPaciente(nav, 'Tela Ficha Odontograma', { ficha: { odontograma } }, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(ANA);
      const dente = async (n) => (await fichaDe(id)).odontograma[n];
      const tratar = async (n) => { await clicar(p, String(n), { exato: false, seletor: 'ul button[title]' }); await aparece(p, 'Novo tratamento'); };
      const caixa = (trecho) => p.evaluate((t) => [...document.querySelectorAll('[role=dialog] label')].find((l) => l.innerText.includes(t))?.querySelector('input').checked ?? null, trecho);
      const salvar = async () => { await clicar(p, 'Salvar', { seletor: NO_POPUP }); await aparece(p, /Tratamento salvo/); await okNoAviso(p); await esperar(300); };
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await irAba(p, 'Odontograma');
      ok('coroa e implante marcados começam para tratar', await aparece(p, '4 dentes marcados · 4 para tratar'));
      await clicar(p, 'O paciente já tem a coroa do dente 11');
      ok('o que o paciente já tem sai de Para tratar, e a marcação fica', await aparece(p, '4 dentes marcados · 3 para tratar') && await aparece(p, 'Coroa feita') && Boolean(await ate(async () => (await dente(11)).faces.feito === 'coroa')));

      await irAba(p, 'Tratamentos');
      await clicar(p, 'Novo', { seletor: 'button' });
      ok('novo tratamento abre em branco', await aparece(p, 'Novo tratamento') && (await valorDe(p, 'Dente')) === '' && (await valorDe(p, 'Procedimento')) === '');
      await escrever(p, 'Procedimento', 'Limpeza');
      await escrever(p, 'Valor (R$)', '1.250,50');
      await escolher(p, 'Status', 'Concluído');
      await salvar();
      const [limpeza] = await sql(`SELECT * FROM paciente_tratamentos WHERE paciente_id = $1 AND procedimento = 'Limpeza'`, [id]);
      ok('1.250,50 é mil duzentos e cinquenta e cinquenta', Number(limpeza?.valor) === 1250.5, JSON.stringify(limpeza));
      ok('e a limpeza concluída não dá a cárie como tratada', limpeza?.dente === null && (await dente(16)).faces.O === 'carie');

      await irAba(p, 'Odontograma');
      await tratar(36);
      await escolher(p, 'Status', 'Concluído');
      ok('concluir a coroa marca a coroa como feita', (await valorDe(p, 'Procedimento')) === 'Coroa' && (await caixa('Marcar a coroa como feita (36)')) === true);
      await escrever(p, 'Procedimento', 'Tratamento de canal');
      ok('o canal, não', (await caixa('Marcar a coroa como feita (36)')) === false);
      await salvar();
      ok('com o canal concluído, a coroa continua para tratar', !(await dente(36)).faces.feito && await aparece(p, '4 dentes marcados · 3 para tratar'));
      await tratar(46);
      await escolher(p, 'Status', 'Concluído');
      await salvar();
      ok('com o implante concluído, o dente sai da lista', await aparece(p, 'Implante feito') && await aparece(p, '4 dentes marcados · 2 para tratar') && Boolean(await ate(async () => (await dente(46)).faces.feito === 'implante')));
      await abrirFicha(p, id);
      await irAba(p, 'Odontograma');
      ok('depois de recarregar continua assim', await aparece(p, '4 dentes marcados · 2 para tratar'));
      await clicar(p, 'Tratar marcações', { seletor: 'button' });
      ok('Tratar marcações leva só os que faltam', await aparece(p, 'Novo tratamento') && (await valorDe(p, 'Dente')) === '16, 36', await valorDe(p, 'Dente'));
      await clicar(p, 'Cancelar', { seletor: NO_POPUP });

      await irAba(p, 'Anamnese');
      const [medicamento, condicao] = ['input[placeholder^="Ex: Dipirona"]', 'input[placeholder^="Ex: Alergia"]'];
      await p.type(medicamento, 'Insulina', { delay: 10 });
      await p.keyboard.press('Enter');
      await p.type(condicao, 'alergia', { delay: 10 });
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      ok('Enter grava o que a pessoa escreveu, e a sugestão entra só pela seta', Boolean(await ate(async () => { const f = await fichaDe(id); return JSON.stringify(f.medicamentos) === '["Insulina"]' && f.condicoes?.length === 1 && /^Alergia /.test(f.condicoes[0]); })), JSON.stringify(await fichaDe(id)));
      await p.type(condicao, 'Gest', { delay: 10 });
      for (let i = 0; i < 12; i += 1) await p.keyboard.down('Backspace');
      await p.keyboard.up('Backspace');
      await esperar(2500);
      ok('segurar Backspace apaga o que foi escrito, e não a alergia já registrada', (await fichaDe(id)).condicoes?.length === 1, JSON.stringify((await fichaDe(id)).condicoes));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_hof(nav, ok) {
    const [antes, hoje] = [diaDaqui(-90), diaDaqui(0)];
    const ponto = (chave, tipo, sessao, resto) => ({ id: chave, x: 40, y: 30, texto: `Ponto ${chave}`, tipo, data: sessao, sessao, dosagem: '25', unidade: 'U', produto: '', ...resto });
    const marcacoes_hof = [ponto('a', 'toxina', antes, { produto: 'Botox' }), ponto('b', 'preenchimento', hoje, { x: 60, dosagem: '0.5', unidade: 'mL', produto: 'Juvederm' })];
    await comPaciente(nav, 'Tela Ficha HOF', { ficha: { marcacoes_hof } }, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(ANA);
      const pontos = async () => (await fichaDe(id)).marcacoes_hof;
      await guardarImpressos(p);
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await irAba(p, 'HOF');
      await clicar(p, 'Termo', { seletor: 'button' });
      const termo = await proximoImpresso(p);
      ok('o termo traz só a sessão escolhida, com a data dela', /Juvederm/.test(termo || '') && !/Botox|Toxina/.test(termo) && termo.includes(comoSeDigita(hoje)));
      await clicar(p, 'PDF', { seletor: 'aside button' });
      const mapa = await proximoImpresso(p, 1);
      ok('o mapa também, com a dose escrita com vírgula', /0,5 mL/.test(mapa || '') && !/Botox|Toxina/.test(mapa));

      await clicar(p, 'Protocolos', { seletor: 'button' });
      ok('a soma das doses dos protocolos não vira dízima', await popupMostra(p, /Rinomodelação: 0,3 mL/), await noPopup(p));
      await clicar(p, 'Fechar', { seletor: NO_POPUP });

      // Outra pessoa abre a mesma ficha antes da correção.
      const b = (await abrir(BIA)).pagina;
      await abrirFicha(b, id);
      await irAba(b, 'HOF');
      const corrigir = async (q, rotulo, valor) => {
        await ate(async () => q.evaluate(() => { const lapis = document.querySelector('button[aria-label="Editar ponto"]'); lapis?.click(); return Boolean(lapis); }));
        await aparece(q, `Sessão de ${comoSeDigita(hoje)}`);
        await escrever(q, rotulo, valor);
        await clicar(q, 'Salvar', { seletor: NO_POPUP });
      };
      await corrigir(p, 'Dosagem (mL)', '0,8');
      ok('a dose de um ponto pode ser corrigida depois', Boolean(await ate(async () => { const l = await pontos(); return l.length === 2 && l.find((m) => m.id === 'b')?.dosagem === '0,8'; })), JSON.stringify(await pontos()));
      await corrigir(b, 'Produto', 'Restylane');
      ok('quem ainda via a dose antiga não a traz de volta, e lê o aviso', await aparece(b, /Um ponto do HOF foi mudado ou excluído por outra pessoa/, { tempo: 20000 }) && (await pontos()).find((m) => m.id === 'b')?.dosagem === '0,8', JSON.stringify(await pontos()));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_transferencia(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Transferencia', {}, async ({ id, abrir }) => {
      const [clinica, centro, ana] = [await idDe('clinicas', 'Mais Sorriso'), await idDe('clinicas', 'Mais Sorriso Centro'), await idDe('profissionais', 'Ana Prado')];
      const [orcamento] = await sql(
        `INSERT INTO orcamentos (clinica_id, paciente_id, profissional_id, status, validade, valor_total, desconto, aprovado_em) VALUES ($1, $2, $3, 'aprovado', current_date + 30, 1600, 400, now()) RETURNING id`, [clinica, id, ana]);
      for (const [procedimento, valor] of [['Canal', 1200], ['Coroa', 800]]) {
        await sql(`INSERT INTO paciente_tratamentos (paciente_id, clinica_id, legacy_id, procedimento, valor, status, data, orcamento_id, profissional_id) VALUES ($1, $2, $3, $4, $5, 'andamento', current_date, $6, $7)`, [id, clinica, `tela-${procedimento}`, procedimento, valor, orcamento.id, ana]);
      }
      for (const parcela of [1, 2]) await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id, parcela, parcelas) VALUES ($1, $2, 'Orçamento', 800, 'pendente', $3, $4, 2)`, [id, clinica, orcamento.id, parcela]);
      await sql(`INSERT INTO paciente_debitos (paciente_id, clinica_id, descricao, valor, valor_liquido, status, data_pagamento) VALUES ($1, $2, 'Já pago', 90, 90, 'pago', now())`, [id, clinica]);
      await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status, valor, valor_final) VALUES ($1, $2, $3, now() - interval '20 days', 30, 'Limpeza', 'fiado', 150, 150)`, [id, clinica, ana]);

      const { pagina: p, erros } = await abrir(ANA);
      await guardarImpressos(p);
      await escolherUnidade(p, 'Mais Sorriso');
      await abrirFicha(p, id);
      await irAba(p, 'Tratamentos');
      ok('o total dos tratamentos já sai com o desconto do orçamento', await aparece(p, /R\$\s?1\.600,00\s*com R\$\s?400,00 de desconto do orçamento/));
      await irAba(p, 'Odontograma');
      await clicar(p, 'PDF', { seletor: '[data-odonto-raiz] button' });
      const papel = (await proximoImpresso(p)) || '';
      ok('o papel do paciente também, e a situação sai em português', /Desconto do orçamento/.test(papel) && /1\.600,00/.test(papel) && papel.includes('>Em andamento<') && !papel.includes('>andamento<'));

      await irAba(p, 'Dados');
      await clicar(p, 'Editar', { seletor: 'button' });
      await escrever(p, 'Número', '123A');
      await p.evaluate(() => [...document.querySelectorAll('label')].find((l) => /^Clínica/.test(l.innerText)).querySelector('button').click());
      await clicar(p, 'Mais Sorriso Centro', { exato: false, seletor: 'button' });
      await clicar(p, 'Salvar', { seletor: 'button' });
      ok('a pergunta diz quanto ele deve e em quantas contas', await aparece(p, /Este paciente deve R\$\s?1\.750,00 nesta unidade, em 3 contas em aberto\. Elas vão junto/));
      await clicar(p, 'Transferir', { seletor: 'button' });
      await aparece(p, 'Dados salvos com sucesso!', { tempo: 20000 });
      const debitos = await sql('SELECT status, clinica_id, valor FROM paciente_debitos WHERE paciente_id = $1', [id]);
      const abertas = debitos.filter((d) => d.status === 'pendente');
      ok('as contas em aberto vão para a unidade nova, também a da consulta', abertas.length === 3 && abertas.every((d) => String(d.clinica_id) === String(centro)), JSON.stringify(debitos));
      ok('o que já foi recebido fica na antiga', debitos.filter((d) => d.status === 'pago').every((d) => String(d.clinica_id) === String(clinica)));
      ok('número de casa com letra grava', (await doPaciente(id)).numero === '123A');
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },

  async ficha_documentos(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Documentos', { unidade: 'Mais Sorriso Centro' }, async ({ id, abrir }) => {
      const centro = await idDe('clinicas', 'Mais Sorriso Centro');
      const logo = `/api/public/midia/clinicas/${centro}/logo-1700000000000.png`;
      await sql('UPDATE clinicas SET logo_url = $2 WHERE id = $1', [centro, logo]);
      try {
        const { pagina: p, erros } = await abrir(ANA);
        await guardarImpressos(p);
        await escolherUnidade(p, 'Mais Sorriso Centro');
        await abrirFicha(p, id);
        await irAba(p, 'Documentos');
        const imagem = (tipo, lado) => p.evaluate((t, l) => { const c = document.createElement('canvas'); c.width = l; c.height = l * 0.75; const x = c.getContext('2d'); for (let i = 0; i < 400; i += 1) { x.fillStyle = `hsl(${i * 7}, 60%, ${20 + (i % 60)}%)`; x.fillRect((i * 97) % l, (i * 53) % (l * 0.75), l / 12, l / 14); } return c.toDataURL(t, 0.92).split(',')[1]; }, tipo, lado);
        const documento = (nome) => ate(async () => (await sql('SELECT storage_path, meta FROM paciente_documentos WHERE paciente_id = $1 AND nome = $2', [id, nome]))[0], { tempo: 25000 });
        const raiox = await imagem('image/jpeg', 3600);
        await enviarArquivo(p, 'raiox.jpg', 'image/jpeg', raiox);
        const guardada = await documento('raiox.jpg');
        ok('a radiografia é guardada como veio, sem perder detalhe', Number(guardada?.meta.tamanho) === Buffer.from(raiox, 'base64').length, `${guardada?.meta.tamanho} de ${Buffer.from(raiox, 'base64').length}`);
        const baixados = [];
        p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === '/api/armazenamento/arquivo' && r.method() === 'GET') baixados.push(u.searchParams.get('caminho')); });
        await abrirFicha(p, id);
        await irAba(p, 'Documentos');
        await ate(async () => baixados.length > 0);
        await esperar(1500);
        ok('a lista baixa a miniatura dela, e não a original', baixados.length === 1 && baixados[0] === `${guardada.storage_path}.mini.jpg`, JSON.stringify(baixados));
        await enviarArquivo(p, 'foto.jpg', 'image/jpeg', await imagem('image/webp', 800));
        ok('foto com a extensão de outro tipo também entra', /\.webp$/.test((await documento('foto.jpg'))?.storage_path || ''));

        await abrirEmitir(p);
        await (await p.waitForSelector('[role=dialog] textarea', { visible: true })).type('Repouso por 1 dia.');
        await ate(async () => !(await noPopup(p)).includes('Conferindo alergias'));
        await clicar(p, 'Imprimir', { seletor: NO_POPUP });
        const papel = await proximoImpresso(p);
        ok('o papel leva a logo da clínica', (papel || '').includes(`${logo}" alt="Mais Sorriso Centro"`), papel ? papel.match(/<img[^>]*>/g)?.join(' ') ?? 'sem imagem' : await noPopup(p));
        ok('e a cópia guarda qual logo saiu', (await sql(`SELECT meta FROM paciente_documentos WHERE paciente_id = $1 AND tipo = 'ortus/receita'`, [id]))[0]?.meta.clinica_logo === logo);
        ok('nenhum erro de página', erros.length === 0, erros[0]);
      } finally {
        await sql('UPDATE clinicas SET logo_url = NULL WHERE id = $1', [centro]);
      }
    });
  },

  async ficha_cartao(nav, ok) {
    await comPaciente(nav, 'Tela Cartao Centro', { unidade: 'Mais Sorriso Centro' }, async ({ nome, abrir }) => {
      const p = (await abrir(FABI)).pagina;
      await escolherUnidade(p, 'Mais Sorriso Centro');
      await aparece(p, /./);
      const t = await abrirCartao(p, nome);
      ok('quem não lê a ficha vê um traço, e nunca "Nenhuma registrada"', /Alergias\s*—/.test(t || '') && !/Nenhuma registrada/.test(t || ''), t);
      ok('e não recebe o atalho que não abriria', !/Abrir prontuário/.test(t || ''));
    });
    await comPaciente(nav, 'Tela Cartao Matriz', { ficha: { condicoes: ['Alergia a látex'] } }, async ({ nome, abrir }) => {
      const p = (await abrir(BIA)).pagina;
      await aparece(p, /./);
      const t = await abrirCartao(p, nome);
      ok('quem lê a ficha vê a alergia e o saldo', /Alergia a látex/.test(t || '') && /Nenhum débito/.test(t || '') && /Abrir prontuário/.test(t || ''), t);
    });
  },

  async ficha_celular(nav, ok) {
    await comPaciente(nav, 'Tela Ficha Celular', { ficha: { condicoes: ['Alergia a dipirona', 'Hipertensão'] } }, async ({ id, abrir }) => {
      const { pagina: p, erros } = await abrir(BIA, { janela: CELULAR });
      const sobra = () => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const popupCabe = () => p.evaluate(() => { const c = [...document.querySelectorAll('[role=dialog]')].at(-1)?.getBoundingClientRect(); return Boolean(c) && c.left >= 0 && c.right <= window.innerWidth + 1 && c.bottom <= window.innerHeight + 1; });
      await abrirFicha(p, id);
      ok('a alergia aparece no alto do celular', await aparece(p, /Alergias:\s*Alergia a dipirona/));
      for (const aba of ['Dados', 'Anamnese', 'Odontograma', 'Tratamentos', 'Documentos', 'Débitos', 'HOF', 'Histórico']) {
        await irAba(p, aba);
        ok(`${aba} cabe na largura`, Boolean(await ate(async () => (await sobra()) <= 1, { tempo: 4000 })), `sobram ${await sobra()}px`);
      }
      await irAba(p, 'Tratamentos');
      await clicar(p, 'Novo', { seletor: 'button' });
      ok('o popup de tratamento cabe inteiro', await aparece(p, 'Novo tratamento') && Boolean(await ate(popupCabe, { tempo: 4000 })));
      await clicar(p, 'Cancelar', { seletor: NO_POPUP });
      await irAba(p, 'Documentos');
      await abrirEmitir(p);
      ok('o popup de documento cabe inteiro', await aparece(p, 'Emitir documento') && Boolean(await ate(popupCabe, { tempo: 4000 })));
      await clicar(p, 'Fechar', { seletor: NO_POPUP });

      await irAba(p, 'Odontograma');
      await clicar(p, 'Dente 26', { exato: false, seletor: 'button' });
      await clicar(p, 'Coroa', { seletor: NO_POPUP });
      ok('tocar no dente abre o painel dele e marca', Boolean(await ate(async () => (await fichaDe(id)).odontograma?.['26']?.cond === 'coroa')), JSON.stringify((await fichaDe(id)).odontograma));
      ok('nenhum erro de página', erros.length === 0, erros[0]);
    });
  },
};
