#!/usr/bin/env node
/**
 * O que olhar no banco de verdade antes das migrations de 23 a 27/12/2026.
 *
 *   npm run db:conferir                 diz o que achou e o que fazer
 *   npm run db:conferir -- --funcoes    mostra também o texto das funções que só existem no banco
 *
 * Só lê: roda numa transação em que o próprio Postgres recusa gravação. Cada linha sai como
 *   PARE     a migration falharia, ou ninguém entraria no painel: corrija antes;
 *   REVISE   vai mudar para alguém, ou parece engano antigo: confira se é o esperado;
 *   OK       nada a fazer.
 *
 * `npm run db:pendentes -- --aplicar` roda isto sozinho e não aplica nada enquanto houver um PARE.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { conexaoPg, projectRef } from './_env.mjs';
import { listarMigrations, PASTA } from './_migrations.mjs';

/** A primeira das que esta conferência prepara: depois dela aplicada, não há mais o que conferir. */
export const PRIMEIRA_CONFERIDA = '20261223_acesso.sql';
const MOSTRAR = 15;

const lista = (nomes) => nomes.filter(Boolean).join(', ');
const quantos = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

// O primeiro é o do banco de teste; _ambiente-teste/atualizacao.mjs roda as suítes com cada um dos outros.
const INTEIRO = ['bigint', 'integer'];
const MINUTOS = ['integer', 'bigint', 'double precision', 'numeric', 'smallint'];
const DINHEIRO = ['numeric', 'double precision', 'real'];
const TEXTO = ['text', 'character varying'];
const HORA = ['timestamp with time zone'];
const DIA = ['date', 'timestamp with time zone'];
const UUID = ['uuid'];
/**
 * Estas tabelas nasceram no painel do Supabase, e nenhuma migration diz o tipo das colunas. As de 23 a 27/12 usam as
 * colunas abaixo e foram provadas com cada um destes tipos. Função de banco só reclama do tipo quando roda: sem esta
 * conferência, o erro apareceria para quem fosse marcar uma consulta.
 */
export const COLUNAS_BASE = {
  agendamentos: { id: INTEIRO, clinica_id: INTEIRO, profissional_id: INTEIRO, paciente_id: UUID, data_hora: HORA, duracao_minutos: MINUTOS, valor: DINHEIRO, desconto: DINHEIRO, valor_final: DINHEIRO, status: TEXTO, procedimento: TEXTO, observacoes: TEXTO },
  pacientes: { id: UUID, clinica_id: INTEIRO, nome: TEXTO, telefone: TEXTO, email: TEXTO, cpf: TEXTO, ficha_medica: ['jsonb'], created_at: HORA },
  profissionais: { id: INTEIRO, user_id: UUID, nome: TEXTO, cargo: TEXTO, nivel_acesso: TEXTO, email: TEXTO },
  profissionais_clinicas: { id: INTEIRO, profissional_id: INTEIRO, clinica_id: INTEIRO, created_at: HORA },
  clinicas: { id: INTEIRO, rede_id: UUID, nome: TEXTO, created_at: HORA },
  redes: { id: UUID, nome: TEXTO },
  despesas: { id: INTEIRO, clinica_id: INTEIRO, paciente_id: UUID, user_id: UUID, descricao: TEXTO, valor: DINHEIRO, data: DIA, tipo: TEXTO, status: TEXTO, motivo_cancelamento: TEXTO, cancelado_em: HORA },
  kanban_cartoes: { id: INTEIRO, coluna_id: INTEIRO, clinica_id: TEXTO, paciente_id: UUID, status: TEXTO, descricao: TEXTO },
  kanban_colunas: { id: INTEIRO, clinica_id: TEXTO, titulo: TEXTO, ordem: MINUTOS },
  notificacoes: { id: INTEIRO, user_id: UUID, titulo: TEXTO, mensagem: TEXTO, tipo: TEXTO, lida: ['boolean'], created_at: HORA },
  centros_custo: { id: UUID, clinica_id: INTEIRO },
  profissional_especialidade: { id: INTEIRO, profissional_id: INTEIRO },
  anamneses: { id: INTEIRO, paciente_id: UUID },
  anexos: { id: INTEIRO, paciente_id: UUID },
  prontuarios: { id: INTEIRO, paciente_id: UUID },
};
const CURTO = { 'timestamp with time zone': 'timestamptz', 'timestamp without time zone': 'timestamp', 'double precision': 'float8', 'character varying': 'varchar' };
const tipoCurto = (t) => CURTO[t] ?? t ?? 'não existe';
const porColuna = (linhas) => new Map(linhas.map((x) => [`${x.tabela}.${x.coluna}`, x.tipo]));

