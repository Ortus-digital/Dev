import { Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { extensaoConfere } from '@/lib/assinaturaArquivo';
import {
  CAMINHO_AVATAR,
  CAMINHO_CLINICA,
  CAMINHO_FOTO_PACIENTE,
  CAMINHO_PACIENTE,
  ehCaminhoClinica,
  ehCaminhoPublico,
  regraDoCaminho,
  tipoSeguroParaServir,
  urlProxyPublica,
} from '@/lib/caminhosArquivo';
import { BancoService } from '../banco/banco.service';
import { ChamadorService, ehSuperAdmin, type Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { EscritaService } from '../comum/escrita.service';
import { RegistroService } from '../comum/registro.service';
import { caminhoDeEspera, podeTrocar, type Armazem, type Arquivo, type Defeito } from './armazem';
import { Disco } from './disco';
import { armazemR2, r2Configurado, urlPublicaR2 } from './r2';

const ORIGEM = 'api/armazenamento';
const MB = 1024 * 1024;
/** 9,5 GB decimais, abaixo dos 10 GB grátis do R2. No disco vale o mesmo teto. */
const TETO_PROJETO = 9_500_000_000;
/** Volume que cada pessoa pode enviar: folgado para o dia a dia, curto para abuso. */
const LIMITE_USUARIO_DIA = 500 * MB;
const LIMITE_USUARIO_MES = 2 * 1024 * MB;

const RECUSA_POR_DEFEITO: Record<Defeito, [status: number, frase: string]> = {
  ausente: [400, 'O envio não chegou ao armazenamento.'],
  grande: [413, 'O arquivo enviado é maior que o permitido.'],
  conteudo: [415, 'O conteúdo do arquivo não corresponde ao tipo informado.'],
  existe: [409, 'Já existe um arquivo com este nome. Envie de novo com outro nome.'],
};

export type UsoDaClinica = { clinicaId: string; nome: string; usado: number; limite: number };

function formatar(bytes: number): string {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1).replace('.', ',')} GB`;
  return `${Math.max(0, Math.round(bytes / MB))} MB`;
}

function formatarDecimal(bytes: number): string {
  const gb = bytes / 1_000_000_000;
  return gb >= 1 ? `${gb.toFixed(1).replace('.', ',')} GB` : `${Math.max(0, Math.round(bytes / 1_000_000))} MB`;
}

/** O que a pessoa diz que vai enviar cabe nas regras daquele caminho? */
function conferirPedido(caminho: string, tamanho: number, tipo: string): void {
  const regra = regraDoCaminho(caminho);
  if (!regra) throw new Recusa(400, 'Caminho inválido.');
  if (!Number.isInteger(tamanho) || tamanho <= 0) throw new Recusa(400, 'Arquivo vazio.');
  if (tamanho > regra.maximo) throw new Recusa(413, `Arquivo grande demais. O limite para este tipo é ${formatar(regra.maximo)}.`);
  if (!regra.tipos.has(tipo)) throw new Recusa(415, 'Tipo de arquivo não permitido.');
  if (!extensaoConfere(caminho, tipo)) throw new Recusa(415, 'A extensão do arquivo não corresponde ao tipo.');
}

/**
 * Fotos, documentos e logotipos das clínicas.
 *
 * O envio tem três passos: `preparar` autoriza e devolve o endereço em que o
 * navegador entrega o arquivo (no R2, ou aqui mesmo quando eles moram no
 * disco); o arquivo vai para a área de espera; `confirmar` confere o conteúdo
 * e leva para o lugar definitivo.
 */
@Injectable()
export class ArquivosService {
  private readonly armazem: Armazem = r2Configurado()
    ? armazemR2
    : new Disco((process.env.ORTUS_ARQUIVOS_PASTA || '').trim(), process.env.ORTUS_JWT_SEGREDO || '');

  constructor(
    private readonly banco: BancoService,
    private readonly chamadores: ChamadorService,
    private readonly escrita: EscritaService,
    private readonly registro: RegistroService,
  ) {}

  // ------------------------------------------------------------ quem pode

  /**
   * Quem abre e quem mexe em cada arquivo. Devolve a clínica dona (`null` =
   * paciente antigo, sem clínica) ou recusa.
   *
   *   documento e foto de HOF      abrir, enviar e apagar: módulo Ficha do paciente
   *   foto de perfil do paciente   abrir: a equipe da clínica; trocar: Agenda ou Ficha do paciente
   *   logo da clínica              trocar: o administrador dela
   *   paciente sem clínica         só o dono da plataforma
   *
   * O aplicativo repete esta regra em lib/arquivosDesktop.ts: mudou aqui, muda lá.
   */
  private async autorizar(chamador: Chamador, caminho: string, acao: 'ler' | 'gravar'): Promise<number | null> {
    if (!ehCaminhoClinica(caminho)) throw new Recusa(400, 'Caminho inválido.');
    const clinicaId = await this.clinicaDona(caminho);
    if (clinicaId === undefined) throw new Recusa(400, 'Caminho inválido.');
    if (clinicaId === null) {
      if (ehSuperAdmin(chamador)) return null;
      throw new Recusa(403, 'Sem permissão para esta clínica.');
    }
    await this.chamadores.exigirAcesso(chamador, clinicaId, 'Sem permissão para esta clínica.');

    if (CAMINHO_CLINICA.test(caminho)) {
      if (acao === 'gravar' && !(await this.chamadores.ehAdmin(chamador, clinicaId))) throw new Recusa(403, 'Só o administrador da clínica troca a logo.');
    } else if (CAMINHO_FOTO_PACIENTE.test(caminho)) {
      if (acao === 'gravar' && !(await this.chamadores.temAlgumModulo(chamador, clinicaId, ['agenda', 'ficha_paciente']))) {
        throw new Recusa(403, 'Você não pode trocar a foto do paciente nesta clínica.');
      }
    } else if (!(await this.chamadores.temAlgumModulo(chamador, clinicaId, ['ficha_paciente']))) {
      throw new Recusa(403, 'Você não tem acesso à ficha dos pacientes nesta clínica.');
    }
    return clinicaId;
  }

  /** `undefined` = o paciente do caminho não existe. */
  private async clinicaDona(caminho: string): Promise<number | null | undefined> {
    const paciente = CAMINHO_PACIENTE.exec(caminho)?.[1];
    if (!paciente) return Number(CAMINHO_CLINICA.exec(caminho)?.[1]);
    return (await this.banco.linha<{ clinica_id: number | null }>('SELECT clinica_id FROM pacientes WHERE id = $1', [paciente]))?.clinica_id;
  }

  /** Enviar, trocar ou apagar. */
  private async autorizarGravacao(chamador: Chamador, caminho: string): Promise<number | null> {
    const dono = CAMINHO_AVATAR.exec(caminho)?.[1];
    if (!dono) return this.autorizar(chamador, caminho, 'gravar');
    // Foto de perfil: só a própria, e só de quem trabalha em alguma clínica.
    if (dono !== chamador.userId.toLowerCase()) throw new Recusa(403, 'Sem permissão para esta foto.');
    if (!ehSuperAdmin(chamador) && (await this.chamadores.clinicas(chamador)).size === 0) {
      throw new Recusa(403, 'Sua conta ainda não está vinculada a uma clínica.');
    }
    return null;
  }

  // ------------------------------------------------------------ envio

  async preparar(
    chamador: Chamador, pedido: { caminho?: unknown; tamanho?: unknown; contentType?: unknown }, origem: string,
  ): Promise<{ modo: Armazem['modo']; url: string; caminho: string }> {
    const caminho = String(pedido.caminho || '');
    const tamanho = Number(pedido.tamanho);
    const tipo = String(pedido.contentType || '').toLowerCase();
    conferirPedido(caminho, tamanho, tipo);

    const clinicaId = await this.autorizarGravacao(chamador, caminho);
    // Aqui quem grava é o servidor, e o gatilho do modo de consulta não o vê. Foto de perfil não é de clínica nenhuma e segue livre.
    if (clinicaId !== null) await this.escrita.exigir(clinicaId);

    // Limpeza de carona: se falhar, o envio da pessoa segue.
    await this.soltarAbandonados().catch((erro) => this.registro.falha({ origem: ORIGEM, extra: { etapa: 'limpar espera' } }, erro));
    if (!podeTrocar(caminho) && (await this.jaExiste(caminho))) throw new Recusa(...RECUSA_POR_DEFEITO.existe);
    const espera = caminhoDeEspera(chamador.userId, caminho);
    await this.reservar(chamador, espera, clinicaId, tamanho);
    return { modo: this.armazem.modo, url: await this.armazem.enderecoDeEnvio(espera, tipo, tamanho, origem), caminho };
  }

  /** O arquivo chegando no endereço que `preparar` assinou. Só quando eles moram no disco: no R2, ele vai direto para lá. */
  async receber(busca: Record<string, unknown>, cabecalhos: { tipo?: string; tamanho?: string }, chegada: Readable): Promise<void> {
    if (!(this.armazem instanceof Disco)) throw new Recusa(404, 'Endereço não encontrado.');
    await this.armazem.receber(busca, cabecalhos, chegada);
  }

  async confirmar(chamador: Chamador, caminho: string): Promise<{ urlPublica: string | null }> {
    const regra = regraDoCaminho(caminho);
    if (!regra) throw new Recusa(400, 'Caminho inválido.');
    // O modo de consulta já foi conferido em `preparar`: recusar aqui não tiraria o arquivo da espera.
    const clinicaId = await this.autorizarGravacao(chamador, caminho);

    const espera = caminhoDeEspera(chamador.userId, caminho);
    const reservado = await this.banco.valor<number>('SELECT bytes FROM armazenamento_objetos WHERE caminho = $1', [espera]);
    if (reservado === null) throw new Recusa(400, 'Envio não encontrado. Tente de novo.');

    const resultado = !podeTrocar(caminho) && (await this.jaExiste(caminho))
      ? { defeito: 'existe' as const }
      : await this.armazem.assentar(espera, caminho, Math.min(reservado, regra.maximo));
    if ('defeito' in resultado) {
      // O que não chegou ainda pode chegar, enquanto o endereço valer.
      if (resultado.defeito !== 'ausente') await this.descartar(espera);
      throw new Recusa(...RECUSA_POR_DEFEITO[resultado.defeito]);
    }

    await this.banco.executar(
      `INSERT INTO armazenamento_objetos (caminho, clinica_id, bytes, confirmado, usuario_id, atualizado_em)
       VALUES ($1, $2, $3, true, $4, now())
       ON CONFLICT (caminho) DO UPDATE
         SET clinica_id = EXCLUDED.clinica_id, bytes = EXCLUDED.bytes, confirmado = true,
             usuario_id = EXCLUDED.usuario_id, atualizado_em = now()`,
      [caminho, clinicaId, resultado.bytes, chamador.userId],
    );
    await this.descartar(espera);
    if (!ehCaminhoPublico(caminho)) return { urlPublica: null };
    return { urlPublica: this.armazem.modo === 'r2' ? urlPublicaR2(caminho) : urlProxyPublica(caminho) };
  }

  async apagar(chamador: Chamador, pedidos: unknown): Promise<{ ok: true }> {
    const caminhos = Array.isArray(pedidos) ? pedidos.map(String).slice(0, 50) : [];
    if (!caminhos.length) throw new Recusa(400, 'Nenhum arquivo informado.');
    // Confere todos antes de apagar o primeiro: recusa no meio deixaria parte dos arquivos sem volta.
    const clinicas = new Set<number>();
    for (const caminho of caminhos) {
      const clinicaId = await this.autorizarGravacao(chamador, caminho);
      if (clinicaId !== null) clinicas.add(clinicaId);
    }
    for (const clinicaId of clinicas) await this.escrita.exigir(clinicaId);

    for (const caminho of caminhos) {
      await this.armazem.apagar(caminho);
      await this.banco.executar('DELETE FROM armazenamento_objetos WHERE caminho = $1', [caminho]);
    }
    return { ok: true };
  }

  // ------------------------------------------------------------ leitura

  /** Arquivo da clínica, para quem está logado e pode vê-lo. */
  async abrirPrivado(chamador: Chamador, caminho: string): Promise<Arquivo> {
    await this.autorizar(chamador, caminho, 'ler');
    // Sem registro, abre assim mesmo: faltar na conta de espaço não pode esconder o documento de um paciente.
    const arquivo = (await this.confirmado(caminho)) === false ? null : await this.armazem.abrir(caminho);
    if (!arquivo) throw new Recusa(404, 'Arquivo indisponível.');
    return { ...arquivo, tipo: tipoSeguroParaServir(caminho, arquivo.tipo) || 'application/octet-stream' };
  }

  /** Logo da clínica e foto do profissional: os únicos que abrem sem login. */
  async abrirPublico(caminho: string): Promise<Arquivo | null> {
    if (!ehCaminhoPublico(caminho)) return null;
    // O R2 cobra por leitura, e aqui qualquer um pede o endereço que quiser: só vale o que o banco conhece.
    if (this.armazem.modo === 'r2' && !(await this.confirmado(caminho))) return null;
    const arquivo = await this.armazem.abrir(caminho);
    if (!arquivo) return null;
    const tipo = tipoSeguroParaServir(caminho, arquivo.tipo);
    if (tipo) return { ...arquivo, tipo };
    arquivo.fluxo.destroy();
    return null;
  }

  // ------------------------------------------------------------ cotas

  /** Quanto cada clínica ocupa (a pedida, ou todas em que a pessoa trabalha), a conta inteira e o que a pessoa já enviou. */
  async uso(chamador: Chamador, pedida: unknown) {
    const clinicaId = /^\d+$/.test(String(pedida ?? '')) ? Number(pedida) : null;
    if (clinicaId !== null) await this.chamadores.exigirAcesso(chamador, clinicaId, 'Sem permissão para esta clínica.');
    const [clinicas, geral] = await Promise.all([
      this.banco.linhas<UsoDaClinica>(
        `SELECT c.id::text AS "clinicaId",
                coalesce(nullif(c.nome, ''), 'Clínica') AS nome,
                armazenamento_uso_clinica(c.id) AS usado,
                coalesce(c.limite_armazenamento_mb, 0)::bigint * 1048576 AS limite
           FROM clinicas c
          WHERE c.id = $1
             OR ($1::bigint IS NULL
                 AND c.id IN (SELECT clinica_id FROM profissionais_clinicas WHERE profissional_id = $2))
          ORDER BY c.id
          LIMIT 20`,
        [clinicaId, chamador.prof.id],
      ),
      this.banco.linha<{ total: number; dia: number; mes: number }>(
        'SELECT armazenamento_uso_projeto() AS total, e.dia, e.mes FROM armazenamento_envios_usuario($1) AS e', [chamador.userId],
      ),
    ]);
    return {
      clinicas,
      total: geral!.total,
      teto: TETO_PROJETO,
      usuario: { dia: geral!.dia, mes: geral!.mes, limiteDia: LIMITE_USUARIO_DIA, limiteMes: LIMITE_USUARIO_MES },
    };
  }

  /** Conta o envio nas cotas e anota a espera. A conta é uma operação só no banco: envios ao mesmo tempo não passam juntos. */
  private async reservar(chamador: Chamador, espera: string, clinicaId: number | null, tamanho: number): Promise<void> {
    const resposta = await this.banco.valor<string>(
      `SELECT armazenamento_reservar(p_caminho => $1, p_clinica => $2, p_bytes => $3, p_usuario => $4, p_teto => $5,
                                     p_registrar => true, p_limite_dia => $6, p_limite_mes => $7)`,
      [espera, clinicaId, tamanho, chamador.userId, TETO_PROJETO, LIMITE_USUARIO_DIA, LIMITE_USUARIO_MES],
    );
    switch (resposta) {
      case 'ok':
        return;
      case 'ritmo':
        throw new Recusa(429, 'Muitos envios em pouco tempo. Espere alguns minutos e tente de novo.');
      case 'usuario_dia':
        throw new Recusa(429, `Você chegou no limite de envios de hoje (${formatar(LIMITE_USUARIO_DIA)} em 24 horas). Tente de novo amanhã.`);
      case 'usuario_mes':
        throw new Recusa(429, `Você chegou no limite de envios do mês (${formatar(LIMITE_USUARIO_MES)} em 30 dias). Fale com o suporte se precisar de mais.`);
      case 'mes':
        throw new Recusa(429, 'A conta chegou no limite mensal de envios. Fale com o suporte.');
      case 'clinica': {
        const [clinica] = (await this.uso(chamador, clinicaId)).clinicas;
        throw new Recusa(413, `O armazenamento da clínica está cheio (${formatar(clinica?.usado ?? 0)} de ${formatar(clinica?.limite ?? 0)}). Apague arquivos antigos ou fale com o suporte para aumentar o limite.`);
      }
      default: {
        const { total } = await this.uso(chamador, clinicaId);
        throw new Recusa(413, `O armazenamento da conta chegou no limite de segurança (${formatarDecimal(total)} de 9,5 GB). Apague arquivos antigos antes de enviar mais.`);
      }
    }
  }

  // ------------------------------------------------------------ registro

  /** `null` = o banco não conhece este arquivo. */
  private confirmado(caminho: string): Promise<boolean | null> {
    return this.banco.valor<boolean>('SELECT confirmado FROM armazenamento_objetos WHERE caminho = $1', [caminho]);
  }

  /** No disco o próprio arquivo também responde: o que foi trazido de outro lugar pode estar sem registro. */
  private async jaExiste(caminho: string): Promise<boolean> {
    return (await this.confirmado(caminho)) === true || (this.armazem instanceof Disco && (await this.armazem.existe(caminho)));
  }

  /** Sem conseguir apagar o arquivo, a linha fica: `soltarAbandonados` tenta de novo, e ele não sobra sem registro. */
  private async descartar(espera: string): Promise<boolean> {
    try {
      await this.armazem.apagar(espera);
      await this.banco.executar('DELETE FROM armazenamento_objetos WHERE caminho = $1', [espera]);
      return true;
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'descartar' } }, erro);
      return false;
    }
  }

  /** Envio autorizado e nunca confirmado continua contando na cota: depois de 10 minutos sai, e a cota volta. */
  private async soltarAbandonados(): Promise<void> {
    const parados = await this.banco.linhas<{ caminho: string }>(
      `SELECT caminho
         FROM armazenamento_objetos
        WHERE NOT confirmado AND caminho LIKE 'envios/%' AND atualizado_em < now() - interval '10 minutes'
        LIMIT 20`,
    );
    for (const { caminho } of parados) {
      // Se o armazenamento não responde, insistir nos outros gastaria o tempo do envio que a pessoa está esperando.
      if (!(await this.descartar(caminho))) return;
    }
  }
}
