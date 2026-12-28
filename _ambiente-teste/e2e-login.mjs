// O login: entrar, continuar dentro, trocar a senha, sair, e o que tem de ser recusado.
// Uso (ambiente no ar): node e2e-login.mjs
import crypto from 'node:crypto';
import { API, api, entrar, env, fim, novoCliente, ok, SENHA, secao, sql } from './util.mjs';

const BIA = 'bia.recepcao@maissorriso.test';
const RUI = 'rui.restrito@maissorriso.test';
const resumo = (chave) => crypto.createHash('sha256').update(chave).digest('hex');
const idDe = async (email) => (await sql('SELECT id FROM auth.users WHERE email = $1', [email]))[0].id;
const sessoes = async (email) => Number((await sql('SELECT count(*) AS n FROM auth.sessoes s JOIN auth.users u ON u.id = s.user_id WHERE u.email = $1', [email]))[0].n);
const ler = (c) => c.from('clinicas').select('id');
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const cru = async (caminho, { metodo = 'POST', corpo, token, tipo = 'application/json' } = {}) => {
  const r = await fetch(`${API}/api${caminho}`, { method: metodo, headers: { ...(corpo === undefined ? {} : { 'content-type': tipo }), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: corpo });
  return { status: r.status, texto: await r.text(), cabecalhos: r.headers };
};

await sql(`DELETE FROM limites_publicos WHERE chave LIKE 'entrar:%'`);

secao('Entrar');
const bia = await entrar(BIA);
ok('entra com e-mail e senha', Boolean(bia.token) && bia.user.email === BIA);
ok('maiúscula e espaço no e-mail não atrapalham', !(await novoCliente().entrar(`  ${BIA.toUpperCase()} `, SENHA)).error);
const errada = await novoCliente().entrar(BIA, 'nao-e-esta');
const ninguem = await novoCliente().entrar('ninguem@lugar.test', 'nao-e-esta');
ok('senha errada é recusada', errada.error?.status === 400 && errada.error.code === 'invalid_credentials', JSON.stringify(errada.error));
ok('e a resposta é igual à de um e-mail sem conta', JSON.stringify(errada.error) === JSON.stringify(ninguem.error), JSON.stringify(ninguem.error));
ok('sem senha nem conta', (await novoCliente().entrar('', '')).error?.status === 400);
await sql(`UPDATE auth.users SET email_confirmed_at = NULL WHERE email = $1`, [RUI]);
ok('conta sem e-mail confirmado não entra', (await novoCliente().entrar(RUI, SENHA)).error?.code === 'email_not_confirmed');
await sql(`UPDATE auth.users SET email_confirmed_at = now(), banned_until = now() + interval '1 day' WHERE email = $1`, [RUI]);
ok('conta bloqueada não entra, e não diz que está bloqueada', (await novoCliente().entrar(RUI, SENHA)).error?.code === 'invalid_credentials');
await sql(`UPDATE auth.users SET banned_until = NULL WHERE email = $1`, [RUI]);
const guardada = (await sql('SELECT encrypted_password AS s FROM auth.users WHERE email = $1', [BIA]))[0].s;
ok('a senha fica guardada em bcrypt', /^\$2[aby]\$\d\d\$/.test(guardada));

secao('O passe');
const [cabeca, meio, fimDoPasse] = bia.token.split('.');
const lido = JSON.parse(Buffer.from(meio, 'base64url'));
ok('vale uma hora e não leva nada além de quem é', lido.exp - lido.iat === 3600 && Object.keys(lido).sort().join() === 'email,exp,iat,iss,sid,sub', Object.keys(lido).join());
ok('com ele, a pessoa lê o que é dela', (await ler(bia.c)).data?.length === 1);
const com = async (token) => (await cru('/dados', { corpo: '{"tabela":"clinicas","op":"count"}', token })).status;
ok('sem ele, nada', await com(undefined) === 401);
ok('mexido, nada', await com(`${cabeca}.${b64({ ...lido, sub: await idDe('gabriel@ortus.test') })}.${fimDoPasse}`) === 401);
ok('sem assinatura ("alg":"none"), nada', await com(`${b64({ alg: 'none', typ: 'JWT' })}.${meio}.`) === 401);
const assinar = (corpo, segredo, alg = 'HS256') => {
  const base = `${b64({ alg, typ: 'JWT' })}.${b64(corpo)}`;
  return `${base}.${crypto.createHmac(alg === 'HS512' ? 'sha512' : 'sha256', segredo).update(base).digest('base64url')}`;
};
ok('assinado com outro segredo, nada', await com(assinar(lido, 'outro-segredo-qualquer-com-mais-de-32-letras')) === 401);
ok('vencido, nada', await com(assinar({ ...lido, iat: lido.iat - 9000, exp: lido.iat - 5400 }, env.ORTUS_JWT_SEGREDO)) === 401);
ok('de outro emissor, nada', await com(assinar({ ...lido, iss: 'outro' }, env.ORTUS_JWT_SEGREDO)) === 401);
ok('com sessão que não existe, nada', await com(assinar({ ...lido, sid: crypto.randomUUID() }, env.ORTUS_JWT_SEGREDO)) === 401);
ok('com sessão que nem é um número de sessão, nada (e sem erro do servidor)', await com(assinar({ ...lido, sid: "x' OR 1=1" }, env.ORTUS_JWT_SEGREDO)) === 401);
ok('o segredo dos agendadores não abre as telas', await com(env.CRON_SECRET) === 401);
const comFicha = (token) => cru('/dados', { corpo: JSON.stringify({ tabela: 'clinicas', op: 'count', ficha: 'a'.repeat(1_500_000) }), token });
ok('quem entrou manda corpo grande (a ficha de um paciente antigo passa de 1 MB)', (await comFicha(bia.token)).status === 200);
ok('com o passe vencido, a resposta é que ele venceu', (await comFicha(assinar({ ...lido, iat: lido.iat - 9000, exp: lido.iat - 5400 }, env.ORTUS_JWT_SEGREDO))).status === 401);
ok('quem não entrou, não: o corpo é lido antes de o login ser conferido', (await comFicha(undefined)).status === 413);

secao('Renovar');
const c = novoCliente();
const primeira = (await c.entrar(BIA, SENHA)).data;
const segunda = (await c.renovar()).data;
ok('a chave vira um passe novo e outra chave', Boolean(segunda) && segunda.refresh_token !== primeira.refresh_token);
ok('só o resumo das chaves fica no banco', (await sql('SELECT count(*)::int AS n FROM auth.chaves WHERE resumo = ANY ($1)', [[primeira.refresh_token, segunda.refresh_token]]))[0].n === 0
  && (await sql('SELECT count(*)::int AS n FROM auth.chaves WHERE resumo = ANY ($1)', [[resumo(primeira.refresh_token), resumo(segunda.refresh_token)]]))[0].n === 2);
const renovar = async (chave) => { const r = await cru('/login/renovar', { corpo: JSON.stringify({ refresh_token: chave }) }); return { status: r.status, ...JSON.parse(r.texto) }; };
const juntas = await Promise.all([1, 2, 3, 4].map(() => renovar(segunda.refresh_token)));
ok('quatro abas renovando juntas: todas continuam dentro', juntas.every((r) => r.status === 200), juntas.map((r) => r.status).join());
// A resposta se perdeu no caminho: a chave seguinte nunca foi usada, e a pessoa tenta de novo muito depois.
const perdida = novoCliente();
const antes = (await perdida.entrar(BIA, SENHA)).data;
await renovar(antes.refresh_token);
await sql(`UPDATE auth.chaves SET trocada_em = now() - interval '3 hours' WHERE resumo = $1`, [resumo(antes.refresh_token)]);
const deVolta = await renovar(antes.refresh_token);
ok('a resposta que se perdeu não tira ninguém do sistema', deVolta.status === 200);
// Agora a seguinte já foi usada: quem aparece com a antiga copiou a chave de alguém.
await renovar(deVolta.refresh_token);
await sql(`UPDATE auth.chaves SET trocada_em = now() - interval '3 hours' WHERE resumo = $1`, [resumo(antes.refresh_token)]);
ok('chave antiga, com a seguinte já usada, é recusada', (await renovar(antes.refresh_token)).status === 400);
ok('e encerra a sessão inteira, inclusive para quem copiou', (await renovar(deVolta.refresh_token)).status === 400);
ok('chave inventada é recusada', (await renovar(crypto.randomBytes(32).toString('base64url'))).code === 'refresh_token_not_found');
// A chave copiada que troca primeiro: o dono troca a mesma, e parece a resposta que se perdeu. Os dois não podem seguir dentro.
const envelhecer = (chave) => sql(`UPDATE auth.chaves SET criada_em = criada_em - interval '2 hours', trocada_em = trocada_em - interval '2 hours' WHERE sessao_id = (SELECT sessao_id FROM auth.chaves WHERE resumo = $1)`, [resumo(chave)]);
const doDono = (await novoCliente().entrar(BIA, SENHA)).data;
const daCopia = await renovar(doDono.refresh_token);
await envelhecer(doDono.refresh_token);
const donoDeNovo = await renovar(doDono.refresh_token);
ok('chave copiada: o dono continua', daCopia.status === 200 && donoDeNovo.status === 200);
await envelhecer(doDono.refresh_token);
ok('a de quem copiou não vale mais', (await renovar(daCopia.refresh_token)).status === 400);
ok('e, ao aparecer, encerra a sessão dos dois', (await renovar(donoDeNovo.refresh_token)).status === 400 && await com(daCopia.access_token) === 401);
const parado = novoCliente();
const doParado = (await parado.entrar(BIA, SENHA)).data;
await sql(`UPDATE auth.sessoes SET usada_em = now() - interval '61 days' WHERE id = $1`, [JSON.parse(Buffer.from(doParado.access_token.split('.')[1], 'base64url')).sid]);
ok('aparelho parado há mais de 60 dias entra de novo com a senha', (await parado.renovar()).error?.status === 400);

secao('Sair');
const [aqui, la] = [novoCliente(), novoCliente()];
await aqui.entrar(BIA, SENHA); await la.entrar(BIA, SENHA);
ok('sair', !(await aqui.sair()).error);
ok('o passe para de valer na hora, sem esperar vencer', (await ler(aqui)).error?.status === 401);
ok('a chave também', (await aqui.renovar()).error?.status === 400);
ok('o outro aparelho continua', (await ler(la)).data?.length === 1);
const vencido = novoCliente();
const doVencido = (await vencido.entrar(BIA, SENHA)).data;
const saiu = await cru('/login/sair', { corpo: JSON.stringify({ refresh_token: doVencido.refresh_token }) });
ok('com o passe vencido, a chave encerra a sessão', saiu.status === 204 && (await vencido.renovar()).error?.status === 400);
ok('chave que não existe não encerra nada nem dá erro', (await cru('/login/sair', { corpo: '{"refresh_token":"x"}' })).status === 204 && (await ler(la)).data?.length === 1);
await la.post('/login/sair', { todos: true });
ok('sair de todos encerra todos', await sessoes(BIA) === 0);

secao('Trocar a senha');
const [um, dois] = [novoCliente(), novoCliente()];
await um.entrar(BIA, SENHA); await dois.entrar(BIA, SENHA);
ok('senha curta é recusada', (await um.trocarSenha('abc1')).error?.code === 'weak_password');
ok('só letras também', (await um.trocarSenha('somenteletras')).error?.code === 'weak_password');
ok('a mesma de antes também', (await um.trocarSenha(SENHA)).error?.code === 'same_password');
ok('longa demais também (o resto dela não valeria nada)', (await um.trocarSenha(`a1${'x'.repeat(80)}`)).error?.code === 'weak_password');
ok('a nova entra', !(await um.trocarSenha('Outra@5678')).error);
ok('quem trocou continua dentro', (await ler(um)).data?.length === 1);
ok('os outros aparelhos saem', (await ler(dois)).error?.status === 401);
ok('a antiga não entra mais', (await novoCliente().entrar(BIA, SENHA)).error?.status === 400);
const comANova = novoCliente();
ok('a nova entra', !(await comANova.entrar(BIA, 'Outra@5678')).error);
await comANova.trocarSenha(SENHA);
const entrarDe = async (endereco, email, senha) => (await fetch(`${API}/api/login/entrar`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': endereco }, body: JSON.stringify({ email, senha }) })).status;
const trocador = novoCliente();
await trocador.entrar(BIA, SENHA);
const entrando = Array.from({ length: 6 }, (_, i) => entrarDe(`198.51.100.${i + 1}`, BIA, SENHA));
await trocador.trocarSenha('Outra@5678');
await Promise.all(entrando);
ok('quem entrava com a senha antiga na hora da troca não sobra dentro', await sessoes(BIA) === 1, String(await sessoes(BIA)));
await trocador.trocarSenha(SENHA);

secao('Link do e-mail');
const novoLink = async (minutos) => {
  const segredo = crypto.randomBytes(32).toString('base64url');
  await sql(`INSERT INTO auth.links (resumo, user_id, tipo, vence_em) VALUES ($1, $2, 'senha', now() + make_interval(mins => $3))`, [resumo(segredo), await idDe(BIA), minutos]);
  return segredo;
};
const link = await novoLink(30);
const peloLink = novoCliente();
ok('entra uma vez', !(await peloLink.entrarPeloLink(link)).error && (await ler(peloLink)).data?.length === 1);
ok('e só uma', (await novoCliente().entrarPeloLink(link)).error?.code === 'otp_expired');
ok('vencido não entra', (await novoCliente().entrarPeloLink(await novoLink(-1))).error?.status === 403);
const [a, b] = await (async () => { const l = await novoLink(30); return Promise.all([novoCliente().entrarPeloLink(l), novoCliente().entrarPeloLink(l)]); })();
ok('dois ao mesmo tempo: só um entra', [a, b].filter((r) => !r.error).length === 1);
const sobra = await novoLink(30);
await peloLink.trocarSenha('Mais@91011');
ok('trocar a senha mata os links que sobraram', (await novoCliente().entrarPeloLink(sobra)).error?.status === 403);
await peloLink.trocarSenha(SENHA);

secao('Muitas tentativas');
await sql(`DELETE FROM limites_publicos WHERE chave LIKE 'entrar:%'`);
let recusas = 0;
for (let i = 0; i < 12; i += 1) if ((await novoCliente().entrar(RUI, `errada${i}`)).error?.status === 429) recusas += 1;
ok('depois de dez senhas erradas, espera', recusas === 2, String(recusas));
ok('nem a certa entra durante a espera', (await novoCliente().entrar(RUI, SENHA)).error?.status === 429);
ok('outra pessoa no mesmo endereço entra', !(await novoCliente().entrar(BIA, SENHA)).error);
await sql(`DELETE FROM limites_publicos WHERE chave LIKE 'entrar:%'`);
const rajada = await Promise.all(Array.from({ length: 30 }, (_, i) => entrarDe('203.0.113.7', RUI, `errada${i}`)));
ok('trinta senhas erradas ao mesmo tempo: só dez são conferidas', rajada.filter((s) => s === 400).length === 10 && rajada.filter((s) => s === 429).length === 20, rajada.join());
ok('e o dono da conta entra, de outro endereço', await entrarDe('203.0.113.8', RUI, SENHA) === 200);
for (const n of [21, 22, 23, 24]) await Promise.all(Array.from({ length: 10 }, (_, i) => entrarDe(`203.0.113.${n}`, RUI, `errada${i}`)));
ok('de muitos endereços, a conta também tem limite', await entrarDe('203.0.113.25', RUI, SENHA) === 429);
ok('que não vale para o endereço de onde a pessoa já entrou', await entrarDe('203.0.113.8', RUI, SENHA) === 200);
await sql(`DELETE FROM limites_publicos WHERE chave LIKE 'entrar:%'`);
for (let i = 0; i < 15; i += 1) await entrarDe('203.0.113.30', BIA, SENHA);
ok('quem acerta não gasta o limite', await entrarDe('203.0.113.30', BIA, SENHA) === 200);
ok('letra que muda de minúscula conforme o programa não abre outra conta de tentativas', await entrarDe('203.0.113.31', RUI.replace('i', 'İ'), SENHA) === 400);
await entrarDe('203.0.113.32', RUI, 'errada');
ok('e-mail e endereço não ficam guardados às claras', (await sql(`SELECT count(*)::int AS n FROM limites_publicos WHERE chave LIKE '%@%' OR chave LIKE '%127.0.0%'`))[0].n === 0);
await sql(`DELETE FROM limites_publicos WHERE chave LIKE 'entrar:%'`);

secao('Conta apagada, pedidos tortos');
const temporaria = (await sql(`INSERT INTO auth.users (email, encrypted_password, email_confirmed_at) VALUES ('some@lugar.test', $1, now()) RETURNING id`, [guardada]))[0].id;
const some = novoCliente();
await some.entrar('some@lugar.test', SENHA);
ok('quem ainda existe', (await api({ token: some.sessao.access_token }, '/api/login/eu')).status === 200);
await sql('DELETE FROM auth.users WHERE id = $1', [temporaria]);
await new Promise((seguir) => setTimeout(seguir, 10_500));
ok('conta apagada para de valer em segundos', (await cru('/login/eu', { metodo: 'GET', token: some.sessao.access_token })).status === 401);
const torto = await cru('/login/entrar', { corpo: '{"email":' });
ok('corpo quebrado: 400 em português, sem pilha de erro', torto.status === 400 && /Pedido inválido/.test(torto.texto) && !/at |Error/.test(torto.texto), torto.texto);
const objeto = await cru('/login/entrar', { corpo: JSON.stringify({ email: { a: 1 }, senha: ['x'] }) });
ok('campo de outro tipo: 400', objeto.status === 400, objeto.texto);
ok('corpo que não é JSON não é lido', (await cru('/login/entrar', { corpo: `email=${BIA}&senha=${SENHA}`, tipo: 'application/x-www-form-urlencoded' })).status === 400);
const vazio = await cru('/nao-existe', { metodo: 'GET', token: bia.token });
ok('endereço que não existe: 404 em português', vazio.status === 404 && /não encontrado/.test(vazio.texto));
ok('nada fica guardado no caminho', vazio.cabecalhos.get('cache-control') === 'no-store' && !vazio.cabecalhos.get('x-powered-by'));

fim();
