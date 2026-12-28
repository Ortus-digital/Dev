/**
 * A nuvem de mentira dos testes de sincronização, e os computadores que falam com ela.
 *
 * Um servidor em 127.0.0.1 que responde como a API do site no que o aplicativo usa: a porta de dados
 * (`POST /api/dados`, com o pedido de lib/dados/pedido.ts), a pergunta das novidades e a do acesso. Imita do banco o que
 * o sincronizador precisa: comparação com vazio, chave que não se repete, exclusão que deixa aviso, carimbo
 * `updated_at` dado pelo servidor. Quem fala com ela são os módulos de verdade (desktop/lib/nuvem.cjs e
 * sync.cjs), sobre bancos SQLite de verdade, um por "máquina".
 *
 * Usado por scripts/desktop-sync-teste.mjs e scripts/desktop-perdas-teste.mjs.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { abrirBanco } = require(path.join(raiz, 'desktop', 'lib', 'sqlite.cjs'));
const { criarNuvem: ligarNaNuvem } = require(path.join(raiz, 'desktop', 'lib', 'nuvem.cjs'));
const { criarSync } = require(path.join(raiz, 'desktop', 'lib', 'sync.cjs'));
const { TABELAS, ORDEM_SYNC } = require(path.join(raiz, 'desktop', 'lib', 'esquema.cjs'));

export const CLINICA = 17;
export const PESSOA = '00000000-0000-4000-8000-000000000001';
// O que o gatilho de modo de consulta responde (migration 20261124_assinaturas).
export const RECUSA_CONSULTA = {
  status: 402,
  code: 'PT402',
  hint: 'assinatura_bloqueada',
  message: 'Assinatura suspensa: o sistema está em modo de consulta. Os dados continuam disponíveis para leitura; para voltar a gravar, regularize o pagamento em Assinatura.',
};
const resultados = [];
let modo = '';
export const check = (nome, ok, detalhe = '') => resultados.push({ nome: `${modo}${nome}`, ok: Boolean(ok), detalhe: String(detalhe ?? '') });
export const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * O que a pessoa fez `segundos` atrás, pelo relógio do computador. A hora da nuvem só se conhece a menos de um segundo:
 * para saber quem mexeu por último, as duas edições precisam estar mais longe que isso.
 */
export function noPassado(segundos, fazer) {
  const { Date: deVerdade } = globalThis;
  const agora = () => deVerdade.now() - segundos * 1000;
  globalThis.Date = class extends deVerdade {
    constructor(...partes) { super(...(partes.length ? partes : [agora()])); }

    static now() { return agora(); }
  };
  try {
    return fazer();
  } finally {
    globalThis.Date = deVerdade;
  }
}

// O motor escreve no log a cada falha esperada (rede caída, item recusado).
// Guardamos para mostrar só se algum teste falhar.
const logCapturado = [];
export const noRegistro = (trecho) => logCapturado.some((linha) => linha.includes(trecho));
const consoleOriginal = { log: console.log, error: console.error };
console.log = (...args) => logCapturado.push(args.join(' '));
console.error = (...args) => logCapturado.push(args.join(' '));

// --------------------------------------------------------------------- nuvem
/** Carimbo em microssegundos, nos dois formatos que circulam (…Z e …+00:00). */
export function micros(texto) {
  const m = String(texto).match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/);
  if (!m) return NaN;
  return Date.parse(`${m[1]}${m[3]}`) * 1000 + Number((m[2] || '').padEnd(6, '0'));
}

/** Como o Postgres escreve um timestamptz em UTC: sem zeros à direita na fração. */
export function textoDeMicros(us) {
  const base = new Date(Math.floor(us / 1000)).toISOString().slice(0, 19);
  const fracao = String(us % 1_000_000).padStart(6, '0').replace(/0+$/, '');
  return `${base}${fracao ? `.${fracao}` : ''}+00:00`;
}

const COLUNAS_DE_TEMPO = new Set(['updated_at', 'excluido_em', 'created_at']);

