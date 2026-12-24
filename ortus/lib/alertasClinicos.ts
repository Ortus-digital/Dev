/**
 * Alergias, condições e medicamentos do paciente, lidos num lugar só.
 *
 * Quem registra é a ficha (listas `condicoes` e `medicamentos`) e a anamnese respondida.
 * A ficha, o cartão lateral e o Início leem por aqui, para as três telas dizerem a mesma coisa.
 */

export const CONDICOES_SUGERIDAS = [
  'Diabetes', 'Hipertensão', 'Cardiopatia', 'Asma/Bronquite',
  'Alergia Antibiótico', 'Alergia Anestésico', 'Gestante', 'Fumante', 'Uso de Anticoagulante',
];

export type AlertasDoPaciente = { alergias: string[]; condicoes: string[]; medicamentos: string | null };

export type AnamneseParaAlerta = {
  data?: string | null;
  respostas?: Record<string, unknown> | null;
  perguntas_snapshot?: unknown;
  cancelado_em?: string | null;
};

const ROTULOS: Record<string, string> = {
  'alergia antibiotico': 'Alergia a antibiótico',
  'alergia anestesico': 'Alergia a anestésico',
};

const objeto = (valor: unknown): Record<string, unknown> => (valor && typeof valor === 'object' && !Array.isArray(valor) ? valor as Record<string, unknown> : {});
const chave = (texto: string) => texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Lista de textos; aceita também o formato antigo, num texto só separado por vírgula. */
function textos(valor: unknown): string[] {
  const itens = Array.isArray(valor) ? valor : typeof valor === 'string' ? valor.split(/[,;\n]+/) : [];
  const vistos = new Set<string>();
  const saida: string[] = [];
  for (const item of itens) {
    if (typeof item !== 'string' || !item.trim() || vistos.has(chave(item))) continue;
    vistos.add(chave(item));
    saida.push(item.trim());
  }
  return saida;
}

/** Condições registradas. Ficha antiga guardava cada uma como marcador solto no JSON. */
export function condicoesDaFicha(ficha: unknown): string[] {
  const f = objeto(ficha);
  return Array.isArray(f.condicoes) ? textos(f.condicoes) : CONDICOES_SUGERIDAS.filter((nome) => Boolean(f[nome]));
}

export function medicamentosDaFicha(ficha: unknown): string[] {
  return textos(objeto(ficha).medicamentos);
}

const NEGACAO = new Set(['nao', 'n', 'nenhum', 'nenhuma', 'nada', 'nunca', 'nem', 'sem', 'nega', 'nego', 'negativo']);
/** Palavras que acompanham um "não" sem dizer nada além dele: "Nega alergias medicamentosas", "Não que eu saiba". */
const NEUTRAS = new Set(('alergia alergias alergico alergica alergicos alergicas reacao reacoes adversa adversas historico medicamento medicamentos '
  + 'medicamentosa medicamentosas remedio remedios alimento alimentos alimentar alimentares conhecida conhecidas conhecido conhecidos registrada registradas '
  + 'informada informadas algum alguma tipo tenho tive tem teve ter tenha possuo possui possuir apresento apresenta apresentou apresentar relata relatou refere '
  + 'referiu consta ha sou ser e o a os as um uma de do da ao no na ou que q eu saiba conhecimento ate agora hoje momento paciente').split(' '));

const palavrasDe = (texto: string) => texto.split(/[^a-z0-9]+/).filter(Boolean);
const temNegacao = (texto: string) => palavrasDe(texto).some((p) => NEGACAO.has(p));

const VERBOS = 'tenho|tem|sou|possuo|possui|tive|teve|apresento|apresenta|apresentou';
/** O verbo que diz que tem, fora os negados: "não tenho", "n tenho", "nunca tive". */
const dizQueTem = (t: string) => new RegExp(`\\b(${VERBOS})\\b`).test(t.replace(new RegExp(`\\b(nao|n|nem|nunca)\\s+(${VERBOS})\\b`, 'g'), ''));
const ASSUNTOS = [/medicament|remedio/, /aliment/];