/** Nome de regra do projeto: a tabela e a operação. No Storage, só as das duas pastas do sistema. */
const nomeDoProjeto = (x) => (x.schemaname === 'public' ? new RegExp(`^${x.tabela}_(select|insert|update|delete|admin)$`) : /^(arquivos_ortus|avatars)_(select|insert|update|delete)$/).test(x.nome);
/** Nome que versões anteriores do projeto usaram: a primeira das cinco tira as que ela lista e as `<tabela>_all`. */
const saiNaAtualizacao = (x) => x.schemaname === 'public'
  && (x.nome === `${x.tabela}_all` || fs.readFileSync(path.join(PASTA, PRIMEIRA_CONFERIDA), 'utf8').includes(`'${x.nome}'`));
const REGRAS_DO_BANCO = `SELECT schemaname, tablename AS tabela, policyname AS nome, cmd AS comando FROM pg_policies WHERE schemaname IN ('public', 'storage') ORDER BY 1, 2, 3`;
const linhaDaRegra = (x) => `${x.schemaname}.${x.tabela}: "${x.nome}" (${x.comando === 'ALL' ? 'tudo' : x.comando})`;

/**
 * `sql` devolve os achados (nenhum = OK); quando ele traz tudo o que há no banco, `achar` separa o que merece atenção.
 * `titulo` recebe as linhas, `linha` descreve cada uma, `fazer` diz o que fazer. `informar` escreve mesmo no OK.
 * `pare` = não aplicar enquanto existir. Os nomes são os da equipe e das clínicas, nunca os de pacientes.
 */
