'use client';

import { useEffect, useState } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { juntarTentativas, type EnvioGravado } from '@/lib/whatsappEnvios';

const DIA = 86_400_000;
const CHAVE_VISTAS = 'ortus:whatsapp:falhas-vistas:v1';

/** Aba em que cada tipo de falha aparece. */
type Onde = 'historico' | 'agendadas';
type Estado = { clinicaId: string; horas: Record<Onde, number[]>; vistas: Record<Onde, number> };
const NADA: Estado = { clinicaId: '', horas: { historico: [], agendadas: [] }, vistas: { historico: 0, agendadas: 0 } };

/** A hora da última falha já vista neste navegador, por aba. Só a hora: nada de paciente fica guardado. */
function lerVistas(clinicaId: string): Record<Onde, number> {
  try {
    const guardadas = JSON.parse(localStorage.getItem(`${CHAVE_VISTAS}:${clinicaId}`) || '{}') as Partial<Record<Onde, unknown>>;
    return { historico: Number(guardadas.historico) || 0, agendadas: Number(guardadas.agendadas) || 0 };
  } catch {
    return NADA.vistas;
  }
}

/**
 * Quantas mensagens não saíram nas últimas 24 horas, depois de todas as tentativas. A tela avisa em
 * qualquer aba: ninguém abre o Histórico para procurar o que não sabe que falhou. Abrir a aba em que
 * elas estão apaga o aviso, até a próxima falha.
 */
export function useNaoSairam(clinicaId: string, aba: string): { automaticas: number; agendadas: number } {
  const [estado, setEstado] = useState(NADA);

  useEffect(() => {
    if (!clinicaId) return;
    let vale = true;
    const contar = async () => {
      const desde = Date.now() - DIA;
      const [envios, agendadas] = await Promise.all([
        // Três horas a mais: a última tentativa de hoje pode ser de uma mensagem que começou ontem.
        tabelas.from('whatsapp_envios')
          .select('id, chave, tipo, status, erro, created_at, updated_at')
          .eq('clinica_id', Number(clinicaId))
          .gte('created_at', new Date(desde - 3 * 3_600_000).toISOString())
          .order('created_at', { ascending: false })
          .limit(1000),
        tabelas.from('whatsapp_agendadas')
          .select('id, updated_at')
          .eq('clinica_id', Number(clinicaId))
          .eq('status', 'falha')
          .gte('updated_at', new Date(desde).toISOString())
          .limit(1000),
      ]);
      // Sem ler não há o que avisar; a própria aba mostra o erro de leitura.
      if (!vale || envios.error || agendadas.error) return;
      const falhas = juntarTentativas((envios.data || []) as EnvioGravado[]).filter((e) => e.situacao === 'falha');
      setEstado({
        clinicaId,
        horas: {
          historico: falhas.map((e) => Date.parse(e.updated_at || e.created_at)).filter((hora) => hora >= desde),
          agendadas: ((agendadas.data || []) as { updated_at: string }[]).map((a) => Date.parse(a.updated_at)),
        },
        vistas: lerVistas(clinicaId),
      });
    };
    void contar();
    const id = window.setInterval(() => { void contar(); }, 120_000);
    return () => {
      vale = false;
      window.clearInterval(id);
    };
  }, [clinicaId]);

  useEffect(() => {
    if (estado.clinicaId !== clinicaId || (aba !== 'historico' && aba !== 'agendadas')) return;
    // A hora é a da falha, não a deste computador: relógio errado não esconde uma falha nova.
    const ultima = Math.max(0, ...estado.horas[aba]);
    if (ultima <= estado.vistas[aba]) return;
    const vistas = { ...estado.vistas, [aba]: ultima };
    try {
      localStorage.setItem(`${CHAVE_VISTAS}:${clinicaId}`, JSON.stringify(vistas));
    } catch {
      // Navegador sem espaço ou bloqueado: vale só até recarregar a página.
    }
    setEstado({ ...estado, vistas });
  }, [aba, clinicaId, estado]);

  if (estado.clinicaId !== clinicaId) return { automaticas: 0, agendadas: 0 };
  const novas = (onde: Onde) => estado.horas[onde].filter((hora) => hora > estado.vistas[onde]).length;
  return { automaticas: novas('historico'), agendadas: novas('agendadas') };
}
