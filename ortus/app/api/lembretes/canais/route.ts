import { NextResponse } from 'next/server';
import { identificarChamador } from '@/lib/chamadorApi';
import { resendConfigurado } from '@/lib/email';
import { desktopAtivo } from '@/lib/local/ponte';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';
import { smsTwilioConfigurado } from '@/lib/sms';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET → { email, sms }: por quais canais este servidor consegue mandar o
 * lembrete automático. null = não dá para saber daqui (o aplicativo de
 * computador não manda lembrete por e-mail nem SMS; quem manda é o site).
 */
export async function GET(req: Request) {
  if (desktopAtivo()) return NextResponse.json({ email: null, sms: null });
  try {
    if (!(await identificarChamador(req))) return NextResponse.json({ error: 'Sua sessão expirou. Entre de novo.' }, { status: 401 });
    return NextResponse.json({ email: resendConfigurado(), sms: smsTwilioConfigurado() });
  } catch (erro) {
    await registrarFalha({ origem: 'api/lembretes/canais' }, erro);
    return NextResponse.json({ error: ERRO_INTERNO }, { status: 500 });
  }
}
