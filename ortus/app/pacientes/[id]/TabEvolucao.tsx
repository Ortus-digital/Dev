'use client';

import { useState } from 'react';
import { Loader2, Printer, Save } from 'lucide-react';
import ModalMotivo from '@/components/financeiro/ModalMotivo';
import CampoData from '@/components/ui/CampoData';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import MenuPontos from '@/components/ui/MenuPontos';
import { cancelarEvolucao, criarEvolucao } from '@/lib/db/evolucoes';
import { maisNovoPrimeiro, type EvolucaoPaciente } from '@/lib/db/types';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { formatarDia } from '@/lib/orcamentos';
import { escapePrintHtml, printSignatureBlock, type BuildPrintDocumentOptions } from '@/lib/printDocument';
import { acompanharGravacao, useGravacaoNoCaminho, useRascunho } from '@/lib/rascunhos';

type Props = {
  id: string;
  /** Nome de quem está na conta. */
  quem: string | null;
  paciente: { nome?: string | null; cpf?: string | null };
  evolucoes: EvolucaoPaciente[];
  setEvolucoes: (f: (atuais: EvolucaoPaciente[]) => EvolucaoPaciente[]) => void;
  /** Alguém mudou um registro em outra tela: relê as listas da ficha. */
  aoMudarFora: () => void;
  /** Imprime com o cabeçalho da clínica e avisa se o navegador bloquear a janela. */
  imprimir: (opcoes: BuildPrintDocumentOptions) => void;
};

type Rascunho = { texto: string; data: string };
const semTexto = (r: Rascunho) => !r.texto.trim();
const novoRascunho = (): Rascunho => ({ texto: '', data: hojeNoFuso() });
/** Escrita sem internet e enviada depois: as duas horas interessam. */
const chegouDepois = (e: EvolucaoPaciente) => Boolean(e.registrado_em && e.criado_em && new Date(e.registrado_em).getTime() - new Date(e.criado_em).getTime() > 3_600_000);
const quando = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');

