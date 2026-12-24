import { NextResponse } from 'next/server';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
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
import { apagarCopiaAntiga, apagarDoR2, gravarNoR2, lerDoR2, r2Configurado, tamanhoNoR2, urlDeEnvio, urlPublicaR2 } from '@/lib/r2';
import { BYTES_INSPECAO, conteudoConfere, extensaoConfere, tipoLimpo } from '@/lib/assinaturaArquivo';
import { ehAdminDaClinica, ehSuperAdmin, identificarChamador, temAcessoAClinica, temAlgumModulo, type Chamador } from '@/lib/chamadorApi';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';
import { escritaBarrada } from '@/lib/escritaLiberada';

type Admin = ReturnType<typeof createSupabaseAdmin>;
export type Sessao = Chamador;
type Recusa = { erro: string; status: number };

const MB = 1024 * 1024;
/** 9,5 GB decimais. O R2 grátis corta em 10 GB; este teto fica abaixo disso. */
const TETO_PROJETO = 9_500_000_000;
/** Volume que cada pessoa pode enviar: folgado para o dia a dia, curto para abuso. */
export const LIMITE_USUARIO_DIA = 500 * MB;
export const LIMITE_USUARIO_MES = 2 * 1024 * MB;

/** Sem login, sem perfil ou com a conta desligada: a mesma resposta das outras rotas. */
export async function exigirProfissional(req: Request): Promise<{ negado: NextResponse } | Sessao> {
  try {
    const chamador = await identificarChamador(req);
    return chamador ?? { negado: NextResponse.json({ erro: 'Sua sessão expirou. Entre de novo.' }, { status: 401 }) };
  } catch (err) {
    return { negado: await falha(err, 'Falha ao identificar quem chama.') };
  }
}

function negar(recusa: Recusa) {
  return NextResponse.json({ erro: recusa.erro }, { status: recusa.status });
}

/** O detalhe (texto do banco, do R2 ou do Node) vai só para o registro; a tela recebe frase fixa. */
async function falha(err: unknown, etapa: string) {
  await registrarFalha({ origem: 'api/armazenamento', extra: { etapa } }, err);
  return NextResponse.json({ erro: ERRO_INTERNO }, { status: 500 });
}

/** A clínica dona do arquivo. null = o paciente não existe; `clinicaId` nulo = paciente antigo, sem clínica. */
async function donaDoCaminho(admin: Admin, caminho: string): Promise<{ clinicaId: number | null } | null> {
  const paciente = caminho.match(CAMINHO_PACIENTE);
  if (!paciente) return { clinicaId: Number(caminho.match(CAMINHO_CLINICA)?.[1]) };
  const { data, error } = await admin.from('pacientes').select('clinica_id').eq('id', paciente[1]).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? { clinicaId: data.clinica_id != null ? Number(data.clinica_id) : null } : null;
}

/**
 * Quem abre e quem mexe em cada arquivo. É a regra de `storage_caminho_permitido`
 * (20261223_acesso), que vale para quem fala direto com o Storage; aqui a chave de
 * serviço passa por cima dela, então a conta se repete.
 *
 *   documento e foto de HOF      abrir, enviar e apagar: módulo Ficha do paciente
 *   foto de perfil do paciente   abrir: a equipe da clínica; trocar: Agenda ou Ficha do paciente
 *   logo da clínica              trocar: o administrador dela
 *   paciente sem clínica         só o dono da plataforma
 */
