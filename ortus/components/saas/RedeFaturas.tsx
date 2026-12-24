'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Ban,
  CalendarDays,
  Check,
  CheckCircle2,
  FileText,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { chamarApi } from '@/lib/apiAutenticada';
import CustomSelect from '@/components/ui/CustomSelect';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import {
  centavosParaDigitacao,
  diasAtraso,
  digitarMoeda,
  digitosParaCentavos,
  faturaEmDivida,
  faturaVencida,
  formatarCompetencia,
  formatarData,
  hojeISO,
  mensagemDeErro,
  mesSemFatura,
  moeda,
  motivoLegivel,
  OPCOES_STATUS_FATURA,
  pluralizar,
  STATUS_FATURA_META,
  vencimentoNoMes,
  type FaturaSaaS,
  type RedeComercialSaaS,
  type StatusFaturaSaaS,
} from '@/lib/saas';
import { ChipStatusFatura } from './StatusChips';
import { ESTADO_PAGAMENTO_META, motivoDoPagamento } from '@/lib/assinaturas';
import { ErroInline, EstadoVazio } from './Feedback';

type FiltroFatura = 'todas' | 'abertas' | 'vencidas' | 'pagas';

type Props = {
  rede: RedeComercialSaaS;
  faturas: FaturaSaaS[];
  /** Com ela, fatura vencida que volta a ficar em aberto pode pôr a clínica em modo de consulta na hora. */
  cobrancaAutomatica?: boolean;
  onAtualizar: () => Promise<void>;
};

type FormFatura = {
  competencia: string;
  vencimento: string;
  valor: string;
  status: StatusFaturaSaaS;
  pagoEm: string;
  metodo: string;
  observacao: string;
};

const CAMPO =
  'box-border h-11 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900 disabled:bg-neutral-50 disabled:text-neutral-500';
const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';
const BOTAO_ACAO =
  'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50';

const OPCOES_FILTRO: { value: FiltroFatura; label: string }[] = [
  { value: 'todas', label: 'Todas' },
  { value: 'abertas', label: 'Abertas' },
  { value: 'vencidas', label: 'Vencidas' },
  { value: 'pagas', label: 'Pagas' },
];

function formularioInicial(rede: RedeComercialSaaS, fatura: FaturaSaaS | null, faturas: FaturaSaaS[]): FormFatura {
  if (fatura) {
    return {
      competencia: fatura.competencia.slice(0, 7),
      vencimento: fatura.vencimento.slice(0, 10),
      valor: centavosParaDigitacao(fatura.valor_centavos),
      status: fatura.status,
      pagoEm: fatura.pago_em?.slice(0, 10) ?? hojeISO(),
      metodo: fatura.metodo ?? '',
      observacao: fatura.observacao ?? '',
    };
  }
  const mes = mesSemFatura(faturas);
  return {
    competencia: mes,
    vencimento: vencimentoNoMes(mes, rede.dia_vencimento),
    valor: centavosParaDigitacao(rede.valor_mensal_centavos),
    status: 'aberta',
    pagoEm: hojeISO(),
    metodo: '',
    observacao: '',
  };
}

async function lerFaturas(redeId: string): Promise<FaturaSaaS[]> {
  const { data, error } = await supabase.rpc('saas_rede_faturas', { p_rede: redeId });
  if (error) throw error;
  return (data || []) as unknown as FaturaSaaS[];
}

/** A fatura pode ter mudado depois de a tela abrir (pagamento pela internet, outra pessoa no painel). */
async function continuaIgual(redeId: string, fatura: FaturaSaaS): Promise<boolean> {
  const atual = (await lerFaturas(redeId)).find((outra) => outra.id === fatura.id);
  return atual !== undefined && atual.status === fatura.status && atual.valor_centavos === fatura.valor_centavos;
}

/** Dias de atraso antes do modo de consulta (`assinatura_tolerancia_dias` no banco). */
const TOLERANCIA_DIAS = 7;

