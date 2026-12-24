// Credenciais do Mercado Pago em Painel SaaS → Integrações: a API cifra e não
// devolve os segredos, só os 4 últimos; a linha ativa tem prioridade sobre
// MERCADOPAGO_ACCESS_TOKEN / MERCADOPAGO_WEBHOOK_SECRET e o checkout passa a
// usá-la. Credencial que o Mercado Pago recusa conta como não configurada.
import { SEGREDO_CRON, api, entrar, env, sql, ok, fim, secao } from './util.mjs';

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
ok('credencial errada no painel fecha a venda (o painel tem prioridade), sem mandar a pessoa insistir',
  falha.status === 503 && /suporte/.test(falha.dados?.error || '') && !/tente de novo/i.test(falha.dados?.error || ''), JSON.stringify(falha.dados));
const recusadoNoUso = await api(gabriel, '/api/super-admin/integracoes');
const vitrineFechada = await api(null, '/api/public/assinatura/planos');
ok('o painel diz que o Mercado Pago não aceita o token, e a página de planos não vende',
  recusadoNoUso.dados?.mercadopago?.tokenRecusado === true && recusadoNoUso.dados.mercadopago.pronto === false && vitrineFechada.dados?.disponivel === false,
  JSON.stringify([recusadoNoUso.dados?.mercadopago, vitrineFechada.dados?.disponivel]));

// A Public Key também começa com APP_USR-: colada no lugar do Access Token, o Mercado Pago recusa tudo.
const [guardado] = await sql(`SELECT ativo, segredo_cifrado FROM plataforma_integracoes WHERE chave = 'mercadopago'`);
const chaveErrada = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'APP_USR-esta-e-a-public-key', webhookSecret: 'segredo-do-webhook-local' } });
const [semMudar] = await sql(`SELECT ativo, segredo_cifrado FROM plataforma_integracoes WHERE chave = 'mercadopago'`);
ok('token que o Mercado Pago recusa não é salvo ligado, e a frase diz qual copiar',
  chaveErrada.status === 400 && /Access Token das credenciais de produção/.test(chaveErrada.dados?.error || '') && semMudar.segredo_cifrado === guardado.segredo_cifrado, JSON.stringify(chaveErrada.dados));

await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'TEST-token-local-0001', webhookSecret: 'segredo-do-webhook-local' } });
await sql(`DELETE FROM limites_publicos`);
const bom = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { plano: 'basico', clinica: 'Clínica Teste MP 2', responsavel: 'Testador', email: 'mp.teste2@x.test', telefone: '(11) 98888-7777', aceite: true } });
ok('credencial certa no painel volta a abrir cobrança', bom.status === 200 && Boolean(bom.dados?.pedido), JSON.stringify(bom.dados).slice(0, 200));

await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: false } });
const off = await api(gabriel, '/api/super-admin/integracoes');
ok('desligado volta a usar o ambiente',
  off.dados?.mercadopago?.origem === 'ambiente' && off.dados.mercadopago.ativo === false
  && off.dados.mercadopago.painelTokenDefinido === true, JSON.stringify(off.dados?.mercadopago));

// O token vale quando é salvo e é revogado depois, com uma clínica já em modo de consulta e a fatura em aberto.
const provedor = (corpo) => fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/provedor/_teste/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
const rotina = async () => (await api(null, '/api/assinaturas/processar', { cabecalhos: { authorization: `Bearer ${SEGREDO_CRON}` } })).dados;
const comprar = async (n) => { await sql(`DELETE FROM limites_publicos`); return api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { plano: 'basico', clinica: 'Clínica Teste MP', responsavel: 'Testador', email: `mp.teste${n}@x.test`, telefone: '(11) 98888-7777', aceite: true } }); };
const [redeMP] = await sql(`INSERT INTO redes (nome, plano, valor_mensal_centavos, dia_vencimento, cobranca_automatica, contato_email) VALUES ('E2E Mercado Pago', 'basico', 9700, 10, true, 'e2e.mp@x.test') RETURNING id`);
await sql(`INSERT INTO clinicas (nome, rede_id, is_matriz) VALUES ('E2E Mercado Pago', $1, true)`, [redeMP.id]);
await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date - 20)::date, current_date - 20, 9700)`, [redeMP.id]);
await sql(`UPDATE redes SET regua_desde = current_date - 30 WHERE id = $1`, [redeMP.id]);
const situacaoMP = async () => (await sql(`SELECT assinatura_recalcular($1) ->> 'depois' AS estado`, [redeMP.id]))[0].estado;
await provedor({ token: 'APP_USR-local-0002' });
const novoToken = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'APP_USR-local-0002', webhookSecret: 'segredo-do-webhook-local' } });
ok('token de produção que o Mercado Pago aceita é salvo e a cobrança fica pronta', novoToken.status === 200 && (await api(gabriel, '/api/super-admin/integracoes')).dados?.mercadopago?.pronto === true, JSON.stringify(novoToken.dados));
ok('a clínica com 20 dias de atraso está em modo de consulta', await situacaoMP() === 'bloqueada', await situacaoMP());
await provedor({ token: 'APP_USR-outro' });
const semToken = await comprar(3);
const passada = await rotina();
const [prazoMP] = await sql(`SELECT bloqueio_suspenso_ate > current_date + 3 AS tem FROM redes WHERE id = $1`, [redeMP.id]);
ok('token revogado: a venda fecha e ninguém fica bloqueado sem ter como pagar',
  semToken.status === 503 && passada?.provedor_configurado === false && prazoMP?.tem === true && await situacaoMP() !== 'bloqueada', JSON.stringify([semToken.dados, passada, prazoMP]));
await api(null, '/api/saude/vigia', { cabecalhos: { authorization: `Bearer ${SEGREDO_CRON}` } });
const [alertaMP] = await sql(`SELECT detalhe FROM alertas_operacao WHERE chave = 'config:pagamento'`);
ok('e os donos são avisados do motivo', /não aceita o Access Token/.test(alertaMP?.detalhe || ''), JSON.stringify(alertaMP));
await provedor({ token: 'TEST-token-local-0001' });
await sql(`DELETE FROM alertas_operacao WHERE chave = 'config:pagamento'`);
await sql(`DELETE FROM assinatura_avisos WHERE rede_id = $1`, [redeMP.id]);
await sql(`DELETE FROM faturas WHERE rede_id = $1`, [redeMP.id]);
await sql(`DELETE FROM clinicas WHERE rede_id = $1`, [redeMP.id]);
await sql(`DELETE FROM redes WHERE id = $1`, [redeMP.id]);
await sql(`DELETE FROM plataforma_integracoes WHERE chave = 'mercadopago'`);
await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true, accessToken: 'TEST-token-local-0001', webhookSecret: 'segredo-do-webhook-local' } });
await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: false } });

const religa = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: true } });
const on = await api(gabriel, '/api/super-admin/integracoes');
ok('religar sem redigitar mantém as credenciais guardadas', religa.status === 200 && on.dados?.mercadopago?.origem === 'painel' && on.dados.mercadopago.ativo === true, JSON.stringify(on.dados?.mercadopago));

fim();