const CONFERENCIAS = [
  {
    pare: true,
    ok: 'Versão do Postgres',
    sql: `SELECT split_part(current_setting('server_version'), ' ', 1) AS versao WHERE current_setting('server_version_num')::int < 150000`,
    titulo: (l) => `O banco está no Postgres ${l[0].versao}, e o sistema pede o 15 ou mais novo`,
    fazer: 'Atualize a versão no painel do Supabase, em Settings > Infrastructure, e confira de novo.',
  },
  {
    pare: true,
    ok: 'Tipos das colunas criadas no painel',
    sql: `SELECT table_name AS tabela, column_name AS coluna, data_type AS tipo FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name IN (${Object.keys(COLUNAS_BASE).map((t) => `'${t}'`).join(', ')})`,
    achar: (l) => {
      const tipos = porColuna(l);
      return Object.entries(COLUNAS_BASE).flatMap(([tabela, colunas]) => Object.entries(colunas)
        .filter(([coluna, provados]) => !provados.includes(tipos.get(`${tabela}.${coluna}`)))
        .map(([coluna, provados]) => ({ tabela, coluna, provados, tipo: tipos.get(`${tabela}.${coluna}`) })));
    },
    informar: (l) => {
      const tipos = porColuna(l);
      return Object.entries(COLUNAS_BASE).map(([tabela, colunas]) => `${tabela}: ${Object.keys(colunas).map((c) => `${c} ${tipoCurto(tipos.get(`${tabela}.${c}`))}`).join(', ')}`);
    },
    titulo: (l) => `${quantos(l.length, 'coluna tem', 'colunas têm')} um tipo com que as migrations não foram testadas`,
    linha: (x) => `${x.tabela}.${x.coluna}: ${tipoCurto(x.tipo)} (testado com ${x.provados.map(tipoCurto).join(', ')})`,
    fazer: 'Não aplique. Mande esta lista para quem cuida do código: o erro só apareceria depois, para quem fosse usar o sistema.',
  },
  {
    pare: true,
    ok: 'Dono da plataforma com a conta ligada',
    sql: `SELECT (SELECT string_agg(p.nome, ', ') FROM public.profissionais p WHERE p.is_super_admin) AS nomes
           WHERE EXISTS (SELECT 1 FROM public.profissionais)
             AND NOT EXISTS (SELECT 1 FROM public.profissionais p WHERE p.is_super_admin AND coalesce(p.ativo, true))`,
    titulo: (l) => (l[0].nomes ? `Nenhum dono da plataforma está com a conta ligada (${l[0].nomes}): ninguém entraria no painel` : 'Nenhuma conta é dona da plataforma: ninguém entraria no painel'),
    fazer: 'No SQL Editor: UPDATE public.profissionais SET ativo = true, is_super_admin = true WHERE id = <o número da sua conta>;',
  },
  {
    ok: 'Contas desligadas',
    sql: `SELECT p.id, p.nome, string_agg(DISTINCT c.nome, ', ') AS clinicas
            FROM public.profissionais p
            JOIN public.profissionais_clinicas pc ON pc.profissional_id = p.id
            JOIN public.clinicas c ON c.id = pc.clinica_id
           WHERE p.ativo = false GROUP BY p.id, p.nome ORDER BY p.nome`,
    titulo: (l) => `${quantos(l.length, 'pessoa está', 'pessoas estão')} com a conta desligada e ainda na equipe: ${l.length === 1 ? 'para' : 'param'} de entrar na hora`,
    linha: (x) => `${x.nome || 'Sem nome'} (${x.clinicas})`,
    fazer: 'Se alguém da lista ainda trabalha, ligue a conta em Equipe logo depois de publicar o site.',
  },
  {
    ok: 'Todos da equipe têm algum módulo marcado',
    sql: `SELECT c.nome AS clinica, p.nome, p.cargo
            FROM public.profissionais_clinicas pc
            JOIN public.profissionais p ON p.id = pc.profissional_id
            JOIN public.clinicas c ON c.id = pc.clinica_id
           WHERE coalesce(p.ativo, true) AND NOT coalesce(p.is_super_admin, false)
             AND NOT (coalesce(p.nivel_acesso, 'comum') = 'admin' AND NOT pc.convidado)
             AND NOT EXISTS (SELECT 1 FROM public.permissoes_modulos pm
                              WHERE pm.profissional_id = p.id AND pm.clinica_id = pc.clinica_id AND pm.pode_acessar)
           GROUP BY 1, 2, 3 ORDER BY 1, 2`,
    titulo: (l) => `${quantos(l.length, 'pessoa está', 'pessoas estão')} sem nenhum módulo marcado: ${l.length === 1 ? 'vai' : 'vão'} ver só o Início`,
    linha: (x) => `${x.clinica}: ${x.nome || 'Sem nome'}${x.cargo ? ` (${x.cargo})` : ''}`,
    fazer: 'Marque os módulos de cada uma em Equipe. Pode ser antes ou depois.',
  },
  {
    ok: 'Cada pessoa é da casa numa rede só',
    sql: `SELECT p.nome, coalesce(p.nivel_acesso, 'comum') AS nivel, string_agg(DISTINCT r.nome || ' / ' || c.nome, '; ') AS onde
            FROM public.profissionais_clinicas pc
            JOIN public.clinicas c ON c.id = pc.clinica_id
            JOIN public.redes r ON r.id = c.rede_id
            JOIN public.profissionais p ON p.id = pc.profissional_id
           WHERE NOT pc.convidado AND NOT coalesce(p.is_super_admin, false)
           GROUP BY p.id, p.nome, p.nivel_acesso HAVING count(DISTINCT c.rede_id) > 1 ORDER BY 1`,
    titulo: (l) => `${quantos(l.length, 'pessoa é', 'pessoas são')} da casa em mais de uma rede: quem é administrador administra todas elas`,
    linha: (x) => `${x.nome || 'Sem nome'}${x.nivel === 'admin' ? ', administrador' : ''}: ${x.onde}`,
    fazer: 'Onde a pessoa só atende, tire o acesso em Equipe e convide de novo: ela volta como convidada.',
  },
  {
    ok: 'Toda matriz tem um administrador',
    sql: `SELECT r.nome AS rede, c.nome AS matriz
            FROM public.redes r JOIN public.clinicas c ON c.id = public.rede_matriz(r.id)
           WHERE NOT EXISTS (SELECT 1 FROM public.profissionais_clinicas pc JOIN public.profissionais p ON p.id = pc.profissional_id
                              WHERE pc.clinica_id = c.id AND NOT pc.convidado AND p.nivel_acesso = 'admin' AND coalesce(p.ativo, true))
           ORDER BY 1`,
    titulo: (l) => `${quantos(l.length, 'rede está', 'redes estão')} sem administrador na matriz: ninguém de lá cuida da equipe nem da assinatura`,
    linha: (x) => `${x.rede} (${x.matriz})`,
    fazer: 'No Painel SaaS, abra a rede e dê o nível de administrador a alguém da matriz.',
  },
  {
    ok: 'Nenhum vínculo repetido',
    sql: `SELECT c.nome AS clinica, p.nome, count(*)::int AS vezes
            FROM public.profissionais_clinicas pc
            JOIN public.profissionais p ON p.id = pc.profissional_id
            JOIN public.clinicas c ON c.id = pc.clinica_id
           GROUP BY pc.profissional_id, pc.clinica_id, 1, 2 HAVING count(*) > 1 ORDER BY 1, 2`,
    titulo: (l) => `${quantos(l.length, 'pessoa está', 'pessoas estão')} mais de uma vez na equipe da mesma clínica`,
    linha: (x) => `${x.clinica}: ${x.nome || 'Sem nome'} (${x.vezes} vezes)`,
    fazer: 'Nada a fazer: a migration junta num vínculo só, e as permissões ficam.',
  },
  {
    ok: 'Débitos e tratamentos na clínica certa',
    sql: `SELECT x.tipo, a.nome AS clinica, b.nome AS do_paciente, count(*)::int AS n, (array_agg(x.id ORDER BY x.id))[1:5] AS ids
            FROM (SELECT 'débito' AS tipo, d.id::text AS id, d.clinica_id, d.paciente_id FROM public.paciente_debitos d
                  UNION ALL SELECT 'tratamento', t.id::text, t.clinica_id, t.paciente_id FROM public.paciente_tratamentos t) x
            JOIN public.pacientes p ON p.id = x.paciente_id
            JOIN public.clinicas a ON a.id = x.clinica_id
            JOIN public.clinicas b ON b.id = p.clinica_id
           WHERE a.rede_id IS DISTINCT FROM b.rede_id
           GROUP BY 1, 2, 3 ORDER BY 4 DESC`,
    titulo: () => 'Há débito ou tratamento gravado na clínica de outra rede',
    linha: (x) => `${quantos(x.n, x.tipo, `${x.tipo}s`)} em ${x.clinica}, de paciente de ${x.do_paciente} (números ${lista(x.ids)}${x.n > 5 ? '…' : ''})`,
    fazer: 'Nada se perde. Descubra de quem é cada um e acerte a clínica: enquanto isso, só a clínica do paciente mexe nele.',
  },
  {
    ok: 'Consultas no nome de quem trabalha na clínica',
    sql: `SELECT c.nome AS clinica, p.nome, count(*)::int AS n, count(*) FILTER (WHERE a.data_hora > now())::int AS futuras
            FROM public.agendamentos a
            JOIN public.clinicas c ON c.id = a.clinica_id
            JOIN public.profissionais p ON p.id = a.profissional_id
           WHERE EXISTS (SELECT 1 FROM public.profissionais_clinicas pc WHERE pc.profissional_id = a.profissional_id)
             AND NOT EXISTS (SELECT 1 FROM public.profissionais_clinicas pc JOIN public.clinicas x ON x.id = pc.clinica_id
                              WHERE pc.profissional_id = a.profissional_id AND (x.id = a.clinica_id OR x.rede_id = c.rede_id))
           GROUP BY a.clinica_id, a.profissional_id, 1, 2 ORDER BY 3 DESC`,
    titulo: () => 'Há consulta no nome de quem hoje só trabalha em outra rede',
    linha: (x) => `${x.clinica}: ${x.nome || 'Sem nome'}, ${quantos(x.n, 'consulta', 'consultas')}${x.futuras ? `, ${x.futuras} ainda por acontecer` : ''}`,
    fazer: 'As que passaram ficam como estão. As que vão acontecer, passe na Agenda para quem atende na clínica.',
  },
  {
    ok: 'Todo paciente tem unidade',
    sql: `SELECT count(*)::int AS n FROM public.pacientes WHERE clinica_id IS NULL HAVING count(*) > 0`,
    titulo: (l) => `${quantos(l[0].n, 'paciente está', 'pacientes estão')} sem unidade: só o dono da plataforma vê, como hoje`,
    fazer: 'No SQL Editor: SELECT id, nome FROM public.pacientes WHERE clinica_id IS NULL; Depois, com a sua conta, abra /pacientes/<id> no site, toque em Editar e escolha a Clínica na aba Dados.',
  },
  {
    ok: 'Consultas, despesas e tarefas têm unidade',
    sql: `SELECT * FROM (SELECT 1 AS i, 'consulta' AS um, 'consultas' AS varios, count(*)::int AS n FROM public.agendamentos WHERE clinica_id IS NULL
                         UNION ALL SELECT 2, 'despesa', 'despesas', count(*)::int FROM public.despesas WHERE clinica_id IS NULL
                         UNION ALL SELECT 3, 'tarefa', 'tarefas', count(*)::int FROM public.tarefas WHERE clinica_id IS NULL) x WHERE n > 0 ORDER BY i`,
    titulo: () => 'Há registro sem unidade: ninguém da equipe vê hoje, e o dono da plataforma deixa de ver',
    linha: (x) => quantos(x.n, x.um, x.varios),
    fazer: 'A consulta vai para a unidade do paciente com: UPDATE public.agendamentos a SET clinica_id = p.clinica_id FROM public.pacientes p WHERE p.id = a.paciente_id AND a.clinica_id IS NULL; Nas outras, descubra de quem é e grave o número da unidade em clinica_id.',
  },
  {
    ok: 'Fuso das clínicas',
    sql: `SELECT c.nome, upper(btrim(c.uf)) AS uf FROM public.clinicas c
           WHERE upper(btrim(c.uf)) IN ('AC', 'AM', 'MS', 'MT', 'RO', 'RR')
             AND coalesce(nullif(btrim(c.fuso_horario), ''), 'America/Sao_Paulo') = 'America/Sao_Paulo' ORDER BY 1`,
    titulo: (l) => `${quantos(l.length, 'clínica passa', 'clínicas passam')} do horário de Brasília para o do estado`,
    linha: (x) => `${x.nome} (${x.uf}): ${x.uf === 'AC' ? '2 horas' : '1 hora'} a menos`,
    fazer: 'É o esperado: o lembrete passa a dizer ao paciente a hora de lá, e nenhuma consulta muda. Se alguma trabalha pelo horário de Brasília, volte o fuso dela depois em Configurações > Clínicas.',
  },
  {
    ok: 'Duração das próximas consultas',
    sql: `SELECT c.nome AS clinica, p.nome, h.intervalo_minutos AS minutos, count(*)::int AS n,
                 EXISTS (SELECT 1 FROM public.google_conexoes g WHERE g.profissional_id = p.id AND g.ativo) AS google
            FROM public.agendamentos a
            JOIN public.profissionais_horarios h ON h.profissional_id = a.profissional_id AND h.clinica_id = a.clinica_id
            JOIN public.clinicas c ON c.id = a.clinica_id
            JOIN public.profissionais p ON p.id = a.profissional_id
           WHERE a.data_hora > now() AND coalesce(a.status, 'agendado') = 'agendado' AND a.grupo_id IS NULL
             AND a.duracao_minutos = 60 AND h.intervalo_minutos BETWEEN 5 AND 59
           GROUP BY 1, 2, 3, p.id ORDER BY 1, 2`,
    titulo: (l) => `${quantos(l.reduce((s, x) => s + x.n, 0), 'consulta futura passa', 'consultas futuras passam')} de 60 minutos para o intervalo da agenda do profissional`,
    linha: (x) => `${x.clinica}: ${x.nome || 'Sem nome'}, ${quantos(x.n, 'consulta', 'consultas')} para ${x.minutos} minutos${x.google ? ', reenviadas ao Google Agenda' : ''}`,
    fazer: 'É o esperado. Aplique fora do horário de atendimento, porque elas também descem de novo para os aplicativos.',
  },
  {
    ok: 'Regras de comissão por orçamento aprovado',
    sql: `SELECT c.nome AS clinica, p.nome, count(*)::int AS n
            FROM public.comissoes_regras r
            JOIN public.clinicas c ON c.id = r.clinica_id
            JOIN public.profissionais p ON p.id = r.profissional_id
           WHERE r.gatilho = 'orcamento_aprovado' AND coalesce(r.ativo, true)
           GROUP BY 1, 2 ORDER BY 1, 2`,
    titulo: () => 'A comissão por orçamento aprovado nunca gerou valor e passa a gerar: as regras que existem ficam desligadas',
    linha: (x) => `${x.clinica}: ${x.nome || 'Sem nome'}`,
    fazer: 'Quem quiser usar liga de novo em Equipe, na comissão da pessoa.',
  },
  {
    ok: 'Nenhuma clínica vazia na cobrança automática',
    sql: `SELECT r.nome, (SELECT count(*)::int FROM public.faturas f WHERE f.rede_id = r.id AND f.status = 'aberta') AS abertas
            FROM public.redes r WHERE r.cobranca_automatica AND NOT EXISTS (SELECT 1 FROM public.clinicas c WHERE c.rede_id = r.id) ORDER BY 1`,
    titulo: (l) => `${quantos(l.length, 'clínica sem nenhuma unidade está', 'clínicas sem nenhuma unidade estão')} na cobrança automática: a cobrança é desligada`,
    linha: (x) => `${x.nome}${x.abertas ? `, com ${quantos(x.abertas, 'fatura em aberto', 'faturas em aberto')}` : ''}`,
    fazer: 'É o esperado. Fatura em aberto continua no Painel SaaS: cancele a que não for devida.',
  },
  {
    ok: 'Nenhuma regra de acesso de versão antiga',
    sql: REGRAS_DO_BANCO,
    // As migrations antigas criavam estas, e outras depois as trocaram. Regra soma: a que sobra libera de novo.
    achar: (l) => l.filter((x) => !nomeDoProjeto(x) && saiNaAtualizacao(x)),
    titulo: (l) => `${quantos(l.length, 'regra de acesso é', 'regras de acesso são')} de uma versão antiga do projeto e ${l.length === 1 ? 'libera' : 'liberam'} mais do que deveria`,
    linha: linhaDaRegra,
    fazer: (l, ja) => (ja
      ? `Alguém rodou de novo uma migration antiga neste banco. Conserte com: npm run db:migrate -- --de-novo ${PRIMEIRA_CONFERIDA}`
      : 'Nada a fazer: elas saem na atualização, e cada um passa a ver o que o módulo dele permite.'),
  },
  {
    ok: 'Nenhuma regra de acesso criada à mão',
    sql: REGRAS_DO_BANCO,
    achar: (l) => l.filter((x) => !nomeDoProjeto(x) && !saiNaAtualizacao(x)),
    titulo: (l) => `${quantos(l.length, 'regra de acesso foi criada', 'regras de acesso foram criadas')} à mão no banco: ${l.length === 1 ? 'ela soma' : 'elas somam'} com as do projeto e pode sobrar uma porta aberta`,
    linha: linhaDaRegra,
    fazer: 'Se não souber para que serve, apague no SQL Editor: DROP POLICY "nome" ON tabela;',
  },
  {
    ok: 'Funções do banco são as do projeto',
    sql: `SELECT p.proname AS nome, pg_get_functiondef(p.oid) AS texto FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.prokind = 'f'
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') ORDER BY 1`,
    achar: (l, projeto) => l.filter((x) => !new RegExp(`FUNCTION\\s+(public\\.)?${x.nome}\\s*\\(`, 'i').test(projeto)),
    titulo: (l) => `${quantos(l.length, 'função só existe', 'funções só existem')} no banco, sem cópia no projeto`,
    linha: (x) => x.nome,
    fazer: 'Rode de novo com --funcoes, guarde o texto delas e mande para quem cuida do código.',
  },
];

