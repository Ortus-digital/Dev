// Fumaça de um ambiente publicado com dados de exemplo (develop, staging).
//
//   node fumaca-ambiente.mjs fora https://develop.ortus.digital
//       compra → pagamento → webhook → conta → e-mail, pela internet, sem senha
//   sudo node fumaca-ambiente.mjs dentro ortus-develop
//       na VPS: a Ana entra, guarda um arquivo, o baixa e o apaga, liga e desliga o Google de teste
//
// Na VPS, o endereço e a senha das contas de exemplo vêm de /etc/<sistema>/mentira.env. A senha não é impressa.
import crypto from 'node:crypto';
import fs from 'node:fs';

const [modo, qual] = process.argv.slice(2);
if (!['fora', 'dentro'].includes(modo) || !qual) {
  console.error('uso: node fumaca-ambiente.mjs fora <endereço> | dentro <sistema>');
  process.exit(2);
}
const daqui = modo === 'dentro' ? Object.fromEntries([...fs.readFileSync(`/etc/${qual}/mentira.env`, 'utf8').matchAll(/^([A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1], m[2]])) : {};
const SITE = (modo === 'dentro' ? daqui.APP_URL : qual).replace(/\/$/, '');
let falhas = 0;
const ok = (nome, cond, extra = '') => {
  if (!cond) falhas += 1;
  console.log(`${cond ? 'OK   ' : 'FALHA'} ${nome}${!cond && extra ? ` — ${extra}` : ''}`);
};
const fim = () => { console.log(falhas ? `\n${falhas} falha(s)` : '\ntudo certo'); process.exit(falhas ? 1 : 0); };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function fora() {
  const marca = crypto.randomBytes(3).toString('hex');
  const email = `fumaca.${marca}@exemplo.test`;
  const json = { 'content-type': 'application/json', origin: SITE };

  const vitrine = await fetch(`${SITE}/api/public/assinatura/planos`).then((r) => r.json());
  ok('vitrine: assinatura disponível com os três planos', vitrine.disponivel === true && (vitrine.planos || []).length === 3, JSON.stringify(vitrine).slice(0, 200));

  const outra = await fetch(`${SITE}/api/public/assinatura/checkout`, { method: 'POST', headers: { ...json, origin: 'https://golpe.example' }, body: '{}' });
  ok('compra pedida por outra origem: recusada', outra.status === 403, String(outra.status));

  const r = await fetch(`${SITE}/api/public/assinatura/checkout`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ plano: 'profissional', clinica: `Clínica Fumaça ${marca}`, responsavel: 'Teste Fumaça', email, telefone: '(11) 98888-7777', aceite: true }),
  });
  const compra = await r.json().catch(() => ({}));
  ok('compra aberta: resposta leva à tela do provedor (endereço público)', r.status === 200 && String(compra.url || '').startsWith(`${SITE}/provedor/pagar?pref=`), JSON.stringify(compra));
  const pref = new URL(compra.url).searchParams.get('pref');

  const tela = await fetch(compra.url).then((x) => x.text());
  ok('tela de pagamento abre com o valor do plano', /Pagar com Pix/.test(tela) && /197,00/.test(tela));

  const pago = await fetch(`${SITE}/provedor/pagar/acao`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ pref, acao: 'pix' }).toString(),
  });
  const volta = pago.headers.get('location') || '';
  ok('pagar com Pix volta para o retorno do site', pago.status === 303 && volta.startsWith(`${SITE}/checkout/retorno`), `${pago.status} ${volta.slice(0, 80)}`);

  let sit = {};
  for (let i = 0; i < 20; i += 1) {
    sit = await fetch(`${SITE}/api/public/assinatura/pedido?id=${compra.pedido}`).then((x) => x.json()).catch(() => ({}));
    if (sit.conta_criada) break;
    await espera(500);
  }
  ok('webhook assinado chegou, pagamento relido e conta criada', sit.conta_criada === true && sit.pagamento_status === 'aprovado', JSON.stringify(sit));

  const caixa = await fetch(`${SITE}/caixa?para=${encodeURIComponent(email)}`).then((x) => x.text());
  const link = (caixa.match(/href="(https:\/\/[^"]+\/(?:primeiro-acesso|acesso)[^"]*)"/) || [])[1]?.replace(/&amp;/g, '&') || '';
  ok('e-mail de acesso na caixa de mentira', /Abrir link/.test(caixa) && Boolean(link), caixa.slice(0, 120));
  ok('link do e-mail aponta para o site publicado', link.startsWith(SITE), link.slice(0, 80));

  const fechada = await fetch(`${SITE}/caixa?para=ana.admin@maissorriso.test`).then((x) => x.text());
  ok('caixa de conta de exemplo fica fechada', /caixa dela fica fechada/.test(fechada));

  // Um redirecionamento no caminho transformaria o POST em GET, e nenhum arquivo subiria.
  const envio = await fetch(`${SITE}/api/armazenamento`, { method: 'POST', headers: json, body: '{}', redirect: 'manual' });
  ok('o pedido de envio de arquivo chega à API como foi feito', envio.status === 401, String(envio.status));

  // Google Agenda: só o consentimento é público; token, agenda e controles de teste, não.
  ok('rotina rápida sem o segredo: 401', (await fetch(`${SITE}/api/rotinas/rapida`)).status === 401);
  const consentimento = await fetch(`${SITE}/google/o/oauth2/v2/auth?client_id=teste-ortus&redirect_uri=${encodeURIComponent(`${SITE}/api/google/retorno`)}&state=x`);
  ok('consentimento do Google de teste abre pela internet', consentimento.status === 200 && /Permitir/.test(await consentimento.text()));
  // Estes nem chegam ao serviço de mentira: caem no site, que manda quem não entrou para o login.
  for (const [metodo, caminho] of [['GET', '/google/_teste/estado'], ['GET', '/google/calendar/v3/calendars/primary/events'], ['GET', '/google/userinfo'], ['POST', '/google/token'], ['GET', '/_teste/emails'], ['POST', '/_teste/sql'], ['GET', '/provedor/_teste/estado'], ['POST', '/resend/emails']]) {
    const r = await fetch(`${SITE}${caminho}`, { method: metodo, redirect: 'manual' });
    ok(`fechado para fora: ${metodo} ${caminho}`, r.status >= 400 || /\/login/.test(r.headers.get('location') || ''), `${r.status} ${r.headers.get('location')}`);
  }
  fim();
}

