import 'server-only';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { emBlocos, lerTudo } from '@/lib/paginar';
import { apagarDoR2, gravarNoR2, lerDoR2, r2Configurado } from '@/lib/r2';
import { registrarFalha } from '@/lib/registro';
import type { createSupabaseAdmin } from '@/lib/supabaseAdmin';

/**
 * Cópia de segurança do banco.
 *
 * O banco tira a fotografia de todas as tabelas de uma vez só
 * (`backup_fotografar`) e guarda em partes. Com o R2 configurado, cada parte
 * sai daqui comprimida para o bucket privado (`backups/<id>/…`) e deixa o
 * banco: a cópia sobrevive a um problema no próprio banco. Sem o R2 ela fica
 * no banco, e o vigia avisa que falta guardar fora.
 *
 * Devolver é recolocar o que está na cópia e não existe mais. Nunca apaga nem
 * altera o que existe: clínica que continuou trabalhando não perde nada. São
 * três passos, porque a função tem 60 segundos e a cópia pode ser grande:
 * `trazerCopia` (do R2 para o banco, em quantas chamadas precisar),
 * `devolverCopia` (a prévia e depois a gravação) e `soltarCopias` (tira do
 * banco o que veio do R2).
 *
 * Os arquivos (fotos, documentos) moram no R2 e não entram aqui.
 */

type Admin = ReturnType<typeof createSupabaseAdmin>;

/** Quantas cópias ficam, e por no máximo 30 dias (é o que dizem os Termos). No banco são menos: cada uma ocupa espaço dele. */
const GUARDA = { r2: 30, banco: 7, manuais: 10 };
const HORA_MS = 3_600_000;
const PRAZO_MS = 30 * 24 * HORA_MS;
/** A cópia automática mais nova que isto é a de hoje. */
const DO_DIA_MS = 20 * HORA_MS;
/** Cópia que parou por falta de tempo continua sendo guardada até aqui; depois sai. */
const RETOMAR_ATE_MS = 72 * HORA_MS;
/** Cópia começada há menos que isto pode ainda estar sendo guardada por quem a pediu. */
const EM_ANDAMENTO_MS = 10 * 60_000;
const PASTA = 'backups/';

export type Copia = {
  id: number; criado_em: string; concluido_em: string | null; tipo: string; observacao: string | null;
  onde: 'banco' | 'r2'; linhas: number | null; tamanho_kb: number | null; erro: string | null;
};
export const CAMPOS_DA_COPIA = 'id, criado_em, concluido_em, tipo, observacao, onde, linhas, tamanho_kb, erro';

type Parte = { id: number; tabela: string; parte: number; linhas: number; chave: string | null; bytes: number | null; sha256: string | null };
const CAMPOS_DA_PARTE = 'id, tabela, parte, linhas, chave, bytes, sha256';

const resumoDe = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const chaveDaParte = (copia: number, p: Pick<Parte, 'tabela' | 'parte'>) => `${PASTA}${copia}/${p.tabela.replace(/[^a-z0-9_.]/gi, '_')}-${p.parte}.json.gz`;

/** O código do Postgres vai junto: é por ele que a rota escolhe a frase. */
function lancar(error: { code?: string; message: string; hint?: string | null }): never {
  throw Object.assign(new Error(error.message), { code: error.code, hint: error.hint });
}
/** Recusa que a pessoa pode ler como está. */
const recusa = (frase: string) => Object.assign(new Error(frase), { code: 'P0001' });

