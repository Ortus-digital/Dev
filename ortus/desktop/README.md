# Ortus Desktop

Aplicativo Windows (Electron + NSIS) que roda o Ortus na máquina da clínica,
com banco local e WhatsApp embutido. O site continua existindo, com os mesmos
dados: o desktop é uma camada em volta do produto atual, não um sistema novo.

---

## Como funciona

```
┌───────────────────────── Ortus.exe (Electron) ─────────────────────────┐
│                                                                        │
│  janela (Chromium)  ──►  http://127.0.0.1:<porta next>                 │
│   + cabeçalho x-ortus-janela │                                         │
│     (só o processo principal │  Next local (filho, ELECTRON_RUN_AS_NODE)│
│      conhece o valor)        ├── /api/local/*      (dados do desktop)   │
│                              ├── /api/whatsapp ──► 127.0.0.1:<whatsapp>│
│                              └── o resto de /api ──► API do site       │
│                                                          │             │
│  processo principal ───────────────────────────────┐     │             │
│   • SQLite  userData/ortus.db                      │     ▼             │
│   • API de dados 127.0.0.1:<db>  ◄─────────────────┼── server.mjs       │
│   • motor de sincronização (outbox ⇄ nuvem)        │   (whatsapp-web.js)│
│   • fila de arquivos (documentos, fotos ⇄ site)    │                    │
│   • login (só ele renova), segredos, logs          │                    │
└────────────────────────────────────────────────────┼────────────────────┘
                                                     │ https, com o login da pessoa
                                                     ▼
                                     API do site (dados, login, arquivos, links)
```

Três processos, todos em `127.0.0.1`:

| Processo | Responsabilidade |
|---|---|
| **principal** (Electron) | dono do SQLite, do login, do motor de sincronização, da fila de arquivos, dos segredos e da API de dados |
| **Next local** | serve a interface e as rotas do que mora no computador; as outras ele repassa à API do site |
| **WhatsApp** | `services/whatsapp/server.mjs` (whatsapp-web.js + LocalAuth + Puppeteer) |

O SQLite pertence a **um** processo de propósito: um módulo nativo em dois
processos geraria conflito de escrita e cache divergente. Por isso o Next e o
WhatsApp falam com a API de dados (HTTP + segredo) em vez de abrir o arquivo.

O que cada arquivo de `desktop/lib/` faz:

| Arquivo | Assunto |
|---|---|
| `sqlite.cjs`, `esquema.cjs` | banco local, espelho das tabelas da nuvem e fila de envio |
| `mescla.cjs` | juntar edições feitas em lugares diferentes (só funções puras) |
| `nuvem.cjs` | a conversa com a API do site: endereço, login em cada pedido, prazo, relógio e erros. Ninguém mais fala com ela |
| `sync.cjs` | motor de sincronização |
| `login.cjs` | o login deste computador: guardar, renovar e encerrar |
| `arquivos.cjs` | documentos, fotos e logo entre o computador e o site |
| `reservaWhatsapp.cjs`, `whatsapp.cjs` | reserva de mensagem na nuvem e processo do WhatsApp |
| `dbApi.cjs` | API de dados, para o Next local e o WhatsApp |
| `nextServer.cjs`, `porta.cjs`, `filhos.cjs` | servidor local (volta sozinho se cair), porta da janela e processos que sobraram da última vez |
| `versao.cjs` | aviso de versão nova |

---

## Desenvolvimento

```bash
npm install
npm --prefix services/whatsapp ci          # whatsapp-web.js + puppeteer
node scripts/desktop-chromium.mjs --atual  # Chromium local para o Puppeteer
npm run desktop                            # abre o shell
npm run desktop:teste                      # testes do desktop (sem abrir janela)
```

> **Atenção:** se a variável `ELECTRON_RUN_AS_NODE` estiver definida no seu
> terminal (comum em IDEs/CI), o Electron roda como Node puro e o app não
> abre. Use `env -u ELECTRON_RUN_AS_NODE npm run desktop`.

Em desenvolvimento os dados ficam em
`~/Library/Application Support/OrtusDesktopDev` (macOS) ou
`%APPDATA%\OrtusDesktopDev` (Windows) — separado de uma instalação real.

---

## Gerar o instalador

O mesmo código gera instalador para **Windows, macOS e Linux** — cada sistema
empacota o seu (o binário do Electron e o Chromium são por plataforma).

| Sistema | Comando | Saída |
|---|---|---|
| Windows x64 | `npm run desktop:win` | `dist-desktop/Ortus-Setup-<versão>.exe` (NSIS) |
| macOS (arm64 + x64) | `npm run desktop:mac` | `dist-desktop/Ortus-<versão>-<arch>.dmg` e `.zip` |
| Linux x64 | `npm run desktop:linux` | `dist-desktop/Ortus-<versão>-x64.AppImage` e `.deb` |

> O **.exe do Windows precisa ser gerado no Windows ou no CI**. O macOS só
> consegue montar NSIS com wine instalado. Para os outros dois, rode no
> próprio sistema.

### Passo a passo (no sistema alvo)

```bash
# 1. o endereço do site: é com ele que o aplicativo fala
export NEXT_PUBLIC_APP_URL=https://ENDERECO_DO_SITE   # obrigatória, com https
export NEXT_PUBLIC_SUPORTE_WHATSAPP_1=...             # opcional: o contato do suporte, como no site

# 2. dependências do WhatsApp e Chromium da plataforma
npm --prefix services/whatsapp ci
node scripts/desktop-chromium.mjs            # baixa o Chrome desta máquina
#    (para empacotar Windows a partir do macOS: --plataforma=win64)

# 3 + 4. build do Next (standalone) + config.json + verificação de segredos,
#        e o instalador (Windows: veja "Assinatura digital" logo abaixo)
ORTUS_ASSINATURA=nenhuma npm run desktop:win  # teste local, sem assinatura, declarado
npm run desktop:instalar                     # empacota para o sistema atual
```

No PowerShell a variável vai antes, em outra instrução:
`$env:ORTUS_ASSINATURA = 'nenhuma'; npm run desktop:win`. Só o build, sem
instalador: `npm run desktop:build`.

`npm run desktop:build` faz, nesta ordem: gera `desktop/config.json`, roda o
`next build` com o ambiente saneado, copia `public/` e `.next/static` para o
standalone, tira dele as cópias de `.env` e confere a pasta com o verificador
de segredos. Qualquer etapa que falhe para o build.

**Assinatura no macOS:** sem isso o sistema encerra o app na abertura, mesmo
sem Gatekeeper. O `desktop/afterpack.cjs` assina ad-hoc automaticamente a cada
build. Para distribuir fora da clínica é preciso conta Apple Developer
(Developer ID + notarização); aí basta definir `CSC_LINK`/`CSC_KEY_PASSWORD` e
a assinatura ad-hoc deixa de ser usada.

