# Operação: saúde, vigia, cópia de segurança e custos

Para os donos da plataforma. Diz como saber que algo parou, como funcionam a
cópia de segurança e a devolução do que foi apagado, por quanto tempo um dado
apagado continua nas cópias e onde ver o uso e a cobrança do R2 na Cloudflare.

Código citado: `lib/vigia.ts`, `lib/configServidor.ts`, `lib/alertas.ts`,
`app/api/saude/route.ts`, `app/api/saude/vigia/route.ts`, `lib/rotinas.ts`,
`lib/registro.ts`, `lib/backupServidor.ts`, `vercel.json` e `deploy/oracle/`.
A instalação na VM está em `docs/ORACLE.md`; o WhatsApp, em
`docs/WHATSAPP.md`.

Escrito em 18/11/2026 e atualizado em 24/12/2026. Onde aparece **conferir**, a informação não foi
confirmada na fonte (painel ou documentação do fornecedor) ou pode ter mudado.

---

## 1. Quem percebe o quê

| O que para | Quem percebe | Como você fica sabendo |
|---|---|---|
| O site inteiro (VM desligada, publicação quebrada) | monitor externo em `GET /api/saude` | e-mail do monitor |
| Banco (Supabase) | `GET /api/saude` responde 503; o vigia também | e-mail do monitor; e-mail do vigia só para `ALERTA_EMAILS` (seção 3.3) |
| O agendador inteiro (nenhuma rotina roda, nem o vigia) | `GET /api/saude`: `"agendador": "atrasado"` e 503 | e-mail do monitor |
| Lembretes, assinaturas, cópia de segurança ou rotina rápida | vigia: sem execução dentro da tolerância, execução com erro ou que não terminou | e-mail do vigia |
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

Pública (o `proxy.ts` libera `/api/saude`), sem segredo e sem login.

```json
{"ok":true,"banco":"ok","configuracao":"ok","agendador":"ok","versao":"0.1.0","verificado_em":"2026-11-18T06:30:00.000Z"}
```

| Campo | Valores | O que quer dizer |
|---|---|---|
| `banco` | `ok`, `erro` | uma consulta trivial (uma linha de `ortus_schema_migrations`, limite de 5 s) respondeu ou não |
| `configuracao` | `ok`, `incompleta` | existem as variáveis sem as quais o site ou as rotinas não funcionam (as três do Supabase, `CRON_SECRET` e um endereço público) e o vigia não tem item obrigatório em aberto (`config:…`, seção 3.1). A resposta nunca diz qual falta |
| `agendador` | `ok`, `atrasado`, `falhou`, `sem_registro`, `desconhecido` | último batimento do vigia em `rotinas_execucoes`: dentro da tolerância; fora dela; terminou com erro ou não terminou; o vigia nunca rodou; não deu para ler |
| `versao` | ex.: `0.1.0` ou `0.1.0+abc1234` | `version` do `package.json`; na Vercel, mais os 7 primeiros caracteres do commit |
| `ok` | `true`, `false` | `banco`, `configuracao` e `agendador` em `ok` |

Tolerância do vigia (`ROTINAS.vigia` em `lib/rotinas.ts`): 1 h na VM, onde o
timer roda a cada 15 minutos, e 16 h na Vercel, onde o `vercel.json` chama o
vigia três vezes por dia.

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
- Quando o banco não responde, a falha vai para o stderr (journal na VM, logs
  na Vercel); a resposta continua sendo só o 503.

Testar:

```
curl -sS -w '\nHTTP %{http_code}\n' https://ortus.exemplo.com.br/api/saude
```

### 2.1 Monitor externo

A configuração é a da seção 13 do `docs/ORACLE.md`:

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
| sem resposta | o site (VM, Nginx, processo `ortus`, publicação na Vercel) |
| `"banco":"erro"` | o Supabase, ou as credenciais dele no ambiente |
| `"banco":"ok"` e `"agendador":"atrasado"` | o site está de pé, mas as rotinas pararam (seção 4) |
| `"agendador":"falhou"` | o vigia roda, mas quebra no meio: veja `falhas_servidor`, origem `rotina/vigia` |

