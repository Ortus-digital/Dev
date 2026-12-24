import { supabase } from '@/lib/supabase';
import { dados as tabelas } from '@/lib/local/consulta';
import { listar, modoDados } from '@/lib/local/cliente';
import { lerTudo } from '@/lib/paginar';

/**
 * Helpers de Multi-Tenant: garantem que toda busca de clínicas seja
 * estritamente filtrada pelo `auth.user.id` logado, via INNER JOIN
 * duplo (clinicas → profissionais_clinicas → profissionais).
 *
 * Use estes helpers em vez de `tabelas.from('clinicas').select('*')`,
 * que vazaria clínicas de outras redes.
 */

export type ClinicaSlim = {
    id: string | number;
    nome: string;
    endereco?: string | null;
    rede_id?: string | number | null;
    rede_nome?: string | null;
};

function nomeDaRede(redes: { nome?: string | null } | { nome?: string | null }[] | null | undefined) {
    if (!redes) return null;
    const rede = Array.isArray(redes) ? redes[0] : redes;
    return rede?.nome ?? null;
}

function clinicaEnxuta(row: { id: string | number; nome: string; endereco?: string | null; rede_id?: string | number | null; redes?: { nome?: string | null } | { nome?: string | null }[] | null }): ClinicaSlim {
    return {
        id: row.id,
        nome: row.nome,
        endereco: row.endereco ?? null,
        rede_id: row.rede_id ?? null,
        rede_nome: nomeDaRede(row.redes),
    };
}

/**
 * Cache curtíssimo por usuário.
 *
 * Várias telas (agenda, dashboard, seleção de clínica) pedem a mesma lista
 * logo na montagem. Sem cache, cada navegação repete 2–3 round-trips.
 * A chave inclui o id do usuário, o TTL é curto e qualquer evento de
 * mudança de clínica limpa tudo — então nunca fica "preso" a dado velho.
 */
const TTL_CLINICAS_MS = 20_000;
type CacheClinicas = { userId: string; em: number; dados: ClinicaSlim[] };
let cacheClinicas: CacheClinicas | null = null;
let emVooClinicas: { userId: string; promessa: Promise<ClinicaSlim[]> } | null = null;

/** Limpa o cache de clínicas (chame após criar/remover vínculo ou clínica). */
export function invalidarClinicasCache() {
    cacheClinicas = null;
    emVooClinicas = null;
}

if (typeof window !== 'undefined') {
    const limpar = () => invalidarClinicasCache();
    window.addEventListener('ortus:clinica-changed', limpar);
    window.addEventListener('ortus:active-clinic-changed', limpar);
    window.addEventListener('ortus:equipe-changed', limpar);
}

/**
 * Retorna as clínicas que o usuário logado pode acessar:
 *  - usuário comum: apenas as vinculadas via `profissionais_clinicas`.
 *  - super admin: todas (visão global do dono do SaaS).
 *
 * Use `restrictSuperAdminToVinculos: true` se quiser que mesmo um super
 * admin veja apenas seus próprios vínculos (raro — útil em telas que
 * representam um tenant específico).
 */
export async function fetchUserClinicas(opts?: { restrictSuperAdminToVinculos?: boolean }): Promise<ClinicaSlim[]> {
    // No desktop o banco local é a fonte; a nuvem pode estar fora do ar.
    if ((await modoDados()) === 'local') {
        return clinicasLocais(opts);
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
        invalidarClinicasCache();
        return [];
    }

    const userId = session.user.id;
    const podeCachear = !opts?.restrictSuperAdminToVinculos;
    if (podeCachear && cacheClinicas && cacheClinicas.userId === userId && Date.now() - cacheClinicas.em < TTL_CLINICAS_MS) {
        return cacheClinicas.dados;
    }
    // Leitura que falha devolve vazio, mas não fica no cache: a próxima chamada tenta de novo.
    const semFalha = (pedido: Promise<ClinicaSlim[]>) => pedido.catch(() => [] as ClinicaSlim[]);
    if (podeCachear && emVooClinicas && emVooClinicas.userId === userId) {
        return semFalha(emVooClinicas.promessa);
    }

    const promessa = buscarClinicasDoUsuario(userId, opts);
    if (podeCachear) {
        emVooClinicas = { userId, promessa };
        promessa
            .then((dados) => {
                cacheClinicas = { userId, em: Date.now(), dados };
            })
            .catch(() => undefined)
            .finally(() => {
                if (emVooClinicas?.promessa === promessa) emVooClinicas = null;
            });
    }
    return semFalha(promessa);
}

