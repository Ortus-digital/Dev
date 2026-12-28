#!/usr/bin/env bash
# Põe uma versão do Ortus no ar num dos ambientes. O mesmo comando serve para a primeira vez e para todas as outras.
# No dia a dia quem chama é a esteira, a cada push (esteira/esteira.mjs). À mão:
#
#   sudo bash publicar.sh <sistema>                     a ponta da branch do ambiente
#   sudo bash publicar.sh <sistema> --versao=<commit>   uma versão certa
#   sudo bash publicar.sh <sistema> --banco-do-zero     refaz o banco com os dados de exemplo (nunca em produção)
#   sudo bash publicar.sh <sistema> --so-nginx          só o Nginx, refeito com o modelo desta pasta
#
# <sistema> é um arquivo de sistemas/: ortus (produção), ortus-staging ou ortus-develop.
#
# O que faz, nesta ordem. Até o passo 6 o que está no ar não é tocado:
#   1. usuários, pastas, variáveis e segredos (só o que faltar);
#   2. acha o commit;
#   3. compila, num usuário que só grava o resultado. Cada commit é compilado uma vez, e a mesma compilação serve aos três
#      ambientes: o que chega à produção é, arquivo por arquivo, o que foi testado antes;
#   4. banco: na primeira vez cria; nas outras, tira uma cópia e aplica as migrations que faltam;
#   5. sobe a versão nova à parte, para ver se ela funciona;
#   6. troca e reinicia (um ou dois segundos). Se não responder, volta sozinho para a anterior;
#   7. na primeira vez, o certificado e o Nginx.
set -euo pipefail
umask 022

S="${1:?uso: sudo bash publicar.sh <sistema> [--versao=<commit>] [--banco-do-zero] [--so-nginx]}"; shift
DEPLOY="$(cd "$(dirname "$0")" && pwd -P)"
source "$DEPLOY/comum.sh"
PEDIDA=""; SO_NGINX=0; DO_ZERO=0
for a in "$@"; do case "$a" in --versao=*) PEDIDA="${a#*=}";; --so-nginx) SO_NGINX=1;; --banco-do-zero) DO_ZERO=1;; *) echo "não entendi: $a" >&2; exit 2;; esac; done
[[ "$DO_ZERO" == 0 || "$EXEMPLO" == 1 ]] || morrer "--banco-do-zero apaga tudo: só vale onde os dados são de exemplo"
cd /  # a pasta de quem chama pode não abrir para os usuários abaixo
uma_por_vez; so_neste


