'use client';

/** Financeiro > A receber: quanto está em aberto, o que venceu e quem deve, sem recorte de mês. */
import { useMemo, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import SegmentedControl from '@/components/ui/SegmentedControl';
import LinhaDaConta, { useAcoesDaConta } from '@/components/financeiro/AcoesDaConta';
import { usePatientSlideOver } from '@/components/PatientSlideOver';
import { estaVencida, resumoAReceber, type ContaAReceber } from '@/lib/aReceber';
import { diasEntre, nomeDoPaciente } from '@/lib/dinheiro';
import { formatarDinheiro } from '@/lib/orcamentos';
import { palavrasDaBusca, semAcento } from '@/lib/textoBusca';

type Props = {
  /** Vazio enquanto carrega. */
  contas: ContaAReceber[] | null;
  erro: string | null;
  hoje: string;
  /** Em "Todas as clínicas", o nome da unidade de cada conta. */
  nomeDaClinica?: (id: number) => string;
  /** Lê de novo, sem apagar o que está na tela. */
  onTentarDeNovo: () => void;
  onMudou: (mensagem: string) => void;
  onEditarManual: (conta: ContaAReceber) => void;
};

type Filtro = 'todas' | 'vencidas' | 'a_vencer';
const POR_VEZ = 50;
const cartao = 'rounded-xl border border-neutral-200 bg-white p-3 sm:p-4';

export default function AReceber({ contas, erro, hoje, nomeDaClinica, onTentarDeNovo, onMudou, onEditarManual }: Props) {
  const { openPatient } = usePatientSlideOver();
  const acoes = useAcoesDaConta(onMudou, onTentarDeNovo);
  const [filtro, setFiltro] = useState<Filtro>('todas');
  const [busca, setBusca] = useState('');
  const [abertos, setAbertos] = useState<string[]>([]);
  const [limite, setLimite] = useState(POR_VEZ);

  const geral = useMemo(() => resumoAReceber(contas ?? [], hoje), [contas, hoje]);
  const devedores = geral.pacientes.filter((p) => p.pacienteId).length;
  const pacientes = useMemo(() => {
    const palavras = palavrasDaBusca(busca).map(semAcento);
    const visiveis = (contas ?? []).filter((c) => (filtro === 'todas' || estaVencida(c, hoje) === (filtro === 'vencidas'))
      && palavras.every((palavra) => semAcento(`${c.paciente} ${c.descricao}`).includes(palavra)));
    return resumoAReceber(visiveis, hoje).pacientes;
  }, [contas, hoje, filtro, busca]);

  const numero = (rotulo: string, valor: number, detalhe: string, cor = 'text-neutral-900', largura = '') => (
    <section className={`${cartao} ${largura}`}>
      <p className="text-xs font-medium text-neutral-500">{rotulo}</p>
      {contas === null ? <div className="mt-2 h-7 w-28 animate-pulse rounded-md bg-neutral-100" /> : <p className={`mt-1 text-xl font-semibold tabular-nums ${cor}`}>{formatarDinheiro(valor)}</p>}
      <p className="mt-0.5 text-xs text-neutral-400">{detalhe}</p>
    </section>
  );

  if (erro && contas === null) {
    return (
      <div className={`${cartao} flex flex-col items-start gap-3`}>
        <p className="text-sm text-neutral-700">{erro}</p>
        <button type="button" onClick={onTentarDeNovo} className="inline-flex h-11 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:h-9">Tentar de novo</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {erro && (
        <div className={`${cartao} flex flex-wrap items-center gap-3 text-sm text-neutral-700`} role="alert">
          <span className="min-w-0 flex-1">{erro} Os números abaixo são da última leitura.</span>
          <button type="button" onClick={onTentarDeNovo} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:h-9">Tentar de novo</button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-3">
        {numero('A receber', geral.total, `${devedores} ${devedores === 1 ? 'paciente' : 'pacientes'}`, 'text-neutral-900', 'col-span-2 md:col-span-1')}
        {numero('Vencido', geral.vencido, 'Já passou da data', geral.vencido > 0 ? 'text-red-600' : 'text-neutral-900')}
        {numero('A vencer', geral.aVencer, 'Ainda dentro do prazo')}
      </div>
      <div className={`${cartao} flex flex-col gap-3 sm:flex-row sm:items-center`}>
        <SegmentedControl
          value={filtro}
          onChange={(v) => { setFiltro(v); setLimite(POR_VEZ); }}
          className="!h-[46px] sm:!h-10 sm:w-[20rem]"
          options={[{ value: 'todas', label: 'Todas' }, { value: 'vencidas', label: 'Vencidas' }, { value: 'a_vencer', label: 'A vencer' }]}
        />
        <div className="relative min-w-0 flex-1">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
          <input value={busca} onChange={(e) => { setBusca(e.target.value); setLimite(POR_VEZ); }} placeholder="Buscar paciente" aria-label="Buscar paciente ou descrição" className="h-10 w-full rounded-md border border-neutral-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-neutral-900" />
        </div>
      </div>
      {contas === null ? (
        Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-white" />)
      ) : pacientes.length === 0 ? (
        <p className="rounded-xl border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">{contas.length === 0 ? 'Ninguém deve nada agora.' : 'Nenhuma conta com esse filtro.'}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {pacientes.slice(0, limite).map((p) => {
            const aberto = abertos.includes(p.chave);
            const dias = diasEntre(p.maisAntiga, hoje);
            return (
              <li key={p.chave} className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
                <button type="button" aria-expanded={aberto} onClick={() => setAbertos((a) => (aberto ? a.filter((k) => k !== p.chave) : [...a, p.chave]))} className="flex min-h-[56px] w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-neutral-50 sm:px-4">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium text-neutral-900 sm:truncate">{p.pacienteId ? nomeDoPaciente(p.paciente, p.pacienteId) : 'Outras receitas em aberto'}</span>
                    <span className="mt-0.5 block text-xs text-neutral-500">
                      {p.contas.length} {p.contas.length === 1 ? 'conta' : 'contas'}
                      {dias > 0 && <span className="text-red-600"> · a mais antiga há {dias} {dias === 1 ? 'dia' : 'dias'}</span>}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-sm font-semibold tabular-nums text-neutral-900">{formatarDinheiro(p.total)}</span>
                  <ChevronDown size={16} className={`shrink-0 text-neutral-400 ${aberto ? 'rotate-180' : ''}`} />
                </button>
                {aberto && (
                  <div className="divide-y divide-neutral-100 border-t border-neutral-100">
                    {p.contas.map((c) => <LinhaDaConta key={c.id} conta={c} hoje={hoje} unidade={nomeDaClinica?.(c.clinicaId)} onAcao={acoes.abrir} onEditarManual={onEditarManual} />)}
                    {p.pacienteId && (
                      <div className="px-3 py-2 sm:px-4">
                        {p.paciente
                          ? <button type="button" onClick={() => openPatient(p.pacienteId)} className="inline-flex h-10 items-center text-xs font-medium text-neutral-600 hover:text-neutral-900 sm:h-8">Ver o paciente</button>
                          : <p className="text-xs text-neutral-600">O cadastro está em outra unidade da rede. Quem tem acesso a ela vê o nome e o telefone.</p>}
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {pacientes.length > limite && (
        <button type="button" onClick={() => setLimite((n) => n + POR_VEZ)} className="inline-flex h-11 items-center justify-center rounded-md border border-neutral-200 bg-white text-sm font-medium text-neutral-700 hover:bg-neutral-50 sm:h-10">Mostrar mais ({pacientes.length - limite})</button>
      )}
      {acoes.modais}
    </div>
  );
}
