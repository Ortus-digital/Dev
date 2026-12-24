'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, Loader2, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { chamarApi } from '@/lib/apiAutenticada';
import { mesDaCompetencia } from '@/lib/assinaturas';
import { mascaraTelefone } from '@/lib/mascaras';
import { centavosParaDigitacao, digitarMoeda, digitosParaCentavos, formatarData, moeda, OPCOES_DIA_VENCIMENTO, PLANOS_SAAS, primeiraFatura } from '@/lib/saas';
import CustomSelect from '@/components/ui/CustomSelect';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import Modal from '@/components/ui/Modal';
import { ErroInline, SucessoInline } from './Feedback';
import { pagamentoPronto, SEM_PAGAMENTO_PRONTO } from './pagamentoPronto';

type Props = {
  open: boolean;
  onClose: () => void;
  /** A clínica nasceu: a lista atrás da janela já pode mostrar. */
  onNascida: () => void;
  onCriado: (rede: { id: string; nome: string }) => void;
};

type Cobranca = 'automatica' | 'manual' | 'sem_cobranca';
type Plano = { codigo: string; nome: string; valor_centavos: number; limite_unidades: number | null };

type Credenciais = {
  redeId: string;
  nome: string;
  email: string;
  senha: string;
  cobranca: string;
};

const CAMPO = 'h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900 disabled:bg-neutral-50';
const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';

const COBRANCAS: { id: Cobranca; titulo: string; texto: string }[] = [
  { id: 'automatica', titulo: 'Automática', texto: 'A fatura do mês nasce sozinha e vai por e-mail com o link de pagamento.' },
  { id: 'manual', titulo: 'Manual', texto: 'Você lança e dá baixa em cada fatura.' },
  { id: 'sem_cobranca', titulo: 'Não cobrar', texto: 'Clínica sem mensalidade. Fica marcada na lista.' },
];

