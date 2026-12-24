// A atualização de um banco que não nasceu aqui, como o de produção.
//
// As tabelas-base foram criadas no painel do Supabase, alguém pode ter criado regra de acesso à mão, e já houve
// passo a passo que mandava repetir migration antiga. Este teste monta bancos assim até a 20261203, com dados,
// atualiza pelo comando de verdade (npm run db:pendentes -- --aplicar) e confere:
//   1. cada tipo de coluna que a conferência (npm run db:conferir) aceita passa nas duas suítes, e o que ela não
//      conhece impede a atualização;
//   2. ela avisa dos acertos que as migrations fazem uma vez só, e eles acontecem;
//   3. regra de acesso de versão antiga sai, e a criada à mão continua sendo apontada;
//   4. npm run db:migrate não repete migration antiga nem aplica fora da ordem.
//
//   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ortus node atualizacao.mjs
//
// Usa um banco à parte (<nome>_atualizacao), que some no fim. Só roda neste computador.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COLUNAS_BASE, conferir } from '../ortus/scripts/conferir-antes.mjs';
import { aplicarMigration, conectar, enderecoLocal, filaDeMigrations, PRIMEIRA_NOVA, refazerBanco } from './montar-postgres.mjs';
import { semear } from './seed.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(AQUI, '..', 'ortus');
const BASE = fs.readFileSync(path.join(AQUI, 'base.sql'), 'utf8');
const ULTIMA_ANTIGA = '20261203';
let alvo;
try {
  const base = enderecoLocal();
  alvo = { ...base, database: `${base.database.slice(0, 36)}_atualizacao` };
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const { user, password, host, port, database } = alvo;
const DATABASE_URL = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host.includes(':') ? `[${host}]` : host}:${port}/${database}`;

let falhas = 0;
let total = 0;
const check = (nome, ok, detalhe = '') => {
  total += 1;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'OK   ' : 'FALHA'} ${nome}${ok ? '' : `\n        → ${(typeof detalhe === 'string' ? detalhe : JSON.stringify(detalhe)).slice(0, 1500)}`}`);
};
/** Um comando do projeto, como a pessoa roda. */
function comando(script, ...args) {
  const r = spawnSync(process.execPath, [path.join('scripts', script), ...args], { cwd: APP, encoding: 'utf8', env: { ...process.env, DATABASE_URL } });
  return { ok: r.status === 0, texto: `${r.stdout}${r.stderr}` };
}
/** O banco como estava antes das novas, com os dados de exemplo. `base` é o texto das tabelas criadas no painel. */
async function bancoAntigo(base = BASE) {
  await refazerBanco(alvo);
  const db = await conectar(alvo);
  await db.query(base);
  for (const arquivo of filaDeMigrations({ ate: ULTIMA_ANTIGA })) {
    const f = await aplicarMigration(db, arquivo);
    if (f) throw new Error(`${f.arquivo}: ${f.erro}`);
  }
  await semear((texto, params = []) => db.query(texto, params), () => 'sem-senha');
  return db;
}

// ---------------------------------------------------------------------
// 1. Os tipos das colunas criadas no painel
// ---------------------------------------------------------------------
/** O base.sql com o enésimo tipo de cada coluna (o primeiro é o que já está lá). */
function comOutrosTipos(n) {
  const trocadas = [];
  const sql = BASE.replace(/CREATE TABLE public\.(\w+) \([\s\S]*?\);/g, (tabela, nome) => Object.entries(COLUNAS_BASE[nome] ?? {}).reduce((texto, [coluna, tipos]) => (tipos[n]
    ? texto.replace(new RegExp(`(?<=[\\s(])${coluna} [a-z]+`), () => { trocadas.push(`${nome}.${coluna}`); return `${coluna} ${tipos[n]}`; })
    : texto), tabela));
  const esperadas = Object.entries(COLUNAS_BASE).flatMap(([t, cs]) => Object.entries(cs).filter(([, tipos]) => tipos[n]).map(([c]) => `${t}.${c}`));
  if (esperadas.some((c) => !trocadas.includes(c))) throw new Error(`O base.sql não tem: ${esperadas.filter((c) => !trocadas.includes(c)).join(', ')}`);
  return { sql, quantas: trocadas.length };
}
const maisTipos = Math.max(...Object.values(COLUNAS_BASE).flatMap((c) => Object.values(c).map((tipos) => tipos.length)));
const reprovadas = (r) => r.texto.split('\n').filter((l) => /FALHA|Error|error/.test(l)).slice(0, 4).join(' | ') || r.texto.slice(-400);
for (let n = 1; n < maisTipos; n += 1) {
  const usados = [...new Set(Object.values(COLUNAS_BASE).flatMap((c) => Object.values(c).map((tipos) => tipos[n]).filter(Boolean)))].join(', ');
  const { sql, quantas } = comOutrosTipos(n);
  const db = await bancoAntigo(sql);
  await db.end();
  const atualizou = comando('migrations-pendentes.mjs', '--aplicar');
  const suites = atualizou.ok ? ['testar-rls.mjs', 'testar-regras-banco.mjs'].map((s) => comando(s)) : [atualizou];
  check(`${quantas} colunas em ${usados}: atualiza e passa nas duas suítes`, suites.every((s) => s.ok), suites.filter((s) => !s.ok).map(reprovadas));
}

