import 'server-only';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { registrarFalha } from '@/lib/registro';

type Admin = ReturnType<typeof createSupabaseAdmin>;

/**
 * Rotinas agendadas e de quanto em quanto tempo cada uma tem que dar sinal de
 * vida. A folga é o maior intervalo entre duas passadas (vercel.json ou os
 * timers da VM) mais a espera do agendador. Na Vercel gratuita cada horário
 * roda uma vez por dia, com até 59 minutos de atraso.
 */
const NA_VERCEL = Boolean(process.env.VERCEL);

export const ROTINAS = {
  lembretes: { rotulo: 'Lembretes de consulta', toleranciaHoras: 20 },
  assinaturas: { rotulo: 'Assinaturas e cobranças', toleranciaHoras: 20 },
  backup: { rotulo: 'Cópia de segurança', toleranciaHoras: 26 },
  vigia: { rotulo: 'Vigia da operação', toleranciaHoras: NA_VERCEL ? 16 : 1 },
  rapida: { rotulo: 'Rotina rápida (Google Agenda e aviso do suporte)', toleranciaHoras: NA_VERCEL ? 14 : 1 },
} as const;

export type NomeRotina = keyof typeof ROTINAS;

/**
 * Só o agendador chama as rotinas: `Authorization: Bearer $CRON_SECRET`.
 * Sem a variável a rota não abre para ninguém (falha fechada).
 */
export function ehChamadaDoAgendador(req: Request): boolean {
  const segredo = (process.env.CRON_SECRET || '').trim();
  if (!segredo) return false;
  const recebido = req.headers.get('authorization') || '';
  const esperado = `Bearer ${segredo}`;
  if (recebido.length !== esperado.length) return false;
  let diferenca = 0;
  for (let i = 0; i < esperado.length; i += 1) diferenca |= recebido.charCodeAt(i) ^ esperado.charCodeAt(i);
  return diferenca === 0;
}

type Contagens = Record<string, string | number | boolean | null>;

/**
 * Roda uma rotina e grava o batimento (início, fim, se deu certo e as
 * contagens). O resumo nunca recebe nome, telefone ou e-mail de paciente.
 *
 * `batimento: false` em simulação e em chamada limitada a uma clínica: não é a
 * passada do dia, e contar como tal esconderia do vigia que ela não rodou.
 */
export async function executarRotina<T extends Contagens>(
  admin: Admin,
  rotina: NomeRotina,
  fn: () => Promise<{ ok: boolean; resumo: T }>,
  { batimento = true }: { batimento?: boolean } = {},
): Promise<{ ok: boolean; resumo: T | { erro: string } }> {
  // Sem conseguir gravar o batimento a rotina roda do mesmo jeito, e o motivo fica nas falhas: sem ele, o vigia
  // diria que ela não rodou ou não terminou e ninguém saberia por quê.
  let execucaoId: number | null = null;
  if (batimento) {
    const { data, error } = await admin.from('rotinas_execucoes').insert({ rotina }).select('id').single();
    if (error) await registrarFalha({ origem: `rotina/${rotina}`, extra: { etapa: 'batimento' } }, error);
    execucaoId = data?.id ?? null;
  }
  const fechar = async (ok: boolean, resumo: Contagens) => {
    if (execucaoId == null) return;
    const { error } = await admin.from('rotinas_execucoes').update({ terminou_em: new Date().toISOString(), ok, resumo }).eq('id', execucaoId);
    if (error) await registrarFalha({ origem: `rotina/${rotina}`, extra: { etapa: 'batimento' } }, error);
  };
  try {
    const resultado = await fn();
    await fechar(resultado.ok, resultado.resumo);
    return resultado;
  } catch (erro) {
    await registrarFalha({ origem: `rotina/${rotina}` }, erro);
    await fechar(false, { erro: 'a rotina parou com erro (veja falhas do servidor)' });
    return { ok: false, resumo: { erro: 'A rotina parou com erro.' } };
  }
}
