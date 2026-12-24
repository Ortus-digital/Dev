import { atendePacientes } from '@/lib/agendaAcesso';
import { lerDinheiro } from '@/lib/dinheiro';
import { MODULES, buildModuleAccessMap } from '@/lib/modules';
import { DURACAO_MAXIMA } from '@/lib/regrasHorario';
import type { HorarioAtendimento } from '@/lib/horarioProfissional';
import type { CommissionTrigger, ModuleName } from '@/lib/types/permissions';

/** Regras da tela Equipe, sem banco nem React. */

export type MapaModulos = Record<ModuleName, boolean>;
export type NivelAcesso = 'comum' | 'admin';

export type PessoaDaEquipe = {
    id: number | string;
    nome: string;
    cargo?: string | null;
    nivel_acesso?: string | null;
    user_id?: string | null;
    precisa_trocar_senha?: boolean | null;
    is_super_admin?: boolean | null;
    /** false = conta desligada. */
    ativo?: boolean | null;
    clinicas?: Array<{ id: string | number; nome: string; convidado?: boolean }>;
    foto_url?: string | null;
};

export const CARGOS = ['Dentista', 'Auxiliar', 'Recepcionista', 'Comercial', 'Financeiro', 'Protético', 'Gestor', 'Outro'];

/** A lista, com o cargo de agora na frente quando ele não está nela (escrito à mão em Meu perfil, por exemplo). */
export function opcoesDeCargo(atual?: string | null): Array<{ value: string; label: string }> {
    const cargo = (atual || '').trim();
    return (cargo && !CARGOS.includes(cargo) ? [cargo, ...CARGOS] : CARGOS).map((c) => ({ value: c, label: c }));
}

/** O que o cargo muda para quem não é administrador, dito embaixo do campo. */
export function agendaDoCargo(cargo: string): string {
    if (!cargo.trim()) return 'O cargo define a agenda que a pessoa vê.';
    return atendePacientes(cargo) ? 'Com este cargo, vê e marca só na própria agenda.' : 'Com este cargo, vê e marca na agenda de todos.';
}

/** Só está aqui como convidado: o nível dele vale na clínica de origem, não nesta. */
export function soConvidado(p: PessoaDaEquipe): boolean {
    return (p.clinicas?.length ?? 0) > 0 && p.clinicas!.every((c) => c.convidado === true);
}

export function administraNaEquipe(p: PessoaDaEquipe): boolean {
    return p.nivel_acesso === 'admin' && !soConvidado(p);
}

/** O que a lista escreve embaixo do nome. */
export function papelNaEquipe(p: PessoaDaEquipe): string | null {
    if (soConvidado(p)) return 'Convidado de outra rede';
    return p.nivel_acesso === 'admin' ? 'Administrador' : null;
}

export function situacaoNaEquipe(p: PessoaDaEquipe): { rotulo: string; ponto: string } {
    if (p.ativo === false) return { rotulo: 'Desativado', ponto: 'bg-neutral-400' };
    if (p.precisa_trocar_senha) return { rotulo: 'Senha provisória', ponto: 'bg-amber-500' };
    return { rotulo: 'Ativo', ponto: 'bg-emerald-500' };
}

/** As linhas de permissoes_modulos de uma pessoa, uma por unidade pedida. Sem linha é não. */
export function mapasPorUnidade(
    unidades: Array<string | number>,
    linhas: Array<{ clinica_id: string | number | null; modulo: string | null; pode_acessar: boolean | null }>,
): Record<string, MapaModulos> {
    const mapas: Record<string, MapaModulos> = {};
    for (const id of unidades) mapas[String(id)] = buildModuleAccessMap(false);
    for (const linha of linhas) {
        const mapa = mapas[String(linha.clinica_id)];
        const modulo = MODULES.find((m) => m.id === linha.modulo);
        if (mapa && modulo) mapa[modulo.id] = linha.pode_acessar === true;
    }
    return mapas;
}

export const semModulo = (mapa: MapaModulos | undefined) => !mapa || MODULES.every((m) => !mapa[m.id]);

