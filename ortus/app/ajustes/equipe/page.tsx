'use client';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { clinicScope, readRouteCache, writeRouteCache } from '@/lib/routeListCache';
import { readProfileSession } from '@/lib/profileSession';
import { useSearchParams } from 'next/navigation';
import { dados as tabelas, usuarioDaSessao } from '@/lib/local/consulta';
import { sincronizarAgoraUI } from '@/lib/local/cliente';
import { useClinica, getClinicLabel } from '@/app/context/ClinicaContext';
import { chamarApi } from '@/lib/apiAutenticada';
import { buscarUsoDoPlano } from '@/lib/assinaturaCliente';
import { textoDoLimite, type UsoDoPlano } from '@/lib/assinaturas';
import { fetchUserEquipe } from '@/lib/clinicScoped';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { useModulos } from '@/lib/useModulos';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import Modal from '@/components/ui/Modal';
import Aviso from '@/components/ui/Aviso';
import CustomSelect from '@/components/ui/CustomSelect';
import { opcoesDeClinica } from '@/components/ui/opcoesDeClinica';
import { useAoVoltar } from '@/components/ui/useAoVoltar';
import { ConviteStatusBadge } from '@/components/forms/ConviteEquipeCard';
import {
    Loader2, X, ShieldCheck, Copy, Check,
    AlertTriangle, ArrowUpDown, Pencil, Plus, ChevronRight, ChevronDown,
} from 'lucide-react';
import {
    cancelarConviteEquipe,
    conviteErroSemConta,
    enviarConviteEquipe,
    formatarDataConvite,
    listarConvitesEquipe,
    listarMeusConvites,
    mensagemErroConvite,
    obterStatusConvite,
    type ConviteEquipe,
    type MeuConvite,
    avisarConvitePorEmail,
} from '@/lib/convites';
import { CONVITES_EVENTO } from '@/lib/useConvitesRecebidos';
import type { ComissaoRegra } from '@/lib/types/permissions';
import EditorDaPessoa, { type AbaDoEditor } from './EditorDaPessoa';
import {
    GATILHOS_COMISSAO, TIPOS_COMISSAO, administraNaEquipe, agendaDoCargo, formatarValorComissao, lerValorComissao, opcoesDeCargo,
    papelNaEquipe, rotuloGatilho, situacaoNaEquipe, valorComissaoNoCampo, type PessoaDaEquipe as Profissional,
} from './regrasEquipe';

const cardShell = 'rounded-[1.35rem] bg-white sm:rounded-[1.5rem]';

function iniciaisDe(nome: string) {
    const partes = nome.trim().split(/\s+/);
    return ((partes[0]?.[0] || '') + (partes[1]?.[0] || '')).toUpperCase() || '?';
}

