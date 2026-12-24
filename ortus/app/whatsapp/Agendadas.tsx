'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { dados as tabelas } from '@/lib/local/consulta';
import { gravarLote, modoDados, sincronizarAgoraUI } from '@/lib/local/cliente';
import CampoData from '@/components/ui/CampoData';
import CampoHora from '@/components/ui/CampoHora';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { useRascunho } from '@/lib/rascunhos';
import { VARIAVEIS_WHATSAPP } from '@/lib/whatsappAutomacoes';
import { envioInterrompido, erroDeEnvio } from '@/lib/whatsappEnvios';
import { formatarTelefone, telefoneParaMandar } from '@/lib/whatsappTelefone';
import BuscaPaciente from './BuscaPaciente';
import type { PacienteBusca } from './api';

type Props = { clinicaId: string };

const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';
// Etiqueta de variável: 40px de toque no celular, compacta no computador.
const ETIQUETA = 'inline-flex h-10 items-center rounded-full px-3 text-xs sm:h-auto sm:px-2.5 sm:py-1 sm:text-[11px]';

type Agendada = {
  id: number;
  nome: string | null;
  telefone: string;
  texto: string;
  enviar_em: string;
  status: 'pendente' | 'enviando' | 'enviada' | 'falha' | 'cancelada';
  erro: string | null;
  updated_at: string | null;
};

const COLUNAS = 'id, nome, telefone, texto, enviar_em, status, erro, updated_at';
const PROXIMAS = 200;
const ANTERIORES = 100;
/** O banco aceita até aqui; o WhatsApp também. */
const TEXTO_MAXIMO = 4000;

type Destino = { chave: string; paciente_id: string | null; nome: string | null; telefone: string };

const MUDOU = { code: 'P0001', message: 'Esta mensagem mudou enquanto a tela estava aberta. Confira a situação dela na lista.' };

/** O que está sendo preenchido. Continua aqui se a pessoa for a outra aba e voltar. */
type Formulario = { destinos: Destino[]; telefone: string; data: string; hora: string; texto: string };

const STATUS: Record<Agendada['status'], { rotulo: string; classe: string }> = {
  pendente: { rotulo: 'Agendada', classe: 'bg-amber-50 text-amber-700' },
  enviando: { rotulo: 'Enviando', classe: 'bg-amber-50 text-amber-700' },
  enviada: { rotulo: 'Enviada', classe: 'bg-emerald-50 text-emerald-700' },
  falha: { rotulo: 'Falhou', classe: 'bg-rose-50 text-rose-700' },
  cancelada: { rotulo: 'Cancelada', classe: 'bg-neutral-100 text-neutral-500' },
};

/** Começa na hora cheia seguinte. Perto da meia-noite ela já é do outro dia, e a data vai junto. */
function formularioNovo(): Formulario {
  const d = new Date(Date.now() + 60 * 60_000);
  const dois = (n: number) => String(n).padStart(2, '0');
  return {
    destinos: [],
    telefone: '',
    data: `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`,
    hora: `${dois(d.getHours())}:00`,
    texto: '',
  };
}

const nadaPreenchido = (f: Formulario) => !f.destinos.length && !f.telefone.trim() && !f.texto.trim();

/** O ano só aparece quando não é este: é como se nota uma data digitada com o ano errado. */
function quandoSai(iso: string) {
  const d = new Date(iso);
  const ano = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' as const;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: ano, hour: '2-digit', minute: '2-digit' });
}

