'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Plus, RefreshCw, Search, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { dados as tabelas } from '@/lib/local/consulta';
import Modal from '@/components/ui/Modal';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import ClinicasSemRede from '@/components/saas/ClinicasSemRede';
import ModalNovoCliente from '@/components/saas/ModalNovoCliente';
import MoverUnidade, { type UnidadeMovida } from '@/components/saas/MoverUnidade';
import PainelClinica, { type AbaClinica } from '@/components/saas/PainelClinica';
import PainelIntegracoes from '@/components/saas/PainelIntegracoes';
import PainelAssinaturas from '@/components/saas/PainelAssinaturas';
import PainelOperacao from '@/components/saas/PainelOperacao';
import SuporteConversas from '@/components/saas/SuporteConversas';
import FilaRelatos from '@/components/saas/FilaRelatos';
import { SkeletonBloco } from '@/components/saas/Feedback';
import { listarConversasSuporte, naoLidaPelaOrtus } from '@/lib/conversas';
import {
  comAtraso,
  limparCnpj,
  mensagemDeErro,
  moeda,
  normalizarBusca,
  pluralizar,
  rotuloPlano,
  semCobrancaAutomatica,
  situacaoDaCobranca,
  type ClinicaSemRedeSaaS,
  type FaturaSaaS,
  type RedeDetalheSaaS,
  type RedeSaaS,
  type ResumoAssinaturasSaaS,
  type VisaoGeralSaaS,
} from '@/lib/saas';

type StatusAcesso = 'verificando' | 'autorizado' | 'negado' | 'erro';

const ABAS_PAINEL = [
  { id: 'clinicas', label: 'Clínicas' },
  { id: 'assinaturas', label: 'Assinaturas' },
  { id: 'suporte', label: 'Suporte' },
  { id: 'relatos', label: 'Relatos' },
  { id: 'operacao', label: 'Operação' },
  { id: 'integracoes', label: 'Integrações' },
] as const;
type AbaPainel = (typeof ABAS_PAINEL)[number]['id'];
type FiltroCobranca = 'todas' | 'sem_automatica' | 'atraso';

/** No celular os três filtros só cabem numa linha sem a contagem. */
const rotuloDoFiltro = (nome: string, total: number) => <span className="whitespace-nowrap">{nome}<span className="max-sm:sr-only"> ({total})</span></span>;

function codigoDoErro(erro: unknown): string {
  if (!erro || typeof erro !== 'object') return '';
  const codigo = (erro as { code?: unknown }).code;
  return typeof codigo === 'string' ? codigo : '';
}