// ---------------------------------------------------------------------
// 2 e 3. Um banco com história: tipo desconhecido, dado torto e regra que sobrou
// ---------------------------------------------------------------------
const db = await bancoAntigo();
const linhas = async (sql, params = []) => (await db.query(sql, params)).rows;
const um = async (sql, params = []) => (await linhas(sql, params))[0];
const feitas = async () => (await linhas(`SELECT id FROM public.ortus_schema_migrations WHERE id >= $1`, [PRIMEIRA_NOVA])).length;
const novas = filaDeMigrations({ de: PRIMEIRA_NOVA }).length;

await db.query('ALTER TABLE public.despesas ALTER COLUMN motivo_cancelamento TYPE bytea USING NULL');
const comTipoEstranho = await conferir(db);
const parou = comando('migrations-pendentes.mjs', '--aplicar');
check('tipo de coluna que ninguém testou impede a atualização, e o banco fica como estava', !parou.ok && /PARE .*1 coluna tem um tipo/.test(parou.texto) && /despesas\.motivo_cancelamento: bytea/.test(parou.texto)
  && comTipoEstranho.filter((a) => a.situacao === 'pare').length === 1 && (await feitas()) === 0, parou.texto.slice(0, 900));
await db.query('ALTER TABLE public.despesas ALTER COLUMN motivo_cancelamento TYPE text USING NULL');

