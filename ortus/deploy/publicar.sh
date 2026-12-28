#!/usr/bin/env bash
# Publica uma versão do Ortus nesta máquina. O mesmo comando serve para a primeira vez e para todas as outras.
#
#   sudo bash publicar.sh <sistema>                       a versão mais nova do `main`
#   sudo bash publicar.sh <sistema> --versao=<commit>     uma versão certa
#   sudo bash publicar.sh <sistema> --pacote=<arquivo> --versao=<nome>   um .tar.gz com `ortus/` e `_ambiente-teste/`
#   sudo bash publicar.sh <sistema> --so-nginx            só o Nginx, refeito com o modelo da versão que está no ar
#
# <sistema> é um arquivo de deploy/sistemas: `ortus` (o oficial) ou `ortus-demo` (a demonstração).
#
# O que faz, nesta ordem. Até o passo 6 o que está no ar não é tocado:
#   1. usuários, pastas, variáveis e segredos (só o que faltar);
#   2. baixa a versão para uma pasta só dela;
#   3. instala as dependências e compila, num usuário que só grava o resultado;
#   4. banco: na primeira vez cria; nas outras, tira uma cópia e aplica as migrations que faltam;
#   5. sobe a versão nova à parte, para ver se ela funciona;
#   6. troca a versão e reinicia (alguns segundos). Se não responder, volta sozinho para a anterior;
#   7. na primeira vez, o Nginx.
set -euo pipefail
umask 022

REPOSITORIO="${REPOSITORIO:-https://github.com/Ortus-digital/Dev.git}"
S="${1:?uso: sudo bash publicar.sh <sistema> [--versao=<commit>] [--pacote=<arquivo>] [--so-nginx]}"; shift
DEPLOY="$(cd "$(dirname "$0")" && pwd -P)"
source "$DEPLOY/comum.sh"
VERSAO=""; PACOTE=""; SO_NGINX=0
for a in "$@"; do case "$a" in --versao=*) VERSAO="${a#*=}";; --pacote=*) PACOTE="${a#*=}";; --so-nginx) SO_NGINX=1;; *) echo "não entendi: $a" >&2; exit 2;; esac; done
[[ -z "$PACOTE" ]] || PACOTE="$(realpath -e "$PACOTE")"
cd /  # a pasta de quem chama pode não abrir para os usuários abaixo

variavel() { grep -E "^$2=" "$1" 2>/dev/null | tail -1 | cut -d= -f2- || true; }

# Compilar roda código de centenas de pacotes. Vai num usuário sem poder nenhum, que só grava onde o resultado dele fica: nem
# o que o root roda depois, nem a versão no ar. A máquina é dividida: ele tem teto, e cede a vez aos outros sistemas.
construir() { # pasta, "onde pode gravar", comando…
  local pasta="$1" gravar="$2"; shift 2
  systemd-run --quiet --pipe --wait --collect --uid="$S-build" --gid="$S-build" -p WorkingDirectory="$pasta" \
    -p ProtectSystem=strict -p ReadWritePaths="$RAIZ/build $gravar" -p InaccessiblePaths="-$ETC -$DADOS" -p ProtectHome=yes -p PrivateTmp=yes -p NoNewPrivileges=yes \
    -p Nice=10 -p CPUWeight=20 -p IOWeight=20 -p MemoryMax=3500M -p CPUQuota=170% --setenv=HOME="$RAIZ/build" --setenv=NEXT_TELEMETRY_DISABLED=1 --setenv=NPM_CONFIG_UPDATE_NOTIFIER=false "$@"
}

# ------------------------------------------------------------------ 1
preparar() {
  passo "usuários e pastas"
  local u
  for u in "$S" "$S-api" "$S-build"; do id "$u" > /dev/null 2>&1 || useradd --system --home-dir "/nonexistent" --no-create-home --shell /usr/sbin/nologin "$u"; done
  install -d -o root -g root -m 0755 "$RAIZ" "$RAIZ/versoes" "$DADOS" "$ETC"
  install -d -o "$S-build" -g "$S-build" -m 0755 "$RAIZ/build"
  install -d -o "$S-api" -g "$S-api" -m 0700 "$DADOS/arquivos"
  # A cópia é do `postgres`; a API só confere a data e o tamanho dela.
  install -d -o postgres -g "$S-api" -m 0750 "$DADOS/backup"
}

