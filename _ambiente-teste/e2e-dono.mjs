// Painel do dono da plataforma — ponta a ponta: acesso às unidades, clínica nova com a cobrança decidida,
// unidades que mudam de clínica ou saem, cobrança, pagamento a conferir, integrações e resposta do suporte.
import { api, entrar, fim, ok, secao, sql } from './util.mjs';

const gabriel = await entrar('gabriel@ortus.test');
const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');

const unidade = async (nome) => (await sql('SELECT id, rede_id FROM clinicas WHERE nome = $1', [nome]))[0];
const raiz = await unidade('Mais Sorriso');
const filial = await unidade('Mais Sorriso Centro');
const vizinha = await unidade('Clínica Bem Estar');
const [RAIZ, FILIAL, VIZINHA] = [raiz, filial, vizinha].map((u) => Number(u.id));
const profissional = async (nome) => Number((await sql('SELECT id FROM profissionais WHERE nome = $1', [nome]))[0].id);
const [ANA, BIA, CAIO] = [await profissional('Ana Prado'), await profissional('Bia Nunes'), await profissional('Caio Lima')];
const contar = async (texto, params = []) => Number((await sql(texto, params))[0].n);

// Texto que o banco escreve sozinho não pode aparecer em resposta nenhuma.
const TECNICO = /violates|constraint|duplicate key|row-level|syntax error|null value|relation "/i;
const respostas = [];
const chamar = async (...args) => { const r = await api(...args); respostas.push(JSON.stringify(r.dados ?? '')); return r; };
const novoAcesso = (quem, pessoa, clinicas, modulos = ['agenda', 'ficha_paciente'], rede = raiz.rede_id) =>
  quem.c.rpc('saas_acesso_definir', { p_profissional: pessoa, p_rede: rede, p_clinicas: clinicas, p_modulos: modulos });

const antesDaBia = await sql('SELECT modulo, pode_acessar FROM permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2', [BIA, RAIZ]);

secao('Acesso às unidades');
const daAna = await novoAcesso(ana, BIA, [RAIZ, FILIAL]);
ok('administrador de clínica não usa o caminho do painel', daAna.error?.code === '42501', JSON.stringify(daAna.error));
const entrou = await novoAcesso(gabriel, BIA, [RAIZ, FILIAL]);
ok('a Bia passa a entrar na filial', !entrou.error && JSON.stringify(entrou.data?.entrou?.map(Number)) === JSON.stringify([FILIAL]), JSON.stringify(entrou.error || entrou.data));
ok('a filial nova vem com os onze módulos decididos', await contar('SELECT count(*) AS n FROM permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2', [BIA, FILIAL]) === 11);
ok('os módulos que ela já tinha na raiz não mudam', await contar('SELECT count(*) AS n FROM permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2 AND pode_acessar', [BIA, RAIZ]) === antesDaBia.filter((m) => m.pode_acessar).length);
ok('a auditoria diz quem mudou', await contar(`SELECT count(*) AS n FROM audit_log WHERE entidade = 'profissionais_clinicas' AND profissional_nome = 'Gabriel Dono' AND (detalhes->'depois'->>'clinica_id')::bigint = $1`, [FILIAL]) >= 1);

await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id, convidado) VALUES ($1, $2, true)', [CAIO, RAIZ]);
const convidado = await novoAcesso(gabriel, CAIO, [RAIZ, FILIAL]);
const vinculosDoCaio = await sql('SELECT convidado FROM profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = ANY ($2)', [CAIO, [RAIZ, FILIAL]]);
ok('convidado de outra rede continua convidado na unidade nova', !convidado.error && vinculosDoCaio.length === 2 && vinculosDoCaio.every((v) => v.convidado === true), JSON.stringify(convidado.error || vinculosDoCaio));
const detalhe = (await gabriel.c.rpc('saas_rede_detalhe', { p_rede: raiz.rede_id })).data;
const fichaDoCaio = detalhe?.profissionais?.find((p) => Number(p.id) === CAIO);
ok('o painel sabe que ele é convidado', fichaDoCaio?.clinicas_rede?.length === 2 && fichaDoCaio.clinicas_rede.every((c) => c.convidado === true), JSON.stringify(fichaDoCaio?.clinicas_rede));
await novoAcesso(gabriel, CAIO, []);

