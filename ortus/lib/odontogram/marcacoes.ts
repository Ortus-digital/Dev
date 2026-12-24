import { FACE_LABELS, ODONTO_TOOLS } from '@/lib/odontogram/constants';
import type { LegacyToothState, OdontoFace, OdontoFaceStatus } from '@/lib/odontogram/types';
import { semAcento } from '@/lib/textoBusca';

export type MarcacaoDente = {
  num: number;
  cond: string;
  /** Coroa ou implante que já está na boca: a marcação fica, sem nada para tratar. */
  feito: boolean;
  faces: Array<{ face: OdontoFace; status: OdontoFaceStatus }>;
  precisaTratamento: boolean;
  sugestao: string | null;
  resumo: string;
};

const FACE_STATUS_LABEL: Record<string, string> = {
  higido: 'hígido',
  carie: 'cárie',
  restaurado: 'restauração',
  tratado: 'tratado',
};

const FEITO_LABEL: Record<string, string> = { coroa: 'Coroa feita', implante: 'Implante feito' };

/** Condição que começa por fazer e termina feita. Extração feita é outra coisa: o dente vira ausente. */
export const condicaoQueSeFaz = (cond: string | undefined): cond is 'coroa' | 'implante' => cond === 'coroa' || cond === 'implante';

/** A coroa ou o implante deste dente já está na boca: concluído aqui, ou o paciente já chegou com ele. */
export const jaFeito = (st: LegacyToothState | undefined): boolean => condicaoQueSeFaz(st?.cond) && st?.faces?.feito === st?.cond;

export function labelCondicao(key: string, feito = false): string {
  return (feito && FEITO_LABEL[key]) || ODONTO_TOOLS.find((t) => t.key === key)?.label || key;
}

/** As faces marcadas. `feito` mora junto delas no que é gravado, e não é face. */
export function facesMarcadas(st: LegacyToothState): Array<[OdontoFace, OdontoFaceStatus]> {
  return (Object.entries(st.faces || {}) as Array<[string, OdontoFaceStatus]>)
    .filter((par): par is [OdontoFace, OdontoFaceStatus] => par[0] !== 'feito' && Boolean(par[1]) && par[1] !== 'higido');
}

const temCarie = (st: LegacyToothState) => facesMarcadas(st).some(([, v]) => v === 'carie');

export function dentePrecisaTratamento(st: LegacyToothState): boolean {
  return st.cond === 'extracao' || (condicaoQueSeFaz(st.cond) && !jaFeito(st)) || temCarie(st);
}

export function sugestaoProcedimento(st: LegacyToothState): string | null {
  if (st.cond === 'extracao') return 'Extração';
  if (condicaoQueSeFaz(st.cond) && !jaFeito(st)) return labelCondicao(st.cond);
  return temCarie(st) ? 'Restauração' : null;
}

/** Passos que vêm antes ou depois da peça pronta: não terminam a coroa nem o implante. */
const SO_UMA_ETAPA = /provisori|molda|preparo|remocao|enxerto|avaliacao|planejamento|exame|radiograf|tomograf|consulta|ajuste|manutencao/;

/**
 * O procedimento é a própria coroa ou o próprio implante? Canal num dente marcado com coroa não é: a coroa continua por
 * fazer. Serve só para a escolha que já vem na tela; quem confirma é a pessoa.
 */
export function procedimentoFaz(procedimento: string, cond: string): boolean {
  const nome = semAcento(procedimento);
  if (SO_UMA_ETAPA.test(nome)) return false;
  if (cond === 'coroa') return /coroa|metalocer|protese (fixa|unitaria)/.test(nome);
  return cond === 'implante' && /implant/.test(nome);
}

export function resumoMarcacao(st: LegacyToothState): string {
  const partes: string[] = [];
  if (st.cond && st.cond !== 'normal') partes.push(labelCondicao(st.cond, jaFeito(st)));
  const faces = facesMarcadas(st)
    .map(([f, v]) => `${FACE_LABELS[f as OdontoFace] || f}: ${FACE_STATUS_LABEL[v as string] || v}`);
  if (faces.length) partes.push(faces.join(', '));
  return partes.join(' · ') || 'Marcado';
}

export function listarMarcacoesOdontograma(
  odontograma: Record<string, LegacyToothState>,
): MarcacaoDente[] {
  return Object.entries(odontograma)
    .map(([id, st]) => {
      const num = Number(id);
      return {
        num,
        cond: st.cond || 'normal',
        feito: jaFeito(st),
        faces: facesMarcadas(st).map(([face, status]) => ({ face, status })),
        precisaTratamento: dentePrecisaTratamento(st),
        sugestao: sugestaoProcedimento(st),
        resumo: resumoMarcacao(st),
      };
    })
    .filter((m) => Number.isFinite(m.num) && (m.cond !== 'normal' || m.faces.length > 0))
    .sort((a, b) => a.num - b.num);
}

export function sugestaoUnica(marcacoes: MarcacaoDente[]): string {
  const sugestoes = [...new Set(marcacoes.map((m) => m.sugestao).filter(Boolean))] as string[];
  return sugestoes.length === 1 ? sugestoes[0] : '';
}

const OBS_MARK = '[Odontograma]';

export function blocoObservacaoOdontograma(marcacoes: MarcacaoDente[]): string {
  if (marcacoes.length === 0) return '';
  const linhas = marcacoes.map((m) => `#${m.num} — ${m.resumo}`);
  return `${OBS_MARK}\n${linhas.join('\n')}`;
}

export function parseDentesCampo(valor: string): number[] {
  return (valor || '')
    .split(/[,;\s]+/)
    .map((s) => Number(s.replace(/#/g, '')))
    .filter((n) => Number.isFinite(n) && n > 0);
}

/**
 * O que muda na arcada quando um tratamento é concluído. `dentes`: a cárie vira tratado e a extração vira ausente.
 * `prontos`: a coroa ou o implante fica como feito.
 */
export function aplicarTratamentoNoSnapshot(
  snap: Record<string, LegacyToothState>,
  dentes: number[],
  prontos: number[] = [],
): { next: Record<string, LegacyToothState>; changed: boolean } {
  const next = { ...snap };
  let changed = false;
  for (const n of prontos) {
    const st = next[String(n)];
    if (!st || !condicaoQueSeFaz(st.cond) || jaFeito(st)) continue;
    next[String(n)] = { ...st, faces: { ...(st.faces || {}), feito: st.cond } };
    changed = true;
  }
  for (const n of dentes) {
    const key = String(n);
    const st = next[key];
    if (!st) continue;
    const faces = { ...(st.faces || {}) };
    let local = false;
    if (st.cond === 'extracao') {
      next[key] = { ...st, cond: 'ausente', faces };
      local = true;
    }
    for (const [f, v] of Object.entries(faces)) {
      if (v === 'carie') {
        faces[f as OdontoFace] = 'tratado';
        local = true;
      }
    }
    if (local) {
      next[key] = { ...(next[key] || st), faces };
      changed = true;
    }
  }
  return { next, changed };
}
