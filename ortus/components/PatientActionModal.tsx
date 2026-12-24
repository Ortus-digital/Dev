'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { AlertCircle, Camera, Loader2, User, X } from 'lucide-react';
import { useClinica } from '@/app/context/ClinicaContext';
import { unidadesDaRede } from '@/lib/agendaAcesso';
import { validarPaciente, isMenorDeIdade } from '@/lib/pacienteValidation';
import Modal from '@/components/ui/Modal';
import Aviso from '@/components/ui/Aviso';
import CustomSelect from '@/components/ui/CustomSelect';
import { opcoesDeClinica } from '@/components/ui/opcoesDeClinica';
import { PARENTESCO_OPTIONS, SEXO_OPTIONS, UF_OPTIONS } from '@/lib/formOptions';
import { prepararFotoPaciente } from '@/lib/prepararFotoPaciente';
import { enviarFotoPaciente } from '@/lib/armazenamento';
import { guardarFotoPaciente } from '@/hooks/useFotoPaciente';
import { cpfValido, mascaraCep, mascaraCpf, mascaraNumero, mascaraTelefone, variantesCpf } from '@/lib/mascaras';
import CampoData from '@/components/ui/CampoData';
import { inserir, listar, modoDados } from '@/lib/local/cliente';
import { fraseDeErro } from '@/lib/fraseDeErro';
import type { PacienteBusca } from '@/lib/buscaPaciente';

type OpcoesCadastro = {
  /** O que a pessoa já tinha digitado na busca. */
  nome?: string;
  /** A tela que pediu o cadastro recebe o paciente novo, já para escolher. */
  aoCadastrar?: (paciente: PacienteBusca) => void;
};

type PatientActionModalContextValue = {
  openQuickCapture: (initialClinicaId?: string | null, opcoes?: OpcoesCadastro) => void;
  closePatientActions: () => void;
};

const PatientActionModalContext = createContext<PatientActionModalContextValue | null>(null);

/** Clínicas para o select quando o ClinicaContext não resolveu nada offline. */
async function carregarClinicasDisponiveis(): Promise<Array<{ id: string; nome: string }>> {
  try {
    const locais = await listar<{ id: string | number; nome: string }>('clinicas', {
      ordem: [{ col: 'nome', asc: true }],
    });
    if (locais.length > 0) return locais.map((clinica) => ({ id: String(clinica.id), nome: String(clinica.nome) }));
  } catch {
    /* tabela de referência ainda não sincronizada */
  }
  try {
    const pacientes = await listar<{ clinica_id: number | null }>('pacientes');
    const vistos = new Set<string>();
    const derivadas: Array<{ id: string; nome: string }> = [];
    for (const paciente of pacientes) {
      if (paciente.clinica_id == null) continue;
      const id = String(paciente.clinica_id);
      if (vistos.has(id)) continue;
      vistos.add(id);
      derivadas.push({ id, nome: `Clínica ${id}` });
    }
    return derivadas;
  } catch {
    return [];
  }
}

const SEM_ENDERECO = { cep: '', rua: '', bairro: '', cidade: '', uf: '' };

const qcInput = 'box-border h-10 max-h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900';
const qcLabel = 'mb-1.5 block text-xs font-medium text-neutral-500';
const qcSection = 'mb-3 text-sm font-semibold text-neutral-900';

