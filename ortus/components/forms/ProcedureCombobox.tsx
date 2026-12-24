'use client';

import CustomSelect from '@/components/ui/CustomSelect';
import { semAcento } from '@/lib/textoBusca';

export type ProcedimentoOption = {
  id: string | number;
  nome: string;
  valor_sugerido?: number | string | null;
  especialidade_id?: string | null;
  /** O convênio do paciente não cobre: sai pelo preço do particular. */
  foraDoConvenio?: boolean;
};

type Props = {
  clinicaId: string | number | null | undefined;
  tratamentos: ProcedimentoOption[];
  /** O catálogo ainda está chegando. */
  carregando?: boolean;
  value: string;
  /** `tratamento` vem quando o nome é do catálogo; texto livre chega sozinho. */
  onChange: (nome: string, tratamento?: ProcedimentoOption | null) => void;
  disabled?: boolean;
};

const mesmoNome = (a: string, b: string) => semAcento(a).trim() === semAcento(b).trim();

export default function ProcedureCombobox({ clinicaId, tratamentos, carregando = false, value, onChange, disabled }: Props) {
  // Clínica sem catálogo (ou recém-criada): campo de texto, em vez de uma lista vazia que não deixava marcar.
  if (clinicaId && !carregando && tratamentos.length === 0) {
    return (
      <input
        type="text"
        value={value}
        onChange={(evento) => onChange(evento.target.value, null)}
        disabled={disabled}
        aria-label="Procedimento"
        placeholder="Digite o procedimento"
        className="box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
      />
    );
  }

  const selecionado = tratamentos.find((t) => t.nome === value);
  return (
    <CustomSelect
      searchable
      size="md"
      disabled={disabled || !clinicaId}
      value={selecionado ? String(selecionado.id) : value ? `livre:${value}` : ''}
      rotuloValor={value}
      onChange={(id) => {
        const tratamento = tratamentos.find((item) => String(item.id) === id);
        if (tratamento) onChange(tratamento.nome, tratamento);
      }}
      options={tratamentos.map((t) => ({ value: String(t.id), label: t.nome, detalhe: t.foraDoConvenio ? 'Fora do convênio' : undefined }))}
      placeholder={!clinicaId ? 'Selecione a clínica primeiro' : carregando ? 'Carregando…' : 'Buscar ou digitar o procedimento'}
      dicaBusca="Buscar ou digitar"
      textoVazio="Nenhum procedimento com esse nome."
      acao={(texto) => (texto && !tratamentos.some((t) => mesmoNome(t.nome, texto))
        ? { rotulo: `Usar “${texto}”`, aoEscolher: () => onChange(texto, null) }
        : null)}
      acaoAoSair
    />
  );
}
