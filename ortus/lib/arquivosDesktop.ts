import { NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import { gravarInteiro } from '@/desktop/lib/gravarInteiro.cjs';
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
import { buscarArquivo, consultarLocal, enfileirarArquivo, PASTA_ARQUIVOS } from '@/lib/local/ponte';
import { conteudoConfere, extensaoConfere } from '@/lib/assinaturaArquivo';
import { exigirSessaoLocal, falhaLocal } from '@/lib/local/rota';
import { repassarAoSite } from '@/lib/local/site';
import type { ModuleName } from '@/lib/types/permissions';

/**
 * Arquivos da clínica no aplicativo de computador.
 *
 * O que se anexa é gravado no disco e entra na fila: o programa
 * (desktop/lib/arquivos.cjs) manda ao site quando há internet. O que veio de
 * outro computador desce na primeira vez que alguém abre, e daí em diante abre
 * também sem internet.
 */

const MB = 1024 * 1024;
const TETO = 9_500_000_000;
/** Com o disco cheio nem o banco da clínica grava mais: o anexo para antes. */
const SOBRA_NO_DISCO = 300 * MB;
const DISCO_CHEIO = { erro: 'O disco deste computador está cheio. Libere espaço e tente de novo.', status: 507 };
/** A conta do site não pode segurar a tela de Configurações. */
const PRAZO_DA_CONTA_MS = 6_000;
/** Foto e logo aparecem em lista, e a janela só tem seis conexões: com a internet travada a tela não espera por elas. */
const PRAZO_DA_FOTO_MS = 2_500;

type Profissional = { id: number; nivel_acesso?: string | null; is_super_admin?: boolean | null; ativo?: boolean | null };
type Quem = { userId: string; prof: Profissional };
type Recusa = { erro: string; status: number };
type Lido = { bytes: Uint8Array; contentType: string };

function raizArquivos() {
  return PASTA_ARQUIVOS ? path.resolve(PASTA_ARQUIVOS) : '';
}

function destinoSeguro(caminho: string) {
  const raiz = raizArquivos();
  if (!raiz || !(regraDoCaminho(caminho) || ehCaminhoPublico(caminho))) return null;
  const alvo = path.resolve(raiz, ...caminho.split('/'));
  if (alvo !== raiz && !alvo.startsWith(raiz + path.sep)) return null;
  return alvo;
}

function tipoPelaExtensao(caminho: string) {
  const ext = caminho.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'pdf':
      return 'application/pdf';
    case 'doc':
      return 'application/msword';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'txt':
      return 'text/plain';
    default:
      return 'application/octet-stream';
  }
}

async function bytesEm(abs: string): Promise<number> {
  try {
    const st = await fs.stat(abs);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    const entradas = await fs.readdir(abs, { withFileTypes: true });
    let total = 0;
    for (const ent of entradas) total += await bytesEm(path.join(abs, ent.name));
    return total;
  } catch {
    return 0;
  }
}

async function profissionalDaRequisicao(req: Request): Promise<Quem | { resposta: NextResponse }> {
  const acesso = await exigirSessaoLocal(req);
  if ('resposta' in acesso) return { resposta: acesso.resposta };
  const userId = acesso.sessao.user?.id;
  if (!userId) return { resposta: NextResponse.json({ erro: 'Sua sessão expirou. Entre de novo.' }, { status: 401 }) };
  const profs = await consultarLocal<Profissional>('profissionais', {
    filtros: [{ col: 'user_id', op: 'eq', valor: userId }],
    limite: 1,
  });
  const prof = profs[0];
  if (!prof) return { resposta: NextResponse.json({ erro: 'Perfil não encontrado.' }, { status: 403 }) };
  if (prof.ativo === false) {
    return { resposta: NextResponse.json({ erro: 'Seu acesso está desativado. Fale com o administrador da clínica.' }, { status: 403 }) };
  }
  return { userId, prof };
}