function Revelar({ aberto, children, comoLinha = false }: { aberto: boolean; children: ReactNode; comoLinha?: boolean }) {
    const [vivo, setVivo] = useState(aberto);
    const [abertoVisual, setAbertoVisual] = useState(false);

    useEffect(() => {
        if (aberto) {
            setVivo(true);
            const quadro = requestAnimationFrame(() => setAbertoVisual(true));
            return () => cancelAnimationFrame(quadro);
        }
        setAbertoVisual(false);
        const timer = window.setTimeout(() => setVivo(false), 220);
        return () => window.clearTimeout(timer);
    }, [aberto]);

    if (!vivo && !aberto) return null;

    const miolo = (
        <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${abertoVisual ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
            <div className="overflow-hidden">
                {children}
            </div>
        </div>
    );

    if (!comoLinha) return miolo;

    return (
        <tr>
            <td colSpan={5} className="p-0">{miolo}</td>
        </tr>
    );
}

function AvatarEquipe({ nome, foto, tamanho = 'h-9 w-9' }: { nome: string; foto?: string | null; tamanho?: string }) {
    return (
        <span className={`flex ${tamanho} shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#f3f4f1] text-[11px] font-medium text-neutral-500`}>
            {foto ? <img src={foto} alt="" className="h-full w-full object-cover" /> : iniciaisDe(nome)}
        </span>
    );
}

const EQUIPE_CACHE_KEY = 'ortus:equipe:v2';
const COMISSOES_CACHE_KEY = 'ortus:equipe:comissoes:v2';
const CONVITES_CACHE_KEY = 'ortus:equipe:convites:v1';

function readEquipeBoot(): Profissional[] | null {
    if (typeof localStorage === 'undefined') return null;
    const cid = localStorage.getItem('ortus_clinica_id');
    const clinicId = !cid || cid === 'all' || cid === 'todas' ? 'all' : cid;
    return readRouteCache<Profissional[]>(EQUIPE_CACHE_KEY, clinicScope(clinicId));
}

type RegraNaLista = ComissaoRegra & { profissionais?: { nome: string; foto_url?: string | null } | null };
type QuemSou = { id: number; is_super_admin?: boolean | null };

export default function EquipePage() {
    const searchParams = useSearchParams();
    const { clinics, loading: clinicLoading, activeClinicId, activeClinic } = useClinica();
    const { pronto, admin, administra } = useModulos();
    // Limite de profissionais do plano da rede (só o administrador da matriz recebe).
    const [usoPlano, setUsoPlano] = useState<UsoDoPlano | null>(null);
    useEffect(() => {
        let vivo = true;
        setUsoPlano(null);
        if (!activeClinicId || activeClinicId === 'all') return () => { vivo = false; };
        void buscarUsoDoPlano(String(activeClinicId)).then((uso) => { if (vivo) setUsoPlano(uso); });
        return () => { vivo = false; };
    }, [activeClinicId]);
    const equipeNoLimite = Boolean(usoPlano?.limite_profissionais && usoPlano.profissionais >= usoPlano.limite_profissionais);
    const { showAlert, showConfirm } = useCustomAlert();

    // Convidado de outra rede não administra a equipe desta clínica (o banco também recusa). Em "Todas as clínicas"
    // basta administrar uma: cada ação confere a unidade dela.
    const administraAqui = activeClinicId === 'all' ? clinics.some((c) => administra(c.id)) : admin;
    // Só diz que a pessoa não pode depois de o banco responder. Antes disso a tela mostra o que estava guardado.
    const isAdmin = pronto && administraAqui;
    const barrado = pronto && !administraAqui;
    const minhasUnidades = clinics.filter((c) => administra(c.id));

    const bootEquipe = readEquipeBoot();
    const jaCarregou = useRef(!!bootEquipe?.length);
    const fetchGen = useRef(0);
    const [profissionais, setProfissionais] = useState<Profissional[]>(() => bootEquipe ?? []);
    const [loading, setLoading] = useState(() => !(bootEquipe?.length));
    const [erroEquipe, setErroEquipe] = useState<string | null>(null);
    const [quemSou, setQuemSou] = useState<QuemSou | null>(null);
    const [ordenacao, setOrdenacao] = useState<{ campo: 'nome' | 'cargo' | 'unidades' | 'status'; dir: 'asc' | 'desc' }>({ campo: 'nome', dir: 'asc' });

    // Modal de criação
    const [modalOpen, setModalOpen] = useState(false);
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const [form, setForm] = useState({
        nome: '', email: '', cargo: '', clinicas: [] as string[], mensagem: '',
    });

    // Modal final com credenciais
    const [credenciais, setCredenciais] = useState<{
        email: string; senha: string; nome: string; avisoEmail?: string; avisoFalhou?: boolean; avisoPermissoes?: string;
    } | null>(null);
    const [copiado, setCopiado] = useState<'email' | 'senha' | 'tudo' | null>(null);

    // Convites de equipe enviados / recebidos
    const [convites, setConvites] = useState<ConviteEquipe[]>(() => readRouteCache<ConviteEquipe[]>(CONVITES_CACHE_KEY, 'equipe') ?? []);
    const [convitesLoading, setConvitesLoading] = useState(() => !readRouteCache<ConviteEquipe[]>(CONVITES_CACHE_KEY, 'equipe'));
    const [convitesErro, setConvitesErro] = useState<string | null>(null);
    const [conviteCancelandoId, setConviteCancelandoId] = useState<number | null>(null);
    const [meusConvites, setMeusConvites] = useState<MeuConvite[]>([]);

    // Editor de uma pessoa. `vez` faz ele nascer de novo a cada abertura; ao fechar, a pessoa fica até a janela sumir.
    const [editor, setEditor] = useState<{ vez: number; pessoa: Profissional; aba: AbaDoEditor } | null>(null);
    const [editorAberto, setEditorAberto] = useState(false);
    const [editorSujo, setEditorSujo] = useState(false);

    const comissaoScope = activeClinicId && activeClinicId !== 'all' ? String(activeClinicId) : null;
    const bootComissoes = comissaoScope ? readRouteCache<RegraNaLista[]>(COMISSOES_CACHE_KEY, comissaoScope) : null;
    const [comissoesConsolidadas, setComissoesConsolidadas] = useState<RegraNaLista[]>(() => bootComissoes ?? []);
    const [comissoesConsolidadasLoading, setComissoesConsolidadasLoading] = useState(() => !bootComissoes);
    const [comissoesFalharam, setComissoesFalharam] = useState(false);
    const [comissaoAbertaId, setComissaoAbertaId] = useState<string | null>(null);
    const [linhaEditandoId, setLinhaEditandoId] = useState<string | null>(null);
    const [linhaForm, setLinhaForm] = useState({ gatilho: GATILHOS_COMISSAO[0].value as string, tipo: TIPOS_COMISSAO[0].value, valor: '' });
    const [linhaSalvando, setLinhaSalvando] = useState(false);
    const [aviso, setAviso] = useState<string | null>(null);
    const avisoTimer = useRef<number | null>(null);

    function avisar(mensagem: string) {
        setAviso(mensagem);
        if (avisoTimer.current) window.clearTimeout(avisoTimer.current);
        avisoTimer.current = window.setTimeout(() => setAviso(null), 2600);
    }

    const clinicaIdNumerica = useMemo(() => (activeClinicId && activeClinicId !== 'all' ? Number(activeClinicId) : null), [activeClinicId]);

    const clinicasPermitidasIds = useMemo(
        () => clinics
            .map((clinica) => Number(clinica.id))
            .filter((id) => Number.isFinite(id)),
        [clinics],
    );
    const clinicasPermitidasChave = useMemo(
        () => clinicasPermitidasIds.map(String).sort().join(','),
        [clinicasPermitidasIds],
    );
    const clinicasPorId = useMemo(
        () => new Map(clinics.map((clinica) => [String(clinica.id), clinica])),
        [clinics],
    );

    useEffect(() => {
        if (clinicLoading) return;
        const cached = readRouteCache<Profissional[]>(EQUIPE_CACHE_KEY, clinicScope(activeClinicId));
        if (cached?.length) {
            setProfissionais(cached);
            setLoading(false);
        }
        void carregar({ silent: !!cached?.length });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clinicLoading, activeClinicId]);

    async function carregar(opts?: { silent?: boolean }) {
        const gen = ++fetchGen.current;
        if (!opts?.silent) setLoading(true);
        try {
            const user = await usuarioDaSessao();
            // Login vencido com a internet fora: não ler não é o mesmo que não haver ninguém.
            if (!user) throw new Error('sem login');

            const { data: meu, error } = await tabelas.from('profissionais')
                .select('id, is_super_admin')
                .eq('user_id', user.id)
                .maybeSingle();
            if (error) throw error;
            if (gen === fetchGen.current && meu) setQuemSou({ id: Number(meu.id), is_super_admin: meu.is_super_admin });

            const lista = (await fetchUserEquipe({ exigir: true })) as Profissional[];
            if (gen !== fetchGen.current) return;

            setProfissionais(lista);
            setErroEquipe(null);
            writeRouteCache(EQUIPE_CACHE_KEY, clinicScope(activeClinicId), lista);
            jaCarregou.current = true;
        } catch (e) {
            if (gen !== fetchGen.current) return;
            console.error('[Equipe] lista:', e);
            // Fica na tela o que já estava: lista vazia por falha de leitura diria que não há ninguém.
            setErroEquipe(fraseDeErro(e, 'Não foi possível carregar a equipe. Confira a internet e tente de novo.'));
        }
        if (gen === fetchGen.current) setLoading(false);
    }

    function abrirModal() {
        setErro(null);
        // Já marca a unidade do menu, ou a única que há para marcar.
        const doMenu = minhasUnidades.find((c) => Number(c.id) === clinicaIdNumerica) ?? (minhasUnidades.length === 1 ? minhasUnidades[0] : null);
        setForm({ nome: '', email: '', cargo: '', clinicas: doMenu ? [String(doMenu.id)] : [], mensagem: '' });
        setModalOpen(true);
    }

    function toggleClinica(id: string) {
        setForm((f) => ({
            ...f,
            clinicas: f.clinicas.includes(id) ? f.clinicas.filter((x) => x !== id) : [...f.clinicas, id],
        }));
    }

    async function salvar(e: React.FormEvent) {
        e.preventDefault();
        if (salvando) return;
        setErro(null);

        const nome = form.nome.trim();
        const email = form.email.trim().toLowerCase();
        const clinicaIds = form.clinicas
            .map((id) => Number(id))
            .filter((id) => Number.isFinite(id));

        if (!nome || !email) {
            setErro('Nome e e-mail são obrigatórios.');
            return;
        }
        // Em branco de propósito: um cargo já escolhido passava sem ninguém ver, e é ele que diz qual agenda a pessoa vê.
        if (!form.cargo) {
            setErro('Escolha o cargo da pessoa.');
            return;
        }
        if (form.clinicas.length === 0) {
            setErro('Selecione pelo menos uma unidade.');
            return;
        }

        setSalvando(true);
        try {
            // Se o e-mail já pertence a uma conta Ortus, o caminho correto é o
            // convite: nunca recriamos nem vinculamos a conta existente sem consentimento.
            let conviteCriado = false;
            let conviteId: number | null = null;
            try {
                const convite = await enviarConviteEquipe({
                    email,
                    clinicaIds,
                    cargo: form.cargo,
                    mensagem: form.mensagem.trim() || null,
                });
                conviteCriado = true;
                conviteId = convite?.id ?? null;
            } catch (error) {
                if (!conviteErroSemConta(error)) {
                    setErro(mensagemErroConvite(error, 'Não foi possível enviar o convite.'));
                    return;
                }
                // P0002: e-mail sem conta Ortus → segue para a criação normal.
            }

            if (conviteCriado) {
                // O aceite em Meu perfil só passa depois que a pessoa abre o link deste
                // e-mail (o banco confere). Só dizemos que saiu quando a Resend confirmou.
                const aviso = conviteId != null ? await avisarConvitePorEmail(conviteId, 'convite') : { enviado: false, erro: 'Convite sem identificador.' };
                setModalOpen(false);
                if (aviso.enviado) {
                    await showAlert(
                        `Convite enviado para ${email}. Para aceitar, a pessoa abre o link do e-mail com a conta dela no Ortus e responde em Meu perfil.`,
                        { title: 'Convite enviado', type: 'success' },
                    );
                } else {
                    await showAlert(
                        `O convite para ${email} foi criado, mas o e-mail não saiu, e sem o link dele a pessoa não consegue aceitar. Para tentar de novo, adicione a pessoa outra vez com o mesmo e-mail. Motivo: ${aviso.erro}`,
                        { title: 'Convite criado, e-mail não enviado', type: 'warning' },
                    );
                }
                await carregar({ silent: true });
                await carregarConvites();
                return;
            }

            // Fluxo antigo: e-mail sem conta, cria o usuário com senha temporária.
            const { ok, dados } = await chamarApi<{
                success?: boolean;
                email?: string;
                senha_temporaria?: string;
                email_enviado?: boolean;
                email_erro?: string;
                warning?: string;
            }>('/api/admin/criar-usuario', { metodo: 'POST', corpo: { nome, email, cargo: form.cargo, clinicas: form.clinicas } });
            if (!ok || !dados.success || !dados.email || !dados.senha_temporaria) {
                setErro(dados.error || 'Não foi possível criar o acesso. Tente de novo em instantes.');
                return;
            }

            setModalOpen(false);
            setCredenciais({
                nome,
                email: dados.email,
                senha: dados.senha_temporaria,
                avisoFalhou: dados.email_enviado !== true,
                avisoEmail: dados.email_enviado === true
                    ? 'Avisamos a pessoa por e-mail que o acesso existe. A senha não vai no e-mail: é você quem entrega.'
                    : `O e-mail de aviso não saiu${dados.email_erro ? ` (${dados.email_erro})` : ''}. Avise a pessoa você mesmo.`,
                avisoPermissoes: dados.warning,
            });
            // No aplicativo a pessoa nasceu na nuvem: a cópia do computador busca antes de a lista ser lida.
            await sincronizarAgoraUI();
            await carregar({ silent: true });
        } catch (e: unknown) {
            setErro(fraseDeErro(e, 'Não foi possível concluir. Confira a internet e tente de novo.'));
        } finally {
            setSalvando(false);
        }
    }

    async function carregarConvites() {
        if (!isAdmin) return;
        setConvitesErro(null);
        try {
            const lista = await listarConvitesEquipe(clinicasPermitidasIds, { todas: quemSou?.is_super_admin === true });
            setConvites(lista);
            writeRouteCache(CONVITES_CACHE_KEY, 'equipe', lista);
        } catch (error) {
            setConvitesErro(mensagemErroConvite(error, 'Não foi possível carregar os convites de equipe.'));
        } finally {
            setConvitesLoading(false);
        }
    }

    async function carregarMeusConvites() {
        if (!isAdmin) return;
        try {
            const lista = await listarMeusConvites();
            setMeusConvites(lista.filter((convite) => obterStatusConvite(convite) === 'pendente'));
        } catch {
            setMeusConvites([]);
        }
    }

    async function cancelarConvite(convite: ConviteEquipe) {
        if (conviteCancelandoId !== null) return;
        const confirmou = await showConfirm(
            `Cancelar o convite enviado para ${convite.convidado_email}? A pessoa não conseguirá mais aceitá-lo.`,
            { title: 'Cancelar convite', type: 'warning', confirmLabel: 'Cancelar convite', cancelLabel: 'Voltar' },
        );
        if (!confirmou) return;

        setConviteCancelandoId(convite.id);
        try {
            await cancelarConviteEquipe(convite.id);
            setConvites((prev) => prev.map((item) => (
                item.id === convite.id
                    ? { ...item, status: 'cancelado', respondido_em: new Date().toISOString() }
                    : item
            )));
            await showAlert(
                'Convite cancelado. A pessoa não verá mais o convite no perfil.',
                { title: 'Convite cancelado', type: 'success' },
            );
        } catch (error) {
            await showAlert(
                mensagemErroConvite(error, 'Não foi possível cancelar o convite.'),
                { title: 'Erro ao cancelar convite', type: 'error' },
            );
        } finally {
            setConviteCancelandoId(null);
        }
    }

    function nomeClinicasDoConvite(ids: Array<number | string>): string {
        if (ids.length === 0) return 'Unidade não informada';
        return ids
            .map((id) => clinicasPorId.get(String(id))?.nome || `Unidade #${id}`)
            .join(', ');
    }

    async function copiar(tipo: 'email' | 'senha' | 'tudo') {
        if (!credenciais) return;
        const texto =
            tipo === 'email' ? credenciais.email :
            tipo === 'senha' ? credenciais.senha :
            `E-mail: ${credenciais.email}\nSenha temporária: ${credenciais.senha}`;
        try {
            await navigator.clipboard.writeText(texto);
            setCopiado(tipo);
            setTimeout(() => setCopiado(null), 1800);
        } catch {
            avisar('O navegador não deixou copiar. Anote os dados.');
        }
    }

    function abrirEditor(pessoa: Profissional) {
        const pedida = searchParams.get('aba');
        const aba: AbaDoEditor = pedida === 'comissao' || pedida === 'horarios' ? pedida : 'permissoes';
        setEditorSujo(false);
        setEditor((antes) => ({ vez: (antes?.vez ?? 0) + 1, pessoa, aba }));
        setEditorAberto(true);
    }

    const fecharEditor = useCallback(() => setEditorAberto(false), []);

    function pessoaMudou(mudanca: Partial<Profissional>) {
        const id = editor?.pessoa.id;
        if (id === undefined) return;
        const aplicar = (p: Profissional) => (Object.entries(mudanca).every(([campo, valor]) => p[campo as keyof Profissional] === valor) ? p : { ...p, ...mudanca });
        setEditor((antes) => (antes && antes.pessoa.id === id ? { ...antes, pessoa: aplicar(antes.pessoa) } : antes));
        setProfissionais((lista) => lista.map((p) => (p.id === id ? aplicar(p) : p)));
    }

    /** `mensagem` tem várias frases: não cabe no aviso que some sozinho. */
    async function pessoaRetirada(mensagem: string) {
        setEditorSujo(false);
        setEditorAberto(false);
        window.dispatchEvent(new CustomEvent('ortus:equipe-changed'));
        void showAlert(mensagem, { title: 'Acesso retirado', type: 'success' });
        await sincronizarAgoraUI();
        await carregar({ silent: true });
        await carregarConvites();
    }

    const lerRegrasAtivas = useCallback(async (clinica: number) => {
        const { data, error } = await tabelas.from('comissoes_regras')
            .select('*, profissionais(nome, foto_url)')
            .eq('clinica_id', clinica)
            .eq('ativo', true)
            .order('profissional_id');
        if (error) throw error;
        const linhas = (data || []) as RegraNaLista[];
        writeRouteCache(COMISSOES_CACHE_KEY, String(clinica), linhas);
        return linhas;
    }, []);

    const recarregarRegras = useCallback(async () => {
        if (!clinicaIdNumerica) return;
        try {
            const linhas = await lerRegrasAtivas(clinicaIdNumerica);
            setComissoesConsolidadas(linhas);
            setComissoesFalharam(false);
        } catch {
            setComissoesFalharam(true);
        }
    }, [clinicaIdNumerica, lerRegrasAtivas]);

    useEffect(() => {
        setLinhaEditandoId(null);
        if (!clinicaIdNumerica) {
            setComissoesConsolidadas([]);
            setComissoesConsolidadasLoading(false);
            return;
        }
        const cached = readRouteCache<RegraNaLista[]>(COMISSOES_CACHE_KEY, String(clinicaIdNumerica));
        setComissoesConsolidadas(cached ?? []);
        setComissoesConsolidadasLoading(!cached);
        let ativo = true;
        lerRegrasAtivas(clinicaIdNumerica)
            .then((linhas) => {
                if (!ativo) return;
                setComissoesConsolidadas(linhas);
                setComissoesFalharam(false);
            })
            .catch((error) => {
                console.error('[Equipe] regras de comissão:', error);
                if (ativo) setComissoesFalharam(true);
            })
            .finally(() => { if (ativo) setComissoesConsolidadasLoading(false); });
        return () => { ativo = false; };
    }, [clinicaIdNumerica, lerRegrasAtivas]);

    // A lista não acompanha sozinha o que outra pessoa mudou enquanto a aba estava parada.
    useAoVoltar(() => {
        void carregar({ silent: true });
        void carregarConvites();
        void recarregarRegras();
    });

    const campoClasse = 'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';

    useEffect(() => {
        // Antes de saber quem administra, fica o que estava guardado.
        if (!pronto) return;
        if (!isAdmin) {
            setConvites([]);
            setMeusConvites([]);
            return;
        }
        void carregarConvites();
        void carregarMeusConvites();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pronto, isAdmin, clinicasPermitidasChave, quemSou?.is_super_admin]);

    useEffect(() => {
        if (!isAdmin) return;
        const atualizar = () => { void carregarMeusConvites(); };
        window.addEventListener(CONVITES_EVENTO, atualizar);
        return () => window.removeEventListener(CONVITES_EVENTO, atualizar);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAdmin]);

    const convitesOrdenados = [...convites].sort((a, b) => {
        const aPendente = obterStatusConvite(a) === 'pendente' ? 0 : 1;
        const bPendente = obterStatusConvite(b) === 'pendente' ? 0 : 1;
        if (aPendente !== bPendente) return aPendente - bPendente;
        return new Date(b.criado_em).getTime() - new Date(a.criado_em).getTime();
    });
    const convitesPendentesEnviados = convites.filter((convite) => obterStatusConvite(convite) === 'pendente').length;

    const totalAtivos = profissionais.length;
    const totalAdmins = profissionais.filter(administraNaEquipe).length;
    const pendentesSenha = profissionais.filter((p) => p.precisa_trocar_senha).length;
    /** A leitura falhou e não há nada guardado: contar aqui seria dizer zero. */
    const semNumeros = erroEquipe !== null && profissionais.length === 0;

    function alternarOrdem(campo: 'nome' | 'cargo' | 'unidades' | 'status') {
        setOrdenacao((prev) => prev.campo === campo ? { campo, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { campo, dir: 'asc' });
    }

    async function salvarLinha(regra: ComissaoRegra) {
        if (linhaSalvando) return;
        const lido = lerValorComissao(linhaForm.tipo, linhaForm.valor);
        if ('erro' in lido) {
            void showAlert(lido.erro, { type: 'warning' });
            return;
        }
        setLinhaSalvando(true);
        try {
            const { data, error } = await tabelas.from('comissoes_regras')
                .update({ gatilho: linhaForm.gatilho, tipo: linhaForm.tipo, valor: lido.valor })
                .eq('id', regra.id)
                .select('id');
            if (error) throw error;
            if (!data?.length) {
                await showAlert('A regra não mudou. Só o administrador desta unidade mexe na comissão.', { type: 'error' });
                return;
            }
            setLinhaEditandoId(null);
            avisar('Regra atualizada.');
            await recarregarRegras();
        } catch (err) {
            console.error(err);
            await showAlert(fraseDeErro(err, 'Não foi possível salvar a regra de comissão. Confira a internet e tente de novo.'), { type: 'error' });
        } finally {
            setLinhaSalvando(false);
        }
    }

    const profissionaisOrdenados = [...profissionais].sort((a, b) => {
        const valor = (p: Profissional) => {
            if (ordenacao.campo === 'cargo') return p.cargo || '';
            if (ordenacao.campo === 'unidades') return (p.clinicas || []).map((c) => c.nome).sort((x, y) => x.localeCompare(y, 'pt-BR'))[0] || '';
            if (ordenacao.campo === 'status') return situacaoNaEquipe(p).rotulo;
            return p.nome || '';
        };
        const cmp = valor(a).localeCompare(valor(b), 'pt-BR', { sensitivity: 'base' });
        return ordenacao.dir === 'asc' ? cmp : -cmp;
    });

    const kpiLoading = loading && !jaCarregou.current;

    function abrirLinha(regra: ComissaoRegra) {
        setLinhaEditandoId(regra.id);
        setLinhaForm({ gatilho: regra.gatilho, tipo: regra.tipo, valor: valorComissaoNoCampo(regra.valor) });
    }

    function renderRegras(profissionalId: string | number) {
        if (!clinicaIdNumerica) {
            return <p className="px-1 py-2 text-sm text-neutral-400">Selecione uma clínica para ver as comissões.</p>;
        }
        const regras = comissoesConsolidadas.filter((regra) => String(regra.profissional_id) === String(profissionalId));
        if (comissoesConsolidadasLoading && regras.length === 0) {
            return <div className="h-10 animate-pulse rounded-md bg-neutral-50" />;
        }
        const falhou = comissoesFalharam && (
            <p className="px-1 py-2 text-sm text-neutral-500">
                {regras.length ? 'Não foi possível atualizar as comissões.' : 'Não foi possível carregar as comissões.'}{' '}
                <button type="button" onClick={() => void recarregarRegras()} className="font-medium text-neutral-900 underline underline-offset-2">Tentar de novo</button>
            </p>
        );
        if (regras.length === 0) return falhou || <p className="px-1 py-2 text-sm text-neutral-400">Nenhuma regra de comissão.</p>;
        const opcoesGatilho = GATILHOS_COMISSAO.map((item) => ({ value: item.value, label: item.label }));
        const opcoesTipo = TIPOS_COMISSAO.map((item) => ({ value: item.value, label: item.label }));
        return (
            <div className="space-y-1.5">
                {falhou}
                <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_6.5rem_4.5rem] gap-2 px-1 text-[11px] font-medium text-neutral-400 sm:grid">
                    <span>Gatilho</span>
                    <span>Tipo</span>
                    <span className="text-right">Valor</span>
                    <span className="sr-only">Editar</span>
                </div>
                {regras.map((regra) => linhaEditandoId === regra.id ? (
                    <div key={regra.id} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_6.5rem_4.5rem] sm:items-center">
                        <CustomSelect size="sm" value={linhaForm.gatilho} onChange={(valor) => setLinhaForm((atual) => ({ ...atual, gatilho: valor }))} options={opcoesGatilho} />
                        <CustomSelect size="sm" value={linhaForm.tipo} onChange={(valor) => setLinhaForm((atual) => ({ ...atual, tipo: valor }))} options={opcoesTipo} />
                        <input type="text" inputMode="decimal" value={linhaForm.valor} onChange={(event) => setLinhaForm((atual) => ({ ...atual, valor: event.target.value }))} className={campoClasse} aria-label="Valor" />
                        <div className="flex justify-end gap-1">
                            <button type="button" aria-label="Salvar" onClick={() => void salvarLinha(regra)} disabled={linhaSalvando} className="inline-flex h-10 w-10 items-center justify-center rounded-md bg-neutral-900 text-white hover:bg-neutral-800 disabled:opacity-40">
                                {linhaSalvando ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                            </button>
                            <button type="button" aria-label="Cancelar" onClick={() => setLinhaEditandoId(null)} className="inline-flex h-10 w-10 items-center justify-center rounded-md text-neutral-500 hover:bg-white hover:text-neutral-900">
                                <X size={14} />
                            </button>
                        </div>
                    </div>
                ) : (
                    <div key={regra.id} className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto_2.5rem] items-center gap-2 px-1 py-1 text-xs">
                        <span className="truncate text-neutral-700">{rotuloGatilho(regra.gatilho)}</span>
                        <span className="truncate capitalize text-neutral-500">{regra.tipo?.replace('_', ' ')}</span>
                        <span className="text-right tabular-nums text-neutral-800">{formatarValorComissao(regra.tipo, Number(regra.valor))}</span>
                        <button type="button" aria-label="Editar comissão" onClick={() => abrirLinha(regra)} className="inline-flex h-8 w-8 items-center justify-center justify-self-end rounded-md text-neutral-500 hover:bg-white hover:text-neutral-900">
                            <Pencil size={14} />
                        </button>
                    </div>
                ))}
            </div>
        );
    }

    if (barrado && !clinicLoading) {
        return (
            <div className="w-full px-4 py-10 font-poppins sm:px-6">
                <div className={`${cardShell} mx-auto max-w-lg border border-amber-200/80 p-8 text-center`}>
                    <ShieldCheck size={40} className="mx-auto mb-3 text-amber-600" />
                    <h2 className="text-lg font-semibold text-amber-900">Acesso restrito</h2>
                    <p className="mt-1 text-sm text-amber-800/90">Apenas administradores podem gerenciar a equipe.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5 lg:overflow-hidden">
            <Aviso mensagem={aviso} />
            <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                    <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">
                        Equipe
                        <span className="hidden text-neutral-400 md:inline"> · {activeClinic ? getClinicLabel(activeClinic) : 'Todas as clínicas'}</span>
                    </h1>
                    <p className="mt-1 text-sm text-neutral-500 sm:text-base">
                        <span className="tabular-nums text-neutral-900">{semNumeros ? '—' : totalAtivos}</span> {totalAtivos === 1 ? 'profissional' : 'profissionais'}
                        {' · '}
                        <span className="tabular-nums text-neutral-900">{semNumeros ? '—' : totalAdmins}</span> {totalAdmins === 1 ? 'gestor' : 'gestores'}
                        {' · '}
                        <span className="tabular-nums text-neutral-900">{semNumeros ? '—' : pendentesSenha}</span> com senha provisória
                    </p>
                    {usoPlano?.limite_profissionais ? (
                        <p className={`mt-1 text-xs ${equipeNoLimite ? 'text-amber-700' : 'text-neutral-500'}`}>
                            Plano {usoPlano.plano_nome || usoPlano.plano}: {textoDoLimite(usoPlano.profissionais, usoPlano.limite_profissionais, 'profissional', 'profissionais')}.
                            {equipeNoLimite && ' A equipe está completa: para incluir mais pessoas, fale com o suporte do Ortus para mudar de plano.'}
                        </p>
                    ) : null}
                </div>
                <button
                    type="button"
                    onClick={abrirModal}
                    disabled={!isAdmin}
                    className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-10"
                >
                    <Plus size={16} /> Adicionar
                </button>
            </div>

            {meusConvites.length > 0 && (
                <Link
                    href="/perfil#convites"
                    className="flex shrink-0 items-center justify-between gap-3 rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm hover:bg-neutral-50"
                >
                    <span className="min-w-0 truncate">
                        {meusConvites.length === 1
                            ? 'Você tem 1 convite de equipe aguardando resposta.'
                            : `Você tem ${meusConvites.length} convites de equipe aguardando resposta.`}
                    </span>
                    <span className="shrink-0 text-xs font-medium text-neutral-500">Meu perfil</span>
                </Link>
            )}

            <div className="flex flex-col gap-3 lg:min-h-0 lg:flex-1">
            <section className="flex shrink-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white lg:min-h-0 lg:flex-1 lg:shrink">
                <div className="shrink-0 px-3 pt-3">
                    <h2 className="text-base font-semibold text-neutral-900">Colaboradores</h2>
                    {erroEquipe && (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                            <span className="min-w-0">{erroEquipe}{profissionais.length > 0 ? ' A lista abaixo é a última que chegou.' : ''}</span>
                            <button type="button" onClick={() => void carregar({ silent: profissionais.length > 0 })} className="shrink-0 font-medium underline underline-offset-2">Tentar de novo</button>
                        </div>
                    )}
                </div>

                {kpiLoading ? (
                    <div className="space-y-2 p-3">
                        {Array.from({ length: 6 }).map((_, i) => (
                            <div key={i} className="h-10 animate-pulse rounded-md bg-neutral-50" />
                        ))}
                    </div>
                ) : (
                <>
                {/* Celular: cada pessoa é uma linha inteira tocável. A tabela de quatro colunas não cabia sem rolar para o lado. */}
                <ul className="divide-y divide-black/5 md:hidden">
                    {profissionaisOrdenados.map((p) => {
                        const aberta = comissaoAbertaId === String(p.id);
                        return (
                        <li key={p.id}>
                            <div className="flex items-center">
                                <button type="button" onClick={() => abrirEditor(p)} disabled={!isAdmin} className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left active:bg-neutral-50">
                                    <AvatarEquipe nome={p.nome} foto={p.foto_url} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-sm font-medium text-neutral-900">{p.nome}</span>
                                        <span className="block truncate text-xs text-neutral-500">{[p.cargo, papelNaEquipe(p)].filter(Boolean).join(' · ') || 'Sem cargo'}</span>
                                        <span className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-neutral-600">
                                            <span className={`h-1.5 w-1.5 rounded-full ${situacaoNaEquipe(p).ponto}`} />
                                            {situacaoNaEquipe(p).rotulo}
                                        </span>
                                    </span>
                                    <ChevronRight size={18} className="shrink-0 text-neutral-300" aria-hidden />
                                </button>
                                <button
                                    type="button"
                                    aria-expanded={aberta}
                                    aria-label={aberta ? `Recolher comissões de ${p.nome}` : `Ver comissões de ${p.nome}`}
                                    onClick={() => setComissaoAbertaId(aberta ? null : String(p.id))}
                                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-neutral-500"
                                >
                                    <ChevronDown size={18} className={`transition-transform ${aberta ? 'rotate-180' : ''}`} />
                                </button>
                            </div>
                            <Revelar aberto={aberta}>
                                <div className="pb-2 pl-[3.75rem] pr-3">{renderRegras(p.id)}</div>
                            </Revelar>
                        </li>
                        );
                    })}
                    {profissionais.length === 0 && !erroEquipe && (
                        <li className="px-4 py-10 text-center text-sm text-neutral-400">Nenhum profissional cadastrado.</li>
                    )}
                </ul>
                <div className="hidden min-h-0 flex-1 overflow-auto md:block">
                    <table className="w-full min-w-[540px] text-sm">
                    <thead className="sticky top-0 z-10 bg-white">
                        <tr className="border-b border-black/5">
                            {([
                                ['nome', 'Nome'],
                                ['cargo', 'Cargo'],
                                ['unidades', 'Unidades'],
                                ['status', 'Status'],
                            ] as const).map(([campo, label]) => (
                                <th key={campo} className={`px-4 py-2 text-left sm:px-5 ${campo === 'unidades' ? 'hidden sm:table-cell' : ''}`}>
                                    <button type="button" onClick={() => alternarOrdem(campo)} className="inline-flex items-center gap-1 text-xs font-medium text-neutral-400 hover:text-neutral-900">
                                        {label}
                                        <ArrowUpDown size={12} className={ordenacao.campo === campo ? 'text-neutral-900' : 'text-neutral-300'} />
                                    </button>
                                </th>
                            ))}
                            <th className="px-4 py-2 text-right text-xs font-medium text-neutral-400 sm:px-5">Ações</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-black/5">
                        {profissionaisOrdenados.map((p) => {
                            const aberta = comissaoAbertaId === String(p.id);
                            return (
                            <Fragment key={p.id}>
                            <tr className="hover:bg-neutral-50/60">
                                <td className="px-4 py-2.5 sm:px-5">
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            aria-expanded={aberta}
                                            aria-label={aberta ? `Recolher comissões de ${p.nome}` : `Ver comissões de ${p.nome}`}
                                            onClick={() => setComissaoAbertaId(aberta ? null : String(p.id))}
                                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
                                        >
                                            <ChevronDown size={16} className={`transition-transform ${aberta ? 'rotate-180' : ''}`} />
                                        </button>
                                        <AvatarEquipe nome={p.nome} foto={p.foto_url} />
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-medium text-neutral-900">{p.nome}</p>
                                            {papelNaEquipe(p) && (
                                                <p className="text-xs text-neutral-500">{papelNaEquipe(p)}</p>
                                            )}
                                        </div>
                                    </div>
                                </td>
                                <td className="px-4 py-2.5 text-sm text-neutral-700 sm:px-5">{p.cargo || '—'}</td>
                                <td className="hidden px-4 py-2.5 sm:table-cell sm:px-5">
                                    <p className="text-sm text-neutral-600">
                                        {(p.clinicas || []).slice(0, 3).map((c) => c.nome).join(', ') || '—'}
                                        {(p.clinicas || []).length > 3 ? ` +${(p.clinicas || []).length - 3}` : ''}
                                    </p>
                                </td>
                                <td className="px-4 py-2.5 sm:px-5">
                                    <span className="inline-flex items-center gap-1.5 text-sm text-neutral-700">
                                        <span className={`h-1.5 w-1.5 rounded-full ${situacaoNaEquipe(p).ponto}`} />
                                        {situacaoNaEquipe(p).rotulo}
                                    </span>
                                </td>
                                <td className="px-4 py-2.5 text-right sm:px-5">
                                    <button
                                        type="button"
                                        onClick={() => abrirEditor(p)}
                                        disabled={!isAdmin}
                                        className="inline-flex h-8 items-center text-sm font-medium text-neutral-600 hover:text-neutral-900 disabled:opacity-40"
                                    >
                                        Editar
                                    </button>
                                </td>
                            </tr>
                            <Revelar aberto={aberta} comoLinha>
                                <div className="px-4 pb-2 sm:px-5">
                                    <div className="pl-[5.25rem]">
                                        {renderRegras(p.id)}
                                    </div>
                                </div>
                            </Revelar>
                            </Fragment>
                            );
                        })}
                        {profissionais.length === 0 && !erroEquipe && (
                            <tr><td colSpan={5} className="px-5 py-12 text-center text-sm text-neutral-400">Nenhum profissional cadastrado.</td></tr>
                        )}
                    </tbody>
                </table>
                </div>
                </>
                )}
            </section>

            {!barrado && (
            <section className="flex max-h-64 min-h-0 shrink-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white lg:max-h-72">
                <div className="flex shrink-0 items-center justify-between gap-3 px-3 pt-3">
                    <h2 className="text-base font-semibold text-neutral-900">Convites de equipe</h2>
                    {convitesPendentesEnviados > 0 && (
                        <span className="text-xs font-medium text-neutral-400">
                            {convitesPendentesEnviados} {convitesPendentesEnviados === 1 ? 'pendente' : 'pendentes'}
                        </span>
                    )}
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
                    {convitesErro && (
                        <div className="flex items-center justify-between gap-2 py-2.5">
                            <p className="text-sm text-rose-600">{convitesErro}</p>
                            <button
                                type="button"
                                onClick={() => void carregarConvites()}
                                className="h-8 shrink-0 rounded-md px-2 text-xs font-medium text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900"
                            >
                                Tentar novamente
                            </button>
                        </div>
                    )}
                    {convitesLoading && convites.length === 0 ? (
                        <div className="space-y-2 pt-2">
                            {Array.from({ length: 2 }).map((_, i) => (
                                <div key={i} className="h-10 animate-pulse rounded-md bg-neutral-50" />
                            ))}
                        </div>
                    ) : convites.length === 0 ? (
                        convitesErro ? null : <p className="py-3 text-sm text-neutral-400">Nenhum convite enviado ainda.</p>
                    ) : (
                        <ul className="divide-y divide-black/5">
                            {convitesOrdenados.map((convite) => {
                                const status = obterStatusConvite(convite);
                                return (
                                    <li key={convite.id} className="flex flex-col gap-2 py-2.5">
                                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <p className="truncate text-sm font-medium text-neutral-900">{convite.convidado_email}</p>
                                                    <ConviteStatusBadge status={status} />
                                                </div>
                                                <p className="mt-0.5 break-words text-xs text-neutral-500">
                                                    {nomeClinicasDoConvite(convite.clinica_ids)}
                                                    {convite.cargo ? ` · ${convite.cargo}` : ''}
                                                    {` · ${formatarDataConvite(convite.criado_em)}`}
                                                </p>
                                            </div>
                                            {status === 'pendente' && (
                                                <button
                                                    type="button"
                                                    onClick={() => void cancelarConvite(convite)}
                                                    disabled={conviteCancelandoId !== null}
                                                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-neutral-400 hover:text-rose-600 disabled:opacity-50"
                                                >
                                                    {conviteCancelandoId === convite.id ? <Loader2 size={13} className="animate-spin"/> : <X size={13}/>}
                                                    Cancelar
                                                </button>
                                            )}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
            </section>
            )}
            </div>

            {/* A janela do editor sabe se há algo digitado: depois de salvar ela continua aberta e não pergunta à toa. */}
            <Modal open={editorAberto && editor !== null} onClose={fecharEditor} perguntarAoFechar={editorSujo} maxWidth="lg" hideCloseButton panelClassName="flex h-[min(85vh,640px)] max-h-[85vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
                {editor && (
                    <EditorDaPessoa
                        key={editor.vez}
                        pessoa={editor.pessoa}
                        abaInicial={editor.aba}
                        clinicaDoMenu={clinicaIdNumerica}
                        meuId={quemSou?.id ?? null}
                        equipe={profissionais}
                        onFechar={fecharEditor}
                        onSujo={setEditorSujo}
                        onAviso={avisar}
                        onMudou={pessoaMudou}
                        onRegrasMudaram={() => void recarregarRegras()}
                        onRetirado={(mensagem) => void pessoaRetirada(mensagem)}
                    />
                )}
            </Modal>

            <Modal open={modalOpen} onClose={() => setModalOpen(false)} maxWidth="lg" hideCloseButton panelClassName="overflow-visible rounded-xl border border-neutral-200 bg-white">
                <form onSubmit={salvar} className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5">
                    <div className="mb-5 flex items-start justify-between gap-3 border-b border-black/5 pb-4">
                        <div>
                            <h2 className="text-lg font-semibold text-neutral-900">Novo funcionário</h2>
                            <p className="mt-0.5 text-xs font-medium text-neutral-400">Nome, acesso e unidades da rede.</p>
                        </div>
                        <button type="button" onClick={() => setModalOpen(false)} className="rounded-full p-2 text-neutral-400 hover:bg-neutral-100" aria-label="Fechar"><X size={18}/></button>
                    </div>
                    {erro && (
                        <p className="mb-3 flex items-center gap-2 text-xs font-medium text-rose-600">
                            <AlertTriangle size={14} /> {erro}
                        </p>
                    )}
                    <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2">
                        <label className="sm:col-span-2">
                            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Nome</span>
                            <input
                                value={form.nome}
                                onChange={(e) => setForm({ ...form, nome: e.target.value })}
                                className="box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
                                placeholder="Ex.: Dra. Ana Souza"
                                required
                            />
                        </label>
                        <label>
                            <span className="mb-1.5 block text-xs font-medium text-neutral-500">E-mail</span>
                            <input
                                type="email"
                                value={form.email}
                                onChange={(e) => setForm({ ...form, email: e.target.value })}
                                className="box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
                                placeholder="funcionario@email.com"
                                required
                            />
                        </label>
                        <label>
                            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Cargo</span>
                            <CustomSelect value={form.cargo} onChange={v => setForm({ ...form, cargo: v })} options={opcoesDeCargo()} placeholder="Escolha o cargo" size="md" />
                            <span className="mt-1 block text-xs text-neutral-500">{agendaDoCargo(form.cargo)}</span>
                        </label>
                        <div className="sm:col-span-2">
                            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Unidades de acesso</span>
                            <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                                {minhasUnidades.length === 0 && (
                                    <p className="text-sm text-neutral-400">Nenhuma unidade que você administra.</p>
                                )}
                                {opcoesDeClinica(minhasUnidades).map(({ value: id, label, detalhe }) => {
                                    const checked = form.clinicas.includes(id);
                                    return (
                                        <label
                                            key={id}
                                            className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${checked ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={() => toggleClinica(id)}
                                                className="sr-only"
                                            />
                                            <span className="min-w-0">
                                                <span className="block break-words leading-tight">{label}</span>
                                                {detalhe && <span className={`block truncate text-xs ${checked ? 'text-neutral-300' : 'text-neutral-400'}`}>{detalhe}</span>}
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                        </div>
                        <label className="sm:col-span-2">
                            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Mensagem do convite (opcional)</span>
                            <textarea
                                rows={2}
                                value={form.mensagem}
                                onChange={(e) => setForm({ ...form, mensagem: e.target.value })}
                                maxLength={500}
                                className="w-full resize-none rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
                                placeholder="Ex.: Bem-vindo à nossa equipe!"
                            />
                        </label>
                    </div>
                    <div className="mt-5 flex justify-end border-t border-black/5 pt-4">
                        <button type="submit" disabled={salvando} className="inline-flex h-9 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40">
                            {salvando ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
                            Cadastrar
                        </button>
                    </div>
                </form>
            </Modal>

            {/* A senha só aparece esta vez: clicar fora ou apertar ESC não pode levar a única cópia embora. */}
            <Modal open={!!credenciais} onClose={() => setCredenciais(null)} closeOnBackdrop={false} closeOnEscape={false} maxWidth="md" hideCloseButton panelClassName="bg-white rounded-2xl shadow-2xl border border-neutral-100 overflow-hidden">
                        {credenciais && (<>
                        <div className="bg-neutral-900 px-6 py-5 text-white">
                            <div className="w-12 h-12 bg-white/20 rounded-full flex items-center justify-center mb-2">
                                <Check size={24} />
                            </div>
                            <h2 className="font-bold text-lg">Usuário criado com sucesso!</h2>
                            <p className="text-emerald-50 text-xs mt-0.5">Envie estes dados para <strong>{credenciais.nome}</strong> com segurança.</p>
                        </div>
                        <div className="p-6 space-y-3">
                            <div className="bg-neutral-50 border border-neutral-100 rounded-xl p-3">
                                <div className="flex items-center justify-between">
                                    <div>
                                        <p className="text-[9px] font-black uppercase tracking-wider text-neutral-400 mb-0.5">E-mail</p>
                                        <p className="text-sm font-bold text-neutral-700 font-mono break-all">{credenciais.email}</p>
                                    </div>
                                    <button onClick={() => void copiar('email')} className="ml-2 p-2 rounded-lg hover:bg-white text-neutral-400 hover:text-neutral-900 transition-all">
                                        {copiado === 'email' ? <Check size={16} className="text-emerald-600"/> : <Copy size={16}/>}
                                    </button>
                                </div>
                            </div>
                            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                                <div className="flex items-center justify-between">
                                    <div>
                                        <p className="text-[9px] font-black uppercase tracking-wider text-amber-700 mb-0.5">Senha temporária</p>
                                        <p className="text-xl font-bold text-amber-900 font-mono tracking-widest">{credenciais.senha}</p>
                                    </div>
                                    <button onClick={() => void copiar('senha')} className="ml-2 p-2 rounded-lg hover:bg-white text-amber-600 hover:text-amber-700 transition-all">
                                        {copiado === 'senha' ? <Check size={16} className="text-emerald-600"/> : <Copy size={16}/>}
                                    </button>
                                </div>
                                <p className="text-[10px] text-amber-700 mt-2 font-medium">
                                    O funcionário será obrigado a trocar a senha no primeiro acesso.
                                </p>
                            </div>
                            {credenciais.avisoEmail && (
                                <p className={`rounded-lg border px-3 py-2 text-xs ${credenciais.avisoFalhou ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-neutral-200 bg-neutral-50 text-neutral-600'}`}>
                                    {credenciais.avisoEmail}
                                </p>
                            )}
                            {credenciais.avisoPermissoes && (
                                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{credenciais.avisoPermissoes}</p>
                            )}
                            <button
                                onClick={() => void copiar('tudo')}
                                className="touch-target w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-neutral-100 hover:bg-neutral-200 text-neutral-700 text-sm font-bold rounded-lg"
                            >
                                {copiado === 'tudo' ? <><Check size={14} className="text-emerald-600"/> Copiado!</> : <><Copy size={14}/> Copiar tudo</>}
                            </button>
                            <button
                                onClick={() => setCredenciais(null)}
                                className="touch-target w-full px-4 py-3 bg-neutral-900 hover:bg-neutral-800 text-white text-sm font-bold rounded-lg shadow-md shadow-black/10"
                            >
                                Concluir
                            </button>
                        </div>
                        </>)}
            </Modal>
        </div>
    );
}
