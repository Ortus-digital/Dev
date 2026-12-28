// A porta de dados da API (POST /api/dados), com as linhas na memória: as funções das telas rodam de verdade, e o
// teste escolhe quando a internet cai.

/**
 * `linhasDe(tabela)` devolve a lista em que se lê e se grava. No que volta, o teste liga:
 *   perder   quantas gravações entram sem a resposta chegar à tela
 *   cair     a gravação nem chega ao banco
 *   barrar   a regra de acesso não deixa mudar: nenhuma linha volta, e não há erro
 */
export function portaFalsa(t, linhasDe) {
  const porta = { perder: 0, cair: false, barrar: false };
  t.mock.method(globalThis, 'fetch', async (alvo, { body } = {}) => {
    if (alvo !== '/api/dados') throw new TypeError('Failed to fetch');
    const { tabela, op, dados, filtros = [] } = JSON.parse(body);
    const grava = op !== 'select';
    if (grava && porta.cair) throw new TypeError('Failed to fetch');
    const linhas = linhasDe(tabela);
    const achadas = () => linhas.filter((l) => filtros.every(({ col, op: como, valor }) => (
      !['eq', 'is'].includes(como) || String(l[col] ?? null) === String(valor ?? null))));
    const responder = (corpo, status = 200) => {
      if (grava && porta.perder > 0) { porta.perder -= 1; throw new TypeError('Failed to fetch'); }
      return Response.json(corpo, { status });
    };
    if (op === 'insert') {
      const nova = { ...dados };
      if (nova.id == null) Object.assign(nova, { id: linhas.length + 1, created_at: new Date().toISOString() }); // o número é do banco
      if (linhas.some((l) => l.id === nova.id)) return responder({ code: '23505', message: 'duplicate key value violates unique constraint' }, 409);
      linhas.push(nova);
      return responder({ dados: [nova] });
    }
    if (op === 'update') {
      const mudam = porta.barrar ? [] : achadas();
      for (const l of mudam) Object.assign(l, dados, { updated_at: `${l.updated_at}+` });
      return responder({ dados: mudam });
    }
    return responder({ dados: achadas() });
  });
  return porta;
}
