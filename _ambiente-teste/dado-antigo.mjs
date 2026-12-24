// Banco de clínica que já trabalhava recebendo as migrations novas.
//
// Monta o banco só até a 20261203, enche com o que um banco de verdade tem depois de meses de uso e de
// versões (situação vazia ou desconhecida, valor nulo, vínculo repetido, taxa que só existe no JSON, ficha
// em formato antigo, comissão repetida…), tira um retrato, aplica as novas e confere:
//   1. a conferência de antes (npm run db:conferir) aponta o que está torto e não muda nada;
//   2. nenhuma falha ao aplicar;
//   3. nada sumiu nem mudou, fora o que cada migration diz que acerta;
//   4. aplicar de novo não muda uma linha, nem função, policy ou gatilho;
//   5. no dia seguinte, quem trabalha consegue usar cada uma dessas linhas antigas, ou lê uma frase clara.
//
//   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ortus node dado-antigo.mjs
//
// Usa um banco à parte (<nome>_antigo), que some no fim. `--manter` deixa o banco para olhar.
import crypto from 'node:crypto';
import { conferir } from '../ortus/scripts/conferir-antes.mjs';
import { aplicarMigration, enderecoLocal, filaDeMigrations, montar, PRIMEIRA_NOVA, refazerBanco } from './montar-postgres.mjs';

