'use client';

/**
 * A pessoa abriu a conversa na tela do WhatsApp e voltou: o popup de registrar o contato aparece sozinho. Sem ele o
 * paciente continuaria na lista como se ninguém tivesse falado com ele.
 */
import { useEffect, useState } from 'react';
import ModalContato from '@/components/orcamentos/ModalContato';
import { contatoARegistrar, esquecerContato, type ContatoARegistrar } from '@/components/orcamentos/contatosARegistrar';

type Props = {
  /** Na ficha, só o que for deste paciente. */
  pacienteId?: string;
  feitoPor: number | null;
  onSalvo: () => void;
};

export default function ContatoAoVoltar({ pacienteId, feitoPor, onSalvo }: Props) {
  const [contato, setContato] = useState<ContatoARegistrar | null>(null);
  useEffect(() => { setContato(contatoARegistrar(pacienteId)); }, [pacienteId]);
  if (!contato) return null;
  return (
    <ModalContato
      key={contato.em}
      open
      aviso="Você abriu a conversa no WhatsApp. Se falou com o paciente, conte o que foi combinado. Se não falou, toque em Cancelar."
      onClose={() => {
        esquecerContato(contato);
        setContato(contatoARegistrar(pacienteId));
      }}
      clinicaId={contato.clinicaId}
      pacienteId={contato.pacienteId}
      pacienteNome={contato.pacienteNome}
      orcamentoId={contato.orcamentoId}
      motivo={contato.motivo}
      canalInicial="whatsapp"
      feitoPor={feitoPor}
      onSalvo={onSalvo}
    />
  );
}
