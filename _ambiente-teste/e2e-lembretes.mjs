// Lembretes de consulta com o banco de verdade: passadas ao mesmo tempo, consulta que muda no instante da reserva, o dia
// de amanhã no fuso de cada clínica e quem fica de fora. As garantias contra a Resend estão em ortus/testes/lembretes.test.mjs,
// e o envio do dia a dia em e2e-email.mjs.
import { SEGREDO_CRON, api, emails, entrar, fim, limparEmails, ok, resendFalha, secao, sql } from './util.mjs';

const MARCA = 'e2e-lembretes';
const chamar = (busca, segredo = SEGREDO_CRON) => api(null, `/api/lembretes/processar${busca}`, { cabecalhos: segredo ? { authorization: `Bearer ${segredo}` } : {} });
const receberam = async () => (await emails()).filter((e) => /@lembretes\.test$/.test(e.to?.[0] || '')).map((e) => e.to[0].split('@')[0]).sort();
const iguais = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function clinica(nome, { fuso = 'America/Sao_Paulo', rede = null } = {}) {
  const [c] = await sql(`INSERT INTO clinicas (nome, fuso_horario, rede_id) VALUES ($1, $2, $3) RETURNING id`, [`${MARCA} ${nome}`, fuso, rede]);
  // O gatilho da clínica pode ter posto o fuso do estado.
  await sql(`UPDATE clinicas SET fuso_horario = $2 WHERE id = $1`, [c.id, fuso]);
  return Number(c.id);
}
async function paciente(nome, clinicaId) {
  return (await sql(`INSERT INTO pacientes (nome, email, clinica_id) VALUES ($1, $2, $3) RETURNING id`, [`${nome} da Silva`, `${nome}@lembretes.test`, clinicaId]))[0].id;
}
/** Marca para daqui a `dias`, às `hora`, no relógio daquele fuso. */
async function marcar(clinicaId, pacienteId, hora, { fuso = 'America/Sao_Paulo', dias = 1, dados = {} } = {}) {
  const campos = { paciente_id: pacienteId, clinica_id: clinicaId, procedimento: 'Limpeza', status: 'agendado', ...dados };
  const nomes = Object.keys(campos);
  const [a] = await sql(
    `INSERT INTO agendamentos (${nomes.join(', ')}, data_hora) VALUES (${nomes.map((_, i) => `$${i + 4}`).join(', ')},
       ((now() AT TIME ZONE $1)::date + $2::int + $3::time) AT TIME ZONE $1) RETURNING id`, [fuso, dias, hora, ...Object.values(campos)],
  );
  return Number(a.id);
}
const semMarcas = () => sql(`DELETE FROM lembretes_agenda WHERE clinica_id IN (SELECT id FROM clinicas WHERE nome LIKE $1)`, [`${MARCA}%`]);
async function limpar() {
  const nossas = `(SELECT id FROM clinicas WHERE nome LIKE '${MARCA}%')`;
  await sql(`DELETE FROM agendamentos WHERE clinica_id IN ${nossas}`);
  await sql(`DELETE FROM pacientes WHERE clinica_id IN ${nossas}`);
  await sql(`DELETE FROM clinicas WHERE nome LIKE '${MARCA}%'`);
}

