/**
 * Textos e dados do site institucional (landing page).
 * O visual segue o estilo editorial do site da Carnilove: creme, azul-marinho
 * e tipografia condensada — adaptado para o dia a dia de uma clínica.
 */

export const landingNav = [
  { rotulo: 'Recursos', href: '#recursos' },
  { rotulo: 'Como funciona', href: '#como-funciona' },
  { rotulo: 'Planos', href: '#planos' },
  { rotulo: 'Dúvidas', href: '#duvidas' },
] as const;

export const heroFundos = [
  {
    nome: 'Azul',
    amostra: '#2563eb',
    gradiente: 'radial-gradient(circle at 36% 28%, #93bbff 0%, #2563eb 48%, #0d3f8f 100%)',
  },
  {
    nome: 'Verde',
    amostra: '#3fa377',
    gradiente: 'radial-gradient(circle at 36% 28%, #93dab9 0%, #3fa377 48%, #21694d 100%)',
  },
  {
    nome: 'Roxo',
    amostra: '#7b68e8',
    gradiente: 'radial-gradient(circle at 36% 28%, #b7a9ff 0%, #7b68e8 48%, #4333a8 100%)',
  },
  {
    nome: 'Coral',
    amostra: '#e97a5f',
    gradiente: 'radial-gradient(circle at 36% 28%, #ffb7a2 0%, #e97a5f 48%, #b24a32 100%)',
  },
] as const;

export const heroCopy = {
  selo: 'Para clínicas odontológicas',
  tituloLinha1: 'A clínica inteira',
  tituloLinha2: 'num só lugar.',
  texto:
    'Agenda, prontuário, orçamentos, financeiro e WhatsApp — tudo conversando entre si, do primeiro contato ao fechamento do mês.',
  ctaPrimario: { rotulo: 'Começar agora', href: '/checkout' },
  ctaSecundario: { rotulo: 'Ver como funciona', href: '#como-funciona' },
  micro: ['Cobrança fixa por clínica', 'Sem taxa por paciente', 'No navegador e no desktop'],
  arraste: 'Arraste o dente para girar',
} as const;

/** Cartões de notificação que flutuam no hero (um flash do sistema em uso). */
export const heroAvisos = [
  {
    id: 'agenda',
    selo: 'Agenda',
    titulo: 'Consulta confirmada',
    detalhe: '09:00 · Marina Alves · Limpeza',
  },
  {
    id: 'financeiro',
    selo: 'Financeiro',
    titulo: 'Pix recebido',
    detalhe: 'R$ 350,00 entrou no caixa',
  },
  {
    id: 'orcamento',
    selo: 'Orçamento',
    titulo: 'Plano aprovado',
    detalhe: '3 procedimentos · R$ 2.480,00',
  },
  {
    id: 'whatsapp',
    selo: 'WhatsApp',
    titulo: 'Lembrete enviado',
    detalhe: 'Ana Beatriz · consulta amanhã, 09:00',
  },
] as const;

export const marqueeItens = [
  'Agenda',
  'Prontuário',
  'Odontograma',
  'Orçamentos',
  'Financeiro',
  'Próteses',
  'WhatsApp',
  'Anamnese online',
  'Relatórios',
  'Tarefas',
  'Equipe',
  'Multiclínicas',
] as const;

export const problemaCopy = {
  selo: 'O problema',
  titulo: 'Sua recepção não deveria ser operadora de três sistemas.',
  texto:
    'Agenda num aplicativo, prontuário em outro e financeiro numa planilha. Informação duplicada, paciente esperando e o fim do mês virando caos.',
  antes: {
    titulo: 'Antes',
    itens: [
      'Confirma no WhatsApp, anota no caderno e lança no Excel.',
      'Copia o valor do atendimento pro financeiro na mão.',
      'Prontuário num lugar, débito em outro.',
    ],
  },
  depois: {
    titulo: 'Com o Ortus',
    itens: [
      'Confirmação na agenda e o atendimento concluído já vira entrada no caixa.',
      'Odontograma, evoluções, documentos e débitos na mesma ficha.',
      'Fiado e débito aparecem na agenda antes de o paciente sentar.',
    ],
  },
} as const;

