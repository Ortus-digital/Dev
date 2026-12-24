# Ortus — inventário de adequação à LGPD (Lei 13.709/2018)

**Isto é um levantamento técnico, não um parecer jurídico.** Ele mostra o que o
código do Ortus faz hoje com dado pessoal e o que precisaria mudar. As bases
legais, os prazos e a leitura dos artigos são hipóteses de trabalho: precisam
de revisão de advogado e do encarregado antes de virar texto público, contrato
ou decisão. Nenhum código foi alterado para produzir este documento.

**Retrato.** Código lido em 18/11/2026, entre 01:30 e 02:10, na árvore de
trabalho — não no último commit: havia cerca de 145 arquivos alterados e
ainda não commitados, e outra frente de trabalho seguia mexendo no código
durante a leitura (e-mail, lembretes, rotinas agendadas, cobrança). Onde isso
importa, o item diz **em construção**. As linhas citadas valem para esse
momento, e parte do que aparece aqui como existente ainda não estava
commitada — por exemplo a limpeza do logout (`lib/sessao.ts`), o registro de
falhas (`lib/registro.ts`) e a migration `20261121_seguranca_reforco.sql`.
Nada foi executado nem verificado no banco de produção.
Migration no repositório não prova que foi aplicada, e as tabelas-base
(`pacientes`, `agendamentos`, `profissionais`, `clinicas`…) foram criadas pelo
painel do Supabase, fora das migrations — as colunas citadas vêm do espelho em
`desktop/lib/esquema.cjs`. Em 23/12/2026 foram relidos os itens 2.1, 4.3, 5.4,
6.6, 7.2, 9.1, 9.2, 11, 11.1, 12, 13.3, 13.8, 15.1 a 15.4, 16.5, 16.6 e 18.6
(veja a atualização desse dia, no fim); as linhas citadas nos outros continuam
sendo as de 18/11. Em 24/12/2026 foram revistos os pontos de segurança (última
atualização, no fim).

**Como ler.** Cada ponto traz **Lei** (o que se pede, em uma frase), **Hoje**
(o estado — existe, parcial ou ausente — com a evidência em `arquivo:linha` ou
`tabela.coluna`) e **Mudar** (o que precisaria ser feito). O esforço é
estimativa de desenvolvimento: pequeno = até uns dois dias ou só texto;
médio = de alguns dias a duas semanas; grande = mais que isso, ou depende de
decisão ou contrato de fora. Uma referência como `:120` depois de um arquivo
já citado é outra linha do mesmo arquivo. Onde a lei é citada com "conferir",
é porque o número ou o prazo não foi confirmado neste levantamento.

Este documento é público. Ponto de segurança ainda aberto traz só a regra e o que
falta decidir ou fazer, em **Falta**, sem o arquivo nem o detalhe.

---

## Resumo

| Estado | Pontos |
|---|---|
| Existe | 14 |
| Parcial | 46 |
| Ausente | 21 |
| Não dá para ver no código | 1 |

São 82 pontos em 18 temas. O que existe é a base de segurança: isolamento
entre clínicas no banco, módulo conferido a cada gravação, arquivos clínicos
privados, APIs autenticadas, cópia de segurança diária com prazo. O que está
pela metade ou falta é o que a LGPD pede além disso: provar consentimento,
atender o titular, apagar de verdade, registrar quem acessou e dizer nos textos
públicos só o que o sistema faz.

**Os cinco mais urgentes**

1. **Os textos públicos ainda prometem o que o sistema não faz** (5.3, 5.4,
   3.2, 11.1). Cópia de segurança, prazo de bloqueio e fornecedores foram
   corrigidos em 23/12/2026 (falta o dono aprovar e avisar os clientes).
   Continuam no texto: exclusão automática em 90 dias, exportação completa do
   prontuário, logs com IP, autenticação em dois fatores e relatório de
   impacto — nada disso está no código. Dizem que os servidores ficam nos EUA,
   e os docs do repositório apontam para São Paulo. É barato de corrigir e é o
   que um cliente ou a ANPD leem primeiro.
2. **Não existe caminho para apagar** (6.3, 6.5, 6.6, 7.2, 7.3). Nenhuma tela
   apaga paciente nem a conta do profissional, e não há como a clínica levar
   tudo e encerrar a conta.
3. **O que foi apagado continua nas cópias por até 30 dias** (15.3). O prazo
   agora existe e está nos textos, mas não há lista de eliminações: quem traz
   dados de volta precisa conferir os nomes para não ressuscitar quem pediu
   para sair.
4. **O computador da clínica guarda uma cópia dos dados** (13.1 a 13.6). Falta
   cifrar essa cópia, apagá-la quando a clínica pedir e aplicar nela a mesma
   regra de módulo do site. Até lá, vale combinar com a clínica: senha no Windows
   e disco cifrado.
5. **Quem lê o prontuário e como isso fica registrado** (2.1, 2.2, 9.1). Falta
   levar a ficha clínica para a regra de módulo dos outros registros, limitar o
   acesso do suporte ao que a clínica pedir e registrar no banco quem leu.

Logo atrás: nenhum procedimento de incidente (10.1); nenhum registro de
consentimento nem opção de não receber mensagem (4.2, 4.3); anamnese pública
sem identificar a clínica (4.5); consentimento do responsável por menor
(14.2).

---

## 1. Bases legais e finalidade de cada dado

### 1.1 Mapa de dados, finalidades e bases legais — **parcial** · esforço médio

- **Lei:** todo tratamento precisa de finalidade específica e de uma base
  legal (art. 7º; dado sensível, só nas hipóteses do art. 11), e o titular tem
  direito de saber quais são (art. 9º).
- **Hoje:** a Política lista categorias de dado e cinco bases de forma
  genérica (`app/privacidade/page.tsx:28-42`), sem dizer qual base vale para
  qual dado. Nada no repositório liga campo → finalidade → base. As tabelas
  abaixo são a primeira versão desse mapa, montadas a partir do código. Vale
  lembrar: para dado de saúde não servem "execução de contrato" nem "legítimo
  interesse" (não estão no art. 11).
- **Mudar:** validar as tabelas com advogado; publicar a versão resumida na
  Política; guardar a versão completa como registro de operações (9.4).

**Paciente** — controladora: a clínica; Ortus: operador.

| Dado | Onde fica | Finalidade | Base legal provável |
|---|---|---|---|
| Nome, CPF, nascimento, sexo | `pacientes.nome`, `.cpf`, `.data_nascimento`, `.sexo` | identificar o paciente; prontuário; receita, atestado, contrato | art. 7º, V (atendimento contratado) e II (dever de manter prontuário); dentro do prontuário, art. 11, II, "a" e "f" |
| Telefone, e-mail | `pacientes.telefone`, `.email` | contato; confirmação e lembrete de consulta | art. 7º, V; mensagem que não é do atendimento (aniversário, "volte"): consentimento (art. 7º, I) ou legítimo interesse com saída fácil (art. 7º, IX) — decidir com advogado |
| Endereço | `pacientes.cep`, `.rua`, `.numero`, `.complemento`, `.bairro`, `.cidade`, `.uf`, `.endereco` | cadastro e documentos | art. 7º, V ou II — rever a necessidade (hoje é obrigatório, 1.2) |
| Convênio | `pacientes.plano_id` → `planos` | preço e faturamento | art. 7º, V |
| Responsável pelo menor | `pacientes.responsavel_nome`, `.responsavel_parentesco`, `.responsavel_telefone` | representar o menor | art. 14; art. 7º, V |
| Foto de perfil | `pacientes.foto_url` + arquivo `pacientes/<id>/avatar.jpg` | reconhecer o paciente na tela | não é necessária ao atendimento: consentimento ou legítimo interesse — decidir (privada desde 18/11/2026, 2.4) |
| Anamnese | `paciente_anamneses.respostas`, `.perguntas_snapshot` | histórico de saúde para o atendimento | art. 11, II, "f" (tutela da saúde) e "a" (obrigação de prontuário) |
| Odontograma e texto livre | `pacientes.ficha_medica` (JSON: `odontograma`, `texto_livre`) | registro clínico | idem |
| HOF: marcações, produtos, doses | `pacientes.ficha_medica` (`marcacoes_hof`) | registro clínico da harmonização | idem |
| HOF: fotos do rosto | `pacientes.ficha_medica` (`hof_fotos`) + arquivos `pacientes/<id>/hof/*.jpg` | documentação clínica (antes e depois) | art. 11, II, "f" para documentar; divulgação ou uso científico: consentimento específico (art. 11, I) |
| Tratamentos | `paciente_tratamentos` | plano e histórico | art. 11, II, "f" e "a" |
| Evoluções | `paciente_evolucoes.texto`, `.profissional_nome` | evolução clínica | idem |
| Documentos e exames | `paciente_documentos` (+ `meta`) e arquivos `pacientes/<id>/documentos/*` | prontuário e documentos emitidos | idem; contrato: art. 7º, V |
| Agenda | `agendamentos` (procedimento, observações, status, valores) | marcar e registrar atendimento | art. 7º, V; o conteúdo clínico, art. 11, II, "f" |
| Débitos e recebimentos | `paciente_debitos`, `agendamentos.valor*`, `.data_pagamento`, `despesas.paciente_id`, `comissoes_lancamentos.paciente_id` | cobrança e financeiro da clínica | art. 7º, V; II (fiscal); VI, se houver cobrança em juízo |
| Pedido de prótese | `kanban_cartoes` (`paciente_nome`, descrição, cor do dente) | laboratório | art. 7º, V; art. 11, II, "f" |
| Tarefas ligadas ao paciente | `tarefas.paciente_id`, `.descricao` | rotina da clínica | art. 7º, V ou IX |
| Mensagens enviadas | `whatsapp_agendadas`, `whatsapp_envios` (nome, telefone, texto), `lembretes_agenda` | lembrete, confirmação, pós-consulta, aniversário, retorno | lembrete e confirmação: art. 7º, V; o resto, ver telefone |
| Conversas de WhatsApp | `whatsapp_mensagens` (texto, nome e telefone do contato) — só com o aplicativo desktop | histórico do atendimento por mensagem | depende do conteúdo; o paciente pode escrever dado de saúde; precisa de aviso — decidir com advogado (18.3) |
| Link de anamnese | `anamnese_links` (hash do token, validade, uso) | coletar a anamnese direto do paciente | acessório da anamnese |

**Profissional (usuário)** — a clínica é controladora dos dados do seu
funcionário; para conta de acesso, suporte e registros de uso, o Ortus é
controlador.

| Dado | Onde fica | Finalidade | Base legal provável |
|---|---|---|---|
| E-mail de login e senha | Supabase Auth (`auth.users`: e-mail, hash da senha, `user_metadata` com nome e cargo) | autenticar | art. 7º, V |
| Nome, cargo, nível, foto | `profissionais.nome`, `.cargo`, `.nivel_acesso`, `.is_super_admin`, `.foto_url` (arquivo `avatares/<user_id>/avatar.jpg`) | identificar na equipe; permissões; assinar evoluções | art. 7º, V |
| Conselho e CRO | `profissionais.cro`, `.conselho`, `.numero_conselho`, `.uf_conselho`, `.especialidade`, `.bio` | identificação profissional em documentos | art. 7º, V; II se o conselho exigir — conferir |
| CPF, telefone, e-mail de contato, sexo, endereço | `profissionais.cpf`, `.telefone`, `.email`, `.usuario_email`, `.sexo`, `.endereco`, `.cep`, `.cidade`, `.estado`, `.uf` | nenhuma tela atual grava nem lê | sem finalidade clara: candidato a eliminar (art. 6º, III) |
| Vínculos e permissões | `profissionais_clinicas` (+ `convidado`), `permissoes_modulos` | controle de acesso | art. 7º, V |
| Horários | `profissionais_horarios`, `profissionais.cor_agenda` | montar a agenda | art. 7º, V |
| Comissões | `comissoes_regras`, `comissoes_lancamentos` | remuneração | art. 7º, V |
| Convites | `convites_equipe` (e-mail, nome, cargo, mensagem) | entrar em outra clínica | art. 7º, V ou IX |
| Notificações | `notificacoes` | avisos do sistema | art. 7º, V |
| Registros de uso | `audit_log`, `sync_exclusoes.usuario_id`, `armazenamento_envios.usuario_id`, logs do Supabase Auth | segurança e prestação de contas | art. 7º, II e IX; o Marco Civil da Internet pede guarda de registros de acesso — conferir |
| Sessão no aparelho | navegador (item 12); desktop (`sessao.json`, item 13) | manter o login | art. 7º, V |

