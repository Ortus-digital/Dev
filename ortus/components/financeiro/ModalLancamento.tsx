'use client';

/**
 * Lançar (ou corrigir) uma despesa, uma conta a pagar ou uma receita que não vem de consulta nem de
 * débito. Forma, taxa e datas vão na própria linha, numa gravação só.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowDownCircle, ArrowUpCircle, CheckCircle, Clock, Loader2, Plus, Save, X } from 'lucide-react';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import BuscaPaciente from '@/components/forms/BuscaPaciente';
import CampoData from '@/components/ui/CampoData';
import CustomSelect from '@/components/ui/CustomSelect';
import Modal from '@/components/ui/Modal';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { carregarConfig, carregarConfigComErro, salvarConfig } from '@/lib/configClinica';
import {
  CATEGORIAS_FINANCEIRAS_PADRAO, calcularValorLiquido, nomesCategoriasAtivas, normalizarCategoriasFinanceiras, proximaCorCategoria,
  type CategoriaFinanceira, type TaxaMaquininha,
} from '@/lib/configDefaults';
import { centavos, erroDoValor, lerDinheiro, nomeDoPaciente, nomeEmbutido, numero, paraCampo, situacaoLancamento, type LancamentoDinheiro } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { atualizarLancamento, criarLancamento, type LancamentoEditado } from '@/lib/lancamentos';
import { useAdminDaClinica } from '@/lib/meuProfissional';
import { formatarDinheiro } from '@/lib/orcamentos';
import { carregarTaxasAtivas } from '@/lib/recebimentoAgendamento';

const FORMAS = ['Dinheiro', 'Pix', 'Débito', 'Crédito', 'Convênio', 'Boleto', 'Outro'];

export type LancamentoInicial = { tipo?: 'entrada' | 'saida'; descricao?: string; valor?: number; categoria?: string; pagoEm?: string };

type Props = {
  clinicaId: number;
  /** Linha a corrigir; vazio = lançamento novo. */
  lancamento?: LancamentoDinheiro | null;
  /** O que já vem preenchido num lançamento novo (a despesa da comissão paga). */
  inicial?: LancamentoInicial;
  onClose: () => void;
  onSalvo: (mensagem: string) => void;
  /** Depois de uma recusa: o lançamento pode ter mudado em outra tela. */
  onFalhou?: () => void;
};

const campo = 'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';
const rotulo = 'mb-1.5 block text-xs font-medium text-neutral-500';

