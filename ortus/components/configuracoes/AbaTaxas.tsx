'use client';

/**
 * Configurações > Taxas: a taxa e o prazo de cada forma de pagamento, em três
 * grupos. O débito tem uma linha por bandeira, como no recebimento. No crédito,
 * Elo, Amex e Hipercard dividem a linha enquanto a taxa das três é a mesma, e o
 * que se muda nela vai para todas. Quem grava, e desfaz se o banco recusar, é a
 * página.
 */
import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import CampoNumero from '@/components/configuracoes/CampoNumero';
import { TAXAS_MAQUININHA_PADRAO, type TaxaMaquininha } from '@/lib/configDefaults';

export default function AbaTaxas({ taxas, onGravar, somenteLeitura }: {
    taxas: TaxaMaquininha[];
    onGravar: (lista: TaxaMaquininha[]) => void;
    somenteLeitura: boolean;
}) {
    const [aba, setAba] = useState<'pix' | 'visa' | 'elo'>('pix');
    const achar = (pred: (t: TaxaMaquininha) => boolean) => taxas.find(pred) || TAXAS_MAQUININHA_PADRAO.find(pred);
    const pix = achar((t) => t.tipo === 'pix');
    const debVisa = achar((t) => t.tipo === 'debito' && t.bandeira === 'Visa/Master');
    const debitosOutrosSalvos = taxas.filter((t) => t.tipo === 'debito' && t.bandeira !== 'Visa/Master');
    const debitosOutros = debitosOutrosSalvos.length > 0 ? debitosOutrosSalvos : TAXAS_MAQUININHA_PADRAO.filter((t) => t.tipo === 'debito' && t.bandeira !== 'Visa/Master');
    const parcelasDe = (bandeira: string) => {
        const salvas = taxas.filter((t) => t.bandeira === bandeira && t.parcela != null && t.tipo !== 'debito' && t.tipo !== 'pix');
        const base = TAXAS_MAQUININHA_PADRAO.filter((t) => t.bandeira === bandeira && t.parcela != null);
        return base.map((p) => salvas.find((s) => s.parcela === p.parcela) || p).sort((a, b) => (a.parcela || 0) - (b.parcela || 0));
    };
    const creditoVisa = parcelasDe('Visa/Master');
    const creditoElo = parcelasDe('Elo');
    const aplicarGrupo = (itens: TaxaMaquininha[], campo: keyof TaxaMaquininha, valor: string | number | boolean) => {
        const lista = [...taxas];
        itens.forEach((item) => {
            const idx = lista.findIndex((t) => t.id === item.id);
            if (idx >= 0) lista[idx] = { ...lista[idx], [campo]: valor };
            else lista.push({ ...item, [campo]: valor });
        });
        onGravar(lista);
    };
    const linha = (nome: string, amostra: TaxaMaquininha, grupo: TaxaMaquininha[]) => (
        <div key={nome} className={`grid grid-cols-[minmax(0,1fr)_4.5rem_3.25rem_2.5rem] items-center gap-2 px-1 py-1 sm:grid-cols-[minmax(0,1fr)_4rem_3.25rem_2rem] ${amostra.ativo ? '' : 'opacity-45'}`}>
            <p className="break-words text-sm font-medium leading-tight text-neutral-900">{nome}</p>
            <CampoNumero rotulo={`Taxa de ${nome}, em %`} valor={Number(amostra.taxa_percentual) || 0} maximo={100} onGravar={(v) => aplicarGrupo(grupo, 'taxa_percentual', v)} disabled={somenteLeitura} className="h-10 w-full rounded-md border border-neutral-200 bg-white px-2 text-sm font-medium text-neutral-900 outline-none focus:border-neutral-900 disabled:cursor-not-allowed disabled:text-neutral-500 sm:h-8 sm:text-xs"/>
            <CampoNumero rotulo={`Prazo de ${nome}, em dias`} valor={Number(amostra.prazo_recebimento_dias) || 0} maximo={365} inteiro onGravar={(v) => aplicarGrupo(grupo, 'prazo_recebimento_dias', v)} disabled={somenteLeitura} className="h-10 w-full rounded-md border border-neutral-200 bg-white px-2 text-sm font-medium text-neutral-900 outline-none focus:border-neutral-900 disabled:cursor-not-allowed disabled:text-neutral-500 sm:h-8 sm:text-xs"/>
            <button type="button" onClick={() => aplicarGrupo(grupo, 'ativo', !amostra.ativo)} disabled={somenteLeitura} className={`inline-flex h-10 w-10 items-center justify-center rounded-md disabled:cursor-not-allowed sm:h-8 sm:w-8 ${amostra.ativo ? 'bg-neutral-900 text-white' : 'border border-neutral-200 text-neutral-400'}`} aria-label={amostra.ativo ? `Desativar ${nome}` : `Ativar ${nome}`}><Check size={14}/></button>
        </div>
    );
    // Abaixo de lg os três grupos viram abas e só o escolhido aparece; lado a lado só no computador.
    const coluna = (id: 'pix' | 'visa' | 'elo', titulo: string, linhas: ReactNode) => (
        <section className={`${aba === id ? 'flex' : 'hidden lg:flex'} flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white lg:h-full lg:min-h-0`}>
            <div className="hidden border-b border-black/5 px-3 py-2.5 lg:block">
                <h3 className="text-sm font-semibold text-neutral-900">{titulo}</h3>
            </div>
            <div className="flex flex-col p-2 lg:min-h-0 lg:flex-1">
                <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_4.5rem_3.25rem_2.5rem] gap-2 px-1 pb-1 sm:grid-cols-[minmax(0,1fr)_4rem_3.25rem_2rem]">
                    <span className="text-[11px] font-medium text-neutral-500">Pagamento</span>
                    <span className="text-[11px] font-medium text-neutral-500">Taxa %</span>
                    <span className="text-[11px] font-medium text-neutral-500">Dias</span>
                    <span />
                </div>
                <div className="flex flex-col gap-1 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">{linhas}</div>
            </div>
        </section>
    );
    const nomeParcela = (t: TaxaMaquininha) => t.parcela === 1 ? 'À vista' : `${t.parcela}x`;
    const grupoParcela = (parcela: number, bandeiras: string[]) => {
        const salvas = taxas.filter((t) => t.parcela === parcela && bandeiras.includes(t.bandeira));
        if (salvas.length) return salvas;
        return TAXAS_MAQUININHA_PADRAO.filter((t) => t.parcela === parcela && bandeiras.includes(t.bandeira));
    };
    /** A linha mostra o que vai ser cobrado: bandeiras com taxa diferente não cabem na mesma. */
    const linhasDaParcela = (t: TaxaMaquininha, bandeiras: string[]) => {
        const grupo = grupoParcela(t.parcela || 1, bandeiras);
        const iguais = grupo.every((g) => g.taxa_percentual === t.taxa_percentual && g.prazo_recebimento_dias === t.prazo_recebimento_dias && g.ativo === t.ativo);
        return iguais ? linha(nomeParcela(t), t, grupo) : grupo.map((g) => linha(`${nomeParcela(g)} · ${g.bandeira}`, g, [g]));
    };
    return (
    <div className="grid grid-cols-1 gap-2 p-3 lg:h-full lg:min-h-0 lg:grid-cols-3 lg:grid-rows-[auto_minmax(0,1fr)] lg:overflow-hidden">
        <p className="text-xs text-neutral-500 lg:col-span-3">Dias: só anotação. O caixa conta no dia do pagamento.</p>
        <div role="tablist" aria-label="Formas de pagamento" className="grid grid-cols-3 gap-1 rounded-xl border border-neutral-200 bg-white p-1 lg:hidden">
            {([['pix', 'PIX e débito'], ['visa', 'Crédito Visa/Master'], ['elo', 'Crédito Elo/Outros']] as const).map(([id, rotulo]) => (
                <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={aba === id}
                    onClick={() => setAba(id)}
                    className={`flex min-h-[44px] items-center justify-center rounded-lg px-1 py-1 text-center text-[13px] font-medium leading-tight ${aba === id ? 'bg-neutral-900 text-white' : 'text-neutral-600 active:bg-neutral-100'}`}
                >
                    {rotulo}
                </button>
            ))}
        </div>
        {pix && debVisa && coluna('pix', 'PIX e débito', <>
            {linha('PIX', pix, [pix])}
            {linha('Débito Visa/Master', debVisa, [debVisa])}
            {debitosOutros.map((t) => linha(`Débito ${t.bandeira}`, t, [t]))}
        </>)}
        {coluna('visa', 'Crédito Visa/Master', creditoVisa.map((t) => linhasDaParcela(t, ['Visa/Master'])))}
        {coluna('elo', 'Crédito Elo/Outros', creditoElo.map((t) => linhasDaParcela(t, ['Elo', 'Amex', 'Hipercard'])))}
    </div>
    );
}
