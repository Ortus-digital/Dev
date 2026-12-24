import type { ArquivoNaFila, ConflitoSyncUI, PassoSync, PedacoSync } from '@/lib/local/cliente';
import { listarMarcacoesOdontograma } from '@/lib/odontogram/marcacoes';
import type { LegacyToothState } from '@/lib/odontogram/types';
import { formatarDinheiro } from '@/lib/orcamentos';

/**
 * O que a tela de Sincronização escreve sobre cada item da lista. Só funções
 * puras: recebem o item e devolvem texto.
 */

/** Nome que a clínica reconhece para cada tabela sincronizada. */
const TABELAS: Record<string, string> = {
  pacientes: 'Paciente',
  agendamentos: 'Agendamento',
  paciente_tratamentos: 'Tratamento do paciente',
  paciente_anamneses: 'Anamnese',
  paciente_evolucoes: 'Evolução',
  paciente_documentos: 'Documento',
  paciente_debitos: 'Débito',
  orcamentos: 'Orçamento',
  metas_vendas: 'Meta de vendas',
  orcamento_itens: 'Item de orçamento',
  orcamento_contatos: 'Contato do comercial',
  tarefas: 'Tarefa',
  despesas: 'Lançamento financeiro',
  kanban_colunas: 'Coluna de próteses',
  kanban_cartoes: 'Pedido de prótese',
  configuracoes_clinica: 'Configuração da clínica',
  especialidades: 'Especialidade',
  planos: 'Plano',
  tratamentos_base: 'Tratamento',
  planos_tratamentos: 'Preço do plano',
  profissionais: 'Profissional',
  profissionais_clinicas: 'Vínculo com a clínica',
  profissionais_horarios: 'Horário do profissional',
  permissoes_modulos: 'Permissão',
  comissoes_regras: 'Regra de comissão',
  comissoes_lancamentos: 'Comissão',
  lembretes_agenda: 'Lembrete',
  notificacoes: 'Notificação',
  anamnese_links: 'Link de anamnese',
  convites_equipe: 'Convite',
  clinicas: 'Clínica',
  whatsapp_agendadas: 'Mensagem agendada',
  whatsapp_envios: 'Envio do WhatsApp',
  whatsapp_mensagens: 'Mensagem do WhatsApp',
};

/** Nomes em que só trocar `_` por espaço não basta (acento, abreviação, nome antigo). */
const CAMPOS: Record<string, string> = {
  titulo: 'Título',
  descricao: 'Descrição',
  observacoes: 'Observações',
  observacao: 'Observação',
  email: 'E-mail',
  cpf: 'CPF',
  rg: 'RG',
  cep: 'CEP',
  cnpj: 'CNPJ',
  endereco: 'Endereço',
  numero: 'Número',
  profissao: 'Profissão',
  responsavel_nome: 'Nome do responsável',
  responsavel_telefone: 'Telefone do responsável',
  responsavel_id: 'Responsável',
  profissional_id: 'Profissional',
  comercial_id: 'Comercial',
  status: 'Situação',
  valor: 'Valor',
  preco: 'Preço',
  data_hora: 'Data e hora',
  data_limite: 'Prazo',
  duracao: 'Duração',
  duracao_minutos: 'Duração (min)',
  proximo_contato: 'Próximo contato',
  motivo_recusa: 'Motivo da recusa',
  numero_carteirinha: 'Número da carteirinha',
  foto_url: 'Foto',
  ficha_medica: 'Ficha',
  texto_livre: 'Observações da ficha',
  anamnese: 'Observações clínicas',
  condicoes: 'Condições',
  medicamentos: 'Medicamentos',
  odontograma: 'Odontograma',
  marcacoes_hof: 'Harmonização facial, marcação',
  hof_fotos: 'Harmonização facial, foto',
  tratamentos_registrados: 'Tratamentos registrados',
  sessao: 'Sessão',
  angulo: 'Ângulo',
  pode_acessar: 'Acesso',
};

