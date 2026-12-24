/**
 * Conteúdo da Ajuda: o guia técnico (o manual) e a lista de tutoriais em vídeo.
 *
 * O guia descreve o que as telas fazem hoje. Quem mudar um botão, um limite ou
 * uma regra em outra parte do sistema corrige o texto aqui na mesma entrega.
 *
 * Marcação do texto: **negrito** para nome de tela, botão ou campo.
 */

import { WHATSAPP_ATIVO } from '@/lib/whatsappCliente';

export type BlocoGuia =
  | { tipo: 'texto'; texto: string }
  | { tipo: 'passos'; itens: string[] }
  | { tipo: 'lista'; itens: string[] }
  | { tipo: 'aviso'; texto: string };

export type SecaoGuia = {
  titulo: string;
  blocos: BlocoGuia[];
};

export type TopicoGuia = {
  id: string;
  grupo: string;
  titulo: string;
  resumo: string;
  /** Caminho no menu. Fica de fora quando a tela ainda não existe no sistema. */
  onde?: string;
  secoes: SecaoGuia[];
  /** Ids de outros assuntos que completam este. */
  relacionados?: string[];
  /** Termos que a pessoa digita na busca e que não aparecem no texto. */
  palavras?: string;
};

export type TopicoTutorial = {
  id: string;
  grupo: string;
  titulo: string;
  /** Id do vídeo no YouTube. Só entra vídeo gravado pela equipe do Ortus. */
  videoId: string;
};

const texto = (valor: string): BlocoGuia => ({ tipo: 'texto', texto: valor });
const passos = (...itens: string[]): BlocoGuia => ({ tipo: 'passos', itens });
const lista = (...itens: string[]): BlocoGuia => ({ tipo: 'lista', itens });
const aviso = (valor: string): BlocoGuia => ({ tipo: 'aviso', texto: valor });

