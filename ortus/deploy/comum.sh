# O que publicar.sh, voltar.sh e comando.sh têm em comum. Não roda sozinho: quem chama já definiu S (o sistema) e DEPLOY
# (esta pasta).

[[ "$S" =~ ^[a-z][a-z-]*$ && -f "$DEPLOY/sistemas/$S.conf" ]] || { echo "não conheço o sistema \"$S\"" >&2; exit 2; }
[[ $EUID -eq 0 ]] || { echo "rode com sudo" >&2; exit 2; }
DEMONSTRACAO=0; OUTROS_DOMINIOS=""
# shellcheck disable=SC1090
source "$DEPLOY/sistemas/$S.conf"
RAIZ=/opt/$S; ETC=/etc/$S; DADOS=/var/lib/$S; NOME="${S//-/_}"; MODELOS="$DEPLOY/modelos"

passo() { printf '\n== %s\n' "$*"; }
morrer() { echo "PAREI: $*" >&2; exit 1; }

# Um modelo com os nomes deste sistema no lugar dos @…@.
preencher() {
  local trancas cabecalhos=""; trancas="$(cat "$MODELOS/trancas.txt")"
  # Dado inventado não é para aparecer em busca.
  [[ "$DEMONSTRACAO" == 1 ]] && cabecalhos='add_header X-Robots-Tag "noindex, nofollow" always;'
  sed -e "s|@SISTEMA@|$S|g; s|@NOME@|$NOME|g; s|@DOMINIO@|$DOMINIO|g; s|@DOMINIOS@|$DOMINIO${OUTROS_DOMINIOS:+ $OUTROS_DOMINIOS}|g; s|@PORTA_SITE@|$PORTA_SITE|g; s|@PORTA_API@|$PORTA_API|g; s|@BANCO@|$BANCO|g; s|@CABECALHOS@|$cabecalhos|g; s|@PORTA_MENTIRA@|${PORTA_MENTIRA:-}|g; s|@DOMINIO_MENTIRA@|${DOMINIO_MENTIRA:-}|g" "$1" \
    | awk -v t="$trancas" '$0 == "@TRANCAS@" { print t; next } { print }'
}

# Um comando avulso, com as variáveis dos arquivos pedidos, num usuário que só existe enquanto ele roda.
avulso() { # pasta, "arquivo de variáveis arquivo…", comando…
  local pasta="$1" e variaveis=(); for e in $2; do variaveis+=(-p "EnvironmentFile=$e"); done; shift 2
  systemd-run --quiet --pipe --wait --collect -p "${QUEM:-DynamicUser=yes}" -p WorkingDirectory="$pasta" "${variaveis[@]}" "$@"
}

# ------------------------------------------------------------------ unidades do systemd
rotina() { # nome, caminho, repetições, horários…
  local h=""; for x in "${@:4}"; do h+="$x"$'\n'; done
  preencher "$MODELOS/rotina.service" | sed "s|@ROTINA@|$1|g; s|@CAMINHO@|$2|g; s|@REPETICOES@|$3|g" > "/etc/systemd/system/$S-$1.service"
  preencher "$MODELOS/rotina.timer" | sed "s|@ROTINA@|$1|g" | awk -v h="${h%$'\n'}" '$0 == "@HORARIOS@" { print h; next } { print }' > "/etc/systemd/system/$S-$1.timer"
}

servicos() {
  preencher "$MODELOS/site.service" > "/etc/systemd/system/$S-site.service"
  preencher "$MODELOS/api.service" > "/etc/systemd/system/$S-api.service"
  preencher "$MODELOS/copia.service" > "/etc/systemd/system/$S-copia.service"
  preencher "$MODELOS/rotina.timer" | sed 's|@ROTINA@|copia|g; s|^@HORARIOS@$|OnCalendar=*-*-* 05:30:00 UTC|' > "/etc/systemd/system/$S-copia.timer"
  # Horários em UTC: 13:00 é 10h em Brasília. As passadas a mais só fazem o que a primeira não fez.
  rotina rapida "/api/rotinas/rapida" 1 "OnCalendar=*:0/2" "OnBootSec=2min"
  rotina vigia "/api/saude/vigia" 1 "OnCalendar=*:0/15" "OnBootSec=3min"
  rotina backup "/api/backup/processar" 4 "OnCalendar=*-*-* 06:00:00 UTC" "OnCalendar=*-*-* 08:00:00 UTC"
  rotina assinaturas "/api/assinaturas/processar" 4 "OnCalendar=*-*-* 09:00:00 UTC" "OnCalendar=*-*-* 15:00:00 UTC"
  rotina lembretes "/api/lembretes/processar?enviar=true" 6 "OnCalendar=*-*-* 13:00:00 UTC" "OnCalendar=*-*-* 16:00:00 UTC" "OnCalendar=*-*-* 19:00:00 UTC"
  systemctl daemon-reload
}

# ------------------------------------------------------------------ pôr uma versão no ar
no_ar() { # endereço, segundos
  local i; for i in $(seq 1 "$2"); do curl -fsS -o /dev/null --max-time 5 "$1" 2>/dev/null && return 0; sleep 1; done; return 1
}

apontar() { ln -sfn "$1" "$RAIZ/atual.novo" && mv -Tf "$RAIZ/atual.novo" "$RAIZ/atual"; }

# Reinicia e confere que quem responde é a versão pedida: se o systemd recusasse a unidade, o processo velho seguiria
# respondendo na mesma porta.
ligar() { # versão
  systemctl restart "$S-api" || return 1
  no_ar "http://127.0.0.1:$PORTA_API/api/saude/viva" 40 || return 1
  curl -fsS --max-time 5 "http://127.0.0.1:$PORTA_API/api/saude/viva" | grep -qF "+$1\"" || return 1
  systemctl restart "$S-site" || return 1
  no_ar "http://127.0.0.1:$PORTA_SITE/login" 60
}

# As unidades vão junto com a versão: o defeito pode estar nelas.
por_no_ar() { # pasta da versão
  MODELOS="$1/ortus/deploy/modelos"; apontar "$1"; servicos; ligar "$(basename "$1")"
}

# O que não sobe não fica tentando para sempre, gastando a máquina dos outros sistemas.
desligar() { systemctl stop "$S-site" "$S-api" 2>/dev/null || true; }