/** Leva para o R2 o que ainda está no banco. Devolve true quando não sobrou nada. */
async function levarParaFora(admin: Admin, copia: number, ate: number): Promise<boolean> {
  for (;;) {
    const { data, error } = await admin.from('backup_partes').select('id, tabela, parte, linhas, dados')
      .eq('backup_id', copia).is('chave', null).order('id').limit(1);
    if (error) lancar(error);
    const p = (data || [])[0] as (Parte & { dados: unknown[] }) | undefined;
    if (!p) return true;
    if (Date.now() >= ate) return false;
    const bytes = gzipSync(Buffer.from(JSON.stringify(p.dados), 'utf8'));
    const chave = chaveDaParte(copia, p);
    // A cópia conta no espaço do projeto, mas não no de nenhuma clínica. O registro vem antes do envio:
    // se parar no meio, `apagarSobras` sabe que o arquivo pode existir.
    const registro = await admin.from('armazenamento_objetos').upsert(
      { caminho: chave, clinica_id: null, bytes: bytes.byteLength, confirmado: true, usuario_id: null, atualizado_em: new Date().toISOString() },
      { onConflict: 'caminho' },
    );
    if (registro.error) lancar(registro.error);
    await gravarNoR2(chave, bytes, 'application/gzip');
    const { data: ficou, error: erro } = await admin.from('backup_partes')
      .update({ chave, bytes: bytes.byteLength, sha256: resumoDe(bytes), dados: null }).eq('id', p.id).select('id');
    if (erro) lancar(erro);
    if (!ficou?.length) throw recusa('Esta cópia foi excluída enquanto era guardada.');
  }
}

type Andamento = { concluida: boolean; falhou: boolean };

/**
 * Termina de guardar uma cópia. Se o armazenamento falhar, fica anotado nela:
 * as linhas continuam inteiras no banco e a próxima passada segue dali.
 */
async function guardar(admin: Admin, id: number, ate: number): Promise<Andamento> {
  try {
    const fora = r2Configurado();
    if (fora && !(await levarParaFora(admin, id, ate))) return { concluida: false, falhou: false };
    const { error } = await admin.from('backups')
      .update({ onde: fora ? 'r2' : 'banco', concluido_em: new Date().toISOString(), erro: null }).eq('id', id);
    if (error) lancar(error);
    return { concluida: true, falhou: false };
  } catch (erro) {
    await registrarFalha({ origem: 'backup', extra: { etapa: 'guardar' } }, erro);
    const { error } = await admin.from('backups').update({ erro: 'Não foi possível guardar a cópia no armazenamento.' }).eq('id', id);
    if (error) await registrarFalha({ origem: 'backup', extra: { etapa: 'anotar' } }, error);
    return { concluida: false, falhou: true };
  }
}

export type ResultadoCopia = Andamento & { id: number; linhas: number; kb: number };

export async function fazerCopia(admin: Admin, d: { tipo: 'automatico' | 'manual'; observacao?: string; ate?: number }): Promise<ResultadoCopia> {
  const ate = d.ate ?? Date.now() + 45_000;
  const { data, error } = await admin.rpc('backup_fotografar', { p_tipo: d.tipo, p_obs: d.observacao ?? null });
  if (error) lancar(error);
  const foto = data as { id: number; linhas: number; kb: number };
  return { id: foto.id, linhas: foto.linhas, kb: foto.kb, ...(await guardar(admin, foto.id, ate)) };
}

async function apagarArquivos(admin: Admin, caminhos: string[]) {
  for (const bloco of emBlocos(caminhos, 10)) {
    await Promise.all(bloco.map((caminho) => apagarDoR2(caminho)));
    const { error } = await admin.from('armazenamento_objetos').delete().in('caminho', bloco);
    if (error) lancar(error);
  }
}

/**
 * Tira a cópia da lista e depois os arquivos dela. Nesta ordem: se o R2 falhar
 * no meio, sobra arquivo para `apagarSobras`, nunca uma cópia furada na lista.
 */
export async function excluirCopia(admin: Admin, id: number): Promise<boolean> {
  const { data, error } = await admin.from('backup_partes').select('chave').eq('backup_id', id).not('chave', 'is', null);
  if (error) lancar(error);
  const saiu = await admin.from('backups').delete().eq('id', id).select('id');
  if (saiu.error) lancar(saiu.error);
  await apagarArquivos(admin, (data || []).map((p) => String(p.chave)))
    .catch((erro) => registrarFalha({ origem: 'backup', extra: { etapa: 'apagar arquivos' } }, erro));
  return (saiu.data?.length ?? 0) > 0;
}

