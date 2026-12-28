'use strict';

/**
 * Espelho local (SQLite) das tabelas que funcionam offline.
 *
 * Fonte única de verdade: o processo principal usa este módulo para criar o
 * schema e para converter valores; o Next local pergunta o schema pelo
 * endpoint `GET /esquema` da API de dados, então não existe cópia divergente.
 *
 * Tipos:
 *   texto  → TEXT
 *   inteiro→ INTEGER
 *   real   → REAL
 *   data   → TEXT ISO-8601 em UTC (timestamptz)
 *   dia    → TEXT "YYYY-MM-DD" (coluna date do Postgres)
 *   json   → TEXT (JSON serializado)
 *   bool   → INTEGER 0/1
 */

/** @typedef {'texto'|'inteiro'|'real'|'data'|'dia'|'json'|'bool'} TipoColuna */

/** @typedef {{
 *   nome: string,
 *   pk: string,
 *   pkTipo: 'uuid'|'inteiro',
 *   colunas: Record<string, string>,
 *   clinicaCol: string|null,
 *   pai?: { tabela: string, fk: string },
 *   porCampo?: boolean,
 *   calculadas?: Record<string, string>,
 *   semDisputa?: string[],
 *   unica?: { colunas: string[], quem: 'nuvem'|'mescla' },
 *   soInclui?: boolean,
 *   comAutor?: boolean,
 *   pedePeloNome?: boolean,
 *   le?: { clinica?: string[], paciente?: string[], minhas?: string },
 *   grava?: { clinica?: string[], paciente?: string[] }
 * }} DefTabela
 *
 * porCampo   → dois computadores mudaram a mesma linha: cada campo se decide sozinho. Sem isto a edição
 *              vale ou não vale inteira (receber um débito muda situação, data e forma de uma vez).
 * calculadas → { coluna: outra }: com `outra` preenchida, a coluna é conta do banco e nunca é disputa.
 * semDisputa → só acompanha as outras colunas: mudou nos dois lados e nada mais está em disputa, vale a da nuvem.
 * unica      → chave que o banco não deixa repetir. Dois computadores criaram o mesmo registro: 'nuvem',
 *              vale o de lá; 'mescla', o daqui vira edição do de lá.
 * soInclui   → sobe, não desce e nunca muda.
 * comAutor   → o banco só aceita o registro no login de quem o fez: espera a pessoa entrar de novo.
 * pedePeloNome → a nuvem tem colunas que não descem (dado pessoal): pede só as que estão aqui.
 * le         → quem lê a linha, com a mesma regra do site: `clinica`, quem tem um destes módulos na clínica dela;
 *              `paciente`, quem tem na clínica de hoje do paciente dela (paciente que mudou de unidade leva a linha,
 *              que continua dizendo a clínica antiga); `minhas`, o próprio profissional. Lista vazia: basta entrar na
 *              clínica. Sem `le`: quem entra na clínica da linha.
 * grava      → quem inclui e muda, com a mesma regra do site, quando a gravação vai junto de outra que a nuvem aceitaria
 *              sozinha: a consulta concluída subiria sem a cobrança dela. Sem `grava`, quem decide é a nuvem, depois.
 */

const CRIADO_EM = { created_at: 'data' };

/**
 * Ordem importa: tabelas pai antes das filhas (o bootstrap baixa nesta ordem
 * e o pull incremental respeita a mesma sequência).
 * @type {Record<string, DefTabela>}
 */
