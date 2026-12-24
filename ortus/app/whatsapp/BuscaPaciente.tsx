'use client';

import { useEffect, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { buscarPacientes } from '@/lib/buscaPaciente';
import { formatarTelefone } from '@/lib/whatsappTelefone';
import type { PacienteBusca } from './api';

type Props = {
  clinicaId: string;
  onEscolher: (paciente: PacienteBusca) => void;
  ignorar?: string[];
  autoFocus?: boolean;
};

const NADA: PacienteBusca[] = [];

/** Pacientes com telefone, por nome, telefone ou CPF. A busca é a mesma das outras telas (lib/buscaPaciente.ts). */
export default function BuscaPaciente({ clinicaId, onEscolher, ignorar = [], autoFocus }: Props) {
  const [termo, setTermo] = useState('');
  const [resposta, setResposta] = useState<{ termo: string; lista: PacienteBusca[]; falhou: boolean }>({ termo: '', lista: NADA, falhou: false });
  const busca = termo.trim();

  useEffect(() => {
    if (busca.length < 2) return;
    let vale = true;
    const timer = window.setTimeout(() => {
      buscarPacientes({ termo: busca, clinicaIds: [clinicaId], limite: 12, comTelefone: true })
        .then((lista) => ({ lista: lista as PacienteBusca[], falhou: false }), () => ({ lista: NADA, falhou: true }))
        .then((r) => { if (vale) setResposta({ termo: busca, ...r }); });
    }, 250);
    return () => {
      vale = false;
      window.clearTimeout(timer);
    };
  }, [busca, clinicaId]);

  const buscando = busca.length >= 2 && resposta.termo !== busca;
  const visiveis = resposta.lista.filter((p) => !ignorar.includes(p.id));

  return (
    <div className="relative">
      <div className="flex h-10 items-center gap-2 rounded-md border border-neutral-200 bg-white px-3">
        <Search size={15} className="shrink-0 text-neutral-400" />
        <input
          value={termo}
          onChange={(e) => setTermo(e.target.value)}
          autoFocus={autoFocus}
          // Procurar não é preencher: fechar o popup com um termo aqui não perde nada.
          data-sem-rascunho
          aria-label="Buscar paciente"
          placeholder="Buscar por nome, telefone ou CPF"
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
        />
        {buscando && <Loader2 size={14} className="shrink-0 animate-spin text-neutral-400" />}
      </div>
      {busca.length >= 2 && !buscando && (
        <div className="mt-1 max-h-60 overflow-y-auto rounded-md border border-neutral-200 bg-white">
          {resposta.falhou ? (
            <p role="alert" className="px-3 py-2.5 text-sm text-rose-600">Não foi possível buscar. Confira a internet e tente de novo.</p>
          ) : visiveis.length === 0 && (
            <p className="px-3 py-2.5 text-sm text-neutral-400">Nenhum paciente com telefone encontrado.</p>
          )}
          {visiveis.map((paciente) => (
            <button
              key={paciente.id}
              type="button"
              onClick={() => {
                onEscolher(paciente);
                setTermo('');
              }}
              className="flex min-h-10 w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-neutral-50 active:bg-neutral-100"
            >
              {/* No celular o nome quebra em vez de cortar. */}
              <span className="min-w-0 break-words text-sm text-neutral-900 sm:truncate">{paciente.nome}</span>
              <span className="shrink-0 text-xs text-neutral-400">{formatarTelefone(paciente.telefone)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
