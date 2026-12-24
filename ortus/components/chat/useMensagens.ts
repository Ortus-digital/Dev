'use client';

import { useEffect, useRef, useState } from 'react';
import { juntarMensagens, MENSAGENS_POR_VEZ, semInternet } from '@/lib/conversas';

type Mensagem = { id: string; created_at: string; enviando?: boolean };

type Opcoes<M> = {
  /** Muda quando a conversa é outra. null = nenhuma aberta. */
  chave: string | null;
  /** As mensagens mais recentes, só as de depois de `desde` ou só as de antes de `antes`. */
  ler: (desde: string | null, antes: string | null) => Promise<M[]>;
  /** Chegou o que ler nesta conversa: hora de marcar como lida. */
  aoLer?: () => void;
};

const INTERVALO_MS = 3000;
/** Uma leitura que falha sozinha não tira o campo de escrever da frente da pessoa. */
const FALHAS_SEGUIDAS = 3;
/** Leitura que não volta neste tempo é dada por perdida, e a próxima segue. */
const PERDIDA_MS = 20_000;

/**
 * As mensagens de uma conversa aberta: carga inteira ao abrir e, depois, só as novas a cada 3 s com a
 * aba visível. Serve ao chat da equipe e aos dois lados do suporte.
 */
export function useMensagens<M extends Mensagem>({ chave, ler, aoLer }: Opcoes<M>) {
  const [mensagens, setMensagens] = useState<M[]>([]);
  const [carregando, setCarregando] = useState(chave !== null);
  const [erro, setErro] = useState<string | null>(null);
  const [temAnteriores, setTemAnteriores] = useState(false);
  const aberta = useRef(chave);
  const atual = useRef({ ler, aoLer });
  useEffect(() => { atual.current = { ler, aoLer }; });

  useEffect(() => {
    aberta.current = chave;
    setMensagens([]);
    setErro(null);
    setTemAnteriores(false);
    setCarregando(chave !== null);
    if (chave === null) return;

    let viva = true;
    let lida = false;
    let ultima: string | null = null;
    let falhas = 0;
    let emCurso = 0;

    async function ciclo() {
      // Com internet lenta a leitura anterior pode ainda estar no ar: não se empilha outra por cima.
      if (Date.now() - emCurso < PERDIDA_MS || (lida && document.visibilityState !== 'visible')) return;
      const minha = Date.now();
      emCurso = minha;
      try {
        const novas = await atual.current.ler(ultima, null);
        if (!viva) return;
        falhas = 0;
        setErro(null);
        if (!lida || novas.length > 0) {
          // Leitura cheia: pode ter ficado mensagem no meio. A lista recomeça nela, e o resto vem por "anteriores".
          const cheia = novas.length >= MENSAGENS_POR_VEZ;
          if (cheia || !lida) setTemAnteriores(cheia);
          setMensagens((lista) => juntarMensagens(cheia ? lista.filter((m) => m.enviando) : lista, novas));
          if (novas.length > 0) ultima = novas[novas.length - 1].created_at;
          atual.current.aoLer?.();
        }
        lida = true;
      } catch (e) {
        if (!viva) return;
        falhas += 1;
        if (!lida || semInternet() || falhas >= FALHAS_SEGUIDAS) {
          setErro(e instanceof Error ? e.message : 'Não foi possível carregar a conversa.');
        }
      } finally {
        if (emCurso === minha) emCurso = 0;
        if (viva) setCarregando(false);
      }
    }

    void ciclo();
    const timer = window.setInterval(() => void ciclo(), INTERVALO_MS);
    return () => { viva = false; window.clearInterval(timer); };
  }, [chave]);

  /** Mostra a mensagem na hora e troca pela gravada quando o banco responde. Se não gravar, tira da tela e devolve o erro. */
  async function enviar(rascunho: Omit<M, 'id' | 'created_at'>, gravar: () => Promise<M>) {
    const conversa = aberta.current;
    const id = `local-${Date.now()}`;
    const temporaria = { ...rascunho, id, created_at: new Date().toISOString(), enviando: true } as unknown as M;
    setMensagens((lista) => [...lista, temporaria]);
    try {
      const salva = await gravar();
      // Trocou de conversa enquanto a mensagem ia: ela foi para a certa e não entra nesta lista.
      if (aberta.current === conversa) setMensagens((lista) => juntarMensagens(lista.filter((m) => m.id !== id), [salva]));
    } catch (e) {
      setMensagens((lista) => lista.filter((m) => m.id !== id));
      throw e;
    }
  }

  async function carregarAnteriores() {
    const conversa = aberta.current;
    const primeira = mensagens.find((m) => !m.enviando);
    if (!primeira) return;
    const antigas = await ler(null, primeira.created_at);
    if (aberta.current !== conversa) return;
    setTemAnteriores(antigas.length >= MENSAGENS_POR_VEZ);
    setMensagens((lista) => juntarMensagens(lista, antigas));
  }

  const remover = (id: string) => setMensagens((lista) => lista.filter((m) => m.id !== id));

  return { mensagens, carregando, erro, enviar, remover, anteriores: temAnteriores ? carregarAnteriores : undefined };
}
