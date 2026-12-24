'use client';

/** Financeiro > Comissões: o que o banco lançou no período, por profissional, e o pagamento (só o administrador). */
import { useMemo, useState } from 'react';
import { CheckCircle, ChevronDown, Loader2 } from 'lucide-react';
import CampoData from '@/components/ui/CampoData';
import CustomSelect from '@/components/ui/CustomSelect';
import MenuPontos from '@/components/ui/MenuPontos';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import Modal from '@/components/ui/Modal';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { useLeitura } from '@/components/financeiro/useLeitura';
import { listarComissoes, pagarComissoes, porProfissional, ROTULO_GATILHO, voltarComissaoParaPagar, type Comissao, type ComissoesDoProfissional } from '@/lib/comissoes';
import { centavos, somarDias } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { useAdminDaClinica } from '@/lib/meuProfissional';
import { formatarDia, formatarDinheiro } from '@/lib/orcamentos';

type Props = {
  clinicaIds: number[];
  /** Clínica do menu; vazia em "Todas as clínicas" (aí só dá para ver). */
  clinicaFixa: number | null;
  inicio: string;
  fim: string;
  onAviso: (mensagem: string) => void;
  /** Depois de pagar: a tela oferece lançar a despesa no caixa. */
  onPagou: (pago: { nomes: string; total: number; dia: string }) => void;
};

const cartao = 'rounded-xl border border-neutral-200 bg-white';

