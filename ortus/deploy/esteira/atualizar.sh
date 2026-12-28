#!/usr/bin/env bash
# Traz para a máquina os programas da esteira que estão na main. Mostra o que muda e pergunta antes: eles rodam como root.
#   sudo bash atualizar.sh [commit] [--sim]
set -euo pipefail
DEPLOY="$(cd "$(dirname "$0")/.." && pwd -P)"
S=ortus; source "$DEPLOY/comum.sh"
cd /; SIM=0; ALVO=main
for a in "$@"; do case "$a" in --sim) SIM=1;; *) ALVO="$a";; esac; done
buscar_codigo
COMMIT="$(git_ rev-parse --verify --quiet "$ALVO^{commit}")" || morrer "não achei \"$ALVO\" no repositório"
INSTALADA="$(cat "$DEPLOY/INSTALADA" 2>/dev/null || true)"
if [[ -n "$INSTALADA" ]]; then
  if git_ diff --quiet "$INSTALADA" "$COMMIT" -- ortus/deploy; then echo "A esteira já é a de $ALVO."; exit 0; fi
  passo "o que muda em ortus/deploy, de ${INSTALADA:0:7} para ${COMMIT:0:7}"
  git_ log --format='%h %s (%an)' "$INSTALADA..$COMMIT" -- ortus/deploy; echo
  git_ --no-pager diff --stat "$INSTALADA" "$COMMIT" -- ortus/deploy
fi
if [[ "$SIM" == 0 ]]; then
  [[ -t 0 ]] || morrer "sem teclado para confirmar: rode com --sim"
  read -rp $'\nIsto passa a rodar como root nesta máquina. Continuar? (s/N) ' r; [[ "$r" =~ ^[sS] ]] || { echo "Nada mudou."; exit 0; }
fi
P="$(mktemp -d)"; trap 'rm -rf "$P"' EXIT
git_ archive "$COMMIT" ortus/deploy | tar -x -C "$P" --no-same-owner --no-same-permissions
[[ -z "$(find "$P" -type l -print -quit)" ]] || morrer "há um atalho (symlink) em ortus/deploy: não instalo"
bash "$P/ortus/deploy/esteira/instalar.sh" "$COMMIT"
