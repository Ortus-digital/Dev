/**
 * Textos e imagens da landing. Troque os placeholders quando o conteúdo estiver pronto.
 * Caminho de imagem vazio mostra o bloco cinza no lugar da foto.
 */

export const landingConteudo = {
  marca: {
    nome: 'Nome',
    cargo: 'Cargo',
    foto: '',
  },
  hero: {
    dica: 'Texto de apoio',
    linha1Antes: 'Título',
    linha1Depois: 'Ideias',
    linha2Antes: 'Destaque',
    linha2Depois: 'Final',
    selo: 'Selo',
    rodape: 'Texto de rolagem',
  },
  marcas: {
    rotulo: 'Rótulo das marcas',
    itens: ['Marca 1', 'Marca 2', 'Marca 3', 'Marca 4', 'Marca 5', 'Marca 6', 'Marca 7', 'Marca 8'],
  },
  trabalhos: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apoio da seção de trabalhos.',
    itens: [
      { categoria: 'Categoria', titulo: 'Projeto 1', cliente: 'Cliente', ano: '2026', imagem: '' },
      { categoria: 'Categoria', titulo: 'Projeto 2', cliente: 'Cliente', ano: '2026', imagem: '' },
      { categoria: 'Categoria', titulo: 'Projeto 3', cliente: 'Cliente', ano: '2025', imagem: '' },
      { categoria: 'Categoria', titulo: 'Projeto 4', cliente: 'Cliente', ano: '2025', imagem: '' },
      { categoria: 'Categoria', titulo: 'Projeto 5', cliente: 'Cliente', ano: '2025', imagem: '' },
      { categoria: 'Categoria', titulo: 'Projeto 6', cliente: 'Cliente', ano: '2024', imagem: '' },
    ],
  },
  sobre: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apresentação. Troque este parágrafo pelo conteúdo definitivo.',
    foto: '',
    ferramentasRotulo: 'Rótulo',
    ferramentas: ['Item 1', 'Item 2', 'Item 3', 'Item 4', 'Item 5', 'Item 6'],
    reconhecimentoRotulo: 'Rótulo',
    reconhecimentos: [
      { titulo: 'Reconhecimento 1', ano: '2026' },
      { titulo: 'Reconhecimento 2', ano: '2025' },
      { titulo: 'Reconhecimento 3', ano: '2024' },
    ],
  },
  servicos: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apoio da seção de serviços.',
    dica: 'Texto de rolagem',
    itens: [
      { curto: '01', titulo: 'Serviço 1', texto: 'Descrição do serviço. Troque este texto depois.', imagem: '' },
      { curto: '02', titulo: 'Serviço 2', texto: 'Descrição do serviço. Troque este texto depois.', imagem: '' },
      { curto: '03', titulo: 'Serviço 3', texto: 'Descrição do serviço. Troque este texto depois.', imagem: '' },
    ],
  },
  diferenciais: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apoio da seção de diferenciais.',
    itens: [
      { valor: '+00', rotulo: 'rótulo', texto: 'diferencial', imagem: '' },
      { valor: 'Item', rotulo: '', texto: 'diferencial', imagem: '' },
      { valor: '+00', rotulo: 'rótulo', texto: 'diferencial', imagem: '' },
      { valor: '00h', rotulo: 'rótulo', texto: 'diferencial', imagem: '' },
      { valor: 'Item', rotulo: '', texto: 'diferencial', imagem: '' },
      { valor: 'Item', rotulo: '', texto: 'diferencial', imagem: '' },
      { valor: 'Item', rotulo: '', texto: 'diferencial', imagem: '' },
    ],
  },
  depoimentos: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apoio da seção de depoimentos.',
    destaque: {
      texto: 'Depoimento em destaque. Troque este texto depois.',
      nome: 'Nome',
      cargo: 'Cargo',
      foto: '',
    },
    itens: [
      { texto: 'Depoimento. Troque este texto depois.', nome: 'Nome', cargo: 'Cargo', foto: '' },
      { texto: 'Depoimento. Troque este texto depois.', nome: 'Nome', cargo: 'Cargo', foto: '' },
    ],
  },
  precos: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apoio da seção de preços.',
    itens: [
      { periodo: 'Plano 1', preco: 'R$ 0', ciclo: '/ período', texto: 'Descrição do plano. Troque este texto depois.', acao: 'Ação' },
      { periodo: 'Plano 2', preco: 'R$ 0', ciclo: '/ período', texto: 'Descrição do plano. Troque este texto depois.', acao: 'Ação' },
      { periodo: 'Plano 3', preco: 'R$ 0', ciclo: '/ período', texto: 'Descrição do plano. Troque este texto depois.', acao: 'Ação' },
    ],
  },
  faq: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apoio da seção de perguntas.',
    itens: [
      { pergunta: 'Pergunta 1', resposta: 'Resposta. Troque este texto depois.' },
      { pergunta: 'Pergunta 2', resposta: 'Resposta. Troque este texto depois.' },
      { pergunta: 'Pergunta 3', resposta: 'Resposta. Troque este texto depois.' },
      { pergunta: 'Pergunta 4', resposta: 'Resposta. Troque este texto depois.' },
      { pergunta: 'Pergunta 5', resposta: 'Resposta. Troque este texto depois.' },
      { pergunta: 'Pergunta 6', resposta: 'Resposta. Troque este texto depois.' },
    ],
  },
  contato: {
    selo: 'Selo',
    titulo: 'Título da seção',
    tituloForte: 'destaque',
    texto: 'Texto de apoio da seção de contato.',
    campo: 'Seu e-mail',
    enviar: 'Enviar',
    emailRotulo: 'E-mail',
    email: 'email@exemplo.com',
    localRotulo: 'Local',
    local: 'Cidade',
    statusRotulo: 'Status',
    status: 'Status',
  },
  rodape: {
    texto: 'Texto curto do rodapé. Troque este texto depois.',
    email: 'email@exemplo.com',
    nome: 'Nome',
    sobrenome: 'Sobrenome',
    copia: '© 2026 Nome. Todos os direitos reservados.',
    redes: [
      { rotulo: 'Rede 1', href: '#' },
      { rotulo: 'Rede 2', href: '#' },
    ],
  },
} as const;

export const landingNav = [
  { rotulo: 'Início', href: '#inicio' },
  { rotulo: 'Trabalhos', href: '#trabalhos' },
  { rotulo: 'Serviços', href: '#servicos' },
  { rotulo: 'Preços', href: '#precos' },
  { rotulo: 'Contato', href: '#contato' },
] as const;

export const landingMenuRodape = [
  { rotulo: 'Trabalhos', href: '#trabalhos' },
  { rotulo: 'Sobre', href: '#sobre' },
  { rotulo: 'Serviços', href: '#servicos' },
  { rotulo: 'Diferenciais', href: '#diferenciais' },
  { rotulo: 'Preços', href: '#precos' },
  { rotulo: 'FAQ', href: '#faq' },
  { rotulo: 'Contato', href: '#contato' },
] as const;