export type LinhaParaGravar = { profissional_id: number; clinica_id: number; modulo: ModuleName; pode_acessar: boolean };

/**
 * Só o que mudou na tela: outra pessoa pode ter mexido em outro módulo da mesma unidade.
 * Administrador da casa tem tudo, então os módulos das unidades dele não são gravados.
 */
export function permissoesParaGravar({ profissionalId, unidades, nivel, lidos, mapas }: {
    profissionalId: number;
    unidades: Array<{ id: string | number; convidado?: boolean }>;
    nivel: NivelAcesso;
    lidos: Record<string, MapaModulos>;
    mapas: Record<string, MapaModulos>;
}): LinhaParaGravar[] {
    return unidades.flatMap((unidade) => {
        const id = String(unidade.id);
        const antes = lidos[id];
        const agora = mapas[id];
        if (!antes || !agora || (nivel === 'admin' && unidade.convidado !== true)) return [];
        return MODULES
            .filter((m) => agora[m.id] !== antes[m.id])
            .map((m) => ({ profissional_id: profissionalId, clinica_id: Number(unidade.id), modulo: m.id, pode_acessar: agora[m.id] }));
    });
}

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** O que impede de salvar o horário, em frase. null = pode salvar. */
export function problemaNoHorario(h: HorarioAtendimento): string | null {
    if (!HORA.test(h.inicio) || !HORA.test(h.fim)) return 'Informe a hora de início e a de término.';
    if (h.fim <= h.inicio) return 'O término precisa ser depois do início.';
    if (!Number.isInteger(h.intervalo) || h.intervalo < 5 || h.intervalo > DURACAO_MAXIMA) {
        return `A duração da consulta vai de 5 a ${DURACAO_MAXIMA} minutos.`;
    }
    if (!Number.isInteger(h.limiteSimultaneo) || h.limiteSimultaneo < 1) return 'O limite simultâneo é de pelo menos 1.';
    if (!Object.values(h.dias).some(Boolean)) return 'Marque pelo menos um dia de atendimento.';
    return null;
}

export const GATILHOS_COMISSAO: Array<{ value: CommissionTrigger; label: string; detalhe: string }> = [
    { value: 'debito_recebido', label: 'Débito Recebido', detalhe: 'Sobre o que entrou no caixa, já sem a taxa da maquininha.' },
    { value: 'tratamento_finalizado', label: 'Tratamento Finalizado', detalhe: 'Sobre o valor do tratamento, com o desconto do orçamento. Vai para o profissional do tratamento.' },
    { value: 'orcamento_aprovado', label: 'Orçamento Aprovado', detalhe: 'Sobre o total aprovado, com o desconto. Vai para o profissional do orçamento.' },
];

export const TIPOS_COMISSAO = [
    { value: 'percentual', label: 'Percentual (%)' },
    { value: 'valor_fixo', label: 'Valor Fixo (R$)' },
];

export const rotuloGatilho = (valor: string) => GATILHOS_COMISSAO.find((g) => g.value === valor)?.label || valor;

export const formatarValorComissao = (tipo: string, valor: number) => (
    tipo === 'percentual'
        ? `${Number(valor).toFixed(2).replace('.', ',')}%`
        : `R$ ${Number(valor).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
);

/** O valor da regra no campo, com vírgula: 1250.5 vira 1250,5. */
export const valorComissaoNoCampo = (valor: number | string) => String(Number(valor) || 0).replace('.', ',');

/** Valor digitado na regra ("1.250,50" é mil duzentos e cinquenta). O banco paga no máximo 100% e não lança comissão de regra zerada. */
export function lerValorComissao(tipo: string, texto: string): { valor: number } | { erro: string } {
    const valor = lerDinheiro(texto);
    if (valor <= 0) return { erro: 'Informe um valor maior que zero para a comissão.' };
    if (tipo === 'percentual' && valor > 100) return { erro: 'A porcentagem vai até 100.' };
    return { valor };
}