export function PatientActionModalProvider({ children }: { children: React.ReactNode }) {
  const { activeClinicId, clinics } = useClinica();
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'info' } | null>(null);
  const [quickCapture, setQuickCapture] = useState(false);
  const [qcClinicaId, setQcClinicaId] = useState<string>('');
  const [qcNome, setQcNome] = useState('');
  const [qcTelefone, setQcTelefone] = useState('');
  const [qcSexo, setQcSexo] = useState('');
  const [qcDataNascimento, setQcDataNascimento] = useState('');
  const [qcNascimentoErro, setQcNascimentoErro] = useState<string | null>(null);
  const [qcCpf, setQcCpf] = useState('');
  
  // Endereço com ViaCEP
  const [qcCep, setQcCep] = useState('');
  const [qcRua, setQcRua] = useState('');
  const [qcNumero, setQcNumero] = useState('');
  const [qcComplemento, setQcComplemento] = useState('');
  const [qcBairro, setQcBairro] = useState('');
  const [qcCidade, setQcCidade] = useState('');
  const [qcUf, setQcUf] = useState('');
  const [qcBuscandoCep, setQcBuscandoCep] = useState(false);
  
  // Responsável (para menores)
  const [qcResponsavelNome, setQcResponsavelNome] = useState('');
  const [qcResponsavelParentesco, setQcResponsavelParentesco] = useState('');
  const [qcResponsavelTelefone, setQcResponsavelTelefone] = useState('');
  
  // Plano/Convênio
  const [qcPlanoId, setQcPlanoId] = useState<string>('');
  const [planos, setPlanos] = useState<{id: string, nome: string}[]>([]);
  const [planosFalhou, setPlanosFalhou] = useState(false);
  const planosDeRef = useRef('');
  const aoCadastrarRef = useRef<OpcoesCadastro['aoCadastrar']>(undefined);
  /** Muda ao abrir e ao fechar: cadastro que termina depois disso não mexe no popup, só avisa. */
  const aberturaRef = useRef(0);
  /** O que a última busca de CEP pôs no endereço. */
  const doCepRef = useRef(SEM_ENDERECO);
  const cepPedidoRef = useRef('');
  const [clinicasFallback, setClinicasFallback] = useState<Array<{ id: string; nome: string }>>([]);
  
  const [qcSaving, setQcSaving] = useState(false);
  /** O cadastro está indo para o banco: fechar agora parecia desistir, e o paciente era cadastrado do mesmo jeito. */
  const [qcGravando, setQcGravando] = useState(false);
  const [qcError, setQcError] = useState<string | null>(null);
  const [qcCpfExistente, setQcCpfExistente] = useState<{ id: string; nome: string } | null>(null);
  const [qcDuplicado, setQcDuplicado] = useState<{ chave: string; aviso: string } | null>(null);
  const [qcFotoBlob, setQcFotoBlob] = useState<Blob | null>(null);
  const [qcFotoPreview, setQcFotoPreview] = useState<string | null>(null);
  const [qcFotoErro, setQcFotoErro] = useState<string | null>(null);
  const qcFotoInputRef = useRef<HTMLInputElement>(null);

  const limparFotoCadastro = useCallback(() => {
    setQcFotoPreview((atual) => {
      if (atual) URL.revokeObjectURL(atual);
      return null;
    });
    setQcFotoBlob(null);
    setQcFotoErro(null);
    if (qcFotoInputRef.current) qcFotoInputRef.current.value = '';
  }, []);

  async function escolherFotoCadastro(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const blob = await prepararFotoPaciente(file);
      setQcFotoPreview((atual) => {
        if (atual) URL.revokeObjectURL(atual);
        return URL.createObjectURL(blob);
      });
      setQcFotoBlob(blob);
      setQcFotoErro(null);
    } catch (err) {
      setQcFotoErro(err instanceof Error ? err.message : 'Não foi possível usar essa foto.');
    }
  }

  const closePatientActions = useCallback(() => {
    aberturaRef.current += 1;
    setOpen(false);
  }, []);

  const carregarPlanosClinica = useCallback(async (clinicaId: string) => {
    planosDeRef.current = clinicaId;
    setPlanos([]);
    setPlanosFalhou(false);
    if (!clinicaId) return;
    // Os planos também estão no computador (migration 20261119): a mesma leitura serve aos dois.
    const { data, error } = await tabelas.from('planos').select('id, nome, tipo').eq('clinica_id', clinicaId).eq('ativo', true).order('nome');
    // Trocou a clínica enquanto a lista vinha: os convênios desta já não servem.
    if (planosDeRef.current !== clinicaId) return;
    setPlanosFalhou(!!error);
    // O plano "Particular" do catálogo é o mesmo que não ter convênio, que já é a primeira opção.
    setPlanos(((data || []) as { id: string; nome: string; tipo: string | null }[]).filter((plano) => plano.tipo !== 'particular'));
  }, []);

  const openQuickCapture = useCallback(async (initialClinicaId?: string | null, opcoes?: OpcoesCadastro) => {
    aberturaRef.current += 1;
    aoCadastrarRef.current = opcoes?.aoCadastrar;
    doCepRef.current = SEM_ENDERECO;
    cepPedidoRef.current = '';
    const preselect = initialClinicaId || (activeClinicId && activeClinicId !== 'all' ? activeClinicId : '');
    setQcClinicaId(preselect || '');
    setQcNome(opcoes?.nome || '');
    setQcTelefone('');
    setQcSexo('');
    setQcDataNascimento('');
    setQcNascimentoErro(null);
    setQcCpf('');
    setQcCep('');
    setQcRua('');
    setQcNumero('');
    setQcComplemento('');
    setQcBairro('');
    setQcCidade('');
    setQcUf('');
    setQcResponsavelNome('');
    setQcResponsavelParentesco('');
    setQcResponsavelTelefone('');
    setQcPlanoId('');
    setQcError(null);
    setQcCpfExistente(null);
    setQcDuplicado(null);
    setQcSaving(false);
    limparFotoCadastro();
    setQuickCapture(true);
    setOpen(true);

    // Offline o ClinicaContext pode não ter clínicas: usa a referência do SQLite para o select.
    const modo = await modoDados();
    let clinicaSelecionada = preselect || '';
    if (modo === 'local' && clinics.length === 0) {
      const locais = await carregarClinicasDisponiveis();
      setClinicasFallback(locais);
      if (!clinicaSelecionada && locais.length === 1) {
        clinicaSelecionada = locais[0].id;
        setQcClinicaId(clinicaSelecionada);
      }
    } else {
      setClinicasFallback([]);
    }

    // Carregar planos da clínica selecionada
    await carregarPlanosClinica(clinicaSelecionada);
  }, [activeClinicId, clinics, limparFotoCadastro, carregarPlanosClinica]);

  async function buscarPacientePorCpf(cpf: string) {
    try {
      const modo = await modoDados();
      let encontrados: Array<{ id: string | number; nome?: string | null }> = [];
      if (modo === 'local') {
        encontrados = await listar<{ id: string | number; nome?: string | null }>('pacientes', {
          filtros: [{ col: 'cpf', op: 'in', valor: variantesCpf(cpf) }],
          limite: 1,
        });
      } else {
        // A procura fica nas clínicas do usuário (as do contexto), como na lista de pacientes.
        const ids = clinics.map((c) => c.id);
        let consulta = tabelas.from('pacientes').select('id, nome, cpf').in('cpf', variantesCpf(cpf));
        if (ids.length > 0) consulta = consulta.or(`clinica_id.in.(${ids.join(',')}),clinica_id.is.null`);
        const { data } = await consulta.limit(1);
        encontrados = (data || []) as Array<{ id: string | number; nome?: string | null }>;
      }
      const achado = encontrados[0];
      setQcCpfExistente(achado ? { id: String(achado.id), nome: achado.nome || 'Paciente' } : null);
    } catch {
      setQcCpfExistente(null);
    }
  }

  /**
   * Paciente com este CPF ou este nome na clínica, ou em outra unidade da rede em que a pessoa entra: a Agenda marca com o
   * cadastro que já existe, e um segundo nasceria sem as alergias do primeiro. Devolve o aviso pronto, ou null.
   */
  async function buscarDuplicado(nome: string, cpf: string, clinicaId: string): Promise<string | null> {
    type Achado = { nome?: string | null; clinica_id?: string | number | null };
    const daqui = (p: Achado) => String(p.clinica_id) === clinicaId;
    // O desta clínica vem antes do de outra unidade.
    const primeiro = (data: unknown) => { const lista = (data || []) as Achado[]; return lista.find(daqui) ?? lista[0]; };
    const onde = (p: Achado) => (daqui(p) ? 'nesta clínica' : `em ${clinics.find((c) => String(c.id) === String(p.clinica_id))?.nome || 'outra unidade da rede'}`);
    const usar = (p: Achado) => (daqui(p) ? '' : ' Para marcar aqui, use esse cadastro: a Agenda acha pelo nome.');
    const naRede = () => tabelas.from('pacientes').select('id, nome, clinica_id').in('clinica_id', unidadesDaRede(clinicaId, clinics));
    try {
      if (cpfValido(cpf)) {
        const { data } = await naRede().in('cpf', variantesCpf(cpf)).limit(20);
        const mesmoCpf = primeiro(data);
        if (mesmoCpf) return `Este CPF já está cadastrado ${onde(mesmoCpf)}, em nome de ${mesmoCpf.nome || 'outro paciente'}.${usar(mesmoCpf)}`;
      }
      // % e * são curingas na busca; trocados por _ (um caractere qualquer) a comparação continua sendo do nome inteiro.
      const { data } = await naRede().ilike('nome', nome.replace(/[%*\\]/g, '_')).limit(20);
      const mesmoNome = primeiro(data);
      if (mesmoNome) return `Já existe um paciente chamado ${mesmoNome.nome || nome} ${onde(mesmoNome)}.${usar(mesmoNome)}`;
    } catch {
      /* sem conferência (offline ou falha na consulta): o cadastro segue */
    }
    return null;
  }

  // Identifica o cadastro em edição: se nome, CPF ou clínica mudarem, o aviso de duplicidade deixa de valer.
  const chaveCadastro = `${qcClinicaId}|${qcNome.trim().toLowerCase()}|${qcCpf.replace(/\D/g, '')}`;
  const duplicado = qcDuplicado?.chave === chaveCadastro ? qcDuplicado : null;
  const responsavelObrigatorio = isMenorDeIdade(qcDataNascimento);

  async function submitQuickCapture() {
    const payload = {
      nome: qcNome.trim(),
      sexo: qcSexo,
      data_nascimento: qcDataNascimento || null,
      cep: qcCep.trim(),
      rua: qcRua.trim(),
      numero: qcNumero.trim(),
      bairro: qcBairro.trim(),
      cidade: qcCidade.trim(),
      uf: qcUf.trim(),
      responsavel_nome: qcResponsavelNome.trim(),
      responsavel_parentesco: qcResponsavelParentesco,
      responsavel_telefone: qcResponsavelTelefone.trim(),
    };

    // O nascimento é opcional: sem isto, a data digitada errada era gravada em branco.
    const erro = validarPaciente(payload) || (qcNascimentoErro ? `Nascimento: ${qcNascimentoErro}` : null);
    if (erro) {
      setQcError(erro);
      return;
    }
    if (!qcClinicaId) {
      setQcError('Selecione a clínica do paciente.');
      return;
    }

    const abertura = aberturaRef.current;
    setQcSaving(true);
    setQcError(null);

    // Nome ou CPF repetido na clínica quase sempre é o mesmo paciente cadastrado de novo: o popup fica aberto com o aviso.
    // Homônimo existe, e criança costuma usar o CPF do responsável; por isso o segundo toque, sem mudar os dados, cadastra.
    if (qcDuplicado?.chave !== chaveCadastro) {
      const avisoDuplicado = await buscarDuplicado(payload.nome, qcCpf, qcClinicaId);
      if (aberturaRef.current !== abertura) return; // fechou antes de gravar: desistiu
      if (avisoDuplicado) {
        setQcDuplicado({ chave: chaveCadastro, aviso: avisoDuplicado });
        setQcSaving(false);
        return;
      }
    }

    const insertPayload: Record<string, unknown> = {
      nome: payload.nome,
      telefone: qcTelefone.trim() || null,
      clinica_id: qcClinicaId,
      sexo: payload.sexo,
      data_nascimento: payload.data_nascimento,
      cpf: qcCpf.trim() || null,
      cep: payload.cep,
      rua: payload.rua,
      numero: payload.numero,
      complemento: qcComplemento.trim() || null,
      bairro: payload.bairro,
      cidade: payload.cidade,
      uf: payload.uf,
      plano_id: qcPlanoId || null,
    };

    if (isMenorDeIdade(payload.data_nascimento)) {
      insertPayload.responsavel_nome = payload.responsavel_nome;
      insertPayload.responsavel_parentesco = payload.responsavel_parentesco;
      insertPayload.responsavel_telefone = payload.responsavel_telefone;
    } else if (payload.responsavel_nome) {
      insertPayload.responsavel_nome = payload.responsavel_nome;
      insertPayload.responsavel_parentesco = payload.responsavel_parentesco || null;
      insertPayload.responsavel_telefone = payload.responsavel_telefone || null;
    }

    const aoCadastrar = aoCadastrarRef.current;
    const modo = await modoDados();
    if (aberturaRef.current !== abertura) return;
    let data: { id: string; nome: string } | null = null;
    setQcGravando(true);
    try {
      if (modo === 'local') {
        const salvo = await inserir<Record<string, unknown>>('pacientes', insertPayload);
        data = { id: String(salvo.id), nome: String(salvo.nome || '') };
      } else {
        const resposta = await tabelas.from('pacientes')
          .insert([insertPayload])
          .select('id, nome')
          .single();
        if (resposta.error || !resposta.data) throw resposta.error ?? new Error('sem linha');
        data = resposta.data as { id: string; nome: string };
      }
    } catch (erro) {
      const frase = fraseDeErro(erro, 'Não foi possível cadastrar o paciente. Confira os dados e tente de novo.');
      if (aberturaRef.current !== abertura) {
        setToast({ message: `${payload.nome} não foi cadastrado. ${frase}`, tone: 'info' });
        return;
      }
      setQcSaving(false);
      setQcError(frase);
      return;
    } finally {
      setQcGravando(false);
    }

    // O botão continua preso enquanto a foto sobe: o paciente já existe, e outro toque o cadastraria de novo.
    let avisoFoto = '';
    if (qcFotoBlob) {
      try {
        // A foto do paciente é privada: foto_url guarda o caminho interno com a versão, não um link aberto.
        // No aplicativo ela fica no computador e sobe quando houver internet.
        const fotoUrl = await enviarFotoPaciente(String(data.id), qcFotoBlob);
        const { data: gravada, error: updErr } = await tabelas.from('pacientes').update({ foto_url: fotoUrl }).eq('id', data.id).select('id');
        if (updErr || !Array.isArray(gravada) || gravada.length === 0) avisoFoto = ' A foto não foi salva.';
        else guardarFotoPaciente(String(data.id), fotoUrl, qcFotoBlob);
      } catch (err) {
        avisoFoto = ` A foto não foi salva${err instanceof Error && err.message && !(err instanceof TypeError) ? `: ${err.message}` : '. Confira a internet e tente pela ficha.'}`;
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ortus:paciente-changed'));
    }
    aoCadastrar?.({
      id: data.id,
      nome: data.nome,
      telefone: qcTelefone.trim() || null,
      cpf: qcCpf.trim() || null,
      clinica_id: Number(qcClinicaId) || null,
      plano_id: qcPlanoId || null,
    });

    if (aberturaRef.current === abertura) {
      limparFotoCadastro();
      setQcSaving(false);
      setOpen(false);
    }
    setToast({ message: `${data.nome || 'Paciente'} cadastrado.${avisoFoto}`, tone: avisoFoto ? 'info' : 'success' });
  }

  const value = useMemo(() => ({ openQuickCapture, closePatientActions }), [openQuickCapture, closePatientActions]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  // Buscar endereço via ViaCEP
  async function buscarCep(cep: string) {
    const cleanCep = cep.replace(/\D/g, '');
    // Sair do campo com o mesmo CEP não busca de novo: a resposta apagava o que a pessoa corrigiu no endereço.
    if (cleanCep.length !== 8 || cleanCep === doCepRef.current.cep) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setQcError('Sem internet para buscar o CEP. Preencha o endereço manualmente — o cadastro funciona offline.');
      return;
    }
    
    if (cepPedidoRef.current === cleanCep) return; // já está a caminho
    cepPedidoRef.current = cleanCep;
    setQcBuscandoCep(true);
    try {
      const response = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
      const data = await response.json();
      if (cepPedidoRef.current !== cleanCep) return; // a pessoa já pôs outro CEP
      if (data.erro) {
        setQcError('CEP não encontrado. Confira o número ou preencha o endereço.');
        return;
      }
      const antes = doCepRef.current;
      const achado = { cep: cleanCep, rua: data.logradouro || '', bairro: data.bairro || '', cidade: data.localidade || '', uf: data.uf || '' };
      doCepRef.current = achado;
      // O que a pessoa escreveu fica: o CEP só preenche campo vazio ou o que um CEP anterior tinha posto.
      const trocar = (campo: 'rua' | 'bairro' | 'cidade' | 'uf') => (atual: string) => (!atual.trim() || atual === antes[campo] ? achado[campo] : atual);
      setQcRua(trocar('rua'));
      setQcBairro(trocar('bairro'));
      setQcCidade(trocar('cidade'));
      setQcUf(trocar('uf'));
      setQcError(null);
    } catch {
      if (cepPedidoRef.current === cleanCep) setQcError('Não foi possível consultar o CEP agora. Preencha o endereço manualmente.');
    } finally {
      if (cepPedidoRef.current === cleanCep) {
        cepPedidoRef.current = '';
        setQcBuscandoCep(false);
      }
    }
  }

  return (
    <PatientActionModalContext.Provider value={value}>
      {children}

      {/* Cabeçalho e rodapé ficam fixos e só os campos rolam: num bloco único o formulário passava da altura do popup,
          era cortado sem rolagem e o botão Cadastrar sumia. No celular ocupa a tela inteira: são 17 campos, e sem fundo
          à mostra um toque fora do formulário não fecha o cadastro pela metade. */}
      <Modal open={open} onClose={closePatientActions} closeOnBackdrop={!qcGravando} closeOnEscape={!qcGravando} maxWidth="4xl" zIndex={80} hideCloseButton className="max-sm:p-0" panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-2xl max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none max-sm:border-0">
            {quickCapture && (
              <>
              <div className="shrink-0 px-5 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6 sm:pt-5">
                <div className="flex items-center justify-between gap-4 border-b border-black/5 pb-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <label className="relative h-16 w-16 shrink-0 cursor-pointer">
                      <input ref={qcFotoInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={escolherFotoCadastro} />
                      <span className={`flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border bg-[#f8f8f6] text-lg font-semibold text-neutral-700 ${qcFotoPreview ? 'border-[#c8f053] ring-2 ring-[#c8f053]' : 'border-black/10'}`}>
                        {qcFotoPreview ? (
                          <img src={qcFotoPreview} alt="" className="h-full w-full object-cover" />
                        ) : (
                          (qcNome.trim().split(/\s+/).slice(0, 2).map((parte) => parte[0] || '').join('').toUpperCase() || <User size={20} className="text-neutral-400" />)
                        )}
                      </span>
                      <span className="absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full bg-neutral-900 text-white">
                        <Camera size={12} />
                      </span>
                    </label>
                    <div className="min-w-0">
                      <h2 className="text-lg font-semibold text-neutral-900">Novo paciente</h2>
                      <div className={`mt-0.5 text-xs font-medium ${qcFotoErro ? 'text-red-600' : 'text-neutral-400'}`}>
                        {qcFotoErro || 'Foto opcional. JPG, PNG ou WebP, até 8 MB — a imagem é reduzida antes de enviar.'}
                        {qcFotoPreview && (
                          <button type="button" onClick={limparFotoCadastro} className="alvo-toque ml-2 text-neutral-700 underline">Remover</button>
                        )}
                      </div>
                    </div>
                  </div>
                  <button type="button" onClick={closePatientActions} disabled={qcGravando} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 hover:text-neutral-800 disabled:opacity-40 sm:h-auto sm:w-auto sm:p-2" aria-label="Fechar">
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-5 sm:px-6">
                <section>
                  <h3 className={qcSection}>Identificação</h3>
                  <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="min-w-0">
                    <span className={qcLabel}>Nome <span className="text-red-500">*</span></span>
                    <input autoFocus type="text" value={qcNome} onChange={(event) => setQcNome(event.target.value)} placeholder="Nome completo do paciente" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Sexo <span className="text-red-500">*</span></span>
                    <CustomSelect value={qcSexo} onChange={setQcSexo} options={SEXO_OPTIONS} size="md" />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Nascimento</span>
                    <CampoData passado value={qcDataNascimento} onChange={setQcDataNascimento} onErro={setQcNascimentoErro} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>CPF</span>
                    <input type="text" inputMode="numeric" value={qcCpf} onChange={(e) => { const cpf = mascaraCpf(e.target.value); setQcCpf(cpf); if (cpfValido(cpf)) buscarPacientePorCpf(cpf); else setQcCpfExistente(null); }} placeholder="000.000.000.00" className={qcInput} />
                    {qcCpfExistente && <span className="mt-1 block text-[11px] font-medium text-amber-700">CPF já cadastrado: {qcCpfExistente.nome}</span>}
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>WhatsApp</span>
                    <input type="tel" inputMode="numeric" value={qcTelefone} onChange={(event) => setQcTelefone(mascaraTelefone(event.target.value))} placeholder="(00)9 0000-0000" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Clínica <span className="text-red-500">*</span></span>
                    <CustomSelect
                      value={qcClinicaId}
                      onChange={(v) => {
                        setQcClinicaId(v);
                        setQcPlanoId('');
                        void carregarPlanosClinica(v);
                      }}
                      // O id chega do banco como número: sem o texto, a clínica já escolhida aparecia como "Selecione...".
                      options={[{ value: '', label: 'Selecione a clínica' }, ...opcoesDeClinica(clinics.length > 0 ? clinics : clinicasFallback)]}
                      size="md"
                    />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Plano / convênio</span>
                    <CustomSelect
                      value={qcPlanoId}
                      onChange={setQcPlanoId}
                      disabled={!qcClinicaId}
                      options={[{ value: '', label: 'Particular (sem convênio)' }, ...planos.map(p => ({ value: p.id, label: p.nome }))]}
                      size="md"
                    />
                    {planosFalhou && <span className="mt-1 block text-[11px] font-medium text-amber-700">Não foi possível carregar os convênios.</span>}
                  </label>
                  </div>
                </section>

                <section className="mt-5 border-t border-black/5 pt-4">
                  <h3 className={qcSection}>Endereço</h3>
                  <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="min-w-0">
                    <span className={qcLabel}>CEP <span className="text-red-500">*</span></span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={qcCep}
                      onChange={(e) => {
                        const cep = mascaraCep(e.target.value);
                        setQcCep(cep);
                        if (cep.replace(/\D/g, '').length === 8) buscarCep(cep);
                      }}
                      onBlur={(e) => buscarCep(e.target.value)}
                      placeholder="00000-000"
                      className={qcInput}
                    />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Rua / avenida <span className="text-red-500">*</span>{qcBuscandoCep && <Loader2 size={12} className="ml-1 inline animate-spin" />}</span>
                    <input type="text" maxLength={255} value={qcRua} onChange={(e) => setQcRua(e.target.value)} placeholder="Rua / Avenida" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Número <span className="text-red-500">*</span></span>
                    <input type="text" value={qcNumero} onChange={(e) => setQcNumero(mascaraNumero(e.target.value))} placeholder="Nº" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Complemento</span>
                    <input type="text" maxLength={100} value={qcComplemento} onChange={(e) => setQcComplemento(e.target.value)} placeholder="Apto, bloco, sala" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Bairro <span className="text-red-500">*</span></span>
                    <input type="text" maxLength={100} value={qcBairro} onChange={(e) => setQcBairro(e.target.value)} placeholder="Bairro" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Cidade <span className="text-red-500">*</span></span>
                    <input type="text" maxLength={100} value={qcCidade} onChange={(e) => setQcCidade(e.target.value)} placeholder="Cidade" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>UF <span className="text-red-500">*</span></span>
                    <CustomSelect value={qcUf} onChange={setQcUf} options={UF_OPTIONS} size="md" />
                  </label>
                  </div>
                </section>

                <section className="mt-5 border-t border-black/5 pt-4">
                  <h3 className={qcSection}>Responsável {responsavelObrigatorio && <span className="text-xs font-medium text-red-500">obrigatório para menor de 18 anos</span>}</h3>
                  <div className="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="min-w-0">
                    <span className={qcLabel}>Nome{responsavelObrigatorio && <span className="text-red-500"> *</span>}</span>
                    <input type="text" maxLength={150} value={qcResponsavelNome} onChange={(e) => setQcResponsavelNome(e.target.value)} placeholder="Nome do responsável" className={qcInput} />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Parentesco{responsavelObrigatorio && <span className="text-red-500"> *</span>}</span>
                    <CustomSelect value={qcResponsavelParentesco} onChange={setQcResponsavelParentesco} options={PARENTESCO_OPTIONS} size="md" />
                  </label>
                  <label className="min-w-0">
                    <span className={qcLabel}>Telefone{responsavelObrigatorio && <span className="text-red-500"> *</span>}</span>
                    <input type="tel" inputMode="numeric" value={qcResponsavelTelefone} onChange={(e) => setQcResponsavelTelefone(mascaraTelefone(e.target.value))} placeholder="(00)9 0000-0000" className={qcInput} />
                  </label>
                  </div>
                </section>
              </div>

              {/* O aviso fica no rodapé fixo: no fim dos campos ele saía da tela no celular. */}
              <div className="shrink-0 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-5">
                {(qcError || duplicado) && (
                  <p role="alert" className={`-mt-1 mb-5 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium ${qcError ? 'border-red-200 bg-red-50 text-red-700' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                    <AlertCircle size={16} className="mt-0.5 shrink-0" />
                    {qcError || `${duplicado?.aviso ?? ''} Confira antes de continuar; se for outra pessoa, use “Cadastrar mesmo assim”.`}
                  </p>
                )}

                <div className="flex items-center justify-end gap-3 border-t border-black/5 pt-4">
                  <button
                    type="button"
                    onClick={closePatientActions}
                    disabled={qcSaving}
                    className="h-11 px-3 text-sm font-medium text-neutral-500 hover:text-neutral-900 disabled:opacity-40 sm:h-10"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={submitQuickCapture}
                    disabled={qcSaving || !qcNome.trim() || !qcClinicaId}
                    className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md bg-neutral-900 px-5 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40 sm:h-10 sm:flex-none"
                  >
                    {qcSaving && <Loader2 size={15} className="animate-spin" />}
                    {qcSaving ? 'Cadastrando...' : duplicado ? 'Cadastrar mesmo assim' : 'Cadastrar'}
                  </button>
                </div>
              </div>
              </>
            )}


      </Modal>

      {/* Mesmo aviso das outras telas, no topo: o antigo ficava embaixo, atrás da barra de navegação do celular. */}
      <Aviso mensagem={toast?.message ?? null} />
    </PatientActionModalContext.Provider>
  );
}

export function usePatientActionModal() {
  const context = useContext(PatientActionModalContext);
  if (!context) throw new Error('usePatientActionModal deve ser usado dentro de PatientActionModalProvider');
  return context;
}
