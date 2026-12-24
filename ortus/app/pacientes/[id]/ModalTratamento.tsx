'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarPlus, Check, Save, X } from 'lucide-react';
import CampoData from '@/components/ui/CampoData';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import CustomSelect from '@/components/ui/CustomSelect';
import Modal from '@/components/ui/Modal';
import { MudouEmOutraTela } from '@/lib/db/cancelamento';
import { atualizarTratamento, criarTratamento } from '@/lib/db/tratamentos';
import type { TratamentoPaciente } from '@/lib/db/types';
import { criarDebito } from '@/lib/debitosPaciente';
import { erroDoValor, lerDinheiro, paraCampo } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { blocoObservacaoOdontograma, parseDentesCampo, procedimentoFaz, sugestaoUnica, type MarcacaoDente } from '@/lib/odontogram/marcacoes';
import { acompanharGravacao, guardarRascunho, lerRascunho, useGravacaoNoCaminho } from '@/lib/rascunhos';
import { useEquipeDaFicha } from './equipeDaFicha';

/** Começo do trecho que lib/odontogram/marcacoes põe nas observações. */
const MARCA_DO_ODONTOGRAMA = '[Odontograma]';

const campoLabel = 'mb-1.5 block text-xs font-medium text-neutral-500';
const campo = 'box-border h-10 max-h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900 disabled:bg-neutral-100 disabled:text-neutral-500';

export type ResultadoDoTratamento = {
  tratamento: TratamentoPaciente;
  /** Passou a concluído nesta gravação. */
  concluiu: boolean;
  /** A pessoa pediu para marcar a consulta: a ficha abre o popup de agendamento. */
  agendar: boolean;
  debitoCriado: boolean;
  /** Dentes cujas cáries viram "tratado" no odontograma. */
  dentesTratados: number[];
  /** Dentes cuja coroa ou implante fica marcado como feito. */
  dentesProntos: number[];
};

/** Tratamento aberto e não salvo de um paciente: a ficha abre o popup de novo com ele. */
export type TratamentoAberto = { original: TratamentoPaciente | null; dentes: number[] };
type Rascunho = { aberto: TratamentoAberto; campos: unknown };
const chaveDoRascunho = (pacienteId: string) => `tratamento:${pacienteId}`;
export const tratamentoPorSalvar = (pacienteId: string) => lerRascunho<Rascunho>(chaveDoRascunho(pacienteId))?.aberto ?? null;

type Props = {
  pacienteId: string;
  clinicaId: number | null;
  /** `null` = tratamento novo. */
  original: TratamentoPaciente | null;
  /** Dentes já escolhidos ao abrir um novo (vindo do odontograma). */
  dentesIniciais: number[];
  marcacoes: MarcacaoDente[];
  /** Quem já cobra este tratamento: lançar outro débito cobraria duas vezes. */
  cobradoPor: 'orcamento' | 'debito' | null;
  onFechar: () => void;
  onSalvo: (resultado: ResultadoDoTratamento) => void;
  /** Alguém mudou o tratamento em outra tela: relê as listas da ficha. */
  aoMudarFora: () => void;
};

