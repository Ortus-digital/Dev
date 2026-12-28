import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { BYTES_INSPECAO, tipoPorExtensao } from '@/lib/assinaturaArquivo';
import { ehCaminhoPublico, regraDoCaminho } from '@/lib/caminhosArquivo';
import { Recusa } from '../comum/erros';
import { conteudoServe, PASTA_DE_ESPERA, podeTrocar, type Armazem } from './armazem';

/** Quanto tempo o endereço de envio espera o arquivo começar a chegar. */
const VALE_SEGUNDOS = 60;
/** O banco grava no mesmo disco: o último giga é dele. Sem isso, um envio pararia todas as clínicas. */
const SOBRA_NO_DISCO = 1024 * 1024 * 1024;

const SEM_PASTA = 'O armazenamento de arquivos ainda não foi configurado neste servidor. Avise o suporte.';
const SEM_ESPACO = 'O armazenamento do servidor está cheio. Avise o suporte.';
const VENCEU = 'Este endereço de envio não vale mais. Tente de novo.';
const PAROU = 'O envio parou no meio. Tente de novo.';
/** A internet de quem envia caiu, ou o provisório saiu junto com um envio abandonado. Não é defeito do servidor. */
const ENVIO_INTERROMPIDO = ['ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE', 'ENOENT'];

/** O que um endereço de envio autoriza. */
type Licenca = { espera: string; tipo: string; tamanho: number };

const codigoDe = (erro: unknown): string => String((erro as NodeJS.ErrnoException | null)?.code ?? '');

/** `null` quando dá um destes erros, que aqui são resposta esperada ("não existe"). Outro erro sobe. */
const ouNada = <T>(acao: Promise<T>, ...codigos: string[]): Promise<T | null> => acao.catch((erro) => {
  if (codigos.includes(codigoDe(erro))) return null;
  throw erro;
});
const deuCerto = async (acao: Promise<unknown>, codigo: string): Promise<boolean> => (await ouNada(acao.then(() => true), codigo)) === true;

/**
 * Os arquivos numa pasta deste servidor (ORTUS_ARQUIVOS_PASTA), para quando não
 * há R2. O caminho dentro dela é o mesmo que o banco conhece.
 *
 * Três regras:
 *  - só chega ao disco caminho num dos formatos de lib/caminhosArquivo.ts, com
 *    o destino conferido: dentro da pasta, e sem atalho em nenhum degrau;
 *  - o arquivo é gravado com outro nome e só troca de nome inteiro, já no
 *    disco: queda de energia ou de internet não deixa arquivo pela metade;
 *  - o navegador só entrega o que a API autorizou antes: o endereço de envio
 *    leva uma assinatura que prende método, caminho, tipo, tamanho e prazo.
 */
export class Disco implements Armazem {
  readonly modo = 'disco';

  /** Chave só para isto, tirada do segredo do login: a assinatura daqui não serve para mais nada. */
  private readonly chave: Buffer;

  /** Os envios chegando agora, pelo endereço. */
  private readonly chegando = new Map<string, Readable>();

  constructor(private readonly pasta: string, segredo: string) {
    this.chave = createHmac('sha256', segredo).update('ortus: endereço de envio de arquivo').digest();
  }

  // ------------------------------------------------------------ envio

  async enderecoDeEnvio(espera: string, tipo: string, tamanho: number, origem: string): Promise<string> {
    const { bavail, bsize } = await fs.statfs(await this.raiz());
    if (bavail * bsize < tamanho + SOBRA_NO_DISCO) throw new Recusa(507, SEM_ESPACO);
    const vence = Math.floor(Date.now() / 1000) + VALE_SEGUNDOS;
    const assinatura = this.assinar({ espera, tipo, tamanho }, vence).toString('base64url');
    return `${origem}/api/armazenamento/envio?${new URLSearchParams({ caminho: espera, tipo, tamanho: String(tamanho), vence: String(vence), assinatura })}`;
  }

  private assinar({ espera, tipo, tamanho }: Licenca, vence: number): Buffer {
    return createHmac('sha256', this.chave).update(JSON.stringify(['PUT', espera, tipo, tamanho, vence])).digest();
  }

