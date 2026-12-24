'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CalendarClock, Loader2, Mail, RefreshCw, RotateCcw, ShieldOff } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { chamarApi } from '@/lib/apiAutenticada';
import Switch from '@/components/ui/Switch';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import {
  faturaVencida,
  formatarData,
  formatarDataHora,
  mensagemDeErro,
  moeda,
  motivoLegivel,
  MOTIVO_REVISAR,
  primeiraFatura,
  ROTULO_AVISO_COBRANCA,
  situacaoDoAviso,
  type AssinaturaRedeSaaS,
  type FaturaSaaS,
} from '@/lib/saas';
import { ESTADO_ASSINATURA_META, ESTADO_PAGAMENTO_META, STATUS_PEDIDO_META, mesDaCompetencia, motivoDoPagamento, rotuloMeio } from '@/lib/assinaturas';
import ConferirPagamento from './ConferirPagamento';
import { ErroInline, SkeletonBloco, SucessoInline } from './Feedback';
import { pagamentoPronto, SEM_PAGAMENTO_PRONTO } from './pagamentoPronto';
import { ChipSuave } from './StatusChips';
import TentarAviso from './TentarAviso';

/**
 * A assinatura de uma clínica, na aba Cobrança do painel SaaS.
 *
 * Mostra o estado calculado pelo banco, a próxima cobrança, os pagamentos que
 * o provedor informou e os avisos de cobrança; e faz as ações do dono:
 * cobrança automática, prazo extra, cancelar, reativar e dar um pagamento
 * por conferido. Cada ação passa pelas funções saas_* (exigem dono) e fica
 * em audit_log.
 */

const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';
const TITULO_SECAO = 'text-base font-semibold text-neutral-900';
const BOTAO = 'inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50';

