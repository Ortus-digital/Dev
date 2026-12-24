'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import PatientContactButtons from '@/components/PatientContactButtons';
import type { CanalDoLembrete } from '@/components/agenda/lembretesTocados';
import { ctxLembreteAgendamento, type LembreteAgendamento } from '@/lib/lembretesAgenda';

type Props = {
  lembrete: LembreteAgendamento;
  /** A pessoa já abriu a conversa e ainda não disse se mandou. */
  pergunta: boolean;
  onTocar: (canal: CanalDoLembrete) => void;
  /** Termina quando a marca foi gravada, ou quando não deu. */
  onMandou: () => Promise<void>;
  onAindaNao: () => void;
};

const botao = 'inline-flex h-10 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors disabled:opacity-50 md:h-7';

/** Uma consulta de amanhã nos Lembretes 24h: os botões para falar com o paciente e, depois do toque, a pergunta. */
export default function LinhaDeLembrete({ lembrete, pergunta, onTocar, onMandou, onAindaNao }: Props) {
  const [gravando, setGravando] = useState(false);
  const linha = useRef<HTMLDivElement>(null);
  // A lista é curta e rola: na volta da conversa, a linha que pergunta aparece sem a pessoa procurar.
  useEffect(() => { if (pergunta) linha.current?.scrollIntoView({ block: 'nearest' }); }, [pergunta]);

  async function mandou() {
    setGravando(true);
    try { await onMandou(); } finally { setGravando(false); }
  }

  return (
    <div ref={linha} className="flex flex-col gap-2 rounded-xl border border-amber-100 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 text-sm">
        <span className="font-semibold text-neutral-900">{lembrete.paciente_nome || 'Paciente de outra unidade'}</span>
        <span className="ml-2 text-neutral-500">
          {new Date(lembrete.data_hora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · {lembrete.procedimento}
        </span>
      </div>
      {pergunta ? (
        <div role="group" aria-label={`Lembrete de ${lembrete.paciente_nome}`} className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-sm font-medium text-neutral-900 max-sm:w-full">Mandou o lembrete?</span>
          <button type="button" onClick={mandou} disabled={gravando} className={`${botao} bg-neutral-900 text-white hover:bg-neutral-800`}>
            {gravando && <Loader2 size={12} className="animate-spin" />} Sim, mandei
          </button>
          <button type="button" onClick={onAindaNao} disabled={gravando} className={`${botao} bg-white text-neutral-800 ring-1 ring-inset ring-black/10 hover:bg-neutral-50`}>
            Ainda não
          </button>
        </div>
      ) : (
        <PatientContactButtons
          variant="row"
          className="max-md:[&_button]:h-10"
          telefone={lembrete.paciente_telefone}
          email={lembrete.paciente_email}
          clinicaId={lembrete.clinica_id}
          evento="lembrete"
          contexto={ctxLembreteAgendamento(lembrete)}
          onAbrir={onTocar}
        />
      )}
    </div>
  );
}
