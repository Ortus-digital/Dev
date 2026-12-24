import { NextResponse } from 'next/server';
import { gerarTokenAnamnese, hashTokenAnamnese } from '@/lib/anamneseLinks';
import { identificarChamador, temAcessoAClinica, temAlgumModulo } from '@/lib/chamadorApi';
import { escritaBarrada } from '@/lib/escritaLiberada';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';
import { origemDoApp, SEM_ENDERECO } from '@/lib/origemApp';

const LINK_VALIDADE_HORAS = 72;

export async function POST(req: Request) {
  try {
    const chamador = await identificarChamador(req);
    if (!chamador) return NextResponse.json({ error: 'Sua sessão expirou. Entre de novo.' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const { paciente_id, modelo_id } = body as { paciente_id?: string | number; modelo_id?: string };
    if (!paciente_id || !modelo_id) {
      return NextResponse.json({ error: 'paciente_id e modelo_id são obrigatórios.' }, { status: 400 });
    }

    const { data: paciente, error: pacErr } = await chamador.admin
      .from('pacientes')
      .select('id, clinica_id')
      .eq('id', paciente_id)
      .maybeSingle();

    // 22P02: o que veio não é um id de paciente. Outra falha é do banco, e não quer dizer que o paciente não existe.
    if (pacErr && pacErr.code !== '22P02') throw pacErr;

    // A clínica do link é a do PACIENTE, lida no banco; a do corpo não vale.
    // Paciente inexistente e paciente de outra clínica respondem igual.
    const clinicaDoPaciente = paciente?.clinica_id ?? null;
    if (!paciente || clinicaDoPaciente == null || !(await temAcessoAClinica(chamador, clinicaDoPaciente))) {
      return NextResponse.json({ error: 'Paciente não encontrado.' }, { status: 404 });
    }

    // O link grava na ficha: pede o mesmo módulo que o banco pede para `anamnese_links`.
    if (!(await temAlgumModulo(chamador, clinicaDoPaciente, ['ficha_paciente']))) {
      return NextResponse.json({ error: 'Seu acesso não inclui a ficha do paciente nesta clínica.' }, { status: 403 });
    }
    // Sem o endereço do site o link não abriria: diz antes de criar.
    const origem = origemDoApp(req);
    if (!origem) return NextResponse.json({ error: SEM_ENDERECO }, { status: 503 });

    // anamnese_links é barrada pelo gatilho do modo de consulta, mas a chave de serviço passa por ele.
    const barrada = await escritaBarrada(chamador.admin, clinicaDoPaciente);
    if (barrada) return barrada;

    const plainToken = gerarTokenAnamnese();
    const expiresAt = new Date(Date.now() + LINK_VALIDADE_HORAS * 60 * 60 * 1000).toISOString();

    const { error: insertErr } = await chamador.admin.from('anamnese_links').insert({
      paciente_id: paciente.id,
      clinica_id: clinicaDoPaciente,
      modelo_id: String(modelo_id).slice(0, 80),
      token_hash: hashTokenAnamnese(plainToken),
      expires_at: expiresAt,
    });
    if (insertErr) {
      await registrarFalha({ origem: 'api/anamnese/gerar-link', clinicaId: clinicaDoPaciente }, insertErr);
      return NextResponse.json({ error: ERRO_INTERNO }, { status: 500 });
    }

    return NextResponse.json({ url: `${origem}/anamnese/${plainToken}`, expires_at: expiresAt });
  } catch (err) {
    await registrarFalha({ origem: 'api/anamnese/gerar-link' }, err);
    return NextResponse.json({ error: ERRO_INTERNO }, { status: 500 });
  }
}
