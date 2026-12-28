# O que os programas desta pasta têm em comum. Não roda sozinho: quem chama já definiu S (o sistema) e DEPLOY (esta pasta).
#
# Regra da casa: esta pasta roda como root, numa máquina dividida com outros sistemas, e um push publica sozinho. Por isso o
# root só executa o que está em /opt/ortus-esteira/deploy, que muda quando alguém da máquina manda (esteira/atualizar.sh). O
# código que chega pelas branches é extraído, compilado e posto no ar por usuários que não podem nada fora do lugar deles.

[[ "$S" =~ ^[a-z][a-z-]*$ && -f "$DEPLOY/sistemas/$S.conf" ]] || { echo "não conheço o sistema \"$S\"" >&2; exit 2; }
[[ $EUID -eq 0 ]] || { echo "rode com sudo" >&2; exit 2; }
ESTEIRA="${ESTEIRA:-/opt/ortus-esteira}"
REPOSITORIO="${REPOSITORIO:-https://github.com/Ortus-digital/Dev.git}"
OUTROS_DOMINIOS=""; PROVISORIO=""; PORTA_MENTIRA=""; EXEMPLO=0; GUARDAR=3
# shellcheck disable=SC1090
source "$DEPLOY/sistemas/$S.conf"
RAIZ=/opt/$S; ETC=/etc/$S; DADOS=/var/lib/$S; NOME="${S//-/_}"; MODELOS="$DEPLOY/modelos"
VERSOES="$ESTEIRA/versoes"; REPO="$ESTEIRA/repo.git"
tem_certificado() { [[ -e "/etc/letsencrypt/live/$1/fullchain.pem" ]]; }
# O endereço que vale é o que o Nginx atende. Na primeira vez, o definitivo, se já tem certificado; senão, o provisório.
atende() { sed -nE 's/^[[:space:]]*server_name[[:space:]]+(.*);.*/ \1 /p' "/etc/nginx/sites-available/$S" 2>/dev/null | grep -F " $1 " > /dev/null; }
DEFINITIVO="$DOMINIO"
if [[ -n "$PROVISORIO" ]] && ! atende "$DEFINITIVO" && { atende "$PROVISORIO" || ! tem_certificado "$DEFINITIVO"; }; then DOMINIO="$PROVISORIO"; fi

passo() { printf '\n== %s\n' "$*"; }
morrer() { echo "PAREI: $*" >&2; exit 1; }
# Vale para a esteira e para quem está no terminal. Publicar é um por vez na máquina; voltar uma versão não compila nada, e só
# espera o que estiver em andamento no próprio ambiente.
# As travas ficam numa pasta só do root: quem consegue abrir o arquivo consegue segurá-lo.
travar() { local fd; install -d -m 0700 /run/ortus-travas; exec {fd}> "/run/ortus-travas/$1"; flock -n "$fd" || { echo "esperando $2 terminar"; flock "$fd"; }; }
uma_por_vez() { travar publicar "outra publicação"; }
so_neste() { travar "ambiente-$S" "o que está em andamento em $S"; }
variavel() { grep -E "^$2=" "$1" 2>/dev/null | tail -1 | cut -d= -f2- || true; }
# O que veio de uma branch (saída de programa, assunto de commit) antes de ir para o registro ou para um terminal: sem códigos de
# controle, que esconderiam linhas, e com teto.
limpo() { head -c 3000000 | tr -d '\000-\010\013\014\016-\037\177'; }

# As últimas palavras de uma unidade que não subiu, para o registro. O --sync espera o que ela acabou de escrever.
queixa() { local u=(); for x in "$@"; do u+=(-u "$x"); done; journalctl --sync; journalctl "${u[@]}" -n 25 --no-pager -o cat | cut -c1-300 >&2; }

