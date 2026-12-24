// Configurações nas telas: lembrete automático, números e textos que gravam no banco, modelos de documento e
// cópias de segurança. E a Assinatura da clínica: pagar pelo aplicativo, quem vê os valores, cartão em análise.
// Cada grupo cria a própria clínica, com um começo de nome só dele, e apaga o que criou.
import { api, entrar, env, sql } from './util.mjs';
import { aparece, ate, clicar, escolherUnidade, irPara, pessoa, texto, CELULAR } from './navegador.mjs';

const DONO = 'gabriel@ortus.test';
const um = async (consulta, params = []) => (await sql(consulta, params))[0];

/** Clínica com uma administradora, que entra com a senha das contas de exemplo. */
async function criarClinica(prefixo) {
  await apagarClinica(prefixo);
  const rede = await um('INSERT INTO redes (nome) VALUES ($1) RETURNING id', [`${prefixo} Rede`]);
  const clinica = Number((await um('INSERT INTO clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, true) RETURNING id', [`${prefixo} Clínica`, rede.id])).id);
  const email = `${prefixo}.admin@x.test`.toLowerCase();
  await sql(
    `INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
     SELECT md5($1)::uuid, $1, encrypted_password, now(), '{}'::jsonb FROM auth.users WHERE email = 'ana.admin@maissorriso.test'`, [email]);
  const prof = await um(
    `INSERT INTO profissionais (user_id, nome, cargo, nivel_acesso, email, precisa_trocar_senha) VALUES (md5($1)::uuid, $2, 'Dentista', 'admin', $1, false) RETURNING id`,
    [email, `Admin ${prefixo}`]);
  await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [prof.id, clinica]);
  return { clinica, nome: `${prefixo} Clínica`, email };
}
async function apagarClinica(prefixo) {
  await sql('DELETE FROM pagamento_eventos WHERE rede_id IN (SELECT id FROM redes WHERE nome = $1)', [`${prefixo} Rede`]);
  await sql('DELETE FROM faturas WHERE rede_id IN (SELECT id FROM redes WHERE nome = $1)', [`${prefixo} Rede`]);
  // A auditoria do que elas fizeram continua, sem apontar para um login que vai sumir.
  await sql('UPDATE audit_log SET user_id = NULL WHERE user_id IN (SELECT id FROM auth.users WHERE email LIKE $1)', [`${prefixo.toLowerCase()}.%@x.test`]);
  await sql('DELETE FROM profissionais WHERE email LIKE $1', [`${prefixo.toLowerCase()}.%@x.test`]);
  await sql('DELETE FROM auth.users WHERE email LIKE $1', [`${prefixo.toLowerCase()}.%@x.test`]);
  await sql('DELETE FROM pacientes WHERE clinica_id IN (SELECT id FROM clinicas WHERE nome = $1)', [`${prefixo} Clínica`]);
  await sql('DELETE FROM clinicas WHERE nome = $1', [`${prefixo} Clínica`]);
  await sql('DELETE FROM redes WHERE nome = $1', [`${prefixo} Rede`]);
}

const configDe = async (clinica, chave) => (await um('SELECT valor FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = $2', [clinica, chave]))?.valor;
/** O interruptor cuja linha começa com aquele rótulo: ligado, desligado ou null. `mudar` = toca nele, se já aceita o toque. */
const chave = (p, rotulo, mudar = false) => p.evaluate((r, tocar) => {
  const linha = [...document.querySelectorAll('label')].find((l) => l.querySelector('input[role=switch]') && l.innerText.trim().startsWith(r));
  const campo = linha?.querySelector('input[role=switch]');
  // A tela só libera depois de saber que a pessoa administra a clínica.
  if (!campo || (tocar && campo.disabled)) return null;
  if (tocar) campo.click();
  return campo.checked;
}, rotulo, mudar);
const tocarNaChave = (p, rotulo) => ate(async () => (await chave(p, rotulo, true)) !== null);
/** Escreve no campo visível com aquele rótulo (aria-label ou o texto logo acima), como a pessoa: apaga e digita. */
async function escrever(p, rotulo, valor, { atraso = 0, sair = true } = {}) {
  const campo = await ate(async () => (await p.evaluateHandle((r) => {
    const visivel = (el) => el && el.getBoundingClientRect().width > 0;
    const porNome = [...document.querySelectorAll('input, textarea')].find((i) => visivel(i) && i.getAttribute('aria-label') === r);
    const acima = [...document.querySelectorAll('label')].find((l) => visivel(l) && l.innerText.trim() === r)?.parentElement?.querySelector('input, textarea');
    return porNome || (visivel(acima) ? acima : null);
  }, rotulo)).asElement());
  if (!campo) throw new Error(`não achei o campo "${rotulo}"`);
  await campo.evaluate((el) => { el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); });
  await p.keyboard.press('Backspace');
  await campo.type(valor, { delay: atraso });
  if (sair) await p.keyboard.press('Tab');
}

