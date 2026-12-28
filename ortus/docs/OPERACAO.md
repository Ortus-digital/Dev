# Operação: saúde, vigia, cópia de segurança e custos

Para os donos da plataforma. Diz como saber que algo parou, como funcionam a
cópia de segurança e a devolução do que foi apagado, por quanto tempo um dado
apagado continua nas cópias e onde ver o uso e a cobrança do R2 na Cloudflare.

Código: `api/src/saude` (saúde, vigia e alertas), `api/src/backup`, `api/src/comum/rotinas.service.ts`,
`api/src/comum/registro.service.ts`. Publicar, voltar uma versão e as cópias do banco inteiro estão em
[`deploy/README.md`](../deploy/README.md); o WhatsApp, em `docs/WHATSAPP.md`.

Escrito em 18/11/2026 e atualizado em 28/12/2026. Onde aparece **conferir**, a informação não foi
confirmada na fonte (painel ou documentação do fornecedor) ou pode ter mudado.

---

## 1. Quem percebe o quê

| O que para | Quem percebe | Como você fica sabendo |
|---|---|---|
| O site inteiro (VM desligada, publicação quebrada) | monitor externo em `GET /api/saude` | e-mail do monitor |
| Banco (Postgres) | `GET /api/saude` responde 503; o vigia também | e-mail do monitor; e-mail do vigia só para `ALERTA_EMAILS` (seção 3.3) |
| O agendador inteiro (nenhuma rotina roda, nem o vigia) | `GET /api/saude`: `"agendador": "atrasado"` e 503 | e-mail do monitor |
| Lembretes, assinaturas, cópia de segurança, cópia do banco ou rotina rápida | vigia: sem execução dentro da tolerância, execução com erro ou que não terminou | e-mail do vigia |
| A cópia de segurança do dia falhou | a própria rotina | e-mail na hora |
| Falta configurar algo no servidor (endereço, Resend, chave de cifra, R2 pela metade, pagamento) | vigia | e-mail do vigia; `GET /api/saude` responde `"configuracao": "incompleta"` |
| Pagamento a conferir, compra paga sem conta, link de acesso que não saiu | quem recebeu o pagamento; o vigia confere depois | e-mail na hora |
| Muitas falhas de servidor | vigia: mais de 20 desde a última conferência | e-mail do vigia |
| Gateway do WhatsApp (modo servidor) | vigia: o `/saude` do gateway falha duas vezes seguidas | e-mail do vigia |
| E-mail (Resend) sem configuração | vigia | sem Resend nenhum e-mail sai: aparece no painel (aba Operação) e no `GET /api/saude` |

O vigia não confere a si mesmo. Se ele parar, quem percebe é o
`GET /api/saude` — e só se houver um monitor externo chamando essa rota.
Sem monitor externo, uma VM desligada não avisa ninguém.

---

## 2. `GET /api/saude` — para o monitor externo

Pública, sem segredo e sem login.

```json
{"ok":true,"banco":"ok","configuracao":"ok","agendador":"ok","versao":"0.2.0+abc1234","verificado_em":"2026-12-28T06:30:00.000Z"}
```

| Campo | Valores | O que quer dizer |
|---|---|---|
| `banco` | `ok`, `erro` | o banco respondeu em até 5 s, ou não |
| `configuracao` | `ok`, `incompleta` | existem as variáveis sem as quais as rotinas não funcionam (`CRON_SECRET` e um endereço público) e o vigia não tem item obrigatório em aberto (`config:…`, seção 3.1). A resposta nunca diz qual falta |
| `agendador` | `ok`, `atrasado`, `falhou`, `sem_registro`, `desconhecido` | último batimento do vigia em `rotinas_execucoes`: dentro da tolerância; fora dela; terminou com erro ou não terminou; o vigia nunca rodou; não deu para ler |
| `versao` | ex.: `0.2.0+abc1234` | a versão e o commit publicado |
| `ok` | `true`, `false` | `banco`, `configuracao` e `agendador` em `ok` |

Tolerância do vigia: 1 h, com o timer rodando a cada 15 minutos.

| Status | Quando |
|---|---|
| 200 | o banco respondeu e o vigia não está atrasado nem falhando. Pode vir com `"ok": false`: falta configuração, o vigia nunca rodou ou o batimento não pôde ser lido |
| 503 | o banco não respondeu; ou o vigia, que já rodou alguma vez, está atrasado ou falhou |

- Nunca traz dado de clínica, e-mail, contagem nem nome ou valor de variável.
- `Cache-Control: no-store`. Chamadas em rajada reaproveitam a mesma medição
  por 10 segundos: o banco não é consultado a cada chamada.
- `HEAD /api/saude` devolve o mesmo status, sem corpo.
- Logo depois da primeira publicação, até o vigia rodar uma vez, a resposta é
  200 com `"agendador": "sem_registro"` e `"ok": false`.
- Quando o banco não responde, a falha vai para o journal; a resposta continua sendo só o 503.
- `GET /api/saude/viva` só diz se a API está de pé e o banco responde, sem olhar vigia, configuração nem rotina: é o que o
  comando de publicar pergunta à versão nova.

Testar:

```
curl -sS -w '\nHTTP %{http_code}\n' https://ortus.exemplo.com.br/api/saude
```