/** Clínicas permitidas, lidas do SQLite (desktop). */
async function clinicasLocais(opts?: { restrictSuperAdminToVinculos?: boolean }): Promise<ClinicaSlim[]> {
    try {
        const { data } = await supabase.auth.getSession();
        const userId = data.session?.user.id;
        const perfil = userId
            ? (await listar<{ id: number; is_super_admin: boolean | null }>('profissionais', {
                filtros: [{ col: 'user_id', op: 'eq', valor: userId }],
                limite: 1,
            }))[0]
            : null;

        const todas = await listar<ClinicaSlim>('clinicas', { ordem: [{ col: 'nome', asc: true }] });
        if (perfil?.is_super_admin && !opts?.restrictSuperAdminToVinculos) {
            return todas.map((c) => ({ id: c.id, nome: c.nome, endereco: c.endereco ?? null, rede_id: c.rede_id ?? null }));
        }
        if (!perfil?.id) return [];

        const vinculos = await listar<{ clinica_id: number }>('profissionais_clinicas', {
            filtros: [{ col: 'profissional_id', op: 'eq', valor: perfil.id }],
        });
        const ids = new Set(vinculos.map((v) => String(v.clinica_id)));
        return todas
            .filter((c) => ids.has(String(c.id)))
            .map((c) => ({ id: c.id, nome: c.nome, endereco: c.endereco ?? null, rede_id: c.rede_id ?? null }));
    } catch {
        return [];
    }
}

async function buscarClinicasDoUsuario(
    userId: string,
    opts?: { restrictSuperAdminToVinculos?: boolean },
): Promise<ClinicaSlim[]> {
    const exigir = (etapa: string, error: { message: string; code?: string; details?: string; hint?: string } | null) => {
        if (!error) return;
        console.error(
            `[clinicScoped] Falha em "${etapa}":\n` +
            `  message: ${error.message}\n` +
            `  details: ${error.details}\n` +
            `  hint:    ${error.hint}\n` +
            `  code:    ${error.code}`,
            error,
        );
        throw error;
    };

    // Estratégia em 3 etapas — compatível com as policies de RLS sem
    // depender de embeds aninhados.
    const { data: prof, error: profErr } = await tabelas.from('profissionais')
        .select('id, is_super_admin')
        .eq('user_id', userId)
        .maybeSingle();
    exigir('profissionais.select', profErr);

    // Super admin → visão global por padrão (a menos que opte por vínculos)
    if (prof?.is_super_admin && !opts?.restrictSuperAdminToVinculos) {
        const { data, error } = await tabelas.from('clinicas')
            .select('id, nome, endereco, rede_id, redes(nome)')
            .order('nome');
        exigir('clinicas.select (super admin)', error);
        return ((data || []) as Parameters<typeof clinicaEnxuta>[0][]).map(clinicaEnxuta);
    }

    if (!prof?.id) return [];

    const { data: vinculos, error: vincErr } = await tabelas.from('profissionais_clinicas')
        .select('clinica_id')
        .eq('profissional_id', prof.id);
    exigir('profissionais_clinicas.select', vincErr);

    const ids = Array.from(new Set((vinculos || []).map((v: any) => v.clinica_id))).filter((x) => x !== null && x !== undefined);
    if (ids.length === 0) return [];

    const { data, error } = await tabelas.from('clinicas')
        .select('id, nome, endereco, rede_id, redes(nome)')
        .in('id', ids as any)
        .order('nome');
    exigir('clinicas.select (in ids)', error);
    return ((data || []) as Parameters<typeof clinicaEnxuta>[0][]).map(clinicaEnxuta);
}

/**
 * Retorna a equipe (profissionais) visível ao usuário logado:
 *  - super admin: TODOS os profissionais.
 *  - demais usuários: profissionais que compartilham pelo menos UMA
 *    clínica com o usuário logado.
 *
 * Cada profissional vem com a lista deduplicada de clínicas em que
 * está vinculado (limitada às clínicas visíveis ao próprio usuário,
 * para evitar revelar a estrutura de outras redes).
 */
export type ProfissionalEquipe = {
    id: any;
    nome: string;
    cargo?: string | null;
    nivel_acesso?: string | null;
    user_id?: string | null;
    precisa_trocar_senha?: boolean | null;
    foto_url?: string | null;
    conselho?: string | null;
    cro?: string | null;
    is_super_admin?: boolean | null;
    /** false = conta desligada. */
    ativo?: boolean | null;
    /** `convidado`: entrou nesta clínica por convite de outra rede; nunca administra aqui. */
    clinicas: Array<{ id: any; nome: string; convidado?: boolean }>;
};

const COLUNAS_EQUIPE = 'id, nome, cargo, nivel_acesso, user_id, precisa_trocar_senha, foto_url, conselho, cro, is_super_admin, ativo';

/**
 * Leitura que falha devolve lista vazia, o que basta a quem só mostra nomes.
 * Com `exigir` ela lança: a tela que decide algo com a equipe precisa saber
 * que não leu, para não dizer que não há ninguém.
 */
export async function fetchUserEquipe(opts?: { exigir?: boolean }): Promise<ProfissionalEquipe[]> {
    try {
        return (await modoDados()) === 'local' ? await equipeLocal() : await equipeDaNuvem();
    } catch (erro) {
        if (opts?.exigir) throw erro;
        console.error('[clinicScoped] equipe não lida:', erro);
        return [];
    }
}

type VinculoDaEquipe = { profissional_id: number | string; convidado?: boolean | null; clinicas: { id: number | string; nome: string } | null };

