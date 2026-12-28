#!/usr/bin/env bash
# Volta para a versão que estava no ar antes da última publicação (ou para outra que ainda esteja guardada). Leva segundos.
#   sudo bash voltar.sh <sistema> [versão]
# O banco não volta: a versão anterior trabalha com o banco novo. Para voltar o banco também, use a cópia "antes-<versão>-<hora>"
# (deploy/README.md).
set -euo pipefail
S="${1:?uso: sudo bash voltar.sh <sistema> [versão]}"
DEPLOY="$(cd "$(dirname "$0")" && pwd -P)"
source "$DEPLOY/comum.sh"
cd /
V="${2:-$(cat "$RAIZ/anterior.txt" 2>/dev/null || true)}"
if [[ ! "$V" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ || ! -e "$RAIZ/versoes/$V/no-ar" ]]; then
  echo "Diga para qual versão. Guardadas, da mais nova para a mais velha:"; ls -1t "$RAIZ"/versoes/*/no-ar 2>/dev/null | xargs -r -n1 dirname | xargs -r -n1 basename; exit 1
fi
agora="$(readlink -f "$RAIZ/atual")"
[[ "$(basename "$agora")" != "$V" ]] || morrer "a $V já é a que está no ar"
if ! por_no_ar "$RAIZ/versoes/$V"; then
  por_no_ar "$agora" && morrer "a $V não respondeu: continua no ar a $(basename "$agora")"
  desligar; morrer "nem a $V nem a $(basename "$agora") responderam: veja journalctl -u $S-api -u $S-site"
fi
basename "$agora" > "$RAIZ/anterior.txt"
echo "no ar: $V (antes: $(basename "$agora"))"
