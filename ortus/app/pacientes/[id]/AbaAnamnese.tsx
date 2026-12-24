'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Copy, Edit, Link2, Loader2, Plus, Printer, Save, Settings, X } from 'lucide-react';
import ModalMotivo from '@/components/financeiro/ModalMotivo';
import CampoData from '@/components/ui/CampoData';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import CustomSelect from '@/components/ui/CustomSelect';
import MenuPontos from '@/components/ui/MenuPontos';
import Modal from '@/components/ui/Modal';
import SegmentedControl from '@/components/ui/SegmentedControl';
import TagInput from '@/components/ui/TagInput';
import { CONDICOES_SUGERIDAS } from '@/lib/alertasClinicos';
import { formatarRespostaAnamnese, respostaInicial, type ModeloAnamnese, type PerguntaAnamnese, type RespostaAnamnese, type RespostaSimNaoTexto } from '@/lib/anamnese';
import { atualizarAnamnese, cancelarAnamnese, criarAnamnese, gerarLinkAnamnesePaciente } from '@/lib/db/anamneses';
import { MudouEmOutraTela } from '@/lib/db/cancelamento';
import { maisNovoPrimeiro, type AnamnesePaciente } from '@/lib/db/types';
import { listarVersoes, type VersaoDoRegistro } from '@/lib/db/versoes';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { MEDICAMENTOS_CATALOGO } from '@/lib/medicamentosCatalogo';
import { formatarDia } from '@/lib/orcamentos';
import { printQaBlock, printSignatureBlock, type BuildPrintDocumentOptions } from '@/lib/printDocument';
import { acompanharGravacao, guardarRascunho, lerRascunho, useGravacaoNoCaminho } from '@/lib/rascunhos';

const campoLabel = 'mb-1.5 block text-xs font-medium text-neutral-500';
const botaoDaLinha = 'hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900 sm:inline-flex';
const botaoFechar = '-mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:mr-0 sm:h-8 sm:w-8';
const quando = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const semInternet = () => typeof navigator !== 'undefined' && navigator.onLine === false;

type EmPreenchimento = {
  /** A anamnese salva que está sendo corrigida; `null` = nova. */
  original: AnamnesePaciente | null;
  modeloId: string;
  data: string;
  quemPreenche: 'profissional' | 'paciente';
  respostas: Record<string, RespostaAnamnese>;
};
const chaveDoRascunho = (pacienteId: string) => `anamnese:${pacienteId}`;
/** Anamnese preenchida e não salva deste paciente: a ficha abre nesta aba, com o popup de volta. */
export const temAnamnesePorSalvar = (pacienteId: string) => lerRascunho<EmPreenchimento>(chaveDoRascunho(pacienteId)) !== undefined;

type Props = {
  pacienteId: string;
  clinicaId: number | null;
  paciente: { nome?: string | null; cpf?: string | null };
  quem: string | null;
  /** Modelos da clínica do paciente; `null` = ainda não chegaram. */
  modelos: ModeloAnamnese[] | null;
  /** Pede os modelos de novo. */
  aoFaltarModelos: () => void;
  anamneses: AnamnesePaciente[];
  setAnamneses: (f: (atuais: AnamnesePaciente[]) => AnamnesePaciente[]) => void;
  /** Alguém mudou um registro em outra tela: relê as listas da ficha. */
  aoMudarFora: () => void;
  /** A janela do link fechou: o paciente pode já ter respondido. */
  aoFecharLink: () => void;
  imprimir: (opcoes: BuildPrintDocumentOptions) => void;
  /** Partes da ficha clínica que esta aba edita (useFichaClinica). */
  condicoes: string[];
  medicamentos: string[];
  observacoes: string;
  mudarCondicoes: (v: string[]) => void;
  mudarMedicamentos: (v: string[]) => void;
  mudarObservacoes: (v: string) => void;
};

