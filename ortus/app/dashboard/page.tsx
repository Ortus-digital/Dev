'use client';

import { useEffect, useMemo, useState } from 'react';
import ResumoPaciente from './ResumoPaciente';
import { dados as tabelas } from '@/lib/local/consulta';
import { useClinica } from '@/app/context/ClinicaContext';
import Modal from '@/components/ui/Modal';
import ContasDoPaciente from '@/components/financeiro/ContasDoPaciente';
import ModalConcluirAtendimento from '@/components/financeiro/ModalConcluirAtendimento';
import ModalReceber from '@/components/financeiro/ModalReceber';
import { useLeitura } from '@/components/financeiro/useLeitura';
import { conversaNoOrtus, enderecoDaConversa } from '@/components/orcamentos/conversa';
import { usePatientSlideOver } from '@/components/PatientSlideOver';
import ModalNovoAgendamento from '@/components/agenda/ModalNovoAgendamento';
import { lerPessoaDaAgenda } from '@/components/agenda/pessoaDaAgenda';
import { X } from 'lucide-react';
import { BotaoChamar } from '@/components/chamadas/BotaoChamar';
import { useFotoPaciente } from '@/hooks/useFotoPaciente';
import s from './Painel.module.css';
import AgendaPainel, { CartaoConsulta, isoLocal } from './AgendaPainel';
import Aviso from '@/components/ui/Aviso';
import BentoClinicSwitcher from '@/components/dashboard/BentoClinicSwitcher';
import PlayerClinica from '@/components/dashboard/PlayerClinica';
import { avisoDeOutraUnidade, listarAReceber, type ContaAReceber } from '@/lib/aReceber';
import { podeAbrir } from '@/lib/acessoModulos';
import { apareceNaAgenda, escopoDaAgenda } from '@/lib/agendaAcesso';
import { montarMensagemEvento } from '@/lib/comunicacao';
import { centavos, consultaEmAberto, ehDebitoAntigo, nomeEmbutido, numero } from '@/lib/dinheiro';
import { buildDocumentoContexto } from '@/lib/documentVariables';
import { NO_APLICATIVO } from '@/lib/local/renovacao';
import { lerTudo } from '@/lib/paginar';
import { useModulos } from '@/lib/useModulos';
import { situacaoWhatsapp } from '@/lib/whatsappCliente';
import { linkWhatsappDoAparelho } from '@/lib/whatsappTelefone';

type AgendaItem = {
  id: string;
  clinica_id?: number | string | null;
  data_hora: string;
  procedimento?: string | null;
  status?: string | null;
  valor_final?: number | null;
  observacoes?: string | null;
  tipo_registro?: string | null;
  profissional_id?: string | number | null;
  profissionais?: { nome?: string | null } | { nome?: string | null }[] | null;
  pacientes?: {
    id?: string;
    nome?: string;
    clinica_id?: number | string | null;
    telefone?: string | null;
    data_nascimento?: string | null;
    foto_url?: string | null;
    planos?: { nome?: string; tipo?: string } | null;
  } | null;
};

function iniciais(nome?: string | null) {
  const partes = (nome || '').trim().split(/\s+/).filter(Boolean);
  return ((partes[0]?.[0] || '') + (partes[1]?.[0] || '')).toUpperCase() || '—';
}

function idade(nasc?: string | null) {
  if (!nasc) return null;
  const d = new Date(nasc + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  const hoje = new Date();
  let n = hoje.getFullYear() - d.getFullYear();
  const m = hoje.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && hoje.getDate() < d.getDate())) n -= 1;
  return n;
}

