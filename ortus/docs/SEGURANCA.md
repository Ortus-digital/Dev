# Segurança do Ortus

Documento vivo. Explica o modelo de acesso, o que já foi endurecido, como
verificar e o que exige atenção no deploy.

---

## 1. Modelo de dados

```
rede (redes)
 └── clínica (clinicas)          ← cada clínica é um "tenant"
      ├── vínculo (profissionais_clinicas) ← profissional_id + clinica_id
      └── dados (pacientes, agendamentos, financeiro, ...)

profissional (profissionais)     ← 1 por conta (`auth.users`, user_id)
```

Regras centrais:

- **Todo dado clínico pertence a uma clínica** (`clinica_id`) ou a um
  paciente, que por sua vez pertence a uma clínica.
- **O acesso é sempre derivado de `auth.uid()`** → `profissionais.user_id`
  → `profissionais_clinicas.clinica_id`. Nunca de um id vindo do cliente.
- **`is_super_admin = true` é o único caminho para a visão global.** Hoje
  existem exatamente dois: os donos da plataforma.

## 2. Camadas de proteção

| Camada | O que faz | Onde |
|---|---|---|
| RLS | Toda tabela do schema `public` tem RLS e policies por comando. O que a pessoa lê e grava depende do vínculo com a clínica **e do módulo** marcado em Equipe (seção 2.1) | `20261223_acesso.sql` |
| Gatilhos de toda tabela | O registro não sai da rede em que nasceu, e o número dele é do banco (seção 2.2) | `20261223_acesso.sql` |
| Gatilhos de regra | O que não pode acontecer em nenhuma tela é recusado no banco: evolução, documento emitido e orçamento aprovado não mudam, horário ocupado não se repete, e o que entra em Débitos é do mesmo paciente e cabe no que ainda se deve. Valor recebido que é corrigido ou excluído fica registrado em `audit_log` | `20261224_prontuario.sql`, `20261225_dinheiro.sql`, `20261226_agenda_e_indices.sql` |
| Funções `SECURITY DEFINER` | Operações sensíveis (convites, sair da equipe, painel SaaS, cópia de segurança) validam quem chamou dentro do banco. A suíte tem a lista das que quem está logado pode chamar: função nova fora dela reprova | `20261223_acesso.sql`, `20261227_backup.sql`, `scripts/testar-rls.mjs` |
| Grants | `anon` não tem `SELECT/INSERT/UPDATE/DELETE` em nenhuma tabela, sequência ou função do domínio | `20261114_seguranca_total.sql` |
| API (`api/`) | Toda rota pede login; só as marcadas com `@Aberta()` atendem quem não entrou. O que a pessoa pede vai ao banco **com a identidade dela** (`banco.comoPessoa`), e quem recorta é a RLS. O que o servidor faz por ela é conferido antes, na rota | `api/src/login/login.guard.ts`, `api/src/banco/banco.service.ts`, `api/src/chamador` |
| Porta de dados das telas (`POST /api/dados`) | Só aceita tabela e coluna que existem no catálogo do banco; valor nunca entra no texto do SQL; mudar ou excluir sem dizer quais linhas é recusado | `api/src/dados/montar.ts` |
| Arquivos | Privados: leitura só por caminho autorizado, conferido na API (seção 4) | `api/src/arquivos` |
| Papéis do banco | O login da API sozinho não lê nada: a cada pedido ela troca para o papel da pessoa. Só as migrations usam o dono das tabelas | `scripts/instalar-banco.mjs` |
| Publicação | Código de branch nunca roda como administrador: compila num usuário que só enxerga a pasta dele. O que roda como administrador só muda pela mão de quem cuida da máquina. Cada ambiente tem banco, segredos e usuários só dele | `deploy/README.md`, "Quem manda no quê" |
| Tela de envios | Entra só dono da plataforma, com a senha do Ortus; o login dela no banco só chama a função que confere isso | `deploy/esteira/painel.mjs`, `auth.dono_da_plataforma` |
| Proxy das páginas | Manda para o login quem não entrou e aplica o módulo do RBAC. É conforto, não barreira: quem barra é a API e o banco | `proxy.ts` |
| Cabeçalhos | `nosniff`, `SAMEORIGIN`, `Referrer-Policy`, HSTS, `Permissions-Policy` | `next.config.ts` |
| Auditoria | Ações do painel SaaS, vínculo, permissão, nível de acesso, conta desligada e troca de unidade gravam em `audit_log`. Autor e hora são do banco, não de quem envia | `20261114_saas_auditoria.sql`, `20261223_acesso.sql` |

