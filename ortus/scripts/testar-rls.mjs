#!/usr/bin/env node
/**
 * ORTUS — Suíte de verificação de segurança do banco.
 *
 * Roda tudo dentro de UMA transação e faz ROLLBACK no final: nenhum dado
 * real é criado, alterado ou apagado. Os personagens do teste (duas redes,
 * duas clínicas, administradores, um membro comum, um convidado e pacientes)
 * são criados dentro da própria transação e somem com ela — por isso a suíte
 * vale igual num banco cheio e num banco só com os donos da plataforma.
 *
 * Cada ação é feita no papel `authenticated` com as claims do JWT, exatamente
 * como a API faz, então quem responde é a RLS de verdade.
 *
 * Uso:  npm test
 *       ORTUS_SUPER_ADMINS="a@x.com,b@y.com" npm test   (confere os donos)
 * Sai com código 1 se qualquer verificação falhar.
 */
import pg from 'pg';
import crypto from 'node:crypto';
import { conexaoPg, env, ondeMexe } from './_env.mjs';

const db = new pg.Client(conexaoPg());
const resultados = [];
const check = (grupo, nome, ok, detalhe = '') => resultados.push({ grupo, nome, ok: Boolean(ok), detalhe });
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const mascarar = (email) => String(email || '').replace(/^(.{2}).*(@.*)$/, '$1***$2');

async function limparClaims() {
  await db.query('RESET ROLE').catch(() => undefined);
  await db.query(`SELECT set_config('request.jwt.claims', '', true)`).catch(() => undefined);
}

/**
 * Executa fn como o usuário. Por padrão desfaz o que fn gravou (savepoint),
 * para um teste não contaminar o seguinte; `manter` deixa o efeito na
 * transação (que ainda termina em ROLLBACK geral).
 */
async function como(user, fn, { manter = false } = {}) {
  await db.query('SAVEPOINT sp');
  try {
    await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: user.sub, email: user.email, role: 'authenticated' }),
    ]);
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

/** true quando a ação falha OU não atinge nenhuma linha. */
async function barrado(user, sql, params = []) {
  const r = await como(user, async () => (await db.query(sql, params)).rowCount);
  return Boolean(r?.erro) || r === 0;
}
async function linhas(user, sql, params = [], opcoes) {
  return como(user, async () => (await db.query(sql, params)).rowCount, opcoes);
}

await db.connect();
console.log(`Banco: ${ondeMexe()}\n`);
await db.query('BEGIN');

