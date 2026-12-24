'use client';

import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { dados as tabelas, usuarioDaSessao } from '@/lib/local/consulta';
import { gravarVerificadorSenha } from '@/lib/local/cliente';
import {
  User,
  LogOut,
  Save,
  Loader2,
  Lock,
  Mail,
  Upload,
  HardDrive,
  Check,
  X,
} from 'lucide-react';
import { bentoInput } from '@/lib/bentoUi';
import { prepararFotoPaciente } from '@/lib/prepararFotoPaciente';
import { useImagemSdr } from '@/lib/imagemSdr';
import { carregarUsoArmazenamento, enviarAvatarPerfil, EVENTO_ARMAZENAMENTO, formatarBytes, formatarBytesDecimais, type ResumoArmazenamento } from '@/lib/armazenamento';
import { useRouter } from 'next/navigation';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { useClinica, getClinicLabel } from '@/app/context/ClinicaContext';
import {
  patchProfileSession,
  readProfileSession,
  writeProfileSession,
} from '@/lib/profileSession';
import { confirmarSaida, encerrarSessao } from '@/lib/sessao';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { fraseDoArquivo } from '@/app/pacientes/[id]/fraseDoArquivo';
import { validarSenhaNova } from '@/lib/senhaNova';
import { useModulos } from '@/lib/useModulos';
import SecaoGoogleAgenda from '@/components/google/SecaoGoogleAgenda';
import {
  avisarConvitePorEmail,
  mensagemErroConvite,
  nomesClinicasConvite,
  responderConviteEquipe,
  type MeuConvite,
} from '@/lib/convites';
import { avisarConvitesMudaram, useConvitesRecebidos } from '@/lib/useConvitesRecebidos';

const cardShell = 'rounded-xl border border-neutral-200 bg-white';
const sectionPad = 'p-4 sm:p-5 md:p-6';
const rotulo = 'mb-1.5 block text-xs font-medium text-neutral-500';
const rotuloComIcone = 'mb-1.5 flex items-center gap-1 text-xs font-medium text-neutral-500';

/** Recusa da troca de senha em frase da tela: o Supabase Auth responde em inglês. */
function fraseErroSenha(error: { message?: string; code?: string }): string {
  const texto = `${error.code ?? ''} ${error.message ?? ''}`;
  if (/same_password|different from the old/i.test(texto)) return 'A nova senha precisa ser diferente da atual.';
  if (/weak_password|at least|characters|too short|weak/i.test(texto)) return 'A nova senha é curta ou fraca demais. Use uma senha mais longa, com letras e números.';
  return fraseDeErro(error, 'Tente de novo em instantes.');
}

type ProfRow = {
  id: number;
  nome: string;
  cargo?: string | null;
  nivel_acesso?: string | null;
  foto_url?: string | null;
  created_at?: string;
  precisa_trocar_senha?: boolean | null;
  is_super_admin?: boolean | null;
  /** Registro profissional, impresso na receita e no atestado. */
  conselho?: string | null;
  cro?: string | null;
};

function bootProf(): ProfRow | null {
  const snap = readProfileSession();
  if (!snap?.nome) return null;
  return {
    id: 0,
    nome: snap.nome,
    cargo: snap.cargo ?? '',
    nivel_acesso: snap.nivel_acesso ?? 'comum',
    foto_url: snap.foto_url ?? null,
  };
}

