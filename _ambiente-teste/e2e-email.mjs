// E-mail de convite, de convite aceito, lembretes em lote e rota de anamnese — ponta a ponta.
import crypto from 'node:crypto';
import { api, emails, entrar, env, fim, limparEmails, ok, resendFalha, secao, SEGREDO_CRON, sql, TESTE } from './util.mjs';

const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const caio = await entrar('caio.admin@bemestar.test');
const dani = await entrar('dani.dentista@bemestar.test');
const [clinA] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const [clinB] = await sql(`SELECT id FROM clinicas WHERE nome = 'Clínica Bem Estar'`);

secao('Convite por e-mail');
await limparEmails();
const convidar = (quem, email, extra) => quem.c.post('/equipe/convites', { email, clinicas: [Number(clinA.id)], cargo: 'Dentista', mensagem: 'Vem trabalhar com a gente às quintas.', ...extra });
const responder = (quem, convite, aceitar) => quem.c.post(`/equipe/convites/${convite}/responder`, { aceitar });
const confirmar = (quem, convite, chave) => quem.c.post(`/equipe/convites/${convite}/confirmar`, { chave });
const recusas = [await convidar(bia, caio.email), await convidar(caio, dani.email), await convidar(ana, 'ninguem@nao-existe.test'), await convidar(ana, caio.email, { clinicas: [] })];
ok('membro comum e administrador de outra clínica não convidam', recusas.slice(0, 2).every((r) => r.error?.code === '42501'), JSON.stringify(recusas.slice(0, 2)));
ok('e-mail sem conta tem código próprio, e a tela segue para o cadastro; sem unidade, a frase diz', recusas[2].error?.code === 'P0002' && /unidade/.test(recusas[3].error?.message || ''), JSON.stringify(recusas.slice(2)));
const convite = await convidar(ana, caio.email);
ok('ana convida caio (outra rede)', !convite.error && convite.data?.id, convite.error?.message);
const id = convite.data?.id;
const recebidos = [await api(caio, '/api/equipe/convites/recebidos'), await api(dani, '/api/equipe/convites/recebidos')];
// A lista da tela Equipe, com o mesmo pedido que ela faz.
const enviados = await Promise.all([ana, bia, dani].map((quem) => quem.c.from('convites_equipe').select('*').overlaps('clinica_ids', [Number(clinA.id)]).order('criado_em', { ascending: false }).limit(50)));
ok('na tela Equipe, quem administra vê o convite enviado; os outros, não', enviados[0].data?.[0]?.convidado_email === caio.email && enviados.slice(1).every((r) => !r.error && r.data.length === 0), JSON.stringify(enviados.map((r) => r.error || r.data.length)));
ok('só o caio vê o convite, com a clínica e quem convidou', recebidos[0].dados?.length === 1 && recebidos[0].dados[0].clinicas?.[0]?.nome === 'Mais Sorriso' && recebidos[0].dados[0].convidante_nome === 'Ana Prado' && recebidos[1].dados?.length === 0, JSON.stringify(recebidos.map((r) => r.dados)));

const semLogin = await api(null, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'convite' } });
ok('sem sessão: 401', semLogin.status === 401, String(semLogin.status));
const alheio = await api(dani, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'convite' } });
ok('quem não tem nada com o convite recebe 404', alheio.status === 404, JSON.stringify(alheio.dados));
const comum = await api(bia, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'convite' } });
ok('membro comum da clínica não dispara o e-mail', comum.status === 404, JSON.stringify(comum.dados));

await resendFalha(true);
const recusado = await api(ana, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'convite' } });
ok('Resend recusa → enviado=false, com o que fazer e sem jargão', recusado.dados?.enviado === false && /e-mail não/.test(recusado.dados?.erro || '') && !/Resend|\d{3}/.test(recusado.dados?.erro || ''), JSON.stringify(recusado.dados));
ok('nada na caixa de saída quando a Resend recusa', (await emails()).length === 0);
const [semEnvio] = await sql(`SELECT email_convite_em, aceite_hash FROM convites_equipe WHERE id = $1`, [id]);
ok('envio que falhou não conta como enviado', semEnvio?.email_convite_em === null && semEnvio?.aceite_hash === null, JSON.stringify(semEnvio));
await resendFalha(false);

