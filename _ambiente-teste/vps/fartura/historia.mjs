// A história de cada paciente, montada na memória: avaliação, orçamento, tratamento, consultas, pagamentos e prontuário.
// Uma conta fecha com a outra porque tudo sai da mesma história.
import { HOJE, HORA_AGORA, ateAgora, br, brl, centavos, dia, diaDaSemana, diasEntre, instante, somarDias, somarMeses } from './base.mjs';
import { ETAPAS, EVOLUCAO, HOF, PROCEDIMENTOS, PROTESES, PROVAS, SESSOES } from './catalogo.mjs';
import { QUEM_FAZ } from './equipe.mjs';

const FERIADOS = new Set(['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25']);
const PROC = new Map(PROCEDIMENTOS.map((p) => [p.nome, p]));
const AGORA_MIN = HORA_AGORA * 60;

// ------------------------------------------------------------------ formas de pagamento
// Os ids e as taxas são os de ortus/lib/configDefaults.ts.
const credito = (bandeira, prefixo, n) => ({ tipo: 'credito', nome: n === 1 ? 'Crédito à vista' : `Crédito ${n}x`, bandeira, parcelas: n, taxa_id: `${prefixo}_parc_${n}`, taxa_percentual: n === 1 ? 2.5 : n <= 6 ? 3.2 : 4.5 });
const FORMAS = {
  pix: () => ({ tipo: 'pix', nome: 'PIX', bandeira: null, parcelas: 1, taxa_id: 'pix', taxa_percentual: 0 }),
  dinheiro: () => ({ tipo: 'dinheiro', nome: 'Dinheiro', bandeira: null, parcelas: 1, taxa_id: null, taxa_percentual: 0 }),
  debito: (s) => (s.chance(0.8) ? { tipo: 'debito', nome: 'Débito', bandeira: 'Visa/Master', parcelas: 1, taxa_id: 'deb_visa', taxa_percentual: 1.5 } : { tipo: 'debito', nome: 'Débito', bandeira: 'Elo', parcelas: 1, taxa_id: 'elo_deb', taxa_percentual: 1.8 }),
  credito: (s, n) => (s.chance(0.85) ? credito('Visa/Master', 'visa', n) : credito('Elo', 'elo', n)),
};

function pagamento(s, valor, quando, parcelasMax = 1) {
  const escolhas = parcelasMax > 1 ? [['credito', 60], ['pix', 28], ['debito', 7], ['dinheiro', 5]] : [['pix', 48], ['debito', 22], ['credito', 18], ['dinheiro', 12]];
  const tipo = s.peso(escolhas);
  const partes = valor > 300 && s.chance(0.06) ? [['dinheiro', centavos(Math.round(valor * 0.3))], [tipo === 'dinheiro' ? 'pix' : tipo, null]] : [[tipo, null]];
  let resto = valor;
  const formas = partes.map(([t, v]) => {
    const parte = v ?? centavos(resto);
    resto = centavos(resto - parte);
    const f = t === 'credito' ? FORMAS.credito(s, parcelasMax > 1 ? s.int(2, parcelasMax) : 1) : FORMAS[t](s);
    return { ...f, valor: parte, valor_liquido: centavos(parte * (1 - f.taxa_percentual / 100)) };
  });
  const unica = formas.length === 1 ? formas[0] : null;
  return {
    data_pagamento: quando, valor_bruto: valor, valor_liquido: centavos(formas.reduce((t, f) => t + f.valor_liquido, 0)), taxa_id: unica?.taxa_id ?? null,
    taxa_nome: formas.map((f) => f.nome).join(' + '), taxa_percentual: unica?.taxa_percentual ?? null, formas,
  };
}

// ------------------------------------------------------------------ agenda
export function criarAgenda(pessoas, s) {
  const porPessoa = new Map();
  const porPaciente = new Map();
  const cheio = (lista, ini, fim) => lista.some(([a, b]) => ini < b && fim > a);
  const agenda = {
    ocupar(prof, d, ini, fim) { const k = `${prof}|${d}`; if (!porPessoa.has(k)) porPessoa.set(k, []); porPessoa.get(k).push([ini, fim]); },
    abre: (d) => !FERIADOS.has(d.slice(5)) && diaDaSemana(d) !== 0,
    /** O primeiro horário livre de um dos profissionais, a partir do dia pedido. Null se não couber em `dias` dias. */
    achar(chaves, clinica, desde, minutos, paciente, { dias = 21, ate = null, hoje = false } = {}) {
      for (let n = 0; n < dias; n += 1) {
        const d = somarDias(desde, n);
        if (ate && d > ate) return null;
        if (!agenda.abre(d) || porPaciente.get(paciente)?.has(d)) continue;
        for (const chave of chaves) {
          const h = pessoas[chave].atende?.[clinica];
          if (!h || !h.dias.includes(diaDaSemana(d))) continue;
          const lista = porPessoa.get(`${pessoas[chave].id}|${d}`) ?? [];
          const livres = [];
          for (let ini = h.ini; ini + minutos <= h.fim; ini += 30) {
            if (ini < 13 * 60 && ini + minutos > 12 * 60) continue; // almoço
            if (hoje && d === HOJE && ini < AGORA_MIN) continue;
            if (!cheio(lista, ini, ini + minutos)) livres.push(ini);
          }
          if (!livres.length) continue;
          const ini = s.chance(0.55) ? livres[0] : s.um(livres);
          agenda.ocupar(pessoas[chave].id, d, ini, ini + minutos);
          if (!porPaciente.has(paciente)) porPaciente.set(paciente, new Set());
          porPaciente.get(paciente).add(d);
          return { chave, dia: d, ini };
        }
      }
      return null;
    },
    /** Quantos minutos uma pessoa já tem num dia: para completar os dias perto de hoje. */
    minutos: (prof, d) => (porPessoa.get(`${prof}|${d}`) ?? []).reduce((t, [a, b]) => t + b - a, 0),
  };
  return agenda;
}

