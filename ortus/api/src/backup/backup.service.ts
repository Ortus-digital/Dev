import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { Injectable } from '@nestjs/common';
import { emBlocos } from '@/lib/paginar';
import { apagarDoR2, gravarNoR2, lerDoR2, r2Configurado } from '../arquivos/r2';
import { BancoService, type Consulta } from '../banco/banco.service';
import { Recusa } from '../comum/erros';
import { RegistroService } from '../comum/registro.service';

/**
 * Cópia de segurança das clínicas, para devolver o que foi apagado.
 *
 * O banco tira a fotografia de todas as tabelas de uma vez só
 * (`backup_fotografar`) e guarda em partes. Com o R2 configurado, cada parte
 * sai daqui comprimida para o bucket privado (`backups/<id>/…`) e deixa o
 * banco: a cópia sobrevive a um problema no próprio banco. Sem o R2 ela fica
 * no banco, e o vigia avisa que falta guardar fora.
 *
 * Devolver é recolocar o que está na cópia e não existe mais. Nunca apaga nem
 * altera o que existe: clínica que continuou trabalhando não perde nada. São
 * três passos, porque a cópia pode ser grande e a tela espera cada um:
 * `trazer` (do R2 para o banco, em quantas chamadas precisar), `devolver` (a
 * prévia e depois a gravação) e `soltar` (tira do banco o que veio do R2).
 *
 * Os arquivos (fotos, documentos) não entram aqui. A cópia do servidor
 * inteiro, para o dia em que o banco se perde, é outra: deploy/copiar-banco.sh.
 */

/** Quantas cópias ficam, e por no máximo 30 dias (é o que dizem os Termos). No banco são menos: cada uma ocupa espaço dele. */
const GUARDA = { r2: 30, banco: 7, manuais: 10, dias: 30 };
/** O prazo que as duas funções do banco dizem ter. Quem o aplica é quem chama: dentro da função já seria tarde. */
const PRAZO_NO_BANCO = '55s';
const PASTA = 'backups/';

const comprimir = promisify(gzip);
const abrir = promisify(gunzip);
const resumoDe = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const naoExisteMais = () => new Recusa(409, 'Esta cópia não existe mais.');

export type Copia = {
  id: number; criado_em: string; concluido_em: string | null; tipo: string; observacao: string | null;
  onde: 'banco' | 'r2'; linhas: number | null; tamanho_kb: number | null; erro: string | null;
};
const CAMPOS_DA_COPIA = 'id, criado_em, concluido_em, tipo, observacao, onde, linhas, tamanho_kb, erro';

type Parte = { id: number; tabela: string; linhas: number; chave: string | null; sha256: string | null };
const CAMPOS_DA_PARTE = 'id, tabela, linhas, chave, sha256';

type Andamento = { concluida: boolean; falhou: boolean };
export type ResumoDaCopia = Andamento & {
  ja_feita: boolean; linhas: number; kb: number; fora_do_banco: boolean; apagadas: number; interrompido_por_tempo: boolean;
};

