// Fumaça da demonstração publicada (DEMO_PUBLICA=1).
//
//   node fumaca-demo.mjs fora         compra → pagamento → webhook → conta → e-mail, pela internet, sem senha
//   sudo node fumaca-demo.mjs dentro  na VPS: a Ana entra, guarda um arquivo e o baixa, liga e desliga o Google de teste
//
// Na VPS, a senha das contas de exemplo vem de /etc/ortus-demo/mentira.env e não é impressa.
import crypto from 'node:crypto';
import fs from 'node:fs';

const SITE = process.env.SITE || 'https://ortus.trinityforce.duckdns.org';
const API = process.env.API || 'https://api.ortus.trinityforce.duckdns.org';
const [modo] = process.argv.slice(2);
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
  ok('compra aberta: resposta leva à tela do provedor (endereço público)', r.status === 200 && String(compra.url || '').startsWith(`${API}/provedor/pagar?pref=`), JSON.stringify(compra));
  const pref = new URL(compra.url).searchParams.get('pref');

  const tela = await fetch(compra.url).then((x) => x.text());
  ok('tela de pagamento abre com o valor do plano', /Pagar com Pix/.test(tela) && /197,00/.test(tela));

  const pago = await fetch(`${API}/provedor/pagar/acao`, {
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

  const caixa = await fetch(`${API}/caixa?para=${encodeURIComponent(email)}`).then((x) => x.text());
  const link = (caixa.match(/href="(https:\/\/[^"]+\/(?:primeiro-acesso|acesso)[^"]*)"/) || [])[1]?.replace(/&amp;/g, '&') || '';
  ok('e-mail de acesso na caixa da demonstração', /Abrir link/.test(caixa) && Boolean(link), caixa.slice(0, 120));
  ok('link do e-mail aponta para o site publicado', link.startsWith(SITE), link.slice(0, 80));

  const fechada = await fetch(`${API}/caixa?para=ana.admin@maissorriso.test`).then((x) => x.text());
  ok('caixa de conta de exemplo fica fechada', /caixa dela fica fechada/.test(fechada));

  // Um redirecionamento no caminho transformaria o POST em GET, e nenhum arquivo subiria.
  const envio = await fetch(`${SITE}/api/armazenamento`, { method: 'POST', headers: json, body: '{}', redirect: 'manual' });
  ok('o pedido de envio de arquivo chega à API como foi feito', envio.status === 401, String(envio.status));

  // Google Agenda: só o consentimento é público; token, agenda e controles de teste, não.
  ok('rotina rápida sem o segredo: 401', (await fetch(`${SITE}/api/rotinas/rapida`)).status === 401);
  const consentimento = await fetch(`${API}/google/o/oauth2/v2/auth?client_id=teste-ortus&redirect_uri=${encodeURIComponent(`${SITE}/api/google/retorno`)}&state=x`);
  ok('consentimento do Google de teste abre pela internet', consentimento.status === 200 && /Permitir/.test(await consentimento.text()));
  for (const caminho of ['/google/_teste/estado', '/google/calendar/v3/calendars/primary/events', '/google/userinfo']) {
    const r = await fetch(`${API}${caminho}`);
    ok(`Google de teste fechado para fora: ${caminho}`, r.status === 403 || r.status === 404, String(r.status));
  }
  const tokenFora = await fetch(`${API}/google/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&client_id=teste-ortus&refresh_token=x' });
  ok('Google de teste fechado para fora: /google/token', tokenFora.status === 403 || tokenFora.status === 404, String(tokenFora.status));
  fim();
}

async function sessao() {
  const [, senha] = /^SENHA_DEMO=(.+)$/m.exec(fs.readFileSync('/etc/ortus-demo/mentira.env', 'utf8')) || [];
  const chamar = (caminho, init = {}) => fetch(`${SITE}${caminho}`, { ...init, headers: { 'content-type': 'application/json', ...(passe ? { authorization: `Bearer ${passe}` } : {}), ...(init.headers || {}) } });
  let passe = '';
  const r = await chamar('/api/login/entrar', { method: 'POST', body: JSON.stringify({ email: 'ana.admin@maissorriso.test', senha }) });
  passe = (await r.json()).access_token;
  if (!passe) throw new Error(`login falhou (${r.status})`);
  return chamar;
}

async function arquivo(chamar) {
  const lidos = await chamar('/api/dados', { method: 'POST', body: JSON.stringify({ tabela: 'pacientes', op: 'select', campos: 'id, nome', ordem: [{ col: 'nome', asc: true }], limite: 1 }) }).then((r) => r.json());
  ok('a Ana lê os pacientes da clínica dela', lidos.dados?.length === 1, JSON.stringify(lidos).slice(0, 160));
  const conteudo = 'arquivo de fumaca da demonstracao\n';
  const caminho = `pacientes/${lidos.dados[0].id}/documentos/fumaca-${crypto.randomBytes(3).toString('hex')}.txt`;
  const p = await chamar('/api/armazenamento', { method: 'POST', body: JSON.stringify({ acao: 'preparar', caminho, tamanho: Buffer.byteLength(conteudo), contentType: 'text/plain' }) });
  const { modo: destino, url } = await p.json();
  ok('licença de envio', p.ok && destino === 'r2' && url.startsWith(API), `${p.status} ${destino}`);
  const envio = await fetch(url, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: conteudo });
  ok('o arquivo vai direto para o armazenamento', envio.ok, String(envio.status));
  const c = await chamar('/api/armazenamento', { method: 'POST', body: JSON.stringify({ acao: 'confirmar', caminho }) });
  ok('confirmar o envio (cota registrada)', c.ok, `${c.status} ${(await c.text().catch(() => '')).slice(0, 160)}`);
  const b = await chamar(`/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`);
  const texto = await b.text();
  ok('baixar pela rota do Ortus devolve o mesmo conteúdo', b.ok && texto === conteudo, `${b.status} ${texto.slice(0, 80)}`);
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
  ok('conectar leva ao consentimento público com o retorno do site', url.origin === API && url.searchParams.get('redirect_uri') === `${SITE}/api/google/retorno`, con.url || JSON.stringify(con));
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
else if (modo === 'dentro') {
  const chamar = await sessao();
  await arquivo(chamar);
  await google(chamar);
  fim();
} else { console.log('uso: node fumaca-demo.mjs fora | dentro'); process.exit(2); }
