import { dados as tabelas } from '@/lib/local/consulta';

import { buildDocumentoContexto } from '@/lib/documentVariables';

import { montarMensagemEvento } from '@/lib/comunicacao';

import { marcaDeLembreteVale } from '@/lib/lembretesModelo';

import { emBlocos, lerTudo } from '@/lib/paginar';

import type { FiltroLocal } from '@/lib/local/cliente';



export type LembreteAgendamento = {

  id: number | string;

  data_hora: string;

  procedimento: string;

  paciente_nome: string;

  paciente_telefone?: string | null;

  paciente_email?: string | null;

  clinica_id: number | string;

  clinica_nome?: string;

  clinica_telefone?: string | null;

};



type AgendamentoLocalLembrete = {

  id: number;

  data_hora: string;

  procedimento: string;

  clinica_id: number;

  paciente_id: string | null;

  status: string;

};



type PacienteLocalLembrete = {

  id: string;

  nome: string;

  telefone: string | null;

  email: string | null;

};



/** No servidor (cron/rotas) o caminho é sempre a nuvem. */

async function modoDadosSeguro(): Promise<'local' | 'nuvem'> {

  if (typeof window === 'undefined') return 'nuvem';

  const { modoDados } = await import('@/lib/local/cliente');

  return modoDados();

}



/** Consultas da lista que já receberam lembrete por qualquer canal. Falha de leitura sobe para a tela avisar. */

async function idsJaLembrados(agendamentos: LembreteAgendamento[]): Promise<Set<string>> {

  const vistos = new Set<string>();

  const quando = new Map(agendamentos.map((a) => [String(a.id), a.data_hora]));

  for (const bloco of emBlocos(agendamentos, 200)) {

    const { data, error } = await tabelas.from('lembretes_agenda')

      .select('agendamento_id, enviado_em')

      .in('agendamento_id', bloco.map((a) => Number(a.id)));

    if (error) throw error;

    for (const marca of data || []) {

      const id = String(marca.agendamento_id);

      if (marcaDeLembreteVale(marca.enviado_em, quando.get(id) || '')) vistos.add(id);

    }

  }

  return vistos;

}



/**

 * Marca que o lembrete desta consulta saiu, no site e no aplicativo (a tabela é a mesma e sincroniza).

 * Devolve false quando a marca não foi gravada: o lembrete pode aparecer de novo na lista.

 */

export async function marcarLembreteEnviado(

  clinicaId: string | number,

  agendamentoId: string | number,

  canal: 'whatsapp' | 'email' | 'sms' | 'manual' = 'manual',

): Promise<boolean> {

  const { error } = await tabelas.from('lembretes_agenda').upsert({

    clinica_id: Number(clinicaId),

    agendamento_id: Number(agendamentoId),

    canal,

    enviado_em: new Date().toISOString(),

  }, { onConflict: 'agendamento_id,canal' });

  return !error;

}



