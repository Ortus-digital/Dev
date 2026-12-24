'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Loader2, Pencil, Trash2, X } from 'lucide-react';
import CampoHora from '@/components/ui/CampoHora';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import CustomSelect from '@/components/ui/CustomSelect';
import Switch from '@/components/ui/Switch';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { carregarHorarioProfissional, salvarHorarioProfissional, type HorarioAtendimento, type HorarioDia } from '@/lib/horarioProfissional';
import { modoDados, sincronizarAgoraUI } from '@/lib/local/cliente';
import { dados as tabelas } from '@/lib/local/consulta';
import { MODULES } from '@/lib/modules';
import { PERMISSION_PRESETS, buildPresetAccessMap, presetIdFromCargo, type PermissionPresetId } from '@/lib/permissionPresets';
import { supabase } from '@/lib/supabase';
import type { ComissaoRegra, ModuleName } from '@/lib/types/permissions';
import { useModulos } from '@/lib/useModulos';
import RemoverAcesso from './RemoverAcesso';
import {
    GATILHOS_COMISSAO, TIPOS_COMISSAO, agendaDoCargo, formatarValorComissao, lerValorComissao, mapasPorUnidade, opcoesDeCargo,
    permissoesParaGravar, problemaNoHorario, rotuloGatilho, semModulo, valorComissaoNoCampo, type MapaModulos, type NivelAcesso,
    type PessoaDaEquipe,
} from './regrasEquipe';

export type AbaDoEditor = 'permissoes' | 'horarios' | 'comissao';

type Props = {
    pessoa: PessoaDaEquipe;
    abaInicial?: AbaDoEditor;
    /** Clínica escolhida no menu: só a sugestão de por onde começar. */
    clinicaDoMenu: number | null;
    /** Quem está mexendo: ninguém tira o próprio acesso. */
    meuId: number | null;
    /** A equipe toda, para dizer com quem ficam as tarefas de quem sai. */
    equipe: PessoaDaEquipe[];
    onFechar: () => void;
    /** Há algo digitado e não salvo: a janela pergunta antes de fechar por clique fora ou ESC. */
    onSujo: (sujo: boolean) => void;
    onAviso: (mensagem: string) => void;
    onMudou: (mudanca: Partial<PessoaDaEquipe>) => void;
    /** Regra de comissão criada, mudada ou apagada: a lista da Equipe mostra as ativas. */
    onRegrasMudaram: () => void;
    onRetirado: (mensagem: string) => void;
};

const ABAS: ReadonlyArray<readonly [AbaDoEditor, string]> = [['permissoes', 'Permissões'], ['horarios', 'Horários'], ['comissao', 'Comissão']];

type Estado = 'lendo' | 'pronto' | 'erro';

/** Recusa com frase nossa: `fraseDeErro` deixa passar o código P0001. */
class Recusa extends Error {
    readonly code = 'P0001';
}

const HORARIO_PADRAO: HorarioAtendimento = {
    inicio: '08:00',
    fim: '18:00',
    intervalo: 30,
    limiteSimultaneo: 1,
    dias: { seg: true, ter: true, qua: true, qui: true, sex: true, sab: false, dom: false },
    observacoes: '',
};

const DIAS_SEMANA: { id: HorarioDia; label: string }[] = [
    { id: 'seg', label: 'Seg' },
    { id: 'ter', label: 'Ter' },
    { id: 'qua', label: 'Qua' },
    { id: 'qui', label: 'Qui' },
    { id: 'sex', label: 'Sex' },
    { id: 'sab', label: 'Sáb' },
    { id: 'dom', label: 'Dom' },
];

const REGRA_NOVA = { gatilho: GATILHOS_COMISSAO[0].value as string, tipo: TIPOS_COMISSAO[0].value, valor: '', ativo: true };

const campoClasse = 'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';
const rotuloClasse = 'mb-1.5 block text-xs font-medium text-neutral-500';
const acaoClasse = 'inline-flex h-9 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40';
const sairClasse = 'h-9 rounded-md px-3 text-sm font-medium text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900';

type AcessoLido = {
    linhas: Array<{ clinica_id: number; modulo: string; pode_acessar: boolean }>;
    /** Nível, cargo e conta como estão agora no banco. A lista da tela pode ser de antes. */
    ficha: { nivel_acesso: string | null; cargo: string | null; ativo: boolean | null } | null;
    soLeitura: boolean;
};

/**
 * O acesso vale na nuvem na hora, então é dela que se lê, também no aplicativo. Sem internet, o computador ainda
 * mostra a cópia dele, só para consulta.
 */
async function lerAcesso(profissionalId: number | string, clinicas: number[]): Promise<AcessoLido> {
    const [permissoes, ficha] = await Promise.all([
        supabase.from('permissoes_modulos').select('clinica_id, modulo, pode_acessar').eq('profissional_id', profissionalId).in('clinica_id', clinicas),
        supabase.from('profissionais').select('nivel_acesso, cargo, ativo').eq('id', profissionalId).maybeSingle(),
    ]);
    const erro = permissoes.error || ficha.error;
    if (!erro) return { linhas: permissoes.data || [], ficha: ficha.data, soLeitura: false };
    if ((await modoDados()) === 'local') {
        const local = await tabelas.from('permissoes_modulos').select('clinica_id, modulo, pode_acessar').eq('profissional_id', profissionalId).in('clinica_id', clinicas);
        if (!local.error) return { linhas: local.data || [], ficha: null, soLeitura: true };
    }
    throw erro;
}

