'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { formatarDataHora, mensagemDeErro } from '@/lib/saas';
import { ErroInline, SkeletonBloco } from './Feedback';
import {
  agruparFalhas,
  estadoDaRotina,
  lerAlerta,
  ROTINAS,
  type Alerta,
  type AlertaLido,
  type EstadoDaRotina,
  type Execucao,
  type Falha,
} from './operacao';

/**
 * Aba "Operação" do painel SaaS: alertas abertos pelo vigia, o que falta
 * completar no servidor, último sinal de cada rotina agendada e falhas do
 * servidor nas últimas 24 horas. Tudo lido com o login do dono (as tabelas só
 * abrem para is_super_admin). É para onde leva o botão do e-mail de alerta.
 */

const TOM: Record<EstadoDaRotina['tom'], string> = {
  bom: 'text-emerald-700',
  espera: 'text-neutral-600',
  ruim: 'text-rose-700',
};
const TITULO = 'border-b border-neutral-100 px-3 py-3 text-base font-semibold text-neutral-900';
const LIMITE_FALHAS = 200;

type Dados = {
  alertas: Alerta[];
  ultimas: Record<string, Execucao | null>;
  falhas: Falha[];
  totalFalhas: number;
};

export default function PainelOperacao({ onAbrirAba }: { onAbrirAba?: (aba: 'assinaturas' | 'integracoes') => void }) {
  const { showAlert } = useCustomAlert();
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [dados, setDados] = useState<Dados | null>(null);
  const [copiado, setCopiado] = useState<string | null>(null);
  const relogio = useRef<number | null>(null);

  const carregar = useCallback(async () => {
    setErro(null);
    try {
      const desde = new Date(Date.now() - 24 * 3_600_000).toISOString();
      const [a, f, ...execucoes] = await Promise.all([
        supabase.from('alertas_operacao').select('chave, parado_desde, avisado_em, detalhe').order('parado_desde', { ascending: false }),
        supabase.from('falhas_servidor').select('origem, criado_em, mensagem, codigo, onde', { count: 'exact' }).gte('criado_em', desde).order('criado_em', { ascending: false }).limit(LIMITE_FALHAS),
        ...ROTINAS.map((r) =>
          supabase.from('rotinas_execucoes').select('rotina, iniciou_em, terminou_em, ok').eq('rotina', r.id).order('iniciou_em', { ascending: false }).limit(1),
        ),
      ]);
      // Uma leitura que falha não vira "Nunca rodou" nem "Nenhum alerta aberto".
      const falhou = [a, f, ...execucoes].find((r) => r.error);
      if (falhou) throw falhou.error;
      const falhas = (f.data || []) as Falha[];
      setDados({
        alertas: (a.data || []) as Alerta[],
        falhas,
        totalFalhas: f.count ?? falhas.length,
        ultimas: Object.fromEntries(ROTINAS.map((r, i) => [r.id, ((execucoes[i].data || []) as Execucao[])[0] ?? null])),
      });
    } catch (falha) {
      setErro(mensagemDeErro(falha, 'Não foi possível carregar a operação.'));
    }
    setCarregando(false);
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => () => { if (relogio.current) window.clearTimeout(relogio.current); }, []);

  async function copiar(id: string, texto: string) {
    try {
      await navigator.clipboard.writeText(texto);
    } catch {
      void showAlert('Não foi possível copiar. Tente de novo.', { type: 'error' });
      return;
    }
    setCopiado(id);
    if (relogio.current) window.clearTimeout(relogio.current);
    relogio.current = window.setTimeout(() => setCopiado(null), 2000);
  }

  function atualizar() {
    setCarregando(true);
    void carregar();
  }

  const botaoCopiar = (id: string, texto: string) => (
    <button type="button" onClick={() => void copiar(id, texto)} className="inline-flex h-10 items-center gap-1 text-xs font-medium text-neutral-500 hover:text-neutral-900 sm:h-8">
      {copiado === id ? <Check size={13} /> : <Copy size={13} />}
      {copiado === id ? 'Copiado' : 'Copiar detalhe'}
    </button>
  );

  const itemDeAlerta = (alerta: Alerta, lido: AlertaLido) => (
    <li key={alerta.chave} className="px-3 py-2.5 text-xs">
      <p className={`font-medium ${lido.grupo === 'problema' ? 'text-rose-700' : 'text-neutral-900'}`}>{lido.titulo}</p>
      <p className="mt-0.5 leading-relaxed text-neutral-600">{lido.texto}</p>
      <p className="mt-0.5 text-neutral-500">
        Desde {formatarDataHora(alerta.parado_desde)} · {alerta.avisado_em ? `aviso enviado em ${formatarDataHora(alerta.avisado_em)}` : 'aviso por e-mail ainda não saiu'}
      </p>
      <div className="flex flex-wrap items-center gap-x-4">
        {lido.aba && onAbrirAba && (
          <button type="button" onClick={() => onAbrirAba(lido.aba!)} className="inline-flex h-10 items-center text-xs font-medium text-neutral-900 underline underline-offset-2 sm:h-8">
            {lido.aba === 'assinaturas' ? 'Abrir Assinaturas' : 'Abrir Integrações'}
          </button>
        )}
        {alerta.detalhe && botaoCopiar(alerta.chave, `${alerta.chave}\n${alerta.detalhe}`)}
      </div>
    </li>
  );

  const lidos = (dados?.alertas ?? []).map((alerta) => ({ alerta, lido: lerAlerta(alerta) }));
  const problemas = lidos.filter((x) => x.lido.grupo === 'problema');
  const completar = lidos.filter((x) => x.lido.grupo === 'configuracao');
  const vigia = ROTINAS.find((r) => r.id === 'vigia')!;
  const vigiaParado = dados !== null && estadoDaRotina(vigia, dados.ultimas.vigia).tom === 'ruim';
  const falhas = agruparFalhas(dados?.falhas ?? []);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 lg:overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <p className="text-xs text-neutral-500">
          O vigia confere as rotinas, a configuração, as falhas do servidor, o WhatsApp em servidor e a cobrança, e avisa os donos por e-mail. O passo a passo está em docs/OPERACAO.md.
        </p>
        <button
          type="button"
          onClick={atualizar}
          disabled={carregando}
          aria-label="Atualizar operação"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-neutral-500 hover:bg-white"
        >
          <RefreshCw size={15} className={carregando ? 'animate-spin' : ''} />
        </button>
      </div>
      <ErroInline mensagem={erro} />

      {!dados ? (
        carregando ? (
          <SkeletonBloco className="h-40 w-full" />
        ) : (
          <button type="button" onClick={atualizar} className="inline-flex h-10 items-center self-start rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800">
            Tentar de novo
          </button>
        )
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="flex min-h-0 flex-col gap-3 lg:overflow-y-auto">
            <section aria-labelledby="titulo-alertas" className="rounded-xl border border-neutral-200 bg-white">
              <h2 id="titulo-alertas" className={TITULO}>Alertas abertos</h2>
              {vigiaParado && (
                <p className="border-b border-neutral-100 px-3 py-2.5 text-xs text-amber-800">
                  O vigia não deu sinal: pode haver problema sem alerta aqui. Veja a linha dele em Rotinas agendadas.
                </p>
              )}
              {problemas.length === 0 ? (
                <p className={`px-3 py-6 text-center text-sm ${vigiaParado ? 'text-neutral-500' : 'text-emerald-700'}`}>Nenhum alerta aberto.</p>
              ) : (
                <ul className="divide-y divide-neutral-100">{problemas.map((x) => itemDeAlerta(x.alerta, x.lido))}</ul>
              )}
            </section>

            {completar.length > 0 && (
              <section aria-labelledby="titulo-completar" className="rounded-xl border border-neutral-200 bg-white">
                <h2 id="titulo-completar" className={TITULO}>Configuração a completar</h2>
                <p className="px-3 pt-2.5 text-xs text-neutral-500">O Ortus funciona assim, mas falta isto. Cada item some sozinho depois que o vigia passar de novo.</p>
                <ul className="divide-y divide-neutral-100">{completar.map((x) => itemDeAlerta(x.alerta, x.lido))}</ul>
              </section>
            )}

            <section aria-labelledby="titulo-rotinas" className="rounded-xl border border-neutral-200 bg-white">
              <h2 id="titulo-rotinas" className={TITULO}>Rotinas agendadas</h2>
              <ul className="divide-y divide-neutral-100">
                {ROTINAS.map((r) => {
                  const estado = estadoDaRotina(r, dados.ultimas[r.id]);
                  return (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                      <span className="font-medium text-neutral-900">{r.rotulo}</span>
                      <span className={TOM[estado.tom]}>{estado.texto}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>

          <section aria-labelledby="titulo-falhas" className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
            <h2 id="titulo-falhas" className={`shrink-0 ${TITULO}`}>Falhas do servidor nas últimas 24 h</h2>
            {falhas.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-neutral-500">Nenhuma falha registrada.</p>
            ) : (
              <ul className="min-h-0 flex-1 divide-y divide-neutral-100 overflow-y-auto overscroll-contain">
                {falhas.map((g) => (
                  <li key={g.rotulo} className="px-3 py-2.5 text-xs">
                    <p className="flex justify-between gap-2">
                      <span className="font-medium text-neutral-900">{g.rotulo}</span>
                      <span className="tabular-nums text-neutral-500">{g.total}×</span>
                    </p>
                    <p className="mt-0.5 text-neutral-500">Última em {formatarDataHora(g.ultima.criado_em)}</p>
                    {botaoCopiar(`falha:${g.rotulo}`, g.detalhe)}
                  </li>
                ))}
                {dados.totalFalhas > dados.falhas.length && (
                  <li className="px-3 py-2.5 text-xs text-neutral-500">Só as {dados.falhas.length} mais recentes de {dados.totalFalhas}.</li>
                )}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
