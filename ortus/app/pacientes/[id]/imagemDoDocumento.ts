import { BYTES_INSPECAO, conteudoConfere } from '@/lib/assinaturaArquivo';

const EXTENSAO: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

/** Redesenha a imagem em JPG, com no máximo `maxDim` de lado. */
export async function comprimirImagem(arquivo: Blob, maxDim = 1200, qualidade = 0.8): Promise<Blob> {
  const url = URL.createObjectURL(arquivo);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const nova = new Image();
      nova.onload = () => resolve(nova);
      nova.onerror = () => reject(new Error('Não foi possível abrir esta imagem. Envie a foto em JPG ou PNG.'));
      nova.src = url;
    });
    const escala = Math.min(1, maxDim / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * escala);
    canvas.height = Math.round(img.height * escala);
    const tela = canvas.getContext('2d')!;
    // JPG não tem transparência: sem o fundo branco, o que é transparente sairia preto.
    tela.fillStyle = '#ffffff';
    tela.fillRect(0, 0, canvas.width, canvas.height);
    tela.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Falha ao comprimir'))), 'image/jpeg', qualidade);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Imagem de Documentos é guardada como veio: numa radiografia, o detalhe é o que importa. O tipo sai dos bytes, porque
 * foto salva do navegador ou do WhatsApp às vezes tem a extensão de outra, e o armazenamento a recusaria. O que não é
 * nenhum dos quatro formatos ainda pode abrir no navegador: vai convertido.
 */
export async function imagemParaGuardar(file: File): Promise<{ arquivo: Blob; tipo: string; extensao: string }> {
  const inicio = new Uint8Array(await file.slice(0, BYTES_INSPECAO).arrayBuffer());
  const tipo = Object.keys(EXTENSAO).find((t) => conteudoConfere(inicio, t));
  if (!tipo) return { arquivo: await comprimirImagem(file), tipo: 'image/jpeg', extensao: 'jpg' };
  return { arquivo: file.type === tipo ? file : new Blob([file], { type: tipo }), tipo, extensao: EXTENSAO[tipo] };
}

/** A imagem pequena que a lista mostra: a original de cada foto encheria a memória do celular. */
export const miniatura = (arquivo: Blob): Promise<Blob> => comprimirImagem(arquivo, 480, 0.75).catch(() => arquivo);