function hora(iso: string) {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function limitesDia(iso: string) {
  const [ano, mes, dia] = iso.split('-').map(Number);
  return {
    inicio: new Date(ano, mes - 1, dia, 0, 0, 0, 0).toISOString(),
    fim: new Date(ano, mes - 1, dia, 23, 59, 59, 999).toISOString(),
  };
}

function rotuloStatus(status?: string | null) {
  if (status === 'concluido') return 'Concluído';
  if (status === 'fiado') return 'Fiado';
  if (status === 'faltou' || status === 'falta') return 'Faltou';
  if (status === 'cancelado') return 'Cancelado';
  return 'Agendado';
}

function FotoPaciente({ pacienteId, nome, url }: { pacienteId?: string | null; nome?: string | null; url?: string | null }) {
  // A foto é privada: vem pela rota autenticada, nunca direto de `foto_url`.
  const foto = useFotoPaciente(pacienteId, url);
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-neutral-100 text-[10px] font-semibold text-neutral-600">
      {foto ? <img src={foto} alt="" className="h-full w-full object-cover" /> : iniciais(nome)}
    </span>
  );
}

const SELECT_AGENDA = 'id, clinica_id, data_hora, procedimento, status, valor_final, observacoes, tipo_registro, profissional_id, profissionais(nome), pacientes(id, clinica_id, nome, telefone, data_nascimento, foto_url, planos(nome, tipo))';

/** As consultas de um dia, sem as canceladas. Lança quando a leitura falha: "nenhuma consulta" seria mentira. */
async function lerDia(clinicaIds: number[], dia: string): Promise<AgendaItem[]> {
  const { inicio, fim } = limitesDia(dia);
  const linhas = await lerTudo<AgendaItem>((de, ate) => tabelas.from('agendamentos').select(SELECT_AGENDA)
    .in('clinica_id', clinicaIds).gte('data_hora', inicio).lte('data_hora', fim)
    .order('data_hora').order('id').range(de, ate));
  return linhas.filter((a) => a.status !== 'cancelado' && !ehDebitoAntigo(a));
}

