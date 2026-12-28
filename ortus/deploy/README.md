# O Ortus no servidor

Uma VM Ubuntu com Node 22, Postgres 16 e Nginx. Tudo nela, sem serviço de fora obrigatório.

```
navegador ──► Nginx ──► /api/  ──► API (NestJS, 127.0.0.1:3510) ──► Postgres
                   └──► o resto ─► site (Next.js, 127.0.0.1:3501)
aplicativo de Windows ──► Nginx ──► /api/
```

| O quê | Onde |
|---|---|
| Versões publicadas | `/opt/ortus/versoes/<commit>`; `/opt/ortus/atual` aponta para a que está no ar |
| Variáveis do site (nada secreto) | `/etc/ortus/site.env` |
| Variáveis e segredos da API | `/etc/ortus/api.env` (só root e a API leem) |
| O dono do banco, para migrations e comandos | `/etc/ortus/banco.env` (só root) |
| Fotos e documentos, sem R2 | `/var/lib/ortus/arquivos` |
| Cópias do banco | `/var/lib/ortus/backup` |
| Serviços | `ortus-site`, `ortus-api` |
| Rotinas | `ortus-rapida`, `-vigia`, `-backup`, `-assinaturas`, `-lembretes`, `-copia` (timers) |

A demonstração é outro sistema igual, com `ortus-demo` no lugar de `ortus` (e mais `ortus-demo-mentira`, que imita
e-mail, arquivos, pagamento e Google).

## Publicar

```bash
sudo bash /opt/ortus-demo/atual/ortus/deploy/publicar.sh ortus-demo   # primeiro na demonstração
sudo bash /opt/ortus/atual/ortus/deploy/publicar.sh ortus             # depois no oficial
```

Baixa o `main`, compila, tira uma cópia do banco, aplica as migrations que faltam, sobe a versão nova à parte para ver se
funciona e só então troca, em segundos. Se ela não responder, volta sozinho para a anterior. Uma versão certa: `--versao=<commit>`. Mudou só uma variável do
`site.env`? Publique a mesma versão de novo (as da API pedem só `sudo systemctl restart ortus-api`). O Nginx não é refeito
sozinho: quando o modelo muda, a publicação avisa, e `--so-nginx` refaz (o arquivo de antes fica ao lado, com `.anterior`).

**A primeira vez** numa máquina nova: instale Node 22, Postgres 16, Nginx e Certbot; aponte o domínio para ela; tire o
certificado (`sudo certbot certonly --webroot -w /var/www/html -d <domínio>`); ponha o domínio e as portas em
`deploy/sistemas/ortus.conf`; copie a pasta `deploy` para a máquina e rode o mesmo comando. Ele cria usuários, segredos,
banco e serviços. Depois:

```bash
sudoedit /etc/ortus/api.env            # e-mail (Resend), R2, Mercado Pago: o que for usar
sudo systemctl restart ortus-api
sudo bash /opt/ortus/atual/ortus/deploy/comando.sh ortus conta criar-dono --email=voce@exemplo.com --nome="Seu Nome"
```

O último mostra um link para a primeira pessoa criar a senha. Com `comando.sh` se roda qualquer comando do Ortus no servidor
(`conta`, `db:pendentes`, `db:audit`, `db:orfaos`…), já com o banco certo e sem mostrar segredo.

## Quando algo dá errado

**A versão nova está ruim.** Volta em segundos:

```bash
sudo bash /opt/ortus/atual/ortus/deploy/voltar.sh ortus
```

O banco fica como está: as migrations não apagam dado, e a versão anterior trabalha com ele. Sem dizer qual versão, volta para a
que estava no ar antes; `voltar.sh ortus <versão>` vai para outra das guardadas.

**Não está no ar.** `systemctl status ortus-api ortus-site`, e o motivo em `journalctl -u ortus-api -n 50`. O endereço
`https://<domínio>/api/saude` diz se é o banco, a configuração ou as rotinas (docs/OPERACAO.md).

**Alguém perdeu a senha e o e-mail não está configurado:**

```bash
sudo bash /opt/ortus/atual/ortus/deploy/comando.sh ortus conta link --email=pessoa@exemplo.com
```

**Trazer o banco de volta de uma cópia.** Primeiro num banco à parte, para olhar:

```bash
sudo -u postgres psql -c 'CREATE DATABASE ortus_volta OWNER ortus_dono TEMPLATE template0' -c 'REVOKE ALL ON DATABASE ortus_volta FROM PUBLIC'
sudo -u postgres pg_restore -d ortus_volta /var/lib/ortus/backup/ortus-AAAA-MM-DD.dump
sudo -u postgres psql -d ortus_volta -c "SELECT count(*), max(created_at) FROM pacientes" -c "DELETE FROM backups WHERE onde = 'banco'"
```

O `REVOKE` não é detalhe: sem ele, o login de outro sistema desta máquina (o da demonstração, por exemplo) entraria no banco
trazido de volta. O `DELETE` tira da lista as cópias por clínica que moravam no banco: o conteúdo delas não vem no arquivo.

Se é ele mesmo que tem de valer, troque os nomes com o sistema parado:

```bash
sudo systemctl stop ortus-api
sudo -u postgres psql -c 'ALTER DATABASE ortus RENAME TO ortus_ruim' -c 'ALTER DATABASE ortus_volta RENAME TO ortus' \
  -c "ALTER DATABASE ortus SET timezone TO 'UTC'" -c 'GRANT CONNECT ON DATABASE ortus TO ortus_api'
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
sudo bash /opt/ortus/atual/ortus/deploy/comando.sh ortus arquivos:r2 --aplicar
sudo systemctl restart ortus-api
```

Rode o do meio mais uma vez, para levar o que chegou nesse intervalo. Nada é apagado da pasta.

## Regras da casa

- A máquina é dividida com outros sistemas: cada serviço tem teto de memória, e compilar também.
- Da internet só chegam 22, 80 e 443. Site, API e banco escutam em 127.0.0.1.
- Segredo só em `/etc/ortus/api.env` e `banco.env`. Nunca na linha de comando, no git ou numa conversa.
- Trocar `ORTUS_JWT_SEGREDO` tira todo mundo do sistema. Trocar `ORTUS_CHAVE_CIFRA` inutiliza as credenciais guardadas.
