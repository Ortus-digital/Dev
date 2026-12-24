'use client';

/**
 * Um caminho só para marcar, remarcar e excluir consulta: confere o horário quando ele mudou, oferece encaixar,
 * grava (nuvem ou computador) e avisa as telas. O popup de agendamento usa este.
 */
import { useCallback } from 'react';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { dados as tabelas } from '@/lib/local/consulta';
import { acharSemResposta, incluirSemDobrar } from '@/lib/db/inclusao';
import { conferirHorario, recusaDeHorario } from '@/lib/conflitoAgenda';
import { colunasQueMudaram, linhaDaConsulta, type ConsultaOriginal, type ConsultaParaGravar } from '@/lib/linhaConsulta';
import { precisaConferir } from '@/lib/regrasHorario';

/** `linha` é o que ficou gravado: serve ao popup que grava e continua aberto. */
export type ResultadoMarcar = { situacao: 'salva'; id: number; linha: Record<string, unknown> } | { situacao: 'desistiu' };

/** Frase para pessoas; o código P0001 faz fraseDeErro deixá-la passar. */
const comFrase = (frase: string, causa?: unknown) => Object.assign(new Error(frase, { cause: causa }), { code: 'P0001' });

function traduzir(erro: { message?: string; code?: string }): unknown {
  if (/paciente não pertence/i.test(erro.message || '')) {
    return comFrase('Este paciente é de outra rede. Escolha um paciente da clínica selecionada.', erro);
  }
  // O cadastro foi excluído em outro computador enquanto o popup estava aberto.
  if (erro.code === '23503' && /paciente/i.test(erro.message || '')) {
    return comFrase('Este paciente não existe mais. Escolha outro ou cadastre de novo.', erro);
  }
  return erro;
}

const avisarTelas = () => window.dispatchEvent(new CustomEvent('ortus:agenda-changed'));

/** A gravação vale só se a consulta ainda estiver na situação que a tela mostrou. */
function naSituacao(consulta: ReturnType<typeof tabelas.from>, status: string | null | undefined) {
  return status == null ? consulta.is('status', null) : consulta.eq('status', status);
}

/**
 * Edição ou exclusão que não devolve linha não gravou nada, e o banco não diz por quê: a consulta foi excluída, mudou
 * de situação (alguém recebeu, por exemplo) ou a regra de acesso barrou.
 */
async function semLinha(id: number | string, status: string | null | undefined, acao: 'alterar' | 'excluir'): Promise<Error> {
  const { data, error } = await tabelas.from('agendamentos').select('id, status').eq('id', id).maybeSingle();
  avisarTelas(); // a agenda que está atrás relê e mostra a consulta como ela está agora
  if (!error && !data) return comFrase('Esta consulta não existe mais. Atualize a agenda.');
  if (!error && ((data as { status?: string | null }).status ?? null) === (status ?? null)) return comFrase(`Você não tem permissão para ${acao} esta consulta.`);
  return comFrase(`Esta consulta mudou em outra tela. Atualize a agenda e confira antes de ${acao === 'excluir' ? 'excluir' : 'salvar'}.`);
}

/** O que diz que duas consultas novas são a mesma. */
const IGUAIS = ['clinica_id', 'paciente_id', 'profissional_id', 'data_hora', 'procedimento', 'status'];

async function gravar(c: ConsultaParaGravar, encaixe: boolean, original: ConsultaOriginal | null) {
  const linha = linhaDaConsulta(c, encaixe, original);
  if (!c.id) {
    const gravada = await incluirSemDobrar('agendamentos', linha, IGUAIS)
      .catch((erro) => { throw traduzir(erro); });
    const id = Number(gravada.id);
    if (!Number.isFinite(id)) throw comFrase('A consulta não foi gravada. Atualize a agenda e confira antes de marcar de novo.');
    return { id, linha };
  }

  const id = Number(c.id);
  const mudou = original ? colunasQueMudaram(linha, original) : linha;
  if (Object.keys(mudou).length === 0) return { id, linha };
  const { data, error } = await naSituacao(tabelas.from('agendamentos').update(mudou).eq('id', id), original?.status).select('id');
  if (error) throw traduzir(error);
  if (!Array.isArray(data) || data.length === 0) throw await semLinha(id, original?.status, 'alterar');
  return { id, linha };
}

export function useMarcarConsulta() {
  const { showConfirm } = useCustomAlert();

  return useCallback(async (c: ConsultaParaGravar, original: ConsultaOriginal | null = null): Promise<ResultadoMarcar> => {
    const perguntar = (titulo: string, mensagem: string) => showConfirm(mensagem, {
      title: titulo, type: 'warning', confirmLabel: 'Encaixar mesmo assim', cancelLabel: 'Escolher outro horário',
    });

    const depois = {
      data_hora: new Date(`${c.data}T${c.hora}:00`).toISOString(),
      duracao_minutos: c.duracao,
      profissional_id: c.profissional_id,
      status: c.status,
    };
    // A internet caiu depois de enviar, e a consulta já está na agenda: conferir o horário acharia ela mesma e ofereceria encaixar outra.
    const jaEsta = c.id ? null : await acharSemResposta('agendamentos', linhaDaConsulta(c, false, null), IGUAIS);
    if (jaEsta) {
      avisarTelas();
      return { situacao: 'salva', id: Number(jaEsta.id), linha: linhaDaConsulta(c, jaEsta.encaixe === true, null) };
    }
    // Sem mudar de lugar na agenda, o encaixe continua como estava.
    let encaixe = original?.encaixe === true;
    if (precisaConferir(original, depois)) {
      encaixe = false;
      const aviso = await conferirHorario({
        clinicaId: c.clinica_id, profissionalId: c.profissional_id, profissional: c.profissional,
        data: c.data, hora: c.hora, duracao: c.duracao, ignorarId: c.id,
      });
      if (aviso) {
        if (!(await perguntar(aviso.titulo, aviso.mensagem))) return { situacao: 'desistiu' };
        // Google e expediente só existem na tela. Com encaixe ligado o banco deixaria de conferir as consultas.
        encaixe = aviso.motivos.includes('ocupado');
      }
    }

    let gravada: { id: number; linha: Record<string, unknown> };
    try {
      gravada = await gravar(c, encaixe, original);
    } catch (erro) {
      // O banco viu o que a tela não via: outra unidade, ou alguém que marcou neste instante.
      const recusa = recusaDeHorario(erro);
      if (!recusa || encaixe) throw erro;
      if (!(await perguntar('Horário ocupado', recusa))) return { situacao: 'desistiu' };
      gravada = await gravar(c, true, original);
    }
    avisarTelas();
    return { situacao: 'salva', ...gravada };
  }, [showConfirm]);
}

/** Exclui a consulta, se ela ainda estiver na situação que a tela mostrou. */
export async function excluirConsulta(id: number | string, status: string | null | undefined): Promise<void> {
  const { data, error } = await naSituacao(tabelas.from('agendamentos').delete().eq('id', id), status).select('id');
  if (error) throw traduzir(error);
  if (!Array.isArray(data) || data.length === 0) throw await semLinha(id, status, 'excluir');
  // Avisa a agenda e o envio ao Google, que tira o evento na hora.
  avisarTelas();
}
