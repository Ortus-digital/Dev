'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { juntarTentativas, type Envio, type EnvioGravado, type SituacaoDoEnvio } from '@/lib/whatsappEnvios';
import { formatarTelefone } from '@/lib/whatsappTelefone';

type Props = {
  clinicaId: string;
  /** Abre a conversa com a mensagem pronta para a pessoa conferir e enviar. Ausente quando não dá para conversar daqui. */
  onEscrever?: (envio: Envio) => void;
};

const TIPOS: Record<string, string> = {
  confirmacao: 'Confirmação',
  mudanca: 'Mudança de horário',
  lembrete: 'Lembrete',
  pos_consulta: 'Pós-consulta',
  aniversario: 'Aniversário',
  retorno: 'Retorno',
};

const STATUS: Record<SituacaoDoEnvio, { rotulo: string; classe: string }> = {
  enviando: { rotulo: 'Enviando', classe: 'bg-amber-50 text-amber-700' },
  enviada: { rotulo: 'Enviada', classe: 'bg-emerald-50 text-emerald-700' },
  refazendo: { rotulo: 'Vai tentar de novo', classe: 'bg-amber-50 text-amber-700' },
  falha: { rotulo: 'Falhou', classe: 'bg-rose-50 text-rose-700' },
};

const COLUNAS = 'id, chave, tipo, paciente_id, nome, telefone, texto, status, erro, created_at, updated_at';
const ULTIMAS = 500;
const SO_FALHAS = 'falhas';
/** Falhas que se resolvem no cadastro, não na conversa. */
const DO_CADASTRO = new Set(['Telefone inválido.', 'Este número não tem WhatsApp.']);
const ACAO = 'inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 sm:h-8 sm:text-xs';

export default function Historico({ clinicaId, onEscrever }: Props) {
  /** null = ainda não leu. */
  const [envios, setEnvios] = useState<Envio[] | null>(null);
  const [erro, setErro] = useState('');
  const [filtro, setFiltro] = useState('todos');
  const [aberto, setAberto] = useState<string | null>(null);
  const ultimaLeitura = useRef(0);

  const carregar = useCallback(async () => {
    const leitura = ++ultimaLeitura.current;
    const { data, error } = await tabelas.from('whatsapp_envios')
      .select(COLUNAS)
      .eq('clinica_id', Number(clinicaId))
      .order('created_at', { ascending: false })
      .limit(ULTIMAS);
    if (leitura !== ultimaLeitura.current) return;
    if (error) {
      setErro(fraseDeErro(error, 'Não foi possível carregar o histórico. Tente de novo em instantes.'));
      return;
    }
    setErro('');
    setEnvios(juntarTentativas((data || []) as EnvioGravado[]));
  }, [clinicaId]);

  useEffect(() => {
    void carregar();
    const id = window.setInterval(() => { void carregar(); }, 30_000);
    return () => window.clearInterval(id);
  }, [carregar]);

  const visiveis = useMemo(
    () => (envios || []).filter((e) => filtro === 'todos' || (filtro === SO_FALHAS ? e.situacao === 'falha' : e.tipo === filtro)),
    [envios, filtro],
  );
  const hoje = new Date().toDateString();
  // Sem ter lido, traço: zero diria que nada saiu.
  const enviadasHoje = envios ? envios.filter((e) => e.situacao === 'enviada' && new Date(e.created_at).toDateString() === hoje).length : null;
  const falhas = envios ? envios.filter((e) => e.situacao === 'falha').length : null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 pb-4 lg:pb-6">
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
          <p className="text-xs text-neutral-500">Enviadas hoje</p>
          <p className="mt-1 text-2xl font-semibold text-neutral-900">{enviadasHoje ?? '—'}</p>
        </div>
        <div className="rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
          <p className="text-xs text-neutral-500">Falhas recentes</p>
          <p className={`mt-1 text-2xl font-semibold ${falhas ? 'text-rose-600' : 'text-neutral-900'}`}>{falhas ?? '—'}</p>
        </div>
      </div>

      <section className="rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
        <div className="flex flex-wrap gap-1.5 text-[13px] sm:text-xs">
          {['todos', ...Object.keys(TIPOS), SO_FALHAS].map((chave) => (
            <button
              key={chave}
              type="button"
              onClick={() => setFiltro(chave)}
              aria-pressed={filtro === chave}
              className={`inline-flex h-10 items-center rounded-full px-3.5 sm:h-auto sm:px-2.5 sm:py-1 ${filtro === chave ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-neutral-100'}`}
            >
              {chave === 'todos' ? 'Todas' : chave === SO_FALHAS ? 'Falharam' : TIPOS[chave]}
            </button>
          ))}
        </div>

        {erro && <p role="alert" className="mt-4 text-sm text-rose-600">{erro}</p>}
        {!envios ? !erro && (
          <div aria-busy="true" aria-label="Carregando o histórico" className="mt-3 space-y-2">
            {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-12 animate-pulse rounded-md bg-neutral-50" />)}
          </div>
        ) : visiveis.length === 0 ? (
          <p className="mt-4 text-sm text-neutral-400">
            {filtro === SO_FALHAS ? 'Nenhuma falha.' : filtro === 'todos' ? 'Nenhuma mensagem automática enviada ainda.' : 'Nenhuma mensagem deste tipo.'}
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-black/[0.05]">
            {visiveis.map((envio) => {
              const id = String(envio.id);
              return <Linha key={id} envio={envio} aberto={aberto === id} onAbrir={() => setAberto(aberto === id ? null : id)} onEscrever={onEscrever} />;
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function Linha({ envio, aberto, onAbrir, onEscrever }: { envio: Envio; aberto: boolean; onAbrir: () => void; onEscrever?: (envio: Envio) => void }) {
  const status = STATUS[envio.situacao];
  const falhou = envio.situacao === 'falha';
  const doCadastro = falhou && DO_CADASTRO.has(envio.motivo || '');
  return (
    <li>
      <button type="button" onClick={onAbrir} aria-expanded={aberto} className="w-full py-3 text-left">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {/* No celular o nome quebra em vez de cortar. */}
            <p className="break-words text-sm font-medium text-neutral-900 sm:truncate">{envio.nome || formatarTelefone(envio.telefone)}</p>
            <p className="text-xs text-neutral-400">
              {TIPOS[envio.tipo] || envio.tipo} · {new Date(envio.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
              {envio.tentativas > 1 && ` · ${envio.tentativas} tentativas`}
            </p>
          </div>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${status.classe}`}>{status.rotulo}</span>
        </div>
      </button>
      {aberto && (
        <div className="space-y-2 pb-3">
          {envio.texto && <p className="whitespace-pre-wrap rounded-xl bg-neutral-50 px-3 py-2 text-xs text-neutral-700">{envio.texto}</p>}
          {envio.motivo && (
            <p className={`text-xs ${falhou ? 'text-rose-600' : 'text-amber-700'}`}>
              {envio.motivo}
              {doCadastro && ' Confira o telefone no cadastro do paciente.'}
              {envio.situacao === 'refazendo' && ' O Ortus tenta de novo sozinho.'}
            </p>
          )}
          {doCadastro && envio.paciente_id && <Link href={`/pacientes/${envio.paciente_id}`} className={ACAO}>Abrir o cadastro</Link>}
          {falhou && !doCadastro && envio.telefone && onEscrever && (
            <button type="button" onClick={() => onEscrever(envio)} className={ACAO}>Escrever na conversa</button>
          )}
        </div>
      )}
    </li>
  );
}
