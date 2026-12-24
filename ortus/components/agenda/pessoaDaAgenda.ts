'use client';

import { dados as tabelas, usuarioDaSessao } from '@/lib/local/consulta';
import { lerSessaoCacheUI, modoDados } from '@/lib/local/cliente';
import type { PessoaDaAgenda } from '@/lib/agendaAcesso';

type Perfil = { id?: number | string | null; cargo?: string | null; nivel_acesso?: string | null; is_super_admin?: boolean | null };

/** Quem está usando a agenda. Lança quando a leitura falha: sem saber quem é, a tela não decide de quem é a agenda. */
export async function lerPessoaDaAgenda(): Promise<PessoaDaAgenda> {
  let usuario: string | undefined = (await usuarioDaSessao())?.id;
  let guardado: Perfil | null = null;
  if ((await modoDados()) === 'local') {
    // Sem internet e com o login vencido, vale quem entrou por último neste computador.
    const cache = await lerSessaoCacheUI();
    usuario = usuario ?? cache?.user?.id;
    if (cache?.user?.id === usuario) guardado = (cache?.perfil as Perfil | null | undefined) ?? null;
  }
  if (!usuario) throw Object.assign(new Error('Sua sessão expirou. Entre de novo para continuar.'), { code: 'P0001' });

  const { data, error } = await tabelas.from('profissionais')
    .select('id, cargo, nivel_acesso, is_super_admin')
    .eq('user_id', usuario)
    .maybeSingle();
  // No aplicativo, antes da primeira cópia, o cadastro ainda não está no computador: vale o do último login.
  const perfil = (data as Perfil | null) ?? guardado;
  if (!perfil && error) throw error;
  return {
    profissionalId: perfil?.id == null ? '' : String(perfil.id),
    cargo: perfil?.cargo ?? null,
    // Login sem cadastro de profissional: o banco decide o que ele lê, a tela não filtra nada.
    admin: !perfil || perfil.nivel_acesso === 'admin',
    donoPlataforma: perfil?.is_super_admin === true,
  };
}