### Papéis

| Papel | Como é identificado | Alcance |
|---|---|---|
| Dono da plataforma | `is_super_admin = true` e conta ligada | todas as redes, clínicas e faturas |
| Administrador da rede | administrador da matriz | todas as unidades, assinatura e unidade nova |
| Administrador da clínica | `nivel_acesso = 'admin'` **e** vínculo da casa | tudo na clínica dele |
| Membro | vínculo com a clínica | agenda, cadastro de pacientes e catálogo; o resto depende do módulo |
| Convidado | vínculo com `convidado = true` | só os módulos do convite, mesmo sendo administrador na casa dele |
| Conta desligada | `ativo = false` | só a própria linha de perfil, para a tela explicar o motivo |
| Visitante (`anon`) | sem sessão | rotas públicas e o proxy de mídia pública |

### 2.1 Quem pode o quê, por módulo

Os módulos são os de Equipe (Ficha é Ficha do Paciente, Próteses é Controle de
Próteses). O administrador da clínica passa em tudo, menos onde diz "ninguém";
"todos" é qualquer pessoa da equipe. A suíte
(`testar-rls.mjs`, grupo "Módulo no banco") tenta cada operação com uma pessoa
de cada módulo e compara com esta tabela: mudou aqui, muda lá.

| Tabela | Ler | Incluir | Alterar | Apagar |
|---|---|---|---|---|
| pacientes | todos | Agenda, Ficha, Orçamentos, Próteses | Agenda e Ficha; a ficha clínica, só Ficha | administrador |
| agendamentos | todos | Agenda, Ficha | Agenda, Ficha, Financeiro, Inteligência | Agenda |
| evoluções, anamneses, documentos e links de anamnese | Ficha | Ficha | Ficha | Ficha, só o arquivo enviado: o resto se cancela |
| histórico do prontuário (`prontuario_versoes`) | Ficha | ninguém | ninguém | ninguém |
| paciente_tratamentos | Agenda, Ficha, Financeiro, Inteligência, Orçamentos | Ficha, Orçamentos | Ficha, Orçamentos | Ficha |
| paciente_debitos | os mesmos de tratamentos; Financeiro e Inteligência também pela clínica do débito | Ficha, Financeiro, Orçamentos | os mesmos | administrador |
| despesas | Financeiro, Inteligência | Financeiro | Financeiro | Financeiro |
| orcamentos | Agenda, Ficha, Financeiro, Inteligência, Orçamentos | Ficha, Orçamentos | Ficha, Orçamentos | Orçamentos |
| orcamento_itens | Ficha, Financeiro, Inteligência, Orçamentos | Ficha, Orçamentos | Ficha, Orçamentos | Ficha, Orçamentos |
| orcamento_contatos | os mesmos de itens | Ficha, Orçamentos | Ficha, Orçamentos | Orçamentos |
| comissoes_regras, comissoes_lancamentos | Financeiro, Inteligência e a própria pessoa | administrador | administrador | administrador |
| tratamentos_base, planos, planos_tratamentos, especialidades | todos | Configurações | Configurações | Configurações |
| profissionais_horarios | todos | Configurações ou a própria pessoa | os mesmos | os mesmos |
| kanban_colunas (etapas das próteses) | todos | Próteses | Próteses | Próteses |
| kanban_cartoes (pedidos de prótese) | todos | Próteses, Ficha | Próteses | Próteses |
| tarefas | todos | todos | todos | Agenda ou o responsável |
| whatsapp_agendadas, whatsapp_mensagens | Agenda, Ficha | os mesmos | os mesmos | Ficha |
| whatsapp_envios (trava do lembrete repetido) | Agenda, Ficha | os mesmos | os mesmos | ninguém |
| lembretes_agenda | todos | Agenda, Ficha | os mesmos | os mesmos |
| configuracoes_clinica, metas_vendas | todos | administrador | administrador | administrador |
| conversas da equipe (mensagens) | quem trabalha na clínica, sem exceção para o dono da plataforma | os mesmos | ninguém | cada um a sua |