const TODOS_OS_TOPICOS: TopicoGuia[] = [
  {
    id: 'acesso',
    grupo: 'Começar',
    titulo: 'Primeiro acesso e escolha da clínica',
    resumo: 'Você entra com e-mail e senha. No primeiro acesso, troca a senha temporária. Se trabalha em mais de uma clínica, escolhe a unidade antes de começar.',
    onde: 'Tela de entrada do Ortus, no navegador ou no aplicativo de computador.',
    palavras: 'login logar entrar senha provisória unidade filial trocar de clínica logout deslogar termos link de acesso assinei tela não abre sem permissão bloqueada negado desativado',
    secoes: [
      {
        titulo: 'Entrar',
        blocos: [
          passos(
            'Abra o Ortus no navegador ou no aplicativo de computador.',
            'Digite o e-mail e a senha que a clínica passou para você.',
            '**Lembrar meu e-mail neste dispositivo** já vem marcado. Se outras pessoas usam o aparelho, desmarque.',
            'Toque em **Entrar**.',
          ),
          texto('Esqueceu a senha? Toque em **Esqueci a senha**, embaixo do campo de senha, e informe o seu e-mail: chega um link para criar uma senha nova. Vale o link mais recente, uma vez só. No aplicativo de computador esse atalho não aparece: peça o link pelo site ou fale com o suporte do Ortus.'),
        ],
      },
      {
        titulo: 'Quem acabou de assinar',
        blocos: [
          texto('Depois do pagamento confirmado, o Ortus cria a clínica e envia um link de acesso para o e-mail da assinatura. Se o Mercado Pago deixar o pagamento em análise, isso pode levar até dois dias úteis: não pague de novo.'),
          passos(
            'Abra o link do e-mail. Aparece a tela **Confirmar e-mail e criar a senha**.',
            'Toque em **Continuar**.',
            'Defina a sua senha na tela seguinte, como na troca de senha descrita abaixo.',
          ),
          texto('O link expira e só funciona uma vez. Se ele não valer mais, toque em **Enviar novo link**: o novo vai para o mesmo e-mail.'),
        ],
      },
      {
        titulo: 'Trocar a senha temporária',
        blocos: [
          texto('Quem é cadastrado pela clínica recebe uma senha temporária. Na primeira entrada, o Ortus abre a tela **Defina sua nova senha** e não libera o restante do sistema antes da troca.'),
          passos(
            'Digite a nova senha: pelo menos 8 caracteres, com letras e números.',
            'Repita a senha em **Confirmar senha**.',
            'Marque que leu os **Termos de Uso** e a **Política de Privacidade**.',
            'Toque em **Salvar nova senha**.',
          ),
          texto('A senha temporária deixa de valer assim que a nova é salva.'),
        ],
      },
      {
        titulo: 'Escolher a clínica',
        blocos: [
          texto('Se a sua conta está em uma clínica só, o Ortus abre direto nela. Com mais de uma, aparece a tela de escolha da unidade. Se ainda não está em nenhuma, a tela leva aos seus convites.'),
          lista(
            'Toque no nome da unidade para trabalhar nela.',
            '**Todas as clínicas** aparece para quem tem mais de uma unidade. Soma as unidades em uma visão só, serve para consultar e mostra apenas as telas que você pode abrir em todas elas. Para lançar no Financeiro, usar o WhatsApp, mudar as Configurações, falar com o suporte ou abrir Laboratório, Conversas e Tratamentos, escolha uma unidade.',
          ),
          texto('Para trocar depois, use o seletor de unidade: no computador ele fica no alto do menu lateral; no celular, no topo da tela. Ele mostra o nome da unidade em uso.'),
        ],
      },
      {
        titulo: 'Quando uma tela não abre',
        blocos: [
          texto('O menu mostra só o que está liberado para você na unidade escolhida. Se um endereço salvo leva a uma tela que não está liberada, o Ortus volta para a **Visão geral** e diz por quê.'),
          texto('Quem administra a clínica libera a tela em **Equipe**. O menu acompanha em até 5 minutos; para ver na hora, recarregue a página. No aplicativo de computador, recarregue com Ctrl+R.'),
          texto('Se aparecer **Seu acesso está desativado**, fale com quem administra a clínica. Depois que o acesso voltar, toque em **Tentar de novo**.'),
        ],
      },
      {
        titulo: 'Sair',
        blocos: [
          texto('Abra **Meu perfil** e toque em **Sair** (no celular, **Sair da conta**, no fim da tela). Você sai só neste aparelho.'),
        ],
      },
    ],
    relacionados: ['perfil', 'equipe', 'visao', 'assinatura'],
  },
  {
    id: 'visao',
    grupo: 'Começar',
    titulo: 'Visão geral',
    resumo: 'A tela de abertura. Mostra quem está em atendimento, a linha do dia, as tarefas com prazo e uma calculadora de taxas.',
    onde: 'Menu **Visão Geral**. No celular, o ícone de casa na barra de baixo.',
    palavras: 'dashboard início painel resumo hoje pesquisar atalho maquininha cobrar pagamento música',
    secoes: [
      {
        titulo: 'O atendimento de agora',
        blocos: [
          texto('O cartão do alto mostra o paciente em atendimento. Se não há consulta em andamento, mostra a próxima do dia.'),
          texto('A consulta entra em atendimento sozinha, na hora marcada. O cartão fica na mais antiga ainda aberta do dia: conclua, ou marque falta ou cancelamento na Agenda, para ele passar à próxima.'),
          lista(
            '**Concluir** pergunta o que aconteceu com o valor: **Recebido agora** (todo ou em parte) ou **Ficou em aberto**. Se ele já foi cobrado, aparece também **Já está no orçamento aprovado** ou **Já está em Débitos**. Consulta sem valor só pede a confirmação.',
            '**Ficha** abre o resumo do paciente: telefone, alergias, saldo em aberto, próxima consulta e próteses. De lá, **Abrir prontuário** leva à ficha completa.',
            'Um traço no lugar das alergias não quer dizer que o paciente não tem alergia: o seu acesso não inclui a ficha ou a leitura falhou.',
            '**Chamar** põe o paciente na TV da sala de espera (veja o assunto **Chamada na TV**).',
            'Sem consulta em andamento, **Ver agenda** leva à Agenda.',
          ),
        ],
      },
      {
        titulo: 'Calendário e linha do dia',
        blocos: [
          texto('O calendário marca com um ponto os dias que têm consulta. Toque em um dia para ver a **Linha do dia**, com horário, paciente e procedimento de cada consulta.'),
          texto('Toque em uma consulta para abrir os detalhes: procedimento, status, telefone, valor, última visita, valor em aberto e alergias. Dali você abre a **Ficha** e o **WhatsApp** do paciente, conclui a consulta que já começou e, se houver valor em aberto, toca em **Receber** sem sair da tela.'),
          texto(WHATSAPP_ATIVO
            ? 'Com o WhatsApp da clínica conectado, o **WhatsApp** daqui abre a conversa dentro do Ortus. Sem ele, abre no próprio aparelho, e a mensagem sai pelo número desse aparelho. Ela vem só com a saudação: complete antes de enviar.'
            : 'Aqui o **WhatsApp** abre no próprio aparelho, só com a saudação: a conversa sai pelo número desse aparelho, não pelo da clínica.'),
          texto('Quem não atende (recepção, financeiro, gestão) vê a agenda de todos os profissionais da clínica, com o nome de cada um. Quem atende vê só a sua. O administrador vê todas.'),
          texto('**Novo agendamento** marca uma consulta sem sair da tela. O botão de setas ao lado atualiza os dados.'),
        ],
      },
      {
        titulo: 'Consultas do dia e tarefas',
        blocos: [
          texto('**Consultas do dia** mostra quantas consultas do dia escolhido já foram concluídas.'),
          texto('**Tarefas** lista as atrasadas, as que vencem hoje e as próximas. Toque no círculo para concluir uma tarefa. **Ver todas** abre a tela de Tarefas. No aplicativo de computador, esse espaço é do tocador de música.'),
        ],
      },
      {
        titulo: 'Calculadora de taxas',
        blocos: [
          texto('Digite um valor e escolha o grupo: **PIX e débito** ou o crédito de cada bandeira que a clínica cadastrou. Para cada forma de pagamento, a tabela mostra a parcela, quanto você recebe e quanto cobrar para receber o valor cheio.'),
          texto('As taxas vêm de **Configurações > Taxas**. Em **Todas as clínicas** valem as da primeira unidade, com o nome dela na tela.'),
        ],
      },
      {
        titulo: 'Busca e atalhos',
        blocos: [
          lista(
            'No computador, os botões do alto abrem **Mensagens e notificações**, **Configurações** (para quem tem esse acesso) e a busca. A busca também abre com Ctrl+K.',
            'No celular, abra o menu (ícone de três linhas) e toque em **Pesquisar paciente, tela ou ação**.',
            'A busca acha pacientes por nome, com ou sem acento, telefone ou CPF.',
            'Ela também traz atalhos, conforme o seu acesso: **Novo agendamento**, **Novo paciente**, **Orçamentos e funil**, **Pacientes com débito** e **Sem consulta há 30 dias**.',
          ),
        ],
      },
    ],
    relacionados: ['agenda', 'tarefas', 'chamada-tv', 'configuracoes'],
  },
  {
    id: 'agenda',
    grupo: 'Atendimento',
    titulo: 'Agenda',
    resumo: 'Mostra as consultas por dia, semana, mês, lista ou profissional. É onde você marca, remarca, conclui e cancela.',
    onde: 'Menu **Agenda**.',
    palavras: 'consulta marcar agendar remarcar desmarcar apagar horário encaixe calendário lembrete 24h confirmação fiado cobrar',
    secoes: [
      {
        titulo: 'Escolher a visão',
        blocos: [
          lista(
            '**Dia**: grade por hora do dia escolhido.',
            '**Semana**: grade dos sete dias. No celular, vira uma lista por dia.',
            '**Mês**: calendário com as consultas de cada dia. No celular, cada dia mostra pontos, e tocar no dia abre a visão Dia.',
            '**Lista**: as consultas do mês, em ordem de data.',
            '**Profissionais**: uma coluna por profissional, no dia escolhido. No celular, um bloco por profissional.',
          ),
          texto('No celular, as visões são ícones, nesta ordem: Dia, Semana, Mês, Lista e Profissionais.'),
          texto('As setas mudam o período e **Hoje** volta para a data atual. Nas grades, a linha vermelha marca a hora atual.'),
          texto('Quem atende vê só a própria agenda. Recepção, gestão, financeiro e quem administra veem a de todos os profissionais.'),
          texto('A agenda se atualiza sozinha. No site, se a internet cair por alguns minutos, uma faixa diz de que horas é o que está na tela. No aplicativo de computador, a agenda continua com a cópia do computador.'),
        ],
      },
      {
        titulo: 'Marcar uma consulta',
        blocos: [
          passos(
            'Toque em **Novo agendamento** (no celular, **Novo**) ou em um horário da grade.',
            'Escolha o **Paciente**, a **Data**, a **Hora** e o **Procedimento**. A **Clínica** já vem preenchida: é a unidade do menu, mesmo quando o cadastro do paciente é de outra unidade da rede. Em **Todas as clínicas**, é a do paciente. Se o paciente ainda não tem cadastro, **Novo**, ao lado do campo, abre o cadastro. Se o procedimento não está na lista, escreva o nome e siga: ele vale do mesmo jeito.',
            'O **Profissional** é opcional. Recepção, gestão e quem administra marcam para qualquer profissional. Quem atende marca na própria agenda, e quem foi convidado de outra clínica também.',
            'Confira **Duração**, **Valor** e **Desconto**. O valor vem da tabela de tratamentos, conforme o plano do paciente. Se você escrever outro, ele fica, e **Usar este valor** volta ao da tabela.',
            'Toque em **Salvar**.',
          ),
          aviso('Com o **Profissional** escolhido, o Ortus avisa se o horário já está ocupado, está fora do expediente dele ou cai em cima de um compromisso do Google. No aviso, **Encaixar mesmo assim** marca; **Escolher outro horário** volta à janela com tudo preenchido. Com **Qualquer um**, nada é conferido.'),
          texto('Procedimento que já está em um orçamento aprovado ou em Débitos fica em R$ 0,00 para não ser cobrado duas vezes. **Cobrar mesmo assim** muda isso. Se uma consulta desse tratamento já foi atendida, a próxima começa cobrando. É outra sessão dele? Toque em **Deixar em R$ 0,00**. Quando o orçamento é de outra unidade, o Ortus não sabe se o procedimento já foi feito lá: confira antes de salvar.'),
          texto('Tocou fora da janela com algo preenchido, ou usou o Voltar do celular? O Ortus pergunta antes de fechar. O **X** e o **Cancelar** fecham sem perguntar. Vale também para as outras janelas do sistema.'),
        ],
      },
      {
        titulo: 'Alterar, concluir ou cancelar',
        blocos: [
          texto('Toque na consulta para abrir **Editar agendamento**.'),
          lista(
            'Mude data, hora, procedimento ou valor e salve.',
            'Para concluir, toque em **Concluir atendimento**: o Ortus pergunta se o valor foi recebido ou ficou em aberto.',
            'Quem tem a Agenda, mas não a ficha, os orçamentos nem o Financeiro, só registra a consulta recebida inteira. Recebeu uma parte? Escolha **Ficou em aberto** e avise quem cuida do dinheiro.',
            'Em **Situação**, escolha **Faltou** ou **Cancelado** e toque em **Salvar**: o horário fica livre. A consulta cancelada continua na agenda, riscada. Quem faltou ou cancelou e não remarcou aparece nas **Oportunidades** de Orçamentos.',
            '**Excluir** apaga a consulta, depois de confirmar. Se ela já foi concluída, o valor sai do caixa junto. Para só desmarcar, use **Cancelado**.',
            'Consulta concluída tem o valor travado. Para corrigir, desfaça o recebimento no Financeiro ou mude a situação para **Agendado**, que tira o valor do caixa.',
          ),
          texto('**Fiado** é o atendimento feito com pagamento em aberto. Ele sai de fiado quando o valor é recebido: no botão **Receber** da própria consulta, na Visão geral, na aba Débitos do prontuário ou em **Financeiro > A receber**.'),
          aviso('Se o valor da consulta está em Débitos, ela não muda de situação nem pode ser excluída. Se já houve recebimento, desfaça no **Extrato** do Financeiro; depois cancele a cobrança em Débitos. Sem acesso ao Financeiro, peça a quem administra a clínica.'),
        ],
      },
      {
        titulo: 'Achar uma consulta',
        blocos: [
          texto('Use a busca por paciente ou procedimento e os filtros **Status** e **Profissional**. O X vermelho limpa os filtros. No celular, a busca e os filtros abrem pelo botão de ajustes, no alto da tela.'),
          texto('A busca e os filtros valem só para o período que está na tela. Para achar uma consulta de outro mês, mude o período ou abra o **Histórico** do prontuário.'),
          texto('**Paciente de outra unidade** no lugar do nome quer dizer que o cadastro dele está em uma unidade da rede em que você não entra.'),
        ],
      },
      {
        titulo: 'Lembretes',
        blocos: [
          texto('Quando há consultas marcadas para amanhã sem lembrete, a Agenda mostra o quadro **Lembretes 24h**. Abra o quadro e, em cada paciente, escolha **WhatsApp**, **E-mail** ou **SMS**. O Ortus abre a mensagem pronta, com o modelo da clínica, para você conferir e enviar. Quem não abre a tela WhatsApp do Ortus usa o WhatsApp do próprio aparelho. Quem vê só a própria agenda vê só os próprios lembretes.'),
          texto('**E-mail** e **SMS** abrem o programa do próprio aparelho, e é lá que você envia. No navegador do computador, o SMS pode não abrir: use o celular. O aplicativo de computador não tem o botão SMS.'),
          aviso('Abrir a mensagem não conta como enviado. Na volta, o Ortus pergunta **Mandou o lembrete?** Com **Sim, mandei**, o paciente sai da lista e o lembrete automático daquele canal não sai mais para essa consulta. Com **Ainda não**, os botões voltam.'),
          texto('Os lembretes automáticos são configurados em outros lugares:'),
          lista(
            WHATSAPP_ATIVO
              ? 'Por WhatsApp: ligue **Lembrete da consulta** em **WhatsApp > Automáticas**. Só saem com o WhatsApp da clínica conectado.'
              : 'Por WhatsApp: só pelo aplicativo de computador, que tem a aba **WhatsApp**. Nele, ligue **Lembrete da consulta** em **WhatsApp > Automáticas**. Os lembretes saem com o aplicativo aberto e o WhatsApp da clínica conectado.',
            'Por e-mail e SMS: já vêm ligados, e o administrador liga e desliga em **Configurações > Comunicação**. Saem na véspera, a partir das 10h (horário de Brasília), com os modelos **Lembrete 24h (e-mail)** e **Lembrete 24h (SMS)**. Consulta remarcada recebe outro. Quem é marcado depois das 16h para o dia seguinte pode não receber. Se embaixo da chave aparecer "O Ortus ainda não envia por este canal", nada sai por ali: fale com o suporte.',
          ),
          texto('O lembrete automático diz a hora pelo fuso da clínica. Se o relógio do seu aparelho não bate com ele, a Agenda avisa quem administra: toque em **Acertar o fuso**.'),
        ],
      },
    ],
    relacionados: ['equipe', 'whatsapp', 'tratamentos', 'prontuario', 'google-agenda', 'financeiro'],
  },
  {
    id: 'pacientes',
    grupo: 'Atendimento',
    titulo: 'Pacientes',
    resumo: 'A lista de pacientes da clínica: busca, filtros, cadastro e atalhos para agendar ou abrir o prontuário.',
    onde: 'Menu **Pacientes**. No celular, o ícone de pessoas na barra de baixo.',
    palavras: 'cadastro cadastrar cliente ficha cpf telefone responsável menor filtro retorno convênio apagar duplicado',
    secoes: [
      {
        titulo: 'Achar um paciente',
        blocos: [
          texto('Digite nome, com ou sem acento, CPF ou telefone na busca. A lista mostra 50 por vez: **Mostrar mais** traz os seguintes, e a busca procura em todos.'),
          texto('**Filtros** abre mais opções: **Clínica**, **Status** (ativo, agendado ou novo), **Sem consulta há** (de 30 dias a 1 ano), **Procedimento pendente** e **Com débito**. **Limpar** desfaz os filtros.'),
          texto('**Com débito** junta consultas e contas em aberto. **Sem consulta há** conta a partir do último atendimento e inclui quem nunca foi atendido.'),
          texto('No **Status**, **Agendado** tem consulta marcada pela frente, **Novo** nunca teve consulta na agenda e **Ativo** são os outros.'),
          texto('Os dois botões ao lado trocam entre lista e grade. Toque no paciente para abrir o prontuário.'),
        ],
      },
      {
        titulo: 'Cadastrar',
        blocos: [
          passos(
            'Toque em **Novo paciente**.',
            'Preencha nome, sexo e clínica.',
            'Informe o endereço: CEP, rua, número, bairro, cidade e UF. Ao digitar o CEP, o Ortus preenche rua, bairro, cidade e UF; o número é com você. Se não tem número, escreva S/N. Sem internet, preencha à mão.',
            'Nascimento, CPF, WhatsApp e plano são opcionais.',
            'Toque em **Cadastrar**.',
          ),
          lista(
            'Para menor de 18 anos, o Ortus exige o responsável: nome, parentesco e telefone.',
            'Se o CPF ou o nome já existe na clínica, ou em outra unidade da rede em que você entra, o Ortus avisa antes de gravar e diz onde. Confira e, se for outra pessoa, use **Cadastrar mesmo assim**.',
            'A foto é opcional: JPG, PNG ou WebP, com até 8 MB. A imagem é recortada e reduzida antes de ser enviada.',
          ),
          texto('O Ortus não tem botão para excluir paciente. Se um cadastro ficou em dobro, escolha um e use só ele.'),
        ],
      },
      {
        titulo: 'Atalhos',
        blocos: [
          texto(`Na lista do computador e na grade, cada paciente tem três atalhos: o **WhatsApp**, que abre a conversa com ele ${WHATSAPP_ATIVO ? 'dentro do Ortus' : 'no WhatsApp do próprio aparelho, com a mensagem pronta'}, **Agendar consulta** e **Nova prótese** (na grade do celular, **Agendar** e **Prótese**). A mensagem do WhatsApp vem só com a saudação: complete antes de enviar.`),
        ],
      },
    ],
    relacionados: ['prontuario', 'agenda', 'laboratorio'],
  },
  {
    id: 'prontuario',
    grupo: 'Atendimento',
    titulo: 'Prontuário',
    resumo: 'Tudo de um paciente em um lugar: dados, anamnese, odontograma, tratamentos, documentos, débitos, harmonização e histórico.',
    onde: 'Menu **Pacientes** e, depois, o paciente.',
    palavras: 'ficha clínica dente dentes cárie evolução receita atestado contrato anexo anexar recebimento pagar parcelar harmonização orofacial toxina link público questionário lgpd exportar alergia complementar corrigir apagar reimprimir segunda via',
    secoes: [
      {
        titulo: 'Como o prontuário se divide',
        blocos: [
          texto('As seções são **Dados**, **Anamnese**, **Odontograma**, **Tratamentos**, **Documentos**, **Débitos**, **HOF** e **Histórico**.'),
          texto('No alto ficam as alergias e as condições do paciente, os botões de contato (**WhatsApp**, **E-mail** e **SMS**) e **LGPD**, que baixa o cadastro e o prontuário em um arquivo, para entregar ao paciente. Esse arquivo é técnico (.json) e leva só a lista de documentos e fotos. Baixe os arquivos à parte, em **Documentos**.'),
          texto('Embaixo do nome aparece **Salvando…** e depois **Salvo às**, com a hora. Se aparecer **Não salvou**, toque para tentar de novo: o Ortus também tenta sozinho.'),
          texto('Esse aviso vale para o odontograma, a ficha médica, os medicamentos, as observações e o HOF, que salvam sozinhos. **Dados**, anamnese, evolução e tratamento só ficam gravados quando você toca no botão.'),
          texto('Saiu da ficha com uma anamnese, um documento ou um tratamento sem salvar? Abra a ficha de novo, na mesma janela: o que você escreveu volta. Fechar no **X** descarta.'),
        ],
      },
      {
        titulo: 'Dados',
        blocos: [
          texto('Mostra identificação, contato, plano e endereço. Toque em **Editar**, altere e toque em **Salvar**. Nome, sexo e endereço completo são obrigatórios. Aqui o CEP só preenche o endereço quando você toca em **Buscar**, ao lado dele.'),
          texto('Para menor de 18 anos, o responsável também é obrigatório: nome, parentesco e telefone.'),
          texto('O administrador pode passar o paciente para outra unidade da mesma rede no campo **Clínica**. Antes, remarque ou cancele as consultas marcadas dele. A equipe da unidade antiga deixa de ver a ficha. As consultas e o que já foi recebido continuam lá. O pedido de prótese também, até a entrega. O convênio é de cada unidade: ao trocar a **Clínica**, o plano volta para Particular.'),
          texto('Se ele deve na unidade antiga, o Ortus diz quanto e em quantas contas antes de confirmar. As contas em aberto vão junto, e o que for recebido depois entra no caixa da unidade nova. Os orçamentos ficam na antiga: quem entra nas duas continua vendo cada um na ficha, com o nome da unidade.'),
        ],
      },
      {
        titulo: 'Anamnese',
        blocos: [
          texto('**Nova anamnese** abre o questionário. Escolha o **Modelo** e quem preenche.'),
          lista(
            '**Profissional**: confira a **Data**, responda na tela e toque em **Salvar**. **Imprimir** põe no papel o que está na tela; em branco, serve para o paciente responder à caneta.',
            '**Paciente**: o Ortus gera um link para o paciente responder no celular dele.',
          ),
          texto('Para mandar o questionário ao paciente:'),
          passos(
            'Em **Preenchido por**, escolha **Paciente** e selecione o modelo.',
            'Toque em **Gerar link** e depois em **Copiar**.',
            'Envie o link ao paciente pelo canal que preferir.',
            'O paciente responde e toca em **Enviar anamnese**. Se faltar alguma pergunta, a página avisa antes. As respostas entram em **Anamneses salvas**.',
          ),
          aviso('O link vale 72 horas e só pode ser respondido uma vez. Ele não pede senha: quem tiver o link consegue responder, então envie só ao paciente. Gerar o link precisa de internet.'),
          texto('Com a ficha aberta, a resposta do paciente entra quando você fecha a janela do link ou abre **Emitir**, em Documentos. Ainda não apareceu? Saia da ficha e abra de novo.'),
          texto('**Corrigir** muda as respostas de uma anamnese salva. A de antes fica em **Ver versões anteriores**, com quem corrigiu. Anamnese não se apaga: **Cancelar anamnese** pede o motivo, e ela continua na lista, riscada.'),
          texto('A mesma seção guarda a **Ficha médica** (condições como diabetes ou alergia a anestésico), os **Medicamentos em uso** e as **Observações clínicas**. Nos dois primeiros, digite e pressione Enter: entra o que você escreveu. Para usar uma sugestão, toque nela, ou escolha com as setas do teclado antes do Enter. O Ortus salva sozinho.'),
          texto('Alergia registrada aqui ou respondida na anamnese aparece no alto da ficha, na Visão geral e no resumo do paciente.'),
          texto('Os modelos de questionário são criados em **Configurações > Anamnese**.'),
        ],
      },
      {
        titulo: 'Odontograma',
        blocos: [
          texto('Escolha a visão **Anatômica**, **Esquemática** ou **Texto livre**, e a arcada: **Permanentes** ou **De leite**.'),
          passos(
            'Escolha a ferramenta: **Hígido**, **Cárie**, **Restauração**, **Tratado**, **Coroa**, **Implante**, **Extração** ou **Ausente**.',
            'No computador, clique na face, no quadrado do dente: a figura do dente não marca. **Coroa**, **Implante**, **Extração** e **Ausente** valem para o dente inteiro.',
            'O Ortus salva sozinho.',
          ),
          texto('No celular, comece pelo dente: ele abre grande, com as faces e as ferramentas.'),
          texto('Marcou errado? Clique de novo na mesma face com a mesma ferramenta, ou use **Hígido**.'),
          texto('Duas pessoas podem trabalhar na mesma ficha. Se as duas mudarem o mesmo dente, o Ortus avisa.'),
          lista(
            'As marcações aparecem na lista **Marcações**, abaixo da arcada. **Cárie**, **Coroa**, **Implante** e **Extração** levam o sinal **Para tratar**. O **X** limpa o dente inteiro, sem perguntar.',
            'A coroa ou o implante já está na boca? Marque **O paciente já tem**, na lista (no celular, no dente aberto): o sinal sai, e a marcação fica como feita.',
            '**Tratar marcações** abre um novo tratamento com os dentes que têm o sinal **Para tratar**. Para tratar um dente só, toque nele na lista. No celular, o toque abre o dente, e nele está **Tratar**.',
            '**Vista 3D** mostra a arcada em três dimensões, para o paciente ver. Clicar nela não marca nada: marque no desenho.',
            '**PDF** imprime a ficha clínica com os tratamentos e o valor total, já com o desconto do orçamento.',
            '**Limpar** apaga todas as marcações, depois de confirmar.',
          ),
          texto('Em **Texto livre**, você escreve as observações e o plano de tratamento. O texto é salvo junto e sai no **PDF** quando essa visão está aberta.'),
        ],
      },
      {
        titulo: 'Tratamentos e evoluções',
        blocos: [
          texto('**Evolução clínica**: escolha a data do atendimento, escreva o que foi feito, a conduta e os próximos passos, e toque em **Registrar**. **PDF** imprime tudo.'),
          texto('Depois de registrada, a evolução não muda nem se apaga. Nos três pontos dela, use **Complementar** para acrescentar ou **Cancelar evolução**, com o motivo. A cancelada continua no prontuário, riscada.'),
          texto('**Tratamentos realizados**: toque em **Novo** para registrar um tratamento. A janela abre em branco. Para abrir já com os dentes marcados, use **Tratar marcações**, no odontograma.'),
          passos(
            'Informe o **Dente** (se houver), a **Data**, o **Procedimento**, quem vai fazer (ou quem fez), o **Status** (planejado, em andamento ou concluído) e o **Valor**. A comissão é de quem fez.',
            'Há dentes marcados no odontograma? Em **Do odontograma**, toque nos que são deste tratamento. Com o status concluído, **Atualizar o odontograma** passa a cárie desses dentes para tratado e a extração para ausente. Coroa e implante têm a própria opção, **Marcar a coroa como feita** ou **Marcar o implante como feito**: o dente sai de **Para tratar**, e a marcação continua no desenho.',
            'Quer deixar a consulta marcada? Marque **Agendar consulta na agenda**.',
            'Para mandar o valor para a aba Débitos, marque **Pagamento pendente**. A opção só aparece quando há valor e ele ainda não foi cobrado.',
            'Toque em **Salvar**. Se você marcou **Agendar consulta na agenda**, o botão é **Salvar e agendar**: a agenda abre preenchida, e você escolhe o dia e a hora.',
          ),
          texto('A soma dos tratamentos aparece no fim da lista, já com o desconto do orçamento. O lápis abre o tratamento: é ali que o planejado passa a **Concluído**. Se a consulta dele ainda está aberta na agenda, o Ortus oferece concluir junto.'),
          texto('Nos três pontos de cada tratamento ficam **Agendar consulta**, enquanto ele não está concluído, e **Excluir**. Tratamento que veio de um orçamento aprovado só sai quando a aprovação é desfeita.'),
        ],
      },
      {
        titulo: 'Documentos',
        blocos: [
          lista(
            '**Enviar** anexa um arquivo ao prontuário: JPG, PNG, WEBP, GIF, PDF, DOC, DOCX ou TXT, com até 10 MB. A imagem é guardada como veio, com todo o detalhe.',
            '**Emitir** gera **Receita**, **Atestado** ou **Contrato** (e **Outros**, como termos, se a clínica tem modelos deles). Escolha um **Modelo** ou escreva o texto, e diga **Quem assina**. A receita abre sempre em branco e mostra as alergias e os remédios em uso do paciente. Se as observações ou as evoluções falam de alergia, a frase aparece ali também. Se aparecer que não deu para conferir as alergias, pergunte ao paciente antes de prescrever.',
            'O conselho e o número de quem assina vêm do **Meu perfil** dele. Sem eles, a receita e o atestado saem só com o nome.',
            'Toque em **Imprimir**. O papel sai com o cabeçalho, a logo e o rodapé da clínica, e uma cópia fica em Documentos. Nos três pontos dela: **Reimprimir**, **Emitir de novo** ou **Cancelar documento**, com o motivo.',
            'Se o navegador bloquear a janela de impressão, libere os pop-ups do Ortus e tente de novo.',
            'Toque no nome para abrir um arquivo anexado. Os ícones ao lado baixam ou excluem.',
          ),
          aviso('No site, anexar, abrir e baixar arquivos precisa de internet. No aplicativo de computador dá para anexar sem internet: o arquivo fica guardado no computador e vai para o site quando a conexão volta.'),
          texto('Os modelos de documento são criados em **Configurações > Docs**.'),
        ],
      },
      {
        titulo: 'Débitos',
        blocos: [
          texto('Mostra o que o paciente deve: consulta em aberto, orçamento aprovado, parcela e débito lançado à mão, com o vencimento. Receita em aberto lançada direto no Financeiro não aparece aqui: ela fica em **Financeiro > A receber**.'),
          texto('Conta de outra unidade da rede aparece com o nome dela: o que você receber ali entra no caixa de lá.'),
          passos(
            'Toque em **Receber** na conta.',
            'Escolha a forma e o valor. Para dividir, toque em **Adicionar forma** (até cinco). Pode ser menos que o total: o que faltar continua em aberto.',
            'Ligue **Repassar taxas** para cobrar do paciente a taxa da maquininha.',
            'Confira a **Data do pagamento** e toque em **Receber**.',
          ),
          lista(
            'O recebimento entra no Financeiro no dia do pagamento, já sem a taxa do cartão. Não precisa lançar de novo.',
            'Recebimento desfeito volta para a lista, com quem desfez e o motivo.',
          ),
          texto('Nos três pontos de cada conta:'),
          lista(
            '**Parcelar** divide a conta em parcelas mensais. Teve entrada? Receba a entrada primeiro e parcele o que sobrar.',
            '**Editar** muda a descrição e o vencimento. O valor só muda em débito lançado à mão ou de um tratamento, enquanto está inteiro. Consulta em aberto não tem **Editar**: mude na Agenda.',
            '**Cancelar cobrança** pede o motivo e tira a conta de A receber.',
          ),
          texto('**Adicionar** lança um débito: escreva a descrição e o valor, ou marque uma consulta ou um tratamento que não foi pago. A consulta marcada ali sai do caixa e volta a ficar em aberto.'),
        ],
      },
      {
        titulo: 'HOF (harmonização orofacial)',
        blocos: [
          passos(
            'Escolha o rosto (**Feminino** ou **Masculino**) e o modo **Alterar**.',
            'Confira a data em **Sessão** antes de marcar: cada ponto entra na sessão escolhida.',
            'Escolha o procedimento, como toxina botulínica, preenchimento ou bioestimulador, e toque no ponto do rosto.',
            'Escreva a observação, que é obrigatória, e, se quiser, a **Dosagem** e o **Produto**. Toque em **Salvar**: o ponto já fica gravado na ficha.',
            'Toque em **Salvar procedimento HOF**: o Ortus oferece agendar o que foi marcado na sessão escolhida, sem sair da tela.',
          ),
          lista(
            '**Protocolos** aplica conjuntos prontos de pontos, com dose, na sessão escolhida. A dose aplicada foi outra? Toque no ponto, em **Alterar**, ou no lápis dele em **Histórico de sessões**.',
            '**Termo** gera o termo de consentimento e **PDF** imprime o mapa. Os dois levam só a sessão escolhida: confira a data em **Sessão** antes.',
            '**Limpar** apaga os pontos de todas as sessões, depois de confirmar.',
            '**Fotos da sessão**: envie as fotos frontal, de perfil e em 45°. No site, o envio precisa de internet.',
            '**Aplicação atual** avisa quando a reaplicação de um procedimento está próxima ou vencida.',
          ),
          aviso('As vistas **Demonstração** e **Frontal** são ilustrações para mostrar ao paciente. Não são o resultado clínico.'),
        ],
      },
      {
        titulo: 'Histórico',
        blocos: [
          texto('Lista os atendimentos do paciente e, ao lado, a **Linha do tempo** com as consultas e os débitos lançados e recebidos. A busca filtra por procedimento.'),
        ],
      },
    ],
    relacionados: ['pacientes', 'agenda', 'orcamentos', 'financeiro', 'configuracoes', 'arquivos'],
  },
  {
    id: 'laboratorio',
    grupo: 'Atendimento',
    titulo: 'Laboratório de próteses',
    resumo: 'Um quadro com os pedidos de prótese. Cada coluna é uma etapa, e o pedido anda de coluna em coluna até a entrega.',
    onde: 'Menu **Laboratório**, com uma unidade escolhida.',
    palavras: 'prótese protético kanban quadro etapa pedido coroa ppr protocolo checklist prova entrega',
    secoes: [
      {
        titulo: 'Como o quadro funciona',
        blocos: [
          texto('As etapas padrão são **Solicitado**, **No Laboratório**, **Em Prova Clínica**, **Aguardando Ajuste** e **Finalizado / Entregue**. A faixa **Fluxo do processo** mostra quantos pedidos há em cada etapa e leva até a coluna.'),
          lista(
            'No computador, arraste o pedido de uma coluna para outra ou use as setas do cartão.',
            'No celular, **Avançar** leva o pedido para a etapa seguinte.',
            'No menu de três pontos do pedido, **Mover para…** escolhe qualquer etapa e **Mudar status…** troca o status.',
          ),
          aviso('Um pedido só entra na etapa de entrega (**Finalizado / Entregue**, nas etapas padrão) com todas as provas marcadas. As provas são marcadas em **Editar**, no menu do pedido.'),
        ],
      },
      {
        titulo: 'Criar um pedido',
        blocos: [
          passos(
            'Toque em **Novo pedido**.',
            'Busque o paciente: a busca acha também os das suas outras unidades da rede. Se ele não existe, o Ortus oferece cadastrar com o nome digitado.',
            'Escolha a categoria (**Removível** ou **Fixa**) e o tipo, como PPR, coroa ou protocolo.',
            'Preencha os detalhes: cor do dente, cor da gengiva, posição (superior, inferior ou ambas) e observações para o laboratório.',
            'Toque em **Criar Pedido**.',
          ),
          lista(
            'O Ortus cria a lista de provas conforme o tipo. Uma PPR com grampo, por exemplo, nasce com prova do grampo e prova do dente. Trocar o tipo de um pedido refaz a lista, e as provas que já estavam marcadas se perdem.',
            'Cada coluna, menos a de entrega, também tem **Adicionar pedido**, que cria o pedido já naquela etapa.',
            'O **Status atual** (em espera, pronto no lab, pronto na clínica ou concluída) acompanha o pedido em qualquer coluna.',
            'Também dá para abrir um pedido pela lista de Pacientes, em **Nova prótese**.',
          ),
        ],
      },
      {
        titulo: 'Achar e organizar',
        blocos: [
          texto('A busca acha por paciente, tipo ou cor. Os filtros são **Período** (últimos 7, 30 ou 90 dias) e **Status**.'),
          texto('**Quadro** cria uma etapa nova, com nome, ícone, cor (só o administrador muda) e a opção de mostrar o checklist nos cartões. Ela entra antes da etapa de entrega, e a ordem não muda depois. A chave **Etapa de entrega** faz a etapa só receber pedido com todas as provas marcadas. O menu de cada coluna edita ou remove a etapa.'),
          aviso('Remover uma etapa remove também os pedidos que estão nela. O Ortus mostra quantos são antes de confirmar.'),
        ],
      },
    ],
    relacionados: ['pacientes', 'relatorios'],
  },
  {
    id: 'tarefas',
    grupo: 'Atendimento',
    titulo: 'Tarefas',
    resumo: 'Pendências da equipe com responsável, prazo e prioridade, em três status: a fazer, em andamento e concluído.',
    onde: 'Menu **Tarefas**, para quem tem acesso à Agenda.',
    palavras: 'pendência afazer lembrete interno prazo responsável prioridade kanban',
    secoes: [
      {
        titulo: 'Criar uma tarefa',
        blocos: [
          passos(
            'Toque em **Nova tarefa**.',
            'Em **Todas as clínicas**, escolha a **Clínica** da tarefa. Sem ela, a tarefa não é salva.',
            'Escreva o **Título**, que é obrigatório, e a descrição, se quiser.',
            'Escolha **Responsável**, **Data limite**, **Prioridade** e **Status**. A tarefa pode ser ligada a um **Paciente**.',
            'Toque em **Salvar**.',
          ),
        ],
      },
      {
        titulo: 'Acompanhar',
        blocos: [
          lista(
            'No computador, as tarefas ficam em três colunas. As setas do cartão avançam ou voltam o status, e o lápis abre a edição.',
            'No celular, as abas **A fazer**, **Fazendo** e **Feitas** trocam a lista. O botão escuro do cartão avança o status (**Iniciar**, **Concluir**) e o da esquerda volta. Tocar na tarefa abre a edição.',
            'Tarefa com prazo vencido aparece em vermelho.',
            'Para excluir, abra a tarefa e toque em **Excluir**. Quem abre a tela Tarefas pode excluir qualquer uma, e não dá para desfazer.',
          ),
          texto('A busca e o filtro de prioridade valem para todas as tarefas. No computador há também o filtro de status e a cor de cada coluna (ícone de conta-gotas). A cor vale só neste aparelho.'),
          texto('No site, as tarefas atrasadas e as que vencem hoje também aparecem na Visão geral.'),
          texto('O número ao lado de **Tarefas** no menu conta as atrasadas e as que vencem em até três dias, de todas as suas unidades.'),
        ],
      },
    ],
    relacionados: ['visao'],
  },
  {
    id: 'orcamentos',
    grupo: 'Atendimento',
    titulo: 'Orçamentos e funil comercial',
    resumo: 'Orçamento de cada paciente, o funil dos que estão em andamento e as oportunidades para chamar o paciente de volta.',
    onde: 'Menu **Orçamentos**, e a seção **Orçamentos** na aba de tratamentos da ficha do paciente.',
    palavras: 'orçamento proposta plano de tratamento funil comercial vendas venda aprovar desaprovar recusar parcelar entrada ligar retorno oportunidade avaliação',
    secoes: [
      {
        titulo: 'Criar um orçamento',
        blocos: [
          passos(
            'Toque em **Novo orçamento** (no menu Orçamentos ou na ficha do paciente).',
            'Escolha o **Paciente**, o **Profissional** e, se houver, a pessoa do **Comercial**.',
            'Inclua os procedimentos: escolha no catálogo ou digite outro. O preço vem de **Tratamentos** ou da tabela do convênio do paciente e pode ser ajustado. O que o convênio não cobre aparece como **Fora do convênio**.',
            'Confira o **Desconto** e a data em **Válido até** (30 dias por padrão) e toque em **Salvar**.',
          ),
          texto('O orçamento nasce como **Rascunho**. Abra-o para **Imprimir** (ou salvar em PDF) com o cabeçalho, a logo e o rodapé da clínica, **Marcar como enviado** quando mandar ao paciente, ou **Apresentado** quando você mostrar os valores e o paciente ficar de decidir (fica **Em aberto**).'),
        ],
      },
      {
        titulo: 'Aprovar ou recusar',
        blocos: [
          lista(
            '**Aprovar** cria um tratamento planejado para cada procedimento, na ficha do paciente, e lança o valor em **A receber**, de uma vez ou parcelado. A consulta marcada depois para um deles fica sem valor: cobra-se uma vez só.',
            'Teve entrada? Aprove **De uma vez**, receba a entrada em **Financeiro > A receber** (ou em Débitos, na ficha) e depois toque em **Parcelar** no que sobrar.',
            '**Recusado** pede o motivo e guarda o histórico.',
            'Quando a validade passa sem aprovação nem recusa, o orçamento fica **Expirado** e sai do funil.',
            '**Reabrir** traz de volta um orçamento recusado ou expirado, com uma validade nova. **Editar** só aparece depois disso.',
          ),
          aviso('Orçamento aprovado não pode ser editado nem excluído: ele já virou tratamento e cobrança. Se foi engano, use **Desfazer aprovação**.'),
          texto('**Desfazer aprovação** pede o motivo, cancela o que não foi pago e os tratamentos que não começaram, e diz quais consultas ficaram sem preço. O que já foi recebido continua no caixa. O orçamento fica **Recusado**: para usar de novo, toque em **Reabrir** e depois em **Aprovar**. Só o que falta é cobrado. Se o valor mudou, o tratamento que continuou na ficha e a comissão dele seguem o valor novo.'),
          texto('Tratamento que já teve consulta atendida continua na ficha, sem cobrança. Para cobrar, abra **Débitos** na ficha e toque em **Adicionar**.'),
        ],
      },
      {
        titulo: 'Funil e contato com o paciente',
        blocos: [
          texto('A aba **Funil** mostra os orçamentos em andamento em três colunas (Rascunho, Enviado, Em aberto), com telefone, valor, há quantos dias está parado e quando ligar de novo. **Só ligar hoje** filtra os que têm contato marcado para hoje ou antes.'),
          passos(
            'No cartão, toque no telefone para **Ligar** ou no balão para mandar **WhatsApp** com a mensagem pronta.',
            'Depois da conversa, volte a Orçamentos, abra o orçamento e toque em **Registrar contato**: como foi, o que foi conversado e quando ligar de novo.',
          ),
          texto('Com o orçamento aberto, e em **Oportunidades**, **Registrar contato** abre sozinho depois que você toca no telefone ou no balão (no WhatsApp do Ortus, quando você volta da conversa). Não falou com o paciente? Toque em **Cancelar**.'),
          texto('A aba **Lista** mostra todos os orçamentos do último ano, inclusive aprovados, recusados e expirados. Filtre pelo status para achar um que quer reabrir. Os mais antigos ficam na ficha do paciente.'),
        ],
      },
      {
        titulo: 'Oportunidades',
        blocos: [
          texto('A aba **Oportunidades** junta quem vale a pena chamar de volta:'),
          lista(
            '**Avaliação sem orçamento**: consulta ou avaliação atendida nos últimos 60 dias sem orçamento depois dela. O que conta como avaliação é o tratamento com a chave **Consulta ou avaliação** ligada, em **Tratamentos**. Em tratamento novo ela liga sozinha quando o nome tem "avaliação" ou "consulta". Procedimento escrito à mão segue a mesma regra.',
            '**Faltou e não remarcou** e **Cancelou e não remarcou**: o último agendamento do paciente nos últimos 90 dias foi falta ou cancelamento, e não há nada marcado à frente.',
            '**Orçamento parado**: enviado ou em aberto, sem contato há 7 dias ou com a data de ligar de novo vencida.',
          ),
          texto('Dali dá para criar o orçamento ou registrar o contato. Registrar um contato tira o paciente da lista até a data combinada para ligar de novo. Sem data, por 7 dias.'),
        ],
      },
    ],
    relacionados: ['tratamentos', 'prontuario', 'agenda', 'financeiro'],
  },
  {
    id: 'chamada-tv',
    grupo: 'Atendimento',
    titulo: 'Chamada na TV',
    resumo: 'A TV da sala de espera mostra (e fala) quem foi chamado e em qual consultório, pelo nome curto ou por senha.',
    onde: '**Configurações > Chamada na TV** (administrador), o botão **Chamar** na Agenda e na Visão geral, e o botão **Senha** na Agenda.',
    palavras: 'tv televisão painel chamada senha sala de espera recepção chamar paciente consultório guichê',
    secoes: [
      {
        titulo: 'Preparar a TV',
        blocos: [
          passos(
            'Em **Configurações > Chamada na TV**, escolha o que a TV mostra: **Nome curto** (primeiro nome e inicial do sobrenome, como "Maria S.") ou **Só a senha**.',
            'Liste os **Locais de atendimento** (consultórios, salas, guichês) e toque em **Salvar**.',
            'Em **TVs**, dê um nome e toque em **Criar link**. Copie o link: ele só aparece nessa hora.',
            'Abra o link no navegador da TV e toque em **Toque para ativar o som**. Faça isso cada vez que o link for aberto de novo, como ao religar a TV: sem o toque, ela mostra a chamada sem som.',
          ),
          aviso('Quem tiver o link vê as chamadas. Se ele vazar ou a TV for trocada, toque em **Revogar** e crie outro. O nome completo do paciente nunca aparece na TV.'),
        ],
      },
      {
        titulo: 'Chamar',
        blocos: [
          lista(
            'Na agenda, abra o agendamento de hoje e toque em **Chamar**. Na **Visão geral**, o cartão do atendimento também tem **Chamar**.',
            'Para quem chegou sem consulta, abra a Agenda com uma unidade escolhida e toque em **Senha**, no alto da tela: o Ortus gera a próxima senha do dia e chama.',
            'O número da senha nasce na hora da chamada: não dá para entregar antes e chamar depois. Em **Só a senha**, **Chamar** dá um número à consulta, e ele aparece no aviso do Ortus: diga ao paciente qual é. Chamar de novo a mesma consulta no mesmo dia repete o número.',
            'Com mais de um local cadastrado, o Ortus pergunta onde. A TV destaca a chamada, toca um aviso e, com **Falar a chamada em voz alta** ligada, fala o nome (ou a senha) e o local. Nem toda TV tem voz: nas que não têm, fica só o aviso.',
          ),
          texto('A chamada precisa de internet, inclusive no aplicativo de computador. As senhas recomeçam todo dia.'),
        ],
      },
    ],
    relacionados: ['agenda', 'configuracoes'],
  },
  {
    id: 'google-agenda',
    grupo: 'Atendimento',
    titulo: 'Google Agenda',
    resumo: 'Cada profissional liga a própria agenda do Google: as consultas dele aparecem lá, e o que ele marcar direto no Google ocupa o horário no Ortus.',
    onde: '**Meu perfil > Google Agenda** (cada profissional, com a própria conta). A agenda do Ortus avisa quando uma consulta não chegou ao Google.',
    palavras: 'google agenda calendar calendário sincronizar integração celular compromisso bloqueio horário ocupado',
    secoes: [
      {
        titulo: 'Ligar',
        blocos: [
          passos(
            'Abra **Meu perfil** e, em **Google Agenda**, toque em **Conectar Google Agenda**.',
            'Escolha a conta do Google e permita o acesso à agenda. Se o Google mostrar uma caixa para marcar, marque a da agenda. Você volta ao Perfil com a conta conectada.',
            'Pronto: as consultas já marcadas e as próximas em que você é o profissional vão para essa agenda, e as mudanças (remarcar, trocar de profissional, cancelar, excluir) seguem sozinhas. Se você sair da clínica, elas saem da sua agenda.',
          ),
          texto('No Google o evento leva só o **primeiro nome do paciente e o tipo da consulta**, como "Maria · Limpeza". Sobrenome, telefone, valores e observações não saem do Ortus.'),
          aviso('O caminho da consulta é só de ida: mudar ou apagar o evento no Google não muda nada no Ortus. Remarque e cancele sempre pelo Ortus.'),
          texto('No aplicativo de computador, essa ligação é feita pelo site, com o mesmo login: toque em **Abrir o site**.'),
        ],
      },
      {
        titulo: 'Horários ocupados',
        blocos: [
          texto('Com **"Compromissos marcados direto no Google ocupam o meu horário no Ortus"** ligado, o que você marcar no Google (fora do Ortus) aparece como ocupado e o Ortus avisa quando alguém tentar marcar por cima. Compromisso de dia inteiro marcado como ocupado também conta. O título do compromisso não vem para o Ortus. Desligue a opção para a agenda do Ortus voltar a ficar livre na hora.'),
          texto('A opção já vem ligada quando você conecta. O Ortus olha os próximos 4 meses e relê o seu Google a cada 5 minutos com a Agenda aberta no site; fora disso pode demorar mais. Compromisso marcado em cima da hora: avise a recepção.'),
        ],
      },
      {
        titulo: 'Se o Google falhar',
        blocos: [
          lista(
            'A consulta fica **salva no Ortus** do mesmo jeito. A agenda mostra a faixa "não foi enviada ao Google Agenda", e a janela da consulta mostra o aviso com **Tentar de novo**.',
            'O Ortus também tenta de novo sozinho, com espera cada vez maior, e para depois de oito tentativas. Se a faixa continuar, toque em **Tentar de novo**.',
            'Se o acesso for retirado no Google, a agenda e o seu perfil avisam. Toque em **Conectar de novo**, em **Meu perfil**: as consultas que faltaram vão, e as canceladas saem.',
          ),
          texto('Para parar, toque em **Desligar**, em **Meu perfil**. As consultas seguintes deixam de ir para o Google, e os eventos que já estão lá ficam. Se você ligar de novo, saem de lá os das consultas que foram canceladas nesse meio-tempo.'),
        ],
      },
    ],
    relacionados: ['agenda', 'perfil'],
  },
  {
    id: 'conversas',
    grupo: 'Comunicação',
    titulo: 'Conversas da equipe',
    resumo: 'Chat interno da clínica: canal Geral e outros que a clínica criar, como recepção e comercial. Mostra também como falar com o suporte do Ortus.',
    onde: 'Menu **Conversas**, com uma unidade escolhida. A conversa com o suporte fica em **Ajuda**.',
    palavras: 'chat interno recado mensagem equipe canal grupo recepção comercial colega suporte atendimento falar com o ortus dúvida problema',
    secoes: [
      {
        titulo: 'Como funciona',
        blocos: [
          lista(
            'Toda clínica tem o canal **Geral**. O administrador cria outros em **Novo** (ex.: recepção, comercial) e pode **Arquivar** os que não usa mais.',
            'Canal arquivado não volta para a lista, e a tela não tem como abrir as mensagens dele. Arquive só o que ninguém vai precisar reler.',
            'Escreva no campo de baixo e toque no botão de enviar. No computador, Enter envia e Shift+Enter quebra a linha.',
            'Mensagens novas aparecem sozinhas em poucos segundos. O número ao lado de **Conversas** no menu mostra o que ainda não foi lido. Com o menu do computador recolhido, aparece só um ponto.',
            'Cada pessoa pode apagar as próprias mensagens.',
          ),
          aviso('As conversas são só da equipe da clínica: não chegam aos pacientes (com eles, a conversa é pelo WhatsApp) nem à equipe do Ortus. Para falar com o Ortus, use a conversa com o suporte, explicada abaixo.'),
          texto('As conversas precisam de internet. No aplicativo de computador sem conexão, a tela avisa e volta quando a conexão voltar.'),
        ],
      },
      {
        titulo: 'Falar com o suporte do Ortus',
        blocos: [
          passos(
            'Com uma unidade escolhida, abra **Ajuda** no menu. A conversa com o suporte é de cada clínica.',
            'Em **Contatar o suporte**, toque em **Abrir conversa com o suporte**.',
            'Escreva a mensagem e envie. Só a sua clínica e a equipe do Ortus veem.',
          ),
          lista(
            'Quando o suporte responder, **Ajuda** ganha um sinal no menu e o botão muda para **Ver a resposta do suporte**, com um ponto vermelho.',
            'Quem escreveu também recebe um aviso em **Mensagens**.',
            'Para reler o começo de uma conversa longa, toque em **Ver mensagens anteriores**. Vale também nas conversas da equipe.',
          ),
        ],
      },
    ],
    relacionados: ['mensagens', 'whatsapp'],
  },
  {
    id: 'whatsapp',
    grupo: 'Comunicação',
    titulo: 'WhatsApp',
    resumo: 'Liga o número da clínica ao Ortus: conversas, mensagens agendadas e automações. As mensagens saem pelo número da clínica.',
    onde: 'Menu **WhatsApp**, para quem tem o módulo **Ficha do Paciente**. A aba só aparece nas instalações em que o WhatsApp do Ortus está ligado.',
    palavras: 'zap qr code escanear conectar aparelho celular dispositivo mensagem automática confirmação aniversário retorno agendar envio',
    secoes: [
      {
        titulo: 'Onde funciona',
        blocos: [
          texto('O WhatsApp do Ortus roda em um serviço que precisa ficar ligado. Esse serviço existe em dois lugares:'),
          lista(
            'no **aplicativo de computador**, que já traz o serviço. As mensagens só saem com o Ortus aberto naquele computador, com o WhatsApp conectado e com alguém logado que tenha acesso à Agenda ou à Ficha do Paciente. Pode ficar ligado em mais de um computador: cada mensagem sai uma vez só;',
            'em instalação com **servidor sempre ligado**, que o suporte configura.',
          ),
          texto('Quando você entra por um endereço que não tem nenhum dos dois, a tela avisa que o WhatsApp não funciona por aquele acesso. Ali não dá para conectar nem conversar. As abas **Automáticas**, **Agendadas** e **Histórico** continuam valendo: o que você liga ou agenda sai pelo aplicativo de computador da clínica, quando ele estiver aberto e conectado.'),
        ],
      },
      {
        titulo: 'Conectar: o que escanear',
        blocos: [
          passos(
            'Escolha a clínica no seletor de unidade. Cada clínica tem a própria conexão.',
            'Abra **WhatsApp** no menu e toque em **Gerar QR Code**. Só o administrador conecta e desconecta.',
            'No celular que tem o WhatsApp da clínica, abra o WhatsApp, entre em **Dispositivos conectados** e toque em **Conectar dispositivo**. No Android, o caminho fica no menu de três pontos; no iPhone, em Configurações. Em versões antigas, o nome é **Aparelhos conectados**.',
            'Aponte a câmera desse celular para o código que aparece no Ortus.',
            'Feita a conexão, o alto da tela mostra o nome e o número conectados.',
          ),
          aviso('Escaneie só o código que aparece dentro do Ortus, e com o celular da clínica, não o seu pessoal. O aparelho que escaneia dá ao Ortus acesso às conversas daquele número.'),
          texto('Se o Ortus está aberto no próprio celular da clínica, abra o Ortus em outro aparelho para mostrar o código: é a câmera do celular da clínica que precisa ler.'),
          texto('A conexão fica guardada. No aplicativo, ela fica no computador: fechar o Ortus não desconecta. No servidor, volta sozinha quando ele reinicia.'),
          texto('Cada computador tem a própria conexão: para usar em outro, gere o código lá também. Abra o WhatsApp do celular da clínica de vez em quando: com uns 14 dias parado, o WhatsApp encerra a conexão e pede o código de novo.'),
          texto('Se a conexão cair, o Ortus reconecta sozinho, e a tela mostra **Reconectando o WhatsApp**. O código só é pedido de novo quando o WhatsApp encerra a sessão, como ao remover o aparelho no celular.'),
          texto('**Desconectar** encerra a conexão, e as mensagens automáticas e agendadas param até você escanear de novo.'),
        ],
      },
      {
        titulo: 'Conversas',
        blocos: [
          texto('Com o WhatsApp conectado, a aba **Conversas** lista os contatos. Toque em um para ver o histórico e responder.'),
          lista(
            'O botão **+** começa uma conversa nova: procure o paciente por nome, telefone ou CPF, ou digite um número com DDD.',
            'O botão do raio, ao lado do campo de escrever, abre as **Respostas prontas**: os modelos de WhatsApp de **Configurações > Comunicação**. **Olá**, **Confirmar**, **Lembrete**, **Chegou a vez** e **Obrigado** já vêm no Ortus e não mudam; no computador, ficam acima do campo.',
            'O clipe anexa um arquivo: imagem, PDF, Word, Excel, áudio ou vídeo, com até 3 MB.',
            'Quando o contato é um paciente, **Ficha do paciente** abre o prontuário dele.',
            'O que você escreveu e não enviou fica guardado em cada conversa enquanto o Ortus estiver aberto. A lista mostra **Não enviada**.',
          ),
          texto('Os botões de WhatsApp do sistema (Visão geral, lista de pacientes, prontuário, Orçamentos e lembretes da Agenda) abrem a conversa aqui, com a mensagem já escrita para você conferir e enviar. Na lista de pacientes, no prontuário e na Visão geral, ela é só a saudação: complete antes de enviar.'),
          texto('Se o WhatsApp da clínica não estiver conectado, esses botões abrem a tela do WhatsApp, e nela está **Falar com … pelo WhatsApp deste aparelho**, já com a mensagem. O da Visão geral, nesse caso, abre direto no aparelho. Para quem não abre esta tela, e nas instalações em que o WhatsApp do Ortus está desligado, todos abrem o WhatsApp do próprio aparelho.'),
        ],
      },
      {
        titulo: 'Automáticas',
        blocos: [
          texto('São cinco automações. Cada uma tem o próprio texto e uma chave de ligar.'),
          lista(
            '**Confirmação de agendamento**: sai logo depois que a consulta é marcada na agenda.',
            '**Lembrete da consulta**: sai antes do horário marcado. O padrão é 24 horas antes.',
            '**Pós-consulta**: agradece depois que a consulta é concluída na agenda.',
            '**Aniversário**: parabeniza o paciente no dia do aniversário.',
            '**Convite de retorno**: chama quem não vem há alguns meses e não tem consulta marcada.',
          ),
          texto('Em **Horário de envio**, você define o período em que as automações podem sair. O que cair fora espera o próximo horário permitido. O lembrete só sai se ainda faltar mais de meia hora para a consulta: com lembrete de 2 horas e envio a partir das 8h, quem tem consulta às 8h não recebe.'),
          texto('O lembrete automático não sai para quem já foi avisado por WhatsApp no quadro **Lembretes 24h** da Agenda. Com a confirmação ligada, também não sai para quem marcou já dentro do prazo do lembrete: esse recebe só a confirmação.'),
          texto('Se a consulta mudar de horário depois da confirmação ou do lembrete, o paciente recebe outra mensagem, com o horário novo, uns dois minutos depois da última mudança. No **Histórico**, ela aparece como **Mudança de horário**.'),
          texto('Use as variáveis no texto (nome do paciente, nome da clínica, data e hora da consulta) e confira o resultado na **Prévia**. **Salvar automações** grava tudo.'),
          aviso('Ligar a confirmação ou o pós-consulta vale dali para a frente: não dispara para consultas antigas. O **Convite de retorno** vale para trás: assim que você liga e salva, começa a chamar quem está há mais de 6 meses sem vir, até 20 por dia. Os dois números mudam na própria automação.'),
          texto('As automáticas só saem com o WhatsApp conectado. Se uma mensagem falhar, o Ortus tenta até três vezes. Só o administrador da clínica muda as mensagens automáticas.'),
        ],
      },
      {
        titulo: 'Agendadas e Histórico',
        blocos: [
          lista(
            '**Agendadas**: escreva uma mensagem para um ou vários pacientes, ou para um número avulso, escolha data e hora no futuro e agende. Enquanto a mensagem não saiu, dá para cancelar. Se o WhatsApp estiver desconectado na hora marcada, a mensagem fica guardada e sai quando ele for conectado. Se o envio falhar, o Ortus tenta até três vezes; depois disso, use **Mandar de novo**.',
            '**Histórico**: mostra o que as automações enviaram e o que não saiu, com o motivo. O filtro **Falharam** separa essas. Quando algo não sai, a tela do WhatsApp avisa em qualquer aba.',
          ),
          aviso('Mandar mensagem para muita gente em pouco tempo pode fazer o WhatsApp bloquear o número da clínica. Prefira poucos envios por dia, para quem conhece a clínica.'),
        ],
      },
    ],
    relacionados: ['agenda', 'configuracoes', 'aplicativo', 'mensagens'],
  },
  {
    id: 'mensagens',
    grupo: 'Comunicação',
    titulo: 'Mensagens e notificações',
    resumo: 'A caixa de avisos do Ortus: mensagens para você e notificações da clínica. O convite de equipe avisa aqui, e a resposta é dada em Meu perfil. Não é canal de suporte.',
    onde: 'No computador, o sino no alto da Visão geral. No celular, **Mensagens** no menu.',
    palavras: 'aviso sino notificação convite aceitar recusar caixa de entrada link e-mail confirmar',
    secoes: [
      {
        titulo: 'O que aparece',
        blocos: [
          lista(
            '**Convites**: quando outra clínica convida você. A resposta é dada em **Meu perfil**.',
            '**Mensagens**: avisos enviados para você dentro do Ortus, como o de que o suporte respondeu.',
            '**Notificações**: avisos da clínica, como os da agenda.',
          ),
          texto('Em cada painel, **Ativas** mostra o que ainda vale, lido ou não, e **Histórico**, o que já foi lido ou venceu. O menu de três pontos marca como lida ou exclui. Marcar como lida não tira de **Ativas**: para tirar, exclua.'),
          texto('A tela abre para todas as pessoas da clínica, sem depender de módulo.'),
        ],
      },
      {
        titulo: 'Responder a um convite',
        blocos: [
          texto('O convite chega por e-mail e aparece em **Meu perfil**, em **Convites**, com quem convidou, a clínica, a rede e o cargo. O seu ícone de perfil avisa que há convite em aberto.'),
          passos(
            'Abra o e-mail do convite e toque em **Abrir o convite**. Se o Ortus pedir, entre com a conta do e-mail convidado: depois de entrar, você volta para o convite.',
            'Na tela **E-mail confirmado**, toque em **Responder ao convite**: abre o seu perfil.',
            'Em **Convites**, toque em **Aceitar** ou **Recusar**.',
          ),
          lista(
            '**Aceitar**: você passa a ver aquelas unidades no seletor de clínica, sem perder as suas.',
            '**Recusar**: nada muda nas clínicas em que você já trabalha. Para recusar, o link do e-mail não é preciso.',
          ),
          aviso('Sem abrir o link do e-mail, o Ortus não aceita o convite: o link confirma que o e-mail é seu e só funciona com a conta desse e-mail. Se o e-mail não chegou, ou se a tela disser que o link é inválido ou foi substituído, peça a quem convidou para enviar de novo. Vale só o link do e-mail mais recente.'),
          texto('O convite vale 14 dias. Depois disso ele some de **Meu perfil**, e quem convidou precisa enviar outro. Também deixa de valer se quem convidou não cuidar mais daquela unidade: peça um novo.'),
          aviso('Quem entra por convite de outra rede nunca é administrador na clínica que convidou, mesmo sendo administrador na própria.'),
        ],
      },
      {
        titulo: 'Não é suporte',
        blocos: [
          texto('Esta caixa não chega à equipe do Ortus. Para falar com o suporte, abra **Ajuda** e use **Contatar o suporte** ou **Reportar bugs ou sugerir funcionalidades**. Quando o suporte responder na conversa, o aviso chega aqui.'),
        ],
      },
    ],
    relacionados: ['perfil', 'equipe', 'conversas', 'whatsapp'],
  },
  {
    id: 'financeiro',
    grupo: 'Gestão',
    titulo: 'Financeiro',
    resumo: 'O caixa da clínica, o que está a receber de cada paciente e as comissões da equipe.',
    onde: 'Menu **Financeiro**.',
    palavras: 'caixa extrato receita despesa lançamento entrada saída fiado a receber a pagar inadimplência estornar estorno desfazer parcelar comissão csv exportar categoria taxa',
    secoes: [
      {
        titulo: 'Ler o caixa',
        blocos: [
          texto('**Caixa** mostra o período: **Entradas** (o que entrou, já sem a taxa do cartão), **Saídas** (o que foi pago), **Resultado** e **A receber** (tudo o que está em aberto, de qualquer data).'),
          texto('Vale o dia em que o dinheiro entrou ou saiu. Consulta de novembro paga em dezembro entra em dezembro.'),
          texto('As listas separam **Extrato**, **A pagar** (com as contas atrasadas) e **Cancelados** (com o motivo). Escolha **Mês** ou **Intervalo**, filtre por **Entradas** ou **Saídas** e busque por descrição, paciente ou categoria. **Filtros** abre categoria, origem, forma, profissional, paciente, taxa de cartão e faixa de valor.'),
          texto('Com **Todas as clínicas** selecionada, o caixa soma as unidades e cada linha diz de qual é. Para lançar, escolha uma unidade.'),
        ],
      },
      {
        titulo: 'A receber',
        blocos: [
          texto('**A receber** mostra quem deve, quanto venceu e o que ainda vai vencer. Toque no paciente para receber, parcelar, editar ou cancelar a cobrança. Consulta que ficou em aberto não tem vencimento: conta como vencida a partir do dia seguinte ao atendimento.'),
          texto('**Paciente de outra unidade** no lugar do nome é de quem mudou de unidade e deixou a conta nesta. Quem entra na outra unidade vê o nome e o telefone.'),
        ],
      },
      {
        titulo: 'De onde vêm os lançamentos',
        blocos: [
          lista(
            'Consulta recebida entra pelo que a clínica recebeu, no dia do pagamento.',
            'Débito e orçamento aprovado entram conforme são recebidos, parte por parte.',
            'Receitas e despesas lançadas por você aparecem com a origem **Manual**. Se a descrição ou a categoria tiver a palavra prótese, comissão ou taxa, a origem é **Prótese**, **Comissão** ou **Taxa**.',
          ),
        ],
      },
      {
        titulo: 'Lançar receita ou despesa',
        blocos: [
          passos(
            'Escolha uma clínica específica e toque em **Novo lançamento**.',
            'Marque **Receita** ou **Despesa** e preencha **Descrição**, **Situação**, **Valor** e a data.',
            'Escolha a **Forma de pagamento**. Em receita recebida no cartão, escolha também a **Taxa da maquininha**.',
            'Escolha a **Categoria** na lista ou digite uma livre, usada só nesse lançamento. O administrador também cria categorias novas ali.',
            'Toque em **Salvar**.',
          ),
          texto('Em **Situação**, **Pago** (na receita, **Recebido**) entra no caixa no dia informado. **Em aberto** fica em **A pagar** ou **A receber** até ser pago.'),
        ],
      },
      {
        titulo: 'Corrigir, cancelar e receber',
        blocos: [
          lista(
            'No **Extrato**, os três pontos de um recebimento têm **Desfazer recebimento**. Use quando ele foi registrado por engano: sai do caixa, e o valor volta para A receber. Se o dinheiro foi devolvido ao paciente, lance uma despesa.',
            'Em **A pagar**, **Marcar como paga** pergunta o dia em que a conta foi paga.',
            '**Editar** e **Cancelar lançamento** valem para o que foi lançado à mão. Corrigir a descrição, a categoria ou a data não muda o valor que entrou. Cancelar pede o motivo.',
            'Em **Cancelados**, o que foi lançado à mão pode ser trazido de volta, como estava, com **Restaurar**, ou apagado de vez com **Excluir**. Cobrança de paciente cancelada não tem **Restaurar**: se foi engano, lance o débito de novo na ficha, em **Débitos**.',
            '**CSV** baixa a lista com os filtros aplicados, para abrir em planilha.',
          ),
        ],
      },
      {
        titulo: 'Comissões',
        blocos: [
          texto('**Comissões** mostra o que cada profissional tem a receber no período escolhido, lançamento por lançamento. O que ficou sem pagar de antes aparece num aviso: toque em **Juntar na lista** para pagar junto.'),
          texto('Com uma unidade escolhida, o administrador toca em **Marcar como paga** ao lado do profissional: valem todos os lançamentos dele que estão na lista. Em seguida, pode lançar a despesa no caixa.'),
          texto('Marcou por engano? Em **Pagas**, os três pontos do lançamento têm **Voltar para "A pagar"**. Comissão que já tem um valor negativo a descontar não volta: pague o acerto ou deixe as duas como estão.'),
          texto('Se um recebimento é desfeito, a comissão dele sai da lista. Se ela já tinha sido paga, entra um valor negativo, em vermelho, para descontar.'),
          texto('As regras de cada profissional ficam em **Equipe**, na aba **Comissão**.'),
        ],
      },
      {
        titulo: 'Meta de vendas',
        blocos: [
          texto('No modo **Mês**, o cartão **Meta de vendas** mostra quanto já foi aprovado em orçamentos no mês, quanto falta para a meta e o ritmo: quanto era esperado até hoje e quanto o mês fecha se o ritmo continuar. À parte, mostra quanto **entrou no caixa** (consultas pagas, débitos recebidos e entradas manuais, pela data em que o dinheiro entrou).'),
          passos(
            'Com uma clínica escolhida no menu, o administrador toca em **Definir meta** (ou **Editar meta**).',
            'Preencha a meta da clínica e, se quiser, a de cada profissional. Campo vazio tira a meta.',
            'Toque em **Salvar**.',
          ),
          texto('**Por profissional** abre o aprovado de cada um contra a própria meta. O relatório **Metas de vendas**, em Relatórios, tem uma linha para cada mês do período: para ver os meses anteriores, escolha **Ano** ou **Intervalo**.'),
          texto('Em **Todas as clínicas**, só o aprovado das unidades que têm meta conta para ela.'),
        ],
      },
    ],
    relacionados: ['prontuario', 'relatorios', 'configuracoes', 'equipe', 'orcamentos'],
  },
  {
    id: 'relatorios',
    grupo: 'Gestão',
    titulo: 'Relatórios',
    resumo: 'Leituras prontas do movimento da clínica, em cinco grupos: dinheiro, agenda, pacientes, laboratório e comercial. Aqui você consulta: nada é lançado nem alterado.',
    onde: 'Menu **Relatórios**.',
    palavras: 'indicador faturamento inadimplência comparecimento faltas ocupação produção ticket médio comissão pdf imprimir meta conversão',
    secoes: [
      {
        titulo: 'Escolher o período',
        blocos: [
          texto('Use os atalhos **Hoje**, **7 dias**, **Mês**, **Trimestre** e **Ano**, ou **Intervalo** para datas exatas. Os atalhos são sempre do período de agora: para um mês que já passou, use **Intervalo**.'),
          texto('**Mês**, **Trimestre** e **Ano** contam a agenda até hoje e o dinheiro até o fim do mês, igual ao Financeiro.'),
          lista(
            '**Comparar**, na lista de relatórios, mostra a variação ao lado dos números. A conta é com a mesma quantidade de dias logo antes: no dia 10, **Mês** compara os 10 dias deste mês com os 10 últimos do mês passado.',
            'Nos relatórios de agenda e em Pacientes novos, dá para filtrar por profissional.',
            'Com **Todas as clínicas** selecionada, os números somam as unidades.',
          ),
        ],
      },
      {
        titulo: 'Os relatórios',
        blocos: [
          lista(
            '**Dinheiro**: Faturamento, Inadimplência, Formas de pagamento, Fluxo do caixa e Comissões.',
            '**Agenda**: Comparecimento, Ocupação, Produção por profissional, Procedimentos e Carga da agenda.',
            '**Pacientes**: Pacientes novos, Quem não volta, Particular e convênio e Planos.',
            '**Laboratório**: Próteses.',
            '**Comercial**: Funil de orçamentos e Metas de vendas.',
          ),
          texto('Toque em um relatório para abrir as tabelas. Dentro dele, **PDF** (no celular, o ícone da impressora) imprime o que está na tela, com o cabeçalho e a logo da unidade escolhida.'),
        ],
      },
      {
        titulo: 'Como ler alguns números',
        blocos: [
          lista(
            '**Faturamento** é o que entrou no caixa: a mesma conta do Financeiro.',
            '**Inadimplência** é o que já venceu e não foi pago, de qualquer data. Consulta que ficou em aberto conta a partir do dia seguinte ao atendimento.',
            '**Produção por profissional** mostra, na lista, o ticket médio: o que os pacientes pagaram dividido pelas consultas atendidas.',
            '**Ocupação** compara a duração das consultas com o horário cadastrado de cada profissional. Sem horário cadastrado, o Ortus assume 10 horas em dias úteis.',
            '**Fluxo do caixa** mostra o que entrou e saiu em cada dia (em período longo, em cada mês) e, embaixo, o que ainda vence no período e as consultas marcadas.',
            '**Formas de pagamento** conta cada parte de um pagamento dividido na forma dela. O que foi recebido sem dizer a forma aparece como **Não informada**.',
            '**Comissões** segue o período. A pagar conta pelo dia do recebimento, da conclusão do tratamento ou da aprovação do orçamento; pago, pelo dia do pagamento. Para marcar como paga, use **Financeiro > Comissões**.',
          ),
        ],
      },
    ],
    relacionados: ['financeiro', 'agenda', 'equipe', 'orcamentos'],
  },
  {
    id: 'equipe',
    grupo: 'Gestão',
    titulo: 'Equipe',
    resumo: 'Onde o administrador cadastra pessoas, convida quem já usa o Ortus, tira o acesso de quem saiu e define o que cada um acessa, os horários de atendimento e as comissões.',
    onde: 'Menu **Equipe**. Só aparece para quem administra a clínica.',
    palavras: 'funcionário colaborador usuário cadastrar convidar convite senha temporária provisória permissão módulo acesso administrador admin horário comissão dentista recepcionista demitir desligar retirar remover sair excluir bloquear reativar',
    secoes: [
      {
        titulo: 'Adicionar uma pessoa',
        blocos: [
          passos(
            'Toque em **Adicionar**.',
            'Preencha **Nome** e **E-mail** e escolha o **Cargo**.',
            'Marque as **Unidades de acesso**. É preciso pelo menos uma.',
            'Toque em **Cadastrar**.',
          ),
          texto('O que acontece depois depende do e-mail:'),
          lista(
            '**E-mail sem conta no Ortus**: a conta é criada com uma **senha temporária**, que aparece na tela. Copie e entregue você mesmo à pessoa: a senha não vai por e-mail. No primeiro acesso, ela é obrigada a trocar.',
            '**E-mail que já tem conta no Ortus**: sai um **convite** por e-mail. Para aceitar, a pessoa abre o link desse e-mail com a conta dela no Ortus e responde em **Meu perfil**. Nada muda na conta dela antes disso.',
          ),
          texto('Nos dois casos sai um e-mail para a pessoa, e a tela diz quando ele não sai. Na conta nova, o e-mail só avisa que o acesso existe: se falhar, avise a pessoa você mesmo. No convite, o e-mail é obrigatório: sem o link dele, a pessoa não consegue aceitar.'),
          aviso('Anote a senha temporária antes de fechar a janela. O Ortus não mostra essa senha de novo.'),
          texto('Perdeu a senha temporária? A pessoa toca em **Esqueci a senha** na tela de entrada do site e cria a dela pelo link que chega no e-mail.'),
          texto('Para incluir em outra unidade quem já é da equipe, toque em **Adicionar**, use o mesmo e-mail e marque só a unidade nova. A pessoa recebe um convite e entra quando aceitar.'),
          texto('O **Cargo** define os módulos com que a pessoa começa e a agenda que ela vê. Quem atende, como o dentista e o protético, vê só a própria; recepção, auxiliar, gestão, financeiro e comercial veem a de todos. A tela diz qual é o caso embaixo do campo. Escolheu errado? O cargo e os módulos mudam depois, em **Permissões**.'),
          texto('Se o plano da clínica tem limite de profissionais, quem administra a clínica principal vê no alto da tela quantos já estão em uso, com uma unidade escolhida no menu. Com a equipe completa, fale com o suporte do Ortus para mudar de plano.'),
        ],
      },
      {
        titulo: 'Convites',
        blocos: [
          texto('O quadro **Convites de equipe** lista os convites enviados e o estado de cada um: pendente, aceito, recusado, cancelado ou expirado. Enquanto o convite está pendente, dá para **Cancelar**. O convite vale 14 dias.'),
          texto('Para mandar o e-mail do convite de novo, adicione a pessoa outra vez com o mesmo e-mail. O convite pendente ganha mais 14 dias, passa a valer com as unidades e o cargo que você marcar agora, e sai um e-mail com link novo; o link anterior deixa de valer. Se o último e-mail saiu há menos de 10 minutos, nenhum outro é enviado e o link dele continua valendo.'),
          aviso('Quem vem de outra rede entra como convidado e nunca é administrador na clínica que convidou, mesmo sendo administrador na de origem. A clínica que convidou escolhe só os módulos que a pessoa acessa ali, e na agenda ela vê só as próprias consultas, seja qual for o cargo. O nível de acesso continua com a clínica de origem.'),
        ],
      },
      {
        titulo: 'Permissões por módulo',
        blocos: [
          passos(
            'Toque na pessoa. No computador, use **Editar**. Se ela trabalha em mais de uma unidade, escolha a unidade no alto da janela: os módulos são de cada uma.',
            'Na aba **Permissões**, confira o **Cargo** e escolha o **Nível de acesso**: **Comum** ou **Admin**. Os dois valem para todas as unidades da pessoa; por isso só mudam por quem administra todas elas.',
            'Para o nível comum, ligue os módulos um a um ou use um dos **Perfis rápidos**: Recepcionista, Comercial, Dentista, Financeiro, Gestor, Acesso completo ou Restrito.',
            'Toque em **Salvar**.',
          ),
          texto('Mudar o cargo muda a agenda que a pessoa vê. Os módulos continuam como estavam.'),
          texto('Se você fechar a janela com algo por salvar em outra aba, o Ortus pergunta antes. **Voltar e salvar** abre a aba em que falta.'),
          texto('O que cada módulo libera:'),
          lista(
            '**Agenda**: Agenda e Tarefas.',
            '**Ficha do Paciente**: Pacientes, prontuário e WhatsApp.',
            '**Controle de Próteses**: Laboratório.',
            '**Orçamentos**: Orçamentos e o funil comercial.',
            '**Conversas**: o chat da equipe.',
            '**Financeiro**: Financeiro.',
            '**Inteligência**: Relatórios.',
            '**Configurações**: Tratamentos e Configurações.',
          ),
          texto('O administrador acessa tudo, e só ele vê o menu **Equipe**. A Visão geral, **Meu perfil**, **Mensagens** e **Ajuda** abrem para todos. As telas sem permissão somem do menu.'),
          texto('Mudar o acesso de alguém precisa de internet, também no aplicativo de computador.'),
          texto('**Estoque**, **Loja / Marketplace** e **Marketing** aparecem na lista, mas ainda não abrem nenhuma tela.'),
        ],
      },
      {
        titulo: 'Tirar o acesso de alguém',
        blocos: [
          passos(
            'Toque na pessoa. No computador, use **Editar**. Se ela trabalha em mais de uma unidade, escolha a unidade no alto da janela.',
            'Toque em **Retirar acesso desta unidade**.',
            'Confira quantas consultas e tarefas ela tem pela frente e escolha com quem ficam as tarefas abertas.',
            'Toque em **Retirar acesso**.',
          ),
          texto('Vale na hora no site e no celular; no aplicativo de computador, assim que ele conectar à internet. Se a tela dela estiver aberta em outro aparelho, as listas ficam vazias.'),
          texto('O que a pessoa registrou continua no sistema, com o nome dela. As consultas marcadas continuam na agenda: abra cada uma para passar a outro profissional. Os convites que ela fez para a unidade e ninguém respondeu deixam de valer: se for o caso, convide de novo.'),
          aviso('A clínica principal precisa de pelo menos um administrador. Para tirar o último, promova outra pessoa antes. Você não pode tirar o próprio acesso.'),
          texto('Para a pessoa voltar, adicione de novo com o mesmo e-mail: ela recebe um convite.'),
          texto('Quem está com a conta desativada aparece como **Desativado** e não entra em nenhuma unidade. Para devolver o acesso, abra a pessoa e toque em **Reativar acesso**.'),
        ],
      },
      {
        titulo: 'Horários de atendimento',
        blocos: [
          texto('Na aba **Horários**, defina **Início**, **Término**, **Duração da consulta (min)**, **Limite simultâneo** e os **Dias de atendimento**. Depois, toque em **Salvar**. O horário vale para a unidade escolhida no alto da janela.'),
          texto('A Agenda passa a avisar quando a consulta fica fora dessas regras, e o relatório de Ocupação usa esse horário como capacidade. **Duração da consulta (min)** é a duração que já vem sugerida ao marcar.'),
          texto('**Observações** é só anotação: a pausa do almoço escrita ali não bloqueia a agenda.'),
        ],
      },
      {
        titulo: 'Comissões',
        blocos: [
          texto('Na aba **Comissão**, crie as regras do profissional naquela unidade. Cada regra tem um **Gatilho**, um **Tipo** (percentual ou valor fixo), um **Valor** e a chave **Regra ativa**. O gatilho diz quando a comissão é lançada:'),
          lista(
            '**Débito Recebido**: quando o dinheiro entra. É calculada sobre o que foi recebido, já sem a taxa da maquininha, e vai para o profissional da consulta ou do débito. Sem profissional marcado, não há comissão.',
            '**Tratamento Finalizado**: quando o tratamento passa a concluído. É calculada sobre o valor do tratamento, com o desconto do orçamento, e vai para o profissional do tratamento.',
            '**Orçamento Aprovado**: quando o orçamento é aprovado. É calculada sobre o total com desconto e vai para o profissional do orçamento.',
          ),
          texto('Regra nova vale dali para a frente: o que já foi recebido não gera comissão, e mudar ou excluir uma regra não mexe nas comissões que ela já lançou. Cada regra ativa lança a sua, então duas regras no mesmo gatilho geram duas comissões.'),
          texto('A comissão entra sozinha em **Financeiro > Comissões**. É lá que você vê cada lançamento e marca como paga.'),
          texto('Na lista da Equipe, a seta ao lado do nome mostra as regras ativas da pessoa na unidade escolhida.'),
          texto('No aplicativo de computador sem internet, a comissão aparece quando a sincronização terminar.'),
        ],
      },
    ],
    relacionados: ['acesso', 'perfil', 'mensagens', 'agenda', 'financeiro', 'relatorios'],
  },
  {
    id: 'tratamentos',
    grupo: 'Gestão',
    titulo: 'Tratamentos e planos',
    resumo: 'O catálogo de procedimentos da clínica e o preço de cada um por plano. É daqui que a Agenda e os Orçamentos tiram o valor.',
    onde: 'Menu **Tratamentos**. Escolha uma clínica específica.',
    palavras: 'procedimento preço tabela convênio particular especialidade tuss cobertura coberto catálogo valor custo',
    secoes: [
      {
        titulo: 'Como a tela se organiza',
        blocos: [
          texto('São três partes: os planos, as especialidades e a lista de tratamentos.'),
          texto('O plano **Particular** é o catálogo da clínica. É nele que você cria e exclui tratamentos e especialidades. Nos planos de convênio, o lápis muda o preço, o custo e o código TUSS só daquele convênio, e a chave **Coberto** diz o que ele cobre.'),
          aviso('O plano **Particular** não pode ser excluído nem renomeado.'),
        ],
      },
      {
        titulo: 'Cadastrar um tratamento',
        blocos: [
          passos(
            'Selecione o plano **Particular**.',
            'Se a especialidade ainda não existe, crie em **Especialidade**.',
            'Toque em **Novo tratamento**.',
            'Preencha o **Nome** e a **Especialidade**, que são obrigatórios, e depois **Valor**, **Custo** e **Código TUSS**.',
            'Para levar o tratamento aos outros planos, deixe **Adicionar a todos os planos** ligada ou escolha os planos.',
            'Toque em **Salvar**.',
          ),
          lista(
            'A chave ao lado de cada tratamento liga e desliga: no Particular, **Ativo**; nos outros planos, **Coberto**. Desligado no Particular, o tratamento some da Agenda, dos Orçamentos e dos outros planos.',
            '**Consulta ou avaliação** liga sozinha quando o nome tem "avaliação" ou "consulta". Confira: quem é atendido em um tratamento com essa chave e sai sem orçamento aparece nas **Oportunidades** de Orçamentos.',
            'O Ortus não deixa repetir nome de especialidade, de tratamento ou de plano.',
          ),
          aviso('Ao editar, **Adicionar a todos os planos** vem desligada: muda só o plano em que você está. Ligada, o valor, o custo, o código TUSS e a cobertura passam a ser os mesmos em todos os planos: o convênio que não cobria o tratamento passa a cobrir. Ao criar, ela vem ligada.'),
        ],
      },
      {
        titulo: 'Criar um plano de convênio',
        blocos: [
          passos(
            'Toque em **Novo plano** e dê o nome.',
            'Escolha de onde vêm os tratamentos: **Do Particular** (copia tudo o que está ativo), **Vazio** ou **Escolher** (você marca quais).',
            'Toque em **Salvar**.',
            'Com o plano selecionado, ligue ou desligue **Coberto** em cada tratamento e toque no lápis para pôr o preço do convênio: o valor copiado é o do Particular.',
          ),
          texto('No menu de três pontos do plano, **Editar** troca o nome e liga ou desliga a chave **Ativo**, e **Excluir** remove o plano. Plano desligado some da lista de convênios ao cadastrar paciente; quem já está nele continua, com o preço dele.'),
        ],
      },
      {
        titulo: 'Onde o preço aparece',
        blocos: [
          texto('Ao marcar uma consulta ou montar um orçamento, o Ortus preenche o valor conforme o plano do paciente: no Particular, o valor do catálogo; no convênio, o valor da tabela do plano. Dá para mudar o valor na hora.'),
          texto('Para paciente de convênio, os tratamentos cobertos vêm primeiro; os outros aparecem como **Fora do convênio**, com o valor do Particular. Também dá para escrever um procedimento que não está na lista.'),
        ],
      },
      {
        titulo: 'Excluir',
        blocos: [
          lista(
            'Para excluir um tratamento, selecione o plano **Particular**, toque no lápis do tratamento e em **Excluir**: ele sai de todos os planos.',
            'Excluir uma especialidade, no menu de três pontos dela, exclui também os tratamentos dela.',
            'Excluir um plano apaga os preços dele. Os pacientes vinculados ficam sem plano.',
          ),
          texto('Em **Configurações > Geral**, **Exportar** baixa a tabela de tratamentos da clínica.'),
        ],
      },
    ],
    relacionados: ['agenda', 'orcamentos', 'configuracoes', 'pacientes'],
  },
  {
    id: 'configuracoes',
    grupo: 'Gestão',
    titulo: 'Configurações',
    resumo: 'Ajustes da clínica: unidades, dados dos impressos, modelos de anamnese e de documentos, categorias financeiras, taxas da maquininha, modelos de mensagem e cópias de segurança.',
    onde: 'Menu **Configurações**. Escolha uma unidade: cada uma tem os próprios ajustes.',
    palavras: 'ajuste preferência unidade logo cnpj modelo template categoria taxa maquininha backup cópia de segurança restaurar recuperar apagado exportar importar planilha excel cabeçalho rodapé lembrete fuso horário',
    secoes: [
      {
        titulo: 'Geral',
        blocos: [
          texto('Guarda o que entra nos documentos impressos (nome para documentos, CNPJ, slogan, cabeçalho e rodapé) e a **Duração da consulta**. **Exportar** baixa a tabela de tratamentos, em planilha.'),
          texto('A duração vale para quem ainda não tem horário de atendimento. Os dias e os horários de cada profissional ficam em **Equipe**.'),
          texto('As mudanças desta aba são gravadas na hora, sem botão de salvar.'),
          aviso('Só o administrador da clínica muda as Configurações. Quem tem o módulo Configurações sem ser administrador abre as abas só para consultar.'),
        ],
      },
      {
        titulo: 'Clínicas',
        blocos: [
          texto('Lista as unidades. **Nova clínica** cadastra uma unidade com nome, CNPJ, responsável, contato, fuso horário e endereço. O botão só aparece para quem administra a clínica principal, e o plano pode limitar quantas unidades cabem.'),
          texto('A logo é opcional (JPG, PNG ou WebP, com até 2 MB). Ela aparece na lista de unidades e no alto dos impressos: receita, atestado, contrato, ficha, orçamento e relatório. Sem ela, sai a marca do Ortus.'),
          texto('O **Fuso horário** decide a hora que os lembretes dizem ao paciente. O CEP já preenche: confira, se a unidade não segue o horário de Brasília.'),
          texto('A unidade nova começa sem tratamentos nem preços e só com você na equipe. Os ajustes dá para levar com **Exportar configurações** e **Importar configurações**, na aba **Backup**; o catálogo de Tratamentos é cadastrado em cada unidade.'),
          aviso('Excluir uma clínica não tem volta. Só dá para excluir uma unidade sem pacientes, consultas nem lançamentos. A clínica principal (a matriz) não se exclui.'),
        ],
      },
      {
        titulo: 'Anamnese',
        blocos: [
          texto('Modelos de questionário usados no prontuário. **Novo modelo** cria um. Cada pergunta pode ser de texto livre, sim ou não, sim ou não com texto, ou múltipla escolha. **Duplicar** copia um modelo para você adaptar. Os modelos padrão não podem ser excluídos.'),
        ],
      },
      {
        titulo: 'Docs',
        blocos: [
          texto('Modelos de contrato, receita, atestado e outros, usados em **Emitir**, na aba Documentos do prontuário. No texto, insira as variáveis (nome do paciente, CPF, data, nome da clínica) pelos botões do editor; no celular, pela lista **Inserir variável no texto**. A pré-visualização mostra o resultado.'),
        ],
      },
      {
        titulo: 'Categorias',
        blocos: [
          texto('Categorias de receita e de despesa do Financeiro, com nome, tipo e cor. As inativas não aparecem no Financeiro. O administrador também cria uma categoria na hora de lançar.'),
        ],
      },
      {
        titulo: 'Taxas',
        blocos: [
          texto('Taxa e prazo de recebimento de cada forma de pagamento: PIX, débito e crédito à vista ou parcelado, por bandeira. O Ortus usa a taxa para calcular o valor líquido ao receber e na calculadora da Visão geral. Os dias são só anotação: o recebimento entra no caixa no dia do pagamento, não no dia em que a maquininha deposita. Débito ou crédito desligado some da hora de receber e da calculadora. Cada alteração é gravada quando você sai do campo.'),
        ],
      },
      {
        titulo: 'Comunicação',
        blocos: [
          texto('Modelos de mensagem de WhatsApp, e-mail e SMS. São usados nos botões de contato, nas **Respostas prontas** do WhatsApp e nos lembretes por e-mail e SMS.'),
          texto('No texto do modelo, {{paciente_nome}} e {{clinica_nome}} viram o nome do paciente e o da clínica na hora de enviar. No lembrete valem também {{clinica_telefone}}, {{data_consulta}} e {{hora_consulta}}.'),
          texto('O cartão **Lembrete automático da consulta** liga e desliga o envio por e-mail e por SMS. Se aparecer que o Ortus ainda não envia por um deles, fale com o suporte. O texto é o do modelo **Lembrete 24h** do canal: sem o modelo, o lembrete deixa de sair. O do WhatsApp fica em **WhatsApp > Automáticas**.'),
        ],
      },
      {
        titulo: 'Chamada na TV',
        blocos: [
          texto('O que a TV da sala de espera mostra, os locais de atendimento e o link de cada TV. Veja o assunto **Chamada na TV**.'),
        ],
      },
      {
        titulo: 'Backup',
        blocos: [
          texto('O Ortus faz uma cópia de segurança por dia, sozinho, e guarda por até 30 dias. Ela fica com o suporte do Ortus.'),
          texto('Apagou algo por engano? Fale com o suporte: dá para trazer de volta o que estava na cópia, sem mexer no que existe hoje. Fotos e documentos apagados não voltam por esse caminho.'),
          lista(
            '**Exportar pacientes** baixa os pacientes de todas as suas unidades, com endereço e a coluna **Clínica**, para abrir em planilha.',
            '**Exportar configurações** e **Importar configurações** levam a aba Geral, as categorias, as taxas e os modelos de uma unidade para outra. Importar substitui o que a unidade tem hoje nessas partes. O nome para documentos, o CNPJ, o cabeçalho e o rodapé continuam os da própria unidade. Se o arquivo saiu dela mesma, volta tudo.',
          ),
        ],
      },
    ],
    relacionados: ['prontuario', 'financeiro', 'equipe', 'whatsapp', 'tratamentos', 'chamada-tv'],
  },
  {
    id: 'perfil',
    grupo: 'Conta e sistema',
    titulo: 'Meu perfil',
    resumo: 'Seus dados de acesso: nome, foto e senha. Também mostra os convites de equipe e o espaço de arquivos da clínica.',
    onde: 'No computador, **Meu perfil** no fim do menu lateral. No celular, **Meu perfil** no menu ou a sua foto no topo da tela (na Visão geral a foto não aparece).',
    palavras: 'conta usuário trocar senha alterar foto avatar nome cargo conselho cro registro convite aceitar google sair logout armazenamento',
    secoes: [
      {
        titulo: 'Seus dados',
        blocos: [
          lista(
            '**Nome**: como você aparece no sistema.',
            '**Cargo**: só administradores alteram.',
            '**Conselho** e **Número do registro**: para quem assina receita e atestado. Saem impressos ao lado do nome.',
            '**E-mail**: é o seu login e não muda por aqui.',
            '**Foto**: toque na foto para trocar. JPG, PNG ou WebP, com até 8 MB. O Ortus recorta e reduz a imagem antes de enviar.',
          ),
          texto('Toque em **Salvar** para gravar o nome, o cargo, o conselho e o número do registro.'),
        ],
      },
      {
        titulo: 'Trocar a senha',
        blocos: [
          passos(
            'Digite a senha nova em **Nova senha**: pelo menos 8 caracteres, com letras e números.',
            'Toque em **Salvar**.',
          ),
          texto('Deixe o campo vazio para manter a senha atual.'),
          texto('Trocar a senha precisa de internet. No aplicativo de computador, entre de novo com a senha nova quando ele pedir: a antiga não abre mais, nem sem internet.'),
        ],
      },
      {
        titulo: 'Convites e Google Agenda',
        blocos: [
          lista(
            '**Convites** mostra os pedidos de outras clínicas para você entrar na equipe delas: toque em **Aceitar** ou **Recusar**. Para aceitar, abra antes o link que chegou no seu e-mail.',
            '**Google Agenda** liga a sua agenda do Google às suas consultas (veja o assunto **Google Agenda**).',
          ),
        ],
      },
      {
        titulo: 'Armazenamento',
        blocos: [
          texto('Mostra quanto do espaço de fotos e documentos a clínica já usou e os seus envios das últimas 24 horas e dos últimos 30 dias. A barra fica amarela a partir de 80% e vermelha perto do limite.'),
        ],
      },
      {
        titulo: 'Sair',
        blocos: [
          texto('Toque em **Sair** (no celular, **Sair da conta**, no fim da tela). Você sai só neste aparelho. No aplicativo de computador, entrar de novo precisa de internet: sem conexão, o Ortus avisa antes de sair.'),
        ],
      },
    ],
    relacionados: ['acesso', 'mensagens', 'google-agenda', 'arquivos'],
  },
  {
    id: 'arquivos',
    grupo: 'Conta e sistema',
    titulo: 'Arquivos e espaço',
    resumo: 'O Ortus aceita só os tipos de arquivo de que a clínica precisa, com tamanho máximo por tipo, e controla o espaço por clínica e por pessoa.',
    onde: 'Os envios ficam no prontuário, em Configurações e em Meu perfil. O medidor de espaço fica em **Meu perfil**, na seção **Armazenamento**.',
    palavras: 'upload anexo foto imagem pdf documento tamanho limite cota armazenamento cheio megabyte mb gb extensão formato',
    secoes: [
      {
        titulo: 'Tipos e tamanhos aceitos',
        blocos: [
          lista(
            '**Documento do paciente**: JPG, PNG, WEBP, GIF, PDF, DOC, DOCX ou TXT, com até 10 MB.',
            '**Foto de HOF**: foto do celular ou da câmera. O Ortus reduz a imagem e grava em JPG, com até 5 MB.',
            '**Foto do paciente e foto de perfil**: JPG, PNG ou WebP, com até 8 MB no original. O Ortus recorta e reduz antes de gravar: o arquivo final tem até 1 MB.',
            '**Logo da clínica**: JPG, PNG ou WebP, com até 2 MB.',
            '**Anexo no WhatsApp**: imagem, PDF, Word, Excel, áudio ou vídeo, com até 3 MB.',
          ),
          texto('O Ortus confere se o conteúdo do arquivo é mesmo do tipo que o nome diz. Arquivo com a extensão trocada é recusado. Programas, scripts, HTML, SVG e arquivos compactados, como ZIP e RAR, não entram.'),
          texto('Imagem anexada como documento é guardada como veio, sem perder detalhe: serve para radiografia. As fotos de HOF, do paciente e do perfil são reduzidas.'),
        ],
      },
      {
        titulo: 'Espaço da clínica',
        blocos: [
          texto('Cada clínica tem uma cota de espaço. Quando ela enche, os envios novos são recusados até que alguém apague arquivos antigos ou o suporte aumente o limite.'),
          texto('A cota e o uso aparecem em **Meu perfil**, na seção **Armazenamento**.'),
          texto('Excluir um documento no prontuário libera o espaço que ele ocupava.'),
        ],
      },
      {
        titulo: 'Limite por pessoa',
        blocos: [
          texto('Cada pessoa pode enviar até 500 MB a cada 24 horas e até 2 GB em 30 dias.'),
          lista(
            'Ao passar do limite das 24 horas, tente de novo no dia seguinte.',
            'Ao passar do limite de 30 dias, fale com o suporte se precisar de mais.',
            'Muitos envios seguidos em poucos minutos também são segurados por um tempo.',
          ),
        ],
      },
      {
        titulo: 'Sem internet',
        blocos: [
          texto('No site, anexar, abrir e baixar arquivos precisa de internet.'),
          texto('No aplicativo de computador dá para anexar sem internet: o arquivo fica guardado no computador e vai para o site quando a conexão volta. Abrir um arquivo que veio de outro computador precisa de internet só na primeira vez.'),
          texto('Se o site não aceitar um arquivo, o indicador do aplicativo avisa. Toque nele e em **Ver a lista**: em **Arquivos com problema** está o motivo e o botão **Tentar de novo**.'),
        ],
      },
    ],
    relacionados: ['prontuario', 'perfil', 'aplicativo'],
  },
  {
    id: 'aplicativo',
    grupo: 'Conta e sistema',
    titulo: 'Aplicativo de computador e sincronização',
    resumo: 'O Ortus instalado no computador guarda uma cópia da clínica na máquina, funciona sem internet e envia tudo para a nuvem quando a conexão volta.',
    onde: 'Programa **Ortus** instalado no computador. O instalador é fornecido pela equipe do Ortus.',
    palavras: 'desktop programa instalar instalação instalador windows mac linux offline sem internet sincronizar sincronizado sincronização backup nuvem conflito conferir recusado versão nova atualizar atualização',
    secoes: [
      {
        titulo: 'Site ou aplicativo',
        blocos: [
          lista(
            '**Site, no navegador**: nada a instalar, abre de qualquer lugar. Depende de internet.',
            '**Aplicativo**: instalado no computador da clínica. Funciona sem internet, sincroniza sozinho e traz o WhatsApp.',
          ),
          texto('Os dois usam a mesma conta e os mesmos dados.'),
        ],
      },
      {
        titulo: 'Instalar no Windows',
        blocos: [
          passos(
            'Abra o instalador. Se o Windows mostrar “O Windows protegeu o seu PC”, clique em **Mais informações** e em **Executar assim mesmo**.',
            'Siga o assistente. Não é preciso ser administrador do computador.',
            'Com a internet ligada, entre com e-mail e senha. O primeiro acesso sempre precisa de conexão.',
            'Espere a cópia inicial. O indicador no canto inferior direito mostra **Sincronizando** e depois **Sincronizado**.',
          ),
          aviso('Só passe pelo aviso do Windows com o instalador que você recebeu da equipe do Ortus. Comece a usar o programa depois que aparecer **Sincronizado**.'),
          texto('Requisitos: Windows 10 ou 11 de 64 bits, 4 GB de memória e cerca de 1,2 GB livres. Há versões para macOS 12 ou mais novo e para Linux.'),
          texto('Quando há versão nova, o indicador de sincronização mostra **Versão nova**. Toque nele e no aviso **Há uma versão nova do Ortus**: a tela **Sincronização** mostra o botão **Baixar**. Feche o Ortus e rode o instalador por cima: os dados e o que ainda não subiu continuam. Atualize todos os computadores da clínica na mesma semana.'),
        ],
      },
      {
        titulo: 'O indicador de sincronização',
        blocos: [
          texto('Fica no canto inferior direito, só no aplicativo. Toque nele para ver o último envio, quantas alterações e arquivos aguardam envio, a versão instalada e o botão **Sincronizar agora**.'),
          lista(
            '**Sincronizado**: o que você fez já está na nuvem.',
            '**Sincronizado, 2 para conferir** (ou outro número): há algo para você ver. Toque no indicador e em **Ver a lista**.',
            '**Sincronizando**: o aplicativo está enviando ou baixando alterações.',
            '**Sem internet**: você continua trabalhando. As alterações ficam guardadas na máquina e sobem sozinhas quando a conexão volta.',
            '**Falha no backup**: o envio não deu certo. Confira a internet e toque em **Sincronizar agora**. Se continuar, fale com o suporte.',
            '**Entre para sincronizar**: a senha mudou ou o acesso foi encerrado. Entre de novo; o que você fez neste computador continua guardado.',
            '**Atualize o Ortus**: a versão instalada ficou velha demais. Toque no indicador para chegar ao botão **Baixar**.',
          ),
          texto('Com internet, o aplicativo sincroniza a cada poucos segundos.'),
        ],
      },
      {
        titulo: 'O que funciona sem internet',
        blocos: [
          lista(
            'Funcionam com o que já está na máquina: agenda, pacientes, prontuário, débitos, tarefas, orçamentos, laboratório, financeiro, relatórios, tratamentos e configurações, além da lista de conversas e do histórico do WhatsApp.',
            'Esperam a conexão: as mensagens de WhatsApp **agendadas** e os arquivos anexados saem quando ela volta.',
            'A mensagem que você escreve na conversa do WhatsApp sem internet não sai: o Ortus avisa, e o texto continua no campo.',
            'Precisam de conexão: o primeiro login, entrar de novo depois de **Sair**, entrar com outra conta, trocar a senha, a tela Assinatura, enviar mensagem na conversa do WhatsApp, as Conversas da equipe, convites, mudar o acesso de alguém, link de anamnese, a Chamada na TV, as versões anteriores de uma anamnese e a primeira abertura de um arquivo que veio de outro computador.',
            'A comissão de um recebimento feito sem internet aparece quando a sincronização terminar.',
          ),
        ],
      },
      {
        titulo: 'Quando duas pessoas mudam a mesma coisa',
        blocos: [
          texto('Se duas pessoas mudam campos diferentes do mesmo registro, os dois ficam. Se mudam o mesmo campo, vale a última edição, e a outra versão fica guardada para você decidir. A hora que conta é a da nuvem, não a do relógio do computador.'),
          texto('Se marcam o mesmo horário, as duas consultas entram: a segunda como encaixe, com aviso.'),
          texto('Com dinheiro, vale o que chegou primeiro à nuvem. Se a mesma conta foi recebida, parcelada ou cobrada em dois lugares, a segunda gravação não entra e aparece em **Para decidir**, com o motivo. Se entrou dinheiro a mais, devolva ao paciente ou lance como receita.'),
          passos(
            'Toque no indicador e em **Ver a lista**. Abre a tela **Sincronização**.',
            'Em **Para decidir**, veja o que está **Aqui** e o que está **Na nuvem** e escolha **Manter este computador** ou **Manter a nuvem**.',
            'O que a nuvem não aceitou aparece na mesma lista, com o motivo. Corrija no próprio registro, e o item sai da lista; ou toque em **Tentar enviar de novo** ou em **Descartar**.',
            'Em **Avisos**, leia e toque em **Entendi**.',
          ),
          texto('Para isso acontecer menos, deixe cada computador conectado pelo menos algumas vezes por dia.'),
        ],
      },
      {
        titulo: 'Vários computadores',
        blocos: [
          texto('O Ortus pode ser instalado em quantos computadores a clínica precisar. Com internet, o que é feito em um chega aos outros em poucos segundos, inclusive as exclusões.'),
          texto('Mais de uma pessoa pode usar o mesmo computador: cada uma vê só as clínicas em que trabalha e, nelas, só o que os módulos dela liberam. Trocar de conta precisa de internet: sem conexão, o Ortus só abre com a conta que já está nele. O que uma pessoa deixou por enviar não se perde: sobe com quem entrar depois na mesma clínica ou, se a permissão não deixar, quando ela voltar.'),
          texto('Quando alguém perde o acesso a uma clínica, os dados dela saem do computador na próxima sincronização. O que a pessoa fez ali e não chegou à nuvem aparece em **Avisos**. Quando ganha, os dados chegam do mesmo jeito.'),
          aviso('Os dados da clínica, os arquivos e a conexão do WhatsApp ficam em uma pasta do computador, e desinstalar o programa não apaga essa pasta. Como ali há dados de pacientes, proteja o computador com senha.'),
        ],
      },
    ],
    relacionados: ['arquivos', 'whatsapp', 'configuracoes'],
  },
  {
    id: 'assinatura',
    grupo: 'Conta e sistema',
    titulo: 'Assinatura e cobrança',
    resumo: 'O Ortus é pago por assinatura mensal. A assinatura é da rede: uma só cobre todas as clínicas dela. Quem administra a clínica principal acompanha o plano e paga as faturas na tela Assinatura.',
    onde: 'Menu **Assinatura**. Aparece para quem administra a clínica; o plano e as faturas, só para quem administra a clínica principal.',
    palavras: 'pagamento pagar fatura boleto pix cartão mensalidade vencimento atraso atrasada bloqueio bloqueado acesso suspenso modo de consulta somente leitura plano preço valor mercado pago faixa',
    secoes: [
      {
        titulo: 'A tela Assinatura',
        blocos: [
          lista(
            '**Plano**: o nome do plano e o valor por mês. Se o plano tem limite de profissionais ou de unidades, mostra quantos já estão em uso.',
            '**Próxima cobrança**: a data e o dia de vencimento de todo mês.',
            '**Situação**: se está tudo em dia, se há fatura em aberto ou vencida e, com atraso, a data em que o sistema entra em modo de consulta.',
            '**Faturas**: o mês, o vencimento, o valor e o estado de cada fatura. A fatura em aberto tem o botão **Pagar**.',
          ),
          texto('A fatura do mês aparece em **Faturas** e chega por e-mail 5 dias antes do vencimento. Rede com cobrança manual combina o pagamento direto com a equipe do Ortus.'),
        ],
      },
      {
        titulo: 'Pagar a fatura',
        blocos: [
          passos(
            'Abra **Assinatura** no menu.',
            'Na fatura em aberto, toque em **Pagar**.',
            'Pague por Pix ou cartão na página do Mercado Pago. O Ortus não guarda dados de cartão.',
            'De volta ao Ortus, a tela confere o pagamento sozinha. Se ele for recusado, a fatura mostra o aviso e, quando o Mercado Pago informa, o motivo.',
          ),
          texto('No aplicativo de computador, a página de pagamento abre no navegador. Depois de pagar, volte à janela do Ortus: a tela confere o pagamento sozinha.'),
          texto('Se um pagamento já feito estiver em análise no Mercado Pago ou em conferência, o Ortus avisa em vez de abrir outro. Não pague de novo: enquanto espera, a clínica continua gravando.'),
        ],
      },
      {
        titulo: 'Se a fatura atrasar',
        blocos: [
          lista(
            '**Do 1º ao 7º dia de atraso**: só aviso. Quem administra a clínica principal vê uma faixa no topo da tela com a data em que o sistema entra em modo de consulta e o botão **Ver fatura**. Tudo funciona normalmente.',
            '**A partir do 8º dia de atraso**: a rede entra em **modo de consulta**. Todas as pessoas entram e leem tudo, mas ninguém grava: não dá para agendar, cadastrar nem alterar. Os lembretes por e-mail e SMS e as mensagens automáticas e agendadas do WhatsApp param de sair. A faixa no topo avisa todo mundo.',
            '**Pagou**: assim que o pagamento é confirmado, o sistema volta ao normal em minutos.',
          ),
          aviso('Nada é apagado no modo de consulta. Prontuários, agenda, financeiro e arquivos ficam guardados e voltam como estavam.'),
          texto('O mesmo modo de consulta vale quando o suporte do Ortus suspende o acesso da clínica ou quando a assinatura é encerrada. A faixa no topo diz qual é o caso. Nesses dois casos, pagar uma fatura em aberto quita a dívida, mas quem devolve o acesso é o suporte.'),
          texto('No aplicativo de computador, o que alguém escrever nesse período fica só na máquina. Depois do pagamento, toque no indicador de sincronização, em **Ver a lista** e em **Tentar enviar de novo**.'),
        ],
      },
      {
        titulo: 'O que fazer',
        blocos: [
          lista(
            'Se a faixa mostra o botão **Ver fatura**, toque nele e pague a fatura em aberto.',
            'Se ela não mostra o botão, avise quem administra a clínica principal. Se for você, fale com o suporte.',
            'Pagou e o sistema não voltou depois de alguns minutos? Abra **Ajuda** e use **Contatar o suporte**.',
          ),
        ],
      },
    ],
    relacionados: ['equipe', 'acesso', 'conversas'],
  },
];

