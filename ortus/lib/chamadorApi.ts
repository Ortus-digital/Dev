import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import type { ModuleName } from '@/lib/types/permissions';

type Admin = ReturnType<typeof createSupabaseAdmin>;
export type Chamador = {
  admin: Admin;
  userId: string;
  email: string | null;
  prof: { id: number; nome: string | null; nivel_acesso: string | null; is_super_admin: boolean | null };
};

type Vinculo = { clinica_id: number | string; convidado?: boolean | null };

/**
 * Quem está chamando a rota, pelo token da sessão. null = sem login válido, sem perfil ou com a conta desligada.
 * Lança quando o login ou o banco não respondem: a rota diz que falhou, em vez de mandar a pessoa entrar de novo.
 */
export async function identificarChamador(req: Request): Promise<Chamador | null> {
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return null;
  const admin = createSupabaseAdmin();
  const { data, error } = await admin.auth.getUser(token);
  if (error && (!error.status || error.status >= 500)) throw error;
  if (error || !data?.user) return null;
  const { data: prof, error: erroProf } = await admin
    .from('profissionais')
    .select('id, nome, nivel_acesso, is_super_admin, ativo')
    .eq('user_id', data.user.id)
    .maybeSingle();
  if (erroProf) throw erroProf;
  // Conta desligada não entra em rota nenhuma, a mesma regra das funções de acesso do banco.
  if (!prof || prof.ativo === false) return null;
  return { admin, userId: data.user.id, email: data.user.email ?? null, prof: prof as Chamador['prof'] };
}

/**
 * Vínculos do chamador. `convidado` marca a clínica em que a pessoa entrou
 * por convite de outra rede (migration 20261121_seguranca_reforco).
 */
async function vinculosDoChamador(chamador: Chamador): Promise<Vinculo[]> {
  const completo = await chamador.admin
    .from('profissionais_clinicas')
    .select('clinica_id, convidado')
    .eq('profissional_id', chamador.prof.id);
  if (!completo.error) return (completo.data || []) as Vinculo[];
  if (completo.error.code !== '42703') throw completo.error;
  // Coluna ausente = migration de reforço ainda não aplicada neste banco.
  // Falha fechada: sem saber quem é convidado, ninguém é tratado como admin.
  const basico = await chamador.admin
    .from('profissionais_clinicas')
    .select('clinica_id')
    .eq('profissional_id', chamador.prof.id);
  if (basico.error) throw basico.error;
  return ((basico.data || []) as Vinculo[]).map((v) => ({ ...v, convidado: true }));
}

export async function clinicasDoChamador(chamador: Chamador) {
  const vinculos = await vinculosDoChamador(chamador);
  return new Set(vinculos.map((v) => String(v.clinica_id)));
}

/** O chamador trabalha nesta clínica (como membro da casa ou convidado)? */
export async function temAcessoAClinica(chamador: Chamador, clinicaId: string | number): Promise<boolean> {
  if (chamador.prof.is_super_admin === true) return true;
  return (await clinicasDoChamador(chamador)).has(String(clinicaId));
}

/**
 * Clínicas em que o chamador é administrador de verdade: nível `admin` no
 * perfil E vínculo que não veio de convite. É a mesma regra da função
 * `user_is_clinic_admin` do banco — as duas pontas têm que concordar.
 */
export async function clinicasQueAdministra(chamador: Chamador): Promise<Set<string>> {
  if (chamador.prof.nivel_acesso !== 'admin') return new Set();
  const vinculos = await vinculosDoChamador(chamador);
  return new Set(vinculos.filter((v) => v.convidado !== true).map((v) => String(v.clinica_id)));
}

export async function ehAdminDaClinica(chamador: Chamador, clinicaId: string | number): Promise<boolean> {
  if (chamador.prof.is_super_admin === true) return true;
  return (await clinicasQueAdministra(chamador)).has(String(clinicaId));
}

export function ehSuperAdmin(chamador: Chamador) {
  return chamador.prof.is_super_admin === true;
}

/**
 * O chamador pode usar algum destes módulos nesta clínica? É a regra de
 * `user_tem_algum_modulo` no banco: dono da plataforma e administrador da
 * clínica sempre; os demais, só com o módulo ligado, e sem linha é não.
 * Lança quando a leitura falha: na dúvida a rota não entrega nem grava.
 */
export async function temAlgumModulo(
  chamador: Chamador, clinicaId: string | number, modulos: ModuleName[],
): Promise<boolean> {
  if (await ehAdminDaClinica(chamador, clinicaId)) return true;
  if (!(await temAcessoAClinica(chamador, clinicaId))) return false;
  const { data, error } = await chamador.admin
    .from('permissoes_modulos')
    .select('modulo')
    .eq('profissional_id', chamador.prof.id)
    .eq('clinica_id', clinicaId)
    .eq('pode_acessar', true)
    .in('modulo', modulos);
  if (error) throw error;
  return (data || []).length > 0;
}