export async function buscarAgendamentosLembrete24h(clinicaIds: (number | string)[]): Promise<LembreteAgendamento[]> {

  if (!clinicaIds.length) return [];



  const amanha = new Date();

  amanha.setDate(amanha.getDate() + 1);

  const inicio = new Date(amanha);

  inicio.setHours(0, 0, 0, 0);

  const fim = new Date(amanha);

  fim.setHours(23, 59, 59, 999);



  const modo = await modoDadosSeguro();

  if (modo === 'local') {

    const { listar } = await import('@/lib/local/cliente');

    const filtros: FiltroLocal[] = [

      { col: 'clinica_id', op: 'in', valor: clinicaIds },

      { col: 'data_hora', op: 'gte', valor: inicio.toISOString() },

      { col: 'data_hora', op: 'lte', valor: fim.toISOString() },

      { col: 'status', op: 'in', valor: ['agendado'] },

    ];

    const agendamentos = await listar<AgendamentoLocalLembrete>('agendamentos', {

      filtros,

      ordem: [{ col: 'data_hora', asc: true }],

    });

    const idsPacientes = Array.from(new Set(

      agendamentos

        .map((a) => a.paciente_id)

        .filter((id): id is string => typeof id === 'string' && id.length > 0),

    ));

    const pacientes = idsPacientes.length > 0

      ? await listar<PacienteLocalLembrete>('pacientes', {

          filtros: [{ col: 'id', op: 'in', valor: idsPacientes }],

        })

      : [];

    const mapaPacientes = new Map(pacientes.map((p) => [String(p.id), p]));

    const clinicas = await listar<{ id: number; nome: string; telefone: string | null }>('clinicas', {

      filtros: [{ col: 'id', op: 'in', valor: clinicaIds }],

    });

    const mapaClinicas = new Map(clinicas.map((c) => [String(c.id), c]));

    return agendamentos.map((a) => {

      const paciente = mapaPacientes.get(String(a.paciente_id));

      return {

        id: a.id,

        data_hora: a.data_hora,

        procedimento: a.procedimento,

        clinica_id: a.clinica_id,

        clinica_nome: mapaClinicas.get(String(a.clinica_id))?.nome,

        clinica_telefone: mapaClinicas.get(String(a.clinica_id))?.telefone ?? null,

        paciente_nome: paciente?.nome ?? '',

        paciente_telefone: paciente?.telefone ?? null,

        paciente_email: paciente?.email ?? null,

      };

    });

  }

  const linhas = await lerTudo<any>((de, ate) => tabelas.from('agendamentos')

    .select('id, data_hora, procedimento, clinica_id, pacientes(nome, telefone, email), clinicas(nome, telefone)')

    .in('clinica_id', clinicaIds as number[])

    .gte('data_hora', inicio.toISOString())

    .lte('data_hora', fim.toISOString())

    .in('status', ['agendado'])

    .order('data_hora')

    .order('id')

    .range(de, ate));



  return linhas.map((r) => ({

    id: r.id,

    data_hora: r.data_hora,

    procedimento: r.procedimento,

    clinica_id: r.clinica_id,

    clinica_nome: Array.isArray(r.clinicas) ? r.clinicas[0]?.nome : r.clinicas?.nome,

    clinica_telefone: Array.isArray(r.clinicas) ? r.clinicas[0]?.telefone : r.clinicas?.telefone,

    paciente_nome: Array.isArray(r.pacientes) ? r.pacientes[0]?.nome : r.pacientes?.nome,

    paciente_telefone: Array.isArray(r.pacientes) ? r.pacientes[0]?.telefone : r.pacientes?.telefone,

    paciente_email: Array.isArray(r.pacientes) ? r.pacientes[0]?.email : r.pacientes?.email,

  }));

}



export function ctxLembreteAgendamento(ag: LembreteAgendamento) {

  const dt = new Date(ag.data_hora);

  return buildDocumentoContexto({

    paciente_nome: ag.paciente_nome?.split(' ')[0],

    paciente_email: ag.paciente_email || undefined,

    paciente_telefone: ag.paciente_telefone || undefined,

    clinica_nome: ag.clinica_nome,

    clinica_telefone: ag.clinica_telefone || '',

    data_consulta: dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),

    hora_consulta: dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),

  });

}





export async function montarLembreteCanal(

  clinicaId: string | number,

  ag: LembreteAgendamento,

  canal: 'whatsapp' | 'email' | 'sms',

) {

  const ctx = ctxLembreteAgendamento(ag);

  return montarMensagemEvento(clinicaId, 'lembrete', canal, ctx);

}





export async function filtrarPendentesLembrete(clinicaId: string | number, agendamentos: LembreteAgendamento[]) {

  const daClinica = agendamentos.filter((x) => String(x.clinica_id) === String(clinicaId));

  if (!daClinica.length) return [];

  const vistos = await idsJaLembrados(daClinica);

  return daClinica.filter((a) => !vistos.has(String(a.id)));

}
