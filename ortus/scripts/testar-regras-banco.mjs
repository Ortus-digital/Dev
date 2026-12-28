#!/usr/bin/env node
/**
 * ORTUS — Suíte das regras do banco: prontuário, dinheiro, comissão, agenda e
 * cópia de segurança (migrations 20261224 a 20261227).
 *
 * Mesmo jeito de scripts/testar-rls.mjs: tudo dentro de UMA transação, com
 * ROLLBACK no fim. As pessoas, clínicas e pacientes do teste são criados na
 * própria transação e somem com ela; nenhum dado real é criado, alterado ou
 * apagado. Cada ação de pessoa roda no papel `authenticated` com as claims do
 * JWT, como a API faz.
 *
 * O aplicativo de Windows aparece aqui como ele é para o banco: "incluir ou
 * atualizar" pela chave primária, com número negativo nas consultas e débitos
 * criados no computador, chegando depois e fora de ordem.
 *
 * Uso:  npm run test:banco
 *       npm run test:banco -- --copia   (num banco de verdade: testa também a cópia de segurança)
 * Sai com código 1 se qualquer verificação falhar.
 */
import pg from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { conexaoPg, ehBancoDeTeste, ondeMexe } from './_env.mjs';

const db = new pg.Client(conexaoPg());
const resultados = [];
const check = (grupo, nome, ok, detalhe = '') => resultados.push({ grupo, nome, ok: Boolean(ok), detalhe: typeof detalhe === 'string' ? detalhe : JSON.stringify(detalhe) });
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const um = async (sql, params = []) => (await rows(sql, params))[0];
const num = (v) => (v == null ? null : Number(v));

async function limparClaims() {
  await db.query('RESET ROLE').catch(() => undefined);
  await db.query(`SELECT set_config('request.jwt.claims', '', true)`).catch(() => undefined);
}

