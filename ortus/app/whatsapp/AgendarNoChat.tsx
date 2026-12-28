'use client';

import { useEffect, useState } from 'react';
import { CalendarClock, Loader2 } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import CampoData from '@/components/ui/CampoData';
import CampoHora from '@/components/ui/CampoHora';
import { dados as tabelas } from '@/lib/local/consulta';
import { gravarLote, modoDados, sincronizarAgoraUI } from '@/lib/local/cliente';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { formatarTelefone, telefoneParaMandar } from '@/lib/whatsappTelefone';

type Props = {
  open: boolean;
  onClose: () => void;
  clinicaId: string;
  telefone: string | null;
  nome: string;
  pacienteId?: string | null;
  textoInicial: string;
  onAgendado: (quando: Date, texto: string) => void;
};

const TEXTO_MAXIMO = 4000;

function proximaHora() {
  const d = new Date(Date.now() + 60 * 60_000);
  const dois = (n: number) => String(n).padStart(2, '0');
  return {
    data: `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`,
    hora: `${dois(d.getHours())}:00`,
  };
}

/** Agenda uma mensagem para a pessoa com quem se está falando, sem sair da conversa. */
export default function AgendarNoChat({ open, onClose, clinicaId, telefone, nome, pacienteId, textoInicial, onAgendado }: Props) {
  const [data, setData] = useState(proximaHora().data);
  const [hora, setHora] = useState(proximaHora().hora);
  const [texto, setTexto] = useState(textoInicial);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState('');
  const numero = telefoneParaMandar(telefone);

  useEffect(() => {
    if (!open) return;
    const proxima = proximaHora();
    setData(proxima.data);
    setHora(proxima.hora);
    setTexto(textoInicial);
    setErro('');
    // Só quando abre: o que a pessoa digita depois não pode ser sobrescrito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function agendar(evento: React.FormEvent) {
    evento.preventDefault();
    const corpo = texto.trim();
    if (!numero) return setErro('Esta conversa não tem um telefone para agendar por mensagem.');
    if (!corpo) return setErro('Escreva a mensagem.');
    if (!data) return setErro('Escolha a data.');
    if (!hora) return setErro('Escolha a hora.');
    const quando = new Date(`${data}T${hora}:00`);
    if (Number.isNaN(quando.getTime()) || quando.getTime() < Date.now() - 60_000) return setErro('Escolha uma data e hora no futuro.');
    setSalvando(true);
    setErro('');
    const linha = {
      clinica_id: Number(clinicaId),
      paciente_id: pacienteId || null,
      nome: nome || null,
      telefone: numero,
      texto: corpo,
      enviar_em: quando.toISOString(),
      status: 'pendente',
    };
    try {
      if (await modoDados() === 'local') {
        await gravarLote([{ tabela: 'whatsapp_agendadas', op: 'insert' as const, dados: linha }]);
      } else {
        const { error } = await tabelas.from('whatsapp_agendadas').insert(linha);
        if (error) throw error;
      }
      onAgendado(quando, corpo);
      onClose();
      void sincronizarAgoraUI();
    } catch (err) {
      setErro(fraseDeErro(err, 'Não foi possível agendar. Tente de novo em instantes.'));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} maxWidth="md" panelClassName="rounded-2xl bg-white">
      <form onSubmit={agendar} className="min-h-0 space-y-3 overflow-y-auto p-5">
        <div className="pr-8">
          <h2 className="flex items-center gap-2 text-base font-semibold text-neutral-900"><CalendarClock size={17} /> Agendar mensagem</h2>
          <p className="mt-0.5 text-xs text-neutral-500">
            Para {nome}{numero ? ` · ${formatarTelefone(numero)}` : ''}. Sai no horário escolhido pelo WhatsApp conectado.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <p className="mb-1.5 text-xs font-medium text-neutral-500">Data</p>
            <CampoData value={data} onChange={setData} />
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium text-neutral-500">Hora</p>
            <CampoHora value={hora} onChange={setHora} passo={5} permiteVazio />
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-medium text-neutral-500">Mensagem</p>
          <textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            rows={4}
            maxLength={TEXTO_MAXIMO}
            aria-label="Mensagem agendada"
            placeholder="Escreva a mensagem que vai sair no dia escolhido"
            className="w-full resize-y rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm leading-5 outline-none focus:border-neutral-400"
          />
        </div>
        {erro && <p role="alert" className="text-xs text-rose-600">{erro}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={salvando} className="h-10 rounded-md px-4 text-sm font-medium text-neutral-600 hover:bg-neutral-100">Cancelar</button>
          <button type="submit" disabled={salvando} className="inline-flex h-10 items-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50">
            {salvando && <Loader2 size={15} className="animate-spin" />} Agendar
          </button>
        </div>
      </form>
    </Modal>
  );
}
