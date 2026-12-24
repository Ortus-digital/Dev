'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { dados as tabelas, usuarioDaSessao } from '@/lib/local/consulta';
import { useClinica } from '@/app/context/ClinicaContext';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { LoginBrandPanel } from '@/app/login/page';
import { esquecerModulos } from '@/lib/authCookies';
import { readProfileSession } from '@/lib/profileSession';
import { confirmarSaida, encerrarSessao } from '@/lib/sessao';
import { destinoInterno } from '@/lib/destinoInterno';
import { Building2, ChevronRight, Globe, LogOut } from 'lucide-react';

function nomeRede(c: { redes?: { nome?: string } | { nome?: string }[] | null }): string | null {
    const r = c?.redes;
    if (!r) return null;
    const obj = Array.isArray(r) ? r[0] : r;
    return obj?.nome || null;
}

type ClinicaOpcao = {
    id: string | number;
    nome: string;
    endereco?: string | null;
    redes?: { nome?: string } | { nome?: string }[] | null;
};

const TODAS: ClinicaOpcao = { id: 'todas', nome: 'Todas as clínicas', endereco: 'Visão geral' };

export default function SelecaoClinica() {
    // A mesma lista do menu: o contexto lê, confirma e tenta de novo sozinho quando a internet falha.
    const { clinics, loading, falhaAoCarregar, listaConfirmada, refreshClinics, setActiveClinicById } = useClinica();
    const [nome, setNome] = useState('');
    // O que está guardado no navegador só entra depois da primeira pintura: o servidor desenha esta tela sem conhecê-lo.
    const [montada, setMontada] = useState(false);
    const router = useRouter();
    const { showConfirm } = useCustomAlert();
    // A visão geral só faz sentido com mais de uma unidade.
    const opcoes: ClinicaOpcao[] = !montada ? [] : clinics.length > 1 ? [TODAS, ...clinics] : clinics;

    useEffect(() => {
        let vivo = true;
        setMontada(true);
        setNome(readProfileSession()?.nome || '');
        void (async () => {
            const user = await usuarioDaSessao();
            if (!user) return;
            const { data } = await tabelas.from('profissionais').select('nome').eq('user_id', user.id).maybeSingle();
            if (vivo && data?.nome) setNome(data.nome);
        })().catch(() => undefined);
        return () => { vivo = false; };
    }, []);

    function selecionar(id: string) {
        // O que o navegador lembrava era da unidade de antes: sem isto a primeira tela podia ser barrada por engano.
        esquecerModulos();
        setActiveClinicById(id === 'todas' ? 'all' : id);
        // Volta ao destino pedido antes do login (ex.: link de convite). Só caminho deste site:
        // '/\golpe.example' passava pela checagem por prefixo e o navegador abria outro site.
        const destino = destinoInterno(new URLSearchParams(window.location.search).get('redirect'), ['/login', '/selecao']) || '/dashboard';
        router.replace(destino);
    }

    async function sair() {
        if (!(await confirmarSaida(showConfirm))) return;
        await encerrarSessao();
        router.push('/login');
    }

    const primeiroNome = nome.trim().split(/\s+/)[0];

    return (
        <div className="flex min-h-[100dvh] w-full flex-col font-poppins lg:flex-row">
            <div className="h-[28vh] min-h-[180px] shrink-0 bg-white pt-3 sm:pt-4 lg:hidden">
                <LoginBrandPanel className="h-full !p-0 px-3 pb-0 sm:px-4" />
            </div>

            <div className="relative z-10 flex flex-1 flex-col bg-white lg:max-w-[50%] lg:shrink-0">
                <div className="flex flex-1 flex-col items-center justify-center px-4 py-8 sm:px-10 sm:py-14">
                    <div className="w-full max-w-[420px]">
                        <div className="mb-8 text-center">
                            <img src="/landing/ortus-wordmark.svg" alt="Ortus" className="mx-auto mb-6 h-6 w-auto brightness-0 sm:h-[1.65rem]" />
                            <h1 className="text-[1.5rem] font-bold leading-tight tracking-tight text-neutral-900 sm:text-[1.65rem]">
                                {primeiroNome ? `Olá, ${primeiroNome}` : 'Olá'}
                            </h1>
                            {opcoes.length > 0 && (
                                <p className="mx-auto mt-2 max-w-[320px] text-xs leading-relaxed text-neutral-500 sm:text-[13px]">
                                    Escolha a unidade para continuar.
                                </p>
                            )}
                        </div>

                        <div className="max-h-[52vh] space-y-2 overflow-y-auto pr-0.5 sm:max-h-[58vh]">
                            {opcoes.length === 0 && falhaAoCarregar && !loading ? (
                                <div className="rounded-[1.15rem] bg-[#f3f4f1] px-4 py-8 text-center text-sm text-neutral-500">
                                    <p>Não foi possível carregar suas clínicas. Confira a internet.</p>
                                    <button
                                        type="button"
                                        onClick={() => void refreshClinics()}
                                        className="mt-4 inline-flex h-10 items-center rounded-full bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800"
                                    >
                                        Tentar de novo
                                    </button>
                                </div>
                            ) : opcoes.length === 0 && listaConfirmada && !loading ? (
                                <div className="rounded-[1.15rem] bg-[#f3f4f1] px-4 py-8 text-center text-sm text-neutral-500">
                                    <p>Sua conta ainda não está em nenhuma clínica.</p>
                                    <p className="mt-1">Se alguém convidou você, responda ao convite no seu perfil.</p>
                                    <Link
                                        href="/perfil#convites"
                                        className="mt-4 inline-flex h-10 items-center rounded-full bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800"
                                    >
                                        Ver convites
                                    </Link>
                                </div>
                            ) : opcoes.length === 0 ? (
                                Array.from({ length: 3 }).map((_, i) => (
                                    <div key={i} className="flex h-[4.5rem] animate-pulse items-center gap-3 rounded-[1.15rem] bg-[#f3f4f1] px-3" />
                                ))
                            ) : (
                                opcoes.map((c) => {
                                    const todas = String(c.id) === 'todas';
                                    const rede = nomeRede(c);
                                    return (
                                        <button
                                            key={String(c.id)}
                                            type="button"
                                            onClick={() => selecionar(String(c.id))}
                                            className="flex w-full items-center gap-3 rounded-[1.15rem] border border-black/8 bg-white px-3 py-3 text-left transition-colors hover:border-black/15 hover:bg-[#f8f8f6] sm:px-4"
                                        >
                                            <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${todas ? 'bg-neutral-900 text-white' : 'bg-[#f3f4f1] text-neutral-700'}`}>
                                                {todas ? <Globe size={18} strokeWidth={1.75} /> : <Building2 size={18} strokeWidth={1.75} />}
                                            </span>
                                            <span className="min-w-0 flex-1">
                                                {!todas && rede ? (
                                                    <span className="block truncate text-[10px] font-semibold uppercase tracking-wider text-neutral-400">{rede}</span>
                                                ) : null}
                                                <span className="block break-words text-sm font-semibold text-neutral-900">{c.nome}</span>
                                                <span className="mt-0.5 block truncate text-xs text-neutral-500">{c.endereco || 'Unidade'}</span>
                                            </span>
                                            <ChevronRight size={18} className="shrink-0 text-neutral-300" />
                                        </button>
                                    );
                                })
                            )}
                        </div>

                        <button
                            type="button"
                            onClick={sair}
                            className="mt-6 flex w-full items-center justify-center gap-2 rounded-full border border-black/10 py-3 text-sm font-medium text-neutral-600 transition-colors hover:bg-[#f3f4f1] hover:text-neutral-900"
                        >
                            <LogOut size={16} />
                            Sair da conta
                        </button>
                    </div>
                </div>
            </div>

            <div className="hidden min-h-[100dvh] flex-1 bg-white lg:flex lg:flex-col">
                <LoginBrandPanel className="flex-1" />
            </div>
        </div>
    );
}
