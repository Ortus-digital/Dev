'use client';

/** Seção "Orçamentos" da ficha do paciente: os orçamentos dele e o botão de criar um novo. */
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useLeitura } from '@/components/financeiro/useLeitura';
import ContatoAoVoltar from '@/components/orcamentos/ContatoAoVoltar';
import EditorOrcamento from '@/components/orcamentos/EditorOrcamento';
import DetalheOrcamento from '@/components/orcamentos/DetalheOrcamento';
import { useClinica } from '@/app/context/ClinicaContext';
import { fetchUserEquipe, type ProfissionalEquipe } from '@/lib/clinicScoped';
import { listarOrcamentos } from '@/lib/db/orcamentos';
import {
  COR_STATUS_ORCAMENTO,
  ROTULO_STATUS_ORCAMENTO,
  formatarDia,
  formatarDinheiro,
  statusEfetivo,
  type Orcamento,
  type OrcamentoItem,
} from '@/lib/orcamentos';
import { hojeNoFuso } from '@/lib/fuso';
import { useMeuProfissionalId } from '@/lib/meuProfissional';

type Props = {
  pacienteId: string;
  pacienteNome: string;
  clinicaId: number | null;
  clinicaNome: string | null;
  /** Depois de aprovar ou desfazer: a ficha recarrega os tratamentos e os débitos. */
  onMudou?: () => void;
};

export default function OrcamentosDoPaciente({ pacienteId, pacienteNome, clinicaId, clinicaNome, onMudou }: Props) {
  const meuId = useMeuProfissionalId();
  const { clinics } = useClinica();
  // Quem mudou de unidade deixa o orçamento na antiga. Para quem entra nas duas ele continua aqui, com o nome de lá: sem
  // isso a ficha dizia que não havia nenhum, e o trabalho era feito de novo.
  const unidades = clinicaId ? [...new Set([clinicaId, ...clinics.map((c) => Number(c.id))])] : [];
  const nomeDaUnidade = (id: number) => (id === clinicaId ? clinicaNome : clinics.find((c) => Number(c.id) === id)?.nome ?? null);
  const [equipe, setEquipe] = useState<ProfissionalEquipe[]>([]);
  const [editor, setEditor] = useState<{ orcamento: Orcamento | null; itens: OrcamentoItem[] } | null>(null);
  const [aberto, setAberto] = useState<Orcamento | null>(null);
  const { dados: orcamentos, erro, recarregar } = useLeitura(
    `${unidades.join(',')}|${pacienteId}`,
    async () => listarOrcamentos({ clinicaIds: unidades, pacienteId }),
    'Não foi possível carregar os orçamentos. Tente de novo.',
  );
  // O popup acompanha cada leitura nova: aprovado em outra tela, ele muda aqui também.
  useEffect(() => {
    if (orcamentos) setAberto((atual) => (atual ? orcamentos.find((o) => o.id === atual.id) ?? atual : atual));
  }, [orcamentos]);
  useEffect(() => { void fetchUserEquipe().then(setEquipe).catch(() => setEquipe([])); }, []);

  const hoje = hojeNoFuso();

  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-3 sm:p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-neutral-900">Orçamentos</h3>
        <button
          type="button"
          onClick={() => setEditor({ orcamento: null, itens: [] })}
          disabled={!clinicaId}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-8 sm:px-2.5"
        >
          <Plus size={14} /> Novo orçamento
        </button>
      </div>
      {erro && (
        <div className="mb-2 flex flex-wrap items-center gap-3 rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-700" role="alert">
          <span className="min-w-0 flex-1">{erro}{orcamentos ? ' A lista abaixo é da última leitura.' : ''}</span>
          <button type="button" onClick={recarregar} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium hover:bg-neutral-50 sm:h-8">Tentar de novo</button>
        </div>
      )}
      {orcamentos === null ? (!erro && <div className="h-12 animate-pulse rounded-md bg-neutral-100" />) : orcamentos.length === 0 ? (
        <p className="py-4 text-center text-sm text-neutral-400">Nenhum orçamento nesta clínica.</p>
      ) : (
        <ul className="divide-y divide-neutral-100">
          {orcamentos.map((o) => {
            const s = statusEfetivo(o, hoje);
            return (
              <li key={o.id}>
                <button type="button" onClick={() => setAberto(o)} className="flex min-h-[44px] w-full items-center justify-between gap-3 py-2 text-left">
                  <span className="min-w-0">
                    <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-medium ${COR_STATUS_ORCAMENTO[s]}`}>{ROTULO_STATUS_ORCAMENTO[s]}</span>
                    <span className="text-xs text-neutral-500">criado em {formatarDia(o.created_at)} · válido até {formatarDia(o.validade)}{o.clinica_id !== clinicaId && ` · ${nomeDaUnidade(o.clinica_id) || 'outra unidade'}`}</span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-neutral-900">{formatarDinheiro(o.valor_total)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <EditorOrcamento
        open={editor !== null}
        onClose={() => setEditor(null)}
        clinicaId={clinicaId}
        clinicas={clinicaId ? [{ id: clinicaId, nome: clinicaNome || 'Clínica' }] : []}
        paciente={{ id: pacienteId, nome: pacienteNome }}
        orcamento={editor?.orcamento ?? null}
        itens={editor?.itens ?? []}
        equipe={equipe}
        meuProfissionalId={meuId}
        onSalvo={(orc) => { recarregar(); setAberto(orc); }}
      />
      <DetalheOrcamento
        open={aberto !== null}
        onClose={() => setAberto(null)}
        orcamento={aberto}
        equipe={equipe}
        clinicaNome={aberto ? nomeDaUnidade(aberto.clinica_id) : clinicaNome}
        meuProfissionalId={meuId}
        onEditar={(orc, itens) => { setAberto(null); setEditor({ orcamento: orc, itens }); }}
        onMudou={() => { recarregar(); onMudou?.(); }}
      />
      <ContatoAoVoltar pacienteId={pacienteId} feitoPor={meuId} onSalvo={recarregar} />
    </div>
  );
}
