# O banco do Ortus

Postgres 15 ou mais novo (em produção, 16), sem extensão nenhuma.

- `base.sql`: as tabelas que existiam antes da primeira migration.
- `migrations/`: tudo o que veio depois, na ordem. É a fonte de verdade.

## Criar

```bash
PG_ADMIN=postgresql://postgres:<senha>@127.0.0.1:5432/postgres SENHA_DONO=… SENHA_API=… npm run db:instalar
```

Cria o banco, os papéis e aplica tudo. No servidor quem faz isso é `deploy/publicar.sh`.

| Papel | Para quê |
|---|---|
| `ortus_dono` | dono das tabelas; só as migrations e os comandos `npm run db:*` entram com ele |
| `ortus_api` | o login da API; sozinho não lê nada: a cada pedido ela troca para um dos três abaixo |
| `authenticated` | a pessoa logada; as regras de acesso (RLS) decidem o que ela vê e grava |
| `anon` | pedido sem login |
| `service_role` | a própria API, depois de conferir quem pede |

## Mudar

Escreva `migrations/AAAAMMDD_assunto.sql`: uma transação (`BEGIN` … `COMMIT`), que possa ser repetida sem estragar nada (veja a
última). A ferramenta anota em `ortus_schema_migrations` o que já entrou. Depois:

```bash
npm run db:pendentes                 # o que falta neste banco
npm run db:pendentes -- --aplicar    # aplica, na ordem
npm test                             # confere acesso e regras (não grava nada)
```

Uma migration aplicada não se repete nem se edita: cada uma parte do que as anteriores deixaram, e uma antiga de novo traz de
volta regra de acesso que outra já trocou. Por isso `npm run db:migrate` recusa as antigas.

## As regras de acesso

Moram aqui, e não na API: toda tabela de clínica tem RLS, e as funções de acesso (`user_tem_algum_modulo`,
`user_is_clinic_admin`…) leem a pessoa de `auth.uid()`. A API só diz quem é, no começo da transação:

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"<id da conta>","email":"…","role":"authenticated"}', true);
```

Assim um erro numa rota não mostra a clínica de outra pessoa. O modelo inteiro está em
[`docs/SEGURANCA.md`](../docs/SEGURANCA.md).

## Olhar

```bash
npm run db:audit        # tabelas, regras e índices
npm run db:inventory    # inventário detalhado (e-mails mascarados)
npm run db:conferir     # o que as migrations de 23 a 27/12/2026 mudam num banco mais antigo que elas
```
