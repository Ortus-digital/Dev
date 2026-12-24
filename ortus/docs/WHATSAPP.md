# WhatsApp no Ortus

Como o WhatsApp roda em produção, o que configurar, o que acontece quando o
processo cai e o que este recurso não garante.

---

## 1. O desenho, em uma frase

O WhatsApp do Ortus é o **WhatsApp Web automatizado**: a biblioteca
`whatsapp-web.js` abre um navegador sem tela (Chromium), entra no WhatsApp Web
com o QR que a clínica escaneia e fica com esse navegador aberto. Isso exige
**um processo que fica ligado** e uma **pasta em disco** para a sessão. Função
serverless (Vercel) não serve: ela nasce e morre a cada pedido.

O processo se chama **serviço do WhatsApp** (no código, "gateway"):
`services/whatsapp/server.mjs`. O site nunca fala com o WhatsApp direto; a rota
`/api/whatsapp` confere o login, a clínica e a permissão de quem pede (seção 5)
e repassa o pedido ao serviço.

```
navegador ──► /api/whatsapp (site, confere login, clínica e permissão)
                   │  HTTP em 127.0.0.1 + cabeçalho com o segredo
                   ▼
              serviço do WhatsApp (server.mjs)
                   │  uma sessão por clínica
                   ▼
              Chromium sem tela ──► WhatsApp Web
```

## 2. Os três modos de produção

| Modo | Quem sobe o serviço | O que configurar | A aba aparece? |
|---|---|---|---|
| **A. Aplicativo de computador** | o próprio Ortus instalado na clínica (Electron) | nada: o aplicativo escolhe a porta, gera o segredo e entrega os dois ao site local | sim |
| **B. Servidor sempre ligado** | o sistema da máquina (systemd numa VM) | `WHATSAPP_GATEWAY_URL` e `WHATSAPP_GATEWAY_SECRET` no ambiente do site, `NEXT_PUBLIC_WHATSAPP_ATIVO=1` | sim |
| **C. Nenhum dos dois** | ninguém | `NEXT_PUBLIC_WHATSAPP_ATIVO=0` | não |

O passo a passo do modo B numa VM (navegador, dependências, unidade do
systemd) está em `docs/ORACLE.md`, seção 11.

O código segue essa tabela (`lib/whatsappGateway.ts`):

- **Em produção o site não sobe o serviço.** Quem sobe é o systemd da VM ou o
  Electron. A única exceção é `WHATSAPP_GATEWAY_AUTOSTART=1`, que autoriza o
  site a abrir o serviço como processo filho (só com endereço local e nunca na
  Vercel). Em desenvolvimento (`npm run dev`) o site continua subindo sozinho.
- **Sem serviço configurado**, a rota responde
  `{ "configurado": false, "modo": "indisponivel" }` e a tela explica que o
  WhatsApp funciona no aplicativo de computador ou num servidor sempre ligado,
  com o caminho para a Ajuda. Não aparece botão de conectar.
- **Com serviço configurado mas fora do ar**, a rota responde
  `{ "configurado": true, "status": "offline", "erro": "<frase fixa>" }` e a
  tela mostra a frase com o botão "Tentar de novo".
- **Com `NEXT_PUBLIC_WHATSAPP_ATIVO=0`**, a aba sai do menu lateral e do menu
  do celular, a página `/whatsapp` explica que o recurso está desligado e o
  botão de WhatsApp da ficha, da lista de pacientes e dos lembretes da agenda
  abre a conversa no WhatsApp do próprio aparelho (`wa.me`), com a mensagem
  pronta.

### Atenção ao atualizar um servidor que já usava o WhatsApp

Até esta versão o site subia o serviço sozinho também em produção. Depois de
atualizar, escolha uma das duas:

1. (recomendado) instalar a unidade `deploy/oracle/ortus-whatsapp.service` e
   manter `WHATSAPP_GATEWAY_URL` e `WHATSAPP_GATEWAY_SECRET` no arquivo de
   ambiente;
2. definir `WHATSAPP_GATEWAY_AUTOSTART=1` no ambiente do site, para manter o
   comportamento antigo.

Sem uma das duas, a tela passa a mostrar "O serviço do WhatsApp parou" ou
"O WhatsApp não funciona por este acesso".

