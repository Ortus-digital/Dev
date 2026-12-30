# Ortus

Sistema de gestão para clínicas odontológicas (SaaS multi-tenant): agenda,
prontuário, odontograma, HOF, financeiro, relatórios, laboratório de próteses,
tarefas e comunicação com o paciente.

**Telas:** Next.js 16 · React 19 · TypeScript estrito · Tailwind CSS.
**API:** NestJS 12 · Postgres 16, com SQL escrito à mão (`pg`, sem ORM).
**Arquivos:** Cloudflare R2 ou o disco do servidor.

```
app/, components/, lib/   as telas
api/                      a API: um módulo por assunto, o SQL no serviço de cada um
banco/                    as tabelas e as regras de acesso
desktop/                  o aplicativo de Windows, que trabalha sem internet
deploy/                   publicar no servidor, e a tela de envios
```

---

## Começando

Precisa de Node 22 e de um Postgres 15 ou mais novo.

```bash
npm install && npm --prefix api install
cp .env.example .env.local   # veja abaixo
PG_ADMIN=postgresql://postgres:<senha>@127.0.0.1:5432/postgres SENHA_DONO=dono SENHA_API=api npm run db:instalar
npm --prefix api run dev     # a API, em 127.0.0.1:3510
npm run dev                  # as telas, em http://localhost:3000
```

Para só experimentar, com dados de exemplo e sem instalar Postgres, use o
[ambiente de teste](../_ambiente-teste/README.md): ele traz tudo.

### Variáveis de ambiente

| Variável | Obrigatória | Para quê |
|---|---|---|
| `DATABASE_URL` | sim | o Postgres, com o login da API |
| `ORTUS_JWT_SEGREDO` | sim | assina o login; 32 caracteres ou mais, ao acaso |
| `NEXT_PUBLIC_APP_URL` | sim em produção | endereço público: links de e-mail e de anamnese, retorno do pagamento, webhook, Google Agenda |
| `ORTUS_API_URL` / `API_PORT` | não | onde a API escuta (`http://127.0.0.1:3510`) |
| `CRON_SECRET` | sim em produção | protege as rotinas agendadas: lembretes, assinaturas, cópia de segurança, vigia e rotina rápida (401 sem ela) |
| `ORTUS_CHAVE_CIFRA` | sim para Integrações e Google Agenda | cifra as credenciais guardadas no banco; não troque depois de usar |
| `ORTUS_ARQUIVOS_PASTA` | sem o R2, sim | pasta das fotos e dos documentos |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET_PUBLICO` / `R2_BUCKET_PRIVADO` | não | arquivos e cópias de segurança no Cloudflare R2 |
| `RESEND_API_KEY` / `RESEND_FROM_EMAIL` | sim para e-mail | e-mail pela Resend; remetente de domínio verificado |
| `ALERTA_EMAILS` | não | quem recebe relatos e alertas (vazio = donos da plataforma) |
| `PAGAMENTO_PROVEDOR` / `MERCADOPAGO_ACCESS_TOKEN` / `MERCADOPAGO_WEBHOOK_SECRET` | sim para vender pela página (ou preencha em **Painel SaaS → Integrações**) | assinatura com Pix ou cartão (Mercado Pago Checkout Pro). As credenciais do painel, cifradas no banco, têm prioridade sobre as variáveis |
| `MERCADOPAGO_ACEITAR_TESTE` | só em homologação | `1` aceita pagamento de teste num servidor em modo produção; vazio em produção |
| `NEXT_PUBLIC_SUPORTE_WHATSAPP_1` / `_2` | sim para o suporte | números do suporte na Ajuda (só dígitos, com DDI) |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM` | não | lembrete da véspera por SMS |
| `NEXT_PUBLIC_WHATSAPP_ATIVO` | não | mantido por compatibilidade; a aba WhatsApp fica sempre visível |
| `WHATSAPP_GATEWAY_URL` / `WHATSAPP_GATEWAY_SECRET` / `WHATSAPP_GATEWAY_AUTOSTART` | não | legado do WhatsApp; no site o Baileys roda no auxiliar local — ver [`docs/WHATSAPP.md`](docs/WHATSAPP.md) |

