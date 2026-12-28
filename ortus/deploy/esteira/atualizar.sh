#!/usr/bin/env bash
# Traz para a máquina os programas da esteira que estão na main. Mostra o que muda e pergunta antes: eles rodam como root.
#   sudo bash atualizar.sh [commit ou branch] [--sim]
set -euo pipefail
DEPLOY="$(cd "$(dirname "$0")/.." && pwd -P)"
S=ortus; source "$DEPLOY/comum.sh"
cd /; SIM=0; ALVO=main
for a in "$@"; do case "$a" in --sim) SIM=1;; *) ALVO="$a";; esac; done
buscar_codigo
COMMIT="$(commit_de "$ALVO")" || morrer "não achei \"$ALVO\" no repositório"
INSTALADA="$(cat "$DEPLOY/INSTALADA" 2>/dev/null || true)"
diferenca() { git_ --no-pager diff "$@" "$INSTALADA" "$COMMIT" -- ortus/deploy | limpo; }
if [[ -n "$INSTALADA" ]]; then
  if git_ diff --quiet "$INSTALADA" "$COMMIT" -- ortus/deploy; then echo "A esteira já é a de $ALVO."; exit 0; fi
  passo "o que muda em ortus/deploy, de ${INSTALADA:0:7} para ${COMMIT:0:7}"
  git_ log --format='%h %s (%an)' "$INSTALADA..$COMMIT" -- ortus/deploy | limpo; echo
  diferenca --stat
fi
while [[ "$SIM" == 0 ]]; do
  [[ -t 0 ]] || morrer "sem teclado para confirmar: rode com --sim"
  read -rp $'\nIsto passa a rodar como root nesta máquina. Continuar? (s = sim, d = ver linha por linha, N = não) ' r
  case "$r" in [sS]*) SIM=1;; [dD]*) diferenca | less || true;; *) echo "Nada mudou."; exit 0;; esac
done
P="$(mktemp -d)"; trap 'rm -rf "$P"' EXIT
git_ archive "$COMMIT" ortus/deploy | tar -x -C "$P" --no-same-owner --no-same-permissions
[[ -z "$(find "$P" \( ! -type f ! -type d \) -o -name npm-shrinkwrap.json -o -name .npmrc)" ]] || morrer "ortus/deploy traz um atalho, um .npmrc ou um npm-shrinkwrap.json: não instalo"
bash "$P/ortus/deploy/esteira/instalar.sh" "$COMMIT"
