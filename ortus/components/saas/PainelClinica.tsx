'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, Building2, Check, Copy, Loader2, Plus, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { chamarApi } from '@/lib/apiAutenticada';
import { PERMISSION_PRESETS, presetIdFromCargo } from '@/lib/permissionPresets';
import CustomSelect from '@/components/ui/CustomSelect';
import MenuPontos from '@/components/ui/MenuPontos';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import {
  administradoresDaRaiz,
  centavosParaDigitacao,
  destinatariosDaCobranca,
  digitarMoeda,
  digitosParaCentavos,
  formatarBytes,
  formatarData,
  mensagemDeErro,
  moeda,
  normalizarBusca,
  OPCOES_DIA_VENCIMENTO,
  percentualArmazenamento,
  PLANOS_SAAS,
  pluralizar,
  rotuloPlano,
  situacaoDaCobranca,
  soConvidado,
  unidadeRaiz,
  type ClinicaDaRedeSaaS,
  type DadosRedeSaaS,
  type ProfissionalDaRedeSaaS,
  type RedeDetalheSaaS,
  type RedeSaaS,
  type ResumoAssinaturaRedeSaaS,
} from '@/lib/saas';
import { ErroInline, SkeletonBloco, SucessoInline } from './Feedback';
import { useFormularioDoBanco } from './formulario';
import ModalClinica from './ModalClinica';
import MoverUnidade, { type UnidadeMovida } from './MoverUnidade';
import RedeAssinatura from './RedeAssinatura';
import RedeFaturas from './RedeFaturas';
import RedeVisaoGeral from './RedeVisaoGeral';

export type AbaClinica = 'unidades' | 'cobranca' | 'cadastro';

const ABAS_CLINICA: { id: AbaClinica; label: string }[] = [
  { id: 'unidades', label: 'Unidades e acessos' },
  { id: 'cobranca', label: 'Cobrança' },
  { id: 'cadastro', label: 'Cadastro' },
];

type Props = {
  redeId: string | null;
  detalhe: RedeDetalheSaaS | null;
  estado: ResumoAssinaturaRedeSaaS | null;
  /** Todas as clínicas do painel: são os destinos de uma unidade que muda de clínica. */
  redes: RedeSaaS[];
  aba: AbaClinica;
  onAba: (aba: AbaClinica) => void;
  carregando: boolean;
  erro: string | null;
  modo: 'inline' | 'tela';
  onFechar: () => void;
  onAtualizar: () => Promise<void>;
  onTentarNovamente: () => void;
  onUnidadeMovida: (unidade: string, destino: UnidadeMovida) => Promise<void>;
  onExcluir: () => Promise<void>;
};

const CAMPO = 'h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900 disabled:bg-neutral-50';
const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';
const TITULO = 'text-base font-semibold text-neutral-900';

/**
 * Define em quais unidades desta clínica a pessoa entra: tudo numa transação, conferido e
 * auditado pelo banco. As unidades novas ganham os módulos do cargo; as que saíram perdem os delas.
 */
async function definirAcesso(pessoa: Pick<ProfissionalDaRedeSaaS, 'id' | 'cargo'>, redeId: string, clinicas: number[]) {
  const modulos = PERMISSION_PRESETS.find((p) => p.id === presetIdFromCargo(pessoa.cargo))?.modulos ?? [];
  const { error } = await supabase.rpc('saas_acesso_definir', {
    p_profissional: pessoa.id, p_rede: redeId, p_clinicas: clinicas, p_modulos: modulos,
  });
  if (error) throw error;
}

/** Como a clínica está agora: a tela pode estar aberta há tempo, e gravar por ela desfaria uma mudança de acesso. */
async function lerDetalhe(redeId: string): Promise<RedeDetalheSaaS> {
  const { data, error } = await supabase.rpc('saas_rede_detalhe', { p_rede: redeId });
  if (error) throw error;
  return data as unknown as RedeDetalheSaaS;
}

/** Em quais unidades desta clínica a pessoa entra. O mesmo vínculo pode estar gravado duas vezes. */
const unidadesDe = (pessoa?: ProfissionalDaRedeSaaS) => [...new Set((pessoa?.clinicas_rede ?? []).map((c) => c.id))];