// ------------------------------------------------------------------ dentes
const DENTES = { molar: ['16', '17', '26', '27', '36', '37', '46', '47'], pre: ['14', '15', '24', '25', '34', '35', '44', '45'], frente: ['11', '12', '13', '21', '22', '23'], siso: ['18', '28', '38', '48'], leite: ['54', '55', '64', '65', '74', '75', '84', '85'] };
const DENTE_DE = {
  'Tratamento de canal': ['pre', 'frente'], 'Canal molar': ['molar'], 'Retratamento de canal': ['pre', 'molar'], 'Coroa de porcelana': ['molar', 'pre'], 'Coroa sobre implante': ['molar', 'pre'], 'Implante unitário': ['molar', 'pre'],
  'Enxerto ósseo': ['molar'], 'Restauração em resina': ['molar', 'pre'], 'Restauração em resina 2 faces': ['molar', 'pre'], 'Faceta em resina': ['frente'], 'Extração simples': ['pre', 'molar'], 'Extração de siso': ['siso'],
  Selante: ['molar'], 'Lente de contato dental': ['frente'], 'Restauração em dente de leite': ['leite'], Pulpotomia: ['leite'], 'Consulta de urgência': ['molar', 'pre'], 'Radiografia periapical': ['molar'], 'Raspagem subgengival por quadrante': ['molar'],
};
/** Um dente para o procedimento, sem repetir os já escolhidos nem os que faltam na boca. */
function denteDe(s, nome, fora = new Set()) {
  if (!DENTE_DE[nome]) return null;
  for (let i = 0; i < 12; i += 1) { const d = s.um(DENTES[s.um(DENTE_DE[nome])]); if (!fora.has(d)) return d; }
  return null;
}

function marcarDente(ficha, nome, dente, feito) {
  if (!dente) return;
  const st = ficha.odontograma[dente] ?? { cond: 'normal', faces: {} };
  const face = Number(dente) % 2 ? 'O' : 'M';
  if (/Extração/.test(nome)) st.cond = feito ? 'ausente' : 'extracao';
  else if (/^Coroa/.test(nome)) { st.cond = 'coroa'; if (feito) st.faces.feito = 'coroa'; }
  else if (nome === 'Implante unitário') { st.cond = 'implante'; if (feito) st.faces.feito = 'implante'; }
  else if (/anal/.test(nome)) st.faces.V = feito ? 'tratado' : 'carie';
  else if (/Restaura|Faceta|Selante|Pulpotomia/.test(nome)) { st.faces[face] = feito ? 'restaurado' : 'carie'; if (/2 faces/.test(nome)) st.faces.D = feito ? 'restaurado' : 'carie'; }
  else return;
  ficha.odontograma[dente] = st;
}

// ------------------------------------------------------------------ perfis
const PERFIS = {
  crianca: { especialidade: 'Odontopediatria', itens: (s) => s.varios(['Selante', 'Restauração em dente de leite', 'Aplicação de flúor', 'Limpeza', 'Pulpotomia'], s.int(1, 3)) },
  rotina: { especialidade: 'Clínica geral', itens: (s) => s.varios(['Limpeza', 'Restauração em resina', 'Restauração em resina', 'Restauração em resina 2 faces', 'Raspagem supragengival', 'Extração simples', 'Radiografia periapical'], s.int(1, 4)) },
  orto: { especialidade: 'Ortodontia', itens: (s) => [s.peso([['Instalação de aparelho metálico', 6], ['Instalação de aparelho estético', 3], ['Alinhadores invisíveis', 1]]), 'Documentação ortodôntica'] },
  endo: { especialidade: 'Endodontia', itens: (s) => [s.peso([['Tratamento de canal', 5], ['Canal molar', 4], ['Retratamento de canal', 1]]), ...(s.chance(0.6) ? ['Coroa de porcelana'] : ['Restauração em resina 2 faces'])] },
  implante: { especialidade: 'Implantodontia', itens: (s) => (s.chance(0.12) ? ['Protocolo sobre implantes'] : ['Implante unitário', 'Coroa sobre implante', ...(s.chance(0.35) ? ['Enxerto ósseo'] : []), ...(s.chance(0.3) ? ['Limpeza'] : [])]) },
  protese: { especialidade: 'Prótese', itens: (s) => [s.peso([['Prótese total', 4], ['Prótese parcial removível', 4], ['Coroa de porcelana', 3], ['Placa de bruxismo', 3]]), ...(s.chance(0.4) ? ['Limpeza'] : [])] },
  siso: { especialidade: 'Cirurgia', itens: (s) => Array(s.int(1, 4)).fill('Extração de siso') },
  estetica: { especialidade: 'Dentística', itens: (s) => s.peso([[['Clareamento'], 5], [['Clareamento', 'Limpeza'], 3], [Array(s.int(2, 6)).fill('Faceta em resina'), 2], [Array(s.int(2, 8)).fill('Lente de contato dental'), 1]]) },
  hof: { especialidade: 'Harmonização orofacial', itens: (s) => s.varios(Object.keys(HOF), s.int(1, 2)) },
};

function perfilDe(s, idade, sexo, clinica) {
  if (idade < 13) return s.chance(0.85) ? 'crianca' : 'orto';
  if (idade < 25) return s.peso([['orto', 40], ['rotina', 28], ['siso', 18], ['estetica', 8], ['endo', 6]]);
  if (idade < 50) return s.peso([['rotina', 34], ['orto', 12], ['endo', 13], ['estetica', 13], ['hof', clinica === 'bem' ? 0 : sexo === 'feminino' ? 20 : 7], ['implante', 8], ['siso', 5], ['protese', 3]]);
  return s.peso([['implante', 24], ['protese', 26], ['rotina', 30], ['endo', 12], ['hof', clinica === 'bem' ? 0 : 10], ['estetica', 2]]);
}

