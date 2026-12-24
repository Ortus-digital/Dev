'use client';

/**
 * Id do profissional da pessoa logada (para gravar quem criou o orçamento,
 * quem registrou o contato etc.). Lido uma vez por sessão do navegador.
 */
import { useEffect, useState } from 'react';
import { dados as tabelas, usuarioDaSessao } from '@/lib/local/consulta';
import { useModulos } from '@/lib/useModulos';

let cache: { userId: string; id: number | null } | null = null;

export async function meuProfissionalId(): Promise<number | null> {
  const user = await usuarioDaSessao();
  if (!user) return null;
  if (cache && cache.userId === user.id) return cache.id;
  const { data, error } = await tabelas.from('profissionais').select('id').eq('user_id', user.id).maybeSingle();
  // Leitura que falhou não fica guardada: senão tudo o que a pessoa registrasse depois sairia sem autor.
  if (error) return null;
  const id = data && (data as { id?: unknown }).id != null ? Number((data as { id: unknown }).id) : null;
  if (!Number.isFinite(id)) return null;
  cache = { userId: user.id, id };
  return id;
}

/**
 * A pessoa administra esta clínica? Vem do acesso que o AuthGuard já leu
 * (lib/acessoModulos.ts), a mesma regra de user_is_clinic_admin no banco. Só
 * esconde botões: quem decide de verdade é a RLS. Sem clínica, não.
 */
export function useAdminDaClinica(clinicaId: number | null): boolean {
  const { administra } = useModulos();
  return clinicaId !== null && administra(clinicaId);
}

export function useMeuProfissionalId(): number | null {
  const [id, setId] = useState<number | null>(() => cache?.id ?? null);
  useEffect(() => {
    let vivo = true;
    void meuProfissionalId().then((v) => { if (vivo) setId(v); }).catch(() => undefined);
    return () => { vivo = false; };
  }, []);
  return id;
}