# ------------------------------------------------------------------ 1
preparar() {
  passo "usuários e pastas"
  usuarios "$S" "$S-api" ortus-build ortus-git
  install -d -o root -g root -m 0755 "$ESTEIRA" "$VERSOES" "$RAIZ" "$DADOS" "$ETC"
  install -d -o ortus-build -g ortus-build -m 0755 "$ESTEIRA/build"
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
achar() {
  passo "commit"
  # A esteira já trouxe o commit que ela pede: publicar de novo não depende do GitHub.
  [[ "$PEDIDA" =~ ^[0-9a-f]{40}$ ]] && git_ cat-file -e "$PEDIDA^{commit}" 2>/dev/null || buscar_codigo
  COMMIT="$(commit_de "${PEDIDA:-$RAMO}")" || morrer "não achei \"${PEDIDA:-$RAMO}\" no repositório"
  git_ log -1 --format='%h %s (%an)' "$COMMIT" | limpo
}

# ------------------------------------------------------------------ 3
# O que vai para dentro do site ao compilar. Ambientes com os mesmos valores dividem a mesma compilação. O endereço fica de
# fora: o site não sabe onde está.
embutidas() { grep -E '^NEXT_PUBLIC_[A-Z0-9_]+=' "$ETC/site.env" | grep -v '^NEXT_PUBLIC_APP_URL=' | LC_ALL=C sort || true; }

# `pronta` guarda a receita e o commit inteiro. O nome da pasta é só o começo dele, e dois commits podem começar igual.
versao() {
  local receita dela="" commit=""; receita="$(embutidas | sha256sum | cut -c1-6)"
  VERSAO="${COMMIT:0:7}"; NOVA="$VERSOES/$VERSAO"
  if [[ -e "$NOVA/pronta" ]]; then read -r dela commit < "$NOVA/pronta" || true; fi
  if [[ -n "$dela" && "$dela" != "$receita" ]]; then
    VERSAO+=".$receita"; NOVA="$VERSOES/$VERSAO"; dela=""; commit=""
    if [[ -e "$NOVA/pronta" ]]; then read -r dela commit < "$NOVA/pronta" || true; fi
  fi
  if [[ -n "$dela" ]]; then
    [[ "$commit" == "$COMMIT" ]] || morrer "já há outro commit compilado que começa com ${COMMIT:0:7}. Faça um commit novo"
    passo "compilação"; echo "a mesma já feita para este commit"; return
  fi
  igual_a_outra "$receita" || { extrair; compilar; }
  echo "$receita $COMMIT" > "$NOVA/pronta"
}

# Um pull request juntado no GitHub é um commit novo com o mesmo conteúdo. Se esse conteúdo já foi compilado, é a mesma compilação que
# vai ao ar, sem ocupar disco de novo (os arquivos são do root, e ninguém os muda).
igual_a_outra() { # receita
  local arvore v outra dela commit; arvore="$(git_ rev-parse "$COMMIT^{tree}")"
  for v in "$VERSOES"/*/; do
    outra="${v%/}"; read -r dela commit 2>/dev/null < "$outra/pronta" || continue
    [[ "$dela" == "$1" && -n "$commit" && "$(git_ rev-parse --verify --quiet "$commit^{tree}" 2>/dev/null)" == "$arvore" ]] || continue
    rm -rf "$NOVA"; cp -al "$outra" "$NOVA"; rm -f "$NOVA/pronta" "$NOVA/versao.env"
    echo "ORTUS_COMMIT=${COMMIT:0:7}" > "$NOVA/versao.env"
    # O Next anota a própria pasta nestes dois. O sed grava arquivos novos: os da outra versão não mudam.
    sed -i "s|$outra/|$NOVA/|g" "$NOVA"/ortus/.next/required-server-files.{js,json} 2>/dev/null || true
    # Se ela ainda se referir à outra, que um dia vai ser apagada, não serve: compila de novo.
    if grep -rqF "$outra/" "$NOVA/ortus/.next" "$NOVA/ortus/api/dist"; then rm -rf "$NOVA"; return 1; fi
    passo "compilação"; echo "a mesma da $(basename "$outra"), que tem o mesmo conteúdo"; return 0
  done
  return 1
}

extrair() {
  passo "código"
  rm -rf "$NOVA"; install -d -m 0755 "$NOVA"
  git_ archive "$COMMIT" ortus _ambiente-teste | tar -x -C "$NOVA" --no-same-owner --no-same-permissions
  # Um atalho apontando para fora faria o root, daqui para baixo, mexer onde não deve.
  local x; x="$(find "$NOVA" ! -type f ! -type d -printf '%P' -quit)"
  [[ -z "$x" ]] || morrer "este commit tem um atalho (symlink) no lugar de um arquivo: $x"
  # O npm obedeceria a estes antes do package-lock.json, que é o que se confere para reaproveitar dependências.
  x="$(find "$NOVA" \( -name npm-shrinkwrap.json -o -name .npmrc \) -printf '%P' -quit)"
  [[ -z "$x" ]] || morrer "este commit traz $x, que muda o que é instalado por fora do package-lock.json"
  rm -rf "$NOVA"/ortus/{node_modules,.next,next-env.d.ts} "$NOVA"/ortus/api/{node_modules,dist}
  do_root "$NOVA"
  [[ -f "$NOVA/ortus/api/package.json" ]] || morrer "este commit é de antes da API: não dá para publicar"
  echo "ORTUS_COMMIT=${COMMIT:0:7}" > "$NOVA/versao.env"
}

# Dependências iguais às de outra versão são reaproveitadas, sem ocupar disco de novo.
dependencias() {
  local pasta="$NOVA/$1" v
  for v in "$VERSOES"/*/; do
    if [[ -e "$v/pronta" && -d "$v/$1/node_modules" ]] && cmp -s "$v/$1/package-lock.json" "$pasta/package-lock.json"; then
      cp -al "$v/$1/node_modules" "$pasta/node_modules"; echo "$1: as mesmas da $(basename "$v")"; return
    fi
  done
  resumida 1 instalar_dependencias "$pasta" --include=dev || morrer "as dependências de $1 não instalaram"
  echo "$1: instaladas"
}

compilar() {
  passo "dependências"
  dependencias ortus
  dependencias ortus/api
  [[ "$(variavel "$ETC/site.env" NEXT_PUBLIC_WHATSAPP_ATIVO)" == 0 ]] || dependencias ortus/services/whatsapp
  local site="$NOVA/ortus" api="$NOVA/ortus/api" linha variaveis=()
  install -d -o ortus-build -g ortus-build "$api/dist" "$site/.next"
  install -o ortus-build -g ortus-build -m 0644 /dev/null "$site/next-env.d.ts"
  passo "API"
  resumida 3 construir "$api" "$api/dist" node node_modules/@nestjs/cli/bin/nest.js build || morrer "a API não compilou"
  passo "site"
  while IFS= read -r linha; do [[ -z "$linha" ]] || variaveis+=(--setenv="$linha"); done < <(embutidas)
  resumida 4 construir "$site" "$site/.next $site/next-env.d.ts" --setenv=NODE_ENV=production "${variaveis[@]}" node node_modules/next/dist/bin/next build || morrer "as telas não compilaram"
  do_root "$api/dist" "$site/.next" "$site/next-env.d.ts"
  # Daqui o Nginx serve direto, para qualquer um: atalho nenhum pode levar a outro lugar da máquina.
  [[ -z "$(find "$site/.next/static" ! -type f ! -type d -print -quit)" ]] || morrer "a compilação deixou um atalho nas peças das telas"
  # Lugar do cache de cada ambiente, que entra por cima (modelos/site.service).
  rm -rf "$site/.next/cache"; install -d "$site/.next/cache"
}

# ------------------------------------------------------------------ 4
do_dono() { avulso "$NOVA/ortus" "$ETC/banco.env" /usr/bin/node "$@"; }
senha_de() { variavel "$1" DATABASE_URL | sed -E 's|^[^:]+://[^:]+:([^@]+)@.*$|\1|'; }
existe_banco() { [[ "$(runuser -u postgres -- psql -XAtqc "SELECT 1 FROM pg_database WHERE datname = '$BANCO'")" == 1 ]]; }

# O que precisa de superusuário é só isto, e está aqui. As tabelas quem cria é o dono do banco, que não manda em mais nada.
criar_banco() {
  local dono api conexoes=-1; dono="$(senha_de "$ETC/banco.env")"; api="$(senha_de "$ETC/api.env")"
  # O Postgres é um só para a máquina: um ambiente de exemplo não pode gastar as conexões da produção.
  [[ "$EXEMPLO" != 1 ]] || conexoes=25
  [[ "$dono" =~ ^[0-9a-f]{32,}$ && "$api" =~ ^[0-9a-f]{32,}$ ]] || morrer "as senhas do banco em $ETC não são as que a publicação gera"
  # As senhas entram pela entrada do psql: a linha de comando qualquer usuário da máquina vê. E um erro aqui não é anotado.
  runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d postgres <<SQL || morrer "o banco não foi criado"
SET log_min_error_statement = panic;
SELECT 'CREATE ROLE ' || papel FROM (VALUES ('anon'), ('authenticated'), ('service_role'), ('${BANCO}_dono'), ('${BANCO}_api')) AS x(papel) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = papel) \gexec
ALTER ROLE service_role BYPASSRLS;
ALTER ROLE ${BANCO}_dono LOGIN PASSWORD '$dono' CONNECTION LIMIT $conexoes;
ALTER ROLE ${BANCO}_api LOGIN NOINHERIT PASSWORD '$api' CONNECTION LIMIT $conexoes;
GRANT anon, authenticated, service_role TO ${BANCO}_api, ${BANCO}_dono;
CREATE DATABASE $BANCO OWNER ${BANCO}_dono ENCODING 'UTF8' TEMPLATE template0;
ALTER DATABASE $BANCO SET timezone TO 'UTC';
REVOKE ALL ON DATABASE $BANCO FROM PUBLIC;
GRANT CONNECT ON DATABASE $BANCO TO ${BANCO}_api;
SQL
}
apagar_banco() { runuser -u postgres -- dropdb --if-exists --force "$BANCO"; }

