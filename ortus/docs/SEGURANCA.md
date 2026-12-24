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

profissional (profissionais)     ← 1 por usuário do Supabase Auth (user_id)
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
| Storage | Os três buckets são privados; leitura só por caminho autorizado ou pelo proxy do Ortus | idem |
| APIs (`/api/*`) | Verificam o JWT do Supabase no servidor (`auth.getUser`) e revalidam o perfil com service role | `lib/chamadorApi.ts`, `lib/armazenamentoServidor.ts` |
| Proxy (antigo middleware) | Bloqueia rotas protegidas sem sessão e aplica o módulo do RBAC | `proxy.ts` (Next 16) |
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

## 3. Brechas encontradas e corrigidas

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

## 4. Storage

- Buckets: `arquivos_ortus` (10 MB/objeto), `avatars` (1 MB, só JPEG),
  `arquivos` (legado, vazio para o app).
- Upload passa por `/api/armazenamento` → valida caminho, tipo, tamanho,
  cota da clínica e do projeto, e devolve URL assinada ou URL do R2.
- Leitura privada: `/api/armazenamento/arquivo?caminho=...` (exige JWT e
  confere o vínculo com a clínica do paciente). Documento e foto de HOF pedem
  também o módulo Ficha do Paciente, na rota e no bucket.
- Ninguém apaga arquivo direto no bucket: só a rota do servidor, que confere a
  permissão e acerta a cota.
- Leitura pública: `/api/public/midia/...` serve **apenas** a logo da clínica
  (`clinicas/<id>/logo-<ts>.png|jpg|jpeg|webp`) e a foto do profissional
  (`avatares/<uid>/avatar.jpg`), no formato exato e em minúsculas; com R2,
  só o que está registrado em `armazenamento_objetos` (o resto é 404 sem
  consultar o Storage).
- Foto de paciente (`pacientes/<uuid>/avatar.jpg`), documento e foto de HOF
  ficam no bucket privado e só abrem por `/api/armazenamento/arquivo`
  (login + vínculo com a clínica). A ficha mostra a foto como objectURL
  (`hooks/useFotoPaciente.ts`), sem cache público. Fotos antigas que ainda
  estão no bucket público: `node scripts/mover-fotos-pacientes.mjs`
  (simulação) e depois `--aplicar`.
- O banco recusa documento que aponte para arquivo de outro paciente ou que
  leve conteúdo embutido que não seja imagem (`20261128_ajustes_finais`).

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
nem com nome fora do padrão, buckets privados, `anon` sem acesso a tabela nem a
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

Num Postgres de verdade, em 127.0.0.1 (as quatro recusam qualquer outro endereço),
na pasta `_ambiente-teste`:

| Comando | O que prova |
|---|---|
| `node montar-postgres.mjs` | todas as migrations num banco vazio, as novas duas vezes |
| `node concorrencia.mjs` | duas pessoas ao mesmo tempo, cada corrida 30 vezes: sem valor em dobro, sem perda e sem travar |
| `node dado-antigo.mjs` | banco com dado antigo e torto recebe as migrations sem falhar nem perder nada, e cada linha antiga continua editável |
| `node atualizacao.mjs` | o roteiro da seção 7.1 num banco que não nasceu do projeto: outros tipos de coluna, regra de acesso que sobrou, servidor que corta comando demorado, e os comandos que não deixam repetir migration antiga |

Rodam a cada envio, no Postgres 15 e no 17 (`.github/workflows/testes.yml`).

## 6. Variáveis de ambiente

A lista completa, com o que cada uma faz, está em [`.env.example`](../.env.example)
e na tabela do [`README.md`](../README.md). O que importa para a segurança:

- `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `CRON_SECRET`, `RESEND_API_KEY`,
  `MERCADOPAGO_*`, `TWILIO_*`, `R2_*` e `WHATSAPP_GATEWAY_SECRET` ficam só no
  servidor. O build do aplicativo desktop recusa qualquer uma delas.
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

## 7. Checklist de deploy

- [ ] Rodar as migrations em ordem (as de 14/11 na ordem abaixo; as demais pela data):
      `20261114_seguranca_total`,
      `20261114_agenda_partes`,
      `20261114_equipe_convites`,
      `20261114_saas_painel`,
      `20261114_saas_auditoria`,
      `20261114_saas_clinicas`,
      `20261114_agenda_preservar`,
      `20261115_normalizar_urls`,
      `20261117_desktop_sync`,
      `20261118_sync_multimaquina`,
      `20261119_offline_completo`,
      `20261120_armazenamento_usuario`,
      `20261121_seguranca_reforco`,
      `20261122_operacao`,
      `20261123_relatos`,
      `20261124_assinaturas`,
      `20261125_seguranca_revisao`,
      `20261126_painel_assinaturas`,
      `20261127_seguranca_rede`,
      `20261128_ajustes_finais`,
      `20261129_orcamentos`,
      `20261130_metas_vendas`,
      `20261201_conversas`,
      `20261202_chamadas`,
      `20261203_google_agenda`,
      `20261223_acesso`,
      `20261224_prontuario`,
      `20261225_dinheiro`,
      `20261226_agenda_e_indices`,
      `20261227_backup`.
      `npm run db:pendentes` diz quais faltam e, com `-- --aplicar`, aplica na ordem.
      Nunca cole migration antiga no SQL Editor: as anteriores à `20261223` recriam
      funções e policies sem as regras novas, e `npm run db:migrate` recusa repetir
      uma delas. Se já aconteceu, `npm run db:conferir` mostra o que sobrou, e
      `npm run db:migrate -- --de-novo 20261223_acesso.sql` conserta.
- [ ] `npm test` com 100% OK. Com `ORTUS_SUPER_ADMINS="email1,email2"` ela
      confere também que só os donos têm `is_super_admin`.
- [ ] `CRON_SECRET` definido no servidor e o agendador chamando as cinco rotinas
      (cópia de segurança, lembretes, assinaturas, vigia e a rápida: Google
      Agenda, aviso do suporte e cópia que parou no meio) — ver `docs/ORACLE.md`
      ou `vercel.json`.
- [ ] `ORTUS_CHAVE_CIFRA` definida no servidor (`openssl rand -hex 32`), só lá,
      e guardada fora da VM. Ela cifra o segredo do Google e os tokens dos
      profissionais: trocada ou perdida, a tela de Integrações pede o segredo de
      novo e cada profissional conecta o Google outra vez.
- [ ] Confirmar que `SUPABASE_SERVICE_ROLE_KEY` existe **apenas** no servidor.
- [ ] Conferir no painel do Supabase que os buckets estão privados.
- [ ] SMTP do Supabase Auth apontado para a Resend (confirmação de conta e
      redefinição de senha saem do mesmo domínio verificado).
- [ ] Webhook do Mercado Pago cadastrado com a assinatura secreta.
- [ ] Conferir que apenas os donos têm `is_super_admin = true`.

### 7.1 As cinco de 23 a 27/12, numa noite só

Fora do horário de atendimento, num computador com o código desta versão (com
`npm ci` já feito) e a `DATABASE_URL` de produção no `.env.local`. Os comandos rodam
na pasta `ortus`. Nesta ordem:

1. **Cópia completa do banco**, com `pg_dump` pela porta 5432 (a 6543 do Supabase não
   serve para ele). A de Database > Backups é automática, uma por dia e só em plano
   pago: se for contar com ela, veja a hora.
2. **`npm run db:conferir`**: só lê, e diz em frases o que vai mudar para alguém.
   PARE se resolve antes; REVISE se lê e decide. Ele escreve também o tipo de cada
   coluna criada no painel do Supabase: tipo que não foi testado sai com PARE. Com
   `-- --funcoes` mostra o texto das funções que só existem no banco: guarde.
3. **`npm run db:pendentes -- --aplicar`**: confere de novo, pede o nome do projeto
   (o que ele escreve na primeira linha, tirado da `DATABASE_URL`) e aplica as cinco
   em sequência. Num banco pequeno leva segundos; num grande, a terceira e a quarta
   podem levar um minuto cada, com o site esperando. Cada uma é uma transação: a que
   falha não deixa nada pela metade, e rodar de novo continua dali. Tabela em uso faz
   a migration desistir em 15 segundos, e a internet pode cair: espere um minuto e
   rode de novo.
4. **Publicar o site logo em seguida**, com as cinco no banco: sem a `20261225`, o
   site novo deixa de lançar comissão. Parou no meio e não dá para resolver na hora?
   Não publique: veja a seção 7.2.
5. **`npm run test:rls`** e **`npm run test:banco -- --copia`**, com 100% OK, e uma
   volta por Início, Agenda, Ficha, Financeiro e Equipe com uma conta de cada cargo.
   Cada comando leva de 5 a 10 minutos pela internet, e só escreve no fim.
6. **Aplicativo 0.2.0.** Na manhã seguinte, antes de abrir a clínica, nos computadores
   de quem usa o Financeiro e de quem manda WhatsApp; nos outros, na mesma semana.
   Antes de atualizar cada um, abrir Sincronização e resolver o que estiver parado.
   Depois, é lá que aparece a versão: computador que não mostra versão nenhuma ainda
   está na 0.1.0.

| Combinação | O que a pessoa vê |
|---|---|
| Banco novo, site antigo | Grava certo. Tela sem o módulo abre vazia, e algumas recusas parecem ter dado certo. Financeiro, Início e Relatórios somam errado (veja abaixo) |
| Banco antigo, site novo | Marcar consulta grava. O que depende da atualização é recusado inteiro, com a frase "O banco de dados ainda não recebeu a atualização que esta tela usa" |
| Banco novo, aplicativo 0.1.0 | Continua sincronizando. O que ele não pode mudar aparece em Sincronização. Financeiro, Início e Relatórios somam errado (veja abaixo). A ficha do paciente ainda é reenviada inteira e pode voltar ao que estava no computador: o que saiu fica em Histórico |

**Não feche o caixa nem cobre paciente por uma versão antiga.** O aplicativo 0.1.0 e
o site antigo mostram a consulta recebida em parte como recebida inteira, escondem
o que falta e não descontam a taxa do cartão. O dado está certo no banco: quem erra
é a tela. A conta certa está no Financeiro do site novo.

O que as clínicas vão notar, e convém avisar antes:

- O recebimento passa para o dia do pagamento, e a inadimplência passa a contar o
  débito de orçamento. Mês fechado pode mostrar outro valor.
- Clínica do Acre, Amazonas, Mato Grosso, Mato Grosso do Sul, Rondônia ou Roraima
  que ainda estava no horário de Brasília passa para o de lá: o lembrete diz ao
  paciente a hora certa. Nenhuma consulta muda. O `db:conferir` lista quais são.

### 7.2 Se algo der errado

- **Volte o site, não o banco.** O site anterior funciona sobre o banco novo. Ele
  só não oferece encaixar, cancelar evolução, nem desfazer recebimento de consulta
  ou de débito: o banco recusa com a frase, e nada se perde. Enquanto ele estiver no
  ar, **não feche o caixa nele**: Financeiro, Início e Relatórios contam a consulta
  recebida em parte como inteira e escondem o que falta (seção 7.1). A conta certa
  volta com o site novo.
- **A atualização parou no meio e a noite acabou.** Abra a clínica com o site antigo:
  ele trabalha com as que já entraram. Publique o novo só com as cinco no banco.
- Voltar o banco é restaurar a cópia do passo 1, e perde o que foi gravado depois
  dela. Só se dado estiver sendo perdido.
- **Se uma regra atrapalhar**, dá para afrouxar só ela no SQL Editor, sem mexer em dado:

  ```sql
  -- exemplo: qualquer pessoa da clínica volta a apagar consulta
  DROP POLICY agendamentos_delete ON public.agendamentos;
  CREATE POLICY agendamentos_delete ON public.agendamentos FOR DELETE TO authenticated
      USING (clinica_id = ANY (ARRAY(SELECT public.clinicas_da_pessoa())));
  -- exemplo: desligar e religar a conferência de horário
  ALTER TABLE public.agendamentos DISABLE TRIGGER trg_agendamentos_conferir_horario;
  ALTER TABLE public.agendamentos ENABLE TRIGGER trg_agendamentos_conferir_horario;
  ```

- **Google Agenda lento no começo**: as consultas futuras que tinham 60 minutos
  por padrão passam ao intervalo do profissional e são reenviadas. Acompanhe com
  `SELECT count(*) FROM public.google_fila;`.
- **Paciente apagado por engano**: Configurações > Backup, com a conta do dono. A
  devolução só recoloca o que falta, liga de novo o que ficou solto (o débito ao
  tratamento, o pedido de prótese ao paciente), e a prévia mostra o que voltaria. As
  duas seguram, enquanto rodam, as tabelas que recebem linhas: faça fora do horário.
  Clínica devolvida volta sem cobrança automática: quem liga de novo é o dono.
- **Pessoa que saiu continua com a tela aberta em outro aparelho.** O banco já não
  entrega nada: ela vê listas vazias até a sessão vencer.

### 7.3 Depois que todos os computadores estiverem na 0.2.0

Estes passos esperam porque o site antigo e o aplicativo 0.1.0 pedem a linha inteira
dessas tabelas, e parariam. Para saber se alguém ainda usa um deles: Supabase >
Logs > API Gateway, procure pedidos a `profissionais` com `select=*`. Só as versões
antigas pedem assim. Uma semana sem nenhum, com o site novo no ar, e pode seguir.

**1. Dados pessoais da equipe só pelo servidor.** O banco passa a entregar às telas
só as colunas da equipe que elas usam. No SQL Editor:

```sql
BEGIN;
REVOKE SELECT ON TABLE public.profissionais FROM authenticated;
GRANT SELECT (id, user_id, nome, cargo, foto_url, nivel_acesso, ativo, is_super_admin,
              precisa_trocar_senha, conselho, cro, created_at, updated_at)
    ON TABLE public.profissionais TO authenticated;