// Clique duplo: cada e-mail leva uma chave nova, então dois e-mails deixariam o primeiro com link morto.
const juntos = await Promise.all([1, 2].map(() => api(ana, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'convite' } })));
ok('dois cliques juntos: os dois dizem que saiu', juntos.every((r) => r.dados?.enviado === true), JSON.stringify(juntos.map((r) => r.dados)));
let caixa = await emails();
ok('um e-mail para o convidado', caixa.length === 1 && caixa[0].to[0] === caio.email, JSON.stringify(caixa.map((e) => e.to)));
ok('assunto e texto citam quem convidou e a clínica', /Ana Prado/.test(caixa[0]?.subject || '') && /Mais Sorriso/.test(caixa[0]?.text || '') && /quintas/.test(caixa[0]?.text || ''), caixa[0]?.subject);
ok('link do e-mail aponta para o endereço configurado, não para o Origin', (caixa[0]?.text || '').includes(`${env.NEXT_PUBLIC_APP_URL}/convite?id=`), caixa[0]?.text?.slice(0, 400));
const repetido = await api(ana, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'convite' } });
ok('segundo clique em menos de 10 min não manda outro', repetido.dados?.repetido === true && (await emails()).length === 1, JSON.stringify(repetido.dados));

secao('Aceite exige o link do e-mail');
const link = (caixa[0]?.text || '').match(/https?:\/\/\S+\/convite\?id=(\d+)&chave=([\w-]+)/);
ok('o e-mail do convite traz o link de confirmação', link && Number(link[1]) === Number(id), (caixa[0]?.text || '').slice(0, 600));
const [linhaConvite] = await sql(`SELECT aceite_hash FROM convites_equipe WHERE id = $1`, [id]);
ok('no banco fica só o resumo da chave, não a chave', linhaConvite?.aceite_hash && link && !String(linhaConvite.aceite_hash).includes(link[2]), JSON.stringify(linhaConvite));
const chave = link ? link[2] : '';
const cedoDemais = await responder(caio, id, true);
ok('aceitar sem abrir o link é recusado com explicação', /link do convite/.test(cedoDemais.error?.message || ''), cedoDemais.error?.message || 'aceitou');
const alheia = await confirmar(dani, id, chave);
ok('outra pessoa não usa o link do convite alheio', Boolean(alheia.error), 'confirmou');
const errada = await confirmar(caio, id, 'chave-inventada');
ok('chave inventada não confirma', Boolean(errada.error), 'confirmou');
const confirmado = await confirmar(caio, id, chave);
ok('o convidado confirma pelo link do e-mail', !confirmado.error && confirmado.data?.confirmado === true, confirmado.error?.message);

secao('Aviso de convite aceito');
const cedo = await api(caio, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'aceito' } });
ok('aviso de aceite antes de aceitar: recusado', cedo.status === 409, JSON.stringify(cedo.dados));
const semDizer = await responder(caio, id, undefined);
ok('pedido que não diz se aceita não recusa o convite por engano', semDizer.error?.status === 400 && (await sql('SELECT status FROM convites_equipe WHERE id = $1', [id]))[0].status === 'pendente', JSON.stringify(semDizer.error));
const deOutro = await responder(dani, id, true);
ok('outra pessoa não aceita no lugar dele', deOutro.error?.code === '42501', JSON.stringify(deOutro));
const aceite = await responder(caio, id, true);
ok('caio aceita o convite', !aceite.error && aceite.data?.status === 'aceito', aceite.error?.message);
const outro = await api(dani, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'aceito' } });
ok('terceiro não dispara o aviso de aceite', outro.status === 404, String(outro.status));
const avisado = await api(caio, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'aceito' } });
ok('caio dispara o aviso de aceite', avisado.dados?.enviado === true, JSON.stringify(avisado.dados));
caixa = await emails();
ok('quem convidou recebe o e-mail', caixa.length === 2 && caixa[1].to[0] === ana.email && /aceitou/.test(caixa[1].subject), JSON.stringify(caixa.map((e) => [e.to, e.subject])));
const denovo = await api(caio, '/api/convites/notificar', { metodo: 'POST', corpo: { conviteId: id, evento: 'aceito' } });
ok('aviso de aceite sai uma vez só', denovo.dados?.repetido === true && (await emails()).length === 2);