const semAna = await novoAcesso(gabriel, ANA, [FILIAL]);
ok('a única administradora não sai da raiz', semAna.error?.hint === 'ultimo_administrador', JSON.stringify(semAna.error));
ok('e nada dela mudou', await contar('SELECT count(*) AS n FROM profissionais_clinicas WHERE profissional_id = $1', [ANA]) === 2);
const deFora = await novoAcesso(gabriel, BIA, [RAIZ, VIZINHA]);
ok('unidade de outra clínica é recusada inteira', deFora.error?.hint === 'unidade_de_outra_rede' && await contar('SELECT count(*) AS n FROM profissionais_clinicas WHERE profissional_id = $1', [BIA]) === 2, JSON.stringify(deFora.error));
const tirou = await novoAcesso(gabriel, BIA, []);
ok('lista vazia tira a pessoa da clínica, com as permissões', !tirou.error && await contar('SELECT count(*) AS n FROM permissoes_modulos WHERE profissional_id = $1', [BIA]) === 0, JSON.stringify(tirou.error));
await sql('INSERT INTO profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)', [BIA, RAIZ]);
for (const m of antesDaBia) {
  await sql('INSERT INTO permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, $4) ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = EXCLUDED.pode_acessar', [BIA, RAIZ, m.modulo, m.pode_acessar]);
}

secao('Clínica nova');
const criar = (corpo, quem = gabriel) => chamar(quem, '/api/super-admin/criar-cliente', { metodo: 'POST', corpo });
const base = { nomeRede: 'E2E Dono Auto', nomeDono: 'E2E Dona', emailDono: 'e2e.dono1@x.test', telefone: '(11)9 8888-7777', plano: 'clinica', cobranca: 'automatica', valorCentavos: 29700, diaVencimento: 10 };
ok('sem login, 401', (await criar(base, null)).status === 401);
ok('administrador de clínica, 403', (await criar(base, ana)).status === 403);
const semDecisao = await criar({ ...base, cobranca: undefined });
ok('sem dizer como cobrar, 400', semDecisao.status === 400 && /cobrada/.test(semDecisao.dados?.error || ''), JSON.stringify(semDecisao.dados));
ok('cobrança sem valor, 400', (await criar({ ...base, valorCentavos: 0 })).status === 400);
ok('vencimento dia 29, 400', (await criar({ ...base, diaVencimento: 29 })).status === 400);
ok('plano que não existe, 400', (await criar({ ...base, plano: 'inventado' })).status === 400);
ok('e-mail errado, 400', (await criar({ ...base, emailDono: 'sem-arroba' })).status === 400);
ok('nenhuma recusa deixou rastro', await contar(`SELECT count(*) AS n FROM redes WHERE nome LIKE 'E2E Dono%'`) === 0 && await contar(`SELECT count(*) AS n FROM auth.users WHERE email LIKE 'e2e.dono%'`) === 0);

const auto = await criar({ ...base, nomeFilial: 'E2E Dono Auto Filial' });
ok('cria com cobrança automática e filial', auto.status === 200 && auto.dados?.rede_id && auto.dados?.senha_temporaria?.length === 10, JSON.stringify(auto.dados));
const [redeAuto] = await sql('SELECT * FROM redes WHERE id = $1', [auto.dados?.rede_id]);
ok('nasce com a decisão gravada', redeAuto?.cobranca_automatica === true && redeAuto.assinatura_inicio && Number(redeAuto.valor_mensal_centavos) === 29700 && Number(redeAuto.dia_vencimento) === 10 && redeAuto.plano === 'clinica', JSON.stringify(redeAuto));
ok('e com o contato de quem recebe a fatura', redeAuto?.contato_email === base.emailDono && redeAuto.contato_nome === base.nomeDono && redeAuto.contato_telefone === base.telefone);
const unidadesNovas = await sql('SELECT id, nome, is_matriz FROM clinicas WHERE rede_id = $1 ORDER BY is_matriz DESC', [auto.dados?.rede_id]);
ok('a raiz tem o nome da clínica e a filial é a segunda unidade', unidadesNovas.length === 2 && unidadesNovas[0].nome === base.nomeRede && unidadesNovas[0].is_matriz === true && unidadesNovas[1].nome === 'E2E Dono Auto Filial', JSON.stringify(unidadesNovas));
const dona = await entrar(base.emailDono, auto.dados?.senha_temporaria);
const doisLados = await Promise.all(unidadesNovas.map((u) => dona.c.rpc('user_is_clinic_admin', { p_clinica: Number(u.id) })));
ok('a dona entra com a senha e administra as duas', doisLados.every((r) => r.data === true), JSON.stringify(doisLados.map((r) => r.error || r.data)));
ok('a auditoria diz quem criou', await contar(`SELECT count(*) AS n FROM audit_log WHERE entidade = 'rede' AND acao = 'criou' AND entidade_id = $1 AND profissional_nome = 'Gabriel Dono'`, [auto.dados?.rede_id]) === 1);
const [prox] = await sql('SELECT assinatura_proxima_cobranca($1) AS dia, hoje_br() AS hoje', [auto.dados?.rede_id]);
ok('a primeira cobrança é a do próximo vencimento, sem fatura retroativa', String(prox.dia) > String(prox.hoje) && await contar('SELECT count(*) AS n FROM faturas WHERE rede_id = $1', [auto.dados?.rede_id]) === 0, JSON.stringify(prox));