/** Palavras que o banco guarda sem acento. */
const ACENTOS: Record<string, string> = { concluido: 'concluído', media: 'média', saida: 'saída' };

/** Carimbos, números internos e o lugar do ponto no desenho não ajudam ninguém a decidir. */
const INTERNOS = new Set(['id', 'legacy_id', 'updated_at', 'created_at', 'criado_em', 'atualizado_em', 'clinica_id', 'x', 'y', 'storagePath', 'dataUrl']);
const DINHEIRO = /^(valor|preco|desconto|taxa_valor)(_|$)/;
/** Dizem qual é o registro, na ordem em que ajudam mais. */
const REFERENCIAS = ['nome', 'titulo', 'procedimento', 'descricao', 'texto', 'chave', 'data_hora', 'status', 'valor'];

type Versao = Record<string, unknown> | null;
export type Campo = { rotulo: string; aqui: string; nuvem: string };
/** `profissionais`: id → nome, para a tela não mostrar números. */
type Nomes = { profissionais?: Map<string, string> };

const maiuscula = (texto: string) => texto.charAt(0).toUpperCase() + texto.slice(1);
const legivel = (nome: string) => CAMPOS[nome] ?? maiuscula(nome.replace(/_id$/, '').replace(/_/g, ' '));

export const nomeDaTabela = (tabela: string) => TABELAS[tabela] ?? maiuscula(tabela.replace(/_/g, ' '));