export default function Comissoes({ clinicaIds, clinicaFixa, inicio, fim, onAviso, onPagou }: Props) {
  const admin = useAdminDaClinica(clinicaFixa);
  const [status, setStatus] = useState<'pendente' | 'pago'>('pendente');
  const [profissional, setProfissional] = useState('todos');
  const [comAnteriores, setComAnteriores] = useState(false);
  const [abertos, setAbertos] = useState<number[]>([]);
  const [pagando, setPagando] = useState<ComissoesDoProfissional | null>(null);
  const [voltando, setVoltando] = useState<string | null>(null);
  const { dados, erro, recarregar } = useLeitura(`${clinicaIds.join(',')}|${status}|${inicio}|${fim}`, async () => {
    const [doPeriodo, antes] = await Promise.all([
      listarComissoes({ clinicaIds, status, inicio, fim }),
      status === 'pendente' ? listarComissoes({ clinicaIds, status, fim: somarDias(inicio, -1) }) : Promise.resolve([]),
    ]);
    return { doPeriodo, antes };
  }, 'Não foi possível carregar as comissões. Tente de novo.');
  const lista = dados?.doPeriodo ?? null;
  const anteriores = useMemo(() => dados?.antes ?? [], [dados]);

  const visiveis = [...(comAnteriores ? anteriores : []), ...(lista ?? [])];
  const nomes = useMemo(() => [...new Map([...anteriores, ...(lista ?? [])].map((c) => [String(c.profissionalId), c.profissional])).entries()], [anteriores, lista]);
  // Quem estava escolhido pode não ter nada no mês novo: aí valem todos, em vez de uma lista vazia sem explicação.
  const escolhido = nomes.some(([id]) => id === profissional) ? profissional : 'todos';
  const doEscolhido = (c: Comissao) => escolhido === 'todos' || String(c.profissionalId) === escolhido;
  const grupos = porProfissional(visiveis.filter(doEscolhido));
  const total = centavos(grupos.reduce((s, g) => s + g.total, 0));
  const totalAnterior = centavos(anteriores.filter(doEscolhido).reduce((s, c) => s + c.valor, 0));

  async function voltar(c: Comissao) {
    if (voltando) return;
    setVoltando(c.id);
    try {
      await voltarComissaoParaPagar(c.id);
      onAviso('A comissão voltou para "A pagar".');
    } catch (e) {
      onAviso(fraseDeErro(e, 'Não foi possível mudar a comissão. Tente de novo.'));
    }
    setVoltando(null);
    recarregar();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className={`${cartao} flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:p-4`}>
        <SegmentedControl value={status} onChange={setStatus} className="!h-[46px] sm:!h-10 sm:w-[16rem]" options={[{ value: 'pendente', label: 'A pagar' }, { value: 'pago', label: 'Pagas' }]} />
        <div className="min-w-0 sm:w-64">
          <CustomSelect value={escolhido} onChange={setProfissional} options={[{ value: 'todos', label: 'Todos os profissionais' }, ...nomes.map(([id, nome]) => ({ value: id, label: nome }))]} size="md" />
        </div>
        <p className="text-sm text-neutral-500 sm:ml-auto">{status === 'pendente' ? 'A pagar' : 'Pago'} <span className="font-semibold tabular-nums text-neutral-900">{lista === null ? '—' : formatarDinheiro(total)}</span></p>
      </div>
      {status === 'pendente' && totalAnterior !== 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="min-w-0 flex-1">De antes deste período ainda há {formatarDinheiro(totalAnterior)} a pagar.</span>
          <button type="button" onClick={() => setComAnteriores((v) => !v)} className="inline-flex h-10 items-center rounded-md border border-amber-300 px-3 text-sm font-medium hover:bg-amber-100 sm:h-8">{comAnteriores ? 'Tirar da lista' : 'Juntar na lista'}</button>
        </div>
      )}
      {status === 'pendente' && !admin && (
        <p className="text-sm text-neutral-500">{clinicaFixa ? 'Quem marca comissão como paga é o administrador da clínica.' : 'Para marcar comissões como pagas, escolha uma clínica no menu.'}</p>
      )}
      {erro && (
        <div className={`${cartao} flex flex-wrap items-center gap-3 p-3 text-sm text-neutral-700`}>
          <span className="min-w-0 flex-1">{erro}{lista ? ' A lista abaixo é da última leitura.' : ''}</span>
          <button type="button" onClick={recarregar} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium hover:bg-neutral-50 sm:h-8">Tentar de novo</button>
        </div>
      )}
      {lista === null ? (!erro && <div className="h-20 animate-pulse rounded-xl bg-white" />) : grupos.length === 0 ? (
        <p className="rounded-xl border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">{status === 'pendente' ? 'Nenhuma comissão a pagar neste período.' : 'Nenhuma comissão paga neste período.'}</p>
      ) : grupos.map((g) => {
        const aberto = abertos.includes(g.profissionalId);
        return (
          <section key={g.profissionalId} className={`${cartao} overflow-hidden`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4">
              <button type="button" aria-expanded={aberto} onClick={() => setAbertos((a) => (aberto ? a.filter((id) => id !== g.profissionalId) : [...a, g.profissionalId]))} className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left">
                <ChevronDown size={16} className={`shrink-0 text-neutral-400 ${aberto ? 'rotate-180' : ''}`} />
                <span className="min-w-0">
                  <span className="block break-words text-sm font-medium text-neutral-900 sm:truncate">{g.profissional}</span>
                  <span className="text-xs text-neutral-500">{g.comissoes.length} {g.comissoes.length === 1 ? 'lançamento' : 'lançamentos'}</span>
                </span>
              </button>
              <span className="shrink-0 text-base font-semibold tabular-nums text-neutral-900">{formatarDinheiro(g.total)}</span>
              {status === 'pendente' && admin && (
                <button type="button" onClick={() => setPagando(g)} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 sm:h-8"><CheckCircle size={13} /> Marcar como paga</button>
              )}
            </div>
            {aberto && (
              <ul className="divide-y divide-neutral-100 border-t border-neutral-100">
                {g.comissoes.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 px-3 py-2 sm:px-4">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm text-neutral-900 sm:truncate">{[c.paciente, c.descricao].filter(Boolean).join(' · ')}</p>
                      <p className="mt-0.5 text-xs text-neutral-500">
                        {formatarDia(c.competencia)}{c.gatilho ? ` · ${ROTULO_GATILHO[c.gatilho]}` : ''}
                        {c.percentual != null && c.valorBase > 0 ? ` · ${c.percentual.toLocaleString('pt-BR')}% de ${formatarDinheiro(c.valorBase)}` : ''}
                        {c.pagoEm ? ` · paga em ${formatarDia(c.pagoEm)}${c.pagoPor ? ` por ${c.pagoPor}` : ''}` : ''}
                      </p>
                    </div>
                    <span className={`shrink-0 text-sm font-semibold tabular-nums ${c.valor < 0 ? 'text-red-600' : 'text-neutral-900'}`}>{formatarDinheiro(c.valor)}</span>
                    {status === 'pago' && admin && (
                      <MenuPontos itens={[{ id: 'voltar', label: 'Voltar para "A pagar"', onClick: () => { void voltar(c); } }]} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 sm:h-8 sm:w-8" />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {pagando && (
        <PagarComissoes
          grupo={pagando}
          onClose={() => setPagando(null)}
          onFalhou={recarregar}
          onPago={({ quantidade, total: somaPaga, parou, dia }) => {
            recarregar();
            const porque = parou ? 'As outras não foram: tente de novo.' : 'As outras já tinham mudado em outra tela.';
            onAviso(quantidade < pagando.comissoes.length
              ? `${quantidade} de ${pagando.comissoes.length} foram marcadas: ${formatarDinheiro(somaPaga)}. ${porque}`
              : 'Comissão marcada como paga.');
            onPagou({ nomes: pagando.profissional, total: somaPaga, dia });
          }}
        />
      )}
    </div>
  );
}

function PagarComissoes({ grupo, onClose, onPago, onFalhou }: {
  grupo: ComissoesDoProfissional; onClose: () => void; onPago: (pago: { quantidade: number; total: number; parou: boolean; dia: string }) => void; onFalhou: () => void;
}) {
  const hoje = hojeNoFuso();
  const [dia, setDia] = useState(hoje);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function pagar() {
    if (salvando || !dia) return;
    if (dia > hoje) { setErro('A data do pagamento não pode ser futura.'); return; }
    setSalvando(true);
    setErro(null);
    try {
      const pagas = await pagarComissoes(grupo.comissoes.map((c) => c.id), dia);
      onPago({ ...pagas, dia });
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível marcar como paga. Tente de novo.'));
      setSalvando(false);
      onFalhou();
    }
  }

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="md" zIndex={90} hideCloseButton panelClassName="overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">Marcar comissão como paga</h3>
        <p className="mt-0.5 break-words text-sm text-neutral-500">{grupo.profissional} · {grupo.comissoes.length} {grupo.comissoes.length === 1 ? 'lançamento' : 'lançamentos'}</p>
      </div>
      <div className="space-y-3 px-5 py-4 sm:px-6">
        <p className="text-xl font-semibold tabular-nums text-neutral-900">{formatarDinheiro(grupo.total)}</p>
        <div className="sm:max-w-[12rem]">
          <span className="mb-1.5 block text-xs font-medium text-neutral-500">Data do pagamento <span className="text-red-500">*</span></span>
          <CampoData value={dia} onChange={setDia} />
        </div>
        <p className="text-xs text-neutral-500">Isto só marca a comissão. Em seguida você pode lançar a despesa no caixa.</p>
        {erro && <ErroDoPopup>{erro}</ErroDoPopup>}
      </div>
      <div className="flex justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
        <button type="button" onClick={pagar} disabled={salvando || !dia} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando && <Loader2 size={14} className="animate-spin" />} Marcar como paga
        </button>
      </div>
    </Modal>
  );
}