const manual = await criar({ ...base, nomeRede: 'E2E Dono Manual', emailDono: 'e2e.dono2@x.test', cobranca: 'manual', valorCentavos: 15000, plano: 'essencial' });
const livre = await criar({ ...base, nomeRede: 'E2E Dono Livre', emailDono: 'e2e.dono3@x.test', cobranca: 'sem_cobranca', plano: 'essencial' });
const resumo = (await gabriel.c.rpc('saas_assinaturas_resumo')).data?.redes || {};
const [redeManual] = await sql('SELECT * FROM redes WHERE id = $1', [manual.dados?.rede_id]);
const [redeLivre] = await sql('SELECT * FROM redes WHERE id = $1', [livre.dados?.rede_id]);
ok('manual grava o valor e não cobra sozinha', redeManual?.cobranca_automatica === false && Number(redeManual.valor_mensal_centavos) === 15000 && resumo[redeManual.id]?.estado === 'sem_cobranca', JSON.stringify(manual.dados));
ok('"não cobrar" grava valor zero, mesmo que a tela mande um', redeLivre?.cobranca_automatica === false && Number(redeLivre.valor_mensal_centavos) === 0, JSON.stringify(livre.dados));

const basico = await criar({ ...base, nomeRede: 'E2E Dono Basico', nomeFilial: 'Outra', emailDono: 'e2e.dono4@x.test', plano: 'basico' });
ok('plano de uma unidade com filial: 409 com a frase do plano', basico.status === 409 && /plano/i.test(basico.dados?.error || ''), JSON.stringify(basico.dados));
ok('e não sobra login, clínica nem pessoa', await contar(`SELECT (SELECT count(*) FROM auth.users WHERE email = 'e2e.dono4@x.test') + (SELECT count(*) FROM redes WHERE nome = 'E2E Dono Basico') + (SELECT count(*) FROM clinicas WHERE nome = 'E2E Dono Basico') AS n`) === 0);
const repetido = await criar({ ...base, nomeRede: 'E2E Dono Repetido', emailDono: ana.email });
ok('e-mail que já tem conta: 409 e nada nasce', repetido.status === 409 && await contar(`SELECT count(*) AS n FROM redes WHERE nome = 'E2E Dono Repetido'`) === 0, JSON.stringify(repetido.dados));
const juntas = await Promise.all([1, 2].map(() => criar({ ...base, nomeRede: 'E2E Dono Junto', emailDono: 'e2e.dono5@x.test', cobranca: 'sem_cobranca' })));
ok('dois cliques ao mesmo tempo criam uma clínica só', juntas.filter((r) => r.status === 200).length === 1 && await contar(`SELECT count(*) AS n FROM redes WHERE nome = 'E2E Dono Junto'`) === 1, juntas.map((r) => r.status).join(', '));