/** Confere quem pede e atende. Falha inesperada fica no log do programa, e a tela recebe a frase fixa. */
async function atender(origem: string, req: Request, fazer: (quem: Quem) => Promise<Response>): Promise<Response> {
  try {
    const quem = await profissionalDaRequisicao(req);
    return 'resposta' in quem ? quem.resposta : await fazer(quem);
  } catch (err) {
    return falhaLocal(origem, err);
  }
}

/** Onde a pessoa entra e o que administra: a regra de api/src/chamador/chamador.service.ts, lida do banco deste computador. */
async function acessoNaClinica(prof: Profissional, clinicaId: number): Promise<{ entra: boolean; administra: boolean }> {
  if (prof.is_super_admin) return { entra: true, administra: true };
  const [vinculo] = await consultarLocal<{ convidado?: boolean | null }>('profissionais_clinicas', {
    filtros: [
      { col: 'profissional_id', op: 'eq', valor: prof.id },
      { col: 'clinica_id', op: 'eq', valor: clinicaId },
    ],
    limite: 1,
  });
  return { entra: Boolean(vinculo), administra: Boolean(vinculo) && prof.nivel_acesso === 'admin' && vinculo.convidado !== true };
}

async function temModulo(prof: Profissional, clinicaId: number, modulos: ModuleName[]) {
  const linhas = await consultarLocal('permissoes_modulos', {
    filtros: [
      { col: 'profissional_id', op: 'eq', valor: prof.id },
      { col: 'clinica_id', op: 'eq', valor: clinicaId },
      { col: 'pode_acessar', op: 'eq', valor: true },
      { col: 'modulo', op: 'in', valor: modulos },
    ],
    limite: 1,
  });
  return linhas.length > 0;
}

/** A clínica dona do arquivo. null = o paciente não está neste computador; `clinicaId` nulo = paciente antigo, sem clínica. */
async function donaDoCaminho(caminho: string): Promise<{ clinicaId: number | null } | null> {
  const paciente = caminho.match(CAMINHO_PACIENTE);
  if (!paciente) return { clinicaId: Number(caminho.match(CAMINHO_CLINICA)?.[1]) };
  const [linha] = await consultarLocal<{ clinica_id?: number | null }>('pacientes', {
    filtros: [{ col: 'id', op: 'eq', valor: paciente[1] }],
    limite: 1,
  });
  return linha ? { clinicaId: linha.clinica_id != null ? Number(linha.clinica_id) : null } : null;
}

/**
 * Quem abre e quem mexe em cada arquivo: a mesma regra do site
 * (`autorizar`, em api/src/arquivos/arquivos.service.ts). Mudou lá, muda aqui.
 */
async function autorizar({ prof, userId }: Quem, caminho: string, acao: 'ler' | 'gravar'): Promise<Recusa | null> {
  if (CAMINHO_AVATAR.test(caminho)) {
    const dono = caminho.match(CAMINHO_AVATAR)?.[1];
    return dono?.toLowerCase() === userId.toLowerCase() ? null : { erro: 'Sem permissão para esta foto.', status: 403 };
  }
  if (!ehCaminhoClinica(caminho)) return { erro: 'Caminho inválido.', status: 400 };
  const dona = await donaDoCaminho(caminho);
  if (!dona) return { erro: 'Caminho inválido.', status: 400 };
  const { clinicaId } = dona;
  const semClinica = { erro: 'Sem permissão para esta clínica.', status: 403 };
  if (clinicaId == null) return prof.is_super_admin ? null : semClinica;
  const { entra, administra } = await acessoNaClinica(prof, clinicaId);
  if (!entra) return semClinica;
  if (administra) return null;

  if (CAMINHO_CLINICA.test(caminho)) {
    return acao === 'ler' ? null : { erro: 'Só o administrador da clínica troca a logo.', status: 403 };
  }
  if (CAMINHO_FOTO_PACIENTE.test(caminho)) {
    if (acao === 'ler' || await temModulo(prof, clinicaId, ['agenda', 'ficha_paciente'])) return null;
    return { erro: 'Você não pode trocar a foto do paciente nesta clínica.', status: 403 };
  }
  if (await temModulo(prof, clinicaId, ['ficha_paciente'])) return null;
  return { erro: 'Você não tem acesso à ficha dos pacientes nesta clínica.', status: 403 };
}