### 2.1 Monitor externo

Num serviço gratuito (UptimeRobot, Better Stack ou outro), crie um monitor:

- tipo HTTP(S), endereço `https://<seu domínio>/api/saude`;
- intervalo de 5 minutos;
- fora do ar = qualquer resposta que não seja 2xx, ou nenhuma resposta;
- aviso por e-mail para os donos.

Se o plano do monitor tiver verificação de palavra-chave, exija também
`"ok":true` no corpo: assim ele pega configuração incompleta e vigia que nunca
rodou, casos que respondem 200. **Conferir** se o plano gratuito do serviço
escolhido (UptimeRobot, Better Stack ou outro) inclui palavra-chave: as
páginas de preço não concordam entre si.

Como ler o aviso do monitor: abra a rota no navegador.

| Corpo | O que parou |
|---|---|
| sem resposta | a VM, o Nginx ou a API (`systemctl status ortus-api ortus-site`) |
| `"banco":"erro"` | o Postgres (`systemctl status postgresql`), ou a `DATABASE_URL` em `/etc/ortus/api.env` |
| `"banco":"ok"` e `"agendador":"atrasado"` | o site está de pé, mas as rotinas pararam (seção 4) |
| `"agendador":"falhou"` | o vigia roda, mas quebra no meio: veja `falhas_servidor`, origem `rotina/vigia` |

---

## 3. `GET /api/saude/vigia` — o vigia

Só o agendador chama: `Authorization: Bearer <CRON_SECRET>`. Sem o
cabeçalho certo a resposta é 401; sem a variável no ambiente, 401 para
qualquer um. Roda a cada 15 minutos (seção 4).

### 3.1 O que confere

| Chave do alerta | Abre quando | Fecha quando |
|---|---|---|
| `rotina:lembretes`, `rotina:assinaturas`, `rotina:backup`, `rotina:rapida` | o último batimento em `rotinas_execucoes` não existe, é mais velho que a tolerância, terminou com `ok = false`, ou começou há mais de 20 min e não terminou. A rotina rápida só abre se nenhuma execução deu certo dentro da tolerância | o último batimento está dentro da tolerância e não falhou |
| `config:<item>` | falta algo sem o que uma parte do Ortus não funciona: endereço, Resend, chave de cifra que não abre os segredos guardados, R2 pela metade, pagamento fora (sem credencial, ou com o Access Token recusado pelo Mercado Pago) com rede sendo cobrada | o item foi completado |
| `aviso:<item>` | o Ortus funciona, mas falta algo: R2, chave de cifra ainda sem uso, venda fechada, Google Agenda ligado sem credencial, SMS pela metade, `ALERTA_EMAILS` | o item foi completado |
| `falhas` | mais de 20 linhas em `falhas_servidor` desde a última conferência (no mínimo 1 h, no máximo 26 h) | 10 ou menos (a folga evita abrir e fechar a cada execução) |
| `copia_banco` | a última cópia do banco inteiro tem mais de 30 h, saiu vazia, ou a API não consegue olhar a pasta | há uma cópia nova |
| `disco` | sobra menos de 10% no disco do banco, das cópias ou dos arquivos | sobra 12% ou mais |
| `whatsapp` | o `GET /saude` do gateway falha duas vezes seguidas (3 s entre as tentativas, 5 s de limite em cada) | o gateway responde |
| `pagamento:<nº>`, `compra:<pedido>`, `acesso:<pedido>`, `cobranca_emails` | a cobrança deixou algo para uma pessoa resolver (seção 9) | foi resolvido no painel |

Tolerâncias, em horas: lembretes e assinaturas, 20; cópia de segurança, 26; cópia do banco, 30; vigia e rápida, 1.

Detalhes:

- **Batimento** é uma linha em `rotinas_execucoes`, gravada por
  `rotinas.service.ts` a cada passada. Simulação (lembretes sem
  `enviar=true`, assinaturas com `simular=true`) e chamada limitada a uma
  clínica não gravam batimento: não são a passada do dia.
- **Passada pela metade não é sucesso.** Se a cota da Resend ou o tempo
  acabou, a rotina termina com `ok = false`, o alerta diz quantos envios
  ficaram e a passada seguinte continua dali. Endereço de paciente que a
  Resend não aceita não conta como falha da rotina: fica em `recusados` e em
  `falhas_servidor`.
- **Gateway** só é conferido quando `WHATSAPP_GATEWAY_URL` e
  `WHATSAPP_GATEWAY_SECRET` estão preenchidos. Sem ele não há o que vigiar.
- **Assinaturas** divide o tempo da passada: a conferência com o Mercado Pago
  usa no máximo a metade, e o que ela não alcançar vai primeiro na passada
  seguinte (`conferencia_incompleta` no resumo; não conta como falha). Criar a
  conta de quem pagou e mandar os e-mails têm vez em toda passada. Se o Mercado
  Pago não responder a três perguntas seguidas, ela para de perguntar e termina
  com `ok = false` (`provedor_sem_resposta`).
- **E-mail de cobrança** (`cobranca_emails`) abre quando um aviso gastou as 6
  tentativas ou não tem para quem ir, e fecha quando ele sai ou perde o sentido
  (a fatura foi paga, por exemplo). Veja 9.5.
