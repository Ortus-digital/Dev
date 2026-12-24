import { formatarDataHora, motivoLegivel } from '@/lib/saas';

/**
 * Regras da aba Operação, sem React: as rotinas que o painel acompanha e o que
 * cada alerta do vigia quer dizer para quem cuida da plataforma.
 *
 * O texto técnico (o nome do que falta no servidor, a mensagem do banco) não
 * aparece na tela. Ele sai pelo botão "Copiar detalhe", para mandar a quem
 * mexe no servidor.
 */

export type Rotina = { id: string; rotulo: string; toleranciaHoras: number };

/** Os mesmos nomes de lib/rotinas.ts. A tolerância é a do agendador da Vercel, o mais folgado dos dois. */
export const ROTINAS: Rotina[] = [
  { id: 'lembretes', rotulo: 'Lembretes de consulta', toleranciaHoras: 20 },
  { id: 'assinaturas', rotulo: 'Assinaturas e cobranças', toleranciaHoras: 20 },
  { id: 'backup', rotulo: 'Cópia de segurança', toleranciaHoras: 26 },
  { id: 'vigia', rotulo: 'Vigia da operação', toleranciaHoras: 16 },
  { id: 'rapida', rotulo: 'Rotina rápida', toleranciaHoras: 14 },
];

export type Execucao = { rotina: string; iniciou_em: string; terminou_em: string | null; ok: boolean | null };
export type EstadoDaRotina = { texto: string; tom: 'bom' | 'espera' | 'ruim' };

/** Cada passada dura no máximo 2 minutos: aberta há mais de 20, foi interrompida. */
const INTERROMPIDA_MS = 20 * 60_000;

export function estadoDaRotina(rotina: Rotina, ultima: Execucao | null, agora = Date.now()): EstadoDaRotina {
  if (!ultima) return { texto: 'Nunca rodou', tom: 'ruim' };
  const quando = formatarDataHora(ultima.iniciou_em);
  const passou = agora - new Date(ultima.iniciou_em).getTime();
  if (passou > rotina.toleranciaHoras * 3_600_000) return { texto: `Sem sinal desde ${quando}`, tom: 'ruim' };
  if (ultima.ok === false) return { texto: `Falhou em ${quando}`, tom: 'ruim' };
  if (!ultima.terminou_em) {
    return passou > INTERROMPIDA_MS
      ? { texto: `Não terminou (começou ${quando})`, tom: 'ruim' }
      : { texto: 'Rodando agora', tom: 'espera' };
  }
  return { texto: `Ok em ${quando}`, tom: 'bom' };
}

export type Alerta = { chave: string; parado_desde: string; avisado_em: string | null; detalhe: string | null };

export type AlertaLido = {
  titulo: string;
  texto: string;
  /** configuracao = o Ortus funciona, só falta completar algo no servidor. */
  grupo: 'problema' | 'configuracao';
  /** Aba do painel em que se resolve, quando há uma. */
  aba: 'assinaturas' | 'integracoes' | null;
};

type Explicacao = { titulo: string; texto: string; aba?: AlertaLido['aba'] };

/** Chaves de lib/configServidor.ts. `config:` faz falta de verdade; `aviso:` é só o que falta completar. */
const CONFIGURACAO: Record<string, Explicacao> = {
  'config:supabase': { titulo: 'Ligação com o banco', texto: 'O site não está ligado ao banco de dados. Nada funciona até isso ser definido no servidor.' },
  'config:agendador': { titulo: 'Rotinas agendadas', texto: 'Falta a senha das rotinas no servidor: lembretes, cobranças e cópia de segurança não rodam.' },
  'config:endereco': { titulo: 'Endereço do site', texto: 'O servidor não sabe o próprio endereço: os links de e-mail, de anamnese e de pagamento não têm para onde apontar.' },
  'aviso:endereco': { titulo: 'Endereço do site', texto: 'Os links usam o endereço provisório da hospedagem. Defina o endereço próprio do Ortus no servidor e publique de novo.' },
  'config:email': { titulo: 'Envio de e-mail', texto: 'O envio de e-mail não está ligado: não saem lembretes, convites, cobranças, link de acesso nem estes alertas.' },
  'config:cifra': { titulo: 'Segredos guardados', texto: 'O servidor não abre mais as credenciais de Integrações nem as conexões do Google Agenda. Volte a chave antiga ou salve as credenciais de novo; cada profissional reconecta o Google.', aba: 'integracoes' },
  'aviso:cifra': { titulo: 'Segredos guardados', texto: 'Falta no servidor a chave que protege os segredos: não dá para guardar credenciais em Integrações nem ligar o Google Agenda.' },
  'config:pagamento': { titulo: 'Pagamento pela internet', texto: 'Há clínica em cobrança automática e o pagamento está fora: a fatura é criada, mas o e-mail dela só sai quando o Mercado Pago estiver pronto. Enquanto isso ninguém entra em modo de consulta por atraso.', aba: 'integracoes' },
  'aviso:pagamento': { titulo: 'Pagamento pela internet', texto: 'A venda pela página está fechada: o Mercado Pago ainda não está pronto.', aba: 'integracoes' },
  'config:arquivos': { titulo: 'Arquivos', texto: 'O armazenamento de arquivos está configurado pela metade no servidor: enviar e abrir arquivos pode falhar.' },
  'aviso:arquivos': { titulo: 'Arquivos', texto: 'O armazenamento próprio não está ligado: os arquivos ficam no do banco, e a cópia de segurança, só dentro dele.' },
  'aviso:google': { titulo: 'Google Agenda', texto: 'Está ligado, mas sem as credenciais inteiras: ninguém consegue conectar a agenda.', aba: 'integracoes' },
  'aviso:sms': { titulo: 'SMS', texto: 'O envio de SMS está configurado pela metade no servidor.' },
  'aviso:destinatarios': { titulo: 'Quem recebe os alertas', texto: 'Não há uma lista própria: os alertas vão para o e-mail de login dos donos. Se o banco cair, não há para quem mandar.' },
  'aviso:suporte': { titulo: 'Contato do suporte', texto: 'O WhatsApp do suporte não está definido no servidor: as telas não mostram o número.' },
};