secao('Unidades que mudam de clínica ou saem');
const painel = gabriel.c;
const [raizNova, filialNova] = unidadesNovas.map((u) => Number(u.id));
const presa = await painel.rpc('saas_clinica_mover', { p_clinica: raizNova, p_rede: redeManual.id });
ok('raiz com filial não muda de clínica', presa.error?.hint === 'raiz_com_filiais', JSON.stringify(presa.error));
const movida = await painel.rpc('saas_clinica_mover', { p_clinica: filialNova, p_rede: redeManual.id });
const [chegou] = await sql('SELECT rede_id, is_matriz FROM clinicas WHERE id = $1', [filialNova]);
ok('a filial vai para outra clínica sem virar raiz dela', !movida.error && chegou.rede_id === redeManual.id && chegou.is_matriz === false, JSON.stringify(movida.error || chegou));
const mandaLa = await dona.c.rpc('user_is_rede_admin', { p_rede: redeManual.id });
ok('quem administra a unidade movida não passa a administrar a clínica de destino', mandaLa.data === false, JSON.stringify(mandaLa.error || mandaLa.data));
const separada = await painel.rpc('saas_clinica_mover', { p_clinica: filialNova, p_rede: null, p_rede_nova: 'E2E Dono Separada' });
const [redeSeparada] = await sql('SELECT r.id, r.cobranca_automatica, r.valor_mensal_centavos, c.is_matriz FROM redes r JOIN clinicas c ON c.rede_id = r.id WHERE c.id = $1', [filialNova]);
ok('virar clínica separada: nasce como raiz e sem cobrança', !separada.error && redeSeparada.is_matriz === true && redeSeparada.cobranca_automatica === false && Number(redeSeparada.valor_mensal_centavos) === 0, JSON.stringify(separada.error || redeSeparada));

// A clínica que vira filial de outra: a antiga fica sem unidade, e ninguém mais usa o que ela cobraria.
const sozinha = await criar({ ...base, nomeRede: 'E2E Dono Sozinha', emailDono: 'e2e.dono6@x.test' });
const [unicaUnidade] = await sql('SELECT id FROM clinicas WHERE rede_id = $1', [sozinha.dados?.rede_id]);
const juntou = await painel.rpc('saas_clinica_mover', { p_clinica: Number(unicaUnidade.id), p_rede: redeManual.id });
const [esvaziada] = await sql('SELECT cobranca_automatica FROM redes WHERE id = $1', [sozinha.dados?.rede_id]);
const [semCobrar] = await sql('SELECT public.assinatura_gerar_competencias(NULL, $1) AS r', [sozinha.dados?.rede_id]);
ok('clínica que fica sem unidade deixa de ser cobrada', juntou.data?.origem_vazia === true && esvaziada.cobranca_automatica === false && (semCobrar.r?.criadas || []).length === 0, JSON.stringify([juntou.error || juntou.data, esvaziada, semCobrar.r]));

const extra = Number((await painel.rpc('saas_clinica_salvar', { p_id: null, p_rede: redeAuto.id, p_dados: { nome: 'E2E Dono Extra' } })).data?.id);
await sql(`INSERT INTO pacientes (nome, telefone, clinica_id) VALUES ('E2E paciente da filial', '1', $1)`, [extra]);
const comPaciente = await painel.rpc('saas_clinica_excluir', { p_id: extra });
ok('filial com paciente não é apagada', comPaciente.error?.hint === 'unidade_com_pacientes' && !TECNICO.test(comPaciente.error.message), JSON.stringify(comPaciente.error));
await sql(`DELETE FROM pacientes WHERE nome = 'E2E paciente da filial'`);
await sql(`INSERT INTO despesas (clinica_id, descricao, valor, data, tipo) VALUES ($1, 'E2E aluguel', 10, current_date, 'saida')`, [extra]);
const comDinheiro = await painel.rpc('saas_clinica_excluir', { p_id: extra });
ok('nem a que tem movimento no financeiro', comDinheiro.error?.hint === 'unidade_com_movimento', JSON.stringify(comDinheiro.error));
await sql(`DELETE FROM despesas WHERE descricao = 'E2E aluguel'`);
ok('a raiz não é apagada', (await painel.rpc('saas_clinica_excluir', { p_id: raizNova })).error?.hint === 'unidade_principal');
ok('filial vazia sai', !(await painel.rpc('saas_clinica_excluir', { p_id: extra })).error && await contar('SELECT count(*) AS n FROM clinicas WHERE id = $1', [extra]) === 0);

