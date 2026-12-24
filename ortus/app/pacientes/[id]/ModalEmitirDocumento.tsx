'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Printer, X } from 'lucide-react';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import CustomSelect from '@/components/ui/CustomSelect';
import Modal from '@/components/ui/Modal';
import SegmentedControl from '@/components/ui/SegmentedControl';
import type { AlertasDoPaciente } from '@/lib/alertasClinicos';
import type { CabecalhoDaClinica } from '@/lib/cabecalhoClinica';
import { guardarEmitido, type DocumentoPacienteUI, type TipoEmitido } from '@/lib/db/documentos';
import { camposSemValor, impressaoDoEmitido, TITULO_EMITIDO } from '@/lib/documentoEmitido';
import { aplicarVariaveisDocumento, type DocumentoContexto } from '@/lib/documentVariables';
import { fraseDeErro } from '@/lib/fraseDeErro';
import type { ModeloDocumento } from '@/lib/modelosDocumento';
import { abrirJanelaDeImpressao, buildPrintDocument, escreverNaJanela } from '@/lib/printDocument';
import { acompanharGravacao, guardarRascunho, lerRascunho, useGravacaoNoCaminho } from '@/lib/rascunhos';
import { useEquipeDaFicha } from './equipeDaFicha';

const campoLabel = 'mb-1.5 block text-xs font-medium text-neutral-500';

/**
 * Leitura das alergias pedida ao abrir: o paciente pode ter respondido pelo link depois que a ficha abriu.
 * `semNuvem` = no aplicativo, vale só o que já estava neste computador.
 */
export type ConferenciaDasAlergias = 'conferindo' | 'feita' | 'semNuvem' | 'falhou';
const SEM_NUVEM = 'Sem contato com a nuvem agora: a resposta dada pelo link pode não ter chegado. Pergunte ao paciente.';

/** Documento escrito e ainda não impresso: a ficha abre o popup de novo com ele. */
type Rascunho = { tipo: TipoEmitido; modeloId: string; texto: string; posto: string; escolhido: string | null };
const chaveDoRascunho = (pacienteId: string) => `emitir:${pacienteId}`;
export const temDocumentoPorEmitir = (pacienteId: string) => lerRascunho<Rascunho>(chaveDoRascunho(pacienteId)) !== undefined;

type Props = {
  pacienteId: string;
  clinicaId: number | null;
  /** Nome de quem está na conta: fica na cópia como quem emitiu (no site o banco confirma). */
  quem: string | null;
  paciente: { nome: string; cpf: string };
  /** Valores das variáveis dos modelos ({{paciente_nome}} e as outras). */
  contexto: DocumentoContexto;
  cabecalho: CabecalhoDaClinica;
  /** Modelos da clínica. A ficha só abre este popup depois de eles chegarem. */
  modelos: ModeloDocumento[];
  alertas: AlertasDoPaciente;
  /** O que as observações, as evoluções e as outras perguntas da anamnese dizem de alergia: aparece também com alguma já registrada. */
  mencoes: string[];
  conferencia: ConferenciaDasAlergias;
  onConferirDeNovo: () => void;
  /** Lê de novo e devolve as alergias que a tela ainda não mostrava. */
  alergiasQueChegaram: () => Promise<string[]>;
  /** Partir de um documento já emitido: o texto dele vem pronto para ajustar, e sai um documento novo. */
  partida?: { tipo: TipoEmitido; texto: string } | null;
  onFechar: () => void;
  onEmitido: (doc: DocumentoPacienteUI) => void;
};

