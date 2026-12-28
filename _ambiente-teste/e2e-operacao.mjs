// O que cuida do próprio Ortus: saúde, vigia e alertas, relatos, e as cópias de segurança das clínicas (tirar, guardar
// fora, baixar e devolver). Pela API; o que depende de tempo ou de serviço fora do ar, pelo serviço compilado, com o
// mesmo banco.
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEGREDO_CRON, TESTE, api, emails, entrar, env, fim, limparEmails, ok, resendFalha, secao, sql } from './util.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const [gabriel, ana, bia] = await Promise.all(['gabriel@ortus.test', 'ana.admin@maissorriso.test', 'bia.recepcao@maissorriso.test'].map((e) => entrar(e)));
const DONOS = ['gabriel@ortus.test', 'juliano@ortus.test'];
const um = async (texto, params) => (await sql(texto, params))[0];
const agendador = (caminho, segredo = SEGREDO_CRON) => api(null, caminho, { cabecalhos: segredo ? { authorization: `Bearer ${segredo}` } : {} });
const espera = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ---------------------------------------------------------------------------
secao('Saúde: o que qualquer um vê');
await sql('DELETE FROM alertas_operacao');
await sql('DELETE FROM rotinas_execucoes');
await sql('DELETE FROM falhas_servidor');
await espera(10_100); // a resposta fica guardada 10 s, e outra bateria pode ter acabado de pedir
const viva = await api(null, '/api/saude/viva');
ok('viva: a API e o banco respondem, com a versão', viva.status === 200 && viva.dados.ok === true && /^\d+\.\d+\.\d+/.test(viva.dados.versao) && Object.keys(viva.dados).length === 2, JSON.stringify(viva.dados));
const nova = await api(null, '/api/saude');
ok('sem o vigia ter rodado: 200, e diz que falta', nova.status === 200 && nova.dados.ok === false && nova.dados.banco === 'ok' && nova.dados.agendador === 'sem_registro', JSON.stringify(nova.dados));
ok('só diz o combinado: nenhum nome de variável, e-mail nem contagem', JSON.stringify(Object.keys(nova.dados).sort()) === JSON.stringify(['agendador', 'banco', 'configuracao', 'ok', 'verificado_em', 'versao']));

secao('Vigia: abre, avisa uma vez e fecha');
ok('sem o segredo do agendador, ou com outro: 401', (await agendador('/api/saude/vigia', null)).status === 401 && (await agendador('/api/saude/vigia', 'errado')).status === 401
  && (await api(gabriel, '/api/saude/vigia')).status === 401);
/** Só o que estes testes mexem: a cópia diária e o disco dependem da máquina em que o teste roda. */
const daMaquina = ['copia_banco', 'disco'];
const vigiar = async () => {
  const { status, dados } = await agendador('/api/saude/vigia');
  return { status, ...dados, chaves: (dados.itens || []).map((i) => i.chave).filter((c) => !daMaquina.includes(c)).sort() };
};
const alertasPorEmail = async (assunto = /Atenção|Configuração|Tudo voltou|De volta/) => (await emails()).filter((e) => assunto.test(e.subject));
await limparEmails();
const primeira = await vigiar();
ok('rotina que nunca rodou vira alerta, e o que falta configurar também', primeira.status === 200 && primeira.ok === true && ['rotina:assinaturas', 'rotina:backup', 'rotina:lembretes', 'rotina:rapida', 'aviso:destinatarios'].every((c) => primeira.chaves.includes(c)), JSON.stringify(primeira));
let caixa = await alertasPorEmail();
ok('um e-mail pelo que parou e outro pelo que falta completar, para cada dono', caixa.length === 2 && caixa.every((e) => JSON.stringify([...e.to].sort()) === JSON.stringify(DONOS)) && caixa.some((e) => /Atenção/.test(e.subject) && /Lembretes de consulta: nenhuma execução/.test(e.text)), JSON.stringify(caixa.map((e) => [e.to, e.subject])));
const segunda = await vigiar();
ok('na passada seguinte ninguém recebe de novo', segunda.alertas_novos === 0 && segunda.email.enviados === 0 && (await alertasPorEmail()).length === caixa.length, JSON.stringify(segunda.email));

