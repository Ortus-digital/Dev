import { after, NextResponse, type NextRequest } from 'next/server';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { COOKIE_ESTADO, concluirConexao, ErroGoogle, lerBloqueiosGoogle, processarFilaGoogle, SemPermissaoDaAgenda } from '@/lib/googleAgenda';
import { origemDoApp } from '@/lib/origemApp';
import { registrarFalha } from '@/lib/registro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/google/retorno?code&state — a volta do consentimento do Google.
 *
 * A chamada vem do Google, sem a sessão do Ortus. Duas coisas valem no lugar
 * dela: o "state", guardado só em hash por 10 minutos e usado uma vez, e o
 * cookie posto em quem tocou em Conectar. Os dois têm de ser iguais: só
 * termina a conexão o navegador que começou.
 *
 * Volta para o perfil com ?google=conectado | recusado | sem_agenda | erro. Depois de
 * responder, manda ao Google as consultas que já estavam marcadas.
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  // Endereço relativo: a pessoa continua no mesmo site em que o Google a devolveu.
  const voltar = (estado: string, caminho = '/perfil') => {
    const resposta = new NextResponse(null, { status: 303, headers: { Location: `${caminho}?google=${estado}` } });
    resposta.cookies.set(COOKIE_ESTADO, '', { path: '/api/google', maxAge: 0 });
    return resposta;
  };
  const estado = url.searchParams.get('state') || '';
  const codigo = url.searchParams.get('code') || '';
  if (url.searchParams.get('error')) return voltar('recusado');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(estado) || !codigo || codigo.length > 2000) return voltar('erro');
  if (req.cookies.get(COOKIE_ESTADO)?.value !== estado) return voltar('erro');
  try {
    const admin = createSupabaseAdmin();
    const { volta, clinicaIds, profissionalId } = await concluirConexao(admin, { estado, codigo, origem: origemDoApp(req) });
    after(async () => {
      try {
        if (clinicaIds.length) await processarFilaGoogle(admin, { clinicaIds, limite: 200, prazoMs: 35_000 });
        await lerBloqueiosGoogle(admin, { profissionalId, intervaloMin: 0, prazoMs: 10_000 });
      } catch (erro) {
        // O que não foi agora a rotina rápida manda.
        await registrarFalha({ origem: 'api/google/retorno', extra: { etapa: 'primeiro_envio' } }, erro);
      }
    });
    return voltar('conectado', volta.startsWith('/') && !volta.startsWith('//') ? volta : '/perfil');
  } catch (erro) {
    if (erro instanceof SemPermissaoDaAgenda) return voltar('sem_agenda');
    if (!(erro instanceof ErroGoogle)) await registrarFalha({ origem: 'api/google/retorno' }, erro);
    return voltar('erro');
  }
}
