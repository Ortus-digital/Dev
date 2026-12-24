'use client';

/**
 * A Agenda mostra a hora deste aparelho, e o lembrete automático diz ao paciente a hora do fuso gravado na clínica.
 * Quando as duas não batem, ele é avisado da hora errada sem nada na tela mostrar. Quem administra fica sabendo.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { horaForaDoFuso } from '@/components/agenda/relogioDaClinica';
import { dados as tabelas } from '@/lib/local/consulta';
import { useModulos } from '@/lib/useModulos';

type Clinica = { id: number | string; nome: string; fuso_horario: string | null };

const FECHADO = 'ortus:aviso-de-fuso-fechado';

/** clinicaIds: as clínicas do escopo da agenda, separadas por vírgula. */
export default function AvisoDeFuso({ clinicaIds, agora }: { clinicaIds: string; agora: Date }) {
  const { pronto, administra } = useModulos();
  const minhas = pronto ? clinicaIds.split(',').filter((id) => id && administra(id)).join(',') : '';
  const [clinicas, setClinicas] = useState<Clinica[]>([]);
  // Quem administra de outra cidade fecha o aviso; ele volta no próximo login, ou se mudar o que ele diz.
  const [fechado, setFechado] = useState(() => {
    try { return sessionStorage.getItem(FECHADO); } catch { return null; }
  });

  useEffect(() => {
    if (!minhas) return;
    let vivo = true;
    void tabelas.from('clinicas').select('id, nome, fuso_horario').in('id', minhas.split(',').map(Number)).order('id')
      .then(({ data }: { data: Clinica[] | null }) => { if (vivo && data) setClinicas(data); });
    return () => { vivo = false; };
  }, [minhas]);

  const visiveis = new Set(minhas.split(','));
  const fora = clinicas.filter((c) => visiveis.has(String(c.id))).flatMap((c) => {
    const hora = horaForaDoFuso(c.fuso_horario, agora);
    return hora ? [{ ...c, ...hora }] : [];
  });
  const qual = fora.map((c) => `${c.id}:${c.fuso_horario ?? ''}`).join('|');
  if (fora.length === 0 || fechado === qual) return null;

  function fechar() {
    setFechado(qual);
    try { sessionStorage.setItem(FECHADO, qual); } catch { /* navegador sem armazenamento: volta quando a tela abrir de novo */ }
  }

  return (
    <div role="status" className="flex items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p className="min-w-0">
        {`Este aparelho marca ${fora[0].aqui}, e o fuso gravado para ${new Intl.ListFormat('pt-BR').format(fora.map((c) => c.nome))} marca ${fora.length === 1 ? fora[0].naClinica : 'outra hora'}.`}
        {' '}O lembrete automático diz ao paciente a hora da clínica.{' '}
        <Link href="/configuracoes?aba=clinicas" className="alvo-toque font-medium underline underline-offset-2">Acertar o fuso</Link>
      </p>
      <button type="button" onClick={fechar} aria-label="Fechar aviso do fuso" className="alvo-toque shrink-0 rounded-md p-1 text-amber-700 hover:bg-amber-100"><X size={14} /></button>
    </div>
  );
}