const maisDias = (iso: string, dias: number) => {
  const [a, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
};

function Meta({ meta }: { meta: { rotulo: string; chip: string; ponto: string } }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${meta.chip}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${meta.ponto}`} />
      {meta.rotulo}
    </span>
  );
}

type Props = {
  redeId: string;
  onAtualizar: () => Promise<void>;
  /** Muda quando o resto do painel recarrega (plano salvo, fatura paga): a assinatura relê junto. */
  sinal?: unknown;
  /** Para quem a fatura vai. Lista vazia = ninguém recebe, e a tela avisa antes de ligar a cobrança. */
  destinatarios?: string[];
};

export default function RedeAssinatura({ redeId, onAtualizar, sinal, destinatarios }: Props) {
  const { showConfirm } = useCustomAlert();
  const idCampo = useId();
  const [dados, setDados] = useState<AssinaturaRedeSaaS | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const [prazo, setPrazo] = useState('');
  const [cancelando, setCancelando] = useState(false);
  const [motivoCancelamento, setMotivoCancelamento] = useState('');
  // Erro do formulário de cancelar: aparece junto do formulário, que fica aberto.
  const [erroCancelamento, setErroCancelamento] = useState<string | null>(null);
  const pedido = useRef(0);
  const prazoDoBanco = useRef('');

  /** O campo do prazo só muda quando o prazo guardado mudou: reler a assinatura não apaga a data que está sendo escolhida. */
  const receber = useCallback((lida: AssinaturaRedeSaaS) => {
    setDados(lida);
    const guardado = lida.bloqueio_suspenso_ate || '';
    if (guardado !== prazoDoBanco.current) setPrazo(guardado);
    prazoDoBanco.current = guardado;
  }, []);

  const carregar = useCallback(async () => {
    const meu = ++pedido.current;
    const { data, error } = await supabase.rpc('saas_rede_assinatura', { p_rede: redeId });
    // Resposta atrasada de outra clínica (ou de antes de uma ação) não entra por cima da atual.
    if (meu !== pedido.current) return;
    if (error) setErro(mensagemDeErro(error, 'Não foi possível carregar a assinatura.'));
    else {
      setErro(null);
      receber(data as AssinaturaRedeSaaS);
    }
    setCarregando(false);
  }, [redeId, receber]);

  useEffect(() => {
    setCarregando(true);
    setDados(null);
    setErro(null);
    setSucesso(null);
    setPrazo('');
    prazoDoBanco.current = '';
    void carregar();
  }, [carregar]);

  const sinalLido = useRef(sinal);
  useEffect(() => {
    if (sinalLido.current === sinal) return;
    sinalLido.current = sinal;
    void carregar();
  }, [sinal, carregar]);

  /** Devolve se deu certo: quem chama só fecha o formulário (e limpa o texto) no sucesso. */
  async function executar(
    id: string,
    fn: () => Promise<{ error: unknown; data?: unknown }>,
    ok: string,
    mostrarErro: (mensagem: string) => void = setErro,
  ): Promise<boolean> {
    setOcupado(id);
    setErro(null);
    setSucesso(null);
    const { error, data } = await fn();
    if (error) mostrarErro(mensagemDeErro(error, 'Não foi possível concluir.'));
    else {
      if (data && typeof data === 'object' && 'estado' in (data as object)) {
        pedido.current += 1;
        receber(data as AssinaturaRedeSaaS);
      } else await carregar();
      setSucesso(ok);
      await onAtualizar();
    }
    setOcupado(null);
    return !error;
  }

  /**
   * O que a clínica passa a dever quando a cobrança automática volta a valer: o mês e o vencimento da primeira
   * fatura e o que já estava vencido. null = não deu para saber, e aí nada é ligado; o erro fica na tela.
   */
  async function oQueSeraCobrado(antesDe: 'ligar' | 'reativar'): Promise<string | null> {
    if (!dados) return null;
    const { data, error } = await supabase.rpc('saas_rede_faturas', { p_rede: redeId });
    if (error) {
      setErro(mensagemDeErro(error, 'Não foi possível conferir as faturas desta clínica. Tente de novo.'));
      return null;
    }
    const faturas = (data || []) as unknown as FaturaSaaS[];
    const primeira = primeiraFatura(faturas, dados.dia_vencimento, dados.hoje);
    const vencidas = faturas.filter(faturaVencida).length;
    return [
      primeira && `A primeira fatura é a de ${mesDaCompetencia(primeira.competencia)} e vence em ${formatarData(primeira.vencimento)}. Se esse mês já foi pago, volte e lance a fatura dele como paga, em Faturas, antes de ${antesDe}.`,
      vencidas > 0 && `${vencidas === 1 ? 'Há uma fatura vencida: o atraso dela conta' : `Há ${vencidas} faturas vencidas: o atraso delas conta`} a partir de hoje, a clínica é avisada por e-mail e, sem pagar, entra em modo de consulta em ${dados.tolerancia_dias + 1} dias.`,
    ].filter(Boolean).join('\n\n');
  }

  async function alternarCobranca(ligar: boolean) {
    if (!dados || ocupado !== null) return;
    setSucesso(null);
    setErro(null);
    if (ligar && !(dados.valor_centavos > 0)) {
      setErro('Defina o valor mensal em Plano e valor antes de ligar a cobrança automática.');
      return;
    }
    let avisos = '';
    if (ligar) {
      setOcupado('cobranca');
      const [cobrado, pronto] = await Promise.all([oQueSeraCobrado('ligar'), pagamentoPronto()]);
      setOcupado(null);
      if (cobrado === null) return;
      avisos += `\n\n${cobrado}`;
      if (pronto === false) avisos += `\n\n${SEM_PAGAMENTO_PRONTO}`;
      if (destinatarios?.length === 0) avisos += '\n\nNinguém recebe a fatura: ponha o e-mail do contato em Cadastro.';
    }
    const confirmado = await showConfirm(
      ligar
        ? `Com a cobrança automática a fatura de cada mês nasce sozinha (${moeda(dados.valor_centavos)}, vencimento dia ${dados.dia_vencimento}), vai por e-mail com o link de pagamento e, com mais de ${dados.tolerancia_dias} dias de atraso, a clínica entra em modo de consulta.${avisos}`
        : 'Sem a cobrança automática a clínica não recebe fatura nova nem entra em modo de consulta por atraso. As faturas passam a ser lançadas à mão nesta tela.',
      { title: ligar ? 'Ligar cobrança automática?' : 'Desligar cobrança automática?', confirmLabel: ligar ? 'Ligar' : 'Desligar', cancelLabel: 'Voltar', type: 'warning' },
    );
    if (!confirmado) return;
    await executar('cobranca', async () => supabase.rpc('saas_assinatura_cobranca', { p_rede: redeId, p_automatica: ligar }),
      ligar ? 'Cobrança automática ligada.' : 'Cobrança automática desligada.');
  }

  async function salvarPrazo(limpar = false) {
    const deu = await executar('prazo', async () => supabase.rpc('saas_assinatura_prazo', { p_rede: redeId, p_ate: limpar ? null : prazo || null }),
      limpar ? 'Prazo extra removido.' : 'Prazo extra salvo.');
    // Removido: o campo esvazia junto, senão "Dar prazo" reaplicaria a data que acabou de sair.
    if (deu && limpar) setPrazo('');
  }

  async function cancelar() {
    setErroCancelamento(null);
    if (!motivoCancelamento.trim()) {
      setErroCancelamento('Informe o motivo do cancelamento.');
      return;
    }
    const confirmado = await showConfirm(
      'A clínica entra em modo de consulta agora (a equipe lê, não grava) e para de receber fatura. Nenhum dado é apagado; dá para reativar depois.',
      { title: 'Cancelar a assinatura?', confirmLabel: 'Cancelar assinatura', cancelLabel: 'Voltar', type: 'error' },
    );
    if (!confirmado) return;
    const deu = await executar('cancelar', async () => supabase.rpc('saas_assinatura_cancelar', { p_rede: redeId, p_motivo: motivoCancelamento }),
      'Assinatura cancelada.', setErroCancelamento);
    if (!deu) return;
    setCancelando(false);
    setMotivoCancelamento('');
  }

  async function reativar() {
    if (!dados || ocupado !== null) return;
    setSucesso(null);
    setErro(null);
    // Com a cobrança automática ligada a rotina volta a criar fatura: quem reativa sabe antes de qual mês.
    if (dados.cobranca_automatica) {
      setOcupado('reativar');
      const cobrado = await oQueSeraCobrado('reativar');
      setOcupado(null);
      if (cobrado === null) return;
      const confirmado = await showConfirm(`A clínica volta a gravar agora, e a cobrança automática continua ligada.\n\n${cobrado}`, {
        title: 'Reativar a assinatura?', confirmLabel: 'Reativar', cancelLabel: 'Voltar', type: 'warning',
      });
      if (!confirmado) return;
    }
    await executar('reativar', async () => supabase.rpc('saas_assinatura_reativar', { p_rede: redeId }), 'Assinatura reativada.');
  }

  async function doServidor(id: string, corpo: Record<string, unknown>, ok: string) {
    setOcupado(id);
    setErro(null);
    setSucesso(null);
    const r = await chamarApi('/api/super-admin/assinaturas', { metodo: 'POST', corpo });
    if (!r.ok) setErro(motivoLegivel(r.dados.error) || 'Não foi possível concluir.');
    else {
      setSucesso(ok);
      await carregar();
      await onAtualizar();
    }
    setOcupado(null);
  }

  if (carregando) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <SkeletonBloco className="h-24 w-full" />
        <SkeletonBloco className="h-40 w-full" />
      </div>
    );
  }
  if (!dados) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErroInline mensagem={erro || 'Não foi possível carregar a assinatura.'} className="w-full" />
        <button type="button" onClick={() => { setCarregando(true); void carregar(); }} className={BOTAO}>Tentar de novo</button>
      </div>
    );
  }

  const cancelada = Boolean(dados.cancelada_em);
  // Suspensa (clínica desligada em Cadastro) volta pelo mesmo botão: a função do banco resolve os dois casos.
  const parada = cancelada || dados.estado === 'suspensa';
  const meta = ESTADO_ASSINATURA_META[dados.estado];

  return (
    <div className="flex flex-col gap-4">
      <ErroInline mensagem={erro} />
      <SucessoInline mensagem={sucesso} />

      <section aria-label="Situação" className="rounded-xl border border-neutral-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-neutral-900">
              {dados.plano_nome || dados.plano || 'Sem plano'} · {moeda(dados.valor_centavos)}/mês
            </p>
            <p className="mt-0.5 text-xs text-neutral-500">
              Vencimento dia {dados.dia_vencimento}
              {dados.inicio ? ` · cliente desde ${formatarData(dados.inicio)}` : ''}
            </p>
          </div>
          <Meta meta={meta} />
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-neutral-500">Próxima cobrança</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-neutral-900">{formatarData(dados.proxima_cobranca)}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Em atraso desde</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-neutral-900">{formatarData(dados.divida_desde)}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Modo de consulta em</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-neutral-900">
              {dados.estado === 'bloqueada' ? `desde ${formatarData(dados.bloqueada_em)}` : formatarData(dados.bloqueio_em)}
            </dd>
          </div>
          <div>
            <dt className="text-neutral-500">Prazo extra até</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-neutral-900">{formatarData(dados.bloqueio_suspenso_ate)}</dd>
          </div>
        </dl>
        {cancelada && (
          <p className="mt-3 rounded-lg bg-neutral-100 px-3 py-2 text-xs text-neutral-700">
            Cancelada em {formatarDataHora(dados.cancelada_em)}{dados.cancelamento_motivo ? `. Motivo: ${dados.cancelamento_motivo}` : ''}
          </p>
        )}
        {!cancelada && parada && (
          <p className="mt-3 rounded-lg bg-neutral-100 px-3 py-2 text-xs text-neutral-700">
            Suspensa: a clínica está desligada em Cadastro. A equipe entra e lê, mas nada é gravado.
          </p>
        )}
      </section>

      <section aria-label="Cobrança" className="flex flex-col gap-3">
        <h3 className={TITULO_SECAO}>Cobrança</h3>
        <Switch
          checked={dados.cobranca_automatica}
          onChange={(valor) => void alternarCobranca(valor)}
          disabled={ocupado !== null || parada}
          className="w-full justify-between rounded-lg border border-neutral-200 bg-white px-3 py-2.5"
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium text-neutral-900">Cobrança automática</span>
            <span className="mt-0.5 block text-[11px] text-neutral-500">
              Fatura do mês 5 dias antes do vencimento, e-mail com o link de pagamento e modo de consulta depois de {dados.tolerancia_dias} dias de atraso.
            </span>
          </span>
        </Switch>

        {/* Sem cobrança automática ninguém entra em modo de consulta por atraso: não há prazo a dar. */}
        {(dados.cobranca_automatica || dados.bloqueio_suspenso_ate) && (
          <div className="rounded-lg border border-neutral-200 bg-white p-3">
            <label htmlFor={`${idCampo}-prazo`} className={ROTULO}>
              Prazo extra antes do modo de consulta
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id={`${idCampo}-prazo`}
                type="date"
                value={prazo}
                min={dados.hoje}
                max={maisDias(dados.hoje, 60)}
                onChange={(e) => setPrazo(e.target.value)}
                className="h-10 min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-3 text-sm"
              />
              <button type="button" onClick={() => void salvarPrazo()} disabled={!prazo || ocupado !== null} className={BOTAO}>
                {ocupado === 'prazo' ? <Loader2 size={14} className="animate-spin" /> : <CalendarClock size={14} />}
                Dar prazo
              </button>
              {dados.bloqueio_suspenso_ate && (
                <button type="button" onClick={() => void salvarPrazo(true)} disabled={ocupado !== null} className={BOTAO}>
                  Remover
                </button>
              )}
            </div>
            <p className="mt-1.5 text-[11px] text-neutral-500">Até 60 dias. A dívida continua; só o modo de consulta espera.</p>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {parada ? (
            <button type="button" onClick={() => void reativar()} disabled={ocupado !== null} className={BOTAO}>
              {ocupado === 'reativar' ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
              Reativar assinatura
            </button>
          ) : cancelando ? (
            <div className="flex w-full flex-col gap-2 rounded-lg border border-rose-200 bg-rose-50/40 p-3">
              <label htmlFor={`${idCampo}-motivo`} className={ROTULO}>
                Motivo do cancelamento <span className="text-red-500">*</span>
              </label>
              <input
                id={`${idCampo}-motivo`}
                value={motivoCancelamento}
                onChange={(e) => setMotivoCancelamento(e.target.value)}
                maxLength={300}
                placeholder="Fica registrado na auditoria"
                className="h-10 rounded-md border border-neutral-200 bg-white px-3 text-sm"
              />
              <ErroInline mensagem={erroCancelamento} />
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void cancelar()} disabled={ocupado !== null} className={`${BOTAO} text-rose-700 hover:bg-rose-50`}>
                  {ocupado === 'cancelar' ? <Loader2 size={14} className="animate-spin" /> : <ShieldOff size={14} />}
                  Confirmar cancelamento
                </button>
                <button type="button" onClick={() => { setCancelando(false); setMotivoCancelamento(''); setErroCancelamento(null); }} disabled={ocupado !== null} className={BOTAO}>
                  Voltar
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setCancelando(true)} disabled={ocupado !== null} className={`${BOTAO} text-rose-700 hover:bg-rose-50`}>
              <ShieldOff size={14} />
              Cancelar assinatura
            </button>
          )}
        </div>
      </section>

      {dados.pedido && (
        <section aria-label="Compra de origem" className="flex flex-col gap-2">
          <h3 className={TITULO_SECAO}>Compra pela página</h3>
          <div className="rounded-xl border border-neutral-200 bg-white p-3 text-xs text-neutral-600">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-neutral-900">{dados.pedido.responsavel_nome} · {dados.pedido.email}</span>
              <Meta meta={STATUS_PEDIDO_META[dados.pedido.status]} />
            </div>
            <p className="mt-1.5">
              {dados.pedido.plano_nome} · {moeda(dados.pedido.valor_centavos)} · comprado em {formatarDataHora(dados.pedido.criado_em)}
              {dados.pedido.pagamento_meio ? ` · ${rotuloMeio(dados.pedido.pagamento_meio)}` : ''}
            </p>
            <p className="mt-1">
              Link de acesso:{' '}
              {dados.pedido.email_acesso_em
                ? `enviado em ${formatarDataHora(dados.pedido.email_acesso_em)}`
                : dados.pedido.email_acesso_erro
                  ? `não saiu: ${motivoLegivel(dados.pedido.email_acesso_erro) || 'motivo desconhecido'}`
                  : 'ainda não enviado'}
            </p>
            {dados.pedido.status === 'provisionado' && (
              <button
                type="button"
                onClick={() => void doServidor('reenviar', { acao: 'reenviar_acesso', pedido: dados.pedido?.id }, 'Link de acesso reenviado.')}
                disabled={ocupado !== null}
                className={`${BOTAO} mt-2`}
              >
                {ocupado === 'reenviar' ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}
                Reenviar link de acesso
              </button>
            )}
          </div>
        </section>
      )}

      <section aria-label="Pagamentos pela internet" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className={TITULO_SECAO}>Pagamentos</h3>
          <button type="button" onClick={() => void carregar()} aria-label="Atualizar pagamentos" className="flex h-10 w-10 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100">
            <RefreshCw size={15} />
          </button>
        </div>
        {dados.pagamentos.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 px-3 py-6 text-center text-xs text-neutral-500">Nenhum pagamento pela internet ainda.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {dados.pagamentos.map((p) => (
              <li key={p.id} className={`rounded-xl border p-3 text-xs ${p.resultado === 'revisar' && !p.resolvido_em ? 'border-amber-300 bg-amber-50/40' : 'border-neutral-200 bg-white'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium tabular-nums text-neutral-900">
                    {p.valor_centavos != null ? moeda(p.valor_centavos) : '—'} · {rotuloMeio(p.meio)}
                  </span>
                  <Meta meta={ESTADO_PAGAMENTO_META[p.estado]} />
                </div>
                <p className="mt-1 text-neutral-500">
                  {formatarDataHora(p.criado_em)} · {p.fatura_id ? `fatura ${p.fatura_id}` : p.alvo === 'pedido' ? 'compra pela página' : 'sem fatura'} · nº {p.pagamento_ref}
                  {p.vezes > 1 ? ` · avisado ${p.vezes}×` : ''}
                </p>
                {motivoDoPagamento(p.detalhe) && <p className="mt-0.5 text-neutral-500">{motivoDoPagamento(p.detalhe)}</p>}
                {p.resultado === 'revisar' && (
                  <div className="mt-2 flex flex-col items-start gap-2">
                    <ChipSuave tom={p.resolvido_em ? 'neutro' : 'ambar'}>
                      {p.resolvido_em ? `Conferido: ${p.resolucao || ''}` : `Conferir: ${MOTIVO_REVISAR[p.motivo || ''] || 'motivo não informado'}`}
                    </ChipSuave>
                    {!p.resolvido_em && (
                      <ConferirPagamento eventoId={p.id} motivo={p.motivo} faturaId={p.fatura_id} onConferido={async () => { await carregar(); await onAtualizar(); }} />
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Avisos de cobrança" className="flex flex-col gap-2 pb-2">
        <h3 className={TITULO_SECAO}>Avisos de cobrança por e-mail</h3>
        {dados.avisos.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 px-3 py-6 text-center text-xs text-neutral-500">Nenhum aviso de cobrança ainda.</p>
        ) : (
          <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white">
            {dados.avisos.map((a) => {
              const situacao = situacaoDoAviso(a);
              return (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                  <span className="font-medium text-neutral-900">{ROTULO_AVISO_COBRANCA[a.tipo] ?? 'Aviso de cobrança'}</span>
                  <span className={situacao.falhou ? 'text-rose-700' : 'text-neutral-500'}>{situacao.texto}</span>
                  {situacao.falhou && (
                    <TentarAviso
                      avisoId={a.id}
                      redeId={redeId}
                      className={BOTAO}
                      onFeito={async (frase, deu) => {
                        await carregar();
                        setErro(deu ? null : frase);
                        setSucesso(deu ? frase : null);
                        await onAtualizar();
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
