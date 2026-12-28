#!/usr/bin/env bash
# Cópia do banco inteiro, com data no nome. Roda como o usuário `postgres`, todo dia (<sistema>-copia.timer) e antes de
# cada publicação.
#
#   copiar-banco.sh <banco> <pasta> [nome]
#
# Guarda todas por 14 dias e, daí até 30, só as de domingo e as de antes de publicar (nome começando com "antes-").
# Nenhuma passa de 30 dias: é o prazo que a política de privacidade promete para um dado excluído sair das cópias.
# Nada é apagado se a cópia nova falhou.
#
# Trazer de volta: deploy/README.md, "Quando algo dá errado".
set -euo pipefail
umask 077
banco="${1:?uso: copiar-banco.sh <banco> <pasta> [nome]}"
pasta="${2:?uso: copiar-banco.sh <banco> <pasta> [nome]}"
nome="${3:-$banco-$(date +%F)}"
[[ "$banco" =~ ^[a-z][a-z0-9_]*$ && "$nome" =~ ^[A-Za-z0-9._-]+$ && -d "$pasta" ]] || { echo "banco, pasta ou nome inválido" >&2; exit 2; }
# Quem chama pode estar numa pasta que o `postgres` não abre, e o `find` lá embaixo falharia.
cd "$pasta"; pasta="$PWD"

novo="$pasta/.$nome.parcial"
trap 'rm -f "$novo"' EXIT
# Sem o R2, as cópias por clínica moram no próprio banco. Fora daqui: senão cada arquivo levaria até 17 cópias de tudo, e um dado
# apagado sobreviveria aos 30 dias.
pg_dump --format=custom --compress=6 --exclude-table-data=public.backup_partes --file="$novo" "$banco"
# Um arquivo que não se lê de volta não é cópia.
tabelas="$(pg_restore --list "$novo" | grep -c ' TABLE DATA public ' || true)"
(( tabelas > 50 )) || { echo "cópia incompleta: só $tabelas tabelas" >&2; exit 1; }
mv -f "$novo" "$pasta/$nome.dump"
echo "cópia=$nome.dump tabelas=$tabelas bytes=$(stat -c %s "$pasta/$nome.dump")"

find "$pasta" -maxdepth 1 -name 'antes-*.dump' -mtime +30 -delete
find "$pasta" -maxdepth 1 -name "$banco-????-??-??.dump" | while IFS= read -r arquivo; do
  dia="$(basename "$arquivo" .dump)"; dia="${dia#"$banco"-}"
  idade=$(( ( $(date +%s) - $(date -d "$dia" +%s) ) / 86400 ))
  if (( idade > 30 )) || { (( idade > 14 )) && [[ "$(date -d "$dia" +%u)" != 7 ]]; }; then rm -f "$arquivo"; fi
done