export default function ModalLancamento({ clinicaId, lancamento, inicial, onClose, onSalvo, onFalhou }: Props) {
  const { showAlert } = useCustomAlert();
  // A lista de categorias é configuração da clínica: só o administrador grava.
  const admin = useAdminDaClinica(clinicaId);
  const hoje = hojeNoFuso();
  const [tipo, setTipo] = useState<'entrada' | 'saida'>(lancamento ? (lancamento.tipo === 'entrada' ? 'entrada' : 'saida') : inicial?.tipo ?? 'saida');
  const [descricao, setDescricao] = useState(lancamento?.descricao ?? inicial?.descricao ?? '');
  const [valor, setValor] = useState(paraCampo(numero(lancamento?.valor ?? inicial?.valor)));
  const [categoria, setCategoria] = useState(lancamento?.categoria || inicial?.categoria || 'Geral');
  const [forma, setForma] = useState(lancamento?.forma_pagamento ?? '');
  const [taxaId, setTaxaId] = useState(lancamento?.taxa_id ?? '');
  const [paciente, setPaciente] = useState<{ id: string; nome: string } | null>(
    lancamento?.paciente_id ? { id: lancamento.paciente_id, nome: nomeDoPaciente(nomeEmbutido(lancamento.pacientes), lancamento.paciente_id) } : null,
  );
  const [aberto, setAberto] = useState(lancamento ? situacaoLancamento(lancamento.status) === 'aberto' : false);
  const [vencimento, setVencimento] = useState(lancamento?.data?.slice(0, 10) || hoje);
  const [pagoEm, setPagoEm] = useState((lancamento?.data_pagamento || (lancamento && !aberto ? lancamento.data : null) || inicial?.pagoEm || hoje).slice(0, 10));
  const [categorias, setCategorias] = useState<CategoriaFinanceira[]>(CATEGORIAS_FINANCEIRAS_PADRAO);
  const [modoCategoria, setModoCategoria] = useState<'lista' | 'livre'>('lista');
  const [novaCategoria, setNovaCategoria] = useState('');
  const [criando, setCriando] = useState(false);
  const [taxas, setTaxas] = useState<TaxaMaquininha[]>([]);
  const [semTaxas, setSemTaxas] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    carregarConfig<unknown>(clinicaId, 'categorias_financeiro', undefined, CATEGORIAS_FINANCEIRAS_PADRAO)
      .then((c) => { if (vivo) setCategorias(normalizarCategoriasFinanceiras(c)); })
      .catch(() => undefined); // fica a lista padrão
    carregarTaxasAtivas(clinicaId).then((t) => { if (vivo) setTaxas(t); }).catch(() => { if (vivo) setSemTaxas(true); });
    return () => { vivo = false; };
  }, [clinicaId]);

  const nomes = nomesCategoriasAtivas(categorias);
  const opcoesCategoria = nomes.includes(categoria) ? nomes : [categoria, ...nomes];
  // A taxa gravada fica no campo com o percentual daquele lançamento, mesmo que a lista de hoje tenha mudado.
  const gravada = lancamento?.taxa_id
    ? { id: lancamento.taxa_id, nome: lancamento.taxa_nome || 'Taxa', percentual: numero(lancamento.taxa_percentual) }
    : null;
  const opcoesTaxa = [
    ...(gravada ? [gravada] : []),
    ...taxas.filter((t) => t.id !== gravada?.id).map((t) => ({ id: t.id, nome: t.bandeira && t.bandeira !== t.nome ? `${t.nome} · ${t.bandeira}` : t.nome, percentual: numero(t.taxa_percentual) })),
  ];
  const taxa = opcoesTaxa.find((t) => t.id === taxaId) ?? null;
  const total = lerDinheiro(valor);
  const valorGravado = centavos(numero(lancamento?.valor));
  const liquidoGravado = centavos(numero(lancamento?.valor_liquido ?? lancamento?.valor));
  /** A correção não mexe no dinheiro: vale o que entrou de verdade, com a taxa daquele dia ou a que o cliente pagou. */
  const intacto = lancamento != null && total === valorGravado && tipo === (lancamento.tipo === 'entrada' ? 'entrada' : 'saida')
    && taxaId === (lancamento.taxa_id ?? '') && (taxaId !== '' || forma === (lancamento.forma_pagamento ?? ''));
  const liquido = intacto ? liquidoGravado : taxa ? calcularValorLiquido(total, taxa.percentual) : total;
  const temDesconto = tipo === 'entrada' && total > 0 && (taxa !== null || liquido !== total || liquidoGravado !== valorGravado);
  // Sem a data não se salva: em branco, um lançamento pago viraria conta em aberto.
  const dia = aberto ? vencimento : pagoEm;

  async function criarCategoria() {
    const nome = novaCategoria.trim();
    if (!nome || criando) return;
    const igual = nomes.find((c) => c.toLowerCase() === nome.toLowerCase());
    if (igual) { setCategoria(igual); setNovaCategoria(''); return; }
    setCriando(true);
    try {
      // A lista é gravada inteira: sem reler, a que não carregou (ou que outra pessoa mudou) seria trocada por esta.
      const gravadas = normalizarCategoriasFinanceiras(await carregarConfigComErro<unknown>(clinicaId, 'categorias_financeiro', categorias));
      const nova: CategoriaFinanceira = { id: `cat_${Date.now()}`, nome, tipo: tipo === 'entrada' ? 'receita' : 'despesa', cor: proximaCorCategoria(gravadas.map((c) => c.cor)), ativo: true };
      const lista = [...gravadas.filter((c) => c.nome.toLowerCase() !== nome.toLowerCase()), nova].sort((a, b) => a.nome.localeCompare(b.nome));
      await salvarConfig(String(clinicaId), 'categorias_financeiro', lista);
      setCategorias(lista);
      setCategoria(nome);
      setNovaCategoria('');
    } catch (e) {
      const causa = e instanceof Error ? e.cause : null;
      const semPermissao = (causa as { code?: string } | null)?.code === '42501';
      await showAlert(
        semPermissao
          ? 'A categoria não foi salva: só o administrador da clínica cria categorias. Para usar só neste lançamento, escolha "Livre".'
          : `${fraseDeErro(causa ?? e, 'A categoria não foi salva. Tente de novo.')} Para usar só neste lançamento, escolha "Livre".`,
        { type: 'error' },
      );
    } finally {
      setCriando(false);
    }
  }

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (salvando || !dia) return;
    const ilegivel = erroDoValor(valor, 'o valor');
    if (ilegivel) { setErro(ilegivel); return; }
    if (!(total > 0)) { setErro('Informe um valor maior que zero.'); return; }
    // Escrita e não criada, a categoria nova ficaria para trás sem ninguém notar.
    if (modoCategoria === 'lista' && novaCategoria.trim()) { setErro(`Toque em Criar para usar a categoria "${novaCategoria.trim()}", ou apague o texto.`); return; }
    if (!aberto && pagoEm > hoje) { setErro('A data do pagamento não pode ser futura. Para uma conta que ainda vai vencer, marque "Em aberto".'); return; }
    setSalvando(true);
    setErro(null);
    const dados: LancamentoEditado = {
      tipo, descricao, valor: total, categoria, pacienteId: paciente?.id ?? null, forma: forma || null, taxa,
      pagoEm: aberto ? null : pagoEm,
      // Lançamento novo já pago vence no dia em que foi pago; corrigir o pagamento não mexe no vencimento.
      vencimento: aberto || lancamento ? vencimento : pagoEm,
    };
    try {
      if (lancamento) {
        const visto = situacaoLancamento(lancamento.status) === 'aberto' ? 'andamento' : 'concluido';
        await atualizarLancamento(Number(lancamento.id), visto, dados, intacto ? lancamento.valor ?? undefined : undefined);
      } else await criarLancamento(clinicaId, dados);
      onSalvo(lancamento ? 'Lançamento atualizado.' : 'Lançamento salvo.');
      onClose();
    } catch (causa) {
      setErro(fraseDeErro(causa, 'Não foi possível salvar o lançamento. Tente de novo.'));
      setSalvando(false);
      onFalhou?.();
    }
  }

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="md" hideCloseButton panelClassName="flex !max-h-[calc(100dvh-1rem)] w-full flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white sm:!max-h-[90dvh]">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">{lancamento ? 'Editar lançamento' : 'Novo lançamento'}</h3>
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 disabled:opacity-40 sm:h-8 sm:w-8" aria-label="Fechar"><X size={16} /></button>
      </div>
      <form onSubmit={salvar} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 sm:px-6">
          <SegmentedControl
            value={tipo}
            onChange={setTipo}
            className="!h-[46px] shrink-0 sm:!h-10"
            options={[
              { value: 'entrada', label: <><ArrowUpCircle size={16} /> Receita</> },
              { value: 'saida', label: <><ArrowDownCircle size={16} /> Despesa</> },
            ]}
          />
          <label>
            <span className={rotulo}>Descrição <span className="text-red-500">*</span></span>
            <input required maxLength={300} className={campo} placeholder={tipo === 'entrada' ? 'Ex.: venda de kit' : 'Ex.: conta de luz'} value={descricao} onChange={(e) => setDescricao(e.target.value)} />
          </label>
          <div>
            <span className={rotulo}>Situação</span>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" aria-pressed={!aberto} onClick={() => setAberto(false)} className={`flex h-10 items-center justify-center gap-1.5 rounded-md border text-sm font-medium ${!aberto ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-600'}`}><CheckCircle size={14} /> {tipo === 'entrada' ? 'Recebido' : 'Pago'}</button>
              <button type="button" aria-pressed={aberto} onClick={() => setAberto(true)} className={`flex h-10 items-center justify-center gap-1.5 rounded-md border text-sm font-medium ${aberto ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-600'}`}><Clock size={14} /> Em aberto</button>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label>
              <span className={rotulo}>Valor (R$) <span className="text-red-500">*</span></span>
              <input required inputMode="decimal" className={campo} placeholder="0,00" value={valor} onFocus={(e) => e.target.select()} onChange={(e) => setValor(e.target.value)} />
            </label>
            <div>
              <span className={rotulo}>{aberto ? 'Vencimento' : tipo === 'entrada' ? 'Recebido em' : 'Pago em'} <span className="text-red-500">*</span></span>
              <CampoData key={aberto ? 'vencimento' : 'pagamento'} value={dia} onChange={aberto ? setVencimento : setPagoEm} />
            </div>
          </div>
          <div>
            <span className={rotulo}>Forma de pagamento</span>
            <CustomSelect value={forma} onChange={setForma} options={[{ value: '', label: 'Não informada' }, ...(forma && !FORMAS.includes(forma) ? [forma, ...FORMAS] : FORMAS).map((f) => ({ value: f, label: f }))]} size="md" />
          </div>
          {tipo === 'entrada' && (opcoesTaxa.length > 0 || semTaxas || temDesconto) && (
            <div>
              <span className={rotulo}>Taxa da maquininha</span>
              {semTaxas && <p className="mb-1.5 text-xs text-amber-700">Não foi possível carregar as taxas da clínica.</p>}
              <CustomSelect
                value={taxaId}
                onChange={setTaxaId}
                options={[{ value: '', label: intacto && liquido !== total ? `Já descontada (${lancamento?.taxa_nome || 'taxa do cartão'})` : 'Sem taxa (valor integral)' }, ...opcoesTaxa.map((t) => ({ value: t.id, label: `${t.nome} (${t.percentual.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%)` }))]}
                size="md"
                menuPortal
              />
              {temDesconto && (
                <p className="mt-1.5 text-xs text-neutral-500">Entra no caixa: {formatarDinheiro(liquido)}{lancamento && liquido !== liquidoGravado ? ` (antes: ${formatarDinheiro(liquidoGravado)})` : ''}</p>
              )}
            </div>
          )}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-neutral-500">Categoria</span>
              <SegmentedControl value={modoCategoria} onChange={setModoCategoria} size="sm" className="w-fit !h-[46px] sm:!h-8" options={[{ value: 'lista', label: 'Lista' }, { value: 'livre', label: 'Livre' }]} />
            </div>
            {modoCategoria === 'lista' ? (
              <>
                <CustomSelect value={categoria} onChange={setCategoria} options={opcoesCategoria.map((c) => ({ value: c, label: c }))} placeholder="Selecione a categoria" size="md" />
                {admin && (
                  <div className="mt-2 flex gap-2">
                    <input
                      value={novaCategoria}
                      onChange={(e) => setNovaCategoria(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void criarCategoria(); } }}
                      placeholder="Nova categoria"
                      aria-label="Nova categoria"
                      className={`${campo} min-w-0`}
                    />
                    <button type="button" onClick={() => { void criarCategoria(); }} disabled={!novaCategoria.trim() || criando} className="inline-flex h-10 shrink-0 items-center gap-1 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40"><Plus size={14} /> Criar</button>
                  </div>
                )}
              </>
            ) : (
              <div>
                <input value={categoria} onChange={(e) => setCategoria(e.target.value)} placeholder="Digite uma categoria" className={campo} />
                <p className="mt-1 text-xs text-neutral-400">Usada só neste lançamento.</p>
              </div>
            )}
          </div>
          <div>
            <span className={rotulo}>Paciente</span>
            <BuscaPaciente value={paciente?.id ?? ''} nome={paciente?.nome} onChange={(p) => setPaciente(p ? { id: p.id, nome: p.nome } : null)} clinicaIds={[clinicaId]} nenhum="Sem vínculo" placeholder="Sem vínculo" />
          </div>
          {erro && <ErroDoPopup>{erro}</ErroDoPopup>}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
          <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
          <button type="submit" disabled={salvando || !dia} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
            {salvando ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Salvar
          </button>
        </div>
      </form>
    </Modal>
  );
}