/** Arquivos de cópias que já não existem. */
async function apagarSobras(admin: Admin) {
  const arquivos = await lerTudo<{ caminho: string }>((de, ate) => admin.from('armazenamento_objetos')
    .select('caminho').like('caminho', `${PASTA}%`).order('caminho').range(de, ate));
  const dona = (caminho: string) => Number(caminho.slice(PASTA.length).split('/')[0]);
  const ids = [...new Set(arquivos.map((a) => dona(a.caminho)))].filter(Number.isFinite);
  const existem = new Set<number>();
  for (const bloco of emBlocos(ids, 200)) {
    const { data, error } = await admin.from('backups').select('id').in('id', bloco);
    if (error) lancar(error);
    (data || []).forEach((c) => existem.add(Number(c.id)));
  }
  await apagarArquivos(admin, arquivos.map((a) => a.caminho).filter((c) => !existem.has(dona(c))));
}

/** Apaga o que passou do prazo ou da conta. A mais nova que deu certo nunca sai, mesmo velha. */
async function limparAntigas(admin: Admin, ate: number): Promise<number> {
  const { data, error } = await admin.from('backups').select('id, tipo, onde, criado_em, concluido_em, erro').order('criado_em', { ascending: false }).limit(200);
  if (error) lancar(error);
  const sair: number[] = [];
  const vistas = { manuais: 0, automaticas: 0 };
  for (const c of data || []) {
    const idade = Date.now() - new Date(c.criado_em).getTime();
    if (!c.concluido_em) {
      // Com o armazenamento fora do ar, cada dia deixaria uma cópia inteira no banco: a de hoje toma o lugar da de ontem.
      if (idade > (c.erro ? DO_DIA_MS : RETOMAR_ATE_MS)) sair.push(Number(c.id));
      continue;
    }
    const maisNova = vistas.manuais + vistas.automaticas === 0;
    const manual = c.tipo === 'manual';
    const ordem = manual ? (vistas.manuais += 1) : (vistas.automaticas += 1);
    const limite = manual ? GUARDA.manuais : c.onde === 'r2' ? GUARDA.r2 : GUARDA.banco;
    if (!maisNova && (idade > PRAZO_MS || ordem > limite)) sair.push(Number(c.id));
  }
  let apagadas = 0;
  for (const id of sair) {
    if (Date.now() >= ate) break;
    if (await excluirCopia(admin, id)) apagadas += 1;
  }
  if (Date.now() < ate) await apagarSobras(admin);
  return apagadas;
}

/**
 * Segue guardando as cópias que pararam por falta de tempo, da mais nova para a
 * mais velha. As que falharam só entram na passada do dia, depois que a de hoje
 * saiu: insistir a cada chamada num armazenamento fora do ar encheria o registro.
 */
export async function continuarCopias(admin: Admin, ate: number, d: { comFalha?: boolean } = {}): Promise<{ terminadas: number; pendentes: number }> {
  let pedido = admin.from('backups').select('id').is('concluido_em', null)
    .lt('criado_em', new Date(Date.now() - EM_ANDAMENTO_MS).toISOString()).order('criado_em', { ascending: false }).limit(20);
  if (!d.comFalha) pedido = pedido.is('erro', null);
  const { data, error } = await pedido;
  if (error) lancar(error);
  let terminadas = 0;
  for (const c of data || []) {
    if (Date.now() >= ate) break;
    if ((await guardar(admin, Number(c.id), ate)).concluida) terminadas += 1;
  }
  return { terminadas, pendentes: (data?.length ?? 0) - terminadas };
}

export type ResumoCopia = {
  ja_feita: boolean; concluida: boolean; falhou: boolean; linhas: number; kb: number; fora_do_banco: boolean; apagadas: number; interrompido_por_tempo: boolean;
};

