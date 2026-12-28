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
guardadas="$(while read -r v _; do [[ "$v" == "$(basename "$atual")" || ! -e "$VERSOES/$v/pronta" ]] || echo "$v"; done < <(cat "$RAIZ/publicadas" 2>/dev/null))"
[[ -n "$guardadas" ]] || morrer "não há outra versão guardada em $S para voltar"
V="${2:-$(tail -n 1 <<< "$guardadas")}"
grep -qxF -- "$V" <<< "$guardadas" || morrer "a versão \"$V\" não está guardada em $S. Estão, da mais nova para a mais velha: $(tac <<< "$guardadas" | tr '\n' ' ')"
passo "voltar para $V"
if ! por_no_ar "$VERSOES/$V"; then
  por_no_ar "$atual" && morrer "a $V não respondeu: continua no ar a $(basename "$atual")"
  insistir; morrer "nem a $V nem a $(basename "$atual"), que estava no ar, responderam. Ela fica tentando subir. Veja o banco e a memória: journalctl -u $S-api -u $S-site"
fi
anotar_publicada "$VERSOES/$V" "$atual"
echo "no ar: $V (antes: $(basename "$atual"))"
