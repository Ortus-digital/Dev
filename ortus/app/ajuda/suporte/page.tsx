'use client';

/**
 * Conversa da clínica com o suporte da Ortus. Só a própria clínica e a
 * equipe da Ortus veem. Quando ninguém da Ortus está olhando, o servidor
 * avisa o suporte por e-mail (sem o texto da mensagem).
 */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Headset } from 'lucide-react';
import { useClinica, getClinicLabel } from '@/app/context/ClinicaContext';
import Conversa, { type ItemConversa } from '@/components/chat/Conversa';
import { useMensagens } from '@/components/chat/useMensagens';
import { usuarioDaSessao } from '@/lib/local/consulta';
import { readProfileSession } from '@/lib/profileSession';
import {
  abrirSuporte,
  enviarMensagemSuporte,
  listarMensagensSuporte,
  marcarSuporteLido,
  semInternet,
  type MensagemSuporte,
} from '@/lib/conversas';

export default function SuportePage() {
  const { activeClinicId, activeClinic, loading: clinicLoading } = useClinica();
  const clinicaId = activeClinicId && activeClinicId !== 'all' ? Number(activeClinicId) : null;
  const [eu, setEu] = useState<string | null>(null);
  // O que foi escrito e não enviado fica com a clínica dele enquanto a tela está aberta.
  const [rascunhos] = useState(() => new Map<number, string>());
  const conversa = useRef<{ clinicaId: number; id: string } | null>(null);

  useEffect(() => { void usuarioDaSessao().then((u) => setEu(u?.id ?? null)).catch(() => undefined); }, []);

  /** A conversa da clínica: nasce no primeiro acesso. */
  async function idDaConversa(): Promise<string> {
    if (!clinicaId) throw new Error('Escolha uma clínica no menu.');
    if (conversa.current?.clinicaId !== clinicaId) conversa.current = { clinicaId, id: await abrirSuporte(clinicaId) };
    return conversa.current.id;
  }

  const { mensagens, carregando, erro, enviar, anteriores } = useMensagens<MensagemSuporte>({
    chave: !clinicLoading && clinicaId ? String(clinicaId) : null,
    ler: async (desde, antes) => listarMensagensSuporte(await idDaConversa(), desde, antes),
    aoLer: () => { if (conversa.current?.clinicaId === clinicaId) void marcarSuporteLido(conversa.current!.id); },
  });
  // O dono da plataforma vê todas as clínicas no menu, mas a conversa de cada uma é de quem trabalha nela.
  const donoDeFora = erro !== null && mensagens.length === 0 && !semInternet() && readProfileSession()?.is_super_admin === true;

  const itens: ItemConversa[] = mensagens.map((m) => ({
    id: m.id,
    texto: m.texto,
    created_at: m.created_at,
    minha: m.lado === 'clinica' && (m.autor_user_id === eu || m.enviando === true),
    autor: m.lado === 'ortus' ? `Suporte Ortus${m.autor_nome ? ` · ${m.autor_nome.split(/\s+/)[0]}` : ''}` : m.autor_nome || 'Equipe da clínica',
    enviando: m.enviando,
  }));

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5">
      <div className="mb-3 shrink-0">
        <Link href="/ajuda" className="mb-1 inline-flex h-10 items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900 md:h-auto">
          <ArrowLeft size={14} /> Ajuda
        </Link>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">
          <Headset className="size-6 text-neutral-500" /> Suporte Ortus
        </h1>
        <p className="mt-1 text-sm text-neutral-500 sm:text-base">
          {activeClinic && clinicaId ? `${getClinicLabel(activeClinic)} · ` : ''}Só a sua clínica e a equipe da Ortus veem esta conversa.
        </p>
      </div>

      {!clinicLoading && !clinicaId ? (
        <p className="rounded-xl border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-600">Escolha uma clínica no menu: a conversa com o suporte é de cada clínica.</p>
      ) : donoDeFora ? (
        <div className="rounded-xl border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-600">
          <p>As conversas das clínicas ficam no painel.</p>
          <Link href="/super-admin?aba=suporte" className="mt-3 inline-flex h-10 items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800">Abrir no painel</Link>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
          <Conversa
            key={clinicaId ?? 'nenhuma'}
            mensagens={itens}
            carregando={carregando || clinicLoading}
            bloqueado={erro}
            vazio="Conte o que está acontecendo. A equipe da Ortus responde por aqui; se ninguém estiver online, o suporte é avisado."
            placeholder="Escreva para o suporte"
            textoInicial={clinicaId ? rascunhos.get(clinicaId) : ''}
            onTexto={(texto) => { if (clinicaId) rascunhos.set(clinicaId, texto); }}
            onAnteriores={anteriores}
            onEnviar={(texto) => enviar(
              { conversa_id: '', lado: 'clinica', autor_nome: null, autor_user_id: eu, texto },
              async () => enviarMensagemSuporte(await idDaConversa(), texto, true),
            )}
          />
        </div>
      )}
    </div>
  );
}