- **Falhas** contam todas as origens, inclusive as do próprio vigia (uma
  recusa da Resend, por exemplo). A descrição traz as três origens mais
  frequentes, que são nomes de rota, sem dado pessoal.

### 3.2 Alertas e e-mails

- `alertas_operacao` guarda só o que está aberto: uma linha por chave, e a
  chave é a primária — dois vigias rodando juntos não duplicam o alerta.
  Fechar é apagar a linha. O histórico fica nos e-mails, em
  `rotinas_execucoes` e em `falhas_servidor`.
- **Quando um alerta abre:** um e-mail por assunto (o que parou, o que falta
  configurar, o que a cobrança deixou), com a descrição de cada item. Antes de
  enviar, o vigia marca `avisado_em`: com duas execuções ao mesmo tempo, só uma
  manda.
- **Enquanto o problema durar**, o e-mail volta uma vez por dia (a cada 20 h,
  para caber no atraso do agendador). Os itens `aviso:` saem uma vez só.
- **Na hora:** pagamento a conferir, compra paga sem conta, link de acesso que
  não saiu e cópia de segurança que falhou não esperam o vigia
  (`alertarDonos`, em `api/src/saude/alertas.service.ts`). O que não sair na hora, o vigia manda.
- **Se a Resend recusar ou não responder:** o alerta continua aberto,
  `avisado_em` volta a vazio, a resposta traz `"nao_enviados": 1` em `email`
  e o motivo em `avisos`, e a recusa vai para `falhas_servidor`. A execução
  seguinte tenta de novo.
- **Quando um alerta fecha** e o aviso de abertura tinha saído: "[Ortus] Tudo
  voltou ao normal" se nada mais estiver aberto; "[Ortus] De volta ao normal:
  <item>", com a lista do que continua com problema, se ainda houver alerta
  aberto. Alerta que fecha sem nunca ter sido avisado não gera e-mail de
  volta, e configuração completada ou caso de cobrança resolvido também não. O
  e-mail de volta que falha não é repetido (a linha já foi apagada); a resposta
  e `falhas_servidor` registram.
- **Para quem:** `ALERTA_EMAILS` (separados por vírgula); com ela vazia, o
  e-mail de login de cada profissional com `is_super_admin = true`.
- **O que o e-mail leva:** nome do item, horário, contagens, nomes de rota e,
  na cobrança, o número do pagamento no provedor. Nada de clínica nem de
  paciente.
- O botão do e-mail abre `/super-admin?aba=operacao`; no assunto de cobrança,
  `/super-admin?aba=assinaturas`.

### 3.3 Banco fora

Com o banco fora, o vigia não lê nem grava nada: responde 503 e não deixa
batimento. O e-mail dos donos mora no banco, então o aviso só sai para quem
estiver em `ALERTA_EMAILS` — **defina essa variável** para receber esse
e-mail. A API lembra que já avisou (até reiniciar) e, quando o banco volta,
"Banco de dados" entra no e-mail de volta ao normal. O caminho que não depende
de nada disso é o monitor externo, que recebe 503 em `/api/saude`.

### 3.4 Limpeza

A cada execução o vigia apaga as linhas de `falhas_servidor` com mais de 30
dias e as de `rotinas_execucoes` com mais de 90. Se o vigia parar, a limpeza
para junto.

### 3.5 Resposta

| Campo | O que é |
|---|---|
| `ok` | o vigia conferiu tudo (banco de pé, sem exceção) |
| `banco` | o banco respondeu |
| `tudo_normal` | nenhum alerta aberto depois desta execução |
| `alertas_abertos`, `alertas_novos`, `alertas_fechados` | contagens desta execução |
| `email.configurado`, `email.destinatarios`, `email.enviados`, `email.nao_enviados` | Resend configurada; quantos destinatários (só contados quando havia e-mail a mandar); e-mails que saíram; e-mails que deviam ter saído e não saíram |
| `conferido.rotinas`, `conferido.whatsapp`, `conferido.falhas`, `conferido.janela_horas` | quantas rotinas foram olhadas, se o gateway foi conferido, falhas desde a última conferência e de quantas horas foi essa janela |
| `limpeza.falhas_apagadas`, `limpeza.execucoes_apagadas` | linhas apagadas pela limpeza |
| `itens` | alertas abertos: `chave`, `rotulo`, `detalhe`, `desde`, `avisado` |
| `avisos` | frases sobre o que não deu certo (e-mail que não saiu, banco fora) |

| Status | Quando |
|---|---|
| 200 | conferiu, com ou sem alerta aberto |
| 401 | sem o segredo do agendador |
| 500 | parou no meio; o motivo está em `falhas_servidor`, origem `rotina/vigia` |
| 503 | o banco não respondeu; nada foi gravado |

O `deploy/chamar-rotina.sh` leva para o journal só os números e os
verdadeiro/falso dessa resposta (por exemplo `alertas_abertos=1
email.enviados=1 itens[]=1`). O texto dos itens não vai para o journal.

### 3.6 Primeira execução

Logo depois de publicar, uma rotina que ainda não rodou aparece como
"nenhuma execução registrada" e abre alerta. Para não receber esse e-mail,
rode cada rotina uma vez antes de ligar o vigia
(`sudo systemctl start ortus-assinaturas.service ortus-backup.service
ortus-rapida.service`; os lembretes escrevem para os pacientes, então deixe a
primeira execução para o horário dela), ou aceite o primeiro aviso: o "voltou
ao normal" chega quando a rotina rodar.

