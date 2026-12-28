import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { anotarFalhaDoGateway, type MotivoFalha } from '@/lib/whatsappGateway';

/**
 * A API sobe o serviço do WhatsApp como processo filho, na mesma máquina. É o
 * modo de desenvolvimento; na VM quem o mantém de pé é o systemd
 * (deploy/modelos/whatsapp.service).
 */

let subida: Promise<MotivoFalha | null> | null = null;
let processo: ChildProcess | null = null;
let encerrado: Promise<void> | null = null;
let falhaDoFilho: MotivoFalha | null = null;
let esperarAte = 0;

/** A API roda em `ortus/api`; o serviço fica uma pasta acima. */
const pastaDoServico = () =>
  ['.', '..'].map((base) => path.resolve(base, 'services', 'whatsapp')).find((pasta) => fs.existsSync(path.join(pasta, 'server.mjs')));

/** Pasta gravável pela API onde ficam sessão, segredo e navegador do WhatsApp (sobrevive a reinícios e publicações). */
function pastaDeDados(): string {
  const base = process.env.ORTUS_ARQUIVOS_PASTA
    ? path.join(process.env.ORTUS_ARQUIVOS_PASTA, '.whatsapp')
    : path.join(os.tmpdir(), 'ortus-whatsapp');
  try { fs.mkdirSync(base, { recursive: true, mode: 0o700 }); } catch { /* usa a pasta mesmo assim */ }
  return base;
}

/**
 * O segredo nasce aqui na primeira vez, e vai para o processo pelo ambiente. Fica
 * em arquivo para o serviço que já está de pé continuar valendo quando a API
 * reinicia; sem arquivo gravável, deriva de um segredo que já existe na API
 * (o mesmo processo e o gateway renascido chegam ao mesmo valor).
 */
function garantirSegredo(pasta: string): string {
  const dados = pastaDeDados();
  let gravavel = false;
  try { fs.accessSync(pasta, fs.constants.W_OK); gravavel = true; } catch { /* pasta da versão é só leitura */ }
  const arquivo = gravavel ? path.join(pasta, '.gateway-secret') : path.join(dados, 'segredo');
  let segredo = process.env.WHATSAPP_GATEWAY_SECRET || '';
  for (const caminho of [arquivo, path.join(pasta, '.gateway-secret'), path.join(dados, 'segredo')]) {
    if (segredo) break;
    try { segredo = fs.readFileSync(caminho, 'utf8').trim(); } catch { /* ainda não existe */ }
  }
  if (!segredo) {
    const base = process.env.ORTUS_JWT_SEGREDO || process.env.ORTUS_CHAVE_CIFRA || process.env.CRON_SECRET || '';
    segredo = base
      ? createHash('sha256').update(`ortus-whatsapp:${base}`).digest('hex')
      : randomBytes(32).toString('hex');
    for (const caminho of [arquivo, path.join(dados, 'segredo')]) {
      try { fs.writeFileSync(caminho, segredo, { mode: 0o600 }); break; } catch { /* tenta o próximo */ }
    }
  }
  process.env.WHATSAPP_GATEWAY_SECRET = segredo;
  return segredo;
}

const responde = (porta: number) =>
  fetch(`http://127.0.0.1:${porta}/saude`, { signal: AbortSignal.timeout(1_000) }).then((r) => r.ok, () => false);

const pausa = (ms: number) => new Promise<void>((seguir) => setTimeout(seguir, ms));

const vivo = () => Boolean(processo && processo.exitCode === null && processo.signalCode === null && !processo.killed);

/** O que interessa da saída de um processo que caiu: da linha do erro em diante. */
function resumoDaSaida(saida: string): string {
  // O Node colore o stack; os códigos de cor só sujam o registro.
  const linhas = saida.replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/).map((linha) => linha.trim()).filter(Boolean);
  const erro = linhas.findIndex((linha) => /^[A-Za-z]*Error\b/.test(linha));
  return (erro >= 0 ? linhas.slice(erro) : linhas.slice(-4)).join(' | ') || 'sem saída';
}

