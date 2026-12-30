// WhatsApp do site — ponta a ponta: quem pode o quê na rota, e o serviço (ortus/services/whatsapp) com o Postgres de
// verdade. As regras do agendador e o serviço inteiro, com o navegador de mentira, estão em ortus/testes/whatsapp.test.mjs.
import { isDeepStrictEqual } from 'node:util';
import { api, entrar, env, fim, ok, secao, sql } from './util.mjs';

process.env.DATABASE_URL = env.DATABASE_URL;
const { criarRepositorioNuvem } = await import('../ortus/services/whatsapp/lib/repositorioNuvem.mjs');
const { criarAgendador } = await import('../ortus/services/whatsapp/lib/agendador.mjs');

const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const rui = await entrar('rui.restrito@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const gabriel = await entrar('gabriel@ortus.test');
const [clinica] = await sql(`SELECT id::text AS id, rede_id FROM clinicas WHERE nome = 'Mais Sorriso'`);

secao('Quem pode o quê');
const estado = (quem, id = clinica.id) => api(quem, `/api/whatsapp?clinicaId=${encodeURIComponent(id)}`);
const mandar = (quem, corpo) => api(quem, '/api/whatsapp', { metodo: 'POST', corpo: { clinicaId: clinica.id, ...corpo } });
// No site o WhatsApp só roda no auxiliar local da clínica; sem auxiliar conectado o estado vem offline.
for (const [caso, quem, podeConectar, podeConversar] of [
  ['o administrador conecta e conversa', ana, true, true],
  ['a recepção, com o módulo da ficha, só conversa', bia, false, true],
  ['quem não tem módulo só vê se está ligado', rui, false, false],
  ['o dono da plataforma pode tudo', gabriel, true, true],
]) {
  const r = await estado(quem);
  ok(caso, r.status === 200 && r.dados.configurado === true && r.dados.modo === 'agente'
    && r.dados.agenteConectado === false && r.dados.status === 'offline'
    && r.dados.podeConectar === podeConectar && r.dados.podeConversar === podeConversar, JSON.stringify(r.dados));
}
const recusa = (r, status, frase) => r.status === status && r.dados?.erro === frase;
const deFora = await estado(dani);
ok('outra clínica não vê nem o estado', recusa(deFora, 403, 'Sem permissão para esta clínica.'), JSON.stringify(deFora));
ok('sem login, 401', (await estado(null)).status === 401 && (await api(null, '/api/whatsapp', { metodo: 'POST', corpo: {} })).status === 401);
for (const torto of ['0' + clinica.id, 'abc', '', '1 OR 1=1']) ok(`id "${torto}" não é uma clínica`, recusa(await estado(ana, torto), 400, 'Clínica inválida.'));
for (const acao of ['conversas', 'mensagens', 'midia', 'resolver']) {
  const r = await api(rui, `/api/whatsapp?clinicaId=${clinica.id}&acao=${acao}`);
  ok(`sem o módulo não lê: ${acao}`, recusa(r, 403, 'Você não tem acesso às conversas do WhatsApp desta clínica.'), JSON.stringify(r));
}
ok('nem envia', recusa(await mandar(rui, { acao: 'enviar', telefone: '11999990000', texto: 'x' }), 403, 'Você não tem acesso às conversas do WhatsApp desta clínica.'));
for (const acao of ['iniciar', 'desconectar']) ok(`a recepção não pode ${acao}`, recusa(await mandar(bia, { acao }), 403, 'Só o administrador da clínica conecta ou desconecta o WhatsApp.'));
ok('ação que não existe', recusa(await mandar(ana, { acao: 'apagar' }), 400, 'Ação inválida.'));
const iniciar = await mandar(ana, { acao: 'iniciar' });
ok('sem auxiliar local, iniciar responde a frase fixa', recusa(iniciar, 503, 'O auxiliar do WhatsApp não está conectado neste computador.'), JSON.stringify(iniciar));
const codigoAgente = await mandar(ana, { acao: 'codigo_agente' });
ok('o administrador gera o código do auxiliar', codigoAgente.status === 200 && /^\d{6}$/.test(String(codigoAgente.dados?.codigo || '')), JSON.stringify(codigoAgente));
ok('a recepção não gera o código do auxiliar', recusa(await mandar(bia, { acao: 'codigo_agente' }), 403, 'Só o administrador da clínica conecta ou desconecta o WhatsApp.'));
ok('código inválido não pareia', recusa(await api(null, '/api/agente/whatsapp/parear', { metodo: 'POST', corpo: { codigo: '000000' } }), 400, 'Código do auxiliar inválido ou vencido. Abra o WhatsApp de novo para gerar outro.'));
const pareado = await api(null, '/api/agente/whatsapp/parear', { metodo: 'POST', corpo: { codigo: codigoAgente.dados.codigo } });
ok('o auxiliar pareia e recebe o token', pareado.status === 200 && typeof pareado.dados?.token === 'string' && String(pareado.dados?.clinicaId) === String(clinica.id), JSON.stringify(pareado));
const semToken = await api(null, '/api/agente/whatsapp/comandos');
ok('auxiliar sem token é recusado', semToken.status === 401, JSON.stringify(semToken));
const rpcClinica = await api(null, '/api/agente/whatsapp/repositorio', {
  metodo: 'POST',
  corpo: { metodo: 'clinica', args: [] },
  cabecalhos: { 'x-ortus-agente-token': pareado.dados.token },
});
ok('o auxiliar lê o cadastro da própria clínica pelo Ortus', rpcClinica.status === 200 && rpcClinica.dados?.ok === true
  && rpcClinica.dados?.dados?.nome === 'Mais Sorriso', JSON.stringify(rpcClinica.dados));

secao('O banco do serviço');
const banco = criarRepositorioNuvem();
const HORA = 3_600_000;
const daqui = (ms) => new Date(Date.now() + ms).toISOString();
const paciente = async (nome, telefone, nascimento = null) => (await sql(`INSERT INTO pacientes (nome, telefone, data_nascimento, clinica_id) VALUES ($1, $2, $3, $4) RETURNING id`, [`E2E Zap ${nome}`, telefone, nascimento, clinica.id]))[0].id;
const consulta = async (pac, emMs, { status = 'agendado', criadaMs = -48 * HORA } = {}) => {
  const [{ id }] = await sql(`INSERT INTO agendamentos (paciente_id, clinica_id, data_hora, procedimento, status, valor, valor_final) VALUES ($1, $2, $3, 'E2E Zap', $4, 0, 0) RETURNING id::int AS id`, [pac, clinica.id, daqui(emMs), status]);
  await sql(`UPDATE agendamentos SET created_at = $2 WHERE id = $1`, [id, daqui(criadaMs)]);
  return id;
};
const envio = (id) => sql(`SELECT chave, tipo, status, erro, nome, telefone, texto, paciente_id, created_at FROM whatsapp_envios WHERE id = $1`, [id]).then((l) => l[0]);
const limpar = async () => {
  await sql(`DELETE FROM whatsapp_envios WHERE clinica_id = $1`, [clinica.id]);
  await sql(`DELETE FROM whatsapp_agendadas WHERE clinica_id = $1`, [clinica.id]);
  await sql(`DELETE FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'whatsapp_automacoes'`, [clinica.id]);
  await sql(`DELETE FROM pacientes WHERE nome LIKE 'E2E Zap%'`);
};
await limpar();

try {
  await banco.verificar();
  ok('responde, com o papel do servidor', banco.configurado && banco.agendadorAtivo);
  ok('clínica que existe e que não existe', await banco.clinicaExiste(clinica.id) === true && await banco.clinicaExiste('999999') === false);
  const dados = await banco.clinica(clinica.id);
  ok('nome, telefone e fuso da clínica', isDeepStrictEqual(dados, { nome: 'Mais Sorriso', telefone: '(11) 4000-0000', fuso_horario: dados.fuso_horario }) && dados.fuso_horario.includes('/'), JSON.stringify(dados));
  ok('sem automáticas salvas, null', await banco.configAutomacoes(clinica.id) === null);
  const aceitas = [await banco.aceitaEscrita(clinica.id)];
  await sql(`UPDATE redes SET ativa = false WHERE id = $1`, [clinica.rede_id]);
  aceitas.push(await banco.aceitaEscrita(clinica.id));
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [clinica.rede_id]);
  ok('sabe quando a assinatura está suspensa', isDeepStrictEqual(aceitas, [true, false]), JSON.stringify(aceitas));

  const [rosa, semFone, leo] = [await paciente('Rosa Lima', '(11) 98888-1001', '1990-02-28'), await paciente('Sem Telefone', null, '1991-02-28'), await paciente('Leo Dias', '(11) 98888-1002', '1992-02-29')];
  const reserva = { tipo: 'lembrete', paciente_id: rosa, nome: 'E2E Zap Rosa Lima', telefone: '(11) 98888-1001', texto: "Oi, Rosa! {} ' \" \\" };
  const disputa = await Promise.all([1, 2, 3, 4].map(() => banco.reservarEnvio(clinica.id, 'lembrete:1:x', reserva)));
  const [minha] = disputa.filter(Boolean);
  ok('quatro reservas ao mesmo tempo: uma só', disputa.filter(Boolean).length === 1 && typeof minha.id === 'number', JSON.stringify(disputa));
  const gravado = await envio(minha.id);
  ok('com tudo o que o histórico mostra', isDeepStrictEqual({ ...gravado, created_at: null }, { ...reserva, chave: 'lembrete:1:x', status: 'enviando', erro: null, created_at: null }), JSON.stringify(gravado));
  await banco.concluirEnvio(minha.id, 'x'.repeat(600));
  ok('a que falhou guarda o motivo, cortado', (await envio(minha.id)).status === 'falha' && (await envio(minha.id)).erro.length === 500);
  await banco.concluirEnvio(minha.id, null);
  ok('a que saiu fica sem erro', (await envio(minha.id)).status === 'enviada' && (await envio(minha.id)).erro === null);

  const [as9, as10] = [await consulta(rosa, 9 * HORA), await consulta(leo, 10 * HORA)];
  for (const [chave, tipo] of [[`confirmacao:${as9}:202701011200`, 'confirmacao'], [`confirmacao:${as9}`, 'confirmacao'], [`lembrete:${as9}:202701011200#2`, 'lembrete'], [`pos_consulta:${as9}`, 'pos_consulta'], [`lembrete:${as9}9:202701011200`, 'lembrete'], [`mudanca:${as10}:202701011300:2`, 'mudanca']]) {
    await banco.reservarEnvio(clinica.id, chave, { tipo, texto: chave });
  }
  const letra = { [as9]: 'A', [as10]: 'B' };
  const chaves = (linhas) => linhas.map((l) => l.chave.replace(/:(\d+)/, (_tudo, id) => `:${letra[id]}`)).sort();
  const desta = await banco.enviosDasConsultas(clinica.id, [{ id: as9, created_at: daqui(-48 * HORA) }]);
  ok('as mensagens que dizem o horário de uma consulta, e só dela', isDeepStrictEqual(chaves(desta), ['confirmacao:A', 'confirmacao:A:202701011200', 'lembrete:A:202701011200#2']), JSON.stringify(chaves(desta)));
  ok('de nenhuma consulta, nada', (await banco.enviosDasConsultas(clinica.id, [])).length === 0);
  const doTipo = await banco.enviosDoTipo(clinica.id, ['mudanca', 'pos_consulta'], daqui(-HORA));
  ok('por tipo, com a data em texto', isDeepStrictEqual(chaves(doTipo), ['mudanca:B:202701011300:2', 'pos_consulta:A']) && doTipo.every((l) => /^\d{4}-\d\d-\d\dT.*\+00:00$/.test(l.created_at)), JSON.stringify(doTipo));
  ok('um tipo só também serve', (await banco.enviosDoTipo(clinica.id, 'mudanca', daqui(-HORA))).length === 1 && (await banco.enviosDoTipo(clinica.id, 'mudanca', daqui(HORA))).length === 0);
  ok('conta os de hoje', await banco.contarEnvios(clinica.id, 'lembrete', daqui(-HORA)) === 3 && await banco.contarEnvios(clinica.id, 'retorno', daqui(-HORA)) === 0);
  const sozinho = await banco.outroComputador(clinica.id);
  await sql(`INSERT INTO whatsapp_envios (id, clinica_id, chave, tipo, status) VALUES (-77, $1, 'x:computador', 'lembrete', 'enviada')`, [clinica.id]);
  ok('percebe que um aplicativo também manda', sozinho === false && await banco.outroComputador(clinica.id) === true);

  const doLembrete = await banco.agendamentosParaLembrete(clinica.id, daqui(8 * HORA), daqui(9.5 * HORA));
  const [a9] = doLembrete.filter((a) => a.id === as9);
  ok('consulta no formato do contrato, com o paciente', isDeepStrictEqual(a9?.paciente, { id: rosa, nome: 'E2E Zap Rosa Lima', telefone: '(11) 98888-1001' }) && a9.paciente_id === rosa && typeof a9.data_hora === 'string' && !('paciente_nome' in a9), JSON.stringify(a9));
  ok('dentro do intervalo, e só', !doLembrete.some((a) => a.id === as10) && (await banco.agendamentosParaLembrete(clinica.id, daqui(8 * HORA), daqui(11 * HORA))).some((a) => a.id === as10));
  const nova = await consulta(rosa, 30 * HORA, { criadaMs: -HORA });
  const confirmar = (await banco.agendamentosParaConfirmacao(clinica.id, daqui(-2 * HORA), daqui(0))).map((a) => a.id);
  ok('para confirmar: a marcada agora há pouco', confirmar.includes(nova) && !confirmar.includes(as9), confirmar.join());
  const mudadas = await banco.agendamentosMudados(clinica.id, daqui(-HORA), daqui(0));
  ok('as que mudaram vêm só com o número do paciente', mudadas.some((a) => a.id === as9 && a.paciente_id === rosa && !('paciente' in a)), JSON.stringify(mudadas[0]));
  const feita = await consulta(rosa, -5 * HORA, { status: 'concluido' });
  ok('pós-consulta: a que foi atendida', (await banco.agendamentosParaPosConsulta(clinica.id, daqui(-6 * HORA), daqui(-4 * HORA))).some((a) => a.id === feita && a.paciente.id === rosa));
  const retorno = await banco.agendamentosParaRetorno(clinica.id, daqui(-6 * HORA));
  ok('retorno: marcadas e atendidas', retorno.some((a) => a.id === feita && a.status === 'concluido') && retorno.some((a) => a.id === nova && a.status === 'agendado'));
  const agora9 = await banco.agendamentoAgora(clinica.id, as9);
  ok('a consulta neste instante', agora9.status === 'agendado' && agora9.paciente_id === rosa && Date.parse(agora9.data_hora) === Date.parse(a9.data_hora) && agora9.updated_at === a9.updated_at, JSON.stringify([agora9, a9]));
  ok('de outra clínica, nada', await banco.agendamentoAgora('999999', as9) === null);

  await banco.marcarLembrete(clinica.id, as9);
  await banco.marcarLembrete(clinica.id, as9);
  await sql(`INSERT INTO lembretes_agenda (agendamento_id, clinica_id, canal) VALUES ($1, $2, 'email')`, [as10, clinica.id]);
  const marcas = await sql(`SELECT agendamento_id::int AS id, canal FROM lembretes_agenda WHERE agendamento_id = ANY ($1::bigint[]) ORDER BY 1`, [[as9, as10]]);
  ok('uma marca por consulta e canal', isDeepStrictEqual(marcas, [{ id: as9, canal: 'whatsapp' }, { id: as10, canal: 'email' }]), JSON.stringify(marcas));
  await banco.reservarEnvio(clinica.id, `lembrete:${nova}`, { tipo: 'lembrete' });
  const lembradas = await banco.lembretesEnviados(clinica.id, [{ id: as9, data_hora: daqui(9 * HORA) }, { id: as10, data_hora: daqui(10 * HORA) }, { id: nova, data_hora: daqui(30 * HORA) }], 48);
  ok('já lembradas: pela Agenda ou pela chave antiga, e o e-mail não conta', isDeepStrictEqual([...lembradas.keys()].sort(), [String(as9), String(nova)].sort()) && [...lembradas.values()].every((ms) => Math.abs(ms - Date.now()) < 60_000), JSON.stringify([...lembradas]));

  const nascidos = await banco.aniversariantes(clinica.id, ['02-28', '02-29']);
  ok('aniversariantes do dia, com telefone', isDeepStrictEqual(nascidos.filter((p) => p.nome.startsWith('E2E')).map((p) => p.data_nascimento).sort(), ['1990-02-28', '1992-02-29']), JSON.stringify(nascidos));
  const porId = await banco.pacientesPorIds(clinica.id, [rosa, rosa, semFone, null]);
  ok('cadastro de agora: sem repetir, e só quem tem telefone', isDeepStrictEqual(porId, [{ id: rosa, nome: 'E2E Zap Rosa Lima', telefone: '(11) 98888-1001' }]) && (await banco.pacientesPorIds(clinica.id, [])).length === 0, JSON.stringify(porId));

  const agendar = async (texto, emMs, status = 'pendente') => (await sql(`INSERT INTO whatsapp_agendadas (clinica_id, nome, telefone, texto, enviar_em, status) VALUES ($1, 'E2E Zap Rosa Lima', '5511988881001', $2, $3, $4) RETURNING id::int AS id`, [clinica.id, texto, daqui(emMs), status]))[0].id;
  const [segunda, primeira] = [await agendar('segunda', -HORA), await agendar('primeira', -2 * HORA)];
  await agendar('mais tarde', HORA);
  await agendar('cancelada', -HORA, 'cancelada');
  ok('agendadas da hora, na ordem', isDeepStrictEqual((await banco.agendadasPendentes(clinica.id, daqui(0))).map((a) => a.texto), ['primeira', 'segunda']));
  const pegaram = await Promise.all([1, 2, 3].map(() => banco.reservarAgendada(clinica.id, primeira)));
  ok('três ao mesmo tempo: um pega', pegaram.filter(Boolean).length === 1 && await banco.reservarAgendada('999999', segunda) === false, JSON.stringify(pegaram));
  await banco.concluirAgendada(primeira, { status: 'enviada', erro: null });
  await banco.concluirAgendada(segunda, { status: 'pendente', erro: 'Tentativa 1 de 3: x' });
  const fim1 = await sql(`SELECT status, erro, enviada_em IS NOT NULL AS saiu FROM whatsapp_agendadas WHERE id = ANY ($1::bigint[]) ORDER BY id`, [[primeira, segunda]]);
  ok('a hora de envio só entra na que saiu', isDeepStrictEqual(fim1, [{ status: 'pendente', erro: 'Tentativa 1 de 3: x', saiu: false }, { status: 'enviada', erro: null, saiu: true }]), JSON.stringify(fim1));

  // O gatilho do banco carimba a hora de cada mudança: para envelhecer a linha é preciso passar por cima dele.
  await sql(`UPDATE whatsapp_agendadas SET status = 'enviando' WHERE id = $1`, [segunda]);
  await banco.soltarPresas(clinica.id, daqui(-HORA));
  const recente = (await sql(`SELECT status FROM whatsapp_agendadas WHERE id = $1`, [segunda]))[0].status;
  await banco.soltarPresas(clinica.id, daqui(HORA));
  const presas = await sql(`SELECT status, erro FROM whatsapp_agendadas WHERE id = $1 UNION ALL SELECT status, erro FROM whatsapp_envios WHERE chave = $2`, [segunda, `confirmacao:${as9}`]);
  ok('"enviando" há muito tempo vira falha; o de agora continua', recente === 'enviando' && presas.length === 2 && presas.every((p) => p.status === 'falha' && /^O envio foi interrompido/.test(p.erro)), JSON.stringify([recente, presas]));

  secao('O agendador, em dois servidores no mesmo banco');
  await limpar();
  const texto = 'Oi {{paciente_nome}}, dia {{data_consulta}} às {{hora_consulta}}';
  await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'whatsapp_automacoes', $2::jsonb)`, [clinica.id, JSON.stringify({ janela: { inicio: '00:00', fim: '00:00' }, lembrete: { ativo: true, horasAntes: 2, texto } })]);
  for (let i = 0; i < 4; i += 1) await consulta(await paciente(`Agenda${i}`, `(11) 97777-000${i}`), HORA + i * 60_000);
  const enviados = [];
  const registros = [];
  const servidor = () => {
    const agendador = criarAgendador({
      repositorio: criarRepositorioNuvem(), pausa: async () => {}, registrar: (_id, etapa, err) => registros.push(`${etapa}: ${err.message}`),
      enviar: async (_c, telefone, mensagem) => { enviados.push([telefone, mensagem]); },
    });
    const memoria = {};
    return () => agendador.processarClinica(clinica.id, { ligado: () => true, memoria });
  };
  const [um, dois] = [servidor(), servidor()];
  for (let volta = 0; volta < 2; volta += 1) await Promise.all([um(), dois()]);
  const daBateria = enviados.filter(([telefone]) => /97777-000\d$/.test(telefone));
  ok('cada paciente é lembrado uma vez, com o próprio nome', daBateria.length === 4 && new Set(daBateria.map(([t]) => t)).size === 4 && daBateria.every(([, m]) => /^Oi E2E, dia \d\d\/\d\d às \d\d:\d\d$/.test(m)), JSON.stringify(enviados));
  const historico = await sql(`SELECT status, texto FROM whatsapp_envios WHERE clinica_id = $1 AND telefone LIKE '%97777%'`, [clinica.id]);
  ok('o histórico diz que saíram, e a Agenda fica marcada', historico.length === 4 && historico.every((e) => e.status === 'enviada')
    && (await sql(`SELECT count(*)::int AS n FROM lembretes_agenda l JOIN agendamentos a ON a.id = l.agendamento_id JOIN pacientes p ON p.id = a.paciente_id WHERE p.nome LIKE 'E2E Zap Agenda%' AND l.canal = 'whatsapp'`))[0].n === 4, JSON.stringify(historico));
  ok('nenhuma etapa deu erro', registros.length === 0, registros.join(' | '));
} finally {
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [clinica.rede_id]);
  await limpar();
}
fim();