/** A tela monta este popup só quando ele abre (com `key`), então cada abertura começa do zero. */
export default function ModalTratamento({ pacienteId, clinicaId, original, dentesIniciais, marcacoes, cobradoPor, onFechar, onSalvo, aoMudarFora }: Props) {
  const { showAlert } = useCustomAlert();
  const { carregando, dica, daClinica, sugerido } = useEquipeDaFicha(clinicaId);
  const doOrcamento = cobradoPor === 'orcamento';
  const comecar = () => {
    const base = marcacoes.filter((m) => dentesIniciais.includes(m.num));
    return {
      dente: original ? original.dente || '' : base.map((m) => m.num).join(', '),
      procedimento: original ? original.procedimento : sugestaoUnica(base),
      data: original ? original.data || '' : hojeNoFuso(),
      status: original ? original.status : base.length ? 'planejado' : 'concluido',
      valor: original ? paraCampo(original.valor) : '',
      observacoes: original ? original.observacoes || '' : blocoObservacaoOdontograma(base),
      /** O trecho do odontograma como foi posto nas observações: escolher outro dente troca só ele. */
      bloco: original ? '' : blocoObservacaoOdontograma(base),
      /** null = ainda não escolhido: vale o sugerido quando a equipe chegar. */
      profissional: original ? (original.profissional_id ? String(original.profissional_id) : '') : null as string | null,
      agendar: false,
      pagamentoPendente: false,
      // Tratamento que nasceu das marcações do odontograma traz a lista delas nas observações.
      atualizarOdontograma: original ? (original.observacoes || '').includes(MARCA_DO_ODONTOGRAMA) : base.some((m) => m.precisaTratamento),
      /** Coroa e implante: ligado ou desligado pela pessoa. Sem escolha, vale o que o procedimento diz. */
      prontos: {} as Partial<Record<string, boolean>>,
    };
  };
  const [inicial] = useState(comecar);
  // Saída sem querer (o voltar do celular) com o popup aberto: ele volta com o que estava escrito.
  const [f, setF] = useState(() => (lerRascunho<Rascunho>(chaveDoRascunho(pacienteId))?.campos as typeof inicial | undefined) ?? inicial);
  const mudou = JSON.stringify(f) !== JSON.stringify(inicial);
  useEffect(() => {
    guardarRascunho(chaveDoRascunho(pacienteId), mudou ? { aberto: { original, dentes: dentesIniciais }, campos: f } : null);
  }, [pacienteId, original, dentesIniciais, f, mudou]);
  const mudar = (parte: Partial<typeof f>) => setF((atual) => ({ ...atual, ...parte }));
  function fechar() {
    guardarRascunho(chaveDoRascunho(pacienteId), null);
    onFechar();
  }
  const [erroData, setErroData] = useState<string | null>(null);
  const [salvandoAqui, setSalvando] = useState(false);
  const salvandoDeAntes = useGravacaoNoCaminho(chaveDoRascunho(pacienteId), onFechar);
  const salvando = salvandoAqui || salvandoDeAntes;
  const emCurso = useRef(false);

  const profissional = f.profissional ?? sugerido;
  const opcoesProfissional = daClinica.map((p) => ({ value: String(p.id), label: p.nome }));
  // Quem fez e já saiu da clínica continua no registro.
  if (profissional && !opcoesProfissional.some((o) => o.value === profissional)) opcoesProfissional.push({ value: profissional, label: carregando ? 'Carregando…' : 'Profissional fora da equipe' });
  const dentes = parseDentesCampo(f.dente);
  const valor = lerDinheiro(f.valor);
  /** Dentes deste tratamento com cárie ou extração marcada: ao concluir, a pessoa escolhe se a marcação muda junto. */
  const comMarcacao = marcacoes.filter((m) => dentes.includes(m.num) && (m.cond === 'extracao' || m.faces.some((x) => x.status === 'carie')));
  /** Coroas e implantes deste tratamento que ainda estão por fazer. */
  const porFazer = (['coroa', 'implante'] as const)
    .map((cond) => ({
      cond,
      dentes: marcacoes.filter((m) => m.cond === cond && !m.feito && dentes.includes(m.num)).map((m) => m.num),
      pronto: f.prontos[cond] ?? procedimentoFaz(f.procedimento, cond),
    }))
    .filter((g) => g.dentes.length > 0);

  function alternarDente(num: number) {
    const proximos = dentes.includes(num) ? dentes.filter((n) => n !== num) : [...dentes, num].sort((a, b) => a - b);
    const escolhidas = marcacoes.filter((m) => proximos.includes(m.num));
    const bloco = blocoObservacaoOdontograma(escolhidas);
    let observacoes = f.observacoes;
    if (f.bloco && observacoes.includes(f.bloco)) observacoes = observacoes.replace(f.bloco, () => bloco).trim();
    // Se a pessoa mexeu no trecho, o texto agora é dela.
    else if (!observacoes.includes(MARCA_DO_ODONTOGRAMA)) observacoes = [observacoes.trim(), bloco].filter(Boolean).join('\n\n');
    mudar({
      dente: proximos.join(', '),
      observacoes,
      bloco,
      procedimento: f.procedimento || sugestaoUnica(escolhidas),
      atualizarOdontograma: escolhidas.some((m) => m.precisaTratamento),
    });
  }

  /** Ao concluir, a data deixa de ser a do planejamento e vira hoje, a não ser que a pessoa já a tenha mudado. */
  function mudarStatus(status: string) {
    const planejada = original && original.status !== 'concluido' && !erroData ? original.data || '' : null;
    if (planejada !== null && status === 'concluido' && f.data === planejada) mudar({ status, data: hojeNoFuso() });
    else if (planejada !== null && status !== 'concluido' && f.data === hojeNoFuso()) mudar({ status, data: planejada });
    else mudar({ status });
  }

  async function salvar() {
    // Dois toques seguidos criariam dois tratamentos.
    if (emCurso.current) return;
    const procedimento = f.procedimento.trim();
    if (!procedimento) { await showAlert('Informe o procedimento.', { type: 'warning' }); return; }
    const concluiu = f.status === 'concluido' && original?.status !== 'concluido';
    if (erroData) { await showAlert(`Data: ${erroData}`, { type: 'warning' }); return; }
    if (concluiu && !f.data) { await showAlert('Informe a data em que o tratamento foi feito.', { type: 'warning' }); return; }
    if (concluiu && f.data > hojeNoFuso()) { await showAlert('Tratamento concluído não pode ter data depois de hoje. Mude a data ou o status.', { type: 'warning' }); return; }
    const erroValor = erroDoValor(f.valor, 'o valor');
    if (erroValor) { await showAlert(erroValor, { type: 'warning' }); return; }
    if (concluiu && !profissional) { await showAlert('Escolha quem fez o tratamento. A comissão vai para essa pessoa.', { type: 'warning' }); return; }
    // Tocou em Salvar, saiu da ficha e voltou: se aquela gravação já terminou, salvar de novo gravaria em dobro.
    if (mudou && lerRascunho(chaveDoRascunho(pacienteId)) === undefined) { aoMudarFora(); onFechar(); return; }

    emCurso.current = true;
    setSalvando(true);
    try {
      const dados = {
        procedimento,
        dente: f.dente.trim() || null,
        valor,
        status: f.status,
        data: f.data || null,
        observacoes: f.observacoes.trim() || null,
        profissional_id: profissional ? Number(profissional) : null,
      };
      // Na edição vai só o que mudou: o que outra pessoa escreveu no mesmo tratamento não é desfeito.
      const mudancas = original
        ? Object.fromEntries(Object.entries(dados).filter(([campoDoBanco, novo]) => novo !== (original[campoDoBanco as keyof typeof dados] ?? null))) as Partial<typeof dados>
        : {};
      const tratamento = await acompanharGravacao(chaveDoRascunho(pacienteId), async () => {
        if (!original) return criarTratamento(pacienteId, clinicaId, dados);
        return Object.keys(mudancas).length ? atualizarTratamento(original.id, mudancas, original.status) : original;
      });
      guardarRascunho(chaveDoRascunho(pacienteId), null);

      let debitoCriado = false;
      if (f.pagamentoPendente && !cobradoPor && valor > 0 && clinicaId) {
        try {
          await criarDebito({ pacienteId, clinicaId, descricao: procedimento, valor, tratamentoId: tratamento.id, profissionalId: dados.profissional_id });
          debitoCriado = true;
        } catch (e) {
          await showAlert(`O tratamento foi salvo, mas o débito não. ${fraseDeErro(e, 'Lance em Débitos > Adicionar.')}`, { type: 'warning' });
        }
      }
      onSalvo({
        tratamento, concluiu, agendar: f.agendar, debitoCriado,
        dentesTratados: concluiu && f.atualizarOdontograma ? comMarcacao.map((m) => m.num) : [],
        dentesProntos: concluiu ? porFazer.filter((g) => g.pronto).flatMap((g) => g.dentes) : [],
      });
    } catch (e) {
      if (e instanceof MudouEmOutraTela) aoMudarFora();
      await showAlert(fraseDeErro(e, 'O tratamento não foi salvo. Confira a internet e tente de novo.'), { type: 'error' });
    } finally {
      emCurso.current = false;
      setSalvando(false);
    }
  }

  const opcaoDoOdontograma = (chave: string, ligada: boolean, aoMudar: (v: boolean) => void, texto: string) => (
    <label key={chave} className="relative flex cursor-pointer items-start gap-2 rounded-md border border-neutral-200 px-3 py-2.5">
      <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-md border ${ligada ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-300 bg-white'}`}>{ligada && <Check size={11} strokeWidth={3} />}</span>
      <input type="checkbox" className="sr-only" checked={ligada} onChange={(e) => aoMudar(e.target.checked)} />
      <span className="text-xs text-neutral-600">{texto}</span>
    </label>
  );
  const caixa = (ligado: boolean) => `flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${ligado ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-300 bg-white'}`;
  return (
    // Gravando, não fecha por fora: "Fechar sem salvar" mentiria.
    <Modal open onClose={fechar} closeOnBackdrop={!salvando} closeOnEscape={!salvando} perguntarAoFechar={mudou} maxWidth="lg" hideCloseButton panelClassName="flex max-h-[90vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
      <div className="flex shrink-0 items-center justify-between px-5 pb-4 pt-5">
        <h3 className="text-base font-semibold text-neutral-900">{original ? 'Editar' : 'Novo'} tratamento</h3>
        <button type="button" onClick={fechar} className="-mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:mr-0 sm:h-8 sm:w-8" aria-label="Fechar"><X size={16} /></button>
      </div>
      <div inert={salvando} className="relative min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-1">
        {!original && marcacoes.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
            <p className="border-b border-neutral-100 px-3 py-2 text-xs font-medium text-neutral-500">Do odontograma</p>
            {/* No celular o miolo do popup já rola: a lista não ganha uma segunda rolagem. */}
            <div className="sm:max-h-44 sm:overflow-y-auto">
              {marcacoes.map((m) => {
                const ativo = dentes.includes(m.num);
                return (
                  <button key={m.num} type="button" onClick={() => alternarDente(m.num)} aria-pressed={ativo} className={`flex w-full items-center gap-3 border-b border-neutral-100 px-3 py-2.5 text-left last:border-b-0 sm:py-2 ${ativo ? 'bg-neutral-900 text-white' : 'bg-white hover:bg-neutral-50'}`}>
                    <span className="w-10 shrink-0 text-sm font-semibold">#{m.num}</span>
                    <span className={`min-w-0 flex-1 break-words text-xs font-medium sm:truncate ${ativo ? 'text-white/75' : 'text-neutral-500'}`}>{m.resumo}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label><span className={campoLabel}>Dente</span><input placeholder="16, 26" value={f.dente} onChange={(e) => mudar({ dente: e.target.value })} className={campo} /></label>
          <label><span className={campoLabel}>Data{f.status === 'concluido' && <span className="text-red-500"> *</span>}</span><CampoData value={f.data} onChange={(v) => mudar({ data: v })} onErro={setErroData} /></label>
        </div>
        <label className="block"><span className={campoLabel}>Procedimento</span><input placeholder="Restauração em resina" value={f.procedimento} onChange={(e) => mudar({ procedimento: e.target.value })} className={campo} /></label>
        <div>
          <span className={campoLabel}>Quem {f.status === 'concluido' ? 'fez' : 'vai fazer'}{f.status === 'concluido' && <span className="text-red-500"> *</span>}</span>
          <CustomSelect value={profissional} onChange={(v) => mudar({ profissional: v })} options={opcoesProfissional} placeholder={dica} disabled={carregando} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><span className={campoLabel}>Status</span><CustomSelect value={f.status} onChange={mudarStatus} options={[{ value: 'planejado', label: 'Planejado' }, { value: 'andamento', label: 'Em andamento' }, { value: 'concluido', label: 'Concluído' }]} /></div>
          <label><span className={campoLabel}>Valor (R$)</span><input type="text" inputMode="decimal" placeholder="0,00" value={f.valor} onChange={(e) => mudar({ valor: e.target.value })} disabled={doOrcamento} className={campo} /></label>
        </div>
        {f.status === 'concluido' && original?.status !== 'concluido' && (<>
          {comMarcacao.length > 0 && opcaoDoOdontograma('marcas', f.atualizarOdontograma, (v) => mudar({ atualizarOdontograma: v }), `Atualizar o odontograma (${comMarcacao.map((m) => m.num).join(', ')}): cárie vira tratado e extração vira ausente`)}
          {porFazer.map((g) => opcaoDoOdontograma(g.cond, g.pronto, (v) => mudar({ prontos: { ...f.prontos, [g.cond]: v } }), `${g.cond === 'coroa' ? 'Marcar a coroa como feita' : 'Marcar o implante como feito'} (${g.dentes.join(', ')})`))}
        </>)}
        {doOrcamento && <p className="text-xs text-neutral-500">Veio de um orçamento aprovado: o valor já está em Débitos e não muda aqui.</p>}
        {cobradoPor === 'debito' && <p className="text-xs text-neutral-500">Já existe um débito deste tratamento. Mudar o valor aqui não muda o débito.</p>}
        <label className="block"><span className={campoLabel}>Observações</span><textarea value={f.observacoes} onChange={(e) => mudar({ observacoes: e.target.value })} className="h-20 w-full resize-none rounded-md border border-neutral-200 bg-white p-3 text-sm text-neutral-900 outline-none focus:border-neutral-900 max-sm:text-base" /></label>
        <label className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${f.agendar ? 'border-neutral-900 bg-neutral-50' : 'border-neutral-200 bg-white'}`}>
          <span className={caixa(f.agendar)}>{f.agendar && <Check size={14} />}</span>
          <input type="checkbox" className="sr-only" checked={f.agendar} onChange={(e) => mudar({ agendar: e.target.checked })} />
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-sm font-medium text-neutral-800"><CalendarPlus size={16} className="text-neutral-500" /> Agendar consulta na agenda</span>
            {f.agendar && <span className="mt-1 block text-xs text-neutral-500">Depois de salvar, escolha o dia e a hora na agenda.</span>}
          </span>
        </label>
        {valor > 0 && !cobradoPor && (
          <label className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${f.pagamentoPendente ? 'border-neutral-900 bg-neutral-50' : 'border-neutral-200 bg-white'}`}>
            <span className={caixa(f.pagamentoPendente)}>{f.pagamentoPendente && <Check size={14} />}</span>
            <input type="checkbox" className="sr-only" checked={f.pagamentoPendente} onChange={(e) => mudar({ pagamentoPendente: e.target.checked })} />
            <span className="min-w-0"><span className="block text-sm font-medium text-neutral-800">Pagamento pendente</span>{f.pagamentoPendente && <span className="mt-1 block text-xs text-neutral-500">O valor fica na aba Débitos até ser recebido.</span>}</span>
          </label>
        )}
      </div>
      <div className="flex shrink-0 justify-end gap-2 px-5 pb-5 pt-4">
        <button type="button" onClick={fechar} className="h-10 rounded-md px-3 text-sm font-medium text-neutral-500 hover:bg-neutral-50 sm:h-9">Cancelar</button>
        <button type="button" onClick={salvar} disabled={salvando || erroData !== null || (carregando && f.profissional === null)} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 sm:h-9"><Save size={14} /> {salvando ? 'Salvando...' : f.agendar ? 'Salvar e agendar' : 'Salvar'}</button>
      </div>
    </Modal>
  );
}
