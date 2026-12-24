import { NextResponse } from 'next/server';
import { ehSuperAdmin, identificarChamador, type Chamador } from '@/lib/chamadorApi';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';
import { hojeISO } from '@/lib/saas';
import { gerarSenhaTemporaria } from '@/lib/senhaTemporaria';

/**
 * Clínica nova pelo painel: o login do dentista, a clínica já com a cobrança
 * decidida, a unidade raiz e, se pedida, uma filial. Se um passo falha, o que
 * já nasceu é desfeito.
 */

const ORIGEM = 'api/super-admin/criar-cliente';
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const COBRANCAS = ['automatica', 'manual', 'sem_cobranca'] as const;
type Cobranca = (typeof COBRANCAS)[number];

const recusar = (status: number, error: string) => NextResponse.json({ error }, { status });
const texto = (valor: unknown, maximo: number) => (typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, maximo) : null);

type Criado = { userId?: string; redeId?: string; profissionalId?: number };

async function desfazer(admin: Chamador['admin'], criado: Criado) {
  const { userId, redeId, profissionalId } = criado;
  const passos: Array<() => PromiseLike<{ error: unknown }>> = [];
  if (profissionalId) {
    passos.push(() => admin.from('profissionais_clinicas').delete().eq('profissional_id', profissionalId));
    passos.push(() => admin.from('profissionais').delete().eq('id', profissionalId));
  }
  if (userId) passos.push(() => admin.auth.admin.deleteUser(userId));
  if (redeId) {
    passos.push(() => admin.from('clinicas').delete().eq('rede_id', redeId));
    passos.push(() => admin.from('redes').delete().eq('id', redeId));
  }
  for (const passo of passos) {
    // Um passo que não desfaz não impede os outros; o que sobrou fica registrado.
    try {
      const { error } = await passo();
      if (error) throw error;
    } catch (erro) {
      await registrarFalha({ origem: ORIGEM, extra: { etapa: 'desfazer' } }, erro);
    }
  }
}

export async function POST(req: Request) {
  const criado: Criado = {};
  let admin: Chamador['admin'] | null = null;
  try {
    const chamador = await identificarChamador(req);
    if (!chamador) return recusar(401, 'Sua sessão expirou. Entre de novo.');
    if (!ehSuperAdmin(chamador)) return recusar(403, 'Só os donos da plataforma criam clínicas por aqui.');
    admin = chamador.admin;

    const corpo = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const nomeRede = texto(corpo?.nomeRede, 120);
    const nomeFilial = texto(corpo?.nomeFilial, 120);
    const nomeDono = texto(corpo?.nomeDono, 120);
    const email = (texto(corpo?.emailDono, 254) ?? '').toLowerCase();
    const telefone = texto(corpo?.telefone, 40);
    if (!nomeRede || !nomeDono || !EMAIL.test(email)) return recusar(400, 'Informe o nome da clínica, o nome do dentista e um e-mail válido.');

    // A decisão de cobrança é de quem cria: sem ela, a clínica nasceria sem ninguém cobrar e sem ninguém saber.
    const cobranca = corpo?.cobranca as Cobranca;
    if (!COBRANCAS.includes(cobranca)) return recusar(400, 'Escolha como esta clínica será cobrada.');
    const valor = cobranca === 'sem_cobranca' ? 0 : Math.round(Number(corpo?.valorCentavos));
    if (cobranca !== 'sem_cobranca' && !(valor > 0 && valor <= 100_000_000)) return recusar(400, 'Informe o valor mensal.');
    const dia = Number(corpo?.diaVencimento ?? 10);
    if (!Number.isInteger(dia) || dia < 1 || dia > 28) return recusar(400, 'Escolha um dia de vencimento entre 1 e 28.');
    const { data: plano, error: erroPlano } = await admin
      .from('planos_saas').select('codigo').eq('codigo', texto(corpo?.plano, 40) ?? '').eq('ativo', true).maybeSingle();
    if (erroPlano) throw erroPlano;
    if (!plano) return recusar(400, 'Escolha o plano.');

    // O login vem primeiro: e-mail repetido é a recusa mais comum, e nada mais chega a nascer.
    const senha = gerarSenhaTemporaria();
    const { data: login, error: erroLogin } = await admin.auth.admin.createUser({
      email, password: senha, email_confirm: true, user_metadata: { nome: nomeDono, tenant_owner: true },
    });
    if (erroLogin || !login?.user) {
      if (/already|registered|exists/i.test(erroLogin?.message ?? '')) return recusar(409, 'Já existe uma conta no Ortus com este e-mail. Use outro e-mail para o login do dentista.');
      throw erroLogin ?? new Error('login não criado');
    }
    criado.userId = login.user.id;

    const { data: rede, error: erroRede } = await admin.from('redes').insert({
      nome: nomeRede,
      plano: plano.codigo,
      valor_mensal_centavos: valor,
      dia_vencimento: dia,
      cobranca_automatica: cobranca === 'automatica',
      assinatura_inicio: cobranca === 'automatica' ? hojeISO() : null,
      contato_nome: nomeDono,
      contato_email: email,
      contato_telefone: telefone,
    }).select('id').single();
    if (erroRede) throw erroRede;
    criado.redeId = String(rede.id);

    const unidades = [
      { nome: nomeRede, rede_id: rede.id, is_matriz: true, telefone, email },
      ...(nomeFilial ? [{ nome: nomeFilial, rede_id: rede.id, is_matriz: false, telefone, email }] : []),
    ];
    const { data: clinicas, error: erroClinicas } = await admin.from('clinicas').insert(unidades).select('id');
    if (erroClinicas) throw erroClinicas;

    const { data: prof, error: erroProf } = await admin.from('profissionais').insert({
      user_id: login.user.id, nome: nomeDono, cargo: 'Dono(a) da Clínica', nivel_acesso: 'admin', precisa_trocar_senha: true, is_super_admin: false,
    }).select('id').single();
    if (erroProf) throw erroProf;
    criado.profissionalId = Number(prof.id);

    const { error: erroVinculo } = await admin.from('profissionais_clinicas')
      .insert(clinicas.map((c) => ({ profissional_id: prof.id, clinica_id: c.id })));
    if (erroVinculo) throw erroVinculo;

    // A gravação foi com a chave do servidor: o autor vai escrito, senão a auditoria só diria "Sistema".
    const { error: erroAuditoria } = await admin.from('audit_log').insert({
      user_id: chamador.userId,
      profissional_nome: chamador.prof.nome || 'Painel SaaS',
      acao: 'criou',
      entidade: 'rede',
      entidade_id: criado.redeId,
      detalhes: { origem: 'painel_saas', cobranca, plano: plano.codigo, valor_centavos: valor, unidades: unidades.length },
    });
    if (erroAuditoria) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'auditoria' } }, erroAuditoria);

    return NextResponse.json({ success: true, rede_id: criado.redeId, email, senha_temporaria: senha });
  } catch (erro) {
    if (admin) await desfazer(admin, criado);
    // Limite do plano: a frase do banco é para pessoas.
    const e = erro as { code?: string; message?: string } | null;
    if (e?.code === 'P0001' && e.message) return recusar(409, e.message);
    await registrarFalha({ origem: ORIGEM }, erro);
    return recusar(500, ERRO_INTERNO);
  }
}