## 3. Variáveis

### No site (Next)

| Variável | Para quê |
|---|---|
| `NEXT_PUBLIC_WHATSAPP_ATIVO` | `0` esconde a aba e troca os atalhos por `wa.me`. Qualquer outro valor mostra. É lida no build: mudou, rode o build de novo. |
| `WHATSAPP_GATEWAY_URL` | endereço do serviço, por exemplo `http://127.0.0.1:3920`. Em produção é obrigatória (modo B). |
| `WHATSAPP_GATEWAY_SECRET` | segredo compartilhado com o serviço. Gere com `openssl rand -hex 32`. Em produção é obrigatória (modo B). |
| `WHATSAPP_GATEWAY_AUTOSTART` | `1` autoriza o site a subir o serviço como processo filho em produção. Padrão: não sobe. |

Em desenvolvimento não precisa de nenhuma: o site gera o segredo em
`services/whatsapp/.gateway-secret` (fora do git) e sobe o serviço na primeira
vez que a tela do WhatsApp abre. Fora do desenvolvimento e do autostart, esse
arquivo é ignorado: o segredo vale só se vier do ambiente.

### No serviço (`server.mjs`)

| Variável | Para quê |
|---|---|
| `WHATSAPP_GATEWAY_SECRET` | obrigatória. Sem ela o processo encerra na hora. |
| `WHATSAPP_GATEWAY_PORT` | porta. Padrão `3920`. |
| `WHATSAPP_GATEWAY_HOST` | endereço de escuta. Padrão `127.0.0.1`. Só aceita outro endereço junto com a variável abaixo. |
| `WHATSAPP_GATEWAY_EXPOSE` | `1` autoriza sair do loopback. Sem ela, um `WHATSAPP_GATEWAY_HOST` diferente é ignorado e o log avisa. |
| `PORT` | porta que plataformas de contêiner entregam. Só vale com `WHATSAPP_GATEWAY_EXPOSE=1`. |
| `WHATSAPP_DATA_DIR` | pasta das sessões (veja a seção 6). |
| `WHATSAPP_MAX_SESSOES` | teto de sessões abertas no processo, cada uma com um navegador. Padrão `20` (seção 5). |
| `PUPPETEER_EXECUTABLE_PATH` | caminho do Chromium ou Chrome. Se o arquivo não existir, é ignorado e a conexão falha depois. |
| `NEXT_PUBLIC_SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` | banco usado pelas mensagens automáticas e agendadas no modo B. Sem as duas, as conversas funcionam e o agendador fica desligado (a tela avisa). |
| `ORTUS_LOCAL_DB`, `ORTUS_DB_URL`, `ORTUS_DB_SEGREDO` | banco local do aplicativo (modo A). Quem define é o Electron. |

O serviço também lê o `.env.local` da raiz do projeto, se existir, para as
variáveis que não vieram do ambiente.

## 4. Rede e segredo

- O serviço escuta **só em `127.0.0.1`**. Para escutar em outro endereço é
  preciso definir **duas** variáveis (`WHATSAPP_GATEWAY_HOST` e
  `WHATSAPP_GATEWAY_EXPOSE=1`) e o log grava um aviso a cada partida.
- Fora do loopback, o segredo é a única barreira entre a rede e as conversas
  da clínica. Só faça isso em rede interna ou atrás de TLS, e nunca publique a
  porta na internet.
- **Contêiner** (`services/whatsapp/Dockerfile`): dentro do contêiner o
  serviço precisa escutar em `0.0.0.0`, então a imagem já define as duas
  variáveis. Quem decide o alcance é a publicação da porta. Na mesma máquina do
  site: `docker run -p 127.0.0.1:3920:3920 -v ortus-whatsapp:/data ...`.
- Toda rota, menos `/saude`, exige o cabeçalho `x-ortus-whatsapp-secret`. A
  comparação é em tempo constante (resumo SHA-256 dos dois lados).
- O segredo nunca é escrito em log. O log do serviço também não grava telefone
  (sequências longas de dígitos viram `[número]`) nem a consulta da URL.

## 5. Quem pode o quê