Do cadastro da equipe (`profissionais`), quem está logado lê só o que as telas usam: nome, cargo, foto, nível, situação da conta,
conselho e registro. CPF, telefone, e-mail e endereço ficam para a API (`20261228_equipe.sql`). Tela que precisar de outra
coluna precisa também do `GRANT SELECT (coluna)` numa migration.

Marcar e ver a consulta de todos não pede nada além do módulo Agenda. Quem vê
só a própria agenda é regra de tela (`lib/agendaAcesso.ts`), não de segurança.

Paciente sem unidade (cadastro antigo) aparece só para o dono da plataforma, que
escolhe a clínica na aba Dados. O pedido de prótese segue na unidade em que
nasceu, mesmo que o paciente mude para outra da rede.

**Policy de leitura nova** pergunta as clínicas uma vez por consulta, nunca uma
vez por linha:

```sql
USING (clinica_id = ANY (ARRAY(SELECT public.clinicas_com_modulo(ARRAY['financeiro']))))
```

Outros conjuntos prontos: `clinicas_da_pessoa()`, as clínicas dela (todas, para o
dono da plataforma); `clinicas_com_vinculo()`, só aquelas em que ela trabalha;
`equipe_da_pessoa()`, os colegas; `redes_da_pessoa()`, as redes que ela
administra. Função que responde sobre uma linha (`user_has_clinic_access`,
`user_tem_modulo`) fica para gatilho e para gravação. A diferença aparece com a
clínica grande: a mesma lista cai de segundos para milésimos, e a suíte reprova a
leitura escrita por linha.

### 2.2 Tabela nova

A suíte (`testar-rls.mjs`, grupo "Estrutura") reprova a que ficar sem alguma
destas três coisas:

- **RLS com uma policy por comando**, chamada `<tabela>_select`, `_insert`,
  `_update` ou `_delete`. Policy soma: uma a mais, com qualquer nome, libera de novo.
- **`trg_registro_fica_na_rede`**, se a equipe altera a tabela. O registro só muda
  de unidade dentro da mesma rede. O argumento é a coluna que diz de quem é a
  linha: `clinica_id` ou, sem ela, `paciente_id`.
- **`trg_numero_da_sequencia`**, se o `id` é numérico e a equipe inclui. O número é
  do banco. De fora só entra o negativo, que é o do aplicativo sem internet: é ele
  que faz o reenvio achar a mesma linha.

```sql
CREATE TRIGGER trg_registro_fica_na_rede BEFORE UPDATE OF clinica_id ON public.minha_tabela
    FOR EACH ROW WHEN (NEW.clinica_id IS DISTINCT FROM OLD.clinica_id)
    EXECUTE FUNCTION public.registro_fica_na_rede('clinica_id');
CREATE TRIGGER trg_numero_da_sequencia BEFORE INSERT OR UPDATE OF id ON public.minha_tabela
    FOR EACH ROW EXECUTE FUNCTION public.numero_da_sequencia();
```

### 2.3 Login

As contas ficam no nosso Postgres (`auth.users`), com a senha em bcrypt. Quem entra recebe:

- um **passe** (JWT assinado com `ORTUS_JWT_SEGREDO`), que vai em cada pedido e vale uma hora. Leva só quem é e de que
  sessão, nada do que pode;
- uma **chave** que troca o passe vencido por outro. Vale uma vez, e o banco guarda só o resumo dela. A sessão tem uma chave viva
  por vez: se aparece outra, há duas cópias, e a sessão acaba para as duas.