**Clínica (pessoa jurídica) e seu responsável** — controlador: Ortus.

| Dado | Onde fica | Finalidade | Base legal provável |
|---|---|---|---|
| Nome, CNPJ, endereço, telefone, e-mail, logo | `clinicas` (`nome`, `cnpj`, `cep`…`uf`, `telefone`, `email`, `logo_url`) | cadastro do cliente; cabeçalho de documentos | dado de empresa não é dado pessoal; e-mail e telefone podem ser de pessoa física: art. 7º, V |
| Responsável | `clinicas.responsavel_nome` | responsável técnico ou legal | art. 7º, V ou II |
| Contato e dados comerciais da rede | `redes.cnpj`, `.contato_nome`, `.contato_email`, `.contato_telefone`, `.plano`, `.valor_mensal_centavos`, `.observacao` | relação comercial e cobrança | art. 7º, V; II (fiscal) |
| Faturas | `faturas` | cobrança da assinatura | art. 7º, V e II; X se houver negativação — conferir |
| Pagamento | provedor de pagamento (ainda não está no código) | receber | art. 7º, V |
| Configurações | `configuracoes_clinica` (modelos de documento e de mensagem, taxas, automações) | operar o sistema | não é dado pessoal, salvo o que a clínica escrever nos modelos |
| Uso de armazenamento | `armazenamento_objetos`, `armazenamento_envios` | cota e limite de envio | art. 7º, V ou IX |

### 1.2 Minimização: campos obrigatórios e colunas sem uso — **parcial** · esforço pequeno

- **Lei:** tratar só o necessário para a finalidade (art. 6º, III).
- **Hoje:** o cadastro exige sexo e endereço completo de todo paciente
  (`lib/pacienteValidation.ts:33-43`), enquanto a Política diz que campos
  opcionais são identificados (`app/privacidade/page.tsx:66`). `profissionais`
  tem CPF, sexo e endereço (que não descem mais para os computadores) que nenhuma
  tela atual grava nem usa — o cadastro antigo saiu como código morto
  (`docs/RELATORIO-LANCAMENTO.md:55`). Documentos antigos podem estar dentro
  do banco como `dataUrl`
  (`supabase/migrations/20260730_ficha_relacional.sql:135-139`). Tabelas
  legadas (`anamneses`, `anexos`, `prontuarios`, `audit_logs`) seguem no banco
  sem uso (`docs/RELATORIO-LANCAMENTO.md:94-97`).
- **Mudar:** decidir o que é obrigatório de fato; contar linhas e apagar
  colunas e tabelas sem uso; migrar `dataUrl` para arquivo.

---

## 2. Dados sensíveis de saúde

**Onde ficam.** No banco: as tabelas clínicas do item 1. Em arquivo: Cloudflare
R2 (`ortus-privado` e `ortus-publico`, `lib/r2.ts:16-22`) ou, sem R2, Supabase
Storage (`arquivos_ortus`, `avatars`). Em cópia: no navegador (12.3), no
computador da clínica (item 13), nos backups (item 15), nos arquivos
exportados (6.1, 18.6) e no papel impresso. O isolamento entre clínicas está
no 16.1.

### 2.1 Quem lê dentro da clínica (permissão por módulo) — **parcial** · esforço médio

- **Lei:** acesso só de quem precisa (art. 6º, III) como medida de segurança
  (art. 46).
- **Hoje:** a permissão por módulo vale no banco
  (`supabase/migrations/20261223_acesso.sql`): administrador passa sempre, os
  outros precisam do módulo marcado em Equipe na clínica do dado, e conta
  desligada não lê nem grava nada. Evolução, anamnese, documento e histórico do
  prontuário são de quem tem a Ficha do paciente. Documento e foto de HOF seguem a
  mesma regra no armazenamento e na rota de arquivos. A foto de perfil do paciente
  abre para toda a equipe da clínica.
- **Falta:** a ficha clínica em registro próprio, separado do cadastro, com a mesma
  regra (`docs/SEGURANCA.md`, 7.3); decidir com cada clínica quais papéis leem
  anamnese, evolução e documento; rodar `scripts/testar-rls.mjs` a cada mudança de
  regra.

### 2.2 Acesso do suporte do Ortus (super-admin) — **parcial** · esforço médio

- **Lei:** o operador trata o dado conforme a instrução do controlador
  (art. 39) e com acesso mínimo (art. 46).
- **Hoje:** só os donos da plataforma têm acesso a todas as clínicas, para dar
  suporte, e a suíte confere quem são. O que eles mudam pelo painel SaaS é
  auditado (9.2). A conversa da equipe da clínica eles não leem.
- **Falta:** separar "administrar a plataforma" de "ler prontuário": acesso de
  suporte por clínica, com pedido ou aceite do administrador da clínica, prazo e
  registro no banco; prever isso no contrato de operador (3.2).

### 2.3 Documentos e fotos de HOF — **existe** · esforço pequeno (ajuste)

- **Lei:** art. 46.
- **Hoje:** ficam em bucket privado e só saem pelo Ortus depois de conferir
  login e vínculo com a clínica do paciente
  (`lib/armazenamentoServidor.ts:28-42`, `74-80`, `390-396`;
  `app/api/armazenamento/arquivo/route.ts:13-27`). Documento e foto de HOF
  estão fora da lista de caminhos públicos (`lib/caminhosArquivo.ts:28-35`).
  O envio confere tipo, tamanho e os primeiros bytes
  (`lib/assinaturaArquivo.ts`) e a resposta sai com `no-store`.
- **Mudar:** usar um id no lugar do nome original do arquivo no endereço. O limite
  por módulo é o do 2.1; no desktop vale o item 13.

### 2.4 Foto de perfil do paciente aberta por URL — **feito em 18/11/2026** · falta só operação

- **Lei:** art. 46; a foto do rosto identifica a pessoa.
- **Hoje:** a foto do paciente fica no bucket privado e só abre por
  `/api/armazenamento/arquivo` (login + vínculo com a clínica), com
  `Cache-Control: no-store`; a ficha mostra como objectURL
  (`hooks/useFotoPaciente.ts`). A rota pública responde 404 para foto de
  paciente. A foto do profissional continua pública (decisão do pedido). A
  foto é recomprimida sem EXIF (`lib/prepararFotoPaciente.ts`).
- **Falta:** em produção, rodar `node scripts/mover-fotos-pacientes.mjs` e
  depois `--aplicar` para tirar as fotos antigas do bucket público.

---

## 3. Papéis: controlador e operador

### 3.1 Papéis declarados — **parcial** · esforço pequeno (texto)

- **Lei:** saber quem é controlador e quem é operador define quem responde
  pelo quê (art. 5º, VI e VII; art. 39).
- **Hoje:** a Política diz que a clínica é controladora e o Ortus, operador
  (`app/privacidade/page.tsx:18-24`). Não diz que, para conta de usuário,
  cobrança, suporte e registros de uso, o Ortus (Recode Systems) é
  controlador; não trata o profissional (a clínica também é controladora dos
  dados do funcionário); não trata duas clínicas acessando o mesmo prontuário
  (17.1).
- **Mudar:** reescrever a seção de papéis com as três situações e refletir no
  contrato.

### 3.2 Contrato de operador com a clínica (DPA) — **parcial** · esforço médio (jurídico)

- **Lei:** o operador trata segundo as instruções do controlador (art. 39);
  é o contrato que registra essas instruções.
- **Hoje:** existe como cláusula 11 dos Termos (`app/termos/page.tsx:82-90`),
  aceita "ao utilizar". A lista de suboperadores está incompleta (11.1); não
  descreve instruções, prazo operacional de aviso de incidente, auditoria,
  acesso de suporte (2.2), o desktop, nem devolução e eliminação com passos
  reais — o código não elimina (7.3). O aceite não fica registrado (4.1).
- **Mudar:** DPA como documento próprio, com versão e aceite registrado do
  administrador da clínica; lista de suboperadores com aviso de mudança;
  alinhar cada promessa com o que o sistema faz.

### 3.3 Uso próprio de dado de paciente pelo Ortus — **existe** · sem esforço

- **Lei:** o operador não usa o dado para finalidade própria (art. 39).
- **Hoje:** não há analytics, pixel, telemetria nem envio de dado de paciente
  a terceiro fora dos serviços do item 11 (busca por `gtag`, `analytics`,
  `sentry`, `posthog` e similares só encontra o texto do banner de cookies).
  O registro de erros do servidor troca e-mail, CPF, telefone e ids por
  marcadores (`lib/registro.ts:18-39`); a telemetria do Next é desligada no
  desktop (`desktop/lib/nextServer.cjs:69`).
- **Mudar:** manter e dizer isso no DPA.

---

## 4. Consentimento e registro

### 4.1 Aceite dos Termos e da Política pelo usuário — **parcial** · esforço pequeno

- **Lei:** quem alega aceite ou consentimento precisa conseguir provar
  (art. 8º, §2º).
- **Hoje:** `/primeiro-acesso` exige marcar "Eu li e concordo"
  (`app/primeiro-acesso/page.tsx:60`, `160-172`), mas nada é gravado: só
  `precisa_trocar_senha = false` (`:70-72`). Sem data, versão ou autor.
  Quem já existia em 14/05 nunca passou pela tela
  (`supabase/migrations/20260514_equipe_onboarding.sql:13`). `/login`,
  `/cadastro` e `/checkout` não mostram os textos.
- **Mudar:** tabela de aceites (usuário, documento, versão, data); pedir de
  novo quando a versão mudar; link no login.

### 4.2 Registro de consentimento do paciente — **ausente** · esforço médio

- **Lei:** quando a base é consentimento, ele tem de ser específico e
  destacado para dado sensível (art. 11, I), demonstrável (art. 8º, §2º) e
  revogável (art. 8º, §5º).
- **Hoje:** não existe tabela nem coluna de consentimento. Os estados
  `modalConsentimento` e `consentimentoAceito` da ficha nunca são usados
  (`app/pacientes/[id]/page.tsx:1658-1659`). O que existe é papel: o modelo
  "Termo de Consentimento Livre e Esclarecido"
  (`app/configuracoes/page.tsx:92`) e o termo de HOF impresso (4.4).
- **Mudar:** tabela `paciente_consentimentos` (paciente, finalidade, texto e
  versão, quem registrou, data, meio, revogado em) com tela na ficha e o
  termo assinado anexado.

### 4.3 Mensagens: WhatsApp, SMS e e-mail — **parcial** · esforço médio

- **Lei:** mensagem que não é do atendimento precisa de consentimento ou de
  legítimo interesse com saída fácil; o titular pode se opor e revogar
  (art. 18; art. 8º, §5º).
- **Hoje:** não há campo "não enviar" no paciente nem nas rotinas. O lembrete
  por e-mail e SMS vai para toda consulta do dia seguinte que tenha contato
  (`lib/lembretesServidor.ts`); a clínica liga e desliga cada canal para todos
  em Configurações → Comunicação. As automações de WhatsApp —
  confirmação, lembrete, pós-consulta, aniversário e "retorno" depois de N
  meses — vão para todo paciente com telefone
  (`services/whatsapp/server.mjs:1096-1221`). Nascem desligadas
  (`lib/whatsappAutomacoes.ts:14-43`) e a clínica liga sem nenhum aviso sobre
  consentimento. A mensagem não diz como sair. A Política joga o
  consentimento para a clínica (`app/privacidade/page.tsx:42`).
- **Mudar:** preferência por paciente e por canal (lembrete; relacionamento),
  respeitada em `lembretesServidor`, no serviço de WhatsApp e nos botões de
  contato; origem e data registradas (4.2); aviso ao ligar aniversário e
  retorno; texto de saída nessas mensagens.

### 4.4 Foto: perfil e imagens de HOF — **parcial** · esforço pequeno

- **Lei:** imagem do rosto pede base clara; uso fora do prontuário
  (divulgação, ciência) pede consentimento específico.