/** Executa fn como a pessoa. Desfaz no fim, a não ser com `manter`. Erro vira { erro, codigo, dica }. */
async function como(pessoa, fn, { manter = false } = {}) {
  await db.query('SAVEPOINT sp');
  try {
    await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: pessoa.sub, email: pessoa.email, role: 'authenticated' })]);
    await db.query('SET LOCAL ROLE authenticated');
    const r = await fn();
    await limparClaims();
    if (!manter) await db.query('ROLLBACK TO SAVEPOINT sp');
    await db.query('RELEASE SAVEPOINT sp');
    return r;
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT sp');
    await db.query('RELEASE SAVEPOINT sp');
    await limparClaims();
    return { erro: e.message, codigo: e.code, dica: e.hint };
  }
}
const manter = { manter: true };
const COM_COPIA = ehBancoDeTeste() || process.argv.includes('--copia');
/** Um cenário que se desfaz inteiro, com várias pessoas dentro. */
async function cenario(grupo, nome, fn) {
  await db.query('SAVEPOINT cena');
  try {
    await fn();
  } catch (e) {
    check(grupo, nome, false, `${e.message}${e.where ? ` | ${e.where.slice(0, 200)}` : ''}`);
  }
  await db.query('ROLLBACK TO SAVEPOINT cena').catch(() => undefined);
  await limparClaims();
}
const colunas = (o) => Object.keys(o);
const valores = (o) => Object.values(o).map((v) => (v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify(v) : v));
const incluir = async (tabela, linha) => um(
  `INSERT INTO public.${tabela} (${colunas(linha).join(', ')}) VALUES (${colunas(linha).map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, valores(linha));
/** O que o aplicativo manda: a linha inteira, "incluir ou atualizar" pela chave. */
const enviarDoApp = async (tabela, linha) => um(
  `INSERT INTO public.${tabela} (${colunas(linha).join(', ')}) VALUES (${colunas(linha).map((_, i) => `$${i + 1}`).join(', ')})
   ON CONFLICT (id) DO UPDATE SET ${colunas(linha).map((c) => `${c} = EXCLUDED.${c}`).join(', ')} RETURNING *`, valores(linha));

await db.connect();
console.log(`Banco: ${ondeMexe()}\n`);
await db.query('BEGIN');

try {
  // ==================================================================
  // 0. Estrutura
  // ==================================================================
  const G0 = 'Estrutura';
  const semIndice = await rows(`
    SELECT k.relname || '.' || a.attname AS coluna
      FROM pg_constraint x JOIN pg_class k ON k.oid = x.conrelid JOIN pg_namespace n ON n.oid = k.relnamespace
      JOIN pg_attribute a ON a.attrelid = x.conrelid AND a.attnum = x.conkey[1]
     WHERE x.contype = 'f' AND n.nspname = 'public'
       AND x.confrelid IN ('public.pacientes'::regclass, 'public.agendamentos'::regclass, 'public.paciente_tratamentos'::regclass, 'public.orcamentos'::regclass)
       AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = x.conrelid AND i.indkey[0] = x.conkey[1])
     ORDER BY 1`);
  check(G0, 'toda ligação com paciente, consulta, tratamento e orçamento tem índice', semIndice.length === 0, semIndice.map((r) => r.coluna).join(', '));
  const internas = ['prontuario_autor', 'nome_de_quem_fez', 'prontuario_proteger', 'prontuario_guardar_versao', 'json_sem_imagem', 'agendamentos_conferir_pagamento', 'debitos_conferir',
    'debitos_acertar_origem', 'comissao_acertar', 'comissao_da_consulta', 'comissao_do_debito', 'comissao_do_tratamento', 'comissao_do_orcamento', 'comissoes_lancamentos_conferir',
    'agendamentos_conferir_horario', 'agendamentos_remarcado', 'google_enfileirar_vinculo', 'backup_tabelas', 'backup_fotografar', 'backup_devolver',
    'agendamentos_conferir_exclusao', 'orcamento_aprovado_proteger', 'orcamento_recusado_limpar', 'documento_emitido_proteger', 'agenda_minutos', 'agenda_ocupa',
    'numero_possivel', 'formas_fecham', 'consulta_cobra', 'consulta_guarda', 'cobranca_que_vale', 'debitos_caber', 'orcamento_itens_proteger', 'orcamento_levar_valores', 'tratamento_do_item',
    'tratamento_com_desconto', 'comissao_dos_concluidos', 'comissao_descartar', 'recebido_registrar_mudanca', 'lancamentos_meta_do_financeiro', 'lancamentos_meta_para_colunas', 'despesas_liquido_da_versao_antiga',
    'fuso_do_estado', 'clinicas_fuso_do_estado', 'registro_fica_na_rede', 'numero_da_sequencia', 'profissional_administra', 'lembretes_agenda_conferir', 'google_enfileirar_agendamento', 'chamadas_preparar'];
  const soltas = await rows(`
    SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = ANY ($1) AND has_function_privilege('authenticated', p.oid, 'EXECUTE')`, [internas]);
  const existem = await um(`SELECT count(DISTINCT p.proname)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY ($1)`, [internas]);
  check(G0, 'função interna não é chamável pela API', soltas.length === 0 && existem.n === internas.length, { soltas, existem, esperadas: internas.length });
  // agendamentos nasceu à mão, antes das migrations: num banco antigo o tipo da duração pode ser outro.
  await cenario(G0, 'a duração da consulta serve em qualquer tipo de número', async () => {
    const minutos = await um(`SELECT ARRAY[public.agenda_minutos(40::smallint), public.agenda_minutos(40), public.agenda_minutos(40::bigint), public.agenda_minutos(40::numeric), public.agenda_minutos(40::real),
      public.agenda_minutos(40::float8), public.agenda_minutos(NULL), public.agenda_minutos(2), public.agenda_minutos(9000)] AS m`);
    check(G0, 'a duração da consulta serve em qualquer tipo de número', minutos.m.join() === '40,40,40,40,40,40,60,60,720', minutos);
  });

  // ==================================================================
  // 1. Personagens
  // ==================================================================
  const marca = crypto.randomBytes(4).toString('hex');
  async function criarPessoa(nome, nivel) {
    const id = crypto.randomUUID();
    const email = `regras-${nome.split(' ')[0].toLowerCase()}-${marca}@ortus.invalid`;
    await db.query(`INSERT INTO auth.users (id, instance_id, aud, role, email) VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2)`, [id, email]);
    let prof = await um(`SELECT id FROM public.profissionais WHERE user_id = $1`, [id]);
    if (prof) await db.query(`UPDATE public.profissionais SET nome = $2, nivel_acesso = $3 WHERE id = $1`, [prof.id, nome, nivel]);
    else prof = await um(`INSERT INTO public.profissionais (user_id, nome, cargo, nivel_acesso) VALUES ($1, $2, 'Dentista', $3) RETURNING id`, [id, nome, nivel]);
    return { sub: id, email, nome, prof: Number(prof.id) };
  }
  const rede = await um(`INSERT INTO public.redes (nome) VALUES ($1) RETURNING id`, [`Regras ${marca}`]);
  const outraRede = await um(`INSERT INTO public.redes (nome) VALUES ($1) RETURNING id`, [`Regras fora ${marca}`]);
  const criarClinica = async (nome, r) => Number((await um(`INSERT INTO public.clinicas (nome, rede_id) VALUES ($1, $2) RETURNING id`, [`${nome} ${marca}`, r.id])).id);
  const matriz = await criarClinica('Matriz', rede);
  const filial = await criarClinica('Filial', rede);
  const alheia = await criarClinica('Alheia', outraRede);

  const ana = await criarPessoa('Ana Administradora', 'admin');
  const davi = await criarPessoa('Davi Dentista', 'comum');
  const rita = await criarPessoa('Rita Recepção', 'comum');
  const fabio = await criarPessoa('Fábio Financeiro', 'comum');
  const otto = await criarPessoa('Otto de Fora', 'admin');
  const modulos = {
    [davi.prof]: ['agenda', 'ficha_paciente', 'orcamentos'],
    [rita.prof]: ['agenda', 'ficha_paciente', 'orcamentos'],
    [fabio.prof]: ['financeiro', 'inteligencia'],
  };
  for (const [pessoa, clinica] of [[ana, matriz], [ana, filial], [davi, matriz], [davi, filial], [rita, matriz], [fabio, matriz], [otto, alheia]]) {
    await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [pessoa.prof, clinica]);
    for (const m of modulos[pessoa.prof] || []) {
      await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, true)
                      ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = true`, [pessoa.prof, clinica, m]);
    }
  }
  const criarPaciente = async (nome, clinica) => (await um(`INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ($1, '11999990000', $2) RETURNING id`, [nome, clinica])).id;
  const paula = await criarPaciente('Paula Paciente', matriz);
  const joao = await criarPaciente('João Paciente', matriz);
  const olga = await criarPaciente('Olga de Fora', alheia);

  // ==================================================================
  // 2. Prontuário: quem assina
  // ==================================================================
  const G1 = 'Prontuário: autoria';
  await cenario(G1, 'autoria', async () => {
    const e = await como(davi, () => incluir('paciente_evolucoes', {
      paciente_id: paula, texto: 'Dor no 16', data: '2026-12-20', profissional_nome: 'Dr(a).', autor_user_id: ana.sub, criado_em: '2030-01-01T00:00:00Z', registrado_em: '2020-01-01T00:00:00Z',
    }), manter);
    const agora = await um(`SELECT now() AS t`);
    check(G1, 'nome, conta e hora são do banco, não da tela', !e.erro && e.profissional_nome === davi.nome && num(e.profissional_id) === davi.prof && e.autor_user_id === davi.sub
      && +new Date(e.criado_em) === +new Date(agora.t) && +new Date(e.registrado_em) === +new Date(agora.t), e);
    const off = await como(davi, () => enviarDoApp('paciente_evolucoes', { id: crypto.randomUUID(), paciente_id: paula, texto: 'Sem internet', data: '2026-12-19', profissional_nome: davi.nome, criado_em: '2026-12-19T13:00:00Z' }), manter);
    check(G1, 'gravada sem internet mantém a hora em que foi escrita e mostra quando chegou', !off.erro && +new Date(off.criado_em) === Date.parse('2026-12-19T13:00:00Z') && +new Date(off.registrado_em) === +new Date(agora.t), off);
    const outra = await como(rita, () => enviarDoApp('paciente_evolucoes', { id: crypto.randomUUID(), paciente_id: paula, texto: 'Do Davi', data: '2026-12-19', profissional_id: davi.prof, profissional_nome: davi.nome }), manter);
    check(G1, 'enviada pela conta de outra pessoa continua de quem escreveu e diz quem enviou', !outra.erro && num(outra.profissional_id) === davi.prof
      && outra.profissional_nome === `${davi.nome} (enviado por ${rita.nome})` && outra.autor_user_id === rita.sub, outra);
    const antiga = await como(rita, () => enviarDoApp('paciente_evolucoes', { id: crypto.randomUUID(), paciente_id: paula, texto: 'Do Davi, aplicativo antigo', data: '2026-12-19', profissional_nome: davi.nome }), manter);
    check(G1, 'aplicativo antigo, que só manda o nome, dá no mesmo', !antiga.erro && num(antiga.profissional_id) === davi.prof && /enviado por/.test(antiga.profissional_nome), antiga);
    const deFora = await como(davi, () => incluir('paciente_evolucoes', { paciente_id: paula, texto: 'x', data: '2026-12-20', profissional_id: otto.prof }), manter);
    check(G1, 'profissional de outra rede não empresta o nome', !deFora.erro && num(deFora.profissional_id) === davi.prof && deFora.profissional_nome === davi.nome, deFora);
    await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    const link = await incluir('paciente_anamneses', { paciente_id: paula, respostas: { q1: 'sim' }, preenchido_por: 'paciente' });
    await limparClaims();
    check(G1, 'anamnese respondida pelo link não ganha autor da equipe', link.autor_user_id === null && link.profissional_id === null && link.registrado_em !== null, link);
  });

  // ==================================================================
  // 3. Prontuário: não muda, cancela
  // ==================================================================
  const G2 = 'Prontuário: evolução e anamnese';
  await cenario(G2, 'imutável', async () => {
    const e = await como(davi, () => incluir('paciente_evolucoes', { paciente_id: paula, texto: 'Original', data: '2026-12-20' }), manter);
    const linhaDoApp = { id: e.id, paciente_id: paula, legacy_id: null, texto: 'Original', data: '2026-12-20', profissional_nome: davi.nome, criado_em: e.criado_em };
    const mudar = await como(davi, () => rows(`UPDATE public.paciente_evolucoes SET texto = 'Outro' WHERE id = $1`, [e.id]));
    check(G2, 'o texto da evolução não muda', mudar.codigo === 'P0001' && mudar.dica === 'evolucao_imutavel', mudar);
    const pessoa = await como(rita, () => um(`UPDATE public.paciente_evolucoes SET profissional_nome = 'Outra', autor_user_id = $2 WHERE id = $1 RETURNING *`, [e.id, rita.sub]), manter);
    check(G2, 'a autoria não troca de mão', pessoa.profissional_nome === davi.nome && pessoa.autor_user_id === davi.sub, pessoa);
    const reenvio = await como(rita, () => enviarDoApp('paciente_evolucoes', linhaDoApp), manter);
    const versoes = async () => rows(`SELECT motivo, autor_nome, versao FROM public.prontuario_versoes WHERE linha_id = $1 ORDER BY criado_em`, [e.id]);
    check(G2, 'reenvio igual do aplicativo passa e não cria versão', !reenvio.erro && (await versoes()).length === 0, reenvio);
    const apagar = await como(davi, () => rows(`DELETE FROM public.paciente_evolucoes WHERE id = $1`, [e.id]));
    check(G2, 'apagar evolução é recusado com a saída certa', apagar.codigo === 'P0001' && apagar.dica === 'cancele_em_vez_de_apagar', apagar);
    const semMotivo = await como(davi, () => rows(`UPDATE public.paciente_evolucoes SET cancelado_em = now(), cancelado_motivo = '  ' WHERE id = $1`, [e.id]));
    check(G2, 'cancelar exige o motivo', semMotivo.dica === 'motivo_obrigatorio', semMotivo);
    const cancelada = await como(rita, () => um(`UPDATE public.paciente_evolucoes SET cancelado_em = '2031-01-01', cancelado_motivo = 'Paciente errado' WHERE id = $1 RETURNING *`, [e.id]), manter);
    const v = await versoes();
    check(G2, 'cancelada: texto intacto, nome de quem cancelou, hora do banco e histórico', !cancelada.erro && cancelada.texto === 'Original' && cancelada.cancelado_por_nome === rita.nome
      && +new Date(cancelada.cancelado_em) <= Date.now() + 1000 && v.length === 1 && v[0].motivo === 'cancelamento' && v[0].autor_nome === rita.nome, { cancelada, v });
    await como(davi, () => enviarDoApp('paciente_evolucoes', { ...linhaDoApp, cancelado_em: null, cancelado_motivo: null }), manter);
    check(G2, 'cópia antiga reenviada não desfaz o cancelamento', (await um(`SELECT cancelado_em IS NOT NULL AND cancelado_motivo = 'Paciente errado' AS ok FROM public.paciente_evolucoes WHERE id = $1`, [e.id])).ok === true);
    const compl = await como(davi, () => incluir('paciente_evolucoes', { paciente_id: paula, texto: 'Complemento', data: '2026-12-21', complemento_de: e.id }), manter);
    const complErrado = await como(davi, () => incluir('paciente_evolucoes', { paciente_id: joao, texto: 'Complemento', data: '2026-12-21', complemento_de: e.id }));
    check(G2, 'complemento só no mesmo paciente', !compl.erro && complErrado.dica === 'outro_paciente', { compl, complErrado });

    const a = await como(davi, () => incluir('paciente_anamneses', { paciente_id: paula, respostas: { alergia: 'não' }, data: '2026-12-20' }), manter);
    await como(rita, () => rows(`UPDATE public.paciente_anamneses SET respostas = '{"alergia":"penicilina"}', atualizado_em = now() WHERE id = $1`, [a.id]), manter);
    const va = await um(`SELECT motivo, versao, autor_nome FROM public.prontuario_versoes WHERE linha_id = $1`, [a.id]);
    const quemMudou = (await um(`SELECT editado_por_nome FROM public.paciente_anamneses WHERE id = $1`, [a.id])).editado_por_nome;
    check(G2, 'anamnese corrigida guarda a resposta de antes e quem mudou', va?.motivo === 'edicao' && va.versao.respostas.alergia === 'não' && va.autor_nome === rita.nome && quemMudou === rita.nome, { va, quemMudou });
    const forjado = await como(davi, () => um(`UPDATE public.paciente_anamneses SET editado_por_nome = 'Outra pessoa' WHERE id = $1 RETURNING editado_por_nome`, [a.id]));
    const doApp = await como(davi, () => um(`UPDATE public.paciente_anamneses SET respostas = '{"alergia":"látex"}', editado_por_nome = $2 WHERE id = $1 RETURNING editado_por_nome`, [a.id, ana.nome]));
    check(G2, 'quem corrigiu é do banco; enviada pela conta de outra pessoa, diz as duas', forjado.editado_por_nome === rita.nome && doApp.editado_por_nome === `${ana.nome} (enviado por ${davi.nome})`, { forjado, doApp });
    const apagarA = await como(davi, () => rows(`DELETE FROM public.paciente_anamneses WHERE id = $1`, [a.id]));
    await como(davi, () => rows(`UPDATE public.paciente_anamneses SET cancelado_em = now(), cancelado_motivo = 'Refeita' WHERE id = $1`, [a.id]), manter);
    const mudarA = await como(davi, () => rows(`UPDATE public.paciente_anamneses SET respostas = '{}' WHERE id = $1`, [a.id]));
    check(G2, 'anamnese não se apaga; cancelada, não muda mais', apagarA.dica === 'cancele_em_vez_de_apagar' && mudarA.dica === 'anamnese_cancelada', { apagarA, mudarA });
    const semModulo = await como(fabio, () => rows(`SELECT 1 FROM public.paciente_evolucoes WHERE paciente_id = $1`, [paula]));
    check(G2, 'quem não tem a ficha não lê evolução', !semModulo.erro && semModulo.length === 0, semModulo);

    const excluir = await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1 RETURNING id`, [paula]), manter);
    const sobra = await um(`SELECT (SELECT count(*) FROM public.paciente_evolucoes WHERE paciente_id = $1)::int + (SELECT count(*) FROM public.paciente_anamneses WHERE paciente_id = $1)::int
      + (SELECT count(*) FROM public.prontuario_versoes WHERE paciente_id = $1)::int AS n`, [paula]);
    check(G2, 'excluir o paciente continua levando o prontuário inteiro', !excluir.erro && excluir.length === 1 && sobra.n === 0, { excluir, sobra });
  });

  // ==================================================================
  // 4. Histórico da ficha, dos documentos e dos tratamentos
  // ==================================================================
  const G3 = 'Prontuário: histórico';
  await cenario(G3, 'histórico', async () => {
    const foto = `data:image/png;base64,${'A'.repeat(4000)}==`;
    await db.query(`UPDATE public.pacientes SET ficha_medica = $2 WHERE id = $1`, [paula, JSON.stringify({ texto_livre: 'um "data:image/ solto', hof_fotos: [{ id: 'f1', dataUrl: foto }] })]);
    await db.query(`DELETE FROM public.prontuario_versoes WHERE paciente_id = $1`, [paula]);
    const gravar = (quem, texto) => como(quem, () => rows(`UPDATE public.pacientes SET ficha_medica = jsonb_set(ficha_medica, '{texto_livre}', to_jsonb($2::text)) WHERE id = $1`, [paula, texto]), manter);
    const versoes = () => rows(`SELECT versao, autor_nome FROM public.prontuario_versoes WHERE tabela = 'pacientes' AND linha_id = $1 ORDER BY criado_em, autor_nome`, [paula]);
    const r1 = await gravar(davi, 'dois');
    await gravar(davi, 'três');
    let v = await versoes();
    check(G3, 'ficha: guarda como estava antes da primeira mudança da pessoa, e não a cada salvamento', !r1.erro && v.length === 1 && v[0].versao.ficha_medica.texto_livre === 'um "data:image/ solto', { r1, v });
    check(G3, 'ficha: a foto embutida vira uma marca na versão', v[0]?.versao.ficha_medica.hof_fotos[0].dataUrl === '[imagem]', JSON.stringify(v).slice(0, 300));
    await gravar(rita, 'quatro');
    v = await versoes();
    check(G3, 'ficha: outra pessoa tem a versão dela', v.length === 2 && v.some((x) => x.autor_nome === rita.nome && x.versao.ficha_medica.texto_livre === 'três'), v.map((x) => x.autor_nome));
    await db.query(`UPDATE public.prontuario_versoes SET criado_em = now() - interval '16 minutes' WHERE linha_id = $1`, [paula]);
    await gravar(davi, 'cinco');
    check(G3, 'ficha: depois de 15 minutos guarda de novo', (await versoes()).length === 3);
    await como(davi, () => rows(`UPDATE public.pacientes SET telefone = '1' WHERE id = $1`, [paula]), manter);
    check(G3, 'mudar o telefone não cria versão da ficha', (await versoes()).length === 3);

    const doc = await como(davi, () => incluir('paciente_documentos', { paciente_id: paula, nome: 'Receita', tipo: 'receita', meta: { conteudo: 'Uso interno: …', emitido: true } }), manter);
    check(G3, 'documento emitido cabe no registro com o conteúdo em meta', !doc.erro && doc.meta.conteudo.startsWith('Uso'), doc);
    await como(davi, () => rows(`DELETE FROM public.paciente_documentos WHERE id = $1`, [doc.id]), manter);
    const vd = await um(`SELECT motivo, versao FROM public.prontuario_versoes WHERE linha_id = $1`, [doc.id]);
    check(G3, 'documento apagado deixa a cópia no histórico', vd?.motivo === 'exclusao' && vd.versao.meta.conteudo.startsWith('Uso'), vd || {});
    const t = await como(davi, () => incluir('paciente_tratamentos', { paciente_id: paula, clinica_id: matriz, procedimento: 'Canal', valor: 900, status: 'planejado' }), manter);
    await como(rita, () => rows(`UPDATE public.paciente_tratamentos SET valor = 800 WHERE id = $1`, [t.id]), manter);
    const vt = await um(`SELECT versao, autor_nome FROM public.prontuario_versoes WHERE linha_id = $1`, [t.id]);
    check(G3, 'tratamento alterado guarda o valor de antes', num(vt?.versao.valor) === 900 && vt.autor_nome === rita.nome, vt || {});

    const le = async (quem) => como(quem, () => rows(`SELECT id FROM public.prontuario_versoes WHERE paciente_id = $1`, [paula]));
    const [doDavi, doFabio, doOtto] = [await le(davi), await le(fabio), await le(otto)];
    check(G3, 'histórico só para quem tem a ficha na clínica do paciente', doDavi.length === 5 && doFabio.length === 0 && doOtto.length === 0, [doDavi.length, doFabio.length, doOtto.length]);
    const mexer = await Promise.resolve(como(ana, () => rows(`UPDATE public.prontuario_versoes SET autor_nome = 'x'`)));
    const apagar = await como(ana, () => rows(`DELETE FROM public.prontuario_versoes`));
    const forjar = await como(ana, () => rows(`INSERT INTO public.prontuario_versoes (tabela, linha_id, paciente_id, motivo, versao) VALUES ('pacientes', 'x', $1, 'edicao', '{}')`, [paula]));
    check(G3, 'nem o administrador altera, apaga ou cria histórico', [mexer, apagar, forjar].every((r) => r.codigo === '42501'), { mexer, apagar, forjar });
  });

  await cenario(G3, 'documento emitido', async () => {
    const emitir = (quem, extra = {}) => como(quem, () => incluir('paciente_documentos', { paciente_id: paula, nome: 'Receita', tipo: 'ortus/receita', meta: { texto: 'Uso oral', emitido_por: 'Outra pessoa', emitido_em: '2020-01-01' }, ...extra }), manter);
    const doc = await emitir(davi);
    check(G3, 'documento emitido leva quem emitiu e a hora do banco', !doc.erro && doc.meta.emitido_por === `Outra pessoa (enviado por ${davi.nome})` && Date.parse(doc.meta.emitido_em) > Date.parse('2026-01-01') && doc.meta.texto === 'Uso oral', doc);
    const recusas = [
      await como(davi, () => rows(`UPDATE public.paciente_documentos SET meta = '{"texto":"outro"}' WHERE id = $1`, [doc.id])),
      await como(davi, () => rows(`UPDATE public.paciente_documentos SET nome = 'Outro' WHERE id = $1`, [doc.id])),
      await como(ana, () => rows(`DELETE FROM public.paciente_documentos WHERE id = $1`, [doc.id])),
      await como(davi, () => rows(`UPDATE public.paciente_documentos SET cancelado_em = now(), cancelado_motivo = ' ' WHERE id = $1`, [doc.id])),
    ];
    check(G3, 'documento emitido não muda, não se apaga (nem pelo administrador) e só se cancela com motivo', recusas.map((r) => r.dica).join() === 'documento_imutavel,documento_imutavel,cancele_em_vez_de_apagar,motivo_obrigatorio', recusas);
    const cancelado = await como(rita, () => um(`UPDATE public.paciente_documentos SET cancelado_em = now(), cancelado_motivo = 'Dose errada' WHERE id = $1 RETURNING *`, [doc.id]), manter);
    const { updated_at: _u, ...copia } = doc;
    const reenvio = await como(davi, () => enviarDoApp('paciente_documentos', { ...copia, cancelado_em: null, cancelado_motivo: null }), manter);
    const v = await um(`SELECT motivo FROM public.prontuario_versoes WHERE linha_id = $1`, [doc.id]);
    check(G3, 'cancelado, guarda quem e por quê, entra no histórico, e a cópia antiga do aplicativo não o traz de volta', cancelado.cancelado_por_nome === rita.nome && !reenvio.erro && reenvio.cancelado_motivo === 'Dose errada' && v?.motivo === 'cancelamento', { cancelado, reenvio, v });
    // Emitido e cancelado antes de a internet voltar: o aplicativo manda as duas coisas numa linha só.
    const semInternet = (extra) => como(davi, () => enviarDoApp('paciente_documentos', { id: crypto.randomUUID(), paciente_id: paula, nome: 'Receita', tipo: 'ortus/receita', meta: { texto: 'Uso oral' },
      cancelado_em: '2031-01-01T00:00:00Z', cancelado_por_nome: null, cancelado_motivo: null, ...extra }), manter);
    const [comMotivo, semMotivo, deOutra] = [await semInternet({ cancelado_motivo: ' Dose errada ' }), await semInternet({}), await semInternet({ cancelado_motivo: 'x', cancelado_por_nome: rita.nome })];
    check(G3, 'emitido e cancelado sem internet chega cancelado, com o motivo, quem cancelou e a hora do banco; sem motivo, vale o documento',
      comMotivo.cancelado_motivo === 'Dose errada' && comMotivo.cancelado_por_nome === davi.nome && +new Date(comMotivo.cancelado_em) <= Date.now() + 1000
        && !semMotivo.erro && semMotivo.cancelado_em === null && deOutra.cancelado_por_nome === `${rita.nome} (enviado por ${davi.nome})`, { comMotivo, semMotivo, deOutra });
    const arquivo = await como(davi, () => incluir('paciente_documentos', { paciente_id: paula, nome: 'raio-x.png', tipo: 'image/png' }), manter);
    const virar = await como(davi, () => rows(`UPDATE public.paciente_documentos SET tipo = 'ortus/receita' WHERE id = $1`, [arquivo.id]));
    const sai = await como(davi, () => rows(`DELETE FROM public.paciente_documentos WHERE id = $1 RETURNING id`, [arquivo.id]));
    check(G3, 'arquivo enviado continua podendo ser excluído, e não vira documento emitido', !sai.erro && sai.length === 1 && virar.dica === 'documento_imutavel', { sai, virar });
  });

  // ==================================================================
  // 5. Ficha gravada por partes
  // ==================================================================
  const G4 = 'Ficha gravada por partes';
  await cenario(G4, 'ficha_mesclar', async () => {
    const mesclar = (quem, alt, p = paula) => como(quem, async () => (await um(`SELECT public.ficha_mesclar($1, $2::jsonb) AS r`, [p, JSON.stringify(alt)])).r, manter);
    await mesclar(davi, [{ caminho: ['odontograma', '16'], valor: { cond: 'coroa', faces: {} }, esperado: null }, { caminho: ['condicoes'], incluir: ['Diabetes'] }]);
    const r = await mesclar(rita, [{ caminho: ['odontograma', '26'], valor: { cond: 'ausente', faces: {} }, esperado: null }, { caminho: ['condicoes'], incluir: ['Hipertensão', 'diabetes '] }]);
    check(G4, 'duas pessoas em dentes e condições diferentes: fica o trabalho das duas', !r.erro && r.ficha.odontograma['16'].cond === 'coroa' && r.ficha.odontograma['26'].cond === 'ausente'
      && JSON.stringify(r.ficha.condicoes) === JSON.stringify(['Diabetes', 'Hipertensão']) && r.conflitos.length === 0, r);
    const c = await mesclar(rita, [{ caminho: ['odontograma', '16'], valor: { cond: 'ausente', faces: {} }, esperado: null }]);
    check(G4, 'o mesmo dente mudado pelas duas volta como conflito e não grava por cima', !c.erro && c.conflitos.length === 1 && c.ficha.odontograma['16'].cond === 'coroa', c);
    await mesclar(davi, [{ caminho: ['marcacoes_hof', { id: 'a' }], valor: { id: 'a', x: 1 } }]);
    await mesclar(rita, [{ caminho: ['marcacoes_hof', { id: 'b' }], valor: { id: 'b', x: 2 } }]);
    const h = await mesclar(davi, [{ caminho: ['marcacoes_hof', { id: 'a' }], valor: { id: 'a', x: 9 } }, { caminho: ['odontograma', '16'], remover: true }]);
    check(G4, 'item de lista entra, muda e sai pelo id', !h.erro && h.ficha.marcacoes_hof.map((m) => `${m.id}${m.x}`).join() === 'a9,b2' && !('16' in h.ficha.odontograma), h);
    const invalida = await mesclar(davi, [{ caminho: ['qualquer'], valor: 1 }]);
    const deFora = await mesclar(otto, [{ caminho: ['texto_livre'], valor: 'x' }]);
    const semModulo = await mesclar(fabio, [{ caminho: ['texto_livre'], valor: 'x' }]);
    check(G4, 'parte desconhecida, outra clínica e quem não tem a ficha são recusados', invalida.codigo === '22023' && deFora.dica === 'ficha_sem_acesso' && Boolean(semModulo.erro), { invalida, deFora, semModulo });
  });
  await cenario(G4, 'formatos', async () => {
    // Os mesmos casos de testes/ficha.test.mjs: a tela, o aplicativo e o banco têm de juntar do mesmo jeito.
    const casos = JSON.parse(fs.readFileSync(new URL('../testes/ficha-mescla-casos.json', import.meta.url), 'utf8'));
    const mesclar = async (ficha, alteracoes) => {
      await db.query(`UPDATE public.pacientes SET ficha_medica = $2::jsonb WHERE id = $1`, [joao, JSON.stringify(ficha)]);
      return como(davi, async () => (await um(`SELECT public.ficha_mesclar($1, $2::jsonb) AS r, (public.ficha_mesclar($1, $2::jsonb) IS NOT NULL) AS de_novo`, [joao, JSON.stringify(alteracoes)])).r);
    };
    const diferentes = [];
    for (const caso of casos) {
      const r = await mesclar(caso.ficha, caso.alteracoes);
      const igual = !r.erro && (await um(`SELECT $1::jsonb = $2::jsonb AND $3::jsonb = $4::jsonb AS ok`, [JSON.stringify(r.ficha), JSON.stringify(caso.resultado), JSON.stringify(r.conflitos), JSON.stringify(caso.conflitos)])).ok;
      if (!igual) diferentes.push(`${caso.nome}: ${r.erro || JSON.stringify(r)}`);
    }
    check(G4, `os ${casos.length} casos de mescla da tela dão o mesmo resultado no banco`, casos.length > 10 && diferentes.length === 0, diferentes.join(' | '));
    const tortas = [];
    for (const ficha of ['texto solto', ['lista'], 7, true, null]) { const r = await mesclar(ficha, [{ caminho: ['odontograma', '16'], valor: { cond: 'coroa', faces: {} } }, { caminho: ['condicoes'], incluir: ['Diabetes'] }]); if (r.erro || r.ficha.odontograma?.['16']?.cond !== 'coroa' || r.ficha.condicoes?.[0] !== 'Diabetes') tortas.push(r); }
    check(G4, 'ficha antiga que não é um objeto não trava a gravação', tortas.length === 0, tortas);
  });

  // ==================================================================
  // 6. Consulta: vínculo e dia do pagamento
  // ==================================================================
  const G5 = 'Consulta: pagamento e vínculos';
  const hora = (dias, h, m = 0) => { const d = new Date(Date.now() + dias * 86_400_000); d.setUTCHours(h, m, 0, 0); return d.toISOString(); };
  const consulta = (extra = {}) => ({ paciente_id: paula, clinica_id: matriz, profissional_id: davi.prof, data_hora: hora(10, 12), duracao_minutos: 30, procedimento: 'Limpeza', status: 'agendado', valor: 200, valor_final: 200, ...extra });
  await cenario(G5, 'pagamento', async () => {
    const c = await como(rita, () => incluir('agendamentos', consulta()), manter);
    const conc = await como(rita, () => um(`UPDATE public.agendamentos SET status = 'concluido' WHERE id = $1 RETURNING *`, [c.id]), manter);
    const agora = await um(`SELECT now() AS t`);
    check(G5, 'concluir sem dizer o dia usa o de hoje', +new Date(conc.data_pagamento) === +new Date(agora.t), conc);
    const atrasada = await como(rita, () => um(`UPDATE public.agendamentos SET status = 'agendado', observacoes = 'x' WHERE id = $1 RETURNING *`, [c.id]));
    check(G5, 'tela atrasada não apaga um recebimento', atrasada.dica === 'consulta_ja_recebida', atrasada);
    const { created_at: _c, updated_at: _u, ...copia } = await um(`SELECT * FROM public.agendamentos WHERE id = $1`, [c.id]);
    const antigo = await como(rita, () => enviarDoApp('agendamentos', { ...copia, status: 'agendado', data_pagamento: null, valor_liquido: null, formas: null }));
    const intacta = await um(`SELECT status, data_pagamento FROM public.agendamentos WHERE id = $1`, [c.id]);
    check(G5, 'computador com a cópia velha não apaga um recebimento', antigo.dica === 'consulta_ja_recebida' && intacta.status === 'concluido' && intacta.data_pagamento !== null, { antigo, intacta });
    const informado = await como(rita, () => um(`UPDATE public.agendamentos SET status = 'agendado', estornado_em = clock_timestamp(), estorno_motivo = 'Reaberta' WHERE id = $1 RETURNING *`, [c.id]), manter);
    check(G5, 'reabrir guarda quem reabriu', informado.estornado_por_nome === rita.nome && informado.estorno_motivo === 'Reaberta', informado);
    check(G5, 'consulta reaberta não guarda pagamento', informado.data_pagamento === null && informado.valor_liquido === null && informado.formas === null, informado);
    const dia = await como(rita, () => um(`UPDATE public.agendamentos SET status = 'concluido', data_pagamento = '2026-12-01T15:00:00Z', valor_liquido = 190, formas = '[{"valor":200,"valor_liquido":190}]' WHERE id = $1 RETURNING *`, [c.id]), manter);
    check(G5, 'o dia informado pela tela vale', +new Date(dia.data_pagamento) === Date.parse('2026-12-01T15:00:00Z') && num(dia.valor_liquido) === 190, dia);
    const passada = await como(rita, () => incluir('agendamentos', consulta({ data_hora: '2026-11-05T13:00:00Z', status: 'concluido' })), manter);
    check(G5, 'consulta antiga lançada já concluída entra no dia dela', +new Date(passada.data_pagamento) === Date.parse('2026-11-05T13:00:00Z'), passada);
    const tJoao = await incluir('paciente_tratamentos', { paciente_id: joao, clinica_id: matriz, procedimento: 'Canal', valor: 100 });
    const errado = await como(rita, () => incluir('agendamentos', consulta({ data_hora: hora(11, 12), tratamento_id: tJoao.id })));
    check(G5, 'tratamento de outro paciente é recusado', errado.dica === 'outro_paciente', errado);
    const tPaula = await incluir('paciente_tratamentos', { paciente_id: paula, clinica_id: matriz, procedimento: 'Canal', valor: 100 });
    await db.query(`DELETE FROM public.paciente_tratamentos WHERE id = $1`, [tPaula.id]);
    const chegou = await como(rita, () => enviarDoApp('agendamentos', { id: -501, ...consulta({ data_hora: hora(11, 15), tratamento_id: tPaula.id }) }), manter);
    check(G5, 'tratamento apagado enquanto o computador estava sem internet não segura a consulta', !chegou.erro && chegou.tratamento_id === null, chegou);
  });
  await cenario(G5, 'quem desfez', async () => {
    const c = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-1, 12) })), manter);
    const desfazer = (quem, extra = '') => como(quem, () => um(`UPDATE public.agendamentos SET status = 'fiado', estornado_em = clock_timestamp(), estorno_motivo = 'x' ${extra} WHERE id = $1 RETURNING estornado_por_nome`, [c.id]), manter);
    const primeira = await desfazer(rita);
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 200 WHERE id = $1`, [c.id]), manter);
    const segunda = await desfazer(ana);
    check(G5, 'desfeita de novo por outra pessoa, fica o nome dela, sem o de quem desfez antes', primeira.estornado_por_nome === rita.nome && segunda.estornado_por_nome === ana.nome, { primeira, segunda });
  });
  await cenario(G5, 'cobrança em Débitos', async () => {
    const c = await como(rita, () => incluir('agendamentos', consulta({ data_hora: hora(-1, 15) })), manter);
    const d = await como(rita, async () => num((await um(`SELECT public.consulta_virar_debito($1) AS r`, [c.id])).r), manter);
    const reabrir = await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'agendado', estornado_em = now() WHERE id = $1`, [c.id]));
    const excluir = await como(ana, () => rows(`DELETE FROM public.agendamentos WHERE id = $1`, [c.id]));
    check(G5, 'consulta com o valor em Débitos não reabre nem se exclui, nem pelo administrador', reabrir.dica === 'consulta_com_debito' && excluir.dica === 'consulta_com_debito', { reabrir, excluir });
    check(G5, 'e a frase, com as duas telas onde se resolve, é a mesma do site', reabrir.erro === excluir.erro && fs.readFileSync(new URL('../lib/debitosPaciente.ts', import.meta.url), 'utf8').includes(`'${excluir.erro}'`), excluir);
    const outrasTelas = {};
    for (const [nome, sql] of Object.entries({
      receber: `status = 'concluido', valor_liquido = 200, data_pagamento = now(), formas = '[{"valor":200,"valor_liquido":200}]'`, 'receber pela versão antiga': `valor_liquido = NULL, data_pagamento = now()`,
      'deixar em aberto': `status = 'fiado', estornado_em = clock_timestamp()`, 'mudar o preço': `valor = 250, valor_final = 250`, 'trocar o paciente': `paciente_id = '${joao}'`,
    })) outrasTelas[nome] = await como(rita, () => rows(`UPDATE public.agendamentos SET ${sql} WHERE id = $1 RETURNING id`, [c.id]));
    check(G5, 'com o valor em Débitos, a consulta não se recebe, não fica em aberto, não muda de preço nem de paciente', Object.values(outrasTelas).every((r) => r.dica === 'consulta_com_debito'), outrasTelas);
    const livre = await como(rita, () => rows(`UPDATE public.agendamentos SET observacoes = 'Trazer exame', procedimento = 'Limpeza e flúor' WHERE id = $1 RETURNING id`, [c.id]));
    check(G5, 'o que não é dinheiro continua mudando', livre.length === 1, livre);
    await como(rita, () => rows(`UPDATE public.paciente_debitos SET status = 'cancelado', cancelado_motivo = 'x' WHERE id = $1`, [d]), manter);
    const agora = await como(ana, () => rows(`DELETE FROM public.agendamentos WHERE id = $1 RETURNING id`, [c.id]));
    check(G5, 'cancelada a cobrança, a consulta se exclui', !agora.erro && agora.length === 1, agora);
    await como(rita, () => incluir('paciente_debitos', { paciente_id: paula, clinica_id: matriz, descricao: 'x', valor: 10, status: 'pendente', agendamento_id: num(c.id) }), manter);
    const paciente = await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1 RETURNING id`, [paula]));
    check(G5, 'excluir o paciente leva a consulta e o débito dele sem esbarrar nisso', !paciente.erro && paciente.length === 1, paciente);
  });
  await cenario(G5, 'preço mudado em outra tela', async () => {
    const c = await como(rita, () => incluir('agendamentos', consulta({ data_hora: hora(-1, 9) })), manter);
    const recebe = (cheio, liquido, extra = '') => como(rita, () => um(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = $2, formas = $3::jsonb ${extra} WHERE id = $1 RETURNING valor_final::float AS v`,
      [c.id, liquido, JSON.stringify([{ valor: cheio, valor_liquido: liquido }])]));
    await como(ana, () => rows(`UPDATE public.agendamentos SET valor = 250, valor_final = 250 WHERE id = $1`, [c.id]), manter);
    const velho = await recebe(200, 200);
    const certos = { 'com o preço no mesmo pedido': await recebe(200, 200, `, valor = 200, valor_final = 200`), 'com taxa': await recebe(250, 237.5), 'com a taxa repassada': await recebe(263.16, 250),
      'pela versão antiga': await como(rita, () => um(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 200 WHERE id = $1 RETURNING 1 AS v`, [c.id])) };
    check(G5, 'recebida pelo preço de antes é recusada; pelo preço certo, de qualquer jeito, entra', velho.dica === 'valor_mudou' && Object.values(certos).every((r) => r.v > 0), { velho, certos });
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 250, formas = '[{"valor":250,"valor_liquido":250}]' WHERE id = $1`, [c.id]), manter);
    const preco = await como(ana, () => rows(`UPDATE public.agendamentos SET valor = 300, valor_final = 300 WHERE id = $1`, [c.id]));
    const paraDebitos = await como(rita, () => rows(`UPDATE public.agendamentos SET valor_liquido = 0, valor_bruto = 0, data_pagamento = NULL, formas = NULL WHERE id = $1`, [c.id]));
    check(G5, 'depois de recebida, o preço não muda e o valor não sai do caixa sem desfazer o recebimento', preco.dica === 'consulta_ja_recebida' && paraDebitos.dica === 'consulta_ja_recebida', { preco, paraDebitos });
  });

  // ==================================================================
  // 7. Débito
  // ==================================================================
  const G6 = 'Débito';
  const debito = (extra = {}) => ({ paciente_id: paula, clinica_id: matriz, descricao: 'Prótese', valor: 500, status: 'pendente', profissional_id: davi.prof, ...extra });
  const receber = (quem, id, valor, liquido = valor, extra = {}) => como(quem, async () => (await um(
    `SELECT public.debito_receber($1, $2, $3, $4::jsonb, $5, $6, $7) AS r`, [id, valor, liquido, JSON.stringify([{ valor, valor_liquido: liquido }]), extra.taxa_id ?? null, extra.taxa_nome ?? 'Dinheiro', extra.taxa ?? null])).r, manter);
  const lerDebito = (id) => um(`SELECT * FROM public.paciente_debitos WHERE id = $1`, [id]);
  await cenario(G6, 'receber', async () => {
    const d = await como(rita, () => incluir('paciente_debitos', debito()), manter);
    const p1 = await receber(rita, d.id, 120, 115, { taxa_id: 'credito', taxa_nome: 'Crédito', taxa: 4.17 });
    const raiz = await lerDebito(d.id);
    const parte = await lerDebito(p1.pago_id);
    check(G6, 'receber parte: a parte paga vira uma linha e o débito fica com o resto', !p1.erro && num(p1.restante) === 380 && num(raiz.valor) === 380 && num(raiz.valor_original) === 500
      && parte.status === 'pago' && num(parte.valor) === 120 && num(parte.valor_liquido) === 115 && num(parte.origem_debito_id) === num(d.id) && num(parte.profissional_id) === davi.prof && parte.data_pagamento !== null, { p1, raiz, parte });
    const demais = await receber(rita, d.id, 380.01);
    check(G6, 'receber mais do que falta é recusado', demais.dica === 'valor_maior', demais);
    const p2 = await receber(fabio, d.id, 380);
    check(G6, 'receber o resto fecha o próprio débito (quem é do Financeiro também recebe)', !p2.erro && num(p2.pago_id) === num(d.id) && p2.restante_id === null && (await lerDebito(d.id)).status === 'pago', p2);
    const deNovo = await receber(rita, d.id, 380);
    const soma = await um(`SELECT sum(valor)::numeric AS s FROM public.paciente_debitos WHERE paciente_id = $1 AND status = 'pago'`, [paula]);
    check(G6, 'receber duas vezes é recusado e a soma recebida é o valor do débito', deNovo.dica === 'debito_fechado' && num(soma.s) === 500, { deNovo, soma });
    const alheio = await receber(otto, d.id, 1);
    check(G6, 'outra clínica nem acha o débito', alheio.dica === 'debito_nao_encontrado', alheio);
    await db.query(`DELETE FROM public.permissoes_modulos WHERE profissional_id = $1 AND modulo IN ('ficha_paciente', 'orcamentos')`, [davi.prof]);
    const aberto = await como(rita, () => incluir('paciente_debitos', debito()), manter);
    const soAgenda = await receber(davi, aberto.id, 100);
    check(G6, 'quem vê o débito mas não pode receber ouve que falta acesso', soAgenda.codigo === '42501' && soAgenda.dica === 'sem_modulo', soAgenda);
    const estorno = await como(rita, () => um(`UPDATE public.paciente_debitos SET status = 'pendente', estornado_em = now(), estorno_motivo = 'Cartão recusado' WHERE id = $1 AND status = 'pago' RETURNING *`, [p1.pago_id]), manter);
    check(G6, 'estornar uma parte: volta a ficar em aberto e não guarda pagamento', estorno.status === 'pendente' && num(estorno.valor) === 120 && estorno.data_pagamento === null && estorno.valor_liquido === null && estorno.formas === null, estorno);
    const cancelar = await como(rita, () => um(`UPDATE public.paciente_debitos SET status = 'cancelado', cancelado_motivo = 'Cortesia' WHERE id = $1 RETURNING *`, [p1.pago_id]), manter);
    check(G6, 'cancelar guarda a data e o motivo', cancelar.status === 'cancelado' && cancelar.cancelado_em !== null && cancelar.cancelado_motivo === 'Cortesia', cancelar);
    const apagar = await como(rita, () => rows(`DELETE FROM public.paciente_debitos WHERE id = $1 RETURNING id`, [d.id]));
    check(G6, 'apagar débito é só do administrador', !apagar.erro && apagar.length === 0, apagar);
    check(G6, 'e guarda quem estornou e quem cancelou', cancelar.estornado_por_nome === rita.nome && cancelar.cancelado_por_nome === rita.nome, cancelar);
  });
  await cenario(G6, 'cópia atrasada', async () => {
    const d = await como(rita, () => incluir('paciente_debitos', debito()), manter);
    const { created_at: _c, updated_at: _u, ...copia } = d;
    await receber(rita, d.id, 500);
    const atrasada = await como(rita, () => enviarDoApp('paciente_debitos', { ...copia, descricao: 'Mudei só o texto' }), manter);
    const intacto = await lerDebito(d.id);
    check(G6, 'computador ou tela com a cópia velha não apaga um recebimento', atrasada.dica === 'debito_ja_recebido' && intacto.status === 'pago' && intacto.data_pagamento !== null, { atrasada, intacto });
    await como(rita, () => rows(`UPDATE public.paciente_debitos SET status = 'pendente', estornado_em = clock_timestamp(), estorno_motivo = 'x' WHERE id = $1`, [d.id]), manter);
    await receber(rita, d.id, 500);
    const segunda = await como(ana, () => um(`UPDATE public.paciente_debitos SET status = 'pendente', estornado_em = clock_timestamp(), estorno_motivo = 'y' WHERE id = $1 RETURNING estornado_por_nome`, [d.id]), manter);
    check(G6, 'estornado de novo por outra pessoa, fica o nome dela', segunda.estornado_por_nome === ana.nome, segunda);
    await como(ana, () => rows(`UPDATE public.paciente_debitos SET status = 'cancelado', cancelado_motivo = 'Cortesia' WHERE id = $1`, [d.id]), manter);
    const volta = await como(rita, () => enviarDoApp('paciente_debitos', copia), manter);
    check(G6, 'cobrança cancelada não volta a valer pela cópia velha', volta.dica === 'debito_fechado' && (await lerDebito(d.id)).status === 'cancelado', volta);
    const eleMesmo = await como(rita, () => enviarDoApp('paciente_debitos', { id: -790, ...debito({ origem_debito_id: -790 }) }), manter);
    check(G6, 'débito que aponta para si mesmo como origem não se zera', !eleMesmo.erro && num(eleMesmo.valor) === 500 && eleMesmo.status === 'pendente' && eleMesmo.origem_debito_id === null, eleMesmo);
  });
  await cenario(G6, 'filial', async () => {
    const caixa = await criarPessoa('Celso Caixa', 'comum');
    await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [caixa.prof, filial]);
    await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'financeiro', true)`, [caixa.prof, filial]);
    const daFilial = await incluir('paciente_debitos', debito({ clinica_id: filial, valor: 400 }));
    const daMatriz = await incluir('paciente_debitos', debito({ valor: 400 }));
    const parte = await receber(caixa, daFilial.id, 100);
    const resto = await receber(caixa, daFilial.id, 300);
    const alheio = await receber(caixa, daMatriz.id, 400);
    check(G6, 'o financeiro da filial recebe o que ela cobrou de paciente cadastrado na matriz, e só isso', !parte.erro && num(parte.restante) === 300 && !resto.erro && num(resto.restante) === 0 && Boolean(alheio.erro), { parte, resto, alheio });
  });
  await cenario(G6, 'aplicativo', async () => {
    const d = await como(rita, () => incluir('paciente_debitos', debito()), manter);
    const base = { id: num(d.id), ...debito(), valor_original: 500 };
    // Dois computadores sem internet receberam partes do mesmo débito.
    await como(rita, () => enviarDoApp('paciente_debitos', { ...base, valor: 400 }), manter);
    const cedo = num((await lerDebito(d.id)).valor);
    await como(rita, () => enviarDoApp('paciente_debitos', { id: -701, ...debito({ valor: 100, status: 'pago', data_pagamento: hora(-1, 12), origem_debito_id: num(d.id) }) }), manter);
    const meio = num((await lerDebito(d.id)).valor);
    await como(davi, () => enviarDoApp('paciente_debitos', { id: -702, ...debito({ valor: 150, status: 'pago', data_pagamento: hora(-1, 13), origem_debito_id: num(d.id) }) }), manter);
    await como(davi, () => enviarDoApp('paciente_debitos', { ...base, valor: 350 }), manter);
    check(G6, 'partes recebidas em dois computadores sem internet: falta 250, em qualquer ordem de chegada', cedo === 500 && meio === 400 && num((await lerDebito(d.id)).valor) === 250, { cedo, meio, fim: await lerDebito(d.id) });
    const demais = await como(davi, () => enviarDoApp('paciente_debitos', { id: -703, ...debito({ valor: 300, status: 'pago', data_pagamento: hora(-1, 14), origem_debito_id: num(d.id) }) }), manter);
    const fim = await lerDebito(d.id);
    check(G6, 'recebido a mais em partes: a parte que não cabe é recusada, e o débito fica com o que falta', demais.dica === 'valor_maior' && fim.status === 'pendente' && num(fim.valor) === 250, { demais, fim });
  });

  // O site e um computador sem internet mexem na mesma conta sem um saber do outro, e a gravação do computador chega
  // depois. O que foi recebido mais o que falta é sempre o que se devia, e o que não cabe é recusado com frase.
  const saldo = async (paciente) => Object.values(await um(`SELECT coalesce(sum(valor) FILTER (WHERE vale = 'pago'), 0)::float AS pago, coalesce(sum(valor) FILTER (WHERE vale IN ('pendente', 'fiado')), 0)::float AS aberto FROM (
      SELECT valor, status::text AS vale FROM public.paciente_debitos WHERE paciente_id = $1
      UNION ALL SELECT CASE status WHEN 'concluido' THEN coalesce(valor_liquido, valor_final) ELSE valor_final END, CASE status WHEN 'concluido' THEN 'pago' ELSE status END FROM public.agendamentos WHERE paciente_id = $1) x`, [paciente]));
  const formas = (v) => JSON.stringify([{ valor: v, valor_liquido: v }]);
  let doComputador = -720_000;
  const novoNumero = () => { doComputador -= 1; return doComputador; };
  const doApp = (linha) => () => enviarDoApp('paciente_debitos', { id: novoNumero(), ...debito(), ...linha });
  const partePaga = (d, valor, extra = {}) => doApp({ paciente_id: d.paciente_id, valor, status: 'pago', valor_liquido: valor, formas: formas(valor), data_pagamento: hora(-1, 12), origem_debito_id: num(d.id), ...extra });
  const inteiro = (d, valor) => () => um(`UPDATE public.paciente_debitos SET status = 'pago', valor_liquido = $2, formas = $3::jsonb, data_pagamento = now() WHERE id = $1 RETURNING id`, [d.id, valor, formas(valor)]);
  const inteiroAntigo = (d) => () => enviarDoApp('paciente_debitos', { id: num(d.id), paciente_id: d.paciente_id, clinica_id: matriz, descricao: d.descricao, valor: num(d.valor), status: 'pago', data_pagamento: hora(-1, 12), forma_pagamento: 'Dinheiro' });
  const parcelas = (d, total, n) => [
    () => um(`UPDATE public.paciente_debitos SET parcela = 1, parcelas = $2, valor_original = $3, valor = $4, vencimento = '2027-01-10' WHERE id = $1 RETURNING id`, [d.id, n, total, total / n]),
    ...Array.from({ length: n - 1 }, (_, i) => doApp({ paciente_id: d.paciente_id, valor: total / n, origem_debito_id: num(d.id), parcela: i + 2, parcelas: n, vencimento: '2027-02-10' }))];
  const parcelar = (d, valor, n) => como(ana, () => rows(`SELECT public.debito_parcelar($1, $2::jsonb)`, [d.id, JSON.stringify(Array.from({ length: n }, () => ({ valor: valor / n, vencimento: '2027-01-10' })))]), manter);
  const cobrar = (paciente, valor) => como(rita, () => incluir('paciente_debitos', debito({ paciente_id: paciente, valor })), manter);
  const cancelar = (d) => como(ana, () => rows(`UPDATE public.paciente_debitos SET status = 'cancelado', cancelado_motivo = 'Cortesia' WHERE id = $1`, [d.id]), manter);
  const fiado = (paciente) => como(rita, () => incluir('agendamentos', consulta({ paciente_id: paciente, status: 'fiado', data_hora: hora(-1, 12) })), manter);
  const virar = async (c) => lerDebito(await como(ana, async () => num((await um(`SELECT public.consulta_virar_debito($1) AS r`, [c.id])).r), manter));
  /** A cobrança que o computador criou para a consulta e o que saiu dela. */
  const cobrancaDaConsulta = (c, { parte = 0, n = 0, valor = 200 } = {}) => {
    const raiz = { id: novoNumero(), paciente_id: c.paciente_id };
    const daConsulta = { agendamento_id: num(c.id) };
    return [() => enviarDoApp('paciente_debitos', { ...debito(), ...raiz, ...daConsulta, valor: n ? valor / n : valor - parte, valor_original: valor, ...(n ? { parcela: 1, parcelas: n } : {}) }),
      ...(parte ? [partePaga(raiz, parte, daConsulta)] : []),
      ...Array.from({ length: Math.max(0, n - 1) }, (_, i) => doApp({ paciente_id: c.paciente_id, valor: valor / n, origem_debito_id: raiz.id, parcela: i + 2, parcelas: n, ...daConsulta }))];
  };
  const tratamentoSolto = (paciente) => como(davi, () => incluir('paciente_tratamentos', { paciente_id: paciente, clinica_id: matriz, procedimento: 'Placa', valor: 500, status: 'andamento' }), manter);
  // [caso, o que se devia, o que o site fez, o que chega do computador, recusas esperadas, [recebido, em aberto]]
  const DOIS_LUGARES = [
    ['recebido inteiro; chega uma parte', (p) => cobrar(p, 500), (d) => receber(ana, d.id, 500), (d) => [partePaga(d, 200)], ['debito_fechado'], [500, 0]],
    ['recebida uma parte; chega o recebimento inteiro', (p) => cobrar(p, 500), (d) => receber(ana, d.id, 200), (d) => [inteiro(d, 500)], ['valor_mudou'], [200, 300]],
    ['recebida uma parte; chega o recebimento inteiro da versão antiga', (p) => cobrar(p, 500), (d) => receber(ana, d.id, 200), (d) => [inteiroAntigo(d)], ['valor_mudou'], [200, 300]],
    ['recebidos 300; chegam mais 300', (p) => cobrar(p, 500), (d) => receber(ana, d.id, 300), (d) => [partePaga(d, 300)], ['valor_maior'], [300, 200]],
    ['recebidos 300; chegam os 200 que faltavam', (p) => cobrar(p, 500), (d) => receber(ana, d.id, 300), (d) => [partePaga(d, 200)], [null], [500, 0]],
    ['parcelado em 2; chega o recebimento inteiro', (p) => cobrar(p, 500), (d) => parcelar(d, 500, 2), (d) => [inteiro(d, 500)], ['valor_mudou'], [0, 500]],
    ['parcelado em 2; chega o recebimento inteiro da versão antiga', (p) => cobrar(p, 500), (d) => parcelar(d, 500, 2), (d) => [inteiroAntigo(d)], ['valor_mudou'], [0, 500]],
    ['recebido inteiro; chega um parcelamento em 2', (p) => cobrar(p, 500), (d) => receber(ana, d.id, 500), (d) => parcelas(d, 500, 2), [null, 'debito_parcelado'], [500, 0]],
    ['parcelado em 2; chega outro em 5', (p) => cobrar(p, 500), (d) => parcelar(d, 500, 2), (d) => parcelas(d, 500, 5), [null, ...Array(4).fill('debito_parcelado')], [0, 500]],
    ['parcelado em 4; chega o mesmo em 4', (p) => cobrar(p, 500), (d) => parcelar(d, 500, 4), (d) => parcelas(d, 500, 4), [null, ...Array(3).fill('debito_parcelado')], [0, 500]],
    ['recebidos 300; chega um parcelamento em 5', (p) => cobrar(p, 500), (d) => receber(ana, d.id, 300), (d) => parcelas(d, 500, 5), [null, null, ...Array(3).fill('debito_parcelado')], [300, 200]],
    ['valor corrigido para 400; chega o recebimento de 500', (p) => cobrar(p, 500), (d) => como(ana, () => rows(`UPDATE public.paciente_debitos SET valor = 400 WHERE id = $1`, [d.id]), manter), (d) => [inteiro(d, 500)], ['valor_mudou'], [0, 400]],
    ['cobrança cancelada; chega uma parte paga, que é dinheiro de verdade', (p) => cobrar(p, 500), cancelar, (d) => [partePaga(d, 200)], [null], [200, 0]],
    ['cobrança cancelada; chega um parcelamento', (p) => cobrar(p, 500), cancelar, (d) => parcelas(d, 500, 2), [null, 'debito_parcelado'], [0, 0]],
    ['consulta recebida inteira; chega a cobrança dela com uma parte', fiado, (c) => como(ana, () => rows(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 200, formas = $2::jsonb WHERE id = $1`, [c.id, formas(200)]), manter), (c) => cobrancaDaConsulta(c, { parte: 80 }), ['debito_fechado', 'debito_fechado'], [200, 0]],
    ['consulta com 50 recebidos; chega outra cobrança com 80', fiado, async (c) => receber(ana, (await virar(c)).id, 50), (c) => cobrancaDaConsulta(c, { parte: 80 }), ['consulta_com_debito', null], [130, 70]],
    ['consulta parcelada em 2; chega parcelada em 4', fiado, async (c) => parcelar(await virar(c), 200, 2), (c) => cobrancaDaConsulta(c, { n: 4 }), ['consulta_com_debito', ...Array(3).fill('debito_parcelado')], [0, 200]],
    ['consulta em aberto com preço novo; chega a cobrança pelo preço velho', fiado, (c) => como(ana, () => rows(`UPDATE public.agendamentos SET valor = 250, valor_final = 250 WHERE id = $1`, [c.id]), manter), (c) => cobrancaDaConsulta(c, { parte: 80 }), [null, null], [80, 170]],
    ['paciente faltou; chega a cobrança', fiado, (c) => como(ana, () => rows(`UPDATE public.agendamentos SET status = 'faltou' WHERE id = $1`, [c.id]), manter), (c) => cobrancaDaConsulta(c, { parte: 80 }), ['consulta_nao_atendida', 'consulta_nao_atendida'], [0, 0]],
    ['tratamento marcado como não pago; chega marcado de novo', tratamentoSolto, (x) => como(ana, () => incluir('paciente_debitos', debito({ paciente_id: x.paciente_id, tratamento_id: x.id })), manter), (x) => [doApp({ paciente_id: x.paciente_id, tratamento_id: x.id })], ['tratamento_ja_cobrado'], [0, 500]],
  ];
  for (const [caso, criar, noSite, chega, recusas, fim] of DOIS_LUGARES) {
    await cenario(G6, `dois lugares: ${caso}`, async () => {
      const paciente = await criarPaciente('Paciente de dois lugares', matriz);
      const alvo = await criar(paciente);
      const site = await noSite(alvo);
      const respostas = [];
      for (const gravar of chega(alvo)) respostas.push(await como(davi, gravar, manter));
      const veio = await saldo(paciente);
      check(G6, `dois lugares: ${caso}`, !alvo.erro && !site?.erro && respostas.map((r) => r?.dica ?? r?.erro ?? null).join() === recusas.map((r) => r ?? '').join() && veio.join() === fim.join(),
        { alvo: alvo.erro, site: site?.erro, veio, respostas: respostas.map((r) => r?.erro || 'ok') });
    });
  }
  await cenario(G6, 'tamanho da parte', async () => {
    const d = await cobrar(paula, 500);
    const { pago_id: parte } = await receber(ana, d.id, 200);
    await como(ana, () => rows(`UPDATE public.paciente_debitos SET status = 'pendente', estornado_em = now() WHERE id = $1`, [parte]), manter);
    const r = [await como(ana, () => rows(`UPDATE public.paciente_debitos SET valor = 900 WHERE id = $1`, [parte])), await como(ana, () => rows(`UPDATE public.paciente_debitos SET valor = 50 WHERE id = $1`, [parte])),
      await como(ana, partePaga(d, -100)), await como(ana, partePaga(d, 0)), await como(ana, () => incluir('paciente_debitos', debito({ valor: -10 })))];
    check(G6, 'a parte separada de um débito não muda de tamanho, e nenhuma entra zerada ou negativa', r.map((x) => x.dica).join() === 'origem_da_parte,origem_da_parte,valor_invalido,valor_invalido,valor_invalido' && (await saldo(paula)).join() === '0,500', { r, saldo: await saldo(paula) });
    const texto = await como(ana, () => rows(`UPDATE public.paciente_debitos SET descricao = 'Segunda sessão', vencimento = '2027-03-01' WHERE id = $1 RETURNING id`, [parte]));
    check(G6, 'descrição e vencimento dela, sim', texto.length === 1, texto);
  });
  await cenario(G6, 'frase do que não cabe', async () => {
    const d = await cobrar(paula, 500);
    await receber(ana, d.id, 500);
    const r = await como(davi, partePaga(d, 200));
    check(G6, 'a recusa do dinheiro a mais diz o que fazer com ele', r.codigo === 'P0001' && r.erro === 'Esta conta já foi recebida em outra tela. Se entrou dinheiro a mais, devolva ao paciente ou lance como receita.', r);
    const c = await fiado(joao);
    await virar(c);
    const ordem = await como(davi, () => um(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 200, formas = $2::jsonb WHERE id = $1`, [c.id, formas(200)]));
    check(G6, 'e a consulta que já virou débito diz onde conferir', /já está em Débitos/.test(ordem.erro), ordem);
  });
  await cenario(G6, 'registro de outro paciente', async () => {
    const d = await cobrar(paula, 300);
    const marcada = await como(rita, () => incluir('agendamentos', consulta({ data_hora: hora(12, 9) })), manter);
    const { o, tratamentos } = await orcamentoAprovado();
    const antes = JSON.stringify([await lerDebito(d.id), await um(`SELECT * FROM public.agendamentos WHERE id = $1`, [marcada.id]), await rows(`SELECT * FROM public.paciente_debitos WHERE orcamento_id = $1`, [o.id])]);
    const alheios = { origem: { origem_debito_id: num(d.id) }, 'origem que ainda não existe': { origem_debito_id: 9_000_000_000 }, consulta: { agendamento_id: num(marcada.id) }, tratamento: { tratamento_id: tratamentos[0].id }, 'orçamento': { orcamento_id: o.id } };
    for (const [quem, dele, unidade] of [[otto, olga, alheia], [rita, joao, matriz]]) {
      const base = debito({ paciente_id: dele, clinica_id: unidade, profissional_id: null, valor: 900 });
      const proprio = await como(quem, () => incluir('paciente_debitos', base), manter);
      const veio = {};
      for (const [nome, link] of Object.entries(alheios)) {
        const [coluna, valor] = Object.entries(link)[0];
        veio[nome] = [await como(quem, () => incluir('paciente_debitos', { ...base, status: 'pago', ...link }), manter), await como(quem, () => incluir('paciente_debitos', { ...base, ...link }), manter),
          await como(quem, () => rows(`UPDATE public.paciente_debitos SET ${coluna} = $2 WHERE id = $1`, [proprio.id, valor]), manter)];
      }
      const dicas = Object.fromEntries(Object.entries(veio).map(([k, r]) => [k, r.map((x) => x.dica).join()]));
      const onde = quem === otto ? 'de outra clínica' : 'da mesma clínica';
      check(G6, `débito de um paciente não aponta para o que é de outro, ${onde}, nem ao incluir nem ao mudar`, dicas.consulta === 'outro_paciente,outro_paciente,outro_paciente' && dicas.tratamento === dicas.consulta && dicas['orçamento'] === dicas.consulta
        && dicas.origem === 'debito_nao_encontrado,debito_nao_encontrado,origem_da_parte' && dicas['origem que ainda não existe'] === dicas.origem, dicas);
      check(G6, `a resposta não conta se o número existe (${onde})`, JSON.stringify(veio.origem) === JSON.stringify(veio['origem que ainda não existe']), veio.origem);
    }
    const depois = JSON.stringify([await lerDebito(d.id), await um(`SELECT * FROM public.agendamentos WHERE id = $1`, [marcada.id]), await rows(`SELECT * FROM public.paciente_debitos WHERE orcamento_id = $1`, [o.id])]);
    check(G6, 'e nada muda na conta, na consulta e no orçamento de quem foi apontado', antes === depois, { antes, depois });
    // Linha que já existisse assim (gravada sem esta conferência) também não mexe na conta alheia nem prende a consulta.
    await incluir('paciente_debitos', { ...debito({ paciente_id: olga, clinica_id: alheia, valor: 900, status: 'pago' }), origem_debito_id: num(d.id) });
    await incluir('paciente_debitos', { ...debito({ paciente_id: olga, clinica_id: alheia, valor: 1 }), agendamento_id: num(marcada.id) });
    const parte = await receber(rita, d.id, 100);
    const excluir = await como(rita, () => rows(`DELETE FROM public.agendamentos WHERE id = $1 RETURNING id`, [marcada.id]));
    check(G6, 'só conta e só segura o que é do mesmo paciente', num(parte.restante) === 200 && num((await lerDebito(d.id)).valor) === 200 && excluir.length === 1, { parte, excluir });
    const semAcesso = await como(otto, () => incluir('paciente_debitos', debito({ paciente_id: paula, clinica_id: matriz, agendamento_id: num(marcada.id) })));
    check(G6, 'quem é de fora ouve só a recusa do acesso', semAcesso.codigo === '42501' && !/Débitos|recebida/.test(semAcesso.erro), semAcesso);
  });
  await cenario(G6, 'mudança de unidade', async () => {
    const { d: doOrcamento } = await orcamentoAprovado();
    await receber(ana, doOrcamento.id, 300);
    const daConsulta = await virar(await fiado(paula));
    const avulso = await cobrar(paula, 90);
    await parcelar(avulso, 90, 3);
    const t = await tratamentoSolto(paula);
    await como(rita, () => incluir('paciente_debitos', debito({ tratamento_id: t.id })), manter);
    const antes = await saldo(paula);
    const fora = await como(ana, () => rows(`UPDATE public.paciente_debitos SET clinica_id = $2 WHERE paciente_id = $1 AND status = 'pendente'`, [paula, alheia]));
    const r = await como(ana, () => rows(`UPDATE public.paciente_debitos SET clinica_id = $2 WHERE paciente_id = $1 AND status = 'pendente' RETURNING id`, [paula, filial]), manter);
    const onde = await rows(`SELECT status, clinica_id::int AS c, count(*)::int AS n FROM public.paciente_debitos WHERE paciente_id = $1 GROUP BY 1, 2 ORDER BY 1`, [paula]);
    check(G6, 'contas em aberto mudam de unidade, também as de orçamento, consulta, tratamento e parcelas; o que foi pago fica', r.length === 6 && fora.codigo === '42501' && (await saldo(paula)).join() === antes.join()
      && JSON.stringify(onde) === JSON.stringify([{ status: 'pago', c: matriz, n: 1 }, { status: 'pendente', c: filial, n: 6 }]), { r, fora, onde, antes });
    const parte = await receber(ana, daConsulta.id, 50);
    check(G6, 'e continuam sendo recebidas, agora no caixa da unidade nova', num(parte.restante) === 150 && num((await lerDebito(parte.pago_id)).clinica_id) === filial, parte);
  });
  await cenario(G6, 'rastro do recebido', async () => {
    const comeco = num((await um(`SELECT coalesce(max(id), 0) AS n FROM public.audit_log`)).n);
    const rastro = async (tabela, id) => (await rows(`SELECT acao, profissional_nome AS quem, detalhes FROM public.audit_log WHERE id > $1 AND entidade = $2 AND entidade_id = $3 ORDER BY id`, [comeco, tabela, String(id)]));
    const c = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-1, 12), valor_liquido: 200 })), manter);
    await como(rita, () => rows(`UPDATE public.agendamentos SET observacoes = 'só o texto', cor = 'green' WHERE id = $1`, [c.id]), manter);
    const semDinheiro = (await rastro('agendamentos', c.id)).length;
    await como(rita, () => rows(`UPDATE public.agendamentos SET valor_liquido = 1 WHERE id = $1`, [c.id]), manter);
    await como(rita, () => rows(`DELETE FROM public.agendamentos WHERE id = $1`, [c.id]), manter);
    const doCaixa = await rastro('agendamentos', c.id);
    check(G6, 'consulta recebida que muda de valor ou é excluída fica registrada: quem, quanto era e quanto ficou', semDinheiro === 0 && doCaixa.map((x) => x.acao).join() === 'update,delete' && doCaixa.every((x) => x.quem === rita.nome)
      && num(doCaixa[0].detalhes.antes.valor_liquido) === 200 && num(doCaixa[0].detalhes.depois.valor_liquido) === 1 && num(doCaixa[1].detalhes.antes.clinica_id) === matriz && !doCaixa[1].detalhes.depois, doCaixa);
    const d = await cobrar(paula, 500);
    await como(rita, () => rows(`UPDATE public.paciente_debitos SET valor = 450 WHERE id = $1`, [d.id]), manter);
    const pendente = (await rastro('paciente_debitos', d.id)).length;
    await receber(rita, d.id, 450);
    await como(ana, () => rows(`UPDATE public.paciente_debitos SET clinica_id = $2 WHERE id = $1`, [d.id, filial]), manter);
    await como(rita, () => rows(`UPDATE public.paciente_debitos SET status = 'pendente', estornado_em = now(), estorno_motivo = 'x' WHERE id = $1`, [d.id]), manter);
    const doDebito = await rastro('paciente_debitos', d.id);
    check(G6, 'débito recebido que muda de unidade ou é desfeito também, e o que está em aberto não', pendente === 0 && doDebito.map((x) => x.quem).join() === `${ana.nome},${rita.nome}` && num(doDebito[0].detalhes.depois.clinica_id) === filial
      && doDebito[1].detalhes.depois.status === 'pendente', { pendente, doDebito });
    check(G6, 'e quem mexeu não lê nem apaga o registro', (await como(rita, () => rows(`SELECT id FROM public.audit_log WHERE id > $1`, [comeco]))).length === 0 && (await como(rita, () => rows(`DELETE FROM public.audit_log WHERE id > $1 RETURNING id`, [comeco]))).length === 0);
  });
  await cenario(G6, 'parcelar', async () => {
    const d = await como(rita, () => incluir('paciente_debitos', debito()), manter);
    const parcelar = (p) => como(rita, async () => (await um(`SELECT public.debito_parcelar($1, $2::jsonb) AS r`, [d.id, JSON.stringify(p)])).r, manter);
    const errada = await parcelar([{ valor: 200, vencimento: '2027-01-10' }, { valor: 200, vencimento: '2027-02-10' }]);
    check(G6, 'parcelas que não fecham o valor são recusadas', errada.dica === 'soma_diferente', errada);
    const ok = await parcelar([{ valor: 166.67, vencimento: '2027-01-10' }, { valor: 166.67, vencimento: '2027-02-10' }, { valor: 166.66, vencimento: '2027-03-10' }]);
    const linhas = await rows(`SELECT id, valor::float, parcela, parcelas, vencimento::text, origem_debito_id FROM public.paciente_debitos WHERE paciente_id = $1 ORDER BY parcela`, [paula]);
    check(G6, 'parcelar: três linhas com vencimento, a primeira é o próprio débito', !ok.erro && ok.ids.length === 3 && num(ok.ids[0]) === num(d.id)
      && JSON.stringify(linhas.map((l) => l.valor)) === JSON.stringify([166.67, 166.67, 166.66]) && linhas[2].vencimento === '2027-03-10' && linhas.every((l) => l.parcelas === 3), { ok, linhas });
    await receber(rita, linhas[1].id, 66.67);
    await como(rita, () => rows(`UPDATE public.paciente_debitos SET vencimento = '2027-01-15' WHERE id = $1`, [d.id]), manter);
    const depois = await rows(`SELECT parcela, valor::float, status FROM public.paciente_debitos WHERE paciente_id = $1 AND status = 'pendente' ORDER BY parcela`, [paula]);
    check(G6, 'receber parte da segunda parcela não mexe nas outras', JSON.stringify(depois.map((l) => l.valor)) === JSON.stringify([166.67, 100, 166.66]), depois);
    const outraVez = await parcelar([{ valor: 1, vencimento: '2027-01-10' }, { valor: 165.67, vencimento: '2027-02-10' }]);
    check(G6, 'débito parcelado não se parcela de novo', outraVez.dica === 'debito_parcelado', outraVez);
  });
  await cenario(G6, 'consulta vira débito', async () => {
    const c = await como(rita, () => incluir('agendamentos', consulta({ data_hora: hora(-2, 12) })), manter);
    const id = await como(rita, async () => num((await um(`SELECT public.consulta_virar_debito($1) AS r`, [c.id])).r), manter);
    const a = await um(`SELECT * FROM public.agendamentos WHERE id = $1`, [c.id]);
    const d = await lerDebito(id);
    check(G6, 'atendeu e não recebeu: consulta concluída com 0 no caixa e o valor vira débito', a.status === 'concluido' && num(a.valor_liquido) === 0 && a.data_pagamento === null && num(a.valor_final) === 200
      && d.status === 'pendente' && num(d.valor) === 200 && num(d.agendamento_id) === num(c.id) && num(d.profissional_id) === davi.prof, { id, a, d });
    const deNovo = await como(rita, () => rows(`SELECT public.consulta_virar_debito($1)`, [c.id]));
    check(G6, 'de novo é recusado', deNovo.dica === 'consulta_ja_concluida', deNovo);
  });

  // ==================================================================
  // 8. Orçamento aprovado e desfeito
  // ==================================================================
  const G7 = 'Orçamento desfeito';
  /** Orçamento de 1.000 (600 + 400) com 200 de desconto, aprovado como a tela faz. */
  async function orcamentoAprovado(paciente = paula) {
    const o = await incluir('orcamentos', { clinica_id: matriz, paciente_id: paciente, profissional_id: davi.prof, status: 'enviado', valor_total: 800, desconto: 200 });
    const tratamentos = [];
    for (const [i, valor] of [600, 400].entries()) {
      const t = await como(rita, () => incluir('paciente_tratamentos', { paciente_id: paciente, clinica_id: matriz, procedimento: `Item ${i + 1}`, valor, status: 'planejado', orcamento_id: o.id, profissional_id: davi.prof }), manter);
      await incluir('orcamento_itens', { clinica_id: matriz, orcamento_id: o.id, procedimento: `Item ${i + 1}`, valor_unitario: valor, valor_total: valor, ordem: i, tratamento_id: t.id });
      tratamentos.push(t);
    }
    const d = await como(rita, () => incluir('paciente_debitos', { paciente_id: paciente, clinica_id: matriz, descricao: 'Orçamento aprovado', valor: 800, status: 'pendente', orcamento_id: o.id }), manter);
    const r = await como(rita, () => rows(`UPDATE public.orcamentos SET status = 'aprovado', aprovado_em = now() WHERE id = $1`, [o.id]), manter);
    if (r.erro) throw new Error(r.erro);
    return { o, tratamentos, d };
  }
  await cenario(G7, 'desfazer', async () => {
    const { o, tratamentos, d } = await orcamentoAprovado();
    check(G7, 'o débito do orçamento herda o profissional dele', num(d.profissional_id) === davi.prof, d);
    const dobro = await como(ana, () => incluir('paciente_debitos', { paciente_id: paula, clinica_id: matriz, descricao: 'De novo', valor: 800, status: 'pendente', orcamento_id: o.id }));
    check(G7, 'o mesmo orçamento não é cobrado duas vezes', dobro.dica === 'orcamento_ja_cobrado', dobro);
    await receber(rita, d.id, 300);
    await como(davi, () => rows(`UPDATE public.paciente_tratamentos SET status = 'concluido' WHERE id = $1`, [tratamentos[0].id]), manter);
    const marcada = await como(rita, () => incluir('agendamentos', consulta({ valor: 0, valor_final: 0, orcamento_id: o.id, tratamento_id: tratamentos[1].id })), manter);
    const desfazer = (quem, motivo) => como(quem, async () => (await um(`SELECT public.orcamento_desfazer_aprovacao($1, $2) AS r`, [o.id, motivo])).r, manter);
    const semMotivo = await desfazer(rita, ' ');
    const deFora = await desfazer(otto, 'x');
    const semModulo = await desfazer(fabio, 'x');
    check(G7, 'exige motivo, e só para quem cuida de orçamento naquela clínica', semMotivo.dica === 'motivo_obrigatorio' && deFora.dica === 'orcamento_nao_encontrado' && semModulo.dica === 'orcamento_nao_encontrado', { semMotivo, deFora, semModulo });
    const r = await desfazer(rita, 'Paciente desistiu');
    const depois = await um(`SELECT o.status, o.aprovado_em, o.motivo_recusa, (SELECT status FROM public.paciente_debitos WHERE id = $2) AS debito,
      (SELECT string_agg(status, ',' ORDER BY procedimento) FROM public.paciente_tratamentos WHERE orcamento_id = o.id) AS tratamentos,
      (SELECT orcamento_id FROM public.agendamentos WHERE id = $3) AS consulta FROM public.orcamentos o WHERE o.id = $1`, [o.id, d.id, marcada.id]);
    check(G7, 'cancela o que está em aberto, mantém o que foi feito e pago, e informa', !r.erro && r.debitos_cancelados === 1 && num(r.valor_cancelado) === 500 && r.tratamentos_cancelados === 1
      && r.tratamentos_mantidos === 1 && r.consultas_marcadas === 1 && num(r.valor_pago) === 300, r);
    check(G7, 'orçamento volta a recusado, com o motivo e sem a data antiga da aprovação', depois.status === 'recusado' && depois.aprovado_em === null && /Paciente desistiu/.test(depois.motivo_recusa)
      && depois.debito === 'cancelado' && depois.tratamentos === 'concluido,cancelado' && depois.consulta === null, depois);
    check(G7, 'desfazer de novo é recusado', (await desfazer(rita, 'x')).dica === 'orcamento_nao_aprovado');
    const solta = await um(`SELECT orcamento_id, tratamento_id, valor_final FROM public.agendamentos WHERE id = $1`, [marcada.id]);
    const cobranca = await um(`SELECT cancelado_por_nome, cancelado_motivo FROM public.paciente_debitos WHERE id = $1`, [d.id]);
    check(G7, 'a consulta marcada se solta do tratamento cancelado, e o débito diz quem cancelou', solta.orcamento_id === null && solta.tratamento_id === null && cobranca.cancelado_por_nome === rita.nome && /Paciente desistiu/.test(cobranca.cancelado_motivo), { solta, cobranca });
    const resto = await como(rita, () => incluir('paciente_debitos', { paciente_id: paula, clinica_id: matriz, descricao: 'Reaprovado', valor: 500, status: 'pendente', orcamento_id: o.id }));
    check(G7, 'reaprovar cobra só o que falta', !resto.erro, resto);
    const inteira = await como(rita, () => incluir('paciente_debitos', { paciente_id: paula, clinica_id: matriz, descricao: 'Reaprovado', valor: 800, status: 'pendente', orcamento_id: o.id }));
    check(G7, 'e quem aprovou sem saber dos 300 já pagos também cobra só o que falta', num(inteira.valor) === 500 && inteira.valor_original === null, inteira);
    const dividida = await como(rita, async () => {
      const raiz = await enviarDoApp('paciente_debitos', { id: -731, paciente_id: paula, clinica_id: matriz, descricao: 'Reaprovado', valor: 600, valor_original: 800, status: 'pendente', orcamento_id: o.id });
      await enviarDoApp('paciente_debitos', { id: -732, ...debito({ valor: 200, status: 'pago', data_pagamento: hora(-1, 12), orcamento_id: o.id, origem_debito_id: -731 }) });
      return [num(raiz.valor), num((await um(`SELECT valor FROM public.paciente_debitos WHERE id = -731`)).valor)];
    });
    check(G7, 'inclusive com a entrada já recebida no computador: 300 + 200 pagos, faltam 300', JSON.stringify(dividida) === '[500,300]', dividida);
  });
  await cenario(G7, 'consulta atendida', async () => {
    const { o, tratamentos } = await orcamentoAprovado();
    await como(rita, () => incluir('agendamentos', consulta({ data_hora: hora(-1, 12), status: 'concluido', valor: 0, valor_final: 0, orcamento_id: o.id, tratamento_id: tratamentos[0].id })), manter);
    const r = await como(rita, async () => (await um(`SELECT public.orcamento_desfazer_aprovacao($1, 'desistiu') AS r`, [o.id])).r, manter);
    const situacoes = async () => (await rows(`SELECT status FROM public.paciente_tratamentos WHERE orcamento_id = $1 ORDER BY procedimento`, [o.id])).map((x) => x.status).join();
    check(G7, 'desfazer deixa na ficha, para cobrar, o tratamento que já teve consulta atendida', r.tratamentos_mantidos === 1 && r.tratamentos_cancelados === 1 && (await situacoes()) === 'andamento,cancelado', { r, situacoes: await situacoes() });
    const aParte = await como(rita, () => incluir('paciente_debitos', debito({ valor: 600, tratamento_id: tratamentos[0].id })), manter);
    await como(rita, () => rows(`UPDATE public.orcamentos SET status = 'em_aberto', recusado_em = NULL WHERE id = $1`, [o.id]), manter);
    const cobranca = await como(rita, () => incluir('paciente_debitos', { paciente_id: paula, clinica_id: matriz, descricao: 'Reaprovado', valor: 800, status: 'pendente', orcamento_id: o.id }), manter);
    check(G7, 'cobrado à parte e aprovado de novo: o orçamento cobra só a diferença', !aParte.erro && num(cobranca.valor) === 200, { aParte, cobranca });
    await como(rita, () => rows(`UPDATE public.orcamentos SET status = 'aprovado', aprovado_em = now() WHERE id = $1`, [o.id]), manter);
    const deNovo = await como(davi, () => incluir('paciente_debitos', debito({ valor: 400, tratamento_id: tratamentos[1].id })));
    check(G7, 'tratamento de orçamento aprovado não se cobra à parte', deNovo.dica === 'tratamento_ja_cobrado', deNovo);
  });

  await cenario(G7, 'aprovado', async () => {
    const { o } = await orcamentoAprovado();
    const mudar = (quem, sql) => como(quem, () => rows(`UPDATE public.orcamentos SET ${sql} WHERE id = $1 RETURNING id`, [o.id]));
    const velho = await mudar(rita, `status = 'enviado', aprovado_em = NULL, observacoes = 'só o texto'`);
    const valor = await mudar(rita, `valor_total = 700`);
    const excluir = await como(ana, () => rows(`DELETE FROM public.orcamentos WHERE id = $1`, [o.id]));
    const contato = await mudar(rita, `ultimo_contato_em = now(), proximo_contato = current_date`);
    const desconto = await mudar(rita, `desconto = 100`);
    check(G7, 'orçamento aprovado não volta para "enviado" por cópia velha, não muda de valor nem de desconto e não se exclui; o contato, sim',
      [velho, valor, desconto, excluir].every((r) => r.dica === 'orcamento_aprovado') && contato.length === 1, { velho, valor, desconto, excluir, contato });
    const [i1, i2] = await rows(`SELECT * FROM public.orcamento_itens WHERE orcamento_id = $1 ORDER BY ordem`, [o.id]);
    const { created_at: _c, updated_at: _u, ...copia } = i1;
    const noItem = {
      'mudar o valor': await como(rita, () => rows(`UPDATE public.orcamento_itens SET valor_unitario = 700, valor_total = 700 WHERE id = $1`, [i1.id])),
      'mudar o procedimento': await como(rita, () => rows(`UPDATE public.orcamento_itens SET procedimento = 'Outro' WHERE id = $1`, [i1.id])),
      incluir: await como(rita, () => incluir('orcamento_itens', { clinica_id: matriz, orcamento_id: o.id, procedimento: 'A mais', valor_unitario: 50, valor_total: 50, ordem: 2 })),
      excluir: await como(ana, () => rows(`DELETE FROM public.orcamento_itens WHERE id = $1`, [i2.id])),
      'cópia velha do aplicativo': await como(rita, () => enviarDoApp('orcamento_itens', { ...copia, valor_unitario: 650, valor_total: 650 })),
    };
    check(G7, 'os itens dele também não mudam, não entram e não saem', Object.values(noItem).every((r) => r?.dica === 'orcamento_aprovado'), noItem);
    const livres = [await como(rita, () => rows(`UPDATE public.orcamento_itens SET ordem = 5 WHERE id = $1 RETURNING id`, [i1.id])), await como(ana, () => rows(`UPDATE public.orcamento_itens SET tratamento_base_id = NULL WHERE id = $1 RETURNING id`, [i1.id])),
      [await como(rita, () => enviarDoApp('orcamento_itens', copia))]];
    check(G7, 'reordenar, perder o item do catálogo e o reenvio igual do aplicativo passam', livres.every((r) => r.length === 1 && !r[0]?.erro), livres);
    const paciente = await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1 RETURNING id`, [paula]));
    check(G7, 'excluir o paciente leva o orçamento aprovado junto', !paciente.erro && paciente.length === 1, paciente);
  });
  // O computador sem internet manda o orçamento já aprovado e os tratamentos antes dos itens.
  await cenario(G7, 'aprovado sem internet', async () => {
    const doItem = async (id) => (await um(`SELECT public.tratamento_do_item($1) AS t`, [id])).t;
    // A conta da tela, lida do próprio arquivo: se uma das duas mudar sozinha, a aprovação sem internet deixa de entrar.
    const [, corpo] = /export async function uuidDerivado\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(fs.readFileSync(new URL('../lib/orcamentos.ts', import.meta.url), 'utf8')) || [];
    const naTela = new (Object.getPrototypeOf(async () => undefined).constructor)('base', 'crypto', corpo || 'return null');
    const sorteados = [crypto.randomUUID(), crypto.randomUUID(), '00000000-0000-4000-8000-000000000001'];
    const pares = [];
    for (const id of sorteados) pares.push([await doItem(id), await naTela(`orcamento-item:${id}`, crypto.webcrypto)]);
    check(G7, 'o tratamento de cada item tem o número que a tela dá', pares.every(([banco, tela]) => banco === tela) && pares[2][0] === 'f416461f-2827-5c10-88b9-a62cc6669e8e', pares);
    const item = (o, id, procedimento, valor, ordem, quantidade = 1) => ({ id, clinica_id: matriz, orcamento_id: o, procedimento, quantidade, valor_unitario: valor / quantidade, valor_total: valor, ordem });
    const enviarAprovado = async (o, total, desconto, itens) => {
      const r = [await como(rita, () => enviarDoApp('orcamentos', { id: o, clinica_id: matriz, paciente_id: paula, profissional_id: davi.prof, status: 'aprovado', aprovado_em: hora(-1, 12), valor_total: total, desconto }), manter)];
      for (const i of itens) {
        r.push(await como(rita, () => enviarDoApp('paciente_tratamentos', { id: i.tratamento, paciente_id: paula, clinica_id: matriz, orcamento_id: o, profissional_id: davi.prof, status: 'planejado',
          procedimento: i.quantidade > 1 ? `${i.procedimento} (${i.quantidade}x)` : i.procedimento, valor: i.valor_total }), manter));
      }
      r.push(await como(rita, () => enviarDoApp('paciente_debitos', { id: novoNumero(), paciente_id: paula, clinica_id: matriz, descricao: 'Orçamento aprovado', valor: total, status: 'pendente', orcamento_id: o }), manter));
      return r;
    };
    const novo = crypto.randomUUID();
    const feitos = [];
    for (const [i, x] of [['Canal', 600, 1], ['Raio-x', 300, 3]].entries()) { const id = crypto.randomUUID(); feitos.push({ ...item(novo, id, x[0], x[1], i, x[2]), tratamento: await doItem(id) }); }
    const chegada = await enviarAprovado(novo, 900, 0, feitos);
    for (const { tratamento, ...i } of feitos) chegada.push(await como(rita, () => enviarDoApp('orcamento_itens', { ...i, tratamento_id: tratamento }), manter));
    const sobra = await como(rita, () => incluir('orcamento_itens', item(novo, crypto.randomUUID(), 'A mais', 50, 9)));
    check(G7, 'orçamento feito e aprovado sem internet entra inteiro, e mais nada depois dele', chegada.every((r) => !r?.erro) && sobra.dica === 'orcamento_aprovado', { chegada: chegada.map((r) => r?.erro), sobra });

    const o = (await incluir('orcamentos', { clinica_id: matriz, paciente_id: paula, profissional_id: davi.prof, status: 'enviado', valor_total: 900, desconto: 0 })).id;
    const [canal, limpeza] = [item(o, crypto.randomUUID(), 'Canal', 600, 0), item(o, crypto.randomUUID(), 'Limpeza', 300, 1)];
    for (const i of [canal, limpeza]) await incluir('orcamento_itens', i);
    const [molar, coroa] = [{ ...canal, procedimento: 'Canal molar', valor_unitario: 500, valor_total: 500 }, item(o, crypto.randomUUID(), 'Coroa', 500, 1)];
    const r = await enviarAprovado(o, 950, 50, [{ ...molar, tratamento: await doItem(molar.id) }, { ...coroa, tratamento: await doItem(coroa.id) }]);
    const doCoroa = await doItem(coroa.id);
    r.push(await como(rita, () => um(`UPDATE public.orcamento_itens SET procedimento = 'Canal molar', valor_unitario = 500, valor_total = 500 WHERE id = $1 RETURNING id`, [canal.id]), manter));
    r.push(await como(rita, () => enviarDoApp('orcamento_itens', { ...coroa, tratamento_id: doCoroa }), manter));
    r.push(await como(rita, () => um(`DELETE FROM public.orcamento_itens WHERE id = $1 RETURNING id`, [limpeza.id]), manter));
    const itens = (await rows(`SELECT procedimento || ' ' || valor_total::int AS x FROM public.orcamento_itens WHERE orcamento_id = $1 ORDER BY ordem`, [o])).map((x) => x.x).join();
    check(G7, 'editado e aprovado sem internet: item mudado, posto e tirado entram depois da aprovação', r.every((x) => x && !x.erro) && itens === 'Canal molar 500,Coroa 500', { r: r.map((x) => x?.erro), itens });
    const velha = await como(davi, () => rows(`UPDATE public.orcamento_itens SET valor_unitario = 550, valor_total = 550 WHERE id = $1`, [canal.id]));
    const volta = await como(davi, () => rows(`UPDATE public.orcamento_itens SET procedimento = 'Canal' WHERE id = $1`, [canal.id]));
    check(G7, 'e a edição de quem não sabia dessa aprovação é recusada', velha.dica === 'orcamento_aprovado' && volta.dica === 'orcamento_aprovado', { velha, volta });
  });
  await cenario(G7, 'dia a dia', async () => {
    // Cada papel faz o que faz todo dia. Nenhuma conferência do dinheiro pode recusar o trabalho certo.
    const PAPEIS = [['recepção', rita, true], ['dentista', davi, true], ['financeiro', fabio, false], ['administrador', ana, true]];
    for (const [papel, quem, cuidaDoPaciente] of PAPEIS) {
      const p = await criarPaciente(`Paciente da ${papel}`, matriz);
      const recusas = [];
      const faz = async (nome, fn) => { const r = await como(quem, fn, manter); if (r?.erro) recusas.push(`${nome}: ${r.erro}`); return r; };
      const mudar = (nome, id, sql, extra = []) => faz(nome, async () => { const r = await um(`UPDATE public.paciente_debitos SET ${sql} WHERE id = $1 RETURNING *`, [id, ...extra]); if (!r) throw new Error('nenhuma linha'); return r; });
      const recebe = async (nome, id, valor, liquido = valor) => { const r = await receber(quem, id, valor, liquido); if (r.erro) recusas.push(`${nome}: ${r.erro}`); return r; };
      const parcela = (nome, id, valores) => faz(nome, async () => (await um(`SELECT public.debito_parcelar($1, $2::jsonb) AS r`, [id, JSON.stringify(valores.map((valor, i) => ({ valor, vencimento: `2027-0${i + 1}-10` })))])).r);
      const desfaz = (nome, id) => mudar(nome, id, `status = 'pendente', estornado_em = clock_timestamp(), estorno_motivo = 'engano'`);

      const d = await faz('lançar débito', () => incluir('paciente_debitos', debito({ paciente_id: p, valor: 400 })));
      await mudar('corrigir valor e vencimento', d.id, `valor = 500, vencimento = '2027-01-05', descricao = 'Prótese e ajuste'`);
      const p1 = await recebe('receber em parte', d.id, 200, 190);
      await desfaz('desfazer a parte', p1.pago_id);
      const [q1, q2] = (await parcela('parcelar a parte desfeita', p1.pago_id, [120, 80])).ids;
      await recebe('receber a parte em duas vezes', q1, 120);
      await recebe('receber a segunda vez', q2, 80);
      const ids = (await parcela('parcelar o resto', d.id, [100, 100, 100])).ids;
      await recebe('receber a primeira parcela', ids[0], 100);
      await recebe('receber a terceira antes da segunda', ids[2], 100, 95);
      const p2 = await recebe('receber parte da segunda', ids[1], 40);
      await desfaz('desfazer essa parte', p2.pago_id);
      await mudar('cancelar o resto da segunda', ids[1], `status = 'cancelado', cancelado_motivo = 'Cortesia'`);
      check(G7, `${papel}: lança, corrige, recebe em parte, desfaz, parcela e cancela sem recusa, e a conta fecha`, recusas.length === 0 && (await saldo(p)).join() === '400,40', { recusas, saldo: await saldo(p) });

      recusas.length = 0;
      const aberta = await incluir('agendamentos', consulta({ paciente_id: p, status: 'fiado', data_hora: hora(-2, 12) }));
      const virou = await faz('receber o fiado em parte', async () => num((await um(`SELECT public.consulta_virar_debito($1) AS r`, [aberta.id])).r));
      await recebe('receber parte do fiado', virou, 50);
      const inteira = await incluir('agendamentos', consulta({ paciente_id: p, status: 'fiado', data_hora: hora(-3, 12) }));
      const naConsulta = (nome, id, sql) => faz(nome, async () => { const r = await um(`UPDATE public.agendamentos SET ${sql} WHERE id = $1 RETURNING *`, [id]); if (!r) throw new Error('nenhuma linha'); return r; });
      await naConsulta('receber o fiado inteiro', inteira.id, `status = 'concluido', valor_bruto = 200, valor_liquido = 190, data_pagamento = now(), formas = '[{"valor":200,"valor_liquido":190}]'`);
      await naConsulta('desfazer o recebimento', inteira.id, `status = 'fiado', estornado_em = clock_timestamp(), estorno_motivo = 'engano'`);
      check(G7, `${papel}: recebe fiado em parte e inteiro, e desfaz`, recusas.length === 0 && (await saldo(p)).join() === '450,390', { recusas, saldo: await saldo(p) });
      if (!cuidaDoPaciente) continue;

      recusas.length = 0;
      const marcada = await faz('marcar', () => incluir('agendamentos', consulta({ paciente_id: p, data_hora: hora(20 + quem.prof % 7, 12) })));
      await naConsulta('mudar o preço', marcada.id, `valor = 180, desconto = 30, valor_final = 150`);
      const conta = await faz('concluir sem receber', async () => num((await um(`SELECT public.consulta_virar_debito($1) AS r`, [marcada.id])).r));
      await mudar('cancelar a cobrança', conta, `status = 'cancelado', cancelado_motivo = 'Cortesia'`);
      await naConsulta('reabrir a consulta', marcada.id, `status = 'agendado', estornado_em = clock_timestamp(), estorno_motivo = 'reaberta'`);
      await naConsulta('concluir recebendo', marcada.id, `status = 'concluido', valor_bruto = 150, valor_liquido = 150, data_pagamento = now(), formas = '[{"valor":150,"valor_liquido":150}]'`);
      const solto = await faz('lançar tratamento', () => incluir('paciente_tratamentos', { paciente_id: p, clinica_id: matriz, procedimento: 'Placa', valor: 90, status: 'andamento', profissional_id: davi.prof }));
      await faz('marcar o tratamento como não pago', () => incluir('paciente_debitos', debito({ paciente_id: p, valor: 90, tratamento_id: solto.id })));

      const o = await faz('fazer orçamento', () => incluir('orcamentos', { clinica_id: matriz, paciente_id: p, profissional_id: davi.prof, status: 'em_aberto', valor_total: 1000, desconto: 0 }));
      const itens = [];
      for (const [i, v] of [700, 300].entries()) itens.push(await faz('pôr item', () => incluir('orcamento_itens', { clinica_id: matriz, orcamento_id: o.id, procedimento: `Item ${i + 1}`, valor_unitario: v, valor_total: v, ordem: i })));
      const passo = (nome, tabela, id, sql) => faz(nome, async () => { const r = await um(`UPDATE public.${tabela} SET ${sql} WHERE id = $1 RETURNING *`, [id]); if (!r) throw new Error('nenhuma linha'); return r; });
      const aprovar = async (valor) => {
        const t = [];
        for (const i of itens) {
          t.push(i.tratamento_id ? await passo('replanejar', 'paciente_tratamentos', i.tratamento_id, `status = 'planejado', valor = ${num(i.valor_total)}`)
            : await faz('criar tratamento', () => incluir('paciente_tratamentos', { paciente_id: p, clinica_id: matriz, procedimento: i.procedimento, valor: i.valor_total, status: 'planejado', orcamento_id: o.id, profissional_id: davi.prof })));
          i.tratamento_id = t.at(-1).id;
          await passo('ligar o item', 'orcamento_itens', i.id, `tratamento_id = '${i.tratamento_id}'`);
        }
        const c = await faz('cobrar o orçamento', () => incluir('paciente_debitos', { paciente_id: p, clinica_id: matriz, descricao: 'Orçamento aprovado', valor, status: 'pendente', orcamento_id: o.id }));
        await passo('aprovar', 'orcamentos', o.id, `status = 'aprovado', aprovado_em = now()`);
        return c;
      };
      const c1 = await aprovar(1000);
      await recebe('receber a entrada', c1.id, 300);
      await faz('desfazer a aprovação', async () => (await um(`SELECT public.orcamento_desfazer_aprovacao($1, 'mudou de ideia') AS r`, [o.id])).r);
      await passo('reabrir o orçamento', 'orcamentos', o.id, `status = 'em_aberto', recusado_em = NULL, motivo_recusa = NULL`);
      await passo('mudar o item', 'orcamento_itens', itens[0].id, `valor_unitario = 900, valor_total = 900`);
      itens[0].valor_total = 900;
      await passo('mudar o total', 'orcamentos', o.id, `valor_total = 1100, desconto = 100`);
      const c2 = await aprovar(800);
      await parcela('parcelar o orçamento', c2.id, [400, 400]);
      await recebe('receber a primeira parcela do orçamento', c2.id, 400);
      check(G7, `${papel}: conclui, cancela, reabre, aprova, desfaz, muda, aprova de novo e parcela sem recusa`, recusas.length === 0 && (await saldo(p)).join() === `${450 + 150 + 300 + 400},${390 + 90 + 400}`, { recusas, saldo: await saldo(p) });
    }
  });

  // ==================================================================
  // 8b. Lançamento gravado por versão antiga: a taxa vem num JSON da clínica
  // ==================================================================
  const GL = 'Lançamento de versão antiga';
  const json = (quem, valor, unidade = matriz) => como(quem, () => rows(`INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'lancamentos_meta', $2::jsonb)
      ON CONFLICT (clinica_id, chave) DO UPDATE SET valor = EXCLUDED.valor RETURNING id`, [unidade, JSON.stringify(valor)]), manter);
  const lancamento = (extra = {}) => ({ descricao: 'Venda de escova', valor: 1000, data: '2026-12-20', categoria: 'Geral', tipo: 'entrada', clinica_id: matriz, status: 'concluido', ...extra });
  const comTaxa = (valor, pct) => ({ forma: 'credito', forma_label: 'Cartão de crédito', taxa_id: 'credito_1x', taxa_nome: 'Crédito à vista', taxa_percentual: pct, valor_bruto: valor, valor_liquido: valor * (100 - pct) / 100 });
  const colunasDele = async (id) => Object.values(await um(`SELECT valor::float, valor_liquido::float, taxa_percentual::float, forma_pagamento FROM public.despesas WHERE id = $1`, [id])).join(' ');
  await cenario(GL, 'site', async () => {
    // O site antigo grava o lançamento e depois o JSON.
    const { id } = await como(ana, () => incluir('despesas', lancamento()), manter);
    await json(ana, { [`manual_${id}`]: comTaxa(1000, 5) });
    const novo = await colunasDele(id);
    await como(ana, () => rows(`UPDATE public.despesas SET valor = 2000 WHERE id = $1`, [id]), manter);
    const antesDoJson = await colunasDele(id);
    await json(ana, { [`manual_${id}`]: comTaxa(2000, 3) });
    const corrigido = await colunasDele(id);
    check(GL, 'lançado e corrigido no site antigo: as colunas têm a taxa e o líquido', novo === '1000 950 5 Cartão de crédito' && antesDoJson === '2000 1900 5 Cartão de crédito' && corrigido === '2000 1940 3 Cartão de crédito', { novo, antesDoJson, corrigido });
    await json(ana, { [`manual_${id}`]: { forma: 'pix', forma_label: 'Pix' } });
    const pix = await colunasDele(id);
    await json(ana, { [`manual_${id}`]: comTaxa(2000, 3) });
    await json(ana, {});
    check(GL, 'trocado para Pix ou sem forma: a taxa sai', pix === '2000   Pix' && (await colunasDele(id)) === '2000   ', { pix, sem: await colunasDele(id) });
    const outro = await incluir('despesas', lancamento());
    const torto = await json(ana, { manual_x: 5, [`manual_${'9'.repeat(30)}`]: comTaxa(1, 1), [`manual_${outro.id}`]: { taxa_percentual: 'muito', valor_liquido: '1e400' }, [`ag_${outro.id}`]: comTaxa(1000, 5) });
    await json(otto, { [`manual_${outro.id}`]: comTaxa(1000, 5) }, alheia);
    check(GL, 'JSON estranho não para a gravação, e o de outra clínica não mexe aqui', !torto.erro && (await colunasDele(outro.id)) === '1000   ', { torto, linha: await colunasDele(outro.id) });
    // A recepção não tem o Financeiro, e na versão antiga também manda o JSON inteiro ao receber uma consulta.
    const recepcao = await json(rita, { [`manual_${outro.id}`]: comTaxa(1000, 5) });
    const semFinanceiro = await colunasDele(outro.id);
    await json(fabio, { [`manual_${outro.id}`]: comTaxa(1000, 3) });
    check(GL, 'o JSON só muda o lançamento quando quem grava tem o Financeiro', !recepcao.erro && semFinanceiro === '1000   ' && (await colunasDele(outro.id)) === '1000 970 3 Cartão de crédito', { recepcao, semFinanceiro, fim: await colunasDele(outro.id) });
    // Nem antes de o lançamento nascer, com o número que ele vai ter; e o que o Financeiro gravou no JSON continua lá.
    const proximo = num((await um(`SELECT nextval(pg_get_serial_sequence('public.despesas', 'id')) AS n`)).n) + 1;
    const antesDeNascer = await json(rita, { [`manual_${proximo}`]: { valor_liquido: 1, forma_label: 'x' }, ag_1: { valor_liquido: 5 } });
    const nasceu = await como(fabio, () => um(`INSERT INTO public.despesas (descricao, valor, data, categoria, tipo, clinica_id, status) VALUES ('Kit', 1000, '2026-12-20', 'Geral', 'entrada', $1, 'concluido') RETURNING id`, [matriz]), manter);
    const guardado = (await um(`SELECT valor FROM public.configuracoes_clinica WHERE clinica_id = $1 AND chave = 'lancamentos_meta'`, [matriz])).valor;
    check(GL, 'nem quando o JSON chega antes do lançamento; e a parte do Financeiro continua no JSON', !antesDeNascer.erro && num(nasceu.id) === proximo && (await colunasDele(nasceu.id)) === '1000   '
      && guardado[`manual_${outro.id}`]?.taxa_percentual === 3 && guardado.ag_1?.valor_liquido === 5 && !(`manual_${proximo}` in guardado), { antesDeNascer, nasceu, proximo, linha: nasceu.id && await colunasDele(nasceu.id), guardado });
  });
  await cenario(GL, 'aplicativo', async () => {
    // O aplicativo antigo manda o JSON antes do lançamento.
    await json(ana, { 'manual_-900': comTaxa(400, 5) });
    await como(ana, () => enviarDoApp('despesas', { id: -900, ...lancamento({ valor: 400 }) }), manter);
    const novo = await colunasDele(-900);
    await json(ana, { 'manual_-900': comTaxa(800, 3) });
    const noMeio = await colunasDele(-900);
    await como(ana, () => enviarDoApp('despesas', { id: -900, ...lancamento({ valor: 800 }) }), manter);
    check(GL, 'lançado e corrigido no aplicativo antigo: o mesmo, com o JSON chegando antes', novo === '400 380 5 Cartão de crédito' && noMeio === novo && (await colunasDele(-900)) === '800 776 3 Cartão de crédito', { novo, noMeio, fim: await colunasDele(-900) });
    await como(ana, () => rows(`UPDATE public.despesas SET valor = 900, valor_liquido = NULL, taxa_id = NULL, taxa_nome = NULL, taxa_percentual = NULL, forma_pagamento = 'PIX' WHERE id = -900`), manter);
    check(GL, 'o que a versão de agora grava fica como ela gravou', (await colunasDele(-900)) === '900   PIX', await colunasDele(-900));
  });

  // ==================================================================
  // 9. Comissão
  // ==================================================================
  const G8 = 'Comissão';
  const regra = (gatilho, tipo, valor, extra = {}) => incluir('comissoes_regras', { profissional_id: davi.prof, clinica_id: matriz, gatilho, tipo, valor, ativo: true, ...extra });
  // Só as clínicas daqui: num banco com dados, outra comissão pode ter o mesmo número de origem.
  const comissoes = (origemId, status = null, origem = null) => rows(`SELECT id, valor_base::float AS base, percentual_comissao::float AS pct, valor_comissao::float AS valor, status, profissional_id::int AS prof, regra_id, gatilho, competencia::text AS dia, descricao
      FROM public.comissoes_lancamentos WHERE origem_id = $1 AND ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR origem = $3) AND clinica_id = ANY ($4::bigint[]) ORDER BY created_at, valor_comissao DESC`, [String(origemId), status, origem, [matriz, filial]]);
  const situacao = (id, status) => como(rita, () => rows(status === 'concluido' ? `UPDATE public.agendamentos SET status = $2 WHERE id = $1 RETURNING id` : `UPDATE public.agendamentos SET status = $2, estornado_em = clock_timestamp() WHERE id = $1 RETURNING id`, [id, status]), manter);
  const resumo = (l) => l.map((x) => `${x.valor}:${x.status}`).join(' ');
  await cenario(G8, 'consulta', async () => {
    const r30 = await regra('debito_recebido', 'percentual', 30);
    const c = await como(rita, () => incluir('agendamentos', consulta({ status: 'fiado', data_hora: hora(-1, 12) })), manter);
    check(G8, 'fiado não gera comissão', (await comissoes(c.id)).length === 0);
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'concluido', valor_bruto = 200, valor_liquido = 190, data_pagamento = '2026-12-02T01:30:00Z' WHERE id = $1`, [c.id]), manter);
    let l = await comissoes(c.id);
    check(G8, 'fiado recebido: 30% do líquido, para quem atendeu, no dia de Brasília', l.length === 1 && l[0].valor === 57 && l[0].base === 190 && l[0].pct === 30 && l[0].prof === davi.prof && l[0].dia === '2026-12-01' && l[0].status === 'pendente', l);
    await situacao(c.id, 'fiado');
    check(G8, 'desfeita: a pendente é cancelada', resumo(await comissoes(c.id)) === '57:cancelado', await comissoes(c.id));
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 200 WHERE id = $1`, [c.id]), manter);
    l = await comissoes(c.id, 'pendente');
    check(G8, 'recebida de novo: uma só ativa, com o valor novo', l.length === 1 && l[0].valor === 60, await comissoes(c.id));
    const completa = await um(`SELECT * FROM public.agendamentos WHERE id = $1`, [c.id]);
    const { created_at: _a, updated_at: _b, ...paraApp } = completa;
    await como(rita, () => enviarDoApp('agendamentos', paraApp), manter);
    await como(rita, () => rows(`UPDATE public.agendamentos SET observacoes = 'x' WHERE id = $1`, [c.id]), manter);
    check(G8, 'reenvio do aplicativo e mudança que não é de dinheiro não duplicam', (await comissoes(c.id, 'pendente')).length === 1, await comissoes(c.id));

    const pagas = await como(ana, async () => num((await um(`WITH p AS (UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE id = ANY ($1::uuid[]) AND status = 'pendente' RETURNING 1) SELECT count(*)::int AS n FROM p`, [[l[0].id]])).n), manter);
    const paga = await um(`SELECT status, pago_por, data_pagamento::text AS d, (now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS hoje FROM public.comissoes_lancamentos WHERE id = $1`, [l[0].id]);
    check(G8, 'pagar: só o administrador, com nome e data', pagas === 1 && paga.status === 'pago' && paga.pago_por === ana.nome && paga.d === paga.hoje, { pagas, paga });
    await situacao(c.id, 'cancelado');
    l = await comissoes(c.id, 'pendente');
    check(G8, 'desfeita depois de paga: entra o valor negativo a descontar, no mês de hoje', l.length === 1 && l[0].valor === -60 && l[0].dia === paga.hoje && /^Estorno/.test(l[0].descricao), await comissoes(c.id));
    await situacao(c.id, 'concluido');
    const ativas = (await comissoes(c.id)).filter((x) => x.status !== 'cancelado');
    check(G8, 'recebida outra vez: o desconto sai e vale o que já foi pago', resumo(ativas) === '60:pago', await comissoes(c.id));
    await como(rita, () => rows(`UPDATE public.agendamentos SET valor_liquido = 250, valor_final = 250 WHERE id = $1`, [c.id]), manter);
    l = await comissoes(c.id, 'pendente');
    check(G8, 'valor corrigido depois de paga: só a diferença', l.length === 1 && l[0].valor === 15 && /^Diferença/.test(l[0].descricao), await comissoes(c.id));
    await situacao(c.id, 'cancelado');
    l = await comissoes(c.id, 'pendente');
    check(G8, 'desfeita com diferença pendente: a mesma linha vira o estorno inteiro', l.length === 1 && l[0].valor === -60 && /^Estorno/.test(l[0].descricao), await comissoes(c.id));
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 250 WHERE id = $1`, [c.id]), manter);

    await como(ana, () => rows(`UPDATE public.comissoes_regras SET valor = 50 WHERE id = $1`, [r30.id]), manter);
    await como(rita, () => rows(`UPDATE public.agendamentos SET valor_liquido = 300, valor_final = 300 WHERE id = $1`, [c.id]), manter);
    l = await comissoes(c.id, 'pendente');
    const nova = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-3, 12), valor: 100, valor_final: 100 })), manter);
    check(G8, 'regra mudada depois: a consulta antiga segue nos 30% e a nova vai nos 50%', l[0].valor === 30 && (await comissoes(nova.id))[0].valor === 50, { antiga: await comissoes(c.id), nova: await comissoes(nova.id) });
    await como(ana, () => rows(`DELETE FROM public.comissoes_regras WHERE id = $1`, [r30.id]), manter);
    await situacao(nova.id, 'faltou');
    check(G8, 'regra excluída: a comissão continua, e ainda sai se a consulta for desfeita', resumo(await comissoes(nova.id)) === '50:cancelado', await comissoes(nova.id));
    const semRegra = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-4, 12) })), manter);
    const nenhuma = (await comissoes(semRegra.id)).length;
    await regra('debito_recebido', 'percentual', 10);
    await como(rita, () => rows(`UPDATE public.agendamentos SET valor_final = 180 WHERE id = $1`, [semRegra.id]), manter);
    check(G8, 'sem regra não há comissão, e regra criada depois não alcança o que já passou', nenhuma === 0 && (await comissoes(semRegra.id)).length === 0, await comissoes(semRegra.id));
  });
  await cenario(G8, 'consulta, casos', async () => {
    await regra('debito_recebido', 'percentual', 30);
    await regra('debito_recebido', 'valor_fixo', 10);
    await regra('debito_recebido', 'percentual', 20, { profissional_id: ana.prof });
    const c = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-1, 12) })), manter);
    check(G8, 'duas regras do mesmo gatilho: dois lançamentos', resumo(await comissoes(c.id)) === '60:pendente 10:pendente', await comissoes(c.id));
    await como(rita, () => rows(`UPDATE public.agendamentos SET profissional_id = $2 WHERE id = $1`, [c.id, ana.prof]), manter);
    const l = (await comissoes(c.id)).filter((x) => x.status !== 'cancelado');
    check(G8, 'trocar o profissional leva a comissão para a pessoa certa', l.length === 1 && l[0].prof === ana.prof && l[0].valor === 40, await comissoes(c.id));
    await como(rita, () => rows(`DELETE FROM public.agendamentos WHERE id = $1`, [c.id]), manter);
    check(G8, 'consulta excluída: comissão pendente cancelada', (await comissoes(c.id)).every((x) => x.status === 'cancelado'), await comissoes(c.id));
    const coberta = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-2, 12), valor: 0, valor_final: 0 })), manter);
    check(G8, 'consulta coberta por orçamento (valor 0) não gera', (await comissoes(coberta.id)).length === 0);
    const semProf = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-3, 12), profissional_id: null })), manter);
    const antes = (await comissoes(semProf.id)).length;
    await como(rita, () => rows(`UPDATE public.agendamentos SET profissional_id = $2 WHERE id = $1`, [semProf.id, davi.prof]), manter);
    check(G8, 'consulta sem profissional ganha a comissão quando ele é informado', antes === 0 && (await comissoes(semProf.id, 'pendente')).length === 2, await comissoes(semProf.id));
    const doApp = await como(rita, () => enviarDoApp('agendamentos', { id: -801, ...consulta({ status: 'concluido', data_hora: hora(-5, 12), data_pagamento: hora(-5, 13) }) }), manter);
    check(G8, 'marcada, atendida e recebida sem internet: a comissão nasce quando chega', !doApp.erro && (await comissoes(-801, 'pendente')).length === 2, doApp);
    await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1`, [paula]), manter);
    check(G8, 'excluir o paciente não tira a comissão do trabalho feito', (await comissoes(-801, 'pendente')).length === 2, await comissoes(-801));
  });
  await cenario(G8, 'débito', async () => {
    await regra('debito_recebido', 'percentual', 30);
    await regra('debito_recebido', 'valor_fixo', 50);
    const d = await como(rita, () => incluir('paciente_debitos', debito()), manter);
    const p = await receber(rita, d.id, 200, 180);
    const parte = await comissoes(p.pago_id);
    check(G8, 'parte paga: 30% do líquido da parte e a fração do valor fixo', JSON.stringify(parte.map((x) => x.valor)) === JSON.stringify([54, 20]), parte);
    await como(rita, async () => rows(`SELECT public.debito_parcelar($1, $2::jsonb)`, [d.id, JSON.stringify([{ valor: 100, vencimento: '2027-01-10' }, { valor: 200, vencimento: '2027-02-10' }])]), manter);
    const [a, b] = await rows(`SELECT id FROM public.paciente_debitos WHERE paciente_id = $1 AND status = 'pendente' ORDER BY parcela`, [paula]);
    await receber(rita, a.id, 100);
    const meia = await receber(rita, b.id, 50);
    await receber(rita, b.id, 150);
    const todas = [];
    for (const x of [p.pago_id, a.id, b.id, meia.pago_id]) todas.push(...(await comissoes(x)));
    const fixo = todas.filter((x) => x.pct === null).reduce((s, x) => s + x.valor, 0);
    const pct = todas.filter((x) => x.pct !== null).reduce((s, x) => s + x.valor, 0);
    check(G8, 'recebido inteiro em quatro pagamentos: o valor fixo soma 50 (e não 200) e o percentual, 30% do que entrou', fixo === 50 && Math.round(pct * 100) === 14400, { fixo, pct, todas });
    await como(rita, () => rows(`UPDATE public.paciente_debitos SET status = 'pendente', estornado_em = now() WHERE id = $1`, [p.pago_id]), manter);
    check(G8, 'estornar a parte cancela a comissão dela', (await comissoes(p.pago_id)).every((x) => x.status === 'cancelado'), await comissoes(p.pago_id));
    const c = await como(rita, () => incluir('agendamentos', consulta({ data_hora: hora(-2, 12) })), manter);
    const dc = await como(rita, async () => num((await um(`SELECT public.consulta_virar_debito($1) AS r`, [c.id])).r), manter);
    const zero = (await comissoes(c.id, null, 'agendamento')).length;
    await receber(rita, dc, 200);
    check(G8, 'consulta que virou débito: a comissão nasce quando o débito é recebido, uma vez', zero === 0 && (await comissoes(c.id, null, 'agendamento')).length === 0 && (await comissoes(dc, 'pendente')).length === 2, { zero, dc: await comissoes(dc) });
    const semDono = await como(rita, () => incluir('paciente_debitos', debito({ profissional_id: null })), manter);
    await receber(rita, semDono.id, 500);
    check(G8, 'débito sem profissional não gera comissão', (await comissoes(semDono.id)).length === 0);
  });
  await cenario(G8, 'tratamento e orçamento', async () => {
    await regra('tratamento_finalizado', 'percentual', 30);
    await regra('orcamento_aprovado', 'percentual', 5);
    const { o, tratamentos } = await orcamentoAprovado();
    const oc = await comissoes(o.id);
    check(G8, 'orçamento aprovado: 5% do total com desconto, para o profissional dele', resumo(oc) === '40:pendente' && oc[0].base === 800, oc);
    for (const t of tratamentos) await como(ana, () => rows(`UPDATE public.paciente_tratamentos SET status = 'concluido' WHERE id = $1`, [t.id]), manter);
    const t1 = await comissoes(tratamentos[0].id);
    const t2 = await comissoes(tratamentos[1].id);
    check(G8, 'tratamento concluído por outra pessoa: vai para quem executou, com o desconto repartido (480 + 320 = 800)',
      t1.length === 1 && t1[0].base === 480 && t1[0].valor === 144 && t1[0].prof === davi.prof && t2[0].base === 320 && t2[0].valor === 96, { t1, t2 });
    const pronto = await como(rita, () => enviarDoApp('orcamentos', { id: crypto.randomUUID(), clinica_id: matriz, paciente_id: joao, profissional_id: davi.prof, status: 'aprovado', aprovado_em: '2026-12-05T01:00:00Z', valor_total: 1000, desconto: 0 }), manter);
    const doApp = await comissoes(pronto.id);
    check(G8, 'orçamento aprovado sem internet: a comissão nasce quando chega, no dia da aprovação', resumo(doApp) === '50:pendente' && doApp[0].dia === '2026-12-04', { pronto, doApp });
    await como(davi, () => rows(`UPDATE public.paciente_tratamentos SET status = 'andamento' WHERE id = $1`, [tratamentos[0].id]), manter);
    check(G8, 'tratamento reaberto: comissão cancelada', resumo(await comissoes(tratamentos[0].id)) === '144:cancelado', await comissoes(tratamentos[0].id));
    await como(rita, () => rows(`SELECT public.orcamento_desfazer_aprovacao($1, 'desistiu')`, [o.id]), manter);
    check(G8, 'aprovação desfeita: comissão da aprovação cancelada, a do tratamento feito fica', resumo(await comissoes(o.id)) === '40:cancelado' && resumo(await comissoes(tratamentos[1].id)) === '96:pendente', { o: await comissoes(o.id), t: await comissoes(tratamentos[1].id) });
  });
  await cenario(G8, 'regra trocada', async () => {
    const velha = await regra('debito_recebido', 'percentual', 30);
    const c = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-1, 12) })), manter);
    const [l] = await comissoes(c.id);
    await como(ana, () => rows(`UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE id = $1`, [l.id]), manter);
    await como(ana, () => rows(`DELETE FROM public.comissoes_regras WHERE id = $1`, [velha.id]), manter);
    await regra('debito_recebido', 'percentual', 30);
    const guardada = await um(`SELECT regra_id FROM public.comissoes_lancamentos WHERE id = $1`, [l.id]);
    check(G8, 'a comissão lembra da regra de que nasceu, mesmo excluída', guardada.regra_id === velha.id, guardada);
    await situacao(c.id, 'fiado');
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'concluido', valor_liquido = 200 WHERE id = $1`, [c.id]), manter);
    const ativas = (await comissoes(c.id)).filter((x) => x.status !== 'cancelado');
    check(G8, 'regra excluída e criada de novo: a consulta desfeita e recebida outra vez não paga duas comissões', resumo(ativas) === '60:pago', await comissoes(c.id));
    // Sem o número da regra (gravada antes de ele ser guardado) vale o mesmo.
    const c2 = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-2, 12) })), manter);
    await db.query(`UPDATE public.comissoes_lancamentos SET status = 'pago', regra_id = NULL WHERE origem_id = $1 AND clinica_id = $2`, [String(c2.id), matriz]);
    await situacao(c2.id, 'fiado');
    await situacao(c2.id, 'concluido');
    const antigas = (await comissoes(c2.id)).filter((x) => x.status !== 'cancelado');
    check(G8, 'nem com a comissão antiga, que não guardou o número da regra', resumo(antigas) === '60:pago', await comissoes(c2.id));
  });
  await cenario(G8, 'numeração de todas as clínicas', async () => {
    await regra('debito_recebido', 'percentual', 30);
    const some = await criarPaciente('Paciente que sai', matriz);
    const c = await como(rita, () => incluir('agendamentos', consulta({ paciente_id: some, status: 'concluido', data_hora: hora(-1, 12) })), manter);
    const d = await cobrar(some, 500);
    await receber(rita, d.id, 500);
    await db.query(`UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE origem_id IN ($1, $2) AND clinica_id = $3`, [String(c.id), String(d.id), matriz]);
    await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1`, [some]), manter);
    const antes = [resumo(await comissoes(c.id)), resumo(await comissoes(d.id))];
    const r = [await como(otto, () => incluir('agendamentos', { ...consulta({ status: 'concluido', data_hora: hora(-1, 12), profissional_id: otto.prof }), id: num(c.id), paciente_id: olga, clinica_id: alheia }), manter),
      await como(otto, () => incluir('paciente_debitos', { ...debito({ status: 'pago', paciente_id: olga, clinica_id: alheia, profissional_id: otto.prof }), id: num(d.id) }), manter)];
    const depois = [resumo(await comissoes(c.id)), resumo(await comissoes(d.id))];
    check(G8, 'consulta ou débito de outra rede com o mesmo número não mexe na comissão', antes.join() === '60:pago,150:pago' && depois.join() === antes.join(), { r: r.map((x) => x.erro), antes, depois });
  });
  await cenario(G8, 'aprovado de novo', async () => {
    await regra('tratamento_finalizado', 'percentual', 30);
    const { o, tratamentos, d } = await orcamentoAprovado();
    await como(davi, () => rows(`UPDATE public.paciente_tratamentos SET status = 'concluido' WHERE id = $1`, [tratamentos[0].id]), manter);
    const primeira = (await comissoes(tratamentos[0].id))[0].valor;
    await receber(rita, d.id, 200);
    await como(rita, () => rows(`SELECT public.orcamento_desfazer_aprovacao($1, 'x')`, [o.id]), manter);
    // O item concluído cai de 600 para 300: 700 de itens, 100 de desconto.
    await como(rita, () => rows(`UPDATE public.orcamentos SET status = 'em_aberto', recusado_em = NULL, valor_total = 600, desconto = 100 WHERE id = $1`, [o.id]), manter);
    await como(rita, () => rows(`UPDATE public.orcamento_itens SET valor_unitario = 300, valor_total = 300 WHERE tratamento_id = $1`, [tratamentos[0].id]), manter);
    await como(rita, () => rows(`UPDATE public.orcamentos SET status = 'aprovado', aprovado_em = now() WHERE id = $1`, [o.id]), manter);
    const l = (await comissoes(tratamentos[0].id)).filter((x) => x.status !== 'cancelado');
    const t = await um(`SELECT valor::float AS v FROM public.paciente_tratamentos WHERE id = $1`, [tratamentos[0].id]);
    check(G8, 'aprovado de novo por menos: o tratamento feito e a comissão dele seguem o valor novo, com o desconto', primeira === 144 && t.v === 300 && l.length === 1 && l[0].valor === 77.14, { primeira, t, l });
  });
  await cenario(G8, 'valor fixo no orçamento', async () => {
    await regra('debito_recebido', 'valor_fixo', 50);
    const { o, d } = await orcamentoAprovado();
    const entrada = await receber(rita, d.id, 300);
    await como(rita, () => rows(`SELECT public.orcamento_desfazer_aprovacao($1, 'x')`, [o.id]), manter);
    await como(rita, () => rows(`UPDATE public.orcamentos SET status = 'em_aberto', recusado_em = NULL WHERE id = $1`, [o.id]), manter);
    const resto = await como(rita, () => incluir('paciente_debitos', { paciente_id: paula, clinica_id: matriz, descricao: 'De novo', valor: 500, status: 'pendente', orcamento_id: o.id }), manter);
    await como(rita, () => rows(`UPDATE public.orcamentos SET status = 'aprovado', aprovado_em = now() WHERE id = $1`, [o.id]), manter);
    await receber(rita, resto.id, 500);
    const fixo = [...(await comissoes(entrada.pago_id)), ...(await comissoes(resto.id))].map((x) => x.valor);
    check(G8, 'valor fixo: o orçamento desfeito e aprovado de novo, pago em 300 e 500, rende uma vez só', fixo.join() === '18.75,31.25', fixo);
  });
  await cenario(G8, 'gravação direta', async () => {
    const r30 = await regra('debito_recebido', 'percentual', 30);
    const c = await como(rita, () => incluir('agendamentos', consulta({ status: 'concluido', data_hora: hora(-1, 12) })), manter);
    const telaAntiga = { profissional_id: davi.prof, clinica_id: matriz, paciente_id: paula, agendamento_id: num(c.id), regra_id: r30.id, descricao: 'Comissão — recebimento', valor_base: 200, percentual_comissao: 30, valor_comissao: 60, status: 'pendente' };
    const [admin, comum] = [await como(ana, () => incluir('comissoes_lancamentos', telaAntiga), manter), await como(rita, () => incluir('comissoes_lancamentos', telaAntiga), manter)];
    const total = await um(`SELECT count(*)::int AS n FROM public.comissoes_lancamentos WHERE clinica_id = $1`, [matriz]);
    check(G8, 'cópia mandada por tela ou aplicativo antigo é descartada sem erro e não duplica', !admin?.erro && !comum?.erro && total.n === 1, { admin, comum, total });
    const [copia, deOutra] = [crypto.randomUUID(), crypto.randomUUID()];
    await como(rita, () => incluir('comissoes_lancamentos', { id: copia, ...telaAntiga }), manter);
    await como(otto, () => incluir('comissoes_lancamentos', { id: deOutra, ...telaAntiga }), manter);
    const tirar = await rows(`SELECT linha_id FROM public.sync_exclusoes WHERE tabela = 'comissoes_lancamentos' AND linha_id IN ($1, $2) AND clinica_id = $3`, [copia, deOutra, matriz]);
    check(G8, 'e entra na lista do que o computador tem de apagar, para ele não mostrar duas', tirar.map((x) => x.linha_id).join() === copia, tirar);
    const ajuste = await como(ana, () => incluir('comissoes_lancamentos', { profissional_id: davi.prof, clinica_id: matriz, descricao: 'Bônus', valor_base: 0, valor_comissao: 80, status: 'pendente' }), manter);
    const ajusteComum = await como(rita, () => incluir('comissoes_lancamentos', { profissional_id: davi.prof, clinica_id: matriz, descricao: 'Bônus', valor_base: 0, valor_comissao: 80 }));
    check(G8, 'ajuste à mão é só do administrador', ajuste.origem === 'ajuste' && ajuste.competencia !== null && ajusteComum.codigo === '42501', { ajuste, ajusteComum });
    const [l] = await comissoes(c.id);
    const pagar = (quem, ids, data = null) => como(quem, async () => num((await um(`WITH p AS (UPDATE public.comissoes_lancamentos SET status = 'pago', data_pagamento = $2::date WHERE id = ANY ($1::uuid[]) AND status = 'pendente' RETURNING 1) SELECT count(*)::int AS n FROM p`, [ids, data])).n), manter);
    const [naoAdmin, deFora, futuro, vazia] = [await pagar(davi, [l.id]), await pagar(otto, [l.id]), await pagar(ana, [l.id], '2099-01-01'), await pagar(ana, [])];
    check(G8, 'pagar: quem não administra não muda nenhuma linha, e data futura é recusada', naoAdmin === 0 && deFora === 0 && futuro.dica === 'data_futura' && vazia === 0, { naoAdmin, deFora, futuro, vazia });
    await pagar(ana, [l.id, ajuste.id], '2026-12-10');
    check(G8, 'pagar de novo não conta o que já está pago', (await pagar(ana, [l.id, ajuste.id])) === 0);
    const doDavi = await como(davi, () => rows(`SELECT id FROM public.comissoes_lancamentos`));
    const daRita = await como(rita, () => rows(`SELECT id FROM public.comissoes_lancamentos`));
    check(G8, 'cada um vê a sua; quem não cuida do dinheiro não vê a dos outros', doDavi.length === 2 && daRita.length === 0, [doDavi.length, daRita.length]);
    const forjada = await como(ana, () => um(`UPDATE public.comissoes_lancamentos SET origem_id = 'x', status = 'pendente' WHERE id = $1 RETURNING *`, [l.id]), manter);
    check(G8, 'o administrador desfaz o pagamento, mas a origem não muda', forjada.origem_id === String(c.id) && forjada.status === 'pendente' && forjada.pago_por === null && forjada.data_pagamento === null, forjada);
    const copiaVelha = await como(ana, () => um(`UPDATE public.comissoes_lancamentos SET status = 'pago', valor_comissao = 999, percentual_comissao = 90, profissional_id = $2, competencia = '2020-01-01' WHERE id = $1 RETURNING valor_comissao::float AS valor, percentual_comissao::float AS pct, profissional_id::int AS prof, competencia::text AS dia`, [l.id, rita.prof]));
    const doAjuste = await como(ana, () => um(`UPDATE public.comissoes_lancamentos SET valor_comissao = 90 WHERE id = $1 RETURNING valor_comissao::float AS valor`, [ajuste.id]));
    check(G8, 'valor, dono e mês da comissão de regra são do banco; o ajuste à mão, do administrador', copiaVelha.valor === 60 && copiaVelha.pct === 30 && copiaVelha.prof === davi.prof && copiaVelha.dia !== '2020-01-01' && doAjuste.valor === 90, { copiaVelha, doAjuste });
    await situacao(c.id, 'fiado');
    const ressuscitar = await como(ana, () => rows(`UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE id = $1`, [l.id]));
    check(G8, 'comissão cancelada com o recebimento não é paga pela cópia velha', ressuscitar.dica === 'comissao_cancelada', ressuscitar);
    await situacao(c.id, 'concluido');
    const antiga = await incluir('comissoes_lancamentos', { profissional_id: davi.prof, clinica_id: matriz, paciente_id: joao, descricao: 'De antes', valor_base: 1, valor_comissao: 1, status: 'pendente' });
    await db.query('ALTER TABLE public.comissoes_lancamentos DISABLE TRIGGER trg_comissoes_lancamentos_conferir');
    await db.query(`UPDATE public.comissoes_lancamentos SET status = 'pago', data_pagamento = '2099-01-01' WHERE id = $1`, [antiga.id]);
    await db.query('ALTER TABLE public.comissoes_lancamentos ENABLE TRIGGER trg_comissoes_lancamentos_conferir');
    const semBarrar = await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1 RETURNING id`, [joao]));
    check(G8, 'comissão antiga paga com o dia errado não impede excluir o paciente', !semBarrar.erro && semBarrar.length === 1, semBarrar);
    await db.query(`DELETE FROM public.agendamentos WHERE profissional_id = $1`, [davi.prof]);
    await db.query(`UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE origem_id = $1 AND clinica_id = $2`, [String(c.id), matriz]);
    const dd = await incluir('paciente_debitos', debito({ status: 'pago', data_pagamento: hora(-1, 12) }));
    await db.query(`UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE origem_id = $1 AND clinica_id = $2`, [String(dd.id), matriz]);
    const some = await rows(`DELETE FROM public.profissionais WHERE id = $1 RETURNING id`, [davi.prof]).catch((e) => ({ erro: e.message }));
    check(G8, 'excluir o profissional não esbarra na comissão paga', !some.erro && some.length === 1, some);
  });

  // ==================================================================
  // 10. Horário ocupado
  // ==================================================================
  const G9 = 'Agenda: horário ocupado';
  const marcar = (quem, extra = {}, opcoes = manter) => como(quem, () => incluir('agendamentos', consulta(extra)), opcoes);
  const ocupado = (r) => r?.codigo === 'P0001' && r.dica === 'horario_ocupado';
  await cenario(G9, 'site', async () => {
    const as = (h, m = 0) => ({ data_hora: hora(20, h, m) });
    const nove = await marcar(rita, { ...as(9), duracao_minutos: 60 });
    const testes = [
      ['mesma hora', { ...as(9) }, true], ['no meio da outra', { ...as(9, 30) }, true], ['começa antes e invade', { ...as(8, 45) }, true], ['engole a outra', { ...as(8, 30), duracao_minutos: 120 }, true],
      ['encostada depois', { ...as(10) }, false], ['encostada antes', { ...as(8, 30) }, false], ['outro profissional', { ...as(9), profissional_id: ana.prof }, false],
      ['sem profissional', { ...as(9), profissional_id: null }, false], ['já concluída', { ...as(9), status: 'concluido' }, false], ['escolheu encaixar', { ...as(9), encaixe: true }, false],
    ];
    const deu = [];
    for (const [nome, extra, espera] of testes) { const r = await marcar(rita, extra, {}); if (ocupado(r) !== espera || (r.erro && !espera)) deu.push(`${nome}: ${r.erro || 'passou'}`); }
    check(G9, 'recusa o que se sobrepõe e deixa o que encosta, o de outra pessoa e o encaixe', deu.length === 0, deu.join(' | '));
    const naFilial = await como(davi, () => incluir('agendamentos', consulta({ ...as(9), clinica_id: filial, paciente_id: null })));
    check(G9, 'vale entre unidades, e a frase diz que é em outra', ocupado(naFilial) && /outra unidade/.test(naFilial.erro), naFilial);

    const enc = await marcar(rita, { ...as(9, 30), encaixe: true });
    const livres = [];
    for (const [nome, sql] of [['cancelar', `status = 'cancelado'`], ['faltou', `status = 'faltou'`], ['concluir', `status = 'concluido'`], ['fiado', `status = 'fiado'`], ['mudar o procedimento', `procedimento = 'Outro'`], ['encurtar', `duracao_minutos = 15`]]) {
      const r = await como(rita, () => rows(`UPDATE public.agendamentos SET encaixe = false, ${sql} WHERE id = $1 RETURNING id`, [enc.id]));
      if (r.erro || r.length !== 1) livres.push(`${nome}: ${r.erro}`);
    }
    check(G9, 'cancelar, faltou, concluir, receber e mudar o texto nunca são barrados', livres.length === 0, livres.join(' | '));
    const esticar = await como(rita, () => rows(`UPDATE public.agendamentos SET duracao_minutos = 45, encaixe = false WHERE id = $1`, [enc.id]));
    check(G9, 'esticar por cima de outra é conferido', ocupado(esticar), esticar);
    const mudou = await como(rita, () => um(`UPDATE public.agendamentos SET data_hora = $2 WHERE id = $1 RETURNING encaixe`, [enc.id, hora(20, 14)]), manter);
    const volta = await como(rita, () => rows(`UPDATE public.agendamentos SET data_hora = $2 WHERE id = $1`, [enc.id, hora(20, 9)]));
    check(G9, 'encaixe levado para horário livre deixa de ser encaixe, e a próxima mudança é conferida', mudou.encaixe === false && ocupado(volta), { mudou, volta });
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [nove.id]), manter);
    await marcar(rita, { ...as(9) });
    const revive = await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'agendado' WHERE id = $1`, [nove.id]));
    check(G9, 'cancelada libera o horário; voltar a valer com ele tomado é conferido', ocupado(revive), revive);

    await db.query(`INSERT INTO public.profissionais_horarios (profissional_id, clinica_id, intervalo_minutos, limite_simultaneo) VALUES ($1, $2, 40, 2)`, [davi.prof, matriz]);
    const r1 = await marcar(rita, { ...as(16), duracao_minutos: 60 });
    const r2 = await marcar(rita, { ...as(16), duracao_minutos: 30 });
    const r3 = await marcar(rita, { ...as(16, 30), duracao_minutos: 30 });
    const r4 = await marcar(rita, { ...as(16, 15), duracao_minutos: 15 });
    check(G9, 'limite de 2 ao mesmo tempo: duas em sequência contam uma; a terceira junto não entra', !r1.erro && !r2.erro && !r3.erro && ocupado(r4), { r1: r1.erro, r2: r2.erro, r3: r3.erro, r4 });
    await marcar(rita, { ...as(19), duracao_minutos: 30 });
    await marcar(rita, { ...as(19, 30), duracao_minutos: 30 });
    const longa = await marcar(rita, { ...as(19), duracao_minutos: 60 });
    check(G9, 'uma consulta longa por cima de duas em sequência é a segunda, não a terceira', !longa.erro && longa.encaixe === false, longa);
    const semDuracao = await marcar(rita, { ...as(18), duracao_minutos: null });
    check(G9, 'sem duração informada usa o intervalo do profissional', num(semDuracao.duracao_minutos) === 40, semDuracao);
    await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    const servidor = await incluir('agendamentos', consulta({ ...as(9) })).catch((e) => ({ erro: e.message }));
    await limparClaims();
    check(G9, 'rotina do servidor não é barrada', !servidor.erro, servidor);
  });
  await cenario(G9, 'aplicativo', async () => {
    const quando = hora(21, 12);
    const primeira = await marcar(rita, { data_hora: quando });
    // Aplicativo antigo: manda nulo no que não conhece e sempre 60 minutos.
    const linha = { id: -901, ...consulta({ data_hora: quando, duracao_minutos: 60, paciente_id: joao }), grupo_id: null, parte_indice: null, parte_total: null, parte_titulo: null };
    const chegou = await como(rita, () => enviarDoApp('agendamentos', linha), manter);
    check(G9, 'marcada sem internet em horário que foi ocupado: entra como encaixe, sem se perder', !chegou.erro && chegou.encaixe === true && chegou.parte_indice === 0 && chegou.parte_total === 1, chegou);
    const avisos = await rows(`SELECT user_id, mensagem FROM public.notificacoes WHERE user_id = ANY ($1::uuid[]) AND titulo LIKE 'Consulta marcada sem internet%'`, [[rita.sub, davi.sub]]);
    check(G9, 'quem marcou e quem atende são avisados', new Set(avisos.map((a) => a.user_id)).size === 2 && avisos.every((a) => /João Paciente/.test(a.mensagem) && /encaixe/.test(a.mensagem)), avisos);
    const reenvio = await como(rita, () => enviarDoApp('agendamentos', { ...linha, procedimento: 'Avaliação' }), manter);
    check(G9, 'reenvio da mesma consulta passa, guarda o encaixe e não avisa de novo', !reenvio.erro && reenvio.encaixe === true && reenvio.procedimento === 'Avaliação'
      && (await rows(`SELECT 1 FROM public.notificacoes WHERE user_id = $1 AND titulo LIKE 'Consulta marcada sem internet%'`, [rita.sub])).length === 1, reenvio);
    const livre = await como(rita, () => enviarDoApp('agendamentos', { ...linha, id: -902, data_hora: hora(21, 15) }), manter);
    const mudou = await como(rita, () => enviarDoApp('agendamentos', { ...linha, id: -902, data_hora: quando }));
    check(G9, 'edição que cai em horário ocupado é recusada com a dica, para o aplicativo reenviar como encaixe', livre.encaixe === false && ocupado(mudou), { livre, mudou });
    const comEncaixe = await como(rita, () => enviarDoApp('agendamentos', { ...linha, id: -902, data_hora: quando, encaixe: true }), manter);
    check(G9, 'reenviada com encaixe, entra', !comEncaixe.erro && comEncaixe.encaixe === true, comEncaixe);
    check(G9, 'a primeira consulta continua onde estava', +new Date((await um(`SELECT data_hora FROM public.agendamentos WHERE id = $1`, [primeira.id])).data_hora) === +new Date(quando));

    // 12h em UTC: 9h em Brasília, 8h em Manaus, 7h no Acre.
    const horaNoAviso = {};
    for (const [fuso, id] of [[null, -911], ['America/Manaus', -912], ['America/Rio_Branco', -913]]) {
      await db.query(`UPDATE public.clinicas SET fuso_horario = $2 WHERE id = $1`, [matriz, fuso]);
      await db.query(`DELETE FROM public.notificacoes WHERE user_id = $1`, [rita.sub]);
      await como(rita, () => enviarDoApp('agendamentos', { ...linha, id }), manter);
      horaNoAviso[fuso] = (await um(`SELECT substring(mensagem FROM 'às (\\d\\d:\\d\\d)') AS h FROM public.notificacoes WHERE user_id = $1`, [rita.sub]))?.h;
    }
    check(G9, 'o aviso de encaixe diz a hora no fuso da clínica', horaNoAviso.null === '09:00' && horaNoAviso['America/Manaus'] === '08:00' && horaNoAviso['America/Rio_Branco'] === '07:00', horaNoAviso);
  });

  await cenario(G9, 'aviso a quem atende', async () => {
    const avisos = (quem) => rows(`SELECT titulo, mensagem FROM public.notificacoes WHERE user_id = $1 AND tipo = 'agenda' ORDER BY id`, [quem.sub]);
    const nomeDe = async (quem) => (await um('SELECT nome FROM public.profissionais WHERE id = $1', [quem.prof])).nome;
    const [recepcao, casa] = [await nomeDe(rita), (await um('SELECT nome FROM public.clinicas WHERE id = $1', [matriz])).nome];
    const c = await marcar(rita, { data_hora: hora(22, 17) });
    const marcada = await avisos(davi);
    check(G9, 'a recepção marca: quem atende é avisado, com o paciente, a hora da clínica, a unidade e quem marcou',
      marcada.length === 1 && marcada[0].titulo === 'Nova consulta para você' && marcada[0].mensagem.startsWith('Paula Paciente, ')
      && marcada[0].mensagem.endsWith(` às 14:00 (${casa}). Marcada por ${recepcao}.`), marcada);
    check(G9, 'e só ele: a recepção não recebe nada', (await avisos(rita)).length === 0);
    await como(rita, () => rows(`UPDATE public.agendamentos SET procedimento = 'Outro', status = 'confirmado' WHERE id = $1`, [c.id]), manter);
    check(G9, 'confirmar e mudar o texto não avisam', (await avisos(davi)).length === 1);
    await como(rita, () => rows(`UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [c.id]), manter);
    const cancelada = (await avisos(davi)).slice(1);
    check(G9, 'a recepção cancela: outro aviso, com quem cancelou', cancelada.length === 1 && cancelada[0].titulo === 'Consulta cancelada' && cancelada[0].mensagem.endsWith(`Cancelada por ${recepcao}.`), cancelada);

    const propria = await marcar(davi, { data_hora: hora(22, 18) });
    await como(davi, () => rows(`UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [propria.id]), manter);
    await marcar(rita, { data_hora: hora(-3, 17) });
    await marcar(rita, { data_hora: hora(22, 19), tipo_registro: 'debito_manual' });
    await marcar(rita, { data_hora: hora(22, 20), profissional_id: null });
    await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await incluir('agendamentos', consulta({ data_hora: hora(22, 21) }));
    await limparClaims();
    check(G9, 'não avisa do que a própria pessoa fez, do que já passou, de cobrança, de consulta sem profissional nem de carga do servidor', (await avisos(davi)).length === 2, await avisos(davi));

    const quando = hora(23, 12);
    await marcar(rita, { data_hora: quando });
    await como(rita, () => enviarDoApp('agendamentos', { id: -921, ...consulta({ data_hora: quando, paciente_id: joao }) }), manter);
    const doisDoApp = (await avisos(davi)).slice(3);
    check(G9, 'marcada sem internet em horário ocupado: um aviso só, o do encaixe', doisDoApp.length === 1 && /encaixe/.test(doisDoApp[0].mensagem), doisDoApp);
  });

  // ==================================================================
  // 11. Lembrete, Google e lista de pacientes
  // ==================================================================
  const G10 = 'Lembrete, Google e lista de pacientes';
  await cenario(G10, 'lembrete', async () => {
    const c = await marcar(rita, { data_hora: hora(22, 12) });
    const marca1 = () => db.query(`INSERT INTO public.lembretes_agenda (agendamento_id, clinica_id, canal) VALUES ($1, $2, 'email')`, [c.id, matriz]);
    const marcas = async () => (await um(`SELECT count(*)::int AS n FROM public.lembretes_agenda WHERE agendamento_id = $1`, [c.id])).n;
    await marca1();
    await como(rita, () => rows(`UPDATE public.agendamentos SET procedimento = 'Outro' WHERE id = $1`, [c.id]), manter);
    const fica = await marcas();
    await como(rita, () => rows(`UPDATE public.agendamentos SET data_hora = $2 WHERE id = $1`, [c.id, hora(22, 15)]), manter);
    check(G10, 'remarcada volta a receber lembrete; mudar outra coisa não', fica === 1 && (await marcas()) === 0, { fica, depois: await marcas() });
    await marca1();
    await db.query('SAVEPOINT unidade');
    const foi = await como(ana, () => rows(`UPDATE public.agendamentos SET clinica_id = $2 WHERE id = $1 RETURNING id`, [c.id, filial]), manter);
    check(G10, 'a consulta que muda de unidade também: o endereço que o paciente recebeu não vale mais', foi.length === 1 && (await marcas()) === 0, { foi, depois: await marcas() });
    await db.query('ROLLBACK TO SAVEPOINT unidade');
    const trocou = await como(rita, () => rows(`UPDATE public.agendamentos SET paciente_id = $2 WHERE id = $1 RETURNING id`, [c.id, joao]), manter);
    check(G10, 'e a que passa para outro paciente: quem ficou com o horário ainda não foi avisado', trocou.length === 1 && (await marcas()) === 0, { trocou, depois: await marcas() });
    await db.query('ROLLBACK TO SAVEPOINT unidade');
    await db.query(`DELETE FROM public.lembretes_agenda WHERE agendamento_id = $1`, [c.id]);

    await db.query(`INSERT INTO public.google_conexoes (profissional_id, refresh_token_cifrado) VALUES ($1, 'x')`, [davi.prof]);
    await marcar(rita, { data_hora: hora(-22, 12), status: 'concluido' });
    const naFila = async () => { const l = (await rows(`SELECT agendamento_id FROM public.google_fila WHERE agendamento_id IN (SELECT id FROM public.agendamentos WHERE profissional_id = $1)`, [davi.prof])).map((x) => num(x.agendamento_id)); await db.query(`DELETE FROM public.google_fila`); return l; };
    await naFila();
    await db.query(`UPDATE public.profissionais SET ativo = false WHERE id = $1`, [davi.prof]);
    const desligado = await naFila();
    await db.query(`UPDATE public.profissionais SET nome = 'Davi D.' WHERE id = $1`, [davi.prof]);
    const soNome = await naFila();
    await db.query(`DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [davi.prof, matriz]);
    const saiu = await naFila();
    check(G10, 'quem sai ou é desligado tem as consultas futuras refeitas no Google; as passadas, não', desligado.join() === String(num(c.id)) && soNome.length === 0 && saiu.join() === String(num(c.id)), { desligado, soNome, saiu });
    // O acesso retirado lá no Google deixa a conexão aqui, inativa: a consulta entra na fila para a agenda dizer que ela não foi.
    await db.query(`UPDATE public.google_conexoes SET ativo = false WHERE profissional_id = $1`, [davi.prof]);
    const semAcesso = await marcar(rita, { data_hora: hora(24, 12) });
    const naoFoi = await naFila();
    await db.query(`DELETE FROM public.google_conexoes WHERE profissional_id = $1`, [davi.prof]);
    await marcar(rita, { data_hora: hora(24, 15) });
    const semConexao = await naFila();
    check(G10, 'conexão que perdeu o acesso entra na fila, para a agenda avisar; quem desligou por aqui, não', naoFoi.join() === String(num(semAcesso.id)) && semConexao.length === 0, { semAcesso, naoFoi, semConexao });

    await db.query(`UPDATE public.pacientes SET cpf = '123.456.789-00' WHERE id = $1`, [joao]);
    await incluir('paciente_debitos', debito({ paciente_id: joao }));
    const busca = await como(rita, () => rows(`SELECT id, situacao, tem_debito FROM public.v_pacientes_lista WHERE nome_busca LIKE '%joao pac%' AND cpf_digitos LIKE '%456789%'`));
    const fora = await como(otto, () => rows(`SELECT id FROM public.v_pacientes_lista WHERE id = $1`, [joao]));
    check(G10, 'lista de pacientes acha sem acento e pelos números, e respeita a clínica', busca.length === 1 && busca[0].id === joao && busca[0].tem_debito === true && !fora.erro && fora.length === 0, { busca, fora });
  });
  await cenario(G10, 'fuso', async () => {
    const nova = async (uf, fuso) => (await incluir('clinicas', { nome: `Fuso ${uf} ${marca}`, rede_id: rede.id, uf, ...(fuso === undefined ? {} : { fuso_horario: fuso }) })).id;
    const fusoDe = async (id) => (await um(`SELECT fuso_horario AS f FROM public.clinicas WHERE id = $1`, [id])).f;
    const mudar = async (id, dados) => { await db.query(`UPDATE public.clinicas SET ${Object.keys(dados).map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...Object.values(dados)]); return fusoDe(id); };
    const [am, ac, sp, pe, oesteDoAm] = [await nova('am'), await nova('AC', null), await nova('SP'), await nova('PE', 'America/Recife'), await nova('AM', 'America/Rio_Branco')];
    const nasce = await Promise.all([am, ac, sp, pe, oesteDoAm].map(fusoDe));
    check(G10, 'clínica nasce no fuso do estado, e o que a pessoa escolheu fica', nasce.join() === 'America/Manaus,America/Rio_Branco,America/Sao_Paulo,America/Recife,America/Rio_Branco', nasce);
    const mudou = [await mudar(sp, { uf: 'MT' }), await mudar(sp, { uf: 'SP' }), await mudar(pe, { uf: 'BA' }), await mudar(pe, { uf: 'RO', fuso_horario: 'America/Bahia' }), await mudar(am, { uf: 'am', fuso_horario: 'America/Sao_Paulo' }), await mudar(am, { nome: 'Outro' })];
    check(G10, 'mudar de estado leva para o fuso de lá; escolher outro sem mudar de estado vale', mudou.join() === 'America/Manaus,America/Sao_Paulo,America/Recife,America/Bahia,America/Sao_Paulo,America/Sao_Paulo', mudou);
  });
  await cenario(G10, 'colunas da lista', async () => {
    // A mesma conta de semAcento (lib/textoBusca.ts), que o aplicativo usa.
    const semAcento = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const nomesDeTeste = ['João', 'JOSÉ da Conceição', 'João'.normalize('NFD'), 'Ñandú Çelik', 'Zoë Brontë', 'ana maria', '', null, 'Ngô Bảo'];
    const doBanco = await rows(`SELECT public.texto_busca(x) AS b FROM unnest($1::text[]) WITH ORDINALITY AS u(x, i) ORDER BY i`, [nomesDeTeste]);
    check(G10, 'a busca sem acento é a mesma no banco e no aplicativo', nomesDeTeste.every((x, i) => doBanco[i].b === semAcento(x)), doBanco);
    const linha = async (id) => como(rita, () => um(`SELECT situacao, tem_debito, procedimentos_pendentes AS proc, ultima_consulta FROM public.v_pacientes_lista WHERE id = $1`, [id]));
    const vazia = await linha(joao);
    const d = await incluir('paciente_debitos', debito({ paciente_id: joao }));
    const devendo = await linha(joao);
    await db.query(`UPDATE public.paciente_debitos SET status = 'cancelado' WHERE id = $1`, [d.id]);
    await incluir('agendamentos', consulta({ paciente_id: joao, status: 'fiado', data_hora: hora(-3, 12) }));
    const fiado = await linha(joao);
    check(G10, 'com débito: o pendente e a consulta em aberto contam, o cancelado não', vazia.tem_debito === false && devendo.tem_debito === true && fiado.tem_debito === true && fiado.situacao === 'ativo' && fiado.ultima_consulta !== null, { vazia, devendo, fiado });
    for (const [procedimento, status] of [['Coroa em porcelana', 'planejado'], ['Restauração', 'andamento'], ['Canal', 'concluido'], ['Extração', 'cancelado']]) await incluir('paciente_tratamentos', { paciente_id: joao, clinica_id: matriz, procedimento, valor: 1, status });
    const comTratamento = await linha(joao);
    const quantos = await como(rita, () => um(`SELECT count(*)::int AS n, count(DISTINCT id)::int AS d FROM public.v_pacientes_lista`));
    check(G10, 'tratamento pendente entra sem acento, o terminado e o cancelado não, e ninguém aparece duas vezes', /coroa em porcelana/.test(comTratamento.proc) && /restauracao/.test(comTratamento.proc) && !/canal|extracao/.test(comTratamento.proc) && quantos.n === quantos.d, { comTratamento, quantos });
  });

  // ==================================================================
  // 11b. Chamada na TV: a senha de uma consulta
  // ==================================================================
  const G12 = 'Chamada na TV: senha';
  await cenario(G12, 'senha', async () => {
    await incluir('configuracoes_clinica', { clinica_id: matriz, chave: 'chamada_tv', valor: { mostrar: 'senha' } });
    const [c1, c2] = [await marcar(rita, { data_hora: hora(0, 12) }), await marcar(rita, { data_hora: hora(0, 14), paciente_id: joao })];
    const chamar = async (extra) => { const r = await como(rita, () => incluir('chamadas', { clinica_id: matriz, ...extra }), manter); return r.erro ? r.erro : num(r.senha); };
    const n = [await chamar({ agendamento_id: c1.id, local: 'Sala 1' }), await chamar({ agendamento_id: c2.id }), await chamar({ agendamento_id: c1.id, local: 'Sala 2' }), await chamar({ paciente_id: paula }), await chamar({ paciente_id: paula })];
    check(G12, 'chamar de novo a mesma consulta repete a senha, em qualquer sala; outra consulta tem a dela', n[2] === n[0] && n[1] === n[0] + 1 && n[3] === n[0] + 2 && n[4] === n[3], n);
    await db.query(`UPDATE public.chamadas SET created_at = created_at - interval '1 day' WHERE clinica_id = $1`, [matriz]);
    const noOutroDia = await chamar({ agendamento_id: c1.id });
    check(G12, 'no dia seguinte a consulta recebe outra', noOutroDia === n[0] + 3, { n, noOutroDia });
    const dita = await chamar({ agendamento_id: c2.id, senha: 77 });
    check(G12, 'a senha que a recepção informa é respeitada', dita === 77 && (await chamar({ agendamento_id: c2.id })) === 77, dita);
    await db.query(`UPDATE public.configuracoes_clinica SET valor = '{"mostrar":"nome"}' WHERE clinica_id = $1 AND chave = 'chamada_tv'`, [matriz]);
    const porNome = await como(rita, () => incluir('chamadas', { clinica_id: matriz, agendamento_id: c1.id }), manter);
    check(G12, 'clínica que mostra o nome não gasta senha', porNome.senha === null && porNome.nome_exibicao === 'Paula P.', porNome);
    const excluido = await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1 RETURNING id`, [paula]), manter);
    check(G12, 'paciente chamado pelo nome pode ser excluído, e as chamadas dele vão junto', !excluido.erro && excluido.length === 1
      && (await um(`SELECT count(*)::int AS n FROM public.chamadas WHERE paciente_id = $1 OR nome_exibicao = 'Paula P.'`, [paula])).n === 0, excluido);
  });

  // ==================================================================
  // 12. Cópia de segurança
  // ==================================================================
  const G11 = 'Cópia de segurança';
  // Devolver uma cópia segura as gravações de quase todas as tabelas até o cenário acabar. Num banco grande passa de um minuto,
  // e quem está gravando lê erro. No banco de teste roda sempre; no de verdade, só a pedido, com as clínicas fechadas.
  const cenarioDaCopia = COM_COPIA ? cenario : async () => undefined;
  await cenarioDaCopia(G11, 'cópia', async () => {
    const DE_FORA = new Set(['backups', 'backup_partes', 'ortus_schema_migrations', 'falhas_servidor', 'rotinas_execucoes', 'alertas_operacao', 'limites_publicos', 'armazenamento_envios',
      'google_oauth_estados', 'google_fila', 'google_bloqueios', 'sync_exclusoes', 'suporte_presenca', 'anamnese_links']);
    const todas = (await rows(`SELECT relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`)).map((r) => r.t);
    const naCopia = new Set((await rows(`SELECT tabela FROM public.backup_tabelas()`)).map((r) => r.tabela));
    const esquecidas = todas.filter((t) => !naCopia.has(t) && !DE_FORA.has(t));
    check(G11, 'toda tabela está na cópia ou na lista do que fica de fora', esquecidas.length === 0, esquecidas.join(', '));

    await regra('debito_recebido', 'percentual', 30);
    const ev = await como(davi, () => incluir('paciente_evolucoes', { paciente_id: paula, texto: 'Guardar', data: '2026-12-20' }), manter);
    const { o, d } = await orcamentoAprovado();
    await receber(rita, d.id, 300);
    const c = await marcar(rita, { data_hora: hora(23, 12), orcamento_id: o.id });
    const cn = await como(rita, () => enviarDoApp('agendamentos', { id: -950, ...consulta({ data_hora: hora(-2, 12), status: 'concluido' }) }), manter);
    if (cn.erro) throw new Error(cn.erro);
    await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await db.query('SET LOCAL ROLE service_role');
    const foto = await um(`SELECT public.backup_fotografar('automatico', 'teste') AS r`).catch((e) => ({ erro: e.message }));
    await limparClaims();
    check(G11, 'a rotina do servidor consegue criar a cópia', !foto.erro && foto.r.linhas > 0, foto);
    const copia = foto.r.id;
    const contar = () => um(`SELECT (SELECT count(*)::int FROM public.pacientes WHERE clinica_id = $1) AS pacientes, (SELECT count(*)::int FROM public.paciente_evolucoes WHERE paciente_id = $2) AS evolucoes,
      (SELECT count(*)::int FROM public.paciente_debitos WHERE paciente_id = $2) AS debitos, (SELECT count(*)::int FROM public.orcamento_itens WHERE orcamento_id = $3) AS itens,
      (SELECT count(*)::int FROM public.agendamentos WHERE paciente_id = $2) AS consultas, (SELECT count(*)::int FROM public.comissoes_lancamentos WHERE clinica_id = $1) AS comissoes,
      (SELECT sum(valor)::float FROM public.paciente_debitos WHERE paciente_id = $2 AND status = 'pendente') AS em_aberto`, [matriz, paula, o.id]);
    const antes = await contar();

    // Acidente: a paciente é excluída. Antes disso, alguém perdeu o acesso de propósito.
    await db.query(`DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [rita.prof, matriz]);
    await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1`, [paula]), manter);
    const novo = await criarPaciente('Cadastrado depois', matriz);
    await db.query(`UPDATE public.pacientes SET nome = 'João Corrigido' WHERE id = $1`, [joao]);
    const simulado = (await um(`SELECT public.backup_devolver($1, $2, NULL, true) AS r`, [copia, matriz])).r;
    const nadaMudou = (await um(`SELECT count(*)::int AS n FROM public.pacientes WHERE id = $1`, [paula])).n === 0;
    check(G11, 'simular diz o que voltaria e não grava', simulado.tabelas.pacientes === 1 && simulado.pacientes[0].nome === 'Paula Paciente' && nadaMudou, simulado);
    const real = (await um(`SELECT public.backup_devolver($1, $2, NULL, false) AS r`, [copia, matriz])).r;
    const depois = await contar();
    check(G11, 'devolver traz a paciente com evolução, débito, orçamento e consulta, sem gerar comissão de novo',
      JSON.stringify({ ...depois, pacientes: 0 }) === JSON.stringify({ ...antes, pacientes: 0 }) && depois.pacientes === antes.pacientes + 1 && (await um(`SELECT texto FROM public.paciente_evolucoes WHERE id = $1`, [ev.id]))?.texto === 'Guardar', { antes, depois, real });
    const resto = await um(`SELECT (SELECT nome FROM public.pacientes WHERE id = $1) AS corrigido, (SELECT count(*)::int FROM public.pacientes WHERE id = $2) AS novo,
      (SELECT count(*)::int FROM public.profissionais_clinicas WHERE profissional_id = $3 AND clinica_id = $4) AS rita,
      (SELECT count(*)::int FROM public.sync_exclusoes s WHERE s.tabela = 'pacientes' AND s.linha_id = $7::text) AS tumulos,
      (SELECT encaixe IS NOT NULL AND orcamento_id = $6 FROM public.agendamentos WHERE id = $5) AS consulta`, [joao, novo, rita.prof, matriz, c.id, o.id, paula]);
    check(G11, 'o que foi corrigido ou cadastrado depois continua, e o acesso tirado não volta', resto.corrigido === 'João Corrigido' && resto.novo === 1 && resto.rita === 0, resto);
    check(G11, 'o que voltou não fica marcado como excluído para os aplicativos', resto.tumulos === 0 && resto.consulta === true, resto);
    await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1`, [paula]), manter);
    const soEla = (await um(`SELECT public.backup_devolver($1, $2, ARRAY[$3]::uuid[], false) AS r`, [copia, matriz, paula])).r;
    const dela = await contar();
    check(G11, 'devolver uma paciente só traz tudo dela, até o que só aponta para o orçamento e para a consulta', soEla.tabelas.pacientes === 1 && soEla.pacientes[0].nome === 'Paula Paciente'
      && ['evolucoes', 'debitos', 'itens', 'consultas', 'em_aberto'].every((k) => dela[k] === antes[k]) && Object.keys(soEla.nao_voltaram).length === 0, { soEla, dela, antes });
    const repetir = (await um(`SELECT public.backup_devolver($1, $2, NULL, false) AS r`, [copia, matriz])).r;
    check(G11, 'devolver de novo não muda nada', repetir.total === 0, repetir);
    const ligados = await um(`SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class k ON k.oid = t.tgrelid JOIN pg_namespace n ON n.oid = k.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled = 'D'`);
    check(G11, 'os gatilhos voltam ligados', ligados.n === 0, ligados);
    const pessoa = await como(ana, () => rows(`SELECT public.backup_fotografar('x', 'y')`));
    const devolver = await como(ana, () => rows(`SELECT public.backup_devolver($1, NULL, NULL, false)`, [copia]));
    const ler = await como(ana, () => rows(`SELECT 1 FROM public.backup_partes`));
    check(G11, 'administrador de clínica não cria, não devolve e não lê a cópia', [pessoa, devolver, ler].every((r) => r.codigo === '42501'), { pessoa, devolver, ler });
  });
  await cenarioDaCopia(G11, 'o que continuou no banco', async () => {
    const devolver = async (copia, clinica = matriz, pacientes = null) => {
      // Aqui tudo é uma transação só. Fora do teste, o que espera o fim dela já teria rodado quando alguém pede a cópia.
      await db.query('SET CONSTRAINTS public.trg_encerrar_login_sem_unidade IMMEDIATE');
      await db.query('SET CONSTRAINTS public.trg_encerrar_login_sem_unidade DEFERRED');
      return (await um(`SELECT public.backup_devolver($1, $2, $3::uuid[], false) AS r`, [copia, clinica, pacientes])).r;
    };

    // Parte de um registro que ainda existe: saiu porque alguém tirou.
    const orc = (await incluir('orcamentos', { paciente_id: joao, clinica_id: matriz, status: 'enviado', valor_total: 800 })).id;
    for (const [procedimento, valor] of [['Limpeza', 200], ['Clareamento', 600]]) await incluir('orcamento_itens', { orcamento_id: orc, clinica_id: matriz, procedimento, valor_unitario: valor, valor_total: valor });
    const c = await incluir('agendamentos', consulta({ paciente_id: joao, data_hora: hora(25, 12) }));
    await incluir('lembretes_agenda', { agendamento_id: c.id, clinica_id: matriz, canal: 'email' });
    // O que aponta para um registro que vai ser apagado: a ligação fica vazia, a linha fica.
    const t = await incluir('paciente_tratamentos', { paciente_id: joao, clinica_id: matriz, procedimento: 'Canal', valor: 900, status: 'planejado' });
    const cobrado = await incluir('paciente_debitos', debito({ paciente_id: joao, valor: 900, tratamento_id: t.id }));
    const sessao = await incluir('agendamentos', consulta({ paciente_id: joao, data_hora: hora(26, 12), tratamento_id: t.id }));
    const cartao = await incluir('kanban_cartoes', { clinica_id: String(matriz), paciente_id: joao, paciente_nome: 'João Paciente' });
    const tarefa = await incluir('tarefas', { clinica_id: matriz, paciente_id: joao, titulo: 'Ligar para o paciente' });
    await db.query(`UPDATE public.redes SET cobranca_automatica = true, valor_mensal_centavos = 9700 WHERE id = $1`, [outraRede.id]);
    await db.query(`INSERT INTO public.assinatura_avisos (rede_id, tipo) VALUES ($1, 'acesso_reaberto')`, [outraRede.id]);
    const copia = (await um(`SELECT public.backup_fotografar('automatico', 'teste') AS r`)).r.id;

    await db.query(`DELETE FROM public.orcamento_itens WHERE orcamento_id = $1 AND procedimento = 'Clareamento'`, [orc]);
    await db.query(`UPDATE public.orcamentos SET valor_total = 200 WHERE id = $1`, [orc]);
    await como(rita, () => rows(`UPDATE public.agendamentos SET data_hora = $2 WHERE id = $1`, [c.id, hora(27, 12)]), manter);
    await db.query(`DELETE FROM public.paciente_tratamentos WHERE id = $1`, [t.id]);
    const v = await devolver(copia);
    const agora = await um(`SELECT (SELECT count(*)::int FROM public.orcamento_itens WHERE orcamento_id = $1) AS itens, (SELECT count(*)::int FROM public.lembretes_agenda WHERE agendamento_id = $2) AS marcas,
      (SELECT tratamento_id FROM public.paciente_debitos WHERE id = $3) AS debito, (SELECT tratamento_id FROM public.agendamentos WHERE id = $4) AS consulta`, [orc, c.id, cobrado.id, sessao.id]);
    check(G11, 'item tirado do orçamento e lembrete da consulta remarcada não voltam sozinhos', agora.itens === 1 && agora.marcas === 0 && !v.tabelas.orcamento_itens && !v.tabelas.lembretes_agenda, { v, agora });
    check(G11, 'tratamento que volta continua ligado à cobrança e à consulta: não é cobrado de novo', v.tabelas.paciente_tratamentos === 1 && agora.debito === t.id && agora.consulta === t.id
      && v.religados.paciente_debitos === 1 && v.religados.agendamentos === 1, { v, agora });

    await db.query(`UPDATE public.tarefas SET titulo = 'Editada depois' WHERE id = $1`, [tarefa.id]);
    await como(ana, () => rows(`DELETE FROM public.pacientes WHERE id = $1`, [joao]), manter);
    const solto = await um(`SELECT (SELECT paciente_id FROM public.kanban_cartoes WHERE id = $1) AS cartao, (SELECT paciente_id FROM public.tarefas WHERE id = $2) AS tarefa`, [cartao.id, tarefa.id]);
    await devolver(copia, matriz, [joao]);
    const preso = await um(`SELECT (SELECT paciente_id FROM public.kanban_cartoes WHERE id = $1) AS cartao, t.paciente_id AS tarefa, t.titulo,
      (SELECT count(*)::int FROM public.orcamento_itens WHERE orcamento_id = $3) AS itens FROM public.tarefas t WHERE t.id = $2`, [cartao.id, tarefa.id, orc]);
    check(G11, 'paciente que volta leva de novo o pedido de prótese e a tarefa dele, sem desfazer o que foi editado', solto.cartao === null && preso.cartao === joao && preso.tarefa === joao && preso.titulo === 'Editada depois', { solto, preso });
    check(G11, 'orçamento que volta inteiro traz todos os itens da cópia', preso.itens === 2, preso);

    // Clínica que voltou: ninguém recebe cobrança sem o dono decidir.
    await db.query(`DELETE FROM public.pacientes WHERE clinica_id = $1`, [alheia]);
    await db.query(`DELETE FROM public.clinicas WHERE id = $1`, [alheia]);
    await db.query(`DELETE FROM public.redes WHERE id = $1`, [outraRede.id]);
    const daRede = await devolver(copia, null);
    const voltou = await um(`SELECT r.cobranca_automatica, r.assinatura_status, r.valor_mensal_centavos, (SELECT count(*)::int FROM public.assinatura_avisos a WHERE a.rede_id = r.id) AS avisos,
      (SELECT count(*)::int FROM public.clinicas c WHERE c.rede_id = r.id) AS unidades FROM public.redes r WHERE r.id = $1`, [outraRede.id]);
    check(G11, 'clínica devolvida volta sem cobrança automática e sem e-mail de cobrança na fila', voltou?.unidades === 1 && voltou.cobranca_automatica === false && voltou.assinatura_status === 'sem_cobranca' && voltou.avisos === 0 && Number(voltou.valor_mensal_centavos) === 9700, { daRede, voltou });
  });
} catch (e) {
  check('Suíte', 'a suíte rodou até o fim', false, `${e.message} ${e.where || ''}`);
} finally {
  await db.query('ROLLBACK').catch(() => undefined);
  console.log('=== RESULTADO ===');
  let falhas = 0;
  let grupoAtual = '';
  for (const r of resultados) {
    if (r.grupo !== grupoAtual) { grupoAtual = r.grupo; console.log(`\n${grupoAtual}`); }
    if (!r.ok) falhas += 1;
    console.log(`  ${r.ok ? 'OK   ' : 'FALHA'} ${r.nome}${r.detalhe && !r.ok ? `  → ${r.detalhe}` : ''}`);
  }
  console.log(`\n${resultados.length - falhas}/${resultados.length} verificações OK. Nada foi gravado (ROLLBACK).`);
  if (!COM_COPIA) console.log('A cópia de segurança não foi testada: o teste segura as gravações das clínicas. Fora do horário de atendimento: npm run test:banco -- --copia');
  await db.end();
  process.exit(falhas ? 1 : 0);
}