export default function SuperAdminPage() {
  const router = useRouter();
  const { showAlert, showConfirm } = useCustomAlert();
  const [statusAcesso, setStatusAcesso] = useState<StatusAcesso>('verificando');
  const [erroAcesso, setErroAcesso] = useState<string | null>(null);
  const [tentativaAcesso, setTentativaAcesso] = useState(0);

  const [visao, setVisao] = useState<VisaoGeralSaaS | null>(null);
  const [assinaturas, setAssinaturas] = useState<ResumoAssinaturasSaaS | null>(null);
  const [carregandoVisao, setCarregandoVisao] = useState(true);
  const [erroVisao, setErroVisao] = useState<string | null>(null);
  const [erroResumo, setErroResumo] = useState(false);
  const requisicaoVisao = useRef(0);

  const [busca, setBusca] = useState('');
  const [filtro, setFiltro] = useState<FiltroCobranca>('todas');
  const [redeSelecionada, setRedeSelecionada] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<RedeDetalheSaaS | null>(null);
  const [carregandoDetalhe, setCarregandoDetalhe] = useState(false);
  const [erroDetalhe, setErroDetalhe] = useState<string | null>(null);
  const requisicaoDetalhe = useRef(0);
  const selecionadaRef = useRef<string | null>(null);

  const [abaClinica, setAbaClinica] = useState<AbaClinica>('unidades');
  const [unidadeSolta, setUnidadeSolta] = useState<ClinicaSemRedeSaaS | null>(null);
  const [drawerMobile, setDrawerMobile] = useState(false);
  const [novaAberta, setNovaAberta] = useState(false);
  const [abaPainel, setAbaPainel] = useState<AbaPainel>('clinicas');
  const [conversaInicial, setConversaInicial] = useState<string | null>(null);
  const abasRef = useRef<HTMLDivElement>(null);
  // Conversas de suporte com mensagem da clínica ainda não lida pela Ortus (o número da aba).
  const [suporteNovas, setSuporteNovas] = useState(0);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const aba = p.get('aba');
    if (aba && ABAS_PAINEL.some((item) => item.id === aba)) setAbaPainel(aba as AbaPainel);
    setConversaInicial(p.get('conversa'));
  }, []);

  useEffect(() => {
    if (statusAcesso !== 'autorizado') return;
    let vivo = true;
    const contar = () => {
      if (document.visibilityState !== 'visible') return;
      void listarConversasSuporte()
        .then((lista) => { if (vivo) setSuporteNovas(lista.filter(naoLidaPelaOrtus).length); })
        .catch(() => undefined);
    };
    contar();
    const timer = window.setInterval(contar, 30_000);
    return () => { vivo = false; window.clearInterval(timer); };
  }, [statusAcesso]);

  // No celular as últimas abas ficam fora da tela: quem chega pelo e-mail de alerta precisa ver qual está aberta.
  useEffect(() => {
    abasRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [abaPainel, statusAcesso]);

  function trocarAba(id: AbaPainel) {
    setAbaPainel(id);
    try {
      const url = new URL(window.location.href);
      if (id === 'clinicas') url.searchParams.delete('aba');
      else url.searchParams.set('aba', id);
      url.searchParams.delete('conversa');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      /* URL só para recarregar na mesma aba */
    }
  }

  useEffect(() => {
    selecionadaRef.current = redeSelecionada;
  }, [redeSelecionada]);

  const tratarAcessoNegado = useCallback((falha: unknown): boolean => {
    if (codigoDoErro(falha) !== '42501') return false;
    setStatusAcesso('negado');
    router.replace('/dashboard');
    return true;
  }, [router]);

  const carregarVisao = useCallback(async (opcoes?: { silencioso?: boolean }) => {
    const geracao = ++requisicaoVisao.current;
    if (!opcoes?.silencioso) setCarregandoVisao(true);
    try {
      const { data, error } = await supabase.rpc('saas_visao_geral');
      if (geracao !== requisicaoVisao.current) return;
      if (error) throw error;
      const payload = data as unknown as VisaoGeralSaaS | null;
      if (!payload || !Array.isArray(payload.redes) || !payload.totais) {
        throw new Error('O servidor devolveu uma visão geral inesperada.');
      }
      setVisao(payload);
      setErroVisao(null);
      const resumo = await supabase.rpc('saas_assinaturas_resumo');
      if (geracao !== requisicaoVisao.current) return;
      // Sem o resumo a lista não sabe quem é cobrado: isso é dito, em vez de sumir com as etiquetas.
      setErroResumo(Boolean(resumo.error) || !resumo.data);
      if (!resumo.error && resumo.data) setAssinaturas(resumo.data as unknown as ResumoAssinaturasSaaS);
    } catch (falha) {
      if (geracao !== requisicaoVisao.current) return;
      if (tratarAcessoNegado(falha)) return;
      setErroVisao(mensagemDeErro(falha, 'Não foi possível carregar as clínicas.'));
    } finally {
      if (geracao === requisicaoVisao.current) setCarregandoVisao(false);
    }
  }, [tratarAcessoNegado]);

  const carregarDetalhe = useCallback(async (id: string, opcoes?: { silencioso?: boolean }) => {
    const geracao = ++requisicaoDetalhe.current;
    if (!opcoes?.silencioso) setCarregandoDetalhe(true);
    try {
      const [{ data, error }, faturas] = await Promise.all([
        supabase.rpc('saas_rede_detalhe', { p_rede: id }),
        supabase.rpc('saas_rede_faturas', { p_rede: id }),
      ]);
      if (geracao !== requisicaoDetalhe.current) return;
      if (error) throw error;
      const payload = data as unknown as RedeDetalheSaaS | null;
      if (!payload?.rede) throw new Error('A clínica não foi encontrada.');
      // Com a origem e a situação do pagamento. Se esta leitura falhar, ficam as faturas do próprio detalhe, sem isso.
      if (!faturas.error && Array.isArray(faturas.data)) payload.faturas = faturas.data as unknown as FaturaSaaS[];
      setDetalhe(payload);
      setErroDetalhe(null);
    } catch (falha) {
      if (geracao !== requisicaoDetalhe.current) return;
      if (tratarAcessoNegado(falha)) return;
      setErroDetalhe(mensagemDeErro(falha, 'Não foi possível abrir a clínica.'));
    } finally {
      if (geracao === requisicaoDetalhe.current) setCarregandoDetalhe(false);
    }
  }, [tratarAcessoNegado]);

  const atualizarTudo = useCallback(async () => {
    await carregarVisao({ silencioso: true });
    const id = selecionadaRef.current;
    if (id) await carregarDetalhe(id, { silencioso: true });
  }, [carregarVisao, carregarDetalhe]);

  useEffect(() => {
    let cancelado = false;
    async function verificarAcesso() {
      setStatusAcesso('verificando');
      setErroAcesso(null);
      try {
        const { data: { session }, error: erroSessao } = await supabase.auth.getSession();
        if (cancelado) return;
        if (erroSessao) throw erroSessao;
        if (!session) {
          router.replace('/login');
          return;
        }
        const { data: perfilData, error: erroPerfil } = await tabelas.from('profissionais')
          .select('is_super_admin')
          .eq('user_id', session.user.id)
          .single();
        if (cancelado) return;
        if (erroPerfil && erroPerfil.code !== 'PGRST116') throw erroPerfil;
        const perfil = perfilData as { is_super_admin?: boolean } | null;
        if (perfil?.is_super_admin !== true) {
          setStatusAcesso('negado');
          router.replace('/dashboard');
          return;
        }
        setStatusAcesso('autorizado');
        await carregarVisao();
      } catch (falha) {
        if (cancelado) return;
        setStatusAcesso('erro');
        setErroAcesso(mensagemDeErro(falha, 'Não foi possível confirmar seu acesso ao painel.'));
      }
    }
    void verificarAcesso();
    return () => { cancelado = true; };
  }, [router, carregarVisao, tentativaAcesso]);

  useEffect(() => {
    const consulta = window.matchMedia('(min-width: 768px)');
    const aoMudar = () => { if (consulta.matches) setDrawerMobile(false); };
    consulta.addEventListener('change', aoMudar);
    return () => consulta.removeEventListener('change', aoMudar);
  }, []);

  const redes = useMemo(() => visao?.redes ?? [], [visao]);
  const situacoes = useMemo(
    () => new Map(redes.map((rede) => [rede.id, situacaoDaCobranca(rede, assinaturas?.redes?.[rede.id])])),
    [redes, assinaturas],
  );
  const semAutomatica = redes.filter((rede) => semCobrancaAutomatica(situacoes.get(rede.id) ?? null)).length;
  const emAtraso = redes.filter((rede) => comAtraso(situacoes.get(rede.id) ?? null)).length;
  const redesFiltradas = useMemo(() => {
    const termo = normalizarBusca(busca);
    const cnpj = limparCnpj(busca);
    return redes
      .filter((rede) => !termo
        || [rede.nome, rotuloPlano(rede.plano), rede.contato_nome, rede.contato_email].some((campo) => normalizarBusca(campo).includes(termo))
        // Com ou sem a pontuação. Três caracteres no mínimo, com número: "ana" não é pedaço de CNPJ.
        || (cnpj.length >= 3 && /\d/.test(cnpj) && limparCnpj(rede.cnpj).includes(cnpj)))
      .filter((rede) => filtro === 'todas'
        || (filtro === 'atraso' ? comAtraso : semCobrancaAutomatica)(situacoes.get(rede.id) ?? null))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
  }, [redes, busca, filtro, situacoes]);

  function abrir(id: string, aba: AbaClinica = 'unidades') {
    const telaPequena = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
    // Antes do atalho de baixo: a mesma clínica pode ser pedida de novo em outra aba.
    setAbaClinica(aba);
    if (id === redeSelecionada && detalhe) {
      if (telaPequena) setDrawerMobile(true);
      return;
    }
    setRedeSelecionada(id);
    setDetalhe(null);
    setErroDetalhe(null);
    setDrawerMobile(telaPequena);
    void carregarDetalhe(id);
  }

  function fechar() {
    requisicaoDetalhe.current += 1;
    setDrawerMobile(false);
    setRedeSelecionada(null);
    setDetalhe(null);
    setErroDetalhe(null);
  }

  /** A unidade chegou ao destino. Clínica nova abre em Cobrança, porque nasce sem ninguém cobrar. */
  async function aoMoverUnidade(unidade: string, destino: UnidadeMovida) {
    if (destino.nova) {
      abrir(destino.redeId, 'cobranca');
      await carregarVisao({ silencioso: true });
    } else await atualizarTudo();
    void showAlert(
      destino.nova
        ? `"${unidade}" agora é a clínica "${destino.redeNome}". Ela ainda não é cobrada: defina o valor em Cobrança.`
        : `"${unidade}" agora faz parte de "${destino.redeNome}". Quem trabalha lá só entra nela depois de marcado em Acessos.`,
      { title: 'Unidade movida', type: 'success' },
    );
  }

  async function excluirClinica() {
    const id = redeSelecionada;
    if (!id) return;
    const nome = detalhe?.rede.nome ?? 'esta clínica';
    const confirmado = await showConfirm(`Apagar a clínica "${nome}"? Não dá para desfazer.`, {
      title: 'Apagar clínica', confirmLabel: 'Apagar', cancelLabel: 'Cancelar', type: 'warning',
    });
    if (!confirmado) return;
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error('Sua sessão expirou. Entre de novo para continuar.');
    const resposta = await fetch('/api/super-admin/rede', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ id }),
    });
    const json = (await resposta.json().catch(() => ({}))) as { error?: string };
    if (!resposta.ok) throw new Error(json.error || 'Não foi possível apagar a clínica.');
    fechar();
    await carregarVisao({ silencioso: true });
    void showAlert(`A clínica "${nome}" foi apagada.`, { title: 'Clínica apagada', type: 'success' });
  }

  if (statusAcesso !== 'autorizado') {
    return (
      <div className="flex flex-col gap-3 px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5" aria-busy={statusAcesso === 'verificando'}>
        {statusAcesso === 'erro' ? (
          <div className="mx-auto mt-6 w-full max-w-md rounded-xl border border-neutral-200 bg-white p-5">
            <h1 className="text-base font-semibold text-neutral-900">Não foi possível confirmar o acesso</h1>
            <p className="mt-1 text-sm text-neutral-500">{erroAcesso}</p>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <button type="button" onClick={() => setTentativaAcesso((atual) => atual + 1)} className="inline-flex h-10 flex-1 items-center justify-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white">
                Tentar novamente
              </button>
              <button type="button" onClick={() => router.replace('/dashboard')} className="inline-flex h-10 flex-1 items-center justify-center rounded-md border border-neutral-200 px-4 text-sm text-neutral-700">
                Voltar ao dashboard
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <SkeletonBloco className="h-8 w-48" />
            <SkeletonBloco className="h-64 w-full rounded-xl" />
            <span className="sr-only">Verificando seu acesso de dono da plataforma...</span>
          </div>
        )}
      </div>
    );
  }

  const propsDoPainel = {
    redeId: redeSelecionada,
    detalhe,
    estado: redeSelecionada ? assinaturas?.redes?.[redeSelecionada] ?? null : null,
    redes,
    aba: abaClinica,
    onAba: setAbaClinica,
    carregando: carregandoDetalhe,
    erro: erroDetalhe,
    onFechar: fechar,
    onAtualizar: atualizarTudo,
    onTentarNovamente: () => { if (redeSelecionada) void carregarDetalhe(redeSelecionada); },
    onUnidadeMovida: aoMoverUnidade,
    onExcluir: excluirClinica,
  };

  return (
    <div className="flex flex-col gap-3 px-2.5 pb-3 pt-2.5 font-poppins sm:px-3 md:px-4 md:pt-3 lg:h-full lg:min-h-0 lg:flex-1 lg:overflow-hidden lg:pb-4 lg:pt-3.5">
      <header className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">Painel SaaS</h1>
          <p className="mt-1 text-sm text-neutral-500 sm:text-base">Clínicas, filiais, acessos e cobrança.</p>
        </div>
        {abaPainel === 'clinicas' && (
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => { void carregarVisao(); if (redeSelecionada) void carregarDetalhe(redeSelecionada, { silencioso: true }); }} disabled={carregandoVisao} aria-label="Atualizar" className="flex h-10 w-10 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-500 hover:bg-neutral-50 disabled:opacity-50">
              <RefreshCw size={15} className={carregandoVisao ? 'animate-spin' : ''} />
            </button>
            <button type="button" onClick={() => setNovaAberta(true)} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800">
              <Plus size={15} /> Nova clínica
            </button>
          </div>
        )}
      </header>

      <div ref={abasRef} role="tablist" aria-label="Seções do painel" className="flex shrink-0 gap-1 overflow-x-auto">
        {ABAS_PAINEL.map((item) => {
          const ativa = abaPainel === item.id;
          const contagem =
            item.id === 'assinaturas'
              ? (assinaturas?.totais.pagamentos_revisar ?? 0) + (assinaturas?.totais.compras_com_erro ?? 0) + (assinaturas?.totais.avisos_com_erro ?? 0)
              : item.id === 'suporte'
                ? suporteNovas
                : 0;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={ativa}
              onClick={() => trocarAba(item.id)}
              className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-medium ${
                ativa ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-white hover:text-neutral-900'
              }`}
            >
              {item.label}
              {contagem > 0 && (
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${ativa ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-800'}`}>
                  {contagem}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {abaPainel === 'clinicas' && erroVisao && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2">
          <p className="flex min-w-0 items-start gap-2 text-xs font-medium text-rose-700">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{erroVisao}</span>
          </p>
          <button type="button" onClick={() => setErroVisao(null)} aria-label="Ocultar aviso" className="flex h-10 w-10 shrink-0 items-center justify-center text-rose-500">
            <X size={14} />
          </button>
        </div>
      )}
      {abaPainel === 'clinicas' && !erroVisao && erroResumo && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-1">
          <p className="min-w-0 text-xs font-medium text-amber-900">Não deu para conferir a cobrança das clínicas. A lista pode não mostrar quem é cobrado.</p>
          <button type="button" onClick={() => void carregarVisao()} disabled={carregandoVisao} className="inline-flex h-10 shrink-0 items-center px-2 text-xs font-medium text-amber-900 underline underline-offset-2 disabled:opacity-50">
            Tentar de novo
          </button>
        </div>
      )}

      {abaPainel === 'clinicas' ? (
      <div className="flex min-h-0 flex-1 flex-col gap-3 md:grid md:grid-cols-2 md:items-stretch">
        <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
          <div className="shrink-0 border-b border-black/5 p-3">
            <label className="relative block">
              <span className="sr-only">Buscar clínica</span>
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
              <input
                value={busca}
                onChange={(event) => setBusca(event.target.value)}
                placeholder="Buscar clínica"
                className="h-10 w-full rounded-md border border-neutral-200 bg-white pl-9 pr-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
              />
            </label>
            {assinaturas && redes.length > 0 && (
              <div role="group" aria-label="Filtrar pela cobrança" className="mt-2">
                <SegmentedControl
                  size="sm"
                  value={filtro}
                  onChange={setFiltro}
                  className="w-full"
                  options={[
                    { value: 'todas', label: rotuloDoFiltro('Todas', redes.length) },
                    { value: 'sem_automatica', label: rotuloDoFiltro('Sem automática', semAutomatica) },
                    { value: 'atraso', label: rotuloDoFiltro('Em atraso', emAtraso) },
                  ]}
                />
              </div>
            )}
          </div>
          <Lista
            redes={redesFiltradas}
            situacoes={situacoes}
            carregando={carregandoVisao && !visao}
            falhou={!visao}
            filtrando={busca.trim() !== '' || filtro !== 'todas'}
            selecionadaId={redeSelecionada}
            onSelecionar={(id) => abrir(id, id === redeSelecionada ? abaClinica : 'unidades')}
            onLimpar={() => { setBusca(''); setFiltro('todas'); }}
            onCriar={() => setNovaAberta(true)}
            onTentarDeNovo={() => void carregarVisao()}
          />
          <ClinicasSemRede unidades={visao?.sem_rede ?? []} onResolver={setUnidadeSolta} />
        </section>

        {/* No celular o painel é a janela de tela cheia lá embaixo: montar os dois leria tudo duas vezes. */}
        <div className="hidden min-h-0 md:flex">{!drawerMobile && <PainelClinica {...propsDoPainel} modo="inline" />}</div>
      </div>
      ) : abaPainel === 'assinaturas' ? (
        <PainelAssinaturas
          resumo={assinaturas}
          onAbrirRede={(id) => { trocarAba('clinicas'); abrir(id, 'cobranca'); }}
          onAtualizar={() => carregarVisao({ silencioso: true })}
        />
      ) : abaPainel === 'suporte' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <SuporteConversas conversaInicial={conversaInicial} />
        </div>
      ) : abaPainel === 'relatos' ? (
        <div className="flex min-h-0 flex-1 flex-col lg:min-h-0">
          <FilaRelatos className="lg:flex-1" />
        </div>
      ) : abaPainel === 'operacao' ? (
        <PainelOperacao onAbrirAba={trocarAba} />
      ) : (
        <PainelIntegracoes />
      )}

      <Modal
        open={abaPainel === 'clinicas' && drawerMobile && !!redeSelecionada}
        onClose={fechar}
        maxWidth="full"
        hideCloseButton
        closeOnBackdrop={false}
        zIndex={60}
        className="!items-stretch !p-0 sm:!items-stretch sm:!p-0"
        panelClassName="!h-[100dvh] !max-h-[100dvh] !max-w-none !rounded-none !border-0 bg-[#f3f4f1]"
      >
        <div className="flex h-full min-h-0 flex-col p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))]">
          <PainelClinica {...propsDoPainel} modo="tela" />
        </div>
      </Modal>

      <ModalNovoCliente
        open={novaAberta}
        onClose={() => setNovaAberta(false)}
        onNascida={() => void carregarVisao({ silencioso: true })}
        onCriado={(rede) => { setNovaAberta(false); abrir(rede.id); }}
      />

      {unidadeSolta && (
        <MoverUnidade
          unidade={unidadeSolta}
          origem={null}
          redes={redes}
          onFechar={() => setUnidadeSolta(null)}
          onMovida={async (destino) => {
            const nome = unidadeSolta.nome;
            setUnidadeSolta(null);
            await aoMoverUnidade(nome, destino);
          }}
        />
      )}
    </div>
  );
}