banco() {
  passo "banco"
  if [[ "$DO_ZERO" == 1 ]]; then
    systemctl stop "$S-api" 2>/dev/null || true
    apagar_banco || { systemctl start "$S-api" 2>/dev/null || true; morrer "não consegui apagar o banco $BANCO. Ele continua como estava"; }
  fi
  if ! existe_banco; then
    criar_banco
    if ! do_dono scripts/instalar-banco.mjs --so-montar "--banco=$BANCO" || { [[ "$EXEMPLO" == 1 ]] && ! semear; }; then
      apagar_banco; morrer "o banco $BANCO não ficou completo, e foi desfeito"
    fi
    return
  fi
  if [[ "$EXEMPLO" != 1 ]]; then
    # A hora no nome: publicar de novo depois de uma migration que deu errado não pode gravar por cima da cópia boa.
    runuser -u postgres -- bash "$DEPLOY/copiar-banco.sh" "$BANCO" "$DADOS/backup" "antes-$VERSAO-$(date +%Y%m%d%H%M%S)" || morrer "sem a cópia de antes, não mexo no banco"
  fi
  do_dono scripts/migrations-pendentes.mjs --aplicar "--banco=$BANCO" || morrer "uma migration falhou. O que está no ar continua como estava"
}

# ------------------------------------------------------------------ 5
# A versão nova sobe primeiro à parte, a API e o site, noutras portas e com as variáveis e o banco de verdade. Se nem isso
# consegue, quem está usando nem percebe.
experimentar() {
  passo "experimentar"
  local api=$((PORTA_API + 10000)) site=$((PORTA_SITE + 10000)) u="$S-experiencia" subiu=0 i
  systemctl stop "$u-api" "$u-site" 2>/dev/null || true
  systemd-run --quiet --collect --unit="$u-api" --uid="$S-api" --gid="$S-api" "${TRANCAS[@]}" -p WorkingDirectory="$NOVA/ortus/api" -p MemoryMax=1000M \
    -p EnvironmentFile="$ETC/api.env" -p EnvironmentFile="$NOVA/versao.env" --setenv=NODE_ENV=production /usr/bin/env API_PORT="$api" /usr/bin/node dist/api/src/main.js
  systemd-run --quiet --collect --unit="$u-site" --uid="$S" --gid="$S" "${TRANCAS[@]}" -p WorkingDirectory="$NOVA/ortus" -p MemoryMax=1000M -p TemporaryFileSystem="$NOVA/ortus/.next/cache:mode=1777" \
    -p EnvironmentFile="$ETC/site.env" --setenv=NODE_ENV=production --setenv=NEXT_TELEMETRY_DISABLED=1 /usr/bin/env ORTUS_API_URL="http://127.0.0.1:$api" /usr/bin/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port "$site"
  for i in $(seq 1 45); do
    if responde "$api" "$VERSAO" && no_ar "http://127.0.0.1:$site/login" 1; then subiu=1; break; fi
    systemctl is-active --quiet "$u-api" && systemctl is-active --quiet "$u-site" || break
    sleep 1
  done
  [[ "$subiu" == 1 ]] || queixa "$u-api" "$u-site"
  systemctl stop "$u-api" "$u-site" 2>/dev/null || true
  [[ "$subiu" == 1 ]] || morrer "a versão $VERSAO não sobe. O que está no ar continua como estava"
  echo "a versão $VERSAO sobe: a API fala com o banco, e o site abre"
}

