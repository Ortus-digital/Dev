#!/usr/bin/env bash
# Instala a esteira nesta máquina, ou troca os programas dela pelos desta pasta.
#   sudo bash instalar.sh [commit]     de dentro de uma cópia do repositório (ortus/deploy/esteira)
# No dia a dia, para pegar o que está na main:  sudo bash /opt/ortus-esteira/deploy/esteira/atualizar.sh
#
# O que entra em /opt/ortus-esteira/deploy roda como root. Por isso só entra pela mão de quem já manda na máquina, nunca por
# um push. Pode repetir: o que já existe fica como está.
set -euo pipefail
umask 022
COMMIT="${1:-}"
DEPLOY="$(cd "$(dirname "$0")/.." && pwd -P)"
S=ortus; source "$DEPLOY/comum.sh"
ETC=/etc/ortus-esteira
cd /; uma_por_vez

passo "usuários e pastas"
usuarios ortus-git ortus-build ortus-envios
install -d -o root -g root -m 0755 "$ESTEIRA" "$ESTEIRA/programas" "$VERSOES" "$ETC"
install -d -o ortus-build -g ortus-build -m 0755 "$ESTEIRA/build"

passo "programas"
NOVA="$ESTEIRA/programas/$(date +%Y%m%d%H%M%S)"
cp -r "$DEPLOY" "$NOVA"; rm -rf "$NOVA/esteira/node_modules"; echo "$COMMIT" > "$NOVA/INSTALADA"
chown -R root:root "$NOVA"; chmod -R u=rwX,go=rX "$NOVA"
install -d -o ortus-build -g ortus-build "$NOVA/esteira/node_modules"
construir "$NOVA/esteira" "$NOVA/esteira/node_modules" npm ci --ignore-scripts --omit=dev --no-audit --no-fund --loglevel=error | tail -1
chown -R root:root "$NOVA/esteira/node_modules"

passo "chave do GitHub"
# Só deste repositório, só para a tela poder levar uma branch à outra. Enquanto ninguém a cadastra lá, nada dela vale.
if [[ ! -f "$ETC/chave" ]]; then
  ssh-keygen -q -t ed25519 -N '' -C "esteira do Ortus ($(hostname))" -f "$ETC/chave"
  chown ortus-git:ortus-git "$ETC/chave"; chmod 0600 "$ETC/chave"
fi
# As chaves do próprio GitHub, pelo endereço oficial: sem isto, alguém no caminho poderia se passar por ele.
novas="$(curl -fsS --max-time 20 https://api.github.com/meta | node -e 'let t = ""; process.stdin.on("data", (d) => { t += d; }).on("end", () => { for (const k of JSON.parse(t).ssh_keys) console.log("github.com " + k); });')" || novas=""
[[ -z "$novas" ]] || echo "$novas" > "$ETC/conhecidos"
[[ -s "$ETC/conhecidos" ]] || morrer "não consegui as chaves do GitHub (api.github.com/meta). Rode de novo"
chmod 0644 "$ETC/conhecidos"

passo "login da tela no banco"
if [[ ! -f "$ETC/tela.env" ]]; then
  install -o root -g ortus-envios -m 0640 /dev/stdin "$ETC/tela.env" <<< "DATABASE_URL=postgresql://ortus_envios:$(openssl rand -hex 24)@127.0.0.1:5432/$BANCO"
fi
senha="$(sed -nE 's|^DATABASE_URL=[^:]+://[^:]+:([^@]+)@.*$|\1|p' "$ETC/tela.env")"
# Ela só pode chamar uma função, que diz se um e-mail é de dono da plataforma.
runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d "$BANCO" <<SQL
SET log_min_error_statement = panic;
SELECT 'CREATE ROLE ortus_envios' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ortus_envios') \gexec
ALTER ROLE ortus_envios LOGIN NOINHERIT CONNECTION LIMIT 5 PASSWORD '$senha';
GRANT CONNECT ON DATABASE $BANCO TO ortus_envios;
GRANT USAGE ON SCHEMA auth TO ortus_envios;
SELECT 'GRANT EXECUTE ON FUNCTION auth.dono_da_plataforma(text) TO ortus_envios' WHERE to_regprocedure('auth.dono_da_plataforma(text)') IS NOT NULL \gexec
SQL
[[ "$(runuser -u postgres -- psql -XAtqc "SELECT to_regprocedure('auth.dono_da_plataforma(text)') IS NOT NULL" "$BANCO")" == t ]] \
  || echo "a produção ainda não tem a função do login (migration 20261229_tela_de_envios): publique-a e rode de novo"

passo "ligar"
ln -sfn "$NOVA" "$ESTEIRA/deploy.novo" && mv -Tf "$ESTEIRA/deploy.novo" "$ESTEIRA/deploy"
[[ -d "$REPO" ]] || buscar_codigo
cp "$NOVA/esteira/modelos/ortus-esteira.service" /etc/systemd/system/
awk -v t="$(cat "$NOVA/modelos/trancas.txt")" '$0 == "@TRANCAS@" { print t; next } { print }' "$NOVA/esteira/modelos/ortus-envios.service" > /etc/systemd/system/ortus-envios.service
cmp -s "$NOVA/modelos/nginx-sem-dono.conf" /etc/nginx/sites-available/00-sem-dono || por_no_nginx 00-sem-dono < "$NOVA/modelos/nginx-sem-dono.conf"
systemctl daemon-reload
systemctl enable --quiet ortus-esteira ortus-envios
systemctl restart ortus-esteira ortus-envios
bash "$NOVA/esteira/endereco-da-tela.sh"
no_ar http://127.0.0.1:3540/ 20 || morrer "a tela não respondeu: journalctl -u ortus-envios -n 30"
ls -1d "$ESTEIRA"/programas/*/ | head -n -4 | xargs -r rm -rf

passo "pronto"
echo "A chave a cadastrar em ${REPOSITORIO%.git}/settings/keys/new, com \"Allow write access\" marcado:"
cat "$ETC/chave.pub"