const rodou = (rotina, { ha = '1 minute', certo = true, resumo = {} } = {}) => sql(
  `INSERT INTO rotinas_execucoes (rotina, iniciou_em, terminou_em, ok, resumo) VALUES ($1, now() - $2::interval, now() - $2::interval, $3, $4)`, [rotina, ha, certo, JSON.stringify(resumo)]);
for (const rotina of ['lembretes', 'assinaturas', 'backup', 'rapida']) await rodou(rotina);
await limparEmails();
const voltou = await vigiar();
caixa = await alertasPorEmail();
ok('voltaram: os alertas fecham e sai um e-mail só', !voltou.chaves.some((c) => c.startsWith('rotina:')) && voltou.alertas_fechados >= 4 && caixa.length === 1 && /voltou ao normal|De volta ao normal/.test(caixa[0].subject), JSON.stringify([voltou.chaves, caixa.map((e) => e.subject)]));

await rodou('rapida', { ha: '10 seconds', certo: false });
ok('uma passada ruim da rotina rápida não é alerta se outra deu certo há pouco', !(await vigiar()).chaves.includes('rotina:rapida'));
await rodou('assinaturas', { ha: '10 seconds', certo: false, resumo: { avisos_falhos: 2, provedor_sem_resposta: true } });
await resendFalha(true);
const semEmail = await vigiar();
const oAlerta = await um(`SELECT detalhe, avisado_em FROM alertas_operacao WHERE chave = 'rotina:assinaturas'`);
ok('rotina que falhou diz o que sobrou', /não terminou bem/.test(oAlerta.detalhe) && /2 e-mails de cobrança não saíram/.test(oAlerta.detalhe) && /Mercado Pago não respondeu/.test(oAlerta.detalhe), oAlerta.detalhe);
ok('e-mail que não saiu: o alerta fica, sem contar como avisado', semEmail.email.nao_enviados === 1 && oAlerta.avisado_em === null, JSON.stringify([semEmail.email, oAlerta]));
await resendFalha(false);
await limparEmails();
await vigiar();
ok('e a passada seguinte manda', (await alertasPorEmail()).some((e) => /Assinaturas e cobranças/.test(e.text)));
await limparEmails();
await sql(`UPDATE alertas_operacao SET avisado_em = now() - interval '21 hours'`);
await vigiar();
caixa = await alertasPorEmail();
ok('o que continua parado volta uma vez por dia; o que só falta completar, não', caixa.length === 1 && /Atenção/.test(caixa[0].subject), JSON.stringify(caixa.map((e) => e.subject)));

await sql('DELETE FROM falhas_servidor');
await sql(`INSERT INTO falhas_servidor (origem, mensagem) SELECT CASE WHEN n <= 15 THEN 'POST /api/dados' ELSE 'rotina/lembretes' END, 'teste' FROM generate_series(1, 25) n`);
const comFalhas = await vigiar();
ok('mais de 20 falhas abrem alerta, com as origens mais frequentes', /25 desde/.test(comFalhas.itens.find((i) => i.chave === 'falhas')?.detalhe) && /POST \/api\/dados \(15\), rotina\/lembretes \(10\)/.test(comFalhas.itens.find((i) => i.chave === 'falhas')?.detalhe), JSON.stringify(comFalhas.itens));
await sql(`DELETE FROM falhas_servidor WHERE id IN (SELECT id FROM falhas_servidor WHERE mensagem = 'teste' LIMIT 12)`);
ok('com 13, ainda aberto: só fecha com 10 ou menos', (await vigiar()).chaves.includes('falhas'));
await sql(`DELETE FROM falhas_servidor WHERE id IN (SELECT id FROM falhas_servidor WHERE mensagem = 'teste' LIMIT 3)`);
ok('com 10, fecha', !(await vigiar()).chaves.includes('falhas'));

await limparEmails();
await sql(`INSERT INTO pagamento_eventos (provedor, pagamento_ref, estado, alvo, resultado, motivo, valor_centavos) VALUES ('mercadopago', 'operacao-1', 'aprovado', 'pedido', 'revisar', 'email_em_uso', 9700)`);
const cobranca = await vigiar();
ok('pagamento a conferir vira alerta e e-mail de cobrança', cobranca.chaves.includes('pagamento:operacao-1') && (await alertasPorEmail(/Cobrança/)).some((e) => /nº operacao-1/.test(e.text)), JSON.stringify(cobranca.chaves));
await sql(`DELETE FROM pagamento_eventos WHERE pagamento_ref = 'operacao-1'`);
await limparEmails();
ok('resolvido, fecha sem mandar "voltou ao normal"', !(await vigiar()).chaves.includes('pagamento:operacao-1') && !(await alertasPorEmail()).some((e) => /voltou|De volta/.test(e.subject)));

