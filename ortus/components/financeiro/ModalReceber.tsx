'use client';

/** Receber uma conta em aberto: toda ou em parte, em uma ou mais formas. Ficha, Financeiro, Início e Agenda usam este. */
import { useEffect, useState } from 'react';
import { CheckCircle, Loader2 } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import CamposRecebimento, { useRecebimento } from '@/components/financeiro/CamposRecebimento';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import { comissaoDoRecebimento } from '@/lib/comissoes';
import type { TaxaMaquininha } from '@/lib/configDefaults';
import { coberturaDoOrcamento } from '@/lib/db/orcamentos';
import { receberConta } from '@/lib/debitosPaciente';
import { instanteDoPagamento, type ContaAReceber } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { formatarDinheiro } from '@/lib/orcamentos';
import { carregarTaxasAtivas } from '@/lib/recebimentoAgendamento';
import { useModulos } from '@/lib/useModulos';

export function mensagemDoRecebimento(quitado: number, restante: number, comissao: { total: number; nomes: string[] }): string {
  const base = restante > 0 ? `Recebidos ${formatarDinheiro(quitado)}. Faltam ${formatarDinheiro(restante)}.` : 'Recebimento registrado.';
  if (comissao.total <= 0) return base;
  return `${base} Comissão de ${formatarDinheiro(comissao.total)}${comissao.nomes.length ? ` para ${comissao.nomes.join(' e ')}` : ''}.`;
}

/** Receber consulta em parte cria um débito, e isso o banco só aceita de quem cuida da ficha, do dinheiro ou dos orçamentos. */
export function usePorQueSoInteiro(clinicaId: number): string {
  const { conhecido, pode } = useModulos();
  return !conhecido || pode(['ficha_paciente', 'financeiro', 'orcamentos'], clinicaId)
    ? ''
    : 'Seu acesso só recebe a consulta inteira: deixe em aberto e peça a quem cuida da ficha ou do Financeiro.';
}

type Props = {
  conta: ContaAReceber | null;
  /** O que saber antes de receber: a conta é de outra unidade, e o dinheiro entra no caixa de lá. */
  aviso?: string;
  onClose: () => void;
  onRecebido: (mensagem: string) => void;
  /** Depois de uma recusa: a conta pode ter mudado em outra tela. */
  onFalhou?: () => void;
  zIndex?: number;
};

export default function ModalReceber({ conta, ...resto }: Props) {
  if (!conta) return null;
  return <Conteudo key={conta.id} conta={conta} {...resto} />;
}

function Conteudo({ conta, aviso, onClose, onRecebido, onFalhou, zIndex = 90 }: Omit<Props, 'conta'> & { conta: ContaAReceber }) {
  const [taxas, setTaxas] = useState<TaxaMaquininha[] | null>(null);
  const [erroTaxas, setErroTaxas] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [cobrado, setCobrado] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    carregarTaxasAtivas(conta.clinicaId).then((t) => { if (vivo) setTaxas(t); }).catch(() => { if (vivo) setErroTaxas(true); });
    return () => { vivo = false; };
  }, [conta.clinicaId, tentativa]);

  // Consulta em aberto cujo procedimento o orçamento também cobra: a pessoa precisa saber antes de receber.
  useEffect(() => {
    if (conta.origem !== 'consulta' || !conta.pacienteId) return;
    let vivo = true;
    coberturaDoOrcamento(conta.pacienteId, { procedimento: conta.descricao, incluirConcluidos: true })
      .then((c) => { if (vivo && c?.orcamentoId) setCobrado(c.procedimento); })
      .catch(() => undefined); // é só um aviso: receber continua possível
    return () => { vivo = false; };
  }, [conta.origem, conta.pacienteId, conta.descricao]);

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!ocupado} closeOnEscape={!ocupado} maxWidth="xl" zIndex={zIndex} hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
      <div className="shrink-0 border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">Registrar recebimento</h3>
        <p className="mt-0.5 break-words text-sm text-neutral-500">{[conta.paciente, conta.descricao].filter(Boolean).join(' · ')}</p>
      </div>
      {aviso && <p className="mx-5 mt-4 shrink-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:mx-6">{aviso}</p>}
      {cobrado && (
        <p className="mx-5 mt-4 shrink-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:mx-6">
          {cobrado} também está num orçamento aprovado deste paciente. Se for a mesma cobrança, não receba: feche e cancele esta conta em Débitos, na ficha, ou em Financeiro &gt; A receber.
        </p>
      )}
      {taxas ? (
        <Formulario conta={conta} taxas={taxas} onClose={onClose} onRecebido={onRecebido} onFalhou={onFalhou} onOcupado={setOcupado} />
      ) : (
        <div className="space-y-3 px-5 py-4 sm:px-6">
          {erroTaxas ? (
            <>
              <p className="text-sm text-neutral-700">Não foi possível carregar as taxas da clínica. Confira a internet e tente de novo.</p>
              <button type="button" onClick={() => { setErroTaxas(false); setTentativa((n) => n + 1); }} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:h-9">Tentar de novo</button>
            </>
          ) : (
            <div className="h-24 animate-pulse rounded-md bg-neutral-100" />
          )}
        </div>
      )}
    </Modal>
  );
}

function Formulario({ conta, taxas, onClose, onRecebido, onFalhou, onOcupado }: {
  conta: ContaAReceber; taxas: TaxaMaquininha[]; onClose: () => void; onRecebido: (mensagem: string) => void; onFalhou?: () => void; onOcupado: (ocupado: boolean) => void;
}) {
  const hoje = hojeNoFuso();
  const semAcesso = usePorQueSoInteiro(conta.clinicaId);
  const soInteiro = conta.origem === 'manual' ? 'Receita lançada à mão é recebida inteira.' : conta.origem === 'consulta' ? semAcesso : '';
  const campos = useRecebimento({ valor: conta.valor, taxas, soInteiro, hoje });
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function confirmar() {
    if (salvando || campos.erro) return;
    setSalvando(true);
    onOcupado(true);
    setErro(null);
    try {
      const r = await receberConta(conta, campos.recebimento, instanteDoPagamento(campos.dia, hoje));
      const comissao = r ? await comissaoDoRecebimento(r.origem, r.origemId) : { total: 0, nomes: [] };
      onRecebido(mensagemDoRecebimento(campos.recebimento.quitado, r?.restante ?? 0, comissao));
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível registrar o recebimento. Tente de novo.'));
      setSalvando(false);
      onOcupado(false);
      onFalhou?.();
    }
  }

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
        <p className="text-xl font-semibold tabular-nums text-neutral-900">
          {formatarDinheiro(conta.valor)}
          {conta.valorOriginal > conta.valor && conta.parcelas == null && <span className="ml-1.5 text-sm font-normal text-neutral-500">em aberto de {formatarDinheiro(conta.valorOriginal)}</span>}
        </p>
        <div className="mt-3"><CamposRecebimento campos={campos} /></div>
        {erro && <ErroDoPopup className="mt-3">{erro}</ErroDoPopup>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
        <button type="button" onClick={confirmar} disabled={salvando || Boolean(campos.erro)} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />} Receber {formatarDinheiro(campos.recebimento.quitado)}
        </button>
      </div>
    </>
  );
}
