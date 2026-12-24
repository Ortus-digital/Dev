/**
 * Endereço público do Ortus, para montar links que saem do sistema (link de
 * anamnese, e-mail, retorno do pagamento, conexão com o Google).
 *
 * `NEXT_PUBLIC_APP_URL` é a fonte. Na Vercel, sem ela, vale o endereço do
 * próprio projeto, que a plataforma entrega ao servidor. O cabeçalho da
 * requisição nunca serve: quem chama escreve o que quiser ali, e o link
 * sairia apontando para outro site.
 */

export type FonteDoEndereco = 'configurado' | 'vercel' | 'local' | 'nenhum';

/** Só o endereço do site, com protocolo e sem barra no fim: "ortus.com.br" na variável viraria link quebrado em todo e-mail. */
function limpar(valor: string | undefined): string {
  const texto = (valor || '').trim();
  if (!texto) return '';
  const local = /^(localhost|127\.|\[::1\])/i.test(texto);
  try {
    return new URL(/^https?:\/\//i.test(texto) ? texto : `${local ? 'http' : 'https'}://${texto}`).origin;
  } catch {
    return '';
  }
}

/** O endereço e de onde ele veio (o vigia avisa quando é o da Vercel ou quando não há nenhum). */
export function enderecoPublico(): { url: string; fonte: FonteDoEndereco } {
  const proprio = limpar(process.env.NEXT_PUBLIC_APP_URL);
  if (proprio) return { url: proprio, fonte: 'configurado' };
  // A Vercel informa só o domínio. Numa prévia o link volta para a própria prévia, não para a produção.
  const daVercel = limpar(process.env.VERCEL_ENV === 'preview'
    ? process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL
    : process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (daVercel) return { url: daVercel, fonte: 'vercel' };
  if (process.env.NODE_ENV !== 'production') return { url: 'http://localhost:3000', fonte: 'local' };
  return { url: '', fonte: 'nenhum' };
}

/**
 * Endereço para link em e-mail e para o provedor de pagamento. Em produção,
 * sem endereço conhecido, devolve '' e quem chama diz que falta configurar.
 */
export function origemParaEmail(): string {
  return enderecoPublico().url;
}

/**
 * Endereço para link devolvido a quem acabou de pedir. Fora de produção usa a
 * porta em que o servidor atendeu; em produção é o mesmo de `origemParaEmail`.
 */
export function origemDoApp(req?: Request): string {
  const { url, fonte } = enderecoPublico();
  if (fonte !== 'local' || !req) return url;
  try {
    return new URL(req.url).origin;
  } catch {
    return url;
  }
}

/** Frase para a tela quando o servidor não sabe o próprio endereço. */
export const SEM_ENDERECO = 'O endereço do Ortus ainda não foi configurado neste servidor. Avise o suporte.';
