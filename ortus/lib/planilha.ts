/**
 * Planilha (CSV) que abre em colunas no Excel em português: ponto e vírgula entre as colunas, número com vírgula e
 * a marca de UTF-8 no começo, para os acentos.
 */

export type Celula = string | number | null | undefined;

function celula(valor: Celula): string {
  let texto: string;
  if (typeof valor === 'number') {
    texto = Number.isFinite(valor) ? valor.toFixed(2).replace('.', ',') : '';
  } else {
    texto = String(valor ?? '').replace(/\r?\n/g, ' ');
    // Texto que começa com = + - @ a planilha leria como fórmula.
    if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
  }
  return `"${texto.replace(/"/g, '""')}"`;
}

export function montarPlanilha(cabecalho: string[], linhas: Celula[][]): string {
  return '\uFEFF' + [cabecalho, ...linhas].map((linha) => linha.map(celula).join(';')).join('\n');
}

export function baixarPlanilha(nome: string, conteudo: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([conteudo], { type: 'text/csv;charset=utf-8' }));
  link.download = nome;
  link.click();
  URL.revokeObjectURL(link.href);
}

type Endereco = Partial<Record<'rua' | 'numero' | 'complemento' | 'bairro' | 'cidade' | 'uf' | 'cep' | 'endereco', string | null>>;

/** Endereço numa coluna só: "Rua das Flores, 100, ap 4 - Centro - Campinas/SP - CEP 13000-000". Cadastro antigo tem só o campo único. */
export function enderecoEmLinha(p: Endereco): string {
  const t = (valor: string | null | undefined) => (valor || '').trim();
  const partes = [
    [t(p.rua), t(p.numero), t(p.complemento)].filter(Boolean).join(', '),
    t(p.bairro),
    [t(p.cidade), t(p.uf)].filter(Boolean).join('/'),
    t(p.cep) ? `CEP ${t(p.cep)}` : '',
  ].filter(Boolean);
  return partes.join(' - ') || t(p.endereco);
}
