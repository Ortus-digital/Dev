'use client';

/**
 * Popup único de consulta: marcar (busca do topo, Início, Pacientes, ficha e Agenda) e editar (Agenda).
 * Quem confere o horário e grava é useMarcarConsulta.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Trash2, UserPlus, X } from 'lucide-react';
import { dados as tabelas } from '@/lib/local/consulta';
import { fetchUserEquipe, type ProfissionalEquipe } from '@/lib/clinicScoped';
import { mesmaRede, unidadeDaConsulta, unidadesDaRede, veTodosNaClinica, type PessoaDaAgenda } from '@/lib/agendaAcesso';
import { useModulos } from '@/lib/useModulos';
import { lerTudo } from '@/lib/paginar';
import { getClinicLabel, useClinica } from '@/app/context/ClinicaContext';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { carregarPaciente, type PacienteBusca } from '@/lib/buscaPaciente';
import { carregarHorarioProfissional } from '@/lib/horarioProfissional';
import { carregarConfig } from '@/lib/configClinica';
import { DURACAO_PADRAO, OPCOES_DURACAO, duracaoValida, horaDe, textoDuracao } from '@/lib/regrasHorario';
import { planoNaUnidade, procedimentosDoPaciente, valorNaAgenda, type LinhaPreco, type PlanoDaUnidade } from '@/lib/precoTratamento';
import { semAcento } from '@/lib/textoBusca';
import { coberturaDoOrcamento, type Cobertura } from '@/lib/db/orcamentos';
import { VALOR_EM_DEBITOS, cobrancaDaConsulta } from '@/lib/debitosPaciente';
import { lerDinheiro } from '@/lib/dinheiro';
import { SEM_PAGAMENTO, pagamentoDesfeito } from '@/lib/recebimentoAgendamento';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import CustomSelect from '@/components/ui/CustomSelect';
import { opcoesDeClinica, unidadeERede } from '@/components/ui/opcoesDeClinica';
import CampoData from '@/components/ui/CampoData';
import CampoHora from '@/components/ui/CampoHora';
import Modal from '@/components/ui/Modal';
import BuscaPaciente from '@/components/forms/BuscaPaciente';
import ProcedureCombobox, { type ProcedimentoOption } from '@/components/forms/ProcedureCombobox';
import { usePatientActionModal } from '@/components/PatientActionModal';
import { lerPessoaDaAgenda } from '@/components/agenda/pessoaDaAgenda';
import { excluirConsulta, useMarcarConsulta } from '@/components/agenda/useMarcarConsulta';
import { BotaoChamar } from '@/components/chamadas/BotaoChamar';
import { StatusGoogleConsulta } from '@/components/google/AvisoGoogleAgenda';
import ModalConcluirAtendimento from '@/components/financeiro/ModalConcluirAtendimento';

/** Linha de `agendamentos` aberta para editar. */
export type ConsultaExistente = {
  id: number | string;
  data_hora: string;
  paciente_id?: string | null;
  clinica_id?: number | string | null;
  profissional_id?: number | string | null;
  duracao_minutos?: number | null;
  procedimento?: string | null;
  tratamento_base_id?: number | null;
  tratamento_id?: string | null;
  orcamento_id?: string | null;
  valor?: number | string | null;
  valor_final?: number | string | null;
  desconto?: number | string | null;
  observacoes?: string | null;
  cor?: string | null;
  status?: string | null;
  encaixe?: boolean | null;
  estornado_em?: string | null;
  estornado_por_nome?: string | null;
  estorno_motivo?: string | null;
  pacientes?: { nome?: string | null } | { nome?: string | null }[] | null;
  profissionais?: { nome?: string | null } | { nome?: string | null }[] | null;
};

/**
 * Com que o popup abre. É também o `detail` do evento `ortus:novo-agendamento`, que abre o popup de qualquer tela:
 * window.dispatchEvent(new CustomEvent<AberturaAgendamento>('ortus:novo-agendamento', { detail: { pacienteId } })).
 */
export type AberturaAgendamento = {
  pacienteId?: string;
  pacienteNome?: string;
  clinicaId?: string;
  profissionalId?: string;
  procedimento?: string;
  observacoes?: string;
  /** AAAA-MM-DD. Sugestão no passado vira hoje, a não ser com `aceitaPassado` (clique num dia da agenda). */
  data?: string;
  aceitaPassado?: boolean;
  /** HH:MM */
  hora?: string;
  /** Tratamento do paciente que esta consulta executa, e o valor dele (a ficha passa). */
  tratamentoId?: string;
  valor?: number | string | null;
  /** Consulta existente: o popup vira edição. */
  agendamento?: ConsultaExistente | null;
};

type Props = AberturaAgendamento & {
  open: boolean;
  onClose: () => void;
  /** Depois de salvar, concluir ou excluir, com a frase pronta para o aviso da tela. */
  onSaved?: (mensagem: string) => void;
};

type Form = {
  clinica_id: string;
  profissional_id: string;
  data: string;
  hora: string;
  duracao: number;
  procedimento: string;
  /** Item do catálogo (o preço e o funil de oportunidades saem dele); '' com texto livre. */
  tratamento_base_id: string;
  valor: string;
  desconto: string;
  observacoes: string;
  status: string;
};

const inputClass = 'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900';
const rotulo = 'mb-1.5 block text-xs font-medium text-neutral-500';
const obrigatorio = <span className="text-red-500">*</span>;

const ROTULO_STATUS: Record<string, string> = {
  agendado: 'Agendado', concluido: 'Concluído', fiado: 'Fiado', faltou: 'Faltou', cancelado: 'Cancelado',
};
const JA_NO_CAIXA = ['concluido', 'fiado'];

const primeiro = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);
const reais = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
/** Valor do banco no campo, com vírgula: 180 vira 180,00. */
const paraCampo = (valor: number | string | null | undefined) => (Number(valor) || 0).toFixed(2).replace('.', ',');

/**
 * De onde veio o preço que está no campo. O sugerido acompanha o procedimento e o convênio; o gravado (na consulta ou
 * no tratamento da ficha) só muda quando a pessoa escolhe outro item da tabela; o digitado nunca muda sozinho.
 */
type OrigemDoPreco = 'sugerido' | 'gravado' | 'digitado';