Cada aparelho é uma linha em `auth.sessoes`. Sair, trocar a senha ou apagar a conta encerra a sessão, e o passe para de
valer em até 10 segundos, sem esperar a hora vencer. Aparelho sem uso por 60 dias pede a senha de novo. Quem fica sem unidade
nenhuma não renova mais: o passe que tem vence em até uma hora, e nesse meio-tempo o banco não mostra nada a ela.

Senha errada demais espera 15 minutos: 10 por pessoa e endereço, 60 por endereço, 50 por e-mail (este não vale para o endereço
de onde a conta já entrou, para ninguém trancar a de outra pessoa). A tentativa conta antes de ser conferida. A resposta é igual, e demora
o mesmo, com ou sem conta. Não há cadastro público: conta nasce da compra do plano, de um administrador ou de um dono
(`npm run conta`). O link de "Esqueci a senha" vale uma hora, uma vez, e pedir outro mata o anterior.

`_ambiente-teste/e2e-login.mjs` e `e2e-dados.mjs` provam cada frase acima.

## 3. Brechas encontradas e corrigidas

O que segue é de quando o sistema usava o Supabase; as correções do banco continuam valendo.

Auditoria completa em 14/11/2026 (`node scripts/audit-db.mjs` + inspeção de
`pg_policies`, `pg_proc`, `storage.buckets`).

| # | Problema | Impacto | Correção |
|---|---|---|---|
| 1 | `anon` tinha `SELECT/INSERT/UPDATE/DELETE` em 41 tabelas | qualquer visitante podia tentar ler/escrever (a RLS segurava, mas sem margem) | `REVOKE ALL ... FROM anon` + `ALTER DEFAULT PRIVILEGES` |
| 2 | Policies `FOR ALL` conviviam com policies por comando | `pacientes_all` anulava `pacientes_delete`: **qualquer membro excluía pacientes** | policies explícitas por comando, exclusão só para admin |
| 3 | Buckets `arquivos`, `arquivos_ortus` e `avatars` eram **públicos** | fotos e documentos de pacientes acessíveis por URL direta, sem login | buckets privados + policies por caminho |
| 4 | Policy "Public Access" no bucket legado `arquivos` | listagem pública de objetos | removida; bucket sem policy = negação total |
| 5 | `notificacoes.UPDATE` sem `WITH CHECK` | reatribuir notificação para outro usuário | `WITH CHECK (user_id = auth.uid())` |
| 6 | `audit_log.INSERT` com `CHECK (true)` | forjar registros de auditoria | `WITH CHECK (user_id = auth.uid())` |
| 7 | `servicos_select USING (true)` | catálogo legado legível por qualquer logado | leitura para logados, escrita só super admin |
| 8 | `especialidades` com policy `TO public` lendo tudo | catálogo de outras clínicas | policy por clínica |
| 9 | `configuracoes_clinica` escrita por qualquer membro | membro comum alterava configurações | escrita só para admin da clínica |
| 10 | `/api/lembretes/processar` aberta quando `CRON_SECRET` não existia | qualquer um disparava SMS/e-mail pagos | exige `CRON_SECRET` sempre (falha fechada) |
| 11 | `/api/comunicacao/status` pública | revelava integrações ativas | exigiu super admin; em 18/11/2026 a rota saiu (sem chamador; o estado das integrações fica no painel SaaS) |
| 12 | `v_tarefas_completo` sem `security_invoker` | vazamento entre tenants pela view | `security_invoker=true` + grants |
| 13 | Tabelas de controle (`armazenamento_*`) com grant para logados | tentativa de escrita em contadores | acesso só por service role |
| 14 | `profissionais.INSERT` aberto | criação de perfis fora do fluxo | só super admin / service role |
| 15 | Telas com `zoom` calculado pela altura da janela | em telas baixas tudo ficava minúsculo (não é responsividade) | removido; layout fluido |

## 4. Arquivos

- Moram no Cloudflare R2 (bucket público para logotipo e foto de perfil, privado para o resto) ou, sem ele, no disco do
  servidor (`ORTUS_ARQUIVOS_PASTA`), que só a API lê.
