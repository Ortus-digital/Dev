import { TEMPLATES_COMUNICACAO_PADRAO, type TemplateComunicacao } from '@/lib/configDefaults';

/**
 * Lembrete automático por e-mail e SMS: ligado ou desligado, e com que texto.
 *
 * Cada canal tem um modelo só, o de id fixo. Sem ele (excluído) ou com ele
 * inativo, a clínica não quer o lembrete daquele canal e nada sai: outro
 * modelo nunca entra no lugar, porque os outros são rascunhos para a pessoa
 * completar antes de enviar. A tela e a rotina do servidor usam a mesma regra.
 */

export type CanalLembrete = 'email' | 'sms';

const ID_MODELO: Record<CanalLembrete, string> = { email: 'email_lembrete', sms: 'sms_lembrete' };

export function ehModeloDoLembrete(id: string): boolean {
  return id === ID_MODELO.email || id === ID_MODELO.sms;
}

const doCanal = (modelos: TemplateComunicacao[], canal: CanalLembrete) =>
  modelos.find((m) => m.id === ID_MODELO[canal] && m.canal === canal);

/** O modelo a usar, ou null quando o lembrete deste canal está desligado. */
export function modeloDoLembrete(modelos: TemplateComunicacao[], canal: CanalLembrete): TemplateComunicacao | null {
  const modelo = doCanal(modelos, canal);
  return modelo && modelo.ativo && modelo.corpo.trim() ? modelo : null;
}

/** A lista com o lembrete ligado ou desligado. Ligar depois de excluir o modelo traz o texto padrão de volta. */
export function comLembrete(modelos: TemplateComunicacao[], canal: CanalLembrete, ligado: boolean): TemplateComunicacao[] {
  const atual = doCanal(modelos, canal);
  const padrao = doCanal(TEMPLATES_COMUNICACAO_PADRAO, canal)!;
  if (!atual) {
    // Um modelo com o id reservado mas de outro canal foi trocado à mão: o novo precisa do id, então ele sai.
    return ligado ? [...modelos.filter((m) => m.id !== padrao.id), { ...padrao, ativo: true }] : modelos;
  }
  return modelos.map((m) => (m === atual ? { ...m, ativo: ligado, corpo: ligado && !m.corpo.trim() ? padrao.corpo : m.corpo } : m));
}

/**
 * Marca de lembrete: uma linha de `lembretes_agenda` por consulta e canal.
 *
 * O servidor grava a linha ANTES de enviar, com esta data no lugar da hora do
 * envio, e troca pela hora de verdade quando o envio sai. Se ele parar no meio,
 * a linha que sobrou não conta como lembrete enviado, e a passada seguinte
 * retoma dali.
 */
export const RESERVA_DE_LEMBRETE = '9999-12-31T00:00:00.000Z';

/** O WhatsApp automático avisa no máximo 72 h antes. Marca mais velha que isto é de outra data. */
const MARCA_VALE_MS = 4 * 86_400_000;

/**
 * A marca vale para a consulta que está na agenda? Reserva não vale. Marca feita
 * dias antes também não: a consulta foi remarcada sem internet, onde não há o
 * gatilho do banco que apaga a marca antiga.
 */
export function marcaDeLembreteVale(enviadoEm: string | null | undefined, dataHora: string): boolean {
  const feita = Date.parse(enviadoEm || '');
  const consulta = Date.parse(dataHora);
  return Number.isFinite(feita) && feita < consulta && feita >= consulta - MARCA_VALE_MS;
}