/** Baixa feita à mão: sem pagamento confirmado pelo provedor, dá para desfazer. (undefined = a situação do pagamento não veio.) */
const pagaAMao = (fatura: FaturaSaaS) => fatura.status === 'paga' && fatura.pagamento_status !== undefined && fatura.pagamento_status !== 'aprovado';

const MUDOU = 'Esta fatura mudou depois que a tela abriu. A lista já mostra como ela está: confira antes de continuar.';
const doMes = (faturas: FaturaSaaS[], mes: string) => faturas.some((outra) => outra.competencia.slice(0, 7) === mes);

function FormularioFatura({
  rede,
  fatura,
  faturas,
  onSalvo,
  onMudou,
  onCancelar,
}: {
  rede: RedeComercialSaaS;
  fatura: FaturaSaaS | null;
  faturas: FaturaSaaS[];
  onSalvo: () => Promise<void>;
  onMudou: (aviso: string) => Promise<void>;
  onCancelar: () => void;
}) {
  const { showAlert } = useCustomAlert();
  const [form, setForm] = useState<FormFatura>(() => formularioInicial(rede, fatura, faturas));
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // Estornada e contestada vêm do provedor: só aparecem quando já são a situação
  // desta fatura, e salvar sem trocar manda a mesma (o banco aceita mantê-las).
  const opcoesStatus =
    fatura && (fatura.status === 'estornada' || fatura.status === 'contestada')
      ? [...OPCOES_STATUS_FATURA, { value: fatura.status, label: STATUS_FATURA_META[fatura.status].label }]
      : OPCOES_STATUS_FATURA;

  function atualizar<C extends keyof FormFatura>(campo: C, valor: FormFatura[C]) {
    setForm((atual) => ({ ...atual, [campo]: valor }));
  }

  /** Trocar o mês leva o vencimento junto: é o mesmo dia combinado, no mês novo. */
  function escolherMes(mes: string) {
    setForm((atual) => ({ ...atual, competencia: mes, ...(/^\d{4}-\d{2}$/.test(mes) ? { vencimento: vencimentoNoMes(mes, rede.dia_vencimento) } : {}) }));
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (salvando) return;
    setErro(null);

    if (!/^\d{4}-\d{2}$/.test(form.competencia)) {
      setErro('Informe o mês da fatura.');
      return;
    }
    // Uma fatura por mês: lançar por cima trocaria o valor e a situação da que já existe.
    const mesOcupado = `${formatarCompetencia(`${form.competencia}-01`)} já tem fatura. Use Editar na lista para mudar.`;
    if (!fatura && doMes(faturas, form.competencia)) {
      setErro(mesOcupado);
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.vencimento)) {
      setErro('Informe a data de vencimento.');
      return;
    }
    if (!fatura && digitosParaCentavos(form.valor) <= 0) {
      setErro('Informe o valor da fatura.');
      return;
    }
    if (form.status === 'paga' && form.pagoEm > hojeISO()) {
      setErro('A data do pagamento não pode ser depois de hoje.');
      return;
    }

    setSalvando(true);
    try {
      if (fatura ? !(await continuaIgual(rede.id, fatura)) : doMes(await lerFaturas(rede.id), form.competencia)) {
        await onMudou(fatura ? MUDOU : mesOcupado);
        return;
      }
      const { error } = await supabase.rpc('saas_fatura_salvar', {
        p_rede: rede.id,
        p_competencia: fatura ? fatura.competencia.slice(0, 10) : `${form.competencia}-01`,
        p_vencimento: form.vencimento,
        p_valor_centavos: digitosParaCentavos(form.valor),
        p_status: form.status,
        p_observacao: form.observacao.trim() || null,
        p_pago_em: form.status === 'paga' ? form.pagoEm || hojeISO() : null,
        p_metodo: form.status === 'paga' ? form.metodo.trim() || null : null,
      });
      if (error) throw error;
      await onSalvo();
      await showAlert(
        fatura
          ? 'A fatura foi atualizada.'
          : `Fatura de ${formatarCompetencia(`${form.competencia}-01`)} criada para ${rede.nome}.`,
        { title: 'Fatura salva', type: 'success' },
      );
    } catch (falha) {
      setErro(mensagemDeErro(falha, 'Não foi possível salvar a fatura.'));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <form
      onSubmit={salvar}
      className="rounded-xl border border-neutral-900/10 bg-[#f8f8f6] p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-neutral-900">
            {fatura ? 'Editar fatura' : 'Nova fatura'}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-neutral-500">
            {fatura ? `Fatura de ${formatarCompetencia(fatura.competencia)}.` : 'Uma fatura por mês.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onCancelar}
          aria-label="Fechar formulário de fatura"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-neutral-400 hover:bg-white hover:text-neutral-900"
        >
          <X size={16} />
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="block">
          <span className={ROTULO}>Mês <span className="text-red-500">*</span></span>
          <input
            type="month"
            value={form.competencia}
            onChange={(event) => escolherMes(event.target.value)}
            disabled={fatura !== null}
            className={CAMPO}
            required
          />
        </label>
        <label className="block">
          <span className={ROTULO}>Vencimento <span className="text-red-500">*</span></span>
          <input
            type="date"
            value={form.vencimento}
            onChange={(event) => atualizar('vencimento', event.target.value)}
            className={CAMPO}
            required
          />
        </label>
      </div>

      <label className="mt-2 block">
        <span className={ROTULO}>Valor <span className="text-red-500">*</span></span>
        <span className="relative block">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-medium text-neutral-400">
            R$
          </span>
          <input
            value={form.valor}
            onChange={(event) => atualizar('valor', digitarMoeda(event.target.value))}
            inputMode="numeric"
            className={`${CAMPO} pl-9 tabular-nums`}
            placeholder="0,00"
          />
        </span>
      </label>

      <div className="mt-2">
        <span className={ROTULO}>Situação</span>
        <CustomSelect
          value={form.status}
          onChange={(valor) => atualizar('status', valor as StatusFaturaSaaS)}
          options={opcoesStatus}
          placeholder="Selecione..."
          triggerClassName="!h-11"
          size="md"
        />
      </div>

      {form.status === 'paga' && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="block">
            <span className={ROTULO}>Pago em</span>
            <input
              type="date"
              value={form.pagoEm}
              max={hojeISO()}
              onChange={(event) => atualizar('pagoEm', event.target.value)}
              className={CAMPO}
            />
          </label>
          <label className="block">
            <span className={ROTULO}>Forma</span>
            <input
              value={form.metodo}
              onChange={(event) => atualizar('metodo', event.target.value)}
              className={CAMPO}
              placeholder="Pix, boleto..."
            />
          </label>
        </div>
      )}

      <label className="mt-2 block">
        <span className={ROTULO}>Observação</span>
        <textarea
          value={form.observacao}
          onChange={(event) => atualizar('observacao', event.target.value)}
          rows={2}
          className="box-border w-full resize-y rounded-lg border border-neutral-200 bg-white px-3 py-2.5 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
          placeholder="Desconto combinado, nota fiscal, etc."
        />
      </label>

      <ErroInline mensagem={erro} className="mt-2" />

      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={onCancelar}
          className={`${BOTAO_ACAO} flex-1 border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50`}
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={salvando}
          className={`${BOTAO_ACAO} flex-1 bg-neutral-900 text-white hover:bg-neutral-800`}
        >
          {salvando ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
          {salvando ? 'Salvando...' : 'Salvar fatura'}
        </button>
      </div>
    </form>
  );
}

export default function RedeFaturas({ rede, faturas, cobrancaAutomatica = false, onAtualizar }: Props) {
  const { showConfirm, showAlert } = useCustomAlert();
  const [filtro, setFiltro] = useState<FiltroFatura>('todas');
  const [formAberto, setFormAberto] = useState(false);
  const [faturaEditando, setFaturaEditando] = useState<FaturaSaaS | null>(null);
  const [processandoId, setProcessandoId] = useState<number | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const formularioRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!formAberto) return;
    formularioRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [formAberto, faturaEditando]);

  // Estornada e contestada voltam a ser dívida: entram em "Em aberto", "Vencido" e nos filtros.
  const resumo = useMemo(() => {
    let aberto = 0;
    let vencido = 0;
    let pago = 0;
    for (const fatura of faturas) {
      if (faturaEmDivida(fatura)) {
        aberto += fatura.valor_centavos;
        if (faturaVencida(fatura)) vencido += fatura.valor_centavos;
      } else if (fatura.status === 'paga') {
        pago += fatura.valor_centavos;
      }
    }
    return { aberto, vencido, pago };
  }, [faturas]);

  const filtradas = useMemo(() => {
    if (filtro === 'todas') return faturas;
    if (filtro === 'abertas') return faturas.filter(faturaEmDivida);
    if (filtro === 'vencidas') return faturas.filter(faturaVencida);
    return faturas.filter((fatura) => fatura.status === 'paga');
  }, [faturas, filtro]);

  function abrirNova() {
    setFaturaEditando(null);
    setFormAberto(true);
    setErro(null);
  }

  function abrirEdicao(fatura: FaturaSaaS) {
    setFaturaEditando(fatura);
    setFormAberto(true);
    setErro(null);
  }

  function fecharFormulario() {
    setFormAberto(false);
    setFaturaEditando(null);
  }

  async function aoMudar(aviso: string) {
    fecharFormulario();
    setErro(aviso);
    await onAtualizar();
  }

  /** Pergunta ao Mercado Pago se já há pagamento desta fatura (o aviso dele pode ter se perdido). */
  async function conferirNoProvedor(fatura: FaturaSaaS) {
    setProcessandoId(fatura.id);
    setErro(null);
    const r = await chamarApi<{ aplicados?: number }>('/api/super-admin/assinaturas', {
      metodo: 'POST',
      corpo: { acao: 'conferir_fatura', fatura: fatura.id },
    });
    if (!r.ok) setErro(motivoLegivel(r.dados.error) || 'Não foi possível conferir a fatura.');
    else {
      await onAtualizar();
      void showAlert(
        r.dados.aplicados ? 'O pagamento foi encontrado e a fatura foi atualizada.' : 'O Mercado Pago não tem pagamento novo desta fatura.',
        { title: 'Fatura conferida', type: r.dados.aplicados ? 'success' : 'info' },
      );
    }
    setProcessandoId(null);
  }

  async function alterarStatus(fatura: FaturaSaaS, status: StatusFaturaSaaS) {
    if (status === fatura.status) return;
    if (status === 'cancelada') {
      const ok = await showConfirm(
        `Cancelar a fatura de ${formatarCompetencia(fatura.competencia)}? O valor deixa de contar como em aberto.`,
        { title: 'Cancelar fatura', confirmLabel: 'Cancelar fatura', cancelLabel: 'Voltar', type: 'warning' },
      );
      if (!ok) return;
    }
    if (status === 'aberta') {
      const atraso = diasAtraso(fatura.vencimento);
      const ok = await showConfirm(
        `Reabrir a fatura de ${formatarCompetencia(fatura.competencia)}? O valor volta a contar como em aberto.${
          atraso > 0 ? ` Ela venceu há ${pluralizar(atraso, 'dia', 'dias')}.` : ''}${
          cobrancaAutomatica && atraso > TOLERANCIA_DIAS ? ' A clínica pode entrar em modo de consulta na hora: para evitar, dê antes um prazo extra, aqui em Cobrança.' : ''}`,
        { title: 'Reabrir fatura', confirmLabel: 'Reabrir', cancelLabel: 'Voltar', type: 'warning' },
      );
      if (!ok) return;
    }

    setProcessandoId(fatura.id);
    setErro(null);
    try {
      if (!(await continuaIgual(rede.id, fatura))) {
        await aoMudar(MUDOU);
        return;
      }
      const { error } = await supabase.rpc('saas_fatura_status', {
        p_id: fatura.id,
        p_status: status,
        p_pago_em: status === 'paga' ? hojeISO() : null,
        p_metodo: null,
      });
      if (error) throw error;
      await onAtualizar();
      void showAlert(
        status === 'paga'
          ? 'Fatura marcada como paga.'
          : status === 'cancelada'
            ? 'Fatura cancelada.'
            : 'Fatura reaberta.',
        { title: 'Fatura atualizada', type: 'success' },
      );
    } catch (falha) {
      const mensagem = mensagemDeErro(falha, 'Não foi possível atualizar a fatura.');
      setErro(mensagem);
      void showAlert(mensagem, { title: 'Não foi possível atualizar', type: 'error' });
    } finally {
      setProcessandoId(null);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-neutral-900">Faturas</h3>
          <p className="mt-0.5 text-sm text-neutral-500">Uma por mês, com vencimento e situação.</p>
        </div>
        <button
          type="button"
          onClick={abrirNova}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800"
        >
          <Plus size={15} /> Nova fatura
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="min-w-0 rounded-lg border border-neutral-200 bg-white px-2 py-2">
          <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-400">
            Em aberto
          </p>
          <p className="mt-0.5 truncate text-[13px] font-semibold tabular-nums text-neutral-900">
            {moeda(resumo.aberto)}
          </p>
        </div>
        <div className="min-w-0 rounded-lg border border-neutral-200 bg-white px-2 py-2">
          <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-400">Vencido</p>
          <p
            className={`mt-0.5 truncate text-[13px] font-semibold tabular-nums ${resumo.vencido > 0 ? 'text-rose-600' : 'text-neutral-900'}`}
          >
            {moeda(resumo.vencido)}
          </p>
        </div>
        <div className="min-w-0 rounded-lg border border-neutral-200 bg-white px-2 py-2">
          <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-400">
            Recebido
          </p>
          <p className="mt-0.5 truncate text-[13px] font-semibold tabular-nums text-emerald-700">
            {moeda(resumo.pago)}
          </p>
        </div>
      </div>

      <SegmentedControl
        value={filtro}
        onChange={setFiltro}
        options={OPCOES_FILTRO}
        className="w-full !h-11"
      />

      {erro && <ErroInline mensagem={erro} />}

      {formAberto && (
        <div ref={formularioRef}>
          <FormularioFatura
            key={faturaEditando?.id ?? 'nova'}
            rede={rede}
            fatura={faturaEditando}
            faturas={faturas}
            onMudou={aoMudar}
            onCancelar={fecharFormulario}
            onSalvo={async () => {
              fecharFormulario();
              await onAtualizar();
            }}
          />
        </div>
      )}

      {faturas.length === 0 ? (
        <EstadoVazio
          icone={<FileText size={20} />}
          titulo="Nenhuma fatura cadastrada"
          descricao="Com a cobrança automática ela nasce sozinha. Sem ela, lance aqui a fatura de cada mês."
          acao={
            <button
              type="button"
              onClick={abrirNova}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800"
            >
              <Plus size={15} /> Criar primeira fatura
            </button>
          }
        />
      ) : filtradas.length === 0 ? (
        <EstadoVazio
          icone={<FileText size={20} />}
          titulo="Nenhuma fatura neste filtro"
          descricao="Troque o filtro para ver as demais cobranças."
          acao={
            <button
              type="button"
              onClick={() => setFiltro('todas')}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-200 px-4 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
            >
              Ver todas
            </button>
          }
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {filtradas.map((fatura) => {
            const vencida = faturaVencida(fatura);
            const atraso = diasAtraso(fatura.vencimento);
            const ocupado = processandoId === fatura.id;
            // Estornada e contestada também podem ser quitadas (ou canceladas) à mão, como a aberta.
            const emDivida = faturaEmDivida(fatura);
            const podeReabrir = fatura.status === 'cancelada' || pagaAMao(fatura);
            return (
              <li
                key={fatura.id}
                className={`rounded-xl border p-3 ${
                  vencida ? 'border-rose-200 bg-rose-50/30' : 'border-neutral-200 bg-white'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-neutral-900">
                      {formatarCompetencia(fatura.competencia)}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1 text-[11px] text-neutral-500">
                      <CalendarDays size={11} className="shrink-0" />
                      Vence {formatarData(fatura.vencimento)}
                      {vencida && (
                        <span className="font-medium text-rose-600">
                          · vencida há {pluralizar(atraso, 'dia', 'dias')}
                        </span>
                      )}
                    </p>
                  </div>
                  <ChipStatusFatura status={fatura.status} vencida={vencida} />
                </div>

                <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="text-base font-semibold tabular-nums text-neutral-900">
                    {moeda(fatura.valor_centavos)}
                  </span>
                  {fatura.origem && fatura.origem !== 'manual' && (
                    <span className="text-[11px] text-neutral-500">
                      {fatura.origem === 'checkout' ? 'Assinatura pela página' : 'Cobrança automática'}
                    </span>
                  )}
                  {fatura.pagamento_status && fatura.pagamento_status !== 'aprovado' && fatura.status !== 'paga' && (
                    <span className="text-[11px] font-medium text-amber-700">
                      {ESTADO_PAGAMENTO_META[fatura.pagamento_status].rotulo}
                      {motivoDoPagamento(fatura.pagamento_detalhe) ? `. ${motivoDoPagamento(fatura.pagamento_detalhe)}` : ''}
                    </span>
                  )}
                  {fatura.status === 'paga' && fatura.pago_em && (
                    <span className="text-[11px] text-neutral-500">
                      Pago em {formatarData(fatura.pago_em)}
                      {fatura.metodo ? ` · ${fatura.metodo}` : ''}
                    </span>
                  )}
                </div>

                {fatura.observacao && (
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-neutral-500">
                    {fatura.observacao}
                  </p>
                )}

                <div className="mt-3 grid grid-cols-2 gap-2">
                  {emDivida && (
                    <button
                      type="button"
                      onClick={() => alterarStatus(fatura, 'paga')}
                      disabled={ocupado}
                      className={`${BOTAO_ACAO} col-span-2 bg-neutral-900 text-white hover:bg-neutral-800`}
                    >
                      {ocupado ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <CheckCircle2 size={14} />
                      )}
                      Marcar como paga
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => abrirEdicao(fatura)}
                    disabled={ocupado}
                    className={`${BOTAO_ACAO} ${emDivida || podeReabrir ? '' : 'col-span-2'} border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50`}
                  >
                    <Pencil size={13} /> Editar
                  </button>
                  {emDivida && (
                    <button
                      type="button"
                      onClick={() => alterarStatus(fatura, 'cancelada')}
                      disabled={ocupado}
                      className={`${BOTAO_ACAO} border border-neutral-200 bg-white text-neutral-500 hover:bg-rose-50 hover:text-rose-700`}
                    >
                      <Ban size={13} /> Cancelar
                    </button>
                  )}
                  {emDivida && (fatura.tem_link || fatura.pagamento_status) && (
                    <button
                      type="button"
                      onClick={() => void conferirNoProvedor(fatura)}
                      disabled={ocupado}
                      className={`${BOTAO_ACAO} col-span-2 border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50`}
                    >
                      <Search size={13} /> Conferir no Mercado Pago
                    </button>
                  )}
                  {podeReabrir && (
                    <button
                      type="button"
                      onClick={() => alterarStatus(fatura, 'aberta')}
                      disabled={ocupado}
                      className={`${BOTAO_ACAO} border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50`}
                    >
                      <RotateCcw size={13} /> Reabrir
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
