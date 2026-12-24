import { NextResponse } from 'next/server';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { hashTokenAnamnese } from '@/lib/anamneseLinks';
import { CONFIG_KEYS } from '@/lib/configKeys';
import { MODELOS_PADRAO, type ModeloAnamnese, type RespostaAnamnese } from '@/lib/anamnese';
import { fusoValido, hojeNoFuso } from '@/lib/fuso';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';

type RouteParams = { params: Promise<{ token: string }> };

const JA_PREENCHIDO = 'Este formulário já foi preenchido.';
const SEM_MODELO = 'A clínica mudou este formulário. Peça um link novo a ela.';

/** Resposta é um texto, ou sim/não com um texto. Mais nada entra no prontuário: esta página é aberta. */
function soRespostas(vindas: object): Record<string, RespostaAnamnese> {
  const texto = (v: unknown) => (typeof v === 'string' ? v : '');
  return Object.fromEntries(Object.entries(vindas).flatMap(([pergunta, r]): [string, RespostaAnamnese][] => {
    if (typeof r === 'string') return [[pergunta, r]];
    return r && typeof r === 'object' ? [[pergunta, { sim_nao: texto(r.sim_nao), texto: texto(r.texto) }]] : [];
  }));
}
const respondida = (r: RespostaAnamnese) => Boolean(typeof r === 'string' ? r.trim() : r.sim_nao || r.texto.trim());

async function buscarLink(admin: ReturnType<typeof createSupabaseAdmin>, token: string) {
  const tokenHash = hashTokenAnamnese(token);
  const { data: link, error } = await admin
    .from('anamnese_links')
    .select('*')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error) throw error;
  if (!link) return { error: 'Este link não vale mais. Peça um novo à clínica.', status: 404 as const };
  if (link.usado_em) return { error: JA_PREENCHIDO, status: 410 as const, ja_preenchido: true };
  if (new Date(link.expires_at) < new Date()) return { error: 'Este link venceu. Peça um novo à clínica.', status: 410 as const };

  return { link };
}

async function buscarModelo(admin: ReturnType<typeof createSupabaseAdmin>, clinicaId: number | null, modeloId: string): Promise<ModeloAnamnese | null> {
  if (clinicaId) {
    const { data, error } = await admin
      .from('configuracoes_clinica')
      .select('valor')
      .eq('clinica_id', clinicaId)
      .eq('chave', CONFIG_KEYS.anamnese_modelos)
      .maybeSingle();
    // Sem ler o modelo da clínica não dá para seguir com o padrão: as perguntas podem ser outras.
    if (error) throw error;

    const modelos = (data?.valor as ModeloAnamnese[] | undefined) || [];
    const encontrado = modelos.find((m) => m.id === modeloId);
    if (encontrado) return encontrado;
  }
  return MODELOS_PADRAO.find((m) => m.id === modeloId) || null;
}

export async function GET(_req: Request, { params }: RouteParams) {
  try {
    const { token } = await params;
    const admin = createSupabaseAdmin();
    const result = await buscarLink(admin, token);
    if ('error' in result && result.error) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const { link } = result;
    // O modelo vem da clínica do PACIENTE, não da coluna do link (que já foi gravável pela API).
    const { data: paciente, error: erroPaciente } = await admin
      .from('pacientes')
      .select('nome, clinica_id')
      .eq('id', link.paciente_id)
      .maybeSingle();
    if (erroPaciente) throw erroPaciente;
    const modelo = await buscarModelo(admin, paciente?.clinica_id ? Number(paciente.clinica_id) : null, link.modelo_id);
    if (!modelo) {
      return NextResponse.json({ error: SEM_MODELO }, { status: 404 });
    }

    return NextResponse.json({
      paciente_nome: paciente?.nome || 'Paciente',
      modelo: { id: modelo.id, nome: modelo.nome, perguntas: modelo.perguntas },
      expires_at: link.expires_at,
    });
  } catch (err) {
    await registrarFalha({ origem: 'api/public/anamnese' }, err);
    return NextResponse.json({ error: ERRO_INTERNO }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: RouteParams) {
  try {
    const { token } = await params;
    const admin = createSupabaseAdmin();
    const result = await buscarLink(admin, token);
    if ('error' in result && result.error) {
      return NextResponse.json({ error: result.error, ja_preenchido: result.ja_preenchido }, { status: result.status });
    }

    const { link } = result;
    const body = await req.json().catch(() => ({}));
    const vindas = (body as { respostas?: unknown } | null)?.respostas;

    if (!vindas || typeof vindas !== 'object' || Array.isArray(vindas)) {
      return NextResponse.json({ error: 'Respostas inválidas.' }, { status: 400 });
    }
    if (JSON.stringify(vindas).length > 64_000) {
      return NextResponse.json({ error: 'As respostas estão longas demais. Encurte os textos e envie de novo.' }, { status: 413 });
    }
    const respostas = soRespostas(vindas);
    // O link vale uma vez só: em branco ele se gastaria sem dizer nada à clínica.
    if (!Object.values(respostas).some(respondida)) {
      return NextResponse.json({ error: 'Responda às perguntas antes de enviar.' }, { status: 400 });
    }

    const { data: pacienteDoLink, error: erroPaciente } = await admin.from('pacientes').select('clinica_id, clinicas(fuso_horario)').eq('id', link.paciente_id).maybeSingle();
    if (erroPaciente) throw erroPaciente;
    const modelo = await buscarModelo(admin, pacienteDoLink?.clinica_id ? Number(pacienteDoLink.clinica_id) : null, link.modelo_id);
    if (!modelo) {
      return NextResponse.json({ error: SEM_MODELO }, { status: 404 });
    }

    const { data: reservado, error: erroReserva } = await admin
      .from('anamnese_links')
      .update({ usado_em: new Date().toISOString() })
      .eq('id', link.id)
      .is('usado_em', null)
      .select('id')
      .maybeSingle();
    if (erroReserva) throw erroReserva;
    if (!reservado) {
      return NextResponse.json({ error: JA_PREENCHIDO, ja_preenchido: true }, { status: 410 });
    }

    // O dia é o da clínica: às 22h de Brasília o servidor já está no dia seguinte.
    const daClinica = pacienteDoLink?.clinicas as { fuso_horario?: string | null } | { fuso_horario?: string | null }[] | null | undefined;
    const hoje = hojeNoFuso(fusoValido((Array.isArray(daClinica) ? daClinica[0] : daClinica)?.fuso_horario));
    const { error: anamErr } = await admin.from('paciente_anamneses').insert({
      paciente_id: link.paciente_id,
      legacy_id: `link-${Date.now()}`,
      modelo_id: modelo.id,
      modelo_nome: modelo.nome,
      data: hoje,
      preenchido_por: 'paciente',
      respostas,
      perguntas_snapshot: modelo.perguntas,
    });

    if (anamErr) {
      await admin.from('anamnese_links').update({ usado_em: null }).eq('id', link.id);
      await registrarFalha({ origem: 'api/public/anamnese', extra: { etapa: 'gravar' } }, anamErr);
      return NextResponse.json({ error: ERRO_INTERNO }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    await registrarFalha({ origem: 'api/public/anamnese' }, err);
    return NextResponse.json({ error: ERRO_INTERNO }, { status: 500 });
  }
}