try {
  // ==================================================================
  // 1. Estrutura
  // ==================================================================
  const G1 = 'Estrutura';
  const semRls = await rows(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity ORDER BY 1`);
  check(G1, 'RLS ligada em todas as tabelas de public', semRls.length === 0, semRls.map((r) => r.relname).join(', '));

  // Tabela com RLS e sem policy = ninguém acessa pela API. Só é aceitável
  // nas tabelas internas, que o app só toca pelo servidor (service role).
  const INTERNAS = new Set(['armazenamento_envios', 'armazenamento_objetos', 'ortus_schema_migrations', 'limites_publicos']);
  const semPolicy = await rows(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid) ORDER BY 1`);
  const inesperadas = semPolicy.map((r) => r.relname).filter((t) => !INTERNAS.has(t));
  check(G1, 'só tabelas internas ficam sem policy', inesperadas.length === 0, inesperadas.join(', '));

  const abertas = await rows(`
    SELECT tablename, policyname, cmd FROM pg_policies
    WHERE schemaname = 'public' AND cmd <> 'SELECT'
      AND (coalesce(qual, '') = 'true' OR coalesce(with_check, '') = 'true')`);
  check(G1, 'nenhuma policy de escrita com "true"', abertas.length === 0, abertas.map((p) => `${p.tablename}.${p.policyname}`).join(', '));

  const paraVisitante = await rows(`
    SELECT tablename, policyname FROM pg_policies
    WHERE schemaname IN ('public', 'storage') AND (roles::text LIKE '%anon%' OR roles::text = '{public}')`);
  check(G1, 'nenhuma policy vale para visitante', paraVisitante.length === 0, paraVisitante.map((p) => `${p.tablename}.${p.policyname}`).join(', '));

  const bucketsPublicos = await rows(`SELECT id FROM storage.buckets WHERE public = true`);
  check(G1, 'nenhum bucket público', bucketsPublicos.length === 0, bucketsPublicos.map((r) => r.id).join(', '));

  const grantsAnon = await rows(`
    SELECT table_name FROM information_schema.role_table_grants
    WHERE grantee = 'anon' AND table_schema = 'public' GROUP BY 1 ORDER BY 1`);
  check(G1, 'anon sem acesso a tabelas do domínio', grantsAnon.length === 0, grantsAnon.map((r) => r.table_name).join(', '));

  const execAnon = await rows(`
    SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE') ORDER BY 1`);
  check(G1, 'anon sem EXECUTE em funções', execAnon.length === 0, execAnon.map((r) => r.proname).join(', '));

  const definerSolto = await rows(`
    SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) cfg WHERE cfg LIKE 'search_path=%') ORDER BY 1`);
  check(G1, 'toda função SECURITY DEFINER fixa o search_path', definerSolto.length === 0, definerSolto.map((r) => r.proname).join(', '));

  // Função SECURITY DEFINER passa por cima da RLS, e toda função nova nasce aberta a quem está logado (base.sql).
  // Interna: REVOKE na migration. Da tela: entra nesta lista depois de ganhar o teste de quem ela recusa.
  const CHAMAVEIS = new Set(['acesso_do_aplicativo', 'assinatura_situacao', 'assinatura_uso_do_plano', 'chamada_proxima_senha', 'clinica_rede', 'clinicas_com_modulo',
    'clinicas_com_vinculo', 'clinicas_da_pessoa', 'convite_pode_gerenciar', 'criar_backup_completo', 'equipe_cancelar_convite', 'equipe_confirmar_email', 'equipe_convidar',
    'equipe_da_pessoa', 'equipe_remover_acesso', 'equipe_responder_convite', 'google_minha_conexao', 'google_tentar_de_novo', 'is_super_admin', 'meu_nome', 'meu_profissional_id',
    'meus_convites', 'orcamento_desfazer_aprovacao', 'profissional_e_da_rede', 'profissionais_dos_registros', 'redes_da_pessoa', 'restaurar_backup', 'storage_caminho_permitido',
    'suporte_abrir', 'suporte_marcar_lido', 'suporte_presenca_bater', 'user_can_see_profissional', 'user_e_membro_da_clinica', 'user_gerencia_profissional', 'user_has_clinic_access',
    'user_is_clinic_admin', 'user_is_rede_admin', 'user_tem_algum_modulo', 'user_tem_modulo']);
  const definerAberta = await rows(`
    SELECT p.proname, p.prosrc ~ 'saas_exigir_dono|is_super_admin' AS confere_dono FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype AND has_function_privilege('authenticated', p.oid, 'EXECUTE') ORDER BY 1`);
  const semConferencia = definerAberta.filter((f) => !CHAMAVEIS.has(f.proname) && !f.proname.startsWith('saas_')).map((f) => f.proname);
  check(G1, 'nenhuma função interna ficou aberta a quem está logado', semConferencia.length === 0, `feche com REVOKE EXECUTE ... FROM authenticated: ${semConferencia.join(', ')}`);
  const saasSemTrava = definerAberta.filter((f) => f.proname.startsWith('saas_') && f.proname !== 'saas_exigir_dono' && !f.confere_dono).map((f) => f.proname);
  check(G1, 'toda função do painel SaaS confere se é o dono da plataforma', saasSemTrava.length === 0, saasSemTrava.join(', '));

  const viewsDefiner = await rows(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'v'
      AND NOT coalesce(c.reloptions::text, '') LIKE '%security_invoker=true%' ORDER BY 1`);
  check(G1, 'views respeitam a RLS de quem consulta', viewsDefiner.length === 0, viewsDefiner.map((r) => r.relname).join(', '));

  // Policy permissiva soma: uma a mais, com outro nome, reabre a tabela. Cada tabela tem no máximo uma por operação.
  const forasDoPadrao = await rows(`
    SELECT tablename, policyname FROM pg_policies
     WHERE schemaname = 'public' AND policyname !~ ('^' || tablename || '_(select|insert|update|delete|admin)$')
        OR schemaname = 'storage' AND policyname !~ '^(arquivos_ortus_select|avatars_(select|insert|update|delete))$' ORDER BY 1, 2`);
  check(G1, 'nenhuma regra de acesso com nome fora do padrão (criada à mão ou de versão antiga)', forasDoPadrao.length === 0, `${forasDoPadrao.map((p) => `${p.tablename}."${p.policyname}"`).join(', ')}. O que fazer: npm run db:conferir`);

  // O que segura o registro na rede e a numeração vale por tabela. Tabela nova: crie os dois gatilhos na migration dela.
  const semGatilho = async (coluna, comandos, funcoes) => (await rows(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND (${coluna})
       AND EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.cmd = ANY ($1))
       AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgenabled <> 'D' AND t.tgfoid::regproc::text = ANY ($2)) ORDER BY 1`, [comandos, funcoes])).map((r) => r.relname);
  const TEM = (nome) => `EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = '${nome}' AND NOT a.attisdropped)`;
  const soltas = await semGatilho(`${TEM('clinica_id')} OR ${TEM('paciente_id')}`, ['UPDATE', 'ALL'], ['registro_fica_na_rede', 'pacientes_conferir_mudanca']);
  check(G1, 'toda tabela de clínica que a equipe altera segura o registro na rede dele', soltas.length === 0, `falta trg_registro_fica_na_rede em: ${soltas.join(', ')}`);
  const numeraveis = await semGatilho(`pg_get_serial_sequence('public.' || quote_ident(c.relname), (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'id')) IS NOT NULL`, ['INSERT', 'ALL'], ['numero_da_sequencia']);
  check(G1, 'toda tabela numerada em que a equipe inclui usa o número do banco', numeraveis.length === 0, `falta trg_numero_da_sequencia em: ${numeraveis.join(', ')}`);

  const criaObjeto = await rows(`
    SELECT r FROM unnest(ARRAY['anon', 'authenticated']) AS r WHERE has_schema_privilege(r, 'public', 'CREATE')`);
  check(G1, 'ninguém cria objeto em public pela API', criaObjeto.length === 0, criaObjeto.map((r) => r.r).join(', '));

  // Donos da plataforma: sempre lista (mascarado); confere quando informado.
  const donos = await rows(`
    SELECT lower(u.email) AS email FROM public.profissionais p LEFT JOIN auth.users u ON u.id = p.user_id
    WHERE p.is_super_admin = true ORDER BY 1`);
  const esperados = env('ORTUS_SUPER_ADMINS').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean).sort();
  const atuais = donos.map((d) => d.email || '(sem login)');
  if (esperados.length) {
    check(G1, 'is_super_admin só nos donos informados', JSON.stringify(atuais) === JSON.stringify(esperados),
      `no banco: ${atuais.map(mascarar).join(', ') || 'nenhum'}`);
  } else {
    check(G1, `super-admins no banco: ${atuais.length} (${atuais.map(mascarar).join(', ') || 'nenhum'})`, atuais.length > 0,
      'defina ORTUS_SUPER_ADMINS para conferir os e-mails');
  }

  // ==================================================================
  // 2. Personagens (existem só dentro desta transação)
  // ==================================================================
  const marca = crypto.randomBytes(4).toString('hex');
  const um = async (sql, params = []) => (await db.query(sql, params)).rows[0];

  async function criarPessoa(apelido, nivel, superAdmin = false) {
    const id = crypto.randomUUID();
    const email = `rls-${apelido}-${marca}@ortus.invalid`;
    await db.query(
      `INSERT INTO auth.users (id, instance_id, aud, role, email) VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2)`,
      [id, email],
    );
    // Se o banco tiver um gatilho que já cria o perfil, reaproveita.
    let prof = await um(`SELECT id FROM public.profissionais WHERE user_id = $1`, [id]);
    if (prof) {
      await db.query(`UPDATE public.profissionais SET nome = $2, nivel_acesso = $3, is_super_admin = $4 WHERE id = $1`, [prof.id, `RLS ${apelido}`, nivel, superAdmin]);
    } else {
      prof = await um(
        `INSERT INTO public.profissionais (user_id, nome, cargo, nivel_acesso, is_super_admin) VALUES ($1, $2, 'Dentista', $3, $4) RETURNING id`,
        [id, `RLS ${apelido}`, nivel, superAdmin],
      );
    }
    return { sub: id, email, prof: Number(prof.id) };
  }

  const redeX = await um(`INSERT INTO public.redes (nome) VALUES ($1) RETURNING id`, [`RLS Rede X ${marca}`]);
  const redeY = await um(`INSERT INTO public.redes (nome) VALUES ($1) RETURNING id`, [`RLS Rede Y ${marca}`]);
  const clinX = Number((await um(`INSERT INTO public.clinicas (nome, rede_id) VALUES ($1, $2) RETURNING id`, [`RLS Clínica X ${marca}`, redeX.id])).id);
  const clinY = Number((await um(`INSERT INTO public.clinicas (nome, rede_id) VALUES ($1, $2) RETURNING id`, [`RLS Clínica Y ${marca}`, redeY.id])).id);

  const adminX = await criarPessoa('admin-x', 'admin');
  const comumX = await criarPessoa('comum-x', 'comum');
  const adminY = await criarPessoa('admin-y', 'admin');
  const comumY = await criarPessoa('comum-y', 'comum');
  const dono = await criarPessoa('dono', 'admin', true);
  const semClinica = await criarPessoa('sem-clinica', 'admin');

  for (const [pessoa, clinica] of [[adminX, clinX], [comumX, clinX], [adminY, clinY], [comumY, clinY]]) {
    await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [pessoa.prof, clinica]);
  }
  // Módulos de quem atende (os mesmos do cargo Dentista em lib/permissionPresets.ts): sem módulo marcado o banco recusa.
  for (const [pessoa, clinica] of [[comumX, clinX], [comumY, clinY]]) {
    await db.query(
      `INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, $2, m, true FROM unnest($3::text[]) AS m`,
      [pessoa.prof, clinica, ['agenda', 'ficha_paciente', 'controle_protese', 'orcamentos', 'conversas']]);
  }
  const pacX = (await um(`INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('RLS Paciente X', '11999990000', $1) RETURNING id`, [clinX])).id;
  const pacY = (await um(`INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('RLS Paciente Y', '11999990001', $1) RETURNING id`, [clinY])).id;
  const agX = Number((await um(
    `INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora, procedimento, status)
     VALUES ($1, $2, $3, now() + interval '1 day', 'RLS', 'agendado') RETURNING id`, [pacX, clinX, adminX.prof])).id);
  const agY = Number((await um(
    `INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora, procedimento, status)
     VALUES ($1, $2, $3, now() + interval '1 day', 'RLS', 'agendado') RETURNING id`, [pacY, clinY, adminY.prof])).id);

  // ==================================================================
  // 3. Isolamento entre clínicas
  // ==================================================================
  const G3 = 'Isolamento entre clínicas';
  const vistos = await como(comumX, () => rows(`SELECT DISTINCT clinica_id FROM public.pacientes`));
  check(G3, 'membro só vê pacientes da própria clínica', !vistos.erro && vistos.length === 1 && Number(vistos[0].clinica_id) === clinX, JSON.stringify(vistos));
  const clinicasVistas = await como(comumX, () => rows(`SELECT id FROM public.clinicas`));
  check(G3, 'membro só vê as próprias clínicas', !clinicasVistas.erro && clinicasVistas.length === 1 && Number(clinicasVistas[0].id) === clinX, JSON.stringify(clinicasVistas));
  const alheio = await como(adminX, () => rows(`SELECT id FROM public.pacientes WHERE id = $1`, [pacY]));
  check(G3, 'administrador não lê paciente de outra clínica', !alheio.erro && alheio.length === 0, JSON.stringify(alheio));
  check(G3, 'administrador não altera paciente de outra clínica', await barrado(adminX, `UPDATE public.pacientes SET nome = 'x' WHERE id = $1`, [pacY]));
  check(G3, 'administrador não apaga paciente de outra clínica', await barrado(adminX, `DELETE FROM public.pacientes WHERE id = $1`, [pacY]));
  check(G3, 'ninguém cadastra paciente em clínica alheia', await barrado(adminX, `INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('x', '1', $1)`, [clinY]));
  check(G3, 'ninguém move o próprio paciente para clínica alheia', await barrado(adminX, `UPDATE public.pacientes SET clinica_id = $2 WHERE id = $1`, [pacX, clinY]));
  for (const tabela of ['paciente_tratamentos', 'paciente_anamneses', 'paciente_documentos', 'paciente_evolucoes', 'paciente_debitos']) {
    const r = await como(adminX, () => rows(`SELECT 1 FROM public.${tabela} WHERE paciente_id = $1`, [pacY]));
    check(G3, `prontuário alheio fechado (${tabela})`, !r.erro && r.length === 0, r.erro || '');
  }
  check(G3, 'ninguém grava evolução em paciente alheio', await barrado(adminX, `INSERT INTO public.paciente_evolucoes (paciente_id, texto, data) VALUES ($1, 'x', current_date)`, [pacY]));
  check(G3, 'ninguém grava débito em paciente alheio', await barrado(adminX, `INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'x', 1, 'pendente')`, [pacY, clinY]));
  check(G3, 'conta sem clínica não lê nenhum paciente', (await como(semClinica, () => rows(`SELECT id FROM public.pacientes`))).length === 0);

  const equipeAlheia = await como(adminX, () => rows(`SELECT id FROM public.profissionais WHERE id = $1`, [adminY.prof]));
  check(G3, 'não enxerga a equipe de outra rede', !equipeAlheia.erro && equipeAlheia.length === 0, JSON.stringify(equipeAlheia));

  // Do cadastro da equipe as telas usam o nome, o cargo e o registro profissional. O que é pessoal fica para a API.
  for (const coluna of ['cpf', 'telefone', 'email', 'usuario_email', 'endereco', 'cep']) {
    const r = await como(adminX, () => rows(`SELECT ${coluna} FROM public.profissionais WHERE id = $1`, [comumX.prof]));
    check(G3, `o cadastro da equipe não entrega ${coluna} a quem está logado`, /permission denied/.test(r.erro || ''), JSON.stringify(r));
  }
  const doCadastro = await como(adminX, () => rows(`SELECT id, user_id, nome, cargo, foto_url, nivel_acesso, ativo, is_super_admin, precisa_trocar_senha, conselho, cro, created_at, updated_at FROM public.profissionais WHERE id = $1`, [comumX.prof]));
  check(G3, 'e entrega o que as telas usam', doCadastro.length === 1, JSON.stringify(doCadastro));

  // ==================================================================
  // 4. Privilégios dentro da clínica
  // ==================================================================
  const G4 = 'Privilégios dentro da clínica';
  check(G4, 'membro comum NÃO exclui paciente da própria clínica', await barrado(comumX, `DELETE FROM public.pacientes WHERE id = $1`, [pacX]));
  check(G4, 'administrador exclui paciente da própria clínica', (await linhas(adminX, `DELETE FROM public.pacientes WHERE id = $1`, [pacX])) === 1);
  check(G4, 'membro comum não escreve em configuracoes_clinica',
    await barrado(comumX, `INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'teste_rls', '{}'::jsonb)`, [clinX]));
  check(G4, 'administrador escreve em configuracoes_clinica',
    (await linhas(adminX, `INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'teste_rls', '{}'::jsonb)`, [clinX])) === 1);
  check(G4, 'membro comum não escreve no catálogo global', await barrado(comumX, `INSERT INTO public.servicos (nome) VALUES ('teste')`));
  check(G4, 'membro comum não muda permissões de módulo',
    await barrado(comumX, `INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'financeiro', true)`, [comumX.prof, clinX]));
  check(G4, 'membro comum não se vincula a outra clínica',
    await barrado(comumX, `INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [comumX.prof, clinY]));
  check(G4, 'administrador não se vincula a clínica de outra rede',
    await barrado(adminX, `INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [adminX.prof, clinY]));
  check(G4, 'ninguém muda o limite de armazenamento da clínica',
    await barrado(adminX, `UPDATE public.clinicas SET limite_armazenamento_mb = 999999 WHERE id = $1`, [clinX]));
  check(G4, 'ninguém move a clínica para outra rede',
    await barrado(adminX, `UPDATE public.clinicas SET rede_id = $2 WHERE id = $1`, [clinX, redeY.id]));

  // ==================================================================
  // 5. Forja e escalada
  // ==================================================================
  const G5 = 'Forja e escalada';
  check(G5, 'ninguém forja notificação para terceiro',
    await barrado(comumX, `INSERT INTO public.notificacoes (user_id, titulo, mensagem, tipo) VALUES ($1, 'x', 'y', 'mensagem')`, [adminY.sub]));
  check(G5, 'ninguém se promove a super-admin', await barrado(comumX, `UPDATE public.profissionais SET is_super_admin = true WHERE user_id = auth.uid()`));
  check(G5, 'administrador não se promove a super-admin', await barrado(adminX, `UPDATE public.profissionais SET is_super_admin = true WHERE user_id = auth.uid()`));
  check(G5, 'membro comum não se promove a administrador', await barrado(comumX, `UPDATE public.profissionais SET nivel_acesso = 'admin' WHERE user_id = auth.uid()`));
  check(G5, 'ninguém troca o login dono do próprio perfil', await barrado(comumX, `UPDATE public.profissionais SET user_id = $1 WHERE user_id = auth.uid()`, [adminX.sub]));
  check(G5, 'ninguém cria perfil profissional pela API',
    await barrado(adminX, `INSERT INTO public.profissionais (nome, nivel_acesso, is_super_admin) VALUES ('x', 'admin', true)`));
  check(G5, 'ninguém altera o perfil de um dono da plataforma', await barrado(adminX, `UPDATE public.profissionais SET nome = 'x' WHERE id = $1`, [dono.prof]));
  // O banco troca o autor pelo de quem está logado (o detalhe está no grupo Auditoria).
  check(G5, 'ninguém forja registro de auditoria em nome de outro', (await como(comumX, async () => {
    await db.query(`INSERT INTO public.audit_log (user_id, acao, entidade) VALUES ($1, 'x', 'y')`, [adminX.sub]);
    await limparClaims();
    return um(`SELECT count(*) FILTER (WHERE user_id = $1)::int AS outro, count(*) FILTER (WHERE user_id = $2)::int AS eu FROM public.audit_log WHERE acao = 'x' AND entidade = 'y'`, [adminX.sub, comumX.sub]);
  })).outro === 0);
  check(G5, 'ninguém apaga a trilha de auditoria', await barrado(adminX, `DELETE FROM public.audit_log`));

  // ==================================================================
  // 6. Painel SaaS (só donos)
  // ==================================================================
  const G6 = 'Painel SaaS';
  check(G6, 'saas_visao_geral bloqueada para administrador de clínica', Boolean((await como(adminX, () => db.query(`SELECT public.saas_visao_geral()`))).erro));
  check(G6, 'saas_rede_detalhe bloqueada para administrador de clínica', Boolean((await como(adminX, () => db.query(`SELECT public.saas_rede_detalhe($1)`, [redeX.id]))).erro));
  check(G6, 'administrador de clínica não lê faturas', (await como(adminX, () => rows(`SELECT id FROM public.faturas`))).length === 0);
  check(G6, 'administrador de clínica não cria fatura', await barrado(adminX, `INSERT INTO public.faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, current_date, current_date, 100)`, [redeX.id]));
  check(G6, 'administrador de clínica não cria rede', await barrado(adminX, `INSERT INTO public.redes (nome) VALUES ('x')`));
  check(G6, 'backup completo negado para administrador de clínica', Boolean((await como(adminX, () => db.query(`SELECT public.criar_backup_completo('manual', 'x')`))).erro));
  check(G6, 'restauração negada para administrador de clínica', Boolean((await como(adminX, () => db.query(`SELECT public.restaurar_backup(1)`))).erro));
  const visao = await como(dono, () => rows(`SELECT public.saas_visao_geral() AS v`));
  check(G6, 'saas_visao_geral liberada para dono', !visao.erro && Array.isArray(visao[0]?.v?.redes), visao.erro || '');
  const fat = await como(dono, () => rows(`SELECT count(*)::int AS c FROM public.faturas`));
  check(G6, 'dono lê faturas', !fat.erro, fat.erro || '');

  // ==================================================================
  // 7. Convites de equipe e vínculo de convidado
  // ==================================================================
  const G7 = 'Convites';
  check(G7, 'membro comum não convida equipe', Boolean((await como(comumX, () => db.query(`SELECT public.equipe_convidar($1, $2::bigint[])`, [adminY.email, [clinX]]))).erro));
  check(G7, 'administrador não convida para clínica alheia', Boolean((await como(adminX, () => db.query(`SELECT public.equipe_convidar($1, $2::bigint[])`, [comumY.email, [clinY]]))).erro));
  check(G7, 'ninguém responde convite que não existe', Boolean((await como(comumX, () => db.query(`SELECT public.equipe_responder_convite(999999999, true)`))).erro));

  // adminY convida adminX (que é administrador na rede X) para a clínica Y.
  const convite = await como(adminY, () => rows(`SELECT public.equipe_convidar($1, $2::bigint[], 'Dentista', 'teste') AS c`, [adminX.email, [clinY]]), { manter: true });
  const conviteId = convite?.[0]?.c?.id;
  check(G7, 'administrador convida pessoa de outra rede', !convite.erro && conviteId != null, convite.erro || '');
  if (conviteId != null) {
    check(G7, 'terceiro não aceita convite alheio', Boolean((await como(comumX, () => db.query(`SELECT public.equipe_responder_convite($1, true)`, [conviteId]))).erro));
    // O e-mail do convite leva uma chave; no banco fica só o resumo (como a rota de aviso faz).
    const chave = crypto.randomBytes(24).toString('base64url');
    // Banco sem a migration de 25/11 não tem a coluna: o teste segue e as verificações abaixo acusam o buraco.
    await db.query('SAVEPOINT chave');
    try {
      await db.query(`UPDATE public.convites_equipe SET aceite_hash = encode(sha256(convert_to($2, 'UTF8')), 'hex') WHERE id = $1`, [conviteId, chave]);
      await db.query('RELEASE SAVEPOINT chave');
    } catch {
      await db.query('ROLLBACK TO SAVEPOINT chave');
    }
    const semLink = await como(adminX, () => db.query(`SELECT public.equipe_responder_convite($1, true)`, [conviteId]));
    check(G7, 'convidado não aceita sem abrir o link do e-mail', /link do convite/.test(semLink?.erro || ''), semLink?.erro || 'aceitou sem o link');
    check(G7, 'chave errada não confirma o convite',
      Boolean((await como(adminX, () => db.query(`SELECT public.equipe_confirmar_email($1, $2)`, [conviteId, 'chave-errada']))).erro));
    check(G7, 'outra pessoa não confirma convite alheio, nem com a chave certa',
      Boolean((await como(comumX, () => db.query(`SELECT public.equipe_confirmar_email($1, $2)`, [conviteId, chave]))).erro));
    check(G7, 'convidado não se dá a confirmação por UPDATE direto',
      await barrado(adminX, `UPDATE public.convites_equipe SET email_confirmado_por = auth.uid() WHERE id = $1`, [conviteId]));
    const confirmou = await como(adminX, () => db.query(`SELECT public.equipe_confirmar_email($1, $2)`, [conviteId, chave]), { manter: true });
    check(G7, 'convidado confirma o convite com o link do e-mail', !confirmou?.erro, confirmou?.erro || '');
    const aceite = await como(adminX, () => rows(`SELECT public.equipe_responder_convite($1, true) AS r`, [conviteId]), { manter: true });
    check(G7, 'convidado aceita o próprio convite', !aceite.erro && aceite[0]?.r?.status === 'aceito', aceite.erro || '');
    // Convite sem a conta gravada (dado trazido de fora): só a pessoa daquele e-mail pode usá-lo.
    const semConta = await um(`INSERT INTO public.convites_equipe (rede_id, clinica_ids, convidado_email, aceite_hash) SELECT rede_id, clinica_ids, $2, aceite_hash FROM public.convites_equipe WHERE id = $1 RETURNING id`, [conviteId, adminX.email]);
    check(G7, 'convite sem a conta gravada não se confirma nem se aceita por outra pessoa',
      Boolean((await como(comumX, () => db.query(`SELECT public.equipe_confirmar_email($1, $2)`, [semConta.id, chave]))).erro)
      && Boolean((await como(comumX, () => db.query(`SELECT public.equipe_responder_convite($1, true)`, [semConta.id]))).erro));
    check(G7, 'e continua servindo a quem é dono daquele e-mail',
      !(await como(adminX, () => db.query(`SELECT public.equipe_confirmar_email($1, $2)`, [semConta.id, chave])))?.erro);
    await db.query('DELETE FROM public.convites_equipe WHERE id = $1', [semConta.id]);
    // to_jsonb: se a coluna ainda não existir (migration de reforço não aplicada), o teste falha em vez de abortar.
    const vinculo = await um(`SELECT to_jsonb(pc) ->> 'convidado' AS convidado FROM public.profissionais_clinicas pc WHERE profissional_id = $1 AND clinica_id = $2`, [adminX.prof, clinY]);
    check(G7, 'vínculo nasce marcado como convidado', vinculo?.convidado === 'true', JSON.stringify(vinculo));
    const modulos = await rows(`SELECT modulo FROM public.permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2 AND pode_acessar`, [adminX.prof, clinY]);
    check(G7, 'convidado recebe os módulos do cargo', modulos.length > 0, modulos.map((m) => m.modulo).join(', '));

    const leY = await como(adminX, () => rows(`SELECT id FROM public.pacientes WHERE id = $1`, [pacY]));
    check(G7, 'convidado passa a ler os pacientes da clínica que o convidou', !leY.erro && leY.length === 1, leY.erro || '');
    check(G7, 'convidado (admin em casa) NÃO exclui paciente da clínica que o convidou', await barrado(adminX, `DELETE FROM public.pacientes WHERE id = $1`, [pacY]));
    check(G7, 'convidado NÃO muda configuração da clínica que o convidou',
      await barrado(adminX, `INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'teste_rls', '{}'::jsonb)`, [clinY]));
    check(G7, 'convidado NÃO muda permissões na clínica que o convidou',
      await barrado(adminX, `UPDATE public.permissoes_modulos SET pode_acessar = true WHERE profissional_id = $1 AND clinica_id = $2`, [adminX.prof, clinY]));
    check(G7, 'convidado NÃO convida gente para a clínica que o convidou',
      Boolean((await como(adminX, () => db.query(`SELECT public.equipe_convidar($1, $2::bigint[])`, [comumX.email, [clinY]]))).erro));
    check(G7, 'convidado NÃO remove colegas da clínica que o convidou',
      await barrado(adminX, `DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [comumY.prof, clinY]));
    check(G7, 'convidado NÃO vira membro comum por conta própria',
      await barrado(adminX, `UPDATE public.profissionais_clinicas SET convidado = false WHERE profissional_id = $1 AND clinica_id = $2`, [adminX.prof, clinY]));
    check(G7, 'convidado NÃO edita o perfil de quem o convidou', await barrado(adminX, `UPDATE public.profissionais SET nome = 'x' WHERE id = $1`, [adminY.prof]));

    check(G7, 'quem convidou NÃO edita o perfil do convidado', await barrado(adminY, `UPDATE public.profissionais SET nome = 'x' WHERE id = $1`, [adminX.prof]));
    check(G7, 'quem convidou NÃO rebaixa o convidado na clínica de origem', await barrado(adminY, `UPDATE public.profissionais SET nivel_acesso = 'comum' WHERE id = $1`, [adminX.prof]));
    check(G7, 'quem convidou NÃO apaga o perfil do convidado', await barrado(adminY, `DELETE FROM public.profissionais WHERE id = $1`, [adminX.prof]));
    check(G7, 'quem convidou NÃO transforma o convidado em membro da casa',
      await barrado(adminY, `UPDATE public.profissionais_clinicas SET convidado = false WHERE profissional_id = $1 AND clinica_id = $2`, [adminX.prof, clinY]));
    check(G7, 'quem convidou remove o vínculo do convidado',
      (await linhas(adminY, `DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [adminX.prof, clinY])) === 1);
    check(G7, 'convidado continua administrador na clínica de origem',
      (await linhas(adminX, `DELETE FROM public.pacientes WHERE id = $1`, [pacX])) === 1);
  }

  // ==================================================================
  // 8. Agenda
  // ==================================================================
  const G8 = 'Agenda';
  check(G8, 'membro não lê agenda de outra clínica', (await como(comumX, () => rows(`SELECT id FROM public.agendamentos WHERE id = $1`, [agY]))).length === 0);
  check(G8, 'membro não agenda em clínica alheia',
    await barrado(comumX, `INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, now(), 'x', 'agendado')`, [pacY, clinY]));
  check(G8, 'membro não altera agendamento de outra clínica', await barrado(comumX, `UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [agY]));
  check(G8, 'membro não move agendamento para clínica alheia', await barrado(comumX, `UPDATE public.agendamentos SET clinica_id = $2 WHERE id = $1`, [agX, clinY]));
  check(G8, 'membro agenda na própria clínica',
    (await linhas(comumX, `INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, now() + interval '2 days', 'x', 'agendado')`, [pacX, clinX])) === 1);
  check(G8, 'agenda em partes não grava em clínica alheia',
    Boolean((await como(comumX, () => db.query(`SELECT public.agendamento_salvar_partes(
      NULL, $1, gen_random_uuid(), NULL, 'x', 'blue', 'agendado', 0, 0, '', '[{"data_hora":"2026-01-01T09:00:00-03:00"}]'::jsonb)`, [clinY]))).erro));
  check(G8, 'lembrete de outra clínica não é lido', (await como(comumX, () => rows(`SELECT id FROM public.lembretes_agenda WHERE clinica_id = $1`, [clinY]))).length === 0);

  // ==================================================================
  // 9. Arquivos e tabelas internas
  // ==================================================================
  const G9 = 'Arquivos e tabelas internas';
  const caminhoY = `pacientes/${pacY}/documentos/laudo.pdf`;
  const caminhoX = `pacientes/${pacX}/documentos/laudo.pdf`;
  const permY = await como(comumX, () => rows(`SELECT public.storage_caminho_permitido($1) AS ok`, [caminhoY]));
  check(G9, 'caminho de arquivo de paciente alheio é negado', !permY.erro && permY[0]?.ok === false, permY.erro || JSON.stringify(permY));
  const permX = await como(comumX, () => rows(`SELECT public.storage_caminho_permitido($1) AS ok`, [caminhoX]));
  check(G9, 'caminho de arquivo do próprio paciente é aceito', !permX.erro && permX[0]?.ok === true, permX.erro || JSON.stringify(permX));
  for (const tabela of ['armazenamento_objetos', 'armazenamento_envios', 'ortus_schema_migrations', 'backup_partes']) {
    check(G9, `tabela interna ${tabela} inacessível pela API`, Boolean((await como(adminX, () => db.query(`SELECT * FROM public.${tabela} LIMIT 1`))).erro));
  }
  check(G9, 'cota não é reservada direto pelo cliente',
    Boolean((await como(adminX, () => db.query(`SELECT public.armazenamento_uso_projeto()`))).erro));
  check(G9, 'link público de anamnese não é lido por outra clínica',
    (await como(adminX, () => rows(`SELECT id FROM public.anamnese_links WHERE clinica_id = $1`, [clinY]))).length === 0);

  // ==================================================================
  // 12. Achados da revisão de segurança de 18/11 (migration 20261125)
  // ==================================================================
  const G12 = 'Revisão de 18/11';
  const politicasStorage = await rows(
    `SELECT policyname FROM pg_policies WHERE schemaname = 'storage' AND policyname IN ('arquivos_ortus_insert', 'arquivos_ortus_update')`);
  check(G12, 'bucket de arquivos sem envio direto pela API (só por link assinado do servidor)', politicasStorage.length === 0,
    politicasStorage.map((p) => p.policyname).join(', '));
  check(G12, 'ninguém grava arquivo direto no bucket, nem no caminho do próprio paciente',
    await barrado(comumX, `INSERT INTO storage.objects (bucket_id, name) VALUES ('arquivos_ortus', $1)`, [`pacientes/${pacX}/documentos/rls.pdf`]));

  check(G12, 'cartão de prótese não vai para o quadro de outra clínica, nem com paciente próprio',
    await barrado(adminX, `INSERT INTO public.kanban_cartoes (clinica_id, paciente_id, paciente_nome) VALUES ($1::text, $2, 'RLS')`, [clinY, pacX]));
  check(G12, 'cartão de prótese não junta paciente de outra clínica',
    await barrado(adminX, `INSERT INTO public.kanban_cartoes (clinica_id, paciente_id, paciente_nome) VALUES ($1::text, $2, 'RLS')`, [clinX, pacY]));
  check(G12, 'cartão de prótese da própria clínica é aceito',
    (await linhas(comumX, `INSERT INTO public.kanban_cartoes (clinica_id, paciente_id, paciente_nome) VALUES ($1::text, $2, 'RLS')`, [clinX, pacX])) === 1);

  check(G12, 'membro comum não cria regra de comissão',
    await barrado(comumX, `INSERT INTO public.comissoes_regras (profissional_id, clinica_id, gatilho, tipo, valor, ativo) VALUES ($1, $2, 'debito_recebido', 'percentual', 100, true)`, [comumX.prof, clinX]));
  check(G12, 'administrador cria regra de comissão',
    (await linhas(adminX, `INSERT INTO public.comissoes_regras (profissional_id, clinica_id, gatilho, tipo, valor, ativo) VALUES ($1, $2, 'debito_recebido', 'percentual', 10, true)`, [comumX.prof, clinX])) === 1);
  const lancamento = await um(
    `INSERT INTO public.comissoes_lancamentos (profissional_id, clinica_id, descricao, valor_base, valor_comissao, status) VALUES ($1, $2, 'RLS', 100, 10, 'pendente') RETURNING id`,
    [comumX.prof, clinX]);
  check(G12, 'membro comum não marca a própria comissão como paga',
    await barrado(comumX, `UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE id = $1`, [lancamento.id]));
  check(G12, 'membro comum não apaga lançamento de comissão',
    await barrado(comumX, `DELETE FROM public.comissoes_lancamentos WHERE id = $1`, [lancamento.id]));
  check(G12, 'administrador marca a comissão como paga',
    (await linhas(adminX, `UPDATE public.comissoes_lancamentos SET status = 'pago' WHERE id = $1`, [lancamento.id])) === 1);

  await db.query(`INSERT INTO public.whatsapp_envios (clinica_id, chave, tipo, status) VALUES ($1, $2, 'lembrete', 'enviada')`, [clinX, `rls:${marca}`]);
  check(G12, 'registro de mensagem enviada não se apaga pela API (o lembrete sairia de novo)',
    await barrado(adminX, `DELETE FROM public.whatsapp_envios WHERE chave = $1`, [`rls:${marca}`]));

  const tokenLink = crypto.randomBytes(16).toString('hex');
  check(G12, 'link de anamnese não é gravado com a clínica de outro',
    await barrado(adminX, `INSERT INTO public.anamnese_links (paciente_id, clinica_id, token_hash, expires_at, modelo_id) VALUES ($1, $2, $3, now() + interval '1 day', 'padrao')`, [pacX, clinY, `a${tokenLink}`]));
  check(G12, 'link de anamnese não é gravado com validade de anos',
    await barrado(adminX, `INSERT INTO public.anamnese_links (paciente_id, clinica_id, token_hash, expires_at, modelo_id) VALUES ($1, $2, $3, now() + interval '10 years', 'padrao')`, [pacX, clinX, `b${tokenLink}`]));
  const linkCerto = await linhas(adminX,
    `INSERT INTO public.anamnese_links (paciente_id, clinica_id, token_hash, expires_at, modelo_id) VALUES ($1, $2, $3, now() + interval '72 hours', 'padrao')`,
    [pacX, clinX, `c${tokenLink}`], { manter: true });
  check(G12, 'link de anamnese da própria clínica, por 72 h, é aceito', linkCerto === 1, JSON.stringify(linkCerto));
  check(G12, 'link de anamnese não é prorrogado depois de criado',
    await barrado(adminX, `UPDATE public.anamnese_links SET expires_at = expires_at + interval '30 days' WHERE token_hash = $1`, [`c${tokenLink}`]));

  check(G12, 'agendamento não leva paciente de outra rede',
    await barrado(comumX, `INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, now() + interval '4 days', 'x', 'agendado')`, [pacY, clinX]));
  check(G12, 'tarefa não leva paciente de outra rede',
    await barrado(comumX, `INSERT INTO public.tarefas (clinica_id, titulo, paciente_id) VALUES ($1, 'RLS tarefa', $2)`, [clinX, pacY]));
  check(G12, 'tarefa não vai para responsável de outra rede',
    await barrado(comumX, `INSERT INTO public.tarefas (clinica_id, titulo, responsavel_id) VALUES ($1, 'RLS tarefa', $2)`, [clinX, adminY.prof]));
  const tarefaCerta = await como(comumX, () => db.query(
    `INSERT INTO public.tarefas (clinica_id, titulo, paciente_id, responsavel_id, data_limite) VALUES ($1, 'RLS tarefa certa', $2, $3, public.hoje_br())`, [clinX, pacX, adminX.prof]), { manter: true });
  const alertaHoje = await como(comumX, () => um(`SELECT alerta_data FROM public.v_tarefas_completo WHERE titulo = 'RLS tarefa certa'`));
  check(G12, 'tarefa com paciente e responsável da clínica grava, e o prazo de hoje (Brasília) não aparece atrasado',
    !tarefaCerta?.erro && tarefaCerta?.rowCount === 1 && alertaHoje?.alerta_data === 'proxima', JSON.stringify([tarefaCerta?.erro, alertaHoje]));

  check(G12, 'logado não consulta a situação financeira de outra rede',
    Boolean((await como(comumX, () => db.query(`SELECT public.rede_status_financeiro($1)`, [redeY.id]))).erro));

  // ==================================================================
  // 10. Assinatura e cobrança
  // ==================================================================
  const G10 = 'Assinatura e cobrança';
  const H = 'public.hoje_br()';
  const estadoDe = async (args) => (await um(`SELECT public.assinatura_estado(${args}) AS e`)).e;
  const redeAgora = async (id) => um(`SELECT assinatura_status, cobranca_automatica FROM public.redes WHERE id = $1`, [id]);
  const faturaAgora = async (id) => um(`SELECT status, pagamento_status, pagamento_ref FROM public.faturas WHERE id = $1`, [id]);
  const avisos = async (rede, tipo) => Number((await um(`SELECT count(*)::int AS n FROM public.assinatura_avisos WHERE rede_id = $1 AND tipo = $2`, [rede, tipo])).n);
  const novoPaciente = (quem, clinica) => como(quem, () => db.query(
    `INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('RLS assinatura', '11999990009', $1)`, [clinica]));
  const gravou = (r) => !r?.erro && r?.rowCount === 1;
  const barradoPelaAssinatura = (r) => r?.codigo === 'PT402' && /Assinatura suspensa/.test(r?.erro || '');

  check(G10, 'régua: cobrança manual nunca bloqueia sozinha', (await estadoDe(`true, false, false, ${H} - 90, NULL, ${H}`)) === 'sem_cobranca');
  check(G10, 'régua: no dia do vencimento ainda está em dia', (await estadoDe(`true, false, true, ${H}, NULL, ${H}`)) === 'ativa');
  check(G10, 'régua: do 1º ao 7º dia de atraso é só aviso',
    (await estadoDe(`true, false, true, ${H} - 1, NULL, ${H}`)) === 'em_atraso' && (await estadoDe(`true, false, true, ${H} - 7, NULL, ${H}`)) === 'em_atraso');
  check(G10, 'régua: no 8º dia entra em modo de consulta', (await estadoDe(`true, false, true, ${H} - 8, NULL, ${H}`)) === 'bloqueada');
  check(G10, 'régua: prazo extra dado pelo dono adia o bloqueio', (await estadoDe(`true, false, true, ${H} - 30, ${H} + 2, ${H}`)) === 'em_atraso');
  check(G10, 'régua: rede desligada ou cancelada fica em modo de consulta',
    (await estadoDe(`false, false, true, NULL, NULL, ${H}`)) === 'suspensa' && (await estadoDe(`true, true, true, NULL, NULL, ${H}`)) === 'cancelada');

  // Rede que já existia: cobrança manual. Fatura vencida há dois meses não muda nada.
  await db.query(
    `INSERT INTO public.faturas (rede_id, competencia, vencimento, valor_centavos, status)
     VALUES ($1, date_trunc('month', ${H} - 60)::date, ${H} - 60, 19700, 'aberta')`, [redeY.id]);
  check(G10, 'rede com cobrança manual e fatura vencida continua gravando',
    (await redeAgora(redeY.id)).assinatura_status === 'sem_cobranca' && gravou(await novoPaciente(adminY, clinY)));

  // O dono liga a cobrança automática nessa rede: a fatura de 60 dias não bloqueia na hora.
  await db.query(`UPDATE public.redes SET cobranca_automatica = true WHERE id = $1`, [redeY.id]);
  const ligadaY = await um(`SELECT assinatura_status, divida_desde = ${H} AS divida_hoje, regua_desde = ${H} AS regua_hoje FROM public.redes WHERE id = $1`, [redeY.id]);
  check(G10, 'ligar a cobrança com fatura antiga em aberto não bloqueia na hora (a dívida conta da ativação)',
    ligadaY.assinatura_status === 'ativa' && ligadaY.divida_hoje === true && ligadaY.regua_hoje === true && gravou(await novoPaciente(adminY, clinY)), JSON.stringify(ligadaY));
  const ligadaY8 = (await um(`SELECT public.assinatura_recalcular($1, ${H} + 8) AS r`, [redeY.id])).r;
  check(G10, 'e só entra em modo de consulta depois da tolerância contada da ativação', ligadaY8.depois === 'bloqueada', JSON.stringify(ligadaY8));
  await db.query(`UPDATE public.redes SET cobranca_automatica = false WHERE id = $1`, [redeY.id]);
  await db.query(`SELECT public.assinatura_recalcular($1, NULL)`, [redeY.id]);
  await db.query(`DELETE FROM public.assinatura_avisos WHERE rede_id = $1`, [redeY.id]);

  // Rede com cobrança automática: atraso de 3 dias. A régua já valia havia meses (data simulada).
  await db.query(`UPDATE public.redes SET cobranca_automatica = true, valor_mensal_centavos = 19700, plano = 'profissional' WHERE id = $1`, [redeX.id]);
  await db.query(`UPDATE public.redes SET regua_desde = ${H} - 120 WHERE id = $1`, [redeX.id]);
  const fatX = Number((await um(
    `INSERT INTO public.faturas (rede_id, competencia, vencimento, valor_centavos, status, origem)
     VALUES ($1, date_trunc('month', ${H} - 3)::date, ${H} - 3, 19700, 'aberta', 'automatica') RETURNING id`, [redeX.id])).id);
  check(G10, 'fatura vencida há 3 dias deixa a rede em atraso', (await redeAgora(redeX.id)).assinatura_status === 'em_atraso');
  check(G10, 'em atraso a clínica ainda grava', gravou(await novoPaciente(adminX, clinX)));
  check(G10, 'aviso de atraso entra uma vez na caixa de saída', (await avisos(redeX.id, 'fatura_atrasada')) === 1);

  // Atraso de 9 dias: modo de consulta.
  await db.query(`UPDATE public.faturas SET vencimento = ${H} - 9 WHERE id = $1`, [fatX]);
  const totalAntes = Number((await um(`SELECT count(*)::int AS n FROM public.pacientes WHERE clinica_id = $1`, [clinX])).n);
  check(G10, 'fatura vencida há 9 dias bloqueia a rede', (await redeAgora(redeX.id)).assinatura_status === 'bloqueada');
  const tentativa = await novoPaciente(adminX, clinX);
  check(G10, 'modo de consulta: não cadastra paciente e o aviso é legível', barradoPelaAssinatura(tentativa), JSON.stringify(tentativa));
  check(G10, 'modo de consulta: não altera paciente',
    barradoPelaAssinatura(await como(adminX, () => db.query(`UPDATE public.pacientes SET nome = 'x' WHERE id = $1`, [pacX]))));
  check(G10, 'modo de consulta: não apaga paciente',
    barradoPelaAssinatura(await como(adminX, () => db.query(`DELETE FROM public.pacientes WHERE id = $1`, [pacX]))));
  check(G10, 'modo de consulta: não grava evolução no prontuário',
    barradoPelaAssinatura(await como(adminX, () => db.query(`INSERT INTO public.paciente_evolucoes (paciente_id, texto, data) VALUES ($1, 'x', current_date)`, [pacX]))));
  check(G10, 'modo de consulta: não agenda',
    barradoPelaAssinatura(await como(comumX, () => db.query(
      `INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, now() + interval '3 days', 'x', 'agendado')`, [pacX, clinX]))));
  const partes = await como(comumX, () => db.query(`SELECT public.agendamento_salvar_partes(
    NULL, $1, $2, NULL, 'x', 'blue', 'agendado', 0, 0, '', '[{"data_hora":"2031-01-01T09:00:00-03:00"}]'::jsonb)`, [clinX, pacX]));
  check(G10, 'modo de consulta: função de agenda em partes também é barrada', barradoPelaAssinatura(partes), JSON.stringify(partes));
  const leitura = await como(comumX, () => rows(`SELECT id FROM public.pacientes WHERE clinica_id = $1`, [clinX]));
  const agendaLida = await como(comumX, () => rows(`SELECT id FROM public.agendamentos WHERE id = $1`, [agX]));
  check(G10, 'modo de consulta: prontuário e agenda continuam legíveis e inteiros',
    !leitura.erro && leitura.length === totalAntes && agendaLida.length === 1, `${leitura.length}/${totalAntes}`);
  check(G10, 'bloqueio de uma rede não atinge a outra', gravou(await novoPaciente(adminY, clinY)));
  check(G10, 'servidor (lembrete, arquivos, limpeza) não é barrado',
    (await db.query(`UPDATE public.pacientes SET telefone = telefone WHERE id = $1`, [pacX])).rowCount === 1);
  check(G10, 'aviso de bloqueio entra na caixa de saída', (await avisos(redeX.id, 'acesso_bloqueado')) === 1);

  // Pagamento informado pelo provedor.
  const pagar = async (ref, referencia, estadoPg, valor, extra = {}) => (await um(
    `SELECT public.pagamento_aplicar('mercadopago', $1, $2, $3, $4, $5, $6, 'BRL', now(), 'pix', 'teste') AS r`,
    [ref, referencia, estadoPg, extra.estadoProvedor || estadoPg, extra.detalhe || '', valor])).r;
  const errado = await pagar(`rls-${marca}-0`, `fatura_${fatX}`, 'aprovado', 100, { estadoProvedor: 'approved' });
  check(G10, 'pagamento com valor diferente não quita a fatura',
    errado.resultado === 'revisar' && errado.motivo === 'valor_divergente' && (await faturaAgora(fatX)).status === 'aberta', JSON.stringify(errado));
  const recusa = await pagar(`rls-${marca}-r`, `fatura_${fatX}`, 'recusado', 19700, { estadoProvedor: 'rejected', detalhe: 'cc_rejected_other_reason' });
  check(G10, 'pagamento recusado aparece na fatura, que segue aberta',
    recusa.resultado === 'aplicado' && (await faturaAgora(fatX)).status === 'aberta' && (await faturaAgora(fatX)).pagamento_status === 'recusado');
  const pago = await pagar(`rls-${marca}-1`, `fatura_${fatX}`, 'aprovado', 19700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  check(G10, 'pagamento confirmado quita a fatura e reabre a rede',
    pago.resultado === 'aplicado' && (await faturaAgora(fatX)).status === 'paga' && (await redeAgora(redeX.id)).assinatura_status === 'ativa', JSON.stringify(pago));
  check(G10, 'depois de pagar a clínica volta a gravar', gravou(await novoPaciente(adminX, clinX)));
  check(G10, 'aviso de reabertura entra na caixa de saída', (await avisos(redeX.id, 'acesso_reaberto')) === 1);
  const repetido = await pagar(`rls-${marca}-1`, `fatura_${fatX}`, 'aprovado', 19700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  const trilha = await um(`SELECT count(*)::int AS n, max(vezes) AS vezes FROM public.pagamento_eventos WHERE pagamento_ref = $1`, [`rls-${marca}-1`]);
  check(G10, 'o mesmo aviso de pagamento entregue duas vezes não muda nada',
    repetido.resultado === 'ignorado' && trilha.n === 1 && Number(trilha.vezes) === 2, JSON.stringify([repetido, trilha]));
  const dobro = await pagar(`rls-${marca}-2`, `fatura_${fatX}`, 'aprovado', 19700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  check(G10, 'segundo pagamento da mesma fatura fica para conferência, sem quitar de novo',
    dobro.resultado === 'revisar' && dobro.motivo === 'duplicado' && (await faturaAgora(fatX)).pagamento_ref === `rls-${marca}-1`, JSON.stringify(dobro));
  await db.query(`UPDATE public.assinatura_avisos SET enviado_em = now(), tentativas = 1 WHERE rede_id = $1 AND tipo = 'fatura_atrasada'`, [redeX.id]);
  const estorno = await pagar(`rls-${marca}-1`, `fatura_${fatX}`, 'estornado', 19700, { estadoProvedor: 'refunded' });
  const amanha = (await um(`SELECT public.assinatura_recalcular($1, ${H} + 1) AS r`, [redeX.id])).r;
  const atrasoDeVolta = await um(`SELECT count(*)::int AS n, count(*) FILTER (WHERE enviado_em IS NULL AND tentativas = 0)::int AS na_fila FROM public.assinatura_avisos WHERE rede_id = $1 AND tipo = 'fatura_atrasada'`, [redeX.id]);
  check(G10, 'pagamento devolvido: o e-mail de atraso, que já tinha saído, volta para a fila', atrasoDeVolta.n === 1 && atrasoDeVolta.na_fila === 1, JSON.stringify(atrasoDeVolta));
  const depois = (await um(`SELECT public.assinatura_recalcular($1, ${H} + 8) AS r`, [redeX.id])).r;
  check(G10, 'estorno volta a contar como dívida e bloqueia depois da tolerância',
    estorno.resultado === 'aplicado' && (await faturaAgora(fatX)).status === 'estornada' && amanha.depois === 'em_atraso' && depois.depois === 'bloqueada',
    JSON.stringify([estorno, amanha, depois]));
  await db.query(`SELECT public.assinatura_recalcular($1, NULL)`, [redeX.id]);

  // Fatura do mês (data simulada, só na rede criada para isto).
  const redeZ = await um(
    `INSERT INTO public.redes (nome, cobranca_automatica, valor_mensal_centavos, dia_vencimento, plano)
     VALUES ($1, true, 9700, 10, 'basico') RETURNING id`, [`RLS Rede Z ${marca}`]);
  const gerar = async (dia) => ((await um(`SELECT public.assinatura_gerar_competencias($1::date, $2) AS r`, [dia, redeZ.id])).r.criadas || []);
  const faturasZ = async () => rows(`SELECT id, competencia::text, vencimento::text, status, origem FROM public.faturas WHERE rede_id = $1 ORDER BY competencia`, [redeZ.id]);
  check(G10, 'antes da antecedência de 5 dias nada é gerado', (await gerar('2031-03-04')).length === 0);
  const g1 = await gerar('2031-03-05');
  check(G10, 'fatura do mês nasce 5 dias antes do vencimento',
    g1.length === 1 && g1[0].competencia === '2031-03-01' && g1[0].vencimento === '2031-03-10', JSON.stringify(g1));
  check(G10, 'rodar a rotina de novo não cobra a mesma competência duas vezes',
    (await gerar('2031-03-05')).length === 0 && (await gerar('2031-03-09')).length === 0 && (await faturasZ()).length === 1);
  check(G10, 'aviso de fatura gerada entra uma vez na caixa de saída', (await avisos(redeZ.id, 'fatura_gerada')) === 1);
  await db.query(`UPDATE public.faturas SET status = 'paga', pago_em = DATE '2031-03-08' WHERE rede_id = $1`, [redeZ.id]);
  await db.query(
    `INSERT INTO public.faturas (rede_id, competencia, vencimento, valor_centavos, status) VALUES ($1, DATE '2031-04-15', DATE '2031-04-20', 9700, 'aberta')`, [redeZ.id]);
  check(G10, 'fatura manual do mesmo mês conta: a automática não duplica',
    (await gerar('2031-04-05')).length === 0 && (await faturasZ()).filter((f) => f.competencia.startsWith('2031-04')).length === 1);
  check(G10, 'rede em modo de consulta não acumula fatura nova', (await gerar('2031-06-05')).length === 0 && (await faturasZ()).length === 2);
  await db.query(`UPDATE public.faturas SET status = 'paga', pago_em = DATE '2031-06-04' WHERE rede_id = $1 AND status = 'aberta'`, [redeZ.id]);
  const retomada = await gerar('2031-06-05');
  check(G10, 'pagou: o ciclo retoma no mês corrente, sem cobrar os meses parados',
    retomada.length === 1 && retomada[0].competencia === '2031-06-01' && retomada[0].vencimento === '2031-06-10', JSON.stringify(retomada));

  // Compra pela página pública: do pagamento à conta de administrador.
  const emailNovo = `rls-novo-${marca}@ortus.invalid`;
  const pedido = await um(
    `INSERT INTO public.assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, telefone, aceite_termos_em)
     VALUES ('profissional', 'Profissional', 19700, $1, 'RLS Nova Dona', $2, '11999990002', now()) RETURNING id`, [`RLS Clínica Nova ${marca}`, emailNovo]);
  const refPedido = `pedido_${pedido.id.replace(/-/g, '')}`;
  const pedidoAgora = async () => um(`SELECT status, pagamento_status, rede_id, clinica_id, fatura_id FROM public.assinatura_pedidos WHERE id = $1`, [pedido.id]);
  const tentar = async (sql, params) => {
    await db.query('SAVEPOINT tentar');
    try {
      const r = await db.query(sql, params);
      await db.query('ROLLBACK TO SAVEPOINT tentar');
      return { erro: null, linhas: r.rows };
    } catch (err) {
      await db.query('ROLLBACK TO SAVEPOINT tentar');
      return { erro: err.message };
    }
  };
  const recusado = await pagar(`rls-${marca}-p0`, refPedido, 'recusado', 19700, { estadoProvedor: 'rejected', detalhe: 'cc_rejected_insufficient_amount' });
  let ped = await pedidoAgora();
  check(G10, 'compra recusada fica visível e não cria conta',
    recusado.resultado === 'aplicado' && recusado.provisionar === false && ped.status === 'aguardando_pagamento' && ped.pagamento_status === 'recusado', JSON.stringify(recusado));
  const userNovo = crypto.randomUUID();
  // Como o servidor faz: o usuário da compra nasce marcado com o pedido (app_metadata.pedido_assinatura).
  await db.query(
    `INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data) VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3::jsonb)`,
    [userNovo, emailNovo, JSON.stringify({ pedido_assinatura: pedido.id })]);
  const cedo = await tentar(`SELECT public.assinatura_provisionar($1, $2)`, [pedido.id, userNovo]);
  check(G10, 'conta não nasce antes do pagamento', Boolean(cedo.erro), 'criou sem pagamento');
  const aprovado = await pagar(`rls-${marca}-p1`, refPedido, 'aprovado', 19700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  check(G10, 'compra aprovada marca o pedido como pago e pede a criação da conta',
    aprovado.resultado === 'aplicado' && aprovado.provisionar === true && (await pedidoAgora()).status === 'pago', JSON.stringify(aprovado));
  const reserva1 = (await um(`SELECT public.assinatura_pedido_reservar($1) AS r`, [pedido.id])).r;
  const reserva2 = (await um(`SELECT public.assinatura_pedido_reservar($1) AS r`, [pedido.id])).r;
  check(G10, 'só uma execução por vez cria a conta', Boolean(reserva1) && reserva2 === null);
  const prov = (await um(`SELECT public.assinatura_provisionar($1, $2) AS r`, [pedido.id, userNovo])).r;
  ped = await pedidoAgora();
  const nasceu = await um(
    `SELECT r.cobranca_automatica, r.assinatura_status, r.valor_mensal_centavos, r.plano, c.is_matriz, p.nivel_acesso, p.precisa_trocar_senha,
            pc.convidado, f.status AS fatura_status, f.origem AS fatura_origem, f.valor_centavos AS fatura_valor
       FROM public.redes r
       JOIN public.clinicas c ON c.rede_id = r.id
       JOIN public.profissionais_clinicas pc ON pc.clinica_id = c.id
       JOIN public.profissionais p ON p.id = pc.profissional_id
       JOIN public.faturas f ON f.rede_id = r.id
      WHERE r.id = $1 AND p.user_id = $2`, [prov.rede_id, userNovo]);
  check(G10, 'conta nasce completa: rede, clínica, administrador, vínculo e primeira fatura paga',
    ped.status === 'provisionado' && nasceu && nasceu.cobranca_automatica === true && nasceu.assinatura_status === 'ativa'
      && nasceu.valor_mensal_centavos === 19700 && nasceu.plano === 'profissional' && nasceu.is_matriz === true
      && nasceu.nivel_acesso === 'admin' && nasceu.precisa_trocar_senha === true && nasceu.convidado === false
      && nasceu.fatura_status === 'paga' && nasceu.fatura_origem === 'checkout' && nasceu.fatura_valor === 19700,
    JSON.stringify(nasceu));
  const prov2 = (await um(`SELECT public.assinatura_provisionar($1, $2) AS r`, [pedido.id, userNovo])).r;
  const contagem = await um(
    `SELECT (SELECT count(*)::int FROM public.clinicas WHERE rede_id = $1) AS clinicas,
            (SELECT count(*)::int FROM public.faturas WHERE rede_id = $1) AS faturas,
            (SELECT count(*)::int FROM public.profissionais WHERE user_id = $2) AS perfis`, [prov.rede_id, userNovo]);
  check(G10, 'criar a conta duas vezes não duplica nada',
    prov2.ja_existia === true && contagem.clinicas === 1 && contagem.faturas === 1 && contagem.perfis === 1, JSON.stringify(contagem));
  const repetePedido = await pagar(`rls-${marca}-p1`, refPedido, 'aprovado', 19700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  check(G10, 'aviso repetido do pagamento da compra não recria a conta', repetePedido.resultado === 'ignorado' && repetePedido.provisionar === false);
  const novaDona = { sub: userNovo, email: emailNovo };
  const clinNova = Number(prov.clinica_id);
  const pacNovo = await como(novaDona, () => um(
    `INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('RLS Primeiro Paciente', '11999990003', $1) RETURNING id`, [clinNova]), { manter: true });
  const agNovo = pacNovo?.id ? await como(novaDona, () => db.query(
    `INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, now() + interval '2 days', 'Avaliação', 'agendado')`,
    [pacNovo.id, clinNova])) : null;
  check(G10, 'quem acabou de assinar cadastra paciente e agenda sem passo manual', Boolean(pacNovo?.id) && gravou(agNovo), JSON.stringify([pacNovo, agNovo?.erro]));
  const sit = (await como(novaDona, () => um(`SELECT public.assinatura_situacao($1, true) AS s`, [clinNova])))?.s;
  check(G10, 'administrador vê a própria assinatura, a próxima cobrança e as faturas',
    sit && sit.estado === 'ativa' && sit.pode_gravar === true && sit.admin === true && sit.valor_centavos === 19700
      && Boolean(sit.proxima_cobranca) && Array.isArray(sit.faturas) && sit.faturas.length === 1, JSON.stringify(sit));
  const estornoCompra = await pagar(`rls-${marca}-p1`, refPedido, 'contestado', 19700, { estadoProvedor: 'charged_back' });
  ped = await pedidoAgora();
  check(G10, 'contestação da compra marca pedido e fatura, sem apagar a conta',
    estornoCompra.resultado === 'aplicado' && ped.status === 'contestado' && (await faturaAgora(ped.fatura_id)).status === 'contestada'
      && Number((await um(`SELECT count(*)::int AS n FROM public.pacientes WHERE clinica_id = $1`, [clinNova])).n) === 1);
  const evento = async (ref, estadoProvedor, detalhe) => um(
    `SELECT resultado, motivo FROM public.pagamento_eventos WHERE pagamento_ref = $1 AND estado_provedor = $2 AND detalhe = $3`, [ref, estadoProvedor, detalhe]);
  const fase = await pagar(`rls-${marca}-p1`, refPedido, 'contestado', 19700, { estadoProvedor: 'charged_back', detalhe: 'reimbursed' });
  check(G10, 'contestação que muda de fase vai para conferência (não é ignorada)',
    fase.resultado === 'revisar' && fase.motivo === 'contestacao_atualizada' && (await evento(`rls-${marca}-p1`, 'charged_back', 'reimbursed'))?.resultado === 'revisar',
    JSON.stringify(fase));
  // A clínica paga de novo a fatura contestada e, depois, a contestação é decidida a favor (o 1º pagamento volta).
  const pagouDeNovo = await pagar(`rls-${marca}-p2`, `fatura_${ped.fatura_id}`, 'aprovado', 19700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  const revertida = await pagar(`rls-${marca}-p1`, refPedido, 'aprovado', 19700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  const eventoRevertida = await evento(`rls-${marca}-p1`, 'approved', 'accredited');
  check(G10, 'contestação revertida depois de a clínica pagar de novo: dinheiro em dobro vai para conferência',
    pagouDeNovo.resultado === 'aplicado' && revertida.resultado === 'revisar' && revertida.motivo === 'duplicado'
      && eventoRevertida?.resultado === 'revisar' && eventoRevertida?.motivo === 'duplicado' && (await faturaAgora(ped.fatura_id)).pagamento_ref === `rls-${marca}-p2`,
    JSON.stringify([pagouDeNovo, revertida, eventoRevertida]));
  // Segunda compra paga com o mesmo e-mail (já virou conta): conferência, sem segunda conta.
  const pedidoDuplo = await um(
    `INSERT INTO public.assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, aceite_termos_em)
     VALUES ('basico', 'Básico', 9700, 'RLS Segunda Compra', 'RLS Nova Dona', $1, now()) RETURNING id`, [emailNovo]);
  const duplo = await pagar(`rls-${marca}-p3`, `pedido_${pedidoDuplo.id.replace(/-/g, '')}`, 'aprovado', 9700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  check(G10, 'segunda compra paga com o mesmo e-mail vai para conferência, sem criar outra conta',
    duplo.resultado === 'revisar' && duplo.motivo === 'duplicado' && duplo.provisionar === false
      && (await um(`SELECT status FROM public.assinatura_pedidos WHERE id = $1`, [pedidoDuplo.id])).status === 'aguardando_pagamento', JSON.stringify(duplo));
  // E-mail que ganhou conta por outro caminho (convite) antes de a compra ser paga.
  const pedidoConvidado = await um(
    `INSERT INTO public.assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, aceite_termos_em)
     VALUES ('basico', 'Básico', 9700, 'RLS Compra de Quem Já Tem Conta', 'RLS Comum', $1, now()) RETURNING id`, [comumX.email]);
  const emUso = await pagar(`rls-${marca}-p4`, `pedido_${pedidoConvidado.id.replace(/-/g, '')}`, 'aprovado', 9700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  check(G10, 'compra paga de e-mail que já tem conta vai para conferência (não vira segunda conta)',
    emUso.resultado === 'revisar' && emUso.motivo === 'email_em_uso' && emUso.provisionar === false, JSON.stringify(emUso));
  // Compras ainda sem pagamento do mesmo e-mail: várias podem existir; pagar uma encerra as outras.
  const emailVarias = `rls-varias-${marca}@ortus.invalid`;
  const [compraA, compraB] = await Promise.all([1, 2].map(() => um(
    `INSERT INTO public.assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, aceite_termos_em)
     VALUES ('basico', 'Básico', 9700, 'RLS Várias', 'RLS Várias', $1, now()) RETURNING id`, [emailVarias])));
  const pagaA = await pagar(`rls-${marca}-p5`, `pedido_${compraA.id.replace(/-/g, '')}`, 'aprovado', 9700, { estadoProvedor: 'approved', detalhe: 'accredited' });
  const statusB = (await um(`SELECT status FROM public.assinatura_pedidos WHERE id = $1`, [compraB.id])).status;
  check(G10, 'duas compras sem pagamento do mesmo e-mail convivem; pagar uma encerra a outra',
    pagaA.resultado === 'aplicado' && pagaA.provisionar === true && statusB === 'cancelado', JSON.stringify([pagaA, statusB]));

  // Quem trabalha em outra clínica não vira administrador comprando com o próprio e-mail.
  const pedidoEsperto = await um(
    `INSERT INTO public.assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, aceite_termos_em, status, pagamento_ref, pagamento_status)
     VALUES ('basico', 'Básico', 9700, 'RLS Atalho', 'RLS Comum', $1, now(), 'pago', $2, 'aprovado') RETURNING id`, [comumX.email, `rls-${marca}-e`]);
  const atalho = await tentar(`SELECT public.assinatura_provisionar($1, $2)`, [pedidoEsperto.id, comumX.sub]);
  check(G10, 'membro de uma clínica não vira administrador comprando com o próprio e-mail', Boolean(atalho.erro), 'provisionou conta já existente');

  // O que o cliente não alcança.
  for (const [nome, chamada] of [
    ['pagamento_aplicar', `SELECT public.pagamento_aplicar('mercadopago', 'x', 'fatura_1', 'aprovado', 'approved', '', 1, 'BRL', now(), 'pix', 'x')`],
    ['assinatura_provisionar', `SELECT public.assinatura_provisionar(gen_random_uuid(), gen_random_uuid())`],
    ['assinatura_pedido_reservar', `SELECT public.assinatura_pedido_reservar(gen_random_uuid())`],
    ['assinatura_recalcular', `SELECT public.assinatura_recalcular(gen_random_uuid(), NULL)`],
    ['assinatura_recalcular_todas', `SELECT public.assinatura_recalcular_todas(NULL)`],
    ['assinatura_gerar_competencias', `SELECT public.assinatura_gerar_competencias(NULL, NULL)`],
    ['assinatura_usuario_por_email', `SELECT public.assinatura_usuario_por_email('a@b.c')`],
    ['assinatura_destinatarios', `SELECT * FROM public.assinatura_destinatarios(gen_random_uuid())`],
  ]) {
    check(G10, `cliente não executa ${nome}`, Boolean((await como(adminX, () => db.query(chamada))).erro));
  }
  for (const tabela of ['assinatura_pedidos', 'pagamento_eventos', 'assinatura_avisos', 'faturas']) {
    const lido = await como(adminX, () => rows(`SELECT 1 FROM public.${tabela}`));
    check(G10, `administrador de clínica não lê ${tabela} direto`, Boolean(lido.erro) || lido.length === 0, `${lido.length} linhas`);
    check(G10, `administrador de clínica não apaga em ${tabela}`, await barrado(adminX, `DELETE FROM public.${tabela}`));
  }
  const pedidosDoDono = await como(dono, () => rows(`SELECT id FROM public.assinatura_pedidos WHERE id = $1`, [pedido.id]));
  check(G10, 'dono da plataforma lê os pedidos de assinatura', !pedidosDoDono.erro && pedidosDoDono.length === 1);
  check(G10, 'dados comerciais da rede não chegam à equipe da clínica',
    Boolean((await como(adminX, () => db.query(`SELECT observacao FROM public.redes`))).erro)
      && Boolean((await como(adminX, () => db.query(`SELECT valor_mensal_centavos, contato_email FROM public.redes`))).erro));
  const redesVistas = await como(comumX, () => rows(`SELECT id, nome FROM public.redes`));
  check(G10, 'equipe enxerga só o nome da própria rede', !redesVistas.erro && redesVistas.length === 1 && redesVistas[0].id === redeX.id, JSON.stringify(redesVistas));
  check(G10, 'cliente não mexe na cobrança da própria rede',
    await barrado(adminX, `UPDATE public.redes SET cobranca_automatica = false, ativa = true, divida_desde = NULL WHERE id = $1`, [redeX.id]));
  check(G10, 'cliente não altera o catálogo de planos', await barrado(adminX, `UPDATE public.planos_saas SET valor_centavos = 1 WHERE codigo = 'profissional'`));
  const sitComum = (await como(comumX, () => um(`SELECT public.assinatura_situacao($1, true) AS s`, [clinX])))?.s;
  check(G10, 'membro comum recebe só o estado, sem valores nem faturas',
    sitComum && sitComum.admin === false && typeof sitComum.pode_gravar === 'boolean' && !('valor_centavos' in sitComum) && !('faturas' in sitComum), JSON.stringify(sitComum));
  check(G10, 'assinatura de outra clínica não é consultada',
    Boolean((await como(comumX, () => db.query(`SELECT public.assinatura_situacao($1, true)`, [clinY]))).erro));

  // ==================================================================
  // 11. Relatos ao suporte
  // ==================================================================
  const G11 = 'Relatos ao suporte';
  const relato = Number((await um(
    `INSERT INTO public.relatos_suporte (tipo, assunto, descricao, autor_user_id, autor_profissional_id, autor_nome, clinica_id, clinica_nome)
     VALUES ('bug', 'RLS relato', 'descrição de teste', $1, $2, 'RLS comum-x', $3, 'RLS Clínica X') RETURNING id`, [comumX.sub, comumX.prof, clinX])).id);
  const verRelato = async (quem) => como(quem, () => rows(`SELECT id FROM public.relatos_suporte WHERE id = $1`, [relato]));
  check(G11, 'quem enviou lê o próprio relato', (await verRelato(comumX)).length === 1);
  check(G11, 'colega da mesma clínica não lê o relato alheio', (await verRelato(adminX)).length === 0);
  check(G11, 'outra clínica não lê o relato', (await verRelato(adminY)).length === 0);
  check(G11, 'dono da plataforma lê a fila', (await verRelato(dono)).length === 1);
  check(G11, 'ninguém grava relato direto pela API (só pelo servidor)',
    await barrado(comumX, `INSERT INTO public.relatos_suporte (tipo, assunto, descricao, autor_user_id) VALUES ('bug', 'x', 'x', $1)`, [comumX.sub]));
  check(G11, 'autor não muda o andamento do próprio relato', await barrado(comumX, `UPDATE public.relatos_suporte SET status = 'resolvido' WHERE id = $1`, [relato]));
  check(G11, 'autor não apaga o relato', await barrado(comumX, `DELETE FROM public.relatos_suporte WHERE id = $1`, [relato]));
  check(G11, 'nem o dono reescreve o texto do relato', await barrado(dono, `UPDATE public.relatos_suporte SET descricao = 'outro texto' WHERE id = $1`, [relato]));
  const andamento = await linhas(dono, `UPDATE public.relatos_suporte SET status = 'em_analise' WHERE id = $1`, [relato], { manter: true });
  const trilhaRelato = await um(
    `SELECT count(*)::int AS n FROM public.audit_log WHERE entidade = 'relatos_suporte' AND entidade_id = $1 AND user_id = $2`, [String(relato), dono.sub]);
  check(G11, 'dono muda o andamento e a mudança fica na trilha', andamento === 1 && trilhaRelato.n === 1, JSON.stringify([andamento, trilhaRelato]));
  // ==================================================================
  // 13. Painel SaaS: assinaturas
  // ==================================================================
  const G13 = 'Painel SaaS: assinaturas';
  for (const [nome, chamada] of [
    ['saas_assinaturas_resumo', `SELECT public.saas_assinaturas_resumo()`],
    ['saas_assinaturas_pendencias', `SELECT public.saas_assinaturas_pendencias()`],
    ['saas_rede_assinatura', `SELECT public.saas_rede_assinatura('${redeX.id}')`],
    ['saas_rede_faturas', `SELECT public.saas_rede_faturas('${redeX.id}')`],
    ['saas_assinatura_cobranca', `SELECT public.saas_assinatura_cobranca('${redeX.id}', false)`],
    ['saas_assinatura_prazo', `SELECT public.saas_assinatura_prazo('${redeX.id}', current_date + 10)`],
    ['saas_assinatura_cancelar', `SELECT public.saas_assinatura_cancelar('${redeX.id}', 'x')`],
    ['saas_assinatura_reativar', `SELECT public.saas_assinatura_reativar('${redeX.id}')`],
    ['saas_pagamento_resolver', `SELECT public.saas_pagamento_resolver(1, 'x')`],
    ['assinatura_proxima_cobranca', `SELECT public.assinatura_proxima_cobranca('${redeX.id}', NULL)`],
  ]) {
    check(G13, `administrador de clínica não executa ${nome}`, Boolean((await como(adminX, () => db.query(chamada))).erro));
  }

  const resumoDono = await como(dono, () => um(`SELECT public.saas_assinaturas_resumo() AS r`));
  check(G13, 'dono vê o resumo de assinaturas de todas as redes',
    resumoDono?.r?.redes?.[redeX.id]?.estado && resumoDono?.r?.redes?.[redeY.id]?.estado === 'sem_cobranca' && typeof resumoDono?.r?.totais?.pagamentos_revisar === 'number',
    JSON.stringify(resumoDono?.r?.totais || resumoDono));

  const semValor = await como(dono, () => db.query(`SELECT public.saas_assinatura_cobranca($1, true)`, [redeY.id]));
  check(G13, 'cobrança automática não liga em rede sem valor mensal', /valor mensal/.test(semValor?.erro || ''), semValor?.erro || 'ligou');

  const cancelou = await como(dono, () => um(`SELECT public.saas_assinatura_cancelar($1, 'teste de cancelamento') AS r`, [redeY.id]), { manter: true });
  check(G13, 'dono cancela a assinatura da rede', cancelou?.r?.estado === 'cancelada', JSON.stringify(cancelou));
  const gravaCancelada = await como(adminY, () => db.query(`INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('RLS cancelada', '1', $1)`, [clinY]));
  check(G13, 'rede cancelada fica em modo de consulta', gravaCancelada?.codigo === 'PT402', JSON.stringify(gravaCancelada));
  const leCancelada = await como(adminY, () => rows(`SELECT id FROM public.pacientes WHERE id = $1`, [pacY]));
  check(G13, 'rede cancelada continua lendo os pacientes', !leCancelada.erro && leCancelada.length === 1);
  const reativou = await como(dono, () => um(`SELECT public.saas_assinatura_reativar($1) AS r`, [redeY.id]), { manter: true });
  check(G13, 'dono reativa e a rede volta a gravar',
    reativou?.r?.estado === 'sem_cobranca'
      && (await linhas(adminY, `INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('RLS reativada', '1', $1)`, [clinY])) === 1,
    JSON.stringify(reativou));
  const trilhaRede = await um(
    `SELECT count(*)::int AS n FROM public.audit_log WHERE entidade = 'redes' AND entidade_id = $1 AND user_id = $2`, [String(redeY.id), dono.sub]);
  check(G13, 'cancelar e reativar ficam na auditoria com o autor', trilhaRede.n >= 2, JSON.stringify(trilhaRede));

  const prazoLongo = await como(dono, () => db.query(`SELECT public.saas_assinatura_prazo($1, current_date + 90)`, [redeX.id]));
  check(G13, 'prazo extra não passa de 60 dias', /60 dias/.test(prazoLongo?.erro || ''), prazoLongo?.erro || 'aceitou');

  const revisar = await um(`SELECT id FROM public.pagamento_eventos WHERE resultado = 'revisar' AND resolvido_em IS NULL AND rede_id = $1 LIMIT 1`, [redeX.id]);
  if (revisar) {
    const semNota = await como(dono, () => db.query(`SELECT public.saas_pagamento_resolver($1, '')`, [revisar.id]));
    check(G13, 'conferir pagamento exige anotação', Boolean(semNota?.erro));
    const resolveu = await como(dono, () => db.query(`SELECT public.saas_pagamento_resolver($1, 'conferido no teste')`, [revisar.id]), { manter: true });
    const trilhaPagamento = await um(`SELECT count(*)::int AS n FROM public.audit_log WHERE entidade = 'pagamento_eventos' AND entidade_id = $1`, [String(revisar.id)]);
    check(G13, 'dono dá o pagamento por conferido e fica na auditoria', !resolveu?.erro && trilhaPagamento.n === 1, JSON.stringify([resolveu?.erro, trilhaPagamento]));
  } else {
    check(G13, 'há pagamento a conferir para o teste (do grupo 10)', false, 'nenhum evento revisar na rede X');
  }

  // ==================================================================
  // 14. Rede com matriz e filial (migration 20261127)
  // ==================================================================
  const G14 = 'Rede com matriz e filial';
  const redeW = await um(`INSERT INTO public.redes (nome) VALUES ($1) RETURNING id`, [`RLS Rede W ${marca}`]);
  const clinM = Number((await um(`INSERT INTO public.clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, true) RETURNING id`, [`RLS Matriz ${marca}`, redeW.id])).id);
  const clinF = Number((await um(`INSERT INTO public.clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, false) RETURNING id`, [`RLS Filial ${marca}`, redeW.id])).id);
  const adminM = await criarPessoa('admin-m', 'admin');
  const adminF = await criarPessoa('admin-f', 'admin');
  const comumF = await criarPessoa('comum-f', 'comum');
  for (const [pessoa, clinica] of [[adminM, clinM], [adminF, clinF], [comumF, clinF]]) {
    await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [pessoa.prof, clinica]);
  }

  check(G14, 'administrador da filial não se vincula sozinho à matriz',
    await barrado(adminF, `INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [adminF.prof, clinM]));
  check(G14, 'administrador da filial não cria unidade na rede',
    await barrado(adminF, `INSERT INTO public.clinicas (nome, rede_id) VALUES ('RLS nova unidade', $1)`, [redeW.id]));
  check(G14, 'administrador da filial não mexe no perfil do dono da matriz',
    await barrado(adminF, `UPDATE public.profissionais SET nivel_acesso = 'comum' WHERE id = $1`, [adminM.prof]));
  check(G14, 'administrador da filial não apaga o perfil do dono da matriz',
    await barrado(adminF, `DELETE FROM public.profissionais WHERE id = $1`, [adminM.prof]));
  check(G14, 'administrador da matriz cria unidade na rede',
    (await linhas(adminM, `INSERT INTO public.clinicas (nome, rede_id) VALUES ('RLS unidade da matriz', $1)`, [redeW.id])) === 1);
  check(G14, 'administrador da matriz vincula gente da filial à matriz',
    (await linhas(adminM, `INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [comumF.prof, clinM])) === 1);
  check(G14, 'administrador da filial administra a própria unidade',
    (await linhas(adminF, `UPDATE public.clinicas SET telefone = '11999990000' WHERE id = $1`, [clinF])) === 1);

  const sairUltimo = await como(adminM, () => db.query(`DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [adminM.prof, clinM]));
  check(G14, 'o último administrador da matriz não sai do vínculo', /pelo menos um administrador/.test(sairUltimo?.erro || ''), sairUltimo?.erro || 'saiu');
  const rebaixar = await como(adminM, () => db.query(`UPDATE public.profissionais SET nivel_acesso = 'comum' WHERE id = $1`, [adminM.prof]));
  check(G14, 'o último administrador da matriz não se rebaixa', /pelo menos um administrador/.test(rebaixar?.erro || ''), rebaixar?.erro || 'rebaixou');
  check(G14, 'o dono da plataforma ainda consegue desvincular',
    (await linhas(dono, `DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [adminM.prof, clinM])) === 1);

  const redeAlheia = await como(adminX, () => um(`SELECT public.clinica_rede($1) AS r`, [clinM]));
  check(G14, 'quem é de outra rede não descobre a rede de uma clínica', redeAlheia && redeAlheia.r === null, JSON.stringify(redeAlheia));
  const daRede = await como(adminX, () => um(`SELECT public.profissional_e_da_rede($1, $2) AS r`, [adminM.prof, redeW.id]));
  check(G14, 'quem é de outra rede não confirma quem trabalha nela', daRede && daRede.r === false, JSON.stringify(daRede));
  const propria = await como(adminF, () => um(`SELECT public.clinica_rede($1) AS r`, [clinM]));
  check(G14, 'quem é da rede continua resolvendo a rede (as policies dependem disso)', propria?.r === redeW.id, JSON.stringify(propria));

  await db.query(`INSERT INTO public.sync_exclusoes (tabela, linha_id, clinica_id, usuario_id) VALUES ('notificacoes', $1, NULL, $2)`, [`rls-${marca}`, adminY.sub]);
  const exclusaoAlheia = await como(comumX, () => rows(`SELECT id FROM public.sync_exclusoes WHERE linha_id = $1`, [`rls-${marca}`]));
  check(G14, 'exclusão sem clínica não é lida por outra pessoa', !exclusaoAlheia.erro && exclusaoAlheia.length === 0, JSON.stringify(exclusaoAlheia));
  const exclusaoPropria = await como(adminY, () => rows(`SELECT id FROM public.sync_exclusoes WHERE linha_id = $1`, [`rls-${marca}`]));
  check(G14, 'quem apagou continua lendo a própria exclusão', !exclusaoPropria.erro && exclusaoPropria.length === 1, JSON.stringify(exclusaoPropria));
  // ==================================================================
  // 15. Ajustes finais (migration 20261128)
  // ==================================================================
  const G15 = 'Ajustes finais';
  check(G15, 'membro comum grava o dado do caixa (lancamentos_meta)',
    (await linhas(comumX, `INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'lancamentos_meta', '{}'::jsonb)`, [clinX])) === 1);
  check(G15, 'membro comum não grava configuração da clínica',
    await barrado(comumX, `INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'preferencias', '{}'::jsonb)`, [clinX]));
  check(G15, 'ninguém grava o dado do caixa de outra clínica',
    await barrado(comumX, `INSERT INTO public.configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'lancamentos_meta', '{}'::jsonb)`, [clinY]));

  const docOk = await linhas(comumX,
    `INSERT INTO public.paciente_documentos (paciente_id, nome, tipo, storage_path, meta) VALUES ($1, 'laudo.pdf', 'application/pdf', $2, '{"isPdf": true, "tamanho": 10}'::jsonb)`,
    [pacX, `pacientes/${pacX}/documentos/1_laudo.pdf`]);
  check(G15, 'documento com arquivo do próprio paciente é aceito', docOk === 1, JSON.stringify(docOk));
  check(G15, 'documento não aponta para arquivo de outro paciente',
    await barrado(comumX, `INSERT INTO public.paciente_documentos (paciente_id, nome, storage_path, meta) VALUES ($1, 'x.pdf', $2, '{}'::jsonb)`,
      [pacX, `pacientes/${pacY}/documentos/1_x.pdf`]));
  check(G15, 'documento não leva HTML embutido',
    await barrado(comumX, `INSERT INTO public.paciente_documentos (paciente_id, nome, meta) VALUES ($1, 'x.pdf', $2::jsonb)`,
      [pacX, JSON.stringify({ isPdf: true, dataUrl: 'data:text/html,<script>alert(1)</script>' })]));
  check(G15, 'documento não leva endereço de prévia',
    await barrado(comumX, `INSERT INTO public.paciente_documentos (paciente_id, nome, meta) VALUES ($1, 'x.png', $2::jsonb)`,
      [pacX, JSON.stringify({ isImg: true, previewUrl: 'https://exemplo.com/x.png' })]));
  check(G15, 'imagem embutida em base64 continua aceita',
    (await linhas(comumX, `INSERT INTO public.paciente_documentos (paciente_id, nome, meta) VALUES ($1, 'x.png', $2::jsonb)`,
      [pacX, JSON.stringify({ isImg: true, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })])) === 1);

  // ==================================================================
  // 16. Limites dos planos (o que a vitrine promete)
  // ==================================================================
  const G16 = 'Limites dos planos';
  const tentarLimite = async (sql, params) => {
    await db.query('SAVEPOINT limite');
    try {
      await db.query(sql, params);
      await db.query('RELEASE SAVEPOINT limite');
      return null;
    } catch (err) {
      await db.query('ROLLBACK TO SAVEPOINT limite');
      return err.message;
    }
  };
  const novaRede = async (plano) => {
    const rede = await um(`INSERT INTO public.redes (nome, plano) VALUES ($1, $2) RETURNING id`, [`RLS Plano ${plano} ${marca}`, plano]);
    const clinica = Number((await um(`INSERT INTO public.clinicas (nome, rede_id, is_matriz) VALUES ($1, $2, true) RETURNING id`, [`RLS Unidade ${plano} ${marca}`, rede.id])).id);
    return { rede: rede.id, clinica };
  };
  const vincular = (pessoa, clinica) => tentarLimite(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [pessoa.prof, clinica]);
  const pessoas = [];
  for (let i = 0; i < 5; i += 1) pessoas.push(await criarPessoa(`plano-${i}`, i === 0 ? 'admin' : 'comum'));

  const basico = await novaRede('basico');
  check(G16, 'Básico: a primeira pessoa entra', (await vincular(pessoas[1], basico.clinica)) === null);
  const segunda = await vincular(pessoas[2], basico.clinica);
  check(G16, 'Básico: a segunda pessoa é recusada com a frase do plano', /plano Básico permite 1 profissional/.test(segunda || ''), segunda || 'entrou');
  check(G16, 'o dono da plataforma não ocupa vaga', (await vincular(dono, basico.clinica)) === null);
  const segundaUnidade = await tentarLimite(`INSERT INTO public.clinicas (nome, rede_id) VALUES ('RLS segunda unidade', $1)`, [basico.rede]);
  check(G16, 'Básico: a segunda unidade é recusada', /plano Básico permite 1 unidade/.test(segundaUnidade || ''), segundaUnidade || 'criou');
  const conviteCheio = await tentarLimite(
    `INSERT INTO public.convites_equipe (rede_id, clinica_ids, convidado_email, status) VALUES ($1, ARRAY[$2]::bigint[], $3, 'pendente')`,
    [basico.rede, basico.clinica, pessoas[2].email]);
  check(G16, 'Básico com a equipe completa: convite novo é recusado na hora', /plano Básico permite 1 profissional/.test(conviteCheio || ''), conviteCheio || 'convidou');
  await db.query(`DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [pessoas[1].prof, basico.clinica]);
  check(G16, 'tirar alguém da equipe libera a vaga', (await vincular(pessoas[2], basico.clinica)) === null);

  const profissional = await novaRede('profissional');
  const tres = [];
  for (let i = 0; i < 3; i += 1) tres.push(await vincular(pessoas[i], profissional.clinica));
  const quarta = await vincular(pessoas[3], profissional.clinica);
  check(G16, 'Profissional: três pessoas entram e a quarta é recusada',
    tres.every((r) => r === null) && /plano Profissional permite até 3 profissionais/.test(quarta || ''), JSON.stringify([tres, quarta]));
  const uso = (await um(`SELECT public.plano_uso_rede($1) AS u`, [profissional.rede])).u;
  check(G16, 'uso do plano: 3 de 3 profissionais, 1 de 1 unidade',
    uso?.profissionais === 3 && uso?.limite_profissionais === 3 && uso?.unidades === 1 && uso?.limite_unidades === 1, JSON.stringify(uso));

  const clinicaPlano = await novaRede('clinica');
  const semLimite = [];
  for (let i = 0; i < 5; i += 1) semLimite.push(await vincular(pessoas[i], clinicaPlano.clinica));
  const outraUnidade = await tentarLimite(`INSERT INTO public.clinicas (nome, rede_id) VALUES ('RLS filial do plano Clínica', $1)`, [clinicaPlano.rede]);
  check(G16, 'Clínica: cinco pessoas e uma segunda unidade entram', semLimite.every((r) => r === null) && outraUnidade === null, JSON.stringify([semLimite, outraUnidade]));

  const combinado = await novaRede('essencial');
  const semPlano = [];
  for (let i = 0; i < 4; i += 1) semPlano.push(await vincular(pessoas[i], combinado.clinica));
  check(G16, 'plano combinado à mão (essencial): sem limite', semPlano.every((r) => r === null), JSON.stringify(semPlano));

  const usoAdmin = await como(pessoas[0], () => um(`SELECT public.assinatura_uso_do_plano($1) AS u`, [profissional.clinica]));
  const usoComum = await como(pessoas[2], () => um(`SELECT public.assinatura_uso_do_plano($1) AS u`, [profissional.clinica]));
  check(G16, 'administrador da matriz vê o uso do plano; membro comum não',
    usoAdmin?.u?.profissionais === 3 && usoComum && usoComum.u === null, JSON.stringify([usoAdmin, usoComum]));
  check(G16, 'cliente não executa plano_uso_rede direto', Boolean((await como(adminX, () => db.query(`SELECT public.plano_uso_rede($1)`, [redeX.id]))).erro));


  // ==================================================================
  // 17. Orçamentos e funil comercial (20261129_orcamentos)
  // ==================================================================
  const G17 = 'Orçamentos';
  const orcX = (await um(`INSERT INTO public.orcamentos (clinica_id, paciente_id, profissional_id, status, valor_total) VALUES ($1, $2, $3, 'enviado', 500) RETURNING id`, [clinX, pacX, adminX.prof])).id;
  const orcY = (await um(`INSERT INTO public.orcamentos (clinica_id, paciente_id, profissional_id, status, valor_total) VALUES ($1, $2, $3, 'enviado', 700) RETURNING id`, [clinY, pacY, adminY.prof])).id;
  await db.query(`INSERT INTO public.orcamento_itens (clinica_id, orcamento_id, procedimento, valor_unitario, valor_total) VALUES ($1, $2, 'RLS item Y', 700, 700)`, [clinY, orcY]);
  const pacX2 = (await um(`INSERT INTO public.pacientes (nome, telefone, clinica_id) VALUES ('RLS Paciente X2', '11999990002', $1) RETURNING id`, [clinX])).id;

  check(G17, 'membro comum cria orçamento para paciente da própria clínica',
    (await linhas(comumX, `INSERT INTO public.orcamentos (clinica_id, paciente_id) VALUES ($1, $2)`, [clinX, pacX])) === 1);
  // adminX é convidado aceito da clínica Y desde os testes de convite (G7): quem testa o isolamento é comumX.
  check(G17, 'ninguém lê orçamento de outra clínica',
    (await como(comumX, () => rows(`SELECT id FROM public.orcamentos WHERE id = $1`, [orcY]))).length === 0);
  check(G17, 'ninguém lê itens de orçamento de outra clínica',
    (await como(comumX, () => rows(`SELECT id FROM public.orcamento_itens WHERE orcamento_id = $1`, [orcY]))).length === 0);
  check(G17, 'ninguém cria orçamento em clínica alheia',
    await barrado(comumX, `INSERT INTO public.orcamentos (clinica_id, paciente_id) VALUES ($1, $2)`, [clinY, pacY]));
  check(G17, 'orçamento não aceita paciente de outra clínica',
    await barrado(adminX, `INSERT INTO public.orcamentos (clinica_id, paciente_id) VALUES ($1, $2)`, [clinX, pacY]));
  check(G17, 'orçamento não aceita profissional nem comercial de outra clínica',
    await barrado(adminX, `INSERT INTO public.orcamentos (clinica_id, paciente_id, profissional_id) VALUES ($1, $2, $3)`, [clinX, pacX, adminY.prof])
    && await barrado(adminX, `INSERT INTO public.orcamentos (clinica_id, paciente_id, comercial_id) VALUES ($1, $2, $3)`, [clinX, pacX, adminY.prof]));
  check(G17, 'item não aponta para orçamento de outra clínica',
    await barrado(adminX, `INSERT INTO public.orcamento_itens (clinica_id, orcamento_id, procedimento) VALUES ($1, $2, 'x')`, [clinX, orcY]));
  check(G17, 'contato fica no paciente do próprio orçamento',
    await barrado(adminX, `INSERT INTO public.orcamento_contatos (clinica_id, paciente_id, orcamento_id, resumo) VALUES ($1, $2, $3, 'x')`, [clinX, pacX2, orcX]));
  check(G17, 'quem é de outra clínica não registra contato aqui',
    await barrado(adminY, `INSERT INTO public.orcamento_contatos (clinica_id, paciente_id, resumo) VALUES ($1, $2, 'x')`, [clinX, pacX]));
  check(G17, 'tratamento não aponta para orçamento de outro paciente',
    await barrado(adminX, `INSERT INTO public.paciente_tratamentos (paciente_id, clinica_id, procedimento, orcamento_id) VALUES ($1, $2, 'x', $3)`, [pacX2, clinX, orcX]));
  check(G17, 'débito não aponta para orçamento de outro paciente',
    await barrado(adminX, `INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status, orcamento_id) VALUES ($1, $2, 'x', 1, 'pendente', $3)`, [pacX2, clinX, orcX]));
  check(G17, 'o desktop reenvia o orçamento inteiro sem mudar nada',
    (await linhas(adminX, `UPDATE public.orcamentos SET paciente_id = paciente_id, profissional_id = profissional_id, status = status WHERE id = $1`, [orcX])) === 1);
  check(G17, 'outra clínica não muda o status do orçamento',
    await barrado(adminY, `UPDATE public.orcamentos SET status = 'aprovado' WHERE id = $1`, [orcX]));
  await db.query('SAVEPOINT modulo');
  let moduloInvalido = false;
  try {
    await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'modulo_inventado', true)`, [comumX.prof, clinX]);
  } catch {
    moduloInvalido = true;
  }
  await db.query('ROLLBACK TO SAVEPOINT modulo');
  await db.query('SAVEPOINT modulo');
  let modulosNovos = false;
  try {
    const r = await db.query(
      `INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'orcamentos', true), ($1, $2, 'conversas', true)
       ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = true`, [comumX.prof, clinX]);
    modulosNovos = r.rowCount === 2;
  } catch {
    modulosNovos = false;
  }
  await db.query('ROLLBACK TO SAVEPOINT modulo');
  check(G17, 'permissão aceita os módulos orcamentos e conversas e recusa nome inventado', moduloInvalido && modulosNovos);

  // ==================================================================
  // 18. Meta de vendas (20261130_metas_vendas)
  // ==================================================================
  const G18 = 'Meta de vendas';
  const metaY = (await um(`INSERT INTO public.metas_vendas (clinica_id, mes, valor) VALUES ($1, date_trunc('month', current_date)::date, 9000) RETURNING id`, [clinY])).id;
  check(G18, 'administrador define a meta da própria clínica',
    (await linhas(adminX, `INSERT INTO public.metas_vendas (clinica_id, mes, valor) VALUES ($1, date_trunc('month', current_date)::date, 5000)`, [clinX])) === 1);
  check(G18, 'membro comum não define meta',
    await barrado(comumX, `INSERT INTO public.metas_vendas (clinica_id, mes, valor) VALUES ($1, date_trunc('month', current_date)::date, 5000)`, [clinX]));
  check(G18, 'membro comum lê a meta da clínica',
    !(await como(comumX, () => rows(`SELECT id FROM public.metas_vendas WHERE clinica_id = $1`, [clinX]))).erro);
  check(G18, 'ninguém lê a meta de outra clínica',
    (await como(comumX, () => rows(`SELECT id FROM public.metas_vendas WHERE id = $1`, [metaY]))).length === 0);
  check(G18, 'meta não aceita profissional de outra clínica',
    await barrado(adminX, `INSERT INTO public.metas_vendas (clinica_id, mes, profissional_id, valor) VALUES ($1, date_trunc('month', current_date)::date, $2, 100)`, [clinX, adminY.prof]));
  check(G18, 'meta só no primeiro dia do mês e uma total por mês',
    await barrado(adminX, `INSERT INTO public.metas_vendas (clinica_id, mes, valor) VALUES ($1, date_trunc('month', current_date)::date + 3, 100)`, [clinX])
    && await barrado(adminY, `INSERT INTO public.metas_vendas (clinica_id, mes, valor) VALUES ($1, date_trunc('month', current_date)::date, 100)`, [clinY]));

  // ==================================================================
  // 19. Conversas da equipe e suporte (20261201_conversas)
  // ==================================================================
  const G19 = 'Conversas';
  const geralX = (await um(`SELECT id FROM public.conversa_canais WHERE clinica_id = $1 AND geral`, [clinX]))?.id;
  const geralY = (await um(`SELECT id FROM public.conversa_canais WHERE clinica_id = $1 AND geral`, [clinY]))?.id;
  check(G19, 'toda clínica nasce com o canal Geral', Boolean(geralX && geralY));
  await db.query(`INSERT INTO public.conversa_mensagens (clinica_id, canal_id, autor_id, texto) VALUES ($1, $2, $3, 'RLS recado X')`, [clinX, geralX, adminX.prof]);

  check(G19, 'quem trabalha na clínica lê o canal Geral',
    (await como(comumX, () => rows(`SELECT id FROM public.conversa_mensagens WHERE canal_id = $1`, [geralX]))).length === 1);
  check(G19, 'quem é de outra clínica não lê o chat da equipe',
    (await como(comumY, () => rows(`SELECT id FROM public.conversa_mensagens WHERE canal_id = $1`, [geralX]))).length === 0);
  check(G19, 'dono da plataforma NÃO lê o chat da equipe das clínicas',
    (await como(dono, () => rows(`SELECT id FROM public.conversa_mensagens WHERE clinica_id = $1`, [clinX]))).length === 0
    && (await como(dono, () => rows(`SELECT id FROM public.conversa_canais WHERE clinica_id = $1`, [clinX]))).length === 0);
  check(G19, 'dono da plataforma não escreve no chat da equipe',
    await barrado(dono, `INSERT INTO public.conversa_mensagens (clinica_id, canal_id, texto) VALUES ($1, $2, 'x')`, [clinX, geralX]));
  const autor = await como(comumX, () => rows(
    `INSERT INTO public.conversa_mensagens (clinica_id, canal_id, autor_id, texto) VALUES ($1, $2, $3, 'oi') RETURNING autor_id`, [clinX, geralX, adminX.prof]));
  check(G19, 'o autor da mensagem é sempre quem está logado', !autor.erro && Number(autor[0]?.autor_id) === comumX.prof, JSON.stringify(autor));
  check(G19, 'membro comum não cria canal; administrador cria',
    await barrado(comumX, `INSERT INTO public.conversa_canais (clinica_id, nome) VALUES ($1, 'comercial')`, [clinX])
    && (await linhas(adminX, `INSERT INTO public.conversa_canais (clinica_id, nome) VALUES ($1, 'comercial')`, [clinX])) === 1);
  check(G19, 'dono da plataforma não cria canal em clínica',
    await barrado(dono, `INSERT INTO public.conversa_canais (clinica_id, nome) VALUES ($1, 'ortus')`, [clinX]));
  check(G19, 'ninguém apaga a mensagem de outra pessoa',
    await barrado(comumX, `DELETE FROM public.conversa_mensagens WHERE canal_id = $1 AND autor_id = $2`, [geralX, adminX.prof]));
  const leituraCanal = await como(comumX, () => rows(
    `INSERT INTO public.conversa_leituras (canal_id, profissional_id, clinica_id) VALUES ($1, $2, $3) RETURNING profissional_id`, [geralX, adminX.prof, clinX]));
  check(G19, 'a leitura gravada é sempre de quem está logado', !leituraCanal.erro && Number(leituraCanal[0]?.profissional_id) === comumX.prof, JSON.stringify(leituraCanal));

  const abriu = await como(comumX, () => rows(`SELECT public.suporte_abrir($1) AS id`, [clinX]), { manter: true });
  const suporteX = abriu?.[0]?.id;
  check(G19, 'quem trabalha na clínica abre a conversa com o suporte', Boolean(suporteX), JSON.stringify(abriu));
  check(G19, 'ninguém abre a conversa de suporte de outra clínica',
    Boolean((await como(comumY, () => db.query(`SELECT public.suporte_abrir($1)`, [clinX]))).erro));
  const lado = await como(comumX, () => rows(
    `INSERT INTO public.suporte_mensagens (conversa_id, clinica_id, lado, texto) VALUES ($1, $2, 'ortus', 'socorro') RETURNING lado`, [suporteX, clinY]), { manter: true });
  check(G19, 'a clínica não se passa pela Ortus: o lado é definido pelo banco', !lado.erro && lado[0]?.lado === 'clinica', JSON.stringify(lado));
  check(G19, 'dono da plataforma lê a conversa de suporte',
    (await como(dono, () => rows(`SELECT id FROM public.suporte_mensagens WHERE conversa_id = $1`, [suporteX]))).length === 1);
  check(G19, 'outra clínica não lê a conversa de suporte',
    (await como(comumY, () => rows(`SELECT id FROM public.suporte_mensagens WHERE conversa_id = $1`, [suporteX]))).length === 0);
  const resposta = await como(dono, () => rows(
    `INSERT INTO public.suporte_mensagens (conversa_id, lado, texto) VALUES ($1, 'clinica', 'olá, aqui é a Ortus') RETURNING lado`, [suporteX]));
  check(G19, 'resposta do dono sai como Ortus', !resposta.erro && resposta[0]?.lado === 'ortus', JSON.stringify(resposta));
  const avisosDoSuporte = async () => (await rows(`SELECT user_id FROM public.notificacoes WHERE titulo = 'O suporte do Ortus respondeu' AND user_id = ANY ($1::uuid[])`, [[comumX.sub, adminX.sub]])).map((n) => (n.user_id === comumX.sub ? 'quem escreveu' : 'colega')).join();
  const responderSuporte = async (leu) => {
    // A transação da suíte tem um relógio só: o "leu depois da resposta" é posto à mão.
    await db.query(`UPDATE public.suporte_conversas SET clinica_leu_ate = ultima_da_ortus_em ${leu ? "+ interval '1 minute'" : "- interval '1 minute'"} WHERE id = $1`, [suporteX]);
    await como(dono, () => db.query(`INSERT INTO public.suporte_mensagens (conversa_id, lado, texto) VALUES ($1, 'ortus', 'resposta')`, [suporteX]), { manter: true });
    return avisosDoSuporte();
  };
  await db.query('SAVEPOINT avisos');
  const sequencia = [await responderSuporte(false), await responderSuporte(false), await responderSuporte(true)];
  await db.query('ROLLBACK TO SAVEPOINT avisos');
  check(G19, 'a resposta do suporte avisa só quem escreveu, e só repete depois de lida', JSON.stringify(sequencia) === JSON.stringify(['quem escreveu', 'quem escreveu', 'quem escreveu,quem escreveu']), JSON.stringify(sequencia));
  check(G19, 'ninguém altera nem apaga mensagem de suporte',
    await barrado(comumX, `UPDATE public.suporte_mensagens SET texto = 'x' WHERE conversa_id = $1`, [suporteX])
    && await barrado(dono, `DELETE FROM public.suporte_mensagens WHERE conversa_id = $1`, [suporteX]));
  check(G19, 'presença e conversa só mudam pelas funções',
    await barrado(dono, `INSERT INTO public.suporte_presenca (user_id) VALUES ($1)`, [dono.sub])
    && await barrado(comumX, `UPDATE public.suporte_conversas SET ortus_leu_ate = now() WHERE id = $1`, [suporteX]));
  check(G19, 'só a Ortus bate presença no painel de suporte',
    Boolean((await como(comumX, () => db.query(`SELECT public.suporte_presenca_bater()`))).erro)
    && !(await como(dono, () => db.query(`SELECT public.suporte_presenca_bater()`))).erro);

  // Rede Y em modo de consulta (rede inativa = suspensa, como no grupo de assinaturas).
  await db.query('SAVEPOINT suspensa');
  await db.query(`UPDATE public.redes SET ativa = false WHERE id = $1`, [redeY.id]);
  const statusY = (await um(`SELECT public.clinica_aceita_escrita($1) AS ok`, [clinY]))?.ok === false ? 'bloqueada' : 'ativa';
  const suporteY = (await como(comumY, () => rows(`SELECT public.suporte_abrir($1) AS id`, [clinY]), { manter: true }))?.[0]?.id;
  const escreveSuporte = await linhas(comumY, `INSERT INTO public.suporte_mensagens (conversa_id, lado, texto) VALUES ($1, 'clinica', 'estamos bloqueados')`, [suporteY]);
  const escreveEquipe = await como(comumY, () => db.query(`INSERT INTO public.conversa_mensagens (clinica_id, canal_id, texto) VALUES ($1, $2, 'x')`, [clinY, geralY]));
  await db.query('ROLLBACK TO SAVEPOINT suspensa');
  check(G19, 'clínica em modo de consulta ainda escreve ao suporte, mas não no chat da equipe',
    statusY === 'bloqueada' && escreveSuporte === 1 && escreveEquipe?.codigo === 'PT402',
    JSON.stringify({ statusY, escreveSuporte, equipe: escreveEquipe?.codigo || escreveEquipe?.rowCount }));

  // ==================================================================
  // 20. Chamada na TV (20261202_chamadas)
  // ==================================================================
  const G20 = 'Chamada na TV';
  const hashTv = 'a'.repeat(64);
  check(G20, 'só o administrador cria e vê os links da TV',
    await barrado(comumX, `INSERT INTO public.chamadas_tv (clinica_id, nome, token_hash) VALUES ($1, 'tv', $2)`, [clinX, hashTv])
    && (await linhas(adminX, `INSERT INTO public.chamadas_tv (clinica_id, nome, token_hash) VALUES ($1, 'tv', $2)`, [clinX, hashTv])) === 1);
  const tvX = (await um(`INSERT INTO public.chamadas_tv (clinica_id, nome, token_hash) VALUES ($1, 'tv x', $2) RETURNING id`, [clinX, 'b'.repeat(64)])).id;
  check(G20, 'membro comum não lê os links da TV',
    (await como(comumX, () => rows(`SELECT id FROM public.chamadas_tv WHERE id = $1`, [tvX]))).length === 0);
  const curto = await como(comumX, () => rows(
    `INSERT INTO public.chamadas (clinica_id, paciente_id, nome_exibicao, local) VALUES ($1, $2, 'NOME FORJADO', 'Sala 1') RETURNING nome_exibicao`, [clinX, pacX]));
  check(G20, 'quem trabalha na clínica chama, e o nome curto é o do banco', !curto.erro && curto[0]?.nome_exibicao === 'Rls X.', JSON.stringify(curto));
  check(G20, 'outra clínica não chama na TV daqui',
    await barrado(comumY, `INSERT INTO public.chamadas (clinica_id, senha, local) VALUES ($1, 5, 'x')`, [clinX]));
  check(G20, 'não chama paciente de outra clínica',
    await barrado(comumX, `INSERT INTO public.chamadas (clinica_id, paciente_id) VALUES ($1, $2)`, [clinX, pacY]));
  check(G20, 'ninguém altera nem apaga chamada',
    await barrado(adminX, `UPDATE public.chamadas SET local = 'x' WHERE clinica_id = $1`, [clinX])
    && await barrado(adminX, `DELETE FROM public.chamadas WHERE clinica_id = $1`, [clinX]));
  check(G20, 'outra clínica não gera senha aqui',
    Boolean((await como(comumY, () => db.query(`SELECT public.chamada_proxima_senha($1)`, [clinX]))).erro));
  await db.query(`UPDATE public.chamadas_tv SET ativo = false WHERE id = $1`, [tvX]);
  const volta = await como(adminX, () => rows(`UPDATE public.chamadas_tv SET ativo = true WHERE id = $1 RETURNING ativo, revogado_em`, [tvX]));
  check(G20, 'link revogado não volta a valer', !volta.erro && volta[0]?.ativo === false && volta[0]?.revogado_em, JSON.stringify(volta));


  // ==================================================================
  // 21. Google Agenda (20261203_google_agenda)
  // ==================================================================
  const G21 = 'Google Agenda';
  // comumX liga o Google (só trabalha na clínica X); adminX não liga.
  await db.query(`INSERT INTO public.plataforma_integracoes (chave, ativo, config, segredo_cifrado) VALUES ('rls_teste', true, '{}'::jsonb, 'v1:segredo') ON CONFLICT (chave) DO NOTHING`);
  await db.query(`INSERT INTO public.google_conexoes (profissional_id, refresh_token_cifrado, email_google) VALUES ($1, 'v1:token-cifrado', 'comum-x@google.test')`, [comumX.prof]);
  check(G21, 'ninguém lê as credenciais da plataforma pela API, nem o dono',
    Boolean((await como(dono, () => rows(`SELECT segredo_cifrado FROM public.plataforma_integracoes`))).erro)
    && Boolean((await como(adminX, () => rows(`SELECT chave FROM public.plataforma_integracoes`))).erro));
  check(G21, 'nem o próprio profissional lê o token guardado da conexão',
    Boolean((await como(comumX, () => rows(`SELECT refresh_token_cifrado FROM public.google_conexoes`))).erro));
  check(G21, 'conexão, estado do OAuth e fila não se escrevem pela API',
    await barrado(comumX, `INSERT INTO public.google_conexoes (profissional_id, refresh_token_cifrado) VALUES ($1, 'x')`, [adminX.prof])
    && await barrado(comumX, `UPDATE public.google_conexoes SET ativo = false WHERE profissional_id = $1`, [comumX.prof])
    && await barrado(comumX, `INSERT INTO public.google_oauth_estados (estado_hash, profissional_id, usuario_id) VALUES ($1, $2, $3)`, ['c'.repeat(64), comumX.prof, comumX.sub])
    && await barrado(adminX, `INSERT INTO public.google_fila (agendamento_id, clinica_id) VALUES ($1, $2)`, [agX, clinX])
    && await barrado(dono, `DELETE FROM public.google_fila`));
  const minha = await como(comumX, () => rows(`SELECT * FROM public.google_minha_conexao()`));
  check(G21, 'o profissional vê a própria conexão, sem o token',
    !minha.erro && minha.length === 1 && minha[0].email_google === 'comum-x@google.test' && !('refresh_token_cifrado' in minha[0]), JSON.stringify(minha));
  const alheia = await como(adminX, () => rows(`SELECT * FROM public.google_minha_conexao()`));
  check(G21, 'quem não ligou não vê a conexão de outro', !alheia.erro && alheia.length === 0, JSON.stringify(alheia));
  check(G21, 'visitante sem login não chega a nada do Google',
    Boolean((await (async () => {
      await db.query('SAVEPOINT anon');
      try { await db.query('SET LOCAL ROLE anon'); await db.query('SELECT 1 FROM public.google_eventos LIMIT 1'); return {}; }
      catch (e) { return { erro: e.message }; }
      finally { await db.query('ROLLBACK TO SAVEPOINT anon'); await limparClaims(); }
    })()).erro));

  // Gatilho: só a consulta do profissional conectado, e só o que importa ao Google, entra na fila.
  const naFila = async (id) => Number((await um(`SELECT count(*)::int AS n FROM public.google_fila WHERE agendamento_id = $1`, [id])).n);
  const agG = Number((await um(
    `INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora, procedimento, status)
     VALUES ($1, $2, $3, now() + interval '3 days', 'RLS Google', 'agendado') RETURNING id`, [pacX, clinX, comumX.prof])).id);
  const aoCriar = await naFila(agG);
  await db.query(`UPDATE public.agendamentos SET observacoes = 'só uma nota' WHERE id = $1`, [agG]);
  const soNota = await naFila(agG);
  await db.query(`UPDATE public.agendamentos SET data_hora = data_hora + interval '1 hour' WHERE id = $1`, [agG]);
  const novaHora = await naFila(agG);
  await db.query(`UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [agG]);
  const aoCancelar = await naFila(agG);
  check(G21, 'a fila recebe a consulta nova, a mudança de horário e o cancelamento, e ignora a nota',
    aoCriar === 1 && soNota === 1 && novaHora === 2 && aoCancelar === 3, JSON.stringify({ aoCriar, soNota, novaHora, aoCancelar }));
  const agSem = Number((await um(
    `INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora, procedimento, status)
     VALUES ($1, $2, $3, now() + interval '3 days', 'RLS sem Google', 'agendado') RETURNING id`, [pacX, clinX, adminX.prof])).id);
  await db.query(`UPDATE public.agendamentos SET data_hora = data_hora + interval '1 hour' WHERE id = $1`, [agSem]);
  check(G21, 'consulta de quem não ligou o Google não entra na fila', (await naFila(agSem)) === 0);

  // Estado do envio e horários ocupados.
  await db.query(`INSERT INTO public.google_eventos (agendamento_id, profissional_id, clinica_id, estado, ultimo_erro) VALUES ($1, $2, $3, 'falha', 'Google fora do ar')`, [agG, comumX.prof, clinX]);
  const veFalha = await como(adminX, () => rows(`SELECT estado FROM public.google_eventos WHERE agendamento_id = $1`, [agG]));
  const outraVe = await como(comumY, () => rows(`SELECT estado FROM public.google_eventos WHERE agendamento_id = $1`, [agG]));
  check(G21, 'a clínica vê que a consulta não foi ao Google; outra clínica não',
    !veFalha.erro && veFalha[0]?.estado === 'falha' && !outraVe.erro && outraVe.length === 0, JSON.stringify({ veFalha, outraVe }));
  check(G21, 'ninguém muda o estado do envio pela API',
    await barrado(adminX, `UPDATE public.google_eventos SET estado = 'enviado' WHERE agendamento_id = $1`, [agG])
    && await barrado(adminX, `DELETE FROM public.google_eventos WHERE agendamento_id = $1`, [agG]));
  check(G21, '"tentar de novo" só na clínica da consulta e só para o que falhou',
    Boolean((await como(comumY, () => rows(`SELECT public.google_tentar_de_novo($1) AS r`, [agG]))).erro)
    && (await como(adminX, () => rows(`SELECT public.google_tentar_de_novo($1) AS r`, [agG])))[0]?.r === true
    && (await como(adminX, () => rows(`SELECT public.google_tentar_de_novo($1) AS r`, [agSem])))[0]?.r === false);
  await db.query(
    `INSERT INTO public.google_bloqueios (profissional_id, google_event_id, inicio, fim) VALUES ($1, 'externo-rls', now() + interval '4 days', now() + interval '4 days 1 hour')`, [comumX.prof]);
  const bloqX = await como(adminX, () => rows(`SELECT inicio FROM public.google_bloqueios WHERE profissional_id = $1`, [comumX.prof]));
  const bloqY = await como(comumY, () => rows(`SELECT inicio FROM public.google_bloqueios WHERE profissional_id = $1`, [comumX.prof]));
  check(G21, 'o horário ocupado no Google aparece na clínica do profissional; em outra, não',
    !bloqX.erro && bloqX.length === 1 && !bloqY.erro && bloqY.length === 0, JSON.stringify({ bloqX, bloqY }));
  check(G21, 'ninguém cria horário ocupado pela API',
    await barrado(comumX, `INSERT INTO public.google_bloqueios (profissional_id, google_event_id, inicio, fim) VALUES ($1, 'forjado', now(), now() + interval '1 hour')`, [adminX.prof]));
  // ==================================================================
  // 22. Módulo no banco (migration 20261223_acesso)
  // ==================================================================
  const G22 = 'Módulo no banco';
  // Uma pessoa por módulo e uma sem nenhum. Cada operação é tentada por todas, desfeita, e o conjunto
  // de quem conseguiu tem de ser exatamente o da tabela abaixo (a mesma da migration).
  const MODULOS = ['agenda', 'configuracoes', 'controle_protese', 'conversas', 'ficha_paciente', 'financeiro', 'inteligencia', 'orcamentos'];
  const TODOS = ['nenhum', ...MODULOS];
  const porModulo = {};
  // Os grupos de assinatura deixaram a rede X num plano com limite de pessoas.
  await db.query(`UPDATE public.redes SET plano = 'essencial' WHERE id = ANY ($1::uuid[])`, [[redeX.id, redeY.id, redeW.id]]);
  for (const m of TODOS) {
    porModulo[m] = await criarPessoa(`so-${m}`, 'comum');
    await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [porModulo[m].prof, clinX]);
    if (m !== 'nenhum') await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, $3, true)`, [porModulo[m].prof, clinX, m]);
  }
  const novo = async (sql, params = []) => (await um(`${sql} RETURNING id`, params)).id;
  const d = {
    evo: await novo(`INSERT INTO public.paciente_evolucoes (paciente_id, texto) VALUES ($1, 'RLS')`, [pacX]),
    ana: await novo(`INSERT INTO public.paciente_anamneses (paciente_id) VALUES ($1)`, [pacX]),
    doc: await novo(`INSERT INTO public.paciente_documentos (paciente_id, nome) VALUES ($1, 'RLS')`, [pacX]),
    trat: await novo(`INSERT INTO public.paciente_tratamentos (paciente_id, clinica_id, procedimento) VALUES ($1, $2, 'RLS')`, [pacX, clinX]),
    deb: await novo(`INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor) VALUES ($1, $2, 'RLS', 10)`, [pacX, clinX]),
    desp: await novo(`INSERT INTO public.despesas (clinica_id, descricao, valor, data, tipo, status) VALUES ($1, 'RLS', 10, current_date, 'saida', 'pago')`, [clinX]),
    orc: await novo(`INSERT INTO public.orcamentos (clinica_id, paciente_id) VALUES ($1, $2)`, [clinX, pacX]),
    regra: await novo(`INSERT INTO public.comissoes_regras (profissional_id, clinica_id, gatilho, tipo, valor) VALUES ($1, $2, 'debito_recebido', 'percentual', 10)`, [adminX.prof, clinX]),
    com: await novo(`INSERT INTO public.comissoes_lancamentos (profissional_id, clinica_id, valor_base, valor_comissao, status) VALUES ($1, $2, 1, 1, 'pendente')`, [adminX.prof, clinX]),
    esp: await novo(`INSERT INTO public.especialidades (clinica_id, nome) VALUES ($1, 'RLS')`, [clinX]),
    plano: await novo(`INSERT INTO public.planos (clinica_id, nome, tipo) VALUES ($1, 'RLS', 'convenio')`, [clinX]),
    base: await novo(`INSERT INTO public.tratamentos_base (clinica_id, nome) VALUES ($1, 'RLS')`, [clinX]),
    base2: await novo(`INSERT INTO public.tratamentos_base (clinica_id, nome) VALUES ($1, 'RLS 2')`, [clinX]),
    col: await novo(`INSERT INTO public.kanban_colunas (clinica_id, titulo, ordem) VALUES ($1::text, 'RLS', 0)`, [clinX]),
    tarefa: await novo(`INSERT INTO public.tarefas (clinica_id, titulo) VALUES ($1, 'RLS')`, [clinX]),
    agendada: await novo(`INSERT INTO public.whatsapp_agendadas (clinica_id, telefone, texto, enviar_em) VALUES ($1, '5511999990000', 'RLS', now())`, [clinX]),
    msg: await novo(`INSERT INTO public.whatsapp_mensagens (clinica_id, chat_id, texto) VALUES ($1, 'rls', 'RLS')`, [clinX]),
    envio: await novo(`INSERT INTO public.whatsapp_envios (clinica_id, chave, tipo, status) VALUES ($1, 'rls:modulo', 'lembrete', 'enviada')`, [clinX]),
    hora: await novo(`INSERT INTO public.profissionais_horarios (profissional_id, clinica_id) VALUES ($1, $2)`, [adminX.prof, clinX]),
    agLembrete: await novo(`INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, now() + interval '9 days', 'RLS', 'agendado')`, [pacX, clinX]),
  };
  d.item = await novo(`INSERT INTO public.orcamento_itens (clinica_id, orcamento_id, procedimento) VALUES ($1, $2, 'RLS')`, [clinX, d.orc]);
  d.contato = await novo(`INSERT INTO public.orcamento_contatos (clinica_id, paciente_id, orcamento_id) VALUES ($1, $2, $3)`, [clinX, pacX, d.orc]);
  d.preco = await novo(`INSERT INTO public.planos_tratamentos (clinica_id, plano_id, tratamento_id) VALUES ($1, $2, $3)`, [clinX, d.plano, d.base]);
  d.cartao = await novo(`INSERT INTO public.kanban_cartoes (clinica_id, coluna_id, paciente_id, paciente_nome) VALUES ($1::text, $2, $3, 'RLS')`, [clinX, d.col, pacX]);
  d.lembrete = await novo(`INSERT INTO public.lembretes_agenda (agendamento_id, clinica_id, canal) VALUES ($1, $2, 'whatsapp')`, [d.agLembrete, clinX]);

  // [tabela, ler, incluir, alterar, apagar, linha do teste, INSERT, coluna alterada]
  const FICHA = ['ficha_paciente'];
  const CATALOGO = ['configuracoes'];
  const TABELA_DE_MODULOS = [
    ['pacientes', TODOS, ['agenda', 'controle_protese', 'ficha_paciente', 'orcamentos'], ['agenda', 'ficha_paciente'], [], `'${pacX}'`, `(nome, clinica_id) VALUES ('RLS', ${clinX})`, `telefone = '1'`],
    ['agendamentos', TODOS, ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente', 'financeiro', 'inteligencia'], ['agenda'], d.agLembrete, `(paciente_id, clinica_id, data_hora) VALUES ('${pacX}', ${clinX}, now())`, `status = 'concluido'`],
    ['paciente_evolucoes', FICHA, FICHA, null, null, `'${d.evo}'`, `(paciente_id, texto) VALUES ('${pacX}', 'x')`, null],
    ['paciente_anamneses', FICHA, FICHA, FICHA, null, `'${d.ana}'`, `(paciente_id) VALUES ('${pacX}')`, `modelo_nome = 'x'`],
    ['paciente_documentos', FICHA, FICHA, FICHA, null, `'${d.doc}'`, `(paciente_id, nome) VALUES ('${pacX}', 'x')`, `nome = 'x'`],
    ['paciente_tratamentos', ['agenda', 'ficha_paciente', 'financeiro', 'inteligencia', 'orcamentos'], ['ficha_paciente', 'orcamentos'], ['ficha_paciente', 'orcamentos'], FICHA, `'${d.trat}'`, `(paciente_id, clinica_id, procedimento) VALUES ('${pacX}', ${clinX}, 'x')`, `dente = '11'`],
    ['paciente_debitos', ['agenda', 'ficha_paciente', 'financeiro', 'inteligencia', 'orcamentos'], ['ficha_paciente', 'financeiro', 'orcamentos'], ['ficha_paciente', 'financeiro', 'orcamentos'], [], d.deb, `(paciente_id, clinica_id, descricao, valor) VALUES ('${pacX}', ${clinX}, 'x', 1)`, `status = 'pago'`],
    ['despesas', ['financeiro', 'inteligencia'], ['financeiro'], ['financeiro'], ['financeiro'], d.desp, `(clinica_id, descricao, valor, data) VALUES (${clinX}, 'x', 1, current_date)`, `valor = 2`],
    ['orcamentos', ['agenda', 'ficha_paciente', 'financeiro', 'inteligencia', 'orcamentos'], ['ficha_paciente', 'orcamentos'], ['ficha_paciente', 'orcamentos'], ['orcamentos'], `'${d.orc}'`, `(clinica_id, paciente_id) VALUES (${clinX}, '${pacX}')`, `observacoes = 'x'`],
    ['orcamento_itens', ['ficha_paciente', 'financeiro', 'inteligencia', 'orcamentos'], ['ficha_paciente', 'orcamentos'], ['ficha_paciente', 'orcamentos'], ['ficha_paciente', 'orcamentos'], `'${d.item}'`, `(clinica_id, orcamento_id, procedimento) VALUES (${clinX}, '${d.orc}', 'x')`, `ordem = 2`],
    ['orcamento_contatos', ['ficha_paciente', 'financeiro', 'inteligencia', 'orcamentos'], ['ficha_paciente', 'orcamentos'], ['ficha_paciente', 'orcamentos'], ['orcamentos'], `'${d.contato}'`, `(clinica_id, paciente_id, orcamento_id) VALUES (${clinX}, '${pacX}', '${d.orc}')`, `resumo = 'x'`],
    ['comissoes_regras', ['financeiro', 'inteligencia'], [], [], [], `'${d.regra}'`, `(profissional_id, clinica_id, gatilho, tipo, valor) VALUES (${adminX.prof}, ${clinX}, 'debito_recebido', 'percentual', 1)`, `valor = 2`],
    ['comissoes_lancamentos', ['financeiro', 'inteligencia'], [], [], [], `'${d.com}'`, `(profissional_id, clinica_id, valor_base, valor_comissao, status) VALUES (${adminX.prof}, ${clinX}, 1, 1, 'pago')`, `status = 'pago'`],
    ['especialidades', TODOS, CATALOGO, CATALOGO, CATALOGO, `'${d.esp}'`, `(clinica_id, nome) VALUES (${clinX}, 'x')`, `nome = 'x'`],
    ['tratamentos_base', TODOS, CATALOGO, CATALOGO, CATALOGO, d.base2, `(clinica_id, nome) VALUES (${clinX}, 'x')`, `nome = 'x'`],
    ['planos', TODOS, CATALOGO, CATALOGO, CATALOGO, `'${d.plano}'`, `(clinica_id, nome, tipo) VALUES (${clinX}, 'x', 'convenio')`, `nome = 'x'`],
    ['planos_tratamentos', TODOS, CATALOGO, CATALOGO, CATALOGO, `'${d.preco}'`, `(clinica_id, plano_id, tratamento_id) VALUES (${clinX}, '${d.plano}', ${d.base2})`, `clinica_id = clinica_id`],
    ['profissionais_horarios', TODOS, CATALOGO, CATALOGO, CATALOGO, d.hora, `(profissional_id, clinica_id) VALUES (${comumX.prof}, ${clinX})`, `intervalo_minutos = 40`],
    ['kanban_colunas', TODOS, ['controle_protese'], ['controle_protese'], ['controle_protese'], d.col, `(clinica_id, titulo) VALUES ('${clinX}', 'x')`, `titulo = 'x'`],
    ['kanban_cartoes', TODOS, ['controle_protese', 'ficha_paciente'], ['controle_protese'], ['controle_protese'], d.cartao, `(clinica_id, paciente_id, paciente_nome) VALUES ('${clinX}', '${pacX}', 'x')`, `status = 'espera'`],
    ['tarefas', TODOS, TODOS, TODOS, ['agenda'], `'${d.tarefa}'`, `(clinica_id, titulo) VALUES (${clinX}, 'x')`, `status = 'concluido'`],
    ['whatsapp_agendadas', ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], FICHA, d.agendada, `(clinica_id, telefone, texto, enviar_em) VALUES (${clinX}, '5511', 'x', now())`, `status = 'cancelada'`],
    ['whatsapp_mensagens', ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], FICHA, `'${d.msg}'`, `(clinica_id, chat_id) VALUES (${clinX}, 'x')`, `ack = 2`],
    ['whatsapp_envios', ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], [], d.envio, `(clinica_id, chave, tipo) VALUES (${clinX}, 'rls:outra', 'lembrete')`, `status = 'falha'`],
    ['lembretes_agenda', TODOS, ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], ['agenda', 'ficha_paciente'], d.lembrete, `(agendamento_id, clinica_id, canal) VALUES (${d.agLembrete}, ${clinX}, 'manual')`, `enviado_em = now()`],
  ];
  const casos = [];
  for (const [tabela, ler, incluir, alterar, apagar, id, insert, set] of TABELA_DE_MODULOS) {
    casos.push({ chave: `${tabela}: ler`, esperado: ler, sql: `SELECT 1 FROM public.${tabela} WHERE id = ${id}` });
    casos.push({ chave: `${tabela}: incluir`, esperado: incluir, sql: `INSERT INTO public.${tabela} ${insert} RETURNING id` });
    if (alterar) casos.push({ chave: `${tabela}: alterar`, esperado: alterar, sql: `UPDATE public.${tabela} SET ${set} WHERE id = ${id} RETURNING id` });
    if (apagar) casos.push({ chave: `${tabela}: apagar`, esperado: apagar, sql: `DELETE FROM public.${tabela} WHERE id = ${id}` });
  }
  // Uma ida ao banco por pessoa: o bloco tenta tudo, desfaz cada tentativa e devolve o que passou.
  const TENTAR_TUDO = `DO $tudo$
    DECLARE c RECORD; n INTEGER; r JSONB := '{}'::jsonb;
    BEGIN
      FOR c IN SELECT * FROM jsonb_to_recordset(current_setting('rls.casos')::jsonb) AS x(chave text, sql text) LOOP
        BEGIN
          EXECUTE c.sql;
          GET DIAGNOSTICS n = ROW_COUNT;
          RAISE EXCEPTION USING ERRCODE = 'RL001', MESSAGE = n::text;
        EXCEPTION
          WHEN SQLSTATE 'RL001' THEN r := r || jsonb_build_object(c.chave, (SQLERRM::integer > 0)::text);
          WHEN insufficient_privilege THEN r := r || jsonb_build_object(c.chave, 'false');
          WHEN OTHERS THEN r := r || jsonb_build_object(c.chave, SQLSTATE || ' ' || SQLERRM);
        END;
      END LOOP;
      PERFORM set_config('rls.resultado', r::text, true);
    END $tudo$`;
  await db.query(`SELECT set_config('rls.casos', $1, true)`, [JSON.stringify(casos.map(({ chave, sql }) => ({ chave, sql })))]);
  const tentarTudo = async (pessoa) => como(pessoa, async () => {
    await db.query(TENTAR_TUDO);
    return JSON.parse((await um(`SELECT current_setting('rls.resultado') AS r`)).r);
  });
  const passou = {};
  for (const m of TODOS) passou[m] = await tentarTudo(porModulo[m]);
  for (const caso of casos) {
    const quem = TODOS.filter((m) => passou[m][caso.chave] === 'true').sort();
    const estranho = TODOS.filter((m) => !['true', 'false'].includes(passou[m][caso.chave])).map((m) => `${m}: ${passou[m][caso.chave]}`);
    const alvo = [...caso.esperado].sort();
    check(G22, `${caso.chave} → ${alvo.length === TODOS.length ? 'toda a equipe' : alvo.join(', ') || 'só administrador'}`,
      JSON.stringify(quem) === JSON.stringify(alvo) && estranho.length === 0, `passou: ${quem.join(', ') || 'ninguém'} ${estranho.join(' | ')}`);
  }
  const doAdmin = await tentarTudo(adminX);
  const semAdmin = casos.filter((c) => doAdmin[c.chave] !== 'true' && c.chave !== 'whatsapp_envios: apagar').map((c) => `${c.chave} (${doAdmin[c.chave]})`);
  check(G22, 'o administrador da clínica passa em todas, menos apagar registro de envio', semAdmin.length === 0, semAdmin.join('; '));
  check(G22, 'cada um vê a própria comissão sem ter o Financeiro',
    (await como(comumX, () => rows(`SELECT 1 FROM public.comissoes_lancamentos WHERE id = $1`, [lancamento.id]))).length === 1);
  check(G22, 'cada um grava o próprio horário, não o do colega',
    (await linhas(porModulo.nenhum, `INSERT INTO public.profissionais_horarios (profissional_id, clinica_id) VALUES ($1, $2)`, [porModulo.nenhum.prof, clinX])) === 1
      && await barrado(porModulo.nenhum, `INSERT INTO public.profissionais_horarios (profissional_id, clinica_id) VALUES ($1, $2)`, [comumX.prof, clinX]));
  await db.query(`UPDATE public.tarefas SET responsavel_id = $2 WHERE id = $1`, [d.tarefa, porModulo.nenhum.prof]);
  check(G22, 'o responsável apaga a própria tarefa sem ter a Agenda', (await linhas(porModulo.nenhum, `DELETE FROM public.tarefas WHERE id = $1`, [d.tarefa])) === 1);
  check(G22, 'quem só tem a Agenda muda o cadastro, mas não a ficha clínica',
    (await linhas(porModulo.agenda, `UPDATE public.pacientes SET telefone = '11911110000' WHERE id = $1`, [pacX])) === 1
      && (await como(porModulo.agenda, () => db.query(`UPDATE public.pacientes SET ficha_medica = '{"x":1}'::jsonb WHERE id = $1`, [pacX])))?.codigo === '42501'
      && (await linhas(porModulo.ficha_paciente, `UPDATE public.pacientes SET ficha_medica = '{"x":1}'::jsonb WHERE id = $1`, [pacX])) === 1);
  const cartaoAntigo = await novo(`INSERT INTO public.kanban_cartoes (coluna_id, paciente_id, paciente_nome) VALUES ($1, $2, 'RLS sem clínica')`, [d.col, pacX]);
  check(G22, 'cartão de prótese antigo, sem clínica, vale pela clínica do paciente',
    (await linhas(porModulo.controle_protese, `DELETE FROM public.kanban_cartoes WHERE id = $1`, [cartaoAntigo])) === 1
      && (await linhas(porModulo.controle_protese, `UPDATE public.kanban_cartoes SET clinica_id = $2::text WHERE id = $1`, [cartaoAntigo, clinX])) === 1
      && await barrado(porModulo.agenda, `DELETE FROM public.kanban_cartoes WHERE id = $1`, [cartaoAntigo])
      && await barrado(comumY, `DELETE FROM public.kanban_cartoes WHERE id = $1`, [cartaoAntigo]));
  check(G22, 'módulo marcado numa clínica não vale em outra',
    await barrado(porModulo.financeiro, `INSERT INTO public.despesas (clinica_id, descricao, valor, data) VALUES ($1, 'x', 1, current_date)`, [clinY]));
  check(G22, 'convidado usa os módulos do convite, mesmo sendo administrador em casa',
    (await linhas(adminX, `INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora) VALUES ($1, $2, now())`, [pacY, clinY])) === 1
      && await barrado(adminX, `INSERT INTO public.despesas (clinica_id, descricao, valor, data) VALUES ($1, 'x', 1, current_date)`, [clinY]));
  // Uma função por linha deixa a tela lenta quando a clínica cresce. Ficam de fora as tabelas de poucas linhas: TV, relatos e a conexão do Google.
  const POUCAS_LINHAS = new Set(['backup_partes', 'chamadas_tv', 'google_conexoes', 'relatos_suporte']);
  const porLinha = (await rows(`
    SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND cmd = 'SELECT'
       AND regexp_replace(qual, '\\(\\s*SELECT (public\\.)?(is_super_admin|meu_profissional_id|clinicas_da_pessoa|clinicas_com_modulo|clinicas_com_vinculo|redes_da_pessoa|equipe_da_pessoa|profissionais_dos_registros)\\(', '', 'g')
           ~ '(user_[a-z_]+|is_super_admin|meu_profissional_id|clinica_rede)\\(' ORDER BY 1`)).filter((l) => !POUCAS_LINHAS.has(l.tablename));
  check(G22, 'a leitura calcula as clínicas uma vez por consulta, não por linha', porLinha.length === 0, porLinha.map((l) => l.tablename).join(', '));
  const daRecepcao = await como(porModulo.agenda, async () => ({
    ve: (await um(`SELECT count(*)::int AS n FROM public.agendamentos WHERE clinica_id = $1`, [clinX])).n,
    marca: (await db.query(`INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora) VALUES ($1, $2, $3, now() + interval '40 days') RETURNING id`, [pacX, clinX, adminX.prof])).rowCount,
    muda: (await db.query(`UPDATE public.agendamentos SET observacoes = 'x' WHERE id = $1`, [agX])).rowCount,
    apaga: (await db.query(`DELETE FROM public.agendamentos WHERE id = $1`, [agX])).rowCount,
  }));
  const naClinicaX = (await um(`SELECT count(*)::int AS n FROM public.agendamentos WHERE clinica_id = $1`, [clinX])).n;
  check(G22, 'quem tem a Agenda vê, marca, muda e apaga a consulta de todos da clínica, sem ser administrador',
    daRecepcao.ve === naClinicaX && naClinicaX > 1 && daRecepcao.marca === 1 && daRecepcao.muda === 1 && daRecepcao.apaga === 1, JSON.stringify({ ...daRecepcao, naClinicaX }));
  await db.query('SAVEPOINT vazia');
  await db.query(`UPDATE public.pacientes SET ficha_medica = NULL WHERE id = $1`, [pacX]);
  const reenviado = await linhas(porModulo.agenda, `INSERT INTO public.pacientes (id, nome, clinica_id, telefone, ficha_medica) VALUES ($1, 'RLS Paciente X', $2, '2', '{}'::jsonb) ON CONFLICT (id) DO UPDATE SET telefone = EXCLUDED.telefone, ficha_medica = EXCLUDED.ficha_medica`, [pacX, clinX]);
  await db.query('ROLLBACK TO SAVEPOINT vazia');
  check(G22, 'cadastro antigo sem ficha é salvo pelo aplicativo de quem só tem a Agenda', reenviado === 1, JSON.stringify(reenviado));
  check(G22, 'user_tem_modulo e user_tem_algum_modulo respondem como as policies',
    (await como(porModulo.financeiro, () => um(`SELECT public.user_tem_modulo($1, 'financeiro') AND NOT public.user_tem_modulo($1, 'agenda') AND public.user_tem_algum_modulo($1, ARRAY['agenda', 'financeiro']) AND NOT public.user_tem_modulo($2, 'financeiro') AS r`, [clinX, clinY])))?.r === true);

  // ==================================================================
  // 23. Conta desligada
  // ==================================================================
  const G23 = 'Conta desligada';
  const saiu = await criarPessoa('saiu', 'comum');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [saiu.prof, clinX]);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, $2, m, true FROM unnest($3::text[]) AS m`, [saiu.prof, clinX, MODULOS]);
  check(G23, 'ligada, trabalha normalmente', (await linhas(saiu, `UPDATE public.pacientes SET telefone = '1' WHERE id = $1`, [pacX])) === 1);
  check(G23, 'colega comum não desliga ninguém', await barrado(comumX, `UPDATE public.profissionais SET ativo = false WHERE id = $1`, [saiu.prof]));
  check(G23, 'nem a própria pessoa se desliga', await barrado(saiu, `UPDATE public.profissionais SET ativo = false WHERE id = $1`, [saiu.prof]));
  check(G23, 'mas ela registra o pedido de exclusão da conta', (await linhas(saiu, `UPDATE public.profissionais SET exclusao_solicitada_em = now() WHERE user_id = auth.uid() RETURNING id`)) === 1);
  check(G23, 'o administrador desliga', (await linhas(adminX, `UPDATE public.profissionais SET ativo = false WHERE id = $1`, [saiu.prof], { manter: true })) === 1);
  const lido = {};
  for (const t of ['pacientes', 'agendamentos', 'paciente_evolucoes', 'despesas', 'orcamentos', 'whatsapp_mensagens', 'conversa_mensagens', 'clinicas', 'profissionais_clinicas', 'configuracoes_clinica', 'google_eventos']) {
    lido[t] = (await como(saiu, () => rows(`SELECT 1 FROM public.${t} LIMIT 1`))).length;
  }
  check(G23, 'desligada não lê nada da clínica', Object.values(lido).every((n) => n === 0), JSON.stringify(lido));
  check(G23, 'desligada não grava', await barrado(saiu, `INSERT INTO public.pacientes (nome, clinica_id) VALUES ('x', $1)`, [clinX]) && await barrado(saiu, `UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [agX]));
  check(G23, 'desligada não se religa nem mexe no próprio perfil',
    await barrado(saiu, `UPDATE public.profissionais SET ativo = true WHERE user_id = auth.uid()`) && await barrado(saiu, `UPDATE public.profissionais SET nome = 'x' WHERE user_id = auth.uid()`));
  check(G23, 'desligada ainda lê a própria linha (a tela explica o motivo)', (await como(saiu, () => um(`SELECT ativo FROM public.profissionais WHERE user_id = auth.uid()`)))?.ativo === false);
  const acessoDesligada = (await como(saiu, () => um(`SELECT public.acesso_do_aplicativo() AS r`)))?.r;
  check(G23, 'o aplicativo fica sabendo que a conta está desligada e não recebe clínica', acessoDesligada?.ativo === false && Object.keys(acessoDesligada?.clinicas || { x: 1 }).length === 0, JSON.stringify(acessoDesligada));
  check(G23, 'o administrador religa', (await linhas(adminX, `UPDATE public.profissionais SET ativo = true WHERE id = $1`, [saiu.prof])) === 1);
  // As perguntas de acesso, uma a uma: a mesma pessoa, com a conta ligada e desligada. Função de acesso nova entra aqui.
  await db.query('SAVEPOINT perguntas');
  const chefe = await criarPessoa('chefe', 'admin');
  const colegaM = await criarPessoa('colega-m', 'comum');
  const saiuDaM = await criarPessoa('saiu-da-m', 'comum');
  for (const p of [chefe, colegaM]) await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [p.prof, clinM]);
  const pacDaM = (await um(`INSERT INTO public.pacientes (nome, clinica_id) VALUES ('RLS da matriz', $1) RETURNING id`, [clinM])).id;
  await db.query(`INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora) VALUES ($1, $2, $3, now())`, [pacDaM, clinM, saiuDaM.prof]);
  const orcDaM = (await um(`INSERT INTO public.orcamentos (clinica_id, paciente_id, status, valor_total, aprovado_em) VALUES ($1, $2, 'aprovado', 10, now()) RETURNING id`, [clinM, pacDaM])).id;
  const PERGUNTAS = {
    'user_has_clinic_access (número)': `public.user_has_clinic_access(${clinM}::bigint)`,
    'user_has_clinic_access (texto)': `public.user_has_clinic_access('${clinM}'::text)`,
    user_e_membro_da_clinica: `public.user_e_membro_da_clinica(${clinM})`,
    user_is_clinic_admin: `public.user_is_clinic_admin(${clinM})`,
    user_is_rede_admin: `public.user_is_rede_admin('${redeW.id}')`,
    clinicas_da_pessoa: `EXISTS (SELECT 1 FROM public.clinicas_da_pessoa())`,
    clinicas_com_vinculo: `EXISTS (SELECT 1 FROM public.clinicas_com_vinculo())`,
    clinicas_com_modulo: `EXISTS (SELECT 1 FROM public.clinicas_com_modulo(ARRAY['financeiro']))`,
    redes_da_pessoa: `EXISTS (SELECT 1 FROM public.redes_da_pessoa())`,
    equipe_da_pessoa: `EXISTS (SELECT 1 FROM public.equipe_da_pessoa())`,
    user_tem_modulo: `public.user_tem_modulo(${clinM}, 'financeiro')`,
    user_tem_algum_modulo: `public.user_tem_algum_modulo(${clinM}, ARRAY['agenda', 'financeiro'])`,
    user_gerencia_profissional: `public.user_gerencia_profissional(${colegaM.prof})`,
    'user_can_see_profissional (número)': `public.user_can_see_profissional(${colegaM.prof}::bigint)`,
    'user_can_see_profissional (texto)': `public.user_can_see_profissional('${colegaM.prof}'::text)`,
    profissionais_dos_registros: `${saiuDaM.prof} = ANY (ARRAY(SELECT public.profissionais_dos_registros()))`,
    profissional_e_da_rede: `public.profissional_e_da_rede(${colegaM.prof}, '${redeW.id}')`,
    clinica_rede: `public.clinica_rede(${clinM}) IS NOT NULL`,
    convite_pode_gerenciar: `public.convite_pode_gerenciar(ARRAY[${clinM}]::bigint[])`,
    acesso_do_aplicativo: `public.acesso_do_aplicativo() -> 'clinicas' <> '{}'::jsonb`,
    'storage_caminho_permitido (documento)': `public.storage_caminho_permitido('pacientes/${pacDaM}/documentos/x.pdf')`,
    'storage_caminho_permitido (logo)': `public.storage_caminho_permitido('clinicas/${clinM}/logo.png')`,
    assinatura_situacao: `public.assinatura_situacao(${clinM}) IS NOT NULL`,
    assinatura_uso_do_plano: `public.assinatura_uso_do_plano(${clinM}) IS NOT NULL`,
    chamada_proxima_senha: `public.chamada_proxima_senha(${clinM}) IS NOT NULL`,
    suporte_abrir: `public.suporte_abrir(${clinM}) IS NOT NULL`,
    equipe_convidar: `public.equipe_convidar('${comumX.email}', ARRAY[${clinM}]::bigint[]) IS NOT NULL`,
    equipe_remover_acesso: `public.equipe_remover_acesso(${colegaM.prof}, ${clinM}) ->> 'removido' = 'true'`,
    orcamento_desfazer_aprovacao: `public.orcamento_desfazer_aprovacao('${orcDaM}', 'RLS') IS NOT NULL`,
  };
  const responder = async () => {
    const r = {};
    for (const [nome, sql] of Object.entries(PERGUNTAS)) { const x = await como(chefe, () => um(`SELECT (${sql}) AS sim`)); r[nome] = x?.erro ? `recusou: ${x.erro}` : x.sim; }
    return r;
  };
  const ligada = await responder();
  await db.query(`UPDATE public.profissionais SET ativo = false WHERE id = $1`, [chefe.prof]);
  const desligada = await responder();
  await db.query('ROLLBACK TO SAVEPOINT perguntas');
  const mudas = Object.keys(PERGUNTAS).filter((n) => ligada[n] !== true);
  check(G23, `as ${Object.keys(PERGUNTAS).length} funções de acesso dizem sim a quem administra a clínica`, mudas.length === 0, mudas.map((n) => `${n}: ${ligada[n]}`).join(' | '));
  const abrem = Object.keys(PERGUNTAS).filter((n) => desligada[n] === true);
  check(G23, 'e nenhuma delas abre para a mesma pessoa com a conta desligada', abrem.length === 0, abrem.join(', '));
  // Um segundo administrador da matriz, que depois fica com a conta desligada.
  const adminM2 = await criarPessoa('admin-m2', 'admin');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [adminM2.prof, clinM]);
  check(G23, 'um administrador da matriz desliga o outro', (await linhas(adminM, `UPDATE public.profissionais SET ativo = false WHERE id = $1`, [adminM2.prof], { manter: true })) === 1);
  const ultimo = await como(adminM, () => db.query(`UPDATE public.profissionais SET nivel_acesso = 'comum' WHERE user_id = auth.uid()`));
  check(G23, 'administrador desligado não conta: o que sobrou não deixa a matriz', ultimo?.dica === 'ultimo_administrador', JSON.stringify(ultimo));
  await db.query(`DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1`, [adminM2.prof]);
  await db.query('SAVEPOINT donos');
  await db.query(`UPDATE public.profissionais SET ativo = false WHERE is_super_admin AND id <> $1`, [dono.prof]);
  const ultimoDono = await como(dono, () => db.query(`UPDATE public.profissionais SET ativo = false WHERE id = $1`, [dono.prof]));
  await db.query('ROLLBACK TO SAVEPOINT donos');
  check(G23, 'o último dono da plataforma não desliga a própria conta', ultimoDono?.dica === 'ultimo_dono', JSON.stringify(ultimoDono));
  await db.query('SAVEPOINT donos');
  await db.query(`UPDATE public.profissionais SET ativo = false WHERE id = $1`, [dono.prof]);
  const donoDesligado = await como(dono, () => db.query(`SELECT public.saas_visao_geral()`));
  const donoLe = await como(dono, () => rows(`SELECT 1 FROM public.pacientes LIMIT 1`));
  await db.query('ROLLBACK TO SAVEPOINT donos');
  check(G23, 'dono com a conta desligada perde o painel e os dados', Boolean(donoDesligado?.erro) && donoLe.length === 0, JSON.stringify([donoDesligado?.erro, donoLe]));

  // ==================================================================
  // 24. Perfil de outra pessoa, matriz e unidades
  // ==================================================================
  const G24 = 'Perfil e matriz';
  const nasDuas = await criarPessoa('nas-duas', 'comum');
  for (const c of [clinM, clinF]) await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [nasDuas.prof, c]);
  check(G24, 'administrador de filial não muda o nível de quem também é da matriz', await barrado(adminF, `UPDATE public.profissionais SET nivel_acesso = 'admin' WHERE id = $1`, [nasDuas.prof]));
  check(G24, 'nem os dados dela', await barrado(adminF, `UPDATE public.profissionais SET telefone = '1' WHERE id = $1`, [nasDuas.prof]));
  check(G24, 'mas cuida de quem só trabalha na filial', (await linhas(adminF, `UPDATE public.profissionais SET nivel_acesso = 'admin' WHERE id = $1`, [comumF.prof])) === 1);
  check(G24, 'administrador da matriz cuida de quem trabalha nas duas', (await linhas(adminM, `UPDATE public.profissionais SET nivel_acesso = 'admin' WHERE id = $1`, [nasDuas.prof])) === 1);
  check(G24, 'ninguém marca a própria unidade como matriz', await barrado(adminF, `UPDATE public.clinicas SET is_matriz = true WHERE id = $1`, [clinF]));
  const nova = await como(adminM, () => um(`INSERT INTO public.clinicas (nome, rede_id, is_matriz) VALUES ('RLS outra', $1, true) RETURNING is_matriz, limite_armazenamento_mb`, [redeW.id]));
  check(G24, 'unidade nova nunca nasce como matriz', nova?.is_matriz === false && nova?.limite_armazenamento_mb === 512, JSON.stringify(nova));
  const reenvio = await como(adminM, () => db.query(
    `INSERT INTO public.clinicas (id, nome, rede_id, is_matriz, limite_armazenamento_mb) SELECT id, 'RLS Matriz editada', rede_id, is_matriz, limite_armazenamento_mb FROM public.clinicas WHERE id = $1
     ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome, is_matriz = EXCLUDED.is_matriz, limite_armazenamento_mb = EXCLUDED.limite_armazenamento_mb RETURNING id`, [clinM]));
  check(G24, 'o aplicativo reenvia a matriz inteira sem perder a marca', reenvio?.rowCount === 1, JSON.stringify(reenvio?.erro || reenvio?.rowCount));
  const apagaMatriz = await como(adminM, () => db.query(`DELETE FROM public.clinicas WHERE id = $1`, [clinM]));
  check(G24, 'a matriz não se exclui', apagaMatriz?.dica === 'matriz_protegida', JSON.stringify(apagaMatriz));
  check(G24, 'filial vazia o administrador dela exclui', (await linhas(adminF, `DELETE FROM public.clinicas WHERE id = $1`, [clinF])) === 1);
  // O que já foi feito numa unidade não some com ela: nem pela tela da clínica, nem pelo painel.
  const excluirCom = async (sql, params) => {
    await db.query('SAVEPOINT cheia');
    await db.query(sql, params);
    const r = [await como(adminF, () => db.query(`DELETE FROM public.clinicas WHERE id = $1`, [clinF])), await como(dono, async () => (await um(`SELECT public.saas_clinica_excluir($1) AS r`, [clinF])).r)];
    await db.query('ROLLBACK TO SAVEPOINT cheia');
    return r.map((x) => x?.dica).join();
  };
  check(G24, 'unidade com paciente não se exclui, pela clínica nem pelo painel',
    (await excluirCom(`INSERT INTO public.pacientes (nome, clinica_id) VALUES ('RLS a', $1)`, [clinF])) === 'unidade_com_pacientes,unidade_com_pacientes');
  check(G24, 'nem a que só tem lançamento no caixa',
    (await excluirCom(`INSERT INTO public.despesas (clinica_id, descricao, valor, data) VALUES ($1, 'RLS', 1, current_date)`, [clinF])) === 'unidade_com_movimento,unidade_com_movimento');
  await db.query('SAVEPOINT limite');
  await db.query(`UPDATE public.redes SET plano = 'basico' WHERE id = $1`, [redeW.id]);
  const noLimiteReenvia = await como(adminM, () => db.query(`INSERT INTO public.clinicas (id, nome, rede_id) SELECT id, 'RLS reenviada', rede_id FROM public.clinicas WHERE id = $1 ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome RETURNING id`, [clinM]));
  const noLimiteCria = await como(adminM, () => db.query(`INSERT INTO public.clinicas (nome, rede_id) VALUES ('RLS a mais', $1)`, [redeW.id]));
  await db.query('ROLLBACK TO SAVEPOINT limite');
  check(G24, 'plano cheio: a unidade que já existe é salva pelo aplicativo, e a nova é recusada', noLimiteReenvia?.rowCount === 1 && /permite 1 unidade/.test(noLimiteCria?.erro || ''), JSON.stringify([noLimiteReenvia?.erro || noLimiteReenvia?.rowCount, noLimiteCria?.erro]));

  // Painel: excluir, mover e salvar.
  const doDono = (sql, params) => como(dono, async () => (await um(`SELECT ${sql} AS r`, params)).r);
  check(G24, 'painel: a unidade principal não se apaga', (await doDono(`public.saas_clinica_excluir($1)`, [clinM]))?.dica === 'unidade_principal');
  check(G24, 'painel: unidade com pacientes não se apaga, e a frase diz quantos',
    await (async () => {
      await db.query('SAVEPOINT cheia');
      await db.query(`INSERT INTO public.pacientes (nome, clinica_id) VALUES ('RLS a', $1), ('RLS b', $1)`, [clinF]);
      const r = await doDono(`public.saas_clinica_excluir($1)`, [clinF]);
      await db.query('ROLLBACK TO SAVEPOINT cheia');
      return r?.dica === 'unidade_com_pacientes' && /2 pacientes/.test(r.erro);
    })());
  check(G24, 'painel: unidade vazia se apaga', (await doDono(`public.saas_clinica_excluir($1)`, [clinF]))?.ok === true);
  check(G24, 'painel: a raiz com filiais não se move', (await doDono(`public.saas_clinica_mover($1, $2)`, [clinM, redeY.id]))?.dica === 'raiz_com_filiais');
  const movida = await como(dono, async () => {
    const r = (await um(`SELECT public.saas_clinica_mover($1, $2) AS r`, [clinF, redeY.id])).r;
    await limparClaims();
    const c = await um(`SELECT is_matriz FROM public.clinicas WHERE id = $1`, [clinF]);
    await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: adminF.sub, role: 'authenticated' })]);
    const poder = await um(`SELECT public.user_is_clinic_admin($1) AS unidade, public.user_is_rede_admin($2) AS rede`, [clinF, redeY.id]);
    return { ...r, ...c, ...poder };
  });
  check(G24, 'painel: filial movida chega sem a marca de matriz e quem cuida dela não passa a administrar a rede nova',
    movida?.raiz === false && movida?.is_matriz === false && movida?.unidade === true && movida?.rede === false, JSON.stringify(movida));
  const redeNova = await doDono(`public.saas_clinica_mover($1, NULL, 'RLS clínica nova')`, [clinF]);
  check(G24, 'painel: mover para uma clínica nova faz a unidade ser a principal', redeNova?.raiz === true && Boolean(redeNova?.rede_id), JSON.stringify(redeNova));
  await db.query(`UPDATE public.redes SET valor_mensal_centavos = 9700, cobranca_automatica = true WHERE id = $1`, [redeW.id]);
  const valorZero = await doDono(`public.saas_rede_salvar($1, '{"valor_mensal_centavos": 0}'::jsonb)`, [redeW.id]);
  await db.query(`UPDATE public.redes SET cobranca_automatica = false WHERE id = $1`, [redeW.id]);
  check(G24, 'painel: rede em cobrança automática não fica com valor zero', valorZero?.dica === 'cobranca_sem_valor', JSON.stringify(valorZero));

  const fatura = (await um(`INSERT INTO public.faturas (rede_id, competencia, vencimento, valor_centavos, status, pago_em, pagamento_ref) VALUES ($1, '2031-05-01', '2031-05-10', 9700, 'paga', '2031-05-09', $2) RETURNING id`, [redeW.id, `rls-${marca}-fatura`])).id;
  const situacaoDaFatura = async (status) => { const r = await doDono(`public.saas_fatura_status($1, $2)`, [fatura, status]); return r?.erro || (r?.ok === true ? 'ok' : JSON.stringify(r)); };
  const tentadas = [await situacaoDaFatura('aberta'), await situacaoDaFatura('cancelada'), await situacaoDaFatura('estornada'), await situacaoDaFatura(null)];
  check(G24, 'painel: fatura paga pelo provedor não reabre nem se cancela; o estorno se registra',
    /paga pelo provedor/.test(tentadas[0]) && /paga pelo provedor/.test(tentadas[1]) && tentadas[2] === 'ok' && /inválida/.test(tentadas[3]), JSON.stringify(tentadas));

  // ==================================================================
  // 25. Tirar o acesso e unidades pelo painel
  // ==================================================================
  const G25 = 'Tirar o acesso';
  const remover = (quem, prof, clinica, opcoes) => como(quem, async () => (await um(`SELECT public.equipe_remover_acesso($1, $2) AS r`, [prof, clinica])).r, opcoes);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'agenda', true), ($1, $3, 'agenda', true)`, [nasDuas.prof, clinM, clinF]);
  check(G25, 'colega comum não tira o acesso de ninguém', (await remover(comumF, nasDuas.prof, clinF))?.dica === 'sem_permissao');
  check(G25, 'administrador de filial não tira ninguém da matriz', (await remover(adminF, nasDuas.prof, clinM))?.dica === 'sem_permissao');
  check(G25, 'ninguém tira o próprio acesso', (await remover(adminM, adminM.prof, clinM))?.dica === 'proprio_acesso');
  check(G25, 'nem o da equipe do Ortus', (await remover(adminM, dono.prof, clinM))?.dica === 'dono_da_plataforma');
  check(G25, 'nem o dono da plataforma tira o último administrador da matriz', (await remover(dono, adminM.prof, clinM))?.dica === 'ultimo_administrador');
  await db.query(`INSERT INTO public.convites_equipe (rede_id, clinica_ids, convidado_user_id, convidado_profissional_id, convidado_email, convidante_profissional_id) VALUES ($1, ARRAY[$2::bigint, $3::bigint], $4, $5, $6, $7)`,
    [redeW.id, clinF, clinM, nasDuas.sub, nasDuas.prof, nasDuas.email, adminM.prof]);
  const tirou = await remover(adminF, nasDuas.prof, clinF, { manter: true });
  check(G25, 'administrador da unidade tira o acesso e recebe quantas unidades da rede sobram', tirou?.removido === true && tirou?.clinicas_restantes === 1, JSON.stringify(tirou));
  // adminX é convidado na clínica Y (G7) e administra a X: quem o tira de lá não fica sabendo da outra.
  const foraDaRede = await remover(adminY, adminX.prof, clinY);
  check(G25, 'e não fica sabendo de unidades de outra rede', foraDaRede?.removido === true && foraDaRede?.clinicas_restantes === 0, JSON.stringify(foraDaRede));
  const sobrou = await um(
    `SELECT (SELECT count(*)::int FROM public.permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $2) AS perm,
            (SELECT count(*)::int FROM public.permissoes_modulos WHERE profissional_id = $1 AND clinica_id = $3) AS perm_outra,
            (SELECT clinica_ids FROM public.convites_equipe WHERE convidado_profissional_id = $1 AND status = 'pendente') AS convite,
            (SELECT count(*)::int FROM public.sync_exclusoes WHERE tabela = 'profissionais_clinicas' AND clinica_id = $2) AS aviso`, [nasDuas.prof, clinF, clinM]);
  check(G25, 'as permissões da unidade saem junto, as da outra ficam, o convite pendente perde a unidade e os aplicativos são avisados',
    sobrou.perm === 0 && sobrou.perm_outra === 1 && JSON.stringify((sobrou.convite || []).map(Number)) === JSON.stringify([clinM]) && sobrou.aviso === 1, JSON.stringify(sobrou));
  await db.query('SAVEPOINT consulta');
  await db.query(`UPDATE public.redes SET ativa = false WHERE id = $1`, [redeW.id]);
  check(G25, 'com a clínica em modo de consulta, tirar o acesso continua funcionando', (await remover(adminM, comumF.prof, clinF))?.removido === true);
  await db.query('ROLLBACK TO SAVEPOINT consulta');
  check(G25, 'tirar de novo não dá erro', (await remover(adminF, nasDuas.prof, clinF))?.removido === false);
  check(G25, 'a mesma pessoa não entra duas vezes na mesma clínica',
    (await como(adminF, () => db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [comumF.prof, clinF])))?.codigo === '23505');
  check(G25, 'administrador da matriz tira alguém da filial sem ter vínculo lá', (await remover(adminM, comumF.prof, clinF))?.removido === true);

  // Nível de administrador e volta por convite.
  const perto = async (pessoa) => um(`SELECT p.nivel_acesso, (SELECT string_agg(pc.clinica_id || ':' || pc.convidado, ',' ORDER BY pc.clinica_id) FROM public.profissionais_clinicas pc WHERE pc.profissional_id = p.id) AS vinculos FROM public.profissionais p WHERE p.id = $1`, [pessoa.prof]);
  const exAdmin = await criarPessoa('ex-admin', 'admin');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [exAdmin.prof, clinM]);
  await remover(adminM, exAdmin.prof, clinM, { manter: true });
  check(G25, 'administrador que fica sem nenhuma unidade volta a comum', (await perto(exAdmin)).nivel_acesso === 'comum' && (await perto(exAdmin)).vinculos === null, JSON.stringify(await perto(exAdmin)));
  const convidarEAceitar = async (quem, pessoa, clinica) => {
    const c = (await como(quem, () => um(`SELECT public.equipe_convidar($1, $2::bigint[], 'Recepcionista') AS r`, [pessoa.email, [clinica]]), { manter: true }))?.r;
    await db.query(`UPDATE public.convites_equipe SET email_confirmado_por = $2 WHERE id = $1`, [c.id, pessoa.sub]);
    await como(pessoa, () => um(`SELECT public.equipe_responder_convite($1, true) AS r`, [c.id]), { manter: true });
    return perto(pessoa);
  };
  await db.query(`UPDATE public.profissionais SET nivel_acesso = 'admin' WHERE id = $1`, [exAdmin.prof]);
  const voltou = await convidarEAceitar(adminM, exAdmin, clinM);
  check(G25, 'quem saiu e volta por convite entra como da casa e como comum', voltou.nivel_acesso === 'comum' && voltou.vinculos === `${clinM}:false`, JSON.stringify(voltou));
  check(G25, 'e o aviso do convite some da lista de não lidas', (await um(`SELECT count(*)::int AS n FROM public.notificacoes WHERE user_id = $1 AND tipo = 'convite' AND lida = false`, [exAdmin.sub])).n === 0);
  const colegaDaRede = await convidarEAceitar(adminF, exAdmin, clinF);
  check(G25, 'colega da mesma rede que aceita convite para outra unidade entra como da casa', (colegaDaRede.vinculos || '').split(',').includes(`${clinF}:false`), JSON.stringify(colegaDaRede));
  const deOutra = await convidarEAceitar(adminF, comumY, clinF);
  check(G25, 'quem tem casa em outra rede entra como convidado', (deOutra.vinculos || '').split(',').includes(`${clinF}:true`), JSON.stringify(deOutra));
  await db.query(`DELETE FROM public.profissionais_clinicas WHERE (profissional_id = $1) OR (profissional_id = $2 AND clinica_id = $3)`, [exAdmin.prof, comumY.prof, clinF]);

  // Unidade que saiu (excluída, movida ou de onde a pessoa foi tirada) sai também dos convites que ainda não foram respondidos.
  const convidado = await criarPessoa('convidado', 'comum');
  const convidar = async (clinicas, rede = redeW.id, quem = adminM) => {
    const c = (await um(`INSERT INTO public.convites_equipe (rede_id, clinica_ids, convidado_user_id, convidado_profissional_id, convidado_email, convidante_profissional_id, email_confirmado_por)
      VALUES ($1, $2::bigint[], $3, $4, $5, $6, $3) RETURNING id`, [rede, clinicas, convidado.sub, convidado.prof, convidado.email, quem.prof])).id;
    await db.query(`INSERT INTO public.notificacoes (user_id, titulo, mensagem, tipo) VALUES ($1, 'Convite', 'RLS', 'convite')`, [convidado.sub]);
    return c;
  };
  const situacaoDo = async (id) => { const c = await um(`SELECT status, clinica_ids FROM public.convites_equipe WHERE id = $1`, [id]); return `${c.status}:${(c.clinica_ids || []).map(Number).join()}`; };
  const naoLidas = async () => (await um(`SELECT count(*)::int AS n FROM public.notificacoes WHERE user_id = $1 AND tipo = 'convite' AND NOT lida`, [convidado.sub])).n;
  const responderConvite = (id) => como(convidado, async () => {
    const r = (await um(`SELECT public.equipe_responder_convite($1, true) AS r`, [id])).r;
    return { ...r, v: (await rows(`SELECT clinica_id::int AS c FROM public.profissionais_clinicas WHERE profissional_id = $1`, [convidado.prof])).map((x) => x.c).join() };
  });
  await db.query('SAVEPOINT convites');
  const semUnidade = await convidar([987654321]);
  const naoAceito = await responderConvite(semUnidade);
  await db.query(`UPDATE public.convites_equipe SET clinica_ids = ARRAY[987654321, $2::bigint] WHERE id = $1`, [semUnidade, clinF]);
  const comUma = await responderConvite(semUnidade);
  check(G25, 'convite de unidade que não existe mais é recusado com a frase, e o que ainda tem uma unidade vale para ela',
    naoAceito?.dica === 'convite_sem_unidade' && comUma?.v === String(clinF), JSON.stringify([naoAceito, comUma]));
  await db.query('ROLLBACK TO SAVEPOINT convites');
  const duas = await convidar([clinM, clinF]);
  await doDono(`public.saas_clinica_mover($1, $2)`, [clinF, redeY.id]);
  check(G25, 'mover desfeito não mexe em nada', (await situacaoDo(duas)) === `pendente:${clinM},${clinF}`);
  await como(dono, () => um(`SELECT public.saas_clinica_mover($1, $2)`, [clinF, redeY.id]), { manter: true });
  check(G25, 'unidade movida para outra rede sai do convite pendente, e o aviso continua', (await situacaoDo(duas)) === `pendente:${clinM}` && (await naoLidas()) === 1, `${await situacaoDo(duas)} avisos ${await naoLidas()}`);
  await db.query('ROLLBACK TO SAVEPOINT convites');
  const soFilial = await convidar([clinF]);
  const deOutraRede = await convidar([clinY], redeY.id, adminY);
  await como(dono, () => um(`SELECT public.saas_clinica_mover($1, $2)`, [clinF, redeY.id]), { manter: true });
  const comOutro = [await situacaoDo(soFilial), await situacaoDo(deOutraRede), await naoLidas()];
  check(G25, 'convite que ficou sem unidade é cancelado; com outro convite esperando, o aviso não some', comOutro[0].startsWith('cancelado') && comOutro[1] === `pendente:${clinY}` && comOutro[2] > 0, JSON.stringify(comOutro));
  await db.query('ROLLBACK TO SAVEPOINT convites');

  const definir = (quem, prof, clinicas, modulos = ['agenda'], rede = redeW.id, opcoes) => como(quem, async () => {
    const r = (await um(`SELECT public.saas_acesso_definir($1, $2, $3::bigint[], $4::text[]) AS r`, [prof, rede, clinicas, modulos])).r;
    const v = await rows(`SELECT clinica_id::int AS c, convidado FROM public.profissionais_clinicas WHERE profissional_id = $1 ORDER BY 1`, [prof]);
    const p = await rows(`SELECT clinica_id::int AS c, modulo FROM public.permissoes_modulos WHERE profissional_id = $1 AND pode_acessar ORDER BY 1, 2`, [prof]);
    return { ...r, v, p };
  }, opcoes);
  check(G25, 'só o dono da plataforma define as unidades de alguém', (await definir(adminM, nasDuas.prof, [clinM, clinF]))?.codigo === '42501');
  const entrou = await definir(dono, nasDuas.prof, [clinM, clinF], ['agenda', 'financeiro']);
  check(G25, 'quem é da casa entra na unidade nova como da casa, com os módulos pedidos',
    JSON.stringify(entrou?.entrou) === JSON.stringify([clinF]) && entrou.v.every((x) => x.convidado === false) && entrou.p.filter((x) => x.c === clinF).map((x) => x.modulo).join() === 'agenda,financeiro', JSON.stringify(entrou));
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id, convidado) VALUES ($1, $2, true)`, [adminY.prof, clinM]);
  const visita = await definir(dono, adminY.prof, [clinM, clinF]);
  check(G25, 'convidado de outra rede continua convidado na unidade nova',
    visita?.convidado === true && visita.v.filter((x) => [clinM, clinF].includes(x.c)).every((x) => x.convidado === true), JSON.stringify(visita));
  check(G25, 'quem não entra na rede não é incluído por aqui', (await definir(dono, comumY.prof, [clinF]))?.dica === 'fora_da_rede');
  check(G25, 'unidade de outra rede é recusada', (await definir(dono, nasDuas.prof, [clinM, clinX]))?.dica === 'unidade_de_outra_rede');
  check(G25, 'a matriz não fica sem administrador', (await definir(dono, adminM.prof, [clinF]))?.dica === 'ultimo_administrador');
  const vazio = await definir(dono, nasDuas.prof, []);
  check(G25, 'lista vazia tira a pessoa da rede inteira', vazio?.v?.length === 0 && vazio?.p?.length === 0, JSON.stringify(vazio));
  await db.query('SAVEPOINT plano');
  const planoCurto = await um(`SELECT codigo, limite_profissionais FROM public.planos_saas WHERE limite_profissionais IS NOT NULL ORDER BY limite_profissionais LIMIT 1`);
  if (planoCurto) {
    await db.query(`UPDATE public.redes SET plano = $2 WHERE id = $1`, [redeW.id, planoCurto.codigo]);
    const noLimite = await definir(dono, nasDuas.prof, [clinM, clinF]);
    check(G25, 'quem já está na rede não ocupa vaga nova do plano', JSON.stringify(noLimite?.entrou) === JSON.stringify([clinF]), JSON.stringify(noLimite));
  }
  await db.query('ROLLBACK TO SAVEPOINT plano');
  const detalhe = (await como(dono, () => um(`SELECT public.saas_rede_detalhe($1) AS r`, [redeW.id])))?.r;
  const noDetalhe = detalhe?.profissionais?.find((p) => Number(p.id) === adminY.prof);
  check(G25, 'o painel mostra quem é convidado e qual é a matriz', noDetalhe?.clinicas_rede?.[0]?.convidado === true && noDetalhe?.clinicas_rede?.[0]?.is_matriz === true, JSON.stringify(noDetalhe?.clinicas_rede));

  // ==================================================================
  // 26. Paciente, consulta e lançamento na clínica certa
  // ==================================================================
  const G26 = 'Paciente e unidade';
  const pacM = (await um(`INSERT INTO public.pacientes (nome, clinica_id) VALUES ('RLS Paciente M', $1) RETURNING id`, [clinM])).id;
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [adminM.prof, clinF]);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, c, m, true FROM unnest($2::bigint[]) AS c, unnest(ARRAY['ficha_paciente', 'agenda']) AS m ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = true`, [adminY.prof, [clinM]]);
  const mover = (quem, clinica) => como(quem, async () => {
    const r = await db.query(`UPDATE public.pacientes SET clinica_id = $2 WHERE id = $1`, [pacM, clinica]);
    return { linhas: r.rowCount };
  });
  check(G26, 'administrador move o paciente para outra unidade da rede', (await mover(adminM, clinF))?.linhas === 1);
  const aviso = await como(adminM, async () => {
    await db.query(`UPDATE public.pacientes SET clinica_id = $2 WHERE id = $1`, [pacM, clinF]);
    await limparClaims();
    return um(`SELECT x.clinica_id::int AS clinica, x.excluido_em < p.updated_at AS antes FROM public.sync_exclusoes x JOIN public.pacientes p ON p.id::text = x.linha_id WHERE x.tabela = 'pacientes' AND x.linha_id = $1::text`, [pacM]);
  });
  check(G26, 'os computadores da unidade antiga são avisados, com carimbo anterior ao do cadastro', aviso?.clinica === clinM && aviso?.antes === true, JSON.stringify(aviso));
  check(G26, 'convidado não leva o paciente para a clínica dele', (await mover(adminY, clinY))?.dica === 'transferencia_nao_permitida');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [nasDuas.prof, clinF]);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, c, 'ficha_paciente', true FROM unnest($2::bigint[]) AS c ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = true`, [nasDuas.prof, [clinM, clinF]]);
  check(G26, 'quem não é administrador não move, nem dentro da rede', (await mover(nasDuas, clinF))?.dica === 'transferencia_nao_permitida');

  const marcar = (quem, prof) => como(quem, () => db.query(`INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora) VALUES ($1, $2, $3, now())`, [pacX, clinX, prof]));
  check(G26, 'consulta não vai para profissional de outra rede', (await marcar(comumX, adminM.prof))?.dica === 'profissional_de_fora');
  check(G26, 'nem para quem não trabalha na clínica', (await marcar(comumX, semClinica.prof))?.dica === 'profissional_de_fora');
  check(G26, 'vai para colega da clínica', (await marcar(comumX, adminX.prof))?.rowCount === 1);
  const exColega = await criarPessoa('ex-colega', 'comum');
  const agAntigo = await um(`INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora, status) VALUES ($1, $2, $3, now(), 'agendado') RETURNING id`, [pacX, clinX, exColega.prof]);
  check(G26, 'consulta antiga de quem saiu continua editável', (await linhas(comumX, `UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1`, [agAntigo.id])) === 1);
  const nomeDe = async (quem) => (await como(quem, () => rows(`SELECT nome FROM public.profissionais WHERE id = $1`, [exColega.prof]))).length;
  await db.query(`INSERT INTO public.google_bloqueios (profissional_id, google_event_id, inicio, fim) VALUES ($1, 'ex-rls', now(), now() + interval '1 hour')`, [exColega.prof]);
  check(G26, 'o nome de quem saiu continua nos registros da clínica; outra clínica não vê, e os horários dele no Google ficam fechados',
    (await nomeDe(comumX)) === 1 && (await nomeDe(comumY)) === 0
      && (await como(comumX, () => rows(`SELECT 1 FROM public.google_bloqueios WHERE profissional_id = $1`, [exColega.prof]))).length === 0);
  check(G26, 'e o aplicativo pode reenviar a mesma linha',
    (await linhas(comumX, `INSERT INTO public.agendamentos (id, paciente_id, clinica_id, profissional_id, data_hora, status) SELECT id, paciente_id, clinica_id, profissional_id, data_hora, 'faltou' FROM public.agendamentos WHERE id = $1 ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, profissional_id = EXCLUDED.profissional_id RETURNING id`, [agAntigo.id])) === 1);

  check(G26, 'débito não é gravado com a clínica de outra rede',
    (await como(porModulo.financeiro, () => db.query(`INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor) VALUES ($1, $2, 'x', 1)`, [pacX, clinY])))?.dica === 'clinica_do_paciente');
  check(G26, 'tratamento também não',
    (await como(porModulo.ficha_paciente, () => db.query(`INSERT INTO public.paciente_tratamentos (paciente_id, clinica_id, procedimento) VALUES ($1, $2, 'x')`, [pacX, clinY])))?.dica === 'clinica_do_paciente');
  const caixaF = await criarPessoa('caixa-filial', 'comum');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [caixaF.prof, clinF]);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'financeiro', true)`, [caixaF.prof, clinF]);
  await db.query(`INSERT INTO public.paciente_debitos (paciente_id, clinica_id, descricao, valor, status) VALUES ($1, $2, 'RLS na filial', 5, 'pago')`, [pacM, clinF]);
  const caixa = await como(caixaF, () => rows(`SELECT d.descricao, p.nome FROM public.paciente_debitos d LEFT JOIN public.pacientes p ON p.id = d.paciente_id`));
  check(G26, 'o caixa da filial vê o que recebeu de paciente cadastrado na matriz, sem abrir o cadastro dele', caixa.length === 1 && caixa[0].nome === null, JSON.stringify(caixa));

  // ==================================================================
  // 27. WhatsApp: autor e registro de envio
  // ==================================================================
  const G27 = 'WhatsApp: autor';
  const agendou = await como(comumX, () => um(`INSERT INTO public.whatsapp_agendadas (clinica_id, telefone, texto, enviar_em, criado_por) VALUES ($1, '5511', 'RLS autor', now(), $2) RETURNING id, criado_por`, [clinX, adminX.sub]), { manter: true });
  check(G27, 'a mensagem agendada guarda quem agendou, não quem a tela disser', agendou?.criado_por === comumX.sub, JSON.stringify(agendou));
  const cancelada = await como(adminX, () => um(`UPDATE public.whatsapp_agendadas SET status = 'cancelada', criado_por = auth.uid() WHERE id = $1 RETURNING criado_por`, [agendou.id]));
  check(G27, 'cancelar não muda o autor', cancelada?.criado_por === comumX.sub, JSON.stringify(cancelada));
  const reescreveu = await como(adminX, () => um(`UPDATE public.whatsapp_agendadas SET texto = 'outro' WHERE id = $1 RETURNING criado_por`, [agendou.id]));
  check(G27, 'quem troca o texto passa a responder por ele', reescreveu?.criado_por === adminX.sub, JSON.stringify(reescreveu));
  const mandou = await como(comumX, () => um(`INSERT INTO public.whatsapp_mensagens (clinica_id, chat_id, texto, de_mim, criado_por) VALUES ($1, 'x', 'oi', true, $2) RETURNING criado_por`, [clinX, adminX.sub]));
  check(G27, 'a mensagem enviada também', mandou?.criado_por === comumX.sub, JSON.stringify(mandou));
  const trocaChave = await como(comumX, () => db.query(`UPDATE public.whatsapp_envios SET chave = 'rls:trocada' WHERE id = $1`, [d.envio]));
  check(G27, 'a chave de um envio não muda (o lembrete sairia de novo)', trocaChave?.dica === 'envio_registrado', JSON.stringify(trocaChave));
  check(G27, 'o estado do envio muda', (await linhas(comumX, `UPDATE public.whatsapp_envios SET status = 'falha' WHERE id = $1`, [d.envio])) === 1);

  // ==================================================================
  // 28. Auditoria
  // ==================================================================
  const G28 = 'Auditoria';
  const forjada = await como(comumX, async () => {
    await db.query(`INSERT INTO public.audit_log (id, user_id, profissional_nome, acao, entidade, criado_em, detalhes) VALUES (999999999999, $1, 'Outro nome', 'editou', 'paciente', '2020-01-01', '{"origem":"banco","x":1}'::jsonb)`, [adminX.sub]);
    await limparClaims();
    return um(`SELECT id::text, user_id, profissional_nome, criado_em > now() - interval '1 minute' AS agora, detalhes FROM public.audit_log WHERE acao = 'editou' AND user_id = $1 ORDER BY id DESC LIMIT 1`, [comumX.sub]);
  });
  check(G28, 'registro vindo da tela leva autor, nome, hora e número do banco e a marca de origem',
    forjada?.profissional_nome === 'RLS comum-x' && forjada?.agora === true && forjada?.id !== '999999999999' && forjada?.detalhes?.origem === 'tela' && forjada?.detalhes?.x === 1, JSON.stringify(forjada));
  check(G28, 'a hora que o computador informou fica guardada ao lado, sem virar a hora do registro', String(forjada?.detalhes?.feito_em || '').startsWith('2020-01-01') || String(forjada?.detalhes?.feito_em || '').startsWith('2019-12-31'), JSON.stringify(forjada?.detalhes));
  const doApp = await como(comumX, async () => {
    const enviar = () => db.query(`INSERT INTO public.audit_log (id, acao, entidade, criado_em) VALUES (-990099, 'visualizou', 'paciente', now() - interval '2 hours')`);
    await enviar();
    await db.query('SAVEPOINT reenvio');
    const segunda = await enviar().then(() => 'entrou de novo', (e) => e.code);
    await db.query('ROLLBACK TO SAVEPOINT reenvio');
    await limparClaims();
    return { segunda, ...(await um(`SELECT count(*)::int AS n, max(user_id::text) AS quem FROM public.audit_log WHERE id = -990099`)) };
  });
  check(G28, 'o que o aplicativo envia depois entra uma vez só, no nome de quem está logado', doApp?.n === 1 && doApp?.quem === comumX.sub && doApp?.segunda === '23505', JSON.stringify(doApp));
  const auditou = async (quem, sql, params, entidade) => como(quem, async () => {
    await db.query(sql, params);
    await limparClaims();
    return rows(`SELECT acao, entidade_id, detalhes, profissional_nome FROM public.audit_log WHERE entidade = $1 AND user_id = $2 AND NOT (coalesce(detalhes, '{}'::jsonb) ? 'origem') ORDER BY id`, [entidade, quem.sub]);
  });
  const aVinculo = await auditou(adminX, `DELETE FROM public.profissionais_clinicas WHERE profissional_id = $1 AND clinica_id = $2`, [comumX.prof, clinX], 'profissionais_clinicas');
  check(G28, 'vínculo apagado fica registrado', aVinculo.at?.(-1)?.acao === 'delete' && Number(aVinculo.at(-1).detalhes.antes.profissional_id) === comumX.prof, JSON.stringify(aVinculo));
  const aPerm = await auditou(adminX,
    `INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, $2, m, m = 'financeiro' FROM unnest(ARRAY['agenda', 'conversas', 'financeiro', 'loja']) AS m
     ON CONFLICT (profissional_id, clinica_id, modulo) DO UPDATE SET pode_acessar = EXCLUDED.pode_acessar`, [comumX.prof, clinX], 'permissoes_modulos');
  check(G28, 'permissões trocadas de uma vez viram uma linha com o que ligou e o que desligou',
    aPerm.some?.((l) => l.acao === 'insert' && l.detalhes.ligou.join() === 'financeiro') && aPerm.some((l) => l.acao === 'update' && l.detalhes.desligou.join() === 'agenda,conversas'), JSON.stringify(aPerm));
  const aNivel = await auditou(adminX, `UPDATE public.profissionais SET nivel_acesso = 'admin', cpf = '1' WHERE id = $1`, [comumX.prof], 'profissionais');
  check(G28, 'nível de acesso registrado, sem copiar documento nem endereço',
    aNivel.at?.(-1)?.detalhes?.antes?.nivel_acesso === 'comum' && aNivel.at(-1).detalhes.depois.nivel_acesso === 'admin' && !JSON.stringify(aNivel).includes('cpf'), JSON.stringify(aNivel));
  const aMudou = await auditou(adminM, `UPDATE public.pacientes SET clinica_id = $2 WHERE id = $1`, [pacM, clinF], 'pacientes');
  check(G28, 'troca de unidade do paciente registrada, sem dado do paciente',
    Number(aMudou.at?.(-1)?.detalhes?.depois?.clinica_id) === clinF && !JSON.stringify(aMudou).includes('RLS Paciente'), JSON.stringify(aMudou));

  // ==================================================================
  // 29. Arquivos, aplicativo e servidor
  // ==================================================================
  const G29 = 'Arquivos e aplicativo';
  const caminho = async (quem, nome) => (await como(quem, () => um(`SELECT public.storage_caminho_permitido($1) AS ok`, [nome])))?.ok;
  check(G29, 'documento e foto de HOF só para quem tem a ficha; foto de perfil para a equipe',
    (await caminho(porModulo.financeiro, `pacientes/${pacX}/documentos/x.pdf`)) === false && (await caminho(porModulo.financeiro, `pacientes/${pacX}/hof/x.jpg`)) === false
      && (await caminho(porModulo.financeiro, `pacientes/${pacX}/avatar.jpg`)) === true && (await caminho(porModulo.ficha_paciente, `pacientes/${pacX}/documentos/x.pdf`)) === true);
  check(G29, 'caminho torto não dá erro, só não abre', (await caminho(comumX, 'pacientes/abc/x')) === false && (await caminho(comumX, 'clinicas/xyz/logo.png')) === false && (await caminho(comumX, '')) === false);
  await db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('arquivos_ortus', $1)`, [`pacientes/${pacX}/documentos/rls.pdf`]);
  check(G29, 'arquivo não se apaga direto no bucket, nem pelo administrador (só pela rota do servidor)', await barrado(adminX, `DELETE FROM storage.objects WHERE bucket_id = 'arquivos_ortus'`));
  const acesso = (await como(adminX, () => um(`SELECT public.acesso_do_aplicativo() AS r`)))?.r;
  check(G29, 'o aplicativo recebe as clínicas e os módulos: tudo onde administra, os do convite onde é convidado',
    acesso?.ativo === true && JSON.stringify(acesso?.clinicas?.[clinX]) === '["*"]' && acesso?.clinicas?.[clinY]?.includes('agenda') && !acesso.clinicas[clinY].includes('*'), JSON.stringify(acesso));
  check(G29, 'só o servidor pergunta se a clínica aceita gravação', (await como(comumX, () => db.query(`SELECT public.clinica_aceita_escrita($1)`, [clinX])))?.codigo === '42501');
  check(G29, 'ninguém escreve na auditoria do banco pela função interna',
    (await como(adminX, () => db.query(`SELECT public.auditoria_registrar('delete', 'pacientes', '1', '{}'::jsonb)`)))?.codigo === '42501');
  // Cópia de segurança (20261227): só o servidor tira e devolve; nem o dono logado mexe pela API.
  if ((await um(`SELECT to_regprocedure('public.backup_fotografar(text,text)') IS NOT NULL OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'backup_devolver') AS tem`)).tem) {
    const abertas = await rows(`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname LIKE 'backup\\_%' AND has_function_privilege('authenticated', p.oid, 'EXECUTE') ORDER BY 1`);
    check(G29, 'cópia de segurança só pelo servidor: ninguém logado tira nem devolve', abertas.length === 0, abertas.map((f) => f.proname).join(', '));
    await db.query(`INSERT INTO public.backups (tipo, observacao) VALUES ('manual', 'RLS')`);
    check(G29, 'nem o dono logado apaga uma cópia', await barrado(dono, `DELETE FROM public.backups WHERE observacao = 'RLS'`));
  }
  const extras = await rows(`SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated') AND privilege_type IN ('TRUNCATE', 'TRIGGER', 'REFERENCES')`);
  check(G29, 'a API só tem ler, incluir, alterar e apagar', extras.length === 0, extras.map((e) => `${e.table_name}.${e.privilege_type}`).join(', '));

  // ==================================================================
  // 30. O registro fica na rede dele
  // ==================================================================
  const G30 = 'Registro fica na rede';
  // Trabalha nas duas redes: administra a clínica X e tem todos os módulos, como convidada, na Y.
  const nasDuasRedes = await criarPessoa('duas-redes', 'admin');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id, convidado) VALUES ($1, $2, false), ($1, $3, true)`, [nasDuasRedes.prof, clinX, clinY]);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) SELECT $1, $2, m, true FROM unnest($3::text[]) AS m`, [nasDuasRedes.prof, clinY, MODULOS]);
  const comLinha = [];
  const levou = [];
  for (const { t, tipo } of await rows(`
    SELECT c.relname AS t, format_type(a.atttypid, NULL) AS tipo FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'clinica_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.cmd IN ('UPDATE', 'ALL')) ORDER BY 1`)) {
    const minha = (await um(`SELECT ctid::text AS lugar FROM public.${t} WHERE clinica_id = $1::${tipo} LIMIT 1`, [String(clinX)]))?.lugar;
    if (!minha) continue;
    comLinha.push(t);
    for (const destino of [String(clinY), null]) {
      const r = await como(nasDuasRedes, () => rows(`UPDATE public.${t} SET clinica_id = $1::${tipo} WHERE ctid = $2::tid RETURNING clinica_id::text AS c`, [destino, minha]));
      if (!r.erro && r.some((x) => x.c !== String(clinX))) levou.push(`${t} → ${destino ? 'outra rede' : 'nenhuma'}`);
    }
  }
  check(G30, `quem trabalha em duas redes não muda registro nenhum de uma para a outra, nem o deixa sem clínica (${comLinha.length} tabelas com linha)`, comLinha.length >= 25 && levou.length === 0, `${comLinha.length} tabelas; saíram: ${levou.join(', ')}`);
  // Levando junto um paciente da outra clínica, quem segura é a regra da rede.
  const levarJunto = {
    agendamentos: `profissional_id = NULL, encaixe = true, paciente_id = '${pacY}' WHERE id = ${d.agLembrete}`, paciente_debitos: `paciente_id = '${pacY}' WHERE id = ${d.deb}`, paciente_tratamentos: `paciente_id = '${pacY}' WHERE id = '${d.trat}'`,
    orcamentos: `paciente_id = '${pacY}', profissional_id = NULL, comercial_id = NULL WHERE id = '${d.orc}'`, kanban_cartoes: `paciente_id = '${pacY}' WHERE id = ${d.cartao}`, tarefas: `paciente_id = '${pacY}', responsavel_id = NULL WHERE id = '${d.tarefa}'`,
  };
  const dicas = {};
  for (const [t, resto] of Object.entries(levarJunto)) dicas[t] = (await como(nasDuasRedes, () => db.query(`UPDATE public.${t} SET clinica_id = ${clinY}, ${resto}`)))?.dica;
  dicas.paciente_documentos = (await como(nasDuasRedes, () => db.query(`UPDATE public.paciente_documentos SET paciente_id = $2 WHERE id = $1`, [d.doc, pacY])))?.dica;
  check(G30, 'nem levando junto para um paciente da outra clínica, e o arquivo do paciente também não troca', Object.values(dicas).every((x) => x === 'outra_rede'), JSON.stringify(dicas));
  const agM = (await um(`INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, procedimento, status) VALUES ($1, $2, now() + interval '50 days', 'RLS', 'agendado') RETURNING id`, [pacM, clinM])).id;
  const tarefaM = (await um(`INSERT INTO public.tarefas (clinica_id, titulo) VALUES ($1, 'RLS') RETURNING id`, [clinM])).id;
  check(G30, 'mudar de unidade dentro da rede continua valendo', (await linhas(adminM, `UPDATE public.agendamentos SET clinica_id = $2 WHERE id = $1`, [agM, clinF])) === 1 && (await linhas(adminM, `UPDATE public.tarefas SET clinica_id = $2 WHERE id = $1`, [tarefaM, clinF])) === 1);
  check(G30, 'o dono da plataforma e o servidor corrigem a clínica de um registro', (await linhas(dono, `UPDATE public.tarefas SET clinica_id = $2 WHERE id = $1`, [tarefaM, clinX])) === 1);
  // Relato ao suporte aponta para a unidade e fica sem ela quando a unidade some: a trava não segura a exclusão.
  await db.query('SAVEPOINT relato');
  await db.query(`INSERT INTO public.relatos_suporte (tipo, assunto, descricao, autor_user_id, autor_nome, clinica_id) VALUES ('bug', 'RLS', 'x', $1, 'RLS', $2)`, [adminF.sub, clinF]);
  await db.query(`DELETE FROM public.paciente_debitos WHERE clinica_id = $1`, [clinF]);
  const comRelato = await linhas(adminF, `DELETE FROM public.clinicas WHERE id = $1`, [clinF]);
  await db.query('ROLLBACK TO SAVEPOINT relato');
  check(G30, 'excluir uma unidade vazia não esbarra no que apontava para ela', comRelato === 1, JSON.stringify(comRelato));

  // ==================================================================
  // 31. O número é do banco
  // ==================================================================
  const G31 = 'Número do registro';
  const proximo = async (t) => Number((await um(`SELECT coalesce(pg_sequence_last_value(pg_get_serial_sequence('public.${t}', 'id')::regclass), 0) AS n`)).n);
  const cont = await proximo('agendamentos');
  const daVizinha = await como(comumY, () => rows(`INSERT INTO public.agendamentos (id, paciente_id, clinica_id, data_hora, status) SELECT $1::bigint + g, $2, $3, now() + interval '70 days', 'cancelado' FROM generate_series(1000, 1003) g RETURNING id`, [cont, pacY, clinY]), { manter: true });
  const daMinha = await como(comumX, () => rows(`INSERT INTO public.agendamentos (paciente_id, clinica_id, data_hora, status) VALUES ($1, $2, now() + interval '71 days', 'agendado') RETURNING id`, [pacX, clinX]));
  check(G31, 'número que ainda não saiu volta para a sequência, e as outras clínicas continuam marcando', !daVizinha.erro && daVizinha.every((l) => Number(l.id) <= cont + 10) && daMinha.length === 1, JSON.stringify([cont, daVizinha, daMinha]));
  const avisos0 = await proximo('notificacoes');
  const deQuemSaiu = await como(saiu, () => rows(`INSERT INTO public.notificacoes (id, user_id, titulo) SELECT $1::bigint + g, auth.uid(), 'x' FROM generate_series(500, 502) g RETURNING id`, [avisos0]), { manter: true });
  check(G31, 'vale também para o aviso que a pessoa grava para si', !deQuemSaiu.erro && deQuemSaiu.every((l) => Number(l.id) <= avisos0 + 10), JSON.stringify([avisos0, deQuemSaiu]));
  const negativo = await como(comumX, async () => {
    const enviar = (extra) => um(`INSERT INTO public.agendamentos (id, paciente_id, clinica_id, data_hora, observacoes) VALUES (-880011, $1, $2, now() + interval '72 days', $3) ON CONFLICT (id) DO UPDATE SET observacoes = EXCLUDED.observacoes RETURNING id, observacoes`, [pacX, clinX, extra]);
    return [await enviar('um'), await enviar('dois')];
  });
  check(G31, 'o negativo do aplicativo de computador fica, e o reenvio acha a mesma linha', Number(negativo?.[0]?.id) === -880011 && Number(negativo?.[1]?.id) === -880011 && negativo[1].observacoes === 'dois', JSON.stringify(negativo));
  const mesma = await como(comumX, () => um(`INSERT INTO public.agendamentos (id, paciente_id, clinica_id, data_hora) VALUES ($1, $2, $3, now() + interval '73 days') ON CONFLICT (id) DO UPDATE SET observacoes = 'reenviada' RETURNING id, observacoes`, [agX, pacX, clinX]));
  const trocado = await como(comumX, () => um(`UPDATE public.agendamentos SET id = $2 WHERE id = $1 RETURNING id`, [agX, cont + 5000]));
  check(G31, 'reenviar um registro que existe acha o mesmo, e o número dele não muda depois', Number(mesma?.id) === agX && mesma.observacoes === 'reenviada' && Number(trocado?.id) === agX, JSON.stringify([mesma, trocado]));

  // ==================================================================
  // 32. O que uma recusa conta, e o lembrete da consulta alheia
  // ==================================================================
  const G32 = 'Recusa sem detalhe de outra clínica';
  await db.query(`UPDATE public.agendamentos SET data_hora = date_trunc('hour', now()) + interval '80 days', duracao_minutos = 60 WHERE id = $1`, [agX]);
  const perguntar = async (quem, clinica, paciente, dias) => { const r = await como(quem, () => db.query(`INSERT INTO public.agendamentos (paciente_id, clinica_id, profissional_id, data_hora, duracao_minutos) VALUES ($1, $2, $3, date_trunc('hour', now()) + $4::int * interval '1 day', 5)`, [paciente, clinica, adminX.prof, dias])); return `${r?.codigo}:${r?.dica || ''}`; };
  const [naPropria, naAlheia] = [[await perguntar(comumF, clinF, null, 80), await perguntar(comumF, clinF, null, 81)], [await perguntar(comumF, clinX, null, 80), await perguntar(comumF, clinX, null, 81)]];
  check(G32, 'marcar para profissional de outra rede dá a mesma recusa com ele livre ou ocupado', naPropria[0] === naPropria[1] && naAlheia[0] === naAlheia[1] && !/horario_ocupado/.test([...naPropria, ...naAlheia].join()), JSON.stringify([naPropria, naAlheia]));
  check(G32, 'na própria clínica, o horário ocupado continua sendo avisado', (await perguntar(comumX, clinX, pacX, 80)) === 'P0001:horario_ocupado');
  await db.query('SAVEPOINT suspensa');
  const gravarTarefa = async (quem) => { const r = await como(quem, () => db.query(`INSERT INTO public.tarefas (clinica_id, titulo) VALUES ($1, 'x')`, [clinY])); return r?.codigo || 'gravou'; };
  const emDia = await gravarTarefa(comumF);
  const planoY = (await um(`INSERT INTO public.planos (clinica_id, nome, tipo) VALUES ($1, 'RLS da X', 'convenio') RETURNING id`, [clinX])).id;
  await db.query(`UPDATE public.pacientes SET plano_id = $2 WHERE id = $1`, [pacY, planoY]);
  await db.query(`UPDATE public.redes SET ativa = false WHERE id = $1`, [redeY.id]);
  const suspensa = await gravarTarefa(comumF);
  const daCasa = await gravarTarefa(comumY);
  const limpaOMeu = await linhas(comumX, `DELETE FROM public.planos WHERE id = $1`, [planoY]);
  const limpaOMeuAdmin = await linhas(porModulo.configuracoes, `DELETE FROM public.planos WHERE id = $1`, [planoY]);
  await db.query('ROLLBACK TO SAVEPOINT suspensa');
  check(G32, 'só quem entra na clínica fica sabendo que a assinatura dela está suspensa', emDia === suspensa && emDia === '42501' && daCasa === 'PT402', JSON.stringify({ emDia, suspensa, daCasa }));
  check(G32, 'excluir o que é da própria clínica não esbarra na assinatura de outra que apontava para ele', limpaOMeu === 0 && limpaOMeuAdmin === 1, JSON.stringify([limpaOMeu, limpaOMeuAdmin]));
  const marcarLembrete = (quem, clinica, ag, canal = 'email') => como(quem, () => um(`INSERT INTO public.lembretes_agenda (agendamento_id, clinica_id, canal, lote) VALUES ($1, $2, $3, 'forjado') ON CONFLICT (agendamento_id, canal) DO UPDATE SET enviado_em = now(), lote = 'forjado' RETURNING clinica_id::int AS clinica, lote`, [ag, clinica, canal]));
  const [deFora, proprio] = [await marcarLembrete(comumY, clinY, agX), await marcarLembrete(comumX, clinX, agX)];
  check(G32, 'só a clínica da consulta marca o lembrete dela, e o resumo do lote é do servidor', deFora?.dica === 'outra_clinica' && proprio?.clinica === clinX && proprio.lote === null, JSON.stringify([deFora, proprio]));
  await db.query('SAVEPOINT marca');
  await db.query(`UPDATE public.agendamentos SET clinica_id = $2 WHERE id = $1`, [agM, clinF]);
  const daAntiga = await marcarLembrete(adminM, clinM, agM);
  await db.query('ROLLBACK TO SAVEPOINT marca');
  check(G32, 'na mesma rede a marca vai para a unidade em que a consulta está', daAntiga?.clinica === clinF, JSON.stringify(daAntiga));

  // ==================================================================
  // 33. Convite de quem perdeu o acesso, paciente sem unidade, prótese de paciente transferido
  // ==================================================================
  const G33 = 'Convite, paciente e prótese';
  const deQuemConvidou = async (clinicas, quem) => {
    const alvo = await criarPessoa(`alvo-${crypto.randomBytes(3).toString('hex')}`, 'comum');
    const c = (await um(`INSERT INTO public.convites_equipe (rede_id, clinica_ids, convidado_user_id, convidado_profissional_id, convidado_email, convidante_profissional_id, email_confirmado_por) VALUES ($1, $2::bigint[], $3, $4, $5, $6, $3) RETURNING id`,
      [redeW.id, clinicas, alvo.sub, alvo.prof, alvo.email, quem.prof])).id;
    return { alvo, c, aceitar: () => como(alvo, async () => (await um(`SELECT public.equipe_responder_convite($1, true) AS r`, [c])).r) };
  };
  const chefeF = await criarPessoa('chefe-f', 'admin');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [chefeF.prof, clinF]);
  await db.query('SAVEPOINT convidante');
  const [soF, deF] = [await deQuemConvidou([clinF], chefeF), await deQuemConvidou([clinM, clinF], chefeF)];
  const tirado = await remover(adminM, chefeF.prof, clinF, { manter: true });
  check(G33, 'tirar o acesso cancela os convites que a pessoa fez para a unidade e diz quantos', tirado?.convites === 2 && (await situacaoDo(soF.c)).startsWith('cancelado') && (await situacaoDo(deF.c)) === `pendente:${clinM}`, JSON.stringify([tirado, await situacaoDo(soF.c), await situacaoDo(deF.c)]));
  await db.query('ROLLBACK TO SAVEPOINT convidante');
  const pelaTela = await deQuemConvidou([clinF], chefeF);
  await definir(dono, chefeF.prof, [], ['agenda'], redeW.id, { manter: true });
  check(G33, 'tirado pelo painel, também', (await situacaoDo(pelaTela.c)).startsWith('cancelado'), await situacaoDo(pelaTela.c));
  await db.query('ROLLBACK TO SAVEPOINT convidante');
  const aceites = {};
  for (const [nome, sql] of [['administra', null], ['desligada', 'ativo = false'], ['virou comum', `nivel_acesso = 'comum'`]]) {
    const x = await deQuemConvidou([clinF], chefeF);
    if (sql) await db.query(`UPDATE public.profissionais SET ${sql} WHERE id = $1`, [chefeF.prof]);
    const r = await x.aceitar();
    aceites[nome] = r?.status || r?.dica;
    await db.query('ROLLBACK TO SAVEPOINT convidante');
  }
  const daMatriz = await (await deQuemConvidou([clinF], adminM)).aceitar();
  check(G33, 'o convite só vale enquanto quem convidou cuida da unidade', aceites.administra === 'aceito' && aceites.desligada === 'convite_sem_valor' && aceites['virou comum'] === 'convite_sem_valor' && daMatriz?.status === 'aceito', JSON.stringify([aceites, daMatriz]));
  await db.query('ROLLBACK TO SAVEPOINT convidante');

  const solto = (await um(`INSERT INTO public.pacientes (nome, ficha_medica) VALUES ('RLS sem unidade', '{"texto_livre":"x"}') RETURNING id`)).id;
  const veSolto = async (quem) => (await como(quem, () => rows(`SELECT 1 FROM public.v_pacientes_lista WHERE id = $1`, [solto]))).length;
  const porNaClinica = async (quem) => (await como(quem, () => db.query(`UPDATE public.pacientes SET clinica_id = $2, nome = 'RLS na unidade', ficha_medica = '{"texto_livre":"y"}' WHERE id = $1`, [solto, clinX])))?.rowCount;
  check(G33, 'paciente sem unidade: só o dono da plataforma vê, e põe na certa',
    (await veSolto(dono)) === 1 && (await porNaClinica(dono)) === 1 && (await veSolto(adminX)) === 0 && (await porNaClinica(adminX)) === 0, JSON.stringify([await veSolto(dono), await porNaClinica(dono), await veSolto(adminX), await porNaClinica(adminX)]));
  check(G33, 'e ninguém tira a unidade de um paciente, nem o dono', (await como(dono, () => db.query(`UPDATE public.pacientes SET clinica_id = NULL WHERE id = $1`, [pacX])))?.dica === 'transferencia_nao_permitida');
  const semInformar = await linhas(comumX, `UPDATE public.pacientes SET sexo = 'nao_informar' WHERE id = $1`, [pacX]);
  check(G33, '"Prefiro não informar" cabe no cadastro, e valor de fora da lista não entra', semInformar === 1 && (await como(comumX, () => db.query(`UPDATE public.pacientes SET sexo = 'qualquer' WHERE id = $1`, [pacX])))?.codigo === '23514', JSON.stringify(semInformar));

  const labF = await criarPessoa('lab-f', 'comum');
  await db.query(`INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id) VALUES ($1, $2)`, [labF.prof, clinF]);
  await db.query(`INSERT INTO public.permissoes_modulos (profissional_id, clinica_id, modulo, pode_acessar) VALUES ($1, $2, 'controle_protese', true), ($1, $2, 'ficha_paciente', true)`, [labF.prof, clinF]);
  const pacDaF = (await um(`INSERT INTO public.pacientes (nome, clinica_id) VALUES ('RLS transferido', $1) RETURNING id`, [clinF])).id;
  const cartaoF = (await um(`INSERT INTO public.kanban_cartoes (clinica_id, paciente_id, paciente_nome) VALUES ($1::text, $2, 'RLS transferido') RETURNING id`, [clinF, pacDaF])).id;
  await db.query(`UPDATE public.pacientes SET clinica_id = $2 WHERE id = $1`, [pacDaF, clinM]);
  const reenviarCartao = (quem) => linhas(quem, `INSERT INTO public.kanban_cartoes (id, clinica_id, paciente_id, paciente_nome, status) VALUES ($1, $2::text, $3, 'RLS transferido', 'lab') ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, clinica_id = EXCLUDED.clinica_id, paciente_id = EXCLUDED.paciente_id`, [cartaoF, clinF, pacDaF]);
  const [anda, reenvia] = [await linhas(labF, `UPDATE public.kanban_cartoes SET status = 'lab' WHERE id = $1`, [cartaoF]), await reenviarCartao(labF)];
  check(G33, 'pedido de prótese de paciente que mudou de unidade segue até a entrega onde nasceu, pelo site e pelo aplicativo', anda === 1 && reenvia === 1, JSON.stringify([anda, reenvia]));
  check(G33, 'e continua recusando paciente de outra rede', (await como(labF, () => db.query(`UPDATE public.kanban_cartoes SET paciente_id = $2 WHERE id = $1`, [cartaoF, pacX])))?.dica === 'clinica_do_paciente');

  // ==================================================================
  // 34. Cobrança: a data mostrada, a baixa à mão, o aviso e a unidade movida
  // ==================================================================
  const G34 = 'Cobrança pelo painel';
  await db.query('SAVEPOINT cobranca');
  const difs = [];
  for (const venc of [1, 10, 15, 28]) {
    const rede = (await um(`INSERT INTO public.redes (nome, plano, valor_mensal_centavos, dia_vencimento, cobranca_automatica, assinatura_inicio) VALUES ($1, 'essencial', 9700, $2, true, '2031-01-01') RETURNING id`, [`RLS próxima ${venc} ${marca}`, venc])).id;
    for (const dia of ['2031-03-01', '2031-03-05', '2031-03-11', '2031-03-16', '2031-03-25', '2031-03-26', '2031-03-31']) {
      await db.query('SAVEPOINT dia');
      const mostra = (await um(`SELECT public.assinatura_proxima_cobranca($1, $2::date)::text AS p`, [rede, dia])).p;
      let nasce = null;
      for (let k = 0; k < 45 && !nasce; k += 1) nasce = (await um(`SELECT public.assinatura_gerar_competencias($2::date + $3::int, $1) AS g`, [rede, dia, k])).g.criadas?.[0]?.vencimento ?? null;
      if (mostra !== nasce) difs.push(`vence ${venc}, em ${dia}: mostra ${mostra}, nasce ${nasce}`);
      await db.query('ROLLBACK TO SAVEPOINT dia');
    }
  }
  check(G34, 'a próxima cobrança mostrada é a data da fatura que a rotina cria', difs.length === 0, difs.slice(0, 4).join(' | '));
  const novaFatura = async (mes) => (await um(`INSERT INTO public.faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, $2::date, $2::date + 9, 9700) RETURNING id`, [redeW.id, mes])).id;
  const doProvedor = async (f, ref, estado, prov, det) => { const r = (await um(`SELECT public.pagamento_aplicar('mercadopago', $1, $2, $3, $4, $5, 9700, 'BRL', now(), 'pix', 'teste') AS r`, [`${marca}-${ref}`, `fatura_${f}`, estado, prov, det])).r; return `${r.resultado}:${r.motivo || ''}`; };
  const manual = (sql, params) => como(dono, async () => (await um(`SELECT ${sql} AS r`, params)).r, { manter: true });
  const f1 = await novaFatura('2032-01-01');
  await doProvedor(f1, 'a', 'recusado', 'rejected', 'x');
  await manual(`public.saas_fatura_status($1, 'paga')`, [f1]);
  const desfez = await manual(`public.saas_fatura_status($1, 'aberta')`, [f1]);
  const f2 = await novaFatura('2032-02-01');
  await doProvedor(f2, 'b', 'pendente', 'pending', 'x');
  await manual(`public.saas_fatura_salvar($1, '2032-02-01', '2032-02-10', 9700, 'paga')`, [redeW.id]);
  const depoisDoPix = await doProvedor(f2, 'b', 'aprovado', 'approved', 'accredited');
  const f3 = await novaFatura('2032-03-01');
  await doProvedor(f3, 'c', 'aprovado', 'approved', 'accredited');
  await doProvedor(f3, 'c', 'contestado', 'charged_back', 'in_process');
  await manual(`public.saas_fatura_status($1, 'paga')`, [f3]);
  const outraFase = await doProvedor(f3, 'c', 'contestado', 'charged_back', 'reimbursed');
  const f4 = await novaFatura('2032-04-01');
  await doProvedor(f4, 'd', 'aprovado', 'approved', 'accredited');
  await manual(`public.saas_fatura_status($1, 'paga')`, [f4]);
  const protegida = await manual(`public.saas_fatura_status($1, 'aberta')`, [f4]);
  check(G34, 'baixa feita à mão pode ser desfeita, e a paga pelo provedor não', desfez?.ok === true && /paga pelo provedor/.test(protegida?.erro || ''), JSON.stringify([desfez, protegida]));
  check(G34, 'dinheiro que chega depois da baixa vai para conferência, e aviso do pagamento antigo não a desfaz', depoisDoPix === 'revisar:duplicado' && /^ignorado/.test(outraFase) && (await faturaAgora(f3)).status === 'paga', JSON.stringify([depoisDoPix, outraFase, await faturaAgora(f3)]));

  const aviso6 = (await um(`INSERT INTO public.assinatura_avisos (rede_id, tipo, tentativas, erro) VALUES ($1, 'acesso_reaberto', 6, 'recusado') RETURNING id`, [redeW.id])).id;
  const deNovo = await manual(`public.saas_aviso_tentar($1)`, [aviso6]);
  const naFilaDeNovo = await um(`SELECT tentativas, erro FROM public.assinatura_avisos WHERE id = $1`, [aviso6]);
  await db.query(`UPDATE public.assinatura_avisos SET enviado_em = now() WHERE id = $1`, [aviso6]);
  check(G34, '"tentar de novo" devolve as tentativas do aviso que falhou; o que já saiu não volta, e só o dono pode', deNovo?.ok === true && naFilaDeNovo.tentativas === 0 && naFilaDeNovo.erro === null
    && (await manual(`public.saas_aviso_tentar($1)`, [aviso6]))?.dica === 'aviso_fechado' && (await como(adminX, () => db.query(`SELECT public.saas_aviso_tentar($1)`, [aviso6])))?.codigo === '42501', JSON.stringify([deNovo, naFilaDeNovo]));

  await db.query(`INSERT INTO public.assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, aceite_termos_em, status, provisionamento_erro, provisionamento_tentativas, criado_em)
    VALUES ('basico', 'Básico', 9700, 'RLS paga sem conta', 'RLS', $1, now(), 'pago', 'falhou', 8, now() - interval '20 days')`, [`rls-sem-conta-${marca}@ortus.invalid`]);
  await db.query(`INSERT INTO public.assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, aceite_termos_em) SELECT 'basico', 'Básico', 9700, 'RLS abandonada', 'RLS', 'rls-ab-' || g || $1, now() FROM generate_series(1, 61) g`, [`-${marca}@ortus.invalid`]);
  const pendencias = (await como(dono, () => um(`SELECT public.saas_assinaturas_pendencias() AS r`)))?.r;
  check(G34, 'compra paga e sem conta aparece no painel mesmo com muitas mais novas', pendencias?.pedidos?.length === 60 && pendencias.pedidos.some((p) => p.clinica_nome === 'RLS paga sem conta'), JSON.stringify(pendencias?.pedidos?.length));

  const sozinha = (await um(`INSERT INTO public.redes (nome, plano, valor_mensal_centavos, cobranca_automatica) VALUES ($1, 'essencial', 9700, true) RETURNING id`, [`RLS sozinha ${marca}`])).id;
  const unica = (await um(`INSERT INTO public.clinicas (nome, rede_id, is_matriz) VALUES ('RLS única', $1, true) RETURNING id`, [sozinha])).id;
  const mudou = await manual(`public.saas_clinica_mover($1, $2)`, [unica, redeW.id]);
  const comFilial = await manual(`public.saas_clinica_mover($1, NULL, 'RLS nova casa')`, [clinF]);
  check(G34, 'mover a única unidade tira a clínica antiga da cobrança automática; com outra unidade lá, a cobrança segue', mudou?.origem_vazia === true && (await redeAgora(sozinha)).cobranca_automatica === false && comFilial?.origem_vazia === false, JSON.stringify([mudou, comFilial]));
  await db.query('ROLLBACK TO SAVEPOINT cobranca');

} catch (e) {
  check('Suíte', 'a suíte rodou até o fim', false, e.message);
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
  await db.end();
  process.exit(falhas ? 1 : 0);
}
