# Instalação do Ortus

Existem quatro formas de usar o sistema. Escolha pelo ambiente da clínica.

| Forma | Para quem | Precisa instalar? |
|---|---|---|
| **Site (navegador)** | quem só quer acessar de qualquer lugar | não |
| **App Windows** | computador da recepção/consultório (alvo principal) | sim (`.exe`) |
| **App macOS** | consultório com Mac | sim (`.dmg`) |
| **App Linux** | máquinas Linux | sim (AppImage/.deb) |

> O app é o recomendado para o dia a dia: ele funciona **sem internet** e faz
> backup automático. O site depende da conexão.

---

## 1. Site no navegador (nada a instalar)

1. Abra `https://ortus.digital`.
2. Entre com o e-mail e a senha da clínica.
3. Se a conta tiver mais de uma unidade, escolha a clínica.

**Limitação:** sem internet não abre. Sem tela de sincronização.

---

## 2. App Windows (`.exe`)

### O que você recebe
`Ortus-Setup-<versão>.exe` (≈360 MB, gerado pela máquina de build ou pelo
GitHub Actions).

### Instalação

1. **Copie o `.exe`** para a máquina da clínica (pendrive, rede interna ou
   download).
2. Dê **duplo clique**.
   - **Instalador sem assinatura digital** (build de teste): o Windows mostra
     *"O Windows protegeu o seu PC"*. Clique em **Mais informações** →
     **Executar assim mesmo**.
   - **Instalador assinado**: o aviso mostra a empresa como fornecedor
     verificado. Com um certificado novo, o SmartScreen ainda pode avisar nas
     primeiras semanas, até a reputação se formar (detalhes em
     [`desktop/README.md`](../desktop/README.md#assinatura-digital-windows)).
   - Para conferir: botão direito no `.exe` → **Propriedades → Assinaturas
     Digitais**.
3. No assistente:
   - **Destino:** deixe o padrão (`%LOCALAPPDATA%\Programs\Ortus`) ou escolha
     outra pasta. **Não é preciso ser administrador.**
   - Marque **Criar atalho na área de trabalho**.
   - **Instalar**.
4. Ao terminar, o Ortus abre sozinho (e fica no menu Iniciar como **Ortus**).

### Primeiro acesso

1. **Ligue a internet** (o primeiro login sempre exige).
2. Entre com **e-mail e senha** da clínica.
3. O app baixa a clínica inteira para o computador. O indicador no canto
   inferior direito mostra **"Sincronizando"** e depois **"Sincronizado"**.
   - Só libere o uso depois de aparecer **Sincronizado**.
4. Se for trocar a senha temporária, o app pede antes de abrir.

Depois do primeiro acesso, sem internet o app entra com a mesma conta e a
mesma senha, e o trabalho sobe para a nuvem quando a conexão voltar.

### Conectar o WhatsApp

1. Aba **WhatsApp** no menu.
2. Clique em **Conectar** e leia o **QR Code** com o celular da clínica
   (WhatsApp → Dispositivos conectados → Conectar dispositivo).
3. Depois de conectar, a sessão fica salva: fechar o Ortus **não** desconecta.

### Atualizar

Quando sai uma versão nova, o indicador do canto e **Configurações →
Sincronização** avisam e mostram o botão **Baixar** (o aviso existe a partir da
versão 0.2.0; antes dela, a troca é à mão).

1. Baixe o instalador novo.
2. **Feche o Ortus** e rode o instalador por cima. Os dados em
   `%APPDATA%\Ortus` são preservados (banco, fotos, sessão do WhatsApp), e o
   que ainda não tinha subido continua na fila.
3. Deixe o computador na internet até aparecer **Sincronizado**: a primeira
   abertura de uma versão nova pode baixar a clínica inteira de novo.

Atualize **todos os computadores da clínica na mesma semana**. A versão
instalada aparece no indicador do canto e em Configurações → Sincronização.

### Desinstalar

**Configurações → Aplicativos → Ortus → Desinstalar.**
Os dados **permanecem** em `%APPDATA%\Ortus`.

Antes de apagar essa pasta, abra **Configurações → Sincronização** e confira
que não há alteração aguardando envio, item para decidir nem arquivo parado: o
que ainda não subiu só existe neste computador. O que já subiu continua na
nuvem.

### Requisitos

- Windows 10/11, 64 bits
- ~1,2 GB de espaço livre
- 4 GB de RAM

---

## 3. App macOS (`.dmg`)

### Instalação

1. Abra `Ortus-<versão>-arm64.dmg` (Apple Silicon) ou `-x64.dmg` (Intel).
2. **Arraste o Ortus** para a pasta **Aplicativos**.
3. Na primeira abertura, **clique com o botão direito → Abrir** → **Abrir**.
   - Se preferir pelo Terminal:
     `xattr -dr com.apple.quarantine /Applications/Ortus.app`
4. Primeiro acesso e WhatsApp: **iguais aos do Windows** (seção anterior).

### Onde ficam os dados
`~/Library/Application Support/Ortus` — banco, fotos, sessão do WhatsApp,
segredos e logs.

### Atualizar / desinstalar
Substitua o `Ortus.app` por uma versão nova (os dados ficam fora do app).
Para desinstalar, arraste o app para a lixeira; apague a pasta de dados se
quiser remover tudo.

### Requisitos
macOS 12+, 1,2 GB livres.

---

## 4. App Linux

### AppImage (não precisa instalar)

```bash
chmod +x Ortus-<versão>-x64.AppImage
./Ortus-<versão>-x64.AppImage
```

### .deb (Debian/Ubuntu)

```bash
sudo dpkg -i ortus_<versão>_amd64.deb
ortus
```

### Observações
- Se aparecer erro de *sandbox*, rode com `--no-sandbox`.
- Os dados ficam em `~/.config/Ortus`.
- O Chromium embutido exige as bibliotecas padrão de GUI (`libgtk-3`, `libnss3`).

---

## 5. Modo desenvolvimento (para quem mexe no código)

```bash
npm install
npm --prefix services/whatsapp ci
node scripts/desktop-chromium.mjs --atual
npm run desktop        # abre o shell Electron com hot reload
```

> Se o terminal tiver `ELECTRON_RUN_AS_NODE=1` definido, use
> `env -u ELECTRON_RUN_AS_NODE npm run desktop`.

Dados ficam em uma pasta separada (`OrtusDesktopDev`) para não misturar com uma
instalação real.

---

## 6. Gerar os instaladores

Rode **no sistema do alvo** (o `.exe` só sai no Windows ou no CI):

```bash
# 1. variáveis públicas (nunca a service role: o build recusa)
export NEXT_PUBLIC_SUPABASE_URL=https://SEU_PROJETO.supabase.co
export NEXT_PUBLIC_SUPABASE_ANON_KEY=...
export NEXT_PUBLIC_APP_URL=https://ENDERECO_DO_SITE   # onde o aplicativo guarda arquivos, gera links e procura versão nova

# 2. dependências do WhatsApp + Chromium da plataforma
npm --prefix services/whatsapp ci
node scripts/desktop-chromium.mjs

# 3. testes, build e empacotamento
npm run desktop:teste
npm run desktop:mac                            # .dmg + .zip
ORTUS_ASSINATURA=nenhuma npm run desktop:win   # .exe NSIS de teste, sem assinatura
npm run desktop:linux                          # AppImage + .deb
```

O build roda o `next build` com um ambiente sem os segredos do servidor e
confere duas vezes (depois do build e antes de montar o instalador) que nenhum
`.env` nem valor de segredo foi para o pacote. Se encontrar, para e mostra o
nome da variável e o arquivo — nunca o valor.

**Assinatura do `.exe`:** com `ORTUS_ASSINATURA=certificado` ou `azure` o build
assina e **falha** se faltar algum segredo; sem a variável, assina quando o
ambiente tem todos os dados de uma opção, para quando tem só parte deles e,
sem nenhum, sai sem assinatura com aviso. As opções (certificado OV/EV ou Azure
Trusted Signing), o custo e o efeito no SmartScreen estão em
[`desktop/README.md`](../desktop/README.md#assinatura-digital-windows).

Sem `NEXT_PUBLIC_APP_URL` (ou com um endereço que não seja `https`) o build
para: o aplicativo não teria para onde mandar os arquivos.

Sem um Windows à mão, o caminho é o workflow **Ortus Desktop (Windows)** no
GitHub Actions (`.github/workflows/desktop-windows.yml`, na raiz do
repositório). Configure em *Settings → Secrets and variables → Actions →
Variables*: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPORTE_WHATSAPP_1` e `_2`; e, para assinar,
`ORTUS_ASSINATURA` com os segredos da opção escolhida. O artefato sem
assinatura sai com `-SEM-ASSINATURA` no nome.

Lançar uma versão (tag, teste, publicação e o aviso dentro do aplicativo) tem o
passo a passo em [`desktop/README.md`](../desktop/README.md#lançar-uma-versão).

---

## 7. Várias máquinas na mesma clínica

Pode instalar em quantos computadores quiser. **Cada máquina tem o seu banco
local**, e todas conversam com o mesmo Supabase.

- O que uma máquina faz **chega nas outras** em ~5 segundos (com internet).
- Sem internet, cada uma trabalha sozinha e envia quando a conexão voltar.
- Exclusões feitas em uma máquina **chegam às outras** (não ressuscitam).
- Se duas pessoas mudarem **campos diferentes** do mesmo registro, os dois
  ficam. Se mudarem **o mesmo campo**, vale o editado por último, pela hora do
  servidor, e a outra versão fica em **Configurações → Sincronização** para
  você decidir.
- Se duas pessoas marcarem **o mesmo horário** sem internet, as duas consultas
  entram: a segunda como encaixe, com aviso.
- Se a nuvem **recusar** uma alteração (assinatura em modo de consulta, usuário
  sem permissão, regra da clínica), ela sai da fila e aparece na mesma tela com
  o motivo. A alteração continua no computador até você **tentar enviar de
  novo** ou **descartar**; o programa não fica reenviando sozinho.
- **Documentos e fotos** anexados sem internet ficam no computador e vão para o
  site quando a conexão volta. O que foi anexado em outro computador desce na
  primeira vez que alguém abre, e depois abre também sem internet.
- **Várias pessoas no mesmo computador**: cada uma vê só o que é das clínicas
  dela. O que uma deixou por enviar sobe com o login de outra da mesma clínica,
  quando a permissão deixa; senão, espera ela entrar de novo.
- Quem **perde o acesso** a uma clínica deixa de ter os dados dela no computador
  na sincronização seguinte.

Detalhes técnicos ficam em [`desktop/README.md`](../desktop/README.md).

---

## 8. Checklist depois de instalar

- [ ] Instalador assinado (se for o caso): **Propriedades → Assinaturas Digitais** mostra a empresa
- [ ] Login feito com internet
- [ ] Indicador mostra **Sincronizado**
- [ ] Um paciente de teste aparece no Supabase
- [ ] Aba WhatsApp conectada pelo QR
- [ ] Mensagem de teste enviada
- [ ] Fechou e abriu o app: WhatsApp continua conectado
- [ ] Desligou a internet: agenda e pacientes continuam abrindo
- [ ] Alterou sem internet e religou: a alteração aparece no site uma vez só
- [ ] Anexou um documento sem internet e religou: ele abre no site
- [ ] **Configurações → Sincronização**: nada aguardando envio, nada para decidir e a versão certa

O roteiro completo de aceite (com conflito forçado e o que cada passo prova)
está em [`desktop/README.md`](../desktop/README.md#roteiro-de-teste-real-aceite).

---

## 9. Problemas comuns

| Sintoma | O que fazer |
|---|---|
| Windows bloqueia o instalador | sem assinatura: *Mais informações → Executar assim mesmo*; assinado e novo: o aviso diminui conforme a reputação se forma |
| Aviso “O servidor local não reconheceu esta janela” | feche e abra o Ortus; se voltar, envie o log (menu **Ajuda → Abrir pasta de dados → logs**) |
| “O banco deste computador estava danificado e foi refeito” | acontece depois de faltar energia no meio de uma gravação: deixe na internet até aparecer **Sincronizado** e confira o último trabalho; o arquivo antigo fica guardado por 30 dias na pasta de dados |
| “Falha no backup” só na rede da clínica | o antivírus ou a rede está bloqueando: peça para liberar o endereço do site do Ortus e `*.supabase.co`. O que foi feito continua guardado e sobe depois |
| “O relógio deste computador está adiantado/atrasado” | acerte a data e a hora do Windows (de preferência automáticas) |
| Arquivo em “Arquivos com problema” | leia o motivo (espaço cheio, permissão, tipo de arquivo), resolva e use **Tentar de novo** |
| Conectar Spotify ou YouTube diz que a porta 3000 está em uso | outro programa ocupou a porta: feche-o e abra o Ortus de novo. O resto do Ortus funciona normalmente |
| Itens “Recusada: modo de consulta” | regularize em **Assinatura** e use **Tentar enviar de novo** |
| Build para em “NEXT_PUBLIC_APP_URL precisa ser…” | informe o endereço do site publicado, com `https` |
| Build para em “verificação de segredos” | um `.env` ou o valor de um segredo foi parar no pacote: o relatório diz a variável e o arquivo |
| Build para em “A assinatura digital foi pedida” | falta o segredo listado; para um teste, `ORTUS_ASSINATURA=nenhuma` |
| macOS diz que o app "não pode ser aberto" | botão direito → Abrir, ou `xattr -dr com.apple.quarantine /Applications/Ortus.app` |
| Tela "Entre para sincronizar" e não sai | conecte a internet e entre novamente |
| WhatsApp não abre o QR | aba WhatsApp → **Desconectar** → conectar de novo |
| App abre e fecha na hora | verifique `%APPDATA%\Ortus\logs\ortus.log` (ou `~/Library/Application Support/Ortus/logs/ortus.log`) |
| Muitos itens “Para decidir” | duas pessoas mudando o mesmo campo dos mesmos registros; ver a tela de Sincronização |
| Instalador não foi gerado | rode no Windows/CI: o macOS não monta NSIS sem wine |
