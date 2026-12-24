'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Lock } from 'lucide-react';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { confirmarSaida, encerrarSessao } from '@/lib/sessao';

type Props = {
  /** Lê o acesso de novo. false = não deu para ler. Se a conta voltou, esta tela sai sozinha. */
  onTentar: () => Promise<boolean>;
};

/** Conta desligada: o banco não entrega nada a ela. Sem esta tela a pessoa veria listas vazias e acharia que os dados sumiram. */
export default function AcessoDesativado({ onTentar }: Props) {
  const router = useRouter();
  const { showConfirm } = useCustomAlert();
  const [ocupado, setOcupado] = useState<'conferindo' | 'saindo' | null>(null);
  const [resposta, setResposta] = useState<string | null>(null);

  async function tentar() {
    if (ocupado) return;
    setOcupado('conferindo');
    setResposta(null);
    const leu = await onTentar().catch(() => false);
    setResposta(leu ? 'O acesso continua desativado.' : 'Não deu para conferir agora. Veja a internet e tente de novo.');
    setOcupado(null);
  }

  async function sair() {
    if (ocupado) return;
    setOcupado('saindo');
    if (!(await confirmarSaida(showConfirm))) {
      setOcupado(null);
      return;
    }
    await encerrarSessao();
    router.push('/login');
  }

  return (
    <div className="flex h-dvh items-center justify-center overflow-y-auto bg-[#f3f4f1] px-4 py-6 font-poppins text-neutral-900">
      <main className="w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-5 md:p-6">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-50 text-amber-700">
          <Lock size={22} aria-hidden />
        </span>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-neutral-900">Seu acesso está desativado</h1>
        <p className="mt-2 text-sm leading-relaxed text-neutral-600">
          Fale com quem administra a clínica: essa pessoa reativa você em Equipe. Nada do que você registrou foi apagado.
        </p>
        {resposta && <p role="status" className="mt-3 text-sm text-amber-800">{resposta}</p>}
        <div className="mt-5 grid gap-2">
          <button
            type="button"
            onClick={() => void tentar()}
            disabled={ocupado !== null}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60"
          >
            {ocupado === 'conferindo' && <Loader2 size={16} className="animate-spin" aria-hidden />}
            Tentar de novo
          </button>
          <button
            type="button"
            onClick={() => void sair()}
            disabled={ocupado !== null}
            className="inline-flex h-11 w-full items-center justify-center rounded-md border border-neutral-200 bg-white px-4 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-60"
          >
            Sair da conta
          </button>
        </div>
      </main>
    </div>
  );
}
