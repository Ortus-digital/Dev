import { FUSO_PADRAO, fusoValido, partesLocais } from '@/lib/fuso';

/** Estados fora do horário de Brasília. Os lembretes por e-mail, SMS e WhatsApp dizem a hora pelo fuso da clínica. */
const FUSO_DO_ESTADO: Record<string, string> = {
  AC: 'America/Rio_Branco',
  AM: 'America/Manaus',
  MS: 'America/Manaus',
  MT: 'America/Manaus',
  RO: 'America/Manaus',
  RR: 'America/Manaus',
};

function mesmaHora(a: string, b: string, agora = new Date()): boolean {
  const [x, y] = [a, b].map((fuso) => { const p = partesLocais(agora, fusoValido(fuso)); return `${p.dia} ${p.hora}:${p.minuto}`; });
  return x === y;
}

/**
 * O fuso da clínica depois de preencher o estado, pelo CEP ou à mão. Fica como está quando já marca a hora certa
 * (Recife e São Paulo são a mesma) e quando a pessoa escolheu outro sem mudar de estado: o oeste do Amazonas, por
 * exemplo, segue o Acre.
 */
export function fusoDoEstado(uf: string, atual: string, ufDeAntes: string): string {
  const certo = FUSO_DO_ESTADO[uf] || FUSO_PADRAO;
  if (!uf || mesmaHora(atual, certo)) return atual;
  if (uf === ufDeAntes && atual !== FUSO_PADRAO) return atual;
  return certo;
}