const ULTIMA_ANTIGA = '20261203';
let alvo;
try {
  const base = enderecoLocal();
  alvo = { ...base, database: `${base.database.slice(0, 40)}_antigo` };
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const resultados = [];
const check = (nome, ok, detalhe = '') => resultados.push({ nome, ok: Boolean(ok), detalhe: typeof detalhe === 'string' ? detalhe : JSON.stringify(detalhe) });

const { db, falhas: falhasAntigas } = await montar({ alvo, ate: ULTIMA_ANTIGA, comDados: false, vezes: 1 });
if (falhasAntigas.length) console.log('falhas nas antigas:', falhasAntigas);
const linhas = async (sql, params = []) => (await db.query(sql, params)).rows;
const um = async (sql, params = []) => (await linhas(sql, params))[0];
const num = (v) => (v == null ? null : Number(v));

// ---------------------------------------------------------------------
// 1. A bagunça
// ---------------------------------------------------------------------
const REDE = { a: 'aaaaaaaa-0000-4000-8000-000000000001', b: 'bbbbbbbb-0000-4000-8000-000000000002' };
const usuario = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const paciente = (n) => `11111111-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const uuid = (grupo, n) => `${String(grupo).repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [MATRIZ, FILIAL, OUTRA, SOLTA] = [1, 2, 3, 4];
const [DONO, ANA, BIA, CAIO, SAIU, REPETIDA, VISITA, SEM_LOGIN, SEM_NIVEL] = [1, 2, 3, 4, 5, 6, 7, 8, 9];

async function bagunca() {
  await db.query(`INSERT INTO public.redes (id, nome) VALUES ($1, 'Mais Sorriso'), ($2, 'Bem Estar')`, [REDE.a, REDE.b]);
  // A rede B nunca marcou a matriz; a clínica 4 é de antes de existir rede.
  await db.query(`INSERT INTO public.clinicas (id, nome, rede_id, is_matriz) VALUES (1, 'Matriz', $1, true), (2, 'Filial', $1, false), (3, 'Bem Estar', $2, false), (4, 'Sem rede', NULL, false)`, [REDE.a, REDE.b]);

  const pessoas = [
    [DONO, 'Dono', 'admin', true, null], [ANA, 'Ana Prado', 'admin', false, true], [BIA, ' Bia  Nunes ', 'comum', false, null], [CAIO, 'Caio', 'admin', false, true],
    [SAIU, 'Quem saiu', 'admin', false, false], [REPETIDA, 'Vínculo repetido', 'comum', false, true], [VISITA, 'Convidado sem marca', 'admin', false, true],
    [SEM_LOGIN, 'Sem login', 'comum', false, true], [SEM_NIVEL, null, null, false, null],
  ];
  for (const [id, nome, nivel, dono, ativo] of pessoas) {
    if (id !== SEM_LOGIN) await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [usuario(id), `p${id}@antigo.test`]);
    await db.query(`INSERT INTO public.profissionais (id, user_id, nome, nivel_acesso, is_super_admin, ativo) VALUES ($1, $2, $3, $4, $5, $6)`, [id, id === SEM_LOGIN ? null : usuario(id), nome, nivel, dono, ativo]);
  }
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id, convidado) VALUES
    (2, 1, false), (2, 2, false), (3, 1, false), (4, 3, false), (5, 1, false),
    (6, 1, false), (6, 1, false), (6, 1, true),        -- o mesmo vínculo três vezes
    (7, 3, false), (7, 1, false),                      -- convidado gravado como da casa nas duas redes
    (8, 1, false), (9, 2, false), (2, 4, false)`);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES
    (3, 1, 'agenda', true), (3, 1, 'ficha_paciente', true), (3, 1, 'orcamentos', true), (3, 1, 'financeiro', NULL), (6, 1, 'agenda', true),
    (3, 3, 'financeiro', true), (5, 2, 'agenda', true)`); // as duas últimas são de quem não tem vínculo ali
  await db.query(`INSERT INTO public.convites_equipe (rede_id, clinica_ids, convidado_user_id, convidado_profissional_id, convidado_email, status, expires_at) VALUES
    ($1, ARRAY[2, 99]::bigint[], $2, 4, 'p4@antigo.test', 'pendente', now() + interval '5 days'), ($1, ARRAY[99]::bigint[], $2, 4, 'p4@antigo.test', 'expirado', now() - interval '5 days')`, [REDE.a, usuario(CAIO)]);

  // Pacientes: um por formato de ficha que já existiu.
  const foto = `data:image/png;base64,${'iVBORw0KGgo'.repeat(400)}==`;
  const fichas = [
    null, {}, { odontograma: { 16: { cond: 'coroa', faces: { O: 'carie' } } }, texto_livre: 'Plano antigo', condicoes: ['Diabetes'], medicamentos: ['AAS'] },
    { Diabetes: true, 'Alergia Antibiótico': true, medicamentos: 'Losartana, AAS', anamnese: 'Queixa de dor' },
    { alergias: 'Penicilina', tratamentos: [{ id: '1', procedimento: 'Canal' }], hof_fotos: [{ dataUrl: foto }, { dataUrl: foto }], marcacoes_hof: [{ x: 1 }, { x: 1 }] },
    { odontograma: [], condicoes: 'Hipertensão', texto_livre: 7, medicamentos: null }, 'texto solto', ['lista', 'solta'], 12, true,
    { odontograma: { 16: 'carie', 26: null }, condicoes: [null, 3, { nome: 'x' }, ' Gestante ', 'gestante'], hof_fotos: { a: 1 } },
  ];
  for (const [i, ficha] of fichas.entries()) {
    await db.query(`INSERT INTO public.pacientes (id, nome, clinica_id, ficha_medica, telefone, cpf, created_at) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)`,
      [paciente(i + 1), i === 1 ? '  joão   da SILVA ' : `Paciente ${i + 1}`, i === 9 ? null : MATRIZ, ficha === null ? null : JSON.stringify(ficha), i % 3 ? '(11) 9 8888-0000' : null, i % 4 ? null : '', i % 5 ? '2026-06-01' : null]);
  }
  await db.query(`INSERT INTO public.pacientes (id, nome, clinica_id) VALUES ($1, 'Da filial', 2), ($2, 'Da outra rede', 3), ($3, 'Da clínica sem rede', 4)`, [paciente(21), paciente(22), paciente(23)]);
  // Um texto inteiro colado no nome, grande demais para caber num índice.
  await db.query(`INSERT INTO public.pacientes (id, nome, clinica_id) VALUES ($1, $2, 1)`, [paciente(24), `Colado ${crypto.randomBytes(6000).toString('hex')}`]);
  await db.query(`INSERT INTO public.paciente_evolucoes (paciente_id, legacy_id, texto, data, profissional_nome) VALUES ($1, '1', 'Primeira', '2026-05-01', 'Dr(a).'), ($1, '2', '', NULL, NULL), ($1, NULL, 'Sem data', NULL, 'Ana Prado')`, [paciente(3)]);
  await db.query(`INSERT INTO public.paciente_anamneses (paciente_id, legacy_id, respostas, data, preenchido_por) VALUES ($1, '1', '{"alergia":"penicilina"}', '2026-05-01', 'paciente'), ($1, '2', '[]', NULL, NULL), ($1, '3', '"texto"', NULL, 'profissional')`, [paciente(3)]);
  await db.query(`INSERT INTO public.paciente_documentos (paciente_id, legacy_id, nome, tipo, storage_path, meta) VALUES ($1, '1', 'Raio-x', 'image/png', NULL, $2::jsonb), ($1, '2', 'Contrato', 'application/pdf', 'caminho/antigo/contrato.pdf', '{"url":"https://antigo.exemplo/x.pdf"}'), ($1, '3', 'Sem tipo', NULL, NULL, '{}')`,
    [paciente(3), JSON.stringify({ dataUrl: foto })]);
  await db.query(`INSERT INTO public.anamneses (paciente_id, respostas) VALUES ($1, '{"velha":1}'), (NULL, NULL)`, [paciente(3)]);
  await db.query(`INSERT INTO public.prontuarios (paciente_id, texto) VALUES ($1, 'De antes das tabelas')`, [paciente(3)]);

  // Consultas: toda combinação de situação, valor, duração e dia que já se viu.
  const situacoes = [null, 'agendado', 'confirmado', 'concluido', 'Concluído', 'fiado', 'faltou', 'falta', 'cancelado', 'em_atendimento', ''];
  const valores = [[null, null, null], [0, 0, 0], [150.555, 0, 150.555], [200, null, null], [200, 50, 150], [100, 0, -10]];
  const duracoes = [null, 0, -5, 30, 60, 5000];
  const dias = [null, `now() - interval '40 days'`, `date_trunc('day', now()) + interval '9 days 12 hours'`]; // as futuras caem todas na mesma hora
  let n = 0;
  for (const s of situacoes) for (const [valor, desconto, final] of valores) for (const dur of duracoes) for (const dia of dias) {
    n += 1;
    await db.query(`INSERT INTO public.agendamentos (id, paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status, valor, desconto, valor_final, tipo_registro, observacoes)
      VALUES ($1, $2, $3, $4, ${dia ?? 'NULL'}, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [n, n % 29 ? paciente(1 + (n % 11)) : null, n % 37 ? (n % 11 === 9 ? MATRIZ : MATRIZ) : null, n % 13 ? (n % 7 ? ANA : SAIU) : null, dur, n % 17 ? 'Limpeza' : null, s, valor, desconto, final,
      n % 41 ? (n % 2 ? 'agenda' : null) : 'debito_manual', n % 43 ? null : 'Débito manual']);
  }
  // No nome de quem só trabalha em outra rede.
  await db.query(`INSERT INTO public.agendamentos (id, paciente_id, clinica_id, profissional_id, data_hora, status) VALUES ($1, $2, 1, $3, now() + interval '20 days', 'agendado')`, [n + 1, paciente(1), CAIO]);
  await db.query(`UPDATE public.agendamentos SET data_pagamento = data_hora, valor_liquido = 95, taxa_nome = 'Crédito' WHERE status = 'concluido' AND id % 4 = 0`);
  await db.query(`UPDATE public.agendamentos SET grupo_id = $1, parte_indice = 1, parte_total = 2 WHERE id IN (SELECT id FROM public.agendamentos WHERE status = 'agendado' AND duracao_minutos = 60 AND data_hora > now() ORDER BY id LIMIT 2)`, [uuid('9', 1)]);
  await db.query(`INSERT INTO public.lembretes_agenda (agendamento_id, clinica_id, canal) SELECT id, 1, c FROM (SELECT id FROM public.agendamentos WHERE data_hora > now() ORDER BY id LIMIT 5) a, unnest(ARRAY['whatsapp', 'email']) AS c`);

  // Horário que só existe na configuração, inclusive torto, e o que já está na tabela.
  await db.query(`INSERT INTO public.profissionais_horarios (profissional_id, clinica_id, intervalo_minutos, limite_simultaneo) VALUES (2, 1, 30, 1), (5, 1, 0, 0)`);
  const horario = (extra) => JSON.stringify({ inicio: '08:00', fim: '18:00', intervalo: 40, dias: { seg: true }, ...extra });
  const configs = [
    ['horario_profissional_3', horario({ limiteSimultaneo: 2 })], ['horario_profissional_6', horario({ inicio: '08:00h' })], ['horario_profissional_7', horario({ fim: '18:00:99' })],
    ['horario_profissional_8', horario({ intervalo: 'meia hora', limiteSimultaneo: 0, fim: '18:30:00' })], ['horario_profissional_9', horario({ inicio: '25:00' })], ['horario_profissional_99', horario({})],
    ['horario_profissional_2', horario({ intervalo: 15 })], ['horario_profissional_x', '"texto"'], ['taxas_maquininha', '[]'],
  ];
  for (const [chave, valor] of configs) await db.query(`INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES (1, $1, $2::jsonb)`, [chave, valor]);

  // Lançamentos e a taxa, a forma e o cancelamento que só existem no JSON da clínica.
  let d = 0;
  for (const s of [null, 'concluido', 'pago', 'Pago', 'pendente', 'andamento', 'cancelado', '']) for (const tipo of [null, 'entrada', 'saida']) for (const dia of [null, '2026-08-10']) for (const valor of [null, 80, -5.555]) {
    d += 1;
    await db.query(`INSERT INTO public.despesas (id, clinica_id, descricao, valor, data, tipo, status, categoria) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [d, d % 19 ? MATRIZ : null, d % 9 ? `Lançamento ${d}` : null, valor, dia, tipo, s, d % 5 ? 'Geral' : null]);
  }
  const concluidas = (await linhas(`SELECT id FROM public.agendamentos WHERE status = 'concluido' AND valor_liquido IS NULL ORDER BY id`)).map((l) => l.id);
  const doJson = [
    { valor_bruto: 100, valor_liquido: 95.5, taxa_id: 'c1', taxa_nome: 'Crédito', taxa_percentual: 4.5, formas: [{ valor: 100 }] }, { valor_liquido: '88.40', forma_label: 'PIX', taxa_percentual: '1.5' },
    { valor_liquido: 'abc' }, { valor_liquido: 90, taxa_percentual: 12345, valor_bruto: 'x', formas: 'x' }, { valor_liquido: 1e15 }, { valor_liquido: -3 }, { valor_liquido: null }, 'solto', 7, null, { valor_liquido: 70, taxa_percentual: '999.999' },
  ];
  const meta = { lixo: 'x', ag_99999999: { valor_liquido: 1 }, manual_1: { forma_label: 'Dinheiro', valor_liquido: '49.25', taxa_percentual: '2,5' }, manual_2: { valor_liquido: 9e20, taxa_percentual: 1000 }, manual_3: 'x',
    man_7: { status: 'cancelado', motivo: 'Dobrada', cancelado_em: '2026-09-01T12:00:00.000Z' }, man_8: { status: 'cancelado', cancelado_em: 'ontem' }, man_99999: { status: 'cancelado' } };
  doJson.forEach((dado, i) => { meta[`ag_${concluidas[i]}`] = dado; });
  await db.query(`INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES (1, 'lancamentos_meta', $1::jsonb), (2, 'lancamentos_meta', '[]'), (3, 'lancamentos_meta', '"x"')`, [JSON.stringify(meta)]);

  // Orçamento aprovado e as consultas dele cobradas à parte, em dobro; débito sem clínica, de outra unidade, pago sem dia.
  for (const [i, s] of ['aprovado', 'aprovado', 'enviado', 'recusado', 'expirado', 'rascunho'].entries()) {
    await db.query(`INSERT INTO public.orcamentos (id, clinica_id, paciente_id, profissional_id, status, valor_total, desconto, aprovado_em) VALUES ($1, 1, $2, $3, $4, 800, 200, $5)`, [uuid('5', i + 1), paciente(3), i ? ANA : null, s, i === 1 ? '2026-10-10T12:00:00Z' : null]);
    for (const [k, valor] of [600, 400].entries()) {
      await db.query(`INSERT INTO public.paciente_tratamentos (id, paciente_id, clinica_id, legacy_id, procedimento, valor, status, orcamento_id, profissional_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [uuid('6', i * 10 + k + 1), paciente(3), k ? MATRIZ : null, `o${i}-${k}`, `Item ${k + 1}`, k ? valor : null, ['planejado', 'concluido', 'andamento', 'Finalizado'][(i + k) % 4], uuid('5', i + 1), k ? ANA : null]);
      await db.query(`INSERT INTO public.orcamento_itens (clinica_id, orcamento_id, procedimento, valor_unitario, valor_total, ordem, tratamento_id) VALUES (1, $1, $2, $3, $3, $4, $5)`, [uuid('5', i + 1), `Item ${k + 1}`, valor, k, uuid('6', i * 10 + k + 1)]);
    }
  }
  const debito = (clinica, valor, status, pago, orc, ag, pac = 3) => db.query(
    `INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status, data_pagamento, orcamento_id, agendamento_id) VALUES ($1, $2, 'Débito', $3, $4, $5, $6, $7)`, [paciente(pac), clinica, valor, status, pago, orc, ag]);
  await debito(MATRIZ, 800, 'pendente', null, uuid('5', 1), null); await debito(MATRIZ, 800, 'pago', null, uuid('5', 2), null); await debito(MATRIZ, 800, 'pago', '2026-10-20T01:00:00Z', uuid('5', 2), null);
  await debito(null, 120, 'pendente', null, null, null); await debito(FILIAL, 0, 'pendente', null, null, null); await debito(OUTRA, 60, 'pendente', null, null, null); await debito(null, 60, 'pendente', null, null, null, 10);
  await debito(MATRIZ, 200, 'pendente', null, null, concluidas[2]); await debito(MATRIZ, 33.33, 'pago', '2031-01-01T00:00:00Z', null, concluidas[3]);

  // Comissão repetida do mesmo recebimento, sem situação, de regra apagada, paga no futuro.
  await db.query(`INSERT INTO public.comissoes_regras (id, profissional_id, clinica_id, gatilho, tipo, valor, ativo) VALUES
    ($1, 2, 1, 'debito_recebido', 'percentual', 30, true), ($2, 2, 1, 'debito_recebido', 'valor_fixo', 50, NULL), ($3, 2, 1, 'orcamento_aprovado', 'percentual', 5, true), ($4, 2, 1, 'orcamento_aprovado', 'percentual', 500, false), ($5, 2, 1, 'tratamento_finalizado', 'percentual', 250, true)`,
  [1, 2, 3, 4, 5].map((k) => uuid('7', k)));
  let c = 0;
  for (const s of ['pendente', 'pago', null, 'cancelado']) for (const regra of [null, 1, 2]) for (const ag of [null, concluidas[0], concluidas[1]]) for (const pago of [null, '2026-09-30', '2031-01-01']) {
    c += 1;
    await db.query(`INSERT INTO public.comissoes_lancamentos (id, profissional_id, clinica_id, paciente_id, agendamento_id, regra_id, descricao, valor_base, percentual_comissao, valor_comissao, status, data_pagamento, created_at)
      VALUES ($1, 2, 1, $2, $3, $4, $5, 100, $6, 30, $7, $8, $9)`, [uuid('8', c), c % 6 ? paciente(3) : null, ag, regra && uuid('7', regra), c % 4 ? 'Comissão' : null, regra === 1 ? 30 : null, s, pago, c % 10 ? `2026-09-${String((c % 28) + 1).padStart(2, '0')}T01:30:00Z` : null]);
  }

  // Próteses, tarefas, avisos, mensagens e a cópia de segurança no formato antigo.
  await db.query(`INSERT INTO public.kanban_colunas (id, clinica_id, titulo) VALUES (1, '1', 'Finalizado / Entregue'), (2, '1', ' finalizado / ENTREGUE '), (3, NULL, NULL), (4, 'x', 'Solicitado')`);
  await db.query(`INSERT INTO public.kanban_cartoes (coluna_id, clinica_id, paciente_nome, paciente_id) VALUES (1, NULL, 'Antigo', $1), (4, 'x', NULL, NULL), (NULL, '1', 'Sem coluna', $1)`, [paciente(3)]);
  await db.query(`INSERT INTO public.tarefas (clinica_id, titulo, status, responsavel_id) VALUES (1, 'Antiga', NULL, 5), (NULL, 'Sem clínica', 'a_fazer', NULL)`);
  await db.query(`INSERT INTO public.whatsapp_mensagens (clinica_id, chat_id, texto) VALUES (1, 'a', NULL), (1, 'a', 'oi')`);
  await db.query(`INSERT INTO public.whatsapp_envios (clinica_id, chave, tipo) VALUES (1, 'lembrete:1', 'lembrete')`);
  await db.query(`INSERT INTO public.whatsapp_agendadas (clinica_id, telefone, texto, enviar_em, criado_por) VALUES (1, '551199', 'oi', now(), NULL)`);
  await db.query(`INSERT INTO public.audit_log (acao, entidade, detalhes) VALUES ('antiga', 'paciente', NULL), ('antiga', 'paciente', '"texto"')`);
  await db.query(`INSERT INTO public.google_conexoes (profissional_id, refresh_token_cifrado) VALUES (2, 'x')`);
  await db.query(`INSERT INTO public.sync_exclusoes (tabela, linha_id, clinica_id) VALUES ('agendamentos', '-5', 1), ('pacientes', 'x', NULL)`);
  await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
  await db.query(`SELECT public.criar_backup_completo('manual', 'formato antigo')`);
  await db.query(`SELECT set_config('request.jwt.claims', '', false)`);
  await db.query(`INSERT INTO public.backups (tipo, dados, observacao) VALUES ('manual', NULL, 'vazia'), ('manual', '[]', 'lista'), ('manual', '"x"', 'texto'), ('manual', '{"pacientes":[],"versao":3,"nota":{"x":1}}', 'com nota')`);
  // As sequências seguem de onde as linhas escritas à mão pararam.
  for (const { tabela, seq } of await linhas(`SELECT c.relname AS tabela, pg_get_serial_sequence('public.' || quote_ident(c.relname), 'id') AS seq FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'id' AND a.atttypid = 'bigint'::regtype WHERE n.nspname = 'public' AND c.relkind = 'r'`)) {
    if (seq) await db.query(`SELECT setval('${seq}', greatest((SELECT coalesce(max(id), 0) FROM public.${tabela}), 1))`);
  }
}

// ---------------------------------------------------------------------
// 2. Retrato: cada linha de cada tabela, e o que o banco tem de regra
// ---------------------------------------------------------------------
async function retrato() {
  const saida = {};
  const tabelas = await linhas(`SELECT c.relname AS t, (SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = c.oid AND i.indisprimary) AS chave
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`);
  for (const { t, chave } of tabelas) {
    saida[t] = new Map((await linhas(`SELECT to_jsonb(x) AS j FROM public.${t} x`)).map(({ j }) => [(chave || Object.keys(j)).map((k) => j[k]).join('|'), j]));
  }
  return saida;
}
const regras = () => linhas(`
  SELECT 'funcao' AS tipo, p.oid::regprocedure::text AS nome, md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, '') AS texto FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'
  UNION ALL SELECT 'policy', schemaname || '.' || tablename || '.' || policyname, cmd || coalesce(qual, '') || coalesce(with_check, '') || roles::text FROM pg_policies
  UNION ALL SELECT 'gatilho', t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal
  UNION ALL SELECT 'indice', indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'restricao', conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'coluna', attrelid::regclass::text || '.' || attname, atttypid::regtype::text || attnotnull::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v') AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT 'acesso', c.relname, c.relacl::text FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'S')
  ORDER BY 1, 2`);

const igual = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** O que cada migration diz que acerta: [tabela, coluna, condição sobre o valor de antes e o de agora]. */
const ACERTOS = {
  agendamentos: {
    duracao_minutos: (de, para, a) => de === 60 && para === 30 && a.profissional_id === ANA && a.status !== 'concluido' && Date.parse(a.data_hora) > Date.now() && !a.grupo_id,
    valor_liquido: (de) => de === null, valor_bruto: (de) => de === null, taxa_id: (de) => de === null, taxa_nome: (de) => de === null, taxa_percentual: (de) => de === null,
  },
  despesas: {
    status: (de, para) => ({ pendente: ['andamento'], concluido: ['cancelado'] }[de] || ['concluido', 'cancelado']).includes(para), tipo: (de, para) => de === null && para === 'saida',
    motivo_cancelamento: (de) => de === null, cancelado_em: (de) => de === null,
  },
  paciente_debitos: { clinica_id: (de, para) => de === null && para === MATRIZ },
  comissoes_lancamentos: { status: (de, para, a) => (de === null && para === 'pendente') || ((de === null || de === 'pendente') && para === 'cancelado' && a.agendamento_id !== null), descricao: (de, para) => String(para).startsWith('Repetida: ') },
  comissoes_regras: { ativo: (de, para, a) => de === true && para === false && a.gatilho === 'orcamento_aprovado' },
};

// ---------------------------------------------------------------------
// 3. A prova
// ---------------------------------------------------------------------
try {
  await bagunca();
  // O que alguém fez à mão no painel do banco: a conferência tem de mostrar.
  await db.query(`CREATE POLICY "Enable read access for all users" ON public.pacientes FOR SELECT TO authenticated USING (true)`);
  await db.query(`CREATE FUNCTION public.feita_a_mao() RETURNS integer LANGUAGE sql AS 'SELECT 1'`);
  const antes = await retrato();
  const achados = await conferir(db);
  const depoisDeConferir = await retrato();
  await db.query(`DROP POLICY "Enable read access for all users" ON public.pacientes`);
  await db.query('DROP FUNCTION public.feita_a_mao()');
  const aponta = (trecho) => achados.some((a) => a.situacao === 'revise' && a.titulo.includes(trecho) && a.fazer && (a.linhas.length > 0));
  const esperados = ['1 pessoa está com a conta desligada', '2 pessoas estão sem nenhum módulo', '1 pessoa é da casa em mais de uma rede', 'mais de uma vez na equipe', 'na clínica de outra rede', 'no nome de quem hoje só trabalha em outra rede',
    'de 60 minutos para o intervalo', 'comissão por orçamento aprovado', '1 regra de acesso foi criada à mão', '1 função só existe no banco'];
  const calados = esperados.filter((e) => !aponta(e));
  check('a conferência de antes aponta cada coisa torta, sem impedir', calados.length === 0 && achados.every((a) => ['ok', 'revise'].includes(a.situacao)), { calados, achados: achados.map((a) => `${a.situacao} ${a.titulo}`) });
  check('e não muda nada no banco', Object.entries(antes).every(([tab, m]) => m.size === depoisDeConferir[tab].size && [...m].every(([k, v]) => igual(v, depoisDeConferir[tab].get(k)))));
  const copiaAntiga = [...antes.backups.values()].find((b) => b.observacao === 'formato antigo');
  const novas = filaDeMigrations({ de: PRIMEIRA_NOVA });
  const falhas = [];
  for (const arquivo of novas) { const f = await aplicarMigration(db, arquivo); if (f) falhas.push(f); }
  check(`as ${novas.length} migrations novas aplicam num banco com dado antigo`, falhas.length === 0, falhas);
  if (falhas.length) throw new Error('parou: as migrations não aplicaram');
  const depois = await retrato();

  const sumiu = [];
  const mudou = [];
  for (const [tabela, linhasAntes] of Object.entries(antes)) {
    for (const [chave, a] of linhasAntes) {
      const agora = depois[tabela]?.get(chave);
      if (!agora) { sumiu.push({ tabela, chave, a }); continue; }
      for (const [coluna, valor] of Object.entries(a)) {
        if (coluna === 'updated_at' || igual(valor, agora[coluna])) continue;
        if (tabela === 'backups' && coluna === 'dados' && agora.dados === null) continue; // conferido abaixo, linha por linha
        if (!ACERTOS[tabela]?.[coluna]?.(valor, agora[coluna], a)) mudou.push(`${tabela}.${coluna} (${chave}): ${JSON.stringify(valor)} → ${JSON.stringify(agora[coluna])}`.slice(0, 200));
      }
    }
  }
  const permissoesSoltas = sumiu.filter((s) => s.tabela === 'permissoes_modulos');
  const repetidos = sumiu.filter((s) => s.tabela === 'profissionais_clinicas' && s.a.profissional_id === REPETIDA);
  const ficou = [...depois.profissionais_clinicas.values()].filter((v) => v.profissional_id === REPETIDA);
  check('só saiu a permissão de quem não tem vínculo naquela clínica e o vínculo repetido', sumiu.length === 4 && permissoesSoltas.length === 2 && repetidos.length === 2, sumiu);
  check('do vínculo repetido fica um, o da casa, com as permissões', ficou.length === 1 && ficou[0].convidado === false && [...depois.permissoes_modulos.values()].some((p) => p.profissional_id === REPETIDA && p.modulo === 'agenda' && p.pode_acessar), ficou);
  check('nenhuma coluna mudou fora do que as migrations acertam', mudou.length === 0, mudou.slice(0, 12).join(' | '));
  const nasceram = Object.entries(depois).filter(([t, m]) => antes[t] && [...m.keys()].some((k) => !antes[t].has(k))).map(([t]) => t).sort();
  check('nasceram linhas só onde se espera', nasceram.every((t) => ['google_fila', 'ortus_schema_migrations', 'profissionais_horarios', 'sync_exclusoes'].includes(t)), nasceram);

  // Cada acerto, com o valor certo.
  const jsonAntigo = [...antes.configuracoes_clinica.values()].find((x) => x.clinica_id === 1 && x.chave === 'lancamentos_meta').valor;
  const idsDoJson = [...antes.agendamentos.values()].filter((x) => x.status === 'concluido' && x.valor_liquido === null).map((x) => x.id).sort((x, y) => x - y);
  const ag = (i) => depois.agendamentos.get(String(idsDoJson[i]));
  check('taxa, líquido e formas que só existiam no JSON foram para a consulta', ag(0).valor_liquido === 95.5 && ag(0).taxa_nome === 'Crédito' && ag(0).formas?.length === 1 && ag(1).valor_liquido === 88.4 && ag(1).taxa_nome === 'PIX' && ag(1).taxa_percentual === 1.5, [ag(0), ag(1)]);
  check('valor impossível no JSON fica de fora sem derrubar o resto', ag(2).valor_liquido === null && ag(3).valor_liquido === 90 && ag(3).taxa_percentual === null && ag(3).formas === null && ag(4).valor_liquido === null && ag(5).valor_liquido === null && ag(10).valor_liquido === 70 && ag(10).taxa_percentual === null, [2, 3, 4, 5, 10].map(ag));
  check('o JSON antigo continua guardado', igual(jsonAntigo, [...depois.configuracoes_clinica.values()].find((x) => x.clinica_id === 1 && x.chave === 'lancamentos_meta').valor));
  const desp = (id) => depois.despesas.get(String(id));
  check('lançamento ganha a forma e a taxa do JSON', desp(1).forma_pagamento === 'Dinheiro' && desp(1).valor_liquido === 49.25 && desp(1).taxa_percentual === null && desp(2).valor_liquido === null, [desp(1), desp(2)]);
  check('cancelamento que só estava no JSON vale, com o motivo e o dia em que foi cancelado', desp(7).status === 'cancelado' && desp(7).motivo_cancelamento === 'Dobrada' && Date.parse(desp(7).cancelado_em) === Date.parse('2026-09-01T12:00:00Z') && desp(8).status === 'cancelado' && desp(8).cancelado_em !== null, [desp(7), desp(8)]);
  check('lançamento sem situação ou tipo conhecidos passa a ter', [...depois.despesas.values()].every((x) => ['concluido', 'andamento', 'cancelado'].includes(x.status) && x.tipo), '');
  const semClinica = [...depois.paciente_debitos.values()].filter((x) => x.clinica_id === null);
  check('débito sem clínica fica com a do paciente (só sobra o de paciente que também não tem)', semClinica.length === 1 && semClinica[0].paciente_id === paciente(10), semClinica);
  const ativas = [...depois.comissoes_lancamentos.values()].filter((x) => x.origem === 'agendamento' && x.status !== 'cancelado');
  const porOrigem = new Set(ativas.map((x) => `${x.origem_id}|${x.regra_id}`));
  check('de cada recebimento e regra sobra uma comissão; as pagas continuam pagas', ativas.length === porOrigem.size && porOrigem.size === 4
    && [...antes.comissoes_lancamentos.values()].filter((x) => x.status === 'pago').every((x) => depois.comissoes_lancamentos.get(x.id).status === 'pago' && depois.comissoes_lancamentos.get(x.id).data_pagamento === x.data_pagamento), { ativas: ativas.length, origens: [...porOrigem] });
  check('toda comissão ganha o mês a que pertence', [...depois.comissoes_lancamentos.values()].every((x) => x.competencia), '');
  const horarios = Object.fromEntries([...depois.profissionais_horarios.values()].map((h) => [h.profissional_id, h]));
  check('horário que só existia na configuração vai para a tabela; o torto fica de fora e o que já existia não muda',
    horarios[BIA]?.intervalo_minutos === 40 && horarios[BIA].limite_simultaneo === 2 && horarios[SEM_LOGIN]?.intervalo_minutos === 30 && horarios[SEM_LOGIN].fim === '18:30:00' && horarios[SEM_LOGIN].limite_simultaneo === 1
      && !horarios[REPETIDA] && !horarios[VISITA] && !horarios[SEM_NIVEL] && horarios[ANA].intervalo_minutos === 30, horarios);
  check('a marca da última etapa das próteses vem do título, com espaço e maiúscula de qualquer jeito', [1, 2].every((k) => depois.kanban_colunas.get(String(k)).exige_provas) && [3, 4].every((k) => !depois.kanban_colunas.get(String(k)).exige_provas));
  const naFila = await um(`SELECT count(*)::int AS n, count(DISTINCT agendamento_id)::int AS d, bool_and(a.duracao_minutos = 30 AND a.data_hora > now()) AS so_as_mudadas FROM public.google_fila f JOIN public.agendamentos a ON a.id = f.agendamento_id`);
  check('vai para a fila do Google só a consulta futura que mudou de duração, uma vez cada', naFila.n > 0 && naFila.n === naFila.d && naFila.so_as_mudadas === true, naFila);
  const partes = await linhas(`SELECT b.observacao, p.tabela, p.dados FROM public.backup_partes p JOIN public.backups b ON b.id = p.backup_id`);
  const deAntes = copiaAntiga.dados;
  check('a cópia de segurança antiga vai inteira para o formato novo', Object.entries(deAntes).every(([t, v]) => igual(v, partes.find((p) => p.observacao === 'formato antigo' && p.tabela === t)?.dados)), Object.keys(deAntes));
  const estranhas = await linhas(`SELECT observacao, dados FROM public.backups WHERE observacao IN ('lista', 'texto', 'com nota') ORDER BY 1`);
  check('cópia em formato que ninguém conhece continua como estava', estranhas.every((e) => e.dados !== null), estranhas);

  const catalogo = await regras();
  for (const arquivo of novas) { const f = await aplicarMigration(db, arquivo); if (f) falhas.push(f); }
  check('aplicam de novo sem falha', falhas.length === 0, falhas);
  const deNovo = await retrato();
  const diferentes = Object.keys(deNovo).filter((t) => deNovo[t].size !== depois[t]?.size || [...deNovo[t]].some(([k, v]) => !igual(v, depois[t].get(k))));
  check('a segunda vez não muda nenhuma linha', diferentes.length === 0, diferentes);
  const catalogo2 = await regras();
  const outra = catalogo.filter((r, i) => !igual(r, catalogo2[i])).map((r) => `${r.tipo} ${r.nome}`);
  check('nem função, policy, gatilho, índice ou permissão', catalogo.length === catalogo2.length && outra.length === 0, outra.slice(0, 10).join(', '));

  await diaSeguinte();
} catch (e) {
  check('a prova rodou até o fim', false, `${e.message} ${e.where || ''}`);
}

// ---------------------------------------------------------------------
// 4. O dia seguinte: cada linha antiga usada por quem trabalha lá
// ---------------------------------------------------------------------
/** Tenta como a pessoa e desfaz. Recusa com frase nossa (código e dica) não é falha; texto técnico é. */
async function tentar(pessoa, sql, params = []) {
  await db.query('SAVEPOINT s');
  let r;
  try {
    await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: usuario(pessoa), email: `p${pessoa}@antigo.test`, role: 'authenticated' })]);
    await db.query('SET LOCAL ROLE authenticated');
    r = { linhas: (await db.query(sql, params)).rows };
  } catch (e) {
    r = { erro: e.message, codigo: e.code, dica: e.hint, tecnico: !(['P0001', '42501'].includes(e.code) && e.hint) };
  }
  await db.query('ROLLBACK TO SAVEPOINT s');
  await db.query('RELEASE SAVEPOINT s'); // sem isto cada tentativa fica dentro da anterior e o banco esgota as travas
  await db.query('RESET ROLE');
  return r;
}
async function diaSeguinte() {
  await db.query('BEGIN');
  /** Roda a mesma ação em todas as linhas. `recusas` = dicas aceitas; fora delas tem de mudar uma linha. */
  const emTodas = async (nome, ids, pessoa, sql, { recusas = [], params = () => [], conferir = (r) => r.linhas.length === 1 } = {}) => {
    const ruins = [];
    for (const id of ids) {
      const r = await tentar(pessoa, sql, [id, ...params(id)]);
      if (r.erro ? r.tecnico || !recusas.includes(r.dica) : !conferir(r, id)) ruins.push(`${id}: ${r.erro ? `${r.codigo} ${r.dica || ''} ${r.erro}` : `linhas ${JSON.stringify(r.linhas).slice(0, 160)}`}`);
    }
    check(`${nome} (${ids.length})`, ids.length > 0 && ruins.length === 0, ruins.slice(0, 6).join(' | '));
  };
  const idsDe = async (sql) => (await linhas(sql)).map((l) => l.id);
  const consultas = await idsDe(`SELECT id FROM public.agendamentos WHERE clinica_id = 1 ORDER BY id`);
  await emTodas('mexer no texto de qualquer consulta antiga', consultas, ANA, `UPDATE public.agendamentos SET procedimento = coalesce(procedimento, '') || '.' WHERE id = $1 RETURNING id`);
  // O aplicativo antigo manda a linha inteira com o que ele conhece.
  const DO_APP = 'id, paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos, procedimento, status, valor, desconto, valor_final, tipo_registro, observacoes, data_pagamento, grupo_id, parte_titulo';
  await emTodas('aplicativo antigo reenviar a linha inteira', consultas, ANA, `INSERT INTO public.agendamentos (${DO_APP}, parte_indice, parte_total) SELECT ${DO_APP}, NULL, NULL FROM public.agendamentos WHERE id = $1
    ON CONFLICT (id) DO UPDATE SET ${DO_APP.split(', ').slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, parte_indice = EXCLUDED.parte_indice, parte_total = EXCLUDED.parte_total RETURNING id`);
  await emTodas('concluir recebendo', consultas, ANA, `UPDATE public.agendamentos SET status = 'concluido', data_pagamento = now(), valor_bruto = 10, valor_liquido = 10 WHERE id = $1 RETURNING id`);
  await emTodas('cancelar, dizendo que está desfazendo', consultas, ANA, `UPDATE public.agendamentos SET status = 'cancelado', data_pagamento = NULL, estornado_em = clock_timestamp(), estorno_motivo = 'x' WHERE id = $1 RETURNING status`, { recusas: ['consulta_com_debito'] });
  await emTodas('remarcar para um horário livre', consultas.slice(0, 200), ANA, `UPDATE public.agendamentos SET data_hora = now() + ($1::bigint || ' days')::interval + interval '60 days' WHERE id = $1 RETURNING id`);
  await emTodas('passar o valor da consulta para débito', consultas, ANA, `SELECT public.consulta_virar_debito($1) AS id`, { recusas: ['consulta_ja_concluida', 'consulta_nao_atendida', 'consulta_com_debito', 'sem_paciente', 'sem_valor'] });
  await emTodas('receber um débito antigo', await idsDe(`SELECT id FROM public.paciente_debitos WHERE clinica_id IN (1, 2) ORDER BY id`), ANA, `SELECT public.debito_receber($1, (SELECT valor FROM public.paciente_debitos WHERE id = $1), NULL, NULL) AS id`, { recusas: ['debito_fechado', 'valor_invalido'] });
  await emTodas('estornar um débito pago', await idsDe(`SELECT id FROM public.paciente_debitos WHERE status = 'pago' AND clinica_id = 1`), ANA, `UPDATE public.paciente_debitos SET status = 'pendente', estornado_em = now(), estorno_motivo = 'x' WHERE id = $1 RETURNING id`);
  await emTodas('receber um débito antigo pelo aplicativo antigo, que manda a linha inteira', await idsDe(`SELECT id FROM public.paciente_debitos WHERE status = 'pendente' AND clinica_id IN (1, 2) ORDER BY id`), ANA,
    `INSERT INTO public.paciente_debitos (id, paciente_id, clinica_id, descricao, valor, status, data_pagamento, orcamento_id, agendamento_id, forma_pagamento) SELECT id, paciente_id, clinica_id, descricao, valor, 'pago', now(), orcamento_id, agendamento_id, 'Dinheiro' FROM public.paciente_debitos WHERE id = $1
      ON CONFLICT (id) DO UPDATE SET valor = EXCLUDED.valor, status = EXCLUDED.status, data_pagamento = EXCLUDED.data_pagamento, forma_pagamento = EXCLUDED.forma_pagamento RETURNING id`);
  await emTodas('mudar de unidade uma conta em aberto antiga', await idsDe(`SELECT id FROM public.paciente_debitos WHERE status = 'pendente' AND clinica_id = 1 ORDER BY id`), ANA, `UPDATE public.paciente_debitos SET clinica_id = 2 WHERE id = $1 RETURNING id`);
  const [aprovados, abertos] = [await idsDe(`SELECT i.id FROM public.orcamento_itens i JOIN public.orcamentos o ON o.id = i.orcamento_id WHERE o.status = 'aprovado'`), await idsDe(`SELECT i.id FROM public.orcamento_itens i JOIN public.orcamentos o ON o.id = i.orcamento_id WHERE o.status <> 'aprovado'`)];
  const MUDA_ITEM = `UPDATE public.orcamento_itens SET valor_unitario = 10, valor_total = 10 WHERE id = $1 RETURNING id`;
  await emTodas('mudar o item de um orçamento antigo que não foi aprovado', abertos, ANA, MUDA_ITEM);
  await emTodas('o item do que já estava aprovado fica como está', aprovados, ANA, MUDA_ITEM, { recusas: ['orcamento_aprovado'], conferir: () => false });
  await emTodas('reordenar os itens dele, sim', aprovados, ANA, `UPDATE public.orcamento_itens SET ordem = ordem + 1 WHERE id = $1 RETURNING id`);
  await emTodas('corrigir o valor de um lançamento antigo', await idsDe(`SELECT id FROM public.despesas WHERE clinica_id = 1`), ANA, `UPDATE public.despesas SET valor = 77 WHERE id = $1 RETURNING id`);
  await emTodas('regravar, por versão antiga, a taxa que vem no JSON de uma clínica', [1, 2, 3], ANA, `UPDATE public.configuracoes_clinica SET valor = '{"manual_1":{"valor_liquido":"40"},"manual_2":{"valor_liquido":"x","valor_bruto":9e20},"manual_-3":[],"manual_x":1}' WHERE clinica_id = $1 AND chave = 'lancamentos_meta' RETURNING id`,
    { conferir: (r, id) => r.linhas.length === (id === 3 ? 0 : 1) });
  await emTodas('editar um lançamento antigo', await idsDe(`SELECT id FROM public.despesas WHERE clinica_id = 1`), ANA, `UPDATE public.despesas SET descricao = 'x' WHERE id = $1 RETURNING id`);
  await emTodas('pagar comissão antiga', await idsDe(`SELECT id FROM public.comissoes_lancamentos WHERE status = 'pendente'`), ANA, `UPDATE public.comissoes_lancamentos SET status = 'pago', data_pagamento = NULL WHERE id = $1 RETURNING pago_por, data_pagamento`, { conferir: (r) => r.linhas.length === 1 && r.linhas[0].data_pagamento !== null && r.linhas[0].pago_por === 'Ana Prado' });
  await emTodas('comissão paga sem dia ou com o dia no futuro volta a pagar', await idsDe(`SELECT id FROM public.comissoes_lancamentos WHERE status = 'pago' AND (data_pagamento IS NULL OR data_pagamento > current_date) AND origem IS NULL`), ANA, `UPDATE public.comissoes_lancamentos SET status = 'pendente' WHERE id = $1 RETURNING id`);
  await emTodas('desfazer a aprovação de um orçamento antigo', await idsDe(`SELECT id FROM public.orcamentos`), ANA, `SELECT public.orcamento_desfazer_aprovacao($1, 'desistiu') AS id`, { recusas: ['orcamento_nao_aprovado'] });
  await emTodas('mudar um tratamento antigo', await idsDe(`SELECT id FROM public.paciente_tratamentos`), ANA, `UPDATE public.paciente_tratamentos SET status = 'concluido', profissional_id = 2, clinica_id = 1 WHERE id = $1 RETURNING id`);

  const pacientes = await idsDe(`SELECT id FROM public.pacientes WHERE clinica_id = 1 ORDER BY id`);
  await emTodas('gravar um dente e uma condição em qualquer formato de ficha', pacientes, ANA, `WITH r AS (SELECT public.ficha_mesclar($1, '[{"caminho":["odontograma","11"],"valor":{"cond":"coroa","faces":{}}},{"caminho":["texto_livre"],"valor":"novo"}]') AS r)
    SELECT r.r #>> '{ficha,odontograma,11,cond}' AS dente, r.r #>> '{ficha,texto_livre}' AS texto FROM r`, { conferir: (r) => r.linhas[0].dente === 'coroa' && r.linhas[0].texto === 'novo' });
  await emTodas('quem só tem a agenda mudar o telefone', pacientes, REPETIDA, `UPDATE public.pacientes SET telefone = '1', ficha_medica = coalesce(ficha_medica, '{}') WHERE id = $1 RETURNING id`);
  await emTodas('achar na lista de pacientes', pacientes, BIA, `SELECT id, nome_busca, situacao, tem_debito FROM public.v_pacientes_lista WHERE id = $1`);
  await emTodas('cancelar evolução antiga', await idsDe(`SELECT id FROM public.paciente_evolucoes`), BIA, `UPDATE public.paciente_evolucoes SET cancelado_em = now(), cancelado_motivo = 'x' WHERE id = $1 RETURNING cancelado_por_nome`);
  await emTodas('corrigir anamnese antiga', await idsDe(`SELECT id FROM public.paciente_anamneses`), BIA, `UPDATE public.paciente_anamneses SET respostas = '{"a":1}' WHERE id = $1 RETURNING id`);
  await emTodas('renomear e excluir arquivo antigo', await idsDe(`SELECT id FROM public.paciente_documentos`), BIA, `WITH u AS (UPDATE public.paciente_documentos SET nome = 'x' WHERE id = $1 RETURNING id) SELECT id FROM u`);
  await emTodas('excluir o arquivo', await idsDe(`SELECT id FROM public.paciente_documentos`), BIA, `DELETE FROM public.paciente_documentos WHERE id = $1 RETURNING id`);
  await emTodas('excluir o paciente com tudo o que é dele', pacientes, ANA, `DELETE FROM public.pacientes WHERE id = $1 RETURNING id`);
  await emTodas('mover e apagar cartão de prótese antigo', await idsDe(`SELECT id FROM public.kanban_cartoes WHERE clinica_id IS DISTINCT FROM 'x'`), ANA, `DELETE FROM public.kanban_cartoes WHERE id = $1 RETURNING id`);

  const saida = await tentar(ANA, `SELECT public.equipe_remover_acesso($1, 1) AS r, (SELECT count(*)::int FROM public.profissionais_clinicas WHERE profissional_id = $1) AS sobrou`, [REPETIDA]);
  const depoisDaSaida = await tentar(ANA, `WITH r AS MATERIALIZED (SELECT public.equipe_remover_acesso($1, 1) AS r) SELECT r.r FROM r`, [REPETIDA]);
  check('tirar o acesso de quem tinha o vínculo repetido tira de uma vez', !saida.erro && depoisDaSaida.linhas?.[0]?.r?.removido === true && depoisDaSaida.linhas[0].r.clinicas_restantes === 0, { saida, depoisDaSaida });
  await db.query('SAVEPOINT convite');
  await db.query(`UPDATE public.convites_equipe SET email_confirmado_por = convidado_user_id WHERE status = 'pendente'`);
  const convite = await um(`SELECT id FROM public.convites_equipe WHERE status = 'pendente'`);
  const aceite = await tentar(CAIO, `SELECT public.equipe_responder_convite($1, true) AS r`, [convite.id]);
  await db.query('ROLLBACK TO SAVEPOINT convite');
  check('convite com uma unidade que não existe mais ainda vale para a outra', !aceite.erro && igual(aceite.linhas[0].r.clinicas, [FILIAL]), aceite);
  await db.query('SAVEPOINT copia');
  await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  const nova = await um(`SELECT public.backup_fotografar('manual', 'depois') AS r`);
  await db.query(`DELETE FROM public.pacientes WHERE clinica_id = 1`);
  const antiga = await um(`SELECT id FROM public.backups WHERE observacao = 'formato antigo'`);
  const daAntiga = await um(`SELECT public.backup_devolver($1, 1, NULL, true) AS r`, [antiga.id]);
  const daNova = await um(`SELECT public.backup_devolver($1, 1, NULL, false) AS r`, [nova.r.id]);
  const voltaram = await um(`SELECT count(*)::int AS n FROM public.pacientes WHERE clinica_id = 1`);
  await db.query('ROLLBACK TO SAVEPOINT copia');
  check('a cópia nova e a do formato antigo devolvem os pacientes', num(daAntiga.r.tabelas.pacientes) === pacientes.length && num(daNova.r.tabelas.pacientes) === pacientes.length && voltaram.n === pacientes.length, { daAntiga: daAntiga.r, daNova: daNova.r });
  await db.query('ROLLBACK');
}

await db.end();
if (process.argv.includes('--manter')) console.log(`banco mantido: ${alvo.database}`);
else await refazerBanco(alvo, { criar: false });
let ruins = 0;
for (const r of resultados) {
  if (!r.ok) ruins += 1;
  console.log(`${r.ok ? 'OK   ' : 'FALHA'} ${r.nome}${r.ok || !r.detalhe ? '' : `  → ${r.detalhe.slice(0, 1500)}`}`);
}
console.log(`\n${resultados.length - ruins}/${resultados.length} verificações OK.`);
process.exit(ruins ? 1 : 0);