function comparar(coluna, a, b) {
  if (COLUNAS_DE_TEMPO.has(coluna)) return micros(a) - micros(b);
  const [x, y] = [Number(a), Number(b)];
  if (Number.isFinite(x) && Number.isFinite(y) && String(a).trim() !== '' && String(b).trim() !== '') return x - y;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/** Erro do banco como a API o devolve (api/src/comum/erros.ts). */
const recusa = (status, code, message) => Object.assign(new Error(message), { status, code });

/** A linha passa no filtro? Como no Postgres, comparar com vazio não é verdade nem mentira, e a linha fica de fora. */
function passa(linha, { op, col, valor }) {
  if (op === 'or') return valor.some((f) => passa(linha, f));
  if (op === 'and') return valor.every((f) => passa(linha, f));
  const tem = linha[col] ?? null;
  if (op === 'is') return tem === valor;
  if (tem === null) return false;
  if (op === 'in') return valor.map(String).includes(String(tem));
  const c = comparar(col, tem, valor);
  switch (op) {
    case 'eq': return c === 0;
    case 'gt': return c > 0;
    case 'gte': return c >= 0;
    case 'lt': return c < 0;
    case 'lte': return c <= 0;
    default: throw recusa(400, 'pedido_invalido', `Filtro que não conheço: ${op}`);
  }
}
const colunasDoFiltro = ({ op, col, valor }) => (op === 'or' || op === 'and' ? valor.flatMap(colunasDoFiltro) : [col]);

export function criarNuvem() {
  /** @type {Map<string, Map<string, Record<string, unknown>>>} */
  const tabelas = new Map([...ORDEM_SYNC, 'sync_exclusoes'].map((nome) => [nome, new Map()]));
  /** Colunas que cada tabela tem na nuvem (o espelho, mais o que o teste acrescentar). */
  const colunas = new Map(ORDEM_SYNC.map((nome) => [nome, new Set(Object.keys(TABELAS[nome].colunas))]));
  colunas.set('sync_exclusoes', new Set(['id', 'tabela', 'linha_id', 'clinica_id', 'excluido_em']));
  let relogio = 0;
  let seqExclusao = 0;

  const nuvem = {
    tabelas,
    colunas,
    foraDoAr: false,
    perderRespostaDoProximoEnvio: false,
    /**
     * (tabela, linha, op, quem) => recusa da escrita (`insert`, `update` ou `delete`): `true` é a RLS (403, 42501);
     * um objeto `{ status, code, message }` responde exatamente isso.
     */
    recusar: () => false,
    /** Diferença do relógio da nuvem para o deste computador. */
    adiantada: 0,
    /** pessoa → { ativo, clinicas }. Quem não está aqui: a nuvem responde que não tem a função. */
    acesso: new Map(),
    /** A RLS: esta pessoa enxerga esta linha? */
    enxerga: () => true,
    /** Colunas que apontam para outra tabela: a nuvem recusa quando o registro não existe. */
    vinculos: {},
    /** Colunas que não se repetem, além do id: { tabela: [coluna, …] }. */
    unicas: {},
    /** (op, tabela, quem) => o que acontece um instante antes de o pedido ser atendido. A pergunta das novidades chega sem tabela. */
    aoPedir: () => {},
    /** Página maior que isto não chega a tempo. */
    paginaQueCabe: Infinity,
    /** O maior texto que uma leitura devolve (MAXIMO_DE_BYTES, em api/src/dados/montar.ts), e como ela recusa o que passa. */
    tetoDaResposta: Infinity,
    recusaDoTeto: { status: 400, code: 'pedido_grande', message: 'É dado demais para uma resposta só. Peça menos linhas de cada vez.' },
    /** A rede no caminho responde no lugar da nuvem, com uma página dela: { status, ops (todas, se faltar) }. */
    paginaDaRede: null,
    /** Passe renovado menos vezes que isto não vale mais, embora ainda não tenha vencido. */
    passeMinimo: 0,
    /** `false`: servidor de antes da rota que diz quais tabelas têm novidade. */
    rotaDeNovidades: true,
    /** Os pedidos de dados, como chegaram, e as perguntas de quais tabelas têm novidade. */
    pedidos: [],
    perguntas: [],
    /** Quantas vezes a nuvem foi chamada, para qualquer coisa. */
    chamadas: 0,
    pedidosErrados: 0,
    url: '',

    agora() {
      relogio = Math.max(relogio + 1, (Date.now() + nuvem.adiantada) * 1000);
      return textoDeMicros(relogio);
    },
    linhas(tabela) {
      return [...tabelas.get(tabela).values()];
    },
    obter(tabela, id) {
      return tabelas.get(tabela).get(String(id)) || null;
    },
    /** Grava direto, como outro sistema gravaria (site, outra máquina). */
    semear(tabela, linha, carimbo) {
      const completa = { ...linha, updated_at: carimbo || nuvem.agora() };
      tabelas.get(tabela).set(String(completa.id), completa);
      return completa;
    },
    pedidosDe(tabela) {
      return nuvem.pedidos.filter((p) => p.tabela === tabela);
    },
    escritas() {
      return nuvem.pedidos.filter((p) => p.op !== 'select');
    },
  };

  function conferirTabela(tabela) {
    if (!tabelas.has(tabela)) throw recusa(400, '42P01', `A tabela "${tabela}" não existe.`);
  }

  function conferirColunas(tabela, nomes) {
    const estranha = nomes.find((coluna) => coluna !== '*' && !colunas.get(tabela).has(coluna));
    if (estranha) throw recusa(400, '42703', `A coluna "${estranha}" não existe em "${tabela}".`);
  }

  /** A recusa que o teste configurou. */
  function conferirRecusa(tabela, linha, op, quem) {
    const configurada = nuvem.recusar(tabela, linha, op, quem);
    if (configurada === true) throw recusa(403, '42501', 'recusado pela RLS');
    if (configurada) throw Object.assign(new Error(configurada.message), configurada);
  }

  function incluir(tabela, linha, quem) {
    const dados = tabelas.get(tabela);
    // O que a tela não informou não pode chegar vazio: o banco tem o padrão dele.
    const vazia = Object.keys(linha).find((coluna) => linha[coluna] === null);
    if (vazia) throw recusa(400, '23502', `null value in column "${vazia}"`);
    conferirRecusa(tabela, linha, 'insert', quem);
    const solta = Object.entries(nuvem.vinculos[tabela] || {}).find(([coluna, mae]) => linha[coluna] != null && !tabelas.get(mae).has(String(linha[coluna])));
    if (solta) throw recusa(409, '23503', `${solta[0]} aponta para um registro que não existe`);
    const repetida = (nome) => recusa(409, '23505', `duplicate key value violates unique constraint "${tabela}_${nome}"`);
    if (dados.has(String(linha.id))) throw repetida('pkey');
    const unica = nuvem.unicas[tabela];
    if (unica && [...dados.values()].some((outra) => unica.every((c) => String(outra[c]) === String(linha[c])))) throw repetida(`${unica.join('_')}_key`);
    return nuvem.semear(tabela, linha);
  }

  function excluir(tabela, linha) {
    tabelas.get(tabela).delete(String(linha.id));
    seqExclusao += 1;
    tabelas.get('sync_exclusoes').set(String(seqExclusao), { id: seqExclusao, tabela, linha_id: String(linha.id), clinica_id: CLINICA, excluido_em: nuvem.agora() });
    return linha;
  }

  /** O pedido de dados, com a identidade de quem pediu. Devolve as linhas, inteiras. */
  function executar({ tabela, op, filtros = [], ordem = [], limite = 1000, offset = 0, dados }, quem) {
    conferirTabela(tabela);
    conferirColunas(tabela, [...filtros.flatMap(colunasDoFiltro), ...ordem.map((o) => o.col), ...Object.keys(dados ?? {})]);
    if (op === 'insert') return [incluir(tabela, dados, quem)];
    const achadas = [...tabelas.get(tabela).values()].filter((linha) => nuvem.enxerga(quem, tabela, linha) && filtros.every((f) => passa(linha, f)));
    if (op === 'select') {
      achadas.sort((a, b) => ordem.reduce((c, { col, asc }) => c || comparar(col, a[col], b[col]) * (asc === false ? -1 : 1), 0));
      return achadas.slice(offset, offset + limite);
    }
    if (!filtros.length) throw recusa(400, 'pedido_invalido', 'Diga quais linhas mudar.');
    for (const linha of achadas) conferirRecusa(tabela, { ...linha, ...dados }, op, quem);
    if (op === 'update') return achadas.map((linha) => nuvem.semear(tabela, { ...linha, ...dados }));
    if (op === 'delete') return achadas.map((linha) => excluir(tabela, linha));
    throw recusa(400, 'pedido_invalido', `Operação que não conheço: ${op}`);
  }

  const servidor = http.createServer((req, res) => {
    const responder = (status, corpo) => {
      res.writeHead(status, { 'content-type': 'application/json', date: new Date(Date.now() + nuvem.adiantada).toUTCString() });
      res.end(JSON.stringify(corpo));
    };
    const partes = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', () => {
      try {
        const pedido = partes.length ? JSON.parse(Buffer.concat(partes).toString('utf8')) : {};
        nuvem.chamadas += 1;
        if (nuvem.foraDoAr) {
          req.socket.destroy();
          return undefined;
        }
        if (nuvem.paginaDaRede && (nuvem.paginaDaRede.ops ?? [pedido.op]).includes(pedido.op)) {
          res.writeHead(nuvem.paginaDaRede.status, { 'content-type': 'text/html', location: '/bloqueio' });
          res.end('<html>Acesso bloqueado pela rede</html>');
          return undefined;
        }
        const rota = `${req.method} ${req.url}`;
        // Passe: de quem é, e quantas vezes foi renovado.
        const [, quem, renovado] = /^Bearer passe-de-teste-de-(\S+)\.(\d+)$/.exec(req.headers.authorization) ?? [];
        // Só o login da pessoa chega aqui, e só nestas três rotas.
        if (!quem || req.headers.cookie || !['POST /api/dados', 'POST /api/dados/novidades', 'GET /api/aplicativo/acesso'].includes(rota)) {
          nuvem.pedidosErrados += 1;
          throw recusa(400, 'inesperado', `pedido inesperado: ${rota}`);
        }
        if (Number(renovado) < nuvem.passeMinimo) throw recusa(401, 'sem_login', 'Sua sessão expirou. Entre de novo.');
        if (rota === 'GET /api/aplicativo/acesso') {
          // Banco sem a função de acesso: o aplicativo monta a resposta pelos vínculos.
          if (!nuvem.acesso.has(quem)) throw recusa(500, '42883', 'function acesso_do_aplicativo() does not exist');
          return responder(200, nuvem.acesso.get(quem));
        }

        if (rota === 'POST /api/dados/novidades') {
          if (!nuvem.rotaDeNovidades) throw recusa(404, undefined, 'Endereço não encontrado.');
          nuvem.perguntas.push(pedido.pedidos);
          nuvem.aoPedir('novidades', null, quem);
          return responder(200, { tem: pedido.pedidos.map(({ tabela, filtros }) => executar({ tabela, op: 'select', filtros, limite: 1 }, quem).length > 0) });
        }

        const { tabela, op, campos = '*', volta } = pedido;
        nuvem.pedidos.push(pedido);
        nuvem.aoPedir(op, tabela, quem);
        conferirTabela(tabela);
        const pedidas = campos.split(',').map((campo) => campo.trim());
        conferirColunas(tabela, pedidas);
        const linhas = executar(pedido, quem);
        if (op === 'select' && linhas.length > nuvem.paginaQueCabe) return undefined;
        if (op !== 'select' && nuvem.perderRespostaDoProximoEnvio) {
          // Gravou, e a conexão cai antes de responder.
          nuvem.perderRespostaDoProximoEnvio = false;
          req.socket.destroy();
          return undefined;
        }
        if (op !== 'select' && !volta) return responder(200, { dados: null });
        // Toda coluna pedida vem na resposta, vazia ou não. As outras não descem.
        const queVoltam = pedidas.includes('*') ? [...colunas.get(tabela)] : pedidas;
        const dados = linhas.map((linha) => Object.fromEntries(queVoltam.map((coluna) => [coluna, linha[coluna] ?? null])));
        if (op === 'select' && JSON.stringify(dados).length > nuvem.tetoDaResposta) throw Object.assign(new Error(), nuvem.recusaDoTeto);
        return responder(200, { dados });
      } catch (err) {
        return responder(err.status || 500, { error: err.message, erro: err.message, message: err.message, code: err.code, hint: err.hint ?? null });
      }
    });
  });

  return new Promise((resolve) => {
    servidor.listen(0, '127.0.0.1', () => {
      nuvem.url = `http://127.0.0.1:${servidor.address().port}`;
      nuvem.fechar = () => new Promise((fim) => {
        servidor.closeAllConnections?.();
        servidor.close(() => fim());
      });
      resolve(nuvem);
    });
  });
}