function Lista({
  redes,
  situacoes,
  carregando,
  falhou,
  filtrando,
  selecionadaId,
  onSelecionar,
  onLimpar,
  onCriar,
  onTentarDeNovo,
}: {
  redes: RedeSaaS[];
  situacoes: Map<string, ReturnType<typeof situacaoDaCobranca>>;
  carregando: boolean;
  falhou: boolean;
  filtrando: boolean;
  selecionadaId: string | null;
  onSelecionar: (id: string) => void;
  onLimpar: () => void;
  onCriar: () => void;
  onTentarDeNovo: () => void;
}) {
  if (carregando) {
    return (
      <div className="flex flex-col gap-2 p-3" aria-busy="true">
        <SkeletonBloco className="h-16 w-full" />
        <SkeletonBloco className="h-16 w-full" />
      </div>
    );
  }
  if (falhou) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
        <p className="text-sm font-medium text-neutral-900">A lista de clínicas não carregou</p>
        <button type="button" onClick={onTentarDeNovo} className="mt-3 inline-flex h-10 items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800">Tentar de novo</button>
      </div>
    );
  }
  if (redes.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
        <p className="text-sm font-medium text-neutral-900">{filtrando ? 'Nenhuma clínica encontrada' : 'Nenhuma clínica ainda'}</p>
        <p className="mt-1 text-sm text-neutral-500">{filtrando ? 'Tente outro nome ou outro filtro.' : 'Crie a primeira clínica raiz.'}</p>
        {filtrando ? (
          <button type="button" onClick={onLimpar} className="mt-3 inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm text-neutral-700">Ver todas</button>
        ) : (
          <button type="button" onClick={onCriar} className="mt-3 inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white">
            <Plus size={14} /> Nova clínica
          </button>
        )}
      </div>
    );
  }
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto p-2">
      {redes.map((rede) => {
        const situacao = situacoes.get(rede.id);
        const ativa = rede.id === selecionadaId;
        return (
          <li key={rede.id}>
            <button
              type="button"
              onClick={() => onSelecionar(rede.id)}
              className={`flex w-full flex-col items-start rounded-md px-3 py-2.5 text-left ${ativa ? 'bg-neutral-900 text-white' : 'hover:bg-neutral-50'}`}
            >
              <span className="w-full truncate text-sm font-medium">{rede.nome}</span>
              <span className={`mt-0.5 w-full truncate text-xs ${ativa ? 'text-white/70' : 'text-neutral-500'}`}>
                {rotuloPlano(rede.plano)} · {moeda(rede.valor_mensal_centavos)}/mês · {pluralizar(rede.clinicas, 'unidade', 'unidades')}
              </span>
              {situacao && (
                <span className={`mt-1 inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${ativa ? 'border-white/20 text-white' : situacao.chip}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${ativa ? 'bg-white' : situacao.ponto}`} />
                  {situacao.rotulo}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