/** Preços do convênio de um paciente, com o plano de que são: a tabela do convênio anterior não vale para o de agora. */
type TabelaDoConvenio = { plano: string | null; linhas: LinhaPreco[]; falhou: boolean };
const SEM_TABELA: TabelaDoConvenio = { plano: null, linhas: [], falhou: false };

const mesmoTexto = (a: string, b: string | undefined) => semAcento(a).trim() === semAcento(b).trim();
const JA_ATENDIDA = 'Uma consulta deste tratamento já foi atendida. Se esta é outra sessão dele, deixe em R$ 0,00.';
const FALTOU_CONFERIR = 'Não foi possível conferir se este procedimento já está num orçamento aprovado. Confira antes de cobrar.';

function isoLocal(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formInicial(p: Props, clinica: string): Form {
  const a = p.agendamento;
  if (a) {
    const quando = new Date(a.data_hora);
    return {
      clinica_id: a.clinica_id != null ? String(a.clinica_id) : clinica,
      profissional_id: a.profissional_id != null ? String(a.profissional_id) : '',
      data: isoLocal(quando),
      hora: horaDe(quando.getTime()),
      duracao: duracaoValida(a.duracao_minutos),
      procedimento: a.procedimento || '',
      tratamento_base_id: a.tratamento_base_id != null ? String(a.tratamento_base_id) : '',
      valor: paraCampo(a.valor),
      desconto: paraCampo(a.desconto),
      observacoes: a.observacoes || '',
      status: a.status || 'agendado',
    };
  }
  const hoje = isoLocal(new Date());
  return {
    clinica_id: clinica,
    profissional_id: p.profissionalId || '',
    data: p.data && (p.aceitaPassado || p.data >= hoje) ? p.data : hoje,
    hora: p.hora || '08:00',
    duracao: DURACAO_PADRAO,
    procedimento: p.procedimento || '',
    tratamento_base_id: '',
    valor: paraCampo(p.valor),
    desconto: paraCampo(0),
    observacoes: p.observacoes || '',
    status: 'agendado',
  };
}

export default function ModalNovoAgendamento(props: Props) {
  // Ao fechar, quem abriu já limpou as propriedades: o que está na tela continua igual até o popup sumir.
  const [ultimas, setUltimas] = useState(props);
  if (props.open && ultimas !== props) setUltimas(props);
  const p = props.open ? props : ultimas;
  // Cada abertura é um formulário novo, mesmo que o popup anterior ainda esteja saindo da tela.
  const [vez, setVez] = useState({ aberto: props.open, numero: 0 });
  if (vez.aberto !== props.open) setVez({ aberto: props.open, numero: vez.numero + (props.open ? 1 : 0) });
  // O formulário nasce quando o popup abre e some quando ele fecha: nada que chega depois (listas, volta à aba)
  // reescreve o que a pessoa preencheu. Outro paciente, consulta ou horário com o popup aberto é outro formulário.
  // A clínica não entra: a ficha pode descobri-la com o popup já aberto, e quem a põe no campo é o paciente.
  const chave = [vez.numero, p.agendamento?.id, p.pacienteId, p.profissionalId, p.data, p.hora, p.procedimento, p.tratamentoId].join('|');
  // Fechado no meio da gravação, o popup parecia ter desistido, e a consulta entrava na agenda um segundo depois.
  const [gravando, setGravando] = useState(false);
  return (
    <Modal
      open={props.open}
      onClose={props.onClose}
      closeOnBackdrop={!gravando}
      closeOnEscape={!gravando}
      maxWidth="lg"
      hideCloseButton
      zIndex={80}
      /* Celular: folha de largura inteira presa embaixo, com a altura da área visível (dvh) para o rodapé
         com o Salvar não ficar atrás da barra do navegador. No computador vale o máximo padrão do Modal. */
      className="max-sm:p-0"
      panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh] max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-x-0 max-sm:border-b-0"
    >
      <FormularioConsulta key={chave} {...p} aoGravar={setGravando} />
    </Modal>
  );
}

