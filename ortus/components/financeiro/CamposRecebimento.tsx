'use client';

/**
 * Formas de pagamento de um recebimento: uma ou várias, com parcelas, taxa da maquininha e a opção de
 * repassar a taxa. Os mesmos campos em "Registrar recebimento" e em "Concluir atendimento".
 */
import { useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import CampoData from '@/components/ui/CampoData';
import CustomSelect from '@/components/ui/CustomSelect';
import Switch from '@/components/ui/Switch';
import type { TaxaMaquininha } from '@/lib/configDefaults';
import { centavos, erroDoValor, lerDinheiro, montarRecebimento, opcoesDeForma, paraCampo, type OpcaoDeForma, type Recebimento } from '@/lib/dinheiro';
import { formatarDinheiro } from '@/lib/orcamentos';

type Parte = { chave: string; forma: string; parcelas: number; valor: string };

const MAXIMO_DE_FORMAS = 5;
const nova = (forma: string, valor: number): Parte => ({ chave: crypto.randomUUID(), forma, parcelas: 1, valor: paraCampo(valor) });

/**
 * Estado e conta dos campos. `soInteiro` = por que não dá para receber menos do que está em aberto (vazio = dá);
 * a frase aparece quando a pessoa tenta.
 */
export function useRecebimento({ valor, taxas, soInteiro = '', hoje }: { valor: number; taxas: TaxaMaquininha[]; soInteiro?: string; hoje: string }) {
  const opcoes = useMemo(() => opcoesDeForma(taxas), [taxas]);
  const [partes, setPartes] = useState<Parte[]>(() => [nova('pix', valor)]);
  const [repassar, setRepassar] = useState(false);
  const [dia, setDia] = useState(hoje);

  const opcaoDe = (forma: string): OpcaoDeForma => opcoes.find((o) => o.value === forma) ?? opcoes[0];
  const recebimento: Recebimento = montarRecebimento(
    partes.map((p) => ({ opcao: opcaoDe(p.forma), parcelas: p.parcelas, valor: lerDinheiro(p.valor) })),
    repassar,
  );
  const falta = centavos(Math.max(0, valor - recebimento.quitado));
  const ilegivel = partes.map((p) => erroDoValor(p.valor, `o valor em ${opcaoDe(p.forma).label}`)).find(Boolean);
  const erro = ilegivel ? ilegivel : recebimento.quitado <= 0
    ? 'Informe quanto foi recebido.'
    : recebimento.quitado > valor + 0.005
      ? `Passa ${formatarDinheiro(recebimento.quitado - valor)} do que está em aberto.`
      : soInteiro && falta > 0
        ? `Falta ${formatarDinheiro(falta)} para fechar o valor. ${soInteiro}`
        : !dia
          ? 'Informe a data do pagamento.'
          : dia > hoje
            ? 'A data do pagamento não pode ser futura.'
            : null;

  return {
    opcoes, opcaoDe, partes, repassar, setRepassar, dia, setDia, recebimento, falta, erro,
    mudar(chave: string, parcial: Partial<Parte>) {
      setPartes((atual) => atual.map((p) => {
        if (p.chave !== chave) return p;
        const proxima = { ...p, ...parcial };
        const parcelas = opcaoDe(proxima.forma).parcelas;
        // A bandeira nova pode não ter a parcela que estava escolhida.
        if (!parcelas.some((x) => x.n === proxima.parcelas)) proxima.parcelas = parcelas[0]?.n ?? 1;
        return proxima;
      }));
    },
    acrescentar() { setPartes((atual) => (atual.length >= MAXIMO_DE_FORMAS ? atual : [...atual, nova('dinheiro', falta)])); },
    remover(chave: string) { setPartes((atual) => (atual.length > 1 ? atual.filter((p) => p.chave !== chave) : atual)); },
  };
}

const campo = 'h-10 min-w-0 rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';

export default function CamposRecebimento({ campos }: { campos: ReturnType<typeof useRecebimento> }) {
  const { opcoes, opcaoDe, partes, recebimento, falta } = campos;
  const temTaxa = recebimento.formas.some((f) => f.taxa_percentual > 0);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-neutral-500">Forma de pagamento <span className="text-red-500">*</span></span>
        <Switch checked={campos.repassar} onChange={campos.setRepassar} className="text-xs font-medium text-neutral-500 max-sm:min-h-[40px]">
          Repassar taxas
        </Switch>
      </div>
      {partes.map((parte) => {
        const opcao = opcaoDe(parte.forma);
        const credito = opcao.tipo === 'credito';
        return (
          <div key={parte.chave} className={`grid items-center gap-2 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] ${credito ? 'sm:grid-cols-[minmax(0,1fr)_8.5rem_7rem_auto]' : 'sm:grid-cols-[minmax(0,1fr)_7rem_auto]'}`}>
            <div className="col-span-3 min-w-0 sm:col-span-1">
              <CustomSelect value={parte.forma} onChange={(v) => campos.mudar(parte.chave, { forma: v })} options={opcoes.map((o) => ({ value: o.value, label: o.label }))} size="md" />
            </div>
            {credito && (
              <CustomSelect
                value={String(parte.parcelas)}
                onChange={(v) => campos.mudar(parte.chave, { parcelas: Number(v) || 1 })}
                options={opcao.parcelas.map(({ n, taxa }) => ({ value: String(n), label: `${n}x · ${taxa.taxa_percentual.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%` }))}
                size="md"
              />
            )}
            <input
              inputMode="decimal"
              value={parte.valor}
              onFocus={(e) => e.target.select()}
              onChange={(e) => campos.mudar(parte.chave, { valor: e.target.value })}
              className={`${campo} ${credito ? '' : 'col-span-2 sm:col-span-1'}`}
              placeholder="0,00"
              aria-label={`Valor em ${opcao.label}`}
            />
            <button
              type="button"
              onClick={() => campos.remover(parte.chave)}
              disabled={partes.length < 2}
              className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900 disabled:text-neutral-300 sm:h-9 sm:w-9"
              aria-label="Remover forma"
            >
              <X size={16} />
            </button>
          </div>
        );
      })}
      {partes.length < MAXIMO_DE_FORMAS && (
        <button type="button" onClick={campos.acrescentar} className="inline-flex h-10 items-center gap-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-900 sm:h-8">
          <Plus size={12} /> Adicionar forma
        </button>
      )}
      <div className="sm:max-w-[12rem]">
        <span className="mb-1.5 block text-xs font-medium text-neutral-500">Data do pagamento <span className="text-red-500">*</span></span>
        <CampoData value={campos.dia} onChange={campos.setDia} />
      </div>
      <div className="space-y-0.5 text-xs text-neutral-600">
        {temTaxa && <p className="font-medium">Entra no caixa: {formatarDinheiro(recebimento.liquido)}{campos.repassar ? ` · o paciente paga ${formatarDinheiro(recebimento.bruto)}` : ' (já sem a taxa)'}</p>}
        {campos.erro ? <p className="font-medium text-amber-700">{campos.erro}</p> : falta > 0 && <p className="font-medium text-amber-700">Faltam {formatarDinheiro(falta)}, que continuam em aberto.</p>}
      </div>
    </div>
  );
}