---

## 3. `GET /api/saude/vigia` — o vigia

Só o agendador chama: `Authorization: Bearer <CRON_SECRET>`. Sem o
cabeçalho certo a resposta é 401; sem a variável no ambiente, 401 para
qualquer um. Na VM roda a cada 15 minutos; na Vercel, três vezes por dia
(seção 4).

### 3.1 O que confere

| Chave do alerta | Abre quando | Fecha quando |
|---|---|---|
| `rotina:lembretes`, `rotina:assinaturas`, `rotina:backup`, `rotina:rapida` | o último batimento em `rotinas_execucoes` não existe, é mais velho que a tolerância, terminou com `ok = false`, ou começou há mais de 20 min e não terminou. A rotina rápida só abre se nenhuma execução deu certo dentro da tolerância | o último batimento está dentro da tolerância e não falhou |
| `config:<item>` | falta algo sem o que uma parte do Ortus não funciona: endereço, Resend, chave de cifra que não abre os segredos guardados, R2 pela metade, pagamento fora (sem credencial, ou com o Access Token recusado pelo Mercado Pago) com rede sendo cobrada | o item foi completado |
| `aviso:<item>` | o Ortus funciona, mas falta algo: endereço próprio (está valendo o da Vercel), R2, chave de cifra ainda sem uso, venda fechada, Google Agenda ligado sem credencial, SMS pela metade, `ALERTA_EMAILS`, telefone do suporte | o item foi completado |
| `falhas` | mais de 20 linhas em `falhas_servidor` desde a última conferência (no mínimo 1 h, no máximo 26 h) | 10 ou menos (a folga evita abrir e fechar a cada execução) |
| `whatsapp` | o `GET /saude` do gateway falha duas vezes seguidas (3 s entre as tentativas, 5 s de limite em cada) | o gateway responde |
| `pagamento:<nº>`, `compra:<pedido>`, `acesso:<pedido>`, `cobranca_emails` | a cobrança deixou algo para uma pessoa resolver (seção 9) | foi resolvido no painel |

Tolerâncias (`lib/rotinas.ts`), em horas:

| Rotina | VM | Vercel |
|---|---|---|
| Lembretes | 20 | 20 |
| Assinaturas | 20 | 20 |
| Cópia de segurança | 26 | 26 |
| Vigia | 1 | 16 |
| Rápida | 1 | 14 |

Detalhes:

- **Batimento** é uma linha em `rotinas_execucoes`, gravada por
  `executarRotina` (`lib/rotinas.ts`) a cada passada. Simulação (lembretes sem
  `enviar=true`, assinaturas com `simular=true`) e chamada limitada a uma
  clínica não gravam batimento: não são a passada do dia.
- **Passada pela metade não é sucesso.** Se a cota da Resend ou o tempo
  acabou, a rotina termina com `ok = false`, o alerta diz quantos envios
  ficaram e a passada seguinte continua dali. Endereço de paciente que a
  Resend não aceita não conta como falha da rotina: fica em `recusados` e em
  `falhas_servidor`.
- **Gateway** só é conferido quando `modoWhatsapp()` é `servidor` e
  `NEXT_PUBLIC_WHATSAPP_ATIVO` não é `0`. Numa VM sem gateway (o
  `ortus.env.exemplo` vem com `WHATSAPP_GATEWAY_SECRET` vazio), o modo é
  `indisponivel` e não há alerta de gateway. No aplicativo de computador
  também não. Em desenvolvimento (`npm run dev`) o site sobe o serviço como
  processo filho, o que conta como `servidor`: o vigia tenta subir o serviço
  e, sem as dependências de `services/whatsapp` instaladas, abre o alerta
  "o serviço não está instalado neste servidor".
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
  (`alertarDonos`, em `lib/alertas.ts`). O que não sair na hora, o vigia manda.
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
e-mail. O processo do site lembra que já avisou (na VM, até o site
reiniciar) e, quando o banco volta, "Banco de dados" entra no e-mail de volta
ao normal. Na Vercel cada chamada pode cair num processo novo: no máximo três
e-mails por dia. O caminho que não depende de nada
disso é o monitor externo, que recebe 503 em `/api/saude`.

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