await limpar();
await resendFalha(false);
try {
  secao('Quem chama');
  ok('sem o segredo do agendador, nada', (await chamar('?enviar=true', null)).status === 401 && (await chamar('?enviar=true', 'errado')).status === 401);
  ok('filtro escrito errado é recusado, em vez de valer para todas', (await chamar('?enviar=true&clinica_id=abc')).status === 400 && (await chamar('?enviar=true&agendamento_id=1;2')).status === 400);
  const ana = await entrar('ana.admin@maissorriso.test');
  ok('a tela sabe por quais canais o servidor manda', iguais((await api(ana, '/api/lembretes/canais')).dados, { email: true, sms: false }) && (await api(null, '/api/lembretes/canais')).status === 401);

  secao('Só contar');
  const cl = await clinica('A');
  const consultas = [];
  for (const [i, nome] of ['ana', 'bia', 'caio'].entries()) consultas.push(await marcar(cl, await paciente(nome, cl), `${9 + i}:00`));
  await limparEmails();
  const batimentos = async () => Number((await sql(`SELECT count(*)::int AS n FROM rotinas_execucoes WHERE rotina = 'lembretes'`))[0].n);
  const antes = await batimentos();
  const conta = await chamar(`?clinica_id=${cl}`);
  ok('diz quantos sairiam, sem mandar nem reservar', conta.dados?.modo === 'simulacao' && conta.dados.pendentes === 3 && (await receberam()).length === 0
    && (await sql(`SELECT 1 FROM lembretes_agenda WHERE clinica_id = $1`, [cl])).length === 0, JSON.stringify(conta.dados));
  ok('a resposta não leva nome nem e-mail de paciente', !/silva|@lembretes/i.test(JSON.stringify(conta.dados)));
  const uma = await chamar(`?enviar=true&agendamento_id=${consultas[1]}`);
  ok('com o filtro de uma consulta, sai só o dela', uma.dados?.enviados_email === 1 && iguais(await receberam(), ['bia']), JSON.stringify(uma.dados));
  ok('contagem e chamada limitada não valem como a passada do dia', await batimentos() === antes);

  secao('Passadas ao mesmo tempo');
  await semMarcas();
  await limparEmails();
  const varios = [];
  for (let i = 0; i < 12; i += 1) varios.push(await marcar(cl, await paciente(`p${String(i).padStart(2, '0')}`, cl), `14:${String(i * 5).padStart(2, '0')}`));
  const juntas = await Promise.all([1, 2, 3, 4].map(() => chamar(`?enviar=true&clinica_id=${cl}`)));
  const todos = await receberam();
  ok('quatro de uma vez: cada paciente recebe um e-mail', todos.length === 15 && new Set(todos).size === 15, JSON.stringify(todos));
  ok('e cada envio é contado uma vez só', juntas.reduce((n, r) => n + r.dados.enviados_email, 0) === 15 && juntas.every((r) => r.dados.erros === 0), JSON.stringify(juntas.map((r) => [r.dados.enviados_email, r.dados.ja_enviados, r.dados.erros])));
  ok('nenhuma reserva sobra', (await sql(`SELECT 1 FROM lembretes_agenda WHERE clinica_id = $1 AND enviado_em > now()`, [cl])).length === 0);

  secao('A consulta muda no instante da reserva');
  /** Muda a consulta e segura a gravação aberta por um segundo e meio: a passada lê a agenda antiga e reserva no meio disso. */
  const noMeioDisso = async (mudanca, id) => {
    await semMarcas();
    await limparEmails();
    const gravando = sql(`DO $$ BEGIN UPDATE agendamentos SET ${mudanca} WHERE id = ${id}; PERFORM pg_sleep(1.5); END $$`);
    await new Promise((seguir) => setTimeout(seguir, 400));
    const passada = await chamar(`?enviar=true&clinica_id=${cl}`);
    await gravando;
    return passada.dados;
  };
  const estadoDe = (dados, id) => dados.lembretes.find((l) => l.agendamento_id === id)?.email;
  const novo = await paciente('novo', cl);
  const trocou = await noMeioDisso(`paciente_id = '${novo}'`, consultas[0]);
  ok('passou a outro paciente: quem desistiu não recebe', estadoDe(trocou, consultas[0]) === 'mudou' && !(await receberam()).includes('ana') && (await receberam()).length === 14, JSON.stringify([estadoDe(trocou, consultas[0]), await receberam()]));
  await chamar(`?enviar=true&clinica_id=${cl}`);
  ok('e a passada seguinte avisa quem ficou com o horário', (await receberam()).filter((n) => n === 'novo').length === 1 && (await receberam()).length === 15, JSON.stringify(await receberam()));
  const remarcou = await noMeioDisso(`data_hora = data_hora + interval '20 minutes'`, consultas[1]);
  ok('foi remarcada: a hora antiga não sai', estadoDe(remarcou, consultas[1]) === 'mudou' && !(await receberam()).includes('bia'), JSON.stringify(await receberam()));
  await chamar(`?enviar=true&clinica_id=${cl}`);
  const daBia = (await emails()).filter((e) => e.to?.[0] === 'bia@lembretes.test');
  ok('e sai a nova, uma vez', daBia.length === 1 && /10:20/.test(daBia[0].text), JSON.stringify(daBia.map((e) => e.text)));
  const desmarcou = await noMeioDisso(`status = 'cancelado'`, consultas[2]);
  ok('foi desmarcada: não sai', estadoDe(desmarcou, consultas[2]) === 'mudou' && !(await receberam()).includes('caio'), JSON.stringify(await receberam()));

  secao('O dia de amanhã de cada clínica');
  const manaus = await clinica('Manaus', { fuso: 'America/Manaus' });
  await marcar(manaus, await paciente('manaus', manaus), '23:30', { fuso: 'America/Manaus' });
  await marcar(manaus, await paciente('hoje', manaus), '23:30', { fuso: 'America/Manaus', dias: 0 });
  await marcar(manaus, await paciente('depois', manaus), '00:10', { fuso: 'America/Manaus', dias: 2 });
  await limparEmails();
  const emManaus = await chamar(`?enviar=true&clinica_id=${manaus}`);
  const [doManaus] = (await emails()).filter((e) => e.to?.[0] === 'manaus@lembretes.test');
  ok('vai pelo relógio da clínica, do primeiro ao último minuto do dia', emManaus.dados?.agendamentos_amanha === 1 && iguais(await receberam(), ['manaus']) && /23:30/.test(doManaus?.text || ''), JSON.stringify([emManaus.dados, await receberam()]));
  const torto = await clinica('fuso torto', { fuso: 'Isto/NaoExiste' });
  await marcar(torto, await paciente('torto', torto), '10:00');
  ok('fuso escrito errado vale o de Brasília, e não derruba a passada', (await chamar(`?enviar=true&clinica_id=${torto}`)).dados?.enviados_email === 1);

  secao('Quem fica de fora');
  const outras = await clinica('B');
  await marcar(outras, await paciente('avulso', outras), '11:00', { dados: { tipo_registro: 'debito_manual' } });
  await marcar(outras, await paciente('concluida', outras), '11:00', { dados: { status: 'concluido' } });
  await sql(`UPDATE pacientes SET email = 'isto não é e-mail' WHERE id = $1`, [await paciente('sememail', outras).then(async (id) => { await marcar(outras, id, '12:00'); return id; })]);
  await limparEmails();
  const fora = await chamar(`?enviar=true&clinica_id=${outras}`);
  ok('lançamento avulso e consulta concluída não contam; sem e-mail que preste não sai, e a passada termina bem', fora.dados?.ok === true && fora.dados.agendamentos_amanha === 1 && fora.dados.sem_destino === 1 && (await receberam()).length === 0, JSON.stringify(fora.dados));
  const alheio = await marcar(outras, await paciente('trocado', outras), '13:00');
  // Gravado antes de o banco conferir: a trava é desligada só para montar o caso.
  await sql(`ALTER TABLE agendamentos DISABLE TRIGGER USER`);
  await sql(`UPDATE agendamentos SET paciente_id = $2 WHERE id = $1`, [alheio, await paciente('deoutrarede', cl)]);
  await sql(`ALTER TABLE agendamentos ENABLE TRIGGER USER`);
  const deOutra = await chamar(`?enviar=true&clinica_id=${outras}`);
  ok('paciente de outra rede não recebe o texto desta clínica', deOutra.dados?.agendamentos_amanha === 1 && (await receberam()).length === 0, JSON.stringify([deOutra.dados, await receberam()]));
  const [rede] = await sql(`INSERT INTO redes (nome) VALUES ('${MARCA}') RETURNING id`);
  await sql(`UPDATE clinicas SET rede_id = $1 WHERE id = ANY ($2)`, [rede.id, [cl, outras]]);
  ok('da mesma rede, recebe', (await chamar(`?enviar=true&clinica_id=${outras}`)).dados?.enviados_email === 1 && iguais(await receberam(), ['deoutrarede']), JSON.stringify(await receberam()));
  await sql(`UPDATE redes SET ativa = false WHERE id = $1`, [rede.id]);
  await semMarcas();
  await limparEmails();
  const suspensa = await chamar(`?enviar=true&clinica_id=${outras}`);
  ok('clínica em modo de consulta não manda', suspensa.dados?.clinicas_em_modo_consulta === 1 && suspensa.dados.agendamentos_amanha === 0 && (await receberam()).length === 0, JSON.stringify(suspensa.dados));
} finally {
  await sql(`ALTER TABLE agendamentos ENABLE TRIGGER USER`);
  await limpar();
  await sql(`DELETE FROM redes WHERE nome = '${MARCA}'`);
}
fim();