**Empacotamento — armadilhas já tratadas:** o matcher do electron-builder
ignora `node_modules` quando copia uma pasta inteira, então o Next standalone e
o serviço do WhatsApp entram em entradas separadas de `extraResources`; e o
extrator do Puppeteer às vezes deixa o `.app` do Chromium incompleto — o
`desktop-chromium.mjs` valida e refaz a extração com `ditto`/`unzip`/`tar`.

### O que entra no .exe

| Caminho | Conteúdo |
|---|---|
| `resources/app/` | servidor Next autocontido (`output: 'standalone'`) |
| `resources/whatsapp/` | `server.mjs` + `node_modules` (whatsapp-web.js, qrcode) |
| `resources/chromium/` | Chrome for Testing do Puppeteer |
| `resources/config.json` | o endereço do site publicado, e só ele |
| `app.asar` | shell Electron + `better-sqlite3` (binários NAPI por plataforma) |

### O que **não** entra — e não pode entrar

A API, nenhum segredo dela e nenhum arquivo `.env*` (os de exemplo,
`.env.example`, não contam):

- `DATABASE_URL`, `ORTUS_JWT_SEGREDO`, `CRON_SECRET`, `ORTUS_CHAVE_CIFRA`,
  `RESEND_API_KEY`, `WHATSAPP_GATEWAY_SECRET`, `SPOTIFY_CLIENT_SECRET`,
  `YOUTUBE_CLIENT_SECRET`
- tudo que começa com `TWILIO_`, `R2_` e `MERCADOPAGO_`
- os segredos da assinatura (`CSC_*`, `WIN_CSC_*`, `AZURE_CLIENT_SECRET`…) e
  `GH_TOKEN`/`GITHUB_TOKEN`

Três barreiras, cada uma com teste em `npm run desktop:teste`:

1. **`scripts/desktop-config.mjs`** grava o endereço do site e mais nada, e só
   aceita `https`: o login e a ficha dos pacientes passam por ele. O aplicativo
   confere o mesmo ao abrir.
2. **Ambiente saneado no `next build`** (`ambienteDoBuild`, em
   `scripts/desktop-verificar.mjs`): passam só as variáveis do sistema, de
   rede (proxy e certificado) e as `NEXT_PUBLIC_*`. Os nomes que não são
   públicos e estão nos `.env*` da raiz entram **vazios**, e o Next não
   sobrescreve variável que já existe — o valor do arquivo nunca é carregado.
   Máquina de build com exigência própria: `ORTUS_BUILD_ENV_EXTRA=NOME1,NOME2`
   (nome proibido não passa nem por aí).
3. **Verificador** (`scripts/desktop-verificar.mjs`): procura arquivos `.env*`
   (soltos ou dentro do `app.asar`), os **valores** das variáveis proibidas
   presentes no ambiente ou nos `.env*` de quem faz o build e qualquer
   conexão do Postgres com senha. O relatório mostra só o nome da variável e o arquivo, nunca o
   valor. Roda duas vezes: no fim do `desktop:build` (sobre o standalone, a
   pasta `desktop/` e o serviço do WhatsApp) e no `desktop/afterpack.cjs`
   (sobre a pasta final do aplicativo, antes de o instalador ser montado).
   Achou alguma coisa, o build para. Para rodar à mão:
   `node scripts/desktop-verificar.mjs [pasta ...]`.

O que o Next 16 faz por conta própria, conferido no código instalado:

- com `output: 'standalone'`, o `next build` **copia `.env` e `.env.production`
  da raiz para dentro de `.next/standalone`** (`writeStandaloneDirectory`, em
  `node_modules/next/dist/build/index.js`), e o servidor autocontido os lê ao
  subir. O `desktop:build` apaga essas cópias e o verificador confere.
  `.env.local` não é copiado;
- valor sem o prefixo `NEXT_PUBLIC_` não vai para o JavaScript do navegador,
  mas pode ficar gravado no que o build gera no servidor: páginas renderizadas
  durante o build (HTML e RSC em `.next/server`) que leiam a variável, e a
  chave `env` do `next.config` (o `next.config.ts` do Ortus não a usa). Por
  isso o build roda com o ambiente saneado.

---

## Assinatura digital (Windows)

**Sem assinatura** o Windows mostra *"O Windows protegeu o seu PC"* e
*Fornecedor desconhecido*; a pessoa precisa clicar em **Mais informações →
Executar assim mesmo**, e antivírus corporativo pode bloquear o arquivo.
Serve para teste, não para distribuir.

**Com assinatura** o nome da empresa aparece como fornecedor verificado e
qualquer alteração no arquivo quebra a assinatura. Mas a assinatura **não
some com o SmartScreen na hora**: o aviso depende da reputação, que se forma
com o volume de instalações sem denúncia ao longo de semanas, e é preciso
assinar todas as versões com a mesma identidade para não recomeçar. A Microsoft
deixou, em 2024, de dar reputação imediata ao certificado EV — hoje OV, EV e
Trusted Signing começam do mesmo jeito. Confira a página atual da Microsoft
sobre reputação do SmartScreen antes de comprar.

### As duas opções

| | Certificado de assinatura de código (OV ou EV) | Azure Trusted Signing |
|---|---|---|
| Quem emite | autoridade certificadora (Sectigo, DigiCert, GlobalSign, SSL.com…), direto ou por revenda no Brasil | Microsoft, dentro de uma assinatura do Azure |
| Custo aproximado | OV: US$ 200 a 400 por ano; EV: US$ 300 a 700 por ano (preço de revenda varia; o token entra no pacote ou é cobrado à parte) | US$ 9,99 por mês no plano básico (5.000 assinaturas); US$ 99,99 no premium |
| Validação | da empresa (CNPJ e documentos); EV é mais rigorosa | da empresa, pela Microsoft |
| Onde fica a chave | desde junho de 2023 só em hardware (token USB ou HSM na nuvem da autoridade): certificado novo **não vem mais como arquivo .pfx** | na Microsoft; o certificado tem validade curta e é renovado sozinho |
| Roda no GitHub Actions? | só com `.pfx` antigo ou exportável; com token, o build tem de rodar no Windows onde o token está espetado (o computador do responsável ou um runner próprio) | sim, com uma credencial de aplicativo do Azure (service principal) |
| Cuidado | o PIN do token é pedido na assinatura | a validação de identidade pública foi aberta só para empresas de alguns países (Estados Unidos, Canadá, União Europeia e Reino Unido, com 3 anos de existência); na última conferência o Brasil não estava na lista — confirme antes de contar com ela |
| SmartScreen | reputação construída com o tempo | reputação construída com o tempo |

Para uma empresa brasileira, o caminho que funciona hoje costuma ser o
**certificado OV em token**, assinando na máquina Windows onde o token está.

### Como ligar

A configuração mora em `desktop/assinatura.cjs`, que o
`desktop/electron-builder.yml` herda (`extends`). Ela é calculada na hora do
build, a partir do ambiente: nenhum certificado, senha ou conta fica no
repositório.

