'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { dados as tabelas } from '@/lib/local/consulta';
import { fraseDeErro } from '@/lib/fraseDeErro';
import Modal from '@/components/ui/Modal';
import CustomSelect from '@/components/ui/CustomSelect';

type Props = {
    pessoa: { id: number | string; nome: string };
    clinica: { id: number; nome: string };
    /** Com quem as tarefas podem ficar: a equipe desta unidade, sem a pessoa que sai. */
    colegas: Array<{ id: number | string; nome: string }>;
    onFechar: () => void;
    onRetirado: (mensagem: string) => void;
};

const primeiroNome = (nome: string) => nome.trim().split(/\s+/)[0] || nome;

/**
 * Tira a pessoa de uma unidade. Antes, diz o que ela deixa pela frente: as consultas continuam na agenda, e as
 * tarefas abertas mudam de mãos aqui mesmo.
 */
export default function RemoverAcesso({ pessoa, clinica, colegas, onFechar, onRetirado }: Props) {
    const nome = primeiroNome(pessoa.nome);
    // undefined = contando; null = não deu para contar (nunca vira zero).
    const [consultas, setConsultas] = useState<number | null | undefined>(undefined);
    const [tarefas, setTarefas] = useState<number | null | undefined>(undefined);
    // Convites que ela fez para esta unidade e ninguém respondeu: saem junto, senão continuariam trazendo gente em nome dela.
    const [convites, setConvites] = useState(0);
    const [destino, setDestino] = useState('');
    const [retirando, setRetirando] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const emCurso = useRef(false);

    useEffect(() => {
        let vivo = true;
        void Promise.all([
            tabelas.from('agendamentos').select('id', { count: 'exact', head: true })
                .eq('clinica_id', clinica.id).eq('profissional_id', pessoa.id)
                .or('status.eq.agendado,status.is.null').gte('data_hora', new Date().toISOString()),
            tabelas.from('tarefas').select('id', { count: 'exact', head: true })
                .eq('clinica_id', clinica.id).eq('responsavel_id', pessoa.id).neq('status', 'concluido'),
            supabase.from('convites_equipe').select('id', { count: 'exact', head: true })
                .eq('convidante_profissional_id', pessoa.id).eq('status', 'pendente')
                .contains('clinica_ids', [clinica.id]).gt('expires_at', new Date().toISOString()),
        ]).then(([c, t, v]) => {
            if (!vivo) return;
            setConsultas(c.error ? null : c.count ?? null);
            setTarefas(t.error ? null : t.count ?? null);
            // Sem conseguir contar, quem diz é o banco, depois de retirar.
            setConvites(v.error ? 0 : v.count ?? 0);
        });
        return () => { vivo = false; };
    }, [clinica.id, pessoa.id]);

    /** Devolve false se havia tarefa e ela não mudou de mãos. */
    async function passarTarefas(): Promise<boolean> {
        if (tarefas === 0) return true;
        const { data, error } = await supabase.from('tarefas')
            .update({ responsavel_id: destino ? Number(destino) : null })
            .eq('clinica_id', clinica.id).eq('responsavel_id', pessoa.id).neq('status', 'concluido')
            .select('id');
        if (error) return false;
        // Zero linhas com tarefa contada é a recusa do banco, que não vem como erro.
        return !tarefas || (data?.length ?? 0) > 0;
    }

    async function retirar() {
        if (emCurso.current) return;
        emCurso.current = true;
        setRetirando(true);
        setErro(null);
        // Direto na nuvem, também no aplicativo: tirar acesso vale na hora, não espera a fila.
        const { data, error } = await supabase.rpc('equipe_remover_acesso', { p_profissional: Number(pessoa.id), p_clinica: clinica.id });
        if (error) {
            setErro(fraseDeErro(error, 'Não foi possível retirar o acesso. Tente de novo.'));
            setRetirando(false);
            emCurso.current = false;
            return;
        }
        const tarefasOk = await passarTarefas();
        const feito = data as { clinicas_restantes?: number; convites?: number } | null;
        const restantes = Number(feito?.clinicas_restantes ?? 0);
        const cancelados = Number(feito?.convites ?? 0);
        onRetirado([
            `${pessoa.nome} não entra mais em ${clinica.nome}.`,
            restantes > 0 ? `Ainda entra em ${restantes} ${restantes === 1 ? 'unidade' : 'unidades'} da rede.` : null,
            cancelados > 0 ? (cancelados === 1
                ? `Um convite que ${nome} tinha feito para esta unidade deixou de valer.`
                : `${cancelados} convites que ${nome} tinha feito para esta unidade deixaram de valer.`) : null,
            tarefasOk ? null : `As tarefas abertas continuam no nome de ${nome}: passe para outra pessoa em Tarefas.`,
        ].filter(Boolean).join(' '));
    }

    const contando = consultas === undefined || tarefas === undefined;

    return (
        <Modal open onClose={retirando ? () => undefined : onFechar} perguntarAoFechar={false} maxWidth="md" zIndex={100} hideCloseButton panelClassName="rounded-xl border border-neutral-200 bg-white">
            <div className="shrink-0 border-b border-black/5 px-5 py-4 sm:px-6">
                <h2 className="text-lg font-semibold text-neutral-900">Retirar acesso</h2>
                <p className="mt-0.5 text-xs font-medium text-neutral-400">{pessoa.nome} · {clinica.nome}</p>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-sm leading-relaxed text-neutral-700 sm:px-6">
                <p>{nome} deixa de entrar em {clinica.nome} na hora (no aplicativo de computador, assim que ele conectar à internet). O que já foi registrado continua no sistema, com o mesmo nome.</p>
                {contando ? (
                    <p className="flex items-center gap-2 text-neutral-500"><Loader2 size={14} className="animate-spin" /> Conferindo consultas e tarefas…</p>
                ) : (
                    <>
                        {consultas === null ? (
                            <p className="text-amber-800">Não deu para conferir as consultas marcadas. Veja na Agenda depois de retirar.</p>
                        ) : consultas > 0 ? (
                            <p>
                                {consultas === 1 ? 'Há 1 consulta marcada' : `Há ${consultas} consultas marcadas`} com {nome} daqui para a frente.
                                {' '}{consultas === 1 ? 'Ela continua na agenda: abra para passar a outro profissional.' : 'Elas continuam na agenda: abra cada uma para passar a outro profissional.'}
                            </p>
                        ) : (
                            <p>Não há consulta marcada com {nome} daqui para a frente.</p>
                        )}
                        {convites > 0 && (
                            <p>
                                {convites === 1
                                    ? `Um convite que ${nome} fez para esta unidade ainda não foi respondido e deixa de valer. Se a pessoa ainda deve entrar, convide de novo.`
                                    : `${convites} convites que ${nome} fez para esta unidade ainda não foram respondidos e deixam de valer. Se as pessoas ainda devem entrar, convide de novo.`}
                            </p>
                        )}
                        {(tarefas === null || tarefas > 0) && (
                            <label className="block">
                                <span className="mb-1.5 block text-xs font-medium text-neutral-500">
                                    {tarefas === null ? 'Tarefas abertas ficam com' : tarefas === 1 ? '1 tarefa aberta fica com' : `${tarefas} tarefas abertas ficam com`}
                                </span>
                                <CustomSelect
                                    value={destino}
                                    onChange={setDestino}
                                    options={[{ value: '', label: 'Sem responsável' }, ...colegas.map((c) => ({ value: String(c.id), label: c.nome }))]}
                                    size="md"
                                    disabled={retirando}
                                />
                            </label>
                        )}
                    </>
                )}
                {erro && <p role="alert" className="text-sm text-rose-600">{erro}</p>}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-4 sm:px-6">
                <button type="button" onClick={onFechar} disabled={retirando} className="h-9 rounded-md px-3 text-sm font-medium text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900 disabled:opacity-40">Cancelar</button>
                <button type="button" onClick={() => void retirar()} disabled={retirando || contando} className="inline-flex h-9 items-center gap-1.5 rounded-md bg-rose-600 px-3 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-40">
                    {retirando && <Loader2 size={15} className="animate-spin" />} Retirar acesso
                </button>
            </div>
        </Modal>
    );
}
