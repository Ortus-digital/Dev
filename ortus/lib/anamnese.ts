/** Os modelos de anamnese da clínica: ler e salvar. O formato e os que vêm prontos estão em anamneseModelos.ts. */

import { carregarConfig, salvarConfig } from '@/lib/configClinica';
import { CONFIG_KEYS } from '@/lib/configKeys';
import { MODELOS_PADRAO, type ModeloAnamnese } from '@/lib/anamneseModelos';

export * from '@/lib/anamneseModelos';

const STORAGE_KEY = "ortus_anamnese_modelos";

function carregarModelosLocal(): ModeloAnamnese[] {
  if (typeof window === "undefined") return MODELOS_PADRAO;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as ModeloAnamnese[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {}
  localStorage.setItem(STORAGE_KEY, JSON.stringify(MODELOS_PADRAO));
  return MODELOS_PADRAO;
}

/** @deprecated use carregarModelosAsync */
export function carregarModelos(): ModeloAnamnese[] {
  return carregarModelosLocal();
}

export async function carregarModelosAsync(clinicaId?: string | number | null): Promise<ModeloAnamnese[]> {
  if (clinicaId) {
    // Só o banco da clínica. A cópia do navegador pode ser de outra pessoa ou de outra
    // unidade, e migrá-la gravaria os modelos de uma clínica na outra.
    const remoto = await carregarConfig<ModeloAnamnese[]>(
      clinicaId,
      CONFIG_KEYS.anamnese_modelos,
      undefined,
      MODELOS_PADRAO,
    );
    return Array.isArray(remoto) && remoto.length ? remoto : MODELOS_PADRAO;
  }
  return carregarModelosLocal();
}

/** @deprecated use salvarModelosAsync */
export function salvarModelos(modelos: ModeloAnamnese[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(modelos));
}

export async function salvarModelosAsync(clinicaId: string | number, modelos: ModeloAnamnese[]) {
  await salvarConfig(clinicaId, CONFIG_KEYS.anamnese_modelos, modelos);
  // A ficha do paciente ainda lê esta cópia (carregarModelos): só muda depois que o banco aceitou.
  // Navegador sem espaço ou bloqueado não desfaz o que já está gravado.
  try { salvarModelos(modelos); } catch { /* cópia local é melhor-esforço */ }
}

export function novoIdModelo(): string {
  return "m_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

export function novoIdPergunta(): string {
  return "p_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}