Antes de falar com o serviço, a rota confere o login, o vínculo com a clínica
e a permissão para a ação. A recusa vem com HTTP 403 e uma frase fixa.

| Ação | Quem pode | Quem não pode recebe |
|---|---|---|
| Ver o estado (conectado ou não, número, nome) | todo membro da clínica | "Sem permissão para esta clínica." (sem vínculo) |
| Ver o QR | quem pode conectar (linha abaixo) | o estado com `qr` vazio |
| Gerar o QR (`iniciar`) e desconectar | administrador da clínica que não entrou por convite, e o dono da plataforma | "Só o administrador da clínica conecta ou desconecta o WhatsApp." |
| Ler conversas, mensagens e mídia, abrir conversa por telefone e enviar | quem tem o módulo Ficha do Paciente (`ficha_paciente`) nesta clínica; administrador tem todos | "Você não tem acesso às conversas do WhatsApp desta clínica." |

- **Administrador** segue a regra do banco (`user_is_clinic_admin`) e de
  `ehAdminDaClinica` (`lib/chamadorApi.ts`): perfil `admin` com vínculo que não
  veio de convite. Quem entrou por convite de outra rede é membro comum nesta
  clínica, mesmo sendo administrador na de origem. A regra lê a coluna
  `convidado` (migration `20261121_seguranca_reforco`); num banco sem ela
  ninguém é tratado como administrador, e só lê as conversas quem tem o módulo.
- **O módulo** vem de `permissoes_modulos` e é o mesmo que abre a tela
  `/whatsapp` (`ROUTE_MODULE_MAP`, em `lib/permissionPresets.ts`).
- **Por que o QR é só de quem conecta:** quem escaneia o código pareia o
  próprio celular com a sessão da clínica, e as mensagens automáticas passam a
  sair pelo número dessa pessoa.
- O estado devolve também `podeConectar` e `podeConversar`. A tela esconde
  Gerar QR Code e Desconectar de quem não pode; o servidor confere de novo.
- **No aplicativo de computador** a conferência é a mesma, pelo banco local.
  Enquanto o perfil ou o vínculo da pessoa não desceu para o computador (os
  primeiros minutos depois da instalação), ela vê o estado, mas não conecta nem
  lê conversas.

### Id da clínica e teto de sessões

- Só passa o **id canônico**: de 1 a 12 dígitos, sem zero à esquerda. `012` é
  recusado (HTTP 400 na rota, 404 no serviço) e a sessão é guardada pelo mesmo
  id na rota, no serviço e na pasta `session-<id>`. Antes, `012` e `12` eram a
  mesma clínica no banco e duas sessões no serviço, cada uma com um navegador:
  dava para abrir dezenas de Chromium e parear outro celular com as
  automações da clínica.
- O serviço só abre sessão para **clínica que existe no banco** (`clinicas`;
  no aplicativo também vale um vínculo no banco local) e responde "Clínica não
  encontrada." para as outras. Sem banco no serviço (agendador desligado), só a
  rota confere.
- **`WHATSAPP_MAX_SESSOES`** (padrão 20) é o teto de sessões abertas no
  processo. Clínica que já tem sessão não conta de novo; a nova, passado o
  teto, recebe "Este servidor chegou ao limite de clínicas com o WhatsApp
  ligado. Avise o suporte." e o log registra o pedido.
- **Na partida**, a pasta `session-<nome>` cujo nome não é um id canônico (por
  exemplo `session-012`) ou que é de clínica que o banco não conhece fica
  fechada, com aviso no log. Apague essas pastas: elas podem estar pareadas
  com o celular de outra pessoa.

## 6. O que a clínica escaneia e onde a sessão fica