secao('Cancelar e recusar');
await sql(`DELETE FROM profissionais_clinicas WHERE convidado = true`);
const outroConvite = (await convidar(ana, caio.email)).data?.id;
const cancelar = (quem, convite) => quem.c.post(`/equipe/convites/${convite}/cancelar`);
ok('quem não administra a clínica não cancela o convite', (await cancelar(bia, outroConvite)).error?.code === '42501' && (await cancelar(caio, outroConvite)).error?.code === '42501');
ok('quem convidou cancela, e aceitar depois não vale', (await cancelar(ana, outroConvite)).data?.status === 'cancelado' && Boolean((await responder(caio, outroConvite, true)).error));
const recusado2 = (await convidar(ana, caio.email)).data?.id;
ok('recusar não pede o link do e-mail', (await responder(caio, recusado2, false)).data?.status === 'recusado');
// Dado antigo pode trazer convite sem a conta gravada. Aí quem diz de quem ele é é só o e-mail.
const semConta = async (email) => (await sql(`INSERT INTO convites_equipe (rede_id, clinica_ids, convidado_email, cargo, aceite_hash)
  SELECT rede_id, ARRAY[id], $2, 'Dentista', encode(sha256('chave-certa'), 'hex') FROM clinicas WHERE id = $1 RETURNING id`, [clinA.id, email]))[0].id;
const deOutraPessoa = await semConta('outra.pessoa@x.test');
const tentativas = [await confirmar(caio, deOutraPessoa, 'chave-certa'), await responder(caio, deOutraPessoa, true), await responder(caio, deOutraPessoa, false)];
ok('convite sem a conta gravada não é de quem tem a chave: não confirma, não aceita nem recusa', tentativas.map((r) => r.error?.code).join() === '22023,42501,42501', JSON.stringify(tentativas));
const dele = await semConta(caio.email);
ok('e pelo e-mail continua sendo de quem foi convidado', (await confirmar(caio, dele, 'chave-certa')).data?.confirmado === true && (await responder(caio, dele, false)).data?.status === 'recusado');
await sql('DELETE FROM convites_equipe WHERE id = ANY ($1)', [[deOutraPessoa, dele]]);
await sql(`INSERT INTO profissionais_clinicas (profissional_id, clinica_id, convidado) SELECT p.id, $1, true FROM profissionais p WHERE p.email = $2`, [clinA.id, caio.email]);

secao('Convidado na clínica que convidou (pelas APIs)');
const [pacA] = await sql(`SELECT id FROM pacientes WHERE clinica_id = $1 ORDER BY nome LIMIT 1`, [clinA.id]);
const [pacB] = await sql(`SELECT id FROM pacientes WHERE clinica_id = $1 ORDER BY nome LIMIT 1`, [clinB.id]);
const criaComoConvidado = await api(caio, '/api/admin/criar-usuario', { metodo: 'POST', corpo: { nome: 'Fulano', email: 'fulano@teste.test', cargo: 'Dentista', clinicas: [clinA.id] } });
ok('convidado (admin em casa) NÃO cria funcionário na clínica que o convidou', criaComoConvidado.status === 403, JSON.stringify(criaComoConvidado.dados));
const criaEmCasa = await api(caio, '/api/admin/criar-usuario', { metodo: 'POST', corpo: { nome: 'Fulano Teste', email: 'fulano@teste.test', cargo: 'Recepcionista', clinicas: [clinB.id] } });
ok('o mesmo administrador cria funcionário na própria clínica', criaEmCasa.status === 200 && criaEmCasa.dados?.senha_temporaria, JSON.stringify(criaEmCasa.dados?.error));
const comumCria = await api(bia, '/api/admin/criar-usuario', { metodo: 'POST', corpo: { nome: 'X', email: 'x@teste.test', clinicas: [clinA.id] } });
ok('membro comum não cria funcionário', comumCria.status === 403, String(comumCria.status));

