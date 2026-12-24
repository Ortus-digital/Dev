import { NextResponse } from 'next/server';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { ehChamadaDoAgendador, executarRotina } from '@/lib/rotinas';
import { continuarCopias } from '@/lib/backupServidor';
import { bancoDesatualizado } from '@/lib/fraseDeErro';
import { lerBloqueiosGoogle, processarFilaGoogle, type ResultadoFila } from '@/lib/googleAgenda';
import { registrarFalha } from '@/lib/registro';
import { avisarSuportePendentes } from '@/lib/suporteAviso';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Rotina rápida (a cada 2 minutos na VM e na demonstração; cinco vezes por
 * dia na Vercel gratuita, onde cada horário só roda uma vez por dia):
 * - envia ao Google Agenda o que está na fila (inclusive o que veio do
 *   desktop e o que falhou antes);
 * - lê os compromissos marcados direto no Google (bloqueios);
 * - avisa o suporte da Ortus das mensagens que ninguém viu;
 * - termina de guardar a cópia de segurança que parou por falta de tempo.
 * Só o agendador chama: Authorization: Bearer $CRON_SECRET.
 */
async function rodar(req: Request) {
  if (!ehChamadaDoAgendador(req)) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
  const admin = createSupabaseAdmin();
  const inicio = Date.now();
  const resposta = await executarRotina(admin, 'rapida', async () => {
    let paradas = 0;
    /** Uma parte que para com erro não segura as outras. */
    const parte = async <T>(etapa: string, fazer: () => Promise<T>, vazio: T): Promise<T> => {
      try {
        return await fazer();
      } catch (erro) {
        // Banco sem a tabela da cópia: quem avisa é a rotina dela.
        if (etapa === 'copias' && bancoDesatualizado(erro)) return vazio;
        paradas += 1;
        await registrarFalha({ origem: 'rotina/rapida', extra: { etapa } }, erro);
        return vazio;
      }
    };
    const fila: ResultadoFila = await parte('google_fila', () => processarFilaGoogle(admin, { limite: 200, prazoMs: 25_000 }), { processados: 0, enviados: 0, removidos: 0, falhas: 0 });
    const bloqueios = await parte('google_bloqueios', () => lerBloqueiosGoogle(admin, { intervaloMin: 5, prazoMs: Math.max(5_000, 45_000 - (Date.now() - inicio)) }), { conexoes: 0, gravados: 0, apagados: 0, falhas: 0 });
    const suporte = await parte('suporte', () => avisarSuportePendentes(admin, { ate: inicio + 48_000 }), { verificadas: 0, avisadas: 0, olhando: false, falhas: 0 });
    const copias = await parte('copias', () => continuarCopias(admin, inicio + 45_000), { terminadas: 0, pendentes: 0 });
    return {
      ok: paradas === 0 && fila.falhas === 0 && bloqueios.falhas === 0 && suporte.falhas === 0,
      resumo: {
        google_processados: fila.processados,
        google_enviados: fila.enviados,
        google_removidos: fila.removidos,
        google_falhas: fila.falhas,
        google_ignorado: fila.ignorado ?? null,
        bloqueios_conexoes: bloqueios.conexoes,
        bloqueios_gravados: bloqueios.gravados,
        bloqueios_apagados: bloqueios.apagados,
        suporte_avisadas: suporte.avisadas,
        suporte_olhando: suporte.olhando,
        copias_terminadas: copias.terminadas,
        copias_pendentes: copias.pendentes,
        partes_paradas: paradas,
      },
    };
  });
  return NextResponse.json(resposta);
}

export const GET = rodar;
export const POST = rodar;
