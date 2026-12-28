'use client';

/**
 * Configurações > Comunicação: liga e desliga o lembrete automático de cada
 * canal. Ligado = o modelo do lembrete existe e está ativo (lib/lembretesModelo.ts),
 * a mesma regra que o servidor usa na hora de enviar.
 */
import { useEffect, useState } from 'react';
import Switch from '@/components/ui/Switch';
import { chamarApi } from '@/lib/apiAutenticada';
import type { TemplateComunicacao } from '@/lib/configDefaults';
import { modeloDoLembrete, type CanalLembrete } from '@/lib/lembretesModelo';

/** Por quais canais o servidor consegue mandar. null = ainda não se sabe (ou o aplicativo está sem internet). */
type Canais = { email: boolean | null; sms: boolean | null };

const LINHAS: Array<{ canal: CanalLembrete; rotulo: string; quem: string }> = [
  { canal: 'email', rotulo: 'E-mail', quem: 'Para quem tem e-mail no cadastro.' },
  { canal: 'sms', rotulo: 'SMS', quem: 'Para quem tem celular no cadastro.' },
];

export default function CartaoLembretes({ modelos, somenteLeitura, onMudar }: {
  modelos: TemplateComunicacao[];
  somenteLeitura: boolean;
  onMudar: (canal: CanalLembrete, ligado: boolean) => void;
}) {
  const [canais, setCanais] = useState<Canais>({ email: null, sms: null });

  useEffect(() => {
    let vivo = true;
    void (async () => {
      const r = await chamarApi<Canais>('/api/lembretes/canais');
      if (vivo && r.ok) setCanais(r.dados);
    })();
    return () => { vivo = false; };
  }, []);

  return (
    <div className="mb-3 shrink-0 rounded-xl border border-neutral-200 bg-[#f8f8f6] p-3">
      <h3 className="text-sm font-semibold text-neutral-900">Lembrete automático da consulta</h3>
      <p className="mt-0.5 text-xs text-neutral-500">
        Sai na véspera, a partir das 10h, para as consultas marcadas para o dia seguinte. Consulta remarcada recebe outro. O do WhatsApp fica em WhatsApp &gt; Automáticas.
      </p>
      <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {LINHAS.map(({ canal, rotulo, quem }) => (
          <div key={canal} className="flex rounded-md border border-neutral-200 bg-white">
            <Switch
              checked={modeloDoLembrete(modelos, canal) !== null}
              onChange={(ligado) => onMudar(canal, ligado)}
              disabled={somenteLeitura}
              className="min-h-[44px] w-full justify-between px-3 py-2"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium text-neutral-800">{rotulo}</span>
                <span className="block text-xs text-neutral-500">
                  {canais[canal] === false ? 'O Ortus ainda não envia por este canal. Fale com o suporte.' : quem}
                </span>
              </span>
            </Switch>
          </div>
        ))}
      </div>
    </div>
  );
}