secao('Lembretes por e-mail');
// Uma clínica só deste teste, com três pacientes: a agenda das outras não entra nem muda.
const [clinL] = await sql(`INSERT INTO clinicas (nome, telefone, email) VALUES ('Clínica dos lembretes', '(11) 3333-0000', 'contato@clinica-lembrete.test') RETURNING id`);
const lembrar = () => api(null, `/api/lembretes/processar?enviar=true&clinica_id=${clinL.id}`, { cabecalhos: { authorization: `Bearer ${SEGREDO_CRON}` } });
const doTeste = async () => (await emails()).filter((e) => /@lembrete\.test$/.test(e.to?.[0] || '')).map((e) => e.to[0]).sort();
const semMarcas = () => sql(`DELETE FROM lembretes_agenda WHERE agendamento_id IN (SELECT id FROM agendamentos WHERE clinica_id = $1)`, [clinL.id]);
await resendFalha(false);
for (const [i, nome] of ['bom1', 'recusado', 'bom2'].entries()) {
  const [p] = await sql(`INSERT INTO pacientes (nome, email, clinica_id) VALUES ($1, $2, $3) RETURNING id`, [`Lembrete ${nome}`, `${nome}@lembrete.test`, clinL.id]);
  await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 1 + time '10:00' + $3 * interval '1 hour') AT TIME ZONE 'America/Sao_Paulo', 'Limpeza', 'agendado')`, [p.id, clinL.id, i]);
}
await limparEmails();
const lote = await lembrar();
ok('um endereço recusado não segura os outros nem faz a rotina falhar', lote.status === 200 && lote.dados?.ok === true && lote.dados.enviados_email === 2 && lote.dados.recusados === 1, JSON.stringify(lote.dados));
const [umDeles] = (await emails()).filter((e) => e.to?.[0] === 'bom1@lembrete.test');
ok('o lembrete diz a hora e quem responde fala com a clínica', /10:00/.test(umDeles?.text || '') && [].concat(umDeles?.reply_to || [])[0] === 'contato@clinica-lembrete.test', JSON.stringify(umDeles));
ok('os dois bons receberam', JSON.stringify(await doTeste()) === JSON.stringify(['bom1@lembrete.test', 'bom2@lembrete.test']), JSON.stringify(await doTeste()));
const lote2 = await lembrar();
ok('a passada seguinte não manda de novo para quem recebeu', lote2.dados?.ja_enviados === 2 && lote2.dados.ok === true && (await doTeste()).length === 2, JSON.stringify(lote2.dados));

await semMarcas();
await limparEmails();
await fetch(`${TESTE}/resend-falha?ligar=1&modo=cota&cabem=1`);
const semCota = await lembrar();
await resendFalha(false);
ok('acabou a cota do dia: manda o que cabe, avisa que sobrou e diz por quê', (await doTeste()).length === 1 && semCota.dados?.ok === false && semCota.dados.cota_de_email_esgotada === true && semCota.dados.pendentes >= 1, JSON.stringify(semCota.dados));
await lembrar();
ok('a passada seguinte manda o que faltou, uma vez para cada um', JSON.stringify(await doTeste()) === JSON.stringify(['bom1@lembrete.test', 'bom2@lembrete.test']), JSON.stringify(await doTeste()));
await sql(`UPDATE agendamentos a SET data_hora = data_hora + interval '15 minutes' FROM pacientes p WHERE p.id = a.paciente_id AND p.email = 'bom1@lembrete.test'`);
await lembrar();
ok('consulta remarcada recebe outro lembrete, com a hora nova', (await emails()).filter((e) => e.to?.[0] === 'bom1@lembrete.test').length === 2 && (await emails()).some((e) => /10:15/.test(e.text || '')), JSON.stringify(await doTeste()));

// A marca vale uma por consulta e canal: a que outra clínica pôs não pode calar o lembrete desta.
await semMarcas();
await limparEmails();
await sql(`INSERT INTO lembretes_agenda (agendamento_id, clinica_id, canal, enviado_em) SELECT a.id, $2, 'email', now() FROM agendamentos a JOIN pacientes p ON p.id = a.paciente_id WHERE p.email = 'bom1@lembrete.test' AND a.clinica_id = $1`, [clinL.id, clinA.id]);
const comMarcaAlheia = await lembrar();
const [marcaDoBom1] = await sql(`SELECT l.clinica_id FROM lembretes_agenda l JOIN agendamentos a ON a.id = l.agendamento_id JOIN pacientes p ON p.id = a.paciente_id WHERE p.email = 'bom1@lembrete.test' AND l.canal = 'email'`);
ok('marca posta por outra clínica não conta: o paciente recebe, e a marca passa a ser da clínica da consulta',
  JSON.stringify(await doTeste()) === JSON.stringify(['bom1@lembrete.test', 'bom2@lembrete.test']) && Number(marcaDoBom1?.clinica_id) === Number(clinL.id), JSON.stringify([comMarcaAlheia.dados, marcaDoBom1]));

// A passada caiu depois de entregar o lote à Resend e antes de guardar que saiu. Enquanto isso, um dos três desmarcou:
// o lote que sobra não é o mesmo, e a Resend não o reconheceria.
await semMarcas();
await limparEmails();
const consultas = await sql(`SELECT a.id, p.email, a.data_hora FROM agendamentos a JOIN pacientes p ON p.id = a.paciente_id WHERE a.clinica_id = $1 ORDER BY a.id`, [clinL.id]);
const resumo = (texto) => crypto.createHash('sha256').update(texto).digest('hex');
const entregues = consultas.filter((c) => c.email !== 'recusado@lembrete.test');
const loteEntregue = [resumo('o lote de antes'), ...entregues.map((c) => resumo(`${c.id}|${c.email}|${new Date(c.data_hora).toISOString()}`).slice(0, 12))].join(' ');
for (const c of consultas) {
  await sql(`INSERT INTO lembretes_agenda (agendamento_id, clinica_id, canal, enviado_em, lote) VALUES ($1, $2, 'email', '9999-12-31T00:00:00Z', $3)`, [c.id, clinL.id, loteEntregue]);
}
// Reserva de uma hora atrás: já venceu.
await sql(`ALTER TABLE lembretes_agenda DISABLE TRIGGER trg_updated_at`);
await sql(`UPDATE lembretes_agenda SET updated_at = now() - interval '1 hour' WHERE clinica_id = $1`, [clinL.id]);
await sql(`ALTER TABLE lembretes_agenda ENABLE TRIGGER trg_updated_at`);
await sql(`UPDATE agendamentos SET status = 'cancelado' WHERE id = $1`, [entregues[1].id]);
await sql(`UPDATE pacientes SET email = 'corrigido@lembrete.test' WHERE email = 'recusado@lembrete.test'`);
const retomada = await lembrar();
ok('passada que caiu no meio: quem já tinha recebido não recebe de novo, e quem mudou de e-mail recebe',
  JSON.stringify(await doTeste()) === JSON.stringify(['corrigido@lembrete.test']) && retomada.dados?.ja_enviados === 1 && retomada.dados?.ok === true, JSON.stringify([await doTeste(), retomada.dados]));
await sql(`UPDATE agendamentos SET status = 'agendado' WHERE id = $1`, [entregues[1].id]);
await sql(`UPDATE pacientes SET email = 'recusado@lembrete.test' WHERE email = 'corrigido@lembrete.test'`);

await semMarcas();
await limparEmails();
await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'templates_comunicacao', '[{"id":"email_lembrete","canal":"email","nome":"Lembrete","corpo":"Oi","ativo":false}]'::jsonb)`, [clinL.id]);
const desligado = await lembrar();
ok('clínica que desligou o lembrete não manda nada', desligado.dados?.desligados >= 3 && desligado.dados.enviados_email === 0 && (await doTeste()).length === 0, JSON.stringify(desligado.dados));
const filtroErrado = await api(null, '/api/lembretes/processar?enviar=true&clinica_id=abc', { cabecalhos: { authorization: `Bearer ${SEGREDO_CRON}` } });
ok('filtro de clínica escrito errado é recusado, em vez de valer para todas', filtroErrado.status === 400, JSON.stringify(filtroErrado.dados));

