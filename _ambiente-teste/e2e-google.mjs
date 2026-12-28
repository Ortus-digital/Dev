// Google Agenda — ponta a ponta, com o Google falso do ambiente (/google). Cobre a tela de Integrações, conectar pelo
// consentimento (só o navegador que começou), enviar/remarcar/cancelar/excluir,
// duas telas enviando juntas, Google fora do ar, horários ocupados lidos do
// Google, permissão retirada, desligar e ligar de novo.
import { APP, SEGREDO_CRON, api, entrar, env, fim, ok, secao, sql } from './util.mjs';

const GOOGLE = `${env.URL_DO_TESTE}/google`;
/** O endereço que o Ortus dá ao Google. Quando só a API está no ar, a volta vai direto a ela, pelo mesmo caminho. */
const RETORNO = `${env.NEXT_PUBLIC_APP_URL}/api/google/retorno`;
const voltar = (endereco, cookie) => {
  const { pathname, search } = new URL(endereco);
  return fetch(`${APP}${pathname}${search}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
};
const google = async (caminho, opcoes) => (await fetch(`${GOOGLE}${caminho}`, opcoes)).json();
const estadoGoogle = () => google('/_teste/estado');
const falhaGoogle = (ligar) => google(`/_teste/falha?ligar=${ligar ? 1 : 0}`);
const rotinaRapida = async () => {
  const r = await fetch(`${APP}/api/rotinas/rapida`, { method: 'POST', headers: { authorization: `Bearer ${SEGREDO_CRON}` } });
  return { status: r.status, dados: await r.json().catch(() => null) };
};
const CONTA = 'ana.e2e@google.test';
const eventosDaConta = async () => (await estadoGoogle()).eventos?.[CONTA] || [];
const eventoDe = async (agendamentoId) => (await eventosDaConta()).find((e) => e.extendedProperties?.private?.ortus_agendamento === String(agendamentoId));
const vivos = (lista) => lista.filter((e) => e.status !== 'cancelled');
/** O cookie que prende a volta do Google ao navegador que começou. */
const cookieDe = (resposta) => (resposta.cabecalhos.get('set-cookie') || '').split(';')[0];
/** Vai ao consentimento do Google, aceita e volta para o Ortus como o navegador voltaria. */
async function conectarComo(quem, conta, extra = '') {
  const con = await api(quem, '/api/google/conectar', { metodo: 'POST', corpo: {} });
  const ida = await fetch(`${con.dados.url}&auto=1&conta=${encodeURIComponent(conta)}${extra}`, { redirect: 'manual' });
  return voltar(ida.headers.get('location') || RETORNO, cookieDe(con));
}
/** Espera algo que o servidor termina depois de responder. */
async function ate(condicao, segundos = 15) {
  for (let i = 0; i < segundos * 2; i += 1) {
    if (await condicao()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}
const diaUtc = (dias, hora, minuto = 0) => {
  const d = new Date(Date.now() + dias * 86_400_000);
  d.setUTCHours(hora, minuto, 0, 0);
  return d.toISOString();
};

const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const gabriel = await entrar('gabriel@ortus.test');
const [clinA] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const cA = Number(clinA.id);
const [profAna] = await sql(`SELECT id FROM profissionais WHERE user_id = $1`, [ana.user.id]);
const profAnaId = Number(profAna.id);
const [pac] = await sql(`SELECT id, nome FROM pacientes WHERE clinica_id = $1 AND nome LIKE '% %' ORDER BY id LIMIT 1`, [cA]);
const [primeiroNome, ...resto] = pac.nome.trim().split(/\s+/);
const criados = [];

async function esvaziarFila(quem = ana) {
  let ultimo = null;
  for (let i = 0; i < 20; i += 1) {
    ultimo = await api(quem, '/api/google/empurrar', { metodo: 'POST', corpo: {} });
    const [{ n }] = await sql(`SELECT count(*)::int AS n FROM google_fila WHERE clinica_id = $1 AND proxima_tentativa_em <= now()`, [cA]);
    if (Number(n) === 0) break;
  }
  return ultimo;
}
async function marcar(dados) {
  const r = await bia.c.from('agendamentos').insert({
    clinica_id: cA, paciente_id: pac.id, profissional_id: profAnaId, status: 'agendado', cor: 'blue', ...dados,
  }).select('id').single();
  if (r.data?.id) criados.push(r.data.id);
  return r;
}

// Rodar de novo no mesmo servidor não pode herdar eventos das execuções anteriores.
await fetch(`${GOOGLE}/_teste/estado`, { method: 'DELETE' });

try {
  secao('Integrações (Painel SaaS)');
  const cfg = await api(gabriel, '/api/super-admin/integracoes');
  ok('a equipe da Ortus vê a integração do Google ligada com o cliente de teste',
    cfg.status === 200 && cfg.dados?.google?.clientId === 'teste-ortus' && cfg.dados.google.ativo === true && cfg.dados.google.modoTeste === true, JSON.stringify(cfg.dados));
  ok('a tela mostra a URI de retorno para cadastrar no Google', /\/api\/google\/retorno$/.test(cfg.dados?.google?.urlRetorno || ''), cfg.dados?.google?.urlRetorno);
  ok('o servidor tem a chave para cifrar o segredo', cfg.dados?.cifraDisponivel === true);
  ok('administrador de clínica não vê as credenciais', (await api(ana, '/api/super-admin/integracoes')).status === 403);
  ok('administrador de clínica não troca as credenciais',
    (await api(ana, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { ativo: true, clientId: '1-a.apps.googleusercontent.com', clientSecret: 'x' } })).status === 403);
  ok('sem login, nada', (await api(null, '/api/super-admin/integracoes')).status === 401);
  const semSegredo = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { ativo: true, clientId: '123-abc.apps.googleusercontent.com' } });
  ok('credencial real sem o segredo é recusada', semSegredo.status === 400, JSON.stringify(semSegredo.dados));
  const comSegredo = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { ativo: true, clientId: 'teste-ortus', clientSecret: 'segredo-e2e-ABCD' } });
  const depoisCfg = await api(gabriel, '/api/super-admin/integracoes');
  const [linhaCfg] = await sql(`SELECT segredo_cifrado FROM plataforma_integracoes WHERE chave = 'google'`);
  ok('o segredo vai cifrado ao banco e só os 4 últimos voltam à tela',
    comSegredo.status === 200 && depoisCfg.dados?.google?.segredoFinal === 'ABCD' && !JSON.stringify(depoisCfg.dados).includes('segredo-e2e')
    && String(linhaCfg?.segredo_cifrado || '').startsWith('v1:') && !String(linhaCfg.segredo_cifrado).includes('segredo-e2e'), JSON.stringify(depoisCfg.dados));
  const mantem = await api(gabriel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { ativo: true, clientId: 'teste-ortus', clientSecret: '' } });
  const [linhaMantida] = await sql(`SELECT segredo_cifrado FROM plataforma_integracoes WHERE chave = 'google'`);
  ok('salvar com o segredo vazio mantém o guardado', mantem.status === 200 && linhaMantida.segredo_cifrado === linhaCfg.segredo_cifrado);

  secao('Conectar');
  const st0 = await api(ana, '/api/google/status');
  ok('o perfil mostra a integração ligada e a agenda desconectada', st0.status === 200 && st0.dados.integracao === true && st0.dados.conectado === false, JSON.stringify(st0.dados));
  const recusa = await api(ana, '/api/google/conectar', { metodo: 'POST', corpo: {} });
  const estadoRecusa = new URL(recusa.dados.url).searchParams.get('state');
  const voltaRecusa = await voltar(`${RETORNO}?error=access_denied&state=${estadoRecusa}`);
  ok('recusar no Google volta ao perfil avisando', voltaRecusa.status === 303 && /\/perfil\?google=recusado$/.test(voltaRecusa.headers.get('location') || ''), voltaRecusa.headers.get('location'));

  const semMarcar = await conectarComo(ana, 'ana.sem.agenda@google.test', '&sem_agenda=1');
  const [{ n: pelaMetade }] = await sql(`SELECT count(*)::int AS n FROM google_conexoes WHERE profissional_id = $1`, [profAnaId]);
  ok('quem não marca a permissão da agenda no Google volta sabendo disso, e nada fica ligado', /\/perfil\?google=sem_agenda$/.test(semMarcar.headers.get('location') || '') && pelaMetade === 0, semMarcar.headers.get('location'));

  const con = await api(ana, '/api/google/conectar', { metodo: 'POST', corpo: {} });
  const urlAuth = new URL(con.dados?.url || 'http://x/');
  const estado = urlAuth.searchParams.get('state') || '';
  ok('conectar devolve o consentimento do Google com state, acesso offline e escopo só de eventos',
    con.status === 200 && estado.length >= 32 && urlAuth.searchParams.get('scope') === 'openid email https://www.googleapis.com/auth/calendar.events'
    && urlAuth.searchParams.get('access_type') === 'offline' && urlAuth.searchParams.get('redirect_uri') === RETORNO, con.dados?.url);
  const [estadoGuardado] = await sql(`SELECT count(*)::int AS n FROM google_oauth_estados WHERE estado_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [estado]);
  const [estadoClaro] = await sql(`SELECT count(*)::int AS n FROM google_oauth_estados WHERE estado_hash = $1`, [estado]);
  ok('o state fica guardado só em hash', estadoGuardado.n === 1 && estadoClaro.n === 0);
  const inventado = 'x'.repeat(43);
  ok('estado inventado não conecta, nem com o cookie igual',
    /google=erro/.test((await voltar(`${RETORNO}?code=abc&state=${inventado}`, `ortus_google_estado=${inventado}`)).headers.get('location') || ''));
  const vencido = await api(ana, '/api/google/conectar', { metodo: 'POST', corpo: {} });
  const idaVencida = await fetch(`${vencido.dados.url}&auto=1&conta=${encodeURIComponent(CONTA)}`, { redirect: 'manual' });
  await sql(`UPDATE google_oauth_estados SET expira_em = now() - interval '1 second' WHERE estado_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [new URL(vencido.dados.url).searchParams.get('state')]);
  ok('pedido de conexão com mais de dez minutos não conecta', /google=erro/.test((await voltar(idaVencida.headers.get('location'), cookieDe(vencido))).headers.get('location') || '')
    && (await sql(`SELECT count(*)::int AS n FROM google_conexoes WHERE profissional_id = $1`, [profAnaId]))[0].n === 0);
  const biscoito = con.cabecalhos.get('set-cookie') || '';
  ok('o cookie da volta é só do servidor e dura 10 minutos', biscoito.startsWith(`ortus_google_estado=${estado}`) && /HttpOnly/i.test(biscoito) && /SameSite=lax/i.test(biscoito) && /Max-Age=600/i.test(biscoito), biscoito);
  const tokensAntes = (await estadoGoogle()).tokens;
  const consentimento = await fetch(`${con.dados.url}&auto=1&conta=${encodeURIComponent(CONTA)}`, { redirect: 'manual' });
  const voltaGoogle = consentimento.headers.get('location') || '';
  ok('o Google devolve o código para a URI cadastrada', consentimento.status === 302 && voltaGoogle.startsWith(`${RETORNO}?`), voltaGoogle);
  const outroNavegador = await voltar(voltaGoogle);
  const [{ n: semConexaoAinda }] = await sql(`SELECT count(*)::int AS n FROM google_conexoes WHERE profissional_id = $1`, [profAnaId]);
  ok('o mesmo endereço de volta, aberto em outro navegador, não conecta', /google=erro/.test(outroNavegador.headers.get('location') || '') && semConexaoAinda === 0, outroNavegador.headers.get('location'));
  const retorno = await voltar(voltaGoogle, cookieDe(con));
  ok('o retorno conecta e volta ao perfil', retorno.status === 303 && /\/perfil\?google=conectado$/.test(retorno.headers.get('location') || ''), `${retorno.status} ${retorno.headers.get('location')}`);
  const repetido = await voltar(voltaGoogle, cookieDe(con));
  ok('o mesmo retorno não serve duas vezes', /google=erro/.test(repetido.headers.get('location') || ''), repetido.headers.get('location'));
  const st1 = await api(ana, '/api/google/status');
  ok('o perfil mostra a conta conectada', st1.dados?.conectado === true && st1.dados.ativo === true && st1.dados.email === CONTA, JSON.stringify(st1.dados));
  const [conexao] = await sql(`SELECT refresh_token_cifrado FROM google_conexoes WHERE profissional_id = $1`, [profAnaId]);
  ok('o token do Google fica cifrado no banco', String(conexao?.refresh_token_cifrado || '').startsWith('v1:') && !String(conexao.refresh_token_cifrado).includes('teste-'));
  ok('o Google entregou um token de renovação', (await estadoGoogle()).tokens === tokensAntes + 1);
  const statusBia = await api(bia, '/api/google/status');
  ok('a conexão é de cada profissional: a recepção continua desconectada', statusBia.dados?.conectado === false, JSON.stringify(statusBia.dados));

  secao('Enviar, remarcar e cancelar');
  const enviadas = async () => Number((await sql(`SELECT count(*)::int AS n FROM google_eventos WHERE profissional_id = $1 AND estado = 'enviado'`, [profAnaId]))[0].n);
  const [{ n: futuras }] = await sql(`SELECT count(*)::int AS n FROM agendamentos WHERE profissional_id = $1 AND data_hora >= now() - interval '1 day' AND status <> 'cancelado' AND coalesce(tipo_registro, '') <> 'debito_manual'`, [profAnaId]);
  ok('as consultas já marcadas vão para o Google sozinhas, sem ninguém salvar nada', futuras > 0 && await ate(async () => (await enviadas()) === futuras), `${await enviadas()} de ${futuras}`);
  ok('um evento para cada uma', (await eventosDaConta()).length === futuras, `${(await eventosDaConta()).length} de ${futuras}`);

  const inicio = diaUtc(1, 12, 50);
  const novo = await marcar({ data_hora: inicio, duracao_minutos: 45, procedimento: 'Limpeza', observacoes: 'e2e: alergia a dipirona', valor: 987.65, valor_final: 987.65 });
  ok('a recepção marca a consulta da Ana', !novo.error, novo.error?.message);
  const [{ n: naFila }] = await sql(`SELECT count(*)::int AS n FROM google_fila WHERE agendamento_id = $1`, [novo.data.id]);
  ok('a consulta nova entra na fila do Google', naFila === 1, String(naFila));
  const empurrao = await esvaziarFila(bia);
  const ev = await eventoDe(novo.data.id);
  ok('a tela cutuca e a consulta vai para o Google da Ana', empurrao?.status === 200 && Boolean(ev), JSON.stringify(empurrao?.dados));
  ok('o evento leva só o primeiro nome e o tipo da consulta', ev?.summary === `${primeiroNome} · Limpeza` && ev?.description === 'Consulta marcada no Ortus.', JSON.stringify(ev));
  const textoEvento = JSON.stringify(ev || {});
  ok('sem sobrenome, observação ou valor no Google',
    !resto.some((parte) => parte.length > 2 && textoEvento.includes(parte)) && !textoEvento.includes('dipirona') && !textoEvento.includes('987'), textoEvento);
  ok('o evento tem a duração da consulta', ev && Date.parse(ev.end.dateTime) - Date.parse(ev.start.dateTime) === 45 * 60_000, JSON.stringify(ev?.start));
  const [estadoEnvio] = await sql(`SELECT estado FROM google_eventos WHERE agendamento_id = $1`, [novo.data.id]);
  ok('a agenda sabe que foi enviado', estadoEnvio?.estado === 'enviado');

  await bia.c.from('agendamentos').update({ observacoes: 'e2e: só uma nota nova' }).eq('id', novo.data.id);
  const [{ n: soNota }] = await sql(`SELECT count(*)::int AS n FROM google_fila WHERE agendamento_id = $1`, [novo.data.id]);
  ok('mudar só a observação não mexe no Google', soNota === 0, String(soNota));

  const novaHora = diaUtc(2, 13, 50);
  await bia.c.from('agendamentos').update({ data_hora: novaHora }).eq('id', novo.data.id);
  await esvaziarFila(bia);
  const remarcado = await eventoDe(novo.data.id);
  ok('remarcar muda o evento no Google (o mesmo evento)', remarcado?.id === ev?.id && Date.parse(remarcado.start.dateTime) === Date.parse(novaHora), JSON.stringify(remarcado?.start));

  await bia.c.from('agendamentos').update({ status: 'cancelado' }).eq('id', novo.data.id);
  await esvaziarFila(bia);
  const cancelado = await eventoDe(novo.data.id);
  const [estadoCancelado] = await sql(`SELECT estado FROM google_eventos WHERE agendamento_id = $1`, [novo.data.id]);
  ok('cancelar tira o evento do Google', cancelado?.status === 'cancelled' && estadoCancelado?.estado === 'removido', JSON.stringify({ g: cancelado?.status, e: estadoCancelado }));

  const duas = await marcar({ data_hora: diaUtc(2, 15, 50), procedimento: 'Limpeza' });
  await Promise.all([api(ana, '/api/google/empurrar', { metodo: 'POST', corpo: {} }), api(bia, '/api/google/empurrar', { metodo: 'POST', corpo: {} }), rotinaRapida()]);
  await esvaziarFila(bia);
  const iguais = (await eventosDaConta()).filter((e) => e.extendedProperties?.private?.ortus_agendamento === String(duas.data?.id));
  ok('duas telas e a rotina enviando juntas criam um evento só', iguais.length === 1, String(iguais.length));
  const varias = [];
  for (let i = 0; i < 8; i += 1) varias.push((await marcar({ data_hora: diaUtc(10 + i, 12, 50), procedimento: 'Limpeza' })).data.id);
  const [rotina, ...telas] = await Promise.all([rotinaRapida(), ...[ana, bia, ana, bia].map((quem) => api(quem, '/api/google/empurrar', { metodo: 'POST', corpo: {} }))]);
  const pegaram = [rotina.dados?.resumo?.google_processados, ...telas.map((r) => r.dados?.processados)];
  ok('cinco passadas ao mesmo tempo repartem a fila, sem pegar a mesma consulta duas vezes', pegaram.reduce((a, b) => a + b, 0) === 8 && await ate(async () => (await Promise.all(varias.map(eventoDe))).every(Boolean)), JSON.stringify(pegaram));
  await sql(`DELETE FROM agendamentos WHERE id = ANY ($1::bigint[])`, [[...varias, duas.data.id]]);
  await esvaziarFila(bia);
  ok('excluir a consulta tira o evento do Google', (await eventoDe(duas.data.id))?.status === 'cancelled', JSON.stringify(await eventoDe(duas.data.id)));

  secao('Google fora do ar');
  await falhaGoogle(true);
  const outro = await marcar({ data_hora: diaUtc(3, 12, 50), duracao_minutos: 30, procedimento: 'Avaliação' });
  const comFalha = await api(bia, '/api/google/empurrar', { metodo: 'POST', corpo: {} });
  const [salvo] = await sql(`SELECT id, status FROM agendamentos WHERE id = $1`, [outro.data?.id]);
  const [evFalha] = await sql(`SELECT estado, ultimo_erro FROM google_eventos WHERE agendamento_id = $1`, [outro.data?.id]);
  ok('com o Google fora do ar, a consulta fica salva na Ortus', !outro.error && salvo?.status === 'agendado', outro.error?.message);
  ok('e a agenda fica sabendo que não foi enviada', comFalha.status === 200 && comFalha.dados?.falhas >= 1 && evFalha?.estado === 'falha' && /503/.test(evFalha.ultimo_erro || ''), JSON.stringify({ r: comFalha.dados, evFalha }));
  const falhasPara = async (quem, desde) => (await quem.c.post('/google/falhas', { clinicas: [cA], desde })).data;
  const hoje = diaUtc(0, 3);
  const vistoBia = await falhasPara(bia, hoje);
  ok('a recepção lê a falha (o aviso da agenda)', vistoBia.some((l) => l.agendamento_id === outro.data.id && l.estado === 'falha' && /503/.test(l.ultimo_erro)), JSON.stringify(vistoBia));
  ok('a que já passou não conta', (await falhasPara(bia, diaUtc(30, 3))).length === 0);
  const naConsulta = async (quem) => (await api(quem, `/api/google/consultas/${outro.data.id}`)).dados;
  ok('e no popup da consulta também', (await naConsulta(bia))?.estado === 'falha', JSON.stringify(await naConsulta(bia)));
  ok('outra clínica não lê', (await falhasPara(dani, hoje)).length === 0 && !(await naConsulta(dani))?.estado);
  const [espera] = await sql(`SELECT tentativas, proxima_tentativa_em > now() AS depois FROM google_fila WHERE agendamento_id = $1`, [outro.data.id]);
  ok('a fila espera um pouco antes de tentar sozinha de novo', espera?.tentativas === 1 && espera.depois === true, JSON.stringify(espera));
  await falhaGoogle(false);
  const alheio = await dani.c.post('/google/tentar-de-novo', { agendamentos: [outro.data.id] });
  const [{ n: aindaEspera }] = await sql(`SELECT count(*)::int AS n FROM google_fila WHERE agendamento_id = $1 AND proxima_tentativa_em > now()`, [outro.data.id]);
  ok('outra clínica não põe na fila consulta daqui', alheio.data?.na_fila === 0 && aindaEspera === 1, JSON.stringify({ alheio, aindaEspera }));
  const semFalha = await bia.c.post('/google/tentar-de-novo', { agendamentos: [novo.data.id] });
  ok('o que não falhou não volta para a fila', semFalha.data?.na_fila === 0, JSON.stringify(semFalha));
  // A do meio foi excluída depois que a tela abriu: não pode derrubar as outras.
  const pedido = await bia.c.post('/google/tentar-de-novo', { agendamentos: [novo.data.id, 987654321, outro.data.id] });
  const [{ n: naFilaDeNovo }] = await sql(`SELECT count(*)::int AS n FROM google_fila WHERE agendamento_id = $1 AND proxima_tentativa_em <= now()`, [outro.data.id]);
  ok('"Tentar de novo" põe a consulta na fila na hora', pedido.data?.na_fila === 1 && naFilaDeNovo === 1, JSON.stringify({ pedido, naFilaDeNovo }));
  const denovo = await api(bia, '/api/google/empurrar', { metodo: 'POST', corpo: {} });
  const [evDenovo] = await sql(`SELECT estado, ultimo_erro FROM google_eventos WHERE agendamento_id = $1`, [outro.data.id]);
  ok('e a tela, cutucando, envia na hora', denovo.status === 200 && evDenovo?.estado === 'enviado' && evDenovo.ultimo_erro === null && Boolean(await eventoDe(outro.data.id)), JSON.stringify({ r: denovo.dados, evDenovo }));

  secao('Horários ocupados no Google');
  const inicioExt = diaUtc(4, 17, 0);
  const fimExt = diaUtc(4, 18, 30);
  await google('/_teste/externo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: CONTA, inicio: inicioExt, fim: fimExt, summary: 'Médico (pessoal)' }) });
  await sql(`UPDATE google_conexoes SET ultima_leitura_em = NULL WHERE profissional_id = $1`, [profAnaId]);
  const rot = await rotinaRapida();
  const ocupadosPara = (quem, inicio = diaUtc(-1, 0), fim = diaUtc(60, 0)) => quem.c.post('/google/bloqueios', { profissionais: [profAnaId], inicio, fim });
  const bloq = await ocupadosPara(bia);
  ok('a rotina rápida lê o Google', rot.status === 200, JSON.stringify(rot.dados));
  ok('o compromisso marcado direto no Google ocupa o horário na Ortus',
    !bloq.error && bloq.data.length === 1 && Date.parse(bloq.data[0].inicio) === Date.parse(inicioExt) && Date.parse(bloq.data[0].fim) === Date.parse(fimExt), JSON.stringify(bloq.data));
  ok('os eventos que a própria Ortus criou não viram bloqueio', bloq.data?.length === 1);
  ok('só vem o que cruza o período pedido', (await ocupadosPara(bia, fimExt, diaUtc(60, 0))).data.length === 0 && (await ocupadosPara(bia, diaUtc(4, 18, 15), diaUtc(4, 18, 20))).data.length === 1);
  const blDani = await ocupadosPara(dani);
  ok('outra clínica não vê os horários da Ana', !blDani.error && blDani.data.length === 0);
  const externo = (dados) => google('/_teste/externo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: CONTA, ...dados }) });
  const relerGoogle = async () => {
    await sql(`UPDATE google_conexoes SET ultima_leitura_em = NULL WHERE profissional_id = $1`, [profAnaId]);
    await rotinaRapida();
    return sql(`SELECT inicio, fim FROM google_bloqueios WHERE profissional_id = $1 ORDER BY inicio`, [profAnaId]);
  };
  const repetido3 = await externo({ inicio: diaUtc(5, 17, 0), fim: diaUtc(5, 18, 0), repetir: 3 });
  await externo({ dia: diaUtc(20, 12).slice(0, 10) });
  await externo({ inicio: diaUtc(6, 20, 0), fim: diaUtc(6, 21, 0), livre: true });
  await google('/_teste/pagina?tamanho=2');
  const ocupados = await relerGoogle();
  await google('/_teste/pagina?tamanho=250');
  ok('a leitura seguinte traz tudo: o repetido em cada dia, o dia inteiro, e o que está livre não ocupa', ocupados.length === 5, JSON.stringify(ocupados));
  ok('o dia inteiro vale de meia-noite a meia-noite de Brasília', Date.parse(ocupados[4]?.fim) - Date.parse(ocupados[4]?.inicio) === 86_400_000 && new Date(ocupados[4].inicio).getUTCHours() === 3, JSON.stringify(ocupados[4]));
  await google(`/_teste/externo?conta=${encodeURIComponent(CONTA)}&id=${repetido3.id}`, { method: 'DELETE' });
  ok('o que foi apagado no Google libera o horário aqui', (await relerGoogle()).length === 2);
  const pref = await api(ana, '/api/google/preferencias', { metodo: 'POST', corpo: { bloquear_horarios: false } });
  const [{ n: semBloq }] = await sql(`SELECT count(*)::int AS n FROM google_bloqueios WHERE profissional_id = $1`, [profAnaId]);
  ok('desligar "ocupar meu horário" libera a agenda na hora', pref.status === 200 && semBloq === 0, String(semBloq));
  await sql(`UPDATE google_conexoes SET ultima_leitura_em = NULL WHERE profissional_id = $1`, [profAnaId]);
  await rotinaRapida();
  const [{ n: aindaSem }] = await sql(`SELECT count(*)::int AS n FROM google_bloqueios WHERE profissional_id = $1`, [profAnaId]);
  ok('e a rotina não volta a bloquear', aindaSem === 0, String(aindaSem));

  secao('Permissão retirada no Google');
  await google(`/_teste/retirar?conta=${encodeURIComponent(CONTA)}`);
  const semAcesso = await marcar({ data_hora: diaUtc(8, 12, 50), procedimento: 'Limpeza' });
  const naRotina = await rotinaRapida();
  const stRetirado = await api(ana, '/api/google/status');
  const [evRetirado] = await sql(`SELECT estado, ultimo_erro FROM google_eventos WHERE agendamento_id = $1`, [semAcesso.data?.id]);
  const [{ n: presas }] = await sql(`SELECT count(*)::int AS n FROM google_fila WHERE agendamento_id = $1`, [semAcesso.data?.id]);
  ok('o perfil diz que o acesso foi retirado', stRetirado.dados?.conectado === true && stRetirado.dados.ativo === false && /retirado/.test(stRetirado.dados.ultimo_erro || ''), JSON.stringify(stRetirado.dados));
  ok('a consulta fica avisada e a rotina não insiste nem conta como falha dela', naRotina.dados?.ok === true && evRetirado?.estado === 'falha' && /retirado/.test(evRetirado.ultimo_erro || '') && presas === 0, JSON.stringify({ r: naRotina.dados, evRetirado, presas }));
  const depoisDaRetirada = await marcar({ data_hora: diaUtc(9, 12, 50), procedimento: 'Avaliação' });
  await rotinaRapida();
  const [evDepois] = await sql(`SELECT estado, ultimo_erro FROM google_eventos WHERE agendamento_id = $1`, [depoisDaRetirada.data?.id]);
  ok('a que se marca depois da retirada também fica avisada, com o motivo', evDepois?.estado === 'falha' && /retirado/.test(evDepois.ultimo_erro || ''), JSON.stringify(evDepois ?? 'nada anotado'));
  const deNovo = await conectarComo(ana, CONTA);
  ok('conectar de novo manda as que faltavam', /google=conectado/.test(deNovo.headers.get('location') || '')
    && await ate(async () => Boolean(await eventoDe(semAcesso.data?.id)) && Boolean(await eventoDe(depoisDaRetirada.data?.id))), deNovo.headers.get('location'));

  secao('Desligar');
  const antesDeDesligar = vivos(await eventosDaConta()).length;
  const des = await api(ana, '/api/google/desconectar', { metodo: 'POST', corpo: {} });
  const st2 = await api(ana, '/api/google/status');
  const [{ n: semConexao }] = await sql(`SELECT count(*)::int AS n FROM google_conexoes WHERE profissional_id = $1`, [profAnaId]);
  ok('desligar apaga a conexão', des.status === 200 && st2.dados?.conectado === false && semConexao === 0, JSON.stringify(st2.dados));
  ok('e revoga o acesso no Google', (await estadoGoogle()).tokens === tokensAntes, String((await estadoGoogle()).tokens));
  ok('os eventos que já estavam lá ficam, como a tela avisa', vivos(await eventosDaConta()).length === antesDeDesligar);
  const depoisDeDesligar = await marcar({ data_hora: diaUtc(6, 12, 50), procedimento: 'Limpeza' });
  const [{ n: filaDepois }] = await sql(`SELECT count(*)::int AS n FROM google_fila WHERE agendamento_id = $1`, [depoisDeDesligar.data?.id]);
  ok('as consultas seguintes não vão mais para o Google', !depoisDeDesligar.error && filaDepois === 0, String(filaDepois));

  secao('Ligar de novo');
  await bia.c.from('agendamentos').update({ status: 'cancelado' }).eq('id', semAcesso.data.id);
  await conectarComo(ana, CONTA);
  ok('a consulta marcada enquanto estava desligado vai', await ate(async () => Boolean(await eventoDe(depoisDeDesligar.data?.id))));
  ok('a cancelada nesse meio-tempo sai do Google', await ate(async () => (await eventoDe(semAcesso.data.id))?.status === 'cancelled'), JSON.stringify(await eventoDe(semAcesso.data.id)));
  const porConsulta = vivos(await eventosDaConta()).map((e) => e.extendedProperties?.private?.ortus_agendamento).filter(Boolean);
  ok('nenhuma consulta ficou com dois eventos', new Set(porConsulta).size === porConsulta.length, porConsulta.join(' '));

  secao('Pessoa desligada da clínica');
  await sql(`UPDATE profissionais SET ativo = false WHERE id = $1`, [profAnaId]);
  await rotinaRapida();
  ok('desativar a pessoa tira as consultas futuras do Google dela', vivos(await eventosDaConta()).filter((e) => e.extendedProperties && Date.parse(e.start.dateTime) > Date.now()).length === 0);
  await sql(`UPDATE profissionais SET ativo = true WHERE id = $1`, [profAnaId]);
  await rotinaRapida();
  ok('reativar traz de volta', Boolean(await eventoDe(depoisDeDesligar.data?.id)) && (await eventoDe(depoisDeDesligar.data.id)).status === 'confirmed');
  await api(ana, '/api/google/desconectar', { metodo: 'POST', corpo: {} });

  secao('Conectar de novo com outra conta');
  const CONTA2 = 'ana.outra@google.test';
  const volta2 = await conectarComo(ana, CONTA2);
  ok('a Ana conecta outra conta do Google', /google=conectado/.test(volta2.headers.get('location') || '') && (await api(ana, '/api/google/status')).dados?.email === CONTA2);
  const terceira = await marcar({ data_hora: diaUtc(7, 12, 50), procedimento: 'Limpeza' });
  const rotina2 = await rotinaRapida();
  const daTerceira = (e) => e.extendedProperties?.private?.ortus_agendamento === String(terceira.data?.id);
  const naNova = ((await estadoGoogle()).eventos?.[CONTA2] || []).some(daTerceira);
  const naVelha = (await eventosDaConta()).some(daTerceira);
  ok('a consulta nova vai para a conta nova, nunca para a antiga (sem token velho guardado)', rotina2.status === 200 && naNova && !naVelha, JSON.stringify({ r: rotina2.dados?.resumo, naNova, naVelha }));
  const desliga2 = await api(ana, '/api/google/desconectar', { metodo: 'POST', corpo: {} });
  ok('e desliga de novo', desliga2.status === 200 && (await estadoGoogle()).tokens === tokensAntes);
} finally {
  await falhaGoogle(false).catch(() => undefined);
  await sql(`UPDATE profissionais SET ativo = true WHERE id = $1 AND ativo = false`, [profAnaId]);
  if (criados.length) {
    await sql(`DELETE FROM google_fila WHERE agendamento_id = ANY($1::bigint[])`, [criados]);
    await sql(`DELETE FROM google_eventos WHERE agendamento_id = ANY($1::bigint[])`, [criados]);
    await sql(`DELETE FROM agendamentos WHERE id = ANY($1::bigint[])`, [criados]);
  }
  await sql(`DELETE FROM google_eventos WHERE profissional_id = $1`, [profAnaId]);
  await sql(`DELETE FROM google_conexoes WHERE profissional_id = $1`, [profAnaId]);
  await sql(`DELETE FROM google_bloqueios WHERE profissional_id = $1`, [profAnaId]);
  await sql(`DELETE FROM google_fila WHERE clinica_id = $1`, [cA]);
  await sql(`UPDATE plataforma_integracoes SET ativo = true, config = '{"client_id":"teste-ortus"}'::jsonb, segredo_cifrado = NULL WHERE chave = 'google'`);
}
fim();
