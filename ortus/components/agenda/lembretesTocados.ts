/**
 * Lembretes em que a pessoa tocou (WhatsApp, e-mail ou SMS) e ainda não disse se mandou. Abrir a conversa não é mandar:
 * até a resposta, a consulta continua na lista e o envio automático continua valendo para ela.
 *
 * Fica no navegador porque o toque leva a outra tela, ou a outro programa, e a pergunta tem de estar lá na volta.
 * Guarda só o número e a hora da consulta, e separado por pessoa: o computador da recepção é de todos.
 */
export type CanalDoLembrete = 'whatsapp' | 'email' | 'sms';

/** `consulta` é a hora marcada quando a pessoa tocou: remarcada, ela precisa de outro lembrete, e a pergunta antiga não vale. */
export type LembreteTocado = { canal: CanalDoLembrete; consulta: string };
export type LembretesTocados = Record<string, LembreteTocado>;

const chave = (pessoa: string) => `ortus:lembretes-tocados:${pessoa}`;

/** Os que ainda esperam resposta. Consulta que já passou sai sozinha. */
export function lerTocados(pessoa: string, agora = Date.now()): LembretesTocados {
  try {
    const guardados = JSON.parse(localStorage.getItem(chave(pessoa)) || '{}') as Record<string, Partial<LembreteTocado> | null>;
    return Object.fromEntries(Object.entries(guardados).filter(([, t]) => Date.parse(t?.consulta || '') > agora)) as LembretesTocados;
  } catch {
    return {};
  }
}

/** Anota o toque, ou esquece dele (`null`). Devolve como ficou. */
export function anotarToque(pessoa: string, consultaId: number | string, toque: LembreteTocado | null): LembretesTocados {
  const tocados = lerTocados(pessoa);
  if (toque) tocados[String(consultaId)] = toque;
  else delete tocados[String(consultaId)];
  try {
    if (Object.keys(tocados).length > 0) localStorage.setItem(chave(pessoa), JSON.stringify(tocados));
    else localStorage.removeItem(chave(pessoa));
  } catch { /* navegador sem armazenamento: a pergunta vale enquanto a tela estiver aberta */ }
  return tocados;
}

/** Por onde a pessoa abriu a conversa desta consulta sem dizer ainda se mandou. */
export function canalTocado(tocados: LembretesTocados, consulta: { id: number | string; data_hora: string }): CanalDoLembrete | null {
  const toque = tocados[String(consulta.id)];
  return toque && Date.parse(toque.consulta) === Date.parse(consulta.data_hora) ? toque.canal : null;
}
