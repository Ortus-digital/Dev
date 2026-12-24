'use client';

/**
 * Concluir a consulta dizendo o que aconteceu com o valor: recebido agora (todo ou em parte), ficou em
 * aberto ou já é cobrado pelo orçamento aprovado. Início, Agenda e ficha abrem este popup com o id da
 * consulta; ele relê a consulta, porque a lista da tela pode estar atrasada. Consulta que já ficou em
 * aberto abre direto o recebimento, a não ser que o orçamento também cobre o procedimento dela.
 */
import { useEffect, useState } from 'react';
import { CheckCircle, Clock, FileText, Loader2 } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import CamposRecebimento, { useRecebimento } from '@/components/financeiro/CamposRecebimento';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import ModalReceber, { mensagemDoRecebimento, usePorQueSoInteiro } from '@/components/financeiro/ModalReceber';
import { comissaoDoRecebimento } from '@/lib/comissoes';
import type { TaxaMaquininha } from '@/lib/configDefaults';
import { coberturaDoOrcamento, type Cobertura } from '@/lib/db/orcamentos';
import { consultaEmAberto, instanteDoPagamento, montarContasAReceber, type ContaAReceber } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { formatarDia, formatarDinheiro } from '@/lib/orcamentos';
import { carregarTaxasAtivas, concluirAtendimento, lerConsultaParaConcluir, type ComoConcluir, type ConsultaParaConcluir } from '@/lib/recebimentoAgendamento';

type Props = {
  /** Consulta a concluir; vazio = popup fechado. */
  agendamentoId: number | null;
  onClose: () => void;
  /** Depois de gravar. A mensagem já vem pronta para o aviso da tela. */
  onConcluido: (mensagem: string) => void;
  /** Acima de outro popup (o da Agenda usa 100). */
  zIndex?: number;
};

type Dados = { consulta: ConsultaParaConcluir; taxas: TaxaMaquininha[]; cobertura: Cobertura | null; semConferir: boolean };

const avisarTelas = () => window.dispatchEvent(new CustomEvent('ortus:agenda-changed'));

export default function ModalConcluirAtendimento({ agendamentoId, ...resto }: Props) {
  if (agendamentoId == null) return null;
  return <Conteudo key={agendamentoId} id={agendamentoId} {...resto} />;
}

function contaDaConsulta(c: ConsultaParaConcluir): ContaAReceber | undefined {
  return montarContasAReceber({
    consultas: [{
      id: c.id, clinica_id: c.clinicaId, paciente_id: c.pacienteId, profissional_id: c.profissionalId, data_hora: c.dataHora,
      procedimento: c.procedimento, status: c.status, valor_final: c.valor, pacientes: { nome: c.paciente },
    }],
    debitos: [],
  })[0];
}

