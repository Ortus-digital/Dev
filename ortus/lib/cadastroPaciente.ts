type Linha = Record<string, unknown>;

/** Colunas que a aba Dados edita. Foto e ficha clínica têm gravação própria. */
const COLUNAS_DO_CADASTRO = [
  'nome', 'sexo', 'data_nascimento', 'cpf', 'telefone', 'email', 'clinica_id', 'plano_id',
  'cep', 'rua', 'numero', 'complemento', 'bairro', 'cidade', 'uf',
  'responsavel_nome', 'responsavel_parentesco', 'responsavel_telefone',
] as const;

/**
 * Só as colunas que a pessoa mudou: gravar a linha inteira desfaria o que outra pessoa mudou no
 * mesmo cadastro. Campo limpo vira nulo (data em branco como texto o banco recusa).
 */
export function mudancasDoCadastro(antes: Linha, depois: Linha): Linha {
  const saida: Linha = {};
  const limpo = (v: unknown) => (v === undefined || v === null || String(v).trim() === '' ? null : v);
  for (const coluna of COLUNAS_DO_CADASTRO) {
    const de = limpo(antes[coluna]);
    const para = limpo(depois[coluna]);
    if (String(de ?? '') === String(para ?? '')) continue;
    saida[coluna] = coluna === 'clinica_id' && para !== null ? Number(para) : para;
  }
  return saida;
}
