'use client';

/** Uma conta a receber na lista e o que se faz com ela (receber, parcelar, editar, cancelar). A mesma na ficha e no Financeiro. */
import { useState, type ReactNode } from 'react';
import { CheckCircle } from 'lucide-react';
import MenuPontos from '@/components/ui/MenuPontos';
import ModalDebito from '@/components/financeiro/ModalDebito';
import ModalMotivo from '@/components/financeiro/ModalMotivo';
import ModalParcelar from '@/components/financeiro/ModalParcelar';
import ModalReceber from '@/components/financeiro/ModalReceber';
import { cancelarConta } from '@/lib/debitosPaciente';
import { diasEntre, estaVencida, type ContaAReceber } from '@/lib/dinheiro';
import { formatarDia, formatarDinheiro } from '@/lib/orcamentos';

type Acao = 'receber' | 'parcelar' | 'editar' | 'cancelar';

/**
 * Guarda qual popup está aberto. `modais` entra uma vez no fim da tela. `onFalhou` relê a lista sem avisar: quando o
 * banco recusa, o mais comum é a conta ter mudado em outra tela. `avisoDe` é o que a pessoa precisa saber antes de receber.
 */
export function useAcoesDaConta(onMudou: (mensagem: string) => void, onFalhou?: () => void, avisoDe?: (conta: ContaAReceber) => string): { abrir: (acao: Acao, conta: ContaAReceber) => void; modais: ReactNode } {
  const [aberta, setAberta] = useState<{ acao: Acao; conta: ContaAReceber } | null>(null);
  const fechar = () => setAberta(null);
  const conta = aberta?.conta;
  return {
    abrir: (acao, alvo) => setAberta({ acao, conta: alvo }),
    modais: !aberta || !conta ? null : aberta.acao === 'receber' ? (
      <ModalReceber conta={conta} aviso={avisoDe?.(conta)} onClose={fechar} onRecebido={onMudou} onFalhou={onFalhou} />
    ) : aberta.acao === 'parcelar' ? (
      <ModalParcelar conta={conta} onClose={fechar} onParcelado={onMudou} onFalhou={onFalhou} />
    ) : aberta.acao === 'editar' ? (
      <ModalDebito conta={conta} onClose={fechar} onSalvo={onMudou} onFalhou={onFalhou} />
    ) : (
      <ModalMotivo
        titulo="Cancelar cobrança"
        assunto={`${[conta.paciente, conta.descricao].filter(Boolean).join(' · ')} · ${formatarDinheiro(conta.valor)}`}
        explicacao={conta.valorOriginal > conta.valor
          ? 'O que falta sai de A receber. O que já foi recebido continua no caixa.'
          : 'A cobrança sai de A receber e o motivo fica guardado. Se o paciente pagou, use Receber.'}
        exemplo="Ex.: paciente desistiu, valor negociado, lançado em dobro"
        confirmar="Cancelar cobrança"
        falha="Não foi possível cancelar a cobrança. Tente de novo."
        onFalhou={onFalhou}
        onClose={fechar}
        onConfirmar={async (motivo) => { await cancelarConta(conta, motivo); onMudou('Cobrança cancelada.'); }}
      />
    ),
  };
}

export function textoDoVencimento(conta: ContaAReceber, hoje: string): string {
  const dias = diasEntre(conta.vencimento, hoje);
  const plural = `${Math.abs(dias)} ${Math.abs(dias) === 1 ? 'dia' : 'dias'}`;
  if (!conta.temVencimento) return dias > 0 ? `Em aberto há ${plural}` : 'Em aberto desde hoje';
  if (dias > 0) return `Venceu há ${plural}`;
  return dias === 0 ? 'Vence hoje' : `Vence em ${formatarDia(conta.vencimento)}`;
}

export default function LinhaDaConta({ conta, hoje, unidade, aviso, onAcao, onEditarManual }: {
  conta: ContaAReceber;
  hoje: string;
  /** Nome da clínica da conta, em "Todas as clínicas". */
  unidade?: string;
  /** A conta é de outra unidade. */
  aviso?: string;
  onAcao: (acao: Acao, conta: ContaAReceber) => void;
  /** Entrada lançada à mão é editada no popup de lançamento do Financeiro. */
  onEditarManual?: (conta: ContaAReceber) => void;
}) {
  const manual = conta.origem === 'manual';
  const detalhes = [
    conta.parcela && conta.parcelas ? `Parcela ${conta.parcela} de ${conta.parcelas}` : '',
    conta.origem === 'consulta' ? 'Consulta' : conta.origem === 'orcamento' ? 'Orçamento' : manual ? 'Lançamento' : 'Débito',
    conta.profissional,
    conta.valorOriginal > conta.valor && conta.parcelas == null ? `de ${formatarDinheiro(conta.valorOriginal)}` : '',
    unidade,
  ].filter(Boolean).join(' · ');
  const itens = [
    ...(manual || conta.parcelas != null ? [] : [{ id: 'parcelar', label: 'Parcelar', onClick: () => onAcao('parcelar', conta) }]),
    ...(conta.origem === 'debito' || conta.origem === 'orcamento' ? [{ id: 'editar', label: 'Editar', onClick: () => onAcao('editar', conta) }] : []),
    ...(manual && onEditarManual ? [{ id: 'editar', label: 'Editar', onClick: () => onEditarManual(conta) }] : []),
    { id: 'cancelar', label: 'Cancelar cobrança', perigo: true, onClick: () => onAcao('cancelar', conta) },
  ];
  return (
    // Celular: a descrição ocupa a linha de cima; valor, Receber e o menu ficam embaixo.
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:flex-nowrap">
      <div className="min-w-0 flex-1 basis-full sm:basis-auto">
        <p className="break-words text-sm font-medium text-neutral-900 sm:truncate">{conta.descricao}</p>
        <p className="mt-0.5 text-xs text-neutral-500">
          <span className={estaVencida(conta, hoje) ? 'font-medium text-red-600' : ''}>{textoDoVencimento(conta, hoje)}</span>
          {detalhes ? ` · ${detalhes}` : ''}
        </p>
        {aviso && <p className="mt-0.5 break-words text-xs text-amber-700">{aviso}</p>}
        {conta.desfeito && (
          <p className="mt-0.5 break-words text-xs text-neutral-500">
            Recebimento desfeito em {formatarDia(conta.desfeito.dia)}{conta.desfeito.por ? ` por ${conta.desfeito.por}` : ''}{conta.desfeito.motivo ? `: ${conta.desfeito.motivo}` : ''}
          </p>
        )}
      </div>
      <p className="mr-auto shrink-0 text-base font-semibold tabular-nums text-neutral-900 sm:mr-0 sm:text-sm">{formatarDinheiro(conta.valor)}</p>
      <button type="button" onClick={() => onAcao('receber', conta)} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 sm:h-8 sm:px-2.5">
        <CheckCircle size={13} /> Receber
      </button>
      <MenuPontos itens={itens} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 sm:h-8 sm:w-8" />
    </div>
  );
}
