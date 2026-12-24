import { chamarApi } from '@/lib/apiAutenticada';

/**
 * Cópias de segurança, do lado da tela (Configurações > Backup). Quem faz,
 * guarda e devolve é o servidor (lib/backupServidor.ts); a cópia de todo dia
 * sai pelo agendador, sem depender de alguém com o Ortus aberto.
 */

export type CopiaDeSeguranca = {
  id: number;
  criado_em: string;
  /** null = ainda não terminou de ser guardada. */
  concluido_em: string | null;
  tipo: string;
  observacao: string | null;
  onde: 'banco' | 'r2';
  linhas: number | null;
  tamanho_kb: number | null;
  erro: string | null;
};
export type ClinicaDaCopia = { id: number; nome: string; existe: boolean };
export type Devolucao = {
  total: number;
  tabelas: Record<string, number>;
  /** Falta hoje e não pôde voltar: existe outro igual, ou falta aquilo de que o registro depende. */
  nao_voltaram: Record<string, number>;
  /** Existe hoje, ficou sem a ligação quando o outro foi apagado (o débito, sem o tratamento) e se liga a ele de novo. */
  religados?: Record<string, number>;
  /** Até 500 nomes; o número certo está em `tabelas.pacientes`. */
  pacientes: Array<{ id: string; nome: string }>;
};
type Falha = { ok: false; erro: string; preparar?: boolean };
type Resposta<T> = { ok: true; dados: T } | Falha;
/** Quanto já andou, para a tela mostrar. */
export type Andamento = (feitas: number, total: number) => void;

const SEM_RESPOSTA = 'Não foi possível falar com o servidor agora. Tente de novo.';

async function pedir<T>(caminho: string, corpo?: unknown): Promise<Resposta<T>> {
  const r = await chamarApi<T>(caminho, corpo === undefined ? {} : { metodo: 'POST', corpo });
  return r.ok ? { ok: true, dados: r.dados } : { ok: false, erro: r.dados.error || SEM_RESPOSTA, preparar: (r.dados as { preparar?: boolean }).preparar };
}

export const listarCopias = () => pedir<{ copias: CopiaDeSeguranca[] }>('/api/backup');
export const criarCopia = () => pedir<{ copia: CopiaDeSeguranca | null }>('/api/backup', { acao: 'criar' });
export const excluirCopia = (id: number) => pedir<{ ok: true }>('/api/backup', { acao: 'excluir', id });
export const clinicasDaCopia = (id: number) => pedir<{ clinicas: ClinicaDaCopia[] }>(`/api/backup?clinicas=${id}`);

/** Traz a cópia do armazenamento para o banco, em quantas chamadas precisar. */
async function trazer(id: number, andamento?: Andamento): Promise<Resposta<true>> {
  for (let vez = 0; vez < 300; vez += 1) {
    const r = await pedir<{ total: number; faltam: number }>('/api/backup', { acao: 'preparar', id });
    if (!r.ok) return r;
    if (r.dados.faltam === 0) return { ok: true, dados: true };
    andamento?.(r.dados.total - r.dados.faltam, r.dados.total);
  }
  return { ok: false, erro: 'A cópia não terminou de chegar. Tente de novo.' };
}

/** Com `pacientes`, volta só o que é deles. `simular` conta e não grava. Ao terminar com a cópia, chame `soltarCopia`. */
export async function devolverCopia(
  id: number,
  d: { clinicaId: number | 'todas'; pacientes?: string[]; simular: boolean },
  andamento?: Andamento,
): Promise<Resposta<Devolucao>> {
  const devolver = () => pedir<Devolucao>('/api/backup', { acao: 'devolver', id, clinica_id: d.clinicaId, pacientes: d.pacientes, simular: d.simular });
  let r = await devolver();
  if (!r.ok && r.preparar) {
    const veio = await trazer(id, andamento);
    if (!veio.ok) return veio;
    r = await devolver();
  }
  return r;
}
export const soltarCopia = (id: number) => pedir<{ ok: true }>('/api/backup', { acao: 'soltar', id });

/** Baixa parte por parte e monta um arquivo só no computador. */
export async function baixarCopia(copia: Pick<CopiaDeSeguranca, 'id' | 'criado_em'>, andamento?: Andamento): Promise<Resposta<true>> {
  const lista = await pedir<{ partes: Array<{ id: number; tabela: string }> }>(`/api/backup?partes=${copia.id}`);
  if (!lista.ok) return lista;
  const { partes } = lista.dados;
  const texto = [`{"id":${copia.id},"criado_em":${JSON.stringify(copia.criado_em)},"tabelas":{`];
  let aberta = '';
  for (const [i, p] of partes.entries()) {
    const caminho = `/api/backup?partes=${copia.id}&parte=${p.id}`;
    let linhas = await pedir<unknown[]>(caminho);
    if (!linhas.ok) linhas = await pedir<unknown[]>(caminho); // oscilação da internet no meio de muitas partes
    if (!linhas.ok) return linhas;
    if (!Array.isArray(linhas.dados)) return { ok: false, erro: 'O download parou no meio. Tente de novo.' };
    if (p.tabela !== aberta) texto.push(`${aberta ? '],' : ''}${JSON.stringify(p.tabela)}:[`);
    else if (linhas.dados.length) texto.push(',');
    aberta = p.tabela;
    texto.push(linhas.dados.map((l) => JSON.stringify(l)).join(','));
    andamento?.(i + 1, partes.length);
  }
  texto.push(`${aberta ? ']' : ''}}}`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(texto, { type: 'application/json' }));
  a.download = `ortus_copia_${copia.id}_${copia.criado_em.slice(0, 10)}.json`;
  a.click();
  // O navegador ainda está lendo o endereço quando o clique volta.
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return { ok: true, dados: true };
}
