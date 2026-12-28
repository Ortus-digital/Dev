'use client';

/**
 * Avisos do Google Agenda na agenda da Ortus:
 * - AvisoGoogleAgenda: faixa "N consultas não foram enviadas ao Google
 *   Agenda" com "Tentar de novo" (a consulta continua salva no Ortus). Só
 *   conta as de hoje em diante;
 * - StatusGoogleConsulta: o estado de uma consulta no Google, no popup.
 * Quando a pessoa tirou a permissão no Google, tentar de novo não resolve: o
 * aviso diz que é ela quem conecta outra vez.
 * Vem da API; sem internet, não aparece.
 */
import { useCallback, useEffect, useState } from 'react';
import { CalendarCheck2, CalendarX2, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { ACESSO_GOOGLE_RETIRADO } from '@/lib/googleTextos';

type Linha = { agendamento_id: number; estado: string; ultimo_erro: string | null };

/** Põe as consultas de volta na fila e pede o envio já. Devolve false quando nem para a fila elas voltaram. */
async function tentarEnviarDeNovo(agendamentos: number[]): Promise<boolean> {
  const { error } = await api.post('/google/tentar-de-novo', { agendamentos });
  if (error) return false;
  // Se este pedido falhar, elas já estão na fila: a rotina do servidor envia em até 2 minutos.
  await api.post('/google/empurrar');
  return true;
}

const semAcesso = (l: Linha) => l.ultimo_erro === ACESSO_GOOGLE_RETIRADO;

/** clinicaIds: as clínicas do escopo da agenda, separadas por vírgula. */
export function AvisoGoogleAgenda({ clinicaIds }: { clinicaIds: string }) {
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [tentando, setTentando] = useState(false);
  const [tentou, setTentou] = useState<'na_fila' | 'falhou' | null>(null);

  const carregar = useCallback(async () => {
    const ids = clinicaIds.split(',').map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (ids.length === 0 || navigator.onLine === false) { setLinhas([]); return; }
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    const { data, error } = await api.post<Linha[]>('/google/falhas', { clinicas: ids, desde: hoje.toISOString() });
    if (!error) setLinhas(data);
  }, [clinicaIds]);

  useEffect(() => {
    void carregar();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void carregar(); }, 60_000);
    const aoEnviar = () => void carregar();
    window.addEventListener('ortus:google-atualizado', aoEnviar);
    return () => { window.clearInterval(timer); window.removeEventListener('ortus:google-atualizado', aoEnviar); };
  }, [carregar]);

  const falhas = linhas.filter((l) => !semAcesso(l));
  const paradas = linhas.length - falhas.length;

  async function tentarDeNovo() {
    setTentando(true);
    const foi = await tentarEnviarDeNovo(falhas.slice(0, 20).map((f) => f.agendamento_id));
    await carregar();
    setTentando(false);
    setTentou(foi ? 'na_fila' : 'falhou');
  }

  if (linhas.length === 0) return null;
  const quantas = falhas.length || paradas;
  const texto = falhas.length
    ? `${quantas === 1 ? '1 consulta não foi enviada ao Google Agenda. No Ortus ela está salva.' : `${quantas} consultas não foram enviadas ao Google Agenda. No Ortus elas estão salvas.`}${tentando || !tentou ? '' : tentou === 'na_fila' ? ' O Ortus tenta de novo sozinho.' : ' Não deu para tentar agora: confira a internet.'}`
    : `${quantas === 1 ? '1 consulta não está' : `${quantas} consultas não estão`} no Google Agenda, porque o acesso foi retirado no Google. Quem atende conecta de novo em Meu perfil.`;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <span className="flex items-center gap-1.5">
        <CalendarX2 size={15} className="shrink-0" />
        {texto}
      </span>
      {falhas.length > 0 && (
        <button type="button" onClick={tentarDeNovo} disabled={tentando} className="inline-flex h-10 items-center gap-1.5 rounded-md border border-amber-300 bg-white px-3 text-sm font-medium hover:bg-amber-100 disabled:opacity-50 sm:h-8">
          {tentando && <Loader2 size={14} className="animate-spin" />} Tentar de novo
        </button>
      )}
    </div>
  );
}

export function StatusGoogleConsulta({ agendamentoId }: { agendamentoId: number | null }) {
  const [linha, setLinha] = useState<Linha | null>(null);
  const [tentando, setTentando] = useState(false);

  const carregar = useCallback(async () => {
    if (!agendamentoId || navigator.onLine === false) { setLinha(null); return; }
    const { data, error } = await api.get<Linha | null>(`/google/consultas/${agendamentoId}`);
    if (!error) setLinha(data);
  }, [agendamentoId]);

  useEffect(() => { void carregar(); }, [carregar]);

  if (!linha) return null;
  if (linha.estado === 'enviado') {
    return <p className="flex items-center gap-1.5 text-xs text-neutral-500"><CalendarCheck2 size={13} className="text-emerald-600" /> No Google Agenda do profissional.</p>;
  }
  if (linha.estado !== 'falha') return null;
  if (semAcesso(linha)) {
    return <p className="text-xs text-amber-800">Não está no Google Agenda: o acesso foi retirado no Google. O profissional conecta de novo em Meu perfil.</p>;
  }
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-amber-800" title={linha.ultimo_erro || undefined}>
      <CalendarX2 size={13} /> Não foi enviada ao Google Agenda. No Ortus ela está salva.
      <button
        type="button"
        disabled={tentando}
        onClick={async () => {
          setTentando(true);
          if (agendamentoId) await tentarEnviarDeNovo([agendamentoId]);
          setTentando(false);
          void carregar();
        }}
        className="font-semibold underline underline-offset-2 disabled:opacity-50"
      >
        {tentando ? 'Tentando…' : 'Tentar de novo'}
      </button>
    </p>
  );
}