  /** O que o endereço autoriza. Só vale o que este servidor assinou, sem mudar nada, e ainda no prazo. */
  private licencaDe(busca: Record<string, unknown>): Licenca {
    const texto = (nome: string) => (typeof busca[nome] === 'string' ? busca[nome] : '');
    const licenca = { espera: texto('caminho'), tipo: texto('tipo'), tamanho: Number(texto('tamanho')) };
    const vence = Number(texto('vence'));
    const recebida = Buffer.from(texto('assinatura'), 'base64url');
    const esperada = this.assinar(licenca, vence);
    const confere = recebida.length === esperada.length && timingSafeEqual(recebida, esperada);
    if (!confere || vence * 1000 < Date.now()) throw new Recusa(403, VENCEU);
    return licenca;
  }

  /** O arquivo chegando no endereço de envio. Vai para a área de espera sem passar inteiro pela memória. */
  async receber(busca: Record<string, unknown>, cabecalhos: { tipo?: string; tamanho?: string }, chegada: Readable): Promise<void> {
    const { espera, tipo, tamanho } = this.licencaDe(busca);
    if ((cabecalhos.tipo || '').toLowerCase() !== tipo) throw new Recusa(400, 'O arquivo não é do tipo informado.');
    if (cabecalhos.tamanho !== undefined && Number(cabecalhos.tamanho) !== tamanho) throw new Recusa(400, 'O arquivo não tem o tamanho informado.');

    const alvo = await this.destino(espera);
    const provisorio = this.provisorioDe(alvo);
    const arquivo = await fs.open(provisorio, 'wx', 0o600);
    // Um por vez em cada endereço, e vale o mais novo: o anterior pode estar preso numa internet que caiu, e muitos
    // juntos encheriam o disco com um endereço só.
    this.chegando.get(espera)?.destroy();
    this.chegando.set(espera, chegada);
    try {
      let chegou = 0;
      // A chegada não é destruída numa recusa: a resposta sai pela mesma conexão.
      for await (const pedaco of chegada.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        chegou += pedaco.length;
        if (chegou > tamanho) throw new Recusa(413, 'O arquivo enviado é maior que o permitido.');
        await arquivo.appendFile(pedaco);
      }
      if (chegou !== tamanho) throw new Recusa(400, PAROU);
      await arquivo.sync();
      await arquivo.close();
      await fs.rename(provisorio, alvo);
    } catch (erro) {
      await arquivo.close().catch(() => undefined);
      await fs.rm(provisorio, { force: true }).catch(() => undefined);
      if (codigoDe(erro) === 'ENOSPC') throw new Recusa(507, SEM_ESPACO);
      throw ENVIO_INTERROMPIDO.includes(codigoDe(erro)) ? new Recusa(400, PAROU) : erro;
    } finally {
      if (this.chegando.get(espera) === chegada) this.chegando.delete(espera);
    }
  }

  async assentar(espera: string, caminho: string, maximo: number): ReturnType<Armazem['assentar']> {
    const chegado = await this.achar(espera);
    if (!chegado) return { defeito: 'ausente' };
    // Sai da espera com um nome que só este pedido conhece: o endereço de envio ainda vale, e um segundo envio não pode
    // trocar o arquivo entre a conferência e o lugar definitivo.
    const conferido = this.provisorioDe(chegado);
    if (!(await deuCerto(fs.rename(chegado, conferido), 'ENOENT'))) return { defeito: 'ausente' };
    try {
      const { tamanho, inicio } = await this.olhar(conferido);
      if (tamanho > maximo) return { defeito: 'grande' };
      if (!conteudoServe(caminho, inicio, tipoPorExtensao(caminho))) return { defeito: 'conteudo' };
      const alvo = await this.destino(caminho);
      if (podeTrocar(caminho)) await fs.rename(conferido, alvo);
      // `link` não passa por cima do que já existe, nem se dois envios confirmarem no mesmo instante.
      else if (!(await deuCerto(fs.link(conferido, alvo), 'EEXIST'))) return { defeito: 'existe' };
      await this.firmar(path.dirname(alvo));
      return { bytes: tamanho };
    } finally {
      await fs.rm(conferido, { force: true });
    }
  }

  // ------------------------------------------------------------ leitura e exclusão