async function autorizarClinica(sessao: Sessao, caminho: string, acao: 'ler' | 'gravar'): Promise<Recusa | { clinicaId: number | null }> {
  if (!ehCaminhoClinica(caminho)) return { erro: 'Caminho inválido.', status: 400 };
  const dona = await donaDoCaminho(sessao.admin, caminho);
  if (!dona) return { erro: 'Caminho inválido.', status: 400 };
  const { clinicaId } = dona;
  if (clinicaId == null) return ehSuperAdmin(sessao) ? dona : { erro: 'Sem permissão para esta clínica.', status: 403 };
  if (!(await temAcessoAClinica(sessao, clinicaId))) return { erro: 'Sem permissão para esta clínica.', status: 403 };

  if (CAMINHO_CLINICA.test(caminho)) {
    if (acao === 'gravar' && !(await ehAdminDaClinica(sessao, clinicaId))) return { erro: 'Só o administrador da clínica troca a logo.', status: 403 };
  } else if (CAMINHO_FOTO_PACIENTE.test(caminho)) {
    if (acao === 'gravar' && !(await temAlgumModulo(sessao, clinicaId, ['agenda', 'ficha_paciente']))) {
      return { erro: 'Você não pode trocar a foto do paciente nesta clínica.', status: 403 };
    }
  } else if (!(await temAlgumModulo(sessao, clinicaId, ['ficha_paciente']))) {
    return { erro: 'Você não tem acesso à ficha dos pacientes nesta clínica.', status: 403 };
  }
  return dona;
}

/** Foto de perfil: só a própria, e só de quem trabalha em alguma clínica. */
async function autorizarAvatar(sessao: Sessao, caminho: string): Promise<Recusa | null> {
  const dono = caminho.match(CAMINHO_AVATAR)?.[1];
  if (!dono || dono.toLowerCase() !== sessao.userId.toLowerCase()) return { erro: 'Sem permissão para esta foto.', status: 403 };
  if (ehSuperAdmin(sessao)) return null;
  const { count, error } = await sessao.admin
    .from('profissionais_clinicas')
    .select('clinica_id', { count: 'exact', head: true })
    .eq('profissional_id', sessao.prof.id);
  if (error) throw new Error(error.message);
  if (!count) return { erro: 'Sua conta ainda não está vinculada a uma clínica.', status: 403 };
  return null;
}

/** Enviar, trocar ou apagar. */
async function autorizarGravacao(sessao: Sessao, caminho: string): Promise<Recusa | { clinicaId: number | null }> {
  if (CAMINHO_AVATAR.test(caminho)) {
    const recusa = await autorizarAvatar(sessao, caminho);
    return recusa ?? { clinicaId: null };
  }
  return autorizarClinica(sessao, caminho, 'gravar');
}

/**
 * Em modo de consulta o arquivo da clínica não sobe nem é apagado: aqui se grava
 * com a chave de serviço, que passa pelo gatilho do banco. Foto de perfil (sem
 * clínica) segue livre, como o perfil no banco.
 */
async function barradaPelaAssinatura(sessao: Sessao, clinicaId: number | null) {
  if (clinicaId == null) return null;
  return escritaBarrada(sessao.admin, clinicaId, 'erro');
}

async function usoDaClinica(admin: Admin, clinicaId: number) {
  const [{ data: usado, error }, { data: clinica, error: erroClinica }] = await Promise.all([
    admin.rpc('armazenamento_uso_clinica', { p_clinica: clinicaId }),
    admin.from('clinicas').select('id, nome, limite_armazenamento_mb').eq('id', clinicaId).maybeSingle(),
  ]);
  if (error || erroClinica) throw new Error((error || erroClinica)?.message);
  return {
    clinicaId: String(clinicaId),
    nome: clinica?.nome || 'Clínica',
    usado: Number(usado || 0),
    limite: Number(clinica?.limite_armazenamento_mb || 0) * MB,
  };
}

async function usoDoProjeto(admin: Admin) {
  const { data, error } = await admin.rpc('armazenamento_uso_projeto');
  if (error) throw new Error(error.message);
  return Number(data || 0);
}