const textoDoProjeto = () => listarMigrations().map((a) => fs.readFileSync(path.join(PASTA, a), 'utf8')).join('\n');

/** As cinco (ou a primeira delas) já estão neste banco? */
async function jaAplicadas(db) {
  const { rows } = await db.query(`SELECT to_regclass('public.ortus_schema_migrations') IS NOT NULL AS tem`);
  return rows[0].tem && (await db.query('SELECT 1 FROM public.ortus_schema_migrations WHERE id = $1', [PRIMEIRA_CONFERIDA.replace(/\.sql$/, '')])).rowCount > 0;
}

/** Roda tudo e devolve [{ situacao: 'pare' | 'revise' | 'ok' | 'nao_deu', titulo, linhas, fazer }]. Não grava nada. */
export async function conferir(db) {
  const projeto = textoDoProjeto();
  const achados = [];
  await db.query('BEGIN TRANSACTION READ ONLY');
  try {
    await db.query(`SET LOCAL statement_timeout = '60s'`);
    const ja = await jaAplicadas(db);
    for (const c of CONFERENCIAS) {
      await db.query('SAVEPOINT conferencia');
      let linhas;
      try {
        linhas = (await db.query(c.sql)).rows;
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT conferencia');
        // Banco vazio ou mais antigo ainda não tem a tabela, a coluna ou a função: não há o que conferir.
        achados.push({ situacao: 'nao_deu', titulo: c.ok, linhas: [e.message], fazer: 'Não deu para conferir.' });
        continue;
      }
      const informe = c.informar?.(linhas) ?? [];
      if (c.achar) linhas = c.achar(linhas, projeto);
      if (!linhas.length) { achados.push({ situacao: 'ok', titulo: c.ok, linhas: informe, fazer: '' }); continue; }
      achados.push({ situacao: c.pare ? 'pare' : 'revise', titulo: c.titulo(linhas), linhas: c.linha ? linhas.map(c.linha) : [], fazer: typeof c.fazer === 'function' ? c.fazer(linhas, ja) : c.fazer, bruto: linhas });
    }
  } finally {
    await db.query('ROLLBACK');
  }
  return achados;
}