// ------------------------------------------------------------------ máquinas
const maquinas = [];
const pastas = [];
export function novaPasta(nome) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), `ortus-sync-${nome}-`));
  pastas.push(pasta);
  return pasta;
}

/**
 * Um computador. `maquina.pessoa` é quem está logado: trocar o valor é outra pessoa entrar. `prazoMs`: quanto ele
 * espera a nuvem.
 */
export function criarMaquina(nuvem, nome, arquivo, pessoa = PESSOA, { prazoMs, ...opcoes } = {}) {
  const maquina = { nome, pessoa, renovacoes: 0, encerrada: false, perdeu: [], sairam: [], arquivosApagados: [], descartou: [], desligada: false };
  maquina.arquivo = arquivo || path.join(novaPasta(nome), 'ortus.db');
  const aberto = abrirBanco(maquina.arquivo, { instalacaoId: `maquina-${nome}`, usuarioAtual: () => maquina.pessoa, conferir: true });
  maquina.banco = aberto.banco;
  maquina.refeito = aberto.refeito;
  // `encerrada`: a pessoa trocou a senha em outro lugar, e o login daqui não se renova mais.
  const sessaoAtual = async ({ forcar = false } = {}) => {
    if (forcar && maquina.encerrada) return { situacao: 'recusada', sessao: null };
    if (forcar) maquina.renovacoes += 1;
    return { situacao: forcar ? 'renovada' : 'valida', sessao: { access_token: `passe-de-teste-de-${maquina.pessoa}.${maquina.renovacoes}`, user: { id: maquina.pessoa } } };
  };
  maquina.nuvem = ligarNaNuvem({ banco: maquina.banco, site: nuvem.url, sessaoAtual, prazoMs });
  maquina.sync = criarSync({
    banco: maquina.banco,
    nuvem: maquina.nuvem,
    sessaoAtual,
    aoPerderClinica: (clinicaId, dados) => maquina.perdeu.push({ clinicaId, ...dados }),
    aoSairPaciente: (pacientes) => maquina.sairam.push(...pacientes),
    aoExcluirDocumento: (caminho) => maquina.arquivosApagados.push(caminho),
    aoDescartar: (clinica, quantas) => maquina.descartou.push([clinica, quantas]),
    aoDesligar: () => { maquina.desligada = true; },
    ...opcoes,
  });
  maquina.ciclo = () => maquina.sync.sincronizarAgora();
  /** Outra pessoa entra: o que o programa faz antes de abrir a tela. */
  maquina.entrar = async (quem) => {
    maquina.pessoa = quem;
    return maquina.sync.trocouDePessoa();
  };
  maquinas.push(maquina);
  return maquina;
}