/**
 * As perguntas de uma anamnese salva são as do dia em que ela foi respondida, não as do modelo de hoje. Registro antigo
 * sem elas usa as do modelo; se nem o modelo existe mais, as respostas aparecem numeradas: resposta nunca some da tela.
 */
export function perguntasDa(a: Pick<AnamnesePaciente, 'perguntas_snapshot' | 'modelo_id' | 'respostas'>, modelos: ModeloAnamnese[]): PerguntaAnamnese[] {
  const guardadas = Array.isArray(a.perguntas_snapshot) ? (a.perguntas_snapshot as PerguntaAnamnese[]) : [];
  if (guardadas.length) return guardadas;
  const doModelo = modelos.find((m) => m.id === a.modelo_id)?.perguntas;
  if (doModelo?.length) return doModelo;
  return Object.entries(a.respostas || {}).map(([id, resposta], i) => ({
    id, label: `Pergunta ${i + 1} (o enunciado não foi guardado)`, tipo: resposta && typeof resposta === 'object' ? 'sim_nao_texto' : 'texto',
  }));
}

/** Quem respondeu e, se mudou depois, quem mudou: a resposta do paciente nunca passa por intacta. */
export function autoriaDa(a: AnamnesePaciente): string {
  const respondeu = a.preenchido_por === 'paciente' ? 'Respondida pelo paciente' : `Preenchida por ${a.profissional_nome || 'profissional'}`;
  return a.editado_por_nome ? `${respondeu}, corrigida por ${a.editado_por_nome} em ${quando(a.atualizado_em)}` : respondeu;
}

