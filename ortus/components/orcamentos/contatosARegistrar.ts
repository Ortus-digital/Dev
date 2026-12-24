/**
 * A conversa do WhatsApp abre no lugar da tela em que a pessoa estava, e o registro do contato só pode ser escrito
 * depois dela. O que falta registrar fica guardado nesta aba do navegador (some ao sair da conta) até a pessoa voltar.
 */
import type { MotivoContato } from '@/lib/orcamentos';

export type ContatoARegistrar = {
  pacienteId: string;
  pacienteNome: string | null;
  clinicaId: number;
  orcamentoId: string | null;
  motivo: MotivoContato;
  /** Quando a conversa foi aberta (milissegundos). */
  em: number;
};

const CHAVE = 'ortus:orcamentos:contatos-a-registrar';
/** Depois disto a conversa já é assunto velho, e a pergunta só atrapalharia. */
const VALE_POR_MS = 12 * 60 * 60 * 1000;

const mesmo = (a: ContatoARegistrar, b: Omit<ContatoARegistrar, 'em'>) => a.pacienteId === b.pacienteId && a.orcamentoId === b.orcamentoId && a.motivo === b.motivo;

function ler(): ContatoARegistrar[] {
  try {
    const lista = JSON.parse(sessionStorage.getItem(CHAVE) || '[]') as ContatoARegistrar[];
    return Array.isArray(lista) ? lista.filter((c) => c?.pacienteId && Date.now() - c.em < VALE_POR_MS) : [];
  } catch {
    return [];
  }
}

function gravar(lista: ContatoARegistrar[]) {
  try {
    if (lista.length > 0) sessionStorage.setItem(CHAVE, JSON.stringify(lista));
    else sessionStorage.removeItem(CHAVE);
  } catch { /* armazenamento bloqueado: a pessoa registra à mão */ }
}

export function guardarContato(contato: Omit<ContatoARegistrar, 'em'>) {
  gravar([...ler().filter((c) => !mesmo(c, contato)), { ...contato, em: Date.now() }]);
}

/** O mais antigo que falta registrar, de qualquer paciente ou só deste. */
export function contatoARegistrar(pacienteId?: string): ContatoARegistrar | null {
  return ler().find((c) => !pacienteId || c.pacienteId === pacienteId) ?? null;
}

export function esquecerContato(contato: ContatoARegistrar) {
  gravar(ler().filter((c) => !mesmo(c, contato)));
}