# ------------------------------------------------------------------ 6
trocar() {
  passo "trocar"
  local anterior; anterior="$(readlink -f "$RAIZ/atual" 2>/dev/null || true)"; [[ -d "$anterior/ortus" ]] || anterior=""
  if ! por_no_ar "$NOVA"; then
    queixa "$S-api" "$S-site"
    [[ -n "$anterior" ]] || { desligar; morrer "a versão $VERSAO não respondeu, e está desligada: veja journalctl -u $S-api -u $S-site"; }
    por_no_ar "$anterior" || { insistir; morrer "a versão $VERSAO não respondeu, nem a $(basename "$anterior"), que estava no ar e fica tentando subir. Veja o banco e a memória: journalctl -u $S-api -u $S-site"; }
    morrer "a versão $VERSAO não respondeu: voltei para $(basename "$anterior"), que está no ar"
  fi
  anotar_publicada "$NOVA"
  systemctl enable --quiet "$S-api" "$S-site"; [[ "$EXEMPLO" != 1 ]] || systemctl enable --quiet "$S-mentira"
  systemctl enable --quiet --now "$S-copia.timer" "$S-rapida.timer" "$S-vigia.timer" "$S-backup.timer" "$S-assinaturas.timer" "$S-lembretes.timer"
  echo "no ar: $VERSAO"
}

