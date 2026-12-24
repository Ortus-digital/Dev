import { NextResponse } from 'next/server';
import {
  CAMPOS_DA_COPIA, clinicasDaCopia, devolverCopia, excluirCopia, faltaTrazer, fazerCopia, parteParaBaixar, partesParaBaixar, soltarCopias, trazerCopia,
  type Copia,
} from '@/lib/backupServidor';
import { ehSuperAdmin, identificarChamador, type Chamador } from '@/lib/chamadorApi';
import { bancoDesatualizado, fraseDeErro } from '@/lib/fraseDeErro';
import { desktopAtivo } from '@/lib/local/ponte';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Cópias de segurança (Configurações > Backup). Só o dono da plataforma.
 *
 * GET                        → { copias }
 * GET  ?clinicas=<id>        → { clinicas: [{ id, nome, existe }] } (as que estão na cópia)
 * GET  ?partes=<id>          → { partes: [{ id, tabela, linhas }] } (começo do download)
 * GET  ?partes=<id>&parte=<n> → as linhas daquela parte
 * POST { acao: 'criar' }                               → { copia }
 * POST { acao: 'excluir', id }                         → { ok }
 *
 * Devolver leva mais de uma chamada, porque cada uma tem 60 segundos:
 * POST { acao: 'preparar', id }                        → { total, faltam } (repetir até faltam = 0)
 * POST { acao: 'devolver', id, clinica_id, pacientes?, simular } → { total, tabelas, nao_voltaram, religados, pacientes }
 *      clinica_id: número ou 'todas'; pacientes: ids, para devolver só eles
 *      409 com `preparar: true` se a cópia não está inteira no banco
 * POST { acao: 'soltar', id }                          → { ok } (fim: tira do banco o que veio do armazenamento)
 *
 * Criar, devolver, baixar e excluir ficam em audit_log.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const inteiro = (v: unknown) => (/^\d{1,12}$/.test(String(v ?? '')) ? Number(v) : null);
const negar = (error: string, status: number) => NextResponse.json({ error }, { status });

async function exigirDono(req: Request): Promise<Chamador | NextResponse> {
  if (desktopAtivo()) return negar('As cópias de segurança ficam no site do Ortus. Abra o site para usar.', 409);
  try {
    const chamador = await identificarChamador(req);
    if (!chamador) return negar('Sua sessão expirou. Entre de novo.', 401);
    return ehSuperAdmin(chamador) ? chamador : negar('As cópias de segurança são do suporte do Ortus.', 403);
  } catch (erro) {
    return falhar(erro, 'identificar');
  }
}

async function auditar(c: Chamador, acao: string, id: number, detalhes: Record<string, unknown> = {}) {
  const { error } = await c.admin.from('audit_log').insert({
    user_id: c.userId, profissional_nome: c.prof.nome || 'Dono da plataforma', acao, entidade: 'backup', entidade_id: String(id), detalhes,
  });
  if (error) await registrarFalha({ origem: 'api/backup', extra: { etapa: 'auditar' } }, error);
}

async function falhar(erro: unknown, etapa: string) {
  const codigo = (erro as { code?: string } | null)?.code;
  if (codigo === 'P0001') return negar(fraseDeErro(erro, ERRO_INTERNO), 409);
  await registrarFalha({ origem: 'api/backup', extra: { etapa } }, erro);
  if (bancoDesatualizado(erro)) return negar(fraseDeErro(erro, ERRO_INTERNO), 409);
  // Tempo esgotado e tabela em uso: o banco desfez tudo, então dá para repetir.
  if (codigo === '57014') return negar(etapa === 'devolver' ? 'É muita coisa para uma vez só e nada foi mudado. Escolha uma clínica ou só alguns pacientes.' : 'O banco demorou demais para responder. Tente de novo em alguns minutos.', 503);
  if (codigo === '55P03') return negar('O banco está ocupado e nada foi mudado. Espere um minuto e tente de novo.', 503);
  return negar(ERRO_INTERNO, 500);
}

async function lerCopia(c: Chamador, id: number): Promise<Copia | null> {
  const { data, error } = await c.admin.from('backups').select(CAMPOS_DA_COPIA).eq('id', id).maybeSingle();
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return (data as Copia | null) ?? null;
}

