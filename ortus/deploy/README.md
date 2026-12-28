# O Ortus no servidor

Três ambientes, cada um ligado a uma branch. **Um push publica sozinho**, em até meio minuto de espera mais a compilação.

| Branch | Endereço | Para quê | Dados |
|---|---|---|---|
| `develop` | https://develop.ortus.digital | juntar o trabalho do dia | de exemplo |
| `staging` | https://staging.ortus.digital | conferir o que vai para produção | de exemplo |
| `main` | https://ortus.digital | quem usa o Ortus | de verdade |

## No dia a dia

1. Trabalhe no `develop` (ou numa branch sua, juntada nele) e dê push.
2. Em **https://envios.ortus.digital**, veja o que entrou e toque em **Enviar para Staging**.
3. Conferiu lá? **Enviar para produção**.
4. Deu errado? **Voltar versão**, na mesma tela. Leva segundos.

**Um login só, o da equipe,** serve nessa tela, no develop e no staging. Na produção ele não existe: lá cada um entra com a sua
conta. Para criar o login, ou trocar a senha dele nos três lugares de uma vez:

```bash
sudo bash /opt/ortus-esteira/deploy/esteira/login-da-equipe.sh   # a senha nova aparece uma vez, no fim
```

Quem entra por ele assina como "Equipe" no histórico. O dono da plataforma também pode entrar na tela com a conta dele do Ortus, e
aí o histórico mostra o nome.

A tela de envios é outro programa: continua de pé se o Ortus cair. Mostra também o histórico, o registro de cada envio e as
contas de exemplo do develop e do staging.

**Não dê push direto na `main`:** vai para produção na hora, sem passar pelo staging. Se um conserto às pressas entrar por ali, a
tela avisa e oferece trazê-lo de volta para o develop, para o próximo envio não o apagar.

## O que acontece num push

```
push ──► esteira (olha o GitHub a cada 20 s) ──► compila ──► banco ──► sobe à parte ──► troca (1 a 2 s)
```

- Cada commit é compilado **uma vez**, e a mesma compilação serve aos três ambientes. O que chega à produção é, arquivo por
  arquivo, o que foi testado no staging, e por isso o envio leva segundos.
- Em produção sai uma cópia do banco antes, e só entram as migrations que faltam.
- A versão nova sobe primeiro à parte. Se não funcionar, quem está usando nem percebe.
- Se falhar em qualquer ponto, o que estava no ar continua, e a tela diz o motivo.
- Três pushes seguidos no mesmo ambiente: só o último é publicado.

Voltar uma versão não mexe na branch nem no banco: as versões anteriores trabalham com o banco novo. O próximo push publica de novo.

## Onde fica cada coisa

```
navegador ──► Nginx ──► /api/          ──► API (NestJS) ──► Postgres
                   ├──► /_next/static/ ──► peças das telas, das versões de agora e de antes
                   └──► o resto        ──► site (Next.js)
aplicativo de Windows ──► Nginx ──► /api/
```

`<sistema>` é `ortus` (produção), `ortus-staging` ou `ortus-develop`.

| O quê | Onde |
|---|---|
| Versões compiladas, de todos | `/opt/ortus-esteira/versoes/<commit>`; `/opt/<sistema>/atual` aponta para a que está no ar |
| Os programas que publicam | `/opt/ortus-esteira/deploy` (esta pasta, instalada) |
| Variáveis do site (nada secreto) | `/etc/<sistema>/site.env` |
| Variáveis e segredos da API | `/etc/<sistema>/api.env` (só root e a API leem) |
| O dono do banco, para migrations e comandos | `/etc/<sistema>/banco.env` (só root) |
| Fotos e documentos, sem R2 | `/var/lib/<sistema>/arquivos` |
| Cópias do banco | `/var/lib/<sistema>/backup` |
| Serviços | `<sistema>-site`, `<sistema>-api`; no exemplo, `<sistema>-mentira` (e-mail, pagamento e Google de mentira) |
| Rotinas | `<sistema>-rapida`, `-vigia`, `-backup`, `-assinaturas`, `-lembretes`, `-copia` (timers) |
| A esteira e a tela | `ortus-esteira` e `ortus-envios`; histórico e registros em `/var/lib/ortus-esteira` |

Portas: produção 801 e 810, tela 840, staging 3530 a 3532, develop 3520 a 3522. As da produção e da tela são abaixo de 1024 de
propósito: só elas têm licença para abri-las, e nenhum outro programa da máquina ocupa o lugar delas enquanto reiniciam.

## Quem manda no quê

A máquina é dividida com outros sistemas, e qualquer push publica. Então o código que vem das branches **nunca roda como root**: é
compilado por um usuário que só enxerga a pasta dele, e roda com usuários que só alcançam o próprio ambiente. O que roda como root é
esta pasta, `ortus/deploy`, e a cópia instalada não muda com push: a tela avisa quando há mudança esperando, e quem administra a
máquina a aceita.

```bash
sudo bash /opt/ortus-esteira/deploy/esteira/atualizar.sh   # mostra o que muda e pergunta
```

A tela leva uma branch à outra com uma chave que só vale neste repositório (`/etc/ortus-esteira/chave`, em Settings → Deploy keys). A
organização precisa aceitar esse tipo de chave: Settings → Member privileges → Deploy keys → Enabled. Sem a chave, o botão da tela abre
um pull request já preenchido no GitHub, e quem junta é a pessoa, com o login dela. O resultado é o mesmo.

## À mão, no servidor