- **Hoje:** o termo de HOF impresso traz "Autorizo / Não autorizo o uso de
  fotografias" para marcar à mão (`app/pacientes/[id]/page.tsx:1746-1783`,
  linha `1777`); a resposta não entra no sistema. A foto de perfil é tirada
  sem pergunta; fica no armazenamento privado (2.4).
- **Mudar:** registrar a autorização de imagem como consentimento (4.2), com
  escopo (documentação ou divulgação); foto de perfil opcional e avisada.

### 4.5 Anamnese por link público — **parcial** · esforço pequeno

- **Lei:** na coleta, o titular tem de saber quem é o controlador, para quê e
  como exercer seus direitos (art. 9º).
- **Hoje:** o link vale 72 horas e uma vez só, e o banco guarda apenas o resumo
  dele. A resposta fica marcada como do paciente, com a hora em que chegou. Link
  vencido ou já usado diz isso e manda pedir outro à clínica.
- **Falta:** mostrar o nome e o contato da clínica e um aviso curto; confirmar um
  dado do paciente antes de abrir as perguntas; gravar a data e a versão do aviso.
  Para menor, ver 14.3.

---

## 5. Política de privacidade e Termos

### 5.1 Páginas publicadas — **existe** · esforço pequeno (ajuste)

- **Lei:** informação clara e acessível (art. 9º).
- **Hoje:** `/privacidade` e `/termos` abrem sem login
  (`lib/rotasPublicas.ts:8`), com link no rodapé da página inicial
  (`app/page.tsx:62-63`), no banner (`components/CookieBanner.tsx:139`) e no
  primeiro acesso.
- **Mudar:** link também no login e dentro do sistema — no desktop a página
  inicial nem aparece (`desktop/main.cjs:122-126`).

### 5.2 Quem responde, contato e versão — **parcial** · esforço pequeno

- **Lei:** identificar o controlador e dar um contato (art. 9º).
- **Hoje:** "Recode Systems Ltda." sem CNPJ nem endereço
  (`app/privacidade/page.tsx:16`; `app/termos/page.tsx:16`). Os contatos são
  de outro domínio — `privacidade@recodesystems.com`
  (`app/privacidade/page.tsx:111`) e `suporte@recodesystems.com`
  (`app/termos/page.tsx:123`) —, enquanto o site é `ortus.digital`
  (`docs/INSTALACAO.md:19`). A data é "Maio de 2026", sem dia nem versão
  (linha `11` dos dois arquivos). O encarregado não tem nome (8.1).
- **Mudar:** razão social, CNPJ, endereço, canal que funciona, data completa
  e número de versão.

### 5.3 A Política descreve o que o sistema faz? — **parcial** · esforço médio

- **Lei:** transparência sobre o tratamento real (art. 6º, VI; art. 9º).
- **Hoje:**
  - Prontuário: descrito (`app/privacidade/page.tsx:29-31`).
  - Arquivos: cita "documentos clínicos" e "fotografias faciais", não onde
    ficam (Cloudflare R2).
  - WhatsApp: aparece só como exemplo de consentimento (`:42`). Não diz que a
    clínica conecta o próprio WhatsApp, que há envio automático nem que as
    conversas são gravadas (18.3).
  - E-mail e SMS de lembrete (Resend, Twilio): não aparecem.
  - Aplicativo desktop, com cópia completa dos dados no computador da
    clínica: não aparece.
  - Link público de anamnese: não aparece.
  - Dados de conta e cobrança, em que o Ortus é controlador: não aparece.
  - Chamadas a ViaCEP, YouTube e Google Fonts (11.3): não aparecem.
- **Mudar:** reescrever a partir deste inventário.

### 5.4 Afirmações que o código não sustenta — **parcial** · esforço pequeno (texto, com advogado)

- **Lei:** informação verdadeira ao titular (art. 6º, VI).
- **Hoje:** na coluna "Onde", `privacidade:N` é `app/privacidade/page.tsx:N`
  e `termos:N` é `app/termos/page.tsx:N`.

| Afirmação | Onde | O que o código mostra |
|---|---|---|
| Servidores "nos Estados Unidos" | `privacidade:57` | os docs do repositório usam pooler `sa-east-1` (`supabase/README.md:8`); conferir no painel |
| "Cláusulas contratuais padrão firmadas com a AWS e Supabase" e país "com grau de proteção adequado" | `privacidade:60-61` | nenhum contrato no repositório; não afirmar adequação sem decisão que a sustente |
| Transferência amparada no "art. 33, III" | `privacidade:62` | o inciso citado não parece ser o de execução de contrato — conferir |
| "logs de acesso (IP, horário, ações, user-agent)" | `privacidade:32` | a trilha guarda ação, autor e horário (9.1) |
| Portabilidade pelo "Exportar Prontuário (LGPD)" | `privacidade:77`; `termos:67` | o prontuário de um paciente sai inteiro, menos os arquivos; não há a exportação integral da clínica (6.1, 6.6) |
| "ferramentas técnicas para que a clínica possa atender" os titulares | `privacidade:81` | não há como apagar paciente (6.3) |
| Após o cancelamento, 90 dias e exclusão definitiva | `privacidade:86`; `termos:66` | nenhuma rotina (7.3) |
| Aviso de incidente "em até 72 horas" | `privacidade:103`; `termos:39` | sem procedimento (10.1); conferir o prazo da ANPD |
| A empresa "mantém" relatório de impacto | `privacidade:116` | não está no repositório (9.5) |
| "apenas cookies essenciais" | `privacidade:98` | o banner oferece "Analytics" (12.1) |
| "autenticação multi-fator quando disponível" | `termos:38` | não existe (16.3) |
| Prontuário por "20 anos (Resolução CFO 118/2012)" | `privacidade:40`, `87`; `termos:30` | conferir a fonte do prazo (7.1) |
| "TLS 1.3", "AES-256", "bcrypt", "99,5%" | `privacidade:48-51`; `termos:36` | dependem dos fornecedores; conferir antes de prometer |
| "Campos opcionais são claramente identificados" | `privacidade:66` | ver 1.2 |

- **Mudar:** cortar ou corrigir cada linha; só prometer o que existe.

### 5.5 Aviso de privacidade para o paciente — **ausente** · esforço pequeno

- **Lei:** quem informa o paciente é a clínica, no momento da coleta
  (art. 9º).
- **Hoje:** a Política do Ortus fala com a clínica. O sistema não oferece
  modelo de aviso para a recepção, para o link de anamnese, para o WhatsApp
  nem para os impressos, e `clinicas` não tem campo de contato de privacidade
  (8.2).
- **Mudar:** modelo de aviso da clínica, configurável, mostrado na anamnese
  pública e nos impressos.

### 5.6 Versão e histórico dos textos — **ausente** · esforço pequeno

- **Lei:** poder provar qual texto valia quando alguém aceitou — é prova do
  contrato e, onde houver consentimento, exigência do art. 8º, §2º.
- **Hoje:** texto fixo no código, sem número de versão nem histórico. Os dois
  textos prometem avisar mudança com 15 dias (`app/termos/page.tsx:115`;
  `app/privacidade/page.tsx:119`) e não há mecanismo para isso.
- **Mudar:** versão no texto, registro das versões, aviso no login e novo
  aceite (4.1).

---

## 6. Direitos do titular

### 6.1 Paciente: acesso e portabilidade — **parcial** · esforço pequeno

- **Lei:** art. 18 — confirmação, acesso e portabilidade, em prazo curto
  (art. 19; conferir os prazos).
- **Hoje:** o botão "LGPD" da ficha baixa um arquivo com o cadastro, a ficha
  clínica, anamneses, evoluções, odontograma, tratamentos, marcações de HOF,
  documentos emitidos com o texto, a lista dos arquivos enviados, consultas,
  débitos, orçamentos e pedidos de prótese. Se alguma parte não puder ser lida, o
  arquivo não sai. O ato fica na trilha.
- **Mudar:** incluir os arquivos (documentos e fotos) e as mensagens enviadas;
  oferecer uma versão legível para o paciente, além do formato estruturado.

### 6.2 Paciente: correção — **existe** · esforço pequeno (rotina)

- **Lei:** art. 18 — corrigir dado incompleto, inexato ou desatualizado.
- **Hoje:** cadastro e ficha são editáveis, e a edição entra na trilha. Anamnese é
  corrigida guardando a resposta de antes. Evolução e documento emitido não mudam:
  cancela-se com o motivo e registra-se outro, e o cancelado continua no prontuário.
  O que mudou, quem mudou e quando ficam em `prontuario_versoes`.
- **Mudar:** nada no código.

### 6.3 Paciente: eliminação — **ausente** · esforço médio

- **Lei:** art. 18 (eliminação quando cabível) e art. 16 (pode-se conservar o
  que a lei manda guardar — caso do prontuário).
- **Hoje:** nenhuma tela apaga paciente: não há exclusão em `pacientes` em
  `app/`, `components/` ou `lib/`. O banco permite ao administrador
  (`supabase/migrations/20261114_seguranca_total.sql:223-224`). Também não
  há "bloquear" ou "arquivar" para quando não se pode apagar por causa do
  prazo de guarda. O que sobraria se apagasse está no 7.2.
- **Mudar:** fluxo na ficha: registrar o pedido, conferir o prazo de guarda
  (7.1) e então bloquear (restringir acesso e parar mensagens) ou eliminar de
  verdade (banco, arquivos, filas), com registro de quem decidiu.

### 6.4 Profissional: exportar os próprios dados — **ausente** · esforço pequeno

- **Lei:** art. 18 — acesso e portabilidade; aqui o Ortus responde como
  controlador da conta.
- **Hoje:** não há botão nem rotina para isso.
- **Mudar:** botão em Perfil e exportação feita no servidor: cadastro, vínculos,
  permissões, horários, comissões, convites e registros de uso.

### 6.5 Profissional: apagar a conta — **ausente** · esforço médio

- **Lei:** art. 18 e art. 16 — eliminar ao fim do tratamento, salvo o que a
  lei manda guardar.
- **Hoje:** a conta pode ser desligada em Equipe, e conta desligada não lê nem
  grava nada (16.6). Não há pedido de exclusão nem rotina que elimine login,
  perfil e foto. O nome do profissional nas evoluções deve ficar, porque faz parte
  do prontuário.
- **Mudar:** botão de pedido; fila visível para o suporte; rotina que, vencido o
  prazo, apaga login, perfil, foto e vínculos e anonimiza os registros de uso;
  definir o que fica. Distinto da devolução de cópia (15.2), que não serve para isso.

### 6.6 Clínica: exportar tudo e encerrar — **ausente** · esforço grande

- **Lei:** para atender a portabilidade dos pacientes (art. 18, V) e eliminar
  ao fim do tratamento (art. 16), a clínica precisa conseguir levar e apagar
  os dados; os Termos prometem "exportação integral"
  (`app/termos/page.tsx:67`).
- **Hoje:** em Configurações → Backup há um CSV de pacientes só com o
  cadastro e um JSON de configurações (`app/configuracoes/page.tsx`). As cópias
  de segurança dessa aba são só do dono da plataforma e trazem todas as
  clínicas juntas: não servem de exportação. Não há exportação do prontuário
  completo nem exclusão da clínica pelo cliente; o painel SaaS apaga filial, não
  a matriz, e sem tratar arquivos
  (`supabase/migrations/20261114_saas_clinicas.sql:107-135`).
- **Mudar:** (1) "Exportar dados da clínica": pacote por clínica, com tabelas
  e arquivos, gerado no servidor, registrado e com link de vida curta;
  (2) "Encerrar conta", com carência e rotina de eliminação por clínica
  (banco, R2, filas de WhatsApp, cópias nos computadores — 13.5).

### 6.7 Revogar consentimento e saber com quem o dado foi compartilhado — **ausente** · esforço médio

- **Lei:** art. 18 — revogação e informação sobre compartilhamento.
- **Hoje:** sem consentimento registrado (4.2) e sem opção de não receber
  mensagens (4.3), não há o que revogar. Sobre compartilhamento, existe só o
  histórico de envios (`whatsapp_envios`, `lembretes_agenda`); nada sobre
  acesso de outra clínica por convite (17.1) nem sobre fornecedores (11.1).
- **Mudar:** revogação na ficha; relatório por paciente com mensagens
  enviadas, quem acessou (9.1) e clínicas com acesso.

### 6.8 Canal e prazo para pedidos — **parcial** · esforço pequeno