- Envio passa por `/api/armazenamento`: valida caminho, tipo, tamanho, cota da clínica e do projeto, e devolve um endereço
  assinado, de vida curta, que só serve para aquele arquivo. Depois do envio o servidor confere o que chegou.
- Leitura privada: `/api/armazenamento/arquivo?caminho=...` (exige login e confere o vínculo com a clínica do paciente).
  Documento e foto de HOF pedem também o módulo Ficha do Paciente.
- Leitura pública: `/api/public/midia/...` serve **apenas** a logo da clínica (`clinicas/<id>/logo-<ts>.png|jpg|jpeg|webp`) e a
  foto do profissional (`avatares/<uid>/avatar.jpg`), no formato exato, e só o que está registrado em
  `armazenamento_objetos`.
- Foto de paciente (`pacientes/<uuid>/avatar.jpg`), documento e foto de HOF só abrem com login e vínculo. A ficha mostra a
  foto como objectURL (`hooks/useFotoPaciente.ts`), sem cache público.
- O banco recusa documento que aponte para arquivo de outro paciente ou que leve conteúdo embutido que não seja imagem
  (`20261128_ajustes_finais`).

## 5. Como verificar

```bash
# Estrutura: tabelas, RLS, policies, funções, buckets
npm run db:audit

# Quem lê e grava o quê (transação com ROLLBACK, não altera dados)
npm run test:rls

# As contas e recusas do banco: dinheiro, comissão, prontuário, horário
npm run test:banco

# A mesma, com a cópia de segurança (no banco de produção, só fora do horário)
npm run test:banco -- --copia

# test:rls e test:banco
npm test
```

No banco de teste a cópia entra sempre. No de produção ela fica de fora, a não ser com
`--copia`: devolver uma cópia segura as gravações das clínicas enquanto o teste roda.
Pela internet cada suíte leva de 5 a 10 minutos, e só escreve no fim.

`testar-rls.mjs` cobre: RLS ligada em toda tabela, nenhuma policy para visitante
nem com nome fora do padrão, `anon` sem acesso a tabela nem a
função, nenhuma função interna aberta a quem está logado, isolamento entre
clínicas, registro que não sai da rede, número que é do banco, cada operação por
módulo, conta desligada (as 29 perguntas de acesso, uma a uma), saída da equipe,
convites, matriz e filial, unidade movida ou excluída, troca de unidade do
paciente, escalada para dono da plataforma, painel SaaS, assinatura e cobrança,
agenda, conversas, chamada na TV, Google Agenda, autor do WhatsApp, auditoria e
arquivos.

`testar-regras-banco.mjs` cobre: evolução, anamnese e documento que não se
apagam, ficha gravada por partes (os mesmos casos de `testes/ficha.test.mjs`),
consulta, débito, parcelas, orçamento aprovado e desfeito, comissão, horário
ocupado, lembrete, senha da TV, lista de pacientes e a cópia de segurança.

Num servidor de teste, em 127.0.0.1 e com o superusuário `postgres` (as quatro recusam qualquer outro: no
servidor o banco de verdade também está em 127.0.0.1), na pasta `_ambiente-teste`:

| Comando | O que prova |
|---|---|
| `node montar-postgres.mjs` | todas as migrations num banco vazio, as novas duas vezes |
| `node concorrencia.mjs` | duas pessoas ao mesmo tempo, cada corrida 30 vezes: sem valor em dobro, sem perda e sem travar |
| `node dado-antigo.mjs` | banco com dado antigo e torto recebe as migrations sem falhar nem perder nada, e cada linha antiga continua editável |
| `node atualizacao.mjs` | a atualização de um banco que não nasceu do projeto: outros tipos de coluna, regra de acesso que sobrou, servidor que corta comando demorado, e os comandos que não deixam repetir migration antiga |

Rodam a cada envio, no Postgres 15 e no 17 (`.github/workflows/testes.yml`).

## 6. Variáveis de ambiente

A lista completa, com o que cada uma faz, está em [`.env.example`](../.env.example)
e na tabela do [`README.md`](../README.md). O que importa para a segurança:

