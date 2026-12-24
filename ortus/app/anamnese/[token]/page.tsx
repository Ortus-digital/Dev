'use client';

import { useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { ClipboardList, Loader2, CheckCircle, AlertCircle } from 'lucide-react';
import { respostaInicial, type ModeloAnamnese, type RespostaAnamnese, type RespostaSimNaoTexto } from '@/lib/anamnese';

type FormData = {
  paciente_nome: string;
  modelo: Pick<ModeloAnamnese, 'id' | 'nome' | 'perguntas'>;
  expires_at: string;
};

const CAMPO = 'w-full rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-3 text-sm text-neutral-900 outline-none transition-colors placeholder:text-neutral-400 focus:border-neutral-900 focus:bg-white focus:ring-4 focus:ring-[#0d4f9a]/10 disabled:opacity-50';

function MarcaOrtus() {
  return (
    <div className="mx-auto mb-6 flex w-full max-w-3xl items-center justify-between px-4 sm:px-6">
      <img src="/landing/ortus-wordmark.svg" alt="Ortus" className="h-6 w-auto sm:h-7" />
      <span className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-medium text-neutral-500">Anamnese</span>
    </div>
  );
}

function EstadoSimples({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-[#f3f4f1] pb-10 pt-6 font-poppins text-neutral-900">
      <MarcaOrtus />
      <div className="flex flex-1 items-center justify-center px-4 sm:px-6">
        <div className="w-full max-w-md">{children}</div>
      </div>
    </div>
  );
}

export default function AnamnesePublicaPage() {
  const { token } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState('');
  const [formData, setFormData] = useState<FormData | null>(null);
  const [respostas, setRespostas] = useState<Record<string, RespostaAnamnese>>({});
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(false);
  /** Já foi avisado de que há pergunta sem resposta: o próximo toque envia assim mesmo. */
  const [avisado, setAvisado] = useState(false);
  /** Envio que saiu sem a resposta chegar: ele pode ter entrado. */
  const semResposta = useRef('');

  useEffect(() => {
    if (!token) return;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/public/anamnese/${token}`).catch(() => null);
        if (!res) throw new Error('Sem conexão. Confira a internet e abra o link de novo.');
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.modelo) throw new Error(body.error || 'O formulário não abriu. Tente de novo em instantes.');
        setFormData(body);
        const iniciais: Record<string, RespostaAnamnese> = {};
        body.modelo.perguntas.forEach((p: { id: string; tipo: string }) => {
          iniciais[p.id] = respostaInicial(p.tipo as any);
        });
        setRespostas(iniciais);
      } catch (e: any) {
        setErro(e.message || 'Não foi possível carregar o formulário.');
      }
      setLoading(false);
    })();
  }, [token]);

  const respondidas = (formData?.modelo.perguntas || []).filter((p) => {
    const v = respostas[p.id];
    if (typeof v === 'string') return v.trim() !== '';
    if (v && typeof v === 'object') return Boolean((v as RespostaSimNaoTexto).sim_nao);
    return false;
  }).length;

  async function enviar() {
    if (!token || !formData) return;
    const faltam = formData.modelo.perguntas.length - respondidas;
    if (respondidas === 0) { setErro('Responda às perguntas antes de enviar.'); return; }
    if (faltam > 0 && !avisado) {
      setAvisado(true);
      setErro(`${faltam === 1 ? 'Falta 1 pergunta' : `Faltam ${faltam} perguntas`} sem resposta. Volte e responda, ou toque em Enviar assim mesmo.`);
      return;
    }
    setErro('');
    setEnviando(true);
    try {
      const envio = JSON.stringify({ respostas });
      const res = await fetch(`/api/public/anamnese/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: envio,
      }).catch(() => null);
      const body = await res?.json().catch(() => null);
      if (!res || !body) {
        semResposta.current = envio;
        throw new Error('Sem conexão. Suas respostas continuam aqui: confira a internet e toque em Enviar de novo.');
      }
      // O envio de antes tinha chegado, só a resposta dele se perdeu.
      const jaTinhaChegado = body.ja_preenchido && semResposta.current;
      if (jaTinhaChegado && semResposta.current !== envio) throw new Error('O envio anterior já tinha chegado à clínica. Para mudar uma resposta, fale com ela.');
      if (!res.ok && !jaTinhaChegado) throw new Error(body.error || 'As respostas não foram enviadas. Tente de novo em instantes.');
      setEnviado(true);
    } catch (e: any) {
      setErro(e.message);
    }
    setEnviando(false);
  }

  if (loading) {
    return (
      <EstadoSimples>
        <div className="rounded-3xl border border-neutral-200 bg-white p-10 text-center shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
          <Loader2 className="mx-auto mb-3 animate-spin text-[#0d4f9a]" size={30} />
          <p className="text-sm font-semibold text-neutral-800">Carregando formulário...</p>
        </div>
      </EstadoSimples>
    );
  }

  if (erro && !formData) {
    return (
      <EstadoSimples>
        <div className="rounded-3xl border border-neutral-200 bg-white p-8 text-center shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
          <AlertCircle className="mx-auto mb-3 text-rose-500" size={40} />
          <h1 className="mb-2 text-lg font-bold text-neutral-900">Formulário indisponível</h1>
          <p className="text-sm text-neutral-500">{erro}</p>
        </div>
      </EstadoSimples>
    );
  }

  if (enviado) {
    return (
      <EstadoSimples>
        <div className="rounded-3xl border border-neutral-200 bg-white p-8 text-center shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
          <span className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50">
            <CheckCircle className="text-emerald-600" size={36} />
          </span>
          <h1 className="mb-2 text-xl font-bold text-neutral-900">Anamnese enviada!</h1>
          <p className="text-sm leading-relaxed text-neutral-500">Obrigado por preencher. A clínica receberá suas respostas.</p>
        </div>
      </EstadoSimples>
    );
  }

  if (!formData) return null;

  const perguntas = formData.modelo.perguntas;

  return (
    <div className="min-h-screen bg-[#f3f4f1] pb-12 pt-5 font-poppins text-neutral-900 sm:pt-8">
      <header className="mx-auto mb-6 flex w-full max-w-3xl items-center justify-between gap-3 px-4 sm:mb-8 sm:px-6">
        <img src="/landing/ortus-wordmark.svg" alt="Ortus" className="h-6 w-auto sm:h-7" />
        <span className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-medium text-neutral-500">Anamnese</span>
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 sm:px-6">
        <div className="mb-5 sm:mb-7">
          <h1 className="text-2xl font-bold leading-tight tracking-tight text-neutral-900 sm:text-3xl">{formData.modelo.nome}</h1>
          <p className="mt-1.5 text-sm text-neutral-500">
            Paciente: <span className="font-semibold text-neutral-800">{formData.paciente_nome}</span>
          </p>
        </div>

        <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-xs text-neutral-600 sm:px-5">
          <span className="flex min-w-0 items-center gap-2">
            <ClipboardList size={16} className="shrink-0 text-[#0d4f9a]" />
            <span className="leading-snug">Preencha as perguntas abaixo. As respostas vão direto para a clínica.</span>
          </span>
          <span className="shrink-0 font-semibold tabular-nums text-neutral-500">{respondidas}/{perguntas.length}</span>
        </div>

        <div className="space-y-3">
          {perguntas.map((p, i) => {
            const idPergunta = `pergunta-${p.id}`;
            return (
              <section key={p.id} aria-labelledby={idPergunta} className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] sm:p-5">
                <div className="flex items-start gap-3">
                  <span aria-hidden className="mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-full bg-[#0d4f9a]/10 text-[11px] font-semibold text-[#0d4f9a]">
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p id={idPergunta} className="text-sm font-semibold leading-relaxed text-neutral-900">{p.label}</p>

                    <div className="mt-3">
                      {p.tipo === 'texto' && (
                        <textarea
                          aria-labelledby={idPergunta}
                          value={(respostas[p.id] as string) || ''}
                          onChange={(e) => setRespostas({ ...respostas, [p.id]: e.target.value })}
                          className={`${CAMPO} resize-none`}
                          rows={3}
                          placeholder="Sua resposta..."
                        />
                      )}

                      {p.tipo === 'sim_nao' && (
                        <div role="group" aria-labelledby={idPergunta} className="grid max-w-xs grid-cols-2 gap-2">
                          {['Sim', 'Não'].map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              aria-pressed={respostas[p.id] === opt}
                              onClick={() => setRespostas({ ...respostas, [p.id]: opt })}
                              className={`h-11 rounded-xl border text-sm font-semibold transition-colors ${
                                respostas[p.id] === opt
                                  ? 'border-neutral-900 bg-neutral-900 text-white'
                                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
                              }`}
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      )}

                      {p.tipo === 'sim_nao_texto' && (() => {
                        const atual = (respostas[p.id] as RespostaSimNaoTexto) || { sim_nao: '', texto: '' };
                        return (
                          <div className="space-y-2">
                            <div role="group" aria-labelledby={idPergunta} className="grid max-w-xs grid-cols-2 gap-2">
                              {['Sim', 'Não'].map((opt) => (
                                <button
                                  key={opt}
                                  type="button"
                                  aria-pressed={atual.sim_nao === opt}
                                  onClick={() => setRespostas({ ...respostas, [p.id]: { ...atual, sim_nao: opt, texto: opt === 'Não' ? '' : atual.texto } })}
                                  className={`h-11 rounded-xl border text-sm font-semibold transition-colors ${
                                    atual.sim_nao === opt
                                      ? 'border-neutral-900 bg-neutral-900 text-white'
                                      : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
                                  }`}
                                >
                                  {opt}
                                </button>
                              ))}
                            </div>
                            {atual.sim_nao === 'Sim' && (
                              <textarea
                                aria-label="Especifique a resposta"
                                value={atual.texto || ''}
                                onChange={(e) => setRespostas({ ...respostas, [p.id]: { ...atual, texto: e.target.value } })}
                                className={`${CAMPO} resize-none`}
                                rows={2}
                                placeholder="Especifique..."
                              />
                            )}
                          </div>
                        );
                      })()}

                      {p.tipo === 'multipla' && (
                        <div role="group" aria-labelledby={idPergunta} className="flex flex-wrap gap-2">
                          {(p.opcoes || []).map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              aria-pressed={respostas[p.id] === opt}
                              onClick={() => setRespostas({ ...respostas, [p.id]: opt })}
                              className={`min-h-11 rounded-xl border px-4 text-sm font-semibold transition-colors ${
                                respostas[p.id] === opt
                                  ? 'border-neutral-900 bg-neutral-900 text-white'
                                  : 'border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'
                              }`}
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            );
          })}
        </div>

        <div className="mt-5 rounded-2xl border border-neutral-200 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] sm:p-5">
          {erro && (
            <p role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">
              {erro}
            </p>
          )}
          <button
            type="button"
            onClick={enviar}
            disabled={enviando}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-neutral-900 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 disabled:opacity-50"
          >
            {enviando ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle size={16} />}
            {enviando ? 'Enviando...' : avisado && respondidas < perguntas.length ? 'Enviar assim mesmo' : 'Enviar anamnese'}
          </button>
          <p className="mt-3 text-center text-[11px] text-neutral-400">
            Link válido até {new Date(formData.expires_at).toLocaleString('pt-BR')}
          </p>
        </div>

        <p className="mt-6 text-center text-[11px] text-neutral-400">Ortus · Sistema de Gestão Odontológica</p>
      </main>
    </div>
  );
}
