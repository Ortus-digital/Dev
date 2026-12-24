import { fusoValido, partesLocais } from '@/lib/fuso';

const doisDigitos = (n: number) => String(n).padStart(2, '0');

/**
 * Que horas são neste aparelho e no fuso gravado na clínica; null quando é a mesma hora, mesmo com outro nome de fuso
 * (Fortaleza e São Paulo). Fuso em branco vale o de Brasília, como no envio dos lembretes.
 */
export function horaForaDoFuso(fuso: string | null | undefined, agora: Date): { aqui: string; naClinica: string } | null {
  const la = partesLocais(agora, fusoValido(fuso));
  const mesma = la.dia === agora.getDate() && la.hora === agora.getHours() && la.minuto === agora.getMinutes();
  if (mesma) return null;
  return {
    aqui: `${doisDigitos(agora.getHours())}:${doisDigitos(agora.getMinutes())}`,
    naClinica: `${doisDigitos(la.hora)}:${doisDigitos(la.minuto)}`,
  };
}
