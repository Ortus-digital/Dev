// O que os outros arquivos desta pasta usam: sorteio que dá sempre o mesmo resultado, datas em Brasília e gente inventada.
import crypto from 'node:crypto';

/** Sorteio com semente: develop e staging saem iguais, e um defeito visto uma vez aparece de novo. */
export function criarSorteio(semente) {
  let a = semente >>> 0;
  const r = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (de, ate) => de + Math.floor(r() * (ate - de + 1));
  return {
    r, int,
    chance: (p) => r() < p,
    um: (lista) => lista[Math.floor(r() * lista.length)],
    /** Um de [[valor, peso], …]. */
    peso(pares) { let x = r() * pares.reduce((s, [, p]) => s + p, 0); for (const [v, p] of pares) { x -= p; if (x < 0) return v; } return pares.at(-1)[0]; },
    varios(lista, n) { const copia = [...lista]; const saida = []; while (saida.length < n && copia.length) saida.push(copia.splice(Math.floor(r() * copia.length), 1)[0]); return saida; },
    uuid() { const b = Buffer.from(Array.from({ length: 16 }, () => Math.floor(r() * 256))); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80; const h = b.toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; },
  };
}

// ------------------------------------------------------------------- datas
// Brasília não tem mais horário de verão: é sempre UTC-3.
const DIA_MS = 86_400_000;
export const AGORA = new Date();
export const HOJE = new Date(AGORA.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
export const HORA_AGORA = Number(new Date(AGORA.getTime() - 3 * 3_600_000).toISOString().slice(11, 13)) + Number(AGORA.toISOString().slice(14, 16)) / 60;
export const somarDias = (dia, n) => new Date(Date.parse(`${dia}T12:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);
/** AAAA-MM-DD de hoje mais n dias. */
export const dia = (n) => somarDias(HOJE, n);
export const diasEntre = (de, ate) => Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / DIA_MS);
/** 0 = domingo. */
export const diaDaSemana = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
export const instante = (d, hora, minuto = 0) => `${d}T${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}:00-03:00`;
/** O que já aconteceu não pode ter hora à frente do relógio. */
export const ateAgora = (quando) => (new Date(quando) > AGORA ? AGORA.toISOString() : quando);
export const somarMeses = (d, n) => { const [a, m, x] = d.split('-').map(Number); const ultimo = new Date(Date.UTC(a, m - 1 + n + 1, 0)).getUTCDate(); return new Date(Date.UTC(a, m - 1 + n, Math.min(x, ultimo), 12)).toISOString().slice(0, 10); };
export const primeiroDoMes = (d) => `${d.slice(0, 7)}-01`;
export const brl = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const br = (d) => d.split('-').reverse().join('/');
export const centavos = (v) => Math.round(v * 100) / 100;

// ------------------------------------------------------------------- gente
export const MULHERES = 'Adriana Alessandra Aline Amanda Andréia Ângela Beatriz Bianca Bruna Camila Carolina Cecília Clarice Cláudia Cristiane Daniela Débora Eduarda Elaine Elisa Fernanda Flávia Gabriela Giovana Heloísa Ingrid Isabela Jaqueline Joana Juliana Karina Larissa Laura Letícia Lorena Luana Lúcia Luísa Maitê Manuela Marcela Mariana Marta Michele Milena Mirela Mônica Natália Nicole Olívia Patrícia Priscila Raquel Rebeca Regina Renata Rita Roberta Sabrina Sandra Sílvia Simone Sofia Solange Tainá Tatiane Teresa Valentina Vanessa Vera Verônica Vitória Viviane Yasmin'.split(' ').concat('Ana Clara', 'Ana Luíza', 'Maria Eduarda', 'Maria Helena', 'Maria José');
export const HOMENS = 'Alan Alexandre Anderson André Antônio Arthur Augusto Benício Bernardo Breno Bruno Caetano Carlos César Cristiano Daniel Danilo Davi Diego Douglas Edson Eduardo Elias Emanuel Enzo Érico Fábio Felipe Fernando Francisco Gabriel Geraldo Gilberto Guilherme Gustavo Heitor Henrique Hugo Igor Ivan Jair Joaquim Jonas Jorge José Leandro Leonardo Lucas Luciano Luiz Marcelo Márcio Marcos Mateus Maurício Miguel Murilo Nelson Nicolas Otávio Paulo Pedro Rafael Raul Renan Ricardo Roberto Rodrigo Rogério Samuel Sérgio Thiago Tomás Valter Vicente Vinícius Vitor Wagner Wesley'.split(' ').concat('João Pedro', 'João Paulo', 'José Carlos', 'Luiz Fernando', 'Paulo Henrique');
export const SOBRENOMES = 'Abreu Aguiar Almeida Alves Amaral Andrade Antunes Araújo Arruda Azevedo Barbosa Barros Bastos Batista Bezerra Borges Braga Brito Campos Cardoso Carvalho Castro Cavalcanti Coelho Correia Costa Cunha Dantas Dias Duarte Esteves Farias Fernandes Ferraz Ferreira Figueiredo Fonseca Freitas Furtado Garcia Gomes Gonçalves Guimarães Leal Leite Lima Lopes Macedo Machado Magalhães Maia Marques Martins Matos Medeiros Meireles Melo Mendes Menezes Miranda Monteiro Moraes Moreira Moura Nascimento Neves Nogueira Novaes Nunes Oliveira Pacheco Paiva Peixoto Pereira Pinheiro Pinto Pires Prado Queiroz Ramos Reis Rezende Ribeiro Rocha Rodrigues Sales Sampaio Santana Santos Silva Silveira Siqueira Soares Souza Tavares Teixeira Torres Valente Vasconcelos Vaz Vieira Xavier'.split(' ');

export const semAcento = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Ruas públicas de verdade, com o CEP delas: o cadastro confere o CEP. O número e quem mora são inventados. */
export const ENDERECOS = {
  'São Paulo': [['01310-100', 'Avenida Paulista', 'Bela Vista'], ['04538-132', 'Avenida Brigadeiro Faria Lima', 'Itaim Bibi'], ['05422-030', 'Rua dos Pinheiros', 'Pinheiros'], ['04101-300', 'Rua Vergueiro', 'Vila Mariana'], ['01414-001', 'Rua Haddock Lobo', 'Cerqueira César'], ['02012-021', 'Rua Voluntários da Pátria', 'Santana'], ['03102-002', 'Rua da Mooca', 'Mooca'], ['04743-030', 'Rua Barão do Rio Branco', 'Santo Amaro'], ['05014-000', 'Rua Cardoso de Almeida', 'Perdizes'], ['01223-010', 'Rua Marquês de Itu', 'Vila Buarque']],
  Campinas: [['13010-002', 'Avenida Francisco Glicério', 'Centro'], ['13025-151', 'Rua Coronel Quirino', 'Cambuí'], ['13015-904', 'Rua Conceição', 'Centro'], ['13024-200', 'Avenida Júlio de Mesquita', 'Cambuí'], ['13070-150', 'Avenida Barão de Itapura', 'Guanabara']],
  Santos: [['11055-000', 'Avenida Ana Costa', 'Gonzaga'], ['11045-001', 'Avenida Conselheiro Nébias', 'Boqueirão'], ['11025-001', 'Rua Oswaldo Cruz', 'Boqueirão']],
};

export function criarGente(s) {
  const usados = new Set();
  const cpfs = new Set();
  return {
    nome(sexo) {
      for (;;) {
        const nome = [s.um(sexo === 'feminino' ? MULHERES : HOMENS), ...s.varios(SOBRENOMES, s.chance(0.6) ? 2 : 1)].join(' ');
        if (!usados.has(nome)) { usados.add(nome); return nome; }
      }
    },
    /** Dígitos certos, para o cadastro aceitar, numa faixa (999…) que não é a de ninguém. */
    cpf() {
      for (;;) {
        const n = [9, 9, 9, ...Array.from({ length: 6 }, () => s.int(0, 9))];
        for (const p of [10, 11]) { const x = n.reduce((t, d, i) => t + d * (p - i), 0) % 11; n.push(x < 2 ? 0 : 11 - x); }
        const t = n.join('');
        if (!cpfs.has(t)) { cpfs.add(t); return `${t.slice(0, 3)}.${t.slice(3, 6)}.${t.slice(6, 9)}-${t.slice(9)}`; }
      }
    },
    rg: () => `${s.int(10, 59)}.${String(s.int(0, 999)).padStart(3, '0')}.${String(s.int(0, 999)).padStart(3, '0')}-${s.int(0, 9)}`,
    /** Celular que começa com 90: a faixa não existe. Tocar em WhatsApp num paciente daqui não chama ninguém. */
    celular: (ddd) => `(${ddd}) 90${String(s.int(0, 999)).padStart(3, '0')}-${String(s.int(0, 9999)).padStart(4, '0')}`,
    /** Domínio .test: não existe na internet. */
    email(nome) { const p = semAcento(nome).toLowerCase().split(' '); return `${p[0]}.${p.at(-1)}${s.int(1, 99)}@paciente.test`; },
    endereco(cidade) { const [cep, rua, bairro] = s.um(ENDERECOS[cidade]); return { cep, rua, bairro, cidade, uf: 'SP', numero: String(s.int(12, 2400)), complemento: s.chance(0.45) ? s.um([`Apto ${s.int(1, 18)}${s.int(1, 4)}`, `Casa ${s.int(1, 9)}`, `Bloco ${s.um(['A', 'B', 'C'])}, apto ${s.int(11, 164)}`, 'Fundos']) : null }; },
  };
}

// ------------------------------------------------------------------- banco
/** As datas que podem ser do futuro; as outras são de coisa que já aconteceu. */
const PODE_SER_DEPOIS = new Set(['data_hora', 'expires_at', 'link_expira_em']);

/** Grava muitas linhas de uma vez, em blocos. As colunas são as da primeira linha; o que falta numa linha vai como nulo. */
export function criarGravador(sql) {
  const tipos = new Map();
  async function tiposDe(tabela) {
    if (!tipos.has(tabela)) {
      const { rows } = await sql(`SELECT attname, format_type(atttypid, atttypmod) AS tipo FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`, [`public.${tabela}`]);
      tipos.set(tabela, new Map(rows.map((l) => [l.attname, l.tipo])));
    }
    return tipos.get(tabela);
  }
  return {
    async gravar(tabela, linhas, bloco = 400) {
      if (!linhas.length) return;
      const t = await tiposDe(tabela);
      const colunas = [...new Set(linhas.flatMap((l) => Object.keys(l)))];
      for (const c of colunas) if (!t.has(c)) throw new Error(`${tabela} não tem a coluna ${c}`);
      const passadas = colunas.filter((c) => t.get(c) === 'timestamp with time zone' && !PODE_SER_DEPOIS.has(c));
      linhas = linhas.map((l) => ({ ...l, ...Object.fromEntries(passadas.filter((c) => l[c]).map((c) => [c, ateAgora(l[c])])) }));
      for (let i = 0; i < linhas.length; i += bloco) {
        await sql(`INSERT INTO public.${tabela} (${colunas.join(', ')}) SELECT ${colunas.map((c) => `x.${c}`).join(', ')}
          FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS e(linha, ordem),
               jsonb_to_record(e.linha) AS x(${colunas.map((c) => `${c} ${t.get(c)}`).join(', ')}) ORDER BY e.ordem`, [JSON.stringify(linhas.slice(i, i + bloco))]);
      }
    },
    /** Números reservados na sequência da tabela: dá para ligar uma linha à outra antes de gravar. */
    async reservar(tabela, quantos) {
      const { rows } = await sql(`SELECT nextval(pg_get_serial_sequence($1, 'id'))::bigint AS id FROM generate_series(1, $2::int)`, [`public.${tabela}`, quantos]);
      return rows.map((l) => Number(l.id));
    },
  };
}
export const resumo = (texto) => crypto.createHash('sha256').update(texto).digest('hex');
