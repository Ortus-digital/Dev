'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarCheck, Cake, Clock, HeartHandshake, Loader2, RotateCcw } from 'lucide-react';
import Switch from '@/components/ui/Switch';
import CampoHora from '@/components/ui/CampoHora';
import { carregarConfigComErro, mensagemErroConfig, salvarConfig } from '@/lib/configClinica';
import { useRascunho } from '@/lib/rascunhos';
import {
  AUTOMACOES_PADRAO,
  CHAVE_AUTOMACOES_WHATSAPP,
  VARIAVEIS_WHATSAPP,
  aplicarVariaveisWhatsapp,
  juntarAutomacoes,
  normalizarAutomacoes,
  type AutomacoesWhatsapp,
  type TipoAutomacao,
} from '@/lib/whatsappAutomacoes';

type Props = {
  clinicaId: string;
  clinicaNome: string;
  /** Só o administrador da clínica grava: os outros veem o que está ligado. */
  podeMudar: boolean;
};

/** Mudanças ainda não salvas, e a partir de que configuração foram feitas. Ficam se a pessoa for a outra aba e voltar. */
type Rascunho = { salvo: string; config: AutomacoesWhatsapp } | null;
const semRascunho = (): Rascunho => null;
const nadaMudou = (r: Rascunho) => !r || JSON.stringify(r.config) === r.salvo;

const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';
// Etiqueta de variável: 40px de toque no celular, compacta no computador.
const ETIQUETA = 'inline-flex h-10 items-center rounded-full px-3 text-xs sm:h-auto sm:px-2.5 sm:py-1 sm:text-[11px]';

const EXEMPLO = {
  paciente_nome: 'Maria',
  clinica_telefone: '(11) 3333-0000',
  data_consulta: '05/11',
  hora_consulta: '14:30',
  procedimento: 'Limpeza',
};

const CARTOES: { tipo: TipoAutomacao; titulo: string; descricao: string; icone: typeof Clock; consulta: boolean }[] = [
  { tipo: 'confirmacao', titulo: 'Confirmação de agendamento', descricao: 'Sai logo depois que a consulta é marcada na agenda.', icone: CalendarCheck, consulta: true },
  { tipo: 'lembrete', titulo: 'Lembrete da consulta', descricao: 'Lembra o paciente antes do horário marcado.', icone: Clock, consulta: true },
  { tipo: 'pos_consulta', titulo: 'Pós-consulta', descricao: 'Agradece depois que a consulta é concluída na agenda.', icone: HeartHandshake, consulta: true },
  { tipo: 'aniversario', titulo: 'Aniversário', descricao: 'Parabeniza pacientes no dia do aniversário.', icone: Cake, consulta: false },
  { tipo: 'retorno', titulo: 'Convite de retorno', descricao: 'Chama de volta quem não vem há alguns meses e não tem consulta marcada.', icone: RotateCcw, consulta: false },
];

function CampoNumero({ valor, onChange, min, max, sufixo }: { valor: number; onChange: (v: number) => void; min: number; max: number; sufixo: string }) {
  /** O que está sendo digitado: apagar para escrever outro número não pode virar 1 no meio do caminho. */
  const [texto, setTexto] = useState<string | null>(null);
  const antes = useRef(valor);
  const dentro = (n: number) => Math.min(max, Math.max(min, Math.trunc(n)));
  return (
    <label className="flex h-10 items-center gap-2 rounded-md border border-neutral-200 bg-white px-3 text-sm">
      <input
        type="number"
        min={min}
        max={max}
        value={texto ?? valor}
        onFocus={() => { antes.current = valor; }}
        onChange={(e) => {
          const n = Number(e.target.value);
          setTexto(e.target.value);
          if (n >= min && n <= max) onChange(dentro(n));
        }}
        onBlur={() => {
          // Fora do limite vai para o mais perto; vazio volta ao que era.
          if (texto !== null) onChange(texto.trim() ? dentro(Number(texto)) : antes.current);
          setTexto(null);
        }}
        className="w-12 bg-transparent text-neutral-900 outline-none disabled:text-neutral-500"
      />
      <span className="text-neutral-500">{sufixo}</span>
    </label>
  );
}