function Conteudo({ id, onClose, onConcluido, zIndex = 90 }: Omit<Props, 'agendamentoId'> & { id: number }) {
  const [dados, setDados] = useState<Dados | null>(null);
  const [emAberto, setEmAberto] = useState<ContaAReceber | null>(null);
  const [impedido, setImpedido] = useState<{ frase: string; tentar?: boolean } | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const consulta = await lerConsultaParaConcluir(id);
        if (!vivo) return;
        if (!consulta) { setImpedido({ frase: 'Esta consulta não foi encontrada. Atualize a tela.' }); return; }
        if (consulta.status === 'concluido') { setImpedido({ frase: 'Esta consulta já foi concluída.' }); return; }
        const fiado = consulta.status === 'fiado';
        if (!fiado && !consultaEmAberto(consulta.status)) {
          setImpedido({ frase: 'Esta consulta está como falta ou cancelada. Mude a situação na Agenda antes de concluir.' });
          return;
        }
        const cobra = consulta.valor > 0;
        let semConferir = false;
        const [taxas, cobertura] = await Promise.all([
          cobra ? carregarTaxasAtivas(consulta.clinicaId) : Promise.resolve([]),
          cobra && consulta.pacienteId
            ? coberturaDoOrcamento(consulta.pacienteId, {
              procedimento: consulta.procedimento, tratamentoBaseId: consulta.tratamentoBaseId, tratamentoId: consulta.tratamentoId, incluirConcluidos: true,
            }).catch(() => { semConferir = true; return null; })
            : Promise.resolve(null),
        ]);
        if (!vivo) return;
        const conta = fiado && !cobertura ? contaDaConsulta(consulta) : undefined;
        if (conta) setEmAberto(conta);
        else setDados({ consulta, taxas, cobertura, semConferir });
      } catch (e) {
        if (vivo) setImpedido({ frase: fraseDeErro(e, 'Não foi possível abrir a consulta. Confira a internet e tente de novo.'), tentar: true });
      }
    })();
    return () => { vivo = false; };
  }, [id, tentativa]);

  const concluido = (mensagem: string) => { avisarTelas(); onConcluido(mensagem); };
  if (emAberto) return <ModalReceber conta={emAberto} onClose={onClose} onRecebido={concluido} onFalhou={avisarTelas} zIndex={zIndex} />;

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!ocupado} closeOnEscape={!ocupado} maxWidth="xl" zIndex={zIndex} hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
      <div className="shrink-0 border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">Concluir atendimento</h3>
        {dados && <p className="mt-0.5 break-words text-sm text-neutral-500">{dados.consulta.paciente} · {dados.consulta.procedimento}</p>}
      </div>
      {dados ? (
        <Formulario dados={dados} onClose={onClose} onConcluido={concluido} onOcupado={setOcupado} />
      ) : impedido ? (
        <>
          <p className="px-5 py-4 text-sm text-neutral-700 sm:px-6">{impedido.frase}</p>
          <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
            <button type="button" onClick={onClose} className={`inline-flex h-11 items-center justify-center rounded-md px-4 text-sm font-medium sm:h-9 ${impedido.tentar ? 'text-neutral-600 hover:bg-neutral-50' : 'bg-neutral-900 text-white hover:bg-neutral-800'}`}>Fechar</button>
            {impedido.tentar && (
              <button type="button" onClick={() => { setImpedido(null); setTentativa((n) => n + 1); }} className="inline-flex h-11 items-center justify-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 sm:h-9">Tentar de novo</button>
            )}
          </div>
        </>
      ) : (
        <div className="px-5 py-4 sm:px-6"><div className="h-24 animate-pulse rounded-md bg-neutral-100" /></div>
      )}
    </Modal>
  );
}

type Escolha = 'recebido' | 'em_aberto' | 'ja_cobrado';