export default function ModalNovoCliente({ open, onClose, onNascida, onCriado }: Props) {
  const { showConfirm } = useCustomAlert();
  const [nome, setNome] = useState('');
  const [filial, setFilial] = useState('');
  const [dentista, setDentista] = useState('');
  const [email, setEmail] = useState('');
  const [telefone, setTelefone] = useState('');
  const [planos, setPlanos] = useState<Plano[]>([]);
  const [plano, setPlano] = useState('');
  const [cobranca, setCobranca] = useState<Cobranca | null>(null);
  const [valor, setValor] = useState('');
  const [dia, setDia] = useState('10');
  const [semPagamento, setSemPagamento] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [credenciais, setCredenciais] = useState<Credenciais | null>(null);
  const [copiado, setCopiado] = useState(false);
  const precoDoPlano = useRef('');
  /** A automática cobra já o mês corrente, até dez dias depois do vencimento: quem cria sabe disso antes. */
  const primeira = primeiraFatura([], Number(dia));

  useEffect(() => {
    if (!open) return;
    setNome('');
    setFilial('');
    setDentista('');
    setEmail('');
    setTelefone('');
    setPlano('');
    setCobranca(null);
    setValor('');
    precoDoPlano.current = '';
    setDia('10');
    setSalvando(false);
    setErro(null);
    setCredenciais(null);
    setCopiado(false);

    let vivo = true;
    void supabase.from('planos_saas').select('codigo, nome, valor_centavos, limite_unidades').eq('ativo', true).order('ordem').then(({ data, error }) => {
      if (!vivo) return;
      // Sem a leitura do catálogo a janela continua servindo: só não sugere o preço.
      setPlanos(!error && data?.length ? (data as Plano[]) : PLANOS_SAAS.map((p) => ({ codigo: p.value, nome: p.label, valor_centavos: 0, limite_unidades: null })));
    });
    void pagamentoPronto().then((pronto) => { if (vivo) setSemPagamento(pronto === false); });
    return () => { vivo = false; };
  }, [open]);

  function escolherPlano(codigo: string) {
    setPlano(codigo);
    setErro(null);
    const preco = planos.find((p) => p.codigo === codigo)?.valor_centavos ?? 0;
    const sugestao = preco > 0 ? centavosParaDigitacao(preco) : '';
    // Valor que a pessoa digitou não é trocado pelo do catálogo.
    if (!valor || valor === precoDoPlano.current) setValor(sugestao);
    precoDoPlano.current = sugestao;
  }

  /** A senha aparece uma vez só: sem copiar, pergunta antes de fechar. */
  async function podeSair(): Promise<boolean> {
    if (!credenciais || copiado) return true;
    return showConfirm('A senha temporária não aparece de novo. Você já anotou?', {
      title: 'Fechar sem copiar a senha?', confirmLabel: 'Já anotei', cancelLabel: 'Voltar', type: 'warning',
    });
  }

  async function fechar() {
    if (salvando || !(await podeSair())) return;
    onClose();
  }

  async function criar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (salvando) return;
    setErro(null);
    const nomeClinica = nome.trim();
    const nomeFilial = filial.trim();
    const nomeDentista = dentista.trim();
    const emailDentista = email.trim().toLowerCase();
    const centavos = cobranca === 'sem_cobranca' ? 0 : digitosParaCentavos(valor);
    const escolhido = planos.find((p) => p.codigo === plano);
    if (!nomeClinica || !nomeDentista || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailDentista)) {
      setErro('Informe o nome da clínica, o nome do dentista e um e-mail válido.');
      return;
    }
    if (!plano) {
      setErro('Escolha o plano.');
      return;
    }
    if (nomeFilial && escolhido?.limite_unidades === 1) {
      setErro(`O plano ${escolhido.nome} tem uma unidade só. Escolha outro plano ou deixe a filial vazia.`);
      return;
    }
    if (!cobranca) {
      setErro('Escolha como esta clínica será cobrada.');
      return;
    }
    if (cobranca !== 'sem_cobranca' && centavos <= 0) {
      setErro('Informe o valor mensal.');
      return;
    }
    setSalvando(true);
    const r = await chamarApi<{ rede_id?: string; email?: string; senha_temporaria?: string }>('/api/super-admin/criar-cliente', {
      metodo: 'POST',
      corpo: {
        nomeRede: nomeClinica,
        nomeFilial: nomeFilial || null,
        nomeDono: nomeDentista,
        emailDono: emailDentista,
        telefone,
        plano,
        cobranca,
        valorCentavos: centavos,
        diaVencimento: Number(dia),
      },
    });
    setSalvando(false);
    if (!r.ok || !r.dados.rede_id) {
      // Status 0: a resposta se perdeu no caminho, e a clínica pode ter nascido.
      setErro(r.status === 0
        ? 'A resposta do servidor não chegou. Antes de tentar de novo, feche e veja se a clínica já está na lista.'
        : r.dados.error || 'Não foi possível criar a clínica.');
      if (r.status === 0) onNascida();
      return;
    }
    setCredenciais({
      redeId: r.dados.rede_id,
      nome: nomeClinica,
      email: r.dados.email || emailDentista,
      senha: r.dados.senha_temporaria || '',
      cobranca: cobranca === 'sem_cobranca'
        ? 'Esta clínica não será cobrada.'
        : `Cobrança ${cobranca === 'automatica' ? 'automática' : 'manual'}: ${moeda(centavos)} por mês, vencimento dia ${dia}.${
          cobranca === 'automatica' && primeira ? ` A primeira fatura é a de ${mesDaCompetencia(primeira.competencia)} e vence em ${formatarData(primeira.vencimento)}.` : ''}`,
    });
    onNascida();
  }

  async function copiarSenha() {
    if (!credenciais?.senha) return;
    try {
      await navigator.clipboard.writeText(credenciais.senha);
      setCopiado(true);
    } catch {
      setCopiado(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => void fechar()}
      // Depois de criada não há o que perder nos campos; quem protege a senha é o `podeSair`.
      perguntarAoFechar={credenciais || salvando ? false : undefined}
      maxWidth="md"
      hideCloseButton
      panelClassName="rounded-xl border border-neutral-200 bg-white"
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-neutral-900">Nova clínica</h2>
          <p className="mt-0.5 text-sm text-neutral-500">A clínica raiz, o login do dentista e a cobrança.</p>
        </div>
        <button
          type="button"
          onClick={() => void fechar()}
          aria-label="Fechar"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900"
        >
          <X size={16} />
        </button>
      </div>

      {credenciais ? (
        <div className="min-h-0 overflow-y-auto px-4 py-3 sm:px-5">
          <SucessoInline mensagem={`${credenciais.nome} foi criada.`} />
          <p className="mt-3 text-sm text-neutral-600">{credenciais.cobranca}</p>
          <p className="mt-2 text-sm text-neutral-600">
            Entregue esta senha ao dentista. No primeiro acesso o Ortus pede para trocá-la.
          </p>
          <dl className="mt-3 grid gap-2">
            <div>
              <dt className={ROTULO}>E-mail</dt>
              <dd className="truncate text-sm text-neutral-900">{credenciais.email}</dd>
            </div>
            <div>
              <dt className={ROTULO}>Senha temporária</dt>
              <dd className="flex items-center gap-2">
                <span className="font-mono text-sm text-neutral-900">{credenciais.senha}</span>
                <button
                  type="button"
                  onClick={() => void copiarSenha()}
                  className="inline-flex h-10 items-center gap-1.5 rounded-md border border-neutral-200 px-3 text-sm text-neutral-700 hover:bg-neutral-50"
                >
                  {copiado ? <Check size={14} /> : <Copy size={14} />}
                  {copiado ? 'Copiada' : 'Copiar'}
                </button>
              </dd>
            </div>
          </dl>
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={() => void podeSair().then((sai) => { if (sai) onCriado({ id: credenciais.redeId, nome: credenciais.nome }); })}
              className="inline-flex h-10 items-center justify-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800"
            >
              Abrir clínica
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={(event) => void criar(event)} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block">
                <span className={ROTULO}>Nome da clínica <span className="text-red-500">*</span></span>
                <input value={nome} onChange={(event) => setNome(event.target.value)} className={CAMPO} maxLength={120} placeholder="Dente Top" required />
              </label>
              <label className="block">
                <span className={ROTULO}>Filial</span>
                <input value={filial} onChange={(event) => setFilial(event.target.value)} className={CAMPO} maxLength={120} placeholder="Deixe vazio para só a clínica" />
              </label>
              <label className="block">
                <span className={ROTULO}>Nome do dentista <span className="text-red-500">*</span></span>
                <input value={dentista} onChange={(event) => setDentista(event.target.value)} className={CAMPO} maxLength={120} placeholder="Dra. Ana Souza" required />
              </label>
              <label className="block">
                <span className={ROTULO}>E-mail <span className="text-red-500">*</span></span>
                <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} className={CAMPO} placeholder="ana@clinica.com" autoComplete="off" required />
              </label>
              <label className="block">
                <span className={ROTULO}>Telefone</span>
                <input value={telefone} onChange={(event) => setTelefone(mascaraTelefone(event.target.value))} className={CAMPO} placeholder="(11) 99999-0000" inputMode="tel" />
              </label>
              <div>
                <span className={ROTULO}>Plano <span className="text-red-500">*</span></span>
                <CustomSelect value={plano} onChange={escolherPlano} options={planos.map((p) => ({ value: p.codigo, label: p.nome }))} placeholder="Escolha o plano" triggerClassName="!h-10 !rounded-md" size="md" />
              </div>
            </div>

            <fieldset className="mt-3">
              <legend className={ROTULO}>Como cobrar <span className="text-red-500">*</span></legend>
              <div className="flex flex-col gap-1.5">
                {COBRANCAS.map((opcao) => (
                  <label key={opcao.id} className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 ${cobranca === opcao.id ? 'border-neutral-900 bg-neutral-50' : 'border-neutral-200 hover:bg-neutral-50'}`}>
                    <input
                      type="radio"
                      name="como-cobrar"
                      checked={cobranca === opcao.id}
                      onChange={() => { setCobranca(opcao.id); setErro(null); }}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-neutral-900"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-neutral-900">{opcao.titulo}</span>
                      <span className="block text-xs text-neutral-500">{opcao.texto}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {cobranca && cobranca !== 'sem_cobranca' && (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className={ROTULO}>Valor mensal <span className="text-red-500">*</span></span>
                  <span className="relative block">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-neutral-400">R$</span>
                    <input value={valor} onChange={(event) => setValor(digitarMoeda(event.target.value))} inputMode="numeric" className={`${CAMPO} pl-9 tabular-nums`} placeholder="0,00" />
                  </span>
                </label>
                <div>
                  <span className={ROTULO}>Vencimento</span>
                  <CustomSelect value={dia} onChange={setDia} options={OPCOES_DIA_VENCIMENTO} placeholder="Dia" triggerClassName="!h-10 !rounded-md" size="md" />
                </div>
              </div>
            )}
            {cobranca === 'automatica' && primeira && (
              <p className="mt-2 text-xs leading-relaxed text-neutral-600">
                A primeira fatura é a de {mesDaCompetencia(primeira.competencia)} e vence em {formatarData(primeira.vencimento)}. Se esse mês já foi pago, escolha Manual, lance a fatura dele como paga em Cobrança e só depois ligue a automática.
              </p>
            )}
            {cobranca === 'automatica' && semPagamento && (
              <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">{SEM_PAGAMENTO_PRONTO}</p>
            )}
            <ErroInline mensagem={erro} className="mt-3" />
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-black/5 px-4 py-3 sm:px-5">
            <button type="button" onClick={() => void fechar()} className="inline-flex h-10 shrink-0 items-center justify-center rounded-md px-3 text-sm text-neutral-600 hover:bg-neutral-50">
              Cancelar
            </button>
            <button type="submit" disabled={salvando} className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50">
              {salvando && <Loader2 size={15} className="animate-spin" />}
              {salvando ? 'Criando...' : 'Criar clínica'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
