# Ortus: o que mudou em dezembro (guia de 24/12/2026)

Para quem toca o Ortus. O que as clínicas vão notar, como colocar no ar, o que só vocês podem fazer e o que foi decidido aqui e precisa do sim de vocês.

## 1. Antes de publicar, avisem as clínicas

1. **O dinheiro conta no dia em que entrou**, não no dia da consulta. A inadimplência passa a somar o que falta de orçamento e de parcela. Mês já fechado pode mostrar outro valor, uma vez só.
2. **Cada dentista precisa preencher Conselho e Número do registro em Meu perfil.** O campo não existia em tela nenhuma; até preencher, receita e atestado saem só com o nome.
3. **O aplicativo de Windows novo (0.2.0) tem de ir para todos os computadores.** No mesmo dia, nos de quem usa o Financeiro e nos de quem manda WhatsApp; nos outros, na mesma semana.

## 2. O que muda para quem usa

| Onde | O que muda |
|---|---|
| Início | Concluir pergunta o que houve com o valor: recebido, em aberto ou já no orçamento. Cada um vê o que o acesso dele permite |
| Agenda | Recepção e gestão veem e marcam para todos; quem atende vê a própria. Horário ocupado avisa e deixa encaixar. Paciente de outra unidade da rede pode ser marcado onde vai ser atendido. Depois de abrir a mensagem do lembrete, o Ortus pergunta se ela foi mandada |
| Ficha | Alergias no alto da ficha e na receita, inclusive as que o paciente respondeu pelo link. A ficha salva sozinha e aceita duas pessoas ao mesmo tempo. Evolução, anamnese e documento não se apagam: cancelam-se, com motivo, e o histórico fica. A Vista 3D só mostra |
| Dinheiro | Receber em várias formas e em partes, parcelar, desfazer com motivo. Orçamento aprovado cobra uma vez só, e desfazer a aprovação cancela o que não foi pago. Financeiro, Relatórios, Metas e Início mostram o mesmo número. Todo campo de valor aceita `1.250,50` |
| Comissões | O banco lança uma vez por recebimento, em centavos, e desconta quando o recebimento é desfeito |
| Pacientes | Busca sem acento, por telefone ou CPF; lista sem limite de mil. Cadastro repetido é avisado também quando está em outra unidade da rede. Transferir de unidade leva as contas em aberto junto |
| Equipe | Módulos por unidade, cargo editável, botão para retirar o acesso (vale na hora). Quem vem de outra rede é sempre convidado |
| Configurações | Exportações abrem certo no Excel. A logo da clínica sai nos impressos. Saíram os campos que não faziam nada; o que estava preenchido continua guardado |
| Lembretes | E-mail, SMS e WhatsApp não saem em dobro; consulta remarcada recebe outro aviso; o que falhou é refeito |
| Google Agenda | Acesso retirado avisa e para de tentar; ao ligar de novo, o que faltou vai e o que foi cancelado sai |
| Aplicativo de Windows | Trabalha sem internet sem perder o que dois computadores mudaram, e pergunta quando há dúvida. Anexa arquivo sem internet. Avisa quando há versão nova |
| Painel do dono | Clínica nova já nasce com a cobrança decidida; mover unidade; conferir pagamento; conversa com o suporte; aba Operação que diz, em palavras, o que falta configurar |
| Todas as janelas | O Voltar do celular fecha a janela, e não a tela; com algo escrito, pergunta antes |
| Ajuda | Reescrita com tudo isso |

## 3. Colocar no ar

Numa noite só, fora do horário de atendimento. Passo a passo em `docs/SEGURANCA.md`, 7.1; como voltar atrás, em 7.2; o que fazer semanas depois, em 7.3.

1. Cópia do banco.
2. `npm run db:conferir`: só lê, e diz em frases o que resolver antes.
3. `npm run db:pendentes -- --aplicar`: aplica as cinco atualizações (`20261223` a `20261227`).
4. Publicar o site.
5. `npm run test:rls`, `npm run test:banco -- --copia` (de 5 a 10 minutos cada) e uma volta com uma conta de cada cargo.
6. Aplicativo 0.2.0 (`desktop/README.md`, "Lançar uma versão").

