#!/usr/bin/env bash
# Põe a tela de envios em cada endereço dela (envios.conf) que já aponta para esta máquina. A esteira chama quando o DNS do
# definitivo passa a existir.
set -euo pipefail
DEPLOY="$(cd "$(dirname "$0")/.." && pwd -P)"
S=ortus; source "$DEPLOY/comum.sh"
DEFINITIVA="$(variavel "$DEPLOY/esteira/envios.conf" DOMINIO)"; PROVISORIA="$(variavel "$DEPLOY/esteira/envios.conf" PROVISORIO)"
onde() { getent ahostsv4 "$1" | awk 'NR == 1 { print $1 }' || true; }
aqui="$(onde "$PROVISORIA")"; prontos=()
for d in "$DEFINITIVA" "$PROVISORIA"; do
  if ! tem_certificado "$d" && [[ -n "$aqui" && "$(onde "$d")" == "$aqui" ]]; then certificado "$d" || echo "o certificado de $d ainda não saiu" >&2; fi
  if tem_certificado "$d"; then prontos+=("$d"); fi
done
[[ ${#prontos[@]} -gt 0 ]] || { echo "nenhum endereço da tela tem certificado ainda" >&2; exit 0; }
novo="$(
  echo "# Gerado por deploy/esteira/endereco-da-tela.sh."
  echo "log_format ortus_envios '\$remote_addr [\$time_local] \"\$request_method \$uri\" \$status \$request_time';"
  echo "limit_req_zone \$binary_remote_addr zone=ortus_envios:5m rate=10r/s;"
  echo "server { listen 80; listen [::]:80; server_name ${prontos[*]}; location ^~ /.well-known/acme-challenge/ { root /var/www/html; } location / { return 301 https://\$host\$request_uri; } }"
  for d in "${prontos[@]}"; do sed "s|@DOMINIO@|$d|g" "$DEPLOY/esteira/modelos/nginx-envios.conf"; done
)"
if [[ "$novo" == "$(cat /etc/nginx/sites-available/ortus-envios 2>/dev/null)" ]]; then exit 0; fi
printf '%s\n' "$novo" | por_no_nginx ortus-envios
echo "tela de envios em: ${prontos[*]}"
