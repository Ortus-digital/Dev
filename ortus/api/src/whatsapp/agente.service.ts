import { HttpException, Injectable } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BancoService } from '../banco/banco.service';
import { Recusa } from '../comum/erros';

type Comando = { id: string; method: string; path: string; body: unknown };
type Resposta = { status: number; dados: unknown };
type Espera = { resolver: (comando: Comando | null) => void; timer: NodeJS.Timeout };
type EmAndamento = {
  clinicaId: string;
  resolver: (resposta: Resposta | null) => void;
  timer: NodeJS.Timeout;
};

const VALIDADE_CODIGO_MS = 15 * 60_000;
const VALIDADE_AGENTE_MS = 45_000;
const ESPERA_COMANDO_MS = 24_000;
const PRAZO_COMANDO_MS = 30_000;

/** Métodos do repositório cujo primeiro argumento é o id da clínica (sempre o do token). */
const COM_CLINICA = new Set([
  'clinicaExiste', 'clinica', 'configAutomacoes', 'aceitaEscrita', 'agendadasPendentes', 'reservarAgendada',
  'enviosDoTipo', 'enviosDasConsultas', 'contarEnvios', 'reservarEnvio', 'soltarPresas', 'outroComputador',
  'agendamentosParaConfirmacao', 'agendamentosParaLembrete', 'agendamentosMudados', 'agendamentosParaPosConsulta',
  'agendamentosParaRetorno', 'agendamentoAgora', 'lembretesEnviados', 'marcarLembrete', 'aniversariantes', 'pacientesPorIds',
]);
const SEM_CLINICA = new Set(['concluirAgendada', 'concluirEnvio', 'porEmDia', 'verificar']);

/**
 * Hub do auxiliar local do WhatsApp: o navegador fala com a API; a API
 * enfileira comandos para o computador da clínica (auxiliar) por HTTP de
 * long-poll, e o auxiliar chama o gateway Baileys que roda nele. Nenhuma
 * conexão de WhatsApp é aberta no servidor.
 */
@Injectable()
export class AgenteWhatsappService {
  private readonly codigos = new Map<string, { clinicaId: string; expiraEm: number }>();
  private readonly filas = new Map<string, Comando[]>();
  private readonly esperas = new Map<string, Espera[]>();
  private readonly pendentes = new Map<string, EmAndamento>();
  private readonly contatoEm = new Map<string, number>();
  private repositorio: Promise<Record<string, (...args: unknown[]) => Promise<unknown>>> | null = null;

  constructor(private readonly banco: BancoService) {}

  private segredo(): string {
    return process.env.ORTUS_JWT_SEGREDO || process.env.CRON_SECRET || 'ortus-whatsapp-agente-local';
  }

  private assinar(texto: string): string {
    return createHmac('sha256', this.segredo()).update(texto).digest('base64url');
  }

  private clinicaDoToken(token: unknown): string | null {
    const texto = typeof token === 'string' ? token.trim() : '';
    const partes = texto.split('.');
    if (partes.length !== 3) return null;
    const [clinicaId, nonce, assinatura] = partes;
    if (!/^[1-9]\d{0,11}$/.test(clinicaId) || !/^[a-f0-9]{16,64}$/.test(nonce)) return null;
    const esperada = Buffer.from(this.assinar(`agente:${clinicaId}.${nonce}`));
    const recebida = Buffer.from(assinatura);
    if (esperada.length !== recebida.length || !timingSafeEqual(esperada, recebida)) return null;
    return String(Number(clinicaId));
  }

  private tokenDaClinica(clinicaId: string): string {
    const nonce = randomBytes(16).toString('hex');
    return `${clinicaId}.${nonce}.${this.assinar(`agente:${clinicaId}.${nonce}`)}`;
  }

  private limparCodigos() {
    const agora = Date.now();
    for (const [codigo, dados] of this.codigos) if (dados.expiraEm <= agora) this.codigos.delete(codigo);
  }

  gerarCodigo(clinicaId: string): { codigo: string; expiraEm: number } {
    this.limparCodigos();
    let codigo = '';
    do {
      codigo = String(100000 + (randomBytes(3).readUIntBE(0, 3) % 900000));
    } while (this.codigos.has(codigo));
    const expiraEm = Date.now() + VALIDADE_CODIGO_MS;
    this.codigos.set(codigo, { clinicaId, expiraEm });
    return { codigo, expiraEm };
  }

  private tocar(clinicaId: string) {
    this.contatoEm.set(String(clinicaId), Date.now());
  }

  agenteConectado(clinicaId: string): boolean {
    const em = this.contatoEm.get(String(clinicaId));
    return Boolean(em && Date.now() - em < VALIDADE_AGENTE_MS);
  }

  async parear(codigo: unknown, nome: unknown): Promise<{ token: string; clinicaId: string; clinicaNome: string | null }> {
    this.limparCodigos();
    const texto = typeof codigo === 'string' ? codigo.trim() : '';
    const achado = this.codigos.get(texto);
    if (!achado) throw new Recusa(400, 'Código do auxiliar inválido ou vencido. Abra o WhatsApp de novo para gerar outro.');
    this.codigos.delete(texto);
    const clinicaId = achado.clinicaId;
    const clinica = await this.banco.linha<{ nome: string }>('SELECT nome FROM clinicas WHERE id = $1', [clinicaId]);
    if (!clinica) throw new Recusa(404, 'Clínica não encontrada.');
    this.tocar(clinicaId);
    return {
      token: this.tokenDaClinica(clinicaId),
      clinicaId,
      clinicaNome: clinica.nome || null,
    };
  }

