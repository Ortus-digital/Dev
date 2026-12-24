import 'server-only';
import { emailValido, enviarEmail, pendenciaDoEmail } from '@/lib/email';
import { emailAlertaCobranca, emailAlertaOperacao } from '@/lib/emailModelos';
import { origemParaEmail } from '@/lib/origemApp';
import { registrarFalha } from '@/lib/registro';
import { MOTIVO_CONTA_NAO_CRIADA, MOTIVO_REVISAR } from '@/lib/saas';
import type { createSupabaseAdmin } from '@/lib/supabaseAdmin';

/**
 * Alertas para os donos da plataforma: tudo o que precisa de uma pessoa.
 *
 * Cada alerta é uma linha de `alertas_operacao`, uma por chave. Quem percebe o
 * problema na hora chama `alertarDonos`, que abre a linha e já manda o e-mail.
 * O vigia (lib/vigia.ts) confere os mesmos problemas a cada passada: manda o
 * que não saiu, repete o aviso enquanto o problema durar e fecha quando acaba.
 *
 * Chaves: rotina:<nome> · config:<item> · aviso:<item> · falhas · whatsapp ·
 *         pagamento:<nº no provedor> · compra:<pedido> · acesso:<pedido> · cobranca_emails
 */

type Admin = ReturnType<typeof createSupabaseAdmin>;
const ORIGEM = 'alertas';

export const SEM_DESTINATARIO = 'Sem destinatário para o alerta: defina ALERTA_EMAILS ou um dono da plataforma com e-mail de acesso.';

/** Assunto de cobrança abre a aba Assinaturas do painel; o resto, a Operação. */
export function ehDeCobranca(chave: string): boolean {
  return /^(pagamento:|compra:|acesso:|cobranca_emails$)/.test(chave);
}

// As frases são as mesmas para quem percebe na hora e para o vigia.
export function fraseDoPagamentoAConferir(ref: string, motivo: string | null): string {
  return `Pagamento nº ${ref} precisa de conferência: ${(MOTIVO_REVISAR[motivo || ''] || motivo || 'motivo não informado')}. Confira no Mercado Pago e marque como resolvido no painel.`;
}
export function fraseDaCompraSemConta(motivo: string | null): string {
  return `Uma compra foi paga e a conta não foi criada: ${MOTIVO_CONTA_NAO_CRIADA[motivo || ''] || motivo || 'motivo não informado'}. O Ortus tenta de novo sozinho; no painel dá para criar na hora.`;
}
export function fraseDoAcessoQueNaoSaiu(erro: string | null): string {
  return `Uma conta paga foi criada, mas o link de acesso não saiu por e-mail: ${erro || 'motivo não informado'} No painel dá para mandar de novo.`;
}

function semRepetir(emails: string[]): string[] {
  return Array.from(new Map(emails.map((email) => [email.toLowerCase(), email])).values());
}

export function emailsFixos(): string[] {
  return semRepetir((process.env.ALERTA_EMAILS || '').split(',').map((email) => email.trim()).filter(emailValido));
}

/** Quem recebe os alertas: ALERTA_EMAILS (separados por vírgula) ou, sem ela, o e-mail de login de cada dono da plataforma. */
export async function emailsDosDonos(admin: Admin): Promise<string[]> {
  const fixos = emailsFixos();
  if (fixos.length > 0) return fixos;
  const { data, error } = await admin.from('profissionais').select('user_id').eq('is_super_admin', true);
  if (error) {
    await registrarFalha({ origem: ORIGEM, extra: { etapa: 'destinatarios' } }, error);
    return [];
  }
  const emails = await Promise.all(
    ((data || []) as Array<{ user_id: string | null }>).map(async ({ user_id }) => {
      if (!user_id) return '';
      const { data: conta, error: erroConta } = await admin.auth.admin.getUserById(user_id);
      if (erroConta) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'destinatarios' } }, erroConta);
      return conta?.user?.email || '';
    }),
  );
  return semRepetir(emails.filter(emailValido));
}

/**
 * Abre o alerta e avisa os donos agora. Devolve true quando o e-mail saiu (ou
 * já tinha saído antes para esta chave).
 *
 * Nunca lança: quem chama está no meio de um pagamento ou de uma rotina, e o
 * aviso não pode derrubar o trabalho. O que não sair, o vigia manda depois.
 * `detalhe` não leva nome, telefone nem e-mail de cliente.
 */
export async function alertarDonos(admin: Admin, chave: string, detalhe: string): Promise<boolean> {
  try {
    const agora = new Date().toISOString();
    const texto = detalhe.slice(0, 500);
    const { error } = await admin.from('alertas_operacao')
      .upsert({ chave, detalhe: texto, parado_desde: agora }, { onConflict: 'chave', ignoreDuplicates: true });
    if (error) throw error;

    const pendencia = pendenciaDoEmail();
    const para = pendencia ? [] : await emailsDosDonos(admin);
    if (pendencia || para.length === 0) {
      await registrarFalha({ origem: ORIGEM, extra: { etapa: 'sem_envio', chave } }, new Error(pendencia ? `${pendencia}.` : SEM_DESTINATARIO));
      return false;
    }
    // Reserva antes de enviar: o webhook, a página de retorno e o vigia podem chegar juntos.
    const { data: reservado, error: erroReserva } = await admin.from('alertas_operacao')
      .update({ avisado_em: agora }).eq('chave', chave).is('avisado_em', null).select('chave');
    if (erroReserva) throw erroReserva;
    if (!reservado?.length) return true;

    const origem = origemParaEmail();
    const pronto = ehDeCobranca(chave)
      ? emailAlertaCobranca({ itens: [texto], origem })
      : emailAlertaOperacao({ voltou: false, itens: [texto], origem });
    const envio = await enviarEmail({ para, ...pronto, categoria: 'alerta' });
    if (envio.ok) return true;
    const { error: erroVolta } = await admin.from('alertas_operacao').update({ avisado_em: null }).eq('chave', chave).eq('avisado_em', agora);
    if (erroVolta) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'desfazer', chave } }, erroVolta);
    await registrarFalha({ origem: ORIGEM, extra: { etapa: 'email', chave, status: envio.status ?? 0 } }, new Error(envio.erro));
    return false;
  } catch (erro) {
    await registrarFalha({ origem: ORIGEM, extra: { etapa: 'inesperado', chave } }, erro);
    return false;
  }
}
