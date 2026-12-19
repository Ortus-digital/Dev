// Credenciais do Mercado Pago em Painel SaaS → Integrações: a API cifra e não
// devolve os segredos, só os 4 últimos; a linha ativa tem prioridade sobre
// MERCADOPAGO_ACCESS_TOKEN / MERCADOPAGO_WEBHOOK_SECRET e o checkout passa a
// usá-la (credencial errada no painel derruba a cobrança).
import { api, entrar, sql, ok, fim, secao } from './util.mjs';

const gabriel = await entrar('gabriel@ortus.test');
const ana = await entrar('ana.admin@maissorriso.test');

secao('Integrações — Mercado Pago');
// Nasce sem a linha do painel: valem as variáveis de ambiente do dev.mjs.
await sql(`DELETE FROM plataforma_integracoes WHERE chave = 'mercadopago'`);
const antes = await api(gabriel, '/api/super-admin/integracoes');
ok('GET traz o bloco do Mercado Pago usando o ambiente',
  antes.status === 200 && antes.dados?.mercadopago?.origem === 'ambiente'
  && antes.dados.mercadopago.tokenDefinido === true && antes.dados.mercadopago.tokenFinal === '0001'
  && antes.dados.mercadopago.webhookDefinido === true && antes.dados.mercadopago.webhookFinal === 'ocal',
  JSON.stringify(antes.dados?.mercadopago));
ok('URL do webhook aponta para o app', /\/api\/pagamentos\/webhook$/.test(antes.dados?.mercadopago?.urlWebhook || ''), antes.dados?.mercadopago?.urlWebhook);
ok('a resposta não vaza os segredos', !JSON.stringify(antes.dados).includes('TEST-token-local-0001') && !JSON.stringify(antes.dados).includes('segredo-do-webhook-local'));
ok('administrador de clínica não vê', (await api(ana, '/api/super-admin/integracoes')).status === 403);
ok('sem login, 401', (await api(null, '/api/super-admin/integracoes')).status === 401);
ok('administrador de clínica não salva',
  (await api(ana, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'x', webhookSecret: 'y' } })).status === 403);

const vazio = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true } });
ok('ligar sem credenciais é recusado', vazio.status === 400, JSON.stringify(vazio.dados));
const soToken = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'TEST-x' } });
ok('ligar só com o Access Token é recusado', soToken.status === 400 && /segredo/i.test(soToken.dados?.error || ''), JSON.stringify(soToken.dados));

const salvo = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'TEST-token-local-0001', webhookSecret: 'segredo-do-webhook-local' } });
const [linha] = await sql(`SELECT ativo, segredo_cifrado, config FROM plataforma_integracoes WHERE chave = 'mercadopago'`);
const depois = await api(gabriel, '/api/super-admin/integracoes');
ok('salva cifrado no banco', salvo.status === 200 && linha?.ativo === true
  && String(linha.segredo_cifrado).startsWith('v1:') && !String(linha.segredo_cifrado).includes('TEST-token'), JSON.stringify(linha));
ok('o GET passa a mostrar origem painel e só os 4 últimos',
  depois.dados?.mercadopago?.origem === 'painel' && depois.dados.mercadopago.tokenFinal === '0001'
  && depois.dados.mercadopago.webhookFinal === 'ocal' && !JSON.stringify(depois.dados).includes('segredo-do-webhook-local'),
  JSON.stringify(depois.dados?.mercadopago));

const mantem = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: '', webhookSecret: '' } });
const [linha2] = await sql(`SELECT segredo_cifrado FROM plataforma_integracoes WHERE chave = 'mercadopago'`);
ok('salvar com os campos vazios mantém o que já estava guardado', mantem.status === 200 && linha2.segredo_cifrado === linha.segredo_cifrado);

// Precedência: com credencial errada no painel, o checkout falha (o ambiente ainda tem as certas).
await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'TEST-errado-9999', webhookSecret: 'segredo-errado' } });
await sql(`DELETE FROM limites_publicos`);
const falha = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { plano: 'basico', clinica: 'Clínica Teste MP', responsavel: 'Testador', email: 'mp.teste1@x.test', telefone: '(11) 98888-7777', aceite: true } });
ok('credencial errada no painel faz o checkout falhar (o painel tem prioridade)', falha.status === 502, JSON.stringify(falha.dados));

await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'TEST-token-local-0001', webhookSecret: 'segredo-do-webhook-local' } });
await sql(`DELETE FROM limites_publicos`);
const bom = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { plano: 'basico', clinica: 'Clínica Teste MP 2', responsavel: 'Testador', email: 'mp.teste2@x.test', telefone: '(11) 98888-7777', aceite: true } });
ok('credencial certa no painel volta a abrir cobrança', bom.status === 200 && Boolean(bom.dados?.pedido), JSON.stringify(bom.dados).slice(0, 200));

await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: false } });
const off = await api(gabriel, '/api/super-admin/integracoes');
ok('desligado volta a usar o ambiente',
  off.dados?.mercadopago?.origem === 'ambiente' && off.dados.mercadopago.ativo === false
  && off.dados.mercadopago.painelTokenDefinido === true, JSON.stringify(off.dados?.mercadopago));

const religa = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true } });
const on = await api(gabriel, '/api/super-admin/integracoes');
ok('religar sem redigitar mantém as credenciais guardadas', religa.status === 200 && on.dados?.mercadopago?.origem === 'painel' && on.dados.mercadopago.ativo === true, JSON.stringify(on.dados?.mercadopago));

fim();