Na VM, o `ortus-chamar-rotina` leva para o journal só os números e os
verdadeiro/falso dessa resposta (por exemplo `alertas_abertos=1
email.enviados=1 itens[]=1`). O texto dos itens não vai para o journal.

### 3.6 Primeira execução

Logo depois de publicar, uma rotina que ainda não rodou aparece como
"nenhuma execução registrada" e abre alerta. Para não receber esse e-mail,
rode cada rotina uma vez antes de ligar o vigia (na VM,
`sudo systemctl start ortus-assinaturas.service ortus-backup.service
ortus-rapida.service`; os lembretes escrevem para os pacientes, então deixe a
primeira execução para o horário dela), ou aceite o primeiro aviso: o "voltou
ao normal" chega quando a rotina rodar.

### 3.7 Rodar à mão

Na VM (o script lê o segredo do arquivo de ambiente; não ponha o segredo na
linha de comando):

```
sudo systemctl start ortus-vigia.service
```

```
sudo journalctl -u ortus-vigia.service -n 5 --no-pager
```

Na Vercel: o CLI `vercel crons` lista e dispara os crons do projeto
(**conferir** a sintaxe em https://vercel.com/docs/cli/crons).

---

## 4. Agendador

Use um agendador só: ou os crons da Vercel, ou os timers da VM. Os dois
juntos não duplicam lembrete, fatura nem alerta (cada lembrete é reservado no
banco, a fatura é única por competência e o alerta é único por chave), mas
rodam tudo duas vezes. Ao ligar os timers da VM, desligue os crons da Vercel
(botão **Disable Cron Jobs**, seção 4.2).

### 4.1 Na VM (`deploy/oracle/`)

| Rotina | Rota | Quando | Unidades |
|---|---|---|---|
| Cópia de segurança | `/api/backup/processar` | todo dia 06:00 e 08:00 UTC (3h e 5h de Brasília) | `ortus-backup` |
| Assinaturas e cobranças | `/api/assinaturas/processar` | todo dia 09:00 e 15:00 UTC (6h e 12h de Brasília) | `ortus-assinaturas` |
| Lembretes de consulta | `/api/lembretes/processar?enviar=true` | todo dia 13:00, 16:00 e 19:00 UTC (10h, 13h e 16h de Brasília) | `ortus-lembretes` |
| Vigia da operação | `/api/saude/vigia` | a cada 15 minutos e 3 minutos depois do boot | `ortus-vigia` |
| Rotina rápida (fila do Google Agenda, horários ocupados lidos do Google, aviso do suporte e cópia que parou no meio) | `/api/rotinas/rapida` | a cada 2 minutos | `ortus-rapida` |

A segunda passada de cada rotina só faz o que sobrou da primeira: ninguém
recebe o mesmo lembrete nem a mesma cobrança duas vezes, e a cópia do dia é
uma só.

Instalar e ligar: `docs/ORACLE.md`, seção 10. Conferir:

```
systemctl list-timers 'ortus-*' --no-pager
```

```
sudo journalctl -u ortus-backup.service -u ortus-lembretes.service -u ortus-assinaturas.service -u ortus-vigia.service -u ortus-rapida.service --since "2 days ago" --no-pager
```

### 4.2 Na Vercel (`vercel.json`)

| Rotina | Rota | Horários (UTC) |
|---|---|---|
| Cópia de segurança | `/api/backup/processar` | 06:00 e 08:00 |
| Assinaturas | `/api/assinaturas/processar` | 09:00 e 15:00 |
| Lembretes | `/api/lembretes/processar?enviar=true` | 13:00, 16:00 e 19:00 |
| Vigia | `/api/saude/vigia` | 10:30, 15:30 e 21:00 |
| Rápida | `/api/rotinas/rapida` | 10:45, 13:30, 16:30, 19:30 e 22:30 |

No plano gratuito cada linha do `vercel.json` só roda uma vez por dia. Para
rodar mais vezes, a mesma rota aparece em várias linhas, com `passada=2`,
`passada=3`… no fim: o número não muda nada na rota, só torna a linha única.

Limites por plano, segundo
https://vercel.com/docs/cron-jobs/usage-and-pricing (página de 15/07/2026,
lida em 18/11/2026):