export default function Perfil() {
  const boot = bootProf();
  const jaCarregou = useRef(!!boot);
  const { activeClinic, activeClinicId, refreshClinics } = useClinica();
  const [loading, setLoading] = useState(() => !boot);
  const [salvando, setSalvando] = useState(false);
  const [form, setForm] = useState(() => ({
    nome: boot?.nome ?? '',
    email: '',
    cargo: boot?.cargo ?? '',
    conselho: '',
    cro: '',
    novaSenha: '',
  }));
  const [userId, setUserId] = useState<string | null>(null);
  const [erroPerfil, setErroPerfil] = useState<string | null>(null);
  const [perfil, setPerfil] = useState<ProfRow | null>(() => boot);
  const [fotoUrl, setFotoUrl] = useState<string | null>(() => boot?.foto_url ?? null);
  const fotoExibida = useImagemSdr(fotoUrl);
  const router = useRouter();
  const { showAlert, showConfirm } = useCustomAlert();

  useEffect(() => {
    void carregar();
  }, []);

  async function carregar() {
    const user = await usuarioDaSessao();
    if (!user) {
      jaCarregou.current = true;
      setLoading(false);
      return;
    }
    setUserId(user.id);
    const { data: prof, error } = await tabelas.from('profissionais')
      .select('id, nome, cargo, nivel_acesso, foto_url, created_at, precisa_trocar_senha, is_super_admin, conselho, cro')
      .eq('user_id', user.id)
      .maybeSingle();
    setErroPerfil(error ? fraseDeErro(error, 'Não foi possível carregar seus dados. Confira a internet e tente de novo.') : null);

    if (prof) {
      const merged = {
        ...prof,
        foto_url: prof.foto_url ?? readProfileSession()?.foto_url ?? null,
      } as ProfRow;
      setPerfil(merged);
      setForm({
        nome: merged.nome,
        cargo: merged.cargo || '',
        conselho: merged.conselho || '',
        cro: merged.cro || '',
        email: user.email || '',
        novaSenha: '',
      });
      setFotoUrl(merged.foto_url ?? null);
      writeProfileSession({
        nome: merged.nome,
        cargo: merged.cargo || '',
        nivel_acesso: merged.nivel_acesso || 'comum',
        foto_url: merged.foto_url ?? null,
      });
    } else {
      setForm((f) => ({ ...f, email: user.email || '' }));
    }
    jaCarregou.current = true;
    setLoading(false);
  }

  async function handleFotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    if (!e.target.files?.length || !userId) return;
    setSalvando(true);
    const file = e.target.files[0];

    try {
      const foto = await prepararFotoPaciente(file);
      const publicUrl = await enviarAvatarPerfil(userId, foto);

      // Com o select, a recusa do banco (zero linhas) aparece em vez de "Foto atualizada!".
      const { data: alteradas, error: updErr } = await tabelas.from('profissionais')
        .update({ foto_url: publicUrl })
        .eq('user_id', userId)
        .select('id');
      if (updErr) throw updErr;
      if (!alteradas?.length) throw new Error('A foto não foi trocada. Atualize a página e tente de novo.');

      setFotoUrl(publicUrl);
      setPerfil((p) => (p ? { ...p, foto_url: publicUrl } : p));
      patchProfileSession({ foto_url: publicUrl, nome: form.nome, cargo: form.cargo });
      showAlert('Foto atualizada!', { type: 'success' });
    } catch (error: unknown) {
      showAlert(fraseDoArquivo(error, 'Não foi possível trocar a foto. Confira a internet e tente de novo.'), { type: 'error' });
    } finally {
      setSalvando(false);
      e.target.value = '';
    }
  }

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (!userId || salvando) return;
    // O campo obrigatório do navegador aceita só espaços, e o nome vazio some das listas da agenda.
    const nome = form.nome.trim();
    if (!nome) {
      showAlert('Informe o seu nome.', { type: 'warning' });
      return;
    }
    if (form.novaSenha) {
      // A mesma regra do primeiro acesso, antes de gravar qualquer coisa.
      const problema = validarSenhaNova(form.novaSenha);
      if (problema) {
        showAlert(problema, { type: 'warning' });
        return;
      }
    }
    setSalvando(true);

    const updates: { nome: string; cargo?: string; conselho?: string | null; cro?: string | null } = { nome };
    if (perfil?.nivel_acesso === 'admin') {
      updates.cargo = form.cargo;
    }
    // Só com o perfil lido do banco: antes disso os campos estão vazios porque ninguém sabe, não porque a pessoa apagou.
    if (perfil?.id) {
      updates.conselho = form.conselho.trim() || null;
      updates.cro = form.cro.trim() || null;
    }

    try {
      // Antes o resultado era ignorado e a tela dizia "Perfil atualizado!" mesmo com a gravação recusada.
      const { data: alteradas, error: erroPerfil } = await tabelas.from('profissionais').update(updates).eq('user_id', userId).select('id');
      if (erroPerfil || !alteradas?.length) {
        showAlert(fraseDeErro(erroPerfil, 'Não foi possível salvar o perfil. Confira a internet e tente de novo.'), { type: 'error' });
        return;
      }

      let senhaRecusada = false;
      if (form.novaSenha) {
        const { error } = await supabase.auth.updateUser({ password: form.novaSenha });
        if (error) {
          senhaRecusada = true;
          showAlert('O perfil foi salvo, mas a senha não mudou. ' + fraseErroSenha(error), { type: 'error' });
        } else {
          await gravarVerificadorSenha(form.novaSenha);
          showAlert('Senha atualizada com sucesso!', { type: 'success' });
        }
      }

      setPerfil((p) => (p ? { ...p, ...updates } : p));
      patchProfileSession({
        nome: updates.nome,
        cargo: updates.cargo ?? form.cargo,
        foto_url: fotoUrl,
      });
      // Senha recusada fica no campo para a pessoa corrigir.
      if (senhaRecusada) return;
      setForm((f) => ({ ...f, novaSenha: '' }));
      showAlert('Perfil atualizado!', { type: 'success' });
    } catch (err) {
      showAlert(fraseDeErro(err, 'Não foi possível salvar o perfil. Confira a internet e tente de novo.'), { type: 'error' });
    } finally {
      setSalvando(false);
    }
  }

  async function sair() {
    if (!(await confirmarSaida(showConfirm))) return;
    await encerrarSessao();
    router.push('/login');
  }

  const isAdmin = perfil?.nivel_acesso === 'admin';
  const kpiLoading = loading && !jaCarregou.current;
  const iniciais = useMemo(() => {
    const n = (form.nome || perfil?.nome || '').trim();
    if (!n) return '—';
    return n
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join('');
  }, [form.nome, perfil?.nome]);

  return (
    <div className="w-full space-y-3 px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">Meu perfil</h1>
          <p className="mt-1 text-sm text-neutral-500 sm:text-base">
            {/* No celular o topo da tela já mostra a clínica. */}
            <span className="hidden md:inline">{activeClinic ? getClinicLabel(activeClinic) : 'Sua conta'} · </span>
            Dados pessoais e preferências
          </p>
        </div>
        {/* No celular o Sair fica no fim do cartão: aqui em cima ele ocupava a largura toda e disputava com o título. */}
        <button
          type="button"
          onClick={sair}
          className="hidden h-10 items-center justify-center gap-2 rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 sm:inline-flex"
        >
          <LogOut size={18} /> Sair
        </button>
      </div>

      <div className={`${cardShell} mx-auto w-full max-w-3xl overflow-hidden`}>
        <div className="divide-y divide-black/5">
          <section className={sectionPad}>
            <div className="flex flex-col gap-6 md:flex-row md:items-start">
              <div className="flex shrink-0 flex-col items-center md:items-start">
                <div className="group relative h-28 w-28 overflow-hidden rounded-2xl bg-[#c8f053] ring-2 ring-black/5 sm:h-32 sm:w-32">
                  {fotoExibida ? (
                    <img src={fotoExibida} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-2xl font-bold text-neutral-900">
                      {iniciais !== '—' ? iniciais : <User size={40} />}
                    </span>
                  )}
                  <label className="absolute inset-0 flex cursor-pointer flex-col items-center justify-center bg-black/50 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    {salvando ? <Loader2 className="animate-spin" size={22} /> : <Upload size={22} />}
                    <span className="mt-1 text-[10px] font-semibold">Alterar foto</span>
                    <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handleFotoUpload} disabled={salvando} />
                  </label>
                  {/* Em tela de toque não existe passar o mouse: sem esta marca nada indicava que a foto troca ao tocar. */}
                  <span aria-hidden className="pointer-events-none absolute bottom-1.5 right-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-neutral-900 text-white md:hidden">
                    {salvando ? <Loader2 className="animate-spin" size={14} /> : <Upload size={14} />}
                  </span>
                </div>
                <p className="mt-2 text-center text-[11px] text-neutral-500 md:max-w-[8rem] md:text-left">
                  <span className="md:hidden">Toque na foto para trocar · PNG ou JPG</span>
                  <span className="hidden md:inline">PNG ou JPG · aparece na barra lateral</span>
                </p>
              </div>

              {kpiLoading ? (
                <div className="min-w-0 flex-1 space-y-3">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="h-11 animate-pulse rounded-xl bg-neutral-50" />
                  ))}
                </div>
              ) : erroPerfil && !perfil ? (
                <div className="min-w-0 flex-1 text-sm text-neutral-600">
                  <p>{erroPerfil}</p>
                  <button
                    type="button"
                    onClick={() => void carregar()}
                    className="mt-3 inline-flex h-10 items-center rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50"
                  >
                    Tentar de novo
                  </button>
                </div>
              ) : (
                <form onSubmit={salvar} className="min-w-0 flex-1 space-y-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className={rotulo}>Nome <span className="text-red-500">*</span></label>
                      <input
                        required
                        className={bentoInput}
                        value={form.nome}
                        onChange={(e) => setForm({ ...form, nome: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className={rotuloComIcone}>
                        Cargo {!isAdmin && <Lock size={10} />}
                      </label>
                      <input
                        className={`${bentoInput} ${!isAdmin ? 'cursor-not-allowed bg-neutral-100 text-neutral-500' : ''}`}
                        value={form.cargo}
                        onChange={(e) => setForm({ ...form, cargo: e.target.value })}
                        disabled={!isAdmin}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="grid grid-cols-2 gap-4">
                      <label>
                        <span className={rotulo}>Conselho</span>
                        <input
                          className={bentoInput}
                          value={form.conselho}
                          onChange={(e) => setForm({ ...form, conselho: e.target.value })}
                          maxLength={20}
                          disabled={!perfil?.id}
                          placeholder="Ex.: CRO-SP"
                        />
                      </label>
                      <label>
                        <span className={rotulo}>Número do registro</span>
                        <input
                          className={bentoInput}
                          value={form.cro}
                          onChange={(e) => setForm({ ...form, cro: e.target.value })}
                          maxLength={20}
                          disabled={!perfil?.id}
                          placeholder="Ex.: 12345"
                        />
                      </label>
                    </div>
                    <p className="mt-1.5 text-xs text-neutral-500">Para quem assina receita e atestado: sai impresso ao lado do nome.</p>
                  </div>
                  <div>
                    <label className={rotuloComIcone}>
                      <Mail size={12} /> E-mail
                    </label>
                    <input
                      type="email"
                      disabled
                      className={`${bentoInput} cursor-not-allowed bg-neutral-100 text-neutral-500`}
                      value={form.email}
                    />
                  </div>
                  <div>
                    <label className={rotuloComIcone}>
                      <Lock size={12} /> Nova senha
                    </label>
                    <input
                      type="password"
                      placeholder="Opcional"
                      className={bentoInput}
                      value={form.novaSenha}
                      onChange={(e) => setForm({ ...form, novaSenha: e.target.value })}
                    />
                  </div>
                  <button type="submit" disabled={salvando} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-10 sm:w-auto">
                    {salvando ? <Loader2 className="animate-spin" /> : <><Save size={18} /> Salvar</>}
                  </button>
                </form>
              )}
            </div>
          </section>

          <ArmazenamentoSecao clinicaId={activeClinicId && activeClinicId !== 'all' ? activeClinicId : null} souDono={perfil?.is_super_admin === true} />

          <SecaoGoogleAgenda className={sectionPad} />

          <ConvitesDoPerfil aoMudar={() => { void refreshClinics().catch(() => {}); }} />

          {/* Celular: Sair fecha o cartão, numa linha própria e fácil de achar, longe do título e do Salvar. */}
          <section className="p-2 sm:hidden">
            <button
              type="button"
              onClick={sair}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-md text-sm font-medium text-neutral-700 active:bg-neutral-50"
            >
              <LogOut size={18} /> Sair da conta
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}

function ConvitesDoPerfil({ aoMudar }: { aoMudar: () => void }) {
  const { pendentes, pronto, falhou } = useConvitesRecebidos();
  const { showAlert, showConfirm } = useCustomAlert();
  const { administra } = useModulos();
  const secaoRef = useRef<HTMLElement>(null);
  const [respondendo, setRespondendo] = useState<{ id: number; acao: 'aceitar' | 'recusar' } | null>(null);
  const [retirados, setRetirados] = useState<number[]>([]);
  const lista = pendentes.filter((convite) => !retirados.includes(convite.id));

  // Quem chega pelo e-mail ou por Mensagens (/perfil#convites) cai direto aqui. As seções de cima chegam depois e
  // empurram esta para baixo: rola de novo a cada mudança, até a pessoa mexer na tela ou passarem 3 segundos.
  useEffect(() => {
    const secao = secaoRef.current;
    if (window.location.hash !== '#convites' || !secao?.parentElement) return;
    const olho = new ResizeObserver(() => secao.scrollIntoView({ block: 'start' }));
    olho.observe(secao.parentElement);
    const parar = () => olho.disconnect();
    const relogio = window.setTimeout(parar, 3000);
    window.addEventListener('wheel', parar, { passive: true });
    window.addEventListener('touchstart', parar, { passive: true });
    return () => {
      parar();
      window.clearTimeout(relogio);
      window.removeEventListener('wheel', parar);
      window.removeEventListener('touchstart', parar);
    };
  }, []);

  async function responder(convite: MeuConvite, aceitar: boolean) {
    if (respondendo) return;
    if (!aceitar) {
      const confirmou = await showConfirm(
        `Recusar o convite de ${convite.convidante_nome || 'equipe'} para ${nomesClinicasConvite(convite.clinicas)}? Seus vínculos atuais continuam iguais.`,
        { title: 'Recusar convite', type: 'warning', confirmLabel: 'Recusar convite', cancelLabel: 'Voltar' },
      );
      if (!confirmou) return;
    }
    setRetirados((prev) => (prev.includes(convite.id) ? prev : [...prev, convite.id]));
    setRespondendo({ id: convite.id, acao: aceitar ? 'aceitar' : 'recusar' });
    try {
      await responderConviteEquipe(convite.id, aceitar);
      if (aceitar) {
        void avisarConvitePorEmail(convite.id, 'aceito');
        window.dispatchEvent(new CustomEvent('ortus:clinica-changed'));
        aoMudar();
      }
      avisarConvitesMudaram();
      await showAlert(
        aceitar
          ? `Convite aceito. Você agora também faz parte da equipe de ${nomesClinicasConvite(convite.clinicas)}.`
          : 'Convite recusado. Seus vínculos atuais continuam iguais.',
        { title: aceitar ? 'Convite aceito' : 'Convite recusado', type: 'success' },
      );
    } catch (error) {
      setRetirados((prev) => prev.filter((id) => id !== convite.id));
      await showAlert(
        mensagemErroConvite(error, 'Não foi possível responder ao convite. Tente de novo em instantes.'),
        { title: 'Erro ao responder convite', type: 'error' },
      );
    } finally {
      setRespondendo(null);
    }
  }

  return (
    <section id="convites" ref={secaoRef} className={`${sectionPad} scroll-mt-4`}>
      <h2 className="text-base font-semibold text-neutral-900">Convites</h2>
      {!pronto ? (
        <div className="mt-3 h-10 animate-pulse rounded-md bg-neutral-50" />
      ) : lista.length === 0 && falhou ? (
        <p className="mt-2 text-sm text-neutral-500">
          Não foi possível carregar os convites. Confira a internet.{' '}
          <button type="button" onClick={avisarConvitesMudaram} className="font-medium text-neutral-900 underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-900">
            Tentar de novo
          </button>
        </p>
      ) : lista.length === 0 ? (
        <p className="mt-2 text-sm text-neutral-500">
          Não há convites em aberto.
          {administra() && (
            <>
              {' '}Para convidar alguém, abra{' '}
              <Link href="/ajustes/equipe" className="font-medium text-neutral-900 underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-900">
                Equipe
              </Link>
              .
            </>
          )}
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {lista.map((convite) => {
            const ocupado = respondendo?.id === convite.id;
            return (
              <li key={convite.id} className="rounded-md border border-neutral-200 p-3">
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="min-w-0">
                    <dt className="text-xs font-medium text-neutral-500">Clínica</dt>
                    <dd className="break-words text-sm text-neutral-900">{nomesClinicasConvite(convite.clinicas)}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs font-medium text-neutral-500">Quem convidou</dt>
                    <dd className="break-words text-sm text-neutral-900">{convite.convidante_nome || 'A equipe'}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs font-medium text-neutral-500">Cargo</dt>
                    <dd className="break-words text-sm text-neutral-900">{convite.cargo || 'Não informado'}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs font-medium text-neutral-500">Rede</dt>
                    <dd className="break-words text-sm text-neutral-900">{convite.rede_nome || 'Não informada'}</dd>
                  </div>
                </dl>
                {convite.mensagem ? (
                  <p className="mt-2 break-words text-sm text-neutral-600">{convite.mensagem}</p>
                ) : null}
                <div className="mt-3 grid grid-cols-2 gap-2 sm:flex">
                  <button
                    type="button"
                    onClick={() => { void responder(convite, true); }}
                    disabled={respondendo !== null}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40"
                  >
                    {ocupado && respondendo?.acao === 'aceitar' ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                    Aceitar
                  </button>
                  <button
                    type="button"
                    onClick={() => { void responder(convite, false); }}
                    disabled={respondendo !== null}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-40"
                  >
                    {ocupado && respondendo?.acao === 'recusar' ? <Loader2 size={16} className="animate-spin" /> : <X size={16} />}
                    Recusar
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ArmazenamentoSecao({ clinicaId, souDono = false }: { clinicaId: string | null; souDono?: boolean }) {
  const [resumo, setResumo] = useState<ResumoArmazenamento | null>(null);
  const [erro, setErro] = useState('');

  useEffect(() => {
    let ativo = true;
    const atualizar = () => {
      carregarUsoArmazenamento(clinicaId)
        .then((dados) => { if (ativo) { setResumo(dados); setErro(''); } })
        // Falha de rede ("Failed to fetch") não vai crua para a tela.
        .catch((err: unknown) => { if (ativo) setErro(fraseDeErro(err, 'Não foi possível medir o armazenamento agora.')); });
    };
    atualizar();
    window.addEventListener(EVENTO_ARMAZENAMENTO, atualizar);
    return () => {
      ativo = false;
      window.removeEventListener(EVENTO_ARMAZENAMENTO, atualizar);
    };
  }, [clinicaId]);

  const usos = resumo?.clinicas ?? null;
  if (usos && usos.length === 0 && !erro) return null;

  return (
    <section className={sectionPad}>
      <div className="mb-3 flex items-center gap-2">
        <HardDrive size={16} className="text-neutral-500" />
        <h2 className="text-sm font-semibold text-neutral-900">Armazenamento</h2>
      </div>
      {erro ? (
        <p className="text-sm text-neutral-500">{erro}</p>
      ) : !usos ? (
        <div className="h-12 animate-pulse rounded-xl bg-neutral-50" />
      ) : (
        <div className="space-y-4">
          {usos.map((uso) => {
            const proporcao = uso.limite > 0 ? Math.min(1, uso.usado / uso.limite) : 1;
            const cor = proporcao >= 0.95 ? 'bg-red-500' : proporcao >= 0.8 ? 'bg-amber-500' : 'bg-neutral-900';
            return (
              <div key={uso.clinicaId}>
                <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 break-words text-neutral-700 sm:truncate">{usos.length > 1 ? uso.nome : 'Fotos e documentos da clínica'}</span>
                  <span className="shrink-0 tabular-nums text-neutral-500">
                    {formatarBytes(uso.usado)} de {formatarBytes(uso.limite)}
                  </span>
                </div>
                <div
                  className="h-2.5 w-full overflow-hidden rounded-full bg-neutral-100"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(proporcao * 100)}
                >
                  <div className={`h-full rounded-full transition-[width] duration-500 ${cor}`} style={{ width: `${Math.max(proporcao * 100, uso.usado > 0 ? 1 : 0)}%` }} />
                </div>
                {proporcao >= 0.8 && (
                  <p className={`mt-1.5 text-xs ${proporcao >= 0.95 ? 'text-red-600' : 'text-amber-700'}`}>
                    {proporcao >= 1
                      ? 'Espaço esgotado: novos envios estão bloqueados. Apague arquivos antigos ou fale com o suporte.'
                      : 'Espaço quase no fim. Apague arquivos antigos ou fale com o suporte para aumentar o limite.'}
                  </p>
                )}
              </div>
            );
          })}
          {resumo?.usuario && (() => {
            const { dia, mes, limiteDia, limiteMes } = resumo.usuario;
            const alerta = dia >= limiteDia * 0.8 || (limiteMes > 0 && mes >= limiteMes * 0.8);
            return (
              <p className={`text-xs ${alerta ? 'text-amber-700' : 'text-neutral-500'}`}>
                Seus envios: {formatarBytes(dia)} de {formatarBytes(limiteDia)} em 24 h · {formatarBytes(mes)} de {formatarBytes(limiteMes)} em 30 dias.
              </p>
            );
          })()}
          {resumo && souDono && (
            <p className="text-xs text-neutral-500">
              Conta inteira: {formatarBytesDecimais(resumo.total)} de {formatarBytesDecimais(resumo.teto)}. O envio para ao chegar nesse teto.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