export default function Automacoes({ clinicaId, clinicaNome, podeMudar }: Props) {
  /** O que está gravado, em JSON. null = ainda não leu. */
  const [salvo, setSalvo] = useState<string | null>(null);
  const [erroLeitura, setErroLeitura] = useState('');
  const [rascunho, setRascunho, limparRascunho] = useRascunho<Rascunho>(`whatsapp:automaticas:${clinicaId}`, semRascunho, nadaMudou);
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState('');
  const campos = useRef<Partial<Record<TipoAutomacao, HTMLTextAreaElement | null>>>({});

  const ler = useCallback(
    async () => JSON.stringify(normalizarAutomacoes(await carregarConfigComErro<unknown>(clinicaId, CHAVE_AUTOMACOES_WHATSAPP, null))),
    [clinicaId],
  );
  const carregar = useCallback(async () => {
    setErroLeitura('');
    try {
      setSalvo(await ler());
    } catch (err) {
      // Sem ler não mostra o padrão: salvar por cima desligaria o que a clínica deixou ligado.
      setErroLeitura(mensagemErroConfig(err));
    }
  }, [ler]);

  useEffect(() => { void carregar(); }, [carregar]);

  const config = useMemo<AutomacoesWhatsapp | null>(() => {
    if (salvo === null) return null;
    const gravada = JSON.parse(salvo) as AutomacoesWhatsapp;
    // Outra pessoa salvou enquanto este rascunho esperava: valem as partes que cada uma mudou.
    return rascunho ? juntarAutomacoes(JSON.parse(rascunho.salvo) as AutomacoesWhatsapp, rascunho.config, gravada) : gravada;
  }, [salvo, rascunho]);

  if (erroLeitura) {
    return (
      <div className="mx-auto w-full max-w-3xl rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
        <p role="alert" className="text-sm text-rose-600">{erroLeitura}</p>
        <button type="button" onClick={() => void carregar()} className="mt-3 inline-flex h-10 items-center rounded-md border border-neutral-200 px-4 text-sm font-medium text-neutral-800 hover:bg-neutral-50">
          Tentar de novo
        </button>
      </div>
    );
  }

  if (!config || salvo === null) {
    return (
      <div aria-busy="true" aria-label="Carregando as automações" className="mx-auto w-full max-w-3xl space-y-3 pb-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-[4.5rem] animate-pulse rounded-[1.25rem] border border-black/[0.06] bg-white" />
        ))}
      </div>
    );
  }

  const alterado = JSON.stringify(config) !== salvo;

  function mudar(nova: AutomacoesWhatsapp) {
    setRascunho({ salvo: salvo!, config: nova });
    setAviso('');
  }

  function atualizar<T extends TipoAutomacao>(tipo: T, parcial: Partial<AutomacoesWhatsapp[T]>) {
    mudar({ ...config!, [tipo]: { ...config![tipo], ...parcial } });
  }

  function alternar(tipo: TipoAutomacao, ativo: boolean) {
    if (tipo === 'confirmacao' || tipo === 'pos_consulta') {
      // Só vale para o que acontecer daqui pra frente; ligar não dispara para o histórico.
      atualizar(tipo, { ativo, desde: ativo ? new Date().toISOString() : null });
      return;
    }
    atualizar(tipo, { ativo });
  }

  function inserirVariavel(tipo: TipoAutomacao, chave: string) {
    const campo = campos.current[tipo];
    const atual = config![tipo].texto;
    const token = `{{${chave}}}`;
    const inicio = campo?.selectionStart ?? atual.length;
    const fim = campo?.selectionEnd ?? atual.length;
    atualizar(tipo, { texto: `${atual.slice(0, inicio)}${token}${atual.slice(fim)}` });
    window.setTimeout(() => {
      campo?.focus();
      campo?.setSelectionRange(inicio + token.length, inicio + token.length);
    }, 0);
  }

  async function salvar() {
    if (!config || salvando) return;
    const semTexto = CARTOES.find(({ tipo }) => config[tipo].ativo && !config[tipo].texto.trim());
    if (semTexto) {
      setAviso(`Escreva o texto de ${semTexto.titulo} ou desligue essa mensagem.`);
      return;
    }
    setSalvando(true);
    try {
      // Lê de novo antes de gravar: a configuração é uma só, e a outra pessoa pode ter mudado outra mensagem.
      const gravada = await ler();
      const nova = juntarAutomacoes(JSON.parse(salvo!) as AutomacoesWhatsapp, config, JSON.parse(gravada) as AutomacoesWhatsapp);
      await salvarConfig(clinicaId, CHAVE_AUTOMACOES_WHATSAPP, nova);
      setSalvo(JSON.stringify(nova));
      limparRascunho();
      setAviso('Automações salvas.');
    } catch (err) {
      setAviso(mensagemErroConfig(err));
    } finally {
      setSalvando(false);
    }
  }

  const { inicio, fim } = config.janela;

  return (
    // Quem não administra vê o que está ligado; os campos ficam parados.
    <fieldset disabled={!podeMudar} className="mx-auto w-full min-w-0 max-w-3xl space-y-3 pb-4 lg:pb-6">
      {!podeMudar && <p className="rounded-xl bg-neutral-100 px-3 py-2 text-xs text-neutral-600">Só o administrador da clínica muda as mensagens automáticas.</p>}
      <section className="rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
        <h2 className="text-base font-semibold text-neutral-900">Horário de envio</h2>
        <p className="mt-0.5 text-xs text-neutral-500">As automações só saem dentro deste horário. O que cair fora espera o próximo horário permitido.</p>
        <p className="mt-1 text-xs text-neutral-500">Se a consulta mudar de horário depois da confirmação ou do lembrete, o paciente recebe outra mensagem com o horário novo.</p>
        <div className="mt-3 grid max-w-xs grid-cols-2 gap-2">
          <div>
            <p className={ROTULO}>De</p>
            <CampoHora value={inicio} onChange={(v) => mudar({ ...config, janela: { ...config.janela, inicio: v } })} passo={15} disabled={!podeMudar} />
          </div>
          <div>
            <p className={ROTULO}>Até</p>
            <CampoHora value={fim} onChange={(v) => mudar({ ...config, janela: { ...config.janela, fim: v } })} passo={15} disabled={!podeMudar} />
          </div>
        </div>
        {fim <= inicio && fim !== '00:00' && (
          <p className="mt-2 text-xs text-amber-700">Este horário passa da meia-noite: as mensagens também saem de madrugada.</p>
        )}
      </section>

      {CARTOES.map(({ tipo, titulo, descricao, icone: Icone, consulta }) => {
        const regra = config[tipo];
        return (
          <section key={tipo} className="rounded-[1.25rem] border border-black/[0.06] bg-white p-4">
            <div className="flex items-start gap-3">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${regra.ativo ? 'bg-neutral-900 text-white' : 'bg-neutral-100 text-neutral-500'}`}>
                <Icone size={17} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-neutral-900">{titulo}</h2>
                <p className="mt-0.5 text-xs text-neutral-500">{descricao}</p>
              </div>
              {/* O desenho da chave tem 20px de altura; no toque ela ganha área de 44px. */}
              <Switch checked={regra.ativo} onChange={(v) => alternar(tipo, v)} disabled={!podeMudar} className="alvo-toque">
                <span className="sr-only">{regra.ativo ? `Desligar ${titulo}` : `Ligar ${titulo}`}</span>
              </Switch>
            </div>

            {regra.ativo && (
              <div className="mt-4 space-y-3">
                {tipo === 'lembrete' && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-600">
                    Enviar
                    <CampoNumero valor={config.lembrete.horasAntes} onChange={(horasAntes) => atualizar('lembrete', { horasAntes })} min={1} max={72} sufixo="horas antes" />
                  </div>
                )}
                {tipo === 'pos_consulta' && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-600">
                    Enviar
                    <CampoNumero valor={config.pos_consulta.horasDepois} onChange={(horasDepois) => atualizar('pos_consulta', { horasDepois })} min={1} max={72} sufixo="horas depois" />
                  </div>
                )}
                {tipo === 'aniversario' && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-600">
                    Enviar às
                    <div className="w-28"><CampoHora value={config.aniversario.hora} onChange={(hora) => atualizar('aniversario', { hora })} passo={15} disabled={!podeMudar} /></div>
                  </div>
                )}
                {tipo === 'retorno' && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-600">
                    Sem visita há
                    <CampoNumero valor={config.retorno.meses} onChange={(meses) => atualizar('retorno', { meses })} min={1} max={36} sufixo="meses" />
                    no máximo
                    <CampoNumero valor={config.retorno.limiteDia} onChange={(limiteDia) => atualizar('retorno', { limiteDia })} min={1} max={100} sufixo="por dia" />
                  </div>
                )}

                <div>
                  <textarea
                    ref={(el) => { campos.current[tipo] = el; }}
                    value={regra.texto}
                    onChange={(e) => atualizar(tipo, { texto: e.target.value })}
                    rows={3}
                    aria-label={`Texto de ${titulo}`}
                    className="w-full resize-y rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm leading-5 outline-none focus:border-neutral-400 disabled:bg-neutral-50 disabled:text-neutral-500"
                  />
                  {podeMudar && <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {VARIAVEIS_WHATSAPP.filter((v) => consulta || !v.soConsulta).map((v) => (
                      <button
                        key={v.chave}
                        type="button"
                        onClick={() => inserirVariavel(tipo, v.chave)}
                        className={`${ETIQUETA} border border-neutral-200 text-neutral-600 hover:bg-neutral-50`}
                      >
                        + {v.label}
                      </button>
                    ))}
                    {regra.texto !== AUTOMACOES_PADRAO[tipo].texto && (
                      <button
                        type="button"
                        onClick={() => atualizar(tipo, { texto: AUTOMACOES_PADRAO[tipo].texto })}
                        className={`${ETIQUETA} text-neutral-400 hover:text-neutral-700`}
                      >
                        Restaurar texto
                      </button>
                    )}
                  </div>}
                </div>

                <div className="rounded-xl bg-neutral-50 px-3 py-2.5">
                  <p className="text-[11px] font-medium text-neutral-400">Prévia</p>
                  <p className="mt-0.5 whitespace-pre-wrap text-sm text-neutral-700">
                    {aplicarVariaveisWhatsapp(regra.texto, { ...EXEMPLO, clinica_nome: clinicaNome || 'Clínica' })}
                  </p>
                </div>
              </div>
            )}
          </section>
        );
      })}

      {/* A casca do celular já reserva o espaço da barra flutuante: o botão fica no fim da área de rolagem. */}
      {podeMudar && <div className="sticky bottom-2 flex items-center justify-end gap-3">
        {aviso && <span role="status" className="rounded-full bg-white px-3 py-1 text-xs text-neutral-600 shadow-sm">{aviso}</span>}
        <button
          type="button"
          onClick={salvar}
          disabled={!alterado || salvando}
          className="inline-flex h-10 items-center gap-2 rounded-md bg-neutral-900 px-5 text-sm font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.12)] disabled:opacity-40"
        >
          {salvando && <Loader2 size={15} className="animate-spin" />}
          Salvar automações
        </button>
      </div>}
    </fieldset>
  );
}
