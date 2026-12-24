'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Loader2, Save, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import Switch from '@/components/ui/Switch';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import {
  cnpjValido,
  formatarData,
  limparCnpj,
  mascaraCnpj,
  mensagemDeErro,
  type DadosRedeSaaS,
  type RedeComercialSaaS,
} from '@/lib/saas';
import { mascaraTelefone } from '@/lib/mascaras';
import { ErroInline, SucessoInline } from './Feedback';
import { useFormularioDoBanco } from './formulario';

type Props = {
  rede: RedeComercialSaaS;
  possuiClinicas: boolean;
  onSalvo: () => Promise<void>;
  onExcluir: () => Promise<void>;
};

type FormRede = {
  nome: string;
  ativa: boolean;
  cnpj: string;
  contatoNome: string;
  contatoEmail: string;
  contatoTelefone: string;
  observacao: string;
};

const CAMPO =
  'h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900 disabled:bg-neutral-50';
const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';
const TITULO = 'text-base font-semibold text-neutral-900';

function formularioDe(rede: RedeComercialSaaS): FormRede {
  return {
    nome: rede.nome ?? '',
    ativa: rede.ativa !== false,
    cnpj: mascaraCnpj(rede.cnpj ?? ''),
    contatoNome: rede.contato_nome ?? '',
    contatoEmail: rede.contato_email ?? '',
    contatoTelefone: rede.contato_telefone ?? '',
    observacao: rede.observacao ?? '',
  };
}

const texto = (valor: string) => valor.trim() || null;

/** Só o que a pessoa mexeu: o resto pode ter sido mudado por outro dono enquanto esta tela estava aberta. */
function mudancas(form: FormRede, inicial: FormRede): DadosRedeSaaS {
  const dados: DadosRedeSaaS = {};
  const mudou = (campo: Exclude<keyof FormRede, 'ativa'>) => texto(form[campo]) !== texto(inicial[campo]);
  if (mudou('nome')) dados.nome = form.nome.trim();
  if (form.ativa !== inicial.ativa) dados.ativa = form.ativa;
  if (mudou('cnpj')) dados.cnpj = texto(form.cnpj);
  if (mudou('contatoNome')) dados.contato_nome = texto(form.contatoNome);
  if (mudou('contatoEmail')) dados.contato_email = texto(form.contatoEmail);
  if (mudou('contatoTelefone')) dados.contato_telefone = texto(form.contatoTelefone);
  if (mudou('observacao')) dados.observacao = texto(form.observacao);
  return dados;
}