O modelo completo, com comentários, está em [`.env.example`](.env.example).

**Branches:** trabalhe no `develop`. Cada push publica sozinho: `develop` em develop.ortus.digital, `staging` em
staging.ortus.digital e `main` em ortus.digital. Levar de uma à outra e voltar uma versão é na tela de envios,
https://envios.ortus.digital. Como funciona, e as cópias do banco: [`deploy/README.md`](deploy/README.md).
Segurança e modelo de acesso: [`docs/SEGURANCA.md`](docs/SEGURANCA.md).
Operação (saúde, vigia, cópia de segurança e custos): [`docs/OPERACAO.md`](docs/OPERACAO.md).

## Para quem conhecia a versão com Supabase

Desde 27/12/2026 o Ortus não usa mais Supabase nem Vercel.

| Antes | Agora |
|---|---|
| `supabase.from('x')` na tela | `dados.from('x')`, que serve também ao aplicativo sem internet; ou uma rota da API |
| `supabase.rpc('f')` | `api.post('/assunto/acao', …)`, com o SQL no serviço do assunto |
| rota em `app/api/…/route.ts` | módulo em `api/src/<assunto>`: o controller recebe, o service tem o SQL |
| `supabase.auth` | `login`, de `lib/login.ts` |
| policy e função no banco | continuam: são do Postgres, e a API roda cada pedido com a identidade da pessoa |
| SQL Editor do painel | mudança: migration em `banco/migrations` e `npm run db:pendentes`; consulta: `sudo -u postgres psql ortus` na VM |
| chaves do Supabase no `.env` | `DATABASE_URL` e `ORTUS_JWT_SEGREDO`, só na API |
| enviar ao `main` publica sozinho | também, em três ambientes: `develop`, `staging` e `main` ([`deploy/README.md`](deploy/README.md)) |

## Desktop (Windows)

Além do site, o Ortus roda como aplicativo instalável na clínica (Electron +
NSIS), com **banco local** e **WhatsApp embutido** (whatsapp-web.js), sincronizando
com a API do site quando há internet.

```bash
npm --prefix services/whatsapp ci
node scripts/desktop-chromium.mjs --atual
npm run desktop            # abre o shell em desenvolvimento
npm run desktop:teste      # testa a camada local (SQLite + outbox)
npm run desktop:build      # build standalone + config
npm run desktop:instalar   # gera o .exe (rodar no Windows/CI)
```

Documentação completa — arquitetura, sincronização, offline, segurança e roteiro
de teste: [`desktop/README.md`](desktop/README.md).
Passo a passo de instalação por sistema: [`docs/INSTALACAO.md`](docs/INSTALACAO.md).

## Scripts

```bash
npm run dev            # desenvolvimento
npm run build          # build de produção
npm run start          # servir o build
npm --prefix api run dev | build | start   # a API
npm run lint           # ESLint

npm run db:instalar    # cria o banco do zero
npm run db:pendentes   # migrations que faltam no banco (com `-- --aplicar`, aplica na ordem)
npm run db:conferir    # o que a atualização muda para alguém (só lê)
npm run db:migrate -- <arquivo>.sql   # aplica a próxima que falta; recusa repetir migration antiga
npm run conta          # cria o primeiro dono, ou um link de senha para quem ficou sem
npm run db:audit       # inventário de tabelas e regras de acesso
npm run db:inventory   # inventário detalhado (e-mails mascarados)
npm test               # suíte de segurança do banco (roda em transação e desfaz tudo)
npm run test:regras    # regras puras (dinheiro, datas, horário…) e o dinheiro no banco do aplicativo, sem servidor
npm run db:orfaos      # arquivos sem dono no R2 ou no disco: sem parâmetros só lista
npm run arquivos:r2    # leva os arquivos do servidor para o R2: sem parâmetros só conta
```

## Estrutura