/** "Sou alérgico a medicamentos, não a alimentos": um pedaço diz que sim, e o "não" é de outra coisa. "Alergias, nenhuma" é só um não. */
function afirmaNumPedaco(texto: string): boolean {
  const t = chave(texto);
  // De remédio e de comida, e de um dos dois tem: "Não tenho alergia alimentar, a medicamentos tenho".
  if (ASSUNTOS.every((a) => a.test(t)) && dizQueTem(t)) return true;
  // O "não" depois de "e", ou seguido do outro assunto, também começa um pedaço: "a remédio e não a alimentos".
  const pedacos = t.split(/[,.;\n]+|\s+e\s+(?=(?:nao|n|nem|nega|nego|sem|nada|nenhuma?)\b)|\s+(?=(?:nao|n)\s+(?:a|ao|de)\s)/);
  const negados = ASSUNTOS.filter((a) => pedacos.some((p) => temNegacao(p) && a.test(p)));
  /** Só um dos dois é negado: o outro, dito sem "não", é um sim. */
  const outro = negados.length === 1 ? negados[0] : null;
  return pedacos.some((p, i) => {
    if (temNegacao(p)) return false;
    const falaDela = /alerg|reac/.test(p);
    if (falaDela && (dizQueTem(p) || /\b(relat|refer)/.test(p))) return true;
    if (!outro || outro.test(p)) return false;
    const assunto = ASSUNTOS.some((a) => a.test(p));
    if (falaDela && assunto) return true;
    // "Medicamentos. Alimentos não" e "Alimentos não, medicamentos". Em "Nega alergia a medicamentos, alimentos" o "não" vale para a lista.
    return (falaDela || assunto) && pedacos.some((q, j) => temNegacao(q) && outro.test(q) && (j > i || /(medicament|remedio|aliment)\w*\W.*\b(nao|n|nenhuma?|nada)\b/.test(q)));
  });
}

/**
 * O texto inteiro diz que não? Basta uma palavra fora das listas ("Não posso tomar dipirona", "Sem alergias, só
 * camarão") para ele valer como alerta: na dúvida a pessoa lê, em vez de ficar escondido.
 */
function nega(texto: string): boolean {
  const palavras = palavrasDe(chave(texto));
  return palavras.every((p) => NEGACAO.has(p) || NEUTRAS.has(p)) && (palavras.length === 0 || temNegacao(chave(texto))) && !afirmaNumPedaco(texto);
}

const NAO_TEM = '(?:nega|(?:nao|n|nunca) (?:tem|tenho|teve|tive|possui|possuo|apresenta|apresento|ha))';
/** Uma palavra da lista do que a pessoa nega. Verbo ou motivo no meio quer dizer que a frase já conta outra coisa. */
const DA_LISTA = '(?!(?:nao|n|tem|tenho|teve|tive|sou|possui|possuo|refere|relata|apresenta|mas|so|por|pois|porque|devido|com|como|causa|toma|tomo|tomar|usa|uso|usar|'
  + 'exceto|salvo|menos|fora|alem|porem|embora|apesar|apenas|\\w+mente|inclusive|nada|outr[ao]s|ja|desde|vezes|faz|faco|em tratamento|trat[ao]|tratando|sofr[eo]|sinto|sente|controla|acompanha|'
  + 'refer\\w+|relat\\w+|apresent\\w+|desenvolv\\w+|portador\\w*|diagnostic\\w+)\\b)';
/**
 * A alergia que a própria frase nega: "sem alergias", "não tenho alergia a remédio", "nega diabetes, hipertensão e alergias".
 * Com nome atrás ("Nega diabetes, alergia dipirona") ou com motivo ("Não tomo dipirona por alergia") não é este caso.
 */
const ALERGIA_NEGADA = new RegExp(`\\b(?:(?:${NAO_TEM}|sem|nem|nenhuma?)(?: qualquer| tipo de| historico de)?`
  + `|(?:sem|nenhuma?) (?:${DA_LISTA}[^ ,]+ )+(?:e|ou)|${NAO_TEM}(?: uso de)? (?:${DA_LISTA}\\S+ )*(?:${DA_LISTA}\\S+,|e|ou))`
  + ' alergias?(?: (?:a|ao|aos|de|ate|o|momento|agora|medicament\\w*|remedios?|aliment\\w*|conhecidas?|alguma|nenhuma))*(?=,|$| (?:e|ou|nem) )', 'g');