| Plano | Crons por projeto | Intervalo mínimo | Precisão |
|---|---|---|---|
| Hobby (gratuito) | 100 | uma vez por dia | dentro da hora marcada (até 59 min depois) |
| Pro | 100 | uma vez por minuto | dentro do minuto marcado |

No Hobby, uma expressão que roda mais de uma vez por dia **faz a publicação
falhar**: por isso uma linha para cada horário.

Os horários encaixam um no outro, contando até 59 minutos de atraso: o vigia
das 10:30 confere a cópia (06:00 e 08:00) e as assinaturas (09:00); o das
15:30, os lembretes das 13:00; o das 21:00, o resto do dia. Uma rotina que não
rodou aparece no mesmo dia.

O que se perde em relação à VM: um agendador inteiro parado só aparece no
`/api/saude` depois de 16 h, e o gateway do WhatsApp é conferido três vezes por
dia.

A rotina rápida cinco vezes por dia no Hobby: a consulta salva na web vai para
o Google na hora (a tela chama `/api/google/empurrar` depois de salvar, e com a
Agenda aberta os horários ocupados são relidos a cada 5 minutos), e o aviso ao
suporte sai quando a clínica envia a mensagem. O que fica para o horário da
rotina: a nova tentativa depois de uma falha do Google, as mudanças feitas pelo
aplicativo de computador e o aviso de mensagem ao suporte mandada pelo
aplicativo.

No Pro, troque as linhas repetidas por uma só: `*/2 * * * *` na rápida e
`*/15 * * * *` no vigia. As tolerâncias da Vercel ficam em `lib/rotinas.ts`
(`NA_VERCEL`); com o vigia de 15 em 15 minutos, 1 h basta para as duas.

Na Vercel, segundo https://vercel.com/docs/cron-jobs/manage-cron-jobs (página
de 11/08/2026):

- `CRON_SECRET` nas variáveis do projeto, ambiente Production. A Vercel manda
  o valor sozinha, como `Authorization: Bearer <valor>`. Trocou o valor:
  publique de novo, porque cada publicação guarda a cópia que tinha.
- Cron só roda na publicação de produção, nunca em preview.
- Cron que falha não é repetido: quem recupera é a passada seguinte.
- Logs: projeto → **Schedules** → aba **Cron Jobs** → **View Logs**.
- **Disable Cron Jobs**, na mesma aba, desliga todos e vale até alguém
  religar.
- A Vercel chama os Cron Jobs de recurso legado, com migração prevista para
  "Schedules". **Conferir** antes de mexer no `vercel.json`.

---

## 5. Onde ver falhas, batimentos e alertas

As três tabelas são escritas só pelo servidor (service role) e lidas só por
super-admin logado (`supabase/migrations/20261122_operacao.sql`). No SQL
Editor do Supabase, estas consultas só leem:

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
tipo e a linha do código onde quebrou. `registrarFalha` (`lib/registro.ts`)
troca e-mail, CPF, CNPJ, telefone, token, chave, URL do banco e UUID por
marcadores antes de gravar, e nunca grava o objeto de erro inteiro.
`clinica_id` é o número interno da clínica, quando houver.