# Um modelo com os nomes deste sistema no lugar dos @…@. PASTA é a da versão.
preencher() {
  local trancas cabecalhos="" exemplo="" peso=100 reservada=""; trancas="$(cat "$MODELOS/trancas.txt")"
  # Porta abaixo de 1024 só abre quem tem licença, e só a produção tem. Assim nenhum outro programa da máquina ocupa o lugar dela
  # no segundo em que ela reinicia, para receber os logins no lugar dela.
  [[ "$PORTA_SITE" -ge 1024 ]] || reservada=$'CapabilityBoundingSet=CAP_NET_BIND_SERVICE\nAmbientCapabilities=CAP_NET_BIND_SERVICE'
  if [[ "$EXEMPLO" == 1 ]]; then
    # Dado inventado não é para aparecer em busca, e ambiente de teste cede a vez à produção.
    cabecalhos='add_header X-Robots-Tag "noindex, nofollow" always;'; peso=30
    exemplo="$(sed "s|@PORTA_MENTIRA@|$PORTA_MENTIRA|g" "$MODELOS/nginx-exemplo.txt")"
  fi
  sed -e "s|@SISTEMA@|$S|g; s|@NOME@|$NOME|g; s|@DOMINIO@|$DOMINIO|g; s|@DOMINIOS@|$DOMINIO${OUTROS_DOMINIOS:+ $OUTROS_DOMINIOS}|g; s|@PORTA_SITE@|$PORTA_SITE|g; s|@PORTA_API@|$PORTA_API|g; s|@BANCO@|$BANCO|g; s|@CABECALHOS@|$cabecalhos|g; s|@PASTA@|${PASTA:-}|g; s|@DEPLOY@|$ESTEIRA/deploy|g; s|@PESO@|$peso|g" "$1" \
    | awk -v t="$trancas" -v e="$exemplo" -v r="$reservada" '$0 == "@TRANCAS@" { print t; next } $0 == "@PORTA_RESERVADA@" { if (r != "") print r; next } $0 == "@EXEMPLO@" { if (e != "") print e; next } { print }'
}

# As mesmas trancas dos serviços, para o que roda fora deles com código de uma versão.
mapfile -t TRANCAS < <(sed -n 's/^[A-Z][A-Za-z]*=.*/--property=&/p' "$MODELOS/trancas.txt")
# Um comando avulso, com as variáveis dos arquivos pedidos, num usuário que só existe enquanto ele roda. A saída passa por um cano:
# ele não toca no registro nem no terminal de quem chamou.
avulso() { # pasta, "arquivo de variáveis arquivo…", comando…
  local pasta="$1" e variaveis=(); for e in $2; do variaveis+=(-p "EnvironmentFile=$e"); done; shift 2
  systemd-run --quiet --pipe --wait --collect "${TRANCAS[@]}" -p "${QUEM:-DynamicUser=yes}" -p WorkingDirectory="$pasta" "${variaveis[@]}" "$@" < /dev/null 2>&1 | limpo
}

# ------------------------------------------------------------------ unidades do systemd
unidade() { preencher "$MODELOS/$1" > "/etc/systemd/system/$S-$1"; }
rotina() { # nome, caminho, repetições, horários…
  local h=""; for x in "${@:4}"; do h+="$x"$'\n'; done
  preencher "$MODELOS/rotina.service" | sed "s|@ROTINA@|$1|g; s|@CAMINHO@|$2|g; s|@REPETICOES@|$3|g" > "/etc/systemd/system/$S-$1.service"
  preencher "$MODELOS/rotina.timer" | sed "s|@ROTINA@|$1|g" | awk -v h="${h%$'\n'}" '$0 == "@HORARIOS@" { print h; next } { print }' > "/etc/systemd/system/$S-$1.timer"
}