```bash
cd /opt/ortus-esteira/deploy
sudo bash publicar.sh ortus-staging                    # a ponta da branch; --versao=<commit> para uma certa
sudo bash voltar.sh ortus                              # a versão de antes; voltar.sh ortus <versão> para outra
sudo bash comando.sh ortus conta link --email=pessoa@exemplo.com
sudo systemctl restart ortus-api                       # depois de mudar /etc/ortus/api.env
```

`comando.sh` roda qualquer comando do Ortus (`conta`, `db:pendentes`, `db:audit`, `db:orfaos`…), já com o banco certo e sem mostrar
segredo. Mudou uma linha `NEXT_PUBLIC_` do `site.env`? Publique de novo. O Nginx não é refeito sozinho: quando o modelo muda, a
publicação avisa, e `publicar.sh <sistema> --so-nginx` refaz (o arquivo de antes fica ao lado, com `.anterior`).

**Numa máquina nova:** instale Node 22, Postgres 16, Nginx e Certbot. Tire o site padrão do Nginx (`sudo rm
/etc/nginx/sites-enabled/default`) e registre o Certbot uma vez (`sudo certbot register`). Aponte os domínios para ela, ajuste
`sistemas/*.conf` e `esteira/envios.conf`, copie a pasta `ortus/deploy` e rode `sudo bash publicar.sh ortus`, depois `sudo bash esteira/instalar.sh`. Ele mostra a chave a cadastrar no
GitHub. A primeira pessoa entra com `comando.sh ortus conta criar-dono --email=voce@exemplo.com --nome="Seu Nome"`, que dá um link.

## Quando algo dá errado

**A versão nova está ruim.** "Voltar versão" na tela de envios, ou `sudo bash /opt/ortus-esteira/deploy/voltar.sh ortus`. O banco
fica como está: as migrations não apagam dado, e a versão anterior trabalha com ele.

**O push não publicou.** `journalctl -u ortus-esteira -n 50`: diz se o GitHub não respondeu, se o ambiente está pausado ou o que falhou.

**Não está no ar.** `systemctl status ortus-api ortus-site`, e o motivo em `journalctl -u ortus-api -n 50`. O endereço
`https://<domínio>/api/saude` diz se é o banco, a configuração ou as rotinas (docs/OPERACAO.md).

**Alguém perdeu a senha e o e-mail não está configurado:**

```bash
sudo bash /opt/ortus-esteira/deploy/comando.sh ortus conta link --email=pessoa@exemplo.com
```

**Trazer o banco de volta de uma cópia.** Primeiro num banco à parte, para olhar:

```bash
sudo -u postgres psql -c 'CREATE DATABASE ortus_volta OWNER ortus_dono TEMPLATE template0' -c 'REVOKE ALL ON DATABASE ortus_volta FROM PUBLIC'
sudo -u postgres pg_restore -d ortus_volta /var/lib/ortus/backup/ortus-AAAA-MM-DD.dump
sudo -u postgres psql -d ortus_volta -c "SELECT count(*), max(created_at) FROM pacientes" -c "DELETE FROM backups WHERE onde = 'banco'"
```

O `REVOKE` não é detalhe: sem ele, o login de outro sistema desta máquina (o do develop, por exemplo) entraria no banco
trazido de volta. O `DELETE` tira da lista as cópias por clínica que moravam no banco: o conteúdo delas não vem no arquivo.

Se é ele mesmo que tem de valer, troque os nomes com o sistema parado:

```bash
sudo systemctl stop ortus-api
sudo -u postgres psql -c 'ALTER DATABASE ortus RENAME TO ortus_ruim' -c 'ALTER DATABASE ortus_volta RENAME TO ortus' \
  -c "ALTER DATABASE ortus SET timezone TO 'UTC'" -c 'GRANT CONNECT ON DATABASE ortus TO ortus_api, ortus_envios'
sudo systemctl start ortus-api
```

## As cópias

Todo dia às 2h30 de Brasília sai uma cópia do banco inteiro. Ficam todas por 14 dias e, daí até 30,
só as de domingo; antes de cada publicação sai uma a mais. O vigia avisa os donos quando a cópia atrasa ou o disco está acabando.

**Elas moram na mesma máquina.** Se a VM se perder, vão junto. Com o R2 configurado, a cópia por clínica (Configurações →
Backup) vai para lá; leve também, de tempos em tempos, o arquivo do banco e a pasta de arquivos para outro lugar:

```bash
ssh ubuntu@<ip> 'sudo cat /var/lib/ortus/backup/ortus-AAAA-MM-DD.dump' > ortus-AAAA-MM-DD.dump
ssh ubuntu@<ip> 'sudo tar -C /var/lib/ortus -czf - arquivos' > arquivos-AAAA-MM-DD.tar.gz
```

## Ligar o R2 depois

Com as variáveis do R2, a API passa a olhar só para lá. Leve antes os arquivos que já estão na pasta do servidor:

```bash
sudoedit /etc/ortus/api.env                          # as três R2_*; não reinicie ainda
sudo bash /opt/ortus-esteira/deploy/comando.sh ortus arquivos:r2 --aplicar
sudo systemctl restart ortus-api
```

Rode o do meio mais uma vez, para levar o que chegou nesse intervalo. Nada é apagado da pasta.

## Regras da casa

- A máquina é dividida com outros sistemas: cada serviço tem teto de memória, compilar também, e develop e staging cedem a vez.
- Da internet só chegam 22, 80 e 443. Site, API e banco escutam em 127.0.0.1.
- Segredo só em `/etc/ortus/api.env` e `banco.env`. Nunca na linha de comando, no git ou numa conversa.
- Trocar `ORTUS_JWT_SEGREDO` tira todo mundo do sistema. Trocar `ORTUS_CHAVE_CIFRA` inutiliza as credenciais guardadas.