secao('Cobrança');
const semValor = await painel.rpc('saas_assinatura_cobranca', { p_rede: redeSeparada.id, p_automatica: true });
ok('cobrança automática sem valor é recusada com explicação', /valor/.test(semValor.error?.message || ''), JSON.stringify(semValor.error));
await painel.rpc('saas_rede_salvar', { p_id: redeSeparada.id, p_dados: { valor_mensal_centavos: 9900 } });
const ligada = await painel.rpc('saas_assinatura_cobranca', { p_rede: redeSeparada.id, p_automatica: true });
ok('com valor, liga', ligada.data?.cobranca_automatica === true && ligada.data?.proxima_cobranca, JSON.stringify(ligada.error || ligada.data?.estado));
const [criada] = (await sql('SELECT public.assinatura_gerar_competencias(($1::date - 5), $2) AS r', [ligada.data?.proxima_cobranca, redeSeparada.id]))[0].r?.criadas || [];
ok('a data mostrada é a da fatura que a rotina cria', criada?.vencimento === ligada.data?.proxima_cobranca, JSON.stringify([ligada.data?.proxima_cobranca, criada]));
await sql('DELETE FROM faturas WHERE rede_id = $1', [redeSeparada.id]);
const zerar = await painel.rpc('saas_rede_salvar', { p_id: redeSeparada.id, p_dados: { valor_mensal_centavos: 0 } });
ok('com a cobrança ligada o valor não vai a zero', zerar.error?.hint === 'cobranca_sem_valor', JSON.stringify(zerar.error));
const soContato = await painel.rpc('saas_rede_salvar', { p_id: redeSeparada.id, p_dados: { cnpj: '11.222.333/0001-81' } });
const [depois] = await sql('SELECT cnpj, valor_mensal_centavos, nome FROM redes WHERE id = $1', [redeSeparada.id]);
ok('salvar só o CNPJ não mexe no valor nem no nome', !soContato.error && depois.cnpj === '11.222.333/0001-81' && Number(depois.valor_mensal_centavos) === 9900 && depois.nome === 'E2E Dono Separada', JSON.stringify(depois));
const [datas] = await sql(`SELECT (hoje_br() + 30)::text AS trinta, (hoje_br() + 61)::text AS demais, date_trunc('month', hoje_br())::date::text AS mes, hoje_br()::text AS hoje`);
ok('prazo extra até 60 dias', !(await painel.rpc('saas_assinatura_prazo', { p_rede: redeSeparada.id, p_ate: datas.trinta })).error && Boolean((await painel.rpc('saas_assinatura_prazo', { p_rede: redeSeparada.id, p_ate: datas.demais })).error));
const fatura = await painel.rpc('saas_fatura_salvar', { p_rede: redeSeparada.id, p_competencia: datas.mes, p_vencimento: datas.trinta, p_valor_centavos: 9900 });
const paga = await painel.rpc('saas_fatura_status', { p_id: fatura.data?.id, p_status: 'paga', p_pago_em: datas.hoje, p_metodo: 'Pix' });
const faturas = (await painel.rpc('saas_rede_faturas', { p_rede: redeSeparada.id })).data;
ok('fatura lançada e paga pelo painel', !fatura.error && !paga.error && faturas?.[0]?.status === 'paga' && faturas[0].origem === 'manual', JSON.stringify(fatura.error || paga.error || faturas));
// Baixa por engano numa fatura que teve cartão recusado: dá para desfazer. Na que o provedor aprovou, não.
await sql(`UPDATE faturas SET status = 'aberta', pago_em = NULL, pagamento_ref = 'e2e-recusado', pagamento_status = 'recusado' WHERE id = $1`, [fatura.data?.id]);
await painel.rpc('saas_fatura_status', { p_id: fatura.data?.id, p_status: 'paga' });
const desfeita = await painel.rpc('saas_fatura_status', { p_id: fatura.data?.id, p_status: 'aberta' });
ok('baixa feita à mão se desfaz, mesmo com um cartão recusado antes', !desfeita.error && (await painel.rpc('saas_rede_faturas', { p_rede: redeSeparada.id })).data?.[0]?.status === 'aberta', JSON.stringify(desfeita.error));
await sql(`UPDATE faturas SET status = 'paga', pago_em = hoje_br(), pagamento_ref = 'e2e-aprovado', pagamento_status = 'aprovado' WHERE id = $1`, [fatura.data?.id]);
ok('a que o provedor aprovou não reabre por aqui', /provedor/.test((await painel.rpc('saas_fatura_status', { p_id: fatura.data?.id, p_status: 'aberta' })).error?.message || ''));
await sql(`UPDATE faturas SET pagamento_ref = NULL, pagamento_status = NULL WHERE id = $1`, [fatura.data?.id]);
await sql('UPDATE redes SET ativa = false WHERE id = $1', [redeSeparada.id]);
const suspensa = (await painel.rpc('saas_rede_assinatura', { p_rede: redeSeparada.id })).data?.estado;
const voltou = (await painel.rpc('saas_assinatura_reativar', { p_rede: redeSeparada.id })).data?.estado;
ok('clínica suspensa volta pelo mesmo botão da cancelada', suspensa === 'suspensa' && voltou === 'ativa', `${suspensa} → ${voltou}`);