- Os segredos (`DATABASE_URL`, `ORTUS_JWT_SEGREDO`, `ORTUS_CHAVE_CIFRA`, `CRON_SECRET`, `RESEND_API_KEY`, `MERCADOPAGO_*`,
  `TWILIO_*`, `R2_*`, `WHATSAPP_GATEWAY_SECRET`) ficam só com a API (`/etc/ortus/api.env`). O site não tem nenhum, e o build do
  aplicativo recusa qualquer um deles.
- Quem tem o `ORTUS_JWT_SEGREDO` entra como qualquer pessoa. Se vazar, troque: todo mundo entra de novo, e só.
- Sem `CRON_SECRET` as rotinas do agendador respondem 401 (falha fechada).
- Sem o segredo do webhook do Mercado Pago (painel ou ambiente) o webhook
  recusa todo aviso de pagamento. O Access Token e o segredo do webhook podem
  ficar em Painel SaaS → Integrações (`plataforma_integracoes`, JSON cifrado
  com `ORTUS_CHAVE_CIFRA`, só a equipe da Ortus lê e grava; a API devolve só
  os 4 últimos caracteres). Quando a linha está ligada, vale mais que
  `MERCADOPAGO_ACCESS_TOKEN` / `MERCADOPAGO_WEBHOOK_SECRET`.
- Credencial de teste do Mercado Pago (`TEST-…`) com o servidor em produção
  trava a venda, e pagamento marcado como teste (`live_mode=false`) não cria
  conta nem quita fatura: vai para conferência no painel. Só um servidor de
  homologação usa `MERCADOPAGO_ACEITAR_TESTE=1`.
- Rotas que abrem sem login (compra, link de acesso, "Esqueci a senha")
  aceitam só corpo JSON da própria origem e têm limite de tentativas no banco
  (`limite_publico_consumir`, atômico). IP e e-mail entram só como hash com
  segredo; IPv6 conta pelo bloco /64.
- A compra pela página nunca é reaproveitada, alterada ou cancelada por quem
  só sabe o e-mail: cada envio é uma compra nova, e o identificador de uma
  compra paga não volta para requisição anônima.
- O R2 usa `R2_BUCKET_PUBLICO` (logo e foto de perfil) e `R2_BUCKET_PRIVADO`
  (prontuário, documentos, HOF e foto de paciente); `R2_BUCKET` e `R2_ENDPOINT`
  não existem mais.

## 7. Antes de abrir para as clínicas

Publicar, voltar e as cópias do banco: [`deploy/README.md`](../deploy/README.md).

- [ ] `npm test` com 100% OK no banco de produção (roda numa transação e desfaz tudo). Com
      `ORTUS_SUPER_ADMINS="email1,email2"` confere também que só os donos têm `is_super_admin`.
- [ ] `ORTUS_JWT_SEGREDO`, `CRON_SECRET` e `ORTUS_CHAVE_CIFRA` guardados também fora da VM.
- [ ] E-mail configurado (Resend): sem ele não há "Esqueci a senha", convite nem lembrete.
- [ ] Webhook do Mercado Pago cadastrado com a assinatura secreta.
- [ ] As seis rotinas dando sinal de vida em **Painel → Operação**.
- [ ] Uma cópia do banco trazida de volta num banco à parte, para saber que ela serve.
- [ ] Cópias saindo da máquina de algum jeito (R2, ou levadas à mão).

**Ainda por fazer: a ficha clínica num registro próprio**, separado do cadastro do paciente e lido só por quem tem o módulo Ficha
do Paciente. Não é um comando: muda tabela, telas e aplicativo, e é trabalho da próxima versão. O segundo fator de autenticação
também falta (`docs/LGPD-INVENTARIO.md`, 16.3).

---

## 8. Ortus Desktop (.exe)

O aplicativo Windows roda na máquina da clínica com banco local. O modelo de
segurança muda de "tudo na nuvem" para "dado na máquina + backup na nuvem".

### O que o instalador **não** leva

