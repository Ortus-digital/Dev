'use client';

import { useState } from 'react';
import CustomSelect from '@/components/ui/CustomSelect';
import { useBuscaPaciente, type PacienteBusca } from '@/lib/buscaPaciente';

export type { PacienteBusca };

type Props = {
  /** Id do paciente escolhido; '' sem paciente. */
  value: string;
  /** Nome do escolhido, que a tela já conhece. */
  nome?: string;
  onChange: (paciente: PacienteBusca | null) => void;
  /** Clínicas onde procurar. */
  clinicaIds: Array<string | number>;
  /** Em "Todas as clínicas": o nome da unidade aparece no resultado, para desfazer homônimos. */
  nomeDaClinica?: (clinicaId: number | null) => string | undefined;
  /** Rótulo da opção que deixa sem paciente (ex.: "Nenhum paciente"). Sem ele, a opção não aparece. */
  nenhum?: string;
  /** Mostra "Cadastrar …" quando ninguém bate com o que foi digitado. */
  onCadastrar?: (nome: string) => void;
  placeholder?: string;
  disabled?: boolean;
};

const PRIMEIROS = 20;

/** Campo de paciente: procura no banco enquanto a pessoa digita. */
export default function BuscaPaciente({
  value, nome, onChange, clinicaIds, nomeDaClinica, nenhum, onCadastrar, placeholder = 'Buscar paciente', disabled,
}: Props) {
  const [aberto, setAberto] = useState(false);
  const [termo, setTermo] = useState('');
  const { lista, buscando, falhou } = useBuscaPaciente(termo, clinicaIds, { ativo: aberto && !disabled, limite: PRIMEIROS, semTermo: true });
  const digitado = termo.trim();
  // Sem clínica não houve busca: dizer "não encontrei" levaria a cadastrar de novo quem já existe.
  const semClinica = clinicaIds.length === 0;

  const opcoes = lista.map((p) => ({
    value: p.id,
    label: p.nome,
    detalhe: [p.telefone || 'Sem telefone', nomeDaClinica?.(p.clinica_id)].filter(Boolean).join(' · '),
  }));

  return (
    <CustomSelect
      searchable
      size="md"
      value={value}
      rotuloValor={nome || 'Paciente'}
      disabled={disabled}
      placeholder={placeholder}
      dicaBusca="Nome, telefone ou CPF"
      onAberto={setAberto}
      onBuscar={setTermo}
      options={nenhum && !digitado ? [{ value: '', label: nenhum }, ...opcoes] : opcoes}
      onChange={(id) => onChange(id ? lista.find((p) => p.id === id) ?? null : null)}
      textoVazio={semClinica
        ? 'Escolha a clínica primeiro.'
        : falhou
          ? 'Não foi possível buscar. Confira a internet e tente de novo.'
          : buscando ? 'Buscando…' : 'Nenhum paciente encontrado.'}
      acao={(texto) => (onCadastrar && texto && !semClinica && !buscando && !falhou && lista.length === 0
        ? { rotulo: `Cadastrar “${texto}”`, aoEscolher: () => onCadastrar(texto) }
        : null)}
    />
  );
}
