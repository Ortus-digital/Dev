# O que só a demonstração tem. Chamado por ortus/deploy/publicar.sh (não roda sozinho), depois de compilar e antes de trocar:
# os serviços de mentira (e-mail, arquivos, pagamento, Google) e o banco refeito com as contas de exemplo.
# Cada publicação volta a demonstração ao começo.

# O banco abaixo é apagado e refeito.
[[ "$BANCO" == *_demo ]] || morrer "isto só refaz o banco da demonstração, e não o \"$BANCO\""

mentira=$ETC/mentira.env
if [[ ! -f "$mentira" ]]; then
  # Digitada aqui, ou no ambiente de quem já é root. Nunca em `sudo SENHA_DEMO=…` nem com `--preserve-env`: o sudo anota os
  # dois no registro da máquina.
  if [[ -z "${SENHA_DEMO:-}" && -t 0 ]]; then read -rsp "Senha das contas de exemplo: " SENHA_DEMO; echo; fi
  [[ "${SENHA_DEMO:-}" =~ ^[^[:space:]\"\\]{8,72}$ ]] || morrer "na primeira vez, diga a senha das contas de exemplo (8 letras ou mais, sem espaço nem aspas)"
  s3_chave="demo$(openssl rand -hex 6)"; s3_segredo="$(openssl rand -hex 32)"
  install -o root -g "$S" -m 0640 /dev/stdin "$mentira" <<FIM
# Os serviços de mentira da demonstração (_ambiente-teste/servidor.mjs).
DEMO_PUBLICA=1
PORTA=$PORTA_MENTIRA
BASE_PUBLICA=https://$DOMINIO_MENTIRA
APP_URL=https://$DOMINIO
IPS_INTERNOS=127.,10.,144.22.246.90
LIMITE_OBJETOS_MB=200
SENHA_DEMO=$SENHA_DEMO
S3_CHAVE_DEMO=$s3_chave
S3_SEGREDO_DEMO=$s3_segredo
FIM
  # A API da demonstração fala com eles, e não com os de verdade.
  sed -i -E '/^(RESEND_API_KEY|RESEND_FROM_EMAIL|ALERTA_EMAILS|R2_ACCOUNT_ID|R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|MERCADOPAGO_ACCESS_TOKEN|MERCADOPAGO_WEBHOOK_SECRET|MERCADOPAGO_ACEITAR_TESTE)=/d' "$ETC/api.env"
  cat >> "$ETC/api.env" <<FIM

# ---- Demonstração: serviços de mentira ----
ORTUS_HOMOLOGACAO=1
ORTUS_TESTE_URL_RESEND=http://127.0.0.1:$PORTA_MENTIRA/resend
ORTUS_TESTE_URL_R2=https://$DOMINIO_MENTIRA/s3
ORTUS_TESTE_URL_PAGAMENTO=http://127.0.0.1:$PORTA_MENTIRA/provedor
ORTUS_TESTE_URL_GOOGLE=http://127.0.0.1:$PORTA_MENTIRA/google
ORTUS_TESTE_URL_GOOGLE_PUBLICA=https://$DOMINIO_MENTIRA/google
RESEND_API_KEY=re_demo_$(openssl rand -hex 12)
RESEND_FROM_EMAIL=Ortus <nao-responda@ortus.test>
ALERTA_EMAILS=alertas@ortus.test
R2_ACCOUNT_ID=demo
R2_ACCESS_KEY_ID=$s3_chave
R2_SECRET_ACCESS_KEY=$s3_segredo
MERCADOPAGO_ACCESS_TOKEN=TEST-token-local-0001
MERCADOPAGO_WEBHOOK_SECRET=segredo-do-webhook-local
MERCADOPAGO_ACEITAR_TESTE=1
FIM
  echo "criado: $mentira"
fi

systemctl stop "$S-api" 2>/dev/null || true
sudo -u postgres dropdb --if-exists --force "$BANCO"
banco
avulso "$NOVA/_ambiente-teste/vps" "$ETC/banco.env $mentira" /usr/bin/node semear-demo.mjs || morrer "as contas de exemplo não entraram"

# Os serviços de mentira já são os da versão nova; os arquivos de exemplo e os e-mails moram na memória deles.
preencher "$NOVA/_ambiente-teste/vps/mentira.service" | sed "s|/opt/$S/atual/|$NOVA/|" > "/etc/systemd/system/$S-mentira.service"
systemctl daemon-reload
systemctl enable --quiet "$S-mentira"; systemctl restart "$S-mentira"
no_ar "http://127.0.0.1:$PORTA_MENTIRA/caixa" 20 || morrer "os serviços de mentira não subiram: journalctl -u $S-mentira"