export const recursosCopy = {
  selo: 'Recursos',
  titulo: 'Tudo que recepção, dentista e financeiro precisam.',
  texto:
    'Cada módulo conversa com o outro: agendamento vira lançamento, tratamento vira evolução, débito vira recebimento.',
  itens: [
    {
      numero: '01',
      chave: 'agenda',
      titulo: 'Agenda que não trava',
      texto:
        'Visão por dia, semana e lista. Várias cadeiras e profissionais, encaixes, confirmações e lembretes automáticos. Débito em aberto visível antes de o paciente sentar.',
      tags: ['Dia e semana', 'Encaixes', 'Lembretes'],
    },
    {
      numero: '02',
      chave: 'prontuario',
      titulo: 'Prontuário completo',
      texto:
        'Odontograma permanente e decídua, HOF, evoluções, anamnese por link e documentos com modelos prontos — receita, atestado, contrato.',
      tags: ['Odontograma', 'HOF', 'Anamnese por link', 'Documentos'],
    },
    {
      numero: '03',
      chave: 'financeiro',
      titulo: 'Financeiro integrado',
      texto:
        'Entradas dos atendimentos caem sozinhas no caixa. Despesas, categorias, comissões por profissional, taxas de maquininha e relatórios prontos para imprimir.',
      tags: ['Caixa', 'Comissões', 'Relatórios'],
    },
    {
      numero: '04',
      chave: 'orcamentos',
      titulo: 'Orçamentos',
      texto:
        'Funil comercial, procedimentos aprovados e acompanhamento de cada oportunidade até fechar.',
      tags: ['Funil', 'Aprovação'],
    },
    {
      numero: '05',
      chave: 'proteses',
      titulo: 'Próteses',
      texto:
        'Kanban por etapa, checklist por tipo de trabalho e prazos à vista. Laboratório e clínica na mesma tela.',
      tags: ['Kanban', 'Checklist'],
    },
    {
      numero: '06',
      chave: 'whatsapp',
      titulo: 'WhatsApp e mensagens',
      texto:
        'Confirmação, lembrete, pós-consulta e aniversário automáticos, com envios agendados e conversas a partir da ficha do paciente.',
      tags: ['Automáticas', 'Agendadas', 'Conversas'],
    },
    {
      numero: '07',
      chave: 'equipe',
      titulo: 'Equipe e permissões',
      texto:
        'Perfis por cargo e por módulo, comissões por profissional e visão separada por unidade. Multi-clínica de verdade.',
      tags: ['Permissões', 'Multiunidade'],
    },
    {
      numero: '08',
      chave: 'desktop',
      titulo: 'Desktop offline',
      texto:
        'Aplicativo para Windows com banco local: se a internet cair, a clínica continua. Sincroniza quando a conexão volta.',
      tags: ['Windows', 'Offline'],
    },
  ],
} as const;

export const agendaExemplo = [
  { hora: '09:00', nome: 'Marina Alves', proc: 'Limpeza · Dra. Marina', estado: 'Confirmada' },
  { hora: '10:30', nome: 'Carlos Mendes', proc: 'Canal · Dr. Rafael', estado: 'Confirmado' },
  { hora: '14:00', nome: 'Juliana Costa', proc: 'Retorno orto · Dra. Marina', estado: 'Aguardando' },
] as const;

export const missaoCopy = {
  selo: 'A missão',
  titulo: 'Menos planilha. Mais cadeira ocupada.',
  texto: 'Feito para quem atende o dia inteiro — não para quem configura software.',
  botao: { rotulo: 'Ver os planos', href: '#planos' },
} as const;

export const diaTipicoCopy = {
  selo: 'Como funciona',
  titulo: 'Um dia típico no Ortus.',
  texto:
    'Sem copiar valor de um sistema pro outro. O fluxo é o da clínica — o software só acompanha.',
  passos: [
    { hora: '08:45', titulo: 'Lembrete enviado', texto: 'Lembrete automático para a consulta das 09h.' },
    { hora: '09:52', titulo: 'Atendimento concluído', texto: 'Limpeza de R$ 180 registrada no financeiro via Pix.' },
    { hora: '10:15', titulo: 'Prótese atualizada', texto: 'Coroa unitária movida para a etapa “Prova” no kanban.' },
    { hora: '18:00', titulo: 'Dia fechado', texto: 'Relatório pronto para imprimir e backup automático feito.' },
  ],
} as const;

