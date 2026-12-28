#!/usr/bin/env bash
# O login da equipe: um e-mail e uma senha que servem na tela de envios, no develop e no staging. Na produção não existe.
#   sudo bash /opt/ortus-esteira/deploy/esteira/login-da-equipe.sh
# Cria o login, ou troca a senha dele. A senha nova aparece uma vez, no fim: aqui só fica o resumo. Quem estava dentro sai.
set -euo pipefail
umask 077
DEPLOY="$(cd "$(dirname "$0")/.." && pwd -P)"
S=ortus; source "$DEPLOY/comum.sh"
cd /; uma_por_vez
ENV_EQUIPE=/etc/ortus-esteira/equipe.env
EMAIL="$(variavel "$ENV_EQUIPE" EQUIPE_EMAIL)"; EMAIL="${EMAIL:-equipe@ortus.digital}"

# Sem as letras que se confundem (0 e o, 1 e l). A senha entra pela entrada do programa: a linha de comando qualquer usuário vê.
SENHA="$(node -e 'const { randomInt } = require("crypto"); const l = "abcdefghijkmnpqrstuvwxyz23456789"; const g = () => Array.from({ length: 4 }, () => l[randomInt(l.length)]).join(""); let s; do { s = `Ortus-${g()}-${g()}-${g()}`; } while (!/-.*\d/.test(s)); process.stdout.write(s);')"
RESUMO="$(cd "$DEPLOY/esteira" && printf %s "$SENHA" | node --input-type=module -e 'import b from "bcryptjs"; let t = ""; for await (const p of process.stdin) t += p; process.stdout.write(b.hashSync(t, 11));')"
[[ "$RESUMO" =~ ^\$2[aby]\$ ]] || morrer "não consegui guardar a senha"
install -o root -g ortus-envios -m 0640 /dev/stdin "$ENV_EQUIPE" <<FIM
# O login da equipe (tela de envios, develop e staging). Só o resumo da senha. Para trocar: deploy/esteira/login-da-equipe.sh
EQUIPE_EMAIL=$EMAIL
EQUIPE_RESUMO='$RESUMO'
FIM
systemctl restart ortus-envios
no_ar http://127.0.0.1:840/ 20 || morrer "a tela de envios não voltou: journalctl -u ortus-envios -n 30"
echo "tela de envios: pronto"

for c in "$DEPLOY"/sistemas/*.conf; do
  [[ "$(variavel "$c" EXEMPLO)" == 1 ]] || continue
  s="$(basename "$c" .conf)"
  ( S="$s"; source "$DEPLOY/comum.sh"; source "$DEPLOY/exemplo.sh"
    [[ -d "$RAIZ/atual/ortus" ]] || { echo "$S: ainda não publicado"; exit 0; }
    so_neste; NOVA="$(readlink -f "$RAIZ/atual")"; conta_da_equipe ) || echo "$s: não consegui agora. Entra na próxima publicação dele"
done
printf '\nE-mail: %s\nSenha:  %s\n' "$EMAIL" "$SENHA"
