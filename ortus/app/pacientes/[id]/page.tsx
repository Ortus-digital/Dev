'use client';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { ChangeEvent, MouseEvent } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { useParams, useSearchParams } from 'next/navigation';
import { User, Edit, ArrowLeft, Save, Loader2, FileText, Clock, Trash2, Calendar, X, Check, Printer, Smile, Plus, Eraser, ClipboardList, FolderOpen, Upload, Download, DollarSign, Sparkles, Camera, ShieldCheck, Zap, ChevronDown, ChevronLeft, ChevronRight, LayoutGrid, List, ArrowUpDown, Search, AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { MODELOS_PADRAO, type ModeloAnamnese } from '@/lib/anamnese';
import { useClinica } from '@/app/context/ClinicaContext';
import { registrarAudit } from '@/lib/auditLog';
import { fraseDeErro } from '@/lib/fraseDeErro';
import AbaAnamnese, { temAnamnesePorSalvar } from './AbaAnamnese';
import { fraseDoArquivo } from './fraseDoArquivo';
import { comprimirImagem, imagemParaGuardar, miniatura } from './imagemDoDocumento';
import ModalEmitirDocumento, { temDocumentoPorEmitir, type ConferenciaDasAlergias } from './ModalEmitirDocumento';
import ModalPontoHof from './ModalPontoHof';
import ModalTratamento, { tratamentoPorSalvar, type ResultadoDoTratamento, type TratamentoAberto } from './ModalTratamento';
import TabEvolucao from './TabEvolucao';
import { useFichaClinica, type HofMarcacao } from './useFichaClinica';
import EsqueletoFicha from './loading';
import Aviso from '@/components/ui/Aviso';
import CustomSelect from '@/components/ui/CustomSelect';
import SegmentedControl from '@/components/ui/SegmentedControl';
import Modal from '@/components/ui/Modal';
import MenuPontos from '@/components/ui/MenuPontos';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { opcoesDeClinica } from '@/components/ui/opcoesDeClinica';
import { validarPaciente, isMenorDeIdade } from '@/lib/pacienteValidation';
import { cpfValido, mascaraCep, mascaraCpf, mascaraNumero, mascaraTelefone, variantesCpf } from '@/lib/mascaras';
import { prepararFotoPaciente } from '@/lib/prepararFotoPaciente';
import { apagarArquivosClinica, baixarArquivoClinica, enviarArquivoClinica, enviarFotoPaciente } from '@/lib/armazenamento';
import { tipoPorExtensao } from '@/lib/assinaturaArquivo';
import { origemDoDocumento, tipoSeguroParaServir, vistaDoDocumento, type VistaDocumento } from '@/lib/caminhosArquivo';
import { guardarFotoPaciente, useFotoPaciente } from '@/hooks/useFotoPaciente';
import CampoData from '@/components/ui/CampoData';
import HofPreviewRosto from '@/components/clinico/HofPreviewRosto';
import { CONFIG_KEYS } from '@/lib/configKeys';
import { buildDocumentoContexto } from '@/lib/documentVariables';
import { buildPrintDocument, openPrintDocument, printSignatureBlock, printTable, escapePrintHtml, type BuildPrintDocumentOptions } from '@/lib/printDocument';
import PatientContactButtons from '@/components/PatientContactButtons';
import ContasDoPaciente from '@/components/financeiro/ContasDoPaciente';
import ModalConcluirAtendimento from '@/components/financeiro/ModalConcluirAtendimento';
import ModalMotivo from '@/components/financeiro/ModalMotivo';
import ModalNovoAgendamento from '@/components/agenda/ModalNovoAgendamento';
import OrcamentosDoPaciente from '@/components/orcamentos/OrcamentosDoPaciente';
import { alergiasNegadas, alertasDoPaciente, mencoesDeAlergia } from '@/lib/alertasClinicos';
import { enderecoDaClinica, montarCabecalho } from '@/lib/cabecalhoClinica';
import { mudancasDoCadastro } from '@/lib/cadastroPaciente';
import { MudouEmOutraTela } from '@/lib/db/cancelamento';
import { caminhoDaMiniatura, cancelarDocumento, criarDocumento, excluirDocumento as excluirDocumentoDb, type DocumentoEmitido, type DocumentoPacienteUI } from '@/lib/db/documentos';
import { mesclarFicha } from '@/lib/db/fichaClinica';
import { excluirTratamento as excluirTratamentoDb, listarTratamentos } from '@/lib/db/tratamentos';
import { maisNovoPrimeiro, type AnamnesePaciente, type EvolucaoPaciente, type TratamentoPaciente } from '@/lib/db/types';
import { montarContasAReceber, type ConsultaDinheiro, type DebitoDinheiro } from '@/lib/dinheiro';
import { impressaoDoEmitido } from '@/lib/documentoEmitido';
import { diferencas, type FichaJson } from '@/lib/fichaMescla';
import { carregarConsultasEDebitos, carregarFicha, contasDaUnidade, levarContasEmAberto, passarConsultasParaDebito, salvarCadastro, totalDosTratamentos, type FichaCarregada } from '@/lib/fichaPaciente';
import { hojeNoFuso } from '@/lib/fuso';
import { pacienteDaLista } from '@/lib/listaPacientes';
import { arquivosPendentesUI, atualizar, listar, modoDados, modoDadosSincrono, tentarArquivoUI } from '@/lib/local/cliente';
import { meuProfissionalId } from '@/lib/meuProfissional';
import { modelosDaClinica, type ModeloDocumento } from '@/lib/modelosDocumento';
import { formatarDia } from '@/lib/orcamentos';
import { emBlocos } from '@/lib/paginar';
import { acompanharGravacao, gravacoesDoPaciente, guardarRascunho, lerRascunho } from '@/lib/rascunhos';
import { useModulos } from '@/lib/useModulos';
import { FACE_COLORS, FACE_LABELS, ODONTO_TOOLS } from '@/lib/odontogram/constants';
import type { LegacyToothState, OdontoFace, OdontoFaceStatus, OdontoToothStatus } from '@/lib/odontogram/types';
import { aplicarTratamentoNoSnapshot, condicaoQueSeFaz, facesMarcadas, jaFeito, labelCondicao, listarMarcacoesOdontograma } from '@/lib/odontogram/marcacoes';
import { FDI_MISSING_IN_3D } from '@/lib/odontogram/meshToFdi';
import { selectLegacyOdontogram, useOdontogramStore } from '@/store/useOdontogramStore';
import dynamic from 'next/dynamic';

// three.js + drei só entram no bundle quando a vista 3D é aberta
const OdontogramaContainer = dynamic(() => import('@/components/OdontogramaContainer'), {
  ssr: false,
  loading: () => (
    <div className="h-full min-h-[240px] w-full animate-pulse rounded-xl bg-[#f4f6f8]" />
  ),
});

// =============== ODONTOGRAMA - Padrão Codental (Vista Lateral + Oclusal) ===============
type Face = OdontoFace;
type ToothState = LegacyToothState;

const TOOLS = ODONTO_TOOLS;

const campoLabel = 'mb-1.5 block text-xs font-medium text-neutral-500';

function campoClass(editing: boolean) {
  return `box-border h-10 max-h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 disabled:cursor-default ${
    editing ? 'focus:border-neutral-900' : ''
  }`;
}

function semConexao(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Sem como mandar nem buscar arquivo: só no site sem internet. No aplicativo ele fica no computador e sobe depois. */
function semArquivos(): boolean {
  return semConexao() && modoDadosSincrono() !== 'local';
}
const SEM_ARQUIVO = 'Sem internet: este arquivo não está neste computador. Abra de novo quando a conexão voltar.';

// Alvo de toque: 40px no celular, tamanho de antes a partir de sm.
const botaoFecharModal = '-mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:mr-0 sm:h-8 sm:w-8';
const botaoIconeLinha = 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:h-auto sm:w-auto sm:p-1.5';

const ROTULO_STATUS_TRATAMENTO: Record<string, string> = {
  planejado: 'Planejado',
  andamento: 'Em andamento',
  concluido: 'Concluído',
  // Aprovação do orçamento desfeita antes de começar.
  cancelado: 'Cancelado',
};

/** Quem rola a ficha de fato. No celular é a casca de /pacientes; no computador a ficha cabe na tela e ninguém rola. */
function rolagemDaPagina(el: HTMLElement | null): HTMLElement | null {
  for (let no = el?.parentElement ?? null; no; no = no.parentElement) {
    const { overflowY } = getComputedStyle(no);
    if ((overflowY === 'auto' || overflowY === 'scroll') && no.scrollHeight > no.clientHeight) return no;
  }
  return null;
}

const PATIENT_NAV_SECTIONS = [
  { key: 'dados', label: 'Dados', icon: User },
  { key: 'anamnese', label: 'Anamnese', icon: FileText },
  { key: 'odontograma', label: 'Odontograma', icon: Smile },
  { key: 'tratamentos', label: 'Tratamentos', icon: ClipboardList },
  { key: 'documentos', label: 'Documentos', icon: FolderOpen },
  { key: 'debitos', label: 'Débitos', icon: DollarSign },
  { key: 'hof', label: 'HOF', icon: Sparkles },
  { key: 'historico', label: 'Histórico', icon: Clock },
];
/** A aba pedida no endereço (`?tab=`). Nome que não existe abre em Dados, e não numa tela vazia. */
const abaDoLink = (tab: string | null): string => (tab === 'evolucao' ? 'tratamentos' : PATIENT_NAV_SECTIONS.find((s) => s.key === tab)?.key ?? 'dados');

type DocumentoNaTela = DocumentoPacienteUI & { previewUrl?: string; previewVista?: VistaDocumento };

function documentoEhImagem(d: { isImg?: boolean; isPdf?: boolean; tipo?: string | null; nome?: string }) {
  if (documentoEhPdf(d)) return false;
  if (d?.isImg) return true;
  if (String(d?.tipo || '').startsWith('image/') && !String(d?.tipo || '').includes('svg')) return true;
  return /\.(jpe?g|png|webp|gif)$/i.test(String(d?.nome || ''));
}

function documentoEhPdf(d: { isPdf?: boolean; tipo?: string | null; nome?: string }) {
  if (d?.isPdf) return true;
  if (d?.tipo === 'application/pdf') return true;
  return /\.pdf$/i.test(String(d?.nome || ''));
}

const EXTENSOES_DOCUMENTO = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'pdf', 'doc', 'docx', 'txt']);
const EXTENSOES_BLOQUEADAS = new Set(['bat', 'cmd', 'com', 'exe', 'msi', 'dll', 'scr', 'ps1', 'vbs', 'js', 'jse', 'jar', 'sh', 'bash', 'apk', 'html', 'htm', 'svg', 'hta', 'reg', 'iso', 'zip', 'rar', '7z', 'gz', 'php', 'py']);
// O mesmo limite de lib/caminhosArquivo.ts (regraDoCaminho), conferido de novo no servidor.
const TAMANHO_MAX_DOCUMENTO = 10 * 1024 * 1024;

function validarArquivoDocumento(file: File): string | null {
  const partes = file.name.toLowerCase().split('.').filter(Boolean);
  if (partes.length < 2) return 'Envie JPG, PNG, WEBP, GIF, PDF, DOC ou TXT.';
  const extensao = partes[partes.length - 1];
  if (EXTENSOES_BLOQUEADAS.has(extensao) || partes.slice(0, -1).some((parte) => EXTENSOES_BLOQUEADAS.has(parte))) {
    return 'Esse tipo de arquivo não pode ser enviado.';
  }
  if (!EXTENSOES_DOCUMENTO.has(extensao)) return 'Envie JPG, PNG, WEBP, GIF, PDF, DOC ou TXT.';
  const mime = file.type.toLowerCase();
  if (mime && /html|javascript|x-msdownload|x-sh|x-bat|x-executable|x-dosexec|svg/.test(mime)) {
    return 'Esse tipo de arquivo não pode ser enviado.';
  }
  if (file.size <= 0) return 'O arquivo está vazio.';
  if (file.size > TAMANHO_MAX_DOCUMENTO) return 'Arquivo muito grande. O limite é 10 MB.';
  return null;
}

/** Faces agrupadas por situação, com o nome da face no dente certo (palatal/lingual, oclusal/incisal). */
function facesPorStatus(num: number, faces: Array<{ face: OdontoFace; status: OdontoFaceStatus }>) {
  const ordem: OdontoFaceStatus[] = ['carie', 'restaurado', 'tratado'];
  const rotulos: Record<string, string> = { carie: 'Cárie', restaurado: 'Restauração', tratado: 'Tratado' };
  const ordemFaces: OdontoFace[] = ['V', 'M', 'O', 'D', 'L'];
  return ordem
    .map((status) => ({
      status,
      rotulo: rotulos[status],
      nomes: ordemFaces.filter((f) => faces.some((x) => x.face === f && x.status === status)).map((f) => nomeDaFace(f, num)),
    }))
    .filter((g) => g.nomes.length > 0);
}

const QUAD_PERM = {
  sup: [[18,17,16,15,14,13,12,11], [21,22,23,24,25,26,27,28]],
  inf: [[48,47,46,45,44,43,42,41], [31,32,33,34,35,36,37,38]],
};
const QUAD_LEITE = {
  sup: [[55,54,53,52,51], [61,62,63,64,65]],
  inf: [[85,84,83,82,81], [71,72,73,74,75]],
};

// =============== ODONTOGRAMA — PNG 3D + Oclusal 2D ===============
// Cada dente usa imagem PNG realista + quadrado clássico de 5 faces

/** Returns the PNG src path for a given FDI tooth number. */
function toothPngSrc(num: number): string {
  const decade = Math.floor(num / 10);
  const arch = (decade === 1 || decade === 2 || decade === 5 || decade === 6) ? 'sup' : 'inf';
  return `/assets/dentes/dentadura-${arch}-${num}.png`;
}

// OCLUSAL: quadrado com X diagonal + quadrado central = 5 zonas trapezoidais/quadrada
// Todos os dentes têm o mesmo tamanho de quadrado (igual a referência)
const OCC_BOX = {
  outer: { x: 14, y: 14, w: 32, h: 32 },   // quadrado externo
  inner: { x: 24, y: 24, w: 12, h: 12 },   // quadrado central (zona Oclusal)
};

// Calcula os 5 polígonos do quadrado dividido em X
function getOcclusalZones() {
  const o = OCC_BOX.outer;
  const i = OCC_BOX.inner;
  // 4 cantos externos
  const TL = `${o.x},${o.y}`;
  const TR = `${o.x + o.w},${o.y}`;
  const BR = `${o.x + o.w},${o.y + o.h}`;
  const BL = `${o.x},${o.y + o.h}`;
  // 4 cantos internos (do quadrado central)
  const cTL = `${i.x},${i.y}`;
  const cTR = `${i.x + i.w},${i.y}`;
  const cBR = `${i.x + i.w},${i.y + i.h}`;
  const cBL = `${i.x},${i.y + i.h}`;
  return {
    V: `M ${TL} L ${TR} L ${cTR} L ${cTL} Z`,    // trapézio superior (Vestibular)
    D: `M ${TR} L ${BR} L ${cBR} L ${cTR} Z`,    // trapézio direito (Distal)
    L: `M ${BR} L ${BL} L ${cBL} L ${cBR} Z`,    // trapézio inferior (Lingual)
    M: `M ${BL} L ${TL} L ${cTL} L ${cBL} Z`,    // trapézio esquerdo (Mesial)
    O: `M ${cTL} L ${cTR} L ${cBR} L ${cBL} Z`,  // quadrado central (Oclusal)
  };
}

const OCC_ZONES = getOcclusalZones();

// Traço do quadrado das faces: contorno médio e divisões claras, para as cores das marcações aparecerem mais que a grade.
const STROKE = '#94a3b8';        // slate-400 (contorno)
const LINHA_FACE = '#cbd5e1';    // slate-300 (divisões internas)

const IMG_W = 52;
const IMG_H = 76;