async function usoDaClinica(clinicaId: number) {
  const raiz = raizArquivos();
  const clinicas = await consultarLocal<{ nome?: string | null; limite_armazenamento_mb?: number | null }>('clinicas', {
    filtros: [{ col: 'id', op: 'eq', valor: clinicaId }],
    limite: 1,
  });
  const pacientes = await consultarLocal<{ id: string }>('pacientes', {
    filtros: [{ col: 'clinica_id', op: 'eq', valor: clinicaId }],
  });
  let usado = 0;
  if (raiz) {
    usado = await bytesEm(path.join(raiz, 'clinicas', String(clinicaId)));
    for (const paciente of pacientes) {
      usado += await bytesEm(path.join(raiz, 'pacientes', String(paciente.id)));
    }
  }
  const limiteMb = Number(clinicas[0]?.limite_armazenamento_mb || 0);
  return {
    clinicaId: String(clinicaId),
    nome: clinicas[0]?.nome || 'Clínica',
    usado,
    limite: limiteMb > 0 ? limiteMb * MB : TETO,
  };
}

function negar(recusa: Recusa) {
  return NextResponse.json({ erro: recusa.erro }, { status: recusa.status });
}

async function lerDisco(caminho: string): Promise<Lido | null> {
  const alvo = destinoSeguro(caminho);
  if (!alvo) return null;
  try {
    // Sem a marca, o build juntaria o projeto inteiro (public, docs) às funções que servem arquivo.
    const bytes = new Uint8Array(await fs.readFile(/* turbopackIgnore: true */ alvo));
    const contentType = tipoSeguroParaServir(caminho, tipoPelaExtensao(caminho)) || 'application/octet-stream';
    return { bytes, contentType };
  } catch {
    return null;
  }
}

/** A foto de perfil é a única que troca de conteúdo no mesmo caminho. */
const mudaNoLugar = (caminho: string) => CAMINHO_FOTO_PACIENTE.test(caminho) || CAMINHO_AVATAR.test(caminho);

/**
 * O arquivo, do disco. O que não está nele vem do site e fica guardado.
 * `versao` diz se a foto de perfil daqui ainda é a de lá. Sem internet, vale a
 * que houver. Passado o prazo, a foto continua descendo e aparece na próxima vez.
 */
async function lerArquivo(caminho: string, versao: string | null = null): Promise<Lido | null> {
  const lido = mudaNoLugar(caminho) ? null : await lerDisco(caminho);
  if (lido) return lido;
  const vinda = buscarArquivo(caminho, versao);
  const emLista = mudaNoLugar(caminho) || ehCaminhoPublico(caminho);
  await (emLista ? Promise.race([vinda, new Promise((resolve) => setTimeout(resolve, PRAZO_DA_FOTO_MS))]) : vinda);
  return lerDisco(caminho);
}

export async function lerPublicoDesktop(caminho: string, versao: string | null): Promise<Lido | null> {
  if (!ehCaminhoPublico(caminho)) return null;
  return lerArquivo(caminho, versao);
}

/** O site sabe o que há nos outros computadores. Sem internet (ou se ele demorar), vale o que está neste disco. */
export function listarUsoDesktop(req: Request): Promise<Response> {
  return atender('api/armazenamento', req, async ({ prof }) => {
    const doSite = await repassarAoSite(req, PRAZO_DA_CONTA_MS);
    return doSite.ok ? doSite : contaDesteComputador(prof, new URL(req.url).searchParams.get('clinicaId'));
  });
}