const ROTULO = { pare: 'PARE   ', revise: 'REVISE ', ok: 'OK     ', nao_deu: 'NÃO DEU' };

/** Escreve na tela e devolve quantos impedem a aplicação. */
export function mostrarConferencia(achados, escrever = console.log) {
  for (const a of achados) {
    escrever(`  ${ROTULO[a.situacao]} ${a.titulo}`);
    for (const l of a.linhas.slice(0, MOSTRAR)) escrever(`             ${l}`);
    if (a.linhas.length > MOSTRAR) escrever(`             e mais ${a.linhas.length - MOSTRAR}`);
    if (a.fazer) escrever(`          → ${a.fazer}`);
  }
  return achados.filter((a) => a.situacao === 'pare').length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = new pg.Client(conexaoPg());
  await db.connect();
  try {
    console.log(`Projeto: ${projectRef()}\nConferindo o banco, sem mudar nada.\n`);
    const ja = await jaAplicadas(db);
    if (ja) console.log('  As migrations de 23/12 já estão neste banco. Para conferir o resultado: npm test\n');
    const achados = await conferir(db);
    const param = mostrarConferencia(achados);
    if (process.argv.includes('--funcoes')) {
      for (const f of achados.find((a) => a.bruto?.[0]?.texto)?.bruto ?? []) console.log(`\n-- ${f.nome}\n${f.texto.trim()};`);
    }
    const revisar = achados.filter((a) => a.situacao === 'revise').length;
    if (param) console.log('\nNão aplique ainda: resolva o que está marcado com PARE.');
    else if (!ja) console.log(`\nPode aplicar.${revisar ? ` Antes, leia ${revisar === 1 ? 'o item marcado' : 'os itens marcados'} com REVISE.` : ''}`);
    if (param) process.exitCode = 1;
  } finally {
    await db.end();
  }
}