/** A passada do agendador: uma cópia por dia. Se a primeira falhar ou parar no meio, a segunda passada termina. */
export async function copiaDoDia(admin: Admin, ate = Date.now() + 45_000): Promise<{ ok: boolean; resumo: ResumoCopia }> {
  // De quem fechou a aba no meio de uma devolução.
  await soltarCopias(admin);
  const { data, error } = await admin.from('backups').select('id, concluido_em, linhas, tamanho_kb')
    .eq('tipo', 'automatico').gte('criado_em', new Date(Date.now() - DO_DIA_MS).toISOString())
    .order('criado_em', { ascending: false }).limit(1);
  if (error) lancar(error);
  const deHoje = (data || [])[0];
  const resumo: ResumoCopia = { ja_feita: Boolean(deHoje?.concluido_em), concluida: true, falhou: false, linhas: 0, kb: 0, fora_do_banco: r2Configurado(), apagadas: 0, interrompido_por_tempo: false };
  if (deHoje) {
    if (!resumo.ja_feita) Object.assign(resumo, await guardar(admin, Number(deHoje.id), ate));
    resumo.linhas = Number(deHoje.linhas || 0);
    resumo.kb = Number(deHoje.tamanho_kb || 0);
  } else {
    const { linhas, kb, concluida, falhou } = await fazerCopia(admin, { tipo: 'automatico', ate });
    Object.assign(resumo, { linhas, kb, concluida, falhou });
  }
  const outras = resumo.concluida ? await continuarCopias(admin, ate, { comFalha: true }) : { pendentes: 0 };
  resumo.interrompido_por_tempo = !resumo.falhou && (!resumo.concluida || outras.pendentes > 0);
  // Mesmo quando a de hoje não terminou: é a sobra das outras que enche o banco.
  resumo.apagadas = await limparAntigas(admin, ate);
  return { ok: resumo.concluida, resumo };
}

async function partesDe(admin: Admin, id: number): Promise<Parte[]> {
  const partes = await lerTudo<Parte>((de, ate) => admin.from('backup_partes').select(CAMPOS_DA_PARTE).eq('backup_id', id)
    .order('tabela').order('parte').range(de, ate));
  if (!partes.length) throw recusa('Esta cópia não existe mais.');
  return partes;
}

/** A parte como foi guardada (comprimida), depois de conferir que ninguém mexeu nela. */
async function bytesDaParte(admin: Admin, p: Parte): Promise<Uint8Array> {
  if (!p.chave) {
    const { data, error } = await admin.from('backup_partes').select('dados').eq('id', p.id).maybeSingle();
    if (error) lancar(error);
    if (!data) throw recusa('Esta cópia não existe mais.');
    return gzipSync(Buffer.from(JSON.stringify(data.dados ?? []), 'utf8'));
  }
  const lido = await lerDoR2(p.chave);
  const defeito = !lido ? `Falta uma parte desta cópia (${p.tabela}). Use outra cópia.`
    : p.sha256 && resumoDe(lido.bytes) !== p.sha256 ? `Uma parte desta cópia está danificada (${p.tabela}). Use outra cópia.` : null;
  if (!lido || defeito) {
    const erro = recusa(defeito || '');
    await registrarFalha({ origem: 'backup', extra: { etapa: 'ler parte' } }, erro);
    throw erro;
  }
  return lido.bytes;
}
const linhasDaParte = async (admin: Admin, p: Parte) => JSON.parse(gunzipSync(await bytesDaParte(admin, p)).toString('utf8')) as unknown[];

/**
 * Traz do R2 para o banco as partes que faltam, até o tempo acabar. `faltam`
 * diz se é preciso chamar de novo; cada chamada traz pelo menos algumas.
 */