async function sessao() {
  const chamar = (caminho, init = {}) => fetch(`${SITE}${caminho}`, { ...init, headers: { 'content-type': 'application/json', ...(passe ? { authorization: `Bearer ${passe}` } : {}), ...(init.headers || {}) } });
  let passe = '';
  const r = await chamar('/api/login/entrar', { method: 'POST', body: JSON.stringify({ email: 'ana.admin@maissorriso.test', senha: daqui.SENHA_DEMO }) });
  passe = (await r.json()).access_token;
  if (!passe) throw new Error(`login falhou (${r.status})`);
  return chamar;
}

async function arquivo(chamar) {
  const lidos = await chamar('/api/dados', { method: 'POST', body: JSON.stringify({ tabela: 'pacientes', op: 'select', campos: 'id, nome', ordem: [{ col: 'nome', asc: true }], limite: 1 }) }).then((r) => r.json());
  ok('a Ana lê os pacientes da clínica dela', lidos.dados?.length === 1, JSON.stringify(lidos).slice(0, 160));
  const conteudo = 'arquivo de fumaca do ambiente\n';
  const caminho = `pacientes/${lidos.dados[0].id}/documentos/fumaca-${crypto.randomBytes(3).toString('hex')}.txt`;
  const p = await chamar('/api/armazenamento', { method: 'POST', body: JSON.stringify({ acao: 'preparar', caminho, tamanho: Buffer.byteLength(conteudo), contentType: 'text/plain' }) });
  const { modo: destino, url } = await p.json();
  ok('licença de envio', p.ok && destino === 'disco' && url.startsWith(`${SITE}/api/armazenamento/envio?`), `${p.status} ${destino}`);
  const envio = await fetch(url, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: conteudo });
  ok('o arquivo vai para o disco do ambiente', envio.ok, String(envio.status));
  const c = await chamar('/api/armazenamento', { method: 'POST', body: JSON.stringify({ acao: 'confirmar', caminho }) });
  ok('confirmar o envio (cota registrada)', c.ok, `${c.status} ${(await c.text().catch(() => '')).slice(0, 160)}`);
  const b = await chamar(`/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`);
  const texto = await b.text();
  ok('baixar pela rota do Ortus devolve o mesmo conteúdo', b.ok && texto === conteudo, `${b.status} ${texto.slice(0, 80)}`);
  const a = await chamar('/api/armazenamento', { method: 'POST', body: JSON.stringify({ acao: 'apagar', caminhos: [caminho] }) });
  const depois = await chamar(`/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`);
  ok('apagar tira o arquivo', a.ok && depois.status === 404, `${a.status} ${depois.status}`);
}

async function google(chamar) {
  const st = await chamar('/api/google/status').then((r) => r.json());
  ok('perfil: integração do Google ligada', st.integracao === true, JSON.stringify(st));
  if (st.conectado) await chamar('/api/google/desconectar', { method: 'POST', body: '{}' });
  const pedido = await chamar('/api/google/conectar', { method: 'POST', body: '{}' });
  const con = await pedido.json();
  // Só o navegador que começou termina a conexão: o retorno confere este cookie.
  const cookie = pedido.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const url = new URL(con.url || 'http://x/');
  ok('conectar leva ao consentimento público com o retorno do site', url.origin === SITE && url.searchParams.get('redirect_uri') === `${SITE}/api/google/retorno`, con.url || JSON.stringify(con));
  const ida = await fetch(`${con.url}&auto=1&conta=fumaca@google.test`, { redirect: 'manual' });
  const alheio = await fetch(ida.headers.get('location') || `${SITE}/`, { redirect: 'manual' });
  ok('outro navegador não termina a conexão', /google=erro$/.test(alheio.headers.get('location') || ''), String(alheio.headers.get('location')));
  const volta = await fetch(ida.headers.get('location') || `${SITE}/`, { redirect: 'manual', headers: { cookie } });
  ok('o retorno conecta e volta ao perfil', /\/perfil\?google=conectado$/.test(volta.headers.get('location') || ''), `${ida.status} ${volta.status} ${volta.headers.get('location')}`);
  const st2 = await chamar('/api/google/status').then((r) => r.json());
  ok('perfil mostra a conta conectada', st2.conectado === true && st2.email === 'fumaca@google.test', JSON.stringify(st2));
  const envio = await chamar('/api/google/empurrar', { method: 'POST', body: '{}' }).then((r) => r.json());
  ok('as consultas da Ana vão para o Google de teste', envio.enviados > 0 && envio.falhas === 0, JSON.stringify(envio));
  const des = await chamar('/api/google/desconectar', { method: 'POST', body: '{}' });
  const st3 = await chamar('/api/google/status').then((r) => r.json());
  ok('desligar volta ao estado inicial', des.ok && st3.conectado === false, JSON.stringify(st3));
}

if (modo === 'fora') await fora();
else {
  const chamar = await sessao();
  await arquivo(chamar);
  await google(chamar);
  fim();
}