Cada falha também vai para o stderr, numa linha JSON com `"nivel":"erro"`:

- VM: `sudo journalctl -u ortus -n 200 --no-pager | grep '"nivel":"erro"'`
- Vercel: projeto → **Logs**, busca por `"nivel":"erro"` (**conferir** o nome
  do menu).

### 5.1 Quando chega um alerta

| Alerta | Onde olhar primeiro |
|---|---|
| Lembretes ou assinaturas sem execução | VM: `systemctl list-timers 'ortus-*'` e `journalctl -u ortus-lembretes.service -n 50` (ou `ortus-assinaturas`). Vercel: **View Logs** do cron; um 401 ali é `CRON_SECRET` diferente entre o projeto e a publicação |
| Execução que terminou com erro | o `resumo` do batimento (consulta da seção 5) e `falhas_servidor` com origem `rotina/<nome>` ou a da rota |
| "O limite de envios da Resend acabou" | o plano da Resend não cobre o volume do dia. O que sobrou sai nas passadas seguintes, quando a cota voltar; se repetir, mude de plano |
| Cópia de segurança falhou | `falhas_servidor` com origem `backup` ou `rotina/backup`. "Não saiu do banco para o armazenamento": R2 fora ou credencial errada; a cópia está inteira no banco e a próxima passada tenta de novo |
| Configuração do servidor | o próprio texto do alerta diz qual variável falta. Na Vercel, publique de novo depois de mudar; na VM, reinicie o site |
| Pagamento a conferir, compra sem conta, link ou e-mail de cobrança que não saiu | painel SaaS → Assinaturas (seção 9) |
| "O Mercado Pago não aceita o Access Token em uso" | Painel SaaS → Integrações: copie de novo o Access Token das credenciais de produção (a Public Key é outra) e salve. Até lá a venda fica fechada e ninguém entra em modo de consulta por atraso |
| Execução que não terminou | o processo foi interrompido: tempo limite (`maxDuration` de 60 s na Vercel; `TimeoutStartSec` na VM) ou site reiniciado no meio |
| Falhas do servidor | a consulta por origem da seção 5 |
| Gateway do WhatsApp | `systemctl status ortus-whatsapp`, `curl -s http://127.0.0.1:3920/saude` e `docs/WHATSAPP.md`, seções 7 e 8 |
| Banco de dados | https://status.supabase.com, o painel do projeto e as credenciais no ambiente |

### 5.2 Qual variável é cada item

A aba Operação do painel diz o que falta em palavras. O nome da variável está
aqui (e no **Copiar detalhe** de cada alerta):

| Item na tela | Variável |
|---|---|
| Ligação com o banco | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` |
| Rotinas agendadas | `CRON_SECRET` |
| Endereço do site | `NEXT_PUBLIC_APP_URL` |
| Envio de e-mail | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` |
| Segredos guardados | `ORTUS_CHAVE_CIFRA` |
| Arquivos | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` |
| SMS | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` |
| Quem recebe os alertas | `ALERTA_EMAILS` |
| Contato do suporte | `NEXT_PUBLIC_SUPORTE_WHATSAPP_1` |

Pagamento e Google Agenda se completam em Painel SaaS → Integrações.

---

## 6. Cópia de segurança

Há três camadas:

1. a cópia do Ortus, uma por dia, com todas as tabelas (6.1);
2. o backup do Supabase, que depende do plano (6.2);
3. a cópia do que mora só na VM (`docs/ORACLE.md`, seção 17).

Nenhuma cobre os arquivos (fotos e documentos): veja 6.3.

### 6.1 A cópia do Ortus (`lib/backupServidor.ts` e a migration `20261227_backup`)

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

#### Perdeu o banco inteiro

