import { lerTudo, type MontarPagina } from '@/lib/paginar';
import { baixarPlanilha, montarPlanilha, type Celula } from '@/lib/planilha';

// Quem chama entrega de onde ler: a nuvem ou, no aplicativo, o banco do computador.
type Db = { from: (table: string) => any };

type Plano = { id: string; nome: string; tipo: string };
type Especialidade = { id: string; nome: string };
type Tratamento = {
  id: number;
  nome: string;
  especialidade_id: string | null;
  valor_sugerido: number | string | null;
  custo_padrao: number | string | null;
  codigo_tuss_padrao: string | null;
  ativo: boolean;
};
type Preco = {
  plano_id: string;
  tratamento_id: number;
  valor: number | string | null;
  custo: number | string | null;
  codigo_tuss: string | null;
  ativo: boolean;
};

/** Um bloco por plano, com o Particular na frente. */
export function planilhaDeTratamentos({ planos, especialidades, tratamentos, precos }: {
  planos: Plano[];
  especialidades: Especialidade[];
  tratamentos: Tratamento[];
  precos: Preco[];
}): string {
  const nomeDaEspecialidade = new Map(especialidades.map((item) => [String(item.id), item.nome]));
  const precoDe = new Map(precos.map((item) => [`${item.plano_id}:${item.tratamento_id}`, item]));
  const dinheiro = (valor: number | string | null | undefined): Celula => (valor == null || valor === '' ? '' : Number(valor));
  const ordem = [
    ...planos.filter((plano) => plano.tipo === 'particular'),
    ...planos.filter((plano) => plano.tipo !== 'particular').sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
  ];
  const linhas = ordem.flatMap((plano) => tratamentos.map((tratamento): Celula[] => {
    const particular = plano.tipo === 'particular';
    const preco = precoDe.get(`${plano.id}:${tratamento.id}`);
    return [
      particular ? 'Particular' : plano.nome,
      nomeDaEspecialidade.get(String(tratamento.especialidade_id)) || '',
      tratamento.nome,
      ...(particular
        ? [dinheiro(tratamento.valor_sugerido), dinheiro(tratamento.custo_padrao), tratamento.codigo_tuss_padrao || '', tratamento.ativo ? 'sim' : 'não']
        : [dinheiro(preco?.valor), dinheiro(preco?.custo), preco?.codigo_tuss || '', preco?.ativo ? 'sim' : 'não']),
    ];
  }));
  return montarPlanilha(['Plano', 'Especialidade', 'Tratamento', 'Valor', 'Custo', 'Código TUSS', 'Ativo'], linhas);
}

/** A tabela de tratamentos da clínica, em planilha. Lê em páginas: planos × tratamentos passa fácil de mil linhas. */
export async function baixarTabelaTratamentos(db: Db, clinicaId: number) {
  const todos = <T,>(montar: (de: number, ate: number) => unknown) => lerTudo<T>(montar as MontarPagina<T>);
  const [planos, especialidades, tratamentos] = await Promise.all([
    todos<Plano>((de, ate) => db.from('planos').select('id, nome, tipo').eq('clinica_id', clinicaId).order('nome').order('id').range(de, ate)),
    todos<Especialidade>((de, ate) => db.from('especialidades').select('id, nome').eq('clinica_id', clinicaId).order('id').range(de, ate)),
    todos<Tratamento>((de, ate) => db.from('tratamentos_base')
      .select('id, nome, especialidade_id, valor_sugerido, custo_padrao, codigo_tuss_padrao, ativo')
      .eq('clinica_id', clinicaId).order('nome').order('id').range(de, ate)),
  ]);
  const ids = planos.map((plano) => plano.id);
  const precos = ids.length === 0 ? [] : await todos<Preco>((de, ate) => db.from('planos_tratamentos')
    .select('plano_id, tratamento_id, valor, custo, codigo_tuss, ativo')
    .in('plano_id', ids).order('plano_id').order('tratamento_id').range(de, ate));
  baixarPlanilha('tabela_tratamentos.csv', planilhaDeTratamentos({ planos, especialidades, tratamentos, precos }));
}