COMMIT;
```

Confira com `npm test` e abrindo Equipe e Perfil. Se alguma tela reclamar, volte com
`GRANT SELECT ON TABLE public.profissionais TO authenticated;`. Daí em diante, tela que
precisar de outra coluna da equipe precisa também do `GRANT SELECT (coluna)` numa
migration.

**2. Ficha clínica só para quem tem o módulo.** A ficha passa a ter um registro
próprio, separado do cadastro, lido só por quem tem o módulo Ficha do Paciente. Não
é um comando: muda tabela, telas e aplicativo, e é trabalho da próxima versão.

---

## 8. Ortus Desktop (.exe)

O aplicativo Windows roda na máquina da clínica com banco local. O modelo de
segurança muda de "tudo na nuvem" para "dado na máquina + backup na nuvem".

### O que o instalador **não** leva

| Segredo | Por quê |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | ignora RLS; com ela, um .exe extraído daria acesso total |
| `DATABASE_URL` | conexão direta ao Postgres |
| `.env.local` | arquivo de desenvolvimento |
| `CRON_SECRET`, `RESEND_API_KEY`, `TWILIO_*` | rotinas do servidor do site |

`scripts/desktop-config.mjs` decodifica o JWT da chave e **recusa o build** se
a chave for `service_role`. Só a chave anônima (pública, a mesma do navegador)
vai em `resources/config.json`.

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

- Usa o **JWT do usuário** logado: toda escrita passa pelas policies, com o
  módulo de quem está logado no aplicativo. O que o banco recusa fica em
  Sincronização, com a frase, e não segura o resto.
- `acesso_do_aplicativo()` diz quais clínicas e módulos a pessoa tem. Quando o
  acesso muda, o aplicativo se ajusta.
- Onde o gateway antes gravava com service role, agora grava no SQLite e o
  sincronizador envia com o token do usuário.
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
- As rotas `/api/musica/*` (menos o `/retorno`, público) dependem do cookie
  de sessão do proxy e do cookie httpOnly do provedor; não expõem dado de
  clínica. `POST /usar` só troca qual provedor está ativo; `DELETE /sair`
  apaga só os cookies daquele navegador.
- No aplicativo, a janela do YouTube Music usa partição própria, sandbox,
  `contextIsolation`, sem Node, navegação só para domínios Google/YouTube e o
  login do Google é feito nela (UA e APIs de navegador são ajustados para o
  Google aceitar a janela). O refresh token só chega à janela do Ortus pelo
  servidor local, atrás do segredo da janela.
- As credenciais do app OAuth (`SPOTIFY_CLIENT_ID/SECRET`,
  `YOUTUBE_CLIENT_ID/SECRET`) ficam só no servidor (no desktop, em
  `userData/musica.env`, lido só para essas quatro chaves).