function Falha({ texto, onTentar }: { texto: string; onTentar: () => void }) {
    return (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span className="min-w-0">{texto}</span>
            <button type="button" onClick={onTentar} className="shrink-0 font-medium underline underline-offset-2">Tentar de novo</button>
        </div>
    );
}

function Lendo({ texto }: { texto: string }) {
    return <div className="flex items-center gap-2 text-sm text-neutral-500"><Loader2 size={16} className="animate-spin" />{texto}</div>;
}

/**
 * Permissões, horários e comissão de uma pessoa, na unidade escolhida no alto da janela.
 * Abre já com uma pessoa e nasce de novo para a próxima: nada de uma aparece na outra.
 */
export default function EditorDaPessoa({
    pessoa, abaInicial = 'permissoes', clinicaDoMenu, meuId, equipe, onFechar, onSujo, onAviso, onMudou, onRegrasMudaram, onRetirado,
}: Props) {
    const { showAlert, showConfirm } = useCustomAlert();
    const { administra } = useModulos();
    // Fica com as unidades do momento em que abriu: a releitura do acesso, por trás, não pode levar o que está marcado.
    const [unidades] = useState(() => (pessoa.clinicas || []).filter((c) => administra(c.id)));
    const idsUnidades = unidades.map((c) => String(c.id)).join(',');
    const [aba, setAba] = useState<AbaDoEditor>(abaInicial);
    const [clinica, setClinica] = useState<number | null>(() => {
        const inicial = unidades.find((c) => Number(c.id) === clinicaDoMenu) ?? unidades[0];
        return inicial ? Number(inicial.id) : null;
    });
    const unidade = unidades.find((c) => Number(c.id) === clinica);
    const chave = String(clinica);
    const [retirando, setRetirando] = useState(false);

    // ---------------------------------------------------------------- permissões
    const nivelAtual: NivelAcesso = pessoa.nivel_acesso === 'admin' ? 'admin' : 'comum';
    const [nivel, setNivel] = useState<NivelAcesso>(nivelAtual);
    const cargoAtual = pessoa.cargo || '';
    const [cargo, setCargo] = useState(cargoAtual);
    // O que está no banco e o que está na tela, por unidade. A diferença é o que falta salvar.
    const [lidos, setLidos] = useState<Record<string, MapaModulos>>({});
    const [mapas, setMapas] = useState<Record<string, MapaModulos>>({});
    const [permissoesEstado, setPermissoesEstado] = useState<Estado>('lendo');
    const [permissoesErro, setPermissoesErro] = useState('');
    const [soLeitura, setSoLeitura] = useState(false);
    const [vezPermissoes, setVezPermissoes] = useState(0);
    const [salvandoAcesso, setSalvandoAcesso] = useState(false);
    /** Unidades em que os módulos vieram do cargo, porque não havia nada ligado. */
    const [sugeridas, setSugeridas] = useState<string[]>([]);
    const gravando = useRef(false);

    const convidadoAqui = unidade?.convidado === true;
    /** Administrador tem tudo. Convidado nunca é administrador aqui, seja qual for o nível dele em casa. */
    const comoAdmin = !convidadoAqui && nivel === 'admin';
    const nivelMudou = nivel !== nivelAtual;
    const cargoMudou = cargo !== cargoAtual;
    const linhasParaGravar = permissoesParaGravar({ profissionalId: Number(pessoa.id), unidades, nivel, lidos, mapas });
    const acessoMudou = permissoesEstado === 'pronto' && (nivelMudou || cargoMudou || linhasParaGravar.length > 0);
    const mapa = mapas[chave];
    const mudouNaLista = useRef(onMudou);
    useEffect(() => { mudouNaLista.current = onMudou; });

    useEffect(() => {
        const ids = idsUnidades.split(',').filter(Boolean).map(Number);
        if (ids.length === 0) return;
        let vivo = true;
        setPermissoesEstado('lendo');
        lerAcesso(pessoa.id, ids).then(({ linhas, ficha, soLeitura: sem }) => {
            if (!vivo) return;
            if (ficha) {
                mudouNaLista.current(ficha);
                setNivel(ficha.nivel_acesso === 'admin' ? 'admin' : 'comum');
                setCargo(ficha.cargo || '');
            }
            const doBanco = mapasPorUnidade(ids, linhas);
            setLidos(doBanco);
            setMapas(doBanco);
            setSugeridas([]);
            setSoLeitura(sem);
            setPermissoesEstado('pronto');
        }).catch((erro) => {
            if (!vivo) return;
            console.error('[Equipe] permissões:', erro);
            // Sem ler não se mostra nada desligado: salvar por cima apagaria o acesso de verdade.
            setPermissoesErro(fraseDeErro(erro, 'Não foi possível carregar as permissões. Confira a internet.'));
            setPermissoesEstado('erro');
        });
        return () => { vivo = false; };
    }, [pessoa.id, idsUnidades, vezPermissoes]);

    function escolherNivel(novo: NivelAcesso) {
        setNivel(novo);
        if (novo !== 'comum' || nivelAtual !== 'admin') return;
        // Quem deixa de ser administrador passa a depender dos módulos em todas as unidades. A que nunca teve nada
        // ligado recebe os do cargo, para a pessoa não ficar sem tela nenhuma.
        const vazias = unidades.filter((c) => c.convidado !== true && semModulo(mapas[String(c.id)])).map((c) => String(c.id));
        if (vazias.length === 0) return;
        const doCargo = buildPresetAccessMap(presetIdFromCargo(cargo));
        setMapas((antes) => ({ ...antes, ...Object.fromEntries(vazias.map((id) => [id, { ...doCargo }])) }));
        setSugeridas(vazias);
    }

    function aplicarPerfil(perfil: PermissionPresetId) {
        setMapas((antes) => ({ ...antes, [chave]: buildPresetAccessMap(perfil) }));
        setSugeridas((antes) => antes.filter((id) => id !== chave));
    }

    function alternarModulo(modulo: ModuleName) {
        setMapas((antes) => (antes[chave] ? { ...antes, [chave]: { ...antes[chave], [modulo]: !antes[chave][modulo] } } : antes));
    }

    /** O acesso mudou na nuvem: a cópia do computador busca, e quem depende dele (menu, listas) lê de novo. */
    function avisarAcessoMudou() {
        void sincronizarAgoraUI().finally(() => window.dispatchEvent(new CustomEvent('ortus:equipe-changed')));
    }

    async function salvarAcesso() {
        if (gravando.current || !acessoMudou) return;
        if (nivelMudou && nivel === 'comum' && Number(pessoa.id) === meuId) {
            const seguir = await showConfirm(
                'Você deixa de administrar a clínica e esta tela fecha para você. Só outro administrador pode devolver o acesso.',
                { title: 'Tirar o seu nível de administrador?', type: 'warning', confirmLabel: 'Mudar para Comum', cancelLabel: 'Voltar' },
            );
            if (!seguir || gravando.current) return;
        }
        gravando.current = true;
        setSalvandoAcesso(true);
        let modulosSalvos = false;
        let perfilSalvo = false;
        try {
            // Direto na nuvem, também no aplicativo: acesso vale na hora, e a recusa do banco aparece aqui.
            // Os módulos vão antes do nível e do cargo: se o segundo passo falhar, ninguém fica trancado para fora.
            if (linhasParaGravar.length) {
                const { data, error } = await supabase.from('permissoes_modulos')
                    .upsert(linhasParaGravar, { onConflict: 'profissional_id,clinica_id,modulo' })
                    .select('modulo');
                if (error) throw error;
                if ((data?.length ?? 0) !== linhasParaGravar.length) {
                    throw new Recusa('Nem todos os módulos foram salvos. Confira se você administra a unidade e tente de novo.');
                }
                modulosSalvos = true;
                setLidos((antes) => {
                    const depois = { ...antes };
                    for (const linha of linhasParaGravar) {
                        const id = String(linha.clinica_id);
                        depois[id] = { ...depois[id], [linha.modulo]: linha.pode_acessar };
                    }
                    return depois;
                });
            }
            if (nivelMudou || cargoMudou) {
                const mudanca = { ...(nivelMudou ? { nivel_acesso: nivel } : {}), ...(cargoMudou ? { cargo } : {}) };
                const { data, error } = await supabase.from('profissionais').update(mudanca).eq('id', pessoa.id).select('id');
                if (error) throw error;
                // Zero linhas é a recusa do banco, que não vem como erro: há unidade da pessoa que quem está aqui não administra.
                if (!data?.length) {
                    throw new Recusa('Esta pessoa também trabalha em uma unidade que você não administra, então o nível e o cargo dela não mudam por aqui. Peça a quem administra a clínica principal.');
                }
                perfilSalvo = true;
                onMudou(mudanca);
            }
            setSugeridas([]);
            onAviso('Alterações salvas.');
        } catch (erro) {
            console.error('[Equipe] acesso não salvo:', erro);
            const frase = fraseDeErro(erro, 'Não foi possível salvar. Confira a internet e tente de novo.');
            // O botão volta a mostrar o nível que está valendo. O cargo escolhido fica: dá para salvar só ele em seguida.
            if (nivelMudou) setNivel(nivelAtual);
            if (modulosSalvos) setSugeridas([]);
            const oQue = nivelMudou && cargoMudou ? 'o nível e o cargo continuam os mesmos' : nivelMudou ? 'o nível continua o mesmo' : 'o cargo continua o mesmo';
            if (modulosSalvos) void showAlert(`Os módulos foram salvos, mas ${oQue}. ${frase}`, { title: 'Nem tudo foi salvo', type: 'warning' });
            else void showAlert(frase, { title: 'Não foi salvo', type: 'error' });
        } finally {
            gravando.current = false;
            setSalvandoAcesso(false);
            if (modulosSalvos || perfilSalvo) avisarAcessoMudou();
        }
    }

    async function reativar() {
        if (gravando.current) return;
        gravando.current = true;
        setSalvandoAcesso(true);
        try {
            const { data, error } = await supabase.from('profissionais').update({ ativo: true }).eq('id', pessoa.id).select('id');
            if (error) throw error;
            if (!data?.length) throw new Recusa('Só quem administra todas as unidades desta pessoa pode reativar o acesso dela.');
            onMudou({ ativo: true });
            onAviso('Acesso reativado.');
            avisarAcessoMudou();
        } catch (erro) {
            void showAlert(fraseDeErro(erro, 'Não foi possível reativar o acesso. Confira a internet e tente de novo.'), { title: 'Não foi reativado', type: 'error' });
        } finally {
            gravando.current = false;
            setSalvandoAcesso(false);
        }
    }

    // ---------------------------------------------------------------- horários
    const [horario, setHorario] = useState<HorarioAtendimento>(HORARIO_PADRAO);
    const [horarioEstado, setHorarioEstado] = useState<Estado>('lendo');
    const [horarioErro, setHorarioErro] = useState('');
    /** Ninguém cadastrou ainda: o que aparece é só uma sugestão, e salvar sem mexer também vale. */
    const [horarioNovo, setHorarioNovo] = useState(false);
    const [horarioSujo, setHorarioSujo] = useState(false);
    const [horarioSalvando, setHorarioSalvando] = useState(false);
    const [vezHorario, setVezHorario] = useState(0);

    useEffect(() => {
        if (!clinica) return;
        let vivo = true;
        setHorarioEstado('lendo');
        setHorarioSujo(false);
        carregarHorarioProfissional(clinica, pessoa.id).then((valor) => {
            if (!vivo) return;
            setHorario(valor ? { ...valor, dias: { ...HORARIO_PADRAO.dias, ...valor.dias } } : HORARIO_PADRAO);
            setHorarioNovo(!valor);
            setHorarioEstado('pronto');
        }).catch((erro) => {
            if (!vivo) return;
            console.error('[Equipe] horário:', erro);
            setHorarioErro(fraseDeErro(erro, 'Não foi possível carregar o horário. Confira a internet.'));
            setHorarioEstado('erro');
        });
        return () => { vivo = false; };
    }, [clinica, pessoa.id, vezHorario]);

    function atualizarHorario<K extends keyof HorarioAtendimento>(campo: K, valor: HorarioAtendimento[K]) {
        setHorario((antes) => ({ ...antes, [campo]: valor }));
        setHorarioSujo(true);
    }

    async function salvarHorario() {
        if (!clinica || horarioSalvando) return;
        const problema = problemaNoHorario(horario);
        if (problema) {
            void showAlert(problema, { type: 'warning' });
            return;
        }
        setHorarioSalvando(true);
        try {
            await salvarHorarioProfissional(clinica, pessoa.id, horario);
            setHorarioSujo(false);
            setHorarioNovo(false);
            onAviso('Horário salvo.');
        } catch (erro) {
            console.error('[Equipe] horário não salvo:', erro);
            void showAlert(fraseDeErro(erro, 'Não foi possível salvar o horário. Confira a internet e tente de novo.'), { type: 'error' });
        } finally {
            setHorarioSalvando(false);
        }
    }

    // ---------------------------------------------------------------- comissão
    const [regras, setRegras] = useState<ComissaoRegra[]>([]);
    const [regrasEstado, setRegrasEstado] = useState<Estado>('lendo');
    const [regrasErro, setRegrasErro] = useState('');
    const [vezRegras, setVezRegras] = useState(0);
    const [regraForm, setRegraForm] = useState(REGRA_NOVA);
    const [regraEditandoId, setRegraEditandoId] = useState<string | null>(null);
    const [regraSalvando, setRegraSalvando] = useState(false);
    const [regraOcupada, setRegraOcupada] = useState<string | null>(null);
    const comissaoSuja = regraForm.valor !== '' || regraEditandoId !== null;

    useEffect(() => {
        if (!clinica) return;
        let vivo = true;
        setRegrasEstado('lendo');
        setRegraForm(REGRA_NOVA);
        setRegraEditandoId(null);
        void tabelas.from('comissoes_regras')
            .select('*')
            .eq('profissional_id', pessoa.id)
            .eq('clinica_id', clinica)
            .order('created_at', { ascending: false })
            .then(({ data, error }) => {
                if (!vivo) return;
                if (error) {
                    console.error('[Equipe] regras de comissão:', error);
                    setRegrasErro(fraseDeErro(error, 'Não foi possível carregar as regras de comissão. Confira a internet.'));
                    setRegrasEstado('erro');
                    return;
                }
                setRegras((data || []) as ComissaoRegra[]);
                setRegrasEstado('pronto');
            });
        return () => { vivo = false; };
    }, [clinica, pessoa.id, vezRegras]);

    async function salvarRegra(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (!clinica || regraSalvando) return;
        const lido = lerValorComissao(regraForm.tipo, regraForm.valor);
        if ('erro' in lido) {
            void showAlert(lido.erro, { type: 'warning' });
            return;
        }
        const campos = { gatilho: regraForm.gatilho, tipo: regraForm.tipo, valor: lido.valor, ativo: regraForm.ativo };
        setRegraSalvando(true);
        try {
            const { data, error } = regraEditandoId
                ? await tabelas.from('comissoes_regras').update(campos).eq('id', regraEditandoId).select()
                : await tabelas.from('comissoes_regras').insert({ ...campos, profissional_id: Number(pessoa.id), clinica_id: clinica }).select();
            if (error) throw error;
            const salva = (data as ComissaoRegra[] | null)?.[0];
            if (!salva) throw new Recusa('A regra não foi salva. Só o administrador desta unidade mexe na comissão.');
            setRegras((antes) => (regraEditandoId ? antes.map((r) => (r.id === salva.id ? salva : r)) : [salva, ...antes]));
            onAviso(regraEditandoId ? 'Regra atualizada.' : 'Regra adicionada.');
            setRegraForm(REGRA_NOVA);
            setRegraEditandoId(null);
            onRegrasMudaram();
        } catch (erro) {
            console.error('[Equipe] regra não salva:', erro);
            void showAlert(fraseDeErro(erro, 'Não foi possível salvar a regra de comissão. Confira a internet e tente de novo.'), { type: 'error' });
        } finally {
            setRegraSalvando(false);
        }
    }

    function editarRegra(regra: ComissaoRegra) {
        setRegraEditandoId(regra.id);
        setRegraForm({ gatilho: regra.gatilho, tipo: regra.tipo, valor: valorComissaoNoCampo(regra.valor), ativo: regra.ativo !== false });
    }

    function limparRegra() {
        setRegraEditandoId(null);
        setRegraForm(REGRA_NOVA);
    }

    async function alternarRegra(regra: ComissaoRegra) {
        if (regraOcupada) return;
        setRegraOcupada(regra.id);
        try {
            const { data, error } = await tabelas.from('comissoes_regras').update({ ativo: regra.ativo === false }).eq('id', regra.id).select();
            if (error) throw error;
            const salva = (data as ComissaoRegra[] | null)?.[0];
            if (!salva) throw new Recusa('A regra não mudou. Só o administrador desta unidade mexe na comissão.');
            setRegras((antes) => antes.map((r) => (r.id === salva.id ? salva : r)));
            onRegrasMudaram();
        } catch (erro) {
            void showAlert(fraseDeErro(erro, 'Não foi possível mudar a regra. Confira a internet e tente de novo.'), { type: 'error' });
        } finally {
            setRegraOcupada(null);
        }
    }

    async function excluirRegra(id: string) {
        if (regraOcupada) return;
        if (!(await showConfirm('Deseja remover esta regra de comissão? O que ela já lançou continua.', { type: 'warning', confirmLabel: 'Excluir' }))) return;
        setRegraOcupada(id);
        try {
            const { data, error } = await tabelas.from('comissoes_regras').delete().eq('id', id).select('id');
            if (error) throw error;
            if (!data?.length) throw new Recusa('A regra não foi removida. Só o administrador desta unidade mexe na comissão.');
            setRegras((antes) => antes.filter((r) => r.id !== id));
            if (regraEditandoId === id) limparRegra();
            onAviso('Regra removida.');
            onRegrasMudaram();
        } catch (erro) {
            void showAlert(fraseDeErro(erro, 'Não foi possível excluir a regra de comissão. Confira a internet e tente de novo.'), { type: 'error' });
        } finally {
            setRegraOcupada(null);
        }
    }

    // ---------------------------------------------------------------- janela
    const sujo = acessoMudou || horarioSujo || comissaoSuja;
    useEffect(() => { onSujo(sujo); }, [sujo, onSujo]);

    /**
     * Cancelar larga o que está à vista. O que ficou por salvar em outra aba, ou a regra escrita e não adicionada, a
     * pessoa não percebe que perdeu: pergunta, e quem volta cai na aba em que falta salvar.
     */
    async function fechar() {
        const porSalvar = { permissoes: acessoMudou, horarios: horarioSujo, comissao: comissaoSuja };
        const esquecidas = ABAS.filter(([id]) => porSalvar[id] && (id !== aba || id === 'comissao'));
        if (esquecidas.length > 0) {
            const sair = await showConfirm(`O que mudou em ${new Intl.ListFormat('pt-BR').format(esquecidas.map(([, nome]) => nome))} ainda não foi salvo.`, {
                title: 'Fechar sem salvar?', type: 'warning', confirmLabel: 'Fechar sem salvar', cancelLabel: 'Voltar e salvar', focoNoCancelar: true,
            });
            if (!sair) {
                setAba(esquecidas[0][0]);
                return;
            }
        }
        onFechar();
    }

    async function trocarUnidade(valor: string) {
        const nova = Number(valor);
        if (nova === clinica) return;
        // Os módulos marcados ficam guardados por unidade; horário e comissão em digitação são só desta.
        if (horarioSujo || comissaoSuja) {
            const seguir = await showConfirm(
                `${horarioSujo ? 'O horário' : 'A regra de comissão'} desta unidade ainda não foi ${horarioSujo ? 'salvo' : 'salva'}.`,
                { title: 'Trocar de unidade sem salvar?', type: 'warning', confirmLabel: 'Trocar sem salvar', cancelLabel: 'Continuar aqui' },
            );
            if (!seguir) return;
        }
        setClinica(nova);
    }

    const podeRetirar = unidade !== undefined && meuId !== null && Number(pessoa.id) !== meuId && pessoa.is_super_admin !== true;
    const colegas = equipe.filter((p) => String(p.id) !== String(pessoa.id) && p.ativo !== false
        && (p.clinicas || []).some((c) => Number(c.id) === clinica));
    const salvando = aba === 'permissoes' ? salvandoAcesso : horarioSalvando;
    const podeSalvar = aba === 'permissoes'
        ? acessoMudou && !soLeitura
        : horarioEstado === 'pronto' && (horarioSujo || horarioNovo);

    const renderNivel = () => (convidadoAqui ? (
        <p className="text-sm text-neutral-600">Esta pessoa entrou por convite de outra rede. Aqui você escolhe só os módulos; o nível e o cargo dela são da clínica de origem.</p>
    ) : (
        <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2">
            <label className="block">
                <span className={rotuloClasse}>Cargo</span>
                <CustomSelect value={cargo} onChange={setCargo} options={opcoesDeCargo(cargoAtual)} placeholder="Escolha o cargo" size="md" disabled={soLeitura || salvandoAcesso} />
                {!comoAdmin && <span className="mt-1 block text-xs text-neutral-500">{agendaDoCargo(cargo)}</span>}
            </label>
            <div>
                <span className={rotuloClasse}>Nível de acesso{unidades.length > 1 ? ' (vale em todas as unidades)' : ''}</span>
                <div className="flex flex-wrap items-center gap-2">
                    {(['comum', 'admin'] as const).map((opcao) => (
                        <button
                            key={opcao}
                            type="button"
                            aria-pressed={nivel === opcao}
                            disabled={soLeitura || salvandoAcesso}
                            onClick={() => escolherNivel(opcao)}
                            className={`h-10 rounded-md border px-3 text-sm font-medium disabled:opacity-60 ${nivel === opcao ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 text-neutral-700'}`}
                        >
                            {opcao === 'comum' ? 'Comum' : 'Admin'}
                        </button>
                    ))}
                </div>
            </div>
        </div>
    ));

    const renderPermissoes = () => {
        if (permissoesEstado === 'lendo') return <div className="px-5 py-4 sm:px-6"><Lendo texto="Carregando permissões…" /></div>;
        if (permissoesEstado === 'erro') return <div className="px-5 py-4 sm:px-6"><Falha texto={permissoesErro} onTentar={() => setVezPermissoes((n) => n + 1)} /></div>;
        const travado = comoAdmin || soLeitura || salvandoAcesso;
        const outras = sugeridas.filter((id) => id !== chave).map((id) => unidades.find((c) => String(c.id) === id)?.nome).filter(Boolean);
        return (
            <>
                <div className="shrink-0 space-y-2.5 px-5 pt-4 sm:px-6">
                    {soLeitura && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">Sem internet: dá para ver, mas não para mudar o acesso. Conecte-se e abra de novo.</p>}
                    {pessoa.ativo === false && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                            <span className="min-w-0">O acesso desta pessoa está desativado: ela não entra em nenhuma unidade.</span>
                            {Number(pessoa.id) !== meuId && (
                                <button type="button" onClick={() => void reativar()} disabled={salvandoAcesso || soLeitura} className="shrink-0 font-medium underline underline-offset-2 disabled:opacity-50">Reativar acesso</button>
                            )}
                        </div>
                    )}
                    {renderNivel()}
                    <div className={comoAdmin ? 'pointer-events-none opacity-40' : ''}>
                        <span className={rotuloClasse}>Perfis rápidos</span>
                        <div className="flex flex-wrap gap-1.5">
                            {PERMISSION_PRESETS.map((perfil) => (
                                <button
                                    key={perfil.id}
                                    type="button"
                                    disabled={travado}
                                    onClick={() => aplicarPerfil(perfil.id)}
                                    className="h-9 rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
                                    title={perfil.description}
                                >
                                    {perfil.label}
                                </button>
                            ))}
                        </div>
                    </div>
                    {comoAdmin ? (
                        <p className="text-xs text-neutral-500">Administrador usa todos os módulos.</p>
                    ) : sugeridas.length > 0 ? (
                        <p className="text-xs text-amber-800">
                            {sugeridas.includes(chave) ? 'Sugestão pelo cargo. Confira antes de salvar.' : null}
                            {outras.length > 0 ? ` ${outras.join(' e ')} também não ${outras.length === 1 ? 'tinha' : 'tinham'} nada ligado e ${outras.length === 1 ? 'recebe' : 'recebem'} os módulos do cargo.` : null}
                        </p>
                    ) : semModulo(mapa) ? (
                        <p className="text-xs text-amber-800">Sem nenhum módulo ligado, a pessoa só abre Início, Meu perfil, Mensagens e Ajuda.</p>
                    ) : null}
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-2 sm:px-6">
                    <div className={`divide-y divide-black/5 ${comoAdmin ? 'pointer-events-none opacity-40' : ''}`}>
                        {MODULES.map((modulo) => (
                            <div key={modulo.id} className="flex items-center gap-3 py-2">
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-medium text-neutral-900">{modulo.label}</p>
                                    <p className="text-xs text-neutral-500">{modulo.description}</p>
                                </div>
                                <Switch checked={!!mapa?.[modulo.id]} onChange={() => alternarModulo(modulo.id)} disabled={travado}>
                                    <span className="sr-only">{modulo.label}</span>
                                </Switch>
                            </div>
                        ))}
                    </div>
                </div>
            </>
        );
    };

    const renderHorarios = () => {
        if (horarioEstado === 'lendo') return <Lendo texto="Carregando horários…" />;
        if (horarioEstado === 'erro') return <Falha texto={horarioErro} onTentar={() => setVezHorario((n) => n + 1)} />;
        return (
            <div className="space-y-2.5">
                {horarioNovo && <p className="rounded-md bg-neutral-50 px-3 py-2 text-sm text-neutral-700">Nenhum horário cadastrado nesta unidade ainda. Isto é uma sugestão: ajuste e toque em Salvar.</p>}
                <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                    <label>
                        <span className={rotuloClasse}>Início</span>
                        <CampoHora value={horario.inicio} onChange={(v) => atualizarHorario('inicio', v)} />
                    </label>
                    <label>
                        <span className={rotuloClasse}>Término</span>
                        <CampoHora value={horario.fim} onChange={(v) => atualizarHorario('fim', v)} />
                    </label>
                    <label>
                        <span className={rotuloClasse}>Duração da consulta (min)</span>
                        <input type="number" min={5} value={horario.intervalo || ''} onChange={(e) => atualizarHorario('intervalo', Number(e.target.value))} className={campoClasse} />
                    </label>
                    <label>
                        <span className={rotuloClasse}>Limite simultâneo</span>
                        <input type="number" min={1} value={horario.limiteSimultaneo || ''} onChange={(e) => atualizarHorario('limiteSimultaneo', Number(e.target.value))} className={campoClasse} />
                    </label>
                </div>
                <div>
                    <span className={rotuloClasse}>Dias de atendimento</span>
                    <div className="flex flex-wrap gap-1.5">
                        {DIAS_SEMANA.map((dia) => {
                            const ativo = horario.dias[dia.id];
                            return (
                                <button
                                    key={dia.id}
                                    type="button"
                                    aria-pressed={ativo}
                                    onClick={() => atualizarHorario('dias', { ...horario.dias, [dia.id]: !ativo })}
                                    className={`h-9 rounded-md border px-3 text-sm font-medium ${ativo ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 text-neutral-600 hover:bg-neutral-50'}`}
                                >
                                    {dia.label}
                                </button>
                            );
                        })}
                    </div>
                </div>
                <label className="block">
                    <span className={rotuloClasse}>Observações</span>
                    <textarea
                        rows={2}
                        value={horario.observacoes}
                        onChange={(e) => atualizarHorario('observacoes', e.target.value)}
                        className="w-full resize-none rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
                        placeholder="Ex.: Pausa para almoço das 12h às 13h"
                    />
                </label>
            </div>
        );
    };

    const renderComissao = () => {
        const gatilho = GATILHOS_COMISSAO.find((g) => g.value === regraForm.gatilho);
        return (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
                <form onSubmit={salvarRegra} noValidate className="grid shrink-0 grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2">
                    <label className="sm:col-span-2">
                        <span className={rotuloClasse}>Gatilho</span>
                        <CustomSelect
                            value={regraForm.gatilho}
                            onChange={(v) => setRegraForm((antes) => ({ ...antes, gatilho: v }))}
                            options={GATILHOS_COMISSAO.map((g) => ({ value: g.value, label: g.label }))}
                            size="md"
                        />
                        {gatilho && <span className="mt-1 block text-xs text-neutral-500">{gatilho.detalhe}</span>}
                    </label>
                    <label>
                        <span className={rotuloClasse}>Tipo</span>
                        <CustomSelect value={regraForm.tipo} onChange={(v) => setRegraForm((antes) => ({ ...antes, tipo: v }))} options={TIPOS_COMISSAO} size="md" />
                    </label>
                    <label>
                        <span className={rotuloClasse}>Valor</span>
                        <input type="text" inputMode="decimal" value={regraForm.valor} onChange={(e) => setRegraForm((antes) => ({ ...antes, valor: e.target.value }))} className={campoClasse} placeholder={regraForm.tipo === 'percentual' ? '0 a 100' : '0,00'} />
                    </label>
                    <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 sm:col-span-2">
                        <Switch checked={regraForm.ativo} onChange={(ativo) => setRegraForm((antes) => ({ ...antes, ativo }))}>
                            <span className="text-sm text-neutral-700">Regra ativa</span>
                        </Switch>
                        <div className="flex items-center gap-2">
                            {comissaoSuja && <button type="button" onClick={limparRegra} className={sairClasse}>{regraEditandoId ? 'Cancelar edição' : 'Limpar'}</button>}
                            <button type="submit" disabled={regraSalvando || regrasEstado !== 'pronto'} className={acaoClasse}>
                                {regraSalvando ? <Loader2 size={15} className="animate-spin" /> : null}
                                {regraEditandoId ? 'Salvar' : 'Adicionar'}
                            </button>
                        </div>
                    </div>
                </form>
                <div className="min-h-0 flex-1 divide-y divide-black/5 overflow-y-auto border-t border-black/5">
                    {regrasEstado === 'lendo' ? (
                        <div className="py-3"><Lendo texto="Carregando regras…" /></div>
                    ) : regrasEstado === 'erro' ? (
                        <div className="py-3"><Falha texto={regrasErro} onTentar={() => setVezRegras((n) => n + 1)} /></div>
                    ) : regras.length === 0 ? (
                        <p className="py-4 text-sm text-neutral-400">Nenhuma regra cadastrada para esta unidade.</p>
                    ) : (
                        regras.map((regra) => (
                            <div key={regra.id} className={`flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between ${regra.ativo === false ? 'opacity-60' : ''} ${regraEditandoId === regra.id && regras.length > 1 ? '-mx-2 rounded-md bg-neutral-50 px-2' : ''}`}>
                                <div className="min-w-0">
                                    <p className="text-sm font-medium text-neutral-900">{rotuloGatilho(regra.gatilho)}</p>
                                    <p className="text-xs text-neutral-500">{regra.tipo === 'percentual' ? 'Percentual' : 'Valor fixo'} · {formatarValorComissao(regra.tipo, regra.valor)}{regra.ativo === false ? ' · Inativa' : ''}</p>
                                </div>
                                <div className="flex gap-1">
                                    <button type="button" onClick={() => void alternarRegra(regra)} disabled={regraOcupada !== null} className="h-8 rounded-md px-2 text-xs font-medium text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900 disabled:opacity-50">
                                        {regra.ativo !== false ? 'Desativar' : 'Ativar'}
                                    </button>
                                    <button type="button" onClick={() => editarRegra(regra)} aria-label="Editar" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900">
                                        <Pencil size={14} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void excluirRegra(regra.id)}
                                        disabled={regraOcupada !== null}
                                        aria-label="Excluir"
                                        className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-neutral-400 hover:text-rose-600 disabled:opacity-50"
                                    >
                                        {regraOcupada === regra.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                                    </button>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </div>
        );
    };

    return (
        <>
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:px-6">
                <div className="min-w-0">
                    <h2 className="break-words text-lg font-semibold text-neutral-900">{pessoa.nome}</h2>
                    {unidades.length > 1 ? (
                        <CustomSelect
                            value={chave}
                            onChange={(v) => void trocarUnidade(v)}
                            options={unidades.map((c) => ({ value: String(c.id), label: c.nome }))}
                            size="sm"
                            className="mt-1.5 w-60 max-w-full"
                        />
                    ) : (
                        <p className="mt-0.5 text-xs font-medium text-neutral-400">{unidade?.nome || 'Nenhuma unidade que você administra'}</p>
                    )}
                </div>
                <button type="button" onClick={() => void fechar()} className="rounded-full p-2 text-neutral-400 hover:bg-neutral-100" aria-label="Fechar">
                    <X size={18} />
                </button>
            </div>
            {!unidade ? (
                <p className="px-5 py-4 text-sm text-neutral-600 sm:px-6">Você não administra nenhuma unidade desta pessoa. Peça a quem administra a unidade em que ela trabalha.</p>
            ) : (
                <>
                    <div className="flex shrink-0 gap-4 border-b border-black/5 px-5 sm:px-6">
                        {ABAS.map(([id, label]) => (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setAba(id)}
                                className={`border-b-2 py-2.5 text-sm font-medium ${aba === id ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-800'}`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                        {aba === 'permissoes' && renderPermissoes()}
                        {aba === 'horarios' && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">{renderHorarios()}</div>}
                        {aba === 'comissao' && <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 py-4 sm:px-6">{renderComissao()}</div>}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-black/5 px-5 py-4 sm:px-6">
                        {podeRetirar ? (
                            <button type="button" onClick={() => setRetirando(true)} className="h-9 rounded-md px-1 text-left text-sm font-medium text-rose-600 hover:text-rose-700">
                                Retirar acesso desta unidade
                            </button>
                        ) : <span />}
                        <div className="ml-auto flex gap-2">
                            <button type="button" onClick={() => void fechar()} className={sairClasse}>{aba === 'comissao' ? 'Fechar' : 'Cancelar'}</button>
                            {aba !== 'comissao' && (
                                <button
                                    type="button"
                                    onClick={() => void (aba === 'permissoes' ? salvarAcesso() : salvarHorario())}
                                    disabled={salvando || !podeSalvar}
                                    className={acaoClasse}
                                >
                                    {salvando ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Salvar
                                </button>
                            )}
                        </div>
                    </div>
                </>
            )}
            {retirando && unidade && (
                <RemoverAcesso
                    pessoa={{ id: pessoa.id, nome: pessoa.nome }}
                    clinica={{ id: Number(unidade.id), nome: unidade.nome }}
                    colegas={colegas}
                    onFechar={() => setRetirando(false)}
                    onRetirado={onRetirado}
                />
            )}
        </>
    );
}