- **Lei:** pedido gratuito e resposta em prazo definido (arts. 18 e 19); o
  operador ajuda o controlador a responder.
- **Hoje:** um e-mail na Política (`app/privacidade/page.tsx:111`). Nenhum
  registro de pedidos — nem para a clínica, que recebe o pedido do paciente,
  nem para o Ortus.
- **Mudar:** registro de solicitações por clínica (pedido, data, prazo,
  resposta) e fila no painel SaaS para pedidos dirigidos ao Ortus.

---

## 7. Retenção e descarte

### 7.1 Prazo de guarda do prontuário — **ausente** · esforço médio

- **Lei:** o prontuário tem guarda mínima obrigatória, e a LGPD permite
  conservar o dado para cumprir obrigação legal (art. 16, I). A Lei
  13.787/2018 trata da guarda do prontuário em meio digital e o Conselho
  Federal de Odontologia tem normas próprias. O prazo que costuma ser citado
  é de 20 anos a partir do último registro. **Conferir o prazo e a fonte com
  advogado e com o CRO antes de escrever número em tela ou contrato.**
- **Hoje:** os textos citam "20 anos (Resolução CFO 118/2012)"
  (`app/privacidade/page.tsx:40`, `87`; `app/termos/page.tsx:30`) — conferir
  se a fonte é essa. O sistema não conhece prazo: não calcula "último
  registro", não impede apagar antes, não avisa quando vence e não tem
  descarte programado. Evolução, anamnese e documento
  emitido não se apagam um a um: cancelam-se com o motivo, e o que foi corrigido
  fica no histórico (`supabase/migrations/20261224_prontuario.sql`). Os Termos mandam a clínica "manter uma
  cópia" (`app/termos/page.tsx:30`) sem que exista exportação completa (6.6).
- **Mudar:** parâmetro de retenção por clínica; "último registro" por
  paciente; bloqueio ou aviso na exclusão; relatório de prontuários vencidos;
  definir o que acontece com o prontuário quando a clínica cancela (7.3).

### 7.2 Exclusão de paciente: o que apaga e o que sobra — **parcial** · esforço médio

- **Lei:** eliminação alcança todas as cópias (art. 16; art. 18).
- **Hoje**, se a linha de `pacientes` for apagada (o que hoje só se faz fora
  das telas, 6.3):
  - **Apaga em cascata:** `paciente_tratamentos`, `paciente_anamneses`,
    `paciente_documentos`, `paciente_evolucoes`
    (`supabase/migrations/20260730_ficha_relacional.sql:10`, `26`, `40`,
    `52`), `paciente_debitos` e `anamnese_links`
    (`supabase/migrations/20260804_alteracoes_03_08.sql:10`, `26`).
  - **Fica, só sem o vínculo:** `whatsapp_agendadas` e `whatsapp_envios`
    continuam com nome, telefone e texto
    (`supabase/migrations/20261031_whatsapp.sql:17-20`, `48-51`); `tarefas`
    e `comissoes_lancamentos` ficam com a descrição
    (`supabase/migrations/20260601_tarefas.sql:15`;
    `supabase/migrations/20260601_comissoes.sql:29`); `kanban_cartoes`
    guarda cópia do nome.
  - **Não tem ligação nenhuma:** `whatsapp_mensagens` (conversa por
    telefone), `audit_log` (id do paciente), `sync_exclusoes`.
  - **Arquivos:** documentos e fotos ficam sem dono no armazenamento. Nenhuma rota
    os entrega mais; saem quando alguém roda `scripts/limpar-orfaos.mjs`.
  - **Cópias de segurança:** o paciente continua nelas por até 30 dias (15.3).
  - **Computadores da clínica:** a exclusão viaja e apaga a linha e os arquivos do
    paciente. Falta decidir por quanto tempo fica a cópia do que alguém tinha
    editado ali sem internet.
  - **Não dá para saber:** `agendamentos.paciente_id`, `despesas.paciente_id`
    e `kanban_cartoes.paciente_id` foram criados fora das migrations; se a
    exclusão bloqueia, anula ou apaga em cascata só se vê no banco.
- **Mudar:** uma rotina única "eliminar paciente" no servidor, que trate cada
  sobra acima (inclusive R2, filas de mensagem e cache público) e anonimize o
  que precisa ficar por obrigação fiscal.

### 7.3 Dados de quem cancela a assinatura — **ausente** · esforço grande

- **Lei:** terminado o tratamento, elimina-se, salvo guarda legal (arts. 15
  e 16); o contrato com a clínica precisa dizer o que acontece.
- **Hoje:** os textos prometem 90 dias e exclusão definitiva
  (`app/privacidade/page.tsx:86`; `app/termos/page.tsx:66`), com exceção do
  prontuário "por 20 anos" — duas regras que se chocam se o Ortus for o único
  lugar onde o prontuário está. No código não há cancelamento, contagem de
  prazo nem exclusão por clínica. A cobrança em construção vai no sentido
  contrário: os modelos de e-mail de fatura atrasada e de acesso bloqueado
  avisam que nada é apagado quando o acesso é bloqueado
  (`lib/emailModelos.ts`, `emailFaturaAtrasada` e `emailAcessoBloqueado`).
  Bloquear o acesso sem deixar exportar impede a clínica de cumprir os
  deveres dela com o paciente.
- **Mudar:** decidir a regra (quem guarda o prontuário depois do contrato) e
  implementar: estado da rede (ativa; bloqueada com exportação liberada;
  encerrada), contagem do prazo, exportação (6.6), eliminação e comprovante.

### 7.4 Registros auxiliares sem prazo — **parcial** · esforço pequeno

- **Lei:** guardar pelo tempo necessário à finalidade (art. 6º, III;
  art. 15).
- **Hoje:** com prazo — `armazenamento_envios`, 40 dias
  (`supabase/migrations/20261031_seguranca_geral.sql:429`);
  `falhas_servidor`, 30 dias, e `rotinas_execucoes`, 90 dias (limpeza do
  vigia, `lib/vigia.ts`); log do
  desktop, 2 MB mais um arquivo anterior (`desktop/lib/log.cjs:10-15`). Sem
  prazo — `audit_log`, `notificacoes` (somem da tela ao expirar, mas não são
  apagadas: `hooks/useInboxCounts.ts:28`), `anamnese_links` usados ou
  vencidos, `convites_equipe`, `whatsapp_agendadas`, `whatsapp_envios`,
  `whatsapp_mensagens`, `lembretes_agenda`, `sync_exclusoes`,
  `assinatura_pedidos`, `relatos_suporte` e, em cada computador,
  `sync_conflitos`.
- **Mudar:** tabela de prazos e uma rotina diária de limpeza.

---

## 8. Encarregado (DPO)

### 8.1 Encarregado do Ortus — **parcial** · esforço pequeno

- **Lei:** o controlador indica o encarregado e divulga identidade e contato,
  de preferência no site (art. 41). A ANPD tem regulamento sobre o
  encarregado e regra mais leve para agente de pequeno porte, que não costuma
  valer para quem trata dado de saúde em volume — conferir.
- **Hoje:** a seção 14 da Política traz um e-mail genérico e "Encarregado de
  Proteção de Dados — Recode Systems Ltda.", sem nome
  (`app/privacidade/page.tsx:108-113`). Não aparece no rodapé, dentro do
  sistema nem no desktop.
- **Mudar:** nomear pessoa ou empresa; publicar nome e contato na Política,
  no rodapé e na Ajuda; garantir que o canal é lido.

### 8.2 Contato de privacidade da clínica, visível ao paciente — **ausente** · esforço pequeno

- **Lei:** art. 41, para a clínica como controladora; art. 9º.
- **Hoje:** `clinicas` não tem campo para isso
  (`desktop/lib/esquema.cjs:45-78`); a anamnese pública e os impressos não
  mostram contato algum.
- **Mudar:** campo em Configurações → Clínica, exibido nos pontos de contato
  com o paciente (5.5).

---

## 9. Registro das operações de tratamento

### 9.1 Trilha de acesso e alteração (`audit_log`) — **parcial** · esforço grande

- **Lei:** manter registro das operações (art. 37) e conseguir rastrear
  acessos, como medida de segurança (art. 46). O Marco Civil da Internet
  também pede guarda de registros de acesso — conferir.
- **Hoje:** a trilha guarda quem entrou, abriu, editou ou exportou uma ficha, com
  autor e hora dados pelo banco. Cada um só grava em nome próprio, ninguém apaga e
  só o dono da plataforma lê. Vínculo, permissão, nível de acesso, troca de unidade
  (9.2) e valor recebido que é corrigido ou excluído são gravados pelo próprio
  banco. O que mudou em evolução, anamnese, ficha, documento e tratamento fica em
  `prontuario_versoes`, com quem mudou e quando.
- **Falta:** registrar a leitura no banco, e não na tela, para ficha, anamnese,
  documento, foto e exportação; guardar a clínica, o endereço e o aparelho; tela
  "Histórico de acesso" por paciente para o administrador; prazo de guarda.

### 9.2 Auditoria do painel SaaS — **existe** · esforço pequeno (ampliar)

- **Lei:** art. 37.
- **Hoje:** o gatilho `auditar_saas` grava antes e depois de toda mudança em
  `redes`, `faturas` e `convites_equipe`
  (`supabase/migrations/20261114_saas_auditoria.sql:15-71`). Desde
  `20261223_acesso`, o banco registra também vínculo com a clínica, permissão
  de módulo, nível de acesso, conta desligada e troca de unidade do paciente;
  autor e hora são do banco. Fazer, baixar, devolver e excluir cópia de
  segurança ficam na trilha (`app/api/backup/route.ts`), e criar ou apagar
  clínica pelo painel também, com o nome de quem fez.
- **Mudar:** incluir as mudanças de cadastro em `clinicas` (nome, CNPJ,
  contato).

### 9.3 Registro de exclusões — **parcial** · esforço pequeno

- **Lei:** art. 37.
- **Hoje:** `sync_exclusoes` guarda tabela, id, clínica, usuário e data de
  cada exclusão nas tabelas sincronizadas
  (`supabase/migrations/20261118_sync_multimaquina.sql:32-39`, `61-92`;
  `supabase/migrations/20261119_offline_completo.sql:63-110`). Foi feito para
  sincronizar, mas serve de prova de quem apagou o quê. Não tem tela nem
  prazo.
- **Mudar:** aproveitar como parte da trilha (9.1) e dar prazo (7.4).

### 9.4 Registro das operações, como documento — **ausente** · esforço médio

- **Lei:** controlador e operador mantêm registro das operações de tratamento
  (art. 37).
- **Hoje:** não há nada no repositório; `docs/SEGURANCA.md` trata de
  segurança, não de tratamento.
- **Mudar:** partir das tabelas dos itens 1 e 11, manter versionado e
  oferecer à clínica um modelo do registro dela.

### 9.5 Relatório de impacto (RIPD) — **ausente** · esforço médio

- **Lei:** a ANPD pode pedir o relatório ao controlador (art. 38); quem trata
  dado de saúde em volume deve ter um.
- **Hoje:** a Política afirma que existe e que a clínica pode pedir cópia
  (`app/privacidade/page.tsx:115-116`). Não está no repositório.
- **Mudar:** elaborar — ou tirar a afirmação até existir.

---

## 10. Incidentes e comunicação

### 10.1 Procedimento de resposta e comunicação — **ausente** · esforço médio

- **Lei:** incidente que possa trazer risco ou dano relevante é comunicado à
  ANPD e ao titular pelo controlador (art. 48). A ANPD tem regulamento
  próprio, com prazo em dias úteis — conferir o texto vigente. O operador
  precisa avisar o controlador a tempo.
- **Hoje:** só as promessas de 72 horas (`app/privacidade/page.tsx:103-105`;
  `app/termos/page.tsx:39`). Não há roteiro, responsáveis, critério de
  gravidade, modelo de aviso nem lista de contatos de emergência das clínicas
  (existe `redes.contato_email`,
  `supabase/migrations/20261114_saas_painel.sql:24-26`). Dois casos em que
  quem tem de agir é a clínica, e hoje ela não seria orientada: computador
  roubado (13.1) e WhatsApp da clínica tomado por terceiro (13.6).
- **Mudar:** plano escrito (quem decide, em quanto tempo, o que comunicar a
  quem), modelos de aviso às clínicas e de comunicação à ANPD, um ensaio; e
  um "o que fazer se o computador for roubado" para a clínica.

