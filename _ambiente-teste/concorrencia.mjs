// Duas pessoas ao mesmo tempo, num Postgres de verdade, cada uma na sua conexão.
//
// Cada corrida se repete 30 vezes, ora com as duas saindo juntas, ora com uma segurando a transação aberta
// enquanto a outra chega. O que se confere é sempre o resultado: um horário não fica com dois, um débito não
// é recebido duas vezes, a matriz não fica sem administrador, ninguém perde o que gravou, e nenhuma corrida
// termina em espera cruzada (deadlock) nem em texto técnico do banco.
//
//   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ortus node concorrencia.mjs [parte-do-nome …]
//   VEZES=100 node concorrencia.mjs           mais repetições
//
// O banco já tem de estar montado (montar-postgres.mjs). As clínicas, pessoas e pacientes do teste são
// criados aqui e apagados no fim. Só roda neste computador.
import crypto from 'node:crypto';
import { conectar, enderecoLocal } from './montar-postgres.mjs';

let alvo;
try { alvo = enderecoLocal(); } catch (e) { console.error(e.message); process.exit(1); }
const VEZES = Math.max(1, Number(process.env.VEZES || 30));
const pedidas = process.argv.slice(2);

const db = await conectar(alvo);
const linhas = async (sql, params = []) => (await db.query(sql, params)).rows;
const um = async (sql, params = []) => (await linhas(sql, params))[0];
const num = (v) => (v == null ? null : Number(v));
const espera = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
if (!(await um(`SELECT to_regprocedure('public.travar_antes_do_debito(uuid,uuid,uuid,bigint)') IS NOT NULL AS sim`)).sim) {
  console.error('Este banco não tem as migrations novas. Rode antes: node montar-postgres.mjs');
  process.exit(1);
}

// ---------------------------------------------------------------------
// Conexões: cada lado da corrida tem a sua
// ---------------------------------------------------------------------
const LADOS = 5;
const conexoes = [];
for (let i = 0; i < LADOS; i += 1) {
  const c = await conectar(alvo);
  // Só para a espera cruzada aparecer logo quando existir; o padrão é 1 s.
  await c.query(`SET deadlock_timeout = '150ms'`);
  await c.query(`SET lock_timeout = '10s'`);
  conexoes.push(c);
}

/** Quem chama com a chave do servidor (rotas e rotinas do site). */
const SERVIDOR = { papel: 'service_role' };
/** Uma requisição da pessoa: uma transação, no papel `authenticated` (ou no do servidor), como o PostgREST faz. */
async function pedido(conexao, quem, sql, params, { segurar = 0, sinal = null } = {}) {
  try {
    const papel = quem.papel || 'authenticated';
    await conexao.query('BEGIN');
    await conexao.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: quem.sub, email: quem.email, role: papel })]);
    await conexao.query(`SET LOCAL ROLE ${papel}`);
    if (sinal) await sinal();
    const r = await conexao.query(sql, params);
    if (segurar) await espera(segurar);
    await conexao.query('COMMIT');
    return { ok: true, linhas: r.rows, mudou: r.rowCount };
  } catch (e) {
    await conexao.query('ROLLBACK').catch(() => undefined);
    return { ok: false, erro: e.message, codigo: e.code, dica: e.hint || null };
  }
}

/** Larga todos juntos quando todos estiverem prontos. */
function largada(quantos) {
  let faltam = quantos;
  let soltar;
  const todos = new Promise((ok) => { soltar = ok; });
  return () => { faltam -= 1; if (faltam === 0) soltar(); return Promise.race([todos, espera(2000)]); };
}

const resultados = [];
/**
 * Uma corrida. `preparar` cria os dados da vez; `lados` devolve uma função por pessoa, que recebe `pede(quem, sql, params)`;
 * `conferir(dados, respostas)` devolve o defeito, ou nada. `aceitas` são as recusas que podem aparecer, pela dica
 * ou, nas frases antigas que não têm dica, pelo código.
 */