  private despachar(clinicaId: string, comando: Comando) {
    const esperas = this.esperas.get(clinicaId) || [];
    const espera = esperas.shift();
    if (espera) {
      clearTimeout(espera.timer);
      if (esperas.length) this.esperas.set(clinicaId, esperas);
      else this.esperas.delete(clinicaId);
      espera.resolver(comando);
      return;
    }
    const fila = this.filas.get(clinicaId) || [];
    fila.push(comando);
    this.filas.set(clinicaId, fila);
  }

  /** Long-poll do auxiliar: entrega um comando ou responde `{ comando: null }` ao vencer o tempo. */
  async proximoComando(token: unknown): Promise<{ comando: Comando | null }> {
    const clinicaId = this.clinicaDoToken(token);
    if (!clinicaId) throw new Recusa(401, 'Auxiliar não reconhecido.');
    this.tocar(clinicaId);
    const fila = this.filas.get(clinicaId);
    if (fila?.length) return { comando: fila.shift()! };
    return new Promise((resolve) => {
      const espera: Espera = {
        resolver: (comando) => resolve({ comando }),
        timer: setTimeout(() => {
          const lista = this.esperas.get(clinicaId) || [];
          const indice = lista.indexOf(espera);
          if (indice >= 0) lista.splice(indice, 1);
          if (lista.length) this.esperas.set(clinicaId, lista);
          else this.esperas.delete(clinicaId);
          const pendente = this.filas.get(clinicaId)?.shift() || null;
          resolve({ comando: pendente });
        }, ESPERA_COMANDO_MS),
      };
      const lista = this.esperas.get(clinicaId) || [];
      lista.push(espera);
      this.esperas.set(clinicaId, lista);
    });
  }

  responder(token: unknown, corpo: unknown): void {
    const clinicaId = this.clinicaDoToken(token);
    if (!clinicaId) throw new Recusa(401, 'Auxiliar não reconhecido.');
    this.tocar(clinicaId);
    const dados = (corpo && typeof corpo === 'object' ? corpo : {}) as { id?: unknown; status?: unknown; dados?: unknown };
    const id = typeof dados.id === 'string' ? dados.id : '';
    const emAndamento = this.pendentes.get(id);
    if (!emAndamento || emAndamento.clinicaId !== clinicaId) return;
    this.pendentes.delete(id);
    clearTimeout(emAndamento.timer);
    const status = Number(dados.status);
    emAndamento.resolver({
      status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 502,
      dados: dados.dados ?? {},
    });
  }

  /** Envia um comando ao auxiliar da clínica. `null` = auxiliar não está conectado; `{ status: 504 }` = não respondeu a tempo. */
  comando(
    clinicaId: string,
    caminho: string,
    init?: { method?: string; body?: unknown; tempoLimiteMs?: number },
  ): Promise<Resposta | null> {
    if (!this.agenteConectado(clinicaId)) return Promise.resolve(null);
    const id = randomBytes(9).toString('hex');
    const prazo = Math.max(5_000, Number(init?.tempoLimiteMs) || PRAZO_COMANDO_MS);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendentes.delete(id);
        this.tocar(clinicaId);
        resolve({ status: 504, dados: { erro: 'O WhatsApp demorou para responder. Tente de novo.' } });
      }, prazo);
      this.pendentes.set(id, { clinicaId, resolver: resolve, timer });
      this.despachar(clinicaId, {
        id,
        method: init?.method || 'GET',
        path: caminho,
        body: init?.body,
      });
    });
  }

  private async carregarRepositorio() {
    if (this.repositorio) return this.repositorio;
    this.repositorio = (async () => {
      const candidatos = [
        path.resolve(process.cwd(), '..', 'services', 'whatsapp', 'lib', 'repositorioNuvem.mjs'),
        path.resolve(process.cwd(), 'services', 'whatsapp', 'lib', 'repositorioNuvem.mjs'),
        path.resolve(__dirname, '../../../../../services/whatsapp/lib/repositorioNuvem.mjs'),
      ];
      const arquivo = candidatos.find((caminho) => fs.existsSync(caminho));
      if (!arquivo) throw new Error('repositorioNuvem.mjs não encontrado');
      const mod = await import(pathToFileURL(arquivo).href) as { criarRepositorioNuvem: () => Record<string, (...args: unknown[]) => Promise<unknown>> };
      return mod.criarRepositorioNuvem();
    })();
    return this.repositorio;
  }

  /** Chamado pelo auxiliar local: executa no banco do Ortus uma operação do agendador. */
  async repositorioRpc(token: unknown, metodo: unknown, args: unknown): Promise<Record<string, unknown>> {
    const clinicaId = this.clinicaDoToken(token);
    if (!clinicaId) throw new Recusa(401, 'Auxiliar não reconhecido.');
    this.tocar(clinicaId);
    const nome = typeof metodo === 'string' ? metodo : '';
    if (!COM_CLINICA.has(nome) && !SEM_CLINICA.has(nome)) throw new Recusa(400, 'Operação do auxiliar inválida.');
    try {
      const repo = await this.carregarRepositorio();
      const recebidos = Array.isArray(args) ? [...args] : [];
      if (COM_CLINICA.has(nome)) recebidos[0] = clinicaId;
      const resultado = await repo[nome](...recebidos);
      const dados = resultado instanceof Map ? { __map: [...resultado.entries()] } : resultado;
      return { ok: true, dados };
    } catch (erro) {
      if (erro instanceof HttpException) throw erro;
      const falha = erro as { message?: unknown; espere?: unknown; motivo?: unknown };
      return {
        ok: false,
        erro: typeof falha?.message === 'string' ? falha.message.slice(0, 300) : 'Falha no banco do Ortus.',
        ...(falha?.espere === true ? { espere: true } : {}),
        ...(typeof falha?.motivo === 'string' ? { motivo: falha.motivo } : {}),
      };
    }
  }
}