servicos() {
  unidade site.service; unidade api.service; unidade copia.service
  [[ "$EXEMPLO" != 1 ]] || unidade mentira.service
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

# A API que responde é a desta versão? O nome da pasta é o commit, às vezes com a receita da compilação depois do ponto.
responde() { # porta, versão
  curl -fsS --max-time 8 "http://127.0.0.1:$1/api/saude/viva" 2>/dev/null | grep -F "+${2%%.*}\"" > /dev/null
}

# Depois de várias falhas seguidas o systemd espera até 2 minutos para tentar de novo (modelos/api.service), e reiniciar à mão não
# zera essa conta. Isto zera: uma tentativa nova começa sem o castigo da anterior.
zerar_espera() { systemctl reset-failed "$S-api" "$S-site" 2>/dev/null || true; }

# Reinicia e confere que quem responde é a versão pedida: se o systemd recusasse a unidade, o processo velho seguiria
# respondendo na mesma porta.
ligar() { # versão
  zerar_espera
  if [[ "$EXEMPLO" == 1 ]]; then systemctl restart "$S-mentira" && no_ar "http://127.0.0.1:$PORTA_MENTIRA/caixa" 20 || return 1; fi
  systemctl restart "$S-api" || return 1
  no_ar "http://127.0.0.1:$PORTA_API/api/saude/viva" 40 && responde "$PORTA_API" "$1" || return 1
  systemctl restart "$S-site" || return 1
  no_ar "http://127.0.0.1:$PORTA_SITE/login" 60
}

por_no_ar() { # pasta da versão
  PASTA="$1"
  # As peças das telas têm o nome do conteúdo. As de antes continuam sendo servidas: quem está com o Ortus aberto durante a
  # publicação ainda vai pedi-las.
  install -d -m 0755 "$RAIZ/estaticos/_next/static"; cp -rl --update=none "$PASTA/ortus/.next/static/." "$RAIZ/estaticos/_next/static/"
  servicos; ligar "$(basename "$PASTA")" || return 1
  ln -sfn "$PASTA" "$RAIZ/atual.novo" && mv -Tf "$RAIZ/atual.novo" "$RAIZ/atual"
  systemctl try-restart "$S-whatsapp.service" 2>/dev/null || true  # só onde ele foi instalado (docs/WHATSAPP.md)
}

# Nem a nova nem a de antes responderam: o defeito não é da versão (o banco caiu, faltou memória). A de antes já funcionou, então
# fica tentando subir, com intervalos cada vez maiores (modelos/site.service), e volta sozinha quando o resto voltar.
insistir() { zerar_espera; systemctl restart "$S-api" "$S-site" 2>/dev/null || true; }
# Sem versão anterior não há por que tentar: seria gastar a máquina dos outros sistemas.
desligar() { systemctl stop "$S-site" "$S-api" 2>/dev/null || true; }

# As que já foram ao ar neste ambiente, uma por linha: versão e quando. É para uma delas que se volta, da última para a primeira.
# A que alguém abandonou vai para o começo: voltar outra vez não pode trazer o defeito de novo.
anotar_publicada() { # pasta da versão, pasta da que foi abandonada
  local v ruim=""; v="$(basename "$1")"; [[ -z "${2:-}" ]] || ruim="$(basename "$2")"; touch "$RAIZ/publicadas"
  { awk -v r="$ruim" '$1 == r' "$RAIZ/publicadas"; awk -v v="$v" -v r="$ruim" '$1 != v && $1 != r' "$RAIZ/publicadas"; echo "$v $(date +%s)"; } > "$RAIZ/publicadas.novo"
  mv "$RAIZ/publicadas.novo" "$RAIZ/publicadas"
}

# ------------------------------------------------------------------ Nginx e certificado
certificado() { # domínio, outros nomes do mesmo site…
  local d nomes=(); for d in "$@"; do nomes+=(-d "$d"); done
  tem_certificado "$1" || certbot certonly --webroot -w /var/www/html --cert-name "$1" "${nomes[@]}" --non-interactive --agree-tos --quiet --deploy-hook "systemctl reload nginx"
}

nginx_deste_sistema() {
  preencher "$MODELOS/nginx.conf"
  # Quem guardou o endereço provisório é levado ao definitivo.
  if [[ -n "$PROVISORIO" && "$DOMINIO" == "$DEFINITIVO" ]] && tem_certificado "$PROVISORIO"; then
    sed "s|@PROVISORIO@|$PROVISORIO|g; s|@DOMINIO@|$DOMINIO|g" "$MODELOS/nginx-provisorio.conf"
  fi
}

# Escreve uma configuração e recarrega. Se o Nginx recusar, desfaz: os outros sites da máquina não podem cair por causa desta.
por_no_nginx() { # nome, com o conteúdo pela entrada
  local conf="/etc/nginx/sites-available/$1" anterior=""
  if [[ -e "$conf" ]]; then anterior="$conf.anterior"; cp -a "$conf" "$anterior"; fi
  cat > "$conf"; ln -sfn "$conf" "/etc/nginx/sites-enabled/$1"
  if ! nginx -t 2>/dev/null; then
    nginx -t 2>&1 | tail -4 >&2 || true
    mv "$conf" "$conf.recusada"
    if [[ -n "$anterior" ]]; then mv "$anterior" "$conf"; else rm -f "/etc/nginx/sites-enabled/$1"; fi
    morrer "o Nginx recusou a configuração, que foi retirada (ficou em $conf.recusada). Este site e os outros seguem como estavam"
  fi
  systemctl reload nginx
}

# ------------------------------------------------------------------ código
usuarios() { local u; for u in "$@"; do id "$u" > /dev/null 2>&1 || useradd --system --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin "$u"; done; }

# O git roda no usuário dele: o que vem do GitHub nunca é aberto pelo root. Com setpriv, e não runuser, que anotaria um login na
# máquina a cada vez.
git_() { setpriv --reuid=ortus-git --regid=ortus-git --init-groups --no-new-privs --bounding-set=-all --inh-caps=-all env HOME=/nonexistent GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 git -C "$REPO" "$@"; }
buscar_codigo() {
  if [[ ! -d "$REPO" ]]; then
    install -d -o ortus-git -g ortus-git -m 0755 "$REPO"
    git_ init --quiet --bare; git_ remote add origin "$REPOSITORIO"
  fi
  git_ fetch --quiet --prune --no-tags origin '+refs/heads/*:refs/heads/*' || morrer "não consegui falar com o GitHub"
}
# O commit de um hash ou de uma branch. Nunca de uma etiqueta: quem tem push cria uma com o nome de uma branch.
commit_de() { local r="$1"; [[ "$r" =~ ^[0-9a-f]{7,40}$ ]] || r="refs/heads/$r"; git_ rev-parse --verify --quiet "$r^{commit}"; }

# Compilar roda código de centenas de pacotes. Vai num usuário sem poder nenhum, que só grava onde o resultado dele fica, não
# enxerga os outros sistemas e não deixa nada para a compilação seguinte: a casa dele é um /tmp que some no fim. A máquina é
# dividida: ele tem teto, e cede a vez a todos.
construir() { # pasta, "onde pode gravar", comando… (NOVA é a pasta da versão, só para ler)
  local pasta="$1" gravar="$2"; shift 2
  systemctl stop ortus-compila.service 2>/dev/null || true  # sobra de uma publicação que foi interrompida
  systemd-run --quiet --pipe --wait --collect --unit=ortus-compila --uid=ortus-build --gid=ortus-build "${TRANCAS[@]}" -p WorkingDirectory="$pasta" \
    -p TemporaryFileSystem="/opt:ro /var/lib:ro /var/www:ro /srv:ro" -p BindReadOnlyPaths="$NOVA" -p BindPaths="$gravar" -p ReadWritePaths="$gravar" -p InaccessiblePaths="-/etc/letsencrypt -/etc/nginx" \
    -p RuntimeMaxSec=900 -p Nice=10 -p CPUWeight=20 -p IOWeight=20 -p MemoryMax=3500M -p CPUQuota=170% --setenv=HOME=/tmp --setenv=NEXT_TELEMETRY_DISABLED=1 "$@" < /dev/null 2>&1 | limpo
}
# As dependências de uma pasta, como o package-lock.json manda. Nenhum código delas roda aqui (--ignore-scripts), e o npm confere
# cada pacote pelo resumo que está no lock: por isso o cache dele pode durar.
instalar_dependencias() { # pasta, opções…
  local pasta="$1"; shift
  install -d -o ortus-build -g ortus-build -m 0755 "$ESTEIRA/npm" "$pasta/node_modules"
  construir "$pasta" "$ESTEIRA/npm $pasta/node_modules" npm ci --ignore-scripts --cache="$ESTEIRA/npm" --no-update-notifier --no-audit --no-fund --loglevel=error "$@" || return 1
  do_root "$pasta/node_modules"
}
# O que saiu de lá passa a ser do root, sem modo esquisito: ninguém o muda depois.
do_root() { chown -R root:root "$@"; chmod -R u=rwX,go=rX "$@"; }
# Do que deu certo, só as últimas linhas; do que deu errado, bem mais.
resumida() { local n="$1" s; shift; if s="$("$@")"; then [[ -z "$s" ]] || tail -n "$n" <<< "$s"; else tail -n 80 <<< "$s"; return 1; fi; }
