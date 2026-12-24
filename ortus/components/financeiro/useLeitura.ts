'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAoVoltar } from '@/components/ui/useAoVoltar';
import { fraseDeErro } from '@/lib/fraseDeErro';

export type Leitura<T> = {
  /** Vazio enquanto a primeira leitura desta chave não chega. */
  dados: T | null;
  /** A última leitura falhou. Se já havia dados desta chave, eles continuam em `dados`. */
  erro: string | null;
  /** Lê de novo sem apagar o que está na tela. */
  recarregar: () => void;
};

/**
 * Lê do banco quando a chave muda (clínicas, período, paciente) e guarda a resposta junto com a chave dela: a
 * resposta atrasada de outra clínica ou de outro mês nunca aparece no lugar desta. Relê quando a pessoa volta
 * para a aba. Chave vazia = ainda não dá para ler. `versao` relê a mesma chave quando algo mudou por fora.
 */
export function useLeitura<T>(chave: string, ler: () => Promise<T>, aoFalhar: string, versao?: unknown): Leitura<T> {
  const [lido, setLido] = useState<{ chave: string; dados: T } | null>(null);
  const [falha, setFalha] = useState<{ chave: string; frase: string } | null>(null);
  const geracao = useRef(0);
  const atual = useRef({ ler, aoFalhar });
  useEffect(() => { atual.current = { ler, aoFalhar }; });

  const carregar = useCallback(async () => {
    const minha = ++geracao.current;
    if (!chave) return;
    try {
      const dados = await atual.current.ler();
      if (minha !== geracao.current) return;
      setLido({ chave, dados });
      setFalha(null);
    } catch (e) {
      if (minha === geracao.current) setFalha({ chave, frase: fraseDeErro(e, atual.current.aoFalhar) });
    }
  }, [chave]);
  useEffect(() => { void carregar(); }, [carregar, versao]);
  useAoVoltar(() => { void carregar(); });

  const recarregar = useCallback(() => { setFalha(null); void carregar(); }, [carregar]);
  return {
    dados: chave && lido?.chave === chave ? lido.dados : null,
    erro: chave && falha?.chave === chave ? falha.frase : null,
    recarregar,
  };
}