// Compra paga que ficou sem conta, com 60 mais novas na frente: a lista do painel é de 60.
await sql(`INSERT INTO assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, aceite_termos_em, status, criado_em, provisionamento_erro, provisionamento_tentativas)
  SELECT 'basico', 'Básico', 9700, 'E2E Dono Fila', 'E2E', 'e2e.fila' || n || '@x.test', now(), CASE WHEN n = 0 THEN 'pago' ELSE 'cancelado' END, now() - interval '1 day' + n * interval '1 minute', CASE WHEN n = 0 THEN 'não criou' END, CASE WHEN n = 0 THEN 6 ELSE 0 END
    FROM generate_series(0, 65) n`);
const listaDeCompras = (await painel.rpc('saas_assinaturas_pendencias')).data?.pedidos || [];
ok('a compra paga sem conta vem primeiro, mesmo com muitas mais novas', listaDeCompras[0]?.email === 'e2e.fila0@x.test' && listaDeCompras.length === 60, JSON.stringify(listaDeCompras.slice(0, 2).map((p) => [p.email, p.status])));
await sql(`DELETE FROM assinatura_pedidos WHERE email LIKE 'e2e.fila%@x.test'`);

const [evento] = await sql(`INSERT INTO pagamento_eventos (provedor, pagamento_ref, estado, alvo, resultado, motivo, valor_centavos) VALUES ('mercadopago', 'e2e-dono-1', 'aprovado', 'pedido', 'revisar', 'email_em_uso', 9700) RETURNING id`);
const naLista = async () => ((await painel.rpc('saas_assinaturas_pendencias')).data?.revisar || []).some((e) => Number(e.id) === Number(evento.id));
ok('pagamento sem clínica aparece para conferir', await naLista());
const semNota = await painel.rpc('saas_pagamento_resolver', { p_evento: Number(evento.id), p_resolucao: ' ' });
ok('dar por conferido pede a anotação', Boolean(semNota.error), 'passou sem nota');
const conferido = await painel.rpc('saas_pagamento_resolver', { p_evento: Number(evento.id), p_resolucao: 'Estornado no Mercado Pago' });
ok('dado por conferido, sai da lista', !conferido.error && !(await naLista()), JSON.stringify(conferido.error));
const deNovo = await painel.rpc('saas_pagamento_resolver', { p_evento: Number(evento.id), p_resolucao: 'De novo' });
ok('quem chega depois recebe a explicação', deNovo.error?.code === 'P0002' && /já conferido/.test(deNovo.error.message), JSON.stringify(deNovo.error));

