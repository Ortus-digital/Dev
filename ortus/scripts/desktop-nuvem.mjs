/**
 * A nuvem de mentira dos testes de sincronização, e os computadores que falam com ela.
 *
 * Um servidor em 127.0.0.1 que responde como o PostgREST do Supabase no que o
 * sincronizador usa (leitura paginada com filtro e ordem, `select` por coluna,
 * chave que não se repete, exclusão que deixa aviso, carimbo `updated_at` dado
 * pelo servidor), e o motor de verdade (desktop/lib/sync.cjs) sobre bancos
 * SQLite de verdade, um por "máquina".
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
const { criarSync } = require(path.join(raiz, 'desktop', 'lib', 'sync.cjs'));
const { TABELAS, ORDEM_SYNC } = require(path.join(raiz, 'desktop', 'lib', 'esquema.cjs'));

export const CHAVE_PUBLICA = 'chave-publica-de-teste';
export const JWT_DE = 'jwt-de-teste-de-'; // seguido do id da pessoa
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
export const check = (nome, ok, detalhe = '') => resultados.push({ nome, ok: Boolean(ok), detalhe: String(detalhe ?? '') });
export const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// O motor escreve no log a cada falha esperada (rede caída, item recusado).
// Guardamos para mostrar só se algum teste falhar.
const logCapturado = [];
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

export function criarNuvem() {
  /** @type {Map<string, Map<string, Record<string, unknown>>>} */
  const tabelas = new Map([...ORDEM_SYNC, 'sync_exclusoes'].map((nome) => [nome, new Map()]));
  /** Colunas que cada tabela tem na nuvem (o espelho, mais o que o teste acrescentar). */
  const colunas = new Map(ORDEM_SYNC.map((nome) => [nome, new Set(Object.keys(TABELAS[nome].colunas))]));
  let relogio = 0;
  let seqExclusao = 0;

  const nuvem = {
    tabelas,
    colunas,
    foraDoAr: false,
    perderRespostaDoProximoEnvio: false,
    /**
     * (tabela, linha, metodo, quem) => recusa da escrita: `true` é a RLS (403,
     * 42501); um objeto `{ status, code, message }` responde exatamente isso.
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
    aoPedir: () => {},
    /** Página maior que isto não chega a tempo. */
    paginaQueCabe: Infinity,
    /** A rede no caminho responde no lugar da nuvem, com uma página dela: { status, metodos (todos, se faltar) }. */
    paginaDaRede: null,
    pedidos: [],
    credenciaisErradas: 0,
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
  };

  function comparar(coluna, a, b) {
    if (COLUNAS_DE_TEMPO.has(coluna)) return micros(a) - micros(b);
    const [x, y] = [Number(a), Number(b)];
    if (Number.isFinite(x) && Number.isFinite(y) && String(a).trim() !== '' && String(b).trim() !== '') return x - y;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  }

  function condicao(coluna, expressao) {
    const ponto = expressao.indexOf('.');
    const op = expressao.slice(0, ponto);
    const valor = expressao.slice(ponto + 1);
    if (op === 'in') return (linha) => valor.slice(1, -1).split(',').includes(String(linha[coluna]));
    return (linha) => {
      if (linha[coluna] === null || linha[coluna] === undefined) return false;
      const c = comparar(coluna, linha[coluna], valor);
      if (op === 'eq') return c === 0;
      if (op === 'gt') return c > 0;
      if (op === 'gte') return c >= 0;
      if (op === 'lt') return c < 0;
      if (op === 'lte') return c <= 0;
      throw Object.assign(new Error(`operador ${op} fora do teste`), { status: 400 });
    };
  }

  function separar(texto) {
    const partes = [];
    let atual = '';
    let nivel = 0;
    for (const ch of texto) {
      if (ch === '(') nivel += 1;
      if (ch === ')') nivel -= 1;
      if (ch === ',' && nivel === 0) {
        partes.push(atual);
        atual = '';
      } else {
        atual += ch;
      }
    }
    if (atual) partes.push(atual);
    return partes;
  }

  /** `(a.gt.X,and(a.eq.X,b.gt.Y))` — a mesma gramática do PostgREST. */
  function grupo(texto, juncao) {
    const itens = separar(texto.replace(/^\(/, '').replace(/\)$/, '')).map((item) => {
      const m = item.match(/^(and|or)(\(.*\))$/s);
      if (m) return grupo(m[2], m[1]);
      const ponto = item.indexOf('.');
      return condicao(item.slice(0, ponto), item.slice(ponto + 1));
    });
    return (linha) => (juncao === 'and' ? itens.every((f) => f(linha)) : itens.some((f) => f(linha)));
  }

  function responder(res, status, corpo) {
    const texto = corpo === undefined ? '' : JSON.stringify(corpo);
    res.writeHead(status, { 'content-type': 'application/json', date: new Date(Date.now() + nuvem.adiantada).toUTCString() });
    res.end(texto);
  }

  /** Responde a recusa configurada pelo teste, no formato de erro do PostgREST. */
  function recusou(res, tabela, linha, metodo, quem) {
    const recusa = nuvem.recusar(tabela, linha, metodo, quem);
    if (!recusa) return false;
    const { status, ...corpo } = recusa === true ? { status: 403, code: '42501', message: 'recusado pela RLS' } : recusa;
    responder(res, status, { details: null, hint: null, ...corpo });
    return true;
  }

  const servidor = http.createServer((req, res) => {
    const partes = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', () => {
      try {
        if (nuvem.foraDoAr) {
          req.socket.destroy();
          return;
        }
        if (nuvem.paginaDaRede && (nuvem.paginaDaRede.metodos ?? [req.method]).includes(req.method)) {
          res.writeHead(nuvem.paginaDaRede.status, { 'content-type': 'text/html' });
          res.end('<html>Acesso bloqueado pela rede</html>');
          return;
        }
        const url = new URL(req.url, nuvem.url);
        const tabela = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, ''));
        nuvem.pedidos.push({ metodo: req.method, tabela, busca: url.search });

        // Só a chave pública e o JWT do usuário chegam aqui.
        const quem = String(req.headers.authorization || '').split(`Bearer ${JWT_DE}`)[1];
        if (req.headers.apikey !== CHAVE_PUBLICA || !quem) {
          nuvem.credenciaisErradas += 1;
          return responder(res, 401, { message: 'credencial inesperada' });
        }
        nuvem.aoPedir(req.method, tabela, quem);
        if (tabela.startsWith('rpc/')) {
          // Banco sem a função de acesso: o aplicativo monta a resposta pelos vínculos.
          if (!nuvem.acesso.has(quem)) return responder(res, 404, { code: 'PGRST202', message: `função ${tabela} não existe` });
          return responder(res, 200, nuvem.acesso.get(quem));
        }
        const dados = tabelas.get(tabela);
        if (!dados) return responder(res, 404, { code: 'PGRST205', message: `tabela ${tabela} não existe` });

        const filtros = [(linha) => nuvem.enxerga(quem, tabela, linha)];
        for (const [chave, valor] of url.searchParams) {
          if (['select', 'order', 'limit', 'offset'].includes(chave)) continue;
          filtros.push(chave === 'or' ? grupo(valor, 'or') : condicao(chave, valor));
        }
        const colunaEstranha = (linha) => Object.keys(linha).find((coluna) => !colunas.get(tabela).has(coluna));
        // `select` diz as colunas: pedir uma que não existe é erro, e as outras não descem.
        const pedidas = (url.searchParams.get('select') || '*').split(',');
        const semColuna = colunas.has(tabela) && pedidas.find((coluna) => coluna !== '*' && !colunas.get(tabela).has(coluna));
        if (semColuna) return responder(res, 400, { code: '42703', message: `column ${tabela}.${semColuna} does not exist` });
        // Toda coluna pedida vem na resposta, vazia ou não.
        const queVoltam = pedidas.includes('*') ? [...(colunas.get(tabela) ?? [])] : pedidas;
        const soPedidas = (linhas) => linhas.map((linha) => ({ ...(pedidas.includes('*') ? linha : {}), ...Object.fromEntries(queVoltam.map((coluna) => [coluna, linha[coluna] ?? null])) }));
        /** Grava, ou cai antes de responder quando o teste pede. */
        const devolver = (status, linhas) => {
          if (nuvem.perderRespostaDoProximoEnvio) {
            nuvem.perderRespostaDoProximoEnvio = false;
            req.socket.destroy();
            return undefined;
          }
          return responder(res, status, soPedidas(linhas));
        };

        if (req.method === 'GET') {
          const ordem = (url.searchParams.get('order') || '').split(',').filter(Boolean).map((item) => item.split('.')[0]);
          const limite = Number(url.searchParams.get('limit') || 1000);
          const linhas = [...dados.values()]
            .filter((linha) => filtros.every((f) => f(linha)))
            .sort((a, b) => {
              for (const coluna of ordem) {
                const c = comparar(coluna, a[coluna], b[coluna]);
                if (c !== 0) return c;
              }
              return 0;
            })
            .slice(0, limite);
          if (linhas.length > nuvem.paginaQueCabe) return undefined;
          return responder(res, 200, soPedidas(linhas));
        }

        if (req.method === 'POST') {
          const corpo = JSON.parse(Buffer.concat(partes).toString('utf8') || '[]');
          const devolvidas = [];
          for (const linha of Array.isArray(corpo) ? corpo : [corpo]) {
            const estranha = colunaEstranha(linha);
            if (estranha) return responder(res, 400, { code: 'PGRST204', message: `coluna ${estranha} não existe em ${tabela}` });
            // O que a tela não informou não pode chegar vazio: o banco tem o padrão dele.
            const vazia = Object.keys(linha).find((coluna) => linha[coluna] === null);
            if (vazia) return responder(res, 400, { code: '23502', message: `coluna ${vazia} chegou nula` });
            if (recusou(res, tabela, linha, 'POST', quem)) return undefined;
            const solta = Object.entries(nuvem.vinculos[tabela] || {}).find(([coluna, mae]) => linha[coluna] != null && !tabelas.get(mae).has(String(linha[coluna])));
            if (solta) return responder(res, 409, { code: '23503', message: `${solta[0]} aponta para um registro que não existe` });
            const repetida = (nome) => responder(res, 409, { code: '23505', message: `duplicate key value violates unique constraint "${tabela}_${nome}"` });
            if (dados.has(String(linha.id))) return repetida('pkey');
            const unica = nuvem.unicas[tabela];
            if (unica && [...dados.values()].some((outra) => unica.every((c) => String(outra[c]) === String(linha[c])))) return repetida(`${unica.join('_')}_key`);
            const gravada = { ...linha, updated_at: nuvem.agora() };
            dados.set(String(linha.id), gravada);
            devolvidas.push(gravada);
          }
          return devolver(201, devolvidas);
        }

        if (req.method === 'PATCH') {
          const mudancas = JSON.parse(Buffer.concat(partes).toString('utf8') || '{}');
          const estranha = colunaEstranha(mudancas);
          if (estranha) return responder(res, 400, { code: 'PGRST204', message: `coluna ${estranha} não existe em ${tabela}` });
          const alvos = [...dados.values()].filter((linha) => filtros.every((f) => f(linha)));
          for (const linha of alvos) if (recusou(res, tabela, { ...linha, ...mudancas }, 'PATCH', quem)) return undefined;
          return devolver(200, alvos.map((linha) => {
            const gravada = { ...linha, ...mudancas, updated_at: nuvem.agora() };
            dados.set(String(linha.id), gravada);
            return gravada;
          }));
        }

        if (req.method === 'DELETE') {
          const alvos = [...dados.values()].filter((linha) => filtros.every((f) => f(linha)));
          for (const linha of alvos) {
            if (recusou(res, tabela, linha, 'DELETE', quem)) return undefined;
            dados.delete(String(linha.id));
            seqExclusao += 1;
            tabelas.get('sync_exclusoes').set(String(seqExclusao), {
              id: seqExclusao,
              tabela,
              linha_id: String(linha.id),
              clinica_id: CLINICA,
              excluido_em: nuvem.agora(),
            });
          }
          return devolver(200, alvos);
        }
        responder(res, 405, { message: 'método fora do teste' });
      } catch (err) {
        responder(res, Number(err.status) || 500, { code: err.code, message: err instanceof Error ? err.message : String(err) });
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

/** Um computador. `maquina.pessoa` é quem está logado: trocar o valor é outra pessoa entrar. */
export function criarMaquina(nuvem, nome, arquivo, pessoa = PESSOA, opcoes = {}) {
  const maquina = { nome, pessoa, perdeu: [], sairam: [], arquivosApagados: [], descartou: [], desligada: false };
  maquina.arquivo = arquivo || path.join(novaPasta(nome), 'ortus.db');
  const aberto = abrirBanco(maquina.arquivo, { instalacaoId: `maquina-${nome}`, usuarioAtual: () => maquina.pessoa, conferir: true });
  maquina.banco = aberto.banco;
  maquina.refeito = aberto.refeito;
  const sessao = () => ({
    access_token: `${JWT_DE}${maquina.pessoa}`,
    refresh_token: 'renovacao-de-teste',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: maquina.pessoa, email: 'teste@clinica.test' },
  });
  maquina.sync = criarSync({
    banco: maquina.banco,
    obterConfig: () => ({ url: nuvem.url, anonKey: CHAVE_PUBLICA }),
    sessaoAtual: async () => ({ situacao: 'valida', sessao: sessao() }),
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

/** Roda os cenários, um atrás do outro, fecha tudo e escreve o resultado. Sai com 1 se algo falhou. `novaNuvem()` abre uma vazia. */
export async function rodar(titulo, cenarios) {
  const nuvens = [];
  const novaNuvem = async () => {
    nuvens.push(await criarNuvem());
    return nuvens.at(-1);
  };
  let falhaGeral = null;
  try {
    await cenarios(novaNuvem);
    const erradas = nuvens.reduce((soma, nuvem) => soma + nuvem.credenciaisErradas, 0);
    check('toda chamada à nuvem levou só a chave pública e o JWT do usuário', erradas === 0 && nuvens.every((nuvem) => nuvem.pedidos.length > 0), erradas);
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