Se algo der errado, **volte o site, não o banco**.

## 4. O que só vocês podem fazer

**No servidor (Vercel ou VM), e publicar de novo depois:** `NEXT_PUBLIC_APP_URL`, `RESEND_API_KEY` e `RESEND_FROM_EMAIL` (domínio verificado), `ORTUS_CHAVE_CIFRA`, `CRON_SECRET`, as três do R2, `ALERTA_EMAILS` e os números de suporte. A aba **Operação** do painel lista o que faltar.

**No Supabase:** fechar o cadastro público de contas; conferir os buckets privados e a cópia automática do banco.

**No Mercado Pago:** credencial de produção e a assinatura do webhook. Depois, decidir quais clínicas de hoje passam a ser cobradas e por quanto: a tela mostra o mês e a data da primeira fatura antes de ligar.

**No Google:** publicar o aplicativo do Google Agenda. Em modo de teste, a conexão de cada profissional cai a cada sete dias.

**No GitHub:** mover a pasta `ortus/.github` para a raiz do repositório (`git mv ortus/.github .github`, com uma credencial que tenha a permissão `workflow`, ou renomeando os dois arquivos pelo site). Só na raiz ela funciona, e é ela que roda as provas a cada envio e gera o instalador. Depois, as variáveis do instalador (`desktop/README.md`) e, se quiserem que o Windows pare de avisar, um certificado de assinatura.

**Com gente:** um dentista para dizer qual lado é o certo no odontograma e no mapa da face; um teste do WhatsApp com número de teste e dois computadores; aprovar os Termos (versão 12) e a Privacidade (versão 11) e avisar os clientes 15 dias antes; conferir o prazo legal de guarda antes de excluir paciente; um monitor externo em `/api/saude`.

## 5. Regras decididas aqui: confirmem

| Regra | Como ficou |
|---|---|
| Quem vê a agenda de todos | Quem não atende (recepção, comercial, gestão, financeiro, auxiliar) e quem administra. O cargo decide |
| "Todas as clínicas" | Mostra só as telas que a pessoa pode abrir em todas |
| Quem cancela evolução, anamnese e documento de outra pessoa | Quem tem a Ficha do paciente, com motivo e nome gravados |
| Endereço completo | Continua obrigatório para salvar Dados |
| Cobrança do orçamento e da consulta | A consulta de um procedimento já aprovado em orçamento fica em R$ 0,00 |
| Comissão "Orçamento aprovado" | As regras antigas desse tipo ficam desligadas até alguém ligar de novo |
| Conta que muda de unidade com o paciente | É recebida na unidade nova e segue a regra de comissão de lá |
| Orçamentos feitos na unidade antiga | Continuam lá. Quem entra nas duas unidades vê cada um na ficha, com o nome da antiga. Quem só entra na nova não vê, e a consulta do que já foi aprovado sai em R$ 0,00 do mesmo jeito, com o aviso para cobrar se o procedimento já foi feito lá |
| Conta sem vencimento | Conta como vencida no dia seguinte ao que nasceu |
| Preço de convênio | O lápis muda só o plano aberto; "Adicionar a todos os planos" vem desligada ao editar |
| Consultas futuras de 60 minutos | Passam a ter a duração padrão do profissional |
| Sair | Encerra só aquele aparelho |
| Cadastros de funcionário | Até 20 por hora por administrador |

Também esperam decisão: o cartão em branco no meio do Início (existe desde outubro); a pasta `public/carnilove` (44 MB, sem uso); a janela do YouTube Music do aplicativo, que se apresenta ao Google como um navegador comum.

## 6. Como conferir

- Com a pasta `.github` na raiz (seção 4), o GitHub roda a cada envio ao `main`: tipos, lint, regras, banco em Postgres 15 e 17, aplicativo, build e telas (`.github/workflows/testes.yml`).
- No computador: `_ambiente-teste/README.md`. Tudo com serviços de mentira, sem tocar no banco real.
- Dentro do sistema: a Ajuda diz o que cada tela faz. Quem mudar uma tela muda o texto na mesma entrega.
