// Telas do dono da plataforma e do suporte, num navegador de verdade. Cada grupo cria as próprias
// clínicas, com um começo de nome só dele, e apaga o que criou.
import { api, emails, entrar, limparEmails, sql } from './util.mjs';
import { aparece, ate, clicar, escolherUnidade, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const DONO = 'gabriel@ortus.test';
/** As clínicas da lista da esquerda (o painel ao lado também tem listas com botões). */
const LISTA = 'section:has(input[placeholder="Buscar clínica"]) > ul button';
/** "A primeira fatura é a de dezembro de 2026 e vence em 29/12/2026." */
const PRIMEIRA_FATURA = /A primeira fatura é a de (\S+ de \d{4}) e vence em (\d{2}\/\d{2}\/\d{4})/;
const NOME_INTERNO = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,}\b/;

/** Escreve no campo que tem aquele rótulo, trocando o que estava lá. */
async function escrever(p, rotulo, valor) {
  const campo = await ate(async () => (await p.evaluateHandle((r) => {
    const visivel = (el) => { const c = el.getBoundingClientRect(); return c.width > 0 && c.height > 0; };
    const limpo = (t) => (t || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const porRotulo = [...document.querySelectorAll('label')].find((l) => visivel(l) && limpo(l.querySelector('span')?.innerText) === r)?.querySelector('input, textarea');
    return porRotulo || [...document.querySelectorAll('input, textarea')].find((i) => visivel(i) && (i.placeholder === r || i.getAttribute('aria-label') === r)) || null;
  }, rotulo)).asElement());
  if (!campo) throw new Error(`não achei o campo "${rotulo}"`);
  await campo.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus(); el.select?.(); });
  await p.keyboard.press('Backspace');
  await campo.type(valor, { delay: 5 });
}
/** Fecha o aviso que está por cima da tela. */
const okNoAviso = (p) => clicar(p, 'OK', { seletor: 'button', tempo: 10000 });
const contar = async (consulta, params = []) => Number((await sql(consulta, params))[0].n);
const nomesNaLista = (p) => p.evaluate((s) => [...document.querySelectorAll(s)].map((b) => b.innerText.split('\n')[0]), LISTA);

/** Clínica só deste grupo, com o login da dona pronto para entrar pela tela. */
async function criarClinica(quem, nome, email) {
  const r = await api(quem, '/api/super-admin/criar-cliente', {
    metodo: 'POST',
    corpo: { nomeRede: nome, nomeDono: `${nome} Dona`, emailDono: email, plano: 'clinica', cobranca: 'sem_cobranca' },
  });
  if (r.status !== 200) throw new Error(`criar ${nome}: ${r.status} ${JSON.stringify(r.dados)}`);
  await sql('UPDATE auth.users SET encrypted_password = (SELECT encrypted_password FROM auth.users WHERE email = $2) WHERE email = $1', [email, DONO]);
  await sql('UPDATE profissionais SET precisa_trocar_senha = false WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)', [email]);
  return r.dados.rede_id;
}
/** Tira tudo o que começa com aquele nome: serve antes (sobra de uma vez que parou no meio) e depois. */
async function apagarClinicas(prefixo, logins) {
  // A auditoria do que elas fizeram continua, sem apontar para um login que vai sumir.
  await sql('UPDATE audit_log SET user_id = NULL WHERE user_id IN (SELECT id FROM auth.users WHERE email LIKE $1)', [`${logins}%@x.test`]);
  await sql('DELETE FROM auth.users WHERE email LIKE $1', [`${logins}%@x.test`]);
  await sql('DELETE FROM faturas WHERE rede_id IN (SELECT id FROM redes WHERE nome LIKE $1)', [`${prefixo}%`]);
  await sql('DELETE FROM clinicas WHERE rede_id IN (SELECT id FROM redes WHERE nome LIKE $1)', [`${prefixo}%`]);
  await sql('DELETE FROM redes WHERE nome LIKE $1', [`${prefixo}%`]);
}