/** Com NEXT_PUBLIC_WHATSAPP_ATIVO=0 a aba do WhatsApp não existe neste endereço, e o assunto sai do guia. */
export const TOPICOS_GUIA: TopicoGuia[] = TODOS_OS_TOPICOS.filter((item) => WHATSAPP_ATIVO || item.id !== 'whatsapp');

/**
 * Os vídeos ainda não foram gravados. A lista fica vazia de propósito: a tela
 * de tutoriais mostra o aviso e manda para o guia técnico.
 * Para publicar um vídeo, acrescente aqui { id, grupo, titulo, videoId }.
 */
export const TOPICOS_TUTORIAL: TopicoTutorial[] = [];

export function normalizar(valor: string) {
  return valor.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function palavrasDaBusca(termo: string): string[] {
  return normalizar(termo).split(/\s+/).filter(Boolean);
}

function textoDoBloco(bloco: BlocoGuia): string {
  return bloco.tipo === 'passos' || bloco.tipo === 'lista' ? bloco.itens.join(' ') : bloco.texto;
}

/** Texto de cada assunto já normalizado: a busca acha pelo conteúdo, não só pelo título. */
const INDICE_GUIA = TOPICOS_GUIA.map((item) => {
  const corpo = item.secoes
    .map((secao) => `${secao.titulo} ${secao.blocos.map(textoDoBloco).join(' ')}`)
    .join(' ')
    .replace(/\*\*/g, '');
  return {
    item,
    titulo: normalizar(`${item.grupo} ${item.titulo}`),
    chaves: normalizar(`${item.resumo} ${item.palavras ?? ''}`),
    corpo: normalizar(corpo),
  };
});

type AchadoGuia = { item: TopicoGuia; peso: number };

/** Assuntos que têm todas as palavras do termo. Peso 0 = achou no título; 1 = no resumo ou nos sinônimos; 2 = no texto. */
function acharNoGuia(termo: string): AchadoGuia[] {
  const palavras = palavrasDaBusca(termo);
  if (palavras.length === 0) return TOPICOS_GUIA.map((item) => ({ item, peso: 0 }));
  const achados: AchadoGuia[] = [];
  for (const entrada of INDICE_GUIA) {
    const comChaves = `${entrada.titulo} ${entrada.chaves}`;
    const tudo = `${comChaves} ${entrada.corpo}`;
    if (!palavras.every((palavra) => tudo.includes(palavra))) continue;
    const peso = palavras.every((palavra) => entrada.titulo.includes(palavra))
      ? 0
      : palavras.every((palavra) => comChaves.includes(palavra)) ? 1 : 2;
    achados.push({ item: entrada.item, peso });
  }
  // O sort é estável: dentro do mesmo peso, vale a ordem do índice.
  return achados.sort((a, b) => a.peso - b.peso);
}

/** Filtro do índice do guia. Termo vazio devolve tudo, na ordem do índice. */
export function buscarNoGuia(termo: string): TopicoGuia[] {
  return acharNoGuia(termo).map((achado) => achado.item);
}

/** Filtro da lista de tutoriais, por grupo e título. Termo vazio devolve tudo. */
export function buscarTutoriais(termo: string): TopicoTutorial[] {
  const palavras = palavrasDaBusca(termo);
  if (palavras.length === 0) return TOPICOS_TUTORIAL;
  return TOPICOS_TUTORIAL.filter((item) => {
    const alvo = normalizar(`${item.grupo} ${item.titulo}`);
    return palavras.every((palavra) => alvo.includes(palavra));
  });
}

export type ResultadoBusca = {
  tipo: 'guia' | 'tutorial';
  id: string;
  titulo: string;
  grupo: string;
  href: string;
};

/** Busca da página inicial da Ajuda: guia e tutoriais juntos, com o que bate no título primeiro. */
export function buscarAssuntos(termo: string, limite = 8): ResultadoBusca[] {
  if (palavrasDaBusca(termo).length === 0) return [];
  const doGuia = (achado: AchadoGuia): ResultadoBusca => ({
    tipo: 'guia',
    id: `guia-${achado.item.id}`,
    titulo: achado.item.titulo,
    grupo: achado.item.grupo,
    href: `/ajuda/guia?topico=${achado.item.id}`,
  });
  const guias = acharNoGuia(termo);
  const tutoriais: ResultadoBusca[] = buscarTutoriais(termo).map((item) => ({
    tipo: 'tutorial',
    id: `tutorial-${item.id}`,
    titulo: item.titulo,
    grupo: item.grupo,
    href: `/ajuda/tutoriais?topico=${item.id}`,
  }));
  return [
    ...guias.filter((achado) => achado.peso === 0).map(doGuia),
    ...tutoriais,
    ...guias.filter((achado) => achado.peso > 0).map(doGuia),
  ].slice(0, limite);
}
