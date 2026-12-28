import { listarUsoDesktop, tratarPostDesktop } from '@/lib/arquivosDesktop';

export const runtime = 'nodejs';

/** Os arquivos deste computador, no aplicativo. No site este endereço é da API (api/src/arquivos), e aqui a resposta é 404. */
export const GET = listarUsoDesktop;
export const POST = tratarPostDesktop;