await sql(`INSERT INTO falhas_servidor (origem, mensagem, criado_em) VALUES ('x', 'velha', now() - interval '31 days')`);
await sql(`INSERT INTO rotinas_execucoes (rotina, iniciou_em) VALUES ('lembretes', now() - interval '91 days')`);
const faxina = await vigiar();
ok('falha de 31 dias e execução de 91 saem', faxina.limpeza.falhas_apagadas === 1 && faxina.limpeza.execucoes_apagadas === 1, JSON.stringify(faxina.limpeza));

await espera(10_100);
const emDia = await api(null, '/api/saude');
ok('com o vigia em dia e a configuração inteira: tudo certo', emDia.status === 200 && emDia.dados.agendador === 'ok' && emDia.dados.configuracao === 'ok' && emDia.dados.ok === true, JSON.stringify(emDia.dados));
await sql(`UPDATE rotinas_execucoes SET iniciou_em = iniciou_em - interval '2 hours' WHERE rotina = 'vigia'`);
await sql(`INSERT INTO alertas_operacao (chave, detalhe) VALUES ('config:email', 'teste')`);
await espera(10_100);
const parado = await api(null, '/api/saude');
ok('vigia sem sinal há duas horas: 503, e falta de configuração sem dizer qual', parado.status === 503 && parado.dados.agendador === 'atrasado' && parado.dados.configuracao === 'incompleta' && !/email|teste/.test(JSON.stringify(parado.dados)), JSON.stringify(parado.dados));

secao('Aba Operação do painel');
const operacao = await api(gabriel, '/api/painel/operacao');
ok('o dono vê alertas, falhas, a última de cada rotina e a versão', operacao.status === 200 && operacao.dados.alertas.some((x) => x.chave === 'config:email') && operacao.dados.totalFalhas === operacao.dados.falhas.length
  && operacao.dados.ultimas.map((u) => u.rotina).sort().join() === 'assinaturas,backup,lembretes,rapida,vigia' && operacao.dados.versao === viva.dados.versao, JSON.stringify(operacao.dados).slice(0, 400));
ok('administrador de clínica e visitante, não', (await api(ana, '/api/painel/operacao')).status === 403 && (await api(null, '/api/painel/operacao')).status === 401);