```
app/                 as telas (App Router)
  agenda/            agenda (dia, semana, mês, lista, por profissional)
  pacientes/         lista e ficha do paciente (prontuário, HOF, odontograma)
  financeiro/        caixa, lançamentos, cobranças
  relatorios/        indicadores e comparativos
  proteses/          kanban de laboratório
  tarefas/           tarefas da equipe
  ajustes/equipe     equipe, permissões, horários e comissões
  ajustes/tratamentos catálogo de procedimentos e preços
  configuracoes/     preferências, unidades, integrações
  mensagens/         caixa de mensagens, notificações e convites
  super-admin/       painel SaaS (exclusivo dos donos da plataforma)
  api/               só o que o aplicativo de Windows atende no próprio computador

api/src/             a API
  banco/             a conexão: SQL como a pessoa (a RLS recorta) ou como o servidor
  login/             entrar, continuar dentro, sair, senha
  dados/             a porta das telas: ler e gravar tabelas (POST /api/dados)
  comum/             erros, limites, rotinas, registro de falhas
  <assunto>/         assinaturas, equipe, google, lembretes, arquivos, backup…

components/
  ui/                primitivos (Modal, CustomSelect, Tabs, Switch, ...)
  dashboard/         casca do app (sidebar, navegação mobile, troca de clínica)
  bento/             cartões e blocos do layout
  clinico/           odontograma e HOF
  landing/           site institucional

lib/                 regras de negócio e helpers das telas (a API usa os puros)
  api.ts, login.ts   falar com a API
  local/consulta.ts  dados.from(…): a API no site, o SQLite no aplicativo
banco/               base.sql e migrations: a fonte de verdade do banco
scripts/             auditoria, migrations, testes de RLS, mídia
deploy/              publicar, voltar, cópias do banco e a tela de envios
docs/                guias e documentação de segurança
```

## Banco de dados

As migrations em `banco/migrations/` são a fonte de verdade ([`banco/README.md`](banco/README.md)). Para ver o que
falta no banco e aplicar na ordem certa:

```bash
npm run db:pendentes
npm run db:pendentes -- --aplicar
```

Os testes de ponta a ponta e de tela ficam em [`../_ambiente-teste`](../_ambiente-teste/README.md)
e rodam sozinhos a cada envio às três branches (`.github/workflows/testes.yml`), assim que a
pasta `ortus/.github` for movida para a raiz do repositório.

Principais tabelas: `redes` → `clinicas` → `profissionais_clinicas` →
`profissionais`; dados clínicos em `pacientes`, `agendamentos`,
`paciente_tratamentos`, `paciente_anamneses`, `paciente_documentos`,
`paciente_evolucoes`, `paciente_debitos`; financeiro em `despesas`,
`comissoes_*`, `faturas`; configuração em `configuracoes_clinica`.

## Convenções

- **Multi-tenant:** todo dado é filtrado por `clinica_id` e a RLS reforça isso
  no banco. Nunca confie em um `clinica_id` vindo do cliente.
- **Permissões:** RBAC por módulo (`lib/modules.ts`) + nível de acesso
  (`admin` / `comum`) por clínica.
- **Multi-tenant no front:** use `useClinica()` para a clínica ativa e os
  helpers de `lib/clinicScoped.ts` para listas.
- **Tipagem:** TypeScript estrito, sem `any` novo.
- **UI:** Português do Brasil, PT-BR; mobile-first de verdade (reorganizar,
  não encolher); alvos de toque ≥ 44px.
- **SQL à mão, sem ORM:** o SQL fica no serviço do assunto, com `$1`, `$2`…; valor nunca entra no texto. O que é
  pedido por uma pessoa roda com a identidade dela: `banco.comoPessoa(pessoa, db => …)`.
- **Tela que também funciona sem internet** lê e grava por `dados.from(…)`; o resto é rota da API, por `api.post(…)`.
- **Ao gravar:** estado de carregamento, `disabled` durante o envio, e o erro na tela com `fraseDeErro`.
