'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { carregarTemplatesComunicacao } from '@/lib/comunicacao';
import type { TemplateComunicacao } from '@/lib/configDefaults';
import { carregarConfigComErro, mensagemErroConfig, salvarConfig } from '@/lib/configClinica';
import {
  CHAVE_RESPOSTAS_RAPIDAS_WHATSAPP,
  normalizarRespostasRapidas,
  type RespostaRapida,
} from '@/lib/whatsappRespostas';

type Props = {
  clinicaId: string;
  onUsar: (item: { nome: string; corpo: string }) => void;
};

/** Respostas rápidas da clínica (editáveis) e modelos de comunicação (de Configurações, só leitura). */
export default function RespostasRapidas({ clinicaId, onUsar }: Props) {
  const { showConfirm } = useCustomAlert();
  const [lista, setLista] = useState<RespostaRapida[]>([]);
  const [templates, setTemplates] = useState<TemplateComunicacao[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [editando, setEditando] = useState<string | 'nova' | null>(null);
  const [nome, setNome] = useState('');
  const [corpo, setCorpo] = useState('');
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const salvo = await carregarConfigComErro<unknown>(clinicaId, CHAVE_RESPOSTAS_RAPIDAS_WHATSAPP, null);
      setLista(normalizarRespostasRapidas(salvo));
    } catch (err) {
      setErro(mensagemErroConfig(err));
    } finally {
      setCarregando(false);
    }
  }, [clinicaId]);

  useEffect(() => {
    void carregar();
    carregarTemplatesComunicacao(clinicaId)
      .then((todos) => setTemplates(todos.filter((t) => t.canal === 'whatsapp')))
      .catch(() => setTemplates([]));
  }, [carregar, clinicaId]);

  function abrirNova() {
    setEditando('nova');
    setNome('');
    setCorpo('');
    setErro('');
  }

  function abrirEdicao(item: RespostaRapida) {
    setEditando(item.id);
    setNome(item.nome);
    setCorpo(item.corpo);
    setErro('');
  }

  async function gravar(novaLista: RespostaRapida[]) {
    setSalvando(true);
    setErro('');
    try {
      await salvarConfig(clinicaId, CHAVE_RESPOSTAS_RAPIDAS_WHATSAPP, novaLista);
      setLista(novaLista);
      setEditando(null);
    } catch (err) {
      setErro(mensagemErroConfig(err));
    } finally {
      setSalvando(false);
    }
  }

  function salvarFormulario() {
    const nomeLimpo = nome.trim();
    const corpoLimpo = corpo.trim();
    if (!nomeLimpo) return setErro('Dê um nome para a resposta rápida.');
    if (!corpoLimpo) return setErro('Escreva o texto da resposta rápida.');
    if (editando === 'nova') {
      const id = `rapida_${Date.now().toString(36)}`;
      void gravar([...lista, { id, nome: nomeLimpo.slice(0, 60), corpo: corpoLimpo.slice(0, 4000) }]);
      return;
    }
    void gravar(lista.map((item) => (item.id === editando ? { ...item, nome: nomeLimpo.slice(0, 60), corpo: corpoLimpo.slice(0, 4000) } : item)));
  }

  async function apagar(item: RespostaRapida) {
    const ok = await showConfirm(`Apagar a resposta rápida "${item.nome}"?`, { title: 'Apagar resposta rápida', type: 'warning', confirmLabel: 'Apagar' });
    if (!ok) return;
    void gravar(lista.filter((x) => x.id !== item.id));
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-2 pt-1">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Respostas rápidas</p>
        <button type="button" onClick={abrirNova} className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-neutral-700 hover:bg-neutral-100">
          <Plus size={14} /> Nova
        </button>
      </div>

      {carregando ? (
        <div className="flex justify-center py-4 text-neutral-400"><Loader2 size={16} className="animate-spin" /></div>
      ) : (
        <>
          {editando !== null && (
            <form
              onSubmit={(e) => { e.preventDefault(); salvarFormulario(); }}
              className="mx-1 space-y-2 rounded-xl border border-neutral-200 bg-neutral-50 p-2.5"
            >
              <input
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder="Nome (ex.: Confirmar consulta)"
                aria-label="Nome da resposta rápida"
                maxLength={60}
                className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-2.5 text-sm outline-none focus:border-neutral-400"
              />
              <textarea
                value={corpo}
                onChange={(e) => setCorpo(e.target.value)}
                placeholder="Texto da resposta"
                aria-label="Texto da resposta rápida"
                rows={3}
                maxLength={4000}
                className="w-full resize-y rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-sm outline-none focus:border-neutral-400"
              />
              {erro && <p role="alert" className="text-xs text-rose-600">{erro}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => { setEditando(null); setErro(''); }} disabled={salvando} className="h-10 rounded-lg px-3 text-xs font-medium text-neutral-600 hover:bg-neutral-200/60">Cancelar</button>
                <button type="submit" disabled={salvando} className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-neutral-900 px-4 text-xs font-medium text-white disabled:opacity-50">
                  {salvando && <Loader2 size={13} className="animate-spin" />} Salvar
                </button>
              </div>
            </form>
          )}
          {erro && editando === null && <p role="alert" className="px-3 py-1 text-xs text-rose-600">{erro}</p>}
          {lista.length === 0 && editando === null && (
            <p className="px-3 py-2 text-xs text-neutral-400">Nenhuma resposta rápida salva. Toque em Nova para criar.</p>
          )}
          {lista.map((item) => (
            <div key={item.id} className="flex items-center gap-1 rounded-lg hover:bg-neutral-50">
              <button type="button" onClick={() => onUsar(item)} className="min-w-0 flex-1 rounded-lg px-3 py-2 text-left">
                <span className="flex items-center gap-1.5 text-sm font-medium text-neutral-900"><Zap size={12} className="shrink-0 text-neutral-400" />{item.nome}</span>
                <span className="line-clamp-2 text-xs text-neutral-500">{item.corpo}</span>
              </button>
              <button type="button" onClick={() => abrirEdicao(item)} aria-label={`Editar ${item.nome}`} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700">
                <Pencil size={13} />
              </button>
              <button type="button" onClick={() => apagar(item)} aria-label={`Apagar ${item.nome}`} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 hover:text-rose-600">
                <Trash2 size={13} />
              </button>
            </div>
          ))}

          {templates.length > 0 && (
            <>
              <p className="px-3 pt-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Modelos da clínica</p>
              {templates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => onUsar({ nome: template.nome, corpo: template.corpo })}
                  className="block w-full rounded-lg px-3 py-2 text-left hover:bg-neutral-50"
                >
                  <span className="block text-sm font-medium text-neutral-900">{template.nome}</span>
                  <span className="line-clamp-2 text-xs text-neutral-500">{template.corpo}</span>
                </button>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
