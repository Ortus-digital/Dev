#!/usr/bin/env bash
# Roda um trabalho da esteira e anota como terminou. Fica numa unidade só dele, para a esteira poder ser reiniciada no meio.
#   trabalho.sh <arquivo do fim> <programa> [opções]
fim="$1"; shift
bash "$@"; r=$?
printf '%s\n' "$r" > "$fim.novo" && mv "$fim.novo" "$fim"