export async function trazerCopia(admin: Admin, id: number, ate = Date.now() + 35_000): Promise<{ total: number; faltam: number }> {
  const total = (await partesDe(admin, id)).length;
  const { data, error } = await admin.from('backup_partes').select(CAMPOS_DA_PARTE).eq('backup_id', id).is('dados', null).order('id');
  if (error) lancar(error);
  const vazias = (data || []) as Parte[];
  let feitas = 0;
  for (const bloco of emBlocos(vazias, 3)) {
    if (feitas > 0 && Date.now() >= ate) break;
    await Promise.all(bloco.map(async (p) => {
      const { error: erro } = await admin.from('backup_partes').update({ dados: await linhasDaParte(admin, p) }).eq('id', p.id);
      if (erro) lancar(erro);
    }));
    feitas += bloco.length;
  }
  return { total, faltam: vazias.length - feitas };
}

/** Tira do banco o que veio do R2 para uma devolução. Sem `id`, de todas as cópias. */
export async function soltarCopias(admin: Admin, id?: number): Promise<void> {
  let pedido = admin.from('backup_partes').update({ dados: null }).not('chave', 'is', null).not('dados', 'is', null);
  if (id != null) pedido = pedido.eq('backup_id', id);
  const { error } = await pedido;
  if (error) lancar(error);
}

export type ResultadoDevolucao = {
  simulacao: boolean;
  total: number;
  tabelas: Record<string, number>;
  /** Falta no banco e não pôde voltar: hoje existe outro igual, ou falta aquilo de que o registro depende. */
  nao_voltaram: Record<string, number>;
  /** Existe hoje, ficou sem a ligação quando o outro foi apagado (o débito, sem o tratamento) e se liga a ele de novo. */
  religados?: Record<string, number>;
  /** Até 500 nomes; o número certo está em `tabelas.pacientes`. */
  pacientes: Array<{ id: string; nome: string }>;
};

/**
 * Recoloca o que está na cópia e não existe mais. `simular` faz a conta e não
 * grava. Recusa (dica `backup_incompleto`) se a cópia não foi trazida inteira.
 */
export async function devolverCopia(admin: Admin, d: { id: number; clinicaId: number | null; pacientes: string[] | null; simular: boolean }): Promise<ResultadoDevolucao> {
  const { data, error } = await admin.rpc('backup_devolver', { p_id: d.id, p_clinica: d.clinicaId, p_pacientes: d.pacientes, p_simular: d.simular });
  if (error) lancar(error);
  return data as ResultadoDevolucao;
}
export const faltaTrazer = (erro: unknown) => (erro as { hint?: unknown } | null)?.hint === 'backup_incompleto';

export async function clinicasDaCopia(admin: Admin, id: number): Promise<Array<{ id: number; nome: string; existe: boolean }>> {
  const linhas: Array<{ id: number; nome: string | null }> = [];
  for (const p of await partesDe(admin, id)) if (p.tabela === 'clinicas') linhas.push(...((await linhasDaParte(admin, p)) as typeof linhas));
  const existem = new Set<number>();
  for (const bloco of emBlocos(linhas.map((l) => l.id), 200)) {
    const { data, error } = await admin.from('clinicas').select('id').in('id', bloco);
    if (error) lancar(error);
    (data || []).forEach((c) => existem.add(Number(c.id)));
  }
  return linhas.map((l) => ({ id: Number(l.id), nome: l.nome || `Clínica ${l.id}`, existe: existem.has(Number(l.id)) })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

/** Para baixar: a lista das partes e, uma por chamada, o conteúdo. A cópia inteira não cabe numa resposta só. */
export async function partesParaBaixar(admin: Admin, id: number): Promise<Array<Pick<Parte, 'id' | 'tabela' | 'linhas'>>> {
  return (await partesDe(admin, id)).map(({ id: parte, tabela, linhas }) => ({ id: parte, tabela, linhas }));
}
export async function parteParaBaixar(admin: Admin, copia: number, parte: number): Promise<Uint8Array> {
  const { data, error } = await admin.from('backup_partes').select(CAMPOS_DA_PARTE).eq('backup_id', copia).eq('id', parte).maybeSingle();
  if (error) lancar(error);
  if (!data) throw recusa('Esta cópia não existe mais.');
  return bytesDaParte(admin, data as Parte);
}
