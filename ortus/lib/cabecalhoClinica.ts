import { ehCaminhoPublico, urlProxyPublica } from '@/lib/caminhosArquivo';

/** Cabeçalho, logo e rodapé que saem nos impressos: Configurações > Geral e os dados da unidade. */
export type CabecalhoDaClinica = {
  nome: string;
  linhas: string[];
  rodape: string;
  /** Endereço da logo no próprio Ortus. Sem ela (ou se não carregar), o impresso sai com a marca do Ortus. */
  logo?: string | null;
};

const t = (valor: unknown) => (typeof valor === 'string' ? valor.trim() : '');

export function enderecoDaClinica(clinica: Record<string, unknown> | null | undefined): string {
  const c = clinica || {};
  const partes = [[t(c.rua), t(c.numero)].filter(Boolean).join(', '), t(c.bairro), [t(c.cidade), t(c.uf)].filter(Boolean).join('/')];
  return partes.filter(Boolean).join(' · ') || t(c.endereco);
}

/**
 * A logo guardada no Ortus, sempre pelo mesmo caminho interno. No aplicativo é ele que abre a cópia deste computador,
 * também sem internet. Endereço de fora não entra: imprimir uma receita não chama site nenhum.
 */
export function logoDaClinica(valor: unknown): string | null {
  const caminho = t(valor).split('?')[0].match(/clinicas\/\d+\/[^/]+$/)?.[0];
  return caminho && ehCaminhoPublico(caminho) ? urlProxyPublica(caminho) : null;
}

export function montarCabecalho(
  clinica: Record<string, unknown> | null | undefined,
  preferencias: Record<string, unknown> | null | undefined,
): CabecalhoDaClinica {
  const c = clinica || {};
  const p = preferencias || {};
  const cnpj = t(p.cnpj) || t(c.cnpj);
  const escrito = t(p.cabecalho_documentos).split('\n').map((l) => l.trim()).filter(Boolean);
  const logo = logoDaClinica(c.logo_url);
  return {
    nome: t(p.nome_clinica) || t(c.nome) || 'Clínica',
    linhas: [t(p.slogan), cnpj ? `CNPJ ${cnpj}` : '', ...(escrito.length ? escrito : [t(c.telefone), enderecoDaClinica(c)])].filter(Boolean),
    rodape: t(p.rodape_documentos),
    ...(logo ? { logo } : {}),
  };
}
