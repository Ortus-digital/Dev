# O que só os ambientes com dados de exemplo têm: os serviços de mentira (e-mail, pagamento e Google) e as contas de exemplo.
# Chamado por publicar.sh; não roda sozinho. Em produção não faz nada.

if [[ "$EXEMPLO" == 1 && ! -f "$ETC/mentira.env" ]]; then
  [[ "$BANCO" =~ _(develop|staging|ensaio)$ ]] || morrer "\"$BANCO\" não é banco de exemplo"
  # A senha das contas de exemplo aparece na tela de envios, para quem é dono. Quem já é root pode escolher outra em SENHA_DEMO.
  SENHA_DEMO="${SENHA_DEMO:-Ortus-$(openssl rand -hex 4)}"
  [[ "$SENHA_DEMO" =~ ^[^[:space:]\"\\]{8,72}$ ]] || morrer "a senha das contas de exemplo precisa de 8 letras ou mais, sem espaço nem aspas"
  install -o root -g "$S" -m 0640 /dev/stdin "$ETC/mentira.env" <<FIM
# Os serviços de mentira deste ambiente (_ambiente-teste/servidor.mjs).
DEMO_PUBLICA=1
PORTA=$PORTA_MENTIRA
BASE_PUBLICA=https://$DOMINIO
APP_URL=https://$DOMINIO
SENHA_DEMO=$SENHA_DEMO
S3_CHAVE_DEMO=nao-usada-$(openssl rand -hex 6)
S3_SEGREDO_DEMO=$(openssl rand -hex 32)
FIM
  # A API daqui fala com eles, e não com os de verdade. Os arquivos ficam no disco, como na produção.
  sed -i -E '/^(RESEND_API_KEY|RESEND_FROM_EMAIL|ALERTA_EMAILS|MERCADOPAGO_ACCESS_TOKEN|MERCADOPAGO_WEBHOOK_SECRET|MERCADOPAGO_ACEITAR_TESTE)=/d' "$ETC/api.env"
  cat >> "$ETC/api.env" <<FIM

# ---- Ambiente de exemplo: serviços de mentira ----
ORTUS_HOMOLOGACAO=1
ORTUS_TESTE_URL_RESEND=http://127.0.0.1:$PORTA_MENTIRA/resend
ORTUS_TESTE_URL_PAGAMENTO=http://127.0.0.1:$PORTA_MENTIRA/provedor
ORTUS_TESTE_URL_GOOGLE=http://127.0.0.1:$PORTA_MENTIRA/google
ORTUS_TESTE_URL_GOOGLE_PUBLICA=https://$DOMINIO/google
RESEND_API_KEY=re_demo_$(openssl rand -hex 12)
RESEND_FROM_EMAIL=Ortus <nao-responda@ortus.test>
ALERTA_EMAILS=alertas@ortus.test
MERCADOPAGO_ACCESS_TOKEN=TEST-token-local-0001
MERCADOPAGO_WEBHOOK_SECRET=segredo-do-webhook-local
MERCADOPAGO_ACEITAR_TESTE=1
FIM
  echo "criado: $ETC/mentira.env"
fi

# O login da equipe (esteira/login-da-equipe.sh), igual ao da tela de envios. Roda a cada publicação: se alguém mudar a senha dele
# por dentro do ambiente, volta a valer a de todos. Sem ele o ambiente funciona do mesmo jeito.
conta_da_equipe() {
  local equipe=/etc/ortus-esteira/equipe.env
  [[ "$EXEMPLO" == 1 && -f "$equipe" && -f "$NOVA/_ambiente-teste/vps/conta-da-equipe.mjs" ]] || return 0
  avulso "$NOVA/_ambiente-teste/vps" "$ETC/banco.env $equipe" /usr/bin/node conta-da-equipe.mjs
}

semear() {
  # Os arquivos eram do banco que acabou de sair.
  find "$DADOS/arquivos" -mindepth 2 -delete
  avulso "$NOVA/_ambiente-teste/vps" "$ETC/banco.env $ETC/mentira.env" /usr/bin/node semear-demo.mjs || return 1
  # As fotos e radiografias, desenhadas pelo dono da pasta de arquivos. Sem elas o ambiente funciona do mesmo jeito.
  QUEM="User=$S-api" avulso "$NOVA/_ambiente-teste/vps/fartura" "$ETC/api.env" -p "ReadWritePaths=$DADOS/arquivos" --setenv=HOME=/tmp --setenv=XDG_CACHE_HOME=/tmp /usr/bin/node imagens.mjs \
    || echo "as imagens de exemplo não foram desenhadas: as telas mostram sem foto"
}