1. Prefira o backup do Supabase (6.2), que restaura o banco como estava.
2. Sem ele: crie um projeto novo, aplique as migrations (`npm run
   db:pendentes -- --aplicar`) e baixe do R2 a pasta `backups/<id>/` da última
   cópia. Cada arquivo é a lista de linhas de uma tabela, em JSON comprimido;
   `auth.users` traz as contas sem senha. Não há botão para isto: recolocar as
   linhas num banco vazio pede um script e **não foi ensaiado**.

### 6.2 O backup do Supabase

Segundo https://supabase.com/docs/guides/platform/backups (lida em
18/11/2026):

| Plano | Backup diário | Recuperação a um ponto no tempo (PITR) |
|---|---|---|
| Free | a página não lista backup para o Free; recomenda exportar com o CLI (`supabase db dump`) | não |
| Pro | últimos 7 dias | complemento pago, 7, 14 ou 28 dias |
| Team | últimos 14 dias | complemento pago, 7, 14 ou 28 dias |
| Enterprise | até 30 dias | complemento pago, 7, 14 ou 28 dias |

- Ligar o PITR desliga os backups diários.
- O backup é só do banco: **não inclui os arquivos** guardados pelo Storage
  (o banco guarda só os metadados deles).
- Restaurar deixa o projeto fora do ar enquanto dura, e o tempo cresce com o
  tamanho do banco. Restaurar com PITR substitui o estado atual: para não
  perder o que foi feito depois, restaure num projeto novo.
- A página traz o preço do PITR por período; consulte lá antes de contratar.

O que conferir no painel (o plano deste projeto não está no repositório):

1. O plano da organização (configurações da organização → cobrança;
   **conferir** o nome do menu).
2. **Database → Backups**: se aparece a lista de backups diários e de quantos
   dias.
3. **Database → Backups → Point in Time**: se o PITR está ligado e com quantos
   dias.