export const planosCopy = {
  selo: 'Planos',
  titulo: 'Preço claro, sem surpresa.',
  texto:
    'Cobrança fixa por clínica, sem taxa por paciente. Escolha o plano, pague por Pix ou cartão e sua conta nasce na hora.',
  rodape: 'Cancelamento sem multa · Seus dados ficam disponíveis por 90 dias após o cancelamento.',
} as const;

export const faqCopy = {
  selo: 'Dúvidas',
  titulo: 'Perguntas que sempre chegam.',
  texto: 'Se a sua não estiver aqui, é só chamar no WhatsApp ou escrever para contato@ortus.digital.',
  itens: [
    {
      pergunta: 'Preciso instalar algo?',
      resposta:
        'Não. O Ortus funciona direto no navegador. Para quem quer trabalhar sem internet, existe também o aplicativo para Windows, com banco local que sincroniza quando a conexão volta.',
    },
    {
      pergunta: 'Funciona no celular?',
      resposta:
        'Sim. Agenda, ficha do paciente e financeiro abrem no navegador do celular. Para o odontograma, tablet ou computador é mais confortável.',
    },
    {
      pergunta: 'Vocês cobram por paciente?',
      resposta:
        'Não. A mensalidade é fixa por clínica, sem taxa por paciente, e você escolhe o plano conforme o tamanho da equipe.',
    },
    {
      pergunta: 'Dá para usar em mais de uma unidade?',
      resposta:
        'Sim. O plano Clínica inclui multiclínicas: cada unidade tem a sua visão, e o administrador consegue consolidar tudo.',
    },
    {
      pergunta: 'Meus dados ficam seguros?',
      resposta:
        'Sim. Cada clínica enxerga apenas os próprios dados (isolamento no banco), com conexão criptografada e backup automático. A clínica é controladora dos dados e o Ortus é operador, conforme a LGPD.',
    },
    {
      pergunta: 'Como funciona o pagamento?',
      resposta:
        'Escolha o plano, pague por Pix ou cartão pelo Mercado Pago e a conta de administrador nasce na hora.',
    },
    {
      pergunta: 'Posso cancelar quando quiser?',
      resposta:
        'Pode, sem multa. O acesso vai até o fim do ciclo pago e os dados ficam disponíveis por 90 dias para exportação.',
    },
    {
      pergunta: 'O WhatsApp é integrado?',
      resposta:
        'Sim. O Ortus tem uma aba de WhatsApp com conversas, mensagens automáticas (confirmação, lembrete, pós-consulta e aniversário) e envios agendados.',
    },
  ],
} as const;

export const ctaFinalCopy = {
  selo: 'Vamos começar?',
  titulo: 'Vamos deixar a sua clínica em ordem?',
  texto:
    'Escolha o plano, pague por Pix ou cartão e comece agora. Se preferir, fale com a gente primeiro.',
  primario: { rotulo: 'Começar agora', href: '/checkout' },
  secundario: { rotulo: 'Falar com a gente' },
} as const;

export const footerCopy = {
  texto: 'Gestão para clínicas odontológicas: agenda, prontuário, orçamentos, financeiro e WhatsApp num só lugar.',
  colunas: [
    {
      titulo: 'Explorar',
      itens: [
        { rotulo: 'Recursos', href: '#recursos' },
        { rotulo: 'Como funciona', href: '#como-funciona' },
        { rotulo: 'Planos', href: '#planos' },
        { rotulo: 'Dúvidas', href: '#duvidas' },
        { rotulo: 'Voltar ao topo', href: '#inicio' },
      ],
    },
    {
      titulo: 'Conta',
      itens: [
        { rotulo: 'Entrar', href: '/login' },
        { rotulo: 'Começar agora', href: '/checkout' },
      ],
    },
    {
      titulo: 'Legal',
      itens: [
        { rotulo: 'Termos de Uso', href: '/termos' },
        { rotulo: 'Política de Privacidade', href: '/privacidade' },
      ],
    },
    {
      titulo: 'Contato',
      itens: [{ rotulo: 'contato@ortus.digital', href: 'mailto:contato@ortus.digital' }],
    },
  ],
  copia: '© 2026 Ortus Digital · Recode Systems Ltda.',
  assinatura: 'Feito para quem cuida de sorrisos.',
} as const;

export const CONTATO_EMAIL = 'contato@ortus.digital';