### 10.2 Detecção e monitoramento — **parcial** · esforço médio · em construção

- **Lei:** medidas aptas a detectar e conter (art. 46).
- **Hoje**, em construção no dia da leitura: registro de falhas do servidor
  sem dado pessoal (`lib/registro.ts`), tabelas `falhas_servidor`,
  `rotinas_execucoes` e `alertas_operacao`
  (`supabase/migrations/20261122_operacao.sql`) e batimento das rotinas
  (`lib/rotinas.ts`); a rota `/api/saude` e o vigia existem
  (`docs/OPERACAO.md`). Isso cuida de o sistema estar no ar. A
  retenção dos logs do Supabase e da hospedagem depende do plano.
- **Falta:** alertas de segurança em cima da trilha (9.1): entrada fora do comum,
  exportação em massa, acesso do suporte, cópia baixada, novo dono da plataforma.
  Guardar logs de autenticação por prazo definido; rever de tempos em tempos quem
  é dono da plataforma (a suíte confere).

### 10.3 Registro de incidentes — **ausente** · esforço pequeno

- **Lei:** manter registro dos incidentes, inclusive dos que não forem
  comunicados (regulamento da ANPD — conferir).
- **Hoje:** não há.
- **Mudar:** registro restrito com data, o que houve, dados afetados, decisão
  e comunicações feitas.

---

## 11. Transferência internacional e fornecedores

| Serviço | Que dado vai | Onde processa | No código | Contrato ou cláusula |
|---|---|---|---|---|
| Supabase (Auth, Postgres, Storage) | tudo: prontuário, contas (e-mail, hash de senha), arquivos antigos e, sem o R2, as cópias de segurança | **conferir**: os docs do repositório mostram pooler `aws-1-sa-east-1`, São Paulo (`supabase/README.md:8`); a Política diz EUA (`app/privacidade/page.tsx:57`) | `lib/supabase.ts`, `lib/supabaseAdmin.ts`, `desktop/lib/sync.cjs` | nenhum no repositório; a Política diz que existe |
| Cloudflare R2 | fotos de perfil e de HOF, documentos de paciente, logos e a **cópia de segurança do banco inteiro** (pasta `backups/` do bucket privado, comprimida e sem as senhas) | o endereço usado não fixa jurisdição (`lib/r2.ts:36-37`); o local depende de como o bucket foi criado — conferir no painel | `lib/r2.ts`, `lib/armazenamentoServidor.ts`, `lib/backupServidor.ts` | citado; contrato não verificável |
| Vercel (hoje) | o que passa pelas rotas `/api/*` (arquivo privado em trânsito, anamnese pública, lembretes), endereço das requisições (18.4), IP | `vercel.json` não fixa região; o padrão costuma ser EUA — conferir | `vercel.json` | citado; contrato não verificável |
| Máquina virtual (Oracle Cloud, depois) | o mesmo, mais o serviço de WhatsApp em nuvem | a região não aparece no repositório — conferir | em construção: "VM" em comentário (`lib/registro.ts:13`) e a pasta `deploy/oracle/`, que surgiu durante a leitura | escolher região no Brasil e contrato |
| Resend (e-mail) | e-mail do destinatário; no lembrete, primeiro nome, data, hora e nome da clínica; em convites e avisos de conta, nome e clínica | empresa dos EUA — conferir | `lib/email.ts:89`; `lib/lembretesServidor.ts`; `app/api/convites/notificar/route.ts`; `app/api/admin/criar-usuario/route.ts` | citado; contrato não verificável |
| Twilio (SMS, opcional) | telefone do paciente e texto do lembrete | empresa dos EUA — conferir | `lib/sms.ts` | citado; contrato não verificável |
| WhatsApp / Meta | número e nome dos contatos, todo o conteúdo das conversas, mídias | Meta, fora do Brasil | `services/whatsapp/server.mjs`, com `whatsapp-web.js` (automação do WhatsApp Web, não é a API oficial); links `wa.me` (`lib/comunicacao.ts:165`; `app/dashboard/page.tsx:203`) | a conta é da clínica; o Ortus não tem contrato com a Meta — avaliar com advogado |
| Mercado Pago (pagamento da assinatura) | nome e e-mail de quem paga, valor e referência da compra ou da fatura; o cartão é digitado na página dele | conferir | `lib/pagamentos/mercadopago.ts` | citado; conferir o contrato de adesão |
| E-mails de conta do Supabase Auth | e-mail do usuário, links de confirmação e de senha | conforme o servidor de e-mail configurado no painel | configuração de painel | conferir |
| Google Agenda (opcional, por profissional) | por consulta do profissional que ligou a própria agenda: primeiro nome do paciente, tipo da consulta, data, hora e duração. Do Google vêm só início e fim dos compromissos dele | Google, fora do Brasil | `lib/googleAgenda.ts` (`montarEvento`); `components/google/SecaoGoogleAgenda.tsx` | a conta Google é do profissional, que autoriza no consentimento; citar na Política e na lista de suboperadores |
| Google Fonts | IP e navegador de quem **imprime** um documento | Google | fontes do sistema: **servidas pelo próprio site** — `next/font/google` baixa na compilação (`app/layout.tsx:3`; os arquivos aparecem em `.next/dev/static/media/*.woff2`). Impressão: `@import` direto do Google (`lib/printDocument.ts:18`) | — |
| YouTube (domínio "nocookie") | IP e navegador do profissional que abre um tutorial | Google | `app/ajuda/tutoriais/page.tsx:80` | — |
| ViaCEP | CEP digitado (de paciente ou de clínica) e IP de quem digita | Brasil | `app/pacientes/[id]/page.tsx:2702`; `components/PatientActionModal.tsx:347`; `app/configuracoes/page.tsx:552`; `components/saas/ModalClinica.tsx:97`; `components/saas/ModalNovoCliente.tsx:148` | — |
| GitHub Actions | nenhum dado pessoal (só a chave anônima, que é pública) | — | `.github/workflows/desktop-windows.yml` | — |

### 11.1 Lista de fornecedores e contratos — **parcial** · esforço médio

- **Lei:** o titular tem direito de saber com quem o dado é compartilhado
  (art. 9º; art. 18), e o operador responde pelos suboperadores que escolhe.
- **Hoje:** Política e Termos citam Supabase, Vercel, Cloudflare R2, Resend,
  Mercado Pago, Twilio, WhatsApp e Google Agenda (`app/privacidade/page.tsx`,
  item 11; `app/termos/page.tsx`, cláusula 12), cada um com o que recebe. O
  texto novo espera a aprovação do dono. Nenhum contrato está no repositório.
- **Mudar:** manter a tabela acima como lista oficial; juntar o contrato de
  tratamento de dados de cada fornecedor; publicar a lista e avisar a clínica
  quando ela mudar.

### 11.2 Mecanismo de transferência para fora do país — **ausente** · esforço médio (jurídico)

- **Lei:** só se transfere dado para fora com uma das hipóteses do art. 33
  (arts. 33 a 36). A ANPD publicou regulamento de transferência
  internacional, com cláusulas-padrão — conferir texto e prazo de adaptação.
- **Hoje:** a Política invoca três fundamentos de uma vez
  (`app/privacidade/page.tsx:58-62`). Nenhum contrato, aditivo ou avaliação
  está no repositório.
- **Mudar:** decidir por fornecedor — manter no Brasil (Supabase em
  `sa-east-1`, máquina virtual no Brasil, R2 com jurisdição, se houver) ou
  documentar a hipótese; informar na Política e ao controlador.

### 11.3 Chamadas do navegador a terceiros — **parcial** · esforço pequeno

- **Lei:** necessidade e transparência (art. 6º).
- **Hoje:** as fontes do sistema não fazem o navegador falar com o Google
  (linha "Google Fonts" da tabela). Três chamadas saem do navegador do
  profissional: a fonte da impressão, o vídeo de tutorial e a consulta de
  CEP. Nenhuma leva dado de saúde; a de CEP leva o CEP do paciente.
- **Mudar:** servir a fonte da impressão pelo próprio site; consultar o CEP
  pelo servidor ou avisar na Política; manter o vídeo com aviso.

---

## 12. Cookies e sessão

**O que fica gravado no navegador**

| Onde | Chave | Conteúdo | Dura | Some no logout? |
|---|---|---|---|---|
| cookie | `ortus_auth` | `1` (marca de "logado") | 7 dias | sim |
| cookie | `ortus_modules` | módulos liberados, ou `*` | 7 dias | sim |
| `localStorage` | `sb-<projeto>-auth-token` | sessão do Supabase: token de acesso, token de renovação, id e e-mail | até sair ou a renovação vencer | sim |
| `localStorage` | `ortus_clinica_id`, `ortus_clinics_cache` | clínica ativa; lista de clínicas (id, nome, endereço, rede) | até sair | sim |
| `localStorage` e `sessionStorage` | `ortus:profile:v1` | nome, cargo, nível, foto, se é super-admin | até sair | sim |
| `localStorage` | `ortus_login_email` | e-mail digitado no login (opção marcada por padrão) | sem prazo | **não** |
| `localStorage` | `ortus_cookie_consent` | opção escolhida no banner e data | sem prazo | não |
| `localStorage` | `ortus_anamnese_modelos` | modelos de anamnese da clínica (as perguntas, sem resposta) | até sair | sim |
| `localStorage` | `ortus:cores-categoria`, `ortus:tarefas:cores`, `ortus-dashboard-sidebar` | preferências de tela | sem prazo | não |
| `sessionStorage` | lista de pacientes | a primeira página da lista, só com o que a tela mostra | até fechar a aba | sim |
| `sessionStorage` | `ortus:dashboard` | a agenda do dia, com nome e telefone dos pacientes | até fechar a aba | sim |
| `sessionStorage` | `ortus:tarefas:v1`, `ortus:equipe:v1`, `ortus:equipe:convites:v1`, `ortus:equipe:comissoes:v2`, `ortus:relatorios:v2`, `ortus:tratamentos:v2`, `ortus:proteses-board` | tarefas (com nome e telefone de paciente), equipe, convites, comissões, relatórios, catálogo, cartões de prótese | até fechar a aba | sim |

Evidência: `lib/authCookies.ts`, `lib/supabase.ts`, `lib/sessao.ts`,
`lib/profileSession.ts`, `lib/listaPacientes.ts`, `lib/routeListCache.ts`,
`lib/anamnese.ts` e `components/CookieBanner.tsx`.

### 12.1 O banner e o que o site faz — **parcial** · esforço pequeno

- **Lei:** transparência (art. 9º); pedir consentimento só quando ele é a
  base e tem efeito real (art. 8º). A ANPD tem guia sobre cookies — conferir.
- **Hoje:** o banner oferece "Analytics — dados de uso anônimos" e "Aceitar
  Todos" (`components/CookieBanner.tsx:64-65`, `85-86`, `112-117`), mas não
  existe analytics no código e ninguém lê a escolha além do próprio banner
  (`:25`, `:36`). A Política diz que só há cookies essenciais
  (`app/privacidade/page.tsx:98`). O texto fala em "cookies" e a sessão, de
  fato, fica em `localStorage`. O banner aparece em toda página, inclusive
  no desktop e na anamnese do paciente (`app/layout.tsx:58`).
- **Mudar:** enquanto não houver analytics, trocar por um aviso simples (ou
  tirar) e descrever na Política a tabela acima; se um dia houver, ligar a
  escolha ao carregamento do script.

### 12.2 O que some no logout — **existe** · esforço pequeno (ajuste)

- **Lei:** art. 46.
- **Hoje:** sair derruba a sessão do Supabase e apaga cookies, perfil, clínica,
  modelos de anamnese e todo o `sessionStorage` (`lib/sessao.ts`). Ficam o e-mail
  lembrado, a escolha do banner e preferências de tela. No desktop, ver 13.4.
- **Mudar:** decidir se o e-mail lembrado também sai (18.1).

### 12.3 Dado clínico em cache no navegador — **existe** · esforço pequeno (ajuste)

- **Lei:** necessidade e segurança (art. 6º, III; art. 46).
- **Hoje:** nenhuma tela guarda a ficha clínica no navegador. A lista de pacientes
  guarda a primeira página, só com o que mostra, e o Início guarda a agenda do dia,
  até fechar a aba ou sair. Texto ainda não gravado fica só na memória da aba.