export function quando(iso?: string | null): string {
  if (!iso) return '—';
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return '—';
  return data.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** O odontograma inteiro, dente a dente. */
function dentesEscritos(odontograma: object): string {
  const dentes = Object.entries(odontograma).filter(([, dente]) => dente && typeof dente === 'object');
  return listarMarcacoesOdontograma(Object.fromEntries(dentes) as Record<string, LegacyToothState>)
    .map(({ num, resumo }) => `Dente ${num}: ${resumo}`).join('. ') || 'Sem marcação';
}

/** A ficha inteira, parte a parte, sem as vazias. */
function fichaEscrita(ficha: object, nomes: Nomes): string {
  return Object.entries(ficha).filter(([parte, valor]) => !INTERNOS.has(parte) && valor && (typeof valor !== 'object' || Object.keys(valor).length))
    .map(([parte, valor]) => `${legivel(parte)}: ${valorEscrito(parte, valor, nomes)}`).join('. ') || '(vazio)';
}

function valorEscrito(campo: string, valor: unknown, nomes: Nomes): string {
  if (valor === null || valor === undefined || valor === '') return '(vazio)';
  if (typeof valor === 'boolean') return valor ? 'Sim' : 'Não';
  if (campo === 'foto_url') return 'Outra foto';
  if (campo === 'profissional_id' || campo === 'responsavel_id' || campo === 'comercial_id') return nomes.profissionais?.get(String(valor)) ?? 'Outra pessoa';
  if (campo.endsWith('_id')) return 'Outro registro';
  if (typeof valor === 'number') return DINHEIRO.test(campo) ? formatarDinheiro(valor) : valor.toLocaleString('pt-BR');
  if (Array.isArray(valor)) return valor.length ? valor.map((item) => valorEscrito('', item, nomes)).join(', ') : '(vazio)';
  if (typeof valor === 'object') {
    if (campo === 'odontograma') return dentesEscritos(valor);
    if (campo === 'ficha_medica') return fichaEscrita(valor, nomes);
    const partes = Object.entries(valor).filter(([nome, v]) => !INTERNOS.has(nome) && v !== null && v !== '' && typeof v !== 'object');
    return partes.slice(0, 4).map(([nome, v]) => `${legivel(nome)}: ${valorEscrito(nome, v, nomes)}`).join(', ') || '(sem detalhes)';
  }
  const texto = String(valor);
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto.split('-').reverse().join('/');
  if (/^\d{4}-\d{2}-\d{2}T/.test(texto)) return quando(texto);
  // Situação vem como o banco escreve: em_andamento, concluido.
  if (campo === 'status' || campo === 'prioridade' || campo === 'tipo') return maiuscula(ACENTOS[texto] ?? texto.replace(/_/g, ' '));
  return texto;
}

/** Texto comprido aparece quase inteiro: pode ser a única cópia de uma evolução que não subiu. */
const MAIOR_TEXTO = 1_500;

function resumir(campo: string, valor: unknown, nomes: Nomes): string {
  const texto = valorEscrito(campo, valor, nomes);
  return texto.length > MAIOR_TEXTO ? `${texto.slice(0, MAIOR_TEXTO)}…` : texto;
}

/** "Odontograma, dente 16", "Condições", "Telefone". */
function rotuloDoCampo(coluna: string, caminho: PassoSync[] = []): string {
  const passos = caminho.filter((passo): passo is string => typeof passo === 'string');
  if (passos[0] === 'odontograma' && passos[1]) return `Odontograma, dente ${passos[1]}`;
  if (!passos.length) return legivel(coluna);
  return passos.map(legivel).join(', ');
}

/** O valor de um pedaço do registro. Sem ele: foi retirado, ou nunca existiu daquele lado. */
function valorDoPedaco(coluna: string, caminho: PassoSync[] = [], valor: unknown, nomes: Nomes): string {
  if (!caminho.length) return resumir(coluna, valor, nomes);
  if (valor === undefined || valor === null) return caminho[0] === 'odontograma' ? 'Sem marcação' : '(não tem)';
  // Dente que foi limpo continua guardado, como "normal" e sem nada marcado.
  if (caminho[0] === 'odontograma' && caminho.length === 2) return listarMarcacoesOdontograma({ 1: valor as LegacyToothState })[0]?.resumo ?? 'Sem marcação';
  const ultimo = caminho.at(-1);
  return resumir(typeof ultimo === 'string' ? ultimo : '', valor, nomes);
}

/** A lista de condições que passou a existir só interessa quando ela tirou as da ficha antiga e não pôs nenhuma. */
const soCriouALista = ({ nasce, soltas, caminho }: PedacoSync, _i: number, todos: PedacoSync[]) => (
  nasce && (!soltas || todos.some((outro) => outro.caminho.length > 1 && outro.caminho[0] === caminho[0]))
);

/** O que a pessoa tinha mudado numa edição recusada: de quanto para quanto. */
function camposDaEdicao(mudancas: NonNullable<NonNullable<ConflitoSyncUI['operacao']>['mudancas']>, nomes: Nomes): Campo[] {
  return Object.entries(mudancas).filter(([coluna]) => !INTERNOS.has(coluna)).flatMap(([coluna, m]) => (
    (m.json?.filter((...pedaco) => !soCriouALista(...pedaco)) ?? [{ caminho: undefined, de: m.de, para: m.para }]).map(({ caminho, de, para }) => ({
      rotulo: rotuloDoCampo(coluna, caminho),
      aqui: valorDoPedaco(coluna, caminho, para, nomes),
      nuvem: valorDoPedaco(coluna, caminho, de, nomes),
    }))
  ));
}

/** Os campos que a tela mostra, com o valor de cada lado. */
export function camposDoConflito(conflito: ConflitoSyncUI, nomes: Nomes = {}): Campo[] {
  if (conflito.campos?.length) {
    return conflito.campos.map(({ coluna, caminho, nosso, deles }) => ({
      rotulo: rotuloDoCampo(coluna, caminho),
      aqui: valorDoPedaco(coluna, caminho, nosso, nomes),
      nuvem: valorDoPedaco(coluna, caminho, deles, nomes),
    }));
  }
  if (conflito.operacao?.mudancas) return camposDaEdicao(conflito.operacao.mudancas, nomes);

  const { versao_local: local, versao_remota: remota } = conflito;
  let colunas: string[] = [];
  if (local && remota) {
    colunas = [...new Set([...Object.keys(local), ...Object.keys(remota)])]
      .filter((coluna) => !INTERNOS.has(coluna) && JSON.stringify(local[coluna] ?? null) !== JSON.stringify(remota[coluna] ?? null)).slice(0, 6);
  }
  const existente = local || remota;
  if (!colunas.length && existente) colunas = REFERENCIAS.filter((coluna) => existente[coluna] !== undefined && existente[coluna] !== null).slice(0, 4);
  const lado = (versao: Versao, coluna: string) => (versao ? resumir(coluna, versao[coluna], nomes) : 'Registro excluído');
  return colunas.map((coluna) => ({ rotulo: rotuloDoCampo(coluna), aqui: lado(local, coluna), nuvem: lado(remota, coluna) }));
}

/** De quem ou de que é o registro. */
export function identificacao(conflito: ConflitoSyncUI): string {
  const versao = conflito.versao_local || conflito.versao_remota;
  const campo = ['nome', 'titulo', 'procedimento', 'descricao'].find((c) => versao && versao[c]);
  return [campo && versao ? String(versao[campo]) : '', conflito.paciente].filter(Boolean).join(' · ');
}

/** Por que a nuvem recusou. Quando o banco escreveu uma frase para a pessoa, vale a dele. */
const RECUSAS: Record<string, { situacao: string; explicacao: string }> = {
  consulta: {
    situacao: 'Recusada: modo de consulta',
    explicacao: 'A assinatura da clínica está suspensa e a nuvem só aceita leitura. Depois de regularizar em Assinatura, tente enviar de novo.',
  },
  permissao: {
    situacao: 'Recusada por permissão',
    explicacao: 'O seu acesso não permite esta alteração. Fale com o administrador da clínica.',
  },
  regra: {
    situacao: 'A nuvem não aceitou esta alteração',
    explicacao: 'Uma regra do Ortus impede esta alteração.',
  },
  sumiu: {
    situacao: 'O registro não está mais na nuvem',
    explicacao: 'Ele foi excluído em outro computador, ou passou para uma unidade em que você não entra. Se foi excluído, "Tentar enviar de novo" cria o registro outra vez.',
  },
  vinculo: {
    situacao: 'Falta o registro de que esta depende',
    explicacao: 'O paciente (ou outro registro) a que esta alteração pertence não está mais na nuvem.',
  },
  rejeitado: {
    situacao: 'A nuvem recusou esta alteração',
    explicacao: 'A nuvem não aceitou os dados desta alteração.',
  },
};

export type TextosDoConflito = {
  situacao: string;
  explicacao: string;
  local: string;
  remoto: string;
  confirmarLocal: string;
  confirmarRemoto: string;
};

/** Textos do que a pessoa decide: muda quando um lado é exclusão ou quando a nuvem recusou a escrita. */
export function textosDoConflito(conflito: ConflitoSyncUI): TextosDoConflito {
  if (conflito.resolucao === 'recusado') {
    const recusa = RECUSAS[conflito.motivo ?? ''] ?? RECUSAS.rejeitado;
    const exclusao = conflito.operacao?.op === 'delete';
    const inclusao = conflito.operacao?.op === 'insert';
    return {
      situacao: recusa.situacao,
      explicacao: conflito.frase || recusa.explicacao,
      local: exclusao ? 'Tentar excluir de novo' : 'Tentar enviar de novo',
      remoto: exclusao ? 'Desistir de excluir' : 'Descartar',
      confirmarLocal: 'Tentar enviar de novo? Se a nuvem recusar outra vez, isto volta para a lista.',
      confirmarRemoto: exclusao
        ? 'Desistir de excluir? O registro continua como está.'
        : inclusao
          ? 'Descartar? Este registro nunca chegou à nuvem: ele sai deste computador e não volta.'
          : 'Descartar esta alteração? Este computador volta a mostrar o que está na nuvem.',
    };
  }
  const excluir = 'Este lado é a exclusão do registro. Confirmar exclui o registro neste computador e na nuvem.';
  const apagado = conflito.campos?.length ? null : excluir;
  const aprovado = conflito.tabela === 'orcamentos' ? conflito.campos?.find((c) => c.coluna === 'status' && [c.nosso, c.deles].includes('aprovado')) : null;
  return {
    situacao: `Por ora vale: ${conflito.escolhido === 'local' ? 'este computador' : 'a nuvem'}`,
    explicacao: aprovado
      ? 'Se ele não ficar aprovado, a cobrança em aberto e os tratamentos planejados que a aprovação criou saem junto.'
      : apagado && !conflito.versao_remota ? 'Na nuvem ele foi excluído, ou passou para uma unidade em que você não entra.' : '',
    local: conflito.versao_local || !apagado ? 'Manter este computador' : 'Manter excluído',
    remoto: conflito.versao_remota || !apagado ? 'Manter a nuvem' : 'Manter excluído',
    confirmarLocal: conflito.versao_local || !apagado
      ? 'Manter o que está neste computador? Isto vai para a nuvem e para os outros computadores.'
      : excluir,
    confirmarRemoto: conflito.versao_remota || !apagado
      ? 'Manter o que está na nuvem? O que foi escrito aqui nestes campos é substituído.'
      : excluir,
  };
}

/** O que a pessoa só precisa saber. */
export function textoDoAviso(conflito: ConflitoSyncUI): { titulo: string; texto: string } {
  if (conflito.motivo === 'horario_ocupado') {
    const hora = quando(String(conflito.versao_remota?.data_hora ?? ''));
    return {
      titulo: `Entrou como encaixe${hora === '—' ? '' : `: ${hora}`}`,
      texto: 'Outra pessoa marcou este horário enquanto a sua consulta esperava para subir. As duas estão na agenda: confira com o paciente.',
    };
  }
  if (conflito.motivo === 'orcamento_mudou') {
    const [aqui, agora] = [conflito.versao_local, conflito.versao_remota].map((versao) => formatarDinheiro(Number(versao?.valor_total ?? 0)));
    return {
      titulo: 'O orçamento não ficou aprovado',
      texto: `${aqui === agora ? 'A situação dele mudou em outra tela.' : `O valor dele mudou em outra tela: aqui era ${aqui} e agora é ${agora}.`} Confira com o paciente e aprove de novo em Orçamentos. O que já foi cobrado ou recebido não se repete.`,
    };
  }
  if (conflito.motivo === 'exclusao_recusada') {
    return { titulo: 'Não foi excluído', texto: `${conflito.frase || 'O seu acesso não permite excluir este registro.'} O registro voltou para a lista.` };
  }
  if (conflito.motivo === 'acesso_retirado') {
    const { nome, descartadas } = (conflito.versao_local ?? {}) as { nome?: string | null; descartadas?: Record<string, number> };
    const quais = Object.entries(descartadas ?? {}).map(([tabela, quantos]) => `${nomeDaTabela(tabela)} (${quantos})`).join(', ');
    return {
      titulo: `Você não entra mais ${nome ? `na clínica ${nome}` : 'em uma das clínicas'}`,
      texto: `O acesso foi retirado antes de tudo o que você fez aqui subir, e isto não chegou à nuvem: ${quais}. Avise o administrador da clínica se precisar ser refeito.`,
    };
  }
  return { titulo: nomeDaTabela(conflito.tabela), texto: conflito.frase || '' };
}

/** "Documento raio-x.jpg", "Foto de perfil". O número da frente do nome é do Ortus, não da pessoa. */
export function nomeDoArquivo({ caminho, op }: Pick<ArquivoNaFila, 'caminho' | 'op'>): string {
  const nome = (caminho.split('/').pop() || '').replace(/^\d+[_-]/, '');
  let que = `Documento ${nome}`;
  if (/\/avatar\.jpg$/.test(caminho)) que = 'Foto de perfil';
  else if (/\/hof\//.test(caminho)) que = 'Foto da harmonização facial';
  else if (/^clinicas\//.test(caminho)) que = 'Logo da clínica';
  return op === 'apagar' ? `Exclusão: ${que}` : que;
}
