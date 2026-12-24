'use client';

/**
 * Criar ou editar um orçamento: paciente, profissional, comercial, validade,
 * itens do catálogo (com o preço do plano do paciente) e desconto.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Plus, Trash2, X } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import CustomSelect from '@/components/ui/CustomSelect';
import CampoData from '@/components/ui/CampoData';
import { opcoesDeClinica } from '@/components/ui/opcoesDeClinica';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import BuscaPaciente, { type PacienteBusca } from '@/components/forms/BuscaPaciente';
import ProcedureCombobox, { type ProcedimentoOption } from '@/components/forms/ProcedureCombobox';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { useClinica } from '@/app/context/ClinicaContext';
import { dados as tabelas } from '@/lib/local/consulta';
import { carregarPaciente } from '@/lib/buscaPaciente';
import { erroDoValor, lerDinheiro, paraCampo } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { lerTudo } from '@/lib/paginar';
import { itensPresos, salvarOrcamento, type ItemEditado } from '@/lib/db/orcamentos';
import {
  VALIDADE_PADRAO_DIAS,
  formatarDinheiro,
  lerQuantidade,
  numero,
  somarDias,
  somarItens,
  valorFinal,
  type Orcamento,
  type OrcamentoItem,
} from '@/lib/orcamentos';
import { procedimentosDoPaciente, valorNaAgenda, type LinhaPreco, type PlanoTipo } from '@/lib/precoTratamento';
import { hojeNoFuso } from '@/lib/fuso';
import { atendePacientes } from '@/lib/agendaAcesso';
import type { ProfissionalEquipe } from '@/lib/clinicScoped';

type Props = {
  open: boolean;
  onClose: () => void;
  /** Clínica do orçamento; vazia em "Todas as clínicas" (aí a pessoa escolhe). */
  clinicaId: number | null;
  clinicas: { id: number; nome: string }[];
  paciente?: { id: string; nome: string } | null;
  orcamento?: Orcamento | null;
  itens?: OrcamentoItem[];
  equipe: ProfissionalEquipe[];
  meuProfissionalId: number | null;
  onSalvo: (orc: Orcamento) => void;
};

const inputClass =
  'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';

/** O item como está sendo digitado: os números ficam em texto, para "1.250,50" e o campo em branco valerem o que a pessoa vê. */
type Linha = Omit<ItemEditado, 'quantidade' | 'valor_unitario'> & { quantidade: string; valor: string };

function linhaVazia(): Linha {
  return { id: crypto.randomUUID(), tratamento_base_id: null, procedimento: '', dente: null, quantidade: '1', valor: '' };
}

const paraItem = ({ quantidade, valor, ...linha }: Linha): ItemEditado => ({ ...linha, quantidade: lerQuantidade(quantidade), valor_unitario: Math.max(0, lerDinheiro(valor)) });

/** Entrar no campo já marca o que está escrito: digitar troca o valor, em vez de emendar nele. */
const marcarTudo = (e: { target: HTMLInputElement }) => e.target.select();