secao('Apagar clínica');
const apagar = (corpo, quem = gabriel) => chamar(quem, '/api/super-admin/rede', { metodo: 'DELETE', corpo });
ok('GET e PATCH não existem mais', (await api(gabriel, `/api/super-admin/rede?id=${redeAuto.id}`)).status === 405 && (await api(gabriel, '/api/super-admin/rede', { metodo: 'PATCH', corpo: { id: redeAuto.id, nome: 'x' } })).status === 405);
ok('sem login 401, administrador de clínica 403', (await apagar({ id: redeAuto.id }, null)).status === 401 && (await apagar({ id: redeAuto.id }, ana)).status === 403);
ok('id que não é id, 400; clínica que não existe, 404', (await apagar({ id: '1 OR 1=1' })).status === 400 && (await apagar({ id: '00000000-0000-4000-8000-000000000000' })).status === 404);
const cheia = await apagar({ id: redeAuto.id });
ok('com unidade, 409', cheia.status === 409 && /unidades/.test(cheia.dados?.error || ''), JSON.stringify(cheia.dados));
await painel.rpc('saas_clinica_mover', { p_clinica: filialNova, p_rede: redeManual.id });
const comPagas = await apagar({ id: redeSeparada.id });
ok('sem unidade mas com fatura paga, 409', comPagas.status === 409 && /faturas pagas/.test(comPagas.dados?.error || ''), JSON.stringify(comPagas.dados));
await sql('DELETE FROM faturas WHERE rede_id = $1', [redeSeparada.id]);
const vazia = await apagar({ id: redeSeparada.id });
ok('vazia, apaga', vazia.status === 200 && await contar('SELECT count(*) AS n FROM redes WHERE id = $1', [redeSeparada.id]) === 0, JSON.stringify(vazia.dados));
ok('e a auditoria diz quem apagou e o nome', await contar(`SELECT count(*) AS n FROM audit_log WHERE entidade = 'rede' AND acao = 'apagou' AND entidade_id = $1 AND profissional_nome = 'Gabriel Dono' AND detalhes->>'nome' = 'E2E Dono Separada'`, [redeSeparada.id]) === 1);

secao('Integrações');
const integra = await chamar(gabriel, '/api/super-admin/integracoes');
ok('diz se dá para cobrar e traz os endereços', typeof integra.dados?.mercadopago?.pronto === 'boolean' && /\/api\/google\/retorno$/.test(integra.dados?.google?.urlRetorno || '') && /\/api\/pagamentos\/webhook$/.test(integra.dados?.mercadopago?.urlWebhook || ''), JSON.stringify(integra.dados?.mercadopago));
const conferida = await chamar(gabriel, '/api/super-admin/assinaturas', { metodo: 'POST', corpo: { acao: 'conferir_fatura', fatura: 999999999 } });
ok('conferir fatura que não existe, 404', conferida.status === 404, JSON.stringify(conferida.dados));

secao('A clínica fica sabendo que o suporte respondeu');
const conversa = (await bia.c.rpc('suporte_abrir', { p_clinica: RAIZ })).data;
const temResposta = async () => {
  const { data } = await bia.c.from('suporte_conversas').select('ultima_da_ortus_em, clinica_leu_ate').eq('clinica_id', RAIZ).maybeSingle();
  return Boolean(data?.ultima_da_ortus_em) && (!data.clinica_leu_ate || data.ultima_da_ortus_em > data.clinica_leu_ate);
};
await bia.c.from('suporte_mensagens').insert({ conversa_id: conversa, lado: 'clinica', texto: 'e2e: como troco o logo?' });
ok('sem resposta, nada a avisar', !(await temResposta()));
await gabriel.c.from('suporte_mensagens').insert({ conversa_id: conversa, lado: 'ortus', texto: 'e2e: em Configurações' });
ok('com a resposta, a clínica tem o que ler', await temResposta());
await bia.c.rpc('suporte_marcar_lido', { p_conversa: conversa });
ok('depois de abrir, o aviso some', !(await temResposta()));
const alheia = await gabriel.c.rpc('suporte_abrir', { p_clinica: RAIZ });
ok('o dono responde pelo painel, não abre a conversa no lugar da clínica', alheia.error?.code === '42501', JSON.stringify(alheia.error || alheia.data));

ok('nenhuma resposta das rotas trouxe texto do banco', !respostas.some((r) => TECNICO.test(r)), respostas.find((r) => TECNICO.test(r)));

// Limpeza: a próxima bateria encontra o ambiente como estava.
await sql(`DELETE FROM suporte_mensagens WHERE texto LIKE 'e2e:%'`);
await sql(`DELETE FROM suporte_conversas WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM suporte_mensagens m WHERE m.conversa_id = $1)`, [conversa]);
await sql(`DELETE FROM pagamento_eventos WHERE pagamento_ref = 'e2e-dono-1'`);
await sql(`DELETE FROM auth.users WHERE email LIKE 'e2e.dono%'`);
await sql(`DELETE FROM clinicas WHERE rede_id IN (SELECT id FROM redes WHERE nome LIKE 'E2E Dono%')`);
await sql(`DELETE FROM redes WHERE nome LIKE 'E2E Dono%'`);
fim();
