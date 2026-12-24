'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { timingSafeEqual } = require('node:crypto');
const { TABELAS, ORDEM_SYNC } = require('./esquema.cjs');
const { hostLocalValido } = require('./origemLocal.cjs');
const log = require('./log.cjs');

/**
 * API de dados local.
 *
 * O SQLite pertence ao processo principal do Electron. Quem precisa dos dados
 * — o Next local e o servidor do WhatsApp — fala com esta API em
 * 127.0.0.1, autenticada por um segredo gerado na instalação.
 *
 * Por que HTTP em vez de abrir o arquivo .db em cada processo: um módulo
 * nativo compilado para o ABI do Electron não carrega em outro Node, e uma
 * única conexão escritora evita "database is locked" e divergência de cache.
 */

const LIMITE_CORPO = 12 * 1024 * 1024; // lotes de bootstrap

function igualSeguro(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const partes = [];
    req.on('data', (pedaco) => {
      total += pedaco.length;
      if (total > LIMITE_CORPO) {
        reject(Object.assign(new Error('Corpo grande demais.'), { status: 413 }));
        req.destroy();
        return;
      }
      partes.push(pedaco);
    });
    req.on('end', () => {
      if (!partes.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(partes).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('JSON inválido.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function responder(res, status, dados) {
  const corpo = JSON.stringify(dados);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(corpo),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(corpo);
}

/** Erro que a tela sabe explicar leva o código junto; disco cheio a pessoa resolve sozinha. */
function comoResposta(err) {
  if (err?.code === 'SQLITE_FULL') {
    return { status: 507, corpo: { erro: 'O disco deste computador está cheio. Libere espaço e tente de novo.', codigo: 'P0001' } };
  }
  const status = err && typeof err === 'object' && 'status' in err ? Number(err.status) : 500;
  return { status, corpo: { erro: err instanceof Error ? err.message : 'Falha na API de dados.', ...(err?.codigo ? { codigo: err.codigo } : {}) } };
}

/** O que cada endereço faz: recebe o corpo e a URL, devolve o que vai na resposta. */
function montarRotas(ctx) {
  const reservas = () => {
    if (ctx.reservas) return ctx.reservas;
    throw Object.assign(new Error('Reserva de mensagens indisponível.'), { status: 501 });
  };
  const ytMusic = () => {
    if (ctx.ytMusic) return ctx.ytMusic;
    throw Object.assign(new Error('Player do YouTube Music indisponível.'), { status: 501 });
  };
  /** Começa a subir já, sem fazer a tela esperar o envio. */
  const subirArquivos = () => void ctx.arquivos.rodar().catch((err) => log.aviso('api-dados: envio de arquivos', err));

  return {
    'GET /esquema': () => ({ tabelas: TABELAS, ordem: ORDEM_SYNC }),
    'GET /estatisticas': () => ctx.banco.estatisticas(),

    // `daPessoa`: quem pede é a tela, e só vê o que a pessoa que está no computador veria no site.
    'POST /consulta': ({ tabela, filtros, ordem, limite, offset, daPessoa }) => ({
      dados: ctx.banco.consultar(tabela, { filtros: filtros || [], ordem: ordem || [], limite, offset, daPessoa: daPessoa === true }),
    }),
    'POST /contar': ({ tabela, filtros, daPessoa }) => ({ total: ctx.banco.contar(tabela, { filtros: filtros || [], daPessoa: daPessoa === true }) }),
    'POST /gravar': ({ tabela, op, dados, id }) => ({ dados: ctx.banco.gravar(tabela, op || 'insert', dados || {}, id) }),
    // Uma lista, ou todas as linhas que batem com o filtro: a busca e a gravação são uma transação só.
    'POST /gravar-varias': (corpo) => ({ dados: ctx.banco.gravarPedido(corpo) }),
    'POST /lote': ({ operacoes }) => ({ dados: ctx.banco.gravarLote(Array.isArray(operacoes) ? operacoes : []) }),

    'GET /sync/estado': () => ctx.estadoSync(),
    'POST /sync/agora': () => ctx.sincronizarAgora(),
    'GET /sync/conflitos': () => ({ dados: ctx.banco.listarConflitos() }),
    'POST /sync/resolver': ({ id, escolha }) => {
      const fim = ctx.banco.resolverConflito(id, escolha === 'remoto' ? 'remoto' : 'local');
      return { ok: true, voltou: fim === 'voltou' };
    },
    'POST /bootstrap': () => ctx.bootstrap(),

    // `acesso_pronto`: falso enquanto o que está no computador ainda é da pessoa que usava antes.
    'GET /sessao': () => {
      const sessao = ctx.login.ler();
      return { dados: sessao && { ...sessao, acesso_pronto: ctx.acessoPronto() } };
    },
    // `null` = sair. Qualquer outra coisa entra pela mesma porta de quem guarda o login.
    'POST /sessao': async ({ dados }) => {
      if (dados) await ctx.guardarSessao(dados);
      else ctx.login.gravar(null);
      return { ok: true };
    },
    'POST /sessao/renovar': () => ctx.login.renovarParaJanela(),

    'GET /arquivos/fila': () => ({ dados: ctx.arquivos.listar() }),
    'POST /arquivos/fila': ({ caminho, op, tipo }) => {
      ctx.arquivos.enfileirar({ caminho, op, tipo });
      subirArquivos();
      return { ok: true };
    },
    'POST /arquivos/tentar': ({ caminho }) => {
      ctx.arquivos.tentarDeNovo(caminho || null);
      subirArquivos();
      return { ok: true };
    },
    'POST /arquivos/desistir': async ({ caminho }) => {
      await ctx.arquivos.desistir(String(caminho || ''));
      return { ok: true };
    },
    'POST /arquivos/buscar': async ({ caminho, versao }) => ({ ok: await ctx.arquivos.buscar(caminho, versao || null) }),

    // Quem chama é o serviço do WhatsApp: a reserva na nuvem precisa do login, que só o processo principal tem.
    'POST /whatsapp/reservar': ({ clinica_id: clinica, chave, dados }) => reservas().reservarEnvio(Number(clinica), String(chave), dados || {}),
    'POST /whatsapp/reservar-agendada': ({ clinica_id: clinica, id }) => reservas().reservarAgendada(Number(clinica), id),
    'GET /whatsapp/outro': (_corpo, url) => ({ outro: reservas().outroComputadorManda(Number(url.searchParams.get('clinica'))) }),

    'GET /ytmusic': () => ytMusic().estado(),
    'POST /ytmusic': (corpo) => ytMusic().executar(corpo.acao, corpo),
  };
}

/**
 * @param {object} ctx
 * @param {object} ctx.banco        instância de criarBanco()
 * @param {string} ctx.segredo
 * @param {object} ctx.login        instância de criarLogin()
 * @param {object} ctx.arquivos     instância de criarArquivos()
 * @param {object} [ctx.reservas]   instância de criarReservaWhatsapp()
 * @param {object} [ctx.ytMusic]
 * @param {(dados: object) => Promise<void>} ctx.guardarSessao  a pessoa entrou, ou a tela tem um login mais novo
 * @param {() => boolean} ctx.acessoPronto  o que está no computador já é só o que esta pessoa pode ver?
 * @param {() => object} ctx.estadoSync  snapshot do motor de sincronização
 * @param {() => Promise<any>} ctx.sincronizarAgora
 * @param {() => Promise<object>} ctx.bootstrap
 */
function criarApiDados(ctx) {
  const rotas = montarRotas(ctx);
  const servidor = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      // Navegador nunca fala com esta API: quem chama é o Next/WhatsApp locais.
      if (req.headers.origin) {
        responder(res, 403, { erro: 'Origem não permitida.' });
        return;
      }
      // DNS rebinding: uma página externa chegaria aqui com o nome do domínio
      // dela no `Host`. Os processos locais sempre usam 127.0.0.1:<porta>.
      if (!hostLocalValido(req.headers.host, servidor.address()?.port)) {
        responder(res, 403, { erro: 'Endereço não permitido.' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/saude') {
        responder(res, 200, { ok: true, versao: 1 });
        return;
      }

      if (!igualSeguro(req.headers['x-ortus-db-secret'], ctx.segredo)) {
        responder(res, 401, { erro: 'Segredo inválido.' });
        return;
      }

      const pedido = `${req.method} ${url.pathname}`;
      if (!Object.prototype.hasOwnProperty.call(rotas, pedido)) {
        responder(res, 404, { erro: 'Rota não encontrada.' });
        return;
      }
      const corpo = req.method === 'POST' ? await lerCorpo(req) : null;
      responder(res, 200, await rotas[pedido](corpo && typeof corpo === 'object' ? corpo : {}, url));
    } catch (err) {
      const { status, corpo } = comoResposta(err);
      if (status >= 500) log.erro('api-dados', err);
      responder(res, status, corpo);
    }
  });

  servidor.headersTimeout = 30_000;
  servidor.requestTimeout = 120_000;

  return {
    servidor,
    // Sempre em 127.0.0.1. `porta` 0 deixa o sistema escolher uma livre.
    ouvir: (porta) => new Promise((resolve, reject) => {
      servidor.once('error', reject);
      servidor.listen(porta, '127.0.0.1', () => {
        servidor.off('error', reject);
        servidor.on('error', (err) => log.erro('api-dados: erro do servidor', err));
        resolve(servidor.address().port);
      });
    }),
    fechar: () => new Promise((resolve) => {
      servidor.close(() => resolve());
      setTimeout(resolve, 2_000);
    }),
  };
}

module.exports = { criarApiDados, igualSeguro, lerCorpo, responder, LIMITE_CORPO, crypto };
