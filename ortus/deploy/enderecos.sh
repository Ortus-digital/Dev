#!/usr/bin/env bash
# Passa um ambiente do endereço provisório para o definitivo, quando o definitivo já aponta para esta máquina.
# A esteira chama sozinha assim que o DNS muda. À mão: sudo bash enderecos.sh <sistema>
set -euo pipefail
S="${1:?uso: sudo bash enderecos.sh <sistema>}"
DEPLOY="$(cd "$(dirname "$0")" && pwd -P)"
source "$DEPLOY/comum.sh"
cd /; uma_por_vez; so_neste
if [[ "$DOMINIO" == "$DEFINITIVO" ]]; then echo "$S já atende em https://$DOMINIO"; exit 0; fi
onde() { getent ahostsv4 "$1" | awk 'NR == 1 { print $1 }'; }
[[ -n "$(onde "$DEFINITIVO")" && "$(onde "$DEFINITIVO")" == "$(onde "$PROVISORIO")" ]] || morrer "$DEFINITIVO ainda não aponta para esta máquina ($(onde "$PROVISORIO"))"
passo "certificado de $DEFINITIVO"
certificado "$DEFINITIVO" || morrer "o certificado de $DEFINITIVO não saiu"
passo "trocar o endereço"
DOMINIO="$DEFINITIVO"; PASTA="$(readlink -f "$RAIZ/atual")"
nginx_deste_sistema | por_no_nginx "$S"  # primeiro: se ele recusar, nada mais mudou
for f in site.env api.env banco.env mentira.env; do [[ ! -f "$ETC/$f" ]] || sed -i "s|https://$PROVISORIO|https://$DEFINITIVO|g" "$ETC/$f"; done
ligar "$(basename "$PASTA")" || morrer "o Ortus não respondeu depois da troca: veja journalctl -u $S-api"
echo "agora em https://$DEFINITIVO (o provisório leva para lá)"