/** O que mais dá alergia no consultório. Citado na frase que nega, é dele que a pessoa está contando, com o verbo que for: "inchou com dipirona". */
const NOMES = new RegExp('\\b(?:dipiron|novalgin|paracetam|aas\\b|aines?\\b|aspirin|ibuprof|nimesul|diclof|cetoprof|cetorol|naprox|anti.?inflam|codein|tramad|morfin|penicil|benzetac|amoxi|ampicil|'
  + 'cefa(?:lex|los|dro)|sulfa(?!t)|bactrim|azitro|eritro|clinda|tetracic|metronid|antibiot|anestesic|lidoca|vasoconst|\\w*ssulfit|latex|iodo|niquel|camar(?:ao|oes)|crustac|frutos do mar)');
/** O remédio em uso não conta: "toma losartana e AAS", "a dor não passa com dipirona". "Não toma AAS" e "quando toma dipirona" contam. */
const EM_USO = new RegExp('\\b(?:(nao |quando |se )?(?:us(?:a|o|ando)|tom(?:a|o|ando)|medicad[ao])(?: (?:de|com|diario|continuo|so|apenas))*|(?:melhor|aliv|pass)\\w* com)'
  + ' [^ ,:#]+(?: \\d+ ?mg)?(?:(?:,|:| e) [^ ,:#]+(?: \\d+ ?mg)?(?=,| e |$))*', 'g');

/**
 * A frase fala de mais coisas e, da alergia, só nega? Tirada a alergia negada, não sobra outra, nem reação, nem ressalva:
 * "Nega alergias e diabetes" não é alerta; "Nega alergias, exceto dipirona" é. Mudou aqui? Meça com muitas frases: errar
 * para o lado do "não" esconde uma alergia.
 */
function soNegaAlergia(frase: string): boolean {
  const resto = chave(frase).replace(/\s+/g, ' ').replace(ALERGIA_NEGADA, '#');
  return resto.includes('#') && !NOMES.test(resto.replace(EM_USO, (trecho, nao) => (nao ? trecho : '')))
    && !/alerg|anafil|glote|choque|intoler|coceir|urticar|empol|desmai|contraind|proib|\bmal\b|\brea[cg]|\brash\b|\bnao (?:tomar|usar)\b/.test(resto)
    && !/\bincha (?:o|a|toda?)\b|\b(?:da|deu|causa) falta de ar|hipersens\w* (?:a|ao) (?!frio|calor|quente|gelad|doce|acid|toque|estimul|percuss|escov|mastig|ar\b)/.test(resto)
    && !/\b(?:inch(?:a|ou|aco)|manchas n\w+ \w+|dermatite|broncoespasmo|falta de ar) (?:\w+ ){0,3}com (?!(?:dor|pus|sangr\w*|febre|secre\w*|dificuldade|trismo)\b)/.test(resto)
    && !/#.*\b(?:a nao ser|embora|apesar|mas|porem|exceto|salvo|menos|fora|so|apenas|somente|posso|pode|evitar?|fico|fiquei|sim)\b|#.*\b(?:tenho|tem|teve|tive|possuo|possui|refere|relata)(?: (?:a|ao|de|com|sim)\b|,|$)|#.*medicamentosas? ?(?::|\(|a )/.test(resto);
}
const falaDeAlergia = (texto: string) => /alerg|hipersensib|anafil|intoler|glote|\breac(ao|oes)\b/.test(chave(texto)) && !nega(texto) && !soNegaAlergia(texto);

/** De um texto corrido, as frases que falam de alergia. "Reação ao frio" e "hipersensibilidade dentinária" são outra coisa. */
const frasesDeAlergia = (texto: string) => texto.split(/[.;!?\n]+/).map((f) => f.trim()).filter((f) => /alerg|anafil|glote/.test(chave(f)) && !nega(f));

/**
 * O que as observações e as evoluções dizem de alergia. Não vira alerta, porque a frase pode negar ("Nega alergias e
 * diabetes"): a receita mostra o trecho, em vez de dizer que não há nenhuma.
 */
