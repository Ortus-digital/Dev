import { createHash } from 'node:crypto';
import type { TemplateComunicacao } from '@/lib/configDefaults';
import { aplicarVariaveisDocumento, dataPorExtenso, type DocumentoContexto } from '@/lib/documentVariables';
import { instanteLocal, partesLocais } from '@/lib/fuso';
import type { CanalLembrete } from '@/lib/lembretesModelo';
import type { PedidoEmail } from '../email/email';
import { emailLivre } from '../email/modelos';

/** O lembrete em si: o dia de amanhã, o texto e o resumo do que foi entregue ao provedor. Sem banco e sem rede. */

export type Clinica = {
  id: number; nome: string | null; email: string | null; telefone: string | null; cnpj: string | null;
  rua: string | null; numero: string | null; bairro: string | null; cidade: string | null; uf: string | null;
  fuso: string;
  /** Amanhã, no relógio da clínica: de `inicio` até antes de `fim`. */
  inicio: Date; fim: Date;
  modelos: TemplateComunicacao[];
  /** A assinatura deixa gravar. Em modo de consulta a clínica não manda lembrete. */
  em_dia: boolean;
};
export type Consulta = {
  id: number; clinica_id: number; paciente_id: string; data_hora: string;
  paciente: string | null; email: string | null; telefone: string | null;
  /** `caiu`: uma passada reservou e parou no meio. `lote`: o que ela já tinha entregado ao provedor. */
  marcas: Partial<Record<CanalLembrete, { caiu: boolean; lote: string; desde: string }>> | null;
};
/** Um lembrete a mandar por um canal. */
export type Lembrete = { consulta: Consulta; clinica: Clinica; destino: string; assunto: string; texto: string };

/** Janela [00:00, 24:00) de amanhã no fuso da clínica, e não no do servidor. */
export function janelaDeAmanha(agora: Date, fuso: string): { inicio: Date; fim: Date } {
  const hoje = partesLocais(agora, fuso);
  return {
    inicio: instanteLocal(hoje.ano, hoje.mes, hoje.dia + 1, 0, 0, fuso),
    fim: instanteLocal(hoje.ano, hoje.mes, hoje.dia + 2, 0, 0, fuso),
  };
}

function contexto(consulta: Consulta, clinica: Clinica, agora: Date): DocumentoContexto {
  const dois = (n: number) => String(n).padStart(2, '0');
  const quando = partesLocais(new Date(consulta.data_hora), clinica.fuso);
  const hoje = partesLocais(agora, clinica.fuso);
  return {
    paciente_nome: (consulta.paciente || '').trim().split(/\s+/)[0] || 'paciente',
    clinica_nome: clinica.nome || 'Clínica',
    clinica_telefone: clinica.telefone || '',
    clinica_cnpj: clinica.cnpj || '',
    clinica_endereco: [[clinica.rua, clinica.numero].filter(Boolean).join(', '), clinica.bairro, [clinica.cidade, clinica.uf].filter(Boolean).join('/')].filter(Boolean).join(', '),
    data_consulta: `${dois(quando.dia)}/${dois(quando.mes)}`,
    hora_consulta: `${dois(quando.hora)}:${dois(quando.minuto)}`,
    data: `${dois(hoje.dia)}/${dois(hoje.mes)}/${hoje.ano}`,
    data_extenso: dataPorExtenso(new Date(hoje.ano, hoje.mes - 1, hoje.dia)),
  };
}

export function montarLembrete(consulta: Consulta, clinica: Clinica, modelo: TemplateComunicacao, destino: string, agora: Date): Lembrete {
  const ctx = contexto(consulta, clinica, agora);
  // Variável que o lembrete não tem (o CPF, por exemplo) some do texto, em vez de sair "{{paciente_cpf}}" para o paciente.
  const preencher = (texto: string) => aplicarVariaveisDocumento(texto, ctx).replace(/【[^】]*】|\{\{\s*[\w ]+\s*\}\}/g, '');
  return { consulta, clinica, destino, assunto: preencher(modelo.assunto || 'Lembrete de consulta — {{clinica_nome}}'), texto: preencher(modelo.corpo) };
}

export const emailDoLembrete = ({ clinica, destino, assunto, texto }: Lembrete): PedidoEmail => ({
  para: destino,
  ...emailLivre({ assunto, titulo: `Lembrete de consulta — ${clinica.nome || 'Clínica'}`, texto }),
  responderPara: clinica.email,
  categoria: 'lembrete',
});

const resumoDe = (texto: string) => createHash('sha256').update(texto).digest('hex');

/**
 * O que faz deste o mesmo lembrete: para quem e para quando. Um texto que a clínica mudou nesse meio-tempo não é
 * motivo para escrever de novo ao paciente; um e-mail corrigido, sim.
 */
export const resumoDoLembrete = ({ consulta, destino }: Lembrete): string =>
  resumoDe(`${consulta.id}|${destino.toLowerCase()}|${new Date(consulta.data_hora).toISOString()}`).slice(0, 12);

/** O lote inteiro (o que a Resend reconhece, remetente e texto) e quem está nele. */
export function descreverLote(lote: Lembrete[], canal: CanalLembrete): string {
  const inteiro = canal === 'sms' ? 'sms' : resumoDe(JSON.stringify([process.env.RESEND_FROM_EMAIL, lote.map(emailDoLembrete)]));
  return [inteiro, ...lote.map(resumoDoLembrete)].join(' ');
}
