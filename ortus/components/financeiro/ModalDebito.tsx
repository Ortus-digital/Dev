'use client';

/** Lançar um débito do paciente, ou editar um que está em aberto (descrição, vencimento e, se foi lançado à mão, o valor). */
import { useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import CampoData from '@/components/ui/CampoData';
import Modal from '@/components/ui/Modal';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import { criarDebito, editarConta, estornarRecebimento, listarNaoPagos, podeMudarValor, type ItemNaoPago } from '@/lib/debitosPaciente';
import { diaDe, erroDoValor, lerDinheiro, paraCampo, type ContaAReceber } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { formatarDia, formatarDinheiro } from '@/lib/orcamentos';

type Props = {
  /** Editar: a conta. Novo: vazio, com paciente e clínica. */
  conta?: ContaAReceber | null;
  paciente?: { id: string; nome: string; clinicaId: number };
  onClose: () => void;
  onSalvo: (mensagem: string) => void;
  /** Depois de uma recusa: a conta pode ter mudado em outra tela, ou só parte foi gravada. */
  onFalhou?: () => void;
};

const campo = 'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900 disabled:bg-neutral-100 disabled:text-neutral-500';
const rotulo = 'mb-1.5 block text-xs font-medium text-neutral-500';

export default function ModalDebito({ conta, paciente, onClose, onSalvo, onFalhou }: Props) {
  const [descricao, setDescricao] = useState(conta?.descricao ?? '');
  const [valor, setValor] = useState(paraCampo(conta?.valor ?? 0));
  const [vencimento, setVencimento] = useState(conta?.temVencimento ? conta.vencimento : '');
  const [erroVencimento, setErroVencimento] = useState<string | null>(null);
  const [naoPagos, setNaoPagos] = useState<ItemNaoPago[]>([]);
  const [marcados, setMarcados] = useState<string[]>([]);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const travaValor = conta ? !podeMudarValor(conta) : false;
  const chaveDe = (i: ItemNaoPago) => `${i.tipo}:${i.id}`;

  const pacienteId = conta ? null : paciente?.id ?? null;
  useEffect(() => {
    if (!pacienteId) return;
    let vivo = true;
    // A lista é um atalho: se não carregar, o débito escrito à mão continua funcionando.
    listarNaoPagos(pacienteId).then((itens) => { if (vivo) setNaoPagos(itens); }).catch(() => undefined);
    return () => { vivo = false; };
  }, [pacienteId]);

  async function salvar() {
    if (salvando || erroVencimento) return;
    const ilegivel = erroDoValor(valor, 'o valor');
    setErro(ilegivel || null);
    if (ilegivel) return;
    const total = lerDinheiro(valor);
    const escrito = Boolean(descricao.trim()) || total > 0;
    if (conta || escrito) {
      if (!descricao.trim()) { setErro('Informe a descrição.'); return; }
      if (!(total > 0)) { setErro('Informe um valor maior que zero.'); return; }
    } else if (marcados.length === 0) { setErro('Escreva o débito ou marque o que não foi pago.'); return; }

    setSalvando(true);
    try {
      if (conta) {
        await editarConta(conta, { descricao, valor: total, vencimento: vencimento || null });
        onSalvo('Débito atualizado.');
      } else if (paciente) {
        if (escrito) {
          await criarDebito({ pacienteId: paciente.id, clinicaId: paciente.clinicaId, descricao, valor: total, vencimento: vencimento || null });
          // Se algo abaixo falhar, salvar de novo não lança este outra vez.
          setDescricao(''); setValor(''); setVencimento('');
        }
        for (const item of naoPagos.filter((i) => marcados.includes(chaveDe(i)))) {
          if (item.tipo === 'consulta') await estornarRecebimento({ tabela: 'agendamentos', id: Number(item.id) }, 'Marcada como não paga na ficha');
          else await criarDebito({ pacienteId: paciente.id, clinicaId: paciente.clinicaId, descricao: item.descricao, valor: item.valor, tratamentoId: item.id, profissionalId: item.profissionalId });
          setNaoPagos((atual) => atual.filter((i) => chaveDe(i) !== chaveDe(item)));
          setMarcados((atual) => atual.filter((k) => k !== chaveDe(item)));
        }
        onSalvo('Débito registrado.');
      }
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível salvar o débito. Tente de novo.'));
      setSalvando(false);
      onFalhou?.();
    }
  }

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="md" zIndex={90} hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
      <div className="shrink-0 border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">{conta ? 'Editar débito' : 'Adicionar débito'}</h3>
        <p className="mt-0.5 break-words text-sm text-neutral-500">{conta?.paciente || paciente?.nome || ''}</p>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
        <label className="block">
          <span className={rotulo}>Descrição <span className="text-red-500">*</span></span>
          <input value={descricao} onChange={(e) => setDescricao(e.target.value)} maxLength={300} className={campo} placeholder="Restauração, consulta, material" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className={rotulo}>Valor (R$) <span className="text-red-500">*</span></span>
            <input inputMode="decimal" value={valor} disabled={travaValor} onFocus={(e) => e.target.select()} onChange={(e) => setValor(e.target.value)} className={campo} placeholder="0,00" />
          </label>
          <div>
            <span className={rotulo}>Vence em</span>
            <CampoData value={vencimento} onChange={setVencimento} onErro={setErroVencimento} />
          </div>
        </div>
        {travaValor && <p className="text-xs text-neutral-500">O valor vem do orçamento, da consulta ou do parcelamento. Para dar desconto, cancele a cobrança do que não vai ser pago.</p>}
        {naoPagos.length > 0 && (
          <div>
            <p className={rotulo}>Ou marque o que não foi pago</p>
            <ul className="max-h-52 divide-y divide-neutral-100 overflow-y-auto rounded-md border border-neutral-200">
              {naoPagos.map((item) => {
                const marcado = marcados.includes(chaveDe(item));
                return (
                  <li key={chaveDe(item)}>
                    <button
                      type="button"
                      aria-pressed={marcado}
                      disabled={salvando}
                      onClick={() => setMarcados((atual) => (marcado ? atual.filter((k) => k !== chaveDe(item)) : [...atual, chaveDe(item)]))}
                      className="flex min-h-[44px] w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-neutral-50 sm:min-h-[36px]"
                    >
                      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md border ${marcado ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-300 bg-white'}`}>{marcado && <Check size={11} strokeWidth={3} />}</span>
                      <span className="min-w-0 flex-1 break-words text-xs font-medium text-neutral-800 sm:truncate">{item.descricao}</span>
                      <span className="shrink-0 text-[11px] text-neutral-400">{item.dia ? formatarDia(diaDe(item.dia)) : ''}</span>
                      <span className="shrink-0 text-xs tabular-nums text-neutral-700">{formatarDinheiro(item.valor)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="mt-1.5 text-xs text-neutral-500">A consulta marcada sai do caixa e volta a ficar em aberto.</p>
          </div>
        )}
        {erro && <ErroDoPopup>{erro}</ErroDoPopup>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
        <button type="button" onClick={salvar} disabled={salvando || Boolean(erroVencimento)} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando && <Loader2 size={14} className="animate-spin" />} Salvar
        </button>
      </div>
    </Modal>
  );
}
