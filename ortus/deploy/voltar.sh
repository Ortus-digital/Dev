#!/usr/bin/env bash
# Volta para a versão que estava no ar antes da última publicação (ou para outra das guardadas). Leva segundos.
#   sudo bash voltar.sh <sistema> [versão]
# O banco não volta: a versão anterior trabalha com o banco novo. Para voltar o banco também, use a cópia "antes-<versão>-<hora>"
# (README.md). A branch também não muda: o próximo push publica de novo.
set -euo pipefail
S="${1:?uso: sudo bash voltar.sh <sistema> [versão]}"
DEPLOY="$(cd "$(dirname "$0")" && pwd -P)"
source "$DEPLOY/comum.sh"
cd /; so_neste
atual="$(readlink -f "$RAIZ/atual")"
guardadas() { cut -d' ' -f1 "$RAIZ/publicadas" 2>/dev/null | grep -vxF "$(basename "$atual")" | while IFS= read -r v; do [[ ! -e "$VERSOES/$v/pronta" ]] || echo "$v"; done; }
V="${2:-$(guardadas | tail -1)}"
guardadas | grep -qxF -- "$V" || { echo "Diga para qual versão. Guardadas, da mais nova para a mais velha:" >&2; guardadas | tac >&2; exit 1; }
passo "voltar para $V"
if ! por_no_ar "$VERSOES/$V"; then
  por_no_ar "$atual" && morrer "a $V não respondeu: continua no ar a $(basename "$atual")"
  desligar; morrer "nem a $V nem a $(basename "$atual") responderam: veja journalctl -u $S-api -u $S-site"
fi
anotar_publicada "$VERSOES/$V"
echo "no ar: $V (antes: $(basename "$atual"))"