- **Mudar:** política de conteúdo (16.2).

### 12.4 Cookies de sessão — **parcial** · esforço pequeno

- **Lei:** art. 46.
- **Hoje:** `ortus_auth` e `ortus_modules` são conveniência de tela: servem para
  mostrar o menu certo sem esperar o banco. Quem protege o dado é o login do
  Supabase com as regras do banco, que conferem a clínica e o módulo em cada
  leitura e gravação (2.1).
- **Mudar:** marcar os dois como `Secure`.

---

## 13. O que o aplicativo desktop guarda no disco da clínica

É o que faz o sistema abrir e funcionar sem internet. O detalhe de cada pasta está em
`desktop/README.md`.

| O que fica | Para quê |
|---|---|
| cópia do que a pessoa logada pode ver: pacientes, prontuário, agenda, financeiro, equipe (só nome, cargo, foto e conselho) e conversas de WhatsApp, conforme os módulos dela | trabalhar sem internet |
| a fila do que ainda não subiu, e o que espera decisão em Sincronização | não perder o que foi feito sem internet |
| documentos, fotos e logo anexados ou abertos neste computador | abrir sem internet |
| a sessão do WhatsApp da clínica, se foi conectado aqui | mandar mensagem sem ler o código de novo |
| a sessão da pessoa e um verificador da senha (não a senha) | entrar sem internet |
| registros do aplicativo, até 4 MB | suporte |

### 13.1 Criptografia em repouso — **ausente** · esforço grande

- **Lei:** art. 46.
- **Hoje:** a proteção é a do computador: senha no Windows e disco cifrado
  (BitLocker), recomendados em `docs/SEGURANCA.md`, seção 8.
- **Falta:** cifrar a cópia local e a sessão, com a chave no cofre do sistema
  operacional; no mínimo, conferir o BitLocker e avisar; termo de responsabilidade
  da clínica sobre o computador.

### 13.2 O que é baixado para o computador — **parcial** · esforço médio

- **Lei:** necessidade (art. 6º, III).
- **Hoje:** o aplicativo baixa o que a pessoa pode ver nas clínicas dela, pela mesma
  regra do site (clínica e módulo). Da equipe, só as colunas que as telas usam.
- **Falta:** baixar só a clínica escolhida e um período; decidir o que baixa a conta
  de suporte.

### 13.3 Acesso aos dados locais — **parcial** · esforço médio

- **Lei:** art. 46.
- **Hoje:** os processos do aplicativo só atendem o próprio computador, e só a
  janela do Ortus; o instalador recusa levar a chave de serviço. Quando outra pessoa
  entra, os dados das clínicas em que ela não trabalha saem do computador, e até o
  acesso dela ser conferido nada é mostrado. Quem perde o acesso a uma clínica deixa
  de ter os dados e os arquivos dela na sincronização seguinte.
  Na mesma clínica, cada pessoa vê neste computador só o que os módulos dela
  liberam, como no site.
- **Falta:** apagar do disco o que já tinha descido quando a pessoa perde só um
  módulo.

### 13.4 Logout — **parcial** · esforço pequeno

- **Lei:** art. 46.
- **Hoje:** sair encerra a sessão da pessoa e limpa o que a tela guardava (12.2). A
  cópia local continua no computador, para o próximo uso, e o WhatsApp da clínica
  continua conectado.
- **Falta:** opção "sair e apagar os dados deste computador"; dizer na tela que sair
  não remove a cópia local.

### 13.5 Desinstalação e descarte do computador — **ausente** · esforço pequeno

- **Lei:** eliminação ao fim do uso (art. 16) e segurança (art. 46).
- **Hoje:** desinstalar não apaga a cópia local, de propósito: reinstalar não pode
  perder o que ainda não subiu. O manual diz qual pasta apagar
  (`docs/INSTALACAO.md`).
- **Falta:** "Remover dados deste computador" no aplicativo, pergunta no
  desinstalador e orientação para troca, venda ou descarte de máquina.

### 13.6 Sessão do WhatsApp no computador — **parcial** · esforço pequeno

- **Lei:** art. 46.
- **Hoje:** o computador em que o WhatsApp foi conectado vale como um aparelho da
  clínica, até alguém tocar em Desconectar.
- **Falta:** desconectar junto com "apagar dados"; dizer isso à clínica na hora de
  conectar; isolar melhor o navegador embutido.

### 13.7 Logs locais — **parcial** · esforço pequeno

- **Lei:** necessidade (art. 6º, III).
- **Hoje:** os registros do aplicativo ficam no computador, com tamanho limitado, e o
  menu Ajuda abre a pasta deles para o suporte.
- **Falta:** passar as mensagens pelo mesmo filtro que o servidor usa para tirar dado
  pessoal (`lib/registro.ts`) antes de gravar.

### 13.8 Arquivo anexado no desktop — **existe** · esforço pequeno (conferir num Windows)

- **Lei:** o art. 46 também cobre perda acidental.
- **Hoje:** o arquivo fica em `arquivos/` e sobe para o site com o login de quem
  anexou, quando há internet; o que foi anexado em outro computador desce na
  primeira vez que alguém abre (`desktop/lib/arquivos.cjs`). Vale a mesma regra
  de módulo do site. Até subir, a única cópia é a daquele computador, e a tela
  de Sincronização mostra o que falta.
- **Mudar:** nada no código; provar com o aplicativo instalado.

---

## 14. Menor de idade no prontuário

### 14.1 Responsável no cadastro — **parcial** · esforço pequeno

- **Lei:** o tratamento de dado de criança e de adolescente segue o melhor
  interesse deles; para criança, a lei pede consentimento específico e em
  destaque de um dos pais ou do responsável (art. 14, §1º). A ANPD já
  admitiu outras bases além do consentimento, mantido o melhor interesse —
  conferir com advogado.
- **Hoje:** quando a data de nascimento dá menos de 18 anos, o cadastro
  exige nome, parentesco e telefone do responsável
  (`lib/pacienteValidation.ts:28-31`, `45-49`; aviso na tela em
  `app/pacientes/[id]/page.tsx:2757` e
  `components/PatientActionModal.tsx:497`). Limites: a data de nascimento
  não é obrigatória, e sem ela não há checagem; a regra existe só na tela;
  o cadastro rápido do pedido de prótese cria paciente só com o nome
  (`components/proteses/ModalPedidoProtese.tsx:186-192`); não separa criança
  de adolescente; não pede documento do responsável.
- **Mudar:** data de nascimento obrigatória (ou confirmação de maioridade);
  regra também no banco; cadastro rápido marcado como incompleto.

### 14.2 Consentimento do responsável e registro — **ausente** · esforço médio

- **Lei:** art. 14, §1º; art. 8º, §2º (prova).
- **Hoje:** nenhum registro — mesma lacuna do 4.2. A Política joga a
  obtenção e a guarda para a clínica (`app/privacidade/page.tsx:68-69`). Os
  modelos de termo não têm campo de responsável, embora exista a variável
  para documentos (`lib/documentVariables.ts:11`, `30`).
- **Mudar:** ciência ou consentimento do responsável registrado (quem,
  parentesco, data, texto), termo com assinatura do responsável e alerta na
  ficha quando faltar.

### 14.3 Mensagens e anamnese de menor — **ausente** · esforço pequeno

- **Lei:** art. 14 — a informação deve chegar a quem responde pelo menor.
- **Hoje:** lembretes e automações usam `pacientes.telefone` e `.email`;
  `responsavel_telefone` não é usado em nenhum envio. O link de anamnese de
  um menor pode ser preenchido por qualquer pessoa, sem identificar quem
  responde. Mensagem de aniversário e de retorno vai igual para menor.
- **Mudar:** para menor, enviar ao responsável; a anamnese pública pedir
  nome e parentesco de quem preenche; nada de mensagem de relacionamento
  para menor sem aceite do responsável.

---

## 15. Cópias de segurança e por quanto tempo elas conservam dado apagado

### 15.1 Cópia do Ortus — **existe** · esforço pequeno (cifra própria)

- **Lei:** proteger contra perda e destruição (art. 46) sem guardar além do
  necessário (art. 6º, III).
- **Hoje** (`lib/backupServidor.ts`;
  `supabase/migrations/20261227_backup.sql`; passo a passo em
  `docs/OPERACAO.md`, 6.1):
  - uma por dia, feita pelo agendador, com **todas as tabelas de todas as
    clínicas** no mesmo instante, mais as contas de acesso sem a senha. Não
    inclui os arquivos;
  - com o R2 configurado mora fora do banco, no bucket privado, em partes com
    resumo SHA-256; sem ele, fica no próprio banco e o vigia avisa;
  - prazo de 30 dias para qualquer cópia, automática ou feita à mão. Se as
    rotinas pararem, a mais nova fica até a próxima dar certo;
  - só o dono da plataforma faz, baixa, devolve e exclui, e cada uma dessas
    ações fica em `audit_log`. O administrador da clínica lê que a cópia existe
    e a quem pedir;
  - a proteção das partes é a cifra de disco do fornecedor e o acesso restrito ao
    bucket.
- **Falta:** cifrar as partes, e o arquivo baixado, com uma chave própria; avisar os
  outros donos quando alguém baixar uma cópia (10.2).

### 15.2 Trazer dados de volta — **existe** · esforço pequeno

- **Lei:** integridade e disponibilidade (art. 46).
- **Hoje:** `backup_devolver` recoloca o que está na cópia e não existe mais,
  por clínica ou só de alguns pacientes. Não apaga nada, e no que existe só refaz a
  ligação que tinha ficado vazia (o débito com o tratamento, o pedido de prótese com
  o paciente). O que foi tirado de propósito de um registro que continua, como o item
  de um orçamento, não volta sozinho. A tela mostra antes o que volta, com os nomes,
  e pede conferir quem foi excluído a pedido. Vínculo, permissão, conexão do Google e
  TV de chamada só voltam junto com a clínica ou a pessoa que também estava apagada:
  acesso tirado de alguém não volta por engano. Clínica devolvida volta sem cobrança
  automática.
- **Mudar:** segunda pessoa confirmando quando a devolução for de "Todas as
  clínicas"; ensaiar a recuperação do banco inteiro a partir do R2.

### 15.3 Dado apagado dentro das cópias — **parcial** · esforço médio

- **Lei:** a eliminação tem de alcançar as cópias em prazo definido e
  informado (art. 16; art. 18).
- **Hoje:** um paciente (ou profissional) apagado continua nas cópias por até
  30 dias, e o prazo está na Política e nos Termos. Não há lista de eliminações
  para reaplicar depois de uma devolução: quem devolve confere os nomes. O
  arquivo que o dono baixou fica fora desse prazo.
- **Mudar:** registro de eliminações pedidas pelo titular, consultado pela
  devolução para não oferecer esses pacientes; regra escrita para o arquivo
  baixado.

### 15.4 Backup do fornecedor (Supabase) e dos arquivos — **não verificável pelo código**

- **Lei:** art. 46.
- **Hoje:** não aparece no código. Backup diário e recuperação a um ponto no
  tempo dependem do plano contratado e da configuração do projeto; os
  arquivos no R2 não têm versão nem cópia configurada pelo código.
- **Conferir no painel:** plano, retenção em dias, recuperação a um ponto no
  tempo ligada ou não, onde ficam as cópias; no R2, versão e replicação.
  Esses prazos entram na conta do 15.3.

---

## 16. Segurança (art. 46)

### 16.1 Isolamento entre clínicas no banco — **existe** · esforço pequeno (rotina)

- **Lei:** art. 46.
- **Hoje:** RLS ligada em todas as tabelas de `public`, com regra por comando;
  visitante sem acesso a tabela, sequência ou função; gatilhos contra escalada de
  privilégio; registro que não muda de rede e número que é do banco
  (`docs/SEGURANCA.md`, 2 a 2.2). A suíte `scripts/testar-rls.mjs` cobre tudo isso,
  em transação desfeita no fim, e reprova tabela nova sem essas proteções.
- **Mudar:** rodar a suíte contra produção a cada publicação e guardar o
  resultado.

### 16.2 Arquivos, APIs e cabeçalhos — **existe** · esforço médio (CSP)

