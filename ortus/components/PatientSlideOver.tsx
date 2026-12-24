'use client';

import Link from 'next/link';
import { flushSync } from 'react-dom';
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { ExternalLink, X } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { textoDeAlergia, type AnamneseParaAlerta } from '@/lib/alertasClinicos';
import { listarAReceber, resumoAReceber } from '@/lib/aReceber';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { useModulos } from '@/lib/useModulos';

type PatientSlideOverContextValue = {
  openPatient: (patientId: string | number | null | undefined) => void;
  closePatient: () => void;
};

type Appointment = {
  id: string | number;
  data_hora: string;
  procedimento?: string | null;
  status?: string | null;
  valor?: number | string | null;
  valor_final?: number | string | null;
  profissional_id?: string | number | null;
};

type PatientData = {
  id: string | number;
  clinica_id?: string | number | null;
  nome?: string | null;
  telefone?: string | null;
  email?: string | null;
  data_nascimento?: string | null;
  ficha_medica?: unknown;
  paciente_anamneses?: AnamneseParaAlerta[] | null;
  clinicas?: { nome?: string | null } | { nome?: string | null }[] | null;
  planos?: { nome?: string | null; tipo?: string | null } | { nome?: string | null; tipo?: string | null }[] | null;
  agendamentos?: Appointment[] | null;
};

type ProsthesisItem = {
  id: string | number;
  tipo_protese?: string | null;
  coluna_id?: string | number | null;
};

const PatientSlideOverContext = createContext<PatientSlideOverContextValue | null>(null);