export function mencoesDeAlergia(escritos: (string | null | undefined)[]): string[] {
  const frases = textos(escritos.flatMap((e) => frasesDeAlergia(e || '')));
  // As que parecem só negar vêm depois: três "nega alergias e…" não tiram da vista a reação que alguém anotou.
  return [...frases.filter((f) => !soNegaAlergia(f)), ...frases.filter(soNegaAlergia)].slice(0, 3);
}

const PERGUNTA_DE_ALERGIA = /alerg|anafil|intoler|\breac(ao|oes)\b/;
/** Cada resposta das anamneses que valem, com o enunciado da pergunta. */
const respostasDas = (anamneses: AnamneseParaAlerta[] | null | undefined) => (anamneses || []).filter((a) => !a.cancelado_em).flatMap((a) => (
  (Array.isArray(a.perguntas_snapshot) ? a.perguntas_snapshot : []).map((item) => {
    const pergunta = objeto(item);
    const rotulo = String(pergunta.label || '');
    const resposta = a.respostas?.[String(pergunta.id)];
    return {
      dia: a.data ? String(a.data).slice(0, 10) : '', rotulo, deAlergia: PERGUNTA_DE_ALERGIA.test(chave(rotulo)),
      detalhe: typeof resposta === 'string' ? resposta.trim() : String(objeto(resposta).texto || '').trim(),
      simNao: typeof resposta === 'string' ? resposta : String(objeto(resposta).sim_nao || ''),
    };
  })
));

/**
 * Em pergunta que não é de alergia, a frase que o leitor entendeu como um não ("Dor no 16, sem alergias") não é alerta. Ele
 * pode ter entendido errado: a receita mostra o trecho, junto com as menções das observações.
 */
export function alergiasNegadas(anamneses: AnamneseParaAlerta[] | null | undefined): string[] {
  return respostasDas(anamneses).filter((r) => !r.deAlergia).flatMap((r) => frasesDeAlergia(r.detalhe).filter(soNegaAlergia));
}

/** O que o paciente (ou o profissional) respondeu de alergia e reação nas anamneses que valem. */
function alergiasDasAnamneses(anamneses: AnamneseParaAlerta[] | null | undefined): string[] {
  // A mesma resposta em várias anamneses aparece uma vez, com a data da mais nova.
  const achadas = new Map<string, { texto: string; dia: string }>();
  const achar = (texto: string, dia: string) => {
    const antes = achadas.get(chave(texto));
    if (!antes || antes.dia < dia) achadas.set(chave(texto), { texto, dia });
  };
  for (const { dia, rotulo, deAlergia, detalhe, simNao } of respostasDas(anamneses)) {
    // Contou em outra pergunta: "Alguma doença?", "Asma. Alergia a penicilina".
    if (!deAlergia) {
      frasesDeAlergia(detalhe).filter((f) => !soNegaAlergia(f)).forEach((f) => achar(f, dia));
      continue;
    }
    if (nega(simNao || detalhe)) continue;
    // Marcou "Sim" e não disse a quê: vale a pergunta.
    const texto = detalhe && !/^sim\W*$/.test(chave(detalhe)) && !nega(detalhe) ? detalhe : `${rotulo.replace(/\s*\?\s*$/, '')}: sim`;
    achar(texto, dia);
  }
  return [...achadas.values()].map(({ texto, dia }) => `${texto} (anamnese${dia ? ` de ${dia.split('-').reverse().join('/')}` : ''})`);
}

export function alertasDoPaciente(ficha: unknown, anamneses?: AnamneseParaAlerta[] | null): AlertasDoPaciente {
  const f = objeto(ficha);
  const registradas = condicoesDaFicha(f);
  const alergias = textos([
    ...registradas.filter(falaDeAlergia).map((t) => ROTULOS[chave(t)] || t),
    ...textos(f.alergias).filter((t) => !nega(t)),
    ...textos(f.alergia).filter((t) => !nega(t)),
    ...alergiasDasAnamneses(anamneses),
  ]);
  return {
    alergias,
    condicoes: registradas.filter((t) => !falaDeAlergia(t)),
    medicamentos: medicamentosDaFicha(f).join(', ') || null,
  };
}

/** Frase para o cartão; null = nenhuma alergia registrada. */
export function textoDeAlergia(ficha: unknown, anamneses?: AnamneseParaAlerta[] | null): string | null {
  return alertasDoPaciente(ficha, anamneses).alergias.join(', ') || null;
}