# ------------------------------------------------------------------ 7
frente() { # `refazer` = escreve de novo, mesmo que já exista
  passo "Nginx"
  local conf="/etc/nginx/sites-available/$S"
  # Portas novas em sistemas/$S.conf: sem refazer, o Nginx mandaria todo mundo para onde não há ninguém.
  if [[ -e "$conf" && "${1:-}" != refazer ]] && grep -qF "127.0.0.1:$PORTA_SITE;" "$conf" && grep -qF "127.0.0.1:$PORTA_API;" "$conf"; then
    # Só quando o modelo muda é que alguém precisa olhar: pode haver ajuste feito à mão no que está lá.
    nginx_deste_sistema | cmp -s - "$conf" || echo "$conf não é igual ao modelo. Para refazer: publicar.sh $S --so-nginx"
    return
  fi
  # shellcheck disable=SC2086  # são vários nomes
  certificado "$DOMINIO" $OUTROS_DOMINIOS || { echo "ainda não deu para tirar o certificado de $DOMINIO (o endereço aponta para esta máquina?). Depois: publicar.sh $S --so-nginx"; return; }
  nginx_deste_sistema | por_no_nginx "$S"
}

# Quem usa chega pelo Nginx: é por ele que se confere, no fim.
conferir() {
  tem_certificado "$DOMINIO" || return 0
  local i por=(curl -fsS --max-time 15 --resolve "$DOMINIO:443:127.0.0.1")
  for i in 1 2 3 4 5; do
    { "${por[@]}" "https://$DOMINIO/api/saude/viva" | grep -F "+${VERSAO%%.*}\"" && "${por[@]}" "https://$DOMINIO/login"; } > /dev/null 2>&1 && return 0
    sleep 1
  done
  morrer "a versão $VERSAO subiu, mas https://$DOMINIO não chega nela. Veja o Nginx, ou refaça: publicar.sh $S --so-nginx"
}

# Ficam as que estão no ar em algum ambiente, as últimas de cada um, para voltar, e as compiladas agora há pouco.
arrumar() {
  local c r v ficam
  ficam="$(for c in "$DEPLOY"/sistemas/*.conf; do
    r="/opt/$(basename "$c" .conf)"; [[ -d "$r" ]] || continue
    [[ ! -e "$r/atual" ]] || basename "$(readlink -f "$r/atual")"
    # O histórico não existe antes da primeira publicação.
    [[ ! -f "$r/publicadas" ]] || tail -n "$(sed -n 's/^GUARDAR=//p' "$c" | grep . || echo 3)" "$r/publicadas" | cut -d' ' -f1
  done | sort -u)"
  for v in "$VERSOES"/*/; do grep -qxF "$(basename "$v")" <<< "$ficam" || [[ -n "$(find "$v" -maxdepth 0 -mmin -120)" ]] || rm -rf "$v"; done
  # Peça de tela que só existe aqui (a versão dela já saiu) fica um mês.
  find "$RAIZ/estaticos" -type f -links 1 -mtime +30 -delete 2>/dev/null || true
}

if [[ "$SO_NGINX" == 1 ]]; then frente refazer; exit; fi

preparar
variaveis
source "$DEPLOY/exemplo.sh"
achar
versao
banco
experimentar
trocar
conta_da_equipe || echo "o login da equipe não entrou neste ambiente: esteira/login-da-equipe.sh"
frente
conferir
arrumar
passo "pronto"
echo "https://$DOMINIO  versão $VERSAO"