| Variável | Para quê |
|---|---|
| `ORTUS_ASSINATURA` | `certificado`, `azure` ou `nenhuma` |
| `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` | certificado em arquivo `.pfx` (caminho ou base64) e a senha dele |
| `ORTUS_ASSINATURA_SUJEITO` ou `ORTUS_ASSINATURA_SHA1` | certificado em token ou no repositório de certificados do Windows (nome do titular ou impressão digital) |
| `ORTUS_ASSINATURA_CARIMBO` | servidor de carimbo de tempo RFC 3161 (opcional; sem ela vale o padrão do electron-builder) |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | credencial do aplicativo no Azure |
| `ORTUS_AZURE_ENDPOINT`, `ORTUS_AZURE_CONTA`, `ORTUS_AZURE_PERFIL`, `ORTUS_AZURE_PUBLICADOR` | endpoint da região, conta de assinatura, perfil de certificado e nome do publicador |

- **No GitHub Actions** (`.github/workflows/desktop-windows.yml`, na raiz do
  repositório): variável do
  repositório `ORTUS_ASSINATURA`; segredos `WIN_CSC_LINK`,
  `WIN_CSC_KEY_PASSWORD`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`,
  `AZURE_CLIENT_SECRET`; variáveis `ORTUS_AZURE_*`. Ao rodar à mão, a entrada
  *assinatura* troca a variável do repositório. Os segredos de assinatura só
  existem no passo que monta o instalador, e o artefato sem assinatura sai com
  o nome `ortus-desktop-windows-SEM-ASSINATURA`.
- **Na sua máquina**: as mesmas variáveis no terminal ou no arquivo
  `electron-builder.env` na raiz (o electron-builder carrega sozinho e não o
  empacota). Esse arquivo **não pode ir para o repositório**. Com token USB:
  `ORTUS_ASSINATURA=certificado ORTUS_ASSINATURA_SUJEITO="Nome da Empresa" npm run desktop:win`.

### O que acontece em cada caso

| `ORTUS_ASSINATURA` | Ambiente | Resultado |
|---|---|---|
| vazia | nenhum dado de assinatura | instalador **sem assinatura**, com aviso no terminal |
| vazia | todos os dados de uma opção | assina, e a assinatura passa a ser obrigatória |
| vazia | metade dos dados (ex.: `.pfx` sem senha) | o build **para** e lista o que falta |
| `nenhuma` | qualquer | sem assinatura, de propósito (nem com certificado no ambiente) |
| `certificado` ou `azure` | falta algum dado | o build **para antes de compilar**, com o nome de cada variável que falta |
| `certificado` ou `azure` | completo | assina; `forceCodeSigning` faz o build falhar se um arquivo ficar sem assinar, e no fim o `.exe` é conferido com `Get-AuthenticodeSignature` — estado diferente de `Valid` derruba o build |

Conferir à mão: botão direito no `.exe` → **Propriedades → Assinaturas
Digitais**, ou `Get-AuthenticodeSignature .\Ortus-Setup-<versão>.exe` no
PowerShell.

---

## Lançar uma versão

Ordem: **banco e site, depois o aplicativo**. O aplicativo novo com o banco
antigo espera (ver "Sincronização"), mas a API precisa estar no ar com as rotas
que ele usa.

1. Em `package.json`, a versão nova (três números, como `0.2.0`), já no `main`.
2. Tag `desktop-v0.2.0` no mesmo ponto. O workflow gera o instalador, roda os
   testes no Windows e abre um **rascunho** em *Releases* com o `.exe`.
3. **Teste o instalador do rascunho** numa máquina com Windows que já tenha a
   versão anterior (o roteiro está mais abaixo).
4. **Publique o rascunho** e copie o endereço do `.exe`.
5. Atualize `public/assets/aplicativo.json` e publique o site. **Na passagem da
   0.1.0 para a 0.2.0**, atualize no mesmo dia todos os computadores da clínica que
   mandam WhatsApp: a 0.1.0 não reconhece as mensagens da nova, e o paciente pode
   receber a confirmação e o lembrete em dobro. **A primeira versão que fala com a
   API do site** (a seguinte à 0.2.0) tem de ser também a `minima`: as anteriores
   não sabem falar com ela e param de sincronizar. O que esperava na fila delas
   sobe depois de instalar a nova por cima e entrar com a senha.

   ```json
   {
     "versao": "0.2.0",
     "minima": "0.2.0",
     "baixar": "https://github.com/…/releases/download/desktop-v0.2.0/Ortus-Setup-0.2.0.exe",
     "novidades": ["Consultas marcadas sem internet sobem para a nuvem."]
   }
   ```

Cada aplicativo lê esse arquivo ao abrir e a cada 6 horas. Abaixo de `versao`
ele avisa, com o botão **Baixar** e as `novidades` (frases curtas); abaixo de
`minima` o indicador fica vermelho e pede para atualizar. Nada é bloqueado, e
nada é instalado sozinho. `baixar` só vale com `https`. Coluna nova obrigatória
no banco precisa de valor padrão: aplicativo de versão anterior não a envia.

---

## Segurança na máquina da clínica

**Rede.** O Next local, a API de dados e o gateway do WhatsApp escutam só em
`127.0.0.1`. A porta da janela é a **3000**, porque o Spotify e o YouTube só
devolvem o login para o endereço cadastrado; se outro programa a estiver
usando, o Ortus abre em 3917, 3918, 3919, 3921 ou 3922 (e só conectar Spotify e
YouTube fica de fora). A API de dados e o WhatsApp usam portas livres
escolhidas a cada abertura. O gateway nunca sai do `127.0.0.1`, nem que o
ambiente do Windows traga `WHATSAPP_GATEWAY_EXPOSE`. O log mostra as três
portas ao subir.

**Quem atende cada rota.** O Next do computador tem só o que mora nele: banco
local, arquivos, WhatsApp e som. Todo o resto de `/api` (login, equipe,
conversas, painel, links…) ele repassa à API do site, com o login da pessoa
(`lib/local/site.ts`); quem confere a permissão é ela. O endereço vem do
instalador, nunca do pedido, e o segredo da janela e os cookies ficam no
computador. A resposta volta só se for JSON ou vazia: página HTML e
redirecionamento viram uma frase.

**Certificados.** Antivírus e rede de empresa abrem a conexão segura com um
certificado próprio, instalado no Windows. O programa aceita os certificados do
sistema, como o navegador.

**Segredos internos.** `segredos.json`, no `userData`, guarda dois valores de
32 bytes gerados na primeira execução: o da API de dados e o do gateway do
WhatsApp (valor fora do formato é trocado). Eles seguem só por variável de
ambiente para os processos filhos — nunca para a janela. O segredo da prova
de janela nasce a cada abertura e não vai para o disco.

**Janela.** `contextIsolation`, `sandbox`, sem `nodeIntegration`, sem
`preload` e sem `<webview>`: a página não tem nenhuma API do Node. Navegação
para fora do endereço local abre no navegador padrão (só `http`, `https` e
`mailto`). Janela nova: em branco (impressão) ou endereço do próprio app abre
dentro, com as mesmas proteções; o resto vai para o navegador. Permissões
(câmera, microfone, localização…): as páginas do app têm todas; conteúdo de
fora embutido (vídeo de tutorial) só ganha tela cheia.

**Prova de origem das rotas `/api/local/*`.** Escutar em `127.0.0.1` não
basta: um site aberto no navegador da mesma máquina alcança esse endereço, e
com DNS rebinding consegue até ler a resposta. Cada requisição precisa provar
(`desktop/lib/origemLocal.cjs` e `lib/local/janela.ts`):

1. `Host` igual a `127.0.0.1:<porta>` ou `localhost:<porta>` — derruba o DNS
   rebinding;
2. `Origin` ausente ou a do próprio app, e `Sec-Fetch-Site` ausente,
   `same-origin` ou `none` — derruba site de terceiros e iframe externo;
3. cabeçalho `x-ortus-janela` com o segredo desta execução. Quem põe é o
   processo principal (`session.webRequest.onBeforeSendHeaders`), só em
   requisição ao endereço local iniciada pelo próprio app; de qualquer outra
   ele retira. O JavaScript da página não enxerga o valor;
4. nas rotas que leem corpo (`db`, `sessao`, `sessao/renovar`, `entrar`,
   `conflitos`, `arquivos`), `Content-Type: application/json` — formulário e
   `text/plain`, que outra página manda sem preflight, recebem 415.

Sem a prova a resposta é 403, e sem o segredo configurado no servidor nada
passa. `/api/local/sessao/restaurar`, `/api/local/sessao/renovar` e
`/api/local/entrar`, que devolvem o token de renovação, só respondem com a
prova. Ao abrir, o programa confere uma vez que o servidor local aceitou a
janela; se não aceitou, avisa em vez de cair calado no modo site. As páginas e
as outras rotas do Next local conferem a mesma prova no `proxy.ts`; a exceção é
a volta do login do Spotify e do YouTube, que abre no navegador do sistema e
continua presa ao `Host` desta execução.

A **API de dados** do processo principal recusa qualquer `Origin` (navegador
nunca fala com ela), `Host` que não seja o da porta dela, e pedido sem o
segredo `db`.

Erro inesperado numa rota local volta para a tela como frase fixa; o detalhe
(texto do SQLite ou da nuvem) fica no log do programa.

---

## Dados na máquina da clínica

```
<userData>/
  ortus.db               banco local (SQLite, WAL)
  ortus.db.danificado-…  só existe se o banco precisou ser refeito (ver abaixo); sai sozinho depois de 30 dias
  arquivos/              documentos, fotos e logo
  wwebjs/session-<clinica_id>/   sessão do WhatsApp por clínica
  segredos.json          segredos internos (API de dados e WhatsApp)
  sessao.json            o login de quem usa este computador (abre sem internet)
  filhos.json            processos abertos; existir na abertura = a última vez terminou no susto
  logs/ortus.log         log do processo principal (2 MB, 1 backup)
```

O endereço do site vem dentro do instalador (`resources/config.json`), não do
`userData`.

**Falta de energia.** O banco grava com `synchronous = FULL`: quando a tela diz
que salvou, já está no disco. Sessão, segredos e documentos são escritos num
arquivo novo que só depois toma o lugar do antigo. Depois de uma queda, a
abertura confere o banco inteiro; se ele estiver danificado, o arquivo é
guardado ao lado, o programa começa outro, traz dele o que ainda não tinha
subido, baixa o resto da nuvem e avisa a pessoa.

`userData` no Windows é `%APPDATA%\Ortus`. Nada disso é apagado ao instalar
uma versão nova — só ao desinstalar, e mesmo assim os dados permanecem
(`deleteAppDataOnUninstall: false`).

---

## Sincronização

- **Toda escrita local** entra em `sync_outbox` na mesma transação da escrita,
  com **o que mudou** (de quanto para quanto), a versão da nuvem de que partiu
  e quem escreveu. Salvar sem mudar nada não gera envio.
- A cada **5 segundos** (e sempre que o app abre) o motor:
  1. **confere o acesso** (uma vez por minuto, e em **Sincronizar agora**): em que clínicas a pessoa entra e
     com quais módulos (`GET /api/aplicativo/acesso`);
  2. **recebe** o que mudou desde a posição guardada de cada tabela
     (`updated_at` + chave da última linha lida, uma posição por pessoa). Pergunta
     de todas numa vez só (`POST /api/dados/novidades`) e lê apenas as que têm
     linha nova: parado, o computador faz um pedido por ciclo. Uma
     vez por minuto a leitura recomeça 75 segundos antes: o carimbo é o da hora
     em que a gravação começou, e uma demorada (devolver a cópia de segurança)
     aparece depois de outras mais novas já terem sido lidas;
  3. **envia** a fila em ordem (tabela pai antes da filha e, na mesma tabela, o
     registro que foi mexido primeiro). Ler e gravar é sempre `POST /api/dados`,
     o mesmo pedido das telas (`lib/dados/pedido.ts`), com o login da pessoa: quem
     decide o que este computador lê e grava são as regras de acesso do banco. A
     inclusão leva só os campos preenchidos (o
     banco põe o padrão dele no resto); a edição, só o que mudou, e só
     entra se a linha ainda for a versão de que partiu; a exclusão pede a
     linha de volta. Coluna inteira (ficha, respostas,
     configuração) nunca sobe vazia porque a linha saiu deste computador: vai a
     que a fila guardou com a edição.
- **Ordem que o banco exige**: o orçamento sobe em aberto, depois os itens e a
  cobrança, e só então a aprovação; desfazer a aprovação sobe sozinho, antes do
  que veio depois; a comissão paga sobe antes do recebimento que ela acompanha; o
  recebimento desfeito sobe antes de o débito ser parcelado ou recebido em partes.
  Mudar e voltar atrás antes de subir não envia nada.
- **Duas edições do mesmo registro** (`desktop/lib/mescla.cjs`): o que só um dos
  lados mudou fica. Na ficha, a unidade é o dente, a marcação, a foto, a
  condição e o medicamento — a mesma regra de `lib/fichaMescla.ts` e da função
  `ficha_mesclar` do banco; os três rodam os mesmos casos de teste. Vale também
  na ficha em branco: o primeiro dente de uma pessoa não disputa com o primeiro
  de outra. Condição, medicamento, dente e marcação de outra pessoa nunca saem
  da ficha sem alguém escolher. Se os dois mudaram **a mesma coisa** para valores
  diferentes, vale por ora o editado por último e a disputa vai para
  **Configurações → Sincronização**, só com os campos em questão. Em registro
  cujos campos andam juntos (receber um débito muda situação, data e forma), a
  disputa decide a edição inteira.
- **O mesmo orçamento em dois lugares**: aprovar cria a cobrança e os
  tratamentos, e um não fica sem o outro. Aprovado num e recusado no outro, vale
  por ora a aprovação; quem escolhe a recusa na lista leva junto a cobrança em
  aberto e o tratamento planejado. Aprovado aqui por um valor que a nuvem já
  tinha mudado, não fica aprovado: um aviso pede para conferir e aprovar de novo.
- **Dinheiro recebido não se perde quando a conta muda de lugar**: conta recebida
  inteira aqui enquanto ia para outra unidade (ou para Débitos) sobe como parte
  paga dela, e o banco abate do que falta.
- **Cobrança só de quem a nuvem deixa** (`grava`, em `esquema.cjs`): sem Ficha,
  Financeiro nem Orçamentos, lançar ou mudar cobrança é recusado aqui mesmo. A
  consulta subiria concluída e a dívida dela ficaria para trás.
- **A hora do computador nunca decide sozinha**: o programa mede a diferença
  para o relógio da nuvem a cada resposta e a desconta. Acima de 5 minutos a
  tela pede para acertar o relógio do Windows.
- **Sem internet**, nada é descartado: a fila fica no SQLite e o ciclo recomeça
  sozinho quando a rede volta. O id nasce aqui; se a resposta de um envio se
  perde, a tentativa seguinte reconhece a própria linha e não duplica.
- **O mesmo registro criado em dois computadores** (configuração, horário,
  preço, especialidade): os dois viram um, com o que cada um preencheu. Onde os
  dois preencheram diferente, vale o digitado por último e a escolha vai para a
  lista.
- **Horário que outra pessoa ocupou** enquanto a consulta esperava: ela entra
  como encaixe, com aviso.
- **Recusa da nuvem**: escrita negada não fica em laço de tentativas. Sai da
  fila como *recusada*, com o que a pessoa tinha feito guardado e a linha local
  intacta:

  | Resposta | Motivo na tela |
  |---|---|
  | PT402 | modo de consulta (assinatura suspensa); a leitura continua |
  | 42501 | permissão. Se quem escreveu foi outra pessoa, espera ela entrar em vez de virar recusa |
  | P0001 | regra do Ortus no banco, com a frase do banco |
  | 23503 | o registro de que esta depende não está mais na nuvem. Se ele foi criado aqui e ainda não subiu, espera |
  | a linha não existe mais | excluída em outro computador, ou de clínica sem acesso |
  | 401 | o passe deixou de valer: renova uma vez e repete. Se a renovação é recusada, tudo espera a pessoa entrar de novo |
  | outro 4xx | uma tentativa por ciclo, recusada depois de 12 |
  | 5xx, 408, 429 ou sem rede | não é do registro: para o ciclo e tenta de novo. Se o mesmo registro derruba o servidor três vezes seguidas, ele espera 5 minutos e os outros passam |
  | página que não é da nuvem (bloqueio de rede de empresa ou de antivírus), mesmo com 200 | nada foi lido nem gravado lá: nada sai da fila nem vira recusa |

  Cada item oferece **Tentar enviar de novo** ou **Descartar** (que desfaz só
  aquela alteração). O mesmo campo mudado várias vezes é um item só, de como
  está na nuvem até o último valor; mudar o campo de novo tira a recusa dele da
  lista. Se outra pessoa mudou o campo depois da recusa, tentar de novo não passa
  por cima: vira disputa. O que espera decisão não vai de carona na edição seguinte
  da mesma ficha. Descartada uma inclusão, o que apontava para ela sobe sem ela.
  Exclusão recusada não pede decisão: o registro volta para a lista, com aviso.
- **Nuvem sem a atualização**: se falta no banco uma coluna ou função que esta
  versão usa, o registro espera (nova tentativa a cada minuto) e a tela diz por
  quê. Os outros continuam subindo.
- **Ficha pesada**: a API não devolve mais de 20 MB de uma vez. A leitura pede
  menos linhas até caber. Uma que sozinha passa disso não desce, o log diz qual é,
  e as outras seguem.
- **Exclusão viaja**: um gatilho `AFTER DELETE` no Postgres grava em
  `sync_exclusoes`; as outras máquinas baixam esse "túmulo" e apagam local,
  inclusive a ficha do paciente excluído. Edição mais nova que a exclusão
  prevalece; a exceção são o cadastro do paciente e o orçamento, em que a
  exclusão vale e a edição fica guardada para a pessoa decidir. Quem apontava
  para o excluído sai junto ou fica sem ele, como no banco (`AO_EXCLUIR`, em
  `esquema.cjs`), também no que ainda vai subir.
- **Primeiro uso**: baixa a clínica inteira para o SQLite antes de liberar a
  tela (bootstrap). Instalação nova em outro PC, com login online, reconstrói
  o backup mais recente.
- **Espelho e colunas novas**: o espelho de cada tabela está em
  `desktop/lib/esquema.cjs`. Coluna que a nuvem tem e o espelho não conhece é
  ignorada no pull, e o envio não a apaga, porque só leva o que mudou. Banco
  local de uma versão anterior ganha as colunas novas ao abrir (`ALTER TABLE`,
  tudo numa transação) e a tabela desce inteira de novo. A fila que a versão
  anterior deixou sobe junto.

### Quem usa o computador

- **Várias pessoas no mesmo computador.** A fila guarda quem escreveu. O que uma
  deixou sobe com o login de outra da mesma clínica quando a nuvem deixa; senão,
  espera por ela, e a tela diz de quem é. Cada uma vê para decidir só o que é
  dela (o administrador vê o de todos).
- **Outra pessoa entra**: o que é de clínica em que ela não trabalha sai do
  computador antes de a tela abrir, e até isso acontecer nada é mostrado. Da
  mesma clínica, os dados ficam, mas a tela só lê o que o módulo dela deixaria
  ler no site (`le`, em `esquema.cjs`, com a mesma regra das policies). Se a
  nuvem não responde, vale o último acesso que ela teve neste computador. A fila
  da anterior fica. Vale também no computador recém-atualizado da 0.1.0, que não
  anotava de quem eram os dados: eles contam como de quem estava logado.
- **WhatsApp de outra clínica**: continua conectado e recebendo com alguém de
  fora dela no computador. As mensagens que chegam esperam alguém daquela
  clínica para subir, e as automáticas dela param até lá.
- **Acesso retirado**: na segunda resposta igual da nuvem, os dados e os
  arquivos daquela clínica saem do computador e são zerados no arquivo do banco.
  O que a pessoa não chegou a enviar, ou a nuvem tinha recusado e esperava
  decisão, é descartado, com aviso do que era. Se o acesso volta, a clínica desce
  inteira, mesmo que a internet tenha caído no meio.
- **Paciente que muda de unidade**: chega ao computador da unidade nova com o
  prontuário, os tratamentos, os débitos e a prótese, como no site. No da antiga
  ficam as consultas e o que já foi recebido; a conta em aberto sai de lá, como a
  consulta ou a tarefa que passa para outra unidade (a nuvem avisa pela mesma
  lista das exclusões).
- **Clínica ou módulo novo**: a cópia recomeça do início, porque o que já existia
  lá é mais antigo que a posição guardada.
- **Conta desligada**: a sessão fecha neste computador.

### Login

Quem entra recebe um passe, que vai em cada pedido e vale uma hora, e uma chave,
que troca o passe vencido por outro e vale uma vez. A janela e o motor usam o
mesmo login, então **só o processo principal renova** (`desktop/lib/login.cjs`):
a janela, quando precisa, pergunta a ele (`/api/local/sessao/renovar`). Sem
internet o login continua aberto. Senha trocada, acesso encerrado ou 60 dias sem
conectar: o programa pede para entrar de novo, com tudo o que foi feito ainda
guardado, e a senha antiga não abre mais nem sem internet.

### Arquivos

Documento, foto e logo são gravados no disco e entram em `arquivos_fila`; sobem
pelas rotas do site, um de cada vez, depois de cada ciclo. É o site que confere
permissão, cota e tipo.

| Resposta do site | O que acontece |
|---|---|
| sem internet, 401 | espera, sem gastar tentativa |
| 429 | a fila inteira espera 5 minutos |
| 402 | espera uma hora |
| 5xx, página que não é do site e outros | nova tentativa em 1, 5, 15, 60 e 240 minutos; para depois de 12 |
| 400, 403, 409, 413, 415 | para e mostra a frase do site; **Tentar de novo** recomeça |

A linha do documento espera o arquivo dela, para o site nunca mostrar um
documento que não abre. O arquivo que só está no site desce na primeira vez que
alguém abre; com a internet travada, a tela espera no máximo 2,5 segundos por
foto ou logo. Documento excluído: o arquivo sai do site só depois que a nuvem
aceita a exclusão. Arquivo que não subiu nunca é apagado sozinho, nem quando o
paciente some: fica em *Arquivos com problema* até a pessoa decidir.

As versões anteriores à 0.2.0 guardavam os arquivos só no disco. Na primeira
abertura eles entram na fila, antes da primeira sincronização.

### Tabelas sincronizadas

`clinicas`, `profissionais`, `profissionais_clinicas`, `especialidades`,
`planos`, `tratamentos_base`, `planos_tratamentos`, `permissoes_modulos`,
`profissionais_horarios`, `metas_vendas`, `pacientes`, `configuracoes_clinica`,
`agendamentos`, `lembretes_agenda`, `despesas`, `kanban_colunas`,
`kanban_cartoes`, `orcamentos`, `paciente_tratamentos`, `paciente_anamneses`,
`paciente_evolucoes`, `paciente_documentos`, `paciente_debitos`, `orcamento_itens`,
`orcamento_contatos`, `tarefas`,
`comissoes_regras`, `comissoes_lancamentos`, `notificacoes`,
`anamnese_links`, `convites_equipe`, `whatsapp_agendadas`, `whatsapp_envios`,
`whatsapp_mensagens` — em `ORDEM_SYNC`, com o pai sempre antes do filho.
`audit_log` só sobe: o que se faz no aplicativo entra na auditoria da nuvem, e
ninguém a lê neste computador. `prontuario_versoes` não é espelhada: o histórico
da ficha precisa de internet.

Todas têm `updated_at` (migrations `20261117_desktop_sync.sql` em diante, com
gatilho) e espelho no SQLite. Da equipe (`profissionais`) descem só nome, cargo,
registro, foto e acesso: CPF, endereço, telefone e e-mail ficam na nuvem, e saem
do banco de quem já os tinha.

### Ids

- tabelas com chave `uuid` → uuid v4 gerado aqui;
- tabelas com chave `bigint` → **inteiros negativos**, que nunca colidem com
  a sequence do Postgres. Dois computadores podem, raramente, dar o mesmo número
  a registros diferentes: quem sobe depois troca o dele e o de tudo o que
  apontava para ele. A própria linha, quando a resposta se perdeu, é reconhecida
  pela data de criação.

---

## Funciona sem internet?

| Recurso | Offline |
|---|---|
| Agenda, pacientes, prontuário, débitos, tarefas | ✅ |
| Anexar documento, foto e logo | ✅ fica no computador e vai para o site quando conectar |
| Abrir documento já aberto ou anexado aqui | ✅ |
| Abrir pela primeira vez um que veio de outro computador | ❌ |
| Histórico de WhatsApp já gravado | ✅ |
| Caixa de mensagens do WhatsApp (lista) | ✅ (do SQLite) |
| Escrever na conversa do WhatsApp | ❌ precisa de rede na hora |
| Mensagem **agendada** do WhatsApp | ⏳ espera e sai quando conectar |
| Login | com a conta já usada neste computador e a mesma senha |
| Histórico da ficha | ❌ |
| Conversas da equipe, convites, mudança de acesso, link de anamnese, Assinatura, Chamada na TV | ❌ |

---

## Operação

**Logs:** `<userData>/logs/ortus.log`.

**Resetar tudo:** feche o Ortus e apague a pasta `userData`. Isso apaga o
banco local (o que está na nuvem continua lá) — antes, confira em
Configurações → Sincronização que não há alteração aguardando envio, item para
decidir nem arquivo parado.

**Reconectar o WhatsApp:** na aba WhatsApp, “Desconectar” e leia o QR de novo.
Fechar o programa **não** desloga.

**Portas:** a da janela é a 3000 (ou uma das alternativas, ver "Rede"); as da
API de dados e do WhatsApp são escolhidas em runtime. O log mostra as três ao
subir (`tudo pronto: next=… db=… whatsapp=…`).

**Fechado à força** (Gerenciador de Tarefas, queda de energia): o servidor local
e o WhatsApp podem continuar vivos. A próxima abertura encerra os que sobraram
(`filhos.json`) antes de subir os novos.

---

## Testes automáticos

`npm run desktop:teste` (sem abrir janela e sem internet) roda seis conjuntos:

| Script | O que prova |
|---|---|
| `scripts/desktop-checar.mjs` | banco local (schema, ids, fila, conflito, túmulo), toda coluna pedida pelas telas existe no espelho, prova de origem do lado do Electron e do servidor, verificador de segredos com pasta de mentira, ambiente saneado do build e plano de assinatura |
| `scripts/desktop-sync-teste.mjs` | o motor de sincronização de verdade contra uma nuvem de mentira em `127.0.0.1`, duas vezes: com e sem a rota de novidades. Quantos pedidos faz um computador parado, cópia inicial com milhares de linhas de mesmo carimbo, fichas que não cabem numa resposta, offline e volta sem duplicar (inclusive com resposta perdida), mescla e disputa entre dois computadores, exclusão compartilhada, cada tipo de recusa sem laço de tentativas, banco da versão 0.1.0 com a fila cheia, banco danificado, nuvem sem a atualização, registro que depende de outro, página de bloqueio no lugar da nuvem, login que deixa de valer no meio do ciclo, relógio errado, três pessoas no mesmo computador e acesso retirado |
| `scripts/desktop-perdas-teste.mjs` | os caminhos em que um texto, uma ficha ou uma exclusão poderia se perder, com a mesma nuvem de mentira (`scripts/desktop-nuvem.mjs`): recusas seguidas, ficha com a linha fora do computador, acesso que vai e volta com a internet caindo, gravação que demora a aparecer, hora dos avisos de exclusão, mesmo cadastro e mesmo número em dois computadores, ordem do orçamento e computador dividido |
| `scripts/desktop-arquivos-teste.mjs` | a fila de arquivos contra um site de mentira: sem internet, confirmação perdida, cota cheia, ritmo, foto trocada em outro computador, duas pessoas, exclusão, acesso retirado e o que as versões anteriores deixaram só no disco |
| `scripts/desktop-rotas-teste.mjs` | os arquivos `route.ts` de `/api/local/*` e de arquivos, de verdade, ligados à API de dados, ao login, à fila de arquivos e a um SQLite: a janela é atendida (inclusive sem token, como no login offline); site externo, DNS rebinding, outro programa e iframe externo recebem 403 em todas as rotas; corpo que não é JSON recebe 415; erro interno volta como frase fixa; gravações em lote valem todas ou nenhuma; cada pessoa lê só o que o módulo dela deixa; senha trocada para tudo; repasse ao site; e o mesmo por **HTTP de verdade** em `127.0.0.1` |
| `scripts/desktop-programa-teste.mjs` | o `main.cjs` de verdade com um Electron de mentira: ordem de subida, entrar, senha trocada, outra pessoa, conta desligada, banco danificado, arquivos da versão anterior e o envio dos últimos segundos ao fechar |

Fora dele:

- `npm run test:regras` (`testes/aplicativo.test.mjs`): mescla com os mesmos
  casos do site e do banco, a conversa com a nuvem, o login da janela e o do
  programa juntos, repasse, versão, processos, porta, consulta local e os textos
  da tela;
- `bash ../_ambiente-teste/reiniciar.sh && node ../_ambiente-teste/aplicativo-banco.mjs`:
  o motor e as funções das telas contra **a API e todas as migrations**, com as
  permissões e os gatilhos valendo:
  dinheiro e orçamento sem internet, dois computadores no mesmo débito, cada
  módulo lendo o mesmo que no site, tabela por tabela, e a comparação do espelho
  com o catálogo. Migration que muda um nome ou uma regra que o
  aplicativo usa reprova aqui (como subir o ambiente: `../_ambiente-teste/README.md`);
- `node ../_ambiente-teste/aplicativo-pacote.mjs`, com o mesmo ambiente no ar e
  depois de `npm run desktop:build`: o servidor que vai no instalador, de verdade,
  entre a janela e a API: entrar, ler e gravar, repassar, anexar e sair.

O `better-sqlite3` 13 traz binários NAPI prontos (`node_modules/better-sqlite3/prebuilds`),
então os testes rodam no Node sem compilar nada. O teste das rotas precisa de
um Node que rode TypeScript direto (22.18 ou mais novo); em Node mais antigo
ele avisa e pula.

---

## Roteiro de teste real (aceite)

Marcação de cada passo:
**[auto]** provado por `npm run desktop:teste`;
**[leitura]** conferido lendo o código;
**[instalador]** só se confirma rodando o `.exe` numa máquina Windows.

1. **Gerar o instalador** com `ORTUS_ASSINATURA=nenhuma npm run desktop:win`
   (ou pelo GitHub Actions). O build termina com *nenhum arquivo de ambiente e
   nenhum segredo encontrado*, nas duas varreduras. **[auto]** verificador e ambiente do
   build com pasta de mentira; **[instalador]** o build de verdade.
2. **Instalar** o `Ortus-Setup-<versão>.exe` numa máquina Windows limpa. Sem
   assinatura, o SmartScreen avisa (*Mais informações → Executar assim
   mesmo*); assinado, **Propriedades → Assinaturas Digitais** mostra a
   empresa. **[instalador]**
3. **Entrar** com internet, com um usuário da clínica. O log
   (`%APPDATA%\Ortus\logs\ortus.log`) mostra
   `janela: prova de origem aceita pelo servidor local` e nenhum aviso aparece.
   **[auto]** as rotas atendem a janela; **[leitura]** o cabeçalho é injetado
   pelo processo principal; **[instalador]** a janela de verdade.
4. **Ver "Sincronizado"** no indicador do canto, depois da cópia inicial.
   **[auto]** cópia inicial completa e sem laço; **[instalador]** o indicador.
5. **Ficar offline** (tirar o cabo ou desligar o Wi-Fi). O indicador mostra
   *Sem internet*. **[auto]** estado offline e fila preservada;
   **[instalador]** o indicador.
6. **Alterar sem internet**: criar um paciente e um agendamento para ele;
   editar o telefone do paciente duas vezes. *Aguardando envio* mostra as
   alterações. Fechar e abrir o Ortus ainda sem internet: entra com a mesma
   conta e senha, e os dados continuam lá. **[auto]** fila, login offline com
   o verificador da senha; **[instalador]** as telas.
   Anexar também um documento ao paciente.
7. **Voltar a internet** e esperar uns 10 segundos: *Sincronizado* e
   *Aguardando envio* 0. No site, o paciente
   aparece **uma vez só**, com o último telefone, e o agendamento também; o
   documento abre no site e em outro computador. **[auto]** sem duplicar,
   inclusive quando a resposta do envio se perde, e o arquivo sobe;
   **[instalador]** conferir na nuvem.
8. **Dois lados mexendo**: com o Ortus offline, mudar o nome de um paciente; no
   site, mudar o telefone do mesmo paciente; voltar a internet no Ortus. Os dois
   ficam, sem pergunta. Repetir mudando **o telefone nos dois lados**: em
   **Configurações → Sincronização**, *Para decidir* mostra só o telefone, com
   *Aqui* e *Na nuvem* e *Por ora vale: a nuvem*. Escolher **Manter este
   computador** e confirmar: em instantes o site mostra o telefone dado no
   Ortus. **[auto]** mescla, disputa e a decisão chegando ao outro computador;
   **[instalador]** a tela.
9. **Recusa da nuvem** (num ambiente de teste): com uma rede em modo de
   consulta, alterar um paciente no Ortus. Em *Para decidir* aparece *Recusada:
   modo de consulta*, a alteração continua na tela e nada é reenviado em laço
   (o log não repete o envio). Depois de regularizar, **Tentar enviar de
   novo** sobe a alteração. **[auto]** 402 e 403 viram recusa na primeira
   resposta, leitura continua, reenvio depois; **[instalador]** a tela.
10. **Prova de origem na máquina**: com o Ortus aberto, pegar a porta do Next
    no log (`tudo pronto: next=<porta>`) e abrir no Chrome
    `http://127.0.0.1:<porta>/api/local/sessao/restaurar`. A resposta é 403
    (*Este endereço só atende a janela do aplicativo Ortus.*) e não traz
    token. **[auto]** por HTTP de verdade; **[instalador]** na máquina.
11. **WhatsApp**: na aba WhatsApp, ler o QR Code com o celular da clínica e
    enviar uma mensagem para um número de teste. Fechar e abrir o Ortus: volta
    **conectado**, sem pedir QR. Sem internet, a lista e o histórico continuam
    visíveis, a mensagem digitada é recusada na hora e a **agendada** espera.
    Com dois computadores ligados no mesmo WhatsApp, cada lembrete sai uma vez
    só. **[auto]** a reserva de mensagem; **[instalador]** o resto.
12. **Atualizar com trabalho pendente**: na versão anterior, sem internet, criar
    um paciente e uma consulta; fechar, instalar a versão nova por cima, abrir e
    ligar a internet. Os dois sobem, e dados, sessão e WhatsApp continuam.
    **[auto]** banco da 0.1.0 com a fila cheia; **[instalador]** a atualização de
    verdade.
13. **Outra pessoa no mesmo computador**: sair e entrar com alguém de outra
    clínica. Não aparece paciente da primeira. Voltar com a primeira: tudo está
    lá, inclusive o que ela não tinha enviado. **[auto]** com três pessoas;
    **[instalador]** as telas.
14. **Tirar o acesso** de uma pessoa a uma clínica, pelo site, com o Ortus dela
    aberto: em até dois minutos os dados daquela clínica somem do computador.
    **[auto]**; **[instalador]** o tempo de verdade.
15. **Porta ocupada**: com outro programa na 3000 (`npx http-server -p 3000`),
    abrir o Ortus. Ele abre normalmente; conectar o Spotify explica o motivo.
    **[auto]** a escolha da porta; **[instalador]** a janela.
16. **Fechar à força**: encerrar o Ortus pelo Gerenciador de Tarefas e abrir de
    novo. Volta com os dados e com o WhatsApp conectado, na porta 3000.
    **[auto]** os processos que sobram; **[instalador]** na máquina.
17. **Deixar minimizado por duas horas** e voltar: a pessoa continua logada, e
    Conversas e TV funcionam. **[auto]** a renovação do login; **[instalador]**
    a janela de verdade.

---

## Problemas comuns

| Sintoma | Causa provável |
|---|---|
| Abre e fecha na hora | `ELECTRON_RUN_AS_NODE` definido, ou falta `resources/config.json` |
| “Este instalador não veio com o endereço do Ortus” | o `config.json` do instalador está sem `siteUrl`, ou com um endereço sem `https` |
| Build para em “NEXT_PUBLIC_APP_URL precisa ser…” | falta o endereço do site publicado, com `https` |
| “O servidor do Ortus ainda não recebeu a atualização…” | o aplicativo foi atualizado antes do banco: aplique as migrations; o que esperava sobe sozinho |
| Diz “Sem internet” com a internet funcionando | antivírus ou rede de empresa com certificado próprio que não está no Windows: procure `rede:` no log |
| “Falha no backup” em todos os computadores de uma rede só | a rede ou o antivírus responde no lugar da nuvem (`a resposta não é da nuvem` no log): libere o endereço do site |
| “O servidor local não reconheceu esta janela” | a prova de origem foi recusada: feche e abra; se voltar, mande o log |
| Build para em “verificação de segredos” | um `.env` ou o valor de uma variável proibida foi parar na pasta do instalador: o relatório diz o nome e o arquivo |
| Build para em “A assinatura digital foi pedida” | falta o segredo listado; para teste, `ORTUS_ASSINATURA=nenhuma` |
| WhatsApp não sobe | falta `services/whatsapp/node_modules` ou `resources/chromium` |
| Indicador preso em “Entre para sincronizar” | senha trocada, acesso encerrado ou muito tempo sem internet: entre de novo |
| Muitos itens “Recusada: modo de consulta” | assinatura suspensa: regularize em Assinatura e use “Tentar enviar de novo” |
| Muitos itens “Para decidir” | dois computadores mudando o mesmo campo dos mesmos registros |
| Um paciente aparece no site e não no aplicativo | a ficha dele sozinha passa de 20 MB, com fotos antigas embutidas: procure `não desce` no log |

---

## Várias máquinas na mesma clínica

Pode instalar em quantos computadores a clínica precisar. Cada um tem o seu
`ortus.db`; a nuvem é o ponto de encontro.

### Três garantias

1. **Id repetido não vira perda.** Chaves `uuid` usam uuid v4. Chaves `bigint`
   usam um inteiro **negativo** montado com segundos desde 2020 + **tag da
   máquina** + contador (`desktop/lib/sqlite.cjs`). A sequence do Postgres só
   ocupa positivos. Se dois computadores fizerem o mesmo número, quem sobe
   depois ganha outro, sozinho.
2. **Um único relógio.** O `updated_at` é carimbado por gatilho no Postgres,
   tanto em INSERT quanto em UPDATE. Quando dois computadores mudam o mesmo
   campo, a hora da edição daqui é corrigida pela diferença medida para o
   servidor: um computador com a hora errada **não ganha a disputa** por isso.
   Depois do envio, a máquina aplica de volta a linha como o servidor gravou.
3. **Exclusão é compartilhada.** `AFTER DELETE` grava `sync_exclusoes` com
   tabela, id da linha e clínica. O pull baixa esses túmulos e apaga local —
   inclusive descartando uma escrita antiga que tentaria ressuscitar a linha.

### Cenários

| Situação | O que acontece |
|---|---|
| Duas pessoas criam registros diferentes | os dois convivem |
| Uma edita o paciente A, outra o paciente B | idem |
| Uma apaga, a outra não tocou | apaga nas duas |
| As duas mudam **campos diferentes** do mesmo registro | os dois ficam |
| As duas mudam **o mesmo campo** | vale o editado por último, pela hora do servidor; a outra versão fica para decidir |
| As duas marcam **o mesmo horário** | as duas consultas entram; a segunda como encaixe, com aviso |
| Uma apaga e a outra editou **depois** | a edição mais nova prevalece e aparece para decidir (no cadastro do paciente e no orçamento, vale a exclusão) |
| As duas recebem ou parcelam **a mesma conta** | vale o que subiu primeiro; o outro vai para a lista com a frase do banco, e a dívida não cresce |
| Uma apaga e a outra editou **antes** | a exclusão vale; a edição fica guardada e pode ser recuperada |
| Paciente apagado com evolução escrita em outro computador, ainda sem subir | o texto da evolução fica na lista, para copiar ou reenviar |
| Um PC com relógio errado | não influencia: a diferença é medida e descontada |
| Sem internet por horas | a fila acumula e sobe em ordem quando a rede volta |

### Conflitos

**Configurações → Sincronização** separa o que pede decisão (*Para decidir*, com
o que está neste computador e o que está na nuvem) do que é só para saber
(*Avisos*). Nada é descartado sem decisão: as versões ficam em `sync_conflitos`.
Se alguém escreveu outra coisa no mesmo lugar antes da escolha, a pergunta volta
com o valor de agora.

### Recomendação

Cada máquina deve ter internet ao menos algumas vezes por dia. O app tolera
dias offline, mas quanto maior o tempo desconectado (e mais gente mexendo nos
mesmos campos), maior a chance de haver o que decidir.
