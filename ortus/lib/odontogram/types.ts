export type OdontoFace = 'V' | 'M' | 'D' | 'L' | 'O';

export type OdontoFaceStatus = 'higido' | 'carie' | 'restaurado' | 'tratado';

/** Condição do dente inteiro (campo `cond` no formato legado). */
export type OdontoToothStatus = 'normal' | 'ausente' | 'coroa' | 'implante' | 'extracao';

export interface OdontoTooth {
  status: OdontoToothStatus;
  faces: Partial<Record<OdontoFace, OdontoFaceStatus>>;
  /** A coroa ou o implante que já está na boca. Só vale enquanto for a condição do dente. */
  feito?: OdontoToothStatus;
}

/**
 * Formato persistido na ficha clínica. `feito` mora dentro de `faces`: quem ainda usa uma versão anterior lê `cond` e
 * regrava `faces` como veio, e assim não desfaz o que foi marcado aqui.
 */
export interface LegacyToothState {
  faces: Partial<Record<OdontoFace, OdontoFaceStatus>> & { feito?: OdontoToothStatus };
  cond: OdontoToothStatus;
}

