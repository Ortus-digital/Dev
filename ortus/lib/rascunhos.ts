'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';

/**
 * Texto digitado e ainda não gravado. Fica só na memória desta aba do navegador: sobrevive à
 * troca de aba da ficha e à ida a outra tela, e some ao fechar o navegador ou sair da conta.
 * De propósito nada vai para localStorage: é dado de paciente em computador compartilhado.
 */
const guardados = new Map<string, unknown>();

const limpezas = new Set<() => void>();
let ouvindoSaida = false;

/** Roda quando a pessoa sai da conta: quem entra depois neste navegador não herda nada da anterior. */
export function aoSairDaConta(limpar: () => void) {
  limpezas.add(limpar);
  if (ouvindoSaida) return;
  ouvindoSaida = true;
  supabase.auth.onAuthStateChange((evento) => {
    if (evento === 'SIGNED_OUT') limpezas.forEach((f) => f());
  });
}

const pendencias = new Set<() => boolean>();

/**
 * Fechar com algo ainda não gravado pergunta antes, em qualquer tela em que a pessoa esteja. No aplicativo
 * quem pergunta é o programa (desktop/main.cjs).
 */
export function perguntarAoFechar(temAlgo: () => boolean) {
  if (!pendencias.size) {
    window.addEventListener('beforeunload', (evento) => {
      if ([...pendencias].some((tem) => tem())) evento.preventDefault();
    });
  }
  pendencias.add(temAlgo);
}

/** Gravações no caminho, pelo assunto e pelo paciente ("evolucao:<id>"). A promessa diz se gravou, e nunca falha. */
const noCaminho = new Map<string, Promise<boolean>>();
const porTerminar = () => guardados.size > 0 || noCaminho.size > 0;

/** Guarda o que ainda não foi gravado; `null` esquece. Para a tela que já tem o próprio estado. */
export function guardarRascunho(chave: string, valor: unknown) {
  aoSairDaConta(esquecerTudo);
  perguntarAoFechar(porTerminar);
  if (valor === null) guardados.delete(chave);
  else guardados.set(chave, valor);
}

export const lerRascunho = <T,>(chave: string) => guardados.get(chave) as T | undefined;

/** Grava sem deixar a gravação solta: quem sai da ficha no meio e volta a encontra no caminho, e fechar pergunta antes. */
export function acompanharGravacao<T>(chave: string, fazer: () => Promise<T>): Promise<T> {
  perguntarAoFechar(porTerminar);
  const antes = noCaminho.get(chave);
  const gravacao = fazer();
  // Outra do mesmo assunto ainda indo (dois arquivos): só acaba quando as duas acabarem.
  const fim = gravacao.then(() => true, () => false).then((gravou) => (antes ? antes.then(() => gravou) : gravou));
  noCaminho.set(chave, fim);
  void fim.then(() => { if (noCaminho.get(chave) === fim) noCaminho.delete(chave); });
  return gravacao;
}

/**
 * `true` = a pessoa tocou em Salvar, saiu e voltou antes do fim: o rascunho está na tela e ainda sendo gravado. Mudar
 * agora se perderia, e salvar de novo gravaria em dobro. Se gravar, `aoGravar` tira o rascunho da tela; se falhar, ele
 * volta a valer.
 */
export function useGravacaoNoCaminho(chave: string, aoGravar: () => void): boolean {
  const [gravacao, setGravacao] = useState(() => noCaminho.get(chave));
  const depois = useRef(aoGravar);
  useEffect(() => { depois.current = aoGravar; });
  useEffect(() => {
    if (!gravacao) return;
    let vivo = true;
    void gravacao.then((gravou) => {
      if (!vivo) return;
      setGravacao(undefined);
      if (gravou) depois.current();
    });
    return () => { vivo = false; };
  }, [gravacao]);
  return gravacao !== undefined;
}

/** Termina quando acaba o que ainda estava sendo gravado deste paciente. `null` = não havia nada. */
export function gravacoesDoPaciente(id: string): Promise<unknown> | null {
  const indo = [...noCaminho].filter(([chave]) => chave.endsWith(`:${id}`)).map(([, fim]) => fim);
  return indo.length ? Promise.all(indo) : null;
}

/**
 * Como `useState`, mas o valor continua lá quando o componente some e volta.
 * `vazio` diz quando não há o que guardar. Chamar `limpar` depois de gravar.
 */
export function useRascunho<T>(chave: string, inicial: () => T, vazio: (valor: T) => boolean): [T, (valor: T) => void, () => void] {
  const [valor, setValor] = useState<T>(() => (guardados.has(chave) ? (guardados.get(chave) as T) : inicial()));
  const mudar = useCallback((novo: T) => {
    guardarRascunho(chave, vazio(novo) ? null : novo);
    setValor(novo);
  }, [chave, vazio]);
  const limpar = useCallback(() => {
    guardados.delete(chave);
    setValor(inicial());
  }, [chave, inicial]);
  return [valor, mudar, limpar];
}

function esquecerTudo() {
  guardados.clear();
}