function ligar(pasta: string, porta: number, segredo: string): void {
  const { PORT: _daApi, ...ambiente } = process.env;
  const dados = pastaDeDados();
  const sessao = path.join(dados, 'sessao');
  const navegador = path.join(dados, 'chromium');
  try { fs.mkdirSync(sessao, { recursive: true, mode: 0o700 }); } catch { /* tenta usar assim */ }
  const filho = spawn(process.execPath, [path.join(pasta, 'server.mjs')], {
    cwd: pasta,
    env: {
      ...ambiente,
      WHATSAPP_GATEWAY_HOST: '127.0.0.1',
      WHATSAPP_GATEWAY_PORT: String(porta),
      WHATSAPP_GATEWAY_SECRET: segredo,
      WHATSAPP_DATA_DIR: sessao,
      WHATSAPP_BROWSER_DIR: navegador,
      HOME: dados,
      XDG_CACHE_HOME: dados,
      PUPPETEER_CACHE_DIR: navegador,
    } as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  processo = filho;
  falhaDoFilho = null;
  // Cauda da saída do processo: só entra no registro de falhas, nunca numa resposta.
  let saida = '';
  const guardar = (pedaco: Buffer) => { saida = (saida + pedaco.toString('utf8')).slice(-4000); };
  filho.stdout?.on('data', guardar);
  filho.stderr?.on('data', guardar);
  encerrado = new Promise<void>((resolve) => {
    let avisado = false;
    const aoEncerrar = (descricao: string) => {
      if (avisado) return;
      avisado = true;
      if (processo === filho) processo = null;
      falhaDoFilho = /MODULE_NOT_FOUND|Cannot find (module|package)/.test(saida) ? 'nao_instalado' : 'parou';
      // A tela consulta a cada poucos segundos e cada tentativa abre um processo: espera antes da próxima.
      esperarAte = Date.now() + 30_000;
      anotarFalhaDoGateway(`filho:${falhaDoFilho}`, `Serviço do WhatsApp encerrou (${descricao}): ${resumoDaSaida(saida)}`);
      resolve();
    };
    // Sem ouvinte de `error`, um processo que nem chega a abrir derruba a API inteira.
    filho.once('error', (erro) => aoEncerrar(`não abriu: ${erro.message}`));
    // `close` vem depois de a saída de erro chegar inteira; `exit` viria antes dela.
    filho.once('close', (codigo, sinal) => aoEncerrar(`código ${codigo ?? 'nenhum'}, sinal ${sinal ?? 'nenhum'}`));
  });
  filho.unref();
}

async function subir(pasta: string, porta: number, segredo: string): Promise<MotivoFalha | null> {
  if (!vivo()) {
    try {
      ligar(pasta, porta, segredo);
    } catch (erro) {
      anotarFalhaDoGateway('filho:parou', `Serviço do WhatsApp não abriu: ${erro instanceof Error ? erro.message : 'erro desconhecido'}`);
      return 'parou';
    }
  }
  const limite = Date.now() + 20_000;
  while (Date.now() < limite) {
    if (await responde(porta)) return null;
    if (!vivo()) {
      await Promise.race([encerrado ?? Promise.resolve(), pausa(1_000)]);
      return falhaDoFilho || 'parou';
    }
    await pausa(400);
  }
  return 'abrindo';
}

/** O serviço de pé e respondendo, ou por que não deu. */
export async function garantirServico(porta: number): Promise<MotivoFalha | null> {
  const pasta = pastaDoServico();
  if (!pasta) {
    anotarFalhaDoGateway('filho:nao_instalado', 'O arquivo do serviço do WhatsApp (services/whatsapp/server.mjs) não existe na pasta deste servidor.');
    return 'nao_instalado';
  }
  const segredo = garantirSegredo(pasta);
  if (await responde(porta)) return null;
  if (!subida) {
    if (!vivo() && Date.now() < esperarAte) return falhaDoFilho || 'parou';
    subida = subir(pasta, porta, segredo).finally(() => { subida = null; });
  }
  return subida;
}


/** Diagnóstico do navegador do gateway (GET /api/saude/navegador): sobe o serviço e pergunta o que o Chrome respondeu. */
export async function diagnosticarGateway(porta: number): Promise<unknown> {
  const impedimento = await garantirServico(porta);
  if (impedimento) return { ok: false, impedimento };
  try {
    const resposta = await fetch(`http://127.0.0.1:${porta}/diagnostico`, {
      headers: { 'x-ortus-whatsapp-secret': process.env.WHATSAPP_GATEWAY_SECRET || '' },
      signal: AbortSignal.timeout(180_000),
    });
    return await resposta.json();
  } catch (erro) {
    return { ok: false, erro: erro instanceof Error ? erro.message : String(erro) };
  }
}