| Segredo | Por quê |
|---|---|
| `DATABASE_URL`, `ORTUS_JWT_SEGREDO`, `ORTUS_CHAVE_CIFRA` | dariam acesso ao banco ou à conta de qualquer pessoa |
| `CRON_SECRET`, `RESEND_API_KEY`, `MERCADOPAGO_*`, `R2_*`, `TWILIO_*` | são da API |
| `.env.local` | arquivo de desenvolvimento |

O instalador leva só o endereço do site (`resources/config.json`). O build confere duas vezes que nenhum segredo foi junto e
**para** se achar um.

### Superfície de rede

- Os três processos escutam **somente em 127.0.0.1**, em portas escolhidas em
  runtime (nada fixo, nada exposto na rede da clínica).
- A janela fala só com o Next local. O Next fala com o WhatsApp local. A API
  de dados (SQLite) só aceita requisição **sem cabeçalho `Origin`**, com o
  `Host` local e o segredo dela: navegador não alcança, só os processos locais
  (`desktop/lib/dbApi.cjs`).
- O Next local só atende a janela do Ortus: cada requisição prova a origem
  com o `Host` local, `Origin`/`Sec-Fetch-Site` do próprio aplicativo e o
  segredo desta execução, que o processo principal injeta
  (`desktop/lib/origemLocal.cjs`). Outro site aberto na máquina, outro
  programa e DNS rebinding ficam de fora.
- Next ⇄ API de dados e Next ⇄ WhatsApp usam segredos de 32 bytes gerados na
  instalação e guardados em `userData/segredos.json` (fora do .exe). Eles nunca
  chegam ao renderer.

### Sincronização

- Usa o **login da pessoa**, pela mesma API do site: toda escrita passa pelas policies, com o
  módulo de quem está logado no aplicativo. O que o banco recusa fica em
  Sincronização, com a frase, e não segura o resto.
- `acesso_do_aplicativo()` diz quais clínicas e módulos a pessoa tem. Quando o
  acesso muda, o aplicativo se ajusta.
- `updated_at` é carimbado por gatilho no Postgres, então edições vindas do
  site também entram na fila do pull.

### Limites conhecidos

- O banco local é por máquina e por usuário do Windows: quem tem sessão aberta
  no sistema operacional tem acesso aos dados da clínica naquele computador.
  Proteja a máquina com senha e disco criptografado (BitLocker).
- Sessão em cache permite abrir sem internet; ela é apagada no logout.

---

## 9. Música (Spotify e YouTube Music)

- O refresh token de cada conta fica num cookie httpOnly deste navegador
  (`ortus_musica_spotify` / `ortus_musica_youtube`, `SameSite=Lax`, `Secure`
  no site em produção; sem `Secure` em `127.0.0.1` no aplicativo). O
  JavaScript da página nunca o lê; só o servidor o troca por um access token
  de curta duração em `/api/musica/<provedor>/token`.
- A conexão usa OAuth com PKCE (S256) e `state` de uso único em cookie
  httpOnly de 10 minutos. No site, o `/retorno` só aceita o `state` que veio
  nesse cookie; no aplicativo (o navegador do sistema ou a janela do YouTube
  Music não tem os cookies da janela do Ortus) o state/PKCE fica na memória
  do servidor local até a volta.
- As rotas `/api/musica/*` pedem o login (menos o `/retorno`, público) e leem o cookie httpOnly do provedor; não expõem dado de
  clínica. No aplicativo quem responde é o servidor local, atrás do segredo da janela. `POST /usar` só troca qual provedor está
  ativo; `DELETE /sair` apaga só os cookies daquele navegador.
- No aplicativo, a janela do YouTube Music usa partição própria, sandbox,
  `contextIsolation`, sem Node, navegação só para domínios Google/YouTube e o
  login do Google é feito nela (UA e APIs de navegador são ajustados para o
  Google aceitar a janela). O refresh token só chega à janela do Ortus pelo
  servidor local, atrás do segredo da janela.
- As credenciais do app OAuth (`SPOTIFY_CLIENT_ID/SECRET`,
  `YOUTUBE_CLIENT_ID/SECRET`) ficam só no servidor (no desktop, em
  `userData/musica.env`, lido só para essas quatro chaves).