secao('Link de anamnese');
const linkOk = await api(ana, '/api/anamnese/gerar-link', { metodo: 'POST', corpo: { paciente_id: pacA.id, modelo_id: 'padrao' } });
ok('ana gera link para paciente da própria clínica', linkOk.status === 200 && /\/anamnese\//.test(linkOk.dados?.url || ''), JSON.stringify(linkOk.dados));
const furo = await api(dani, '/api/anamnese/gerar-link', { metodo: 'POST', corpo: { paciente_id: pacA.id, modelo_id: 'padrao', clinica_id: clinB.id } });
ok('dani NÃO gera link de paciente alheio informando a própria clínica', furo.status === 404, `${furo.status} ${JSON.stringify(furo.dados)}`);
const inexistente = await api(dani, '/api/anamnese/gerar-link', { metodo: 'POST', corpo: { paciente_id: '00000000-0000-0000-0000-000000000000', modelo_id: 'padrao' } });
ok('paciente inexistente e paciente alheio respondem igual', inexistente.status === 404 && JSON.stringify(inexistente.dados) === JSON.stringify(furo.dados));
const proprio = await api(dani, '/api/anamnese/gerar-link', { metodo: 'POST', corpo: { paciente_id: pacB.id, modelo_id: 'padrao' } });
ok('dani gera link para paciente da própria clínica', proprio.status === 200, JSON.stringify(proprio.dados));

// desfaz o que este teste criou
await sql(`DELETE FROM agendamentos WHERE clinica_id = $1`, [clinL.id]);
await sql(`DELETE FROM pacientes WHERE clinica_id = $1`, [clinL.id]);
await sql(`DELETE FROM clinicas WHERE id = $1`, [clinL.id]);
await sql(`DELETE FROM auth.users WHERE email = 'fulano@teste.test'`);
await sql(`DELETE FROM profissionais_clinicas WHERE convidado = true`);
await sql(`DELETE FROM convites_equipe`);
await sql(`DELETE FROM anamnese_links`);
fim();