function moeda(valor: number) {
  return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function planoNome(planos?: { nome?: string; tipo?: string } | null) {
  if (!planos) return 'Particular';
  if (planos.tipo === 'particular') return 'Particular';
  return planos.nome || 'Particular';
}

/** Só os dias: a bolinha do calendário. */
type MarcaDoMes = Pick<AgendaItem, 'data_hora' | 'clinica_id' | 'profissional_id'>;

async function lerMarcasDoMes(clinicaIds: number[], ano: number, mes: number): Promise<MarcaDoMes[]> {
  const inicio = new Date(ano, mes, 1, 0, 0, 0, 0).toISOString();
  const fim = new Date(ano, mes + 1, 0, 23, 59, 59, 999).toISOString();
  const linhas = await lerTudo<AgendaItem>((de, ate) => tabelas.from('agendamentos')
    .select('data_hora, clinica_id, profissional_id, status, tipo_registro, observacoes')
    .in('clinica_id', clinicaIds).gte('data_hora', inicio).lte('data_hora', fim)
    .order('data_hora').order('id').range(de, ate));
  return linhas.filter((a) => a.status !== 'cancelado' && !ehDebitoAntigo(a));
}

export default function Dashboard() {
  const [concluindoId, setConcluindoId] = useState<number | null>(null);
  const [recebendo, setRecebendo] = useState<{ pacienteId: string; nome: string; clinicaId: number | null; conta: ContaAReceber | null } | null>(null);
  // Passa de "próxima" para "em atendimento" sozinho, na hora marcada, e vira o dia com a tela aberta.
  const [agora, setAgora] = useState(() => Date.now());
  const { activeClinicId, clinics, loading: clinicLoading } = useClinica();
  const { openPatient } = usePatientSlideOver();
  const acesso = useModulos();
  const { pode } = acesso;
  const [modalAgenda, setModalAgenda] = useState(false);
  const [aviso, setAviso] = useState<{ texto: string } | null>(null);
  const hojeISO = isoLocal(new Date(agora));
  /** Vazio = hoje, seja qual for o dia. */
  const [diaEscolhido, setDiaEscolhido] = useState<string | null>(null);
  const diaISO = diaEscolhido ?? hojeISO;
  const dataSelecionada = new Date(diaISO + 'T12:00:00');
  const mesCursor = { ano: dataSelecionada.getFullYear(), mes: dataSelecionada.getMonth() };
  const [selId, setSelId] = useState<string | null>(null);

  const avisar = (texto: string) => setAviso({ texto });
  useEffect(() => {
    if (!aviso) return;
    // Mensagem de recebimento traz valor e comissão: precisa de mais tempo para ler.
    const timer = window.setTimeout(() => setAviso(null), aviso.texto.length > 40 ? 5000 : 2600);
    return () => window.clearTimeout(timer);
  }, [aviso]);

  const idsClinica = useMemo(() => {
    if (activeClinicId && activeClinicId !== 'all') return [Number(activeClinicId)];
    return clinics.map((c) => Number(c.id)).filter((n) => Number.isFinite(n));
  }, [activeClinicId, clinics]);

  useEffect(() => {
    const timer = window.setInterval(() => setAgora(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // De quem é a agenda que aparece, com a mesma regra da Agenda: quem não atende vê a de todos; quem atende, a sua.
  const quem = useLeitura('eu', lerPessoaDaAgenda, 'Não foi possível abrir a agenda. Confira a internet e tente de novo.');
  const eu = quem.dados;
  const escopo = useMemo(
    () => (eu ? escopoDaAgenda(eu, idsClinica.map((id) => clinics.find((c) => Number(c.id) === id) ?? { id })) : null),
    [eu, idsClinica, clinics],
  );
  const daPessoa = <T extends MarcaDoMes>(lista: T[]): T[] => (eu && escopo ? lista.filter((a) => apareceNaAgenda(eu, escopo, a.clinica_id, a.profissional_id)) : []);

  const clinicas = clinicLoading || idsClinica.length === 0 ? '' : idsClinica.join(',');
  const hojeLido = useLeitura(clinicas && `${clinicas}|${hojeISO}`, () => lerDia(idsClinica, hojeISO), 'Não foi possível carregar a agenda de hoje. Confira a internet e tente de novo.');
  const diaLido = useLeitura(clinicas && diaEscolhido ? `${clinicas}|${diaEscolhido}` : '', () => lerDia(idsClinica, diaISO), 'Não foi possível carregar as consultas deste dia. Confira a internet e tente de novo.');
  const mesLido = useLeitura(clinicas && `${clinicas}|${mesCursor.ano}-${mesCursor.mes}`, () => lerMarcasDoMes(idsClinica, mesCursor.ano, mesCursor.mes), 'Não foi possível ler o calendário.');
  const marcados = new Set(daPessoa(mesLido.dados ?? []).map((item) => isoLocal(new Date(item.data_hora))));

  const listaHoje = hojeLido.dados && escopo ? daPessoa(hojeLido.dados) : clinicLoading || clinicas ? null : [];
  const agendaHoje = listaHoje ?? [];

  const erroHoje = quem.erro ?? hojeLido.erro;
  const { recarregar: relerQuem } = quem;
  const { recarregar: relerHoje } = hojeLido;
  const { recarregar: relerDia } = diaLido;
  const { recarregar: relerMes } = mesLido;
  function atualizar() {
    if (!eu) relerQuem();
    relerHoje();
    relerDia();
    relerMes();
  }
  // Marcar, concluir, receber e excluir avisam por este evento, venham do Início, da busca do topo ou do cartão do paciente.
  useEffect(() => {
    const aoMudar = () => { relerHoje(); relerDia(); relerMes(); };
    window.addEventListener('ortus:agenda-changed', aoMudar);
    return () => window.removeEventListener('ortus:agenda-changed', aoMudar);
  }, [relerHoje, relerDia, relerMes]);

  // Só a consulta que ainda não foi fechada (concluída, fiada, faltou) pode ser concluída por aqui.
  const abertas = agendaHoje.filter((a) => consultaEmAberto(a.status));
  const emAtendimento = abertas.find((a) => new Date(a.data_hora).getTime() <= agora) ?? null;
  const proximoAgendamento = abertas.find((a) => new Date(a.data_hora).getTime() > agora) ?? null;

  type Clinica = number | string | null | undefined;
  const podeConcluir = (clinica: Clinica) => pode(['agenda', 'ficha_paciente', 'financeiro'], clinica);
  const vePagamentos = (clinica: Clinica) => pode(['ficha_paciente', 'financeiro', 'orcamentos'], clinica);
  const podeReceber = (clinica: Clinica) => pode(['ficha_paciente', 'financeiro'], clinica);
  const vePreco = (clinica: Clinica) => pode(['agenda', 'ficha_paciente', 'financeiro', 'orcamentos', 'inteligencia'], clinica);
  const podeMarcar = idsClinica.some((id) => pode(['agenda', 'ficha_paciente'], id));
  const abreAgenda = podeAbrir(acesso, '/agenda');
  const listaLida = diaEscolhido === null ? listaHoje : diaLido.dados && escopo ? daPessoa(diaLido.dados) : clinicLoading || clinicas ? null : [];
  const listaDia = listaLida ?? [];
  const erroAgenda = diaEscolhido === null ? erroHoje : quem.erro ?? diaLido.erro;
  const carregandoDia = listaLida === null && !erroAgenda;
  // Com mais de um profissional na lista, cada consulta diz de quem é.
  const variosProfissionais = new Set(listaDia.map((a) => String(a.profissional_id ?? ''))).size > 1;
  const padraoId = diaISO === hojeISO ? (emAtendimento?.id || proximoAgendamento?.id || null) : null;
  const selecionado = selId === ''
    ? null
    : listaDia.find((item) => item.id === selId) || listaDia.find((item) => item.id === padraoId) || listaDia[0] || null;
  const pacienteSel = selecionado?.pacientes;
  const pacienteSelId = pacienteSel?.id || '';

  const unidade = selecionado?.clinica_id;
  const clinicaPaciente = Number(pacienteSel?.clinica_id) || null;
  const clinicaFicha = acesso.pronto && clinicaPaciente && pode('ficha_paciente', clinicaPaciente) ? clinicaPaciente : null;
  const podeVerSaldo = acesso.pronto && !!unidade && vePagamentos(unidade);
  const versao = diaEscolhido === null ? hojeLido.dados : diaLido.dados;
  const { dados: contas, erro: erroConta, recarregar: relerContas } = useLeitura(
    pacienteSelId && podeVerSaldo ? `${unidade}|${pacienteSelId}` : '',
    () => listarAReceber({ clinicaIds: [], pacienteId: pacienteSelId }),
    'Não foi possível ler o saldo.', versao,
  );
  const saldo = contas ? centavos(contas.reduce((s, c) => s + c.valor, 0)) : null;
  // O WhatsApp da consulta aberta sai pelo número da clínica, dentro do Ortus, quando ele está conectado; senão, pelo do
  // aparelho. Lido ao abrir o cartão: depois do toque, esperar a resposta faria o navegador bloquear a outra janela.
  const clinicaSel = selecionado?.clinica_id == null ? 0 : Number(selecionado.clinica_id);
  const { dados: conversa } = useLeitura(pacienteSelId && clinicaSel && pacienteSel?.telefone ? `${clinicaSel}|${pacienteSelId}` : '', async () => {
    const contexto = buildDocumentoContexto({ paciente_nome: pacienteSel?.nome?.trim().split(/\s+/)[0], clinica_nome: clinics.find((c) => Number(c.id) === clinicaSel)?.nome });
    const [situacao, texto] = await Promise.all([
      conversaNoOrtus(acesso, clinicaSel) ? situacaoWhatsapp(clinicaSel) : null,
      montarMensagemEvento(clinicaSel, 'generico', 'whatsapp', contexto).then((m) => m.mensagem, () => ''),
    ]);
    return { noOrtus: Boolean(situacao?.conectado && situacao.podeConversar), texto };
  }, '', acesso.pronto);
  function abrirRecebimento() {
    if (!contas?.length || !pacienteSelId) return;
    setRecebendo({ pacienteId: pacienteSelId, nome: pacienteSel?.nome || 'Paciente', clinicaId: clinicaPaciente, conta: contas.length === 1 ? contas[0] : null });
  }

  function recebeu(mensagem: string) {
    avisar(mensagem);
    atualizar();
    relerContas();
  }

  function escolherDia(iso: string) {
    setDiaEscolhido(iso === hojeISO ? null : iso);
    setSelId(null);
  }

  const emCurso = selecionado && consultaEmAberto(selecionado.status) && new Date(selecionado.data_hora).getTime() <= agora;
  const podeChamar = diaISO === hojeISO && selecionado && (selecionado === emAtendimento || selecionado === proximoAgendamento);
  const dataCurta = dataSelecionada.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

  return (
    <div className={`${s.painel} flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto px-2.5 py-2.5 sm:px-3 sm:py-3 md:px-4 md:py-3.5 lg:overflow-hidden`}>
      <Aviso mensagem={aviso?.texto ?? null} />
      <div className={`${s.gradePrincipal} ${NO_APLICATIVO ? s.aplicativo : ''}`}>
        <div className={s.unidade}>
          <BentoClinicSwitcher variant="sidebar" className="[&>button]:min-h-11 [&>button]:rounded-xl" />
        </div>
        <AgendaPainel
          dia={diaISO}
          hoje={hojeISO}
          marcados={marcados}
          escolherDia={escolherDia}
          ids={listaDia.map((item) => item.id)}
          selecionado={selecionado?.id}
          selecionar={setSelId}
          carregando={carregandoDia}
          temDados={listaLida !== null}
          erro={erroAgenda}
          falhaMes={Boolean(mesLido.erro)}
          atualizar={atualizar}
          agendar={podeMarcar ? () => setModalAgenda(true) : undefined}
          verAgenda={abreAgenda}
        >
          {(irPara) => listaDia.map((ag) => {
            const aberto = selecionado?.id === ag.id;
            const paciente = ag.pacientes;
            const profissional = variosProfissionais ? nomeEmbutido(ag.profissionais) : '';
            const comecou = consultaEmAberto(ag.status) && new Date(ag.data_hora).getTime() <= agora;
            const noOrtus = aberto && conversa?.noOrtus && paciente?.id
              ? enderecoDaConversa({ telefone: paciente.telefone || '', clinicaId: clinicaSel, pacienteId: paciente.id, nome: paciente.nome, texto: conversa.texto }) : null;
            const contexto = emAtendimento?.id === ag.id ? 'Em atendimento'
              : proximoAgendamento?.id === ag.id ? 'Próxima consulta' : rotuloStatus(ag.status);
            return (
              <CartaoConsulta
                key={ag.id}
                aberto={aberto}
                alternar={() => irPara(aberto ? '' : ag.id)}
                avatar={<FotoPaciente pacienteId={paciente?.id} nome={paciente?.nome} url={paciente?.foto_url} />}
                nome={paciente?.nome || 'Consulta'}
                horario={hora(ag.data_hora)}
                contexto={contexto}
                procedimento={[ag.procedimento || 'Consulta', profissional].filter(Boolean).join(' · ')}
                encerrado={ag.status === 'concluido' || ag.status === 'fiado'}
                concluir={comecou && podeConcluir(ag.clinica_id) ? () => {
                  setSelId(ag.id);
                  setConcluindoId(Number(ag.id));
                } : undefined}
                ficha={aberto && paciente?.id && clinicaFicha ? () => openPatient(paciente.id) : undefined}
                whatsapp={aberto ? noOrtus ?? linkWhatsappDoAparelho(paciente?.telefone, conversa?.texto) : null}
                interno={Boolean(noOrtus)}
              />
            );
          })}
        </AgendaPainel>

        {selecionado && (
          <div className={s.resumo}>
            <ResumoPaciente
              key={selecionado.id}
              id={pacienteSelId}
              nome={pacienteSel?.nome || 'Consulta'}
              foto={<FotoPaciente pacienteId={pacienteSelId} nome={pacienteSel?.nome} url={pacienteSel?.foto_url} />}
              idade={idade(pacienteSel?.data_nascimento)}
              plano={planoNome(pacienteSel?.planos)}
              nascimento={pacienteSel?.data_nascimento}
              telefone={pacienteSel?.telefone}
              profissional={nomeEmbutido(selecionado.profissionais)}
              procedimento={selecionado.procedimento || 'Consulta'}
              quando={`${diaISO === hojeISO ? 'Hoje' : dataCurta}, ${hora(selecionado.data_hora)}`}
              observacoes={selecionado.observacoes}
              clinicaFicha={clinicaFicha}
              clinicaOrcamento={acesso.pronto && pode('orcamentos', unidade) ? clinicaSel : null}
              hoje={hojeISO}
              versao={versao}
              valor={acesso.pronto && vePreco(unidade) && selecionado.valor_final != null ? moeda(numero(selecionado.valor_final)) : undefined}
              saldo={saldo == null ? undefined : moeda(saldo)}
              erroConta={erroConta}
              relerConta={relerContas}
              concluir={emCurso && podeConcluir(unidade) ? () => setConcluindoId(Number(selecionado.id)) : undefined}
              receber={(saldo ?? 0) > 0 && podeReceber(unidade) ? abrirRecebimento : undefined}
              chamar={podeChamar && pode(['agenda', 'ficha_paciente'], unidade) && <BotaoChamar clinicaId={clinicaSel} agendamentoId={Number(selecionado.id)} className="text-sm" />}
            />
            <a className={s.voltar} href="#agenda-painel">Voltar à agenda</a>
          </div>
        )}
        {NO_APLICATIVO && (
          <div className={s.player}>
            <PlayerClinica className="flex min-h-[17rem] flex-col overflow-hidden rounded-[17px] bg-white p-4" />
          </div>
        )}
      </div>
      <ModalConcluirAtendimento
        agendamentoId={concluindoId}
        onClose={() => setConcluindoId(null)}
        onConcluido={(mensagem) => { avisar(mensagem); relerContas(); }}
      />
      {recebendo?.conta && (
        <ModalReceber
          conta={recebendo.conta}
          aviso={avisoDeOutraUnidade(recebendo.conta, [recebendo.clinicaId, activeClinicId === 'all' ? null : Number(activeClinicId)], clinics)}
          onClose={() => setRecebendo(null)}
          onRecebido={recebeu}
          onFalhou={() => { atualizar(); relerContas(); }}
        />
      )}
      {recebendo && !recebendo.conta && (
        <Modal open onClose={() => setRecebendo(null)} maxWidth="2xl" zIndex={80} hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:px-6">
            <h2 className="min-w-0 break-words text-base font-semibold text-neutral-900">{recebendo.nome}</h2>
            <button type="button" onClick={() => setRecebendo(null)} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:h-8 sm:w-8" aria-label="Fechar"><X size={16} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
            <ContasDoPaciente pacienteId={recebendo.pacienteId} pacienteNome={recebendo.nome} clinicaId={recebendo.clinicaId} onMudou={recebeu} />
          </div>
        </Modal>
      )}
      <ModalNovoAgendamento data={diaISO} aceitaPassado open={modalAgenda} onClose={() => setModalAgenda(false)} onSaved={() => avisar('Agendamento salvo.')} />
    </div>
  );
}
