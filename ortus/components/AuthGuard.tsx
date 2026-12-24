'use client';
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { dados as tabelas } from '@/lib/local/consulta';
import { lerSessaoCacheUI, modoDados, salvarSessaoCache, sincronizarAgoraUI } from '@/lib/local/cliente';
import { falhaDeRede, prepararSessaoLocal } from '@/lib/local/sessaoNavegador';
import { useRouter, usePathname } from 'next/navigation';
import { PatientSlideOverProvider } from '@/components/PatientSlideOver';
import { PatientActionModalProvider } from '@/components/PatientActionModal';
import Omnibar from '@/components/Omnibar';
import AcessoDesativado from '@/components/dashboard/AcessoDesativado';
import AvisoAcessoNegado from '@/components/dashboard/AvisoAcessoNegado';
import BentoShell from '@/components/dashboard/BentoShell';
import { useImagemSdr } from '@/lib/imagemSdr';
import { useClinica } from '@/app/context/ClinicaContext';
import { naoLidasPorCanal, suporteRespondeu } from '@/lib/conversas';
import EmpurraoGoogle from '@/components/google/EmpurraoGoogle';
import {
  administraAlguma,
  destinoDoGuarda,
  montarAcesso,
  podeAbrir,
  type Acesso,
  type ClinicaDoAcesso,
  type LinhaPermissao,
} from '@/lib/acessoModulos';
import { esquecerModulos, lerModulosDoCookie, setAuthMarkerCookie, syncModuleAccessCookie } from '@/lib/authCookies';
import { hojeNoFuso } from '@/lib/fuso';
import { somarDias } from '@/lib/orcamentos';
import { moduleForPath } from '@/lib/permissionPresets';
import {
  COLUNAS_DO_PERFIL,
  PROFILE_PATCH_EVENT,
  clearProfileSession,
  readProfileSession,
  writeProfileSession,
  type ProfileSessionSnapshot,
} from '@/lib/profileSession';
import { ehPaginaPublica, ehTelaSemCasca } from '@/lib/rotasPublicas';
import { limparRastrosDaSessao } from '@/lib/sessao';
import { esquecerConvites } from '@/lib/useConvitesRecebidos';
import { ContextoAcesso } from '@/lib/useModulos';

/** Quem administra pode mudar o acesso com a tela aberta: confere de novo a cada tanto e ao voltar para a aba. */
const CONFERIR_ACESSO_MS = 5 * 60_000;
/** Leitura que falhou volta depois disto, ou na hora em que a internet voltar. */
const TENTAR_DE_NOVO_MS = 15_000;
/** Até quando o nível que veio com o perfil dispensa outra leitura. */
const CONTA_RECENTE_MS = 10_000;
/** Quanto o menu espera, logo depois do login, antes de mostrar itens que ninguém confirmou. */
const ESPERA_DO_MENU_MS = 4_000;

/** A linha de `profissionais`. Antes de ela chegar, só o que o navegador lembrava (sem `id`). */
type Perfil = {
  id?: number;
  user_id?: string | null;
  nome?: string | null;
  cargo?: string | null;
  foto_url?: string | null;
  nivel_acesso?: string | null;
  ativo?: boolean | null;
  is_super_admin?: boolean | null;
  precisa_trocar_senha?: boolean | null;
};

/** Permissões de todas as unidades da pessoa, com as unidades que ela tinha quando foram lidas. */
type PermissoesLidas = { profissionalId: number; clinicas: string[]; linhas: LinhaPermissao[] };

function hasAuthCookie(): boolean {
  if (typeof document === 'undefined') return false;
  return document.cookie.split(';').some((c) => c.trim().startsWith('ortus_auth=1'));
}

/** Entrada com volta ao mesmo lugar, como o proxy faz com quem chega sem login. */
function enderecoDeEntrada(): string {
  const { pathname, search } = window.location;
  if (pathname === '/dashboard' || ehTelaSemCasca(pathname)) return '/login';
  return `/login?redirect=${encodeURIComponent(`${pathname}${search}`)}`;
}

