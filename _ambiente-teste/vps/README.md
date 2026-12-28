# Os dados de exemplo do develop e do staging

Os dois são o Ortus de verdade: site, API e banco próprios, publicados pelo mesmo caminho da produção
([`ortus/deploy/README.md`](../../ortus/deploy/README.md)). O que têm a mais é o que está aqui: clínicas inventadas e serviços de
mentira no lugar do e-mail, do pagamento e do Google. Nada sai para a internet.

| Endereço | O que é |
|---|---|
| `/caixa` | caixa de e-mails, só leitura, por endereço; esvazia a cada publicação |
| `/provedor/pagar` | a tela de pagamento de teste |
| `/google/o/oauth2/` | o consentimento do Google de teste |

**As contas** (Ana, dona de clínica; as da equipe; a do dono da plataforma) saem do `seed.mjs` e de `vps/fartura/equipe.mjs`. Os
e-mails e a senha aparecem na tela de envios, no menu "Mais" do ambiente.

**O login da equipe** entra como dono da plataforma e administrador das clínicas de exemplo, com o mesmo e-mail e senha da tela de
envios (`conta-da-equipe.mjs`). A cada publicação ele volta a ser o que era.

**O movimento** vem de `vps/fartura`: dois anos de uma rede com duas unidades e uma clínica menor. São mais de mil e duzentos pacientes, a
agenda de hoje e das próximas semanas, orçamentos em todos os estados, parcelas, despesas, comissões, metas, prontuários,
harmonização, próteses, tarefas, conversas da equipe e o painel do dono. Tudo inventado: os telefones não existem (começam com 90),
os e-mails são `.test`, os CPFs são de uma faixa sem dono (999) e as fotos são desenhos. As datas são contadas a partir do dia em que o
banco é recomeçado, então a agenda está sempre cheia no dia de hoje.

**O banco continua entre as publicações**, como o da produção: o que alguém cadastrar fica. Para voltar ao começo, "Recomeçar o
banco" no mesmo menu, ou `sudo bash /opt/ortus-esteira/deploy/publicar.sh ortus-develop --banco-do-zero`. Na produção isso é recusado.

## Como funciona

- `<sistema>-mentira` roda o `servidor.mjs` com `DEMO_PUBLICA=1`, em 127.0.0.1. A API do ambiente fala com ele no lugar dos
  serviços de verdade (`ORTUS_HOMOLOGACAO=1` e os `ORTUS_TESTE_URL_*` em `/etc/<sistema>/api.env`).
- `ortus/deploy/exemplo.sh` é a parte da publicação que só eles usam. `semear-demo.mjs` põe as contas e o movimento, numa
  transação só; `fartura/imagens.mjs` desenha as fotos e radiografias, depois, na pasta de arquivos.
- Os arquivos (fotos, documentos) ficam no disco, em `/var/lib/<sistema>/arquivos`, como na produção sem R2.

## Proteções

- Da internet só se chega aos três endereços acima. Controles de teste (`/_teste/*`) e as APIs de mentira nem existem para fora.
- A caixa das contas de exemplo fica fechada: ninguém toma a conta pelo "Esqueci a senha".
- `noindex` em tudo, e uma aba no topo da tela diz que não é a produção.
- Banco, segredos e usuários de cada ambiente são só dele: um não alcança o outro, nem a produção.

## Conferir

```bash
node fumaca-ambiente.mjs fora https://develop.ortus.digital     # de qualquer lugar: compra, pagamento, conta criada, e-mail
sudo node /opt/ortus-develop/atual/_ambiente-teste/fumaca-ambiente.mjs dentro ortus-develop   # na VPS: login, arquivo e Google
sudo journalctl -u ortus-develop-api -u ortus-develop-site -u ortus-develop-mentira -n 50
```