const incluir = async (tabela, linha) => (await um(`INSERT INTO public.${tabela} (${Object.keys(linha).join(', ')}) VALUES (${Object.keys(linha).map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(linha))).id;
const rede = await incluir('redes', { nome: 'Norte', plano: 'essencial', valor_mensal_centavos: 9700, cobranca_automatica: true });
const clinica = (nome, uf, fuso) => incluir('clinicas', { nome, rede_id: rede, uf, fuso_horario: fuso });
const [manaus, acre, cuiaba, santos] = [await clinica('Manaus', 'am', 'America/Sao_Paulo'), await clinica('Acre', 'AC', 'America/Sao_Paulo'), await clinica('Cuiabá', 'MT', 'America/Cuiaba'), await clinica('Santos', 'SP', 'America/Sao_Paulo')];
const vazia = await incluir('redes', { nome: 'Mudou-se', plano: 'essencial', valor_mensal_centavos: 9700, cobranca_automatica: true });
await incluir('faturas', { rede_id: vazia, competencia: '2026-11-01', vencimento: '2026-11-10', valor_centavos: 9700, status: 'aberta' });
const fatura = (mes, situacao) => incluir('faturas', { rede_id: rede, competencia: `2026-${mes}-01`, vencimento: `2026-${mes}-10`, valor_centavos: 9700, status: 'paga', pago_em: `2026-${mes}-10`, provedor: 'mercadopago', pagamento_ref: `ref-${mes}`, pagamento_status: situacao });
const [aMao, peloProvedor] = [await fatura('09', 'recusado'), await fatura('10', 'aprovado')];
const deFora = (await um(`SELECT id FROM public.clinicas WHERE rede_id <> $1 ORDER BY id LIMIT 1`, [rede])).id;
const paciente = await incluir('pacientes', { nome: 'Do Norte', clinica_id: manaus });
const semUnidade = await incluir('pacientes', { nome: 'Sem unidade', clinica_id: null });
await incluir('agendamentos', { paciente_id: paciente, clinica_id: null, data_hora: '2026-01-05T12:00:00Z', procedimento: 'Avaliação' });
const consulta = await incluir('agendamentos', { paciente_id: paciente, clinica_id: manaus, data_hora: '2031-01-05T12:00:00Z', procedimento: 'Avaliação' });
await incluir('lembretes_agenda', { agendamento_id: consulta, clinica_id: deFora, canal: 'email' });
await incluir('lembretes_agenda', { agendamento_id: consulta, clinica_id: acre, canal: 'sms' });
await db.query(`CREATE POLICY pac_evo_all ON public.paciente_evolucoes FOR ALL TO authenticated USING (true);
                CREATE POLICY lembretes_agenda_all ON public.lembretes_agenda FOR ALL TO authenticated USING (true);
                CREATE POLICY "Acesso total" ON public.despesas FOR ALL TO authenticated USING (true);`);

const antes = (await conferir(db)).filter((a) => a.situacao !== 'ok');
const diz = (trecho, linha = '') => antes.some((a) => a.situacao === 'revise' && a.titulo.includes(trecho) && a.fazer && a.linhas.join('\n').includes(linha));
const AVISOS = [['2 clínicas passam do horário de Brasília', 'Acre (AC): 2 horas a menos'], ['1 clínica sem nenhuma unidade está na cobrança automática', 'Mudou-se, com 1 fatura em aberto'], ['1 paciente está sem unidade'], ['registro sem unidade', '1 consulta'],
  ['2 regras de acesso são de uma versão antiga', 'paciente_evolucoes: "pac_evo_all" (tudo)'], ['1 regra de acesso foi criada à mão', 'despesas: "Acesso total" (tudo)']];
check('a conferência avisa de cada coisa antes, e nada disso impede', AVISOS.every((a) => diz(...a)) && antes.every((a) => a.situacao === 'revise'), { calados: AVISOS.filter((a) => !diz(...a)), antes: antes.map((a) => [a.situacao, a.titulo, ...a.linhas]) });
check('e nunca mostra nome de paciente', !/Do Norte|Sem unidade/.test(JSON.stringify(antes.map((a) => [a.titulo, a.linhas]))));

// O servidor de produção corta o comando que passa do limite dele, e num banco grande a conversão dos dados demora mais que isso.
const receita = await incluir('despesas', { clinica_id: manaus, descricao: 'Venda', valor: 50, data: '2026-12-01', tipo: 'receita', status: 'concluido' });
await db.query(`CREATE FUNCTION public.devagar() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_sleep(1.5); RETURN NEW; END';
                CREATE TRIGGER devagar BEFORE UPDATE ON public.despesas FOR EACH ROW WHEN (OLD.id = ${receita}) EXECUTE FUNCTION public.devagar();`);
await db.query(`ALTER DATABASE "${database}" SET statement_timeout = '1s'`);
const aplicou = comando('migrations-pendentes.mjs', '--aplicar');
await db.query(`ALTER DATABASE "${database}" RESET statement_timeout`);
await db.query('DROP FUNCTION public.devagar() CASCADE');
check('db:pendentes aplica as novas na ordem, mesmo com servidor que corta comando demorado', aplicou.ok && (await feitas()) === novas
  && (await um('SELECT tipo FROM public.despesas WHERE id = $1', [receita])).tipo === 'entrada', aplicou.texto.slice(-900));
const fusos = Object.fromEntries((await linhas(`SELECT id, fuso_horario AS f FROM public.clinicas WHERE rede_id = $1`, [rede])).map((c) => [c.id, c.f]));
check('clínica de estado em outro fuso passa para o dela; a que já tinha escolhido e a de São Paulo ficam', fusos[manaus] === 'America/Manaus' && fusos[acre] === 'America/Rio_Branco' && fusos[cuiaba] === 'America/Cuiaba' && fusos[santos] === 'America/Sao_Paulo', fusos);
const redes = Object.fromEntries((await linhas(`SELECT id, cobranca_automatica AS c FROM public.redes WHERE id = ANY ($1::uuid[])`, [[rede, vazia]])).map((r) => [r.id, r.c]));
check('clínica sem nenhuma unidade sai da cobrança automática; as outras continuam', redes[vazia] === false && redes[rede] === true, redes);
const refs = Object.fromEntries((await linhas(`SELECT id, pagamento_ref AS r FROM public.faturas WHERE id = ANY ($1::bigint[])`, [[aMao, peloProvedor]])).map((f) => [f.id, f.r]));
check('fatura com baixa feita à mão perde a referência do pagamento que não valeu; a paga pelo provedor guarda a dela', refs[aMao] === null && refs[peloProvedor] === 'ref-10', refs);
const marcas = await linhas(`SELECT canal, clinica_id FROM public.lembretes_agenda WHERE agendamento_id = $1`, [consulta]);
check('marca de lembrete posta por outra clínica sai; a de outra unidade da rede vai para a unidade da consulta', marcas.length === 1 && marcas[0].canal === 'sms' && marcas[0].clinica_id === manaus, marcas);
check('paciente sem unidade continua no banco', (await linhas(`SELECT 1 FROM public.pacientes WHERE id = $1 AND clinica_id IS NULL`, [semUnidade])).length === 1);

const REGRAS = `SELECT schemaname, tablename, policyname, cmd, qual, with_check FROM pg_policies ORDER BY 1, 2, 3`;
const foraDoPadrao = async () => (await linhas(`SELECT policyname AS n FROM pg_policies WHERE schemaname = 'public' AND policyname !~ ('^' || tablename || '_(select|insert|update|delete|admin)$')`)).map((p) => p.n);
const apontadas = async () => (await conferir(db)).filter((a) => /regras? de acesso (é|são|foi|foram)/.test(a.titulo));
check('as regras de versão antiga saíram, e a feita à mão continua sendo apontada', (await foraDoPadrao()).join() === 'Acesso total' && (await apontadas()).length === 1, { fora: await foraDoPadrao(), apontadas: await apontadas() });
await db.query(`DROP POLICY "Acesso total" ON public.despesas`);

// ---------------------------------------------------------------------
// 4. Os comandos num banco em dia
// ---------------------------------------------------------------------
await db.query(`UPDATE public.clinicas SET fuso_horario = 'America/Sao_Paulo' WHERE id = $1`, [manaus]);
const regras = JSON.stringify(await linhas(REGRAS));
const todas = filaDeMigrations();
const antigas = todas.filter((a) => a < PRIMEIRA_NOVA);
const ruins = [];
for (const args of [[], ['nao_existe.sql'], ...['20260514_rls_multi_tenant.sql', '20260729_lembretes_horarios_recebimento.sql', '20260730_ficha_relacional.sql', '20261114_seguranca_total.sql', antigas.at(-1)].flatMap((a) => [[a], ['--de-novo', a]]), [todas.at(-1)]]) {
  const r = comando('apply-migration.mjs', ...args);
  if (r.ok || !/Nada foi mudado|Diga qual|Não existe/.test(r.texto)) ruins.push(`${args.join(' ') || '(sem nome)'}: ${r.texto.slice(0, 200)}`);
}
check('db:migrate não repete migration antiga, com ou sem --de-novo', ruins.length === 0 && JSON.stringify(await linhas(REGRAS)) === regras, ruins);
check('db:pendentes diz que o banco está em dia', /O banco está em dia/.test(comando('migrations-pendentes.mjs').texto));

await db.query(`CREATE POLICY pac_evo_all ON public.paciente_evolucoes FOR ALL TO authenticated USING (true)`);
const sobrou = (await apontadas())[0];
const conserto = comando('apply-migration.mjs', '--de-novo', '20261223_acesso.sql');
const fusoDepois = (await um(`SELECT fuso_horario AS f FROM public.clinicas WHERE id = $1`, [manaus])).f;
check('sobra de regra antiga: a conferência diz o comando, e ele repete as novas na ordem e conserta', /--de-novo 20261223_acesso\.sql/.test(sobrou?.fazer ?? '') && conserto.ok && conserto.texto.includes(`Repete ${novas}, na ordem`) && JSON.stringify(await linhas(REGRAS)) === regras, { sobrou, conserto: conserto.texto.slice(-600) });
check('repetir não refaz o acerto do fuso: vale o que a clínica escolheu depois', fusoDepois === 'America/Sao_Paulo', fusoDepois);

await db.query(`DELETE FROM public.ortus_schema_migrations WHERE id >= '20261225'`);
const fora = comando('apply-migration.mjs', '20261226_agenda_e_indices.sql');
check('nem aplica fora da ordem', !fora.ok && /Antes dela falta: 20261225_dinheiro\.sql/.test(fora.texto), fora.texto.slice(0, 400));

await db.end();
await refazerBanco(alvo, { criar: false });
console.log(`\n${total - falhas}/${total} verificações OK.`);
process.exitCode = falhas ? 1 : 0;