function Carregando() {
  return <div className="flex h-screen w-screen items-center justify-center bg-[#f3f4f1]"><div className="h-8 w-8 animate-spin rounded-full border-2 border-neutral-200 border-t-neutral-900" /></div>;
}

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [perfil, setPerfil] = useState<Perfil | null>(null);
  const [loading, setLoading] = useState(true);
  /** O banco respondeu que esta conta não tem cadastro de profissional. */
  const [semCadastro, setSemCadastro] = useState(false);
  const [lidas, setLidas] = useState<PermissoesLidas | null>(null);

  const [tarefasPendentes, setTarefasPendentes] = useState(0);
  const [conversasNovas, setConversasNovas] = useState(0);
  const [suporteNovo, setSuporteNovo] = useState(false);
  const fotoPerfil = useImagemSdr(perfil?.foto_url);

  const router = useRouter();
  const pathname = usePathname();

  // Header switcher (consome o ClinicaProvider global multi-tenant)
  const {
    clinics: ctxClinics, activeClinicId: ctxActiveId, loading: clinicLoading, listaConfirmada, falhaAoCarregar, refreshClinics,
  } = useClinica();
  const sessaoPronta = useRef(false);
  const perfilRef = useRef<Perfil | null>(null);
  const pathnameRef = useRef(pathname);
  const cargaRef = useRef(0);
  const lendoPerfil = useRef(false);
  /** Dono do último login que o Supabase avisou nesta página. */
  const pessoaRef = useRef<string | null>(null);
  const listaPedidaPara = useRef<number | null>(null);
  const novaTentativa = useRef<number | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const conferirAcesso = useRef<(() => Promise<boolean>) | null>(null);
  /** Quando o nível e a situação da conta vieram do banco pela última vez. */
  const contaLidaEm = useRef(0);

  // Os avisos do Supabase e as respostas do banco chegam fora do desenho da tela e precisam do valor de agora.
  useLayoutEffect(() => {
    perfilRef.current = perfil;
    pathnameRef.current = pathname;
  });

  const perfilId = perfil?.id;
  const nivelAcesso = perfil?.nivel_acesso;
  const desligada = perfil?.ativo === false;
  // Conta desligada não é dona de nada, como em is_super_admin() no banco. O cache do navegador nunca decide isto.
  const dono = perfil?.is_super_admin === true && !desligada;
  const trocarSenha = perfil?.precisa_trocar_senha === true;
  const perfilLido = perfilId !== undefined || semCadastro;
  // O contexto pode recriar a lista; a chave só muda quando muda a unidade ou o convite.
  const chaveClinicas = JSON.stringify(ctxClinics.map((c) => ({ id: String(c.id), convidado: c.convidado === true })));
  // Lista vazia pode ser só a internet que caiu: nada se conclui dela até o banco confirmar.
  const semLista = ctxClinics.length === 0 && !listaConfirmada && !dono;
  // Ou a conta que acabou de ser desligada, de quem o banco esconde tudo: "nenhuma unidade" só vale com a conta
  // conferida depois de a lista ficar vazia.
  const contaConferida = semCadastro || ctxClinics.length > 0 || (lidas?.profissionalId === perfilId && lidas?.clinicas.length === 0);

  const acesso = useMemo<Acesso>(() => {
    const ativa = ctxActiveId ?? null;
    // Enquanto não se sabe, vale o que o navegador lembrava: o menu nasce certo e ninguém é barrado à toa.
    const lembrado = () => montarAcesso(null, ativa, lerModulosDoCookie());
    if (!perfilId || semLista) return lembrado();
    const clinicas = JSON.parse(chaveClinicas) as ClinicaDoAcesso[];
    // Unidade guardada que não está na lista: o contexto ainda vai trocar.
    if (!dono && ativa !== null && ativa !== 'all' && !clinicas.some((c) => c.id === ativa)) return lembrado();
    // Unidade que entrou depois da leitura ainda não tem linhas aqui: espera a próxima em vez de concluir que não pode.
    const linhas = lidas?.profissionalId === perfilId && clinicas.every((c) => lidas.clinicas.includes(String(c.id))) ? lidas.linhas : null;
    // O dono da plataforma, quem administra todas as suas unidades e quem não pode nada não dependem das linhas.
    const dispensaLinhas = dono || desligada || clinicas.length === 0
      || (nivelAcesso === 'admin' && clinicas.every((c) => c.convidado !== true));
    if (!linhas && !dispensaLinhas) return lembrado();
    return montarAcesso({ donoPlataforma: dono, nivelAcesso, ativo: !desligada, clinicas, permissoes: linhas ?? [] }, ativa, null);
  }, [perfilId, nivelAcesso, desligada, dono, semLista, chaveClinicas, ctxActiveId, lidas]);

  // Antes de o banco responder vale o nível da última vez: Equipe e Assinatura não somem e voltam a cada abertura.
  const administraAqui = administraAlguma({ donoPlataforma: dono, nivelAcesso, ativo: !desligada, clinicas: ctxClinics }, ctxActiveId ?? null);

  // Antes da pintura: o link que aparece com a unidade nova já encontra o cookie certo no servidor.
  useLayoutEffect(() => {
    // Sem unidade escolhida não há o que lembrar; gravar "nenhum módulo" barraria a primeira tela depois da escolha.
    if (!acesso.pronto || !ctxActiveId) return;
    syncModuleAccessCookie(acesso.mapa);
    // Outra aba pode estar em outra unidade: ao voltar para esta, o cookie volta a ser o dela.
    const aoVoltar = () => { if (document.visibilityState === 'visible') syncModuleAccessCookie(acesso.mapa); };
    document.addEventListener('visibilitychange', aoVoltar);
    return () => document.removeEventListener('visibilitychange', aoVoltar);
  }, [acesso, ctxActiveId]);

  // Único lugar que manda a pessoa para outra tela. As regras e a ordem estão em destinoDoGuarda.
  useEffect(() => {
    const destino = destinoDoGuarda({
      caminho: pathname,
      busca: window.location.search,
      perfilLido,
      trocarSenha,
      desligada,
      dono,
      unidades: ctxClinics.length,
      listaConfirmada: listaConfirmada && contaConferida,
      listaCarregando: clinicLoading,
      unidadeAtiva: ctxActiveId ?? null,
      acesso,
    });
    if (destino) router.replace(destino);
  }, [
    pathname, perfilLido, trocarSenha, desligada, dono, ctxClinics.length, listaConfirmada, contaConferida, clinicLoading,
    ctxActiveId, acesso, router,
  ]);

  // Permissões de todas as unidades de uma vez: trocar de unidade não vai ao banco, e uma resposta atrasada
  // não vale para a unidade errada. De tempos em tempos lê também o nível e se a conta continua ligada.
  useEffect(() => {
    const id = perfilId;
    // Sem a lista de unidades ainda não há de que ler. Ela chega e isto roda de novo.
    if (!id || semLista) return;
    const clinicas = (JSON.parse(chaveClinicas) as ClinicaDoAcesso[]).map((c) => String(c.id));
    let vivo = true;
    let relogio: number | undefined;
    let lidoEm = 0;

    async function ler(comNivel: boolean): Promise<boolean> {
      window.clearTimeout(relogio);
      const [permissoes, nivel] = await Promise.all([
        dono ? null : tabelas.from('permissoes_modulos')
          .select('clinica_id, modulo, pode_acessar')
          .eq('profissional_id', id)
          .order('clinica_id')
          .order('modulo'),
        comNivel ? tabelas.from('profissionais').select('nivel_acesso, ativo, is_super_admin').eq('id', id).maybeSingle() : null,
      ]);
      if (!vivo) return true;
      const erro = permissoes?.error || nivel?.error;
      if (erro) {
        // Fica valendo o que já se sabia, e a leitura volta sozinha.
        console.error('[AuthGuard] acesso:', erro);
        relogio = window.setTimeout(() => void ler(comNivel), TENTAR_DE_NOVO_MS);
        return false;
      }
      lidoEm = Date.now();
      if (permissoes) {
        const novas: PermissoesLidas = { profissionalId: id!, clinicas, linhas: (permissoes.data || []) as LinhaPermissao[] };
        // Igual continua sendo a mesma: quem depende do acesso não recarrega à toa.
        setLidas((antes) => (JSON.stringify(antes) === JSON.stringify(novas) ? antes : novas));
      }
      if (nivel) contaLidaEm.current = lidoEm;
      const veio = nivel?.data as Pick<Perfil, 'nivel_acesso' | 'ativo' | 'is_super_admin'> | null | undefined;
      if (veio) {
        const agora = { nivel_acesso: veio.nivel_acesso, ativo: veio.ativo, is_super_admin: veio.is_super_admin === true };
        writeProfileSession({ nivel_acesso: agora.nivel_acesso ?? undefined, is_super_admin: agora.is_super_admin });
        // Conta religada: as unidades foram lidas com ela desligada e vieram vazias.
        if (perfilRef.current?.ativo === false && agora.ativo !== false) void refreshClinics();
        setPerfil((p) => {
          if (p?.id !== id) return p;
          const igual = p?.nivel_acesso === agora.nivel_acesso && p?.ativo === agora.ativo && p?.is_super_admin === agora.is_super_admin;
          return igual ? p : { ...p, ...agora };
        });
      }
      return true;
    }

    const conferir = () => {
      if (document.visibilityState === 'visible' && lidoEm > 0 && Date.now() - lidoEm > CONFERIR_ACESSO_MS) void ler(true);
    };
    const aoMudarEquipe = () => void ler(true);
    conferirAcesso.current = () => ler(true);
    // Logo depois de o perfil chegar o nível ainda é de agora. Se a lista de unidades mudou com a tela aberta, confere.
    void ler(Date.now() - contaLidaEm.current > CONTA_RECENTE_MS);
    const ritmo = window.setInterval(conferir, 60_000);
    document.addEventListener('visibilitychange', conferir);
    window.addEventListener('ortus:equipe-changed', aoMudarEquipe);
    return () => {
      vivo = false;
      conferirAcesso.current = null;
      window.clearTimeout(relogio);
      window.clearInterval(ritmo);
      document.removeEventListener('visibilitychange', conferir);
      window.removeEventListener('ortus:equipe-changed', aoMudarEquipe);
    };
  }, [perfilId, dono, semLista, chaveClinicas, refreshClinics]);

  /** Tira da memória quem estava na tela. A próxima pessoa é lida do zero. */
  const esquecerPessoa = useCallback(() => {
    cargaRef.current += 1;
    lendoPerfil.current = false;
    sessaoPronta.current = false;
    perfilRef.current = null;
    listaPedidaPara.current = null;
    setPerfil(null);
    setSession(null);
    setLidas(null);
    setSemCadastro(false);
    setTarefasPendentes(0);
    setConversasNovas(0);
    setSuporteNovo(false);
  }, []);

  const tentarDepois = useCallback(() => {
    if (novaTentativa.current !== null) return;
    novaTentativa.current = window.setTimeout(() => {
      novaTentativa.current = null;
      setTentativa((n) => n + 1);
    }, TENTAR_DE_NOVO_MS);
  }, []);

  useEffect(() => {
    const parar = () => {
      if (novaTentativa.current === null) return false;
      window.clearTimeout(novaTentativa.current);
      novaTentativa.current = null;
      return true;
    };
    const aoVoltarInternet = () => { if (parar()) setTentativa((n) => n + 1); };
    window.addEventListener('online', aoVoltarInternet);
    return () => {
      window.removeEventListener('online', aoVoltarInternet);
      parar();
    };
  }, []);

  /** A leitura em si. `valendo()` é falso quando outra leitura começou depois ou a pessoa saiu: a resposta não serve mais. */
  const lerPerfil = useCallback(async (path: string, valendo: () => boolean) => {
    const local = (await modoDados()) === 'local';
    if (local) await prepararSessaoLocal();
    if (!valendo()) return;
    const { data: { session: sess }, error: erroDaSessao } = await supabase.auth.getSession();
    if (!valendo()) return;

    if (!sess) {
      // Login vencido com a internet fora não é "saiu": a tela fica como está e a renovação é tentada de novo.
      if (erroDaSessao && falhaDeRede(erroDaSessao)) {
        setLoading(false);
        tentarDepois();
        return;
      }
      // A tela de nova senha mostra o próprio aviso de link vencido, com "Pedir outro link".
      if (path === '/redefinir-senha') {
        setLoading(false);
        return;
      }
      router.replace(enderecoDeEntrada());
      return;
    }

    setSession(sess);
    setAuthMarkerCookie();
    pessoaRef.current = sess.user.id;

    const { data: prof, error } = await tabelas.from('profissionais')
      .select(COLUNAS_DO_PERFIL)
      .eq('user_id', sess.user.id)
      .maybeSingle();
    if (!valendo()) return;
    if (error) {
      // Sem internet o select falha; no desktop seguimos com o perfil que ficou
      // guardado no userData no último login online.
      const cache = local ? await lerSessaoCacheUI() : null;
      if (!valendo()) return;
      const perfilCache = cache?.perfil as Perfil | null | undefined;
      if (perfilCache) {
        perfilRef.current = perfilCache;
        setPerfil(perfilCache);
        sessaoPronta.current = true;
      } else {
        console.error('[AuthGuard] profissionais:', error);
        tentarDepois();
      }
      setLoading(false);
      return;
    }

    if (prof) {
      const saas = prof.is_super_admin === true;
      const foto = prof.foto_url || readProfileSession()?.foto_url || null;
      // Uma leitura que saiu antes da troca de senha não pode repor o aviso e devolver a pessoa para a tela.
      const precisaTrocar = perfilRef.current?.precisa_trocar_senha === false ? false : prof.precisa_trocar_senha;
      const proximo: Perfil = { ...prof, is_super_admin: saas, foto_url: foto, precisa_trocar_senha: precisaTrocar };
      writeProfileSession({
        foto_url: foto,
        nome: prof.nome,
        cargo: prof.cargo,
        nivel_acesso: prof.nivel_acesso,
        is_super_admin: saas,
      });
      perfilRef.current = proximo;
      contaLidaEm.current = Date.now();
      setPerfil(proximo);
      setSemCadastro(false);
    } else if (local) {
      // Primeira abertura neste computador: a cópia ainda está descendo.
      tentarDepois();
    } else {
      setSemCadastro(true);
    }

    sessaoPronta.current = true;
    setLoading(false);
  }, [router, tentarDepois]);

  const carregarPerfil = useCallback(async () => {
    const path = pathnameRef.current;
    if (ehPaginaPublica(path)) {
      // Na entrada ninguém está dentro. O login sem internet do aplicativo não avisa a página: quem entrar é lido do zero.
      if (path === '/login' && perfilRef.current) esquecerPessoa();
      setLoading(false);
      return;
    }

    if (sessaoPronta.current && perfilRef.current?.id) {
      setLoading(false);
      return;
    }

    const boot = readProfileSession();
    // Pintura otimista só de dados visuais. `is_super_admin` NUNCA vem do
    // cache: quem libera o painel SaaS é exclusivamente a coluna do banco.
    if (boot?.foto_url || boot?.nome) {
      setPerfil((atual) => {
        if (atual?.id) return atual;
        return {
          ...atual,
          foto_url: boot?.foto_url ?? atual?.foto_url ?? null,
          nome: boot?.nome ?? atual?.nome ?? null,
          cargo: boot?.cargo ?? atual?.cargo ?? null,
          nivel_acesso: boot?.nivel_acesso ?? atual?.nivel_acesso ?? null,
        };
      });
    }

    if (hasAuthCookie()) setLoading(false);

    const carga = ++cargaRef.current;
    lendoPerfil.current = true;
    try {
      await lerPerfil(path, () => carga === cargaRef.current);
    } finally {
      if (carga === cargaRef.current) lendoPerfil.current = false;
    }
  }, [esquecerPessoa, lerPerfil]);

  useEffect(() => {
    void carregarPerfil();
  }, [pathname, tentativa, carregarPerfil]);

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event, sess) => {
      const caminho = pathnameRef.current;
      // Leitura em curso já pega o login de agora: o aviso que chega no meio não pede outra.
      const carregarJa = () => { if (!lendoPerfil.current) setTimeout(() => { void carregarPerfil(); }, 0); };

      if (sess?.access_token && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION')) {
        // Só o perfil de quem é o login: o de outra pessoa abriria o aplicativo sem internet com o acesso dela.
        const perfilAtual = perfilRef.current?.user_id === sess.user.id ? perfilRef.current : null;
        void (async () => {
          if ((await modoDados()) !== 'local') return;
          const cache = await lerSessaoCacheUI();
          const desta = cache?.user?.id === sess.user.id ? cache : null;
          await salvarSessaoCache({
            access_token: sess.access_token,
            refresh_token: sess.refresh_token,
            expires_at: sess.expires_at ?? undefined,
            user: { id: sess.user.id, email: sess.user.email ?? null },
            perfil: perfilAtual ?? desta?.perfil ?? null,
            clinicas: desta?.clinicas ?? [],
          });
        })();
      }

      if (event === 'SIGNED_OUT') {
        limparRastrosDaSessao();
        esquecerConvites();
        pessoaRef.current = null;
        esquecerPessoa();
        // Saiu em outra aba, ou o login foi encerrado: a tela não fica em branco esperando alguém recarregar.
        if (!ehPaginaPublica(caminho) && caminho !== '/redefinir-senha') setTimeout(() => router.replace('/login'), 0);
        return;
      }
      if (!sess) {
        // Sem login, ou login vencido que não deu para renovar. Quem distingue é a leitura.
        if (event === 'INITIAL_SESSION') carregarJa();
        return;
      }

      const outraPessoa = pessoaRef.current !== null && pessoaRef.current !== sess.user.id;
      pessoaRef.current = sess.user.id;
      if (event === 'SIGNED_IN' && outraPessoa) {
        if (!ehPaginaPublica(caminho)) {
          // Outra conta entrou por outra aba e o login agora é o dela: nada da anterior pode continuar aberto aqui.
          setAuthMarkerCookie();
          esquecerModulos();
          clearProfileSession();
          try { sessionStorage.clear(); } catch { /* armazenamento bloqueado pelo navegador */ }
          window.location.replace('/dashboard');
          return;
        }
        // Entrou por cima de outra conta, sem ela sair: o que ficou guardado neste navegador ainda é da anterior.
        limparRastrosDaSessao();
        esquecerConvites();
        esquecerPessoa();
        return;
      }
      // O Supabase repete SIGNED_IN a cada volta para a aba. Mesma pessoa, já lida: nada a fazer.
      const jaLida = sessaoPronta.current && perfilRef.current?.user_id === sess.user.id;
      if (!jaLida && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED')) {
        sessaoPronta.current = false;
        carregarJa();
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [carregarPerfil, esquecerPessoa, router]);

  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      sessaoPronta.current = false;
      void carregarPerfil();
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, [carregarPerfil]);

  // O login sem internet do aplicativo também não avisa o contexto: com a pessoa lida e a lista nunca lida, pede uma vez.
  useEffect(() => {
    if (!perfilId || clinicLoading || listaConfirmada || falhaAoCarregar || ctxClinics.length > 0) return;
    if (listaPedidaPara.current === perfilId) return;
    listaPedidaPara.current = perfilId;
    void refreshClinics();
  }, [perfilId, clinicLoading, listaConfirmada, falhaAoCarregar, ctxClinics.length, refreshClinics]);

  // Tarefas em aberto até daqui a três dias. Conta de novo ao entrar e sair de Tarefas, onde o número muda.
  const emTarefas = pathname.startsWith('/tarefas');
  useEffect(() => {
    if (!perfilId || clinicLoading) return;
    const ids = (JSON.parse(chaveClinicas) as ClinicaDoAcesso[]).map((c) => c.id);
    if (ids.length === 0) {
      setTarefasPendentes(0);
      return;
    }
    let vivo = true;
    void tabelas.from('tarefas')
      .select('*', { count: 'exact', head: true })
      .in('clinica_id', ids)
      .neq('status', 'concluido')
      .lte('data_limite', somarDias(hojeNoFuso(), 3))
      .then(({ count, error }) => {
        if (!vivo) return;
        // Leitura que falhou não vira zero: fica o número que já estava.
        if (error) console.error('[AuthGuard] badge de tarefas', error);
        else setTarefasPendentes(count || 0);
      });
    return () => { vivo = false; };
  }, [perfilId, clinicLoading, chaveClinicas, emTarefas]);

  // Mensagens novas no chat da equipe da clínica ativa, a cada 30 s com a aba visível (só na nuvem).
  const usaConversas = acesso.pode('conversas');
  useEffect(() => {
      const clinica = ctxActiveId && ctxActiveId !== 'all' ? Number(ctxActiveId) : null;
      if (!perfilId || !clinica || !usaConversas) { setConversasNovas(0); return; }
      let vivo = true;
      const contar = () => {
          if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
          void naoLidasPorCanal(clinica)
              .then((mapa) => { if (vivo) setConversasNovas(Array.from(mapa.values()).reduce((s, n) => s + n, 0)); })
              .catch(() => undefined);
      };
      contar();
      const timer = window.setInterval(contar, 30_000);
      return () => { vivo = false; window.clearInterval(timer); };
  }, [perfilId, ctxActiveId, usaConversas]);

  // O suporte respondeu e ninguém da clínica leu ainda (só na nuvem). O dono da plataforma responde pelo painel.
  // Confere de novo ao entrar e sair da Ajuda, onde a resposta é lida.
  const emAjuda = pathname.startsWith('/ajuda');
  useEffect(() => {
    const clinica = ctxActiveId && ctxActiveId !== 'all' ? Number(ctxActiveId) : null;
    if (!perfilId || !clinica || dono) { setSuporteNovo(false); return; }
    let vivo = true;
    const conferir = () => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      void suporteRespondeu(clinica).then((sim) => { if (vivo) setSuporteNovo(sim); }).catch(() => undefined);
    };
    conferir();
    const timer = window.setInterval(conferir, 120_000);
    return () => { vivo = false; window.clearInterval(timer); };
  }, [perfilId, ctxActiveId, dono, emAjuda]);

  useEffect(() => {
    const onPatch = (ev: Event) => {
      const { nome, cargo, foto_url, precisa_trocar_senha } = (ev as CustomEvent<ProfileSessionSnapshot>).detail;
      // Só o que se vê e o fim do primeiro acesso. Nível e dono vêm do banco, nunca do aviso de outra tela.
      const mudou = Object.fromEntries(Object.entries({ nome, cargo, foto_url, precisa_trocar_senha }).filter(([, v]) => v !== undefined));
      const next = { ...perfilRef.current, ...mudou };
      perfilRef.current = next;
      setPerfil((p) => ({ ...p, ...mudou }));
    };
    window.addEventListener(PROFILE_PATCH_EVENT, onPatch);
    return () => window.removeEventListener(PROFILE_PATCH_EVENT, onPatch);
  }, []);

  // Logo depois de entrar ninguém sabe o que a pessoa pode. O menu espera um instante em vez de mostrar itens que
  // vão sumir; se a resposta não vem, mostra todos, porque quem recusa é o banco.
  const [semResposta, setSemResposta] = useState(false);
  useEffect(() => {
    if (acesso.conhecido) {
      setSemResposta(false);
      return;
    }
    const relogio = window.setTimeout(() => setSemResposta(true), ESPERA_DO_MENU_MS);
    return () => window.clearTimeout(relogio);
  }, [acesso.conhecido]);

  /** Equipe só serve a quem administra: sem conferir, a tela abriria para dizer que não pode. */
  const noMenu = (href: string) => {
    if (href === '/ajustes/equipe' && !administraAqui) return false;
    return (acesso.conhecido || semResposta || !moduleForPath(href)) && podeAbrir(acesso, href);
  };
  // Tela que a pessoa não pode ver nem chega a montar enquanto ela é levada ao Início.
  const barrada = acesso.pronto && Boolean(ctxActiveId) && !podeAbrir(acesso, pathname);

  if (ehPaginaPublica(pathname)) return <>{children}</>;
  if (desligada) {
    return (
      <AcessoDesativado
        onTentar={async () => {
          // No aplicativo a cópia do computador só sabe da volta depois de sincronizar.
          await sincronizarAgoraUI();
          return (await conferirAcesso.current?.()) ?? false;
        }}
      />
    );
  }
  // Onboarding, senha e troca de clínica: layout limpo, sem barra lateral.
  if (ehTelaSemCasca(pathname)) return <ContextoAcesso.Provider value={acesso}>{children}</ContextoAcesso.Provider>;
  // Spinner bloqueante só sem o cookie de login (primeiro acesso) ou a caminho da tela de entrada. Com o cookie, a
  // conferência acontece por trás e a tela não pisca.
  if (loading || (!session && !hasAuthCookie())) return <Carregando />;

  return (
    <ContextoAcesso.Provider value={acesso}>
      <PatientSlideOverProvider>
        <PatientActionModalProvider>
          <BentoShell
            sidebarNav={{
              podeAbrir: noMenu,
              conversasBadge: conversasNovas,
              // Só aparece para quem é dono de verdade (veio do banco).
              // O cache em sessionStorage é apenas otimização de pintura e
              // nunca decide sozinho.
              showPainelSaas: dono,
              showAssinatura: administraAqui,
              tarefasBadge: tarefasPendentes,
              suporteNovo,
              profilePhotoUrl: fotoPerfil,
              profileName: perfil?.nome ?? null,
            }}
          >
            {barrada ? null : children}
          </BentoShell>
          <Suspense fallback={null}><AvisoAcessoNegado /></Suspense>
          <Omnibar moduleAccess={acesso.mapa} isAdmin={acesso.admin} />
          <EmpurraoGoogle />
        </PatientActionModalProvider>
      </PatientSlideOverProvider>
    </ContextoAcesso.Provider>
  );
}