export async function GET(req: Request) {
  const c = await exigirDono(req);
  if (c instanceof NextResponse) return c;
  const busca = new URL(req.url).searchParams;
  const semCache = { 'Cache-Control': 'no-store' };
  try {
    const daCopia = inteiro(busca.get('clinicas'));
    if (daCopia != null) return NextResponse.json({ clinicas: await clinicasDaCopia(c.admin, daCopia) }, { headers: semCache });

    const baixar = inteiro(busca.get('partes'));
    if (baixar != null) {
      if (!busca.has('parte')) {
        const partes = await partesParaBaixar(c.admin, baixar);
        await auditar(c, 'baixou', baixar);
        return NextResponse.json({ partes }, { headers: semCache });
      }
      const parte = inteiro(busca.get('parte'));
      if (parte == null) return negar('Escolha uma cópia.', 400);
      const bytes = await parteParaBaixar(c.admin, baixar, parte);
      // Em fluxo e já comprimida: a hospedagem recusa resposta comum acima de 4,5 MB.
      return new NextResponse(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(), {
        headers: { ...semCache, 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip' },
      });
    }

    const { data, error } = await c.admin.from('backups').select(CAMPOS_DA_COPIA).order('criado_em', { ascending: false }).limit(60);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return NextResponse.json({ copias: data || [] }, { headers: semCache });
  } catch (erro) {
    return falhar(erro, 'ler');
  }
}

export async function POST(req: Request) {
  const c = await exigirDono(req);
  if (c instanceof NextResponse) return c;
  const corpo = (await req.json().catch(() => null)) as { acao?: unknown; id?: unknown; clinica_id?: unknown; pacientes?: unknown; simular?: unknown } | null;
  try {
    if (corpo?.acao === 'criar') {
      const nova = await fazerCopia(c.admin, { tipo: 'manual', observacao: `Feita por ${(c.prof.nome || 'dono da plataforma').slice(0, 60)}` });
      await auditar(c, 'criou', nova.id, { linhas: nova.linhas });
      return NextResponse.json({ copia: await lerCopia(c, nova.id) });
    }
    const id = inteiro(corpo?.id);
    if (id == null) return negar('Escolha uma cópia.', 400);
    if (corpo?.acao === 'excluir') {
      const saiu = await excluirCopia(c.admin, id);
      if (!saiu) return negar('Esta cópia já não existe.', 404);
      await auditar(c, 'excluiu', id);
      return NextResponse.json({ ok: true });
    }
    if (corpo?.acao === 'preparar') return NextResponse.json(await trazerCopia(c.admin, id));
    if (corpo?.acao === 'soltar') {
      await soltarCopias(c.admin, id);
      return NextResponse.json({ ok: true });
    }
    if (corpo?.acao === 'devolver') {
      const todas = corpo.clinica_id === 'todas';
      const clinicaId = todas ? null : inteiro(corpo.clinica_id);
      if (!todas && clinicaId == null) return negar('Escolha a clínica.', 400);
      const escolhidos = Array.isArray(corpo.pacientes) ? corpo.pacientes.map(String) : null;
      if (escolhidos && (!escolhidos.length || escolhidos.length > 500 || !escolhidos.every((p) => UUID.test(p)))) return negar('Marque de 1 a 500 pacientes para voltar.', 400);
      const simular = corpo.simular !== false;
      const r = await devolverCopia(c.admin, { id, clinicaId, pacientes: escolhidos, simular });
      if (!simular) await auditar(c, 'restaurou', id, { clinica_id: clinicaId, pacientes: escolhidos?.length ?? null, total: r.total, tabelas: r.tabelas });
      return NextResponse.json(r);
    }
    return negar('Ação desconhecida.', 400);
  } catch (erro) {
    if (faltaTrazer(erro)) return NextResponse.json({ error: 'A cópia ainda não foi trazida inteira. Tente de novo.', preparar: true }, { status: 409 });
    return falhar(erro, String(corpo?.acao || 'gravar').slice(0, 20));
  }
}