export const grupos = {
  async painel(nav, ok) {
    const apagarTudo = () => apagarClinicas('Telas Painel', 'telas.painel');
    await apagarTudo();
    const base = await criarClinica(await entrar(DONO), 'Telas Painel Base', 'telas.painel1@x.test');
    const [raiz] = await sql('SELECT id FROM clinicas WHERE rede_id = $1', [base]);
    const [caio] = await sql(`SELECT id FROM profissionais WHERE nome = 'Caio Lima'`);
    await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id, convidado) VALUES ($1, $2, true)', [caio.id, raiz.id]);

    const g = await pessoa(nav, DONO);
    const p = g.pagina;
    try {
      await irPara(p, '/super-admin');
      ok('a lista diz quem não é cobrado', await aparece(p, 'Não é cobrada', { tempo: 20000 }));

      // Clínica nova pela tela, com a decisão de cobrança.
      await clicar(p, 'Nova clínica', { seletor: 'button' });
      await escrever(p, 'Nome da clínica', 'Telas Painel Nova');
      await escrever(p, 'Nome do dentista', 'Dra. Telas');
      await escrever(p, 'E-mail', 'telas.painel2@x.test');
      await clicar(p, 'Criar clínica', { seletor: 'button' });
      ok('sem plano nem cobrança a clínica não nasce', await aparece(p, /Escolha o plano/) && await contar(`SELECT count(*) AS n FROM redes WHERE nome = 'Telas Painel Nova'`) === 0);
      await clicar(p, 'Escolha o plano', { seletor: 'button' });
      await clicar(p, 'Clínica', { seletor: 'button' });
      await clicar(p, 'Automática', { exato: false, seletor: 'label' });
      ok('escolher o plano sugere o preço dele', Boolean(await ate(async () => p.evaluate(() => [...document.querySelectorAll('input')].some((i) => i.value === '297,00')))));
      ok('com a automática, a tela diz o mês e o vencimento da primeira fatura antes de criar', await aparece(p, PRIMEIRA_FATURA));
      await clicar(p, 'Criar clínica', { seletor: 'button' });
      ok('a janela diz como ficou a cobrança e mostra a senha uma vez', await aparece(p, /Cobrança automática: R\$\s?297,00/, { tempo: 20000 }) && await aparece(p, 'Senha temporária'));
      await clicar(p, 'Abrir clínica', { seletor: 'button' });
      if (await aparece(p, 'Fechar sem copiar a senha?', { tempo: 4000 })) await clicar(p, 'Já anotei', { seletor: 'button' });
      ok('a clínica nova abre com a etiqueta de cobrança automática', await aparece(p, 'Unidades e acessos') && Boolean(await ate(async () => (await nomesNaLista(p)).includes('Telas Painel Nova'))));

      await clicar(p, 'Sem automática', { exato: false, seletor: 'button' });
      ok('o filtro mostra só quem não é cobrado sozinho', Boolean(await ate(async () => { const n = await nomesNaLista(p); return n.includes('Telas Painel Base') && !n.includes('Telas Painel Nova'); })));
      await clicar(p, 'Todas (', { exato: false, seletor: 'button' });

      // Filial nova: entra quem administra a raiz, não o convidado.
      await clicar(p, 'Telas Painel Base', { exato: false, seletor: LISTA });
      await aparece(p, 'Convidado de outra rede');
      await escrever(p, 'Nome da filial', 'Telas Painel Filial');
      await clicar(p, 'Adicionar', { seletor: 'button' });
      ok('a filial nova diz quem já entra nela', await aparece(p, /Já entra nela: Telas Painel Base Dona/, { tempo: 20000 }));
      await okNoAviso(p);
      const naFilial = await sql(`SELECT p.nome FROM profissionais_clinicas pc JOIN profissionais p ON p.id = pc.profissional_id JOIN clinicas c ON c.id = pc.clinica_id WHERE c.nome = 'Telas Painel Filial'`);
      ok('o convidado de outra rede não entra nela', naFilial.length === 1 && naFilial[0].nome === 'Telas Painel Base Dona', JSON.stringify(naFilial));

      // Cobrança: valor, automática, fatura.
      await clicar(p, 'Cobrança', { seletor: '[role=tab]' });
      await escrever(p, 'Valor mensal', '15000');
      await clicar(p, 'Salvar', { seletor: 'button' });
      await aparece(p, 'Plano e valor atualizados');
      await okNoAviso(p);
      ok('o valor foi para o banco', Number((await sql('SELECT valor_mensal_centavos AS v FROM redes WHERE id = $1', [base]))[0].v) === 15000);
      await p.evaluate(() => document.querySelector('input[role=switch]')?.closest('label')?.click());
      const promessa = Boolean(await ate(async () => PRIMEIRA_FATURA.test(await texto(p)), { tempo: 15000 })) && (await texto(p)).match(PRIMEIRA_FATURA)?.[2];
      await clicar(p, 'Ligar', { seletor: 'button', tempo: 15000 });
      ok('a cobrança automática liga e a etiqueta acompanha', Boolean(await ate(async () => (await sql('SELECT cobranca_automatica AS c FROM redes WHERE id = $1', [base]))[0].c === true)) && await aparece(p, 'Cobrança automática ligada.'));
      const [{ dia }] = await sql(`SELECT to_char(assinatura_proxima_cobranca($1), 'DD/MM/YYYY') AS dia`, [base]);
      ok('o vencimento que a tela disse antes de ligar é o que o banco usa', promessa === dia, `${promessa} e ${dia}`);
      await clicar(p, 'Nova fatura', { seletor: 'button' });
      await clicar(p, 'Salvar fatura', { seletor: 'button' });
      ok('a fatura nasce no mês atual', await aparece(p, /Fatura de .+ criada para Telas Painel Base/, { tempo: 15000 }));
      await okNoAviso(p);
      await clicar(p, 'Marcar como paga', { seletor: 'button' });
      ok('e é marcada como paga', await aparece(p, 'Fatura marcada como paga.', { tempo: 15000 }) && await contar(`SELECT count(*) AS n FROM faturas WHERE rede_id = $1 AND status = 'paga'`, [base]) === 1);
      await okNoAviso(p);
      // Marcou a errada: dá para desfazer, e a tela pergunta antes.
      await clicar(p, 'Reabrir', { seletor: 'button', tempo: 15000 });
      await aparece(p, 'Reabrir a fatura de');
      await p.evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === 'Reabrir').pop()?.click());
      ok('baixa feita à mão se desfaz', Boolean(await ate(async () => await contar(`SELECT count(*) AS n FROM faturas WHERE rede_id = $1 AND status = 'aberta'`, [base]) === 1, { tempo: 15000 })));
      await okNoAviso(p);

      // Cadastro e busca pelo CNPJ, com ou sem pontuação.
      await clicar(p, 'Cadastro', { seletor: '[role=tab]' });
      await escrever(p, 'CNPJ', '11222333000180');
      await clicar(p, 'Salvar cadastro', { seletor: 'button' });
      ok('CNPJ trocado é avisado', await aparece(p, 'O CNPJ não confere.'));
      await escrever(p, 'CNPJ', '11222333000181');
      await clicar(p, 'Salvar cadastro', { seletor: 'button' });
      ok('o CNPJ certo é salvo', await aparece(p, 'Cadastro salvo.', { tempo: 15000 }));
      await escrever(p, 'Buscar clínica', '112223330001');
      ok('a busca acha pelo CNPJ', Boolean(await ate(async () => { const n = await nomesNaLista(p); return n.length === 1 && n[0] === 'Telas Painel Base'; })));
      await escrever(p, 'Buscar clínica', 'Telas Painel');

      // A filial vira uma clínica separada: abre em Cobrança, sem cobrança.
      await clicar(p, 'Unidades e acessos', { seletor: '[role=tab]' });
      await p.evaluate(() => [...document.querySelectorAll('li')].find((l) => /Telas Painel Filial/.test(l.innerText) && l.querySelector('[aria-label="Mais opções"]'))?.querySelector('[aria-label="Mais opções"]')?.click());
      await clicar(p, 'Mover', { seletor: 'button' });
      await clicar(p, 'Clínica separada', { seletor: 'button' });
      await escrever(p, 'Nome da clínica nova', 'Telas Painel Separada');
      await p.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].filter((b) => b.innerText.trim() === 'Mover').pop()?.click());
      ok('a filial vira outra clínica e avisa que ainda não é cobrada', await aparece(p, /ainda não é cobrada/, { tempo: 20000 }));
      await okNoAviso(p);
      ok('e está no banco como raiz da clínica nova', await contar(`SELECT count(*) AS n FROM clinicas c JOIN redes r ON r.id = c.rede_id WHERE c.nome = 'Telas Painel Filial' AND c.is_matriz AND r.nome = 'Telas Painel Separada'`) === 1);
      // Ela agora só tem essa unidade: movê-la deixa a clínica vazia, e a tela diz o que acontece com a cobrança.
      await clicar(p, 'Unidades e acessos', { seletor: '[role=tab]' });
      await clicar(p, 'Mais opções', { tempo: 15000 });
      await clicar(p, 'Mover', { seletor: 'button' });
      ok('mover a única unidade avisa que a clínica antiga deixa de ser cobrada', await aparece(p, 'a cobrança automática dela é desligada'));
      await clicar(p, 'Cancelar', { seletor: 'button' });
      ok('nenhum erro de página no painel', g.erros.length === 0, g.erros[0]);
    } finally {
      await g.fechar();
      await apagarTudo();
    }
  },

  async operacao(nav, ok) {
    await sql(`DELETE FROM pagamento_eventos WHERE pagamento_ref LIKE 'telas-dono-%'`);
    await sql(`INSERT INTO pagamento_eventos (provedor, pagamento_ref, estado, alvo, resultado, motivo, valor_centavos) VALUES ('mercadopago', 'telas-dono-1', 'aprovado', 'pedido', 'revisar', 'email_em_uso', 9700)`);
    const apagarTudo = () => apagarClinicas('Telas Operação', 'telas.operacao');
    await apagarTudo();
    const daCobranca = await criarClinica(await entrar(DONO), 'Telas Operação', 'telas.operacao@x.test');
    const [comErro] = await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date)::date, current_date + 5, 9700) RETURNING id`, [daCobranca]);
    await sql(`INSERT INTO pagamento_eventos (provedor, pagamento_ref, estado, alvo, fatura_id, rede_id, resultado, motivo, valor_centavos) VALUES ('mercadopago', 'telas-dono-2', 'aprovado', 'fatura', $1, $2, 'revisar', 'valor_divergente', 9000)`, [comErro.id, daCobranca]);
    await sql(`UPDATE redes SET cobranca_automatica = true, valor_mensal_centavos = 9700 WHERE id = $1`, [daCobranca]);
    await sql(`INSERT INTO assinatura_avisos (rede_id, fatura_id, tipo, tentativas, tentado_em, erro) VALUES ($1, $2, 'fatura_gerada', 6, now(), 'A Resend recusou o envio (403): domain is not verified.')`, [daCobranca, comErro.id]);
    await limparEmails();
    await sql(`INSERT INTO alertas_operacao (chave, detalhe) VALUES ('aviso:telas_dono', 'Falta TELAS_DONO_X: algo não funciona.') ON CONFLICT (chave) DO NOTHING`);
    const g = await pessoa(nav, DONO);
    const p = g.pagina;
    try {
      await irPara(p, '/super-admin?aba=assinaturas');
      ok('pagamento sem clínica aparece para conferir', await aparece(p, 'nº telas-dono-1', { tempo: 20000 }));
      const conferir = (ref) => p.evaluate((r) => [...[...document.querySelectorAll('li')].find((l) => l.innerText.includes(r)).querySelectorAll('button')].find((b) => b.innerText.trim() === 'Conferir').click(), ref);
      await conferir('telas-dono-2');
      ok('valor diferente do cobrado: diz que dar por conferido não quita a fatura', await aparece(p, 'Dar por conferido não quita a fatura'));
      await clicar(p, 'Voltar', { seletor: 'button' });
      // Em conferência, a fatura não é cobrada por e-mail, e o caso do e-mail que não saiu, mais abaixo, usa a mesma.
      await sql(`DELETE FROM pagamento_eventos WHERE pagamento_ref = 'telas-dono-2'`);
      await conferir('telas-dono-1');
      ok('nos outros motivos essa frase não aparece', await aparece(p, 'Dar por conferido', { seletor: 'button' }) && !(await texto(p)).includes('não quita a fatura'));
      await escrever(p, 'O que foi feito', 'Estornado no Mercado Pago');
      await clicar(p, 'Dar por conferido', { seletor: 'button' });
      ok('dado por conferido, sai da lista', Boolean(await ate(async () => !(await texto(p)).includes('telas-dono-1'), { tempo: 15000 })));

      // E-mail de cobrança que gastou as tentativas: consertada a causa, um toque manda.
      const naLista = (rotulo) => p.evaluate((r) => { const l = [...document.querySelectorAll('li')].find((x) => /Telas Operação/.test(x.innerText) && /Tentado/.test(x.innerText)); const b = [...(l?.querySelectorAll('button') || [])].find((x) => x.innerText.trim() === r); b?.click(); return Boolean(b); }, rotulo);
      ok('o e-mail que não saiu aparece com o motivo', await aparece(p, /Telas Operação · Fatura/) && /Tentado 6×\. .*403/.test(await texto(p)), (await texto(p)).slice(0, 600));
      await naLista('Tentar de novo');
      ok('"Tentar de novo" manda na hora e diz que saiu', await aparece(p, 'E-mail enviado.', { tempo: 15000 }) && (await emails()).some((e) => e.to?.includes('telas.operacao@x.test')), JSON.stringify((await emails()).map((e) => [e.to, e.subject])));
      await sql(`UPDATE assinatura_avisos SET enviado_em = now(), destinatarios = 0, erro = 'dispensado: a fatura já foi paga ou cancelada' WHERE rede_id = $1`, [daCobranca]);
      await irPara(p, '/super-admin');
      await clicar(p, 'Telas Operação', { exato: false, seletor: LISTA, tempo: 20000 });
      await aparece(p, 'Unidades e acessos', { tempo: 20000 });
      await clicar(p, 'Cobrança', { seletor: '[role=tab]' });
      ok('na clínica, o e-mail dispensado aparece como não enviado, com o motivo', await aparece(p, 'não enviado: a fatura já foi paga ou cancelada', { tempo: 15000 }), (await texto(p)).slice(0, 900));
      await irPara(p, '/super-admin?aba=assinaturas');
      await aparece(p, 'Pagamentos a conferir', { tempo: 20000 });

      await clicar(p, 'Operação', { exato: false, seletor: '[role=tab]' });
      ok('a Operação mostra a cópia de segurança e a rotina rápida', await aparece(p, 'Rotina rápida', { tempo: 15000 }) && await aparece(p, 'Cópia de segurança'));
      ok('o que falta completar fica separado dos alertas', await aparece(p, 'Configuração a completar'));
      ok('sem nome interno do servidor na tela', !NOME_INTERNO.test(await texto(p)), (await texto(p)).match(NOME_INTERNO)?.[0]);
      await clicar(p, 'Integrações', { exato: false, seletor: '[role=tab]' });
      await aparece(p, 'URL do webhook', { tempo: 15000 });
      ok('nem nas Integrações', !NOME_INTERNO.test(await texto(p)), (await texto(p)).match(NOME_INTERNO)?.[0]);

      // A Public Key colada no lugar do Access Token: o Mercado Pago recusa, e nada é guardado.
      const antes = JSON.stringify(await sql(`SELECT segredo_cifrado, ativo FROM plataforma_integracoes WHERE chave = 'mercadopago'`));
      await p.evaluate(() => { const s = [...document.querySelectorAll('section')].find((x) => x.querySelector('h2')?.innerText === 'Mercado Pago'); const c = s?.querySelector('input[role=switch]'); if (c && !c.checked) c.click(); });
      const senhas = await p.$$('section input[type=password]');
      await senhas[1].type('APP_USR-esta-e-a-public-key');
      await senhas[2].type('segredo-do-webhook-local');
      await p.evaluate(() => { const s = [...document.querySelectorAll('section')].find((x) => x.querySelector('h2')?.innerText === 'Mercado Pago'); [...s.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Salvar')?.click(); });
      ok('token que o Mercado Pago recusa não é salvo, e a tela diz qual copiar', await aparece(p, 'O Mercado Pago não aceitou este Access Token', { tempo: 15000 })
        && JSON.stringify(await sql(`SELECT segredo_cifrado, ativo FROM plataforma_integracoes WHERE chave = 'mercadopago'`)) === antes, (await texto(p)).slice(0, 300));
      await okNoAviso(p);
      ok('nenhum erro de página', g.erros.length === 0, g.erros[0]);
    } finally {
      await g.fechar();
      await sql(`DELETE FROM pagamento_eventos WHERE pagamento_ref LIKE 'telas-dono-%'`);
      await sql(`DELETE FROM alertas_operacao WHERE chave = 'aviso:telas_dono'`);
      await apagarTudo();
    }
  },

  async suporte(nav, ok) {
    const apagarTudo = () => apagarClinicas('Telas Suporte', 'telas.suporte');
    await apagarTudo();
    await criarClinica(await entrar(DONO), 'Telas Suporte', 'telas.suporte@x.test');
    const daClinica = await pessoa(nav, 'telas.suporte@x.test');
    const g = await pessoa(nav, DONO);
    const c = daClinica.pagina;
    const p = g.pagina;
    const pergunta = 'Como troco o logo?';
    const resposta = 'Em Configurações, na aba Clínica.';
    const conversa = `FROM suporte_conversas s JOIN clinicas c ON c.id = s.clinica_id`;
    const gravada = (frase) => ate(async () => await contar(`SELECT count(*) AS n FROM suporte_mensagens m WHERE m.texto = $1 AND m.conversa_id = (SELECT s.id ${conversa} WHERE c.nome = 'Telas Suporte')`, [frase]) === 1);
    const mandar = async (pagina, frase) => {
      await ate(async () => pagina.evaluate(() => Boolean(document.querySelector('textarea'))));
      await escrever(pagina, await pagina.evaluate(() => document.querySelector('textarea').placeholder), frase);
      await clicar(pagina, 'Enviar', { seletor: 'button' });
    };
    try {
      await irPara(c, '/ajuda');
      await clicar(c, 'Abrir conversa com o suporte', { exato: false, seletor: 'a', tempo: 15000 });
      ok('o botão da Ajuda abre a conversa', await aparece(c, 'Só a sua clínica e a equipe da Ortus veem esta conversa.', { tempo: 15000 }));
      await mandar(c, pergunta);
      ok('a mensagem da clínica fica na conversa', await aparece(c, pergunta) && Boolean(await gravada(pergunta)));

      await irPara(p, '/super-admin?aba=suporte');
      await clicar(p, 'Telas Suporte', { exato: false, seletor: 'aside button', tempo: 20000 });
      ok('o dono lê a mensagem no painel', await aparece(p, pergunta, { tempo: 15000 }));

      await irPara(c, '/ajuda');
      await aparece(c, 'Abrir conversa com o suporte', { tempo: 15000 });
      await mandar(p, resposta);
      await gravada(resposta);
      await irPara(c, '/ajuda');
      ok('a Ajuda diz que o suporte respondeu', await aparece(c, 'Ver a resposta do suporte', { tempo: 15000 }));
      await clicar(c, 'Ver a resposta do suporte', { exato: false, seletor: 'a' });
      ok('a resposta está lá', await aparece(c, resposta, { tempo: 15000 }));
      await ate(async () => await contar(`SELECT count(*) AS n ${conversa} WHERE c.nome = 'Telas Suporte' AND s.clinica_leu_ate >= s.ultima_da_ortus_em`) === 1);
      await irPara(c, '/ajuda');
      ok('depois de lida, o aviso some', await aparece(c, 'Abrir conversa com o suporte', { tempo: 15000 }));

      await escolherUnidade(p, 'Telas Suporte');
      await irPara(p, '/ajuda/suporte');
      ok('o dono é levado ao painel, não a uma conversa que não é dele', await aparece(p, 'As conversas das clínicas ficam no painel.', { tempo: 15000 }));
      ok('nenhum erro de página', daClinica.erros.length === 0 && g.erros.length === 0, daClinica.erros[0] || g.erros[0]);
    } finally {
      await daClinica.fechar();
      await g.fechar();
      await apagarTudo();
    }
  },

  async painel_celular(nav, ok) {
    const g = await pessoa(nav, DONO, { janela: CELULAR });
    const p = g.pagina;
    const sobra = () => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    try {
      for (const aba of ['clinicas', 'assinaturas', 'suporte', 'relatos', 'operacao', 'integracoes']) {
        await irPara(p, `/super-admin?aba=${aba}`);
        await aparece(p, 'Painel SaaS', { tempo: 15000 });
        ok(`a aba ${aba} cabe no celular`, Boolean(await ate(async () => (await sobra()) <= 1, { tempo: 5000 })), `sobram ${await sobra()}px`);
      }
      await irPara(p, '/super-admin');
      await clicar(p, 'Rede Mais Sorriso', { exato: false, seletor: LISTA, tempo: 20000 });
      ok('a clínica abre em tela cheia, com as três abas', await aparece(p, 'Unidades e acessos', { tempo: 15000 }) && await aparece(p, 'Cadastro'));
      await clicar(p, 'Cobrança', { seletor: '[role=tab]' });
      ok('a cobrança aparece e cabe', await aparece(p, 'Plano e valor', { tempo: 15000 }) && (await sobra()) <= 1, `sobram ${await sobra()}px`);
      await clicar(p, 'Voltar para a lista', { seletor: 'button' });
      ok('a seta volta para a lista', Boolean(await ate(async () => p.evaluate(() => !document.querySelector('[role=dialog]')))));
      ok('nenhum erro de página', g.erros.length === 0, g.erros[0]);
    } finally {
      await g.fechar();
    }
  },
};