- **Lei:** art. 46.
- **Hoje:** buckets privados
  (`supabase/migrations/20261114_seguranca_total.sql:608-610`); as rotas
  `/api/*` validam o token no servidor e reconferem o vínculo
  (`lib/chamadorApi.ts:14-28`; `lib/armazenamentoServidor.ts:28-42`); envio
  de arquivo com link de 60 segundos, tipo, tamanho, conteúdo e cota
  (`lib/r2.ts:61-75`; `lib/assinaturaArquivo.ts`); cabeçalhos `nosniff`,
  `SAMEORIGIN`, `Referrer-Policy`, HSTS e `Permissions-Policy`
  (`next.config.ts:8-15`); rotina de lembretes fechada por segredo
  (`lib/rotinas.ts:20-29`); chave de serviço fora do desktop.
- **Falta:** política de conteúdo (CSP), ao menos em modo de relatório.

### 16.3 Segundo fator de autenticação — **ausente** · esforço médio

- **Lei:** art. 46 — medida esperada para dado de saúde.
- **Hoje:** a entrada é por e-mail e senha, e os Termos falam em "multi-fator quando
  disponível" (5.4).
- **Falta:** segundo fator do Supabase Auth, obrigatório para o dono da plataforma e
  para administrador de clínica.

### 16.4 Senha e recuperação — **parcial** · esforço pequeno

- **Lei:** art. 46.
- **Hoje:** senha com pelo menos 8 caracteres, letra e número. Quem é cadastrado pelo
  administrador recebe senha temporária, com troca obrigatória. "Esqueci a senha" manda
  um link de uso único, com limite de tentativas e a mesma resposta exista ou não a
  conta.
- **Falta:** uma política só, conferida no servidor; pedir a senha atual para trocar;
  verificar o e-mail de conta nova; bloquear senha vazada, se o fornecedor oferecer;
  redefinição pelo suporte dentro do sistema.

### 16.5 Sessão e computador compartilhado — **parcial** · esforço pequeno

- **Lei:** art. 46.
- **Hoje:** a sessão se renova sozinha, para a recepção não entrar de novo a cada hora.
  Senha trocada ou acesso encerrado vale na próxima conexão, e o banco recusa na hora.
- **Falta:** bloqueio de tela por inatividade, tempo máximo de sessão, "sair de todos
  os aparelhos" e encerramento das sessões de quem sai da equipe.

### 16.6 Remover alguém da equipe — **existe** · esforço pequeno (ajuste)

- **Lei:** art. 46 — tirar o acesso de quem não precisa mais.
- **Hoje:** Equipe tem o botão de retirar o acesso de uma pessoa numa unidade
  (`app/ajustes/equipe/RemoverAcesso.tsx`; `equipe_remover_acesso` em
  `20261223_acesso`): apaga o vínculo e as permissões, passa as tarefas para
  outra pessoa e fica na trilha. A conta também pode ser desligada: conta
  desligada não lê nem grava nada, no site, na API ou na rota de arquivos. As
  consultas futuras dessa pessoa saem do Google dela.
- **Mudar:** encerrar as sessões abertas na hora (hoje o banco já recusa, mas a
  tela aberta mostra o que tinha até recarregar); o computador com o aplicativo
  guarda a cópia local (13.5).

### 16.7 Criptografia em repouso e de campo — **parcial** · esforço médio

- **Lei:** art. 46.
- **Hoje:** vale a criptografia de disco dos fornecedores, afirmada na Política e não
  verificável pelo código. Para as cópias, ver 15.1; para o desktop, 13.1.
- **Falta:** avaliar cifra de campo para CPF (com índice por hash para a busca) e para
  anamnese e evolução; mascarar CPF em listas e exportações.

### 16.8 Testes e revisão de segurança — **parcial** · esforço médio

- **Lei:** art. 46 — medidas revistas e comprovadas.
- **Hoje:** suíte de permissões, corridas entre duas pessoas e ensaio da atualização do
  banco rodam a cada envio; o histórico do que foi corrigido está em
  `docs/SEGURANCA.md`.
- **Falta:** teste de invasão externo; varredura de dependências na integração
  contínua; assinatura digital do instalador.

### 16.9 WhatsApp por automação do WhatsApp Web — **parcial** · esforço grande

- **Lei:** art. 46.
- **Hoje:** o envio usa o WhatsApp Web da própria clínica, conectado por ela, e não a
  API oficial.
- **Falta:** avaliar a API oficial para os envios automáticos; se ficar como está,
  isolar o serviço, dar a ele só o acesso de que precisa e explicar o risco à clínica.

---

## 17. Compartilhamento entre clínicas

### 17.1 O convite entre redes abre os pacientes da clínica — **parcial** · esforço médio

- **Lei:** compartilhar dado com outro agente pede base legal, transparência
  ao titular e limite ao necessário; para dado de saúde há restrição própria
  ao compartilhamento entre controladores com fim econômico (art. 11, §4º —
  conferir o enquadramento).
- **Hoje:** o administrador convida, pelo e-mail, alguém que já tem conta em outra
  rede. O convite vence em 14 dias, só o convidado aceita, e vale enquanto quem
  convidou cuida da unidade. A pessoa entra só com os módulos do convite, que valem no
  banco (2.1), nunca é administradora ali e não leva registro de uma rede para a
  outra. Equipe tem o botão de retirar o acesso (16.6), e tudo é auditado (9.2).
- **Falta:** informar o paciente; finalidade e prazo no vínculo, com renovação;
  limitar aos pacientes que a pessoa atende; marcar na trilha o acesso de convidado;
  prever isso no contrato entre as clínicas.

### 17.2 Dados pessoais da equipe — **parcial** · esforço pequeno

- **Lei:** necessidade (art. 6º, III).
- **Hoje:** o site e o aplicativo pedem da equipe só nome, cargo, nível, foto e
  conselho. Nenhuma tela grava nem mostra CPF ou endereço de profissional (1.2).
- **Falta:** o banco entregar às telas só essas colunas, assim que as versões antigas
  saírem de uso (`docs/SEGURANCA.md`, 7.3); apagar as colunas sem uso.

### 17.3 O que o convite diz a quem convida — **parcial** · esforço pequeno

- **Lei:** necessidade e segurança (art. 6º, III; art. 46).
- **Hoje:** o convite é para quem já tem conta no Ortus, e quem convidou acompanha se
  foi aceito. O e-mail do convidado precisa ser confirmado por ele.