function mesmosIds(a: number[], b: number[]) {
  if (a.length !== b.length) return false;
  const conjunto = new Set(a);
  return b.every((id) => conjunto.has(id));
}

export default function PainelClinica({
  redeId,
  detalhe,
  estado,
  redes,
  aba,
  onAba,
  carregando,
  erro,
  modo,
  onFechar,
  onAtualizar,
  onTentarNovamente,
  onUnidadeMovida,
  onExcluir,
}: Props) {
  if (!redeId) {
    if (modo === 'tela') return null;
    return (
      <div className="flex min-h-[16rem] flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-300 bg-white/70 px-6 py-8 text-center lg:min-h-0">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#f3f4f1] text-neutral-500">
          <Building2 size={20} />
        </span>
        <p className="mt-3 text-sm font-medium text-neutral-900">Selecione uma clínica</p>
        <p className="mt-1 max-w-xs text-sm text-neutral-500">Abra uma clínica para criar filial, login e cuidar da assinatura.</p>
      </div>
    );
  }

  // O mesmo nome da lista ao lado.
  const nome = detalhe?.rede.nome || 'Clínica';
  const cobranca = detalhe ? situacaoDaCobranca(detalhe.rede, estado) : null;

  return (
    <div className={`flex min-h-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white ${modo === 'tela' ? 'h-full' : 'flex-1'}`}>
      <div className="flex shrink-0 items-center gap-1 border-b border-black/5 px-2 py-2 sm:px-3">
        {modo === 'tela' && (
          <button type="button" onClick={onFechar} aria-label="Voltar para a lista" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100">
            <ArrowLeft size={18} />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="min-w-0 max-w-full truncate text-base font-semibold text-neutral-900">{nome}</h2>
            {cobranca && (
              <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${cobranca.chip}`}>
                <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${cobranca.ponto}`} />
                {cobranca.rotulo}
              </span>
            )}
          </div>
          {detalhe && (
            <p className="truncate text-xs text-neutral-500">
              {rotuloPlano(detalhe.rede.plano)} · {moeda(detalhe.rede.valor_mensal_centavos)}/mês
            </p>
          )}
        </div>
        {modo === 'inline' && (
          <button type="button" onClick={onFechar} aria-label="Fechar clínica" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900">
            <X size={16} />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4">
        {!detalhe ? (
          carregando ? (
            <div className="flex flex-col gap-2" aria-busy="true" aria-label="Carregando clínica">
              <SkeletonBloco className="h-24 w-full" />
              <SkeletonBloco className="h-24 w-full" />
              <SkeletonBloco className="h-24 w-full" />
            </div>
          ) : (
            <div className="flex flex-col items-center px-4 py-8 text-center">
              <AlertTriangle size={18} className="text-rose-600" />
              <p className="mt-2 text-sm font-medium text-neutral-900">Não foi possível abrir esta clínica</p>
              <p className="mt-1 text-sm text-neutral-500">{erro || 'Tente de novo.'}</p>
              <button type="button" onClick={onTentarNovamente} className="mt-3 inline-flex h-10 items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white">
                Tentar novamente
              </button>
            </div>
          )
        ) : (
          <>
            {/* Os dados que já estavam na tela continuam; o aviso diz que a última leitura falhou. */}
            <ErroInline mensagem={erro} className="mb-3" />
            <Conteudo key={redeId} redeId={redeId} detalhe={detalhe} estado={estado} redes={redes} aba={aba} onAba={onAba} onAtualizar={onAtualizar} onUnidadeMovida={onUnidadeMovida} onExcluir={onExcluir} />
          </>
        )}
      </div>
    </div>
  );
}

function Conteudo({
  redeId,
  detalhe,
  estado,
  redes,
  aba,
  onAba,
  onAtualizar,
  onUnidadeMovida,
  onExcluir,
}: {
  redeId: string;
  detalhe: RedeDetalheSaaS;
  estado: ResumoAssinaturaRedeSaaS | null;
} & Pick<Props, 'redes' | 'aba' | 'onAba' | 'onAtualizar' | 'onUnidadeMovida' | 'onExcluir'>) {
  // Aba já aberta continua montada: ir a Cobrança e voltar não apaga o que estava sendo preenchido.
  const [vistas, setVistas] = useState<AbaClinica[]>([aba]);
  useEffect(() => {
    setVistas((atual) => (atual.includes(aba) ? atual : [...atual, aba]));
  }, [aba]);
  const montada = (id: AbaClinica) => id === aba || vistas.includes(id);

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Seções da clínica" className="-mx-1 flex gap-1 overflow-x-auto px-1">
        {ABAS_CLINICA.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={aba === item.id}
            onClick={() => onAba(item.id)}
            className={`inline-flex h-10 shrink-0 items-center rounded-full px-4 text-sm font-medium ${
              aba === item.id ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {montada('unidades') && (
        <div hidden={aba !== 'unidades'} className="space-y-5">
          <Filiais redeId={redeId} detalhe={detalhe} redes={redes} onAtualizar={onAtualizar} onUnidadeMovida={onUnidadeMovida} />
          <Acessos redeId={redeId} detalhe={detalhe} onAtualizar={onAtualizar} />
        </div>
      )}
      {montada('cobranca') && (
        <div hidden={aba !== 'cobranca'} className="space-y-5">
          <PlanoEValor redeId={redeId} detalhe={detalhe} estado={estado} onAtualizar={onAtualizar} />
          <RedeAssinatura redeId={redeId} sinal={detalhe} destinatarios={destinatariosDaCobranca(detalhe)} onAtualizar={onAtualizar} />
          <RedeFaturas rede={detalhe.rede} faturas={detalhe.faturas} cobrancaAutomatica={estado?.cobranca_automatica} onAtualizar={onAtualizar} />
        </div>
      )}
      {montada('cadastro') && (
        <div hidden={aba !== 'cadastro'}>
          <RedeVisaoGeral rede={detalhe.rede} possuiClinicas={detalhe.clinicas.length > 0} onSalvo={onAtualizar} onExcluir={onExcluir} />
        </div>
      )}
    </div>
  );
}

function Filiais({ redeId, detalhe, redes, onAtualizar, onUnidadeMovida }: { redeId: string; detalhe: RedeDetalheSaaS } & Pick<Props, 'redes' | 'onAtualizar' | 'onUnidadeMovida'>) {
  const { showConfirm, showAlert } = useCustomAlert();
  const [nome, setNome] = useState('');
  const [pendente, setPendente] = useState<string | null>(null);
  const [editando, setEditando] = useState<number | null>(null);
  const [nomeEdicao, setNomeEdicao] = useState('');
  const [ocultas, setOcultas] = useState<number[]>([]);
  // A unidade fica guardada depois de fechar: a janela ainda está na tela enquanto some.
  const [detalhes, setDetalhes] = useState<{ aberta: boolean; clinica: ClinicaDaRedeSaaS | null }>({ aberta: false, clinica: null });
  const [movendo, setMovendo] = useState<ClinicaDaRedeSaaS | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const clinicas = detalhe.clinicas.filter((c) => !ocultas.includes(c.id));
  const raizId = unidadeRaiz(detalhe.clinicas)?.id;

  async function adicionar() {
    const limpo = nome.trim();
    if (ocupado) return;
    if (!limpo) {
      setErro('Informe o nome da filial.');
      return;
    }
    setErro(null);
    setNome('');
    setPendente(limpo);
    setOcupado(true);
    try {
      const { data, error } = await supabase.rpc('saas_clinica_salvar', {
        p_id: null,
        p_rede: redeId,
        p_dados: { nome: limpo },
      });
      if (error) throw error;
      const novoId = Number((data as { id?: number } | null)?.id);

      // Quem administra a raiz passa a entrar na filial nova. Se a leitura falhar, a filial já existe: o aviso diz o que falta.
      const atual = await lerDetalhe(redeId).catch(() => null);
      const entraram: string[] = [];
      const faltaram: string[] = [];
      if (atual && Number.isInteger(novoId) && novoId > 0) {
        for (const admin of administradoresDaRaiz(atual)) {
          try {
            await definirAcesso(admin, redeId, [...unidadesDe(admin), novoId]);
            entraram.push(admin.nome);
          } catch {
            faltaram.push(admin.nome);
          }
        }
      }
      setPendente(null);
      await onAtualizar();
      const completo = atual !== null && faltaram.length === 0;
      void showAlert(
        !completo
          ? `A filial "${limpo}" foi criada, mas ${faltaram.length ? `${faltaram.join(', ')} ainda não entra nela` : 'não deu para liberar quem administra'}. Marque a filial em Acessos.`
          : entraram.length
            ? `A filial "${limpo}" foi criada. Já entra nela: ${entraram.join(', ')}.`
            : `A filial "${limpo}" foi criada. Ninguém entra nela ainda: marque a filial em Acessos.`,
        { title: 'Filial criada', type: completo ? 'success' : 'warning' },
      );
    } catch (falha) {
      setNome(limpo);
      setPendente(null);
      setErro(mensagemDeErro(falha, 'Não foi possível criar a filial.'));
    } finally {
      setOcupado(false);
    }
  }

  async function renomear(clinica: ClinicaDaRedeSaaS, matriz: boolean) {
    const limpo = nomeEdicao.trim();
    if (ocupado) return;
    if (!limpo) {
      setErro('Informe o nome.');
      return;
    }
    // A raiz e a clínica nascem com o mesmo nome e mudam juntas. Se alguém já deu outro à clínica, ele fica.
    const juntas = matriz && normalizarBusca(clinica.nome) === normalizarBusca(detalhe.rede.nome);
    setErro(null);
    setOcupado(true);
    try {
      const { error } = await supabase.rpc('saas_clinica_salvar', {
        p_id: clinica.id,
        p_rede: redeId,
        p_dados: { nome: limpo },
      });
      if (error) throw error;
      setEditando(null);
      if (juntas) {
        const { error: redeErr } = await supabase.rpc('saas_rede_salvar', { p_id: redeId, p_dados: { nome: limpo } });
        if (redeErr) {
          setErro('A unidade mudou de nome, mas o nome da clínica neste painel não. Mude em Cadastro.');
          await onAtualizar();
          return;
        }
      }
      await onAtualizar();
      void showAlert(matriz && !juntas ? 'Nome da unidade atualizado. O da clínica muda em Cadastro.' : 'Nome atualizado.', { title: 'Salvo', type: 'success' });
    } catch (falha) {
      setErro(mensagemDeErro(falha, 'Não foi possível renomear.'));
    } finally {
      setOcupado(false);
    }
  }

  async function apagar(clinica: ClinicaDaRedeSaaS) {
    setErro(null);
    if (clinica.pacientes > 0) {
      void showAlert(
        `A filial "${clinica.nome}" tem ${pluralizar(clinica.pacientes, 'paciente', 'pacientes')} no cadastro. Apagar levaria os prontuários junto, então ela não pode ser apagada. Se ela saiu desta clínica, use Mover.`,
        { title: 'Filial com pacientes', type: 'warning' },
      );
      return;
    }
    const ok = await showConfirm(`Apagar a filial "${clinica.nome}"? As tarefas, os ajustes e os acessos dela saem junto. Não dá para desfazer.`, {
      title: 'Apagar filial',
      confirmLabel: 'Apagar',
      cancelLabel: 'Cancelar',
      type: 'warning',
    });
    if (!ok) return;
    setOcultas((atual) => [...atual, clinica.id]);
    const { error } = await supabase.rpc('saas_clinica_excluir', { p_id: clinica.id });
    if (error) {
      setOcultas((atual) => atual.filter((item) => item !== clinica.id));
      setErro(mensagemDeErro(error, 'Não foi possível apagar a filial.'));
      return;
    }
    await onAtualizar();
    void showAlert(`A filial "${clinica.nome}" foi apagada.`, { title: 'Filial apagada', type: 'success' });
  }

  function mover(clinica: ClinicaDaRedeSaaS) {
    setErro(null);
    if (clinica.id === raizId && detalhe.clinicas.length > 1) {
      void showAlert('Esta é a raiz e ainda tem filiais. Mova ou apague as filiais antes.', { title: 'Mover a raiz', type: 'warning' });
      return;
    }
    setMovendo(clinica);
  }

  return (
    <section>
      <h3 className={TITULO}>Filiais</h3>
      <p className="mt-0.5 text-sm text-neutral-500">A raiz é a clínica principal. As outras unidades nascem aqui.</p>
      <ul className="mt-2 flex flex-col gap-1.5">
        {clinicas.length === 0 && !pendente && <li className="text-sm text-neutral-500">Nenhuma unidade. Adicione uma ou, se a clínica acabou, apague em Cadastro.</li>}
        {clinicas.map((clinica) => {
          const matriz = clinica.id === raizId;
          const aberto = editando === clinica.id;
          const uso = percentualArmazenamento(clinica.armazenamento_bytes, clinica.limite_armazenamento_mb);
          return (
            <li key={clinica.id} className="flex items-center gap-2 rounded-md border border-neutral-200 px-3 py-2">
              {aberto ? (
                <input
                  value={nomeEdicao}
                  onChange={(event) => setNomeEdicao(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') void renomear(clinica, matriz); }}
                  className={`${CAMPO} min-w-0 flex-1`}
                  maxLength={120}
                  aria-label="Novo nome"
                  autoFocus
                />
              ) : (
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-neutral-900">{clinica.nome}</p>
                  <p className="text-xs text-neutral-500">
                    {matriz ? 'Raiz' : 'Filial'} · {pluralizar(clinica.pacientes, 'paciente', 'pacientes')} ·{' '}
                    <span className={uso !== null && uso >= 90 ? 'font-medium text-rose-600' : ''}>
                      {formatarBytes(clinica.armazenamento_bytes)}
                      {clinica.limite_armazenamento_mb ? ` de ${formatarBytes(clinica.limite_armazenamento_mb * 1024 * 1024)}` : ''}
                    </span>
                  </p>
                </div>
              )}
              {aberto ? (
                <>
                  <button type="button" disabled={ocupado} onClick={() => void renomear(clinica, matriz)} className="inline-flex h-10 shrink-0 items-center rounded-md bg-neutral-900 px-3 text-sm font-medium text-white disabled:opacity-50">
                    Salvar
                  </button>
                  <button type="button" disabled={ocupado} onClick={() => { setEditando(null); setErro(null); }} className="inline-flex h-10 shrink-0 items-center rounded-md px-2 text-sm text-neutral-600 hover:bg-neutral-50 disabled:opacity-50">
                    Cancelar
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => { setEditando(clinica.id); setNomeEdicao(clinica.nome); }}
                    className="inline-flex h-10 shrink-0 items-center rounded-md px-2 text-sm text-neutral-600 hover:bg-neutral-50"
                  >
                    Renomear
                  </button>
                  <MenuPontos
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900"
                    itens={[
                      { id: 'detalhes', label: 'Detalhes', onClick: () => setDetalhes({ aberta: true, clinica }) },
                      { id: 'mover', label: 'Mover', onClick: () => mover(clinica) },
                      ...(matriz ? [] : [{ id: 'apagar', label: 'Apagar filial', perigo: true, onClick: () => void apagar(clinica) }]),
                    ]}
                  />
                </>
              )}
            </li>
          );
        })}
        {pendente && (
          <li className="rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-500">{pendente}</li>
        )}
      </ul>
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <label className="block min-w-0">
          <span className={ROTULO}>Nome da filial <span className="text-red-500">*</span></span>
          <input value={nome} onChange={(event) => setNome(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void adicionar(); }} className={CAMPO} maxLength={120} placeholder="Unidade Centro" />
        </label>
        <button type="button" disabled={ocupado} onClick={() => void adicionar()} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50">
          {ocupado ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
          Adicionar
        </button>
      </div>
      <ErroInline mensagem={erro} className="mt-2" />
      <ModalClinica open={detalhes.aberta} redeId={redeId} clinica={detalhes.clinica} onClose={() => setDetalhes((atual) => ({ ...atual, aberta: false }))} onSalvo={onAtualizar} />
      {movendo && (
        <MoverUnidade
          unidade={movendo}
          origem={{ id: redeId, nome: detalhe.rede.nome, ficaVazia: detalhe.clinicas.length === 1 }}
          redes={redes}
          onFechar={() => setMovendo(null)}
          onMovida={async (destino) => {
            const unidade = movendo.nome;
            setMovendo(null);
            await onUnidadeMovida(unidade, destino);
          }}
        />
      )}
    </section>
  );
}

function Acessos({ redeId, detalhe, onAtualizar }: { redeId: string; detalhe: RedeDetalheSaaS; onAtualizar: () => Promise<void> }) {
  const pessoas = useMemo(
    () => detalhe.profissionais.filter((p) => p.is_super_admin !== true),
    [detalhe.profissionais],
  );
  const [aberto, setAberto] = useState(false);
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [marcadas, setMarcadas] = useState<number[]>([]);
  const [criando, setCriando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [senha, setSenha] = useState<{ email: string; senha: string; aviso: string | null } | null>(null);
  const [copiado, setCopiado] = useState(false);

  function alternar(id: number) {
    setMarcadas((atual) => (atual.includes(id) ? atual.filter((item) => item !== id) : [...atual, id]));
  }

  async function criar() {
    if (criando) return;
    setErro(null);
    if (!nome.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setErro('Informe o nome e um e-mail válido.');
      return;
    }
    if (marcadas.length === 0) {
      setErro('Selecione ao menos uma unidade.');
      return;
    }
    setCriando(true);
    const r = await chamarApi<{ email?: string; senha_temporaria?: string; warning?: string }>('/api/admin/criar-usuario', {
      metodo: 'POST',
      corpo: { nome: nome.trim(), email: email.trim().toLowerCase(), cargo: 'Funcionário', clinicas: marcadas },
    });
    if (!r.ok) {
      setErro(r.dados.error || 'Não foi possível criar o login.');
      setCriando(false);
      return;
    }
    setSenha({ email: r.dados.email || email.trim().toLowerCase(), senha: r.dados.senha_temporaria || '', aviso: r.dados.warning || null });
    setCopiado(false);
    setAberto(false);
    setNome('');
    setEmail('');
    setMarcadas([]);
    await onAtualizar();
    setCriando(false);
  }

  return (
    <section>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className={TITULO}>Acessos</h3>
          <p className="mt-0.5 text-sm text-neutral-500">Cada login entra só nas unidades marcadas. Desmarque todas para tirar a pessoa.</p>
        </div>
        <button type="button" onClick={() => { setAberto((atual) => !atual); setErro(null); }} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800">
          <Plus size={14} /> Novo
        </button>
      </div>

      {senha && (
        <div className="mt-2 rounded-md border border-neutral-200 px-3 py-2">
          <SucessoInline mensagem="Senha temporária, mostrada uma vez." />
          <p className="mt-2 truncate text-sm text-neutral-900">{senha.email}</p>
          <div className="mt-1 flex items-center gap-2">
            <span className="font-mono text-sm text-neutral-900">{senha.senha}</span>
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(senha.senha).then(() => setCopiado(true)).catch(() => setCopiado(false))}
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-neutral-200 px-3 text-sm text-neutral-700 hover:bg-neutral-50"
            >
              {copiado ? <Check size={14} /> : <Copy size={14} />}
              {copiado ? 'Copiada' : 'Copiar'}
            </button>
          </div>
          {senha.aviso && <p className="mt-1 text-xs text-amber-800">{senha.aviso}</p>}
        </div>
      )}

      {aberto && (
        <div className="mt-2 rounded-md border border-neutral-200 p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block">
              <span className={ROTULO}>Nome <span className="text-red-500">*</span></span>
              <input value={nome} onChange={(event) => setNome(event.target.value)} className={CAMPO} />
            </label>
            <label className="block">
              <span className={ROTULO}>E-mail <span className="text-red-500">*</span></span>
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} className={CAMPO} autoComplete="off" />
            </label>
          </div>
          <Marcadores clinicas={detalhe.clinicas} marcadas={marcadas} onAlternar={alternar} obrigatorio />
          <ErroInline mensagem={erro} className="mt-2" />
          <div className="mt-2 flex justify-end">
            <button type="button" disabled={criando} onClick={() => void criar()} className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50">
              {criando && <Loader2 size={14} className="animate-spin" />}
              Criar login
            </button>
          </div>
        </div>
      )}

      <ul className="mt-2 flex flex-col gap-2">
        {pessoas.length === 0 && <li className="text-sm text-neutral-500">Ninguém entra nesta clínica ainda.</li>}
        {pessoas.map((pessoa) => (
          <AcessoPessoa key={pessoa.id} redeId={redeId} pessoa={pessoa} clinicas={detalhe.clinicas} onAtualizar={onAtualizar} />
        ))}
      </ul>
    </section>
  );
}

function Marcadores({
  clinicas,
  marcadas,
  onAlternar,
  obrigatorio = false,
}: {
  clinicas: RedeDetalheSaaS['clinicas'];
  marcadas: number[];
  onAlternar: (id: number) => void;
  obrigatorio?: boolean;
}) {
  const raizId = unidadeRaiz(clinicas)?.id;
  return (
    <fieldset className="mt-2">
      <legend className={ROTULO}>Unidades {obrigatorio && <span className="text-red-500">*</span>}</legend>
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
        {clinicas.map((clinica) => (
          <label key={clinica.id} className="flex h-10 min-w-0 items-center gap-2 rounded-md border border-neutral-200 px-3 text-sm text-neutral-900">
            <input
              type="checkbox"
              checked={marcadas.includes(clinica.id)}
              onChange={() => onAlternar(clinica.id)}
              className="h-4 w-4 accent-neutral-900"
            />
            <span className="truncate">{clinica.nome}</span>
            <span className="shrink-0 text-xs text-neutral-400">{clinica.id === raizId ? 'raiz' : 'filial'}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AcessoPessoa({
  redeId,
  pessoa,
  clinicas,
  onAtualizar,
}: {
  redeId: string;
  pessoa: ProfissionalDaRedeSaaS;
  clinicas: RedeDetalheSaaS['clinicas'];
  onAtualizar: () => Promise<void>;
}) {
  const { showConfirm, showAlert } = useCustomAlert();
  const origem = unidadesDe(pessoa);
  const [marcadas, setMarcadas] = useState<number[]>(origem);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const convidado = soConvidado(pessoa);
  const mudou = !mesmosIds(marcadas, origem);
  const sobre = [
    pessoa.email || 'Sem e-mail',
    pessoa.cargo,
    convidado ? 'Convidado de outra rede' : pessoa.nivel_acesso === 'admin' ? 'Administrador' : null,
    pessoa.ativo === false ? 'Acesso desativado' : null,
  ].filter(Boolean).join(' · ');

  // Só a troca de verdade no banco volta as marcas: reler o painel não desfaz o que está sendo marcado aqui.
  const lidas = [...origem].sort((a, b) => a - b).join(',');
  useEffect(() => {
    setMarcadas(lidas ? lidas.split(',').map(Number) : []);
  }, [lidas]);

  function alternar(id: number) {
    setMarcadas((atual) => (atual.includes(id) ? atual.filter((item) => item !== id) : [...atual, id]));
    setErro(null);
  }

  async function salvar() {
    if (salvando) return;
    const sai = marcadas.length === 0;
    if (sai && !(await showConfirm(`${pessoa.nome} deixa de entrar em todas as unidades desta clínica. O que já registrou continua no sistema.`, {
      title: 'Tirar da clínica?', confirmLabel: 'Tirar acesso', cancelLabel: 'Voltar', type: 'warning',
    }))) return;
    setSalvando(true);
    setErro(null);
    try {
      const agora = (await lerDetalhe(redeId)).profissionais.find((p) => p.id === pessoa.id);
      if (!mesmosIds(unidadesDe(agora), origem)) {
        // A clínica também muda acessos: gravar por cima devolveria a unidade que ela tirou.
        await onAtualizar();
        void showAlert(`O acesso de ${pessoa.nome} mudou depois que a tela abriu. Confira como ele está e marque de novo.`, { title: 'Nada foi gravado', type: 'warning' });
        return;
      }
      await definirAcesso(pessoa, redeId, marcadas);
      await onAtualizar();
      void showAlert(sai ? `${pessoa.nome} não entra mais nesta clínica.` : `O acesso de ${pessoa.nome} foi atualizado.`, { title: sai ? 'Acesso retirado' : 'Acesso salvo', type: 'success' });
    } catch (falha) {
      setMarcadas(origem);
      setErro(mensagemDeErro(falha, 'Não foi possível salvar o acesso. Nada foi alterado.'));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <li className="rounded-md border border-neutral-200 px-3 py-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm text-neutral-900">{pessoa.nome}</p>
          <p className="break-words text-xs text-neutral-500">{sobre}</p>
          {pessoa.exclusao_solicitada_em && (
            <p className="text-xs text-amber-800">Pediu a exclusão da conta em {formatarData(pessoa.exclusao_solicitada_em)}.</p>
          )}
        </div>
        {mudou && (
          <button type="button" disabled={salvando} onClick={() => void salvar()} className="inline-flex h-10 shrink-0 items-center rounded-md bg-neutral-900 px-3 text-sm font-medium text-white disabled:opacity-50">
            {salvando ? 'Salvando...' : 'Salvar'}
          </button>
        )}
      </div>
      <Marcadores clinicas={clinicas} marcadas={marcadas} onAlternar={alternar} />
      <ErroInline mensagem={erro} className="mt-2" />
    </li>
  );
}

function PlanoEValor({
  redeId,
  detalhe,
  estado,
  onAtualizar,
}: {
  redeId: string;
  detalhe: RedeDetalheSaaS;
  estado: ResumoAssinaturaRedeSaaS | null;
  onAtualizar: () => Promise<void>;
}) {
  const { showAlert } = useCustomAlert();
  const { plano: planoAtual, valor_mensal_centavos: valorAtual, dia_vencimento: diaAtual } = detalhe.rede;
  const { form, setForm, inicial } = useFormularioDoBanco(useMemo(() => ({
    plano: planoAtual || 'essencial',
    valor: centavosParaDigitacao(valorAtual),
    dia: String(diaAtual || 10),
  }), [planoAtual, valorAtual, diaAtual]));
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const opcoes = useMemo(() => {
    const lista = [...PLANOS_SAAS];
    if (planoAtual && !lista.some((item) => item.value === planoAtual)) lista.push({ value: planoAtual, label: rotuloPlano(planoAtual) });
    return lista;
  }, [planoAtual]);

  const centavos = digitosParaCentavos(form.valor);
  // Só vai o que mudou: o outro dono pode ter mexido no resto.
  const dados: DadosRedeSaaS = {
    ...(form.plano !== inicial.plano ? { plano: form.plano } : {}),
    ...(centavos !== digitosParaCentavos(inicial.valor) ? { valor_mensal_centavos: centavos } : {}),
    ...(form.dia !== inicial.dia ? { dia_vencimento: Number(form.dia) } : {}),
  };
  const mudou = Object.keys(dados).length > 0;

  function mudar(campos: Partial<typeof form>) {
    setForm((atual) => ({ ...atual, ...campos }));
    setErro(null);
  }

  async function salvar() {
    if (salvando || !mudou) return;
    if (estado?.cobranca_automatica && centavos <= 0) {
      setErro('Com a cobrança automática ligada, o valor precisa ser maior que zero. Desligue a cobrança antes.');
      return;
    }
    setSalvando(true);
    setErro(null);
    const { error } = await supabase.rpc('saas_rede_salvar', { p_id: redeId, p_dados: dados });
    if (error) setErro(mensagemDeErro(error, 'Não foi possível salvar o plano e o valor.'));
    else {
      await onAtualizar();
      void showAlert('Plano e valor atualizados. Valem para as próximas faturas.', { title: 'Salvo', type: 'success' });
    }
    setSalvando(false);
  }

  return (
    <section>
      <h3 className={TITULO}>Plano e valor</h3>
      <p className="mt-0.5 text-sm text-neutral-500">Valem para esta clínica e para as filiais dela.</p>
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div>
          <span className={ROTULO}>Plano</span>
          <CustomSelect value={form.plano} onChange={(plano) => mudar({ plano })} options={opcoes} placeholder="Plano" triggerClassName="!h-10 !rounded-md" size="md" />
        </div>
        <label className="block">
          <span className={ROTULO}>Valor mensal</span>
          <span className="relative block">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-neutral-400">R$</span>
            <input value={form.valor} onChange={(event) => mudar({ valor: digitarMoeda(event.target.value) })} inputMode="numeric" className={`${CAMPO} pl-9 tabular-nums`} />
          </span>
        </label>
        <div>
          <span className={ROTULO}>Vencimento</span>
          <CustomSelect value={form.dia} onChange={(dia) => mudar({ dia })} options={OPCOES_DIA_VENCIMENTO} placeholder="Dia" triggerClassName="!h-10 !rounded-md" size="md" />
        </div>
      </div>
      <div className="mt-2 flex justify-end">
        <button type="button" disabled={salvando || !mudou} onClick={() => void salvar()} className="inline-flex h-10 items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50">
          {salvando ? 'Salvando...' : 'Salvar'}
        </button>
      </div>
      <ErroInline mensagem={erro} className="mt-2" />
    </section>
  );
}
