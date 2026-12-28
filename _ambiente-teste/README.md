# Ambiente de teste do Ortus

Tudo roda em 127.0.0.1, com a API de verdade (`ortus/api`) num Postgres de
verdade, só deste computador. O `servidor.mjs` sobe os dois e imita o que é de
fora: a Resend, o R2, o Mercado Pago e o Google (OAuth e Agenda). O banco é
refeito a cada início, com `ortus/banco/base.sql`, todas as migrations e as
contas de exemplo do `seed.mjs`. Nada daqui fala com serviço externo nem com o
banco real.

## Subir

```bash
npm --prefix ortus ci && npm --prefix ortus/api ci && npm --prefix _ambiente-teste ci   # só na primeira vez
npm --prefix ortus/api run build      # a cada mudança na API
cd _ambiente-teste
bash reiniciar.sh      # serviços de mentira em :54321, API em :3510 e Postgres em :54322; grava env.gerado
node dev.mjs           # o Ortus em http://localhost:3000, apontando para cá
```

O Postgres vem com as dependências (`embedded-postgres`); `PG_BIN` usa um já
instalado. Os dados ficam em `.pg/`, que pode ser apagada. `bash parar.sh 54321
3510` desliga os serviços e `node postgres.mjs descer`, o banco. As variáveis do
`dev.mjs` vão pelo ambiente do processo e vencem qualquer `.env.local`.

Contas de exemplo (senha `Teste@1234`):

| E-mail | Papel |
|---|---|
| `gabriel@ortus.test`, `juliano@ortus.test` | donos da plataforma (Painel SaaS) |
| `ana.admin@maissorriso.test` | administradora da Mais Sorriso |
| `bia.recepcao@maissorriso.test` | recepção da Mais Sorriso |
| `caio.admin@bemestar.test` | administrador da Bem Estar |
| `dani.dentista@bemestar.test` | dentista da Bem Estar |
| `fabi.financeiro@maissorriso.test` | Financeiro na matriz e só Agenda na filial: confere módulo por unidade e "Todas as clínicas" |
| `rui.restrito@maissorriso.test` | conta com vínculo e nenhum módulo ligado |

## Testes

Com o ambiente no ar. Os de ponta a ponta e o `paginas.mjs` precisam também
do `node dev.mjs`.

| Comando | O que confere |
|---|---|
| `cd ortus && DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/ortus npm test` | permissões (`testar-rls.mjs`) e regras do banco (`testar-regras-banco.mjs`: dinheiro, comissão, prontuário, horário, cópia), tudo em ROLLBACK |
| `node e2e-login.mjs` | entrar, continuar dentro, sair, trocar e esquecer a senha, chave usada duas vezes, limites |
| `node e2e-dados.mjs` | a porta de dados das telas (`POST /api/dados`): ler, gravar, filtrar, juntar tabelas, e o que ela recusa |
| `node e2e-assinatura.mjs` | compra → provedor → webhook → conta → atraso → modo de consulta → pagamento |
| `node e2e-integracoes-pagamento.mjs` | credenciais do Mercado Pago no Painel SaaS → Integrações (cifradas, prioridade sobre o ambiente) e o checkout usando-as |
| `node e2e-email.mjs` | e-mails de convite e a rota da anamnese |
| `node e2e-senha.mjs` | "Esqueci a senha" do pedido até entrar com a senha nova |
| `node e2e-orcamentos.mjs` | orçamentos, funil e oportunidades |
| `node e2e-agenda.mjs` | marcar, encaixar, reabrir e excluir como cada pessoa; busca e lista de pacientes acima de mil; tarefas, laboratório e tratamentos |
| `node e2e-acesso.mjs` | equipe: quem pode cadastrar, limite por hora, tudo ou nada, mudar o acesso de alguém e tirar da equipe |
| `node e2e-dono.mjs` | painel do dono: criar clínica com cobrança, acessos, faturas, unidades e suporte |
| `node aplicativo-pacote.mjs` | o servidor que vai no instalador, entre a janela e a API (depois de `npm run desktop:build`) |
| `node aplicativo-banco.mjs` | o motor de sincronização do aplicativo e as funções das telas contra a API e o banco |
| `node e2e-conversas.mjs` | conversas da equipe e chat com o suporte |
| `node e2e-chamadas.mjs` | chamada na TV |
| `node e2e-anamnese.mjs` | anamnese por link: quem gera, prazo, uso único, o que a página mostra e o que entra na ficha |
| `node e2e-prontuario.mjs` | gravar só o que mudou na ficha, e as versões de um registro |
| `node e2e-cobrancas.mjs` | receber, parcelar, consulta que vira débito e aprovação desfeita, com as recusas que a tela usa |
| `node e2e-arquivos.mjs` | fotos, documentos e logotipos no R2 e no disco: quem pode, o que é recusado, trocar, cotas e limpeza |
| `node e2e-operacao.mjs` | saúde, vigia e alertas, relatos e cópias por clínica (tirar, baixar, devolver, retomar) |
| `node e2e-whatsapp.mjs` | quem pode o quê na rota, e o serviço com o Postgres de verdade |
| `node e2e-google.mjs` | Google Agenda e a tela de Integrações |
| `node e2e-lembretes.mjs` | lembretes de consulta: passadas ao mesmo tempo, consulta que muda no instante do envio, o fuso de cada clínica e quem fica de fora |
| `node e2e-musica.mjs` | Música (Spotify/YouTube): rotas protegidas, PKCE/state em cookie httpOnly e volta sem cookie não conclui |
| `node paginas.mjs` | todas as páginas abrem, para visitante e para quem está logado |
| `node fumaca.mjs` | fumaça rápida: login, leitura por pessoa, gravação e painel |
| `node telas.mjs [grupo]` | abre um navegador de verdade e faz o que a pessoa faz. Cada assunto tem o seu arquivo `telas-<assunto>.mjs`. O grupo que falha roda de novo no fim, sozinho, e só reprova se falhar outra vez; as linhas `REPETE` dizem o que tropeçou |
| `node bateria.mjs` | todas as de ponta a ponta, `paginas.mjs` e `telas.mjs`, uma por vez, com placar no fim |
| `node build.mjs` | `next build` de produção com variáveis de mentira |
| `cd ortus && npm run test:regras` | regras puras (dinheiro, datas, horário…) e o dinheiro no banco do aplicativo, sem servidor |