const CONDICOES = [['Hipertensão', 16, ['Losartana 50 mg']], ['Diabetes', 9, ['Metformina 850 mg']], ['Alergia Antibiótico', 5, []], ['Fumante', 9, []], ['Asma/Bronquite', 5, ['Salbutamol spray']], ['Cardiopatia', 3, ['AAS 100 mg']], ['Uso de Anticoagulante', 2, ['Varfarina 5 mg']], ['Alergia Anestésico', 1, []]];

export function criarHistorias({ s, g, clinicas, pessoas, agenda, tabela, idsPlanos }) {
  const tudo = { pacientes: [], consultas: [], orcamentos: [], itens: [], contatos: [], tratamentos: [], debitos: [], evolucoes: [], anamneses: [], documentos: [], proteses: [], chamadas: [], arquivos: [] };

  function novoPaciente(clinica, chegou, { idade = null } = {}) {
    const anos = idade ?? s.peso([[s.int(3, 12), 11], [s.int(13, 24), 17], [s.int(25, 49), 42], [s.int(50, 84), 30]]);
    const sexo = s.chance(0.56) ? 'feminino' : 'masculino';
    const nome = g.nome(sexo);
    const cidade = { matriz: 'São Paulo', filial: 'Campinas', bem: 'Santos' }[clinica];
    const ddd = { matriz: '11', filial: '19', bem: '13' }[clinica];
    const menor = anos < 18;
    const nasc = somarDias(somarMeses(chegou, -12 * anos), -s.int(0, 364));
    const p = {
      id: s.uuid(), nome, sexo, clinica, idade: anos, perfil: null, chegou, ddd,
      linha: {
        nome, telefone: g.celular(ddd), email: s.chance(0.72) ? g.email(nome) : null, clinica_id: clinicas[clinica], data_nascimento: nasc, cpf: menor && s.chance(0.5) ? null : g.cpf(), rg: s.chance(0.55) ? g.rg() : null, sexo,
        ...g.endereco(cidade), plano_id: null, observacoes: s.chance(0.12) ? s.um(['Prefere ser atendido de manhã.', 'Tem medo de agulha: explicar cada passo.', 'Indicado por outro paciente.', 'Pede confirmação só pelo WhatsApp.', 'Vem de longe: juntar procedimentos no mesmo dia.', 'Costuma atrasar uns 10 minutos.']) : null,
        ...(menor ? { responsavel_nome: g.nome(s.chance(0.75) ? 'feminino' : 'masculino'), responsavel_parentesco: s.peso([['mae', 70], ['pai', 22], ['avo', 6], ['tutor', 2]]), responsavel_telefone: g.celular(ddd) } : {}),
        created_at: instante(chegou, s.int(8, 17), s.int(0, 59)),
      },
      ficha: {
        odontograma: {}, condicoes: [], medicamentos: [],
        texto_livre: s.chance(0.12) ? s.um(['Apinhamento leve na região anterior inferior.', 'Desgaste incisal compatível com bruxismo.', 'Retração gengival em pré-molares superiores.', 'Mordida profunda.']) : '',
        anamnese: s.chance(0.28) ? s.um(['Relata sensibilidade ao frio do lado direito.', 'Bruxismo noturno, usa placa quando lembra.', 'Medo de anestesia: conversar antes e ir devagar.', 'Respira pela boca à noite. Encaminhado ao otorrino.', 'Fez canal há 5 anos em outra clínica, sem documentação.', 'Higiene regular, sangramento à sondagem em molares.']) : '',
      },
    };
    if (s.chance(0.3) && idsPlanos[clinica].length) { p.plano = s.um(idsPlanos[clinica]); p.linha.plano_id = p.plano.id; }
    for (const [c, chance, remedios] of CONDICOES) if (p.ficha.condicoes.length < 3 && s.r() * 100 < (anos > 50 ? chance * 1.7 : anos < 18 ? chance * 0.2 : chance)) { p.ficha.condicoes.push(c); p.ficha.medicamentos.push(...remedios); }
    if (anos > 30) for (const d of s.varios(DENTES.siso, s.int(0, 3))) p.ficha.odontograma[d] = { cond: 'ausente', faces: {} };
    for (const d of s.varios([...DENTES.molar, ...DENTES.pre], s.int(0, anos < 13 ? 0 : 3))) p.ficha.odontograma[d] ??= { cond: 'normal', faces: { O: 'restaurado' } };
    p.perfil = perfilDe(s, anos, sexo, clinica);
    tudo.pacientes.push(p);
    return p;
  }

  const precoDe = (p, nome) => { const base = tabela[p.clinica].get(nome).valor; return p.plano ? centavos(Math.round(base * p.plano.fracao)) : base; };

  /** Marca uma consulta e resolve o que aconteceu, se já passou. Devolve a consulta (com `feita`) ou null se não coube. */
  function marcar(p, nome, desde, { chaves = null, valor = null, tratamento = null, orcamento = null, dente = null, n = 1, t = 1, minutos = null, falta = 0.06, cancela = 0.04, clinica = p.clinica, ate = null, hoje = false, pagar = true, semRemarcar = false } = {}) {
    const proc = PROC.get(nome);
    if (desde > dia(45)) return null;
    const vaga = agenda.achar(chaves ?? QUEM_FAZ[clinica][proc.especialidade], clinica, desde, minutos ?? proc.minutos, p.id, { ate: ate ?? dia(46), hoje });
    if (!vaga) return null;
    const prof = pessoas[vaga.chave];
    const passou = vaga.dia < HOJE || (vaga.dia === HOJE && vaga.ini + (minutos ?? proc.minutos) <= AGORA_MIN);
    const preco = valor ?? precoDe(p, nome);
    const desconto = preco > 100 && !orcamento && s.chance(0.08) ? centavos(Math.round(preco * 0.1)) : 0;
    const final = centavos(preco - desconto);
    const c = {
      p, clinica, prof, chave: vaga.chave, dia: vaga.dia, ini: vaga.ini, minutos: minutos ?? proc.minutos, nome, dente, n, t, tratamento, orcamento,
      status: 'agendado', valor: preco, desconto, valor_final: final, pagamento: null, marcada: somarDias(vaga.dia, -s.int(1, vaga.dia > HOJE ? Math.min(20, Math.max(1, diasEntre(HOJE, vaga.dia) + 12)) : 12)),
      observacoes: s.chance(0.08) ? s.um(['Confirmou pelo WhatsApp.', 'Pediu para ligar se abrir horário mais cedo.', 'Trazer radiografia.', 'Vem acompanhado.', 'Primeira vez na clínica.', 'Sensibilidade no lado direito.']) : null,
    };
    if (c.marcada < p.chegou) c.marcada = p.chegou;
    if (c.marcada > HOJE) c.marcada = HOJE;
    tudo.consultas.push(c);
    if (!passou) return c;
    const sorte = s.r();
    if (sorte < falta) c.status = 'faltou';
    else if (sorte < falta + cancela) c.status = 'cancelado';
    else {
      c.status = 'concluido';
      c.feita = true;
      if (final > 0 && pagar) {
        const quando = instante(c.dia, Math.floor((c.ini + c.minutos) / 60) % 24, (c.ini + c.minutos) % 60);
        const sorteio = s.r();
        const idade = diasEntre(c.dia, HOJE);
        if (sorteio < 0.90) c.pagamento = pagamento(s, final, quando, final >= 400 ? 6 : 1);
        else if (sorteio < 0.95 && idade < 45) c.status = 'fiado';
        else c.devendo = true;
      }
    }
    // Faltou ou cancelou: quase todo mundo remarca. Quem não remarcou é a oportunidade do funil.
    if (!c.feita && !semRemarcar && s.chance(0.68)) {
      const outra = marcar(p, nome, somarDias(c.dia, s.int(2, 9)), { chaves, valor, tratamento, orcamento, dente, n, t, minutos, falta: 0.03, cancela: 0.02, clinica, ate, hoje, pagar, semRemarcar: true });
      if (outra) return outra;
    }
    return c;
  }

  function evoluir(c) {
    const proc = c.nome;
    const modelos = EVOLUCAO[proc];
    if (!modelos || !c.feita || s.chance(0.08)) return;
    const etapa = ETAPAS[proc]?.[Math.min(c.n, ETAPAS[proc].length) - 1] ?? 'atendimento';
    const texto = s.um(modelos).replace('{d}', c.dente ? `dente ${c.dente}` : 'dente avaliado').replace('{n}', c.n).replace('{t}', c.t).replace('{etapa}', etapa);
    const fim = c.ini + c.minutos + s.int(1, 25);
    tudo.evolucoes.push({ p: c.p, texto, dia: c.dia, quando: instante(c.dia, Math.min(22, Math.floor(fim / 60)), fim % 60), prof: c.prof });
  }

  function orcar(p, consulta, itens, criado) {
    const fora = new Set(Object.entries(p.ficha.odontograma).filter(([, st]) => st.cond === 'ausente').map(([d]) => d));
    const linhas = itens.map((nome) => { const dente = denteDe(s, nome, fora); if (dente) fora.add(dente); return { nome, dente, valor: precoDe(p, nome) }; });
    const total = centavos(linhas.reduce((t, l) => t + l.valor, 0));
    const desconto = total >= 800 && s.chance(0.4) ? centavos(Math.round(total * s.um([0.03, 0.05, 0.1]) / 10) * 10) : 0;
    const o = {
      id: s.uuid(), p, clinica: consulta.clinica, prof: consulta.prof, comercial: consulta.clinica === 'bem' ? null : s.chance(0.7) ? pessoas.tiago : pessoas[consulta.clinica === 'matriz' ? 'bia' : 'kelly'],
      criado, validade: somarDias(criado, 30), total: centavos(total - desconto), desconto, itens: linhas, status: 'rascunho', desde: criado, observacoes: s.chance(0.3) ? s.um(['Condição especial para fechamento neste mês.', 'Valores válidos pela tabela atual.', 'Paciente pediu para dividir em etapas.', 'Incluído retorno sem custo.']) : null, contatos: [],
    };
    tudo.orcamentos.push(o);
    linhas.forEach((l, i) => tudo.itens.push({ o, i, ...l, id: s.uuid() }));
    const idade = diasEntre(criado, HOJE);
    const sorte = s.r();
    const aprovacao = somarDias(criado, s.peso([[0, 25], [s.int(1, 3), 35], [s.int(4, 12), 40]]));
    if (idade <= 4 && !(sorte < 0.35 && aprovacao <= HOJE)) { o.status = sorte < 0.5 ? 'rascunho' : sorte < 0.7 ? 'em_aberto' : 'enviado'; if (o.status !== 'rascunho') o.enviado = criado; }
    else if (idade <= 30) {
      // No prazo ainda: boa parte continua aberta, e é ela que enche o funil.
      o.enviado = somarDias(criado, s.int(0, 1));
      if (sorte < 0.5 && aprovacao <= HOJE) { o.status = 'aprovado'; o.aprovado = aprovacao; o.desde = aprovacao; }
      else if (sorte < 0.62) { o.status = 'recusado'; o.recusado = somarDias(criado, Math.min(idade, s.int(1, 9))); o.desde = o.recusado; o.motivo = s.um(['Achou caro neste momento', 'Vai fazer com o dentista do convênio', 'Quer pensar com calma']); }
      else { o.status = s.chance(0.35) ? 'em_aberto' : 'enviado'; o.desde = o.enviado; }
    }
    else {
      o.enviado = somarDias(criado, s.int(0, 1));
      if (sorte < 0.66 && aprovacao <= HOJE) { o.status = 'aprovado'; o.aprovado = aprovacao; o.desde = aprovacao; }
      else if (sorte < 0.80) { o.status = 'recusado'; o.recusado = somarDias(criado, Math.min(idade, s.int(1, 15))); o.desde = o.recusado; o.motivo = s.um(['Achou caro neste momento', 'Vai fazer com o dentista do convênio', 'Prefere começar no ano que vem', 'Fechou com outra clínica', 'Vai se mudar de cidade', 'Quer esperar passar uma cirurgia']); }
      else if (sorte < 0.95) { o.status = 'expirado'; o.desde = somarDias(o.validade, 1); }
      else { o.status = 'enviado'; o.desde = o.enviado; }
    }
    if (o.status === 'rascunho') o.comercial = null;
    // Contatos de quem corre atrás: nenhum em parte dos parados, para o funil ter o que mostrar.
    if (['enviado', 'em_aberto', 'recusado', 'expirado'].includes(o.status) && s.chance(0.6)) {
      let d = o.enviado ?? criado;
      const quem = o.comercial ?? o.prof;
      for (let i = 0; i < s.int(1, 3); i += 1) {
        d = somarDias(d, s.int(2, 6));
        if (d > HOJE || (o.recusado && d > o.recusado)) break;
        o.contatos.push({ o, p, dia: d, quando: instante(d, s.int(9, 17), s.int(0, 59)), canal: s.peso([['whatsapp', 60], ['ligacao', 30], ['presencial', 10]]), quem, resumo: s.um(['Recebeu o orçamento e vai conversar em casa.', 'Pediu para ligar na semana que vem.', 'Perguntou se parcela em mais vezes.', 'Não atendeu. Deixei mensagem.', 'Gostou do plano, quer começar depois das férias.', 'Quer comparar com outra clínica.', 'Pediu desconto à vista.']) });
      }
      if (o.contatos.length) o.ultimo = o.contatos.at(-1).quando;
      if (['enviado', 'em_aberto'].includes(o.status) && s.chance(0.55)) o.proximo = dia(s.peso([[-s.int(1, 6), 25], [0, 25], [s.int(1, 9), 50]]));
    }
    tudo.contatos.push(...o.contatos);
    return o;
  }

  function cobrar(o) {
    const descricao = `Orçamento aprovado (${o.itens.length} ${o.itens.length === 1 ? 'item' : 'itens'})`;
    const base = { p: o.p, clinica: o.clinica, descricao, orcamento: o, prof: o.prof, criado: instante(o.aprovado, s.int(9, 18), s.int(0, 59)) };
    const quando = (d) => instante(d, s.int(9, 18), s.int(0, 59));
    const modo = o.total < 500 ? 'unico' : s.peso([['unico', 38], ['cartao', 30], ['parcelas', 32]]);
    if (modo !== 'parcelas') {
      const pagou = s.chance(0.94) || diasEntre(o.aprovado, HOJE) > 180;
      const quandoPagou = somarDias(o.aprovado, s.peso([[0, 70], [s.int(1, 10), 30]]));
      if (pagou && quandoPagou <= HOJE) tudo.debitos.push({ ...base, valor: o.total, status: 'pago', pagamento: pagamento(s, o.total, quando(quandoPagou), modo === 'cartao' ? 12 : 1) });
      else tudo.debitos.push({ ...base, valor: o.total, status: 'pendente', vencimento: somarDias(o.aprovado, 10) });
      return;
    }
    const n = s.int(2, o.total > 5000 ? 12 : 8);
    const base100 = Math.floor((o.total * 100) / n);
    const sobra = Math.round(o.total * 100) - base100 * n;
    const partes = Array.from({ length: n }, (_, i) => (base100 + (i < sobra ? 1 : 0)) / 100);
    const primeiro = somarDias(o.aprovado, s.int(0, 7));
    const bom = s.chance(0.88);
    const mae = {};
    for (let i = 0; i < n; i += 1) {
      const venc = somarMeses(primeiro, i);
      const d = { ...base, valor: partes[i], valorOriginal: i === 0 ? o.total : null, parcela: i + 1, parcelas: n, vencimento: venc, mae: i === 0 ? null : mae, status: 'pendente' };
      if (venc <= HOJE && (bom ? s.chance(0.985) : s.chance(0.62) && (i < 2 || s.chance(0.5)))) {
        const pagouEm = somarDias(venc, s.peso([[0, 55], [-s.int(1, 3), 15], [s.int(1, 9), 30]]));
        if (pagouEm <= HOJE) { d.status = 'pago'; d.pagamento = pagamento(s, d.valor, quando(pagouEm), 1); }
      }
      // Dívida com mais de meio ano não fica aberta para sempre: ou a clínica fez acordo, ou recebeu com atraso.
      if (d.status === 'pendente' && venc < dia(-190)) {
        if (s.chance(0.35)) Object.assign(d, { status: 'cancelado', cancelado: { em: instante(somarDias(venc, s.int(120, 180)), 15), por: pessoas.fabi.nome, motivo: s.um(['Acordo com o paciente', 'Dívida antiga perdoada', 'Negociado em outra parcela']) } });
        else { d.status = 'pago'; d.pagamento = pagamento(s, d.valor, quando(somarDias(venc, s.int(20, 170))), 1); }
      }
      if (i === 0) d.eu = mae;
      tudo.debitos.push(d);
    }
  }

  function tratar(p, o, desde) {
    let d = desde;
    for (const [i, item] of o.itens.entries()) {
      const proc = PROC.get(item.nome);
      const [sessoes, passo] = SESSOES[item.nome] ?? [1, 0];
      const trat = { id: s.uuid(), p, clinica: o.clinica, nome: item.nome, dente: item.dente, valor: item.valor, status: 'planejado', data: o.aprovado, o, prof: null, criado: instante(o.aprovado, 12, i), n: tudo.tratamentos.length };
      item.tratamento = trat;
      tudo.tratamentos.push(trat);
      marcarDente(p.ficha, item.nome, item.dente, false);
      let proximo = somarDias(d, i === 0 ? s.int(2, 10) : s.int(3, 12));
      let feitas = 0;
      const abandona = s.chance(0.06) ? s.int(1, sessoes) : 99;
      for (let n = 1; n <= sessoes; n += 1) {
        if (proximo > dia(40) || n > abandona) break;
        const clinica = proc.especialidade === 'Harmonização orofacial' && o.clinica === 'filial' ? 'matriz' : o.clinica;
        const c = marcar(p, item.nome, proximo, { valor: 0, tratamento: trat, orcamento: o, dente: item.dente, n, t: sessoes, clinica, pagar: false });
        if (!c) break;
        trat.prof ??= c.prof;
        if (!c.feita) { d = c.dia; break; }
        feitas += 1;
        evoluir(c);
        d = c.dia;
        proximo = somarDias(c.dia, Math.max(1, passo + s.int(-2, 4)));
      }
      trat.prof ??= o.prof;
      if (feitas === sessoes) { trat.status = 'concluido'; trat.data = d; marcarDente(p.ficha, item.nome, item.dente, true); posOperatorio(p, trat, d); }
      else if (feitas > 0) trat.status = 'andamento';
      if (PROTESES[item.nome] && (feitas > 0 || s.chance(0.5)) && !(trat.status === 'concluido' && diasEntre(d, HOJE) > 40)) pedirProtese(trat, feitas, sessoes, d);
      if (HOF[item.nome]) harmonizar(p, item, trat, d);
      // A maioria dos procedimentos seguintes começa enquanto o anterior ainda anda; um só começa depois.
      if (s.chance(0.5)) d = desde;
    }
  }

  function pedirProtese(trat, feitas, sessoes, d) {
    const [categoria, tipo] = PROTESES[trat.nome];
    const coluna = trat.status === 'concluido' ? 4 : feitas === 0 ? 0 : feitas === 1 ? 1 : s.peso([[1, 20], [2, 50], [3, 30]]);
    const provas = PROVAS[tipo] ?? [];
    tudo.proteses.push({
      trat, coluna, categoria, tipo, valor: tabela[trat.clinica].get(trat.nome).custo, entrega: trat.status === 'concluido' ? d : somarDias(HOJE, s.int(-4, 16)),
      descricao: s.um(['Enviar com registro de mordida.', 'Ajustar ponto de contato.', 'Caprichar na caracterização da cor.', 'Paciente vai viajar: prioridade.', 'Moldagem digital enviada por e-mail.', '']),
      cor: s.um(['A1', 'A2', 'A2', 'A3', 'B1', 'BL2']), gengiva: categoria === 'Removível' ? s.um(['Média', 'Clara']) : null, posicao: trat.dente ? (Number(trat.dente) < 30 ? 'Superior' : 'Inferior') : s.um(['Superior', 'Inferior', 'Ambas']),
      checklist: provas.map((tarefa, i) => ({ tarefa, feito: coluna === 4 || i < coluna - 1 })), criado: trat.criado,
    });
  }

  function harmonizar(p, item, trat, d) {
    const h = HOF[item.nome];
    p.ficha.marcacoes_hof ??= [];
    if (trat.status !== 'concluido') return;
    const produto = s.um(h.produto);
    h.pontos.forEach(([x, y, tipo, texto, dose], i) => p.ficha.marcacoes_hof.push({ id: `hof-${trat.id.slice(0, 8)}-${i}`, x: x + s.int(-1, 1), y: y + s.int(-1, 1), texto, data: d, tipo, dosagem: dose, unidade: h.unidade, produto, sessao: d }));
    if (s.chance(0.75)) {
      p.ficha.hof_fotos ??= [];
      for (const angulo of s.varios(['Frontal', 'Perfil E', 'Perfil D', '45° E', '45° D'], s.int(1, 3))) {
        const id = s.uuid();
        const caminho = `pacientes/${p.id}/hof/${Date.parse(`${d}T15:00:00Z`) + s.int(1, 9999)}_${angulo.replace(/[°\s]/g, '')}.jpg`;
        p.ficha.hof_fotos.push({ id, sessao: d, angulo, storagePath: caminho, criado_em: ateAgora(instante(d, 16)) });
        tudo.arquivos.push({ caminho, p, tipo: 'hof', angulo, sexo: p.sexo });
      }
    }
  }

  function posOperatorio(p, trat, d) {
    const prof = trat.prof;
    if (/Extração|Implante|Enxerto|Frenectomia/.test(trat.nome) && s.chance(0.7)) {
      const alergia = p.ficha.condicoes.includes('Alergia Antibiótico');
      emitir(p, trat.clinica, prof, 'receita', d, `RECEITUÁRIO\n\nPaciente: ${p.nome}\n${p.linha.cpf ? `CPF: ${p.linha.cpf}\n` : ''}Data: ${br(d)}\n\nUSO ORAL:\n\n1. ${alergia ? 'Clindamicina 300 mg' : 'Amoxicilina 500 mg'} ____ 1 caixa\n   Tomar 1 cápsula de 8 em 8 horas por 7 dias.\n\n2. Ibuprofeno 600 mg ____ 1 caixa\n   Tomar 1 comprimido de 8 em 8 horas por 3 dias, se houver dor.\n\nUSO TÓPICO:\n\n3. Digluconato de clorexidina 0,12% ____ 1 frasco\n   Bochechar 15 mL por 1 minuto, 2 vezes ao dia, a partir do dia seguinte.`);
    }
    if (/siso|Implante/.test(trat.nome) && s.chance(0.6)) emitir(p, trat.clinica, prof, 'atestado', d, `ATESTADO\n\nAtesto, para os devidos fins, que ${p.nome}${p.linha.cpf ? `, CPF ${p.linha.cpf},` : ''} esteve sob meus cuidados em ${br(d)} para procedimento cirúrgico odontológico, necessitando de ${s.int(1, 3)} dia(s) de repouso a partir desta data.\n\nCID: K01.1`);
  }

  function emitir(p, clinica, prof, tipo, d, texto) {
    tudo.documentos.push({ p, clinica, tipo: `ortus/${tipo}`, titulo: { receita: 'Receita', atestado: 'Atestado', contrato: 'Contrato' }[tipo], dia: d, quando: ateAgora(instante(d, s.int(9, 18), s.int(0, 59))), prof, texto });
  }

  function contratar(o) {
    emitir(o.p, o.clinica, o.prof, 'contrato', o.aprovado, `CONTRATO DE PRESTAÇÃO DE SERVIÇOS ODONTOLÓGICOS\n\nContratante: ${o.p.nome}${o.p.linha.cpf ? `, CPF ${o.p.linha.cpf}` : ''}.\n\nCLÁUSULA 1 - DO OBJETO\nPrestação dos serviços: ${o.itens.map((i) => i.nome).join(', ')}.\n\nCLÁUSULA 2 - DO VALOR\nO valor total do tratamento é de ${brl(o.total)}, pago conforme combinado na recepção.\n\nCLÁUSULA 3 - DAS RESPONSABILIDADES\nO paciente compromete-se a comparecer às consultas e seguir as orientações do profissional.\n\n${br(o.aprovado)}.\n\n___________________\nCONTRATADA\n\n___________________\nCONTRATANTE`);
  }

  function radiografar(p, d) {
    const nome = s.um(['radiografia-panoramica.jpg', 'periapical.jpg', 'foto-intraoral.jpg', 'panoramica-inicial.jpg']);
    const caminho = `pacientes/${p.id}/documentos/${Date.parse(`${d}T14:00:00Z`) + s.int(1, 9999)}_${nome}.jpg`;
    tudo.documentos.push({ p, tipo: 'image/jpeg', titulo: nome, dia: d, quando: instante(d, 14, s.int(0, 59)), caminho });
    tudo.arquivos.push({ caminho, p, tipo: nome.startsWith('foto') ? 'intraoral' : 'radiografia', documento: true });
  }

  function anamnese(p, d, prof) {
    const sn = (chance) => (s.chance(chance) ? 'Sim' : 'Não');
    const com = (c) => p.ficha.condicoes.includes(c);
    let modelo = ['geral', 'Anamnese Odontológica Geral', {
      q1: s.um(['Dor ao mastigar do lado direito', 'Sensibilidade ao gelado', 'Quer clarear os dentes', 'Gengiva sangrando ao escovar', 'Dente quebrado', 'Check-up', 'Mau hálito', 'Quer fechar o espaço de um dente que perdeu']),
      q2: com('Diabetes') || com('Hipertensão') || com('Cardiopatia') ? { sim_nao: 'Sim', texto: p.ficha.condicoes.filter((c) => /Diab|Hiper|Cardio/.test(c)).join(', ') } : { sim_nao: 'Não', texto: '' },
      q3: p.ficha.medicamentos.length ? { sim_nao: 'Sim', texto: p.ficha.medicamentos.join(', ') } : { sim_nao: 'Não', texto: '' },
      q4: com('Alergia Antibiótico') ? { sim_nao: 'Sim', texto: 'Penicilina' } : { sim_nao: 'Não', texto: '' }, q5: p.sexo === 'feminino' && p.idade > 17 && p.idade < 45 ? sn(0.05) : 'Não', q6: com('Fumante') ? 'Sim' : 'Não', q7: sn(0.35), q8: com('Alergia Anestésico') ? 'Sim' : 'Não',
      q9: com('Hipertensão') ? s.um(['14 por 9', '13 por 9', '15 por 10']) : s.um(['12 por 8', '11 por 7', '12 por 7', 'Não sabe']), q10: s.um(['Restaurações antigas', 'Canal há 5 anos', 'Nunca fez tratamento', 'Usou aparelho na adolescência', 'Extraiu os sisos', 'Só limpeza']),
    }, [['q1', 'Queixa principal', 'texto'], ['q2', 'Possui alguma doença sistêmica? (diabetes, hipertensão etc.)', 'sim_nao_texto'], ['q3', 'Faz uso contínuo de medicamentos? Quais?', 'sim_nao_texto'], ['q4', 'Possui alergia a algum medicamento?', 'sim_nao_texto'], ['q5', 'Está gestante?', 'sim_nao'], ['q6', 'Fuma?', 'sim_nao'], ['q7', 'Faz uso de bebida alcoólica?', 'sim_nao'], ['q8', 'Já teve alguma reação a anestésico?', 'sim_nao'], ['q9', 'Pressão arterial atual', 'texto'], ['q10', 'Histórico de tratamentos odontológicos anteriores', 'texto']]];
    if (p.perfil === 'crianca') modelo = ['pediatrica', 'Anamnese Pediátrica', { q1: s.um(['2 anos', '3 anos', '5 anos', 'É a primeira vez']), q2: s.um(['Chupeta até os 3 anos', 'Chupa o dedo para dormir', 'Nenhum', 'Mamadeira à noite']), q3: s.um(['2 vezes ao dia', '3 vezes ao dia', '1 vez, à noite']), q4: sn(0.6), q5: sn(0.5), q6: com('Alergia Antibiótico') ? 'Amoxicilina' : 'Nenhuma', q7: 'Pediatra', q8: s.um(['Tranquilo', 'Ansioso', 'Agitado', 'Cooperativo']) }, [['q1', 'Idade da primeira visita ao dentista', 'texto'], ['q2', 'Possui hábitos (chupar dedo, mamadeira, chupeta)?', 'texto'], ['q3', 'Qual a frequência de escovação diária?', 'texto'], ['q4', 'Faz uso de flúor?', 'sim_nao'], ['q5', 'Já teve cárie?', 'sim_nao'], ['q6', 'Possui alguma alergia?', 'texto'], ['q7', 'Acompanhamento médico atual', 'texto'], ['q8', 'Comportamento da criança', 'multipla']]];
    else if (p.perfil === 'orto') modelo = ['ortodontica', 'Anamnese Ortodôntica', { q1: sn(0.2), q2: sn(0.15), q3: sn(0.15), q4: sn(0.25), q5: sn(0.3), q6: s.um(['Mãe usou aparelho', 'Não', 'Pai tem mordida cruzada']), q7: s.um(['Alinhar os dentes da frente', 'Corrigir a mordida', 'Fechar espaços', 'Estética do sorriso']) }, [['q1', 'Já fez tratamento ortodôntico antes?', 'sim_nao'], ['q2', 'Tem dificuldade para mastigar?', 'sim_nao'], ['q3', 'Sente dor na ATM?', 'sim_nao'], ['q4', 'Tem hábito de ranger os dentes (bruxismo)?', 'sim_nao'], ['q5', 'Respira pela boca?', 'sim_nao'], ['q6', 'Possui histórico familiar de problemas ortodônticos?', 'texto'], ['q7', 'Objetivo principal do tratamento', 'texto']]];
    const [id, nome, respostas, perguntas] = modelo;
    const paciente = s.chance(0.55);
    tudo.anamneses.push({ p, modelo: id, nome, respostas, perguntas: perguntas.map(([qid, label, tipo]) => ({ id: qid, label, tipo, ...(tipo === 'multipla' ? { opcoes: ['Tranquilo', 'Ansioso', 'Agitado', 'Cooperativo'] } : {}) })), dia: d, quando: instante(d, s.int(8, 17), s.int(0, 59)), por: paciente ? 'paciente' : 'profissional', prof: paciente ? null : prof });
  }

  /** A vida do paciente na clínica, do primeiro contato até hoje (e o que já está marcado para a frente). */
  function viver(p, { hojeNovo = false } = {}) {
    const perfil = PERFIS[p.perfil];
    if (s.chance(0.03) && !hojeNovo) return p; // só o cadastro
    const chaves = p.perfil === 'crianca' || p.perfil === 'orto' || p.perfil === 'hof' || p.perfil === 'implante' || p.perfil === 'protese' ? QUEM_FAZ[p.clinica][perfil.especialidade] : null;
    const clinica = p.perfil === 'hof' && p.clinica === 'filial' ? 'matriz' : p.clinica;
    const av = marcar(p, 'Avaliação', somarDias(p.chegou, s.int(0, 5)), { chaves: clinica === p.clinica ? chaves : QUEM_FAZ[clinica]['Harmonização orofacial'], clinica, falta: 0.07, cancela: 0.04 });
    if (!av?.feita) return p;
    evoluir(av);
    if (s.chance(0.75)) anamnese(p, av.dia, av.prof);
    if (s.chance(p.perfil === 'implante' || p.perfil === 'siso' || p.perfil === 'endo' ? 0.4 : 0.1)) radiografar(p, av.dia);
    if (s.chance(0.12)) return p; // avaliação sem orçamento
    const criado = somarDias(av.dia, s.peso([[0, 70], [1, 20], [s.int(2, 4), 10]]));
    if (criado > HOJE) return p;
    const o = orcar(p, av, perfil.itens(s), criado);
    if (o.status !== 'aprovado') return p;
    if (o.total >= 1500 && s.chance(0.7)) contratar(o);
    cobrar(o);
    tratar(p, o, o.aprovado);
    if (p.perfil === 'orto' && o.itens.some((i) => /Instalação/.test(i.nome))) {
      const inicio = tudo.consultas.filter((c) => c.p === p && /Instalação/.test(c.nome) && c.feita).at(-1)?.dia;
      if (inicio) {
        let d = somarDias(inicio, s.int(26, 34));
        for (let i = 0; i < 24 && d <= dia(42); i += 1) {
          const c = marcar(p, 'Manutenção de aparelho', d, { chaves: QUEM_FAZ[p.clinica].Ortodontia, dente: s.um(DENTES.pre) });
          if (!c) break;
          evoluir(c);
          d = somarDias(c.dia, s.int(27, 36));
        }
      }
    }
    // Volta para a limpeza de seis em seis meses, e às vezes com um problema novo.
    let volta = somarDias(o.aprovado, s.int(150, 210));
    while (volta <= dia(40)) {
      if (!s.chance(0.72)) break;
      const urgente = s.chance(0.2) && p.perfil !== 'crianca';
      const c = marcar(p, urgente ? 'Consulta de urgência' : p.perfil === 'crianca' ? 'Aplicação de flúor' : 'Limpeza', volta, { dente: denteDe(s, 'Consulta de urgência') });
      if (!c) break;
      if (c.feita) evoluir(c);
      volta = somarDias(c.dia, s.int(150, 210));
    }
    return p;
  }

  return { tudo, novoPaciente, viver, marcar, evoluir, pagamentoDe: (valor, quando) => pagamento(s, valor, quando, 1) };
}