1. Aba **WhatsApp**, **Conversas**, botão **Gerar QR Code**.
2. No celular que tem o WhatsApp da clínica: **WhatsApp > Dispositivos
   conectados > Conectar dispositivo** (em versões antigas, "Aparelhos
   conectados > Conectar um aparelho"). No Android o caminho fica no menu de
   três pontos; no iPhone, em Configurações.
3. Apontar a câmera para o código na tela do Ortus.

O celular precisa ler o código em **outra tela**. Quem está com o Ortus aberto
no próprio celular da clínica abre o Ortus num computador ou em outro aparelho.

Cada clínica tem a própria sessão. **A sessão fica na máquina que gerou o
QR**, numa pasta `session-<id da clínica>`:

| Onde roda | Pasta das sessões |
|---|---|
| Aplicativo de computador (Windows) | `%APPDATA%\Ortus\wwebjs\` |
| Aplicativo de computador (macOS) | `~/Library/Application Support/Ortus/wwebjs/` |
| VM com `deploy/oracle/ortus-whatsapp.service` | `/var/lib/ortus/whatsapp/sessao/` |
| Contêiner | `/data/sessao/` (monte um volume em `/data`) |
| Padrão, sem `WHATSAPP_DATA_DIR` | `services/whatsapp/.wwebjs_auth/`, dentro da pasta do código |

Consequências:

- Conectar no aplicativo da recepção não conecta o site, e o contrário também
  não. São máquinas diferentes, sessões diferentes.
- Trocar de computador ou de VM, apagar a pasta ou subir um contêiner sem
  volume pede QR de novo.
- O padrão dentro da pasta do código some com um `git clean` ou um clone novo.
  Em servidor, defina `WHATSAPP_DATA_DIR` fora do clone (a unidade da VM faz
  isso).
- A pasta guarda a chave de acesso ao WhatsApp da clínica. Trate como senha:
  dono restrito, fora de backup aberto.

O serviço também grava `.wwebjs_cache/` na pasta de trabalho: é só uma cópia
da página do WhatsApp Web e pode ser apagada.

## 7. Se a conexão ou o processo cair

Enquanto está fora:

- A tela de Conversas diz o que houve. Se o Ortus vai voltar sozinho, ela
  mostra "Reconectando o WhatsApp", sem pedir o código; quem administra pode
  tocar em **Tentar agora**. Se o serviço inteiro não responde, mostra "O
  WhatsApp não respondeu" e consulta de novo a cada 3 segundos.
- **Mensagens agendadas e automáticas esperam.** As agendadas continuam
  guardadas no banco como "Agendada".
- A cópia das conversas que estava na memória do serviço se perde se o processo
  cair. No aplicativo o histórico volta do banco local; no servidor volta só o
  que o WhatsApp Web recarregar.

### O que religa sozinho

O **processo**:

| Modo | Quem religa |
|---|---|
| Aplicativo | o Electron, enquanto o programa estiver aberto. A espera começa em 2 segundos e dobra a cada queda seguida, até 5 minutos. |
| VM (systemd) | `Restart=always`: o sistema sobe de novo sozinho (10 segundos na unidade do projeto). |
| Autostart ou desenvolvimento | o site sobe de novo no próximo pedido da tela do WhatsApp, esperando 30 segundos depois de uma queda. |

A **conexão de cada clínica**. Ao subir, o serviço reabre cada sessão salva
(pastas `session-*`), sem QR, até o teto de sessões e só para clínica que o
banco conhece (seção 5). Depois, a cada minuto, confere cada sessão:

| O que aconteceu | O que o serviço faz |
|---|---|
| A internet caiu, o WhatsApp Web perdeu a conexão, o navegador fechou, travou ou não abriu | tenta de novo em 1, 2, 5, 10, 15 e depois a cada 30 minutos. A conta recomeça quando a conexão dura mais de 10 minutos |
| A conta saiu **no celular**, o número foi bloqueado, a sessão foi aberta em outro lugar ou o WhatsApp pede versão nova | para na hora e espera uma pessoa |
| O WhatsApp mostra um código novo | para de tentar e mostra o código, com o motivo. Sem ninguém na tela por 5 minutos, fecha o navegador |
| Um motivo que o Ortus não conhece | tenta três vezes e para, com o aviso "não voltou sozinho" |
| Primeira conexão que não abre | espera o clique de quem está na tela |

**O serviço nunca sai da conta por conta própria.** Só o botão **Desconectar**
faz isso, e ele também apaga a pasta da sessão. No aplicativo, isso acontece
também quando ninguém daquele computador entra mais na clínica.

Os motivos de queda são os textos que a biblioteca entrega em `disconnected`.
As listas estão em `services/whatsapp/lib/regras.mjs` (`PEDE_PESSOA` e
`PASSAGEIRA`). Ao atualizar a biblioteca, confira se os textos mudaram: errar
para um lado só faz o Ortus tentar à toa e parar; para o outro, espera o clique.

### O que sai quando volta

Em até um minuto o agendador trabalha de novo. As agendadas com horário vencido
saem em seguida, até 20 por clínica em cada rodada, com alguns segundos entre
uma e outra. As automáticas olham para trás só até certo ponto: confirmação e
pós-consulta cobrem as últimas 48 horas, lembrete vale para consulta que ainda
vai acontecer, e aniversário é do dia. O que ficou fora dessas janelas não sai.

Quando precisa escanear de novo:

- alguém clicou em **Desconectar** na tela;
- o aparelho foi removido no celular, em Dispositivos conectados;
- o WhatsApp encerrou a sessão por conta própria, o que acontece quando o
  celular fica muitos dias sem abrir o aplicativo (hoje, cerca de 14 dias);
- a pasta da sessão sumiu ou a máquina mudou (seção 6);
- a tela mostra "Não foi possível autenticar. Gere o QR de novo."

Fechar o Ortus ou reiniciar a VM **não** desconecta.

## 8. Saúde

| O que | Como | O que mostra |
|---|---|---|
| Processo de pé | `GET http://127.0.0.1:3920/saude`, sem segredo | `200 {"ok":true}` e mais nada |
| Estado de uma clínica | `GET /sessoes/<id da clínica>` com o cabeçalho `x-ortus-whatsapp-secret` | `status` (`desconectado`, `iniciando`, `qr`, `conectado`, `falha`), `numero`, `nome`, `erro`, `agendador`, `religando` (volta sozinho), `pausa` (por que as automáticas e agendadas esperam: `sem_sinal`, `sem_nuvem`, `login`, `permissao`, `consulta`), `outro` (há outro computador mandando) e, só durante a leitura, o `qr` |
| Estado visto pelo site | `GET /api/whatsapp?clinicaId=<id>`, com o login do usuário | `configurado`, `modo` (`aplicativo`, `servidor`, `indisponivel`), `podeConectar`, `podeConversar` e o mesmo estado acima, com `offline` quando o serviço não responde; o `qr` só vai para quem pode conectar |

`/saude` não devolve conversa, telefone, sessão nem QR, e não diz se alguma
clínica está conectada: responde `ok` mesmo com todas desconectadas. Serve para
o systemd, para um monitor e para o próprio site saberem que o processo existe.

```bash
curl -s http://127.0.0.1:3920/saude
systemctl status ortus-whatsapp
journalctl -u ortus-whatsapp -n 50
```

## 9. O que aparece na tela quando algo falha

O navegador só recebe frases fixas. Saída de processo, stack, caminho de
arquivo e nome de variável ficam no servidor: no registro de falhas do site
(`falhas_servidor` e stderr, origem `whatsapp/gateway` ou `api/whatsapp`) e no
log do serviço (journald na VM; `logs/ortus.log` na pasta de dados do
aplicativo).

| Frase na tela | O que quer dizer | Onde olhar |
|---|---|---|
| O WhatsApp não funciona por este acesso | não há serviço configurado neste endereço (modo C sem esconder a aba) | variáveis da seção 3 |
| O serviço do WhatsApp não está instalado neste servidor. | o site tentou subir o serviço e faltou `server.mjs` ou as dependências (`npm --prefix services/whatsapp ci`) | registro de falhas |
| O WhatsApp ainda está abrindo. Tente de novo em alguns segundos. | o serviço não respondeu ainda (partida ou reinício) | esperar; se durar, o item abaixo |
| O serviço do WhatsApp parou. Avise o suporte. | o serviço não responde há mais de 20 segundos, ou caiu ao abrir | `systemctl status ortus-whatsapp`, log do serviço |
| O WhatsApp deste computador parou. Feche o Ortus e abra de novo. | no aplicativo, o serviço não responde há mais de 90 segundos | `logs/ortus.log` |
| O serviço do WhatsApp recusou este servidor. Avise o suporte. | o segredo do site é diferente do segredo do serviço | arquivo de ambiente dos dois |
| O WhatsApp demorou para responder. Tente de novo. | o serviço está de pé, mas não respondeu a tempo | log do serviço |
| O WhatsApp não conseguiu concluir agora. Tente de novo. | erro interno do serviço ou do navegador | registro de falhas e log do serviço |
| Não foi possível abrir o WhatsApp. Tente de novo; se continuar, avise o suporte. | o Chromium não abriu na primeira conexão (caminho errado, falta de memória, perfil em uso) | log do serviço |
| Não foi possível abrir o WhatsApp. O Ortus vai tentar de novo sozinho. | o mesmo, numa clínica que já estava conectada | log do serviço |
| O WhatsApp desconectou. O Ortus está tentando reconectar. | queda passageira (seção 7) | log do serviço (`desconectado (<motivo>)`) |
| O WhatsApp desconectou e não voltou sozinho. Conecte de novo. | três tentativas com um motivo que o Ortus não conhece | o motivo está no log: vale acrescentar às listas de `regras.mjs` |
| A sessão foi encerrada no celular. | a conta foi removida em Dispositivos conectados | conectar de novo |
| O WhatsApp pediu para conectar de novo. | a sessão guardada não vale mais | conectar de novo |
| O WhatsApp bloqueou este número. Veja o motivo no celular da clínica. | bloqueio do próprio WhatsApp | celular da clínica |
| O envio foi interrompido. Confira na conversa se a mensagem chegou. | o envio parou no meio e não deu para conferir | conversa com a pessoa |
| Só o administrador da clínica conecta ou desconecta o WhatsApp. | quem pediu não é administrador desta clínica, ou entrou nela por convite | seção 5 |
| Você não tem acesso às conversas do WhatsApp desta clínica. | falta o módulo Ficha do Paciente para essa pessoa nesta clínica | tela Equipe |
| Este servidor chegou ao limite de clínicas com o WhatsApp ligado. Avise o suporte. | o serviço já tem `WHATSAPP_MAX_SESSOES` sessões abertas | log do serviço (`sessão recusada`) |
| Clínica não encontrada. | o serviço não achou a clínica no banco | registro de falhas |

As frases do serviço que chegam à tela estão listadas em `FRASES_DO_SERVICO`
(`lib/whatsappGateway.ts`). Uma frase nova no `server.mjs` precisa entrar
nessa lista; fora dela o site mostra o aviso genérico. `testes/whatsapp.test.mjs`
confere as duas.

## 10. Limites, sem enfeite

- **Não é a API oficial do WhatsApp.** É o WhatsApp Web operado por um
  programa. O WhatsApp pode derrubar a sessão, pedir QR de novo ou **bloquear
  o número** se entender que o uso é automatizado ou abusivo. Envio em massa
  aumenta esse risco. Não há contrato, garantia de entrega nem suporte do
  WhatsApp para este uso.
- **Pode parar de funcionar sem aviso** quando o WhatsApp muda o WhatsApp Web.
  O conserto depende de atualizar a biblioteca `whatsapp-web.js`.
- **Cada clínica conectada mantém um navegador aberto** no servidor. Meça a
  memória antes de conectar várias na mesma máquina e ajuste
  `WHATSAPP_MAX_SESSOES` ao que ela aguenta.
- **No servidor as conversas não são gravadas no banco**: a tela mostra o que
  o WhatsApp Web carrega. No aplicativo elas ficam no banco local.
- **O celular da clínica continua sendo o dono da conta.** Ele precisa abrir o
  WhatsApp de tempos em tempos e pode desconectar o Ortus a qualquer momento.
- **Envios automáticos saem um por vez**, com alguns segundos entre eles, só
  dentro do horário configurado e só com o WhatsApp conectado. Com o processo
  parado, nada sai.
- **Arquivos**: até 3 MB por envio. Texto: até 4000 caracteres.
- **Mais de um computador ligado funciona, mas um basta.** A reserva na nuvem
  (seção 11) garante que cada mensagem saia uma vez só, entre computadores e
  entre o aplicativo e o servidor. O limite diário de retornos é conferido antes
  de cada rodada: com dois mandando no mesmo minuto, pode passar em algumas
  mensagens.
- **Cancelar vale quando chega.** Uma agendada cancelada num computador sem
  internet ainda pode sair por outro, até ele sincronizar.
- **Um serviço, um conjunto de sessões.** Dois serviços apontando para a mesma
  pasta de sessão brigam pelo mesmo navegador. Rode um só por pasta.

## 11. Como uma mensagem automática ou agendada sai

As regras estão em `services/whatsapp/lib/agendador.mjs` e `regras.mjs`, sem
navegador nem banco: dá para testar tudo com `npm run test:regras`.

1. **Lista.** A cada minuto o serviço lê todas as consultas que se encaixam na
   regra, em páginas. Tira as que já têm envio e só então limita a 10 por tipo
   de mensagem em cada rodada: quem está no fim da lista também chega a vez.
   Débito lançado à mão não é consulta e não recebe nada.
2. **Reserva.** Antes de mandar, grava a mensagem na nuvem com uma chave que o
   banco não deixa repetir (`whatsapp_envios`, `UNIQUE (clinica_id, chave)`);
   na agendada, muda a situação de "Agendada" para "Enviando" só se ela ainda
   for "Agendada". **Quem consegue a reserva manda; os outros passam adiante.**
   É o que permite ter mais de um computador ligado.
3. **Envio.** Relê a consulta (remarcada, cancelada ou com outro paciente no
   meio da rodada não recebe), espera alguns segundos e manda. Se alguém mexeu
   nela e a cópia daqui ainda não sabia, a decisão fica para a rodada seguinte.
4. **Resultado.** Grava "Enviada" ou "Falhou". O lembrete enviado marca também a
   consulta na Agenda (`lembretes_agenda`).

**Chaves.** Confirmação e lembrete: `<tipo>:<consulta>:<AAAAMMDDHHMM em UTC>`.
Mudança de horário: a mesma forma, com `:2`, `:3`… no fim quando a consulta
volta para um horário já avisado, ou quando a chave já saiu para quem estava no
lugar do paciente de agora. Pós-consulta: `pos_consulta:<consulta>`.
Aniversário: `aniversario:<paciente>:<ano>`. Retorno:
`retorno:<paciente>:<última consulta>`. A segunda e a terceira tentativa
terminam em `#2` e `#3`.

**A última mensagem diz o horário certo.** A chave guarda o horário que o
paciente leu. Em cada rodada, para cada consulta:

- **Nunca recebeu nada**: sai a confirmação, se foi marcada há menos de 48 horas
  e depois de a confirmação ser ligada.
- **A última mensagem traz outro horário**: sai uma **mudança de horário**, com o
  modelo da confirmação, se ela está ligada e diz o dia e a hora; senão, com um
  texto próprio. O do lembrete não serve: foi escrito para a véspera, e "amanhã"
  estaria errado. No fim vai a frase "Sua consulta mudou de horário: vale este,
  não o da mensagem anterior." Espera dois minutos sem ninguém mexer, para não
  mandar uma mensagem por tentativa de quem está remarcando. Ao abrir, olha as
  mudanças do último mês (o programa pode ter ficado fechado no recesso); depois,
  de hora em hora, as dos últimos quatro dias.
- **Está na véspera** (o prazo do lembrete): sai o lembrete, a não ser que o
  paciente já tenha sido lembrado deste horário, tenha recebido qualquer outra
  mensagem com ele dentro do prazo, ou a clínica tenha lembrado pela Agenda.
- **Mensagem que não dizia o dia, a hora nem "hoje" ou "amanhã"** não gera mudança
  de horário: não há o que corrigir.
- **A consulta trocou de paciente** (um desistiu, outro ficou com o horário): o que
  foi para o primeiro não conta para o segundo, que recebe a confirmação e o
  lembrete dele.

Mensagem mandada pela versão 0.1.0 não tem o horário na chave. Nela, o serviço
confere no texto que saiu se o dia e a hora ainda são os da consulta.

Com dois computadores, um pode estar alguns segundos atrasado. Se a última
mensagem é uma mudança que a consulta dele não mostra, ele espera. Passada uma
hora, não é atraso: corrige, uma vez só depois de cada mudança da consulta. Se é
um lembrete com o horário velho, mandado por quem não sabia da mudança, sai a
correção.

**Falha.** O serviço tenta de novo 10 minutos depois e, se falhar outra vez, 1
hora depois. São três tentativas ao todo; aí a mensagem fica como "Falhou". A
tela do WhatsApp avisa em qualquer aba até a pessoa abrir o Histórico (ou
Agendadas), que mostra o motivo. Não se repete o que não adianta (número sem WhatsApp, telefone inválido)
nem o que pode ter chegado: se o envio deu erro no meio, o serviço procura a
mensagem na conversa e, sem conseguir conferir, deixa para a pessoa.

**Presa em "Enviando".** Se o processo fecha no meio de um envio, depois de 1
hora ela vira "Falhou" com "O envio foi interrompido. Confira na conversa se a
mensagem chegou." Não é repetida sozinha.

**Sem internet no WhatsApp**, nada é tentado: as três tentativas não se gastam.

**Relógio.** Horário de envio, "hoje" e a data no texto usam o fuso da clínica
(`clinicas.fuso_horario`; Brasília se estiver vazio).

**Limite de convites de retorno por dia.** Contado no histórico: reabrir o
programa não zera, e o que o outro computador mandou também conta.

**Telefone.** 10 ou 11 dígitos é número do Brasil com DDD e ganha o 55, mesmo
quando o DDD é 55. Zero na frente sai. Com `+` ou `00` vale o código do país
escrito.

### No aplicativo de computador

A reserva é feita pelo processo principal, com o login de quem está no
computador (`desktop/lib/reservaWhatsapp.cjs`). Por isso:

- **Sem resposta da nuvem**, só continua mandando o computador que, nos últimos
  30 dias, foi o único a mandar mensagens da clínica. Se há outro, ou se a
  clínica ainda não mandou nenhuma, a mensagem espera.
- **Quem está logado precisa ter Agenda ou Ficha do Paciente** nesta clínica.
  Sem ninguém logado, ou em modo de consulta, nada sai. A tela diz o motivo.
- Com alguém de outra clínica logado, o WhatsApp continua conectado e recebendo,
  e as automáticas e agendadas desta param até alguém dela entrar.
- Computador com a versão 0.1.0 não faz a reserva nem reconhece as mensagens da
  versão nova: atualize no mesmo dia todos os que mandam WhatsApp.

## 12. Onde está cada coisa no código

| Arquivo | Papel |
|---|---|
| `services/whatsapp/server.mjs` | o serviço: sessões, conversas, envio, rotas HTTP |
| `services/whatsapp/lib/agendador.mjs`, `regras.mjs` | o que mandar, para quem, quando e quantas vezes |
| `services/whatsapp/lib/religacao.mjs` | quem caiu e quando tentar de novo |
| `services/whatsapp/lib/repositorio*.mjs`, `dbLocal.mjs` | acesso ao banco (Supabase no servidor, SQLite pelo aplicativo), com o mesmo contrato |
| `desktop/lib/reservaWhatsapp.cjs` | a reserva na nuvem, no aplicativo |
| `services/whatsapp/Dockerfile` | imagem do serviço para contêiner |
| `lib/whatsappGateway.ts` | modos, partida em desenvolvimento, chamada ao serviço, frases fixas |
| `app/api/whatsapp/route.ts` | rota do site: login, clínica, permissão por ação, limpeza das respostas |
| `lib/whatsappCliente.ts` | `WHATSAPP_ATIVO`, `situacaoWhatsapp()` (configurado, modo, estado, permissões) e `whatsappConectado()` para as outras telas |
| `lib/whatsappEnvios.ts`, `lib/whatsappTelefone.ts` | situação de um envio e telefone, do lado da tela |
| `app/whatsapp/` | a tela (Conversas, Automáticas, Agendadas, Histórico) |
| `desktop/lib/whatsapp.cjs` | partida do serviço dentro do aplicativo |
| `testes/whatsapp.test.mjs` | regras, dois computadores, reserva, religação e o serviço inteiro sobre peças de mentira |
| `deploy/oracle/ortus-whatsapp.service` | unidade do systemd para a VM |
| `docs/ORACLE.md`, seção 11 | passo a passo de instalação do serviço na VM (navegador, dependências, unidade) |
