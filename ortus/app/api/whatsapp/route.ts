import { NextResponse } from 'next/server';
import { consultarLocal, lerSessaoLocal } from '@/lib/local/ponte';
import { negarForaDoDesktop } from '@/lib/local/rota';
import { lerTudo } from '@/lib/paginar';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';
import {
  chaveDaClinica, criarRotaWhatsapp, MODULO_DO_WHATSAPP, TUDO,
  type AcessoWhatsapp, type PacienteComTelefone, type PedidoWhatsapp, type Permissoes,
} from '@/lib/whatsappRota';

/**
 * O WhatsApp no aplicativo de computador, com o banco da própria máquina
 * (SQLite) e o serviço que o programa sobe. No site quem atende este endereço é
 * a API (api/src/whatsapp); aqui, fora do aplicativo, ele não existe. O que a
 * rota faz, igual nos dois, está em lib/whatsappRota.ts.
 */

const rota = criarRotaWhatsapp({
  registrar: registrarFalha,
  lerPacientes: (clinicaId) => lerTudo<PacienteComTelefone>(async (de, ate) => ({
    data: await consultarLocal<PacienteComTelefone>('pacientes', {
      filtros: [{ col: 'clinica_id', op: 'eq', valor: Number(clinicaId) }, { col: 'telefone', op: 'notnull' }],
      ordem: [{ col: 'id', asc: true }],
      limite: ate - de + 1,
      offset: de,
    }),
    error: null,
  })),
});

const recusar = (status: number, erro: string) => NextResponse.json({ erro }, { status });

/** De quem é o login da janela. Quem prova que o pedido veio dela é o proxy.ts. */
function usuarioDoToken(token: string): string | null {
  try {
    const { sub } = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

/** O que a pessoa pode, pelo banco deste computador. `null` = sem vínculo com a clínica; 'conferindo' = outra pessoa acabou de entrar. */
async function permissoesDaPessoa(token: string, clinicaId: string): Promise<Permissoes | 'conferindo' | null> {
  const sessao = await lerSessaoLocal();
  // `precisa_entrar`: o site recusou este login (senha trocada, acesso encerrado).
  if (!sessao?.user?.id || sessao.precisa_entrar) return null;
  if (token !== sessao.access_token && usuarioDoToken(token) !== sessao.user.id) return null;
  // O que está no computador ainda é de quem usava antes (mesma regra de lib/local/rota.ts).
  if (sessao.acesso_pronto === false) return 'conferindo';

  const [prof] = await consultarLocal<{ id: number; nivel_acesso?: string | null; is_super_admin?: boolean | null; ativo?: boolean | null }>('profissionais', {
    filtros: [{ col: 'user_id', op: 'eq', valor: sessao.user.id }], limite: 1,
  });
  // Conta desligada pela clínica: a mesma regra do site.
  if (prof?.ativo === false) return null;
  if (prof?.is_super_admin === true) return TUDO;
  if (prof) {
    const daPessoa = [{ col: 'profissional_id', op: 'eq', valor: prof.id }, { col: 'clinica_id', op: 'eq', valor: Number(clinicaId) }];
    const [vinculo] = await consultarLocal<{ convidado?: boolean | null }>('profissionais_clinicas', { filtros: daPessoa, limite: 1 });
    if (vinculo) {
      // Mesma regra da tela (ClinicaContext): só `true` marca o convidado. Linha
      // que desceu para o SQLite antes de a coluna existir chega com null.
      if (prof.nivel_acesso === 'admin' && vinculo.convidado !== true) return TUDO;
      const [modulo] = await consultarLocal<{ pode_acessar?: boolean | null }>('permissoes_modulos', {
        filtros: [...daPessoa, { col: 'modulo', op: 'eq', valor: MODULO_DO_WHATSAPP }], limite: 1,
      });
      return { podeConectar: false, podeConversar: modulo?.pode_acessar === true };
    }
  }
  // Perfil ou vínculo que ainda não desceu para o SQLite: a lista de clínicas do
  // login prova o vínculo, mas não diz cargo nem módulos. Falha fechada.
  if ((sessao.clinicas || []).some((c) => String(c.id) === clinicaId)) return { podeConectar: false, podeConversar: false };
  return null;
}

async function exigirAcesso(req: Request, pedida: unknown): Promise<NextResponse | AcessoWhatsapp> {
  const [tipo, token] = (req.headers.get('authorization') || '').split(' ');
  if (tipo !== 'Bearer' || !token) return recusar(401, 'Sua sessão expirou. Entre de novo.');
  const clinicaId = chaveDaClinica(pedida);
  if (!clinicaId) return recusar(400, 'Clínica inválida.');
  let permissoes: Awaited<ReturnType<typeof permissoesDaPessoa>>;
  try {
    permissoes = await permissoesDaPessoa(token, clinicaId);
  } catch (erro) {
    await rota.anotar('sessao_local', clinicaId, erro);
    return recusar(503, 'Não foi possível confirmar a sessão neste computador.');
  }
  if (!permissoes) return recusar(403, 'Sem permissão para esta clínica.');
  if (permissoes === 'conferindo') return recusar(503, 'Conferindo o seu acesso. Espere alguns segundos e tente de novo.');
  return { clinicaId, ...permissoes };
}

async function atender(como: 'consultar' | 'executar', req: Request, pedido: PedidoWhatsapp & { clinicaId?: unknown }): Promise<NextResponse> {
  const fora = negarForaDoDesktop();
  if (fora) return fora;
  try {
    const acesso = await exigirAcesso(req, pedido.clinicaId);
    if (acesso instanceof NextResponse) return acesso;
    const { status, corpo } = await rota[como](acesso, pedido);
    return NextResponse.json(corpo, { status });
  } catch (erro) {
    await rota.anotar(`inesperada_${como}`, pedido.clinicaId, erro);
    return recusar(500, ERRO_INTERNO);
  }
}

export async function GET(req: Request) {
  return atender('consultar', req, Object.fromEntries(new URL(req.url).searchParams));
}

export async function POST(req: Request) {
  const corpo: unknown = await req.json().catch(() => null);
  return atender('executar', req, corpo && typeof corpo === 'object' ? corpo : {});
}