export type Devolucao = {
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

@Injectable()
export class BackupService {
  constructor(private readonly banco: BancoService, private readonly registro: RegistroService) {}

  listar(): Promise<Copia[]> {
    return this.banco.linhas<Copia>(`SELECT ${CAMPOS_DA_COPIA} FROM backups ORDER BY criado_em DESC LIMIT 60`);
  }

  ler(id: number): Promise<Copia | null> {
    return this.banco.linha<Copia>(`SELECT ${CAMPOS_DA_COPIA} FROM backups WHERE id = $1`, [id]);
  }

  // ------------------------------------------------------------ tirar e guardar

  /** Tira uma cópia e guarda. Se não couber em `ate`, ela fica aberta (sem `concluido_em`) e a próxima passada termina. */
  async tirar(tipo: 'automatico' | 'manual', observacao: string | null, ate = Date.now() + 45_000): Promise<Andamento & { id: number; linhas: number; kb: number }> {
    const foto = await this.comPrazoNoBanco(async (db) => (
      await db.valor<{ id: number; linhas: number; kb: number }>('SELECT backup_fotografar($1, $2)', [tipo, observacao])
    )!, 'REPEATABLE READ'); // todas as tabelas no mesmo instante
    return { id: foto.id, linhas: foto.linhas, kb: foto.kb, ...(await this.guardar(foto.id, ate)) };
  }

  private comPrazoNoBanco<T>(fn: (db: Consulta) => Promise<T>, isolamento: 'READ COMMITTED' | 'REPEATABLE READ' = 'READ COMMITTED'): Promise<T> {
    return this.banco.transacao(async (db) => {
      await db.executar(`SET TRANSACTION ISOLATION LEVEL ${isolamento}`);
      await db.executar(`SET LOCAL statement_timeout = '${PRAZO_NO_BANCO}'`);
      return fn(db);
    });
  }

  /**
   * Termina de guardar uma cópia. Só quando nada mais falta ela é dada como
   * feita. Se o armazenamento falhar, fica anotado nela: as linhas continuam
   * inteiras no banco e a próxima passada segue dali.
   */
  private async guardar(id: number, ate: number): Promise<Andamento> {
    try {
      const fora = r2Configurado();
      if (fora && !(await this.levarParaFora(id, ate))) return { concluida: false, falhou: false };
      await this.banco.executar(
        'UPDATE backups SET onde = $2, concluido_em = now(), erro = NULL WHERE id = $1', [id, fora ? 'r2' : 'banco'],
      );
      return { concluida: true, falhou: false };
    } catch (erro) {
      await this.registro.falha({ origem: 'backup', extra: { etapa: 'guardar' } }, erro);
      await this.banco.executar('UPDATE backups SET erro = $2 WHERE id = $1', [id, 'Não foi possível guardar a cópia no armazenamento.'])
        .catch((outro) => this.registro.falha({ origem: 'backup', extra: { etapa: 'anotar' } }, outro));
      return { concluida: false, falhou: true };
    }
  }

  /** Leva para o R2 o que ainda está no banco, uma parte por vez. Devolve true quando não sobrou nada. */
  private async levarParaFora(copia: number, ate: number): Promise<boolean> {
    for (;;) {
      // Como texto: abrir e fechar o JSON aqui mudaria os números grandes.
      const parte = await this.banco.linha<{ id: number; tabela: string; parte: number; dados: string }>(
        `SELECT id, tabela, parte, dados::text AS dados
           FROM backup_partes
          WHERE backup_id = $1 AND chave IS NULL
          ORDER BY id
          LIMIT 1`,
        [copia],
      );
      if (!parte) return true;
      if (Date.now() >= ate) return false;
      const bytes = await comprimir(parte.dados);
      const chave = `${PASTA}${copia}/${parte.tabela.replace(/[^a-z0-9_.]/gi, '_')}-${parte.parte}.json.gz`;
      // A cópia conta no espaço do projeto, mas não no de nenhuma clínica. O registro vem antes do envio: se parar no
      // meio, `apagarSobras` sabe que o arquivo pode existir.
      await this.banco.executar(
        `INSERT INTO armazenamento_objetos (caminho, clinica_id, bytes, confirmado, atualizado_em)
         VALUES ($1, NULL, $2, true, now())
         ON CONFLICT (caminho) DO UPDATE SET bytes = EXCLUDED.bytes, confirmado = true, atualizado_em = now()`,
        [chave, bytes.byteLength],
      );
      await gravarNoR2(chave, bytes, 'application/gzip');
      const ficou = await this.banco.executar(
        'UPDATE backup_partes SET chave = $2, bytes = $3, sha256 = $4, dados = NULL WHERE id = $1',
        [parte.id, chave, bytes.byteLength, resumoDe(bytes)],
      );
      if (!ficou) throw new Recusa(409, 'Esta cópia foi excluída enquanto era guardada.');
    }
  }

  // ------------------------------------------------------------ rotina do dia

  /** A passada do agendador: uma cópia por dia. Se a primeira falhar ou parar no meio, a segunda passada termina. */
  async copiaDoDia(ate = Date.now() + 45_000): Promise<{ ok: boolean; resumo: ResumoDaCopia }> {
    // De quem fechou a aba no meio de uma devolução.
    await this.soltar();
    const deHoje = await this.banco.linha<{ id: number; pronta: boolean; linhas: number | null; kb: number | null }>(
      `SELECT id, concluido_em IS NOT NULL AS pronta, linhas, tamanho_kb AS kb
         FROM backups
        WHERE tipo = 'automatico' AND criado_em > now() - interval '20 hours'
        ORDER BY criado_em DESC
        LIMIT 1`,
    );
    const feita = deHoje
      ? { linhas: deHoje.linhas ?? 0, kb: deHoje.kb ?? 0, ...(deHoje.pronta ? { concluida: true, falhou: false } : await this.guardar(deHoje.id, ate)) }
      : await this.tirar('automatico', null, ate);
    const { pendentes } = feita.concluida ? await this.continuarCopias(ate, { comFalha: true }) : { pendentes: 0 };
    // Mesmo quando a de hoje não terminou: é a sobra das outras que enche o banco. Se a faxina falhar, a passada conta
    // como ruim, mas o que aconteceu com a cópia de hoje continua dito.
    let limpou = true;
    const apagadas = await this.limparAntigas(ate).catch(async (erro) => {
      limpou = false;
      await this.registro.falha({ origem: 'backup', extra: { etapa: 'limpar antigas' } }, erro);
      return 0;
    });
    return {
      ok: feita.concluida && limpou,
      resumo: {
        ja_feita: deHoje?.pronta === true,
        concluida: feita.concluida,
        falhou: feita.falhou,
        linhas: feita.linhas,
        kb: feita.kb,
        fora_do_banco: r2Configurado(),
        apagadas,
        interrompido_por_tempo: !feita.falhou && (!feita.concluida || pendentes > 0),
      },
    };
  }

  /**
   * Segue guardando as cópias que pararam por falta de tempo, da mais nova para
   * a mais velha. As que falharam só entram na passada do dia, depois que a de
   * hoje saiu: insistir a cada chamada num armazenamento fora do ar encheria o
   * registro.
   */
  async continuarCopias(ate: number, { comFalha = false } = {}): Promise<{ terminadas: number; pendentes: number }> {
    const abertas = await this.banco.linhas<{ id: number }>(
      // Começada há menos de 10 minutos, pode ainda estar sendo guardada por quem a pediu.
      `SELECT id
         FROM backups
        WHERE concluido_em IS NULL AND criado_em < now() - interval '10 minutes' AND ($1 OR erro IS NULL)
        ORDER BY criado_em DESC
        LIMIT 20`,
      [comFalha],
    );
    let terminadas = 0;
    for (const { id } of abertas) {
      if (Date.now() >= ate) break;
      if ((await this.guardar(id, ate)).concluida) terminadas += 1;
    }
    return { terminadas, pendentes: abertas.length - terminadas };
  }

  /** Apaga o que passou do prazo ou da conta. A mais nova que deu certo nunca sai, mesmo velha. */
  private async limparAntigas(ate: number): Promise<number> {
    const sair = await this.banco.linhas<{ id: number }>(
      `WITH prontas AS (
         SELECT id, criado_em,
                row_number() OVER (ORDER BY criado_em DESC) AS geral,
                row_number() OVER (PARTITION BY tipo = 'manual' ORDER BY criado_em DESC) AS ordem,
                CASE WHEN tipo = 'manual' THEN $1::int WHEN onde = 'r2' THEN $2::int ELSE $3::int END AS limite
           FROM backups
          WHERE concluido_em IS NOT NULL
       )
       SELECT id FROM prontas
        WHERE geral > 1 AND (ordem > limite OR criado_em < now() - make_interval(days => $4))
       UNION ALL
       -- A que parou por falta de tempo espera três dias. A que falhou sai com a do dia seguinte: com o armazenamento
       -- fora do ar, cada dia deixaria uma cópia inteira no banco.
       SELECT id FROM backups
        WHERE concluido_em IS NULL
          AND criado_em < now() - CASE WHEN erro IS NULL THEN interval '72 hours' ELSE interval '20 hours' END`,
      [GUARDA.manuais, GUARDA.r2, GUARDA.banco, GUARDA.dias],
    );
    let apagadas = 0;
    for (const { id } of sair) {
      if (Date.now() >= ate) break;
      if (await this.excluir(id)) apagadas += 1;
    }
    if (Date.now() < ate) await this.apagarSobras();
    return apagadas;
  }

  /**
   * Tira a cópia da lista e depois os arquivos dela. Nesta ordem: se o R2 falhar
   * no meio, sobra arquivo para `apagarSobras`, nunca uma cópia furada na lista.
   */
  async excluir(id: number): Promise<boolean> {
    const partes = await this.banco.linhas<{ chave: string }>('SELECT chave FROM backup_partes WHERE backup_id = $1 AND chave IS NOT NULL', [id]);
    const saiu = await this.banco.executar('DELETE FROM backups WHERE id = $1', [id]);
    await this.apagarArquivos(partes.map((parte) => parte.chave))
      .catch((erro) => this.registro.falha({ origem: 'backup', extra: { etapa: 'apagar arquivos' } }, erro));
    return saiu > 0;
  }

  /** Arquivos de cópias que já não existem. */
  private async apagarSobras(): Promise<void> {
    const sobras = await this.banco.linhas<{ caminho: string }>(
      `SELECT o.caminho
         FROM armazenamento_objetos o
        WHERE o.caminho LIKE 'backups/%'
          AND NOT EXISTS (SELECT 1 FROM backups b WHERE b.id::text = split_part(o.caminho, '/', 2))`,
    );
    await this.apagarArquivos(sobras.map((sobra) => sobra.caminho));
  }

  private async apagarArquivos(caminhos: string[]): Promise<void> {
    for (const bloco of emBlocos(caminhos, 10)) {
      await Promise.all(bloco.map(apagarDoR2));
      await this.banco.executar('DELETE FROM armazenamento_objetos WHERE caminho = ANY ($1)', [bloco]);
    }
  }

  // ------------------------------------------------------------ devolver

  /**
   * Traz do R2 para o banco as partes que faltam, até o tempo acabar. `faltam`
   * diz se é preciso chamar de novo; cada chamada traz pelo menos algumas.
   */
  async trazer(id: number, ate = Date.now() + 35_000): Promise<{ total: number; faltam: number }> {
    const total = (await this.partes(id)).length;
    const vazias = await this.banco.linhas<Parte>(`SELECT ${CAMPOS_DA_PARTE} FROM backup_partes WHERE backup_id = $1 AND dados IS NULL ORDER BY id`, [id]);
    let feitas = 0;
    for (const bloco of emBlocos(vazias, 3)) {
      if (feitas > 0 && Date.now() >= ate) break;
      await Promise.all(bloco.map(async (parte) => {
        await this.banco.executar('UPDATE backup_partes SET dados = $2 WHERE id = $1', [parte.id, await this.textoDaParte(parte)]);
      }));
      feitas += bloco.length;
    }
    return { total, faltam: vazias.length - feitas };
  }

  /**
   * Recoloca o que está na cópia e não existe mais. `simular` faz a conta e não
   * grava. O banco recusa (dica `backup_incompleto`) se a cópia não foi trazida
   * inteira.
   */
  devolver(d: { id: number; clinicaId: number | null; pacientes: string[] | null; simular: boolean }): Promise<Devolucao> {
    return this.comPrazoNoBanco(async (db) => (
      await db.valor<Devolucao>('SELECT backup_devolver($1, $2, $3, $4)', [d.id, d.clinicaId, d.pacientes, d.simular])
    )!);
  }

  /** Tira do banco o que veio do R2 para uma devolução. Sem `id`, de todas as cópias. */
  async soltar(id: number | null = null): Promise<void> {
    await this.banco.executar(
      `UPDATE backup_partes SET dados = NULL
        WHERE chave IS NOT NULL AND dados IS NOT NULL AND ($1::bigint IS NULL OR backup_id = $1)`,
      [id],
    );
  }

  /** As clínicas que estão na cópia, e se ainda existem. */
  async clinicas(id: number): Promise<Array<{ id: number; nome: string; existe: boolean }>> {
    const naCopia: Array<{ id: number; nome: string | null }> = [];
    for (const parte of await this.partes(id)) {
      if (parte.tabela === 'clinicas') naCopia.push(...(JSON.parse(await this.textoDaParte(parte)) as typeof naCopia));
    }
    const existem = new Set((await this.banco.linhas<{ id: number }>('SELECT id FROM clinicas WHERE id = ANY ($1)', [naCopia.map((c) => c.id)])).map((c) => c.id));
    return naCopia
      .map((c) => ({ id: Number(c.id), nome: c.nome || `Clínica ${c.id}`, existe: existem.has(Number(c.id)) }))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }

  // ------------------------------------------------------------ baixar

  /** A lista das partes; o conteúdo sai uma por chamada (`baixarParte`): inteira, a cópia não caberia numa resposta. */
  async partesParaBaixar(id: number): Promise<Array<Pick<Parte, 'id' | 'tabela' | 'linhas'>>> {
    return (await this.partes(id)).map(({ id: parte, tabela, linhas }) => ({ id: parte, tabela, linhas }));
  }

  /** JSON comprimido (gzip). */
  async baixarParte(copia: number, id: number): Promise<Uint8Array> {
    const parte = await this.banco.linha<Parte>(`SELECT ${CAMPOS_DA_PARTE} FROM backup_partes WHERE backup_id = $1 AND id = $2`, [copia, id]);
    if (!parte) throw naoExisteMais();
    return this.bytesDaParte(parte);
  }

  // ------------------------------------------------------------ as partes

  private async partes(id: number): Promise<Parte[]> {
    const partes = await this.banco.linhas<Parte>(`SELECT ${CAMPOS_DA_PARTE} FROM backup_partes WHERE backup_id = $1 ORDER BY tabela, parte`, [id]);
    if (!partes.length) throw naoExisteMais();
    return partes;
  }

  /** A parte como foi guardada (comprimida), depois de conferir que ninguém mexeu nela. */
  private async bytesDaParte(parte: Parte): Promise<Uint8Array> {
    if (!parte.chave) {
      const dados = await this.banco.valor<string>('SELECT dados::text FROM backup_partes WHERE id = $1', [parte.id]);
      if (dados === null) throw naoExisteMais();
      return comprimir(dados);
    }
    const lido = await lerDoR2(parte.chave);
    if (lido && (!parte.sha256 || resumoDe(lido.bytes) === parte.sha256)) return lido.bytes;
    const defeito = new Recusa(409, lido
      ? `Uma parte desta cópia está danificada (${parte.tabela}). Use outra cópia.`
      : `Falta uma parte desta cópia (${parte.tabela}). Use outra cópia.`);
    await this.registro.falha({ origem: 'backup', extra: { etapa: 'ler parte' } }, defeito);
    throw defeito;
  }

  private async textoDaParte(parte: Parte): Promise<string> {
    return (await abrir(await this.bytesDaParte(parte))).toString('utf8');
  }
}
