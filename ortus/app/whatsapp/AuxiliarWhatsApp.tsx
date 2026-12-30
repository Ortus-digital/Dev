'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, MessageCircle, RefreshCw } from 'lucide-react';
import { chamarWhatsapp, mensagemDeErro } from './api';

const URL_AUXILIAR = 'https://github.com/Ortus-digital/Dev/releases/download/agente-v0.1.0/Ortus-WhatsApp-Setup.exe';
const LOCAL = 'http://127.0.0.1:3923';

type Props = {
  clinicaId: string;
  podeConectar: boolean;
  onAtualizar: () => void | Promise<void>;
};

type EstadoLocal = {
  ok?: boolean;
  pareado?: boolean;
  servidor?: string;
  clinicaId?: string;
  erro?: string | null;
};

/**
 * Quando o Ortus do site ainda não tem o auxiliar local conectado: baixa/abre o
 * auxiliar leve e o pareia sozinho pelo código de uso único assim que ele
 * aparecer em 127.0.0.1:3923. O usuário não digita nada.
 */
export default function AuxiliarWhatsApp({ clinicaId, podeConectar, onAtualizar }: Props) {
  const [codigo, setCodigo] = useState('');
  const [erro, setErro] = useState('');
  const [pedindoCodigo, setPedindoCodigo] = useState(false);
  const [detectado, setDetectado] = useState(false);
  const [pareando, setPareando] = useState(false);
  const [servidor] = useState(() => (typeof window !== 'undefined' ? window.location.origin : ''));
  const codigoRef = useRef('');
  const pareandoRef = useRef(false);
  const tentouChave = useRef('');
  codigoRef.current = codigo;

  const pedirCodigo = useCallback(async () => {
    if (!podeConectar || pedindoCodigo) return;
    setPedindoCodigo(true);
    setErro('');
    try {
      const r = await chamarWhatsapp<{ codigo?: string }>('/api/whatsapp', { clinicaId, acao: 'codigo_agente' });
      if (r.codigo) setCodigo(r.codigo);
    } catch (err) {
      setErro(mensagemDeErro(err, 'Não foi possível gerar o código do auxiliar.'));
    } finally {
      setPedindoCodigo(false);
    }
  }, [clinicaId, podeConectar, pedindoCodigo]);

  useEffect(() => {
    if (podeConectar && !codigo) void pedirCodigo();
  }, [podeConectar, codigo, pedirCodigo]);

  useEffect(() => {
    if (!podeConectar) return;
    let ativo = true;
    const origem = window.location.origin;

    async function ciclo() {
      if (!ativo || pareandoRef.current) return;
      try {
        const r = await fetch(`${LOCAL}/status`, { cache: 'no-store', signal: AbortSignal.timeout(1_500) });
        if (!r.ok) return;
        const status = await r.json() as EstadoLocal;
        if (!ativo) return;
        setDetectado(true);
        const atual = codigoRef.current;
        const jaPareadoAqui = status.pareado === true && status.servidor === origem && String(status.clinicaId || '') === String(clinicaId) && !status.erro;
        if (jaPareadoAqui) {
          if (pareandoRef.current) {
            pareandoRef.current = false;
            setPareando(false);
          }
          return;
        }
        if (!atual) return;
        const chave = `${status.servidor || ''}|${status.clinicaId || ''}|${status.pareado ? '1' : '0'}|${status.erro || ''}`;
        if (tentouChave.current === `${chave}|${atual}`) return;
        tentouChave.current = `${chave}|${atual}`;
        pareandoRef.current = true;
        setPareando(true);
        try {
          const resposta = await fetch(`${LOCAL}/parear`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ codigo: atual, servidor: origem, clinicaId }),
            signal: AbortSignal.timeout(10_000),
          });
          if (!resposta.ok) throw new Error('parear');
          tentouChave.current = '';
          onAtualizar();
        } catch {
          tentouChave.current = '';
          if (ativo) setErro('O auxiliar abriu, mas ainda não conectou. Tente de novo em instantes.');
        } finally {
          pareandoRef.current = false;
          if (ativo) setPareando(false);
        }
      } catch {
        // Ainda não há auxiliar nesta máquina (ou o navegador não deixa falar com 127.0.0.1).
      }
    }

    void ciclo();
    const id = window.setInterval(ciclo, 2_000);
    return () => {
      ativo = false;
      window.clearInterval(id);
    };
  }, [clinicaId, podeConectar, onAtualizar]);

  const linkAuxiliar = codigo
    ? `ortus-whatsapp://parear?codigo=${encodeURIComponent(codigo)}&servidor=${encodeURIComponent(servidor || '')}&clinica=${encodeURIComponent(clinicaId)}`
    : '';

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain rounded-[1.5rem] border border-black/[0.06] bg-white">
      <div className="m-auto flex w-full max-w-lg flex-col items-center gap-4 px-5 py-8 text-center sm:px-6 sm:py-10">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#c8f053] text-neutral-900">
          {detectado ? <MessageCircle size={25} /> : <Download size={25} />}
        </span>
        <div>
          <h2 className="text-base font-semibold text-neutral-900">
            {detectado ? 'Auxiliar encontrado. Conectando o WhatsApp…' : 'Instale o auxiliar do WhatsApp neste computador'}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-neutral-500">
            O WhatsApp do Ortus usa um programa leve instalado no computador da clínica. Ele conecta sozinho ao Ortus: depois de instalar, é só deixar aberto e escanear o QR Code aqui.
          </p>
        </div>

        {!podeConectar ? (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Só o administrador da clínica instala e conecta o auxiliar do WhatsApp. Peça a ele para abrir esta tela uma vez.
          </p>
        ) : (
          <>
            <div className="flex w-full flex-wrap items-center justify-center gap-2">
              <a href={URL_AUXILIAR} download className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800">
                <Download size={16} /> Baixar auxiliar
              </a>
              {linkAuxiliar && (
                <a href={linkAuxiliar} className="inline-flex h-11 items-center justify-center gap-2 rounded-md border border-neutral-200 bg-white px-4 text-sm font-medium text-neutral-800 hover:bg-neutral-50">
                  <RefreshCw size={15} /> Abrir auxiliar
                </a>
              )}
            </div>
            <div className="w-full rounded-xl bg-neutral-50 px-3 py-2.5 text-xs text-neutral-600">
              <p className="font-medium text-neutral-700">Código de pareamento</p>
              {codigo ? (
                <p className="mt-0.5 text-lg font-semibold tracking-[0.2em] text-neutral-900">{codigo}</p>
              ) : (
                <p className="mt-0.5 flex items-center gap-1.5 text-neutral-400">
                  <Loader2 size={13} className="animate-spin" /> Gerando…
                </p>
              )}
              <p className="mt-1 text-neutral-400">
                Não precisa digitar: o auxiliar lê o código sozinho. Se ele pedir, informe este número.
              </p>
            </div>
            {(pareando || pedindoCodigo) && (
              <p className="flex items-center gap-1.5 text-xs text-neutral-500">
                <Loader2 size={13} className="animate-spin" /> {pareando ? 'Conectando o auxiliar ao Ortus…' : 'Gerando código…'}
              </p>
            )}
            {erro && <p role="alert" className="text-xs text-rose-600">{erro}</p>}
            {detectado && !pareando && (
              <button type="button" onClick={onAtualizar} className="text-xs font-medium text-neutral-500 underline underline-offset-2 hover:text-neutral-900">
                Já conectou? Atualizar agora
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
