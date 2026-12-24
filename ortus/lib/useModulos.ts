'use client';

import { createContext, useContext } from 'react';
import { ACESSO_DESCONHECIDO, type Acesso } from '@/lib/acessoModulos';

/** Preenchido pelo AuthGuard em volta de todas as telas com menu. */
export const ContextoAcesso = createContext<Acesso>(ACESSO_DESCONHECIDO);

/**
 * O que a pessoa pode fazer, para mostrar ou esconder: `const { pode, administra } = useModulos();` e
 * `{pode('financeiro', consulta.clinica_id) && <botão>}`. Sem clínica, vale a do menu.
 *
 * Tela que recusa a pessoa espera `pronto`; antes dele a resposta é só o que o navegador lembrava.
 * Não serve para saber se uma gravação deu certo: isso quem diz é o banco.
 */
export function useModulos(): Acesso {
  return useContext(ContextoAcesso);
}