/** Visto no canto do quadrado: a coroa ou o implante já está na boca. */
function SeloFeito({ cor }: { cor: string }) {
  const { x, y, w } = OCC_BOX.outer;
  return (
    <g transform={`translate(${x + w - 1.5} ${y + 1.5})`} pointerEvents="none">
      <circle r="4.2" fill={cor} stroke="#ffffff" strokeWidth="1" />
      <path d="M -1.9 0.1 L -0.6 1.5 L 2 -1.4" fill="none" stroke="#ffffff" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

// Vista lateral - imagem PNG realista com sinalização visual por condição
function ToothLateral({ num, state }: { num: number; state: ToothState; isUpper: boolean }) {
  const cond = state.cond;
  const isExtracao = cond === 'extracao';
  const isAusente = cond === 'ausente';
  const isCoroa = cond === 'coroa';
  const isImplante = cond === 'implante';
  const hasTratado = cond === 'normal' && Object.values(state.faces).some(v => v === 'tratado');

  // CSS filter — unified drop-shadow glow per condition
  let imgFilter: string | undefined;
  let imgOpacity = 1;

  if (isExtracao) {
    imgFilter = 'drop-shadow(0 0 6px #dc2626)';
    imgOpacity = 0.5;
  } else if (isAusente) {
    imgFilter = 'grayscale(1)';
    imgOpacity = 0.3;
  } else if (isCoroa) {
    imgFilter = 'drop-shadow(0 0 6px #f59e0b)';
  } else if (isImplante) {
    imgFilter = 'drop-shadow(0 0 6px #06b6d4)';
  } else if (hasTratado) {
    imgFilter = 'drop-shadow(0 0 6px #a855f7)';
  }

  return (
    <div className="relative flex items-center justify-center" style={{ width: IMG_W, height: IMG_H }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={toothPngSrc(num)}
        alt={`Dente ${num}`}
        draggable={false}
        width={IMG_W}
        height={IMG_H}
        className="w-full h-full object-contain pointer-events-none select-none mix-blend-multiply"
        style={{
          opacity: imgOpacity,
          filter: imgFilter,
        }}
      />
      {/* Extração ONLY: X vermelho sobreposto */}
      {isExtracao && (
        <svg className="absolute inset-0 pointer-events-none" width={IMG_W} height={IMG_H} viewBox={`0 0 ${IMG_W} ${IMG_H}`}>
          <g stroke="#dc2626" strokeWidth={2.5} strokeLinecap="round">
            <line x1={10} y1={10} x2={IMG_W - 10} y2={IMG_H - 10} />
            <line x1={IMG_W - 10} y1={10} x2={10} y2={IMG_H - 10} />
          </g>
        </svg>
      )}
    </div>
  );
}

// Vista oclusal - quadrado dividido em X com 5 zonas (igual à referência)
function ToothOcclusal({ num, state, ferramenta, onApply, amplo }: { num: number; state: ToothState; ferramenta: string; onApply: (face: Face) => void; amplo?: boolean }) {
  const [hoverFace, setHoverFace] = useState<Face | null>(null);
  const cond = state.cond;
  const isAusente = cond === 'ausente';
  const tool = TOOLS.find(t => t.key === ferramenta);
  const previewColor = tool?.tipo === 'face' ? tool.color : null;
  const corContorno = cond === 'coroa' ? '#f59e0b' : cond === 'implante' ? '#0ea5e9' : STROKE;

  const o = OCC_BOX.outer;
  const i = OCC_BOX.inner;

  return (
    <div className="relative">
      {/* Tela de toque: recorta a margem do desenho, e o quadrado passa de 26px para 47px sem alargar o dente. */}
      <svg viewBox={amplo ? '11 11 38 38' : '0 0 60 60'} width={amplo ? 56 : 48} height={amplo ? 56 : 48} className={`${isAusente ? 'opacity-40' : ''} block`}>
        <rect x={o.x} y={o.y} width={o.w} height={o.h} rx="4" ry="4" fill="#ffffff"/>

        {/* 5 zonas clicáveis (4 trapézios + quadrado central) */}
        {(['V','D','L','M','O'] as Face[]).map(f => {
          const status = state.faces[f];
          const baseFill = status ? FACE_COLORS[status] : 'transparent';
          const isHover = hoverFace === f;
          const fill = isHover && previewColor ? previewColor : baseFill;
          const opacity = (baseFill === 'transparent' && !isHover) ? 0 : isHover && !status ? 0.45 : 0.92;
          return (
            <path key={f} d={OCC_ZONES[f]} fill={fill} fillOpacity={opacity}
              onClick={(e) => { e.stopPropagation(); onApply(f); }}
              onMouseEnter={() => setHoverFace(f)}
              onMouseLeave={() => setHoverFace(null)}
              className="cursor-pointer transition-opacity"/>
          );
        })}

        {/* Divisões: X dos cantos até o quadrado central */}
        <g stroke={LINHA_FACE} strokeWidth="0.8" fill="none" strokeLinecap="round" style={{pointerEvents:'none'}}>
          <line x1={o.x} y1={o.y} x2={i.x} y2={i.y}/>
          <line x1={o.x + o.w} y1={o.y} x2={i.x + i.w} y2={i.y}/>
          <line x1={o.x + o.w} y1={o.y + o.h} x2={i.x + i.w} y2={i.y + i.h}/>
          <line x1={o.x} y1={o.y + o.h} x2={i.x} y2={i.y + i.h}/>
          <rect x={i.x} y={i.y} width={i.w} height={i.h} rx="1"/>
        </g>

        {/* Contorno por cima das cores: coroa em âmbar, implante em azul, ausente tracejado. */}
        <rect x={o.x} y={o.y} width={o.w} height={o.h} rx="4" ry="4" fill="none" stroke={corContorno}
          strokeWidth={cond === 'coroa' || cond === 'implante' ? 1.8 : 1} strokeDasharray={isAusente ? '3 2' : undefined} style={{pointerEvents:'none'}}/>

        {jaFeito(state) && <SeloFeito cor={corContorno} />}
        {cond === 'extracao' && <g stroke="#dc2626" strokeWidth="2.5" strokeLinecap="round" style={{pointerEvents:'none'}}><line x1={o.x+2} y1={o.y+2} x2={o.x+o.w-2} y2={o.y+o.h-2}/><line x1={o.x+o.w-2} y1={o.y+2} x2={o.x+2} y2={o.y+o.h-2}/></g>}
      </svg>
      {hoverFace && (
        <div className="pointer-events-none absolute -top-8 left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-0.5 text-[11px] font-medium text-white">
          #{num} · {nomeDaFace(hoverFace, num)}
        </div>
      )}
    </div>
  );
}

/** Número do dente; em destaque quando o dente tem alguma marcação, para achar rápido o que já foi anotado. */
function NumeroDente({ num, marcado }: { num: number; marcado: boolean }) {
  return (
    <div className={`rounded-full px-1.5 text-[11px] font-semibold leading-[18px] tabular-nums ${marcado ? 'bg-neutral-900 text-white' : 'text-neutral-500'}`}>
      {num}
    </div>
  );
}

function Tooth({ num, state, ferramenta, onApply, isUpper, esquematico, toque, aoTocar }: { num: number; state: ToothState; ferramenta: string; onApply: (face: Face | null) => void; isUpper: boolean; esquematico?: boolean; toque?: boolean; aoTocar?: () => void }) {
  const marcado = state.cond !== 'normal' || Object.keys(state.faces).length > 0;
  const lateral = !esquematico && <ToothLateral num={num} state={state} isUpper={isUpper} />;
  const conteudo = isUpper ? (
    <>
      {lateral && <>{lateral}<div className="h-1"/></>}
      <ToothOcclusal num={num} state={state} ferramenta={ferramenta} onApply={(f) => onApply(f)} amplo/>
      <div className="mt-1"><NumeroDente num={num} marcado={marcado} /></div>
    </>
  ) : (
    <>
      <div className="mb-1"><NumeroDente num={num} marcado={marcado} /></div>
      <ToothOcclusal num={num} state={state} ferramenta={ferramenta} onApply={(f) => onApply(f)} amplo/>
      {lateral && <><div className="h-1"/>{lateral}</>}
    </>
  );
  // Celular: o dente inteiro é o alvo do toque e abre o painel do dente; as faces pequenas não recebem toque.
  if (aoTocar) {
    return (
      <button
        type="button"
        onClick={aoTocar}
        aria-label={`Dente ${num}, ${nomeDoDente(num)}`}
        className="flex w-[56px] shrink-0 select-none flex-col items-center rounded-lg py-0.5 transition-colors active:bg-neutral-100 [&_path]:pointer-events-none"
      >
        {conteudo}
      </button>
    );
  }
  return <div className="flex flex-col items-center select-none w-[56px] shrink-0">{conteudo}</div>;
}

const NOMES_PERMANENTE = ['', 'incisivo central', 'incisivo lateral', 'canino', '1º pré-molar', '2º pré-molar', '1º molar', '2º molar', '3º molar'];
const NOMES_DECIDUO = ['', 'incisivo central', 'incisivo lateral', 'canino', '1º molar', '2º molar'];

/** Nome do dente pela numeração FDI (ex.: 16 → "1º molar superior direito"). */
function nomeDoDente(num: number): string {
  const quadrante = Math.floor(num / 10);
  const posicao = num % 10;
  const deciduo = quadrante >= 5;
  const q = deciduo ? quadrante - 4 : quadrante;
  const nome = (deciduo ? NOMES_DECIDUO : NOMES_PERMANENTE)[posicao] || 'dente';
  const arcada = q === 1 || q === 2 ? 'superior' : 'inferior';
  const lado = q === 1 || q === 4 ? 'direito' : 'esquerdo';
  return `${nome} ${arcada} ${lado}${deciduo ? ' (de leite)' : ''}`;
}

/** Nome da face no dente certo: palatal em cima, lingual embaixo; incisal nos dentes da frente. */
function nomeDaFace(face: Face, num: number): string {
  const superior = [1, 2, 5, 6].includes(Math.floor(num / 10));
  if (face === 'L') return superior ? 'Palatal' : 'Lingual';
  if (face === 'O') return num % 10 <= 3 ? 'Incisal' : 'Oclusal';
  return FACE_LABELS[face];
}

const FERRAMENTAS_FACE = ODONTO_TOOLS.filter((t) => t.tipo === 'face');
const FERRAMENTAS_DENTE = ODONTO_TOOLS.filter((t) => t.tipo === 'cond');
// Centro de cada zona no desenho de 60×60, para a letra da face.
const CENTRO_FACE: Record<Face, [number, number]> = { V: [30, 18.6], D: [41.4, 30], L: [30, 41.4], M: [18.6, 30], O: [30, 30] };

/** Coroa e implante nascem "para tratar". Aqui se diz que já estão na boca: a marcação fica, e o dente sai da lista. */
function JaTem({ num, cond, feito, onMudar, className = '' }: { num: number; cond: string; feito: boolean; onMudar: (feito: boolean) => void; className?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={feito} aria-label={`O paciente já tem ${cond === 'coroa' ? 'a coroa' : 'o implante'} do dente ${num}`} onClick={() => onMudar(!feito)}
      className={`inline-flex shrink-0 items-center gap-1.5 font-medium text-neutral-700 hover:bg-neutral-50 ${className}`}>
      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${feito ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-300 bg-white'}`}>{feito && <Check size={11} strokeWidth={3} />}</span>
      O paciente já tem
    </button>
  );
}

/**
 * Painel do dente (celular). Mesma lógica do desktop — escolhe a ferramenta, toca na face —, só que com o dente
 * grande: faces de dedo, nome de cada face, condições do dente inteiro e setas para seguir para o próximo dente.
 */
function PainelDente({ num, sequencia, state, ferramenta, onFerramenta, onFace, onTodasFaces, onCondicao, onFeito, onLimpar, onTratar, onTrocar, onFechar }: {
  num: number; sequencia: number[]; state: ToothState; ferramenta: string;
  onFerramenta: (key: string) => void; onFace: (face: Face) => void; onTodasFaces: () => void; onCondicao: (key: string) => void;
  onFeito: (feito: boolean) => void;
  onLimpar: () => void; onTratar: () => void; onTrocar: (num: number) => void; onFechar: () => void;
}) {
  const indice = sequencia.indexOf(num);
  const anterior = indice > 0 ? sequencia[indice - 1] : null;
  const proximo = indice >= 0 && indice < sequencia.length - 1 ? sequencia[indice + 1] : null;
  const ferramentaFace = FERRAMENTAS_FACE.find((t) => t.key === ferramenta) ?? FERRAMENTAS_FACE[1];
  const o = OCC_BOX.outer;
  const i = OCC_BOX.inner;
  const cond = state.cond;
  const facesMarcadas = (['V', 'M', 'O', 'D', 'L'] as Face[]).filter((f) => state.faces[f]);
  const temMarcacao = facesMarcadas.length > 0 || cond !== 'normal';
  const [ultimaFace, setUltimaFace] = useState<Face | null>(null);
  useEffect(() => setUltimaFace(null), [num]);

  const setaClasse = 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-neutral-200 text-neutral-700 disabled:opacity-30';
  return (
    <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
      <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-neutral-200" aria-hidden />
      <div className="flex items-center gap-2">
        <button type="button" className={setaClasse} disabled={anterior === null} onClick={() => anterior !== null && onTrocar(anterior)} aria-label={anterior !== null ? `Dente anterior, ${anterior}` : 'Sem dente anterior'}>
          <ChevronLeft size={18} />
        </button>
        <div className="min-w-0 flex-1 text-center">
          <div className="text-base font-semibold tabular-nums text-neutral-900">Dente {num}</div>
          <div className="truncate text-xs text-neutral-500">{nomeDoDente(num)}</div>
        </div>
        <button type="button" className={setaClasse} disabled={proximo === null} onClick={() => proximo !== null && onTrocar(proximo)} aria-label={proximo !== null ? `Próximo dente, ${proximo}` : 'Sem próximo dente'}>
          <ChevronRight size={18} />
        </button>
        <button type="button" onClick={onFechar} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-100" aria-label="Fechar">
          <X size={18} />
        </button>
      </div>

      {/* Dente grande: cada face com o nome por perto. Vestibular em cima, como na arcada. */}
      <div className="mt-3 flex items-center justify-center gap-3">
        <div className="relative flex h-[clamp(96px,20dvh,136px)] w-[52px] shrink-0 items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={toothPngSrc(num)} alt="" draggable={false} className="h-full w-full select-none object-contain mix-blend-multiply" style={{ opacity: cond === 'ausente' ? 0.3 : cond === 'extracao' ? 0.5 : 1, filter: cond === 'ausente' ? 'grayscale(1)' : undefined }} />
        </div>
        <div className="grid shrink-0 grid-cols-[1.25rem_auto_1.25rem] grid-rows-[1.25rem_auto_1.25rem] items-center justify-items-center text-[11px] font-medium text-neutral-500">
          <span className="col-start-2 row-start-1">{nomeDaFace('V', num)}</span>
          <span className="col-start-1 row-start-2 [writing-mode:vertical-rl] rotate-180">{nomeDaFace('M', num)}</span>
          <svg viewBox="11 11 38 38" className={`col-start-2 row-start-2 block size-[clamp(120px,24dvh,168px)] touch-manipulation ${cond === 'ausente' ? 'opacity-40' : ''}`}>
            <rect x={o.x} y={o.y} width={o.w} height={o.h} rx="2.5" ry="2.5" fill="white" />
            {(['V', 'D', 'L', 'M', 'O'] as Face[]).map((f) => {
              const status = state.faces[f];
              return (
                <path key={f} d={OCC_ZONES[f]} fill={status ? FACE_COLORS[status] : 'transparent'} fillOpacity={status ? 0.9 : 1}
                  onClick={() => { onFace(f); setUltimaFace(f); }}
                  className="cursor-pointer active:opacity-70" aria-label={nomeDaFace(f, num)} role="button" />
              );
            })}
            <g stroke={LINHA_FACE} strokeWidth="0.45" fill="none" strokeLinecap="round" pointerEvents="none">
              <line x1={o.x} y1={o.y} x2={i.x} y2={i.y} />
              <line x1={o.x + o.w} y1={o.y} x2={i.x + i.w} y2={i.y} />
              <line x1={o.x + o.w} y1={o.y + o.h} x2={i.x + i.w} y2={i.y + i.h} />
              <line x1={o.x} y1={o.y + o.h} x2={i.x} y2={i.y + i.h} />
              <rect x={i.x} y={i.y} width={i.w} height={i.h} rx="0.6" />
            </g>
            <rect x={o.x} y={o.y} width={o.w} height={o.h} rx="2.5" ry="2.5" fill="none" pointerEvents="none"
              stroke={cond === 'coroa' ? '#f59e0b' : cond === 'implante' ? '#0ea5e9' : STROKE} strokeWidth={cond === 'coroa' || cond === 'implante' ? 1.1 : 0.6}
              strokeDasharray={cond === 'ausente' ? '1.6 1' : undefined} />
            {(['V', 'D', 'L', 'M', 'O'] as Face[]).map((f) => {
              const status = state.faces[f];
              return (
                <text key={f} x={CENTRO_FACE[f][0]} y={CENTRO_FACE[f][1]} textAnchor="middle" dominantBaseline="central" fontSize="3.6" fontWeight="600"
                  fill={status && status !== 'higido' ? '#fff' : '#94a3b8'} pointerEvents="none">
                  {f === 'O' && num % 10 <= 3 ? 'I' : f === 'L' && [1, 2, 5, 6].includes(Math.floor(num / 10)) ? 'P' : f}
                </text>
              );
            })}
            {jaFeito(state) && <SeloFeito cor={cond === 'coroa' ? '#f59e0b' : '#0ea5e9'} />}
            {cond === 'extracao' && (
              <g stroke="#dc2626" strokeWidth="1.4" strokeLinecap="round" pointerEvents="none">
                <line x1={o.x + 1} y1={o.y + 1} x2={o.x + o.w - 1} y2={o.y + o.h - 1} />
                <line x1={o.x + o.w - 1} y1={o.y + 1} x2={o.x + 1} y2={o.y + o.h - 1} />
              </g>
            )}
          </svg>
          <span className="col-start-3 row-start-2 [writing-mode:vertical-rl]">{nomeDaFace('D', num)}</span>
          <span className="col-start-2 row-start-3">{nomeDaFace('L', num)}</span>
        </div>
      </div>

      {/* O que está marcado neste dente (e o retorno do último toque). */}
      <div className="mt-2 flex min-h-[1.75rem] flex-wrap items-center justify-center gap-1.5" aria-live="polite">
        {!temMarcacao && <span className="text-xs text-neutral-400">{ultimaFace ? `${nomeDaFace(ultimaFace, num)} limpa.` : 'Sem marcação. Toque numa face para marcar.'}</span>}
        {cond !== 'normal' && (
          <span className="rounded-md bg-neutral-900 px-2 py-0.5 text-xs font-medium text-white">{labelCondicao(cond, jaFeito(state))}</span>
        )}
        {facesMarcadas.map((f) => (
          <span key={f} className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium ${ultimaFace === f ? 'bg-neutral-200 text-neutral-900' : 'bg-neutral-100 text-neutral-700'}`}>
            <span className="h-2 w-2 rounded-full" style={{ background: FACE_COLORS[state.faces[f]!], boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.12)' }} />
            {nomeDaFace(f, num)}
          </span>
        ))}
      </div>

      <div className="mt-3 flex items-baseline justify-between">
        <span className="text-xs font-semibold text-neutral-900">Marcar nas faces</span>
        <button type="button" onClick={onTodasFaces} className="-mr-2 px-2 py-1 text-xs font-medium text-neutral-600 underline-offset-2 hover:underline">
          {ferramentaFace.key === 'higido' ? 'Limpar todas as faces' : `${ferramentaFace.label} em todas`}
        </button>
      </div>
      <div className="mt-1.5 grid grid-cols-4 gap-1.5">
        {FERRAMENTAS_FACE.map((t) => (
          // Cor como faixa embaixo (não bolinha ao lado): sobra largura para "Restauração" inteiro em 320px.
          <button key={t.key} type="button" aria-pressed={ferramentaFace.key === t.key} onClick={() => onFerramenta(t.key)}
            className={`inline-flex h-10 min-w-0 items-center justify-center overflow-hidden rounded-md border px-0.5 text-[11px] font-medium tracking-tight ${ferramentaFace.key === t.key ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-700'}`}
            style={{ boxShadow: `inset 0 -3px 0 ${t.key === 'higido' ? '#e5e5e5' : t.color}` }}>
            <span className="truncate">{t.label}</span>
          </button>
        ))}
      </div>

      <div className="mt-3 text-xs font-semibold text-neutral-900">Dente inteiro</div>
      <div className="mt-1.5 grid grid-cols-4 gap-1.5">
        {FERRAMENTAS_DENTE.map((t) => {
          const ativo = cond === t.key;
          return (
            <button key={t.key} type="button" aria-pressed={ativo} onClick={() => onCondicao(t.key)}
              className={`inline-flex h-10 min-w-0 items-center justify-center gap-0.5 overflow-hidden rounded-md border px-0.5 text-[11px] font-medium tracking-tight ${ativo ? 'text-white' : 'border-neutral-200 bg-white text-neutral-700'}`}
              style={ativo ? { background: t.color, borderColor: t.color } : { boxShadow: `inset 0 -3px 0 ${t.color}` }}>
              {ativo && <Check size={12} className="shrink-0" />}
              <span className="truncate">{t.label}</span>
            </button>
          );
        })}
      </div>
      {condicaoQueSeFaz(cond) && <JaTem num={num} cond={cond} feito={jaFeito(state)} onMudar={onFeito} className="mt-2 h-11 w-full rounded-lg border border-neutral-200 px-3 text-sm" />}

      <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <button type="button" onClick={onLimpar} disabled={!temMarcacao} aria-label={`Limpar dente ${num}`}
          className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-neutral-200 text-neutral-600 disabled:opacity-30">
          <Eraser size={16} />
        </button>
        <button type="button" onClick={onTratar} disabled={!temMarcacao}
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 text-sm font-medium text-neutral-800 disabled:opacity-40">
          <Plus size={14} /> Tratar
        </button>
        <button type="button" onClick={proximo !== null ? () => onTrocar(proximo) : onFechar}
          className="inline-flex h-11 items-center justify-center gap-1 rounded-lg bg-neutral-900 text-sm font-medium text-white">
          {proximo !== null ? <>Próximo <ChevronRight size={15} /></> : 'Concluir'}
        </button>
      </div>
    </div>
  );
}

/** Linha do cadastro na tela: as colunas de `pacientes`. */
type FormPaciente = Record<string, any>;
type Plano = { id: string | number; nome: string; ativo?: boolean | null };
/** O que os impressos e os modelos usam da unidade do paciente. */
type DadosDaClinica = {
  linha: Record<string, unknown>;
  preferencias: Record<string, unknown> | null;
  modelosDocumentos: ModeloDocumento[];
  modelosAnamnese: ModeloAnamnese[];
};

export default function PacienteDetalhe() {
  const params = useParams();
  const id = typeof params.id === 'string' ? params.id : Array.isArray(params.id) ? (params.id[0] ?? '') : '';
  // `key`: outro paciente monta a ficha de novo. Texto, popup e marcação de um nunca passam para o outro.
  return <FichaDoPaciente key={id} id={id} />;
}

function FichaDoPaciente({ id }: { id: string }) {
  const searchParams = useSearchParams();
  const tabDoLink = searchParams?.get('tab') ?? null;
  const { clinics: clinicasContexto } = useClinica();
  const { pronto: acessoPronto, pode, administra } = useModulos();
  const { showAlert, showConfirm } = useCustomAlert();

  // ===== Carga =====
  // Nada da ficha aparece nem pode ser gravado antes de `pronta`: ausência de dado não é "nenhum registro".
  // Nome e foto vindos da lista de pacientes: o cabeçalho aparece na hora, enquanto a ficha chega do banco.
  const [daLista] = useState(() => (id ? pacienteDaLista(id) : null));
  const [carga, setCarga] = useState<{ estado: 'carregando' | 'pronta' | 'erro'; frase: string }>({ estado: 'carregando', frase: '' });
  const [tentativa, setTentativa] = useState(0);
  /** O cadastro como está no banco; `form` é o que está sendo editado. */
  const [cadastro, setCadastro] = useState<FormPaciente | null>(null);
  const [form, setForm] = useState<FormPaciente>(() => daLista || {});

  // ===== Ficha clínica (odontograma, texto livre, condições, medicamentos, observações, HOF) =====
  // Preenchida só quando a ficha DESTE paciente chega do banco. Todas essas partes gravam por aqui, e só por aqui.
  const [fichaInicial, setFichaInicial] = useState<{ pacienteId: string; ficha: FichaJson } | null>(null);
  const fichaClinica = useFichaClinica(fichaInicial, {
      aoConflitar: (frase, jaSaiu) => {
          void showAlert(jaSaiu ? `Na ficha de ${form.nome || 'um paciente'}: ${frase}` : frase, { type: 'warning', title: 'A ficha mudou em outro lugar' });
      },
      aoPerderNaSaida: (erro, guardadas) => {
          const frase = `As últimas mudanças na ficha de ${form.nome || 'um paciente'} não foram salvas. ${fraseDeErro(erro, 'Confira a internet.')}`;
          void showAlert(guardadas ? `${frase}\n\nElas estão guardadas nesta janela: antes de fechar, abra a ficha de novo e confira se salvou.` : frase, { type: 'warning', title: 'A ficha não salvou' });
      },
      reler,
  });
  const {
      marcacoesHof, fotosHof: hofFotos, textoLivre: textoOdontogramaLivre, situacao,
      salvarAgora, mudarMarcacoesHof, mudarTextoLivre, acrescentarFoto, tirarFoto, mostrarPrevia,
  } = fichaClinica;
  // A ficha só conta como carregada quando a parte clínica também está na tela.
  const loading = carga.estado !== 'pronta' || !fichaClinica.pronta;

  // Anamnese preenchida e não salva de uma saída sem querer: a ficha volta direto para ela.
  const [abaAtiva, setAbaAtiva] = useState(() => (!tabDoLink && temAnamnesePorSalvar(id) ? 'anamnese' : abaDoLink(tabDoLink)));
  // Link para uma aba com esta mesma ficha já aberta ("Débitos", no cartão do paciente) também leva a ela.
  const [tabSeguida, setTabSeguida] = useState(tabDoLink);
  if (tabDoLink !== tabSeguida) {
      setTabSeguida(tabDoLink);
      if (tabDoLink) setAbaAtiva(abaDoLink(tabDoLink));
  }
  const [visualDocs, setVisualDocs] = useState<'bloco' | 'lista'>('bloco');
  const [ordemDocs, setOrdemDocs] = useState<{ campo: 'nome' | 'data' | 'tamanho'; dir: 'asc' | 'desc' }>({ campo: 'data', dir: 'desc' });
  const [docAberto, setDocAberto] = useState<{ nome: string; url: string; isImg: boolean; isPdf: boolean } | null>(null);
  const [historicoSel, setHistoricoSel] = useState<string | null>(null);
  const [buscaHistorico, setBuscaHistorico] = useState('');
  useEffect(() => {
      if (!historicoSel) return;
      document.getElementById(`linha-${historicoSel}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [historicoSel]);

  // ===== Celular: a página rola inteira e a faixa de abas fica presa no topo =====
  const raizRef = useRef<HTMLDivElement | null>(null);
  const cabecalhoRef = useRef<HTMLDivElement | null>(null);
  const abasRef = useRef<HTMLElement | null>(null);
  const abaJaCentralizada = useRef(false);
  const jaTrocouDeAba = useRef(false);

  // A faixa de abas rola de lado: ao abrir (inclusive por ?tab=) e ao trocar, a aba ativa fica à vista.
  // `loading` entra nas dependências porque a faixa só existe depois que o esqueleto sai.
  useEffect(() => {
      const faixa = abasRef.current;
      const ativa = faixa?.querySelector<HTMLElement>('[aria-current="true"]');
      if (!faixa || !ativa) return;
      // Mexe só no scrollLeft da faixa: scrollIntoView rolaria a página junto.
      const centro = ativa.getBoundingClientRect().left - faixa.getBoundingClientRect().left + faixa.scrollLeft - (faixa.clientWidth - ativa.offsetWidth) / 2;
      faixa.scrollTo({ left: Math.max(0, centro), behavior: abaJaCentralizada.current ? 'smooth' : 'auto' });
      abaJaCentralizada.current = true;
  }, [abaAtiva, loading]);

  // Na chegada a ficha abre do topo. Nas trocas de aba com a página rolada, recua só até a faixa de abas,
  // para o conteúdo novo começar do início sem esconder as abas.
  useEffect(() => {
      const rolagem = rolagemDaPagina(raizRef.current);
      const limite = jaTrocouDeAba.current ? (cabecalhoRef.current?.offsetHeight ?? 0) : 0;
      jaTrocouDeAba.current = true;
      if (rolagem && rolagem.scrollTop > limite) rolagem.scrollTop = limite;
  }, [abaAtiva]);

  // Abaixo de 1024px a ficha é usada com o dedo: o odontograma não encolhe para caber, rola de lado na própria caixa.
  const [telaToque, setTelaToque] = useState(false);
  useEffect(() => {
      const consulta = window.matchMedia('(max-width: 1023px)');
      const aplicar = () => setTelaToque(consulta.matches);
      aplicar();
      consulta.addEventListener('change', aplicar);
      return () => consulta.removeEventListener('change', aplicar);
  }, []);

  // Celular (abaixo de 640px): as faces na arcada ficam pequenas para o dedo; tocar no dente abre o painel do dente.
  const [telaCelular, setTelaCelular] = useState(false);
  useEffect(() => {
      const consulta = window.matchMedia('(max-width: 639px)');
      const aplicar = () => setTelaCelular(consulta.matches);
      aplicar();
      consulta.addEventListener('change', aplicar);
      return () => consulta.removeEventListener('change', aplicar);
  }, []);
  const [denteAberto, setDenteAberto] = useState<number | null>(null);
  useEffect(() => { if (!telaCelular) setDenteAberto(null); }, [telaCelular]);

  const montado = useRef(true);
  useEffect(() => {
      montado.current = true;
      return () => { montado.current = false; };
  }, []);

  const [modoEdicao, setModoEdicao] = useState(false);
  /** O que há de errado no nascimento digitado. Sem isto, data errada seria gravada como "sem data". */
  const [erroNascimento, setErroNascimento] = useState<string | null>(null);
  const [salvandoCadastro, setSalvandoCadastro] = useState(false);
  const [exportando, setExportando] = useState(false);
  const [historico, setHistorico] = useState<Record<string, unknown>[]>([]);
  const [debitos, setDebitos] = useState<Record<string, unknown>[]>([]);
  const [evolucoes, setEvolucoes] = useState<EvolucaoPaciente[]>([]);
  const [anamneses, setAnamneses] = useState<AnamnesePaciente[]>([]);
  const [tratamentos, setTratamentos] = useState<TratamentoPaciente[]>([]);
  const [documentos, setDocumentos] = useState<DocumentoNaTela[]>([]);
  const clinicaId = cadastro?.clinica_id == null || cadastro.clinica_id === '' ? null : Number(cadastro.clinica_id);

  useEffect(() => {
      if (!id) return;
      let vivo = true;
      carregarFicha(id).then((r) => {
          if (!vivo) return;
          const porSalvar = lerRascunho<FormPaciente>(`cadastro:${id}`);
          setCadastro(r.cadastro);
          setForm({ ...r.cadastro, ...porSalvar });
          setModoEdicao(Boolean(porSalvar));
          setHistorico(r.consultas);
          setDebitos(r.debitos);
          setEvolucoes(r.evolucoes);
          setAnamneses(r.anamneses);
          setTratamentos(r.tratamentos);
          setDocumentos(r.documentos);
          setFichaInicial({ pacienteId: id, ficha: r.ficha });
          setCarga({ estado: 'pronta', frase: '' });
          registrarAudit({ acao: 'visualizou', entidade: 'paciente', entidade_id: id });
      }).catch((e) => {
          if (vivo) setCarga({ estado: 'erro', frase: fraseDeErro(e, 'Não foi possível carregar a ficha. Confira a internet e tente de novo.') });
      });
      return () => { vivo = false; };
  }, [id, tentativa]);

  // O que foi mudado em Dados e não foi salvo volta, em edição, quando a pessoa sai da ficha e abre de novo.
  useEffect(() => {
      if (!cadastro) return;
      const mudancas = modoEdicao ? mudancasDoCadastro(cadastro, form) : {};
      // Data errada chega aqui como vazia, e vazia apagaria o nascimento.
      if (erroNascimento !== null) delete mudancas.data_nascimento;
      guardarRascunho(`cadastro:${id}`, Object.keys(mudancas).length ? mudancas : null);
  }, [id, cadastro, form, modoEdicao, erroNascimento]);

  const naTela = { modoEdicao, cadastro, historico, debitos, evolucoes, anamneses, tratamentos, documentos };
  const telaAgora = useRef(naTela);
  useEffect(() => { telaAgora.current = naTela; });

  // Com a ficha aberta, o paciente responde pelo link e outra pessoa registra alergia. Antes de prescrever (e ao fechar
  // a janela do link) a ficha é lida de novo, e a tela diz enquanto a leitura não volta e quando ela não deu.
  const [conferencia, setConferencia] = useState<ConferenciaDasAlergias>(() => (temDocumentoPorEmitir(id) ? 'conferindo' : 'feita'));
  const lida = useRef<FichaCarregada | null>(null);

  /**
   * De volta à ficha depois de um tempo: traz o que outras pessoas registraram, e o que o paciente respondeu pelo link.
   * Lista em que a pessoa mexeu enquanto a leitura ia fica como está: o que ela acabou de registrar sumiria da tela.
   */
  async function reler(): Promise<FichaJson> {
      const antes = telaAgora.current;
      const r = await carregarFicha(id);
      lida.current = r;
      if (montado.current) {
          const agora = telaAgora.current;
          // No aplicativo esta leitura é só deste computador.
          setConferencia((como) => (como !== 'falhou' ? como : modoDadosSincrono() === 'local' ? 'semNuvem' : 'feita'));
          // Cadastro aberto para edição não muda debaixo da pessoa.
          if (!agora.modoEdicao && agora.cadastro === antes.cadastro) { setCadastro(r.cadastro); setForm(r.cadastro); }
          if (agora.historico === antes.historico) setHistorico(r.consultas);
          if (agora.debitos === antes.debitos) setDebitos(r.debitos);
          if (agora.evolucoes === antes.evolucoes) setEvolucoes(r.evolucoes);
          // Numa anamnese pode haver uma alergia: o que chegou entra mesmo que a pessoa tenha salvado outra enquanto a leitura ia.
          setAnamneses((atuais) => (atuais === antes.anamneses ? r.anamneses : maisNovoPrimeiro([
              ...atuais.map((a) => (antes.anamneses.includes(a) && r.anamneses.find((x) => x.id === a.id)) || a),
              ...r.anamneses.filter((a) => !atuais.some((x) => x.id === a.id)),
          ])));
          if (agora.tratamentos === antes.tratamentos) setTratamentos(r.tratamentos);
          if (agora.documentos === antes.documentos) {
              setDocumentos(r.documentos.map((d) => {
                  const previa = agora.documentos.find((x) => x.id === d.id);
                  return { ...d, previewUrl: previa?.previewUrl, previewVista: previa?.previewVista };
              }));
          }
      }
      return r.ficha;
  }

  /** Um registro mudou em outra tela enquanto a pessoa mexia nele: a ficha passa a mostrar como ficou. */
  function relerListas() {
      void fichaClinica.conferirAgora().catch(() => undefined);
  }

  const vezDaConferencia = useRef(0);
  /** Termina quando a leitura volta, ou desiste aos 10 s. */
  function conferirAlergias(): Promise<void> {
      const vez = (vezDaConferencia.current += 1);
      setConferencia('conferindo');
      return new Promise((seguir) => {
          const terminar = (como: ConferenciaDasAlergias) => {
              if (montado.current && vez === vezDaConferencia.current) setConferencia(como);
              seguir();
          };
          const relogio = window.setTimeout(() => terminar('falhou'), 10_000);
          fichaClinica.conferirAgora()
              .then((comNuvem) => terminar(comNuvem ? 'feita' : 'semNuvem'), () => terminar('falhou'))
              .finally(() => window.clearTimeout(relogio));
      });
  }

  /** Na hora de imprimir a receita: as alergias que chegaram enquanto ela era escrita (o paciente respondeu pelo link). */
  async function alergiasQueChegaram(): Promise<string[]> {
      const vistas = new Set(alertas.alergias);
      lida.current = null;
      await conferirAlergias();
      const agora = lida.current as FichaCarregada | null;
      return agora ? alertasDoPaciente(agora.ficha, agora.anamneses).alergias.filter((a) => !vistas.has(a)) : [];
  }

  // A receita que volta sozinha (saída sem querer com ela aberta) também confere, como quem toca em Emitir.
  const [porConferir, setPorConferir] = useState(conferencia === 'conferindo');
  const conferirNaVolta = useRef(conferirAlergias);
  useEffect(() => { conferirNaVolta.current = conferirAlergias; });
  useEffect(() => {
      if (loading || !porConferir) return;
      setPorConferir(false);
      void conferirNaVolta.current();
  }, [loading, porConferir]);

  function tentarDeNovo() {
      setCarga({ estado: 'carregando', frase: '' });
      setTentativa((n) => n + 1);
  }

  // Nome de quem está na conta: assina o que é cancelado ou corrigido no aplicativo (no site quem assina é o banco).
  const [meuNome, setMeuNome] = useState<string | null>(null);
  useEffect(() => {
      let vivo = true;
      (async () => {
          const meuId = await meuProfissionalId();
          if (!meuId) return;
          const { data } = await tabelas.from('profissionais').select('nome').eq('id', meuId).maybeSingle();
          if (vivo) setMeuNome((data as { nome?: string | null } | null)?.nome || null);
      })().catch(() => undefined);
      return () => { vivo = false; };
  }, []);

  // Cabeçalho dos impressos e modelos: sempre da unidade do paciente e sempre do banco. A cópia do navegador pode ser de outra unidade.
  const [daClinica, setDaClinica] = useState<DadosDaClinica | null>(null);
  const [tentativaClinica, setTentativaClinica] = useState(0);
  useEffect(() => {
      if (!clinicaId) return;
      let vivo = true;
      Promise.all([
          tabelas.from('clinicas').select('*').eq('id', clinicaId).maybeSingle(),
          tabelas.from('configuracoes_clinica').select('chave, valor').eq('clinica_id', clinicaId).in('chave', [CONFIG_KEYS.modelos_documentos, CONFIG_KEYS.anamnese_modelos, CONFIG_KEYS.preferencias]),
      ]).then(([clinica, config]) => {
          if (clinica.error || config.error) throw clinica.error || config.error;
          if (!vivo) return;
          const valores = new Map(((config.data || []) as { chave: string; valor: unknown }[]).map((c) => [c.chave, c.valor]));
          const modelosAnamnese = valores.get(CONFIG_KEYS.anamnese_modelos);
          setDaClinica({
              linha: (clinica.data as Record<string, unknown> | null) || {},
              preferencias: (valores.get(CONFIG_KEYS.preferencias) as Record<string, unknown> | undefined) ?? null,
              modelosDocumentos: modelosDaClinica(valores.get(CONFIG_KEYS.modelos_documentos)),
              modelosAnamnese: Array.isArray(modelosAnamnese) && modelosAnamnese.length ? (modelosAnamnese as ModeloAnamnese[]) : MODELOS_PADRAO,
          });
      }).catch((e) => { if (vivo) console.error('[Ficha] dados da clínica:', e); });
      return () => { vivo = false; };
  }, [clinicaId, tentativaClinica]);
  const minhaClinica = clinicasContexto.find((c) => String(c.id) === String(clinicaId));
  const cabecalho = useMemo(
      () => montarCabecalho(daClinica?.linha ?? { nome: minhaClinica?.nome }, daClinica?.preferencias),
      [daClinica, minhaClinica?.nome],
  );
  // No aplicativo a logo fica neste computador depois da primeira vez que abre: assim ela sai no papel também sem internet.
  useEffect(() => {
      if (cabecalho.logo && modoDadosSincrono() === 'local') new window.Image().src = cabecalho.logo;
  }, [cabecalho.logo]);

  // Odontograma + Tratamentos (estado unificado via Zustand — 2D + 3D)
  const teeth = useOdontogramStore((s) => s.teeth);
  const ferramenta = useOdontogramStore((s) => s.activeTool);
  const setFerramenta = useOdontogramStore((s) => s.setActiveTool);
  const loadOdontogramFromLegacy = useOdontogramStore((s) => s.loadFromLegacy);
  const getOdontogramLegacySnapshot = useOdontogramStore((s) => s.getLegacySnapshot);
  const applyOdontogramTool = useOdontogramStore((s) => s.applyTool);
  const resetOdontogramTooth = useOdontogramStore((s) => s.resetTooth);
  const resetOdontogramAll = useOdontogramStore((s) => s.resetAll);
  const setOdontogramToothStatus = useOdontogramStore((s) => s.setToothStatus);
  const setOdontogramFeito = useOdontogramStore((s) => s.setFeito);
  const normalizeOdontogramStorage = useOdontogramStore((s) => s.normalizeStorage);
  const odontograma = useMemo(() => selectLegacyOdontogram(teeth), [teeth]);
  const [tipoArcada, setTipoArcada] = useState<'permanente' | 'leite'>('permanente');
  const [visaoOdonto, setVisaoOdonto] = useState<'anatomica' | 'esquematica' | 'livre'>('anatomica');
  /** Popup de tratamento: `original` nulo = novo, com os dentes já escolhidos. */
  const [tratamentoDeAntes] = useState(() => tratamentoPorSalvar(id));
  const [tratamentoAberto, setTratamentoAberto] = useState<TratamentoAberto | null>(tratamentoDeAntes);
  /** Popup de emitir: receita em branco, ou partindo de um documento já emitido. */
  const [emitirDeAntes] = useState(() => (temDocumentoPorEmitir(id) ? { partida: null } : null));
  const [emitir, setEmitir] = useState<{ partida: { tipo: DocumentoEmitido['tipo']; texto: string } | null } | null>(emitirDeAntes);
  // Salvar, sair e voltar na hora: a ficha pode ter sido lida antes de a evolução, a anamnese, o tratamento, a receita ou
  // o arquivo chegar ao banco, e o registro (ou a alergia nele) pareceria perdido. Quando a gravação termina, lê de novo.
  useEffect(() => {
      let vivo = true;
      void gravacoesDoPaciente(id)?.then(() => {
          if (!vivo) return;
          // Já gravado: o popup dele não volta em branco.
          if (!tratamentoPorSalvar(id)) setTratamentoAberto((aberto) => (aberto === tratamentoDeAntes ? null : aberto));
          if (!temDocumentoPorEmitir(id)) setEmitir((aberto) => (aberto === emitirDeAntes ? null : aberto));
          setPorConferir(true);
      });
      return () => { vivo = false; };
  }, [id, tratamentoDeAntes, emitirDeAntes]);
  const marcacoesOdonto = useMemo(() => listarMarcacoesOdontograma(odontograma), [odontograma]);
  const marcacoesPendentes = useMemo(() => marcacoesOdonto.filter((m) => m.precisaTratamento), [marcacoesOdonto]);
  const [mostrar3D, setMostrar3D] = useState(false);
  const [odontoLargura, setOdontoLargura] = useState(0);
  // Altura livre para a arcada no desktop (a aba ocupa a tela inteira e não rola): da caixa até o fim da aba,
  // menos o espaço reservado à lista de marcações. 0 = sem limite (telas menores rolam a página).
  const [odontoAlturaLivre, setOdontoAlturaLivre] = useState(0);
  const odontoObserverRef = useRef<ResizeObserver | null>(null);
  const odontoCaixaRef = useRef<HTMLDivElement | null>(null);
  const medirOdonto = useCallback((el: HTMLDivElement | null) => {
    odontoCaixaRef.current = el;
    odontoObserverRef.current?.disconnect();
    odontoObserverRef.current = null;
    if (!el) return;
    const raiz = el.closest<HTMLElement>('[data-odonto-raiz]');
    const medir = () => {
      const estilo = getComputedStyle(el);
      setOdontoLargura(el.clientWidth - parseFloat(estilo.paddingLeft) - parseFloat(estilo.paddingRight));
      if (!raiz || !window.matchMedia('(min-width: 1024px)').matches) { setOdontoAlturaLivre(0); return; }
      // Cartão de Marcações: título + umas três linhas à vista; o resto rola dentro dele.
      const RESERVA_LISTA = 210;
      const livre = raiz.getBoundingClientRect().bottom - el.getBoundingClientRect().top - parseFloat(estilo.paddingTop) - parseFloat(estilo.paddingBottom) - RESERVA_LISTA;
      setOdontoAlturaLivre(Math.max(0, Math.round(livre)));
    };
    const observer = new ResizeObserver(medir);
    observer.observe(el);
    if (raiz) observer.observe(raiz);
    odontoObserverRef.current = observer;
  }, []);

  // Tela de toque: a arcada rola de lado e abre centrada na linha média, com os incisivos à vista.
  // `loading` entra nas dependências porque a caixa só existe depois que o esqueleto sai.
  useEffect(() => {
    const caixa = odontoCaixaRef.current;
    if (!telaToque || !caixa) return;
    caixa.scrollLeft = Math.max(0, (caixa.scrollWidth - caixa.clientWidth) / 2);
  }, [telaToque, abaAtiva, tipoArcada, visaoOdonto, loading]);

  // DOCUMENTOS
  const [cancelandoDoc, setCancelandoDoc] = useState<DocumentoNaTela | null>(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const previewsDocumento = useRef<string[]>([]);
  const previasTentadas = useRef(new Set<string>());
  // Miniaturas só quando a aba está aberta em blocos, quatro de cada vez: abrir a ficha não baixa os arquivos.
  useEffect(() => {
      if (abaAtiva !== 'documentos' || visualDocs !== 'bloco' || semArquivos()) return;
      const faltam = documentos.filter((d) => !d.emitido && (documentoEhImagem(d) || documentoEhPdf(d)) && !d.previewVista && !previasTentadas.current.has(d.id));
      if (!faltam.length) return;
      // Cada miniatura que chega muda `documentos` e roda este efeito de novo: marcar antes evita baixar duas vezes.
      faltam.forEach((d) => previasTentadas.current.add(d.id));
      void (async () => {
          for (const parte of emBlocos(faltam, 4)) {
              if (!montado.current) return;
              const prontas = new Map(await Promise.all(parte.map(async (d): Promise<[string, { url?: string; vista: VistaDocumento }]> => {
                  try {
                      const inteira = () => blobDoDocumento(d);
                      const blob = d.temMiniatura && d.storagePath ? await blobDoDocumento({ storagePath: caminhoDaMiniatura(d.storagePath) }).catch(inteira) : await inteira();
                      // A miniatura segue o tipo do Blob montado aqui; o isPdf/isImg da linha só decide se vale tentar.
                      const vista = vistaDoDocumento(blob.type);
                      if (vista === 'baixar') return [d.id, { vista }];
                      const url = URL.createObjectURL(vista === 'imagem' ? await miniatura(blob) : blob);
                      previewsDocumento.current.push(url);
                      return [d.id, { url, vista }];
                  } catch {
                      return [d.id, { vista: 'baixar' }];
                  }
              })));
              setDocumentos((atuais) => atuais.map((d) => {
                  const previa = prontas.get(d.id);
                  return previa ? { ...d, previewUrl: previa.url, previewVista: previa.vista } : d;
              }));
          }
      })();
  }, [abaAtiva, visualDocs, documentos]);
  useEffect(() => () => {
      previewsDocumento.current.forEach((url) => URL.revokeObjectURL(url));
  }, []);
  // No aplicativo o anexo fica no computador até subir para o site: a lista diz o que ainda falta.
  const [aEnviar, setAEnviar] = useState<Map<string, { parado: boolean; frase: string | null }>>(new Map());
  const conferirEnvio = useCallback(() => {
      void arquivosPendentesUI().then((mapa) => { if (montado.current) setAEnviar(mapa); }).catch(() => undefined);
  }, []);
  useEffect(() => {
      if (abaAtiva !== 'documentos' || modoDadosSincrono() !== 'local') return;
      conferirEnvio();
      const relogio = window.setInterval(conferirEnvio, 15_000);
      return () => window.clearInterval(relogio);
  }, [abaAtiva, documentos.length, conferirEnvio]);

  // HARMONIZAÇÃO OROFACIAL (HOF)
  const HOF_TIPOS = [
      { key: 'toxina',         label: 'Toxina Botulínica', color: '#ef4444', unidadePadrao: 'U',  ring: 'ring-red-300' },
      { key: 'preenchimento',  label: 'Preenchimento',     color: '#3b82f6', unidadePadrao: 'mL', ring: 'ring-blue-300' },
      { key: 'labial',         label: 'Preenchimento labial', color: '#db2777', unidadePadrao: 'mL', ring: 'ring-pink-300' },
      { key: 'rino',           label: 'Rinomodelação',     color: '#0891b2', unidadePadrao: 'mL', ring: 'ring-cyan-300' },
      { key: 'olheira',        label: 'Olheiras',          color: '#4f46e5', unidadePadrao: 'mL', ring: 'ring-indigo-300' },
      { key: 'mento',          label: 'Mentoplastia',      color: '#92400e', unidadePadrao: 'mL', ring: 'ring-amber-300' },
      { key: 'mandibula',      label: 'Contorno mandibular', color: '#ca8a04', unidadePadrao: 'mL', ring: 'ring-yellow-300' },
      { key: 'papada',         label: 'Lipo de papada',    color: '#ea580c', unidadePadrao: 'mL', ring: 'ring-orange-300' },
      { key: 'bioestimulador', label: 'Bioestimulador',    color: '#10b981', unidadePadrao: 'mL', ring: 'ring-emerald-300' },
      { key: 'fios',           label: 'Fios de PDO',       color: '#f59e0b', unidadePadrao: 'un', ring: 'ring-amber-300' },
      { key: 'skinbooster',    label: 'Skinbooster',       color: '#0f766e', unidadePadrao: 'mL', ring: 'ring-teal-300' },
      { key: 'peeling',        label: 'Peeling',           color: '#8b5cf6', unidadePadrao: 'mL', ring: 'ring-violet-300' },
      { key: 'microagulhamento', label: 'Microagulhamento', color: '#c026d3', unidadePadrao: 'sess', ring: 'ring-fuchsia-300' },
      { key: 'outro',          label: 'Outro',             color: '#64748b', unidadePadrao: '',   ring: 'ring-slate-300' },
  ];
  const HOF_RETORNO: Record<string, { meses: number; label: string }> = {
      toxina: { meses: 5, label: '4-6 meses' }, preenchimento: { meses: 14, label: '12-18 meses' },
      labial: { meses: 12, label: '9-12 meses' }, rino: { meses: 12, label: '12 meses' },
      olheira: { meses: 12, label: '12 meses' }, mento: { meses: 14, label: '12-18 meses' },
      mandibula: { meses: 14, label: '12-18 meses' }, papada: { meses: 24, label: 'sessões' },
      bioestimulador: { meses: 18, label: '18-24 meses' }, fios: { meses: 12, label: '12 meses' },
      skinbooster: { meses: 6, label: '4-6 meses' }, peeling: { meses: 2, label: '1-3 meses' },
      microagulhamento: { meses: 4, label: '3-6 meses' },
  };
  const [hofPopover, setHofPopover] = useState<{x:number; y:number; open:boolean}>({x:0, y:0, open:false});
  const [hofTipoAtivo, setHofTipoAtivo] = useState('toxina');
  const [hofTexto, setHofTexto] = useState('');
  const [hofDosagem, setHofDosagem] = useState('');
  const [hofProduto, setHofProduto] = useState('');
  const [hofSessaoAtiva, setHofSessaoAtiva] = useState(() => hojeNoFuso());
  /** O que está no campo Sessão; vazio = limpo ou com data errada. A sessão em uso continua a última certa. */
  const [campoSessaoHof, setCampoSessaoHof] = useState(hofSessaoAtiva);
  function mudarSessaoHof(data: string) {
      setCampoSessaoHof(data);
      if (data) setHofSessaoAtiva(data);
  }
  /** Com o campo errado, ponto e foto cairiam na sessão de antes sem a pessoa perceber. */
  function temSessaoHof(): boolean {
      if (campoSessaoHof) return true;
      void showAlert('Escolha a data da sessão antes de continuar.', { type: 'warning' });
      return false;
  }
  const [faceHofAtiva, setFaceHofAtiva] = useState<'feminina' | 'masculina'>('feminina');
  const [savingHof, setSavingHof] = useState(false);
  const [enviandoFoto, setEnviandoFoto] = useState<string | null>(null);
  const [hofModo, setHofModo] = useState<'visualizar' | 'alterar'>('visualizar');
  const [hofVista, setHofVista] = useState<'mapa' | 'demo' | 'frontal'>('mapa');
  /** Consulta a marcar a partir do HOF ou de um tratamento: abre o popup da agenda já preenchido. */
  const [agendar, setAgendar] = useState<{ procedimento: string; observacoes: string; data?: string; profissionalId?: string; tratamentoId?: string; valor?: number } | null>(null);
  const [concluirConsulta, setConcluirConsulta] = useState<number | null>(null);
  const hofSurfaceRef = useRef<HTMLDivElement | null>(null);
  // objectURLs de foto de HOF criados nesta aba a partir do arquivo; só eles entram na impressão.
  const urlsHofDaSessao = useRef(new Set<string>());
  function urlHofDaSessao(blob: Blob) {
      const url = URL.createObjectURL(blob);
      urlsHofDaSessao.current.add(url);
      return url;
  }

  // Fotos do HOF só quando a aba abre, quatro de cada vez.
  const fotosTentadas = useRef(new Set<string>());
  useEffect(() => {
      if (abaAtiva !== 'hof' || semArquivos()) return;
      const faltam = hofFotos.filter((f) => !f.dataUrl && !fotosTentadas.current.has(f.id));
      if (!faltam.length) return;
      faltam.forEach((f) => fotosTentadas.current.add(f.id));
      void (async () => {
          for (const parte of emBlocos(faltam, 4)) {
              if (!montado.current) return;
              await Promise.all(parte.map(async (f) => {
                  try {
                      const origem = origemDoDocumento({ storagePath: f.storagePath, dataUrl: f.embutida });
                      if (!origem) return;
                      const imagem = 'caminho' in origem ? await baixarArquivoClinica(origem.caminho) : new Blob([origem.imagem.bytes], { type: origem.imagem.tipo });
                      if (montado.current) mostrarPrevia(f.id, urlHofDaSessao(imagem));
                  } catch {
                      // A foto fica com o espaço reservado na tela; o registro dela não muda.
                  }
              }));
          }
      })();
  }, [abaAtiva, hofFotos, mostrarPrevia]);

  // DÉBITOS: a aba lê e grava sozinha (components/financeiro). Aqui ficam o número na aba e o histórico.
  const [versaoDinheiro, setVersaoDinheiro] = useState(0);
  const contasEmAberto = useMemo(
      () => montarContasAReceber({ consultas: historico as unknown as ConsultaDinheiro[], debitos: debitos as unknown as DebitoDinheiro[], lancamentos: [] }).length,
      [historico, debitos],
  );
  /** Depois de receber, marcar consulta, lançar débito ou aprovar orçamento. */
  const recarregarDinheiro = useCallback(async () => {
      setVersaoDinheiro((v) => v + 1);
      try {
          const r = await carregarConsultasEDebitos(id);
          setHistorico(r.consultas);
          setDebitos(r.debitos);
      } catch (e) {
          void showAlert(fraseDeErro(e, 'O histórico não foi atualizado. Abra a ficha de novo para ver o valor certo.'), { type: 'warning' });
      }
  }, [id, showAlert]);

  useEffect(() => {
    normalizeOdontogramStorage();
  }, [normalizeOdontogramStorage]);

  // Convênios da clínica, no site e no aplicativo. `null` = ainda não chegou (ou a leitura falhou).
  const [planos, setPlanos] = useState<Plano[] | null>(null);
  const clinicaDoForm = form.clinica_id ? Number(form.clinica_id) : null;
  useEffect(() => {
      if (!clinicaDoForm) return;
      let vivo = true;
      tabelas.from('planos').select('id, nome, ativo').eq('clinica_id', clinicaDoForm).order('nome').then(({ data, error }: { data: unknown; error: unknown }) => {
          if (vivo) setPlanos(error ? null : (data as Plano[] | null) || []);
      });
      return () => { vivo = false; };
  }, [clinicaDoForm]);
  const opcoesPlano = useMemo(() => {
      const atual = form.plano_id ? String(form.plano_id) : '';
      const lista = (planos ?? []).filter((p) => p.ativo !== false || String(p.id) === atual).map((p) => ({ value: String(p.id), label: p.ativo === false ? `${p.nome} (inativo)` : p.nome }));
      // O convênio do paciente aparece mesmo se a lista não carregou: o campo nunca diz "Particular" para quem tem convênio.
      if (atual && !lista.some((o) => o.value === atual)) lista.unshift({ value: atual, label: 'Convênio atual' });
      return [{ value: '', label: 'Particular (sem convênio)' }, ...lista];
  }, [planos, form.plano_id]);

  // Trocar de unidade: só administrador, só entre unidades da mesma rede. O banco confere de novo.
  const podeTransferir = clinicaId ? administra(clinicaId) : true;
  const opcoesClinica = useMemo(() => {
      if (!clinicaId) return [{ value: '', label: 'Sem clínica definida' }, ...opcoesDeClinica(clinicasContexto)];
      if (!minhaClinica) return [{ value: String(clinicaId), label: String(daClinica?.linha.nome || 'Clínica atual') }];
      const daRede = podeTransferir && minhaClinica.rede_id
          ? clinicasContexto.filter((c) => String(c.id) !== String(clinicaId) && c.rede_id === minhaClinica.rede_id)
          : [];
      return opcoesDeClinica([minhaClinica, ...daRede]);
  }, [clinicaId, clinicasContexto, daClinica, minhaClinica, podeTransferir]);

  const menorDeIdade = isMenorDeIdade(form.data_nascimento);
  const [responsavelAberto, setResponsavelAberto] = useState(true);
  const [cpfEncontrado, setCpfEncontrado] = useState<{ id: string; nome: string } | null>(null);
  const [enviandoFotoPerfil, setEnviandoFotoPerfil] = useState(false);
  const fotoPaciente = useFotoPaciente(id, form.foto_url);

  async function buscarPacientePorCpf(cpf: string) {
      if (!cpfValido(cpf)) { setCpfEncontrado(null); return; }
      try {
          const modo = await modoDados();
          let encontrados: Array<{ id: string | number; nome?: string | null }> = [];
          if (modo === 'local') {
              encontrados = await listar<{ id: string | number; nome?: string | null }>('pacientes', {
                  filtros: [{ col: 'cpf', op: 'in', valor: variantesCpf(cpf) }],
                  limite: 5,
              });
          } else {
              const { data } = await tabelas.from('pacientes').select('id, nome, cpf').in('cpf', variantesCpf(cpf)).limit(5);
              encontrados = (data || []) as Array<{ id: string | number; nome?: string | null }>;
          }
          const outro = encontrados.find((p) => String(p.id) !== String(id));
          setCpfEncontrado(outro ? { id: String(outro.id), nome: outro.nome || 'Paciente' } : null);
      } catch {
          setCpfEncontrado(null);
      }
  }

  async function trocarFotoPaciente(arquivo?: File) {
      if (!arquivo) return;
      const modo = await modoDados();
      if (semArquivos()) {
          await showAlert('Sem internet: a foto não pode ser enviada agora.', { type: 'warning' });
          return;
      }
      setEnviandoFotoPerfil(true);
      try {
          const blob = await prepararFotoPaciente(arquivo);
          // A foto fica privada: foto_url guarda o caminho interno com a versão, e a tela lê pela rota autenticada.
          const fotoUrl = await enviarFotoPaciente(String(id), blob);
          if (modo === 'local') {
              await atualizar('pacientes', String(id), { foto_url: fotoUrl });
          } else {
              const { data: mudou, error: updErr } = await tabelas.from('pacientes').update({ foto_url: fotoUrl }).eq('id', id).select('id');
              if (updErr) throw updErr;
              // Alteração barrada pela regra de acesso não dá erro: sem a linha de volta, não gravou.
              if (!(mudou as unknown[] | null)?.length) throw Object.assign(new Error('Você não pode alterar este cadastro.'), { code: 'P0001' });
          }
          guardarFotoPaciente(String(id), fotoUrl, blob);
          setForm((atual) => ({ ...atual, foto_url: fotoUrl }));
          setCadastro((atual) => atual && { ...atual, foto_url: fotoUrl });
      } catch (erro) {
          await showAlert(fraseDoArquivo(erro, 'A foto não foi salva. Confira a internet e tente de novo.'), { type: 'error' });
      } finally {
          setEnviandoFotoPerfil(false);
      }
  }

  function abrirImpressao(opcoes: BuildPrintDocumentOptions) {
      if (openPrintDocument(buildPrintDocument(opcoes))) return;
      void showAlert('O navegador bloqueou a janela de impressão. Libere os pop-ups do Ortus e tente de novo.', { type: 'warning' });
  }

  /** Impressão com o cabeçalho, a logo e o rodapé da clínica (Configurações > Geral). */
  function imprimir(opcoes: BuildPrintDocumentOptions) {
      abrirImpressao({ cabecalho, ...opcoes });
  }

  function cancelarEdicao() {
      setForm(cadastro || {});
      setCpfEncontrado(null);
      setErroNascimento(null);
      setModoEdicao(false);
  }

  /** Pergunta antes de trocar de unidade e devolve o que o paciente deve nela; `null` = a pessoa desistiu ou não dá para trocar. */
  async function confirmarTransferencia(destino: unknown): Promise<ReturnType<typeof contasDaUnidade>['contas'] | null> {
      if (!clinicaId) return [];
      // A ficha pode estar aberta há horas: consultas e contas são lidas agora.
      const agora = await carregarConsultasEDebitos(id);
      const futuras = agora.consultas.filter((h) => h.status === 'agendado' && new Date(String(h.data_hora)).getTime() > Date.now()).length;
      if (futuras > 0) {
          await showAlert(`Este paciente tem ${futuras === 1 ? 'uma consulta marcada' : `${futuras} consultas marcadas`} nesta unidade. Remarque ou cancele antes de trocar de unidade.`, { type: 'warning' });
          return null;
      }
      const nome = opcoesClinica.find((o) => o.value === String(destino))?.label || 'outra unidade';
      const { contas, total } = contasDaUnidade(agora.consultas, agora.debitos, clinicaId);
      const divida = contas.length
          ? `Este paciente deve ${formatarMoeda(total)} nesta unidade, em ${contas.length === 1 ? 'uma conta' : `${contas.length} contas`} em aberto. ${contas.length === 1 ? 'Ela vai junto: o' : 'Elas vão junto: o'} que for recebido depois entra no caixa da unidade nova.\n\n`
          : '';
      const aceitou = await showConfirm(`${divida}A equipe da unidade atual deixa de ver esta ficha. As consultas e o que já foi recebido continuam na unidade atual.`, {
          title: `Transferir para ${nome}?`, type: 'warning', confirmLabel: 'Transferir', cancelLabel: 'Voltar',
      });
      return aceitou ? contas : null;
  }

  /** O paciente já está na unidade nova; as contas em aberto vão em seguida. Se não forem, a pessoa fica sabendo e pode insistir. */
  async function levarContas(de: number, para: number) {
      for (;;) {
          try {
              await levarContasEmAberto(id, de, para);
              return;
          } catch (e) {
              const insistir = await showConfirm(`O paciente mudou de unidade, mas as contas em aberto continuam na antiga. ${fraseDeErro(e, 'Confira a internet.')}`, {
                  title: 'As contas não foram junto', type: 'warning', confirmLabel: 'Tentar de novo', cancelLabel: 'Deixar assim',
              });
              if (!insistir) return;
          }
      }
  }

  /** Só o cadastro, e só as colunas que mudaram: a ficha clínica tem gravação própria (useFichaClinica). */
  async function salvarTudo() {
      if (salvandoCadastro || !cadastro) return;
      const erro = erroNascimento ? `Nascimento: ${erroNascimento}` : validarPaciente(form);
      if (erro) { await showAlert(erro, { type: 'warning' }); return; }
      const mudancas = mudancasDoCadastro(cadastro, form);
      if (Object.keys(mudancas).length === 0) { setModoEdicao(false); return; }
      setSalvandoCadastro(true);
      try {
          const contas = 'clinica_id' in mudancas ? await confirmarTransferencia(mudancas.clinica_id) : [];
          if (contas === null) return;
          await passarConsultasParaDebito(contas);
          const linha = await salvarCadastro(id, mudancas);
          setCadastro(linha);
          setForm(linha);
          setModoEdicao(false);
          registrarAudit({ acao: 'editou', entidade: 'paciente', entidade_id: id });
          if (contas.length && clinicaId) {
              await levarContas(clinicaId, Number(linha.clinica_id));
              void recarregarDinheiro();
          }
          showAlert('Dados salvos com sucesso!', { type: 'success' });
      } catch (e) {
          await showAlert(fraseDeErro(e, 'Os dados não foram salvos. Confira a internet e tente de novo.'), { type: 'error' });
      } finally {
          setSalvandoCadastro(false);
      }
  }

  /** O prontuário e o cadastro do paciente num arquivo só, para entregar a ele (LGPD). */
  async function exportarDados() {
      if (loading || !cadastro || exportando) return;
      setExportando(true);
      try {
          await montarExportacao(cadastro);
      } catch (e) {
          await showAlert(fraseDeErro(e, 'O arquivo não foi gerado. Confira a internet e tente de novo.'), { type: 'error' });
      } finally {
          setExportando(false);
      }
  }

  async function montarExportacao(linha: FormPaciente) {
      // O que ainda estava por gravar entra no arquivo e no banco.
      await salvarAgora();
      const [orcamentos, proteses] = await Promise.all([
          tabelas.from('orcamentos')
              .select('status, valor_total, desconto, validade, observacoes, created_at, enviado_em, aprovado_em, recusado_em, orcamento_itens(procedimento, dente, quantidade, valor_unitario, valor_total)')
              .eq('paciente_id', id),
          tabelas.from('kanban_cartoes').select('tipo_protese, descricao, cor_dente, cor_gengiva, posicao, data_entrega, created_at').eq('paciente_id', id),
      ]);
      // Arquivo pela metade passaria por completo: ou vai tudo, ou diz que não deu.
      if (orcamentos.error || proteses.error) throw orcamentos.error || proteses.error;
      const { id: _id, clinica_id: _clinica, plano_id: _plano, foto_url: _foto, ...dadosCadastrais } = linha;
      const dados = {
          exportado_em: new Date().toISOString(),
          finalidade: 'Portabilidade de dados conforme LGPD (Lei 13.709/2018)',
          clinica: cabecalho.nome,
          paciente: { ...dadosCadastrais, convenio: planos?.find((p) => String(p.id) === String(linha.plano_id))?.nome ?? null },
          ficha_medica: { condicoes: fichaClinica.condicoes, medicamentos: fichaClinica.medicamentos, observacoes: fichaClinica.observacoes, alergias: alertas.alergias },
          anamneses,
          evolucoes,
          odontograma: { dentes: getOdontogramLegacySnapshot(), texto_livre: textoOdontogramaLivre },
          tratamentos,
          harmonizacao: { pontos: marcacoesHof, fotos: hofFotos.map(({ dataUrl: _url, embutida: _embutida, ...foto }) => foto) },
          documentos: documentos.map((d) => (d.emitido
              ? { ...d.emitido, cancelado_em: d.cancelado_em, cancelado_por: d.cancelado_por_nome, cancelado_motivo: d.cancelado_motivo }
              : { nome: d.nome, tipo: d.tipo, tamanho: d.tamanho, enviado_em: d.criado_em })),
          consultas: historico,
          debitos,
          orcamentos: orcamentos.data || [],
          proteses: proteses.data || [],
      };
      const url = URL.createObjectURL(new Blob([JSON.stringify(dados, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `prontuario_paciente_${String(linha.nome || 'paciente').replace(/\s+/g, '_').toLowerCase()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      registrarAudit({ acao: 'exportou', entidade: 'paciente', entidade_id: id, detalhes: { tipo: 'lgpd_portabilidade' } });
      showAlert('Os dados foram exportados em formato estruturado conforme a LGPD.', { type: 'success' });
  }

  // ===== Odontograma helpers =====
  function aplicarFerramenta(numDente: number, face: Face | null) {
      applyOdontogramTool(numDente, face);
  }

  function limparDente(numDente: number) {
      resetOdontogramTooth(numDente);
  }

  /** Celular: abre o painel do dente. As faces pedem uma ferramenta de face; se a ativa for de dente inteiro, volta para Cárie. */
  function abrirDente(numDente: number) {
      if (ODONTO_TOOLS.find((t) => t.key === ferramenta)?.tipo !== 'face') setFerramenta('carie');
      setDenteAberto(numDente);
  }

  function alternarCondicaoDente(numDente: number, condicao: string) {
      const atual = odontograma[numDente]?.cond ?? 'normal';
      setOdontogramToothStatus(numDente, (atual === condicao ? 'normal' : condicao) as OdontoToothStatus);
  }

  /** Sem dentes abre em branco: os marcados entram só por "Tratar marcações", senão uma limpeza daria as cáries como tratadas. */
  function abrirNovoTratamento(dentes: number[] = []) {
      setTratamentoAberto({ original: null, dentes });
  }
  const tratarMarcacoes = () => abrirNovoTratamento(marcacoesPendentes.map((m) => m.num));

  /** Quem já cobra este tratamento: o orçamento aprovado (um débito para tudo) ou um débito só dele. */
  function cobradoPor(t: TratamentoPaciente | null): 'orcamento' | 'debito' | null {
      const valem = debitos.filter((d) => d.status !== 'cancelado');
      if (t?.orcamento_id && valem.some((d) => d.orcamento_id === t.orcamento_id)) return 'orcamento';
      return t && valem.some((d) => d.tratamento_id === t.id) ? 'debito' : null;
  }

  function agendarTratamento(t: TratamentoPaciente, comDebitoNovo = false) {
      setAgendar({
          procedimento: t.procedimento,
          observacoes: [t.dente ? `Dente ${t.dente}` : '', t.observacoes || ''].filter(Boolean).join('\n'),
          data: t.data || undefined,
          profissionalId: t.profissional_id ? String(t.profissional_id) : undefined,
          tratamentoId: t.id,
          // Coberto por orçamento ou débito: a consulta vale 0, para não cobrar de novo.
          valor: comDebitoNovo || cobradoPor(t) ? 0 : t.valor,
      });
  }

  async function aoSalvarTratamento(r: ResultadoDoTratamento) {
      setTratamentoAberto(null);
      setTratamentos((atuais) => maisNovoPrimeiro([r.tratamento, ...atuais.filter((t) => t.id !== r.tratamento.id)]));
      const antes = montado.current ? getOdontogramLegacySnapshot() : odontograma;
      const { next, changed: odontogramaMudou } = aplicarTratamentoNoSnapshot(antes, r.dentesTratados, r.dentesProntos);
      if (!montado.current) {
          // A pessoa saiu enquanto salvava, e o odontograma da tela já pode ser o de outro paciente: a marcação vai direto para a ficha deste.
          const gravada = odontogramaMudou ? await mesclarFicha(id, diferencas({ odontograma: antes }, { odontograma: next })).catch(() => null) : { conflitos: [] };
          if (!gravada || gravada.conflitos.length) void showAlert(`O tratamento de ${form.nome || 'um paciente'} foi salvo, mas o odontograma não mudou. Abra a ficha e confira os dentes.`, { type: 'warning' });
          return;
      }
      if (odontogramaMudou) loadOdontogramFromLegacy(next);
      if (r.debitoCriado) void recarregarDinheiro();
      // O débito criado agora ainda não voltou na lista: diz aqui, senão a consulta cobraria o mesmo valor.
      if (r.agendar) { agendarTratamento(r.tratamento, r.debitoCriado); return; }

      // Concluiu o tratamento com a consulta dele ainda aberta: oferece fechar a consulta também.
      const consulta = r.concluiu
          ? historico.find((h) => h.status === 'agendado' && h.tratamento_id === r.tratamento.id && hojeNoFuso(undefined, new Date(String(h.data_hora))) <= hojeNoFuso())
          : undefined;
      if (consulta) {
          const quando = new Date(String(consulta.data_hora)).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
          const concluir = await showConfirm(`A consulta deste tratamento, de ${quando}, ainda está aberta na agenda.`, {
              title: 'Concluir a consulta também?', type: 'success', confirmLabel: 'Concluir consulta', cancelLabel: 'Agora não',
          });
          if (concluir) setConcluirConsulta(Number(consulta.id));
          return;
      }
      const tambem = [odontogramaMudou && 'odontograma atualizado', r.debitoCriado && 'débito registrado na aba Débitos'].filter(Boolean).join(' e ');
      showAlert(tambem ? `Tratamento salvo, ${tambem}.` : 'Tratamento salvo com sucesso!', { type: 'success' });
  }

  async function excluirTratamento(t: TratamentoPaciente) {
      const cobranca = cobradoPor(t);
      if (cobranca === 'orcamento') {
          await showAlert('Este tratamento veio de um orçamento aprovado. Para tirar, desfaça a aprovação em Orçamentos.', { type: 'warning' });
          return;
      }
      const aviso = cobranca === 'debito' ? 'O débito dele continua na aba Débitos.' : 'Não dá para desfazer.';
      if (!(await showConfirm(aviso, { title: 'Excluir este tratamento?', type: 'error', confirmLabel: 'Excluir' }))) return;
      try {
          await excluirTratamentoDb(t.id);
          setTratamentos((atuais) => atuais.filter((x) => x.id !== t.id));
      } catch (e) {
          if (e instanceof MudouEmOutraTela) relerListas();
          await showAlert(fraseDeErro(e, 'O tratamento não foi excluído. Tente de novo.'), { type: 'error' });
      }
  }

  // ===== HOF helpers =====
  function hofTipoInfo(key: string) { return HOF_TIPOS.find(t => t.key === key) || HOF_TIPOS[HOF_TIPOS.length - 1]; }
  const escreverDose = (valor: number) => valor.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  const lerDose = (dosagem: unknown) => parseFloat(String(dosagem || '').replace(',', '.')) || 0;
  /** "0,3 mL": o protocolo guarda a dose com ponto, e quem lê espera vírgula. */
  const doseDoPonto = (m: HofMarcacao) => [String(m.dosagem).replace(/^(\d+)\.(\d+)$/, '$1,$2'), m.unidade].filter(Boolean).join(' ');

  function handleFaceClick(e: MouseEvent<HTMLDivElement>) {
      if (hofModo !== 'alterar' || !temSessaoHof()) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;
      const preenchendo = hofPopover.open && Boolean(hofTexto || hofDosagem || hofProduto);
      setHofPopover({ x, y, open: true });
      // Tocar em outro lugar do rosto só muda o ponto de lugar: o que já foi escrito nele fica.
      if (preenchendo) return;
      setHofTexto('');
      setHofDosagem('');
      setHofProduto('');
  }

  function salvarMarcacaoHof() {
      if (!hofTexto.trim() || !temSessaoHof()) return;
      const tipoInfo = hofTipoInfo(hofTipoAtivo);
      const nova: HofMarcacao = {
          id: crypto.randomUUID(), x: hofPopover.x, y: hofPopover.y,
          texto: hofTexto.trim(), data: hojeNoFuso(),
          tipo: hofTipoAtivo, dosagem: hofDosagem.trim(), unidade: tipoInfo.unidadePadrao,
          produto: hofProduto.trim(), sessao: hofSessaoAtiva,
      };
      mudarMarcacoesHof((prev) => [...prev, nova]);
      setHofPopover({ x: 0, y: 0, open: false });
      setHofTexto(''); setHofDosagem(''); setHofProduto('');
  }

  /** Ponto marcado hoje sai na hora: é correção. O de outro dia é registro, e a ficha salva sozinha: pergunta antes. */
  async function excluirMarcacaoHof(ponto: HofMarcacao) {
      if (ponto.data !== hojeNoFuso() && !(await showConfirm('Ele sai da ficha, e não dá para desfazer.', { title: `Excluir o ponto de ${formatarDia(ponto.data || ponto.sessao)}?`, type: 'error', confirmLabel: 'Excluir' }))) return;
      mudarMarcacoesHof((prev) => prev.filter((m) => m.id !== ponto.id));
  }

  const hofSessoes = Array.from(new Set([...marcacoesHof.map(m => m.sessao || m.data), ...hofFotos.map(f => f.sessao)])).sort().reverse();

  async function uploadHofFoto(e: ChangeEvent<HTMLInputElement>, angulo: string) {
      const campo = e.target;
      const file = campo.files?.[0];
      if (!file || !temSessaoHof()) { campo.value = ''; return; }
      if (!file.type.startsWith('image/')) {
          campo.value = '';
          await showAlert('Envie a foto em JPG ou PNG.', { type: 'warning' });
          return;
      }
      if (semArquivos()) {
          campo.value = '';
          await showAlert('Sem internet: a foto não pode ser enviada agora. As marcações do HOF continuam sendo salvas.', { type: 'warning' });
          return;
      }
      setEnviandoFoto(angulo);
      try {
          const blob = await comprimirImagem(file);
          const caminho = `pacientes/${id}/hof/${Date.now()}_${angulo.replace(/[°\s]/g, '')}.jpg`;
          await enviarArquivoClinica(caminho, blob, { contentType: 'image/jpeg' });
          const foto = { id: crypto.randomUUID(), sessao: hofSessaoAtiva, angulo, storagePath: caminho, criado_em: new Date().toISOString() };
          if (montado.current) {
              acrescentarFoto({ ...foto, dataUrl: urlHofDaSessao(blob) });
              // Grava já: o arquivo subiu e a ficha precisa apontar para ele. Se falhar, a situação no alto avisa e tenta de novo.
              void salvarAgora();
          } else {
              // A pessoa saiu da ficha enquanto a foto subia: sem isto o arquivo ficaria solto, fora da ficha.
              await mesclarFicha(id, [{ caminho: ['hof_fotos', { id: foto.id }], valor: foto }]);
          }
      } catch (erro) {
          await showAlert(fraseDoArquivo(erro, 'A foto não foi enviada. Confira a internet e tente de novo.'), { type: 'error' });
      } finally {
          setEnviandoFoto(null);
          campo.value = '';
      }
  }

  async function excluirHofFoto(fid: string) {
      const foto = hofFotos.find((f) => f.id === fid);
      if (!foto) return;
      if (!(await showConfirm('A foto sai da ficha e o arquivo é apagado. Não dá para desfazer.', { title: 'Excluir esta foto?', type: 'error', confirmLabel: 'Excluir' }))) return;
      const devolver = async (frase: string) => {
          acrescentarFoto(foto);
          await showAlert(frase, { type: 'error' });
      };
      // Primeiro a ficha, depois o arquivo: se a ficha não gravar, a foto não pode ficar sem imagem.
      tirarFoto(fid);
      if (!(await salvarAgora())) { await devolver('A foto não foi excluída, porque a ficha não salvou. Confira a internet e tente de novo.'); return; }
      if (!foto.storagePath) return;
      try {
          await apagarArquivosClinica([foto.storagePath]);
      } catch (erro) {
          // No aplicativo sem internet o registro sai agora e o arquivo fica para depois.
          if (semConexao()) return;
          await devolver(`O arquivo da foto não foi apagado, e ela continua na ficha. ${fraseDoArquivo(erro, 'Tente de novo.')}`);
      }
  }

  function calcularAlertasHof() {
      const hoje = new Date();
      const alertas: { tipo: string; label: string; cor: string; ultimaSessao: string; vencimento: Date; diasRestantes: number }[] = [];
      const tiposUsados = Array.from(new Set(marcacoesHof.map(m => m.tipo)));
      tiposUsados.forEach(tipo => {
          const retorno = HOF_RETORNO[tipo];
          if (!retorno) return;
          const sessoesTipo = marcacoesHof.filter(m => m.tipo === tipo).map(m => m.sessao || m.data).filter(Boolean).sort().reverse();
          if (!sessoesTipo.length) return;
          const ultimaSessao = sessoesTipo[0];
          const vencimento = new Date(ultimaSessao + 'T12:00:00');
          vencimento.setMonth(vencimento.getMonth() + retorno.meses);
          const diasRestantes = Math.ceil((vencimento.getTime() - hoje.getTime()) / (1000 * 60 * 60 * 24));
          const tipoInfo = hofTipoInfo(tipo);
          alertas.push({ tipo, label: tipoInfo.label, cor: tipoInfo.color, ultimaSessao, vencimento, diasRestantes });
      });
      return alertas.sort((a, b) => a.diasRestantes - b.diasRestantes);
  }
  const hofAlertas = calcularAlertasHof();

  function resumoHofParaAgenda(marcas: HofMarcacao[]) {
      const labels = Array.from(new Set(marcas.map((m) => m.tipo))).map((tipo) => hofTipoInfo(tipo).label);
      const procedimento = labels.length === 1 ? labels[0] : 'Harmonização orofacial';
      const linhas = marcas.map((m) => {
          const info = hofTipoInfo(m.tipo);
          const dose = m.dosagem ? ` ${doseDoPonto(m)}` : '';
          const produto = m.produto ? ` · ${m.produto}` : '';
          return `${info.label}${dose}${produto}${m.texto ? ` — ${m.texto}` : ''}`;
      });
      const sessao = hofSessaoAtiva
          ? new Date(hofSessaoAtiva + 'T12:00:00').toLocaleDateString('pt-BR')
          : '';
      return {
          procedimento,
          observacoes: [`Demonstração HOF${sessao ? ` · sessão ${sessao}` : ''}`, ...linhas].join('\n'),
          data: hofSessaoAtiva,
      };
  }

  /** Os pontos já se salvam sozinhos; o botão confirma e oferece marcar a consulta. */
  async function salvarHof() {
      if (savingHof) return;
      setSavingHof(true);
      const salvou = await salvarAgora();
      setSavingHof(false);
      if (!salvou) {
          await showAlert('O procedimento ainda não foi salvo. Confira a internet: a ficha continua tentando.', { type: 'error' });
          return;
      }
      // Só a sessão escolhida vai para a agenda: com as outras junto, a consulta sairia com procedimentos de outro dia.
      const marcas = marcacoesHof.filter((m) => (m.sessao || m.data) === hofSessaoAtiva);
      if (!marcas.length) {
          showAlert('Procedimento HOF salvo.', { type: 'success' });
          return;
      }
      const marcar = await showConfirm(
          'O procedimento foi salvo como demonstração. Quer agendar agora, sem sair desta tela?',
          { title: 'Agendar procedimento?', type: 'success', confirmLabel: 'Agendar', cancelLabel: 'Agora não' },
      );
      if (marcar) setAgendar(resumoHofParaAgenda(marcas));
  }

  // ===== HOF Protocol Templates =====
  const HOF_PROTOCOLOS = [
      { nome: 'Full Face Toxina', pontos: [
          { x: 50, y: 24, tipo: 'toxina', texto: 'Frontal (região central)', dosagem: '6', produto: '' },
          { x: 38, y: 26, tipo: 'toxina', texto: 'Frontal (lateral esquerda)', dosagem: '4', produto: '' },
          { x: 62, y: 26, tipo: 'toxina', texto: 'Frontal (lateral direita)', dosagem: '4', produto: '' },
          { x: 50, y: 39, tipo: 'toxina', texto: 'Glabela (prócero)', dosagem: '6', produto: '' },
          { x: 44, y: 37, tipo: 'toxina', texto: 'Glabela (corrugador E)', dosagem: '6', produto: '' },
          { x: 56, y: 37, tipo: 'toxina', texto: 'Glabela (corrugador D)', dosagem: '6', produto: '' },
          { x: 24, y: 44, tipo: 'toxina', texto: 'Periorbital esquerdo (pés de galinha)', dosagem: '8', produto: '' },
          { x: 76, y: 44, tipo: 'toxina', texto: 'Periorbital direito (pés de galinha)', dosagem: '8', produto: '' },
      ]},
      { nome: 'Preenchimento Labial (1 mL)', pontos: [
          { x: 46, y: 67.5, tipo: 'labial', texto: 'Lábio superior (arco do cupido E)', dosagem: '0.3', produto: '' },
          { x: 54, y: 67.5, tipo: 'labial', texto: 'Lábio superior (arco do cupido D)', dosagem: '0.3', produto: '' },
          { x: 50, y: 71.5, tipo: 'labial', texto: 'Lábio inferior (corpo central)', dosagem: '0.4', produto: '' },
      ]},
      { nome: 'Lip Flip', pontos: [
          { x: 46, y: 67, tipo: 'toxina', texto: 'Orbicular superior E', dosagem: '2', produto: '' },
          { x: 54, y: 67, tipo: 'toxina', texto: 'Orbicular superior D', dosagem: '2', produto: '' },
      ]},
      { nome: 'Preenchimento Malar', pontos: [
          { x: 30, y: 51, tipo: 'preenchimento', texto: 'Malar esquerdo (ponto de luz)', dosagem: '0.5', produto: '' },
          { x: 70, y: 51, tipo: 'preenchimento', texto: 'Malar direito (ponto de luz)', dosagem: '0.5', produto: '' },
      ]},
      { nome: 'Bigode Chinês (Nasogeniano)', pontos: [
          { x: 41, y: 63, tipo: 'preenchimento', texto: 'Sulco nasolabial esquerdo', dosagem: '0.5', produto: '' },
          { x: 59, y: 63, tipo: 'preenchimento', texto: 'Sulco nasolabial direito', dosagem: '0.5', produto: '' },
      ]},
      { nome: 'Olheiras', pontos: [
          { x: 38, y: 47, tipo: 'olheira', texto: 'Sulco lacrimal esquerdo', dosagem: '0.3', produto: '' },
          { x: 62, y: 47, tipo: 'olheira', texto: 'Sulco lacrimal direito', dosagem: '0.3', produto: '' },
      ]},
      { nome: 'Rinomodelação', pontos: [
          { x: 50, y: 49, tipo: 'rino', texto: 'Dorso nasal', dosagem: '0.2', produto: '' },
          { x: 50, y: 57, tipo: 'rino', texto: 'Ponta nasal', dosagem: '0.1', produto: '' },
      ]},
      { nome: 'Mento e Mandíbula', pontos: [
          { x: 50, y: 81, tipo: 'mento', texto: 'Pogônio (projeção do mento)', dosagem: '1', produto: '' },
          { x: 26, y: 76, tipo: 'mandibula', texto: 'Ângulo e corpo mandibular E', dosagem: '1', produto: '' },
          { x: 74, y: 76, tipo: 'mandibula', texto: 'Ângulo e corpo mandibular D', dosagem: '1', produto: '' },
      ]},
      { nome: 'Masseter (bruxismo / afinamento)', pontos: [
          { x: 22, y: 70, tipo: 'toxina', texto: 'Masseter esquerdo', dosagem: '25', produto: '' },
          { x: 78, y: 70, tipo: 'toxina', texto: 'Masseter direito', dosagem: '25', produto: '' },
      ]},
      { nome: 'Lipo de Papada', pontos: [
          { x: 50, y: 89, tipo: 'papada', texto: 'Região submentual', dosagem: '2', produto: '' },
      ]},
      { nome: 'Bioestimulação Full Face', pontos: [
          { x: 18, y: 34, tipo: 'bioestimulador', texto: 'Região temporal esquerda', dosagem: '1', produto: '' },
          { x: 82, y: 34, tipo: 'bioestimulador', texto: 'Região temporal direita', dosagem: '1', produto: '' },
          { x: 30, y: 52, tipo: 'bioestimulador', texto: 'Malar esquerdo', dosagem: '1', produto: '' },
          { x: 70, y: 52, tipo: 'bioestimulador', texto: 'Malar direito', dosagem: '1', produto: '' },
          { x: 26, y: 74, tipo: 'bioestimulador', texto: 'Mandibular esquerdo', dosagem: '1', produto: '' },
          { x: 74, y: 74, tipo: 'bioestimulador', texto: 'Mandibular direito', dosagem: '1', produto: '' },
      ]},
      { nome: 'Fios de PDO – Terço Inferior', pontos: [
          { x: 28, y: 63, tipo: 'fios', texto: 'Fio sustentação malar/jowl E', dosagem: '3', produto: '' },
          { x: 72, y: 63, tipo: 'fios', texto: 'Fio sustentação malar/jowl D', dosagem: '3', produto: '' },
          { x: 26, y: 73, tipo: 'fios', texto: 'Fio contorno mandibular E', dosagem: '2', produto: '' },
          { x: 74, y: 73, tipo: 'fios', texto: 'Fio contorno mandibular D', dosagem: '2', produto: '' },
      ]},
      { nome: 'Skinbooster Full Face', pontos: [
          { x: 32, y: 55, tipo: 'skinbooster', texto: 'Hemiface esquerda', dosagem: '1', produto: '' },
          { x: 68, y: 55, tipo: 'skinbooster', texto: 'Hemiface direita', dosagem: '1', produto: '' },
      ]},
  ];
  const [modalProtocolo, setModalProtocolo] = useState(false);
  const [pontoHof, setPontoHof] = useState<HofMarcacao | null>(null);

  function aplicarProtocolo(idx: number) {
      if (!temSessaoHof()) return;
      const proto = HOF_PROTOCOLOS[idx];
      const novas: HofMarcacao[] = proto.pontos.map((p) => ({
          id: crypto.randomUUID(), x: p.x, y: p.y,
          texto: p.texto, data: hojeNoFuso(),
          tipo: p.tipo, dosagem: p.dosagem, unidade: hofTipoInfo(p.tipo).unidadePadrao,
          produto: p.produto, sessao: hofSessaoAtiva,
      }));
      mudarMarcacoesHof((prev) => [...prev, ...novas]);
      setModalProtocolo(false);
  }

  /**
   * Termo e PDF são da sessão escolhida: com todas juntas, o paciente autorizaria de novo o que já foi feito em outro dia.
   * `null` = não há o que imprimir nela, e a pessoa já foi avisada.
   */
  function sessaoParaImprimir({ comFotos }: { comFotos: boolean }): { pontos: HofMarcacao[]; fotos: typeof hofFotos } | null {
      if (!temSessaoHof()) return null;
      const pontos = marcacoesHof.filter((m) => (m.sessao || m.data) === hofSessaoAtiva);
      // A janela de impressão herda a origem do Ortus: só entra foto cujo objectURL foi criado nesta aba.
      const fotos = comFotos ? hofFotos.filter((f) => f.sessao === hofSessaoAtiva && urlsHofDaSessao.current.has(f.dataUrl)) : [];
      if (pontos.length || fotos.length) return { pontos, fotos };
      const porCarregar = comFotos && hofFotos.some((f) => f.sessao === hofSessaoAtiva);
      void showAlert(porCarregar
          ? 'As fotos desta sessão ainda não carregaram. Espere um instante e tente de novo.'
          : `Nada marcado na sessão de ${formatarDia(hofSessaoAtiva)}. ${marcacoesHof.length ? 'Marque os pontos ou escolha outra data em Sessão.' : 'Marque os pontos antes de imprimir.'}`, { type: 'warning' });
      return null;
  }

  function imprimirMapaHof() {
      const sessao = sessaoParaImprimir({ comFotos: true });
      if (!sessao) return;
      const svgRosto = `<svg viewBox="0 0 300 400" style="width:100%;height:100%;" xmlns="http://www.w3.org/2000/svg">
          <defs><linearGradient id="fg" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#e2e8f0" stop-opacity="0.3"/><stop offset="100%" stop-color="#cbd5e1" stop-opacity="0.15"/></linearGradient></defs>
          <ellipse cx="150" cy="195" rx="105" ry="140" fill="url(#fg)" stroke="#94a3b8" stroke-width="1.5"/>
          <ellipse cx="44" cy="185" rx="12" ry="24" fill="none" stroke="#94a3b8" stroke-width="1.2"/>
          <ellipse cx="256" cy="185" rx="12" ry="24" fill="none" stroke="#94a3b8" stroke-width="1.2"/>
          <path d="M95 145 Q115 135 135 143" fill="none" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>
          <path d="M165 143 Q185 135 205 145" fill="none" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>
          <ellipse cx="115" cy="165" rx="18" ry="10" fill="none" stroke="#94a3b8" stroke-width="1.3"/>
          <circle cx="115" cy="165" r="4" fill="#94a3b8"/>
          <ellipse cx="185" cy="165" rx="18" ry="10" fill="none" stroke="#94a3b8" stroke-width="1.3"/>
          <circle cx="185" cy="165" r="4" fill="#94a3b8"/>
          <path d="M150 175 L150 215 M140 222 Q150 230 160 222" fill="none" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round"/>
          <path d="M120 260 Q135 250 150 252 Q165 250 180 260" fill="none" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round"/>
          <path d="M120 260 Q150 278 180 260" fill="none" stroke="#94a3b8" stroke-width="1.2" stroke-linecap="round"/>
          ${sessao.pontos.map(m => {
              const ti = hofTipoInfo(m.tipo);
              return `<circle cx="${escapePrintHtml(Number(m.x) * 3)}" cy="${escapePrintHtml(Number(m.y) * 4)}" r="6" fill="${escapePrintHtml(ti.color)}" stroke="white" stroke-width="2"/>`;
          }).join('')}
      </svg>`;

      const rows = sessao.pontos.map((m) => {
          const ti = hofTipoInfo(m.tipo);
          return [
              `<span class="ortus-dot" style="background:${escapePrintHtml(ti.color)}"></span>`,
              `<strong style="color:${escapePrintHtml(ti.color)}">${escapePrintHtml(ti.label)}</strong>`,
              escapePrintHtml(m.texto),
              escapePrintHtml(m.dosagem ? doseDoPonto(m) : '—'),
              escapePrintHtml(m.produto || '—'),
              escapePrintHtml(formatarDia(m.data || m.sessao)),
          ];
      });

      const legend = HOF_TIPOS.filter(t => sessao.pontos.some(m => m.tipo === t.key)).map(t =>
          `<span class="ortus-legend-item"><span class="ortus-dot" style="background:${escapePrintHtml(t.color)}"></span>${escapePrintHtml(t.label)}</span>`
      ).join('');

      const fotosHtml = sessao.fotos.length > 0 ? `
          <div class="page-break"></div>
          <div class="ortus-section-title">Registro Fotográfico</div>
          <div class="ortus-photo-grid">
              ${sessao.fotos.map(f => `<div class="ortus-photo-card">
                  <img src="${escapePrintHtml(f.dataUrl)}" alt="${escapePrintHtml(f.angulo)}"/>
                  <div class="ortus-photo-cap">${escapePrintHtml(f.angulo)} — ${escapePrintHtml(formatarDia(f.sessao))}</div>
              </div>`).join('')}
          </div>` : '';

      imprimir({
          title: 'Mapa de Harmonização Orofacial',
          accentColor: '#9333ea',
          clinicSubtitle: 'Harmonização Orofacial (HOF)',
          toolbarLabel: `HOF — ${form.nome}`,
          meta: [
              { label: 'Paciente', value: form.nome || '—' },
              { label: 'CPF', value: form.cpf || '—' },
              { label: 'Telefone', value: form.telefone || '—' },
              { label: 'Email', value: form.email || '—' },
              { label: 'Sessão', value: formatarDia(hofSessaoAtiva) },
          ],
          bodyHtml: `
            <div class="ortus-section-title">Mapa Facial</div>
            <div class="ortus-face-map">${svgRosto}</div>
            <div class="ortus-legend">${legend}</div>
            <div class="ortus-section-title">Detalhamento dos Procedimentos</div>
            ${printTable(['', 'Tipo', 'Procedimento', 'Dose', 'Produto', 'Data'], rows)}
            ${fotosHtml}
          `,
          footerNote: 'Documento clínico — uso interno. Gerado pelo Sistema ORTUS.',
      });
  }

  function gerarTermoConsentimentoHof() {
      const sessao = sessaoParaImprimir({ comFotos: false });
      if (!sessao) return;
      const tiposUsados = Array.from(new Set(sessao.pontos.map(m => m.tipo))).map(t => hofTipoInfo(t));
      const listaProcedimentos = tiposUsados.map(t => `<li><strong style="color:${t.color}">${escapePrintHtml(t.label)}</strong></li>`).join('');
      const produtosUsados = Array.from(new Set(sessao.pontos.filter(m => m.produto).map(m => m.produto)));
      const listaProdutos = produtosUsados.length
          ? produtosUsados.map(p => `<li>${escapePrintHtml(p)}</li>`).join('')
          : '<li><em>A definir no momento do procedimento</em></li>';

      imprimir({
          title: 'Termo de Consentimento Livre e Esclarecido',
          accentColor: '#9333ea',
          clinicSubtitle: 'Harmonização Orofacial (HOF)',
          toolbarLabel: `Consentimento HOF — ${form.nome}`,
          meta: [
              { label: 'Paciente', value: form.nome || '—' },
              { label: 'CPF', value: form.cpf || '—' },
              { label: 'Sessão', value: formatarDia(hofSessaoAtiva) },
          ],
          bodyHtml: `
            <div class="ortus-prose">
              <p>Eu, <strong>${escapePrintHtml(form.nome || '___________________')}</strong>, portador(a) do CPF <strong>${escapePrintHtml(form.cpf || '_______________')}</strong>, declaro que fui devidamente informado(a) sobre os procedimentos de <strong>Harmonização Orofacial</strong> descritos abaixo e que, após ter sido esclarecido(a) sobre os benefícios, riscos e alternativas, <strong>CONSINTO</strong> de livre e espontânea vontade com a realização dos mesmos.</p>
              <p><strong>1. Procedimentos Autorizados</strong></p>
              <ul>${listaProcedimentos}</ul>
              <p><strong>2. Produtos / Materiais</strong></p>
              <ul>${listaProdutos}</ul>
              <p><strong>3. Riscos e Efeitos Colaterais</strong></p>
              <p>Fui informado(a) de que os procedimentos estéticos injetáveis podem causar efeitos colaterais, tais como: dor local, edema, equimose (hematomas), eritema, assimetria temporária, nódulos palpáveis, reações alérgicas, infecção, necrose tecidual, migração do produto, e em casos raros, comprometimento vascular. Compreendo que os resultados podem variar de pessoa para pessoa e que o resultado final pode não corresponder exatamente às minhas expectativas.</p>
              <p><strong>4. Cuidados Pós-procedimento</strong></p>
              <p>Comprometo-me a seguir as orientações pós-procedimento fornecidas pelo profissional, incluindo mas não limitado a: evitar exercícios físicos intensos nas primeiras 24-48h, não massagear a região tratada (salvo orientação contrária), evitar exposição solar intensa, e comparecer aos retornos agendados.</p>
              <p><strong>5. Direito à Revogação</strong></p>
              <p>Estou ciente de que posso revogar este consentimento a qualquer momento antes da realização do procedimento, sem qualquer prejuízo ao meu atendimento.</p>
              <p><strong>6. Autorização de Imagens</strong></p>
              <p>( &nbsp; ) Autorizo &nbsp;&nbsp; ( &nbsp; ) Não autorizo &nbsp;&nbsp; o uso de fotografias clínicas para fins de documentação, acompanhamento e publicações científicas, resguardada minha identidade.</p>
            </div>
            ${printSignatureBlock(['Assinatura do(a) Paciente', 'Assinatura do(a) Profissional — CRO: ___________'])}
          `,
          footerNote: 'Via do Profissional · Documento gerado pelo Sistema ORTUS.',
      });
  }

  const tratamentosQueValem = tratamentos.filter((t) => t.status !== 'cancelado');
  // O tratamento guarda o preço do item; o desconto é do orçamento. Sem ele, o papel do paciente mostraria mais do que o combinado.
  const [orcamentosDosTratamentos, setOrcamentosDosTratamentos] = useState<{ id: string; valor_total: number | null; desconto: number | null }[]>([]);
  useEffect(() => {
      const ids = [...new Set(tratamentos.map((t) => t.orcamento_id).filter(Boolean))];
      if (!ids.length) return;
      let vivo = true;
      // Se não der para ler, o total sai dizendo que está sem os descontos.
      tabelas.from('orcamentos').select('id, valor_total, desconto').in('id', ids).then(({ data, error }: { data: unknown; error: unknown }) => {
          if (vivo) setOrcamentosDosTratamentos(error ? [] : (data as typeof orcamentosDosTratamentos | null) || []);
      });
      return () => { vivo = false; };
  }, [tratamentos]);
  const totalTratamentos = totalDosTratamentos(tratamentosQueValem, orcamentosDosTratamentos);

  function formatarMoeda(v: number) {
      return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function imprimirOrcamento() {
      const rotuloDoTotal = totalTratamentos.semDescontos ? 'Valor Total, sem descontos' : 'Valor Total';
      let secaoDiagnostico = '';
      if (visaoOdonto === 'livre' && textoOdontogramaLivre.trim()) {
          secaoDiagnostico = `
            <div class="ortus-section-title">Planejamento (Texto Livre)</div>
            <div class="ortus-prose">${escapePrintHtml(textoOdontogramaLivre)}</div>`;
      } else {
          const dentesAlterados = Object.entries(odontograma).filter(([, st]) => st.cond !== 'normal' || facesMarcadas(st).length > 0);
          if (dentesAlterados.length > 0) {
              const rows = dentesAlterados.map(([num, st]) => {
                  const detalhes: string[] = [];
                  if (st.cond !== 'normal') {
                      const condLabel = labelCondicao(st.cond, jaFeito(st));
                      const condColor = TOOLS.find(t => t.key === st.cond)?.color || '#64748b';
                      detalhes.push(`<span class="ortus-legend-item"><span class="ortus-dot" style="background:${condColor}"></span>${escapePrintHtml(condLabel)}</span>`);
                  }
                  facesMarcadas(st).forEach(([f, v]) => {
                      const fLabel = FACE_LABELS[f] || f;
                      const fColor = FACE_COLORS[v] || '#64748b';
                      const vLabel = TOOLS.find(t => t.key === v)?.label || v;
                      detalhes.push(`<span class="ortus-legend-item"><span class="ortus-dot" style="background:${fColor}"></span>${escapePrintHtml(vLabel)} — ${escapePrintHtml(fLabel)}</span>`);
                  });
                  return [`<strong>${escapePrintHtml(num)}</strong>`, detalhes.join(' ')];
              });
              secaoDiagnostico = `<div class="ortus-section-title">Diagnóstico — Estado dos Dentes</div>${printTable(['Dente', 'Condição / Faces'], rows)}`;
          } else {
              secaoDiagnostico = `<div class="ortus-section-title">Diagnóstico — Estado dos Dentes</div><p><em>Nenhuma marcação registrada no odontograma.</em></p>`;
          }
      }

      let secaoTratamentos = '';
      if (tratamentosQueValem.length > 0) {
          const rows = tratamentosQueValem.map((t: any) => {
              const val = parseFloat(t.valor) || 0;
              const statusCls = t.status === 'concluido' ? 'concluido' : t.status === 'andamento' ? 'andamento' : 'planejado';
              return [
                  escapePrintHtml(t.dente || '—'),
                  escapePrintHtml(t.procedimento),
                  `<span class="ortus-status ${statusCls}">${escapePrintHtml(ROTULO_STATUS_TRATAMENTO[t.status] || t.status)}</span>`,
                  `<strong>${escapePrintHtml(formatarMoeda(val))}</strong>`,
              ];
          });
          secaoTratamentos = `
            <div class="ortus-section-title">Tratamentos Propostos</div>
            ${printTable(['Dente', 'Procedimento', 'Status', 'Valor'], rows, { numCols: [3] })}
            <table class="ortus-table"><tbody>${totalTratamentos.desconto > 0 ? `
              <tr><td colspan="3" class="num">Subtotal</td><td class="num">${escapePrintHtml(formatarMoeda(totalTratamentos.soma))}</td></tr>
              <tr><td colspan="3" class="num">Desconto do orçamento</td><td class="num">− ${escapePrintHtml(formatarMoeda(totalTratamentos.desconto))}</td></tr>` : ''}
              <tr class="ortus-total-row">
              <td colspan="3" class="num">${rotuloDoTotal}</td>
              <td class="num">${escapePrintHtml(formatarMoeda(totalTratamentos.total))}</td>
            </tr></tbody></table>`;
      } else {
          secaoTratamentos = `<div class="ortus-section-title">Tratamentos Propostos</div><p><em>Nenhum tratamento registrado.</em></p>`;
      }

      imprimir({
          title: 'Ficha Clínica e Orçamento',
          accentColor: '#2563eb',
          toolbarLabel: `Orçamento — ${form.nome}`,
          meta: [
              { label: 'Paciente', value: form.nome || '—' },
              { label: 'CPF', value: form.cpf || '—' },
              { label: 'Telefone', value: form.telefone || '—' },
              { label: 'Email', value: form.email || '—' },
          ],
          kpis: tratamentosQueValem.length > 0 ? [{ label: rotuloDoTotal, value: formatarMoeda(totalTratamentos.total), variant: 'entrada' }] : undefined,
          bodyHtml: secaoDiagnostico + secaoTratamentos,
          footerNote: 'Este documento não possui valor fiscal. Gerado pelo Sistema ORTUS.',
      });
  }

  // ===== DOCUMENTOS helpers =====
  async function uploadDocumento(e: any) {
      const file: File = e.target.files?.[0];
      if (!file) return;
      const rejeicao = validarArquivoDocumento(file);
      if (rejeicao) { showAlert(rejeicao, { type: 'warning' }); e.target.value = ''; return; }
      if (semArquivos()) {
          await showAlert('Sem internet: o documento não pode ser enviado agora.', { type: 'warning' });
          e.target.value = '';
          return;
      }
      setUploadingDoc(true);
      try {
          const isImg = documentoEhImagem({ tipo: file.type, nome: file.name });
          const isPdf = documentoEhPdf({ tipo: file.type, nome: file.name });
          const ext = file.name.split('.').pop() || 'bin';
          const timestamp = Date.now();
          let blob: Blob = file;
          let contentType = tipoPorExtensao(file.name) || file.type;
          let finalExt = ext;

          if (isImg) {
              const imagem = await imagemParaGuardar(file);
              blob = imagem.arquivo;
              contentType = imagem.tipo;
              finalExt = imagem.extensao;
          }

          const caminhoArquivo = `pacientes/${id}/documentos/${timestamp}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_').substring(0, 60)}.${finalExt}`;
          try {
              await enviarArquivoClinica(caminhoArquivo, blob, { contentType });
          } catch (uploadErr) {
              await showAlert(fraseDoArquivo(uploadErr, 'O arquivo não foi enviado. Confira a internet e tente de novo.'), { type: 'error' });
              setUploadingDoc(false); e.target.value = ''; return;
          }

          // A lista abre com uma cópia pequena: baixar a original de cada foto seriam dezenas de megas no celular. Se ela não subir, a lista usa a original.
          const pequena = isImg ? await miniatura(blob) : null;
          const temMiniatura = pequena !== null && pequena.size * 2 < blob.size
              && await enviarArquivoClinica(caminhoDaMiniatura(caminhoArquivo), pequena, { contentType: 'image/jpeg' }).then(() => true, () => false);

          const salvo = await criarDocumento(id, {
              nome: file.name,
              tipo: file.type,
              storage_path: caminhoArquivo,
              meta: { isImg, isPdf, tamanho: blob.size, ...(temMiniatura ? { temMiniatura } : {}) },
          });
          // Prévia com o tipo da lista segura, não com o que o navegador declarou para o arquivo escolhido.
          const previewVista = vistaDoDocumento(contentType);
          const previewUrl = previewVista !== 'baixar' ? URL.createObjectURL(pequena ?? new Blob([blob], { type: contentType })) : undefined;
          if (previewUrl) previewsDocumento.current.push(previewUrl);
          setDocumentos((atuais) => [{ ...salvo, isImg, isPdf, previewUrl, previewVista }, ...atuais]);
      } catch (err) {
          await showAlert(fraseDoArquivo(err, 'O documento não foi salvo na ficha. Confira a internet e envie de novo.'), { type: 'error' });
      }
      setUploadingDoc(false);
      e.target.value = '';
  }

  async function excluirDocumento(did: string) {
      if (!(await showConfirm('O arquivo é apagado. Não dá para desfazer.', { title: 'Excluir este documento?', type: 'error', confirmLabel: 'Excluir' }))) return;
      const doc = documentos.find((d) => d.id === did);
      let caminho: string | null | undefined;
      try {
          caminho = (await excluirDocumentoDb(did)).storage_path || doc?.storagePath;
      } catch (e) {
          if (e instanceof MudouEmOutraTela) relerListas();
          await showAlert(fraseDeErro(e, 'O documento não foi excluído. Tente de novo.'), { type: 'error' });
          return;
      }
      if (doc?.previewUrl) URL.revokeObjectURL(doc.previewUrl);
      setDocumentos((atuais) => atuais.filter((d) => d.id !== did));
      if (!caminho) return;
      try {
          await apagarArquivosClinica([caminho, ...(doc?.temMiniatura ? [caminhoDaMiniatura(caminho)] : [])]);
      } catch {
          // No aplicativo sem internet o arquivo fica para depois; o registro já saiu.
          if (!semConexao()) await showAlert('O documento saiu da ficha, mas o arquivo dele não pôde ser apagado agora.', { type: 'warning' });
      }
  }

  /** Segunda via: tudo sai da cópia guardada, inclusive a clínica como era e a data da primeira. */
  function reimprimir(d: DocumentoNaTela) {
      if (d.emitido) abrirImpressao(impressaoDoEmitido(d.emitido, { segundaVia: true, cancelamento: d }));
  }

  function abrirEmitir(partida: { tipo: DocumentoEmitido['tipo']; texto: string } | null = null) {
      // Sem o cabeçalho da clínica o documento sairia incompleto.
      if (!clinicaId) {
          void showAlert('Este paciente está sem clínica. Escolha a clínica na aba Dados antes de emitir.', { type: 'warning' });
          return;
      }
      if (!daClinica) {
          setTentativaClinica((n) => n + 1);
          void showAlert('Os dados da clínica ainda não carregaram. Tente de novo em instantes.', { type: 'warning' });
          return;
      }
      setEmitir({ partida });
      void conferirAlergias();
  }

  /**
   * Arquivo do documento com tipo decidido aqui. A linha do banco é gravada por
   * qualquer membro: o tipo nunca vem dela nem da resposta, e nada é buscado por
   * URL livre (um data:text/html virando Blob rodaria script na origem do Ortus).
   */
  async function blobDoDocumento(d: any): Promise<Blob> {
      const origem = origemDoDocumento(d);
      if (origem && 'caminho' in origem) {
          const recebido = await baixarArquivoClinica(origem.caminho);
          return new Blob([recebido], { type: tipoSeguroParaServir(origem.caminho, recebido.type) || 'application/octet-stream' });
      }
      if (origem) return new Blob([origem.imagem.bytes], { type: origem.imagem.tipo });
      throw new Error('Arquivo indisponível.');
  }

  async function abrirDocumento(d: any) {
      try {
          const blob = await blobDoDocumento(d);
          const vista = vistaDoDocumento(blob.type);
          const url = URL.createObjectURL(blob);
          setDocAberto((atual) => {
              if (atual?.url) URL.revokeObjectURL(atual.url);
              return { nome: d.nome || 'Arquivo', url, isImg: vista === 'imagem', isPdf: vista === 'pdf' };
          });
      } catch (e) {
          await showAlert(semConexao() ? SEM_ARQUIVO : fraseDoArquivo(e, 'Não foi possível abrir o arquivo. Tente de novo.'), { type: 'error' });
      }
  }

  function fecharDocumento() {
      setDocAberto((atual) => {
          if (atual?.url) URL.revokeObjectURL(atual.url);
          return null;
      });
  }

  async function baixarDocumento(d: any) {
      try {
          const blob = await blobDoDocumento(d);
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = d.nome || 'arquivo';
          a.click();
          URL.revokeObjectURL(url);
      } catch (e) {
          await showAlert(semConexao() ? SEM_ARQUIVO : fraseDoArquivo(e, 'Não foi possível baixar o arquivo. Tente de novo.'), { type: 'error' });
      }
  }

  function alternarOrdemDocs(campo: 'nome' | 'data' | 'tamanho') {
      setOrdemDocs((atual) => atual.campo === campo ? { campo, dir: atual.dir === 'asc' ? 'desc' : 'asc' } : { campo, dir: 'asc' });
  }

  /** Embaixo do nome, no aplicativo: o anexo ainda não chegou ao site. */
  function envioDoArquivo(d: DocumentoNaTela) {
      const envio = d.storagePath ? aEnviar.get(d.storagePath) : undefined;
      if (!envio) return null;
      return (
          <span className="block text-[11px] font-normal text-neutral-500">
              {envio.parado ? envio.frase || 'O arquivo não foi enviado.' : semConexao() ? 'Guardado neste computador. Vai para o site quando a internet voltar.' : 'Enviando…'}
              {envio.parado && <button type="button" onClick={() => { void tentarArquivoUI(d.storagePath || undefined).catch(() => undefined).then(conferirEnvio); }} className="alvo-toque ml-1 font-medium text-neutral-900 underline underline-offset-2">Tentar de novo</button>}
          </span>
      );
  }

  const dataHora = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

  function menuDoEmitido(d: DocumentoNaTela) {
      const { emitido } = d;
      if (!emitido) return null;
      return (
          <MenuPontos
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 sm:h-8 sm:w-8"
              itens={[
                  { id: 'reimprimir', label: 'Reimprimir', onClick: () => reimprimir(d) },
                  { id: 'repetir', label: 'Emitir de novo', onClick: () => abrirEmitir({ tipo: emitido.tipo, texto: emitido.texto }) },
                  ...(d.cancelado_em ? [] : [{ id: 'cancelar', label: 'Cancelar documento', perigo: true, onClick: () => setCancelandoDoc(d) }]),
              ]}
          />
      );
  }

  function documentosOrdenados() {
      return [...documentos].sort((a, b) => {
          const valor = (d: DocumentoNaTela) => ordemDocs.campo === 'nome' ? (d.nome || '') : ordemDocs.campo === 'tamanho' ? Number(d.tamanho || 0) : (d.criado_em || '');
          const cmp = ordemDocs.campo === 'tamanho' ? Number(valor(a)) - Number(valor(b)) : String(valor(a)).localeCompare(String(valor(b)), 'pt-BR', { sensitivity: 'base' });
          return ordemDocs.dir === 'asc' ? cmp : -cmp;
      });
  }

  function contextoDocumento() {
      const clinica = daClinica?.linha || {};
      const texto = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
      return buildDocumentoContexto({
          paciente_nome: form.nome,
          paciente_cpf: form.cpf,
          paciente_telefone: form.telefone,
          paciente_email: form.email,
          paciente_endereco: [form.rua, form.numero, form.bairro, form.cidade, form.uf].filter(Boolean).join(', '),
          responsavel_nome: form.responsavel_nome,
          plano_nome: planos?.find((p) => String(p.id) === String(form.plano_id))?.nome,
          clinica_nome: cabecalho.nome,
          clinica_cnpj: texto(daClinica?.preferencias?.cnpj) || texto(clinica.cnpj),
          clinica_telefone: texto(clinica.telefone),
          clinica_endereco: enderecoDaClinica(clinica) || undefined,
      });
  }

  const alertas = useMemo(
      () => alertasDoPaciente({ ...(fichaInicial?.ficha || {}), condicoes: fichaClinica.condicoes, medicamentos: fichaClinica.medicamentos }, anamneses),
      [fichaInicial, fichaClinica.condicoes, fichaClinica.medicamentos, anamneses],
  );
  const mencoes = useMemo(
      () => mencoesDeAlergia([fichaClinica.observacoes, textoOdontogramaLivre, ...evolucoes.filter((e) => !e.cancelado_em).map((e) => e.texto), ...alergiasNegadas(anamneses)]),
      [fichaClinica.observacoes, textoOdontogramaLivre, evolucoes, anamneses],
  );

  // Sem nada da lista (link direto) não há nem nome para mostrar: vale o esqueleto inteiro.
  if (loading && carga.estado !== 'erro' && !daLista) return <EsqueletoFicha />;

  const semAcesso = !loading && acessoPronto && !pode('ficha_paciente', clinicaId);

  return (
    // Celular: a ficha cresce com o conteúdo (grow + shrink-0) e quem rola é a casca de /pacientes.
    // Computador: cabe na tela (flex-1 + min-h-0) e rola por dentro.
    <div ref={raizRef} className="flex w-full shrink-0 grow flex-col overflow-x-clip bg-white font-poppins lg:h-full lg:min-h-0 lg:flex-1 lg:overflow-hidden">
        {/* Celular (abaixo de md): nome inteiro na primeira linha, alertas e ações embaixo. A partir de md volta a ser uma linha só. */}
        <div ref={cabecalhoRef} className="flex shrink-0 flex-col gap-2 border-b border-black/10 px-3 py-2.5 sm:px-4 md:flex-row md:items-center md:justify-between md:gap-3">
            <div className="flex min-w-0 items-center gap-2.5 md:flex-1">
                <Link href="/pacientes" aria-label="Voltar para pacientes" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-black/10 bg-[#f8f8f6] text-neutral-600 transition-colors hover:bg-white sm:h-8 sm:w-8"><ArrowLeft size={16}/></Link>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-neutral-900 text-[11px] font-semibold text-white">
                    {fotoPaciente ? <img src={fotoPaciente} alt="" className="h-full w-full object-cover" /> : (form.nome || 'P').trim().split(/\s+/).slice(0, 2).map((parte: string) => parte[0] || '').join('').toUpperCase()}
                </div>
                <div className="min-w-0">
                    <h1 className="break-words text-lg font-semibold leading-snug text-neutral-900 md:truncate md:leading-7">{form.nome}</h1>
                    <p aria-live="polite" className="text-[11px] font-medium text-neutral-400">
                        {situacao.erro
                            ? <button type="button" onClick={() => void salvarAgora()} className="alvo-toque font-semibold text-rose-600 underline underline-offset-2">{situacao.estado === 'salvando' ? 'Tentando salvar…' : 'Não salvou. Tentar de novo'}</button>
                            : situacao.estado !== 'salvo' ? 'Salvando…'
                                : situacao.em ? `Salvo às ${situacao.em.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : 'Prontuário digital'}
                    </p>
                </div>
            </div>
            {/* Alergia vem primeiro, inteira e em qualquer tamanho de tela; só a lista de condições é cortada. */}
            {conferencia === 'conferindo' && <p role="status" className="text-xs text-neutral-500">Conferindo alergias…</p>}
            {(alertas.alergias.length > 0 || alertas.condicoes.length > 0 || conferencia === 'falhou') && (
                <div className="relative flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 md:max-w-md">
                    <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />
                    <div className="min-w-0 break-words">
                        {alertas.alergias.length > 0 && <p><span className="font-semibold">Alergias:</span> {alertas.alergias.join(' · ')}</p>}
                        {conferencia === 'falhou' && <p role="status">Não deu para conferir as alergias agora. <button type="button" onClick={conferirAlergias} className="alvo-toque font-semibold underline underline-offset-2">Conferir de novo</button></p>}
                        {alertas.condicoes.length > 0 && <p title={alertas.condicoes.join(' · ')} className="md:line-clamp-2"><span className="sr-only">Condições da ficha médica: </span>{alertas.condicoes.join(' · ')}</p>}
                    </div>
                </div>
            )}
            <div className="flex shrink-0 items-center justify-end gap-1.5">
                {form.telefone && <span className="mr-auto min-w-0 break-words text-sm font-medium tabular-nums text-neutral-700 md:hidden">{form.telefone}</span>}
                {form.nome && !semAcesso && <button onClick={() => void exportarDados()} disabled={loading || exportando} className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border border-black/10 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-40 max-sm:w-10 sm:h-8 sm:px-3" title="Exportar prontuário (LGPD)" aria-label="Exportar prontuário (LGPD)"><Download size={14}/> <span className="max-sm:hidden">LGPD</span></button>}
                <PatientContactButtons
                    variant="buttons"
                    className="shrink-0"
                    telefone={form.telefone}
                    email={form.email}
                    nome={form.nome}
                    pacienteId={id}
                    clinicaId={form.clinica_id}
                    evento="generico"
                    contexto={contextoDocumento()}
                />
            </div>
        </div>

        <Aviso mensagem={situacao.erro ? fraseDeErro(situacao.erro, 'A ficha não salvou. Confira a internet: ela continua tentando.') : null} />

        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            {/* Celular: faixa que rola de lado e fica presa no topo enquanto a página rola. Computador: coluna fixa à esquerda. */}
            <nav ref={abasRef} aria-label="Seções do prontuário" className="sticky top-0 z-10 flex shrink-0 gap-1 overflow-x-auto border-b border-black/10 bg-white px-2 py-2 [scrollbar-width:none] lg:static lg:z-auto lg:w-56 lg:flex-col lg:overflow-visible lg:border-b-0 lg:border-r [&::-webkit-scrollbar]:hidden">
                {PATIENT_NAV_SECTIONS.map((section) => {
                    // No celular o alto da ficha rola para fora, e esta faixa não: a alergia continua à vista em qualquer aba.
                    const temAlergia = section.key === 'anamnese' && alertas.alergias.length > 0;
                    const Icon = temAlergia ? AlertTriangle : section.icon;
                    const active = abaAtiva === section.key;
                    const badge =
                        section.key === 'documentos' && documentos.length > 0 ? documentos.length
                        : section.key === 'tratamentos' && evolucoes.some((e) => !e.cancelado_em) ? evolucoes.filter((e) => !e.cancelado_em).length
                        : section.key === 'debitos' && contasEmAberto > 0 ? contasEmAberto
                        : section.key === 'hof' && marcacoesHof.length > 0 ? marcacoesHof.length
                        : null;
                    return (
                        <button
                            key={section.key}
                            type="button"
                            aria-current={active ? 'true' : undefined}
                            onClick={() => setAbaAtiva(section.key)}
                            className={`flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-left text-sm leading-snug lg:h-auto lg:w-full lg:gap-2.5 lg:py-2.5 ${active ? 'bg-neutral-900 font-medium text-white' : 'font-medium text-neutral-600 hover:bg-[#f3f4f1]'}`}
                        >
                            <Icon size={16} {...(temAlergia ? { role: 'img', 'aria-label': 'Paciente com alergia' } : {})} className={`shrink-0 ${temAlergia ? (active ? 'text-amber-300' : 'text-amber-600') : ''}`} />
                            <span className="whitespace-nowrap lg:min-w-0 lg:flex-1 lg:whitespace-normal">{section.label}</span>
                            {badge != null && (
                                <span className={`text-[11px] font-medium tabular-nums ${active ? 'text-white/70' : 'text-neutral-400'}`}>{badge}</span>
                            )}
                        </button>
                    );
                })}
            </nav>

            {/* A rolagem por dentro (min-h-0 + overflow) só vale no computador; no celular o conteúdo tem a altura que precisar.
                `isolate` mantém marcadores e dicas com z-index abaixo da faixa de abas presa no topo. */}
            <div className={abaAtiva === 'dados' || abaAtiva === 'anamnese' || abaAtiva === 'odontograma' ? 'isolate flex min-w-0 flex-1 flex-col lg:min-h-0 lg:overflow-hidden' : 'isolate min-w-0 flex-1 px-3 pb-4 pt-3 sm:px-5 sm:pt-4 lg:min-h-0 lg:overflow-y-auto'}>
                {carga.estado === 'erro' ? (
                    <div className="flex flex-col items-start gap-3 px-3 py-6 sm:px-5">
                        <p role="alert" className="text-sm text-neutral-700">{carga.frase}</p>
                        <button type="button" onClick={tentarDeNovo} className="inline-flex h-10 items-center rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 sm:h-9">Tentar de novo</button>
                    </div>
                ) : loading ? (
                    <div aria-busy="true" className="space-y-3 px-3 pt-3 sm:px-5 sm:pt-4">
                        <div className="h-6 w-48 animate-pulse rounded-md bg-neutral-100" />
                        <div className="h-32 animate-pulse rounded-xl bg-neutral-100" />
                        <div className="h-32 animate-pulse rounded-xl bg-neutral-100" />
                    </div>
                ) : semAcesso ? (
                    <p className="px-3 py-6 text-sm text-neutral-700 sm:px-5">Você não tem acesso à ficha clínica nesta unidade. Peça a um administrador da clínica.</p>
                ) : (<>
                {abaAtiva === 'dados' && (
                    <div className="flex flex-col px-3 pb-4 pt-3 sm:px-5 sm:pt-4 lg:h-full lg:min-h-0 lg:overflow-y-auto">
                        <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
                            <h3 className="text-base font-semibold text-neutral-900">Informações do paciente</h3>
                            <div className="flex gap-1.5">
                                {modoEdicao ? (
                                    // Abaixo de lg, Cancelar e Salvar ficam na barra presa ao pé da aba (fim deste bloco).
                                    <>
                                        <button onClick={cancelarEdicao} className="h-8 rounded-md px-2.5 text-xs font-medium text-neutral-500 hover:bg-neutral-50 max-lg:hidden">Cancelar</button>
                                        <button onClick={salvarTudo} disabled={salvandoCadastro || erroNascimento !== null} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-neutral-900 px-2.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-60 max-lg:hidden"><Save size={14}/> {salvandoCadastro ? 'Salvando...' : 'Salvar'}</button>
                                    </>
                                ) : (
                                    <button onClick={() => setModoEdicao(true)} className="inline-flex h-10 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50 sm:h-8 sm:px-2.5"><Edit size={14}/> Editar</button>
                                )}
                            </div>
                        </div>

                        <div className="space-y-5">
                            <section>
                                <h4 className="mb-2 text-sm font-semibold text-neutral-900">Identificação</h4>
                                {/* Celular: foto centrada e campos em uma coluna de largura total (com items-start a grade encolhia até o conteúdo). */}
                                <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                                <label className="group relative h-28 w-28 shrink-0 cursor-pointer sm:h-36 sm:w-36">
                                    <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => { const arquivo = e.target.files?.[0]; e.target.value = ''; trocarFotoPaciente(arquivo); }} />
                                    <span className="flex h-28 w-28 items-center justify-center overflow-hidden rounded-md border border-neutral-200 bg-neutral-50 text-2xl font-semibold text-neutral-700 sm:h-36 sm:w-36">
                                        {fotoPaciente ? <img src={fotoPaciente} alt="" className="h-full w-full object-cover" /> : (form.nome || 'P').trim().split(/\s+/).slice(0, 2).map((parte: string) => parte[0] || '').join('').toUpperCase()}
                                    </span>
                                    <span className="absolute -bottom-2 -right-2 flex h-10 w-10 items-center justify-center rounded-full bg-neutral-900 text-white ring-2 ring-white sm:bottom-1.5 sm:right-1.5 sm:h-7 sm:w-7 sm:rounded-md sm:ring-0">
                                        {enviandoFotoPerfil ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                                    </span>
                                </label>
                                <div className="grid w-full min-w-0 flex-1 grid-cols-1 gap-x-3 gap-y-2.5 sm:w-auto sm:grid-cols-2 lg:grid-cols-4">
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Nome completo</span>
                                        <input disabled={!modoEdicao} className={campoClass(modoEdicao)} value={form.nome || ''} onChange={e => setForm({...form, nome: e.target.value})} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Sexo <span className="text-red-500">*</span></span>
                                        <CustomSelect disabled={!modoEdicao} value={form.sexo || ''} onChange={v => setForm({...form, sexo: v})} options={[{value:'',label:'Selecione...'},{value:'masculino',label:'Masculino'},{value:'feminino',label:'Feminino'},{value:'outro',label:'Outro'},{value:'nao_informar',label:'Prefiro não informar'}]} size="sm"/>
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Nascimento</span>
                                        {/* A chave refaz o campo ao entrar e sair da edição: Cancelar tira também o texto errado que ficou nele. */}
                                        <CampoData key={modoEdicao ? 'editar' : 'ler'} passado disabled={!modoEdicao} value={form.data_nascimento || ''} onChange={v => setForm((f) => ({...f, data_nascimento: v}))} onErro={setErroNascimento} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>CPF</span>
                                        <input disabled={!modoEdicao} inputMode="numeric" className={campoClass(modoEdicao)} value={form.cpf || ''} onChange={e => { const cpf = mascaraCpf(e.target.value); setForm({...form, cpf}); if (cpfValido(cpf)) buscarPacientePorCpf(cpf); else setCpfEncontrado(null); }} placeholder="000.000.000.00" />
                                        {cpfEncontrado && <span className="mt-1 block text-[11px] font-medium text-amber-700">CPF já cadastrado: {cpfEncontrado.nome}</span>}
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>WhatsApp</span>
                                        <input disabled={!modoEdicao} inputMode="numeric" className={campoClass(modoEdicao)} value={form.telefone || ''} onChange={e => setForm({...form, telefone: mascaraTelefone(e.target.value)})} placeholder="(00)9 0000-0000" />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>E-mail</span>
                                        <input disabled={!modoEdicao} className={campoClass(modoEdicao)} value={form.email || ''} onChange={e => setForm({...form, email: e.target.value})} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Clínica</span>
                                        {/* Convênio é de cada unidade: trocar de unidade volta para particular. */}
                                        <CustomSelect disabled={!modoEdicao || opcoesClinica.length < 2} value={form.clinica_id ? String(form.clinica_id) : ''} onChange={v => setForm({...form, clinica_id: v, plano_id: String(v) === String(cadastro?.clinica_id ?? '') ? cadastro?.plano_id ?? null : null})} options={opcoesClinica} size="sm"/>
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Plano / convênio</span>
                                        <CustomSelect disabled={!modoEdicao} value={form.plano_id ? String(form.plano_id) : ''} onChange={v => setForm({...form, plano_id: v || null})} options={opcoesPlano} size="sm"/>
                                    </label>
                                </div>
                                </div>
                            </section>

                            <section className="border-t border-black/5 pt-4">
                                <h4 className="mb-3 text-sm font-semibold text-neutral-900">Endereço</h4>
                                <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-4">
                                    <label className="min-w-0">
                                        <span className="mb-1.5 flex items-center justify-between gap-2 text-xs font-medium text-neutral-500">
                                            <span>CEP <span className="text-red-500">*</span></span>
                                            {modoEdicao && (
                                                <button
                                                    type="button"
                                                    onClick={async () => {
                                                        if (semConexao()) {
                                                            await showAlert('Buscar o CEP precisa de internet. Preencha o endereço à mão.', { type: 'warning' });
                                                            return;
                                                        }
                                                        const cep = String(form.cep || '').replace(/\D/g, '');
                                                        if (cep.length !== 8) {
                                                            await showAlert('Digite o CEP completo antes de buscar.', { type: 'warning' });
                                                            return;
                                                        }
                                                        try {
                                                            const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
                                                            const data = await res.json();
                                                            if (data.erro) {
                                                                await showAlert('CEP não encontrado. Confira o número ou preencha o endereço à mão.', { type: 'warning' });
                                                                return;
                                                            }
                                                            // Sobre o formulário de agora: a pessoa pode ter digitado enquanto a busca ia.
                                                            setForm((f) => ({
                                                                ...f,
                                                                rua: data.logradouro || f.rua,
                                                                bairro: data.bairro || f.bairro,
                                                                cidade: data.localidade || f.cidade,
                                                                uf: data.uf || f.uf
                                                            }));
                                                        } catch {
                                                            await showAlert('Não foi possível consultar o CEP agora. Preencha o endereço manualmente.', { type: 'warning' });
                                                        }
                                                    }}
                                                    className="alvo-toque font-medium text-neutral-900 hover:underline"
                                                >
                                                    Buscar
                                                </button>
                                            )}
                                        </span>
                                        <input disabled={!modoEdicao} inputMode="numeric" className={campoClass(modoEdicao)} value={form.cep || ''} onChange={e => setForm({...form, cep: mascaraCep(e.target.value)})} placeholder="00000-000" />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Rua / avenida</span>
                                        <input disabled={!modoEdicao} maxLength={255} className={campoClass(modoEdicao)} value={form.rua || ''} onChange={e => setForm({...form, rua: e.target.value})} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Número</span>
                                        <input disabled={!modoEdicao} className={campoClass(modoEdicao)} value={form.numero || ''} onChange={e => setForm({...form, numero: mascaraNumero(e.target.value)})} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Complemento</span>
                                        <input disabled={!modoEdicao} maxLength={100} className={campoClass(modoEdicao)} value={form.complemento || ''} onChange={e => setForm({...form, complemento: e.target.value})} placeholder="Apto, bloco, sala" />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Bairro</span>
                                        <input disabled={!modoEdicao} maxLength={100} className={campoClass(modoEdicao)} value={form.bairro || ''} onChange={e => setForm({...form, bairro: e.target.value})} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Cidade</span>
                                        <input disabled={!modoEdicao} maxLength={100} className={campoClass(modoEdicao)} value={form.cidade || ''} onChange={e => setForm({...form, cidade: e.target.value})} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>UF</span>
                                        <CustomSelect disabled={!modoEdicao} value={form.uf || ''} onChange={v => setForm({...form, uf: v})} options={[{value:'',label:'Selecione...'}, ...['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'].map(uf => ({value:uf,label:uf}))]} size="sm"/>
                                    </label>
                                </div>
                            </section>

                            <section className="border-t border-neutral-200 pt-4">
                                <button type="button" onClick={() => setResponsavelAberto((aberto) => !aberto)} aria-expanded={responsavelAberto} className="alvo-toque mb-2 flex items-center gap-1.5 text-left text-sm font-semibold text-neutral-900">
                                    <ChevronDown size={16} className={`transition-transform ${responsavelAberto ? '' : '-rotate-90'}`} />
                                    Responsável
                                    {menorDeIdade && <span className="text-xs font-medium text-red-500">obrigatório para menor de 18 anos</span>}
                                </button>
                                {responsavelAberto && <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-4">
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Nome</span>
                                        <input disabled={!modoEdicao} maxLength={150} className={campoClass(modoEdicao)} value={form.responsavel_nome || ''} onChange={e => setForm({...form, responsavel_nome: e.target.value})} />
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Parentesco</span>
                                        <CustomSelect disabled={!modoEdicao} value={form.responsavel_parentesco || ''} onChange={v => setForm({...form, responsavel_parentesco: v})} options={[{value:'',label:'Selecione...'},{value:'pai',label:'Pai'},{value:'mae',label:'Mãe'},{value:'tutor',label:'Tutor'},{value:'avo',label:'Avô/Avó'},{value:'outro',label:'Outro'}]} size="sm"/>
                                    </label>
                                    <label className="min-w-0">
                                        <span className={campoLabel}>Telefone</span>
                                        <input disabled={!modoEdicao} inputMode="numeric" className={campoClass(modoEdicao)} value={form.responsavel_telefone || ''} onChange={e => setForm({...form, responsavel_telefone: mascaraTelefone(e.target.value)})} placeholder="(00)9 0000-0000" />
                                    </label>
                                </div>}
                            </section>
                        </div>
                        {form.endereco && !form.rua && (
                            <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">Endereço antigo: {form.endereco}</p>
                        )}
                        {/* Celular e tablet: o formulário é longo e a página rola inteira, então salvar fica preso ao pé da tela, logo acima da barra de navegação. */}
                        {modoEdicao && (
                            <div className="sticky bottom-0 z-10 -mx-3 -mb-4 mt-4 flex gap-2 border-t border-neutral-200 bg-white px-3 py-2.5 sm:-mx-5 sm:justify-end sm:px-5 lg:hidden">
                                <button type="button" onClick={cancelarEdicao} className="h-11 flex-1 rounded-md border border-neutral-200 bg-white px-4 text-sm font-medium text-neutral-700 hover:bg-neutral-50 sm:h-10 sm:flex-none">Cancelar</button>
                                <button type="button" onClick={salvarTudo} disabled={salvandoCadastro || erroNascimento !== null} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 sm:h-10 sm:flex-none"><Save size={16}/> {salvandoCadastro ? 'Salvando...' : 'Salvar'}</button>
                            </div>
                        )}
                    </div>
                )}

                {abaAtiva === 'anamnese' && (
                    <AbaAnamnese
                        pacienteId={id}
                        clinicaId={clinicaId}
                        paciente={form}
                        quem={meuNome}
                        modelos={daClinica?.modelosAnamnese ?? null}
                        aoFaltarModelos={() => setTentativaClinica((n) => n + 1)}
                        anamneses={anamneses}
                        setAnamneses={setAnamneses}
                        aoMudarFora={relerListas}
                        aoFecharLink={conferirAlergias}
                        imprimir={imprimir}
                        condicoes={fichaClinica.condicoes}
                        medicamentos={fichaClinica.medicamentos}
                        observacoes={fichaClinica.observacoes}
                        mudarCondicoes={fichaClinica.mudarCondicoes}
                        mudarMedicamentos={fichaClinica.mudarMedicamentos}
                        mudarObservacoes={fichaClinica.mudarObservacoes}
                    />
                )}

                {abaAtiva === 'tratamentos' && (
                    <div className="animate-in fade-in space-y-4">
                            <TabEvolucao id={id} quem={meuNome} paciente={form} evolucoes={evolucoes} setEvolucoes={setEvolucoes} aoMudarFora={relerListas} imprimir={imprimir}/>
                        <div className="rounded-xl border border-neutral-200 bg-white p-3 sm:p-4">
                            <div className="mb-3 flex items-center justify-between gap-3">
                                <h3 className="text-base font-semibold text-neutral-900">Tratamentos realizados</h3>
                                <button type="button" onClick={() => abrirNovoTratamento()} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 sm:h-8 sm:px-2.5"><Plus size={14}/> Novo</button>
                            </div>

                            {tratamentos.length === 0 ? (
                                <div className="py-6 text-center text-sm text-neutral-400">
                                    Nenhum tratamento registrado ainda.
                                    {marcacoesPendentes.length > 0 && (
                                        <p className="mt-2 text-xs text-neutral-600">
                                            Há {marcacoesPendentes.length} dente{marcacoesPendentes.length === 1 ? '' : 's'} marcado{marcacoesPendentes.length === 1 ? '' : 's'} no odontograma
                                            {' '}({marcacoesPendentes.map((m) => `#${m.num}`).join(', ')}).{' '}
                                            <button type="button" onClick={tratarMarcacoes} className="alvo-toque inline-block font-semibold text-neutral-900 underline underline-offset-2">
                                                Tratar marcações
                                            </button>
                                        </p>
                                    )}
                                </div>
                            ) : (
                                <div className="space-y-2">
                                    {tratamentos.map((t) => (
                                        // Celular: cartão empilhado. Procedimento e observação quebram em vez de cortar, e o valor ganha destaque.
                                        <div key={t.id} className="flex items-start gap-3 border-b border-neutral-100 py-2.5 sm:items-center">
                                            <div title={t.dente || undefined} className="h-8 min-w-[2rem] max-w-[5.5rem] shrink-0 truncate rounded-md border border-neutral-200 px-1.5 text-center text-xs font-medium leading-[1.875rem] text-neutral-800">{t.dente || '—'}</div>
                                            <div className="flex-1 min-w-0">
                                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 sm:gap-2">
                                                    <span className={`min-w-0 break-words text-sm font-medium sm:truncate ${t.status === 'cancelado' ? 'text-neutral-400 line-through' : 'text-neutral-900'}`}>{t.procedimento}</span>
                                                    <span className="text-[11px] font-medium text-neutral-500">{ROTULO_STATUS_TRATAMENTO[t.status] || t.status}</span>
                                                </div>
                                                <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-[11px] text-neutral-500 sm:flex-nowrap">
                                                    <span className="flex shrink-0 items-center gap-1"><Calendar size={11}/> {formatarDia(t.data)}</span>
                                                    {t.valor > 0 && <span className="shrink-0 text-xs font-semibold text-neutral-900 sm:text-[11px] sm:font-medium sm:text-neutral-700">{formatarMoeda(t.valor)}</span>}
                                                    {t.observacoes && <span className="min-w-0 basis-full break-words italic sm:basis-auto sm:truncate">&quot;{t.observacoes}&quot;</span>}
                                                </div>
                                            </div>
                                            <div className="flex shrink-0 items-center sm:gap-3">
                                                {t.status !== 'cancelado' && <button type="button" onClick={() => setTratamentoAberto({ original: t, dentes: [] })} className={`${botaoIconeLinha} hover:text-neutral-900`} aria-label="Editar tratamento"><Edit size={14}/></button>}
                                                <MenuPontos
                                                    className={`${botaoIconeLinha} hover:text-neutral-900`}
                                                    itens={[
                                                        ...(t.status === 'concluido' || t.status === 'cancelado' ? [] : [{ id: 'agendar', label: 'Agendar consulta', onClick: () => agendarTratamento(t) }]),
                                                        { id: 'excluir', label: 'Excluir', perigo: true, onClick: () => { void excluirTratamento(t); } },
                                                    ]}
                                                />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Valor Total do Orçamento */}
                            {tratamentosQueValem.length > 0 && (
                                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-3">
                                    <span className="text-xs font-medium text-neutral-500">{tratamentosQueValem.length} registrado{tratamentosQueValem.length !== 1 ? 's' : ''}</span>
                                    <span className="text-right">
                                        <span className="block text-sm font-semibold text-neutral-900">{formatarMoeda(totalTratamentos.total)}</span>
                                        {totalTratamentos.desconto > 0 && <span className="block text-xs text-neutral-500">com {formatarMoeda(totalTratamentos.desconto)} de desconto do orçamento</span>}
                                        {totalTratamentos.semDescontos && <span className="block text-xs text-neutral-500">sem os descontos do orçamento</span>}
                                    </span>
                                </div>
                            )}
                        </div>

                        <OrcamentosDoPaciente
                            pacienteId={id}
                            pacienteNome={form.nome || 'Paciente'}
                            clinicaId={clinicaId}
                            clinicaNome={cabecalho.nome}
                            onMudou={() => {
                                // Aprovar ou desfazer mexe em tratamentos e débitos.
                                void listarTratamentos(id).then(setTratamentos).catch((e) => showAlert(fraseDeErro(e, 'A lista de tratamentos não foi atualizada. Abra a ficha de novo.'), { type: 'warning' }));
                                void recarregarDinheiro();
                            }}
                        />

                    </div>
                )}

                {abaAtiva === 'odontograma' && (
                    <div data-odonto-raiz className="flex flex-col px-3 pb-4 pt-3 sm:px-5 sm:pt-4 lg:h-full lg:min-h-0 lg:overflow-hidden">
                        <div className="mb-3 grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:flex-wrap">
                            <div className="min-w-0">
                                <h3 className="text-base font-semibold text-neutral-900">Odontograma</h3>
                                <p className="mt-0.5 truncate text-xs text-neutral-500">
                                    {marcacoesOdonto.length === 0
                                        ? 'Nenhum dente marcado'
                                        : `${marcacoesOdonto.length} ${marcacoesOdonto.length === 1 ? 'dente marcado' : 'dentes marcados'}${marcacoesPendentes.length > 0 ? ` · ${marcacoesPendentes.length} para tratar` : ''}`}
                                </p>
                            </div>
                            <SegmentedControl
                                value={visaoOdonto}
                                onChange={setVisaoOdonto}
                                size="sm"
                                className="col-span-2 row-start-2 w-full max-sm:h-10 sm:order-1 sm:ml-auto sm:w-fit"
                                options={[
                                    { value: 'anatomica', label: 'Anatômica' },
                                    { value: 'esquematica', label: 'Esquemática' },
                                    { value: 'livre', label: 'Texto livre' },
                                ]}
                            />
                            <div className="flex items-center justify-end gap-1.5 sm:order-2 sm:gap-2">
                                {situacao.estado === 'salvando' && <span className="flex items-center gap-1 text-xs font-medium text-neutral-400"><Loader2 size={12} className="animate-spin"/> <span className="max-sm:hidden">Salvando</span></span>}
                                <button type="button" onClick={imprimirOrcamento} aria-label="PDF" className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 max-sm:w-10 sm:h-8 sm:px-2.5"><Printer size={14}/> <span className="max-sm:hidden">PDF</span></button>
                                <button
                                    type="button"
                                    aria-label="Limpar odontograma"
                                    onClick={async () => {
                                        if (await showConfirm('Limpar todo o odontograma?', { title: 'Limpar', type: 'warning', confirmLabel: 'Limpar' })) resetOdontogramAll();
                                    }}
                                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 max-sm:w-10 sm:h-8 sm:px-2.5"
                                >
                                    <Eraser size={14}/> <span className="max-sm:hidden">Limpar</span>
                                </button>
                            </div>
                        </div>

                            {visaoOdonto === 'livre' ? (
                                <div className="flex min-h-0 flex-1 flex-col">
                                    <textarea
                                        value={textoOdontogramaLivre}
                                        onChange={e => mudarTextoLivre(e.target.value)}
                                        className="min-h-[16rem] w-full flex-1 resize-none rounded-md border border-neutral-200 bg-white p-3 text-sm leading-relaxed text-neutral-900 outline-none focus:border-neutral-900 max-sm:text-base"
                                        placeholder="Observações e plano de tratamento"
                                    />
                                    <p className="mt-2 shrink-0 text-xs text-neutral-400">Salvo junto ao odontograma e incluído no PDF.</p>
                                </div>
                            ) : (
                            <>
                            {/* Ferramentas em faixa própria, fora da caixa da arcada, todas à vista sem rolar de lado.
                                Celular: arcada + Vista 3D numa linha e as 8 ferramentas em grade 4×2. Do sm em diante, uma faixa que quebra se precisar. */}
                            <div className="mb-2 flex shrink-0 flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center">
                                <div className="flex items-center gap-1.5 sm:contents">
                                    <div className="min-w-0 flex-1 sm:w-36 sm:flex-none sm:shrink-0">
                                        <CustomSelect
                                            value={tipoArcada}
                                            onChange={(v) => setTipoArcada(v as 'permanente' | 'leite')}
                                            options={[{ value: 'permanente', label: 'Permanentes' }, { value: 'leite', label: 'De leite' }]}
                                            size="xs"
                                            triggerClassName="max-sm:h-10"
                                        />
                                    </div>
                                    {!mostrar3D && (
                                        <button
                                            type="button"
                                            onClick={() => setMostrar3D(true)}
                                            className="inline-flex h-10 shrink-0 items-center rounded-md border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50 sm:order-last sm:h-8 sm:px-2.5"
                                        >
                                            Vista 3D
                                        </button>
                                    )}
                                </div>
                                {/* No celular as ferramentas ficam no painel do dente, junto das faces. */}
                                <p className="text-xs text-neutral-500 sm:hidden">Toque num dente para marcar.</p>
                                <div className="hidden sm:contents">
                                    {TOOLS.map(t => (
                                        <button
                                            key={t.key}
                                            type="button"
                                            aria-pressed={ferramenta === t.key}
                                            onClick={() => setFerramenta(t.key)}
                                            className={`inline-flex h-10 min-w-0 items-center justify-center gap-1 rounded-md border px-1 text-[11px] font-medium tracking-tight sm:h-8 sm:tracking-normal sm:shrink-0 sm:justify-start sm:gap-1.5 sm:px-2.5 sm:text-xs ${ferramenta === t.key ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}
                                        >
                                            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: t.color, boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.12)' }} />
                                            <span className="truncate">{t.label}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className={`shrink-0 ${mostrar3D ? 'grid grid-cols-1 items-stretch gap-2 lg:min-h-0 lg:flex-1 lg:shrink lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)] lg:overflow-hidden' : ''}`}>
                            {/* A arcada se ajusta à caixa: inteira (2 fileiras) quando os dentes ficam com tamanho bom de usar,
                                senão um quadrante por fileira (4 fileiras de 8). Só em tela muito estreita sobra rolar de lado, dentro desta caixa.
                                Sem justify-center quando rola, senão a metade esquerda ficaria fora do alcance; o mx-auto do filho centra. */}
                            <div ref={medirOdonto} className={`flex min-h-0 min-w-0 rounded-xl border border-neutral-200 bg-white px-1 py-2 sm:py-3 ${telaToque ? 'overflow-x-auto overflow-y-hidden overscroll-x-contain' : 'items-center justify-center overflow-hidden'}`}>
                                {(() => {
                                    const isEsq = visaoOdonto === 'esquematica';
                                    const quad = tipoArcada === 'permanente' ? QUAD_PERM : QUAD_LEITE;
                                    const larguraDente = 56;
                                    const larguraQuadrante = quad.sup[0].length * larguraDente;
                                    const larguraArcada = larguraQuadrante * 2 + 20;
                                    // Alturas em tamanho real (zoom 1): imagem lateral + quadrado oclusal + número, por fileira.
                                    const alturaFileira = (isEsq ? 0 : IMG_H + 4) + 56 + 20;
                                    const alturaArcada = alturaFileira * 2 + 25;
                                    const alturaQuadrantes = alturaFileira * 4 + 2 * 20 + 25;
                                    const disponivel = Math.max(0, odontoLargura - 8);
                                    // Desktop: pode crescer um pouco além do tamanho real, até a altura livre. As imagens são pequenas, então o teto é baixo.
                                    const ZOOM_MAX = telaToque ? 1 : 1.15;
                                    const tetoAltura = (altura: number) => (odontoAlturaLivre > 0 ? odontoAlturaLivre / altura : Infinity);
                                    const zoomInteira = disponivel ? Math.min(ZOOM_MAX, disponivel / larguraArcada, tetoAltura(alturaArcada)) : 0.72;
                                    const zoomQuadrante = disponivel ? Math.min(ZOOM_MAX, disponivel / larguraQuadrante, tetoAltura(alturaQuadrantes)) : 0.72;
                                    // Toque pede alvo maior: abaixo de 0,7 a arcada inteira vira quadrantes; abaixo de 0,62 os quadrantes rolam de lado.
                                    const MIN_INTEIRA = telaToque ? 0.7 : 0.6;
                                    const MIN_QUADRANTE = 0.62;
                                    const porQuadrante = disponivel > 0 && zoomInteira < MIN_INTEIRA && zoomQuadrante > zoomInteira;
                                    const zoom = porQuadrante ? Math.max(zoomQuadrante, telaToque ? MIN_QUADRANTE : 0) : zoomInteira;
                                    const dentes = (lista: number[], isUpper: boolean) => lista.map(n => <Tooth key={n} num={n} isUpper={isUpper} esquematico={isEsq} toque={telaToque} state={odontograma[n] || { faces: {}, cond: 'normal' }} ferramenta={ferramenta} onApply={(f) => aplicarFerramenta(n, f)} aoTocar={telaCelular ? () => abrirDente(n) : undefined} />);
                                    const alinharSup = isEsq ? 'items-center' : 'items-end';
                                    const alinharInf = isEsq ? 'items-center' : 'items-start';
                                    return (
                                        <div className={telaToque ? 'mx-auto shrink-0' : 'origin-center'} style={{ zoom }}>
                                            {porQuadrante ? (
                                                <div className="inline-flex min-w-max select-none flex-col items-center">
                                                    <div className={`flex justify-center ${alinharSup}`}>{dentes(quad.sup[0], true)}</div>
                                                    <div className="my-2 w-full border-t-2 border-dashed border-neutral-300" />
                                                    <div className={`flex justify-center ${alinharSup}`}>{dentes(quad.sup[1], true)}</div>
                                                    <div className="my-3 h-px w-full bg-neutral-400" />
                                                    <div className={`flex justify-center ${alinharInf}`}>{dentes(quad.inf[0], false)}</div>
                                                    <div className="my-2 w-full border-t-2 border-dashed border-neutral-300" />
                                                    <div className={`flex justify-center ${alinharInf}`}>{dentes(quad.inf[1], false)}</div>
                                                </div>
                                            ) : (
                                                <div className="inline-flex min-w-max select-none flex-col items-center">
                                                    <div className={`flex justify-center ${alinharSup}`}>
                                                        {dentes(quad.sup[0], true)}
                                                        <div className="mx-2 w-1 self-stretch border-l-2 border-dashed border-neutral-300"></div>
                                                        {dentes(quad.sup[1], true)}
                                                    </div>
                                                    <div className="my-3 h-px w-full bg-gradient-to-r from-transparent via-neutral-400 to-transparent"></div>
                                                    <div className={`flex justify-center ${alinharInf}`}>
                                                        {dentes(quad.inf[0], false)}
                                                        <div className="mx-2 w-1 self-stretch border-l-2 border-dashed border-neutral-300"></div>
                                                        {dentes(quad.inf[1], false)}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })()}
                            </div>
                            {/* Só rola de lado quando nem um quadrante (dentes de 56px no zoom mínimo de 0,62) cabe na caixa. */}
                            {telaToque && odontoLargura > 0 && odontoLargura - 8 < (tipoArcada === 'permanente' ? QUAD_PERM : QUAD_LEITE).sup[0].length * 56 * 0.62 && (
                                <p className="mt-1.5 text-[11px] text-neutral-400">Arraste para o lado para ver os outros dentes.</p>
                            )}

                            {/* Celular: painel do dente. Acima da barra de navegação do app (z-110). */}
                            <Modal open={telaCelular && denteAberto !== null} rotulo={denteAberto !== null ? `Dente ${denteAberto}` : undefined} onClose={() => setDenteAberto(null)} zIndex={120} maxWidth="md" hideCloseButton
                                className="!p-0 sm:!p-4" panelClassName="rounded-t-2xl sm:rounded-2xl shadow-xl [:where(&)]:max-h-[95dvh]">
                                {denteAberto !== null && (() => {
                                    const quad = tipoArcada === 'permanente' ? QUAD_PERM : QUAD_LEITE;
                                    const sequencia = [...quad.sup[0], ...quad.sup[1], ...quad.inf[0], ...quad.inf[1]];
                                    const n = denteAberto;
                                    return (
                                        <PainelDente
                                            num={n}
                                            sequencia={sequencia}
                                            state={odontograma[n] || { faces: {}, cond: 'normal' }}
                                            ferramenta={ferramenta}
                                            onFerramenta={setFerramenta}
                                            onFace={(f) => aplicarFerramenta(n, f)}
                                            onTodasFaces={() => aplicarFerramenta(n, null)}
                                            onCondicao={(c) => alternarCondicaoDente(n, c)}
                                            onFeito={(feito) => setOdontogramFeito(n, feito)}
                                            onLimpar={() => limparDente(n)}
                                            onTratar={() => { setDenteAberto(null); abrirNovoTratamento([n]); }}
                                            onTrocar={setDenteAberto}
                                            onFechar={() => setDenteAberto(null)}
                                        />
                                    );
                                })()}
                            </Modal>

                            {mostrar3D && (
                                <div className="flex h-[22rem] min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-[#f8f8f6] p-2 lg:h-auto">
                                    <div className="mb-2 flex items-center justify-between gap-2">
                                        <span className="min-w-0 text-xs font-medium text-neutral-500">Vista 3D, só para mostrar. Marque no desenho.</span>
                                        <button
                                            type="button"
                                            onClick={() => setMostrar3D(false)}
                                            className="inline-flex h-10 items-center justify-center rounded-md border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 sm:h-8 sm:px-2.5"
                                        >
                                            Fechar
                                        </button>
                                    </div>
                                    <div className="min-h-0 flex-1">
                                        <OdontogramaContainer />
                                    </div>
                                    {FDI_MISSING_IN_3D.length > 0 && (
                                        <p className="mt-2 text-[10px] text-neutral-400">
                                            Sem modelo 3D: {FDI_MISSING_IN_3D.join(', ')}.
                                        </p>
                                    )}
                                </div>
                            )}
                            </div>

                            {/* Marcações no mesmo cartão das outras abas (Tratamentos realizados): título, ação principal à direita, vazio centrado. */}
                            <section className="mt-3 flex shrink-0 flex-col rounded-xl border border-neutral-200 bg-white p-3 sm:p-4 lg:min-h-0 lg:flex-1 lg:shrink lg:overflow-hidden">
                                <div className="mb-2 flex items-center justify-between gap-3">
                                    <h3 className="text-base font-semibold text-neutral-900">Marcações</h3>
                                    {marcacoesPendentes.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={tratarMarcacoes}
                                            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 sm:h-8 sm:px-2.5"
                                        >
                                            <Plus size={14} /> Tratar marcações
                                        </button>
                                    )}
                                </div>
                                {marcacoesOdonto.length === 0 ? (
                                    <p className="py-6 text-center text-sm text-neutral-400">Nenhuma marcação. {telaCelular ? 'Toque num dente' : 'Escolha uma ferramenta e clique numa face'} para marcar.</p>
                                ) : (
                                    <ul className="-mx-3 grid content-start sm:-mx-4 lg:min-h-0 lg:flex-1 lg:grid-cols-2 lg:overflow-y-auto">
                                        {marcacoesOdonto.map((m) => (
                                            <li key={m.num} className="flex items-center gap-2 border-t border-neutral-100 px-3 py-2 sm:px-4 lg:odd:border-r">
                                                <button
                                                    type="button"
                                                    onClick={() => (telaCelular ? abrirDente(m.num) : abrirNovoTratamento([m.num]))}
                                                    className="min-w-0 flex-1 rounded-md text-left"
                                                    title={telaCelular ? 'Abrir o dente' : 'Abrir tratamento deste dente'}
                                                >
                                                    <span className="flex items-baseline gap-1.5">
                                                        <span className="text-sm font-semibold tabular-nums text-neutral-900">{m.num}</span>
                                                        <span className="truncate text-xs text-neutral-500">{nomeDoDente(m.num)}</span>
                                                        {m.precisaTratamento && (
                                                            <span className="ml-auto shrink-0 text-[11px] font-medium text-amber-700">Para tratar</span>
                                                        )}
                                                    </span>
                                                    <span className="mt-1 flex flex-wrap gap-1">
                                                        {m.cond !== 'normal' && (
                                                            <span className="inline-flex items-center gap-1 rounded-md bg-neutral-900 px-1.5 py-0.5 text-[11px] font-medium text-white">
                                                                <span className="h-1.5 w-1.5 rounded-full" style={{ background: ODONTO_TOOLS.find((t) => t.key === m.cond)?.color }} />
                                                                {labelCondicao(m.cond, m.feito)}
                                                            </span>
                                                        )}
                                                        {facesPorStatus(m.num, m.faces).map(({ status, rotulo, nomes }) => (
                                                            <span key={status} className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700">
                                                                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: FACE_COLORS[status], boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.12)' }} />
                                                                {rotulo} · {nomes.join(', ')}
                                                            </span>
                                                        ))}
                                                    </span>
                                                </button>
                                                {/* No celular isto fica no painel do dente, que abre ao tocar na linha. */}
                                                {condicaoQueSeFaz(m.cond) && <JaTem num={m.num} cond={m.cond} feito={m.feito} onMudar={(feito) => setOdontogramFeito(m.num, feito)} className="h-8 rounded-md px-1.5 text-xs max-sm:hidden" />}
                                                <button type="button" onClick={() => limparDente(m.num)} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-50 hover:text-rose-600 sm:h-8 sm:w-8" aria-label={`Limpar dente ${m.num}`}><X size={14}/></button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </section>
                            </>
                            )}
                    </div>
                )}

                {abaAtiva === 'documentos' && (
                    <div>
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                            <h3 className="text-base font-semibold text-neutral-900">Documentos</h3>
                            <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
                                <SegmentedControl
                                    value={visualDocs}
                                    onChange={setVisualDocs}
                                    size="sm"
                                    className="w-fit shrink-0 max-sm:h-10 max-sm:w-24"
                                    options={[
                                        { value: 'bloco', label: <LayoutGrid size={14} />, ariaLabel: 'Blocos' },
                                        { value: 'lista', label: <List size={14} />, ariaLabel: 'Lista' },
                                    ]}
                                />
                                <button type="button" onClick={() => abrirEmitir()} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-neutral-200 px-2.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 max-sm:flex-1 sm:h-8"><Printer size={14}/> Emitir</button>
                                <label className={`inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-2.5 text-xs font-medium text-white hover:bg-neutral-800 max-sm:flex-1 sm:h-8 ${uploadingDoc ? 'pointer-events-none opacity-50' : ''}`}>
                                    {uploadingDoc ? <Loader2 size={14} className="animate-spin"/> : <Upload size={14}/>} Enviar
                                    <input type="file" className="hidden" onChange={(e) => void acompanharGravacao(`documento:${id}`, () => uploadDocumento(e))} disabled={uploadingDoc} accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,.doc,.docx,.txt,image/jpeg,image/png,image/webp,image/gif,application/pdf"/>
                                </label>
                            </div>
                        </div>

                        {documentos.length === 0 ? (
                            <p className="py-8 text-center text-sm text-neutral-400">Nenhum documento. JPG, PNG, WEBP, GIF, PDF, DOC ou TXT, até 10 MB.</p>
                        ) : (
                            <div>
                                {/* Celular: as três ordenações viram uma linha de botões de 40px; data e tamanho descem para baixo do nome. */}
                                <div className="flex items-center gap-4 pb-1 text-xs font-medium text-neutral-400 sm:grid sm:grid-cols-[minmax(0,1.6fr)_7rem_6rem_5.5rem] sm:gap-3 sm:pb-2">
                                    {([['nome', 'Nome'], ['data', 'Data'], ['tamanho', 'Tamanho']] as const).map(([campo, rotulo]) => (
                                        <button key={campo} type="button" onClick={() => alternarOrdemDocs(campo)} className="inline-flex min-h-[40px] items-center gap-1 text-left hover:text-neutral-900 sm:min-h-0">
                                            {rotulo}
                                            <ArrowUpDown size={12} className={ordemDocs.campo === campo ? 'text-neutral-900' : 'text-neutral-300'} />
                                        </button>
                                    ))}
                                    <span className="hidden text-right sm:block">Ações</span>
                                </div>
                                {visualDocs === 'lista' ? (
                                    <div>
                                        {documentosOrdenados().map(d => d.emitido ? (
                                            <div key={d.id} className="flex items-center gap-2 border-t border-neutral-100 py-1.5 sm:grid sm:grid-cols-[minmax(0,1.6fr)_7rem_6rem_5.5rem] sm:gap-3 sm:py-2.5">
                                                <button type="button" onClick={() => reimprimir(d)} className={`min-h-[40px] min-w-0 flex-1 text-left text-sm font-medium hover:underline sm:min-h-0 ${d.cancelado_em ? 'text-neutral-400 line-through' : 'text-neutral-900'}`}>
                                                    <span className="block break-words">{d.emitido.titulo}</span>
                                                    <span className="block text-xs font-normal text-neutral-500 sm:hidden">{dataHora(d.emitido.emitido_em)}{d.cancelado_em ? ' · cancelado' : ''}</span>
                                                </button>
                                                <span className="hidden text-xs text-neutral-500 sm:block">{dataHora(d.emitido.emitido_em)}</span>
                                                <span className="hidden text-xs text-neutral-500 sm:block">{d.cancelado_em ? 'Cancelado' : 'Emitido'}</span>
                                                <div className="flex shrink-0 justify-end">{menuDoEmitido(d)}</div>
                                            </div>
                                        ) : (
                                            <div key={d.id} className="flex items-center gap-2 border-t border-neutral-100 py-1.5 sm:grid sm:grid-cols-[minmax(0,1.6fr)_7rem_6rem_5.5rem] sm:gap-3 sm:py-2.5">
                                                <div className="min-w-0 flex-1">
                                                <button type="button" onClick={() => abrirDocumento(d)} className="min-h-[40px] w-full text-left text-sm font-medium text-neutral-900 hover:underline sm:min-h-0 sm:truncate">
                                                    <span className="block break-words sm:inline">{d.nome}</span>
                                                    <span className="block text-xs font-normal text-neutral-500 sm:hidden">{d.criado_em ? new Date(d.criado_em).toLocaleDateString('pt-BR') : '—'}{d.tamanho ? ` · ${(d.tamanho / 1024).toFixed(0)} KB` : ''}</span>
                                                </button>
                                                {envioDoArquivo(d)}
                                                </div>
                                                <span className="hidden text-xs text-neutral-500 sm:block">{d.criado_em ? new Date(d.criado_em).toLocaleDateString('pt-BR') : '—'}</span>
                                                <span className="hidden text-xs text-neutral-500 sm:block">{d.tamanho ? `${(d.tamanho / 1024).toFixed(0)} KB` : '—'}</span>
                                                <div className="flex shrink-0 justify-end">
                                                    <button type="button" onClick={() => baixarDocumento(d)} className={`${botaoIconeLinha} hover:text-neutral-900`} aria-label="Baixar"><Download size={14}/></button>
                                                    <button type="button" onClick={() => excluirDocumento(d.id)} className={`${botaoIconeLinha} hover:text-rose-600`} aria-label="Excluir"><Trash2 size={14}/></button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
                                        {documentosOrdenados().map(d => d.emitido ? (
                                            <div key={d.id} className="overflow-hidden rounded-xl border border-neutral-200">
                                                <button type="button" onClick={() => reimprimir(d)} title={d.cancelado_em ? `Cancelado${d.cancelado_por_nome ? ` por ${d.cancelado_por_nome}` : ''}. Motivo: ${d.cancelado_motivo || 'não informado'}` : 'Reimprimir'} className="flex h-32 w-full flex-col justify-between overflow-hidden bg-neutral-50 p-2.5 text-left">
                                                    <span className={`line-clamp-4 whitespace-pre-wrap break-words text-[11px] leading-snug ${d.cancelado_em ? 'text-neutral-400 line-through' : 'text-neutral-600'}`}>{d.emitido.texto}</span>
                                                    <span className="text-[11px] font-medium text-neutral-500">{d.cancelado_em ? 'Cancelado' : 'Emitido'} · {dataHora(d.emitido.emitido_em)}</span>
                                                </button>
                                                <div className="flex items-center gap-1 border-t border-neutral-100 py-1 pl-2.5 pr-1 sm:px-3 sm:py-1">
                                                    <span className="min-w-0 flex-1 break-words text-xs font-medium text-neutral-800 sm:truncate">{d.emitido.titulo}</span>
                                                    {menuDoEmitido(d)}
                                                </div>
                                            </div>
                                        ) : (
                                            <div key={d.id} className="overflow-hidden rounded-xl border border-neutral-200">
                                                <button type="button" onClick={() => abrirDocumento(d)} className="relative flex h-32 w-full flex-col items-center justify-center gap-2 overflow-hidden bg-neutral-50 text-neutral-500">
                                                    {d.previewUrl && d.previewVista === 'imagem' ? (
                                                        <img src={d.previewUrl} alt="" className="h-full w-full object-cover" />
                                                    ) : d.previewUrl && d.previewVista === 'pdf' ? (
                                                        <iframe src={`${d.previewUrl}#toolbar=0&navpanes=0&scrollbar=0&page=1&view=FitH`} title="" scrolling="no" className="pointer-events-none absolute left-0 top-0 h-48 w-[calc(100%+20px)] border-0 bg-white" />
                                                    ) : !semConexao() && (documentoEhImagem(d) || documentoEhPdf(d)) && !d.previewVista ? (
                                                        <span className="absolute inset-0 animate-pulse bg-neutral-100" />
                                                    ) : (
                                                        <>
                                                            <FileText size={28} />
                                                            <span className="text-xs font-medium">Arquivo</span>
                                                        </>
                                                    )}
                                                </button>
                                                <div className="flex items-center gap-1 border-t border-neutral-100 py-1 pl-2.5 pr-1 sm:gap-2 sm:px-3 sm:py-2">
                                                    <button type="button" onClick={() => abrirDocumento(d)} className="min-h-[40px] min-w-0 flex-1 text-left text-xs font-medium text-neutral-800 sm:min-h-0 sm:truncate"><span className="break-words max-sm:line-clamp-2">{d.nome}</span></button>
                                                    {/* Celular: baixar e excluir vão para um menu. Dois ícones de 40px ao lado do nome não cabem num cartão de meia tela. */}
                                                    <MenuPontos
                                                        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 sm:hidden"
                                                        itens={[
                                                            { id: 'baixar', label: 'Baixar', onClick: () => { void baixarDocumento(d); } },
                                                            { id: 'excluir', label: 'Excluir', perigo: true, onClick: () => { void excluirDocumento(d.id); } },
                                                        ]}
                                                    />
                                                    <button type="button" onClick={() => baixarDocumento(d)} className="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900 max-sm:hidden" aria-label="Baixar"><Download size={13}/></button>
                                                    <button type="button" onClick={() => excluirDocumento(d.id)} className="rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-rose-600 max-sm:hidden" aria-label="Excluir"><Trash2 size={13}/></button>
                                                </div>
                                                <div className="px-2.5 pb-2 empty:hidden sm:px-3">{envioDoArquivo(d)}</div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {abaAtiva === 'debitos' && (
                    <ContasDoPaciente
                        pacienteId={id}
                        pacienteNome={form.nome || 'Paciente'}
                        clinicaId={clinicaId}
                        versao={versaoDinheiro}
                        onMudou={(mensagem) => { void recarregarDinheiro(); showAlert(mensagem, { type: 'success' }); }}
                    />
                )}

                {abaAtiva === 'hof' && (
                    <div>
                        <link
                            rel="preload"
                            as="image"
                            href={faceHofAtiva === 'feminina' ? '/hof/imagem_feminina.webp' : '/hof/imagem_masculina.webp'}
                        />
                        <div className="mb-3 flex items-center justify-between gap-2">
                            <h3 className="text-base font-semibold text-neutral-900">Harmonização</h3>
                            <button type="button" aria-label="Limpar marcações" onClick={async () => { if(marcacoesHof.length && await showConfirm('Os pontos de todas as sessões saem da ficha. Não dá para desfazer.', { title: 'Limpar todas as marcações?', type: 'warning', confirmLabel: 'Limpar' })) mudarMarcacoesHof(() => []); }} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 max-sm:w-10 sm:h-8 sm:px-2.5"><Eraser size={14}/> <span className="max-sm:hidden">Limpar</span></button>
                        </div>
                        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(18rem,0.85fr)]">
                        <div className="min-w-0">
                        <div className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
                            <SegmentedControl
                                value={faceHofAtiva}
                                onChange={setFaceHofAtiva}
                                size="sm"
                                className="w-full max-sm:h-10 sm:w-auto"
                                options={[
                                    { value: 'feminina', label: 'Feminino' },
                                    { value: 'masculina', label: 'Masculino' },
                                ]}
                            />
                            <SegmentedControl
                                value={hofModo}
                                onChange={(modo) => { setHofModo(modo); if (modo === 'visualizar') setHofPopover({ x: 0, y: 0, open: false }); }}
                                size="sm"
                                className="w-full max-sm:h-10 sm:w-auto"
                                options={[
                                    { value: 'visualizar', label: 'Visualizar' },
                                    { value: 'alterar', label: 'Alterar' },
                                ]}
                            />
                            <SegmentedControl
                                value={hofVista}
                                onChange={(vista) => { setHofVista(vista); if (vista !== 'mapa') setHofPopover({ x: 0, y: 0, open: false }); }}
                                size="sm"
                                className="col-span-2 w-full max-sm:h-10 sm:w-auto"
                                options={[
                                    { value: 'mapa', label: 'Mapa' },
                                    { value: 'demo', label: 'Demonstração' },
                                    { value: 'frontal', label: 'Frontal' },
                                ]}
                            />
                        </div>
                        {/* Celular e tablet: a sessão vem antes do mapa, porque cada ponto marcado entra na sessão escolhida aqui. No computador ela fica na coluna ao lado. */}
                        <div className="mb-3 sm:w-40 lg:hidden">
                            <label className={campoLabel}>Sessão</label>
                            <CampoData value={campoSessaoHof} onChange={mudarSessaoHof} />
                        </div>
                        <p className="mb-3 text-xs text-neutral-400">{hofVista === 'demo' ? 'Ilustração na foto fixa, para demonstrar. Não é o resultado clínico.' : hofVista === 'frontal' ? 'Ilustração na foto frontal desta sessão. Não é o resultado clínico.' : hofModo === 'alterar' ? `${telaToque ? 'Toque' : 'Clique'} no rosto para marcar.` : 'Visualizar não cria pontos novos.'}</p>

                        {hofVista === 'mapa' && hofModo === 'alterar' && (
                            <div className="-mx-3 mb-3 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none] sm:-mx-5 sm:px-5 lg:hidden [&::-webkit-scrollbar]:hidden">
                                {HOF_TIPOS.map(t => (
                                    <button key={t.key} type="button" aria-pressed={hofTipoAtivo === t.key} onClick={() => setHofTipoAtivo(t.key)} className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border px-3 text-xs font-medium sm:h-8 sm:px-2.5 ${hofTipoAtivo === t.key ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-700'}`}>
                                        <span className="h-2.5 w-2.5 rounded-sm border border-black/10" style={{ background: t.color }}/>
                                        {t.label}
                                    </button>
                                ))}
                            </div>
                        )}

                        <div className="flex justify-center">
                            <div
                                ref={hofSurfaceRef}
                                className={`relative w-full max-w-lg select-none lg:max-w-[min(32rem,51vh)] overflow-hidden rounded-xl border border-neutral-200 bg-[#f3f4f1] bg-cover bg-center bg-no-repeat ${hofVista === 'mapa' && hofModo === 'alterar' ? 'cursor-crosshair' : 'cursor-default'}`}
                                style={{
                                    aspectRatio: '3/4',
                                    backgroundImage: hofVista === 'mapa'
                                        ? (faceHofAtiva === 'feminina' ? "url('/hof/imagem_feminina.webp')" : "url('/hof/imagem_masculina.webp')")
                                        : undefined,
                                    touchAction: 'manipulation',
                                }}
                                onClick={hofVista === 'mapa' && hofModo === 'alterar' ? handleFaceClick : undefined}
                            >
                                {hofVista !== 'mapa' && (
                                    hofVista === 'frontal' && !hofFotos.some((f) => f.sessao === hofSessaoAtiva && f.angulo === 'Frontal' && f.dataUrl) ? (
                                        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                                            <p className="text-sm font-medium text-neutral-800">Envie a foto frontal desta sessão.</p>
                                            <p className="text-xs text-neutral-500">A ilustração usa essa foto. Não é o resultado clínico.</p>
                                            <label className={`inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white sm:h-8 ${enviandoFoto ? 'pointer-events-none opacity-50' : ''}`}>
                                                {enviandoFoto ? <Loader2 size={12} className="animate-spin"/> : <Camera size={12}/>} Enviar frontal
                                                <input type="file" accept="image/*" className="hidden" disabled={!!enviandoFoto} onChange={(e) => void acompanharGravacao(`hof:${id}`, () => uploadHofFoto(e, 'Frontal'))} />
                                            </label>
                                        </div>
                                    ) : (
                                        <HofPreviewRosto
                                            src={hofVista === 'demo'
                                                ? (faceHofAtiva === 'feminina' ? '/hof/imagem_feminina.webp' : '/hof/imagem_masculina.webp')
                                                : (hofFotos.filter((f) => f.sessao === hofSessaoAtiva && f.angulo === 'Frontal' && f.dataUrl).slice(-1)[0]?.dataUrl || '')}
                                            marks={marcacoesHof.map((m) => ({ x: m.x, y: m.y, tipo: m.tipo, dosagem: m.dosagem }))}
                                            referencia={faceHofAtiva}
                                        />
                                    )
                                )}
                                {hofVista === 'mapa' && (<>
                                {/* Labels anatômicos sobre a imagem */}
                                <span className="pointer-events-none absolute left-1/2 top-[22%] -translate-x-1/2 text-[10px] font-medium text-white/85" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.7), 0 0 8px rgba(0,0,0,0.4)' }}>Testa</span>
                                <span className="pointer-events-none absolute left-[7%] top-[34%] origin-center -rotate-90 text-[10px] font-medium text-white/85" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.7), 0 0 8px rgba(0,0,0,0.4)' }}>Temporal</span>
                                <span className="pointer-events-none absolute right-[7%] top-[34%] origin-center rotate-90 text-[10px] font-medium text-white/85" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.7), 0 0 8px rgba(0,0,0,0.4)' }}>Temporal</span>
                                <span className="pointer-events-none absolute left-1/2 top-[81%] -translate-x-1/2 text-[10px] font-medium text-white/85" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.7), 0 0 8px rgba(0,0,0,0.4)' }}>Mento</span>

                                {/* Marcações renderizadas com cor do tipo */}
                                {marcacoesHof.map(m => {
                                    const ti = hofTipoInfo(m.tipo);
                                    return (
                                    <div key={m.id} className="absolute group" style={{ left: `${m.x}%`, top: `${m.y}%`, transform: 'translate(-50%, -50%)' }}>
                                        {/* Em Alterar, tocar num ponto abre o próprio ponto, em vez de marcar outro por cima. */}
                                        <div onClick={hofModo === 'alterar' ? (ev) => { ev.stopPropagation(); setPontoHof(m); } : undefined} className={`h-4 w-4 cursor-pointer rounded-full border-2 border-white/90 ring-2 ring-offset-1 transition-transform hover:scale-150 ${ti.ring}`} style={{ background: ti.color, boxShadow: '0 1px 3px rgba(0,0,0,0.35)' }}/>
                                        {/* Tooltip */}
                                        <div className="absolute z-30 bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block pointer-events-none">
                                            <div className="w-max max-w-[15rem] rounded-md bg-neutral-900 px-3 py-2.5 text-[11px] text-white">
                                                <div className="mb-1 flex items-center gap-1.5">
                                                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: ti.color }}/>
                                                    <span className="text-[11px] font-medium text-white">{ti.label}</span>
                                                </div>
                                                <div className="whitespace-normal leading-snug">{m.texto}</div>
                                                {(m.dosagem || m.produto) && (
                                                    <div className="mt-1 flex flex-wrap gap-x-3 border-t border-white/15 pt-1 text-[11px] text-white/70">
                                                        {m.dosagem && <span>Dose: <span className="font-medium text-white">{doseDoPonto(m)}</span></span>}
                                                        {m.produto && <span>Produto: <span className="font-medium text-white">{m.produto}</span></span>}
                                                    </div>
                                                )}
                                                <div className="mt-1 text-[11px] text-white/50">{formatarDia(m.data || m.sessao)}</div>
                                                <div className="absolute left-1/2 top-full -translate-x-1/2 border-4 border-transparent border-t-neutral-900"/>
                                            </div>
                                        </div>
                                        <button onClick={(ev) => { ev.stopPropagation(); void excluirMarcacaoHof(m); }} className="absolute -right-1 -top-1 hidden h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-white transition-colors hover:bg-rose-600 group-hover:flex" title="Excluir"><X size={10}/></button>
                                    </div>
                                    );
                                })}

                                {/* Popover de inserção expandido */}
                                {/* --hof-pop é a altura da caixa mais a folga: no celular os campos têm 40px e a caixa fica mais alta (264px contra 232px). */}
                                {hofPopover.open && (
                                    <div
                                        className="absolute z-40 [--hof-pop:232px] max-sm:[--hof-pop:264px]"
                                        style={hofPopover.y > 45
                                            ? { left: `clamp(136px, ${hofPopover.x}%, calc(100% - 136px))`, top: `clamp(var(--hof-pop), ${hofPopover.y}%, calc(100% - 8px))`, transform: 'translate(-50%, calc(-100% - 10px))' }
                                            : { left: `clamp(136px, ${hofPopover.x}%, calc(100% - 136px))`, top: `clamp(8px, ${hofPopover.y}%, calc(100% - var(--hof-pop)))`, transform: 'translate(-50%, 10px)' }}
                                        onClick={e => e.stopPropagation()}
                                    >
                                        <div className="w-64 rounded-xl border border-neutral-200 bg-white p-3">
                                            <div className="mb-2 flex items-center justify-between">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: hofTipoInfo(hofTipoAtivo).color }}/>
                                                    <span className="text-xs font-medium text-neutral-800">{hofTipoInfo(hofTipoAtivo).label}</span>
                                                </div>
                                                <button type="button" onClick={() => setHofPopover({x:0,y:0,open:false})} aria-label="Fechar" className="-my-2 -mr-2 inline-flex h-10 w-10 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:m-0 sm:h-auto sm:w-auto sm:p-0.5"><X size={12}/></button>
                                            </div>
                                            <textarea value={hofTexto} onChange={e => setHofTexto(e.target.value)} autoFocus placeholder="Observação do procedimento..." className="h-16 w-full resize-none rounded-md border border-neutral-200 p-2 text-xs outline-none focus:border-neutral-900 max-sm:text-base sm:h-14"/>
                                            <div className="mt-2 grid grid-cols-2 gap-2">
                                                <div>
                                                    <label className={campoLabel}>Dosagem ({hofTipoInfo(hofTipoAtivo).unidadePadrao || '-'})</label>
                                                    <input type="text" value={hofDosagem} onChange={e => setHofDosagem(e.target.value)} placeholder={({ U: 'Ex: 20', mL: 'Ex: 1', un: 'Ex: 4', sess: 'Ex: 1' } as Record<string, string>)[hofTipoInfo(hofTipoAtivo).unidadePadrao] || 'Ex: 1'} className="h-10 w-full rounded-md border border-neutral-200 px-2 text-xs outline-none focus:border-neutral-900 sm:h-8"/>
                                                </div>
                                                <div>
                                                    <label className={campoLabel}>Produto</label>
                                                    <input type="text" value={hofProduto} onChange={e => setHofProduto(e.target.value)} placeholder="Ex: Botox" className="h-10 w-full rounded-md border border-neutral-200 px-2 text-xs outline-none focus:border-neutral-900 sm:h-8"/>
                                                </div>
                                            </div>
                                            <button type="button" onClick={salvarMarcacaoHof} disabled={!hofTexto.trim()} className="mt-2 flex h-10 w-full items-center justify-center gap-1.5 rounded-md bg-neutral-900 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-8"><Plus size={12}/> Salvar</button>
                                        </div>
                                    </div>
                                )}
                                </>)}
                            </div>
                        </div>

                        <div className="mt-3 flex flex-wrap justify-center gap-4">
                            {HOF_TIPOS.map(t => {
                                const count = marcacoesHof.filter(m => m.tipo === t.key).length;
                                if (!count) return null;
                                return <span key={t.key} className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: t.color }}/>{t.label} ({count})</span>;
                            })}
                        </div>

                        </div>
                        <aside className="flex min-w-0 flex-col lg:min-h-[28rem]">
                            <h4 className="mb-2 hidden text-sm font-semibold text-neutral-900 lg:block">Procedimentos</h4>
                            <div className="hidden flex-wrap gap-1.5 lg:flex">
                                {HOF_TIPOS.map(t => (
                                    <button key={t.key} type="button" onClick={() => setHofTipoAtivo(t.key)} className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs font-medium ${hofTipoAtivo === t.key ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}>
                                        <span className="h-2.5 w-2.5 rounded-sm border border-black/10" style={{ background: t.color }}/>
                                        {t.label}
                                    </button>
                                ))}
                            </div>
                            <div className="border-t border-neutral-200 pt-3 lg:mt-4">
                                <h4 className="mb-2 text-sm font-semibold text-neutral-900">Aplicação atual</h4>
                                {hofAlertas.length === 0 ? <p className="text-xs text-neutral-400">Nenhuma reaplicação prevista.</p> : hofAlertas.map(alerta => (
                                    <div key={alerta.tipo} className="flex items-start justify-between gap-3 border-b border-neutral-100 py-2 text-sm text-neutral-800">
                                        <span className="flex min-w-0 items-start gap-2"><span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: alerta.cor }}/><span>{alerta.label} — {alerta.diasRestantes <= 0 ? 'reaplicação vencida' : `próxima em ${alerta.diasRestantes} dias (${alerta.vencimento.toLocaleDateString('pt-BR')})`}</span></span>
                                        <span className="shrink-0 text-xs text-neutral-400">Última {formatarDia(alerta.ultimaSessao)}</span>
                                    </div>
                                ))}
                            </div>
                            <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-neutral-200 pt-3 lg:mt-auto">
                                {/* Abaixo de lg o campo Sessão fica acima do mapa. */}
                                <div className="hidden w-40 lg:block"><label className={campoLabel}>Sessão</label><CampoData value={campoSessaoHof} onChange={mudarSessaoHof} /></div>
                                <button type="button" onClick={() => setModalProtocolo(true)} className="inline-flex h-10 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium text-neutral-500 hover:bg-neutral-50 max-sm:flex-1 max-sm:border max-sm:border-neutral-200 sm:h-8"><Zap size={12}/> Protocolos</button>
                                <button type="button" onClick={gerarTermoConsentimentoHof} className="inline-flex h-10 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium text-neutral-500 hover:bg-neutral-50 max-sm:flex-1 max-sm:border max-sm:border-neutral-200 sm:h-8"><ShieldCheck size={12}/> Termo</button>
                                <button type="button" onClick={imprimirMapaHof} className="inline-flex h-10 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium text-neutral-500 hover:bg-neutral-50 max-sm:flex-1 max-sm:border max-sm:border-neutral-200 sm:h-8"><Printer size={12}/> PDF</button>
                                <button type="button" onClick={salvarHof} disabled={savingHof} className="inline-flex h-11 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 max-sm:w-full sm:ml-auto sm:h-8 sm:text-xs">{savingHof ? <Loader2 size={12} className="animate-spin"/> : <Save size={12}/>} {savingHof ? 'Salvando...' : 'Salvar procedimento HOF'}</button>
                            </div>
                        </aside>
                        </div>

                        {/* Fotos da Sessão Ativa */}
                        <div className="mt-6 border-t border-neutral-200 pt-4">
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <h4 className="text-sm font-semibold text-neutral-900">Fotos da sessão ({hofFotos.filter(f => f.sessao === hofSessaoAtiva).length})</h4>
                                <div className="flex flex-wrap gap-1.5">
                                    {['Frontal', 'Perfil E', 'Perfil D', '45° E', '45° D'].map(angulo => (
                                        <label key={angulo} className={`inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50 sm:h-8 sm:px-2.5 ${enviandoFoto === angulo ? 'cursor-wait opacity-60' : enviandoFoto ? 'cursor-not-allowed opacity-40' : ''}`}>
                                            {enviandoFoto === angulo ? <><Loader2 size={12} className="animate-spin"/> Enviando...</> : <><Camera size={12}/> {angulo}</>}
                                            <input type="file" accept="image/*" className="hidden" disabled={!!enviandoFoto} onChange={(e) => void acompanharGravacao(`hof:${id}`, () => uploadHofFoto(e, angulo))}/>
                                        </label>
                                    ))}
                                </div>
                            </div>
                            {hofFotos.filter(f => f.sessao === hofSessaoAtiva).length > 0 && (
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
                                    {hofFotos.filter(f => f.sessao === hofSessaoAtiva).map(f => (
                                        <div key={f.id} className="group/foto relative aspect-[3/4] overflow-hidden rounded-xl border border-neutral-200 bg-neutral-50">
                                            {f.dataUrl ? <img src={f.dataUrl} alt={f.angulo} className="h-full w-full object-cover"/> : <span className="flex h-full w-full items-center justify-center bg-neutral-100 text-neutral-400"><Camera size={16} aria-label="Foto ainda não carregada"/></span>}
                                            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent p-2">
                                                <span className="text-[11px] font-medium text-white">{f.angulo}</span>
                                            </div>
                                            <button type="button" onClick={() => excluirHofFoto(f.id)} className="absolute right-1.5 top-1.5 flex h-10 w-10 items-center justify-center rounded-full bg-neutral-900/80 text-white hover:bg-rose-600 sm:hidden sm:h-6 sm:w-6 sm:group-hover/foto:flex" aria-label="Excluir foto"><X size={12}/></button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Histórico por Sessões */}
                        {hofSessoes.length > 0 && (
                            <div className="mt-6 border-t border-neutral-200 pt-4">
                                <h4 className="mb-3 text-sm font-semibold text-neutral-900">Histórico de sessões ({hofSessoes.length})</h4>
                                <div className="space-y-4">
                                    {hofSessoes.map(sessao => {
                                        const itens = marcacoesHof.filter(m => (m.sessao || m.data) === sessao);
                                        const fotosSessao = hofFotos.filter(f => f.sessao === sessao);
                                        const totalDoseToxina = itens.filter(m => m.tipo === 'toxina').reduce((s, m) => s + lerDose(m.dosagem), 0);
                                        return (
                                            <div key={sessao} className="overflow-hidden rounded-xl border border-neutral-200">
                                                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-neutral-200 bg-[#f8f8f6] px-3 py-2.5 sm:px-4">
                                                    <div className="flex min-w-0 items-center gap-2">
                                                        <Calendar size={14} className="shrink-0 text-neutral-600"/>
                                                        <span className="truncate text-sm font-semibold text-neutral-900">{sessao ? new Date(sessao + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' }) : 'Sem data'}</span>
                                                    </div>
                                                    <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-neutral-500">
                                                        {itens.length > 0 && <span>{itens.length} ponto{itens.length > 1 ? 's' : ''}</span>}
                                                        {fotosSessao.length > 0 && <span className="text-neutral-600">{fotosSessao.length} foto{fotosSessao.length > 1 ? 's' : ''}</span>}
                                                        {totalDoseToxina > 0 && <span className="text-red-500">Toxina: {escreverDose(totalDoseToxina)} U</span>}
                                                    </div>
                                                </div>
                                                {/* Fotos da sessão */}
                                                {fotosSessao.length > 0 && (
                                                    <div className="flex gap-2 overflow-x-auto border-b border-neutral-100 p-3">
                                                        {fotosSessao.map(f => (
                                                            <div key={f.id} className="relative h-20 w-16 shrink-0 overflow-hidden rounded-md border border-neutral-200">
                                                                {f.dataUrl ? <img src={f.dataUrl} alt={f.angulo} className="h-full w-full object-cover"/> : <span className="flex h-full w-full items-center justify-center bg-neutral-100 text-neutral-400"><Camera size={16} aria-label="Foto ainda não carregada"/></span>}
                                                                <div className="absolute inset-x-0 bottom-0 bg-black/50 py-0.5 text-center text-[10px] font-medium text-white">{f.angulo}</div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                                {itens.length > 0 && (
                                                <div className="divide-y divide-neutral-100">
                                                    {itens.map((m) => {
                                                        const ti = hofTipoInfo(m.tipo);
                                                        return (
                                                            <div key={m.id} className="group/item flex items-start gap-3 px-3 py-2.5 hover:bg-neutral-50 sm:px-4">
                                                                <span className="mt-1 h-3 w-3 shrink-0 rounded-sm border border-black/10" style={{ background: ti.color }}/>
                                                                <div className="min-w-0 flex-1">
                                                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                                                        <span className="text-xs font-medium text-neutral-500">{ti.label}</span>
                                                                        <span className="break-words text-sm font-medium text-neutral-900">{m.texto}</span>
                                                                    </div>
                                                                    {(m.dosagem || m.produto) && (
                                                                        <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-neutral-500">
                                                                            {m.dosagem && <span>Dose: {doseDoPonto(m)}</span>}
                                                                            {m.produto && <span>Produto: {m.produto}</span>}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                                <button type="button" onClick={() => setPontoHof(m)} className="-my-1 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 transition-opacity hover:bg-neutral-100 hover:text-neutral-900 sm:m-0 sm:h-auto sm:w-auto sm:p-1.5 sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover/item:opacity-100" aria-label="Editar ponto"><Edit size={14}/></button>
                                                                <button type="button" onClick={() => void excluirMarcacaoHof(m)} className="-my-1 -mr-1.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 transition-opacity hover:bg-neutral-100 hover:text-rose-600 sm:m-0 sm:h-auto sm:w-auto sm:p-1.5 sm:opacity-0 sm:group-hover/item:opacity-100" aria-label="Excluir ponto"><Trash2 size={14}/></button>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {abaAtiva === 'historico' && (() => {
                    const termo = buscaHistorico.trim().toLowerCase();
                    const lista = historico.filter((h: any) => !termo || String(h.procedimento || '').toLowerCase().includes(termo));
                    const rotuloStatus = (status: string) => status === 'fiado' ? 'Em débito' : status === 'concluido' ? 'Concluído' : status === 'agendado' ? 'Agendado' : status === 'cancelado' ? 'Cancelado' : status === 'faltou' ? 'Faltou' : (status || 'Registrado');
                    const formatarQuando = (valor: string) => new Date(valor).toLocaleString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                    const formatarQuandoCurto = (valor: string) => new Date(valor).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                    const marcos: Array<{ id: string; ref: string; ancora?: string; quando: string; titulo: string; detalhe: string; valor?: number }> = [];
                    // Consulta paga em parte ou deixada em aberto: o dinheiro dela mora no débito ligado.
                    const comDebito = new Set(debitos.filter((d) => d.agendamento_id && d.status !== 'cancelado').map((d) => String(d.agendamento_id)));
                    const fiadas = new Set(historico.filter((h) => h.status === 'fiado').map((h) => String(h.id)));
                    historico.forEach((h: any) => {
                        const emDebitos = comDebito.has(String(h.id)) && h.status !== 'fiado' && !Number(h.valor_liquido);
                        const valor = emDebitos ? 0 : Number(h.valor_final ?? h.valor ?? 0);
                        const nome = h.procedimento || 'Atendimento';
                        marcos.push({
                            id: `ag-${h.id}`,
                            ref: String(h.id),
                            ancora: String(h.id),
                            quando: h.data_hora,
                            titulo: nome,
                            detalhe: `${h.profissionais?.nome || 'Profissional'} · ${rotuloStatus(h.status)}${emDebitos ? ' · Cobrança em Débitos' : ''}${h.observacoes ? ` · ${h.observacoes}` : ''}`,
                            valor,
                        });
                        const inicio = new Date(h.data_hora).getTime();
                        const pago = h.data_pagamento ? new Date(h.data_pagamento).getTime() : 0;
                        const debitoPosterior = pago > 0 && pago - inicio > 2 * 60 * 1000;
                        if (valor > 0 && (h.status === 'fiado' || debitoPosterior)) {
                            marcos.push({ id: `add-${h.id}`, ref: String(h.id), quando: h.data_hora, titulo: 'Foi adicionado um débito', detalhe: `${nome} · ${formatarMoeda(valor)}`, valor });
                        }
                        if (valor > 0 && debitoPosterior) {
                            marcos.push({ id: `out-${h.id}`, ref: String(h.id), quando: h.data_pagamento, titulo: 'Foi retirado um débito', detalhe: nome, valor });
                        }
                    });
                    debitos.forEach((d: any) => {
                        // Fiado antigo já aparece pela própria consulta.
                        if (d.agendamento_id && fiadas.has(String(d.agendamento_id))) return;
                        const valor = Number(d.valor) || 0;
                        const nome = d.descricao || 'Débito manual';
                        if (d.created_at) marcos.push({ id: `man-add-${d.id}`, ref: `deb-${d.id}`, quando: d.created_at, titulo: 'Foi adicionado um débito', detalhe: `${nome}${valor ? ` · ${formatarMoeda(valor)}` : ''}`, valor });
                        if (d.status === 'pago' && d.data_pagamento) marcos.push({ id: `man-out-${d.id}`, ref: `deb-${d.id}`, quando: d.data_pagamento, titulo: 'Foi retirado um débito', detalhe: nome, valor });
                        if (d.status === 'cancelado' && d.cancelado_em) marcos.push({ id: `man-can-${d.id}`, ref: `deb-${d.id}`, quando: d.cancelado_em, titulo: 'Foi cancelado um débito', detalhe: `${nome}${d.cancelado_motivo ? ` · ${d.cancelado_motivo}` : ''}`, valor });
                    });
                    marcos.sort((a, b) => String(b.quando || '').localeCompare(String(a.quando || '')));
                    return (
                    <div>
                        <div className="relative mb-4">
                            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
                            <input
                                value={buscaHistorico}
                                onChange={(evento) => setBuscaHistorico(evento.target.value)}
                                placeholder="Buscar procedimento"
                                className="h-10 w-full rounded-md border border-neutral-200 bg-white pl-8 pr-3 text-sm text-neutral-900 outline-none focus:border-neutral-900"
                            />
                        </div>
                        <div className="grid min-h-0 items-start gap-4 lg:grid-cols-[2fr_3fr]">
                        <div className="min-w-0">
                            <h3 className="mb-3 text-base font-semibold text-neutral-900">Histórico</h3>
                            {lista.length === 0 ? (
                                <p className="py-8 text-center text-sm text-neutral-400">{historico.length === 0 ? 'Nenhum atendimento registrado.' : 'Nenhum procedimento encontrado.'}</p>
                            ) : (
                                // Celular: um cartão por atendimento, já com data, profissional, situação e valor. A partir de sm volta a ser o índice de uma linha.
                                <div className="space-y-2 sm:space-y-0 sm:overflow-hidden sm:rounded-xl sm:border sm:border-neutral-200">
                                    {lista.map((h: any, indice: number) => {
                                        const ativo = String(historicoSel) === String(h.id);
                                        const valor = Number(h.valor_final ?? h.valor ?? 0);
                                        return (
                                            <button key={h.id} type="button" onClick={() => setHistoricoSel(ativo ? null : String(h.id))} className={`flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left sm:items-center sm:rounded-none sm:border-x-0 sm:border-t-0 sm:border-neutral-100 sm:last:border-b-0 ${ativo ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-900 hover:bg-neutral-50'}`}>
                                                <span className={`w-5 shrink-0 text-xs font-semibold tabular-nums max-sm:leading-5 ${ativo ? 'text-white/70' : 'text-neutral-400'}`}>{indice + 1}</span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="block break-words text-sm font-medium sm:truncate">{h.procedimento || 'Atendimento'}</span>
                                                    <span className={`mt-0.5 block text-xs sm:hidden ${ativo ? 'text-white/70' : 'text-neutral-500'}`}>
                                                        {h.data_hora ? formatarQuandoCurto(h.data_hora) : '—'} · {h.profissionais?.nome || 'Profissional'} · {rotuloStatus(h.status)}
                                                    </span>
                                                </span>
                                                {valor > 0 && <span className="shrink-0 text-sm font-semibold sm:hidden">{formatarMoeda(valor)}</span>}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                        <div className="min-w-0">
                            <h3 className="mb-3 text-base font-semibold text-neutral-900">Linha do tempo</h3>
                            {marcos.length === 0 ? (
                                <p className="py-8 text-center text-sm text-neutral-400">Nenhum evento registrado.</p>
                            ) : (
                                // A caixa com rolagem própria só existe no computador; no celular a linha do tempo segue a rolagem da página.
                                <div className="relative pl-4 lg:max-h-[32rem] lg:overflow-y-auto">
                                    <div className="absolute bottom-2 left-[7px] top-2 w-px bg-neutral-200" />
                                    {marcos.map((marco) => {
                                        const ativo = !!historicoSel && marco.ref === String(historicoSel);
                                        return (
                                            <div key={marco.id} id={marco.ancora ? `linha-${marco.ancora}` : undefined} className="relative pb-4 pl-5">
                                                <span className={`absolute left-0 top-1.5 h-3.5 w-3.5 rounded-full border-2 border-white ${ativo ? 'bg-neutral-900' : 'bg-neutral-300'}`} />
                                                <div className={`rounded-xl border px-4 py-3 ${ativo ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white'}`}>
                                                    <div className="flex items-baseline justify-between gap-3">
                                                        <span className="text-sm font-semibold">{marco.titulo}</span>
                                                        {marco.valor ? <span className="shrink-0 text-sm font-semibold">{formatarMoeda(marco.valor)}</span> : null}
                                                    </div>
                                                    <p className={`mt-1 text-xs ${ativo ? 'text-white/70' : 'text-neutral-500'}`}>{marco.quando ? formatarQuando(marco.quando) : ''}</p>
                                                    <p className={`mt-1 text-xs ${ativo ? 'text-white/90' : 'text-neutral-700'}`}>{marco.detalhe}</p>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                        </div>
                    </div>
                    );
                })()}
                </>)}

            </div>
        </div>

        {tratamentoAberto && !loading && (
            <ModalTratamento
                key={tratamentoAberto.original?.id ?? 'novo'}
                pacienteId={id}
                clinicaId={clinicaId}
                original={tratamentoAberto.original}
                dentesIniciais={tratamentoAberto.dentes}
                marcacoes={marcacoesOdonto}
                cobradoPor={cobradoPor(tratamentoAberto.original)}
                onFechar={() => setTratamentoAberto(null)}
                onSalvo={(r) => { void aoSalvarTratamento(r); }}
                aoMudarFora={relerListas}
            />
        )}

        {pontoHof && (
            <ModalPontoHof
                ponto={pontoHof}
                tipos={HOF_TIPOS}
                onFechar={() => setPontoHof(null)}
                onSalvar={(mudancas) => mudarMarcacoesHof((prev) => prev.map((m) => (m.id === pontoHof.id ? { ...m, ...mudancas } : m)))}
            />
        )}

        {/* MODAL PROTOCOLOS HOF */}
        <Modal open={modalProtocolo} onClose={() => setModalProtocolo(false)} maxWidth="lg" hideCloseButton panelClassName="flex max-h-[80vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
                    <div className="shrink-0 px-5 pb-4 pt-5">
                    <div className="mb-4 flex items-center justify-between">
                        <h3 className="text-base font-semibold text-neutral-900">Protocolos</h3>
                        <button type="button" onClick={() => setModalProtocolo(false)} className={botaoFecharModal} aria-label="Fechar"><X size={16}/></button>
                    </div>
                    <p className="text-xs text-neutral-500">Aplica os pontos na sessão escolhida. Para mudar a dose ou o produto depois, use o lápis do ponto em Histórico de sessões.</p>
                    </div>
                    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-5">
                        {HOF_PROTOCOLOS.map((proto, idx) => {
                            const tipos = Array.from(new Set(proto.pontos.map(p => p.tipo)));
                            return (
                                <button key={idx} type="button" onClick={() => aplicarProtocolo(idx)} className="group w-full rounded-md border border-neutral-200 p-3 text-left hover:bg-neutral-50">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-2">
                                            <div className="flex shrink-0 -space-x-1">
                                                {tipos.map(t => <span key={t} className="w-4 h-4 rounded-full border-2 border-white shadow-sm" style={{ background: hofTipoInfo(t).color }}/>)}
                                            </div>
                                            <span className="min-w-0 break-words text-sm font-medium text-neutral-900">{proto.nome}</span>
                                        </div>
                                        <span className="shrink-0 text-xs text-neutral-400">{proto.pontos.length} pontos</span>
                                    </div>
                                    <div className="mt-2 flex flex-wrap gap-x-3 text-[11px] text-neutral-500">
                                        {tipos.map(t => {
                                            const ti = hofTipoInfo(t);
                                            const pontosT = proto.pontos.filter(p => p.tipo === t);
                                            const dose = pontosT.reduce((s, p) => s + lerDose(p.dosagem), 0);
                                            return <span key={t} style={{ color: ti.color }}>{ti.label}: {escreverDose(dose)} {ti.unidadePadrao}</span>;
                                        })}
                                    </div>
                                </button>
                            );
                        })}
                    </div>
        </Modal>

        {emitir && !loading && daClinica && (
            <ModalEmitirDocumento
                pacienteId={id}
                clinicaId={clinicaId}
                quem={meuNome}
                paciente={{ nome: form.nome || '', cpf: form.cpf || '' }}
                contexto={contextoDocumento()}
                cabecalho={cabecalho}
                modelos={daClinica.modelosDocumentos}
                alertas={alertas}
                mencoes={mencoes}
                conferencia={conferencia}
                onConferirDeNovo={conferirAlergias}
                alergiasQueChegaram={alergiasQueChegaram}
                partida={emitir.partida}
                onFechar={() => setEmitir(null)}
                onEmitido={(doc) => setDocumentos((atuais) => [doc, ...atuais])}
            />
        )}
        {cancelandoDoc && (
            <ModalMotivo
                titulo="Cancelar documento"
                assunto={`${cancelandoDoc.emitido?.titulo || cancelandoDoc.nome} · ${dataHora(cancelandoDoc.emitido?.emitido_em)}`}
                explicacao="A cópia continua em Documentos, riscada, com seu nome e o motivo. Não dá para desfazer."
                exemplo="Ex.: dose errada, emitido de novo."
                confirmar="Cancelar documento"
                falha="Não foi possível cancelar agora. Confira a internet e tente de novo."
                onConfirmar={async (motivo) => {
                    const novo = await cancelarDocumento(cancelandoDoc.id, motivo, meuNome);
                    setDocumentos((atuais) => atuais.map((d) => (d.id === novo.id ? novo : d)));
                }}
                onFalhou={relerListas}
                onClose={() => setCancelandoDoc(null)}
            />
        )}
        <ModalConcluirAtendimento
            agendamentoId={concluirConsulta}
            onClose={() => setConcluirConsulta(null)}
            onConcluido={(mensagem) => { setConcluirConsulta(null); void recarregarDinheiro(); showAlert(mensagem, { type: 'success' }); }}
        />
        <ModalNovoAgendamento
            open={agendar !== null}
            onClose={() => setAgendar(null)}
            pacienteId={id}
            pacienteNome={form.nome || ''}
            clinicaId={clinicaId ? String(clinicaId) : ''}
            profissionalId={agendar?.profissionalId}
            procedimento={agendar?.procedimento || ''}
            observacoes={agendar?.observacoes || ''}
            data={agendar?.data}
            tratamentoId={agendar?.tratamentoId}
            valor={agendar?.valor}
            onSaved={() => { void recarregarDinheiro(); showAlert('Agendamento salvo na agenda.', { type: 'success' }); }}
        />
        <Modal open={!!docAberto} onClose={fecharDocumento} maxWidth="4xl" hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-4 py-3">
                <h3 className="min-w-0 truncate text-base font-semibold text-neutral-900">{docAberto?.nome}</h3>
                <button type="button" onClick={fecharDocumento} className={botaoFecharModal} aria-label="Fechar"><X size={16}/></button>
            </div>
            <div className="max-h-[75vh] min-h-0 overflow-auto bg-neutral-50 p-3">
                {docAberto?.isImg ? (
                    <img src={docAberto.url} alt={docAberto.nome} className="mx-auto max-h-[70vh] w-auto max-w-full rounded-md" />
                ) : docAberto?.isPdf ? (
                    <iframe title={docAberto.nome} src={docAberto.url} className="h-[70vh] w-full rounded-md bg-white" />
                ) : docAberto ? (
                    <div className="flex flex-col items-center gap-3 py-10 text-sm text-neutral-600">
                        <FileText size={28} />
                        <p>Este arquivo abre pelo download, sem sair do sistema.</p>
                        <a href={docAberto.url} download={docAberto.nome} className="inline-flex h-10 items-center rounded-md bg-neutral-900 px-3 text-sm font-medium text-white sm:h-9">Baixar</a>
                    </div>
                ) : null}
            </div>
        </Modal>

    </div>
  );
}