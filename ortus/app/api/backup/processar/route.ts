import { NextResponse } from 'next/server';
import { alertarDonos } from '@/lib/alertas';
import { copiaDoDia } from '@/lib/backupServidor';
import { ehChamadaDoAgendador, executarRotina } from '@/lib/rotinas';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET — cópia de segurança do dia. Só o agendador chama (`Authorization:
 * Bearer $CRON_SECRET`; 401 sem ele).
 *
 * Faz uma cópia por dia, guarda no R2 privado quando ele está configurado,
 * termina as que ficaram no meio e apaga as antigas. Chamar de novo no mesmo
 * dia não faz outra. Se falhar, os donos recebem e-mail na hora.
 *
 *   200  terminou, ou já estava feita, ou parou por tempo (`ok: false`,
 *        `interrompido_por_tempo: true`: a próxima chamada continua).
 *   500  falhou: a cópia não foi tirada (`erro`), ou foi tirada e não saiu do
 *        banco para o armazenamento (`falhou: true`; a próxima chamada tenta
 *        de novo com a mesma cópia).
 */
export async function GET(request: Request) {
  if (!ehChamadaDoAgendador(request)) {
    return NextResponse.json({ error: 'Unauthorized', detalhe: 'Esta rota é exclusiva do agendador (CRON_SECRET).' }, { status: 401 });
  }
  const admin = createSupabaseAdmin();
  const resultado = await executarRotina(admin, 'backup', () => copiaDoDia(admin));
  const naoTirada = 'erro' in resultado.resumo;
  const naoGuardada = 'falhou' in resultado.resumo && resultado.resumo.falhou;
  if (naoTirada || naoGuardada) {
    await alertarDonos(admin, 'rotina:backup', naoTirada
      ? 'Cópia de segurança: a de hoje falhou. O motivo está nas falhas do servidor.'
      : 'Cópia de segurança: a de hoje foi tirada, mas não saiu do banco para o armazenamento externo. O motivo está nas falhas do servidor. O Ortus tenta de novo sozinho.');
  }
  return NextResponse.json({ processado_em: new Date().toISOString(), ok: resultado.ok, ...resultado.resumo }, { status: naoTirada || naoGuardada ? 500 : 200 });
}