### 3.7 Rodar à mão

O script lê o segredo do arquivo de ambiente; não ponha o segredo na linha de
comando:

```
sudo systemctl start ortus-vigia.service
```

```
sudo journalctl -u ortus-vigia.service -n 5 --no-pager
```

---

## 4. Agendador

Timers do systemd, criados pelo comando de publicar:

| Rotina | Rota | Quando | Unidade |
|---|---|---|---|
| Cópia do banco inteiro | (não passa pela API) | todo dia 05:30 UTC (2h30 de Brasília) | `ortus-copia` |
| Cópia de segurança por clínica | `/api/backup/processar` | todo dia 06:00 e 08:00 UTC (3h e 5h de Brasília) | `ortus-backup` |
| Assinaturas e cobranças | `/api/assinaturas/processar` | todo dia 09:00 e 15:00 UTC (6h e 12h de Brasília) | `ortus-assinaturas` |
| Lembretes de consulta | `/api/lembretes/processar?enviar=true` | todo dia 13:00, 16:00 e 19:00 UTC (10h, 13h e 16h de Brasília) | `ortus-lembretes` |
| Vigia da operação | `/api/saude/vigia` | a cada 15 minutos e 3 minutos depois do boot | `ortus-vigia` |
| Rotina rápida (fila do Google Agenda, horários ocupados lidos do Google, aviso do suporte e cópia que parou no meio) | `/api/rotinas/rapida` | a cada 2 minutos | `ortus-rapida` |

A segunda passada de cada rotina só faz o que sobrou da primeira: ninguém
recebe o mesmo lembrete nem a mesma cobrança duas vezes, e a cópia do dia é
uma só. Conferir:

```
systemctl list-timers 'ortus-*' --no-pager
```

```
sudo journalctl -u ortus-copia -u ortus-backup -u ortus-lembretes -u ortus-assinaturas -u ortus-vigia -u ortus-rapida --since "2 days ago" --no-pager
```

---

## 5. Onde ver falhas, batimentos e alertas

As três tabelas são escritas só pelo servidor e lidas só por super-admin logado
(`banco/migrations/20261122_operacao.sql`); a aba Operação do painel mostra as
três. Para consultar direto, `sudo -u postgres psql ortus`. Estas só leem:

Alertas abertos:

```sql
SELECT chave, parado_desde, avisado_em, detalhe FROM alertas_operacao ORDER BY parado_desde;
```

Último batimento de cada rotina:

```sql
SELECT DISTINCT ON (rotina) rotina, iniciou_em, terminou_em, ok, resumo
  FROM rotinas_execucoes ORDER BY rotina, iniciou_em DESC;
```

Falhas das últimas 24 h, por origem:

```sql
SELECT origem, count(*) AS falhas, max(criado_em) AS ultima
  FROM falhas_servidor WHERE criado_em > now() - interval '24 hours'
 GROUP BY origem ORDER BY falhas DESC;
```

As falhas mais recentes de uma origem:

```sql
SELECT criado_em, mensagem, codigo, tipo, onde, clinica_id, extra
  FROM falhas_servidor WHERE origem = 'rotina/lembretes' ORDER BY criado_em DESC LIMIT 20;
```

O que há em `falhas_servidor`: origem (rota ou rotina), mensagem, código,
tipo e a linha do código onde quebrou. O registro (`lib/registro.ts`) troca e-mail, CPF, CNPJ, telefone, token, chave, URL do banco e UUID por
marcadores antes de gravar, e nunca grava o objeto de erro inteiro.
`clinica_id` é o número interno da clínica, quando houver.

Cada falha também vai para o journal, numa linha JSON com `"nivel":"erro"`:
`sudo journalctl -u ortus-api -n 200 --no-pager | grep '"nivel":"erro"'`.

### 5.1 Quando chega um alerta

| Alerta | Onde olhar primeiro |
|---|---|
| Lembretes ou assinaturas sem execução | `systemctl list-timers 'ortus-*'` e `journalctl -u ortus-lembretes -n 50` (ou `ortus-assinaturas`) |
| Cópia do banco atrasada, ou disco acabando | `journalctl -u ortus-copia -n 20`, `ls -lh /var/lib/ortus/backup` e `df -h /` |
| Execução que terminou com erro | o `resumo` do batimento (consulta da seção 5) e `falhas_servidor` com origem `rotina/<nome>` ou a da rota |
| "O limite de envios da Resend acabou" | o plano da Resend não cobre o volume do dia. O que sobrou sai nas passadas seguintes, quando a cota voltar; se repetir, mude de plano |
| Cópia de segurança falhou | `falhas_servidor` com origem `backup` ou `rotina/backup`. "Não saiu do banco para o armazenamento": R2 fora ou credencial errada; a cópia está inteira no banco e a próxima passada tenta de novo |
| Configuração do servidor | o próprio texto do alerta diz qual variável falta. Edite `/etc/ortus/api.env` (`sudoedit`) e `sudo systemctl restart ortus-api` |
| Pagamento a conferir, compra sem conta, link ou e-mail de cobrança que não saiu | painel SaaS → Assinaturas (seção 9) |
| "O Mercado Pago não aceita o Access Token em uso" | Painel SaaS → Integrações: copie de novo o Access Token das credenciais de produção (a Public Key é outra) e salve. Até lá a venda fica fechada e ninguém entra em modo de consulta por atraso |
| Execução que não terminou | o processo foi interrompido: tempo limite (`TimeoutStartSec` da unidade) ou a API reiniciada no meio |
| Falhas do servidor | a consulta por origem da seção 5 |
| Gateway do WhatsApp | `systemctl status ortus-whatsapp`, `curl -s http://127.0.0.1:3920/saude` e `docs/WHATSAPP.md`, seções 7 e 8 |
| Banco de dados | `systemctl status postgresql`, `df -h /` e a `DATABASE_URL` em `/etc/ortus/api.env` |