4. Se o plano for o Free: não há cópia do fornecedor, e a do Ortus (6.1) é a
   única. Confira que ela vai para o R2 e exporte o banco de vez em quando pelo
   CLI do Supabase (`supabase db dump`; **conferir** as opções em
   https://supabase.com/docs/reference/cli). O arquivo tem o prontuário de
   todas as clínicas: cifre (como na seção 17 do `docs/ORACLE.md`) e guarde
   fora do repositório.
5. Uma vez, restaure um backup num projeto de teste e confira que abre. Backup
   que nunca foi restaurado não está provado.

### 6.3 Arquivos e o que mora na VM

- **R2:** o código apaga o objeto na hora (`DeleteObjectCommand`,
  `lib/r2.ts`) e não liga versão nem replicação. A página de
  compatibilidade S3 do R2 lista `PutBucketVersioning` como não implementado
  (**conferir** em https://developers.cloudflare.com/r2/api/s3/api/). Arquivo
  apagado no R2 não volta, e nenhum backup do Supabase o cobre.
- **Storage do Supabase** (arquivos antigos): também fora do backup do banco.
- **VM:** variáveis, sessões do WhatsApp, certificado e configuração do Nginx
  — `docs/ORACLE.md`, seção 17.

### 6.4 Por quanto tempo um dado apagado continua nas cópias

| Onde | Até quando |
|---|---|
| Cópias do Ortus (R2, ou o próprio banco sem ele) | até 30 dias: é o prazo de todas, automáticas e feitas à mão. Sai antes se a conta de cópias encher ou se o dono excluir a cópia. Exceção: se as rotinas pararem, a mais nova fica até a próxima dar certo |
| JSON baixado pela tela | para sempre, fora do alcance do sistema |
| Backups diários do Supabase | 7 (Pro), 14 (Team) ou até 30 dias (Enterprise) depois do último backup que ainda continha o dado. Com as cópias do Ortus no R2, os dois prazos não se somam. Sem o R2 elas moram no banco e vão junto: some os 30 dias |
| PITR | a janela contratada (7, 14 ou 28 dias), com a mesma ressalva |
| R2 | sem versão: o objeto some quando é apagado. Mas o código não apaga os arquivos de paciente excluído (`docs/LGPD-INVENTARIO.md`, 7.2): eles ficam |
| Computadores com o aplicativo | a exclusão viaja e apaga a linha local, mas a versão apagada é copiada para `sync_conflitos` (`docs/LGPD-INVENTARIO.md`, 7.2) |
| `falhas_servidor` e `rotinas_execucoes` | 30 e 90 dias (limpeza do vigia). Não guardam dado pessoal |
| Logs (journal da VM, logs da Vercel) | conforme a configuração de cada um (**conferir**) |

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
Ortus gasta de cada classe (`lib/r2.ts`):

- **Classe A:** cada envio de arquivo (`PutObject`): dois por foto ou
  documento (a área de espera e o lugar definitivo) e um por parte da cópia de
  segurança (umas 60 a 100 por dia enquanto o banco for pequeno).
- **Classe B:** cada leitura (`GetObject`, inclusive a leitura parcial que
  confere o tipo do arquivo) e cada conferência de tamanho (`HeadObject`).
- **Grátis:** apagar (`DeleteObject`).

---

## 8. O que ficou para conferir

1. **Produção:** se as migrations estão todas aplicadas (`npm run
   db:pendentes`), se `CRON_SECRET`, `NEXT_PUBLIC_APP_URL`, `RESEND_*`,
   `ORTUS_CHAVE_CIFRA`, as do R2 e `ALERTA_EMAILS` estão definidas e quem são os
   donos da plataforma (são eles que recebem os alertas quando `ALERTA_EMAILS`
   está vazia). O primeiro e-mail do vigia lista o que falta.
2. **Plano do Supabase**, backup diário e PITR (6.2).
3. **Plano da Vercel** (4.2) e se os 15 crons apareceram em Schedules → Cron
   Jobs depois da publicação.
4. **Plano da Resend:** quantos e-mails por dia ele permite. Lembretes,
   cobranças, convites e alertas saem da mesma cota.
5. **Monitor externo** apontado para `/api/saude`, e se o plano dele tem
   palavra-chave (2.1).
6. **Provado só fora da produção:** abertura, repetição, volta ao normal,
   Resend fora e sem cota, duas execuções juntas, limpeza, cópia no R2 falhando
   no meio, retomada, devolução com prévia e parte danificada foram provados
   contra bancos e serviços de teste. O caminho de banco fora (3.3), o gateway
   num servidor de verdade e uma cópia no R2 de verdade não foram executados.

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

## 10. Homologação (build de produção contra serviços falsos)

Em produção (`NODE_ENV=production`) o site ignora as variáveis
`ORTUS_TESTE_URL_RESEND`, `ORTUS_TESTE_URL_R2`, `ORTUS_TESTE_URL_PAGAMENTO` e
`ORTUS_TESTE_URL_GOOGLE` (com `ORTUS_TESTE_URL_GOOGLE_PUBLICA`, o endereço do
consentimento que o navegador abre; o Google falso só atende Client ID que
começa com `teste-`): um servidor publicado nunca troca o endereço da Resend, do R2 ou do Mercado
Pago por descuido. Um servidor de homologação, que roda o build de produção
contra serviços falsos, liga a exceção com as três juntas:

| Variável | Valor | Para quê |
|---|---|---|
| `ORTUS_HOMOLOGACAO` | `1` | aceita as `ORTUS_TESTE_URL_*` no build de produção (`lib/servicosExternos.ts`) |
| `ORTUS_TESTE_URL_*` | endereço do serviço falso | e-mail, arquivos e pagamento vão para lá |
| `MERCADOPAGO_ACEITAR_TESTE` | `1` | pagamento de teste cria a conta, como em produção faria o de verdade |

Na produção de verdade, nenhuma das três existe no arquivo de ambiente.

A demonstração da preparação do lançamento roda assim numa VPS (relatório,
item 20): `https://ortus.trinityforce.duckdns.org`, com banco PGlite em
memória e Supabase, R2, Resend e Mercado Pago falsos.