export default function EditorOrcamento({
  open, onClose, clinicaId, clinicas, paciente, orcamento, itens, equipe, meuProfissionalId, onSalvo,
}: Props) {
  const { showAlert } = useCustomAlert();
  const { clinics } = useClinica();
  const [clinica, setClinica] = useState<string>('');
  const [escolhido, setEscolhido] = useState<Pick<PacienteBusca, 'id' | 'nome' | 'plano_id'> | null>(null);
  /** Vazio (null) = ninguém escolheu ainda: vale quem está criando, se atende. A recepção escolhe o dentista. */
  const [profissional, setProfissional] = useState<string | null>(null);
  const [comercialId, setComercialId] = useState('');
  const [validade, setValidade] = useState('');
  const [erroValidade, setErroValidade] = useState<string | null>(null);
  const [desconto, setDesconto] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [linhas, setLinhas] = useState<Linha[]>(() => [linhaVazia()]);
  /** A linha que acabou de nascer, no fim da lista: vem para a vista, com o cursor nela. */
  const linhaNova = useRef('');
  /** Itens que já viraram tratamento e continuam valendo: aparecem, mas não mudam. */
  const [presos, setPresos] = useState<Set<string>>(new Set());
  // Um por abertura do popup: salvar de novo depois de uma falha termina o mesmo orçamento, não cria outro.
  const idNovo = useRef('');
  /** Vazio enquanto carrega. */
  const [catalogo, setCatalogo] = useState<ProcedimentoOption[] | null>(null);
  const [planos, setPlanos] = useState<PlanoTipo[]>([]);
  /** Preços do convênio do paciente. Sem linhas (null) = não deu para ler. */
  const [tabela, setTabela] = useState<{ planoId: string; linhas: LinhaPreco[] | null } | null>(null);
  const [lendoPlano, setLendoPlano] = useState(false);
  const [avisoCatalogo, setAvisoCatalogo] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // Preenche o formulário ao abrir.
  useEffect(() => {
    if (!open) return;
    idNovo.current = crypto.randomUUID();
    setErro(null);
    setErroValidade(null);
    setClinica(String(orcamento?.clinica_id ?? clinicaId ?? (clinicas.length === 1 ? clinicas[0].id : '')));
    setEscolhido(orcamento ? { id: orcamento.paciente_id, nome: orcamento.pacientes?.nome || 'Paciente', plano_id: null } : paciente ? { ...paciente, plano_id: null } : null);
    setProfissional(orcamento ? String(orcamento.profissional_id ?? '') : null);
    setComercialId(orcamento?.comercial_id != null ? String(orcamento.comercial_id) : '');
    setValidade(orcamento?.validade ?? somarDias(hojeNoFuso(), VALIDADE_PADRAO_DIAS));
    setDesconto(paraCampo(orcamento?.desconto ?? 0));
    setObservacoes(orcamento?.observacoes ?? '');
    setLinhas(
      itens && itens.length > 0
        ? itens.map((i) => ({
          id: i.id,
          tratamento_base_id: i.tratamento_base_id,
          procedimento: i.procedimento,
          dente: i.dente,
          quantidade: String(i.quantidade),
          valor: paraCampo(i.valor_unitario),
        }))
        : [linhaVazia()],
    );
    // Enquanto não se sabe, o item que já apontou para um tratamento fica travado.
    const ligados = (itens ?? []).filter((i) => i.tratamento_id);
    setPresos(new Set(ligados.map((i) => i.id)));
    if (ligados.length > 0) {
      const desta = idNovo.current;
      itensPresos(ligados)
        .then((ids) => { if (idNovo.current === desta) setPresos(ids); })
        .catch(() => undefined); // continuam travados
    }
    // Só ao abrir: refazer a cada render da tela de trás apagaria o que está sendo digitado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A lista de unidades pode chegar com o popup já aberto. Com uma só não há campo de clínica, e ele ficaria sem saída.
  const unidadeUnica = clinicas.length === 1 ? clinicas[0].id : null;
  useEffect(() => {
    if (open && !clinica && unidadeUnica) setClinica(String(unidadeUnica));
  }, [open, clinica, unidadeUnica]);

  // Catálogo e planos da clínica escolhida.
  useEffect(() => {
    if (!open || !clinica) return;
    let cancelado = false;
    const id = Number(clinica);
    setAvisoCatalogo(null);
    setCatalogo(null);
    Promise.all([
      lerTudo<ProcedimentoOption>((de, ate) => tabelas.from('tratamentos_base').select('id, nome, valor_sugerido, especialidade_id').eq('clinica_id', id).eq('ativo', true).order('nome').order('id').range(de, ate)),
      lerTudo<PlanoTipo>((de, ate) => tabelas.from('planos').select('id, tipo').eq('clinica_id', id).order('id').range(de, ate)),
    ]).then(([tr, pl]) => {
      if (cancelado) return;
      setCatalogo(tr);
      setPlanos(pl);
    }).catch(() => {
      if (cancelado) return;
      // Dá para seguir escrevendo o procedimento, mas a pessoa precisa saber que o preço não veio.
      setCatalogo([]);
      setAvisoCatalogo('Não foi possível carregar os procedimentos. Escreva o nome e confira o valor.');
    });
    return () => { cancelado = true; };
  }, [open, clinica]);

  // O paciente que já veio escolhido traz só id e nome: o convênio dele vem do banco.
  const pacienteFixoId = orcamento?.paciente_id ?? paciente?.id ?? null;
  useEffect(() => {
    if (!open || !pacienteFixoId) return;
    let cancelado = false;
    setLendoPlano(true);
    carregarPaciente(pacienteFixoId)
      .then((p) => { if (!cancelado && p) setEscolhido(p); })
      .catch(() => { if (!cancelado) setAvisoCatalogo('Não foi possível ler o convênio do paciente. Confira os valores.'); })
      .finally(() => { if (!cancelado) setLendoPlano(false); });
    return () => { cancelado = true; setLendoPlano(false); };
  }, [open, pacienteFixoId]);

  const planoDoPaciente = useMemo(
    () => (escolhido?.plano_id ? planos.find((x) => x.id === escolhido.plano_id) ?? null : null),
    [escolhido, planos],
  );

  // Só a tabela do convênio deste paciente: a de todos os planos da clínica passa de mil linhas.
  const convenioId = planoDoPaciente && planoDoPaciente.tipo !== 'particular' ? planoDoPaciente.id : null;
  useEffect(() => {
    if (!open || !convenioId) return;
    let cancelado = false;
    lerTudo<LinhaPreco>((de, ate) => tabelas.from('planos_tratamentos').select('plano_id, tratamento_id, valor, ativo').eq('plano_id', convenioId).order('tratamento_id').range(de, ate))
      .then((linhasDoPlano) => { if (!cancelado) setTabela({ planoId: convenioId, linhas: linhasDoPlano }); })
      .catch(() => {
        if (cancelado) return;
        setTabela({ planoId: convenioId, linhas: null });
        setAvisoCatalogo('Não foi possível ler os preços do convênio do paciente. Confira os valores.');
      });
    return () => { cancelado = true; };
  }, [open, convenioId]);
  const doConvenio = convenioId && tabela?.planoId === convenioId ? tabela.linhas : undefined;
  // Até saber o convênio e os preços dele a lista não abre: escolher antes traria o preço do particular.
  const carregandoPrecos = catalogo === null || lendoPlano || (convenioId !== null && doConvenio === undefined);

  // O que o convênio cobre vem primeiro; o resto sai pelo preço do particular, marcado na lista.
  const procedimentos = useMemo(
    () => (carregandoPrecos ? [] : procedimentosDoPaciente(catalogo ?? [], doConvenio === null ? null : planoDoPaciente, doConvenio ?? [])),
    [carregandoPrecos, catalogo, planoDoPaciente, doConvenio],
  );

  const equipeDaClinica = useMemo(
    () => equipe.filter((p) => p.ativo !== false && p.clinicas?.some((c) => String(c.id) === clinica)),
    [equipe, clinica],
  );
  /** Quem trabalha na clínica, mais quem já estava no orçamento e saiu dela. */
  const opcoesEquipe = (atual: string, gravado: number | null | undefined) => [
    ...equipeDaClinica.map((p) => ({ value: String(p.id), label: p.nome })),
    ...(atual && atual === String(gravado ?? '') && !equipeDaClinica.some((p) => String(p.id) === atual)
      ? [{ value: atual, label: equipe.find((p) => String(p.id) === atual)?.nome || 'Quem estava antes' }]
      : []),
  ];
  // Pela lista da clínica, que pode chegar depois de o popup abrir.
  const quemCria = equipeDaClinica.find((p) => Number(p.id) === meuProfissionalId);
  const profissionalId = profissional ?? (quemCria && atendePacientes(quemCria.cargo) ? String(quemCria.id) : '');
  const opcoesProfissional = opcoesEquipe(profissionalId, orcamento?.profissional_id);
  const opcoesComercial = opcoesEquipe(comercialId, orcamento?.comercial_id);
  const escolhidoEm = (opcoes: { value: string }[], id: string) => (opcoes.some((o) => o.value === id) ? Number(id) : null);

  function trocarClinica(nova: string) {
    if (nova === clinica) return;
    setClinica(nova);
    if (!paciente) setEscolhido(null);
    // O catálogo é de cada clínica: o nome e o valor ficam, a ligação com o da outra não.
    setLinhas((atual) => atual.map((l) => ({ ...l, tratamento_base_id: null })));
  }

  const lidas = linhas.map(paraItem);
  const subtotal = somarItens(lidas);
  const valorDoDesconto = lerDinheiro(desconto);
  const total = valorFinal(lidas, valorDoDesconto);

  function mudarLinha(id: string, parcial: Partial<Linha>) {
    setLinhas((atual) => atual.map((l) => (l.id === id ? { ...l, ...parcial } : l)));
  }

  function acrescentarLinha() {
    const nova = linhaVazia();
    linhaNova.current = nova.id;
    setLinhas((atual) => [...atual, nova]);
  }

  function mostrarLinha(el: HTMLDivElement | null, id: string) {
    if (!el || linhaNova.current !== id) return;
    linhaNova.current = '';
    el.scrollIntoView({ block: 'nearest' });
    el.querySelector<HTMLElement>('button, input')?.focus({ preventScroll: true });
  }

  async function salvar() {
    if (salvando || erroValidade) return;
    setErro(null);
    if (!clinica) { setErro('Escolha a clínica do orçamento.'); return; }
    if (!escolhido) { setErro('Escolha o paciente.'); return; }
    // Sem o nome o item não é gravado: some do orçamento o valor que o total da tela mostra.
    const semNome = linhas.find((l) => !l.procedimento.trim() && lerDinheiro(l.valor) > 0);
    if (semNome) { setErro(`Escolha o procedimento do item de ${formatarDinheiro(lerDinheiro(semNome.valor))}, ou remova a linha.`); return; }
    const validas = linhas.filter((l) => l.procedimento.trim());
    if (validas.length === 0) { setErro('Inclua pelo menos um procedimento.'); return; }
    const ilegivel = validas.map((l) => erroDoValor(l.valor, `o valor de ${l.procedimento.trim()}`)).find(Boolean) || erroDoValor(desconto, 'o desconto');
    if (ilegivel) { setErro(ilegivel); return; }
    if (valorDoDesconto > subtotal) { setErro('O desconto é maior que a soma dos itens.'); return; }
    setSalvando(true);
    try {
      const salvo = await salvarOrcamento(
        {
          id: orcamento?.id ?? idNovo.current,
          novo: !orcamento,
          clinica_id: Number(clinica),
          paciente_id: escolhido.id,
          profissional_id: escolhidoEm(opcoesProfissional, profissionalId),
          comercial_id: escolhidoEm(opcoesComercial, comercialId),
          validade: validade || null,
          desconto: valorDoDesconto,
          observacoes,
          criado_por: meuProfissionalId,
        },
        validas.map(paraItem),
      );
      void showAlert(orcamento ? 'Orçamento salvo.' : 'Orçamento criado.', { type: 'success' });
      onSalvo(salvo);
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível salvar o orçamento. Tente de novo.'));
    } finally {
      setSalvando(false);
    }
  }

  const pacienteFixo = Boolean(paciente || orcamento);
  const nomePacienteFixo = orcamento?.pacientes?.nome || paciente?.nome || escolhido?.nome || 'Paciente';

  return (
    <Modal open={open} onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="3xl" hideCloseButton panelClassName="flex max-h-[90dvh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-neutral-900">{orcamento ? 'Editar orçamento' : 'Novo orçamento'}</h2>
          <p className="mt-0.5 truncate text-sm text-neutral-500">{pacienteFixo ? nomePacienteFixo : 'Paciente, procedimentos e validade.'}</p>
        </div>
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-10 w-10 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 disabled:opacity-40 sm:h-8 sm:w-8" aria-label="Fechar">
          <X size={16} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 sm:px-6">
        {!clinicaId && !orcamento && clinicas.length > 1 && (
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Clínica <span className="text-red-500">*</span></span>
            <CustomSelect value={clinica} onChange={trocarClinica} options={opcoesDeClinica(clinics)} placeholder="Selecione..." size="md" />
          </label>
        )}

        {!pacienteFixo && (
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Paciente <span className="text-red-500">*</span></span>
            <BuscaPaciente
              value={escolhido?.id ?? ''}
              nome={escolhido?.nome}
              onChange={setEscolhido}
              clinicaIds={clinica ? [clinica] : []}
              placeholder={clinica ? 'Buscar paciente' : 'Selecione a clínica primeiro'}
              disabled={!clinica}
            />
          </label>
        )}

        <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-3">
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Profissional</span>
            <CustomSelect value={profissionalId} onChange={setProfissional} options={[{ value: '', label: 'Sem profissional' }, ...opcoesProfissional]} size="md" />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Comercial</span>
            <CustomSelect value={comercialId} onChange={setComercialId} options={[{ value: '', label: 'Sem comercial' }, ...opcoesComercial]} size="md" />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Válido até</span>
            <CampoData value={validade} onChange={setValidade} onErro={setErroValidade} />
          </label>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-base font-semibold text-neutral-900">Procedimentos <span className="text-red-500">*</span></span>
            <button type="button" onClick={acrescentarLinha} className="inline-flex h-10 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 sm:h-8">
              <Plus size={14} /> Adicionar
            </button>
          </div>
          <div className="flex flex-col gap-3">
            {linhas.map((linha) => {
              const travado = presos.has(linha.id);
              return (
                <div key={linha.id} ref={(el) => mostrarLinha(el, linha.id)} className="grid grid-cols-2 gap-2 rounded-lg border border-neutral-200 p-2.5 sm:grid-cols-[minmax(0,1fr)_6rem_4.5rem_7rem_auto] sm:items-end sm:border-0 sm:p-0">
                  <div className="col-span-2 sm:col-span-1">
                    <span className="mb-1 block text-xs font-medium text-neutral-500 sm:sr-only">Procedimento</span>
                    <ProcedureCombobox
                      clinicaId={clinica}
                      carregando={carregandoPrecos}
                      tratamentos={procedimentos}
                      value={linha.procedimento}
                      disabled={travado}
                      onChange={(nome, t) => {
                        const preco = doConvenio === null ? null : valorNaAgenda(t, planoDoPaciente, doConvenio ?? []);
                        mudarLinha(linha.id, {
                          procedimento: nome,
                          tratamento_base_id: t ? Number(t.id) : null,
                          valor: preco != null ? paraCampo(numero(preco)) : linha.valor,
                        });
                      }}
                    />
                  </div>
                  <label>
                    <span className="mb-1 block text-xs font-medium text-neutral-500 sm:sr-only">Dente</span>
                    <input value={linha.dente ?? ''} onChange={(e) => mudarLinha(linha.id, { dente: e.target.value })} disabled={travado} className={inputClass} placeholder="Dente" />
                  </label>
                  <label>
                    <span className="mb-1 block text-xs font-medium text-neutral-500 sm:sr-only">Quantidade</span>
                    <input inputMode="numeric" maxLength={4} value={linha.quantidade} onFocus={marcarTudo} onChange={(e) => mudarLinha(linha.id, { quantidade: e.target.value })} onBlur={() => mudarLinha(linha.id, { quantidade: String(lerQuantidade(linha.quantidade)) })} disabled={travado} className={inputClass} aria-label="Quantidade" />
                  </label>
                  <label>
                    <span className="mb-1 block text-xs font-medium text-neutral-500 sm:sr-only">Valor unitário</span>
                    <input inputMode="decimal" value={linha.valor} onFocus={marcarTudo} onChange={(e) => mudarLinha(linha.id, { valor: e.target.value })} disabled={travado} className={inputClass} placeholder="0,00" aria-label="Valor unitário" />
                  </label>
                  <button
                    type="button"
                    onClick={() => setLinhas((a) => (a.length > 1 ? a.filter((l) => l.id !== linha.id) : [linhaVazia()]))}
                    disabled={travado}
                    className="inline-flex h-10 w-10 items-center justify-center justify-self-end rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-rose-600 disabled:opacity-30"
                    aria-label="Remover procedimento"
                    title="Remover"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Desconto (R$)</span>
            <input inputMode="decimal" value={desconto} onFocus={marcarTudo} onChange={(e) => setDesconto(e.target.value)} className={inputClass} placeholder="0,00" />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Observações</span>
            <input value={observacoes} onChange={(e) => setObservacoes(e.target.value)} maxLength={4000} className={inputClass} placeholder="Condições de pagamento, etapas, combinados..." />
          </label>
        </div>

        {presos.size > 0 && <p className="text-sm text-neutral-500">Procedimento que já virou tratamento na ficha não muda aqui.</p>}
        {avisoCatalogo && <p className="text-sm text-amber-700">{avisoCatalogo}</p>}
        {erro && <ErroDoPopup>{erro}</ErroDoPopup>}
      </div>

      <div className="flex shrink-0 flex-col gap-3 border-t border-black/5 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p className="text-sm text-neutral-500">
          Subtotal {formatarDinheiro(subtotal)} · <span className="font-semibold text-neutral-900">Total {formatarDinheiro(total)}</span>
        </p>
        <div className="flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-10 items-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9">Cancelar</button>
          <button type="button" onClick={salvar} disabled={salvando || Boolean(erroValidade)} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9">
            {salvando && <Loader2 size={14} className="animate-spin" />} Salvar
          </button>
        </div>
      </div>
    </Modal>
  );
}