export default function Agendadas({ clinicaId }: Props) {
  const { showAlert, showConfirm } = useCustomAlert();
  const [proximas, setProximas] = useState<Agendada[]>([]);
  const [anteriores, setAnteriores] = useState<Agendada[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroLista, setErroLista] = useState('');
  const [form, setForm] = useRascunho<Formulario>(`whatsapp:agendar:${clinicaId}`, formularioNovo, nadaPreenchido);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const campo = useRef<HTMLTextAreaElement>(null);
  const ultimaLeitura = useRef(0);
  const { destinos, telefone, texto } = form;

  const mudar = (parcial: Partial<Formulario>) => {
    setForm({ ...form, ...parcial });
    setAviso('');
  };

  const carregar = useCallback(async () => {
    const leitura = ++ultimaLeitura.current;
    const consulta = () => tabelas.from('whatsapp_agendadas').select(COLUNAS).eq('clinica_id', Number(clinicaId));
    // As próximas vêm da mais cedo para a mais tarde: numa lista só, as de longe esconderiam a de hoje.
    const [aSair, antigas] = await Promise.all([
      consulta().in('status', ['pendente', 'enviando']).order('enviar_em', { ascending: true }).limit(PROXIMAS),
      consulta().in('status', ['enviada', 'falha', 'cancelada']).order('enviar_em', { ascending: false }).limit(ANTERIORES),
    ]);
    if (leitura !== ultimaLeitura.current) return;
    const falha = aSair.error || antigas.error;
    if (falha) {
      setErroLista(fraseDeErro(falha, 'Não foi possível carregar as mensagens agendadas. Tente de novo em instantes.'));
    } else {
      setErroLista('');
      setProximas((aSair.data || []) as Agendada[]);
      setAnteriores((antigas.data || []) as Agendada[]);
    }
    setCarregando(false);
  }, [clinicaId]);

  useEffect(() => {
    void carregar();
    const id = window.setInterval(() => { void carregar(); }, 20_000);
    return () => window.clearInterval(id);
  }, [carregar]);

  function adicionarPaciente(p: PacienteBusca) {
    const numero = telefoneParaMandar(p.telefone);
    if (!numero) {
      setErro(`O telefone de ${p.nome} está incompleto. Corrija no cadastro do paciente.`);
      return;
    }
    setErro('');
    if (destinos.some((d) => d.paciente_id === p.id)) return;
    mudar({ destinos: [...destinos, { chave: p.id, paciente_id: p.id, nome: p.nome, telefone: numero }] });
  }

  function adicionarTelefone() {
    const numero = telefoneParaMandar(telefone);
    if (!numero) {
      setErro('Digite o telefone com DDD.');
      return;
    }
    setErro('');
    const jaEsta = destinos.some((d) => d.telefone === numero);
    mudar({ telefone: '', destinos: jaEsta ? destinos : [...destinos, { chave: `tel:${numero}`, paciente_id: null, nome: null, telefone: numero }] });
  }

  function inserirVariavel(chave: string) {
    const token = `{{${chave}}}`;
    const inicio = campo.current?.selectionStart ?? texto.length;
    const fim = campo.current?.selectionEnd ?? texto.length;
    mudar({ texto: `${texto.slice(0, inicio)}${token}${texto.slice(fim)}` });
    window.setTimeout(() => {
      campo.current?.focus();
      campo.current?.setSelectionRange(inicio + token.length, inicio + token.length);
    }, 0);
  }

  async function agendar() {
    const corpo = texto.trim();
    if (!destinos.length) {
      return setErro(telefone.trim() ? 'Toque em Adicionar para incluir o número digitado.' : 'Escolha pelo menos um destinatário.');
    }
    if (telefone.trim()) return setErro('Toque em Adicionar para incluir o número digitado, ou apague-o.');
    if (!corpo) return setErro('Escreva a mensagem.');
    // Data ou hora digitada errado chega vazia: a mensagem não pode sair num dia que ninguém escolheu.
    if (!form.data) return setErro('Escolha a data.');
    if (!form.hora) return setErro('Escolha a hora.');
    const quando = new Date(`${form.data}T${form.hora}:00`);
    if (Number.isNaN(quando.getTime()) || quando.getTime() < Date.now() - 60_000) return setErro('Escolha uma data e hora no futuro.');
    setSalvando(true);
    setErro('');
    setAviso('');

    const linhas = destinos.map((d) => ({
      clinica_id: Number(clinicaId),
      paciente_id: d.paciente_id,
      nome: d.nome,
      telefone: d.telefone,
      texto: corpo,
      enviar_em: quando.toISOString(),
      // O banco do aplicativo não preenche o padrão da coluna.
      status: 'pendente',
    }));
    try {
      if (await modoDados() === 'local') {
        // Tudo ou nada: tentar de novo depois de um erro no meio agendaria em dobro para quem já tinha entrado.
        await gravarLote(linhas.map((dados) => ({ tabela: 'whatsapp_agendadas', op: 'insert' as const, dados })));
      } else {
        const { error } = await tabelas.from('whatsapp_agendadas').insert(linhas);
        if (error) throw error;
      }
      // Dia e hora ficam: quem agenda várias costuma usar os mesmos.
      setForm({ ...form, destinos: [], telefone: '', texto: '' });
      // No celular a lista de envios fica abaixo do formulário: o aviso confirma sem precisar rolar.
      setAviso(`${linhas.length > 1 ? `${linhas.length} mensagens agendadas` : 'Mensagem agendada'} para ${quandoSai(quando.toISOString())}.`);
      void sincronizarAgoraUI();
    } catch (err) {
      setErro(fraseDeErro(err, 'Não foi possível agendar. Nenhuma mensagem foi guardada: tente de novo em instantes.'));
    } finally {
      setSalvando(false);
      void carregar();
    }
  }

  /** Muda só se a mensagem ainda está como a tela mostra: ela pode ter saído, ou outra pessoa pode ter mexido. */
  async function mudarSituacao(item: Agendada, dados: Partial<Agendada>, falhou: string) {
    try {
      if (await modoDados() === 'local') {
        await gravarLote([{ tabela: 'whatsapp_agendadas', op: 'update', id: item.id, dados, esperado: { status: item.status } }]);
      } else {
        const { data, error } = await tabelas.from('whatsapp_agendadas')
          .update(dados)
          .eq('id', item.id)
          .eq('clinica_id', Number(clinicaId))
          .eq('status', item.status)
          .select('id');
        if (error) throw error;
        if (!data?.length) throw MUDOU;
      }
      // No aplicativo, o outro computador só sabe depois de sincronizar.
      void sincronizarAgoraUI();
    } catch (err) {
      void showAlert(fraseDeErro(err, falhou), { type: 'warning' });
    }
    void carregar();
  }

  async function cancelar(item: Agendada) {
    if (!(await showConfirm('Cancelar esta mensagem agendada?', { title: 'Cancelar envio', type: 'warning', confirmLabel: 'Cancelar envio', cancelLabel: 'Manter' }))) return;
    await mudarSituacao(item, { status: 'cancelada' }, 'Não foi possível cancelar o envio. Tente de novo.');
  }

  async function mandarDeNovo(item: Agendada) {
    const duvida = item.status === 'enviando' || /interrompido/.test(item.erro || '');
    const pergunta = duvida
      ? 'O envio parou no meio e a mensagem pode ter chegado. Confira na conversa antes de mandar de novo.'
      : 'A mensagem volta para a fila e sai em seguida, pelo número conectado.';
    if (!(await showConfirm(pergunta, { title: 'Mandar de novo?', type: 'warning', confirmLabel: 'Mandar de novo' }))) return;
    await mudarSituacao(item, { status: 'pendente', erro: null, enviar_em: new Date().toISOString() }, 'Não foi possível mandar de novo. Tente em instantes.');
  }

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-3 pb-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:pb-6">
      <section className="h-fit rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
        <h2 className="text-base font-semibold text-neutral-900">Agendar mensagem</h2>
        <p className="mt-0.5 text-xs text-neutral-500">Para um ou vários pacientes. Sai no horário escolhido pelo número conectado.</p>

        <div className="mt-4 space-y-3">
          <div className="space-y-2">
            <p className="block text-xs font-medium text-neutral-500">Para <span className="text-red-500">*</span></p>
            <BuscaPaciente clinicaId={clinicaId} onEscolher={adicionarPaciente} ignorar={destinos.map((d) => d.paciente_id || '')} />
            <div className="flex gap-2">
              <input
                value={telefone}
                onChange={(e) => mudar({ telefone: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); adicionarTelefone(); } }}
                inputMode="tel"
                aria-label="Número com DDD"
                placeholder="Ou um número: (11) 99999-0000"
                className="h-10 min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-3 text-sm outline-none focus:border-neutral-400"
              />
              <button type="button" onClick={adicionarTelefone} className="h-10 shrink-0 rounded-md border border-neutral-200 px-3 text-sm text-neutral-700 hover:bg-neutral-50">
                Adicionar
              </button>
            </div>
            {destinos.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {destinos.map((d) => {
                  const rotulo = d.nome || formatarTelefone(d.telefone);
                  return (
                    // Celular: o X de remover tem 40px; no computador a etiqueta continua compacta.
                    <span key={d.chave} className="inline-flex max-w-full items-center gap-1 rounded-full bg-neutral-100 pl-3 text-sm text-neutral-700 sm:py-1 sm:pl-2.5 sm:pr-1 sm:text-xs">
                      <span className="min-w-0 break-words">{rotulo}</span>
                      <button
                        type="button"
                        onClick={() => mudar({ destinos: destinos.filter((x) => x.chave !== d.chave) })}
                        aria-label={`Remover ${rotulo}`}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-200 hover:text-neutral-700 sm:h-auto sm:w-auto sm:p-0.5"
                      >
                        <X size={14} className="sm:h-3 sm:w-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <p className={ROTULO}>Data <span className="text-red-500">*</span></p>
              <CampoData value={form.data} onChange={(data) => mudar({ data })} />
            </div>
            <div>
              <p className={ROTULO}>Hora <span className="text-red-500">*</span></p>
              <CampoHora value={form.hora} onChange={(hora) => mudar({ hora })} passo={5} permiteVazio />
            </div>
          </div>

          <div>
            <p className={ROTULO}>Mensagem <span className="text-red-500">*</span></p>
            <textarea
              ref={campo}
              value={texto}
              onChange={(e) => mudar({ texto: e.target.value })}
              maxLength={TEXTO_MAXIMO}
              rows={4}
              aria-label="Mensagem"
              placeholder="Olá {{paciente_nome}}, ..."
              className="w-full resize-y rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm leading-5 outline-none focus:border-neutral-400"
            />
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {VARIAVEIS_WHATSAPP.filter((v) => !v.soConsulta).map((v) => (
                <button key={v.chave} type="button" onClick={() => inserirVariavel(v.chave)} className={`${ETIQUETA} border border-neutral-200 text-neutral-600 hover:bg-neutral-50`}>
                  + {v.label}
                </button>
              ))}
            </div>
          </div>

          {erro && <p role="alert" className="text-xs text-rose-600">{erro}</p>}
          {aviso && !erro && <p role="status" className="text-xs text-emerald-700">{aviso}</p>}
          <button
            type="button"
            onClick={agendar}
            disabled={salvando}
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-neutral-900 text-sm font-medium text-white disabled:opacity-40"
          >
            {salvando && <Loader2 size={15} className="animate-spin" />}
            Agendar{destinos.length > 1 ? ` para ${destinos.length} pessoas` : ''}
          </button>
        </div>
      </section>

      <section className="min-w-0 rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
        <h2 className="text-base font-semibold text-neutral-900">Próximos envios</h2>
        {carregando ? (
          <div aria-busy="true" aria-label="Carregando os envios" className="mt-3 space-y-2">
            {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-14 animate-pulse rounded-md bg-neutral-50" />)}
          </div>
        ) : (
          <>
            {/* Falhou ao reler: o que já estava na tela continua, com o aviso. */}
            {erroLista && <p role="alert" className="mt-3 text-sm text-rose-600">{erroLista}</p>}
            {proximas.length === 0 && !erroLista && <p className="mt-3 text-sm text-neutral-400">Nada agendado.</p>}
            <ul className="mt-2 divide-y divide-black/[0.05]">
              {proximas.map((item) => (envioInterrompido(item)
                ? <Linha key={item.id} item={item} onMandarDeNovo={() => mandarDeNovo(item)} />
                : <Linha key={item.id} item={item} onCancelar={() => cancelar(item)} />))}
            </ul>
            {proximas.length === PROXIMAS && <p className="mt-2 text-xs text-neutral-400">Aparecem as {PROXIMAS} primeiras a sair.</p>}
            {anteriores.length > 0 && (
              <>
                <h3 className="mt-5 text-xs font-medium text-neutral-400">Anteriores</h3>
                <ul className="mt-1 divide-y divide-black/[0.05]">
                  {anteriores.map((item) => <Linha key={item.id} item={item} onMandarDeNovo={() => mandarDeNovo(item)} />)}
                </ul>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}

const ACAO_NO_CELULAR = 'mt-2 inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 active:bg-neutral-50 sm:hidden';

function Linha({ item, onCancelar, onMandarDeNovo }: { item: Agendada; onCancelar?: () => void; onMandarDeNovo?: () => void }) {
  const interrompida = envioInterrompido(item);
  const status = interrompida ? STATUS.falha : STATUS[item.status];
  const motivo = interrompida ? 'O envio foi interrompido. Confira na conversa se a mensagem chegou.' : erroDeEnvio(item.erro);
  const falhou = interrompida || item.status === 'falha';
  const acao = onCancelar && item.status === 'pendente'
    ? { rotulo: 'Cancelar', inteiro: 'Cancelar envio', fazer: onCancelar, classe: 'hover:text-rose-600' }
    : onMandarDeNovo && falhou
      ? { rotulo: 'Mandar de novo', inteiro: 'Mandar de novo', fazer: onMandarDeNovo, classe: 'hover:text-neutral-900' }
      : null;
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {/* No celular o nome quebra em vez de cortar. */}
          <p className="break-words text-sm font-medium text-neutral-900 sm:truncate">{item.nome || formatarTelefone(item.telefone)}</p>
          <p className="text-xs text-neutral-400">{quandoSai(item.enviar_em)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${status.classe}`}>{status.rotulo}</span>
          {acao && (
            <button type="button" onClick={acao.fazer} className={`hidden text-xs text-neutral-400 sm:inline ${acao.classe}`}>{acao.rotulo}</button>
          )}
        </div>
      </div>
      <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-neutral-600">{item.texto}</p>
      {/* A que ainda vai ser refeita não é uma falha: o aviso fica na cor da espera. */}
      {motivo && (falhou || item.status === 'pendente') && <p className={`mt-1 text-xs ${falhou ? 'text-rose-600' : 'text-amber-700'}`}>{motivo}</p>}
      {/* Celular: ao lado do selo a ação teria 16px de altura; aqui embaixo ela tem 40px. */}
      {acao && <button type="button" onClick={acao.fazer} className={ACAO_NO_CELULAR}>{acao.inteiro}</button>}
    </li>
  );
}
