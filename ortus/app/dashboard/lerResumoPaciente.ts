import { alertasDoPaciente } from '@/lib/alertasClinicos';
import { MODELOS_PADRAO, type PerguntaAnamnese } from '@/lib/anamneseModelos';
import type { AnamnesePaciente } from '@/lib/db/types';
import { carregarFicha, type FichaCarregada } from '@/lib/fichaPaciente';
import { listarMarcacoesOdontograma } from '@/lib/odontogram/marcacoes';
import type { LegacyToothState } from '@/lib/odontogram/types';
import { dados as tabelas } from '@/lib/local/consulta';
import { ROTULO_STATUS_ORCAMENTO, statusEfetivo, type Orcamento } from '@/lib/orcamentos';

function texto(valor: unknown) {
  return typeof valor === 'string' ? valor.trim() : '';
}

function resposta(a: AnamnesePaciente | undefined, campo: RegExp) {
  if (!a) return '';
  const perguntas = Array.isArray(a.perguntas_snapshot) && a.perguntas_snapshot.length
    ? a.perguntas_snapshot as PerguntaAnamnese[]
    : MODELOS_PADRAO.find((m) => m.id === a.modelo_id)?.perguntas;
  const pergunta = perguntas?.find((p) => campo.test(p?.label));
  if (!pergunta) return '';
  const valor = a.respostas?.[pergunta.id];
  if (!valor || typeof valor !== 'object') return texto(valor);
  const { sim_nao, texto: detalhe } = valor as Record<string, unknown>;
  return [texto(sim_nao), texto(detalhe)].filter(Boolean).join(' · ');
}

function arquivosDaFicha({ documentos, ficha }: FichaCarregada) {
  const grupos = new Map<string, number>();
  const contar = (nome: string, n = 1) => grupos.set(nome, (grupos.get(nome) ?? 0) + n);
  for (const doc of documentos) {
    if (doc.cancelado_em) continue;
    if (doc.emitido?.tipo === 'receita') contar('Receitas');
    else if (doc.emitido?.tipo === 'contrato') contar('Contratos');
    else if (doc.emitido?.tipo === 'atestado') contar('Atestados');
    else if (/exame|radiograf|tomograf|panor.mica/i.test(doc.nome)) contar('Exames');
    else if (/termo/i.test(doc.nome)) contar('Termos');
    else if (doc.isImg || doc.tipo?.startsWith('image/')) contar('Imagens');
    else contar('Documentos');
  }
  if (Array.isArray(ficha.hof_fotos) && ficha.hof_fotos.length) contar('Fotos', ficha.hof_fotos.length);
  return [...grupos];
}

// A mesma leitura do prontuário, inclusive para cadastros antigos. Só o resumo fica no painel.
export async function lerResumo(pacienteId: string, clinica: number) {
  const dados = await carregarFicha(pacienteId);
  const { cadastro, ficha, consultas } = dados;
  if (Number(cadastro.clinica_id) !== clinica) throw new Error('Atualize a agenda para conferir a unidade deste paciente.');
  const cpf = texto(cadastro.cpf).replace(/\D/g, '');
  const anamneses = dados.anamneses.filter((a) => !a.cancelado_em);
  const atual = anamneses[0];
  const alertas = alertasDoPaciente(ficha, anamneses);
  const odontograma = Object.entries(ficha.odontograma ?? {}).filter(([, dente]) => dente && typeof dente === 'object');
  const dentes = listarMarcacoesOdontograma(Object.fromEntries(odontograma) as Record<string, LegacyToothState>);
  const pendentes = dentes.filter((d) => d.precisaTratamento);
  const destaque = pendentes[0] ?? dentes[0];
  const tratamentos = dados.tratamentos.filter((t) => t.status !== 'cancelado');
  const concluidos = tratamentos.filter((t) => t.status === 'concluido').length;
  const previsto = tratamentos.find((t) => t.status === 'planejado');
  const evolucoes = dados.evolucoes.filter((e) => !e.cancelado_em).slice(0, 3);
  const visitas = consultas.filter((c) => c.status === 'concluido' || c.status === 'fiado');
  return {
    cpf: cpf.length === 11 ? '•••.•••.' + cpf.slice(6, 9) + '-••' : '',
    email: texto(cadastro.email),
    dataAnamnese: atual?.data || atual?.criado_em,
    alergias: alertas.alergias.join(', '),
    condicoes: alertas.condicoes.join(', ') || resposta(atual, /doen.a sist.mica/i),
    medicamentos: alertas.medicamentos || resposta(atual, /uso cont.nuo de medicamentos/i),
    queixa: resposta(atual, /queixa principal/i) || texto(ficha.queixa_principal),
    odontograma: destaque ? `Dente ${destaque.num} · ${destaque.resumo}${dentes.length > 1 ? ' (+' + (dentes.length - 1) + ')' : ''}` : '',
    total: tratamentos.length,
    concluidos,
    previsto: previsto?.procedimento,
    ultima: texto(visitas[0]?.data_hora),
    evolucoes: evolucoes.map((e) => ({ id: e.id, data: e.data || e.criado_em, texto: e.texto })),
    arquivos: arquivosDaFicha(dados),
  };
}

export async function ultimoOrcamento(pacienteId: string, clinica: number, hoje: string) {
  const { data, error } = await tabelas.from('orcamentos').select('status, validade')
    .eq('paciente_id', pacienteId).eq('clinica_id', clinica)
    .order('created_at', { ascending: false }).limit(1);
  if (error) throw error;
  const ultimo = (data as Pick<Orcamento, 'status' | 'validade'>[] | null)?.[0];
  return ultimo ? ROTULO_STATUS_ORCAMENTO[statusEfetivo(ultimo, hoje)] : null;
}