async function contaDesteComputador(prof: Profissional, pedida: string | null) {
  let ids: number[] = [];
  if (pedida && /^\d+$/.test(pedida)) {
    if (!(await acessoNaClinica(prof, Number(pedida))).entra) {
      return NextResponse.json({ erro: 'Sem permissão para esta clínica.' }, { status: 403 });
    }
    ids = [Number(pedida)];
  } else if (prof.is_super_admin) {
    const todas = await consultarLocal<{ id: number }>('clinicas', { ordem: [{ col: 'nome', asc: true }], limite: 20 });
    ids = todas.map((c) => Number(c.id));
  } else {
    const vinculos = await consultarLocal<{ clinica_id: number }>('profissionais_clinicas', {
      filtros: [{ col: 'profissional_id', op: 'eq', valor: prof.id }],
      limite: 20,
    });
    ids = vinculos.map((v) => Number(v.clinica_id));
  }
  const clinicas = [];
  for (const id of ids) clinicas.push(await usoDaClinica(id));
  const total = raizArquivos() ? await bytesEm(raizArquivos()) : 0;
  return NextResponse.json({ clinicas, total, teto: TETO });
}

type Corpo = { acao?: string; caminho?: string; caminhos?: string[]; tamanho?: number; contentType?: string };

export function tratarPostDesktop(req: Request): Promise<Response> {
  return atender('api/armazenamento', req, async (quem) => {
    const body = (await req.json().catch(() => ({}))) as Corpo;
    if (body.acao === 'apagar') return apagar(quem, body);
    if (body.acao === 'confirmar') {
      const caminho = String(body.caminho || '');
      return NextResponse.json({ urlPublica: ehCaminhoPublico(caminho) ? urlProxyPublica(caminho) : null });
    }
    return preparar(quem, body);
  });
}

async function preparar(quem: Quem, body: Corpo) {
  const caminho = String(body.caminho || '');
  const tamanho = Number(body.tamanho);
  const contentType = String(body.contentType || '').toLowerCase();
  const recusa = validar(caminho, tamanho, contentType) ?? await autorizar(quem, caminho, 'gravar') ?? await semEspaco(tamanho);
  if (recusa) return negar(recusa);
  return NextResponse.json({
    modo: 'local',
    caminho,
    urlPublica: ehCaminhoPublico(caminho) ? urlProxyPublica(caminho) : null,
  });
}

function validar(caminho: string, tamanho: number, contentType: string): Recusa | null {
  const regra = regraDoCaminho(caminho);
  if (!regra) return { erro: 'Caminho inválido.', status: 400 };
  if (!Number.isInteger(tamanho) || tamanho <= 0) return { erro: 'Arquivo vazio.', status: 400 };
  if (tamanho > regra.maximo) return { erro: 'Arquivo grande demais.', status: 413 };
  if (!regra.tipos.has(contentType)) return { erro: 'Tipo de arquivo não permitido.', status: 415 };
  if (!extensaoConfere(caminho, contentType)) return { erro: 'A extensão do arquivo não corresponde ao tipo.', status: 415 };
  return null;
}

/** O limite de armazenamento da clínica quem confere é o site, no envio: só ele sabe o que há nos outros computadores. */
async function semEspaco(tamanho: number): Promise<Recusa | null> {
  // Sem conseguir medir, quem diz é a própria gravação.
  const disco = await fs.statfs(raizArquivos()).catch(() => null);
  return disco && disco.bavail * disco.bsize < tamanho + SOBRA_NO_DISCO ? DISCO_CHEIO : null;
}

