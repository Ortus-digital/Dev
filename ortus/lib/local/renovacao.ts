/**
 * O login da janela, no aplicativo de computador.
 *
 * Cada renovação do login gasta a chave anterior. A janela e a sincronização
 * usam a mesma sessão: se cada uma renovasse a sua, uma deixaria a outra com
 * chave gasta e a conta sairia sozinha. No aplicativo quem renova é o programa
 * (desktop/lib/login.cjs), e a janela pergunta a ele (lib/login.ts).
 */

/** Estas telas foram montadas para o aplicativo? O valor entra no lugar da variável na hora do build. */
export const NO_APLICATIVO = process.env.NEXT_PUBLIC_ORTUS_APLICATIVO === '1';