variaveis() {
  passo "variáveis e segredos"
  if [[ ! -f "$ETC/site.env" ]]; then
    preencher "$MODELOS/site.env" | install -o root -g "$S" -m 0640 /dev/stdin "$ETC/site.env"; echo "criado: $ETC/site.env"
  fi
  if [[ ! -f "$ETC/api.env" ]]; then
    local senha_api senha_dono novo; senha_api="$(openssl rand -hex 24)"; senha_dono="$(openssl rand -hex 24)"; novo="$(mktemp)"
    preencher "$MODELOS/api.env" | while IFS= read -r linha; do
      case "$linha" in
        DATABASE_URL=@URL_DA_API@) echo "DATABASE_URL=postgresql://${BANCO}_api:$senha_api@127.0.0.1:5432/$BANCO" ;;
        '#'*) echo "$linha" ;;
        *=@GERAR@) echo "${linha%%=*}=$(openssl rand -hex 32)" ;;
        *) echo "$linha" ;;
      esac
    done > "$novo"
    install -o root -g "$S-api" -m 0640 "$novo" "$ETC/api.env"; rm -f "$novo"
    # Só as migrations e os comandos usam o dono do banco: nem a API lê este arquivo.
    printf '# O dono do banco: só para as migrations e para deploy/comando.sh.\nDATABASE_URL=postgresql://%s_dono:%s@127.0.0.1:5432/%s\nNEXT_PUBLIC_APP_URL=https://%s\n' "$BANCO" "$senha_dono" "$BANCO" "$DOMINIO" \
      | install -o root -g root -m 0600 /dev/stdin "$ETC/banco.env"
    echo "criados: $ETC/api.env e $ETC/banco.env (segredos ao acaso, não mostrados)"
  fi
  [[ -n "$(variavel "$ETC/api.env" DATABASE_URL)" && -n "$(variavel "$ETC/banco.env" DATABASE_URL)" ]] \
    || morrer "$ETC/api.env ou $ETC/banco.env não tem DATABASE_URL. É de outra instalação? Tire os dois do lugar e rode de novo"
}

# ------------------------------------------------------------------ 2
# A pasta que está no ar nunca é mexida: a mesma versão publicada de novo ganha outra.
pasta_nova() {
  NOVA="$RAIZ/versoes/$VERSAO"
  if [[ "$(readlink -f "$RAIZ/atual" 2>/dev/null)" == "$NOVA" ]]; then VERSAO="$VERSAO-$(date +%m%d%H%M%S)"; NOVA="$RAIZ/versoes/$VERSAO"; fi
  rm -rf "$NOVA"; install -d -m 0755 "$NOVA"
}