async function apagar(quem: Quem, body: Corpo) {
  const caminhos = Array.isArray(body.caminhos) ? body.caminhos.map(String).slice(0, 50) : [];
  if (!caminhos.length) return NextResponse.json({ erro: 'Nenhum arquivo informado.' }, { status: 400 });
  // Confere todos antes de apagar o primeiro: recusa no meio deixaria parte dos arquivos sem volta.
  for (const caminho of caminhos) {
    const recusa = await autorizar(quem, caminho, 'gravar');
    if (recusa) return negar(recusa);
  }
  for (const caminho of caminhos) {
    await enfileirarArquivo(caminho, 'apagar');
    const alvo = destinoSeguro(caminho);
    // `recursive` só para o Node insistir quando o antivírus está com o arquivo.
    if (alvo) await fs.rm(alvo, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
  return NextResponse.json({ ok: true });
}

/** A versão da foto que a ficha mostra (`pacientes.foto_url`), para saber se a do disco ainda é ela. */
async function versaoDaFoto(caminho: string): Promise<string | null> {
  if (!CAMINHO_FOTO_PACIENTE.test(caminho)) return null;
  const [linha] = await consultarLocal<{ foto_url?: string | null }>('pacientes', {
    filtros: [{ col: 'id', op: 'eq', valor: caminho.split('/')[1] }],
    limite: 1,
  });
  return /[?&]v=(\d+)/.exec(linha?.foto_url || '')?.[1] ?? null;
}

export function lerPrivadoDesktop(req: Request): Promise<Response> {
  return atender('api/armazenamento/arquivo', req, async (quem) => {
    const caminho = new URL(req.url).searchParams.get('caminho') || '';
    const recusa = await autorizar(quem, caminho, 'ler');
    if (recusa) return negar(recusa);
    const arquivo = await lerArquivo(caminho, await versaoDaFoto(caminho));
    if (!arquivo) return negar({ erro: 'Este arquivo ainda não está neste computador. Conecte-se à internet e tente de novo.', status: 404 });
    return new NextResponse(Buffer.from(arquivo.bytes), {
      headers: {
        'Content-Type': arquivo.contentType,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  });
}

export function gravarPrivadoDesktop(req: Request): Promise<Response> {
  return atender('api/armazenamento/arquivo', req, async (quem) => {
    const caminho = new URL(req.url).searchParams.get('caminho') || '';
    const contentType = String(req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const regra = regraDoCaminho(caminho);
    const alvo = destinoSeguro(caminho);
    if (!regra || !alvo) return negar({ erro: 'Caminho inválido.', status: 400 });
    if (Number(req.headers.get('content-length') || 0) > regra.maximo) return negar({ erro: 'Arquivo grande demais.', status: 413 });
    const bytes = new Uint8Array(await req.arrayBuffer());
    const invalido = validar(caminho, bytes.byteLength, contentType);
    if (invalido) return negar(invalido);
    if (!conteudoConfere(bytes, contentType)) {
      return negar({ erro: 'O conteúdo do arquivo não corresponde ao tipo informado.', status: 415 });
    }
    const recusa = await autorizar(quem, caminho, 'gravar') ?? await semEspaco(bytes.byteLength);
    if (recusa) return negar(recusa);
    // Só a foto de perfil ocupa o lugar da anterior. Documento, HOF e logo têm nome próprio.
    if (!mudaNoLugar(caminho) && await fs.access(alvo).then(() => true, () => false)) {
      return negar({ erro: 'Este arquivo já existe.', status: 409 });
    }
    try {
      await fs.mkdir(path.dirname(alvo), { recursive: true });
      gravarInteiro(alvo, bytes);
    } catch (err) {
      if ((err as { code?: string }).code === 'ENOSPC') return negar(DISCO_CHEIO);
      throw err;
    }
    try {
      await enfileirarArquivo(caminho, 'enviar', contentType);
    } catch (err) {
      // Fora da fila ele nunca chegaria ao site, e a pessoa acharia que está salvo.
      if (!mudaNoLugar(caminho)) await fs.rm(alvo, { force: true });
      throw err;
    }
    return NextResponse.json({ ok: true, urlPublica: ehCaminhoPublico(caminho) ? urlProxyPublica(caminho) : null });
  });
}
