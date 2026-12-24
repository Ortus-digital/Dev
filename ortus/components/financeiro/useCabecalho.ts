'use client';

import { useLeitura } from '@/components/financeiro/useLeitura';
import { montarCabecalho } from '@/lib/cabecalhoClinica';
import { carregarConfigComErro } from '@/lib/configClinica';
import { CONFIG_KEYS } from '@/lib/configKeys';
import { dados as tabelas } from '@/lib/local/consulta';

/**
 * Nome, CNPJ, linhas, logo e rodapé que saem nos impressos da clínica (Configurações > Geral), lidos quando a tela abre:
 * lidos no toque em Imprimir, o navegador trataria a janela como pop-up e bloquearia. Sem clínica, não lê nada.
 */
export function useCabecalho(clinicaId: number | null) {
  return useLeitura(clinicaId ? String(clinicaId) : '', async () => {
    const [clinica, preferencias] = await Promise.all([
      tabelas.from('clinicas').select('*').eq('id', clinicaId).maybeSingle(),
      carregarConfigComErro<Record<string, unknown> | null>(Number(clinicaId), CONFIG_KEYS.preferencias, null),
    ]);
    if (clinica.error) throw clinica.error;
    return montarCabecalho(clinica.data as Record<string, unknown> | null, preferencias);
  }, 'Não foi possível ler os dados da clínica para o impresso.');
}
