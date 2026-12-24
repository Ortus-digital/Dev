import { NextResponse } from 'next/server';
import { ehSuperAdmin, identificarChamador } from '@/lib/chamadorApi';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';

const ORIGEM = 'api/super-admin/rede';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const recusar = (status: number, error: string) => NextResponse.json({ error }, { status });

/**
 * Apaga uma clínica que ficou sem unidade nenhuma. Com unidade ou com fatura
 * paga, não: o histórico iria junto. Nome, contato e CNPJ mudam por
 * `saas_rede_salvar`, direto da tela.
 */
export async function DELETE(req: Request) {
  try {
    const chamador = await identificarChamador(req);
    if (!chamador) return recusar(401, 'Sua sessão expirou. Entre de novo.');
    if (!ehSuperAdmin(chamador)) return recusar(403, 'Só os donos da plataforma apagam clínicas.');
    const { admin } = chamador;

    const corpo = (await req.json().catch(() => null)) as { id?: unknown } | null;
    const id = typeof corpo?.id === 'string' ? corpo.id.trim().toLowerCase() : '';
    if (!UUID.test(id)) return recusar(400, 'Informe a clínica.');

    const { data: rede, error: erroRede } = await admin.from('redes').select('id, nome').eq('id', id).maybeSingle();
    if (erroRede) throw erroRede;
    if (!rede) return recusar(404, 'Esta clínica já não existe.');

    const [unidades, pagas] = await Promise.all([
      admin.from('clinicas').select('id', { count: 'exact', head: true }).eq('rede_id', id),
      admin.from('faturas').select('id', { count: 'exact', head: true }).eq('rede_id', id).eq('status', 'paga'),
    ]);
    // Contagem que falhou não vale zero.
    if (unidades.error || pagas.error || unidades.count === null || pagas.count === null) throw unidades.error ?? pagas.error ?? new Error('contagem sem resposta');
    if (unidades.count > 0) return recusar(409, 'Esta clínica ainda tem unidades. Mova ou apague as unidades antes.');
    if (pagas.count > 0) return recusar(409, 'Esta clínica tem faturas pagas. Desligue em Cadastro em vez de apagar.');

    const { data: apagada, error } = await admin.from('redes').delete().eq('id', id).select('id');
    if (error) throw error;
    if (!apagada?.length) return recusar(404, 'Esta clínica já não existe.');

    const { error: erroAuditoria } = await admin.from('audit_log').insert({
      user_id: chamador.userId,
      profissional_nome: chamador.prof.nome || 'Painel SaaS',
      acao: 'apagou',
      entidade: 'rede',
      entidade_id: id,
      detalhes: { origem: 'painel_saas', nome: rede.nome },
    });
    if (erroAuditoria) await registrarFalha({ origem: ORIGEM, extra: { etapa: 'auditoria' } }, erroAuditoria);
    return NextResponse.json({ success: true });
  } catch (erro) {
    // Uma unidade chegou entre a conferência e a exclusão: o banco segura.
    if ((erro as { code?: string } | null)?.code === '23503') return recusar(409, 'Esta clínica ainda tem unidades. Mova ou apague as unidades antes.');
    await registrarFalha({ origem: ORIGEM }, erro);
    return recusar(500, ERRO_INTERNO);
  }
}
