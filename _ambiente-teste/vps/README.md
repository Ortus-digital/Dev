# Demonstração do Ortus na VPS

| Endereço | O que é |
|---|---|
| https://ortus.trinityforce.duckdns.org | o Ortus de verdade: site, API e banco próprios (`ortus_demo`), com clínicas inventadas |
| https://api.ortus.trinityforce.duckdns.org | os serviços de mentira: Resend, R2, Mercado Pago e Google |
| https://api.ortus.trinityforce.duckdns.org/caixa | caixa de e-mails (só leitura, por endereço) |
| https://tldr.ortus.trinityforce.duckdns.org | página com o resumo das alterações |

Nada sai para a internet: os e-mails, os arquivos e os pagamentos ficam na memória do serviço de mentira.

## Publicar

O mesmo comando do oficial (`ortus/deploy/README.md`), com o nome da demonstração:

```bash
sudo bash /opt/ortus-demo/atual/ortus/deploy/publicar.sh ortus-demo
```

**Cada publicação refaz o banco dela**, com as contas de exemplo do `seed.mjs`; o que os visitantes gravaram some. Para só
voltar ao começo, publique de novo a mesma versão (`--versao=<commit>`).

Na primeira vez ele pergunta a senha das contas de exemplo. Ela fica em
`/etc/ortus-demo/mentira.env` e, para quem é dono, em `acesso-demo.txt`, fora do repositório. O Nginx dos serviços de mentira e
do resumo vem do `nginx-mentira.conf`.

## O que ela tem além do oficial

- `ortus-demo-mentira` (127.0.0.1:3464): `servidor.mjs` com `DEMO_PUBLICA=1`. A API da demonstração fala com ele no lugar dos
  serviços de verdade (`ORTUS_HOMOLOGACAO=1` e os `ORTUS_TESTE_URL_*` em `/etc/ortus-demo/api.env`).
- `demonstracao.sh`: a parte da publicação que só ela usa. `semear-demo.mjs`: as contas de exemplo.
- Certificado `ortus.trinityforce.duckdns.org` (três nomes) e `/var/www/ortus-tldr/index.html`.

## Proteções (DEMO_PUBLICA=1)

- `/_teste/*` (SQL, sementes) e `/provedor/_teste/*` não existem (Nginx e servidor).
- E-mail de mentira e API do pagamento só atendem a própria máquina.
- Arquivo: de fora só entra PUT com link assinado de verdade (SigV4, vence em 60 s); ler, listar e apagar só pelo site. Teto de
  200 MB em memória.
- A caixa de e-mails só mostra a do endereço digitado; a das contas de exemplo fica fechada (ninguém toma a conta pelo
  "Esqueci a senha").
- Limite de 30 pedidos/s por IP e `noindex` em tudo.

## Conferir

```bash
node fumaca-demo.mjs fora                                  # de qualquer lugar: compra, pagamento, conta criada, e-mail
sudo node /opt/ortus-demo/atual/_ambiente-teste/fumaca-demo.mjs dentro    # na VPS: login, arquivo e Google
sudo journalctl -u ortus-demo-api -u ortus-demo-site -u ortus-demo-mentira -n 50
```

## Remover tudo

```bash
sudo systemctl disable --now $(systemctl list-unit-files 'ortus-demo-*' --no-legend | awk '{print $1}')
sudo rm -f /etc/systemd/system/ortus-demo-* && sudo systemctl daemon-reload
sudo rm -f /etc/nginx/sites-enabled/ortus-demo /etc/nginx/sites-available/ortus-demo && sudo nginx -t && sudo systemctl reload nginx
sudo certbot delete --cert-name ortus.trinityforce.duckdns.org
sudo -u postgres dropdb ortus_demo && sudo -u postgres dropuser ortus_demo_api && sudo -u postgres dropuser ortus_demo_dono
sudo rm -rf /opt/ortus-demo /etc/ortus-demo /var/lib/ortus-demo /var/www/ortus-tldr /var/log/nginx/ortus-demo*
sudo userdel ortus-demo; sudo userdel ortus-demo-api; sudo userdel ortus-demo-build
```
