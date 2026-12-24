'use client';

/**
 * Conversas da equipe da clínica: canal Geral e os que a clínica criar.
 * Separado do WhatsApp dos pacientes e do suporte da Ortus (que fica em
 * Ajuda → Contatar o suporte). Só na nuvem: sem internet, a tela avisa.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Archive, Hash, Loader2, Plus, X } from 'lucide-react';
import { useClinica, getClinicLabel } from '@/app/context/ClinicaContext';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import Modal from '@/components/ui/Modal';
import Conversa, { type ItemConversa } from '@/components/chat/Conversa';
import { useMensagens } from '@/components/chat/useMensagens';
import { fetchUserEquipe, type ProfissionalEquipe } from '@/lib/clinicScoped';
import {
  apagarMensagem,
  arquivarCanal,
  criarCanal,
  enviarMensagem,
  listarCanais,
  listarMensagens,
  marcarCanalLido,
  naoLidasPorCanal,
  type Canal,
  type MensagemEquipe,
} from '@/lib/conversas';
import { useAdminDaClinica, useMeuProfissionalId } from '@/lib/meuProfissional';

export default function ConversasPage() {
  const { activeClinicId, activeClinic, loading: clinicLoading } = useClinica();
  const { showAlert, showConfirm } = useCustomAlert();
  const clinicaId = activeClinicId && activeClinicId !== 'all' ? Number(activeClinicId) : null;
  const meuId = useMeuProfissionalId();
  const admin = useAdminDaClinica(clinicaId);

  const [canais, setCanais] = useState<Canal[]>([]);
  const [canaisProntos, setCanaisProntos] = useState(false);
  const [naoLidas, setNaoLidas] = useState<Map<string, number>>(new Map());
  const [canalId, setCanalId] = useState<string | null>(null);
  const [mostrarLista, setMostrarLista] = useState(true);
  const [equipe, setEquipe] = useState<ProfissionalEquipe[]>([]);
  const [erroCanais, setErroCanais] = useState<string | null>(null);
  // Recado começado num canal fica nele: trocar de canal não o leva para o outro.
  const [rascunhos] = useState(() => new Map<string, string>());
  const [novoCanal, setNovoCanal] = useState(false);
  const [nomeCanal, setNomeCanal] = useState('');
  const [criando, setCriando] = useState(false);
  const [erroCanal, setErroCanal] = useState<string | null>(null);

  const canal = canais.find((c) => c.id === canalId) || null;

  // Quem é a pessoa pode chegar depois das mensagens: o canal lido espera aqui e é marcado então.
  const porMarcar = useRef<string | null>(null);

  const pedidoCanais = useRef(0);
  const carregarCanais = useCallback(async () => {
    if (!clinicaId) return;
    const meu = ++pedidoCanais.current;
    const id = clinicaId;
    try {
      const [lista, contagem] = await Promise.all([listarCanais(id), naoLidasPorCanal(id)]);
      if (meu !== pedidoCanais.current) return;
      setCanais(lista);
      setNaoLidas(contagem);
      setCanalId((atual) => (atual && lista.some((c) => c.id === atual) ? atual : lista[0]?.id ?? null));
      setErroCanais(null);
      setCanaisProntos(true);
    } catch (e) {
      if (meu !== pedidoCanais.current) return;
      // Leitura que falhou não é "Nenhum canal ainda".
      setErroCanais(e instanceof Error ? e.message : 'Não foi possível carregar os canais.');
    }
  }, [clinicaId]);

  const clinicaCarregada = useRef<number | null>(null);
  useEffect(() => {
    if (!clinicaId) return;
    if (clinicaCarregada.current !== clinicaId) {
      clinicaCarregada.current = clinicaId;
      setCanais([]);
      setCanalId(null);
      setNaoLidas(new Map());
      setErroCanais(null);
      setCanaisProntos(false);
      porMarcar.current = null;
    }
    void carregarCanais();
  }, [clinicaId, carregarCanais]);

  // Sem os canais não há conversa: tenta de novo sozinho até carregar.
  useEffect(() => {
    if (!erroCanais) return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void carregarCanais(); }, 5_000);
    return () => window.clearInterval(timer);
  }, [erroCanais, carregarCanais]);

  useEffect(() => { void fetchUserEquipe().then(setEquipe).catch(() => setEquipe([])); }, []);

  const marcarLido = useCallback((id: string) => {
    porMarcar.current = meuId ? null : id;
    if (meuId && clinicaId) void marcarCanalLido(clinicaId, id, meuId).then(() => setNaoLidas((n) => new Map(n).set(id, 0)));
  }, [clinicaId, meuId]);
  useEffect(() => { if (meuId && porMarcar.current) marcarLido(porMarcar.current); }, [meuId, marcarLido]);

  const { mensagens, carregando, erro, enviar: mostrarEEnviar, remover, anteriores } = useMensagens<MensagemEquipe>({
    chave: clinicaId ? canalId : null,
    ler: (desde, antes) => listarMensagens(canalId!, desde, antes),
    aoLer: () => marcarLido(canalId!),
  });

  // Contagem de não lidas dos outros canais.
  useEffect(() => {
    if (!clinicaId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void naoLidasPorCanal(clinicaId).then(setNaoLidas).catch(() => undefined);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [clinicaId]);

  const nomes = useMemo(() => new Map(equipe.map((p) => [Number(p.id), p.nome])), [equipe]);
  const itens: ItemConversa[] = mensagens.map((m) => ({
    id: m.id,
    texto: m.texto,
    created_at: m.created_at,
    minha: meuId != null && m.autor_id === meuId,
    autor: m.autor_id != null ? nomes.get(m.autor_id) || 'Equipe' : 'Equipe',
    enviando: m.enviando,
    podeApagar: meuId != null && m.autor_id === meuId,
  }));

  async function enviar(texto: string) {
    if (!clinicaId || !canalId) return;
    await mostrarEEnviar({ canal_id: canalId, autor_id: meuId, texto }, () => enviarMensagem(clinicaId, canalId, texto));
  }

  async function apagar(id: string) {
    if (!(await showConfirm('A mensagem some para todos do canal.', { title: 'Apagar mensagem?', confirmLabel: 'Apagar', type: 'warning' }))) return;
    try {
      await apagarMensagem(id);
      remover(id);
    } catch (e) {
      void showAlert(e instanceof Error ? e.message : 'Não foi possível apagar.', { type: 'error' });
    }
  }

  async function salvarCanal() {
    if (!clinicaId || criando) return;
    if (!nomeCanal.trim()) { setErroCanal('Dê um nome ao canal.'); return; }
    setCriando(true);
    setErroCanal(null);
    try {
      const novo = await criarCanal(clinicaId, nomeCanal);
      void showAlert('Canal criado.', { type: 'success' });
      setNovoCanal(false);
      setNomeCanal('');
      setCanais((a) => [...a, novo]);
      setCanalId(novo.id);
      setMostrarLista(false);
    } catch (e) {
      setErroCanal(e instanceof Error ? e.message : 'Não foi possível criar o canal.');
    } finally {
      setCriando(false);
    }
  }

  async function arquivar() {
    if (!canal || canal.geral) return;
    if (!(await showConfirm(`O canal #${canal.nome} sai da lista de todos. As mensagens ficam guardadas.`, { title: 'Arquivar canal?', confirmLabel: 'Arquivar', type: 'warning' }))) return;
    try {
      await arquivarCanal(canal.id);
      void showAlert('Canal arquivado.', { type: 'success' });
      setCanalId(null);
      setMostrarLista(true);
      void carregarCanais();
    } catch (e) {
      void showAlert(e instanceof Error ? e.message : 'Não foi possível arquivar.', { type: 'error' });
    }
  }

  if (activeClinicId === 'all' || (!clinicLoading && !clinicaId)) {
    return (
      <div className="flex h-full flex-col px-3 py-3 font-poppins md:px-4">
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">Conversas</h1>
        <p className="mt-6 rounded-xl border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-600">Escolha uma clínica no menu para conversar com a equipe dela.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5">
      <div className="mb-3 shrink-0">
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">
          Conversas
          <span className="hidden text-neutral-400 md:inline"> · {activeClinic ? getClinicLabel(activeClinic) : ''}</span>
        </h1>
        <p className="mt-1 text-sm text-neutral-500 sm:text-base">Recados da equipe da clínica.</p>
      </div>

      <div className="grid min-h-0 flex-1 overflow-hidden rounded-xl border border-neutral-200 bg-white lg:grid-cols-[17rem_1fr]">
        <aside className={`${mostrarLista ? 'flex' : 'hidden'} min-h-0 flex-col border-neutral-200 lg:flex lg:border-r`}>
          <div className="flex shrink-0 items-center justify-between px-3 py-2.5">
            <p className="text-base font-semibold text-neutral-900">Canais</p>
            {admin && (
              <button type="button" onClick={() => { setErroCanal(null); setNovoCanal(true); }} className="inline-flex h-10 items-center gap-1 rounded-md px-2.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 sm:h-8">
                <Plus size={14} /> Novo
              </button>
            )}
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {canais.map((c) => {
              const n = naoLidas.get(c.id) || 0;
              const ativo = c.id === canalId;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => { setCanalId(c.id); setMostrarLista(false); }}
                    className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-sm ${ativo ? 'bg-neutral-900 text-white' : 'text-neutral-800 hover:bg-neutral-100'}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5"><Hash size={14} className={ativo ? 'text-white/70' : 'text-neutral-400'} /><span className="truncate">{c.nome}</span></span>
                    {n > 0 && !ativo && <span className="shrink-0 rounded-full bg-[#c8f053] px-1.5 text-[11px] font-bold tabular-nums text-neutral-900">{n > 99 ? '99+' : n}</span>}
                  </button>
                </li>
              );
            })}
            {!canaisProntos && canais.length === 0 && !erroCanais && (
              <li className="space-y-2 px-1 py-2" aria-busy="true" aria-label="Carregando canais">
                <span className="block h-10 animate-pulse rounded-md bg-neutral-100" />
                <span className="block h-10 animate-pulse rounded-md bg-neutral-100" />
              </li>
            )}
            {canaisProntos && canais.length === 0 && !erroCanais && <li className="px-2.5 py-6 text-center text-xs text-neutral-500">Nenhum canal ainda.</li>}
            {erroCanais && <li role="alert" className="px-2.5 py-6 text-center text-xs text-neutral-500">{erroCanais}</li>}
          </ul>
        </aside>

        <section className={`${mostrarLista ? 'hidden' : 'flex'} min-h-0 flex-col lg:flex`}>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-neutral-200 px-2 py-2 sm:px-3">
            <div className="flex min-w-0 items-center gap-1">
              <button type="button" onClick={() => setMostrarLista(true)} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-neutral-600 hover:bg-neutral-100 lg:hidden" aria-label="Voltar para os canais">
                <ArrowLeft size={16} />
              </button>
              <p className="flex min-w-0 items-center gap-1 truncate text-base font-semibold text-neutral-900"><Hash size={15} className="text-neutral-400" />{canal?.nome || '—'}</p>
            </div>
            {admin && canal && !canal.geral && (
              <button type="button" onClick={arquivar} className="inline-flex h-10 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-neutral-600 hover:bg-neutral-100 sm:h-8" title="Arquivar canal">
                <Archive size={14} /> Arquivar
              </button>
            )}
          </div>
          {canal ? (
            <Conversa
              key={canal.id}
              mensagens={itens}
              carregando={carregando}
              bloqueado={erro}
              textoInicial={rascunhos.get(canal.id)}
              onTexto={(texto) => rascunhos.set(canal.id, texto)}
              onAnteriores={anteriores}
              vazio={<>Nenhuma mensagem em <strong className="font-medium">#{canal.nome}</strong> ainda. Comece a conversa.</>}
              placeholder={`Mensagem em #${canal.nome}`}
              onEnviar={enviar}
              onApagar={apagar}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-neutral-400">Escolha um canal.</div>
          )}
        </section>
      </div>

      <Modal open={novoCanal} onClose={() => setNovoCanal(false)} maxWidth="sm" hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
        <div className="flex items-start justify-between gap-3 border-b border-black/5 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-neutral-900">Novo canal</h2>
            <p className="mt-0.5 text-sm text-neutral-500">Ex.: recepção, comercial, laboratório.</p>
          </div>
          <button type="button" onClick={() => setNovoCanal(false)} className="inline-flex h-10 w-10 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:h-8 sm:w-8" aria-label="Fechar"><X size={16} /></button>
        </div>
        <div className="px-5 py-4">
          <label>
            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Nome do canal <span className="text-red-500">*</span></span>
            <input
              value={nomeCanal}
              onChange={(e) => setNomeCanal(e.target.value.slice(0, 60))}
              onKeyDown={(e) => { if (e.key === 'Enter') void salvarCanal(); }}
              className="box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900"
              placeholder="comercial"
              autoFocus
            />
          </label>
          {erroCanal && <p className="mt-2 text-sm text-red-600">{erroCanal}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-black/5 px-5 py-4">
          <button type="button" onClick={() => setNovoCanal(false)} className="inline-flex h-10 items-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 sm:h-9">Cancelar</button>
          <button type="button" onClick={salvarCanal} disabled={criando} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9">
            {criando && <Loader2 size={14} className="animate-spin" />} Criar canal
          </button>
        </div>
      </Modal>
    </div>
  );
}