export default function AbaAnamnese(p: Props) {
  const { pacienteId, clinicaId, paciente, quem, anamneses, setAnamneses, imprimir } = p;
  const modelos = p.modelos ?? [];
  const { showAlert, showConfirm } = useCustomAlert();
  // Saída sem querer (o voltar do celular) com o popup aberto: as respostas voltam com ele.
  const [form, setForm] = useState<EmPreenchimento | null>(() => lerRascunho<EmPreenchimento>(chaveDoRascunho(pacienteId)) ?? null);
  /** Mexeu em alguma resposta ou na data desde que o popup abriu. */
  const [mexeu, setMexeu] = useState(form !== null);
  const [erroData, setErroData] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; expires_at: string } | null>(null);
  const [ocupadoAqui, setOcupado] = useState(false);
  const salvandoDeAntes = useGravacaoNoCaminho(chaveDoRascunho(pacienteId), () => setForm(null));
  const ocupado = ocupadoAqui || salvandoDeAntes;
  const [aberta, setAberta] = useState<AnamnesePaciente | null>(null);
  const [versoes, setVersoes] = useState<{ de: string; lista: VersaoDoRegistro[] | null; erro: string | null } | null>(null);
  const [cancelando, setCancelando] = useState<AnamnesePaciente | null>(null);

  const perguntas = !form ? [] : form.original ? perguntasDa(form.original, modelos) : modelos.find((m) => m.id === form.modeloId)?.perguntas ?? [];
  const porLink = form?.quemPreenche === 'paciente' && !form.original;
  // Anamnese antiga sem data pode ser corrigida como está; fora isso, data em branco ou errada não salva nem vira hoje.
  const dataServe = erroData === null && Boolean(form?.data || (form?.original && !form.original.data));
  const mudar = (parte: Partial<EmPreenchimento>) => { setMexeu(true); setForm((f) => (f ? { ...f, ...parte } : f)); };
  const responder = (id: string, resposta: RespostaAnamnese) => { setMexeu(true); setForm((f) => (f ? { ...f, respostas: { ...f.respostas, [id]: resposta } } : f)); };
  function preencher(novo: EmPreenchimento) {
    setLink(null);
    setErroData(null);
    setMexeu(false);
    setForm(novo);
  }
  const emBranco = (): EmPreenchimento => ({ original: null, modeloId: '', data: hojeNoFuso(), quemPreenche: 'profissional', respostas: {} });

  function abrirNova() {
    // Sem a lista da clínica, o modelo padrão poderia ter outras perguntas.
    if (!p.modelos) {
      p.aoFaltarModelos();
      void showAlert('Os modelos desta clínica ainda não carregaram. Tente de novo em instantes.', { type: 'warning' });
      return;
    }
    preencher(emBranco());
  }
  function corrigir(a: AnamnesePaciente) {
    setAberta(null);
    preencher({ original: a, modeloId: a.modelo_id || '', data: a.data || '', quemPreenche: a.preenchido_por === 'paciente' ? 'paciente' : 'profissional', respostas: { ...(a.respostas as Record<string, RespostaAnamnese>) } });
  }
  const respondeu = (r: RespostaAnamnese) => Boolean(typeof r === 'string' ? r.trim() : r?.sim_nao || r?.texto);
  const temResposta = Boolean(form && Object.values(form.respostas).some(respondeu));
  const porSalvar = mexeu && form !== null && (form.original !== null || temResposta);
  useEffect(() => {
    guardarRascunho(chaveDoRascunho(pacienteId), porSalvar ? form : null);
  }, [pacienteId, porSalvar, form]);
  function fechar() {
    setForm(null);
    if (link) p.aoFecharLink();
  }
  async function limpar() {
    if (temResposta && !(await showConfirm('As respostas deste popup serão apagadas.', { title: 'Limpar?', type: 'warning', confirmLabel: 'Limpar', cancelLabel: 'Voltar' }))) return;
    preencher(emBranco());
  }
  async function escolherModelo(id: string) {
    if (id === form?.modeloId) return;
    // Outro modelo tem outras perguntas: as respostas não servem nele.
    if (temResposta && !(await showConfirm('As respostas já marcadas são do modelo de antes e serão apagadas.', { title: 'Trocar de modelo?', type: 'warning', confirmLabel: 'Trocar', cancelLabel: 'Manter' }))) return;
    const modelo = modelos.find((m) => m.id === id);
    setLink(null);
    mudar({ modeloId: id, respostas: Object.fromEntries((modelo?.perguntas ?? []).map((q) => [q.id, respostaInicial(q.tipo)])) });
  }

  async function salvar() {
    if (!form || ocupado) return;
    if (!dataServe) { await showAlert(erroData ? `Data: ${erroData}` : 'Informe a data da anamnese.', { type: 'warning' }); return; }
    // Tocou em Salvar, saiu da ficha e voltou: se aquela gravação já terminou, salvar de novo gravaria em dobro.
    if (porSalvar && lerRascunho(chaveDoRascunho(pacienteId)) === undefined) { setForm(null); p.aoMudarFora(); return; }
    setOcupado(true);
    try {
      if (form.original) {
        const { original } = form;
        const nova = await acompanharGravacao(chaveDoRascunho(pacienteId), () => atualizarAnamnese(original, { data: form.data || null, respostas: form.respostas }, quem));
        setAnamneses((atuais) => maisNovoPrimeiro(atuais.map((a) => (a.id === nova.id ? nova : a))));
      } else {
        const modelo = modelos.find((m) => m.id === form.modeloId);
        if (!modelo) { await showAlert('Escolha um modelo de anamnese.', { type: 'warning' }); return; }
        const nova = await acompanharGravacao(chaveDoRascunho(pacienteId), () => criarAnamnese(pacienteId, { modelo_id: modelo.id, modelo_nome: modelo.nome, data: form.data, preenchido_por: 'profissional', respostas: form.respostas, perguntas_snapshot: modelo.perguntas }, quem));
        setAnamneses((atuais) => maisNovoPrimeiro([nova, ...atuais.filter((a) => a.id !== nova.id)]));
      }
      guardarRascunho(chaveDoRascunho(pacienteId), null);
      setForm(null);
    } catch (e) {
      if (e instanceof MudouEmOutraTela) p.aoMudarFora();
      await showAlert(fraseDeErro(e, 'A anamnese não foi salva. As respostas continuam aqui: confira a internet e tente de novo.'), { type: 'error' });
    } finally {
      setOcupado(false);
    }
  }

  async function gerarLink() {
    if (!form?.modeloId) { await showAlert('Escolha um modelo de anamnese.', { type: 'warning' }); return; }
    setOcupado(true);
    try {
      setLink(await gerarLinkAnamnesePaciente(pacienteId, form.modeloId, clinicaId));
    } catch (e) {
      await showAlert(fraseDeErro(e, 'Não foi possível gerar o link agora. Confira a internet e tente de novo.'), { type: 'error' });
    } finally {
      setOcupado(false);
    }
  }

  /** O que está no popup, sem salvar: serve para conferir no papel ou para o paciente responder à caneta. */
  function imprimirPreenchimento() {
    if (!form) return;
    const modelo = modelos.find((m) => m.id === form.modeloId);
    imprimirAnamnese({
      // Folha em branco é para o paciente responder e assinar.
      ...(form.original ?? { id: '', preenchido_por: temResposta ? 'profissional' : 'paciente' }),
      modelo_nome: form.original?.modelo_nome || modelo?.nome, perguntas_snapshot: perguntas, data: form.data || null, respostas: form.respostas,
    }, !mexeu && form.original ? undefined : temResposta ? 'Impressa antes de salvar no prontuário' : 'Folha para responder');
  }

  function imprimirAnamnese(a: AnamnesePaciente, situacao?: string) {
    imprimir({
      title: 'Ficha de Anamnese',
      accentColor: '#1e40af',
      toolbarLabel: `Anamnese — ${paciente.nome || ''}`,
      tarja: a.cancelado_em ? `Cancelada em ${quando(a.cancelado_em)}${a.cancelado_por_nome ? ` por ${a.cancelado_por_nome}` : ''}. Motivo: ${a.cancelado_motivo || 'não informado'}` : undefined,
      meta: [
        { label: 'Paciente', value: (paciente.nome || '—').toUpperCase() },
        { label: 'CPF', value: paciente.cpf || '—' },
        { label: 'Data', value: formatarDia(a.data) },
        { label: 'Modelo', value: a.modelo_nome || '—' },
        situacao ? { label: 'Situação', value: situacao } : { label: 'Autoria', value: autoriaDa(a) },
      ],
      bodyHtml: perguntasDa(a, modelos).map((q) => printQaBlock(q.label, formatarRespostaAnamnese(a.respostas?.[q.id] as RespostaAnamnese))).join('')
        + printSignatureBlock([a.preenchido_por === 'paciente' ? 'Assinatura do Paciente' : 'Assinatura do Profissional']),
    });
  }

  function abrir(a: AnamnesePaciente) {
    setAberta(a);
    setVersoes(null);
  }
  async function verVersoes(a: AnamnesePaciente) {
    setVersoes({ de: a.id, lista: null, erro: null });
    try {
      const lista = await listarVersoes('paciente_anamneses', a.id);
      setVersoes((v) => (v?.de === a.id ? { de: a.id, lista, erro: null } : v));
    } catch (e) {
      setVersoes((v) => (v?.de === a.id ? { de: a.id, lista: null, erro: semInternet() ? 'As versões anteriores ficam na nuvem: conecte à internet para ver.' : fraseDeErro(e, 'Não foi possível ler as versões anteriores.') } : v));
    }
  }

  /** Respostas só para leitura (prévia e versões anteriores). */
  const leitura = (a: Pick<AnamnesePaciente, 'perguntas_snapshot' | 'modelo_id' | 'respostas'>) => perguntasDa(a, modelos).map((q, i) => (
    <div key={q.id}>
      <p className="text-xs font-medium text-neutral-500">{i + 1}. {q.label}</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-neutral-800">{formatarRespostaAnamnese(a.respostas?.[q.id] as RespostaAnamnese)}</p>
    </div>
  ));

  return (
    <div className="flex flex-col px-3 pb-4 pt-3 sm:px-5 sm:pt-4 lg:h-full lg:min-h-0 lg:overflow-hidden">
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-neutral-900">Anamnese</h3>
        <div className="flex items-center gap-2">
          <Link href="/configuracoes?aba=anamnese" className="inline-flex h-10 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900 sm:h-8"><Settings size={14} /> Modelos</Link>
          <button type="button" onClick={abrirNova} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 sm:h-8 sm:px-2.5"><Plus size={14} /> Nova anamnese</button>
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-1 gap-3 md:grid-cols-2 lg:min-h-0 lg:flex-1 lg:shrink lg:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1.5fr)]">
        {/* A lista só rola por dentro no computador; no celular a página já rola, e uma caixa com rolagem própria atrapalharia. */}
        <section className="flex flex-col rounded-xl border border-neutral-200 p-3 md:col-span-2 lg:col-span-1 lg:min-h-0 lg:overflow-hidden">
          <h3 className="mb-2 shrink-0 text-base font-semibold text-neutral-900">Anamneses salvas ({anamneses.filter((a) => !a.cancelado_em).length})</h3>
          <div className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {anamneses.length === 0 ? <p className="py-6 text-sm text-neutral-400">Nenhuma anamnese salva.</p> : anamneses.map((a) => (
              <div key={a.id} className="flex items-center gap-3 border-b border-neutral-100 py-2.5">
                <button type="button" onClick={() => abrir(a)} className="min-w-0 flex-1 text-left">
                  <span className={`block break-words text-sm font-medium sm:truncate ${a.cancelado_em ? 'text-neutral-400 line-through' : 'text-neutral-900'}`}>{a.modelo_nome || 'Anamnese'}</span>
                  <span className="mt-0.5 block break-words text-[11px] text-neutral-500">{formatarDia(a.data)} · {autoriaDa(a)}{a.criado_em ? ` · registrada em ${quando(a.criado_em)}` : ''}</span>
                  {a.cancelado_em && <span className="mt-0.5 block break-words text-[11px] font-medium text-rose-600">Cancelada{a.cancelado_por_nome ? ` por ${a.cancelado_por_nome}` : ''} em {quando(a.cancelado_em)}. Motivo: {a.cancelado_motivo || 'não informado'}</span>}
                </button>
                {/* Celular: tudo no menu. Do sm em diante, corrigir e imprimir ficam à mão, num toque. */}
                {!a.cancelado_em && <button type="button" onClick={() => corrigir(a)} className={botaoDaLinha} aria-label="Corrigir anamnese"><Edit size={14} /></button>}
                <button type="button" onClick={() => imprimirAnamnese(a)} className={botaoDaLinha} aria-label="Imprimir anamnese"><Printer size={14} /></button>
                <MenuPontos
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900 sm:h-8 sm:w-8"
                  itens={[
                    { id: 'imprimir', label: 'Imprimir', onClick: () => imprimirAnamnese(a) },
                    ...(a.cancelado_em ? [] : [
                      { id: 'corrigir', label: 'Corrigir', onClick: () => corrigir(a) },
                      { id: 'cancelar', label: 'Cancelar anamnese', perigo: true, onClick: () => setCancelando(a) },
                    ]),
                  ]}
                />
              </div>
            ))}
          </div>
        </section>
        <section className="flex flex-col rounded-xl border border-neutral-200 p-3 lg:min-h-0 lg:overflow-y-auto">
          <h3 className="text-base font-semibold text-neutral-900">Ficha médica</h3>
          <p className="mb-2 text-xs text-neutral-500">Digite a condição ou a alergia e pressione Enter. Alergia aparece no alto da ficha.</p>
          <TagInput value={p.condicoes} onChange={p.mudarCondicoes} suggestions={CONDICOES_SUGERIDAS} placeholder="Ex: Alergia a dipirona, Diabetes..." />
        </section>
        <section className="flex flex-col rounded-xl border border-neutral-200 p-3 lg:min-h-0 lg:overflow-y-auto">
          <h3 className="text-base font-semibold text-neutral-900">Medicamentos em uso</h3>
          <p className="mb-2 text-xs text-neutral-500">Digite o medicamento e pressione Enter.</p>
          <TagInput value={p.medicamentos} onChange={p.mudarMedicamentos} suggestions={MEDICAMENTOS_CATALOGO} placeholder="Ex: Dipirona, Amoxicilina..." />
        </section>
      </div>
      <section className="mt-3 flex h-44 shrink-0 flex-col overflow-hidden rounded-xl border border-neutral-200 p-3">
        <h3 className="mb-2 shrink-0 text-base font-semibold text-neutral-900">Observações clínicas</h3>
        <textarea value={p.observacoes} onChange={(e) => p.mudarObservacoes(e.target.value)} className="min-h-0 w-full flex-1 resize-none overflow-y-auto rounded-md border border-neutral-200 bg-white p-3 text-sm text-neutral-900 outline-none focus:border-neutral-900 max-sm:text-base" placeholder="Histórico, queixas e evolução" />
      </section>

      {/* Cabeçalho e ações ficam parados; só as perguntas rolam. Gravando, não fecha por fora: "Fechar sem salvar" mentiria. */}
      <Modal open={form !== null} onClose={fechar} closeOnBackdrop={!ocupado} closeOnEscape={!ocupado} perguntarAoFechar={porSalvar} maxWidth="3xl" hideCloseButton panelClassName="flex max-h-[85vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
        {form && (
          <>
            <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-4 pt-5">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-neutral-900">{form.original ? 'Corrigir anamnese' : 'Nova anamnese'}</h3>
                {form.original && <p className="mt-1 text-xs text-neutral-500">{form.original.preenchido_por === 'paciente' ? 'Estas respostas são do paciente. ' : ''}A versão atual fica guardada, e a correção sai com o seu nome.</p>}
              </div>
              <button type="button" onClick={fechar} className={botaoFechar} aria-label="Fechar"><X size={16} /></button>
            </div>
            {/* Parado enquanto grava: a resposta mudada nesse instante sumiria com o popup. */}
            <div inert={ocupado} className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                <div>
                  <span className={campoLabel}>Modelo</span>
                  {form.original
                    ? <p className="flex h-10 items-center text-sm text-neutral-900">{form.original.modelo_nome || 'Anamnese'}</p>
                    : <CustomSelect value={form.modeloId} onChange={(v) => void escolherModelo(v)} options={modelos.map((m) => ({ value: m.id, label: m.nome }))} placeholder="Selecione..." size="md" />}
                </div>
                {!porLink && <div><span className={campoLabel}>Data <span className="text-red-500">*</span></span><CampoData value={form.data} onChange={(v) => mudar({ data: v })} onErro={setErroData} /></div>}
                {!form.original && (
                  <div>
                    <span className={campoLabel}>Preenchido por</span>
                    <SegmentedControl value={form.quemPreenche} onChange={(v) => { mudar({ quemPreenche: v }); if (v === 'profissional') setLink(null); }} size="sm" className="max-sm:h-10" options={[{ value: 'profissional', label: 'Profissional' }, { value: 'paciente', label: 'Paciente' }]} />
                  </div>
                )}
              </div>
              {porLink ? (
                <div className="space-y-3 border-t border-neutral-200 pt-4">
                  <p className="text-sm font-medium text-neutral-800">Link para o paciente preencher no celular.</p>
                  {link ? (
                    <div className="space-y-2">
                      <div className="flex gap-2">
                        <input readOnly value={link.url} className="h-10 min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-3 font-mono text-xs text-neutral-700" />
                        <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(link.url); await showAlert('Link copiado.', { type: 'success' }); } catch { await showAlert('Não foi possível copiar. Selecione o link e copie.', { type: 'warning' }); } }} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800"><Copy size={14} /> Copiar</button>
                      </div>
                      <p className="text-xs text-neutral-500">Válido até {quando(link.expires_at)}</p>
                    </div>
                  ) : (
                    <button type="button" onClick={gerarLink} disabled={ocupado} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 sm:h-9">{ocupado ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />} Gerar link</button>
                  )}
                </div>
              ) : perguntas.length ? (
                <div className="space-y-4 border-t border-neutral-200 pt-4">
                  {perguntas.map((q, i) => {
                    const r = form.respostas[q.id];
                    const comTexto = (r && typeof r === 'object' ? r : { sim_nao: '', texto: '' }) as RespostaSimNaoTexto;
                    const opcao = (texto: string, ligado: boolean, aoTocar: () => void, colado: boolean) => (
                      <button key={texto} type="button" aria-pressed={ligado} onClick={aoTocar} className={colado
                        ? `h-full border-r border-neutral-200 px-4 text-xs font-medium last:border-r-0 sm:px-3 ${ligado ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-50'}`
                        : `h-10 rounded-md border px-3 text-xs font-medium sm:h-8 sm:px-2.5 ${ligado ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}>{texto}</button>
                    );
                    const area = (valor: string, aoMudar: (v: string) => void, dica: string) => <textarea value={valor} onChange={(e) => aoMudar(e.target.value)} className="w-full resize-none rounded-md border border-neutral-200 bg-white p-2.5 text-sm text-neutral-900 outline-none focus:border-neutral-900 max-sm:text-base" rows={2} placeholder={dica} />;
                    return (
                      <div key={q.id} className="space-y-1.5">
                        <p className="flex items-start gap-2 text-sm font-medium text-neutral-800"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-[11px] font-medium text-neutral-600">{i + 1}</span><span>{q.label}</span></p>
                        <div className="ml-7">
                          {q.tipo === 'texto' && area(typeof r === 'string' ? r : '', (v) => responder(q.id, v), 'Resposta')}
                          {q.tipo === 'sim_nao' && <div className="flex h-10 w-fit overflow-hidden rounded-md border border-neutral-200 bg-white sm:h-8">{['Sim', 'Não'].map((o) => opcao(o, r === o, () => responder(q.id, o), true))}</div>}
                          {q.tipo === 'sim_nao_texto' && (
                            <div className="space-y-2">
                              <div className="flex h-10 w-fit overflow-hidden rounded-md border border-neutral-200 bg-white sm:h-8">{['Sim', 'Não'].map((o) => opcao(o, comTexto.sim_nao === o, () => responder(q.id, { sim_nao: o, texto: o === 'Não' ? '' : comTexto.texto }), true))}</div>
                              {comTexto.sim_nao === 'Sim' && area(comTexto.texto || '', (v) => responder(q.id, { ...comTexto, texto: v }), 'Especifique')}
                            </div>
                          )}
                          {q.tipo === 'multipla' && <div className="flex flex-wrap gap-1.5">{(q.opcoes || []).map((o) => opcao(o, r === o, () => responder(q.id, o), false))}</div>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <p className="border-t border-neutral-200 py-6 text-center text-sm text-neutral-400">{form.original ? 'Esta anamnese não tem respostas guardadas para corrigir.' : 'Selecione um modelo de anamnese acima para começar.'}</p>}
            </div>
            {!porLink && perguntas.length > 0 && (
              <div className="flex shrink-0 flex-wrap gap-2 border-t border-neutral-200 px-5 py-4">
                <button type="button" onClick={salvar} disabled={ocupado || !dataServe} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 sm:h-9">{ocupado ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} {form.original ? 'Salvar correção' : 'Salvar'}</button>
                <button type="button" onClick={imprimirPreenchimento} className="inline-flex h-10 items-center gap-1.5 rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 sm:h-9"><Printer size={14} /> Imprimir</button>
                {form.original
                  ? <button type="button" onClick={fechar} className="h-10 rounded-md px-3 text-sm font-medium text-neutral-500 hover:bg-neutral-50 sm:h-9">Cancelar</button>
                  : <button type="button" onClick={() => void limpar()} className="h-10 rounded-md px-3 text-sm font-medium text-neutral-500 hover:bg-neutral-50 sm:h-9">Limpar</button>}
              </div>
            )}
          </>
        )}
      </Modal>

      <Modal open={aberta !== null} onClose={() => setAberta(null)} maxWidth="2xl" hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
        {aberta && (
          <>
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-neutral-200 p-5">
              <div className="min-w-0">
                <h3 className="break-words text-base font-semibold text-neutral-900">{aberta.modelo_nome || 'Anamnese'}</h3>
                <p className="mt-1 text-xs text-neutral-500">{formatarDia(aberta.data)} · {autoriaDa(aberta)}</p>
                {aberta.cancelado_em && <p className="mt-1 text-xs font-medium text-rose-600">Cancelada em {quando(aberta.cancelado_em)}. Motivo: {aberta.cancelado_motivo || 'não informado'}</p>}
              </div>
              <button type="button" onClick={() => setAberta(null)} className={`${botaoFechar} -mt-1.5`} aria-label="Fechar"><X size={16} /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5 sm:max-h-[60vh]">
              {leitura(aberta)}
              {(aberta.editado_por_nome || (aberta.atualizado_em && aberta.criado_em && aberta.atualizado_em > aberta.criado_em)) && versoes?.de !== aberta.id && (
                <button type="button" onClick={() => void verVersoes(aberta)} className="alvo-toque text-sm font-medium text-neutral-900 underline underline-offset-2">Ver versões anteriores</button>
              )}
              {versoes?.de === aberta.id && (
                <div className="space-y-3 border-t border-neutral-200 pt-3">
                  {versoes.erro ? <p className="text-sm text-neutral-600">{versoes.erro}</p>
                    : versoes.lista === null ? <div className="h-10 animate-pulse rounded-md bg-neutral-100" />
                      : versoes.lista.length === 0 ? <p className="text-sm text-neutral-500">Nenhuma versão anterior guardada.</p>
                        : versoes.lista.map((v) => (
                          <details key={v.id} className="rounded-md border border-neutral-200 p-3">
                            <summary className="cursor-pointer text-sm font-medium text-neutral-800">Como estava antes de {quando(v.criado_em)}{v.autor_nome ? `, quando ${v.autor_nome} ${v.motivo === 'cancelamento' ? 'cancelou' : 'corrigiu'}` : ''}</summary>
                            <div className="mt-3 space-y-3">{leitura(v.versao as unknown as AnamnesePaciente)}</div>
                          </details>
                        ))}
                </div>
              )}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-neutral-200 p-4">
              {!aberta.cancelado_em && <button type="button" onClick={() => corrigir(aberta)} className="h-10 rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 sm:h-9">Corrigir</button>}
              <button type="button" onClick={() => imprimirAnamnese(aberta)} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 sm:h-9"><Printer size={14} /> Imprimir</button>
            </div>
          </>
        )}
      </Modal>

      {cancelando && (
        <ModalMotivo
          titulo="Cancelar anamnese"
          assunto={`${cancelando.modelo_nome || 'Anamnese'} · ${formatarDia(cancelando.data)}`}
          explicacao="A anamnese continua no prontuário, riscada, com seu nome e o motivo. Não dá para desfazer."
          exemplo="Ex.: respondida por outra pessoa."
          confirmar="Cancelar anamnese"
          falha="Não foi possível cancelar agora. Confira a internet e tente de novo."
          onConfirmar={async (motivo) => {
            const nova = await cancelarAnamnese(cancelando.id, motivo, quem);
            setAnamneses((atuais) => atuais.map((a) => (a.id === nova.id ? nova : a)));
          }}
          onFalhou={p.aoMudarFora}
          onClose={() => setCancelando(null)}
        />
      )}
    </div>
  );
}