const TABELAS = {
  // ---------------------------------------------------------------------
  // Referência (somente leitura no desktop): nomes de clínica e de
  // profissional precisam existir offline para a agenda e as tarefas não
  // mostrarem apenas ids. O desktop não escreve nelas; elas descem no pull.
  // ---------------------------------------------------------------------
  clinicas: {
    nome: 'clinicas',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: null,
    porCampo: true,
    colunas: {
      id: 'inteiro',
      nome: 'texto',
      cor_tema: 'texto',
      horario_abertura: 'texto',
      horario_fechamento: 'texto',
      created_at: 'data',
      endereco: 'texto',
      rede_id: 'texto',
      is_matriz: 'bool',
      cnpj: 'texto',
      responsavel_nome: 'texto',
      email: 'texto',
      telefone: 'texto',
      horario_inicio: 'texto',
      horario_fim: 'texto',
      fuso_horario: 'texto',
      emitir_notas_em_nome: 'texto',
      logo_url: 'texto',
      cep: 'texto',
      rua: 'texto',
      numero: 'texto',
      complemento: 'texto',
      bairro: 'texto',
      cidade: 'texto',
      uf: 'texto',
      limite_armazenamento_mb: 'inteiro',
      updated_at: 'data',
    },
  },

  profissionais_clinicas: {
    nome: 'profissionais_clinicas',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    colunas: {
      id: 'inteiro',
      profissional_id: 'inteiro',
      clinica_id: 'inteiro',
      created_at: 'data',
      permissao: 'texto',
      // Vínculo criado por convite (migration 20261121_seguranca_reforco): a
      // pessoa nunca é administradora nessa clínica. Quem decide é o servidor.
      convidado: 'bool',
      updated_at: 'data',
    },
  },

  // CPF, endereço, telefone e e-mail da equipe não descem: nenhuma tela do aplicativo usa.
  profissionais: {
    nome: 'profissionais',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: null,
    porCampo: true,
    pedePeloNome: true,
    colunas: {
      id: 'inteiro',
      user_id: 'texto',
      nome: 'texto',
      cargo: 'texto',
      foto_url: 'texto',
      nivel_acesso: 'texto',
      ativo: 'bool',
      is_super_admin: 'bool',
      precisa_trocar_senha: 'bool',
      conselho: 'texto',
      cro: 'texto',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  pacientes: {
    nome: 'pacientes',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    porCampo: true,
    colunas: {
      id: 'texto',
      created_at: 'data',
      nome: 'texto',
      telefone: 'texto',
      clinica_id: 'inteiro',
      email: 'texto',
      data_nascimento: 'dia',
      endereco: 'texto',
      observacoes: 'texto',
      cpf: 'texto',
      rg: 'texto',
      ficha_medica: 'json',
      sexo: 'texto',
      cep: 'texto',
      rua: 'texto',
      numero: 'texto',
      complemento: 'texto',
      bairro: 'texto',
      cidade: 'texto',
      uf: 'texto',
      plano_id: 'texto',
      responsavel_nome: 'texto',
      responsavel_parentesco: 'texto',
      responsavel_telefone: 'texto',
      foto_url: 'texto',
      updated_at: 'data',
    },
  },

  agendamentos: {
    nome: 'agendamentos',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    colunas: {
      id: 'inteiro',
      created_at: 'data',
      paciente_id: 'texto',
      data_hora: 'data',
      duracao_minutos: 'inteiro',
      procedimento: 'texto',
      cor: 'texto',
      status: 'texto',
      observacoes: 'texto',
      valor: 'real',
      clinica_id: 'inteiro',
      profissional_id: 'inteiro',
      desconto: 'real',
      valor_final: 'real',
      tratamento_base_id: 'inteiro',
      valor_bruto: 'real',
      valor_liquido: 'real',
      taxa_id: 'texto',
      taxa_nome: 'texto',
      taxa_percentual: 'real',
      tipo_registro: 'texto',
      data_pagamento: 'data',
      grupo_id: 'texto',
      parte_indice: 'inteiro',
      parte_total: 'inteiro',
      parte_titulo: 'texto',
      tratamento_id: 'texto',
      orcamento_id: 'texto',
      formas: 'json',
      encaixe: 'bool',
      estornado_em: 'data',
      estorno_motivo: 'texto',
      estornado_por_nome: 'texto',
      updated_at: 'data',
    },
  },

  paciente_tratamentos: {
    nome: 'paciente_tratamentos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    pai: { tabela: 'pacientes', fk: 'paciente_id' },
    le: { paciente: ['ficha_paciente', 'orcamentos', 'agenda', 'inteligencia', 'financeiro'] },
    semDisputa: ['legacy_id'],
    colunas: {
      id: 'texto',
      paciente_id: 'texto',
      clinica_id: 'inteiro',
      legacy_id: 'texto',
      procedimento: 'texto',
      dente: 'texto',
      valor: 'real',
      status: 'texto',
      data: 'dia',
      observacoes: 'texto',
      criado_em: 'data',
      updated_at: 'data',
      orcamento_id: 'texto',
      profissional_id: 'inteiro',
    },
  },

  metas_vendas: {
    nome: 'metas_vendas',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['clinica_id', 'mes', 'profissional_id'], quem: 'mescla' },
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      mes: 'dia',
      profissional_id: 'inteiro',
      valor: 'real',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  orcamentos: {
    nome: 'orcamentos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    pai: { tabela: 'pacientes', fk: 'paciente_id' },
    le: { clinica: ['orcamentos', 'ficha_paciente', 'inteligencia', 'financeiro', 'agenda'] },
    // Aprovado nos dois computadores: a hora de cada um não é escolha de ninguém.
    semDisputa: ['status_desde', 'enviado_em', 'aprovado_em', 'recusado_em'],
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      paciente_id: 'texto',
      profissional_id: 'inteiro',
      comercial_id: 'inteiro',
      status: 'texto',
      validade: 'dia',
      valor_total: 'real',
      desconto: 'real',
      observacoes: 'texto',
      status_desde: 'data',
      enviado_em: 'data',
      aprovado_em: 'data',
      recusado_em: 'data',
      motivo_recusa: 'texto',
      proximo_contato: 'dia',
      ultimo_contato_em: 'data',
      criado_por: 'inteiro',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  orcamento_itens: {
    nome: 'orcamento_itens',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    pai: { tabela: 'orcamentos', fk: 'orcamento_id' },
    le: { clinica: ['orcamentos', 'ficha_paciente', 'inteligencia', 'financeiro'] },
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      orcamento_id: 'texto',
      tratamento_base_id: 'inteiro',
      procedimento: 'texto',
      dente: 'texto',
      quantidade: 'inteiro',
      valor_unitario: 'real',
      valor_total: 'real',
      ordem: 'inteiro',
      tratamento_id: 'texto',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  orcamento_contatos: {
    nome: 'orcamento_contatos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    pai: { tabela: 'pacientes', fk: 'paciente_id' },
    le: { clinica: ['orcamentos', 'ficha_paciente', 'inteligencia', 'financeiro'] },
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      paciente_id: 'texto',
      orcamento_id: 'texto',
      motivo: 'texto',
      canal: 'texto',
      resumo: 'texto',
      proximo_contato: 'dia',
      feito_por: 'inteiro',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  paciente_anamneses: {
    nome: 'paciente_anamneses',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: null,
    pai: { tabela: 'pacientes', fk: 'paciente_id' },
    le: { paciente: ['ficha_paciente'] },
    semDisputa: ['legacy_id'],
    colunas: {
      id: 'texto',
      paciente_id: 'texto',
      legacy_id: 'texto',
      modelo_id: 'texto',
      modelo_nome: 'texto',
      data: 'dia',
      preenchido_por: 'texto',
      respostas: 'json',
      perguntas_snapshot: 'json',
      criado_em: 'data',
      atualizado_em: 'data',
      profissional_id: 'inteiro',
      profissional_nome: 'texto',
      autor_user_id: 'texto',
      registrado_em: 'data',
      editado_por_nome: 'texto',
      cancelado_em: 'data',
      cancelado_por_nome: 'texto',
      cancelado_motivo: 'texto',
      updated_at: 'data',
    },
  },

  paciente_evolucoes: {
    nome: 'paciente_evolucoes',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: null,
    pai: { tabela: 'pacientes', fk: 'paciente_id' },
    le: { paciente: ['ficha_paciente'] },
    semDisputa: ['legacy_id'],
    colunas: {
      id: 'texto',
      paciente_id: 'texto',
      legacy_id: 'texto',
      texto: 'texto',
      data: 'dia',
      profissional_nome: 'texto',
      criado_em: 'data',
      profissional_id: 'inteiro',
      autor_user_id: 'texto',
      registrado_em: 'data',
      complemento_de: 'texto',
      cancelado_em: 'data',
      cancelado_por_nome: 'texto',
      cancelado_motivo: 'texto',
      updated_at: 'data',
    },
  },

  paciente_documentos: {
    nome: 'paciente_documentos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: null,
    pai: { tabela: 'pacientes', fk: 'paciente_id' },
    le: { paciente: ['ficha_paciente'] },
    semDisputa: ['legacy_id'],
    colunas: {
      id: 'texto',
      paciente_id: 'texto',
      legacy_id: 'texto',
      nome: 'texto',
      tipo: 'texto',
      storage_path: 'texto',
      meta: 'json',
      criado_em: 'data',
      cancelado_em: 'data',
      cancelado_por_nome: 'texto',
      cancelado_motivo: 'texto',
      updated_at: 'data',
    },
  },

  paciente_debitos: {
    nome: 'paciente_debitos',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    pai: { tabela: 'pacientes', fk: 'paciente_id' },
    // Débito recebido em partes: quanto falta é o valor original menos as partes, e quem soma é o banco.
    calculadas: { valor: 'valor_original' },
    // Parcelado em dois computadores: vale o que chegou antes, e as parcelas do outro voltam com a frase do banco. Cancelado
    // nos dois: a cobrança saiu do mesmo jeito, e o motivo de quem chegou antes fica.
    semDisputa: ['parcela', 'parcelas', 'cancelado_em', 'cancelado_motivo', 'cancelado_por_nome'],
    le: { clinica: ['financeiro', 'inteligencia'], paciente: ['ficha_paciente', 'financeiro', 'orcamentos', 'inteligencia', 'agenda'] },
    grava: { clinica: ['financeiro'], paciente: ['ficha_paciente', 'financeiro', 'orcamentos'] },
    colunas: {
      id: 'inteiro',
      paciente_id: 'texto',
      clinica_id: 'inteiro',
      descricao: 'texto',
      valor: 'real',
      agendamento_id: 'inteiro',
      tratamento_id: 'texto',
      status: 'texto',
      data_pagamento: 'data',
      created_at: 'data',
      updated_at: 'data',
      orcamento_id: 'texto',
      forma_pagamento: 'texto',
      vencimento: 'dia',
      valor_original: 'real',
      valor_liquido: 'real',
      taxa_id: 'texto',
      taxa_nome: 'texto',
      taxa_percentual: 'real',
      formas: 'json',
      profissional_id: 'inteiro',
      origem_debito_id: 'inteiro',
      parcela: 'inteiro',
      parcelas: 'inteiro',
      cancelado_em: 'data',
      cancelado_motivo: 'texto',
      cancelado_por_nome: 'texto',
      estornado_em: 'data',
      estorno_motivo: 'texto',
      estornado_por_nome: 'texto',
    },
  },

  tarefas: {
    nome: 'tarefas',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      titulo: 'texto',
      descricao: 'texto',
      responsavel_id: 'inteiro',
      prioridade: 'texto',
      status: 'texto',
      data_limite: 'dia',
      paciente_id: 'texto',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  configuracoes_clinica: {
    nome: 'configuracoes_clinica',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    porCampo: true,
    unica: { colunas: ['clinica_id', 'chave'], quem: 'mescla' },
    colunas: {
      id: 'inteiro',
      clinica_id: 'inteiro',
      chave: 'texto',
      valor: 'json',
      updated_at: 'data',
    },
  },

  whatsapp_agendadas: {
    nome: 'whatsapp_agendadas',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    le: { clinica: ['ficha_paciente', 'agenda'] },
    colunas: {
      id: 'inteiro',
      clinica_id: 'inteiro',
      paciente_id: 'texto',
      nome: 'texto',
      telefone: 'texto',
      texto: 'texto',
      enviar_em: 'data',
      status: 'texto',
      erro: 'texto',
      enviada_em: 'data',
      criado_por: 'texto',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  whatsapp_envios: {
    nome: 'whatsapp_envios',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['clinica_id', 'chave'], quem: 'nuvem' },
    le: { clinica: ['ficha_paciente', 'agenda'] },
    colunas: {
      id: 'inteiro',
      clinica_id: 'inteiro',
      chave: 'texto',
      tipo: 'texto',
      paciente_id: 'texto',
      nome: 'texto',
      telefone: 'texto',
      texto: 'texto',
      status: 'texto',
      erro: 'texto',
      ...CRIADO_EM,
      updated_at: 'data',
    },
  },


  whatsapp_mensagens: {
    nome: 'whatsapp_mensagens',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['clinica_id', 'wwebjs_id'], quem: 'nuvem' },
    le: { clinica: ['ficha_paciente', 'agenda'] },
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      chat_id: 'texto',
      wwebjs_id: 'texto',
      texto: 'texto',
      tipo: 'texto',
      de_mim: 'bool',
      em: 'data',
      ack: 'inteiro',
      contato_nome: 'texto',
      contato_telefone: 'texto',
      midia_caminho: 'texto',
      midia_tipo: 'texto',
      citacao_texto: 'texto',
      citacao_autor: 'texto',
      citacao_de_mim: 'bool',
      apagada: 'bool',
      criado_por: 'texto',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  // Catálogo clínico. Pais antes dos filhos: um plano criado offline precisa
  // subir antes do paciente ou do preço que aponta para ele.
  especialidades: {
    nome: 'especialidades',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['clinica_id', 'nome'], quem: 'mescla' },
    colunas: {
      id: 'texto',
      nome: 'texto',
      clinica_id: 'inteiro',
      descricao: 'texto',
      ordem: 'inteiro',
      ativo: 'bool',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  planos: {
    nome: 'planos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      nome: 'texto',
      tipo: 'texto',
      ativo: 'bool',
      observacoes: 'texto',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  tratamentos_base: {
    nome: 'tratamentos_base',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['clinica_id', 'nome'], quem: 'mescla' },
    colunas: {
      id: 'inteiro',
      clinica_id: 'inteiro',
      especialidade_id: 'texto',
      nome: 'texto',
      descricao: 'texto',
      aceita_faces: 'bool',
      valor_sugerido: 'real',
      codigo_tuss_padrao: 'texto',
      ativo: 'bool',
      created_at: 'data',
      updated_at: 'data',
      custo_padrao: 'real',
      avaliacao: 'bool',
    },
  },

  planos_tratamentos: {
    nome: 'planos_tratamentos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['plano_id', 'tratamento_id'], quem: 'mescla' },
    colunas: {
      id: 'texto',
      clinica_id: 'inteiro',
      plano_id: 'texto',
      tratamento_id: 'inteiro',
      valor: 'real',
      custo: 'real',
      codigo_tuss: 'texto',
      aceita_faces: 'bool',
      ativo: 'bool',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  profissionais_horarios: {
    nome: 'profissionais_horarios',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['profissional_id', 'clinica_id'], quem: 'mescla' },
    colunas: {
      id: 'inteiro',
      profissional_id: 'inteiro',
      clinica_id: 'inteiro',
      inicio: 'texto',
      fim: 'texto',
      intervalo_minutos: 'inteiro',
      limite_simultaneo: 'inteiro',
      dias_semana: 'json',
      observacoes: 'texto',
      updated_at: 'data',
    },
  },

  permissoes_modulos: {
    nome: 'permissoes_modulos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['profissional_id', 'clinica_id', 'modulo'], quem: 'mescla' },
    colunas: {
      id: 'texto',
      profissional_id: 'inteiro',
      clinica_id: 'inteiro',
      modulo: 'texto',
      pode_acessar: 'bool',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  despesas: {
    nome: 'despesas',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    le: { clinica: ['financeiro', 'inteligencia'] },
    colunas: {
      id: 'inteiro',
      descricao: 'texto',
      valor: 'real',
      data: 'dia',
      categoria: 'texto',
      created_at: 'data',
      tipo_transacao: 'texto',
      clinica_id: 'inteiro',
      tipo: 'texto',
      user_id: 'texto',
      status: 'texto',
      motivo_cancelamento: 'texto',
      cancelado_em: 'data',
      paciente_id: 'texto',
      centro_custo_id: 'texto',
      data_pagamento: 'dia',
      status_anterior: 'texto',
      forma_pagamento: 'texto',
      taxa_id: 'texto',
      taxa_nome: 'texto',
      taxa_percentual: 'real',
      valor_liquido: 'real',
      updated_at: 'data',
    },
  },

  kanban_colunas: {
    nome: 'kanban_colunas',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    colunas: {
      id: 'inteiro',
      clinica_id: 'texto',
      titulo: 'texto',
      ordem: 'inteiro',
      created_at: 'data',
      icone: 'texto',
      checklist_ativo: 'bool',
      exige_provas: 'bool',
      updated_at: 'data',
    },
  },

  kanban_cartoes: {
    nome: 'kanban_cartoes',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    le: { clinica: [], paciente: [] },
    colunas: {
      id: 'inteiro',
      coluna_id: 'inteiro',
      clinica_id: 'texto',
      paciente_nome: 'texto',
      descricao: 'texto',
      tipo_protese: 'texto',
      data_entrega: 'dia',
      valor: 'real',
      created_at: 'data',
      categoria: 'texto',
      cor_dente: 'texto',
      cor_gengiva: 'texto',
      posicao: 'texto',
      checklist: 'json',
      status: 'texto',
      paciente_id: 'texto',
      updated_at: 'data',
    },
  },

  // A coluna `lote` é só do servidor, que envia os e-mails: não desce.
  lembretes_agenda: {
    nome: 'lembretes_agenda',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: 'clinica_id',
    unica: { colunas: ['agendamento_id', 'canal'], quem: 'nuvem' },
    colunas: {
      id: 'inteiro',
      agendamento_id: 'inteiro',
      clinica_id: 'inteiro',
      canal: 'texto',
      enviado_em: 'data',
      updated_at: 'data',
    },
  },

  comissoes_regras: {
    nome: 'comissoes_regras',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    le: { clinica: ['financeiro', 'inteligencia'], minhas: 'profissional_id' },
    colunas: {
      id: 'texto',
      profissional_id: 'inteiro',
      clinica_id: 'inteiro',
      gatilho: 'texto',
      tipo: 'texto',
      valor: 'real',
      ativo: 'bool',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  comissoes_lancamentos: {
    nome: 'comissoes_lancamentos',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    le: { clinica: ['financeiro', 'inteligencia'], minhas: 'profissional_id' },
    colunas: {
      id: 'texto',
      profissional_id: 'inteiro',
      clinica_id: 'inteiro',
      paciente_id: 'texto',
      agendamento_id: 'inteiro',
      regra_id: 'texto',
      descricao: 'texto',
      valor_base: 'real',
      percentual_comissao: 'real',
      valor_comissao: 'real',
      status: 'texto',
      data_pagamento: 'dia',
      origem: 'texto',
      origem_id: 'texto',
      gatilho: 'texto',
      competencia: 'dia',
      pago_por: 'texto',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  notificacoes: {
    nome: 'notificacoes',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: null,
    colunas: {
      id: 'inteiro',
      user_id: 'texto',
      titulo: 'texto',
      mensagem: 'texto',
      lida: 'bool',
      tipo: 'texto',
      created_at: 'data',
      expires_at: 'data',
      updated_at: 'data',
    },
  },

  anamnese_links: {
    nome: 'anamnese_links',
    pk: 'id',
    pkTipo: 'uuid',
    clinicaCol: 'clinica_id',
    le: { paciente: ['ficha_paciente'] },
    colunas: {
      id: 'texto',
      paciente_id: 'texto',
      clinica_id: 'inteiro',
      modelo_id: 'texto',
      token_hash: 'texto',
      expires_at: 'data',
      usado_em: 'data',
      created_at: 'data',
      updated_at: 'data',
    },
  },

  convites_equipe: {
    nome: 'convites_equipe',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: null,
    colunas: {
      id: 'inteiro',
      rede_id: 'texto',
      clinica_ids: 'json',
      convidado_user_id: 'texto',
      convidado_profissional_id: 'inteiro',
      convidado_email: 'texto',
      convidado_nome: 'texto',
      convidante_profissional_id: 'inteiro',
      convidante_nome: 'texto',
      cargo: 'texto',
      mensagem: 'texto',
      status: 'texto',
      criado_em: 'data',
      respondido_em: 'data',
      expires_at: 'data',
      updated_at: 'data',
    },
  },

  // Auditoria do que se faz no aplicativo. Só o dono da plataforma pode lê-la na
  // nuvem, então ela sobe e nunca desce.
  audit_log: {
    nome: 'audit_log',
    pk: 'id',
    pkTipo: 'inteiro',
    clinicaCol: null,
    soInclui: true,
    comAutor: true,
    colunas: {
      id: 'inteiro',
      criado_em: 'data',
      user_id: 'texto',
      profissional_nome: 'texto',
      acao: 'texto',
      entidade: 'texto',
      entidade_id: 'texto',
      detalhes: 'json',
      ip: 'texto',
      user_agent: 'texto',
      updated_at: 'data',
    },
  },
};

/**
 * Ordem de envio e de descida. Pai antes do filho, para um registro criado
 * offline não subir antes da linha da qual ele depende.
 */
const ORDEM_SYNC = [
  'clinicas',
  'profissionais',
  'profissionais_clinicas',
  'especialidades',
  'planos',
  'tratamentos_base',
  'planos_tratamentos',
  'permissoes_modulos',
  'profissionais_horarios',
  'metas_vendas',
  'pacientes',
  // A comissão nasce no banco e aqui só se paga. O pagamento vai antes do recebimento que ela acompanha: desfeito o
  // recebimento, o banco desconta a comissão paga e cancela a que ainda estava a pagar.
  'comissoes_regras',
  'comissoes_lancamentos',
  'configuracoes_clinica',
  'despesas',
  'kanban_colunas',
  'kanban_cartoes',
  // O orçamento vem antes do tratamento, do item e do débito, que apontam para ele. A aprovação dele espera os
  // itens e a cobrança (ver filaEmOrdem, em sync.cjs): orçamento aprovado não muda mais.
  'orcamentos',
  'paciente_tratamentos',
  'orcamento_itens',
  // A consulta aponta para o tratamento e o orçamento; o débito aponta para a consulta.
  'agendamentos',
  'lembretes_agenda',
  'paciente_anamneses',
  'paciente_evolucoes',
  'paciente_documentos',
  'paciente_debitos',
  'orcamento_contatos',
  'tarefas',
  'notificacoes',
  'anamnese_links',
  'convites_equipe',
  'audit_log',
  'whatsapp_agendadas',
  'whatsapp_envios',
  'whatsapp_mensagens',
];

/**
 * Quem aponta para os registros que podem trocar de número: o que outro computador já tinha criado (`unica`) e o que
 * recebeu aqui um número que na nuvem é de outro registro. Estas colunas passam a dizer o número novo.
 */
const APONTAM = {
  especialidades: [['tratamentos_base', 'especialidade_id']],
  tratamentos_base: [['planos_tratamentos', 'tratamento_id'], ['agendamentos', 'tratamento_base_id'], ['orcamento_itens', 'tratamento_base_id']],
  agendamentos: [['paciente_debitos', 'agendamento_id'], ['lembretes_agenda', 'agendamento_id'], ['comissoes_lancamentos', 'agendamento_id']],
  paciente_debitos: [['paciente_debitos', 'origem_debito_id']],
  kanban_colunas: [['kanban_cartoes', 'coluna_id']],
};

/**
 * O que o banco faz, quando um registro é excluído, com quem aponta para ele: `saem` junto, ou `ficam` sem ele. O que
 * ainda vai subir deste computador segue a mesma regra, senão a nuvem recusaria uma consulta por causa de um
 * procedimento que saiu do catálogo. (Conferido com o banco em _ambiente-teste/aplicativo-banco.mjs.)
 */
const AO_EXCLUIR = {
  especialidades: { ficam: [['tratamentos_base', 'especialidade_id']] },
  tratamentos_base: { saem: [['planos_tratamentos', 'tratamento_id']], ficam: [['agendamentos', 'tratamento_base_id']] },
  planos: { saem: [['planos_tratamentos', 'plano_id']], ficam: [['pacientes', 'plano_id']] },
  kanban_colunas: { saem: [['kanban_cartoes', 'coluna_id']] },
  agendamentos: { saem: [['lembretes_agenda', 'agendamento_id']], ficam: [['paciente_debitos', 'agendamento_id'], ['comissoes_lancamentos', 'agendamento_id']] },
  orcamentos: {
    saem: [['orcamento_itens', 'orcamento_id']],
    ficam: [['paciente_tratamentos', 'orcamento_id'], ['agendamentos', 'orcamento_id'], ['paciente_debitos', 'orcamento_id'], ['orcamento_contatos', 'orcamento_id']],
  },
  paciente_tratamentos: { ficam: [['orcamento_itens', 'tratamento_id'], ['agendamentos', 'tratamento_id'], ['paciente_debitos', 'tratamento_id']] },
  pacientes: {
    // O que só quem lê o paciente lê. O resto (consultas, débitos, orçamentos) tem o aviso de exclusão de cada um, e
    // continua na unidade antiga quando ele só mudou de unidade.
    saem: [['paciente_anamneses', 'paciente_id'], ['paciente_evolucoes', 'paciente_id'], ['paciente_documentos', 'paciente_id'], ['paciente_tratamentos', 'paciente_id'], ['anamnese_links', 'paciente_id']],
    ficam: [['tarefas', 'paciente_id'], ['kanban_cartoes', 'paciente_id'], ['comissoes_lancamentos', 'paciente_id'], ['whatsapp_agendadas', 'paciente_id'], ['whatsapp_envios', 'paciente_id']],
  },
};

/** Colunas que guardam JSON e precisam de parse/stringify na borda. */
const COLUNAS_JSON = Object.fromEntries(
  Object.values(TABELAS).map((t) => [
    t.nome,
    Object.entries(t.colunas).filter(([, tipo]) => tipo === 'json').map(([nome]) => nome),
  ]),
);

/** @param {string} tabela */
function def(tabela) {
  const t = Object.prototype.hasOwnProperty.call(TABELAS, tabela) ? TABELAS[tabela] : null;
  // Quem lê separa "não existe neste computador" de falha de verdade pelo código.
  if (!t) throw Object.assign(new Error(`Tabela não sincronizada: ${tabela}`), { status: 404, codigo: 'fora_do_computador' });
  return t;
}

/** SQL do CREATE TABLE a partir da definição. */
function sqlCriacao(tabela) {
  const t = def(tabela);
  const tipoSql = {
    texto: 'TEXT',
    inteiro: 'INTEGER',
    real: 'REAL',
    data: 'TEXT',
    dia: 'TEXT',
    json: 'TEXT',
    bool: 'INTEGER',
  };
  const colunas = Object.entries(t.colunas).map(([nome, tipo]) => {
    if (nome === t.pk) return `"${nome}" ${tipoSql[tipo]} PRIMARY KEY`;
    return `"${nome}" ${tipoSql[tipo]}`;
  });
  return `CREATE TABLE IF NOT EXISTS "${tabela}" (${colunas.join(', ')});`;
}

module.exports = { TABELAS, ORDEM_SYNC, APONTAM, AO_EXCLUIR, COLUNAS_JSON, def, sqlCriacao };