const provedor = async (caminho, corpo) => (await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/provedor/_teste/${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) })).json();

export const grupos = {
  async servidor_assinatura(nav, ok) {
    const P = 'TelaAssinatura';
    const c = await criarClinica(P);
    const [rede] = await sql(`UPDATE redes SET plano = 'profissional', valor_mensal_centavos = 19700, cobranca_automatica = true, dia_vencimento = 10, contato_email = $2 WHERE id = (SELECT rede_id FROM clinicas WHERE id = $1) RETURNING id`, [c.clinica, c.email]);
    const novaFatura = async (meses) => Number((await um(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date + $2 * interval '1 month')::date, current_date + 3, 19700) RETURNING id`, [rede.id, meses])).id);
    const primeira = await novaFatura(0);
    const colega = `${P}.colega@x.test`.toLowerCase();
    await sql(`INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data) SELECT md5($1)::uuid, $1, encrypted_password, now(), '{}'::jsonb FROM auth.users WHERE email = 'ana.admin@maissorriso.test'`, [colega]);
    const doColega = await um(`INSERT INTO profissionais (user_id, nome, cargo, nivel_acesso, email, precisa_trocar_senha) VALUES (md5($1)::uuid, 'Colega', 'Recepcionista', 'comum', $1, false) RETURNING id`, [colega]);
    await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [doColega.id, c.clinica]);
    const quem = await pessoa(nav, c.email);
    const p = quem.pagina;
    const botao = () => p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^(Pagar|Abrindo)/.test(x.innerText.trim())); return b ? { texto: b.innerText.trim(), parado: b.disabled } : null; });
    const janela = (evento) => p.evaluate((e) => { window.dispatchEvent(new Event(e)); }, evento);
    try {
      // Como no aplicativo: a página do provedor abre em outro lugar, e esta continua aqui.
      await provedor('config', { pagina: false });
      await escolherUnidade(p, c.nome);
      await irPara(p, '/assinatura');
      await clicar(p, 'Pagar', { exato: false, seletor: 'button', tempo: 20000 });
      ok('Pagar pede a cobrança e o botão espera', Boolean(await ate(async () => (await botao())?.parado === true)), JSON.stringify(await botao()));
      await ate(async () => (await um('SELECT link_pagamento FROM faturas WHERE id = $1', [primeira]))?.link_pagamento);
      await janela('blur');
      await provedor('pagar', { referencia: `fatura_${primeira}`, status: 'approved', tipo: 'pix', avisar: false });
      await janela('focus');
      ok('ao voltar para a janela, a tela confere e mostra a fatura paga, sem esperar o aviso do provedor',
        // Pergunta ao provedor no máximo a cada 15 segundos por fatura, e a cobrança acabou de nascer.
        await aparece(p, /Paga\b/, { tempo: 30000 }) && (await um('SELECT status FROM faturas WHERE id = $1', [primeira]))?.status === 'paga', (await texto(p)).slice(0, 500));

      const segunda = await novaFatura(1);
      await irPara(p, '/assinatura');
      await clicar(p, 'Pagar', { exato: false, seletor: 'button', tempo: 20000 });
      await ate(async () => (await botao())?.parado === true);
      ok('se o navegador nem abriu, o botão se solta sozinho', Boolean(await ate(async () => (await botao())?.parado === false, { tempo: 15000 })), JSON.stringify(await botao()));
      await provedor('config', { pagina: true });

      await sql('UPDATE redes SET cancelada_em = now() WHERE id = $1', [rede.id]);
      await irPara(p, '/assinatura');
      ok('assinatura encerrada: diz que pagar quita, e quem devolve o acesso', await aparece(p, 'Pagar quita a fatura em aberto; para voltar a usar, fale com o suporte.', { tempo: 15000 }), (await texto(p)).slice(0, 500));
      const cobrancas = () => um('SELECT count(*)::int AS n FROM pagamento_eventos WHERE fatura_id = $1', [segunda]);
      await clicar(p, 'Pagar', { exato: false, seletor: 'button' });
      ok('e confirma antes de ir pagar', await aparece(p, 'não devolve o acesso') && (await cobrancas()).n === 0);
      await clicar(p, 'Voltar', { seletor: 'button' });
      await sql('UPDATE redes SET cancelada_em = NULL WHERE id = $1', [rede.id]);
      ok('sem erro na página', quem.erros.length === 0, quem.erros.join(' | '));

      const outra = await pessoa(nav, colega, { janela: CELULAR });
      await escolherUnidade(outra.pagina, c.nome);
      await irPara(outra.pagina, '/assinatura');
      ok('quem não administra a clínica principal lê com quem falar, sem ver valores', await aparece(outra.pagina, 'Só quem administra a clínica principal', { tempo: 15000 }) && !/R\$/.test(await texto(outra.pagina)), (await texto(outra.pagina)).slice(0, 400));
      await outra.fechar();
    } finally {
      await provedor('config', { pagina: true });
      await quem.fechar();
      await apagarClinica(P);
    }
  },

  async servidor_retorno(nav, ok) {
    const EMAIL = 'tela.retorno@x.test';
    const limpar = async () => {
      await sql(`DELETE FROM pagamento_eventos WHERE referencia IN (SELECT 'pedido_' || replace(id::text, '-', '') FROM assinatura_pedidos WHERE email = $1)`, [EMAIL]);
      await sql('DELETE FROM assinatura_pedidos WHERE email = $1', [EMAIL]);
      await sql('DELETE FROM limites_publicos');
    };
    await limpar();
    const contexto = await nav.createBrowserContext();
    const p = await contexto.newPage();
    await p.setViewport(CELULAR);
    const erros = [];
    p.on('pageerror', (e) => erros.push(String(e?.message || e)));
    try {
      const compra = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { plano: 'basico', clinica: 'Tela Retorno', responsavel: 'Tela', email: EMAIL, telefone: '(11) 98888-7777', aceite: true } });
      const id = compra.dados?.pedido;
      const analise = await provedor('pagar', { referencia: `pedido_${String(id).replace(/-/g, '')}`, status: 'in_process', tipo: 'cartao' });
      await irPara(p, `/checkout/retorno?pedido=${id}`);
      ok('cartão em análise: a página diz para não pagar de novo e não mostra o botão de pagar',
        await aparece(p, 'Pagamento em análise', { tempo: 20000 }) && (await texto(p)).includes('Não pague de novo') && !/Ir para o pagamento|Pagar agora/.test(await texto(p)), (await texto(p)).slice(0, 500));
      await provedor('mudar', { id: analise.pagamento.id, status: 'rejected', status_detail: 'cc_rejected_high_risk' });
      await irPara(p, `/checkout/retorno?pedido=${id}`);
      ok('recusado, volta a oferecer', await aparece(p, /recusado/i, { tempo: 20000 }) && !(await texto(p)).includes('em análise'), (await texto(p)).slice(0, 500));
      ok('sem erro na página', erros.length === 0, erros.join(' | '));
    } finally {
      await contexto.close();
      await limpar();
    }
  },

  async servidor_lembrete(nav, ok) {
    const P = 'TelaLembrete';
    const c = await criarClinica(P);
    const quem = await pessoa(nav, c.email);
    const p = quem.pagina;
    try {
      await escolherUnidade(p, c.nome);
      await irPara(p, '/configuracoes?aba=comunicacao');
      await aparece(p, 'Lembrete automático da consulta');
      ok('clínica nova começa com o lembrete por e-mail ligado', Boolean(await ate(async () => (await chave(p, 'E-mail')) === true)));
      await tocarNaChave(p, 'E-mail');
      const gravou = await ate(async () => (await configDe(c.clinica, 'templates_comunicacao'))?.find((m) => m.id === 'email_lembrete')?.ativo === false);
      ok('desligar grava no banco', Boolean(gravou));
      await irPara(p, '/configuracoes?aba=comunicacao');
      ok('e continua desligado ao voltar à tela', Boolean(await ate(async () => (await chave(p, 'E-mail')) === false)));
      ok('o SMS não muda junto', (await chave(p, 'SMS')) === true);
      await tocarNaChave(p, 'E-mail');
      ok('ligar de novo grava, com o texto de antes', Boolean(await ate(async () => {
        const m = (await configDe(c.clinica, 'templates_comunicacao'))?.find((x) => x.id === 'email_lembrete');
        return m?.ativo === true && /amanhã/.test(m.corpo);
      })));
      ok('sem erro na página', quem.erros.length === 0, quem.erros.join(' | '));
    } finally {
      await quem.fechar();
      await apagarClinica(P);
    }
  },

  async servidor_ajustes(nav, ok) {
    const P = 'TelaAjustes';
    const c = await criarClinica(P);
    const quem = await pessoa(nav, c.email);
    const p = quem.pagina;
    try {
      await escolherUnidade(p, c.nome);
      await irPara(p, '/configuracoes?aba=geral');
      await aparece(p, 'Preferências gerais');
      // Digitação rápida: uma gravação por tecla, e a última é a que tem de ficar.
      await escrever(p, 'Nome para documentos', 'Odonto Rápida do Centro');
      ok('digitar rápido grava o nome inteiro', Boolean(await ate(async () => (await configDe(c.clinica, 'preferencias'))?.nome_clinica === 'Odonto Rápida do Centro')));
      await escrever(p, 'Duração da consulta em minutos', '45');
      ok('a duração da consulta grava 45', Boolean(await ate(async () => (await configDe(c.clinica, 'preferencias'))?.duracao_consulta_padrao === 45)));
      ok('e o nome continua lá', (await configDe(c.clinica, 'preferencias'))?.nome_clinica === 'Odonto Rápida do Centro');

      await clicar(p, 'Taxas');
      await aparece(p, 'PIX');
      await escrever(p, 'Taxa de Débito Visa/Master, em %', '1,99');
      ok('taxa com vírgula grava 1,99', Boolean(await ate(async () => (await configDe(c.clinica, 'taxas_maquininha'))?.find((t) => t.id === 'deb_visa')?.taxa_percentual === 1.99)));
      await escrever(p, 'Taxa de Débito Visa/Master, em %', '');
      ok('apagar o campo e sair não vira zero', (await configDe(c.clinica, 'taxas_maquininha'))?.find((t) => t.id === 'deb_visa')?.taxa_percentual === 1.99);

      await clicar(p, 'Docs');
      await aparece(p, 'Receituário Padrão');
      const modelos = await texto(p);
      ok('os modelos de fábrica não trazem remédio nem CID', !/amoxicilina|dipirona|\d ?mg|\bCID\b/i.test(modelos));
      const excluir = async (nome) => {
        await clicar(p, `Excluir ${nome}`);
        await clicar(p, 'Excluir', { seletor: 'button' });
        await ate(async () => !(await texto(p)).includes('Excluir este modelo de documento?'));
      };
      await excluir('Receituário Padrão');
      await excluir('Atestado de Comparecimento');
      ok('excluir dois modelos seguidos tira os dois, e só eles', Boolean(await ate(async () => {
        const ids = (await configDe(c.clinica, 'modelos_documentos'))?.map((m) => m.id);
        return ids?.includes('doc_contrato_1') && !ids.includes('doc_receita_1') && !ids.includes('doc_atestado_1');
      })));
      ok('sem erro na página', quem.erros.length === 0, quem.erros.join(' | '));
    } finally {
      await quem.fechar();
      await apagarClinica(P);
    }
  },

  async servidor_copias(nav, ok) {
    const P = 'TelaCopias';
    const c = await criarClinica(P);
    const pac = await um('INSERT INTO pacientes (nome, telefone, clinica_id) VALUES ($1, $2, $3) RETURNING id', [`${P} Paciente`, '11977770000', c.clinica]);
    const fica = await um('INSERT INTO pacientes (nome, telefone, clinica_id) VALUES ($1, $2, $3) RETURNING id', [`${P} Outra`, '11977770001', c.clinica]);
    const antes = Number((await um('SELECT coalesce(max(id), 0) AS id FROM backups')).id);
    const dono = await pessoa(nav, DONO);
    const p = dono.pagina;
    try {
      await escolherUnidade(p, c.nome);
      await irPara(p, '/configuracoes?aba=backup');
      await clicar(p, 'Fazer cópia agora', { tempo: 15000 });
      ok('o dono faz uma cópia agora', await aparece(p, 'Cópia de segurança feita.', { tempo: 60000 }));
      const copia = await um('SELECT id, concluido_em, linhas FROM backups WHERE id > $1 ORDER BY id DESC LIMIT 1', [antes]);
      ok('ela está inteira no banco de dados das cópias', Boolean(copia?.concluido_em) && Number(copia.linhas) > 100, JSON.stringify(copia));
      await clicar(p, 'OK', { seletor: 'button' });

      await sql('DELETE FROM pacientes WHERE id = ANY ($1::uuid[])', [[pac.id, fica.id]]);
      await clicar(p, 'Trazer dados de volta');
      await clicar(p, 'Escolha a clínica', { tempo: 20000 });
      // Pela busca da lista: o nome da clínica também está no seletor de unidade, no topo.
      await ate(async () => p.evaluate(() => document.activeElement?.tagName === 'INPUT'));
      await p.keyboard.type(c.nome);
      await p.keyboard.press('Enter');
      ok('a prévia mostra o que falta, com os nomes', await aparece(p, 'Faltam hoje e podem voltar', { tempo: 60000 }) && (await texto(p)).includes(`${P} Paciente`));
      ok('e a prévia não grava nada', !(await um('SELECT id FROM pacientes WHERE id = $1', [pac.id])));
      const marcaveis = () => p.evaluate(() => document.querySelectorAll('input[type=checkbox]').length);
      ok('começa por escolher os pacientes, com ninguém marcado', await marcaveis() >= 2 && await p.evaluate(() => ![...document.querySelectorAll('input[type=checkbox]')].some((i) => i.checked)));
      await clicar(p, 'Tudo o que falta');
      ok('"Tudo o que falta" avisa que volta também o que foi apagado de propósito', await aparece(p, 'também o que foi apagado de propósito'));
      await clicar(p, 'Só alguns pacientes');
      await clicar(p, `${P} Paciente`, { seletor: 'label' });
      await clicar(p, 'Trazer 1 paciente');
      ok('trazer avisa o que voltou', await aparece(p, 'Dados devolvidos', { tempo: 60000 }));
      ok('voltou só quem foi marcado', Boolean(await um('SELECT id FROM pacientes WHERE id = $1', [pac.id])) && !(await um('SELECT id FROM pacientes WHERE id = $1', [fica.id])));
      await clicar(p, 'OK', { seletor: 'button' });
      const sobra = () => um('SELECT count(*)::int AS n FROM backup_partes WHERE chave IS NOT NULL AND dados IS NOT NULL');
      ok('ao fechar, a cópia volta a ocupar só o armazenamento', Boolean(await ate(async () => (await sobra()).n === 0, { tempo: 20000 })));
      ok('o que foi feito fica registrado', Number((await um(`SELECT count(*)::int AS n FROM audit_log WHERE entidade = 'backup' AND entidade_id = $1 AND acao IN ('criou', 'restaurou')`, [String(copia.id)])).n) === 2);
      ok('sem erro na página do dono', dono.erros.length === 0, dono.erros.join(' | '));

      const admin = await pessoa(nav, c.email, { janela: CELULAR });
      await escolherUnidade(admin.pagina, c.nome);
      await irPara(admin.pagina, '/configuracoes?aba=backup');
      ok('o administrador lê que a cópia é diária e com quem falar', await aparece(admin.pagina, 'O Ortus faz uma cópia de segurança por dia.'));
      ok('e não vê o botão de copiar nem as cópias', !(await texto(admin.pagina)).includes('Fazer cópia agora'));
      const barrado = await api(await entrar(c.email), '/api/backup');
      ok('nem pela rota', barrado.status === 403 && !barrado.dados?.copias, JSON.stringify(barrado.dados));
      await admin.fechar();

      const apagada = await api(await entrar(DONO), '/api/backup', { metodo: 'POST', corpo: { acao: 'excluir', id: Number(copia.id) } });
      ok('excluir tira a cópia e os arquivos dela', apagada.status === 200 && !(await um('SELECT id FROM backups WHERE id = $1', [copia.id]))
        && Number((await um('SELECT count(*)::int AS n FROM armazenamento_objetos WHERE caminho LIKE $1', [`backups/${copia.id}/%`])).n) === 0, JSON.stringify(apagada.dados));
    } finally {
      await dono.fechar();
      await apagarClinica(P);
    }
  },
};

// A cópia fotografa o banco inteiro e a devolução prende as tabelas por um instante: roda depois dos outros.
export const sozinhos = ['servidor_copias'];