const DA_COBRANCA: Record<string, string> = {
  pagamento: 'Pagamento a conferir',
  compra: 'Compra paga sem conta',
  acesso: 'Link de acesso que não saiu',
  cobranca_emails: 'E-mails de cobrança que não saíram',
};

const TITULOS: Record<string, string> = {
  falhas: 'Falhas do servidor',
  whatsapp: 'WhatsApp em servidor',
  banco: 'Banco de dados',
};

/** O que o alerta diz, em palavras. O `detalhe` do vigia já é frase; daqui sai sem nome interno e sem repetir o título. */
export function lerAlerta(alerta: Pick<Alerta, 'chave' | 'detalhe'>): AlertaLido {
  const [tipo, resto = ''] = alerta.chave.split(':');
  const grupo = tipo === 'aviso' ? 'configuracao' : 'problema';
  const conhecida = CONFIGURACAO[alerta.chave];
  if (conhecida) return { titulo: conhecida.titulo, texto: conhecida.texto, grupo, aba: conhecida.aba ?? null };

  const titulo = tipo === 'rotina'
    ? ROTINAS.find((r) => r.id === resto)?.rotulo ?? 'Rotina agendada'
    : DA_COBRANCA[tipo] ?? TITULOS[tipo] ?? (tipo === 'config' || tipo === 'aviso' ? 'Configuração do servidor' : 'Alerta do servidor');
  const detalhe = motivoLegivel(alerta.detalhe);
  const [antes, ...depois] = detalhe.split(': ');
  const semTitulo = depois.length > 0 && antes.length < 60 && /^(Rotina|Lembretes|Assinaturas|Cópia|Falhas|Gateway)/.test(antes) ? depois.join(': ') : detalhe;
  return {
    titulo,
    texto: semTitulo ? semTitulo.charAt(0).toUpperCase() + semTitulo.slice(1) : 'O vigia achou um problema aqui. Copie o detalhe e mande para quem cuida do servidor.',
    grupo,
    aba: tipo in DA_COBRANCA ? 'assinaturas' : null,
  };
}

export type Falha = { origem: string; criado_em: string; mensagem: string; codigo: string | null; onde: string | null };

const PARTES_DO_SERVIDOR: [RegExp, string][] = [
  [/lembretes/, 'Lembretes de consulta'],
  [/backup/, 'Cópia de segurança'],
  [/^(rotina\/vigia|api\/saude|alertas)/, 'Vigia da operação'],
  [/^rotina\/rapida/, 'Rotina rápida'],
  [/assinatura|pagamento/, 'Assinaturas e cobranças'],
  [/google/, 'Google Agenda'],
  [/whatsapp/, 'WhatsApp'],
  [/suporte/, 'Conversa com o suporte'],
  [/relatos/, 'Relatos'],
  [/convites/, 'Convites de equipe'],
  [/^api\/admin/, 'Cadastro de funcionário'],
  [/^api\/super-admin/, 'Painel SaaS'],
  [/armazenamento|midia/, 'Arquivos'],
  [/anamnese/, 'Anamnese'],
  [/recuperar-senha/, 'Esqueci a senha'],
  [/\/tv/, 'Chamada na TV'],
  [/musica/, 'Música'],
];

export function rotuloDaOrigem(origem: string): string {
  return PARTES_DO_SERVIDOR.find(([regra]) => regra.test(origem))?.[1] ?? 'Outra parte do servidor';
}

export type GrupoDeFalhas = { rotulo: string; total: number; ultima: Falha; detalhe: string };

/** Falhas (da mais nova para a mais antiga) juntas por parte do servidor, da mais frequente para a menos. */
export function agruparFalhas(falhas: Falha[]): GrupoDeFalhas[] {
  const grupos = new Map<string, Falha[]>();
  for (const falha of falhas) {
    const rotulo = rotuloDaOrigem(falha.origem);
    grupos.set(rotulo, [...(grupos.get(rotulo) ?? []), falha]);
  }
  return [...grupos.entries()]
    .map(([rotulo, lista]) => ({
      rotulo,
      total: lista.length,
      ultima: lista[0],
      // O que vai para quem conserta: as últimas, com hora, lugar e código.
      detalhe: lista.slice(0, 10).map((f) => [f.criado_em, f.origem, f.codigo, f.mensagem, f.onde].filter(Boolean).join(' | ')).join('\n'),
    }))
    .sort((a, b) => b.total - a.total);
}