function Formulario({ dados, onClose, onConcluido, onOcupado }: { dados: Dados; onClose: () => void; onConcluido: (mensagem: string) => void; onOcupado: (ocupado: boolean) => void }) {
  const { consulta, taxas, cobertura } = dados;
  const hoje = hojeNoFuso();
  const semValor = consulta.valor <= 0;
  const jaEmAberto = consulta.status === 'fiado';
  const campos = useRecebimento({ valor: consulta.valor, taxas, soInteiro: usePorQueSoInteiro(consulta.clinicaId), hoje });
  // Nada vem marcado: quem conclui precisa dizer o que aconteceu com o dinheiro.
  const [escolha, setEscolha] = useState<Escolha | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const pronto = semValor || (escolha !== null && (escolha !== 'recebido' || !campos.erro));

  async function concluir() {
    if (salvando || !pronto) return;
    const como: ComoConcluir = semValor
      ? { tipo: 'sem_valor' }
      : escolha === 'recebido'
        ? { tipo: 'recebido', recebimento: campos.recebimento, quando: instanteDoPagamento(campos.dia, hoje) }
        : escolha === 'ja_cobrado' && cobertura
          ? { tipo: 'ja_cobrado', orcamentoId: cobertura.orcamentoId, tratamentoId: cobertura.tratamentoId }
          : { tipo: 'em_aberto' };
    setSalvando(true);
    onOcupado(true);
    setErro(null);
    try {
      const r = await concluirAtendimento(consulta, como);
      let mensagem = 'Consulta concluída.';
      if (como.tipo === 'em_aberto') mensagem = `Consulta concluída. ${formatarDinheiro(consulta.valor)} em aberto.`;
      if (como.tipo === 'ja_cobrado') mensagem = como.orcamentoId ? 'Consulta concluída. A cobrança segue pelo orçamento.' : 'Consulta concluída. A cobrança segue em Débitos.';
      if (como.tipo === 'recebido') mensagem = `Consulta concluída. ${mensagemDoRecebimento(como.recebimento.quitado, r.restante, await comissaoDoRecebimento(r.origem, r.origemId))}`;
      onConcluido(mensagem);
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível concluir a consulta. Tente de novo.'));
      setSalvando(false);
      onOcupado(false);
      // O mais comum é a consulta ter mudado em outra tela: a lista de trás passa a mostrar como ela está.
      avisarTelas();
    }
  }

  const opcao = (valor: Escolha, rotulo: string, Icone: typeof Clock, largura = '') => (
    <button
      type="button"
      disabled={salvando}
      onClick={() => setEscolha(valor)}
      aria-pressed={escolha === valor}
      className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-md border px-3 text-sm font-medium ${largura} ${escolha === valor ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}
    >
      <Icone size={14} /> {rotulo}
    </button>
  );

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
        {semValor ? (
          <p className="text-sm text-neutral-700">{consulta.orcamentoId ? 'Esta consulta faz parte do orçamento aprovado e não tem valor a cobrar.' : 'Esta consulta não tem valor a cobrar.'}</p>
        ) : (
          <>
            <p className="text-xl font-semibold tabular-nums text-neutral-900">{formatarDinheiro(consulta.valor)}</p>
            {cobertura && (
              <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {cobertura.orcamentoId
                  ? `${cobertura.procedimento} está ${cobertura.deOutraUnidade ? 'num orçamento aprovado em outra unidade' : `no orçamento aprovado${cobertura.aprovadoEm ? ` em ${formatarDia(cobertura.aprovadoEm)}` : ''}`}.`
                  : `${cobertura.procedimento} já tem um débito lançado para o paciente.`}{' '}
                {cobertura.jaAtendida
                  ? 'Uma consulta deste tratamento já foi atendida: se esta é outra sessão dele, não cobre de novo.'
                  : 'Confira antes de cobrar de novo.'}
              </p>
            )}
            <p className="mb-2 mt-3 text-xs font-medium text-neutral-500">O que aconteceu com o valor? <span className="text-red-500">*</span></p>
            <div className="grid grid-cols-2 gap-2">
              {opcao('recebido', 'Recebido agora', CheckCircle, jaEmAberto ? 'col-span-2' : '')}
              {!jaEmAberto && opcao('em_aberto', 'Ficou em aberto', Clock)}
              {cobertura && opcao('ja_cobrado', cobertura.orcamentoId ? 'Já está no orçamento aprovado' : 'Já está em Débitos', FileText, 'col-span-2')}
            </div>
            {escolha === 'recebido' && <div className="mt-4"><CamposRecebimento campos={campos} /></div>}
            {escolha === 'em_aberto' && <p className="mt-3 text-sm text-neutral-600">Fica em A receber, no nome de {consulta.paciente}.</p>}
            {escolha === 'ja_cobrado' && cobertura && (
              <p className="mt-3 text-sm text-neutral-600">A consulta fica com valor zero e a cobrança continua {cobertura.orcamentoId ? 'pelo orçamento' : 'pelo débito que já existe'}.</p>
            )}
            {dados.semConferir && <p className="mt-3 text-xs text-amber-700">Não deu para conferir se este procedimento já está num orçamento aprovado. Confira na ficha antes de cobrar.</p>}
          </>
        )}
        {erro && <ErroDoPopup className="mt-3">{erro}</ErroDoPopup>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
        <button type="button" onClick={concluir} disabled={salvando || !pronto} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />} Concluir
        </button>
      </div>
    </>
  );
}