function FormularioConsulta(props: Props & { aoGravar: (gravando: boolean) => void }) {
  const { onClose, onSaved, aoGravar } = props;
  const { activeClinicId, clinics, falhaAoCarregar } = useClinica();
  const { pronto: acessoPronto, pode } = useModulos();
  const { showAlert, showConfirm } = useCustomAlert();
  const { openQuickCapture } = usePatientActionModal();
  const marcar = useMarcarConsulta();

  /** A consulta como está gravada. Muda quando este popup grava e continua aberto (Concluir). */
  const [original, setOriginal] = useState<ConsultaExistente | null>(props.agendamento ?? null);
  const clinicaTravada = !!activeClinicId && activeClinicId !== 'all';
  const clinicaDaTela = clinicaTravada ? String(activeClinicId) : clinics.length === 1 ? String(clinics[0].id) : '';
  // Com uma unidade escolhida no menu, a consulta fica nela, mesmo que o cadastro do paciente seja de outra da rede.
  const [form, setForm] = useState<Form>(() => formInicial(props, clinicaTravada ? clinicaDaTela : props.clinicaId || clinicaDaTela));
  const [paciente, setPaciente] = useState<PacienteBusca | null>(() => {
    const id = original?.paciente_id || props.pacienteId;
    if (!id) return null;
    // Consulta sem o nome: o cadastro é de uma unidade da rede em que a pessoa não entra.
    const nome = primeiro(original?.pacientes)?.nome || props.pacienteNome || (original ? 'Paciente de outra unidade' : 'Paciente');
    return { id: String(id), nome, telefone: null, cpf: null, clinica_id: null, plano_id: null };
  });
  const [lendoPaciente, setLendoPaciente] = useState(paciente !== null);
  const [eu, setEu] = useState<PessoaDaAgenda | null>(null);
  const [equipe, setEquipe] = useState<ProfissionalEquipe[]>([]);
  const [catalogo, setCatalogo] = useState<ProcedimentoOption[] | null>(null);
  const [planos, setPlanos] = useState<PlanoDaUnidade[]>([]);
  const [tabela, setTabela] = useState<TabelaDoConvenio>(SEM_TABELA);
  // Consulta gravada com valor 0 por causa de um orçamento ou débito do paciente.
  const [nasceuCoberta] = useState(!!original && (!!original.orcamento_id || (!!original.tratamento_id && !(Number(original.valor) > 0))));
  const [cobertura, setCobertura] = useState<Cobertura | null>(nasceuCoberta && original?.tratamento_id
    ? { tratamentoId: original.tratamento_id, orcamentoId: original.orcamento_id ?? null, procedimento: original.procedimento || '', aprovadoEm: null, jaAtendida: false, deOutraUnidade: false }
    : null);
  // Consulta já marcada com valor continua cobrando: o aviso aparece, mas quem zera é a pessoa.
  const [cobrarMesmoAssim, setCobrarMesmoAssim] = useState(!!original && !nasceuCoberta);
  const [mexeuNaCobranca, setMexeuNaCobranca] = useState(false);
  /** Paciente e procedimento para os quais a conferência do orçamento falhou. */
  const [semConferir, setSemConferir] = useState<string | null>(null);
  const [origemDoPreco, setOrigemDoPreco] = useState<OrigemDoPreco>(original || props.valor != null ? 'gravado' : 'sugerido');
  const [duracaoManual, setDuracaoManual] = useState(!!original);
  const [lendoDuracao, setLendoDuracao] = useState(false);
  // Na edição, a cobertura é a gravada até a pessoa trocar o paciente ou o procedimento.
  const [trocouAtendimento, setTrocouAtendimento] = useState(!original);
  const [avisos, setAvisos] = useState<string[]>([]);
  // Texto que a ficha mandou ou que a consulta já tinha: aparece, para não ser gravado sem ninguém ver.
  const [mostraObservacoes] = useState(!!form.observacoes.trim());
  const [salvando, setSalvando] = useState(false);
  useEffect(() => {
    aoGravar(salvando);
    return () => aoGravar(false);
  }, [salvando, aoGravar]);
  const [concluindo, setConcluindo] = useState(false);
  const ocupadoRef = useRef(false);
  const naTela = useRef(true);
  useEffect(() => {
    naTela.current = true;
    return () => { naTela.current = false; };
  }, []);

  const mudar = (parte: Partial<Form>) => setForm((atual) => ({ ...atual, ...parte }));
  // Aberto antes de as unidades chegarem, o campo ficava vazio e, com a clínica do menu escolhida, travado.
  useEffect(() => {
    if (clinicaDaTela) setForm((atual) => (atual.clinica_id ? atual : { ...atual, clinica_id: clinicaDaTela }));
  }, [clinicaDaTela]);
  const avisar = useCallback((frase: string) => setAvisos((atual) => (atual.includes(frase) ? atual : [...atual, frase])), []);

  // ------------------------------------------------------------------ leituras
  useEffect(() => {
    let vivo = true;
    lerPessoaDaAgenda()
      .then((pessoa) => { if (vivo) setEu(pessoa); })
      .catch((erro) => { if (vivo) avisar(fraseDeErro(erro, 'Não foi possível conferir o seu acesso. Feche e abra de novo.')); });
    fetchUserEquipe({ exigir: true })
      .then((pessoas) => { if (vivo) setEquipe(pessoas.filter((x) => x.is_super_admin !== true)); })
      .catch(() => { if (vivo) avisar('Não foi possível carregar a equipe. Confira a internet, feche e abra de novo.'); });
    return () => { vivo = false; };
  }, [avisar]);

  // O paciente que veio pronto traz só id e nome: o convênio e a clínica dele vêm do banco.
  const pacienteVeioPronto = useRef(paciente?.id ?? null);
  useEffect(() => {
    const id = pacienteVeioPronto.current;
    if (!id) return;
    let vivo = true;
    carregarPaciente(id)
      .then((p) => {
        if (!vivo) return;
        if (!p) {
          // Na edição o nome gravado continua na tela; para marcar, sem o cadastro não há o que gravar.
          if (original) return;
          setPaciente((atual) => (atual?.id === id ? null : atual));
          avisar('Este paciente não foi encontrado nas suas unidades. Escolha outro.');
          return;
        }
        setPaciente((atual) => (atual?.id === p.id ? p : atual));
      })
      .catch(() => { if (vivo) avisar('Não foi possível ler o convênio do paciente. Confira o valor.'); })
      .finally(() => { if (vivo) setLendoPaciente(false); });
    return () => { vivo = false; };
    // Só ao abrir: outra consulta ou outro paciente é outro formulário (a chave do popup).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!form.clinica_id) return;
    let vivo = true;
    setCatalogo(null);
    const clinica = Number(form.clinica_id);
    Promise.all([
      lerTudo<ProcedimentoOption>((de, ate) => tabelas.from('tratamentos_base')
        .select('id, nome, valor_sugerido')
        .eq('clinica_id', clinica).eq('ativo', true)
        .order('nome').order('id').range(de, ate)),
      tabelas.from('planos').select('id, nome, tipo, ativo').eq('clinica_id', clinica),
    ])
      .then(([itens, pl]) => {
        if (pl.error) throw pl.error;
        if (!vivo) return;
        setCatalogo(itens);
        setPlanos((pl.data || []) as PlanoDaUnidade[]);
      })
      .catch(() => {
        if (!vivo) return;
        // Sem catálogo dá para marcar escrevendo o procedimento; só o preço não vem sozinho.
        setCatalogo([]);
        avisar('Não foi possível carregar os procedimentos. Escreva o nome e confira o valor.');
      });
    return () => { vivo = false; };
  }, [form.clinica_id, avisar]);

  // Cadastro em outra unidade: o convênio é de lá, e o daqui se acha pelo nome. Sem ele aqui, o preço sairia pelo
  // Particular sem ninguém saber.
  const planoDeFora = catalogo !== null && paciente?.plano_id && !planos.some((p) => p.id === paciente.plano_id) ? paciente.plano_id : null;
  /** Vazio quando é o Particular de lá, ou quando não deu para ler. */
  const [lidoDeFora, setLidoDeFora] = useState<{ plano: string; nome: string } | null>(null);
  useEffect(() => {
    if (!planoDeFora) return;
    let vivo = true;
    const ler = async () => {
      const { data, error } = await tabelas.from('planos').select('nome, tipo').eq('id', planoDeFora).maybeSingle();
      if (error) throw error;
      const lido = data as { nome?: string | null; tipo?: string | null } | null;
      if (vivo) setLidoDeFora({ plano: planoDeFora, nome: !lido || lido.tipo === 'particular' ? '' : lido.nome || 'convênio' });
    };
    ler().catch(() => {
      if (!vivo) return;
      setLidoDeFora({ plano: planoDeFora, nome: '' });
      avisar('Não foi possível ler o convênio do paciente. Confira o valor.');
    });
    return () => { vivo = false; };
  }, [planoDeFora, avisar]);
  const convenioDeFora = planoDeFora && lidoDeFora?.plano === planoDeFora ? lidoDeFora.nome : '';
  const lendoConvenio = !!planoDeFora && lidoDeFora?.plano !== planoDeFora;
  const plano = planoNaUnidade(planos, paciente?.plano_id, convenioDeFora);
  const convenioId = plano && plano.tipo !== 'particular' ? plano.id : null;
  // Só a tabela do convênio deste paciente: a de todos os planos passa de 1000 linhas e vinha cortada.
  useEffect(() => {
    if (!convenioId) return;
    let vivo = true;
    lerTudo<LinhaPreco>((de, ate) => tabelas.from('planos_tratamentos')
      .select('plano_id, tratamento_id, valor, ativo')
      .eq('plano_id', convenioId)
      .order('tratamento_id').range(de, ate))
      .then((linhas) => { if (vivo) setTabela({ plano: convenioId, linhas, falhou: false }); })
      .catch(() => {
        if (!vivo) return;
        setTabela({ plano: convenioId, linhas: [], falhou: true });
        avisar('Não foi possível ler os preços do convênio. Confira o valor.');
      });
    return () => { vivo = false; };
  }, [convenioId, avisar]);

  // Duração sugerida: o intervalo da agenda do profissional; sem horário cadastrado, a "Consulta (min)" das Configurações.
  useEffect(() => {
    if (duracaoManual || !form.clinica_id) return;
    let vivo = true;
    setLendoDuracao(true);
    Promise.all([
      form.profissional_id ? carregarHorarioProfissional(form.clinica_id, form.profissional_id) : null,
      carregarConfig<{ duracao_consulta_padrao?: number } | null>(form.clinica_id, 'preferencias', undefined, null),
    ])
      .then(([horario, preferencias]) => {
        if (vivo) setForm((atual) => ({ ...atual, duracao: duracaoValida(horario?.intervalo || preferencias?.duracao_consulta_padrao) }));
      })
      .catch(() => undefined) // só a sugestão: quem confere o horário lê de novo ao salvar, e lá a falha aparece
      .finally(() => { if (vivo) setLendoDuracao(false); });
    return () => { vivo = false; };
  }, [form.clinica_id, form.profissional_id, duracaoManual]);

  // ------------------------------------------------------------- quem pode o quê
  // Mesma tabela do banco: marca quem tem Agenda ou Ficha do paciente na clínica; exclui quem tem Agenda.
  const podeMarcar = (clinica: string) => !acessoPronto || pode(['agenda', 'ficha_paciente'], clinica);
  const semAcesso = !!form.clinica_id && !podeMarcar(form.clinica_id);
  const podeExcluir = !acessoPronto || pode('agenda', form.clinica_id);
  const clinicasOferecidas = clinics.filter((c) => String(c.id) === form.clinica_id || podeMarcar(String(c.id)));

  /** De quem é a agenda que a pessoa marca nesta clínica: a de todos ou só a dela (lib/agendaAcesso.ts). */
  const marcaParaTodos = (clinica: string) => !!eu && (!eu.profissionalId || veTodosNaClinica(eu, clinics.find((c) => String(c.id) === clinica)));
  const escolheProfissional = marcaParaTodos(form.clinica_id);
  const meuId = eu?.profissionalId || '';
  useEffect(() => {
    if (!eu || escolheProfissional || original || !meuId) return;
    setForm((atual) => (atual.profissional_id === meuId ? atual : { ...atual, profissional_id: meuId }));
  }, [eu, escolheProfissional, original, meuId]);

  const daClinica = equipe.filter((p) => p.clinicas?.some((c) => String(c.id) === form.clinica_id));
  const opcoesProfissional = daClinica
    .filter((p) => escolheProfissional || String(p.id) === form.profissional_id)
    .map((p) => ({ value: String(p.id), label: p.nome }));
  if (form.profissional_id && !opcoesProfissional.some((o) => o.value === form.profissional_id)) {
    // Quem saiu da clínica (ou é da equipe do Ortus) continua sendo o profissional desta consulta.
    const nome = equipe.find((p) => String(p.id) === form.profissional_id)?.nome || primeiro(original?.profissionais)?.nome;
    opcoesProfissional.unshift({ value: form.profissional_id, label: nome || (eu && equipe.length ? 'Fora da equipe' : 'Carregando…') });
  }
  const nomeProfissional = daClinica.find((p) => String(p.id) === form.profissional_id)?.nome ?? null;

  // ---------------------------------------------------------- procedimento e preço
  const tabelaPronta = !convenioId || tabela.plano === convenioId;
  const tabelaFalhou = !!convenioId && tabelaPronta && tabela.falhou;
  const linhasDaTabela = convenioId && tabelaPronta ? tabela.linhas : SEM_TABELA.linhas;
  const procedimentos = useMemo(
    // Enquanto a tabela do convênio não chega (ou se ela falhou), ninguém aparece como fora do convênio.
    () => procedimentosDoPaciente(catalogo ?? [], tabelaPronta && !tabelaFalhou ? plano : null, linhasDaTabela),
    [catalogo, plano, linhasDaTabela, tabelaPronta, tabelaFalhou],
  );
  const itemDoCatalogo = procedimentos.find((t) => String(t.id) === form.tratamento_base_id) ?? null;

  // Procedimento que veio escrito (ficha, HOF) e existe no catálogo: liga ao item, para o preço e o funil.
  useEffect(() => {
    if (!catalogo?.length || form.tratamento_base_id || !form.procedimento || !trocouAtendimento) return;
    const igual = catalogo.find((t) => mesmoTexto(t.nome, form.procedimento));
    if (igual) setForm((atual) => ({ ...atual, tratamento_base_id: String(igual.id) }));
  }, [catalogo, form.tratamento_base_id, form.procedimento, trocouAtendimento]);

  const jaRecebida = JA_NO_CAIXA.includes(original?.status || '');
  // O valor do que já foi recebido é o do caixa: só muda depois de desfazer o recebimento (ou de reabrir a consulta).
  const valorTravado = original?.status === 'concluido' && JA_NO_CAIXA.includes(form.status);

  // O tratamento que a ficha mandou vale enquanto o paciente e o procedimento são os que ela mandou.
  const tratamentoId = props.tratamentoId && paciente?.id === props.pacienteId && mesmoTexto(form.procedimento, props.procedimento)
    ? props.tratamentoId : null;
  const chaveCobertura = !jaRecebida && !(nasceuCoberta && !trocouAtendimento) && paciente && (tratamentoId || form.procedimento.trim())
    ? `${paciente.id}|${tratamentoId || ''}|${form.tratamento_base_id}|${form.procedimento.trim()}`
    : '';
  const conferencia = useRef<{ chave: string; pronta: Promise<Cobertura | null> } | null>(null);
  const lerCobertura = (pacienteId: string) => coberturaDoOrcamento(pacienteId, {
    procedimento: form.procedimento.trim(), tratamentoBaseId: form.tratamento_base_id || null, tratamentoId,
  });
  function usarCobertura(c: Cobertura | null) {
    setCobertura(c);
    // Já atendido, o mais provável é ser outro igual (a limpeza do ano seguinte), que é cobrado.
    if (c?.jaAtendida) setCobrarMesmoAssim(true);
  }
  useEffect(() => {
    if (trocouAtendimento) {
      setCobertura(null);
      setCobrarMesmoAssim(false);
    }
    if (!chaveCobertura || !paciente) return;
    let vivo = true;
    const timer = window.setTimeout(() => {
      const pronta = lerCobertura(paciente.id);
      conferencia.current = { chave: chaveCobertura, pronta };
      pronta
        .then((c) => { if (vivo) usarCobertura(c); })
        .catch(() => { if (vivo) setSemConferir(chaveCobertura); });
    }, 300);
    return () => { vivo = false; window.clearTimeout(timer); };
    // A chave já reúne paciente e procedimento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveCobertura, trocouAtendimento]);
  const coberta = !!cobertura && !cobrarMesmoAssim;

  /** Preço da tabela para este paciente; null sem item da tabela, sem preço nela ou enquanto ela não chega. */
  const precoDeTabela = !tabelaPronta || tabelaFalhou || lendoPaciente || lendoConvenio ? null : valorNaAgenda(itemDoCatalogo, plano, linhasDaTabela);
  const buscandoPreco = !!itemDoCatalogo && origemDoPreco === 'sugerido' && !coberta && (lendoPaciente || lendoConvenio || !tabelaPronta);
  useEffect(() => {
    if (origemDoPreco !== 'sugerido' || valorTravado || buscandoPreco) return;
    const sugestao = paraCampo(precoDeTabela);
    setForm((atual) => (atual.valor === sugestao ? atual : { ...atual, valor: sugestao }));
  }, [precoDeTabela, origemDoPreco, valorTravado, buscandoPreco]);

  /** Quem continua escolhido quando a clínica muda: só quem atende nela. Quem atende marca na própria agenda. */
  function profissionalEm(clinica: string) {
    if (!eu) return form.profissional_id;
    if (!marcaParaTodos(clinica)) return meuId;
    const atende = equipe.length === 0
      || equipe.some((p) => String(p.id) === form.profissional_id && p.clinicas?.some((c) => String(c.id) === clinica));
    return atende ? form.profissional_id : '';
  }

  function escolherProcedimento(nome: string, item?: ProcedimentoOption | null) {
    mudar({ procedimento: nome, tratamento_base_id: item ? String(item.id) : '' });
    // Só outro item da tabela traz preço novo. Escrever ou corrigir o nome à mão não mexe no valor que já está lá.
    if (item) setOrigemDoPreco((origem) => (origem === 'digitado' ? origem : 'sugerido'));
    setTrocouAtendimento(true);
  }

  function escolherPaciente(p: PacienteBusca | null) {
    pacienteVeioPronto.current = null;
    setLendoPaciente(false);
    setPaciente(p);
    if (itemDoCatalogo) setOrigemDoPreco((origem) => (origem === 'digitado' ? origem : 'sugerido'));
    setTrocouAtendimento(true);
  }

  function irParaClinica(clinica: string) {
    mudar({ clinica_id: clinica, profissional_id: profissionalEm(clinica), tratamento_base_id: '' });
  }

  function escolherClinica(clinica: string) {
    if (clinica === form.clinica_id) return;
    if (paciente?.clinica_id && mesmaRede(paciente.clinica_id, clinica, clinics) === false) escolherPaciente(null);
    irParaClinica(clinica);
  }

  // Sem unidade escolhida, vale a do cadastro do paciente; e o de outra rede só pode ser marcado na dele. Aqui, e não na
  // escolha, porque o cadastro e a lista de unidades podem chegar depois.
  if (!original || paciente?.id !== String(original.paciente_id ?? '')) {
    const certa = unidadeDaConsulta(form.clinica_id, paciente?.clinica_id, clinics);
    if (certa !== form.clinica_id) irParaClinica(certa);
  }

  // ------------------------------------------------------------- valor em Débitos
  // Recebida em parte ou parcelada, o dinheiro da consulta mora em Débitos: por aqui ela não se reabre nem se exclui.
  const [emDebitos, setEmDebitos] = useState<'conferindo' | 'nao' | 'sim'>(jaRecebida ? 'conferindo' : 'nao');
  const idGravada = original ? Number(original.id) : null;
  useEffect(() => {
    if (!jaRecebida || idGravada === null) return;
    let vivo = true;
    cobrancaDaConsulta(idGravada)
      .then((cobranca) => { if (vivo) setEmDebitos(cobranca ? 'sim' : 'nao'); })
      .catch(() => { if (vivo) setEmDebitos('nao'); }); // quem muda a situação ou exclui confere de novo na hora
    return () => { vivo = false; };
  }, [jaRecebida, idGravada]);

  async function semCobrancaEmDebitos(): Promise<boolean> {
    if (idGravada === null) return true;
    try {
      if (!(await cobrancaDaConsulta(idGravada))) return true;
      setEmDebitos('sim');
      await showAlert(VALOR_EM_DEBITOS, { type: 'warning' });
    } catch (erro) {
      await showAlert(fraseDeErro(erro, 'Não foi possível conferir se há cobrança em Débitos. Confira a internet e tente de novo.'), { type: 'error' });
    }
    return false;
  }

  // ------------------------------------------------------------------- gravação
  const valor = coberta ? 0 : lerDinheiro(form.valor);
  const desconto = coberta ? 0 : lerDinheiro(form.desconto);
  const total = Math.round((valor - desconto) * 100) / 100;
  const valorGravado = Number(original?.valor_final ?? original?.valor) || 0;

  /** Grava o que está no popup. false quando faltou algo ou a pessoa desistiu do horário. */
  async function gravar(status: string): Promise<boolean> {
    const falta = [
      !form.clinica_id && 'a clínica', !paciente && 'o paciente', !form.data && 'a data', !form.hora && 'a hora', !form.procedimento.trim() && 'o procedimento',
    ].filter(Boolean) as string[];
    if (falta.length || !paciente) {
      await showAlert(`Falta preencher ${falta.join(', ').replace(/, ([^,]*)$/, ' e $1')}.`, { type: 'warning' });
      return false;
    }
    if (valor < 0 || desconto < 0) {
      await showAlert('Valor e desconto não podem ser negativos.', { type: 'warning' });
      return false;
    }
    if (desconto > valor) {
      await showAlert('O desconto é maior que o valor.', { type: 'warning' });
      return false;
    }
    // Salvou antes de a conferência do orçamento responder: espera, para não cobrar de novo o que já foi cobrado.
    if (trocouAtendimento && chaveCobertura && !cobertura && !cobrarMesmoAssim && semConferir !== chaveCobertura) {
      try {
        const achada = await (conferencia.current?.chave === chaveCobertura ? conferencia.current.pronta : lerCobertura(paciente.id));
        if (achada) {
          usarCobertura(achada);
          await showAlert(achada.jaAtendida
            ? `${JA_ATENDIDA} Confira e salve de novo.`
            : 'Este procedimento já é cobrado em outro lugar (orçamento aprovado ou débito do paciente), e a consulta ficou em R$ 0,00. Confira e salve de novo.', { type: 'info' });
          return false;
        }
      } catch {
        setSemConferir(chaveCobertura);
        if (valor > 0) {
          await showAlert(`${FALTOU_CONFERIR} Para marcar assim mesmo, salve de novo.`, { type: 'warning' });
          return false;
        }
      }
    }
    const desfaz = jaRecebida && !JA_NO_CAIXA.includes(status);
    if (desfaz) {
      if (!(await semCobrancaEmDebitos())) return false;
      const texto = original?.status === 'fiado'
        ? `Esta consulta está com ${reais(valorGravado)} em aberto. Mudar para ${ROTULO_STATUS[status]} tira essa cobrança. Continuar?`
        : valorGravado > 0
          ? `Esta consulta já foi concluída e está no caixa. Mudar para ${ROTULO_STATUS[status]} tira o valor do caixa. Continuar?`
          : `Esta consulta já foi concluída. Mudar para ${ROTULO_STATUS[status]}?`;
      if (!(await showConfirm(texto, { title: 'Mudar a situação', type: 'warning', confirmLabel: 'Mudar' }))) return false;
    }

    // De qual tratamento e orçamento é a consulta. Sem trocar o atendimento nem a cobrança, continua o gravado.
    const vinculo = original && !trocouAtendimento && !mexeuNaCobranca
      ? { tratamento_id: original.tratamento_id ?? null, orcamento_id: original.orcamento_id ?? null }
      : coberta && cobertura
        ? { tratamento_id: cobertura.tratamentoId, orcamento_id: cobertura.orcamentoId }
        : { tratamento_id: tratamentoId, orcamento_id: null };
    // Sair de "concluída" leva a marca de quem desfez o recebimento; sem ela o banco recusa apagar o que entrou no caixa.
    const extra = !desfaz ? undefined
      : original?.status === 'concluido' ? pagamentoDesfeito(`Mudou para ${ROTULO_STATUS[status]} na Agenda`) : { ...SEM_PAGAMENTO };
    try {
      const r = await marcar({
        id: original?.id,
        clinica_id: form.clinica_id,
        paciente_id: paciente.id,
        profissional_id: form.profissional_id || null,
        profissional: nomeProfissional,
        data: form.data,
        hora: form.hora,
        duracao: form.duracao,
        procedimento: form.procedimento,
        tratamento_base_id: form.tratamento_base_id ? Number(form.tratamento_base_id) : null,
        valor,
        desconto,
        observacoes: form.observacoes,
        cor: original?.cor,
        status,
        ...vinculo,
        extra,
      }, original);
      if (r.situacao !== 'salva') return false;
      setOriginal((atual) => (atual ? { ...atual, ...r.linha } : atual));
      return true;
    } catch (erro) {
      await showAlert(fraseDeErro(erro, 'Não foi possível salvar a consulta. Confira os dados e tente de novo.'), { type: 'error' });
      return false;
    }
  }

  /** Um segundo toque enquanto a conferência ou a gravação está em curso gravaria duas vezes. */
  async function umaVez(acao: () => Promise<void>) {
    if (ocupadoRef.current) return;
    ocupadoRef.current = true;
    setSalvando(true);
    try { await acao(); } finally { ocupadoRef.current = false; setSalvando(false); }
  }

  /** Avisa a tela e fecha. Quem já fechou à mão pode estar com outra consulta aberta: essa não se fecha. */
  function terminar(mensagem: string) {
    onSaved?.(mensagem);
    if (naTela.current) onClose();
  }

  const salvar = () => umaVez(async () => { if (await gravar(form.status)) terminar('Agendamento salvo.'); });

  /** Concluir (ou receber o fiado): grava o que mudou com a situação de antes e pergunta do pagamento. */
  const concluir = () => umaVez(async () => {
    if (await gravar(original?.status || 'agendado')) setConcluindo(true);
  });

  const excluir = () => umaVez(async () => {
    if (!original || !(await semCobrancaEmDebitos())) return;
    const aviso = original.status === 'fiado'
      ? `Esta consulta está com ${reais(valorGravado)} em aberto. Excluir apaga a consulta e a cobrança. Quer excluir?`
      : original.status === 'concluido'
        ? valorGravado > 0
          ? 'Esta consulta já está no caixa. Excluir tira o valor de lá e apaga a consulta. Quer excluir?'
          : 'Esta consulta já foi concluída. Excluir apaga o registro dela. Quer excluir?'
        : 'Tem certeza que deseja excluir este agendamento?';
    if (!(await showConfirm(aviso, { title: 'Excluir', type: 'error', confirmLabel: 'Excluir' }))) return;
    try {
      await excluirConsulta(original.id, original.status);
    } catch (erro) {
      await showAlert(fraseDeErro(erro, 'Não foi possível excluir o agendamento.'), { type: 'error' });
      return;
    }
    terminar('Agendamento excluído.');
  });

  // ----------------------------------------------------------------------- tela
  const fim = form.data && form.hora ? new Date(`${form.data}T${form.hora}:00`).getTime() + form.duracao * 60_000 : NaN;
  const duracoes = OPCOES_DURACAO.includes(form.duracao) ? OPCOES_DURACAO : [...OPCOES_DURACAO, form.duracao].sort((a, b) => a - b);
  const idsClinicas = form.clinica_id ? unidadesDaRede(form.clinica_id, clinics) : clinicasOferecidas.map((c) => c.id);
  const naoConferiu = !!chaveCobertura && semConferir === chaveCobertura && !cobertura;
  const recados = [
    ...(falhaAoCarregar && clinics.length === 0 ? ['Não foi possível carregar as unidades. Confira a internet: o Ortus tenta de novo sozinho.'] : []),
    ...(semAcesso ? ['Seu acesso não permite marcar consulta nesta clínica. Fale com quem administra.'] : []),
    ...(!original && clinicaTravada && form.clinica_id !== clinicaDaTela ? [`Este paciente é de outra rede: a consulta fica em ${getClinicLabel(clinics.find((c) => String(c.id) === form.clinica_id))}.`] : []),
    ...avisos,
    ...(trocouAtendimento && convenioDeFora && !plano ? [`O convênio do paciente (${convenioDeFora}) não está cadastrado nesta unidade. Confira o valor.`] : []),
    ...(naoConferiu ? [FALTOU_CONFERIR] : []),
  ];
  // O preço digitado fica; o da tabela aparece ao lado, para a pessoa comparar.
  const precoDiferente = !coberta && !valorTravado && trocouAtendimento && origemDoPreco !== 'sugerido' && precoDeTabela !== null
    && Number(precoDeTabela) !== valor ? Number(precoDeTabela) : null;
  // Sem esperar, quem salva depressa numa internet lenta grava sem o profissional, sem o preço ou com a duração errada.
  const preparando = buscandoPreco || (lendoDuracao && !duracaoManual) || (!original && (!eu || (!!form.clinica_id && catalogo === null)));
  const situacaoPresa = emDebitos !== 'nao';

  return (
    <>
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:px-6">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">{original ? 'Editar agendamento' : 'Novo agendamento'}</h2>
          <p className="mt-0.5 text-xs font-medium text-neutral-400">Paciente, horário e procedimento.</p>
        </div>
        <button type="button" onClick={onClose} disabled={salvando} className="-mr-2 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 disabled:opacity-40 sm:m-0 md:h-auto md:w-auto md:p-2" aria-label="Fechar"><X size={18} /></button>
      </div>

      {/* Só o miolo rola; cabeçalho e rodapé ficam fixos. No celular cada campo ocupa a linha inteira. */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
        {recados.map((recado) => (
          <p key={recado} role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{recado}</p>
        ))}
        <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2">
          <div>
            <span className={rotulo}>Clínica {obrigatorio}</span>
            <CustomSelect value={form.clinica_id} onChange={escolherClinica} disabled={clinicaTravada} options={opcoesDeClinica(clinicasOferecidas)} placeholder="Selecione..." />
          </div>
          <div>
            <span className={rotulo}>Profissional</span>
            <CustomSelect
              value={form.profissional_id}
              onChange={(v) => mudar({ profissional_id: v })}
              disabled={!escolheProfissional}
              options={escolheProfissional ? [{ value: '', label: 'Qualquer um' }, ...opcoesProfissional] : opcoesProfissional}
              placeholder="Qualquer um"
            />
          </div>
          <div className="sm:col-span-2">
            <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-neutral-500">
              <span>Paciente {obrigatorio}</span>
              <button type="button" onClick={() => openQuickCapture(form.clinica_id || null, { aoCadastrar: escolherPaciente })} className="alvo-toque inline-flex items-center gap-1 font-medium text-neutral-700 hover:text-neutral-900"><UserPlus size={12} /> Novo</button>
            </div>
            <BuscaPaciente
              value={paciente?.id || ''}
              nome={paciente?.nome}
              onChange={escolherPaciente}
              clinicaIds={idsClinicas}
              nomeDaClinica={idsClinicas.length < 2 ? undefined : (id) => unidadeERede(clinics.find((c) => String(c.id) === String(id)))}
              onCadastrar={(nome) => openQuickCapture(form.clinica_id || null, { nome, aoCadastrar: escolherPaciente })}
            />
          </div>
          <div>
            <span className={rotulo}>Data {obrigatorio}</span>
            <CampoData value={form.data} onChange={(data) => mudar({ data })} />
          </div>
          <div className="grid grid-cols-2 gap-x-3">
            <div>
              <span className={rotulo}>Hora {obrigatorio}</span>
              <CampoHora permiteVazio passo={15} value={form.hora} onChange={(hora) => mudar({ hora })} />
            </div>
            <div>
              <span className={rotulo}>Duração</span>
              <CustomSelect
                value={String(form.duracao)}
                onChange={(v) => { setDuracaoManual(true); mudar({ duracao: Number(v) }); }}
                options={duracoes.map((m) => ({ value: String(m), label: textoDuracao(m) }))}
              />
            </div>
            {Number.isFinite(fim) && <p className="col-span-2 mt-1.5 text-xs text-neutral-500">Termina às {horaDe(fim)}.</p>}
          </div>
          <div className="sm:col-span-2">
            <span className={rotulo}>Procedimento {obrigatorio}</span>
            <ProcedureCombobox clinicaId={form.clinica_id} carregando={catalogo === null} tratamentos={procedimentos} value={form.procedimento} onChange={escolherProcedimento} />
          </div>
        </div>

        {cobertura && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-700">
            <span className="min-w-0 flex-1">
              {cobertura.jaAtendida && !coberta ? JA_ATENDIDA : (
                <>
                  {!cobertura.orcamentoId ? 'Este tratamento já tem um débito lançado para o paciente.'
                    : `Este procedimento está num orçamento aprovado ${cobertura.deOutraUnidade ? 'em outra unidade' : 'do paciente'}.`}
                  {coberta ? ' A consulta fica em R$ 0,00 para o valor não entrar duas vezes no caixa.' : ' O valor abaixo será cobrado além dele.'}
                  {coberta && cobertura.deOutraUnidade && ' Se ele já foi feito lá, toque em Cobrar mesmo assim.'}
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => {
                setCobrarMesmoAssim(coberta);
                setMexeuNaCobranca(true);
                // Veio com zero por causa da cobertura: cobrando, vale o preço da tabela. O que a pessoa digitou volta como estava.
                if (coberta && origemDoPreco === 'gravado' && lerDinheiro(form.valor) === 0) setOrigemDoPreco('sugerido');
              }}
              className="alvo-toque shrink-0 text-sm font-medium text-neutral-900 underline underline-offset-2"
            >
              {coberta ? 'Cobrar mesmo assim' : 'Deixar em R$ 0,00'}
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-3">
          <label>
            <span className={rotulo}>Valor (R$)</span>
            <input inputMode="decimal" disabled={coberta || valorTravado} value={coberta ? paraCampo(0) : form.valor} onFocus={(e) => e.target.select()} onChange={(e) => { setOrigemDoPreco('digitado'); mudar({ valor: e.target.value }); }} className={`${inputClass} disabled:bg-neutral-100 disabled:text-neutral-500`} placeholder="0,00" />
          </label>
          <label>
            <span className={rotulo}>Desconto (R$)</span>
            <input inputMode="decimal" disabled={coberta || valorTravado} value={coberta ? paraCampo(0) : form.desconto} onFocus={(e) => e.target.select()} onChange={(e) => mudar({ desconto: e.target.value })} className={`${inputClass} disabled:bg-neutral-100 disabled:text-neutral-500`} placeholder="0,00" />
          </label>
          <div>
            <span className={rotulo}>Total</span>
            <p className={`flex h-10 items-center text-sm font-medium ${total < 0 ? 'text-red-600' : 'text-neutral-900'}`}>{reais(total)}</p>
          </div>
          {buscandoPreco && <p role="status" className="text-xs text-neutral-500 sm:col-span-3">Buscando o preço da tabela…</p>}
          {precoDiferente !== null && (
            <p className="text-xs text-neutral-500 sm:col-span-3">
              Na tabela: {reais(precoDiferente)}.{' '}
              <button type="button" onClick={() => setOrigemDoPreco('sugerido')} className="alvo-toque font-medium text-neutral-900 underline underline-offset-2">Usar este valor</button>
            </p>
          )}
          {valorTravado && emDebitos !== 'sim' && <p className="text-xs text-neutral-500 sm:col-span-3">Para mudar o valor, desfaça o recebimento no Financeiro.</p>}
        </div>

        {mostraObservacoes && (
          <label className="block">
            <span className={rotulo}>Observações</span>
            <textarea rows={2} value={form.observacoes} onChange={(e) => mudar({ observacoes: e.target.value })} className="box-border w-full resize-none rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 outline-none focus:border-neutral-900" />
          </label>
        )}

        {original && (
          <div className="space-y-3 border-t border-black/5 pt-4">
            <div>
              <span className={rotulo}>Situação</span>
              <div className="flex flex-wrap gap-1.5">
                {['agendado', ...(jaRecebida ? [original.status as string] : []), 'faltou', 'cancelado'].map((st) => (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={form.status === st}
                    disabled={situacaoPresa && st !== original.status}
                    onClick={() => mudar({ status: st })}
                    className={`h-9 rounded-md border px-3 text-sm font-medium disabled:opacity-40 max-md:h-10 ${form.status === st ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 text-neutral-600 hover:bg-neutral-50'}`}
                  >
                    {ROTULO_STATUS[st] || st}
                  </button>
                ))}
                {['agendado', 'fiado'].includes(original.status || 'agendado') && (
                  <button type="button" onClick={concluir} disabled={salvando || preparando || semAcesso} className="h-9 rounded-md border border-neutral-900 px-3 text-sm font-medium text-neutral-900 hover:bg-neutral-50 disabled:opacity-60 max-md:h-10">
                    {original.status === 'fiado' ? 'Receber' : 'Concluir atendimento'}
                  </button>
                )}
              </div>
              {emDebitos === 'sim' && <p className="mt-2 text-xs text-neutral-600">{VALOR_EM_DEBITOS}</p>}
              {original.estornado_em && original.status !== 'concluido' && (
                <p className="mt-2 break-words text-xs text-neutral-500">
                  Recebimento desfeito{original.estornado_por_nome ? ` por ${original.estornado_por_nome}` : ''} em {new Date(original.estornado_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}{original.estorno_motivo ? `: ${original.estorno_motivo}` : ''}.
                </p>
              )}
            </div>
            {form.data === hojeNoFuso() && form.clinica_id && (
              <div className="flex items-center gap-2">
                <BotaoChamar clinicaId={Number(form.clinica_id)} agendamentoId={Number(original.id)} compacto />
                <span className="text-xs text-neutral-500">Chama o paciente na TV da sala de espera.</span>
              </div>
            )}
            <StatusGoogleConsulta agendamentoId={Number(original.id)} />
          </div>
        )}
      </div>

      {/* Celular: os botões dividem a largura inteira, com 44px de altura. */}
      <div className="flex shrink-0 items-center gap-3 border-t border-black/5 px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-6 sm:py-4">
        {original && podeExcluir && (
          <button type="button" onClick={excluir} disabled={salvando || situacaoPresa} className="mr-auto inline-flex h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40 sm:h-9 sm:px-3">
            <Trash2 size={14} /> Excluir
          </button>
        )}
        <button type="button" onClick={onClose} disabled={salvando} className="h-11 rounded-md px-3 text-sm font-medium text-neutral-500 hover:text-neutral-900 disabled:opacity-40 max-sm:flex-1 max-sm:border max-sm:border-neutral-200 sm:ml-auto sm:h-10">Cancelar</button>
        <button type="button" onClick={salvar} disabled={salvando || preparando || semAcesso} className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-neutral-900 px-5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 max-sm:flex-1 sm:h-10">
          {(salvando || preparando) && <Loader2 className="animate-spin" size={16} />} Salvar
        </button>
      </div>

      {original && (
        <ModalConcluirAtendimento
          agendamentoId={concluindo ? Number(original.id) : null}
          zIndex={100}
          onClose={() => setConcluindo(false)}
          // Ele mesmo avisa as outras telas (ortus:agenda-changed).
          onConcluido={terminar}
        />
      )}
    </>
  );
}
