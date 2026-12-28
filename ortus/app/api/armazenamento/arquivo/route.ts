import { gravarPrivadoDesktop, lerPrivadoDesktop } from '@/lib/arquivosDesktop';

export const runtime = 'nodejs';

/**
 * Um arquivo da clínica, no aplicativo: sai do disco, e o que não está nele o
 * programa busca no site. No site este endereço é da API (api/src/arquivos), e
 * aqui a resposta é 404.
 */
export const GET = lerPrivadoDesktop;
export const PUT = gravarPrivadoDesktop;