async function corrida(nome, { preparar, lados, conferir, aceitas = [] }) {
  if (pedidas.length && !pedidas.some((p) => nome.toLowerCase().includes(p.toLowerCase()))) return;
  const defeitos = [];
  const placar = {};
  for (let vez = 0; vez < VEZES; vez += 1) {
    const dados = await preparar(vez);
    const funcoes = lados(dados);
    // Um terço das vezes todos largam juntos; nas outras, um deles segura a transação e os demais chegam em cima.
    const modo = vez % (funcoes.length + 1);
    const sinal = largada(funcoes.length);
    const respostas = await Promise.all(funcoes.map(async (fn, i) => {
      const seguraEste = modo === i + 1;
      let primeira = true;
      const pede = (quem, sql, params = []) => {
        const extra = primeira ? { sinal: async () => { await sinal(); if (modo > 0 && !seguraEste) await espera(6 + (vez % 8)); }, segurar: seguraEste ? 25 : 0 } : {};
        primeira = false;
        return pedido(conexoes[i], quem, sql, params, extra);
      };
      return fn(pede);
    }));
    const tecnicos = respostas.flat().filter((r) => !r.ok && !aceitas.includes(r.dica || r.codigo));
    if (tecnicos.length) defeitos.push(`${tecnicos[0].codigo} ${tecnicos[0].dica || ''} ${tecnicos[0].erro}`);
    const achado = await conferir(dados, respostas);
    if (achado) defeitos.push(achado);
    const chave = respostas.flat().map((r) => (r.ok ? (r.mudou === 0 ? 'nada mudou' : 'ok') : r.dica || r.codigo)).join(' | ');
    placar[chave] = (placar[chave] || 0) + 1;
  }
  resultados.push({ nome, ok: defeitos.length === 0, defeitos, placar });
  const resumo = Object.entries(placar).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}× ${k}`).join('; ');
  console.log(`${defeitos.length ? 'FALHA' : 'OK   '} ${nome}  [${resumo.slice(0, 260)}]`);
  for (const d of [...new Set(defeitos)].slice(0, 4)) console.log(`        → ${String(d).slice(0, 400)} (${defeitos.filter((x) => x === d).length} de ${VEZES})`);
}
const quantosOk = (r) => r.filter((x) => x.ok && x.mudou !== 0).length;

// ---------------------------------------------------------------------
// Personagens
// ---------------------------------------------------------------------
const marca = crypto.randomBytes(4).toString('hex');
const comeco = await um(`SELECT (SELECT coalesce(max(id), 0) FROM public.audit_log) AS auditoria, (SELECT coalesce(max(id), 0) FROM public.sync_exclusoes) AS exclusoes`);
const criados = { usuarios: [], redes: [] };

async function pessoa(nome, nivel, vinculos, modulos = []) {
  const sub = crypto.randomUUID();
  const email = `corrida-${criados.usuarios.length}-${marca}@ortus.invalid`;
  criados.usuarios.push(sub);
  await db.query(`INSERT INTO auth.users (id, aud, role, email) VALUES ($1, 'authenticated', 'authenticated', $2)`, [sub, email]);
  let prof = await um(`SELECT id FROM public.profissionais WHERE user_id = $1`, [sub]);
  if (prof) await db.query(`UPDATE public.profissionais SET nome = $2, nivel_acesso = $3 WHERE id = $1`, [prof.id, nome, nivel]);
  else prof = await um(`INSERT INTO public.profissionais (user_id, nome, cargo, nivel_acesso) VALUES ($1, $2, 'Dentista', $3) RETURNING id`, [sub, nome, nivel]);
  for (const clinica of vinculos) {
    await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [prof.id, clinica]);
    for (const m of modulos) await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING`, [prof.id, clinica, m]);
  }
  return { sub, email, nome, prof: num(prof.id) };
}
async function rede(nome, unidades) {
  const r = await um(`INSERT INTO public.redes (nome) VALUES ($1) RETURNING id`, [`Corrida ${nome} ${marca}`]);
  criados.redes.push(r.id);
  const ids = [];
  for (let i = 0; i < unidades; i += 1) ids.push(num((await um(`INSERT INTO public.clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, $3) RETURNING id`, [`Corrida ${nome} ${i} ${marca}`, r.id, i === 0])).id));
  return ids;
}
const incluir = (tabela, linha) => um(`INSERT INTO public.${tabela} (${Object.keys(linha).join(', ')}) VALUES (${Object.keys(linha).map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, Object.values(linha));

async function apagarTudo() {
  await db.query('ROLLBACK').catch(() => undefined);
  const clinicas = (await linhas(`SELECT id FROM public.clinicas WHERE rede_id = ANY ($1::uuid[])`, [criados.redes])).map((c) => c.id);
  const passos = [
    [`DELETE FROM public.pacientes WHERE clinica_id = ANY ($1::bigint[])`, [clinicas]],
    [`DELETE FROM public.agendamentos WHERE clinica_id = ANY ($1::bigint[])`, [clinicas]],
    [`DELETE FROM public.despesas WHERE clinica_id = ANY ($1::bigint[])`, [clinicas]],
    [`DELETE FROM public.notificacoes WHERE user_id = ANY ($1::uuid[])`, [criados.usuarios]],
    [`DELETE FROM public.convites_equipe WHERE rede_id = ANY ($1::uuid[])`, [criados.redes]],
    [`DELETE FROM public.clinicas WHERE id = ANY ($1::bigint[])`, [clinicas]],
    [`DELETE FROM public.redes WHERE id = ANY ($1::uuid[])`, [criados.redes]],
    [`DELETE FROM public.profissionais WHERE user_id = ANY ($1::uuid[])`, [criados.usuarios]],
    [`DELETE FROM public.audit_log WHERE id > $1`, [comeco.auditoria]],
    [`DELETE FROM auth.users WHERE id = ANY ($1::uuid[])`, [criados.usuarios]],
    [`DELETE FROM public.sync_exclusoes WHERE id > $1`, [comeco.exclusoes]],
  ];
  for (const [sql, params] of passos) await db.query(sql, params);
  const sobra = await um(`SELECT (SELECT count(*) FROM public.clinicas WHERE nome LIKE $1)::int + (SELECT count(*) FROM auth.users WHERE email LIKE $2)::int + (SELECT count(*) FROM public.pacientes WHERE nome LIKE $1)::int AS n`, [`Corrida %${marca}`, `%${marca}@ortus.invalid`]);
  return sobra.n;
}

// ---------------------------------------------------------------------
// As corridas
// ---------------------------------------------------------------------
let falhou = null;
try {
  const [matriz, filial] = await rede('Clínica', 2);
  const TUDO = ['agenda', 'ficha_paciente', 'orcamentos', 'financeiro'];
  const ana = await pessoa('Ana Corrida', 'admin', [matriz, filial]);
  const rita = await pessoa('Rita Corrida', 'comum', [matriz], TUDO);
  const bia = await pessoa('Bia Corrida', 'comum', [matriz, filial], TUDO);
  const davi = await pessoa('Davi Corrida', 'comum', [matriz, filial], TUDO);
  const dupla = await pessoa('Dupla Corrida', 'comum', [matriz], TUDO);
  await db.query(`INSERT INTO public.profissionais_horarios (profissional_id, clinica_id, intervalo_minutos, limite_simultaneo) VALUES ($1, $2, 30, 2)`, [dupla.prof, matriz]);
  const novoPaciente = async (nome = 'Paciente') => (await incluir('pacientes', { nome: `Corrida ${nome} ${marca}`, clinica_id: matriz })).id;
  const fixo = await novoPaciente('Fixo');
  let relogio = Date.UTC(2031, 0, 6, 12);
  const proximoHorario = () => { relogio += 4 * 3_600_000; return new Date(relogio).toISOString(); };
  const maisMinutos = (iso, m) => new Date(Date.parse(iso) + m * 60_000).toISOString();

  // ---- 1. Mesmo horário
  const marcar = (quando, extra = {}) => {
    const linha = { paciente_id: fixo, clinica_id: matriz, profissional_id: davi.prof, data_hora: quando, duracao_minutos: 30, procedimento: 'Corrida', status: 'agendado', valor: 200, valor_final: 200, ...extra };
    return [`INSERT INTO public.agendamentos (${Object.keys(linha).join(', ')}) VALUES (${Object.keys(linha).map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id, encaixe`, Object.values(linha)];
  };
  const noHorario = async (quando, prof = davi.prof) => (await um(`SELECT count(*)::int AS n FROM public.agendamentos WHERE profissional_id = $1 AND data_hora < $2::timestamptz + interval '30 minutes' AND data_hora + make_interval(mins => duracao_minutos) > $2::timestamptz`, [prof, quando])).n;
  const soUm = async (quando, r) => (quantosOk(r) === 1 && (await noHorario(quando)) === 1 ? null : `passaram ${quantosOk(r)}, ficaram ${await noHorario(quando)} no horário`);
  await corrida('duas marcações no mesmo horário: entra uma', {
    preparar: async () => proximoHorario(), aceitas: ['horario_ocupado'],
    lados: (q) => [(pede) => pede(rita, ...marcar(q)), (pede) => pede(bia, ...marcar(q))], conferir: soUm,
  });
  await corrida('duas marcações que se cruzam, em unidades diferentes: entra uma', {
    preparar: async () => proximoHorario(), aceitas: ['horario_ocupado'],
    lados: (q) => [(pede) => pede(rita, ...marcar(q)), (pede) => pede(ana, ...marcar(maisMinutos(q, -15), { clinica_id: filial }))], conferir: soUm,
  });
  await corrida('duas consultas remarcadas para o mesmo horário: muda uma', {
    preparar: async () => { const ids = []; for (let i = 0; i < 2; i += 1) ids.push((await um(...marcar(proximoHorario()))).id); return { ids, q: proximoHorario() }; }, aceitas: ['horario_ocupado'],
    lados: ({ ids, q }) => [rita, bia].map((quem, i) => (pede) => pede(quem, `UPDATE public.agendamentos SET data_hora = $2 WHERE id = $1 RETURNING id`, [ids[i], q])),
    conferir: ({ q }, r) => soUm(q, r),
  });
  await corrida('três marcações para quem atende duas pessoas juntas: entram duas, sem encaixe', {
    preparar: async () => proximoHorario(), aceitas: ['horario_ocupado'],
    lados: (q) => [rita, bia, ana].map((quem) => (pede) => pede(quem, ...marcar(q, { profissional_id: dupla.prof }))),
    conferir: async (q, r) => (quantosOk(r) === 2 && (await noHorario(q, dupla.prof)) === 2 && r.every((x) => !x.ok || x.linhas[0].encaixe === false) ? null : `passaram ${quantosOk(r)}`),
  });
  let negativo = -1_000_000;
  await corrida('duas consultas do aplicativo sem internet no mesmo horário: entram as duas, uma como encaixe', {
    preparar: async () => { negativo -= 2; return { q: proximoHorario(), n: negativo }; },
    lados: ({ q, n }) => [(pede) => pede(rita, ...marcar(q, { id: n })), (pede) => pede(bia, ...marcar(q, { id: n - 1 }))],
    conferir: async (_, r) => (quantosOk(r) === 2 && r.filter((x) => x.linhas[0].encaixe).length === 1 ? null : `encaixes: ${r.map((x) => x.linhas?.[0]?.encaixe)}`),
  });

  // ---- 2. Mesmo débito
  const debito = (extra = {}) => incluir('paciente_debitos', { paciente_id: fixo, clinica_id: matriz, descricao: 'Corrida', valor: 500, status: 'pendente', profissional_id: davi.prof, ...extra });
  const receber = (id, valor) => [`SELECT public.debito_receber($1, $2, $2, '[]'::jsonb) AS r`, [id, valor]];
  /** Como ficou o débito e o que saiu dele. A soma do que vale tem de ser o valor de antes. */
  const conta = (id) => um(`SELECT coalesce(sum(valor) FILTER (WHERE status = 'pago'), 0)::float AS pago, coalesce(sum(valor) FILTER (WHERE status = 'pendente'), 0)::float AS aberto, coalesce(sum(valor) FILTER (WHERE status = 'cancelado'), 0)::float AS cancelado, count(*)::int AS linhas
    FROM public.paciente_debitos WHERE id = $1 OR origem_debito_id = $1`, [id]);
  const recusasDoDebito = ['debito_fechado', 'valor_maior'];
  await corrida('dois recebimentos do mesmo débito inteiro: vale um', {
    preparar: () => debito(), aceitas: recusasDoDebito, lados: (d) => [rita, bia].map((quem) => (pede) => pede(quem, ...receber(d.id, 500))),
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 1 && c.pago === 500 && c.aberto === 0 && c.linhas === 1 ? null : JSON.stringify({ c, ok: quantosOk(r) }); },
  });
  await corrida('duas partes que juntas passam do débito (300 e 300 de 500): entra uma', {
    preparar: () => debito(), aceitas: recusasDoDebito, lados: (d) => [rita, bia].map((quem) => (pede) => pede(quem, ...receber(d.id, 300))),
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 1 && c.pago === 300 && c.aberto === 200 ? null : JSON.stringify({ c, ok: quantosOk(r) }); },
  });
  await corrida('duas partes que cabem (200 e 250 de 500): entram as duas e faltam 50', {
    preparar: () => debito(), lados: (d) => [[rita, 200], [bia, 250]].map(([quem, v]) => (pede) => pede(quem, ...receber(d.id, v))),
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 2 && c.pago === 450 && c.aberto === 50 ? null : JSON.stringify({ c, ok: quantosOk(r) }); },
  });
  await corrida('uma parte e o débito inteiro ao mesmo tempo: vale quem chegou primeiro', {
    preparar: () => debito(), aceitas: recusasDoDebito, lados: (d) => [[rita, 500], [bia, 100]].map(([quem, v]) => (pede) => pede(quem, ...receber(d.id, v))),
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 1 && c.pago + c.aberto === 500 && [500, 100].includes(c.pago) ? null : JSON.stringify({ c, ok: quantosOk(r) }); },
  });
  await corrida('quatro recebimentos de 100 num débito de 300: entram três', {
    preparar: () => debito({ valor: 300 }), aceitas: recusasDoDebito, lados: (d) => [rita, bia, ana, davi].map((quem) => (pede) => pede(quem, ...receber(d.id, 100))),
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 3 && c.pago === 300 && c.aberto === 0 ? null : JSON.stringify({ c, ok: quantosOk(r) }); },
  });
  await corrida('receber e parcelar o mesmo débito: a soma continua a mesma', {
    preparar: () => debito(), aceitas: recusasDoDebito,
    lados: (d) => [(pede) => pede(rita, ...receber(d.id, 500)), (pede) => pede(bia, `SELECT public.debito_parcelar($1, '[{"valor":250,"vencimento":"2031-01-10"},{"valor":250,"vencimento":"2031-02-10"}]')`, [d.id])],
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 1 && c.pago + c.aberto === 500 ? null : JSON.stringify({ c, ok: quantosOk(r) }); },
  });
  await corrida('receber e cancelar a cobrança: ou uma coisa ou outra', {
    preparar: () => debito(), aceitas: recusasDoDebito,
    lados: (d) => [(pede) => pede(rita, ...receber(d.id, 500)), (pede) => pede(ana, `UPDATE public.paciente_debitos SET status = 'cancelado', cancelado_motivo = 'x' WHERE id = $1 AND status = 'pendente' RETURNING id`, [d.id])],
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 1 && (c.pago === 500 || c.cancelado === 500) ? null : JSON.stringify({ c, ok: quantosOk(r) }); },
  });

  // ---- 3. Orçamento: receber contra desfazer, aprovar duas vezes
  await incluir('comissoes_regras', { profissional_id: davi.prof, clinica_id: matriz, gatilho: 'orcamento_aprovado', tipo: 'percentual', valor: 5, ativo: true });
  const orcamento = async () => {
    const o = await incluir('orcamentos', { clinica_id: matriz, paciente_id: fixo, profissional_id: davi.prof, status: 'enviado', valor_total: 800, desconto: 200 });
    const itens = [];
    for (const [i, valor] of [600, 400].entries()) itens.push(await incluir('orcamento_itens', { clinica_id: matriz, orcamento_id: o.id, procedimento: `Item ${i + 1}`, valor_unitario: valor, valor_total: valor, ordem: i }));
    return { o, itens, tratamentos: itens.map(() => crypto.randomUUID()) };
  };
  /** Os passos de aprovarOrcamento (lib/db/orcamentos.ts), um pedido de cada vez. */
  const aprovar = (quem, { o, itens, tratamentos }) => async (pede) => {
    const atual = await pede(quem, `SELECT status FROM public.orcamentos WHERE id = $1`, [o.id]);
    if (atual.linhas[0].status === 'aprovado') return { ok: true, mudou: 0, linhas: [] };
    for (const [i, item] of itens.entries()) {
      const t = await pede(quem, `INSERT INTO public.paciente_tratamentos (id, paciente_id, clinica_id, legacy_id, procedimento, valor, status, orcamento_id, profissional_id) VALUES ($1, $2, $3, $4, $5, $6, 'planejado', $7, $8) RETURNING id`,
        [tratamentos[i], fixo, matriz, `${tratamentos[i]}-${quem.prof}`, item.procedimento, item.valor_total, o.id, davi.prof]);
      if (!t.ok && t.codigo !== '23505') return t;
      const ligou = await pede(quem, `UPDATE public.orcamento_itens SET tratamento_id = $2 WHERE id = $1 RETURNING id`, [item.id, tratamentos[i]]);
      if (!ligou.ok) return ligou;
    }
    const jaTem = await pede(quem, `SELECT coalesce(sum(valor), 0)::float AS s FROM public.paciente_debitos WHERE orcamento_id = $1 AND status <> 'cancelado'`, [o.id]);
    if (jaTem.linhas[0].s < 800) {
      const d = await pede(quem, `INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id, profissional_id) VALUES ($1, $2, 'Orçamento aprovado', $3, 'pendente', $4, $5) RETURNING id`, [fixo, matriz, 800 - jaTem.linhas[0].s, o.id, davi.prof]);
      if (!d.ok && d.dica !== 'orcamento_ja_cobrado') return d;
    }
    return pede(quem, `UPDATE public.orcamentos SET status = 'aprovado', aprovado_em = now() WHERE id = $1 AND status IN ('rascunho', 'enviado', 'em_aberto', 'expirado') RETURNING id`, [o.id]);
  };
  const doOrcamento = (o) => um(`SELECT (SELECT status FROM public.orcamentos WHERE id = $1) AS status, (SELECT count(*)::int FROM public.paciente_tratamentos WHERE orcamento_id = $1) AS tratamentos,
    (SELECT count(*)::int FROM public.paciente_debitos WHERE orcamento_id = $1 AND status <> 'cancelado') AS debitos, (SELECT coalesce(sum(valor), 0)::float FROM public.paciente_debitos WHERE orcamento_id = $1 AND status <> 'cancelado') AS cobrado,
    (SELECT coalesce(sum(valor), 0)::float FROM public.paciente_debitos WHERE orcamento_id = $1 AND status = 'pago') AS pago, (SELECT coalesce(sum(valor), 0)::float FROM public.paciente_debitos WHERE orcamento_id = $1 AND status = 'pendente') AS aberto,
    (SELECT count(*)::int FROM public.comissoes_lancamentos WHERE origem = 'orcamento' AND origem_id = $1::text AND status <> 'cancelado') AS comissoes`, [o.id]);
  await corrida('aprovar o mesmo orçamento duas vezes: uma cobrança, um tratamento por item, uma comissão', {
    preparar: orcamento, lados: (x) => [aprovar(rita, x), aprovar(bia, x)],
    conferir: async ({ o }, r) => { const s = await doOrcamento(o); return quantosOk(r) === 1 && s.status === 'aprovado' && s.tratamentos === 2 && s.debitos === 1 && s.cobrado === 800 && s.comissoes === 1 ? null : JSON.stringify({ s, ok: quantosOk(r) }); },
  });
  const aprovado = async () => {
    const x = await orcamento();
    await aprovar(ana, x)((quem, sql, params) => pedido(conexoes[0], quem, sql, params));
    const d = await um(`SELECT id FROM public.paciente_debitos WHERE orcamento_id = $1`, [x.o.id]);
    const consulta = await um(...marcar(proximoHorario(), { valor: 0, valor_final: 0, orcamento_id: x.o.id, tratamento_id: x.tratamentos[1] }));
    return { ...x, d, consulta };
  };
  const desfazer = (o) => [`SELECT public.orcamento_desfazer_aprovacao($1, 'desistiu') AS r`, [o.id]];
  const semSobra = async ({ o, consulta }, r) => {
    const s = await doOrcamento(o);
    const c = await um(`SELECT orcamento_id FROM public.agendamentos WHERE id = $1`, [consulta.id]);
    const recebido = r.slice(1).filter((x) => x.ok).length;
    const resposta = r[0].linhas?.[0]?.r;
    return r[0].ok && s.status === 'recusado' && s.aberto === 0 && c.orcamento_id === null && s.comissoes === 0 && num(resposta.valor_pago) === s.pago && num(resposta.valor_cancelado) === 800 - s.pago && (recebido > 0) === (s.pago > 0)
      ? null : JSON.stringify({ s, resposta, recebido });
  };
  await corrida('receber o orçamento inteiro enquanto a aprovação é desfeita: nada fica em aberto nem some', {
    preparar: aprovado, aceitas: ['debito_fechado'], lados: ({ o, d }) => [(pede) => pede(ana, ...desfazer(o)), (pede) => pede(rita, ...receber(d.id, 800))], conferir: semSobra,
  });
  await corrida('receber partes enquanto a aprovação é desfeita: o recebido fica, o resto é cancelado', {
    preparar: aprovado, aceitas: ['debito_fechado'], lados: ({ o, d }) => [(pede) => pede(ana, ...desfazer(o)), (pede) => pede(rita, ...receber(d.id, 300)), (pede) => pede(bia, ...receber(d.id, 200))], conferir: semSobra,
  });
  await corrida('desfazer a aprovação duas vezes: desfaz uma', {
    preparar: aprovado, aceitas: ['orcamento_nao_aprovado'], lados: ({ o }) => [(pede) => pede(ana, ...desfazer(o)), (pede) => pede(bia, ...desfazer(o))],
    conferir: async ({ o }, r) => { const s = await doOrcamento(o); return quantosOk(r) === 1 && s.status === 'recusado' && s.cobrado === 0 ? null : JSON.stringify(s); },
  });

  // ---- 4. Dois administradores se retirando
  const equipe = async () => {
    const [m, f] = await rede('Equipe', 2);
    const um1 = await pessoa('Um', 'admin', [m, f]);
    const dois = await pessoa('Dois', 'admin', [m, f]);
    return { m, f, um1, dois };
  };
  const FORMAS = {
    'tirar o acesso': (alvo1, m) => [`SELECT public.equipe_remover_acesso($1, $2) AS r`, [alvo1.prof, m]],
    'mudar o nível': (alvo1) => [`UPDATE public.profissionais SET nivel_acesso = 'comum' WHERE id = $1 RETURNING id`, [alvo1.prof]],
    'desligar a conta': (alvo1) => [`UPDATE public.profissionais SET ativo = false WHERE id = $1 RETURNING id`, [alvo1.prof]],
    'apagar o vínculo': (alvo1, m) => [`DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2 RETURNING id`, [alvo1.prof, m]],
  };
  const administradores = async (m) => (await um(`SELECT count(*)::int AS n FROM public.profissionais_clinicas pc JOIN public.profissionais p ON p.id = pc.profissional_id WHERE pc.clinica_id = $1 AND NOT pc.convidado AND p.nivel_acesso = 'admin' AND p.ativo`, [m])).n;
  const nomes = Object.keys(FORMAS);
  let par = 0;
  const pares = nomes.flatMap((a, i) => nomes.slice(i).map((b) => [a, b]));
  await corrida('dois administradores se tirando ao mesmo tempo, de todas as formas: a matriz fica com um', {
    preparar: async () => { const e = await equipe(); e.par = pares[par % pares.length]; par += 1; return e; }, aceitas: ['ultimo_administrador', 'sem_permissao', 'nivel_de_acesso', 'conta_ativa', 'proprio_acesso'],
    lados: ({ m, um1, dois, par: [a, b] }) => [(pede) => pede(um1, ...FORMAS[a](dois, m)), (pede) => pede(dois, ...FORMAS[b](um1, m))],
    conferir: async ({ m, par: p }, r) => { const n = await administradores(m); return n === 1 && quantosOk(r) === 1 ? null : `${p.join(' × ')}: sobraram ${n}, passaram ${quantosOk(r)}`; },
  });
  await corrida('os dois administradores deixam de ser administradores ao mesmo tempo: um fica', {
    preparar: equipe, aceitas: ['ultimo_administrador'], lados: ({ um1, dois }) => [um1, dois].map((quem) => (pede) => pede(quem, ...FORMAS['mudar o nível'](quem))),
    conferir: async ({ m }, r) => { const n = await administradores(m); return n === 1 && quantosOk(r) === 1 ? null : `sobraram ${n}`; },
  });
  let forma = 0;
  await corrida('duas pessoas mexendo no mesmo colega: sem espera cruzada, e ele fica sem acesso', {
    preparar: async () => { const e = await equipe(); e.colega = await pessoa('Colega', 'admin', [e.m, e.f]); e.par = pares[forma % pares.length]; forma += 1; return e; }, aceitas: ['ultimo_administrador', 'sem_permissao'],
    lados: ({ m, um1, dois, colega, par: [a, b] }) => [(pede) => pede(um1, ...FORMAS[a](colega, m)), (pede) => pede(dois, ...FORMAS[b](colega, m))],
    conferir: async ({ m, colega }) => { const c = await um(`SELECT EXISTS (SELECT 1 FROM public.profissionais_clinicas pc JOIN public.profissionais p ON p.id = pc.profissional_id WHERE pc.clinica_id = $1 AND p.id = $2 AND p.nivel_acesso = 'admin' AND p.ativo) AS sim`, [m, colega.prof]); return c.sim ? 'o colega continua administrador' : null; },
  });
  await corrida('tirar o acesso enquanto a pessoa aceita um convite para a mesma unidade', {
    preparar: async () => {
      const e = await equipe(); e.colega = await pessoa('Volta', 'comum', [e.f]);
      const c = await incluir('convites_equipe', { rede_id: (await um(`SELECT rede_id FROM public.clinicas WHERE id = $1`, [e.m])).rede_id, clinica_ids: `{${e.m}}`, convidado_user_id: e.colega.sub, convidado_profissional_id: e.colega.prof, convidado_email: e.colega.email, email_confirmado_por: e.colega.sub });
      return { ...e, convite: num(c.id) };
    },
    lados: ({ m, um1, colega, convite }) => [(pede) => pede(um1, ...FORMAS['tirar o acesso'](colega, m)), (pede) => pede(colega, `SELECT public.equipe_responder_convite($1, true) AS r`, [convite])], aceitas: ['22023'],
    // Aceito antes, sai junto; cancelado antes, "este convite já foi respondido".
    conferir: async ({ m, colega }) => { const v = await um(`SELECT count(*)::int AS n FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [colega.prof, m]); return v.n === 0 ? null : 'a pessoa ficou na unidade de onde foi tirada'; },
  });
  await corrida('tirar o acesso de quem convidou enquanto o convite dela é aceito: ou entrou antes, ou o convite não vale mais', {
    preparar: async () => {
      const e = await equipe(); e.novata = await pessoa('Novata', 'comum', []);
      const c = await incluir('convites_equipe', { rede_id: (await um(`SELECT rede_id FROM public.clinicas WHERE id = $1`, [e.m])).rede_id, clinica_ids: `{${e.m}}`, convidado_user_id: e.novata.sub, convidado_profissional_id: e.novata.prof, convidado_email: e.novata.email, email_confirmado_por: e.novata.sub, convidante_profissional_id: e.dois.prof });
      return { ...e, convite: num(c.id) };
    },
    lados: ({ m, um1, dois, novata, convite }) => [(pede) => pede(um1, `SELECT public.equipe_remover_acesso($1, $2) AS r`, [dois.prof, m]), (pede) => pede(novata, `SELECT public.equipe_responder_convite($1, true) AS r`, [convite])], aceitas: ['22023', 'convite_sem_valor'],
    conferir: async ({ m, novata, convite }, [tirar, aceitar]) => {
      const v = await um(`SELECT (SELECT count(*)::int FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2) AS vinculos, (SELECT status FROM public.convites_equipe WHERE id = $3) AS convite`, [novata.prof, m, convite]);
      const certo = tirar.ok && (aceitar.ok ? v.vinculos === 1 && v.convite === 'aceito' && tirar.linhas[0].r.convites === 0 : v.vinculos === 0 && v.convite === 'cancelado' && tirar.linhas[0].r.convites === 1);
      return certo ? null : JSON.stringify({ tirar, aceitar, v });
    },
  });
  await corrida('o mesmo convite aceito duas vezes: um vínculo só', {
    preparar: async () => {
      const e = await equipe(); e.colega = await pessoa('Convidada', 'comum', []);
      const c = await incluir('convites_equipe', { rede_id: (await um(`SELECT rede_id FROM public.clinicas WHERE id = $1`, [e.m])).rede_id, clinica_ids: `{${e.m},${e.f}}`, convidado_user_id: e.colega.sub, convidado_profissional_id: e.colega.prof, convidado_email: e.colega.email, email_confirmado_por: e.colega.sub });
      return { ...e, convite: num(c.id) };
    },
    aceitas: ['22023'], lados: ({ colega, convite }) => [0, 1].map(() => (pede) => pede(colega, `SELECT public.equipe_responder_convite($1, true) AS r`, [convite])),
    conferir: async ({ colega }, r) => { const v = await um(`SELECT count(*)::int AS n FROM public.profissionais_clinicas WHERE profissional_id = $1`, [colega.prof]); return v.n === 2 && quantosOk(r) === 1 ? null : `${v.n} vínculos`; },
  });

  // ---- 4b. Chamada na TV
  await corrida('duas salas chamando a mesma consulta por senha: o mesmo número', {
    preparar: async () => {
      if (!(await um(`SELECT 1 FROM public.configuracoes_clinica WHERE clinica_id = $1 AND chave = 'chamada_tv'`, [matriz]))) await incluir('configuracoes_clinica', { clinica_id: matriz, chave: 'chamada_tv', valor: { mostrar: 'senha' } });
      return incluir('agendamentos', { clinica_id: matriz, paciente_id: await novoPaciente('Senha'), data_hora: new Date().toISOString(), status: 'agendado' });
    },
    lados: (c) => ['Sala 1', 'Sala 2'].map((sala) => (pede) => pede(rita, `INSERT INTO public.chamadas (clinica_id, agendamento_id, local) VALUES ($1, $2, $3) RETURNING senha`, [matriz, c.id, sala])),
    conferir: async (_, r) => (r.every((x) => x.ok) && r[0].linhas[0].senha && r[0].linhas[0].senha === r[1].linhas[0].senha ? null : JSON.stringify(r.map((x) => x.linhas?.[0] ?? x.erro))),
  });

  // ---- 5. Mesma ficha
  const mesclar = (p, alteracoes) => [`SELECT public.ficha_mesclar($1, $2::jsonb) AS r`, [p, JSON.stringify(alteracoes)]];
  const ficha = async (p) => (await um(`SELECT ficha_medica AS f FROM public.pacientes WHERE id = $1`, [p])).f;
  await corrida('a mesma ficha, dentes e condições diferentes: fica o trabalho das duas, e o telefone mudado na Agenda', {
    preparar: () => novoPaciente('Ficha'),
    lados: (p) => [
      (pede) => pede(rita, ...mesclar(p, [{ caminho: ['odontograma', '16'], valor: { cond: 'coroa', faces: {} }, esperado: null }, { caminho: ['condicoes'], incluir: ['Diabetes'] }])),
      (pede) => pede(davi, ...mesclar(p, [{ caminho: ['odontograma', '26'], valor: { cond: 'ausente', faces: {} }, esperado: null }, { caminho: ['condicoes'], incluir: ['Alergia a dipirona'] }])),
      (pede) => pede(bia, `UPDATE public.pacientes SET telefone = '11999990000' WHERE id = $1 RETURNING id`, [p]),
    ],
    conferir: async (p, r) => { const f = await ficha(p); const t = await um(`SELECT telefone FROM public.pacientes WHERE id = $1`, [p]); return quantosOk(r) === 3 && f.odontograma['16'] && f.odontograma['26'] && f.condicoes.length === 2 && t.telefone ? null : JSON.stringify(f); },
  });
  await corrida('o mesmo dente pelas duas: fica o da primeira, e a segunda recebe o conflito', {
    preparar: () => novoPaciente('Dente'),
    lados: (p) => [['coroa', rita], ['ausente', davi]].map(([cond, quem]) => (pede) => pede(quem, ...mesclar(p, [{ caminho: ['odontograma', '16'], valor: { cond, faces: {} }, esperado: null }]))),
    conferir: async (p, r) => {
      const f = await ficha(p); const [a, b] = r.map((x) => x.linhas?.[0]?.r);
      const perdeu = [a, b].filter((x) => x?.conflitos?.length === 1);
      return perdeu.length === 1 && perdeu[0].conflitos[0].atual.cond === f.odontograma['16'].cond ? null : JSON.stringify({ f, a, b });
    },
  });
  await corrida('salvar a ficha não segura quem está marcando consulta para o mesmo paciente', {
    preparar: async () => ({ p: await novoPaciente('Sem espera'), q: proximoHorario() }),
    lados: ({ p, q }) => [(pede) => pede(rita, ...mesclar(p, [{ caminho: ['texto_livre'], valor: 'x' }])), (pede) => pede(bia, ...marcar(q, { paciente_id: p }))],
    conferir: async (_, r) => (quantosOk(r) === 2 ? null : 'uma delas não passou'),
  });

  // ---- 6. Comissão
  await incluir('comissoes_regras', { profissional_id: davi.prof, clinica_id: matriz, gatilho: 'debito_recebido', tipo: 'percentual', valor: 30, ativo: true });
  const consulta = (extra = {}) => um(...marcar(proximoHorario(), extra));
  const comissao = (origem, id) => um(`SELECT count(*) FILTER (WHERE status <> 'cancelado')::int AS n, coalesce(sum(valor_comissao) FILTER (WHERE status <> 'cancelado'), 0)::float AS soma FROM public.comissoes_lancamentos WHERE origem = $1 AND origem_id = $2`, [origem, String(id)]);
  const concluir = (id, filtro) => [`UPDATE public.agendamentos SET status = 'concluido', data_pagamento = now(), valor_bruto = 200, valor_liquido = 200 WHERE id = $1 ${filtro} RETURNING id`, [id]];
  await corrida('a mesma consulta recebida em duas telas: vale uma, com uma comissão', {
    preparar: () => consulta(), lados: (c) => [rita, bia].map((quem) => (pede) => pede(quem, ...concluir(c.id, `AND status = 'agendado'`))),
    conferir: async (c, r) => { const k = await comissao('agendamento', c.id); return quantosOk(r) === 1 && k.n === 1 && k.soma === 60 ? null : JSON.stringify({ k, ok: quantosOk(r) }); },
  });
  await corrida('dois computadores antigos mandando a mesma consulta concluída: uma comissão', {
    preparar: () => consulta(), lados: (c) => [rita, bia].map((quem) => (pede) => pede(quem, ...concluir(c.id, ''))),
    conferir: async (c) => { const k = await comissao('agendamento', c.id); return k.n === 1 && k.soma === 60 ? null : JSON.stringify(k); },
  });
  const recebida = async () => { const c = await consulta(); await db.query(...concluir(c.id, '')); return { c, k: (await um(`SELECT id FROM public.comissoes_lancamentos WHERE origem_id = $1`, [String(c.id)])).id }; };
  const pagar = (k) => [`UPDATE public.comissoes_lancamentos SET status = 'pago', data_pagamento = NULL WHERE id = $1 AND status = 'pendente' RETURNING id`, [k]];
  await corrida('pagar a comissão enquanto a consulta é desfeita: paga com o desconto, ou nem paga', {
    preparar: recebida,
    lados: ({ c, k }) => [(pede) => pede(ana, ...pagar(k)), (pede) => pede(rita, `UPDATE public.agendamentos SET status = 'fiado', estornado_em = now(), estorno_motivo = 'x' WHERE id = $1 AND status = 'concluido' RETURNING id`, [c.id])],
    conferir: async ({ c }, r) => { const k = await comissao('agendamento', c.id); return k.soma === 0 && [0, 2].includes(k.n) && (k.n === 2) === (r[0].mudou === 1) ? null : JSON.stringify(k); },
  });
  await corrida('a mesma comissão paga por dois administradores: uma vez só', {
    preparar: recebida, lados: ({ k }) => [0, 1].map(() => (pede) => pede(ana, ...pagar(k))), conferir: async (_, r) => (quantosOk(r) === 1 ? null : `pagas ${quantosOk(r)}`),
  });
  await corrida('um débito recebido em três partes ao mesmo tempo: a comissão soma a dele, sem repetir', {
    preparar: () => debito({ valor: 300 }), lados: (d) => [rita, bia, ana].map((quem) => (pede) => pede(quem, ...receber(d.id, 100))),
    conferir: async (d) => { const k = await um(`SELECT coalesce(sum(l.valor_comissao), 0)::float AS soma, count(*)::int AS n FROM public.comissoes_lancamentos l JOIN public.paciente_debitos d ON d.id::text = l.origem_id AND l.origem = 'debito' WHERE (d.id = $1 OR d.origem_debito_id = $1) AND l.status <> 'cancelado'`, [d.id]); return k.soma === 90 && k.n === 3 ? null : JSON.stringify(k); },
  });

  // ---- 7. Consulta e débito em ordem cruzada
  const virar = (id) => [`SELECT public.consulta_virar_debito($1) AS id`, [id]];
  await corrida('a mesma consulta passada para débito duas vezes: um débito', {
    preparar: () => consulta(), aceitas: ['consulta_ja_concluida', 'consulta_com_debito'], lados: (c) => [rita, bia].map((quem) => (pede) => pede(quem, ...virar(c.id))),
    conferir: async (c, r) => { const n = (await um(`SELECT count(*)::int AS n FROM public.paciente_debitos WHERE agendamento_id = $1`, [c.id])).n; return quantosOk(r) === 1 && n === 1 ? null : `${n} débitos`; },
  });
  await corrida('receber a consulta na agenda enquanto ela vira débito: cobra uma vez', {
    preparar: () => consulta(), aceitas: ['consulta_ja_concluida', 'consulta_com_debito'], lados: (c) => [(pede) => pede(rita, ...virar(c.id)), (pede) => pede(bia, ...concluir(c.id, `AND status = 'agendado'`))],
    conferir: async (c, r) => { const s = await um(`SELECT (SELECT coalesce(valor_liquido, 0)::float FROM public.agendamentos WHERE id = $1) + (SELECT coalesce(sum(valor), 0)::float FROM public.paciente_debitos WHERE agendamento_id = $1 AND status <> 'cancelado') AS total`, [c.id]); return quantosOk(r) === 1 && s.total === 200 ? null : JSON.stringify(s); },
  });
  const comDebito = async (extra = {}) => {
    const p = await novoPaciente('Cruzado');
    const t = await incluir('paciente_tratamentos', { paciente_id: p, clinica_id: matriz, procedimento: 'Canal', valor: 200, status: 'andamento', profissional_id: davi.prof });
    const c = await consulta({ paciente_id: p, tratamento_id: t.id, ...extra });
    return { p, t, c };
  };
  const jaDebito = async () => { const x = await comDebito(); const d = await um(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 0, valor_bruto = 0 WHERE id = $1 RETURNING id`, [x.c.id]) && await debito({ paciente_id: x.p, valor: 200, agendamento_id: x.c.id, tratamento_id: x.t.id }); return { ...x, d }; };
  const cruzadas = [
    ['excluir a consulta', ({ c }) => [`DELETE FROM public.agendamentos WHERE id = $1 RETURNING id`, [c.id]]],
    ['reabrir a consulta', ({ c }) => [`UPDATE public.agendamentos SET status = 'agendado', estornado_em = now(), estorno_motivo = 'x' WHERE id = $1 RETURNING id`, [c.id]]],
    ['excluir o tratamento', ({ t }) => [`DELETE FROM public.paciente_tratamentos WHERE id = $1 RETURNING id`, [t.id]]],
    ['excluir o paciente', ({ p }) => [`DELETE FROM public.pacientes WHERE id = $1 RETURNING id`, [p]]],
    ['remarcar a consulta', ({ c }) => [`UPDATE public.agendamentos SET data_hora = data_hora + interval '1 hour' WHERE id = $1 RETURNING id`, [c.id]]],
  ];
  const RECUSAS = ['consulta_com_debito', 'debito_nao_encontrado', 'debito_fechado', 'consulta_nao_encontrada', 'consulta_ja_concluida', 'sem_paciente'];
  for (const [nome, sql] of cruzadas) {
    await corrida(`${nome} enquanto se recebe parte do débito dela: sem espera cruzada`, {
      preparar: jaDebito, aceitas: RECUSAS, lados: (x) => [(pede) => pede(ana, ...sql(x)), (pede) => pede(rita, ...receber(x.d.id, 50))],
      conferir: async (x, r) => {
        const existe = (await um(`SELECT EXISTS (SELECT 1 FROM public.pacientes WHERE id = $1) AS sim`, [x.p])).sim;
        const s = await conta(x.d.id);
        return !existe ? null : s.pago + s.aberto === 200 && (s.pago === 50) === r[1].ok ? null : JSON.stringify(s);
      },
    });
    await corrida(`${nome} enquanto o valor passa para débito: sem espera cruzada`, {
      preparar: () => comDebito(), aceitas: RECUSAS, lados: (x) => [(pede) => pede(ana, ...sql(x)), (pede) => pede(rita, ...virar(x.c.id))],
      conferir: async (x) => { const s = await um(`SELECT count(*)::int AS n FROM public.paciente_debitos WHERE paciente_id = $1`, [x.p]); return s.n <= 1 ? null : `${s.n} débitos`; },
    });
  }
  // ---- 8. O que o aplicativo grava direto na tabela, contra o site ou outro computador
  let doApp = -7_000_000;
  const numeroDoApp = () => { doApp -= 1; return doApp; };
  const gravar = (linha) => [`INSERT INTO public.paciente_debitos (${Object.keys(linha).join(', ')}) VALUES (${Object.keys(linha).map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(linha)];
  const linhaDoApp = (extra) => ({ id: numeroDoApp(), paciente_id: fixo, clinica_id: matriz, descricao: 'Do aplicativo', status: 'pendente', profissional_id: davi.prof, ...extra });
  const paga = (extra) => linhaDoApp({ status: 'pago', data_pagamento: new Date(), valor_liquido: extra.valor, formas: JSON.stringify([{ valor: extra.valor, valor_liquido: extra.valor }]), ...extra });
  const pagarInteiro = (tabela, id, valor) => [`UPDATE public.${tabela} SET status = '${tabela === 'agendamentos' ? 'concluido' : 'pago'}', data_pagamento = now(), valor_liquido = $2, formas = $3::jsonb WHERE id = $1 RETURNING id`, [id, valor, JSON.stringify([{ valor, valor_liquido: valor }])]];
  /** O que a consulta recebeu, o que ainda se deve por ela e quanto ela vale. */
  const daConsulta = (id) => um(`SELECT a.status, a.valor_final::float AS preco, coalesce(a.valor_liquido, 0)::float + (SELECT coalesce(sum(valor) FILTER (WHERE status = 'pago'), 0)::float FROM public.paciente_debitos WHERE agendamento_id = a.id) AS pago,
    (SELECT coalesce(sum(valor) FILTER (WHERE status = 'pendente'), 0)::float FROM public.paciente_debitos WHERE agendamento_id = a.id) AS aberto, (SELECT count(*)::int FROM public.paciente_debitos WHERE agendamento_id = a.id AND origem_debito_id IS NULL AND status <> 'cancelado') AS cobrancas
    FROM public.agendamentos a WHERE a.id = $1`, [id]);
  await corrida('a mesma consulta cobrada por dois computadores: uma cobrança', {
    preparar: () => consulta({ status: 'fiado' }), aceitas: ['consulta_com_debito'], lados: (c) => [rita, bia].map((quem) => (pede) => pede(quem, ...gravar(linhaDoApp({ valor: 200, agendamento_id: c.id })))),
    conferir: async (c, r) => { const s = await daConsulta(c.id); return quantosOk(r) === 1 && s.cobrancas === 1 && s.aberto === 200 && s.pago === 0 && s.status === 'concluido' ? null : JSON.stringify(s); },
  });
  await corrida('receber a consulta inteira enquanto chega a cobrança dela: vale uma das duas', {
    preparar: () => consulta({ status: 'fiado' }), aceitas: ['consulta_com_debito', 'debito_fechado'],
    lados: (c) => [(pede) => pede(rita, ...pagarInteiro('agendamentos', c.id, 200)), (pede) => pede(bia, ...gravar(linhaDoApp({ valor: 200, agendamento_id: c.id })))],
    conferir: async (c, r) => { const s = await daConsulta(c.id); return quantosOk(r) === 1 && s.pago + s.aberto === 200 ? null : JSON.stringify(s); },
  });
  await corrida('mudar o preço da consulta enquanto chega a cobrança dela: a cobrança é do preço que ficou', {
    preparar: () => consulta({ status: 'fiado' }), aceitas: ['consulta_com_debito'],
    lados: (c) => [(pede) => pede(rita, `UPDATE public.agendamentos SET valor = 250, valor_final = 250 WHERE id = $1 RETURNING id`, [c.id]), (pede) => pede(bia, ...gravar(linhaDoApp({ valor: 200, agendamento_id: c.id })))],
    conferir: async (c, r) => { const s = await daConsulta(c.id); return r[1].ok && s.aberto === s.preco && (s.preco === 250) === r[0].ok ? null : JSON.stringify(s); },
  });
  await corrida('uma parte que chega do computador e o débito recebido inteiro: vale quem chegou primeiro', {
    preparar: () => debito(), aceitas: ['debito_fechado', 'valor_mudou'],
    lados: (d) => [(pede) => pede(rita, ...pagarInteiro('paciente_debitos', d.id, 500)), (pede) => pede(bia, ...gravar(paga({ valor: 200, origem_debito_id: d.id })))],
    conferir: async (d, r) => { const c = await conta(d.id); return quantosOk(r) === 1 && c.pago + c.aberto === 500 && [500, 200].includes(c.pago) ? null : JSON.stringify(c); },
  });
  const parcelarNoApp = (quem, d, n) => async (pede) => {
    const r = [await pede(quem, `UPDATE public.paciente_debitos SET parcela = 1, parcelas = $2, valor_original = 500, valor = $3 WHERE id = $1 RETURNING id`, [d.id, n, 500 / n])];
    for (let i = 2; i <= n; i += 1) r.push(await pede(quem, ...gravar(linhaDoApp({ valor: 500 / n, origem_debito_id: d.id, parcela: i, parcelas: n }))));
    return r;
  };
  await corrida('dois computadores parcelando o mesmo débito, em 2 e em 5: a dívida não cresce', {
    preparar: () => debito(), aceitas: ['debito_parcelado'], lados: (d) => [parcelarNoApp(rita, d, 2), parcelarNoApp(bia, d, 5)],
    conferir: async (d) => { const c = await conta(d.id); const n = await um(`SELECT count(DISTINCT parcelas)::int AS n FROM public.paciente_debitos WHERE id = $1 OR origem_debito_id = $1`, [d.id]); return c.aberto === 500 && c.pago === 0 && n.n === 1 && [2, 5].includes(c.linhas) ? null : JSON.stringify({ c, n }); },
  });
  await corrida('cobrar um tratamento à parte enquanto o orçamento dele é aprovado: juntos não passam do orçamento', {
    preparar: async () => { const x = await orcamento(); await incluir('paciente_tratamentos', { id: x.tratamentos[0], paciente_id: fixo, clinica_id: matriz, procedimento: 'Item 1', valor: 600, status: 'andamento', orcamento_id: x.o.id, profissional_id: davi.prof }); return x; },
    aceitas: ['tratamento_ja_cobrado'],
    lados: (x) => [(pede) => pede(rita, ...gravar(linhaDoApp({ valor: 800, orcamento_id: x.o.id, descricao: 'Orçamento aprovado' }))), (pede) => pede(bia, ...gravar(linhaDoApp({ valor: 600, tratamento_id: x.tratamentos[0] })))],
    conferir: async (x) => { const s = await um(`SELECT coalesce(sum(valor), 0)::float AS total FROM public.paciente_debitos WHERE status <> 'cancelado' AND (orcamento_id = $1 OR tratamento_id = $2)`, [x.o.id, x.tratamentos[0]]); return s.total === 800 ? null : JSON.stringify(s); },
  });
  const deQuemSai = async () => {
    const pac = await novoPaciente('Que sai');
    const o = await incluir('orcamentos', { clinica_id: matriz, paciente_id: pac, profissional_id: davi.prof, status: 'enviado', valor_total: 800, desconto: 0 });
    const tratamento = await incluir('paciente_tratamentos', { paciente_id: pac, clinica_id: matriz, procedimento: 'Canal', valor: 800, status: 'andamento', profissional_id: davi.prof });
    return { pac, o, tratamento, c: await consulta({ paciente_id: pac, status: 'fiado' }) };
  };
  for (const [nome, liga] of [['o orçamento', (x) => ({ orcamento_id: x.o.id })], ['um tratamento', (x) => ({ tratamento_id: x.tratamento.id })], ['uma consulta', (x) => ({ agendamento_id: x.c.id })]]) {
    await corrida(`cobrar ${nome} enquanto o paciente é excluído: sem espera cruzada`, {
      preparar: deQuemSai, aceitas: ['23503', '42501'],
      lados: (x) => [(pede) => pede(ana, `DELETE FROM public.pacientes WHERE id = $1 RETURNING id`, [x.pac]), (pede) => pede(rita, ...gravar(linhaDoApp({ paciente_id: x.pac, valor: 800, ...liga(x) })))],
      conferir: async (x) => { const s = await um(`SELECT (SELECT count(*) FROM public.paciente_debitos WHERE paciente_id = $1)::int + (SELECT count(*) FROM public.pacientes WHERE id = $1)::int AS n`, [x.pac]); return s.n === 0 ? null : `sobraram ${s.n}`; },
    });
  }
  // Não é corrida: é ordem. O site passou para Débitos e cancelou; a cobrança do computador, com 80 recebidos, chega depois.
  const cancelada = async () => { const c = await consulta({ status: 'fiado' }); await pedido(conexoes[0], ana, ...virar(c.id)); await pedido(conexoes[0], ana, `UPDATE public.paciente_debitos SET status = 'cancelado', cancelado_motivo = 'Cortesia' WHERE agendamento_id = $1`, [c.id]); return c; };
  const cobrarComParte = (c) => async (pede) => { const raiz = linhaDoApp({ valor: 120, valor_original: 200, agendamento_id: c.id }); return [await pede(bia, ...gravar(raiz)), await pede(bia, ...gravar(paga({ valor: 80, origem_debito_id: raiz.id, agendamento_id: c.id })))]; };
  await corrida('cobrança cancelada no site: a do computador não volta a cobrar, e o que ele recebeu entra', {
    preparar: cancelada, aceitas: ['debito_fechado'], lados: (c) => [cobrarComParte(c)],
    conferir: async (c, [r]) => { const s = await daConsulta(c.id); return !r[0].ok && r[1].ok && s.pago === 80 && s.aberto === 0 ? null : JSON.stringify({ s, r }); },
  });
  await corrida('consulta reaberta e atendida de novo depois disso: a cobrança nova entra', {
    preparar: async () => { const c = await cancelada(); await pedido(conexoes[0], ana, `UPDATE public.agendamentos SET status = 'fiado', estornado_em = now() WHERE id = $1`, [c.id]); return c; }, lados: (c) => [cobrarComParte(c)],
    conferir: async (c, [r]) => { const s = await daConsulta(c.id); return r.every((x) => x.ok) && s.pago === 80 && s.aberto === 120 ? null : JSON.stringify({ s, r }); },
  });

  // Duas janelas de Backup abertas: uma devolve, a outra fecha e tira do banco o que tinha trazido do armazenamento.
  await corrida('devolver uma cópia enquanto outra janela a solta: volta tudo ou nada', {
    preparar: async () => {
      const p = await novoPaciente('Da cópia');
      await incluir('paciente_evolucoes', { paciente_id: p, texto: 'Guardar' });
      const copia = (await incluir('backups', { tipo: 'manual', observacao: `Corrida ${marca}`, onde: 'r2', concluido_em: new Date() })).id;
      for (const [tabela, coluna] of [['pacientes', 'id'], ['paciente_evolucoes', 'paciente_id']]) {
        await db.query(`INSERT INTO public.backup_partes (backup_id, tabela, parte, linhas, dados, chave) SELECT $1, $2, 0, 1, json_agg(row_to_json(x)), 'x' FROM public.${tabela} x WHERE x.${coluna} = $3`, [copia, tabela, p]);
      }
      await db.query('DELETE FROM public.pacientes WHERE id = $1', [p]);
      return { p, copia };
    },
    aceitas: ['backup_incompleto'],
    lados: ({ p, copia }) => [(pede) => pede(SERVIDOR, `SELECT public.backup_devolver($1, $2, ARRAY[$3]::uuid[], false) AS r`, [copia, matriz, p]), (pede) => pede(SERVIDOR, `UPDATE public.backup_partes SET dados = NULL WHERE backup_id = $1 AND chave IS NOT NULL AND dados IS NOT NULL RETURNING id`, [copia])],
    conferir: async ({ p, copia }, r) => {
      const s = await um(`SELECT (SELECT count(*)::int FROM public.pacientes WHERE id = $1) AS paciente, (SELECT count(*)::int FROM public.paciente_evolucoes WHERE paciente_id = $1) AS evolucao`, [p]);
      await db.query('DELETE FROM public.backups WHERE id = $1', [copia]);
      const esperado = r[0].ok ? 1 : 0;
      return s.paciente === esperado && s.evolucao === esperado ? null : `devolveu ${JSON.stringify(s)} e respondeu ${JSON.stringify(r[0].linhas?.[0]?.r || r[0].dica)}`;
    },
  });
  await corrida('receber parte, desfazer a aprovação e excluir um tratamento do orçamento, juntos', {
    preparar: aprovado, aceitas: ['debito_fechado'], lados: ({ o, d, tratamentos }) => [(pede) => pede(ana, ...desfazer(o)), (pede) => pede(rita, ...receber(d.id, 300)), (pede) => pede(bia, `DELETE FROM public.paciente_tratamentos WHERE id = $1 RETURNING id`, [tratamentos[1]])],
    conferir: async ({ o }) => { const s = await doOrcamento(o); return s.status === 'recusado' && s.aberto === 0 ? null : JSON.stringify(s); },
  });
} catch (e) {
  falhou = e;
} finally {
  for (const c of conexoes) await c.end().catch(() => undefined);
  const sobrou = await apagarTudo().catch((e) => `não deu para apagar os dados do teste: ${e.message}`);
  if (sobrou !== 0) { console.log(`FALHA os dados do teste ficaram no banco: ${sobrou}`); falhou ||= new Error('sobrou dado do teste'); }
  await db.end();
}
if (falhou) console.log(`FALHA o teste parou no meio: ${falhou.message}${falhou.where ? ` (${falhou.where})` : ''}`);
const ruins = resultados.filter((r) => !r.ok).length + (falhou ? 1 : 0);
console.log(`\n${resultados.length - resultados.filter((r) => !r.ok).length}/${resultados.length} corridas OK, ${VEZES} vezes cada.`);
process.exit(ruins || resultados.length === 0 ? 1 : 0);
