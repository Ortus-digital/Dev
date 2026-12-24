# Supabase — Ortus

## Conexão

Use a **connection string do pooler** (Transaction mode, porta 6543) no `.env.local`:

```env
DATABASE_URL=postgresql://postgres.SEU_REF:SENHA@aws-1-sa-east-1.pooler.supabase.com:6543/postgres
SUPABASE_PROJECT_REF=SEU_REF
NEXT_PUBLIC_SUPABASE_URL=https://SEU_REF.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
```

> A conexão **Direct** (`db.xxx.supabase.co:5432`) pode falhar em redes sem IPv6. Prefira o pooler.

## Aplicar migrations

```bash
npm run db:pendentes                 # o que falta neste banco
npm run db:pendentes -- --aplicar    # aplica o que falta, na ordem
```

Uma migration aplicada não se repete: cada uma parte do que as anteriores deixaram,
e uma antiga de novo traz de volta regra de acesso que outra já trocou. Por isso
`npm run db:migrate` recusa as antigas. O roteiro completo da atualização está em
[`docs/SEGURANCA.md`](../docs/SEGURANCA.md), seção 7.

As tabelas do início (`pacientes`, `agendamentos`, `clinicas`…) foram criadas no
painel, então as migrations sozinhas não montam um banco do zero. Para um banco de
teste, use `node _ambiente-teste/montar-postgres.mjs`; para uma cópia do de
produção, restaure um backup dele.

Gerar tipos TypeScript (requer Supabase CLI):

```bash
npm run db:types
```

Auditar schema:

```bash
node scripts/audit-db.mjs
```

## Estrutura

| Pasta | Conteúdo |
|-------|----------|
| `supabase/migrations/` | DDL versionado (fonte de verdade) |
| `scripts/` | Ferramentas de audit/apply (`conferir-antes`, `migrations-pendentes`, `apply-migration`) |
| `lib/configClinica.ts` | Config JSON por clínica (`configuracoes_clinica`) |
| `lib/configKeys.ts` | Chaves tipadas de configuração |
| `lib/db/` | Repositórios do prontuário relacional (Fase 2) |
| `lib/fichaPaciente.ts` | Carrega prontuário completo (SQL + JSON clínico) |

## Tabelas principais

- **Core:** `clinicas`, `pacientes`, `agendamentos`, `profissionais`
- **Financeiro:** `despesas`, `comissoes_*`, colunas de taxa em `agendamentos`
- **Catálogo:** `tratamentos_base`, `planos`, `planos_tratamentos`
- **Operação:** `tarefas`, `lembretes_agenda`, `profissionais_horarios`
- **Prontuário (Fase 2):** `paciente_tratamentos`, `paciente_anamneses`, `paciente_documentos`, `paciente_evolucoes`
- **Config:** `configuracoes_clinica` (templates, categorias, preferências)

## Legado

- `servicos` — deprecated, usar `tratamentos_base`
- `ficha_medica` JSON — mantém só odontograma, HOF e campos gráficos