/** A tela monta este popup só quando ele abre, então cada abertura começa do zero: receita, em branco. */
export default function ModalEmitirDocumento({ pacienteId, clinicaId, quem, paciente, contexto, cabecalho, modelos, alertas, mencoes, conferencia, onConferirDeNovo, alergiasQueChegaram, partida, onFechar, onEmitido }: Props) {
  const { showAlert, showConfirm } = useCustomAlert();
  const { carregando, dica, daClinica, sugerido } = useEquipeDaFicha(clinicaId);
  // Saída sem querer (o voltar do celular) com o documento escrito: ele volta como estava.
  const [deAntes] = useState(() => lerRascunho<Rascunho>(chaveDoRascunho(pacienteId)));
  const [tipo, setTipo] = useState<TipoEmitido>(deAntes?.tipo ?? partida?.tipo ?? 'receita');
  const [modeloId, setModeloId] = useState(deAntes?.modeloId ?? '');
  const [texto, setTexto] = useState(deAntes?.texto ?? partida?.texto ?? '');
  const [escolhido, setEscolhido] = useState<string | null>(deAntes?.escolhido ?? null);
  const [emitindoAqui, setEmitindo] = useState(false);
  const emitindoDeAntes = useGravacaoNoCaminho(chaveDoRascunho(pacienteId), onFechar);
  const emitindo = emitindoAqui || emitindoDeAntes;
  /** Texto posto pelo popup. Enquanto for igual ao da tela, trocar de tipo ou de modelo não joga fora nada da pessoa. */
  const [posto, setPosto] = useState(deAntes?.posto ?? partida?.texto ?? '');
  const porEmitir = Boolean(texto.trim()) && texto !== posto;
  useEffect(() => {
    guardarRascunho(chaveDoRascunho(pacienteId), porEmitir ? { tipo, modeloId, texto, posto, escolhido } : null);
  }, [pacienteId, porEmitir, tipo, modeloId, texto, posto, escolhido]);
  function fechar() {
    guardarRascunho(chaveDoRascunho(pacienteId), null);
    onFechar();
  }
  /** Último documento emitido aqui: imprimir de novo sem mudar nada reimprime a mesma cópia. */
  const ultimo = useRef<{ assinatura: string; doc: DocumentoPacienteUI } | null>(null);

  const doTipo = modelos.filter((m) => m.tipo === tipo);
  /** Dado em branco no cadastro fica marcado no texto, e a impressão avisa: sairia "CPF nº ," sem ninguém notar. */
  const preencher = (conteudo: string) => aplicarVariaveisDocumento(conteudo, Object.fromEntries(Object.entries(contexto).filter(([, valor]) => valor)) as DocumentoContexto);
  const profissional = escolhido ?? sugerido;
  const quemAssina = daClinica.find((p) => String(p.id) === profissional);

  function por(novoTexto: string, novoModelo: string) {
    setPosto(novoTexto);
    setTexto(novoTexto);
    setModeloId(novoModelo);
  }

  function comecar(t: TipoEmitido) {
    // Receita abre em branco: remédio só entra se quem prescreve escrever ou escolher um modelo.
    const modelo = t === 'receita' ? undefined : modelos.find((m) => m.tipo === t);
    if (modelo) { por(preencher(modelo.conteudo), modelo.id); return; }
    por(t === 'atestado'
      ? `Atesto, para os devidos fins, que ${paciente.nome || '______________________'}, CPF ${paciente.cpf || '___.___.___-__'}, esteve sob meus cuidados profissionais em ${contexto.data || '__/__/____'}.\n\nNecessita de ____ (__________) dia(s) de repouso.`
      : '', '');
  }

  async function podeTrocarTexto() {
    if (!texto.trim() || texto === posto) return true;
    return showConfirm('O texto que você escreveu será trocado.', { title: 'Trocar o texto?', type: 'warning', confirmLabel: 'Trocar', cancelLabel: 'Manter' });
  }
  async function trocarTipo(novo: TipoEmitido) {
    if (emitindo || novo === tipo || !(await podeTrocarTexto())) return;
    setTipo(novo);
    comecar(novo);
  }
  async function trocarModelo(id: string) {
    const modelo = doTipo.find((m) => m.id === id);
    if (!modelo || !(await podeTrocarTexto())) return;
    por(preencher(modelo.conteudo), modelo.id);
  }

  async function emitir() {
    if (emitindo) return;
    if (!texto.trim()) { await showAlert('Escreva o conteúdo antes de imprimir.', { type: 'warning' }); return; }
    if (tipo !== 'contrato' && !quemAssina) { await showAlert('Escolha quem assina o documento.', { type: 'warning' }); return; }
    const faltam = camposSemValor(texto);
    if (faltam.length) {
      await showAlert(`Faltam dados no texto: ${faltam.join(', ')}. Preencha ou apague esses campos antes de imprimir.`, { type: 'warning' });
      return;
    }
    // Abre a janela neste toque: depois de esperar o banco, o navegador bloquearia.
    const janela = abrirJanelaDeImpressao();
    if (!janela) { await showAlert('O navegador bloqueou a janela de impressão. Libere os pop-ups do Ortus e toque de novo.', { type: 'warning' }); return; }
    setEmitindo(true);
    let chegaram: string[] = [];
    try {
      const assinatura = JSON.stringify([tipo, texto, profissional]);
      let doc = ultimo.current?.assinatura === assinatura ? ultimo.current.doc : null;
      if (!doc) {
        doc = await acompanharGravacao(chaveDoRascunho(pacienteId), async () => {
          // O paciente pode ter respondido pelo link enquanto a receita era escrita.
          if (tipo === 'receita') chegaram = await alergiasQueChegaram();
          if (chegaram.length) throw new Error('A receita não foi guardada: chegou uma alergia.');
          return guardarEmitido(pacienteId, {
            tipo,
            titulo: TITULO_EMITIDO[tipo],
            texto,
            paciente_nome: paciente.nome,
            paciente_cpf: paciente.cpf,
            profissional_id: quemAssina ? Number(quemAssina.id) : null,
            profissional_nome: quemAssina?.nome || '',
            profissional_registro: [quemAssina?.conselho, quemAssina?.cro].filter(Boolean).join(' '),
            clinica_nome: cabecalho.nome,
            clinica_linhas: cabecalho.linhas,
            rodape: cabecalho.rodape,
            ...(cabecalho.logo ? { clinica_logo: cabecalho.logo } : {}),
            modelo: doTipo.find((m) => m.id === modeloId)?.nome || '',
            emitido_em: new Date().toISOString(),
            emitido_por: quem || '',
          });
        });
        ultimo.current = { assinatura, doc };
        guardarRascunho(chaveDoRascunho(pacienteId), null);
        setPosto(texto);
        onEmitido(doc);
      }
      escreverNaJanela(janela, buildPrintDocument(impressaoDoEmitido(doc.emitido!)));
    } catch (e) {
      janela.close();
      if (chegaram.length) await showAlert(`Chegou agora: ${chegaram.join(' · ')}. Confira a receita e toque em Imprimir de novo.`, { type: 'warning', title: `Alergia de ${paciente.nome || 'paciente'}` });
      else await showAlert(`O documento não foi emitido, porque a cópia dele não foi guardada no prontuário. ${fraseDeErro(e, 'Confira a internet e tente de novo.')}`, { type: 'error' });
    } finally {
      setEmitindo(false);
    }
  }

  // "Nenhuma" só quando nada na ficha fala de alergia.
  const semAlergia = alertas.alergias.length > 0 || conferencia === 'falhou' ? ''
    : conferencia === 'conferindo' ? 'Conferindo alergias…'
      : [mencoes.length ? '' : 'Nenhuma alergia registrada.', conferencia === 'semNuvem' ? SEM_NUVEM : ''].filter(Boolean).join(' ');

  const tipos: { value: TipoEmitido; label: string }[] = [
    { value: 'receita', label: 'Receita' },
    { value: 'atestado', label: 'Atestado' },
    { value: 'contrato', label: 'Contrato' },
    // Termos e outros modelos da clínica (tipo "Outro" em Configurações > Docs).
    ...(modelos.some((m) => m.tipo === 'outro') || tipo === 'outro' ? [{ value: 'outro' as const, label: 'Outros' }] : []),
  ];

  return (
    // Guardando a cópia, não fecha por fora: "Fechar sem salvar" mentiria.
    <Modal open onClose={fechar} closeOnBackdrop={!emitindo} closeOnEscape={!emitindo} perguntarAoFechar={porEmitir} maxWidth="2xl" hideCloseButton panelClassName="flex h-[36rem] max-h-[88vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
      <div className="flex h-full min-h-0 flex-col p-5">
        <div className="mb-4 flex shrink-0 items-center justify-between">
          <h3 className="text-base font-semibold text-neutral-900">Emitir documento</h3>
          <button type="button" onClick={fechar} className="-mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:mr-0 sm:h-8 sm:w-8" aria-label="Fechar"><X size={16} /></button>
        </div>
        <SegmentedControl value={tipo} onChange={(t) => void trocarTipo(t)} className="mb-3 w-full shrink-0" options={tipos} />
        {/* Celular pequeno com aviso comprido: o miolo rola, e o campo do texto não encolhe até sumir. */}
        <div inert={emitindo} className="-mx-5 flex min-h-0 flex-1 flex-col overflow-y-auto px-5">
        {tipo === 'receita' && semAlergia && <p role="status" className="mb-3 shrink-0 text-xs text-neutral-500">{semAlergia}</p>}
        {tipo === 'receita' && (alertas.alergias.length > 0 || mencoes.length > 0 || alertas.condicoes.length > 0 || alertas.medicamentos || conferencia === 'falhou') && (
          <p role="status" className="mb-3 flex shrink-0 items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800">
            <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />
            <span className="min-w-0 break-words">
              {alertas.alergias.length > 0 && <span className="block"><span className="font-semibold">Alergias:</span> {alertas.alergias.join(' · ')}</span>}
              {alertas.alergias.length > 0 && conferencia === 'conferindo' && <span className="block font-normal">Conferindo alergias…</span>}
              {alertas.alergias.length > 0 && conferencia === 'semNuvem' && <span className="block font-normal">{SEM_NUVEM}</span>}
              {conferencia === 'falhou' && (
                <span className="block">
                  Não deu para conferir as alergias agora. Pergunte ao paciente antes de prescrever.{' '}
                  <button type="button" onClick={onConferirDeNovo} className="alvo-toque font-semibold underline underline-offset-2">Conferir de novo</button>
                </span>
              )}
              {/* Também com alergia registrada: "Rinite alérgica" não pode esconder a amoxicilina que está nas observações. */}
              {mencoes.length > 0 && <span className="block"><span className="font-semibold">A ficha fala de alergia:</span> “{mencoes.join('” · “')}”. Confira antes de prescrever.</span>}
              {/* Inteira: aqui pode estar "Dipirona", posta sem a palavra alergia. */}
              {alertas.condicoes.length > 0 && <span className="block"><span className="font-semibold">Ficha médica:</span> {alertas.condicoes.join(' · ')}</span>}
              {alertas.medicamentos && <span className="block"><span className="font-semibold">Em uso:</span> {alertas.medicamentos}</span>}
            </span>
          </p>
        )}
        <div className="mb-3 grid shrink-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <span className={campoLabel}>Modelo</span>
            <CustomSelect value={modeloId} onChange={(v) => void trocarModelo(v)} options={doTipo.map((m) => ({ value: m.id, label: m.nome }))} placeholder={doTipo.length ? 'Sem modelo' : 'Nenhum modelo cadastrado'} disabled={!doTipo.length} size="lg" menuPortal />
          </div>
          <div>
            <span className={campoLabel}>Quem assina{tipo !== 'contrato' && <span className="text-red-500"> *</span>}</span>
            <CustomSelect value={profissional} onChange={setEscolhido} options={daClinica.filter((p) => p.ativo !== false).map((p) => ({ value: String(p.id), label: p.nome }))} placeholder={dica} disabled={carregando} size="lg" menuPortal />
          </div>
        </div>
        <div className="flex min-h-[11rem] flex-1 shrink-0 flex-col">
          <div className="mb-1.5 flex shrink-0 items-center justify-between">
            <span className="text-xs font-medium text-neutral-500">Conteúdo</span>
            <button type="button" onClick={async () => { if (await podeTrocarTexto()) por('', ''); }} className="alvo-toque text-xs font-medium text-neutral-500 hover:text-neutral-900">Limpar</button>
          </div>
          <textarea value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={tipo === 'receita' ? 'Medicamento, dose e como usar.' : tipo === 'contrato' ? 'Escolha um modelo ou escreva o contrato. Os modelos ficam em Configurações > Docs.' : ''} className="min-h-0 w-full flex-1 resize-none rounded-md border border-neutral-200 bg-white p-3 text-sm leading-relaxed text-neutral-900 outline-none focus:border-neutral-900 max-sm:text-base" />
          <p className="mt-1.5 shrink-0 text-right text-xs text-neutral-400">Sai com o cabeçalho da clínica, e uma cópia fica em Documentos.</p>
        </div>
        </div>
        <div className="mt-3 flex shrink-0 justify-end">
          <button type="button" onClick={emitir} disabled={emitindo || (carregando && tipo !== 'contrato') || (tipo === 'receita' && conferencia === 'conferindo')} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 sm:h-9">
            {emitindo ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />} Imprimir
          </button>
        </div>
      </div>
    </Modal>
  );
}
