'use client';

/**
 * Configurações > Backup, para o dono da plataforma: as cópias de segurança e a
 * devolução do que foi apagado. Devolver nunca apaga nem altera o que existe,
 * e a tela mostra o que volta antes de gravar.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Plus, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react';
import CustomSelect from '@/components/ui/CustomSelect';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import MenuPontos from '@/components/ui/MenuPontos';
import Modal from '@/components/ui/Modal';
import SegmentedControl from '@/components/ui/SegmentedControl';
import {
  baixarCopia, clinicasDaCopia, criarCopia, devolverCopia, excluirCopia, listarCopias, soltarCopia,
  type ClinicaDaCopia, type CopiaDeSeguranca, type Devolucao,
} from '@/lib/backup';

const quando = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const tamanho = (kb: number | null) => (!kb ? '' : kb >= 1024 ? `${(kb / 1024).toFixed(1).replace('.', ',')} MB` : `${kb} KB`);

/** Nome que a pessoa conhece. O que não está aqui entra na soma de "outros registros". */
const NOMES: Array<[tabela: string, um: string, varios: string]> = [
  ['redes', 'rede', 'redes'], ['clinicas', 'clínica', 'clínicas'], ['faturas', 'fatura da assinatura', 'faturas da assinatura'],
  ['profissionais', 'pessoa da equipe', 'pessoas da equipe'],
  ['profissionais_clinicas', 'vínculo da equipe', 'vínculos da equipe'], ['pacientes', 'paciente', 'pacientes'],
  ['agendamentos', 'consulta', 'consultas'], ['paciente_evolucoes', 'evolução', 'evoluções'], ['paciente_anamneses', 'anamnese', 'anamneses'],
  ['paciente_documentos', 'documento', 'documentos'], ['paciente_tratamentos', 'tratamento', 'tratamentos'], ['paciente_debitos', 'débito', 'débitos'],
  ['orcamentos', 'orçamento', 'orçamentos'], ['orcamento_itens', 'item de orçamento', 'itens de orçamento'], ['despesas', 'despesa', 'despesas'],
  ['tarefas', 'tarefa', 'tarefas'], ['kanban_cartoes', 'pedido de prótese', 'pedidos de prótese'], ['lembretes_agenda', 'marca de lembrete', 'marcas de lembrete'],
];
const contar = (n: number, singular: string, plural: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? singular : plural}`;

function resumir(tabelas: Record<string, number>): string {
  const partes = NOMES.filter(([t]) => tabelas[t] > 0).map(([t, singular, plural]) => contar(tabelas[t], singular, plural));
  const outros = Object.entries(tabelas).filter(([t]) => !NOMES.some(([n]) => n === t)).reduce((s, [, n]) => s + n, 0);
  if (outros > 0) partes.push(contar(outros, 'outro registro', 'outros registros'));
  return partes.join(', ');
}

const BOTAO_ICONE = 'hidden h-8 w-8 items-center justify-center rounded-md border border-neutral-200 text-neutral-600 hover:bg-neutral-50 md:inline-flex';

export default function PainelBackup({ onTotal }: { onTotal: (total: number) => void }) {
  const { showAlert, showConfirm } = useCustomAlert();
  const [copias, setCopias] = useState<CopiaDeSeguranca[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  const [baixando, setBaixando] = useState<{ id: number; quanto: string } | null>(null);
  const [aberta, setAberta] = useState<CopiaDeSeguranca | null>(null);

  const carregar = useCallback(async () => {
    const r = await listarCopias();
    if (!r.ok) { setErro(r.erro); return; }
    setErro(null);
    setCopias(r.dados.copias);
    onTotal(r.dados.copias.length);
  }, [onTotal]);

  useEffect(() => { void carregar(); }, [carregar]);

  async function criar() {
    setCriando(true);
    const r = await criarCopia();
    setCriando(false);
    void carregar();
    if (!r.ok) { void showAlert(r.erro, { type: 'error' }); return; }
    const { copia } = r.dados;
    if (copia?.erro) void showAlert('A cópia foi feita, mas ainda não saiu do banco para o armazenamento. O Ortus tenta de novo sozinho na próxima madrugada.', { type: 'warning' });
    else void showAlert(copia?.concluido_em ? 'Cópia de segurança feita.' : 'A cópia foi feita e ainda está sendo guardada. Ela termina sozinha.', { type: 'success' });
  }

  async function excluir(c: CopiaDeSeguranca) {
    if (!(await showConfirm(`Excluir a cópia de ${quando(c.criado_em)}? Ela não volta.`, { title: 'Excluir cópia', type: 'error', confirmLabel: 'Excluir' }))) return;
    const r = await excluirCopia(c.id);
    if (!r.ok) { void showAlert(r.erro, { type: 'error' }); return; }
    void carregar();
  }

  async function baixar(c: CopiaDeSeguranca) {
    if (baixando) return;
    setBaixando({ id: c.id, quanto: '' });
    const r = await baixarCopia(c, (feitas, total) => setBaixando({ id: c.id, quanto: ` ${Math.floor((feitas / total) * 100)}%` }));
    setBaixando(null);
    if (!r.ok) void showAlert(r.erro, { type: 'error' });
  }

  const noBanco = copias?.some((c) => c.onde === 'banco' && c.concluido_em);

  return (
    <>
      <div className="mb-2 flex shrink-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-neutral-900">Cópias de segurança</h3>
          <p className="text-xs text-neutral-500">
            Uma por dia, automática, com todos os dados de todas as clínicas. Fotos e documentos ficam no armazenamento de arquivos e não entram aqui.
            {noBanco ? ' O armazenamento externo não está ligado: as cópias estão no próprio banco.' : ''}
          </p>
        </div>
        <button type="button" onClick={() => void criar()} disabled={criando} className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 sm:h-9">
          {criando ? <><Loader2 className="animate-spin" size={14} /> Copiando</> : <><Plus size={14} /> Fazer cópia agora</>}
        </button>
      </div>

      <div className="space-y-2 md:space-y-1.5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        {erro && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-700">
            <span className="min-w-0">{erro}</span>
            <button type="button" onClick={() => void carregar()} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border border-rose-200 bg-white px-3 text-sm font-medium sm:h-9"><RefreshCw size={14} /> Tentar de novo</button>
          </div>
        )}
        {!copias && !erro && Array.from({ length: 2 }).map((_, i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-neutral-50" />)}
        {copias?.length === 0 && (
          <div className="rounded-xl border border-dashed border-neutral-200 px-4 py-8 text-center text-sm text-neutral-500">Nenhuma cópia ainda. A primeira sai na próxima madrugada, ou agora pelo botão.</div>
        )}
        {copias?.map((c) => (
          <div key={c.id} className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-white py-2 pl-3 pr-1 md:gap-3 md:pr-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-sm font-medium text-neutral-900">{quando(c.criado_em)}</span>
                <span className="rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-600">{c.tipo === 'manual' ? 'manual' : 'automática'}</span>
                {!c.concluido_em && <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">{c.erro ? 'não terminou' : 'guardando'}</span>}
                {baixando?.id === c.id && <span role="status" className="text-[11px] text-neutral-500">Baixando{baixando.quanto}</span>}
              </div>
              <p className="break-words text-xs text-neutral-500 md:truncate">
                {[c.linhas != null ? `${c.linhas.toLocaleString('pt-BR')} registros` : '', tamanho(c.tamanho_kb), c.observacao].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className="shrink-0 md:hidden">
              <MenuPontos
                className="flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
                itens={[
                  { id: 'devolver', label: 'Trazer dados de volta', onClick: () => setAberta(c) },
                  { id: 'baixar', label: 'Baixar', onClick: () => { void baixar(c); } },
                  { id: 'excluir', label: 'Excluir', perigo: true, onClick: () => { void excluir(c); } },
                ]}
              />
            </div>
            <button type="button" onClick={() => void baixar(c)} disabled={baixando !== null} aria-label="Baixar cópia" title="Baixar" className={`${BOTAO_ICONE} disabled:opacity-50`}>{baixando?.id === c.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}</button>
            <button type="button" onClick={() => setAberta(c)} aria-label="Trazer dados de volta" title="Trazer dados de volta" className={BOTAO_ICONE}><RotateCcw size={14} /></button>
            <button type="button" onClick={() => void excluir(c)} aria-label="Excluir cópia" title="Excluir" className={`${BOTAO_ICONE} text-neutral-400 hover:text-rose-600`}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>

      {aberta && <ModalDevolver copia={aberta} onFechar={() => setAberta(null)} />}
    </>
  );
}

function ModalDevolver({ copia, onFechar }: { copia: CopiaDeSeguranca; onFechar: () => void }) {
  const { showAlert } = useCustomAlert();
  const [clinicas, setClinicas] = useState<ClinicaDaCopia[] | null>(null);
  const [clinica, setClinica] = useState('');
  const [alcance, setAlcance] = useState<'tudo' | 'pacientes'>('tudo');
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [previa, setPrevia] = useState<Devolucao | null>(null);
  const [ocupado, setOcupado] = useState<'conferindo' | 'gravando' | null>(null);
  const [chegou, setChegou] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  /** A cópia pode ter vindo do armazenamento para o banco: precisa sair de lá ao fechar. */
  const trazida = useRef(false);

  useEffect(() => {
    let vivo = true;
    void clinicasDaCopia(copia.id).then((r) => {
      if (!vivo) return;
      if (r.ok) setClinicas(r.dados.clinicas);
      else setErro(r.erro);
    });
    return () => { vivo = false; };
  }, [copia.id]);
  useEffect(() => () => { if (trazida.current) void soltarCopia(copia.id); }, [copia.id]);

  const andamento = (feitas: number, total: number) => setChegou(` ${Math.floor((feitas / total) * 100)}%`);

  async function conferir(valor: string) {
    setClinica(valor);
    setPrevia(null);
    setMarcados(new Set());
    setAlcance('tudo');
    setErro(null);
    setChegou('');
    setOcupado('conferindo');
    trazida.current = true;
    const r = await devolverCopia(copia.id, { clinicaId: valor === 'todas' ? 'todas' : Number(valor), simular: true }, andamento);
    setOcupado(null);
    if (!r.ok) { setErro(r.erro); return; }
    setPrevia(r.dados);
    // Quase sempre falta um paciente apagado por engano: começa por ele, e "tudo" fica para quem escolher. Se a
    // própria clínica sumiu, o paciente não tem para onde voltar sem ela.
    if (r.dados.pacientes.length > 0 && !r.dados.tabelas.clinicas) setAlcance('pacientes');
  }

  async function devolver() {
    setErro(null);
    setChegou('');
    setOcupado('gravando');
    const r = await devolverCopia(copia.id, {
      clinicaId: clinica === 'todas' ? 'todas' : Number(clinica),
      ...(alcance === 'pacientes' ? { pacientes: [...marcados] } : {}),
      simular: false,
    }, andamento);
    setOcupado(null);
    if (!r.ok) { setErro(r.erro); return; }
    const ficaram = Object.values(r.dados.nao_voltaram).reduce((s, n) => s + n, 0);
    await showAlert(
      `${r.dados.total > 0 ? `De volta: ${resumir(r.dados.tabelas)}.` : 'Nada voltou: não faltava mais nada.'}${ficaram ? ` ${contar(ficaram, 'registro não pôde', 'registros não puderam')} voltar, porque hoje existe outro igual (o mesmo CPF, por exemplo).` : ''}`,
      { type: 'success', title: 'Dados devolvidos' },
    );
    onFechar();
  }

  const nada = previa !== null && previa.total === 0;
  const ficam = previa ? Object.values(previa.nao_voltaram).reduce((s, n) => s + n, 0) : 0;
  const religam = previa ? Object.values(previa.religados ?? {}).reduce((s, n) => s + n, 0) : 0;
  const totalPacientes = previa ? Math.max(previa.tabelas.pacientes ?? 0, previa.pacientes.length) : 0;
  const podeDevolver = previa !== null && previa.total > 0 && !ocupado && (alcance === 'tudo' || marcados.size > 0);

  return (
    <Modal open onClose={() => { if (!ocupado) onFechar(); }} maxWidth="lg" zIndex={70} hideCloseButton closeOnBackdrop={false}>
      <div className="flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-neutral-200 px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-neutral-900">Trazer dados de volta</h3>
            <p className="mt-0.5 text-xs text-neutral-500">Cópia de {quando(copia.criado_em)}</p>
          </div>
          <button type="button" onClick={onFechar} disabled={ocupado !== null} aria-label="Fechar" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-50 disabled:opacity-50 sm:h-8 sm:w-8"><X size={16} /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <p className="text-sm text-neutral-600">
            Volta só o que estava na cópia e foi apagado depois. O que existe hoje fica como está: nada é apagado nem trocado pela versão antiga.
          </p>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-neutral-500 sm:mb-1">Clínica</label>
            <CustomSelect
              value={clinica}
              onChange={(v) => { if (v) void conferir(v); }}
              disabled={!clinicas || ocupado !== null}
              placeholder={clinicas ? 'Escolha a clínica' : 'Lendo a cópia…'}
              searchable
              options={[
                ...(clinicas || []).map((c) => ({ value: String(c.id), label: c.existe ? c.nome : `${c.nome} (foi excluída)` })),
                { value: 'todas', label: 'Todas as clínicas' },
              ]}
              size="md"
            />
          </div>

          {ocupado === 'conferindo' && <p className="flex items-center gap-2 text-sm text-neutral-500"><Loader2 size={14} className="animate-spin" /> {chegou ? `Trazendo a cópia…${chegou}` : 'Conferindo o que falta…'}</p>}
          {erro && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{erro}</p>}
          {nada && (
            <p className="rounded-xl border border-neutral-200 bg-[#f8f8f6] px-3 py-2.5 text-sm text-neutral-700">
              {ficam > 0
                ? `Nada a trazer de volta. ${ficam === 1 ? 'Falta 1 registro, que não pode voltar' : `Faltam ${ficam} registros, que não podem voltar`} porque hoje existe outro igual (o mesmo CPF, por exemplo).`
                : 'Nada a trazer de volta: tudo o que está nesta cópia ainda existe.'}
            </p>
          )}

          {previa && previa.total > 0 && (
            <>
              <div className="rounded-xl border border-neutral-200 bg-[#f8f8f6] px-3 py-2.5 text-sm text-neutral-800">
                <p><span className="font-medium">Faltam hoje e podem voltar:</span> {resumir(previa.tabelas)}.</p>
                {ficam > 0 && <p className="mt-1 text-neutral-600">{contar(ficam, 'outro registro não pode', 'outros registros não podem')} voltar, porque hoje existe um igual.</p>}
                {religam > 0 && <p className="mt-1 text-neutral-600">{contar(religam, 'registro de hoje volta', 'registros de hoje voltam')} a se ligar ao que voltar, como a cobrança ao tratamento.</p>}
              </div>
              {previa.pacientes.length > 0 && (
                <>
                  <SegmentedControl
                    value={alcance}
                    onChange={(v) => setAlcance(v as 'tudo' | 'pacientes')}
                    options={[{ value: 'pacientes', label: 'Só alguns pacientes' }, { value: 'tudo', label: 'Tudo o que falta' }]}
                  />
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    Confira os nomes: quem foi excluído a pedido da própria pessoa também está na cópia e não deve voltar.
                  </div>
                  <ul className="max-h-56 divide-y divide-neutral-100 overflow-y-auto rounded-xl border border-neutral-200">
                    {previa.pacientes.map((p) => (
                      <li key={p.id}>
                        {alcance === 'pacientes' ? (
                          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 px-3 text-sm text-neutral-800 sm:min-h-[36px]">
                            <input
                              type="checkbox"
                              className="h-4 w-4 accent-neutral-900"
                              checked={marcados.has(p.id)}
                              onChange={(e) => setMarcados((atual) => {
                                const novo = new Set(atual);
                                if (e.target.checked) novo.add(p.id); else novo.delete(p.id);
                                return novo;
                              })}
                            />
                            {p.nome}
                          </label>
                        ) : (
                          <p className="px-3 py-2 text-sm text-neutral-800">{p.nome}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                  {totalPacientes > previa.pacientes.length && (
                    <p className="text-xs text-neutral-500">A lista mostra {previa.pacientes.length} de {totalPacientes.toLocaleString('pt-BR')} pacientes. Para ver os outros, escolha uma clínica de cada vez.</p>
                  )}
                </>
              )}
              {alcance === 'tudo' && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Volta tudo o que falta, também o que foi apagado de propósito, como uma consulta excluída.
                  {(previa.tabelas.redes ?? 0) > 0 && ' A rede que volta fica com a cobrança automática desligada: ligue no Painel SaaS, se for o caso.'}
                </p>
              )}
              <p className="text-xs text-neutral-500">Acesso tirado de alguém da equipe não volta. Quem perdeu o login volta sem acesso: convide de novo em Equipe. Fotos e documentos apagados não voltam por aqui.</p>
            </>
          )}
        </div>

        <div className="flex shrink-0 gap-2 border-t border-neutral-200 px-4 py-3">
          <button type="button" onClick={onFechar} disabled={ocupado !== null} className="h-11 flex-1 rounded-md text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-50 sm:h-9">{nada ? 'Fechar' : 'Cancelar'}</button>
          {!nada && (
            <button type="button" onClick={() => void devolver()} disabled={!podeDevolver} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md bg-neutral-900 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-200 disabled:text-neutral-400 sm:h-9">
              {ocupado === 'gravando' ? <><Loader2 className="animate-spin" size={16} /> Trazendo…</> : <><RotateCcw size={16} /> {alcance === 'pacientes' ? `Trazer ${marcados.size || ''} ${marcados.size === 1 ? 'paciente' : 'pacientes'}`.replace('  ', ' ') : 'Trazer de volta'}</>}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