/** Aba Cadastro da clínica: nome, situação, contato, CNPJ e observação. Plano e valor ficam em Cobrança. */
export default function RedeVisaoGeral({ rede, possuiClinicas, onSalvo, onExcluir }: Props) {
  const { showConfirm } = useCustomAlert();
  const { form, setForm, inicial } = useFormularioDoBanco(useMemo(() => formularioDe(rede), [rede]));
  const [salvando, setSalvando] = useState(false);
  const [excluindo, setExcluindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);

  useEffect(() => {
    if (!sucesso) return;
    const timer = window.setTimeout(() => setSucesso(null), 4000);
    return () => window.clearTimeout(timer);
  }, [sucesso]);

  const dados = mudancas(form, inicial);
  const mudou = Object.keys(dados).length > 0;

  function atualizar<C extends keyof FormRede>(campo: C, valor: FormRede[C]) {
    setForm((atual) => ({ ...atual, [campo]: valor }));
    setSucesso(null);
    setErro(null);
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (salvando || !mudou) return;
    setErro(null);
    setSucesso(null);

    if (!form.nome.trim()) {
      setErro('Informe o nome da clínica.');
      return;
    }
    if (dados.contato_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(dados.contato_email)) {
      setErro('Informe um e-mail de contato válido.');
      return;
    }
    // Só o CNPJ que está sendo mudado é conferido: um antigo errado não impede de salvar o resto.
    if (dados.cnpj && !cnpjValido(dados.cnpj)) {
      setErro(limparCnpj(dados.cnpj).length < 14 ? 'O CNPJ está incompleto.' : 'O CNPJ não confere. Veja se algum número foi trocado.');
      return;
    }
    if (dados.ativa === false) {
      const ok = await showConfirm('A equipe entra e lê, mas não grava nada até a clínica ser ligada de novo. Nada é apagado.', {
        title: 'Desligar a clínica?', confirmLabel: 'Desligar', cancelLabel: 'Voltar', type: 'warning',
      });
      if (!ok) return;
    }

    setSalvando(true);
    try {
      const { error } = await supabase.rpc('saas_rede_salvar', { p_id: rede.id, p_dados: dados });
      if (error) throw error;
      await onSalvo();
      setSucesso('Cadastro salvo.');
    } catch (falha) {
      setErro(mensagemDeErro(falha, 'Não foi possível salvar o cadastro.'));
    } finally {
      setSalvando(false);
    }
  }

  async function apagar() {
    setErro(null);
    setExcluindo(true);
    try {
      await onExcluir();
    } catch (falha) {
      setErro(mensagemDeErro(falha, 'Não foi possível apagar a clínica.'));
    } finally {
      setExcluindo(false);
    }
  }

  return (
    <form onSubmit={(event) => void salvar(event)} className="flex flex-col gap-3">
      <div>
        <h3 className={TITULO}>Cadastro</h3>
        <p className="mt-0.5 text-sm text-neutral-500">Cliente desde {formatarData(rede.created_at)}. Plano e valor ficam em Cobrança.</p>
      </div>

      <label className="block">
        <span className={ROTULO}>Nome da clínica <span className="text-red-500">*</span></span>
        <input value={form.nome} onChange={(event) => atualizar('nome', event.target.value)} className={CAMPO} maxLength={120} placeholder="Dente Top" required />
        <span className="mt-1 block text-xs text-neutral-400">É o nome deste painel e das faturas. O das unidades muda em Unidades e acessos.</span>
      </label>

      <Switch
        checked={form.ativa}
        onChange={(valor) => atualizar('ativa', valor)}
        disabled={salvando}
        className="w-full justify-between rounded-md border border-neutral-200 px-3 py-2.5"
      >
        <span className="min-w-0">
          <span className="block text-sm font-medium text-neutral-900">Clínica ativa</span>
          <span className="mt-0.5 block text-xs text-neutral-500">
            Desligada, a clínica fica em modo de consulta: a equipe entra e lê, mas nada é gravado. Nada é apagado.
          </span>
        </span>
      </Switch>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block">
          <span className={ROTULO}>Nome do contato</span>
          <input value={form.contatoNome} onChange={(event) => atualizar('contatoNome', event.target.value)} className={CAMPO} placeholder="Mariana Souza" />
        </label>
        <label className="block">
          <span className={ROTULO}>Telefone do contato</span>
          <input value={form.contatoTelefone} onChange={(event) => atualizar('contatoTelefone', mascaraTelefone(event.target.value))} className={CAMPO} placeholder="(11) 99999-0000" inputMode="tel" />
        </label>
        <label className="block">
          <span className={ROTULO}>E-mail do contato</span>
          <input type="email" value={form.contatoEmail} onChange={(event) => atualizar('contatoEmail', event.target.value)} className={CAMPO} placeholder="financeiro@clinica.com" autoComplete="off" />
          <span className="mt-1 block text-xs text-neutral-400">É para onde vão as faturas, junto com quem administra a clínica.</span>
        </label>
        <label className="block">
          <span className={ROTULO}>CNPJ</span>
          <input value={form.cnpj} onChange={(event) => atualizar('cnpj', mascaraCnpj(event.target.value))} className={CAMPO} placeholder="00.000.000/0000-00" autoComplete="off" />
        </label>
      </div>

      <label className="block">
        <span className={ROTULO}>Observações internas</span>
        <textarea
          value={form.observacao}
          onChange={(event) => atualizar('observacao', event.target.value)}
          rows={3}
          className="w-full resize-y rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
          placeholder="Só os donos da plataforma leem"
        />
      </label>

      <SucessoInline mensagem={sucesso} />
      <ErroInline mensagem={erro} />

      <div className="flex justify-end">
        <button type="submit" disabled={salvando || !mudou} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50">
          {salvando ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          {salvando ? 'Salvando...' : 'Salvar cadastro'}
        </button>
      </div>

      {!possuiClinicas && (
        <div className="rounded-md border border-rose-200 bg-rose-50/40 p-3">
          <p className="text-sm font-medium text-neutral-900">Apagar clínica</p>
          <p className="mt-0.5 text-xs leading-relaxed text-neutral-500">Ela não tem nenhuma unidade. O cadastro e as faturas em aberto saem junto, sem volta.</p>
          <button type="button" onClick={() => void apagar()} disabled={excluindo || salvando} className="mt-2 inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-rose-200 bg-white px-3 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50">
            {excluindo ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
            {excluindo ? 'Apagando...' : 'Apagar clínica'}
          </button>
        </div>
      )}
    </form>
  );
}
