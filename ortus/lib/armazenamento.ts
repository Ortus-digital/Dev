import { avisarMudancaNaAssinatura } from '@/lib/assinaturaCliente';
import { caminhoFotoPaciente, extrairCaminhoArquivo } from '@/lib/caminhosArquivo';
import { login } from '@/lib/login';

export { extrairCaminhoArquivo };
export const EVENTO_ARMAZENAMENTO = 'ortus:armazenamento';

export type UsoArmazenamento = { clinicaId: string; nome: string; usado: number; limite: number };
export type EnviosUsuario = { dia: number; mes: number; limiteDia: number; limiteMes: number };
export type ResumoArmazenamento = { clinicas: UsoArmazenamento[]; total: number; teto: number; usuario: EnviosUsuario | null };

async function cabecalhos() {
  const { sessao: session } = await login.sessao();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session?.access_token || ''}`,
  };
}

function disparar() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENTO_ARMAZENAMENTO));
}

/** Frase escrita pela rota do Ortus ("O armazenamento da clínica está cheio…"): `fraseDeErro` deixa passar. */
const recusa = (frase: string) => Object.assign(new Error(frase), { code: 'P0001' });

function comVersao(url: string) {
  return `${url}${url.includes('?') ? '&' : '?'}v=${Date.now()}`;
}

async function pedir(body: unknown) {
  const resposta = await fetch('/api/armazenamento', {
    method: 'POST',
    headers: await cabecalhos(),
    body: JSON.stringify(body),
  });
  const dados = await resposta.json().catch(() => ({}));
  // 402 = modo de consulta: a faixa de assinatura confere de novo e aparece na hora.
  if (resposta.status === 402) avisarMudancaNaAssinatura();
  if (!resposta.ok) throw recusa(dados.erro || 'Não foi possível enviar o arquivo.');
  return dados as { modo?: 'r2' | 'disco' | 'local'; url?: string; urlPublica?: string | null };
}

/** No aplicativo o arquivo fica neste computador, e o programa manda ao site quando há internet. */
async function gravarNoComputador(caminho: string, arquivo: Blob, contentType: string): Promise<string | null> {
  const { Authorization } = await cabecalhos();
  const envio = await fetch(`/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`, {
    method: 'PUT',
    headers: { Authorization, 'Content-Type': contentType },
    body: arquivo,
  });
  const gravado = await envio.json().catch(() => ({})) as { erro?: string; urlPublica?: string | null };
  if (!envio.ok) throw recusa(gravado.erro || 'Não foi possível salvar o arquivo neste computador.');
  return gravado.urlPublica ?? null;
}

/** No site, o endereço que veio com a autorização diz onde entregar (R2 ou o próprio servidor) e só vale para este arquivo. */
async function entregarNoSite(url: string, caminho: string, arquivo: Blob, contentType: string): Promise<string | null> {
  const envio = await fetch(url, { method: 'PUT', body: arquivo, headers: { 'Content-Type': contentType } });
  if (!envio.ok) throw new Error('Não foi possível enviar o arquivo.');
  return (await pedir({ acao: 'confirmar', caminho })).urlPublica ?? null;
}

/**
 * Envia um arquivo da clínica (pacientes/<id>/... ou clinicas/<id>/...) ou a
 * foto de perfil de quem está usando. Devolve a URL pública quando há uma: logo
 * e foto de perfil. Foto de paciente, documento e HOF devolvem null.
 */
export async function enviarArquivoClinica(caminho: string, arquivo: Blob, opcoes: { contentType?: string } = {}): Promise<string | null> {
  const contentType = (opcoes.contentType || arquivo.type || 'application/octet-stream').toLowerCase();
  const { modo, url } = await pedir({ caminho, tamanho: arquivo.size, contentType });
  const publica = modo === 'local'
    ? await gravarNoComputador(caminho, arquivo, contentType)
    : await entregarNoSite(url || '', caminho, arquivo, contentType);
  disparar();
  return publica ? comVersao(publica) : null;
}

/**
 * Foto de perfil do paciente. Fica no armazenamento privado e só abre pela rota
 * autenticada (hooks/useFotoPaciente). Devolve o novo valor de `pacientes.foto_url`:
 * o caminho interno com a versão, que muda a cada envio.
 */
export async function enviarFotoPaciente(pacienteId: string, foto: Blob): Promise<string> {
  const caminho = caminhoFotoPaciente(pacienteId);
  if (!caminho) throw new Error('Não foi possível salvar a foto.');
  await enviarArquivoClinica(caminho, foto, { contentType: 'image/jpeg' });
  return comVersao(caminho);
}

/** Foto de perfil da pessoa logada. Não entra na cota da clínica. */
export async function enviarAvatarPerfil(userId: string, arquivo: Blob): Promise<string> {
  const url = await enviarArquivoClinica(`avatares/${userId}/avatar.jpg`, arquivo, { contentType: 'image/jpeg' });
  if (!url) throw new Error('Não foi possível publicar a foto.');
  return url;
}

export async function apagarArquivosClinica(caminhos: string[]) {
  if (!caminhos.length) return;
  const resposta = await fetch('/api/armazenamento', {
    method: 'POST',
    headers: await cabecalhos(),
    body: JSON.stringify({ acao: 'apagar', caminhos }),
  });
  const dados = await resposta.json().catch(() => ({}));
  if (resposta.status === 402) avisarMudancaNaAssinatura();
  if (!resposta.ok) throw recusa(dados.erro || 'Não foi possível apagar o arquivo.');
  disparar();
}

export async function baixarArquivoClinica(caminho: string): Promise<Blob> {
  const { Authorization } = await cabecalhos();
  const resposta = await fetch(`/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`, {
    headers: { Authorization },
  });
  if (!resposta.ok) {
    const dados = await resposta.json().catch(() => ({}));
    throw recusa((dados as { erro?: string }).erro || 'Arquivo indisponível.');
  }
  return resposta.blob();
}

export async function carregarUsoArmazenamento(clinicaId?: string | null): Promise<ResumoArmazenamento> {
  const consulta = clinicaId ? `?clinicaId=${encodeURIComponent(clinicaId)}` : '';
  const resposta = await fetch(`/api/armazenamento${consulta}`, { headers: await cabecalhos(), cache: 'no-store' });
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) throw recusa((dados as { erro?: string }).erro || 'Não foi possível medir o armazenamento.');
  const corpo = dados as { clinicas?: UsoArmazenamento[]; total?: number; teto?: number; usuario?: Partial<EnviosUsuario> };
  const usuario = corpo.usuario && Number(corpo.usuario.limiteDia) > 0
    ? {
      dia: Number(corpo.usuario.dia) || 0,
      mes: Number(corpo.usuario.mes) || 0,
      limiteDia: Number(corpo.usuario.limiteDia),
      limiteMes: Number(corpo.usuario.limiteMes) || 0,
    }
    : null;
  return {
    clinicas: Array.isArray(corpo.clinicas) ? corpo.clinicas : [],
    total: Number(corpo.total) || 0,
    teto: Number(corpo.teto) || 9_500_000_000,
    usuario,
  };
}

export function formatarBytesDecimais(bytes: number) {
  const gb = bytes / 1_000_000_000;
  if (gb >= 1) return `${gb.toFixed(1).replace('.', ',')} GB`;
  const mb = bytes / 1_000_000;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1).replace('.', ',')} MB`;
}

export function formatarBytes(bytes: number) {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace('.', ',')} GB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1).replace('.', ',')} MB`;
}