export default function TabEvolucao({ id, quem, paciente, evolucoes, setEvolucoes, aoMudarFora, imprimir }: Props) {
  // O texto fica guardado enquanto não é registrado: ir ao odontograma conferir um dente não o apaga.
  const [rascunho, setRascunho, limparRascunho] = useRascunho<Rascunho>(`evolucao:${id}`, novoRascunho, semTexto);
  const [salvandoAqui, setSalvando] = useState(false);
  const salvandoDeAntes = useGravacaoNoCaminho(`evolucao:${id}`, limparRascunho);
  const salvando = salvandoAqui || salvandoDeAntes;
  const [popup, setPopup] = useState<{ tipo: 'cancelar' | 'complementar'; evolucao: EvolucaoPaciente } | null>(null);
  const { showAlert } = useCustomAlert();
  // Depois de registrada a data não muda: em branco, errada (o campo diz o quê) ou no futuro, não registra.
  const noFuturo = rascunho.data > hojeNoFuso();
  const dataServe = Boolean(rascunho.data) && !noFuturo;

  const acrescentar = (nova: EvolucaoPaciente) => setEvolucoes((atuais) => maisNovoPrimeiro([nova, ...atuais.filter((e) => e.id !== nova.id)]));

  async function registrar() {
    if (semTexto(rascunho) || !dataServe || salvando) return;
    setSalvando(true);
    try {
      acrescentar(await acompanharGravacao(`evolucao:${id}`, () => criarEvolucao(id, { texto: rascunho.texto.trim(), data: rascunho.data, profissional: quem })));
      limparRascunho();
    } catch (e) {
      await showAlert(fraseDeErro(e, 'A evolução não foi registrada. O texto continua aqui: confira a internet e tente de novo.'), { type: 'error' });
    } finally {
      setSalvando(false);
    }
  }

  async function confirmarPopup(texto: string) {
    if (!popup) return;
    const { tipo, evolucao } = popup;
    if (tipo === 'cancelar') {
      const cancelada = await cancelarEvolucao(evolucao.id, texto, quem);
      setEvolucoes((atuais) => atuais.map((e) => (e.id === cancelada.id ? cancelada : e)));
      return;
    }
    acrescentar(await criarEvolucao(id, { texto, data: hojeNoFuso(), profissional: quem, complementoDe: evolucao.id }));
  }

  const ids = new Set(evolucoes.map((e) => e.id));
  const originais = evolucoes.filter((e) => !e.complemento_de || !ids.has(e.complemento_de));
  // Complementos na ordem em que foram escritos, embaixo do original.
  const complementosDe = (alvo: string) => evolucoes.filter((e) => e.complemento_de === alvo).reverse();

  function linhaDoCancelamento(e: EvolucaoPaciente) {
    return `Cancelada${e.cancelado_por_nome ? ` por ${e.cancelado_por_nome}` : ''} em ${quando(e.cancelado_em)}. Motivo: ${e.cancelado_motivo || 'não informado'}`;
  }

  function imprimirProntuario() {
    const bloco = (e: EvolucaoPaciente, complemento: boolean) => `
      <div class="ortus-evolution-item"${complemento ? ' style="margin-left:16px"' : ''}>
        <div class="ortus-evolution-meta">
          <span class="ortus-evolution-date">${escapePrintHtml(complemento ? `Complemento · ${formatarDia(e.data)}` : formatarDia(e.data))}</span>
          <span>${escapePrintHtml([e.profissional, e.criado_em ? `registrada em ${quando(e.criado_em)}` : ''].filter(Boolean).join(' · '))}</span>
        </div>
        <div class="ortus-evolution-text${e.cancelado_em ? ' ortus-riscado' : ''}">${escapePrintHtml(e.texto)}</div>
        ${e.cancelado_em ? `<div class="ortus-evolution-meta" style="margin-top:6px"><span>${escapePrintHtml(linhaDoCancelamento(e))}</span></div>` : ''}
      </div>`;
    imprimir({
      title: 'Prontuário de Evolução Clínica',
      accentColor: '#0d9488',
      toolbarLabel: `Prontuário — ${paciente.nome || ''}`,
      meta: [
        { label: 'Paciente', value: paciente.nome || '—' },
        { label: 'CPF', value: paciente.cpf || '—' },
        { label: 'Registros', value: String(evolucoes.length) },
      ],
      bodyHtml: originais.map((e) => bloco(e, false) + complementosDe(e.id).map((c) => bloco(c, true)).join('')).join('') + printSignatureBlock(['Assinatura do Profissional']),
    });
  }

  function registro(e: EvolucaoPaciente, complemento: boolean) {
    const dataDoRegistro = e.criado_em ? hojeNoFuso(undefined, new Date(e.criado_em)) : null;
    return (
      <div key={e.id} className={`flex items-start justify-between gap-3 py-3 ${complemento ? 'pl-4' : ''}`}>
        <div className="min-w-0">
          <p className="text-xs font-medium text-neutral-500">
            {complemento ? 'Complemento · ' : ''}{formatarDia(e.data)}{e.profissional ? ` · ${e.profissional}` : ''}
            {dataDoRegistro && dataDoRegistro !== e.data ? ` · registrada em ${quando(e.criado_em)}` : ''}
            {chegouDepois(e) ? ` · enviada em ${quando(e.registrado_em)}` : ''}
          </p>
          <p className={`mt-1 whitespace-pre-wrap break-words text-sm ${e.cancelado_em ? 'text-neutral-400 line-through' : 'text-neutral-800'}`}>{e.texto}</p>
          {e.cancelado_em && <p className="mt-1 break-words text-xs font-medium text-rose-600">{linhaDoCancelamento(e)}</p>}
        </div>
        {!e.cancelado_em && (
          <MenuPontos
            className="-mr-2 -mt-1.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900 sm:m-0 sm:h-8 sm:w-8"
            itens={[
              ...(complemento ? [] : [{ id: 'complementar', label: 'Complementar', onClick: () => setPopup({ tipo: 'complementar', evolucao: e }) }]),
              { id: 'cancelar', label: complemento ? 'Cancelar complemento' : 'Cancelar evolução', perigo: true, onClick: () => setPopup({ tipo: 'cancelar', evolucao: e }) },
            ]}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-neutral-200 bg-white p-3 sm:p-4">
        <h3 className="mb-3 text-base font-semibold text-neutral-900">Evolução clínica</h3>
        <div className="grid gap-3">
          <div className="sm:max-w-xs">
            <label className="mb-1.5 block text-xs font-medium text-neutral-500">Data do atendimento <span className="text-red-500">*</span></label>
            <CampoData disabled={salvando} value={rascunho.data} onChange={(v) => setRascunho({ ...rascunho, data: v })} />
            {noFuturo && <p role="alert" className="mt-1 text-xs text-red-600">A data do atendimento não pode ser depois de hoje.</p>}
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-neutral-500">Relato</label>
            {/* max-sm:text-base: com menos de 16px o iPhone dá zoom na página ao focar o campo. */}
            <textarea rows={4} readOnly={salvando} placeholder="O que foi feito, conduta e próximos passos." value={rascunho.texto} onChange={(e) => setRascunho({ ...rascunho, texto: e.target.value })} className="w-full resize-none rounded-md border border-neutral-200 bg-white p-3 text-sm text-neutral-900 outline-none focus:border-neutral-900 max-sm:text-base" />
          </div>
          {/* Celular: o botão ocupa a largura toda, com 44px. */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 break-words text-xs font-medium text-neutral-500">{quem}</p>
            <button type="button" onClick={registrar} disabled={salvando || semTexto(rascunho) || !dataServe} className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:w-auto">
              {salvando ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Registrar
            </button>
          </div>
          <p className="text-xs text-neutral-400">Depois de registrada, a evolução não muda: dá para complementar ou cancelar, com o motivo.</p>
        </div>
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-neutral-900">Registros anteriores ({originais.length})</h3>
          {evolucoes.length > 0 && (
            <button type="button" onClick={imprimirProntuario} className="inline-flex h-10 items-center gap-1.5 rounded-md border border-neutral-200 px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50 sm:h-8 sm:px-2.5"><Printer size={12} /> PDF</button>
          )}
        </div>
        {originais.length === 0 ? (
          <p className="py-6 text-center text-sm text-neutral-400">Nenhuma evolução registrada.</p>
        ) : (
          <div className="divide-y divide-neutral-100">
            {originais.map((e) => <div key={e.id}>{registro(e, false)}{complementosDe(e.id).map((c) => registro(c, true))}</div>)}
          </div>
        )}
      </section>

      {popup && (
        <ModalMotivo
          titulo={popup.tipo === 'complementar' ? 'Complementar evolução' : popup.evolucao.complemento_de ? 'Cancelar complemento' : 'Cancelar evolução'}
          assunto={[formatarDia(popup.evolucao.data), popup.evolucao.profissional].filter(Boolean).join(' · ')}
          explicacao={popup.tipo === 'complementar'
            ? 'O texto original não muda. O complemento entra embaixo dele, com seu nome e a data de hoje.'
            : 'O registro continua no prontuário, riscado, com seu nome e o motivo. Não dá para desfazer.'}
          exemplo={popup.tipo === 'complementar' ? 'O que faltou dizer.' : 'Ex.: registrada no paciente errado.'}
          rotulo={popup.tipo === 'complementar' ? 'Complemento' : 'Motivo'}
          maximo={popup.tipo === 'complementar' ? 4000 : 500}
          confirmar={popup.tipo === 'complementar' ? 'Registrar complemento' : popup.evolucao.complemento_de ? 'Cancelar complemento' : 'Cancelar evolução'}
          falha="Não foi possível gravar agora. Confira a internet e tente de novo."
          onConfirmar={(texto) => acompanharGravacao(`registro:${id}`, () => confirmarPopup(texto))}
          onFalhou={aoMudarFora}
          onClose={() => setPopup(null)}
        />
      )}
    </div>
  );
}