### 5.2 Qual variável é cada item

A aba Operação do painel diz o que falta em palavras. O nome da variável está
aqui (e no **Copiar detalhe** de cada alerta):

| Item na tela | Variável |
|---|---|
| Rotinas agendadas | `CRON_SECRET` |
| Endereço do site | `NEXT_PUBLIC_APP_URL` |
| Envio de e-mail | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` |
| Segredos guardados | `ORTUS_CHAVE_CIFRA` |
| Arquivos | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`; sem elas, `ORTUS_ARQUIVOS_PASTA` |
| SMS | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` |
| Quem recebe os alertas | `ALERTA_EMAILS` |

Pagamento e Google Agenda se completam em Painel SaaS → Integrações.

---

## 6. Cópia de segurança

Há três camadas:

1. a cópia do Ortus, uma por dia, com todas as tabelas: é a que devolve o que
   alguém apagou (6.1);
2. a cópia do banco inteiro, uma por dia, em arquivo: é a que refaz o banco (6.2);
3. as fotos e os documentos (6.3).

As duas primeiras moram na mesma máquina do banco enquanto o R2 não estiver
configurado: leve uma para fora de tempos em tempos.

### 6.1 A cópia do Ortus (`api/src/backup` e a migration `20261227_backup`)

**O que copia.** Todas as tabelas de clínica, no mesmo instante, de todas as
clínicas juntas: `backup_tabelas()` diz quais são, e tabela nova entra
sozinha. Ficam de fora só registros técnicos (falhas, batimentos, alertas,
filas do Google, limites, marcas de exclusão do aplicativo) e os links de
anamnese. As contas de acesso entram sem a senha: servem para refazer os
logins num banco novo.

**Onde guarda.** Com o R2 configurado, no bucket privado, em
`backups/<id>/<tabela>-<parte>.json.gz`; o banco fica só com a lista das
partes e o resumo (SHA-256) de cada uma. Assim a cópia sobrevive a um problema
no banco. **Sem o R2, ela fica no próprio banco**: se o banco se perder, a
cópia vai junto, e o vigia avisa (`aviso:arquivos`).

**Quando.** O agendador tira uma por dia, de madrugada. A segunda passada só
trabalha se a primeira falhou ou parou no meio. O dono da plataforma também
pode fazer uma na hora: Configurações → Backup → **Fazer cópia agora**.

**Quantas ficam.** 30 automáticas no R2 (7 se ficarem no banco) e 10 feitas à
mão, e nenhuma por mais de 30 dias, que é o que dizem os Termos. A mais nova
que deu certo nunca sai.

**Se o armazenamento falhar.** A cópia fica inteira no banco, a tela mostra
"não terminou", os donos recebem e-mail e a próxima passada continua dali. Com
o R2 fora por dias, só a mais nova fica no banco.

**Quem usa.** Só o dono da plataforma (`is_super_admin`), pela tela. Fazer,
baixar, devolver e excluir ficam em `audit_log`. O arquivo baixado tem os dados
de todas as clínicas, sem cifra: guarde cifrado e fora do repositório.

#### Trazer de volta o que foi apagado

Configurações → Backup → **Trazer dados de volta**, na cópia do dia certo:

1. escolha a clínica (as que foram excluídas aparecem também);
2. a tela mostra o que falta hoje e pode voltar, com os nomes dos pacientes.
   Nada é gravado nesta parte;
3. traga só alguns pacientes, que é por onde a tela começa, ou **Tudo o que
   falta**. "Tudo" traz também o que foi apagado de propósito, como uma consulta
   excluída: prefira os pacientes quando souber quem falta.

O que a devolução faz e não faz (`backup_devolver`):

| Situação | Resultado |
|---|---|
| Registro que está na cópia e foi apagado | volta como estava, com tudo o que depende dele |
| Registro que existe hoje, mesmo que tenha mudado | fica como está: nada é apagado nem trocado pela versão antiga |
| Hoje existe outro igual (o mesmo CPF, por exemplo) | não volta, e a tela conta quantos |
| Registro de hoje que ficou sem a ligação quando o outro foi apagado (a cobrança, sem o tratamento) | se liga de novo ao que voltou, e a tela conta quantos |
| Item tirado de um orçamento que continua existindo; marca de lembrete de consulta remarcada | não voltam: só vêm junto com o orçamento ou a consulta que também estava apagada |
| Clínica (rede) apagada | volta com a cobrança automática desligada. E-mail de cobrança que não tinha saído não sai agora |
| Acesso tirado de alguém da equipe | não volta. Vínculo, permissão e conexão do Google só voltam junto com a clínica ou a pessoa que também estava apagada |
| Quem perdeu o login | volta sem acesso: convide de novo em Equipe |
| Fotos e documentos apagados | não voltam: a cópia é só do banco |
| Paciente eliminado a pedido dele (LGPD) | **também está na cópia**. Confira os nomes antes de trazer |
| Computadores com o aplicativo | o registro devolvido volta para eles na próxima sincronização |

Durante a devolução as partes da cópia vêm do R2 para o banco e saem de lá ao
fechar a janela; se ela for fechada no meio, a rotina da madrugada limpa. Uma
clínica de cada vez cabe folgado no tempo do servidor; "Todas as clínicas" num
banco grande pode passar dele, e aí nada é gravado e a tela pede para escolher
uma.

As funções antigas (`criar_backup_completo` e `restaurar_backup`, que apagava
tudo antes de regravar) recusam com uma frase. As cópias feitas por elas foram
convertidas e aparecem na lista, com as seis tabelas que tinham.

### 6.2 A cópia do banco inteiro

Todo dia, às 2h30 de Brasília, e antes de cada publicação, `deploy/copiar-banco.sh` tira uma cópia com `pg_dump`, confere que ela
abre e guarda em `/var/lib/ortus/backup`, que só o `postgres` lê. Ficam todas por 14 dias e, daí até 30, só as de domingo e as de
antes de publicar. Trazer uma de volta, primeiro num banco à parte: [`deploy/README.md`](../deploy/README.md).

Perdeu a máquina? Instale o Ortus noutra (`deploy/README.md`, "Numa máquina nova") e traga de volta a última cópia levada para fora. O arquivo tem o
prontuário de todas as clínicas e o resumo das senhas: guarde cifrado e fora do repositório.

### 6.3 Arquivos e o que mora na VM

- **R2:** o código apaga o objeto na hora e não liga versão nem replicação. A página de
  compatibilidade S3 do R2 lista `PutBucketVersioning` como não implementado
  (**conferir** em https://developers.cloudflare.com/r2/api/s3/api/). Arquivo
  apagado no R2 não volta.
- **Sem R2:** `/var/lib/ortus/arquivos`. Não entra nas cópias do banco: leve junto com elas para fora da máquina.
- **O resto da VM:** `/etc/ortus` (variáveis e segredos; sem a `ORTUS_CHAVE_CIFRA` as credenciais guardadas não abrem),
  `/var/lib/ortus` e as sessões do WhatsApp.

### 6.4 Por quanto tempo um dado apagado continua nas cópias

| Onde | Até quando |
|---|---|
| Cópias do Ortus (R2, ou o próprio banco sem ele) | até 30 dias: é o prazo de todas, automáticas e feitas à mão. Sai antes se a conta de cópias encher ou se o dono excluir a cópia. Exceção: se as rotinas pararem, a mais nova fica até a próxima dar certo |
| JSON baixado pela tela, ou cópia levada para outro lugar | para sempre, fora do alcance do sistema |
| Cópias do banco inteiro | até 30 dias |
| Arquivos (R2 ou disco) | sem versão: some quando é apagado. Mas o código não apaga os arquivos de paciente excluído (`docs/LGPD-INVENTARIO.md`, 7.2): eles ficam |
| Computadores com o aplicativo | a exclusão viaja e apaga a linha local, mas a versão apagada é copiada para `sync_conflitos` (`docs/LGPD-INVENTARIO.md`, 7.2) |
| `falhas_servidor` e `rotinas_execucoes` | 30 e 90 dias (limpeza do vigia). Não guardam dado pessoal |
| Journal da VM | conforme a configuração dela (**conferir**) |

---

## 7. Uso e cobrança do R2 na Cloudflare

**Uso por bucket:** painel da Cloudflare → **R2 Object Storage** →
**Overview** → escolha o bucket (`R2_BUCKET_PUBLICO` e `R2_BUCKET_PRIVADO`,
por padrão `ortus-publico` e `ortus-privado`) → aba **Metrics**. O total da
conta só sai pela API GraphQL
(https://developers.cloudflare.com/r2/platform/metrics-analytics/).

**Cobrança:** **Manage Account** → **Billing** → **Billable Usage**. Mostra o
uso total, o que passou do gratuito e o custo acumulado no ciclo, por produto
(filtre por R2). Só para contas Pay-as-you-go e para quem tem permissão de
leitura de Billing
(https://developers.cloudflare.com/billing/manage/billable-usage/). Dá para
criar alerta de orçamento a partir desse painel; passo a passo em
https://developers.cloudflare.com/billing/manage/budget-alerts/. As faturas
ficam em **Billing** (**conferir** o nome da aba).

**Gratuito por mês**, só na classe Standard (não vale para Infrequent
Access), segundo https://developers.cloudflare.com/r2/pricing/ (página de
30/10/2026, lida em 18/11/2026):

| Item | Gratuito por mês | Acima disso (Standard) |
|---|---|---|
| Armazenamento | 10 GB-mês | US$ 0,015 por GB-mês |
| Operações Classe A | 1 milhão | US$ 4,50 por milhão |
| Operações Classe B | 10 milhões | US$ 0,36 por milhão |
| Saída para a internet | grátis | grátis |

O armazenamento é a média dos picos diários no ciclo de 30 dias. O que o
Ortus gasta de cada classe (`api/src/arquivos/r2.ts`):

- **Classe A:** cada envio de arquivo (`PutObject`): dois por foto ou
  documento (a área de espera e o lugar definitivo) e um por parte da cópia de
  segurança (umas 60 a 100 por dia enquanto o banco for pequeno).
- **Classe B:** cada leitura (`GetObject`, inclusive a leitura parcial que
  confere o tipo do arquivo) e cada conferência de tamanho (`HeadObject`).
- **Grátis:** apagar (`DeleteObject`).

---

## 8. O que ficou para conferir

1. **E-mail e R2**, enquanto não estiverem configurados: o primeiro alerta do vigia lista o que falta.
2. **Plano da Resend:** quantos e-mails por dia ele permite. Lembretes,
   cobranças, convites e alertas saem da mesma cota.
3. **Monitor externo** apontado para `/api/saude`, e se o plano dele tem
   palavra-chave (2.1).
4. **Uma cópia fora da máquina**, e uma cópia trazida de volta num banco à parte
   de tempos em tempos. Cópia que nunca foi aberta não está provada.
5. **Provado só com serviços de teste:** Resend fora e sem cota, cópia no R2
   falhando no meio, retomada. O gateway num servidor de verdade e uma cópia no
   R2 de verdade não foram executados.

---

## 9. Assinaturas: o que o dono confere

### 9.1 Pagamentos "a conferir" (painel SaaS → Assinaturas)

O sistema nunca devolve dinheiro sozinho. Quando um pagamento não pode ser
aplicado com segurança, ele fica na lista "a conferir" com o motivo, os donos
recebem e-mail na hora e quem pagou lê na tela que o pagamento está em
conferência e que não deve pagar de novo. Enquanto o caso não for resolvido, a
rede não entra em modo de consulta por essa fatura. O que fazer em cada caso:

| Motivo | O que aconteceu | O que fazer |
|---|---|---|
| `duplicado` | a mesma fatura ou a mesma pessoa foi paga duas vezes (inclusive uma contestação decidida a favor depois de a clínica pagar de novo) | estornar um dos pagamentos no Mercado Pago e dar por conferido com a anotação |
| `email_em_uso` | o e-mail da compra ganhou conta por outro caminho (ex.: convite) antes de o pagamento chegar; nenhuma conta nova foi criada | falar com a pessoa; estornar ou ligar a assinatura à rede certa à mão |
| `valor_divergente` | o valor pago não bate com o da compra ou da fatura | conferir no Mercado Pago. Se o valor vale, marcar a fatura como paga em Faturas; se não vale, estornar e pedir o pagamento certo. Dar por conferido não quita a fatura: em aberto, ela volta a contar para o modo de consulta |
| `contestacao_atualizada` | a contestação (chargeback/mediação) mudou de fase | ver o desfecho no Mercado Pago; se o dinheiro ficou com o Ortus, marcar a fatura como paga no painel |
| `estorno_parcial` | o provedor devolveu parte do valor | decidir se a fatura fica paga ou volta a ficar em aberto |
| `pagamento_de_teste` | pagamento feito em ambiente de teste chegou ao servidor de produção | conferir a configuração do Mercado Pago (credencial de produção) |
| `assinatura_encerrada` | a clínica pagou uma fatura em aberto com a assinatura cancelada ou suspensa. A fatura está quitada, mas o acesso não volta sozinho | falar com ela: reativar em Cobrança, se ela quer voltar, ou só dar por conferido |
| `sem_alvo` / `fatura_cancelada` | pagamento sem compra/fatura conhecida, ou de fatura cancelada | estornar |

Fatura marcada como paga à mão pode ser desfeita: **Reabrir**, em Cobrança →
Faturas. A que o Mercado Pago aprovou não: o estorno é feito lá e chega sozinho.
Depois de uma baixa à mão, um pagamento atrasado daquela fatura entra em "a
conferir", e uma fase nova da contestação antiga não a põe em aberto de novo.

### 9.2 Compras pela página

Cada envio do formulário é uma compra nova (ninguém toma a compra de outra
pessoa só sabendo o e-mail). Quando uma compra é paga, as outras ainda sem
pagamento do mesmo e-mail são encerradas; se outra delas também for paga, cai
em `duplicado`. A rotina diária confere com o provedor, por 10 dias, até as
compras encerradas que tinham cobrança aberta (Pix ou link pago depois).

Quem pagou e não terminou de criar a senha pode pedir outro link na página de
retorno ou usar "Esqueci a senha" na tela de login; o painel também reenvia. Se
a conta não nasceu ou o link não saiu, os donos recebem e-mail na hora.

Quem paga com cartão que o Mercado Pago põe em análise lê isso na página de
retorno, sem o botão de pagar de novo: pagar por Pix nesse meio-tempo daria em
dois pagamentos. A lista do painel mostra primeiro as compras que esperam alguém
(paga sem conta, ou com o link de acesso que não saiu).

A venda pela página só abre com o Mercado Pago, o endereço público e a Resend
configurados: sem e-mail, quem comprasse não receberia o acesso. Access Token
que o Mercado Pago recusa conta como não configurado.

### 9.3 Rede em modo de consulta

Sem como pagar, ninguém é bloqueado: enquanto o Mercado Pago ou o endereço
público estiverem sem configuração, ou o Mercado Pago recusar o Access Token, a
rotina mantém o prazo das redes em atraso sempre 7 dias à frente, e o e-mail de
fatura espera. O mesmo vale para quem já pagou e aguarda: cartão em análise no
Mercado Pago ou pagamento na sua conferência. Nesses dois casos o prazo entra na
hora. Se o banco não responder quando a rotina pergunta pela credencial, ninguém
ganha prazo por isso, e a passada termina como falha.

No modo de consulta nada é gravado pelo aplicativo, nem pelo dono da
plataforma: corrigir um dado, atender um pedido de exclusão (LGPD) ou apagar o
perfil de um ex-funcionário com horários, comissões ou tarefas dá o aviso de
assinatura suspensa. Para essas tarefas, dê um **prazo extra** curto na aba
Cobrança da clínica (a gravação volta na hora), faça o que precisa e remova o
prazo. Desvincular um funcionário funciona sem isso.

Ligar a cobrança automática, reativar uma assinatura cancelada ou religar uma
rede suspensa faz a dívida antiga contar a partir daquele dia: com fatura
antiga em aberto, a rede fica "em atraso" a partir do dia seguinte, recebe o
aviso e só entra em modo de consulta depois dos 7 dias de tolerância.

O aplicativo de computador grava no banco local e a nuvem recusa na
sincronização; a recusa aparece em Configurações → Sincronização e pode ser
reenviada depois do pagamento.

### 9.4 Limites dos planos

Básico: 1 profissional e 1 unidade. Profissional: até 3 profissionais e 1
unidade. Clínica: sem limite de profissionais e várias unidades. Planos
combinados (essencial, rede, enterprise): sem limite. Os números ficam em
`planos_saas.limite_profissionais` e `limite_unidades` (NULL = sem limite).
Para liberar uma rede, mude o plano dela no painel. Quem já está na equipe
nunca é removido por causa do plano; o limite vale para quem entra.

### 9.5 E-mails de cobrança que não saíram

Painel SaaS → Assinaturas mostra cada um com o motivo, e também a clínica, em
Cobrança. Consertada a causa, **Tentar de novo** manda na hora.

| O que aconteceu | O que o Ortus faz sozinho |
|---|---|
| A Resend recusou o endereço ou o texto | tenta 6 vezes, uma por passada, e para. Depois disso só com **Tentar de novo** |
| Chave da Resend errada, domínio não verificado, Resend ou rede fora | não gasta as tentativas: continua na fila e sai na primeira passada depois do conserto |
| Cota do dia no fim | sai na passada seguinte, sem gastar tentativa |
| A clínica não tem e-mail de contato nem administrador na unidade principal | espera. Ponha o e-mail do contato em Cadastro, e a próxima passada manda |
| A fatura foi paga, a cobrança foi desligada, a clínica já voltou | o e-mail é dispensado, e a lista da clínica diz "não enviado" e por quê |

### 9.6 Ligar a cobrança automática de quem já é cliente

A primeira fatura é a do mês corrente até 10 dias depois do vencimento, sempre
com pelo menos 5 dias de prazo; passou disso, é a do mês seguinte. Antes de
ligar (e ao reativar uma assinatura), a tela diz o mês e a data, que são os
mesmos de "Próxima cobrança". **Se esse mês já foi pago por fora, lance a fatura
dele como paga antes de ligar**: mês que já tem fatura é pulado.

Mover a única unidade de uma clínica para outra desliga a cobrança automática da
que ficou vazia. Fatura que já estava em aberto continua lá, para receber ou
cancelar.

---

## 10. Homologação (os serviços de mentira)

Em produção (`NODE_ENV=production`) a API ignora as variáveis
`ORTUS_TESTE_URL_RESEND`, `ORTUS_TESTE_URL_R2`, `ORTUS_TESTE_URL_PAGAMENTO` e
`ORTUS_TESTE_URL_GOOGLE` (com `ORTUS_TESTE_URL_GOOGLE_PUBLICA`, o endereço do
consentimento que o navegador abre; o Google de mentira só atende Client ID que
começa com `teste-`): um servidor publicado nunca troca o endereço da Resend, do
R2 ou do Mercado Pago por descuido. Um servidor de homologação liga a exceção
com as três juntas:

| Variável | Valor | Para quê |
|---|---|---|
| `ORTUS_HOMOLOGACAO` | `1` | aceita as `ORTUS_TESTE_URL_*` no build de produção (`api/src/comum/servicosExternos.ts`) |
| `ORTUS_TESTE_URL_*` | endereço do serviço falso | e-mail, arquivos e pagamento vão para lá |
| `MERCADOPAGO_ACEITAR_TESTE` | `1` | pagamento de teste cria a conta, como em produção faria o de verdade |

Na produção de verdade, nenhuma das três existe no arquivo de ambiente.

A demonstração (`https://ortus.trinityforce.duckdns.org`) roda assim: veja `_ambiente-teste/vps/README.md`.
