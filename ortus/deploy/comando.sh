#!/usr/bin/env bash
# Roda um comando do Ortus no servidor, com as variáveis e o banco do sistema, sem mostrar segredo nenhum.
#   sudo bash comando.sh ortus conta criar-dono --email=voce@exemplo.com --nome="Seu Nome"
#   sudo bash comando.sh ortus conta link --email=pessoa@exemplo.com
#   sudo bash comando.sh ortus db:pendentes
#   sudo bash comando.sh ortus arquivos:r2 --aplicar
# Os comandos são os do package.json. O que muda o banco pede o nome dele: `--banco=` já vai preenchido.
set -euo pipefail
S="${1:?uso: sudo bash comando.sh <sistema> <comando> [opções]}"; C="${2:?diga o comando: conta, db:pendentes, db:audit, db:orfaos, arquivos:r2…}"; shift 2
DEPLOY="$(cd "$(dirname "$0")" && pwd -P)"
source "$DEPLOY/comum.sh"
cd /
PASTA="$(readlink -f "$RAIZ/atual")/ortus"
# Só lido, nunca executado: quem roda aqui ainda é o root.
PROGRAMA="$(node -e 'const { scripts } = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(scripts[process.argv[2]] ?? "")' "$PASTA/package.json" "$C")"
[[ "$PROGRAMA" =~ ^node\ (scripts/[a-z0-9-]+\.mjs)$ ]] || morrer "não conheço o comando \"$C\""
PROGRAMA="${BASH_REMATCH[1]}"
# Só quem mexe nos arquivos precisa ser a API, que é a dona deles. Os outros rodam num usuário que some no fim.
case "$C" in arquivos:*|db:orfaos) QUEM="User=$S-api" ;; esac
avulso "$PASTA" "$ETC/api.env $ETC/banco.env" /usr/bin/node "$PROGRAMA" "$@" "--banco=$BANCO"
