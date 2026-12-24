/**
 * Regras dos campos de data e de hora digitáveis. Puras, sem tela: quem desenha é
 * components/ui/CampoData e components/ui/CampoHora.
 */

const ANO_MINIMO = 1900;
const ANO_MAXIMO = 2100;
/** Ano com dois números: até tantos anos à frente vale 20xx; daí em diante, 19xx. */
const ANOS_A_FRENTE = 20;

const dois = (n: number) => String(n).padStart(2, '0');

function diaLocal(data: Date): string {
  return `${data.getFullYear()}-${dois(data.getMonth() + 1)}-${dois(data.getDate())}`;
}

/** AAAA-MM-DD → dd/mm/aaaa. Texto que não é data vira ''. */
export function dataPorExtenso(iso: string | null | undefined): string {
  const partes = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return partes ? `${partes[3]}/${partes[2]}/${partes[1]}` : '';
}

/**
 * O que fica no campo enquanto a pessoa digita. As barras entram sozinhas no fim do texto (o teclado
 * numérico do celular não tem barra). Apagando ou corrigindo no meio, nada muda de lugar.
 */
export function formatarDataDigitada(bruto: string, anterior = ''): string {
  // Colou no formato do banco ou de planilha (2026-12-25).
  const iso = bruto.match(/^\s*(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[3].padStart(2, '0')}/${iso[2].padStart(2, '0')}/${iso[1]}`;

  const limpo = bruto
    .replace(/[.\-\s]+/g, '/')
    .replace(/[^\d/]/g, '')
    .replace(/\/{2,}/g, '/')
    .replace(/^\//, '');
  const partes = limpo.split('/').slice(0, 3);
  if (bruto.length < anterior.length) return partes.join('/').slice(0, 10);

  const temMes = partes.length > 1;
  const temAno = partes.length > 2;
  let [dia = '', mes = '', ano = ''] = partes;
  // O que sobra do dia vai para o mês, e o do mês para o ano, só enquanto a parte seguinte não existe.
  if (!temMes && dia.length > 2) { mes = dia.slice(2); dia = dia.slice(0, 2); }
  if (!temAno && mes.length > 2) { ano = mes.slice(2); mes = mes.slice(0, 2); }
  dia = dia.slice(0, 2);
  mes = mes.slice(0, 2);
  ano = ano.slice(0, 4);

  // Número que não começa dia nem mês de dois algarismos já fecha a parte: 5 vira 05/, e 05/3 vira 05/03/.
  if (!temMes && !mes && dia.length === 1 && Number(dia) > 3) return `0${dia}/`;
  if (!temAno && !ano && mes.length === 1 && Number(mes) > 1) return `${dia}/0${mes}/`;

  let texto = dia;
  if (temMes || mes) texto += `/${mes}`;
  if (temAno || ano) texto += `/${ano}`;
  return texto;
}

export type DataLida = { iso: string | null; erro: string | null };

/** Lê o que está escrito no campo. `iso` é '' com o campo vazio e null quando não é uma data. */
export function lerData(texto: string, { passado = false, hoje = diaLocal(new Date()) }: { passado?: boolean; hoje?: string } = {}): DataLida {
  const limpo = texto.trim();
  if (!limpo) return { iso: '', erro: null };

  let partes = limpo.split('/');
  // Barra apagada na correção: vale a ordem dos números.
  const digitos = limpo.replace(/\D/g, '');
  if (partes.length < 3 && (digitos.length === 6 || digitos.length === 8)) {
    partes = [digitos.slice(0, 2), digitos.slice(2, 4), digitos.slice(4)];
  }
  const [d = '', m = '', a = ''] = partes;
  if (!d || !m || (a.length !== 2 && a.length !== 4)) {
    return { iso: null, erro: 'Data incompleta. Escreva dia, mês e ano.' };
  }

  const dia = Number(d);
  const mes = Number(m);
  let ano = Number(a);
  if (a.length === 2) {
    const anoAtual = Number(hoje.slice(0, 4));
    const seculo = Math.floor(anoAtual / 100) * 100;
    ano += seculo;
    const depoisDoLimite = passado ? `${ano}-${dois(mes)}-${dois(dia)}` > hoje : ano > anoAtual + ANOS_A_FRENTE;
    if (depoisDoLimite) ano -= 100;
  }

  const existe = ano >= ANO_MINIMO && ano <= ANO_MAXIMO
    && mes >= 1 && mes <= 12
    && dia >= 1 && dia <= new Date(ano, mes, 0).getDate();
  if (!existe) return { iso: null, erro: 'Essa data não existe. Confira dia, mês e ano.' };

  const iso = `${ano}-${dois(mes)}-${dois(dia)}`;
  if (passado && iso > hoje) return { iso: null, erro: 'A data não pode ser depois de hoje.' };
  return { iso, erro: null };
}

/** O que fica no campo de hora enquanto a pessoa digita: os dois-pontos entram sozinhos. */
export function formatarHoraDigitada(bruto: string, anterior = ''): string {
  const limpo = bruto
    .replace(/[hH.,;\s]+/g, ':')
    .replace(/[^\d:]/g, '')
    .replace(/:{2,}/g, ':')
    .replace(/^:/, '');
  const partes = limpo.split(':').slice(0, 2);
  if (bruto.length < anterior.length) return partes.join(':').slice(0, 5);

  const temMinuto = partes.length > 1;
  let [hora = '', minuto = ''] = partes;
  if (!temMinuto && hora.length > 2) { minuto = hora.slice(2); hora = hora.slice(0, 2); }
  hora = hora.slice(0, 2);
  minuto = minuto.slice(0, 2);
  // 3 a 9 não começam uma hora de dois algarismos: 9 vira 09:
  if (!temMinuto && !minuto && hora.length === 1 && Number(hora) > 2) return `0${hora}:`;
  return temMinuto || minuto ? `${hora}:${minuto}` : hora;
}

export type HoraLida = { hora: string | null; erro: string | null };

/** Lê "14:30", "1430", "14h30", "930", "9" e "14:3" (14:30). `hora` é '' com o campo vazio e null quando não existe. */
export function lerHora(texto: string): HoraLida {
  const limpo = texto.trim();
  if (!limpo) return { hora: '', erro: null };
  let h = '';
  let m = '';
  if (/\D/.test(limpo)) {
    [h = '', m = ''] = limpo.split(/\D+/);
  } else if (limpo.length <= 2) {
    h = limpo;
  } else {
    h = limpo.slice(0, limpo.length - 2);
    m = limpo.slice(-2);
  }
  // Um algarismo só no minuto: 14:3 é 14:30; 14:7 só pode ser 14:07.
  if (m.length === 1) m = Number(m) <= 5 ? `${m}0` : `0${m}`;
  const hora = Number(h);
  const minuto = Number(m || 0);
  if (!h || h.length > 2 || hora > 23 || minuto > 59) {
    return { hora: null, erro: 'Essa hora não existe. Use de 00:00 a 23:59.' };
  }
  return { hora: `${dois(hora)}:${dois(minuto)}`, erro: null };
}