async function equipeDaNuvem(): Promise<ProfissionalEquipe[]> {
    const { data: { session }, error: erroDaSessao } = await supabase.auth.getSession();
    if (erroDaSessao) throw erroDaSessao;
    if (!session) return [];

    const { data: prof, error: erroPerfil } = await tabelas.from('profissionais')
        .select('id, is_super_admin')
        .eq('user_id', session.user.id)
        .maybeSingle();
    if (erroPerfil) throw erroPerfil;
    if (!prof?.id) return [];

    // Super admin: visão global.
    if (prof.is_super_admin) {
        const [todos, vinculos] = await Promise.all([
            lerTudo<Record<string, unknown>>((de, ate) => tabelas.from('profissionais').select(COLUNAS_EQUIPE).order('nome').order('id').range(de, ate)),
            lerTudo<VinculoDaEquipe>((de, ate) => tabelas.from('profissionais_clinicas').select('profissional_id, convidado, clinicas(id, nome)').order('id').range(de, ate)),
        ]);
        return montarEquipe(todos, vinculos);
    }

    // 1) clínicas do usuário
    const { data: minhasClins, error: erroMinhas } = await tabelas.from('profissionais_clinicas')
        .select('clinica_id')
        .eq('profissional_id', prof.id);
    if (erroMinhas) throw erroMinhas;
    const idsClin = Array.from(new Set((minhasClins || []).map((v: { clinica_id: number }) => v.clinica_id)));
    if (idsClin.length === 0) return [];

    // 2) todos os vínculos dessas clínicas (= colegas + clínicas em comum)
    const vinculos = await lerTudo<VinculoDaEquipe>((de, ate) => tabelas.from('profissionais_clinicas')
        .select('profissional_id, convidado, clinicas(id, nome)')
        .in('clinica_id', idsClin)
        .order('id')
        .range(de, ate));

    const idsProf = Array.from(new Set(vinculos.map((v) => v.profissional_id)));
    if (idsProf.length === 0) return [];

    // 3) dados dos profissionais
    const { data: profs, error: erroProfs } = await tabelas.from('profissionais')
        .select(COLUNAS_EQUIPE)
        .in('id', idsProf)
        .order('nome');
    if (erroProfs) throw erroProfs;

    return montarEquipe(profs || [], vinculos);
}

/** Equipe visível, lida do SQLite (desktop). */
async function equipeLocal(): Promise<ProfissionalEquipe[]> {
    const { data } = await supabase.auth.getSession();
    const userId = data.session?.user.id;
    const eu = userId
        ? (await listar<{ id: number; is_super_admin: boolean | null }>('profissionais', {
            filtros: [{ col: 'user_id', op: 'eq', valor: userId }],
            limite: 1,
        }))[0]
        : null;
    if (!eu?.id) return [];

    const clinicas = await listar<{ id: number; nome: string }>('clinicas', { ordem: [{ col: 'nome', asc: true }] });
    const nomeClinica = new Map(clinicas.map((c) => [String(c.id), c]));

    let vinculos: Array<{ profissional_id: number; clinica_id: number; convidado?: boolean | null }>;
    if (eu.is_super_admin) {
        vinculos = await listar('profissionais_clinicas');
    } else {
        const meus = await listar<{ clinica_id: number }>('profissionais_clinicas', {
            filtros: [{ col: 'profissional_id', op: 'eq', valor: eu.id }],
        });
        const ids = meus.map((v) => v.clinica_id);
        if (ids.length === 0) return [];
        vinculos = await listar('profissionais_clinicas', {
            filtros: [{ col: 'clinica_id', op: 'in', valor: ids }],
        });
    }

    const idsProf = Array.from(new Set(vinculos.map((v) => v.profissional_id)));
    if (idsProf.length === 0) return [];
    const profs = await listar<ProfissionalEquipe>('profissionais', {
        filtros: [{ col: 'id', op: 'in', valor: idsProf }],
        ordem: [{ col: 'nome', asc: true }],
    });

    return montarEquipe(profs, vinculos.map((v) => ({
        profissional_id: v.profissional_id,
        convidado: v.convidado,
        clinicas: nomeClinica.get(String(v.clinica_id)) ?? null,
    })));
}

function montarEquipe(profs: any[], vinculos: VinculoDaEquipe[]): ProfissionalEquipe[] {
    const porPessoa = new Map<string, Map<string, ProfissionalEquipe['clinicas'][number]>>();
    for (const v of vinculos) {
        if (!v.clinicas) continue;
        const pessoa = String(v.profissional_id);
        const unidades = porPessoa.get(pessoa) || new Map<string, ProfissionalEquipe['clinicas'][number]>();
        const unidade = String(v.clinicas.id);
        if (!unidades.has(unidade)) unidades.set(unidade, { id: v.clinicas.id, nome: v.clinicas.nome, convidado: v.convidado === true });
        porPessoa.set(pessoa, unidades);
    }
    return profs.map((p) => ({ ...p, clinicas: Array.from(porPessoa.get(String(p.id))?.values() ?? []) }));
}