  async abrir(caminho: string): ReturnType<Armazem['abrir']> {
    const alvo = await this.achar(caminho);
    if (!alvo) return null;
    // O_NOFOLLOW só não existe no Windows, onde a API roda em desenvolvimento.
    const arquivo = await ouNada(fs.open(alvo, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)), 'ENOENT', 'ELOOP');
    if (!arquivo) return null;
    const { size } = await arquivo.stat();
    return { fluxo: arquivo.createReadStream(), tamanho: size, tipo: tipoPorExtensao(caminho) };
  }

  async existe(caminho: string): Promise<boolean> {
    return (await this.achar(caminho)) !== null;
  }

  async apagar(caminho: string): Promise<void> {
    const pasta = await this.pastaDe(caminho);
    if (!pasta) return;
    const nome = this.nomeNaPasta(caminho);
    // Envio que parou no meio porque a API reiniciou deixa o provisório para trás.
    const provisorios = caminho.startsWith(PASTA_DE_ESPERA) ? (await fs.readdir(pasta)).filter((n) => n.startsWith(`${nome}.`)) : [];
    for (const n of [nome, ...provisorios]) await fs.rm(path.join(pasta, n), { force: true });
  }

  // ------------------------------------------------------------ do caminho ao disco

  /** A pasta configurada, no endereço de verdade. Endereço pela metade é recusado: dependeria de onde a API foi ligada. */
  private async raiz(): Promise<string> {
    if (!path.isAbsolute(this.pasta)) throw new Recusa(503, SEM_PASTA);
    const pronta = await ouNada(fs.realpath(this.pasta), 'ENOENT');
    if (pronta) return pronta;
    await fs.mkdir(this.pasta, { recursive: true, mode: 0o700 });
    return fs.realpath(this.pasta);
  }

  /**
   * A pasta em que o arquivo mora, degrau por degrau a partir da raiz. Nenhum
   * degrau pode ser atalho (link simbólico): levaria para fora sem o caminho
   * mostrar. `null` = ela não existe, e `criar` não foi pedido.
   */
  private async pastaDe(caminho: string, { criar = false } = {}): Promise<string | null> {
    const deEspera = /^envios\/[0-9a-f-]{36}\/(.+)$/.exec(caminho);
    if (!regraDoCaminho(deEspera ? deEspera[1] : caminho) && !ehCaminhoPublico(caminho)) throw new Error('Caminho de arquivo fora dos formatos conhecidos.');
    const raiz = await this.raiz();
    let pasta = raiz;
    for (const degrau of deEspera ? ['envios'] : caminho.split('/').slice(0, -1)) {
      pasta = path.join(pasta, degrau);
      if (criar) await ouNada(fs.mkdir(pasta, { mode: 0o700 }), 'EEXIST');
      const encontrado = await ouNada(fs.lstat(pasta), 'ENOENT');
      if (!encontrado) return null;
      if (!encontrado.isDirectory()) throw new Error('Há um atalho ou um arquivo no lugar de uma pasta do armazenamento.');
    }
    if (!pasta.startsWith(raiz + path.sep)) throw new Error('Caminho de arquivo fora da pasta do armazenamento.');
    return pasta;
  }

  /** Na área de espera o nome é um resumo do caminho: não há subpasta para criar nem para limpar depois. */
  private nomeNaPasta(caminho: string): string {
    return caminho.startsWith(PASTA_DE_ESPERA) ? createHash('sha256').update(caminho).digest('hex') : path.posix.basename(caminho);
  }

  /** O endereço de um arquivo que existe. Um atalho com o nome dele não conta. */
  private async achar(caminho: string): Promise<string | null> {
    const pasta = await this.pastaDe(caminho);
    if (!pasta) return null;
    const alvo = path.join(pasta, this.nomeNaPasta(caminho));
    return (await ouNada(fs.lstat(alvo), 'ENOENT'))?.isFile() ? alvo : null;
  }

  /** O endereço em que ele vai ser gravado, com as pastas já criadas. */
  private async destino(caminho: string): Promise<string> {
    return path.join((await this.pastaDe(caminho, { criar: true }))!, this.nomeNaPasta(caminho));
  }

  private provisorioDe(alvo: string): string {
    return `${alvo}.${randomBytes(8).toString('hex')}.parcial`;
  }

  private async olhar(alvo: string): Promise<{ tamanho: number; inicio: Uint8Array }> {
    const arquivo = await fs.open(alvo, 'r');
    try {
      const { size } = await arquivo.stat();
      const inicio = Buffer.alloc(Math.min(size, BYTES_INSPECAO));
      await arquivo.read(inicio, 0, inicio.length, 0);
      return { tamanho: size, inicio };
    } finally {
      await arquivo.close();
    }
  }

  /** O nome novo também tem de sobreviver a uma queda de energia. */
  private async firmar(pasta: string): Promise<void> {
    if (process.platform === 'win32') return; // o Windows não tem isto para pasta
    const aberta = await fs.open(pasta, 'r');
    try {
      await aberta.sync();
    } finally {
      await aberta.close();
    }
  }
}