baixar() {
  passo "versão"
  if [[ -n "$PACOTE" ]]; then
    [[ "$VERSAO" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || morrer "com --pacote, diga o nome: --versao=<nome>"
    pasta_nova
    tar -xzf "$PACOTE" -C "$NOVA" --no-same-owner
  else
    # Fora do alcance de quem compila: é daqui que saem os programas que o root roda.
    local repo="$RAIZ/repo.git" commit
    if [[ -d "$repo" ]]; then git -C "$repo" fetch --quiet --prune; else git clone --quiet --mirror "$REPOSITORIO" "$repo"; fi
    commit="$(git -C "$repo" rev-parse --verify "${VERSAO:-main}^{commit}")"
    VERSAO="${commit:0:7}"; pasta_nova
    git -C "$repo" archive "$commit" ortus _ambiente-teste | tar -x -C "$NOVA" --no-same-owner
  fi
  chown -R root:root "$NOVA"; chmod -R u=rwX,go=rX "$NOVA"
  [[ -f "$NOVA/ortus/api/package.json" ]] || morrer "a versão $VERSAO não tem a API"
  echo "ORTUS_COMMIT=$VERSAO" > "$NOVA/versao.env"
  echo "$VERSAO → $NOVA"
}

# ------------------------------------------------------------------ 3
# Dependências iguais às da versão no ar são reaproveitadas (sem ocupar disco de novo). Ficam do root: ninguém as muda depois.
dependencias() {
  local pasta="$NOVA/$1" antes; antes="$(readlink -f "$RAIZ/atual" 2>/dev/null || true)/$1"
  if [[ -d "$antes/node_modules" ]] && cmp -s "$antes/package-lock.json" "$pasta/package-lock.json"; then
    cp -al "$antes/node_modules" "$pasta/node_modules"; echo "$1: as mesmas de antes"; return
  fi
  install -d -o "$S-build" -g "$S-build" "$pasta/node_modules"
  # Sem os programas de instalação dos pacotes: até aqui nenhum código deles roda.
  construir "$pasta" "$pasta/node_modules" npm ci --ignore-scripts --no-audit --no-fund --loglevel=error "${@:2}" | tail -1
  chown -R root:root "$pasta/node_modules"; echo "$1: instaladas"
}

compilar() {
  passo "dependências"
  dependencias ortus --include=dev
  dependencias ortus/api --include=dev
  local site="$NOVA/ortus" api="$NOVA/ortus/api"
  install -d -o "$S-build" -g "$S-build" "$api/dist" "$site/.next"
  install -o "$S-build" -g "$S-build" -m 0644 /dev/null "$site/next-env.d.ts"
  passo "API"
  construir "$api" "$api/dist" node node_modules/@nestjs/cli/bin/nest.js build
  passo "site (alguns minutos)"
  construir "$site" "$site/.next $site/next-env.d.ts" --setenv=NODE_ENV=production -p EnvironmentFile="$ETC/site.env" node node_modules/next/dist/bin/next build | tail -4
  chown -R root:root "$api/dist" "$site/.next" "$site/next-env.d.ts"
  # Só o site grava aqui: o cache das páginas e imagens dele.
  install -d "$site/.next/cache"; chown -R "$S:$S" "$site/.next/cache"
}

# ------------------------------------------------------------------ 4
do_dono() { avulso "$NOVA/ortus" "$ETC/banco.env" /usr/bin/node "$@"; }
existe_banco() { [[ "$(sudo -u postgres psql -Atqc "SELECT 1 FROM pg_database WHERE datname = '$BANCO'")" == 1 ]]; }
banco() {
  passo "banco $BANCO"
  if ! existe_banco; then
    local senha_dono senha_api
    senha_dono="$(variavel "$ETC/banco.env" DATABASE_URL | sed -E 's|^[^:]+://[^:]+:([^@]+)@.*$|\1|')"
    senha_api="$(variavel "$ETC/api.env" DATABASE_URL | sed -E 's|^[^:]+://[^:]+:([^@]+)@.*$|\1|')"
    # As senhas vão pelo ambiente do processo: a linha de comando qualquer usuário da máquina vê. E com `runuser`, porque o
    # `sudo` anota no registro da máquina as variáveis que repassa.
    ( cd "$NOVA/ortus" && export PG_ADMIN='postgresql:///postgres?host=/var/run/postgresql' SENHA_DONO="$senha_dono" SENHA_API="$senha_api" \
      && runuser -u postgres -- node scripts/instalar-banco.mjs "--banco=$BANCO" ) || morrer "o banco não foi criado"
  else
    # A hora no nome: publicar de novo depois de uma migration que deu errado não pode gravar por cima da cópia boa.
    sudo -u postgres bash "$NOVA/ortus/deploy/copiar-banco.sh" "$BANCO" "$DADOS/backup" "antes-$VERSAO-$(date +%Y%m%d%H%M%S)" || morrer "sem a cópia de antes, não mexo no banco"
    do_dono scripts/migrations-pendentes.mjs --aplicar "--banco=$BANCO" || morrer "uma migration falhou. O que está no ar continua como estava"
  fi
}

# ------------------------------------------------------------------ 5
# A versão nova sobe primeiro à parte, noutra porta, com as variáveis e o banco de verdade. Se nem isso consegue, quem está
# usando nem percebe.
experimentar() {
  passo "experimentar"
  local porta=$((PORTA_API + 10000)) unidade="$S-experiencia" i subiu=0
  systemctl stop "$unidade" 2>/dev/null || true
  systemd-run --quiet --collect --unit="$unidade" --uid="$S-api" --gid="$S-api" -p WorkingDirectory="$NOVA/ortus/api" \
    -p EnvironmentFile="$ETC/api.env" -p EnvironmentFile="$NOVA/versao.env" -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p NoNewPrivileges=yes -p MemoryMax=1000M \
    --setenv=NODE_ENV=production --setenv=API_PORT="$porta" /usr/bin/node dist/api/src/main.js
  for i in $(seq 1 40); do
    curl -fsS --max-time 8 "http://127.0.0.1:$porta/api/saude/viva" 2>/dev/null | grep -qF "+$VERSAO\"" && { subiu=1; break; }
    systemctl is-active --quiet "$unidade" || break
    sleep 1
  done
  [[ "$subiu" == 1 ]] || journalctl -u "$unidade" -n 25 --no-pager -o cat | cut -c1-300 >&2
  systemctl stop "$unidade" 2>/dev/null || true
  [[ "$subiu" == 1 ]] || morrer "a versão $VERSAO não sobe. O que está no ar continua como estava"
  echo "a versão $VERSAO sobe e fala com o banco"
}

# ------------------------------------------------------------------ 6
trocar() {
  passo "trocar"
  local anterior; anterior="$(readlink -f "$RAIZ/atual" 2>/dev/null || true)"; [[ -d "$anterior/ortus" ]] || anterior=""
  if ! por_no_ar "$NOVA"; then
    journalctl -u "$S-api" -u "$S-site" -n 25 --no-pager -o cat | cut -c1-300 >&2
    if [[ -n "$anterior" ]] && por_no_ar "$anterior"; then morrer "a versão $VERSAO não respondeu: voltei para $(basename "$anterior"), que está no ar"; fi
    desligar
    morrer "a versão $VERSAO não respondeu${anterior:+, nem a anterior}. Está tudo desligado: veja journalctl -u $S-api -u $S-site"
  fi
  # A marca de que esta já funcionou: é para uma destas que se volta.
  touch "$NOVA/no-ar"
  systemctl enable --quiet "$S-api" "$S-site"
  systemctl enable --quiet --now "$S-copia.timer" "$S-rapida.timer" "$S-vigia.timer" "$S-backup.timer" "$S-assinaturas.timer" "$S-lembretes.timer"
  [[ -n "$anterior" ]] && basename "$anterior" > "$RAIZ/anterior.txt"
  echo "no ar: $VERSAO"
}

# ------------------------------------------------------------------ 7
preencher_nginx() {
  preencher "$MODELOS/nginx.conf"
  [[ "$DEMONSTRACAO" != 1 ]] || preencher "$NOVA/_ambiente-teste/vps/nginx-mentira.conf"
}

frente() { # `refazer` = escreve de novo, mesmo que já exista
  passo "Nginx"
  local conf="/etc/nginx/sites-available/$S" anterior=""
  if [[ -e "$conf" && "${1:-}" != refazer ]]; then
    # Só quando o modelo muda é que alguém precisa olhar: pode haver ajuste feito à mão no que está lá.
    preencher_nginx | cmp -s - "$conf" || echo "$conf não é igual ao modelo desta versão. Para refazer: publicar.sh $S --so-nginx"
    return
  fi
  [[ -e "/etc/letsencrypt/live/$DOMINIO/fullchain.pem" ]] || { echo "falta o certificado de $DOMINIO: sudo certbot certonly --webroot -w /var/www/html -d $DOMINIO. Depois rode de novo com --so-nginx."; return; }
  if [[ -e "$conf" ]]; then anterior="$conf.anterior"; cp -a "$conf" "$anterior"; fi
  preencher_nginx > "$conf"
  ln -sfn "$conf" "/etc/nginx/sites-enabled/$S"
  # Nunca deixar os outros sites da máquina com o Nginx quebrado.
  if ! nginx -t 2>/dev/null; then
    nginx -t 2>&1 | tail -4 >&2 || true
    mv "$conf" "$conf.recusada"
    if [[ -n "$anterior" ]]; then mv "$anterior" "$conf"; else rm -f "/etc/nginx/sites-enabled/$S"; fi
    morrer "o Nginx recusou a configuração, que foi retirada (ficou em $conf.recusada). Este site e os outros seguem como estavam"
  fi
  systemctl reload nginx
}

arrumar() {
  local atual v; atual="$(readlink -f "$RAIZ/atual")"
  # Tentativa que não chegou ao ar não serve para voltar, e ocuparia o lugar de uma que serve.
  for v in "$RAIZ"/versoes/*/; do [[ -e "$v/no-ar" || "$(readlink -f "$v")" == "$atual" ]] || rm -rf "$v"; done
  # Ficam a que está no ar e as duas últimas: é para onde deploy/voltar.sh volta.
  ls -1dt "$RAIZ"/versoes/*/ 2>/dev/null | tail -n +4 | while IFS= read -r v; do [[ "$(readlink -f "$v")" == "$atual" ]] || rm -rf "$v"; done
}

if [[ "$SO_NGINX" == 1 ]]; then
  NOVA="$(readlink -f "$RAIZ/atual")"; MODELOS="$NOVA/ortus/deploy/modelos"
  [[ -d "$MODELOS" ]] || morrer "não há versão de $S no ar"
  frente refazer; exit 0
fi

preparar
baixar
# Daqui em diante valem os modelos da versão que está sendo publicada.
MODELOS="$NOVA/ortus/deploy/modelos"
variaveis
compilar
if [[ "$DEMONSTRACAO" == 1 ]]; then passo "demonstração"; source "$NOVA/_ambiente-teste/vps/demonstracao.sh"; else banco; fi
experimentar
trocar
frente
arrumar
passo "pronto"
echo "https://$DOMINIO  versão $VERSAO"
echo "voltar para a anterior: sudo bash $RAIZ/atual/ortus/deploy/voltar.sh $S"