export function uuid(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export function paciente(n, extra = {}) {
  return { id: uuid(n), nome: `Paciente ${n}`, telefone: '82900000000', clinica_id: CLINICA, ficha_medica: {}, ...extra };
}

export const pendentes = (maquina) => maquina.banco.contarOutbox();
export const conflitos = (maquina) => maquina.banco.listarConflitos();

/**
 * Roda os cenários, um atrás do outro, fecha tudo e escreve o resultado. Sai com 1 se algo falhou. `novaNuvem()` abre uma
 * vazia. Todos rodam duas vezes: com a nuvem que diz quais tabelas têm novidade e com a que não tem essa rota. O que chega
 * à tela, o que sobe e o que vira pergunta tem de ser igual nas duas.
 */
export async function rodar(titulo, cenarios) {
  const nuvens = [];
  let falhaGeral = null;
  try {
    for (const rotaDeNovidades of [true, false]) {
      modo = rotaDeNovidades ? '' : 'sem a rota de novidades: ';
      await cenarios(async () => {
        nuvens.push(Object.assign(await criarNuvem(), { rotaDeNovidades }));
        return nuvens.at(-1);
      });
    }
    modo = '';
    const errados = nuvens.reduce((soma, nuvem) => soma + nuvem.pedidosErrados, 0);
    check('toda chamada à nuvem foi às rotas do aplicativo, só com o login da pessoa', errados === 0 && nuvens.every((nuvem) => nuvem.pedidos.length > 0), errados);
    const inexistentes = logCapturado.filter((linha) => /não existe neste computador e não foi gravada/.test(linha));
    check('o teste não gravou em coluna que não existe', !inexistentes.length, inexistentes[0]);
  } catch (err) {
    falhaGeral = err;
  } finally {
    for (const maquina of maquinas) {
      try {
        maquina.banco.fechar();
      } catch {
        /* já fechado */
      }
    }
    for (const nuvem of nuvens) await nuvem.fechar();
    for (const pasta of pastas) {
      try {
        fs.rmSync(pasta, { recursive: true, force: true });
      } catch {
        /* arquivo ainda em uso no Windows: a pasta temporária fica para o sistema limpar */
      }
    }
  }

  console.log = consoleOriginal.log;
  console.error = consoleOriginal.error;

  console.log(`\n=== ${titulo} ===`);
  let falhas = 0;
  for (const r of resultados) {
    if (!r.ok) falhas += 1;
    console.log(`${r.ok ? 'OK  ' : 'FALHA'} ${r.nome}${r.detalhe && !r.ok ? `  → ${r.detalhe}` : ''}`);
  }
  if (falhaGeral) {
    falhas += 1;
    console.log(`FALHA o teste parou no meio: ${falhaGeral instanceof Error ? falhaGeral.stack : falhaGeral}`);
  }
  if (falhas) {
    console.log('\n--- log do motor ---');
    console.log(logCapturado.slice(-60).join('\n'));
  }
  console.log(`\n${resultados.length - (falhaGeral ? falhas - 1 : falhas)}/${resultados.length} verificações OK`);
  process.exit(falhas ? 1 : 0);
}