function currency(value: number) {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function dateTime(value?: string | null) {
  if (!value) return '—';
  return new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function getClinicName(patient: PatientData | null) {
  const clinic = patient?.clinicas;
  if (Array.isArray(clinic)) return clinic[0]?.nome || '';
  return clinic?.nome || '';
}

function planoNome(planos?: PatientData['planos']) {
  const plano = Array.isArray(planos) ? planos[0] : planos;
  if (!plano) return 'Particular';
  if (plano.tipo === 'particular') return 'Particular';
  return plano.nome || 'Particular';
}

function idade(nasc?: string | null) {
  if (!nasc) return null;
  const d = new Date(nasc + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  const hoje = new Date();
  let n = hoje.getFullYear() - d.getFullYear();
  const m = hoje.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && hoje.getDate() < d.getDate())) n -= 1;
  return n >= 0 ? n : null;
}

const STATUS: Record<string, string> = {
  agendado: 'Agendado',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
  fiado: 'Em aberto',
  faltou: 'Faltou',
};

/** Saldo do paciente: `null` = ainda lendo; `erro` = não deu para conferir (nunca vira R$ 0,00). */
type Saldo = { total: number; quantidade: number } | { erro: string } | null;

/** Quem lê débitos, pela regra do banco. */
const LEEM_DEBITOS = ['ficha_paciente', 'financeiro', 'orcamentos', 'inteligencia', 'agenda'] as const;

export function PatientSlideOverProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  const [patient, setPatient] = useState<PatientData | null>(null);
  /** `null` = não deu para ler: não é o mesmo que nenhuma. */
  const [proteses, setProteses] = useState<ProsthesisItem[] | null>([]);
  const [etapas, setEtapas] = useState<Record<string, string>>({});
  const [saldo, setSaldo] = useState<Saldo>(null);
  const [error, setError] = useState<string | null>(null);
  /** Só a resposta do último paciente aberto vale: a de um anterior, mais lenta, não pode aparecer no lugar. */
  const pedido = useRef(0);
  const { pronto, pode } = useModulos();

  const closePatient = useCallback(() => {
    setOpen(false);
  }, []);

  const openPatient = useCallback(async (patientId: string | number | null | undefined) => {
    if (!patientId) return;
    pedido.current += 1;
    const meu = pedido.current;
    const vale = () => pedido.current === meu;
    flushSync(() => {
      setOpen(true);
      setLoading(true);
      setOpenedAt(Date.now());
      setError(null);
      setPatient(null);
      setSaldo(null);
      setProteses([]);
      setEtapas({});
    });

    listarAReceber({ clinicaIds: [], pacienteId: String(patientId) }).then((contas) => {
      if (vale()) setSaldo({ total: resumoAReceber(contas, hojeNoFuso()).total, quantidade: contas.length });
    }).catch((e) => {
      if (vale()) setSaldo({ erro: fraseDeErro(e, 'Não foi possível conferir agora.') });
    });

    const ficha = tabelas.from('pacientes')
      .select('id, nome, telefone, email, data_nascimento, clinica_id, ficha_medica, clinicas(nome), planos(nome, tipo), paciente_anamneses(*), agendamentos(id, data_hora, procedimento, status, valor, valor_final, profissional_id)')
      .eq('id', patientId)
      .maybeSingle();
    const cartoes = tabelas.from('kanban_cartoes')
      .select('id, tipo_protese, coluna_id')
      .eq('paciente_id', String(patientId))
      .limit(4);
    const [{ data, error: fetchError }, { data: cards, error: erroCartoes }] = await Promise.all([ficha, cartoes]);
    if (!vale()) return;

    if (fetchError || !data) {
      setError(fetchError ? fraseDeErro(fetchError, 'Não foi possível abrir a ficha. Tente de novo.') : 'Paciente não encontrado, ou você não tem acesso a esta ficha.');
      setLoading(false);
      return;
    }

    const itens = erroCartoes ? null : (cards || []) as ProsthesisItem[];
    setPatient(data as PatientData);
    setProteses(itens);
    setLoading(false);

    const colunas = [...new Set((itens || []).map((item) => item.coluna_id).filter(Boolean))];
    if (!colunas.length) return;
    // Sem o nome da etapa a linha fica só com o tipo: adivinhar a etapa diria algo que não se sabe.
    const { data: titulos } = await tabelas.from('kanban_colunas').select('id, titulo').in('id', colunas);
    if (vale()) setEtapas(Object.fromEntries(((titulos || []) as { id: string | number; titulo?: string | null }[]).map((c) => [String(c.id), c.titulo || ''])));
  }, []);

  const value = useMemo(() => ({ openPatient, closePatient }), [openPatient, closePatient]);

  const appointments = useMemo(() => {
    const list = [...(patient?.agendamentos || [])];
    return list.sort((a, b) => new Date(a.data_hora).getTime() - new Date(b.data_hora).getTime());
  }, [patient]);

  const nextAppointment = appointments.find((item) => new Date(item.data_hora).getTime() >= openedAt && !['cancelado', 'concluido', 'fiado', 'faltou'].includes(item.status || ''));
  const alergia = textoDeAlergia(patient?.ficha_medica, patient?.paciente_anamneses);
  // Sem o módulo o banco devolve vazio, e não erro: "nenhuma" só vale para quem pode ler.
  const leAnamneses = pronto && pode('ficha_paciente', patient?.clinica_id) && Array.isArray(patient?.paciente_anamneses);
  const leDebitos = pronto && pode([...LEEM_DEBITOS], patient?.clinica_id);
  const abreFicha = !pronto || pode('ficha_paciente', patient?.clinica_id);
  const anos = idade(patient?.data_nascimento);
  const subtitulo = [getClinicName(patient), anos != null ? `${anos} anos` : '', patient ? planoNome(patient.planos) : ''].filter(Boolean).join(' · ');

  return (
    <PatientSlideOverContext.Provider value={value}>
      {children}
      <Modal
        open={open}
        onClose={closePatient}
        zIndex={80}
        maxWidth="lg"
        hideCloseButton
        className="max-sm:p-0"
        panelClassName="flex max-h-[85vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh] max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-x-0 max-sm:border-b-0"
      >
        {/* Celular: folha de largura inteira presa embaixo; o nome do paciente quebra a linha em vez de ser cortado. */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 className="break-words text-lg font-semibold text-neutral-900 sm:truncate">{loading ? 'Ficha' : (patient?.nome || 'Paciente')}</h2>
            <p className="mt-0.5 break-words text-xs font-medium text-neutral-400 sm:truncate">{loading ? 'Carregando…' : (subtitulo || 'Resumo do atendimento')}</p>
          </div>
          <button type="button" onClick={closePatient} className="-mr-2 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 sm:m-0 sm:h-auto sm:w-auto sm:p-2" aria-label="Fechar">
            <X size={18} />
          </button>
        </div>

        {/* Celular: a altura mínima evita que a folha, presa embaixo, salte quando os dados chegam. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 max-sm:min-h-[50dvh] sm:px-6">
          {loading && (
            <div className="grid grid-cols-2 gap-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-14 animate-pulse rounded-md bg-neutral-100" />
              ))}
            </div>
          )}

          {!loading && error && !patient && (
            <p className="rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-600">{error}</p>
          )}

          {!loading && patient && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 rounded-md border border-neutral-200 p-3 sm:grid-cols-2">
                <div>
                  <p className="mb-1.5 text-xs font-medium text-neutral-500">Telefone</p>
                  <p className="text-sm text-neutral-900">{patient.telefone || 'Sem telefone'}</p>
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-medium text-neutral-500">E-mail</p>
                  <p className="break-all text-sm text-neutral-900 sm:truncate sm:break-normal">{patient.email || 'Sem e-mail'}</p>
                </div>
                <div className="sm:col-span-2">
                  <p className="mb-1.5 text-xs font-medium text-neutral-500">Alergias</p>
                  {alergia
                    ? <p className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-sm font-medium text-amber-800">{alergia}</p>
                    : <p className="text-sm text-neutral-900">{leAnamneses ? 'Nenhuma registrada' : '—'}</p>}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 rounded-md border border-neutral-200 p-3 sm:grid-cols-2">
                <div>
                  <p className="mb-1.5 text-xs font-medium text-neutral-500">Saldo em aberto</p>
                  {saldo === null ? (
                    <div className="h-9 w-24 animate-pulse rounded-md bg-neutral-100" />
                  ) : 'erro' in saldo ? (
                    <p className="text-sm text-neutral-600">{saldo.erro}</p>
                  ) : saldo.quantidade === 0 && !leDebitos ? (
                    <p className="text-sm text-neutral-900">—</p>
                  ) : (
                    <>
                      <p className={`text-sm font-medium ${saldo.total > 0 ? 'text-rose-600' : 'text-neutral-900'}`}>{currency(saldo.total)}</p>
                      <p className="mt-0.5 text-xs text-neutral-400">
                        {saldo.quantidade === 0 ? 'Nenhum débito' : saldo.quantidade === 1 ? '1 débito' : `${saldo.quantidade} débitos`}
                      </p>
                    </>
                  )}
                  {abreFicha && (
                    <Link
                      href={`/pacientes/${patient.id}?tab=debitos`}
                      onClick={closePatient}
                      className="mt-2 inline-flex h-10 items-center gap-1 rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-900 underline-offset-2 hover:underline sm:mt-1.5 sm:h-auto sm:border-0 sm:px-0"
                    >
                      Débitos
                      <ExternalLink size={13} />
                    </Link>
                  )}
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-medium text-neutral-500">Próxima consulta</p>
                  {nextAppointment ? (
                    <>
                      <p className="break-words text-sm font-medium text-neutral-900 sm:truncate">{nextAppointment.procedimento || 'Consulta'}</p>
                      <p className="mt-0.5 text-xs text-neutral-500">
                        {dateTime(nextAppointment.data_hora)} · {STATUS[nextAppointment.status || ''] || 'Agendado'}
                      </p>
                    </>
                  ) : (
                    <p className="text-sm text-neutral-500">Nenhuma consulta futura</p>
                  )}
                </div>
              </div>
              <div className="rounded-md border border-neutral-200 p-3">
                <p className="mb-1.5 text-xs font-medium text-neutral-500">Próteses</p>
                {proteses === null ? (
                  <p className="text-sm text-neutral-600">Não foi possível conferir agora.</p>
                ) : proteses.length > 0 ? (
                  <ul className="divide-y divide-black/5 rounded-md border border-neutral-200">
                    {proteses.map((item) => (
                      <li key={String(item.id)} className="flex items-center justify-between gap-3 px-3 py-2">
                        <p className="min-w-0 break-words text-sm text-neutral-900 sm:truncate">{item.tipo_protese || 'Prótese'}</p>
                        <p className="shrink-0 text-xs text-neutral-500">{etapas[String(item.coluna_id)]}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-neutral-500">Nenhuma prótese em andamento</p>
                )}
              </div>
            </div>
          )}
        </div>

        {patient && abreFicha && (
          <div className="flex shrink-0 justify-end border-t border-black/5 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 sm:px-6 sm:pb-4">
            <Link
              href={`/pacientes/${patient.id}`}
              onClick={closePatient}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 sm:h-10 sm:w-auto"
            >
              Abrir prontuário
              <ExternalLink size={14} />
            </Link>
          </div>
        )}
      </Modal>
    </PatientSlideOverContext.Provider>
  );
}

export function usePatientSlideOver() {
  const context = useContext(PatientSlideOverContext);
  if (!context) throw new Error('usePatientSlideOver deve ser usado dentro de PatientSlideOverProvider');
  return context;
}