function formatar(bytes: number) {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1).replace('.', ',')} GB`;
  return `${Math.max(0, Math.round(bytes / MB))} MB`;
}

function formatarDecimal(bytes: number) {
  const gb = bytes / 1_000_000_000;
  if (gb >= 1) return `${gb.toFixed(1).replace('.', ',')} GB`;
  return `${Math.max(0, Math.round(bytes / 1_000_000))} MB`;
}

function validarArquivo(caminho: string, tamanho: number, contentType: string): Recusa | null {
  const regra = regraDoCaminho(caminho);
  if (!regra) return { erro: 'Caminho inválido.', status: 400 };
  if (!Number.isInteger(tamanho) || tamanho <= 0) return { erro: 'Arquivo vazio.', status: 400 };
  if (tamanho > regra.maximo) {
    return { erro: `Arquivo grande demais. O limite para este tipo é ${formatar(regra.maximo)}.`, status: 413 };
  }
  if (!regra.tipos.has(contentType)) return { erro: 'Tipo de arquivo não permitido.', status: 415 };
  if (!extensaoConfere(caminho, contentType)) return { erro: 'A extensão do arquivo não corresponde ao tipo.', status: 415 };
  return null;
}

/**
 * Área de espera. O arquivo sobe para cá com um nome que só vale para este
 * envio e só vai para o lugar definitivo depois de conferido: se a troca de
 * uma foto falhar no meio, a foto antiga continua lá. Fica no bucket privado e
 * nenhuma rota de leitura aceita este caminho.
 */
const PASTA_DE_ESPERA = 'envios/';
const caminhoDeEspera = (userId: string, caminho: string) => `${PASTA_DE_ESPERA}${userId}/${caminho}`;

/** Só foto de perfil troca de conteúdo no mesmo endereço. Documento, foto de HOF e logo têm nome novo a cada envio. */
function podeTrocar(caminho: string) {
  return CAMINHO_AVATAR.test(caminho) || CAMINHO_FOTO_PACIENTE.test(caminho);
}

function conteudoServe(caminho: string, lido: { bytes: Uint8Array; contentType: string }) {
  const regra = regraDoCaminho(caminho);
  if (!regra) return false;
  const tipo = tipoLimpo(lido.contentType);
  return regra.tipos.has(tipo) && extensaoConfere(caminho, tipo) && conteudoConfere(lido.bytes.subarray(0, BYTES_INSPECAO), tipo);
}

/** Sem conseguir apagar no R2, a linha fica: `assentarPendentes` tenta de novo, e o arquivo não sobra lá sem registro. */
async function descartar(admin: Admin, caminho: string): Promise<boolean> {
  try {
    await apagarDoR2(caminho);
    const { error } = await admin.from('armazenamento_objetos').delete().eq('caminho', caminho);
    if (error) throw error;
    return true;
  } catch (err) {
    await registrarFalha({ origem: 'api/armazenamento', extra: { etapa: 'descartar' } }, err);
    return false;
  }
}

async function reservar(sessao: Sessao, caminho: string, clinicaId: number | null, tamanho: number): Promise<Recusa | null> {
  const { data, error } = await sessao.admin.rpc('armazenamento_reservar', {
    p_caminho: caminho,
    p_clinica: clinicaId,
    p_bytes: tamanho,
    p_usuario: sessao.userId,
    p_teto: TETO_PROJETO,
    p_registrar: r2Configurado(),
    p_limite_dia: LIMITE_USUARIO_DIA,
    p_limite_mes: LIMITE_USUARIO_MES,
  });
  if (error) throw new Error(error.message);
  if (data === 'ok') return null;
  if (data === 'ritmo') return { erro: 'Muitos envios em pouco tempo. Espere alguns minutos e tente de novo.', status: 429 };
  if (data === 'usuario_dia') {
    return { erro: `Você chegou no limite de envios de hoje (${formatar(LIMITE_USUARIO_DIA)} em 24 horas). Tente de novo amanhã.`, status: 429 };
  }
  if (data === 'usuario_mes') {
    return { erro: `Você chegou no limite de envios do mês (${formatar(LIMITE_USUARIO_MES)} em 30 dias). Fale com o suporte se precisar de mais.`, status: 429 };
  }
  if (data === 'mes') return { erro: 'A conta chegou no limite mensal de envios. Fale com o suporte.', status: 429 };
  if (data === 'clinica' && clinicaId != null) {
    const uso = await usoDaClinica(sessao.admin, clinicaId);
    return {
      erro: `O armazenamento da clínica está cheio (${formatar(uso.usado)} de ${formatar(uso.limite)}). Apague arquivos antigos ou fale com o suporte para aumentar o limite.`,
      status: 413,
    };
  }
  const total = await usoDoProjeto(sessao.admin);
  return {
    erro: `O armazenamento da conta chegou no limite de segurança (${formatarDecimal(total)} de 9,5 GB). Apague arquivos antigos antes de enviar mais.`,
    status: 413,
  };
}

/**
 * Envio que ganhou link e nunca foi confirmado continua contando na cota.
 * Depois de 10 min, sai da área de espera e a cota volta. Linha sem confirmar
 * fora da área de espera é de um envio feito antes de ela existir: se o
 * arquivo chegou inteiro, vale; senão, sai.
 */
async function assentarPendentes(admin: Admin) {
  const limite = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from('armazenamento_objetos')
    .select('caminho, bytes')
    .eq('confirmado', false)
    .lt('atualizado_em', limite)
    .limit(20);
  if (error) throw error;
  for (const item of data || []) {
    if (item.caminho.startsWith(PASTA_DE_ESPERA)) {
      // Se o R2 não responde, insistir nos outros gastaria o tempo do envio que a pessoa está esperando.
      if (!(await descartar(admin, item.caminho))) return;
      continue;
    }
    const real = await tamanhoNoR2(item.caminho);
    const lido = real > 0 && real <= Number(item.bytes) ? await lerDoR2(item.caminho) : null;
    if (!lido || !conteudoServe(item.caminho, lido)) {
      if (!(await descartar(admin, item.caminho))) return;
    } else {
      const { error: erroConta } = await admin.from('armazenamento_objetos')
        .update({ bytes: real, confirmado: true })
        .eq('caminho', item.caminho)
        .eq('confirmado', false);
      if (erroConta) throw erroConta;
    }
  }
}

export async function listarUso(req: Request) {
  const quem = await exigirProfissional(req);
  if ('negado' in quem) return quem.negado;
  const pedida = new URL(req.url).searchParams.get('clinicaId');
  try {
    let ids: number[];
    if (pedida && /^\d+$/.test(pedida)) {
      if (!(await temAcessoAClinica(quem, pedida))) {
        return NextResponse.json({ erro: 'Sem permissão para esta clínica.' }, { status: 403 });
      }
      ids = [Number(pedida)];
    } else {
      const { data, error } = await quem.admin.from('profissionais_clinicas').select('clinica_id').eq('profissional_id', quem.prof.id).order('clinica_id').limit(20);
      if (error) throw new Error(error.message);
      ids = (data || []).map((v) => Number(v.clinica_id));
    }
    const [clinicas, total, envios] = await Promise.all([
      Promise.all(ids.map((id) => usoDaClinica(quem.admin, id))),
      usoDoProjeto(quem.admin),
      quem.admin.rpc('armazenamento_envios_usuario', { p_usuario: quem.userId }),
    ]);
    if (envios.error) throw new Error(envios.error.message);
    const linha = (Array.isArray(envios.data) ? envios.data[0] : envios.data) as { dia?: number; mes?: number } | null;
    return NextResponse.json({
      clinicas,
      total,
      teto: TETO_PROJETO,
      usuario: {
        dia: Number(linha?.dia || 0),
        mes: Number(linha?.mes || 0),
        limiteDia: LIMITE_USUARIO_DIA,
        limiteMes: LIMITE_USUARIO_MES,
      },
    });
  } catch (err) {
    return falha(err, 'Falha ao medir o armazenamento.');
  }
}

type Corpo = { acao?: string; caminho?: string; caminhos?: string[]; tamanho?: number; upsert?: boolean; contentType?: string };

export async function tratarPost(req: Request) {
  const quem = await exigirProfissional(req);
  if ('negado' in quem) return quem.negado;
  const body = await req.json().catch(() => ({})) as Corpo;
  const acao = body.acao || 'preparar';
  try {
    if (acao === 'confirmar') return await confirmar(quem, body);
    if (acao === 'apagar') return await apagar(quem, body);
    return await preparar(quem, body);
  } catch (err) {
    return falha(err, `Falha inesperada (${acao === 'confirmar' || acao === 'apagar' ? acao : 'preparar'}).`);
  }
}

async function preparar(sessao: Sessao, body: Corpo) {
  const caminho = String(body.caminho || '');
  const tamanho = Number(body.tamanho);
  const contentType = String(body.contentType || '').toLowerCase();

  const invalido = validarArquivo(caminho, tamanho, contentType);
  if (invalido) return negar(invalido);

  const acesso = await autorizarGravacao(sessao, caminho);
  if ('erro' in acesso) return negar(acesso);
  const barrada = await barradaPelaAssinatura(sessao, acesso.clinicaId);
  if (barrada) return barrada;

  const espera = caminhoDeEspera(sessao.userId, caminho);
  try {
    // Limpeza de carona: se falhar, o envio da pessoa segue.
    if (r2Configurado()) await assentarPendentes(sessao.admin).catch((err) => registrarFalha({ origem: 'api/armazenamento', extra: { etapa: 'limpar espera' } }, err));
    if (!podeTrocar(caminho) && await jaExiste(sessao.admin, caminho)) return negar(JA_EXISTE);
    const recusa = await reservar(sessao, r2Configurado() ? espera : caminho, acesso.clinicaId, tamanho);
    if (recusa) return negar(recusa);
  } catch (err) {
    return falha(err, 'Falha ao medir o armazenamento.');
  }

  if (!r2Configurado()) {
    if (CAMINHO_AVATAR.test(caminho)) return NextResponse.json({ modo: 'supabase-avatar', urlPublica: urlProxyPublica(caminho) });
    const { data, error } = await sessao.admin.storage.from('arquivos_ortus').createSignedUploadUrl(caminho, { upsert: podeTrocar(caminho) });
    if (error || !data) return falha(error ?? new Error('link de envio vazio'), 'Falha ao liberar o envio.');
    return NextResponse.json({
      modo: 'supabase',
      caminho: data.path,
      token: data.token,
      urlPublica: ehCaminhoPublico(caminho) ? urlProxyPublica(caminho) : null,
    });
  }

  try {
    const url = await urlDeEnvio(espera, contentType, tamanho);
    return NextResponse.json({ modo: 'r2', url, caminho });
  } catch (err) {
    return falha(err, 'Falha ao liberar o envio.');
  }
}

const JA_EXISTE: Recusa = { erro: 'Já existe um arquivo com este nome. Envie de novo com outro nome.', status: 409 };

async function jaExiste(admin: Admin, caminho: string) {
  const { data, error } = await admin.from('armazenamento_objetos').select('confirmado').eq('caminho', caminho).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.confirmado === true;
}

async function confirmar(sessao: Sessao, body: Corpo) {
  if (!r2Configurado()) return NextResponse.json({ erro: 'Cloudflare R2 não está configurado.' }, { status: 400 });
  const caminho = String(body.caminho || '');
  const regra = regraDoCaminho(caminho);
  if (!regra) return NextResponse.json({ erro: 'Caminho inválido.' }, { status: 400 });

  const acesso = await autorizarGravacao(sessao, caminho);
  if ('erro' in acesso) return negar(acesso);
  // O modo de consulta já foi conferido em preparar (o link vale 60 s); recusar aqui não tiraria o arquivo do R2.

  const espera = caminhoDeEspera(sessao.userId, caminho);
  const { data: reserva, error: reservaErr } = await sessao.admin
    .from('armazenamento_objetos')
    .select('bytes')
    .eq('caminho', espera)
    .maybeSingle();
  if (reservaErr) return falha(reservaErr, 'Falha ao conferir o envio.');
  if (!reserva) return NextResponse.json({ erro: 'Envio não encontrado. Tente de novo.' }, { status: 400 });

  try {
    // Confere o tamanho antes de baixar: o limite de cada tipo é no máximo 10 MB.
    const real = await tamanhoNoR2(espera);
    if (real <= 0) return NextResponse.json({ erro: 'O envio não chegou ao armazenamento.' }, { status: 400 });
    if (real > Number(reserva.bytes) || real > regra.maximo) {
      await descartar(sessao.admin, espera);
      return NextResponse.json({ erro: 'O arquivo enviado é maior que o permitido.' }, { status: 413 });
    }
    const lido = await lerDoR2(espera);
    if (!lido) return NextResponse.json({ erro: 'O envio não chegou ao armazenamento.' }, { status: 400 });
    if (!conteudoServe(caminho, lido)) {
      await descartar(sessao.admin, espera);
      return NextResponse.json({ erro: 'O conteúdo do arquivo não corresponde ao tipo informado.' }, { status: 415 });
    }
    if (!podeTrocar(caminho) && await jaExiste(sessao.admin, caminho)) {
      await descartar(sessao.admin, espera);
      return negar(JA_EXISTE);
    }
    // Grava os mesmos bytes que acabou de conferir. Até aqui o arquivo antigo não foi tocado.
    await gravarNoR2(caminho, lido.bytes, tipoLimpo(lido.contentType));
    const { error } = await sessao.admin.from('armazenamento_objetos').upsert({
      caminho,
      clinica_id: acesso.clinicaId,
      bytes: lido.bytes.byteLength,
      confirmado: true,
      usuario_id: sessao.userId,
      atualizado_em: new Date().toISOString(),
    }, { onConflict: 'caminho' });
    if (error) return falha(error, 'Falha ao registrar o arquivo.');
    await descartar(sessao.admin, espera);
  } catch (err) {
    return falha(err, 'Falha ao conferir o arquivo.');
  }

  // A foto nova já está no privado: a cópia de antes da mudança não fica aberta no bucket público.
  if (CAMINHO_FOTO_PACIENTE.test(caminho)) {
    await apagarCopiaAntiga(caminho).catch((err) => registrarFalha({ origem: 'api/armazenamento', extra: { etapa: 'apagar cópia pública da foto' } }, err));
  }

  return NextResponse.json({ urlPublica: ehCaminhoPublico(caminho) ? urlPublicaR2(caminho) : null });
}

async function apagar(sessao: Sessao, body: Corpo) {
  const caminhos = Array.isArray(body.caminhos) ? body.caminhos.map(String).slice(0, 50) : [];
  if (!caminhos.length) return NextResponse.json({ erro: 'Nenhum arquivo informado.' }, { status: 400 });

  // Confere todos antes de apagar o primeiro: recusa no meio deixaria parte dos arquivos sem volta.
  const clinicas = new Set<number>();
  for (const caminho of caminhos) {
    const acesso = await autorizarGravacao(sessao, caminho);
    if ('erro' in acesso) return negar(acesso);
    if (acesso.clinicaId != null) clinicas.add(acesso.clinicaId);
  }
  for (const clinicaId of clinicas) {
    const barrada = await barradaPelaAssinatura(sessao, clinicaId);
    if (barrada) return barrada;
  }

  for (const caminho of caminhos) {
    if (r2Configurado()) {
      try {
        await apagarDoR2(caminho);
      } catch (err) {
        return falha(err, 'Não foi possível apagar o arquivo.');
      }
    }
    // Cópia de antes do R2 (ou o próprio arquivo, sem R2). Se ela ficasse, a leitura cairia nela. Não haver cópia não é erro.
    const { error: erroStorage } = caminho.startsWith('avatares/')
      ? await sessao.admin.storage.from('avatars').remove([caminho.slice('avatares/'.length)])
      : await sessao.admin.storage.from('arquivos_ortus').remove([caminho]);
    if (erroStorage && !/not found/i.test(erroStorage.message)) return falha(erroStorage, 'Não foi possível apagar o arquivo.');
    const { error } = await sessao.admin.from('armazenamento_objetos').delete().eq('caminho', caminho);
    if (error) return falha(error, 'Falha ao tirar o arquivo da conta de espaço.');
  }

  return NextResponse.json({ ok: true });
}

type Lido = { bytes: Uint8Array; contentType: string };

export async function lerArquivoPrivado(sessao: Sessao, caminho: string): Promise<Recusa | Lido> {
  try {
    const acesso = await autorizarClinica(sessao, caminho, 'ler');
    if ('erro' in acesso) return acesso;
  } catch (err) {
    await registrarFalha({ origem: 'api/armazenamento/ler', extra: { etapa: 'permissao' } }, err);
    return { erro: ERRO_INTERNO, status: 500 };
  }
  const lido = await lerBytes(sessao.admin, caminho);
  if ('erro' in lido) return lido;
  return { bytes: lido.bytes, contentType: tipoSeguroParaServir(caminho, lido.contentType) || 'application/octet-stream' };
}

export async function lerArquivoPublico(caminho: string): Promise<Recusa | Lido> {
  if (!ehCaminhoPublico(caminho)) return { erro: 'Não encontrado.', status: 404 };
  const lido = await lerBytes(createSupabaseAdmin(), caminho, true);
  if ('erro' in lido) return lido;
  const tipo = tipoSeguroParaServir(caminho, lido.contentType);
  if (!tipo) return { erro: 'Não encontrado.', status: 404 };
  return { bytes: lido.bytes, contentType: tipo };
}

/**
 * Só toca o R2 quando o banco diz que o arquivo está lá: caminho inventado não gera leitura paga.
 * Na rota pública (visitante sem login), sem registro também não há download do Supabase.
 */
async function lerBytes(admin: Admin, caminho: string, publico = false): Promise<Recusa | Lido> {
  if (r2Configurado()) {
    const { data: registro, error: erroRegistro } = await admin
      .from('armazenamento_objetos')
      .select('caminho, confirmado')
      .eq('caminho', caminho)
      .maybeSingle();
    if (erroRegistro) {
      await registrarFalha({ origem: 'api/armazenamento/ler', extra: { etapa: 'registro', publico } }, erroRegistro);
      return { erro: ERRO_INTERNO, status: 500 };
    }
    if (registro && !registro.confirmado) return { erro: 'Arquivo indisponível.', status: 404 };
    if (!registro && publico) return { erro: 'Não encontrado.', status: 404 };
    if (registro) {
      try {
        const arquivo = await lerDoR2(caminho);
        if (arquivo) return arquivo;
      } catch (err) {
        await registrarFalha({ origem: 'api/armazenamento/ler', extra: { publico } }, err);
        return { erro: ERRO_INTERNO, status: 500 };
      }
    }
  }

  const bucket = caminho.startsWith('avatares/') ? 'avatars' : 'arquivos_ortus';
  const chave = caminho.startsWith('avatares/') ? caminho.slice('avatares/'.length) : caminho;
  const { data, error } = await admin.storage.from(bucket).download(chave);
  if (error || !data) return { erro: 'Arquivo indisponível.', status: 404 };
  return { bytes: new Uint8Array(await data.arrayBuffer()), contentType: data.type || 'application/octet-stream' };
}