- **Falta:** resposta única, exista ou não a conta ("se houver conta, o convite foi
  enviado"); nome da pessoa só depois do aceite; limite de tentativas.

---

## 18. Outros pontos encontrados no código

### 18.1 E-mail lembrado no navegador — **parcial** · esforço pequeno

- **Lei:** necessidade (art. 6º, III).
- **Hoje:** "Lembrar meu e-mail neste dispositivo" vem marcado, e o e-mail continua
  preenchido para a próxima pessoa que abrir o login naquele computador.
- **Mudar:** desmarcado por padrão, ou limpo ao sair.

### 18.2 Dado do paciente dentro das mensagens — **parcial** · esforço pequeno

- **Lei:** necessidade (art. 6º, III); e-mail, SMS e WhatsApp saem do
  controle da clínica.
- **Hoje:** os modelos padrão levam primeiro nome, data, hora e nome da
  clínica (`lib/configDefaults.ts:41-115`; `lib/lembretesServidor.ts:193-199`)
  — um mínimo razoável. Mas a variável `procedimento` está disponível nas
  automações de WhatsApp (`lib/whatsappAutomacoes.ts:51`;
  `services/whatsapp/server.mjs:1092`) e os modelos são livres, sem aviso
  para não pôr informação clínica. O texto enviado fica guardado com nome e
  telefone (`whatsapp_envios`, `whatsapp_agendadas`). O e-mail passa pela
  Resend e o SMS pelo Twilio (item 11).
- **Mudar:** aviso no editor de modelos; tirar `procedimento` ou marcá-lo
  como sensível; prazo para o histórico de envios (7.4).

### 18.3 Conversas de WhatsApp gravadas e enviadas à nuvem — **parcial** · esforço médio

- **Lei:** finalidade, necessidade e transparência (art. 6º; art. 9º).
- **Hoje:** no desktop, as mensagens do WhatsApp conectado ficam em
  `whatsapp_mensagens`, com texto, nome e telefone, e sobem para o Supabase como cópia
  de segurança. Lê quem tem Agenda ou Ficha do paciente naquela clínica. Na versão em
  nuvem as mensagens ficam só em memória.
- **Mudar:** decidir se o histórico precisa ir para a nuvem; guardar só conversa de
  contato que é paciente; prazo de retenção; aviso no primeiro contato; orientar a
  clínica a usar número exclusivo.

### 18.4 Dado pessoal em endereço (URL) — **parcial** · esforço pequeno

- **Lei:** art. 46 — o endereço fica no histórico do navegador e nos logs da
  hospedagem.
- **Hoje:** a regra é não levar dado de paciente no endereço da página.
- **Falta:** acabar com o que ainda leva nome, telefone ou nome de arquivo, passando
  por estado da tela, corpo da requisição ou id; não registrar a parte de consulta do
  endereço. O link da anamnese é a exceção, e vale 72 horas.

### 18.5 Página de pagamento — **existe** · corrigida em 18/11/2026

- **Lei:** não coletar dado sem finalidade (art. 6º, I e III).
- **Hoje:** Pix e cartão são digitados na página do Mercado Pago. O Ortus não pede, não
  recebe nem guarda número de cartão.
- **Mudar:** manter.

### 18.6 Exportação em massa pela tela — **parcial** · esforço pequeno

- **Lei:** art. 46 e art. 37.
- **Hoje:** "Exportar pacientes" gera um CSV com nome, CPF, RG, telefone,
  e-mail, nascimento, sexo e endereço de todas as clínicas do usuário
  (`app/configuracoes/page.tsx`), disponível a quem abre Configurações e lê
  pacientes no banco (2.1). Cada exportação fica em `audit_log`, com a
  quantidade. O download de cópia de segurança (15.1) é só do dono da
  plataforma e também fica na trilha.
- **Mudar:** restringir a administrador, pedir confirmação e alertar (10.2).

---

## O que não deu para verificar pelo código

- **Produção.** Quais migrations estão aplicadas (`npm run db:pendentes`) e o
  resultado da suíte de segurança contra o banco real.
- **Esquema real das tabelas-base**, criadas pelo painel: o que acontece com
  `agendamentos`, `despesas` e `kanban_cartoes` quando um paciente é apagado;
  se `pacientes.rg` existe (o CSV de pacientes pede essa coluna); o que há de
  fato nas colunas de CPF e endereço de `profissionais`; quantas linhas têm
  as tabelas legadas; os gatilhos de notificação criados fora das migrations.
- **Supabase:** região do projeto, plano, backup diário e recuperação a um
  ponto no tempo (e por quantos dias), criptografia em repouso, retenção de
  logs, configuração do Auth (tamanho mínimo de senha, senha vazada, segundo
  fator, duração de sessão, confirmação de e-mail, servidor de e-mail).
- **Cloudflare R2:** onde os buckets estão, se o público tem domínio aberto
  (`R2_PUBLIC_URL`), versão e logs.
- **Hospedagem:** região das funções na Vercel, retenção de logs, quem tem
  acesso ao projeto; a máquina virtual futura (região, disco cifrado, quem
  acessa); onde roda o serviço de WhatsApp em nuvem.
- **Contratos e documentos:** contrato de tratamento de dados com Supabase,
  Cloudflare, Vercel, Resend, Twilio e o provedor de pagamento;
  cláusulas-padrão; o relatório de impacto citado na Política; quem é o
  encarregado; CNPJ e endereço da Recode Systems; se as caixas
  `privacidade@` e `suporte@` existem e são lidas.
- **Ambiente de produção:** quais integrações estão ligadas (R2, Resend,
  Twilio, WhatsApp em nuvem), se o segredo do agendador está definido, quem
  são os super-admins.
- **Uso nas clínicas:** se o WhatsApp conectado é número exclusivo; se os
  computadores têm senha e disco cifrado; quantas máquinas por clínica.
- **Histórico do git:** não foi examinado.
- **Pontos de direito:** prazo e norma de guarda do prontuário odontológico;
  prazo de comunicação de incidente; se a empresa conta como agente de
  pequeno porte; base legal das mensagens de relacionamento; enquadramento
  do acesso de convidado de outra clínica; mecanismo de transferência
  internacional por fornecedor.
- **Comportamento em execução.** Nada foi rodado: nem o sistema, nem a
  restauração, nem a suíte.
- **O que estava em construção no dia da leitura:** cobrança, assinaturas e
  provedor de pagamento; `/api/saude` e o "vigia"; e-mails de convite, de
  conta e de lembrete; a publicação em máquina virtual (`deploy/oracle/`).
  Reler os itens 4.3, 7.3, 10.2 e 11 quando estabilizar.

---

## Atualização de 18/11/2026, depois do levantamento

O levantamento acima foi feito entre 01:30 e 02:10. Durante o resto da
madrugada outras frentes do lançamento criaram ou mudaram lugares onde há dado
pessoal. Nada abaixo é implementação de LGPD (esta etapa é só a lista); são os
itens novos que entram no mapa de dados e as mudanças que afetam pontos já
listados. Reler os pontos citados quando o código estabilizar.

**Dados novos a incluir no mapa (1.1) e na política (5.3):**

- `assinatura_pedidos` — compra pela página pública: nome da clínica, nome,
  e-mail e telefone de quem assina, aceite dos termos (data), resumo com
  segredo do endereço de rede de quem pediu (`origem_hash`, só para limitar
  abuso; o endereço em si não é guardado) e o identificador do pagamento no
  provedor. Nenhum dado de cartão passa pelo Ortus: Pix e cartão são digitados
  na página do Mercado Pago. Não tem prazo de guarda nem rotina de limpeza;
  compra abandonada vira `expirado`, mas a linha fica. Desde a revisão do
  pagamento, cada envio do formulário é uma compra nova (para ninguém tomar a
  compra de outra pessoa só sabendo o e-mail), então a mesma pessoa pode
  deixar várias linhas não pagas: o prazo de guarda das não pagas precisa ser
  decidido (sugestão: apagar nome e telefone das expiradas/canceladas sem
  pagamento depois de 90 dias).
- `limites_publicos` — tentativas nas rotas sem login (compra, link de acesso,
  "Esqueci a senha"): só uma chave com hash e segredo do IP ou do e-mail e a
  hora. Apagada sozinha em até 2 dias.
- "Esqueci a senha" — o e-mail digitado não é guardado; o link vai só para
  ele, e a resposta é a mesma exista ou não a conta (exceto quando a Resend
  recusa o envio, caso em que a tela diz que o e-mail não saiu).
- `pagamento_eventos` — trilha do que o provedor informou: identificador,
  estado, valor e meio do pagamento. Sem nome nem e-mail.
- `assinatura_avisos` — fila dos e-mails de cobrança: só tipo, rede, fatura e
  resultado do envio. O destinatário é calculado na hora (contato comercial
  da rede e administradores) e não é guardado.
- `relatos_suporte` — bug e sugestão enviados pela Ajuda: texto livre digitado
  pelo usuário (pode conter dado de paciente) e o nome do autor copiado. Lido
  pelo autor e pelos donos da plataforma; o e-mail de aviso aos donos leva o
  texto inteiro. Sem prazo de guarda nem limpeza; a exclusão fica na trilha
  sem o texto.
- `orcamentos` e `orcamento_itens` — orçamento do paciente: procedimentos,
  dentes, valores, validade, status, motivo da recusa (texto livre) e quem
  é o profissional e o comercial. Dado de saúde (o procedimento diz o que o
  paciente vai tratar). Lido por quem trabalha na clínica; vai junto na
  sincronização do desktop. Apagado com o paciente.
- `orcamento_contatos` — o que o comercial conversou com o paciente (texto
  livre, pode conter dado de saúde), canal, data do próximo contato e quem
  registrou. Mesma regra de acesso e de exclusão do orçamento.
- `metas_vendas` — meta de vendas do mês da clínica e de cada profissional
  (só valores). Lida por quem trabalha na clínica; só o administrador grava.
- `conversa_canais`, `conversa_mensagens` e `conversa_leituras` — chat da
  equipe da clínica: texto livre (pode conter dado de paciente), autor e hora.
  Só quem trabalha na clínica lê; os donos da plataforma NÃO leem (regra
  `user_e_membro_da_clinica`). Cada um apaga só a própria mensagem. Sem prazo
  de guarda; apagado com a clínica. Não vai para o desktop.
- `suporte_conversas`, `suporte_mensagens` e `suporte_presenca` — conversa da
  clínica com o suporte da Ortus: texto livre (pode conter dado de paciente) e
  nome de quem escreveu. Lida pela clínica e pelos donos da plataforma. O
  e-mail de aviso aos donos NÃO leva o texto, só a clínica e o link. A
  presença guarda só quem da Ortus estava com o painel aberto e quando. Sem
  prazo de guarda; apagado com a clínica.
- `chamadas` e `chamadas_senhas` — chamada na TV da sala de espera: nome
  curto do paciente (primeiro nome e inicial, montado pelo banco) ou só a
  senha, o local e a hora. A TV (sem login, pelo link) recebe só isso, das
  últimas 12 horas. Sem prazo de guarda ainda: a mudar (limpeza diária).
- `chamadas_tv` — links das TVs: só o hash do token, o nome da TV e quem
  criou. Só o administrador da clínica vê. Revogado não volta.
- `plataforma_integracoes` — credenciais da plataforma (Client ID do Google e
  o segredo cifrado no servidor com `ORTUS_CHAVE_CIFRA`, AES-256-GCM).
  Nenhum acesso pela API; a tela de Integrações (só os donos) mostra os 4
  últimos caracteres do segredo.
- `google_conexoes` — a agenda do Google de cada profissional: e-mail da conta
  Google, token de renovação cifrado e preferências. Só o servidor lê; o
  profissional vê o e-mail e o estado (`google_minha_conexao`). "Desligar"
  revoga o token no Google e apaga a linha.
- `google_oauth_estados` — hash do "state" do OAuth, por 10 minutos, usado uma
  vez.
- `google_fila` e `google_eventos` — fila e estado do envio (ids, estado e o
  erro técnico). A clínica lê o estado para o aviso da agenda.
- `google_bloqueios` — horários ocupados lidos da agenda do profissional: só
  início e fim, sem título, descrição nem participantes. Somem ao desligar a
  opção ou a conexão.
- `falhas_servidor` — erro do servidor com o texto passado por
  `limparTexto` (troca JWT, chave, e-mail, CPF, CNPJ, telefone, UUID e URL de
  banco por marcadores). Limpa sozinha depois de 30 dias (vigia da operação).
- `rotinas_execucoes` e `alertas_operacao` — batimento das rotinas e alertas,
  só contagens. `rotinas_execucoes` limpa depois de 90 dias.
- `convites_equipe.aceite_hash` — resumo (SHA-256) da chave do link do
  e-mail do convite; a chave não é guardada.
- `redes` — colunas novas de assinatura (estado, datas de dívida, bloqueio e
  cancelamento, motivo do cancelamento). O contato comercial da rede passa a
  receber os e-mails de cobrança.

**Mudanças que afetam pontos da lista:**

- 2.4 e 4.4 (foto de perfil do paciente aberta por URL): em correção nesta
  mesma madrugada — a foto de paciente passa para leitura autenticada. Reler.
- 5.4 (afirmações sem sustentação): a página `/checkout` deixou de pedir
  número e CVV de cartão (agora leva à página do Mercado Pago), e `/cadastro`
  redireciona para ela. Os textos de Termos e Política continuam citando
  "Stripe", backup duas vezes ao dia e a Vercel: não foram mexidos.
- 7.x e 15.x (exclusão e backup): a limpeza do banco para o lançamento
  (`scripts/clean-db.mjs`) e a limpeza de arquivos órfãos
  (`scripts/limpar-orfaos.mjs`) apagam de verdade, mas só quando rodadas à mão
  com confirmação; não são o caminho de eliminação pedido pelo titular.
- Modo de consulta: clínica com assinatura vencida há mais de 7 dias continua
  lendo tudo, mas não grava; nenhum dado é apagado por falta de pagamento.
  Isso entra na Política (o que acontece com os dados quando a assinatura
  vence ou é cancelada) — hoje o texto não fala disso.

---

## Atualização de 23/12/2026

Mudanças no servidor, na cobrança, nas cópias de segurança e no acesso que
mexem em pontos desta lista. Os itens citados já foram corrigidos no corpo do
documento.

**Dados novos no mapa (1.1):**

- `backup_partes` — a lista das partes de cada cópia de segurança (tabela,
  número de linhas, endereço no R2 e resumo). Sem o R2, e durante uma
  devolução, guarda também as próprias linhas, de todas as clínicas. Só o
  servidor lê. Sai junto com a cópia, em até 30 dias.
- `backups/<id>/…` no bucket privado do R2 — as linhas de todas as tabelas,
  comprimidas, sem cifra própria. Mesmo prazo.
- `envios/<usuário>/…` no bucket privado — área de espera: a foto ou o
  documento sobe para cá, é conferido e só então vai para o lugar definitivo.
  Nenhuma rota abre esse endereço. Envio abandonado sai depois de 10 minutos,
  quando alguém envia outro arquivo.
- `alertas_operacao` — passa a ter alerta de pagamento a conferir, compra sem
  conta e link de acesso que não saiu: só o número do pagamento no provedor ou
  o identificador da compra, sem nome, e-mail nem telefone.
- cookie `ortus_google_estado` — 10 minutos, só do servidor, para a volta do
  consentimento do Google valer apenas no navegador que começou. Não guarda
  dado da pessoa.

**O que mudou nos pontos da lista:**

- 2.1 e 16.6: a permissão por módulo e a retirada de acesso valem no banco, no
  armazenamento e na rota de arquivos.
- 4.3: a clínica liga e desliga o lembrete de cada canal. Continua faltando a
  escolha de cada paciente.
- 5.4 e 11.1: Termos e Política foram corrigidos na cópia de segurança (uma por
  dia, 30 dias), no modo de consulta depois de 7 dias, no pagamento pelo Mercado
  Pago e na lista de fornecedores. **Falta o dono aprovar e avisar os clientes
  com 15 dias de antecedência**, como os próprios Termos prometem.
- 5.4, ainda sem sustentação: exclusão definitiva 90 dias depois do
  cancelamento, "Exportar Prontuário (LGPD)" como exportação integral, logs com
  IP, autenticação em dois fatores, relatório de impacto e servidores nos
  Estados Unidos.
- 9.1, 13.3 e 13.8: no aplicativo de computador, a trilha e os arquivos sobem
  para o site, e os dados de uma clínica saem do computador de quem perde o
  acesso a ela.
- 15.x: a cópia passou a ser diária, fora do banco e com prazo; trazer de volta
  deixou de apagar o que existe.
- Google Agenda: quem sai da clínica ou tem a conta desligada perde os eventos
  futuros na própria agenda. Quem desliga a conexão fica com os eventos que já
  estavam lá (a tela avisa); ao ligar de novo, saem os das consultas que
  deixaram de valer.

---

## Atualização de 24/12/2026

Este documento é público. Nos pontos de segurança ainda abertos saíram o arquivo, a
linha e o detalhe; ficaram a regra e o que falta decidir ou fazer. Aproveitou-se para
corrigir o que já não era verdade.

- **2.1 passou de "existe" para "parcial"**: falta levar a ficha clínica para um
  registro próprio, com a regra de módulo dos outros registros do prontuário. Está em
  `docs/SEGURANCA.md`, 7.3.
- **12.2, 12.3 e 18.5 passaram a "existe"**: a ficha clínica não fica mais no
  navegador, sair limpa o que era da sessão, e o cartão é digitado só na página do
  provedor.
- 6.1: a exportação do paciente traz também evoluções, consultas, débitos, orçamentos e
  próteses. Continua sem os arquivos.
- 6.2, 7.1 e 9.1: evolução, anamnese e documento emitido não se apagam; valor recebido que é
  corrigido ou excluído fica na trilha.
- 16.1 e 17.1: registro não sai da rede em que nasceu, e convite vale enquanto quem
  convidou cuida da unidade.
- 17.2: o site e o aplicativo pedem só as colunas da equipe que usam. Falta fechar as
  outras no banco.

**Dado novo no mapa (1.1):** `lembretes_agenda.lote`, o resumo do lote de e-mails em
que o lembrete saiu. É um código, sem nome nem endereço, e só o servidor lê.