// ---------------------------------------------------------------------------
secao('Relatos: da tela de Ajuda à fila do dono');
await sql('DELETE FROM relatos_suporte');
await limparEmails();
const clinA = (await um(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`)).id;
const clinB = (await um(`SELECT id FROM clinicas WHERE nome = 'Clínica Bem Estar'`)).id;
const relatar = (quem, corpo) => api(quem, '/api/relatos', { metodo: 'POST', corpo: { tipo: 'bug', assunto: 'A agenda não abre', descricao: 'Fica em branco.', clinicaId: clinA, ...corpo } });
ok('sem login: 401; sem assunto: 400 com o que falta', (await relatar(null)).status === 401 && /assunto/.test((await relatar(bia, { assunto: ' ' })).dados?.error));
const relato = await relatar(bia, { assunto: 'A agenda\nnão abre' });
ok('gravado, com aviso por e-mail', relato.status === 200 && relato.dados.ok === true && relato.dados.email.enviado === true, JSON.stringify(relato.dados));
const linha = await um('SELECT * FROM relatos_suporte WHERE id = $1', [relato.dados.id]);
ok('guarda quem, de que clínica, e que o e-mail saiu', linha.assunto === 'A agenda não abre' && linha.autor_nome === 'Bia Nunes' && linha.clinica_nome === 'Mais Sorriso' && linha.email_enviado_em && linha.email_erro === null && linha.status === 'aberto', JSON.stringify(linha));
const [aviso] = await emails();
ok('o aviso vai para os donos, e responder fala com quem relatou', JSON.stringify([...aviso.to].sort()) === JSON.stringify(DONOS) && [].concat(aviso.reply_to)[0] === 'bia.recepcao@maissorriso.test' && /Fica em branco/.test(aviso.text), JSON.stringify(aviso).slice(0, 300));
await resendFalha(true);
const semAviso = await relatar(bia, { clinicaId: clinB, tipo: 'sugestao', assunto: 'Cor' });
await resendFalha(false);
const guardado = await um('SELECT clinica_id, clinica_nome, email_enviado_em, email_erro FROM relatos_suporte WHERE id = $1', [semAviso.dados?.id]);
ok('e-mail que não sai não é erro para quem relatou: o motivo fica na fila', semAviso.status === 200 && semAviso.dados.email.enviado === false && guardado.email_enviado_em === null && /recusou/.test(guardado.email_erro), JSON.stringify([semAviso.dados, guardado]));
ok('clínica em que a pessoa não trabalha não entra no relato', guardado.clinica_id === null && guardado.clinica_nome === null, JSON.stringify(guardado));
for (let i = 0; i < 3; i += 1) await relatar(bia, { assunto: `Mais ${i}` });
await sql(`UPDATE relatos_suporte SET criado_em = now() - interval '45 minutes' WHERE id = $1`, [relato.dados.id]);
const demais = await relatar(bia);
ok('o sexto da hora espera, e a resposta diz quanto', demais.status === 429 && /5 relatos na última hora. Tente de novo em 15 minutos/.test(demais.dados.error) && demais.cabecalhos.get('retry-after') === '900', JSON.stringify([demais.dados, demais.cabecalhos.get('retry-after')]));
ok('outra pessoa envia normalmente', (await relatar(ana, { tipo: 'sugestao', assunto: 'Da Ana' })).status === 200);

const fila = (quem, busca = '') => api(quem, `/api/painel/relatos${busca}`);
const toda = await fila(gabriel);
ok('a fila vem do mais novo ao mais antigo, com as contagens', toda.status === 200 && toda.dados.total === 6 && toda.dados.abertos === 6 && toda.dados.relatos[0].assunto === 'Da Ana' && toda.dados.relatos.at(-1).id === relato.dados.id, JSON.stringify(toda.dados).slice(0, 300));
const mudou = await api(gabriel, `/api/painel/relatos/${relato.dados.id}`, { metodo: 'PATCH', corpo: { status: 'resolvido' } });
ok('mudar a situação devolve o que ficou, com a hora do banco', mudou.status === 200 && mudou.dados.status === 'resolvido' && mudou.dados.atualizado_em, JSON.stringify(mudou.dados));
const trilha = await um(`SELECT profissional_nome, detalhes FROM audit_log WHERE entidade = 'relatos_suporte' AND entidade_id = $1`, [String(relato.dados.id)]);
ok('e a trilha diz quem mudou', trilha?.profissional_nome === 'Gabriel Dono' && trilha.detalhes.depois.status === 'resolvido', JSON.stringify(trilha));
const [resolvidos, sugestoes, pagina] = await Promise.all([fila(gabriel, '?status=resolvido'), fila(gabriel, '?tipo=sugestao&status=aberto'), fila(gabriel, '?inicio=5')]);
ok('filtros e páginas são do banco', resolvidos.dados.total === 1 && resolvidos.dados.abertos === 5 && sugestoes.dados.total === 2 && pagina.dados.relatos.length === 1 && pagina.dados.total === 6, JSON.stringify([resolvidos.dados.total, sugestoes.dados.total, pagina.dados.relatos.length]));
ok('situação que não existe: 400; relato que não existe: 404', (await api(gabriel, `/api/painel/relatos/${relato.dados.id}`, { metodo: 'PATCH', corpo: { status: 'sumiu' } })).status === 400
  && (await api(gabriel, '/api/painel/relatos/999999', { metodo: 'PATCH', corpo: { status: 'aberto' } })).status === 404);
ok('administrador de clínica não vê nem muda a fila', (await fila(ana)).status === 403 && (await api(ana, `/api/painel/relatos/${relato.dados.id}`, { metodo: 'PATCH', corpo: { status: 'aberto' } })).status === 403);

// ---------------------------------------------------------------------------
secao('Cópia de segurança: tirar e guardar fora do banco');
await sql('DELETE FROM backups');
const backup = (quem, corpo) => api(quem, '/api/backup', { metodo: 'POST', corpo });
const ler = (busca = '') => api(gabriel, `/api/backup${busca}`);
const noR2 = async (id) => (await (await fetch(`${TESTE}/objetos`)).json()).filter((o) => o.chave.includes(`/backups/${id}/`));
ok('só o dono', (await api(null, '/api/backup')).status === 401 && (await api(ana, '/api/backup')).status === 403 && (await backup(ana, { acao: 'criar' })).status === 403);
const criada = await backup(gabriel, { acao: 'criar' });
const { copia } = criada.dados;
ok('a cópia nasce inteira e guardada no R2', criada.status === 200 && copia.concluido_em && copia.onde === 'r2' && copia.linhas > 100 && copia.erro === null && /Gabriel Dono/.test(copia.observacao), JSON.stringify(criada.dados));
const partes = await um(`SELECT count(*)::int AS todas, count(*) FILTER (WHERE dados IS NULL AND chave IS NOT NULL AND sha256 IS NOT NULL)::int AS fora FROM backup_partes WHERE backup_id = $1`, [copia.id]);
ok('todas as partes saíram do banco', partes.todas > 20 && partes.fora === partes.todas && (await noR2(copia.id)).length === partes.todas, JSON.stringify(partes));
ok('e contam no espaço do projeto, em nenhuma clínica', (await um(`SELECT count(*)::int AS n FROM armazenamento_objetos WHERE caminho LIKE $1 AND clinica_id IS NULL AND confirmado`, [`backups/${copia.id}/%`])).n === partes.todas);
ok('aparece na lista', (await ler()).dados.copias.some((c) => c.id === copia.id));

secao('Cópia de segurança: baixar');
const lista = (await ler(`?partes=${copia.id}`)).dados.partes;
const dosPacientes = lista.find((p) => p.tabela === 'pacientes');
const baixada = await ler(`?partes=${copia.id}&parte=${dosPacientes.id}`);
ok('cada parte desce em JSON, já comprimida', baixada.status === 200 && Array.isArray(baixada.dados) && baixada.dados.length === dosPacientes.linhas && baixada.cabecalhos.get('content-encoding') === 'gzip' && /json/.test(baixada.tipo), `${baixada.status} ${baixada.tipo}`);
ok('sem as senhas das contas', !JSON.stringify((await ler(`?partes=${copia.id}&parte=${lista.find((p) => p.tabela === 'auth.users').id}`)).dados).includes('encrypted_password'));
ok('parte ou cópia que não existe: diz que não existe mais', (await ler(`?partes=${copia.id}&parte=999999`)).status === 409 && /não existe mais/.test((await ler('?partes=999999')).dados.error) && (await ler('?partes=abc')).status === 400);

secao('Cópia de segurança: devolver');
const vitima = await um(`SELECT id, nome FROM pacientes WHERE nome = 'Renata Lopes'`);
const vizinha = await um(`SELECT id, nome FROM pacientes WHERE nome = 'Patrícia Gomes'`);
const antes = (await um('SELECT count(*)::int AS n FROM agendamentos WHERE paciente_id = $1', [vitima.id])).n;
await sql('DELETE FROM pacientes WHERE id = ANY ($1::uuid[])', [[vitima.id, vizinha.id]]);
ok('as clínicas que estão na cópia', (await ler(`?clinicas=${copia.id}`)).dados.clinicas.some((c) => c.id === clinA && c.nome === 'Mais Sorriso' && c.existe === true));
const cedo = await backup(gabriel, { acao: 'devolver', id: copia.id, clinica_id: clinA, simular: true });
ok('antes de trazer do R2: 409, pedindo para preparar', cedo.status === 409 && cedo.dados.preparar === true, JSON.stringify(cedo.dados));
let trazida;
for (let vez = 0; vez < 50; vez += 1) {
  trazida = await backup(gabriel, { acao: 'preparar', id: copia.id });
  if (trazida.status !== 200 || trazida.dados.faltam === 0) break;
}
ok('trazer do R2 até não faltar nada', trazida.status === 200 && trazida.dados.faltam === 0 && trazida.dados.total === partes.todas, JSON.stringify(trazida.dados));
const previa = await backup(gabriel, { acao: 'devolver', id: copia.id, clinica_id: clinA });
ok('sem dizer nada é só prévia: mostra quem falta e não grava', previa.status === 200 && previa.dados.simulacao === true && previa.dados.tabelas.pacientes === 2 && previa.dados.pacientes.some((p) => p.nome === vitima.nome) && !(await um('SELECT 1 FROM pacientes WHERE id = $1', [vitima.id])), JSON.stringify(previa.dados));
const devolvida = await backup(gabriel, { acao: 'devolver', id: copia.id, clinica_id: clinA, pacientes: [vitima.id], simular: false });
ok('de volta só quem foi escolhida, com as consultas dela', devolvida.status === 200 && devolvida.dados.tabelas.pacientes === 1 && (await um('SELECT count(*)::int AS n FROM agendamentos WHERE paciente_id = $1', [vitima.id])).n === antes && antes > 0
  && !(await um('SELECT 1 FROM pacientes WHERE id = $1', [vizinha.id])), JSON.stringify(devolvida.dados));
const todos = await backup(gabriel, { acao: 'devolver', id: copia.id, clinica_id: 'todas', simular: false });
ok('todas as clínicas: volta o resto', todos.status === 200 && Boolean(await um('SELECT 1 FROM pacientes WHERE id = $1', [vizinha.id])), JSON.stringify(todos.dados));
ok('pedidos sem sentido são recusados', (await backup(gabriel, { acao: 'devolver', id: copia.id })).status === 400 && (await backup(gabriel, { acao: 'devolver', id: copia.id, clinica_id: clinA, pacientes: ['x'] })).status === 400
  && (await backup(gabriel, { acao: 'preparar' })).status === 400 && (await backup(gabriel, { acao: 'sumir', id: copia.id })).status === 400);
ok('soltar tira do banco o que veio do R2', (await backup(gabriel, { acao: 'soltar', id: copia.id })).status === 200 && (await um('SELECT count(*)::int AS n FROM backup_partes WHERE backup_id = $1 AND dados IS NOT NULL', [copia.id])).n === 0);
await sql(`UPDATE backup_partes SET sha256 = repeat('0', 64) WHERE id = $1`, [dosPacientes.id]);
const danificada = await ler(`?partes=${copia.id}&parte=${dosPacientes.id}`);
ok('parte mexida no armazenamento é recusada, dizendo qual', danificada.status === 409 && /danificada \(pacientes\)/.test(danificada.dados.error), JSON.stringify(danificada.dados));
const auditadas = (await sql(`SELECT acao FROM audit_log WHERE entidade = 'backup' AND entidade_id = $1 AND profissional_nome = 'Gabriel Dono' ORDER BY id`, [String(copia.id)])).map((l) => l.acao);
ok('criar, baixar e devolver ficam registrados; a prévia, não', auditadas.join() === 'criou,baixou,restaurou,restaurou', auditadas.join());

secao('Cópia de segurança: a rotina do dia');
await sql(`INSERT INTO backups (tipo, criado_em, concluido_em, onde) SELECT 'manual', now() - n * interval '1 day', now(), 'r2' FROM generate_series(1, 12) n`);
await sql(`INSERT INTO backups (tipo, criado_em, concluido_em, onde) VALUES ('automatico', now() - interval '31 days', now(), 'r2'), ('automatico', now() - interval '29 days', now(), 'r2')`);
await sql(`INSERT INTO armazenamento_objetos (caminho, bytes) VALUES ('backups/999999/pacientes-0.json.gz', 1)`);
const doDia = await agendador('/api/backup/processar');
ok('sem o segredo: 401', (await agendador('/api/backup/processar', null)).status === 401);
ok('faz a de hoje, guarda fora e diz os números', doDia.status === 200 && doDia.dados.ok === true && doDia.dados.ja_feita === false && doDia.dados.concluida === true && doDia.dados.fora_do_banco === true && doDia.dados.linhas > 100, JSON.stringify(doDia.dados));
const ficaram = await um(`SELECT count(*) FILTER (WHERE tipo = 'manual')::int AS manuais, count(*) FILTER (WHERE tipo = 'automatico')::int AS automaticas, min(criado_em) FILTER (WHERE tipo = 'automatico') > now() - interval '30 days' AS no_prazo FROM backups`);
ok('ficam 10 manuais, e nenhuma com mais de 30 dias', ficaram.manuais === 10 && ficaram.automaticas === 2 && ficaram.no_prazo === true && doDia.dados.apagadas === 4, JSON.stringify([ficaram, doDia.dados.apagadas]));
ok('arquivo de cópia que não existe mais sai da conta', !(await um(`SELECT 1 FROM armazenamento_objetos WHERE caminho LIKE 'backups/999999/%'`)));
const deNovo = await agendador('/api/backup/processar');
ok('chamar outra vez no mesmo dia não faz outra', deNovo.dados.ja_feita === true && deNovo.dados.ok === true && (await um(`SELECT count(*)::int AS n FROM backups WHERE tipo = 'automatico'`)).n === 2, JSON.stringify(deNovo.dados));
ok('cada passada deixa o batimento para o vigia', (await um(`SELECT ok, resumo FROM rotinas_execucoes WHERE rotina = 'backup' ORDER BY id DESC LIMIT 1`)).resumo.ja_feita === true);

// ---------------------------------------------------------------------------
// Pelo serviço compilado: o que pede o tempo acabando ou um serviço fora do ar.
Object.assign(process.env, env, { DATABASE_CONEXOES: '4' });
const daApi = createRequire(path.join(AQUI, '..', 'ortus', 'api', 'dist', 'api', 'src', 'main.js'));
const { BancoService } = daApi('./banco/banco.service.js');
const { RegistroService } = daApi('./comum/registro.service.js');
const { RotinasService } = daApi('./comum/rotinas.service.js');
const { BackupService } = daApi('./backup/backup.service.js');
const { AlertasService } = daApi('./saude/alertas.service.js');
const { VigiaService } = daApi('./saude/vigia.service.js');
const { PagamentoService } = daApi('./assinaturas/pagamento.service.js');
const banco = new BancoService();
const registro = new RegistroService(banco);
const copias = new BackupService(banco, registro);
const situacao = (id) => um('SELECT concluido_em, erro, onde FROM backups WHERE id = $1', [id]);

secao('Cópia que não coube não é dada como feita');
const semTempo = await copias.tirar('manual', 'sem tempo', Date.now() - 1);
const [aberta, dentro] = [await situacao(semTempo.id), (await um('SELECT count(*)::int AS n FROM backup_partes WHERE backup_id = $1 AND dados IS NOT NULL', [semTempo.id])).n];
ok('o tempo acabou antes de guardar: fica aberta, com tudo ainda no banco', semTempo.concluida === false && semTempo.falhou === false && aberta.concluido_em === null && dentro > 20, JSON.stringify([semTempo, aberta, dentro]));
ok('quem a pediu agora ainda pode estar guardando: a rotina rápida não mexe', (await copias.continuarCopias(Date.now() + 30_000)).terminadas === 0);
await sql(`UPDATE backups SET criado_em = now() - interval '11 minutes' WHERE id = $1`, [semTempo.id]);
const continuada = await copias.continuarCopias(Date.now() + 60_000);
ok('dez minutos depois a rotina rápida termina', continuada.terminadas === 1 && continuada.pendentes === 0 && (await situacao(semTempo.id)).concluido_em !== null, JSON.stringify(continuada));
await copias.excluir(semTempo.id);

const { chamadas, falhou } = await (async () => {
  // O R2 fora do ar: outro processo, com o endereço dele apontando para uma porta fechada.
  const { spawnSync } = await import('node:child_process');
  const codigo = `
    const { createRequire } = require('node:module');
    const api = createRequire(${JSON.stringify(path.join(AQUI, '..', 'ortus', 'api', 'dist', 'api', 'src', 'main.js'))});
    const { BancoService } = api('./banco/banco.service.js');
    const { RegistroService } = api('./comum/registro.service.js');
    const { BackupService } = api('./backup/backup.service.js');
    (async () => {
      const banco = new BancoService();
      const copias = new BackupService(banco, new RegistroService(banco));
      await banco.executar("DELETE FROM backups WHERE tipo = 'automatico'");
      process.stdout.write(JSON.stringify(await copias.copiaDoDia(Date.now() + 60_000)));
      await banco.onApplicationShutdown();
    })();`;
  const r = spawnSync(process.execPath, ['-e', codigo], { encoding: 'utf8', env: { ...process.env, ORTUS_TESTE_URL_R2: 'http://127.0.0.1:9' } });
  return { chamadas: r.stderr, falhou: JSON.parse(r.stdout || 'null') };
})();
const presa = await um(`SELECT id, concluido_em, erro FROM backups WHERE tipo = 'automatico' ORDER BY id DESC LIMIT 1`);
ok('armazenamento fora do ar: a cópia é tirada, não é dada como feita e anota o motivo', falhou?.ok === false && falhou.resumo.falhou === true && falhou.resumo.concluida === false && presa.concluido_em === null && /armazenamento/.test(presa.erro), JSON.stringify([falhou, presa, chamadas.slice(0, 200)]));
ok('a rotina rápida não insiste nela', (await copias.continuarCopias(Date.now() + 30_000)).terminadas === 0);
const depois = await agendador('/api/backup/processar');
ok('com ele de volta, a passada seguinte termina a mesma cópia', depois.status === 200 && depois.dados.concluida === true && depois.dados.ja_feita === false && (await situacao(presa.id)).concluido_em !== null && (await situacao(presa.id)).erro === null, JSON.stringify(depois.dados));

secao('Vigia: a cópia diária do banco inteiro e o banco fora do ar');
const pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'ortus-e2e-copias-'));
process.env.ORTUS_BACKUP_PASTA = pasta;
const vigia = new VigiaService(banco, registro, new RotinasService(banco, registro), new AlertasService(banco, registro), new PagamentoService(banco));
const alertaDaCopia = async () => { const { corpo } = await vigia.rodar(); return corpo.itens.find((i) => i.chave === 'copia_banco') ?? null; };
await sql(`DELETE FROM alertas_operacao WHERE chave = 'copia_banco'`);
await limparEmails();
const semCopia = await alertaDaCopia();
ok('sem nenhuma cópia: alerta e e-mail', /Cópia diária do banco: nenhuma cópia/.test(semCopia?.detalhe) && (await alertasPorEmail()).some((e) => /Cópia diária do banco/.test(e.text)), JSON.stringify(semCopia));
await fs.writeFile(path.join(pasta, 'ortus-2026-12-27.dump'), 'cópia');
await limparEmails();
ok('saiu a de hoje: fecha, e avisa que voltou', (await alertaDaCopia()) === null && (await alertasPorEmail()).some((e) => /Cópia diária do banco/.test(e.text) || /voltou ao normal/.test(e.subject)));
await fs.utimes(path.join(pasta, 'ortus-2026-12-27.dump'), new Date(Date.now() - 31 * 3_600_000), new Date(Date.now() - 31 * 3_600_000));
ok('com 31 horas: atrasada', /31 horas atrás/.test((await alertaDaCopia())?.detalhe));
await fs.writeFile(path.join(pasta, 'ortus-2026-12-28.dump'), '');
ok('a mais nova veio vazia', /vazia/.test((await alertaDaCopia())?.detalhe));
await fs.rm(pasta, { recursive: true, force: true });

const bancoCaido = new BancoService();
await bancoCaido.onApplicationShutdown();
process.env.ALERTA_EMAILS = 'plantao@ortus.test';
const semBanco = new VigiaService(bancoCaido, registro, new RotinasService(bancoCaido, registro), new AlertasService(bancoCaido, registro), new PagamentoService(bancoCaido));
await limparEmails();
const [caiu, continua] = [await semBanco.rodar(), await semBanco.rodar()];
ok('banco fora: 503, e o plantão recebe um e-mail só', caiu.status === 503 && caiu.corpo.itens[0].chave === 'banco' && caiu.corpo.email.enviados === 1 && continua.status === 503 && continua.corpo.email.enviados === 0
  && (await emails()).filter((e) => e.to[0] === 'plantao@ortus.test').length === 1, JSON.stringify([caiu.corpo, continua.corpo.email]));
const saudeSemBanco = await semBanco.saude();
ok('e a saúde pública também responde 503', saudeSemBanco.status === 503 && saudeSemBanco.corpo.banco === 'erro' && saudeSemBanco.corpo.agendador === 'desconhecido' && (await semBanco.viva()) === false, JSON.stringify(saudeSemBanco));

// desfaz o que este teste criou
await banco.onApplicationShutdown();
await sql('DELETE FROM backups');
await sql(`DELETE FROM armazenamento_objetos WHERE caminho LIKE 'backups/%'`);
await sql('DELETE FROM relatos_suporte');
await sql('DELETE FROM alertas_operacao');
await sql('DELETE FROM rotinas_execucoes');
await sql('DELETE FROM falhas_servidor');
fim();
