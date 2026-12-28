import { isAbsolute } from 'node:path';
import type { FonteDoEndereco } from '../comum/origemApp';

/**
 * O que precisa estar configurado no servidor. Regra pura: quem lê o banco, o
 * ambiente e a pasta é o vigia, que abre um alerta por item.
 *
 *   obrigatorio  sem isto alguma parte do Ortus não funciona: o alerta volta
 *                todo dia e o GET /api/saude responde "incompleta".
 *   aviso        o Ortus funciona, mas falta algo: um e-mail só.
 */

export type ItemDeConfiguracao = { chave: string; nivel: 'obrigatorio' | 'aviso'; texto: string };

export type EstadoDoServidor = {
  env: Record<string, string | undefined>;
  endereco: FonteDoEndereco;
  /** A API consegue gravar em ORTUS_ARQUIVOS_PASTA? Só importa sem o R2. */
  pastaAceitaArquivo: boolean;
  /** Há segredo cifrado no banco (credencial das Integrações ou conexão do Google)? 'ilegivel' = a chave de hoje não abre. */
  segredos: 'nenhum' | 'legivel' | 'ilegivel';
  /** O que falta para cobrar pela internet, ou null. */
  pagamento: string | null;
  redesComCobranca: number;
  planosAVenda: number;
  /** Integração do Google ligada no painel sem as credenciais inteiras. */
  googleIncompleto: boolean;
};

const R2 = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
const TWILIO = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'];

export function conferirConfiguracao(e: EstadoDoServidor): ItemDeConfiguracao[] {
  const itens: ItemDeConfiguracao[] = [];
  const tem = (nome: string) => Boolean((e.env[nome] || '').trim());
  const faltam = (nomes: string[]) => nomes.filter((nome) => !tem(nome));
  const obrigatorio = (chave: string, texto: string) => itens.push({ chave, nivel: 'obrigatorio', texto });
  const aviso = (chave: string, texto: string) => itens.push({ chave, nivel: 'aviso', texto });
  const lista = (nomes: string[]) => nomes.join(', ');

  if (!tem('DATABASE_URL')) obrigatorio('banco', 'Falta DATABASE_URL: a API não fala com o banco.');
  if (!tem('ORTUS_JWT_SEGREDO')) obrigatorio('login', 'Falta ORTUS_JWT_SEGREDO: ninguém consegue entrar.');
  if (!tem('CRON_SECRET')) obrigatorio('agendador', 'Falta CRON_SECRET: nenhuma rotina agendada roda (lembretes, cobranças, cópia de segurança).');
  if (e.endereco === 'nenhum') obrigatorio('endereco', 'Falta NEXT_PUBLIC_APP_URL, ou não é um endereço: os links de e-mail, de anamnese e de pagamento não têm para onde apontar.');

  const resend = faltam(['RESEND_API_KEY', 'RESEND_FROM_EMAIL']);
  if (resend.length) obrigatorio('email', `Falta ${lista(resend)}: não saem lembretes, convites, avisos de cobrança, link de acesso nem estes alertas.`);

  if (e.segredos === 'ilegivel') {
    obrigatorio('cifra', tem('ORTUS_CHAVE_CIFRA')
      ? 'ORTUS_CHAVE_CIFRA mudou: ela não abre os segredos guardados. Volte a chave antiga ou salve de novo as credenciais em Integrações; cada profissional reconecta o Google Agenda.'
      : 'Falta ORTUS_CHAVE_CIFRA: as credenciais guardadas em Integrações e as conexões do Google Agenda não abrem.');
  } else if (!tem('ORTUS_CHAVE_CIFRA')) {
    aviso('cifra', 'Falta ORTUS_CHAVE_CIFRA: não dá para guardar credenciais em Integrações nem ligar o Google Agenda.');
  }

  if (e.pagamento && e.redesComCobranca > 0) {
    obrigatorio('pagamento', `${e.redesComCobranca === 1 ? 'Uma rede é cobrada' : `${e.redesComCobranca} redes são cobradas`} pela internet e o pagamento está fora: ${e.pagamento} Enquanto isso ninguém é bloqueado por atraso.`);
  } else if (e.pagamento && e.planosAVenda > 0) {
    aviso('pagamento', `A venda pela página está fechada: ${e.pagamento}`);
  }

  const r2 = faltam(R2);
  if (r2.length > 0 && r2.length < R2.length) {
    obrigatorio('arquivos', `O armazenamento de arquivos está pela metade. Falta ${lista(r2)}.`);
  } else if (r2.length === R2.length) {
    if (!isAbsolute((e.env.ORTUS_ARQUIVOS_PASTA || '').trim())) {
      obrigatorio('arquivos', 'Falta ORTUS_ARQUIVOS_PASTA (o endereço inteiro da pasta, começando com /) ou o R2: fotos e documentos não têm onde ficar.');
    } else if (!e.pastaAceitaArquivo) {
      obrigatorio('arquivos', 'A API não consegue gravar na pasta de ORTUS_ARQUIVOS_PASTA: fotos e documentos não sobem. Confira se ela existe, o dono e a permissão.');
    } else {
      aviso('arquivos', 'Sem o R2, os arquivos ficam no disco deste servidor, junto com o banco e as cópias dele. Se o servidor se perder, vai tudo: guarde uma cópia em outro lugar.');
    }
  }

  if (e.googleIncompleto) aviso('google', 'O Google Agenda está ligado em Integrações, mas sem as credenciais inteiras.');
  const twilio = faltam(TWILIO);
  if (twilio.length > 0 && twilio.length < TWILIO.length) aviso('sms', `O envio de SMS está pela metade. Falta ${lista(twilio)}.`);
  if (!tem('ALERTA_EMAILS')) aviso('destinatarios', 'ALERTA_EMAILS está vazia: os alertas vão para o e-mail de login dos donos e, com o banco fora do ar, não há para quem mandar.');
  return itens;
}