Os que apagam e refazem um banco só rodam em 127.0.0.1, com o superusuário `postgres` de um servidor de teste
(`DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/ortus_prova`):

| Comando | O que confere |
|---|---|
| `node montar-postgres.mjs` | base, todas as migrations (as novas duas vezes) e o seed |
| `node concorrencia.mjs` | duas pessoas ao mesmo tempo: mesmo horário, mesmo débito, mesma ficha, mesma aprovação |
| `node dado-antigo.mjs` | banco com dado antigo e bagunçado recebe as migrations novas sem falhar nem perder nada |
| `node atualizacao.mjs` | o roteiro da atualização num banco com outros tipos de coluna, regra de acesso que sobrou e dado antigo; os comandos não deixam repetir migration antiga |

## Testar o que vai ao ar

`dev.mjs` compila página por página. Para testar o build de produção contra
estes serviços falsos:

```bash
node producao.mjs build
node producao.mjs start      # http://localhost:3000
```

É assim que a conferência automática do GitHub roda
(`.github/workflows/testes.yml`): tipos, lint, regras, banco, aplicativo e telas
a cada envio ao `main`. Os testes de tela usam o Chrome ou o Edge do
computador; se ele estiver em outro lugar, informe em `NAVEGADOR`.

## Controles de teste

- `http://127.0.0.1:54321/_teste/emails`: e-mails enviados (DELETE limpa).
- `POST /_teste/sql`: SQL direto no banco (usado pelos testes).
- `/_teste/resend-falha?ligar=1`: a Resend falsa passa a recusar tudo. `&modo=ritmo` responde "espere 1 s", `&modo=cota` responde que o limite do dia acabou, e `&cabem=3` deixa passar três antes.
- `/_teste/atraso?ms=1500`: internet lenta, toda leitura e gravação de dados espera esse tempo (`ms=0` desliga).
- `/google/_teste/estado` (`DELETE` limpa contas, tokens e eventos), `/google/_teste/falha?ligar=1` e `POST /google/_teste/externo`: o Google falso.

No Google falso, só Client ID que começa com `teste-` funciona; o seed já liga a
integração com `teste-ortus`.

## Utilitários

- `node psql.mjs "SQL" [--como email]`: consulta no Postgres local, se quiser como uma das contas; desfaz tudo no fim.
- `node postgres.mjs subir | descer | estado | banco [nome]`: o Postgres de teste.

## Demonstração pública

`vps/` tem o que só a demonstração usa: os serviços de mentira e as contas de
exemplo com outra senha. Ela é publicada pelo mesmo comando do oficial
(`ortus/deploy`). Veja `vps/README.md`; `fumaca-demo.mjs` confere no ar.

Ficam fora do repositório (`.gitignore`): `env.gerado` (chaves do ambiente,
geradas ao subir), `.pg/`, logs, `node_modules`, `edicoes/` e a senha da demonstração
(`vps/acesso-demo.txt`, `vps/senha-demo.txt`).
